// T137.2 — decision ق-14 (FR-1619; data-model.md "020_folders"; contract 6.13): the picture of the
// NAS's folders. A NAS in memory: each folder's listing, a folder that does not answer, a clock that
// moves with every listing.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { nightlyCleanup } from '../../src/db/housekeeping.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { deleteOldTreeRows, fileClass, FOLDER_LIMITS, INCOMPLETE_EXT, NasTreeReader, readTreeSettings, UNSUPPORTED_EXT, type TreeOutcome } from '../../src/nas/tree.js';
import type { DirEntry } from '../../src/nas/watch.js';

const ROOT = '//nas';
type Tree = Record<string, string[] | 'fail'>;

let db: Db;
let clock: number;
let fs: Tree;
let listed: string[];
let libraries: { Name: string; Locations: string[] }[] | 'fail' | null;
let busy: string | null;
/** How far the clock moves with each listing. */
let tick = 1000;
const list = async (p: string): Promise<DirEntry[]> => {
  clock += tick;
  listed.push(p);
  await Promise.resolve();
  const e = fs[p];
  if (e === undefined) throw Object.assign(new Error('no such folder'), { code: 'ENOENT' });
  if (e === 'fail') throw Object.assign(new Error('no answer'), { code: 'ETIMEDOUT' });
  return e.map((n) => (n.endsWith('/') ? { name: n.slice(0, -1), dir: true } : { name: n, dir: false }));
};
const reader = () =>
  new NasTreeReader({
    db,
    jf: {
      get hasAdminKey() {
        return libraries !== null;
      },
      virtualFolders: async () => {
        if (libraries === 'fail') throw new Error('HTTP 500');
        return libraries ?? [];
      },
    },
    nasRoot: ROOT,
    sep: '/',
    list,
    now: () => clock,
    busy: () => busy,
  });
const run = async (r = reader(), folder: string | null = null): Promise<TreeOutcome> => {
  const s = r.start(folder ? 'folder' : 'admin', folder);
  if (!s) throw new Error('did not start');
  return s.done;
};
const rows = () =>
  db.prepare('SELECT path_key AS k, status, media_here AS m, audio_here AS a, other_here AS o, dirs_here AS d, media_total AS t, libraries AS l, is_location AS loc, gone_at IS NOT NULL AS gone FROM nas_tree ORDER BY path_key').all() as {
    k: string; status: string; m: number; a: number; o: number; d: number; t: number; l: string | null; loc: number; gone: number;
  }[];
const row = (k: string) => rows().find((r) => r.k === k);
const setting = (key: string, value: unknown) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));

beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db);
  clock = Date.UTC(2026, 11, 12, 1, 0, 0);
  listed = [];
  busy = null;
  tick = 1000;
  libraries = [{ Name: 'المسرحيات', Locations: ['\\\\192.168.50.233\\sa7-02\\SA7\\المسرحيات'] }, { Name: 'قصائد', Locations: ['\\\\nas\\SA7-03\\قصائد'] }, { Name: 'قصائد (مرئيات)', Locations: ['//nas/sa7-03/قصائد'] }];
  setting('nas.watch_shares', ['sa7-02', 'sa7-03']);
  fs = {
    '//nas/sa7-02': ['SA7/', 'NVR/', '@Recycle/', '.streams/', 'readme.txt'],
    '//nas/sa7-02/SA7': ['المسرحيات/', 'أفلام/'],
    '//nas/sa7-02/SA7/المسرحيات': ['مدرسة المشاغبين/', 'الواد سيد الشغال.mp4', 'poster.jpg'],
    '//nas/sa7-02/SA7/المسرحيات/مدرسة المشاغبين': ['1.mp4', '2.MKV', '3.mp4.part', 'a.srt', 'b.rmv'],
    '//nas/sa7-02/SA7/أفلام': ['x.avi', 'y.dat'],
    '//nas/sa7-02/NVR': ['cam.mp4'],
    '//nas/sa7-03': ['قصائد/', 'قصائد قديمة/'],
    '//nas/sa7-03/قصائد قديمة': [],
    '//nas/sa7-03/قصائد': ['1.mp3', '2.mp3', 'clip.mp4', 'old.wma'],
  };
});
afterEach(() => db.close());

