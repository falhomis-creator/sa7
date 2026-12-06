// Decision ق-05 — "ربط ومزامنة" and "مزامنة مكتبة": what the person at the admin panel does after
// putting a new folder on the NAS, with a proof at the end (data-model.md "009_nas_ops"; contract 6.9).
//
//   link   a folder no library holds (a row of nas_folders) is added to ONE library that exists:
//            checks -> Jellyfin adds the folder (no library is ever created here) -> that library
//            alone is scanned -> its section is synced -> the proof.
//          If the library's own scan read nothing of the new folder (Jellyfin may not open a folder
//          it has just been given before its next full scan), every library is scanned once, and
//          the proof is taken again.
//   sync   a folder put INSIDE a folder a library already holds: one library, or all, is scanned
//          and synced, and the proof says what is new and which folders still show nothing.
//
// The checks are those of the batch script (libraries/guards.ts), and the lock file is the same:
// while one of the two changes the libraries the other refuses.
// The proof never trusts the steps before it: it counts again, the folder's files on the NAS (their
// names only) against the files the catalogue now holds under that folder, and names the titles.
// Nothing is ever written to the NAS; Jellyfin is only asked to add a folder and to scan.

import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import type { JellyfinClient } from '../jellyfin/client.js';
import type { VirtualFolderInfo } from '../jellyfin/types.js';
import { holdsSeasonsDirectly, numberedTwins, related, samePath, seasonNamedFolders, sharedFolders, type LibrariesLock } from '../libraries/guards.js';
import type { AddedEntry } from '../libraries/added.js';
import { SKIP_DIR, mediaKind, nasKey, type ListDir } from './watch.js';

export type OpKind = 'link' | 'sync';
export type OpStatus = 'running' | 'ok' | 'partial' | 'failed' | 'interrupted';
export type OpStep = 'add' | 'scan' | 'scan_all' | 'verify' | 'done';

export interface TitleRef {
  /** The public id: /title/<id> in the portal. */
  id: string;
  name: string;
  kind: string;
}
export interface LinkProof {
  /** Jellyfin lists the folder among the library's folders. */
  added: boolean;
  /** Which scan it took: the library's own, or every library. */
  scan: 'library' | 'all';
  /** Files of the library's kind under the folder on the NAS; nasCounted false: the count stopped at its ceiling. */
  nasFiles: number;
  nasCounted: boolean;
  /** Of those, the files the catalogue now holds (only what Jellyfin read ever gets there). */
  portalFiles: number;
  missingCount: number;
  /** The first of the files that did not arrive, as paths below the folder. */
  missing: string[];
  titleCount: number;
  titles: TitleRef[];
  /**
   * ق-05.12: the folders inside it that were added one by one (a folder of year folders given to a
   * series library); null: the folder itself was added.
   */
  each: string[] | null;
  /** Of those, the ones Jellyfin does not list after the add. */
  notAdded: string[];
  /** ق-05.13: 'recorded' in data\libraries-added.json, 'already' named by the plan, 'failed' to write; null: this backend keeps no such file. */
  plan: 'recorded' | 'already' | 'failed' | null;
  /** false: the library's section is not shown to subscribers (waiting for the owner, or hidden). */
  visible: boolean;
}
export interface SyncProof {
  newTitleCount: number;
  newTitles: TitleRef[];
  newFiles: number;
  /** Folders directly inside a library folder that hold media and show no title. */
  notShownCount: number;
  notShown: { name: string; path: string; library: string; files: number }[];
  /** false: the look at the folders stopped at its ceiling. */
  checkedAll: boolean;
}

export const LIST_MISSING = 20;
export const LIST_TITLES = 50;
export const LIST_NOT_SHOWN = 50;
export interface CountLimits {
  dirs: number;
  ms: number;
}
/** One folder's own count: a whole series library folder of the real NAS is under 2,000 folders. */
export const LINK_COUNT: CountLimits = Object.freeze({ dirs: 6000, ms: 180_000 });
/** "Has this folder any media?": answered by its first files. */
export const QUICK_COUNT: CountLimits = Object.freeze({ dirs: 40, ms: 20_000 });
/** The look at the folders of the libraries after a sync. */
export const NOT_SHOWN_LOOK: CountLimits = Object.freeze({ dirs: 3000, ms: 120_000 });

type Want = 'video' | 'audio';
/** A section of sounds reads sounds; every other kind reads pictures. */
export const wantOf = (sectionKind: string): Want => (sectionKind === 'audio' ? 'audio' : 'video');

