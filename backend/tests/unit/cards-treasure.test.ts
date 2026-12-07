// T129.4 — cards/treasure.ts: the server's roll, its pace, the ticket, and opening the box
// (decisions ق-11.15, ق-11.16, ق-11.41 to ق-11.45); T130.1: the watching the server saw, the
// downloaders left out, the owner's texts (ق-11.62 to ق-11.77).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Person } from '../../src/cards/claim.js';
import { DEFAULT_DL_NOTE, DEFAULT_NOTE, noBoxReason, readTreasureSettings, TICKET_S, TreasureDesk, treasureAdmin, treasureLook, WATCH_SLACK_S, type RollAnswer } from '../../src/cards/treasure.js';
import { GIB } from '../../src/cards/downloaders.js';
import { WatchMeter } from '../../src/stats/watch.js';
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
let meter: WatchMeter;
/** The meter's clock, in milliseconds: the tests move it with the seconds they roll at. */
let clock = T * 1000;
/** `seconds` of watching from this address that end at `endS`: a piece of evidence every 5 seconds. */
function watch(p: Person, seconds: number, endS: number, m: WatchMeter = meter): void {
  for (let t = endS - seconds; t <= endS; t += 5) {
    clock = t * 1000;
    m.saw(p.ip, clock);
  }
  clock = endS * 1000;
}
/** A roll after `seconds` of watching (the owner's 120 by default). */
const roll = (p: Person, atS: number, seconds = 120, d: TreasureDesk = desk): RollAnswer => {
  watch(p, seconds, atS, d.watch);
  return d.roll(db, p, atS);
};
beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec(`INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي 200', 1), (2, 'مميز 500', 1);
    INSERT INTO card_batches (id, pool_id, lines, added, duplicates, invalid, created_at) VALUES (1, 1, 5, 5, 0, 0, 1);
    INSERT INTO cards (code, pool_id, batch_id) VALUES ('K-1', 1, 1), ('K-2', 1, 1), ('K-3', 1, 1), ('K-4', 1, 1), ('K-5', 1, 1);`);
  for (const [k, v] of [['cards.enabled', true], ['cards.treasure.enabled', true], ['cards.treasure.pool', 1]] as const) set(k, v);
  dice = 0;
  clock = T * 1000;
  meter = new WatchMeter({ now: () => clock });
  desk = new TreasureDesk({ secret: 'g'.repeat(64), random: () => dice, watch: meter });
});
afterEach(() => db.close());

function set(key: string, value: unknown): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}
const box = (r: RollAnswer): string => {
  if (!r.box) throw new Error('no box');
  return r.ticket;
};

const DEFAULTS = { enabled: false, seconds: 120, chance: 20, daily: 0, poolId: null, dlBlock: true, dlGb: 2, dlHours: 24, note: DEFAULT_NOTE, dlNote: DEFAULT_DL_NOTE };

/** Bytes downloaded by a client from an address, ending in the hour of `atS`. */
function downloaded(clientId: number, ip: string, gb: number, atS: number): void {
  db.prepare('INSERT INTO download_hours (hour, client_id, ip, bytes) VALUES (?, ?, ?, ?) ON CONFLICT (hour, client_id, ip) DO UPDATE SET bytes = bytes + excluded.bytes').run(
    Math.floor(atS / 3600),
    clientId,
    ip,
    Math.round(gb * GIB),
  );
}
/** The download client of phone n (its id in download_clients is n). */
function client(n: number): void {
  db.prepare("INSERT INTO download_clients (id, device_id, last_ip, device, first_at, last_at) VALUES (?, ?, ?, 'android', 1, 1)").run(n, dev(n), `10.9.${n}.3`);
}

