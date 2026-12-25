// T129.1 — cards/claim.ts: one card to one person, all or nothing (decisions ق-11.7 to ق-11.12, ق-11.26).

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claimCard, type ClaimInput, type ClaimResult, type Person } from '../../src/cards/claim.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';

// 2026-12-07 18:00 in Yemen
const T = Math.floor(Date.parse('2026-12-07T15:00:00Z') / 1000);
const DAY = 86_400;
const dev = (n: number) => `device${String(n).padStart(16, '0')}`;
const person = (n: number, o: Partial<Person> = {}): Person => ({ ip: `10.9.${n}.3`, deviceId: dev(n), device: 'android', ...o });

let db: Db;
let batchNo = 0;
beforeEach(() => {
  batchNo = 0;
  db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec("INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي 200', 1), (2, 'مميز 500', 1)");
  set('cards.enabled', true);
});
afterEach(() => db.close());

function set(key: string, value: unknown): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}
/** `n` cards in a pool, numbered in the order they are uploaded. */
function stock(pool: number, n: number, prefix = 'C'): void {
  const b = db.prepare('INSERT INTO card_batches (pool_id, lines, added, duplicates, invalid, created_at) VALUES (?, ?, ?, 0, 0, 1) RETURNING id').get(pool, n, n) as { id: number };
  batchNo++;
  for (let i = 1; i <= n; i++) db.prepare('INSERT INTO cards (code, pool_id, batch_id) VALUES (?, ?, ?)').run(`${prefix}${batchNo}-${String(i).padStart(3, '0')}`, pool, b.id);
}
const draw = (who: Person, o: Partial<ClaimInput> = {}): ClaimResult => claimCard(db, { method: 'lucky', poolId: 1, who, nowS: T, ...o });
const code = (r: ClaimResult): string | null => (r.ok ? r.win.code : null);
const why = (r: ClaimResult): string | null => (r.ok ? null : r.reason);
const count = (sql: string): number => (db.prepare(sql).get() as { n: number }).n;

describe('a draw', () => {
  it('gives the oldest free card of the pool, marks it won and writes the winner with the Yemen day', () => {
    stock(1, 3);
    stock(2, 1, 'V');
    const r = draw(person(1), { nowS: T });
    expect(r).toEqual({ ok: true, win: { id: 1, cardId: 1, code: 'C1-001', method: 'lucky', wonAt: T } });
    expect(db.prepare('SELECT status FROM cards ORDER BY id').all().map((c) => (c as { status: string }).status)).toEqual(['won', 'available', 'available', 'available']);
    expect(db.prepare('SELECT card_id, method, round_id, ip, device_id, device, day, won_at, seen_at FROM card_wins').all()).toEqual([
      { card_id: 1, method: 'lucky', round_id: null, ip: '10.9.1.3', device_id: dev(1), device: 'android', day: '2026-12-07', won_at: T, seen_at: T },
    ]);
    // the next person gets the next card, and the other pool is its own stock
    expect(code(draw(person(2)))).toBe('C1-002');
    expect(code(draw(person(3), { poolId: 2, method: 'treasure' }))).toBe('V2-001');
    expect(code(draw(person(4)))).toBe('C1-003');
    expect(why(draw(person(5)))).toBe('empty');
    expect(why(draw(person(6), { poolId: 2 }))).toBe('empty');
  });

  it('a draw late in the evening counts for the Yemen day, not the UTC one', () => {
    stock(1, 2);
    const late = Math.floor(Date.parse('2026-12-07T21:30:00Z') / 1000); // 00:30 on the 8th in Yemen
    draw(person(1), { nowS: late });
    expect(db.prepare('SELECT day FROM card_wins').get()).toEqual({ day: '2026-12-08' });
  });

  it('is refused while the switch is off, and nothing is touched', () => {
    stock(1, 2);
    set('cards.enabled', false);
    expect(draw(person(1))).toEqual({ ok: false, reason: 'disabled', earlier: null, againAt: null });
    db.prepare("DELETE FROM settings WHERE key = 'cards.enabled'").run(); // never set: off
    expect(why(draw(person(1)))).toBe('disabled');
    expect(count("SELECT COUNT(*) AS n FROM cards WHERE status = 'won'")).toBe(0);
    set('cards.enabled', true);
    expect(code(draw(person(1)))).toBe('C1-001');
  });

  it('needs a pool: none chosen, one that is gone, an archived one', () => {
    stock(1, 2);
    expect(why(draw(person(1), { poolId: null }))).toBe('no_pool');
    expect(why(draw(person(1), { poolId: 99 }))).toBe('no_pool');
    db.prepare('UPDATE card_pools SET archived = 1 WHERE id = 1').run();
    expect(why(draw(person(1)))).toBe('no_pool');
    db.prepare('UPDATE card_pools SET archived = 0 WHERE id = 1').run();
    expect(code(draw(person(1)))).toBe('C1-001');
  });

  it("never takes a card held for a match, nor a match's own card", () => {
    stock(1, 3);
    db.prepare("UPDATE cards SET status = 'reserved', round_id = 7 WHERE id = 1").run();
    const b = db.prepare('INSERT INTO card_batches (round_id, lines, added, duplicates, invalid, created_at) VALUES (7, 1, 1, 0, 0, 1) RETURNING id').get() as { id: number };
    db.prepare("INSERT INTO cards (code, round_id, batch_id) VALUES ('M-1', 7, ?)").run(b.id);
    expect(code(draw(person(1)))).toBe('C1-002');
    expect(code(draw(person(2)))).toBe('C1-003');
    expect(why(draw(person(3)))).toBe('empty');
    expect(db.prepare("SELECT code, status FROM cards WHERE code IN ('C1-001', 'M-1') ORDER BY id").all()).toEqual([{ code: 'C1-001', status: 'reserved' }, { code: 'M-1', status: 'available' }]);
  });

  it('undoes the card when the winner cannot be written: all of it or none of it', () => {
    stock(1, 2);
    // a winner already written for the card the draw is about to take (what the UNIQUE guard is for)
    db.prepare("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (1, 'lucky', '10.0.0.9', 'other', '2026-12-01', 1)").run();
    expect(() => draw(person(1))).toThrow(/UNIQUE/i);
    expect(db.prepare('SELECT status FROM cards WHERE id = 1').get()).toEqual({ status: 'available' });
    expect(count('SELECT COUNT(*) AS n FROM card_wins')).toBe(1);
    expect(db.inTransaction).toBe(false);
  });
});