export interface Counted {
  files: number;
  /** Paths below the folder, "/" between the parts, at most `keep` of them. */
  names: string[];
  complete: boolean;
}
/** The files of one kind under a folder, by their names alone. A folder that cannot be read ends the count as incomplete. */
export async function countMedia(list: ListDir, dir: string, sep: string, want: Want, limits: CountLimits, keep: number, now: () => number = Date.now): Promise<Counted> {
  const out: Counted = { files: 0, names: [], complete: true };
  const until = now() + limits.ms;
  const queue: { dir: string; rel: string }[] = [{ dir, rel: '' }];
  let read = 0;
  while (queue.length) {
    if (read >= limits.dirs || now() >= until) {
      out.complete = false;
      break;
    }
    const at = queue.shift() as { dir: string; rel: string };
    read += 1;
    let entries;
    try {
      entries = await list(at.dir);
    } catch {
      out.complete = false;
      continue;
    }
    for (const e of entries) {
      const rel = at.rel ? `${at.rel}/${e.name}` : e.name;
      if (e.dir) {
        if (!SKIP_DIR.test(e.name)) queue.push({ dir: `${at.dir}${sep}${e.name}`, rel });
        continue;
      }
      const kind = mediaKind(e.name);
      if (kind !== want && kind !== 'both') continue;
      out.files += 1;
      if (out.names.length < keep) out.names.push(rel);
    }
  }
  return out;
}

// ------------------------------------------------------------------ what may be linked where

export type PlanHint = { kind: 'batch'; library: string } | { kind: 'added'; library: string } | { kind: 'excepted'; library: string } | { kind: 'library'; library: string } | { kind: 'plan' };
export interface LinkTarget {
  /** Decided by the plan: the one library this folder goes to. null: the person chooses among every library that exists. */
  library: string | null;
  /** The libraries of the folders beside it: shown first and marked, never binding (the owner, 2026-12-06). */
  near: string[];
  /** Arabic: why this folder is not linked from the panel at all. */
  refused: string | null;
}
/**
 * Where a folder may go (ق-05.4 as the owner changed it on 2026-12-06, ق-05.11):
 *   - the plan names its library (a batch, or a folder added from the panel before): that one only;
 *   - otherwise any library that exists. The folders beside it only suggest: a folder of Asian
 *     series can lie beside the folders of five other libraries.
 */
export function linkTarget(hint: PlanHint, pathKey: string): LinkTarget {
  // "sa7-08" alone: a whole share with no library in it. A library takes a folder, never a share.
  if (!pathKey.includes('/')) return { library: null, near: [], refused: 'هذه مشاركة كاملة وليست مجلداً. أبلغ المدير ليحدد أي مجلداتها يصير مكتبة.' };
  if (hint.kind === 'excepted') return { library: null, near: [], refused: 'خطة المكتبات تستثني هذا المجلد باسمه؛ يُرتَّب على الـ NAS أولاً.' };
  if (hint.kind === 'plan') return { library: null, near: [], refused: null };
  // nas_folders.sibling_library names every library of the folders beside it, with the Arabic comma
  if (hint.kind === 'library') return { library: null, near: hint.library.split('،').map((n) => n.trim()).filter(Boolean), refused: null };
  return { library: hint.library, near: [], refused: null };
}

/** Folders named as a year: "2023", "٢٠٢٤". */
export function yearNamedFolders(names: readonly string[]): string[] {
  return names.filter((n) => /^(?:19|20)\d{2}$/.test(String(n).trim().replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))));
}
/**
 * ق-05.12: a folder of year folders. Given whole to a series library, Jellyfin would show "2023"
 * and "2024" as two series; each folder inside it is a path of the library instead (what the plan
 * writes as {each}). True when half of its folders or more are years.
 */
export function holdsYearsDirectly(names: readonly string[]): boolean {
  const years = yearNamedFolders(names).length;
  return years > 0 && years * 2 >= names.length;
}

// ------------------------------------------------------------------ the operations

export type OpsJellyfin = Pick<JellyfinClient, 'hasAdminKey' | 'virtualFolders' | 'addLibraryPath' | 'canReadFolder' | 'libraryScanTask'>;
export interface OpsScanner {
  readonly current: { phase: 'scan' | 'sync'; progress: number } | null;
  done: Promise<void>;
  start(sectionId: number | null): Promise<{ runId: number }>;
}
export interface OpsOptions {
  db: Db;
  jf: OpsJellyfin;
  scanner: OpsScanner;
  lock: Pick<LibrariesLock, 'take' | 'release'>;
  /** "\\192.168.50.233" on the server. */
  nasRoot: string;
  sep?: string;
  list: ListDir;
  /** What the plan of batches says about a folder (admin/nasFolders.ts). */
  hintFor: (pathKey: string, siblingLibrary: string | null) => PlanHint;
  /** ق-05.13: writes what was added into data\libraries-added.json (libraries/added.ts); throws when it cannot. */
  recordAdded?: (entry: AddedEntry) => void;
  now?: () => number;
  log?: { info: (s: string) => void; warn: (s: string) => void };
  limits?: { link?: CountLimits; quick?: CountLimits; notShown?: CountLimits };
}

