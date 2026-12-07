// T129.4 — cards/treasure.ts: the server's roll, its pace, the ticket, and opening the box
// (decisions ق-11.15, ق-11.16, ق-11.41 to ق-11.45).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Person } from '../../src/cards/claim.js';
import { noBoxReason, readTreasureSettings, TICKET_S, TreasureDesk, treasureAdmin, treasureLook, type RollAnswer } from '../../src/cards/treasure.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';

// 7 December, 18:00 in Yemen
const T = Math.floor(Date.parse('2026-12-07T15:00:00Z') / 1000);
const DAY = 86_400;
const iso = (s: number) => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
const dev = (n: number) => `device${String(n).padStart(16, '0')}`;
const who = (n: number, o: Partial<Person> = {}): Person => ({ ip: `10.9.${n}.3`, deviceId: dev(n), device: 'android', ...o });

let db: Db;
let dice: number;
let desk: TreasureDesk;
beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec(`INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي 200', 1), (2, 'مميز 500', 1);
    INSERT INTO card_batches (id, pool_id, lines, added, duplicates, invalid, created_at) VALUES (1, 1, 5, 5, 0, 0, 1);
    INSERT INTO cards (code, pool_id, batch_id) VALUES ('K-1', 1, 1), ('K-2', 1, 1), ('K-3', 1, 1), ('K-4', 1, 1), ('K-5', 1, 1);`);
  for (const [k, v] of [['cards.enabled', true], ['cards.treasure.enabled', true], ['cards.treasure.pool', 1]] as const) set(k, v);
  dice = 0;
  desk = new TreasureDesk({ secret: 'g'.repeat(64), random: () => dice });
});
afterEach(() => db.close());

function set(key: string, value: unknown): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}
const box = (r: RollAnswer): string => {
  if (!r.box) throw new Error('no box');
  return r.ticket;
};

describe('the settings and what a phone counts', () => {
  it('defaults: off, 5 pages, 120 seconds, 20 in a hundred, no share, no pool; a bad value falls back', () => {
    db.prepare("DELETE FROM settings WHERE key LIKE 'cards.treasure.%'").run();
    expect(readTreasureSettings(db)).toEqual({ enabled: false, pages: 5, seconds: 120, chance: 20, daily: 0, poolId: null });
    for (const [k, v] of [['cards.treasure.pages', 0], ['cards.treasure.seconds', 9], ['cards.treasure.chance', 101], ['cards.treasure.daily', -1], ['cards.treasure.pool', 0]] as const) set(k, v);
    expect(readTreasureSettings(db)).toEqual({ enabled: false, pages: 5, seconds: 120, chance: 20, daily: 0, poolId: null });
  });

  it('the phone counts only while it is offered: switch, treasure, a pool there and not archived', () => {
    set('cards.treasure.pages', 8);
    set('cards.treasure.seconds', 60);
    expect(treasureLook(db)).toEqual({ status: 'active', pages: 8, seconds: 60 });
    set('cards.enabled', false);
    expect(treasureLook(db)).toEqual({ status: 'hidden' });
    set('cards.enabled', true);
    set('cards.treasure.enabled', false);
    expect(treasureLook(db)).toEqual({ status: 'hidden' });
    set('cards.treasure.enabled', true);
    db.prepare('UPDATE card_pools SET archived = 1 WHERE id = 1').run();
    expect(treasureLook(db)).toEqual({ status: 'hidden' });
    set('cards.treasure.pool', 99);
    expect(treasureLook(db)).toEqual({ status: 'hidden' });
    db.prepare("DELETE FROM settings WHERE key = 'cards.treasure.pool'").run();
    expect(treasureLook(db)).toEqual({ status: 'hidden' });
  });
});

