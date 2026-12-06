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
//   folder (ق-05.14) ONE folder inside a library, without scanning the library: Jellyfin is told
//          that the folder changed (POST /Library/Media/Updated) and reads it by itself a minute
//          later, saying nothing back; the catalogue's quick sync (only what Jellyfin saved since
//          the last one) is run until the folder's files are all there, or nothing more arrives.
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

/** ق-05.14: one folder inside a library, read by Jellyfin alone and brought by the quick sync. */
export interface FolderProof {
  folder: true;
  /** Files of the library's kind under the folder on the NAS. */
  nasFiles: number;
  nasCounted: boolean;
  /** Of those, in the catalogue before the operation, and now. */
  portalBefore: number;
  portalFiles: number;
  missingCount: number;
  missing: string[];
  titleCount: number;
  titles: TitleRef[];
  /** Seconds from the report to Jellyfin until the wait ended, and the delay Jellyfin keeps before it reads. */
  waitedS: number;
  delayS: number;
  /** false: the wait ended because nothing more arrived (or at its ceiling), not because every file was there. */
  complete: boolean;
}

export const LIST_MISSING = 20;
export const LIST_TITLES = 50;
export const LIST_NOT_SHOWN = 50;
export interface CountLimits {
  dirs: number;
  ms: number;
  /** Stop once this many files were found (1: "is there any?"). */
  files?: number;
  /** Go down into the last folder found before reading the folders beside it: the way to a first file is short. */
  deep?: boolean;
}
/** One folder's own count: a whole series library folder of the real NAS is under 2,000 folders. */
export const LINK_COUNT: CountLimits = Object.freeze({ dirs: 6000, ms: 180_000 });
/**
 * "Has this folder any media?": downwards first, and answered by the first file.
 * Until 2026-12-06 this read 40 folders level by level and took "none found so far" for "none":
 * a folder of year folders, with many series whose episodes lie in season folders, has no file
 * in its first 40 folders read that way, and the owner's first real link was refused for it.
 * The 2,000 folders are only ever read where there is nothing to find.
 */
export const QUICK_COUNT: CountLimits = Object.freeze({ dirs: 2000, ms: 60_000, files: 1, deep: true });
/** How many files a folder that shows no title holds, for the line that names it: an idea of it, not a count. */
export const NOT_SHOWN_COUNT: CountLimits = Object.freeze({ dirs: 60, ms: 20_000, deep: true });
/** The look at the folders of the libraries after a sync. */
export const NOT_SHOWN_LOOK: CountLimits = Object.freeze({ dirs: 3000, ms: 120_000 });

/** The wait of a folder sync (ق-05.14). Jellyfin gives no sign of its end: the files arriving are the sign. */
export interface FolderWait {
  /** Between two quick syncs. */
  pollMs: number;
  /** Nothing new for this long, after Jellyfin's own delay: the wait ends. */
  quietMs: number;
  /** Whatever happens, the wait ends here. */
  maxMs: number;
  /** Jellyfin's delay when it does not say (its default). */
  defaultDelayS: number;
}
export const FOLDER_WAIT: FolderWait = Object.freeze({ pollMs: 30_000, quietMs: 150_000, maxMs: 20 * 60_000, defaultDelayS: 60 });

type Want = 'video' | 'audio';
/** A section of sounds reads sounds; every other kind reads pictures. */
export const wantOf = (sectionKind: string): Want => (sectionKind === 'audio' ? 'audio' : 'video');

export interface Counted {
  files: number;
  /** Paths below the folder, "/" between the parts, at most `keep` of them. */
  names: string[];
  complete: boolean;
}
/**
 * The files of one kind under a folder, by their names alone. A folder that cannot be read, or a
 * ceiling reached, leaves the count incomplete: files 0 with complete false is "not known", never "none".
 */
