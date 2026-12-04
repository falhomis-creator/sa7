// Decision ظ (owner, 2026-12-04) — Jellyfin's data in the daily upkeep (upkeep/jellyfin.ts):
// its databases and settings inside the day's backup folder, and the weekly mirror of metadata\.
// "Jellyfin" here is a folder shaped like C:\ProgramData\Jellyfin\Server with a database in WAL
// mode that another connection holds open, as the running server does.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { backup, pruneBackups, quickCheck, runUpkeep, SPARE_BYTES, type Line, type UpkeepOptions } from '../../src/upkeep/daily.js';
import {
  BIG_FILE_BYTES, MIRROR_BUDGET_MS, MIRROR_EVERY_MS, MIRROR_MARK, MIRROR_NAME, backupJellyfin, jellyfinNeed, mirrorMetadata, type MirrorOptions,
} from '../../src/upkeep/jellyfin.js';
import { BACKUP_LATE_MS, backupAlert, writeStatus } from '../../src/upkeep/status.js';

const NOW = Date.parse('2026-12-05T02:30:00Z');
let dir: string;
let jf: string;
let live: DatabaseSync;
let o: UpkeepOptions;

const put = (rel: string, text = 'x'): string => {
  const file = path.join(jf, rel);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};
const tree = (root: string, rel = ''): string[] =>
  existsSync(path.join(root, rel))
    ? readdirSync(path.join(root, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? tree(root, path.join(rel, e.name)) : [path.join(rel, e.name).replace(/\\/g, '/')])).sort()
    : [];
