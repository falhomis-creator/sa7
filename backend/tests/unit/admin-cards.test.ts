// T129.1 — The owner's routes of "الكروت المجانية" (contract 6.11; decisions ق-11.2 to ق-11.6, ق-11.24,
// ق-11.27 to ق-11.29): the pools, the uploads with their look first, the numbers and the winners' log.

import { DEFAULT_DL_NOTE, DEFAULT_NOTE } from '../../src/cards/treasure.js';
import { Writable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { UPLOAD_BODY_MAX } from '../../src/cards/admin.js';
import { claimCard } from '../../src/cards/claim.js';
import { UPLOAD_MAX_CARDS } from '../../src/cards/codes.js';
import { POOL_NAME_MAX, TEXT_MAX } from '../../src/cards/store.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';

// 2026-12-07 18:00 in Yemen
const NOW = Date.parse('2026-12-07T15:00:00Z');
const S = Math.floor(NOW / 1000);
const PW = 'كلمة-سر-طويلة 2026';

let db: Db;
let app: ReturnType<typeof buildApp>;
let cookie: string;
let logged: string;

beforeEach(async () => {
  db = openDatabase(':memory:');
  migrate(db);
  setPassword(db, 'fares', PW, NOW);
  logged = '';
  const stream = new Writable({ write: (chunk: Buffer, _enc, done) => ((logged += chunk.toString()), done()) });
  app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => NOW }, stream: { now: () => NOW }, logger: { level: 'debug', stream } });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
});
afterEach(async () => {
  await app.close();
  db.close();
});

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const call = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = { cookie, 'x-sa7-admin': '1' }, remoteAddress = '127.0.0.1') => {
  const r = await app.inject({ method, url, remoteAddress, headers, ...(payload === undefined ? {} : { payload: payload as object }) });
  return { status: r.statusCode, body: (r.body ? JSON.parse(r.body) : null) as Json };
};
const pool = async (name: string): Promise<number> => (await call('POST', '/api/admin/cards/pools', { name })).body.id as number;
const up = (poolId: number, text: string, extra: Json = {}) => call('POST', '/api/admin/cards/upload', { poolId, text, commit: true, ...extra });
const who = (n: number) => ({ ip: `10.9.${n}.3`, deviceId: `device${String(n).padStart(16, '0')}`, device: 'android' as const });
const enable = () => db.prepare("INSERT INTO settings (key, value) VALUES ('cards.enabled', 'true')").run();

describe('who may reach the cards', () => {
  it('nobody without a session, nobody from outside the server, and no change without the header', async () => {
    for (const [m, url] of [['GET', '/api/admin/cards'], ['GET', '/api/admin/cards/batches'], ['GET', '/api/admin/cards/wins']] as const) expect((await call(m, url, undefined, {})).status, url).toBe(401);
    expect((await call('GET', '/api/admin/cards', undefined, { cookie }, '10.9.67.3')).status).toBe(403);
    for (const [m, url] of [['POST', '/api/admin/cards/pools'], ['POST', '/api/admin/cards/upload'], ['POST', '/api/admin/cards/find'], ['PUT', '/api/admin/cards/pools/order'], ['PUT', '/api/admin/cards/pools/1'], ['DELETE', '/api/admin/cards/pools/1'], ['DELETE', '/api/admin/cards/batches/1/available']] as const) {
      expect((await call(m, url, {}, { cookie })).status, `${m} ${url} without X-Sa7-Admin`).toBe(403);
      expect((await call(m, url, {}, { 'x-sa7-admin': '1' })).status, `${m} ${url} without a session`).toBe(401);
    }
    expect(db.prepare('SELECT COUNT(*) AS n FROM card_pools').get()).toEqual({ n: 0 });
  });
});

