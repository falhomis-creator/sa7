// T107 — The genres in /admin (decision y6; contract 6.7): the shown name and the suggestion flag,
// how they reach the subscribers (the catalogue's version moves), and that the sync keeps them.
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { LABEL_MAX } from '../../src/admin/genres.js';
import { buildApp } from '../../src/app.js';
import { CatalogVersion } from '../../src/catalog/routes.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';

const NOW = 1_796_083_200;
const PW = 'a-long-password-2026';
const id = (n: number) => n.toString(16).padStart(32, '0');
let db: Db;
let app: ReturnType<typeof buildApp>;
let cookie: string;

beforeEach(async () => {
  db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES (1, '${id(0xa1)}', 'أفلام', 'movies', 'active'), (2, '${id(0xa2)}', 'off', 'movies', 'hidden');
    INSERT INTO genres (id, name, label, suggest) VALUES (1, 'Comedy', 'كوميدي', 1), (2, 'Horror', NULL, 1), (3, 'Western', NULL, 1), (4, 'Action', NULL, 1);
  `);
  const t = db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, rating, added_at, search_text, seen_run) VALUES (?, ?, ?, 'movie', ?, 'x', 8, 0, 'x', 1)`);
  t.run(1, id(1), 1, 'أ');
  t.run(2, id(2), 1, 'ب');
  t.run(3, id(3), 2, 'في قسم مخفي');
  db.raw.exec('INSERT INTO title_genres (title_id, genre_id) VALUES (1, 1), (2, 1), (1, 2), (3, 3), (3, 2), (1, 4), (2, 4)');
  setPassword(db, 'fares', PW, NOW * 1000);
  app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => NOW * 1000 }, stream: { now: () => NOW * 1000 } });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
});
afterEach(async () => {
  await app.close();
  db.close();
});

const admin = (method: 'GET' | 'PUT', url: string, body?: unknown) =>
  app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) }, ...(body !== undefined ? { payload: body as object } : {}) });
const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;
const stored = () => db.prepare('SELECT id, label, suggest FROM genres ORDER BY id').all();

describe('GET /api/admin/genres', () => {
  it('every genre, the most titles a subscriber can see first, with its Jellyfin name and shown name', async () => {
    const r = await admin('GET', '/api/admin/genres');
    expect(r.json()).toEqual({
      items: [
        { id: 4, name: 'Action', label: null, suggest: true, titles: 2 }, // a tie: by the shown name
        { id: 1, name: 'Comedy', label: 'كوميدي', suggest: true, titles: 2 },
        { id: 2, name: 'Horror', label: null, suggest: true, titles: 1 },
        { id: 3, name: 'Western', label: null, suggest: true, titles: 0 },
      ],
    });
  });
});

describe('PUT /api/admin/genres/{id}', () => {
  it('a name of his own, spaces squeezed; empty brings Jellyfin\'s back; suggest alone; what is not sent stays', async () => {
    expect((await admin('PUT', '/api/admin/genres/2', { label: '  رعب   وتشويق ' })).json()).toEqual({ id: 2, name: 'Horror', label: 'رعب وتشويق', suggest: true, titles: 1 });
    expect((await admin('PUT', '/api/admin/genres/2', { suggest: false })).json()).toMatchObject({ label: 'رعب وتشويق', suggest: false });
    expect((await admin('PUT', '/api/admin/genres/1', { label: '   ' })).json()).toMatchObject({ label: null, suggest: true });
    expect((await admin('PUT', '/api/admin/genres/1', { label: null, suggest: true })).json()).toMatchObject({ label: null, suggest: true });
    expect((await admin('PUT', '/api/admin/genres/3', {})).json()).toMatchObject({ label: null, suggest: true });
    // a name alone leaves a genre out of the suggestion as it was
    expect((await admin('PUT', '/api/admin/genres/2', { label: 'رعب' })).json()).toMatchObject({ label: 'رعب', suggest: false });
    expect(stored()).toEqual([{ id: 1, label: null, suggest: 1 }, { id: 2, label: 'رعب', suggest: 0 }, { id: 3, label: null, suggest: 1 }, { id: 4, label: null, suggest: 1 }]);
  });

  it(`${LABEL_MAX} characters kept, one more refused; another field or type refused; an unknown genre 404`, async () => {
    expect(LABEL_MAX).toBe(40);
    expect((await admin('PUT', '/api/admin/genres/1', { label: 'ت'.repeat(LABEL_MAX) })).statusCode).toBe(200);
    for (const body of [{ label: 'ت'.repeat(LABEL_MAX + 1) }, { suggest: 'no' }, { name: 'x' }, { label: 5 }]) {
      const r = await admin('PUT', '/api/admin/genres/1', body);
      expect([r.statusCode, code(r)], JSON.stringify(body)).toEqual([422, 'VALIDATION']);
    }
    expect(stored()[0]).toEqual({ id: 1, label: 'ت'.repeat(LABEL_MAX), suggest: 1 });
    for (const bad of ['99', 'x', '-1', '0x1', '1e0', '1.0']) expect((await admin('PUT', `/api/admin/genres/${bad}`, { suggest: false })).statusCode, bad).toBe(404);
  });

  it('protected like every admin route: no session 401, no header refused', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/admin/genres', remoteAddress: '127.0.0.1' })).statusCode).toBe(401);
    const r = await app.inject({ method: 'PUT', url: '/api/admin/genres/1', remoteAddress: '127.0.0.1', headers: { cookie }, payload: { suggest: false } });
    expect(r.statusCode).toBeGreaterThanOrEqual(400);
    expect(stored()[0]).toEqual({ id: 1, label: 'كوميدي', suggest: 1 });
  });
});

describe('what the subscribers see', () => {
  it('the shown name in a section\'s genre buttons and in the suggestion; leaving out hides it from the suggestion only', async () => {
    await admin('PUT', '/api/admin/genres/2', { label: 'رعب' });
    const phone = (u: string) => app.inject({ method: 'GET', url: u, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3' } }).then((r) => r.json());
    const section = await phone('/api/sections/1/filters');
    expect(JSON.stringify(section)).toContain('رعب');
    expect((await phone('/api/suggest/options')).genres.map((g: { label: string }) => g.label)).toEqual(['Action', 'كوميدي', 'رعب']);
    await admin('PUT', '/api/admin/genres/2', { suggest: false });
    expect((await phone('/api/suggest/options')).genres.map((g: { label: string }) => g.label)).toEqual(['Action', 'كوميدي']);
    expect(JSON.stringify(await phone('/api/sections/1/filters'))).toContain('رعب');
  });

  it('a change of name or flag moves the catalogue\'s version (so the phones get it within two seconds)', () => {
    let ms = NOW * 1000;
    const v = new CatalogVersion(db, 'b', () => ms);
    const seen = [v.get()];
    for (const sql of ["UPDATE genres SET label = 'رعب' WHERE id = 2", 'UPDATE genres SET suggest = 0 WHERE id = 2', 'UPDATE genres SET label = NULL WHERE id = 2']) {
      db.raw.exec(sql);
      ms += 2000;
      seen.push(v.get());
    }
    expect(new Set(seen).size).toBe(4);
  });
});