describe('the daily cap (cards.daily_cap)', () => {
  it('stops the lucky hour and the treasure together once the day has given that many, until the Yemen midnight', () => {
    stock(1, 10);
    set('cards.daily_cap', 3);
    expect(draw(person(1)).ok).toBe(true);
    expect(draw(person(2), { method: 'treasure' }).ok).toBe(true);
    expect(draw(person(3)).ok).toBe(true);
    expect(draw(person(4))).toEqual({ ok: false, reason: 'daily_cap', earlier: null, againAt: null });
    expect(why(draw(person(4), { method: 'treasure' }))).toBe('daily_cap');
    // 21:00 UTC is midnight in Yemen: one second before is still today
    const midnight = Math.floor(Date.parse('2026-12-07T21:00:00Z') / 1000);
    expect(why(draw(person(4), { nowS: midnight - 1 }))).toBe('daily_cap');
    expect(draw(person(4), { nowS: midnight }).ok).toBe(true);
  });

  it('0 is no cap, and the cards of a match prediction are outside it', () => {
    stock(1, 6);
    for (let n = 1; n <= 4; n++) expect(draw(person(n)).ok).toBe(true);
    set('cards.daily_cap', 2);
    db.prepare('DELETE FROM card_wins').run();
    db.prepare("UPDATE cards SET status = 'available'").run();
    // three prediction cards given today
    for (const id of [1, 2, 3]) {
      db.prepare("UPDATE cards SET status = 'won', round_id = 7 WHERE id = ?").run(id);
      db.prepare("INSERT INTO card_wins (card_id, method, round_id, ip, device, day, won_at) VALUES (?, 'prediction', 7, '10.1.1.1', 'ios', '2026-12-07', ?)").run(id, T);
    }
    expect(draw(person(1)).ok).toBe(true);
    expect(draw(person(2)).ok).toBe(true);
    expect(why(draw(person(3)))).toBe('daily_cap');
  });
});