describe('the first tab', () => {
  it('a new server: nothing, the switch off, the settings at their defaults', async () => {
    const r = await call('GET', '/api/admin/cards');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      today: '2026-12-07',
      totals: { available: 0, reserved: 0, wonToday: 0, wonTotal: 0 },
      pools: [],
      settings: { enabled: false, dailyCap: 0, repeatBlock: true, repeatDays: 7, repeatBy: 'either' },
      // T129.3: the lucky hour, off, with no pool, as it would run at 21:00 Yemen time
      lucky: {
        settings: { enabled: false, start: '21:00', count: 20, minutes: 60, poolId: null },
        pool: null,
        problem: 'system_off',
        state: { status: 'hidden', now: '2026-12-07T15:00:00Z' },
        window: { startAt: '2026-12-07T18:00:00Z', endAt: '2026-12-07T19:00:00Z', open: false },
      },
      // T129.4: the hidden treasure, off, with no pool
      treasure: {
        settings: { enabled: false, seconds: 120, chance: 20, daily: 0, poolId: null, dlBlock: true, dlGb: 2, dlHours: 24, note: DEFAULT_NOTE, dlNote: DEFAULT_DL_NOTE },
        pool: null,
        problem: 'system_off',
        givenToday: 0,
        stopped: null,
        // T130.1: who is left out now for downloading
        excluded: { devices: 0, addresses: 0 },
      },
      predict: { enabled: false, note: 'توقّع نتيجة المباراة قبل صافرة البداية، وقد تربح كرتاً مجانياً. بالتوفيق!', problem: 'system_off', open: 0, waiting: 0, winnersHours: 24 },
      // T141.2: the raffle
      raffle: { enabled: false, winnersHours: 24, repeatDays: 3, problem: 'system_off', open: 0, waiting: 0, soon: 0, daily: 0, skipped: 0 },
    });
  });

  it('the settings are saved like every other setting, and read back here', async () => {
    const r = await call('PUT', '/api/admin/settings', { changes: { 'cards.enabled': true, 'cards.daily_cap': 40, 'cards.repeat_days': 3, 'cards.repeat_by': 'device', 'cards.repeat_block': false } });
    expect(r.status).toBe(200);
    expect((await call('GET', '/api/admin/cards')).body.settings).toEqual({ enabled: true, dailyCap: 40, repeatBlock: false, repeatDays: 3, repeatBy: 'device' });
    expect(db.prepare("SELECT key FROM settings_audit WHERE key LIKE 'cards.%' ORDER BY key").all().map((x) => (x as { key: string }).key)).toEqual(['cards.daily_cap', 'cards.enabled', 'cards.repeat_block', 'cards.repeat_by', 'cards.repeat_days']);
    for (const bad of [{ 'cards.repeat_by': 'ip' }, { 'cards.repeat_days': 0 }, { 'cards.repeat_days': 366 }, { 'cards.daily_cap': -1 }, { 'cards.daily_cap': 100001 }, { 'cards.enabled': 'yes' }]) {
      expect((await call('PUT', '/api/admin/settings', { changes: bad })).status, JSON.stringify(bad)).toBe(422);
    }
  });

  it('counts what is free in the pools in use, what is held for matches, what went today and in all', async () => {
    const a = await pool('عادي 200');
    const b = await pool('مميز 500');
    const frozen = await pool('قديمة');
    await up(a, 'A1001\nA1002\nA1003\nA1004\nA1005');
    await up(b, 'B2001\nB2002');
    await up(frozen, 'F3001\nF3002\nF3003');
    await call('PUT', `/api/admin/cards/pools/${frozen}`, { archived: true });
    enable();
    // one card yesterday, two today (one of them late in the evening: still today in Yemen)
    claimCard(db, { method: 'lucky', poolId: a, who: who(1), nowS: S - 86_400 });
    claimCard(db, { method: 'lucky', poolId: a, who: who(2), nowS: S - 3600 });
    claimCard(db, { method: 'treasure', poolId: b, who: who(3), nowS: S });
    // held for a match from pool a, and a match's own card
    db.prepare("UPDATE cards SET status = 'reserved', round_id = 7 WHERE code = 'A1005'").run();
    const own = db.prepare('INSERT INTO card_batches (round_id, lines, added, duplicates, invalid, created_at) VALUES (7, 1, 1, 0, 0, 1) RETURNING id').get() as { id: number };
    db.prepare("INSERT INTO cards (code, round_id, batch_id) VALUES ('M7001', 7, ?)").run(own.id);
    // another of the match's own cards, given to its winner yesterday: neither held nor free any more
    const given = db.prepare("INSERT INTO cards (code, round_id, batch_id, status) VALUES ('M7002', 7, ?, 'won') RETURNING id").get(own.id) as { id: number };
    db.prepare("INSERT INTO card_wins (card_id, method, round_id, ip, device, day, won_at) VALUES (?, 'prediction', 7, '10.9.9.3', 'ios', '2026-12-06', ?)").run(given.id, S - 86_400);

    const r = (await call('GET', '/api/admin/cards')).body;
    expect(r.totals).toEqual({ available: 3, reserved: 2, wonToday: 2, wonTotal: 4 });
    expect(r.pools.map((p: Json) => [p.name, p.archived, p.available, p.reserved, p.won])).toEqual([
      ['عادي 200', false, 2, 1, 2],
      ['مميز 500', false, 1, 0, 1],
      ['قديمة', true, 3, 0, 0],
    ]);
  });
});

