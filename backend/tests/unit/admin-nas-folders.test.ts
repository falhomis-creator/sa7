// Decision ق-02 — "مجلدات جديدة على الـ NAS" in /admin (contract 6.8): the list, the look asked by
// the owner, "تجاهل", the alert in GET /api/admin/me, and what the plan of batches says of a folder.

import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { batchCommand, hintFor, MAX_FOLDERS, planEntries, planReader } from '../../src/admin/nasFolders.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { readAdded, recordAdded } from '../../src/libraries/added.js';
import { LibrariesLock } from '../../src/libraries/guards.js';
import { NasOps } from '../../src/nas/ops.js';
import { NasWatcher, type DirEntry } from '../../src/nas/watch.js';

const NOW = Date.parse('2026-12-05T01:00:00Z');
const S = Math.floor(NOW / 1000);
const PW = 'كلمة-سر-طويلة 2026';
const HINDI = 'sa7-04/مسلسلات/المسلسلات الهندية';

const PLAN = {
  batches: {
    3: [{ name: 'المسلسلات الهندية', type: 'tvshows', paths: [`${HINDI}/2020`] }],
    4: [{ name: 'المسلسلات الهندية', type: 'tvshows', paths: [{ each: HINDI }] }],
    5: [{ name: 'المسلسلات العربية', type: 'tvshows', paths: [{ each: 'sa7-08/المسلسلات العربية', except: ['الهيبة', 'باب الحارة'] }] }],
    9: [{ name: 'يوتيوب', type: 'tvshows', paths: ['sa7-05/SA7/sa7/Youtube'] }],
  },
};

type Tree = { [name: string]: Tree | 1 };
let tree: Tree;
let hold: Promise<void> | null;
let dir: string;
let planFile: string;
let db: Db;
let app: ReturnType<typeof buildApp>;
let watcher: NasWatcher;
let cookie: string;

const list = async (p: string): Promise<DirEntry[]> => {
  if (hold) await hold;
  let at: Tree | 1 | undefined = tree;
  for (const seg of p.slice('//nas/'.length).split('/')) at = at === 1 || at === undefined ? undefined : at[seg];
  if (at === undefined || at === 1) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  return Object.entries(at).map(([name, v]) => ({ name, dir: v !== 1 }));
};

beforeEach(async () => {
  tree = { 'sa7-04': { مسلسلات: { 'المسلسلات الهندية': { 2020: { م: { 'e.mkv': 1 } } } } }, 'sa7-08': { 'المسلسلات العربية': { 2024: { م: { 'e.mkv': 1 } } } } };
  hold = null;
  dir = mkdtempSync(path.join(tmpdir(), 'sa7-plan-'));
  planFile = path.join(dir, 'libraries-plan.json');
  writeFileSync(planFile, JSON.stringify(PLAN));
  db = openDatabase(':memory:');
  migrate(db);
  setPassword(db, 'fares', PW, NOW);
  db.prepare("INSERT INTO settings (key, value) VALUES ('nas.watch_shares', '[\"sa7-04\", \"sa7-08\"]')").run();
  const jf = {
    hasAdminKey: true,
    virtualFolders: async () => [
      { Name: 'المسلسلات الهندية', Locations: [`\\\\192.168.50.233\\${HINDI.replace(/\//g, '\\')}\\2020`] },
      { Name: 'المسلسلات العربية', Locations: ['\\\\192.168.50.233\\sa7-08\\المسلسلات العربية\\2024'] },
    ],
  };
  watcher = new NasWatcher({ db, jf, nasRoot: '//nas', sep: '/', list, now: () => NOW });
  app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => NOW }, nasWatch: { watcher, planFile } });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
});
afterEach(async () => {
  await app.close();
  db.close();
  // after everything that read the plan file is closed (Windows refuses to remove a file in use)
  rmSync(dir, { recursive: true, force: true });
});

const call = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
  app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) }, ...(payload === undefined ? {} : { payload: payload as object }) });
const page = async () => (await call('GET', '/api/admin/nas-folders')).json();
const alerts = async () => (await call('GET', '/api/admin/me')).json().alerts.newFolders;
/** A look from start to end. */
const scan = async () => {
  const r = await call('POST', '/api/admin/nas-folders/scan', {});
  expect(r.statusCode).toBe(202);
  await new Promise((resolve) => setImmediate(resolve));
  for (let i = 0; i < 200 && watcher.running; i++) await new Promise((resolve) => setImmediate(resolve));
  expect(watcher.running).toBeNull();
  return r.json().scanId as number;
};
const hindi = () => ((tree['sa7-04'] as Tree)['مسلسلات'] as Tree)['المسلسلات الهندية'] as Tree;

