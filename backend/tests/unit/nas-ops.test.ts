// Decision ق-05 — "ربط ومزامنة" and "مزامنة مكتبة" (src/nas/ops.ts; data-model.md "009_nas_ops"):
// every guard refuses before anything changes, the steps in their order, the one full scan when
// the library's own scan read nothing, and a proof that counts again whatever the steps said.
//
// The stand-in world: a tree of folders (the NAS), Jellyfin's libraries, and a scanner that
// "reads" into the catalogue the files Jellyfin would have read.

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { AppError } from '../../src/lib/errors.js';
import type { TaskInfo, VirtualFolderInfo } from '../../src/jellyfin/types.js';
import { LibrariesLock } from '../../src/libraries/guards.js';
import type { AddedEntry } from '../../src/libraries/added.js';
import { NasOps, countMedia, holdsYearsDirectly, linkTarget, wantOf, yearNamedFolders, type LinkProof, type OpView, type PlanHint, type SyncProof } from '../../src/nas/ops.js';
import { deleteOldNasRows, OPS_KEEP, type DirEntry } from '../../src/nas/watch.js';

const NOW = Date.parse('2026-12-06T02:00:00Z');
const S = Math.floor(NOW / 1000);
const HOST = '\\\\192.168.50.233';
const HINDI = `${HOST}\\sa7-04\\مسلسلات\\المسلسلات الهندية`;
const SONGS = `${HOST}\\sa7-02\\شيلات`;
const ID = (n: number) => n.toString(16).padStart(32, '0');

type Tree = { [name: string]: Tree | 1 };
let tree: Tree;
let unreadable: Set<string>;
let libs: VirtualFolderInfo[];
let task: Partial<TaskInfo>;
let jfCalls: string[];
let jfDown: boolean;
let jfCannotRead: Set<string>;
let addFails: Error | null;
/** Jellyfin accepts the add and does not list the folder. */
let addIsLost: boolean;
let hints: Map<string, PlanHint>;
/** What the operations wrote into the plan's companion file (ق-05.13). */
let recorded: AddedEntry[];
let recordFails: boolean;
let dir: string;
let lockFile: string;
let db: Db;
let ops: NasOps;
let scanner: FakeScanner;

const list = async (p: string): Promise<DirEntry[]> => {
  if (unreadable.has(p)) throw Object.assign(new Error('no answer'), { code: 'ETIMEDOUT' });
  let at: Tree | 1 | undefined = tree;
  for (const seg of p.slice(HOST.length + 1).split('\\')) at = at === 1 || at === undefined ? undefined : at[seg];
  if (at === undefined || at === 1) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  return Object.entries(at).map(([name, v]) => ({ name, dir: v !== 1 }));
};
/** Every file under a folder of the tree, as full paths. */
function filesOf(p: string): string[] {
  let at: Tree | 1 | undefined = tree;
  for (const seg of p.slice(HOST.length + 1).split('\\')) at = at === 1 || at === undefined ? undefined : at[seg];
  const out: string[] = [];
  const walk = (t: Tree | 1 | undefined, at: string) => {
    if (t === undefined) return;
    if (t === 1) out.push(at);
    else for (const [n, v] of Object.entries(t)) walk(v, `${at}\\${n}`);
  };
  walk(at, p);
  return out;
}

const jf = {
  hasAdminKey: true,
  async virtualFolders() {
    if (jfDown) throw new Error('ECONNREFUSED');
    return libs.map((l) => ({ ...l, Locations: [...(l.Locations ?? [])] }));
  },
  async libraryScanTask() {
    if (jfDown) throw new Error('ECONNREFUSED');
    return { Key: 'RefreshLibrary', ...task } as TaskInfo;
  },
  async canReadFolder(folder: string) {
    jfCalls.push(`canRead ${folder}`);
    return !jfCannotRead.has(folder);
  },
  async addLibraryPath(name: string, folder: string) {
    jfCalls.push(`add ${name} <- ${folder}`);
    if (addFails) throw addFails;
    if (!addIsLost) libs.find((l) => l.Name === name)?.Locations?.push(folder);
  },
};

/**
 * The library scan and the catalogue sync of T073, as one step: what Jellyfin "read" goes into
 * titles and media_files. `reads` says whether a scan of one library opens a folder (the open
 * question of ق-05.6); `skip` names files Jellyfin never reads.
 */
class FakeScanner {
  current: { phase: 'scan' | 'sync'; progress: number } | null = null;
  done: Promise<void> = Promise.resolve();
  started: (number | null)[] = [];
  /** A scan of one library reads the folders in this set only; a full scan reads all. */
  libraryScanReads: (folder: string) => boolean = () => true;
  skip = new Set<string>();
  scanStatus: 'ok' | 'failed' = 'ok';
  syncStatus: 'ok' | 'partial' | null = 'ok';
  startFails: AppError | null = null;
  /** Holds the work until the test lets it go. */
  gate: Promise<void> | null = null;

  async start(sectionId: number | null): Promise<{ runId: number }> {
    if (this.startFails) throw this.startFails;
    this.started.push(sectionId);
    const runId = Number((db.prepare("INSERT INTO sync_runs (kind, section_id, source, started_at, progress) VALUES ('jf_scan', ?, 'admin', ?, 0) RETURNING id").get(sectionId, S) as { id: number }).id);
    this.current = { phase: 'scan', progress: 40 };
    this.done = (async () => {
      if (this.gate) await this.gate;
      await new Promise((r) => setImmediate(r));
      db.prepare('UPDATE sync_runs SET status = ?, finished_at = ?, message = ? WHERE id = ?').run(this.scanStatus, S, this.scanStatus === 'ok' ? null : 'Jellyfin did not answer for 10 minutes', runId);
      if (this.scanStatus === 'ok' && this.syncStatus) {
        this.current = { phase: 'sync', progress: 100 };
        const syncId = Number(
          (db.prepare("INSERT INTO sync_runs (kind, section_id, source, started_at, status, finished_at) VALUES (?, ?, 'admin', ?, ?, ?) RETURNING id").get(sectionId === null ? 'full' : 'section', sectionId, S, this.syncStatus, S) as { id: number }).id,
        );
        this.read(sectionId, syncId);
      }
      this.current = null;
    })();
    return { runId };
  }

