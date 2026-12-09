// T135.1 — «نافذة الهوتسبوت» (FR-1617; decision ق-12; contract 3.13) end to end: the file the backend
// writes, served by a real nginx to the hotspot pages' origin, following the owner's changes at once.
// Skipped where no nginx is found (like nginx.test.ts).

import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { PROMO_FILE, type Promo } from '../../src/hotspot/promo.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { nginxArgs } from '../../src/nginx/apply.js';
import { renderNginx } from '../../src/nginx/render.js';
import { nginxValues } from '../../src/nginx/values.js';

function findNginx(): string | null {
  if (process.env.SA7_TEST_NGINX) return process.env.SA7_TEST_NGINX;
  if (process.platform === 'win32') return null;
  const r = spawnSync('sh', ['-c', 'command -v nginx'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}
const NGINX = findNginx();
const PW = 'كلمة-سر-طويلة 2026';
const BUILT_IN = readFileSync(path.resolve(import.meta.dirname, '../../../frontend/public/maintenance.html'), 'utf8');

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}
function call(port: number, url: string, o: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const data = o.body === undefined ? undefined : JSON.stringify(o.body);
    const req = http.request(
      { host: '127.0.0.1', port, path: url, method: o.method ?? 'GET', agent: false, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(data)) } : {}), ...o.headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      },
    );
    req.on('error', reject);
    req.end(data);
  });
}
const listen = (s: http.Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));
async function freePort(): Promise<number> {
  const s = http.createServer();
  const p = await listen(s);
  await new Promise((r) => s.close(r));
  return p;
}