describe('GET /api/admin/nas-folders', () => {
  it('before any look: what is watched and left out, nothing found, no alert', async () => {
    const p = await page();
    expect(p).toEqual({
      enabled: true,
      shares: ['sa7-04', 'sa7-08'],
      ignore: expect.arrayContaining(['قسم الجوال', 'برامج الكمبيوتر', 'NVR']),
      running: null,
      last: null,
      counts: { new: 0, known: 0, ignored: 0 },
      folders: [],
      linking: null, // this backend runs without the operations of ق-05
    });
    expect(await alerts()).toBe(0);
  });

  it('the first look leaves what it finds known; a year folder added later is an alert with the batch that takes it', async () => {
    hindi()['قديم'] = { 'a.mkv': 1 };
    hindi()['قسم الجوال'] = { 'b.mp4': 1 };
    expect(await scan()).toBe(1);
    expect(await alerts()).toBe(0);
    hindi()['2027'] = { م: { 'e1.mkv': 1, 'e2.mkv': 1 } };
    expect(await scan()).toBe(2);
    expect(await alerts()).toBe(1);
    const p = await page();
    expect(p.counts).toEqual({ new: 1, known: 1, ignored: 1 });
    expect(p.last).toEqual({ scanId: 2, source: 'admin', startedAt: new Date(S * 1000).toISOString(), finishedAt: new Date(S * 1000).toISOString(), status: 'ok', foldersRead: expect.any(Number), foundNew: 1, message: null });
    // the alert first, then the known, then the ignored
    expect(p.folders.map((f: { name: string; status: string }) => [f.name, f.status])).toEqual([['2027', 'new'], ['قديم', 'known'], ['قسم الجوال', 'ignored']]);
    expect(p.folders[0]).toEqual({
      id: 3,
      name: '2027',
      path: `//nas/${HINDI}/2027`,
      share: 'sa7-04',
      status: 'new',
      origin: 'scan',
      mediaFiles: 2,
      countedAll: true,
      siblingLibrary: 'المسلسلات الهندية',
      // batch 4 takes every folder there; batch 3 named one year only
      hint: { kind: 'batch', batch: 4, library: 'المسلسلات الهندية', command: 'node deploy\\verify\\jf-libraries.mjs --batch=4' },
      link: null,
      firstSeenAt: new Date(S * 1000).toISOString(),
      lastSeenAt: new Date(S * 1000).toISOString(),
      decidedAt: null,
      decidedBy: null,
    });
    expect(p.folders[2]).toMatchObject({ origin: 'rule', mediaFiles: 0 });
  });

  it('a folder that is gone (linked, moved, deleted) is not listed and not counted', async () => {
    await scan();
    hindi()['2027'] = { 'a.mkv': 1 };
    await scan();
    expect(await alerts()).toBe(1);
    delete hindi()['2027'];
    await scan();
    expect(await alerts()).toBe(0);
    const p = await page();
    expect(p.folders).toEqual([]);
    expect(p.counts).toEqual({ new: 0, known: 0, ignored: 0 });
  });

  it('a failed look says why; the page shows the last finished one while another runs', async () => {
    delete tree['sa7-04'];
    delete tree['sa7-08'];
    await scan();
    expect((await page()).last).toMatchObject({ status: 'failed', message: 'the NAS did not answer: //nas/sa7-04 (ENOENT)' });
    let release: () => void = () => undefined;
    hold = new Promise((resolve) => (release = resolve));
    const r = await call('POST', '/api/admin/nas-folders/scan', {});
    expect(r.statusCode).toBe(202);
    const during = await page();
    expect(during.running).toEqual({ scanId: 2, startedAt: new Date(S * 1000).toISOString() });
    expect(during.last.scanId).toBe(1);
    // one look at a time
    const again = await call('POST', '/api/admin/nas-folders/scan', {});
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toMatchObject({ code: 'CONFLICT', message: 'فحص المجلدات جارٍ الآن، انتظر انتهاءه.' });
    release();
    hold = null;
    for (let i = 0; i < 200 && watcher.running; i++) await new Promise((resolve) => setImmediate(resolve));
    expect((await page()).running).toBeNull();
  });

  it('the alerts are never cut off by the limit of one answer', async () => {
    const ins = db.prepare("INSERT INTO nas_folders (path_key, path, name, share, status, origin, first_seen_at, last_seen_at) VALUES (?, ?, ?, 's', ?, 'scan', ?, ?)");
    db.tx(() => {
      for (let i = 0; i < MAX_FOLDERS + 20; i++) ins.run(`s/k${i}`, `p${i}`, `k${i}`, 'known', S, S);
      ins.run('s/alert', 'p', 'alert', 'new', S - 999, S);
    });
    const p = await page();
    expect(p.folders).toHaveLength(MAX_FOLDERS);
    expect(p.folders[0].name).toBe('alert');
    expect(p.counts).toEqual({ new: 1, known: MAX_FOLDERS + 20, ignored: 0 });
  });
});

describe('POST /api/admin/nas-folders/scan', () => {
  it('takes no body fields', async () => {
    const r = await call('POST', '/api/admin/nas-folders/scan', { shares: ['x'] });
    expect(r.statusCode).toBe(422);
    expect(watcher.running).toBeNull();
    expect(db.prepare('SELECT count(*) AS n FROM nas_scans').get()).toEqual({ n: 0 });
  });
});

describe('PUT /api/admin/nas-folders/{id}', () => {
  beforeEach(async () => {
    await scan();
    hindi()['2027'] = { 'a.mkv': 1 };
    await scan();
  });

  it('"تجاهل" takes the alert away and keeps who decided; "إلغاء التجاهل" brings it back', async () => {
    const r = await call('PUT', '/api/admin/nas-folders/1', { status: 'ignored' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: 1, name: '2027', status: 'ignored', origin: 'scan', decidedAt: new Date(S * 1000).toISOString(), decidedBy: 'fares' });
    expect(await alerts()).toBe(0);
    // ignored, it is only seen to be there: the next look changes nothing
    hindi()['2027'] = { 'a.mkv': 1, 'b.mkv': 1 };
    await scan();
    expect(await alerts()).toBe(0);
    expect((await page()).folders[0]).toMatchObject({ status: 'ignored', mediaFiles: 1 });
    const back = await call('PUT', '/api/admin/nas-folders/1', { status: 'new' });
    expect(back.json()).toMatchObject({ status: 'new', decidedBy: 'fares' });
    expect(await alerts()).toBe(1);
    await scan();
    expect((await page()).folders[0]).toMatchObject({ status: 'new', mediaFiles: 2 });
  });

  it('refuses another status, another field, an unknown folder and one that is gone', async () => {
    for (const body of [{ status: 'known' }, { status: 'ignored', name: 'x' }, {}, { status: 5 }]) {
      const r = await call('PUT', '/api/admin/nas-folders/1', body);
      expect(r.statusCode, JSON.stringify(body)).toBe(422);
    }
    // "0x1" and " 1" would be folder 1 to a number parser
    for (const id of ['99', 'abc', '1e3', '-1', '1.5', '0x1', '%201', '9'.repeat(16)]) {
      const r = await call('PUT', `/api/admin/nas-folders/${id}`, { status: 'ignored' });
      expect(r.statusCode, id).toBe(404);
      expect(r.json().error.message).toBe('لم نجد هذا المجلد.');
    }
    delete hindi()['2027'];
    await scan();
    expect((await call('PUT', '/api/admin/nas-folders/1', { status: 'ignored' })).statusCode).toBe(404);
    expect(db.prepare('SELECT status, decided_by FROM nas_folders WHERE id = 1').get()).toEqual({ status: 'new', decided_by: null });
  });
});