const line = (lines: Line[], name: string): Line | undefined => lines.find((l) => l.name === name);
const day = (): string => path.join(o.backupDir, readdirSync(o.backupDir).find((n) => /^\d{4}-/.test(n)) as string);

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'sa7-upkeep-jf-'));
  for (const d of ['portal/data', 'portal/nginx/logs', 'portal/logs', 'F']) mkdirSync(path.join(dir, d), { recursive: true });
  const db = openDatabase(path.join(dir, 'portal/data/sa7.db'));
  migrate(db);
  db.close();
  jf = path.join(dir, 'Jellyfin', 'Server');
  mkdirSync(path.join(jf, 'data'), { recursive: true });
  // the running server: WAL mode, the connection kept open, the last rows still in the -wal file
  live = new DatabaseSync(path.join(jf, 'data', 'jellyfin.db'));
  live.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0; CREATE TABLE BaseItems (Id TEXT PRIMARY KEY, Path TEXT)');
  live.exec("INSERT INTO BaseItems VALUES ('a', '\\\\nas\\s\\1.mp4'), ('b', '\\\\nas\\s\\2.mp4')");
  put('data/splashscreen.png', 'png');
  put('data/ScheduledTasks/x.json', '{}');
  put('config/system.xml', '<ServerConfiguration />');
  put('root/default/تركي/options.xml', '<LibraryOptions />');
  put('plugins/configurations/a.xml', '<a />');
  put('cache/images/1.jpg', 'never');
  put('log/log_20261205.log', 'never');
  put('metadata/library/aa/poster.jpg', 'poster-1');
  put('metadata/library/bb/backdrop.jpg', 'backdrop');
  put('metadata/People/ا/اسم/folder.jpg', 'face');
  o = {
    root: path.join(dir, 'portal'),
    dbFile: path.join(dir, 'portal/data/sa7.db'),
    backupDir: path.join(dir, 'F/Sa7Backup'),
    nginxDir: path.join(dir, 'portal/nginx'),
    logsDir: path.join(dir, 'portal/logs'),
    keepDays: 30,
    nowMs: NOW,
    reopen: () => ({ code: 0, output: '' }),
    freeBytes: () => 10 * 1024 ** 3,
    jellyfinDir: jf,
  };
});
afterEach(() => {
  if (live.isOpen) live.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("1. Jellyfin's databases and settings in the day's folder", () => {
  it('a whole copy of the database taken while the server holds it, the small files beside it, config, root and plugins; never the cache, the log, the metadata or the journals', () => {
    expect(readdirSync(path.join(jf, 'data'))).toContain('jellyfin.db-wal');
    const lines: Line[] = [];
    expect(backup(o, lines)).toBe(true);
    expect(tree(path.join(day(), 'jellyfin'))).toEqual([
      'config/system.xml', 'data/ScheduledTasks/x.json', 'data/jellyfin.db', 'data/splashscreen.png', 'plugins/configurations/a.xml', 'root/default/تركي/options.xml',
    ]);
    // the copy opens alone and holds the rows that were still in the -wal file
    const copy = new DatabaseSync(path.join(day(), 'jellyfin/data/jellyfin.db'), { readOnly: true });
    expect(copy.prepare('SELECT Id FROM BaseItems ORDER BY Id').all()).toEqual([{ Id: 'a' }, { Id: 'b' }]);
    copy.close();
    expect(line(lines, 'jellyfin backup')).toMatchObject({ status: 'PASS' });
    expect(line(lines, 'jellyfin backup')?.detail).toMatch(/^jellyfin\.db \d+\.\d MB \(check ok\), 1 other file\(s\) of data, config \+ root \+ plugins$/);
    expect(line(lines, 'database backup')).toMatchObject({ status: 'PASS' });
    // one manifest for the day, Jellyfin's files in it
    const manifest = JSON.parse(readFileSync(path.join(day(), 'manifest.json'), 'utf8')) as { files: { path: string }[] };
    expect(manifest.files.map((f) => f.path)).toContain('jellyfin/data/jellyfin.db');
    // the server's own folder is as it was: nothing written, nothing removed, and it still works
    live.exec("INSERT INTO BaseItems VALUES ('c', 'x')");
    expect(tree(jf).filter((f) => !f.startsWith('data/jellyfin.db'))).toHaveLength(10);
  });

  it('every database of the folder is copied the same way (an older Jellyfin has library.db too); a big file beside them is left out and named', () => {
    const other = new DatabaseSync(path.join(jf, 'data', 'library.db'));
    other.exec('CREATE TABLE t (x); INSERT INTO t VALUES (1)');
    other.close();
    writeFileSync(path.join(jf, 'data', 'huge.bin'), Buffer.alloc(BIG_FILE_BYTES + 1));
    writeFileSync(path.join(jf, 'data', 'edge.bin'), Buffer.alloc(BIG_FILE_BYTES));
    const lines: Line[] = [];
    mkdirSync(path.join(dir, 'out'));
    expect(backupJellyfin(jf, path.join(dir, 'out'), quickCheck, lines)).toBe(true);
    expect(tree(path.join(dir, 'out/jellyfin/data'))).toEqual(['ScheduledTasks/x.json', 'edge.bin', 'jellyfin.db', 'library.db', 'splashscreen.png']);
    expect(lines[0]?.detail).toContain('2 other file(s) of data');
    expect(lines[0]?.detail).toMatch(/; left out as too big: huge\.bin$/);
    expect(lines[0]?.detail).toMatch(/^jellyfin\.db [\d.]+ MB, library\.db [\d.]+ MB \(check ok\)/);
  });

  it('a settings folder that this Jellyfin does not have is passed over', () => {
    rmSync(path.join(jf, 'plugins'), { recursive: true });
    const lines: Line[] = [];
    mkdirSync(path.join(dir, 'out'));
    expect(backupJellyfin(jf, path.join(dir, 'out'), quickCheck, lines)).toBe(true);
    expect(lines[0]?.detail).toMatch(/, config \+ root$/);
    expect(readdirSync(path.join(dir, 'out/jellyfin')).sort()).toEqual(['config', 'data', 'root']);
  });

  it("when Jellyfin's copy fails the portal's backup of the day is kept, without a half jellyfin folder, and the line says why", () => {
    const lines: Line[] = [];
    const check = (file: string): string => (file.includes('jellyfin') ? '*** in database main ***\nPage 7: btreeInitPage() returns error code 11' : quickCheck(file));
    expect(backup({ ...o, checkCopy: check }, lines)).toBe(true);
    expect(line(lines, 'jellyfin backup')).toEqual({ status: 'FAIL', name: 'jellyfin backup', detail: expect.stringContaining('the copy of jellyfin.db failed its check: *** in database main ***') });
    expect(line(lines, 'database backup')).toMatchObject({ status: 'PASS' });
    expect(existsSync(path.join(day(), 'sa7.db'))).toBe(true);
    expect(existsSync(path.join(day(), 'jellyfin'))).toBe(false);
    expect((JSON.parse(readFileSync(path.join(day(), 'manifest.json'), 'utf8')) as { files: { path: string }[] }).files.some((f) => f.path.startsWith('jellyfin'))).toBe(false);
    expect(runUpkeep({ ...o, checkCopy: check, nowMs: NOW + 60_000 }).result).toBe('FAILED');
  });

  it('a folder that is not Jellyfin\'s data folder, or one with no database: FAIL with the place', () => {
    const lines: Line[] = [];
    mkdirSync(path.join(dir, 'out'));
    expect(backupJellyfin(path.join(dir, 'nowhere'), path.join(dir, 'out'), quickCheck, lines)).toBe(false);
    expect(lines[0]).toMatchObject({ status: 'FAIL', detail: expect.stringContaining(`${path.join(dir, 'nowhere', 'data')} is not there`) });
    live.close();
    for (const f of readdirSync(path.join(jf, 'data'))) if (f.startsWith('jellyfin.db')) rmSync(path.join(jf, 'data', f));
    expect(backupJellyfin(jf, path.join(dir, 'out'), quickCheck, lines)).toBe(false);
    expect(lines[1]?.detail).toBe(`no database (*.db) in ${path.join(jf, 'data')}`);
    expect(existsSync(path.join(dir, 'out/jellyfin'))).toBe(false);
  });

  it('the room it needs is counted before anything is written: the databases and their journals', () => {
    const need = jellyfinNeed(jf);
    expect(need).toBe(readdirSync(path.join(jf, 'data')).filter((n) => n.startsWith('jellyfin.db')).reduce((n, f) => n + statSync(path.join(jf, 'data', f)).size, 0));
    expect(need).toBeGreaterThan(statSync(path.join(jf, 'data', 'jellyfin.db')).size); // the -wal counts
    expect(jellyfinNeed(path.join(dir, 'nowhere'))).toBe(0);
    const portal = 2 * statSync(o.dbFile).size + SPARE_BYTES;
    const lines: Line[] = [];
    expect(backup({ ...o, freeBytes: () => portal + need - 1 }, lines)).toBe(false);
    expect(lines[0]).toMatchObject({ status: 'FAIL', name: 'database backup' });
    expect(backup({ ...o, freeBytes: () => portal + need }, [])).toBe(true);
  });

  it('without a Jellyfin folder the backup is as it was', () => {
    const lines: Line[] = [];
    expect(backup({ ...o, jellyfinDir: null }, lines)).toBe(true);
    expect(lines.map((l) => l.name)).toEqual(['database backup']);
    expect(existsSync(path.join(day(), 'jellyfin'))).toBe(false);
  });

  it("it is kept as long as the day's folder: thirty days, then it goes with it", () => {
    backup({ ...o, nowMs: NOW - 31 * 86_400_000 }, []);
    backup(o, []);
    expect(readdirSync(o.backupDir).filter((n) => /^\d{4}-/.test(n))).toEqual(['2026-11-04_0530', '2026-12-05_0530']);
    pruneBackups(o, []);
    expect(readdirSync(o.backupDir).filter((n) => /^\d{4}-/.test(n))).toEqual(['2026-12-05_0530']);
  });
});

describe('the alert of /admin counts a day whose copy of Jellyfin failed as a day without a backup', () => {
  const pass: Line = { status: 'PASS', name: 'database backup', detail: 'x', path: 'F:\\Sa7Backup\\2026-12-05_0530' };
  it('two such days: the alert, with the reason', () => {
    const data = path.join(dir, 'portal/data');
    writeStatus(data, NOW, 'OK', [pass, { status: 'PASS', name: 'jellyfin backup', detail: 'ok' }]);
    expect(backupAlert(data, NOW + BACKUP_LATE_MS)).toBeNull();
    const failed: Line = { status: 'FAIL', name: 'jellyfin backup', detail: 'the copy of jellyfin.db failed its check: x' };
    const s = writeStatus(data, NOW + 86_400_000, 'FAILED', [failed, pass]);
    expect(s).toMatchObject({ lastOkAt: new Date(NOW).toISOString(), lastBackup: 'F:\\Sa7Backup\\2026-12-05_0530', lastError: 'jellyfin backup: the copy of jellyfin.db failed its check: x' });
    expect(backupAlert(data, NOW + BACKUP_LATE_MS)).toBeNull();
    expect(backupAlert(data, NOW + BACKUP_LATE_MS + 1)).toMatchObject({ lastOkAt: new Date(NOW).toISOString(), lastError: expect.stringContaining('jellyfin backup') });
  });
  it('a WARN about Jellyfin, or no Jellyfin at all, is still a whole backup', () => {
    const data = path.join(dir, 'portal/data');
    expect(writeStatus(data, NOW, 'WARN', [pass, { status: 'WARN', name: 'jellyfin backup', detail: 'x' }]).lastOkAt).toBe(new Date(NOW).toISOString());
    expect(writeStatus(data, NOW + 1000, 'OK', [pass, { status: 'INFO', name: 'jellyfin backup', detail: 'none' }]).lastOkAt).toBe(new Date(NOW + 1000).toISOString());
    expect(writeStatus(data, NOW + 2000, 'FAILED', [pass, { status: 'FAIL', name: 'jellyfin metadata mirror', detail: 'x' }]).lastOkAt).toBe(new Date(NOW + 2000).toISOString());
  });
});

describe('2. the weekly mirror of metadata', () => {
  let m: MirrorOptions;
  const mirror = (): string => path.join(o.backupDir, MIRROR_NAME);
  const mark = (): string => path.join(o.backupDir, `${MIRROR_NAME}${MIRROR_MARK}`);
  const run = (more: Partial<MirrorOptions> = {}): Line => {
    const lines: Line[] = [];
    mirrorMetadata({ ...m, ...more }, lines);
    expect(lines).toHaveLength(1);
    return lines[0] as Line;
  };
  beforeEach(() => {
    mkdirSync(o.backupDir, { recursive: true });
    m = { jellyfinDir: jf, backupDir: o.backupDir, nowMs: NOW };
  });

  it('the first one copies everything, with each file\'s time, and writes when it finished', () => {
    const old = new Date('2026-11-01T10:00:00Z');
    utimesSync(path.join(jf, 'metadata/library/aa/poster.jpg'), old, old);
    const l = run();
    expect(l).toMatchObject({ status: 'PASS', name: 'jellyfin metadata mirror', path: mirror() });
    expect(l.detail).toBe(`${mirror()}: 3 file(s) copied (0.0 MB), 0 already the same, 0 removed from the mirror`);
    expect(tree(mirror())).toEqual(tree(path.join(jf, 'metadata')));
    expect(readFileSync(path.join(mirror(), 'People/ا/اسم/folder.jpg'), 'utf8')).toBe('face');
    expect(statSync(path.join(mirror(), 'library/aa/poster.jpg')).mtimeMs).toBe(old.getTime());
    expect(readFileSync(mark(), 'utf8').trim()).toBe(new Date(NOW).toISOString());
    // only the mirror and its mark are written in the backup folder; Jellyfin's folder is as it was
    expect(readdirSync(o.backupDir).sort()).toEqual([MIRROR_NAME, `${MIRROR_NAME}${MIRROR_MARK}`]);
    expect(tree(path.join(jf, 'metadata'))).toHaveLength(3);
  });

  it('done once a week: the next days say so and touch nothing; after a week only what changed is copied, and what Jellyfin dropped leaves the mirror', () => {
    run();
    put('metadata/library/cc/new.jpg', 'new');
    const soon = run({ nowMs: NOW + MIRROR_EVERY_MS - 1 });
    expect(soon).toEqual({ status: 'INFO', name: 'jellyfin metadata mirror', detail: `up to date since ${new Date(NOW).toISOString()}: done once a week` });
    expect(existsSync(path.join(mirror(), 'library/cc/new.jpg'))).toBe(false);

    put('metadata/library/aa/poster.jpg', 'poster-2-longer'); // another size
    const later = new Date(Date.now() + 60_000);
    put('metadata/library/bb/backdrop.jpg', 'BACKDROP'); // the same size, a newer time
    utimesSync(path.join(jf, 'metadata/library/bb/backdrop.jpg'), later, later);
    rmSync(path.join(jf, 'metadata/People'), { recursive: true });
    writeFileSync(path.join(mirror(), 'library/aa/stray.tmp'), 'left by something else');
    const l = run({ nowMs: NOW + MIRROR_EVERY_MS });
    expect(l.detail).toBe(`${mirror()}: 3 file(s) copied (0.0 MB), 0 already the same, 2 removed from the mirror`);
    expect(tree(mirror())).toEqual(['library/aa/poster.jpg', 'library/bb/backdrop.jpg', 'library/cc/new.jpg']);
    expect(readFileSync(path.join(mirror(), 'library/aa/poster.jpg'), 'utf8')).toBe('poster-2-longer');
    expect(readFileSync(path.join(mirror(), 'library/bb/backdrop.jpg'), 'utf8')).toBe('BACKDROP');
    expect(readFileSync(mark(), 'utf8').trim()).toBe(new Date(NOW + MIRROR_EVERY_MS).toISOString());
    // nothing to do: every file is seen to be the same
    expect(run({ nowMs: NOW + 3 * MIRROR_EVERY_MS }).detail).toBe(`${mirror()}: 0 file(s) copied (0.0 MB), 3 already the same, 0 removed from the mirror`);
  });

  it('time that runs out deep inside the last folder is still "not finished": nothing says the mirror is whole', () => {
    rmSync(path.join(jf, 'metadata'), { recursive: true });
    put('metadata/only/deep/a.jpg');
    put('metadata/only/deep/b.jpg');
    let t = 0;
    // the clock is asked once at the start and once per folder or file: only, deep, the first file, then the second
    const l = run({ clock: () => (t += 10), budgetMs: 40 });
    expect(l.status).toBe('WARN');
    expect(l.detail).toContain('1 file(s) copied');
    expect(existsSync(mark())).toBe(false);
    expect(MIRROR_EVERY_MS).toBe(6.5 * 24 * 3600_000);
  });

  it('--force does it now', () => {
    run();
    put('metadata/library/cc/new.jpg', 'new');
    expect(run({ nowMs: NOW + 1000, force: true }).status).toBe('PASS');
    expect(existsSync(path.join(mirror(), 'library/cc/new.jpg'))).toBe(true);
  });

  it('the time budget: it stops by itself, says how far it got, does not write that it finished, and the next run goes on', () => {
    let t = 0;
    const first = run({ clock: () => (t += 10), budgetMs: 35 });
    expect(first.status).toBe('WARN');
    expect(first.detail).toMatch(/^not finished in its 0 minutes: \d file\(s\) copied \(0\.0 MB\), 0 already the same, 0 removed from the mirror\. It goes on at the next run$/);
    expect(existsSync(mark())).toBe(false);
    expect(tree(mirror()).length).toBeLessThan(3);
    const second = run({ nowMs: NOW + 86_400_000 });
    expect(second.status).toBe('PASS');
    expect(tree(mirror())).toEqual(tree(path.join(jf, 'metadata')));
    expect(MIRROR_BUDGET_MS).toBe(90 * 60_000);
  });

  it('a file where a folder was, and a folder where a file was', () => {
    run();
    rmSync(path.join(jf, 'metadata/library/aa'), { recursive: true });
    put('metadata/library/aa', 'now a file');
    rmSync(path.join(jf, 'metadata/library/bb/backdrop.jpg'));
    put('metadata/library/bb/backdrop.jpg/inside.jpg', 'now a folder');
    expect(run({ force: true }).status).toBe('PASS');
    expect(tree(mirror())).toEqual(tree(path.join(jf, 'metadata')));
    expect(readFileSync(path.join(mirror(), 'library/aa'), 'utf8')).toBe('now a file');
  });

  it('no metadata folder, or no backup drive: FAIL, nothing written', () => {
    expect(run({ jellyfinDir: path.join(dir, 'nowhere') })).toEqual({ status: 'FAIL', name: 'jellyfin metadata mirror', detail: `${path.join(dir, 'nowhere', 'metadata')} is not there` });
    expect(run({ driveReady: () => false }).detail).toMatch(/^the drive .+ is not there$/);
    expect(readdirSync(o.backupDir)).toEqual([]);
  });

  it('the daily folders of the backup are not the mirror\'s to remove, and the mirror is not a daily folder to prune', () => {
    backup({ ...o, jellyfinDir: null }, []);
    run();
    expect(readdirSync(o.backupDir).sort()).toEqual(['2026-12-05_0530', MIRROR_NAME, `${MIRROR_NAME}${MIRROR_MARK}`].sort());
    // a year later the day's folder is too old and goes; the mirror and its mark are not daily folders
    backup({ ...o, jellyfinDir: null, nowMs: NOW + 400 * 86_400_000 }, []);
    pruneBackups({ ...o, nowMs: NOW + 400 * 86_400_000 }, []);
    expect(readdirSync(o.backupDir).sort()).toEqual(['2028-01-09_0530', MIRROR_NAME, `${MIRROR_NAME}${MIRROR_MARK}`].sort());
  });
});
