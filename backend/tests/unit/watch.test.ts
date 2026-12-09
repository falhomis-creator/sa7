// T130.1 — stats/watch.ts: how long each address watched, from what reached the backend
// (decisions ق-11.63, ق-11.72), fed by Activity (stats/now.ts); and how the app wires it to the
// treasure. T131.2 (ق-11.98): a film's, an episode's or a video's answers only, never a song's, and
// live channels not at all (nginx no longer copies their playlists to the backend).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';
import type { AccessLog } from '../../src/stats/nginxLog.js';
import { Activity } from '../../src/stats/now.js';
import { ADDRESSES_MAX, GAP_MS, KEEP_MS, OPEN_MAX_MS, WatchMeter } from '../../src/stats/watch.js';
import { issueGrant } from '../../src/playback/grants.js';
import { DEFAULT_BLOCKED_AGENTS, type HlsSource, type StreamPolicy, watchedPlay } from '../../src/stream/authorize.js';

const T0 = Date.parse('2026-12-08T12:00:00Z');
const rid = (n: number) => n.toString(16).padStart(32, 'a');
const IP = '10.9.1.3';
const PW = 'كلمة-سر-طويلة 2026';

let now = T0;
let trust = true;
let m: WatchMeter;
beforeEach(() => {
  now = T0;
  trust = true;
  m = new WatchMeter({ now: () => now, trustOpen: () => trust });
});
/** Evidence every `step` seconds from now for `seconds`; the clock ends after the last. */
function every(ip: string, seconds: number, step = 5): void {
  const end = now + seconds * 1000;
  for (; now <= end; now += step * 1000) m.saw(ip, now);
  now = end;
}

