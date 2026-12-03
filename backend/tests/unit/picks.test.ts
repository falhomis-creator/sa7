// T106 — The owner's picks (FR-902; contract 6.7): adding a work of the catalogue, the note, on and
// off, the order, removing, what the list says about a work that is hidden or gone, and the door.
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { NOTE_MAX, PICKS_MAX } from '../../src/stats/picks.js';

const NOW = 1_796_083_200;
const PW = 'a-long-password-2026';
const id = (n: number) => n.toString(16).padStart(32, '0');
let db: Db;
let app: ReturnType<typeof buildApp>;
let cookie: string;
let clock = NOW * 1000;

beforeEach(async () => {
  clock = NOW * 1000;
  db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, display_name, kind, status) VALUES
      (1, '${id(0xa1)}', 'yemeni', 'المسلسلات اليمنية', 'series', 'active'),
      (2, '${id(0xa2)}', 'الأفلام العربية', NULL, 'movies', 'active'),
      (3, '${id(0xa3)}', 'قسم موقوف', NULL, 'movies', 'hidden');
  `);
  const title = db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, year, rating, added_at, search_text, seen_run) VALUES (?, ?, ?, ?, ?, 'x', ?, ?, 0, 'x', 1)`);
  title.run(1, id(1), 1, 'series', 'غربة البن', 2021, null);
  title.run(2, id(2), 2, 'movie', 'الكيف', 1985, 8.4);
  title.run(3, id(3), 2, 'movie', 'فيلم مخفي', 2001, 6);
  title.run(4, id(4), 3, 'movie', 'في قسم موقوف', null, null);
  db.prepare('INSERT INTO title_overrides (title_jf_id, hidden) VALUES (?, 1)').run(id(3));
  setPassword(db, 'fares', PW, NOW * 1000);
  app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => clock }, stream: { now: () => clock } });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
});
afterEach(async () => {
  await app.close();
  db.close();
});

type Pick = { id: number; titleId: string; note: string | null; active: boolean; title: { name: string; kind: string; year: number | null; rating: number | null; section: string; visible: boolean } | null };
const admin = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, body?: unknown) =>
  app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) }, ...(body !== undefined ? { payload: body as object } : {}) });
const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;
const details = (r: LightMyRequestResponse) => (r.json() as { error: { details: Record<string, string> } }).error.details;
const add = async (n: number, note?: string | null) => {
  const r = await admin('POST', '/api/admin/picks', { titleId: id(n), ...(note !== undefined ? { note } : {}) });
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as Pick;
};
const list = async () => ((await admin('GET', '/api/admin/picks')).json() as { items: Pick[] }).items;
const names = async () => (await list()).map((p) => p.title?.name ?? null);
const stored = () => db.prepare('SELECT title_jf_id, note, sort_order, active, created_at FROM picks ORDER BY sort_order, id').all();

