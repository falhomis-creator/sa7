// T114 — The daily upkeep of the server: a backup of the database and the settings, and the turn of
// nginx's logs (data-model.md "النسخ الاحتياطي وتدوير السجلات", decisions ل1–ل8).
// "Upkeep", not "maintenance": in this project maintenance is the owner's maintenance mode (T072).
//
// Run once a day by the scheduled task Sa7Maintenance (deploy/maintenance.ps1 -> cli/upkeep.ts):
//   1. backup: F:\Sa7Backup\<Yemen date>_<hhmm>\ holding
//        sa7.db              VACUUM INTO while the backend runs (a consistent copy), then quick_check
//        .env, live-encoders.json, data\maintenance.html, data\libraries-added.json (what the panel added
//        to the libraries plan, decision ق-05.13), data\logos\   (those that exist)
//        manifest.json       when, schema version, each file with its size and sha256
//      written into "<name>.partial" and renamed at the end: a folder without ".partial" is whole.
//      Refused (FAIL, nothing written) when the drive is missing or has less free space than twice
//      the database.
//   2. old backups: folders of that exact name older than keepDays Yemen days are deleted, only
//      after today's backup succeeded; ".partial" folders left by an earlier failed run go too.
//      Nothing else in the folder is ever touched.
//   3. nginx's logs: access.log and error.log are renamed <name>-<Yemen date>, then "nginx -s
//      reopen" makes nginx start new ones. If nginx does not answer, the names are put back (nginx
//      still writes into the same file). Renamed logs older than keepDays are deleted.
//   4. the upkeep's own daily logs (logs\maintenance\<date>.log) older than keepDays are deleted.
// The backend's, the live encoder's and nginx service wrapper's logs already turn by size (WinSW and
// deploy/live/encoder.mjs): not touched here.

import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, cpSync, existsSync, mkdirSync, openSync, readdirSync, readSync, renameSync, rmSync, statfsSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDatabase } from '../db/db.js';
import { yemenClock } from '../jellyfin/schedule.js';
import { backupJellyfin, jellyfinNeed } from './jellyfin.js';

export type Status = 'PASS' | 'WARN' | 'FAIL' | 'INFO';
export interface Line {
  status: Status;
  name: string;
  detail?: string;
  /** The folder of a whole backup, on its PASS line (upkeep/status.ts keeps it). */
  path?: string;
}

export interface UpkeepOptions {
  /** SA7_ROOT (C:\Sa7Portal). */
  root: string;
  /** data\sa7.db. */
  dbFile: string;
  /** F:\Sa7Backup. */
  backupDir: string;
  /** C:\Sa7Portal\nginx (its logs are in logs\). */
  nginxDir: string;
  /** C:\Sa7Portal\logs (the upkeep's own logs are in maintenance\). */
  logsDir: string;
  keepDays: number;
  nowMs: number;
  /** "nginx -s reopen"; injected by the tests. */
  reopen: () => { code: number; output: string };
  /** Free bytes where the backup goes; injected by the tests. */
  freeBytes?: (dir: string) => number;
  /** The drive of the backup folder is there (F:\); injected by the tests, where it always is. */
  driveReady?: (drive: string) => boolean;
  /** PRAGMA quick_check of the copy ('ok' when whole); injected by the tests to see a bad copy refused. */
  checkCopy?: (file: string) => string;
  /** Jellyfin's data folder (C:\ProgramData\Jellyfin\Server), copied into the day's folder (decision ظ); null or absent: not copied. */
  jellyfinDir?: string | null;
}

/** Settings files copied with the database, relative to the root (the ones that exist). */
export const SETTINGS_FILES = ['.env', 'live-encoders.json', 'data/maintenance.html', 'data/libraries-added.json'] as const;
export const SETTINGS_DIRS = ['data/logos'] as const;
export const LOGS = ['access.log', 'error.log'] as const;
/** Room asked on the backup drive besides the copy itself. */
export const SPARE_BYTES = 50 * 1024 * 1024;

const BACKUP_NAME = /^(\d{4}-\d{2}-\d{2})_\d{4}(-\d+)?$/;
const PARTIAL_NAME = /^(\d{4}-\d{2}-\d{2})_\d{4}(-\d+)?\.partial$/;
export const ROTATED_NAME = /^(access|error)\.log-(\d{4}-\d{2}-\d{2})(-\d+)?$/;
const UPKEEP_LOG_NAME = /^(\d{4}-\d{2}-\d{2})\.log$/;

/** Yemen date and time of the run: "2026-12-04" and "2026-12-04_0530". */
export function yemenStamp(nowMs: number): { day: string; stamp: string } {
  const { day, minutes } = yemenClock(nowMs);
  const hhmm = `${String(Math.floor(minutes / 60)).padStart(2, '0')}${String(minutes % 60).padStart(2, '0')}`;
  return { day, stamp: `${day}_${hhmm}` };
}

