// Decision ق-02 — folders on the NAS that hold media and belong to no Jellyfin library
// (data-model.md "007_nas_watch"; contract 6.8).
//
// The owner adds a year folder ("2027") or a new section on the NAS; nothing tells him it is not in
// any library until a subscriber asks where the new series are. This look finds it:
//   1. Jellyfin is asked for the folders of its libraries (GET /Library/VirtualFolders, admin key).
//   2. In every share of nas.watch_shares the folder NAMES are read, going down only through the
//      folders that lead to a library folder. A library folder is never opened (what is inside is
//      Jellyfin's own scan); a folder that leads to one is listed and gone into; any other folder
//      is "the highest folder no library holds": its media files are counted, up to a ceiling.
//   3. What was found is written to nas_folders. What a share holds at its first complete look is
//      "known" (no alert, the owner's decision 3); what shows up later is "new" (an alert in
//      /admin). A folder named in nas.watch_ignore is "ignored" and not even counted.
// No file is opened, nothing is written to the NAS or to Jellyfin. The same rules as the full audit
// (deploy/verify/lib/audit-core.mjs: unlinked(), the keys, the kinds of files), which walks every
// file and takes a quarter of an hour; this one reads a few hundred folder listings.
//
// A look that could not read everything changes only what it read: a folder is "gone" (linked,
// moved or deleted) only when its parent was listed without it.

import { readdir } from 'node:fs/promises';
import type { Db } from '../db/db.js';
import { SHARE_NAME } from '../stream/accel.js';
import { readSetting } from '../settings/read.js';

// ------------------------------------------------------------------ what a file is
// Jellyfin's own lists, as in deploy/verify/lib/audit-core.mjs (tests/unit/nas-watch.test.ts
// compares the two): a folder counts only for the files Jellyfin would read.
const VIDEO_EXT = new Set(
  ('001 3g2 3gp amv asf asx avi bin bivx divx dv dvr-ms f4v fli flv ifo img iso m2t m2ts m2v m4v mkv mk3d mov mp4 mpe mpeg mpg mts mxf ' +
    'nrg nsv nuv ogm ogv pva qt rec rm rmvb strm svq3 tp ts ty viv vob vp3 webm wmv wtv xvid').split(' '),
);
const AUDIO_EXT = new Set(
  ('669 3gp aa aac aax ac3 act adp adplug adx afc amf aif aifc aiff alac amr ape ast au awb cda cue dmf dsf dsm dsp dts dvf eac3 ec3 far flac ' +
    'gdm gsm gym hps imf it m15 m4a m4b mac med mka mmf mod mogg mp2 mp3 mpa mpc mpp mp+ msv nmf nsf nsv oga ogg okt opus pls ra rf64 rm s3m sfx shn sid stm strm ult uni vox wav wma wv xm xsp ymf').split(' '),
);
// Disc pieces and stubs are in Jellyfin's video list but are not films a phone can play.
const NOT_REALLY_MEDIA = new Set(['001', 'bin', 'ifo', 'img', 'iso', 'nrg', 'cue', 'cda', 'pls', 'it', 'mac', 'med', 'mod', 'sid', 'uni', 'au', 'act', 'aa', 'sfx', 'dsp', 'stm']);

/** A film, an episode or a sound file Jellyfin would read, by the name alone. */
export function isMediaFile(name: string): boolean {
  const i = name.lastIndexOf('.');
  const e = i > 0 ? name.slice(i + 1).toLowerCase() : '';
  // an unfinished download (.part) or a kind Jellyfin does not read (.dat) is in neither list
  if (NOT_REALLY_MEDIA.has(e)) return false;
  return VIDEO_EXT.has(e) || AUDIO_EXT.has(e);
}

export type MediaKind = 'video' | 'audio' | 'both';
/** What kind of library reads this file (decision ق-05 counts a folder for one library): null for none. */
export function mediaKind(name: string): MediaKind | null {
  if (!isMediaFile(name)) return null;
  const e = name.slice(name.lastIndexOf('.') + 1).toLowerCase();
  return VIDEO_EXT.has(e) ? (AUDIO_EXT.has(e) ? 'both' : 'video') : 'audio';
}

