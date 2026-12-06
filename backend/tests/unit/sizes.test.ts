// Decision ق-09 (T127) — what each title takes on the NAS: its unit from the catalogue, the
// measuring of a folder and of files, and the meter that keeps title_sizes (data-model.md "011_stale").

import { beforeEach, describe, expect, it } from 'vitest';
import { nightlyCleanup } from '../../src/db/housekeeping.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import {
  RUNS_KEEP, SIZE_LIMITS, SizeMeter, Unreachable, applyPlan, measureFiles, measureFolder, planUnits, sizeOfFile, type SizeOf,
} from '../../src/nas/sizes.js';
import type { DirEntry, ListDir } from '../../src/nas/watch.js';

const HOST = '192.168.50.233';
const N = (p: string): string => `\\\\${HOST}\\${p.replace(/\//g, '\\')}`;
const GB = 1024 ** 3;
const hex = (n: number, p = 'a') => `${p}${n.toString(16).padStart(31, '0')}`;

let db: Db;
let fileNo = 0;
beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db);
  fileNo = 0;
  db.raw.exec(`INSERT INTO sync_runs (id, kind, source, status, items_changed) VALUES (1, 'full', 'boot', 'ok', 5);
    INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES (1, 's1', 'الأفلام', 'movies', 'active'), (2, 's2', 'المسلسلات', 'series', 'active'), (3, 's3', 'شيلات', 'audio', 'active');`);
});

