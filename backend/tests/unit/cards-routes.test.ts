// T129.3 — The subscriber's routes of the lucky hour (contract 3.12; decisions ق-11.24, ق-11.34,
// ق-11.37, ق-11.38): through the real app, as nginx passes them on.

import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';
import { DEFAULT_BLOCKED_AGENTS, type StreamPolicy } from '../../src/stream/authorize.js';

// 21:00 in Yemen on 7 December
const OPEN_MS = Date.parse('2026-12-07T18:00:00Z');
const PW = 'كلمة-سر-طويلة 2026';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const dev = (n: number) => `device${String(n).padStart(16, '0')}`;

let db: Db;
let app: ReturnType<typeof buildApp>;
let clock: number;
let policy: StreamPolicy;
let logged: string;
let dice: number;

function set(key: string, value: unknown): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}
beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db);
  setPassword(db, 'fares', PW, OPEN_MS);
  clock = OPEN_MS + 30_000;
  logged = '';
  dice = 0;
  policy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
  db.raw.exec(`INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي 200', 1);
    INSERT INTO card_batches (id, pool_id, lines, added, duplicates, invalid, created_at) VALUES (1, 1, 5, 5, 0, 0, 1);
    INSERT INTO cards (code, pool_id, batch_id) VALUES ('SECRET-01', 1, 1), ('SECRET-02', 1, 1), ('SECRET-03', 1, 1), ('SECRET-04', 1, 1), ('SECRET-05', 1, 1);`);
  for (const [k, v] of [['cards.enabled', true], ['cards.lucky.enabled', true], ['cards.lucky.pool', 1], ['cards.lucky.count', 3]] as const) set(k, v);
  const stream = new Writable({ write: (chunk: Buffer, _enc, done) => ((logged += chunk.toString()), done()) });
  app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => clock }, stream: { now: () => clock, policy: () => policy }, cards: { random: () => dice }, logger: { level: 'debug', stream } });
});
afterEach(async () => {
  await app.close();
  db.close();
});

/** A phone, through nginx: the connection from 127.0.0.1, its address in X-Real-IP. */
const look = (ip: string, device?: string, ua = ANDROID) => app.inject({ method: 'GET', url: '/api/cards/lucky', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip, 'user-agent': ua, ...(device === undefined ? {} : { 'x-sa7-device': device }) } });
const draw = (ip: string, body: unknown, ua = ANDROID) => app.inject({ method: 'POST', url: '/api/cards/lucky/draw', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip, 'user-agent': ua }, payload: body as object });

describe('GET /api/cards/lucky', () => {
  it('hidden while the system is off: the server\'s time and nothing else, never cached', async () => {
    set('cards.enabled', false);
    const r = await look('10.9.1.3');
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ status: 'hidden', now: '2026-12-07T18:00:30Z' });
    expect(r.headers['cache-control']).toBe('no-store');
  });

  it('open: the hour as it stands; this phone\'s card when it has one, known by the id in X-Sa7-Device', async () => {
    expect((await look('10.9.1.3', dev(1))).json()).toMatchObject({ status: 'open', count: 3, given: 0, remaining: 3, mine: null });
    expect((await draw('10.9.1.3', { deviceId: dev(1) })).statusCode).toBe(201);
    // the same phone on another address: its card, by its id
    expect((await look('10.9.77.3', dev(1))).json()).toMatchObject({ given: 1, remaining: 2, mine: { code: 'SECRET-01', method: 'lucky' } });
    // no id, another address: nothing; an id in another shape is no id, and the look does not fail for it
    expect((await look('10.9.78.3')).json()).toMatchObject({ mine: null });
    const odd = await look('10.9.78.3', 'not an id');
    expect(odd.statusCode).toBe(200);
    expect(odd.json()).toMatchObject({ mine: null });
  });

  it('a header that is not an id is no id: with "the device alone", the phone is known by its address', async () => {
    set('cards.repeat_by', 'device');
    expect((await draw('10.9.5.3', {})).statusCode).toBe(201);
    expect((await look('10.9.5.3', 'not an id')).json()).toMatchObject({ mine: { code: 'SECRET-01' } });
    expect((await look('10.9.5.3', 'x'.repeat(23))).json()).toMatchObject({ mine: { code: 'SECRET-01' } });
    // a well-formed id is a phone of its own: not this address's card
    expect((await look('10.9.5.3', 'x'.repeat(22))).json()).toMatchObject({ mine: null });
  });
});

