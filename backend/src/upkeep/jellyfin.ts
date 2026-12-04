// Decision ظ (owner, 2026-12-04) — Jellyfin's own data in the daily upkeep.
//
// Losing Jellyfin's database means making the 29 libraries again and reading 255,000 files over the
// network (the last full scan took 3 h 35 min with the libraries not complete yet). So:
//   1. every day, inside the day's backup folder (F:\Sa7Backup\<date>_<time>\jellyfin\):
//        data\*.db      each as a whole copy taken while Jellyfin runs (VACUUM INTO on a read-only
//                       connection, then PRAGMA quick_check on the copy); never the -wal / -shm files
//        data\<rest>    the small files beside the databases (a file above BIG_FILE_BYTES is left out and named)
//        config\, root\, plugins\   as they are (the settings and the libraries' definitions)
//      It lives and dies with the day's folder: kept the same 30 days, in the same manifest.
//      A failure here does not throw the portal's own backup away: the jellyfin\ folder is removed,
//      the line says FAIL, and the day does not count as a good backup for the alert of /admin.
//   2. once a week, a MIRROR of metadata\ (76 GB, 382,000 files: pictures, rebuilt by a full scan)
//      in F:\Sa7Backup\jellyfin-metadata\: one copy that is brought up to date, not thirty.
//      Only files that are new or changed are copied; files Jellyfin no longer has are removed from
//      the mirror. It stops by itself after its time budget and goes on at the next run.
// Never copied: cache\ and log\. Nothing is ever written or deleted in Jellyfin's own folders.

import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Line } from './daily.js';

export const JELLYFIN_FOLDERS = ['config', 'root', 'plugins'] as const;
/** A file beside the databases bigger than this is not a setting: left out, and said. */
export const BIG_FILE_BYTES = 64 * 1024 * 1024;
export const MIRROR_NAME = 'jellyfin-metadata';
export const MIRROR_MARK = '.mirrored-at';
/** "Once a week": a mirror finished less than this ago is not done again (the daily run is at the same hour, so a little under 7 days). */
export const MIRROR_EVERY_MS = 6.5 * 24 * 3600_000;
/** The scheduled task is stopped after its time limit: the mirror stops itself well before. */
export const MIRROR_BUDGET_MS = 90 * 60_000;
/** Two files are the same when their sizes are and their times are this close (a copy keeps the time to the second on some drives). */
const SAME_TIME_MS = 2000;

const mb = (n: number): string => `${(n / 1024 / 1024).toFixed(1)} MB`;
const isDatabase = (name: string): boolean => /\.db$/i.test(name);
const isDatabaseJournal = (name: string): boolean => /\.db-(wal|shm|journal)$/i.test(name);

/** Bytes the daily copy of Jellyfin needs, for the free-space check: the databases and their journals. */
export function jellyfinNeed(jellyfinDir: string): number {
  const data = path.join(jellyfinDir, 'data');
  if (!existsSync(data)) return 0;
  let n = 0;
  for (const e of readdirSync(data, { withFileTypes: true })) {
    if (e.isFile() && (isDatabase(e.name) || isDatabaseJournal(e.name))) n += statSync(path.join(data, e.name)).size;
  }
  return n;
}

/** A whole copy of a database that another program is using; 'ok' from quick_check, or what it said. */
export function copyLiveDatabase(from: string, to: string, check: (file: string) => string): string {
  const db = new DatabaseSync(from, { readOnly: true });
  try {
    db.prepare('VACUUM INTO ?').run(to);
  } finally {
    db.close();
  }
  return check(to);
}

/**
 * Step 1: Jellyfin's databases and settings into `target` (the day's folder, still ".partial").
 * Returns true when the copy is whole. On any failure target\jellyfin is removed and a FAIL line added.
 */
export function backupJellyfin(jellyfinDir: string, target: string, check: (file: string) => string, lines: Line[]): boolean {
  const out = path.join(target, 'jellyfin');
  try {
    const data = path.join(jellyfinDir, 'data');
    if (!existsSync(data)) throw new Error(`${data} is not there (is this Jellyfin's data folder? --jellyfin-dir, or JELLYFIN_DATA_DIR in .env)`);
    mkdirSync(path.join(out, 'data'), { recursive: true });
    const databases: string[] = [];
    const leftOut: string[] = [];
    let small = 0;
    for (const e of readdirSync(data, { withFileTypes: true })) {
      const from = path.join(data, e.name);
      const to = path.join(out, 'data', e.name);
      if (e.isDirectory()) {
        cpSync(from, to, { recursive: true });
      } else if (!e.isFile() || isDatabaseJournal(e.name)) {
        continue;
      } else if (isDatabase(e.name)) {
        const said = copyLiveDatabase(from, to, check);
        if (said !== 'ok') throw new Error(`the copy of ${e.name} failed its check: ${said}`);
        databases.push(`${e.name} ${mb(statSync(to).size)}`);
      } else if (statSync(from).size > BIG_FILE_BYTES) {
        leftOut.push(e.name);
      } else {
        copyFileSync(from, to);
        small += 1;
      }
    }
    if (!databases.length) throw new Error(`no database (*.db) in ${data}`);
    const folders: string[] = [];
    for (const name of JELLYFIN_FOLDERS) {
      const from = path.join(jellyfinDir, name);
      if (!existsSync(from)) continue;
      cpSync(from, path.join(out, name), { recursive: true });
      folders.push(name);
    }
    lines.push({
      status: 'PASS',
      name: 'jellyfin backup',
      detail: `${databases.join(', ')} (check ok), ${small} other file(s) of data, ${folders.join(' + ') || 'no settings folder'}${leftOut.length ? `; left out as too big: ${leftOut.join(', ')}` : ''}`,
    });
    return true;
  } catch (e) {
    rmSync(out, { recursive: true, force: true });
    lines.push({ status: 'FAIL', name: 'jellyfin backup', detail: e instanceof Error ? e.message : String(e) });
    return false;
  }
}