/** Folders never part of a library (the NAS's and Windows' own); the look does not enter them. */
export const SKIP_DIR = /^(\.|@|\$|#recycle|lost\+found$|System Volume Information$|Network Recycle Bin)/i;

// ------------------------------------------------------------------ names and keys
// tatweel and the invisible direction marks, built from their numbers: no such character is ever
// written in a source file (the push check refuses them)
const MARKS = new RegExp([0x0640, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff].map((c) => String.fromCharCode(c)).join('|'), 'g');
/** A folder name as people read it: tatweel, direction marks, case and extra spaces do not count. */
export const readName = (s: string): string => s.normalize('NFC').replace(MARKS, '').replace(/\s+/g, ' ').trim().toLowerCase();

const slashes = (p: string): string => p.replace(/[\\/]+/g, '/').replace(/\/+$/, '');

/**
 * One key for a folder however it is spelled: "\\host\share\a\b", "//host/share/a/b" and
 * "<nasRoot>/share/a/b" all become "share/a/b" (lower case, NFC, no host: one NAS, written by name
 * or by address). null for a path that is not on the NAS (a local folder of a Jellyfin library).
 */
export function nasKey(p: string, nasRoot: string): string | null {
  const raw = p.normalize('NFC');
  const low = slashes(raw).toLowerCase();
  const root = slashes(nasRoot.normalize('NFC')).toLowerCase();
  if (root && low.startsWith(`${root}/`)) return low.slice(root.length + 1) || null;
  if (/^[\\/]{2}[^\\/]/.test(raw)) {
    const m = /^\/[^/]+\/(.+)$/.exec(low);
    return m ? (m[1] as string) : null;
  }
  return null;
}
const parentOf = (key: string): string | null => (key.includes('/') ? key.slice(0, key.lastIndexOf('/')) : null);

// ------------------------------------------------------------------ the look itself
export interface DirEntry {
  name: string;
  dir: boolean;
}
/** The names inside a folder; rejects when it cannot be read. */
export type ListDir = (path: string) => Promise<DirEntry[]>;

export interface Library {
  name: string;
  locations: string[];
}

export interface Limits {
  /** Folders read while counting the media of one found folder; past it the count is "more than". */
  countDirs: number;
  /** Folders read in one look, everything counted. */
  totalDirs: number;
  /** The whole look. */
  totalMs: number;
}
export const LIMITS: Limits = Object.freeze({ countDirs: 300, totalDirs: 6000, totalMs: 10 * 60_000 });
/** A folder that does not answer this long is unread (a share that hangs must not hold the look). */
export const LIST_TIMEOUT_MS = 15_000;

export interface Found {
  key: string;
  /** As it is on the NAS, for the owner to open. */
  path: string;
  name: string;
  share: string;
  /** null: not counted (a known or ignored folder is only seen to be there). */
  mediaFiles: number | null;
  countedAll: boolean;
  /** Libraries holding folders beside it, by name. */
  siblingLibrary: string | null;
}

export interface LookResult {
  found: Found[];
  /** Keys of the folders whose listing was read: only below these can a folder be said gone. */
  listed: Set<string>;
  /** Shares read whole: every folder that leads to a library was listed. */
  sharesComplete: string[];
  unreadable: { path: string; error: string }[];
  foldersRead: number;
  /** The look stopped at its ceiling (folders or time). */
  cut: boolean;
  /** Folders that are there but could not be counted (the ceiling, or no answer): nothing is concluded about them. */
  unsure: Set<string>;
}

export interface LookOptions {
  /** "\\192.168.50.233" on the server; a folder in the tests. */
  nasRoot: string;
  /** What joins a folder and its child in a path: "\\" on the server. */
  sep: string;
  shares: readonly string[];
  libraries: readonly Library[];
  list: ListDir;
  /** A folder that is only seen to be there, not counted: ignored by its name, or already known. */
  skipCount?: (key: string, name: string) => boolean;
  limits?: Partial<Limits>;
  now?: () => number;
}

/** "ENOENT", "ETIMEDOUT"... for a folder that could not be read; the message for anything else. */
const errorText = (e: unknown): string => {
  const x = e as { code?: unknown; message?: unknown };
  const code = typeof x?.code === 'string' && /^E[A-Z0-9]+$/.test(x.code) ? x.code : null;
  return String(code ?? x?.message ?? e).slice(0, 160);
};

export async function lookForUnlinked(o: LookOptions): Promise<LookResult> {
  const limits = { ...LIMITS, ...o.limits };
  const now = o.now ?? Date.now;
  const deadline = now() + limits.totalMs;

  // every library folder, and every folder above one
  const locs = new Map<string, Set<string>>();
  const leads = new Set<string>();
  for (const lib of o.libraries) {
    for (const loc of lib.locations) {
      const k = nasKey(loc, o.nasRoot);
      if (!k) continue;
      let names = locs.get(k);
      if (!names) locs.set(k, (names = new Set()));
      names.add(lib.name);
      for (let p = parentOf(k); p !== null; p = parentOf(p)) leads.add(p);
    }
  }
  const siblingsOf = new Map<string, Set<string>>();
  for (const [k, names] of locs) {
    const p = parentOf(k);
    if (p === null) continue;
    let s = siblingsOf.get(p);
    if (!s) siblingsOf.set(p, (s = new Set()));
    for (const n of names) s.add(n);
  }

  const out: LookResult = { found: [], listed: new Set(), sharesComplete: [], unreadable: [], foldersRead: 0, cut: false, unsure: new Set() };
  const spent = (): boolean => out.foldersRead >= limits.totalDirs || now() > deadline;
  const read = async (path: string): Promise<DirEntry[] | null> => {
    out.foldersRead++;
    try {
      return await o.list(path);
    } catch (e) {
      out.unreadable.push({ path, error: errorText(e) });
      return null;
    }
  };

  /**
   * Media files at and below a folder, reading at most limits.countDirs folders. Depth first: the
   * files of a year folder are three folders down, and a count that read the first 300 folders of
   * one level would find none. all: nothing was left unread (no ceiling, every folder answered).
   */
  const count = async (path: string): Promise<{ files: number; all: boolean }> => {
    let files = 0;
    let dirs = 0;
    let all = true;
    const stack = [path];
    while (stack.length) {
      if (dirs >= limits.countDirs || spent()) {
        if (spent()) out.cut = true;
        return { files, all: false };
      }
      const dir = stack.pop() as string;
      dirs++;
      const entries = await read(dir);
      if (!entries) {
        all = false; // the folder, or one inside it, does not answer: its files are not in the count
        continue;
      }
      for (const e of entries) {
        if (e.dir) {
          if (!SKIP_DIR.test(e.name)) stack.push(`${dir}${o.sep}${e.name}`);
        } else if (isMediaFile(e.name)) files++;
      }
    }
    return { files, all };
  };

  const candidate = async (key: string, path: string, name: string, share: string): Promise<void> => {
    const parent = parentOf(key);
    const sib = parent === null ? null : [...(siblingsOf.get(parent) ?? [])].sort().join('، ') || null;
    if (o.skipCount?.(key, name)) {
      out.found.push({ key, path, name, share, mediaFiles: null, countedAll: true, siblingLibrary: sib });
      return;
    }
    const c = await count(path);
    // not read to its end, and no media met: it may hold media or not
    if (!c.all && c.files === 0) out.unsure.add(key);
    else if (c.files > 0) out.found.push({ key, path, name, share, mediaFiles: c.files, countedAll: c.all, siblingLibrary: sib });
    // read whole, and no media yet: not an alert; looked at again at the next look
  };

  for (const shareName of o.shares) {
    const share = shareName.normalize('NFC').toLowerCase();
    const root = `${o.nasRoot}${o.sep}${shareName}`;
    if (locs.has(share)) {
      // the whole share is a library folder
      out.sharesComplete.push(share);
      continue;
    }
    let complete = true;
    if (!leads.has(share)) {
      // no library anywhere in it: the share itself is the highest folder no library holds.
      // It has no parent to be listed in, so it is seen to be there by listing it.
      if (!(await read(root))) continue;
      await candidate(share, root, shareName, share);
      // found, or read to its end without media: the share is known
      if (!out.unsure.has(share)) {
        out.listed.add(`share:${share}`);
        out.sharesComplete.push(share);
      }
      continue;
    }
    const stack: { key: string; path: string }[] = [{ key: share, path: root }];
    while (stack.length) {
      if (spent()) {
        out.cut = true;
        complete = false;
        break;
      }
      const d = stack.pop() as { key: string; path: string };
      const entries = await read(d.path);
      if (!entries) {
        complete = false;
        continue;
      }
      out.listed.add(d.key);
      for (const e of entries) {
        if (!e.dir || SKIP_DIR.test(e.name)) continue;
        const key = `${d.key}/${e.name.normalize('NFC').toLowerCase()}`;
        const path = `${d.path}${o.sep}${e.name}`;
        if (locs.has(key)) continue;
        if (leads.has(key)) stack.push({ key, path });
        else await candidate(key, path, e.name, share);
      }
    }
    if (out.cut) complete = false;
    if (complete) {
      out.listed.add(`share:${share}`);
      out.sharesComplete.push(share);
    }
  }
  return out;
}

/** The real listing: names only, with a time limit (a share that hangs is unread, not a stuck look). */
export function listDir(
  timeoutMs: number = LIST_TIMEOUT_MS,
  read: (path: string) => Promise<{ name: string; isDirectory(): boolean }[]> = (path) => readdir(path, { withFileTypes: true }),
): ListDir {
  return async (path) => {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('no answer'), { code: 'ETIMEDOUT' })), timeoutMs);
    });
    try {
      const entries = await Promise.race([read(path), late]);
      return entries.map((e) => ({ name: e.name, dir: e.isDirectory() }));
    } finally {
      clearTimeout(timer);
    }
  };
}

