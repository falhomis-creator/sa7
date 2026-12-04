// T114 — What the daily upkeep last did, for the alert of /admin (decision ل8, as the owner changed it
// on 2026-12-04; contract 6.1 "backup" in GET /api/admin/me).
//
// cli/upkeep.ts writes data\upkeep-status.json after every run:
//   { lastRunAt, lastResult: OK | WARN | FAILED, lastOkAt, lastBackup, lastError }
// lastOkAt and lastBackup are those of the last run whose BACKUP succeeded, Jellyfin's copy in it
// included when there is one (decision ظ) (a WARN from the logs does not matter); a failed run keeps them from the run before. The backend reads the file when
// /api/admin/me is asked (every 10 seconds; a few hundred bytes) and says "late" when no backup
// succeeded in the last BACKUP_LATE_MS, when there never was one, or when the file is unreadable.

import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Line } from './daily.js';

export const STATUS_FILE = 'upkeep-status.json';
/** "No backup for two days" (the owner, 2026-12-04): the daily run may miss once without an alert. */
export const BACKUP_LATE_MS = 48 * 3600_000;

export interface UpkeepStatus {
  lastRunAt: string;
  lastResult: 'OK' | 'WARN' | 'FAILED';
  lastOkAt: string | null;
  lastBackup: string | null;
  lastError: string | null;
}

/** What /api/admin/me says: null when a backup succeeded recently. */
export interface BackupAlert {
  /** Last successful backup; null: never (or the file cannot be read). */
  lastOkAt: string | null;
  /** Last run of the upkeep; null: it never ran. */
  lastRunAt: string | null;
  /** Why the last run failed, or why the file cannot be read. */
  lastError: string | null;
}

function readStatus(dataDir: string): UpkeepStatus | null {
  return JSON.parse(readFileSync(path.join(dataDir, STATUS_FILE), 'utf8')) as UpkeepStatus;
}

/** After a run. The previous success is kept when this run's backup did not succeed. */
export function writeStatus(dataDir: string, nowMs: number, result: UpkeepStatus['lastResult'], lines: Line[]): UpkeepStatus {
  let before: UpkeepStatus | null = null;
  try {
    before = readStatus(dataDir);
  } catch {
    // first run, or a file nobody can read: written anew
  }
  // a day whose copy of Jellyfin failed is not a good backup (decision ظ): the alert comes after two such days
  const whole = !lines.some((l) => l.name === 'jellyfin backup' && l.status === 'FAIL');
  const ok = whole ? lines.find((l) => l.name === 'database backup' && l.status === 'PASS') : undefined;
  const failed = lines.find((l) => l.status === 'FAIL');
  const status: UpkeepStatus = {
    lastRunAt: new Date(nowMs).toISOString(),
    lastResult: result,
    lastOkAt: ok ? new Date(nowMs).toISOString() : (before?.lastOkAt ?? null),
    lastBackup: ok ? (ok.path ?? null) : (before?.lastBackup ?? null),
    lastError: failed ? `${failed.name}: ${failed.detail ?? ''}`.trim() : null,
  };
  // whole or not at all: the backend may read it at any moment
  const file = path.join(dataDir, STATUS_FILE);
  writeFileSync(`${file}.tmp`, `${JSON.stringify(status, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
  return status;
}

/** For /api/admin/me. */
export function backupAlert(dataDir: string, nowMs: number): BackupAlert | null {
  let s: UpkeepStatus | null;
  try {
    s = readStatus(dataDir);
  } catch (e) {
    const missing = (e as NodeJS.ErrnoException).code === 'ENOENT';
    return { lastOkAt: null, lastRunAt: null, lastError: missing ? null : `${STATUS_FILE} cannot be read` };
  }
  const okMs = s?.lastOkAt ? Date.parse(s.lastOkAt) : NaN;
  if (Number.isFinite(okMs) && nowMs - okMs <= BACKUP_LATE_MS) return null;
  return {
    lastOkAt: Number.isFinite(okMs) ? (s?.lastOkAt ?? null) : null,
    lastRunAt: typeof s?.lastRunAt === 'string' ? s.lastRunAt : null,
    lastError: typeof s?.lastError === 'string' ? s.lastError : null,
  };
}