export async function countMedia(list: ListDir, dir: string, sep: string, want: Want, limits: CountLimits, keep: number, now: () => number = Date.now): Promise<Counted> {
  const out: Counted = { files: 0, names: [], complete: true };
  const until = now() + limits.ms;
  const queue: { dir: string; rel: string }[] = [{ dir, rel: '' }];
  let read = 0;
  while (queue.length) {
    if (read >= limits.dirs || now() >= until || (limits.files !== undefined && out.files >= limits.files)) {
      out.complete = false;
      break;
    }
    const at = (limits.deep ? queue.pop() : queue.shift()) as { dir: string; rel: string };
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

/** Is there a file of this kind under the folder? 'unknown': none was found, and not all of it could be read. */
export async function holdsMedia(list: ListDir, dir: string, sep: string, want: Want, limits: CountLimits = QUICK_COUNT, now: () => number = Date.now): Promise<'yes' | 'no' | 'unknown'> {
  const c = await countMedia(list, dir, sep, want, limits, 0, now);
  return c.files > 0 ? 'yes' : c.complete ? 'no' : 'unknown';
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

/** Folders named as a year, or as a few years: "2023", "٢٠٢٤", "2021-2022", "2021 - 22". */
export function yearNamedFolders(names: readonly string[]): string[] {
  return names.filter((n) => /^(?:19|20)\d{2}(?:\s*[-_\u2013]\s*(?:(?:19|20)\d{2}|\d{2}))?$/.test(String(n).trim().replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))));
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

// ------------------------------------------------------------------ a folder inside a library (ق-05.14)

const unslash = (p: string): string => p.trim().replace(/\//g, '\\').replace(/\\+$/, '');
const plain = (s: string): string => s.normalize('NFC').trim().toLowerCase();
const badSegment = (seg: string): boolean => seg === '' || seg === '.' || seg === '..';

/**
 * Where a typed folder may lie inside a library's folders, most likely first:
 *   - a whole address ("\\\\host\\share\\a\\b"): the library folder it is, or is inside of;
 *   - a part of one ("المسلسلات العربية/2026/مسلسل"): its first names are matched against the last
 *     names of each library folder, and it is also tried as lying directly inside each one.
 * The NAS decides among the candidates (the names must exist); none here means "not in this library".
 */
export function folderCandidates(locations: readonly string[], typed: string): { location: string; rest: string[] }[] {
  const t = unslash(typed);
  if (!t) return [];
  if (t.startsWith('\\\\')) {
    const key = samePath(t);
    for (const loc of [...locations].sort((a, b) => b.length - a.length)) {
      const l = samePath(loc);
      if (key === l) return [{ location: loc, rest: [] }];
      if (!key.startsWith(`${l}\\`)) continue;
      const rest = t.slice(unslash(loc).length + 1).split('\\');
      return rest.some(badSegment) ? [] : [{ location: loc, rest }];
    }
    return [];
  }
  const segs = t.split('\\').filter((x) => x !== '');
  if (!segs.length || segs.some(badSegment)) return [];
  const out: { location: string; rest: string[]; overlap: number }[] = [];
  for (const loc of locations) {
    const tail = unslash(loc).split('\\').filter(Boolean);
    let overlap = 0;
    for (let k = Math.min(tail.length, segs.length); k >= 1; k -= 1) {
      if (tail.slice(-k).every((x, i) => plain(x) === plain(segs[i] as string))) {
        overlap = k;
        break;
      }
    }
    out.push({ location: loc, rest: segs.slice(overlap), overlap });
  }
  return out.sort((a, b) => b.overlap - a.overlap).map(({ location, rest }) => ({ location, rest }));
}

// ------------------------------------------------------------------ the operations

export type OpsJellyfin = Pick<JellyfinClient, 'hasAdminKey' | 'virtualFolders' | 'addLibraryPath' | 'canReadFolder' | 'libraryScanTask'> & Partial<Pick<JellyfinClient, 'reportPathChanged' | 'libraryMonitorDelay'>>;
/** The catalogue's quick sync (jellyfin/sync.ts), for a folder sync: only what Jellyfin saved since the last good run. */
export interface OpsCatalog {
  readonly running: unknown;
  start(kind: 'incremental', o: { source: 'admin' }): { runId: number; done: Promise<unknown> } | null;
}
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
  /** ق-05.14: without it a folder alone cannot be synced. */
  catalog?: OpsCatalog;
  /** The wait between two looks (the tests do not wait). */
  sleep?: (ms: number) => Promise<void>;
  folderWait?: Partial<FolderWait>;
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
  /** ق-05.14, while a folder sync waits for Jellyfin: how many of the folder's files are in the catalogue so far. */
  folderProgress: { portalFiles: number; nasFiles: number | null; delayS: number } | null;
  result: LinkProof | SyncProof | FolderProof | null;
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
  private folderLive: OpView['folderProgress'] = null;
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
      folderProgress: r.status === 'running' && Number(r.id) === this.currentId ? this.folderLive : null,
      result: r.result === null ? null : (JSON.parse(r.result) as LinkProof | SyncProof | FolderProof),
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

  private end(id: number, status: OpStatus, message: string, result: LinkProof | SyncProof | FolderProof | null): void {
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
    const none = want === 'audio' ? 'لا ملفات صوت في هذا المجلد تقرؤها هذه المكتبة.' : 'لا ملفات فيديو في هذا المجلد تقرؤها هذه المكتبة.';
    const any = await holdsMedia(this.o.list, folder.path, this.sep, want, quick, this.now);
    if (any === 'no') throw refuse(none);
    if (any === 'unknown') throw refuse('لم نعثر على ملف من نوع هذه المكتبة في المجلد، وقراءته لم تكتمل (مجلدات كثيرة جداً، أو مجلد لم يُجب). أعد المحاولة؛ وإن تكرر فأبلغ المدير.');
    // ق-05.12: a folder of year folders goes to a series library folder by folder
    let each: string[] | null = null;
    const groups: string[] = [];
    if (lib.CollectionType === 'tvshows' && holdsYearsDirectly(dirs)) {
      each = await this.eachFolder(folder.path, dirs, want, quick, groups);
      if (each.length === 0) throw refuse(none);
    }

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
    this.done = this.runLink(opId, { id: Number(folder.id), path: folder.path, key: folder.path_key }, name, section, { each, groups, inPlan, admin })
      .catch((e: unknown) => this.end(opId, 'failed', `حدث خطأ غير متوقع: ${text(e)}`, null))
      .finally(() => {
        this.o.lock.release();
        this.currentId = null;
        this.busy = false;
      });
    return { opId };
  }

  /**
   * ق-05.12: the folders of a folder of years that become paths of a series library, by the names
   * below it ("2023", or "كوري\\2023" when a folder among the years is itself a folder of years:
   * one level more, no deeper). A folder with no video is left out; one that could not be read to
   * the end is taken (an empty path harms nothing, a year left out would be lost without a word).
   * groups: the folders that were opened that way, for the plan.
   */
  private async eachFolder(base: string, dirs: readonly string[], want: Want, quick: CountLimits, groups: string[], prefix = ''): Promise<string[]> {
    const out: string[] = [];
    for (const name of [...dirs].sort((a, b) => a.localeCompare(b, 'ar', { numeric: true }))) {
      const at = `${base}${this.sep}${name}`;
      const shown = `${prefix}${name}`;
      let own;
      try {
        own = (await this.o.list(at)).filter((e) => e.dir && !SKIP_DIR.test(e.name)).map((e) => e.name);
      } catch {
        throw refuse(`تعذّرت قراءة المجلد «${shown}» داخله على الـ NAS الآن. أعد المحاولة.`);
      }
      if ((await holdsMedia(this.o.list, at, this.sep, want, quick, this.now)) === 'no') continue;
      if (holdsSeasonsDirectly(own)) {
        throw refuse(`هذا المجلد فيه مجلدات سنوات، ومعها «${shown}» وفيه مواسم مسلسل مباشرة. انقل «${shown}» إلى داخل مجلد سنته (من File Station)، ثم اضغط «ربط ومزامنة» مرة أخرى.`);
      }
      if (prefix === '' && holdsYearsDirectly(own)) {
        groups.push(name);
        out.push(...(await this.eachFolder(at, own, want, quick, groups, `${name}${this.sep}`)));
      } else out.push(shown);
    }
    return out;
  }

  private async runLink(
    opId: number,
    folder: { id: number; path: string; key: string },
    library: string,
    section: Section,
    how: { each: string[] | null; groups: string[]; inPlan: boolean; admin: string | null },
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
        const at = new Date(this.now()).toISOString();
        this.o.recordAdded({ library, path: this.planPath(folder.path), each: how.each !== null, at, by: how.admin });
        // a folder of years among the years: its own folders are the paths, and the next one put in it follows
        for (const g of how.groups) this.o.recordAdded({ library, path: this.planPath(`${folder.path}${this.sep}${g}`), each: true, at, by: how.admin });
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

  // ---------------------------------------------------------------- one folder inside a library (ق-05.14)

  /** The library of a section as Jellyfin has it now, or a refusal. */
  private libraryOf(sectionId: number, libs: readonly VirtualFolderInfo[]): { section: Section; lib: VirtualFolderInfo } {
    const section = this.sections().find((x) => Number(x.id) === sectionId);
    if (!section) throw new AppError('NOT_FOUND', { message: 'لا توجد مكتبة بهذا الرقم.' });
    const lib = libs.find((l) => hex(l.ItemId) === section.jf_id);
    if (!lib) throw refuse('هذه المكتبة لم تعد في Jellyfin.');
    return { section, lib };
  }

  /**
   * The folder a person typed or picked, as it is on the NAS: the library folder as Jellyfin
   * writes it, then each name below it as the NAS spells it. Jellyfin looks a path up letter for
   * letter, so the spelling matters.
   */
  private async realFolder(lib: VirtualFolderInfo, typed: string): Promise<string> {
    const candidates = folderCandidates(lib.Locations ?? [], typed);
    if (!candidates.length) throw refuse(`هذا المسار ليس داخل مسارات مكتبة «${lib.Name ?? ''}». لمجلد خارج المكتبات استعمل «ربط ومزامنة».`);
    const found: string[] = [];
    for (const c of candidates) {
      let at = c.location;
      let ok = true;
      for (const seg of c.rest) {
        let entries;
        try {
          entries = await this.o.list(at);
        } catch {
          ok = false;
          break;
        }
        const dirs = entries.filter((e) => e.dir && !SKIP_DIR.test(e.name)).map((e) => e.name);
        const name = dirs.find((n) => n === seg) ?? dirs.find((n) => plain(n) === plain(seg));
        if (name === undefined) {
          ok = false;
          break;
        }
        at = `${at}${this.sep}${name}`;
      }
      if (!ok) continue;
      // a whole address names one place; a part of one may fit several library folders
      if (unslash(typed).startsWith('\\\\')) return at;
      if (!found.includes(at)) found.push(at);
    }
    if (found.length === 0) throw refuse('لم نجد هذا المجلد على الـ NAS داخل مسارات المكتبة. تأكد من الاسم، أو اختره من القائمة.');
    if (found.length > 1) throw refuse(`أكثر من مجلد في المكتبة يطابق هذا المسار (${found.length}). اختره من القائمة، أو الصق عنوانه كاملاً.`);
    return found[0] as string;
  }

  /** The folders to pick from: a library's own folders, or what is inside one of them (names only, from the NAS). */
  async browse(sectionId: number, at: string | null): Promise<{ sectionId: number; library: string; path: string | null; parent: string | null; atTop: boolean; folders: { name: string; path: string }[] }> {
    let libs: VirtualFolderInfo[];
    try {
      libs = await this.o.jf.virtualFolders();
    } catch (e) {
      throw new AppError('JELLYFIN_DOWN', { message: 'Jellyfin لا يجيب الآن. حاول بعد دقائق.', cause: e });
    }
    const { section, lib } = this.libraryOf(sectionId, libs);
    const locations = lib.Locations ?? [];
    const order = (a: { name: string }, b: { name: string }): number => a.name.localeCompare(b.name, 'ar', { numeric: true });
    const base = { sectionId: Number(section.id), library: section.jf_name };
    if (at === null) {
      // one library folder: its name alone says little ("2024"), so the folder above it comes with it
      const label = (p: string): string => unslash(p).split('\\').filter(Boolean).slice(-2).join(' / ');
      return { ...base, path: null, parent: null, atTop: true, folders: locations.map((p) => ({ name: label(p), path: p })).sort(order) };
    }
    const real = await this.realFolder(lib, at);
    let entries;
    try {
      entries = await this.o.list(real);
    } catch {
      throw refuse('تعذّرت قراءة المجلد على الـ NAS الآن.');
    }
    const isLocation = locations.some((l) => samePath(l) === samePath(real));
    const cut = Math.max(real.lastIndexOf('\\'), real.lastIndexOf('/'));
    return {
      ...base,
      path: real,
      parent: isLocation ? null : real.slice(0, cut),
      atTop: false,
      folders: entries.filter((e) => e.dir && !SKIP_DIR.test(e.name)).map((e) => ({ name: e.name, path: `${real}${this.sep}${e.name}` })).sort(order),
    };
  }

  /** Checks, then starts the work: Jellyfin is told of the folder, and the quick sync brings what it read. */
  async syncFolder(sectionId: number, typed: string, admin: string | null): Promise<{ opId: number }> {
    if (this.busy) throw refuse(BUSY);
    this.busy = true;
    let started = false;
    try {
      const { jf, catalog } = this.o;
      if (!catalog || !jf.reportPathChanged) throw refuse('مزامنة مجلد وحده غير مفعّلة في هذا التشغيل.');
      const libs = await this.quiet();
      const { section, lib } = this.libraryOf(sectionId, libs);
      const real = await this.realFolder(lib, typed);
      const want = wantOf(section.kind);
      // 'unknown' goes on: telling Jellyfin of a folder harms nothing, and the proof counts it in full
      if ((await holdsMedia(this.o.list, real, this.sep, want, this.o.limits?.quick ?? QUICK_COUNT, this.now)) === 'no') {
        throw refuse(want === 'audio' ? 'لا ملفات صوت في هذا المجلد تقرؤها هذه المكتبة.' : 'لا ملفات فيديو في هذا المجلد تقرؤها هذه المكتبة.');
      }
      const key = nasKey(real, this.o.nasRoot);
      if (key === null) throw refuse('هذا المسار ليس على الـ NAS، فلا يُقابَل بما في البوابة. استعمل «مزامنة مكتبة».');

      const opId = this.begin('sync', { folderId: null, path: real, library: section.jf_name, sectionId: Number(section.id), step: 'scan', admin });
      this.o.log?.info(`NAS operation #${opId}: sync the folder ${real} of "${section.jf_name}" alone (by ${admin ?? '?'})`);
      this.folderLive = null;
      this.done = this.runFolder(opId, { path: real, key }, section)
        .catch((e: unknown) => this.end(opId, 'failed', `حدث خطأ غير متوقع: ${text(e)}`, null))
        .finally(() => {
          this.folderLive = null;
          this.currentId = null;
          this.busy = false;
        });
      started = true;
      return { opId };
    } finally {
      if (!started) this.busy = false;
    }
  }

  private async runFolder(opId: number, folder: { path: string; key: string }, section: Section): Promise<void> {
    const { jf } = this.o;
    const catalog = this.o.catalog as OpsCatalog;
    const wait: FolderWait = { ...FOLDER_WAIT, ...this.o.folderWait };
    const sleep = this.o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const under = (): Set<string> => new Set(this.sectionFiles(Number(section.id)).filter((f) => f.key.startsWith(`${folder.key}/`)).map((f) => f.key));
    const portalBefore = under().size;

    let delayS = wait.defaultDelayS;
    try {
      delayS = (await jf.libraryMonitorDelay?.()) ?? wait.defaultDelayS;
    } catch {
      // Jellyfin's default is assumed
    }
    const toldAt = this.now();
    try {
      await (jf.reportPathChanged as NonNullable<OpsJellyfin['reportPathChanged']>)(folder.path);
    } catch (e) {
      return this.end(opId, 'failed', `Jellyfin لم يقبل طلب قراءة المجلد: ${text(e)}`, null);
    }
    // while Jellyfin keeps its delay, the folder is counted
    const nas = await countMedia(this.o.list, folder.path, this.sep, wantOf(section.kind), this.o.limits?.link ?? LINK_COUNT, 20_000, this.now);
    this.folderLive = { portalFiles: portalBefore, nasFiles: nas.complete ? nas.files : null, delayS };

    const readsFrom = toldAt + delayS * 1000;
    let have = portalBefore;
    let lastGrowth = readsFrom;
    let complete = false;
    let problem: string | null = null;
    if (this.now() < readsFrom) await sleep(readsFrom - this.now());
    for (;;) {
      await sleep(wait.pollMs);
      // only what Jellyfin saved since the last good sync, in every library: seconds, not a scan
      const run = catalog.running ? null : catalog.start('incremental', { source: 'admin' });
      if (run) {
        await run.done;
        const row = this.o.db.prepare('SELECT status, message FROM sync_runs WHERE id = ?').get(run.runId) as { status: string; message: string | null } | undefined;
        problem = row && row.status !== 'ok' && row.status !== 'partial' ? `مزامنة الفهرس لم تكتمل${row.message ? ` (${row.message})` : ''}.` : null;
      }
      const now = under().size;
      if (now > have) {
        have = now;
        lastGrowth = this.now();
      }
      this.folderLive = { portalFiles: have, nasFiles: nas.complete ? nas.files : null, delayS };
      if (nas.complete && have >= nas.files) {
        complete = true;
        break;
      }
      if (this.now() - lastGrowth >= wait.quietMs || this.now() - toldAt >= wait.maxMs) break;
    }

    this.step(opId, 'verify');
    const files = under();
    const missing = nas.names.filter((rel) => !files.has(`${folder.key}/${rel.normalize('NFC').toLowerCase()}`));
    const titleIds = [...new Set(this.sectionFiles(Number(section.id)).filter((f) => f.key.startsWith(`${folder.key}/`)).map((f) => f.titleId))];
    const proof: FolderProof = {
      folder: true,
      nasFiles: nas.files,
      nasCounted: nas.complete,
      portalBefore,
      portalFiles: files.size,
      missingCount: missing.length,
      missing: missing.slice(0, LIST_MISSING),
      titleCount: titleIds.length,
      titles: this.titles(titleIds.slice(0, LIST_TITLES)),
      waitedS: Math.round((this.now() - toldAt) / 1000),
      delayS,
      complete,
    };
    const count = `${proof.portalFiles} من ${proof.nasFiles}${proof.nasCounted ? '' : '+'} ملف`;
    const fresh = proof.portalFiles - portalBefore;
    const tail = problem ? ` ${problem}` : '';
    if (complete && !problem) {
      return this.end(opId, 'ok', fresh > 0 ? `تم: ظهر ${count} من هذا المجلد (الجديد: ${fresh}).` : `لا جديد: ملفات هذا المجلد ظاهرة كلها أصلاً (${count}).`, proof);
    }
    if (complete) return this.end(opId, 'partial', `ظهر ${count} من هذا المجلد (الجديد: ${fresh}).${tail}`, proof);
    if (fresh > 0) {
      const why = missing.length > 0 ? 'بعض الملفات لم يظهر.' : 'المجلد كبير ولم يكتمل عدّه على الـ NAS، فلا يُجزم أن كل ما فيه ظهر.';
      return this.end(opId, 'partial', `ظهر ${count} من هذا المجلد (الجديد: ${fresh}). ${why}${tail}`, proof);
    }
    return this.end(
      opId,
      'failed',
      `لم يظهر شيء جديد من هذا المجلد (${count}) بعد انتظار ${proof.waitedS} ثانية. قد يكون Jellyfin لم يتعرّف على ترتيبه، أو ما زال يقرؤه: أعد المحاولة بعد دقائق، أو استعمل «مزامنة مكتبة».${tail}`,
      proof,
    );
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
          const c = await countMedia(this.o.list, `${l.path}${this.sep}${e.name}`, this.sep, wantOf(s.kind), this.o.limits?.quick ?? NOT_SHOWN_COUNT, 0, this.now);
          read += 1;
          if (c.files === 0) {
            // nothing found and not all read: not called empty, and the look is not called whole
            if (!c.complete) checkedAll = false;
            continue;
          }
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
