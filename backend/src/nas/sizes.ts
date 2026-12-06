// Decision ق-09 (T127) — what each title takes on the NAS (data-model.md "011_stale"; contract 6.10).
//
// "المحتوى الراكد وتوفير المساحة" in /admin sorts the titles nobody watches by the room they take. The
// room is measured here, in the background, and kept in title_sizes, so the page opens at once:
//   1. From the catalogue alone (no request to the NAS) each film, series and clip gets its unit:
//        folder  a series' own folder, when no other title has a file in it: everything in it counts
//                (subtitles, pictures, files Jellyfin did not read), as deleting the folder frees it;
//        files   anything else: the files the catalogue knows, each by itself.
//      Until it is measured, a unit's size is the sum of the sizes Jellyfin read ("estimated").
//   2. A run (after the nightly sync, or "تحديث الأحجام") reads the size of every file of every unit:
//      the names of a folder, then the size of each file. No file is opened.
//      Never measured first (the largest estimates first), then the oldest measure.
// Nothing is written to the NAS or to Jellyfin, and nothing here deletes: the page shows a path to copy.
//
// A run stops at its time limit and the next one goes on from where the oldest measures are. A unit
// the NAS does not answer for keeps what it had; when the first units all fail, the NAS is taken to
// be down and the run fails without touching anything.

import { stat } from 'node:fs/promises';
import type { Db } from '../db/db.js';
import { splitNasPath } from '../stream/accel.js';
import { LIST_TIMEOUT_MS, listDir, type ListDir } from './watch.js';

/** The kinds that take room worth looking at: sound files are small and many, and are left out (ق-09.3). */
export const SIZED_KINDS = "'movie', 'series', 'video'";

export type UnitKind = 'folder' | 'files';
export type SizeState = 'estimated' | 'measured' | 'partial' | 'missing';

export interface Unit {
  titleId: number;
  unit: UnitKind;
  /** The folder; or the file; or, for several files, the folder that holds them all. */
  path: string;
  /** Lower case: "sa7-05". */
  share: string;
  /** unit 'files': every file to measure. Empty for a folder. */
  files: string[];
  estBytes: number;
  estFiles: number;
}

// ------------------------------------------------------------------ paths
interface NasFile {
  host: string;
  share: string;
  /** The folders down to the file's own, as they are written. */
  dirs: string[];
}
const keyOf = (share: string, dirs: readonly string[]): string => [share, ...dirs].join('/').normalize('NFC').toLowerCase();
const shown = (host: string, share: string, dirs: readonly string[]): string => `\\\\${[host, share, ...dirs].join('\\')}`;

function parse(nasPath: string, nasHost: string): NasFile | null {
  const s = splitNasPath(nasPath, nasHost);
  if (!s) return null;
  // the host as the path writes it (an address, or a name in other capitals)
  const host = nasPath.replace(/\\/g, '/').slice(2).split('/')[0] as string;
  return { host, share: s.share, dirs: s.parts.slice(0, -1) };
}

/**
 * The unit of every film, series and clip that has a file on the NAS (step 1 above). Catalogue only.
 * A series' folder is the one Jellyfin gave (titles.folder), else the folder that holds all its
 * files; either is taken only when every file under it is this series' own.
 */
export function planUnits(db: Db, nasHost: string): Unit[] {
  const titles = db.prepare(`SELECT id, kind, folder FROM titles WHERE kind IN (${SIZED_KINDS}) ORDER BY id`).all() as { id: number; kind: string; folder: string | null }[];
  const rows = db.prepare('SELECT title_id, nas_path, size FROM media_files WHERE nas_path IS NOT NULL ORDER BY title_id, id').all() as { title_id: number; nas_path: string; size: number | null }[];

  // whose files lie under each folder: one title's id, or MANY
  const MANY = -1;
  const owner = new Map<string, number>();
  const byTitle = new Map<number, { path: string; at: NasFile; size: number }[]>();
  for (const r of rows) {
    const at = parse(r.nas_path, nasHost);
    if (!at) continue;
    const id = Number(r.title_id);
    let list = byTitle.get(id);
    if (!list) byTitle.set(id, (list = []));
    list.push({ path: r.nas_path, at, size: Number(r.size ?? 0) });
    for (let n = 1; n <= at.dirs.length; n += 1) {
      const k = keyOf(at.share, at.dirs.slice(0, n));
      const had = owner.get(k);
      if (had === undefined) owner.set(k, id);
      else if (had !== id) owner.set(k, MANY);
    }
  }

  const out: Unit[] = [];
  for (const t of titles) {
    const id = Number(t.id);
    const files = byTitle.get(id);
    if (!files) continue; // nothing of it on the NAS
    const first = (files[0] as (typeof files)[number]).at;
    const estBytes = files.reduce((n, f) => n + f.size, 0);
    // the folder all its files share (none: files in two shares, or straight in a share)
    let common = files.every((f) => f.at.share.toLowerCase() === first.share.toLowerCase()) ? first.dirs.length : 0;
    for (const f of files) {
      let n = 0;
      while (n < common && n < f.at.dirs.length && keyOf('', [f.at.dirs[n] as string]) === keyOf('', [first.dirs[n] as string])) n += 1;
      common = n;
    }
    const share = first.share.toLowerCase();
    let folder: string | null = null;
    if (t.kind === 'series') {
      const given = t.folder ? splitNasPath(t.folder, nasHost) : null;
      if (given && owner.get(keyOf(given.share, given.parts)) === id) folder = shown(first.host, given.share, given.parts);
      else if (common >= 1 && owner.get(keyOf(first.share, first.dirs.slice(0, common))) === id) folder = shown(first.host, first.share, first.dirs.slice(0, common));
    }
    if (folder !== null) out.push({ titleId: id, unit: 'folder', path: folder, share, files: [], estBytes, estFiles: files.length });
    else {
      const path = files.length === 1 || common < 1 ? (files[0] as (typeof files)[number]).path : shown(first.host, first.share, first.dirs.slice(0, common));
      out.push({ titleId: id, unit: 'files', path, share, files: files.map((f) => f.path), estBytes, estFiles: files.length });
    }
  }
  return out;
}