describe('what a file is', () => {
  it('the same lists as the full audit (deploy/verify/lib/audit-core.mjs)', async () => {
    const audit = (await import(pathToFileURL(path.resolve(import.meta.dirname, '../../../deploy/verify/lib/audit-core.mjs')).href)) as { UNSUPPORTED_EXT: Set<string>; INCOMPLETE_EXT: Set<string> };
    expect([...UNSUPPORTED_EXT].sort()).toEqual([...audit.UNSUPPORTED_EXT].sort());
    expect([...INCOMPLETE_EXT].sort()).toEqual([...audit.INCOMPLETE_EXT].sort());
  });
  it.each([
    ['a.mp4', { kind: 'media', audio: false }],
    ['a.MP3', { kind: 'media', audio: true }],
    ['a.mka', { kind: 'media', audio: true }],
    ['a.3gp', { kind: 'media', audio: false }],
    ['a.dat', { kind: 'other' }],
    ['a.mp4.part', { kind: 'other' }],
    ['a.srt', null],
    ['a.iso', null],
    ['noext', null],
  ])('%s', (name, c) => {
    expect(fileClass(name)).toEqual(c);
  });
});

describe('the whole picture', () => {
  it('every folder with what it holds and what is under it; the names left out are written and not entered; the NAS\'s own are not written; the libraries each lies in', async () => {
    const r = await run();
    expect(r).toMatchObject({ status: 'ok', foldersRead: 8, unreadable: 0, sharesDone: ['sa7-02', 'sa7-03'], message: null });
    expect(rows()).toEqual([
      { k: 'sa7-02', status: 'listed', m: 0, a: 0, o: 0, d: 2, t: 4, l: null, loc: 0, gone: 0 },
      { k: 'sa7-02/nvr', status: 'ignored', m: 0, a: 0, o: 0, d: 0, t: 0, l: null, loc: 0, gone: 0 },
      { k: 'sa7-02/sa7', status: 'listed', m: 0, a: 0, o: 0, d: 2, t: 4, l: null, loc: 0, gone: 0 },
      { k: 'sa7-02/sa7/أفلام', status: 'listed', m: 1, a: 0, o: 1, d: 0, t: 1, l: null, loc: 0, gone: 0 },
      { k: 'sa7-02/sa7/المسرحيات', status: 'listed', m: 1, a: 0, o: 0, d: 1, t: 3, l: '["المسرحيات"]', loc: 1, gone: 0 },
      { k: 'sa7-02/sa7/المسرحيات/مدرسة المشاغبين', status: 'listed', m: 2, a: 0, o: 2, d: 0, t: 2, l: '["المسرحيات"]', loc: 0, gone: 0 },
      { k: 'sa7-03', status: 'listed', m: 0, a: 0, o: 0, d: 2, t: 4, l: null, loc: 0, gone: 0 },
      { k: 'sa7-03/قصائد', status: 'listed', m: 4, a: 3, o: 0, d: 0, t: 4, l: '["قصائد","قصائد (مرئيات)"]', loc: 1, gone: 0 },
      // a folder whose name starts with a library's folder's name is not in it
      { k: 'sa7-03/قصائد قديمة', status: 'listed', m: 0, a: 0, o: 0, d: 0, t: 0, l: null, loc: 0, gone: 0 },
    ]);
    expect(listed).not.toContain('//nas/sa7-02/NVR');
    expect(db.prepare("SELECT path, depth, search_name FROM nas_tree WHERE path_key = 'sa7-02/sa7/المسرحيات/مدرسة المشاغبين'").get()).toEqual({ path: '//nas/sa7-02/SA7/المسرحيات/مدرسة المشاغبين', depth: 3, search_name: 'مدرسه المشاغبين' });
    expect(db.prepare('SELECT source, status, folders_read, shares_done FROM nas_tree_runs').all()).toEqual([{ source: 'admin', status: 'ok', folders_read: 8, shares_done: '["sa7-02","sa7-03"]' }]);
  });

  it('read again: a folder that left is gone with all under it, one that cannot be read keeps what it had, one that comes back is there again', async () => {
    await run();
    fs['//nas/sa7-02/SA7'] = ['أفلام/'];
    fs['//nas/sa7-03/قصائد'] = 'fail';
    let r = await run();
    expect(r).toMatchObject({ status: 'partial', unreadable: 1, sharesDone: ['sa7-02'] });
    expect(r.message).toContain('not read: //nas/sa7-03/قصائد (ETIMEDOUT)');
    expect([row('sa7-02/sa7/المسرحيات')?.gone, row('sa7-02/sa7/المسرحيات/مدرسة المشاغبين')?.gone]).toEqual([1, 1]);
    expect(row('sa7-02')?.t).toBe(1);
    expect(row('sa7-03/قصائد')).toMatchObject({ status: 'unread', m: 4, gone: 0 });
    expect(row('sa7-03')?.t).toBe(4);
    // it comes back
    fs['//nas/sa7-02/SA7'] = ['أفلام/', 'المسرحيات/'];
    fs['//nas/sa7-03/قصائد'] = ['1.mp3'];
    r = await run();
    expect(r.status).toBe('ok');
    expect(rows().filter((x) => x.gone)).toEqual([]);
    expect(row('sa7-02')?.t).toBe(4);
    expect(row('sa7-03/قصائد')).toMatchObject({ status: 'listed', m: 1, a: 1 });
  });

  it('a folder added to the names left out is not entered any more; taken off the list, it is read again', async () => {
    await run();
    setting('nas.watch_ignore', ['المسرحيات']);
    await run();
    expect(row('sa7-02/sa7/المسرحيات')?.status).toBe('ignored');
    expect(listed.filter((p) => p.endsWith('المسرحيات'))).toHaveLength(1);
    setting('nas.watch_ignore', []);
    await run();
    expect(row('sa7-02/sa7/المسرحيات')?.status).toBe('listed');
    expect(row('sa7-02/nvr')?.status).toBe('listed');
    // a left-out folder that goes and comes back is there again, still not entered
    setting('nas.watch_ignore', ['NVR']);
    fs['//nas/sa7-02'] = ['SA7/'];
    await run();
    expect(row('sa7-02/nvr')?.gone).toBe(1);
    fs['//nas/sa7-02'] = ['SA7/', 'NVR/'];
    await run();
    expect(row('sa7-02/nvr')).toMatchObject({ status: 'ignored', gone: 0 });
    // a folder that comes back and cannot be read: there, unread, not gone
    fs['//nas/sa7-02/SA7'] = ['أفلام/'];
    await run();
    expect(row('sa7-02/sa7/المسرحيات')?.gone).toBe(1);
    fs['//nas/sa7-02/SA7'] = ['أفلام/', 'المسرحيات/'];
    fs['//nas/sa7-02/SA7/المسرحيات'] = 'fail';
    await run();
    expect(row('sa7-02/sa7/المسرحيات')).toMatchObject({ status: 'unread', gone: 0 });
  });

  it('the ceiling: a run stops, says so, and the next starts with the share it did not finish (ق-14.10)', async () => {
    setting('nas.tree_max_minutes', 5);
    fs['//nas/sa7-02/SA7/أفلام'] = Array.from({ length: 400 }, (_, i) => `d${i}/`);
    for (let i = 0; i < 400; i++) fs[`//nas/sa7-02/SA7/أفلام/d${i}`] = ['x.mp4'];
    const r1 = await run();
    expect(r1).toMatchObject({ status: 'partial', sharesDone: [] });
    expect(r1.message).toContain('stopped at its ceiling (5 minutes)');
    expect(r1.foldersRead).toBeLessThanOrEqual(301);
    expect(db.prepare('SELECT count(*) AS n FROM nas_tree_shares').get()).toEqual({ n: 0 });
    // the next run: a share never read whole first, then the one read whole the longest ago
    db.prepare("INSERT INTO nas_tree_shares (share, completed_at) VALUES ('sa7-02', 5)").run();
    listed = [];
    setting('nas.tree_max_minutes', 60);
    const r2 = await run();
    expect(listed[0]).toBe('//nas/sa7-03');
    expect(r2).toMatchObject({ status: 'ok', sharesDone: ['sa7-03', 'sa7-02'] });
    expect(row('sa7-02/sa7/أفلام')?.t).toBe(400);
  });

  it('several listings at a time give the same picture', async () => {
    await run();
    const one = rows();
    db.raw.exec('DELETE FROM nas_tree; DELETE FROM nas_tree_shares;');
    setting('nas.tree_parallel', 3);
    expect(readTreeSettings(db).parallel).toBe(3);
    expect((await run()).status).toBe('ok');
    expect(rows()).toEqual(one);
  });

  it('the NAS does not answer at all: failed, nothing concluded', async () => {
    await run();
    fs = {};
    const r = await run();
    expect(r).toMatchObject({ status: 'failed', foldersRead: 0, unreadable: 2 });
    expect(r.message).toContain('the NAS did not answer');
    expect(rows().filter((x) => x.gone)).toEqual([]);
  });

  it('without the admin key, or when Jellyfin does not answer, the libraries are left as they were and it says why', async () => {
    await run();
    libraries = null;
    let r = await run();
    expect(r.message).toContain('no admin key for Jellyfin');
    expect(row('sa7-03/قصائد')?.l).toBe('["قصائد","قصائد (مرئيات)"]');
    libraries = 'fail';
    r = await run();
    expect(r.message).toContain('Jellyfin did not give its libraries');
    expect(row('sa7-02/sa7/المسرحيات')?.loc).toBe(1);
    // the totals still follow the NAS without the libraries
    libraries = null;
    fs['//nas/sa7-03/قصائد'] = ['1.mp3'];
    await run();
    expect([row('sa7-03/قصائد')?.t, row('sa7-03')?.t]).toEqual([1, 1]);
    libraries = [];
    await run();
    expect(row('sa7-02/sa7/المسرحيات')).toMatchObject({ l: null, loc: 0 });
  });
});

