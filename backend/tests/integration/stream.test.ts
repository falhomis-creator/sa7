// T041 — /s/ end to end: a real nginx (deploy/nginx/) in front of the REAL backend (buildApp, with
// a catalogue in an in-memory database), a fake Jellyfin, and a folder standing for the NAS.
// tests/integration/nginx.test.ts proved the nginx side with a fake backend; this file proves the
// two halves fit: grants issued by the backend open files through nginx, refusals come back to the
// phone as they are, the speed and the burst the backend chooses are the ones nginx applies.
//
// Runs only where an nginx binary is found (SA7_TEST_NGINX, or nginx on the PATH outside Windows).

import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { nginxArgs } from '../../src/nginx/apply.js';
import { JellyfinClient } from '../../src/jellyfin/client.js';
import { renderNginx } from '../../src/nginx/render.js';
import { issueGrant, type Grant } from '../../src/playback/grants.js';
import { RemuxManager } from '../../src/playback/remux.js';
import { BlockedLog } from '../../src/stream/blocked.js';

function findNginx(): string | null {
  if (process.env.SA7_TEST_NGINX) return process.env.SA7_TEST_NGINX;
  if (process.platform === 'win32') return null;
  const r = spawnSync('sh', ['-c', 'command -v nginx'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}
const NGINX = findNginx();
const MB = 1024 * 1024;
const NAS_HOST = '192.168.50.233';
const SHARE = 'sa7-02';
const DIR = 'الافلام';
const FILE = 'عائلة زيزي 1963.mp4';
const TOKEN = 'beef'.repeat(8);
const SECRET = 'g'.repeat(64);
const ITEM = 'a'.repeat(32);
const SRC = 'b'.repeat(32);
const SRC_JF = 'c'.repeat(32);
const SRC_SONG = 'd'.repeat(32);
const ITEM_B = '9'.repeat(32);
const JF_KEY_IN_URL = 'NEVERONAPHONE42';

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  ms: number;
}
function get(port: number, url: string, o: { headers?: Record<string, string>; from?: string; method?: string } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const t0 = performance.now();
    const req = http.request({ host: '127.0.0.1', port, path: url, method: o.method ?? 'GET', headers: o.headers, localAddress: o.from, agent: false }, (res) => {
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

describe.skipIf(!NGINX)('/s/ through a real nginx and the real backend', () => {
  let root: string;
  let port: number;
  let db: Db;
  let app: ReturnType<typeof buildApp>;
  let blocked: BlockedLog;
  let remux: RemuxManager;
  let video: Buffer;
  const jellyfin = http.createServer();
  const jfSeen: { url: string; headers: http.IncomingHttpHeaders }[] = [];
  const nowS = () => Math.floor(Date.now() / 1000);
  const grant = (more: Partial<Grant> = {}) => issueGrant(SECRET, { kind: 'f', ip: '127.0.0.1', expires: nowS() + 3600, id: 1, extra: 0, ...more });
  const clearLog = () => {
    blocked.flush();
    db.raw.exec('DELETE FROM blocked_log');
  };
  const reasons = () => {
    blocked.flush();
    return (db.prepare('SELECT reason, ip, count FROM blocked_log ORDER BY id').all() as { reason: string; ip: string; count: number }[]).map(
      (r) => `${r.reason}@${r.ip}x${r.count}`,
    );
  };

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'sa7-stream-'));
    video = randomBytes(2 * MB);
    for (const d of ['frontend/dist', 'data', `nas/${SHARE}/${DIR}`, 'live', 'cache/img', 'nginx/conf', 'nginx/logs', 'nginx/temp'])
      mkdirSync(path.join(root, d), { recursive: true });
    writeFileSync(path.join(root, 'frontend/dist/index.html'), '<!doctype html><title>sa7</title>');
    writeFileSync(path.join(root, 'frontend/dist/maintenance.html'), '<p>maintenance</p>');
    writeFileSync(path.join(root, `nas/${SHARE}/${DIR}/${FILE}`), video);
    const mime = ['/etc/nginx/mime.types', path.join(path.dirname(NGINX as string), 'conf', 'mime.types')].find((f) => existsSync(f));
    if (!mime) throw new Error('mime.types not found next to nginx');
    cpSync(mime, path.join(root, 'nginx/conf/mime.types'));

    // The catalogue: one NAS file, one file only Jellyfin knows, one song to convert.
    db = openDatabase(':memory:');
    migrate(db);
    db.raw.exec(`
      INSERT INTO sections (jf_id, jf_name, kind, status) VALUES ('${'e'.repeat(32)}', 'الأفلام العربية', 'movies', 'active');
      INSERT INTO titles (jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run) VALUES ('${ITEM}', 1, 'movie', 'x', 'x', 0, 'x', 1);
      -- The speed for these tests: unknown bitrate -> the ceiling, 400 KB/s; a 1 MB burst.
      INSERT INTO settings (key, value) VALUES ('stream.rate_min_kbps', '256'), ('stream.rate_max_kbps', '400'), ('stream.burst_kb', '1024');
    `);
    const add = db.prepare(`INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, file_name, nas_path, size, bitrate, subtitle_tracks, seen_run)
                            VALUES (?, ?, ?, 1, ?, ?, ?, NULL, ?, 1)`);
    add.run(1, SRC, ITEM, FILE, `\\\\${NAS_HOST}\\${SHARE}\\${DIR}\\${FILE}`, video.length, JSON.stringify([{ index: 2, text: true }]));
    add.run(2, SRC_JF, ITEM, 'x.mkv', null, video.length, '[]');
    add.run(3, SRC_SONG, ITEM, 'song.wma', `\\\\${NAS_HOST}\\${SHARE}\\song.wma`, 1000, '[]');
    // Route b: an H.264 film in MKV with DTS sound, known to Jellyfin only.
    db.raw.exec(`
      INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, runtime_s, added_at, search_text, seen_run) VALUES (2, '${ITEM_B}', 1, 'movie', 'فيلم مدبلج', 'x', 12, 0, 'x', 1);
      INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, file_name, nas_path, size, bitrate, duration_s, container, video_codec, bit_depth, audio_tracks, subtitle_tracks, seen_run)
        VALUES (4, '${ITEM_B}', '${ITEM_B}', 2, 'dub.mkv', NULL, 1000, 3000000, 12, 'mkv', 'h264', 8, '[{"index":1,"codec":"dts","lang":"ara","default":true}]', '[]', 1);
    `);

    jellyfin.on('request', (req, res) => {
      const url = req.url ?? '';
      jfSeen.push({ url, headers: req.headers });
      // Route b, as Jellyfin 12.4 answered in gate R7 (key in the URLs it writes, which must never reach a phone).
      const q = `DeviceId=sa7-portal-backend&MediaSourceId=${ITEM_B}&PlaySessionId=psB&VideoCodec=h264&AudioCodec=aac&api_key=${JF_KEY_IN_URL}`;
      if (req.method === 'POST' && url.startsWith(`/Items/${ITEM_B}/PlaybackInfo`)) {
        return res.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({ PlaySessionId: 'psB', MediaSources: [{ Id: ITEM_B, TranscodingUrl: `/videos/${ITEM_B}/master.m3u8?${q}&TranscodeReasons=ContainerNotSupported` }] }),
        );
      }
      if (url.startsWith(`/videos/${ITEM_B}/master.m3u8`)) return res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }).end(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=3000000\nmain.m3u8?${q}\n`);
      if (url.startsWith(`/videos/${ITEM_B}/main.m3u8`)) {
        return res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' }).end(
          `#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6,\nhls1/main/0.ts?${q}&runtimeTicks=0&actualSegmentLengthTicks=60000000\n#EXTINF:6,\nhls1/main/1.ts?${q}&runtimeTicks=60000000&actualSegmentLengthTicks=60000000\n#EXT-X-ENDLIST\n`,
        );
      }
      const seg = new RegExp(`^/videos/${ITEM_B}/hls1/main/(\\d+)\\.ts\\?`).exec(url);
      if (seg) return res.writeHead(200, { 'Content-Type': 'video/mp2t' }).end(video.subarray(Number(seg[1]) * 1000, Number(seg[1]) * 1000 + 1000));
      if (req.method === 'DELETE' && url.startsWith('/Videos/ActiveEncodings')) return res.writeHead(204).end();
      if (url.includes('/Subtitles/'))
        return res.writeHead(200, { 'Content-Type': url.endsWith('.srt') ? 'application/x-subrip' : 'text/vtt' }).end('WEBVTT\n\n00:00.000 --> 00:01.000\nمرحبا\n');
      if (url.startsWith('/Audio/')) return res.writeHead(200, { 'Content-Type': 'audio/mpeg' }).end('ID3-fake-mp3');
      if (url.startsWith('/Videos/')) {
        const range = /bytes=(\d+)-(\d+)?/.exec(req.headers.range ?? '');
        const from = range ? Number(range[1]) : 0;
        const to = range?.[2] ? Number(range[2]) : video.length - 1;
        res.writeHead(range ? 206 : 200, {
          'Content-Type': 'video/x-matroska',
          'Content-Length': String(to - from + 1),
          ...(range ? { 'Content-Range': `bytes ${from}-${to}/${video.length}` } : {}),
        });
        return res.end(video.subarray(from, to + 1));
      }
      res.writeHead(404).end();
    });
    const jfPort = await listen(jellyfin);

    blocked = new BlockedLog(db, { autoFlush: false });
    const jf = new JellyfinClient({ url: `http://127.0.0.1:${jfPort}`, token: TOKEN, userId: 'f'.repeat(32), retries: 0 });
    remux = new RemuxManager({ jf, autoSweep: false });
    app = buildApp({
      db, build: 'itest', jellyfinUp: async () => true, syncRunning: () => false, nasHost: NAS_HOST, grantSecret: SECRET,
      stream: { blocked, hls: remux }, play: { remux },
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const backendPort = (app.server.address() as AddressInfo).port;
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
      downloadFolders: [],
      jellyfinToken: TOKEN,
    });
    for (const [name, text] of files) writeFileSync(path.join(root, 'nginx/conf', name), text);
    spawnSync('chmod', ['-R', 'a+rX', root]);
    for (const d of ['cache/img', 'nginx/temp']) chmodSync(path.join(root, d), 0o777);
    const t = spawnSync(NGINX as string, nginxArgs(path.join(root, 'nginx'), ['-t']), { encoding: 'utf8' });
    if (t.status !== 0) throw new Error(`nginx -t: ${t.stderr}`);
    const s = spawnSync(NGINX as string, nginxArgs(path.join(root, 'nginx'), ['-g', 'daemon on;']), { encoding: 'utf8' });
    if (s.status !== 0) throw new Error(`nginx start: ${s.stderr}`);
    for (let i = 0; i < 50; i++) {
      if (await get(port, '/').then(() => true, () => false)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
  }, 30_000);

  afterAll(async () => {
    if (root) spawnSync(NGINX as string, nginxArgs(path.join(root, 'nginx'), ['-s', 'stop']));
    await new Promise((r) => setTimeout(r, 200));
    await app?.close();
    jellyfin.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('a grant opens the Arabic-named NAS file: 206, the same bytes, the type the backend chose', async () => {
    const r = await get(port, `/s/${grant()}/${encodeURIComponent('عائلة زيزي')}.mp4`, { headers: { Range: 'bytes=1000-99999' } });
    expect(r.status).toBe(206);
    expect(sha(r.body)).toBe(sha(video.subarray(1000, 100000)));
    expect(r.headers['content-type']).toBe('video/mp4');
    expect(r.headers['content-range']).toBe(`bytes 1000-99999/${video.length}`);
    expect(r.headers['cache-control']).toBe('private');
    // nginx does not pass the backend's internal headers on to the phone.
    expect(r.headers['x-accel-redirect']).toBeUndefined();
    expect(r.headers['x-sa7-burst']).toBeUndefined();
  });

  it('the whole file without Range, and HEAD, work too', async () => {
    const g = grant();
    const all = await get(port, `/s/${g}/f.mp4`);
    expect(all.status).toBe(200);
    expect(sha(all.body)).toBe(sha(video));
    const head = await get(port, `/s/${g}/f.mp4`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(head.headers['content-length']).toBe(String(video.length));
    expect(head.body.length).toBe(0);
  }, 15_000);

  it('a long Arabic title in the URL', async () => {
    const name = encodeURIComponent(`${'مسلسل الحلقة الطويلة '.repeat(6)}.mp4`);
    const r = await get(port, `/s/${grant()}/${name}`, { headers: { Range: 'bytes=0-9' } });
    expect(r.status).toBe(206);
    expect(r.body.equals(video.subarray(0, 10))).toBe(true);
  });

  it('refusals reach the phone as the backend wrote them, and are counted', async () => {
    clearLog();
    const forged = issueGrant('x'.repeat(64), { kind: 'f', ip: '127.0.0.1', expires: nowS() + 60, id: 1, extra: 0 });
    const cases: [string, Record<string, string>, string | undefined, number, string][] = [
      [`/s/${forged}/f.mp4`, {}, undefined, 403, 'forbidden'],
      [`/s/${grant({ expires: nowS() - 1 })}/f.mp4`, {}, undefined, 410, 'expired'],
      [`/s/${grant()}/f.mp4`, {}, '127.0.0.2', 403, 'forbidden'],
      [`/s/${grant()}/f.mp4`, { 'User-Agent': 'Wget/1.21.4' }, undefined, 403, 'forbidden'],
      [`/s/${grant({ id: 99 })}/f.mp4`, {}, undefined, 404, 'not found'],
    ];
    for (const [url, headers, from, status, text] of cases) {
      const r = await get(port, url, { headers: { Range: 'bytes=0-99', ...headers }, from });
      expect(r.status, url).toBe(status);
      expect(r.body.toString(), url).toBe(text);
      expect(r.headers['content-type']).toBe('text/plain; charset=utf-8');
    }
    // The address is the one nginx saw: the phone cannot write its own X-Real-IP.
    const spoof = await get(port, `/s/${grant()}/f.mp4`, { from: '127.0.0.2', headers: { 'X-Real-IP': '127.0.0.1', Range: 'bytes=0-99' } });
    expect(spoof.status).toBe(403);
    expect(reasons()).toEqual(['bad_grant@127.0.0.1x1', 'expired@127.0.0.1x1', 'ip_mismatch@127.0.0.2x2', 'blocked_agent@127.0.0.1x1', 'not_found@127.0.0.1x1']);
  });

  it('a grant for one address does not open the file from another', async () => {
    const r = await get(port, `/s/${grant({ ip: '127.0.0.2' })}/f.mp4`, { headers: { Range: 'bytes=0-99' }, from: '127.0.0.2' });
    expect(r.status).toBe(206);
    expect((await get(port, `/s/${grant({ ip: '127.0.0.2' })}/f.mp4`, { headers: { Range: 'bytes=0-99' } })).status).toBe(403);
  });

  it('maintenance: nginx answers 503 before the backend is asked', async () => {
    clearLog();
    const flag = path.join(root, 'data', 'maintenance.flag');
    writeFileSync(flag, '1');
    try {
      const r = await get(port, `/s/${grant()}/f.mp4`);
      expect(r.status).toBe(503);
      expect(r.body.toString()).toContain('maintenance');
    } finally {
      rmSync(flag, { force: true });
    }
    expect(reasons()).toEqual([]);
    expect((await get(port, `/s/${grant()}/f.mp4`, { headers: { Range: 'bytes=0-9' } })).status).toBe(206);
  });

  it('the burst the backend gives is the one nginx applies: fast first, then the cap (contract 5.4)', async () => {
    // Settings above: 400 KB/s, 1 MB burst. 1.2 MB with the burst: at once. The same range again
    // carries on (no new burst): at the cap, ~2 s (nginx lets one second's worth go at once).
    // Grants are deterministic: same file, address and expiry = same grant, and the burst memory is
    // per grant. A fresh expiry makes a grant no other test has used.
    const g = grant({ expires: nowS() + 7777 });
    const range = { Range: 'bytes=0-1228799' };
    const first = await get(port, `/s/${g}/f.mp4`, { headers: range });
    expect(first.body.length).toBe(1228800);
    expect(first.ms).toBeLessThan(900);
    const again = await get(port, `/s/${g}/f.mp4`, { headers: range });
    expect(sha(again.body)).toBe(sha(video.subarray(0, 1228800)));
    expect(again.ms).toBeGreaterThan(1500);
    expect(again.ms).toBeLessThan(4000);
  }, 15_000);

  it('a file only Jellyfin knows goes through /_jf/ with the token, nothing from the phone', async () => {
    jfSeen.length = 0;
    const r = await get(port, `/s/${grant({ id: 2 })}/x.mkv`, { headers: { Range: 'bytes=10-1009', Cookie: 'a=1' } });
    expect(r.status).toBe(206);
    expect(sha(r.body)).toBe(sha(video.subarray(10, 1010)));
    expect(r.headers['content-type']).toBe('video/x-matroska');
    const seen = jfSeen.find((x) => x.url.startsWith('/Videos/'));
    expect(seen?.url).toBe(`/Videos/${ITEM}/stream?static=true&mediaSourceId=${SRC_JF}`);
    expect(seen?.headers.authorization).toContain(`Token="${TOKEN}"`);
    expect(seen?.headers.cookie).toBeUndefined();
  });

  it('subtitles come from Jellyfin as VTT or SRT', async () => {
    jfSeen.length = 0;
    const r = await get(port, `/s/${grant()}/sub/2.vtt`);
    expect(r.status).toBe(200);
    expect(r.body.toString()).toContain('مرحبا');
    expect(jfSeen.at(-1)?.url).toBe(`/Videos/${ITEM}/${SRC}/Subtitles/2/0/Stream.vtt`);
    expect((await get(port, `/s/${grant()}/sub/2.srt`)).status).toBe(200);
    expect(jfSeen.at(-1)?.url).toBe(`/Videos/${ITEM}/${SRC}/Subtitles/2/0/Stream.srt`);
    expect((await get(port, `/s/${grant()}/sub/5.vtt`)).status).toBe(404);
  });

  it('the Content-Type: from the backend in /_nas/, from Jellyfin in /_jf/ (proxy_pass keeps the type of its upstream)', async () => {
    // Found with T041: nginx keeps the type the backend sends only where it serves the file itself
    // (alias). Through proxy_pass the type is Jellyfin's, which is right for its own streams
    // (text/vtt, application/x-subrip, audio/mpeg, the container type).
    expect((await get(port, `/s/${grant()}/f.mp4`, { headers: { Range: 'bytes=0-9' } })).headers['content-type']).toBe('video/mp4');
    // The media type is Jellyfin's; nginx may add "; charset=utf-8" (which is right for Arabic text).
    const typeOf = async (url: string) => String((await get(port, url)).headers['content-type']).split(';')[0];
    expect(await typeOf(`/s/${grant()}/sub/2.vtt`)).toBe('text/vtt');
    expect(await typeOf(`/s/${grant()}/sub/2.srt`)).toBe('application/x-subrip');
  });

  it('a song the browser cannot play arrives as MP3 from Jellyfin', async () => {
    jfSeen.length = 0;
    const r = await get(port, `/s/${grant({ id: 3, extra: 1 })}/song.mp3`);
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toBe('audio/mpeg');
    expect(r.body.toString()).toBe('ID3-fake-mp3');
    expect(jfSeen.at(-1)?.url).toBe(`/Audio/${ITEM}/stream.mp3?mediaSourceId=${SRC_SONG}&audioCodec=mp3&audioBitRate=192000&static=false`);
  });

  it('route b end to end: play, rewritten playlist, segments through /_jf/ with the token, stop', async () => {
    jfSeen.length = 0;
    const body = JSON.stringify({ caps: { containers: ['mp4'], video: ['h264'], audio: ['aac'], hls: 'mse', device: 'android' } });
    const play = await new Promise<Res>((resolve, reject) => {
      const t0 = performance.now();
      const req = http.request({ host: '127.0.0.1', port, path: `/api/play/${ITEM_B}`, method: 'POST', agent: false, headers: { 'Content-Type': 'application/json' } }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks), ms: performance.now() - t0 }));
      });
      req.on('error', reject);
      req.end(body);
    });
    expect(play.status).toBe(200);
    const b = JSON.parse(play.body.toString());
    expect([b.route, b.stream.type]).toEqual(['b', 'hls']);
    expect(b.external.url).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${port}/s/`));

    const pl = await get(port, b.stream.url);
    expect(pl.status).toBe(200);
    expect(pl.headers['content-type']).toBe('application/vnd.apple.mpegurl');
    const lines = pl.body.toString().split('\n').filter((l) => l && !l.startsWith('#'));
    expect(lines).toEqual(['hls/hls1/main/0.ts?runtimeTicks=0&actualSegmentLengthTicks=60000000', 'hls/hls1/main/1.ts?runtimeTicks=60000000&actualSegmentLengthTicks=60000000']);
    expect(pl.body.toString()).not.toContain(JF_KEY_IN_URL);

    // The phone resolves the segment line against the playlist URL, and adds a parameter of its own.
    const segUrl = new URL(`${lines[1]}&VideoCodec=hevc`, `http://x${b.stream.url}`);
    const seg = await get(port, segUrl.pathname + segUrl.search);
    expect(seg.status).toBe(200);
    expect(seg.body.equals(video.subarray(1000, 2000))).toBe(true);
    const asked = jfSeen.find((x) => x.url.startsWith(`/videos/${ITEM_B}/hls1/main/1.ts`));
    const params = new URLSearchParams(asked?.url.split('?')[1]);
    expect(params.get('PlaySessionId')).toBe('psB');
    expect(params.get('VideoCodec')).toBe('h264'); // the session's, not the phone's
    expect(params.get('runtimeTicks')).toBe('60000000');
    expect(params.has('api_key')).toBe(false);
    expect(asked?.headers.authorization).toContain(`Token="${TOKEN}"`);
    expect(remux.active()).toBe(1);

    const stop = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port, path: '/api/play/stop', method: 'POST', agent: false, headers: { 'Content-Type': 'text/plain;charset=UTF-8' } }, (res) => {
        res.resume();
        res.on('end', () => resolve(res.statusCode ?? 0));
      });
      req.on('error', reject);
      req.end(JSON.stringify({ playId: b.playId }));
    });
    expect(stop).toBe(204);
    expect(jfSeen.some((x) => x.url.startsWith('/Videos/ActiveEncodings?') && x.url.includes('playSessionId=psB'))).toBe(true);
    expect((await get(port, b.stream.url)).status).toBe(404);
  });

  it('the self-check path still reaches the backend from the server only', async () => {
    // The probe wants a NAS file of 16 MB or more; this catalogue has none, so the backend says so.
    const own = await get(port, '/s/_probe/file');
    expect(own.status).toBe(404);
    expect(own.body.toString()).toContain('16 MB');
    expect((await get(port, '/s/_probe/file', { from: '127.0.0.2' })).status).toBe(403);
  });
});