interface OpRow {
  id: number;
  kind: OpKind;
  folder_id: number | null;
  path: string | null;
  library: string | null;
  section_id: number | null;
  status: OpStatus;
  step: OpStep;
  message: string | null;
  result: string | null;
  started_at: number;
  finished_at: number | null;
  started_by: string | null;
}
export interface OpView {
  id: number;
  kind: OpKind;
  status: OpStatus;
  step: OpStep;
  folder: { id: number | null; path: string; name: string } | null;
  library: string | null;
  sectionId: number | null;
  message: string | null;
  /** 0-100 while Jellyfin scans, when it says. */
  scanProgress: number | null;
  /** 'scan' or 'sync' inside the scan step. */
  scanPhase: 'scan' | 'sync' | null;
  result: LinkProof | SyncProof | null;
  startedAt: string;
  finishedAt: string | null;
  startedBy: string | null;
}

interface Section {
  id: number;
  jf_id: string;
  jf_name: string;
  kind: string;
  status: string;
}
const hex = (id: string | null | undefined): string => (id ?? '').replace(/-/g, '').toLowerCase();
const iso = (s: number | null): string | null => (s === null ? null : new Date(Number(s) * 1000).toISOString());
const refuse = (message: string): AppError => new AppError('CONFLICT', { message });
const BUSY = 'عملية ربط أو مزامنة جارية الآن، انتظر انتهاءها.';
const text = (e: unknown): string => (e instanceof AppError ? e.publicMessage : e instanceof Error ? e.message : String(e)).slice(0, 300);

export class NasOps {
  private readonly o: OpsOptions;
  private readonly now: () => number;
  private readonly sep: string;
  private currentId: number | null = null;
  /** Held from the first check of a request to the end of its work: two clicks never start two. */
  private busy = false;
  /** The background work of the running operation (the tests wait for it). */
  done: Promise<void> = Promise.resolve();

  constructor(o: OpsOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.sep = o.sep ?? '\\';
  }

  private nowS(): number {
    return Math.floor(this.now() / 1000);
  }

  get running(): number | null {
    return this.currentId;
  }

  /** Operations left "running" by a backend that stopped. */
  recoverInterrupted(): number {
    return Number(
      this.o.db
        .prepare("UPDATE nas_ops SET status = 'interrupted', step = 'done', finished_at = ?, message = 'توقفت الخلفية أثناء العملية. ما أُضيف في Jellyfin باقٍ؛ أعد «مزامنة مكتبة» للتأكد.' WHERE status = 'running'")
        .run(this.nowS()).changes,
    );
  }

  // ---------------------------------------------------------------- reading

  /** The libraries a person may choose: those Jellyfin has and the catalogue knows. */
  sections(): Section[] {
    return this.o.db.prepare("SELECT id, jf_id, jf_name, kind, status FROM sections WHERE status <> 'gone' ORDER BY sort_order, id").all() as unknown as Section[];
  }

  view(id: number): OpView | null {
    const r = this.o.db.prepare('SELECT * FROM nas_ops WHERE id = ?').get(id) as unknown as OpRow | undefined;
    return r ? this.shape(r) : null;
  }

  recent(n: number): OpView[] {
    return (this.o.db.prepare('SELECT * FROM nas_ops ORDER BY id DESC LIMIT ?').all(n) as unknown as OpRow[]).map((r) => this.shape(r));
  }

  private shape(r: OpRow): OpView {
    const live = r.status === 'running' && Number(r.id) === this.currentId ? this.o.scanner.current : null;
    const scanning = r.step === 'scan' || r.step === 'scan_all';
    return {
      id: Number(r.id),
      kind: r.kind,
      status: r.status,
      step: r.step,
      folder: r.path === null ? null : { id: r.folder_id === null ? null : Number(r.folder_id), path: r.path, name: r.path.split(/[\\/]/).filter(Boolean).pop() ?? r.path },
      library: r.library,
      sectionId: r.section_id === null ? null : Number(r.section_id),
      message: r.message,
      scanProgress: live && scanning && live.phase === 'scan' ? live.progress : null,
      scanPhase: live && scanning ? live.phase : null,
      result: r.result === null ? null : (JSON.parse(r.result) as LinkProof | SyncProof),
      startedAt: iso(r.started_at) as string,
      finishedAt: iso(r.finished_at),
      startedBy: r.started_by,
    };
  }

  // ---------------------------------------------------------------- shared checks