// ------------------------------------------------------------------ settings
export const DEFAULT_SHARES: readonly string[] = Object.freeze(['sa7-02', 'sa7-03', 'sa7-04', 'sa7-05', 'sa7-06', 'sa7-07', 'sa7-08']);
/** The owner's list of folders left out of every library (libraries-plan.md "خارج الخطة", decision ق-02 (4)). */
export const DEFAULT_IGNORE: readonly string[] = Object.freeze(['NVR', 'استراحة صح', 'Ply', 'قسم اللعاب الكمبيوتر', 'قسم الجوال', 'قسم التصاميم والجرافيكس', 'برامج الكمبيوتر', 'homes', 'all', 'Public']);
export const SHARES_MAX = 20;
export const IGNORE_MAX = 100;
export const IGNORE_NAME_MAX = 120;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/;

/** nas.watch_shares as the registry stores it: 1-20 share names, each once (whatever its case). null: refused. */
export function cleanShares(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== 'string') return null;
    const s = x.trim();
    if (!SHARE_NAME.test(s) || s.length > 80) return null;
    if (!out.some((y) => y.toLowerCase() === s.toLowerCase())) out.push(s);
  }
  return out.length >= 1 && out.length <= SHARES_MAX ? out : null;
}

/** nas.watch_ignore as the registry stores it: 0-100 folder names of 1-120 characters, each once as read. null: refused. */
export function cleanIgnore(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== 'string') return null;
    const s = x.normalize('NFC').replace(/\s+/g, ' ').trim();
    const n = [...s].length;
    if (n < 1 || n > IGNORE_NAME_MAX || CONTROL.test(s) || /[\\/]/.test(s)) return null;
    if (!out.some((y) => readName(y) === readName(s))) out.push(s);
  }
  return out.length <= IGNORE_MAX ? out : null;
}