/**
 * title_sizes follows the plan: a row for every unit (an estimate until measured), none for a title
 * that has no unit any more; a unit that moved is an estimate again. What was measured stays.
 */
export function applyPlan(db: Db, units: readonly Unit[]): { added: number; reset: number; removed: number } {
  const res = { added: 0, reset: 0, removed: 0 };
  db.tx(() => {
    const had = new Map((db.prepare('SELECT title_id, unit, path, state FROM title_sizes').all() as { title_id: number; unit: string; path: string; state: SizeState }[]).map((r) => [Number(r.title_id), r]));
    const put = db.prepare(
      `INSERT INTO title_sizes (title_id, unit, path, share, bytes, files, state, measured_at) VALUES (?, ?, ?, ?, ?, ?, 'estimated', NULL)
       ON CONFLICT (title_id) DO UPDATE SET unit = excluded.unit, path = excluded.path, share = excluded.share, bytes = excluded.bytes, files = excluded.files,
         state = 'estimated', measured_at = NULL`,
    );
    for (const u of units) {
      const old = had.get(u.titleId);
      had.delete(u.titleId);
      const moved = old !== undefined && (old.unit !== u.unit || old.path !== u.path);
      // an estimate follows the catalogue; a measure is kept until the next run
      if (old !== undefined && !moved && old.state !== 'estimated') continue;
      put.run(u.titleId, u.unit, u.path, u.share, u.estBytes, u.estFiles);
      if (old === undefined) res.added += 1;
      else if (moved) res.reset += 1;
    }
    const drop = db.prepare('DELETE FROM title_sizes WHERE title_id = ?');
    for (const id of had.keys()) res.removed += Number(drop.run(id).changes);
  });
  return res;
}

// ------------------------------------------------------------------ measuring
/** The size of a file in bytes; rejects when it cannot be read. */
export type SizeOf = (path: string) => Promise<number>;

/** The real one: a file's size by its name, with a time limit. The file is not opened. */
export function sizeOfFile(timeoutMs: number = LIST_TIMEOUT_MS, read: (path: string) => Promise<{ size: number }> = (path) => stat(path)): SizeOf {
  return async (path) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('no answer'), { code: 'ETIMEDOUT' })), timeoutMs);
    });
    try {
      return Number((await Promise.race([read(path), late])).size);
    } finally {
      clearTimeout(timer);
    }
  };
}

export interface SizeLimits {
  /** The whole run. */
  totalMs: number;
  /** Folders read under one title's folder; past it the size is "at least". */
  dirsPerTitle: number;
  /** Sizes asked at the same time. */
  parallel: number;
  /** The run fails when this many units in a row get no answer and none has answered yet. */
  giveUpAfter: number;
}
export const SIZE_LIMITS: SizeLimits = Object.freeze({ totalMs: 45 * 60_000, dirsPerTitle: 5000, parallel: 8, giveUpAfter: 5 });

export interface Measured {
  bytes: number;
  files: number;
  state: Exclude<SizeState, 'estimated'>;
}

const codeOf = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : '';
};
/** The file or folder is not there (deleted, moved, renamed): an answer, not a failure. */
const gone = (e: unknown): boolean => codeOf(e) === 'ENOENT' || codeOf(e) === 'ENOTDIR';
const errorText = (e: unknown): string => String(codeOf(e) || (e as { message?: unknown } | null)?.message || e).slice(0, 160);