  /** One title per folder directly inside a library folder; one file row per file. */
  private read(sectionId: number | null, runId: number): void {
    const sections = db.prepare('SELECT id, jf_id, kind FROM sections').all() as { id: number; jf_id: string; kind: string }[];
    for (const s of sections) {
      if (sectionId !== null && Number(s.id) !== sectionId) continue;
      const lib = libs.find((l) => l.ItemId === s.jf_id);
      for (const loc of lib?.Locations ?? []) {
        if (sectionId !== null && !this.libraryScanReads(loc)) continue;
        for (const file of filesOf(loc)) {
          if (this.skip.has(file) || !/\.(mkv|mp4|mp3)$/.test(file)) continue;
          if (db.prepare('SELECT 1 FROM media_files WHERE nas_path = ?').get(file)) continue;
          const titleName = file.slice(loc.length + 1).split('\\')[0] as string;
          const jfId = `t-${s.id}-${loc}-${titleName}`;
          db.prepare("INSERT OR IGNORE INTO titles (jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(jfId, s.id, s.kind === 'audio' ? 'audio' : 'series', titleName, titleName, S, titleName, runId);
          const titleId = Number((db.prepare('SELECT id FROM titles WHERE jf_id = ?').get(jfId) as { id: number }).id);
          db.prepare('INSERT INTO media_files (jf_source_id, jf_item_id, title_id, file_name, nas_path, seen_run) VALUES (?, ?, ?, ?, ?, ?)').run(`src-${file}`, `item-${file}`, titleId, file.split('\\').pop() as string, file, runId);
        }
      }
    }
  }
}

const folderRow = (p: string, o: { status?: string; sibling?: string | null } = {}): number => {
  const key = p.slice(HOST.length + 1).replace(/\\/g, '/').toLowerCase();
  return Number(
    (
      db
        .prepare("INSERT INTO nas_folders (path_key, path, name, share, status, origin, sibling_library, first_seen_at, last_seen_at) VALUES (?, ?, ?, ?, ?, 'scan', ?, ?, ?) RETURNING id")
        .get(key, p, p.split('\\').pop() as string, key.split('/')[0] as string, o.status ?? 'new', o.sibling === undefined ? null : o.sibling, S - 100, S - 100) as { id: number }
    ).id,
  );
};
const keyOf = (p: string) => p.slice(HOST.length + 1).replace(/\\/g, '/').toLowerCase();
const hindi = () => ((tree['sa7-04'] as Tree)['مسلسلات'] as Tree)['المسلسلات الهندية'] as Tree;

beforeEach(() => {
  tree = {
    'sa7-04': { مسلسلات: { 'المسلسلات الهندية': { 2020: { 'مسلسل قديم': { 'e1.mkv': 1 } }, 2027: { 'مسلسل جديد': { S1: { 'e1.mkv': 1, 'e2.mkv': 1, 'e1.srt': 1 } }, آخر: { 'e1.mp4': 1 } } } } },
    'sa7-02': { شيلات: { قديم: { 'a.mp3': 1 } }, 'شيلات 2027': { ألبوم: { 'b.mp3': 1, 'c.mp3': 1 }, 'cover.jpg': 1 } },
  };
  unreadable = new Set();
  libs = [
    { Name: 'المسلسلات الهندية', ItemId: ID(1), CollectionType: 'tvshows', Locations: [`${HINDI}\\2020`], RefreshStatus: 'Idle' },
    { Name: 'الشيلات', ItemId: ID(2), CollectionType: 'music', Locations: [SONGS], RefreshStatus: 'Idle' },
  ];
  task = { State: 'Idle' };
  jfCalls = [];
  jfDown = false;
  jfCannotRead = new Set();
  addFails = null;
  addIsLost = false;
  hints = new Map();
  recorded = [];
  recordFails = false;
  // the plan's batch takes every folder beside the years of the Hindi series: "2027" has its library decided
  hints.set(`sa7-04/مسلسلات/المسلسلات الهندية/2027`, { kind: 'batch', library: 'المسلسلات الهندية' });
  dir = mkdtempSync(path.join(os.tmpdir(), 'sa7-ops-'));
  lockFile = path.join(dir, 'logs', 'verify', 'jf-libraries.lock');
  db = openDatabase(':memory:');
  migrate(db);
  db.prepare("INSERT INTO sections (id, jf_id, jf_name, jf_collection_type, kind, status, sort_order) VALUES (1, ?, 'المسلسلات الهندية', 'tvshows', 'series', 'active', 1), (2, ?, 'الشيلات', 'music', 'audio', 'active', 2)").run(ID(1), ID(2));
  scanner = new FakeScanner();
  ops = new NasOps({
    db,
    jf,
    scanner,
    lock: new LibrariesLock(lockFile, (pid) => pid === 9001 || pid === process.pid),
    nasRoot: HOST,
    list,
    hintFor: (key, sibling) => hints.get(key) ?? (sibling ? { kind: 'library', library: sibling } : { kind: 'plan' }),
    recordAdded: (entry) => {
      if (recordFails) throw new Error('EPERM: operation not permitted');
      recorded.push(entry);
    },
    now: () => NOW,
  });
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const refusal = async (p: Promise<unknown>): Promise<{ code: string; message: string }> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppError) return { code: e.code, message: e.publicMessage };
    throw e;
  }
  throw new Error('it was not refused');
};
/** Nothing was asked of Jellyfin but questions, no operation was written, and the lock is free. */
const untouched = () => {
  expect(jfCalls.filter((c) => c.startsWith('add'))).toEqual([]);
  expect(scanner.started).toEqual([]);
  expect(db.prepare('SELECT count(*) AS n FROM nas_ops').get()).toEqual({ n: 0 });
  expect(existsSync(lockFile)).toBe(false);
  expect(ops.running).toBeNull();
};
const finished = async (opId: number): Promise<OpView> => {
  await ops.done;
  return ops.view(opId) as OpView;
};

