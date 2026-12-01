// T008 - Gate R4: does Node's built-in SQLite have what the portal needs (WAL, FTS5, JSON, speed)?
// Usage: node deploy/verify/gate-sqlite.mjs
// Creates a throw-away database in the system temp folder and deletes it afterwards.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pass, fail, warn, info, heading, finish } from './lib/common.mjs';

const GATE = 'gate-sqlite';
heading('SQLite built into Node');

let sqlite;
try {
  sqlite = await import('node:sqlite');
  pass('node:sqlite module loads', `Node ${process.version}`);
} catch (e) {
  fail('node:sqlite module loads', e.message);
  finish(GATE);
  process.exit(1);
}

const DB = sqlite.DatabaseSync ?? sqlite.Database;
const file = path.join(os.tmpdir(), `sa7-gate-${process.pid}-${Date.now()}.db`);
let db;
try {
  db = new DB(file);

  const mode = Object.values(db.prepare('PRAGMA journal_mode=WAL').get())[0];
  if (String(mode).toLowerCase() === 'wal') pass('WAL journal mode');
  else fail('WAL journal mode', `got ${mode}`);

  db.exec("CREATE VIRTUAL TABLE t USING fts5(name, tokenize = 'unicode61 remove_diacritics 2')");
  pass('FTS5 full-text search available');

  const ins = db.prepare('INSERT INTO t(name) VALUES (?)');
  for (const n of ['كوميديا و ترفيه', 'الافلام العربية', 'المسلسلات التركية المدبلجة', 'Comedy Night']) ins.run(n);

  const exact = db.prepare('SELECT name FROM t WHERE t MATCH ?').all('كوميديا');
  if (exact.length === 1) pass('FTS5 Arabic word match', exact[0].name);
  else fail('FTS5 Arabic word match', `${exact.length} rows`);

  const prefix = db.prepare('SELECT name FROM t WHERE t MATCH ?').all('المسلسل*');
  if (prefix.length === 1) pass('FTS5 Arabic prefix match', prefix[0].name);
  else fail('FTS5 Arabic prefix match', `${prefix.length} rows`);

  const j = db.prepare(`SELECT json_extract('{"a":{"b":7}}', '$.a.b') AS v`).get();
  if (Number(j.v) === 7) pass('JSON functions');
  else fail('JSON functions', JSON.stringify(j));

  db.exec('CREATE TABLE w(id INTEGER PRIMARY KEY, s TEXT)');
  const w = db.prepare('INSERT INTO w(s) VALUES (?)');
  const t0 = performance.now();
  db.exec('BEGIN');
  for (let i = 0; i < 50000; i++) w.run('item ' + i);
  db.exec('COMMIT');
  const ms = performance.now() - t0;
  if (ms < 5000) pass('Bulk insert speed', `50,000 rows in ${ms.toFixed(0)} ms`);
  else warn('Bulk insert speed', `50,000 rows in ${ms.toFixed(0)} ms (slow disk?)`);

  const q0 = performance.now();
  for (let i = 0; i < 1000; i++) db.prepare('SELECT name FROM t WHERE t MATCH ?').all('الافلام');
  info('Search speed', `1,000 searches in ${(performance.now() - q0).toFixed(0)} ms`);
} catch (e) {
  fail('SQLite test', e.message);
} finally {
  try {
    db?.close();
  } catch {}
  for (const f of [file, `${file}-wal`, `${file}-shm`]) {
    try {
      fs.unlinkSync(f);
    } catch {}
  }
}

process.exit(finish(GATE) ? 0 : 1);