export interface MirrorOptions {
  /** Jellyfin's data folder (C:\ProgramData\Jellyfin\Server). */
  jellyfinDir: string;
  /** F:\Sa7Backup. */
  backupDir: string;
  nowMs: number;
  /** The clock while it works, for the time budget; injected by the tests. */
  clock?: () => number;
  budgetMs?: number;
  /** Do it even when the last one is recent (--force). */
  force?: boolean;
  driveReady?: (drive: string) => boolean;
}

interface Counts {
  copied: number;
  copiedBytes: number;
  same: number;
  removed: number;
}

/** Brings `to` up to date with `from`. Returns false when the time ran out (what is done stays done). */
function mirrorFolder(from: string, to: string, c: Counts, timeLeft: () => boolean): boolean {
  mkdirSync(to, { recursive: true });
  const there = new Set<string>();
  for (const e of readdirSync(from, { withFileTypes: true })) {
    if (!timeLeft()) return false;
    const [src, dst] = [path.join(from, e.name), path.join(to, e.name)];
    if (e.isDirectory()) {
      there.add(e.name.toLowerCase());
      if (existsSync(dst) && !statSync(dst).isDirectory()) rmSync(dst, { force: true });
      if (!mirrorFolder(src, dst, c, timeLeft)) return false;
    } else if (e.isFile()) {
      there.add(e.name.toLowerCase());
      const s = statSync(src);
      const d = existsSync(dst) ? statSync(dst) : null;
      if (d?.isDirectory()) rmSync(dst, { recursive: true, force: true });
      if (d?.isFile() && d.size === s.size && Math.abs(d.mtimeMs - s.mtimeMs) <= SAME_TIME_MS) {
        c.same += 1;
        continue;
      }
      copyFileSync(src, dst);
      utimesSync(dst, s.atime, s.mtime);
      c.copied += 1;
      c.copiedBytes += s.size;
    }
  }
  // what Jellyfin no longer has leaves the mirror (only ever inside the mirror's own folder)
  for (const e of readdirSync(to, { withFileTypes: true })) {
    if (there.has(e.name.toLowerCase())) continue;
    rmSync(path.join(to, e.name), { recursive: true, force: true });
    c.removed += 1;
  }
  return true;
}

/** Step 2, the weekly mirror of metadata\. Adds its lines; never throws. */
export function mirrorMetadata(o: MirrorOptions, lines: Line[]): void {
  const name = 'jellyfin metadata mirror';
  const from = path.join(o.jellyfinDir, 'metadata');
  const to = path.join(o.backupDir, MIRROR_NAME);
  const mark = path.join(o.backupDir, `${MIRROR_NAME}${MIRROR_MARK}`);
  try {
    if (!existsSync(from)) {
      lines.push({ status: 'FAIL', name, detail: `${from} is not there` });
      return;
    }
    const drive = path.parse(path.resolve(o.backupDir)).root;
    if (!(o.driveReady ?? existsSync)(drive)) {
      lines.push({ status: 'FAIL', name, detail: `the drive ${drive} is not there` });
      return;
    }
    let last = NaN;
    try {
      last = Date.parse(readFileSync(mark, 'utf8').trim());
    } catch {
      // never finished once
    }
    // (never finished once: `last` is not a number, and no comparison with it holds)
    if (!o.force && o.nowMs - last < MIRROR_EVERY_MS) {
      lines.push({ status: 'INFO', name, detail: `up to date since ${new Date(last).toISOString()}: done once a week` });
      return;
    }
    const clock = o.clock ?? Date.now;
    const until = clock() + (o.budgetMs ?? MIRROR_BUDGET_MS);
    const c: Counts = { copied: 0, copiedBytes: 0, same: 0, removed: 0 };
    const whole = mirrorFolder(from, to, c, () => clock() < until);
    const did = `${c.copied} file(s) copied (${mb(c.copiedBytes)}), ${c.same} already the same, ${c.removed} removed from the mirror`;
    if (!whole) {
      // not a failure: the first mirror is 76 GB, and each run goes on from what the last one did
      lines.push({ status: 'WARN', name, detail: `not finished in its ${Math.round((o.budgetMs ?? MIRROR_BUDGET_MS) / 60_000)} minutes: ${did}. It goes on at the next run` });
      return;
    }
    writeFileSync(mark, `${new Date(o.nowMs).toISOString()}\n`);
    lines.push({ status: 'PASS', name, detail: `${to}: ${did}`, path: to });
  } catch (e) {
    lines.push({ status: 'FAIL', name, detail: e instanceof Error ? e.message : String(e) });
  }
}