describe('the settings and what a phone is told', () => {
  it('defaults: off, two minutes of watching, 20 in a hundred, no share, no pool, downloaders over 2 GB left out for 24 hours, the two texts; a bad value falls back', () => {
    db.prepare("DELETE FROM settings WHERE key LIKE 'cards.treasure.%'").run();
    expect(readTreasureSettings(db)).toEqual(DEFAULTS);
    for (const [k, v] of [
      ['cards.treasure.seconds', 9],
      ['cards.treasure.chance', 101],
      ['cards.treasure.daily', -1],
      ['cards.treasure.pool', 0],
      ['cards.treasure.dl_block', 'yes'],
      ['cards.treasure.dl_gb', 0.25],
      ['cards.treasure.dl_hours', 169],
      ['cards.treasure.note', 'tab\there'],
      ['cards.treasure.dl_note', 'م'.repeat(301)],
    ] as const)
      set(k, v);
    expect(readTreasureSettings(db)).toEqual(DEFAULTS);
    // the owner's values; an empty text is kept (not shown), a text is read as the registry stores it
    for (const [k, v] of [['cards.treasure.dl_block', false], ['cards.treasure.dl_gb', 1.5], ['cards.treasure.dl_hours', 168], ['cards.treasure.note', ''], ['cards.treasure.dl_note', '  سطر\nثانٍ  ']] as const) set(k, v);
    expect(readTreasureSettings(db)).toMatchObject({ dlBlock: false, dlGb: 1.5, dlHours: 168, note: '', dlNote: 'سطر\nثانٍ' });
  });

  it('shown only while it is offered: switch, treasure, a pool there and not archived; with the watching asked and the owner\'s text', () => {
    set('cards.treasure.seconds', 60);
    expect(treasureLook(db, who(1), T)).toEqual({ status: 'active', seconds: 60, note: DEFAULT_NOTE, excluded: null });
    set('cards.treasure.note', 'شاهد واربح');
    expect(treasureLook(db, who(1), T)).toMatchObject({ note: 'شاهد واربح' });
    set('cards.treasure.note', '');
    expect(treasureLook(db, who(1), T)).toMatchObject({ note: null });
    set('cards.enabled', false);
    expect(treasureLook(db, who(1), T)).toEqual({ status: 'hidden' });
    set('cards.enabled', true);
    set('cards.treasure.enabled', false);
    expect(treasureLook(db, who(1), T)).toEqual({ status: 'hidden' });
    set('cards.treasure.enabled', true);
    db.prepare('UPDATE card_pools SET archived = 1 WHERE id = 1').run();
    expect(treasureLook(db, who(1), T)).toEqual({ status: 'hidden' });
    set('cards.treasure.pool', 99);
    expect(treasureLook(db, who(1), T)).toEqual({ status: 'hidden' });
    db.prepare("DELETE FROM settings WHERE key = 'cards.treasure.pool'").run();
    expect(treasureLook(db, who(1), T)).toEqual({ status: 'hidden' });
  });

  it('a downloader left out is told so, until when (also in seconds from now), and the owner\'s message', () => {
    client(1);
    downloaded(1, '10.9.1.3', 2, T - 3600);
    // the hour of T - 3600 reached 2 GB: left out until the start of the hour after it, plus 24 hours
    const until = (Math.floor((T - 3600) / 3600) + 1 + 24) * 3600;
    expect(treasureLook(db, who(1), T)).toEqual({ status: 'active', seconds: 120, note: DEFAULT_NOTE, excluded: { until: iso(until), untilInS: until - T, note: DEFAULT_DL_NOTE } });
    set('cards.treasure.dl_note', '');
    expect(treasureLook(db, who(1), T)).toMatchObject({ excluded: { note: null } });
    // the rule off, or another phone elsewhere: not left out
    expect(treasureLook(db, who(2), T)).toMatchObject({ excluded: null });
    set('cards.treasure.dl_block', false);
    expect(treasureLook(db, who(1), T)).toMatchObject({ excluded: null });
  });
});