describe('one folder and what is under it', () => {
  it('only that folder is read; the totals above follow', async () => {
    await run();
    fs['//nas/sa7-02/SA7/المسرحيات/مدرسة المشاغبين'] = ['1.mp4', '2.mp4', '3.mp4', '4.mp4'];
    listed = [];
    const r = await run(reader(), 'sa7-02/sa7/المسرحيات');
    expect(r).toMatchObject({ status: 'ok', foldersRead: 2, sharesDone: [] });
    expect(listed).toEqual(['//nas/sa7-02/SA7/المسرحيات', '//nas/sa7-02/SA7/المسرحيات/مدرسة المشاغبين']);
    expect([row('sa7-02/sa7/المسرحيات/مدرسة المشاغبين')?.m, row('sa7-02/sa7/المسرحيات')?.t, row('sa7-02')?.t]).toEqual([4, 5, 6]);
    expect(db.prepare("SELECT source, folder_key FROM nas_tree_runs WHERE source = 'folder'").get()).toEqual({ source: 'folder', folder_key: 'sa7-02/sa7/المسرحيات' });
  });

  it('stops at its own ceiling, and a folder the picture does not hold fails', async () => {
    fs['//nas/sa7-02/SA7/أفلام'] = Array.from({ length: FOLDER_LIMITS.dirs + 10 }, (_, i) => `d${i}/`);
    for (let i = 0; i < FOLDER_LIMITS.dirs + 10; i++) fs[`//nas/sa7-02/SA7/أفلام/d${i}`] = [];
    setting('nas.tree_max_minutes', 240);
    await run();
    tick = 0;
    const r = await run(reader(), 'sa7-02/sa7/أفلام');
    expect(r).toMatchObject({ status: 'partial', foldersRead: FOLDER_LIMITS.dirs });
    // the minute: with the clock moving a second a listing
    tick = 1000;
    expect(await run(reader(), 'sa7-02/sa7/أفلام')).toMatchObject({ status: 'partial', foldersRead: 60 });
    expect(r.message).toContain('stopped at its ceiling (2000 folders or a minute)');
    expect((await run(reader(), 'sa7-09/x')).status).toBe('failed');
    expect((await run(reader(), 'sa7-02/nvr')).message).toBe('no such folder in the picture: sa7-02/nvr');
  });
});