describe('countMedia: the files of one kind under a folder, by their names', () => {
  it('counts video for a library of pictures and sound for a library of sounds; subtitles, images and the NAS\'s own folders are nothing', async () => {
    tree['sa7-04'] = { x: { 'a.mkv': 1, 'a.srt': 1, 'b.MP4': 1, 'c.mp3': 1, '@Recycle': { 'old.mkv': 1 }, '.thumbs': { 't.mp4': 1 }, in: { deep: { 'd.avi': 1 } } } };
    const video = await countMedia(list, `${HOST}\\sa7-04\\x`, '\\', 'video', { dirs: 100, ms: 1000 }, 10, () => NOW);
    expect(video).toEqual({ files: 3, names: ['a.mkv', 'b.MP4', 'in/deep/d.avi'], complete: true });
    const audio = await countMedia(list, `${HOST}\\sa7-04\\x`, '\\', 'audio', { dirs: 100, ms: 1000 }, 10, () => NOW);
    expect(audio.files).toBe(1);
    expect(wantOf('audio')).toBe('audio');
    expect(['movies', 'series', 'clips'].map(wantOf)).toEqual(['video', 'video', 'video']);
  });

  it('stops at its ceiling, or at a folder that does not answer, and says the count is not whole', async () => {
    tree['sa7-04'] = { x: { a: { '1.mkv': 1 }, b: { '2.mkv': 1 }, c: { '3.mkv': 1 } } };
    const capped = await countMedia(list, `${HOST}\\sa7-04\\x`, '\\', 'video', { dirs: 2, ms: 1000 }, 10, () => NOW);
    expect(capped).toEqual({ files: 1, names: ['a/1.mkv'], complete: false });
    unreadable.add(`${HOST}\\sa7-04\\x\\b`);
    const holed = await countMedia(list, `${HOST}\\sa7-04\\x`, '\\', 'video', { dirs: 100, ms: 1000 }, 1, () => NOW);
    expect(holed).toEqual({ files: 2, names: ['a/1.mkv'], complete: false });
  });
});

describe('linkTarget: where a folder may go (ق-05.4 as changed on 2026-12-06, ق-05.11)', () => {
  it('a library named by the plan (a batch, or a folder added from the panel) is the only one', () => {
    expect(linkTarget({ kind: 'batch', library: 'أ' }, 's/a')).toEqual({ library: 'أ', near: [], refused: null });
    expect(linkTarget({ kind: 'added', library: 'ب' }, 's/a')).toEqual({ library: 'ب', near: [], refused: null });
    // a plan's library whose own name holds the comma is one library
    expect(linkTarget({ kind: 'batch', library: 'قصائد، وزوامل' }, 's/a')).toEqual({ library: 'قصائد، وزوامل', near: [], refused: null });
  });

  it('the folders beside it only suggest: one neighbour or five, the choice is among every library', () => {
    expect(linkTarget({ kind: 'library', library: 'ب' }, 's/a')).toEqual({ library: null, near: ['ب'], refused: null });
    expect(linkTarget({ kind: 'library', library: 'الأفلام التركية، الأفلام الهندية' }, 's/a')).toEqual({ library: null, near: ['الأفلام التركية', 'الأفلام الهندية'], refused: null });
    expect(linkTarget({ kind: 'plan' }, 's/a')).toEqual({ library: null, near: [], refused: null });
  });

  it('a folder the plan leaves out by name, and a whole share, are not linked from the panel', () => {
    const left = linkTarget({ kind: 'excepted', library: 'ج' }, 's/a');
    expect(left.library).toBeNull();
    expect(left.refused).toContain('تستثني');
    for (const hint of [{ kind: 'plan' }, { kind: 'batch', library: 'أ' }, { kind: 'library', library: 'أ' }] as const) expect(linkTarget(hint, 'sa7-08').refused).toContain('مشاركة كاملة');
  });

  it('year folders: "2023", Arabic digits too; half of the folders or more', () => {
    expect(yearNamedFolders(['2023', ' 2024 ', '٢٠٢٦', '1999', '2100', '202', '20234', 'S2023', '2023 مدبلج'])).toEqual(['2023', ' 2024 ', '٢٠٢٦', '1999']);
    expect(holdsYearsDirectly(['2023', '2024', '2026'])).toBe(true);
    expect(holdsYearsDirectly(['2023', 'متفرقات'])).toBe(true);
    expect(holdsYearsDirectly(['2023', 'مسلسل أ', 'مسلسل ب'])).toBe(false);
    expect(holdsYearsDirectly(['مسلسل 2023', 'مسلسل ب'])).toBe(false);
    expect(holdsYearsDirectly([])).toBe(false);
  });
});