  /** Nothing else is changing or scanning the libraries; returns Jellyfin's libraries. */
  private async quiet(): Promise<VirtualFolderInfo[]> {
    if (!this.o.jf.hasAdminKey) throw new AppError('JELLYFIN_DOWN', { message: 'مفتاح Jellyfin الإداري غير مضبوط في .env، فلا يمكن الربط ولا الفحص.' });
    if (this.o.scanner.current) throw refuse('تحديث المكتبة جارٍ الآن، انتظر انتهاءه.');
    let libs: VirtualFolderInfo[];
    try {
      const task = await this.o.jf.libraryScanTask();
      if (task?.State === 'Running' || task?.State === 'Cancelling') throw refuse(`Jellyfin يفحص المكتبات الآن (${Math.floor(task.CurrentProgressPercentage ?? 0)}%). انتظر انتهاءه ثم أعد المحاولة.`);
      libs = await this.o.jf.virtualFolders();
    } catch (e) {
      if (e instanceof AppError) throw e;
      throw new AppError('JELLYFIN_DOWN', { message: 'Jellyfin لا يجيب الآن. حاول بعد دقائق.', cause: e });
    }
    const busy = libs.find((l) => l.RefreshStatus === 'Active');
    if (busy) throw refuse(`Jellyfin يفحص مكتبة «${busy.Name ?? ''}» الآن. انتظر انتهاءه ثم أعد المحاولة.`);
    return libs;
  }

  private begin(kind: OpKind, v: { folderId: number | null; path: string | null; library: string | null; sectionId: number | null; step: OpStep; admin: string | null }): number {
    const id = Number(
      this.o.db
        .prepare("INSERT INTO nas_ops (kind, folder_id, path, library, section_id, status, step, started_at, started_by) VALUES (?, ?, ?, ?, ?, 'running', ?, ?, ?)")
        .run(kind, v.folderId, v.path, v.library, v.sectionId, v.step, this.nowS(), v.admin).lastInsertRowid,
    );
    this.currentId = id;
    return id;
  }

  private step(id: number, step: OpStep): void {
    this.o.db.prepare("UPDATE nas_ops SET step = ? WHERE id = ? AND status = 'running'").run(step, id);
  }

  private end(id: number, status: OpStatus, message: string, result: LinkProof | SyncProof | null): void {
    this.o.db
      .prepare("UPDATE nas_ops SET status = ?, step = 'done', message = ?, result = ?, finished_at = ? WHERE id = ?")
      .run(status, message, result === null ? null : JSON.stringify(result), this.nowS(), id);
    (status === 'ok' ? this.o.log?.info : this.o.log?.warn)?.(`NAS operation #${id} ${status}: ${message}`);
  }

  /** Scans (one section, or all) and syncs; null when both ended well, or what went wrong (Arabic). */
  private async scanAndSync(sectionId: number | null): Promise<string | null> {
    const { db, scanner } = this.o;
    let runId: number;
    try {
      ({ runId } = await scanner.start(sectionId));
    } catch (e) {
      return `الفحص لم يبدأ: ${text(e)}`;
    }
    await scanner.done;
    const scan = db.prepare('SELECT status, message FROM sync_runs WHERE id = ?').get(runId) as { status: string; message: string | null } | undefined;
    if (scan?.status !== 'ok') return `فحص Jellyfin لم يكتمل${scan?.message ? ` (${scan.message})` : ''}.`;
    const sync = db.prepare("SELECT status, message FROM sync_runs WHERE id > ? AND kind IN ('section', 'full') AND source = 'admin' ORDER BY id LIMIT 1").get(runId) as
      | { status: string; message: string | null }
      | undefined;
    if (!sync) return 'الفحص اكتمل، لكن مزامنة الفهرس لم تبدأ (مزامنة أخرى كانت تعمل). اضغط «مزامنة مكتبة» بعد قليل.';
    if (sync.status !== 'ok') return `مزامنة الفهرس لم تكتمل${sync.message ? ` (${sync.message})` : ''}.`;
    return null;
  }

  // ---------------------------------------------------------------- link

  /** Checks, then starts the work; the checks' refusals are thrown (409 with what to do, in Arabic). */
  async link(folderId: number, library: string | undefined, admin: string | null): Promise<{ opId: number }> {
    if (this.busy) throw refuse(BUSY);
    this.busy = true;
    let locked = false;
    let started = false;
    try {
      // before the first question to Jellyfin: what is checked below stays true until the work ends
      const held = this.o.lock.take('admin-link', this.now());
      if (held) throw refuse('سكربت الدُّفَع يعمل الآن على السيرفر ويغيّر المكتبات. انتظر انتهاءه ثم أعد المحاولة.');
      locked = true;
      const r = await this.checkAndLink(folderId, library, admin);
      started = true;
      return r;
    } finally {
      if (!started) {
        if (locked) this.o.lock.release();
        this.busy = false;
      }
    }
  }

