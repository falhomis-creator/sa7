// T041 — GET /s/{grant}/... (contract 5.1 to 5.4): the checks, their order, the refusal log, and
// the X-Accel-Redirect answer nginx completes. The real nginx side is in tests/integration/stream.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { issueGrant, type Grant } from '../../src/playback/grants.js';
import { BurstTracker, RATE_DEFAULTS } from '../../src/playback/rate.js';
import { DEFAULT_BLOCKED_AGENTS, PolicyCache, isBlockedAgent, parseRange, type StreamPolicy } from '../../src/stream/authorize.js';
import { BlockedLog, pathWithoutGrant } from '../../src/stream/blocked.js';

const SECRET = 's'.repeat(64);
const NOW_S = 1_796_083_200; // 2026-12-01T00:00:00Z = 03:00 in Yemen
const IP = '10.9.67.3';
const ITEM = 'a'.repeat(32);
const SRC = 'b'.repeat(32);
const B = RATE_DEFAULTS.burstKb * 1024;

function seed(db: Db): void {
  db.raw.exec(`
    INSERT INTO sections (jf_id, jf_name, kind, status) VALUES ('${'c'.repeat(32)}', 'الأفلام العربية', 'movies', 'active');
    INSERT INTO titles (jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run) VALUES ('${ITEM}', 1, 'movie', 'x', 'x', 0, 'x', 1);
  `);
  const add = db.prepare(`INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, file_name, nas_path, size, bitrate, subtitle_tracks, seen_run)
                          VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, 1)`);
  const subs = JSON.stringify([{ index: 2, text: true }, { index: 3, text: false }]);
  add.run(1, SRC, ITEM, 'عائلة زيزي.rmvb', '\\\\192.168.50.233\\sa7-02\\الافلام\\عائلة زيزي.rmvb', 734_003_200, 1_000_000, subs);
  add.run(2, 'd'.repeat(32), ITEM, 'x.mkv', null, 100, 5_000_000, '[]');
  add.run(3, 'e'.repeat(32), ITEM, 'y.mp4', '\\\\10.0.0.9\\other\\y.mp4', 100, null, '[]');
  add.run(4, 'f'.repeat(32), ITEM, 'song.wma', '\\\\192.168.50.233\\sa7-02\\صوتيات\\song.wma', 100, 128_000, '[]');
}

interface Setup {
  db: Db;
  app: ReturnType<typeof buildApp>;
  blocked: BlockedLog;
  policy: StreamPolicy;
  setNow: (s: number) => void;
}
const open: Setup[] = [];
afterEach(async () => {
  for (const s of open.splice(0)) await s.app.close();
});

function setup(): Setup {
  const db = openDatabase(':memory:');
  migrate(db);
  seed(db);
  let nowMs = NOW_S * 1000;
  const now = () => nowMs;
  const policy: StreamPolicy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
  const blocked = new BlockedLog(db, { now, autoFlush: false });
  const app = buildApp({
    db, build: 'test', jellyfinUp: async () => true, syncRunning: () => false, nasHost: '192.168.50.233', grantSecret: SECRET,
    stream: { now, policy: () => policy, tracker: new BurstTracker({ now }), blocked },
  });
  const s = { db, app, blocked, policy, setNow: (sec: number) => (nowMs = sec * 1000) };
  open.push(s);
  return s;
}

const grant = (more: Partial<Grant> = {}) => issueGrant(SECRET, { kind: 'f', ip: IP, expires: NOW_S + 3600, id: 1, extra: 0, ...more });
function ask(s: Setup, url: string, o: { ip?: string; ua?: string; range?: string; method?: 'GET' | 'HEAD'; from?: string } = {}) {
  return s.app.inject({
    method: o.method ?? 'GET',
    url,
    remoteAddress: o.from ?? '127.0.0.1', // nginx
    headers: {
      'x-real-ip': o.ip ?? IP,
      'user-agent': o.ua ?? 'Mozilla/5.0 (Linux; Android 14) Chrome/131.0 Mobile Safari/537.36',
      ...(o.range ? { range: o.range } : {}),
    },
  });
}
const logRows = (s: Setup) => {
  s.blocked.flush();
  return s.db.prepare('SELECT day, ip, reason, count, user_agent, sample_path FROM blocked_log ORDER BY id').all();
};

