// T110 — The "تحميل" button end to end: a real nginx (deploy/nginx/) in front of the REAL backend,
// and a folder standing for the NAS. What only the two halves together can prove:
//   - the link the backend issues opens the Arabic-named file as an attachment under the TITLE's
//     name, the whole of it or from where a cut download stopped (206)
//   - the speed nginx applies is the one the policy gives, in both modes (fixed, share of the length)
//   - a download at its cap beside a viewing from the same address: the viewing keeps its own speed,
//     and neither takes the other's connections (zones sa7_dl and sa7_stream)
//   - one download at a time per address: a second one is refused while the first runs
//   - turned off by the owner: the next request on the link is refused, the open one finishes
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
import { renderNginx } from '../../src/nginx/render.js';
import { issueGrant } from '../../src/playback/grants.js';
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
const FILE = 'عائلة زيزي 1963.mkv';
const TITLE = 'عائلة زيزي';
const SECRET = 'g'.repeat(64);
const ITEM = 'a'.repeat(32);
// The owner's report of 2026-12-04: a film whose Arabic title is longer than 130 characters, an MP4.
// Its file on the "NAS" has a long Arabic name too, as long as this disk takes (255 bytes a name on
// Linux; the real NAS takes more, which only the server can show).
const LONG_ITEM = 'c'.repeat(32);
const LONG_TITLE = 'حصريا _ تحميل ومشاهدة اون لاين فيلم الأكشن والمغامرات والخيال العلمي الجزء الثالث مترجم للعربية بجودة عالية نسخة أصلية كاملة بدون حذف من موقع الأفلام العربية الأول';
const LONG_FILE = `${[...LONG_TITLE].slice(0, 125).join('')}.mp4`;
const LONG_SIZE = 2 * MB + 12_345;
const SIZE = 3 * MB;
/** 0.1 MB/s, the slowest fixed speed the owner can set: just above the floor. */
const SLOW = 104_857;

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: Buffer;
  ms: number;
}
interface Opts {
  headers?: Record<string, string>;
  from?: string;
  method?: string;
  body?: unknown;
}
function request(port: number, url: string, o: Opts = {}): { done: Promise<Res>; started: Promise<number>; received: () => number; abort: () => void } {
  const t0 = performance.now();
  let got = 0;
  let abort = () => {};
  let onStart: (status: number) => void = () => {};
  const started = new Promise<number>((r) => (onStart = r));
  const done = new Promise<Res>((resolve, reject) => {
    const data = o.body === undefined ? undefined : JSON.stringify(o.body);
    const req = http.request(
      {
        host: '127.0.0.1', port, path: url, method: o.method ?? 'GET', localAddress: o.from, agent: false,
        headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(data)) } : {}), ...o.headers },
      },
      (res) => {
        onStart(res.statusCode ?? 0);
        const chunks: Buffer[] = [];
        res.on('data', (c: Buffer) => {
          chunks.push(c);
          got += c.length;
        });
        const finish = () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks), ms: performance.now() - t0 });
        res.on('end', finish);
        res.on('close', finish); // an aborted download ends here
        res.on('error', finish);
      },
    );
    abort = () => req.destroy();
    req.on('error', (e) => (got > 0 ? undefined : reject(e)));
    req.end(data);
  });
  return { done, started, received: () => got, abort };
}
const get = (port: number, url: string, o: Opts = {}) => request(port, url, o).done;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const listen = (s: http.Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));
async function freePort(): Promise<number> {
  const s = http.createServer();
  const p = await listen(s);
  await new Promise((r) => s.close(r));
  return p;
}