describe("the method's own count (quota)", () => {
  it('counts the cards of that method since the given moment, and nothing else', () => {
    stock(1, 10);
    const start = T - 600;
    expect(draw(person(1), { method: 'lucky', nowS: start - 1 }).ok).toBe(true); // yesterday's lucky hour, say
    expect(draw(person(2), { method: 'treasure' }).ok).toBe(true);
    const lucky = { quota: { max: 2, sinceS: start } };
    expect(draw(person(3), { ...lucky, nowS: start }).ok).toBe(true);
    expect(draw(person(4), lucky).ok).toBe(true);
    expect(draw(person(5), lucky)).toEqual({ ok: false, reason: 'quota', earlier: null, againAt: null });
    // the treasure has its own count
    expect(draw(person(5), { method: 'treasure', quota: { max: 2, sinceS: start } }).ok).toBe(true);
    expect(why(draw(person(6), { method: 'treasure', quota: { max: 2, sinceS: start } }))).toBe('quota');
  });

  it('the cap is looked at before the count, and the count before the stock', () => {
    stock(1, 1);
    set('cards.daily_cap', 1);
    expect(draw(person(1)).ok).toBe(true);
    expect(why(draw(person(2), { quota: { max: 1, sinceS: 0 } }))).toBe('daily_cap');
    set('cards.daily_cap', 0);
    expect(why(draw(person(2), { quota: { max: 1, sinceS: 0 } }))).toBe('quota');
    expect(why(draw(person(2), { quota: { max: 2, sinceS: 0 } }))).toBe('empty');
  });
});