describe('one reader at a time', () => {
  it('not while a run or another reader of the NAS works; a run left running is interrupted at the start', async () => {
    const r = reader();
    const first = r.start('admin');
    expect(first).not.toBeNull();
    expect(r.whyNot()).toBe('قراءة صورة الـ NAS جارية الآن، انتظر انتهاءها.');
    expect(r.start('admin')).toBeNull();
    expect(r.running).toMatchObject({ source: 'admin', folderKey: null });
    await first?.done;
    expect(r.running).toBeNull();
    busy = 'قياس الأحجام جارٍ الآن.';
    expect(r.whyNot()).toBe(busy);
    expect(r.start('admin')).toBeNull();
    expect(() => r.start('folder')).toThrow();
    busy = null;
    db.prepare("INSERT INTO nas_tree_runs (source, status, started_at) VALUES ('nightly', 'running', 1)").run();
    expect(reader().recoverInterrupted()).toBe(1);
    expect(db.prepare("SELECT count(*) AS n FROM nas_tree_runs WHERE status = 'interrupted'").get()).toEqual({ n: 1 });
  });

  it('the nightly clean-up: gone folders after 30 days, runs past the last 200 (ق-14.13)', async () => {
    await run();
    fs['//nas/sa7-02/SA7'] = ['أفلام/'];
    await run();
    const goneAt = Math.floor(clock / 1000);
    for (let i = 0; i < 205; i++) db.prepare("INSERT INTO nas_tree_runs (source, status, started_at) VALUES ('nightly', 'ok', 1)").run();
    expect(deleteOldTreeRows(db, goneAt + 29 * 86_400)).toBe(7);
    expect(db.prepare('SELECT count(*) AS n FROM nas_tree WHERE gone_at IS NOT NULL').get()).toEqual({ n: 2 });
    const h = nightlyCleanup(db, (goneAt + 31 * 86_400) * 1000);
    expect(h.nas).toBeGreaterThanOrEqual(1);
    expect(db.prepare('SELECT count(*) AS n FROM nas_tree WHERE gone_at IS NOT NULL').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT count(*) AS n FROM nas_tree_runs').get()).toEqual({ n: 200 });
  });
});

describe('the panel (contract 6.13)', () => {
  const PW = 'a-long-password-2026';
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  let r: NasTreeReader;
  const admin = (method: 'GET' | 'POST', url: string, body?: unknown) =>
    app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) }, ...(body !== undefined ? { payload: body as object } : {}) });
  beforeEach(async () => {
    setPassword(db, 'fares', PW, clock);
    r = reader();
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, sessionSecret: 's'.repeat(64), admin: { now: () => clock }, nasTree: { reader: r } });
    const l = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
    cookie = String(l.headers['set-cookie']).split(';')[0] as string;
  });
  afterEach(async () => app.close());

  it('the state, a run asked, a folder asked; refused when busy, for an unknown or left-out folder, for a wrong body', async () => {
    expect((await admin('GET', '/api/admin/nas-tree')).json()).toMatchObject({ settings: { enabled: true, parallel: 1, maxMinutes: 60 }, running: null, runs: [], shares: [], totals: { folders: 0, files: 0 }, blockedBy: null });
    const asked = await admin('POST', '/api/admin/nas-tree/refresh', {});
    expect(asked.statusCode).toBe(202);
    while (r.running) await new Promise((res) => setTimeout(res, 1));
    const s = (await admin('GET', '/api/admin/nas-tree')).json();
    expect(s.runs[0]).toMatchObject({ source: 'admin', status: 'ok', foldersRead: 8, sharesDone: ['sa7-02', 'sa7-03'] });
    expect(s.shares).toEqual([
      { share: 'sa7-02', completedAt: expect.any(String), folders: 6, files: 4, unread: 0, notReadYet: 0 },
      { share: 'sa7-03', completedAt: expect.any(String), folders: 3, files: 4, unread: 0, notReadYet: 0 },
    ]);
    expect(s.totals).toEqual({ folders: 9, files: 8 });
    expect((await admin('POST', '/api/admin/nas-tree/refresh', { folder: 'sa7-02/sa7/المسرحيات' })).statusCode).toBe(202);
    while (r.running) await new Promise((res) => setTimeout(res, 1));
    expect((await admin('POST', '/api/admin/nas-tree/refresh', { folder: 'sa7-02/x' })).statusCode).toBe(404);
    fs['//nas/sa7-02/SA7'] = ['أفلام/'];
    expect((await admin('POST', '/api/admin/nas-tree/refresh', {})).statusCode).toBe(202);
    while (r.running) await new Promise((res) => setTimeout(res, 1));
    expect((await admin('POST', '/api/admin/nas-tree/refresh', { folder: 'sa7-02/sa7/المسرحيات' })).statusCode).toBe(404);
    expect((await admin('POST', '/api/admin/nas-tree/refresh', { folder: 'sa7-02/nvr' })).statusCode).toBe(409);
    expect((await admin('POST', '/api/admin/nas-tree/refresh', { what: 1 })).statusCode).toBe(422);
    busy = 'فحص المجلدات الجديدة جارٍ الآن.';
    const b = await admin('POST', '/api/admin/nas-tree/refresh', {});
    expect([b.statusCode, b.json().error.message]).toEqual([409, busy]);
    expect((await admin('GET', '/api/admin/nas-tree')).json().blockedBy).toBe(busy);
    expect((await app.inject({ method: 'GET', url: '/api/admin/nas-tree', remoteAddress: '10.0.0.5' })).statusCode).toBe(403);
  });
});