export interface WatchSettings {
  enabled: boolean;
  shares: string[];
  ignore: string[];
}
/**
 * A stored list is read the way the registry would store it (trimmed, each entry once): whatever
 * the registry lets through runs, and anything it would refuse falls back to the default.
 */
export function readWatchSettings(db: Db): WatchSettings {
  const list = (key: string) => readSetting<unknown[] | null>(db, key, null, (v): v is unknown[] => Array.isArray(v));
  return {
    enabled: readSetting(db, 'nas.watch_enabled', true, (v): v is boolean => typeof v === 'boolean'),
    shares: cleanShares(list('nas.watch_shares')) ?? [...DEFAULT_SHARES],
    ignore: cleanIgnore(list('nas.watch_ignore')) ?? [...DEFAULT_IGNORE],
  };
}

// ------------------------------------------------------------------ what the look leaves in the database
export type FolderStatus = 'new' | 'known' | 'ignored';

interface Row {
  id: number;
  path_key: string;
  share: string;
  status: FolderStatus;
  gone_at: number | null;
}

export interface Applied {
  /** Folders that became an alert in this look. */
  foundNew: number;
  /** Folders no longer unlinked (linked, moved or deleted). */
  gone: number;
}

/**
 * Writes what a look found, in one transaction.
 *   - a folder not seen before: 'ignored' if its name is in the list, 'known' while its share has
 *     not been read whole once (this look included), else 'new'
 *   - a folder seen before: its count and neighbours, and it is there again if it had gone
 *   - a folder not found any more, whose parent was listed: gone
 *   - a share read whole for the first time gets its baseline
 */
