// T022 — Schema migrations.
//
// Files are migrations/NNN_name.sql, applied in number order, each one in its own transaction:
// a migration that fails leaves nothing behind. schema_migrations records the version, name and
// sha256 of each file. At every start the files already applied are checked again, and the
// backend refuses to start if one was edited or is missing (the database is newer than the code,
// e.g. after rolling back only the code: rollback.ps1 restores both).
//
// Before applying anything to a database that already holds data, a full copy is written to
// data\backups\ (VACUUM INTO), so a bad migration can be undone by putting the file back.
// Each file's foreign keys are checked inside its own transaction: a file that leaves a row
// pointing at nothing is undone like one that fails.

import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Db } from './db.js';

/** Next to this file: src/db/migrations in development, dist/db/migrations after the build. */
export const MIGRATIONS_DIR = fileURLToPath(new URL('./migrations/', import.meta.url));

export interface Migration {
  version: number;
  name: string;
  sql: string;
  checksum: string;
}

export interface MigrateOptions {
  dir?: string;
  /** Folder for the safety copy taken before changing a database that holds data. Null = no copy. */
  backupDir?: string | null;
  /** Only report what would be applied. */
  dryRun?: boolean;
  now?: () => Date;
}

export interface MigrateResult {
  applied: Migration[];
  pending: Migration[];
  current: number;
  backupFile: string | null;
}

export class MigrationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MigrationError';
  }
}

const FILE = /^(\d{3})_([a-z0-9_]+)\.sql$/;
// The runner owns the transaction; a file that manages its own would break the all-or-nothing rule.
const TX_STATEMENT = /^\s*(BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b/im;

/** Line endings do not count: git on Windows may check the file out with CRLF. */
export function checksumOf(sql: string): string {
  return createHash('sha256').update(sql.replace(/\r\n/g, '\n')).digest('hex');
}

/**
 * Removes string literals, "-- ..." comments and trigger bodies (which end in their own "END;")
 * so the transaction check sees only top-level statements. Limitation: a CASE ... END inside a
 * trigger would end the match early; the check after running the file catches that case too.
 */
function codeOnly(sql: string): string {
  return sql
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/--[^\n]*/g, '')
    .replace(/CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b[\s\S]*?\bEND\s*;/gi, '');
}

export function loadMigrations(dir: string = MIGRATIONS_DIR): Migration[] {
  const list: Migration[] = [];
  const seen = new Set<number>();
  for (const f of readdirSync(dir).sort()) {
    if (!f.endsWith('.sql')) continue;
    const m = FILE.exec(f);
    if (!m) throw new MigrationError(`migration file name "${f}" must look like 001_name.sql`);
    const version = Number(m[1]);
    if (seen.has(version)) throw new MigrationError(`two migration files have number ${m[1]}`);
    seen.add(version);
    const sql = readFileSync(path.join(dir, f), 'utf8');
    if (TX_STATEMENT.test(codeOnly(sql))) {
      throw new MigrationError(`${f} contains BEGIN/COMMIT; the runner wraps each file in a transaction itself`);
    }
    list.push({ version, name: m[2] as string, sql, checksum: checksumOf(sql) });
  }
  list.sort((a, b) => a.version - b.version);
  return list;
}

function ensureTable(db: Db): void {
  db.raw.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL,
  checksum   TEXT    NOT NULL,
  applied_at INTEGER NOT NULL
) STRICT`);
}

function hasUserTables(db: Db): boolean {
  const row = db.raw
    .prepare("SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> 'schema_migrations'")
    .get() as { n: number };
  return row.n > 0;
}

const stamp = (d: Date): string => d.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);

export function migrate(db: Db, opts: MigrateOptions = {}): MigrateResult {
  const files = loadMigrations(opts.dir);
  const hasTable = db.raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get() !== undefined;
  if (!hasTable && !opts.dryRun) ensureTable(db);

  const done = (hasTable ? db.raw.prepare('SELECT version, name, checksum FROM schema_migrations ORDER BY version').all() : []) as {
    version: number;
    name: string;
    checksum: string;
  }[];
  const byVersion = new Map(files.map((m) => [m.version, m]));
  for (const row of done) {
    const f = byVersion.get(row.version);
    const label = `${String(row.version).padStart(3, '0')}_${row.name}.sql`;
    if (!f) {
      throw new MigrationError(
        `the database has migration ${label} but this code does not; the database is newer than the code (run rollback.ps1, or deploy the newer code)`,
      );
    }
    if (f.checksum !== row.checksum) {
      throw new MigrationError(`${label} was changed after it ran on this database; write a new migration instead of editing an old one`);
    }
  }

  const current = done.length ? Math.max(...done.map((r) => r.version)) : 0;
  const pending = files.filter((m) => m.version > current);
  const skipped = files.filter((m) => m.version < current && !done.some((r) => r.version === m.version));
  if (skipped.length) {
    throw new MigrationError(
      `migration ${skipped.map((m) => m.version).join(', ')} is older than the database (${current}) but never ran; number new migrations after ${current}`,
    );
  }

  const result: MigrateResult = { applied: [], pending, current, backupFile: null };
  if (!pending.length || opts.dryRun) return result;

  if (opts.backupDir && db.file !== ':memory:' && hasUserTables(db)) {
    const target = path.join(opts.backupDir, `sa7-${stamp((opts.now ?? (() => new Date()))())}-before-${String(pending[0]?.version).padStart(3, '0')}.db`);
    db.backupTo(target);
    result.backupFile = target;
  }

  const record = db.raw.prepare('INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, unixepoch())');
  for (const m of pending) {
    try {
      db.tx(() => {
        db.raw.exec(m.sql);
        // A COMMIT hidden in the file would have ended our transaction early.
        if (!db.raw.isTransaction) throw new MigrationError('the file ended the transaction itself');
        // T141.1 (023 builds three tables again): every reference is looked at while the file can
        // still be undone, so a row lost or left pointing at nothing never reaches the disk.
        const broken = brokenReferences(db);
        if (broken) throw new MigrationError(`foreign key check failed: ${broken}`);
        record.run(m.version, m.name, m.checksum);
      });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new MigrationError(`migration ${String(m.version).padStart(3, '0')}_${m.name}.sql failed and was undone: ${why}`);
    }
    result.applied.push(m);
    result.current = m.version;
  }

  const broken = brokenReferences(db);
  if (broken) throw new MigrationError(`foreign key check failed after migrating: ${broken}`);
  return result;
}

/** The rows that point at a row that is not there (PRAGMA foreign_key_check), as a line for the error; null when there are none. */
export function brokenReferences(db: Db): string | null {
  const rows = db.raw.prepare('PRAGMA foreign_key_check').all() as { table: string; rowid: number | null; parent: string }[];
  if (!rows.length) return null;
  const first = rows.slice(0, 5).map((r) => `${r.table} row ${String(r.rowid)} -> ${r.parent}`);
  return `${rows.length} rows (${first.join('; ')}${rows.length > first.length ? '; ...' : ''})`;
}
