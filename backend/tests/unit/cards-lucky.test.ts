// T129.3 — cards/lucky.ts: the lucky hour's window, what a phone is told, and the draw
// (decisions ق-11.13, ق-11.14, ق-11.35 to ق-11.38).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Person } from '../../src/cards/claim.js';
import { luckyAdmin, luckyDraw, luckyState, luckyWindow, readLuckySettings } from '../../src/cards/lucky.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';

const at = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const iso = (s: number) => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
// 21:00 in Yemen on 7 December is 18:00 UTC
const OPEN = at('2026-12-07T18:00:00Z');
const MIN = 60;
const DAY = 86_400;
const dev = (n: number) => `device${String(n).padStart(16, '0')}`;
const who = (n: number, o: Partial<Person> = {}): Person => ({ ip: `10.9.${n}.3`, deviceId: dev(n), device: 'android', ...o });

let db: Db;
let batchNo = 0;
beforeEach(() => {
  batchNo = 0;
  db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec("INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي 200', 1), (2, 'مميز 500', 1)");
  set('cards.enabled', true);
  set('cards.lucky.enabled', true);
  set('cards.lucky.pool', 1);
  set('cards.lucky.count', 3);
});
afterEach(() => db.close());

function set(key: string, value: unknown): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}
function stock(pool: number, n: number): void {
  const b = db.prepare('INSERT INTO card_batches (pool_id, lines, added, duplicates, invalid, created_at) VALUES (?, ?, ?, 0, 0, 1) RETURNING id').get(pool, n, n) as { id: number };
  batchNo++;
  for (let i = 1; i <= n; i++) db.prepare('INSERT INTO cards (code, pool_id, batch_id) VALUES (?, ?, ?)').run(`L${batchNo}-${String(i).padStart(3, '0')}`, pool, b.id);
}
const state = (nowS: number, p: Person | null = who(1)) => luckyState(db, nowS, p) as Exclude<ReturnType<typeof luckyState>, { status: 'hidden' }>;

describe('the window', () => {
  it('before the opening: today\'s; from the opening for its minutes: open; at its end and after: tomorrow\'s', () => {
    expect(luckyWindow('21:00', 60, OPEN - 1)).toEqual({ startAt: OPEN, endAt: OPEN + 3600, open: false, lastStartAt: OPEN - DAY });
    expect(luckyWindow('21:00', 60, OPEN)).toEqual({ startAt: OPEN, endAt: OPEN + 3600, open: true, lastStartAt: OPEN });
    expect(luckyWindow('21:00', 60, OPEN + 3599)).toMatchObject({ startAt: OPEN, open: true });
    expect(luckyWindow('21:00', 60, OPEN + 3600)).toEqual({ startAt: OPEN + DAY, endAt: OPEN + DAY + 3600, open: false, lastStartAt: OPEN });
    // early in the Yemen morning, the same day's evening is next
    expect(luckyWindow('21:00', 60, at('2026-12-06T21:30:00Z'))).toMatchObject({ startAt: OPEN, open: false });
  });

  it('an hour that opens late runs past midnight into the next day, and still counts as the one that opened', () => {
    const late = at('2026-12-07T20:30:00Z'); // 23:30 in Yemen
    expect(luckyWindow('23:30', 60, late + 40 * 60)).toEqual({ startAt: late, endAt: late + 3600, open: true, lastStartAt: late });
    expect(luckyWindow('23:30', 60, late + 3600)).toEqual({ startAt: late + DAY, endAt: late + DAY + 3600, open: false, lastStartAt: late });
    // a morning hour and the longest one
    const morning = at('2026-12-07T05:00:00Z'); // 08:00 in Yemen
    expect(luckyWindow('08:00', 720, morning + 719 * 60)).toMatchObject({ startAt: morning, open: true });
    expect(luckyWindow('00:00', 5, at('2026-12-06T21:00:00Z'))).toMatchObject({ startAt: at('2026-12-06T21:00:00Z'), open: true });
  });
});

describe('the settings', () => {
  it('defaults: off, 21:00, 20 cards, 60 minutes, no pool; a bad value falls back to its default', () => {
    db.prepare("DELETE FROM settings WHERE key LIKE 'cards.lucky.%'").run();
    expect(readLuckySettings(db)).toEqual({ enabled: false, start: '21:00', count: 20, minutes: 60, poolId: null });
    for (const [k, v] of [['cards.lucky.start', '25:00'], ['cards.lucky.count', 0], ['cards.lucky.minutes', 4], ['cards.lucky.pool', 'x']] as const) set(k, v);
    expect(readLuckySettings(db)).toEqual({ enabled: false, start: '21:00', count: 20, minutes: 60, poolId: null });
  });
});