describe('a good grant: the answer nginx completes (contract 5.3)', () => {
  it('sends the NAS path, the speed, the burst and the type, with an empty body', async () => {
    const s = setup();
    const r = await ask(s, `/s/${grant()}/عائلة-زيزي.rmvb`);
    expect(r.statusCode).toBe(200);
    expect(r.body).toBe('');
    expect(r.headers['x-accel-redirect']).toBe(`/_nas/sa7-02/${encodeURIComponent('الافلام')}/${encodeURIComponent('عائلة زيزي.rmvb')}`);
    expect(r.headers['x-accel-limit-rate']).toBe(String(256 * 1024)); // 1 Mbps: the floor
    expect(r.headers['x-sa7-burst']).toBe(String(B));
    expect(r.headers['content-type']).toBe('application/vnd.rn-realmedia');
    expect(r.headers['cache-control']).toBe('private');
  });

  it('the next request carrying on gets no burst; a seek gets one (contract 5.4)', async () => {
    const s = setup();
    const g = grant();
    expect((await ask(s, `/s/${g}/x.rmvb`)).headers['x-sa7-burst']).toBe(String(B));
    expect((await ask(s, `/s/${g}/x.rmvb`, { range: `bytes=${B}-` })).headers['x-sa7-burst']).toBe('0');
    expect((await ask(s, `/s/${g}/x.rmvb`, { range: 'bytes=500000000-' })).headers['x-sa7-burst']).toBe(String(B));
    expect((await ask(s, `/s/${g}/x.rmvb`, { range: 'bytes=-1000000' })).headers['x-sa7-burst']).toBe(String(B)); // the end of the file
  });

  it('a HEAD request gets no burst and does not use the first one up', async () => {
    const s = setup();
    const g = grant();
    expect((await ask(s, `/s/${g}/x.rmvb`, { method: 'HEAD' })).headers['x-sa7-burst']).toBe('0');
    expect((await ask(s, `/s/${g}/x.rmvb`)).headers['x-sa7-burst']).toBe(String(B));
  });

  it('a file without a NAS path, or on another server, comes from Jellyfin', async () => {
    const s = setup();
    const a = await ask(s, `/s/${grant({ id: 2 })}/x.mkv`);
    expect(a.headers['x-accel-redirect']).toBe(`/_jf/Videos/${ITEM}/stream?static=true&mediaSourceId=${'d'.repeat(32)}`);
    expect(a.headers['x-accel-limit-rate']).toBe('937500'); // 5 Mbps × 1.5 ÷ 8
    expect(a.headers['content-type']).toBe('video/x-matroska');
    const b = await ask(s, `/s/${grant({ id: 3 })}/y.mp4`);
    expect(b.headers['x-accel-redirect']).toBe(`/_jf/Videos/${ITEM}/stream?static=true&mediaSourceId=${'e'.repeat(32)}`);
    expect(b.headers['x-accel-limit-rate']).toBe(String(2048 * 1024)); // unknown bitrate: the ceiling
  });

  it('extra = 1: audio converted to MP3 by Jellyfin (contract 4.1, FR-109)', async () => {
    const s = setup();
    const r = await ask(s, `/s/${grant({ id: 4, extra: 1 })}/song.mp3`);
    expect(r.statusCode).toBe(200);
    expect(r.headers['x-accel-redirect']).toBe(
      `/_jf/Audio/${ITEM}/stream.mp3?mediaSourceId=${'f'.repeat(32)}&audioCodec=mp3&audioBitRate=192000&static=false`,
    );
    expect(r.headers['content-type']).toBe('audio/mpeg');
    expect(r.headers['x-accel-limit-rate']).toBe(String(256 * 1024));
  });

  it('a long Arabic title in the URL is fine (Fastify refuses parameters over 100 characters)', async () => {
    const s = setup();
    const name = encodeURIComponent(`${'مسلسل الحلقة الطويلة جداً '.repeat(4)}.rmvb`);
    expect(name.length).toBeGreaterThan(300);
    expect((await ask(s, `/s/${grant()}/${name}`)).statusCode).toBe(200);
  });

  it('follows the settings of the moment', async () => {
    const s = setup();
    s.policy.rate = { ...RATE_DEFAULTS, minKbps: 64, burstKb: 0 };
    const r = await ask(s, `/s/${grant()}/x.rmvb`);
    expect(r.headers['x-accel-limit-rate']).toBe('187500');
    expect(r.headers['x-sa7-burst']).toBe('0');
  });
});

