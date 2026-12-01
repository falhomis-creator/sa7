// Command line: bring the database up to date, or only show its state.
//   node --env-file-if-exists=..\.env dist\cli\migrate.js            apply pending migrations
//   node --env-file-if-exists=..\.env dist\cli\migrate.js --status   show applied and pending, change nothing
// Used by deploy\deploy.ps1 (T031) and install.ps1 (T030). Needs only the paths from .env, not the
// secrets, so it also works before install.ps1 has generated them. Exit code 0 = ok, 1 = failed.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { resolvePaths } from '../config.js';
import { openDatabase } from '../db/db.js';
import { loadMigrations, migrate } from '../db/migrate.js';

const status = process.argv.includes('--status');
const paths = resolvePaths();
let db;
try {
  if (status && !existsSync(paths.db)) {
    // --status changes nothing, not even by creating an empty database file.
    console.log(`database: ${paths.db} (not created yet)`);
    for (const m of loadMigrations()) console.log(`pending:  ${String(m.version).padStart(3, '0')}_${m.name}`);
    console.log('RESULT migrate --status: OK');
    process.exit(0);
  }
  db = openDatabase(paths.db);
  const r = migrate(db, { backupDir: path.join(paths.data, 'backups'), dryRun: status });
  const total = loadMigrations().length;
  console.log(`database: ${paths.db}`);
  console.log(`version:  ${r.current} of ${total}`);
  if (r.backupFile) console.log(`backup:   ${r.backupFile}`);
  for (const m of r.applied) console.log(`applied:  ${String(m.version).padStart(3, '0')}_${m.name}`);
  if (status) for (const m of r.pending) console.log(`pending:  ${String(m.version).padStart(3, '0')}_${m.name}`);
  console.log(status ? 'RESULT migrate --status: OK' : `RESULT migrate: OK (${r.applied.length} applied)`);
} catch (err) {
  console.error(`RESULT migrate: FAILED - ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
} finally {
  db?.close();
}