  private async checkAndLink(folderId: number, library: string | undefined, admin: string | null): Promise<{ opId: number }> {
    const { db, jf } = this.o;
    const libs = await this.quiet();
    const folder = db.prepare('SELECT id, path_key, path, name, status, sibling_library FROM nas_folders WHERE id = ? AND gone_at IS NULL').get(folderId) as
      | { id: number; path_key: string; path: string; name: string; status: string; sibling_library: string | null }
      | undefined;
    if (!folder) throw new AppError('NOT_FOUND', { message: 'لم نجد هذا المجلد. أعد «فحص المجلدات الجديدة الآن».' });
    if (folder.status === 'ignored') throw refuse('هذا المجلد متجاهَل. ألغِ تجاهله أولاً إن أردت ربطه.');

    const hint = this.o.hintFor(folder.path_key, folder.sibling_library);
    const target = linkTarget(hint, folder.path_key);
    if (target.refused) throw refuse(`لا يُربط من اللوحة: ${target.refused}`);
    if (target.library !== null && library !== undefined && library !== target.library) {
      throw new AppError('VALIDATION', { message: `هذا المجلد يُربط بمكتبة «${target.library}» وحدها.`, details: { library: target.library } });
    }
    const name = target.library ?? library;
    if (!name) throw new AppError('VALIDATION', { message: 'اختر المكتبة التي يتبعها هذا المجلد.', details: { library: 'required' } });

    const twin = numberedTwins(libs)[0];
    if (twin) throw refuse(`في Jellyfin مكتبة مكررة («${twin.twin}»). تُزال أولاً من السيرفر (jf-twins.mjs)، ثم يُعاد الربط.`);
    const shared = sharedFolders(libs)[0];
    if (shared) throw refuse(`في Jellyfin مكتبتان من النوع نفسه على مجلد واحد («${shared.a}» و«${shared.b}»). يُصلح ذلك من السيرفر أولاً.`);

    const lib = libs.find((l) => l.Name === name);
    if (!lib) throw refuse(`مكتبة «${name}» غير موجودة في Jellyfin بعد. إنشاء مكتبة جديدة يكون من السيرفر (سكربت الدُّفَع)، لا من هنا.`);
    const section = this.sections().find((s) => s.jf_id === hex(lib.ItemId));
    if (!section) throw refuse(`مكتبة «${name}» لم تصل البوابة بعد. اضغط «مزامنة الفهرس» ثم أعد المحاولة.`);

    for (const l of libs) {
      for (const loc of l.Locations ?? []) {
        if (!related(folder.path, loc)) continue;
        if (samePath(folder.path) === samePath(loc)) throw refuse(`هذا المجلد مربوط أصلاً بمكتبة «${l.Name ?? ''}». اضغط «مزامنة مكتبة» بدل الربط.`);
        throw refuse(`هذا المجلد داخل مجلد مكتبة «${l.Name ?? ''}» أو يحتويه، فلا يُربط وحده.`);
      }
    }

    let inside;
    try {
      inside = await this.o.list(folder.path);
    } catch {
      throw refuse('تعذّرت قراءة المجلد على الـ NAS الآن. تأكد أنه في مكانه ثم أعد المحاولة.');
    }
    const dirs = inside.filter((e) => e.dir && !SKIP_DIR.test(e.name)).map((e) => e.name);
    if (lib.CollectionType === 'tvshows' && holdsSeasonsDirectly(dirs)) {
      const seasons = seasonNamedFolders(dirs).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
      throw refuse(
        `هذا المجلد فيه مواسم مسلسل واحد مباشرة (${seasons.slice(0, 3).join('، ')}${seasons.length > 3 ? '…' : ''}). لو رُبط هكذا لظهر كل موسم مسلسلاً. ` +
          'أنشئ داخله مجلداً باسم المسلسل وانقل إليه مجلدات المواسم (من File Station)، ثم اضغط «ربط ومزامنة» مرة أخرى.',
      );
    }
    const want = wantOf(section.kind);
    const quick = this.o.limits?.quick ?? QUICK_COUNT;
    // ق-05.12: a folder of year folders goes to a series library folder by folder
    let each: string[] | null = null;
    if (lib.CollectionType === 'tvshows' && holdsYearsDirectly(dirs)) {
      each = [];
      for (const name of dirs) {
        const at = `${folder.path}${this.sep}${name}`;
        let own;
        try {
          own = (await this.o.list(at)).filter((e) => e.dir && !SKIP_DIR.test(e.name)).map((e) => e.name);
        } catch {
          throw refuse(`تعذّرت قراءة المجلد «${name}» داخله على الـ NAS الآن. أعد المحاولة.`);
        }
        if ((await countMedia(this.o.list, at, this.sep, want, quick, 0, this.now)).files === 0) continue;
        if (holdsSeasonsDirectly(own)) {
          throw refuse(`هذا المجلد فيه مجلدات سنوات، ومعها «${name}» وفيه مواسم مسلسل مباشرة. انقل «${name}» إلى داخل مجلد سنته (من File Station)، ثم اضغط «ربط ومزامنة» مرة أخرى.`);
        }
        each.push(name);
      }
      if (each.length === 0) throw refuse('لا ملفات فيديو في هذا المجلد تقرؤها هذه المكتبة.');
    }
    const some = await countMedia(this.o.list, folder.path, this.sep, want, quick, 0, this.now);
    if (some.files === 0) throw refuse(want === 'audio' ? 'لا ملفات صوت في هذا المجلد تقرؤها هذه المكتبة.' : 'لا ملفات فيديو في هذا المجلد تقرؤها هذه المكتبة.');

    let readable: boolean;
    try {
      readable = await jf.canReadFolder(folder.path);
    } catch (e) {
      throw new AppError('JELLYFIN_DOWN', { message: 'Jellyfin لا يجيب الآن. حاول بعد دقائق.', cause: e });
    }
    if (!readable) throw refuse('Jellyfin لا يستطيع قراءة هذا المسار. تأكد من صلاحية المشاركة على الـ NAS.');

    const opId = this.begin('link', { folderId: Number(folder.id), path: folder.path, library: name, sectionId: Number(section.id), step: 'add', admin });
    this.o.log?.info(`NAS operation #${opId}: link ${folder.path} to "${name}" (by ${admin ?? '?'})`);
    const inPlan = hint.kind === 'batch' || hint.kind === 'added';
    this.done = this.runLink(opId, { id: Number(folder.id), path: folder.path, key: folder.path_key }, name, section, { each, inPlan, admin })
      .catch((e: unknown) => this.end(opId, 'failed', `حدث خطأ غير متوقع: ${text(e)}`, null))
      .finally(() => {
        this.o.lock.release();
        this.currentId = null;
        this.busy = false;
      });
    return { opId };
  }