describe('the roll', () => {
  it('the server\'s chance: under it a box with a ticket for two minutes, at it and above nothing', () => {
    dice = 0.1999;
    const r = roll(who(1), T);
    expect(r).toEqual({ box: true, ticket: expect.stringMatching(/^\d{10}\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/), expiresAt: iso(T + TICKET_S), expiresInS: 120 });
    expect(TICKET_S).toBe(120);
    dice = 0.2;
    expect(roll(who(2), T)).toEqual({ box: false });
    set('cards.treasure.chance', 100);
    dice = 0.9999;
    expect(roll(who(3), T).box).toBe(true);
    set('cards.treasure.chance', 1);
    dice = 0.01;
    expect(roll(who(4), T).box).toBe(false);
    dice = 0.0099;
    expect(roll(who(5), T).box).toBe(true);
  });

  it('only after the owner\'s seconds of watching the server saw (ten of slack); not enough keeps what was watched', () => {
    expect(WATCH_SLACK_S).toBe(10);
    // nothing watched: no box, whatever the phone says
    expect(desk.roll(db, who(1), T)).toEqual({ box: false });
    expect(roll(who(1), T, 105)).toEqual({ box: false });
    // the same watching goes on: 105 seconds were kept, 5 more make 110
    expect(roll(who(1), T + 5, 5).box).toBe(true);
    // the owner's seconds
    set('cards.treasure.seconds', 30);
    expect(roll(who(2), T, 15)).toEqual({ box: false });
    expect(roll(who(3), T, 20).box).toBe(true);
  });

  it('a roll spends the watching, a box or not: the next needs as much again; the address is the key, not the phone', () => {
    dice = 0.99;
    expect(roll(who(1), T)).toEqual({ box: false });
    dice = 0;
    // at once again: nothing left
    expect(desk.roll(db, who(1), T)).toEqual({ box: false });
    // another phone on the same address shares what the server saw there
    expect(desk.roll(db, who(9, { ip: '10.9.1.3' }), T)).toEqual({ box: false });
    // the same phone from another address: that address watched nothing
    expect(desk.roll(db, who(1, { ip: '10.9.200.3' }), T)).toEqual({ box: false });
    // watching again
    expect(roll(who(1), T + 120).box).toBe(true);
    // another address entirely: its own watching
    expect(roll(who(2), T + 120).box).toBe(true);
  });

  it('two watchings more than a minute apart are not one', () => {
    watch(who(1), 60, T);
    // 61 seconds of nothing, then 60 more: neither reaches 110
    watch(who(1), 60, T + 61 + 60);
    expect(desk.roll(db, who(1), T + 121)).toEqual({ box: false });
    // a minute apart is still one watching
    watch(who(2), 60, T);
    watch(who(2), 50, T + 60 + 50);
    expect(desk.roll(db, who(2), T + 110).box).toBe(true);
  });

  it('a file answer counts from its start to its end while nginx\'s log is read, and only its moment when it is not', () => {
    let read = true;
    const m = new WatchMeter({ now: () => clock, trustOpen: () => read });
    const d = new TreasureDesk({ secret: 'g'.repeat(64), random: () => 0, watch: m });
    clock = T * 1000;
    m.opened('10.9.1.3', 'a'.repeat(32), clock);
    clock = (T + 110) * 1000;
    expect(m.watchedS('10.9.1.3')).toBe(110);
    expect(d.roll(db, who(1), T + 110).box).toBe(true);
    // the log stopped being read: the open request adds nothing more
    m.opened('10.9.2.3', 'b'.repeat(32), clock);
    read = false;
    clock = (T + 300) * 1000;
    expect(m.watchedS('10.9.2.3')).toBe(0);
    expect(d.roll(db, who(2), T + 300)).toEqual({ box: false });
  });

  it('no box for whom a card could not be given: the pool empty, the day\'s cap, the treasure\'s share, the repeat rule', () => {
    const s = () => readTreasureSettings(db);
    expect(noBoxReason(db, s(), who(1), T)).toBeNull();
    set('cards.daily_cap', 1);
    db.prepare("UPDATE cards SET status = 'won' WHERE code = 'K-5'").run();
    db.prepare("INSERT INTO card_wins (card_id, method, ip, device_id, device, day, won_at) VALUES (5, 'lucky', '10.9.7.3', ?, 'ios', '2026-12-07', ?)").run(dev(7), T - 600);
    expect(noBoxReason(db, s(), who(1), T)).toBe('daily_cap');
    expect(roll(who(1), T)).toEqual({ box: false });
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

  it('nothing while it is not offered, and the watching is kept for when it is', () => {
    set('cards.treasure.enabled', false);
    expect(roll(who(1), T)).toEqual({ box: false });
    set('cards.treasure.enabled', true);
    expect(desk.roll(db, who(1), T + 1).box).toBe(true);
  });

  it('no box for a downloader left out, and the watching is spent all the same', () => {
    client(1);
    downloaded(1, '10.9.1.3', 2, T);
    expect(roll(who(1), T)).toEqual({ box: false });
    set('cards.treasure.dl_block', false);
    expect(desk.roll(db, who(1), T)).toEqual({ box: false });
    expect(roll(who(1), T + 120).box).toBe(true);
  });
});

describe('opening the box', () => {
  it('the phone that rolled opens it once, and gets the oldest free card of the pool', () => {
    const t = box(roll(who(1), T));
    expect(desk.open(db, who(1), t, T + 30)).toEqual({ ok: true, card: { code: 'K-1', wonAt: iso(T + 30) } });
    expect(db.prepare('SELECT method, ip, device_id, day FROM card_wins').all()).toEqual([{ method: 'treasure', ip: '10.9.1.3', device_id: dev(1), day: '2026-12-07' }]);
    set('cards.repeat_block', false);
    expect(desk.open(db, who(1), t, T + 31)).toEqual({ ok: false, reason: 'used', earlier: null, againAt: null });
  });

  it('a ticket of another phone, another address, changed by a hand, or not a ticket: "bad_ticket", nothing given', () => {
    const t = box(roll(who(1), T));
    expect(desk.open(db, who(2), t, T + 1)).toMatchObject({ ok: false, reason: 'bad_ticket' });
    expect(desk.open(db, who(1, { ip: '10.9.99.3' }), t, T + 1)).toMatchObject({ ok: false, reason: 'bad_ticket' });
    expect(desk.open(db, who(1, { deviceId: null }), t, T + 1)).toMatchObject({ ok: false, reason: 'bad_ticket' });
    const [exp, nonce, sig] = t.split('.') as [string, string, string];
    expect(desk.open(db, who(1), `${Number(exp) + 600}.${nonce}.${sig}`, T + 1)).toMatchObject({ ok: false, reason: 'bad_ticket' });
    expect(desk.open(db, who(1), `${exp}.${'A'.repeat(22)}.${sig}`, T + 1)).toMatchObject({ ok: false, reason: 'bad_ticket' });
    for (const bad of ['', 'x', `${exp}.${nonce}`, `${t}.x`, t.slice(0, -1)]) expect(desk.open(db, who(1), bad, T + 1), bad).toMatchObject({ ok: false, reason: 'bad_ticket' });
    // signed by another server's key
    const other = new TreasureDesk({ secret: 'h'.repeat(64), random: () => 0, watch: new WatchMeter({ now: () => clock }) });
    const o = box(roll(who(1), T, 120, other));
    expect(desk.open(db, who(1), o, T + 1)).toMatchObject({ ok: false, reason: 'bad_ticket' });
    expect(db.prepare('SELECT COUNT(*) AS n FROM card_wins').get()).toEqual({ n: 0 });
    // the right phone still opens it: the refusals did not spend it
    expect(desk.open(db, who(1), t, T + 2).ok).toBe(true);
  });

  it('two minutes: to the second, then "expired"', () => {
    const a = box(roll(who(1), T));
    expect(desk.open(db, who(1), a, T + TICKET_S).ok).toBe(true);
    const b = box(roll(who(2), T));
    expect(desk.open(db, who(2), b, T + TICKET_S + 1)).toMatchObject({ ok: false, reason: 'expired' });
  });

  it('the box holds no card: the pool emptied meanwhile, the treasure\'s share or the day\'s cap reached', () => {
    const [a, b, c] = [1, 2, 3].map((n) => box(roll(who(n), T))) as [string, string, string];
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

  it('left out for downloading since the box appeared: "downloads", and when it ends; nothing given', () => {
    client(1);
    const t = box(roll(who(1), T));
    downloaded(1, '10.9.1.3', 2.5, T);
    const until = (Math.floor(T / 3600) + 1 + 24) * 3600;
    expect(desk.open(db, who(1), t, T + 5)).toEqual({ ok: false, reason: 'downloads', earlier: null, againAt: iso(until) });
    expect(db.prepare('SELECT COUNT(*) AS n FROM card_wins').get()).toEqual({ n: 0 });
  });

  it('a card already theirs: their earlier card and when again; the treasure off since the roll: "closed"', () => {
    const t1 = box(roll(who(1), T));
    desk.open(db, who(1), t1, T + 1);
    set('cards.repeat_block', false);
    const t2 = box(roll(who(1), T + 200));
    set('cards.repeat_block', true);
    expect(desk.open(db, who(1), t2, T + 201)).toEqual({ ok: false, reason: 'repeat', earlier: { code: 'K-1', method: 'treasure', wonAt: iso(T + 1) }, againAt: iso(T + 1 + 7 * DAY) });
    const t3 = box(roll(who(2), T + 200));
    set('cards.treasure.enabled', false);
    expect(desk.open(db, who(2), t3, T + 201)).toMatchObject({ ok: false, reason: 'closed' });
    set('cards.treasure.enabled', true);
    // a box rolled, then its pool archived before it was opened
    const t4 = box(roll(who(3), T + 200));
    db.prepare('UPDATE card_pools SET archived = 1 WHERE id = 1').run();
    expect(desk.open(db, who(3), t4, T + 201)).toMatchObject({ ok: false, reason: 'closed' });
  });

  it('an opened ticket stays spent while it is good, through the clean-ups of the server\'s memory', () => {
    const t = box(roll(who(1), T));
    expect(desk.open(db, who(1), t, T + 1).ok).toBe(true);
    // the memory is swept at most once a minute: at T + 70 and T + 119 the ticket is still good
    expect(desk.open(db, who(1), t, T + 70)).toMatchObject({ ok: false, reason: 'used' });
    expect(desk.open(db, who(1), t, T + 119)).toMatchObject({ ok: false, reason: 'used' });
    expect(desk.open(db, who(1), t, T + 121)).toMatchObject({ ok: false, reason: 'expired' });
  });

  it('after a restart with the same secret a ticket still opens; with a new random key it does not', () => {
    const t = box(roll(who(1), T));
    expect(new TreasureDesk({ secret: 'g'.repeat(64) }).open(db, who(1), t, T + 3).ok).toBe(true);
    const u = box(roll(who(2), T));
    expect(new TreasureDesk().open(db, who(2), u, T + 3)).toMatchObject({ ok: false, reason: 'bad_ticket' });
  });
});

describe('the owner\'s view', () => {
  it('the settings, the pool, why it is not offered, what it gave today, why it gives nothing now, and who is left out', () => {
    expect(treasureAdmin(db, T)).toEqual({
      settings: { ...DEFAULTS, enabled: true, poolId: 1 },
      pool: { id: 1, name: 'عادي 200', available: 5, archived: false },
      problem: null,
      givenToday: 0,
      stopped: null,
      excluded: { devices: 0, addresses: 0 },
    });
    // a lucky hour card today is not the treasure's; a card held for a match is not available
    db.prepare("UPDATE cards SET status = 'won' WHERE code = 'K-5'").run();
    db.prepare("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (5, 'lucky', '10.0.0.1', 'ios', '2026-12-07', ?)").run(T - 60);
    db.prepare("UPDATE cards SET status = 'reserved', round_id = 3 WHERE code = 'K-4'").run();
    expect(treasureAdmin(db, T)).toMatchObject({ givenToday: 0, pool: { id: 1, name: 'عادي 200', available: 3, archived: false } });
    desk.open(db, who(1), box(roll(who(1), T)), T + 1);
    set('cards.treasure.daily', 1);
    expect(treasureAdmin(db, T + 2)).toMatchObject({ givenToday: 1, stopped: 'share' });
    expect(treasureAdmin(db, T + DAY)).toMatchObject({ givenToday: 0, stopped: null });
    set('cards.treasure.daily', 0);
    set('cards.daily_cap', 1);
    expect(treasureAdmin(db, T + 2).stopped).toBe('daily_cap');
    set('cards.daily_cap', 0);
    db.prepare("UPDATE cards SET status = 'reserved', round_id = 3 WHERE status = 'available'").run();
    expect(treasureAdmin(db, T + 2).stopped).toBe('stock');
    // left out now: a device with an id over the limit, and its address; a running download counts
    client(1);
    downloaded(1, '10.9.1.3', 2, T);
    expect(treasureAdmin(db, T + 2).excluded).toEqual({ devices: 1, addresses: 1 });
    expect(treasureAdmin(db, T + 2, [{ ip: '10.9.5.3', clientId: null, bytes: 2 * GIB }]).excluded).toEqual({ devices: 1, addresses: 2 });
    set('cards.treasure.dl_block', false);
    expect(treasureAdmin(db, T + 2).excluded).toEqual({ devices: 0, addresses: 0 });
    set('cards.treasure.enabled', false);
    expect(treasureAdmin(db, T + 2)).toMatchObject({ problem: 'off', stopped: null });
  });
});