describe('the owner picks a work', () => {
  it('a Yemeni series with no rating, with a line about it: in the list with what the page shows', async () => {
    const p = await add(1, '  كوميديا   يمنية خفيفة  ');
    expect(p).toEqual({
      id: p.id, titleId: id(1), note: 'كوميديا يمنية خفيفة', active: true,
      title: { name: 'غربة البن', kind: 'series', year: 2021, rating: null, section: 'المسلسلات اليمنية', visible: true },
    });
    expect(await list()).toEqual([p]);
    expect(stored()).toEqual([{ title_jf_id: id(1), note: 'كوميديا يمنية خفيفة', sort_order: 0, active: 1, created_at: NOW }]);
  });

  it('no note, an empty one or spaces: NULL; the id as Jellyfin writes it (dashes, capitals) is the same work', async () => {
    expect((await add(1)).note).toBeNull();
    expect((await add(2, '   ')).note).toBeNull();
    const dashed = `${id(3).slice(0, 8)}-${id(3).slice(8, 12)}-${id(3).slice(12, 16)}-${id(3).slice(16, 20)}-${id(3).slice(20)}`.toUpperCase();
    const r = await admin('POST', '/api/admin/picks', { titleId: dashed, note: null });
    expect(r.statusCode).toBe(201);
    expect((r.json() as Pick).titleId).toBe(id(3));
  });

  it('the newest first; the section by its shown name, or Jellyfin\'s when it has none', async () => {
    await add(1);
    await add(2);
    expect(await names()).toEqual(['الكيف', 'غربة البن']);
    expect((await list()).map((p) => p.title?.section)).toEqual(['الأفلام العربية', 'المسلسلات اليمنية']);
  });

  it('a work that is not in the catalogue: 404; the same work twice: 409; nothing written', async () => {
    const gone = await admin('POST', '/api/admin/picks', { titleId: id(99) });
    expect([gone.statusCode, code(gone)]).toEqual([404, 'NOT_FOUND']);
    const bad = await admin('POST', '/api/admin/picks', { titleId: 'not-an-id' });
    expect(bad.statusCode).toBe(404);
    await add(1);
    const twice = await admin('POST', '/api/admin/picks', { titleId: id(1), note: 'مرة أخرى' });
    expect([twice.statusCode, code(twice)]).toEqual([409, 'CONFLICT']);
    expect(stored()).toHaveLength(1);
    expect((await list())[0]?.note).toBeNull();
  });

  it(`a note of ${NOTE_MAX} characters is kept, one more is refused; a body with anything else is refused`, async () => {
    expect(NOTE_MAX).toBe(120);
    expect((await add(1, 'ن'.repeat(NOTE_MAX))).note).toHaveLength(NOTE_MAX);
    const long = await admin('POST', '/api/admin/picks', { titleId: id(2), note: 'ن'.repeat(NOTE_MAX + 1) });
    expect([long.statusCode, code(long)]).toEqual([422, 'VALIDATION']);
    expect(details(long)).toEqual({ note: '120 characters at most' });
    for (const body of [{}, { titleId: 5 }, { titleId: id(2), active: false }, { titleId: id(2), note: 5 }]) {
      const r = await admin('POST', '/api/admin/picks', body);
      expect([r.statusCode, code(r)], JSON.stringify(body)).toEqual([422, 'VALIDATION']);
    }
    expect(stored()).toHaveLength(1);
  });

  it(`${PICKS_MAX} works at most`, async () => {
    expect(PICKS_MAX).toBe(300);
    const ins = db.prepare('INSERT INTO picks (title_jf_id, sort_order) VALUES (?, ?)');
    for (let i = 0; i < PICKS_MAX - 1; i++) ins.run(id(1000 + i), i);
    await add(1);
    const r = await admin('POST', '/api/admin/picks', { titleId: id(2) });
    expect([r.statusCode, code(r)]).toEqual([422, 'VALIDATION']);
    expect(details(r)).toEqual({ titleId: '300 picks at most' });
  });
});

describe('what the list says about each work', () => {
  it('hidden by the owner, or in a section that is not active: still listed, marked not visible', async () => {
    await add(2);
    await add(3);
    await add(4);
    expect((await list()).map((p) => [p.title?.name, p.title?.visible])).toEqual([['في قسم موقوف', false], ['فيلم مخفي', false], ['الكيف', true]]);
  });

  it('hidden for a while (from the reports page): not visible until the time passes', async () => {
    await add(2);
    db.prepare('INSERT INTO title_overrides (title_jf_id, hidden, hidden_until) VALUES (?, 0, ?)').run(id(2), NOW + 600);
    expect((await list())[0]?.title?.visible).toBe(false);
    clock = (NOW + 600) * 1000;
    expect((await list())[0]?.title?.visible).toBe(true);
  });

  it('a work that left the catalogue keeps its line, with no title, and can be removed', async () => {
    const p = await add(2, 'كان هنا');
    await add(1);
    db.prepare('DELETE FROM titles WHERE jf_id = ?').run(id(2));
    expect(await list()).toEqual([expect.objectContaining({ titleId: id(1) }), { id: p.id, titleId: id(2), note: 'كان هنا', active: true, title: null }]);
    expect((await admin('DELETE', `/api/admin/picks/${p.id}`)).statusCode).toBe(204);
    expect(await names()).toEqual(['غربة البن']);
  });
});