describe('the pools', () => {
  it('are created in order, with a tidy name that no other pool has', async () => {
    const a = await call('POST', '/api/admin/cards/pools', { name: '  عادي   200 ' });
    expect(a.status).toBe(201);
    expect(a.body).toEqual({ id: 1, name: 'عادي 200', sortOrder: 1, archived: false, available: 0, reserved: 0, won: 0, createdAt: S });
    expect([POOL_NAME_MAX, TEXT_MAX]).toEqual([60, 1_000_000]);
    expect((await call('POST', '/api/admin/cards/pools', { name: 'VIP 500' })).body).toMatchObject({ id: 2, sortOrder: 2 });
    for (const [name, why] of [['عادي 200', 'the same name'], ['vip 500', 'the same name in another case'], ['', 'empty'], ['   ', 'spaces only'], ['م'.repeat(POOL_NAME_MAX + 1), 'too long'], ['a\u0007b', 'a control character']] as const) {
      const r = await call('POST', '/api/admin/cards/pools', { name });
      expect(r.status, why).toBe(422);
      expect(Object.keys(r.body.error.details), why).toEqual(['name']);
    }
    expect((await call('POST', '/api/admin/cards/pools', { name: 'م'.repeat(POOL_NAME_MAX) })).status).toBe(201);
    expect((await call('POST', '/api/admin/cards/pools', { name: 'x', archived: true })).status).toBe(422);
    expect((await call('POST', '/api/admin/cards/pools', {})).status).toBe(422);
    expect((await call('GET', '/api/admin/cards')).body.pools.map((p: Json) => p.name)).toEqual(['عادي 200', 'VIP 500', 'م'.repeat(POOL_NAME_MAX)]);
  });

  it('are renamed, archived and brought back; the archived ones are listed last', async () => {
    const a = await pool('عادي 200');
    const b = await pool('مميز 500');
    expect((await call('PUT', `/api/admin/cards/pools/${a}`, { name: 'عادي 250' })).body).toMatchObject({ id: a, name: 'عادي 250', archived: false });
    // its own name again (in another case) is no clash; another pool's name is
    expect((await call('PUT', `/api/admin/cards/pools/${a}`, { name: 'عادي 250' })).status).toBe(200);
    expect((await call('PUT', `/api/admin/cards/pools/${a}`, { name: 'مميز 500' })).status).toBe(422);
    expect((await call('PUT', `/api/admin/cards/pools/${a}`, { archived: true })).body).toMatchObject({ name: 'عادي 250', archived: true });
    expect((await call('GET', '/api/admin/cards')).body.pools.map((p: Json) => p.id)).toEqual([b, a]);
    // a change of name alone keeps it archived
    expect((await call('PUT', `/api/admin/cards/pools/${a}`, { name: 'عادي' })).body).toMatchObject({ name: 'عادي', archived: true });
    expect((await call('PUT', `/api/admin/cards/pools/${a}`, { archived: false })).body.archived).toBe(false);
    expect((await call('PUT', `/api/admin/cards/pools/${a}`, { sortOrder: 5 })).status).toBe(422);
    expect((await call('PUT', '/api/admin/cards/pools/99', { name: 'x' })).status).toBe(404);
    expect((await call('PUT', '/api/admin/cards/pools/abc', { name: 'x' })).status).toBe(404);
    // a number written another way is not that pool
    for (const odd of ['0x1', '1e0', '1.0', '%201']) expect((await call('PUT', `/api/admin/cards/pools/${odd}`, { name: 'x' })).status, odd).toBe(404);
    expect((await call('GET', '/api/admin/cards')).body.pools.find((p: Json) => p.id === a).name).toBe('عادي');
  });

  it('are put in the order given: every pool, each once', async () => {
    const [a, b, c] = [await pool('a'), await pool('b'), await pool('c')];
    const r = await call('PUT', '/api/admin/cards/pools/order', { ids: [c, a, b] });
    expect(r.body.items.map((p: Json) => [p.id, p.sortOrder])).toEqual([[c, 1], [a, 2], [b, 3]]);
    for (const ids of [[c, a], [c, a, b, 99], [c, a, a], [c, a, 99], 'x']) expect((await call('PUT', '/api/admin/cards/pools/order', { ids })).status, JSON.stringify(ids)).toBe(422);
    expect((await call('GET', '/api/admin/cards')).body.pools.map((p: Json) => p.id)).toEqual([c, a, b]);
    // a new pool goes last
    expect((await call('POST', '/api/admin/cards/pools', { name: 'd' })).body.sortOrder).toBe(4);
  });

  it('are deleted only while nothing was ever uploaded to them', async () => {
    const a = await pool('a');
    const b = await pool('b');
    expect((await call('DELETE', `/api/admin/cards/pools/${a}`)).status).toBe(204);
    expect((await call('DELETE', `/api/admin/cards/pools/${a}`)).status).toBe(404);
    const batch = (await up(b, 'B1001\nB1002')).body.batch.id as number;
    // even once its free cards were taken back, its history stays: archive instead
    await call('DELETE', `/api/admin/cards/batches/${batch}/available`);
    const r = await call('DELETE', `/api/admin/cards/pools/${b}`);
    expect([r.status, r.body.error.code]).toEqual([409, 'CONFLICT']);
    expect(r.body.error.message).toContain('أرشفها');
    expect((await call('GET', '/api/admin/cards')).body.pools.map((p: Json) => p.id)).toEqual([b]);
  });
});

