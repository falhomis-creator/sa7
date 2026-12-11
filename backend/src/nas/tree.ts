// T137.2 — Decision ق-14 (FR-1619; data-model.md "020_folders"; contract 6.13): the picture of the
// NAS's folders, for the content tree of /admin (T138).
//
// Every folder of the shares the look of ق-02 reads (nas.watch_shares), with what it holds there:
// the files Jellyfin reads (and how many of them are sound), the video and sound files it does not
// read or that are not finished, its folders, everything under it, and the libraries it lies in.
// Kept in nas_tree, so the tree opens at once and nothing asks the NAS while a page is open.
//
//   ق-14.9   the shares and the names left out are those of ق-02 (nas.watch_shares, nas.watch_ignore):
//            a folder named in the list is written, and not entered; the NAS's own folders are not.
//   ق-14.10  names only: a folder is listed, no file is opened or asked for its size. One listing at
//            a time (nas.tree_parallel, 1 to 4), 15 seconds for a folder to answer, and a ceiling for
//            a run (nas.tree_max_minutes). A run that reaches it stops; the next one starts with the
//            shares read whole the longest ago. A folder is gone only when its parent was listed
//            without it; one that cannot be read keeps what it had.
//   ق-14.11  at night after the sizes (server.ts), or by the button; not while another reader of the
//            NAS works (the look of ق-02, the sizes of ق-09).
//   ق-14.13  a gone folder is kept 30 days, the runs 200 (the nightly clean-up).
// One folder and what is under it can be read again by itself (T138's "إعادة قراءة هذا المجلد"):
// 2000 folders or a minute at most.
// Nothing is ever written to the NAS or to Jellyfin.

import type { Db } from '../db/db.js';
import { normalize } from '../db/normalize.js';
import { readSetting } from '../settings/read.js';
import { listDir, mediaKind, nasKey, readName, readWatchSettings, SKIP_DIR, type ListDir } from './watch.js';

// ---- what a file is (the same lists as deploy/verify/lib/audit-core.mjs; tests compare them) ----
/** Video or sound that Jellyfin does not read. */
export const UNSUPPORTED_EXT = new Set('dat m4r mid midi swf 264 h264 h265 hevc mpv m1v mp4v m4p 3ga caf ram f4a f4b ogx tod trp evo dav vcd mjpeg mjpg rmv wmx wax amv2 mpga'.split(' '));
/** A download that did not finish. */
export const INCOMPLETE_EXT = new Set('part crdownload !qb download filepart aria2 td tmp partial'.split(' '));
const extOf = (name: string): string => {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
};
/** 'media' (Jellyfin reads it; `audio` when it is sound only), 'other' (not read, or unfinished), or null (not media). */
export function fileClass(name: string): { kind: 'media'; audio: boolean } | { kind: 'other' } | null {
  const m = mediaKind(name);
  if (m) return { kind: 'media', audio: m === 'audio' };
  const e = extOf(name);
  return UNSUPPORTED_EXT.has(e) || INCOMPLETE_EXT.has(e) ? { kind: 'other' } : null;
}

// ---- settings ----
export const PARALLEL_MAX = 4;
export const MINUTES_MIN = 5;
export const MINUTES_MAX = 240;
export interface TreeSettings {
  enabled: boolean;
  parallel: number;
  maxMinutes: number;
}
export function readTreeSettings(db: Db): TreeSettings {
  const intIn = (min: number, max: number) => (v: unknown): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
  return {
    enabled: readSetting(db, 'nas.tree_enabled', true, (v): v is boolean => typeof v === 'boolean'),
    parallel: readSetting(db, 'nas.tree_parallel', 1, intIn(1, PARALLEL_MAX)),
    maxMinutes: readSetting(db, 'nas.tree_max_minutes', 60, intIn(MINUTES_MIN, MINUTES_MAX)),
  };
}

/** One folder and what is under it, read by itself. */
export const FOLDER_LIMITS = Object.freeze({ dirs: 2000, ms: 60_000 });
export const RUNS_KEEP = 200;
export const GONE_KEEP_DAYS = 30;

// ---- the run ----
export type TreeSource = 'nightly' | 'admin' | 'folder';
export type TreeStatus = 'ok' | 'partial' | 'failed';
export interface TreeOutcome {
  runId: number;
  status: TreeStatus;
  foldersRead: number;
  unreadable: number;
  sharesDone: string[];
  message: string | null;
}
export interface TreeLibrarySource {
  readonly hasAdminKey: boolean;
  virtualFolders(): Promise<{ Name?: string | null; Locations?: string[] | null }[]>;
}
export interface TreeOptions {
  db: Db;
  jf: TreeLibrarySource;
  /** "\\192.168.50.233" on the server; a folder in the tests. */
  nasRoot: string;
  sep?: string;
  list?: ListDir;
  now?: () => number;
  /** Why another reader of the NAS keeps this one from starting now, or null (ق-14.11). */
  busy?: () => string | null;
  log?: { info: (s: string) => void; warn: (s: string) => void };
}

