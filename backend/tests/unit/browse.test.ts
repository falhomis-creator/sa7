// T139.1 — decision ق-15 (FR-1619; contract 3.4): a section browsed by its folders.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { FolderBrowser, yearOf } from '../../src/catalog/browse.js';
import { buildSectionFolders } from '../../src/catalog/folders.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';
import { DEFAULT_BLOCKED_AGENTS, type StreamPolicy } from '../../src/stream/authorize.js';

const H = '\\\\192.168.50.233';
const FOREIGN = `${H}\\sa7-05\\SA7\\الافلام الاجنبية`;
const SER = `${H}\\sa7-05\\SA7\\مسلسلات`;
const SER2 = `${H}\\sa7-08\\مسلسلات قديمة`;
const SHARE = `${H}\\sa7-02`;
const NOW = 1_796_083_200;

let db: Db;
let next = 0;
const jf = (id: number) => String(id).padStart(32, '0');
/** A film in its own folder under `cat` (so its folder is `cat`, ق-14.5), added `age` days ago. */
function film(section: number, cat: string, name: string, age: number, o: { poster?: string; year?: number; genre?: number } = {}): number {
  const id = ++next;
  db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, year, latest_year, added_at, search_text, seen_run, file_folder, poster_tag) VALUES (?, ?, ?, 'movie', ?, ?, ?, ?, ?, 'x', 1, ?, ?)`).run(
    id, jf(id), section, name, name, o.year ?? null, o.year ?? null, NOW - age * 86_400, `${cat}\\${name}`, o.poster ?? `p${id}`,
  );
  db.prepare(`INSERT INTO media_files (jf_source_id, jf_item_id, title_id, version_index, file_name, nas_path, seen_run) VALUES (?, 'i', ?, 0, 'f.mp4', ?, 1)`).run(`f${id}`, id, `${cat}\\${name}\\f.mp4`);
  if (o.year) db.prepare('INSERT INTO title_years (title_id, year) VALUES (?, ?)').run(id, o.year);
  if (o.genre) db.prepare('INSERT INTO title_genres (title_id, genre_id) VALUES (?, ?)').run(id, o.genre);
  return id;
}
function series(section: number, under: string, name: string, age: number): number {
  const id = ++next;
  db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, folder) VALUES (?, ?, ?, 'series', ?, ?, ?, 'x', 1, ?)`).run(id, jf(id), section, name, name, NOW - age * 86_400, `${under}\\${name}`);
  db.prepare(`INSERT INTO media_files (jf_source_id, jf_item_id, title_id, version_index, file_name, nas_path, seen_run) VALUES (?, 'i', ?, 0, '1.mp4', ?, 1)`).run(`f${id}`, id, `${under}\\${name}\\1.mp4`);
  return id;
}
const ids = { a1: 0, a2: 0, m1: 0, m2: 0, y24a: 0, y24b: 0, y22: 0, y22b: 0, h1: 0, h2: 0, hid: 0, hid2: 0 };
const folderId = (section: number, path: string) => (db.prepare('SELECT id FROM catalog_folders WHERE section_id = ? AND path = ?').get(section, path) as { id: number }).id;

