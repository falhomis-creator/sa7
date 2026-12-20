// T129.3 — The subscriber's routes of the lucky hour (contract 3.12; decisions ق-11.24, ق-11.34,
// ق-11.37, ق-11.38): through the real app, as nginx passes them on.

import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';
import { Activity } from '../../src/stats/now.js';
import { DEFAULT_BLOCKED_AGENTS, type StreamPolicy } from '../../src/stream/authorize.js';

// 21:00 in Yemen on 7 December
const OPEN_MS = Date.parse('2026-12-07T18:00:00Z');
const PW = 'كلمة-سر-طويلة 2026';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const dev = (n: number) => `device${String(n).padStart(16, '0')}`;

let db: Db;
let app: ReturnType<typeof buildApp>;
let activity: Activity;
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
  activity = new Activity({ now: () => clock });
  app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => clock }, stream: { now: () => clock, policy: () => policy }, cards: { random: () => dice, lottery: (k) => k - 1 }, activity, logger: { level: 'debug', stream } });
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
  });
  /** `seconds` of a film from this address, as the /s/ answers feed the meter (stream/authorize.ts, ق-11.98); the clock ends where it was. */
  const watchFilm = (ip: string, seconds: number) => {
    for (let t = clock - seconds * 1000; t <= clock; t += 5000) activity.watch.saw(ip, t);
  };
  const treasureLook = (ip: string, device?: string) => app.inject({ method: 'GET', url: '/api/cards/treasure', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip, ...(device ? { 'x-sa7-device': device } : {}) } });

  it('what a phone is told, then two minutes of a film, a roll, a box, and the card from it; the number is not logged', async () => {
    const look = await treasureLook('10.9.1.3');
    expect(look.json()).toEqual({ status: 'active', seconds: 120, note: expect.stringContaining('شاهد'), excluded: null });
    expect(look.headers['cache-control']).toBe('no-store');
    // browsing only: nothing
    expect((await post('/api/cards/treasure/roll', '10.9.1.3', { deviceId: dev(1) })).json()).toEqual({ box: false });
    watchFilm('10.9.1.3', 120);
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
    watchFilm('10.9.1.3', 120);
    const t = (await post('/api/cards/treasure/roll', '10.9.1.3', { deviceId: dev(1) })).json().ticket as string;
    const stolen = await post('/api/cards/treasure/open', '10.9.2.3', { deviceId: dev(2), ticket: t });
    expect([stolen.statusCode, stolen.json().result.reason]).toEqual([200, 'bad_ticket']);
    expect((await post('/api/cards/treasure/roll', '10.9.1.3', { deviceId: dev(1) })).json()).toEqual({ box: false });
    set('cards.treasure.enabled', false);
    expect((await treasureLook('10.9.1.3')).json()).toEqual({ status: 'hidden' });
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
    watchFilm('10.9.7.3', 120);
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
  /** A send with a name (T134: required) unless the body is not an object. */
  const send = (ip: string, body: unknown, ua = ANDROID) =>
    app.inject({ method: 'POST', url: '/api/cards/predict', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip, 'user-agent': ua }, payload: (Array.isArray(body) ? body : { name: 'سامي الأول', ...(body as object) }) as object });

  it('the look: hidden while the prediction is off; the rounds with this phone\'s prediction, by the id in X-Sa7-Device; never cached', async () => {
    set('cards.predict.enabled', false);
    expect((await rounds('10.9.1.3')).json()).toEqual({ status: 'hidden' });
    set('cards.predict.enabled', true);
    const r = await rounds('10.9.1.3', dev(1));
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toMatchObject({ status: 'active', note: expect.any(String), matches: [{ id: 1, matchId: 1, state: 'open', locksInS: 3570, mine: null, tiers: [{ roundId: 1, kind: 'score', winners: 2 }] }] });
    // how the cards are drawn is not the subscriber's to know (ق-11.99)
    expect(r.body).not.toMatch(/lottery|"first"|"draw":/);
    expect((await send('10.9.1.3', { deviceId: dev(1), roundId: 1, home: 2, away: 1 })).statusCode).toBe(201);
    // the same phone on another address, by its id; an id in another shape is no id
    expect((await rounds('10.9.77.3', dev(1))).json().matches[0].mine).toMatchObject({ home: 2, away: 1 });
    expect((await rounds('10.9.78.3', 'not an id')).json().matches[0].mine).toBeNull();
  });

  it('sending: 201 the first time, 200 for a change, 200 with the reason when refused; 422 for a body that does not fit', async () => {
    const first = await send('10.9.1.3', { deviceId: dev(1), roundId: 1, home: 2, away: 1 });
    expect([first.statusCode, first.json().ok, first.json().created]).toEqual([201, true, true]);
    expect(first.headers['cache-control']).toBe('no-store');
    const again = await send('10.9.1.3', { deviceId: dev(1), roundId: 1, home: 0, away: 0 }, IPHONE);
    expect([again.statusCode, again.json().created, again.json().match.mine.outcome]).toEqual([200, false, 'draw']);
    expect(db.prepare('SELECT device FROM predictions').get()).toEqual({ device: 'ios' });
    // no id at all: known by the address
    expect((await send('10.9.2.3', { roundId: 1, home: 1, away: 0 })).statusCode).toBe(201);
    expect(db.prepare("SELECT device_id FROM predictions WHERE ip = '10.9.2.3'").get()).toEqual({ device_id: null });
    for (const bad of [
      { deviceId: 'short', roundId: 1, home: 1, away: 0 },
      { deviceId: 7, roundId: 1, home: 1, away: 0 },
      { deviceId: dev(1), roundId: 1, home: 1 },
      { deviceId: dev(1), roundId: '1', home: 1, away: 0 },
      [1, 2],
      // T134: a name of 2 to 40 letters; one path
      { deviceId: dev(1), roundId: 1, home: 1, away: 0, name: 'س' },
      { deviceId: dev(1), roundId: 1, home: 1, away: 0, name: undefined },
      { deviceId: dev(1), roundId: 1, home: 1, away: 0, outcome: 'home' },
    ])
      expect((await send('10.9.3.3', bad)).statusCode, JSON.stringify(bad)).toBe(422);
    clock = KICK * 1000;
    const locked = await send('10.9.1.3', { deviceId: dev(1), roundId: 1, home: 5, away: 0 });
    expect([locked.statusCode, locked.json().ok, locked.json().reason]).toEqual([200, false, 'locked']);
    expect((await send('10.9.1.3', { deviceId: dev(1), roundId: 9, home: 5, away: 0 })).json()).toEqual({ ok: false, reason: 'gone', match: null });
  });

  it('the winner\'s card in the look, to its owner only; no card number and no prediction in the log', async () => {
    await send('10.9.1.3', { deviceId: dev(1), roundId: 1, home: 2, away: 1 });
    await send('10.9.2.3', { deviceId: dev(2), roundId: 1, home: 1, away: 1 });
    const login = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
    const cookie = String(login.headers['set-cookie']).split(';')[0] as string;
    clock = KICK * 1000 + 7_200_000;
    const settled = await app.inject({ method: 'POST', url: '/api/admin/cards/rounds/1/settle', remoteAddress: '127.0.0.1', headers: { cookie, 'x-sa7-admin': '1' }, payload: { home: 2, away: 1 } });
    expect(settled.statusCode).toBe(200);
    expect(settled.json().rounds).toHaveLength(1);
    expect((await rounds('10.9.1.3', dev(1))).json().matches[0]).toMatchObject({ state: 'settled', tiers: [{ verdict: 'won', cards: [{ code: 'SECRET-01' }] }] });
    expect((await rounds('10.9.2.3', dev(2))).json().matches[0]).toMatchObject({ tiers: [{ verdict: 'wrong', cards: [] }] });
    expect(logged).toContain('prediction sent');
    expect(logged).toContain('prediction round settled');
    expect(logged).not.toContain('SECRET-0');
    expect(logged).not.toMatch(/"home":2,"away":1/);
    // nor the names (T134)
    expect(logged).not.toContain('سامي');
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
    expect(r.json()).toEqual({ keepDays: 30, items: [{ id: 1, code: 'SECRET-01', method: 'lucky', match: null, raffle: null, tier: null, prize: null, wonAt: '2026-12-07T18:00:30Z', seen: true }] });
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

describe('the raffle (T141.1): the subscriber\'s routes and the owner\'s, through the app', () => {
  // the clock of these tests: 7 December, 21:00:30 in Yemen
  const lookR = (ip: string, device?: string) => app.inject({ method: 'GET', url: '/api/cards/raffle', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip, 'user-agent': ANDROID, ...(device === undefined ? {} : { 'x-sa7-device': device }) } });
  const enterR = (ip: string, body: unknown) => app.inject({ method: 'POST', url: '/api/cards/raffle/enter', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip, 'user-agent': ANDROID }, payload: body as object });
  let cookie = '';
  const owner = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown) =>
    app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, 'x-sa7-admin': '1' }, ...(payload === undefined ? {} : { payload: payload as object }) });
  const open = { title: 'قرعة الخميس', note: 'بالتوفيق', repeat: 'once', draw: 'manual', poolId: 1, winners: 1, perWinner: 2, closeAt: '2026-12-08T21:00' };
  beforeEach(async () => {
    set('cards.raffle.enabled', true);
    const login = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
    cookie = String(login.headers['set-cookie']).split(';')[0] as string;
  });

  it('opened by the owner, entered by a phone, drawn by his button: the cards to their winner alone; no card number and no name in the log', async () => {
    const empty = await lookR('10.9.1.3', dev(1));
    expect([empty.statusCode, empty.headers['cache-control'], empty.json()]).toEqual([200, 'no-store', { status: 'active', now: '2026-12-07T18:00:30Z', raffles: [] }]);

    const looked = await owner('POST', '/api/admin/cards/raffles', { ...open, commit: false });
    expect([looked.statusCode, looked.json()]).toMatchObject([200, { committed: false, raffle: null, look: { need: 2, winners: 1, available: 5, cap: null, closeAt: '2026-12-08T18:00:00Z' } }]);
    const saved = await owner('POST', '/api/admin/cards/raffles', { ...open, commit: true });
    expect(saved.statusCode).toBe(201);
    expect(saved.json()).toMatchObject({ committed: true, raffle: { id: 1, title: 'قرعة الخميس', repeat: 'once', draw: 'manual', createdBy: 'fares', current: { id: 1, state: 'open', cards: { held: 2 } } } });

    expect((await lookR('10.9.1.3', dev(1))).json().raffles).toMatchObject([{ roundId: 1, title: 'قرعة الخميس', note: 'بالتوفيق', state: 'open', closeAt: '2026-12-08T18:00:00Z', winners: 1, perWinner: 2, entry: null }]);
    for (const bad of [{ deviceId: dev(1), roundId: 1 }, { deviceId: 'x', roundId: 1, name: 'أبو خالد' }, { deviceId: dev(1), roundId: 'one', name: 'أبو خالد' }, { deviceId: dev(1), roundId: 1, name: 'أبو خالد', more: 1 }, ['أبو خالد']])
      expect((await enterR('10.9.1.3', bad)).statusCode, JSON.stringify(bad)).toBe(422);
    const first = await enterR('10.9.1.3', { deviceId: dev(1), roundId: 1, name: 'أبو خالد' });
    expect([first.statusCode, first.headers['cache-control'], first.json()]).toMatchObject([201, 'no-store', { ok: true, created: true, raffle: { entry: { name: 'أبو خالد' } } }]);
    const again = await enterR('10.9.1.3', { deviceId: dev(1), roundId: 1, name: 'خالد اليمني' });
    expect([again.statusCode, again.json()]).toMatchObject([200, { ok: true, created: false, raffle: { entry: { name: 'خالد اليمني' } } }]);
    // no id: the address; a round that is not there
    expect((await enterR('10.9.2.3', { roundId: 1, name: 'سالم' })).statusCode).toBe(201);
    expect((await enterR('10.9.3.3', { deviceId: dev(3), roundId: 99, name: 'سالم' })).json()).toEqual({ ok: false, reason: 'gone', raffle: null });
    // the phone that entered sees its entry by the id in X-Sa7-Device
    expect((await lookR('10.9.77.3', dev(1))).json().raffles[0]).toMatchObject({ entry: { name: 'خالد اليمني' } });
    expect((await lookR('10.9.78.3', dev(8))).json().raffles[0]).toMatchObject({ entry: null });

    // the owner alone sees how many entered, and their names
    const admin = (await owner('GET', '/api/admin/cards/raffles')).json();
    expect(admin).toMatchObject({ settings: { enabled: true, winnersHours: 24, repeatDays: 3 }, problem: null, cap: null, rounds: [{ id: 1, entrants: 2, eligible: 2, excluded: 0, state: 'open' }], alerts: { waiting: 0, skipped: [] } });
    expect((await owner('GET', '/api/admin/cards/raffle-rounds/1/entries')).json()).toMatchObject({ total: 2, items: [{ entryId: 1, name: 'خالد اليمني', ip: '10.9.1.3', deviceTag: 'device', won: false }, { entryId: 2, name: 'سالم', deviceTag: null }] });
    expect((await owner('PUT', '/api/admin/cards/raffle-entries/1', { shownName: 'خالد' })).json()).toMatchObject({ entryId: 1, name: 'خالد اليمني', shownName: 'خالد', hidden: false });
    expect((await owner('PUT', '/api/admin/cards/raffles/1', { note: 'نص جديد' })).json()).toMatchObject({ id: 1, note: 'نص جديد' });

    // «اسحب الآن», early: the lottery of the test takes the first who entered
    const drawn = await owner('POST', '/api/admin/cards/raffle-rounds/1/draw');
    expect([drawn.statusCode, drawn.json()]).toMatchObject([200, { result: { roundId: 1, entrants: 2, eligible: 2, winners: 1, given: 2, returned: 0, leftover: 0 }, round: { state: 'drawn', closedBy: 'fares', winnersList: [{ entryId: 1, shownName: 'خالد', codes: ['SECRET-01', 'SECRET-02'] }] } }]);
    expect((await owner('POST', '/api/admin/cards/raffle-rounds/1/draw')).statusCode).toBe(409);
    expect((await owner('POST', '/api/admin/cards/raffle-rounds/1/cancel')).statusCode).toBe(409);
    expect((await owner('PUT', '/api/admin/cards/raffle-rounds/1', { winnersHours: 2 })).json()).toMatchObject({ winnersUntil: '2026-12-07T20:00:30Z' });
    expect((await owner('POST', '/api/admin/cards/raffle-rounds/1/leftover', { action: 'delete' })).json()).toMatchObject({ moved: 0, deleted: 0 });

    // the winner's phone: its verdict and its cards; the other one: lost, and the winner's name as the owner left it
    expect((await lookR('10.9.1.3', dev(1))).json().raffles[0]).toMatchObject({ state: 'drawn', verdict: 'won', cards: [{ id: 1, code: 'SECRET-01' }, { id: 2, code: 'SECRET-02' }], winnerNames: ['خالد'] });
    expect((await lookR('10.9.2.3')).json().raffles[0]).toMatchObject({ state: 'drawn', verdict: 'lost', cards: [], winnerNames: ['خالد'] });
    const mine = await app.inject({ method: 'GET', url: '/api/cards/mine', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.1.3', 'user-agent': ANDROID, 'x-sa7-device': dev(1) } });
    expect(mine.json().items).toMatchObject([{ id: 2, code: 'SECRET-02', method: 'raffle', raffle: 'قرعة الخميس', prize: 1, seen: false }, { id: 1, code: 'SECRET-01', method: 'raffle', raffle: 'قرعة الخميس', prize: 1, seen: false }]);
    expect((await owner('GET', '/api/admin/cards/wins?method=raffle')).json()).toMatchObject({ total: 2, items: [{ code: 'SECRET-02', raffle: 'قرعة الخميس', raffleRoundId: 1 }, { code: 'SECRET-01' }] });

    // what was written: who did what, with row ids and counts; never a card's number, never a name
    for (const line of ['raffle opened', 'raffle entered', 'raffle name changed', 'raffle changed', 'raffle drawn', 'raffle winners shown until', 'raffle leftover cards']) expect(logged, line).toContain(line);
    for (const secret of ['SECRET-0', 'خالد', 'سالم']) expect(logged, secret).not.toContain(secret);
    expect(logged).not.toContain(dev(1));
  });

  it('T141.7: who won a raffle lately enters like anybody and is left out at the draw; no answer to a phone tells of it; the owner is told how many and who, and the log the count alone', async () => {
    const enterAs = (ip: string, d: string | null, roundId: number, name: string) => enterR(ip, { ...(d ? { deviceId: d } : {}), roundId, name });
    // the first raffle: its only entrant wins (its round closes on the 8th)
    await owner('POST', '/api/admin/cards/raffles', { ...open, perWinner: 1, commit: true });
    await enterAs('10.9.1.3', dev(1), 1, 'خالد');
    expect((await owner('POST', '/api/admin/cards/raffle-rounds/1/draw')).json()).toMatchObject({ result: { entrants: 1, eligible: 1, excluded: 0, winners: 1 } });
    // the second closes a day later: inside the 3 days nothing changed in the settings
    await owner('POST', '/api/admin/cards/raffles', { ...open, title: 'قرعة الجمعة', perWinner: 1, closeAt: '2026-12-09T21:00', commit: true });
    const second = await enterAs('10.9.1.3', dev(1), 2, 'خالد');
    expect([second.statusCode, second.json()]).toMatchObject([201, { ok: true, created: true, raffle: { roundId: 2, state: 'open', entry: { name: 'خالد' }, verdict: null } }]);
    expect((await enterAs('10.9.2.3', dev(2), 2, 'سالم')).statusCode).toBe(201);
    const told = async () => [(await lookR('10.9.1.3', dev(1))).body, (await lookR('10.9.2.3', dev(2))).body, second.body].join(' ');
    expect(await told()).not.toMatch(/exclu|blocked|eligible|repeat|againAt/i);
    // the owner: the numbers as the round stands, and who
    expect((await owner('GET', '/api/admin/cards/raffles')).json().rounds.find((x: { id: number }) => x.id === 2)).toMatchObject({ state: 'open', entrants: 2, eligible: 1, excluded: 1 });
    expect((await owner('GET', '/api/admin/cards/raffle-rounds/2/entries')).json().items).toMatchObject([{ name: 'خالد', excluded: true }, { name: 'سالم', excluded: false }]);
    expect((await owner('GET', '/api/admin/cards')).json().raffle).toMatchObject({ repeatDays: 3 });
    // the days are a setting like the others: saved, read back, refused out of its range
    for (const bad of [-1, 366, 1.5, '3', null]) expect((await owner('PUT', '/api/admin/settings', { changes: { 'cards.raffle.repeat_days': bad } })).statusCode, String(bad)).toBe(422);
    expect((await owner('PUT', '/api/admin/settings', { changes: { 'cards.raffle.repeat_days': 0 } })).statusCode).toBe(200);
    expect((await owner('GET', '/api/admin/cards/raffles')).json()).toMatchObject({ settings: { repeatDays: 0 }, rounds: [{ id: 2, eligible: 2, excluded: 0 }, { id: 1 }] });
    expect((await owner('PUT', '/api/admin/settings', { changes: { 'cards.raffle.repeat_days': 2 } })).statusCode).toBe(200);
    // the draw, by the lottery of the test that takes the first who entered: he is not in it
    logged = '';
    const drawn = await owner('POST', '/api/admin/cards/raffle-rounds/2/draw');
    expect([drawn.statusCode, drawn.json()]).toMatchObject([200, { result: { roundId: 2, entrants: 2, eligible: 1, excluded: 1, winners: 1, given: 1 }, round: { state: 'drawn', entrants: 2, eligible: 1, excluded: 1, winnersList: [{ name: 'سالم' }] } }]);
    expect((await owner('GET', '/api/admin/cards/raffle-rounds/2/entries')).json().items).toMatchObject([{ name: 'خالد', excluded: true, won: false }, { name: 'سالم', excluded: false, won: true }]);
    // his phone reads what a phone that entered and did not win reads
    expect((await lookR('10.9.1.3', dev(1))).json().raffles.find((x: { roundId: number }) => x.roundId === 2)).toMatchObject({ state: 'drawn', verdict: 'lost', cards: [], winnerNames: ['سالم'] });
    expect(await told()).not.toMatch(/exclu|blocked|eligible|repeat|againAt/i);
    // the log: the count, no name, no card
    expect(logged).toMatch(/"entrants":2,"eligible":1,"excluded":1/);
    for (const secret of ['SECRET-0', 'خالد', 'سالم', dev(1)]) expect(logged, secret).not.toContain(secret);
  });

  it('a daily raffle; cancelling; ids that are not numbers; bodies that do not fit', async () => {
    const daily = await owner('POST', '/api/admin/cards/raffles', { title: 'قرعة الليل', repeat: 'daily', draw: 'auto', poolId: 1, winners: 2, openTime: '20:00', closeTime: '23:00', commit: true });
    expect([daily.statusCode, daily.json().raffle]).toMatchObject([201, { repeat: 'daily', status: 'active', daysOfStock: 1, current: { day: '2026-12-07', state: 'open', openAt: '2026-12-07T17:00:00Z', closeAt: '2026-12-07T20:00:00Z' } }]);
    expect((await owner('PUT', '/api/admin/cards/raffles/1', { status: 'stopped' })).json()).toMatchObject({ status: 'stopped' });
    const cancelled = await owner('POST', '/api/admin/cards/raffle-rounds/1/cancel');
    expect([cancelled.statusCode, cancelled.json()]).toMatchObject([200, { returned: 2, round: { state: 'cancelled', closedBy: 'fares' } }]);
    expect(logged).toContain('raffle cancelled');
    for (const [method, url, body] of [
      ['PUT', '/api/admin/cards/raffles/abc', { title: 'اسم' }],
      ['PUT', '/api/admin/cards/raffles/99', { title: 'اسم' }],
      ['POST', '/api/admin/cards/raffle-rounds/abc/draw', undefined],
      ['POST', '/api/admin/cards/raffle-rounds/99/cancel', undefined],
      ['GET', '/api/admin/cards/raffle-rounds/1x/entries', undefined],
      ['PUT', '/api/admin/cards/raffle-entries/abc', { hidden: true }],
    ] as const)
      expect((await owner(method, url, body)).statusCode, url).toBe(404);
    expect((await owner('POST', '/api/admin/cards/raffles', { title: 'قرعة', repeat: 'once', draw: 'auto', poolId: 1, winners: 9, closeAt: '2026-12-08T21:00', commit: true })).statusCode).toBe(409);
    for (const [method, url, body] of [
      ['POST', '/api/admin/cards/raffles', { title: 'قرعة', repeat: 'once', draw: 'auto', poolId: 1, winners: 1, commit: true }],
      ['POST', '/api/admin/cards/raffles', { title: 'قرعة', repeat: 'weekly', draw: 'auto', poolId: 1, winners: 1, closeAt: '2026-12-08T21:00', commit: true }],
      ['PUT', '/api/admin/cards/raffles/1', {}],
      ['PUT', '/api/admin/cards/raffle-rounds/1', { winnersHours: -1 }],
      ['POST', '/api/admin/cards/raffle-rounds/1/leftover', { action: 'burn' }],
    ] as const)
      expect((await owner(method, url, body)).statusCode, url).toBe(422);
  });

  it('T141.2: what waits for the owner is told to the header of every admin page and to the cards\' first tab (ق-11.125, ق-11.126)', async () => {
    const alerts = async () => (await owner('GET', '/api/admin/me')).json().alerts as Record<string, number>;
    expect(await alerts()).toMatchObject({ raffles: 0, raffleSkipped: 0 });
    // one he draws himself, closing at 21:02; a daily one whose pool cannot give its prize today
    expect((await owner('POST', '/api/admin/cards/raffles', { title: 'يدوية', repeat: 'once', draw: 'manual', poolId: 1, winners: 1, closeAt: '2026-12-07T21:02', commit: true })).statusCode).toBe(201);
    expect((await owner('POST', '/api/admin/cards/raffles', { title: 'يومية', repeat: 'daily', draw: 'auto', poolId: 1, winners: 9, openTime: '20:00', closeTime: '23:00', commit: true })).json().raffle).toMatchObject({ skipped: { day: '2026-12-07', reason: 'stock' } });
    expect(await alerts()).toMatchObject({ raffles: 0, raffleSkipped: 1 });
    clock = Date.parse('2026-12-07T18:02:00Z');
    expect(await alerts()).toMatchObject({ raffles: 1, raffleSkipped: 1 });
    expect((await owner('GET', '/api/admin/cards')).json().raffle).toEqual({ enabled: true, winnersHours: 24, repeatDays: 3, problem: null, open: 0, waiting: 1, soon: 0, daily: 1, skipped: 1 });
    expect((await owner('POST', '/api/admin/cards/raffle-rounds/1/draw')).statusCode).toBe(200);
    expect(await alerts()).toMatchObject({ raffles: 0, raffleSkipped: 1 });
  });

  it('the owner\'s routes are his alone: no session, no entry; a change needs the header', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/admin/cards/raffles', remoteAddress: '127.0.0.1' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'POST', url: '/api/admin/cards/raffles', remoteAddress: '127.0.0.1', headers: { cookie }, payload: { ...open, commit: true } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/admin/cards/raffles', remoteAddress: '10.9.1.3', headers: { cookie } })).statusCode).toBe(403);
    expect(db.prepare('SELECT COUNT(*) AS n FROM raffles').get()).toEqual({ n: 0 });
  });

  it('hidden while the raffles are off; 503 in maintenance; 30 entries a minute for an address', async () => {
    await owner('POST', '/api/admin/cards/raffles', { ...open, commit: true });
    set('cards.raffle.enabled', false);
    expect((await lookR('10.9.1.3', dev(1))).json()).toEqual({ status: 'hidden' });
    expect((await enterR('10.9.1.3', { deviceId: dev(1), roundId: 1, name: 'أبو خالد' })).json()).toEqual({ ok: false, reason: 'gone', raffle: null });
    set('cards.raffle.enabled', true);
    policy.maintenance = true;
    expect((await lookR('10.9.1.3', dev(1))).statusCode).toBe(503);
    expect((await enterR('10.9.1.3', { deviceId: dev(1), roundId: 1, name: 'أبو خالد' })).statusCode).toBe(503);
    policy.maintenance = false;
    // on 10.9.1.3: the one refused as hidden and the one refused for maintenance counted: 28 more
    for (let i = 0; i < 28; i++) expect((await enterR('10.9.1.3', { deviceId: dev(1), roundId: 1, name: 'أبو خالد' })).statusCode).toBeLessThan(300);
    const over = await enterR('10.9.1.3', { deviceId: dev(1), roundId: 1, name: 'أبو خالد' });
    expect([over.statusCode, over.headers['retry-after']]).toEqual([429, '60']);
    expect((await enterR('10.9.2.3', { deviceId: dev(2), roundId: 1, name: 'سالم' })).statusCode).toBe(201);
  });

  it('the clock of the app draws a round that closed, by itself, and says so without a card or a name', async () => {
    await owner('POST', '/api/admin/cards/raffles', { ...open, draw: 'auto', commit: true });
    await enterR('10.9.1.3', { deviceId: dev(1), roundId: 1, name: 'أبو خالد' });
    await enterR('10.9.2.3', { deviceId: dev(2), roundId: 1, name: 'سالم' });
    // the day after, past the close: an app with its clock on, as the server starts it
    clock = Date.parse('2026-12-08T18:00:05Z');
    let out = '';
    let asked = 0;
    const stream = new Writable({ write: (chunk: Buffer, _enc, done) => ((out += chunk.toString()), done()) });
    const other = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => clock }, stream: { now: () => clock, policy: () => policy }, cards: { lottery: (k) => (asked++, k - 1), raffleEveryMs: 3_600_000 }, activity, logger: { level: 'debug', stream } });
    try {
      await other.ready();
      expect(db.prepare('SELECT status, closed_by, entrants FROM raffle_rounds').get()).toEqual({ status: 'drawn', closed_by: null, entrants: 2 });
      // the app's own lottery drew it: the first who entered, by the lottery of this test
      expect(asked).toBe(1);
      expect(db.prepare('SELECT device_id FROM raffle_entries WHERE win_id IS NOT NULL').all()).toEqual([{ device_id: dev(1) }]);
      expect(db.prepare("SELECT COUNT(*) AS n FROM card_wins WHERE method = 'raffle'").get()).toEqual({ n: 2 });
      expect(out).toContain('raffle clock');
      expect(out).toContain('"winners":1');
      for (const secret of ['SECRET-0', 'خالد', 'سالم']) expect(out).not.toContain(secret);
    } finally {
      await other.close();
    }
  });
});
