// T104 — Viewing events (FR-801, FR-803): written by POST /api/play once everything has passed,
// once per address and title every 30 minutes, the series for its episodes; and for live channels
// by POST /api/events/view (contract 3.12). The nightly clean-up is in housekeeping.test.ts.

import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { clientHasher } from '../../src/lib/clientHash.js';
import type { Caps } from '../../src/playback/decide.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';
import type { FileState, RemuxOpen, RemuxSessions } from '../../src/playback/routes.js';
import { DEFAULT_BLOCKED_AGENTS, type StreamPolicy } from '../../src/stream/authorize.js';
import { deleteOldViews, recordLiveView, recordView, VIEW_GAP_S, VIEWS_KEEP_DAYS } from '../../src/stats/views.js';

const GRANT = 'p'.repeat(64);
const SESSION = 's'.repeat(64);
const NOW_S = 1_796_083_200;
const IP = '10.9.67.3';
const OTHER_IP = '10.9.70.3';
const HOST = '192.168.76.66';
const id = (c: string) => c.repeat(32);
const NAS = (p: string) => `\\\\192.168.50.233\\sa7-02\\${p}`;
const hashed = clientHasher(SESSION);

const ANDROID: Caps = { containers: ['mp4', 'm4v', 'mov', 'webm'], video: ['h264', 'vp9'], audio: ['aac', 'mp3', 'opus'], hls: 'mse', device: 'android' };
const IPHONE: Caps = { ...ANDROID, hls: 'native', device: 'ios' };
const UA = {
  android: 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
  ios: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
};