describe('WatchMeter', () => {
  it('evidence a minute apart or closer is one watching; more starts the count again from nothing', () => {
    expect(GAP_MS).toBe(60_000);
    expect(m.watchedS(IP)).toBe(0);
    m.saw(IP);
    expect(m.watchedS(IP)).toBe(0);
    now += 60_000;
    m.saw(IP);
    expect(m.watchedS(IP)).toBe(60);
    now += 60_001;
    m.saw(IP);
    expect(m.watchedS(IP)).toBe(0);
    every(IP, 30);
    expect(m.watchedS(IP)).toBe(30);
    // another address is another count
    expect(m.watchedS('10.9.2.3')).toBe(0);
  });

  it('evidence out of order, or from the past, adds nothing', () => {
    m.saw(IP);
    now += 30_000;
    m.saw(IP);
    expect(m.watchedS(IP)).toBe(30);
    m.saw(IP, T0 + 10_000);
    m.saw(IP, T0 - 999_000);
    expect(m.watchedS(IP)).toBe(30);
  });

  it('a spent watching starts again from the roll; what is not spent is kept', () => {
    every(IP, 100);
    expect(m.watchedS(IP)).toBe(100);
    m.spend(IP);
    expect(m.watchedS(IP)).toBe(0);
    // the next evidence a few seconds later: only the time since the roll
    now += 5000;
    m.saw(IP);
    expect(m.watchedS(IP)).toBe(5);
    m.spend('10.9.9.9'); // nothing known: nothing to spend
    expect(m.size).toBe(1);
    // a roll 20 seconds after the last evidence: the next one 5 seconds later adds 5, not 25
    now += 20_000;
    m.spend(IP);
    now += 5000;
    m.saw(IP);
    expect(m.watchedS(IP)).toBe(5);
    // a request still sending when the roll came: from the roll on
    m.opened(IP, rid(1));
    now += 200_000;
    m.spend(IP);
    expect(m.watchedS(IP)).toBe(0);
    now += 7000;
    expect(m.watchedS(IP)).toBe(7);
  });

  it('a file answer counts from its start, all along, until its line; then like any evidence', () => {
    m.opened(IP, rid(1));
    now += 600_000; // ten minutes with nothing new: the request is still sending
    expect(m.watchedS(IP)).toBe(600);
    m.closed(IP, rid(1), now - 100_000); // its line: it ended 100 seconds ago
    expect(m.watchedS(IP)).toBe(500);
    // closed: time no longer runs
    now += 30_000;
    expect(m.watchedS(IP)).toBe(500);
    // the next request 130 seconds after the end of the last: a pause, the count starts again
    m.opened(IP, rid(2));
    expect(m.watchedS(IP)).toBe(0);
    // an unknown id, or another address, closes nothing, and moves no clock
    m.saw('10.9.5.3');
    now += 30_000;
    m.closed('10.9.5.3', rid(2));
    expect(m.watchedS('10.9.5.3')).toBe(0);
    now -= 30_000;
    m.closed('10.9.2.3', rid(2));
    m.closed(IP, rid(3));
    now += 10_000;
    expect(m.watchedS(IP)).toBe(10);
    // a line that says it ended in the future counts up to now
    m.closed(IP, rid(2), now + 999_000);
    now += 10_000;
    expect(m.watchedS(IP)).toBe(10);
  });

  it('while the log is not read an open request counts only its moment, and bridges no pause', () => {
    trust = false;
    m.opened(IP, rid(1));
    now += 600_000;
    expect(m.watchedS(IP)).toBe(0);
    m.saw(IP);
    expect(m.watchedS(IP)).toBe(0);
    trust = true;
    now += 20_000;
    expect(m.watchedS(IP)).toBe(20);
  });

  it('an address quiet for half an hour is forgotten with its watching; an open request is kept six hours at most', () => {
    expect([KEEP_MS, OPEN_MAX_MS, ADDRESSES_MAX]).toEqual([1_800_000, 21_600_000, 50_000]);
    every(IP, 100);
    now += KEEP_MS;
    expect(m.watchedS(IP)).toBe(100);
    now += 1;
    expect(m.watchedS(IP)).toBe(0);
    // gone from memory at the next sweep (once a minute)
    now += 60_000;
    m.watchedS(IP);
    expect(m.size).toBe(0);
    m.opened(IP, rid(1));
    now += OPEN_MAX_MS;
    expect(m.watchedS(IP)).toBe(OPEN_MAX_MS / 1000);
    now += 60_001;
    // the request is forgotten, and with nothing since the address too
    expect(m.watchedS(IP)).toBe(0);
  });

  it('keeps at most ADDRESSES_MAX addresses, the stalest go first', () => {
    for (let i = 0; i < ADDRESSES_MAX + 5; i++) m.saw(`a${i}`);
    expect(m.size).toBe(ADDRESSES_MAX);
  });
});

describe('Activity feeds it', () => {
  it('a play answer is evidence; a file answer opens a request until its line; a download is not watching', () => {
    const a = new Activity({ now: () => now, watch: m });
    expect(a.watch).toBe(m);
    a.seen('play', IP); // a segment
    now += 30_000;
    a.seen('play', IP, 'not an id'); // a playlist: no request id
    expect(m.watchedS(IP)).toBe(30);
    a.seen('play', '10.9.2.3', rid(1)); // a file
    now += 200_000;
    expect(m.watchedS('10.9.2.3')).toBe(200);
    a.finished(rid(1), now - 50_000);
    expect(m.watchedS('10.9.2.3')).toBe(150);
    a.seen('download', '10.9.3.3', rid(2));
    now += 50_000;
    a.seen('download', '10.9.3.3');
    a.finished(rid(2));
    expect(m.watchedS('10.9.3.3')).toBe(0);
    // a song's answers are not watching (ق-11.98): neither its moment nor its request
    a.seen('play', '10.9.5.3', null, undefined, false);
    a.seen('play', '10.9.5.3', rid(3), undefined, false);
    now += 100_000;
    a.seen('play', '10.9.5.3', null, undefined, false);
    expect(m.watchedS('10.9.5.3')).toBe(0);
    a.finished(rid(3));
    expect(m.size).toBe(2);
    // its own meter when none is given
    expect(new Activity().watch).toBeInstanceOf(WatchMeter);
  });
});