describe('POST /api/cards/lucky/draw', () => {
  it('201 with the card and the state after it; the winner\'s address and device are written, the card\'s number is not logged', async () => {
    const r = await draw('10.9.1.3', { deviceId: dev(1) }, IPHONE);
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({
      result: { ok: true, card: { code: 'SECRET-01', wonAt: '2026-12-07T18:00:30Z' } },
      state: expect.objectContaining({ status: 'open', given: 1, remaining: 2, mine: { code: 'SECRET-01', method: 'lucky', wonAt: '2026-12-07T18:00:30Z' } }),
    });
    expect(db.prepare('SELECT method, ip, device_id, device FROM card_wins').all()).toEqual([{ method: 'lucky', ip: '10.9.1.3', device_id: dev(1), device: 'ios' }]);
    expect(logged).toContain('"method":"lucky","device":"ios","msg":"free card won"');
    expect(logged).not.toContain('SECRET');
  });

  it('200 with the reason: again from the same phone, before the hour, after it, sold out', async () => {
    await draw('10.9.1.3', { deviceId: dev(1) });
    const again = await draw('10.9.1.3', { deviceId: dev(1) });
    expect(again.statusCode).toBe(200);
    expect(again.json().result).toEqual({ ok: false, reason: 'repeat', earlier: { code: 'SECRET-01', method: 'lucky', wonAt: '2026-12-07T18:00:30Z' }, againAt: '2026-12-14T18:00:30Z' });
    clock = OPEN_MS - 1000;
    expect((await draw('10.9.5.3', { deviceId: dev(5) })).json()).toMatchObject({ result: { ok: false, reason: 'not_open' }, state: { status: 'waiting' } });
    clock = OPEN_MS + 3600_000;
    expect((await draw('10.9.5.3', { deviceId: dev(5) })).json().result).toMatchObject({ ok: false, reason: 'not_open' });
    clock = OPEN_MS + 60_000;
    await draw('10.9.2.3', { deviceId: dev(2) });
    await draw('10.9.3.3', { deviceId: dev(3) });
    const late = await draw('10.9.4.3', { deviceId: dev(4) });
    expect(late.json()).toMatchObject({ result: { ok: false, reason: 'quota' }, state: { status: 'ended', endedBy: 'sold_out', remaining: 0 } });
    expect(db.prepare('SELECT COUNT(*) AS n FROM card_wins').get()).toEqual({ n: 3 });
  });

  it('a phone with no id is known by its address', async () => {
    expect((await draw('10.9.1.3', {})).statusCode).toBe(201);
    expect((await draw('10.9.1.3', { deviceId: null })).json().result).toMatchObject({ ok: false, reason: 'repeat' });
    expect(db.prepare('SELECT device_id FROM card_wins').all()).toEqual([{ device_id: null }]);
  });

  it('a body that is not the id: 422, and nothing given', async () => {
    for (const body of [{ deviceId: 'short' }, { deviceId: 5 }, { deviceId: dev(1), pool: 2 }]) expect((await draw('10.9.1.3', body)).statusCode, JSON.stringify(body)).toBe(422);
    expect(db.prepare('SELECT COUNT(*) AS n FROM card_wins').get()).toEqual({ n: 0 });
  });
});

describe('both', () => {
  it('maintenance: 503 for the look and the draw', async () => {
    policy.maintenance = true;
    expect((await look('10.9.1.3')).statusCode).toBe(503);
    expect((await draw('10.9.1.3', { deviceId: dev(1) })).statusCode).toBe(503);
    expect(db.prepare('SELECT COUNT(*) AS n FROM card_wins').get()).toEqual({ n: 0 });
  });

  it('30 draws a minute per address, 300 looks; past them 429 with Retry-After, and another address is not touched', async () => {
    for (let i = 0; i < 30; i++) expect((await draw('10.9.1.3', { deviceId: dev(1) })).statusCode).toBeLessThan(300);
    const over = await draw('10.9.1.3', { deviceId: dev(1) });
    expect([over.statusCode, over.headers['retry-after']]).toEqual([429, '60']);
    expect((await draw('10.9.2.3', { deviceId: dev(2) })).statusCode).toBe(201);
    for (let i = 0; i < 300; i++) expect((await look('10.9.1.3')).statusCode).toBe(200);
    expect((await look('10.9.1.3')).statusCode).toBe(429);
    clock += 60_000;
    expect((await look('10.9.1.3')).statusCode).toBe(200);
  });

  it('the owner\'s first tab carries the hour, with no card of anyone\'s', async () => {
    await draw('10.9.1.3', { deviceId: dev(1) });
    const login = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
    const cookie = String(login.headers['set-cookie']).split(';')[0] as string;
    const r = (await app.inject({ method: 'GET', url: '/api/admin/cards', remoteAddress: '127.0.0.1', headers: { cookie } })).json();
    expect(r.lucky).toMatchObject({ settings: { enabled: true, start: '21:00', count: 3, minutes: 60, poolId: 1 }, pool: { name: 'عادي 200', available: 4 }, problem: null, state: { status: 'open', given: 1, remaining: 2, mine: null }, window: { open: true } });
  });
});