/** Thrown for a unit the NAS gave no answer for at all: what it had is kept. */
export class Unreachable extends Error {}

async function inChunks<T>(items: readonly T[], size: number, work: (x: T) => Promise<void>): Promise<void> {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(work));
}

/** Everything under a folder, whatever it is. A folder inside it that cannot be read makes the size "at least". */
export async function measureFolder(root: string, o: { list: ListDir; size: SizeOf; sep: string; limits: SizeLimits }): Promise<Measured> {
  let bytes = 0;
  let files = 0;
  let dirs = 0;
  let partial = false;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop() as string;
    let entries;
    try {
      entries = await o.list(dir);
    } catch (e) {
      if (dir !== root) {
        partial = true;
        continue;
      }
      if (gone(e)) return { bytes: 0, files: 0, state: 'missing' };
      throw new Unreachable(errorText(e));
    }
    dirs += 1;
    await inChunks(entries.filter((x) => !x.dir), o.limits.parallel, async (f) => {
      try {
        // (the sum is taken after the answer: several are asked at once)
        const n = await o.size(`${dir}${o.sep}${f.name}`);
        bytes += n;
        files += 1;
      } catch (e) {
        // taken away between the listing and the look: it takes no room any more
        if (!gone(e)) partial = true;
      }
    });
    if (dirs >= o.limits.dirsPerTitle) {
      partial = partial || stack.length > 0 || entries.some((x) => x.dir);
      break;
    }
    for (const d of entries) if (d.dir) stack.push(`${dir}${o.sep}${d.name}`);
  }
  return { bytes, files, state: partial ? 'partial' : 'measured' };
}

/** The files the catalogue knows, each by itself. All gone: 'missing'; some gone or unread: 'partial'. */
export async function measureFiles(paths: readonly string[], o: { size: SizeOf; limits: SizeLimits }): Promise<Measured> {
  let bytes = 0;
  let files = 0;
  let missing = 0;
  let failed: unknown = null;
  let failures = 0;
  await inChunks(paths, o.limits.parallel, async (p) => {
    try {
      const n = await o.size(p);
      bytes += n;
      files += 1;
    } catch (e) {
      if (gone(e)) missing += 1;
      else {
        failures += 1;
        failed = e;
      }
    }
  });
  if (failures > 0 && files === 0 && missing === 0) throw new Unreachable(errorText(failed));
  if (files === 0 && failures === 0) return { bytes: 0, files: 0, state: 'missing' };
  return { bytes, files, state: missing > 0 || failures > 0 ? 'partial' : 'measured' };
}

// ------------------------------------------------------------------ the meter: one run at a time
export type RunSource = 'nightly' | 'admin';
export type RunStatus = 'ok' | 'partial' | 'failed';

export interface RunOutcome {
  runId: number;
  status: RunStatus;
  total: number;
  done: number;
  bytes: number;
  message: string | null;
}

export interface MeterOptions {
  db: Db;
  nasHost: string;
  /** What joins a folder and a name in a path: "\\" on the server. */
  sep?: string;
  list?: ListDir;
  size?: SizeOf;
  now?: () => number;
  limits?: Partial<SizeLimits>;
  log?: { info: (s: string) => void; warn: (s: string) => void };
}

/** The nightly clean-up keeps this many runs (nas/watch.ts, deleteOldNasRows). */
export const RUNS_KEEP = 100;

export class SizeMeter {
  private readonly o: MeterOptions;
  private readonly now: () => number;
  private readonly limits: SizeLimits;
  private current: { runId: number; startedAt: number; total: number; done: number } | null = null;
  /** The catalogue the rows were last made to follow (ensure). */
  private planned: string | null = null;

  constructor(o: MeterOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.limits = { ...SIZE_LIMITS, ...o.limits };
  }

  get running(): { runId: number; startedAt: number; total: number; done: number } | null {
    return this.current ? { ...this.current } : null;
  }

  /** Runs left "running" by a backend that stopped: marked interrupted at the next start. */
  recoverInterrupted(): number {
    const nowS = Math.floor(this.now() / 1000);
    return Number(this.o.db.prepare("UPDATE size_runs SET status = 'interrupted', finished_at = ?, message = 'the backend stopped during the run' WHERE status = 'running'").run(nowS).changes);
  }

  private catalogue(): string {
    const r = this.o.db
      .prepare('SELECT (SELECT coalesce(max(id), 0) FROM sync_runs WHERE items_changed > 0 OR items_removed > 0) AS sync, (SELECT count(*) FROM titles) AS titles')
      .get() as { sync: number; titles: number };
    return `${r.sync}:${r.titles}`;
  }