describe('who may ask', () => {
  it('the owner, from the server, with the admin header on changes', async () => {
    expect((await app.inject({ url: '/api/admin/nas-folders', remoteAddress: '127.0.0.1' })).statusCode).toBe(401);
    expect((await app.inject({ url: '/api/admin/nas-folders', remoteAddress: '127.0.0.1', headers: { cookie, 'x-real-ip': '10.9.1.1' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/api/admin/nas-folders/scan', remoteAddress: '127.0.0.1', headers: { cookie }, payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url: '/api/admin/nas-folders/1', remoteAddress: '127.0.0.1', headers: { cookie }, payload: { status: 'ignored' } })).statusCode).toBe(403);
    expect(watcher.running).toBeNull();
  });

  it('a backend built without the watcher has no such routes, and no alert', async () => {
    const bare = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => NOW } });
    expect((await bare.inject({ url: '/api/admin/nas-folders', remoteAddress: '127.0.0.1', headers: { cookie } })).statusCode).toBe(404);
    expect((await bare.inject({ url: '/api/admin/me', remoteAddress: '127.0.0.1', headers: { cookie } })).json().alerts.newFolders).toBe(0);
    await bare.close();
  });
});

describe('what the plan says of a folder', () => {
  const entries = planEntries(PLAN);

  it('the plan as entries, the highest batch first', () => {
    expect(entries.map((e) => [e.batch, e.library, e.each])).toEqual([
      [9, 'يوتيوب', false],
      [5, 'المسلسلات العربية', true],
      [4, 'المسلسلات الهندية', true],
      [3, 'المسلسلات الهندية', false],
    ]);
    expect(batchCommand(12)).toBe('node deploy\\verify\\jf-libraries.mjs --batch=12');
  });

  it('a folder inside a folder the plan takes whole: its batch; named in "except": left out by the plan', () => {
    expect(hintFor(entries, `${HINDI}/2027`, 'المسلسلات الهندية')).toEqual({ kind: 'batch', batch: 4, library: 'المسلسلات الهندية', command: batchCommand(4) });
    expect(hintFor(entries, 'sa7-08/المسلسلات العربية/2027', null)).toMatchObject({ kind: 'batch', batch: 5 });
    expect(hintFor(entries, 'sa7-08/المسلسلات العربية/الهيبة', 'المسلسلات العربية')).toEqual({ kind: 'excepted', batch: 5, library: 'المسلسلات العربية' });
    // one level deeper is not "inside it"
    expect(hintFor(entries, 'sa7-08/المسلسلات العربية/2027/x', null)).toEqual({ kind: 'plan' });
  });

  it('a folder the plan names itself (planned, not applied yet): its batch', () => {
    expect(hintFor(entries, 'sa7-05/sa7/sa7/youtube', null)).toEqual({ kind: 'batch', batch: 9, library: 'يوتيوب', command: batchCommand(9) });
    // the plan names that folder alone, not every folder inside it
    expect(hintFor(entries, 'sa7-05/sa7/sa7/youtube/قناة', null)).toEqual({ kind: 'plan' });
  });

  it('«وادي الذئاب» in the real plan (2026-12-05): its two folders belong to batch 7, each to its library; the folder itself is still left out by name', () => {
    const real = planEntries(JSON.parse(readFileSync(path.resolve(import.meta.dirname, '../../../deploy/verify/libraries-plan.json'), 'utf8')));
    const wadi = 'sa7-06/قسم التركي المترجم/وادي الذئاب';
    // before the batch is run the alert of /admin says which batch takes them; the films' library is only "beside"
    expect(hintFor(real, `${wadi}/مترجم`, 'الأفلام التركية')).toEqual({ kind: 'batch', batch: 7, library: 'المسلسلات التركية المترجمة', command: batchCommand(7) });
    expect(hintFor(real, `${wadi}/مدبلج`, 'الأفلام التركية')).toEqual({ kind: 'batch', batch: 7, library: 'المسلسلات التركية المدبلجة', command: batchCommand(7) });
    expect(hintFor(real, wadi, null)).toEqual({ kind: 'excepted', batch: 7, library: 'المسلسلات التركية المترجمة' });
    expect(hintFor(real, 'sa7-06/قسم التركي المترجم/2027', null)).toMatchObject({ kind: 'batch', batch: 7, library: 'المسلسلات التركية المترجمة' });
  });

  it('names are compared as people read them: tatweel, spaces and case do not count', () => {
    const tatweel = String.fromCharCode(0x0640);
    const odd = planEntries({ batches: { 9: [{ name: 'برامج', paths: [{ each: 'sa7-05/SA7/sa7/البرامج التلفزيونية', except: ['قديم  جداً'] }] }] } });
    expect(hintFor(odd, `sa7-05/sa7/sa7/البر${tatweel}امج   التلفزيونية/2027`, null)).toMatchObject({ kind: 'batch', batch: 9 });
    expect(hintFor(odd, `sa7-05/sa7/sa7/البرامج التلفزيونية/قديم جد${tatweel}اً`, null)).toMatchObject({ kind: 'excepted' });
  });

  it('nothing in the plan: the library of its neighbours, or a new batch', () => {
    expect(hintFor(entries, 'sa7-02/الافلام/افلام جديدة', 'الأفلام الهندية، الأفلام التركية')).toEqual({ kind: 'library', library: 'الأفلام الهندية، الأفلام التركية' });
    expect(hintFor(entries, 'sa7-02/قسم جديد', null)).toEqual({ kind: 'plan' });
    expect(hintFor([], `${HINDI}/2027`, null)).toEqual({ kind: 'plan' });
  });

  it('a plan that is not what is expected is passed over piece by piece', () => {
    expect(planEntries(null)).toEqual([]);
    expect(planEntries({ batches: [] })).toEqual([]);
    expect(planEntries({ batches: 'x' })).toEqual([]);
    const odd = planEntries({ batches: { x: [{ name: 'a', paths: ['s/a'] }], 2: 'no', 3: [{ name: 5, paths: ['s/b'] }, { name: 'c' }, { name: 'd', paths: [5, { each: 7 }, { each: 's/d', except: 'x' }, { each: 's/e', except: ['ok', 3] }] }] } });
    expect(odd.map((e) => [e.batch, e.library, e.segs.join('/'), e.except])).toEqual([
      [3, 'd', 's/d', []],
      [3, 'd', 's/e', ['ok']],
    ]);
  });

  it('the plan file is read again when it changes; a missing or broken file is an empty plan', async () => {
    hindi()['2027'] = { 'a.mkv': 1 };
    db.prepare("INSERT INTO nas_shares (share, baseline_at) VALUES ('sa7-04', 1), ('sa7-08', 1)").run();
    await scan();
    expect((await page()).folders[0].hint).toMatchObject({ kind: 'batch', batch: 4 });
    writeFileSync(planFile, JSON.stringify({ batches: { 12: [{ name: 'هندي', paths: [{ each: HINDI }] }] } }));
    utimesSync(planFile, new Date(NOW + 5000), new Date(NOW + 5000));
    expect((await page()).folders[0].hint).toMatchObject({ kind: 'batch', batch: 12, library: 'هندي' });
    writeFileSync(planFile, '{ not json');
    utimesSync(planFile, new Date(NOW + 9000), new Date(NOW + 9000));
    expect((await page()).folders[0].hint).toEqual({ kind: 'library', library: 'المسلسلات الهندية' });
    rmSync(planFile);
    expect((await page()).folders[0].hint).toEqual({ kind: 'library', library: 'المسلسلات الهندية' });
    // back again, with a time of its own
    writeFileSync(planFile, JSON.stringify(PLAN));
    utimesSync(planFile, new Date(NOW + 12_000), new Date(NOW + 12_000));
    expect((await page()).folders[0].hint).toMatchObject({ kind: 'batch', batch: 4 });
    expect(planReader(null)()).toEqual([]);
  });
});

// ------------------------------------------------------------------ decision ق-05
describe('ق-05: "ربط ومزامنة" and "مزامنة مكتبة" through the routes', () => {
  const ID1 = '1'.padStart(32, '0');
  const NEW = `//nas/${HINDI}/2027`;
  let app2: ReturnType<typeof buildApp>;
  let cookie2: string;
  let ops: NasOps;
  let locations: string[];
  let scans: (number | null)[];
  let jfBusy: boolean;
  let addedFile: string;
  /** ق-05.14: the folders Jellyfin was told of. */
  let changed: string[];
  let clock: number;

  beforeEach(async () => {
    locations = [`//nas/${HINDI}/2020`];
    changed = [];
    clock = NOW;
    scans = [];
    jfBusy = false;
    db.prepare("INSERT INTO sections (id, jf_id, jf_name, kind, status, sort_order) VALUES (1, ?, 'المسلسلات الهندية', 'series', 'active', 1), (2, 'gone-one', 'قديمة', 'movies', 'gone', 2)").run(ID1);
    const jf = {
      hasAdminKey: true,
      virtualFolders: async () => [{ Name: 'المسلسلات الهندية', ItemId: ID1, CollectionType: 'tvshows', Locations: [...locations], RefreshStatus: 'Idle' }],
      libraryScanTask: async () => ({ Key: 'RefreshLibrary', State: jfBusy ? ('Running' as const) : ('Idle' as const), CurrentProgressPercentage: 12 }),
      canReadFolder: async () => true,
      addLibraryPath: async (_name: string, folder: string) => void locations.push(folder),
      reportPathChanged: async (folder: string) => void changed.push(folder),
      libraryMonitorDelay: async () => 60,
    };
    // Jellyfin "reads" every .mkv under a folder; a title is a folder directly inside a library folder
    const walk = async (at: string, title: string | null, runId: number): Promise<void> => {
      for (const e of await list(at)) {
        if (e.dir) await walk(`${at}/${e.name}`, title ?? e.name, runId);
        else if (e.name.endsWith('.mkv') && title && !db.prepare('SELECT 1 FROM media_files WHERE nas_path = ?').get(`${at}/${e.name}`)) {
          db.prepare("INSERT OR IGNORE INTO titles (jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run) VALUES (?, 1, 'series', ?, ?, ?, ?, ?)").run(`t-${title}`, title, title, S, title, runId);
          const titleId = Number((db.prepare('SELECT id FROM titles WHERE jf_id = ?').get(`t-${title}`) as { id: number }).id);
          db.prepare('INSERT INTO media_files (jf_source_id, jf_item_id, title_id, file_name, nas_path, seen_run) VALUES (?, ?, ?, ?, ?, ?)').run(`s-${at}/${e.name}`, `i-${at}/${e.name}`, titleId, e.name, `${at}/${e.name}`, runId);
        }
      }
    };
    // the scan and the sync of T073 in one step
    const scanner = {
      current: null as { phase: 'scan' | 'sync'; progress: number } | null,
      done: Promise.resolve(),
      async start(sectionId: number | null) {
        scans.push(sectionId);
        const runId = Number((db.prepare("INSERT INTO sync_runs (kind, section_id, source, started_at, status, finished_at) VALUES ('jf_scan', ?, 'admin', ?, 'ok', ?) RETURNING id").get(sectionId, S, S) as { id: number }).id);
        const syncId = Number((db.prepare("INSERT INTO sync_runs (kind, section_id, source, started_at, status, finished_at) VALUES (?, ?, 'admin', ?, 'ok', ?) RETURNING id").get(sectionId === null ? 'full' : 'section', sectionId, S, S) as { id: number }).id);
        this.done = (async () => {
          for (const loc of locations) await walk(loc, null, syncId);
        })();
        return { runId };
      },
      /** ق-05.14: one folder alone, as Jellyfin reads it after POST /Library/Media/Updated. */
      async bring(folder: string, runId: number) {
        const loc = locations.find((l) => folder === l || folder.startsWith(`${l}/`)) as string;
        await walk(folder, folder === loc ? null : (folder.slice(loc.length + 1).split('/')[0] as string), runId);
      },
    };
    addedFile = path.join(dir, 'data', 'libraries-added.json');
    const read = planReader(planFile, addedFile);
    ops = new NasOps({
      db,
      jf,
      scanner,
      lock: new LibrariesLock(path.join(dir, 'logs', 'verify', 'jf-libraries.lock')),
      nasRoot: '//nas',
      sep: '/',
      list,
      hintFor: (key, sibling) => hintFor(read(), key, sibling),
      recordAdded: (entry) => void recordAdded(addedFile, entry),
      // the quick sync: what Jellyfin read of the folders it was told of
      catalog: {
        running: null,
        start: () => {
          const runId = Number((db.prepare("INSERT INTO sync_runs (kind, source, started_at, status, finished_at) VALUES ('incremental', 'admin', ?, 'ok', ?) RETURNING id").get(S, S) as { id: number }).id);
          return { runId, done: (async () => void (await Promise.all(changed.map((folder) => scanner.bring(folder, runId)))))() };
        },
      },
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
    });
    app2 = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => NOW }, nasWatch: { watcher, planFile, addedFile, ops } });
    const r = await app2.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
    cookie2 = String(r.headers['set-cookie']).split(';')[0] as string;
  });
  afterEach(async () => {
    await ops.done;
    await app2.close();
  });

  const call2 = (method: 'GET' | 'POST', url: string, payload?: unknown, from = '127.0.0.1') =>
    app2.inject({ method, url, remoteAddress: from, headers: { cookie: cookie2, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) }, ...(payload === undefined ? {} : { payload: payload as object }) });
  /** A look, so that the folders are rows. */
  const look = async () => {
    expect((await call2('POST', '/api/admin/nas-folders/scan', {})).statusCode).toBe(202);
    for (let i = 0; i < 200 && watcher.running; i++) await new Promise((resolve) => setImmediate(resolve));
  };
  const folderId = async (name: string) => ((await call2('GET', '/api/admin/nas-folders')).json().folders as { id: number; name: string }[]).find((f) => f.name === name)?.id as number;

  it('the page says, folder by folder, where it may be linked; and lists the libraries that exist', async () => {
    db.prepare("INSERT INTO nas_shares (share, baseline_at) VALUES ('sa7-04', 1), ('sa7-08', 1)").run();
    hindi()['2027'] = { م: { 'e1.mkv': 1, 'e2.mkv': 1 } };
    hindi()['قسم الجوال'] = { 'b.mp4': 1 };
    (tree['sa7-08'] as Tree)['قسم جديد'] = { ف: { 'a.mkv': 1 } };
    ((tree['sa7-08'] as Tree)['المسلسلات العربية'] as Tree)['الهيبة'] = { S1: { 'a.mkv': 1 } };
    (tree['sa7-08'] as Tree)['بجانب العربية'] = { ف: { 'a.mkv': 1 } };
    await look();
    db.prepare("UPDATE nas_folders SET sibling_library = 'المسلسلات العربية' WHERE name = 'بجانب العربية'").run();
    const p = (await call2('GET', '/api/admin/nas-folders')).json();
    expect(p.linking).toEqual({ libraries: [{ sectionId: 1, name: 'المسلسلات الهندية', kind: 'series' }], running: null, recent: [] });
    const links = Object.fromEntries((p.folders as { name: string; link: unknown }[]).map((f) => [f.name, f.link]));
    expect(links).toEqual({
      2027: { library: 'المسلسلات الهندية', choose: false, near: [], refused: null }, // the plan's batch names it
      'قسم جديد': { library: null, choose: true, near: [], refused: null }, // nothing near it is in a library
      'بجانب العربية': { library: null, choose: true, near: ['المسلسلات العربية'], refused: null }, // a neighbour suggests, and does not bind
      الهيبة: { library: null, choose: false, near: [], refused: expect.stringContaining('تستثني') }, // left out by the plan, by name
      'قسم الجوال': { library: null, choose: false, near: [], refused: 'متجاهَل: ألغِ التجاهل أولاً.' },
    });
  });

  it('POST .../{id}/link -> 202, the work, the proof in GET .../ops/{id} and in the page; the alert is gone', async () => {
    db.prepare("INSERT INTO nas_shares (share, baseline_at) VALUES ('sa7-04', 1), ('sa7-08', 1)").run();
    hindi()['2027'] = { م: { 'e1.mkv': 1, 'e2.mkv': 1 }, ن: { 'e1.mkv': 1 } };
    await look();
    const id = await folderId('2027');
    expect((await call2('GET', '/api/admin/me')).json().alerts.newFolders).toBe(1);
    const r = await call2('POST', `/api/admin/nas-folders/${id}/link`, {});
    expect(r.statusCode).toBe(202);
    const { opId } = r.json() as { opId: number };
    await ops.done;
    expect(locations).toEqual([`//nas/${HINDI}/2020`, NEW]);
    expect(scans).toEqual([1]);
    const op = (await call2('GET', `/api/admin/nas-folders/ops/${opId}`)).json();
    expect(op).toMatchObject({
      id: opId,
      kind: 'link',
      status: 'ok',
      step: 'done',
      folder: { id, path: NEW, name: '2027' },
      library: 'المسلسلات الهندية',
      sectionId: 1,
      message: 'تم: أُضيف المسار وظهر 3 من 3 ملف (الأعمال: 2).',
      startedBy: 'fares',
      result: { added: true, scan: 'library', nasFiles: 3, nasCounted: true, portalFiles: 3, missingCount: 0, missing: [], titleCount: 2, visible: true },
    });
    expect(op.result.titles).toEqual([{ id: 't-م', name: 'م', kind: 'series' }, { id: 't-ن', name: 'ن', kind: 'series' }]);
    const p = (await call2('GET', '/api/admin/nas-folders')).json();
    expect(p.folders.map((f: { name: string }) => f.name)).not.toContain('2027');
    expect(p.linking.running).toBeNull();
    expect(p.linking.recent.map((o: { id: number }) => o.id)).toEqual([opId]);
    expect((await call2('GET', '/api/admin/me')).json().alerts.newFolders).toBe(0);
    // the next look does not bring it back: it is a library's folder now
    watcher = new NasWatcher({ db, jf: { hasAdminKey: true, virtualFolders: async () => [{ Name: 'المسلسلات الهندية', Locations: locations }, { Name: 'المسلسلات العربية', Locations: ['//nas/sa7-08/المسلسلات العربية/2024'] }] }, nasRoot: '//nas', sep: '/', list, now: () => NOW });
    watcher.start('admin');
    for (let i = 0; i < 200 && watcher.running; i++) await new Promise((resolve) => setImmediate(resolve));
    expect(db.prepare("SELECT count(*) AS n FROM nas_folders WHERE name = '2027' AND gone_at IS NULL").get()).toEqual({ n: 0 });
  });

  it('a refusal is 409 with the Arabic sentence; a library other than the suggested one is 422; odd bodies and ids', async () => {
    db.prepare("INSERT INTO nas_shares (share, baseline_at) VALUES ('sa7-04', 1), ('sa7-08', 1)").run();
    hindi()['وادي'] = { S5: { 'a.mkv': 1 }, S6: { 'a.mkv': 1 } };
    hindi()['2027'] = { م: { 'e1.mkv': 1 } };
    await look();
    const seasons = await call2('POST', `/api/admin/nas-folders/${await folderId('وادي')}/link`, {});
    expect(seasons.statusCode).toBe(409);
    expect(seasons.json().error).toMatchObject({ code: 'CONFLICT', message: expect.stringContaining('فيه مواسم مسلسل واحد مباشرة (S5، S6)') });
    const id = await folderId('2027');
    const other = await call2('POST', `/api/admin/nas-folders/${id}/link`, { library: 'قديمة' });
    expect(other.statusCode).toBe(422);
    expect(other.json().error.message).toBe('هذا المجلد يُربط بمكتبة «المسلسلات الهندية» وحدها.');
    jfBusy = true;
    const busy = await call2('POST', `/api/admin/nas-folders/${id}/link`, {});
    expect(busy.statusCode).toBe(409);
    expect(busy.json().error.message).toContain('Jellyfin يفحص المكتبات الآن (12%)');
    jfBusy = false;
    expect((await call2('POST', `/api/admin/nas-folders/${id}/link`, { library: 'المسلسلات الهندية', force: true })).statusCode).toBe(422);
    expect((await call2('POST', `/api/admin/nas-folders/${id}/link`, { library: '' })).statusCode).toBe(422);
    expect((await call2('POST', '/api/admin/nas-folders/9999/link', {})).statusCode).toBe(404);
    expect((await call2('POST', '/api/admin/nas-folders/x/link', {})).statusCode).toBe(404);
    expect((await call2('GET', '/api/admin/nas-folders/ops/77')).statusCode).toBe(404);
    expect((await call2('GET', '/api/admin/nas-folders/ops/x')).statusCode).toBe(404);
    expect(locations, 'nothing was added').toEqual([`//nas/${HINDI}/2020`]);
    expect(db.prepare('SELECT count(*) AS n FROM nas_ops').get()).toEqual({ n: 0 });
  });

  it('ق-05.11 to ق-05.13: a folder of year folders, beside other libraries, goes to the chosen library year by year; the plan learns it, and next year\'s folder then has its library decided', async () => {
    db.prepare("INSERT INTO nas_shares (share, baseline_at) VALUES ('sa7-04', 1), ('sa7-08', 1)").run();
    // beside the Arabic series (not its library), a folder of Hindi series by year
    (tree['sa7-08'] as Tree)['هندي جديد'] = { 2025: { م: { 'e1.mkv': 1 } }, 2026: { ن: { 'e1.mkv': 1, 'e2.mkv': 1 } } };
    await look();
    db.prepare("UPDATE nas_folders SET sibling_library = 'المسلسلات العربية' WHERE name = 'هندي جديد'").run();
    const id = await folderId('هندي جديد');
    expect((await call2('GET', '/api/admin/nas-folders')).json().folders.find((f: { id: number }) => f.id === id).link).toEqual({ library: null, choose: true, near: ['المسلسلات العربية'], refused: null });
    // no library chosen: nothing is guessed from the neighbours
    const none = await call2('POST', `/api/admin/nas-folders/${id}/link`, {});
    expect(none.statusCode).toBe(422);
    expect(none.json().error.message).toBe('اختر المكتبة التي يتبعها هذا المجلد.');

    const r = await call2('POST', `/api/admin/nas-folders/${id}/link`, { library: 'المسلسلات الهندية' });
    expect(r.statusCode).toBe(202);
    await ops.done;
    expect(locations).toEqual([`//nas/${HINDI}/2020`, '//nas/sa7-08/هندي جديد/2025', '//nas/sa7-08/هندي جديد/2026']);
    const op = (await call2('GET', `/api/admin/nas-folders/ops/${r.json().opId}`)).json();
    expect(op).toMatchObject({ status: 'ok', message: 'تم: أُضيفت مجلداته (2025، 2026) وظهر 3 من 3 ملف (الأعمال: 2).', result: { each: ['2025', '2026'], notAdded: [], plan: 'recorded', added: true } });
    // the plan's companion file, as the audit and the panel read it
    expect(readAdded(addedFile)).toEqual([{ library: 'المسلسلات الهندية', path: 'sa7-08/هندي جديد', each: true, at: new Date(NOW).toISOString(), by: 'fares' }]);
    expect(JSON.parse(readFileSync(addedFile, 'utf8')).about).toContain('libraries plan');

    // next year: "2027" put inside it is found by the look, and the plan (through the file) decides its library
    ((tree['sa7-08'] as Tree)['هندي جديد'] as Tree)['2027'] = { ج: { 'e1.mkv': 1 } };
    watcher = new NasWatcher({ db, jf: { hasAdminKey: true, virtualFolders: async () => [{ Name: 'المسلسلات الهندية', Locations: locations }, { Name: 'المسلسلات العربية', Locations: ['//nas/sa7-08/المسلسلات العربية/2024'] }] }, nasRoot: '//nas', sep: '/', list, now: () => NOW });
    watcher.start('admin');
    for (let i = 0; i < 200 && watcher.running; i++) await new Promise((resolve) => setImmediate(resolve));
    const next = db.prepare("SELECT id, path_key, sibling_library FROM nas_folders WHERE name = '2027' AND gone_at IS NULL").get() as { id: number; path_key: string; sibling_library: string | null };
    expect(next.path_key).toBe('sa7-08/هندي جديد/2027');
    const page = (await call2('GET', '/api/admin/nas-folders')).json();
    const f = page.folders.find((x: { id: number }) => x.id === Number(next.id));
    expect(f.hint).toEqual({ kind: 'added', library: 'المسلسلات الهندية' });
    expect(f.link).toEqual({ library: 'المسلسلات الهندية', choose: false, near: [], refused: null });
    // and it is linked with no choice, as one path; the plan is not written twice
    const again = await call2('POST', `/api/admin/nas-folders/${next.id}/link`, {});
    expect(again.statusCode).toBe(202);
    await ops.done;
    expect(locations).toContain('//nas/sa7-08/هندي جديد/2027');
    expect((await call2('GET', `/api/admin/nas-folders/ops/${again.json().opId}`)).json().result).toMatchObject({ each: null, plan: 'already' });
    expect(readAdded(addedFile)).toHaveLength(1);
  });

  it('ق-05.14: GET .../browse picks a folder of a library, POST .../sync-folder syncs that folder alone', async () => {
    const year = hindi()['2020'] as Tree;
    year['مسلسل وصل'] = { S1: { 'e1.mkv': 1, 'e2.mkv': 1 } };
    year['مسلسل لم يُطلب'] = { 'e1.mkv': 1 };
    const top = await call2('GET', '/api/admin/nas-folders/browse?sectionId=1');
    expect(top.json()).toEqual({ sectionId: 1, library: 'المسلسلات الهندية', path: null, parent: null, atTop: true, folders: [{ name: 'المسلسلات الهندية / 2020', path: `//nas/${HINDI}/2020` }] });
    const inside = await call2('GET', `/api/admin/nas-folders/browse?sectionId=1&path=${encodeURIComponent(`//nas/${HINDI}/2020`)}`);
    expect(inside.json().folders.map((f: { name: string }) => f.name)).toEqual(['م', 'مسلسل لم يُطلب', 'مسلسل وصل']);
    expect((await call2('GET', `/api/admin/nas-folders/browse?sectionId=1&path=${encodeURIComponent('//nas/sa7-08')}`)).statusCode).toBe(409);
    for (const odd of ['', '?sectionId=x', '?sectionId=1&path=', '?sectionId=1&deep=1']) expect((await call2('GET', `/api/admin/nas-folders/browse${odd}`)).statusCode, odd).toBe(422);
    expect((await call2('GET', '/api/admin/nas-folders/browse?sectionId=44')).statusCode).toBe(404);

    const target = `//nas/${HINDI}/2020/مسلسل وصل`;
    const r = await call2('POST', '/api/admin/nas-folders/sync-folder', { sectionId: 1, path: target });
    expect(r.statusCode).toBe(202);
    await ops.done;
    expect(changed, 'Jellyfin was told of that folder, and of nothing else').toEqual([target]);
    expect(scans, 'no library was scanned').toEqual([]);
    const op = (await call2('GET', `/api/admin/nas-folders/ops/${r.json().opId}`)).json();
    expect(op).toMatchObject({
      kind: 'sync',
      status: 'ok',
      folder: { id: null, path: target, name: 'مسلسل وصل' },
      library: 'المسلسلات الهندية',
      sectionId: 1,
      message: 'تم: ظهر 2 من 2 ملف من هذا المجلد (الجديد: 2).',
      result: { folder: true, nasFiles: 2, portalBefore: 0, portalFiles: 2, missingCount: 0, titleCount: 1, delayS: 60, complete: true },
    });
    expect(op.result.titles).toEqual([{ id: 't-مسلسل وصل', name: 'مسلسل وصل', kind: 'series' }]);
    expect(db.prepare("SELECT count(*) AS n FROM titles WHERE name = 'مسلسل لم يُطلب'").get()).toEqual({ n: 0 });
    // in the page's last operations, as a folder sync
    const page = (await call2('GET', '/api/admin/nas-folders')).json();
    expect(page.linking.recent[0]).toMatchObject({ id: r.json().opId, kind: 'sync', folder: { name: 'مسلسل وصل' } });

    // refusals: a folder outside the library, an odd body, no session
    const outside = await call2('POST', '/api/admin/nas-folders/sync-folder', { sectionId: 1, path: '//nas/sa7-08/المسلسلات العربية/2024' });
    expect(outside.statusCode).toBe(409);
    expect(outside.json().error.message).toContain('ليس داخل مسارات مكتبة «المسلسلات الهندية»');
    for (const body of [{}, { sectionId: 1 }, { path: target }, { sectionId: 1, path: '' }, { sectionId: 1, path: target, all: true }, { sectionId: 'x', path: target }]) {
      expect((await call2('POST', '/api/admin/nas-folders/sync-folder', body)).statusCode, JSON.stringify(body)).toBe(422);
    }
    expect((await call2('POST', '/api/admin/nas-folders/sync-folder', { sectionId: 1, path: target }, '10.9.1.5')).statusCode).toBeGreaterThanOrEqual(400);
    expect((await call2('GET', '/api/admin/nas-folders/browse?sectionId=1', undefined, '10.9.1.5')).statusCode).toBeGreaterThanOrEqual(400);
    expect(changed).toEqual([target]);
  });

  it('POST .../sync: one library or all; a section that is not there is 404; an odd body is 422', async () => {
    const one = await call2('POST', '/api/admin/nas-folders/sync', { sectionId: 1 });
    expect(one.statusCode).toBe(202);
    await ops.done;
    expect(scans).toEqual([1]);
    const op = (await call2('GET', `/api/admin/nas-folders/ops/${one.json().opId}`)).json();
    expect(op).toMatchObject({ kind: 'sync', status: 'ok', library: 'المسلسلات الهندية', sectionId: 1, message: 'أعمال جديدة: 1، ملفات جديدة: 1.', result: { newTitleCount: 1, newFiles: 1, notShownCount: 0, checkedAll: true } });
    for (const body of [{}, { sectionId: null }]) {
      const all = await call2('POST', '/api/admin/nas-folders/sync', body);
      expect(all.statusCode).toBe(202);
      await ops.done;
    }
    expect(scans).toEqual([1, null, null]);
    expect((await call2('POST', '/api/admin/nas-folders/sync', { sectionId: 44 })).statusCode).toBe(404);
    expect((await call2('POST', '/api/admin/nas-folders/sync', { sectionId: 2 })).statusCode, 'a library gone from Jellyfin').toBe(404);
    for (const body of [{ sectionId: 'x' }, { sectionId: 0 }, { sectionId: 1.5 }, { sectionId: 1, all: true }]) {
      expect((await call2('POST', '/api/admin/nas-folders/sync', body)).statusCode, JSON.stringify(body)).toBe(422);
    }
  });

  it('the three routes are the admin\'s only: no session, or another machine, is refused and nothing starts', async () => {
    const bare = await app2.inject({ method: 'POST', url: '/api/admin/nas-folders/sync', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: {} });
    expect(bare.statusCode).toBe(401);
    expect((await call2('POST', '/api/admin/nas-folders/sync', {}, '10.9.1.5')).statusCode).toBeGreaterThanOrEqual(400);
    expect((await call2('POST', '/api/admin/nas-folders/1/link', {}, '10.9.1.5')).statusCode).toBeGreaterThanOrEqual(400);
    expect((await call2('GET', '/api/admin/nas-folders/ops/1', undefined, '10.9.1.5')).statusCode).toBeGreaterThanOrEqual(400);
    const noHeader = await app2.inject({ method: 'POST', url: '/api/admin/nas-folders/sync', remoteAddress: '127.0.0.1', headers: { cookie: cookie2 }, payload: {} });
    expect(noHeader.statusCode).toBeGreaterThanOrEqual(400);
    expect(scans).toEqual([]);
    expect(db.prepare('SELECT count(*) AS n FROM nas_ops').get()).toEqual({ n: 0 });
  });

  it('a backend without the operations refuses the three routes plainly', async () => {
    expect((await call('POST', '/api/admin/nas-folders/sync', {})).statusCode).toBe(409);
    expect((await call('POST', '/api/admin/nas-folders/1/link', {})).statusCode).toBe(409);
    expect((await call('GET', '/api/admin/nas-folders/ops/1')).statusCode).toBe(409);
    expect((await call('GET', '/api/admin/nas-folders/browse?sectionId=1')).statusCode).toBe(409);
    expect((await call('POST', '/api/admin/nas-folders/sync-folder', { sectionId: 1, path: 'x' })).statusCode).toBe(409);
  });
});