describe('link: every guard refuses before anything changes', () => {
  const NEW = `${HINDI}\\2027`;

  it('a whole share (found by the look where a share holds no library) is never linked', async () => {
    const id = folderRow(`${HOST}\\sa7-02`);
    const r = await refusal(ops.link(id, 'الشيلات', 'fares'));
    expect(r).toEqual({ code: 'CONFLICT', message: 'لا يُربط من اللوحة: هذه مشاركة كاملة وليست مجلداً. أبلغ المدير ليحدد أي مجلداتها يصير مكتبة.' });
    untouched();
  });

  it('a folder that is not there, gone, or ignored', async () => {
    expect((await refusal(ops.link(99, undefined, 'fares'))).code).toBe('NOT_FOUND');
    const gone = folderRow(NEW, { sibling: 'المسلسلات الهندية' });
    db.prepare('UPDATE nas_folders SET gone_at = ?').run(S);
    expect((await refusal(ops.link(gone, undefined, 'fares'))).code).toBe('NOT_FOUND');
    db.prepare("UPDATE nas_folders SET gone_at = NULL, status = 'ignored'").run();
    expect((await refusal(ops.link(gone, undefined, 'fares'))).message).toContain('متجاهَل');
    untouched();
  });

  it('the library: the plan\'s one and no other; without the plan a choice is needed, and the neighbours do not bind it', async () => {
    const id = folderRow(NEW, { sibling: 'المسلسلات الهندية' });
    const other = await refusal(ops.link(id, 'الشيلات', 'fares'));
    expect(other).toEqual({ code: 'VALIDATION', message: 'هذا المجلد يُربط بمكتبة «المسلسلات الهندية» وحدها.' });
    hints.set(keyOf(NEW), { kind: 'added', library: 'المسلسلات الهندية' });
    expect((await refusal(ops.link(id, 'الشيلات', 'fares'))).code).toBe('VALIDATION');
    // no plan for it: one neighbour, several, or none, a library must be chosen
    hints.delete(keyOf(NEW));
    for (const sibling of ['المسلسلات الهندية', 'الشيلات، المسلسلات الهندية', null]) {
      db.prepare('UPDATE nas_folders SET sibling_library = ?').run(sibling);
      expect(await refusal(ops.link(id, undefined, 'fares')), String(sibling)).toEqual({ code: 'VALIDATION', message: 'اختر المكتبة التي يتبعها هذا المجلد.' });
    }
    hints.set(keyOf(NEW), { kind: 'excepted', library: 'المسلسلات الهندية' });
    expect((await refusal(ops.link(id, 'المسلسلات الهندية', 'fares'))).message).toContain('خطة المكتبات تستثني هذا المجلد');
    untouched();
  });

  it('a library Jellyfin does not have (the panel never creates one), or one the portal has not met', async () => {
    hints.delete(keyOf(NEW));
    const id = folderRow(NEW);
    expect((await refusal(ops.link(id, 'مكتبة جديدة', 'fares'))).message).toBe('مكتبة «مكتبة جديدة» غير موجودة في Jellyfin بعد. إنشاء مكتبة جديدة يكون من السيرفر (سكربت الدُّفَع)، لا من هنا.');
    libs.push({ Name: 'مكتبة جديدة', ItemId: ID(3), CollectionType: 'tvshows', Locations: [`${HOST}\\sa7-04\\x`] });
    expect((await refusal(ops.link(id, 'مكتبة جديدة', 'fares'))).message).toContain('لم تصل البوابة بعد');
    db.prepare("INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES (3, ?, 'مكتبة جديدة', 'series', 'gone')").run(ID(3));
    expect((await refusal(ops.link(id, 'مكتبة جديدة', 'fares'))).message).toContain('لم تصل البوابة بعد');
    untouched();
  });

  it('a numbered twin, or two libraries of one kind on one folder: fixed on the server first', async () => {
    const id = folderRow(NEW, { sibling: 'المسلسلات الهندية' });
    libs.push({ Name: 'المسلسلات الهندية2', ItemId: ID(9), CollectionType: 'tvshows', Locations: [`${HINDI}\\2020`] });
    expect((await refusal(ops.link(id, undefined, 'fares'))).message).toContain('مكتبة مكررة («المسلسلات الهندية2»)');
    (libs[2] as VirtualFolderInfo).Name = 'هندي آخر';
    expect((await refusal(ops.link(id, undefined, 'fares'))).message).toContain('مكتبتان من النوع نفسه على مجلد واحد («المسلسلات الهندية» و«هندي آخر»)');
    untouched();
  });

  it('a folder that is already a library folder, inside one, or around one', async () => {
    const same = folderRow(`${HINDI}\\2020`, { sibling: 'المسلسلات الهندية' });
    expect((await refusal(ops.link(same, 'المسلسلات الهندية', 'fares'))).message).toBe('هذا المجلد مربوط أصلاً بمكتبة «المسلسلات الهندية». اضغط «مزامنة مكتبة» بدل الربط.');
    const inside = folderRow(`${HINDI}\\2020\\مسلسل قديم`, { sibling: 'المسلسلات الهندية' });
    expect((await refusal(ops.link(inside, 'المسلسلات الهندية', 'fares'))).message).toContain('داخل مجلد مكتبة «المسلسلات الهندية» أو يحتويه');
    const around = folderRow(HINDI);
    expect((await refusal(ops.link(around, 'المسلسلات الهندية', 'fares'))).message).toContain('داخل مجلد مكتبة «المسلسلات الهندية» أو يحتويه');
    // of another library too: the songs' folder cannot go under the series
    const songs = folderRow(`${SONGS}\\قديم`);
    expect((await refusal(ops.link(songs, 'المسلسلات الهندية', 'fares'))).message).toContain('داخل مجلد مكتبة «الشيلات»');
    untouched();
  });

  it('a folder holding the seasons of one series directly: a series library refuses it and says what to do', async () => {
    hindi()['وادي'] = { S5: { 'e1.mkv': 1 }, S6: { 'e1.mkv': 1 }, S10: { 'e1.mkv': 1 }, صور: { 'p.jpg': 1 } };
    const id = folderRow(`${HINDI}\\وادي`, { sibling: 'المسلسلات الهندية' });
    const r = await refusal(ops.link(id, 'المسلسلات الهندية', 'fares'));
    expect(r.code).toBe('CONFLICT');
    expect(r.message).toBe(
      'هذا المجلد فيه مواسم مسلسل واحد مباشرة (S5، S6، S10). لو رُبط هكذا لظهر كل موسم مسلسلاً. أنشئ داخله مجلداً باسم المسلسل وانقل إليه مجلدات المواسم (من File Station)، ثم اضغط «ربط ومزامنة» مرة أخرى.',
    );
    untouched();
  });

  it('no file of the library\'s kind; a path Jellyfin cannot read; a folder the NAS does not answer for', async () => {
    const songsInSeries = folderRow(`${HOST}\\sa7-02\\شيلات 2027`);
    expect((await refusal(ops.link(songsInSeries, 'المسلسلات الهندية', 'fares'))).message).toBe('لا ملفات فيديو في هذا المجلد تقرؤها هذه المكتبة.');
    const id = folderRow(NEW, { sibling: 'المسلسلات الهندية' });
    expect((await refusal(ops.link(id, 'الشيلات', 'fares'))).code).toBe('VALIDATION');
    jfCannotRead.add(NEW);
    expect((await refusal(ops.link(id, undefined, 'fares'))).message).toBe('Jellyfin لا يستطيع قراءة هذا المسار. تأكد من صلاحية المشاركة على الـ NAS.');
    unreadable.add(NEW);
    expect((await refusal(ops.link(id, undefined, 'fares'))).message).toContain('تعذّرت قراءة المجلد على الـ NAS');
    untouched();
  });

  it('the batch script holds the lock, Jellyfin is scanning, the panel\'s own scan runs, Jellyfin is down, no admin key', async () => {
    const id = folderRow(NEW, { sibling: 'المسلسلات الهندية' });
    new LibrariesLock(lockFile, () => true, 9001).take('7', NOW);
    expect((await refusal(ops.link(id, undefined, 'fares'))).message).toBe('سكربت الدُّفَع يعمل الآن على السيرفر ويغيّر المكتبات. انتظر انتهاءه ثم أعد المحاولة.');
    expect(JSON.parse(readFileSync(lockFile, 'utf8')).pid, 'the script keeps its lock').toBe(9001);
    rmSync(lockFile);

    task = { State: 'Running', CurrentProgressPercentage: 41.7 };
    expect((await refusal(ops.link(id, undefined, 'fares'))).message).toContain('Jellyfin يفحص المكتبات الآن (41%)');
    task = { State: 'Idle' };
    (libs[1] as VirtualFolderInfo).RefreshStatus = 'Active';
    expect((await refusal(ops.link(id, undefined, 'fares'))).message).toContain('Jellyfin يفحص مكتبة «الشيلات» الآن');
    (libs[1] as VirtualFolderInfo).RefreshStatus = 'Idle';
    scanner.current = { phase: 'scan', progress: 3 };
    expect((await refusal(ops.link(id, undefined, 'fares'))).message).toBe('تحديث المكتبة جارٍ الآن، انتظر انتهاءه.');
    scanner.current = null;
    jfDown = true;
    expect((await refusal(ops.link(id, undefined, 'fares'))).code).toBe('JELLYFIN_DOWN');
    jfDown = false;
    jf.hasAdminKey = false;
    expect((await refusal(ops.link(id, undefined, 'fares'))).code).toBe('JELLYFIN_DOWN');
    jf.hasAdminKey = true;
    untouched();
  });
});

