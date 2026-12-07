// Decision ق-01 end to end: a real nginx (deploy/nginx/) in front of the REAL backend, a folder
// standing for the NAS, and nginx's own access log. What only the two halves together can prove:
//   - the speed the owner set for one subscriber is the speed nginx gives him, from his next
//     request, while the subscriber beside him keeps the policy's
//   - the bytes nginx writes in its log ($body_bytes_sent) are counted for the right phone and the
//     right file ($request_id is the same on both sides), whole downloads and resumed ones
//   - "who downloads now" holds a download until nginx writes its end, and no longer
// Runs only where an nginx binary is found (SA7_TEST_NGINX, or nginx on the PATH outside Windows).

import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { downloadsPage } from '../../src/admin/downloads.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { removeLimit, setLimit } from '../../src/downloads/clients.js';
import { DownloadUsage } from '../../src/downloads/usage.js';
import { nginxArgs } from '../../src/nginx/apply.js';
import { renderNginx } from '../../src/nginx/render.js';
import { AccessLog } from '../../src/stats/nginxLog.js';
import { Activity } from '../../src/stats/now.js';

function findNginx(): string | null {
  if (process.env.SA7_TEST_NGINX) return process.env.SA7_TEST_NGINX;
  if (process.platform === 'win32') return null;
  const r = spawnSync('sh', ['-c', 'command -v nginx'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}
const NGINX = findNginx();
const MB = 1024 * 1024;
const NAS_HOST = '192.168.50.233';
const FILE = 'عائلة زيزي 1963.mkv';
const ITEM = 'a'.repeat(32);
const SIZE = 700 * 1024; // at 0.2 MB/s: a little over three seconds
const PHONE_A = 'a'.repeat(22);
const PHONE_B = 'b'.repeat(22);

interface Res {
  status: number;
  body: Buffer;
  ms: number;
}
function request(port: number, url: string, o: { headers?: Record<string, string>; from?: string; method?: string; body?: unknown } = {}): { done: Promise<Res>; started: Promise<number> } {
  const t0 = performance.now();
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
        res.on('data', (c: Buffer) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks), ms: performance.now() - t0 }));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end(data);
  });
  return { done, started };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const listen = (s: http.Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));
async function freePort(): Promise<number> {
  const s = http.createServer();
  const p = await listen(s);
  await new Promise((r) => s.close(r));
  return p;
}

