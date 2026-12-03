// T096 — Reports (FR-1201 to FR-1203) and correcting one title (contract 6.6).
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { deviceOf, GROUP_REPORTS } from '../../src/community/reports.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { searchText } from '../../src/db/normalize.js';
import { clientHasher } from '../../src/lib/clientHash.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';
import { DEFAULT_BLOCKED_AGENTS, type StreamPolicy } from '../../src/stream/authorize.js';

const NOON = Date.UTC(2026, 11, 3, 9, 0, 0) / 1000;
const PW = 'a-long-password-2026';
const FILM = 'f'.repeat(32);
const SERIES = 'c'.repeat(32);
const EP = '1'.repeat(32);
const SRC1 = 'a1'.repeat(16);
const SRC2 = 'a2'.repeat(16);
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 13; SM-A515F) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36';
let db: Db;
let app: ReturnType<typeof buildApp>;
let cookie: string;
let clock = NOON * 1000;
let policy: StreamPolicy;

beforeEach(async () => {
  clock = NOON * 1000;
  db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status, lang_badge) VALUES (1, '${'a'.repeat(32)}', 'أفلام', 'movies', 'active', NULL), (2, '${'b'.repeat(32)}', 'مسلسلات', 'series', 'active', 'dubbed');
    INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, lang_derived, lang_source, compat) VALUES
      (1, '${FILM}', 1, 'movie', 'الرسالة', 'x', 1, '${searchText('الرسالة')}', 1, 'subbed', 'tracks', 'web'),
      (2, '${SERIES}', 2, 'series', 'باب الحارة', 'x', 1, '${searchText('باب الحارة')}', 1, NULL, NULL, 'vlc');
    INSERT INTO seasons (id, jf_id, title_id, number, name, episode_count, seen_run) VALUES (1, '${'5'.repeat(32)}', 2, 1, 'الموسم 1', 1, 1);
    INSERT INTO episodes (id, jf_id, title_id, season_id, season_no, number, name, runtime_s, added_at, sort_key, seen_run) VALUES (1, '${EP}', 2, 1, 1, 3, 'الحلقة 3', 2500, 0, 10, 1);
    INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, episode_id, version_index, file_name, container, video_codec, bit_depth, width, height, audio_tracks, subtitle_tracks, compat, seen_run) VALUES
      (1, '${SRC1}', '${FILM}', 1, NULL, 0, 'Risala.1976.mkv', 'mkv', 'h264', 8, 1920, 1080, '[{"index":1,"codec":"ac3","lang":"ara"}]', '[{"index":2,"codec":"subrip","lang":"eng","external":false}]', 'remux', 1),
      (2, '${SRC2}', '${FILM}', 1, NULL, 1, 'Risala.1976.720p.mp4', 'mp4', 'h264', 8, 1280, 720, '[]', '[]', 'web', 1),
      (3, '${'e3'.repeat(16)}', '${EP}', 2, 1, 0, 'Bab.E03.rmvb', 'rmvb', 'rv40', NULL, NULL, NULL, '[{"index":1,"codec":"cook","lang":null}]', '[]', 'vlc', 1);
  `);
  setPassword(db, 'fares', PW, clock);
  policy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
  app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, sessionSecret: 's'.repeat(64), admin: { now: () => clock }, stream: { now: () => clock, policy: () => policy } });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
});
async function login() {
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
}
afterEach(async () => {
  await app.close();
  db.close();
});

const send = (body: unknown, ip = '10.9.1.3', ua = IPHONE) =>
  app.inject({ method: 'POST', url: '/api/reports', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip, 'user-agent': ua }, payload: body as object });
const sent = async (body: Record<string, unknown>, ip?: string, ua?: string) => {
  const r = await send({ kind: 'not_playing', ...body }, ip, ua);
  expect(r.statusCode, r.body).toBe(201);
  return (r.json() as { id: number }).id;
};
const admin = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, body?: unknown) =>
  app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) }, ...(body !== undefined ? { payload: body as object } : {}) });
const groups = async (status = 'open') => (await admin('GET', `/api/admin/reports?status=${status}`)).json();
const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;
const phoneSees = async (id: string) => (await app.inject({ method: 'GET', url: `/api/titles/${id}`, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.1.3' } })).statusCode;

describe('a phone reports', () => {
  it('from the player: the file played, its container and codecs, the device, the route and the minute (FR-1202)', async () => {
    const id = await sent({ itemId: FILM, kind: 'no_audio', note: '  الصوت   مقطوع ', route: 'b', sourceId: SRC1, positionS: 1234.7 });
    const row = db.prepare('SELECT title_jf_id, episode_jf_id, jf_source_id, kind, note, device, route, tech, client_hash, status FROM reports WHERE id = ?').get(id) as Record<string, unknown>;
    expect({ ...row, tech: JSON.parse(row.tech as string) }).toEqual({
      title_jf_id: FILM, episode_jf_id: null, jf_source_id: SRC1, kind: 'no_audio', note: 'الصوت مقطوع', device: 'ios', route: 'b', status: 'open',
      client_hash: clientHasher('s'.repeat(64))('10.9.1.3'),
      tech: { sourceId: SRC1, fileName: 'Risala.1976.mkv', container: 'mkv', video: 'h264', bitDepth: 8, size: '1920x1080', audio: ['ac3 ara'], subtitles: ['subrip eng'], compat: 'remux', positionS: 1234, ua: IPHONE },
    });
  });

  it('an episode: its series as the title; no file given: the first version; a file of another item is not taken', async () => {
    const id = await sent({ itemId: EP, sourceId: SRC1 }, '10.9.1.3', ANDROID);
    expect(db.prepare('SELECT title_jf_id, episode_jf_id, jf_source_id, device FROM reports WHERE id = ?').get(id)).toEqual({ title_jf_id: SERIES, episode_jf_id: EP, jf_source_id: 'e3'.repeat(16), device: 'android' });
    const id2 = await sent({ itemId: FILM.toUpperCase() });
    expect(db.prepare('SELECT jf_source_id FROM reports WHERE id = ?').get(id2)).toEqual({ jf_source_id: SRC1 });
    // a series as a whole, from its page: no file
    const id3 = await sent({ itemId: SERIES, kind: 'wrong_file' });
    expect(db.prepare('SELECT title_jf_id, episode_jf_id, jf_source_id, tech FROM reports WHERE id = ?').get(id3)).toMatchObject({ title_jf_id: SERIES, episode_jf_id: null, jf_source_id: null });
  });

  it('ten a day per phone; the eleventh looks the same and writes nothing', async () => {
    for (let i = 0; i < 10; i++) expect(await sent({ itemId: FILM })).toBeGreaterThan(0);
    expect(await sent({ itemId: FILM })).toBe(0);
    expect(await sent({ itemId: FILM }, '10.9.2.3')).toBeGreaterThan(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM reports').get()).toEqual({ n: 11 });
    const r = await admin('PUT', '/api/admin/settings', { changes: { 'community.reports_per_day': 12 } });
    expect(r.statusCode, r.body).toBe(200);
    expect(await sent({ itemId: FILM })).toBeGreaterThan(0);
  });

  it('what is refused; an unknown item: 404; maintenance: 503', async () => {
    for (const body of [{ itemId: FILM, kind: 'slow' }, { itemId: FILM, kind: 'other', note: 'x'.repeat(501) }, { itemId: FILM, kind: 'other', route: 'd' }, { itemId: FILM, kind: 'other', positionS: -1 }, { itemId: FILM, kind: 'other', extra: 1 }, {}]) {
      expect(code(await send(body)), JSON.stringify(body)).toBe('VALIDATION');
    }
    expect((await send({ itemId: 'd'.repeat(32), kind: 'other' })).statusCode).toBe(404);
    expect((await send({ itemId: 'nope', kind: 'other' })).statusCode).toBe(404);
    policy.maintenance = true;
    expect((await send({ itemId: FILM, kind: 'other' })).statusCode).toBe(503);
    expect(db.prepare('SELECT COUNT(*) AS n FROM reports').get()).toEqual({ n: 0 });
  });
});

describe('the owner', () => {
  it('by title, the most reported first, with kinds, phones and episodes; the header counts titles (FR-1203)', async () => {
    await sent({ itemId: FILM, kind: 'no_audio' });
    clock += 1000;
    await sent({ itemId: EP, kind: 'not_playing', note: 'لا يشتغل', route: 'c' }, '10.9.1.3', ANDROID);
    await sent({ itemId: EP, kind: 'not_playing' }, '10.9.2.3');
    await sent({ itemId: EP, kind: 'stutter' }, '10.9.2.3');
    const g = await groups();
    expect(g.counts).toEqual({ open: 2, resolved: 0 });
    expect(g.items.map((x: { name: string; count: number; devices: number }) => [x.name, x.count, x.devices])).toEqual([['باب الحارة', 3, 2], ['الرسالة', 1, 1]]);
    expect(g.items[0]).toMatchObject({ titleId: SERIES, kind: 'series', section: 'مسلسلات', kinds: { not_playing: 2, stutter: 1 }, hidden: false, hiddenUntil: null });
    expect(g.items[0].reports.at(-1)).toMatchObject({ kind: 'not_playing', note: 'لا يشتغل', device: 'android', route: 'c', episode: { id: EP, name: 'الحلقة 3', season: 1, number: 3 }, tech: { container: 'rmvb', video: 'rv40' } });
    expect((await admin('GET', '/api/admin/me')).json().alerts).toMatchObject({ reports: 2 });
    // one more report on the film, newer: the series stays first (3 against 2)
    clock += 1000;
    await sent({ itemId: FILM }, '10.9.3.3');
    expect((await groups()).items.map((x: { titleId: string }) => x.titleId)).toEqual([SERIES, FILM]);
  });

  it('"تم الحل" closes all of a title\'s open reports; later ones open it again', async () => {
    await sent({ itemId: FILM });
    await sent({ itemId: FILM }, '10.9.2.3');
    await sent({ itemId: EP });
    expect((await admin('POST', '/api/admin/reports/resolve', { titleId: FILM })).json()).toEqual({ resolved: 2 });
    expect((await groups()).items.map((x: { titleId: string }) => x.titleId)).toEqual([SERIES]);
    expect((await groups('resolved')).items).toMatchObject([{ titleId: FILM, count: 2, reports: [{ resolvedAt: NOON }, { resolvedAt: NOON }] }]);
    await sent({ itemId: FILM });
    expect((await groups()).counts).toEqual({ open: 2, resolved: 1 });
    clock += 60_000;
    expect((await admin('POST', '/api/admin/reports/resolve', { titleId: FILM })).json()).toEqual({ resolved: 1 });
    expect(db.prepare("SELECT resolved_at FROM reports WHERE title_jf_id = ? ORDER BY id").all(FILM)).toEqual([{ resolved_at: NOON }, { resolved_at: NOON }, { resolved_at: NOON + 60 }]);
    expect(code(await admin('POST', '/api/admin/reports/resolve', { titleId: 'x' }))).toBe('VALIDATION');
    expect(code(await admin('GET', '/api/admin/reports?status=all'))).toBe('VALIDATION');
  });

  it(`at most ${GROUP_REPORTS} reports under a title, the newest first`, async () => {
    await admin('PUT', '/api/admin/settings', { changes: { 'community.reports_per_day': 50 } });
    for (let i = 0; i < GROUP_REPORTS + 3; i++) {
      clock += 1000;
      await sent({ itemId: FILM, note: `n${i}` });
    }
    const g = (await groups()).items[0];
    expect(g.count).toBe(GROUP_REPORTS + 3);
    expect(g.reports).toHaveLength(GROUP_REPORTS);
    expect(g.reports[0].note).toBe(`n${GROUP_REPORTS + 2}`);
  });

  it('from a phone the owner\'s routes are refused', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/admin/reports', remoteAddress: '10.9.1.3' })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: `/api/admin/titles/${FILM}`, remoteAddress: '10.9.1.3' })).statusCode).toBe(403);
  });
});

describe('correcting one title (contract 6.6)', () => {
  it('what the owner sees: the badges now, what the file says, the files with their names, the open reports', async () => {
    await sent({ itemId: FILM });
    const t = (await admin('GET', `/api/admin/titles/${FILM}`)).json();
    expect(t).toMatchObject({ id: FILM, name: 'الرسالة', kind: 'movie', section: { id: 1, name: 'أفلام', status: 'active', langBadge: null }, visible: true, override: null, derived: { lang: 'subbed', langSource: 'tracks', compat: 'web' }, openReports: 1 });
    expect(t.badges.lang).toBe('subbed');
    expect(t.files.map((f: { sourceId: string; fileName: string }) => [f.sourceId, f.fileName])).toEqual([[SRC1, 'Risala.1976.mkv'], [SRC2, 'Risala.1976.720p.mp4']]);
    expect((await admin('GET', `/api/admin/titles/${SERIES}`)).json()).toMatchObject({ files: [], badges: { lang: 'dubbed' } });
    expect((await admin('GET', `/api/admin/titles/${'d'.repeat(32)}`)).statusCode).toBe(404);
  });

  it('the language badge: corrected, "none" removes it, null gives it back to the section and the file (FR-1002)', async () => {
    let t = (await admin('PUT', `/api/admin/titles/${FILM}/override`, { langBadge: 'dubbed' })).json();
    expect(t).toMatchObject({ badges: { lang: 'dubbed' }, override: { langBadge: 'dubbed', hidden: false, hiddenUntil: null } });
    const card = async () => (await app.inject({ method: 'GET', url: `/api/titles?ids=${FILM}`, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.1.3' } })).json().items[0].badges.lang;
    expect(await card()).toBe('dubbed');
    t = (await admin('PUT', `/api/admin/titles/${FILM}/override`, { langBadge: 'none' })).json();
    expect(t.badges.lang).toBeNull();
    expect(await card()).toBeNull();
    t = (await admin('PUT', `/api/admin/titles/${FILM}/override`, { langBadge: null })).json();
    expect(t).toMatchObject({ override: null, badges: { lang: 'subbed' } });
    expect(db.prepare('SELECT COUNT(*) AS n FROM title_overrides').get()).toEqual({ n: 0 });
  });

  it('hidden for a while: the phones do not see it, nor play it; it comes back by itself', async () => {
    const until = new Date((NOON + 86_400) * 1000).toISOString();
    const t = (await admin('PUT', `/api/admin/titles/${FILM}/override`, { hiddenUntil: until, hiddenReason: ' بلاغات صوت ' })).json();
    expect(t).toMatchObject({ visible: false, override: { hidden: false, hiddenUntil: until, hiddenReason: 'بلاغات صوت' } });
    expect(await phoneSees(FILM)).toBe(404);
    await sent({ itemId: FILM });
    expect((await groups()).items[0]).toMatchObject({ hidden: false, hiddenUntil: until });
    clock = (NOON + 86_400) * 1000;
    expect(await phoneSees(FILM)).toBe(200);
    await login(); // a day later the owner's session has ended too
    expect((await admin('GET', `/api/admin/titles/${FILM}`)).json()).toMatchObject({ visible: true, override: { hiddenUntil: null } });
  });

  it('shown again now, hidden for good, the correction removed', async () => {
    await admin('PUT', `/api/admin/titles/${FILM}/override`, { hiddenUntil: new Date((NOON + 3600) * 1000).toISOString(), langBadge: 'dubbed', hiddenReason: 'بلاغات' });
    let t = (await admin('PUT', `/api/admin/titles/${FILM}/override`, { hiddenUntil: null })).json();
    expect(t).toMatchObject({ visible: true, override: { langBadge: 'dubbed', hiddenUntil: null, hiddenReason: null } });
    t = (await admin('PUT', `/api/admin/titles/${FILM}/override`, { hidden: true })).json();
    expect(t.visible).toBe(false);
    expect(await phoneSees(FILM)).toBe(404);
    expect((await admin('DELETE', `/api/admin/titles/${FILM}/override`)).statusCode).toBe(204);
    expect(await phoneSees(FILM)).toBe(200);
    expect((await admin('GET', `/api/admin/titles/${FILM}`)).json().override).toBeNull();
  });

  it('what is refused', async () => {
    for (const body of [
      { hiddenUntil: '2026-12-04' },
      { hiddenUntil: '2026-12-04T09:00:00' },
      { hiddenUntil: 'tomorrow' },
      { hiddenUntil: new Date((NOON - 60) * 1000).toISOString() },
      { hiddenUntil: new Date((NOON + 91 * 86_400) * 1000).toISOString() },
      { hiddenReason: 'x'.repeat(201), hidden: true },
      { langBadge: 'arabic' },
      { hidden: 'yes' },
      { color: 1 },
    ]) expect(code(await admin('PUT', `/api/admin/titles/${FILM}/override`, body)), JSON.stringify(body)).toBe('VALIDATION');
    expect(db.prepare('SELECT COUNT(*) AS n FROM title_overrides').get()).toEqual({ n: 0 });
  });

  it('every correction moves the catalogue\'s ETag, even two in the same second', async () => {
    await admin('PUT', `/api/admin/titles/${FILM}/override`, { langBadge: 'subbed' });
    const u1 = (db.prepare('SELECT updated_at FROM title_overrides').get() as { updated_at: number }).updated_at;
    await admin('PUT', `/api/admin/titles/${FILM}/override`, { langBadge: 'none' });
    expect(db.prepare('SELECT updated_at FROM title_overrides').get()).toEqual({ updated_at: u1 + 1 });
    await admin('DELETE', `/api/admin/titles/${FILM}/override`);
    const tag = async () => (await app.inject({ method: 'GET', url: `/api/titles/${FILM}`, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.1.3' } })).headers.etag;
    const before = await tag();
    await admin('PUT', `/api/admin/titles/${FILM}/override`, { langBadge: 'dubbed' });
    clock += 2500;
    const one = await tag();
    await admin('PUT', `/api/admin/titles/${FILM}/override`, { langBadge: 'subbed' });
    clock += 2500;
    expect(new Set([before, one, await tag()]).size).toBe(3);
  });

  it('finding a title, hidden ones too', async () => {
    await admin('PUT', `/api/admin/titles/${FILM}/override`, { hidden: true });
    const f = async (q: string) => (await admin('GET', `/api/admin/titles?q=${encodeURIComponent(q)}`)).json().items;
    expect(await f('الرساله')).toEqual([{ id: FILM, name: 'الرسالة', kind: 'movie', year: null, section: 'أفلام', visible: false }]);
    expect((await f('باب')).map((x: { id: string }) => x.id)).toEqual([SERIES]);
    expect((await f(FILM)).map((x: { id: string }) => x.id)).toEqual([FILM]);
    expect(await f('%')).toEqual([]);
    expect(await f('')).toEqual([]);
  });
});

it.each([
  [IPHONE, 'ios'], [ANDROID, 'android'], ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120', 'desktop'], ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Safari/605', 'desktop'],
  ['VLC/3.0.20 LibVLC/3.0.20', 'other'], [undefined, 'other'],
])('device of %s', (ua, device) => expect(deviceOf(ua)).toBe(device));

describe('the state of a phone\'s reports (T120, GET /api/reports/status)', () => {
  const states = async (ids: string, ip = '10.9.1.3') => app.inject({ method: 'GET', url: `/api/reports/status?ids=${ids}`, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip } });
  const items = async (ids: string) => ((await states(ids)).json() as { items: { id: number; status: string; title: { id: string; name: string } | null }[] }).items;

  it('open, then resolved with the title\'s card (the title, not the episode); nothing about who sent it', async () => {
    const film = await sent({ itemId: FILM });
    const ep = await sent({ itemId: EP, kind: 'stutter' }, '10.9.1.4', ANDROID);
    expect(await items(`${film},${ep}`)).toEqual([{ id: film, status: 'open', title: null }, { id: ep, status: 'open', title: null }]);
    await admin('POST', '/api/admin/reports/resolve', { titleId: SERIES });
    const after = await items(`${film},${ep}`);
    expect(after[0]).toEqual({ id: film, status: 'open', title: null });
    expect(after[1]).toMatchObject({ id: ep, status: 'resolved', title: { id: SERIES, name: 'باب الحارة' } });
    expect(Object.keys(after[1] as object).sort()).toEqual(['id', 'status', 'title']);
  });

  it('a resolved report on a title hidden from subscribers: no card until it shows again', async () => {
    const id = await sent({ itemId: FILM });
    await admin('POST', '/api/admin/reports/resolve', { titleId: FILM });
    await admin('PUT', `/api/admin/titles/${FILM}/override`, { hidden: true });
    expect(await items(String(id))).toEqual([{ id, status: 'resolved', title: null }]);
    await admin('PUT', `/api/admin/titles/${FILM}/override`, { hidden: false });
    expect((await items(String(id)))[0]?.title).toMatchObject({ id: FILM, name: 'الرسالة' });
  });

  it('a new report after "resolved" is a new number: the old one stays resolved', async () => {
    const first = await sent({ itemId: FILM });
    await admin('POST', '/api/admin/reports/resolve', { titleId: FILM });
    const again = await sent({ itemId: FILM, kind: 'no_audio' });
    expect((await items(`${first},${again}`)).map((x) => [x.id, x.status])).toEqual([[first, 'resolved'], [again, 'open']]);
  });

  it('numbers that do not exist are left out, the same one once; none: an empty list', async () => {
    const id = await sent({ itemId: FILM });
    expect((await items(`999,${id},${id}`)).map((x) => x.id)).toEqual([id]);
    expect(await items('')).toEqual([]);
  });

  it('more than 50, or not numbers: 400; in maintenance: 503', async () => {
    expect((await states(Array.from({ length: 51 }, (_, i) => i + 1).join(','))).statusCode).toBe(400);
    expect((await states('1,abc')).statusCode).toBe(400);
    expect((await states('1,-2')).statusCode).toBe(400);
    policy = { ...policy, maintenance: true };
    const r = await states('1');
    expect([r.statusCode, code(r)]).toEqual([503, 'MAINTENANCE']);
  });
});