  private async runLink(
    opId: number,
    folder: { id: number; path: string; key: string },
    library: string,
    section: Section,
    how: { each: string[] | null; inPlan: boolean; admin: string | null },
  ): Promise<void> {
    const { db, jf } = this.o;
    const wanted = how.each ? how.each.map((name) => ({ name, path: `${folder.path}${this.sep}${name}` })) : [{ name: '', path: folder.path }];
    let addError: string | null = null;
    for (const w of wanted) {
      try {
        await jf.addLibraryPath(library, w.path);
      } catch (e) {
        addError ??= text(e);
      }
    }
    // Whatever the answers were, look: a slow Jellyfin may have added a folder after its answer timed out.
    let listed = new Set<string>();
    try {
      const now = (await jf.virtualFolders()).find((l) => l.Name === library);
      listed = new Set((now?.Locations ?? []).map(samePath));
    } catch {
      // not seen: nothing below is done on a guess
    }
    const notAdded = wanted.filter((w) => !listed.has(samePath(w.path))).map((w) => w.name);
    if (notAdded.length === wanted.length) {
      return this.end(opId, 'failed', addError ? `Jellyfin رفض إضافة المسار: ${addError}` : 'Jellyfin قبل الطلب لكنه لا يُظهر المسار بين مسارات المكتبة. لم يُفحص شيء.', null);
    }
    // it is a library's folder now: no longer "unlinked", whatever the scan says next
    db.prepare('UPDATE nas_folders SET gone_at = ? WHERE id = ? AND gone_at IS NULL').run(this.nowS(), folder.id);
    // ق-05.13: the plan learns of it, so that the audit and the next folder beside it know its library
    let plan: LinkProof['plan'] = how.inPlan ? 'already' : null;
    if (!how.inPlan && this.o.recordAdded) {
      try {
        this.o.recordAdded({ library, path: this.planPath(folder.path), each: how.each !== null, at: new Date(this.now()).toISOString(), by: how.admin });
        plan = 'recorded';
      } catch (e) {
        plan = 'failed';
        this.o.log?.warn(`NAS operation #${opId}: the added folder could not be written to the plan's file: ${text(e)}`);
      }
    }
    const extra = { each: how.each, notAdded, plan };

    this.step(opId, 'scan');
    let problem = await this.scanAndSync(Number(section.id));
    this.step(opId, 'verify');
    let proof = await this.linkProof(folder, section, 'library', extra);
    if (proof.nasFiles > 0 && proof.portalFiles === 0) {
      // the library's own scan read nothing of the folder: Jellyfin opens a new folder at a scan of everything
      this.step(opId, 'scan_all');
      problem = await this.scanAndSync(null);
      this.step(opId, 'verify');
      proof = await this.linkProof(folder, section, 'all', extra);
    }
    const count = `${proof.portalFiles} من ${proof.nasFiles}${proof.nasCounted ? '' : '+'} ملف`;
    if (proof.portalFiles === 0) return this.end(opId, 'failed', `أُضيف المسار، لكن لم يظهر منه شيء في البوابة (${count}).${problem ? ` ${problem}` : ''}`, proof);
    const what = proof.each ? `أُضيفت مجلداته (${proof.each.join('، ')})` : 'أُضيف المسار';
    const unwritten = proof.plan === 'failed' ? ' تعذّر تسجيل المسار في خطة المكتبات؛ أبلغ المدير.' : '';
    if (proof.notAdded.length > 0) {
      return this.end(opId, 'partial', `ظهر ${count} (الأعمال: ${proof.titleCount})، لكن Jellyfin لم يُضف: ${proof.notAdded.map((n) => `«${n}»`).join('، ')}.${problem ? ` ${problem}` : ''}${unwritten}`, proof);
    }
    if (proof.missingCount > 0 || !proof.nasCounted || problem || unwritten) {
      return this.end(opId, 'partial', `${what} وظهر ${count} (الأعمال: ${proof.titleCount}).${problem ? ` ${problem}` : proof.missingCount ? ' بعض الملفات لم يظهر.' : ''}${unwritten}`, proof);
    }
    return this.end(opId, 'ok', `تم: ${what} وظهر ${count} (الأعمال: ${proof.titleCount}).${proof.visible ? '' : ' القسم غير ظاهر للمشتركين بعد: فعّله من «الأقسام».'}`, proof);
  }