describe('link: the steps and the proof', () => {
  const NEW = `${HINDI}\\2027`;

  it('adds the folder to the suggested library, scans that library alone, and proves 3 of 3 files in 2 titles', async () => {
    const id = folderRow(NEW, { sibling: 'المسلسلات الهندية' });
    let release: () => void = () => undefined;
    scanner.gate = new Promise((r) => (release = r));
    const { opId } = await ops.link(id, undefined, 'fares');
    // while it runs: the lock is ours, the step is the scan, the alert is already gone
    for (let i = 0; i < 20 && scanner.started.length === 0; i++) await new Promise((r) => setImmediate(r));
    expect(JSON.parse(readFileSync(lockFile, 'utf8'))).toMatchObject({ pid: process.pid, batch: 'admin-link' });
    expect(ops.running).toBe(opId);
    expect(ops.view(opId)).toMatchObject({ kind: 'link', status: 'running', step: 'scan', scanPhase: 'scan', scanProgress: 40, library: 'المسلسلات الهندية', sectionId: 1, startedBy: 'fares', result: null });
    expect(db.prepare('SELECT gone_at FROM nas_folders WHERE id = ?').get(id)).toEqual({ gone_at: S });
    expect((await refusal(ops.link(id, undefined, 'fares'))).message).toBe('عملية ربط أو مزامنة جارية الآن، انتظر انتهاءها.');
    expect((await refusal(ops.sync(1, 'fares'))).message).toBe('عملية ربط أو مزامنة جارية الآن، انتظر انتهاءها.');
    release();

    const op = await finished(opId);
    expect(jfCalls).toEqual([`canRead ${NEW}`, `add المسلسلات الهندية <- ${NEW}`]);
    expect(scanner.started, 'that library alone, once').toEqual([1]);
    expect(op).toMatchObject({ status: 'ok', step: 'done', message: 'تم: أُضيف المسار وظهر 3 من 3 ملف (الأعمال: 2).', finishedAt: new Date(NOW).toISOString(), scanPhase: null });
    expect(op.folder).toEqual({ id, path: NEW, name: '2027' });
    const proof = op.result as LinkProof;
    expect(proof).toMatchObject({ added: true, scan: 'library', nasFiles: 3, nasCounted: true, portalFiles: 3, missingCount: 0, missing: [], titleCount: 2, visible: true });
    expect(proof.titles.map((t) => t.name).sort()).toEqual(['آخر', 'مسلسل جديد']);
    expect(proof.titles.every((t) => t.kind === 'series' && typeof t.id === 'string')).toBe(true);
    expect(libs[0]?.Locations).toEqual([`${HINDI}\\2020`, NEW]);
    expect(existsSync(lockFile), 'the lock is left').toBe(false);
    expect(ops.running).toBeNull();
    expect(ops.recent(5).map((o) => o.id)).toEqual([opId]);
  });

  it('with no suggestion the chosen library is used; a section that subscribers do not see yet is said', async () => {
    db.prepare("UPDATE sections SET status = 'pending' WHERE id = 2").run();
    const id = folderRow(`${HOST}\\sa7-02\\شيلات 2027`);
    const op = await finished((await ops.link(id, 'الشيلات', 'fares')).opId);
    expect(op.message).toBe('تم: أُضيف المسار وظهر 2 من 2 ملف (الأعمال: 1). القسم غير ظاهر للمشتركين بعد: فعّله من «الأقسام».');
    expect(op.result).toMatchObject({ nasFiles: 2, portalFiles: 2, visible: false });
  });

  it('ق-05.6: the library\'s own scan read nothing of the new folder -> every library is scanned once, and the proof says which scan it took', async () => {
    const id = folderRow(NEW, { sibling: 'المسلسلات الهندية' });
    scanner.libraryScanReads = (folder) => folder !== NEW;
    const op = await finished((await ops.link(id, undefined, 'fares')).opId);
    expect(scanner.started, 'the library, then all, and no third').toEqual([1, null]);
    expect(op).toMatchObject({ status: 'ok', message: 'تم: أُضيف المسار وظهر 3 من 3 ملف (الأعمال: 2).' });
    expect(op.result).toMatchObject({ scan: 'all', portalFiles: 3 });
  });

  it('some files did not arrive: partial, with their names', async () => {
    const id = folderRow(NEW, { sibling: 'المسلسلات الهندية' });
    scanner.skip.add(`${NEW}\\مسلسل جديد\\S1\\e2.mkv`);
    const op = await finished((await ops.link(id, undefined, 'fares')).opId);
    expect(scanner.started).toEqual([1]);
    expect(op).toMatchObject({ status: 'partial', message: 'أُضيف المسار وظهر 2 من 3 ملف (الأعمال: 2). بعض الملفات لم يظهر.' });
    expect(op.result).toMatchObject({ portalFiles: 2, missingCount: 1, missing: ['مسلسل جديد/S1/e2.mkv'] });
  });

  it('nothing arrived even after the full scan: failed, the folder stays added and its alert stays gone', async () => {
    const id = folderRow(NEW, { sibling: 'المسلسلات الهندية' });
    for (const f of filesOf(NEW)) scanner.skip.add(f);
    const op = await finished((await ops.link(id, undefined, 'fares')).opId);
    expect(scanner.started).toEqual([1, null]);
    expect(op).toMatchObject({ status: 'failed', message: 'أُضيف المسار، لكن لم يظهر منه شيء في البوابة (0 من 3 ملف).' });
    expect(op.result).toMatchObject({ added: true, scan: 'all', nasFiles: 3, portalFiles: 0, missingCount: 3, titleCount: 0 });
    expect(libs[0]?.Locations).toContain(NEW);
    expect(db.prepare('SELECT gone_at FROM nas_folders WHERE id = ?').get(id)).toEqual({ gone_at: S });
    expect(existsSync(lockFile)).toBe(false);
  });

  it('the scan or the sync did not end well: the proof is still taken, and the result says what went wrong', async () => {
    const id = folderRow(NEW, { sibling: 'المسلسلات الهندية' });
    scanner.scanStatus = 'failed';
    const op = await finished((await ops.link(id, undefined, 'fares')).opId);
    expect(op.status).toBe('failed');
    expect(op.message).toBe('أُضيف المسار، لكن لم يظهر منه شيء في البوابة (0 من 3 ملف). فحص Jellyfin لم يكتمل (Jellyfin did not answer for 10 minutes).');

    // a sync that was not started (another kept running): the files are not in the catalogue
    libs[0]?.Locations?.pop();
    db.prepare('UPDATE nas_folders SET gone_at = NULL').run();
    scanner.scanStatus = 'ok';
    scanner.syncStatus = null;
    const second = await finished((await ops.link(id, undefined, 'fares')).opId);
    expect(second.message).toContain('مزامنة الفهرس لم تبدأ');
  });

  it('Jellyfin refuses the add, or accepts it and does not list the folder: failed before any scan, the alert stays', async () => {
    const id = folderRow(NEW, { sibling: 'المسلسلات الهندية' });
    addFails = new Error('HTTP 500');
    const refused = await finished((await ops.link(id, undefined, 'fares')).opId);
    expect(refused).toMatchObject({ status: 'failed', message: 'Jellyfin رفض إضافة المسار: HTTP 500', result: null });
    addFails = null;
    addIsLost = true;
    const lost = await finished((await ops.link(id, undefined, 'fares')).opId);
    expect(lost).toMatchObject({ status: 'failed', message: 'Jellyfin قبل الطلب لكنه لا يُظهر المسار بين مسارات المكتبة. لم يُفحص شيء.' });
    expect(scanner.started).toEqual([]);
    expect(db.prepare('SELECT gone_at FROM nas_folders WHERE id = ?').get(id)).toEqual({ gone_at: null });
    expect(existsSync(lockFile)).toBe(false);
    expect(ops.running).toBeNull();
  });

  it('an add whose answer was lost (a slow Jellyfin) but that did happen goes on: the folder is looked for, not guessed', async () => {
    const id = folderRow(NEW, { sibling: 'المسلسلات الهندية' });
    const real = jf.addLibraryPath;
    jf.addLibraryPath = async (name: string, folder: string) => {
      await real(name, folder);
      throw new Error('Jellyfin did not answer POST /Library/VirtualFolders/Paths within 120000 ms');
    };
    try {
      const op = await finished((await ops.link(id, undefined, 'fares')).opId);
      expect(op).toMatchObject({ status: 'ok', message: 'تم: أُضيف المسار وظهر 3 من 3 ملف (الأعمال: 2).' });
      expect(jfCalls.filter((c) => c.startsWith('add')), 'asked once: never a second add').toHaveLength(1);
    } finally {
      jf.addLibraryPath = real;
    }
  });

  it('the scan that does not start is a failed operation, not a stuck one', async () => {
    const id = folderRow(NEW, { sibling: 'المسلسلات الهندية' });
    scanner.startFails = new AppError('JELLYFIN_DOWN');
    const op = await finished((await ops.link(id, undefined, 'fares')).opId);
    expect(op.status).toBe('failed');
    expect(op.message).toContain('الفحص لم يبدأ');
    expect(ops.running).toBeNull();
    expect(existsSync(lockFile)).toBe(false);
  });
});

