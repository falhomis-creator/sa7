import { existsSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../src/db/db.js';

const open: Db[] = [];
const fileDb = (): Db => {
  const db = openDatabase(join(mkdtempSync(join(tmpdir(), 'sa7-db-')), 'data', 'sa7.db'));
  open.push(db);
  return db;
};
afterEach(() => {
  while (open.length) open.pop()?.close();
});

describe('openDatabase', () => {
  it('creates the folder and sets the pragmas from data-model.md', () => {
    const db = fileDb();
    expect(db.pragma('journal_mode')).toBe('wal');
    expect(db.pragma('foreign_keys')).toBe(1);
    expect(db.pragma('synchronous')).toBe(1); // NORMAL
    expect(db.pragma('busy_timeout')).toBe(5000);
    expect(db.pragma('temp_store')).toBe(2); // MEMORY
  });

  it('a file that is not a database: the error, and the file is not left held (on Windows a held file cannot be deleted)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'sa7-db-'));
    const file = join(dir, 'data', 'sa7.db');
    mkdirSync(join(dir, 'data'));
    writeFileSync(file, 'this is not a database, it is long enough to be read as one'.repeat(20));
    const held = (): string[] =>
      process.platform === 'linux'
        ? readdirSync('/proc/self/fd').flatMap((fd) => {
            try {
              return [readlinkSync(`/proc/self/fd/${fd}`)];
            } catch {
              return []; // the handle of this very listing
            }
          }).filter((target) => target.startsWith(file))
        : [];
    expect(() => openDatabase(file)).toThrow(/not a database/);
    expect(held()).toEqual([]);
    // opened for reading, nothing reads the file until the first question: the caller closes it as usual
    const reader = openDatabase(file, { readOnly: true });
    expect(() => reader.prepare('SELECT count(*) FROM sqlite_master').get()).toThrow(/not a database/);
    reader.close();
    expect(held()).toEqual([]);
    // what Windows refuses while anything holds the file
    rmSync(dir, { recursive: true });
    expect(existsSync(dir)).toBe(false);
  });

  it('reuses prepared statements', () => {
    const db = fileDb();
    expect(db.prepare('SELECT 1 AS x')).toBe(db.prepare('SELECT 1 AS x'));
  });
});

describe('Db.tx', () => {
  const setup = (): Db => {
    const db = fileDb();
    db.raw.exec('CREATE TABLE t (v INTEGER NOT NULL) STRICT');
    return db;
  };
  const count = (db: Db): number => (db.prepare('SELECT count(*) AS n FROM t').get() as { n: number }).n;

  it('commits when the function returns', () => {
    const db = setup();
    expect(db.tx(() => db.prepare('INSERT INTO t VALUES (1)').run().changes)).toBe(1);
    expect(count(db)).toBe(1);
    expect(db.inTransaction).toBe(false);
  });

  it('undoes everything when the function throws', () => {
    const db = setup();
    expect(() =>
      db.tx(() => {
        db.prepare('INSERT INTO t VALUES (1)').run();
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(count(db)).toBe(0);
    expect(db.raw.isTransaction).toBe(false);
  });

  it('nested calls undo only their own part when the caller catches', () => {
    const db = setup();
    db.tx(() => {
      db.prepare('INSERT INTO t VALUES (1)').run();
      try {
        db.tx(() => {
          db.prepare('INSERT INTO t VALUES (2)').run();
          throw new Error('inner');
        });
      } catch {
        // keep the outer part
      }
      db.prepare('INSERT INTO t VALUES (3)').run();
    });
    expect(db.prepare('SELECT v FROM t ORDER BY v').all()).toEqual([{ v: 1 }, { v: 3 }]);
  });

  it('refuses an async function (it would leave the transaction open across requests)', () => {
    const db = setup();
    expect(() => db.tx(async () => 1)).toThrow('synchronous');
    expect(db.raw.isTransaction).toBe(false);
  });
});

describe('Db.backupTo', () => {
  it('writes a complete copy while the database is open', () => {
    const db = setup2();
    const target = join(mkdtempSync(join(tmpdir(), 'sa7-bk-')), 'copy.db');
    db.backupTo(target);
    const copy = openDatabase(target, { readOnly: true });
    open.push(copy);
    expect(copy.prepare('SELECT count(*) AS n FROM t').get()).toEqual({ n: 3 });
  });
  function setup2(): Db {
    const db = fileDb();
    db.raw.exec('CREATE TABLE t (v INTEGER) STRICT; INSERT INTO t VALUES (1), (2), (3);');
    return db;
  }
});