describe('what a phone is told', () => {
  it('nothing while the system, the hour or its pool is not there: system off, hour off, no pool, pool gone, pool archived', () => {
    stock(1, 3);
    const hidden = () => expect(luckyState(db, OPEN, who(1))).toEqual({ status: 'hidden', now: iso(OPEN) });
    set('cards.enabled', false);
    hidden();
    set('cards.enabled', true);
    set('cards.lucky.enabled', false);
    hidden();
    set('cards.lucky.enabled', true);
    db.prepare("DELETE FROM settings WHERE key = 'cards.lucky.pool'").run();
    hidden();
    set('cards.lucky.pool', 99);
    hidden();
    db.prepare('UPDATE card_pools SET archived = 1 WHERE id = 1').run();
    set('cards.lucky.pool', 1);
    hidden();
    db.prepare('UPDATE card_pools SET archived = 0 WHERE id = 1').run();
    expect(luckyState(db, OPEN, who(1)).status).toBe('open');
  });

  it('waiting: the server\'s time, the hour to come and its count; no hour today yet', () => {
    stock(1, 3);
    expect(luckyState(db, OPEN - 600, who(1))).toEqual({
      status: 'waiting', now: iso(OPEN - 600), startAt: iso(OPEN), endAt: iso(OPEN + 3600), start: '21:00', count: 3,
      given: 0, remaining: 0, endedBy: null, previous: null, mine: null, againAt: null,
    });
  });

  it('open: what was drawn and what is left; the least of the hour\'s count, the pool and the day\'s cap', () => {
    stock(1, 10);
    expect(state(OPEN)).toMatchObject({ status: 'open', given: 0, remaining: 3, endedBy: null });
    luckyDraw(db, who(1), OPEN + 5);
    expect(state(OPEN + 10, who(2))).toMatchObject({ status: 'open', given: 1, remaining: 2 });
    // a treasure card won during the hour is not one of the hour's
    db.prepare("UPDATE cards SET status = 'won' WHERE id = 7").run();
    db.prepare("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (7, 'treasure', '10.0.0.7', 'ios', '2026-12-07', ?)").run(OPEN + 6);
    expect(state(OPEN + 10, who(2))).toMatchObject({ status: 'open', given: 1, remaining: 2 });
    db.prepare("DELETE FROM card_wins WHERE card_id = 7").run();
    db.prepare("UPDATE cards SET status = 'available' WHERE id = 7").run();
    // the pool has fewer than the hour has left
    db.prepare("UPDATE cards SET status = 'reserved', round_id = 7 WHERE id > 2").run();
    expect(state(OPEN + 10, who(2))).toMatchObject({ remaining: 1, endedBy: null });
    // the day's cap: two treasure cards today and a cap of 3 leave none
    db.prepare("UPDATE cards SET status = 'available', round_id = NULL WHERE id > 2").run();
    set('cards.daily_cap', 3);
    for (const id of [8, 9]) {
      db.prepare("UPDATE cards SET status = 'won' WHERE id = ?").run(id);
      db.prepare("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (?, 'treasure', '10.0.0.1', 'ios', '2026-12-07', ?)").run(id, OPEN - 3600);
    }
    expect(state(OPEN + 10, who(2))).toMatchObject({ status: 'ended', remaining: 0, endedBy: 'daily_cap' });
  });

  it('ended: the hour\'s cards given, or its pool empty; then waiting for tomorrow, with today\'s hour told', () => {
    stock(1, 10);
    for (const n of [1, 2, 3]) expect(luckyDraw(db, who(n), OPEN + n).ok).toBe(true);
    expect(state(OPEN + 60, who(9))).toMatchObject({ status: 'ended', given: 3, remaining: 0, endedBy: 'sold_out', startAt: iso(OPEN) });
    set('cards.lucky.count', 50);
    db.prepare("UPDATE cards SET status = 'reserved', round_id = 7 WHERE status = 'available'").run();
    expect(state(OPEN + 60, who(9))).toMatchObject({ status: 'ended', endedBy: 'sold_out' });
    expect(state(OPEN + 3600, who(9))).toMatchObject({ status: 'waiting', startAt: iso(OPEN + DAY), previous: { startAt: iso(OPEN), given: 3 } });
    // the next morning in Yemen: yesterday's hour is no longer today's
    expect(state(at('2026-12-08T03:00:00Z'), who(9))).toMatchObject({ status: 'waiting', startAt: iso(OPEN + DAY), previous: null });
  });

  it('an hour that ran past midnight is today\'s hour that ended today', () => {
    stock(1, 5);
    set('cards.lucky.start', '23:30');
    const late = at('2026-12-07T20:30:00Z');
    luckyDraw(db, who(1), late + 10);
    expect(state(late + 3600 + 60, who(9))).toMatchObject({ status: 'waiting', previous: { startAt: iso(late), given: 1 } });
  });

  it('a winner sees their card instead of the button, with when the repeat rule lets them draw again', () => {
    stock(1, 5);
    const r = luckyDraw(db, who(1), OPEN + 5);
    expect(r).toEqual({ ok: true, card: { code: 'L1-001', wonAt: iso(OPEN + 5) } });
    expect(state(OPEN + 9)).toMatchObject({ status: 'open', mine: { code: 'L1-001', method: 'lucky', wonAt: iso(OPEN + 5) }, againAt: iso(OPEN + 5 + 7 * DAY) });
    // the next day, waiting: still theirs, the rule still holds
    expect(state(OPEN + DAY - 60)).toMatchObject({ status: 'waiting', mine: { code: 'L1-001' } });
    // another phone of theirs on the same address sees that a card went to the address, not the number
    luckyDraw(db, who(2), OPEN - 10 * DAY + 5); // phone 2 has a card of its own, long ago
    expect(state(OPEN + 9, who(2, { ip: '10.9.1.3' }))).toMatchObject({ mine: { code: null, method: 'lucky' } });
    // somebody else: nothing
    expect(state(OPEN + 9, who(5))).toMatchObject({ mine: null, againAt: null });
    // "the device alone": another phone on the winner's address has no card of the address's
    set('cards.repeat_by', 'device');
    expect(state(OPEN + 9, who(6, { ip: '10.9.1.3' }))).toMatchObject({ mine: null, againAt: null });
    expect(state(OPEN + 9, who(1, { ip: '10.9.99.3' }))).toMatchObject({ mine: { code: 'L1-001' } });
    set('cards.repeat_by', 'either');
    // the owner's view: nobody's card
    expect(luckyState(db, OPEN + 9, null)).toMatchObject({ mine: null, againAt: null });
  });

  it('the repeat rule off: only the card of this hour is theirs, and no "again" time', () => {
    stock(1, 5);
    set('cards.repeat_block', false);
    luckyDraw(db, who(1), OPEN + 5);
    expect(state(OPEN + 9)).toMatchObject({ mine: { code: 'L1-001' }, againAt: null });
    expect(state(OPEN + 3700)).toMatchObject({ status: 'waiting', mine: { code: 'L1-001' } });
    // another phone of the address that has cards of its own: told a card went to the address, not its number
    luckyDraw(db, who(2), OPEN - 10 * DAY + 5);
    expect(state(OPEN + 9, who(2, { ip: '10.9.1.3' }))).toMatchObject({ mine: { code: null, method: 'lucky' }, againAt: null });
    expect(state(OPEN + DAY + 1)).toMatchObject({ status: 'open', mine: null });
    // a treasure card is not this hour's card
    set('cards.repeat_block', false);
    db.prepare("UPDATE cards SET status = 'won' WHERE id = 5").run();
    db.prepare("INSERT INTO card_wins (card_id, method, ip, device_id, device, day, won_at) VALUES (5, 'treasure', '10.9.3.3', ?, 'ios', '2026-12-08', ?)").run(dev(3), OPEN + DAY + 2);
    expect(state(OPEN + DAY + 3, who(3))).toMatchObject({ mine: null });
  });
});

