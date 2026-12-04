// Command line: the daily upkeep (T114, upkeep/daily.ts), run by deploy\maintenance.ps1.
//   node --env-file-if-exists=..\.env dist\cli\upkeep.js [--backup-dir F:\Sa7Backup] [--keep-days 30]
// Prints one line per step ([PASS] / [WARN] / [FAIL] / [INFO]) and RESULT upkeep: OK | WARN | FAILED.
// Exit code 0 = OK or WARN, 1 = FAILED. Needs only the paths from .env, not the secrets.

import { spawnSync } from 'node:child_process';
import { resolvePaths } from '../config.js';
import { nginxArgs, nginxExe } from '../nginx/apply.js';
import { runUpkeep } from '../upkeep/daily.js';

const DEFAULT_BACKUP_DIR = 'F:\\Sa7Backup';
const DEFAULT_KEEP_DAYS = 30;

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
const { lines, result } = runUpkeep({
  root: paths.root,
  dbFile: paths.db,
  backupDir: arg('backup-dir') ?? DEFAULT_BACKUP_DIR,
  nginxDir: paths.nginxDir,
  logsDir: paths.logs,
  keepDays: Number(keepRaw),
  nowMs: Date.now(),
  reopen: () => {
    const r = spawnSync(nginxExe(paths.nginxDir), nginxArgs(paths.nginxDir, ['-s', 'reopen']), { cwd: paths.nginxDir, encoding: 'utf8', timeout: 30_000 });
    return { code: r.status ?? 1, output: `${r.stdout ?? ''}${r.stderr ?? ''}${r.error ? r.error.message : ''}` };
  },
});
for (const l of lines) console.log(`[${l.status.padEnd(4)}] ${l.name}${l.detail ? ` - ${l.detail}` : ''}`);
console.log(`RESULT upkeep: ${result}`);
process.exitCode = result === 'FAILED' ? 1 : 0;
