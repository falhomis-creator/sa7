// Guards the runtime assumptions the whole backend rests on (gate R4 in research.md).
// Runs on the server as part of deploy.ps1, so a Node without these features stops the deploy.

import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

describe('node:sqlite', () => {
  const db = new DatabaseSync(':memory:');

  it('supports STRICT tables, JSON functions and foreign keys', () => {
    db.exec('PRAGMA foreign_keys = ON');
    db.exec(`CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT NOT NULL CHECK (json_valid(v))) STRICT`);
    db.prepare('INSERT INTO t (v) VALUES (?)').run('{"a":1}');
    expect(() => db.prepare('INSERT INTO t (v) VALUES (?)').run('not json')).toThrow();
    expect(() => db.exec(`INSERT INTO t (id, v) VALUES ('x', '{}')`)).toThrow();
  });

  it('has FTS5 with the tokenizer settings used by titles_fts', () => {
    db.exec(`CREATE VIRTUAL TABLE f USING fts5 (s, tokenize = 'unicode61 remove_diacritics 2', prefix = '2 3')`);
    db.prepare('INSERT INTO f (rowid, s) VALUES (?, ?)').run(1, 'سهره كوميديه');
    const rows = db.prepare('SELECT rowid FROM f WHERE f MATCH ?').all('"كوميد"*');
    expect(rows).toHaveLength(1);
  });

  it('supports UPSERT (used by blocked_log)', () => {
    db.exec(`CREATE TABLE c (k TEXT PRIMARY KEY, n INTEGER NOT NULL DEFAULT 1) STRICT`);
    const up = db.prepare('INSERT INTO c (k) VALUES (?) ON CONFLICT (k) DO UPDATE SET n = n + 1');
    up.run('a');
    up.run('a');
    expect(db.prepare('SELECT n FROM c WHERE k = ?').get('a')).toEqual({ n: 2 });
  });
});