function title(id: number, kind: 'movie' | 'series' | 'video' | 'audio', o: { folder?: string; files: [string | null, number | null][] }): void {
  db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, folder) VALUES (?, ?, ?, ?, ?, 'x', 0, 'x', 1, ?)`)
    .run(id, hex(id), kind === 'series' ? 2 : kind === 'audio' ? 3 : 1, kind, `عمل ${id}`, o.folder ?? null);
  for (const [path, size] of o.files) {
    fileNo += 1;
    db.prepare(`INSERT INTO media_files (jf_source_id, jf_item_id, title_id, version_index, file_name, nas_path, size, seen_run) VALUES (?, ?, ?, ?, 'f', ?, ?, 1)`)
      .run(hex(fileNo, 'f'), hex(id), id, fileNo, path, size);
  }
}
const unit = (id: number) => planUnits(db, HOST).find((u) => u.titleId === id);

// ------------------------------------------------------------------ a NAS in memory
type Tree = { [name: string]: Tree | number };
class FakeNas {
  tree: Tree;
  /** Paths that fail, with the error code they fail with. */
  broken = new Map<string, string>();
  listed: string[] = [];
  sized: string[] = [];
  constructor(tree: Tree) {
    this.tree = tree;
  }
  private at(path: string): Tree | number | undefined {
    const parts = path.replace(/^\\\\/, '').split('\\');
    if (parts.shift() !== HOST) return undefined;
    let node: Tree | number | undefined = this.tree;
    for (const p of parts) node = typeof node === 'object' ? node[p] : undefined;
    return node;
  }
  private fail(path: string): void {
    const code = this.broken.get(path);
    if (code) throw Object.assign(new Error(code), { code });
  }
  list: ListDir = async (path) => {
    this.listed.push(path);
    this.fail(path);
    const node = this.at(path);
    if (typeof node !== 'object') throw Object.assign(new Error('no such folder'), { code: node === undefined ? 'ENOENT' : 'ENOTDIR' });
    return Object.entries(node).map(([name, v]): DirEntry => ({ name, dir: typeof v === 'object' }));
  };
  size: SizeOf = async (path) => {
    this.sized.push(path);
    this.fail(path);
    const node = this.at(path);
    if (typeof node !== 'number') throw Object.assign(new Error('no such file'), { code: 'ENOENT' });
    return node;
  };
}
const opts = (nas: FakeNas, limits = {}) => ({ list: nas.list, size: nas.size, sep: '\\', limits: { ...SIZE_LIMITS, ...limits } });

describe('planUnits: what is measured for a title, from the catalogue alone', () => {
  it('a series is its own folder as Jellyfin gave it; its size, until measured, is what Jellyfin read', () => {
    title(1, 'series', { folder: N('sa7-05/المسلسلات/2024/ليالي الحصن'), files: [[N('sa7-05/المسلسلات/2024/ليالي الحصن/S1/01.mp4'), 700], [N('sa7-05/المسلسلات/2024/ليالي الحصن/S2/01.mp4'), 800], [N('sa7-05/المسلسلات/2024/ليالي الحصن/S2/02.mp4'), null]] });
    expect(unit(1)).toEqual({ titleId: 1, unit: 'folder', path: N('sa7-05/المسلسلات/2024/ليالي الحصن'), share: 'sa7-05', files: [], estBytes: 1500, estFiles: 3 });
  });

  it('a series with no folder recorded yet (before the first full sync): the folder that holds all its files', () => {
    title(1, 'series', { files: [[N('SA7-05/tv/X/S1/01.mp4'), 1], [N('SA7-05/tv/X/S1/02.mp4'), 1]] });
    title(2, 'series', { files: [[N('sa7-05/tv/Y/S1/01.mp4'), 1], [N('sa7-05/tv/Y/S2/01.mp4'), 1]] });
    expect(unit(1)).toMatchObject({ unit: 'folder', path: N('SA7-05/tv/X/S1'), share: 'sa7-05' });
    expect(unit(2)).toMatchObject({ unit: 'folder', path: N('sa7-05/tv/Y') });
    // a series whose folder lies straight in a share is a folder all the same
    title(3, 'series', { files: [[N('sa7-07/Z/01.mp4'), 1], [N('sa7-07/Z/02.mp4'), 1]] });
    expect(unit(3)).toMatchObject({ unit: 'folder', path: N('sa7-07/Z') });
  });

  it('a folder that holds another title\'s files is nobody\'s to take whole: the deeper folder that is its own, else its files', () => {
    // Jellyfin shows the year folder as one "series" (a library given a folder of years), and a real series inside it
    title(1, 'series', { folder: N('sa7-05/tv/2023'), files: [[N('sa7-05/tv/2023/أ/01.mp4'), 10], [N('sa7-05/tv/2023/أ/02.mp4'), 10]] });
    title(2, 'series', { folder: N('sa7-05/tv/2023/ب'), files: [[N('sa7-05/tv/2023/ب/01.mp4'), 5]] });
    expect(unit(1)).toMatchObject({ unit: 'folder', path: N('sa7-05/tv/2023/أ') });
    expect(unit(2)).toMatchObject({ unit: 'folder', path: N('sa7-05/tv/2023/ب') });
    // two series whose files lie side by side in one folder
    title(3, 'series', { folder: N('sa7-05/mix'), files: [[N('sa7-05/mix/a1.mp4'), 3], [N('sa7-05/mix/a2.mp4'), 4]] });
    title(4, 'movie', { files: [[N('sa7-05/mix/film.mkv'), 9]] });
    expect(unit(3)).toEqual({ titleId: 3, unit: 'files', path: N('sa7-05/mix'), share: 'sa7-05', files: [N('sa7-05/mix/a1.mp4'), N('sa7-05/mix/a2.mp4')], estBytes: 7, estFiles: 2 });
  });

  it('a film is its file, never its folder (a year folder holds other films); several versions: the folder that holds them', () => {
    title(1, 'movie', { files: [[N('sa7-02/الافلام/2026/فيلم.mkv'), 4 * GB]] });
    title(2, 'movie', { files: [[N('sa7-02/الافلام/فيلمان/a.mkv'), 10], [N('sa7-02/الافلام/فيلمان/b.mp4'), 20]] });
    title(3, 'video', { files: [[N('sa7-02/x.mp4'), 1], [N('sa7-03/x.mp4'), 2]] });
    title(4, 'movie', { files: [[N('sa7-02/root-a.mp4'), 1], [N('sa7-02/root-b.mp4'), 2]] });
    expect(unit(1)).toEqual({ titleId: 1, unit: 'files', path: N('sa7-02/الافلام/2026/فيلم.mkv'), share: 'sa7-02', files: [N('sa7-02/الافلام/2026/فيلم.mkv')], estBytes: 4 * GB, estFiles: 1 });
    expect(unit(2)).toMatchObject({ unit: 'files', path: N('sa7-02/الافلام/فيلمان'), estBytes: 30, estFiles: 2 });
    // in two shares, or straight in a share: no folder to name; the first file
    expect(unit(3)).toMatchObject({ unit: 'files', path: N('sa7-02/x.mp4'), files: [N('sa7-02/x.mp4'), N('sa7-03/x.mp4')] });
    expect(unit(4)).toMatchObject({ unit: 'files', path: N('sa7-02/root-a.mp4') });
    // folders of one name in two shares are two folders: no one folder holds both files
    title(5, 'movie', { files: [[N('sa7-02/same/a.mkv'), 1], [N('sa7-03/same/a.mkv'), 2]] });
    expect(unit(5)).toMatchObject({ unit: 'files', path: N('sa7-02/same/a.mkv') });
    title(6, 'series', { files: [[N('sa7-02/show/01.mp4'), 1], [N('sa7-03/show/02.mp4'), 2]] });
    expect(unit(6)).toMatchObject({ unit: 'files', path: N('sa7-02/show/01.mp4'), files: [N('sa7-02/show/01.mp4'), N('sa7-03/show/02.mp4')] });
  });

  it('sound files are left out, and so is what has no file on the NAS', () => {
    title(1, 'audio', { files: [[N('sa7-04/شيلات/a.mp3'), 5]] });
    title(2, 'movie', { files: [['C:\\local\\film.mkv', 5], [null, 5], ['\\\\10.0.0.9\\other\\film.mkv', 5]] });
    title(3, 'movie', { files: [] });
    title(4, 'movie', { files: [['C:\\local\\copy.mkv', 5], [N('sa7-02/الافلام/real.mkv'), 7]] });
    expect(planUnits(db, HOST).map((u) => [u.titleId, u.estBytes, u.files])).toEqual([[4, 7, [N('sa7-02/الافلام/real.mkv')]]]);
  });

  it('a folder is the same folder in other capitals; a sound file under a series\' folder is another title\'s file', () => {
    title(1, 'series', { folder: N('sa7-05/TV/Show'), files: [[N('sa7-05/tv/show/01.mp4'), 1]] });
    expect(unit(1)).toMatchObject({ unit: 'folder', path: N('sa7-05/TV/Show') });
    title(2, 'audio', { files: [[N('sa7-05/tv/show/song.mp3'), 1]] });
    expect(unit(1)).toMatchObject({ unit: 'files', path: N('sa7-05/tv/show/01.mp4') });
  });
});

describe('applyPlan: title_sizes follows the plan', () => {
  const rows = () => db.prepare('SELECT title_id, unit, path, bytes, files, state, measured_at FROM title_sizes ORDER BY title_id').all();

  it('an estimate for every unit; a measure is kept; an estimate follows the catalogue; a unit that moved is an estimate again; one that is gone leaves', () => {
    title(1, 'movie', { files: [[N('sa7-02/a.mkv'), 100]] });
    title(2, 'movie', { files: [[N('sa7-02/b.mkv'), 200]] });
    title(3, 'movie', { files: [[N('sa7-02/c.mkv'), 300]] });
    expect(applyPlan(db, planUnits(db, HOST))).toEqual({ added: 3, reset: 0, removed: 0 });
    expect(rows()).toEqual([
      { title_id: 1, unit: 'files', path: N('sa7-02/a.mkv'), bytes: 100, files: 1, state: 'estimated', measured_at: null },
      { title_id: 2, unit: 'files', path: N('sa7-02/b.mkv'), bytes: 200, files: 1, state: 'estimated', measured_at: null },
      { title_id: 3, unit: 'files', path: N('sa7-02/c.mkv'), bytes: 300, files: 1, state: 'estimated', measured_at: null },
    ]);
    db.prepare("UPDATE title_sizes SET bytes = 111, state = 'measured', measured_at = 50 WHERE title_id IN (1, 2)").run();
    // Jellyfin reads another size for each; 2 moves; 3 leaves the catalogue
    db.prepare('UPDATE media_files SET size = size + 1').run();
    db.prepare('UPDATE media_files SET nas_path = ? WHERE title_id = 2').run(N('sa7-03/b.mkv'));
    db.prepare('DELETE FROM media_files WHERE title_id = 3').run();
    title(4, 'movie', { files: [[N('sa7-02/d.mkv'), 400]] });
    expect(applyPlan(db, planUnits(db, HOST))).toEqual({ added: 1, reset: 1, removed: 1 });
    expect(rows()).toEqual([
      { title_id: 1, unit: 'files', path: N('sa7-02/a.mkv'), bytes: 111, files: 1, state: 'measured', measured_at: 50 },
      { title_id: 2, unit: 'files', path: N('sa7-03/b.mkv'), bytes: 201, files: 1, state: 'estimated', measured_at: null },
      { title_id: 4, unit: 'files', path: N('sa7-02/d.mkv'), bytes: 400, files: 1, state: 'estimated', measured_at: null },
    ]);
    // an estimate takes the catalogue's new size at the next plan
    db.prepare('UPDATE media_files SET size = 999 WHERE title_id = 4').run();
    applyPlan(db, planUnits(db, HOST));
    expect(db.prepare('SELECT bytes FROM title_sizes WHERE title_id = 4').get()).toEqual({ bytes: 999 });
  });

  it('a title removed from the catalogue takes its row with it', () => {
    title(1, 'movie', { files: [[N('sa7-02/a.mkv'), 100]] });
    applyPlan(db, planUnits(db, HOST));
    db.prepare('DELETE FROM titles WHERE id = 1').run();
    expect(rows()).toEqual([]);
  });
});

describe('measureFolder: everything under a folder', () => {
  const ROOT = N('sa7-05/tv/X');
  const tree = (): Tree => ({ 'sa7-05': { tv: { X: { 'poster.jpg': 5, S1: { '01.mp4': 100, '01.srt': 1, '.@__thumb': { 't.jpg': 2 } }, S2: { '01.mkv': 200, extras: { 'x.rar': 50 } }, empty: {} } } } });

  it('every file counts, whatever it is and however deep; no file is opened, only its size asked', async () => {
    const nas = new FakeNas(tree());
    expect(await measureFolder(ROOT, opts(nas))).toEqual({ bytes: 358, files: 6, state: 'measured' });
    expect(nas.listed).toHaveLength(6);
    expect(nas.sized.sort()).toEqual([`${ROOT}\\S1\\.@__thumb\\t.jpg`, `${ROOT}\\S1\\01.mp4`, `${ROOT}\\S1\\01.srt`, `${ROOT}\\S2\\01.mkv`, `${ROOT}\\S2\\extras\\x.rar`, `${ROOT}\\poster.jpg`].sort());
  });

  it('a folder inside it that cannot be read, or a file whose size is refused: the size is "at least"', async () => {
    const nas = new FakeNas(tree());
    nas.broken.set(`${ROOT}\\S2`, 'EACCES');
    expect(await measureFolder(ROOT, opts(nas))).toEqual({ bytes: 108, files: 4, state: 'partial' });
    const other = new FakeNas(tree());
    other.broken.set(`${ROOT}\\S1\\01.mp4`, 'ETIMEDOUT');
    expect(await measureFolder(ROOT, opts(other))).toEqual({ bytes: 258, files: 5, state: 'partial' });
  });

  it('a file taken away between the listing and the look takes no room, and nothing is unsure', async () => {
    const nas = new FakeNas(tree());
    nas.broken.set(`${ROOT}\\S1\\01.srt`, 'ENOENT');
    expect(await measureFolder(ROOT, opts(nas))).toEqual({ bytes: 357, files: 5, state: 'measured' });
  });

  it('the folder itself is not there: missing; the NAS does not answer for it: no answer at all', async () => {
    const nas = new FakeNas(tree());
    expect(await measureFolder(N('sa7-05/tv/gone'), opts(nas))).toEqual({ bytes: 0, files: 0, state: 'missing' });
    expect(await measureFolder(`${ROOT}\\poster.jpg`, opts(nas))).toEqual({ bytes: 0, files: 0, state: 'missing' });
    nas.broken.set(ROOT, 'ETIMEDOUT');
    await expect(measureFolder(ROOT, opts(nas))).rejects.toBeInstanceOf(Unreachable);
    await expect(measureFolder(ROOT, opts(nas))).rejects.toThrow('ETIMEDOUT');
  });

  it('stops at its ceiling of folders, and says "at least" only when something was left unread', async () => {
    const nas = new FakeNas(tree());
    const cut = await measureFolder(ROOT, opts(nas, { dirsPerTitle: 2 }));
    expect(cut.state).toBe('partial');
    expect(nas.listed).toHaveLength(2);
    // a folder with nothing below it, read at the very ceiling: whole
    const flat = new FakeNas({ 'sa7-05': { tv: { X: { 'a.mp4': 1 } } } });
    expect(await measureFolder(ROOT, opts(flat, { dirsPerTitle: 1 }))).toEqual({ bytes: 1, files: 1, state: 'measured' });
    const deep = new FakeNas({ 'sa7-05': { tv: { X: { 'a.mp4': 1, S1: {} } } } });
    expect((await measureFolder(ROOT, opts(deep, { dirsPerTitle: 1 }))).state).toBe('partial');
  });
});

describe('measureFiles: the files the catalogue knows', () => {
  const nas = () => new FakeNas({ 'sa7-02': { 'a.mkv': 10, 'b.mkv': 20, 'c.mkv': 30 } });
  const A = N('sa7-02/a.mkv');
  const B = N('sa7-02/b.mkv');
  const GONE = N('sa7-02/gone.mkv');

  it('all there: their sum; some gone or unread: "at least"; all gone: missing', async () => {
    expect(await measureFiles([A, B], opts(nas()))).toEqual({ bytes: 30, files: 2, state: 'measured' });
    expect(await measureFiles([A, GONE], opts(nas()))).toEqual({ bytes: 10, files: 1, state: 'partial' });
    expect(await measureFiles([GONE, N('sa7-02/gone2.mkv')], opts(nas()))).toEqual({ bytes: 0, files: 0, state: 'missing' });
    const n = nas();
    n.broken.set(B, 'EACCES');
    expect(await measureFiles([A, B], opts(n))).toEqual({ bytes: 10, files: 1, state: 'partial' });
  });

  it('no answer for any of them: nothing is concluded; one gone and one unanswered: "at least" nothing', async () => {
    const n = nas();
    n.broken.set(A, 'ETIMEDOUT');
    n.broken.set(B, 'EHOSTDOWN');
    await expect(measureFiles([A, B], opts(n))).rejects.toBeInstanceOf(Unreachable);
    expect(await measureFiles([A, GONE], opts(n))).toEqual({ bytes: 0, files: 0, state: 'partial' });
  });

  it('asks a few sizes at a time, never all at once', async () => {
    let now = 0;
    let most = 0;
    const size: SizeOf = async () => {
      now += 1;
      most = Math.max(most, now);
      await new Promise((r) => setTimeout(r, 1));
      now -= 1;
      return 1;
    };
    const paths = Array.from({ length: 20 }, (_, i) => N(`sa7-02/${i}.mkv`));
    expect(await measureFiles(paths, { size, limits: { ...SIZE_LIMITS, parallel: 4 } })).toEqual({ bytes: 20, files: 20, state: 'measured' });
    expect(most).toBe(4);
  });
});

describe('sizeOfFile: the real look', () => {
  it('the size the file system gives; an error as it is; no answer in time: ETIMEDOUT', async () => {
    expect(await sizeOfFile(50, async () => ({ size: 1234 }))('x')).toBe(1234);
    await expect(sizeOfFile(50, async () => Promise.reject(Object.assign(new Error('gone'), { code: 'ENOENT' })))('x')).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(sizeOfFile(10, () => new Promise(() => undefined))('x')).rejects.toMatchObject({ code: 'ETIMEDOUT' });
  });
});

describe('SizeMeter: one run at a time, kept in title_sizes', () => {
  let nas: FakeNas;
  let clock: number;
  const meter = (limits = {}, n: FakeNas = nas) => new SizeMeter({ db, nasHost: HOST, list: n.list, size: n.size, now: () => clock, limits });
  const sizes = () => Object.fromEntries((db.prepare('SELECT title_id, bytes, files, state, measured_at FROM title_sizes ORDER BY title_id').all() as { title_id: number; bytes: number; files: number; state: string; measured_at: number | null }[])
    .map((r) => [r.title_id, [r.bytes, r.files, r.state, r.measured_at]]));
  const runRow = (id: number) => db.prepare('SELECT source, status, titles_total, titles_done, bytes, message, finished_at FROM size_runs WHERE id = ?').get(id);

  beforeEach(() => {
    clock = 1_796_600_000_000;
    nas = new FakeNas({
      'sa7-02': { الافلام: { 'big.mkv': 900, 'small.mkv': 10 } },
      'sa7-05': { tv: { X: { 'poster.jpg': 5, S1: { '01.mp4': 100, '02.mp4': 100, 'unread.rar': 300 } } } },
    });
    title(1, 'movie', { files: [[N('sa7-02/الافلام/small.mkv'), 9]] });
    title(2, 'movie', { files: [[N('sa7-02/الافلام/big.mkv'), 850]] });
    title(3, 'series', { folder: N('sa7-05/tv/X'), files: [[N('sa7-05/tv/X/S1/01.mp4'), 100], [N('sa7-05/tv/X/S1/02.mp4'), 100]] });
    title(4, 'movie', { files: [[N('sa7-02/الافلام/deleted.mkv'), 70]] });
  });

  it('measures every unit: a series by all that is in its folder, a film by its file; what is gone is said gone', async () => {
    const m = meter();
    const run = m.start('admin');
    expect(run?.runId).toBe(1);
    expect(m.running).toMatchObject({ runId: 1 });
    expect(m.start('nightly'), 'one at a time').toBeNull();
    const r = await run?.done;
    expect(r).toEqual({ runId: 1, status: 'ok', total: 4, done: 4, bytes: 1415, message: null });
    expect(m.running).toBeNull();
    const at = Math.floor(clock / 1000);
    expect(sizes()).toEqual({ 1: [10, 1, 'measured', at], 2: [900, 1, 'measured', at], 3: [505, 4, 'measured', at], 4: [0, 0, 'missing', at] });
    expect(runRow(1)).toEqual({ source: 'admin', status: 'ok', titles_total: 4, titles_done: 4, bytes: 1415, message: null, finished_at: at });
    // never measured: the largest estimate first
    expect(nas.sized[0]).toBe(N('sa7-02/الافلام/big.mkv'));
    expect(nas.listed[0]).toBe(N('sa7-05/tv/X'));
  });

  it('the next run starts with what was measured longest ago; a new title, never measured, before them all', async () => {
    await meter().start('nightly')?.done;
    db.prepare('UPDATE title_sizes SET measured_at = ? WHERE title_id = 1').run(5);
    title(5, 'movie', { files: [[N('sa7-02/الافلام/new.mkv'), 1]] });
    nas = new FakeNas(nas.tree);
    clock += 86_400_000;
    await meter().start('nightly')?.done;
    expect(nas.sized.slice(0, 2)).toEqual([N('sa7-02/الافلام/new.mkv'), N('sa7-02/الافلام/small.mkv')]);
  });

  it('stops at its time limit and says how many are left; the next run goes on with them', async () => {
    const slow = new FakeNas(nas.tree);
    const size = slow.size;
    slow.size = async (p) => {
      clock += 60_000;
      return size(p);
    };
    const r = await meter({ totalMs: 90_000 }, slow).start('nightly')?.done;
    expect(r).toMatchObject({ status: 'partial', total: 4, done: 2, message: 'stopped at its time limit; 2 title(s) left for the next run' });
    expect(Object.values(sizes()).map((x) => x[2]).sort()).toEqual(['estimated', 'estimated', 'measured', 'measured']);
    // a title that got no answer is not one "left for the next run": it is said by itself
    slow.broken.set(N('sa7-05/tv/X'), 'ETIMEDOUT');
    db.prepare("UPDATE title_sizes SET state = 'estimated', measured_at = NULL").run();
    const both = await meter({ totalMs: 90_000 }, slow).start('nightly')?.done;
    expect(both).toMatchObject({ status: 'partial', total: 4, done: 2 });
    expect(both?.message).toBe(`stopped at its time limit; 1 title(s) left for the next run; 1 title(s) got no answer from the NAS, first: ${N('sa7-05/tv/X')} (ETIMEDOUT)`);
    const again = await meter().start('nightly')?.done;
    expect(again).toMatchObject({ status: 'ok', done: 4 });
    expect(Object.values(sizes()).map((x) => x[2]).sort()).toEqual(['measured', 'measured', 'measured', 'missing']);
  });

  it('the NAS is down: the run fails and every row is as it was', async () => {
    await meter().start('nightly')?.done;
    const before = sizes();
    const down = new FakeNas(nas.tree);
    for (const p of [N('sa7-02/الافلام/small.mkv'), N('sa7-02/الافلام/big.mkv'), N('sa7-05/tv/X'), N('sa7-02/الافلام/deleted.mkv')]) down.broken.set(p, 'ETIMEDOUT');
    clock += 1000;
    // (four titles, and it gives up at the fourth with no answer: not one before, not one after)
    const r = await meter({ giveUpAfter: 4 }, down).start('admin')?.done;
    expect(r).toMatchObject({ status: 'failed', done: 0, bytes: 0 });
    expect(r?.message).toMatch(/^the NAS did not answer: .+ \(ETIMEDOUT\)$/);
    expect(sizes()).toEqual(before);
    expect(runRow(2)).toMatchObject({ status: 'failed', titles_done: 0 });
  });

  it('one title the NAS does not answer for keeps what it had; the rest are measured and the run is partial', async () => {
    await meter().start('nightly')?.done;
    nas.tree = { ...nas.tree, 'sa7-02': { الافلام: { 'big.mkv': 950, 'small.mkv': 10 } } };
    nas.broken.set(N('sa7-05/tv/X'), 'EHOSTDOWN');
    clock += 5000;
    const r = await meter().start('nightly')?.done;
    expect(r).toMatchObject({ status: 'partial', total: 4, done: 3, message: `1 title(s) got no answer from the NAS, first: ${N('sa7-05/tv/X')} (EHOSTDOWN)` });
    const s = sizes();
    expect(s[2]).toEqual([950, 1, 'measured', Math.floor(clock / 1000)]);
    expect(s[3]).toEqual([505, 4, 'measured', Math.floor((clock - 5000) / 1000)]);
  });

  it('unanswered titles after one has answered never fail the run, however many', async () => {
    for (const p of [N('sa7-02/الافلام/small.mkv'), N('sa7-05/tv/X'), N('sa7-02/الافلام/deleted.mkv')]) nas.broken.set(p, 'ETIMEDOUT');
    const r = await meter({ giveUpAfter: 2 }).start('admin')?.done;
    expect(r).toMatchObject({ status: 'partial', done: 1 });
    expect(sizes()[2]).toEqual([900, 1, 'measured', Math.floor(clock / 1000)]);
  });

  it('a title the sync removes while the run goes is passed over', async () => {
    const size = nas.size;
    nas.size = async (p) => {
      db.prepare('DELETE FROM titles WHERE id = 1').run();
      return size(p);
    };
    const r = await meter().start('admin')?.done;
    expect(r).toMatchObject({ total: 4, done: 4 });
    expect(r?.status).toBe('ok');
    expect(Object.keys(sizes())).toEqual(['2', '3', '4']);
  });

  it('a run cut by a stop of the backend is marked interrupted at the next start', () => {
    db.prepare("INSERT INTO size_runs (source, status, started_at) VALUES ('nightly', 'running', 1), ('admin', 'ok', 2)").run();
    expect(meter().recoverInterrupted()).toBe(1);
    expect(db.prepare('SELECT status, finished_at IS NOT NULL AS ended, message FROM size_runs ORDER BY id').all()).toEqual([
      { status: 'interrupted', ended: 1, message: 'the backend stopped during the run' }, { status: 'ok', ended: 0, message: null },
    ]);
  });

  it('ensure(): the rows follow the catalogue, read again only when a sync changed it', () => {
    const m = meter();
    m.ensure();
    expect(sizes()).toEqual({ 1: [9, 1, 'estimated', null], 2: [850, 1, 'estimated', null], 3: [200, 2, 'estimated', null], 4: [70, 1, 'estimated', null] });
    expect(nas.listed.length + nas.sized.length, 'the NAS is not asked').toBe(0);
    // the catalogue's sizes change without a sync that says so: not looked at again
    db.prepare('UPDATE media_files SET size = 1000 WHERE title_id = 1').run();
    m.ensure();
    expect(sizes()[1]).toEqual([9, 1, 'estimated', null]);
    // a sync that changed something
    db.prepare("INSERT INTO sync_runs (kind, source, status, items_changed) VALUES ('incremental', 'timer', 'ok', 0)").run();
    m.ensure();
    expect(sizes()[1]).toEqual([9, 1, 'estimated', null]);
    db.prepare("INSERT INTO sync_runs (kind, source, status, items_removed) VALUES ('full', 'nightly', 'ok', 1)").run();
    m.ensure();
    expect(sizes()[1]).toEqual([1000, 1, 'estimated', null]);
    // a title added by hand (a restored database): the count of titles says so
    title(6, 'movie', { files: [[N('sa7-02/الافلام/big.mkv'), 3]] });
    m.ensure();
    expect(sizes()[6]).toEqual([3, 1, 'estimated', null]);
  });

  it('writes its progress while it runs', async () => {
    for (let i = 10; i < 50; i += 1) title(i, 'movie', { files: [[N('sa7-02/الافلام/small.mkv'), 1]] });
    const seen: unknown[] = [];
    const size = nas.size;
    nas.size = async (p) => {
      seen.push(db.prepare('SELECT titles_total, titles_done FROM size_runs WHERE id = 1').get());
      return size(p);
    };
    const m = meter();
    await m.start('admin')?.done;
    expect(seen.at(-1)).toEqual({ titles_total: 44, titles_done: 40 });
    expect(seen[0]).toEqual({ titles_total: 44, titles_done: 0 });
  });

  it('the nightly clean-up keeps the last runs only', () => {
    const add = db.prepare("INSERT INTO size_runs (source, status, started_at) VALUES ('nightly', ?, ?)");
    add.run('running', 0); // (never one that is still going, however old)
    for (let i = 0; i < RUNS_KEEP + 7; i += 1) add.run('ok', i);
    expect(nightlyCleanup(db, clock).nas).toBe(7);
    expect(db.prepare("SELECT count(*) AS n, min(id) AS first FROM size_runs WHERE status = 'ok'").get()).toEqual({ n: RUNS_KEEP, first: 9 });
    expect(db.prepare("SELECT id FROM size_runs WHERE status = 'running'").all()).toEqual([{ id: 1 }]);
  });
});