describe('ق-05.11 to ق-05.13: any library, a folder of year folders, and the plan', () => {
  // the owner's case of 2026-12-06: \\…\sa7-05\SA7\المسلسلات الاسيوية, beside the folders of other libraries
  const ASIAN = `${HOST}\\sa7-05\\SA7\\المسلسلات الاسيوية`;
  beforeEach(() => {
    tree['sa7-05'] = {
      SA7: {
        'المسلسلات الاسيوية': {
          2023: { 'مسلسل أ': { S1: { 'e1.mkv': 1 } } },
          2024: { 'مسلسل ب': { 'e1.mkv': 1, 'e2.mkv': 1 } },
          2025: { 'ملصقات': { 'p.jpg': 1 } },
          2026: { 'مسلسل ج': { 'e1.mkv': 1 } },
        },
        sa7: { 'المسلسلات الاسيوية': { 2020: { 'مسلسل قديم': { 'e1.mkv': 1 } } } },
      },
    };
    libs.push({ Name: 'المسلسلات الآسيوية', ItemId: ID(5), CollectionType: 'tvshows', Locations: [`${HOST}\\sa7-05\\SA7\\sa7\\المسلسلات الاسيوية\\2020`], RefreshStatus: 'Idle' });
    libs.push({ Name: 'الأفلام الآسيوية', ItemId: ID(6), CollectionType: 'movies', Locations: [`${HOST}\\sa7-02\\افلام`], RefreshStatus: 'Idle' });
    db.prepare("INSERT INTO sections (id, jf_id, jf_name, jf_collection_type, kind, status, sort_order) VALUES (5, ?, 'المسلسلات الآسيوية', 'tvshows', 'series', 'active', 5), (6, ?, 'الأفلام الآسيوية', 'movies', 'movies', 'active', 6)").run(ID(5), ID(6));
  });

  it('a library that is not among the neighbours is accepted; the year folders are added one by one, and the plan learns of the folder', async () => {
    const id = folderRow(ASIAN, { sibling: 'الشيلات، قسم الأطفال' });
    const op = await finished((await ops.link(id, 'المسلسلات الآسيوية', 'fares')).opId);
    // the folder itself is never given to Jellyfin: "2023" would be a series. The year without video is left out.
    expect(jfCalls.filter((c) => c.startsWith('add'))).toEqual([`add المسلسلات الآسيوية <- ${ASIAN}\\2023`, `add المسلسلات الآسيوية <- ${ASIAN}\\2024`, `add المسلسلات الآسيوية <- ${ASIAN}\\2026`]);
    expect(scanner.started).toEqual([5]);
    expect(op).toMatchObject({ status: 'ok', library: 'المسلسلات الآسيوية', message: 'تم: أُضيفت مجلداته (2023، 2024، 2026) وظهر 4 من 4 ملف (الأعمال: 3).' });
    const proof = op.result as LinkProof;
    expect(proof).toMatchObject({ added: true, each: ['2023', '2024', '2026'], notAdded: [], plan: 'recorded', nasFiles: 4, portalFiles: 4, missingCount: 0, titleCount: 3 });
    expect(proof.titles.map((t) => t.name).sort()).toEqual(['مسلسل أ', 'مسلسل ب', 'مسلسل ج']);
    expect(recorded).toEqual([{ library: 'المسلسلات الآسيوية', path: 'sa7-05/SA7/المسلسلات الاسيوية', each: true, at: new Date(NOW).toISOString(), by: 'fares' }]);
    expect(db.prepare('SELECT gone_at FROM nas_folders WHERE id = ?').get(id)).toEqual({ gone_at: S });
  });

  it('the same folder given to a library of films is one path: films are found at any depth', async () => {
    const id = folderRow(ASIAN, { sibling: 'الشيلات' });
    const op = await finished((await ops.link(id, 'الأفلام الآسيوية', 'fares')).opId);
    expect(jfCalls.filter((c) => c.startsWith('add'))).toEqual([`add الأفلام الآسيوية <- ${ASIAN}`]);
    expect(op.result).toMatchObject({ each: null, notAdded: [], plan: 'recorded', added: true });
    expect(recorded).toEqual([{ library: 'الأفلام الآسيوية', path: 'sa7-05/SA7/المسلسلات الاسيوية', each: false, at: new Date(NOW).toISOString(), by: 'fares' }]);
  });

  it('video files lying beside the year folders belong to no path: the proof names them', async () => {
    (((tree['sa7-05'] as Tree).SA7 as Tree)['المسلسلات الاسيوية'] as Tree)['حلقة تائهة.mkv'] = 1;
    const id = folderRow(ASIAN);
    const op = await finished((await ops.link(id, 'المسلسلات الآسيوية', 'fares')).opId);
    expect(op.status).toBe('partial');
    expect(op.result).toMatchObject({ nasFiles: 5, portalFiles: 4, missingCount: 1, missing: ['حلقة تائهة.mkv'] });
  });

  it('a series with its seasons lying among the year folders: refused before anything, naming it', async () => {
    (((tree['sa7-05'] as Tree).SA7 as Tree)['المسلسلات الاسيوية'] as Tree)['مسلسل تائه'] = { S1: { 'e1.mkv': 1 }, S2: { 'e1.mkv': 1 } };
    const id = folderRow(ASIAN);
    const r = await refusal(ops.link(id, 'المسلسلات الآسيوية', 'fares'));
    expect(r).toEqual({ code: 'CONFLICT', message: 'هذا المجلد فيه مجلدات سنوات، ومعها «مسلسل تائه» وفيه مواسم مسلسل مباشرة. انقل «مسلسل تائه» إلى داخل مجلد سنته (من File Station)، ثم اضغط «ربط ومزامنة» مرة أخرى.' });
    untouched();
    expect(recorded).toEqual([]);
  });

  it('Jellyfin adds some of the year folders and not one: partial, the missing one named, the rest scanned and proved', async () => {
    const id = folderRow(ASIAN);
    const real = jf.addLibraryPath;
    jf.addLibraryPath = async (name: string, folder: string) => {
      if (folder.endsWith('2024')) throw new Error('HTTP 400');
      await real(name, folder);
    };
    try {
      const op = await finished((await ops.link(id, 'المسلسلات الآسيوية', 'fares')).opId);
      expect(op).toMatchObject({ status: 'partial', message: 'ظهر 2 من 4 ملف (الأعمال: 2)، لكن Jellyfin لم يُضف: «2024».' });
      expect(op.result).toMatchObject({ added: false, each: ['2023', '2024', '2026'], notAdded: ['2024'], plan: 'recorded', portalFiles: 2, missingCount: 2 });
    } finally {
      jf.addLibraryPath = real;
    }
  });

  it('the plan: a folder it already names is not written again; a file that cannot be written is said, and the link stands', async () => {
    const named = folderRow(`${HINDI}\\2027`);
    const first = await finished((await ops.link(named, undefined, 'fares')).opId);
    expect(first.result).toMatchObject({ plan: 'already', each: null });
    expect(recorded).toEqual([]);

    recordFails = true;
    const id = folderRow(ASIAN);
    const op = await finished((await ops.link(id, 'المسلسلات الآسيوية', 'fares')).opId);
    expect(op).toMatchObject({ status: 'partial', message: 'أُضيفت مجلداته (2023، 2024، 2026) وظهر 4 من 4 ملف (الأعمال: 3). تعذّر تسجيل المسار في خطة المكتبات؛ أبلغ المدير.' });
    expect(op.result).toMatchObject({ plan: 'failed', added: true, portalFiles: 4 });
    expect(libs.find((l) => l.Name === 'المسلسلات الآسيوية')?.Locations).toHaveLength(4);
  });

  it('nothing is written to the plan when Jellyfin added nothing', async () => {
    const id = folderRow(ASIAN);
    addFails = new Error('HTTP 500');
    const op = await finished((await ops.link(id, 'المسلسلات الآسيوية', 'fares')).opId);
    expect(op.status).toBe('failed');
    expect(recorded).toEqual([]);
  });
});

