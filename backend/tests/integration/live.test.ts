// T079 — The live channels through a real nginx in front of the real backend: what the owner does
// in /admin/channels and what a phone then gets (the list, the playlist itself, the logo), and the
// live folder changed from the panel (nginx reloaded by the backend, the new folder served).
// Skipped where nginx is not installed (the server runs the unit tests; this runs in development).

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
import { Activity } from '../../src/stats/now.js';

function findNginx(): string | null {
  if (process.env.SA7_TEST_NGINX) return process.env.SA7_TEST_NGINX;
  if (process.platform === 'win32') return null;
  const r = spawnSync('sh', ['-c', 'command -v nginx'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}
const NGINX = findNginx();
const PW = 'كلمة-سر-طويلة 2026';

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}
function call(port: number, url: string, o: { method?: string; headers?: Record<string, string>; body?: unknown } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    // a Buffer goes as it is (a logo); anything else as JSON
    const data = o.body === undefined ? undefined : Buffer.isBuffer(o.body) ? o.body : JSON.stringify(o.body);
    const req = http.request(
      { host: '127.0.0.1', port, path: url, method: o.method ?? 'GET', agent: false, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(data)) } : {}), ...o.headers } },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('latin1') }));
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

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(Array.from({ length: 300 }, (_, i) => i % 251))]);
/** The answers are read as bytes kept in a string (latin1), so a picture compares exactly; JSON is turned back into text first. */
const json = <T>(r: Res): T => JSON.parse(Buffer.from(r.body, 'latin1').toString('utf8')) as T;

