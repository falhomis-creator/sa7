// T070 — "الحماية والسرعة": GET/PUT /api/admin/settings and the change log (FR-301, FR-303; contract
// 6.4 steps 1, 2 and 5; T066 decisions m2-m4). The nginx keys come with T071 (nginx-manager.test.ts).

import type { LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { AppError } from '../../src/lib/errors.js';
import { DEFAULT_BLOCKED_AGENTS } from '../../src/stream/blocklist.js';
import { renderNginx } from '../../src/nginx/render.js';
import { nginxValues } from '../../src/nginx/values.js';
import type { Runner } from '../../src/nginx/apply.js';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { saveSettings } from '../../src/settings/save.js';

const NOW = 1_796_083_200;
const PW = 'كلمة-سر-طويلة 2026';
const hex = (n: number, p = 'a') => `${p}${n.toString(16).padStart(31, '0')}`;

let db: Db;
let app: ReturnType<typeof buildApp>;
let cookie: string;
let adminId: number;
beforeEach(async () => {
  db = openDatabase(':memory:');
  migrate(db);
  setPassword(db, 'fares', PW, NOW * 1000);
  adminId = Number((db.prepare("SELECT id FROM admin_users WHERE username = 'fares'").get() as { id: number }).id);
  // one film whose file is 30 Mbit/s: above the default ceiling (2048 KB/s at x1.5)
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status, tab_id, sort_order) VALUES (1, '${hex(1, 's')}', 'أفلام', 'movies', 'active', 1, 1);
    INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, quality, compat, season_count, episode_count)
      VALUES (1, '${hex(1)}', 1, 'movie', 'فيلم', 'a', ${NOW}, 'x', 1, '1080p', 'web', 0, 0);
    INSERT INTO media_files (jf_source_id, jf_item_id, title_id, version_index, file_name, container, quality, compat, bitrate, size, duration_s, audio_tracks, subtitle_tracks, seen_run)
      VALUES ('${hex(1, 'f')}', '${hex(1)}', 1, 0, 'f.mp4', 'mp4', '1080p', 'web', 30000000, 1, 100, '[]', '[]', 1);
  `);
  app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => NOW * 1000 }, stream: { now: () => NOW * 1000 } });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
});
afterEach(async () => {
  await app.close();
  db.close();
});

const req = (method: 'GET' | 'PUT', url: string, body?: unknown) =>
  app.inject({
    method,
    url,
    remoteAddress: '127.0.0.1',
    headers: { cookie, ...(method === 'PUT' ? { 'x-sa7-admin': '1' } : {}), ...(typeof body === 'string' ? { 'content-type': 'application/json' } : {}) },
    ...(body !== undefined ? { payload: body as object } : {}),
  });
const put = (changes: Record<string, unknown>) => req('PUT', '/api/admin/settings', { changes });
const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;
const stored = () => Object.fromEntries((db.prepare('SELECT key, value FROM settings ORDER BY key').all() as { key: string; value: string }[]).map((r) => [r.key, r.value]));
const audit = () => db.prepare('SELECT admin_user_id, key, old_value, new_value, result, message FROM settings_audit ORDER BY id').all() as unknown as { admin_user_id: number | null; key: string; old_value: string | null; new_value: string; result: string; message: string | null }[];

describe('GET /api/admin/settings', () => {
  it('every key with its value in effect (the defaults before any save) and its range', async () => {
    const r = await req('GET', '/api/admin/settings');
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b.values).toMatchObject({
      'stream.rate_factor': 1.5, 'stream.rate_min_kbps': 256, 'stream.rate_max_kbps': 2048, 'stream.burst_kb': 4096,
      'stream.conn_per_client': 3, 'stream.remux_max_sessions': 10, 'stream.blocked_agents': [...DEFAULT_BLOCKED_AGENTS],
      'maintenance.enabled': false, 'badges.new_days': 14, 'sync.nightly_at': '04:00',
    });
    expect(b.meta['stream.rate_max_kbps']).toEqual({ default: 2048, min: 256, max: 20480, unit: 'KB/s', reload: false, since: null });
    expect(b.meta['stream.conn_per_client']).toMatchObject({ reload: true, since: null });
    expect(b.meta['maintenance.enabled']).toMatchObject({ since: null });
    expect(b.meta['matches.enabled']).toMatchObject({ since: null }); // T101
    expect(b.meta['trending.min_devices']).toMatchObject({ since: null }); // T105
    expect(b.meta['suggest.min_rating']).toMatchObject({ since: null }); // T107
    // T110: the general download speed; no key waits for a task any more
    expect(b.values).toMatchObject({ 'dl.rate_mode': 'fixed', 'dl.rate_mbps': 1, 'dl.rate_percent': 50, 'dl.ratio_max_mbps': 4, 'dl.conn_per_client': 1 });
    expect(b.meta['dl.rate_mbps']).toEqual({ default: 1, min: 0, max: 100, unit: 'MB/s', reload: false, since: null });
    expect(b.meta['dl.conn_per_client']).toMatchObject({ default: 1, reload: true });
    expect(Object.keys(b.values)).not.toContain('dl.rate_kbps');
    expect(Object.keys(b.values)).not.toContain('dl.allowed_exts');
    expect(Object.values(b.meta as Record<string, { since: string | null }>).every((m) => m.since === null)).toBe(true);
  });

  it('a stored value that is no longer valid shows (and runs) the default', async () => {
    db.prepare(`INSERT INTO settings (key, value) VALUES ('stream.rate_max_kbps', '99999999'), ('badges.new_days', '"14"')`).run();
    const b = (await req('GET', '/api/admin/settings')).json();
    expect([b.values['stream.rate_max_kbps'], b.values['badges.new_days']]).toEqual([2048, 14]);
  });
});

describe('PUT /api/admin/settings', () => {
  it('saves, logs "applied" with the admin, answers the values now in effect', async () => {
    const r = await put({ 'stream.rate_max_kbps': 3072, 'stream.rate_factor': 2, 'stream.burst_kb': 0 });
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b).toMatchObject({ applied: ['stream.rate_max_kbps', 'stream.rate_factor', 'stream.burst_kb'], reloaded: false });
    expect(b.values).toMatchObject({ 'stream.rate_max_kbps': 3072, 'stream.rate_factor': 2, 'stream.burst_kb': 0 });
    expect(stored()).toEqual({ 'stream.burst_kb': '0', 'stream.rate_factor': '2', 'stream.rate_max_kbps': '3072' });
    expect(audit()).toEqual([
      { admin_user_id: adminId, key: 'stream.rate_max_kbps', old_value: null, new_value: '3072', result: 'applied', message: null },
      { admin_user_id: adminId, key: 'stream.rate_factor', old_value: null, new_value: '2', result: 'applied', message: null },
      { admin_user_id: adminId, key: 'stream.burst_kb', old_value: null, new_value: '0', result: 'applied', message: null },
    ]);
  });

  it('a new ceiling reaches playback at once, without waiting for the settings cache (FR-302)', async () => {
    const files = async () => ((await app.inject({ url: `/api/titles/${hex(1)}`, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3' } })).json() as { files: { highBitrate: boolean }[] }).files;
    expect((await files())[0]?.highBitrate).toBe(true);
    await put({ 'stream.rate_max_kbps': 20480 });
    expect((await files())[0]?.highBitrate).toBe(false);
  });

  it('the blocked programs list: trimmed, lower case, each once; an empty list is allowed', async () => {
    const r = await put({ 'stream.blocked_agents': [' IDM/ ', 'idm/', 'Wget', 'aria2'] });
    expect(r.json().values['stream.blocked_agents']).toEqual(['idm/', 'wget', 'aria2']);
    expect(stored()['stream.blocked_agents']).toBe(JSON.stringify(['idm/', 'wget', 'aria2'])); // stored cleaned, not as typed
    expect(audit()[0]?.new_value).toBe(JSON.stringify([' IDM/ ', 'idm/', 'Wget', 'aria2'])); // as the owner wrote it
    expect((await put({ 'stream.blocked_agents': [] })).json().values['stream.blocked_agents']).toEqual([]);
  });

  it('refuses out of range, wrong type, unknown and not-yet keys: nothing saved, each key logged "rejected" (m2)', async () => {
    const bad: [string, unknown][] = [
      ['stream.rate_factor', 0.9],
      ['stream.rate_factor', 1.55],
      ['stream.rate_min_kbps', 63],
      ['stream.rate_max_kbps', '3072'],
      ['stream.burst_kb', -1],
      ['stream.remux_max_sessions', 41],
      ['stream.blocked_agents', 'wget'],
      ['stream.blocked_agents', ['x']],
      ['stream.blocked_agents', Array.from({ length: 201 }, (_, i) => `a${i}`)],
      ['stream.blocked_agents', ['ok', 'bad\nline']],
      ['sync.nightly_at', '25:00'],
      ['stream.conn_per_client', 4], // nginx is not managed by this test backend
      ['maintenance.enabled', true], // the maintenance files are not managed by this test backend
      ['trending.min_devices', 0],
      ['suggest.min_rating', 10.5],
      ['dl.rate_kbps', 512], // gone with T110
      ['dl.allowed_exts', ['.apk']],
      ['dl.rate_mode', 'smart'],
      ['dl.rate_mode', 1],
      ['dl.rate_mbps', -0.1],
      ['dl.rate_mbps', 100.1],
      ['dl.rate_mbps', 0.05],
      ['dl.rate_mbps', '1'],
      ['dl.rate_percent', 4],
      ['dl.rate_percent', 201],
      ['dl.rate_percent', 33.5],
      ['dl.ratio_max_mbps', 101],
      ['dl.ratio_max_mbps', -1],
      ['nope', 1],
      ['constructor', 1],
    ];
    for (const [key, value] of bad) {
      const r = await put({ [key]: value });
      expect(r.statusCode, `${key}=${JSON.stringify(value)}`).toBe(422);
      expect(code(r)).toBe('VALIDATION');
      expect(Object.keys(r.json().error.details), key).toEqual([key]);
    }
    // a "__proto__" key never reaches the route: Fastify's JSON parser refuses it (400)
    expect((await req('PUT', '/api/admin/settings', '{"changes":{"__proto__":{"x":1}}}')).statusCode).toBe(400);
    expect(stored()).toEqual({});
    expect(audit().map((a) => [a.key, a.result])).toEqual(bad.map(([k]) => [k, 'rejected']));
    expect(audit().find((a) => a.key === 'stream.conn_per_client')?.message).toContain('nginx is not managed');
    expect(audit().find((a) => a.key === 'maintenance.enabled')?.message).toContain('maintenance files are not managed');
  });

  it('one bad value refuses the whole save; the good keys are logged as not saved (m2)', async () => {
    const r = await put({ 'stream.rate_max_kbps': 3000, 'stream.burst_kb': 99_999_999 });
    expect(Object.keys(r.json().error.details)).toEqual(['stream.burst_kb']);
    expect(stored()).toEqual({});
    expect(audit().map((a) => [a.key, a.result, a.message?.startsWith('not saved')])).toEqual([
      ['stream.rate_max_kbps', 'rejected', true],
      ['stream.burst_kb', 'rejected', false],
    ]);
  });

  it('the speed floor may not be above the ceiling, counting what is already saved', async () => {
    await put({ 'stream.rate_max_kbps': 1024 });
    const r = await put({ 'stream.rate_min_kbps': 2000 });
    expect(r.statusCode).toBe(422);
    expect(r.json().error.details).toEqual({ 'stream.rate_min_kbps': expect.stringContaining('1024') });
    expect((await put({ 'stream.rate_min_kbps': 2000, 'stream.rate_max_kbps': 2048 })).statusCode).toBe(200);
  });

  it('a second save: old_value is what was saved before', async () => {
    await put({ 'stream.rate_max_kbps': 3072 });
    await put({ 'stream.rate_max_kbps': 4096 });
    expect(audit().map((a) => [a.old_value, a.new_value])).toEqual([
      [null, '3072'],
      ['3072', '4096'],
    ]);
  });

  it('a body that is not { changes: {...} }, or an empty save: 422', async () => {
    for (const body of [{}, { changes: [] }, { changes: 'x' }, { 'stream.burst_kb': 0 }, { changes: {}, extra: 1 }, { changes: {} }]) {
      expect((await req('PUT', '/api/admin/settings', body)).statusCode, JSON.stringify(body)).toBe(422);
    }
    expect(stored()).toEqual({});
  });

  it('only from the server, signed in, with X-Sa7-Admin', async () => {
    expect((await app.inject({ method: 'PUT', url: '/api/admin/settings', remoteAddress: '127.0.0.1', headers: { cookie }, payload: { changes: { 'stream.burst_kb': 0 } } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/admin/settings', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3', cookie } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/admin/settings', remoteAddress: '127.0.0.1' })).statusCode).toBe(401);
    expect(stored()).toEqual({});
  });
});

describe('GET /api/admin/settings/audit', () => {
  it('newest first, with the values as JSON and who saved', async () => {
    await put({ 'stream.rate_max_kbps': 3072 });
    await put({ 'stream.burst_kb': 99_999_999 });
    const items = (await req('GET', '/api/admin/settings/audit?limit=5')).json().items;
    expect(items).toEqual([
      { changedAt: '2026-12-01T00:00:00.000Z', key: 'stream.burst_kb', oldValue: null, newValue: 99_999_999, result: 'rejected', message: expect.any(String), admin: 'fares' },
      { changedAt: '2026-12-01T00:00:00.000Z', key: 'stream.rate_max_kbps', oldValue: null, newValue: 3072, result: 'applied', message: null, admin: 'fares' },
    ]);
    expect((await req('GET', '/api/admin/settings/audit?limit=1')).json().items).toHaveLength(1);
    for (const q of ['?limit=x', '?limit=-1', '?limit=1e3']) expect((await req('GET', `/api/admin/settings/audit${q}`)).statusCode, q).toBe(400);
  });
});

describe('settings/save.ts (what T071 wraps)', () => {
  it('a NGINX_REJECTED from the nginx step undoes the save and logs "rolled_back" with its output', () => {
    const applied: string[][] = [];
    let err: unknown;
    try {
      saveSettings(
        {
          db,
          adminUserId: null,
          inTx: () => {
            expect(stored()).toEqual({ 'stream.burst_kb': '8' }); // visible inside the transaction
            throw new AppError('NGINX_REJECTED', { details: { output: 'nginx: [emerg] boom' } });
          },
          onApplied: (k) => applied.push(k),
        },
        { 'stream.burst_kb': 8 },
      );
    } catch (e) {
      err = e;
    }
    expect((err as AppError).code).toBe('NGINX_REJECTED');
    expect(stored()).toEqual({});
    expect(applied).toEqual([]);
    expect(audit()).toEqual([{ admin_user_id: null, key: 'stream.burst_kb', old_value: null, new_value: '8', result: 'rolled_back', message: 'nginx: [emerg] boom' }]);
    expect(db.inTransaction).toBe(false);
  });

  it('an extra check per key refuses like the registry does', () => {
    const applied: string[][] = [];
    expect(() => saveSettings({ db, adminUserId: null, extraCheck: (k) => (k === 'stream.burst_kb' ? 'no' : null), onApplied: (k) => applied.push(k) }, { 'stream.burst_kb': 8 })).toThrow(AppError);
    expect(audit()[0]).toMatchObject({ result: 'rejected', message: 'no' });
    expect(applied).toEqual([]); // the caches are dropped only after a save that happened
  });
});

describe('T071: the route with the nginx settings manager', () => {
  it('stream.conn_per_client: file written, nginx tested and reloaded, "applied"; nginx refusing: 422 NGINX_REJECTED, nothing saved', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'sa7-route-'));
    try {
      mkdirSync(path.join(root, 'nginx', 'conf'), { recursive: true });
      mkdirSync(path.join(root, 'live'));
      const env = { SA7_ROOT: root, SA7_LIVE_DIR: path.join(root, 'live'), JELLYFIN_PORTAL_TOKEN: 'f00d'.repeat(8), JELLYFIN_PORTAL_USER_ID: 'b'.repeat(32) } as NodeJS.ProcessEnv;
      for (const [n, t] of renderNginx(nginxValues(env, null))) writeFileSync(path.join(root, 'nginx', 'conf', n), t);
      const seen: string[][] = [];
      let testStatus = 0;
      const run = ((_e: string, args: string[]) => {
        seen.push(args.slice(4));
        return args.includes('-t') ? { status: testStatus, output: testStatus ? 'nginx: [emerg] refused' : 'test is successful' } : { status: 0, output: '' };
      }) as Runner;
      await app.close();
      app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => NOW * 1000 }, nginx: { env, run, exe: 'nginx' } });
      const login = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
      cookie = String(login.headers['set-cookie']).split(';')[0] as string;

      const r = await put({ 'stream.conn_per_client': 5 });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toMatchObject({ applied: ['stream.conn_per_client'], reloaded: true, values: { 'stream.conn_per_client': 5 } });
      expect(seen).toEqual([['-t'], ['-s', 'reload']]);
      expect(readFileSync(path.join(root, 'nginx', 'conf', 'sa7-dynamic.conf'), 'utf8')).toMatch(/^limit_conn sa7_stream 5;$/m);

      testStatus = 1;
      const bad = await put({ 'stream.conn_per_client': 7 });
      expect(bad.statusCode).toBe(422);
      expect(bad.json().error).toMatchObject({ code: 'NGINX_REJECTED', details: { output: 'nginx: [emerg] refused', step: 'test' } });
      expect(stored()['stream.conn_per_client']).toBe('5');
      expect(readFileSync(path.join(root, 'nginx', 'conf', 'sa7-dynamic.conf'), 'utf8')).toMatch(/^limit_conn sa7_stream 5;$/m);
      expect(audit().map((a) => a.result)).toEqual(['applied', 'rolled_back']);
      // a backend-only key still never runs nginx
      seen.length = 0;
      expect((await put({ 'stream.burst_kb': 1024 })).json().reloaded).toBe(false);
      expect(seen).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
