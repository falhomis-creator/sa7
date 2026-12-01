import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp, safeUrl } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { JellyfinError } from '../../src/jellyfin/client.js';
import { AppError } from '../../src/lib/errors.js';
import { nasProbe, type ProbeState } from '../../src/routes/health.js';

let app: FastifyInstance;
let db: Db;
afterEach(async () => {
  await app?.close();
});

function make(o: { jf?: boolean; nas?: ProbeState; running?: boolean; brokenDb?: boolean } = {}): FastifyInstance {
  db = openDatabase(':memory:');
  migrate(db);
  app = buildApp({
    db,
    build: 'abc1234',
    jellyfinUp: async () => o.jf ?? true,
    nas: async () => o.nas ?? 'ok',
    syncRunning: () => o.running ?? false,
  });
  // Routes that throw, for the error handler.
  app.get('/api/test/app-error', async () => {
    throw new AppError('FILE_MISSING');
  });
  app.get('/api/test/jf-down', async () => {
    throw new JellyfinError('unreachable', 'cannot reach Jellyfin: ECONNREFUSED');
  });
  app.get('/api/test/bug', async () => {
    throw new Error('secret internal detail');
  });
  app.post('/api/test/body', { schema: { body: { type: 'object', required: ['n'], properties: { n: { type: 'integer', minimum: 1 } } } } }, async () => ({ ok: true }));
  if (o.brokenDb) db.close();
  return app;
}
const fromServer = { remoteAddress: '127.0.0.1' };
const fromPhone = { remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3' } };

describe('standard headers (contract §1.5)', () => {
  it('every reply carries the build and a request id; /api is not cached', async () => {
    const r = await make().inject({ url: '/api/health', ...fromServer });
    expect(r.headers['x-sa7-build']).toBe('abc1234');
    expect(r.headers['x-request-id']).toMatch(/^[A-Za-z0-9_-]{8}$/);
    expect(r.headers['cache-control']).toBe('no-store');
  });
  it('ignores a request id sent by the client', async () => {
    const r = await make().inject({ url: '/api/health', headers: { 'request-id': 'evil' } });
    expect(r.headers['x-request-id']).not.toBe('evil');
  });
});

describe('error replies (contract §1.3, §7)', () => {
  it('turn AppError into the standard body with the Arabic message', async () => {
    const r = await make().inject({ url: '/api/test/app-error' });
    expect(r.statusCode).toBe(409);
    expect(r.json()).toEqual({ error: { code: 'FILE_MISSING', message: 'هذا العمل غير متاح حالياً.', details: null } });
  });
  it('answer 503 JELLYFIN_DOWN when Jellyfin is unreachable', async () => {
    const r = await make().inject({ url: '/api/test/jf-down' });
    expect(r.statusCode).toBe(503);
    expect(r.json().error.code).toBe('JELLYFIN_DOWN');
  });
  it('hide unexpected errors behind INTERNAL', async () => {
    const r = await make().inject({ url: '/api/test/bug' });
    expect(r.statusCode).toBe(500);
    expect(r.json()).toEqual({ error: { code: 'INTERNAL', message: 'حدث خطأ، حاول مرة أخرى.', details: null } });
    expect(r.body).not.toContain('secret internal detail');
  });
  it('report invalid input as VALIDATION with details, and broken JSON as BAD_REQUEST', async () => {
    const a = make();
    const bad = await a.inject({ method: 'POST', url: '/api/test/body', payload: { n: 0 } });
    expect(bad.statusCode).toBe(422);
    expect(bad.json().error.code).toBe('VALIDATION');
    expect(bad.json().error.details).toBeTruthy();
    const broken = await a.inject({ method: 'POST', url: '/api/test/body', headers: { 'content-type': 'application/json' }, payload: '{nope' });
    expect(broken.statusCode).toBe(400);
    expect(broken.json().error.code).toBe('BAD_REQUEST');
  });
  it('answer unknown paths with NOT_FOUND', async () => {
    const r = await make().inject({ url: '/api/nothing-here' });
    expect(r.statusCode).toBe(404);
    expect(r.json().error.code).toBe('NOT_FOUND');
  });
});

describe('GET /api/health (contract §3.1)', () => {
  it('gives every detail to the server itself', async () => {
    const a = make({ running: true });
    db.raw.exec(`INSERT INTO sync_runs (kind, source, status, finished_at) VALUES ('full', 'boot', 'ok', 1796083200);`);
    const r = await a.inject({ url: '/api/health', ...fromServer });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({
      status: 'ok', build: 'abc1234', db: 'ok', jellyfin: 'ok', nas: 'ok',
      catalog: { titles: 0, lastSyncAt: '2026-12-01T00:00:00.000Z', lastFullSyncAt: '2026-12-01T00:00:00.000Z', syncRunning: true },
    });
  });
  it('gives subscribers only status, build and time', async () => {
    const r = await make().inject({ url: '/api/health', ...fromPhone });
    expect(Object.keys(r.json()).sort()).toEqual(['build', 'status', 'time']);
  });
  it('is degraded, still 200, when Jellyfin or the NAS does not answer', async () => {
    const jf = await make({ jf: false }).inject({ url: '/api/health', ...fromServer });
    expect(jf.statusCode).toBe(200);
    expect(jf.json()).toMatchObject({ status: 'degraded', jellyfin: 'down' });
    await app.close();
    const nas = await make({ nas: 'down' }).inject({ url: '/api/health', ...fromServer });
    expect(nas.json()).toMatchObject({ status: 'degraded', nas: 'down' });
  });
  it('is down with 503 when the database cannot be read', async () => {
    const r = await make({ brokenDb: true }).inject({ url: '/api/health', ...fromServer });
    expect(r.statusCode).toBe(503);
    expect(r.json()).toMatchObject({ status: 'down', db: 'error' });
  });
});

describe('nasProbe', () => {
  const withFile = (): Db => {
    const d = openDatabase(':memory:');
    migrate(d);
    d.raw.exec(`INSERT INTO sync_runs (kind, source) VALUES ('full', 'boot');
      INSERT INTO sections (jf_id, jf_name, kind) VALUES ('${'a'.repeat(32)}', 'x', 'movies');
      INSERT INTO titles (jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run) VALUES ('${'b'.repeat(32)}', 1, 'movie', 'x', 'x', 0, 'x', 1);
      INSERT INTO media_files (jf_source_id, jf_item_id, title_id, file_name, nas_path, seen_run)
        VALUES ('${'b'.repeat(32)}', '${'b'.repeat(32)}', 1, 'f.mkv', '\\\\192.168.50.233\\sa7-02\\الافلام\\f.mkv', 1);`);
    return d;
  };
  it('checks the folder of a catalogued file', async () => {
    const seen: string[] = [];
    expect(await nasProbe(withFile(), { statImpl: async (p) => seen.push(p) })()).toBe('ok');
    expect(seen).toEqual(['\\\\192.168.50.233\\sa7-02\\الافلام']);
  });
  it('is down when the share errors or hangs, unknown with an empty catalogue', async () => {
    expect(await nasProbe(withFile(), { statImpl: async () => Promise.reject(new Error('ENOENT')) })()).toBe('down');
    expect(await nasProbe(withFile(), { timeoutMs: 20, statImpl: () => new Promise(() => undefined) })()).toBe('down');
    const empty = openDatabase(':memory:');
    migrate(empty);
    expect(await nasProbe(empty)()).toBe('unknown');
  });
});

describe('safeUrl', () => {
  it('keeps grants out of the logs', () => {
    expect(safeUrl('/s/AWgKCUMDaw5gCQAB4kAAAQ.b0eqrQ4HSWBvQaJrDv8yHg/index.m3u8?x=1')).toBe('/s/AWgKCU…/index.m3u8');
    expect(safeUrl('/dl/AWgKCUMDaw5gCQAB4kAAAQ.b0eq/app.apk')).toBe('/dl/AWgKCU…/app.apk');
    expect(safeUrl('/api/search?q=كوميديا')).toBe('/api/search');
  });
});
