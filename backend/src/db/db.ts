// T022 — The one SQLite connection of the backend (node:sqlite, built into Node).
//
// One file, C:\Sa7Portal\data\sa7.db, in WAL mode: readers never wait for the writer, so the
// catalogue keeps answering while the sync writes. Every connection gets the same pragmas
// (data-model.md, "الأعراف العامة"). Statements are prepared once and reused.

import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type StatementSync } from 'node:sqlite';

export interface OpenOptions {
  /** Open without writing (verification scripts). The file must exist. */
  readOnly?: boolean;
}

export class Db {
  readonly raw: DatabaseSync;
  readonly file: string;
  private readonly cache = new Map<string, StatementSync>();
  private depth = 0;

  constructor(file: string, opts: OpenOptions = {}) {
    this.file = file;
    if (file !== ':memory:' && !opts.readOnly) mkdirSync(path.dirname(file), { recursive: true });
    this.raw = new DatabaseSync(file, { readOnly: opts.readOnly ?? false });
    try {
      this.raw.exec('PRAGMA busy_timeout = 5000');
      this.raw.exec('PRAGMA foreign_keys = ON');
      if (!opts.readOnly) {
        const mode = this.pragma('journal_mode = WAL');
        // WAL needs a local disk. On a network share SQLite silently stays in "delete" mode.
        if (file !== ':memory:' && String(mode).toLowerCase() !== 'wal') {
          throw new Error(`database ${file} could not switch to WAL mode (got "${String(mode)}"); keep it on a local disk`);
        }
        this.raw.exec('PRAGMA synchronous = NORMAL');
      }
      this.raw.exec('PRAGMA temp_store = MEMORY');
    } catch (e) {
      // A file that is not a database is only found out at the first pragma that reads it. The
      // file must not stay held: on Windows a held file cannot be moved aside or deleted (found by
      // the deploy of 2026-12-05, where a test could not remove its own folder).
      this.raw.close();
      throw e;
    }
  }

  /** Prepared statement, created on first use and reused afterwards. */
  prepare(sql: string): StatementSync {
    let st = this.cache.get(sql);
    if (!st) {
      st = this.raw.prepare(sql);
      this.cache.set(sql, st);
    }
    return st;
  }

  /** Runs a pragma and returns the first column of the first row (or undefined). */
  pragma(body: string): unknown {
    const row = this.raw.prepare(`PRAGMA ${body}`).get() as Record<string, unknown> | undefined;
    return row ? Object.values(row)[0] : undefined;
  }

  get inTransaction(): boolean {
    return this.depth > 0;
  }

  /**
   * Runs fn inside a transaction: everything or nothing. The outer call takes the write lock at
   * once (BEGIN IMMEDIATE) so two writers never deadlock; nested calls use savepoints, and an
   * error in a nested call undoes only that part if the caller catches it.
   * fn must be synchronous: node:sqlite is synchronous, and awaiting inside would let other
   * requests run in the middle of the transaction.
   */
  tx<T>(fn: () => T): T {
    const outer = this.depth === 0;
    const sp = `sa7_sp_${this.depth}`;
    this.raw.exec(outer ? 'BEGIN IMMEDIATE' : `SAVEPOINT ${sp}`);
    this.depth++;
    try {
      const out = fn();
      if (out instanceof Promise) throw new Error('Db.tx: the function must be synchronous');
      this.depth--;
      this.raw.exec(outer ? 'COMMIT' : `RELEASE ${sp}`);
      return out;
    } catch (err) {
      this.depth--;
      if (outer) this.raw.exec('ROLLBACK');
      else this.raw.exec(`ROLLBACK TO ${sp}; RELEASE ${sp}`);
      throw err;
    }
  }

  /** Copies the whole database to a new file while it stays in use (VACUUM INTO). */
  backupTo(target: string): void {
    mkdirSync(path.dirname(target), { recursive: true });
    this.raw.prepare('VACUUM INTO ?').run(target);
  }

  close(): void {
    this.cache.clear();
    if (!this.raw.isOpen) return;
    try {
      // Fold the WAL file back into sa7.db so a copy of the data folder is complete.
      this.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } catch {
      // Read-only or busy: nothing to fold back.
    }
    this.raw.close();
  }
}

export function openDatabase(file: string, opts?: OpenOptions): Db {
  return new Db(file, opts);
}
