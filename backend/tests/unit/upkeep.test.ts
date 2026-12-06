// T114 — The daily upkeep (upkeep/daily.ts; data-model.md "النسخ الاحتياطي وتدوير السجلات", ل1–ل8):
// the backup of the database and the settings, the old backups, nginx's logs, the upkeep's own logs.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { openDatabase } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { BACKUP_LATE_MS, backupAlert, STATUS_FILE, writeStatus } from '../../src/upkeep/status.js';
import { backup, firstKeptDay, quickCheck, rotateLogs, runUpkeep, SPARE_BYTES, yemenStamp, type Line, type UpkeepOptions } from '../../src/upkeep/daily.js';

const NOW = Date.parse('2026-12-04T02:30:00Z'); // 05:30 in Yemen
let dir: string;
let o: UpkeepOptions;
let reopened: number;
let reopenCode: number;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'sa7-upkeep-'));
  for (const d of ['portal/data/logos', 'portal/nginx/logs', 'portal/logs/maintenance', 'F']) mkdirSync(path.join(dir, d), { recursive: true });
  const db = openDatabase(path.join(dir, 'portal/data/sa7.db'));
  migrate(db);
  db.raw.exec("INSERT INTO settings (key, value) VALUES ('stream.conn_per_client', '6')");
  db.close();
  writeFileSync(path.join(dir, 'portal/.env'), 'SA7_GRANT_SECRET=x\n');
  writeFileSync(path.join(dir, 'portal/data/maintenance.html'), '<p>صيانة</p>');
  writeFileSync(path.join(dir, 'portal/data/libraries-added.json'), '{"added":[]}'); // decision ق-05.13
  writeFileSync(path.join(dir, 'portal/data/logos/1.png'), 'png');
  reopened = 0;
  reopenCode = 0;
  o = {
    root: path.join(dir, 'portal'),
    dbFile: path.join(dir, 'portal/data/sa7.db'),
    backupDir: path.join(dir, 'F/Sa7Backup'),
    nginxDir: path.join(dir, 'portal/nginx'),
    logsDir: path.join(dir, 'portal/logs'),
    keepDays: 30,
    nowMs: NOW,
    reopen: () => (reopened++, { code: reopenCode, output: reopenCode ? 'nginx: [error] OpenEvent("Global\\ngx_reopen_1234") failed' : '' }),
    freeBytes: () => 10 * 1024 ** 3,
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const backups = () => (existsSync(o.backupDir) ? readdirSync(o.backupDir).sort() : []);
const logs = () => readdirSync(path.join(o.nginxDir, 'logs')).sort();
const write = (rel: string, text = 'x\n') => {
  mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  writeFileSync(path.join(dir, rel), text);
};
const status = (lines: Line[], name: string) => lines.find((l) => l.name === name);

describe('the names', () => {
  it('Yemen date and time; the first day kept is keepDays before today', () => {
    expect(yemenStamp(NOW)).toEqual({ day: '2026-12-04', stamp: '2026-12-04_0530' });
    expect(yemenStamp(Date.parse('2026-12-03T21:00:00Z'))).toEqual({ day: '2026-12-04', stamp: '2026-12-04_0000' });
    expect(firstKeptDay(NOW, 30)).toBe('2026-11-04');
    expect(firstKeptDay(NOW, 1)).toBe('2026-12-03');
  });
});

describe('1. the backup (ل1–ل3)', () => {
  it('a folder named by the Yemen date and time: a copy that opens and holds the data, the settings, a manifest', () => {
    const lines: Line[] = [];
    expect(backup(o, lines)).toBe(true);
    expect(backups()).toEqual(['2026-12-04_0530']);
    const b = path.join(o.backupDir, '2026-12-04_0530');
    const copy = new DatabaseSync(path.join(b, 'sa7.db'), { readOnly: true });
    expect(copy.prepare("SELECT value FROM settings WHERE key = 'stream.conn_per_client'").get()).toEqual({ value: '6' });
    copy.close();
    expect(readFileSync(path.join(b, '.env'), 'utf8')).toBe('SA7_GRANT_SECRET=x\n');
    expect(readFileSync(path.join(b, 'data/maintenance.html'), 'utf8')).toBe('<p>صيانة</p>');
    expect(readFileSync(path.join(b, 'data/logos/1.png'), 'utf8')).toBe('png');
    expect(existsSync(path.join(b, 'live-encoders.json'))).toBe(false); // not on this server: skipped
    const m = JSON.parse(readFileSync(path.join(b, 'manifest.json'), 'utf8'));
    expect(m).toMatchObject({ createdAt: '2026-12-04T02:30:00.000Z', quickCheck: 'ok' });
    expect(m.schemaVersion).toBeGreaterThanOrEqual(6);
    expect(m.files.map((f: { path: string }) => f.path)).toEqual(['.env', 'data/libraries-added.json', 'data/logos/1.png', 'data/maintenance.html', 'sa7.db']);
    expect(m.files[0]).toEqual({ path: '.env', bytes: 19, sha256: createHash('sha256').update('SA7_GRANT_SECRET=x\n').digest('hex') });
    expect(m.files.find((f: { path: string }) => f.path === 'sa7.db').bytes).toBe(statSync(path.join(b, 'sa7.db')).size);
    expect(status(lines, 'database backup')).toMatchObject({ status: 'PASS' });
    expect(status(lines, 'database backup')?.detail).toContain('check ok');
  });

  it('live-encoders.json is copied when it exists', () => {
    write('portal/live-encoders.json', '{"channels":[]}');
    backup(o, []);
    expect(readFileSync(path.join(o.backupDir, '2026-12-04_0530/live-encoders.json'), 'utf8')).toBe('{"channels":[]}');
  });

  it('a second run in the same minute gets its own folder', () => {
    backup(o, []);
    backup(o, []);
    expect(backups()).toEqual(['2026-12-04_0530', '2026-12-04_0530-2']);
  });

  it('no drive: FAIL, nothing written anywhere, not even on another drive (ل2)', () => {
    const lines: Line[] = [];
    const asked: string[] = [];
    expect(backup({ ...o, driveReady: (d) => (asked.push(d), false) }, lines)).toBe(false);
    expect(asked).toEqual([path.parse(o.backupDir).root]);
    expect(lines).toEqual([{ status: 'FAIL', name: 'database backup', detail: `the drive ${path.parse(o.backupDir).root} is not there` }]);
    expect(existsSync(o.backupDir)).toBe(false);
  });

  it('not enough room: FAIL with the numbers, no folder left (ل2)', () => {
    const lines: Line[] = [];
    const db = statSync(o.dbFile).size;
    expect(backup({ ...o, freeBytes: () => 2 * db + SPARE_BYTES - 1 }, lines)).toBe(false);
    expect(lines[0]).toMatchObject({ status: 'FAIL', name: 'database backup' });
    expect(lines[0]?.detail).toMatch(/MB free on .* MB needed$/);
    expect(backups()).toEqual([]);
    expect(backup({ ...o, freeBytes: () => 2 * db + SPARE_BYTES }, [])).toBe(true);
  });

  it('a copy that fails: FAIL, and the half-written folder is removed', () => {
    const lines: Line[] = [];
    writeFileSync(o.dbFile, 'this is not a database, it is long enough to be read as one'.repeat(20));
    expect(backup(o, lines)).toBe(false);
    expect(lines[0]).toMatchObject({ status: 'FAIL', name: 'database backup' });
    expect(backups()).toEqual([]);
  });

  it('a copy SQLite does not find whole is refused: FAIL with its words, the folder removed', () => {
    const lines: Line[] = [];
    const checked: string[] = [];
    const bad = '*** in database main ***\nPage 5: btreeInitPage() returns error code 11';
    expect(backup({ ...o, checkCopy: (f) => (checked.push(f), bad) }, lines)).toBe(false);
    expect(checked).toEqual([path.join(o.backupDir, '2026-12-04_0530.partial', 'sa7.db')]);
    expect(lines).toEqual([{ status: 'FAIL', name: 'database backup', detail: `the copy failed its check: ${bad}` }]);
    expect(backups()).toEqual([]);
    expect(quickCheck(o.dbFile)).toBe('ok');
  });

  it('no database yet: nothing to copy, said so', () => {
    rmSync(o.dbFile);
    const lines: Line[] = [];
    expect(backup(o, lines)).toBe(false);
    expect(lines[0]).toMatchObject({ status: 'INFO' });
    expect(backups()).toEqual([]);
  });
});

describe('2. old backups (ل4)', () => {
  const seed = () => {
    for (const n of ['2026-11-03_0530', '2026-11-04_0530', '2026-11-04_0530-2', '2026-12-03_0530', '2026-12-03_0530.partial', '2026-12-04_0100.partial', 'notes', '2026-10-01_0530.old'])
      write(`F/Sa7Backup/${n}/sa7.db`);
    write('F/Sa7Backup/2026-10-01_0530', 'a file, not a folder');
  };

  it('after a whole backup: folders older than 30 days and yesterday\'s half-written ones go, nothing else', () => {
    seed();
    const r = runUpkeep(o);
    expect(backups()).toEqual(['2026-10-01_0530', '2026-10-01_0530.old', '2026-11-04_0530', '2026-11-04_0530-2', '2026-12-03_0530', '2026-12-04_0100.partial', '2026-12-04_0530', 'notes']);
    expect(status(r.lines, 'old backups')?.detail).toBe('2 removed, 4 kept (from 2026-11-04)');
  });

  it('when today\'s backup failed nothing is removed', () => {
    seed();
    const before = backups();
    const r = runUpkeep({ ...o, freeBytes: () => 0 });
    expect(backups()).toEqual(before);
    expect(r.result).toBe('FAILED');
    expect(status(r.lines, 'old backups')).toBeUndefined();
  });
});

describe('3. nginx logs (ل5)', () => {
  it('both logs renamed with the date, nginx reopens them; empty ones stay', () => {
    write('portal/nginx/logs/access.log', 'line\n');
    write('portal/nginx/logs/error.log', '');
    write('portal/nginx/logs/nginx.pid', '1234');
    const lines: Line[] = [];
    rotateLogs(o, lines);
    expect(logs()).toEqual(['access.log-2026-12-04', 'error.log', 'nginx.pid']);
    expect(reopened).toBe(1);
    expect(lines).toEqual([{ status: 'PASS', name: 'nginx logs turned', detail: 'access.log-2026-12-04' }]);
  });

  it('a second turn the same day gets -2', () => {
    write('portal/nginx/logs/access.log-2026-12-04', 'old\n');
    write('portal/nginx/logs/access.log', 'new\n');
    write('portal/nginx/logs/error.log', 'e\n');
    rotateLogs(o, []);
    expect(logs()).toEqual(['access.log-2026-12-04', 'access.log-2026-12-04-2', 'error.log-2026-12-04']);
  });

  it('nothing written: no rename, no reopen', () => {
    const lines: Line[] = [];
    rotateLogs(o, lines);
    expect(reopened).toBe(0);
    expect(lines).toEqual([{ status: 'INFO', name: 'nginx logs', detail: 'empty: nothing to turn' }]);
  });

  it('nginx does not answer: the names are put back (it still writes into them), WARN', () => {
    reopenCode = 1;
    write('portal/nginx/logs/access.log', 'a\n');
    write('portal/nginx/logs/error.log', 'e\n');
    const lines: Line[] = [];
    rotateLogs(o, lines);
    expect(logs()).toEqual(['access.log', 'error.log']);
    expect(lines[0]).toMatchObject({ status: 'WARN', name: 'nginx logs' });
    expect(lines[0]?.detail).toContain('OpenEvent');
    expect(lines[0]?.detail).toContain('names put back');
  });

  it('turned logs older than 30 days are deleted; other files are not', () => {
    for (const n of ['access.log-2026-11-03', 'error.log-2026-11-03-2', 'access.log-2026-11-04', 'error.log-2026-11-04', 'access.log.1', 'access.log-old', 'other.log-2026-01-01', 'error.log-2026-11-01.bak'])
      write(`portal/nginx/logs/${n}`);
    const lines: Line[] = [];
    rotateLogs(o, lines);
    expect(logs()).toEqual(['access.log-2026-11-04', 'access.log-old', 'access.log.1', 'error.log-2026-11-01.bak', 'error.log-2026-11-04', 'other.log-2026-01-01']);
    expect(status(lines, 'old nginx logs')?.detail).toBe('2 removed (before 2026-11-04)');
  });

  it('no logs folder: WARN', () => {
    rmSync(path.join(o.nginxDir, 'logs'), { recursive: true });
    const lines: Line[] = [];
    rotateLogs(o, lines);
    expect(lines[0]).toMatchObject({ status: 'WARN', name: 'nginx logs' });
  });
});

describe('4. the whole run', () => {
  it('OK; the upkeep\'s own logs older than 30 days go', () => {
    write('portal/nginx/logs/access.log', 'a\n');
    for (const n of ['2026-11-03.log', '2026-11-04.log', '2026-12-04.log', 'notes.txt']) write(`portal/logs/maintenance/${n}`);
    const r = runUpkeep(o);
    expect(r.result).toBe('OK');
    expect(r.lines.map((l) => [l.status, l.name])).toEqual([
      ['PASS', 'database backup'],
      ['INFO', 'old backups'],
      ['PASS', 'nginx logs turned'],
      ['INFO', 'old upkeep logs'],
    ]);
    expect(readdirSync(path.join(o.logsDir, 'maintenance')).sort()).toEqual(['2026-11-04.log', '2026-12-04.log', 'notes.txt']);
  });

  it('WARN when only the logs could not turn', () => {
    reopenCode = 1;
    write('portal/nginx/logs/access.log', 'a\n');
    expect(runUpkeep(o).result).toBe('WARN');
  });
});

describe('5. the status for /admin (ل8, as the owner changed it)', () => {
  const H = 3600_000;
  const data = () => path.join(o.root, 'data');
  const read = () => JSON.parse(readFileSync(path.join(data(), STATUS_FILE), 'utf8'));

  it('a run writes when, how, the last whole backup and its folder; a failed one keeps the last success', () => {
    const r = runUpkeep(o);
    writeStatus(data(), NOW, r.result, r.lines);
    expect(read()).toEqual({ lastRunAt: '2026-12-04T02:30:00.000Z', lastResult: 'OK', lastOkAt: '2026-12-04T02:30:00.000Z', lastBackup: path.join(o.backupDir, '2026-12-04_0530'), lastError: null });
    const next = NOW + 24 * H;
    const f = runUpkeep({ ...o, nowMs: next, freeBytes: () => 0 });
    writeStatus(data(), next, f.result, f.lines);
    expect(read()).toMatchObject({ lastRunAt: '2026-12-05T02:30:00.000Z', lastResult: 'FAILED', lastOkAt: '2026-12-04T02:30:00.000Z', lastBackup: path.join(o.backupDir, '2026-12-04_0530') });
    expect(read().lastError).toMatch(/^database backup: .* MB free on .* MB needed$/);
    expect(readdirSync(data()).filter((n) => n.startsWith(STATUS_FILE))).toEqual([STATUS_FILE]); // no .tmp left
  });

  it('a WARN from the logs alone is still a whole backup', () => {
    reopenCode = 1;
    write('portal/nginx/logs/access.log', 'a\n');
    const r = runUpkeep(o);
    expect(writeStatus(data(), NOW, r.result, r.lines)).toMatchObject({ lastResult: 'WARN', lastOkAt: '2026-12-04T02:30:00.000Z', lastError: null });
  });

  it('the alert: none for 48 hours after a whole backup, then the last success and the last error', () => {
    const r = runUpkeep(o);
    writeStatus(data(), NOW, r.result, r.lines);
    expect(backupAlert(data(), NOW + BACKUP_LATE_MS)).toBeNull();
    const f = runUpkeep({ ...o, nowMs: NOW + 47 * H, freeBytes: () => 0 });
    writeStatus(data(), NOW + 47 * H, f.result, f.lines);
    expect(backupAlert(data(), NOW + BACKUP_LATE_MS)).toBeNull();
    expect(backupAlert(data(), NOW + BACKUP_LATE_MS + 1)).toEqual({ lastOkAt: '2026-12-04T02:30:00.000Z', lastRunAt: '2026-12-06T01:30:00.000Z', lastError: read().lastError });
  });

  it('never run: an alert with nothing known; a file nobody can read: said so', () => {
    expect(backupAlert(data(), NOW)).toEqual({ lastOkAt: null, lastRunAt: null, lastError: null });
    writeFileSync(path.join(data(), STATUS_FILE), '{ not json');
    expect(backupAlert(data(), NOW)).toEqual({ lastOkAt: null, lastRunAt: null, lastError: `${STATUS_FILE} cannot be read` });
    // and the next run writes it anew
    const r = runUpkeep(o);
    writeStatus(data(), NOW, r.result, r.lines);
    expect(backupAlert(data(), NOW)).toBeNull();
  });

  it('a run that never backed up (no database yet): no success to show', () => {
    rmSync(o.dbFile);
    const r = runUpkeep(o);
    writeStatus(data(), NOW, r.result, r.lines);
    expect(backupAlert(data(), NOW)).toEqual({ lastOkAt: null, lastRunAt: '2026-12-04T02:30:00.000Z', lastError: null });
  });

  it('GET /api/admin/me carries it: backup null while recent, the alert when late', async () => {
    const db = openDatabase(':memory:');
    migrate(db);
    setPassword(db, 'fares', 'a-long-password-1', NOW);
    let clock = NOW;
    const app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => clock, backupAlert: () => backupAlert(data(), clock) } });
    // signed in again each time: two days later the session has ended
    const me = async () => {
      const login = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: 'a-long-password-1' } });
      const cookie = String(login.headers['set-cookie']).split(';')[0] as string;
      return (await app.inject({ url: '/api/admin/me', remoteAddress: '127.0.0.1', headers: { cookie } })).json() as { backup: unknown };
    };
    expect((await me()).backup).toEqual({ lastOkAt: null, lastRunAt: null, lastError: null });
    const r = runUpkeep(o);
    writeStatus(data(), NOW, r.result, r.lines);
    expect((await me()).backup).toBeNull();
    clock = NOW + BACKUP_LATE_MS + 60_000;
    expect((await me()).backup).toMatchObject({ lastOkAt: '2026-12-04T02:30:00.000Z' });
    await app.close();
    // a backend without the reader (tests, development): null
    const plain = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => clock } });
    const c2 = String((await plain.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: 'a-long-password-1' } })).headers['set-cookie']).split(';')[0] as string;
    expect(((await plain.inject({ url: '/api/admin/me', remoteAddress: '127.0.0.1', headers: { cookie: c2 } })).json() as { backup: unknown }).backup).toBeNull();
    await plain.close();
    db.close();
  });
});