describe('the hidden treasure', () => {
  const post = (url: string, ip: string, body: unknown) => app.inject({ method: 'POST', url, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip, 'user-agent': ANDROID }, payload: body as object });
  beforeEach(() => {
    set('cards.treasure.enabled', true);
    set('cards.treasure.pool', 1);
    db.raw.exec(`INSERT INTO channels (name, source_type, source, visible) VALUES ('رياضة 1', 'local', 'live1.m3u8', 1), ('مخفية', 'local', 'hidden.m3u8', 0), ('خارجية', 'url', 'http://example.test/x.m3u8', 1), ('خارجية باسم ملف', 'url', 'plain.m3u8', 1);`);
  });
  /** T130.1: nginx's copy of a live playlist, as the mirror sends it (contract 5.7). */
  const seen = (ip: string | null, peer = '127.0.0.1', live: string | null = '/live/live1.m3u8') =>
    app.inject({ method: 'GET', url: '/_sa7_live_seen', remoteAddress: peer, headers: { ...(ip ? { 'x-real-ip': ip } : {}), ...(live === null ? {} : { 'x-sa7-live': live }) } });
  /** `seconds` of a live channel from this address: a playlist every 5 seconds; the clock ends where it was. */
  const watchLive = async (ip: string, seconds: number) => {
    const end = clock;
    for (let t = end - seconds * 1000; t <= end; t += 5000) {
      clock = t;
      expect((await seen(ip)).statusCode).toBe(204);
    }
    clock = end;
  };
  const treasureLook = (ip: string, device?: string) => app.inject({ method: 'GET', url: '/api/cards/treasure', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip, ...(device ? { 'x-sa7-device': device } : {}) } });

  it('what a phone is told, then two minutes of a live channel, a roll, a box, and the card from it; the number is not logged', async () => {
    const look = await treasureLook('10.9.1.3');
    expect(look.json()).toEqual({ status: 'active', seconds: 120, note: expect.stringContaining('شاهد'), excluded: null });
    expect(look.headers['cache-control']).toBe('no-store');
    // browsing only: nothing
    expect((await post('/api/cards/treasure/roll', '10.9.1.3', { deviceId: dev(1) })).json()).toEqual({ box: false });
    await watchLive('10.9.1.3', 120);
    const roll = await post('/api/cards/treasure/roll', '10.9.1.3', { deviceId: dev(1) });
    expect(roll.statusCode).toBe(200);
    expect(roll.json()).toEqual({ box: true, ticket: expect.any(String), expiresAt: '2026-12-07T18:02:30Z', expiresInS: 120 });
    const opened = await post('/api/cards/treasure/open', '10.9.1.3', { deviceId: dev(1), ticket: roll.json().ticket });
    expect(opened.statusCode).toBe(201);
    expect(opened.json()).toEqual({ result: { ok: true, card: { code: 'SECRET-01', wonAt: '2026-12-07T18:00:30Z' } } });
    expect(logged).toContain('"method":"treasure","device":"android","msg":"free card won"');
    expect(logged).not.toContain('SECRET');
    // once
    expect((await post('/api/cards/treasure/open', '10.9.1.3', { deviceId: dev(1), ticket: roll.json().ticket })).json().result).toMatchObject({ ok: false, reason: 'used' });
  });

  it('another phone cannot open it; a roll too soon gives nothing; hidden: nothing to count', async () => {
    await watchLive('10.9.1.3', 120);
    const t = (await post('/api/cards/treasure/roll', '10.9.1.3', { deviceId: dev(1) })).json().ticket as string;
    const stolen = await post('/api/cards/treasure/open', '10.9.2.3', { deviceId: dev(2), ticket: t });
    expect([stolen.statusCode, stolen.json().result.reason]).toEqual([200, 'bad_ticket']);
    expect((await post('/api/cards/treasure/roll', '10.9.1.3', { deviceId: dev(1) })).json()).toEqual({ box: false });
    set('cards.treasure.enabled', false);
    expect((await treasureLook('10.9.1.3')).json()).toEqual({ status: 'hidden' });
  });

  it('the copy of a live playlist: 204 from nginx only, counted for the address in X-Real-IP and a channel subscribers see; nothing else counts', async () => {
    // not through nginx, or without the address or the playlist nginx sets: not counted
    expect((await seen('10.9.3.3', '10.9.3.3')).statusCode).toBe(404);
    expect((await seen(null)).statusCode).toBe(204);
    expect((await seen('not-an-address')).statusCode).toBe(204);
    for (let i = 0; i < 30; i++) {
      clock += 5000;
      await seen(null);
      await seen('x');
      await seen('10.9.3.3', '10.9.3.3');
      await seen('10.9.3.3', '127.0.0.1', null);
      // a playlist that is no channel, a hidden channel, a segment, a channel's page
      for (const live of ['/live/nothing.m3u8', '/live/hidden.m3u8', '/live/plain.m3u8', '/live/live1_00007.ts', '/live/3', '/live/live1.m3u8/x', 'live1.m3u8']) await seen('10.9.3.3', '127.0.0.1', live);
    }
    expect((await post('/api/cards/treasure/roll', '10.9.3.3', { deviceId: dev(3) })).json()).toEqual({ box: false });
    expect((await post('/api/cards/treasure/roll', '127.0.0.1', { deviceId: dev(3) })).json()).toEqual({ box: false });
    // not under /api/: none of the API's limits, and never cached
    const r = await seen('10.9.3.3');
    expect([r.statusCode, r.body, r.headers['cache-control']]).toEqual([204, '', 'no-store']);
    // the playlist with a query (a cache-buster) is the channel's
    for (let i = 0; i <= 24; i++) {
      clock += 5000;
      await seen('10.9.4.3', '127.0.0.1', '/live/live1.m3u8?_=17');
    }
    expect((await post('/api/cards/treasure/roll', '10.9.4.3', { deviceId: dev(4) })).json()).toMatchObject({ box: true });
  });

  it('a channel shown later counts within half a minute (the channels are read again every 30 seconds)', async () => {
    await seen('10.9.6.3', '127.0.0.1', '/live/later.m3u8'); // read the channels once
    db.raw.exec("INSERT INTO channels (name, source_type, source, visible) VALUES ('لاحقة', 'local', 'later.m3u8', 1)");
    for (let i = 0; i < 24; i++) {
      clock += 5000;
      await seen('10.9.6.3', '127.0.0.1', '/live/later.m3u8');
    }
    // the first 30 seconds were not counted: 90 seconds is not enough
    expect((await post('/api/cards/treasure/roll', '10.9.6.3', { deviceId: dev(6) })).json()).toEqual({ box: false });
    for (let i = 0; i < 6; i++) {
      clock += 5000;
      await seen('10.9.6.3', '127.0.0.1', '/live/later.m3u8');
    }
    expect((await post('/api/cards/treasure/roll', '10.9.6.3', { deviceId: dev(6) })).json()).toMatchObject({ box: true });
  });

  it('a downloader left out: the look says so with the owner\'s message, the roll gives nothing; the rule follows cards.repeat_by', async () => {
    db.prepare("INSERT INTO download_clients (id, device_id, last_ip, device, first_at, last_at) VALUES (7, ?, '10.9.7.3', 'android', 1, 1)").run(dev(7));
    const hour = Math.floor(clock / 3_600_000);
    db.prepare('INSERT INTO download_hours (hour, client_id, ip, bytes) VALUES (?, 7, ?, ?)').run(hour, '10.9.7.3', 3 * 1_073_741_824);
    set('cards.treasure.dl_note', 'تجاوزت حد التحميل');
    const until = new Date((hour + 1 + 24) * 3_600_000).toISOString().replace('.000Z', 'Z');
    expect((await treasureLook('10.9.7.3', dev(7))).json().excluded).toEqual({ until, untilInS: (hour + 1 + 24) * 3600 - Math.floor(clock / 1000), note: 'تجاوزت حد التحميل' });
    // the same phone elsewhere, and another phone on its address ("either")
    expect((await treasureLook('10.9.70.3', dev(7))).json().excluded).toMatchObject({ until });
    expect((await treasureLook('10.9.7.3', dev(8))).json().excluded).toMatchObject({ until });
    // "device": the other phone is not, a browser with no id on the address is
    set('cards.repeat_by', 'device');
    expect((await treasureLook('10.9.7.3', dev(8))).json().excluded).toBeNull();
    expect((await treasureLook('10.9.7.3')).json().excluded).toMatchObject({ until });
    // a header that is not an id is no id
    expect((await treasureLook('10.9.7.3', 'nope')).json().excluded).toMatchObject({ until });
    await watchLive('10.9.7.3', 120);
    expect((await post('/api/cards/treasure/roll', '10.9.7.3', { deviceId: dev(7) })).json()).toEqual({ box: false });
  });

  it('bodies that are not what is asked: 422; maintenance: 503; past 30 rolls a minute: 429', async () => {
    for (const body of [{ deviceId: 'short' }, { deviceId: dev(1), extra: 1 }]) expect((await post('/api/cards/treasure/roll', '10.9.1.3', body)).statusCode).toBe(422);
    for (const body of [{ deviceId: dev(1) }, { deviceId: dev(1), ticket: 5 }, { deviceId: dev(1), ticket: 'x'.repeat(201) }, { deviceId: dev(1), ticket: 't', more: 1 }]) expect((await post('/api/cards/treasure/open', '10.9.1.3', body)).statusCode, JSON.stringify(body).slice(0, 40)).toBe(422);
    policy.maintenance = true;
    expect((await app.inject({ method: 'GET', url: '/api/cards/treasure', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.1.3' } })).statusCode).toBe(503);
    expect((await post('/api/cards/treasure/roll', '10.9.1.3', { deviceId: dev(1) })).statusCode).toBe(503);
    expect((await post('/api/cards/treasure/open', '10.9.1.3', { deviceId: dev(1), ticket: 'x' })).statusCode).toBe(503);
    policy.maintenance = false;
    clock += 60_000;
    for (let i = 0; i < 30; i++) expect((await post('/api/cards/treasure/roll', '10.9.5.3', { deviceId: dev(5) })).statusCode).toBe(200);
    expect((await post('/api/cards/treasure/roll', '10.9.5.3', { deviceId: dev(5) })).statusCode).toBe(429);
    for (let i = 0; i < 30; i++) expect((await post('/api/cards/treasure/open', '10.9.5.3', { deviceId: dev(5), ticket: 'x' })).statusCode).toBe(200);
    expect((await post('/api/cards/treasure/open', '10.9.5.3', { deviceId: dev(5), ticket: 'x' })).statusCode).toBe(429);
    expect(db.prepare('SELECT COUNT(*) AS n FROM card_wins').get()).toEqual({ n: 0 });
  });

  it('the server\'s chance decides: above it, no box', async () => {
    dice = 0.5;
    expect((await post('/api/cards/treasure/roll', '10.9.1.3', { deviceId: dev(1) })).json()).toEqual({ box: false });
  });
});


describe('the match prediction', () => {
  const KICK = Math.floor(OPEN_MS / 1000) + 3600;
  beforeEach(() => {
    db.raw.exec("INSERT INTO competitions (id, provider, provider_code, name, enabled) VALUES (900, 'football-data', 'TST', 'دوري التجربة', 1)");
    db.prepare("INSERT INTO matches (id, provider, provider_match_id, competition_id, home, away, kickoff_at, status) VALUES (1, 'football-data', 'fd-1', 900, 'الهلال', 'النصر', ?, 'scheduled')").run(KICK);
    db.raw.exec(`INSERT INTO prediction_rounds (id, provider, provider_match_id, competition, home, away, kickoff_at, kind, pool_id, winners, created_at)
      VALUES (1, 'football-data', 'fd-1', 'دوري التجربة', 'الهلال', 'النصر', ${KICK}, 'score', 1, 2, 1);
      UPDATE cards SET status = 'reserved', round_id = 1 WHERE code IN ('SECRET-01', 'SECRET-02');`);
    set('cards.predict.enabled', true);
  });
  const rounds = (ip: string, device?: string) => app.inject({ method: 'GET', url: '/api/cards/predict', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip, 'user-agent': ANDROID, ...(device === undefined ? {} : { 'x-sa7-device': device }) } });
  const send = (ip: string, body: unknown, ua = ANDROID) => app.inject({ method: 'POST', url: '/api/cards/predict', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip, 'user-agent': ua }, payload: body as object });

  it('the look: hidden while the prediction is off; the rounds with this phone\'s prediction, by the id in X-Sa7-Device; never cached', async () => {
    set('cards.predict.enabled', false);
    expect((await rounds('10.9.1.3')).json()).toEqual({ status: 'hidden' });
    set('cards.predict.enabled', true);
    const r = await rounds('10.9.1.3', dev(1));
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toMatchObject({ status: 'active', rounds: [{ id: 1, matchId: 1, kind: 'score', winners: 2, state: 'open', locksInS: 3570, mine: null }] });
    expect((await send('10.9.1.3', { deviceId: dev(1), roundId: 1, home: 2, away: 1 })).statusCode).toBe(201);
    // the same phone on another address, by its id; an id in another shape is no id
    expect((await rounds('10.9.77.3', dev(1))).json().rounds[0].mine).toMatchObject({ home: 2, away: 1 });
    expect((await rounds('10.9.78.3', 'not an id')).json().rounds[0].mine).toBeNull();
  });

  it('sending: 201 the first time, 200 for a change, 200 with the reason when refused; 422 for a body that does not fit', async () => {
    const first = await send('10.9.1.3', { deviceId: dev(1), roundId: 1, home: 2, away: 1 });
    expect([first.statusCode, first.json().ok, first.json().created]).toEqual([201, true, true]);
    expect(first.headers['cache-control']).toBe('no-store');
    const again = await send('10.9.1.3', { deviceId: dev(1), roundId: 1, home: 0, away: 0 }, IPHONE);
    expect([again.statusCode, again.json().created, again.json().round.mine.outcome]).toEqual([200, false, 'draw']);
    expect(db.prepare('SELECT device FROM predictions').get()).toEqual({ device: 'ios' });
    // no id at all: known by the address
    expect((await send('10.9.2.3', { roundId: 1, home: 1, away: 0 })).statusCode).toBe(201);
    expect(db.prepare("SELECT device_id FROM predictions WHERE ip = '10.9.2.3'").get()).toEqual({ device_id: null });
    for (const bad of [{ deviceId: 'short', roundId: 1, home: 1, away: 0 }, { deviceId: 7, roundId: 1, home: 1, away: 0 }, { deviceId: dev(1), roundId: 1, home: 1 }, { deviceId: dev(1), roundId: '1', home: 1, away: 0 }, [1, 2]])
      expect((await send('10.9.3.3', bad)).statusCode, JSON.stringify(bad)).toBe(422);
    clock = KICK * 1000;
    const locked = await send('10.9.1.3', { deviceId: dev(1), roundId: 1, home: 5, away: 0 });
    expect([locked.statusCode, locked.json().ok, locked.json().reason]).toEqual([200, false, 'locked']);
    expect((await send('10.9.1.3', { deviceId: dev(1), roundId: 9, home: 5, away: 0 })).json()).toEqual({ ok: false, reason: 'gone', round: null });
  });

  it('the winner\'s card in the look, to its owner only; no card number and no prediction in the log', async () => {
    await send('10.9.1.3', { deviceId: dev(1), roundId: 1, home: 2, away: 1 });
    await send('10.9.2.3', { deviceId: dev(2), roundId: 1, home: 1, away: 1 });
    const login = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
    const cookie = String(login.headers['set-cookie']).split(';')[0] as string;
    clock = KICK * 1000 + 7_200_000;
    const settled = await app.inject({ method: 'POST', url: '/api/admin/cards/rounds/1/settle', remoteAddress: '127.0.0.1', headers: { cookie, 'x-sa7-admin': '1' }, payload: { home: 2, away: 1 } });
    expect(settled.statusCode).toBe(200);
    expect((await rounds('10.9.1.3', dev(1))).json().rounds[0]).toMatchObject({ state: 'settled', verdict: 'won', card: { code: 'SECRET-01' } });
    expect((await rounds('10.9.2.3', dev(2))).json().rounds[0]).toMatchObject({ verdict: 'wrong', card: null });
    expect(logged).toContain('prediction sent');
    expect(logged).toContain('prediction round settled');
    expect(logged).not.toContain('SECRET-0');
    expect(logged).not.toMatch(/"home":2,"away":1/);
  });

  it('maintenance: 503; 30 sends a minute per address, apart from the draws', async () => {
    policy.maintenance = true;
    expect((await rounds('10.9.1.3')).statusCode).toBe(503);
    expect((await send('10.9.1.3', { deviceId: dev(1), roundId: 1, home: 1, away: 0 })).statusCode).toBe(503);
    policy.maintenance = false;
    // the send refused for maintenance counted: 29 more
    for (let i = 0; i < 29; i++) expect((await send('10.9.1.3', { deviceId: dev(1), roundId: 1, home: i % 5, away: 0 })).statusCode).toBeLessThan(300);
    const over = await send('10.9.1.3', { deviceId: dev(1), roundId: 1, home: 1, away: 0 });
    expect([over.statusCode, over.headers['retry-after']]).toEqual([429, '60']);
    expect((await draw('10.9.1.3', { deviceId: dev(1) })).statusCode).toBe(201);
    expect((await send('10.9.2.3', { deviceId: dev(2), roundId: 1, home: 1, away: 0 })).statusCode).toBe(201);
  });
});