describe('sync: a folder put inside a folder a library already holds', () => {
  it('one library: scanned and synced alone; the proof names what is new and the folders that show nothing', async () => {
    // the catalogue as it was: the old series is known
    await scanner.start(1);
    await scanner.done;
    scanner.started = [];
    const hindi2020 = hindi()['2020'] as Tree;
    hindi2020['مسلسل وصل'] = { 'e1.mkv': 1, 'e2.mkv': 1 };
    hindi2020['لم يُقرأ'] = { 'e1.mkv': 1 };
    hindi2020['صور فقط'] = { 'p.jpg': 1 };
    scanner.skip.add(`${HINDI}\\2020\\لم يُقرأ\\e1.mkv`);

    const { opId } = await ops.sync(1, 'fares');
    expect(existsSync(lockFile), 'a sync changes no library: no lock').toBe(false);
    const op = await finished(opId);
    expect(scanner.started).toEqual([1]);
    expect(op).toMatchObject({ kind: 'sync', status: 'partial', library: 'المسلسلات الهندية', sectionId: 1, folder: null, message: 'أعمال جديدة: 1، ملفات جديدة: 2. مجلدات فيها ملفات ولم يظهر لها عمل: 1.' });
    const proof = op.result as SyncProof;
    expect(proof).toMatchObject({ newTitleCount: 1, newFiles: 2, notShownCount: 1, checkedAll: true });
    expect(proof.newTitles.map((t) => t.name)).toEqual(['مسلسل وصل']);
    expect(proof.notShown).toEqual([{ name: 'لم يُقرأ', path: `${HINDI}\\2020\\لم يُقرأ`, library: 'المسلسلات الهندية', files: 1 }]);
  });

  it('every library: one full scan; nothing new is said plainly and is ok', async () => {
    await scanner.start(null);
    await scanner.done;
    scanner.started = [];
    const op = await finished((await ops.sync(null, 'fares')).opId);
    expect(scanner.started).toEqual([null]);
    expect(op).toMatchObject({ status: 'ok', step: 'done', library: null, sectionId: null, message: 'لا جديد في هذه المزامنة.' });
    expect(op.result).toEqual({ newTitleCount: 0, newTitles: [], newFiles: 0, notShownCount: 0, notShown: [], checkedAll: true });
  });

  it('new files inside a title that exists are counted as files, not as a title', async () => {
    await scanner.start(1);
    await scanner.done;
    ((hindi()['2020'] as Tree)['مسلسل قديم'] as Tree)['e2.mkv'] = 1;
    const op = await finished((await ops.sync(1, 'fares')).opId);
    expect(op).toMatchObject({ status: 'ok', message: 'لا عمل جديد؛ ملفات جديدة في أعمال موجودة: 1.' });
  });

  it('refuses a section that is not there, a library gone from Jellyfin, and a scan already running; a failed scan is a failed sync', async () => {
    expect((await refusal(ops.sync(77, 'fares'))).code).toBe('NOT_FOUND');
    libs.pop();
    expect((await refusal(ops.sync(2, 'fares'))).message).toBe('هذه المكتبة لم تعد في Jellyfin.');
    task = { State: 'Running', CurrentProgressPercentage: 5 };
    expect((await refusal(ops.sync(1, 'fares'))).code).toBe('CONFLICT');
    task = { State: 'Idle' };
    expect(db.prepare('SELECT count(*) AS n FROM nas_ops').get()).toEqual({ n: 0 });
    scanner.scanStatus = 'failed';
    const op = await finished((await ops.sync(1, 'fares')).opId);
    expect(op.status).toBe('failed');
    expect(op.message).toContain('فحص Jellyfin لم يكتمل');
    expect(ops.running).toBeNull();
  });
});

