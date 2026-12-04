// T029 — The real nginx.conf, run by a real nginx, against a fake backend and a fake Jellyfin.
//
// Runs only where an nginx binary is found: SA7_TEST_NGINX=<path to nginx or nginx.exe>, or "nginx"
// on the PATH (the Linux build container). Skipped otherwise, so "npm test" on the server does not
// start a second nginx. What it proves about the configuration in deploy/nginx/:
//   - every template renders into a configuration nginx accepts
//   - the X-Accel-Redirect paths of contract 5.3, including an Arabic file name with spaces
//   - X-Accel-Limit-Rate and X-Sa7-Burst take effect after the internal redirect, in /_nas/ and /_jf/
//   - limit_conn counts in the internal locations (3 per address) and answers 429; pages, the API,
//     posters, live channels and the VLC app are not counted (FR-205, T061)
//   - Jellyfin cannot redirect or change the speed, gets the token, never the subscriber's details
//   - images: only the allowed sizes reach Jellyfin, and the second request is from the cache
//   - maintenance flags, live channels, admin from the server only, hidden files
//   - T113: the access log ends with $request_id, the id the backend got, and the backend reads every line

import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nginxArgs } from '../../src/nginx/apply.js';
import { renderNginx } from '../../src/nginx/render.js';
import { AccessLog, parseLine } from '../../src/stats/nginxLog.js';
import { Activity } from '../../src/stats/now.js';

function findNginx(): string | null {
  if (process.env.SA7_TEST_NGINX) return process.env.SA7_TEST_NGINX;
  if (process.platform === 'win32') return null;
  const r = spawnSync('sh', ['-c', 'command -v nginx'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}
const NGINX = findNginx();
const MB = 1024 * 1024;
const ARABIC_DIR = 'الافلام';
const ARABIC_FILE = 'فيلم عربي طويل.mp4';
const TOKEN = 'f00d'.repeat(8);

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  ms: number;
}
function get(port: number, url: string, o: { headers?: Record<string, string>; from?: string } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const req = http.request({ host: '127.0.0.1', port, path: url, headers: o.headers, localAddress: o.from, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks), ms: performance.now() - t0 }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
function listen(s: http.Server): Promise<number> {
  return new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));
}
async function freePort(): Promise<number> {
  const s = http.createServer();
  const p = await listen(s);
  await new Promise((r) => s.close(r));
  return p;
}