describe('an upload', () => {
  it('is looked at first: what is new, what repeats, what is not a card; nothing is saved by the look', async () => {
    const a = await pool('عادي 200');
    await up(a, '1111\n2222');
    const r = await call('POST', '/api/admin/cards/upload', { poolId: a, text: '\uFEFF2222\r\n3333\r\n\r\n3333\r\nuser pass\r\n4444\r\n1111\r\nab\r\n', commit: false });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      committed: false,
      lines: 7,
      fresh: 2,
      duplicates: { inFile: 1, existing: 2, samples: ['2222', '1111'] },
      invalid: { count: 2, samples: [{ line: 5, text: 'user pass' }, { line: 8, text: 'ab' }] },
      batch: null,
    });
    expect(db.prepare('SELECT COUNT(*) AS n FROM cards').get()).toEqual({ n: 2 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM card_batches').get()).toEqual({ n: 1 });
  });

  it('saves the new cards into the pool in the order of the file, with the batch and who uploaded it', async () => {
    const a = await pool('عادي 200');
    const r = await up(a, '5001\n5002\n5002\nnot a card\n5003', { label: '  كرت 200   ريال ', fileName: 'cards-dec.txt' });
    expect(r.status).toBe(201);
    expect(r.body).toMatchObject({ committed: true, lines: 5, fresh: 3, duplicates: { inFile: 1, existing: 0, samples: [] }, invalid: { count: 1 } });
    expect(r.body.batch).toEqual({
      id: 1, pool: { id: a, name: 'عادي 200' }, roundId: null, raffleRoundId: null, label: 'كرت 200 ريال', fileName: 'cards-dec.txt', lines: 5, added: 3, duplicates: 1, invalid: 1,
      createdAt: S, createdBy: 'fares', available: 3, reserved: 0, won: 0, removed: 0,
    });
    expect(db.prepare('SELECT code, pool_id, round_id, batch_id, status FROM cards ORDER BY id').all()).toEqual([
      { code: '5001', pool_id: a, round_id: null, batch_id: 1, status: 'available' },
      { code: '5002', pool_id: a, round_id: null, batch_id: 1, status: 'available' },
      { code: '5003', pool_id: a, round_id: null, batch_id: 1, status: 'available' },
    ]);
  });

  it('never takes a card twice: not in the same pool, not in another, not after it was given out, not while held for a match', async () => {
    const a = await pool('عادي 200');
    const b = await pool('مميز 500');
    await up(a, 'X10\nX11\nX12\nX13');
    enable();
    expect(claimCard(db, { method: 'lucky', poolId: a, who: who(1), nowS: S })).toMatchObject({ ok: true, win: { code: 'X10' } });
    db.prepare("UPDATE cards SET status = 'reserved', round_id = 7 WHERE code = 'X11'").run();
    const own = db.prepare('INSERT INTO card_batches (round_id, lines, added, duplicates, invalid, created_at) VALUES (7, 1, 1, 0, 0, 1) RETURNING id').get() as { id: number };
    db.prepare("INSERT INTO cards (code, round_id, batch_id) VALUES ('M77', 7, ?)").run(own.id);

    const again = await up(b, 'X10\nX11\nX12\nM77\nX14');
    expect(again.status).toBe(201);
    expect(again.body).toMatchObject({ fresh: 1, duplicates: { inFile: 0, existing: 4, samples: ['X10', 'X11', 'X12', 'M77'] } });
    expect(again.body.batch).toMatchObject({ pool: { id: b }, added: 1, duplicates: 4 });
    expect(db.prepare("SELECT pool_id FROM cards WHERE code = 'X12'").get()).toEqual({ pool_id: a });
    // nothing new at all: refused, and no empty batch is left behind
    const none = await up(b, 'X10\nX14\nx y');
    expect(none.status).toBe(422);
    expect(none.body.error.details).toEqual({ text: 'no new card' });
    expect(none.body.error.message).toContain('رُفع من قبل');
    expect(db.prepare('SELECT COUNT(*) AS n FROM card_batches WHERE pool_id = ?').get(b)).toEqual({ n: 1 });
    // letters are told apart by their case: "x14" is another card
    expect((await up(b, 'x14')).body.fresh).toBe(1);
  });

  it('shows only the first cards that were there already, and counts them all', async () => {
    const a = await pool('a');
    const text = Array.from({ length: 30 }, (_, i) => `D${1000 + i}`).join('\n');
    await up(a, text);
    const r = await call('POST', '/api/admin/cards/upload', { poolId: a, text, commit: false });
    expect([r.body.fresh, r.body.duplicates.existing, r.body.duplicates.samples.length]).toEqual([0, 30, 10]);
    expect(r.body.duplicates.samples[9]).toBe('D1009');
  });

  it('is refused whole when something is wrong with it', async () => {
    const a = await pool('a');
    const archived = await pool('b');
    await call('PUT', `/api/admin/cards/pools/${archived}`, { archived: true });
    const post = (body: Json) => call('POST', '/api/admin/cards/upload', body);
    const cases: [Json, string[]][] = [
      [{ poolId: a, text: '', commit: true }, ['text']],
      [{ poolId: a, text: ' \n \r\n', commit: false }, ['text']],
      [{ poolId: 99, text: '1234', commit: true }, ['poolId']],
      [{ poolId: archived, text: '1234', commit: true }, ['poolId']],
      [{ poolId: archived, text: '1234', commit: false }, ['poolId']],
      [{ poolId: a, text: '1234' }, ['commit']],
      [{ text: '1234', commit: true }, ['poolId']],
      [{ poolId: a, text: '1234', commit: true, pool: 'x' }, ['body']],
      [{ poolId: a, text: '1234', commit: true, label: 'و'.repeat(121) }, ['label']],
      [{ poolId: a, text: '1234', commit: true, fileName: 'f'.repeat(201) }, ['fileName']],
      [{ poolId: a, text: '1234', commit: true, label: 'a\u0007b', fileName: 'c\u0007d' }, ['label', 'fileName']],
      [{ poolId: a, text: Array.from({ length: UPLOAD_MAX_CARDS + 1 }, (_, i) => `T${10_000 + i}`).join('\n'), commit: true }, ['text']],
      [{ poolId: a, text: 'x'.repeat(TEXT_MAX + 1), commit: false }, ['text']],
    ];
    for (const [body, keys] of cases) {
      const r = await post(body);
      expect(r.status, JSON.stringify(body).slice(0, 80)).toBe(422);
      expect(Object.keys(r.body.error.details), JSON.stringify(body).slice(0, 80)).toEqual(keys);
    }
    expect(db.prepare('SELECT COUNT(*) AS n FROM cards').get()).toEqual({ n: 0 });
    // the longest label and file name, an empty label, and the most cards one upload may hold
    expect((await post({ poolId: a, text: '1234', commit: true, label: 'و'.repeat(120), fileName: 'f'.repeat(200) })).status).toBe(201);
    expect((await post({ poolId: a, text: '1235', commit: true, label: '   ', fileName: null })).body.batch).toMatchObject({ label: null, fileName: null });
    const most = await post({ poolId: a, text: Array.from({ length: UPLOAD_MAX_CARDS }, (_, i) => `T${10_000 + i}`).join('\n'), commit: true });
    expect([most.status, most.body.fresh]).toEqual([201, UPLOAD_MAX_CARDS]);
  });

  it('may be as large as nginx lets through, while every other route keeps the small limit', async () => {
    const a = await pool('a');
    // 20,000 cards of 40 characters: about 820 KB, far above the 64 KB of the other routes
    const text = Array.from({ length: 20_000 }, (_, i) => `${String(i).padStart(8, '0')}${'k'.repeat(32)}`).join('\n');
    expect(text.length).toBeGreaterThan(800_000);
    const r = await call('POST', '/api/admin/cards/upload', { poolId: a, text, commit: false });
    expect([r.status, r.body.fresh]).toEqual([200, 20_000]);
    expect(UPLOAD_BODY_MAX).toBeLessThanOrEqual(1024 * 1024 + 48 * 1024);
    const big = await app.inject({ method: 'POST', url: '/api/admin/cards/upload', remoteAddress: '127.0.0.1', headers: { cookie, 'x-sa7-admin': '1', 'content-type': 'application/json' }, payload: JSON.stringify({ poolId: a, text: 'x'.repeat(UPLOAD_BODY_MAX), commit: false }) });
    expect(big.statusCode).toBe(413);
    const other = await app.inject({ method: 'POST', url: '/api/admin/cards/find', remoteAddress: '127.0.0.1', headers: { cookie, 'x-sa7-admin': '1', 'content-type': 'application/json' }, payload: JSON.stringify({ code: 'x'.repeat(70_000) }) });
    expect(other.statusCode).toBe(413);
  });

  it('never writes a card number in the log', async () => {
    const a = await pool('a');
    await up(a, 'SECRET-771\nSECRET-772\nSECRET-772');
    await call('POST', '/api/admin/cards/find', { code: 'SECRET-771' });
    await call('GET', '/api/admin/cards/wins');
    expect(logged).toContain('cards uploaded');
    expect(logged).toMatch(/"admin":"fares","batch":1,"pool":1,"added":2,"duplicates":1,"invalid":0/);
    expect(logged).not.toContain('SECRET');
  });
});