describe('one card per person (cards.repeat_block, cards.repeat_days)', () => {
  it('a winner who comes back within the days gets no second card: the first one is shown again, with the moment the wait ends', () => {
    stock(1, 5);
    const first = draw(person(1));
    expect(code(first)).toBe('C1-001');
    const again = draw(person(1), { method: 'treasure', nowS: T + 3600 });
    expect(again).toEqual({ ok: false, reason: 'repeat', earlier: { method: 'lucky', wonAt: T, code: 'C1-001' }, againAt: T + 7 * DAY });
    // to the last second of the seventh day; then a new card
    expect(why(draw(person(1), { nowS: T + 7 * DAY - 1 }))).toBe('repeat');
    expect(code(draw(person(1), { nowS: T + 7 * DAY }))).toBe('C1-002');
    expect(count('SELECT COUNT(*) AS n FROM card_wins')).toBe(2);
  });

  it('the days are the owner\'s: one day, a month', () => {
    stock(1, 5);
    set('cards.repeat_days', 1);
    draw(person(1));
    expect(draw(person(1), { nowS: T + DAY - 1 })).toMatchObject({ reason: 'repeat', againAt: T + DAY });
    expect(draw(person(1), { nowS: T + DAY }).ok).toBe(true);
    set('cards.repeat_days', 30);
    expect(draw(person(1), { nowS: T + 20 * DAY })).toMatchObject({ reason: 'repeat', againAt: T + DAY + 30 * DAY });
  });

  it('whoever comes back sees their card even when the stock is empty, the cap reached or the pool gone', () => {
    stock(1, 1);
    draw(person(1));
    set('cards.daily_cap', 1);
    db.prepare('UPDATE card_pools SET archived = 1 WHERE id = 1').run();
    expect(draw(person(1), { nowS: T + 60 })).toMatchObject({ ok: false, reason: 'repeat', earlier: { code: 'C1-001' } });
    // and when the owner took the pool away from the method altogether
    expect(draw(person(1), { nowS: T + 60, poolId: null })).toMatchObject({ ok: false, reason: 'repeat', earlier: { code: 'C1-001' } });
    // somebody new is told the truth of the stock
    expect(why(draw(person(2)))).toBe('no_pool');
  });

  it("'either' (the default): the same device on another address is shown its card again; anybody else on the winner's address is refused without the card's number (T141.8, ق-11.154)", () => {
    stock(1, 6);
    draw(person(1));
    // the phone moved to another address
    expect(draw({ ip: '10.9.77.3', deviceId: dev(1), device: 'android' }, { nowS: T + 60 })).toMatchObject({ reason: 'repeat', earlier: { code: 'C1-001' } });
    // the same address with another id (the next subscriber the hotspot gave it to, a phone behind the same router, or the
    // winner after clearing his data: they cannot be told apart): refused, told a card went to this address, never its number
    expect(draw({ ip: '10.9.1.3', deviceId: dev(50), device: 'android' }, { nowS: T + 60 })).toEqual({ ok: false, reason: 'repeat', earlier: { method: 'lucky', wonAt: T, code: null }, againAt: T + 7 * DAY });
    // the same address with no id at all: the same
    expect(draw({ ip: '10.9.1.3', deviceId: null, device: 'other' }, { nowS: T + 60 })).toEqual({ ok: false, reason: 'repeat', earlier: { method: 'lucky', wonAt: T, code: null }, againAt: T + 7 * DAY });
    // a card won by a browser that keeps no id is its address's: a browser without an id there reads it again, a phone with an id does not
    const anon = { ip: '10.9.6.3', deviceId: null, device: 'other' as const };
    expect(code(draw(anon, { nowS: T + 70 }))).toBe('C1-002');
    expect(draw(anon, { nowS: T + 80 })).toMatchObject({ reason: 'repeat', earlier: { code: 'C1-002' } });
    expect(draw({ ip: '10.9.6.3', deviceId: dev(70), device: 'android' }, { nowS: T + 80 })).toMatchObject({ reason: 'repeat', earlier: { wonAt: T + 70, code: null } });
    // three of them in a row, as in the owner's report of 2026-12-25: none reads the number
    for (const i of [60, 61, 62]) expect(JSON.stringify(draw({ ip: '10.9.1.3', deviceId: dev(i), device: 'ios' }, { nowS: T + 90 }))).not.toContain('C1-001');
    // neither the device nor the address: a card
    expect(draw({ ip: '10.9.78.3', deviceId: dev(51), device: 'ios' }).ok).toBe(true);
  });

  it('a device that has cards of its own sees that a card went to its address, not the number', () => {
    stock(1, 6);
    // phone 2 won ten days ago on its own address, phone 1 wins now, and phone 2 then shows up on phone 1's address
    expect(draw(person(2), { nowS: T - 10 * DAY }).ok).toBe(true);
    expect(code(draw(person(1)))).toBe('C1-002');
    const other = draw({ ip: '10.9.1.3', deviceId: dev(2), device: 'android' }, { nowS: T + 60 });
    expect(other).toEqual({ ok: false, reason: 'repeat', earlier: { method: 'lucky', wonAt: T, code: null }, againAt: T + 7 * DAY });
  });

  it('its own card comes before another device\'s newer card on the same address', () => {
    stock(1, 6);
    expect(code(draw(person(1), { nowS: T }))).toBe('C1-001');
    set('cards.repeat_by', 'device');
    expect(code(draw({ ip: '10.9.1.3', deviceId: dev(2), device: 'ios' }, { nowS: T + 100 }))).toBe('C1-002');
    set('cards.repeat_by', 'either');
    expect(draw(person(1), { nowS: T + 200 })).toMatchObject({ reason: 'repeat', earlier: { wonAt: T, code: 'C1-001' }, againAt: T + 7 * DAY });
    expect(draw({ ip: '10.9.1.3', deviceId: dev(2), device: 'ios' }, { nowS: T + 200 })).toMatchObject({ reason: 'repeat', earlier: { wonAt: T + 100, code: 'C1-002' } });
  });

  it("'device' (cards.repeat_by): the address alone stops nobody, the device still does, and a browser with no id is its address", () => {
    stock(1, 8);
    set('cards.repeat_by', 'device');
    draw(person(1));
    // another phone on the winner's address (the hotspot gave it to somebody else): a card
    expect(code(draw({ ip: '10.9.1.3', deviceId: dev(2), device: 'ios' }, { nowS: T + 60 }))).toBe('C1-002');
    // the winner's phone on another address: still refused
    expect(draw({ ip: '10.9.99.3', deviceId: dev(1), device: 'android' }, { nowS: T + 60 })).toMatchObject({ reason: 'repeat', earlier: { code: 'C1-001' } });
    // no id: known by the address, where two cards went already; it is refused for the newest, and reads neither number
    expect(draw({ ip: '10.9.1.3', deviceId: null, device: 'other' }, { nowS: T + 120 })).toMatchObject({ reason: 'repeat', earlier: { wonAt: T + 60, code: null } });
    // no id on a new address: a card, and then it is that address
    const anon = { ip: '10.9.5.3', deviceId: null, device: 'other' as const };
    expect(code(draw(anon, { nowS: T + 120 }))).toBe('C1-003');
    expect(draw(anon, { nowS: T + 180 })).toMatchObject({ reason: 'repeat', earlier: { code: 'C1-003' } });
  });

  it('a card won by a match prediction does not stop a draw', () => {
    stock(1, 3);
    db.prepare("UPDATE cards SET status = 'won', round_id = 7 WHERE id = 1").run();
    db.prepare("INSERT INTO card_wins (card_id, method, round_id, ip, device_id, device, day, won_at) VALUES (1, 'prediction', 7, '10.9.1.3', ?, 'android', '2026-12-07', ?)").run(dev(1), T - 60);
    expect(code(draw(person(1)))).toBe('C1-002');
  });

  it('turned off: the same person draws again', () => {
    stock(1, 4);
    set('cards.repeat_block', false);
    expect(code(draw(person(1)))).toBe('C1-001');
    expect(code(draw(person(1), { nowS: T + 1 }))).toBe('C1-002');
  });
});