describe('the app wires it to the treasure', () => {
  let db: Db;
  let app: ReturnType<typeof buildApp>;
  let healthy: boolean;
  const policy: StreamPolicy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
  const set = (key: string, value: unknown) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  let activity: Activity;
  beforeEach(() => {
    db = openDatabase(':memory:');
    migrate(db);
    setPassword(db, 'fares', PW, now);
    healthy = true;
    db.raw.exec(`INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي 200', 1);
      INSERT INTO card_batches (id, pool_id, lines, added, duplicates, invalid, created_at) VALUES (1, 1, 1, 1, 0, 0, 1);
      INSERT INTO cards (code, pool_id, batch_id) VALUES ('W-1', 1, 1);
      INSERT INTO download_clients (id, device_id, last_ip, device, first_at, last_at) VALUES (4, 'device0000000000000004', '10.9.4.3', 'android', 1, 1);`);
    for (const [k, v] of [['cards.enabled', true], ['cards.treasure.enabled', true], ['cards.treasure.pool', 1]] as const) set(k, v);
    activity = new Activity({ now: () => now });
    const log = { get healthy() { return healthy; }, close: () => undefined } as unknown as AccessLog;
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => now }, stream: { now: () => now, policy: () => policy }, cards: { random: () => 0 }, activity, accessLog: log });
  });
  afterEach(async () => {
    await app.close();
    db.close();
  });
  const roll = (ip: string) => app.inject({ method: 'POST', url: '/api/cards/treasure/roll', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip }, payload: { deviceId: null } });

  it('a film playing as one request counts while the log is read, and not when it is not', async () => {
    activity.seen('play', IP, rid(1));
    now += 120_000;
    healthy = false;
    expect((await roll(IP)).json()).toEqual({ box: false });
    healthy = true;
    expect((await roll(IP)).json()).toMatchObject({ box: true });
  });

  it('a download going on counts toward the limit while the log is read (decision ق-01.10), on the look and the owner\'s page', async () => {
    // 3 GB asked at 10 MB/s for 5 minutes: 3 GB sent at most... 10 MB/s x 300 s = 3000 MB
    activity.seen('download', '10.9.4.3', rid(9), { clientId: 4, fileId: 1, rate: 10 * 1_048_576, expect: 3 * 1_073_741_824 });
    now += 300_000;
    const look = () => app.inject({ method: 'GET', url: '/api/cards/treasure', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.40.3', 'x-sa7-device': 'device0000000000000004' } });
    expect((await look()).json().excluded).toMatchObject({ untilInS: expect.any(Number) });
    // the roll too: two minutes of a live channel from that phone's address, no box while the download runs
    const watchFrom = (ip: string) => {
      for (let t = now - 120_000; t <= now; t += 5000) activity.watch.saw(ip, t);
    };
    const rollAs = () => app.inject({ method: 'POST', url: '/api/cards/treasure/roll', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.40.3' }, payload: { deviceId: 'device0000000000000004' } });
    watchFrom('10.9.40.3');
    expect((await rollAs()).json()).toEqual({ box: false });
    // the owner's page counts it too
    const login = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
    const cookie = String(login.headers['set-cookie']).split(';')[0] as string;
    const page = async () => (await app.inject({ method: 'GET', url: '/api/admin/cards', remoteAddress: '127.0.0.1', headers: { cookie } })).json().treasure.excluded;
    expect(await page()).toEqual({ devices: 1, addresses: 1 });
    healthy = false;
    expect((await look()).json().excluded).toBeNull();
    expect(await page()).toEqual({ devices: 0, addresses: 0 });
    now += 120_000;
    watchFrom('10.9.40.3');
    expect((await rollAs()).json()).toMatchObject({ box: true });
  });
});

describe('only a film, an episode or a video is watching (ق-11.98)', () => {
  const SECRET = 's'.repeat(64);
  const NOW_S = Math.floor(T0 / 1000);
  const jf = (n: number) => n.toString(16).padStart(32, '0');
  const hls: HlsSource = { playlist: async () => '#EXTM3U\n', segment: () => '/_jf/videos/x/hls1/main/0.ts' };
  const policy: StreamPolicy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
  let db: Db;
  let app: ReturnType<typeof buildApp>;
  let activity: Activity;
  beforeEach(() => {
    db = openDatabase(':memory:');
    migrate(db);
    db.raw.exec(`INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES (1, '${jf(0xa1)}', 'أفلام', 'movies', 'active'), (2, '${jf(0xa2)}', 'شيلات', 'audio', 'active');`);
    const t = db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, compat, added_at, search_text, seen_run) VALUES (?, ?, ?, ?, 'x', 'x', 'web', 0, 'x', 1)`);
    const f = db.prepare(`INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, file_name, size, bitrate, subtitle_tracks, seen_run) VALUES (?, ?, ?, ?, 'x.mp4', 1000000, 1000000, '[{"index":2,"text":true}]', 1)`);
    for (const [n, kind] of [[1, 'movie'], [2, 'series'], [3, 'video'], [4, 'audio']] as const) {
      t.run(n, jf(n), kind === 'audio' ? 2 : 1, kind);
      f.run(n, jf(0x100 + n), jf(n), n);
    }
    activity = new Activity({ now: () => now });
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, grantSecret: SECRET, stream: { now: () => now, policy: () => policy, hls }, activity });
  });
  afterEach(async () => {
    await app.close();
    db.close();
  });
  const grant = (ip: string, file: number, kind: 'f' | 'h', extra = 0) => issueGrant(SECRET, { kind, ip, expires: NOW_S + 7200, id: file, extra });
  const ask = (ip: string, url: string) => app.inject({ method: 'GET', url, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip } });
  /** Every kind of /s/ answer of this file from this address, every 5 seconds for two minutes. */
  async function playFor(ip: string, file: number, how: 'file' | 'mp3' | 'sub' | 'playlist' | 'segment') {
    for (let i = 0; i <= 24; i++, now += 5000) {
      const url =
        how === 'file' || how === 'mp3'
          ? `/s/${grant(ip, file, 'f', how === 'mp3' ? 1 : 0)}/x.mp4`
          : how === 'sub'
            ? `/s/${grant(ip, file, 'f')}/sub/2.vtt`
            : how === 'playlist'
              ? `/s/${grant(ip, file, 'h')}/index.m3u8`
              : `/s/${grant(ip, file, 'h')}/hls/main/0.ts`;
      const r = await ask(ip, url);
      expect(r.statusCode, `${how} ${file}`).toBe(200);
    }
    now -= 5000;
  }

  it('a film, an episode and a video count, by each kind of answer', async () => {
    let n = 0;
    for (const file of [1, 2, 3])
      for (const how of ['file', 'sub', 'playlist', 'segment'] as const) {
        const ip = `10.9.${++n}.3`;
        await playFor(ip, file, how);
        expect(activity.watch.watchedS(ip), `${how} ${file}`).toBe(120);
      }
  });

  it("a song does not, by any answer; nor a video's sound converted to MP3", async () => {
    let n = 0;
    for (const how of ['file', 'mp3', 'sub', 'playlist', 'segment'] as const) {
      const ip = `10.9.${++n}.3`;
      await playFor(ip, 4, how);
      expect(activity.watch.watchedS(ip), how).toBe(0);
    }
    await playFor('10.9.9.3', 1, 'mp3');
    expect(activity.watch.watchedS('10.9.9.3')).toBe(0);
    // the answers were still remembered for the owner's "now" (playing is playing)
    expect(activity.count('play', false)).toBeGreaterThan(0);
  });

  it('watchedPlay: the rule itself', () => {
    expect([watchedPlay({ title_kind: 'movie' }), watchedPlay({ title_kind: 'series' }), watchedPlay({ title_kind: 'video' }), watchedPlay({ title_kind: 'audio' }), watchedPlay({ title_kind: 'movie' }, true)]).toEqual([true, true, true, false, false]);
  });

  it('nginx\'s old copy of a live playlist is no route any more', async () => {
    const r = await app.inject({ method: 'GET', url: '/_sa7_live_seen', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.1.3', 'x-sa7-live': '/live/live1.m3u8' } });
    expect(r.statusCode).toBe(404);
    expect(activity.watch.size).toBe(0);
  });
});