describe.skipIf(!NGINX)('«نافذة الهوتسبوت» through a real nginx (T135.1)', () => {
  let root: string;
  let port: number;
  let db: Db;
  let app: ReturnType<typeof buildApp>;
  let cookie = '';
  const jellyfin = http.createServer((_q, r) => r.writeHead(404).end());
  const nginxDir = () => path.join(root, 'nginx');
  const file = () => path.join(root, 'data', PROMO_FILE);
  // the hotspot's own page asks from its address: another origin
  const HOTSPOT = { Origin: 'http://sa7.com' };

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'sa7-hs-nginx-'));
    for (const d of ['frontend/dist', 'data', 'live', 'cache/img', 'nginx/conf', 'nginx/logs', 'nginx/temp']) mkdirSync(path.join(root, d), { recursive: true });
    writeFileSync(path.join(root, 'frontend/dist/index.html'), '<!doctype html><title>sa7</title>');
    writeFileSync(path.join(root, 'frontend/dist/maintenance.html'), BUILT_IN);
    const mime = ['/etc/nginx/mime.types', path.join(path.dirname(NGINX as string), 'conf', 'mime.types')].find((f) => existsSync(f));
    if (!mime) throw new Error('mime.types not found next to nginx');
    cpSync(mime, path.join(root, 'nginx/conf/mime.types'));

    db = openDatabase(':memory:');
    migrate(db);
    setPassword(db, 'fares', PW);
    db.raw.exec(`INSERT INTO settings (key, value) VALUES ('cards.enabled', 'true'), ('cards.predict.enabled', 'true');
      INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي 200', 1);
      INSERT INTO card_batches (id, pool_id, lines, added, duplicates, invalid, created_at) VALUES (1, 1, 2, 2, 0, 0, 1);
      INSERT INTO cards (code, pool_id, batch_id) VALUES ('K-1', 1, 1), ('K-2', 1, 1);
      INSERT INTO competitions (id, provider, provider_code, name, enabled) VALUES (900, 'football-data', 'TST', 'دوري التجربة', 1);`);
    db.prepare("INSERT INTO matches (id, provider, provider_match_id, competition_id, home, away, kickoff_at, status, manual) VALUES (1, 'football-data', 'fd-1', 900, 'الهلال', 'النصر', ?, 'scheduled', 0)").run(Math.floor(Date.now() / 1000) + 6 * 3600);
    const jfPort = await listen(jellyfin);
    const backendPort = await freePort();
    port = await freePort();
    const env = {
      SA7_ROOT: root, SA7_LIVE_DIR: path.join(root, 'live'), SA7_PORT: String(backendPort), SA7_PUBLIC_PORT: String(port),
      JELLYFIN_URL: `http://127.0.0.1:${jfPort}`, JELLYFIN_PORTAL_TOKEN: 'f00d'.repeat(8), JELLYFIN_PORTAL_USER_ID: 'b'.repeat(32),
    } as NodeJS.ProcessEnv;
    app = buildApp({
      db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false,
      nginx: { env, exe: NGINX as string },
      maintenance: { dataDir: path.join(root, 'data'), builtInPage: path.join(root, 'frontend/dist/maintenance.html') },
      hotspot: { file: file(), everyMs: 3_600_000 },
    });
    await app.listen({ port: backendPort, host: '127.0.0.1' });

    for (const [name, text] of renderNginx(nginxValues(env, db.raw))) writeFileSync(path.join(root, 'nginx/conf', name), text);
    spawnSync('chmod', ['-R', 'a+rX', root]);
    for (const d of ['cache/img', 'nginx/temp']) chmodSync(path.join(root, d), 0o777);
    const s = spawnSync(NGINX as string, nginxArgs(nginxDir(), ['-g', 'daemon on;']), { encoding: 'utf8' });
    if (s.status !== 0) throw new Error(`nginx start: ${s.stderr}`);
    for (let i = 0; i < 50; i++) {
      if (await call(port, '/').then(() => true, () => false)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const login = await call(port, '/api/admin/login', { method: 'POST', headers: { 'X-Sa7-Admin': '1' }, body: { username: 'fares', password: PW } });
    expect(login.status).toBe(200);
    cookie = String(login.headers['set-cookie']).split(';')[0] as string;
  }, 30_000);

  afterAll(async () => {
    if (root) spawnSync(NGINX as string, nginxArgs(nginxDir(), ['-s', 'stop']));
    await app?.close();
    jellyfin.close();
    db?.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  const admin = () => ({ cookie, 'X-Sa7-Admin': '1' });
  const save = (changes: Record<string, unknown>) => call(port, '/api/admin/settings', { method: 'PUT', headers: admin(), body: { changes } });
  const promo = () => call(port, '/api/public/hotspot-promo', { headers: HOTSPOT });
  const settle = () => new Promise((r) => setTimeout(r, 50));

  it('the file as the backend wrote it, as JSON, open to the hotspot\'s origin, cached 15 seconds, no cookie', async () => {
    const r = await promo();
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/json; charset=utf-8');
    expect(r.headers['access-control-allow-origin']).toBe('*');
    expect(r.headers['access-control-allow-credentials']).toBeUndefined();
    expect(r.headers['cache-control']).toBe('public, max-age=15');
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(r.headers.etag).toBeTruthy();
    expect(r.headers.server).toBe('nginx');
    expect(r.body).toBe(readFileSync(file(), 'utf8'));
    expect(JSON.parse(r.body)).toMatchObject({ v: 1, on: true, items: [] });
    // the same file again: 304 for a phone that has it
    const again = await call(port, '/api/public/hotspot-promo', { headers: { ...HOTSPOT, 'If-None-Match': String(r.headers.etag) } });
    expect(again.status).toBe(304);
    expect((await call(port, '/api/public/hotspot-promo', { method: 'HEAD' })).status).toBe(200);
  });

  it('only GET: a POST is refused, and nothing else under /api/public/ answers', async () => {
    const post = await call(port, '/api/public/hotspot-promo', { method: 'POST', body: {} });
    expect(post.status).toBe(403);
    // answered by nginx itself: never a request to the backend (it would add X-Sa7-Build)
    for (const url of ['/api/public/other', '/api/public/hotspot-promo.json']) {
      const r = await call(port, url);
      expect(r.status, url).toBe(404);
      expect(r.headers['x-sa7-build'], url).toBeUndefined();
    }
  });

  it('a match opened, the owner\'s switch and maintenance reach the answer at once', async () => {
    const opened = await call(port, '/api/admin/cards/rounds', { method: 'POST', headers: admin(), body: { matchId: 1, kind: 'score', poolId: 1, winners: 1, commit: true } });
    expect(opened.status).toBe(201);
    await settle();
    const withMatch = JSON.parse((await promo()).body) as Promo;
    expect(withMatch.items.map((x) => [x.title, x.cta.path])).toEqual([['الهلال × النصر', '/?src=hs#predict']]);
    expect((await promo()).body).not.toMatch(/K-1|عادي|winners|lottery/);

    expect((await save({ 'hotspot.promo.enabled': false })).status).toBe(200);
    await settle();
    expect(JSON.parse((await promo()).body)).toEqual({ v: 1, ttl: 15, on: false, note: null, items: [] });
    expect((await save({ 'hotspot.promo.enabled': true })).status).toBe(200);

    // maintenance: the answer stays 200 (not the maintenance page) and says on: false
    expect((await save({ 'maintenance.enabled': true })).status).toBe(200);
    await settle();
    const m = await promo();
    expect(m.status).toBe(200);
    expect(JSON.parse(m.body)).toMatchObject({ on: false });
    expect((await save({ 'maintenance.enabled': false })).status).toBe(200);
    await settle();
    expect(JSON.parse((await promo()).body)).toMatchObject({ on: true, items: [{ title: 'الهلال × النصر' }] });
  }, 20_000);

  it('no file yet: an empty answer that says on, never the front end\'s page; nothing in the access log', async () => {
    const text = readFileSync(file(), 'utf8');
    rmSync(file());
    const r = await promo();
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/^application\/json/);
    expect(r.headers['access-control-allow-origin']).toBe('*');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(JSON.parse(r.body)).toEqual({ v: 1, ttl: 15, on: true, note: null, items: [] });
    writeFileSync(file(), text);
    // the access log is written in buffers: stop nginx's buffering by reopening the log
    spawnSync(NGINX as string, nginxArgs(nginxDir(), ['-s', 'reopen']));
    await new Promise((r2) => setTimeout(r2, 300));
    const log = existsSync(path.join(nginxDir(), 'logs', 'access.log')) ? readFileSync(path.join(nginxDir(), 'logs', 'access.log'), 'utf8') : '';
    expect(log).toContain('/api/admin/settings');
    expect(log).toContain('/api/public/other');
    // the answers of the path itself, GET, HEAD, the refused POST, the empty one: none is written
    expect(log).not.toMatch(/"[A-Z]+ \/api\/public\/hotspot-promo"/);
  });
});
