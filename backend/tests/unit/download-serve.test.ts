// T110 — The "تحميل" button's two requests, and the speed policy from the owner's pages
// (FR-1501, FR-1504, FR-1505; contract 3.12, 4, 5.2 to 5.4, 6.2, 6.6). The same backend as a phone
// and the owner reach it (buildApp); nginx's half is in tests/integration/download.test.ts.

import type { LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { downloadAnswer } from '../../src/downloads/serve.js';
import { issueGrant, verifyGrant, type Grant } from '../../src/playback/grants.js';
import type { FileState } from '../../src/playback/routes.js';
import { BlockedLog } from '../../src/stream/blocked.js';

const NOW = 1_796_083_200; // 2026-12-01T00:00:00Z
const hex = (n: number, p = 'a') => `${p}${n.toString(16).padStart(31, '0')}`;
const PW = 'كلمة-سر-طويلة 2026';
const SECRET = 'g'.repeat(64);
const NAS = '10.0.0.9';
const nas = (file: string) => `\\\\${NAS}\\sa7-02\\${file}`;
const MB = 1_048_576;
const GB = 1024 * MB;
const PHONE = '10.9.67.3';

const FILM = hex(1); // "الرسالة": 2 hours, 1.5 GB, one file on the NAS
const OTHER = hex(2); // the same section; two versions on the NAS (mkv 3 GB, then avi 700 MB)
const NO_PATH = hex(3);
const SERIES = hex(10);
const [E1, E2] = [hex(1, 'e'), hex(2, 'e')] as [string, string]; // 45 minutes, 300 MB each
const AUDIO = hex(40); // no length recorded
const SRC2 = hex(22, 'f');

function seed(db: Db): void {
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status, tab_id, sort_order, updated_at) VALUES
      (1, '${hex(1, 's')}', 'أفلام عربية', 'movies', 'active', 1, 1, ${NOW - 999}),
      (2, '${hex(2, 's')}', 'مسلسلات', 'series', 'active', 2, 2, ${NOW - 999}),
      (5, '${hex(5, 's')}', 'شيلات', 'audio', 'active', 4, 5, ${NOW - 999});
    UPDATE tabs SET download = 1;
  `);
  const t = db.prepare(
    `INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, quality, compat, season_count, episode_count, runtime_s)
     VALUES (?, ?, ?, ?, ?, ?, ${NOW - 100}, 'x', 1, '720p', 'web', ?, ?, ?)`,
  );
  t.run(1, FILM, 1, 'movie', 'الرسالة', 'a', 0, 0, 7200);
  t.run(2, OTHER, 1, 'movie', 'عمر المختار: أسد الصحراء', 'b', 0, 0, 7200);
  t.run(3, NO_PATH, 1, 'movie', 'بلا مسار', 'c', 0, 0, 6000);
  t.run(10, SERIES, 2, 'series', 'باب الحارة', 'e', 1, 2, null);
  t.run(40, AUDIO, 5, 'audio', 'شيلة', 'h', 0, 0, null);
  db.raw.exec(`
    INSERT INTO seasons (id, jf_id, title_id, number, name, episode_count, seen_run) VALUES (1, '${hex(1, 'c')}', 10, 1, 'الموسم 1', 2, 1);
    INSERT INTO episodes (id, jf_id, title_id, season_id, season_no, number, name, runtime_s, added_at, sort_key, seen_run) VALUES
      (1, '${E1}', 10, 1, 1, 1, 'الحلقة 1', 2700, ${NOW}, 10, 1),
      (2, '${E2}', 10, 1, 1, 2, '', 2700, ${NOW}, 20, 1);
  `);
  const f = db.prepare(
    `INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, episode_id, version_index, file_name, nas_path, container, quality, compat, size, duration_s, seen_run)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '720p', 'web', ?, ?, 1)`,
  );
  f.run(1, hex(1, 'f'), FILM, 1, null, 0, 'The.Message.1976.mkv', nas('الافلام\\The Message 1976.mkv'), 'mkv', 1.5 * GB, 7200);
  f.run(21, hex(21, 'f'), OTHER, 2, null, 0, 'lion.mkv', nas('lion.mkv'), 'mkv', 3 * GB, 7200);
  f.run(22, SRC2, OTHER, 2, null, 1, 'lion.avi', nas('lion.avi'), 'avi', 700 * MB, 7200);
  f.run(3, hex(3, 'f'), NO_PATH, 3, null, 0, 'nopath.mkv', null, 'mkv', GB, 6000);
  f.run(11, hex(11, 'f'), E1, 10, 1, 0, 'e1.mp4', nas('bab\\e1.mp4'), 'mp4', 300 * MB, 2700);
  f.run(12, hex(12, 'f'), E2, 10, 2, 0, 'e2.rmvb', nas('bab\\e2.rmvb'), 'rmvb', 300 * MB, 2700);
  f.run(40, hex(40, 'f'), AUDIO, 40, null, 0, 'sheela.mp3', nas('sheela.mp3'), 'mp3', 5 * MB, null);
}

let db: Db;
let app: ReturnType<typeof buildApp>;
let cookie: string;
let clock = NOW * 1000;
let nasState: FileState = 'ok';
let checked: string[] = [];
let blocked: BlockedLog;
beforeEach(async () => {
  clock = NOW * 1000;
  nasState = 'ok';
  checked = [];
  db = openDatabase(':memory:');
  migrate(db);
  seed(db);
  setPassword(db, 'fares', PW, NOW * 1000);
  blocked = new BlockedLog(db, { autoFlush: false, now: () => clock });
  app = buildApp({
    db, build: 'test', nasHost: NAS, grantSecret: SECRET, jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false,
    admin: { now: () => clock }, stream: { now: () => clock, blocked },
    download: { fileCheck: async (p) => (checked.push(p), nasState) },
  });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
});
afterEach(async () => {
  await app.close();
  db.close();
});

const nowS = () => Math.floor(clock / 1000);
const admin = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, body?: unknown) =>
  app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) }, ...(body !== undefined ? { payload: body as object } : {}) });
const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;
/** POST /api/download/{id} from a phone. */
const ask = (id: string, body: unknown = {}, ip = PHONE) =>
  app.inject({ method: 'POST', url: `/api/download/${id}`, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip }, payload: body as object });
interface Link {
  url: string;
  name: string;
  sizeBytes: number | null;
  expiresInS: number;
}
const link = async (id: string, body: unknown = {}) => {
  const r = await ask(id, body);
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as Link;
};
/** GET on a /dl/ URL, as nginx passes it on. */
const fetchDl = (url: string, o: { ip?: string; headers?: Record<string, string>; method?: 'GET' | 'HEAD' } = {}) =>
  app.inject({ method: o.method ?? 'GET', url, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': o.ip ?? PHONE, ...o.headers } });
const grantOf = (url: string) => /^\/dl\/([^/]+)\//.exec(url)?.[1] as string;
const dGrant = (o: Partial<Grant> = {}) => issueGrant(SECRET, { kind: 'd', ip: PHONE, expires: nowS() + 3600, id: 1, extra: 0, ...o });
const rateOf = async (url: string) => Number((await fetchDl(url)).headers['x-accel-limit-rate']);
const setting = (key: string, value: unknown) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
/** The refusals counted so far, by reason. */
const blockedRows = () => (blocked.flush(), db.prepare('SELECT reason, SUM(count) AS hits FROM blocked_log GROUP BY reason ORDER BY reason').all() as { reason: string; hits: number }[]);

describe('POST /api/download/{id} (contract 3.12)', () => {
  it('a film: a link of kind d for this address and this file, the name of the title, its size, how long it lasts', async () => {
    const r = await ask(FILM);
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const b = r.json() as Link;
    expect(Object.keys(b).sort()).toEqual(['expiresInS', 'name', 'sizeBytes', 'url']);
    expect(b.name).toBe('الرسالة.mkv');
    expect(b.sizeBytes).toBe(1.5 * GB);
    expect(b.url).toMatch(new RegExp(`^/dl/[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{22}/${encodeURIComponent('الرسالة')}\\.mkv$`));
    const g = verifyGrant(SECRET, grantOf(b.url), { now: nowS(), ip: PHONE, kinds: ['d'] });
    expect(g).toMatchObject({ ok: true, grant: { kind: 'd', ip: PHONE, id: 1, extra: 0, expires: nowS() + b.expiresInS } });
    // 1.5 GB at the general 1 MB/s: 1536 s; × 1.5 + half an hour
    expect(b.expiresInS).toBe(1536 * 1.5 + 1800);
    // the file was looked for on the NAS, by its own path, which no phone is told
    expect(checked).toEqual([nas('الافلام\\The Message 1976.mkv')]);
    expect(r.body).not.toMatch(/Message|sa7-02|10\.0\.0\.9/);
    // a download is not a viewing
    expect(db.prepare('SELECT COUNT(*) AS n FROM view_events').get()).toEqual({ n: 0 });
  });

  it('an episode is named after its series; without a name of its own, by its number', async () => {
    expect((await link(E1)).name).toBe('باب الحارة - الحلقة 1.mp4');
    const b = await link(E2);
    expect(b.name).toBe('باب الحارة - الحلقة 2.rmvb');
    expect(decodeURIComponent(b.url.split('/').pop() as string)).toBe('باب-الحارة---الحلقة-2.rmvb');
    expect(verifyGrant(SECRET, grantOf(b.url), { now: nowS(), ip: PHONE, kinds: ['d'] })).toMatchObject({ ok: true, grant: { id: 12 } });
  });

  it('the first version unless another is asked for by its sourceId; characters no file name takes are dropped', async () => {
    const first = await link(OTHER);
    expect(first.name).toBe('عمر المختار أسد الصحراء.mkv');
    expect(first.sizeBytes).toBe(3 * GB);
    expect((await link(OTHER, { sourceId: null })).sizeBytes).toBe(3 * GB);
    const second = await link(OTHER, { sourceId: SRC2 });
    expect(second).toMatchObject({ name: 'عمر المختار أسد الصحراء.avi', sizeBytes: 700 * MB });
    expect(verifyGrant(SECRET, grantOf(second.url), { now: nowS(), ip: PHONE, kinds: ['d'] })).toMatchObject({ ok: true, grant: { id: 22 } });
    // a version of another title is not this title's
    expect((await ask(FILM, { sourceId: SRC2 })).statusCode).toBe(404);
  });

  it('how long the link lasts follows the speed computed when it is issued (contract 4.2)', async () => {
    expect((await link(E1)).expiresInS).toBe(3600); // 300 MB at 1 MB/s: 5 minutes; at least an hour
    setting('dl.rate_mbps', 0);
    expect((await link(FILM)).expiresInS).toBe(6 * 3600); // no cap
    setting('dl.rate_mbps', 0.1);
    expect((await link(FILM)).expiresInS).toBe(Math.round(Math.ceil((1.5 * GB) / 104_857) * 1.5 + 1800));
    db.prepare('UPDATE media_files SET size = ? WHERE id = 21').run(20 * GB);
    expect((await link(OTHER)).expiresInS).toBe(24 * 3600); // 20 GB at 0.1 MB/s: more than two days
    setting('dl.rate_mode', 'ratio'); // 50% of two hours: an hour's download
    expect((await link(FILM)).expiresInS).toBe(Math.round(3601 * 1.5 + 1800));
    db.prepare('UPDATE media_files SET size = NULL WHERE id = 1').run();
    const unknown = await link(FILM);
    expect(unknown).toMatchObject({ sizeBytes: null, expiresInS: 6 * 3600 });
  });

  it('404, the same answer, for whatever cannot be downloaded: unknown, a series, hidden, not allowed, no file on the NAS', async () => {
    const notFound = (await ask(hex(999))).body;
    expect((await ask(hex(999))).statusCode).toBe(404);
    db.prepare('UPDATE sections SET download = ? WHERE id = 5').run('off');
    db.prepare('INSERT INTO title_overrides (title_jf_id, hidden) VALUES (?, 1)').run(OTHER);
    db.prepare("INSERT INTO episode_overrides (episode_jf_id, download) VALUES (?, 'off')").run(E2);
    for (const id of [SERIES, hex(1, 'c'), NO_PATH, AUDIO, OTHER, E2, 'x', '12']) {
      const r = await ask(id);
      expect(r.statusCode, id).toBe(404);
      expect(r.body.replace(/"reqId":"[^"]*"/, '')).toBe(notFound.replace(/"reqId":"[^"]*"/, ''));
    }
    expect(code(await ask(FILM))).toBeUndefined();
    expect((await ask(E1)).statusCode).toBe(200);
    // nothing was looked for on the NAS for what was refused
    expect(checked).toHaveLength(2);
    // a title without any file
    db.prepare('DELETE FROM media_files WHERE id = 1').run();
    expect((await ask(FILM)).statusCode).toBe(404);
  });

  it('the file gone from the NAS: 409; the NAS not answering: 503 (as before a viewing)', async () => {
    nasState = 'missing';
    const gone = await ask(FILM);
    expect([gone.statusCode, code(gone)]).toEqual([409, 'FILE_MISSING']);
    nasState = 'down';
    const down = await ask(FILM);
    expect([down.statusCode, code(down)]).toEqual([503, 'NAS_DOWN']);
  });

  it('maintenance: 503 with the owner\'s message; a body that is not what the contract says: 422', async () => {
    for (const body of [{ sourceId: 'abc' }, { sourceId: 5 }, { sourceId: null, extra: 1 }, { caps: {} }]) {
      const r = await ask(FILM, body);
      expect([r.statusCode, code(r)], JSON.stringify(body)).toEqual([422, 'VALIDATION']);
    }
    setting('maintenance.enabled', true);
    clock += 6000; // the settings cache
    const r = await ask(FILM);
    expect([r.statusCode, code(r)]).toEqual([503, 'MAINTENANCE']);
  });

  it('30 a minute per address, then 429 with the seconds to wait; another address is not counted with it', async () => {
    for (let i = 0; i < 30; i++) expect((await ask(FILM)).statusCode).toBe(200);
    const r = await ask(FILM);
    expect([r.statusCode, code(r)]).toEqual([429, 'RATE_LIMITED']);
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
    expect((await ask(FILM, {}, '10.9.67.4')).statusCode).toBe(200);
    clock += 61_000;
    expect((await ask(FILM)).statusCode).toBe(200);
  });
});

describe('GET /dl/{grant}/{name} (contract 5.2 to 5.4)', () => {
  it('hands the NAS file to nginx through /_dln/, with the speed, no burst, its type and the name to save it under', async () => {
    const b = await link(FILM);
    const r = await fetchDl(b.url, { headers: { range: 'bytes=1000-' } });
    expect(r.statusCode).toBe(200);
    expect(r.body).toBe('');
    expect(r.headers).toMatchObject({
      'x-accel-redirect': `/_dln/sa7-02/${encodeURIComponent('الافلام')}/The%20Message%201976.mkv`,
      'x-accel-limit-rate': String(MB),
      'x-sa7-burst': '0',
      'content-type': 'video/x-matroska',
      'cache-control': 'private',
      'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent('الرسالة')}.mkv`,
    });
    const head = await fetchDl(b.url, { method: 'HEAD' });
    expect(head.statusCode).toBe(200);
    expect(head.headers['x-accel-redirect']).toBe(r.headers['x-accel-redirect']);
    // the name after the grant is not read: any name, the same file
    expect((await fetchDl(`/dl/${grantOf(b.url)}/anything.bin`)).headers['x-accel-redirect']).toBe(r.headers['x-accel-redirect']);
    const ep = await fetchDl((await link(E1)).url);
    expect(ep.headers['content-type']).toBe('video/mp4');
    expect(ep.headers['content-disposition']).toBe(`attachment; filename*=UTF-8''${encodeURIComponent('باب الحارة - الحلقة 1')}.mp4`);
  });

  it('T113: a download let through counts as "downloading now" on the statistics; a refused one does not (decision ن1)', async () => {
    const now = async () => ((await admin('GET', '/api/admin/stats')).json() as { now: { playing: number; downloading: number } }).now;
    expect(await now()).toMatchObject({ playing: 0, downloading: 0 });
    const b = await link(FILM);
    expect((await fetchDl(b.url, { ip: '10.9.99.9' })).statusCode).toBe(403);
    expect(await now()).toMatchObject({ downloading: 0 });
    expect((await fetchDl(b.url, { headers: { 'x-sa7-request': 'c'.repeat(32) } })).statusCode).toBe(200);
    expect(await now()).toMatchObject({ playing: 0, downloading: 1 });
  });

  it('a long Arabic title, and one with an emoji where the name is cut: the link, the type and a name that keeps the extension', async () => {
    const LONG = 'حصريا _ تحميل ومشاهدة اون لاين فيلم الأكشن والمغامرات والخيال العلمي الجزء الثالث مترجم للعربية بجودة عالية نسخة أصلية كاملة بدون حذف من موقع الأفلام العربية الأول';
    expect([...LONG].length).toBeGreaterThan(130);
    const t = db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, quality, compat, runtime_s) VALUES (?, ?, 1, 'movie', ?, 'z', ${NOW}, 'x', 1, '720p', 'web', 6000)`);
    const f = db.prepare(`INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, version_index, file_name, nas_path, container, quality, compat, size, duration_s, seen_run) VALUES (?, ?, ?, ?, 0, ?, ?, 'mp4', '720p', 'web', ?, 6000, 1)`);
    const emoji = `${'ا'.repeat(79)}🎬${'ب'.repeat(39)}🎬 تتمة`; // a pair across the 80th place (the URL) and the 120th (the name)
    for (const [n, name] of [[60, LONG], [61, emoji]] as const) {
      t.run(n, hex(n), name);
      f.run(n, hex(n, 'f'), hex(n), n, `${name}.mp4`, nas(`الافلام\\${name}.mp4`), 700 * MB);
    }
    for (const [n, name] of [[60, LONG], [61, emoji]] as const) {
      const b = await link(hex(n));
      expect(b.name.endsWith('.mp4'), b.name).toBe(true);
      expect(name.startsWith(b.name.slice(0, -4))).toBe(true);
      expect(Buffer.byteLength(b.name)).toBeLessThanOrEqual(200);
      expect(b.url.endsWith('.mp4')).toBe(true);
      expect(() => decodeURIComponent(b.url)).not.toThrow();
      const r = await fetchDl(b.url);
      expect(r.statusCode, r.body).toBe(200);
      expect(r.headers['content-type']).toBe('video/mp4');
      const cd = String(r.headers['content-disposition']);
      expect(cd.startsWith("attachment; filename*=UTF-8''")).toBe(true);
      expect(decodeURIComponent(cd.slice("attachment; filename*=UTF-8''".length))).toBe(b.name);
      expect(cd.endsWith('.mp4')).toBe(true);
      // the file itself is asked from nginx under its own, whole name
      expect(decodeURIComponent(String(r.headers['x-accel-redirect']))).toBe(`/_dln/sa7-02/الافلام/${name}.mp4`);
    }
  });

  it('a viewing link does not download and a download link does not play (check 1)', async () => {
    const f = issueGrant(SECRET, { kind: 'f', ip: PHONE, expires: nowS() + 3600, id: 1, extra: 0 });
    const h = issueGrant(SECRET, { kind: 'h', ip: PHONE, expires: nowS() + 3600, id: 1, extra: 1 });
    for (const g of [f, h, dGrant({ extra: 1 }), issueGrant('x'.repeat(64), { kind: 'd', ip: PHONE, expires: nowS() + 3600, id: 1, extra: 0 }), 'garbage', 'a'.repeat(45)]) {
      const r = await fetchDl(`/dl/${g}/f.mkv`);
      expect([r.statusCode, r.body], g).toEqual([403, 'forbidden']);
      expect(r.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(r.headers['x-accel-redirect']).toBeUndefined();
    }
    for (const path of ['f.mkv', 'sub/1.vtt', 'index.m3u8', 'hls/0.ts']) expect((await app.inject({ method: 'GET', url: `/s/${dGrant()}/${path}`, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': PHONE } })).statusCode, path).toBe(403);
    expect((await fetchDl(`/dl/${dGrant()}/f.mkv`)).statusCode).toBe(200);
    expect(blockedRows()).toEqual([{ reason: 'bad_grant', hits: 10 }]);
  });

  it('expired: 410; from another address: 403; maintenance: 503; a file that is not there: 404; each counted with its reason', async () => {
    expect((await fetchDl(`/dl/${dGrant({ expires: nowS() })}/f.mkv`)).statusCode).toBe(410);
    expect((await fetchDl(`/dl/${dGrant()}/f.mkv`, { ip: '10.9.67.4' })).statusCode).toBe(403);
    const none = await fetchDl(`/dl/${dGrant({ id: 999 })}/f.mkv`);
    expect([none.statusCode, none.body]).toEqual([404, 'not found']);
    setting('maintenance.enabled', true);
    clock += 6000;
    expect((await fetchDl(`/dl/${dGrant()}/f.mkv`)).statusCode).toBe(503);
    expect(blockedRows().map((r) => r.reason)).toEqual(['expired', 'ip_mismatch', 'maintenance', 'not_found']);
  });

  it('the permission is asked again at every request: turned off, the link issued before is refused at its next request (ش5)', async () => {
    const film = (await link(FILM)).url;
    const episode = (await link(E1)).url;
    expect((await fetchDl(film, { headers: { range: 'bytes=0-99' } })).statusCode).toBe(200);
    // the title itself
    expect((await admin('PUT', `/api/admin/titles/${FILM}/override`, { download: 'off' })).statusCode).toBe(200);
    const off = await fetchDl(film, { headers: { range: 'bytes=100-' } }); // a resumed download
    expect([off.statusCode, off.body]).toEqual([404, 'not found']);
    expect(off.headers['x-accel-redirect']).toBeUndefined();
    await admin('PUT', `/api/admin/titles/${FILM}/override`, { download: 'inherit' });
    expect((await fetchDl(film)).statusCode).toBe(200); // on again: the same link works while it lasts
    // its section, its tab
    await admin('PUT', '/api/admin/sections/1', { download: 'off' });
    expect((await fetchDl(film)).statusCode).toBe(404);
    await admin('PUT', '/api/admin/sections/1', { download: 'inherit' });
    await admin('PUT', '/api/admin/tabs/1', { download: false });
    expect((await fetchDl(film)).statusCode).toBe(404);
    await admin('PUT', '/api/admin/tabs/1', { download: true });
    // hidden from the subscribers: not downloadable either
    await admin('PUT', `/api/admin/titles/${FILM}/override`, { hidden: true });
    expect((await fetchDl(film)).statusCode).toBe(404);
    // one episode
    expect((await fetchDl(episode)).statusCode).toBe(200);
    await admin('PUT', `/api/admin/episodes/${E1}/download`, { download: 'off' });
    expect((await fetchDl(episode)).statusCode).toBe(404);
    // the file no longer on the NAS according to the catalogue
    const audio = (await link(AUDIO)).url;
    db.prepare('UPDATE media_files SET nas_path = NULL WHERE id = 40').run();
    expect((await fetchDl(audio)).statusCode).toBe(404);
    expect(blockedRows()).toEqual([{ reason: 'not_found', hits: 6 }]);
  });

  it('download programs are refused on /s/ and allowed here, one path made for saving a file (ر2)', async () => {
    const url = (await link(FILM)).url;
    for (const ua of ['Internet Download Manager', 'IDM/6.41', '1DM', 'ADM/14.0', 'Wget/1.21.4', 'curl/8.5.0']) {
      expect((await fetchDl(url, { headers: { 'user-agent': ua } })).statusCode, ua).toBe(200);
      const f = issueGrant(SECRET, { kind: 'f', ip: PHONE, expires: nowS() + 3600, id: 1, extra: 0 });
      const watch = await app.inject({ method: 'GET', url: `/s/${f}/f.mkv`, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': PHONE, 'user-agent': ua } });
      expect(watch.statusCode, ua).toBe(403);
    }
    // the six refusals are the six on /s/: none on /dl/
    expect(blockedRows()).toEqual([{ reason: 'blocked_agent', hits: 6 }]);
    expect(db.prepare('SELECT sample_path FROM blocked_log').all()).toEqual([{ sample_path: '/s/…/f.mkv' }]);
  });
});

describe('the speed of each request follows the policy that applies now (contract 5.4)', () => {
  it('the general setting, read at every request: a change applies to a link already issued, without issuing another', async () => {
    const url = (await link(FILM)).url;
    expect(await rateOf(url)).toBe(MB);
    setting('dl.rate_mbps', 2.5);
    expect(await rateOf(url)).toBe(2.5 * MB);
    setting('dl.rate_mbps', 0);
    expect(await rateOf(url)).toBe(0);
    setting('dl.rate_mode', 'ratio'); // 1.5 GB in half of two hours
    expect(await rateOf(url)).toBe(447_392);
    setting('dl.rate_percent', 25);
    expect(await rateOf(url)).toBe(894_784);
    setting('dl.conn_per_client', 2);
    expect(await rateOf(url)).toBe(447_392);
    setting('dl.conn_per_client', 1);
    setting('dl.rate_percent', 5); // 4.26 MB/s: over the ceiling of the ratio mode
    expect(await rateOf(url)).toBe(4 * MB);
    setting('dl.ratio_max_mbps', 0);
    expect(await rateOf(url)).toBe(Math.floor((1.5 * GB) / 360));
    // the speed of watching is another matter: nothing here moved it
    const f = issueGrant(SECRET, { kind: 'f', ip: PHONE, expires: nowS() + 3600, id: 1, extra: 0 });
    const watch = await app.inject({ method: 'GET', url: `/s/${f}/f.mkv`, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': PHONE } });
    expect(watch.headers['x-accel-limit-rate']).toBe(String(2048 * 1024));
  });

  it('each level set from the owner\'s pages overrides the ones above it, for what is under it alone', async () => {
    const film = (await link(FILM)).url;
    const other = (await link(OTHER)).url; // 3 GB, two hours, the same section
    const e1 = (await link(E1)).url; // 300 MB, 45 minutes, another tab
    const e2 = (await link(E2)).url;
    const audio = (await link(AUDIO)).url; // no length
    const all = async () => [await rateOf(film), await rateOf(other), await rateOf(e1), await rateOf(e2), await rateOf(audio)];
    expect(await all()).toEqual([MB, MB, MB, MB, MB]);

    // the tab "أفلام" at 50%: its films take an hour, whatever their size
    expect((await admin('PUT', '/api/admin/tabs/1', { downloadRate: { mode: 'ratio', value: 50 } })).statusCode).toBe(200);
    expect(await all()).toEqual([447_392, 894_784, MB, MB, MB]);
    // the section at a fixed 2 MB/s
    await admin('PUT', '/api/admin/sections/1', { downloadRate: { mode: 'fixed', value: 2 } });
    expect(await all()).toEqual([2 * MB, 2 * MB, MB, MB, MB]);
    // one film at 25%
    await admin('PUT', `/api/admin/titles/${FILM}/override`, { downloadRate: { mode: 'ratio', value: 25 } });
    expect(await all()).toEqual([894_784, 2 * MB, MB, MB, MB]);
    // the series at 100% (45 minutes for 300 MB), and one episode of it without a cap
    await admin('PUT', `/api/admin/titles/${SERIES}/override`, { downloadRate: { mode: 'ratio', value: 100 } });
    expect(await all()).toEqual([894_784, 2 * MB, 116_508, 116_508, MB]);
    await admin('PUT', `/api/admin/episodes/${E2}/download`, { downloadRate: { mode: 'fixed', value: 0 } });
    expect(await all()).toEqual([894_784, 2 * MB, 116_508, 0, MB]);
    // an audio section at 50%, and its file without a length: the general fixed speed
    await admin('PUT', '/api/admin/sections/5', { downloadRate: { mode: 'ratio', value: 50 } });
    setting('dl.rate_mbps', 0.5);
    expect(await all()).toEqual([894_784, 2 * MB, 116_508, 0, 0.5 * MB]);
    // back to following, level by level
    await admin('PUT', `/api/admin/titles/${FILM}/override`, { downloadRate: { mode: 'inherit', value: null } });
    await admin('PUT', `/api/admin/episodes/${E2}/download`, { downloadRate: { mode: 'inherit', value: null } });
    expect(await all()).toEqual([2 * MB, 2 * MB, 116_508, 116_508, 0.5 * MB]);
    await admin('PUT', '/api/admin/sections/1', { downloadRate: { mode: 'inherit', value: null } });
    expect((await all()).slice(0, 2)).toEqual([447_392, 894_784]);
    await admin('PUT', '/api/admin/tabs/1', { downloadRate: { mode: 'inherit', value: null } });
    expect((await all()).slice(0, 2)).toEqual([0.5 * MB, 0.5 * MB]);
  });

  it('downloadAnswer: nothing for a file that may not be downloaded now, whatever its policy', () => {
    expect(downloadAnswer(db, 1, nowS(), NAS)).toMatchObject({ rate: MB, name: 'الرسالة.mkv', title: 'الرسالة', ext: 'mkv', size: 1.5 * GB });
    expect(downloadAnswer(db, 3, nowS(), NAS)).toBeNull();
    expect(downloadAnswer(db, 999, nowS(), NAS)).toBeNull();
    expect(downloadAnswer(db, 1, nowS(), '10.0.0.77')).toBeNull(); // another NAS than the catalogue's
  });
});

// ------------------------------------------------------------------------------------------------
describe('the owner: the speed policy of tabs and sections (contract 6.2)', () => {
  interface Level {
    id: number;
    downloadRate: { mode: string; value: number | null };
    downloadRateEffective: { mode: string; value: number; from: string };
  }
  const both = async () => (await admin('GET', '/api/admin/sections')).json() as { tabs: Level[]; sections: Level[] };
  const sec = async (id: number) => (await both()).sections.find((s) => s.id === id) as Level;
  const tab = async (id: number) => (await both()).tabs.find((t) => t.id === id) as Level;

  it('every level follows the one above at first: what applies is the general setting, and says so', async () => {
    const b = await both();
    for (const x of [...b.tabs, ...b.sections]) {
      expect(x.downloadRate).toEqual({ mode: 'inherit', value: null });
      expect(x.downloadRateEffective).toEqual({ mode: 'fixed', value: 1, from: 'global' });
    }
    setting('dl.rate_mode', 'ratio');
    setting('dl.rate_percent', 30);
    expect((await tab(1)).downloadRateEffective).toEqual({ mode: 'ratio', value: 30, from: 'global' });
    expect((await sec(1)).downloadRateEffective).toEqual({ mode: 'ratio', value: 30, from: 'global' });
  });

  it('a tab\'s policy applies to its sections that follow it; a section\'s own to itself; and back', async () => {
    let r = await admin('PUT', '/api/admin/tabs/1', { downloadRate: { mode: 'ratio', value: 50 } });
    expect(r.json()).toMatchObject({ id: 1, download: true, downloadRate: { mode: 'ratio', value: 50 }, downloadRateEffective: { mode: 'ratio', value: 50, from: 'tab' } });
    expect((await sec(1)).downloadRateEffective).toEqual({ mode: 'ratio', value: 50, from: 'tab' });
    expect((await sec(2)).downloadRateEffective).toEqual({ mode: 'fixed', value: 1, from: 'global' }); // another tab
    r = await admin('PUT', '/api/admin/sections/1', { downloadRate: { mode: 'fixed', value: 0 } });
    expect(r.json()).toMatchObject({ id: 1, downloadRate: { mode: 'fixed', value: 0 }, downloadRateEffective: { mode: 'fixed', value: 0, from: 'section' } });
    expect((await tab(1)).downloadRateEffective).toEqual({ mode: 'ratio', value: 50, from: 'tab' });
    r = await admin('PUT', '/api/admin/sections/1', { downloadRate: { mode: 'inherit' } });
    expect(r.json()).toMatchObject({ downloadRate: { mode: 'inherit', value: null }, downloadRateEffective: { mode: 'ratio', value: 50, from: 'tab' } });
    // with the permission in the same save, and each alone leaves the other as it was
    r = await admin('PUT', '/api/admin/sections/1', { download: 'off', downloadRate: { mode: 'fixed', value: 2.5 } });
    expect(r.json()).toMatchObject({ download: 'off', downloadRate: { mode: 'fixed', value: 2.5 } });
    expect((await admin('PUT', '/api/admin/sections/1', { download: 'on' })).json()).toMatchObject({ download: 'on', downloadRate: { mode: 'fixed', value: 2.5 } });
    expect((await admin('PUT', '/api/admin/tabs/1', { download: false })).json()).toMatchObject({ download: false, downloadRate: { mode: 'ratio', value: 50 } });
    expect(db.prepare('SELECT download_rate_mode, download_rate_value FROM tabs WHERE id = 1').get()).toEqual({ download_rate_mode: 'ratio', download_rate_value: 50 });
    expect(db.prepare('SELECT download_rate_mode, download_rate_value FROM sections WHERE id = 1').get()).toEqual({ download_rate_mode: 'fixed', download_rate_value: 2.5 });
  });

  it('refuses a policy that is not whole or out of its range, and saves nothing', async () => {
    for (const downloadRate of [{ mode: 'fixed' }, { mode: 'fixed', value: 101 }, { mode: 'fixed', value: 0.05 }, { mode: 'ratio', value: 4 }, { mode: 'ratio', value: 50.5 }, { mode: 'inherit', value: 1 }, { mode: 'smart', value: 1 }, 'fixed', null, 5]) {
      for (const path of ['/api/admin/tabs/1', '/api/admin/sections/1']) {
        const r = await admin('PUT', path, { downloadRate });
        expect(code(r), `${path} ${JSON.stringify(downloadRate)}`).toBe('VALIDATION');
        expect(Object.keys((r.json() as { error: { details: object } }).error.details)).toEqual(['downloadRate']);
      }
    }
    expect(code(await admin('POST', '/api/admin/tabs', { name: 'مسرحيات', downloadRate: { mode: 'fixed', value: 1 } }))).toBe('VALIDATION');
    expect(db.prepare("SELECT COUNT(*) AS n FROM tabs WHERE download_rate_mode <> 'inherit'").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM sections WHERE download_rate_mode <> 'inherit'").get()).toEqual({ n: 0 });
  });
});

describe('the owner: the speed policy of a title and of an episode (contract 6.6)', () => {
  interface Rate {
    own: { mode: string; value: number | null };
    effective: { mode: string; value: number; from: string };
    bytesPerSecond: number | null;
    seconds: number | null;
  }
  interface T {
    downloadRate: Rate;
    download: { own: string };
    episodes: { id: string; download: { own: string }; downloadRate: Rate }[];
  }
  const title = async (jf: string) => (await admin('GET', `/api/admin/titles/${jf}`)).json() as T;
  const put = (jf: string, body: unknown) => admin('PUT', `/api/admin/titles/${jf}/override`, body);
  const putEp = (jf: string, body: unknown) => admin('PUT', `/api/admin/episodes/${jf}/download`, body);

  it('a film: what applies and from where, and the real numbers for its first file', async () => {
    expect((await title(FILM)).downloadRate).toEqual({ own: { mode: 'inherit', value: null }, effective: { mode: 'fixed', value: 1, from: 'global' }, bytesPerSecond: MB, seconds: 1536 });
    await admin('PUT', '/api/admin/sections/1', { downloadRate: { mode: 'ratio', value: 50 } });
    expect((await title(FILM)).downloadRate).toEqual({ own: { mode: 'inherit', value: null }, effective: { mode: 'ratio', value: 50, from: 'section' }, bytesPerSecond: 447_392, seconds: 3601 });
    expect((await title(OTHER)).downloadRate).toMatchObject({ bytesPerSecond: 894_784, seconds: 3601 }); // its first version, 3 GB: the same hour
    const r = await put(FILM, { downloadRate: { mode: 'fixed', value: 2 } });
    expect(r.statusCode).toBe(200);
    expect((r.json() as T).downloadRate).toEqual({ own: { mode: 'fixed', value: 2 }, effective: { mode: 'fixed', value: 2, from: 'title' }, bytesPerSecond: 2 * MB, seconds: 768 });
    // no cap: no number to show
    expect(((await put(FILM, { downloadRate: { mode: 'fixed', value: 0 } })).json() as T).downloadRate).toMatchObject({ effective: { mode: 'fixed', value: 0, from: 'title' }, bytesPerSecond: null, seconds: null });
    // a file whose size is not known: the speed, no time
    db.prepare('UPDATE media_files SET size = NULL WHERE id = 1').run();
    expect(((await put(FILM, { downloadRate: { mode: 'fixed', value: 2 } })).json() as T).downloadRate).toMatchObject({ bytesPerSecond: 2 * MB, seconds: null });
    // a title without a file: nothing to measure
    db.prepare('DELETE FROM media_files WHERE id = 1').run();
    expect((await title(FILM)).downloadRate).toMatchObject({ effective: { mode: 'fixed', value: 2, from: 'title' }, bytesPerSecond: null, seconds: null });
  });

  it('lives in the title\'s row beside the permission and the other corrections; the row goes when nothing is left', async () => {
    const row = () => db.prepare('SELECT lang_badge, download, download_rate_mode, download_rate_value FROM title_overrides WHERE title_jf_id = ?').get(FILM);
    await put(FILM, { downloadRate: { mode: 'ratio', value: 25 } });
    expect(row()).toEqual({ lang_badge: null, download: 'inherit', download_rate_mode: 'ratio', download_rate_value: 25 });
    await put(FILM, { download: 'on', langBadge: 'dubbed' }); // other fields leave the policy as it was
    expect(row()).toEqual({ lang_badge: 'dubbed', download: 'on', download_rate_mode: 'ratio', download_rate_value: 25 });
    await put(FILM, { download: 'inherit', langBadge: null }); // the policy alone keeps the row
    expect(row()).toEqual({ lang_badge: null, download: 'inherit', download_rate_mode: 'ratio', download_rate_value: 25 });
    await put(FILM, { downloadRate: { mode: 'inherit', value: null }, download: 'off' }); // the permission alone keeps it
    expect(row()).toEqual({ lang_badge: null, download: 'off', download_rate_mode: 'inherit', download_rate_value: null });
    await put(FILM, { download: 'inherit' });
    expect(row()).toBeUndefined();
    await put(FILM, { downloadRate: { mode: 'fixed', value: 3 } });
    await put(FILM, { downloadRate: { mode: 'inherit' } });
    expect(row()).toBeUndefined();
    for (const downloadRate of [{ mode: 'fixed', value: 200 }, { mode: 'ratio' }, 'ratio', null]) {
      const r = await put(FILM, { downloadRate, download: 'on' });
      expect(code(r), JSON.stringify(downloadRate)).toBe('VALIDATION');
      expect(Object.keys((r.json() as { error: { details: object } }).error.details)).toEqual(['downloadRate']);
    }
    expect(row()).toBeUndefined();
  });

  it('a series: its policy is the policy of its episodes, each with its own numbers; one episode may differ', async () => {
    let t = await title(SERIES);
    expect(t.downloadRate).toEqual({ own: { mode: 'inherit', value: null }, effective: { mode: 'fixed', value: 1, from: 'global' }, bytesPerSecond: null, seconds: null });
    expect(t.episodes.map((e) => e.downloadRate)).toEqual([
      { own: { mode: 'inherit', value: null }, effective: { mode: 'fixed', value: 1, from: 'global' }, bytesPerSecond: MB, seconds: 300 },
      { own: { mode: 'inherit', value: null }, effective: { mode: 'fixed', value: 1, from: 'global' }, bytesPerSecond: MB, seconds: 300 },
    ]);
    t = (await put(SERIES, { downloadRate: { mode: 'ratio', value: 100 } })).json() as T;
    expect(t.downloadRate).toMatchObject({ effective: { mode: 'ratio', value: 100, from: 'title' }, bytesPerSecond: null });
    expect(t.episodes.map((e) => [e.downloadRate.effective.from, e.downloadRate.bytesPerSecond, e.downloadRate.seconds])).toEqual([['title', 116_508, 2701], ['title', 116_508, 2701]]);

    const r = await putEp(E2, { downloadRate: { mode: 'fixed', value: 2 } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: E2, download: { own: 'inherit', effective: true }, downloadRate: { own: { mode: 'fixed', value: 2 }, effective: { mode: 'fixed', value: 2, from: 'episode' }, bytesPerSecond: 2 * MB, seconds: 150 } });
    t = await title(SERIES);
    expect(t.episodes.map((e) => e.downloadRate.effective.from)).toEqual(['title', 'episode']);
    // an episode without a file: nothing to measure
    db.prepare('DELETE FROM media_files WHERE id = 11').run();
    expect((await title(SERIES)).episodes[0]?.downloadRate).toMatchObject({ bytesPerSecond: null, seconds: null });
  });

  it('an episode: the permission, the speed, or both in one save; its row only while it differs in one of them', async () => {
    const rows = () => db.prepare('SELECT episode_jf_id, download, download_rate_mode, download_rate_value FROM episode_overrides').all();
    expect((await putEp(E1, { download: 'off', downloadRate: { mode: 'ratio', value: 30 } })).json()).toMatchObject({ download: { own: 'off' }, downloadRate: { own: { mode: 'ratio', value: 30 } } });
    expect(rows()).toEqual([{ episode_jf_id: E1, download: 'off', download_rate_mode: 'ratio', download_rate_value: 30 }]);
    await putEp(E1, { download: 'inherit' }); // the speed keeps the row, and stays as it was
    expect(rows()).toEqual([{ episode_jf_id: E1, download: 'inherit', download_rate_mode: 'ratio', download_rate_value: 30 }]);
    await putEp(E1, { download: 'on' });
    await putEp(E1, { downloadRate: { mode: 'inherit', value: null } }); // the permission keeps it, and stays as it was
    expect(rows()).toEqual([{ episode_jf_id: E1, download: 'on', download_rate_mode: 'inherit', download_rate_value: null }]);
    await putEp(E1, { download: 'inherit' });
    expect(rows()).toEqual([]);
    await putEp(E1, { downloadRate: { mode: 'fixed', value: 0 } }); // a row for the speed alone
    expect(rows()).toEqual([{ episode_jf_id: E1, download: 'inherit', download_rate_mode: 'fixed', download_rate_value: 0 }]);
    await putEp(E1, { download: 'inherit', downloadRate: { mode: 'inherit' } });
    expect(rows()).toEqual([]);
    // following in both already: nothing to write, the same answer
    expect((await putEp(E1, { downloadRate: { mode: 'inherit' } })).statusCode).toBe(200);
    expect(rows()).toEqual([]);
    for (const body of [{}, { downloadRate: { mode: 'fixed', value: -1 } }, { download: 'on', downloadRate: 'fast' }, { downloadRate: null }, { download: 'on', extra: 1 }]) expect(code(await putEp(E1, body)), JSON.stringify(body)).toBe('VALIDATION');
    expect(rows()).toEqual([]);
  });
});