describe('the roll', () => {
  it('the server\'s chance: under it a box with a ticket for two minutes, at it and above nothing', () => {
    dice = 0.1999;
    const r = desk.roll(db, who(1), T);
    expect(r).toEqual({ box: true, ticket: expect.stringMatching(/^\d{10}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/), expiresAt: iso(T + TICKET_S), expiresInS: 120 });
    expect(TICKET_S).toBe(120);
    dice = 0.2;
    expect(desk.roll(db, who(2), T)).toEqual({ box: false });
    set('cards.treasure.chance', 100);
    dice = 0.9999;
    expect(desk.roll(db, who(3), T).box).toBe(true);
    set('cards.treasure.chance', 1);
    dice = 0.01;
    expect(desk.roll(db, who(4), T).box).toBe(false);
    dice = 0.0099;
    expect(desk.roll(db, who(5), T).box).toBe(true);
  });

  it('paced by the server: no second roll of the phone, or of the address, before the seconds (two of slack); a roll that gave nothing counts too', () => {
    dice = 0.99;
    expect(desk.roll(db, who(1), T)).toEqual({ box: false });
    dice = 0;
    expect(desk.roll(db, who(1), T + 117)).toEqual({ box: false });
    // the same phone on another address, another phone on the same address, the address with no id
    expect(desk.roll(db, who(1, { ip: '10.9.200.3' }), T + 117)).toEqual({ box: false });
    expect(desk.roll(db, who(9, { ip: '10.9.1.3' }), T + 117)).toEqual({ box: false });
    expect(desk.roll(db, who(1, { deviceId: null }), T + 117)).toEqual({ box: false });
    // refused rolls did not push the time on
    expect(desk.roll(db, who(1), T + 118).box).toBe(true);
    // another person entirely: at once
    expect(desk.roll(db, who(2), T + 118).box).toBe(true);
    // the owner's seconds
    set('cards.treasure.seconds', 30);
    expect(desk.roll(db, who(2), T + 118 + 27)).toEqual({ box: false });
    expect(desk.roll(db, who(2), T + 118 + 28).box).toBe(true);
  });

  it('no box for whom a card could not be given: the pool empty, the day\'s cap, the treasure\'s share, the repeat rule', () => {
    const s = () => readTreasureSettings(db);
    expect(noBoxReason(db, s(), who(1), T)).toBeNull();
    set('cards.daily_cap', 1);
    db.prepare("UPDATE cards SET status = 'won' WHERE code = 'K-5'").run();
    db.prepare("INSERT INTO card_wins (card_id, method, ip, device_id, device, day, won_at) VALUES (5, 'lucky', '10.9.7.3', ?, 'ios', '2026-12-07', ?)").run(dev(7), T - 600);
    expect(noBoxReason(db, s(), who(1), T)).toBe('daily_cap');
    expect(desk.roll(db, who(1), T)).toEqual({ box: false });
    set('cards.daily_cap', 0);
    set('cards.treasure.daily', 1);
    // a lucky hour card is not the treasure's share
    expect(noBoxReason(db, s(), who(1), T)).toBeNull();
    db.prepare("UPDATE card_wins SET method = 'treasure'").run();
    expect(noBoxReason(db, s(), who(1), T)).toBe('share');
    // yesterday's treasure card is not today's share
    expect(noBoxReason(db, s(), who(1), T + DAY)).toBeNull();
    set('cards.treasure.daily', 0);
    expect(noBoxReason(db, s(), who(7), T)).toBe('repeat');
    expect(noBoxReason(db, s(), who(7, { ip: '10.9.77.3' }), T)).toBe('repeat');
    // another phone on the same address: the owner's rule decides
    expect(noBoxReason(db, s(), who(8, { ip: '10.9.7.3' }), T)).toBe('repeat');
    set('cards.repeat_by', 'device');
    expect(noBoxReason(db, s(), who(8, { ip: '10.9.7.3' }), T)).toBeNull();
    expect(noBoxReason(db, s(), who(7), T)).toBe('repeat');
    set('cards.repeat_by', 'either');
    // for the owner's days (7 by default): the card was won at T - 600
    expect(noBoxReason(db, s(), who(7), T + 6 * DAY)).toBe('repeat');
    expect(noBoxReason(db, s(), who(7), T - 600 + 7 * DAY)).toBeNull();
    set('cards.repeat_days', 2);
    expect(noBoxReason(db, s(), who(7), T + DAY)).toBe('repeat');
    expect(noBoxReason(db, s(), who(7), T - 600 + 2 * DAY)).toBeNull();
    set('cards.repeat_block', false);
    expect(noBoxReason(db, s(), who(7), T)).toBeNull();
    db.prepare("UPDATE cards SET status = 'reserved', round_id = 3 WHERE status = 'available'").run();
    expect(noBoxReason(db, s(), who(1), T)).toBe('stock');
  });

  it('nothing while it is not offered', () => {
    set('cards.treasure.enabled', false);
    expect(desk.roll(db, who(1), T)).toEqual({ box: false });
    set('cards.treasure.enabled', true);
    // and that refusal did not count as a roll
    expect(desk.roll(db, who(1), T + 1).box).toBe(true);
  });
});

