// Command line: the daily upkeep (T114, upkeep/daily.ts), run by deploy\maintenance.ps1.
//   node --env-file-if-exists=..\.env dist\cli\upkeep.js [--backup-dir F:\Sa7Backup] [--keep-days 30] [--jellyfin-dir <folder>|none]
//   node ... dist\cli\upkeep.js --jellyfin-mirror [--force]     the weekly mirror of Jellyfin's metadata (decision ظ), a run of its own
// Prints one line per step ([PASS] / [WARN] / [FAIL] / [INFO]) and RESULT upkeep: OK | WARN | FAILED.
// Exit code 0 = OK or WARN, 1 = FAILED. Needs only the paths from .env, not the secrets.

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { resolvePaths } from '../config.js';
import { nginxArgs, nginxExe } from '../nginx/apply.js';
import { runUpkeep, type Line } from '../upkeep/daily.js';
import { mirrorMetadata } from '../upkeep/jellyfin.js';
import { STATUS_FILE, writeStatus } from '../upkeep/status.js';

const DEFAULT_BACKUP_DIR = 'F:\\Sa7Backup';
const DEFAULT_KEEP_DAYS = 30;
const DEFAULT_JELLYFIN_DIR = 'C:\\ProgramData\\Jellyfin\\Server';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const keepRaw = arg('keep-days') ?? String(DEFAULT_KEEP_DAYS);
if (!/^\d{1,3}$/.test(keepRaw) || Number(keepRaw) < 1 || Number(keepRaw) > 365) {
  console.log('RESULT upkeep: FAILED - --keep-days from 1 to 365');
  process.exit(1);
}
const paths = resolvePaths();
const backupDir = arg('backup-dir') ?? DEFAULT_BACKUP_DIR;
const print = (lines: Line[]): void => {
  for (const l of lines) console.log(`[${l.status.padEnd(4)}] ${l.name}${l.detail ? ` - ${l.detail}` : ''}`);
};

// Jellyfin's data folder (decision ظ). Named by --jellyfin-dir or JELLYFIN_DATA_DIR it must be there;
// the usual place is only used when it exists (a machine without Jellyfin copies nothing, and says so).
const named = arg('jellyfin-dir') ?? process.env.JELLYFIN_DATA_DIR ?? null;
const jellyfinDir = named === 'none' ? null : (named ?? (existsSync(DEFAULT_JELLYFIN_DIR) ? DEFAULT_JELLYFIN_DIR : null));
const noJellyfin: Line = { status: 'INFO', name: 'jellyfin backup', detail: named === 'none' ? 'switched off (--jellyfin-dir none)' : `no Jellyfin data folder at ${DEFAULT_JELLYFIN_DIR}: not copied (--jellyfin-dir, or JELLYFIN_DATA_DIR in .env)` };

if (process.argv.includes('--jellyfin-mirror')) {
  // its own run, after the daily one (deploy\maintenance.ps1): it can take long, and nothing waits for it
  const lines: Line[] = [];
  if (jellyfinDir) mirrorMetadata({ jellyfinDir, backupDir, nowMs: Date.now(), force: process.argv.includes('--force') }, lines);
  else lines.push({ ...noJellyfin, name: 'jellyfin metadata mirror' });
  print(lines);
  const failed = lines.some((l) => l.status === 'FAIL');
  console.log(`RESULT jellyfin-mirror: ${failed ? 'FAILED' : lines.some((l) => l.status === 'WARN') ? 'WARN' : 'OK'}`);
  process.exit(failed ? 1 : 0);
}

const { lines, result: ran } = runUpkeep({
  root: paths.root,
  dbFile: paths.db,
  backupDir,
  nginxDir: paths.nginxDir,
  logsDir: paths.logs,
  keepDays: Number(keepRaw),
  nowMs: Date.now(),
  jellyfinDir,
  reopen: () => {
    const r = spawnSync(nginxExe(paths.nginxDir), nginxArgs(paths.nginxDir, ['-s', 'reopen']), { cwd: paths.nginxDir, encoding: 'utf8', timeout: 30_000 });
    return { code: r.status ?? 1, output: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? r.error.message : ''}` };
  },
});
if (!jellyfinDir) lines.push(noJellyfin);
let result = ran;
// for the alert of /admin (decision ل8): written before the lines, so a failure to write is printed too
try {
  writeStatus(paths.data, Date.now(), result, lines);
} catch (e) {
  lines.push({ status: 'WARN', name: 'status for /admin', detail: `${STATUS_FILE} not written: ${e instanceof Error ? e.message : String(e)}` });
  if (result === 'OK') result = 'WARN';
}
print(lines);
console.log(`RESULT upkeep: ${result}`);
process.exitCode = result === 'FAILED' ? 1 : 0;