describe('what a stop leaves, and the nightly clean-up', () => {
  it('an operation left running by a backend that stopped is marked interrupted at the next start', () => {
    db.prepare("INSERT INTO nas_ops (kind, status, step, started_at) VALUES ('link', 'running', 'scan', ?), ('sync', 'ok', 'done', ?)").run(S - 50, S - 40);
    expect(ops.recoverInterrupted()).toBe(1);
    expect(db.prepare('SELECT status, step, finished_at FROM nas_ops ORDER BY id').all()).toEqual([
      { status: 'interrupted', step: 'done', finished_at: S },
      { status: 'ok', step: 'done', finished_at: null },
    ]);
    expect(ops.view(1)?.message).toContain('توقفت الخلفية أثناء العملية');
    expect(ops.recoverInterrupted()).toBe(0);
  });

  it('keeps the last 200 operations', () => {
    const add = db.prepare("INSERT INTO nas_ops (kind, status, step, started_at) VALUES ('sync', 'ok', 'done', ?)");
    for (let i = 0; i < OPS_KEEP + 5; i++) add.run(S + i);
    expect(deleteOldNasRows(db, S)).toBe(5);
    expect(db.prepare('SELECT min(id) AS first, count(*) AS n FROM nas_ops').get()).toEqual({ first: 6, n: OPS_KEEP });
  });
});

// the lock file written by the batch script is read as the script writes it
it('a lock left by a batch script that is gone is taken over', async () => {
  new LibrariesLock(lockFile, () => true, 4242).take('7', NOW); // 4242 is not alive for ours
  const id = folderRow(`${HINDI}\\2027`, { sibling: 'المسلسلات الهندية' });
  const op = await finished((await ops.link(id, undefined, 'fares')).opId);
  expect(op.status).toBe('ok');
});