describe.skipIf(!NGINX)('the live channels with a real nginx and the real backend', () => {
  let root = '';
  let port: number;
  let db: Db;
  let app: ReturnType<typeof buildApp>;
  let cookie = '';
  const jellyfin = http.createServer((_q, r) => r.writeHead(404).end());
  const nginxDir = () => path.join(root, 'nginx');
  // T130.1: every address the backend counted as watching a live channel (nginx's mirror)
  const activity = new Activity();
  const watched: string[] = [];
  const saw = activity.watch.saw.bind(activity.watch);
  activity.watch.saw = (ip, at) => {
    watched.push(ip);
    saw(ip, at);
  };

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'sa7-live-nginx-'));
    for (const d of ['frontend/dist', 'data', 'live', 'live-b', 'cache/img', 'nginx/conf', 'nginx/logs', 'nginx/temp']) mkdirSync(path.join(root, d), { recursive: true });
    writeFileSync(path.join(root, 'frontend/dist/index.html'), '<!doctype html><title>sa7</title>');
    writeFileSync(path.join(root, 'live/live1.m3u8'), '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\nlive1_00007.ts\n');
    writeFileSync(path.join(root, 'live/live1_00007.ts'), 'segment-seven');
    writeFileSync(path.join(root, 'live-b/ch9.m3u8'), '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n');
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
      live: { dataDir: path.join(root, 'data'), liveDirInitial: path.join(root, 'live') },
      activity,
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

  const admin = (method: string, url: string, body?: unknown, headers: Record<string, string> = {}) => call(port, url, { method, headers: { cookie, 'X-Sa7-Admin': '1', ...headers }, ...(body !== undefined ? { body } : {}) });
  interface Live { groups: { id: number; name: string }[]; channels: { id: number; name: string; url: string; logo: string | null }[] }

  it('a channel added from the panel: the phone gets it, plays its playlist and segments from nginx, and sees its logo', async () => {
    const added = await admin('POST', '/api/admin/channels', { name: 'beIN 1', groupId: 1, sourceType: 'local', source: 'live1.m3u8' });
    expect(added.status).toBe(201);

    const list = await call(port, '/api/live/channels');
    expect(list.status).toBe(200);
    expect(json<Live>(list)).toEqual({ groups: [{ id: 1, name: 'رياضة' }], channels: [{ id: 1, name: 'beIN 1', groupId: 1, logo: null, url: '/live/live1.m3u8', status: 'unknown' }] });

    const playlist = await call(port, '/live/live1.m3u8');
    expect(playlist.status).toBe(200);
    expect(playlist.headers['content-type']).toBe('application/vnd.apple.mpegurl');
    expect(playlist.headers['cache-control']).toBe('no-cache');
    expect(playlist.body).toContain('#EXT-X-MEDIA-SEQUENCE:7');
    const segment = await call(port, '/live/live1_00007.ts');
    expect([segment.status, segment.body]).toEqual([200, 'segment-seven']);

    const up = await admin('POST', '/api/admin/channels/1/logo', PNG, { 'Content-Type': 'image/png', 'Content-Length': String(PNG.length) });
    expect(up.status).toBe(200);
    const logo = json<{ logo: string }>(up).logo;
    expect(logo).toMatch(/^\/live-logos\/1\.png\?v=\d+$/);
    spawnSync('chmod', ['-R', 'a+rX', path.join(root, 'data')]); // the test runs as another user than nginx's workers
    const picture = await call(port, logo);
    expect(picture.status).toBe(200);
    expect(picture.headers['content-type']).toBe('image/png');
    expect(Buffer.from(picture.body, 'latin1').equals(PNG)).toBe(true);
    expect(json<Live>(await call(port, '/api/live/channels')).channels[0]?.logo).toBe(logo);
  });

  it('T130.1: nginx copies every playlist of a channel to the backend, which counts the address as watching; segments, other files and asking from outside do not', async () => {
    const waitFor = async (n: number) => {
      for (let i = 0; i < 40 && watched.length < n; i++) await new Promise((r) => setTimeout(r, 50));
    };
    watched.length = 0;
    const r = await call(port, '/live/live1.m3u8');
    expect([r.status, r.body]).toEqual([200, '#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:7\nlive1_00007.ts\n']);
    await waitFor(1);
    expect(watched).toEqual(['127.0.0.1']);
    // with a query, as hls.js may ask: the same channel
    await call(port, '/live/live1.m3u8?_=1');
    await waitFor(2);
    expect(watched).toHaveLength(2);
    // a segment, a playlist that is no channel (404, the copy still goes and is not counted), the copy's own path from outside
    expect((await call(port, '/live/live1_00007.ts')).status).toBe(200);
    expect((await call(port, '/live/nothing.m3u8')).status).toBe(404);
    expect((await call(port, '/_sa7_live_seen')).status).toBe(404);
    expect((await call(port, '/_sa7_live_seen', { headers: { 'X-Sa7-Live': '/live/live1.m3u8' } })).status).toBe(404);
    await new Promise((res) => setTimeout(res, 500));
    expect(watched).toHaveLength(2);
    // maintenance of the live channels: no playlist, no copy
    writeFileSync(path.join(root, 'data/maintenance-live.flag'), '');
    expect((await call(port, '/live/live1.m3u8')).status).toBe(503);
    rmSync(path.join(root, 'data/maintenance-live.flag'));
    await new Promise((res) => setTimeout(res, 300));
    expect(watched).toHaveLength(2);
    // nothing of it in nginx's access log (the copies are subrequests, the playlists are not logged)
    const log = path.join(root, 'nginx/logs/access.log');
    expect(existsSync(log) ? readFileSync(log, 'latin1') : '').not.toContain('_sa7_live_seen');
  });

  it('a picture over 512 KB is refused, and one under nginx\'s own megabyte still reaches the backend to be judged', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(600 * 1024)]);
    const r = await admin('POST', '/api/admin/channels/1/logo', big, { 'Content-Type': 'image/png', 'Content-Length': String(big.length) });
    expect(r.status).toBe(413);
    expect(json<{ error: { code: string } }>(r).error.code).toBe('BAD_REQUEST');
    const notPicture = await admin('POST', '/api/admin/channels/1/logo', Buffer.from('<svg/>'), { 'Content-Type': 'image/png' });
    expect(notPicture.status).toBe(422);
  });

  it('the live folder changed from the panel: nginx is reloaded by the backend and serves the new folder', async () => {
    const pid = readFileSync(path.join(nginxDir(), 'logs', 'nginx.pid'), 'utf8').trim();
    const bad = await admin('PUT', '/api/admin/settings', { changes: { 'live.dir': path.join(root, 'nowhere') } });
    expect(bad.status).toBe(422);
    expect((await call(port, '/live/live1.m3u8')).status).toBe(200); // nothing changed

    const other = path.join(root, 'live-b');
    const saved = await admin('PUT', '/api/admin/settings', { changes: { 'live.dir': other } });
    expect(saved.status).toBe(200);
    expect(json<{ reloaded: boolean }>(saved).reloaded).toBe(true);
    expect(readFileSync(path.join(nginxDir(), 'logs', 'nginx.pid'), 'utf8').trim()).toBe(pid); // a reload, not a restart

    let served = 0;
    for (let i = 0; i < 40 && served !== 200; i++) {
      served = (await call(port, '/live/ch9.m3u8')).status;
      if (served !== 200) await new Promise((r) => setTimeout(r, 100));
    }
    expect(served).toBe(200);
    // the old workers answer for a moment more (a reload lets them finish): then the old folder is gone
    let old = 200;
    for (let i = 0; i < 40 && old !== 404; i++) {
      old = (await call(port, '/live/live1.m3u8')).status;
      if (old !== 404) await new Promise((r) => setTimeout(r, 100));
    }
    expect(old).toBe(404);

    const panel = json<{ liveDir: { path: string; exists: boolean; files: string[] }; channels: { id: number }[] }>(await admin('GET', '/api/admin/channels'));
    expect(panel.liveDir).toEqual({ path: other, exists: true, files: ['ch9.m3u8'] });
    expect(panel.channels.map((c) => c.id)).toEqual([1]); // the channel stays, by its file name
    expect((await admin('POST', '/api/admin/channels', { name: 'تسعة', sourceType: 'local', source: 'ch9.m3u8' })).status).toBe(201);
    expect((await admin('POST', '/api/admin/channels', { name: 'قديم', sourceType: 'local', source: 'live1.m3u8' })).status).toBe(422);
  });

  it('only playlists and segments with plain names come out of the folder, and no way up from it', async () => {
    writeFileSync(path.join(root, 'live-b/secret.txt'), 'TOP-SECRET');
    writeFileSync(path.join(root, 'data/probe.txt'), 'TOP-SECRET');
    spawnSync('chmod', ['-R', 'a+rX', path.join(root, 'live-b'), path.join(root, 'data')]);
    for (const u of ['/live/secret.txt', '/live/', '/live/a.b.m3u8', '/live/live1.m3u8.bak']) expect((await call(port, u)).status, u).toBe(404);
    // nginx resolves ".." before it picks a location: these leave /live/ and get the site's own page, never the file
    for (const u of ['/live/..%2Fdata%2Fprobe.txt', '/live/../data/probe.txt', '/live/%2e%2e/data/probe.txt']) {
      const r = await call(port, u);
      expect(r.body, u).not.toContain('TOP-SECRET');
      expect(r.body, u).toContain('<title>sa7</title>');
    }
  });

  it('T130.1: the backend stopped, the playlist is still served at once (nobody waits for the copy)', async () => {
    await app.close();
    // the live folder may have been changed by the test above: ask whichever playlist it holds
    const file = existsSync(path.join(root, 'live-b/ch9.m3u8')) ? '/live/ch9.m3u8' : '/live/live1.m3u8';
    const t = Date.now();
    const r = await call(port, file);
    expect(r.status).toBe(200);
    expect(Date.now() - t).toBeLessThan(1000);
  });
});