describe.skipIf(!NGINX)('a speed for one subscriber, and what he downloaded, through a real nginx', () => {
  let root: string;
  let port: number;
  let db: Db;
  let app: ReturnType<typeof buildApp>;
  let activity: Activity;
  let log: AccessLog;
  const jellyfin = http.createServer((_q, r) => r.writeHead(404).end());
  const nginx = (extra: string[]) => spawnSync(NGINX as string, nginxArgs(path.join(root, 'nginx'), extra), { encoding: 'utf8' });

  /** As the button does, with the phone's id. Two phones on two addresses of this machine. */
  const link = async (deviceId: string, from: string): Promise<string> => {
    const r = await request(port, `/api/download/${ITEM}`, { method: 'POST', body: { deviceId }, from }).done;
    expect(r.status, r.body.toString()).toBe(200);
    return (JSON.parse(r.body.toString()) as { url: string }).url;
  };
  const clientOf = (deviceId: string) => Number((db.prepare('SELECT id FROM download_clients WHERE device_id = ?').get(deviceId) as { id: number }).id);
  /** nginx writes its log every 10 seconds; asked to reopen it, it writes what it holds at once. */
  const counted = async (want: () => boolean): Promise<void> => {
    for (let i = 0; i < 60; i++) {
      nginx(['-s', 'reopen']);
      await sleep(200);
      await log.poll();
      if (want()) return;
    }
    throw new Error('nginx never wrote the lines');
  };
  const usage = () => db.prepare('SELECT client_id, file_id, bytes, requests FROM download_usage ORDER BY client_id').all() as { client_id: number; file_id: number; bytes: number; requests: number }[];

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'sa7-dlc-'));
    for (const d of ['frontend/dist', 'data', 'nas/sa7-02', 'live', 'cache/img', 'nginx/conf', 'nginx/logs', 'nginx/temp']) mkdirSync(path.join(root, d), { recursive: true });
    writeFileSync(path.join(root, 'frontend/dist/index.html'), '<!doctype html><title>sa7</title>');
    writeFileSync(path.join(root, 'frontend/dist/maintenance.html'), '<p>maintenance</p>');
    writeFileSync(path.join(root, 'nas/sa7-02', FILE), randomBytes(SIZE));
    const mime = ['/etc/nginx/mime.types', path.join(path.dirname(NGINX as string), 'conf', 'mime.types')].find((f) => existsSync(f));
    if (!mime) throw new Error('mime.types not found next to nginx');
    cpSync(mime, path.join(root, 'nginx/conf/mime.types'));

    db = openDatabase(':memory:');
    migrate(db);
    db.raw.exec(`
      UPDATE tabs SET download = 1 WHERE id = 1;
      INSERT INTO sections (jf_id, jf_name, kind, status, tab_id) VALUES ('${'e'.repeat(32)}', 'الأفلام العربية', 'movies', 'active', 1);
      INSERT INTO titles (jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, runtime_s) VALUES ('${ITEM}', 1, 'movie', 'عائلة زيزي', 'x', 0, 'x', 1, 20);
      -- the policy for everyone: no cap, so that the only cap in this file is the owner's limit
      INSERT INTO settings (key, value) VALUES ('dl.rate_mbps', '0');
    `);
    db.prepare(`INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, file_name, nas_path, container, size, duration_s, bitrate, seen_run) VALUES (1, ?, ?, 1, ?, ?, 'mkv', ?, 20, NULL, 1)`).run(
      'b'.repeat(32), ITEM, FILE, `\\\\${NAS_HOST}\\sa7-02\\${FILE}`, SIZE,
    );

    activity = new Activity();
    log = new AccessLog({ file: path.join(root, 'nginx/logs/access.log'), autoPoll: false, activity, usage: new DownloadUsage(db) });
    app = buildApp({
      db, build: 'itest', jellyfinUp: async () => true, syncRunning: () => false, nasHost: NAS_HOST, grantSecret: 'g'.repeat(64),
      download: { fileCheck: async () => 'ok' }, activity, accessLog: log,
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    port = await freePort();
    const files = renderNginx({
      root, port, backendPort: (app.server.address() as AddressInfo).port, jellyfinAddr: `127.0.0.1:${await listen(jellyfin)}`, nasRoot: path.join(root, 'nas'), liveDir: path.join(root, 'live'),
      streamConn: 3, dlConn: 1, jellyfinToken: 'beef'.repeat(8),
    });
    for (const [name, text] of files) writeFileSync(path.join(root, 'nginx/conf', name), text);
    spawnSync('chmod', ['-R', 'a+rX', root]);
    for (const d of ['cache/img', 'nginx/temp', 'nginx/logs']) chmodSync(path.join(root, d), 0o777);
    const t = nginx(['-t']);
    if (t.status !== 0) throw new Error(`nginx -t: ${t.stderr}`);
    const s = nginx(['-g', 'daemon on;']);
    if (s.status !== 0) throw new Error(`nginx start: ${s.stderr}`);
    for (let i = 0; i < 50; i++) {
      if (await request(port, '/').done.then(() => true, () => false)) break;
      await sleep(100);
    }
    // the first read: the count of downloads starts from here
    nginx(['-s', 'reopen']);
    await sleep(200);
    await log.poll();
  }, 30_000);

  afterAll(async () => {
    if (root) nginx(['-s', 'stop']);
    await sleep(200);
    await app?.close(); // closes the log reader with it
    jellyfin.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('the limited subscriber gets the owner\'s speed from his next request, the other keeps the policy\'s; each is counted his own bytes', async () => {
    const a = await link(PHONE_A, '127.0.0.1');
    const b = await link(PHONE_B, '127.0.0.2');
    // before any limit: the whole file at once, for both
    const fast = await request(port, a, { from: '127.0.0.1' }).done;
    expect([fast.status, fast.body.length]).toEqual([200, SIZE]);
    expect(fast.ms).toBeLessThan(1500);
    // it stays "downloading now" until nginx writes its line (every 10 seconds on the server; at once here)
    expect(downloadsPage({ db, activity, log }, 'today').now).toHaveLength(1);
    await counted(() => usage().length === 1);
    expect(downloadsPage({ db, activity, log }, 'today').now).toEqual([]);

    // the owner slows the first phone to 0.2 MB/s: the link he already holds is slowed
    expect(setLimit(db, { clientId: clientOf(PHONE_A), rateMbps: 0.2, until: 'today', nowMs: Date.now(), by: 'fares' })).not.toBeNull();
    const slow = request(port, a, { from: '127.0.0.1' });
    expect(await slow.started).toBe(200);
    // while it runs: he is "downloading now", with the film and his speed
    await sleep(600);
    await log.poll();
    const during = downloadsPage({ db, activity, log }, 'today');
    expect(during.exact).toBe(true);
    expect(during.now).toMatchObject([{ ip: '127.0.0.1', client: { deviceId: 'aaaaaaaa', limit: { rateMbps: 0.2 } }, files: [{ name: 'عائلة زيزي', rateBps: Math.floor(0.2 * MB) }], estimated: true }]);
    // the other phone, meanwhile, is not slowed
    const other = await request(port, b, { from: '127.0.0.2' }).done;
    expect([other.status, other.body.length]).toEqual([200, SIZE]);
    expect(other.ms).toBeLessThan(1500);
    const s = await slow.done;
    expect(s.body.length).toBe(SIZE);
    // 700 KB at 209,715 bytes a second: 3.3 seconds
    expect(s.ms).toBeGreaterThan(2600);
    expect(s.ms).toBeLessThan(6000);

    // nginx's log: two whole files for the first phone, one for the second, each under its file
    await counted(() => usage().reduce((n, r) => n + r.requests, 0) >= 3);
    expect(usage()).toEqual([
      { client_id: clientOf(PHONE_A), file_id: 1, bytes: 2 * SIZE, requests: 2 },
      { client_id: clientOf(PHONE_B), file_id: 1, bytes: SIZE, requests: 1 },
    ]);
    const after = downloadsPage({ db, activity, log }, 'today');
    expect(after.now).toEqual([]);
    expect(after.totals).toEqual({ bytes: 3 * SIZE, files: 1, clients: 2 });
    expect(after.top.map((t) => [t.client.deviceId, t.bytes])).toEqual([['aaaaaaaa', 2 * SIZE], ['bbbbbbbb', SIZE]]);
    // T130.1 (015_download_hours): the same bytes per hour, client and the address nginx saw
    const hours = db.prepare('SELECT client_id, ip, SUM(bytes) AS bytes FROM download_hours GROUP BY client_id, ip ORDER BY client_id').all();
    expect(hours).toEqual([
      { client_id: clientOf(PHONE_A), ip: '127.0.0.1', bytes: 2 * SIZE },
      { client_id: clientOf(PHONE_B), ip: '127.0.0.2', bytes: SIZE },
    ]);
    const hourNow = Math.floor(Date.now() / 3_600_000);
    expect((db.prepare('SELECT DISTINCT hour FROM download_hours').all() as { hour: number }[]).every((r) => r.hour === hourNow || r.hour === hourNow - 1)).toBe(true);
  }, 40_000);

  it('a resumed download is counted for the bytes it really sent; the limit removed, he is as fast as anyone', async () => {
    const before = usage().find((r) => r.client_id === clientOf(PHONE_A))?.bytes ?? 0;
    expect(removeLimit(db, clientOf(PHONE_A))).toBe(true);
    const a = await link(PHONE_A, '127.0.0.1');
    const tail = await request(port, a, { from: '127.0.0.1', headers: { Range: `bytes=${SIZE - 1000}-` } }).done;
    expect([tail.status, tail.body.length]).toEqual([206, 1000]);
    expect(tail.ms).toBeLessThan(1500);
    await counted(() => (usage().find((r) => r.client_id === clientOf(PHONE_A))?.bytes ?? 0) > before);
    expect(usage().find((r) => r.client_id === clientOf(PHONE_A))).toEqual({ client_id: clientOf(PHONE_A), file_id: 1, bytes: before + 1000, requests: 3 });
  }, 30_000);
});