describe('opening the box', () => {
  it('the phone that rolled opens it once, and gets the oldest free card of the pool', () => {
    const t = box(desk.roll(db, who(1), T));
    expect(desk.open(db, who(1), t, T + 30)).toEqual({ ok: true, card: { code: 'K-1', wonAt: iso(T + 30) } });
    expect(db.prepare('SELECT method, ip, device_id, day FROM card_wins').all()).toEqual([{ method: 'treasure', ip: '10.9.1.3', device_id: dev(1), day: '2026-12-07' }]);
    set('cards.repeat_block', false);
    expect(desk.open(db, who(1), t, T + 31)).toEqual({ ok: false, reason: 'used', earlier: null, againAt: null });
  });

  it('a ticket of another phone, another address, changed by a hand, or not a ticket: "bad_ticket", nothing given', () => {
    const t = box(desk.roll(db, who(1), T));
    expect(desk.open(db, who(2), t, T + 1).ok === false && desk.open(db, who(2), t, T + 1)).toMatchObject({ reason: 'bad_ticket' });
    expect(desk.open(db, who(1, { ip: '10.9.99.3' }), t, T + 1)).toMatchObject({ ok: false, reason: 'bad_ticket' });
    expect(desk.open(db, who(1, { deviceId: null }), t, T + 1)).toMatchObject({ ok: false, reason: 'bad_ticket' });
    const [exp, nonce, sig] = t.split('.') as [string, string, string];
    expect(desk.open(db, who(1), `${Number(exp) + 600}.${nonce}.${sig}`, T + 1)).toMatchObject({ ok: false, reason: 'bad_ticket' });
    expect(desk.open(db, who(1), `${exp}.${'A'.repeat(22)}.${sig}`, T + 1)).toMatchObject({ ok: false, reason: 'bad_ticket' });
    for (const bad of ['', 'x', `${exp}.${nonce}`, `${t}.x`, t.slice(0, -1)]) expect(desk.open(db, who(1), bad, T + 1), bad).toMatchObject({ ok: false, reason: 'bad_ticket' });
    // signed by another server's key
    const other = box(new TreasureDesk({ secret: 'h'.repeat(64), random: () => 0 }).roll(db, who(1), T));
    expect(desk.open(db, who(1), other, T + 1)).toMatchObject({ ok: false, reason: 'bad_ticket' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM card_wins').get()).toEqual({ n: 0 });
    // the right phone still opens it: the refusals did not spend it
    expect(desk.open(db, who(1), t, T + 2).ok).toBe(true);
  });

  it('two minutes: to the second, then "expired"', () => {
    const a = box(desk.roll(db, who(1), T));
    expect(desk.open(db, who(1), a, T + TICKET_S).ok).toBe(true);
    const b = box(desk.roll(db, who(2), T));
    expect(desk.open(db, who(2), b, T + TICKET_S + 1)).toMatchObject({ ok: false, reason: 'expired' });
  });

  it('the box holds no card: the pool emptied meanwhile, the treasure\'s share or the day\'s cap reached', () => {
    const [a, b, c] = [1, 2, 3].map((n) => box(desk.roll(db, who(n), T))) as [string, string, string];
    db.prepare("UPDATE cards SET status = 'reserved', round_id = 3 WHERE status = 'available'").run();
    expect(desk.open(db, who(1), a, T + 5)).toMatchObject({ ok: false, reason: 'empty' });
    db.prepare("UPDATE cards SET status = 'available', round_id = NULL WHERE status = 'reserved'").run();
    set('cards.treasure.daily', 1);
    db.prepare("UPDATE cards SET status = 'won' WHERE code = 'K-5'").run();
    db.prepare("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (5, 'treasure', '10.0.0.1', 'ios', '2026-12-07', ?)").run(T - 60);
    expect(desk.open(db, who(2), b, T + 5)).toMatchObject({ ok: false, reason: 'quota' });
    set('cards.treasure.daily', 0);
    set('cards.daily_cap', 1);
    expect(desk.open(db, who(3), c, T + 5)).toMatchObject({ ok: false, reason: 'daily_cap' });
  });

  it('a card already theirs: their earlier card and when again; the treasure off since the roll: "closed"', () => {
    const t1 = box(desk.roll(db, who(1), T));
    desk.open(db, who(1), t1, T + 1);
    set('cards.repeat_block', false);
    const t2 = box(desk.roll(db, who(1), T + 200));
    set('cards.repeat_block', true);
    expect(desk.open(db, who(1), t2, T + 201)).toEqual({ ok: false, reason: 'repeat', earlier: { code: 'K-1', method: 'treasure', wonAt: iso(T + 1) }, againAt: iso(T + 1 + 7 * DAY) });
    const t3 = box(desk.roll(db, who(2), T));
    set('cards.treasure.enabled', false);
    expect(desk.open(db, who(2), t3, T + 1)).toMatchObject({ ok: false, reason: 'closed' });
    set('cards.treasure.enabled', true);
    // a box rolled, then its pool archived before it was opened
    const t4 = box(desk.roll(db, who(3), T));
    db.prepare('UPDATE card_pools SET archived = 1 WHERE id = 1').run();
    expect(desk.open(db, who(3), t4, T + 1)).toMatchObject({ ok: false, reason: 'closed' });
  });

  it('an opened ticket stays spent while it is good, through the clean-ups of the server\'s memory', () => {
    const t = box(desk.roll(db, who(1), T));
    expect(desk.open(db, who(1), t, T + 1).ok).toBe(true);
    // the memory is swept at most once a minute: at T + 70 and T + 119 the ticket is still good
    expect(desk.open(db, who(1), t, T + 70)).toMatchObject({ ok: false, reason: 'used' });
    expect(desk.open(db, who(1), t, T + 119)).toMatchObject({ ok: false, reason: 'used' });
    expect(desk.open(db, who(1), t, T + 121)).toMatchObject({ ok: false, reason: 'expired' });
  });

  it('after a restart with the same secret a ticket still opens; with a new random key it does not', () => {
    const t = box(desk.roll(db, who(1), T));
    expect(new TreasureDesk({ secret: 'g'.repeat(64) }).open(db, who(1), t, T + 3).ok).toBe(true);
    const u = box(desk.roll(db, who(2), T));
    expect(new TreasureDesk().open(db, who(2), u, T + 3)).toMatchObject({ ok: false, reason: 'bad_ticket' });
  });
});

describe('the owner\'s view', () => {
  it('the settings, the pool, why it is not offered, what it gave today, and why it gives nothing now', () => {
    expect(treasureAdmin(db, T)).toEqual({
      settings: { enabled: true, pages: 5, seconds: 120, chance: 20, daily: 0, poolId: 1 },
      pool: { id: 1, name: 'عادي 200', available: 5, archived: false },
      problem: null,
      givenToday: 0,
      stopped: null,
    });
    // a lucky hour card today is not the treasure's; a card held for a match is not available
    db.prepare("UPDATE cards SET status = 'won' WHERE code = 'K-5'").run();
    db.prepare("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (5, 'lucky', '10.0.0.1', 'ios', '2026-12-07', ?)").run(T - 60);
    db.prepare("UPDATE cards SET status = 'reserved', round_id = 3 WHERE code = 'K-4'").run();
    expect(treasureAdmin(db, T)).toMatchObject({ givenToday: 0, pool: { id: 1, name: 'عادي 200', available: 3, archived: false } });
    desk.open(db, who(1), box(desk.roll(db, who(1), T)), T + 1);
    set('cards.treasure.daily', 1);
    expect(treasureAdmin(db, T + 2)).toMatchObject({ givenToday: 1, stopped: 'share' });
    expect(treasureAdmin(db, T + DAY)).toMatchObject({ givenToday: 0, stopped: null });
    set('cards.treasure.daily', 0);
    set('cards.daily_cap', 1);
    expect(treasureAdmin(db, T + 2).stopped).toBe('daily_cap');
    set('cards.daily_cap', 0);
    db.prepare("UPDATE cards SET status = 'reserved', round_id = 3 WHERE status = 'available'").run();
    expect(treasureAdmin(db, T + 2).stopped).toBe('stock');
    set('cards.treasure.enabled', false);
    expect(treasureAdmin(db, T + 2)).toMatchObject({ problem: 'off', stopped: null });
  });
});