describe.skipIf(!NGINX)('nginx.conf with a real nginx', () => {
  let root: string;
  let port: number;
  let video: Buffer;
  const backend = http.createServer();
  const jellyfin = http.createServer();
  const backendSeen: http.IncomingHttpHeaders[] = [];
  const jfSeen: { url: string; headers: http.IncomingHttpHeaders }[] = [];
  const nginxDir = () => path.join(root, 'nginx');
  const flag = (name: string, on: boolean) => {
    const f = path.join(root, 'data', name);
    if (on) writeFileSync(f, '1');
    else rmSync(f, { force: true });
  };

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'sa7-nginx-'));
    video = randomBytes(2 * MB);
    for (const d of ['frontend/dist/assets', 'frontend/dist/fonts', 'frontend/dist/icons', 'data/apps', 'data/logos', `nas/share-1/${ARABIC_DIR}`, 'live', 'cache/img', 'nginx/conf', 'nginx/logs', 'nginx/temp'])
      mkdirSync(path.join(root, d), { recursive: true });
    writeFileSync(path.join(root, 'frontend/dist/index.html'), '<!doctype html><title>sa7</title>');
    writeFileSync(path.join(root, 'frontend/dist/maintenance.html'), '<p>built-in maintenance</p>');
    writeFileSync(path.join(root, 'frontend/dist/assets/app-1234.js'), 'console.log(1)');
    writeFileSync(path.join(root, 'frontend/dist/manifest.webmanifest'), '{"name":"x"}');
    writeFileSync(path.join(root, 'frontend/dist/icons/apple-touch-icon.png'), 'PNG');
    writeFileSync(path.join(root, 'frontend/dist/.env'), 'SECRET=1');
    writeFileSync(path.join(root, 'data/apps/vlc.apk'), 'apk');
    writeFileSync(path.join(root, `nas/share-1/${ARABIC_DIR}/${ARABIC_FILE}`), video);
    writeFileSync(path.join(root, 'live/live1.m3u8'), '#EXTM3U');
    writeFileSync(path.join(root, 'live/live1-5.ts'), 'ts');
    const mime = ['/etc/nginx/mime.types', path.join(path.dirname(NGINX as string), 'conf', 'mime.types')].find((f) => existsSync(f));
    if (!mime) throw new Error('mime.types not found next to nginx');
    cpSync(mime, path.join(root, 'nginx/conf/mime.types'));

    backend.on('request', (req, res) => {
      backendSeen.push(req.headers);
      const u = new URL(req.url ?? '/', 'http://x');
      const q = (k: string) => u.searchParams.get(k) ?? '0';
      const accel = (to: string, type = 'video/mp4') =>
        res.writeHead(200, { 'X-Accel-Redirect': to, 'X-Accel-Limit-Rate': q('rate'), 'X-Sa7-Burst': q('burst'), 'Content-Type': type, 'Cache-Control': 'private' }).end();
      const enc = `/_nas/share-1/${encodeURIComponent(ARABIC_DIR)}/${encodeURIComponent(ARABIC_FILE)}`;
      if (u.pathname === '/s/g/nas') return accel(enc);
      if (u.pathname === '/s/g/jf') return accel(`/_jf/Videos/${'a'.repeat(32)}/stream?static=true&mediaSourceId=${'a'.repeat(32)}`, 'video/x-matroska');
      if (u.pathname === '/s/g/badshare') return accel('/_nas/bad%20share/x.mp4');
      if (u.pathname === '/s/g/escape') return accel('/_nas/share-1/%2E%2E/%2E%2E/etc/passwd');
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ url: req.url, realIp: req.headers['x-real-ip'] ?? null, xff: req.headers['x-forwarded-for'] ?? null }));
    });
    jellyfin.on('request', (req, res) => {
      jfSeen.push({ url: req.url ?? '', headers: req.headers });
      if ((req.url ?? '').startsWith('/Videos/')) {
        const range = /bytes=(\d+)-(\d+)?/.exec(req.headers.range ?? '');
        const from = range ? Number(range[1]) : 0;
        const to = range?.[2] ? Number(range[2]) : video.length - 1;
        res.writeHead(range ? 206 : 200, {
          'Content-Type': 'video/x-matroska',
          'Content-Length': String(to - from + 1),
          ...(range ? { 'Content-Range': `bytes ${from}-${to}/${video.length}` } : {}),
          'X-Accel-Redirect': '/api/stolen',
          'X-Accel-Limit-Rate': '1',
          'Set-Cookie': 'jf=1',
        });
        return res.end(video.subarray(from, to + 1));
      }
      if ((req.url ?? '').startsWith('/Items/')) return res.writeHead(200, { 'Content-Type': 'image/webp', 'Cache-Control': 'no-cache' }).end(`IMG ${req.url}`);
      res.writeHead(404).end();
    });
    const backendPort = await listen(backend);
    const jfPort = await listen(jellyfin);
    port = await freePort();

    const files = renderNginx({
      root,
      port,
      backendPort,
      jellyfinAddr: `127.0.0.1:${jfPort}`,
      nasRoot: path.join(root, 'nas'),
      liveDir: path.join(root, 'live'),
      streamConn: 3,
      dlConn: 2,
      jellyfinToken: TOKEN,
    });
    for (const [name, text] of files) writeFileSync(path.join(root, 'nginx/conf', name), text);
    // Workers run as "nobody" when the tests run as root.
    spawnSync('chmod', ['-R', 'a+rX', root]);
    for (const d of ['cache/img', 'nginx/temp']) chmodSync(path.join(root, d), 0o777);

    const t = spawnSync(NGINX as string, nginxArgs(nginxDir(), ['-t']), { encoding: 'utf8' });
    if (t.status !== 0) throw new Error(`nginx -t: ${t.stderr}`);
    const s = spawnSync(NGINX as string, nginxArgs(nginxDir(), ['-g', 'daemon on;']), { encoding: 'utf8' });
    if (s.status !== 0) throw new Error(`nginx start: ${s.stderr}`);
    for (let i = 0; i < 50; i++) {
      if (await get(port, '/').then(() => true, () => false)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  }, 30_000);

  afterAll(async () => {
    if (root) spawnSync(NGINX as string, nginxArgs(nginxDir(), ['-s', 'stop']));
    await new Promise((r) => setTimeout(r, 200));
    backend.close();
    jellyfin.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('serves the front end with security headers, and index.html for app routes', async () => {
    const home = await get(port, '/');
    expect(home.status).toBe(200);
    expect(home.headers['x-content-type-options']).toBe('nosniff');
    expect(home.headers['cache-control']).toBe('no-cache');
    expect((await get(port, '/search')).body.toString()).toContain('<title>sa7</title>');
    const asset = await get(port, '/assets/app-1234.js');
    expect(asset.headers['cache-control']).toContain('immutable');
    expect((await get(port, '/assets/missing.js')).status).toBe(404);
    expect(home.headers.server).toBe('nginx');
  });

  it('never serves hidden files or internal paths from outside', async () => {
    expect((await get(port, '/.env')).status).toBe(404);
    expect((await get(port, `/_nas/share-1/${encodeURIComponent(ARABIC_DIR)}/${encodeURIComponent(ARABIC_FILE)}`)).status).toBe(404);
    expect((await get(port, '/_jf/System/Info')).status).toBe(404);
    expect(jfSeen.some((r) => r.url.startsWith('/System'))).toBe(false);
  });

  it('passes the address nginx saw in X-Real-IP, never what the phone wrote', async () => {
    const r = await get(port, '/api/echo', { headers: { 'X-Real-IP': '1.2.3.4', 'X-Forwarded-For': '5.6.7.8' } });
    expect(JSON.parse(r.body.toString())).toMatchObject({ realIp: '127.0.0.1', xff: null });
  });

  it('keeps /admin and /api/admin/ to the server itself', async () => {
    expect((await get(port, '/admin')).status).toBe(200);
    expect((await get(port, '/admin', { from: '127.0.0.2' })).status).toBe(403);
    expect((await get(port, '/api/admin/settings', { from: '127.0.0.2' })).status).toBe(403);
    expect((await get(port, '/s/_probe/file', { from: '127.0.0.2' })).status).toBe(403);
    expect((await get(port, '/api/health', { from: '127.0.0.2' })).status).toBe(200);
  });

  it('serves an Arabic-named NAS file through X-Accel-Redirect: 206, same bytes, the backend type', async () => {
    const r = await get(port, '/s/g/nas', { headers: { Range: 'bytes=1000-1048575' } });
    expect(r.status).toBe(206);
    expect(sha(r.body)).toBe(sha(video.subarray(1000, 1048576)));
    expect(r.headers['content-type']).toBe('video/mp4');
    expect(r.headers['cache-control']).toBe('private');
    expect(r.headers['content-range']).toBe(`bytes 1000-1048575/${video.length}`);
  });

  it('refuses share names outside the allowed characters and paths with ..', async () => {
    expect((await get(port, '/s/g/badshare')).status).toBe(404);
    expect([400, 404]).toContain((await get(port, '/s/g/escape')).status);
  });

  it('Jellyfin gets the token and nothing from the phone, and cannot redirect or slow the file', async () => {
    jfSeen.length = 0;
    const r = await get(port, '/s/g/jf?rate=0', { headers: { Range: 'bytes=0-524287', Cookie: 'admin=1', 'X-Real-IP': '9.9.9.9' } });
    expect(r.status).toBe(206);
    expect(sha(r.body)).toBe(sha(video.subarray(0, 524288)));
    expect(r.headers['set-cookie']).toBeUndefined();
    expect(r.ms).toBeLessThan(1500);
    const seen = jfSeen.find((x) => x.url.startsWith('/Videos/'));
    expect(seen?.url).toBe(`/Videos/${'a'.repeat(32)}/stream?static=true&mediaSourceId=${'a'.repeat(32)}`);
    expect(seen?.headers.authorization).toContain(`Token="${TOKEN}"`);
    expect(seen?.headers.cookie).toBeUndefined();
    expect(seen?.headers['x-real-ip']).toBeUndefined();
    expect(seen?.headers.range).toBe('bytes=0-524287');
  });

  it.each(['nas', 'jf'])('/_%s: the speed from X-Accel-Limit-Rate and the burst from X-Sa7-Burst', async (route) => {
    // 1.2 MB at 400 KB/s. nginx lets one second's worth go at once (limit = rate x (seconds + 1)),
    // so about 2 s without a burst ...
    const slow = await get(port, `/s/g/${route}?rate=409600&burst=0`, { headers: { Range: 'bytes=0-1228799' } });
    expect(slow.body.length).toBe(1228800);
    expect(slow.ms).toBeGreaterThan(1500);
    expect(slow.ms).toBeLessThan(4000);
    // ... and at once when the burst (1 MB) plus that second covers it.
    const fast = await get(port, `/s/g/${route}?rate=409600&burst=1048576`, { headers: { Range: 'bytes=0-1228799' } });
    expect(fast.body.length).toBe(1228800);
    expect(fast.ms).toBeLessThan(800);
  }, 15_000);

  it('allows 3 video connections per address and refuses the 4th with 429', async () => {
    const one = (i: number) =>
      new Promise<void>((r) => setTimeout(r, i * 50)).then(() => get(port, '/s/g/nas?rate=102400&burst=0', { headers: { Range: 'bytes=0-204799' } }));
    const all = await Promise.all([0, 1, 2, 3].map(one));
    expect(all.map((r) => r.status).sort()).toEqual([206, 206, 206, 429]);
    // Another address is counted on its own.
    expect((await get(port, '/s/g/nas?rate=0', { from: '127.0.0.2', headers: { Range: 'bytes=0-99' } })).status).toBe(206);
  }, 15_000);

  it('the limit is for video only (FR-205, T061): with 3 videos open, pages, the API, posters and live channels still answer', async () => {
    // three slow videos stay open (~2 s each at 100 KB/s), one through each internal route kind
    const slow = (p: string) => get(port, `${p}?rate=102400&burst=0`, { headers: { Range: 'bytes=0-307199' } });
    const open = [slow('/s/g/nas'), slow('/s/g/jf'), slow('/s/g/nas')];
    await new Promise((r) => setTimeout(r, 300));
    const fourth = await get(port, '/s/g/jf?rate=0', { headers: { Range: 'bytes=0-99' } });
    expect(fourth.status).toBe(429);
    const others = await Promise.all(['/', '/title/x', '/api/home', `/img/${'c'.repeat(32)}/Primary/240?t=t061`, '/live/live1.m3u8', '/live/live1-5.ts', '/assets/app-1234.js', '/apps/vlc.apk']
      .flatMap((u) => [u, u]) // twice each, at the same time as the videos
      .map((u) => get(port, u).then((r) => [u, r.status] as const)));
    for (const [u, status] of others) expect(status, u).toBe(200);
    expect((await Promise.all(open)).map((r) => r.status)).toEqual([206, 206, 206]);
    // once they are done, video is allowed again
    expect((await get(port, '/s/g/nas?rate=0', { headers: { Range: 'bytes=0-99' } })).status).toBe(206);
  }, 20_000);

  it('images: allowed sizes only, Jellyfin asked for WebP once, then the cache answers', async () => {
    jfSeen.length = 0;
    const id = 'b'.repeat(32);
    const a = await get(port, `/img/${id}/Primary/240?t=abc`);
    expect(a.status).toBe(200);
    expect(a.headers['x-cache']).toBe('MISS');
    expect(a.body.toString()).toBe(`IMG /Items/${id}/Images/Primary?maxWidth=240&quality=80&format=Webp`);
    const b = await get(port, `/img/${id}/Primary/240?t=abc`);
    expect(b.headers['x-cache']).toBe('HIT');
    expect((await get(port, `/img/${id}/Primary/240?t=new`)).headers['x-cache']).toBe('MISS');
    for (const bad of [`/img/${id}/Primary/241`, `/img/${id}/Evil/240`, `/img/${id.toUpperCase()}/Primary/240`, '/img/x', `/img/${id}/Primary/240/x`]) {
      expect((await get(port, bad)).status, bad).toBe(404);
    }
    expect(jfSeen).toHaveLength(2);
    expect(jfSeen[0]?.headers.authorization).toContain('Sa7Portal');
  });

  it('live channels: .m3u8 and .ts only, with their cache rules', async () => {
    const pl = await get(port, '/live/live1.m3u8');
    expect(pl.status).toBe(200);
    expect(pl.headers['content-type']).toBe('application/vnd.apple.mpegurl');
    expect(pl.headers['cache-control']).toBe('no-cache');
    const seg = await get(port, '/live/live1-5.ts');
    expect(seg.headers['content-type']).toBe('video/mp2t');
    expect(seg.headers['cache-control']).toBe('public, max-age=60');
    for (const bad of ['/live/live1.mp4', '/live/a%2Flive1.m3u8', '/live/a.b.m3u8', '/live/']) expect((await get(port, bad)).status, bad).toBe(404);
  });

  it('l1: the page of one channel (/live/<number>) opened by its link or refreshed is the portal\'s page, not a 404', async () => {
    const home = await get(port, '/');
    for (const page of ['/live', '/live/1', '/live/27', '/live/3/', '/live/1?from=home']) {
      const r = await get(port, page);
      expect(r.status, page).toBe(200);
      expect(r.body.toString(), page).toBe(home.body.toString());
      expect(r.headers['content-type'], page).toBe(home.headers['content-type']);
      expect(r.headers['content-type'], page).toContain('text/html');
      expect(r.headers['cache-control'], page).toBe('no-cache');
      expect(r.headers['x-content-type-options'], page).toBe(home.headers['x-content-type-options']);
    }
    // only a number is a page: anything else under /live/ is still a file of the live folder or nothing
    for (const bad of ['/live/abc', '/live/1a', '/live/1/x', '/live/-1', '/live/1.html']) expect((await get(port, bad)).status, bad).toBe(404);
    expect((await get(port, '/live/live1.m3u8')).headers['content-type']).toBe('application/vnd.apple.mpegurl');
    // in maintenance it is a page like the others, whatever the channels' own flag says
    flag('maintenance.flag', true);
    try {
      const r = await get(port, '/live/1');
      expect(r.status).toBe(503);
      expect(r.body.toString()).toContain('built-in maintenance');
      expect((await get(port, '/live/live1.m3u8')).status).toBe(200);
    } finally {
      flag('maintenance.flag', false);
    }
  });

  it('T091: the manifest with its own type, the icons kept a week; both also during maintenance', async () => {
    const m = await get(port, '/manifest.webmanifest');
    expect([m.status, m.headers['content-type'], m.headers['cache-control']]).toEqual([200, 'application/manifest+json', 'no-cache']);
    const i = await get(port, '/icons/apple-touch-icon.png');
    expect([i.status, i.headers['content-type'], i.headers['cache-control']]).toEqual([200, 'image/png', 'max-age=604800']);
    expect((await get(port, '/icons/none.png')).status).toBe(404);
    flag('maintenance.flag', true);
    try {
      expect((await get(port, '/manifest.webmanifest')).status).toBe(200);
      expect((await get(port, '/icons/apple-touch-icon.png')).status).toBe(200);
    } finally {
      flag('maintenance.flag', false);
    }
  });

  it('maintenance: the site shows the page, admin and the API stay, live follows its own flag', async () => {
    flag('maintenance.flag', true);
    try {
      const home = await get(port, '/');
      expect(home.status).toBe(503);
      expect(home.body.toString()).toContain('built-in maintenance');
      expect(home.headers['retry-after']).toBe('300');
      expect((await get(port, '/s/g/nas')).status).toBe(503);
      expect((await get(port, '/admin')).status).toBe(200);
      expect((await get(port, '/api/echo')).status).toBe(200);
      expect((await get(port, '/live/live1.m3u8')).status).toBe(200);
      writeFileSync(path.join(root, 'data/maintenance.html'), '<p>owner message</p>');
      expect((await get(port, '/search')).body.toString()).toContain('owner message');
      flag('maintenance-live.flag', true);
      expect((await get(port, '/live/live1.m3u8')).status).toBe(503);
    } finally {
      flag('maintenance.flag', false);
      flag('maintenance-live.flag', false);
      rmSync(path.join(root, 'data/maintenance.html'), { force: true });
    }
    expect((await get(port, '/')).status).toBe(200);
    expect((await get(port, '/live/live1.m3u8')).status).toBe(200);
  });

  it('serves the VLC app as an Android package', async () => {
    const r = await get(port, '/apps/vlc.apk');
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('application/vnd.android.package-archive');
  });

  it('writes grants to the access log cut to 6 characters', async () => {
    await get(port, '/s/AbCdEf123456789xyz/film.mp4?x=1');
    spawnSync(NGINX as string, nginxArgs(nginxDir(), ['-s', 'reopen']));
    await new Promise((r) => setTimeout(r, 300));
    const log = readFileSync(path.join(nginxDir(), 'logs/access.log'), 'utf8');
    expect(log).toContain('"GET /s/AbCdEf~/film.mp4?x=1"');
    expect(log).not.toContain('123456789xyz');
  });

  it('T113: the log line ends with $request_id, the id the backend got in X-Sa7-Request; the 429s are read as refusals (ن1, ن6)', async () => {
    const before = backendSeen.length;
    expect((await get(port, '/s/g/nas?rate=0', { headers: { Range: 'bytes=0-99' } })).status).toBe(206);
    const id = backendSeen[before]?.['x-sa7-request'];
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    // a phone cannot write its own id
    expect((await get(port, '/s/g/nas?rate=0', { headers: { Range: 'bytes=0-9', 'X-Sa7-Request': 'f'.repeat(32) } })).status).toBe(206);
    expect(backendSeen.at(-1)?.['x-sa7-request']).toMatch(/^[0-9a-f]{32}$/);
    expect(backendSeen.at(-1)?.['x-sa7-request']).not.toBe('f'.repeat(32));
    // a User-Agent with a quote and a byte outside ASCII: nginx escapes both, the line stays readable
    expect((await get(port, '/s/g/nas?rate=0', { headers: { Range: 'bytes=0-9', 'User-Agent': 'Player "x" \u00e9' } })).status).toBe(206);
    spawnSync(NGINX as string, nginxArgs(nginxDir(), ['-s', 'reopen']));
    await new Promise((r) => setTimeout(r, 300));
    const file = path.join(nginxDir(), 'logs/access.log');
    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    // every line is one the backend reads, in ASCII
    expect(lines.filter((l) => parseLine(l) === null)).toEqual([]);
    expect(lines.filter((l) => /[^\x20-\x7e]/.test(l))).toEqual([]);
    expect(lines.some((l) => l.includes('"Player \\x22x\\x22 \\xE9"'))).toBe(true);
    expect(lines.map(parseLine).find((l) => l?.requestId === id)).toMatchObject({ ip: '127.0.0.1', path: '/s/g/nas?rate=0', status: 206 });
    const activity = new Activity();
    activity.seen('play', '127.0.0.1', id as string);
    const log = new AccessLog({ file, autoPoll: false, activity });
    await log.poll();
    expect(activity.openCount).toBe(0);
    // the 4th video of the limit test above, and the one with three open
    expect(log.rejections.sum('2000-01-01').stream).toBeGreaterThanOrEqual(2);
  });

  it('wrote no request for a hidden or internal path to the backend', () => {
    expect(backendSeen.every((h) => h['x-real-ip'] === '127.0.0.1' || h['x-real-ip'] === '127.0.0.2')).toBe(true);
    expect(readFileSync(path.join(root, 'nginx/conf/sa7-secrets.conf'), 'utf8')).toContain(TOKEN);
  });
});