  /**
   * Before the page is answered: every title that has a unit has a row (an estimate until measured).
   * The catalogue is read again only when a sync changed it.
   */
  ensure(): void {
    const v = this.catalogue();
    if (v === this.planned) return;
    applyPlan(this.o.db, planUnits(this.o.db, this.o.nasHost));
    this.planned = v;
  }

  /** Starts a run; null if one is going. done never rejects. */
  start(source: RunSource): { runId: number; done: Promise<RunOutcome> } | null {
    if (this.current) return null;
    const startedAt = Math.floor(this.now() / 1000);
    const runId = Number(this.o.db.prepare("INSERT INTO size_runs (source, status, started_at) VALUES (?, 'running', ?)").run(source, startedAt).lastInsertRowid);
    this.current = { runId, startedAt, total: 0, done: 0 };
    const done = this.run(runId)
      .catch((e: unknown): RunOutcome => ({ runId, status: 'failed', total: this.current?.total ?? 0, done: this.current?.done ?? 0, bytes: 0, message: errorText(e) }))
      .then((r) => {
        this.current = null;
        try {
          this.o.db
            .prepare('UPDATE size_runs SET status = ?, finished_at = ?, titles_total = ?, titles_done = ?, bytes = ?, message = ? WHERE id = ?')
            .run(r.status, Math.floor(this.now() / 1000), r.total, r.done, r.bytes, r.message, runId);
        } catch (e) {
          this.o.log?.warn(`sizes: the result of run ${runId} could not be written: ${errorText(e)}`);
        }
        const line = `sizes: run ${runId} (${source}) ${r.status}: ${r.done} of ${r.total} titles measured${r.message ? `; ${r.message}` : ''}`;
        if (r.status === 'ok') this.o.log?.info(line);
        else this.o.log?.warn(line);
        return r;
      });
    return { runId, done };
  }

  private async run(runId: number): Promise<RunOutcome> {
    const { db } = this.o;
    const units = new Map(planUnits(db, this.o.nasHost).map((u) => [u.titleId, u]));
    applyPlan(db, [...units.values()]);
    // never measured first (no time of measure sorts before every time), the largest estimates first; then the oldest measure
    const order = (db.prepare('SELECT title_id FROM title_sizes ORDER BY measured_at, bytes DESC, title_id').all() as { title_id: number }[]).map((r) => Number(r.title_id));
    const cur = this.current as NonNullable<SizeMeter['current']>;
    cur.total = order.length;
    db.prepare('UPDATE size_runs SET titles_total = ? WHERE id = ?').run(order.length, runId);

    const list = this.o.list ?? listDir();
    const size = this.o.size ?? sizeOfFile();
    const sep = this.o.sep ?? '\\';
    const deadline = this.now() + this.limits.totalMs;
    const write = db.prepare('UPDATE title_sizes SET bytes = ?, files = ?, state = ?, measured_at = ? WHERE title_id = ? AND unit = ? AND path = ?');
    const progress = db.prepare('UPDATE size_runs SET titles_done = ?, bytes = ? WHERE id = ?');
    let bytes = 0;
    let unanswered = 0;
    let firstError: string | null = null;
    let cut = false;
    for (const id of order) {
      if (this.now() >= deadline) {
        cut = true;
        break;
      }
      const u = units.get(id) as Unit;
      let m: Measured;
      try {
        m = u.unit === 'folder' ? await measureFolder(u.path, { list, size, sep, limits: this.limits }) : await measureFiles(u.files, { size, limits: this.limits });
      } catch (e) {
        if (!(e instanceof Unreachable)) throw e;
        unanswered += 1;
        firstError ??= `${u.path} (${e.message})`;
        // not one unit answered: the NAS is down, and nothing is known
        if (cur.done === 0 && unanswered >= this.limits.giveUpAfter) {
          return { runId, status: 'failed', total: order.length, done: 0, bytes: 0, message: `the NAS did not answer: ${firstError}` };
        }
        continue;
      }
      // (a title the sync removed meanwhile has no row left: nothing is written)
      write.run(m.bytes, m.files, m.state, Math.floor(this.now() / 1000), id, u.unit, u.path);
      bytes += m.bytes;
      cur.done += 1;
      if (cur.done % 20 === 0) progress.run(cur.done, bytes, runId);
    }
    const notes: string[] = [];
    if (cut) notes.push(`stopped at its time limit; ${order.length - cur.done - unanswered} title(s) left for the next run`);
    if (unanswered) notes.push(`${unanswered} title(s) got no answer from the NAS, first: ${firstError}`);
    return { runId, status: notes.length ? 'partial' : 'ok', total: order.length, done: cur.done, bytes, message: notes.join('; ') || null };
  }
}