/** The oldest Yemen day kept: today and the keepDays days before it. */
export function firstKeptDay(nowMs: number, keepDays: number): string {
  return yemenClock(nowMs - keepDays * 86_400_000).day;
}

/** `base`, or `base-2`, `base-3`... the first name not taken in `dir` (also not as `<name>.partial`). */
function freeName(dir: string, base: string, suffix = ''): string {
  for (let n = 1; ; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!existsSync(path.join(dir, name)) && !existsSync(path.join(dir, `${name}${suffix}`))) return name;
  }
}

/** 'ok' when SQLite finds the copy whole. */
export function quickCheck(file: string): string {
  const check = new DatabaseSync(file, { readOnly: true });
  try {
    return String(Object.values(check.prepare('PRAGMA quick_check').get() ?? {})[0]);
  } finally {
    check.close();
  }
}

/** Read in pieces: the database can be hundreds of MB. */
function sha256(file: string): string {
  const h = createHash('sha256');
  const buf = Buffer.alloc(1024 * 1024);
  const fd = openSync(file, 'r');
  try {
    for (let n = readSync(fd, buf); n > 0; n = readSync(fd, buf)) h.update(buf.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return h.digest('hex');
}
const mb = (n: number) => `${(n / 1024 / 1024).toFixed(1)} MB`;
const sizeOf = (file: string) => (existsSync(file) ? statSync(file).size : 0);

function listFiles(dir: string, rel = ''): string[] {
  const out: string[] = [];
  for (const e of readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? path.join(rel, e.name) : e.name;
    if (e.isDirectory()) out.push(...listFiles(dir, r));
    else if (e.isFile()) out.push(r);
  }
  return out;
}

/** Step 1. True when today's backup is whole. */
export function backup(o: UpkeepOptions, lines: Line[]): boolean {
  if (!existsSync(o.dbFile)) {
    lines.push({ status: 'INFO', name: 'database backup', detail: `no database yet (${o.dbFile}): nothing to copy` });
    return false;
  }
  const drive = path.parse(path.resolve(o.backupDir)).root;
  if (!(o.driveReady ?? existsSync)(drive)) {
    lines.push({ status: 'FAIL', name: 'database backup', detail: `the drive ${drive} is not there` });
    return false;
  }
  let partial: string | null = null;
  try {
    mkdirSync(o.backupDir, { recursive: true });
    const need = 2 * (sizeOf(o.dbFile) + sizeOf(`${o.dbFile}-wal`)) + (o.jellyfinDir ? jellyfinNeed(o.jellyfinDir) : 0) + SPARE_BYTES;
    const free = (o.freeBytes ?? ((d) => { const s = statfsSync(d); return s.bavail * s.bsize; }))(o.backupDir);
    if (free < need) {
      lines.push({ status: 'FAIL', name: 'database backup', detail: `${mb(free)} free on ${drive}, ${mb(need)} needed` });
      return false;
    }
    const name = freeName(o.backupDir, yemenStamp(o.nowMs).stamp, '.partial');
    partial = path.join(o.backupDir, `${name}.partial`);
    mkdirSync(partial);

    // the database: a consistent copy while the backend runs (as cli/backup.ts before a deploy)
    const copy = path.join(partial, 'sa7.db');
    const db = openDatabase(o.dbFile);
    let version = 0;
    try {
      if (db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()) {
        version = Number((db.raw.prepare('SELECT coalesce(max(version), 0) AS v FROM schema_migrations').get() as { v: number }).v);
      }
      db.backupTo(copy);
    } finally {
      db.raw.close(); // no checkpoint: the running backend owns the WAL
    }
    const quick = (o.checkCopy ?? quickCheck)(copy);
    if (quick !== 'ok') throw new Error(`the copy failed its check: ${quick}`);

    // the settings
    for (const rel of SETTINGS_FILES) {
      const from = path.join(o.root, rel);
      if (!existsSync(from)) continue;
      mkdirSync(path.dirname(path.join(partial, rel)), { recursive: true });
      copyFileSync(from, path.join(partial, rel));
    }
    for (const rel of SETTINGS_DIRS) {
      const from = path.join(o.root, rel);
      if (existsSync(from)) cpSync(from, path.join(partial, rel), { recursive: true });
    }

    // Jellyfin's databases and settings (decision ظ): a failure there is its own line, and this backup stays
    if (o.jellyfinDir) backupJellyfin(o.jellyfinDir, partial, o.checkCopy ?? quickCheck, lines);

    const files = listFiles(partial).sort().map((rel) => ({ path: rel.replace(/\\/g, '/'), bytes: statSync(path.join(partial as string, rel)).size, sha256: sha256(path.join(partial as string, rel)) }));
    writeFileSync(path.join(partial, 'manifest.json'), `${JSON.stringify({ createdAt: new Date(o.nowMs).toISOString(), schemaVersion: version, quickCheck: quick, files }, null, 2)}\n`);
    const final = path.join(o.backupDir, name);
    renameSync(partial, final);
    partial = null;
    const total = files.reduce((n, f) => n + f.bytes, 0);
    lines.push({ status: 'PASS', name: 'database backup', detail: `${final} (${mb(total)}, schema ${version}, ${files.length} files, check ok)`, path: final });
    return true;
  } catch (e) {
    if (partial) rmSync(partial, { recursive: true, force: true });
    lines.push({ status: 'FAIL', name: 'database backup', detail: e instanceof Error ? e.message : String(e) });
    return false;
  }
}

/** Step 2. Only after a whole backup today. */
export function pruneBackups(o: UpkeepOptions, lines: Line[]): void {
  const keepFrom = firstKeptDay(o.nowMs, o.keepDays);
  const today = yemenStamp(o.nowMs).day;
  let removed = 0;
  let kept = 0;
  for (const e of readdirSync(o.backupDir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const whole = BACKUP_NAME.exec(e.name);
    const half = PARTIAL_NAME.exec(e.name);
    const old = (whole && (whole[1] as string) < keepFrom) || (half && (half[1] as string) < today);
    if (old) {
      rmSync(path.join(o.backupDir, e.name), { recursive: true, force: true });
      removed++;
    } else if (whole) kept++;
  }
  lines.push({ status: 'INFO', name: 'old backups', detail: `${removed} removed, ${kept} kept (from ${keepFrom})` });
}

/** Step 3. */
export function rotateLogs(o: UpkeepOptions, lines: Line[]): void {
  const dir = path.join(o.nginxDir, 'logs');
  if (!existsSync(dir)) {
    lines.push({ status: 'WARN', name: 'nginx logs', detail: `${dir} is not there` });
    return;
  }
  const day = yemenStamp(o.nowMs).day;
  const moved: { from: string; to: string }[] = [];
  for (const name of LOGS) {
    const from = path.join(dir, name);
    if (sizeOf(from) === 0) continue;
    const to = path.join(dir, freeName(dir, `${name}-${day}`));
    try {
      renameSync(from, to);
      moved.push({ from, to });
    } catch (e) {
      lines.push({ status: 'WARN', name: `nginx ${name}`, detail: `not renamed: ${e instanceof Error ? e.message : String(e)}` });
    }
  }
  if (moved.length) {
    const r = o.reopen();
    if (r.code === 0) {
      lines.push({ status: 'PASS', name: 'nginx logs turned', detail: moved.map((m) => path.basename(m.to)).join(', ') });
    } else {
      // nginx still writes into the renamed files: give them their names back
      for (const m of moved.reverse()) {
        try {
          renameSync(m.to, m.from);
        } catch {
          // left as it is: nginx keeps writing into it, and the next run tries again
        }
      }
      lines.push({ status: 'WARN', name: 'nginx logs', detail: `nginx -s reopen failed (${r.output.trim().split('\n').at(-1) ?? r.code}); names put back` });
    }
  } else {
    lines.push({ status: 'INFO', name: 'nginx logs', detail: 'empty: nothing to turn' });
  }
  const keepFrom = firstKeptDay(o.nowMs, o.keepDays);
  let removed = 0;
  for (const name of readdirSync(dir)) {
    const m = ROTATED_NAME.exec(name);
    if (m && (m[2] as string) < keepFrom) {
      unlinkSync(path.join(dir, name));
      removed++;
    }
  }
  if (removed) lines.push({ status: 'INFO', name: 'old nginx logs', detail: `${removed} removed (before ${keepFrom})` });
}

/** Step 4. */
export function pruneUpkeepLogs(o: UpkeepOptions, lines: Line[]): void {
  const dir = path.join(o.logsDir, 'maintenance');
  if (!existsSync(dir)) return;
  const keepFrom = firstKeptDay(o.nowMs, o.keepDays);
  let removed = 0;
  for (const name of readdirSync(dir)) {
    const m = UPKEEP_LOG_NAME.exec(name);
    if (m && (m[1] as string) < keepFrom) {
      unlinkSync(path.join(dir, name));
      removed++;
    }
  }
  if (removed) lines.push({ status: 'INFO', name: 'old upkeep logs', detail: `${removed} removed` });
}

export function runUpkeep(o: UpkeepOptions): { lines: Line[]; result: 'OK' | 'WARN' | 'FAILED' } {
  const lines: Line[] = [];
  if (backup(o, lines)) pruneBackups(o, lines);
  rotateLogs(o, lines);
  pruneUpkeepLogs(o, lines);
  const result = lines.some((l) => l.status === 'FAIL') ? 'FAILED' : lines.some((l) => l.status === 'WARN') ? 'WARN' : 'OK';
  return { lines, result };
}