export function applyLook(db: Db, r: LookResult, o: { shares: readonly string[]; ignore: readonly string[]; nowS: number }): Applied {
  const ignored = new Set(o.ignore.map(readName));
  const watched = new Set(o.shares.map((s) => s.normalize('NFC').toLowerCase()));
  const out: Applied = { foundNew: 0, gone: 0 };
  db.tx(() => {
    const baselined = new Set((db.prepare('SELECT share FROM nas_shares').all() as { share: string }[]).map((x) => x.share));
    const rows = db.prepare('SELECT id, path_key, share, status, gone_at FROM nas_folders').all() as unknown as Row[];
    const byKey = new Map(rows.map((x) => [x.path_key, x]));
    const seen = new Set<string>();
    const insert = db.prepare(
      `INSERT INTO nas_folders (path_key, path, name, share, status, origin, media_files, counted_all, sibling_library, first_seen_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const counted = db.prepare('UPDATE nas_folders SET path = ?, name = ?, media_files = ?, counted_all = ?, sibling_library = ?, last_seen_at = ?, gone_at = NULL WHERE id = ?');
    const present = db.prepare('UPDATE nas_folders SET path = ?, name = ?, sibling_library = ?, last_seen_at = ?, gone_at = NULL WHERE id = ?');
    for (const f of r.found) {
      seen.add(f.key);
      const row = byKey.get(f.key);
      if (row) {
        if (f.mediaFiles === null) present.run(f.path, f.name, f.siblingLibrary, o.nowS, Number(row.id));
        else counted.run(f.path, f.name, f.mediaFiles, f.countedAll ? 1 : 0, f.siblingLibrary, o.nowS, Number(row.id));
        continue;
      }
      const byRule = ignored.has(readName(f.name));
      const status: FolderStatus = byRule ? 'ignored' : baselined.has(f.share) ? 'new' : 'known';
      const origin = byRule ? 'rule' : status === 'new' ? 'scan' : 'baseline';
      insert.run(f.key, f.path, f.name, f.share, status, origin, f.mediaFiles ?? 0, f.countedAll ? 1 : 0, f.siblingLibrary, o.nowS, o.nowS);
      if (status === 'new') out.foundNew++;
    }
    const gone = db.prepare('UPDATE nas_folders SET gone_at = ? WHERE id = ?');
    for (const row of rows) {
      if (row.gone_at !== null || seen.has(row.path_key) || r.unsure.has(row.path_key)) continue;
      const parent = parentOf(row.path_key);
      // a share no longer watched is nobody's alert; a folder is gone when its parent was read without it
      const judged = !watched.has(row.share) || (parent === null ? r.listed.has(`share:${row.share}`) : r.listed.has(parent));
      if (!judged) continue;
      gone.run(o.nowS, Number(row.id));
      out.gone++;
    }
    const baseline = db.prepare('INSERT OR IGNORE INTO nas_shares (share, baseline_at) VALUES (?, ?)');
    for (const s of r.sharesComplete) baseline.run(s, o.nowS);
  });
  return out;
}

// ------------------------------------------------------------------ the watcher: one look at a time
export type ScanSource = 'nightly' | 'admin';
export type ScanStatus = 'ok' | 'partial' | 'failed';

export interface ScanOutcome {
  scanId: number;
  status: ScanStatus;
  foldersRead: number;
  foundNew: number;
  message: string | null;
}

export interface LibrarySource {
  readonly hasAdminKey: boolean;
  virtualFolders(): Promise<{ Name?: string | null; Locations?: string[] | null }[]>;
}

export interface WatcherOptions {
  db: Db;
  jf: LibrarySource;
  nasRoot: string;
  sep?: string;
  list?: ListDir;
  now?: () => number;
  limits?: Partial<Limits>;
  log?: { info: (s: string) => void; warn: (s: string) => void };
}

export class NasWatcher {
  private readonly o: WatcherOptions;
  private readonly now: () => number;
  private current: { scanId: number; startedAt: number } | null = null;

  constructor(o: WatcherOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  get running(): { scanId: number; startedAt: number } | null {
    return this.current;
  }

  /** Looks left "running" by a backend that stopped: marked interrupted at the next start. */
  recoverInterrupted(): number {
    const nowS = Math.floor(this.now() / 1000);
    return Number(this.o.db.prepare("UPDATE nas_scans SET status = 'interrupted', finished_at = ?, message = 'the backend stopped during the look' WHERE status = 'running'").run(nowS).changes);
  }

  /** Starts a look; null if one is running. done never rejects. */
  start(source: ScanSource): { scanId: number; done: Promise<ScanOutcome> } | null {
    if (this.current) return null;
    const startedAt = Math.floor(this.now() / 1000);
    const scanId = Number(this.o.db.prepare("INSERT INTO nas_scans (source, started_at, status) VALUES (?, ?, 'running')").run(source, startedAt).lastInsertRowid);
    this.current = { scanId, startedAt };
    const done = this.run(scanId).then(
      (r) => r,
      (e: unknown): ScanOutcome => ({ scanId, status: 'failed', foldersRead: 0, foundNew: 0, message: errorText(e) }),
    ).then((r) => {
      this.current = null;
      try {
        this.o.db
          .prepare('UPDATE nas_scans SET status = ?, finished_at = ?, folders_read = ?, found_new = ?, message = ? WHERE id = ?')
          .run(r.status, Math.floor(this.now() / 1000), r.foldersRead, r.foundNew, r.message, scanId);
      } catch (e) {
        this.o.log?.warn(`NAS folders: the result of look ${scanId} could not be written: ${errorText(e)}`);
      }
      const line = `NAS folders: look ${scanId} (${source}) ${r.status}: ${r.foldersRead} folders read, ${r.foundNew} new${r.message ? `; ${r.message}` : ''}`;
      if (r.status === 'ok') this.o.log?.info(line);
      else this.o.log?.warn(line);
      return r;
    });
    return { scanId, done };
  }

  private async run(scanId: number): Promise<ScanOutcome> {
    const { db, jf } = this.o;
    const fail = (message: string): ScanOutcome => ({ scanId, status: 'failed', foldersRead: 0, foundNew: 0, message });
    if (!jf.hasAdminKey) return fail('JELLYFIN_ADMIN_API_KEY is not set: the folders of the libraries cannot be read');
    let libraries: Library[];
    try {
      libraries = (await jf.virtualFolders()).map((v) => ({ name: v.Name ?? '', locations: (v.Locations ?? []).filter((l): l is string => typeof l === 'string') }));
    } catch (e) {
      return fail(`Jellyfin did not give its libraries: ${errorText(e)}`);
    }
    // Jellyfin with no library at all (a fresh or broken one): every folder would look unlinked
    if (!libraries.some((l) => l.locations.some((x) => nasKey(x, this.o.nasRoot) !== null))) return fail('Jellyfin has no library on the NAS: nothing to compare with');

    const s = readWatchSettings(db);
    const ignored = new Set(s.ignore.map(readName));
    // a folder already known or ignored is only seen to be there; one that waits ('new') is counted
    // again; a folder with no row is not counted when the owner's list names it
    const status = new Map((db.prepare('SELECT path_key, status FROM nas_folders').all() as { path_key: string; status: FolderStatus }[]).map((x) => [x.path_key, x.status]));
    const r = await lookForUnlinked({
      nasRoot: this.o.nasRoot,
      sep: this.o.sep ?? '\\',
      shares: s.shares,
      libraries,
      list: this.o.list ?? listDir(),
      skipCount: (key, name) => {
        const st = status.get(key);
        return st === undefined ? ignored.has(readName(name)) : st !== 'new';
      },
      now: this.now,
      ...(this.o.limits ? { limits: this.o.limits } : {}),
    });
    // not one share answered: the NAS is down, nothing is known
    if (r.listed.size === 0 && r.found.length === 0 && r.unreadable.length > 0) {
      return { scanId, status: 'failed', foldersRead: r.foldersRead, foundNew: 0, message: `the NAS did not answer: ${r.unreadable[0]?.path} (${r.unreadable[0]?.error})` };
    }
    const a = applyLook(db, r, { shares: s.shares, ignore: s.ignore, nowS: Math.floor(this.now() / 1000) });
    const partial = r.cut || r.unreadable.length > 0;
    const notes: string[] = [];
    if (r.cut) notes.push('stopped at its ceiling');
    if (r.unreadable.length) notes.push(`${r.unreadable.length} folder(s) not read, first: ${r.unreadable[0]?.path} (${r.unreadable[0]?.error})`);
    return { scanId, status: partial ? 'partial' : 'ok', foldersRead: r.foldersRead, foundNew: a.foundNew, message: notes.join('; ') || null };
  }
}

// ------------------------------------------------------------------ the nightly clean-up
export const SCANS_KEEP = 200;
export const GONE_KEEP_DAYS = 90;
export const OPS_KEEP = 200;

/** Looks beyond the last 200, folders gone for more than 90 days (decision ق-02.10), operations beyond the last 200 (ق-05.10). */
export function deleteOldNasRows(db: Db, nowS: number): number {
  const scans = Number(db.prepare("DELETE FROM nas_scans WHERE status <> 'running' AND id NOT IN (SELECT id FROM nas_scans ORDER BY id DESC LIMIT ?)").run(SCANS_KEEP).changes);
  const folders = Number(db.prepare('DELETE FROM nas_folders WHERE gone_at IS NOT NULL AND gone_at < ?').run(nowS - GONE_KEEP_DAYS * 86_400).changes);
  // decision ق-05.10: the operations asked from the panel
  const ops = Number(db.prepare("DELETE FROM nas_ops WHERE status <> 'running' AND id NOT IN (SELECT id FROM nas_ops ORDER BY id DESC LIMIT ?)").run(OPS_KEEP).changes);
  // decision ق-09: the runs that measured what the titles take (kept in step with nas/sizes.ts, RUNS_KEEP)
  const sizes = Number(db.prepare("DELETE FROM size_runs WHERE status <> 'running' AND id NOT IN (SELECT id FROM size_runs ORDER BY id DESC LIMIT 100)").run().changes);
  return scans + folders + ops + sizes;
}