describe.skipIf(!NGINX)('the "تحميل" button through a real nginx and the real backend', () => {
  let root: string;
  let port: number;
  let db: Db;
  let app: ReturnType<typeof buildApp>;
  let blocked: BlockedLog;
  let video: Buffer;
  let longVideo: Buffer;
  const jellyfin = http.createServer((_q, r) => r.writeHead(404).end());
  const nowS = () => Math.floor(Date.now() / 1000);
  const setting = (key: string, value: unknown) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  /** The general policy for a test; the levels below it all follow. */
  const policy = (mode: 'fixed' | 'ratio', value: number) => {
    setting('dl.rate_mode', mode);
    setting(mode === 'fixed' ? 'dl.rate_mbps' : 'dl.rate_percent', value);
  };
  /** As the button does: ask for the link, through nginx. */
  const link = async (from?: string, item = ITEM): Promise<{ url: string; name: string; sizeBytes: number; expiresInS: number }> => {
    const r = await get(port, `/api/download/${item}`, { method: 'POST', body: {}, from });
    expect(r.status, r.body.toString()).toBe(200);
    return JSON.parse(r.body.toString());
  };
  const reasons = () => {
    blocked.flush();
    return (db.prepare('SELECT reason, SUM(count) AS n FROM blocked_log GROUP BY reason ORDER BY reason').all() as { reason: string; n: number }[]).map((r) => `${r.reason}x${r.n}`);
  };

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'sa7-dl-'));
    video = randomBytes(SIZE);
    for (const d of ['frontend/dist', 'data', `nas/${SHARE}/${DIR}`, 'live', 'cache/img', 'nginx/conf', 'nginx/logs', 'nginx/temp']) mkdirSync(path.join(root, d), { recursive: true });
    writeFileSync(path.join(root, 'frontend/dist/index.html'), '<!doctype html><title>sa7</title>');
    writeFileSync(path.join(root, 'frontend/dist/maintenance.html'), '<p>maintenance</p>');
    writeFileSync(path.join(root, `nas/${SHARE}/${DIR}/${FILE}`), video);
    longVideo = randomBytes(LONG_SIZE);
    writeFileSync(path.join(root, `nas/${SHARE}/${DIR}/${LONG_FILE}`), longVideo);
    const mime = ['/etc/nginx/mime.types', path.join(path.dirname(NGINX as string), 'conf', 'mime.types')].find((f) => existsSync(f));
    if (!mime) throw new Error('mime.types not found next to nginx');
    cpSync(mime, path.join(root, 'nginx/conf/mime.types'));

    // One film of 3 MB that "plays" 20 seconds, in a section whose tab allows downloads.
    db = openDatabase(':memory:');
    migrate(db);
    db.raw.exec(`
      UPDATE tabs SET download = 1 WHERE id = 1;
      INSERT INTO sections (jf_id, jf_name, kind, status, tab_id) VALUES ('${'e'.repeat(32)}', 'الأفلام العربية', 'movies', 'active', 1);
      INSERT INTO titles (jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, runtime_s) VALUES ('${ITEM}', 1, 'movie', '${TITLE}', 'x', 0, 'x', 1, 20);
      -- Watching, for the test beside a download: unknown bitrate -> the ceiling, 2 MB/s, and a burst of 1 MB.
      INSERT INTO settings (key, value) VALUES ('stream.rate_max_kbps', '2048'), ('stream.burst_kb', '1024');
    `);
    db.prepare(
      `INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, file_name, nas_path, container, size, duration_s, bitrate, seen_run) VALUES (1, ?, ?, 1, ?, ?, 'mkv', ?, 20, NULL, 1)`,
    ).run('b'.repeat(32), ITEM, FILE, `\\\\${NAS_HOST}\\${SHARE}\\${DIR}\\${FILE}`, SIZE);
    db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, runtime_s) VALUES (2, ?, 1, 'movie', ?, 'y', 0, 'x', 1, 20)`).run(LONG_ITEM, LONG_TITLE);
    db.prepare(
      `INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, file_name, nas_path, container, size, duration_s, bitrate, seen_run) VALUES (2, ?, ?, 2, ?, ?, 'mp4', ?, 20, NULL, 1)`,
    ).run('d'.repeat(32), LONG_ITEM, LONG_FILE, `\\\\${NAS_HOST}\\${SHARE}\\${DIR}\\${LONG_FILE}`, LONG_SIZE);

    const jfPort = await listen(jellyfin);
    blocked = new BlockedLog(db, { autoFlush: false });
    app = buildApp({
      db, build: 'itest', jellyfinUp: async () => true, syncRunning: () => false, nasHost: NAS_HOST, grantSecret: SECRET,
      stream: { blocked },
      // the look at the NAS before a link is issued: the "NAS" here is a folder nginx reads
      download: { fileCheck: async () => 'ok' },
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const backendPort = (app.server.address() as AddressInfo).port;
    port = await freePort();
    const files = renderNginx({
      root, port, backendPort, jellyfinAddr: `127.0.0.1:${jfPort}`, nasRoot: path.join(root, 'nas'), liveDir: path.join(root, 'live'),
      streamConn: 3, dlConn: 1, jellyfinToken: 'beef'.repeat(8),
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
      await sleep(100);
    }
  }, 30_000);

  afterAll(async () => {
    if (root) spawnSync(NGINX as string, nginxArgs(path.join(root, 'nginx'), ['-s', 'stop']));
    await sleep(200);
    await app?.close();
    jellyfin.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('the link opens the whole file as an attachment named after the title, never after the file on the NAS', async () => {
    policy('fixed', 0); // no cap: this test is about the bytes
    const l = await link();
    expect(l).toMatchObject({ name: `${TITLE}.mkv`, sizeBytes: SIZE });
    expect(l.url).toMatch(/^\/dl\/[A-Za-z0-9_.-]{45}\//);
    const r = await get(port, l.url);
    expect(r.status).toBe(200);
    expect(sha(r.body)).toBe(sha(video));
    expect(r.headers['content-length']).toBe(String(SIZE));
    expect(r.headers['content-type']).toBe('video/x-matroska');
    expect(r.headers['content-disposition']).toBe(`attachment; filename*=UTF-8''${encodeURIComponent(TITLE)}.mkv`);
    expect(r.headers['accept-ranges']).toBe('bytes');
    expect(r.headers['cache-control']).toBe('private');
    // nginx passes none of the backend's internal headers on, and nothing names the file on the NAS
    for (const h of ['x-accel-redirect', 'x-accel-limit-rate', 'x-sa7-burst']) expect(r.headers[h]).toBeUndefined();
    expect(JSON.stringify(r.headers)).not.toMatch(/1963|sa7-02|_dln/);
    const head = await get(port, l.url, { method: 'HEAD' });
    expect([head.status, head.headers['content-length'], head.body.length]).toEqual([200, String(SIZE), 0]);
  }, 15_000);

  it('a film with an Arabic title over 130 characters: the whole size is announced, and the name keeps the extension of the file', async () => {
    policy('fixed', 0);
    expect([...LONG_TITLE].length).toBeGreaterThan(130);
    expect(Buffer.byteLength(LONG_FILE)).toBeGreaterThan(200); // a long name on the disk as well
    const l = await link(undefined, LONG_ITEM);
    expect(l.sizeBytes).toBe(LONG_SIZE);
    // the name: the start of the title, shortened to what a phone can store, then ".mp4" whole
    expect(l.name.endsWith('.mp4'), l.name).toBe(true);
    expect(LONG_TITLE.startsWith(l.name.slice(0, -4))).toBe(true);
    expect([...l.name].length).toBeGreaterThan(90);
    expect(Buffer.byteLength(l.name)).toBeLessThanOrEqual(200);
    expect(l.url.endsWith('.mp4')).toBe(true);

    // as a phone's browser asks: it takes compressed answers
    const asChrome = { 'Accept-Encoding': 'gzip, deflate, br', 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36' };
    const r = await get(port, l.url, { headers: asChrome });
    expect(r.status).toBe(200);
    // 1. the size of the whole file, so the phone shows "x of y" and the time left
    expect(r.headers['content-length']).toBe(String(LONG_SIZE));
    expect(r.headers['content-encoding']).toBeUndefined();
    expect(r.headers['transfer-encoding']).toBeUndefined();
    expect(r.body.length).toBe(LONG_SIZE);
    expect(sha(r.body)).toBe(sha(longVideo));
    expect(r.headers['accept-ranges']).toBe('bytes');
    // 2. the type of the video and a name that ends with its extension
    expect(r.headers['content-type']).toBe('video/mp4');
    const cd = String(r.headers['content-disposition']);
    expect(cd.startsWith("attachment; filename*=UTF-8''")).toBe(true);
    expect(cd.endsWith('.mp4')).toBe(true);
    expect(decodeURIComponent(cd.slice("attachment; filename*=UTF-8''".length))).toBe(l.name);
    expect(cd).not.toMatch(/html/i);

    // the same before any byte is asked for, and for a piece (a resumed download)
    const head = await get(port, l.url, { method: 'HEAD', headers: asChrome });
    expect([head.status, head.headers['content-length'], head.headers['content-type'], head.headers['content-disposition']]).toEqual([200, String(LONG_SIZE), 'video/mp4', cd]);
    const piece = await get(port, l.url, { headers: { ...asChrome, Range: `bytes=${MB}-` } });
    expect([piece.status, piece.headers['content-range'], piece.headers['content-length']]).toEqual([206, `bytes ${MB}-${LONG_SIZE - 1}/${LONG_SIZE}`, String(LONG_SIZE - MB)]);
    expect([piece.headers['content-type'], piece.headers['content-disposition'], piece.headers['content-encoding']]).toEqual(['video/mp4', cd, undefined]);
    expect(sha(piece.body)).toBe(sha(longVideo.subarray(MB)));
  }, 20_000);

  it('a cut download carries on from where it stopped: 206 with the rest, and a middle piece', async () => {
    policy('fixed', 0);
    const l = await link();
    const rest = await get(port, l.url, { headers: { Range: `bytes=${2 * MB}-` } });
    expect(rest.status).toBe(206);
    expect(rest.headers['content-range']).toBe(`bytes ${2 * MB}-${SIZE - 1}/${SIZE}`);
    expect(sha(rest.body)).toBe(sha(video.subarray(2 * MB)));
    expect(rest.headers['content-disposition']).toContain('attachment');
    const piece = await get(port, l.url, { headers: { Range: 'bytes=1000-99999' } });
    expect(piece.status).toBe(206);
    expect(sha(piece.body)).toBe(sha(video.subarray(1000, 100_000)));
    // a download program resumes the same way, and is not refused here (ر2)
    const idm = await get(port, l.url, { headers: { Range: 'bytes=0-9', 'User-Agent': 'Internet Download Manager' } });
    expect(idm.status).toBe(206);
    expect(idm.body.equals(video.subarray(0, 10))).toBe(true);
  }, 15_000);

  it('the internal location cannot be asked for from outside, and a viewing link is not a download link', async () => {
    expect((await get(port, `/_dln/${SHARE}/${encodeURIComponent(DIR)}/${encodeURIComponent(FILE)}`)).status).toBe(404);
    const f = issueGrant(SECRET, { kind: 'f', ip: '127.0.0.1', expires: nowS() + 3600, id: 1, extra: 0 });
    expect((await get(port, `/dl/${f}/f.mkv`)).status).toBe(403);
    const l = await link();
    expect((await get(port, l.url.replace('/dl/', '/s/'))).status).toBe(403);
    // the link is for the address that asked
    expect((await get(port, l.url, { from: '127.0.0.2', headers: { Range: 'bytes=0-9' } })).status).toBe(403);
  });

  it('fixed speed: the speed nginx applies is the one the backend chose, with no first burst', async () => {
    // 0.1 MB/s. nginx lets about one second's worth go at once, so 4 seconds' worth takes about 3.
    policy('fixed', 0.1);
    const l = await link();
    const r = await get(port, l.url, { headers: { Range: `bytes=0-${4 * SLOW - 1}` } });
    expect(r.status).toBe(206);
    expect(r.body.length).toBe(4 * SLOW);
    expect(r.ms).toBeGreaterThan(2300);
    expect(r.ms).toBeLessThan(5000);
  }, 15_000);

  it('share of the length: 3 MB that plays 20 seconds at 50% comes at 314,572 bytes/s (the whole of it in 10 seconds)', async () => {
    policy('ratio', 50);
    const l = await link();
    const rate = Math.floor(SIZE / 10);
    const r = await get(port, l.url, { headers: { Range: `bytes=0-${3 * rate - 1}` } });
    expect(r.body.length).toBe(3 * rate);
    expect(r.ms).toBeGreaterThan(1500);
    expect(r.ms).toBeLessThan(3800);
    // the policy is read at every request: at 100% the same link is half as fast, without a new link
    policy('ratio', 100);
    const slower = await get(port, l.url, { headers: { Range: `bytes=0-${Math.floor(1.5 * rate) - 1}` } });
    expect(slower.ms).toBeGreaterThan(1500);
    expect(slower.ms).toBeLessThan(3800);
  }, 20_000);

  it('a download at its cap beside a viewing from the same address: the viewing keeps its own speed', async () => {
    policy('fixed', 0.1);
    const f = issueGrant(SECRET, { kind: 'f', ip: '127.0.0.1', expires: nowS() + 5555, id: 1, extra: 0 });
    const piece = { Range: `bytes=0-${MB - 1}` };
    // alone: 1 MB inside the first burst of watching arrives at once
    const alone = await get(port, `/s/${f}/f.mkv`, { headers: piece });
    expect(alone.status).toBe(206);
    expect(alone.ms).toBeLessThan(900);

    const l = await link();
    const dl = request(port, l.url); // the whole 3 MB at 0.1 MB/s: about half a minute
    try {
      expect(await dl.started).toBe(200);
      await sleep(1200);
      const before = dl.received();
      expect(before).toBeGreaterThan(0);
      expect(before).toBeLessThan(4 * SLOW); // the download is at its cap...
      // ...and watching the same file from the same address goes at watching's speed: 2 MB/s after the
      // burst the first request took. 1.5 MB more in under 2 seconds would be impossible at 0.1 MB/s.
      const f2 = issueGrant(SECRET, { kind: 'f', ip: '127.0.0.1', expires: nowS() + 6666, id: 1, extra: 0 });
      const beside = await get(port, `/s/${f2}/f.mkv`, { headers: { Range: `bytes=0-${1.5 * MB - 1}` } });
      expect(beside.status).toBe(206);
      expect(sha(beside.body)).toBe(sha(video.subarray(0, 1.5 * MB)));
      expect(beside.ms).toBeLessThan(2000);
      // three viewings at once (stream.conn_per_client) while the download runs: none is refused for it
      const three = await Promise.all([0, 1, 2].map((i) => get(port, `/s/${issueGrant(SECRET, { kind: 'f', ip: '127.0.0.1', expires: nowS() + 7000 + i, id: 1, extra: 0 })}/f.mkv`, { headers: { Range: 'bytes=0-99999' } })));
      expect(three.map((r) => r.status)).toEqual([206, 206, 206]);
      // and the download went on at its own pace all the while (nginx sends it in steps: wait for two)
      await sleep(2500);
      const after = dl.received();
      expect(after).toBeGreaterThan(before);
      expect(after).toBeLessThan(10 * SLOW);
    } finally {
      dl.abort();
      await dl.done;
      await sleep(300); // nginx frees the connection's place in its zone
    }
  }, 25_000);

  it('one download at a time per address: a second one is refused while the first runs, and passes after it', async () => {
    policy('fixed', 0.1);
    const l = await link();
    const first = request(port, l.url);
    try {
      expect(await first.started).toBe(200);
      await sleep(300);
      const second = await get(port, l.url, { headers: { Range: 'bytes=0-9' } });
      expect(second.status).toBe(429);
      // another subscriber is not counted with him
      const other = await link('127.0.0.2');
      expect((await get(port, other.url, { from: '127.0.0.2', headers: { Range: 'bytes=0-9' } })).status).toBe(206);
      // a new link does not open a second download either: the limit is per address, not per link
      expect((await get(port, (await link()).url, { headers: { Range: 'bytes=0-9' } })).status).toBe(429);
    } finally {
      first.abort();
      await first.done;
      await sleep(300);
    }
    expect((await get(port, l.url, { headers: { Range: 'bytes=0-9' } })).status).toBe(206);
  }, 20_000);

  it('turned off by the owner: the open download finishes what it began, the next request on the link is refused', async () => {
    policy('fixed', 0.1);
    blocked.flush();
    db.raw.exec('DELETE FROM blocked_log');
    const l = await link();
    const open = request(port, l.url, { headers: { Range: `bytes=0-${3 * SLOW - 1}` } });
    expect(await open.started).toBe(206);
    await sleep(300);
    db.raw.exec('UPDATE tabs SET download = 0 WHERE id = 1');
    try {
      // the open connection: not cut
      const done = await open.done;
      expect(done.body.length).toBe(3 * SLOW);
      expect(sha(done.body)).toBe(sha(video.subarray(0, 3 * SLOW)));
      // a resumed download with the same link: refused, like a file that is not there
      const resumed = await get(port, l.url, { headers: { Range: `bytes=${3 * SLOW}-` } });
      expect([resumed.status, resumed.body.toString()]).toEqual([404, 'not found']);
      expect(resumed.headers['content-disposition']).toBeUndefined();
      // and no new link
      expect((await get(port, `/api/download/${ITEM}`, { method: 'POST', body: {} })).status).toBe(404);
      expect(reasons()).toEqual(['not_foundx1']);
    } finally {
      db.raw.exec('UPDATE tabs SET download = 1 WHERE id = 1');
    }
    // on again: the same link works while it lasts
    expect((await get(port, l.url, { headers: { Range: 'bytes=0-9' } })).status).toBe(206);
  }, 20_000);

  it('maintenance: nginx answers 503 before the backend is asked', async () => {
    const l = await link();
    const flag = path.join(root, 'data', 'maintenance.flag');
    writeFileSync(flag, '1');
    try {
      expect((await get(port, l.url)).status).toBe(503);
    } finally {
      rmSync(flag, { force: true });
    }
    expect((await get(port, l.url, { headers: { Range: 'bytes=0-9' } })).status).toBe(206);
  });
});