describe('changing a pick', () => {
  it('the note alone, off and on alone, or both; what is not sent stays', async () => {
    const p = await add(1, 'أول');
    const off = await admin('PUT', `/api/admin/picks/${p.id}`, { active: false });
    expect(off.statusCode).toBe(200);
    expect(off.json()).toMatchObject({ id: p.id, note: 'أول', active: false });
    expect((await admin('PUT', `/api/admin/picks/${p.id}`, { note: '  ثانٍ  ' })).json()).toMatchObject({ note: 'ثانٍ', active: false });
    expect((await admin('PUT', `/api/admin/picks/${p.id}`, { note: null, active: true })).json()).toMatchObject({ note: null, active: true });
    expect((await admin('PUT', `/api/admin/picks/${p.id}`, {})).json()).toMatchObject({ note: null, active: true });
    expect(stored()).toEqual([{ title_jf_id: id(1), note: null, sort_order: 0, active: 1, created_at: NOW }]);
  });

  it('refuses a long note, another field or another work; a pick that does not exist is 404', async () => {
    const p = await add(1, 'أول');
    for (const body of [{ note: 'ن'.repeat(NOTE_MAX + 1) }, { titleId: id(2) }, { active: 'yes' }, { sortOrder: 4 }]) {
      const r = await admin('PUT', `/api/admin/picks/${p.id}`, body);
      expect([r.statusCode, code(r)], JSON.stringify(body)).toEqual([422, 'VALIDATION']);
    }
    expect((await list())[0]).toMatchObject({ note: 'أول', active: true });
    for (const bad of ['999', 'abc', '1234567890', '0x1']) {
      expect((await admin('PUT', `/api/admin/picks/${bad}`, { active: false })).statusCode, bad).toBe(404);
      expect((await admin('DELETE', `/api/admin/picks/${bad}`)).statusCode, bad).toBe(404);
    }
  });

  it('removing one leaves the others, and the work can be picked again', async () => {
    const a = await add(1);
    await add(2);
    expect((await admin('DELETE', `/api/admin/picks/${a.id}`)).statusCode).toBe(204);
    expect(await names()).toEqual(['الكيف']);
    expect((await admin('DELETE', `/api/admin/picks/${a.id}`)).statusCode).toBe(404);
    await add(1);
    expect(await names()).toEqual(['غربة البن', 'الكيف']);
  });
});

describe('the order', () => {
  it('every pick once, in the order given; the list comes back in it', async () => {
    const a = await add(1);
    const b = await add(2);
    const c = await add(3);
    const r = await admin('PUT', '/api/admin/picks/order', { ids: [a.id, c.id, b.id] });
    expect(r.statusCode).toBe(200);
    expect((r.json() as { items: Pick[] }).items.map((p) => p.id)).toEqual([a.id, c.id, b.id]);
    expect((await list()).map((p) => p.id)).toEqual([a.id, c.id, b.id]);
    // and a new one still goes first
    const d = await add(4);
    expect((await list()).map((p) => p.id)).toEqual([d.id, a.id, c.id, b.id]);
  });

  it('refuses a list that misses one, repeats one, names one that is not there, or is not a list of numbers', async () => {
    const a = await add(1);
    const b = await add(2);
    for (const ids of [[a.id], [a.id, a.id], [a.id, 999], [a.id, b.id, 999], ['1', '2'], 'x']) {
      const r = await admin('PUT', '/api/admin/picks/order', { ids });
      expect([r.statusCode, code(r)], JSON.stringify(ids)).toEqual([422, 'VALIDATION']);
    }
    expect(details(await admin('PUT', '/api/admin/picks/order', { ids: [a.id] }))).toEqual({ ids: 'every pick exactly once' });
    expect((await list()).map((p) => p.id)).toEqual([b.id, a.id]);
  });
});

describe('the door (contract 6.1)', () => {
  it('no session: 401; a subscriber\'s address: refused; a change without the admin header: refused; nothing for subscribers', async () => {
    const anon = await app.inject({ method: 'GET', url: '/api/admin/picks', remoteAddress: '127.0.0.1' });
    expect(anon.statusCode).toBe(401);
    const outside = await app.inject({ method: 'GET', url: '/api/admin/picks', remoteAddress: '127.0.0.1', headers: { cookie, 'x-real-ip': '10.9.67.3' } });
    expect(outside.statusCode).toBeGreaterThanOrEqual(400);
    const noHeader = await app.inject({ method: 'POST', url: '/api/admin/picks', remoteAddress: '127.0.0.1', headers: { cookie }, payload: { titleId: id(1) } });
    expect(noHeader.statusCode).toBeGreaterThanOrEqual(400);
    expect(stored()).toEqual([]);
    expect((await app.inject({ method: 'GET', url: '/api/picks', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3' } })).statusCode).toBe(404);
  });
});