describe('«كروتي» and seen', () => {
  const mine = (ip: string, device?: string) => app.inject({ method: 'GET', url: '/api/cards/mine', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip, 'user-agent': ANDROID, ...(device === undefined ? {} : { 'x-sa7-device': device }) } });
  const seen = (ip: string, body: unknown) => app.inject({ method: 'POST', url: '/api/cards/seen', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip, 'user-agent': ANDROID }, payload: body as object });

  it('this phone\'s cards by its id, never cached; shown with the system off; no card number in the log', async () => {
    expect((await draw('10.9.1.3', { deviceId: dev(1) })).statusCode).toBe(201);
    set('cards.enabled', false);
    const r = await mine('10.9.77.3', dev(1));
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toEqual({ keepDays: 30, items: [{ id: 1, code: 'SECRET-01', method: 'lucky', match: null, wonAt: '2026-12-07T18:00:30Z', seen: true }] });
    expect((await mine('10.9.78.3', dev(2))).json().items).toEqual([]);
    // an id in another shape is no id: no cards, not the address's (ق-11.57)
    expect((await mine('10.9.1.3', 'not an id')).json().items).toEqual([]);
    expect(logged).not.toContain('SECRET-01');
  });

  it('seen: 200 with what was marked; 422 for a body that does not fit; maintenance 503; 30 a minute', async () => {
    await draw('10.9.1.3', { deviceId: dev(1) });
    db.prepare('UPDATE card_wins SET seen_at = NULL').run();
    const r = await seen('10.9.1.3', { deviceId: dev(1), ids: [1] });
    expect([r.statusCode, r.json()]).toEqual([200, { marked: 1 }]);
    expect(logged).toContain('free cards seen');
    expect((await seen('10.9.2.3', { deviceId: dev(2), ids: [1] })).json()).toEqual({ marked: 0 });
    for (const bad of [{ deviceId: 'x', ids: [1] }, { deviceId: dev(1) }, { deviceId: dev(1), ids: [] }, [1]]) expect((await seen('10.9.3.3', bad)).statusCode, JSON.stringify(bad)).toBe(422);
    policy.maintenance = true;
    expect((await mine('10.9.1.3', dev(1))).statusCode).toBe(503);
    expect((await seen('10.9.1.3', { deviceId: dev(1), ids: [1] })).statusCode).toBe(503);
    policy.maintenance = false;
    // on 10.9.1.3: the first one and the one refused for maintenance counted (the others came from other addresses): 28 more
    for (let i = 0; i < 28; i++) expect((await seen('10.9.1.3', { deviceId: dev(1), ids: [1] })).statusCode).toBe(200);
    const over = await seen('10.9.1.3', { deviceId: dev(1), ids: [1] });
    expect([over.statusCode, over.headers['retry-after']]).toEqual([429, '60']);
  });
});