beforeEach(() => {
  next = 0;
  db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status, tab_id, sort_order, browse_folders) VALUES
      (1, '${'a'.repeat(32)}', 'الأفلام الأجنبية', 'movies', 'active', 1, 1, 1),
      (2, '${'b'.repeat(32)}', 'المسلسلات', 'series', 'active', 2, 1, 1),
      (3, '${'c'.repeat(32)}', 'الشيلات', 'audio', 'active', 4, 1, 1),
      (4, '${'d'.repeat(32)}', 'موقوف', 'movies', 'active', 1, 2, 0);
    INSERT INTO genres (id, name) VALUES (1, 'Action'), (2, 'Horror');
    INSERT INTO sync_runs (kind, source, status, items_changed) VALUES ('full', 'boot', 'ok', 1);
  `);
  // section 1: one root (the section itself): years, categories, a way through, one with only a hidden work
  ids.a1 = film(1, `${FOREIGN}\\أكشن`, 'Die Hard', 30, { year: 1988, genre: 1 });
  ids.a2 = film(1, `${FOREIGN}\\أكشن`, 'Heat', 10, { year: 1995, genre: 1 });
  ids.m1 = film(1, `${FOREIGN}\\أكشن\\مارفل`, 'Iron Man', 20, { year: 2008, genre: 1 });
  ids.m2 = film(1, `${FOREIGN}\\أكشن\\مارفل`, 'Thor', 5, { year: 2011, genre: 1 });
  ids.y24a = film(1, `${FOREIGN}\\2024`, 'Dune 2', 2, { year: 2024 });
  ids.y24b = film(1, `${FOREIGN}\\2024`, 'Civil War', 3, { year: 2024 });
  ids.y22 = film(1, `${FOREIGN}\\2021-2022`, 'Batman', 40, { year: 2022 });
  ids.y22b = film(1, `${FOREIGN}\\2021-2022`, 'Dune', 41, { year: 2021 });
  ids.h1 = film(1, `${FOREIGN}\\رعب\\كل الرعب`, 'It', 50, { year: 2017, genre: 2 });
  ids.h2 = film(1, `${FOREIGN}\\رعب\\كل الرعب`, 'Us', 51, { year: 2019, genre: 2 });
  ids.hid = film(1, `${FOREIGN}\\قديم`, 'Hidden', 1);
  ids.hid2 = film(1, `${FOREIGN}\\قديم`, 'Hidden too', 1);
  db.prepare('INSERT INTO title_overrides (title_jf_id, hidden) VALUES (?, 1), (?, 1)').run(jf(ids.hid), jf(ids.hid2));
  buildSectionFolders(db, 1, [FOREIGN], 100);
  // section 2: two roots on two shares
  for (const [y, n] of [['2024', 'الحشاشين'], ['2024', 'جعفر العمدة']] as const) series(2, `${SER}\\${y}`, n, 3);
  series(2, `${SER}\\2023`, 'سره الباتع', 30);
  series(2, `${SER2}\\شامية`, 'باب الحارة', 300);
  series(2, `${SER2}\\شامية`, 'ضيعة ضايعة', 200);
  buildSectionFolders(db, 2, [`${SER}\\2024`, `${SER}\\2023`, `${SER2}\\شامية`], 100);
  // section 3: the library is a whole share
  film(3, `${SHARE}\\المنشد`, 'شيلة 1', 1);
  film(3, `${SHARE}\\المنشد`, 'شيلة 2', 2);
  film(3, `${SHARE}\\الزوامل`, 'زامل', 3);
  film(3, `${SHARE}\\الزوامل`, 'زامل 2', 4);
  buildSectionFolders(db, 3, [SHARE], 100);
});
afterEach(() => db.close());

const level = (section: number, f: number | null, showYears = true) => new FolderBrowser(db).level(section, f, { key: 'k', nowS: NOW, showYears });
const tiles = (section: number, f: number | null, showYears = true) => level(section, f, showYears).folders.map((t) => [t.name, t.count]);

describe('the folders of a section, level by level', () => {
  it('a section with one root: its folders are the first level; years first, the newest first, then by name; a folder of hidden works is not shown', () => {
    expect(level(1, null)).toMatchObject({ folder: null, crumbs: [] });
    expect(tiles(1, null)).toEqual([['2024', 2], ['2021-2022', 2], ['أكشن', 4], ['رعب', 2]]);
  });

  it('a tile: the folder it opens, its works, the poster of its newest one', () => {
    const t = level(1, null).folders;
    expect(t[0]).toEqual({ id: folderId(1, `${FOREIGN}\\2024`), name: '2024', count: 2, year: true, poster: { titleId: jf(ids.y24a), posterTag: `p${ids.y24a}` } });
    // أكشن holds its own works and مارفل's: Thor (5 days) is the newest under it
    expect(t[2]?.poster?.titleId).toBe(jf(ids.m2));
  });

  it('ق-15.6: a folder that is only a way through is opened below it, by its upper name', () => {
    const horror = level(1, null).folders.find((t) => t.name === 'رعب');
    expect(horror?.id).toBe(folderId(1, `${FOREIGN}\\رعب\\كل الرعب`));
    const l = level(1, horror?.id as number);
    expect(l).toEqual({ folder: { id: horror?.id, name: 'رعب' }, crumbs: [], folders: [] });
    // the upper folder's own address opens the same
    expect(level(1, folderId(1, `${FOREIGN}\\رعب`)).folder).toEqual({ id: horror?.id, name: 'رعب' });
  });

  it('a folder in a folder: its tiles, and the way down to it', () => {
    const action = folderId(1, `${FOREIGN}\\أكشن`);
    expect(level(1, action)).toMatchObject({ folder: { id: action, name: 'أكشن' }, crumbs: [] });
    expect(tiles(1, action)).toEqual([['مارفل', 2]]);
    const marvel = folderId(1, `${FOREIGN}\\أكشن\\مارفل`);
    expect(level(1, marvel)).toEqual({ folder: { id: marvel, name: 'مارفل' }, crumbs: [{ id: action, name: 'أكشن' }], folders: [] });
  });

  it('ق-15.5: the root itself, a folder no longer there, and a share are the top of the section', () => {
    const top = level(1, null);
    expect(level(1, folderId(1, FOREIGN))).toEqual(top);
    expect(level(1, 99_999)).toEqual(top);
    // a library that is a whole share: the share is never a tile nor a step (د2)
    expect(tiles(3, null)).toEqual([['الزوامل', 2], ['المنشد', 2]]);
    expect(level(3, folderId(3, SHARE)).folder).toBeNull();
    expect(level(3, folderId(3, `${SHARE}\\المنشد`))).toMatchObject({ folder: { name: 'المنشد' }, crumbs: [] });
  });

  it('an only root that is a way through: the section starts below it; a share among the roots stands for its folders', () => {
    db.raw.exec(`INSERT INTO sections (id, jf_id, jf_name, kind, status, browse_folders) VALUES (5, '${'e'.repeat(32)}', 'هندي', 'movies', 'active', 1), (6, '${'f'.repeat(32)}', 'منوعات', 'clips', 'active', 1)`);
    const IN = `${H}\\sa7-05\\SA7\\هندي`;
    film(5, `${IN}\\الكل\\شاروخان`, 'DDLJ', 1);
    film(5, `${IN}\\الكل\\شاروخان`, 'Devdas', 2);
    film(5, `${IN}\\الكل\\عامر خان`, 'Lagaan', 3);
    film(5, `${IN}\\الكل\\عامر خان`, 'PK', 4);
    buildSectionFolders(db, 5, [IN], 100);
    expect(tiles(5, null)).toEqual([['شاروخان', 2], ['عامر خان', 2]]);
    for (const f of [folderId(5, IN), folderId(5, `${IN}\\الكل`)]) expect(level(5, f)).toEqual(level(5, null));
    // above the top is the whole section, works without a folder included
    for (const f of [folderId(5, IN), folderId(5, `${IN}\\الكل`)]) expect(new FolderBrowser(db).range(5, f, { key: 'k', nowS: NOW })).toBeNull();
    expect(level(5, folderId(5, `${IN}\\الكل\\شاروخان`))).toMatchObject({ folder: { name: 'شاروخان' }, crumbs: [] });
    const S3 = `${H}\\sa7-03`;
    film(6, `${S3}\\مقاطع`, 'a', 1);
    film(6, `${S3}\\مقاطع`, 'b', 1);
    film(6, `${S3}\\برامج`, 'c', 1);
    film(6, `${S3}\\برامج`, 'd', 1);
    film(6, `${H}\\sa7-04\\يوتيوب`, 'e', 1);
    film(6, `${H}\\sa7-04\\يوتيوب`, 'f', 1);
    buildSectionFolders(db, 6, [S3, `${H}\\sa7-04\\يوتيوب`], 100);
    expect(tiles(6, null)).toEqual([['برامج', 2], ['مقاطع', 2], ['يوتيوب', 2]]);
    expect(level(6, folderId(6, S3))).toEqual(level(6, null));
    expect(new FolderBrowser(db).range(6, folderId(6, S3), { key: 'k', nowS: NOW })).toBeNull();
  });

  it('roots on two shares: where those of one share meet (ق-14.15) and the other, each a tile; folded, the years are not shown and nothing else changes', () => {
    expect(tiles(2, null)).toEqual([['شامية', 2], ['مسلسلات', 3]]);
    expect(tiles(2, folderId(2, SER))).toEqual([['2024', 2], ['2023', 1]]);
    expect(tiles(2, folderId(2, SER), false)).toEqual([]);
    expect(tiles(2, null, false)).toEqual([['شامية', 2], ['مسلسلات', 3]]);
    expect(tiles(1, null, false)).toEqual([['أكشن', 4], ['رعب', 2]]);
  });

  it('ق-15.14: worked out once per version of the catalogue', () => {
    const b = new FolderBrowser(db);
    const before = b.level(1, null, { key: 'v1', nowS: NOW, showYears: true });
    db.prepare('INSERT INTO title_overrides (title_jf_id, hidden) VALUES (?, 1)').run(jf(ids.y24a));
    expect(b.level(1, null, { key: 'v1', nowS: NOW, showYears: true })).toEqual(before);
    expect(b.level(1, null, { key: 'v2', nowS: NOW, showYears: true }).folders[0]).toMatchObject({ name: '2024', count: 1, poster: { titleId: jf(ids.y24b) } });
  });

  it('the year of a folder named as years', () => {
    expect(['2024', '٢٠٢٣', '2021-2022', '2021 - 22', '2022+2021', 'أكشن', '2024 رمضان'].map(yearOf)).toEqual([2024, 2023, 2022, 2022, null, null, null]);
  });
});

describe('the routes (contract 3.4)', () => {
  const policy: StreamPolicy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
  let app: ReturnType<typeof buildApp>;
  beforeEach(() => {
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, syncRunning: () => false, stream: { now: () => NOW * 1000, policy: () => policy } });
  });
  afterEach(async () => app.close());
  const get = (url: string, headers: Record<string, string> = {}) => app.inject({ method: 'GET', url, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3', ...headers } });

  it('the folders of a level; a section not browsed by folders says so; not active or not a section: 404', async () => {
    const r = (await get('/api/sections/1/folders')).json();
    expect(r).toMatchObject({ browse: true, folder: null, crumbs: [] });
    expect(r.folders.map((t: { name: string }) => t.name)).toEqual(['2024', '2021-2022', 'أكشن', 'رعب']);
    const action = folderId(1, `${FOREIGN}\\أكشن`);
    expect((await get(`/api/sections/1/folders?f=${action}`)).json()).toMatchObject({ folder: { id: action, name: 'أكشن' }, folders: [{ name: 'مارفل' }] });
    expect((await get('/api/sections/4/folders')).json()).toEqual({ browse: false, folder: null, crumbs: [], folders: [] });
    db.raw.exec('UPDATE sections SET show_years = 0, updated_at = 5 WHERE id = 1');
    expect((await get('/api/sections/1/folders')).json().folders.map((t: { name: string }) => t.name)).toEqual(['أكشن', 'رعب']);
    db.raw.exec("UPDATE sections SET status = 'hidden' WHERE id = 1");
    expect((await get('/api/sections/1/folders')).statusCode).toBe(404);
    expect((await get('/api/sections/x/folders')).statusCode).toBe(404);
    expect((await get('/api/sections/2/folders?f=x')).statusCode).toBe(400);
  });

  it('ق-15.4: the works of a folder, with the sort and the filters; its genres and years counted within it', async () => {
    const action = folderId(1, `${FOREIGN}\\أكشن`);
    const all = (await get('/api/sections/1/items')).json();
    expect([all.total, all.folderId]).toEqual([10, null]);
    const r = (await get(`/api/sections/1/items?f=${action}&sort=name`)).json();
    expect([r.total, r.folderId, r.items.map((x: { name: string }) => x.name)]).toEqual([4, action, ['Die Hard', 'Heat', 'Iron Man', 'Thor']]);
    expect((await get(`/api/sections/1/items?f=${action}&yearFrom=2000&yearTo=2009`)).json().items.map((x: { name: string }) => x.name)).toEqual(['Iron Man']);
    const fl = (await get(`/api/sections/1/filters?f=${action}`)).json();
    expect(fl.genres).toEqual([{ id: 1, label: 'Action', count: 4 }]);
    expect(fl.years.map((y: { year: number }) => y.year)).toEqual([2011, 2008, 1995, 1988]);
    expect((await get('/api/sections/1/filters')).json().genres.map((g: { count: number }) => g.count)).toEqual([4, 2]);
    // a way through: the address of the upper folder narrows the same, and says which folder is open
    const horror = folderId(1, `${FOREIGN}\\رعب`);
    expect((await get(`/api/sections/1/items?f=${horror}`)).json()).toMatchObject({ total: 2, folderId: folderId(1, `${FOREIGN}\\رعب\\كل الرعب`) });
  });

  it('ق-15.9: a folder no longer there, the root, another section\'s folder, or a section not browsed: the whole section', async () => {
    for (const f of [99_999, folderId(1, FOREIGN), folderId(2, `${SER}\\2024`)]) expect((await get(`/api/sections/1/items?f=${f}`)).json()).toMatchObject({ total: 10, folderId: null });
    db.raw.exec('UPDATE sections SET browse_folders = 0, updated_at = 5 WHERE id = 1');
    expect((await get(`/api/sections/1/items?f=${folderId(1, `${FOREIGN}\\أكشن`)}`)).json()).toMatchObject({ total: 10, folderId: null });
    expect((await get(`/api/sections/1/filters?f=${folderId(1, `${FOREIGN}\\أكشن`)}`)).json().genres).toHaveLength(2);
    expect((await get('/api/sections/1/items?f=0')).statusCode).toBe(400);
  });

  it('ق-15.14: the ETag changes when the folders change alone, and when the owner switches the browsing', async () => {
    const first = await get('/api/sections/1/folders');
    const tag = String(first.headers.etag);
    expect((await get('/api/sections/1/folders', { 'if-none-match': tag })).statusCode).toBe(304);
    db.raw.exec("UPDATE catalog_folders SET display_name = 'أكشن وإثارة', built_at = 200 WHERE path LIKE '%أكشن'");
    // the version is kept 2 seconds: read it again through a new app
    await app.close();
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, syncRunning: () => false, stream: { now: () => NOW * 1000, policy: () => policy } });
    const again = await get('/api/sections/1/folders', { 'if-none-match': tag });
    expect(again.statusCode).toBe(200);
    expect(again.json().folders.map((t: { name: string }) => t.name)).toContain('أكشن وإثارة');
    const tag2 = String(again.headers.etag);
    db.raw.exec('UPDATE sections SET show_years = 0 WHERE id = 1');
    await app.close();
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, syncRunning: () => false, stream: { now: () => NOW * 1000, policy: () => policy } });
    expect((await get('/api/sections/1/folders', { 'if-none-match': tag2 })).statusCode).toBe(200);
  });
});

describe('the panel (T139.3)', () => {
  const PW = 'a-long-password-2026';
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  beforeEach(async () => {
    setPassword(db, 'fares', PW, NOW * 1000);
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, syncRunning: () => false, sessionSecret: 's'.repeat(64), admin: { now: () => NOW * 1000 } });
    const l = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
    cookie = String(l.headers['set-cookie']).split(';')[0] as string;
  });
  afterEach(async () => app.close());
  const admin = (method: 'GET' | 'PUT', url: string, payload?: unknown) => app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, 'x-sa7-admin': '1' }, ...(payload ? { payload } : {}) });

  it('the two switches, off and shown by default; saved; the first level previewed with the years marked', async () => {
    const list = (await admin('GET', '/api/admin/sections')).json();
    expect(list.sections.find((s: { id: number }) => s.id === 4)).toMatchObject({ browseFolders: false, showYears: true });
    expect((await admin('PUT', '/api/admin/sections/4', { browseFolders: true, showYears: false })).json()).toMatchObject({ browseFolders: true, showYears: false });
    expect((await admin('PUT', '/api/admin/sections/4', { browseFolders: 'yes' })).statusCode).toBe(422);
    const p = (await admin('GET', '/api/admin/sections/2/folders')).json();
    expect(p).toMatchObject({ browseFolders: true, showYears: true, foldersTotal: 4 });
    expect(p.folders.map((t: { name: string; year: boolean }) => [t.name, t.year])).toEqual([['شامية', false], ['مسلسلات', false]]);
    db.raw.exec('UPDATE sections SET show_years = 0 WHERE id = 1');
    expect((await admin('GET', '/api/admin/sections/1/folders')).json().folders.map((t: { name: string; year: boolean }) => [t.name, t.year])).toEqual([['2024', true], ['2021-2022', true], ['أكشن', false], ['رعب', false]]);
    expect((await admin('GET', '/api/admin/sections/999/folders')).statusCode).toBe(404);
  });
});