describe('the uploads', () => {
  it('are listed newest first, of one pool or of all, with where their cards stand now', async () => {
    const a = await pool('عادي 200');
    const b = await pool('مميز 500');
    await up(a, 'A1001\nA1002\nA1003', { label: 'الأولى' });
    await up(b, 'B2001');
    await up(a, 'A1004\nA1001', { label: 'الثانية' });
    enable();
    claimCard(db, { method: 'lucky', poolId: a, who: who(1), nowS: S });
    db.prepare("UPDATE cards SET status = 'reserved', round_id = 7 WHERE code = 'A1002'").run();
    const all = (await call('GET', '/api/admin/cards/batches')).body;
    expect(all.items.map((x: Json) => [x.id, x.pool.name, x.label, x.added, x.duplicates, x.available, x.reserved, x.won, x.removed])).toEqual([
      [3, 'عادي 200', 'الثانية', 1, 1, 1, 0, 0, 0],
      [2, 'مميز 500', null, 1, 0, 1, 0, 0, 0],
      [1, 'عادي 200', 'الأولى', 3, 0, 1, 1, 1, 0],
    ]);
    expect(all.pools.map((p: Json) => p.name)).toEqual(['عادي 200', 'مميز 500']);
    expect((await call('GET', `/api/admin/cards/batches?pool=${b}`)).body.items.map((x: Json) => x.id)).toEqual([2]);
    expect((await call('GET', `/api/admin/cards/batches?pool=${a}`)).body.items.map((x: Json) => x.id)).toEqual([3, 1]);
    expect((await call('GET', '/api/admin/cards/batches?pool=99')).body.items).toEqual([]);
    expect((await call('GET', '/api/admin/cards/batches?pool=abc')).status).toBe(422);
  });

  it('a wrong upload is taken back: its free cards leave, what was given out or held stays, and the numbers may be uploaded again', async () => {
    const a = await pool('عادي 200');
    const first = (await up(a, 'A1001\nA1002\nA1003\nA1004')).body.batch.id as number;
    const second = (await up(a, 'A2001')).body.batch.id as number;
    enable();
    claimCard(db, { method: 'lucky', poolId: a, who: who(1), nowS: S });
    db.prepare("UPDATE cards SET status = 'reserved', round_id = 7 WHERE code = 'A1002'").run();
    const r = await call('DELETE', `/api/admin/cards/batches/${first}/available`);
    expect(r.status).toBe(200);
    expect(r.body.removed).toBe(2);
    expect(r.body.batch).toMatchObject({ id: first, added: 4, available: 0, reserved: 1, won: 1, removed: 2 });
    expect(db.prepare('SELECT code, status FROM cards ORDER BY id').all()).toEqual([{ code: 'A1001', status: 'won' }, { code: 'A1002', status: 'reserved' }, { code: 'A2001', status: 'available' }]);
    expect((await call('DELETE', `/api/admin/cards/batches/${first}/available`)).body.removed).toBe(0);
    // the two that left may come again; the two that stayed may not
    expect((await up(a, 'A1001\nA1002\nA1003\nA1004')).body).toMatchObject({ fresh: 2, duplicates: { existing: 2, samples: ['A1001', 'A1002'] } });
    expect((await call('DELETE', '/api/admin/cards/batches/99/available')).status).toBe(404);
    expect((await call('DELETE', '/api/admin/cards/batches/x/available')).status).toBe(404);
    // a match's own cards are not taken back from here
    const own = db.prepare('INSERT INTO card_batches (round_id, lines, added, duplicates, invalid, created_at) VALUES (7, 1, 1, 0, 0, 1) RETURNING id').get() as { id: number };
    db.prepare("INSERT INTO cards (code, round_id, batch_id) VALUES ('M7001', 7, ?)").run(own.id);
    expect((await call('DELETE', `/api/admin/cards/batches/${own.id}/available`)).status).toBe(409);
    expect(db.prepare("SELECT COUNT(*) AS n FROM cards WHERE code = 'M7001'").get()).toEqual({ n: 1 });
    expect(second).toBe(2);
  });
});