  /** The files and titles of a section, by the key of each file's path. */
  private sectionFiles(sectionId: number): { key: string; titleId: number }[] {
    const rows = this.o.db.prepare('SELECT m.nas_path, m.title_id FROM media_files m JOIN titles t ON t.id = m.title_id WHERE t.section_id = ? AND m.nas_path IS NOT NULL').all(sectionId) as {
      nas_path: string;
      title_id: number;
    }[];
    const out = [];
    for (const r of rows) {
      const key = nasKey(r.nas_path, this.o.nasRoot);
      if (key !== null) out.push({ key, titleId: Number(r.title_id) });
    }
    return out;
  }

  private titles(ids: readonly number[]): TitleRef[] {
    if (!ids.length) return [];
    const rows = this.o.db.prepare(`SELECT jf_id, name, kind FROM titles WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY sort_name, id`).all(...ids) as { jf_id: string; name: string; kind: string }[];
    return rows.map((r) => ({ id: r.jf_id, name: r.name, kind: r.kind }));
  }

  /** "share/folder/folder" below the NAS, with the folder's own letters: how the plan writes a path. */
  private planPath(full: string): string {
    return full.slice(this.o.nasRoot.length).split(/[\\/]+/).filter(Boolean).join('/');
  }

  private async linkProof(folder: { path: string; key: string }, section: Section, scan: 'library' | 'all', extra: Pick<LinkProof, 'each' | 'notAdded' | 'plan'>): Promise<LinkProof> {
    const nas = await countMedia(this.o.list, folder.path, this.sep, wantOf(section.kind), this.o.limits?.link ?? LINK_COUNT, 20_000, this.now);
    const under = this.sectionFiles(Number(section.id)).filter((f) => f.key.startsWith(`${folder.key}/`));
    const have = new Set(under.map((f) => f.key));
    const missing = nas.names.filter((rel) => !have.has(`${folder.key}/${rel.normalize('NFC').toLowerCase()}`));
    const titleIds = [...new Set(under.map((f) => f.titleId))];
    return {
      added: extra.notAdded.length === 0,
      ...extra,
      scan,
      nasFiles: nas.files,
      nasCounted: nas.complete,
      portalFiles: have.size,
      missingCount: missing.length,
      missing: missing.slice(0, LIST_MISSING),
      titleCount: titleIds.length,
      titles: this.titles(titleIds.slice(0, LIST_TITLES)),
      visible: (this.o.db.prepare('SELECT status FROM sections WHERE id = ?').get(Number(section.id)) as { status: string } | undefined)?.status === 'active',
    };
  }

  // ---------------------------------------------------------------- sync

  /** One library (its section) or all (null): scan, sync, then what is new and what still shows nothing. */
  async sync(sectionId: number | null, admin: string | null): Promise<{ opId: number }> {
    if (this.busy) throw refuse(BUSY);
    this.busy = true;
    let started = false;
    try {
      const r = await this.checkAndSync(sectionId, admin);
      started = true;
      return r;
    } finally {
      if (!started) this.busy = false;
    }
  }