function seed(db: Db): void {
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES
      (1, '${id('1')}', 'الأفلام العربية', 'movies', 'active'),
      (2, '${id('2')}', 'المسلسلات', 'series', 'active');
  `);
  const title = db.prepare(
    `INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, runtime_s, added_at, search_text, seen_run) VALUES (?, ?, ?, ?, ?, 'x', ?, 0, 'x', 1)`,
  );
  title.run(1, id('a'), 1, 'movie', 'فيلم', 6000);
  title.run(2, id('b'), 1, 'movie', 'فيلم قديم', 5400);
  title.run(3, id('c'), 1, 'movie', 'فيلم mkv', 7200);
  title.run(4, id('d'), 2, 'series', 'المسلسل', null);
  title.run(5, id('f'), 1, 'movie', 'مخفي', 100);
  title.run(6, id('8'), 1, 'movie', 'بلا ملفات', 100);
  db.raw.exec(`
    INSERT INTO episodes (id, jf_id, title_id, season_no, number, name, runtime_s, added_at, sort_key, seen_run) VALUES
      (1, '${id('5')}', 4, 1, 1, 'الحلقة 1', 2580, 0, 10, 1),
      (2, '${id('6')}', 4, 1, 2, 'الحلقة 2', 2610, 0, 20, 1);
    INSERT INTO title_overrides (title_jf_id, hidden) VALUES ('${id('f')}', 1);
  `);
  const file = db.prepare(
    `INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, episode_id, version_index, file_name, nas_path, size, bitrate, duration_s,
       container, video_codec, bit_depth, audio_tracks, subtitle_tracks, seen_run)
     VALUES (?, ?, ?, ?, ?, 0, ?, ?, 1000, 1000000, ?, ?, ?, 8, ?, '[]', 1)`,
  );
  const aac = JSON.stringify([{ index: 1, codec: 'aac', channels: 2, lang: 'ara', title: null, default: true }]);
  file.run(1, id('a'), id('a'), 1, null, 'a.mp4', NAS('a.mp4'), 6000, 'mp4', 'h264', aac);
  file.run(2, id('b'), id('b'), 2, null, 'old.rmvb', NAS('old.rmvb'), 5400, 'rmvb', 'rv40', JSON.stringify([{ index: 1, codec: 'cook', channels: 2, lang: 'ara', title: null, default: true }]));
  file.run(3, id('c'), id('c'), 3, null, 'c.mkv', null, 7200, 'mkv', 'h264', aac);
  file.run(4, id('5'), id('5'), 4, 1, 'S01E01.mp4', null, 2580, 'mp4', 'h264', aac);
  file.run(5, id('6'), id('6'), 4, 2, 'S01E02.mp4', null, 2610, 'mp4', 'h264', aac);
  file.run(6, id('f'), id('f'), 5, null, 'h.mp4', null, 100, 'mp4', 'h264', aac);
  db.raw.exec(`
    INSERT INTO channels (id, name, source_type, source, visible) VALUES
      (1, 'beIN 1', 'local', 'live1.m3u8', 1),
      (2, 'مخفية', 'local', 'live2.m3u8', 0);
  `);
}

class FakeRemux implements RemuxSessions {
  fail = false;
  active(): number {
    return 0;
  }
  async open(_o: RemuxOpen): Promise<number> {
    if (this.fail) throw new Error('jellyfin is down');
    return 7;
  }
  async stop(): Promise<void> {}
}

interface Setup {
  db: Db;
  app: ReturnType<typeof buildApp>;
  policy: StreamPolicy;
  remux: FakeRemux;
  setFile: (s: FileState) => void;
  setNow: (s: number) => void;
}
const opened: Setup[] = [];
afterEach(async () => {
  for (const s of opened.splice(0)) await s.app.close();
});

function setup(): Setup {
  const db = openDatabase(':memory:');
  migrate(db);
  seed(db);
  let nowMs = NOW_S * 1000;
  let fileState: FileState = 'ok';
  const remux = new FakeRemux();
  const policy: StreamPolicy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
  const app = buildApp({
    db, build: 'test', jellyfinUp: async () => true, syncRunning: () => false, nasHost: '192.168.50.233', grantSecret: GRANT, sessionSecret: SESSION,
    stream: { now: () => nowMs, policy: () => policy },
    play: { remux, fileCheck: async () => fileState },
  });
  const s: Setup = { db, app, policy, remux, setFile: (x) => (fileState = x), setNow: (x) => (nowMs = x * 1000) };
  opened.push(s);
  return s;
}

function play(s: Setup, itemId: string, body: Record<string, unknown> = {}, ip = IP) {
  return s.app.inject({
    method: 'POST',
    url: `/api/play/${itemId}`,
    remoteAddress: '127.0.0.1',
    headers: { host: HOST, 'x-real-ip': ip, 'content-type': 'application/json' },
    payload: { caps: ANDROID, ...body },
  });
}
function liveEvent(s: Setup, payload: unknown, o: { ip?: string; ua?: string; type?: string } = {}) {
  return s.app.inject({
    method: 'POST',
    url: '/api/events/view',
    remoteAddress: '127.0.0.1',
    headers: { host: HOST, 'x-real-ip': o.ip ?? IP, 'content-type': o.type ?? 'application/json', 'user-agent': o.ua ?? UA.android },
    payload: typeof payload === 'string' ? payload : JSON.stringify(payload),
  });
}
const views = (db: Db) => db.prepare('SELECT title_jf_id, episode_jf_id, section_id, client_hash, device, route, started_at FROM view_events ORDER BY id').all();
const lives = (db: Db) => db.prepare('SELECT channel_id, client_hash, device, started_at FROM live_views ORDER BY id').all();

describe('POST /api/play writes a viewing (FR-801)', () => {
  it('the film, its section, the address disguised, the device declared and the route', async () => {
    const s = setup();
    expect((await play(s, id('a'))).statusCode).toBe(200);
    expect(views(s.db)).toEqual([
      { title_jf_id: id('a'), episode_jf_id: null, section_id: 1, client_hash: hashed(IP), device: 'android', route: 'a', started_at: NOW_S },
    ]);
    // FR-803: no address in the table, only its 16-character disguise
    expect(hashed(IP)).toMatch(/^[0-9a-f]{16}$/);
    expect(JSON.stringify(views(s.db))).not.toContain('10.9.');
  });

  it('an episode counts for its series: one work, whatever the episode (question 2 of the handoff)', async () => {
    const s = setup();
    await play(s, id('5'), { caps: IPHONE });
    await play(s, id('6'), { caps: IPHONE }); // the next episode a few minutes later: the same viewing
    expect(views(s.db)).toEqual([
      { title_jf_id: id('d'), episode_jf_id: id('5'), section_id: 2, client_hash: hashed(IP), device: 'ios', route: 'a', started_at: NOW_S },
    ]);
  });

  it('once in 30 minutes per address and title: a seek, another track or a new grant is no new viewing', async () => {
    const s = setup();
    await play(s, id('a'));
    s.setNow(NOW_S + 60);
    await play(s, id('a'), { startS: 1200 });
    s.setNow(NOW_S + VIEW_GAP_S - 1);
    await play(s, id('a'), { startS: 2400 });
    expect(views(s.db)).toHaveLength(1);
    // 30 minutes after the one written (not after the last play): a new viewing
    s.setNow(NOW_S + VIEW_GAP_S);
    await play(s, id('a'), { startS: 3000 });
    expect(views(s.db).map((v) => (v as { started_at: number }).started_at)).toEqual([NOW_S, NOW_S + VIEW_GAP_S]);
  });

  it('another address, or another title from the same address, is another viewing', async () => {
    const s = setup();
    await play(s, id('a'));
    await play(s, id('a'), {}, OTHER_IP);
    await play(s, id('5'));
    expect(views(s.db).map((v) => [(v as { title_jf_id: string }).title_jf_id, (v as { client_hash: string }).client_hash])).toEqual([
      [id('a'), hashed(IP)],
      [id('a'), hashed(OTHER_IP)],
      [id('d'), hashed(IP)],
    ]);
  });

  it('VLC is a viewing too (route c), and route b with its session', async () => {
    const s = setup();
    expect((await play(s, id('a'), { prefer: 'external' })).json().route).toBe('c');
    expect((await play(s, id('b'))).json().route).toBe('c');
    expect((await play(s, id('c'))).json().route).toBe('b');
    expect(views(s.db).map((v) => [(v as { title_jf_id: string }).title_jf_id, (v as { route: string }).route])).toEqual([
      [id('a'), 'c'],
      [id('b'), 'c'],
      [id('c'), 'b'],
    ]);
  });

  it('an error is no viewing: not found, hidden, a series, no file, missing on the NAS, NAS down, Jellyfin down, maintenance, bad body', async () => {
    const s = setup();
    expect((await play(s, id('9'))).statusCode).toBe(404);
    expect((await play(s, id('f'))).statusCode).toBe(404);
    expect((await play(s, id('d'))).statusCode).toBe(404);
    expect((await play(s, id('8'))).statusCode).toBe(409);
    expect((await play(s, id('a'), { sourceId: id('9') })).statusCode).toBe(404);
    expect((await play(s, id('a'), { caps: { ...ANDROID, device: 'tv' } })).statusCode).toBe(422);
    s.setFile('missing');
    expect((await play(s, id('a'))).statusCode).toBe(409);
    s.setFile('down');
    expect((await play(s, id('a'))).statusCode).toBe(503);
    s.setFile('ok');
    s.remux.fail = true;
    expect((await play(s, id('c'))).statusCode).toBeGreaterThanOrEqual(500);
    s.policy.maintenance = true;
    expect((await play(s, id('a'))).statusCode).toBe(503);
    expect(views(s.db)).toEqual([]);
  });

  it('the 31st request of the minute is refused before anything is written', async () => {
    const s = setup();
    for (let i = 0; i < 30; i++) expect((await play(s, id('a'))).statusCode).toBe(200);
    expect((await play(s, id('5'))).statusCode).toBe(429);
    expect(views(s.db)).toHaveLength(1);
  });

  it('a viewing that cannot be written never stops the film', async () => {
    const s = setup();
    s.db.raw.exec('DROP TABLE view_events');
    const r = await play(s, id('a'));
    expect(r.statusCode).toBe(200);
    expect(r.json().route).toBe('a');
  });
});

describe('POST /api/events/view (contract 3.12)', () => {
  it('a live channel: 204, the device from the browser, once in 30 minutes per address and channel', async () => {
    const s = setup();
    const r = await liveEvent(s, { kind: 'live', channelId: 1 });
    expect(r.statusCode).toBe(204);
    expect(r.body).toBe('');
    s.setNow(NOW_S + VIEW_GAP_S - 1);
    expect((await liveEvent(s, { kind: 'live', channelId: 1 })).statusCode).toBe(204);
    await liveEvent(s, { kind: 'live', channelId: 1 }, { ip: OTHER_IP, ua: UA.ios });
    s.setNow(NOW_S + VIEW_GAP_S);
    await liveEvent(s, { kind: 'live', channelId: 1 });
    expect(lives(s.db)).toEqual([
      { channel_id: 1, client_hash: hashed(IP), device: 'android', started_at: NOW_S },
      { channel_id: 1, client_hash: hashed(OTHER_IP), device: 'ios', started_at: NOW_S + VIEW_GAP_S - 1 },
      { channel_id: 1, client_hash: hashed(IP), device: 'android', started_at: NOW_S + VIEW_GAP_S },
    ]);
    // a channel is not a title: nothing in view_events
    expect(views(s.db)).toEqual([]);
  });

  it('a hidden or unknown channel: the same 204, nothing written', async () => {
    const s = setup();
    expect((await liveEvent(s, { kind: 'live', channelId: 2 })).statusCode).toBe(204);
    expect((await liveEvent(s, { kind: 'live', channelId: 99 })).statusCode).toBe(204);
    expect(lives(s.db)).toEqual([]);
  });

  it('what sendBeacon sends (a JSON string as text/plain) is read the same', async () => {
    const s = setup();
    expect((await liveEvent(s, '{"kind":"live","channelId":1}', { type: 'text/plain;charset=UTF-8' })).statusCode).toBe(204);
    expect(lives(s.db)).toHaveLength(1);
  });

  it('a body that is not a live viewing: 422 VALIDATION, nothing written', async () => {
    const s = setup();
    for (const bad of [{}, { kind: 'title', channelId: 1 }, { kind: 'live' }, { kind: 'live', channelId: '1' }, { kind: 'live', channelId: 0 }, { kind: 'live', channelId: 1.5 }]) {
      const r = await liveEvent(s, bad);
      expect(r.statusCode, JSON.stringify(bad)).toBe(422);
      expect(r.json().error.code).toBe('VALIDATION');
    }
    expect((await liveEvent(s, 'not json', { type: 'text/plain' })).statusCode).toBe(422);
    expect(lives(s.db)).toEqual([]);
  });

  it('in maintenance: written while the channels stay open (the default), 503 when the owner closed them too', async () => {
    const s = setup();
    s.policy.liveExempt = false; // the owner's choice for maintenance: nothing while it is off
    expect((await liveEvent(s, { kind: 'live', channelId: 1 })).statusCode).toBe(204);
    delete s.policy.liveExempt;
    s.policy.maintenance = true;
    s.setNow(NOW_S + VIEW_GAP_S);
    expect((await liveEvent(s, { kind: 'live', channelId: 1 })).statusCode).toBe(204);
    s.policy.liveExempt = false;
    const r = await liveEvent(s, { kind: 'live', channelId: 1 }, { ip: OTHER_IP });
    expect(r.statusCode).toBe(503);
    expect(r.json().error.code).toBe('MAINTENANCE');
    expect(lives(s.db)).toHaveLength(2);
  });

  it('300 a minute per address (contract 1.6)', async () => {
    const s = setup();
    for (let i = 0; i < 300; i++) expect((await liveEvent(s, { kind: 'live', channelId: 1 })).statusCode).toBe(204);
    const r = await liveEvent(s, { kind: 'live', channelId: 1 });
    expect(r.statusCode).toBe(429);
    expect(r.headers['retry-after']).toBe('60');
    expect((await liveEvent(s, { kind: 'live', channelId: 1 }, { ip: OTHER_IP })).statusCode).toBe(204);
  });

  it('a viewing that cannot be written: still 204', async () => {
    const s = setup();
    s.db.raw.exec('DROP TABLE live_views');
    expect((await liveEvent(s, { kind: 'live', channelId: 1 })).statusCode).toBe(204);
  });
});

describe('recordView and recordLiveView', () => {
  it('say whether they wrote; a title the catalogue no longer has keeps a NULL section', () => {
    const db = openDatabase(':memory:');
    migrate(db);
    seed(db);
    const v = { titleJf: id('z'), episodeJf: null, client: 'h', device: 'desktop' as const, route: 'a' as const, nowS: NOW_S };
    expect(recordView(db, v)).toBe(true);
    expect(recordView(db, { ...v, nowS: NOW_S + 1 })).toBe(false);
    expect(db.prepare('SELECT section_id FROM view_events').get()).toEqual({ section_id: null });
    expect(recordLiveView(db, { channelId: 1, client: 'h', device: 'other', nowS: NOW_S })).toBe(true);
    expect(recordLiveView(db, { channelId: 1, client: 'h', device: 'other', nowS: NOW_S + 1 })).toBe(false);
    expect(recordLiveView(db, { channelId: 2, client: 'h', device: 'other', nowS: NOW_S })).toBe(false);
  });
});

describe('ق-09: the count that stays (title_views)', () => {
  const counts = (db: Db) => db.prepare('SELECT title_jf_id, views, first_at, last_at FROM title_views ORDER BY title_jf_id').all();

  it('one more for every viewing written, none for one that is not; the first and the last time; no address, no device', () => {
    const db = openDatabase(':memory:');
    migrate(db);
    seed(db);
    const v = { titleJf: id('a'), episodeJf: null, device: 'android' as const, route: 'a' as const };
    recordView(db, { ...v, client: 'h1', nowS: NOW_S });
    recordView(db, { ...v, client: 'h1', nowS: NOW_S + 60 }); // the same viewing
    recordView(db, { ...v, client: 'h2', nowS: NOW_S + 120 });
    recordView(db, { ...v, client: 'h1', nowS: NOW_S + VIEW_GAP_S + 5 });
    recordView(db, { titleJf: id('d'), episodeJf: id('5'), client: 'h1', device: 'ios', route: 'b', nowS: NOW_S + 7 });
    expect(counts(db)).toEqual([
      { title_jf_id: id('a'), views: 3, first_at: NOW_S, last_at: NOW_S + VIEW_GAP_S + 5 },
      { title_jf_id: id('d'), views: 1, first_at: NOW_S + 7, last_at: NOW_S + 7 },
    ]);
    expect((db.raw.prepare("SELECT name FROM pragma_table_info('title_views') ORDER BY cid").all() as { name: string }[]).map((c) => c.name)).toEqual(['title_jf_id', 'views', 'first_at', 'last_at']);
    // a viewing written late (a clock set back) never moves the last time back, nor the first forward
    recordView(db, { ...v, client: 'h3', nowS: NOW_S - 1000 });
    expect(counts(db)[0]).toEqual({ title_jf_id: id('a'), views: 4, first_at: NOW_S - 1000, last_at: NOW_S + VIEW_GAP_S + 5 });
  });

  it('is not cleaned with the viewings of the last 30 days: a year from now it still says when the title was last watched', () => {
    const db = openDatabase(':memory:');
    migrate(db);
    seed(db);
    recordView(db, { titleJf: id('a'), episodeJf: null, client: 'h', device: 'android', route: 'a', nowS: NOW_S });
    const later = NOW_S + 365 * 86_400;
    expect(deleteOldViews(db, later)).toBe(1);
    expect(VIEWS_KEEP_DAYS).toBe(30);
    expect(db.prepare('SELECT count(*) AS n FROM view_events').get()).toEqual({ n: 0 });
    expect(counts(db)).toEqual([{ title_jf_id: id('a'), views: 1, first_at: NOW_S, last_at: NOW_S }]);
    // watched again after the log was emptied: the count goes on
    recordView(db, { titleJf: id('a'), episodeJf: null, client: 'h', device: 'android', route: 'a', nowS: later });
    expect(counts(db)).toEqual([{ title_jf_id: id('a'), views: 2, first_at: NOW_S, last_at: later }]);
  });

  it('POST /api/play counts it, an episode for its series', async () => {
    const s = setup();
    await play(s, id('5'), { caps: IPHONE });
    await play(s, id('a'));
    expect(counts(s.db)).toEqual([{ title_jf_id: id('a'), views: 1, first_at: NOW_S, last_at: NOW_S }, { title_jf_id: id('d'), views: 1, first_at: NOW_S, last_at: NOW_S }]);
  });
});