describe('refusals (contract 5.2): status, short text, blocked_log', () => {
  const refused = async (s: Setup, url: string, status: number, reason: string, o: Parameters<typeof ask>[2] = {}) => {
    const r = await ask(s, url, o);
    expect(r.statusCode, reason).toBe(status);
    expect(r.headers['content-type']).toBe('text/plain; charset=utf-8');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['x-accel-redirect']).toBeUndefined();
    expect(r.body.length).toBeLessThan(20);
    const rows = logRows(s) as { reason: string }[];
    expect(rows.at(-1)?.reason).toBe(reason);
  };

  it('1. bad_grant: forged, damaged, or of a kind this path does not take', async () => {
    const s = setup();
    const g = grant();
    await refused(s, `/s/${issueGrant('x'.repeat(64), { kind: 'f', ip: IP, expires: NOW_S + 60, id: 1, extra: 0 })}/x`, 403, 'bad_grant');
    await refused(s, `/s/${g.slice(0, -1)}A/x`, 403, 'bad_grant');
    await refused(s, '/s/notagrant/x', 403, 'bad_grant');
    await refused(s, `/s/${grant({ kind: 'h' })}/x`, 403, 'bad_grant');
    await refused(s, `/s/${grant({ kind: 'd' })}/x`, 403, 'bad_grant');
    await refused(s, `/s/${grant({ extra: 2 })}/x`, 403, 'bad_grant');
  });
  it('2. expired: 410', async () => {
    const s = setup();
    const g = grant({ expires: NOW_S + 10 });
    s.setNow(NOW_S + 10);
    await refused(s, `/s/${g}/x`, 410, 'expired');
  });
  it('3. ip_mismatch: another subscriber, or a phone writing X-Real-IP itself', async () => {
    const s = setup();
    await refused(s, `/s/${grant()}/x`, 403, 'ip_mismatch', { ip: '10.9.67.4' });
    // Not through nginx: X-Real-IP is not believed, the socket address counts.
    await refused(s, `/s/${grant()}/x`, 403, 'ip_mismatch', { from: '10.9.67.9', ip: IP });
  });
  it('4. blocked_agent: download programs, any case; ordinary players pass', async () => {
    const s = setup();
    await refused(s, `/s/${grant()}/x`, 403, 'blocked_agent', { ua: 'Wget/1.21.4' });
    await refused(s, `/s/${grant()}/x`, 403, 'blocked_agent', { ua: 'Mozilla/4.0 (compatible; Internet Download Manager)' });
    await refused(s, `/s/${grant()}/x`, 403, 'blocked_agent', { ua: '1DM/16.2 (Android)' });
    for (const ua of ['VLC/3.0.21 LibVLC/3.0.21', 'okhttp/4.12.0', 'Dalvik/2.1.0 (Linux; U; Android 14)', 'AppleCoreMedia/1.0.0.21E236 (iPhone)']) {
      expect((await ask(s, `/s/${grant()}/x`, { ua })).statusCode, ua).toBe(200);
    }
  });
  it('5. maintenance: 503', async () => {
    const s = setup();
    s.policy.maintenance = true;
    await refused(s, `/s/${grant()}/x`, 503, 'maintenance');
  });
  it('6. not_found: a file no longer in the catalogue', async () => {
    const s = setup();
    await refused(s, `/s/${grant({ id: 999 })}/x`, 404, 'not_found');
  });

  it('in that order: the first failing check is the one answered and logged', async () => {
    const s = setup();
    s.policy.maintenance = true;
    const late = grant({ expires: NOW_S + 5, id: 999 });
    s.setNow(NOW_S + 6);
    await refused(s, `/s/${late}/x`, 410, 'expired', { ip: '1.1.1.1', ua: 'wget' }); // 2 before 3, 4, 5, 6
    s.setNow(NOW_S);
    await refused(s, `/s/${grant({ id: 999 })}/x`, 403, 'ip_mismatch', { ip: '1.1.1.1', ua: 'wget' }); // 3 before 4
    await refused(s, `/s/${grant({ id: 999 })}/x`, 403, 'blocked_agent', { ua: 'wget' }); // 4 before 5
    await refused(s, `/s/${grant({ id: 999 })}/x`, 503, 'maintenance'); // 5 before 6
  });

  it('logs one row per day, address and reason, with a count, the requester address and no grant', async () => {
    const s = setup();
    const g = grant({ expires: NOW_S + 86_400 });
    for (let i = 0; i < 3; i++) await ask(s, `/s/${g}/فيلم.rmvb`, { ip: '10.9.67.40' });
    s.setNow(NOW_S + 22 * 3600); // 22:00 UTC = 01:00 the next day in Yemen
    await ask(s, `/s/${g}/فيلم.rmvb`, { ip: '10.9.67.40' });
    const rows = logRows(s) as { day: string; ip: string; reason: string; count: number; user_agent: string; sample_path: string }[];
    expect(rows.map((r) => [r.day, r.ip, r.reason, r.count])).toEqual([
      ['2026-12-01', '10.9.67.40', 'ip_mismatch', 3],
      ['2026-12-02', '10.9.67.40', 'ip_mismatch', 1],
    ]);
    expect(rows[0]?.sample_path).toBe('/s/…/%D9%81%D9%8A%D9%84%D9%85.rmvb');
    expect(JSON.stringify(rows)).not.toContain(g.slice(0, 12));
    expect(rows[0]?.user_agent).toContain('Android');
  });
});

