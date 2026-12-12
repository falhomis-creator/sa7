// T069 — "إدارة الأقسام والترتيب" (FR-1601, FR-1602, FR-1605; contract 6.2): the admin routes and
// what subscribers see after each change (/api/home, /api/sections, their ETags).

import type { LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { SECTION_ICONS } from '../../src/admin/sections.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';

const NOW = 1_796_083_200; // 2026-12-01T00:00:00Z
const hex = (n: number, p = 'a') => `${p}${n.toString(16).padStart(31, '0')}`;
const PW = 'كلمة-سر-طويلة 2026';
/** T110: no speed policy of its own, so the general setting applies (download-serve.test.ts has the rest). */
const NO_RATE = { downloadRate: { mode: 'inherit', value: null }, downloadRateEffective: { mode: 'fixed', value: 1, from: 'global' } };

/**
 * Tabs from the migration: 1 أفلام, 2 مسلسلات, 3 منوعات, 4 صوتيات.
 * Sections: 1 أفلام عربية (tab 1, active) · 2 أفلام أجنبية (tab 1, pending) · 3 مسلسلات (tab 2, active)
 *           4 شيلات (tab 4, hidden) · 5 قديمة (tab 1, gone). One title in each but 5; two in 1.
 */
function seed(db: Db): void {
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status, tab_id, sort_order, jf_collection_type, last_synced_at, updated_at) VALUES
      (1, '${hex(1, 's')}', 'أفلام عربية', 'movies', 'active', 1, 1, 'movies', ${NOW}, ${NOW - 999}),
      (2, '${hex(2, 's')}', 'أفلام أجنبية', 'movies', 'pending', 1, 2, 'movies', ${NOW}, ${NOW - 999}),
      (3, '${hex(3, 's')}', 'مسلسلات', 'series', 'active', 2, 3, 'tvshows', NULL, ${NOW - 999}),
      (4, '${hex(4, 's')}', 'شيلات', 'audio', 'hidden', 4, 4, 'music', NULL, ${NOW - 999}),
      (5, '${hex(5, 's')}', 'قديمة', 'movies', 'gone', 1, 5, 'movies', NULL, ${NOW - 999});
  `);
  const t = db.prepare(
    `INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, quality, compat, lang_derived, season_count, episode_count)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'x', 1, '720p', 'web', NULL, 0, 0)`,
  );
  t.run(1, hex(1), 1, 'movie', 'فيلم 1', 'a', NOW - 100);
  t.run(2, hex(2), 1, 'movie', 'فيلم 2', 'b', NOW - 200);
  t.run(3, hex(3), 2, 'movie', 'فيلم أجنبي', 'c', NOW - 100);
  t.run(4, hex(4), 3, 'series', 'مسلسل', 'd', NOW - 100);
  t.run(5, hex(5), 4, 'audio', 'شيلة', 'e', NOW - 100);
}

let db: Db;
let app: ReturnType<typeof buildApp>;
let cookie: string;
/** The catalogue version is read again at most every 2 s: each subscriber request comes 3 s later. */
let clock = NOW * 1000;
/** When set, the admin's changes all happen at this moment (two changes in the same second). */
let pinned: number | null = null;
beforeEach(async () => {
  clock = NOW * 1000;
  pinned = null;
  db = openDatabase(':memory:');
  migrate(db);
  seed(db);
  setPassword(db, 'fares', PW, NOW * 1000);
  app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => pinned ?? clock }, stream: { now: () => clock } });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
});
afterEach(async () => {
  await app.close();
  db.close();
});

const admin = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, body?: unknown) =>
  app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) }, ...(body !== undefined ? { payload: body as object } : {}) });
const phone = (url: string, headers: Record<string, string> = {}) => (clock += 3000, app.inject({ method: 'GET', url, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3', ...headers } }));
const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;
const homeRows = async () => ((await phone('/api/home')).json() as { rows: { section: { id: number; name: string } }[] }).rows.map((r) => r.section);
const pub = async () => (await phone('/api/sections')).json() as { tabs: { id: number; name: string; icon: string | null; sectionIds: number[] }[]; sections: { id: number; name: string; icon: string | null; tabId: number | null }[] };
const order = () => (db.prepare('SELECT id FROM sections ORDER BY sort_order, id').all() as { id: number }[]).map((r) => Number(r.id));
const list = async () => (await admin('GET', '/api/admin/sections')).json() as { tabs: { id: number; name: string; visible: boolean; sortOrder: number }[]; sections: Record<string, unknown>[] };

describe('the guard covers these routes too', () => {
  it('a phone: 403; no session: 401; a change without X-Sa7-Admin: 403', async () => {
    expect((await app.inject({ url: '/api/admin/sections', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3', cookie } })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/admin/sections', remoteAddress: '127.0.0.1' })).statusCode).toBe(401);
    const noMarker = await app.inject({ method: 'PUT', url: '/api/admin/sections/1', remoteAddress: '127.0.0.1', headers: { cookie }, payload: { status: 'hidden' } });
    expect(noMarker.statusCode).toBe(403);
    expect(db.prepare('SELECT status FROM sections WHERE id = 1').get()).toEqual({ status: 'active' });
  });
});

describe('GET /api/admin/sections', () => {
  it('every tab and every section, whatever the status, in order, with what the owner needs to decide', async () => {
    const b = await list();
    expect(b.tabs).toEqual([
      { id: 1, name: 'أفلام', icon: 'film', visible: true, sortOrder: 1, download: false, ...NO_RATE },
      { id: 2, name: 'مسلسلات', icon: 'tv', visible: true, sortOrder: 2, download: false, ...NO_RATE },
      { id: 3, name: 'منوعات', icon: 'sparkles', visible: true, sortOrder: 3, download: false, ...NO_RATE },
      { id: 4, name: 'صوتيات', icon: 'music', visible: true, sortOrder: 4, download: false, ...NO_RATE },
    ]);
    expect(b.sections.map((s) => [s.id, s.status, s.itemCount])).toEqual([
      [1, 'active', 2],
      [2, 'pending', 1],
      [3, 'active', 1],
      [4, 'hidden', 1],
      [5, 'gone', 0],
    ]);
    expect(b.sections[0]).toEqual({
      id: 1, jfName: 'أفلام عربية', displayName: null, icon: null, kind: 'movies', tabId: 1, sortOrder: 1, status: 'active',
      langBadge: null, homeRow: true, trendingExcluded: false, browseFolders: false, showYears: true, itemCount: 2, collectionType: 'movies', lastSyncedAt: '2026-12-01T00:00:00.000Z',
      download: 'inherit', // T109: follows its tab, and every tab starts off (download-permission.test.ts)
      ...NO_RATE,
    });
  });
});

describe('PUT /api/admin/sections/{id}', () => {
  it('activating a new library shows it to subscribers (FR-1601); hiding takes it away', async () => {
    expect((await homeRows()).map((s) => s.id)).toEqual([1, 3]);
    const r = await admin('PUT', '/api/admin/sections/2', { status: 'active' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: 2, status: 'active' });
    expect((await homeRows()).map((s) => s.id)).toEqual([1, 2, 3]);
    expect((await admin('PUT', '/api/admin/sections/1', { status: 'hidden' })).statusCode).toBe(200);
    expect((await homeRows()).map((s) => s.id)).toEqual([2, 3]);
    expect((await pub()).sections.map((s) => s.id)).toEqual([2, 3]);
    expect((await phone(`/api/titles/${hex(1)}`)).statusCode).toBe(404);
    // the me counter follows
    expect((await admin('GET', '/api/admin/me')).json().alerts.pendingSections).toBe(0);
  });

  it('display name: shown everywhere; spaces trimmed; empty or null gives the Jellyfin name back', async () => {
    await admin('PUT', '/api/admin/sections/1', { displayName: '  أفلام الزمن الجميل  ' });
    expect((await homeRows())[0]).toEqual({ id: 1, name: 'أفلام الزمن الجميل', kind: 'movies' });
    expect((await pub()).sections[0]?.name).toBe('أفلام الزمن الجميل');
    expect((await admin('PUT', '/api/admin/sections/1', { displayName: '' })).json().displayName).toBeNull();
    await admin('PUT', '/api/admin/sections/1', { displayName: 'x' });
    expect((await admin('PUT', '/api/admin/sections/1', { displayName: null })).json().displayName).toBeNull();
    expect((await homeRows())[0]?.name).toBe('أفلام عربية');
  });

  it('home row off: gone from the home page, still in /api/sections', async () => {
    await admin('PUT', '/api/admin/sections/1', { homeRow: false });
    expect((await homeRows()).map((s) => s.id)).toEqual([3]);
    expect((await pub()).sections.map((s) => s.id)).toEqual([1, 3]);
  });

  it('the default language badge reaches the cards of titles whose file says nothing (FR-1002)', async () => {
    const card = async () => ((await phone('/api/home')).json().rows[0].items[0] as { badges: { lang: string | null } }).badges.lang;
    expect(await card()).toBeNull();
    await admin('PUT', '/api/admin/sections/1', { langBadge: 'dubbed' });
    expect(await card()).toBe('dubbed');
    await admin('PUT', '/api/admin/sections/1', { langBadge: null });
    expect(await card()).toBeNull();
  });

  it('icon, kind and trending exclusion are stored as given', async () => {
    const r = await admin('PUT', '/api/admin/sections/4', { icon: 'mic', kind: 'clips', trendingExcluded: true });
    expect(r.json()).toMatchObject({ icon: 'mic', kind: 'clips', trendingExcluded: true, status: 'hidden' });
    expect((await admin('PUT', '/api/admin/sections/4', { icon: null })).json().icon).toBeNull();
  });

  it('a section moved to another tab goes to the end of that tab; the whole order stays tab by tab', async () => {
    const r = await admin('PUT', '/api/admin/sections/3', { tabId: 1 });
    expect(r.json()).toMatchObject({ tabId: 1 });
    expect(order()).toEqual([1, 2, 5, 3, 4]);
    expect((await homeRows()).map((s) => s.id)).toEqual([1, 3]);
    await admin('PUT', '/api/admin/sections/1', { tabId: null });
    expect(order()).toEqual([2, 5, 3, 4, 1]);
  });

  it('refuses what is not a valid change, and changes nothing', async () => {
    const before = JSON.stringify(await list());
    const bad: [unknown, string][] = [
      [{}, 'body'],
      [{ status: 'pending' }, 'status'],
      [{ status: 'gone' }, 'status'],
      [{ displayName: 'x'.repeat(61) }, 'displayName'],
      [{ displayName: 'سطر\nثان' }, 'displayName'],
      [{ displayName: 5 }, 'displayName'],
      [{ icon: 'skull' }, 'icon'],
      [{ kind: 'documentary' }, 'kind'],
      [{ tabId: 99 }, 'tabId'],
      [{ tabId: 0 }, 'tabId'],
      [{ langBadge: 'arabic' }, 'langBadge'],
      [{ homeRow: 'yes' }, 'homeRow'],
      [{ status: 'hidden', jfName: 'renamed' }, 'body'],
      [{ status: 'hidden', sortOrder: 1 }, 'body'],
    ];
    for (const [body, field] of bad) {
      const r = await admin('PUT', '/api/admin/sections/1', body);
      expect(r.statusCode, JSON.stringify(body)).toBe(422);
      expect(code(r)).toBe('VALIDATION');
      expect(Object.keys(r.json().error.details), JSON.stringify(body)).toContain(field);
    }
    expect(JSON.stringify(await list())).toBe(before);
  });

  it('a display name of 60 letters is accepted (Arabic letters, not bytes)', async () => {
    expect((await admin('PUT', '/api/admin/sections/1', { displayName: 'م'.repeat(60) })).statusCode).toBe(200);
  });

  it('a library Jellyfin no longer has cannot be activated or hidden (409), its other settings can change', async () => {
    const r = await admin('PUT', '/api/admin/sections/5', { status: 'active' });
    expect(r.statusCode).toBe(409);
    expect(code(r)).toBe('CONFLICT');
    expect((await admin('PUT', '/api/admin/sections/5', { displayName: 'أرشيف' })).statusCode).toBe(200);
    expect(db.prepare('SELECT status FROM sections WHERE id = 5').get()).toEqual({ status: 'gone' });
  });

  it('an unknown section: 404', async () => {
    for (const id of ['99', 'abc', '1.5', '-1']) expect((await admin('PUT', `/api/admin/sections/${id}`, { status: 'active' })).statusCode, id).toBe(404);
  });

  it('every icon name of the list is accepted', async () => {
    for (const icon of SECTION_ICONS) expect((await admin('PUT', '/api/admin/sections/1', { icon })).statusCode, icon).toBe(200);
  });
});

describe('PUT /api/admin/sections/order (the result of a drag)', () => {
  const all = (o: Record<string, number[]>) => ({ tabs: Object.entries(o).map(([id, sectionIds]) => ({ id: id === 'none' ? null : Number(id), sectionIds })) });

  it('reorders inside a tab and moves between tabs in one go; home rows follow', async () => {
    const r = await admin('PUT', '/api/admin/sections/order', all({ 1: [5, 2], 2: [3, 1], 4: [4] }));
    expect(r.statusCode).toBe(200);
    expect(r.json().sections.map((s: { id: number; tabId: number; sortOrder: number }) => [s.id, s.tabId, s.sortOrder])).toEqual([
      [5, 1, 1],
      [2, 1, 2],
      [3, 2, 3],
      [1, 2, 4],
      [4, 4, 5],
    ]);
    expect((await homeRows()).map((s) => s.id)).toEqual([3, 1]);
    expect((await pub()).tabs.find((t) => t.id === 2)?.sectionIds).toEqual([3, 1]);
  });

  it('sections without a tab come last', async () => {
    await admin('PUT', '/api/admin/sections/order', all({ none: [1], 1: [2, 5], 2: [3], 4: [4] }));
    expect(order()).toEqual([2, 5, 3, 4, 1]);
    expect(db.prepare('SELECT tab_id FROM sections WHERE id = 1').get()).toEqual({ tab_id: null });
  });

  it('refuses a section missing, listed twice or unknown, a tab twice or unknown, and changes nothing', async () => {
    const before = order();
    const bad = [
      all({ 1: [1, 2], 2: [3], 4: [4] }), // 5 missing
      all({ 1: [1, 2, 5], 2: [3, 1], 4: [4] }), // 1 twice
      all({ 1: [1, 2, 5, 77], 2: [3], 4: [4] }), // unknown
      all({ 1: [1, 2, 5], 99: [3], 4: [4] }), // unknown tab
      { tabs: [{ id: 1, sectionIds: [1, 2] }, { id: 1, sectionIds: [5] }, { id: 2, sectionIds: [3] }, { id: 4, sectionIds: [4] }] },
      { tabs: 'x' },
      {},
    ];
    for (const b of bad) {
      const r = await admin('PUT', '/api/admin/sections/order', b);
      expect(r.statusCode, JSON.stringify(b)).toBe(422);
    }
    expect(order()).toEqual(before);
    expect((db.prepare('SELECT tab_id FROM sections ORDER BY id').all() as { tab_id: number }[]).map((r) => r.tab_id)).toEqual([1, 1, 2, 4, 1]);
  });
});

describe('tabs', () => {
  it('add: at the end, 201; the name must be new, 1-30 letters', async () => {
    const r = await admin('POST', '/api/admin/tabs', { name: ' مسرحيات ', icon: 'theater' });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({ id: 5, name: 'مسرحيات', icon: 'theater', visible: true, sortOrder: 5, download: false, ...NO_RATE });
    for (const body of [{ name: 'أفلام' }, { name: '   ' }, { name: 'ت'.repeat(31) }, { name: 'x', icon: 'nope' }, {}, { name: 'x', extra: 1 }]) {
      expect((await admin('POST', '/api/admin/tabs', body)).statusCode, JSON.stringify(body)).toBe(422);
    }
    expect((await list()).tabs).toHaveLength(5);
  });

  it('rename, icon, hide: subscribers see it at once (the ETag changes)', async () => {
    const first = await phone('/api/sections');
    const etag = String(first.headers.etag);
    expect((await phone('/api/sections', { 'if-none-match': etag })).statusCode).toBe(304);
    const r = await admin('PUT', '/api/admin/tabs/1', { name: 'سينما', icon: 'star' });
    expect(r.json()).toEqual({ id: 1, name: 'سينما', icon: 'star', visible: true, sortOrder: 1, download: false, ...NO_RATE });
    const after = await phone('/api/sections', { 'if-none-match': etag });
    expect(after.statusCode).toBe(200);
    expect(after.json().tabs[0]).toMatchObject({ id: 1, name: 'سينما', icon: 'star' });
    await admin('PUT', '/api/admin/tabs/1', { visible: false });
    expect((await pub()).tabs.map((t) => t.id)).toEqual([2]);
    expect((await admin('PUT', '/api/admin/tabs/2', { name: 'سينما' })).statusCode).toBe(422);
    expect((await admin('PUT', '/api/admin/tabs/99', { name: 'x' })).statusCode).toBe(404);
    expect((await admin('PUT', '/api/admin/tabs/1', {})).statusCode).toBe(422);
  });

  it('two changes in the same second still change the ETag (swapping two tabs)', async () => {
    const etag = String((await phone('/api/sections')).headers.etag);
    await admin('PUT', '/api/admin/tabs/order', { ids: [2, 1, 3, 4] });
    const e2 = String((await phone('/api/sections')).headers.etag);
    expect(e2).not.toBe(etag);
    // two edits of one section in the same second, the subscriber reading in between
    pinned = clock;
    await admin('PUT', '/api/admin/sections/1', { displayName: 'أ' });
    const e3 = String((await phone('/api/sections')).headers.etag);
    await admin('PUT', '/api/admin/sections/1', { displayName: 'ب' });
    const r = await phone('/api/sections', { 'if-none-match': e3 });
    expect(r.statusCode).toBe(200);
    expect(r.json().sections.find((x: { id: number }) => x.id === 1).name).toBe('ب');
  });

  it('reorder tabs: the sections follow their tab, home rows too', async () => {
    const r = await admin('PUT', '/api/admin/tabs/order', { ids: [2, 4, 3, 1] });
    expect(r.statusCode).toBe(200);
    expect(r.json().tabs.map((t: { id: number }) => t.id)).toEqual([2, 4, 3, 1]);
    expect(order()).toEqual([3, 4, 1, 2, 5]);
    expect((await homeRows()).map((s) => s.id)).toEqual([3, 1]);
    for (const ids of [[2, 4, 3], [2, 4, 3, 1, 1], [2, 4, 3, 9]]) expect((await admin('PUT', '/api/admin/tabs/order', { ids })).statusCode).toBe(422);
  });

  it('delete: only an empty tab (409 says how many sections are in it)', async () => {
    const r = await admin('DELETE', '/api/admin/tabs/1');
    expect(r.statusCode).toBe(409);
    expect(r.json().error.details).toEqual({ sections: 3 });
    expect((await admin('DELETE', '/api/admin/tabs/3')).statusCode).toBe(204);
    expect((await list()).tabs.map((t) => t.id)).toEqual([1, 2, 4]);
    expect((await admin('DELETE', '/api/admin/tabs/3')).statusCode).toBe(404);
  });
});

describe('FR-1605: nothing outside the portal\'s own tables', () => {
  it('the routes touch no file and call no one: Jellyfin is not asked, only the database changes', async () => {
    let jfAsked = 0;
    await app.close();
    app = buildApp({ db, build: 'test', jellyfinUp: async () => (jfAsked++, true), nas: async () => 'ok', syncRunning: () => false, admin: { now: () => NOW * 1000 } });
    const login = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
    cookie = String(login.headers['set-cookie']).split(';')[0] as string;
    await admin('PUT', '/api/admin/sections/2', { status: 'active', displayName: 'أجنبي' });
    await admin('PUT', '/api/admin/sections/order', { tabs: [{ id: 1, sectionIds: [2, 1, 5] }, { id: 2, sectionIds: [3] }, { id: 4, sectionIds: [4] }] });
    await admin('POST', '/api/admin/tabs', { name: 'جديد' });
    expect(jfAsked).toBe(0);
  });
});