describe('the draw', () => {
  it('before the opening and after the end: refused, whatever the phone shows; nothing is given', () => {
    stock(1, 5);
    expect(luckyDraw(db, who(1), OPEN - 1)).toEqual({ ok: false, reason: 'not_open', earlier: null, againAt: null });
    expect(luckyDraw(db, who(1), OPEN + MIN * 60)).toMatchObject({ ok: false, reason: 'not_open' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM card_wins').get()).toEqual({ n: 0 });
    expect(luckyDraw(db, who(1), OPEN).ok).toBe(true);
  });

  it('closed while off or without its pool', () => {
    stock(1, 5);
    set('cards.lucky.enabled', false);
    expect(luckyDraw(db, who(1), OPEN)).toMatchObject({ ok: false, reason: 'closed' });
    set('cards.lucky.enabled', true);
    set('cards.enabled', false);
    expect(luckyDraw(db, who(1), OPEN)).toMatchObject({ ok: false, reason: 'closed' });
    set('cards.enabled', true);
    db.prepare('UPDATE card_pools SET archived = 1 WHERE id = 1').run();
    expect(luckyDraw(db, who(1), OPEN)).toMatchObject({ ok: false, reason: 'closed' });
  });

  it('the hour\'s count: the fastest get the cards, then "quota"; a treasure card does not count in it', () => {
    stock(1, 10);
    db.prepare("UPDATE cards SET status = 'won' WHERE id = 10").run();
    db.prepare("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (10, 'treasure', '10.0.0.1', 'ios', '2026-12-07', ?)").run(OPEN + 1);
    expect([1, 2, 3, 4].map((n) => luckyDraw(db, who(n), OPEN + 10 + n)).map((r) => (r.ok ? r.card.code : r.reason))).toEqual(['L1-001', 'L1-002', 'L1-003', 'quota']);
    // tomorrow's hour has its own count
    expect(luckyDraw(db, who(5), OPEN + DAY)).toMatchObject({ ok: true });
  });

  it('the pool empty: "empty"; the day\'s cap reached: "daily_cap"', () => {
    stock(1, 1);
    expect(luckyDraw(db, who(1), OPEN).ok).toBe(true);
    expect(luckyDraw(db, who(2), OPEN + 1)).toMatchObject({ ok: false, reason: 'empty' });
    stock(1, 5);
    set('cards.daily_cap', 1);
    expect(luckyDraw(db, who(2), OPEN + 2)).toMatchObject({ ok: false, reason: 'daily_cap' });
  });

  it('one card per person in the hour, even with the repeat rule off; with it on, the earlier card and when again', () => {
    stock(1, 10);
    set('cards.repeat_block', false);
    luckyDraw(db, who(1), OPEN + 1);
    expect(luckyDraw(db, who(1), OPEN + 2)).toEqual({ ok: false, reason: 'repeat', earlier: { code: 'L1-001', method: 'lucky', wonAt: iso(OPEN + 1) }, againAt: null });
    expect(luckyDraw(db, who(1), OPEN + DAY).ok).toBe(true);
    set('cards.repeat_block', true);
    expect(luckyDraw(db, who(1), OPEN + 2 * DAY)).toEqual({ ok: false, reason: 'repeat', earlier: { code: 'L1-002', method: 'lucky', wonAt: iso(OPEN + DAY) }, againAt: iso(OPEN + DAY + 7 * DAY) });
  });

  it('a new opening time while an hour runs: the hour ends if the new time makes it closed', () => {
    stock(1, 10);
    expect(luckyDraw(db, who(1), OPEN + 60).ok).toBe(true);
    set('cards.lucky.start', '22:00');
    expect(luckyDraw(db, who(2), OPEN + 120)).toMatchObject({ ok: false, reason: 'not_open' });
    expect(state(OPEN + 120, who(2))).toMatchObject({ status: 'waiting', startAt: iso(OPEN + 3600) });
    // its own count starts again with the new hour
    set('cards.lucky.start', '21:01');
    expect(state(OPEN + 120, who(2))).toMatchObject({ status: 'open', given: 1, remaining: 2 });
  });
});

describe('the owner\'s view', () => {
  it('the settings, the pool, why the hour is hidden, and how it would run', () => {
    stock(1, 4);
    expect(luckyAdmin(db, OPEN - 600)).toEqual({
      settings: { enabled: true, start: '21:00', count: 3, minutes: 60, poolId: 1 },
      pool: { id: 1, name: 'عادي 200', available: 4, archived: false },
      problem: null,
      state: expect.objectContaining({ status: 'waiting', startAt: iso(OPEN) }),
      window: { startAt: iso(OPEN), endAt: iso(OPEN + 3600), open: false },
    });
    set('cards.enabled', false);
    expect(luckyAdmin(db, OPEN)).toMatchObject({ problem: 'system_off', state: { status: 'hidden' }, window: { open: true } });
    set('cards.enabled', true);
    set('cards.lucky.enabled', false);
    expect(luckyAdmin(db, OPEN).problem).toBe('off');
    set('cards.lucky.enabled', true);
    set('cards.lucky.pool', 2);
    expect(luckyAdmin(db, OPEN)).toMatchObject({ problem: null, pool: { id: 2, available: 0 } });
    db.prepare('UPDATE card_pools SET archived = 1 WHERE id = 2').run();
    expect(luckyAdmin(db, OPEN)).toMatchObject({ problem: 'pool_archived', pool: { archived: true } });
    set('cards.lucky.pool', 77);
    expect(luckyAdmin(db, OPEN)).toMatchObject({ problem: 'pool_gone', pool: null });
    db.prepare("DELETE FROM settings WHERE key = 'cards.lucky.pool'").run();
    expect(luckyAdmin(db, OPEN)).toMatchObject({ problem: 'no_pool', pool: null });
  });
});