describe('subtitles: /s/{grant}/sub/{index}.{vtt|srt}', () => {
  it('a text track through Jellyfin, in the format asked for', async () => {
    const s = setup();
    const v = await ask(s, `/s/${grant()}/sub/2.vtt`);
    expect(v.statusCode).toBe(200);
    expect(v.headers['x-accel-redirect']).toBe(`/_jf/Videos/${ITEM}/${SRC}/Subtitles/2/0/Stream.vtt`);
    expect(v.headers['content-type']).toBe('text/vtt; charset=utf-8');
    expect(v.headers['x-accel-limit-rate']).toBe('0');
    const srt = await ask(s, `/s/${grant()}/sub/2.srt`);
    expect(srt.headers['x-accel-redirect']).toBe(`/_jf/Videos/${ITEM}/${SRC}/Subtitles/2/0/Stream.srt`);
    expect(srt.headers['content-type']).toBe('application/x-subrip; charset=utf-8');
  });
  it('takes route-b grants too (h), never download grants', async () => {
    const s = setup();
    expect((await ask(s, `/s/${grant({ kind: 'h', extra: 7 })}/sub/2.vtt`)).statusCode).toBe(200);
    expect((await ask(s, `/s/${grant({ kind: 'd' })}/sub/2.vtt`)).statusCode).toBe(403);
  });
  it.each([
    ['an image track', '3.vtt'],
    ['a track the file does not have', '9.vtt'],
    ['another format', '2.ass'],
    ['not a number', 'x.vtt'],
  ])('404 for %s', async (_what, file) => {
    const s = setup();
    const r = await ask(s, `/s/${grant()}/sub/${file}`);
    expect(r.statusCode).toBe(404);
    expect((logRows(s) as { reason: string }[]).at(-1)?.reason).toBe('not_found');
  });
  it('the grant checks come first here too', async () => {
    const s = setup();
    expect((await ask(s, `/s/${grant()}/sub/2.vtt`, { ip: '10.9.67.4' })).statusCode).toBe(403);
    expect((await ask(s, `/s/${grant()}/sub/2.vtt`, { ua: 'aria2/1.37' })).statusCode).toBe(403);
  });
});

describe('the self-check path still belongs to the server', () => {
  it('/s/_probe/file is not taken by the grant routes', async () => {
    const s = setup();
    const r = await ask(s, '/s/_probe/file', { ip: '127.0.0.1' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ source: SRC });
  });
});

