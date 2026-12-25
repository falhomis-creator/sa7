// T129.1 — The free cards with a real nginx in front of the real backend (decision ق-11; contract 6.11):
// the owner uploads a file of cards THROUGH nginx as his browser will, a large file passes where
// every other request is small, a file past nginx's own limit is refused by nginx, and no card
// number is left in nginx's access log. Skipped where no nginx is found (like nginx.test.ts).

import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { claimCard } from '../../src/cards/claim.js';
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

interface Res {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}
/** `from`: the address the request leaves from (any of 127.0.0.0/8 is this machine's): another subscriber's line. */
function call(port: number, url: string, o: { method?: string; headers?: Record<string, string>; body?: unknown; from?: string } = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const data = o.body === undefined ? undefined : JSON.stringify(o.body);
    const req = http.request(
      { host: '127.0.0.1', port, path: url, method: o.method ?? 'GET', agent: false, ...(o.from ? { localAddress: o.from } : {}), headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(data)) } : {}), ...o.headers } },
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

describe.skipIf(!NGINX)('the free cards with a real nginx and the real backend', () => {
  let root: string;
  let port: number;
  let db: Db;
  let app: ReturnType<typeof buildApp>;
  let cookie = '';
  const jellyfin = http.createServer((_q, r) => r.writeHead(404).end());
  const nginxDir = () => path.join(root, 'nginx');

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'sa7-cards-nginx-'));
    for (const d of ['frontend/dist', 'data', 'live', 'cache/img', 'nginx/conf', 'nginx/logs', 'nginx/temp']) mkdirSync(path.join(root, d), { recursive: true });
    writeFileSync(path.join(root, 'frontend/dist/index.html'), '<!doctype html><title>sa7</title>');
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
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, nginx: { env, exe: NGINX as string } });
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

  const admin = (url: string, method = 'GET', body?: unknown) => call(port, url, { method, headers: { cookie, 'X-Sa7-Admin': '1' }, ...(body === undefined ? {} : { body }) });
  const json = (r: { body: string }) => JSON.parse(r.body) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

  it('a file of 20,000 cards goes through nginx: looked at, saved once, refused the second time; one past nginx\'s megabyte is stopped by nginx', async () => {
    const pool = json(await admin('/api/admin/cards/pools', 'POST', { name: 'عادي 200' })).id as number;
    // as a Windows editor saves it: a byte-order mark and CRLF line endings; 24 characters a card, about 520 KB
    const cards = Array.from({ length: 20_000 }, (_, i) => `NGX${String(i).padStart(21, '0')}`);
    const text = `\uFEFF${cards.join('\r\n')}\r\n`;
    expect(Buffer.byteLength(JSON.stringify({ text }))).toBeGreaterThan(500_000);

    const look = await admin('/api/admin/cards/upload', 'POST', { poolId: pool, text, fileName: 'cards.txt', commit: false });
    expect(look.status).toBe(200);
    expect(json(look)).toMatchObject({ committed: false, lines: 20_000, fresh: 20_000, duplicates: { inFile: 0, existing: 0 }, invalid: { count: 0 } });
    const saved = await admin('/api/admin/cards/upload', 'POST', { poolId: pool, text, fileName: 'cards.txt', label: 'دفعة ديسمبر', commit: true });
    expect(saved.status).toBe(201);
    expect(json(saved).batch).toMatchObject({ added: 20_000, createdBy: 'fares', fileName: 'cards.txt', label: 'دفعة ديسمبر' });
    const again = await admin('/api/admin/cards/upload', 'POST', { poolId: pool, text, commit: true });
    expect(again.status).toBe(422);
    expect(json(again).error.details).toEqual({ text: 'no new card' });
    expect(json(await admin('/api/admin/cards')).totals).toEqual({ available: 20_000, reserved: 0, wonToday: 0, wonTotal: 0 });

    // past client_max_body_size (1m): nginx answers, the backend never sees it
    const huge = await admin('/api/admin/cards/upload', 'POST', { poolId: pool, text: 'x'.repeat(1_100_000), commit: false });
    expect(huge.status).toBe(413);
    expect(huge.headers['x-sa7-build']).toBeUndefined();
  }, 30_000);

  it('the switch is a setting saved through nginx; a draw then gives a card, and the owner finds the winner', async () => {
    const pool = json(await admin('/api/admin/cards')).pools[0].id as number;
    const who = { ip: '10.9.67.3', deviceId: 'Qk3xZ_0123456789abcdef', device: 'android' as const };
    expect(claimCard(db, { method: 'lucky', poolId: pool, who, nowS: Math.floor(Date.now() / 1000) })).toMatchObject({ ok: false, reason: 'disabled' });
    expect((await admin('/api/admin/settings', 'PUT', { changes: { 'cards.enabled': true, 'cards.repeat_by': 'device', 'cards.daily_cap': 50 } })).status).toBe(200);
    expect(json(await admin('/api/admin/cards')).settings).toEqual({ enabled: true, dailyCap: 50, repeatBlock: true, repeatDays: 7, repeatBy: 'device' });
    const win = claimCard(db, { method: 'lucky', poolId: pool, who, nowS: Math.floor(Date.now() / 1000) });
    expect(win).toMatchObject({ ok: true, win: { code: `NGX${'0'.repeat(21)}` } });

    const wins = json(await admin('/api/admin/cards/wins?method=lucky&ip=10.9.67.3'));
    expect(wins.items).toHaveLength(1);
    expect(wins.items[0]).toMatchObject({ code: `NGX${'0'.repeat(21)}`, method: 'lucky', ip: '10.9.67.3', device: 'android', deviceTag: 'Qk3xZ_', pool: { name: 'عادي 200' } });
    const found = json(await admin('/api/admin/cards/find', 'POST', { code: `NGX${'0'.repeat(21)}` }));
    expect(found).toMatchObject({ status: 'won', win: { ip: '10.9.67.3' } });
    expect(json(await admin('/api/admin/cards')).totals).toEqual({ available: 19_999, reserved: 0, wonToday: 1, wonTotal: 1 });
  });

  it('T141.1: a raffle through nginx: opened with its own cards, entered by a phone, drawn by the owner; never cached, the cards to their winner alone', async () => {
    expect((await admin('/api/admin/settings', 'PUT', { changes: { 'cards.raffle.enabled': true } })).status).toBe(200);
    const far = new Date(Date.now() + 3 * 3600_000 + 86_400_000).toISOString().slice(0, 16); // tomorrow, on the Yemen clock
    const body = { title: 'قرعة التجربة', note: 'بالتوفيق', repeat: 'once', draw: 'manual', cards: 'RFL-0001\nRFL-0002\nRFL-0003\nRFL-0004', perWinner: 2, closeAt: far };
    expect(json(await admin('/api/admin/cards/raffles', 'POST', { ...body, commit: false }))).toMatchObject({ committed: false, look: { need: 4, winners: 2, pasted: { fresh: 4 } } });
    const saved = await admin('/api/admin/cards/raffles', 'POST', { ...body, commit: true });
    expect(saved.status).toBe(201);
    const round = json(saved).raffle.current.id as number;

    const device = 'Rf7xZ_0123456789abcdef';
    const phone = (url: string, o: { method?: string; body?: unknown } = {}) => call(port, url, { ...o, headers: { 'X-Sa7-Device': device, 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile' } });
    const look = await phone('/api/cards/raffle');
    expect([look.status, look.headers['cache-control']]).toEqual([200, 'no-store']);
    expect(json(look).raffles).toMatchObject([{ roundId: round, title: 'قرعة التجربة', note: 'بالتوفيق', state: 'open', winners: 2, perWinner: 2, entry: null }]);
    expect(Object.keys(json(look).raffles[0])).not.toContain('entrants');
    const entered = await phone('/api/cards/raffle/enter', { method: 'POST', body: { deviceId: device, roundId: round, name: 'أبو خالد' } });
    expect([entered.status, entered.headers['cache-control']]).toEqual([201, 'no-store']);
    expect((await phone('/api/cards/raffle/enter', { method: 'POST', body: { deviceId: device, roundId: round, name: 'x' } })).status).toBe(422);

    // The owner's three reports together (2026-12-17, 2026-12-24, 2026-12-25), as T141.8 answers them. On the phone's own
    // line come a private window and then another browser (or the next subscriber the hotspot gives the address to, or a
    // phone behind the same router: the server cannot tell them apart). Each has an id of its own, so each is somebody:
    // it is not shown the first one's name, it enters with its own, and it cannot change another's.
    const others = [['Pv8xZ_0123456789abcdef', 'نافذة خفية'], ['Nw9xZ_0123456789abcdef', 'زبون ثانٍ']] as const;
    for (const [browser, name] of others) {
      const again = (url: string, o: { method?: string; body?: unknown } = {}) => call(port, url, { ...o, headers: { 'X-Sa7-Device': browser } });
      expect(json(await again('/api/cards/raffle')).raffles[0], browser).toMatchObject({ state: 'open', entry: null });
      const second = await again('/api/cards/raffle/enter', { method: 'POST', body: { deviceId: browser, roundId: round, name } });
      expect([second.status, json(second).created, json(second).raffle.entry.name], browser).toEqual([201, true, name]);
    }
    expect(json(await phone('/api/cards/raffle')).raffles[0]).toMatchObject({ state: 'open', entry: { name: 'أبو خالد' } });
    // another subscriber, on another line
    const line2 = { from: '127.0.0.2', headers: { 'X-Sa7-Device': 'Ln2xZ_0123456789abcdef' } };
    expect(json(await call(port, '/api/cards/raffle', line2)).raffles[0]).toMatchObject({ entry: null });
    expect((await call(port, '/api/cards/raffle/enter', { ...line2, method: 'POST', body: { deviceId: 'Ln2xZ_0123456789abcdef', roundId: round, name: 'سالم' } })).status).toBe(201);
    // the owner's list: four entries, two addresses; the three of one address are marked
    expect(json(await admin(`/api/admin/cards/raffle-rounds/${round}/entries`))).toMatchObject({ total: 4, items: [{ name: 'أبو خالد', ip: '127.0.0.1', deviceTag: 'Rf7xZ_', shared: true }, { shared: true }, { shared: true }, { name: 'سالم', ip: '127.0.0.2', shared: false }] });
    // two prizes: one an address, though the first address entered three times
    const drawn = await admin(`/api/admin/cards/raffle-rounds/${round}/draw`, 'POST');
    expect(json(drawn)).toMatchObject({ result: { entrants: 4, eligible: 2, winners: 2, given: 4, returned: 0, leftover: 0 } });
    // on the first line exactly one of the three won (the lottery chose which), and it alone reads the cards
    const seenBy: { device: string; verdict: string; codes: string[]; body: string }[] = [];
    for (const d of [device, ...others.map((o) => o[0])]) {
      const answer = await call(port, '/api/cards/raffle', { headers: { 'X-Sa7-Device': d } });
      const r0 = json(answer).raffles[0];
      seenBy.push({ device: d, verdict: r0.verdict, codes: (r0.cards as { code: string }[]).map((c) => c.code), body: answer.body });
    }
    const winner = seenBy.filter((x) => x.verdict === 'won');
    expect(winner).toHaveLength(1);
    const codes = winner[0]?.codes ?? [];
    expect(codes).toHaveLength(2);
    for (const x of seenBy.filter((y) => y.verdict !== 'won')) {
      expect([x.verdict, x.codes], x.device).toEqual(['lost', []]);
      for (const c of codes) expect(x.body, x.device).not.toContain(c);
    }
    // a browser that keeps no id, on the winner's line: nothing of the win
    const noId = await call(port, '/api/cards/raffle');
    expect(json(noId).raffles[0]).toMatchObject({ entry: null, verdict: null, cards: [] });
    for (const c of codes) expect(noId.body).not.toContain(c);
    // a phone that did not enter, on a third line: the names alone
    const stranger = await call(port, '/api/cards/raffle', { from: '127.0.0.3', headers: { 'X-Sa7-Device': 'Qk3xZ_0123456789abcdef' } });
    expect(json(stranger).raffles[0]).toMatchObject({ entry: null, verdict: null, cards: [] });
    // «كروتي» of each phone on the first line: the winner's two cards, and nobody else's anything
    for (const x of seenBy) {
      const mine = (json(await call(port, '/api/cards/mine', { headers: { 'X-Sa7-Device': x.device } })).items as { code: string; method: string; raffle: string }[]).map((c) => [c.code, c.method, c.raffle]).sort();
      expect(mine, x.device).toEqual(x.verdict === 'won' ? codes.map((c) => [c, 'raffle', 'قرعة التجربة']).sort() : []);
    }
    expect(json(await admin('/api/admin/cards/wins?method=raffle')).total).toBe(4);
  });

  it('without the session nothing answers, and no card number is in nginx\'s access log', async () => {
    expect((await call(port, '/api/admin/cards')).status).toBe(401);
    expect((await call(port, '/api/admin/cards/upload', { method: 'POST', headers: { 'X-Sa7-Admin': '1' }, body: { poolId: 1, text: '1234', commit: true } })).status).toBe(401);
    // the log is buffered: "reopen" makes nginx write what it holds
    spawnSync(NGINX as string, nginxArgs(nginxDir(), ['-s', 'reopen']));
    let log = '';
    for (let i = 0; i < 40 && !log.includes('/api/admin/cards/find'); i++) {
      await new Promise((r) => setTimeout(r, 250));
      log = readFileSync(path.join(nginxDir(), 'logs', 'access.log'), 'utf8');
    }
    expect(log).toContain('"POST /api/admin/cards/upload" 201');
    expect(log).toContain('"POST /api/admin/cards/upload" 413');
    expect(log).toContain('"POST /api/admin/cards/find" 200');
    expect(log).not.toContain('NGX0');
    // T141.1: the raffle's requests are there, without a card of it or the name a phone gave
    expect(log).toContain('"POST /api/cards/raffle/enter" 201');
    expect(log).toMatch(/"POST [/]api[/]admin[/]cards[/]raffle-rounds[/]\d+[/]draw" 200/);
    expect(log).not.toContain('RFL-');
    expect(log).not.toContain('Rf7xZ_');
  }, 30_000);
});