describe('the winners', () => {
  async function winners(): Promise<{ a: number; b: number }> {
    const a = await pool('عادي 200');
    const b = await pool('مميز 500');
    await up(a, 'A1001\nA1002\nA1003');
    await up(b, 'B2001\nB2002');
    enable();
    claimCard(db, { method: 'lucky', poolId: a, who: who(1), nowS: S - 86_400 });
    claimCard(db, { method: 'treasure', poolId: b, who: who(2), nowS: S - 60 });
    claimCard(db, { method: 'lucky', poolId: a, who: { ...who(3), deviceId: null, device: 'ios' }, nowS: S });
    // a prediction's card, from a match's own cards
    db.raw.exec("INSERT INTO prediction_rounds (id, provider, provider_match_id, competition, home, away, kickoff_at, kind, winners, status, home_score, away_score, closed_at, created_at) VALUES (7, 'manual', 'm7', 'ودية', 'الهلال', 'النصر', 1, 'score', 1, 'settled', 1, 0, 2, 1)");
    const own = db.prepare('INSERT INTO card_batches (round_id, lines, added, duplicates, invalid, created_at) VALUES (7, 1, 1, 0, 0, 1) RETURNING id').get() as { id: number };
    const c = db.prepare("INSERT INTO cards (code, round_id, batch_id, status) VALUES ('M7001', 7, ?, 'won') RETURNING id").get(own.id) as { id: number };
    db.prepare("INSERT INTO card_wins (card_id, method, round_id, ip, device_id, device, day, won_at) VALUES (?, 'prediction', 7, '10.9.2.3', ?, 'android', '2026-12-07', ?)").run(c.id, who(2).deviceId, S - 30);
    return { a, b };
  }

  it('are listed newest first: the card, its pool, how it was won, when, the address and the device', async () => {
    const { a, b } = await winners();
    const r = (await call('GET', '/api/admin/cards/wins')).body;
    expect([r.total, r.offset, r.limit]).toEqual([4, 0, 50]);
    expect(r.items).toEqual([
      { id: 3, code: 'A1002', pool: { id: a, name: 'عادي 200' }, method: 'lucky', roundId: null, match: null, raffle: null, raffleRoundId: null, ip: '10.9.3.3', device: 'ios', deviceTag: null, wonAt: S },
      { id: 4, code: 'M7001', pool: null, method: 'prediction', roundId: 7, match: 'الهلال × النصر', raffle: null, raffleRoundId: null, ip: '10.9.2.3', device: 'android', deviceTag: 'device', wonAt: S - 30 },
      { id: 2, code: 'B2001', pool: { id: b, name: 'مميز 500' }, method: 'treasure', roundId: null, match: null, raffle: null, raffleRoundId: null, ip: '10.9.2.3', device: 'android', deviceTag: 'device', wonAt: S - 60 },
      { id: 1, code: 'A1001', pool: { id: a, name: 'عادي 200' }, method: 'lucky', roundId: null, match: null, raffle: null, raffleRoundId: null, ip: '10.9.1.3', device: 'android', deviceTag: 'device', wonAt: S - 86_400 },
    ]);
  });

  it('are filtered by day, method, pool and address, together or apart, a page at a time', async () => {
    const { a, b } = await winners();
    const ids = async (q: string) => (await call('GET', `/api/admin/cards/wins?${q}`)).body.items.map((w: Json) => w.id);
    expect(await ids('day=2026-12-07')).toEqual([3, 4, 2]);
    expect(await ids('day=2026-12-06')).toEqual([1]);
    expect(await ids('method=lucky')).toEqual([3, 1]);
    expect(await ids('method=prediction')).toEqual([4]);
    expect(await ids(`pool=${a}`)).toEqual([3, 1]);
    expect(await ids(`pool=${b}`)).toEqual([2]);
    expect(await ids('ip=10.9.2.3')).toEqual([4, 2]);
    expect(await ids(`day=2026-12-07&method=lucky&pool=${a}&ip=10.9.3.3`)).toEqual([3]);
    expect(await ids('day=2026-12-07&method=lucky&ip=10.9.1.3')).toEqual([]);
    const page = (await call('GET', '/api/admin/cards/wins?limit=2&offset=1')).body;
    expect([page.items.map((w: Json) => w.id), page.total, page.offset, page.limit]).toEqual([[4, 2], 4, 1, 2]);
    expect((await call('GET', '/api/admin/cards/wins?limit=5000')).body.limit).toBe(200);
    expect((await call('GET', '/api/admin/cards/wins?method=treasure&limit=1')).body.total).toBe(1);
  });

  it('a filter that is not one is refused, and so is a card number in the address', async () => {
    await winners();
    for (const q of ['day=7-12-2026', 'day=today', 'method=gift', 'pool=abc', 'ip=10.9.2.3%20OR%201', 'ip=x', 'offset=-1', 'offset=1.5', 'limit=0', 'limit=abc', 'code=A1001', 'q=A1001']) {
      expect((await call('GET', `/api/admin/cards/wins?${q}`)).status, q).toBe(422);
    }
  });

  it('"where is this card": its pool, its upload, whether it was given and to whom', async () => {
    const { a } = await winners();
    const find = (code: unknown) => call('POST', '/api/admin/cards/find', { code });
    expect((await find(' A1001 ')).body).toEqual({
      code: 'A1001', status: 'won', pool: { id: a, name: 'عادي 200' }, roundId: null, match: null, raffle: null, raffleRoundId: null, batch: { id: 1, label: null, fileName: null, createdAt: S },
      win: { id: 1, code: 'A1001', pool: { id: a, name: 'عادي 200' }, method: 'lucky', roundId: null, match: null, raffle: null, raffleRoundId: null, ip: '10.9.1.3', device: 'android', deviceTag: 'device', wonAt: S - 86_400 },
    });
    expect((await find('A1003')).body).toMatchObject({ code: 'A1003', status: 'available', win: null });
    expect((await find('M7001')).body).toMatchObject({ status: 'won', pool: null, roundId: 7, win: { method: 'prediction' } });
    const none = await find('NOPE-1');
    expect([none.status, none.body.error.message]).toEqual([404, 'هذا الكرت لم يُرفع إلى البوابة.']);
    // a card is told from another by its exact letters
    expect((await find('a1001')).status).toBe(404);
    for (const bad of ['', 'a b', 'x'.repeat(65), 12345]) expect((await find(bad)).status, String(bad)).toBe(422);
    expect((await call('POST', '/api/admin/cards/find', { code: 'A1001', more: 1 })).status).toBe(422);
  });
});