describe('speed of the check (contract 5.2: under 20 ms)', () => {
  it('answers 2,000 requests at well under a millisecond each', async () => {
    const s = setup();
    const g = grant();
    const start = performance.now();
    for (let i = 0; i < 2000; i++) await ask(s, `/s/${g}/x.rmvb`, { range: `bytes=${i * 1000}-` });
    expect((performance.now() - start) / 2000).toBeLessThan(2);
  });
});

describe('helpers', () => {
  it.each([
    [undefined, null, { start: 0, end: null }],
    ['bytes=0-', null, { start: 0, end: null }],
    ['bytes=100-199', null, { start: 100, end: 199 }],
    ['bytes=100-', null, { start: 100, end: null }],
    ['bytes=-500', 10_000, { start: 9_500, end: null }],
    ['bytes=-500', null, { start: 0, end: null }],
    ['bytes=-50000', 10_000, { start: 0, end: null }],
    ['bytes=5-1, 7-9', null, { start: 0, end: null }],
    ['bytes=10-20, 30-40', null, { start: 10, end: 20 }],
    ['BYTES = 7 - 9', null, { start: 7, end: 9 }],
    ['items=1-2', null, { start: 0, end: null }],
    ['bytes=-', null, { start: 0, end: null }],
    ['bytes=99999999999999999999-', null, { start: 0, end: null }],
  ])('parseRange(%s, %s)', (h, size, want) => {
    expect(parseRange(h, size)).toEqual(want);
  });

  it('isBlockedAgent matches a part of the User-Agent, any case; an empty one passes', () => {
    expect(isBlockedAgent('Mozilla/5.0 IDM/6.42', ['idm/'])).toBe(true);
    expect(isBlockedAgent('Mozilla/5.0 Chrome', ['idm/'])).toBe(false);
    expect(isBlockedAgent(undefined, ['idm/'])).toBe(false);
    expect(isBlockedAgent('', ['idm/'])).toBe(false);
  });

  it('pathWithoutGrant keeps the path, never the grant', () => {
    expect(pathWithoutGrant('/s/AbCdEf0123456789_-AbCd.0123456789abcdefABCDEF/a%20b.mkv?x=1')).toBe('/s/…/a%20b.mkv');
    expect(pathWithoutGrant('/dl/GRANT/setup.exe')).toBe('/dl/…/setup.exe');
    expect(pathWithoutGrant(`/s/g/${'x'.repeat(500)}`).length).toBe(200);
  });

  it('PolicyCache reads the settings table, and again only after a few seconds', () => {
    const db = openDatabase(':memory:');
    migrate(db);
    let t = 0;
    const cache = new PolicyCache(db, { now: () => t, ttlMs: 5000 });
    expect(cache.get()).toEqual({ rate: RATE_DEFAULTS, blockedAgents: DEFAULT_BLOCKED_AGENTS, maintenance: false, remuxMax: 10 });
    db.prepare("INSERT INTO settings (key, value) VALUES ('maintenance.enabled', 'true'), ('stream.blocked_agents', '[\"MyGrabber\"]')").run();
    expect(cache.get().maintenance).toBe(false);
    t = 5000;
    expect(cache.get()).toMatchObject({ maintenance: true, blockedAgents: ['mygrabber'] });
    db.prepare("UPDATE settings SET value = 'false' WHERE key = 'maintenance.enabled'").run();
    cache.invalidate();
    expect(cache.get().maintenance).toBe(false);
  });

  it('PolicyCache ignores settings of the wrong shape', () => {
    const db = openDatabase(':memory:');
    migrate(db);
    db.prepare("INSERT INTO settings (key, value) VALUES ('maintenance.enabled', '1'), ('stream.blocked_agents', '[\"x\"]')").run();
    expect(new PolicyCache(db).get()).toMatchObject({ maintenance: false, blockedAgents: DEFAULT_BLOCKED_AGENTS });
  });

  it('BlockedLog never throws, even when the database is gone', () => {
    const db = openDatabase(':memory:');
    migrate(db);
    const log = new BlockedLog(db, { autoFlush: false });
    log.add('1.2.3.4', 'bad_grant', 'x', '/s/x/y');
    db.close();
    expect(() => log.flush()).not.toThrow();
  });
});