describe('one card of the method per person since a moment (oncePerPersonSince)', () => {
  it('holds with the repeat rule off: one card per person in one lucky hour, another in the next', () => {
    stock(1, 6);
    set('cards.repeat_block', false);
    const hour = T - 300;
    expect(code(draw(person(1), { oncePerPersonSince: hour }))).toBe('C1-001');
    expect(draw(person(1), { oncePerPersonSince: hour, nowS: T + 5 })).toEqual({ ok: false, reason: 'repeat', earlier: { method: 'lucky', wonAt: T, code: 'C1-001' }, againAt: null });
    // by the address too, as the owner's setting says
    expect(why(draw({ ip: '10.9.1.3', deviceId: dev(9), device: 'ios' }, { oncePerPersonSince: hour, nowS: T + 5 }))).toBe('repeat');
    // the treasure is another method: not stopped by the lucky hour's card
    expect(code(draw(person(1), { method: 'treasure', oncePerPersonSince: hour, nowS: T + 5 }))).toBe('C1-002');
    // tomorrow's lucky hour
    expect(code(draw(person(1), { oncePerPersonSince: hour + DAY, nowS: T + DAY }))).toBe('C1-003');
  });

  it('a card won exactly at that moment counts', () => {
    stock(1, 3);
    set('cards.repeat_block', false);
    draw(person(1), { nowS: T });
    expect(why(draw(person(1), { oncePerPersonSince: T, nowS: T + 1 }))).toBe('repeat');
    expect(draw(person(1), { oncePerPersonSince: T + 1, nowS: T + 1 }).ok).toBe(true);
  });
});

describe('many people at once', () => {
  it('200 draws on 10 cards: 10 winners, 10 different cards, 190 told the stock is empty', () => {
    stock(1, 10);
    const results = Array.from({ length: 200 }, (_, n) => draw(person(n + 1)));
    const won = results.filter((r) => r.ok).map(code);
    expect(won).toHaveLength(10);
    expect(new Set(won).size).toBe(10);
    expect(results.filter((r) => !r.ok).map(why)).toEqual(Array.from({ length: 190 }, () => 'empty'));
    expect(count('SELECT COUNT(DISTINCT card_id) AS n FROM card_wins')).toBe(10);
    expect(count("SELECT COUNT(*) AS n FROM cards WHERE status = 'available'")).toBe(0);
  });

  it('a second connection cannot draw while a draw is open, and gets the next card after it', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sa7-cards-'));
    const a = openDatabase(path.join(dir, 'sa7.db'));
    migrate(a);
    const b = openDatabase(path.join(dir, 'sa7.db'));
    try {
      a.raw.exec(`INSERT INTO card_pools (id, name, created_at) VALUES (1, 'p', 1);
        INSERT INTO card_batches (id, pool_id, lines, added, duplicates, invalid, created_at) VALUES (1, 1, 2, 2, 0, 0, 1);
        INSERT INTO cards (code, pool_id, batch_id) VALUES ('K-1', 1, 1), ('K-2', 1, 1);
        INSERT INTO settings (key, value) VALUES ('cards.enabled', 'true');`);
      b.raw.exec('PRAGMA busy_timeout = 50');
      let inside: unknown;
      const first = a.tx(() => {
        // connection a is in the middle of a draw: b may not even read the stock for its own
        try {
          claimCard(b, { method: 'lucky', poolId: 1, who: person(2), nowS: T });
        } catch (e) {
          inside = e;
        }
        return a.prepare("UPDATE cards SET status = 'won' WHERE id = 1 RETURNING code").get() as { code: string };
      });
      expect(first.code).toBe('K-1');
      expect(String(inside)).toMatch(/locked|busy/i);
      const second = claimCard(b, { method: 'lucky', poolId: 1, who: person(2), nowS: T });
      expect(second.ok && second.win.code).toBe('K-2');
    } finally {
      a.close();
      b.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