interface Row {
  id: number;
  path_key: string;
  path: string;
  name: string;
  depth: number;
  status: string;
}
interface Work {
  id: number;
  key: string;
  path: string;
  depth: number;
  share: string;
}

const errorText = (e: unknown): string => (e instanceof Error ? ((e as NodeJS.ErrnoException).code ?? e.message) : String(e));

export class NasTreeReader {
  private readonly o: TreeOptions;
  private readonly now: () => number;
  private current: { runId: number; source: TreeSource; folderKey: string | null; startedAt: number; foldersRead: number } | null = null;

  constructor(o: TreeOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  get running(): { runId: number; source: TreeSource; folderKey: string | null; startedAt: number; foldersRead: number } | null {
    return this.current ? { ...this.current } : null;
  }

  /** Why a run cannot start now, or null. */
  whyNot(): string | null {
    if (this.current) return 'قراءة صورة الـ NAS جارية الآن، انتظر انتهاءها.';
    return this.o.busy?.() ?? null;
  }

  /** Runs left "running" by a backend that stopped: marked interrupted at the next start. */
  recoverInterrupted(): number {
    return Number(
      this.o.db.prepare("UPDATE nas_tree_runs SET status = 'interrupted', finished_at = ?, message = 'the backend stopped during the run' WHERE status = 'running'").run(Math.floor(this.now() / 1000)).changes,
    );
  }

  /** The whole picture (ق-14.10), or one folder and what is under it. null when it cannot start (whyNot). done never rejects. */
  start(source: TreeSource, folderKey: string | null = null): { runId: number; done: Promise<TreeOutcome> } | null {
    if ((source === 'folder') !== (folderKey !== null)) throw new Error('a folder run needs its folder, and only it');
    if (this.whyNot()) return null;
    const startedAt = Math.floor(this.now() / 1000);
    const runId = Number(this.o.db.prepare("INSERT INTO nas_tree_runs (source, folder_key, status, started_at) VALUES (?, ?, 'running', ?)").run(source, folderKey, startedAt).lastInsertRowid);
    this.current = { runId, source, folderKey, startedAt, foldersRead: 0 };
    const done = this.run(runId, folderKey)
      .then(
        (r) => r,
        (e: unknown): TreeOutcome => ({ runId, status: 'failed', foldersRead: this.current?.foldersRead ?? 0, unreadable: 0, sharesDone: [], message: errorText(e) }),
      )
      .then((r) => {
        this.current = null;
        try {
          this.o.db
            .prepare('UPDATE nas_tree_runs SET status = ?, finished_at = ?, folders_read = ?, unreadable = ?, shares_done = ?, message = ? WHERE id = ?')
            .run(r.status, Math.floor(this.now() / 1000), r.foldersRead, r.unreadable, JSON.stringify(r.sharesDone), r.message, runId);
        } catch (e) {
          this.o.log?.warn(`NAS picture: the result of run ${runId} could not be written: ${errorText(e)}`);
        }
        const line = `NAS picture: run ${runId} (${source}${folderKey ? ` ${folderKey}` : ''}) ${r.status}: ${r.foldersRead} folders read, ${r.unreadable} unreadable${r.message ? `; ${r.message}` : ''}`;
        if (r.status === 'ok') this.o.log?.info(line);
        else this.o.log?.warn(line);
        return r;
      });
    return { runId, done };
  }

  private async run(runId: number, folderKey: string | null): Promise<TreeOutcome> {
    const { db } = this.o;
    const sep = this.o.sep ?? '\\';
    const list = this.o.list ?? listDir();
    const settings = readTreeSettings(db);
    const watch = readWatchSettings(db);
    const ignored = new Set(watch.ignore.map(readName));
    const notes: string[] = [];

    // the libraries' folders, for "the libraries it lies in"; without them that column is left as it is
    let locations: { name: string; key: string }[] | null = null;
    if (this.o.jf.hasAdminKey) {
      try {
        locations = (await this.o.jf.virtualFolders()).flatMap((v) => (v.Locations ?? []).map((l) => ({ name: v.Name ?? '', key: nasKey(l, this.o.nasRoot) })).filter((x): x is { name: string; key: string } => x.key !== null));
      } catch (e) {
        notes.push(`Jellyfin did not give its libraries (${errorText(e)}): the libraries of the folders were left as they were`);
      }
    } else notes.push('no admin key for Jellyfin: the libraries of the folders were left as they were');

    const nowS = () => Math.floor(this.now() / 1000);
    const deadline = this.now() + (folderKey ? FOLDER_LIMITS.ms : settings.maxMinutes * 60_000);
    const maxDirs = folderKey ? FOLDER_LIMITS.dirs : Number.POSITIVE_INFINITY;
    let read = 0;
    let unreadable = 0;
    let cut = false;
    const sharesDone: string[] = [];

    const getRow = db.prepare('SELECT id, path_key, path, name, depth, status FROM nas_tree WHERE path_key = ?');
    const children = db.prepare('SELECT id, path_key, name, gone_at FROM nas_tree WHERE parent_id = ?');
    const insert = db.prepare(`INSERT INTO nas_tree (path_key, parent_id, share, name, path, depth, status, search_name, first_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const setListed = db.prepare("UPDATE nas_tree SET status = 'listed', media_here = ?, audio_here = ?, other_here = ?, dirs_here = ?, listed_at = ?, gone_at = NULL WHERE id = ?");
    const setUnread = db.prepare("UPDATE nas_tree SET status = 'unread' WHERE id = ?");
    const comeBack = db.prepare('UPDATE nas_tree SET gone_at = NULL, status = ? WHERE id = ?');
    const goneBelow = db.prepare('UPDATE nas_tree SET gone_at = ? WHERE gone_at IS NULL AND (path_key = ? OR substr(path_key, 1, ?) = ?)');

    /** Lists one folder and writes what it holds; returns the folders to go into. */
    const visit = async (w: Work): Promise<Work[]> => {
      let entries;
      try {
        entries = await list(w.path);
      } catch (e) {
        unreadable++;
        setUnread.run(w.id);
        if (unreadable <= 3) notes.push(`not read: ${w.path} (${errorText(e)})`);
        return [];
      }
      read++;
      if (this.current) this.current.foldersRead = read;
      let media = 0;
      let audio = 0;
      let other = 0;
      const dirs: { name: string; key: string }[] = [];
      for (const e of entries) {
        if (e.dir) {
          if (!SKIP_DIR.test(e.name)) dirs.push({ name: e.name, key: `${w.key}/${e.name.normalize('NFC').toLowerCase()}` });
          continue;
        }
        const c = fileClass(e.name);
        if (c?.kind === 'media') {
          media++;
          if (c.audio) audio++;
        } else if (c) other++;
      }
      const next: Work[] = [];
      const at = nowS();
      db.tx(() => {
        setListed.run(media, audio, other, dirs.length, at, w.id);
        const known = new Map((children.all(w.id) as { id: number; path_key: string; name: string; gone_at: number | null }[]).map((c) => [c.path_key, c]));
        for (const d of dirs) {
          const skip = ignored.has(readName(d.name));
          let id: number;
          const was = known.get(d.key);
          if (was) {
            id = was.id;
            known.delete(d.key);
            if (was.gone_at !== null || skip) comeBack.run(skip ? 'ignored' : 'pending', id);
          } else {
            id = Number(insert.run(d.key, w.id, w.share, d.name, `${w.path}${sep}${d.name}`, w.depth + 1, skip ? 'ignored' : 'pending', normalize(d.name), at).lastInsertRowid);
          }
          if (!skip) next.push({ id, key: d.key, path: `${w.path}${sep}${d.name}`, depth: w.depth + 1, share: w.share });
        }
        // listed without them: gone, with all that is under them
        for (const gone of known.values()) {
          if (gone.gone_at === null) goneBelow.run(at, gone.path_key, gone.path_key.length + 1, `${gone.path_key}/`);
        }
      });
      return next;
    };

    /** Goes through a folder and all under it, `parallel` listings at a time; false when it stopped at a ceiling. */
    const walk = async (start: Work): Promise<boolean> => {
      const stack: Work[] = [start];
      let active = 0;
      return new Promise<boolean>((resolve) => {
        const pump = (): void => {
          if (cut || this.now() >= deadline || read + unreadable >= maxDirs) {
            cut = true;
            if (active === 0) resolve(false);
            return;
          }
          while (active < settings.parallel && stack.length) {
            const w = stack.pop() as Work;
            active++;
            void visit(w).then(
              (next) => {
                // the last of a folder's sub-folders goes first, so they are read in their order
                for (let i = next.length - 1; i >= 0; i--) stack.push(next[i] as Work);
                active--;
                pump();
              },
              (e: unknown) => {
                notes.push(`a folder could not be written: ${w.path} (${errorText(e)})`);
                active--;
                pump();
              },
            );
          }
          if (active === 0 && !stack.length) resolve(true);
        };
        pump();
      });
    };

    if (folderKey) {
      const row = getRow.get(folderKey) as unknown as Row | undefined;
      if (!row || row.status === 'ignored') return { runId, status: 'failed', foldersRead: 0, unreadable: 0, sharesDone, message: `no such folder in the picture: ${folderKey}` };
      await walk({ id: row.id, key: row.path_key, path: row.path, depth: row.depth, share: row.path_key.split('/')[0] as string });
    } else {
      // the shares read whole the longest ago first; one never read whole before all
      const when = new Map((db.prepare('SELECT share, completed_at FROM nas_tree_shares').all() as { share: string; completed_at: number | null }[]).map((r) => [r.share, r.completed_at]));
      const shares = [...watch.shares].map((s) => s.toLowerCase()).sort((a, b) => (when.get(a) ?? -1) - (when.get(b) ?? -1));
      for (const share of shares) {
        if (cut) break;
        const path = `${this.o.nasRoot}${sep}${share}`;
        let row = getRow.get(share) as unknown as Row | undefined;
        if (!row) {
          db.prepare(`INSERT INTO nas_tree (path_key, parent_id, share, name, path, depth, status, search_name, first_seen_at) VALUES (?, NULL, ?, ?, ?, 0, 'pending', ?, ?)`).run(share, share, share, path, normalize(share), nowS());
          row = getRow.get(share) as unknown as Row;
        }
        const before = unreadable;
        const whole = await walk({ id: row.id, key: share, path, depth: 0, share });
        if (whole && unreadable === before) {
          db.prepare('INSERT INTO nas_tree_shares (share, completed_at) VALUES (?, ?) ON CONFLICT (share) DO UPDATE SET completed_at = excluded.completed_at').run(share, nowS());
          sharesDone.push(share);
        }
      }
      // not one folder answered: the NAS is down; nothing was concluded (no folder is said gone without its parent read)
      if (read === 0 && unreadable > 0) return { runId, status: 'failed', foldersRead: 0, unreadable, sharesDone, message: `the NAS did not answer: ${notes.find((n) => n.startsWith('not read')) ?? ''}` };
    }

    rollUp(db, locations);
    if (cut) notes.unshift(folderKey ? `stopped at its ceiling (${FOLDER_LIMITS.dirs} folders or a minute)` : `stopped at its ceiling (${settings.maxMinutes} minutes): the next run goes on`);
    const status: TreeStatus = cut || unreadable > 0 ? 'partial' : 'ok';
    return { runId, status, foldersRead: read, unreadable, sharesDone, message: notes.join('; ').slice(0, 1000) || null };
  }
}

/**
 * The totals of every folder that is there (it and all under it), and the libraries each lies in
 * when they are known. Only the rows that change are written.
 */
export function rollUp(db: Db, locations: { name: string; key: string }[] | null): void {
  const rows = db.prepare('SELECT id, parent_id, path_key, depth, media_here, media_total, libraries, is_location FROM nas_tree WHERE gone_at IS NULL ORDER BY depth DESC').all() as {
    id: number; parent_id: number | null; path_key: string; depth: number; media_here: number; media_total: number; libraries: string | null; is_location: number;
  }[];
  const total = new Map<number, number>();
  for (const r of rows) total.set(r.id, (total.get(r.id) ?? 0) + r.media_here);
  for (const r of rows) if (r.parent_id !== null) total.set(r.parent_id, (total.get(r.parent_id) ?? 0) + (total.get(r.id) ?? 0));
  const setTotal = db.prepare('UPDATE nas_tree SET media_total = ? WHERE id = ?');
  const setLibs = db.prepare('UPDATE nas_tree SET libraries = ?, is_location = ? WHERE id = ?');
  db.tx(() => {
    for (const r of rows) {
      const t = total.get(r.id) ?? 0;
      if (t !== r.media_total) setTotal.run(t, r.id);
      if (!locations) continue;
      const names = [...new Set(locations.filter((l) => r.path_key === l.key || r.path_key.startsWith(`${l.key}/`)).map((l) => l.name))].sort();
      const libs = names.length ? JSON.stringify(names) : null;
      const at = locations.some((l) => l.key === r.path_key) ? 1 : 0;
      if (libs !== r.libraries || at !== r.is_location) setLibs.run(libs, at, r.id);
    }
  });
}

/** The nightly clean-up (ق-14.13): gone folders after 30 days, and the runs past the last 200. */
export function deleteOldTreeRows(db: Db, nowS: number): number {
  const runs = Number(db.prepare("DELETE FROM nas_tree_runs WHERE status <> 'running' AND id NOT IN (SELECT id FROM nas_tree_runs ORDER BY id DESC LIMIT ?)").run(RUNS_KEEP).changes);
  const gone = Number(db.prepare('DELETE FROM nas_tree WHERE gone_at IS NOT NULL AND gone_at < ?').run(nowS - GONE_KEEP_DAYS * 86_400).changes);
  return runs + gone;
}
