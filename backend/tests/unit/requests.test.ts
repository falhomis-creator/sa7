// T095 — Requests (FR-1101 to FR-1104): what the phones send and see, and the owner's page.
import { createHmac } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { startOfYemenDay } from '../../src/community/requests.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { clientHasher } from '../../src/lib/clientHash.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';
import { DEFAULT_BLOCKED_AGENTS, type StreamPolicy } from '../../src/stream/authorize.js';

// 2026-12-03 12:00 in Yemen
const NOON = Date.UTC(2026, 11, 3, 9, 0, 0) / 1000;
const PW = 'a-long-password-2026';
const FILM = 'f'.repeat(32);
const HIDDEN = 'e'.repeat(32);
let db: Db;
let app: ReturnType<typeof buildApp>;
let cookie: string;
let clock = NOON * 1000;
let policy: StreamPolicy;

beforeEach(async () => {
  clock = NOON * 1000;
  db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES (1, '${'a'.repeat(32)}', 'أفلام', 'movies', 'active'), (2, '${'b'.repeat(32)}', 'مخفي', 'movies', 'hidden');
    INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run) VALUES
      (1, '${FILM}', 1, 'movie', 'الرسالة', 'x', 1, 'x', 1), (2, '${HIDDEN}', 2, 'movie', 'مخفي', 'x', 1, 'x', 1);
  `);
  setPassword(db, 'fares', PW, clock);
  policy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
  app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, sessionSecret: 's'.repeat(64), admin: { now: () => clock }, stream: { now: () => clock, policy: () => policy } });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
});
afterEach(async () => {
  await app.close();
  db.close();
});

const ask = (ip: string, body: unknown) => app.inject({ method: 'POST', url: '/api/requests', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip }, payload: body as object });
const asked = async (ip: string, title: string, kind = 'movie', note?: string) => {
  const r = await ask(ip, { title, kind, ...(note !== undefined ? { note } : {}) });
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as { id: number; merged: boolean; status: string };
};
const states = async (ids: string, ip = '10.9.1.3') => app.inject({ method: 'GET', url: `/api/requests/status?ids=${ids}`, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip } });
const admin = (method: 'GET' | 'PUT' | 'POST', url: string, body?: unknown) =>
  app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) }, ...(body !== undefined ? { payload: body as object } : {}) });
const list = async (status = 'open') => (await admin('GET', `/api/admin/requests?status=${status}`)).json() as { items: { id: number; title: string; votes: number; status: string; notes: { text: string }[]; merged: { id: number }[]; linkedTitle: { id: string; name: string } | null }[]; counts: Record<string, number> };
const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;
const votes = () => db.prepare('SELECT request_id, client_hash, note FROM request_votes ORDER BY id').all() as { request_id: number; client_hash: string; note: string | null }[];

describe('a phone asks', () => {
  it('a new title: a request with one vote; the address is never stored, only its keyed hash', async () => {
    expect(await asked('10.9.1.3', '  مسلسل   الاخوة ', 'series', ' الموسم الثاني ')).toEqual({ id: 1, merged: false, status: 'new' });
    expect(db.prepare('SELECT title_text, title_key, kind, votes FROM requests').get()).toEqual({ title_text: 'مسلسل الاخوة', title_key: expect.any(String), kind: 'series', votes: 1 });
    const v = votes();
    expect(v).toEqual([{ request_id: 1, client_hash: clientHasher('s'.repeat(64))('10.9.1.3'), note: 'الموسم الثاني' }]);
    expect(v[0]?.client_hash).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(db.prepare('SELECT * FROM request_votes').all())).not.toContain('10.9.1.3');
  });

  it('the same title, other words in another order, from another phone: one request, two votes (FR-1102)', async () => {
    await asked('10.9.1.3', 'مسلسل الأخوة', 'series');
    expect(await asked('10.9.2.3', 'الاخوه مسلسل', 'series', 'بسرعة')).toEqual({ id: 1, merged: true, status: 'new' });
    // the same phone again: no second vote
    expect(await asked('10.9.2.3', 'مسلسل الأخوة', 'series')).toEqual({ id: 1, merged: true, status: 'new' });
    // another kind is another request
    expect((await asked('10.9.2.3', 'الأخوة', 'movie')).merged).toBe(false);
    const l = await list();
    expect(l.items.map((i) => [i.title, i.votes])).toEqual([['مسلسل الأخوة', 2], ['الأخوة', 1]]);
    expect(l.items[0]?.notes.map((n) => n.text)).toEqual(['بسرعة']);
  });

  it('five new votes a day per phone; the sixth looks the same and writes nothing; tomorrow (Yemen) again', async () => {
    for (let i = 1; i <= 5; i++) expect((await asked('10.9.1.3', `فيلم ${i}`)).id).toBe(i);
    expect(await asked('10.9.1.3', 'فيلم سادس')).toEqual({ id: 0, merged: false, status: 'new' });
    // over the limit, joining an open request: its number, no vote
    await asked('10.9.2.3', 'فيلم سابع');
    expect(await asked('10.9.1.3', 'فيلم سابع')).toEqual({ id: 6, merged: true, status: 'new' });
    expect(db.prepare('SELECT votes FROM requests WHERE id = 6').get()).toEqual({ votes: 1 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM requests').get()).toEqual({ n: 6 });
    // another phone is not counted with this one
    expect((await asked('10.9.3.3', 'فيلم ثامن')).id).toBe(7);
    // 23:59 in Yemen: still today; 00:00: a new day
    clock = (startOfYemenDay(NOON) + 86_400 - 1) * 1000;
    expect((await asked('10.9.1.3', 'فيلم تاسع')).id).toBe(0);
    clock = (startOfYemenDay(NOON) + 86_400) * 1000;
    expect((await asked('10.9.1.3', 'فيلم تاسع')).id).toBe(8);
  });

  it('the owner sets the limit', async () => {
    const r = await admin('PUT', '/api/admin/settings', { changes: { 'community.requests_per_day': 1 } });
    expect(r.statusCode, r.body).toBe(200);
    await asked('10.9.1.3', 'أ');
    expect((await asked('10.9.1.3', 'ب')).id).toBe(0);
  });

  it('what is refused', async () => {
    for (const body of [{ title: ' ', kind: 'movie' }, { title: 'x'.repeat(121), kind: 'movie' }, { title: '!!!', kind: 'movie' }, { title: 'x', kind: 'song' }, { title: 'x', kind: 'movie', note: 'y'.repeat(301) }, { title: 'x', kind: 'movie', extra: 1 }, {}]) {
      expect(code(await ask('10.9.1.3', body)), JSON.stringify(body)).toBe('VALIDATION');
    }
    expect(db.prepare('SELECT COUNT(*) AS n FROM requests').get()).toEqual({ n: 0 });
  });

  it('maintenance: 503 for the phones (contract 1.7), the owner\'s page works', async () => {
    await asked('10.9.1.3', 'أ');
    policy.maintenance = true;
    expect((await ask('10.9.1.3', { title: 'ب', kind: 'movie' })).statusCode).toBe(503);
    expect((await states('1')).statusCode).toBe(503);
    expect((await app.inject({ method: 'GET', url: '/api/announcements', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.1.3' } })).statusCode).toBe(503);
    expect((await list()).items).toHaveLength(1);
  });
});

describe('the phone asks how its requests stand (FR-1104)', () => {
  it('status and the words it asked; the card once done, if the title can be seen', async () => {
    await asked('10.9.1.3', 'الرسالة');
    await asked('10.9.1.3', 'مخفي');
    expect((await states('1,2,99')).json()).toEqual({ items: [
      { id: 1, status: 'new', text: 'الرسالة', kind: 'movie', title: null },
      { id: 2, status: 'new', text: 'مخفي', kind: 'movie', title: null },
    ] });
    await admin('PUT', '/api/admin/requests/1', { status: 'done', linkedTitleId: FILM });
    await admin('PUT', '/api/admin/requests/2', { status: 'done', linkedTitleId: HIDDEN });
    const items = (await states('1,2')).json().items;
    expect(items[0]).toMatchObject({ status: 'done', title: { id: FILM, name: 'الرسالة', kind: 'movie' } });
    expect(items[1]).toMatchObject({ status: 'done', title: null }); // its section is hidden
    // rejected after all: the link stays for the owner, the phone gets no card
    await admin('PUT', '/api/admin/requests/1', { status: 'rejected' });
    expect((await states('1')).json().items[0]).toMatchObject({ status: 'rejected', title: null });
  });

  it('a merged request answers with the one it went into, in its own words', async () => {
    await asked('10.9.1.3', 'الرساله فيلم');
    await asked('10.9.2.3', 'الرسالة');
    await admin('POST', '/api/admin/requests/1/merge', { into: 2 });
    await admin('PUT', '/api/admin/requests/2', { status: 'in_progress' });
    expect((await states('1')).json().items).toEqual([{ id: 1, status: 'in_progress', text: 'الرساله فيلم', kind: 'movie', title: null }]);
  });

  it('at most 50 numbers, numbers only', async () => {
    expect((await states(Array.from({ length: 51 }, (_, i) => i + 1).join(','))).statusCode).toBe(400);
    expect((await states('1,abc')).statusCode).toBe(400);
    expect((await states('')).json()).toEqual({ items: [] });
  });
});

describe('the owner', () => {
  it('by votes, then the latest vote; filters and counts', async () => {
    await asked('10.9.1.3', 'أ');
    await asked('10.9.1.3', 'ب');
    clock += 1000;
    await asked('10.9.2.3', 'ب');
    await asked('10.9.1.3', 'ج');
    await admin('PUT', '/api/admin/requests/3', { status: 'rejected', adminNote: 'غير متوفر' });
    expect((await list()).items.map((i) => i.title)).toEqual(['ب', 'أ']);
    expect((await list('rejected')).items.map((i) => i.title)).toEqual(['ج']);
    expect((await list('all')).items).toHaveLength(3);
    expect((await list()).counts).toEqual({ new: 2, in_progress: 0, done: 0, rejected: 1 });
    expect(code(await admin('GET', '/api/admin/requests?status=old'))).toBe('VALIDATION');
  });

  it('done needs the title; a title not in the library is refused; the link shows its name', async () => {
    await asked('10.9.1.3', 'الرسالة');
    let r = await admin('PUT', '/api/admin/requests/1', { status: 'done' });
    expect(r.json().error.details).toEqual({ linkedTitleId: 'done needs the title' });
    r = await admin('PUT', '/api/admin/requests/1', { status: 'done', linkedTitleId: 'd'.repeat(32) });
    expect(Object.keys(r.json().error.details)).toEqual(['linkedTitleId']);
    r = await admin('PUT', '/api/admin/requests/1', { status: 'done', linkedTitleId: FILM.toUpperCase() });
    expect(r.json()).toMatchObject({ status: 'done', linkedTitle: { id: FILM, name: 'الرسالة' } });
    // unlinking a done one is refused too
    expect(code(await admin('PUT', '/api/admin/requests/1', { linkedTitleId: null }))).toBe('VALIDATION');
    expect(code(await admin('PUT', '/api/admin/requests/1', { adminNote: 'x'.repeat(301) }))).toBe('VALIDATION');
    expect((await admin('PUT', '/api/admin/requests/99', { status: 'rejected' })).statusCode).toBe(404);
  });

  it('once done, the same title asked again is a new request', async () => {
    await asked('10.9.1.3', 'الرسالة');
    await admin('PUT', '/api/admin/requests/1', { status: 'done', linkedTitleId: FILM });
    expect(await asked('10.9.2.3', 'الرسالة')).toEqual({ id: 2, merged: false, status: 'new' });
    // reopening the done one while another is open: refused, merge instead
    const r = await admin('PUT', '/api/admin/requests/1', { status: 'new' });
    expect(r.json().error.details.status).toMatch(/request 2/);
  });

  it('merge: the votes move (one per phone), the merged one leaves the list, chains follow, new asks join the kept one', async () => {
    await asked('10.9.1.3', 'باب الحارة', 'series');
    await asked('10.9.2.3', 'باب الحاره ١', 'series');
    await asked('10.9.1.3', 'باب الحارة الجزء', 'series');
    await asked('10.9.3.3', 'باب الحارة الجزء', 'series');
    // 1 <- 3 then 2 <- 1: everything in 2
    expect((await admin('POST', '/api/admin/requests/3/merge', { into: 1 })).json()).toMatchObject({ id: 1, votes: 2, merged: [{ id: 3 }] });
    const kept = (await admin('POST', '/api/admin/requests/1/merge', { into: 2 })).json();
    expect(kept).toMatchObject({ id: 2, votes: 3 });
    expect(kept.merged.map((m: { id: number }) => m.id)).toEqual([1, 3]);
    expect((await list()).items.map((i) => i.id)).toEqual([2]);
    expect(votes().every((v) => v.request_id === 2)).toBe(true);
    // a new phone asking with the words of a merged one: a vote on the kept one
    expect(await asked('10.9.4.3', 'الجزء باب الحارة', 'series')).toEqual({ id: 2, merged: true, status: 'new' });
    expect((await list()).items[0]?.votes).toBe(4);
    for (const [id, body] of [[2, { into: 2 }], [2, { into: 1 }], [1, { into: 2 }], [2, { into: 99 }], [2, {}]] as const) {
      expect(code(await admin('POST', `/api/admin/requests/${id}/merge`, body)), JSON.stringify([id, body])).toBe('VALIDATION');
    }
    expect((await admin('POST', '/api/admin/requests/99/merge', { into: 2 })).statusCode).toBe(404);
    // the header counts the new ones only, merged ones aside (T097)
    await admin('PUT', '/api/admin/requests/2', { status: 'in_progress' });
    await asked('10.9.5.3', 'فيلم جديد');
    expect((await admin('GET', '/api/admin/me')).json().alerts.requests).toBe(1);
  });

  it('from a phone the owner\'s routes are refused', async () => {
    const r = await app.inject({ method: 'GET', url: '/api/admin/requests', remoteAddress: '10.9.1.3' });
    expect(r.statusCode).toBe(403);
  });
});

describe('helpers', () => {
  it('midnight in Yemen', () => {
    expect(new Date(startOfYemenDay(NOON) * 1000).toISOString()).toBe('2026-12-02T21:00:00.000Z');
    const justBefore = Date.UTC(2026, 11, 3, 20, 59, 59) / 1000;
    expect(startOfYemenDay(justBefore)).toBe(startOfYemenDay(NOON));
    expect(startOfYemenDay(justBefore + 1)).toBe(startOfYemenDay(NOON) + 86_400);
  });
  it('the hash: keyed, 16 characters, the same for the same address', () => {
    const h = clientHasher('k'.repeat(64));
    expect(h('10.9.1.3')).toBe(h('10.9.1.3'));
    expect(h('10.9.1.3')).not.toBe(clientHasher('j'.repeat(64))('10.9.1.3'));
    expect(h('10.9.1.3')).toMatch(/^[0-9a-f]{16}$/);
    // data-model: HMAC-SHA256(key, address), the key derived from the secret with "sa7 client hash v1"
    const key = createHmac('sha256', 'k'.repeat(64)).update('sa7 client hash v1').digest();
    expect(h('10.9.1.3')).toBe(createHmac('sha256', key).update('10.9.1.3').digest('hex').slice(0, 16));
  });
});