  private async checkAndSync(sectionId: number | null, admin: string | null): Promise<{ opId: number }> {
    const { db } = this.o;
    const libs = await this.quiet();
    let section: Section | null = null;
    if (sectionId !== null) {
      section = this.sections().find((s) => Number(s.id) === sectionId) ?? null;
      if (!section) throw new AppError('NOT_FOUND', { message: 'لا توجد مكتبة بهذا الرقم.' });
      if (!libs.some((l) => hex(l.ItemId) === section?.jf_id)) throw refuse('هذه المكتبة لم تعد في Jellyfin.');
    }
    const before = db.prepare('SELECT (SELECT coalesce(max(id), 0) FROM titles) AS t, (SELECT coalesce(max(id), 0) FROM media_files) AS f').get() as { t: number; f: number };
    const opId = this.begin('sync', { folderId: null, path: null, library: section?.jf_name ?? null, sectionId, step: 'scan', admin });
    this.o.log?.info(`NAS operation #${opId}: scan and sync ${section ? `"${section.jf_name}"` : 'every library'} (by ${admin ?? '?'})`);
    this.done = (async () => {
      this.step(opId, section ? 'scan' : 'scan_all');
      const problem = await this.scanAndSync(sectionId);
      this.step(opId, 'verify');
      const proof = await this.syncProof(section, { title: Number(before.t), file: Number(before.f) });
      const fresh = proof.newTitleCount ? `أعمال جديدة: ${proof.newTitleCount}، ملفات جديدة: ${proof.newFiles}.` : proof.newFiles ? `لا عمل جديد؛ ملفات جديدة في أعمال موجودة: ${proof.newFiles}.` : 'لا جديد في هذه المزامنة.';
      const waiting = proof.notShownCount ? ` مجلدات فيها ملفات ولم يظهر لها عمل: ${proof.notShownCount}.` : '';
      if (problem) return this.end(opId, 'failed', `${problem} ${fresh}`, proof);
      return this.end(opId, proof.notShownCount || !proof.checkedAll ? 'partial' : 'ok', `${fresh}${waiting}`, proof);
    })()
      .catch((e: unknown) => this.end(opId, 'failed', `حدث خطأ غير متوقع: ${text(e)}`, null))
      .finally(() => {
        this.currentId = null;
        this.busy = false;
      });
    return { opId };
  }

  private async syncProof(section: Section | null, before: { title: number; file: number }): Promise<SyncProof> {
    const { db } = this.o;
    const only = section ? 'AND t.section_id = ?' : '';
    const args = section ? [Number(section.id)] : [];
    const fresh = db.prepare(`SELECT t.id FROM titles t WHERE t.id > ? ${only} ORDER BY t.id`).all(before.title, ...args) as { id: number }[];
    const newFiles = Number((db.prepare(`SELECT count(*) AS n FROM media_files m JOIN titles t ON t.id = m.title_id WHERE m.id > ? ${only}`).get(before.file, ...args) as { n: number }).n);

    // Folders directly inside a library's folders that hold media of its kind and show no title.
    const limits = this.o.limits?.notShown ?? NOT_SHOWN_LOOK;
    const until = this.now() + limits.ms;
    let read = 0;
    let checkedAll = true;
    const notShown: SyncProof['notShown'] = [];
    let notShownCount = 0;
    let libs: VirtualFolderInfo[] = [];
    try {
      libs = await this.o.jf.virtualFolders();
    } catch {
      checkedAll = false;
    }
    for (const s of section ? [section] : this.sections()) {
      const lib = libs.find((l) => hex(l.ItemId) === s.jf_id);
      if (!lib) continue;
      const shown = new Set<string>();
      const files = this.sectionFiles(Number(s.id));
      const locations = (lib.Locations ?? []).map((path) => ({ path, key: nasKey(path, this.o.nasRoot) })).filter((l): l is { path: string; key: string } => l.key !== null);
      for (const l of locations) {
        for (const f of files) {
          if (f.key.startsWith(`${l.key}/`)) shown.add(`${l.key}/${f.key.slice(l.key.length + 1).split('/')[0]}`);
        }
      }
      for (const l of locations) {
        if (read >= limits.dirs || this.now() >= until) {
          checkedAll = false;
          break;
        }
        read += 1;
        let entries;
        try {
          entries = await this.o.list(l.path);
        } catch {
          checkedAll = false;
          continue;
        }
        for (const e of entries) {
          if (!e.dir || SKIP_DIR.test(e.name)) continue;
          if (shown.has(`${l.key}/${e.name.normalize('NFC').toLowerCase()}`)) continue;
          const c = await countMedia(this.o.list, `${l.path}${this.sep}${e.name}`, this.sep, wantOf(s.kind), this.o.limits?.quick ?? QUICK_COUNT, 0, this.now);
          read += 1;
          if (c.files === 0) continue;
          notShownCount += 1;
          if (notShown.length < LIST_NOT_SHOWN) notShown.push({ name: e.name, path: `${l.path}${this.sep}${e.name}`, library: s.jf_name, files: c.files });
        }
      }
    }
    return {
      newTitleCount: fresh.length,
      newTitles: this.titles(fresh.slice(0, LIST_TITLES).map((r) => Number(r.id))),
      newFiles,
      notShownCount,
      notShown,
      checkedAll,
    };
  }
}