describe('the match prediction', () => {
  const KICK = S + 3600;
  beforeEach(async () => {
    db.raw.exec("INSERT INTO competitions (id, provider, provider_code, name, enabled) VALUES (900, 'football-data', 'TST', 'دوري التجربة', 1)");
    db.prepare("INSERT INTO matches (id, provider, provider_match_id, competition_id, home, away, kickoff_at, status) VALUES (1, 'football-data', 'fd-1', 900, 'الهلال', 'النصر', ?, 'scheduled')").run(KICK);
    db.prepare("INSERT INTO matches (id, provider, provider_match_id, competition_id, home, away, kickoff_at, status) VALUES (2, 'football-data', 'fd-2', 900, 'الأهلي', 'الاتحاد', ?, 'scheduled')").run(S - 7200);
    await up(await pool('عادي 200'), 'C-1\nC-2\nC-3');
  });

  it('every route behind the guard', async () => {
    expect((await call('GET', '/api/admin/cards/rounds', undefined, {})).status).toBe(401);
    for (const url of ['/api/admin/cards/rounds', '/api/admin/cards/rounds/1/cards', '/api/admin/cards/rounds/1/preview', '/api/admin/cards/rounds/1/settle', '/api/admin/cards/rounds/1/cancel', '/api/admin/cards/rounds/1/leftover']) {
      expect((await call('POST', url, {}, { cookie })).status, `${url} without X-Sa7-Admin`).toBe(403);
      expect((await call('POST', url, {}, { 'x-sa7-admin': '1' })).status, `${url} without a session`).toBe(401);
    }
    expect((await call('PUT', '/api/admin/cards/rounds/1', {}, { cookie })).status).toBe(403);
    expect((await call('PUT', '/api/admin/cards/rounds/1', {}, { 'x-sa7-admin': '1' })).status).toBe(401);
    // T134
    expect((await call('GET', '/api/admin/cards/rounds/1/predictions', undefined, {})).status).toBe(401);
    expect((await call('PUT', '/api/admin/cards/predictions/1', {}, { cookie })).status).toBe(403);
    expect((await call('PUT', '/api/admin/cards/predictions/1', {}, { 'x-sa7-admin': '1' })).status).toBe(401);
  });

  it('T134: a prize\'s predictions with their names; a name corrected or hidden; the winners\' time; no name in the log', async () => {
    await call('POST', '/api/admin/cards/rounds', { matchId: 1, kind: 'score', poolId: 1, winners: 1, commit: true });
    db.prepare("INSERT INTO predictions (round_id, ip, device_id, device, home, away, outcome, predicted_at, predictor_name) VALUES (1, '10.9.1.3', NULL, 'android', 1, 0, 'home', ?, 'اسم سيئ')").run(S);
    const list = await call('GET', '/api/admin/cards/rounds/1/predictions');
    expect(list).toEqual({ status: 200, body: { total: 1, items: [expect.objectContaining({ predictionId: 1, name: 'اسم سيئ', shownName: null, hidden: false, late: false, won: false })] } });
    expect((await call('GET', '/api/admin/cards/rounds/9/predictions')).status).toBe(404);
    const fixed = await call('PUT', '/api/admin/cards/predictions/1', { shownName: 'مشترك', hidden: true });
    expect(fixed).toEqual({ status: 200, body: { predictionId: 1, name: 'اسم سيئ', shownName: 'مشترك', hidden: true } });
    expect((await call('PUT', '/api/admin/cards/predictions/1', { shownName: 'x' })).status).toBe(422);
    expect((await call('PUT', '/api/admin/cards/predictions/9', { hidden: true })).status).toBe(404);
    expect((await call('PUT', '/api/admin/cards/predictions/abc', { hidden: true })).status).toBe(404);
    // before the result: no winners' time
    expect((await call('PUT', '/api/admin/cards/rounds/1', { winnersHours: 5 })).status).toBe(409);
    expect(logged).toContain('prediction name changed');
    expect(logged).not.toContain('مشترك');
    expect(logged).not.toContain('اسم سيئ');
  });

  it('open, look, change, preview, approve: the answers and their codes; the log without a card', async () => {
    const list = await call('GET', '/api/admin/cards/rounds');
    expect(list.body).toEqual({ rounds: [], upcoming: [{ matchId: 1, competition: 'دوري التجربة', home: 'الهلال', away: 'النصر', kickoff: new Date(KICK * 1000).toISOString().replace('.000Z', 'Z'), hidden: false, rounds: { score: null, outcome: null } }] });
    const looked = await call('POST', '/api/admin/cards/rounds', { matchId: 1, kind: 'score', poolId: 1, winners: 2, commit: false });
    expect(looked).toEqual({ status: 200, body: { committed: false, look: { available: 3 }, round: null } });
    const made = await call('POST', '/api/admin/cards/rounds', { matchId: 1, kind: 'score', poolId: 1, winners: 2, commit: true });
    expect(made.status).toBe(201);
    expect(made.body.round).toMatchObject({ id: 1, state: 'open', winners: 2, draw: 'lottery', pool: { id: 1, name: 'عادي 200' }, createdBy: 'fares' });
    expect((await call('POST', '/api/admin/cards/rounds', { matchId: 2, kind: 'score', poolId: 1, winners: 1, commit: true })).status).toBe(409);
    expect((await call('POST', '/api/admin/cards/rounds', { matchId: 1, kind: 'score', commit: true })).status).toBe(422);
    const changed = await call('PUT', '/api/admin/cards/rounds/1', { winners: 3 });
    expect([changed.status, changed.body.winners]).toEqual([200, 3]);
    expect((await call('POST', '/api/admin/cards/rounds/1/cards', { cards: 'X-1', commit: true })).status).toBe(409);
    // T132: the cards each winner takes, through the route; 1 to 10
    expect((await call('PUT', '/api/admin/cards/rounds/1', { perWinner: 11 })).status).toBe(422);
    const per = await call('PUT', '/api/admin/cards/rounds/1', { perWinner: 2, winners: 1 });
    expect([per.status, per.body.winners, per.body.perWinner, per.body.cards.held]).toEqual([200, 1, 2, 2]);
    expect((await call('PUT', '/api/admin/cards/rounds/1', { perWinner: 1, winners: 3 })).body).toMatchObject({ winners: 3, perWinner: 1, cards: { held: 3 } });
    expect((await call('POST', '/api/admin/cards/rounds/1/preview', { home: 1, away: 0 })).body).toEqual({ tiers: [{ roundId: 1, kind: 'score', draw: 'lottery', right: 0, excluded: 0, winners: 0, perWinner: 1, cards: 0, late: 0 }] });
    // the match's text: at any time; the draw: until the first prediction
    const noted = await call('PUT', '/api/admin/cards/rounds/1', { note: 'الجائزة كرت 500', draw: 'first' });
    expect([noted.status, noted.body.note, noted.body.draw]).toEqual([200, 'الجائزة كرت 500', 'first']);
    expect((await call('PUT', '/api/admin/cards/rounds/1', { note: 'ن'.repeat(301) })).status).toBe(422);
    expect((await call('POST', '/api/admin/cards/rounds/1/settle', { home: 1, away: 0 })).status).toBe(409);
    expect((await call('POST', '/api/admin/cards/rounds/1/leftover', { action: 'delete' })).status).toBe(409);
    expect((await call('POST', '/api/admin/cards/rounds/abc/cancel')).status).toBe(404);
    expect((await call('POST', '/api/admin/cards/rounds/77/cancel')).status).toBe(404);
    const cancelled = await call('POST', '/api/admin/cards/rounds/1/cancel');
    expect([cancelled.status, cancelled.body.state, cancelled.body.closedBy]).toEqual([200, 'cancelled', 'fares']);
    // pasted cards, through the large body an upload has
    const many = Array.from({ length: 5000 }, (_, i) => `P-${String(i).padStart(6, '0')}`).join('\n');
    const pastedRound = await call('POST', '/api/admin/cards/rounds', { matchId: 1, kind: 'outcome', cards: many, commit: true });
    expect([pastedRound.status, pastedRound.body.round.winners]).toEqual([201, 5000]);
    // a body past fastify's own 1 MiB but within an upload's limit still reaches the check
    const lines = 'A-1\n'.repeat(209_750);
    const big = await call('POST', '/api/admin/cards/rounds', { matchId: 1, kind: 'outcome', cards: lines, commit: false });
    expect(Buffer.byteLength(JSON.stringify({ matchId: 1, kind: 'outcome', cards: lines, commit: false }))).toBeGreaterThan(1_048_576);
    expect(big.status).toBe(409);
    expect(logged).toContain('prediction round opened');
    expect(logged).toContain('prediction round cancelled');
    expect(logged).not.toMatch(/C-1|P-000000/);
    // the first tab: the prediction's line, the held cards
    expect((await call('GET', '/api/admin/cards')).body.predict).toEqual({ enabled: false, note: 'توقّع نتيجة المباراة قبل صافرة البداية، وقد تربح كرتاً مجانياً. بالتوفيق!', problem: 'system_off', open: 1, waiting: 0, winnersHours: 24 });
    expect((await call('GET', '/api/admin/cards')).body.totals).toMatchObject({ available: 3, reserved: 5000 });
  });
});
