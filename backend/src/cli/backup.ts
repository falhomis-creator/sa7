// Command line: a consistent copy of the database while the backend keeps running (VACUUM INTO).
//   node --env-file-if-exists=..\.env dist\cli\backup.js C:\Sa7Portal\releases\20261201-120000\sa7.db
// Prints the schema version of the copy, which deploy.ps1 keeps in release.json so rollback.ps1
// knows whether the database must go back with the code. No database yet = nothing to copy (OK).
// Exit code 0 = ok, 1 = failed.

import { existsSync } from 'node:fs';
import path from 'node:path';
import { resolvePaths } from '../config.js';
import { openDatabase } from '../db/db.js';

const target = process.argv[2];
if (!target) {
  console.log('usage: backup.js <target file>');
  process.exit(1);
}
const paths = resolvePaths();
if (!existsSync(paths.db)) {
  console.log(`database: ${paths.db} (not created yet, nothing to copy)`);
  console.log('version:  0');
  console.log('RESULT backup: OK');
  process.exit(0);
}
const full = path.resolve(target);
if (existsSync(full)) {
  console.log(`RESULT backup: FAILED - ${full} already exists`);
  process.exit(1);
}
let db;
try {
  db = openDatabase(paths.db);
  const v = db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()
    ? (db.raw.prepare('SELECT coalesce(max(version), 0) AS v FROM schema_migrations').get() as { v: number }).v
    : 0;
  db.backupTo(full);
  console.log(`database: ${paths.db}`);
  console.log(`copy:     ${full}`);
  console.log(`version:  ${v}`);
  console.log('RESULT backup: OK');
} catch (e) {
  console.log(`RESULT backup: FAILED - ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
} finally {
  // No checkpoint on close: the running backend owns the WAL.
  try {
    db?.raw.close();
  } catch {
    // already closed
  }
}
