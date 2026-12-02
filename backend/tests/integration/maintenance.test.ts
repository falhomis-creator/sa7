// T072 — Maintenance end to end with a real nginx in front of the real backend (FR-304, contract 1.7):
// the owner turns it on and off from /api/admin/settings THROUGH nginx, and a phone sees the
// change at once, without any nginx reload. Skipped where no nginx is found (like nginx.test.ts).

import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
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

describe.skipIf(!NGINX)('maintenance with a real nginx and the real backend', () => {
  let root: string;
  let port: number;
  let db: Db;
  let app: ReturnType<typeof buildApp>;
  let cookie = '';
  const jellyfin = http.createServer((_q, r) => r.writeHead(404).end());
  const nginxDir = () => path.join(root, 'nginx');

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'sa7-mt-nginx-'));
    for (const d of ['frontend/dist', 'data', 'live', 'cache/img', 'nginx/conf', 'nginx/logs', 'nginx/temp']) mkdirSync(path.join(root, d), { recursive: true });
    writeFileSync(path.join(root, 'frontend/dist/index.html'), '<!doctype html><title>sa7</title>');
    writeFileSync(path.join(root, 'frontend/dist/maintenance.html'), BUILT_IN);
    writeFileSync(path.join(root, 'live/live1.m3u8'), '#EXTM3U');
    const mime = ['/etc/nginx/mime.types', path.join(path.dirname(NGINX as string), 'conf', 'mime.types')].find((f) => existsSync(f));
    if (!mime) throw new Error('mime.types not found next to nginx');
    cpSync(mime, path.join(root, 'nginx/conf/mime.types'));

    db = openDatabase(':memory:');
    migrate(db);
    setPassword(db, 'fares', PW);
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
    // the owner signs in through nginx, as from the server's browser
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

  const save = (changes: Record<string, unknown>) => call(port, '/api/admin/settings', { method: 'PUT', headers: { cookie, 'X-Sa7-Admin': '1' }, body: { changes } });
  const masterPid = () => readFileSync(path.join(nginxDir(), 'logs', 'nginx.pid'), 'utf8').trim();

  it('on: pages show the owner\'s message, the API answers it, health and the admin keep working; off: all back', async () => {
    expect((await call(port, '/')).status).toBe(200);
    const pid = masterPid();

    const on = await save({ 'maintenance.enabled': true, 'maintenance.message': 'نحدّث السيرفر <الآن>، نعود بعد ساعة.' });
    expect(on.status).toBe(200);
    expect(JSON.parse(on.body)).toMatchObject({ reloaded: false });

    const page = await call(port, '/title/abc');
    expect(page.status).toBe(503);
    expect(page.body).toContain('<p data-sa7-message>نحدّث السيرفر &lt;الآن&gt;، نعود بعد ساعة.</p>');
    expect(page.headers['retry-after']).toBe('300');
    const api = await call(port, '/api/home');
    expect(api.status).toBe(503);
    expect(JSON.parse(api.body).error).toMatchObject({ code: 'MAINTENANCE', message: 'نحدّث السيرفر <الآن>، نعود بعد ساعة.' });
    expect((await call(port, '/api/health')).status).toBe(200);
    expect((await call(port, '/admin')).status).toBe(200);
    expect(JSON.parse((await call(port, '/api/admin/me', { headers: { cookie } })).body)).toMatchObject({ maintenance: true });
    // live channels stay open by default (maintenance.live_exempt), and close when the owner says
    expect((await call(port, '/live/live1.m3u8')).status).toBe(200);
    await save({ 'maintenance.live_exempt': false });
    expect((await call(port, '/live/live1.m3u8')).status).toBe(503);

    const off = await save({ 'maintenance.enabled': false });
    expect(off.status).toBe(200);
    expect((await call(port, '/')).status).toBe(200);
    expect((await call(port, '/api/home')).status).toBe(200);
    expect((await call(port, '/live/live1.m3u8')).status).toBe(200);
    // all of it without restarting nginx (same master) and without a reload (reloaded: false above)
    expect(masterPid()).toBe(pid);
    expect(JSON.parse(off.body)).toMatchObject({ reloaded: false });
  }, 20_000);
});
