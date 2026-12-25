// T141.1 — cards/raffle.ts: the raffle, the fourth way of giving the free cards (decisions ق-11.112
// to ق-11.124): opening one (once or daily, from a pool or with its own cards), entering, the draw
// (by itself at the close, by the owner's button, early), cancelling, the daily rounds and the days
// passed over, the day's cap held from the opening and freed again, the repeat rule, the names.
// T141.7 (ق-11.148 to ق-11.153): winning again. Everybody enters; who won a raffle within the
// raffle's own days is left out at the draw, silently, by the rounds' closing days.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { capUsed, claimCard, type Person } from '../../src/cards/claim.js';
import { luckyState } from '../../src/cards/lucky.js';
import { markSeen, myCards } from '../../src/cards/mine.js';
import { shuffled } from '../../src/cards/predict.js';
import {
  cancelRaffleRound,
  capRoom,
  changeEntryName,
  changeRaffle,
  changeRaffleRound,
  createRaffle,
  dailyWindow,
  deleteOldRaffleEntries,
  drawRound,
  enter,
  LOSER_TOLD_S,
  raffleAlerts,
  raffleEntries,
  raffleLeftover,
  raffleLook,
  raffleProblem,
  rafflesAdmin,
  ADDRESS_ENTRIES_MAX,
  raffleTick,
  RaffleClock,
  REPEAT_DAYS_DEFAULT,
  SHOWN_AFTER_S,
  type EnterAnswer,
  type RaffleAdmin,
  type SubRaffle,
  type TickResult,
} from '../../src/cards/raffle.js';
import { findCard, listBatches, listWins, overview, removeAvailable } from '../../src/cards/store.js';
import { noBoxReason, readTreasureSettings } from '../../src/cards/treasure.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { nightlyCleanup } from '../../src/db/housekeeping.js';
import { migrate } from '../../src/db/migrate.js';
import { AppError } from '../../src/lib/errors.js';

// 16 December 2026, 12:00 in Yemen
const T = Math.floor(Date.parse('2026-12-16T09:00:00Z') / 1000);
const HOUR = 3600;
const DAY = 86_400;
/** A moment of the Yemen clock on a day of December 2026. */
const at = (day: number, hhmm: string): number => Math.floor(Date.parse(`2026-12-${String(day).padStart(2, '0')}T${hhmm}:00+03:00`) / 1000);
const iso = (s: number) => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
const dev = (i: number) => `device${String(i).padStart(16, '0')}`;
const who = (i: number, o: Partial<Person> = {}): Person => ({ ip: `10.9.${i}.3`, deviceId: dev(i), device: 'android', ...o });
/** The lottery that leaves the order as it is: the earliest entry first. */
const keep = (k: number) => k - 1;

let db: Db;
beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec(`INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي 200', 1), (2, 'مميز 500', 1), (3, 'قديمة', 1);
    UPDATE card_pools SET archived = 1 WHERE id = 3;
    INSERT INTO card_batches (id, pool_id, lines, added, duplicates, invalid, created_at) VALUES (1, 1, 10, 10, 0, 0, 1), (2, 2, 2, 2, 0, 0, 1);
    INSERT INTO cards (code, pool_id, batch_id) VALUES ('K-01', 1, 1), ('K-02', 1, 1), ('K-03', 1, 1), ('K-04', 1, 1), ('K-05', 1, 1), ('K-06', 1, 1), ('K-07', 1, 1), ('K-08', 1, 1), ('K-09', 1, 1), ('K-10', 1, 1);
    INSERT INTO cards (code, pool_id, batch_id) VALUES ('M-01', 2, 2), ('M-02', 2, 2);`);
  // the raffle's own repeat days are off here: «winning again» below sets them
  for (const [k, v] of [['cards.enabled', true], ['cards.raffle.enabled', true], ['cards.lucky.enabled', true], ['cards.raffle.repeat_days', 0]] as const) set(k, v);
});
afterEach(() => db.close());

function set(key: string, value: unknown): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}
const fails = (f: () => unknown): AppError => {
  try {
    f();
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error('did not fail');
};
const one = <R>(sql: string, ...args: (string | number | null)[]) => db.prepare(sql).get(...args) as R;
const count = (sql: string, ...args: (string | number | null)[]) => one<{ n: number }>(sql, ...args).n;
const free = (poolId = 1) => count("SELECT COUNT(*) AS n FROM cards WHERE pool_id = ? AND status = 'available'", poolId);
const held = (roundId: number) => count("SELECT COUNT(*) AS n FROM cards WHERE raffle_round_id = ? AND status = 'reserved'", roundId);
const card = (code: string) => one<{ status: string; rr: number | null; pool: number | null }>('SELECT status, raffle_round_id AS rr, pool_id AS pool FROM cards WHERE code = ?', code);

/** A raffle opened once from pool 1, closing today at 21:00 unless the body says otherwise. */
const once = (body: Record<string, unknown> = {}, now = T): RaffleAdmin =>
  createRaffle(db, { title: 'قرعة الخميس', repeat: 'once', draw: 'auto', poolId: 1, winners: 2, closeAt: '2026-12-16T21:00', commit: true, ...body }, now, 'fares').raffle as RaffleAdmin;
/** A daily raffle from pool 1, 08:00 to 21:00. */
const daily = (body: Record<string, unknown> = {}, now = T): RaffleAdmin =>
  createRaffle(db, { title: 'قرعة اليوم', repeat: 'daily', draw: 'auto', poolId: 1, winners: 2, openTime: '08:00', closeTime: '21:00', commit: true, ...body }, now, 'fares').raffle as RaffleAdmin;
const roundOf = (f: RaffleAdmin): number => (f.current as NonNullable<RaffleAdmin['current']>).id;
const join = (p: Person, roundId: number, name = 'مشترك', now = T): EnterAnswer => enter(db, p, { roundId, name }, now);
const seen = (p: Person, now = T): SubRaffle[] => {
  const l = raffleLook(db, now, p);
  if (l.status !== 'active') throw new Error('hidden');
  return l.raffles;
};
const CLOSE = at(16, '21:00');
const lucky = (p: Person, now: number) => claimCard(db, { method: 'lucky', poolId: 2, who: p, nowS: now });

describe('the daily hours (ق-11.113)', () => {
  it('from the opening to the close on the Yemen clock, every day', () => {
    expect(dailyWindow('08:00', '21:00', at(16, '12:00'))).toEqual({ startAt: at(16, '08:00'), endAt: at(16, '21:00'), open: true });
    expect(dailyWindow('08:00', '21:00', at(16, '08:00'))).toEqual({ startAt: at(16, '08:00'), endAt: at(16, '21:00'), open: true });
    expect(dailyWindow('08:00', '21:00', at(16, '07:59'))).toEqual({ startAt: at(16, '08:00'), endAt: at(16, '21:00'), open: false });
    // the close itself is closed, and the next one is tomorrow's
    expect(dailyWindow('08:00', '21:00', at(16, '21:00'))).toEqual({ startAt: at(17, '08:00'), endAt: at(17, '21:00'), open: false });
    expect(dailyWindow('08:00', '21:00', at(16, '23:30'))).toEqual({ startAt: at(17, '08:00'), endAt: at(17, '21:00'), open: false });
  });

  it('a close before the opening is the next day\'s: the hours run past midnight', () => {
    expect(dailyWindow('20:00', '02:00', at(16, '21:00'))).toEqual({ startAt: at(16, '20:00'), endAt: at(17, '02:00'), open: true });
    expect(dailyWindow('20:00', '02:00', at(17, '01:59'))).toEqual({ startAt: at(16, '20:00'), endAt: at(17, '02:00'), open: true });
    expect(dailyWindow('20:00', '02:00', at(17, '02:00'))).toEqual({ startAt: at(17, '20:00'), endAt: at(18, '02:00'), open: false });
    expect(dailyWindow('20:00', '02:00', at(17, '12:00'))).toEqual({ startAt: at(17, '20:00'), endAt: at(18, '02:00'), open: false });
    // midnight is the Yemen calendar's, not UTC's
    expect(dailyWindow('00:00', '00:30', at(17, '00:10'))).toEqual({ startAt: at(17, '00:00'), endAt: at(17, '00:30'), open: true });
    expect(dailyWindow('23:30', '00:00', at(16, '23:45'))).toEqual({ startAt: at(16, '23:30'), endAt: at(17, '00:00'), open: true });
  });
});

describe('opening a raffle (ق-11.113, ق-11.115)', () => {
  it('once, from a pool: saved with its round, its prize held at once from the pool\'s oldest cards', () => {
    const f = once({ winners: 2, perWinner: 2, note: '  سحب على كروت ٥٠٠\nبالتوفيق  ' });
    expect(f).toMatchObject({
      title: 'قرعة الخميس', note: 'سحب على كروت ٥٠٠\nبالتوفيق', repeat: 'once', draw: 'auto', winners: 2, perWinner: 2, hotspot: true, status: 'active',
      openTime: null, closeTime: null, pool: { id: 1, name: 'عادي 200', available: 6, archived: false }, skipped: null, daysOfStock: null, next: null, createdBy: 'fares',
    });
    expect(f.current).toMatchObject({ day: '2026-12-16', state: 'open', openAt: iso(T), closeAt: iso(CLOSE), winners: 2, perWinner: 2, pool: { id: 1, name: 'عادي 200' }, cards: { held: 4, given: 0, leftover: 0 }, entrants: 0, eligible: 0, excluded: 0, closedAt: null });
    for (const c of ['K-01', 'K-02', 'K-03', 'K-04']) expect(card(c), c).toEqual({ status: 'reserved', rr: roundOf(f), pool: 1 });
    expect(card('K-05')).toEqual({ status: 'available', rr: null, pool: 1 });
    expect(overview(db, T).totals).toMatchObject({ available: 8, reserved: 4 });
  });

  it('once, its registration opening later: held from the save, "soon" until its time', () => {
    const f = once({ openAt: '2026-12-17T08:00', closeAt: '2026-12-17T21:00' });
    expect(f.current).toMatchObject({ day: '2026-12-17', state: 'soon', openAt: iso(at(17, '08:00')), closeAt: iso(at(17, '21:00')), cards: { held: 2, given: 0, leftover: 0 } });
    expect(free()).toBe(8);
    expect(rafflesAdmin(db, at(17, '08:00')).rounds[0]).toMatchObject({ state: 'open' });
  });

  it('a look saves nothing and tells what the save would need', () => {
    const r = createRaffle(db, { title: 'قرعة', repeat: 'once', draw: 'manual', poolId: 1, winners: 3, perWinner: 2, closeAt: '2026-12-16T21:00', commit: false }, T, 'fares');
    expect(r).toEqual({ committed: false, raffle: null, look: { need: 6, winners: 3, available: 10, pasted: null, cap: null, openAt: iso(T), closeAt: iso(CLOSE) } });
    expect(count('SELECT COUNT(*) AS n FROM raffles')).toBe(0);
    expect(free()).toBe(10);
    set('cards.daily_cap', 8);
    expect(createRaffle(db, { title: 'قرعة', repeat: 'once', draw: 'auto', poolId: 1, winners: 12, closeAt: '2026-12-16T21:00', commit: false }, T, 'fares').look).toMatchObject({ need: 12, available: 10, cap: { limit: 8, room: 8 } });
  });

  it('a pool that cannot give the prize: refused, nothing saved', () => {
    const e = fails(() => once({ winners: 6, perWinner: 2 }));
    expect(e.code).toBe('CONFLICT');
    expect(e.publicMessage).toBe('في «عادي 200» 10 كرت متاح فقط، والمطلوب 12.');
    expect(count('SELECT COUNT(*) AS n FROM raffles')).toBe(0);
    expect(count('SELECT COUNT(*) AS n FROM raffle_rounds')).toBe(0);
    expect(free()).toBe(10);
    expect(fails(() => once({ poolId: 99 })).details).toEqual({ poolId: 'no such pool' });
    expect(fails(() => once({ poolId: 3 })).details).toEqual({ poolId: 'archived' });
  });

  it('with its own cards: pasted for it alone, never in a pool; one winner for each perWinner cards', () => {
    const f = createRaffle(db, { title: 'قرعة العيد', repeat: 'once', draw: 'manual', cards: 'R-1\nR-2\n\nR-3\nR-4\nK-01\nR-1', perWinner: 2, closeAt: '2026-12-16T21:00', commit: true }, T, 'fares');
    expect(f.look).toMatchObject({ need: 4, winners: 2, available: null, pasted: { lines: 6, fresh: 4, duplicates: { inFile: 1, existing: 1, samples: ['K-01'] }, invalid: { count: 0 } } });
    const r = (f.raffle as RaffleAdmin).current as NonNullable<RaffleAdmin['current']>;
    expect(f.raffle).toMatchObject({ winners: 2, perWinner: 2, pool: null });
    expect(r).toMatchObject({ pool: null, cards: { held: 4, given: 0, leftover: 0 } });
    expect(card('R-1')).toEqual({ status: 'available', rr: r.id, pool: null });
    expect(free()).toBe(10);
    const batch = listBatches(db, null)[0];
    expect(batch).toMatchObject({ pool: null, roundId: null, raffleRoundId: r.id, label: 'كروت خاصة: قرعة قرعة العيد', added: 4, duplicates: 2, createdBy: 'fares' });
    // looked after with the raffle, not from the uploads
    expect(fails(() => removeAvailable(db, batch?.id ?? 0)).publicMessage).toBe('هذه كروت خاصة بقرعة: تُدار من القرعة نفسها.');
    expect(findCard(db, { code: 'R-2' })).toMatchObject({ status: 'available', pool: null, raffle: 'قرعة العيد', raffleRoundId: r.id, match: null });
  });

  it('pasted cards make whole winners: a remainder is refused at the save, counted down in a look; no new card is refused', () => {
    const body = { title: 'قرعة', repeat: 'once', draw: 'auto', cards: 'R-1\nR-2\nR-3', perWinner: 2, closeAt: '2026-12-16T21:00' };
    expect(createRaffle(db, { ...body, commit: false }, T, null).look).toMatchObject({ need: 3, winners: 1 });
    const e = fails(() => createRaffle(db, { ...body, commit: true }, T, null));
    expect(e.publicMessage).toBe('عدد الكروت الجديدة 3 لا ينقسم على 2 (الكروت لكل فائز): يلزم 2 أو 4.');
    expect(fails(() => createRaffle(db, { ...body, cards: 'K-01\nK-02', commit: true }, T, null)).details).toEqual({ cards: 'no new card' });
    expect(createRaffle(db, { ...body, cards: 'K-01\nK-02', commit: false }, T, null).look).toMatchObject({ need: 0, winners: 0 });
    expect(count('SELECT COUNT(*) AS n FROM raffles')).toBe(0);
    expect(count("SELECT COUNT(*) AS n FROM cards WHERE code LIKE 'R-%'")).toBe(0);
  });

  it('what a raffle must say', () => {
    const body = { title: 'قرعة', repeat: 'once', draw: 'auto', poolId: 1, winners: 2, closeAt: '2026-12-16T21:00', commit: true };
    const bad = (o: Record<string, unknown>) => fails(() => createRaffle(db, { ...body, ...o }, T, null));
    expect(bad({ cards: 'R-1' }).details).toEqual({ body: 'the cards come from a pool (poolId, winners) or are pasted (cards)' });
    expect(bad({ poolId: undefined, winners: undefined }).details).toEqual({ body: 'the cards come from a pool (poolId, winners) or are pasted (cards)' });
    expect(bad({ winners: undefined }).details).toEqual({ winners: 'how many winners' });
    expect(bad({ poolId: undefined, cards: 'R-1' }).details).toEqual({ winners: 'pasted cards: one winner for each perWinner new cards' });
    expect(bad({ closeAt: undefined }).details).toEqual({ closeAt: 'when the registration closes' });
    expect(bad({ closeAt: '2026-12-16 21:00' }).details).toEqual({ closeAt: 'YYYY-MM-DDTHH:MM (Yemen time)' });
    expect(bad({ closeAt: '2026-02-30T21:00' }).details).toEqual({ closeAt: 'YYYY-MM-DDTHH:MM (Yemen time)' });
    expect(bad({ openAt: 'now' }).details).toEqual({ openAt: 'YYYY-MM-DDTHH:MM (Yemen time)' });
    expect(bad({ closeAt: '2026-12-16T12:00' }).publicMessage).toBe('وقت إغلاق التسجيل مضى.');
    expect(bad({ openAt: '2026-12-16T22:00' }).publicMessage).toBe('وقت الإغلاق يجب أن يكون بعد وقت بدء التسجيل.');
    expect(bad({ openAt: '2026-12-16T21:00' }).publicMessage).toBe('وقت الإغلاق يجب أن يكون بعد وقت بدء التسجيل.');
    expect(bad({ closeAt: '2027-02-14T12:01' }).publicMessage).toBe('وقت الإغلاق بعيد: 60 يوماً على الأكثر من الآن.');
    expect(createRaffle(db, { ...body, closeAt: '2027-02-14T12:00', commit: false }, T, null).committed).toBe(false);
    expect(bad({ openTime: '08:00', closeTime: '21:00' }).details).toEqual({ openTime: 'a raffle opened once has dates (openAt, closeAt)' });
    expect(bad({ title: '   ' }).details).toEqual({ title: '1 to 60 characters' });
    expect(bad({ title: 'ق'.repeat(61) }).details).toEqual({ title: '1 to 60 characters' });
    expect(bad({ note: 'ن'.repeat(301) }).details).toEqual({ note: '300 characters at most' });
    expect(bad({ winners: 0 }).code).toBe('VALIDATION');
    expect(bad({ perWinner: 11 }).code).toBe('VALIDATION');
    expect(bad({ draw: 'later' }).code).toBe('VALIDATION');
    expect(bad({ extra: 1 }).code).toBe('VALIDATION');
    const d = { title: 'قرعة', repeat: 'daily', draw: 'auto', poolId: 1, winners: 2, openTime: '08:00', closeTime: '21:00', commit: true };
    const badDaily = (o: Record<string, unknown>) => fails(() => createRaffle(db, { ...d, ...o }, T, null));
    expect(badDaily({ poolId: undefined, winners: undefined, cards: 'R-1' }).details).toEqual({ cards: 'a daily raffle takes its cards from a pool' });
    expect(badDaily({ closeTime: undefined }).details).toEqual({ openTime: 'openTime and closeTime (HH:MM, Yemen time)' });
    expect(badDaily({ closeTime: '08:00' }).details).toEqual({ closeTime: 'not the opening time' });
    expect(badDaily({ closeAt: '2026-12-16T21:00' }).details).toEqual({ openAt: 'a daily raffle has times (openTime, closeTime), not dates' });
    expect(badDaily({ poolId: 3 }).details).toEqual({ poolId: 'archived' });
    expect(badDaily({ poolId: 99 }).details).toEqual({ poolId: 'no such pool' });
    expect(badDaily({ openTime: '8:00' }).code).toBe('VALIDATION');
    expect(badDaily({ closeTime: '24:00' }).code).toBe('VALIDATION');
    expect(count('SELECT COUNT(*) AS n FROM raffles')).toBe(0);
    // a name is tidied, an empty announcement is none
    expect(once({ title: '  قرعة   الجمعة ', note: '   ' })).toMatchObject({ title: 'قرعة الجمعة', note: null });
  });

  it('daily: saved alone; its round of today opens at once when its hours already run, otherwise with the clock', () => {
    const f = daily();
    expect(f).toMatchObject({ repeat: 'daily', openTime: '08:00', closeTime: '21:00', status: 'active', daysOfStock: 4, next: null, pool: { available: 8 } });
    expect(f.current).toMatchObject({ day: '2026-12-16', state: 'open', openAt: iso(at(16, '08:00')), closeAt: iso(at(16, '21:00')), cards: { held: 2, given: 0, leftover: 0 } });
    const g = daily({ title: 'قرعة المساء', openTime: '18:00', closeTime: '20:00' });
    expect(g).toMatchObject({ current: null, next: { openAt: iso(at(16, '18:00')), closeAt: iso(at(16, '20:00')) }, daysOfStock: 4 });
    expect(free()).toBe(8);
    expect(raffleTick(db, at(16, '17:59'))).toEqual({ opened: 0, drawn: [], skipped: [] });
    expect(raffleTick(db, at(16, '18:00'))).toEqual({ opened: 1, drawn: [], skipped: [] });
    expect(free()).toBe(6);
    // the second tick has nothing to do
    expect(raffleTick(db, at(16, '18:00'))).toEqual({ opened: 0, drawn: [], skipped: [] });
  });
});

describe('entering (ق-11.118, ق-11.119)', () => {
  it('one entry a person a round, with a name; sent again, the name alone changes', () => {
    const r = roundOf(once());
    const a = join(who(1), r, '  أبو   خالد ');
    expect(a).toMatchObject({ ok: true, created: true, raffle: { roundId: r, state: 'open', entry: { name: 'أبو خالد', enteredAt: iso(T) }, verdict: null, cards: [], winnerNames: [] } });
    expect(join(who(1), r, 'خالد', T + 60)).toMatchObject({ ok: true, created: false, raffle: { entry: { name: 'خالد', enteredAt: iso(T) } } });
    expect(count('SELECT COUNT(*) AS n FROM raffle_entries')).toBe(1);
    expect(seen(who(1))[0]).toMatchObject({ key: `r${r}`, title: 'قرعة الخميس', winners: 2, perWinner: 1, entry: { name: 'خالد' } });
    expect(seen(who(2))[0]).toMatchObject({ entry: null });
    // never how many entered
    expect(Object.keys(seen(who(1))[0] ?? {}).sort()).toEqual(['cards', 'closeAt', 'entry', 'key', 'note', 'openAt', 'perWinner', 'raffleId', 'roundId', 'state', 'title', 'verdict', 'winnerNames', 'winners']);
  });

  it('T141.8 (ق-11.155): one entry a device; another phone on the same address is somebody else: it sees no entry, enters with its own name, and cannot touch the first one\'s', () => {
    for (const rule of ['either', 'device'] as const) {
      set('cards.repeat_by', rule);
      const r = roundOf(once({ title: `قرعة ${rule}` }));
      join(who(1), r, 'الزبون الأول');
      // the owner's report of 2026-12-24: the second customer, on the address the first one had
      const second = who(2, { ip: who(1).ip });
      expect(seen(second).find((x) => x.roundId === r), rule).toMatchObject({ state: 'open', entry: null });
      expect(join(second, r, 'الزبون الثاني'), rule).toMatchObject({ ok: true, created: true, raffle: { entry: { name: 'الزبون الثاني' } } });
      // each reads its own name, and the first one's is as he wrote it
      expect(seen(who(1)).find((x) => x.roundId === r)?.entry?.name, rule).toBe('الزبون الأول');
      expect(seen(second).find((x) => x.roundId === r)?.entry?.name, rule).toBe('الزبون الثاني');
      // sent again by a phone: its own name changes, and nothing else
      expect(join(second, r, 'أبو سالم', T + 5), rule).toMatchObject({ ok: true, created: false, raffle: { entry: { name: 'أبو سالم', enteredAt: iso(T) } } });
      expect(db.prepare('SELECT name FROM raffle_entries WHERE round_id = ? ORDER BY id').all(r), rule).toEqual([{ name: 'الزبون الأول' }, { name: 'أبو سالم' }]);
      // the same phone on another address is the same phone
      expect(join(who(1, { ip: '10.9.77.3' }), r, 'الزبون الأول'), rule).toMatchObject({ ok: true, created: false });
      expect(seen(who(1, { ip: '10.9.77.3' })).find((x) => x.roundId === r)?.entry?.name, rule).toBe('الزبون الأول');
      expect(count('SELECT COUNT(*) AS n FROM raffle_entries WHERE round_id = ?', r), rule).toBe(2);
    }
  });

  it('a browser that keeps no id is its address, among the entries made without one: it is not a phone that has an id, and a phone with an id is not it', () => {
    const r = roundOf(once());
    const noId: Person = { ...who(1), deviceId: null };
    expect(join(noId, r, 'بلا معرّف')).toMatchObject({ ok: true, created: true });
    expect(join(noId, r, 'بلا معرّف ٢')).toMatchObject({ ok: true, created: false, raffle: { entry: { name: 'بلا معرّف ٢' } } });
    // a phone with an id on that address: no entry of its own yet, and it does not take that one
    expect(seen(who(1))[0]).toMatchObject({ entry: null });
    expect(join(who(1), r, 'بمعرّف')).toMatchObject({ ok: true, created: true });
    expect(seen(noId)[0]?.entry?.name).toBe('بلا معرّف ٢');
    expect(db.prepare('SELECT device_id, name FROM raffle_entries ORDER BY id').all()).toEqual([{ device_id: null, name: 'بلا معرّف ٢' }, { device_id: dev(1), name: 'بمعرّف' }]);
    // a browser without an id on another address is another one; on an address where only phones with ids entered, it has no entry
    expect(seen({ ...who(2), deviceId: null })[0]).toMatchObject({ entry: null });
    join(who(3), r, 'الثالث');
    expect(seen({ ...who(3), deviceId: null })[0]).toMatchObject({ entry: null });
  });

  it('an address may have ADDRESS_ENTRIES_MAX entries in a round and no more: the next phone there is refused, a name is still changed, and another address or round is not touched', () => {
    expect(ADDRESS_ENTRIES_MAX).toBe(30);
    const r = roundOf(once());
    const at1 = (i: number) => who(100 + i, { ip: who(1).ip });
    for (let i = 0; i < ADDRESS_ENTRIES_MAX; i++) expect(join(at1(i), r, `مشترك ${i}`).ok, String(i)).toBe(true);
    expect(() => join(at1(99), r, 'زائد')).toThrowError(expect.objectContaining({ code: 'RATE_LIMITED', status: 429, publicMessage: 'تسجيلات كثيرة من هذه الشبكة في هذه القرعة.' }));
    expect(join(at1(3), r, 'اسم آخر')).toMatchObject({ ok: true, created: false });
    expect(join(who(2), r, 'من عنوان آخر')).toMatchObject({ ok: true, created: true });
    const other = roundOf(once({ title: 'قرعة أخرى' }));
    expect(join(at1(99), other, 'في قرعة أخرى')).toMatchObject({ ok: true, created: true });
    expect(count('SELECT COUNT(*) AS n FROM raffle_entries WHERE round_id = ? AND ip = ?', r, who(1).ip)).toBe(ADDRESS_ENTRIES_MAX);
  });

  it('only while the registration is open by the server\'s clock, and while the raffles run', () => {
    const f = once({ openAt: '2026-12-16T14:00' });
    const r = roundOf(f);
    expect(join(who(1), r, 'مشترك', at(16, '13:59'))).toMatchObject({ ok: false, reason: 'not_open', raffle: { state: 'soon', entry: null } });
    expect(join(who(1), r, 'مشترك', at(16, '14:00'))).toMatchObject({ ok: true, created: true });
    changeRaffle(db, f.id, { draw: 'manual' }, T);
    expect(join(who(2), r, 'مشترك', CLOSE)).toMatchObject({ ok: false, reason: 'closed', raffle: { state: 'waiting', entry: null } });
    expect(join(who(2), 999, 'مشترك')).toEqual({ ok: false, reason: 'gone', raffle: null });
    set('cards.raffle.enabled', false);
    expect(join(who(2), r, 'مشترك', at(16, '15:00'))).toEqual({ ok: false, reason: 'gone', raffle: null });
    set('cards.raffle.enabled', true);
    set('cards.enabled', false);
    expect(join(who(2), r, 'مشترك', at(16, '15:00'))).toEqual({ ok: false, reason: 'gone', raffle: null });
    expect(count('SELECT COUNT(*) AS n FROM raffle_entries')).toBe(1);
  });

  it('a name of 2 to 40 letters, cleaned', () => {
    const r = roundOf(once());
    expect(fails(() => join(who(1), r, 'x')).code).toBe('VALIDATION');
    expect(fails(() => join(who(1), r, 'ا'.repeat(41))).code).toBe('VALIDATION');
    expect(fails(() => enter(db, who(1), { roundId: r }, T)).code).toBe('VALIDATION');
    expect(fails(() => enter(db, who(1), { roundId: r, name: 'مشترك', extra: 1 }, T)).code).toBe('VALIDATION');
    expect(join(who(1), r, 'أبو\u202Eخالد\u200F')).toMatchObject({ ok: true, raffle: { entry: { name: 'أبو خالد' } } });
  });

});

describe('the draw (ق-11.114)', () => {
  it('by itself at the close: the winners take their cards, each a row of the log; what nobody won goes back', () => {
    const f = once({ winners: 2, perWinner: 2 });
    const r = roundOf(f);
    for (const i of [1, 2, 3]) join(who(i), r, `مشترك ${i}`, T + i);
    expect(raffleTick(db, CLOSE - 1, keep)).toEqual({ opened: 0, drawn: [], skipped: [] });
    expect(raffleTick(db, CLOSE, keep)).toEqual({ opened: 0, skipped: [], drawn: [{ roundId: r, entrants: 3, eligible: 3, excluded: 0, winners: 2, given: 4, returned: 0, leftover: 0 }] });
    expect(db.prepare('SELECT c.code, w.method, w.raffle_round_id AS rr, w.round_id, w.ip, w.device_id, w.day, w.won_at, w.seen_at, w.lead_id IS NOT NULL AS second FROM card_wins w JOIN cards c ON c.id = w.card_id ORDER BY w.id').all()).toEqual([
      { code: 'K-01', method: 'raffle', rr: r, round_id: null, ip: '10.9.1.3', device_id: dev(1), day: '2026-12-16', won_at: CLOSE, seen_at: null, second: 0 },
      { code: 'K-02', method: 'raffle', rr: r, round_id: null, ip: '10.9.1.3', device_id: dev(1), day: '2026-12-16', won_at: CLOSE, seen_at: null, second: 1 },
      { code: 'K-03', method: 'raffle', rr: r, round_id: null, ip: '10.9.2.3', device_id: dev(2), day: '2026-12-16', won_at: CLOSE, seen_at: null, second: 0 },
      { code: 'K-04', method: 'raffle', rr: r, round_id: null, ip: '10.9.2.3', device_id: dev(2), day: '2026-12-16', won_at: CLOSE, seen_at: null, second: 1 },
    ]);
    expect(one<{ a: number; b: number }>('SELECT (SELECT lead_id FROM card_wins WHERE id = 2) AS a, (SELECT lead_id FROM card_wins WHERE id = 4) AS b')).toEqual({ a: 1, b: 3 });
    expect(db.prepare('SELECT name, win_id FROM raffle_entries ORDER BY id').all()).toEqual([{ name: 'مشترك 1', win_id: 1 }, { name: 'مشترك 2', win_id: 3 }, { name: 'مشترك 3', win_id: null }]);
    const a = rafflesAdmin(db, CLOSE);
    expect(a.raffles[0]).toMatchObject({ id: f.id, status: 'done', current: null });
    expect(a.rounds[0]).toMatchObject({ id: r, state: 'drawn', cards: { held: 0, given: 4, leftover: 0 }, entrants: 3, eligible: 3, closedAt: iso(CLOSE), closedBy: null, winnersUntil: iso(CLOSE + 24 * HOUR) });
    expect(a.rounds[0]?.winnersList).toEqual([
      { entryId: 1, name: 'مشترك 1', shownName: null, hidden: false, codes: ['K-01', 'K-02'], ip: '10.9.1.3', device: 'android', enteredAt: iso(T + 1) },
      { entryId: 2, name: 'مشترك 2', shownName: null, hidden: false, codes: ['K-03', 'K-04'], ip: '10.9.2.3', device: 'android', enteredAt: iso(T + 2) },
    ]);
    expect(free()).toBe(6);
    // what each sees
    expect(seen(who(1), CLOSE)[0]).toMatchObject({ state: 'drawn', verdict: 'won', cards: [{ id: 1, code: 'K-01', wonAt: iso(CLOSE) }, { id: 2, code: 'K-02', wonAt: iso(CLOSE) }], winnerNames: ['مشترك 1', 'مشترك 2'] });
    expect(seen(who(3), CLOSE)[0]).toMatchObject({ state: 'drawn', verdict: 'lost', cards: [], winnerNames: ['مشترك 1', 'مشترك 2'] });
    expect(seen(who(9), CLOSE)[0]).toMatchObject({ state: 'drawn', entry: null, verdict: null, cards: [], winnerNames: ['مشترك 1', 'مشترك 2'] });
    // T141.8 (ق-11.154, ق-11.155; the owner's report of 2026-12-25, «نفس الكرت وصل لثلاثة فائزين»): the cards are the winning
    // phone's, wherever it is; whoever else comes on the winner's address is told nothing of the win and is shown no number
    expect(seen(who(1, { ip: '10.9.60.3' }), CLOSE)[0]).toMatchObject({ verdict: 'won', cards: [{ code: 'K-01' }, { code: 'K-02' }] });
    for (const other of [who(8, { ip: who(1).ip }), who(1, { deviceId: null }), who(2, { ip: who(1).ip, deviceId: null }), who(3, { ip: who(1).ip })]) {
      const told = seen(other, CLOSE)[0] as SubRaffle;
      expect(JSON.stringify(told), other.deviceId ?? 'no id').not.toMatch(/K-0\d/);
      expect(told.verdict === 'won', other.deviceId ?? 'no id').toBe(false);
    }
    expect(seen(who(8, { ip: who(1).ip }), CLOSE)[0]).toMatchObject({ entry: null, verdict: null, cards: [] });
    // another winner on the first one's address is himself there too
    expect(seen(who(2, { ip: who(1).ip }), CLOSE)[0]).toMatchObject({ verdict: 'won', cards: [{ code: 'K-03' }, { code: 'K-04' }] });
    db.raw.exec("INSERT INTO cards (code, pool_id, batch_id, status) VALUES ('M-09', 2, 2, 'won')");
    db.prepare("INSERT INTO card_wins (card_id, method, ip, device_id, device, day, won_at) SELECT id, 'treasure', '10.9.50.3', ?, 'ios', '2026-11-01', 5 FROM cards WHERE code = 'M-09'").run(dev(8));
    expect(seen(who(8, { ip: who(1).ip }), CLOSE)[0]).toMatchObject({ entry: null, verdict: null, cards: [] });
    // the owner's page counts who entered and who the lottery took in
    expect(rafflesAdmin(db, CLOSE).rounds[0]).toMatchObject({ entrants: 3, eligible: 3 });
  });

  it('the lottery decides, one chance a person: the order is the shuffle\'s', () => {
    const r = roundOf(once({ winners: 2 }));
    for (const i of [1, 2, 3, 4, 5]) join(who(i), r, `مشترك ${i}`, T + i);
    // a fixed lottery: the same shuffle here and there
    const fixed = (k: number) => (k * 7 + 3) % k;
    const order = shuffled([1, 2, 3, 4, 5], fixed);
    raffleTick(db, CLOSE, fixed);
    const winners = (db.prepare('SELECT id FROM raffle_entries WHERE win_id IS NOT NULL ORDER BY win_id').all() as { id: number }[]).map((x) => x.id);
    expect(winners).toEqual(order.slice(0, 2));
    expect(order.slice(0, 2)).not.toEqual([1, 2]);
    expect([...order].sort()).toEqual([1, 2, 3, 4, 5]);
  });

  it('fewer entrants than winners: all of them win, and the rest of the prize goes back to the pool', () => {
    const r = roundOf(once({ winners: 4, perWinner: 2 }));
    expect(free()).toBe(2);
    join(who(1), r);
    expect(raffleTick(db, CLOSE, keep).drawn).toEqual([{ roundId: r, entrants: 1, eligible: 1, excluded: 0, winners: 1, given: 2, returned: 6, leftover: 0 }]);
    expect(free()).toBe(8);
    expect(card('K-03')).toEqual({ status: 'available', rr: null, pool: 1 });
    expect(card('K-01')).toEqual({ status: 'won', rr: r, pool: 1 });
  });

  it('never more winners than were announced, whatever the round holds', () => {
    const r = roundOf(once({ winners: 2 }));
    // a card more than the prize, held for the round by hand
    db.prepare("UPDATE cards SET status = 'reserved', raffle_round_id = ? WHERE code = 'K-03'").run(r);
    for (const i of [1, 2, 3]) join(who(i), r, 'مشترك', T + i);
    expect(raffleTick(db, CLOSE, keep).drawn).toEqual([{ roundId: r, entrants: 3, eligible: 3, excluded: 0, winners: 2, given: 2, returned: 1, leftover: 0 }]);
    expect(card('K-03')).toEqual({ status: 'available', rr: null, pool: 1 });
  });

  it('nobody entered: drawn with no winner, everything back', () => {
    const r = roundOf(once());
    expect(raffleTick(db, CLOSE).drawn).toEqual([{ roundId: r, entrants: 0, eligible: 0, excluded: 0, winners: 0, given: 0, returned: 2, leftover: 0 }]);
    expect(free()).toBe(10);
    expect(rafflesAdmin(db, CLOSE).rounds[0]).toMatchObject({ state: 'drawn', entrants: 0, eligible: 0, winnersList: [] });
    // nothing to tell anybody: no winner is named, nobody entered (ق-11.139)
    expect(seen(who(1), CLOSE)).toEqual([]);
  });

  it('by the owner\'s button: the round waits at its close, and he draws; early too, among those who entered so far', () => {
    const f = once({ draw: 'manual' });
    const r = roundOf(f);
    join(who(1), r);
    expect(raffleTick(db, CLOSE + 5, keep)).toEqual({ opened: 0, drawn: [], skipped: [] });
    const a = rafflesAdmin(db, CLOSE + 5);
    expect(a.rounds[0]).toMatchObject({ state: 'waiting' });
    expect(a.alerts).toEqual({ waiting: 1, skipped: [] });
    expect(seen(who(1), CLOSE + 5)[0]).toMatchObject({ state: 'waiting', verdict: null });
    const d = drawRound(db, r, CLOSE + 600, 'fares', keep);
    expect(d.result).toEqual({ roundId: r, entrants: 1, eligible: 1, excluded: 0, winners: 1, given: 1, returned: 1, leftover: 0 });
    expect(d.round).toMatchObject({ state: 'drawn', closedAt: iso(CLOSE + 600), closedBy: 'fares' });
    expect(rafflesAdmin(db, CLOSE + 600).alerts.waiting).toBe(0);
    expect(fails(() => drawRound(db, r, CLOSE + 700, 'fares')).publicMessage).toBe('سُحبت هذه القرعة من قبل.');
    expect(fails(() => drawRound(db, 999, T, 'fares')).code).toBe('NOT_FOUND');

    // early, while its registration is still open: it ends there
    const g = roundOf(once({ title: 'قرعة ثانية' }, T + 10));
    join(who(2), g, 'مشترك', T + 20);
    expect(drawRound(db, g, T + 30, 'fares', keep).result).toMatchObject({ entrants: 1, winners: 1 });
    expect(join(who(3), g, 'مشترك', T + 40)).toMatchObject({ ok: false, reason: 'closed' });
    expect(one<{ day: string }>('SELECT day FROM card_wins WHERE raffle_round_id = ?', g).day).toBe('2026-12-16');
  });

  it('not before its registration opened, and not while the cards or the raffles are switched off', () => {
    const r = roundOf(once({ openAt: '2026-12-16T14:00', draw: 'manual' }));
    expect(fails(() => drawRound(db, r, at(16, '13:00'), 'fares')).publicMessage).toBe('لم يبدأ التسجيل في هذه القرعة بعد.');
    set('cards.raffle.enabled', false);
    expect(fails(() => drawRound(db, r, at(16, '15:00'), 'fares')).publicMessage).toBe('القرعة موقوفة من طرق التوزيع: شغّلها ثم اسحب.');
    set('cards.raffle.enabled', true);
    set('cards.enabled', false);
    expect(fails(() => drawRound(db, r, at(16, '15:00'), 'fares')).publicMessage).toBe('الكروت المجانية موقوفة من الزر العام: شغّلها ثم اسحب.');
    expect(held(r)).toBe(2);
  });

  it('switched off at the close, a round that draws by itself waits; it draws when the cards are back', () => {
    const r = roundOf(once());
    join(who(1), r);
    set('cards.enabled', false);
    expect(raffleProblem(db)).toBe('system_off');
    expect(raffleTick(db, CLOSE + 60, keep)).toEqual({ opened: 0, drawn: [], skipped: [] });
    expect(raffleLook(db, CLOSE + 60, who(1))).toEqual({ status: 'hidden' });
    expect(held(r)).toBe(2);
    set('cards.enabled', true);
    set('cards.raffle.enabled', false);
    expect(raffleProblem(db)).toBe('off');
    expect(raffleTick(db, CLOSE + 90, keep).drawn).toEqual([]);
    set('cards.raffle.enabled', true);
    expect(raffleProblem(db)).toBeNull();
    // a server that was down at the close: the draw when it comes back, the win on the day it happens
    expect(raffleTick(db, at(17, '03:00'), keep).drawn).toEqual([{ roundId: r, entrants: 1, eligible: 1, excluded: 0, winners: 1, given: 1, returned: 1, leftover: 0 }]);
    expect(one<{ day: string; won_at: number }>('SELECT day, won_at FROM card_wins')).toEqual({ day: '2026-12-17', won_at: at(17, '03:00') });
  });

  it('T141.8 (ق-11.156): one chance an address, however many entries it has: three private windows of one phone are one chance, and one of them stands for the address, chosen by the lottery; a card of another way keeps nobody out', () => {
    const r = roundOf(once({ winners: 3 }));
    // the first address enters three times (a phone, a private window, another browser); two more subscribers once each
    join(who(1), r, 'الأول', T + 1);
    join(who(11, { ip: who(1).ip }), r, 'الأول خفي', T + 2);
    join(who(12, { ip: who(1).ip }), r, 'الأول متصفح', T + 3);
    join(who(2), r, 'الثاني', T + 4);
    join(who(3), r, 'الثالث', T + 5);
    // the second wins the lucky hour before the close: the raffle does not look at it (ق-11.150)
    expect(lucky(who(2), T + 100).ok).toBe(true);
    set('cards.repeat_by', 'device');
    set('cards.raffle.repeat_days', 7);
    expect(rafflesAdmin(db, CLOSE - 1).rounds[0]).toMatchObject({ entrants: 5, eligible: 3, excluded: 0 });
    // the owner's list marks the entries that share an address, and those alone
    expect(raffleEntries(db, r).items.map((e) => [e.name, e.shared])).toEqual([['الأول', true], ['الأول خفي', true], ['الأول متصفح', true], ['الثاني', false], ['الثالث', false]]);
    expect(changeEntryName(db, 2, { hidden: false })).toMatchObject({ shared: true });
    expect(changeEntryName(db, 4, { hidden: false })).toMatchObject({ shared: false });
    // three prizes, five entries, three addresses: every address wins one, and the first address one only
    const asked: number[] = [];
    const lottery = (k: number) => {
      asked.push(k);
      return k - 1;
    };
    expect(raffleTick(db, CLOSE, lottery).drawn).toEqual([{ roundId: r, entrants: 5, eligible: 3, excluded: 0, winners: 3, given: 3, returned: 0, leftover: 0 }]);
    // the lottery was asked once for the address of three (which of them), then for the order of the three chances
    expect(asked).toEqual([3, 3, 2]);
    expect(db.prepare('SELECT name FROM raffle_entries WHERE win_id IS NOT NULL ORDER BY id').all()).toEqual([{ name: 'الأول متصفح' }, { name: 'الثاني' }, { name: 'الثالث' }]);
    expect(count("SELECT COUNT(*) AS n FROM card_wins WHERE method = 'raffle' AND ip = ?", who(1).ip)).toBe(1);
    // the windows that did not stand for the address read what anybody who did not win reads; only the one that won has the card
    expect(seen(who(1), CLOSE)[0]).toMatchObject({ verdict: 'lost', cards: [] });
    expect(seen(who(11, { ip: who(1).ip }), CLOSE)[0]).toMatchObject({ verdict: 'lost', cards: [] });
    expect(seen(who(12, { ip: who(1).ip }), CLOSE)[0]).toMatchObject({ verdict: 'won', cards: [{ code: expect.stringMatching(/^K-/) }] });
    expect(rafflesAdmin(db, CLOSE).rounds[0]).toMatchObject({ entrants: 5, eligible: 3, excluded: 0 });
  });

  it('T141.8: more entries do not make an address likelier to win: over many draws, an address with five entries wins as often as each address with one', () => {
    const wins = { many: 0, a: 0, b: 0, c: 0 };
    let seed = 7;
    // a small generator of its own, so the test is the same every time
    const lottery = (k: number) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * k);
    };
    const ROUNDS = 400;
    for (let i = 0; i < ROUNDS; i++) {
      db.raw.exec("DELETE FROM raffle_entries; DELETE FROM card_wins; UPDATE cards SET status = 'available', raffle_round_id = NULL WHERE pool_id = 1; DELETE FROM raffle_rounds; DELETE FROM raffles;");
      const r = roundOf(once({ winners: 1 }));
      for (let k = 0; k < 5; k++) join(who(40 + k, { ip: '10.9.40.3' }), r, `نافذة ${k}`, T + k);
      join(who(1), r, 'ألف', T + 6);
      join(who(2), r, 'باء', T + 7);
      join(who(3), r, 'جيم', T + 8);
      drawRound(db, r, CLOSE, 'fares', lottery);
      const ip = one<{ ip: string }>('SELECT ip FROM raffle_entries WHERE win_id IS NOT NULL').ip;
      wins[ip === '10.9.40.3' ? 'many' : ip === who(1).ip ? 'a' : ip === who(2).ip ? 'b' : 'c']++;
    }
    // a quarter each (100 of 400), give or take; by entries it would be five in eight (250)
    for (const [k, v] of Object.entries(wins)) expect(v, k).toBeGreaterThan(70);
    for (const [k, v] of Object.entries(wins)) expect(v, k).toBeLessThan(130);
  });

  it('its own cards nobody won wait for the owner: into a pool, or out of the database', () => {
    const f = createRaffle(db, { title: 'قرعة العيد', repeat: 'once', draw: 'auto', cards: 'R-1\nR-2\nR-3\nR-4', perWinner: 2, closeAt: '2026-12-16T21:00', commit: true }, T, 'fares').raffle as RaffleAdmin;
    const r = roundOf(f);
    join(who(1), r);
    expect(fails(() => raffleLeftover(db, r, { action: 'delete' }, T)).publicMessage).toBe('القرعة ما زالت مفتوحة: الكروت الباقية تُدار بعد السحب أو الإلغاء.');
    expect(raffleTick(db, CLOSE, keep).drawn).toEqual([{ roundId: r, entrants: 1, eligible: 1, excluded: 0, winners: 1, given: 2, returned: 0, leftover: 2 }]);
    expect(rafflesAdmin(db, CLOSE).rounds[0]).toMatchObject({ cards: { held: 0, given: 2, leftover: 2 } });
    expect(card('R-3')).toEqual({ status: 'available', rr: r, pool: null });
    expect(fails(() => raffleLeftover(db, r, { action: 'move', poolId: 3 }, CLOSE)).details).toEqual({ poolId: 'archived' });
    expect(fails(() => raffleLeftover(db, r, { action: 'move', poolId: 99 }, CLOSE)).details).toEqual({ poolId: 'no such pool' });
    expect(fails(() => raffleLeftover(db, r, { action: 'burn' }, CLOSE)).code).toBe('VALIDATION');
    const moved = raffleLeftover(db, r, { action: 'move', poolId: 2 }, CLOSE);
    expect(moved).toMatchObject({ moved: 2, deleted: 0, round: { cards: { leftover: 0 } } });
    expect(card('R-3')).toEqual({ status: 'available', rr: null, pool: 2 });
    expect(card('R-1')).toEqual({ status: 'won', rr: r, pool: null });

    const g = roundOf(createRaffle(db, { title: 'قرعة أخرى', repeat: 'once', draw: 'auto', cards: 'S-1\nS-2', closeAt: '2026-12-17T21:00', commit: true }, CLOSE, 'fares').raffle as RaffleAdmin);
    cancelRaffleRound(db, g, CLOSE + 5, 'fares');
    expect(raffleLeftover(db, g, { action: 'delete' }, CLOSE + 10)).toMatchObject({ moved: 0, deleted: 2 });
    expect(count("SELECT COUNT(*) AS n FROM cards WHERE code LIKE 'S-%'")).toBe(0);
  });
});

describe('cancelling (ق-11.114)', () => {
  it('before the draw: the pool\'s cards go back, those who entered are told for a day, a raffle opened once is done', () => {
    const f = once();
    const r = roundOf(f);
    join(who(1), r);
    const c = cancelRaffleRound(db, r, T + 100, 'fares');
    expect(c).toMatchObject({ returned: 2, round: { state: 'cancelled', closedAt: iso(T + 100), closedBy: 'fares', cards: { held: 0, given: 0, leftover: 0 }, entrants: 1, eligible: null } });
    expect(free()).toBe(10);
    expect(rafflesAdmin(db, T + 100).raffles[0]).toMatchObject({ id: f.id, status: 'done', current: null });
    expect(seen(who(1), T + 200)).toMatchObject([{ state: 'cancelled', entry: { name: 'مشترك' }, verdict: null }]);
    expect(seen(who(2), T + 200)).toEqual([]);
    expect(seen(who(1), T + 100 + DAY)).toEqual([]);
    expect(join(who(2), r, 'مشترك', T + 200)).toMatchObject({ ok: false, reason: 'closed' });
    expect(raffleTick(db, CLOSE)).toEqual({ opened: 0, drawn: [], skipped: [] });
    expect(fails(() => cancelRaffleRound(db, r, T + 300, 'fares')).publicMessage).toBe('أُلغيت هذه القرعة من قبل.');
    expect(fails(() => drawRound(db, r, T + 300, 'fares')).publicMessage).toBe('أُلغيت هذه القرعة.');
    expect(fails(() => changeRaffle(db, f.id, { title: 'اسم' }, T + 300)).publicMessage).toBe('انتهت هذه القرعة: لا يتغيّر فيها شيء.');
  });

  it('not after the draw; while it waits for the owner or before it opens, yes', () => {
    const r = roundOf(once());
    raffleTick(db, CLOSE);
    expect(fails(() => cancelRaffleRound(db, r, CLOSE + 5, 'fares')).publicMessage).toBe('سُحبت هذه القرعة: لا تُلغى.');
    const w = roundOf(once({ title: 'يدوية', draw: 'manual', closeAt: '2026-12-17T21:00' }, CLOSE));
    expect(cancelRaffleRound(db, w, at(17, '22:00'), 'fares').round.state).toBe('cancelled');
    const s = roundOf(once({ title: 'لاحقة', openAt: '2026-12-19T08:00', closeAt: '2026-12-19T21:00' }, CLOSE));
    expect(cancelRaffleRound(db, s, CLOSE + 9, 'fares').round.state).toBe('cancelled');
    expect(free()).toBe(10);
  });

  it('a daily raffle goes on: today\'s round cancelled does not open again today, tomorrow\'s does', () => {
    const f = daily();
    cancelRaffleRound(db, roundOf(f), T + 100, 'fares');
    expect(free()).toBe(10);
    expect(raffleTick(db, T + 200)).toEqual({ opened: 0, drawn: [], skipped: [] });
    expect(rafflesAdmin(db, T + 200).raffles[0]).toMatchObject({ status: 'active', current: null });
    expect(raffleTick(db, at(17, '08:00'))).toEqual({ opened: 1, drawn: [], skipped: [] });
    expect(rafflesAdmin(db, at(17, '08:00')).raffles[0]?.current).toMatchObject({ day: '2026-12-17', state: 'open' });
  });
});

describe('the daily raffle (ق-11.113, ق-11.120)', () => {
  it('a round a day, at its hours: drawn at its close, the next opened the next day with its own prize', () => {
    const f = daily();
    const first = roundOf(f);
    join(who(1), first);
    expect(raffleTick(db, at(16, '21:00'), keep)).toEqual({ opened: 0, skipped: [], drawn: [{ roundId: first, entrants: 1, eligible: 1, excluded: 0, winners: 1, given: 1, returned: 1, leftover: 0 }] });
    expect(rafflesAdmin(db, at(16, '22:00')).raffles[0]).toMatchObject({ status: 'active', current: null, next: { openAt: iso(at(17, '08:00')), closeAt: iso(at(17, '21:00')) }, daysOfStock: 4, pool: { available: 9 } });
    expect(raffleTick(db, at(17, '08:00'))).toEqual({ opened: 1, drawn: [], skipped: [] });
    const second = rafflesAdmin(db, at(17, '08:00')).raffles[0]?.current;
    expect(second).toMatchObject({ day: '2026-12-17', state: 'open', openAt: iso(at(17, '08:00')), closeAt: iso(at(17, '21:00')), cards: { held: 2, given: 0, leftover: 0 }, entrants: 0 });
    expect(second?.id).not.toBe(first);
    // yesterday's entry is not today's
    expect(seen(who(1), at(17, '09:00')).find((x) => x.roundId === second?.id)).toMatchObject({ entry: null });
  });

  it('a day whose whole hours passed while nothing ran is not made up for', () => {
    daily({ openTime: '18:00', closeTime: '20:00' });
    expect(raffleTick(db, at(16, '20:00'))).toEqual({ opened: 0, drawn: [], skipped: [] });
    expect(raffleTick(db, at(17, '10:00'))).toEqual({ opened: 0, drawn: [], skipped: [] });
    expect(count('SELECT COUNT(*) AS n FROM raffle_rounds')).toBe(0);
    expect(raffleTick(db, at(17, '19:59'))).toEqual({ opened: 1, drawn: [], skipped: [] });
    expect(one<{ day: string; open_at: number; close_at: number }>('SELECT day, open_at, close_at FROM raffle_rounds')).toEqual({ day: '2026-12-17', open_at: at(17, '18:00'), close_at: at(17, '20:00') });
  });

  it('the hours past midnight: one round, named by the day it opens, drawn the next day', () => {
    const f = daily({ openTime: '22:00', closeTime: '01:00' }, at(16, '23:00'));
    expect(f.current).toMatchObject({ day: '2026-12-16', openAt: iso(at(16, '22:00')), closeAt: iso(at(17, '01:00')) });
    join(who(1), roundOf(f), 'مشترك', at(17, '00:30'));
    expect(raffleTick(db, at(17, '00:59'), keep).drawn).toEqual([]);
    expect(raffleTick(db, at(17, '01:00'), keep).drawn).toHaveLength(1);
    expect(one<{ day: string }>('SELECT day FROM card_wins').day).toBe('2026-12-17');
    expect(raffleTick(db, at(17, '22:00')).opened).toBe(1);
  });

  it('no cards enough for the whole prize: the day is passed over and told to the owner; cards uploaded in time open it', () => {
    const f = daily({ winners: 4, perWinner: 2, openTime: '18:00', closeTime: '21:00' });
    db.raw.exec("UPDATE cards SET status = 'won' WHERE code IN ('K-01', 'K-02', 'K-03')");
    expect(raffleTick(db, at(16, '18:00'))).toEqual({ opened: 0, drawn: [], skipped: [{ raffleId: f.id, day: '2026-12-16', reason: 'stock' }] });
    // told once, not at every tick
    expect(raffleTick(db, at(16, '18:01'))).toEqual({ opened: 0, drawn: [], skipped: [] });
    const a = rafflesAdmin(db, at(16, '18:02'));
    expect(a.raffles[0]).toMatchObject({ status: 'active', current: null, skipped: { day: '2026-12-16', reason: 'stock' }, daysOfStock: 0, next: null });
    expect(a.alerts).toEqual({ waiting: 0, skipped: [{ raffleId: f.id, title: 'قرعة اليوم', day: '2026-12-16', reason: 'stock' }] });
    expect(count('SELECT COUNT(*) AS n FROM raffle_rounds')).toBe(0);
    expect(free()).toBe(7);
    // nothing is promised to subscribers
    expect(seen(who(1), at(16, '18:02'))).toEqual([]);
    expect(seen(who(1), at(16, '22:00'))).toEqual([]);
    db.raw.exec("INSERT INTO cards (code, pool_id, batch_id) VALUES ('K-11', 1, 1)");
    expect(raffleTick(db, at(16, '19:00'))).toEqual({ opened: 1, drawn: [], skipped: [] });
    const b = rafflesAdmin(db, at(16, '19:00'));
    expect(b.raffles[0]).toMatchObject({ skipped: null, current: { day: '2026-12-16', openAt: iso(at(16, '18:00')), closeAt: iso(at(16, '21:00')), cards: { held: 8 } } });
    expect(b.alerts.skipped).toEqual([]);
    // nobody entered: the whole prize is back, and the next day opens with it
    expect(raffleTick(db, at(16, '21:00')).drawn[0]).toMatchObject({ returned: 8 });
    db.raw.exec("UPDATE cards SET status = 'won' WHERE code = 'K-11'");
    // no cards enough again: a new day told
    expect(raffleTick(db, at(17, '18:00')).skipped).toEqual([{ raffleId: f.id, day: '2026-12-17', reason: 'stock' }]);
    expect(rafflesAdmin(db, at(17, '18:00')).raffles[0]).toMatchObject({ skipped: { day: '2026-12-17', reason: 'stock' } });
  });

  it('two daily raffles passed over: each is told once, whatever the other does', () => {
    const a = daily({ title: 'الأولى', winners: 20, openTime: '18:00', closeTime: '21:00' });
    expect(raffleTick(db, at(16, '18:00')).skipped).toEqual([{ raffleId: a.id, day: '2026-12-16', reason: 'stock' }]);
    const b = daily({ title: 'الثانية', winners: 30, openTime: '18:00', closeTime: '21:00' }, at(16, '17:59'));
    // the second is new, the first was told
    expect(raffleTick(db, at(16, '18:01')).skipped).toEqual([{ raffleId: b.id, day: '2026-12-16', reason: 'stock' }]);
    expect(raffleTick(db, at(16, '18:02')).skipped).toEqual([]);
  });

  it('its pool archived: passed over; yesterday\'s round still waiting for the owner: passed over until he draws', () => {
    const f = daily({ draw: 'manual' });
    const first = roundOf(f);
    expect(raffleTick(db, at(17, '08:00')).skipped).toEqual([{ raffleId: f.id, day: '2026-12-17', reason: 'waiting' }]);
    expect(rafflesAdmin(db, at(17, '08:01')).alerts).toEqual({ waiting: 1, skipped: [{ raffleId: f.id, title: 'قرعة اليوم', day: '2026-12-17', reason: 'waiting' }] });
    drawRound(db, first, at(17, '09:00'), 'fares');
    expect(raffleTick(db, at(17, '09:01'))).toEqual({ opened: 1, drawn: [], skipped: [] });
    expect(rafflesAdmin(db, at(17, '09:01')).alerts).toEqual({ waiting: 0, skipped: [] });
    drawRound(db, rafflesAdmin(db, at(17, '09:01')).raffles[0]?.current?.id ?? 0, at(17, '10:00'), 'fares');
    db.raw.exec('UPDATE card_pools SET archived = 1 WHERE id = 1');
    expect(raffleTick(db, at(18, '08:00')).skipped).toEqual([{ raffleId: f.id, day: '2026-12-18', reason: 'pool' }]);
    db.raw.exec('UPDATE card_pools SET archived = 0 WHERE id = 1');
    expect(raffleTick(db, at(18, '08:30')).opened).toBe(1);
  });

  it('stopped: no new round, the open one goes on to its draw; going on again, the next hours open', () => {
    const f = daily();
    const r = roundOf(f);
    join(who(1), r);
    expect(changeRaffle(db, f.id, { status: 'stopped' }, T + 10)).toMatchObject({ status: 'stopped', next: null, current: { id: r, state: 'open' } });
    expect(raffleTick(db, at(16, '21:00'), keep).drawn).toHaveLength(1);
    expect(raffleTick(db, at(17, '08:00'))).toEqual({ opened: 0, drawn: [], skipped: [] });
    expect(seen(who(2), at(17, '09:00')).filter((x) => x.state !== 'drawn')).toEqual([]);
    expect(changeRaffle(db, f.id, { status: 'active' }, at(17, '09:00'))).toMatchObject({ status: 'active' });
    expect(raffleTick(db, at(17, '09:01')).opened).toBe(1);
  });

  it('a raffle stopped is not told as passed over; going on again, or a new prize, looks at its day afresh', () => {
    const f = daily({ winners: 6, perWinner: 2, openTime: '18:00', closeTime: '21:00' });
    raffleTick(db, at(16, '18:00'));
    expect(rafflesAdmin(db, at(16, '18:01')).alerts.skipped).toHaveLength(1);
    expect(changeRaffle(db, f.id, { status: 'stopped' }, at(16, '18:02'))).toMatchObject({ status: 'stopped', skipped: { day: '2026-12-16', reason: 'stock' } });
    expect(rafflesAdmin(db, at(16, '18:03')).alerts.skipped).toEqual([]);
    expect(changeRaffle(db, f.id, { title: 'اسم آخر' }, at(16, '18:04'))).toMatchObject({ skipped: { day: '2026-12-16', reason: 'stock' } });
    expect(changeRaffle(db, f.id, { status: 'active' }, at(16, '18:05'))).toMatchObject({ status: 'active', skipped: null });
    // still no cards enough: told again; a prize the pool can give opens it
    expect(raffleTick(db, at(16, '18:06')).skipped).toHaveLength(1);
    expect(changeRaffle(db, f.id, { winners: 2 }, at(16, '18:07'))).toMatchObject({ skipped: null, winners: 2 });
    expect(raffleTick(db, at(16, '18:08')).opened).toBe(1);
  });

  it('its prize, pool and hours change from the next round; the open round keeps what it opened with', () => {
    const f = daily();
    const r = roundOf(f);
    const g = changeRaffle(db, f.id, { winners: 1, perWinner: 2, poolId: 2, openTime: '10:00', closeTime: '11:00', draw: 'manual', hotspot: false, title: 'قرعة الصباح', note: 'نص جديد' }, T + 10);
    expect(g).toMatchObject({ title: 'قرعة الصباح', note: 'نص جديد', draw: 'manual', hotspot: false, winners: 1, perWinner: 2, openTime: '10:00', closeTime: '11:00', pool: { id: 2, available: 2 }, daysOfStock: 1 });
    expect(g.current).toMatchObject({ id: r, winners: 2, perWinner: 1, pool: { id: 1 }, closeAt: iso(at(16, '21:00')), cards: { held: 2 } });
    // its draw is the raffle's as it is now: by the owner's button
    expect(raffleTick(db, at(16, '21:00')).drawn).toEqual([]);
    drawRound(db, r, at(16, '21:05'), 'fares');
    expect(raffleTick(db, at(17, '10:00')).opened).toBe(1);
    expect(rafflesAdmin(db, at(17, '10:00')).raffles[0]?.current).toMatchObject({ winners: 1, perWinner: 2, pool: { id: 2 }, openAt: iso(at(17, '10:00')), closeAt: iso(at(17, '11:00')), cards: { held: 2 } });
    expect(free(2)).toBe(0);
    expect(changeRaffle(db, f.id, { note: null }, at(17, '10:01')).note).toBeNull();
  });

  it('what may change, and what may not', () => {
    const d = daily();
    expect(fails(() => changeRaffle(db, d.id, { closeTime: '08:00' }, T)).details).toEqual({ closeTime: 'not the opening time' });
    expect(fails(() => changeRaffle(db, d.id, { poolId: 3 }, T)).details).toEqual({ poolId: 'archived' });
    expect(fails(() => changeRaffle(db, d.id, { poolId: 99 }, T)).details).toEqual({ poolId: 'no such pool' });
    expect(fails(() => changeRaffle(db, d.id, {}, T)).code).toBe('VALIDATION');
    expect(fails(() => changeRaffle(db, d.id, { status: 'done' }, T)).code).toBe('VALIDATION');
    expect(fails(() => changeRaffle(db, d.id, { title: '' }, T)).details).toEqual({ title: '1 to 60 characters' });
    expect(fails(() => changeRaffle(db, 999, { title: 'اسم' }, T)).code).toBe('NOT_FOUND');
    set('cards.daily_cap', 5);
    expect(fails(() => changeRaffle(db, d.id, { winners: 3, perWinner: 2 }, T)).publicMessage).toBe('جائزة القرعة 6 كرتاً، والسقف اليومي 5: صغّر الجائزة أو ارفع السقف.');
    expect(changeRaffle(db, d.id, { winners: 5 }, T).winners).toBe(5);
    // a raffle opened once: its name, its text, its draw, the hotspot; never its prize or its dates
    const o = once({ title: 'مرة' });
    expect(changeRaffle(db, o.id, { title: 'مرة واحدة', note: 'نص', draw: 'manual', hotspot: false }, T)).toMatchObject({ title: 'مرة واحدة', note: 'نص', draw: 'manual', hotspot: false });
    const e = fails(() => changeRaffle(db, o.id, { winners: 3, status: 'stopped' }, T));
    expect(e.publicMessage).toBe('جائزة القرعة ومواعيدها لا تتغيّر بعد فتحها: ألغها وافتح غيرها.');
    expect(e.details).toEqual({ status: 'a daily raffle only', winners: 'a daily raffle only' });
    expect(rafflesAdmin(db, T).raffles.find((x) => x.id === o.id)).toMatchObject({ winners: 2 });
  });
});

describe('the day\'s cap (ق-11.117)', () => {
  it('a raffle\'s prize is held from the cap of the day it closes, from its opening: the lucky hour cannot eat it', () => {
    set('cards.daily_cap', 5);
    expect(capRoom(db, T)).toEqual({ limit: 5, room: 5 });
    const r = roundOf(once({ winners: 3 }));
    expect(capUsed(db, T)).toBe(3);
    expect(capRoom(db, T)).toEqual({ limit: 5, room: 2 });
    expect(lucky(who(11), T + 1).ok).toBe(true);
    expect(lucky(who(12), T + 2).ok).toBe(true);
    expect(lucky(who(13), T + 3)).toMatchObject({ ok: false, reason: 'daily_cap' });
    // the draw gives what was held, whatever the lucky hour took
    for (const i of [1, 2, 3]) join(who(i), r, 'مشترك', T + 10 + i);
    expect(raffleTick(db, CLOSE, keep).drawn[0]).toMatchObject({ winners: 3, given: 3 });
    expect(capUsed(db, CLOSE)).toBe(5);
    // the next day starts empty
    expect(capUsed(db, at(17, '00:00'))).toBe(0);
  });

  it('cancelled, its share is free again; drawn with fewer entrants, only what it gave counts', () => {
    set('cards.daily_cap', 4);
    const a = roundOf(once({ winners: 4 }));
    expect(lucky(who(11), T + 1)).toMatchObject({ ok: false, reason: 'daily_cap' });
    cancelRaffleRound(db, a, T + 2, 'fares');
    expect(capUsed(db, T)).toBe(0);
    expect(lucky(who(11), T + 3).ok).toBe(true);
    const b = roundOf(once({ title: 'ثانية', winners: 3 }, T + 4));
    expect(capUsed(db, T)).toBe(4);
    join(who(1), b, 'مشترك', T + 5);
    expect(raffleTick(db, CLOSE, keep).drawn[0]).toMatchObject({ winners: 1, given: 1, returned: 2 });
    // one of the lucky hour, one of the raffle: two of its three are free again
    expect(capUsed(db, CLOSE)).toBe(2);
    expect(capRoom(db, CLOSE)).toEqual({ limit: 4, room: 2 });
  });

  it('a prize is counted on the day its registration closes, not on the day it was opened', () => {
    set('cards.daily_cap', 3);
    once({ winners: 3, closeAt: '2026-12-17T21:00' });
    expect(capUsed(db, T)).toBe(0);
    expect(capUsed(db, at(17, '10:00'))).toBe(3);
    expect(lucky(who(11), T + 1).ok).toBe(true);
    expect(lucky(who(12), at(17, '10:00'))).toMatchObject({ ok: false, reason: 'daily_cap' });
    // the close at midnight is the next day's
    once({ title: 'منتصف الليل', winners: 1, closeAt: '2026-12-19T00:00' });
    expect(capUsed(db, at(18, '23:59'))).toBe(0);
    expect(capUsed(db, at(19, '00:00'))).toBe(1);
  });

  it('a raffle that does not fit the cap of its day is refused; a daily one that never could, too', () => {
    set('cards.daily_cap', 5);
    lucky(who(11), T - HOUR);
    expect(fails(() => once({ winners: 5 })).publicMessage).toBe('الباقي من السقف اليومي ليوم السحب 4 كرتاً، وجائزة القرعة 5: صغّر الجائزة أو ارفع السقف.');
    expect(fails(() => once({ winners: 3, perWinner: 2 })).publicMessage).toBe('جائزة القرعة 6 كرتاً، والسقف اليومي 5: صغّر الجائزة أو ارفع السقف.');
    // tomorrow's cap is whole
    expect(once({ winners: 5, closeAt: '2026-12-17T21:00' }).winners).toBe(5);
    expect(fails(() => once({ title: 'ثانية', winners: 1, closeAt: '2026-12-17T20:00' })).code).toBe('CONFLICT');
    expect(fails(() => daily({ winners: 6 })).publicMessage).toBe('جائزة القرعة 6 كرتاً، والسقف اليومي 5: صغّر الجائزة أو ارفع السقف.');
    expect(count('SELECT COUNT(*) AS n FROM raffles')).toBe(1);
    expect(free()).toBe(5);
  });

  it('a daily round the day\'s cap has no room for is passed over, and opens when there is room', () => {
    set('cards.daily_cap', 3);
    const f = daily({ winners: 3, openTime: '18:00', closeTime: '21:00' });
    lucky(who(11), T);
    expect(raffleTick(db, at(16, '18:00')).skipped).toEqual([{ raffleId: f.id, day: '2026-12-16', reason: 'cap' }]);
    set('cards.daily_cap', 4);
    expect(raffleTick(db, at(16, '18:05'))).toEqual({ opened: 1, drawn: [], skipped: [] });
    expect(capRoom(db, at(16, '18:05'))).toEqual({ limit: 4, room: 0 });
  });

  it('the lucky hour and the watching gift see the same cap: what a raffle holds is not theirs to give', () => {
    db.raw.exec("INSERT INTO cards (code, pool_id, batch_id) VALUES ('M-03', 2, 2), ('M-04', 2, 2), ('M-05', 2, 2), ('M-06', 2, 2)");
    for (const [k, v] of [['cards.daily_cap', 5], ['cards.lucky.pool', 2], ['cards.lucky.start', '11:00'], ['cards.lucky.minutes', 120], ['cards.lucky.count', 6], ['cards.treasure.enabled', true], ['cards.treasure.pool', 2]] as const) set(k, v);
    expect(luckyState(db, T, null)).toMatchObject({ status: 'open', remaining: 5 });
    expect(noBoxReason(db, readTreasureSettings(db), who(20), T)).toBeNull();
    const r = roundOf(once({ winners: 3 }));
    // three of the five are the raffle's from its opening
    expect(luckyState(db, T, null)).toMatchObject({ status: 'open', remaining: 2, endedBy: null });
    lucky(who(11), T + 1);
    lucky(who(12), T + 2);
    expect(luckyState(db, T + 3, null)).toMatchObject({ status: 'ended', remaining: 0, endedBy: 'daily_cap' });
    expect(noBoxReason(db, readTreasureSettings(db), who(20), T + 3)).toBe('daily_cap');
    // the raffle cancelled: its three are free again for both
    cancelRaffleRound(db, r, T + 4, 'fares');
    expect(luckyState(db, T + 5, null)).toMatchObject({ status: 'open', remaining: 3 });
    expect(noBoxReason(db, readTreasureSettings(db), who(20), T + 5)).toBeNull();
  });

  it('a daily round past midnight is counted on the day it closes; a cap lowered under what is held leaves no room, never less', () => {
    set('cards.daily_cap', 2);
    const f = daily({ openTime: '22:00', closeTime: '01:00' });
    // the 16th is full with the lucky hour's cards; the round closes on the 17th, whose cap is whole
    lucky(who(11), T);
    lucky(who(12), T + 1);
    expect(capRoom(db, at(16, '21:00'))).toEqual({ limit: 2, room: 0 });
    expect(raffleTick(db, at(16, '22:00'))).toEqual({ opened: 1, drawn: [], skipped: [] });
    expect(capRoom(db, at(17, '00:30'))).toEqual({ limit: 2, room: 0 });
    set('cards.daily_cap', 1);
    expect(capRoom(db, at(17, '00:30'))).toEqual({ limit: 1, room: 0 });
    // held from before the cap was lowered: the draw still gives it
    join(who(1), rafflesAdmin(db, at(16, '23:00')).raffles[0]?.current?.id ?? 0, 'مشترك', at(16, '23:00'));
    join(who(2), rafflesAdmin(db, at(16, '23:00')).raffles[0]?.current?.id ?? 0, 'مشترك', at(16, '23:01'));
    expect(raffleTick(db, at(17, '01:00'), keep).drawn[0]).toMatchObject({ winners: 2, given: 2 });
    expect(f.id).toBe(1);
  });

  it('the cap counts cards: a prize of two winners with three cards each holds six', () => {
    set('cards.daily_cap', 8);
    once({ winners: 2, perWinner: 3 });
    expect(capUsed(db, T)).toBe(6);
    expect(capRoom(db, T)).toEqual({ limit: 8, room: 2 });
    expect(fails(() => once({ title: 'ثانية', winners: 1, perWinner: 3 })).publicMessage).toBe('الباقي من السقف اليومي ليوم السحب 2 كرتاً، وجائزة القرعة 3: صغّر الجائزة أو ارفع السقف.');
  });

  it('with no cap nothing is counted against a raffle', () => {
    expect(capRoom(db, T)).toBeNull();
    expect(once({ winners: 10 }).winners).toBe(10);
  });
});

describe('winning again: left out at the draw, silently (T141.7; ق-11.148 to ق-11.153)', () => {
  /** A raffle opened once, one winner unless said, closing on that day at that hour; `p` enters it, the earliest first. */
  const round = (day: number, hhmm: string, p: Person[], body: Record<string, unknown> = {}): number => {
    const opened = Math.min(T, at(day, hhmm) - HOUR);
    const r = roundOf(once({ title: `قرعة ${day} ${hhmm}`, winners: 1, closeAt: `2026-12-${String(day).padStart(2, '0')}T${hhmm}`, ...body }, opened));
    p.forEach((x, i) => join(x, r, `مشترك ${i + 1}`, opened + 1 + i));
    return r;
  };
  const drawAt = (r: number, now: number) => drawRound(db, r, now, 'fares', keep).result;
  const winnersOf = (r: number) => (db.prepare('SELECT device_id FROM raffle_entries WHERE round_id = ? AND win_id IS NOT NULL ORDER BY id').all(r) as { device_id: string }[]).map((x) => x.device_id);
  const flagged = (r: number) => (db.prepare('SELECT device_id FROM raffle_entries WHERE round_id = ? AND excluded = 1 ORDER BY id').all(r) as { device_id: string }[]).map((x) => x.device_id);
  const adminRound = (r: number, now: number) => rafflesAdmin(db, now).rounds.find((x) => x.id === r) as RaffleAdmin['current'] & object;
  /** Every raffle and every win gone, the pool's cards free again. */
  const again = () => db.raw.exec("DELETE FROM raffle_entries; DELETE FROM card_wins; UPDATE cards SET status = 'available', raffle_round_id = NULL WHERE pool_id = 1; DELETE FROM raffle_rounds; DELETE FROM raffles;");
  /** who(1) wins a raffle that closes on the 16th at 21:00. */
  const firstWin = (): number => {
    const r = round(16, '21:00', [who(1)]);
    expect(drawAt(r, CLOSE)).toMatchObject({ winners: 1, excluded: 0 });
    return r;
  };

  it('the days are the raffle\'s own: 3 unless the owner says, 0 to 365, 0 for nobody; the general rule\'s days and switch are not read', () => {
    expect(REPEAT_DAYS_DEFAULT).toBe(3);
    db.prepare("DELETE FROM settings WHERE key = 'cards.raffle.repeat_days'").run();
    expect(rafflesAdmin(db, T).settings).toEqual({ enabled: true, winnersHours: 24, repeatDays: 3 });
    for (const [stored, read] of [[0, 0], [1, 1], [365, 365], [366, 3], [-1, 3], [1.5, 3], ['7', 3], [null, 3]] as const) {
      set('cards.raffle.repeat_days', stored);
      expect(rafflesAdmin(db, T).settings.repeatDays, String(stored)).toBe(read);
    }
    // with nothing stored the draw works by 3 days: the 16th's winner is out on the 19th and in on the 20th
    db.prepare("DELETE FROM settings WHERE key = 'cards.raffle.repeat_days'").run();
    set('cards.repeat_block', false);
    set('cards.repeat_days', 30);
    firstWin();
    expect(drawAt(round(19, '21:00', [who(1), who(2)]), at(19, '21:00'))).toMatchObject({ entrants: 2, eligible: 1, excluded: 1 });
    expect(drawAt(round(20, '21:00', [who(3), who(1)]), at(20, '21:00'))).toMatchObject({ entrants: 2, eligible: 2, excluded: 0 });
    // the general rule on, with more days: the raffle does not follow it
    set('cards.repeat_block', true);
    expect(drawAt(round(21, '21:00', [who(1), who(4)]), at(21, '21:00'))).toMatchObject({ entrants: 2, eligible: 2, excluded: 0 });
  });

  it('everybody enters, also yesterday\'s winner, and a phone is told nothing of it: before the draw and after it the winner left out reads what anybody who did not win reads', () => {
    set('cards.raffle.repeat_days', 3);
    set('cards.repeat_block', true);
    firstWin();
    const r = round(17, '21:00', [], { winners: 1 });
    const now = at(17, '10:00');
    // not entered yet: the registration is open to both alike
    const plain = (p: Person, t: number) => seen(p, t).find((x) => x.roundId === r) as SubRaffle;
    expect(plain(who(1), now)).toEqual(plain(who(2), now));
    expect(join(who(2), r, 'خالد', now)).toMatchObject({ ok: true, created: true });
    const a = join(who(1), r, 'فارس', now + 1);
    expect(a).toMatchObject({ ok: true, created: true, raffle: { state: 'open', entry: { name: 'فارس' }, verdict: null } });
    join(who(3), r, 'سالم', now + 2);
    // the same fields, and nothing that tells: the two differ by the name and the moment alone
    const strip = (x: SubRaffle) => ({ ...x, entry: null });
    expect(Object.keys(plain(who(1), now + 5)).sort()).toEqual(['cards', 'closeAt', 'entry', 'key', 'note', 'openAt', 'perWinner', 'raffleId', 'roundId', 'state', 'title', 'verdict', 'winnerNames', 'winners']);
    expect(strip(plain(who(1), now + 5))).toEqual(strip(plain(who(3), now + 5)));
    expect(JSON.stringify(raffleLook(db, now + 5, who(1)))).not.toMatch(/exclu|blocked|eligible|again|repeat/i);
    // the draw: the earliest entry that is in wins; the one left out and the one who lost read the same
    expect(drawAt(r, at(17, '21:00'))).toEqual({ roundId: r, entrants: 3, eligible: 2, excluded: 1, winners: 1, given: 1, returned: 0, leftover: 0 });
    expect(winnersOf(r)).toEqual([dev(2)]);
    const after = at(17, '21:01');
    expect(plain(who(1), after)).toMatchObject({ state: 'drawn', verdict: 'lost', cards: [], entry: { name: 'فارس' } });
    expect(strip(plain(who(1), after))).toEqual(strip(plain(who(3), after)));
    expect(JSON.stringify(raffleLook(db, after, who(1)))).not.toMatch(/exclu|blocked|eligible|again|repeat/i);
    // his own cards say nothing new either
    expect(myCards(db, who(1), after).items.map((c) => c.raffle)).toEqual(['قرعة 16 21:00']);
  });

  it('a daily raffle, 1 day: yesterday\'s winners are out of today\'s draw and in again tomorrow; who was left out is written on the entry', () => {
    set('cards.raffle.repeat_days', 1);
    const f = daily({ winners: 2 });
    const today = (now: number) => (rafflesAdmin(db, now).raffles.find((x) => x.id === f.id) as RaffleAdmin).current?.id as number;
    const all = [1, 2, 3, 4].map((i) => who(i));
    // the 16th: the first two win
    all.forEach((p, i) => join(p, today(T), `مشترك ${i + 1}`, T + i));
    const r16 = today(T);
    expect(raffleTick(db, at(16, '21:00'), keep).drawn).toEqual([{ roundId: r16, entrants: 4, eligible: 4, excluded: 0, winners: 2, given: 2, returned: 0, leftover: 0 }]);
    expect(winnersOf(r16)).toEqual([dev(1), dev(2)]);
    // the 17th: they enter as ever, and the other two win
    raffleTick(db, at(17, '08:00'));
    const r17 = today(at(17, '08:00'));
    all.forEach((p, i) => expect(join(p, r17, `مشترك ${i + 1}`, at(17, '09:00') + i)).toMatchObject({ ok: true, created: true }));
    expect(raffleTick(db, at(17, '21:00'), keep).drawn).toEqual([{ roundId: r17, entrants: 4, eligible: 2, excluded: 2, winners: 2, given: 2, returned: 0, leftover: 0 }]);
    expect(winnersOf(r17)).toEqual([dev(3), dev(4)]);
    expect(flagged(r17)).toEqual([dev(1), dev(2)]);
    expect(flagged(r16)).toEqual([]);
    // each round's own number, in the owner's list of rounds
    expect([adminRound(r16, at(17, '21:01')), adminRound(r17, at(17, '21:01'))].map((x) => [x.eligible, x.excluded])).toEqual([[4, 0], [2, 2]]);
    // the 18th: the 16th's winners are in again, the 17th's are out
    raffleTick(db, at(18, '08:00'));
    const r18 = today(at(18, '08:00'));
    all.forEach((p, i) => join(p, r18, `مشترك ${i + 1}`, at(18, '09:00') + i));
    expect(raffleTick(db, at(18, '21:00'), keep).drawn[0]).toMatchObject({ eligible: 2, excluded: 2, winners: 2 });
    expect(winnersOf(r18)).toEqual([dev(1), dev(2)]);
    expect(flagged(r18)).toEqual([dev(3), dev(4)]);
  });

  it('the days are the rounds\' closing days on the Yemen calendar, not the seconds of the draws: a draw a moment earlier or later than yesterday\'s changes nothing', () => {
    set('cards.raffle.repeat_days', 1);
    // yesterday's round drew 19 seconds after its close; today's draws on the second, 23:59:41 later
    const y = round(16, '21:00', [who(1)]);
    expect(raffleTick(db, CLOSE + 19, keep).drawn[0]).toMatchObject({ roundId: y, winners: 1 });
    const t = round(17, '21:00', [who(1), who(2)]);
    expect(raffleTick(db, at(17, '21:00'), keep).drawn[0]).toMatchObject({ roundId: t, eligible: 1, excluded: 1 });
    expect(winnersOf(t)).toEqual([dev(2)]);
    // and the other way: yesterday's on the second, today's 40 seconds late
    const u = round(18, '21:00', [who(2), who(3)]);
    expect(raffleTick(db, at(18, '21:00') + 40, keep).drawn[0]).toMatchObject({ roundId: u, eligible: 1, excluded: 1 });
    expect(winnersOf(u)).toEqual([dev(3)]);
  });

  it('counted in whole days: with N days the winner is out of the rounds that close on his day and on the N days after it, and in from the next', () => {
    for (const [days, lastOut] of [[1, 17], [3, 19], [7, 23]] as const) {
      again();
      set('cards.raffle.repeat_days', days);
      firstWin();
      // another raffle that closes the same day, later
      expect(drawAt(round(16, '23:00', [who(1)]), at(16, '23:00')), `${days}: the same day`).toMatchObject({ eligible: 0, excluded: 1, winners: 0 });
      // the last day out: at its first minute and at its last
      expect(drawAt(round(lastOut, '00:00', [who(1)]), at(lastOut, '00:00')), `${days}: the last day, its first minute`).toMatchObject({ eligible: 0, excluded: 1 });
      expect(drawAt(round(lastOut, '23:59', [who(1)]), at(lastOut, '23:59')), `${days}: the last day, its last minute`).toMatchObject({ eligible: 0, excluded: 1 });
      // the next day, from its first minute, though that is a minute later
      expect(drawAt(round(lastOut + 1, '00:00', [who(1)]), at(lastOut + 1, '00:00')), `${days}: the day after`).toMatchObject({ eligible: 1, excluded: 0, winners: 1 });
    }
  });

  it('midnight is the Yemen calendar\'s: a round that closes at 00:30 is the new day\'s, 23:59 the old one\'s', () => {
    set('cards.raffle.repeat_days', 1);
    // won a round that closed on the 15th at 23:50 (20:50 UTC)
    const first = round(15, '23:50', [who(1)], {});
    drawAt(first, at(15, '23:50'));
    // the 16th at 23:59 is a day after; the 17th at 00:30, two days after though 24 hours and 40 minutes passed
    expect(drawAt(round(16, '23:59', [who(1), who(2)]), at(16, '23:59'))).toMatchObject({ eligible: 1, excluded: 1 });
    expect(drawAt(round(17, '00:30', [who(1), who(3)]), at(17, '00:30'))).toMatchObject({ eligible: 2, excluded: 0 });
    // and a round won at the first second of a day is that day's: out through the whole next day, in from the one after
    again();
    drawAt(round(16, '00:00', [who(1)]), at(16, '00:00'));
    expect(drawAt(round(17, '23:59', [who(1), who(2)]), at(17, '23:59'))).toMatchObject({ eligible: 1, excluded: 1 });
    expect(drawAt(round(18, '00:00', [who(1), who(3)]), at(18, '00:00'))).toMatchObject({ eligible: 2, excluded: 0 });
  });

  it('a draw the owner makes late or early moves nothing: the round\'s closing day counts', () => {
    set('cards.raffle.repeat_days', 1);
    // closed on the 16th, drawn by his button the next morning
    const late = round(16, '21:00', [who(1)], { draw: 'manual' });
    expect(drawAt(late, at(17, '10:00'))).toMatchObject({ winners: 1 });
    expect(one<{ day: string }>('SELECT day FROM card_wins WHERE raffle_round_id = ?', late).day).toBe('2026-12-17');
    // the 18th's round is two days after the 16th's, though the card is of the 17th
    expect(drawAt(round(18, '21:00', [who(1), who(5)]), at(18, '21:00'))).toMatchObject({ eligible: 2, excluded: 0 });
    // closes on the 22nd, drawn early on the 19th: its winner is out from then on, until a day after the 22nd
    const early = round(22, '21:00', [who(2)], { draw: 'manual' });
    expect(drawAt(early, at(19, '12:00'))).toMatchObject({ winners: 1 });
    expect(drawAt(round(19, '21:00', [who(2), who(6)]), at(19, '21:00'))).toMatchObject({ eligible: 1, excluded: 1 });
    expect(drawAt(round(21, '21:00', [who(2), who(7)]), at(21, '21:00'))).toMatchObject({ eligible: 1, excluded: 1 });
    expect(drawAt(round(23, '21:00', [who(2), who(8)]), at(23, '21:00'))).toMatchObject({ eligible: 1, excluded: 1 });
    expect(drawAt(round(24, '21:00', [who(2), who(9)]), at(24, '21:00'))).toMatchObject({ eligible: 2, excluded: 0 });
  });

  it('who is left out never wins, also when fewer are in than the prize: the rest of the prize goes back', () => {
    set('cards.raffle.repeat_days', 3);
    firstWin();
    expect(free()).toBe(9);
    // three winners announced; the winner left out and one more entered
    const r = round(17, '21:00', [who(1), who(2)], { winners: 3 });
    expect(free()).toBe(6);
    expect(drawAt(r, at(17, '21:00'))).toEqual({ roundId: r, entrants: 2, eligible: 1, excluded: 1, winners: 1, given: 1, returned: 2, leftover: 0 });
    expect(winnersOf(r)).toEqual([dev(2)]);
    expect(free()).toBe(8);
    // everybody who entered is left out: nobody wins, everything back, whatever the lottery
    const all = round(18, '21:00', [who(1), who(2)], { winners: 2 });
    expect(drawRound(db, all, at(18, '21:00'), 'fares', () => 0).result).toEqual({ roundId: all, entrants: 2, eligible: 0, excluded: 2, winners: 0, given: 0, returned: 2, leftover: 0 });
    expect(winnersOf(all)).toEqual([]);
    expect(free()).toBe(8);
    expect(seen(who(1), at(18, '21:01')).find((x) => x.roundId === all)).toMatchObject({ verdict: 'lost' });
  });

  it('only a raffle\'s card counts: the lucky hour\'s and the treasure\'s winners are in, whatever the general rule says', () => {
    set('cards.raffle.repeat_days', 7);
    set('cards.repeat_block', true);
    set('cards.repeat_days', 30);
    expect(lucky(who(1), T - HOUR).ok).toBe(true);
    db.prepare("INSERT INTO card_wins (card_id, method, ip, device_id, device, day, won_at) SELECT id, 'treasure', ?, ?, 'android', '2026-12-16', ? FROM cards WHERE code = 'M-02'").run(who(2).ip, dev(2), T - HOUR);
    db.raw.exec("UPDATE cards SET status = 'won' WHERE code = 'M-02'");
    const r = round(16, '21:00', [who(1), who(2)], { winners: 2 });
    expect(adminRound(r, T)).toMatchObject({ entrants: 2, eligible: 2, excluded: 0 });
    expect(drawAt(r, CLOSE)).toMatchObject({ eligible: 2, excluded: 0, winners: 2 });
  });

  it('the person is the general rule\'s (cards.repeat_by): the device alone, or the device or the address; an entry without a device\'s id is its address', () => {
    for (const by of ['device', 'either'] as const) {
      again();
      set('cards.repeat_by', by);
      set('cards.raffle.repeat_days', 3);
      firstWin();
      const sameDeviceElsewhere = who(1, { ip: '10.9.71.3' });
      const otherDeviceThere = who(2, { ip: who(1).ip });
      const noIdThere: Person = { ...who(3, { ip: who(1).ip }), deviceId: null };
      // each in a round of its own (one entry an address a round): who is left out
      const out = (p: Person, day: number) => drawAt(round(day, '12:00', [p]), at(day, '12:00')).excluded;
      expect(out(sameDeviceElsewhere, 17), `${by}: his phone on another address`).toBe(1);
      expect(out(otherDeviceThere, 18), `${by}: another phone on his address`).toBe(by === 'either' ? 1 : 0);
      expect(out(noIdThere, 19), `${by}: a browser without an id on his address`).toBe(1);
    }
    // two entries of one address (made before ق-11.138), the earlier one's phone a winner: by «the device alone» the
    // other phone is somebody else and has the address's chance; by «either» the address is out
    for (const by of ['device', 'either'] as const) {
      again();
      set('cards.repeat_by', by);
      firstWin();
      const r = round(17, '12:00', [who(1), who(6)]);
      db.prepare('INSERT INTO raffle_entries (round_id, ip, device_id, device, name, entered_at) VALUES (?, ?, ?, ?, ?, ?)').run(r, who(1).ip, dev(2), 'android', 'جاره', T + 1);
      expect(drawAt(r, at(17, '12:00')), by).toMatchObject({ entrants: 3, eligible: by === 'device' ? 2 : 1, excluded: by === 'device' ? 1 : 2, winners: 1 });
      expect(winnersOf(r), by).toEqual([by === 'device' ? dev(2) : dev(6)]);
    }
    // an entry without an id that won: its address is left out, and a phone with an id there by «either» alone
    for (const by of ['device', 'either'] as const) {
      again();
      set('cards.repeat_by', by);
      const noId: Person = { ...who(1), deviceId: null };
      drawAt(round(16, '21:00', [noId]), CLOSE);
      expect(drawAt(round(17, '12:00', [noId]), at(17, '12:00')).excluded, by).toBe(1);
      expect(drawAt(round(18, '12:00', [who(2, { ip: who(1).ip })]), at(18, '12:00')).excluded, by).toBe(by === 'either' ? 1 : 0);
      expect(drawAt(round(19, '12:00', [who(5)]), at(19, '12:00')).excluded, by).toBe(0);
    }
  });

  it('0 days: nobody is left out, and the same person may win day after day', () => {
    set('cards.raffle.repeat_days', 0);
    firstWin();
    const r = round(16, '23:00', [who(1), who(2)]);
    expect(adminRound(r, T)).toMatchObject({ eligible: 2, excluded: 0 });
    expect(drawAt(r, at(16, '23:00'))).toMatchObject({ eligible: 2, excluded: 0, winners: 1 });
    expect(winnersOf(r)).toEqual([dev(1)]);
    expect(flagged(r)).toEqual([]);
  });

  it('the owner is told, and he alone: how many the draw takes in and leaves out while the round is open, and who; after the draw, as it was then', () => {
    set('cards.raffle.repeat_days', 3);
    firstWin();
    const r = round(17, '21:00', [who(1), who(2), who(3)], { winners: 1, draw: 'manual' });
    const now = at(17, '12:00');
    expect(adminRound(r, now)).toMatchObject({ state: 'open', entrants: 3, eligible: 2, excluded: 1 });
    const list = () => raffleEntries(db, r).items.map((e) => [e.name, e.excluded, e.won]);
    expect(list()).toEqual([['مشترك 1', true, false], ['مشترك 2', false, false], ['مشترك 3', false, false]]);
    expect(raffleEntries(db, r).items.map((e) => e.shared)).toEqual([false, false, false]);
    // nothing is written before the draw
    expect(flagged(r)).toEqual([]);
    // a name corrected: the answer carries the same mark
    expect(changeEntryName(db, one<{ id: number }>('SELECT id FROM raffle_entries WHERE round_id = ? AND device_id = ?', r, dev(1)).id, { shownName: 'أبو خالد' })).toMatchObject({ shownName: 'أبو خالد', excluded: true });
    expect(changeEntryName(db, one<{ id: number }>('SELECT id FROM raffle_entries WHERE round_id = ? AND device_id = ?', r, dev(2)).id, { hidden: false })).toMatchObject({ excluded: false });
    // the owner changes the days before the draw: the numbers follow at once
    set('cards.raffle.repeat_days', 0);
    expect(adminRound(r, now)).toMatchObject({ eligible: 3, excluded: 0 });
    expect(list().map((x) => x[1])).toEqual([false, false, false]);
    set('cards.raffle.repeat_days', 3);
    // waiting for his button: still as it stands
    expect(adminRound(r, at(17, '21:05'))).toMatchObject({ state: 'waiting', entrants: 3, eligible: 2, excluded: 1 });
    expect(drawAt(r, at(17, '21:10'))).toMatchObject({ entrants: 3, eligible: 2, excluded: 1, winners: 1 });
    // after the draw: what was, whatever the days become
    set('cards.raffle.repeat_days', 0);
    expect(adminRound(r, at(17, '21:11'))).toMatchObject({ state: 'drawn', entrants: 3, eligible: 2, excluded: 1 });
    expect(list()).toEqual([['مشترك 1', true, false], ['مشترك 2', false, true], ['مشترك 3', false, false]]);
    expect(changeEntryName(db, one<{ id: number }>('SELECT id FROM raffle_entries WHERE round_id = ? AND device_id = ?', r, dev(1)).id, { hidden: true })).toMatchObject({ excluded: true });
    // a cancelled round has no such numbers
    set('cards.raffle.repeat_days', 3);
    const c = round(18, '21:00', [who(2), who(4)]);
    expect(adminRound(c, at(18, '10:00'))).toMatchObject({ eligible: 1, excluded: 1 });
    cancelRaffleRound(db, c, at(18, '10:01'), 'fares');
    expect(adminRound(c, at(18, '10:02'))).toMatchObject({ state: 'cancelled', eligible: null, excluded: null });
    expect(raffleEntries(db, c).items.map((e) => e.excluded)).toEqual([false, false]);
  });

  it('a round\'s own winners are not left out of it, and a round cancelled gave nothing to count', () => {
    set('cards.raffle.repeat_days', 3);
    const r = round(16, '21:00', [who(1), who(2)], { winners: 2 });
    drawAt(r, CLOSE);
    // asked again after its draw, for its own list: nobody was left out
    expect(adminRound(r, CLOSE + 1)).toMatchObject({ eligible: 2, excluded: 0 });
    expect(raffleEntries(db, r).items.map((e) => e.excluded)).toEqual([false, false]);
  });
});

describe('the general repeat rule and the raffle (ق-11.118 as ق-11.150 left it)', () => {
  it('a raffle\'s winner is refused by the lucky hour for the general rule\'s days, and shown the card they have; the raffle itself refuses nobody', () => {
    const r = roundOf(once({ winners: 1 }));
    join(who(1), r);
    raffleTick(db, CLOSE, keep);
    const again = lucky(who(1), CLOSE + HOUR);
    expect(again).toMatchObject({ ok: false, reason: 'repeat', earlier: { method: 'raffle', code: 'K-01', wonAt: CLOSE }, againAt: CLOSE + 7 * DAY });
    expect(lucky(who(1), CLOSE + 7 * DAY - 1)).toMatchObject({ ok: false, reason: 'repeat' });
    // the next raffle takes his entry like anybody's
    const next = roundOf(once({ title: 'التالية', closeAt: '2026-12-18T21:00' }, CLOSE + HOUR));
    expect(join(who(1), next, 'مشترك', CLOSE + 2 * HOUR)).toMatchObject({ ok: true, created: true });
    expect(lucky(who(1), CLOSE + 7 * DAY).ok).toBe(true);
  });
});

describe('«كروتي», the winners\' log and "where is this card" (ق-11.123)', () => {
  it('a raffle\'s cards wait for the congratulations panel, together under one prize, with the raffle\'s name', () => {
    const r = roundOf(once({ winners: 1, perWinner: 2 }));
    join(who(1), r);
    raffleTick(db, CLOSE, keep);
    const mine = myCards(db, who(1), CLOSE + 60);
    expect(mine.items).toEqual([
      { id: 2, code: 'K-02', method: 'raffle', match: null, raffle: 'قرعة الخميس', tier: null, prize: 1, wonAt: iso(CLOSE), seen: false },
      { id: 1, code: 'K-01', method: 'raffle', match: null, raffle: 'قرعة الخميس', tier: null, prize: 1, wonAt: iso(CLOSE), seen: false },
    ]);
    expect(myCards(db, who(2), CLOSE + 60).items).toEqual([]);
    expect(markSeen(db, who(1), { ids: [1, 2] }, CLOSE + 70)).toEqual({ marked: 2 });
    expect(myCards(db, who(1), CLOSE + 80).items.map((c) => c.seen)).toEqual([true, true]);
    // a draw's card has no prize and no raffle
    lucky(who(5), T);
    expect(myCards(db, who(5), T + 1).items[0]).toMatchObject({ method: 'lucky', raffle: null, prize: null, seen: true });
  });

  it('the log names the raffle, filters by it, and a card held for a raffle says so', () => {
    const r = roundOf(once({ winners: 1 }));
    lucky(who(5), T);
    join(who(1), r);
    expect(findCard(db, { code: 'K-01' })).toMatchObject({ status: 'reserved', pool: { id: 1 }, raffle: 'قرعة الخميس', raffleRoundId: r, roundId: null, match: null, win: null });
    raffleTick(db, CLOSE, keep);
    const wins = listWins(db, { method: 'raffle' });
    expect(wins.total).toBe(1);
    expect(wins.items[0]).toMatchObject({ code: 'K-01', method: 'raffle', raffle: 'قرعة الخميس', raffleRoundId: r, roundId: null, match: null, pool: { id: 1, name: 'عادي 200' }, ip: '10.9.1.3', deviceTag: dev(1).slice(0, 6) });
    expect(listWins(db, { method: 'lucky' }).items[0]).toMatchObject({ raffle: null, raffleRoundId: null });
    expect(listWins(db, {}).total).toBe(2);
    expect(findCard(db, { code: 'K-01' })).toMatchObject({ status: 'won', raffle: 'قرعة الخميس', win: { method: 'raffle', raffle: 'قرعة الخميس' } });
    expect(overview(db, CLOSE).totals).toMatchObject({ wonToday: 2, wonTotal: 2, reserved: 0 });
  });
});

describe('the names (ق-11.119)', () => {
  it('the owner sees who entered, corrects a name or hides it; the home page shows the winners as he left them, for his hours', () => {
    const r = roundOf(once({ winners: 3 }));
    for (const i of [1, 2, 3]) join(who(i), r, `مشترك ${i}`, T + i);
    expect(raffleEntries(db, r)).toEqual({
      total: 3,
      items: [1, 2, 3].map((i) => ({ entryId: i, name: `مشترك ${i}`, shownName: null, hidden: false, ip: `10.9.${i}.3`, device: 'android', deviceTag: dev(i).slice(0, 6), enteredAt: iso(T + i), won: false, excluded: false, shared: false })),
    });
    expect(changeEntryName(db, 1, { shownName: '  أبو   خالد ' })).toMatchObject({ entryId: 1, name: 'مشترك 1', shownName: 'أبو خالد', hidden: false });
    expect(changeEntryName(db, 2, { hidden: true })).toMatchObject({ entryId: 2, hidden: true });
    expect(fails(() => changeEntryName(db, 3, {})).code).toBe('VALIDATION');
    expect(fails(() => changeEntryName(db, 3, { shownName: 'x' })).code).toBe('VALIDATION');
    expect(fails(() => changeEntryName(db, 99, { hidden: true })).code).toBe('NOT_FOUND');
    expect(fails(() => raffleEntries(db, 99)).code).toBe('NOT_FOUND');
    raffleTick(db, CLOSE, keep);
    expect(seen(who(9), CLOSE)[0]?.winnerNames).toEqual(['أبو خالد', 'مشترك 3']);
    expect(raffleEntries(db, r).items.map((e) => e.won)).toEqual([true, true, true]);
    // back to the person's own word, and shown again
    changeEntryName(db, 1, { shownName: null });
    changeEntryName(db, 2, { hidden: false });
    expect(seen(who(9), CLOSE)[0]?.winnerNames).toEqual(['مشترك 1', 'مشترك 2', 'مشترك 3']);
    // for the hours of the setting, from the draw
    expect(seen(who(9), CLOSE + 24 * HOUR - 1)[0]?.winnerNames).toHaveLength(3);
    expect(seen(who(9), CLOSE + 24 * HOUR)).toEqual([]);
    // those who entered keep their verdict for two days, without the names
    expect(seen(who(1), CLOSE + 24 * HOUR)[0]).toMatchObject({ verdict: 'won', winnerNames: [] });
    expect(seen(who(1), CLOSE + 2 * DAY)).toEqual([]);
  });

  it('the owner sets a drawn round\'s hours, or hides its names now', () => {
    set('cards.raffle.winners_hours', 2);
    const r = roundOf(once({ winners: 1 }));
    join(who(1), r);
    expect(fails(() => changeRaffleRound(db, r, { winnersHours: 5 }, T)).publicMessage).toBe('أسماء الفائزين تُضبط بعد السحب.');
    raffleTick(db, CLOSE, keep);
    expect(rafflesAdmin(db, CLOSE).rounds[0]?.winnersUntil).toBe(iso(CLOSE + 2 * HOUR));
    expect(changeRaffleRound(db, r, { winnersHours: 48 }, CLOSE + 60).winnersUntil).toBe(iso(CLOSE + 48 * HOUR));
    expect(seen(who(9), CLOSE + 47 * HOUR)[0]?.winnerNames).toEqual(['مشترك']);
    expect(changeRaffleRound(db, r, { hideWinners: true }, CLOSE + 3 * HOUR).winnersUntil).toBe(iso(CLOSE + 3 * HOUR));
    expect(seen(who(9), CLOSE + 3 * HOUR)).toEqual([]);
    expect(changeRaffleRound(db, r, { winnersHours: 0 }, CLOSE + 4 * HOUR).winnersUntil).toBe(iso(CLOSE));
    expect(fails(() => changeRaffleRound(db, r, {}, CLOSE)).code).toBe('VALIDATION');
    const gone = roundOf(once({ title: 'ملغاة', closeAt: '2026-12-17T21:00' }, CLOSE + 5 * HOUR));
    cancelRaffleRound(db, gone, CLOSE + 5 * HOUR + 1, 'fares');
    expect(fails(() => changeRaffleRound(db, gone, { winnersHours: 5 }, CLOSE + 6 * HOUR)).publicMessage).toBe('أسماء الفائزين تُضبط بعد السحب.');
    expect(fails(() => changeRaffleRound(db, r, { winnersHours: 5, hideWinners: true }, CLOSE)).code).toBe('VALIDATION');
    expect(fails(() => changeRaffleRound(db, r, { winnersHours: 721 }, CLOSE)).code).toBe('VALIDATION');
    set('cards.raffle.winners_hours', 0);
    const g = roundOf(once({ title: 'بلا أسماء', winners: 1, closeAt: '2026-12-18T21:00' }, at(18, '10:00')));
    join(who(2), g, 'مشترك', at(18, '11:00'));
    raffleTick(db, at(18, '21:00'), keep);
    expect(seen(who(9), at(18, '21:00'))).toEqual([]);
  });
});

describe('what a subscriber is shown (ق-11.121)', () => {
  it('nothing while the cards or the raffles are switched off', () => {
    once();
    set('cards.raffle.enabled', false);
    expect(raffleLook(db, T, who(1))).toEqual({ status: 'hidden' });
    set('cards.raffle.enabled', true);
    expect(raffleLook(db, T, who(1))).toMatchObject({ status: 'active', now: iso(T) });
    expect(raffleLook(db, T, who(1))).toMatchObject({ raffles: [{ state: 'open' }] });
  });

  it('open first, then waiting, then about to open; a daily raffle between two rounds with its next hours', () => {
    once({ title: 'مفتوحة' });
    once({ title: 'تنتظر', draw: 'manual', closeAt: '2026-12-16T13:00' });
    once({ title: 'قريبة', openAt: '2026-12-18T08:00', closeAt: '2026-12-18T21:00' });
    once({ title: 'بعيدة', openAt: '2026-12-25T08:00', closeAt: '2026-12-25T21:00' });
    daily({ title: 'يومية', openTime: '18:00', closeTime: '20:00', note: 'كل مساء' });
    const l = seen(who(1), at(16, '14:00'));
    expect(l.map((x) => [x.title, x.state])).toEqual([['مفتوحة', 'open'], ['تنتظر', 'waiting'], ['يومية', 'soon'], ['قريبة', 'soon']]);
    expect(l[2]).toEqual({ roundId: null, raffleId: expect.any(Number), key: expect.stringMatching(/^f\d+$/), title: 'يومية', note: 'كل مساء', state: 'soon', openAt: iso(at(16, '18:00')), closeAt: iso(at(16, '20:00')), winners: 2, perWinner: 1, entry: null, verdict: null, cards: [], winnerNames: [] });
    // a week before it opens, the far one shows
    expect(seen(who(1), at(18, '08:01')).some((x) => x.title === 'بعيدة')).toBe(true);
    // while its hours run the daily raffle is its round
    const open = seen(who(1), at(16, '18:30')).find((x) => x.title === 'يومية');
    expect(open).toMatchObject({ state: 'open', roundId: expect.any(Number), key: expect.stringMatching(/^r\d+$/) });
  });
});

describe('a light card after the draw (T141.5; ق-11.139 to ق-11.142, the owner\'s report of 2026-12-19)', () => {
  const titles = (l: SubRaffle[]) => l.map((x) => [x.key, x.state, x.verdict, x.winnerNames.length]);

  it('a daily raffle: last night\'s result for everybody with the names and its next round after it; yesterday\'s for its winner alone, without names, once a newer round was drawn', () => {
    // names shown 30 hours: yesterday's would still be named at tonight's draw, and goes all the same
    set('cards.raffle.winners_hours', 30);
    const f = daily({ winners: 3 });
    const r1 = roundOf(f);
    for (const i of [1, 2, 3, 4]) join(who(i), r1, `أمس ${i}`, T + i);
    expect(raffleTick(db, CLOSE, keep).drawn).toMatchObject([{ roundId: r1, winners: 3 }]);
    // last night, 21:05: everybody is told the result with the names, then the next round, of the same raffle
    const stranger = seen(who(9), at(16, '21:05'));
    expect(titles(stranger)).toEqual([[`r${r1}`, 'drawn', null, 3], [`f${f.id}`, 'soon', null, 0]]);
    expect(stranger.map((x) => x.raffleId)).toEqual([f.id, f.id]);
    expect(seen(who(4), at(16, '21:05'))[0]).toMatchObject({ verdict: 'lost', winnerNames: ['أمس 1', 'أمس 2', 'أمس 3'] });

    // today, registration open: the new round first, last night's result still told for the owner's hours
    raffleTick(db, at(17, '08:00'), keep);
    const r2 = db.prepare('SELECT id FROM raffle_rounds WHERE raffle_id = ? ORDER BY id DESC').get(f.id) as { id: number };
    for (const i of [5, 6, 7, 8]) join(who(i), r2.id, `اليوم ${i}`, at(17, '09:00') + i);
    expect(titles(seen(who(9), at(17, '12:00')))).toEqual([[`r${r2.id}`, 'open', null, 0], [`r${r1}`, 'drawn', null, 3]]);
    expect(seen(who(4), at(17, '12:00'))[1]).toMatchObject({ key: `r${r1}`, verdict: 'lost' });

    // tonight's draw: yesterday's result goes from everybody at once, before its hours are over (until 17 21:00 + 0)
    expect(titles(seen(who(9), at(17, '20:59')))).toEqual([[`r${r2.id}`, 'open', null, 0], [`r${r1}`, 'drawn', null, 3]]);
    raffleTick(db, at(17, '21:00'), keep);
    const tonight = seen(who(9), at(17, '21:05'));
    expect(titles(tonight)).toEqual([[`r${r2.id}`, 'drawn', null, 3], [`f${f.id}`, 'soon', null, 0]]);
    expect(tonight.map((x) => x.raffleId)).toEqual([f.id, f.id]);
    expect(r2.id).not.toBe(f.id);
    // the one who lost yesterday: nothing of yesterday
    expect(seen(who(4), at(17, '21:05')).map((x) => x.key)).toEqual([`r${r2.id}`, `f${f.id}`]);
    // yesterday's winner: tonight's result, then his own round, without names, with his card
    const winner = seen(who(1), at(17, '21:05'));
    expect(titles(winner)).toEqual([[`r${r2.id}`, 'drawn', null, 3], [`r${r1}`, 'drawn', 'won', 0], [`f${f.id}`, 'soon', null, 0]]);
    expect(winner[1]?.cards).toHaveLength(1);
    // another phone on his address is not him (ق-11.155): it sees what anybody who did not enter sees
    expect(seen(who(30, { ip: who(1).ip }), at(17, '21:05')).map((x) => x.key)).toEqual([`r${r2.id}`, `f${f.id}`]);
    // 48 hours after yesterday's draw: gone for him too
    expect(seen(who(1), at(18, '20:59')).some((x) => x.key === `r${r1}`)).toBe(true);
    expect(seen(who(1), at(18, '21:00')).some((x) => x.key === `r${r1}`)).toBe(false);
  });

  it('the owner\'s hours end: the result goes from everybody and from those who lost; its winner keeps it, without names, for 48 hours', () => {
    const r = roundOf(once());
    for (const i of [1, 2, 3]) join(who(i), r, `مشترك ${i}`, T + i);
    raffleTick(db, CLOSE, keep);
    const end = CLOSE + 24 * 3600;
    expect(titles(seen(who(9), end - 1))).toEqual([[`r${r}`, 'drawn', null, 2]]);
    expect(seen(who(3), end - 1)[0]).toMatchObject({ verdict: 'lost', winnerNames: ['مشترك 1', 'مشترك 2'] });
    expect(seen(who(9), end)).toEqual([]);
    expect(seen(who(3), end)).toEqual([]);
    expect(titles(seen(who(1), end))).toEqual([[`r${r}`, 'drawn', 'won', 0]]);
    expect(seen(who(1), CLOSE + SHOWN_AFTER_S - 1)).toHaveLength(1);
    expect(seen(who(1), CLOSE + SHOWN_AFTER_S)).toEqual([]);
  });

  it('no names shown (the hours set to 0, or hidden by the owner): one who lost is told so for 6 hours, nobody else is told anything but the winner', () => {
    expect(LOSER_TOLD_S).toBe(6 * 3600);
    set('cards.raffle.winners_hours', 0);
    const r = roundOf(once());
    for (const i of [1, 2, 3]) join(who(i), r, `مشترك ${i}`, T + i);
    raffleTick(db, CLOSE, keep);
    expect(seen(who(9), CLOSE + 60)).toEqual([]);
    expect(titles(seen(who(3), CLOSE + 60))).toEqual([[`r${r}`, 'drawn', 'lost', 0]]);
    expect(seen(who(3), CLOSE + LOSER_TOLD_S - 1)).toHaveLength(1);
    expect(seen(who(3), CLOSE + LOSER_TOLD_S)).toEqual([]);
    expect(titles(seen(who(2), CLOSE + LOSER_TOLD_S))).toEqual([[`r${r}`, 'drawn', 'won', 0]]);
    // hidden by the owner an hour after the draw: the same six hours for who lost; nothing for anybody else
    set('cards.raffle.winners_hours', 24);
    const g = roundOf(once({ title: 'قرعة ثانية', closeAt: '2026-12-16T22:00' }));
    for (const i of [4, 5, 6]) join(who(i), g, `مشترك ${i}`, T + i);
    const gc = at(16, '22:00');
    raffleTick(db, gc, keep);
    changeRaffleRound(db, g, { hideWinners: true }, gc + 3600);
    expect(seen(who(9), gc + 3601).filter((x) => x.key === `r${g}`)).toEqual([]);
    expect(seen(who(6), gc + 3601).find((x) => x.key === `r${g}`)).toMatchObject({ verdict: 'lost', winnerNames: [] });
    expect(seen(who(6), gc + LOSER_TOLD_S).find((x) => x.key === `r${g}`)).toBeUndefined();
    // every winner's name hidden while the hours run: nothing to tell one who did not enter
    const h = roundOf(once({ title: 'قرعة ثالثة', closeAt: '2026-12-16T23:00' }));
    for (const i of [10, 11]) join(who(i), h, `مشترك ${i}`, T + i);
    raffleTick(db, at(16, '23:00'), keep);
    db.prepare('UPDATE raffle_entries SET name_hidden = 1 WHERE round_id = ?').run(h);
    expect(seen(who(9), at(16, '23:05')).filter((x) => x.key === `r${h}`)).toEqual([]);
    expect(seen(who(10), at(16, '23:05')).find((x) => x.key === `r${h}`)).toMatchObject({ verdict: 'won' });
  });

  it('a newer round drawn hides an older one\'s answer to who lost, within the six hours too; a newer cancelled round hides an older cancelled one', () => {
    set('cards.raffle.winners_hours', 0);
    const f = daily({ winners: 1, draw: 'manual' });
    const r1 = roundOf(f);
    join(who(1), r1, 'الأول');
    join(who(2), r1, 'الثاني', T + 1);
    // drawn late by the owner, the next morning; the next round drawn early, an hour later
    drawRound(db, r1, at(17, '07:00'), 'fares', keep);
    raffleTick(db, at(17, '08:00'), keep);
    const r2 = (db.prepare('SELECT id FROM raffle_rounds WHERE raffle_id = ? ORDER BY id DESC').get(f.id) as { id: number }).id;
    expect(seen(who(2), at(17, '08:30')).find((x) => x.key === `r${r1}`)).toMatchObject({ verdict: 'lost' });
    join(who(3), r2, 'الثالث', at(17, '08:10'));
    drawRound(db, r2, at(17, '09:00'), 'fares', keep);
    expect(seen(who(2), at(17, '09:05')).some((x) => x.key === `r${r1}`)).toBe(false);
    expect(seen(who(1), at(17, '09:05')).find((x) => x.key === `r${r1}`)).toMatchObject({ verdict: 'won' });
    // two cancelled rounds, a day apart: the newer one hides the older
    const g = daily({ title: 'قرعة ثانية', winners: 1, openTime: '10:00', closeTime: '23:00' }, at(17, '10:00'));
    const g1 = roundOf(g);
    join(who(4), g1, 'الرابع', at(17, '10:05'));
    cancelRaffleRound(db, g1, at(17, '22:00'), 'fares');
    raffleTick(db, at(18, '10:00'), keep);
    const g2 = (db.prepare('SELECT id FROM raffle_rounds WHERE raffle_id = ? ORDER BY id DESC').get(g.id) as { id: number }).id;
    join(who(4), g2, 'الرابع', at(18, '10:05'));
    expect(seen(who(4), at(18, '10:10')).filter((x) => x.raffleId === g.id).map((x) => [x.key, x.state])).toEqual([[`r${g2}`, 'open'], [`r${g1}`, 'cancelled']]);
    cancelRaffleRound(db, g2, at(18, '10:20'), 'fares');
    expect(seen(who(4), at(18, '10:30')).filter((x) => x.raffleId === g.id).map((x) => [x.key, x.state])).toEqual([[`r${g2}`, 'cancelled']]);
  });

  it('a cancelled round: told those who entered for a day, until a newer round of its raffle ended; a newer cancelled round does not hide an older result', () => {
    const f = daily({ winners: 1 });
    const r1 = roundOf(f);
    join(who(1), r1, 'الأول');
    cancelRaffleRound(db, r1, at(16, '20:00'), 'fares');
    expect(titles(seen(who(1), at(17, '07:59')))).toEqual([[`r${r1}`, 'cancelled', null, 0], [`f${f.id}`, 'soon', null, 0]]);
    // the next round opens: the cancelled one is still told, after it
    raffleTick(db, at(17, '08:00'), keep);
    const r2 = (db.prepare('SELECT id FROM raffle_rounds WHERE raffle_id = ? ORDER BY id DESC').get(f.id) as { id: number }).id;
    expect(titles(seen(who(1), at(17, '08:30')))).toEqual([[`r${r2}`, 'open', null, 0], [`r${r1}`, 'cancelled', null, 0]]);
    expect(seen(who(9), at(17, '08:30')).some((x) => x.key === `r${r1}`)).toBe(false);
    // drawn early by the owner: the cancelled one goes
    join(who(2), r2, 'الثاني', at(17, '08:10'));
    drawRound(db, r2, at(17, '09:00'), 'fares', keep);
    expect(seen(who(1), at(17, '09:05')).some((x) => x.key === `r${r1}`)).toBe(false);
    expect(titles(seen(who(9), at(17, '09:05')))).toEqual([[`r${r2}`, 'drawn', null, 1]]);
    // the day after: a round cancelled early does not hide the result before it
    raffleTick(db, at(18, '08:00'), keep);
    const r3 = (db.prepare('SELECT id FROM raffle_rounds WHERE raffle_id = ? ORDER BY id DESC').get(f.id) as { id: number }).id;
    join(who(3), r3, 'الثالث', at(18, '08:10'));
    cancelRaffleRound(db, r3, at(18, '08:20'), 'fares');
    // (today's hours still run, so its next round is told from tonight's close on)
    expect(titles(seen(who(9), at(18, '08:30')))).toEqual([[`r${r2}`, 'drawn', null, 1]]);
    expect(titles(seen(who(3), at(18, '08:30')))).toEqual([[`r${r2}`, 'drawn', null, 1], [`r${r3}`, 'cancelled', null, 0]]);
  });

  it('the order: what can be entered, what waits for its draw, the results (the newest first), then what comes later', () => {
    once({ title: 'قريبة', openAt: '2026-12-18T08:00', closeAt: '2026-12-18T21:00' });
    const a = roundOf(once({ title: 'أ', closeAt: '2026-12-16T13:00' }));
    const b = roundOf(once({ title: 'ب', closeAt: '2026-12-16T14:00' }));
    join(who(1), a);
    join(who(2), b, 'مشترك', T + 1);
    once({ title: 'تنتظر', draw: 'manual', closeAt: '2026-12-16T15:00' });
    once({ title: 'مفتوحة', closeAt: '2026-12-16T22:00' });
    raffleTick(db, at(16, '14:00'), keep);
    expect(seen(who(9), at(16, '15:30')).map((x) => [x.title, x.state])).toEqual([['مفتوحة', 'open'], ['تنتظر', 'waiting'], ['ب', 'drawn'], ['أ', 'drawn'], ['قريبة', 'soon']]);
  });
});

describe('what the panel is told (ق-11.125, ق-11.126)', () => {
  it('the header\'s counts: a round that waits for the owner\'s draw, and a daily raffle passed over; never one that draws by itself and will', () => {
    expect(raffleAlerts(db, T)).toEqual({ waiting: 0, skipped: 0 });
    const manual = roundOf(once({ title: 'يدوية', draw: 'manual' }));
    const auto = once({ title: 'تلقائية' });
    expect(raffleAlerts(db, CLOSE - 1)).toEqual({ waiting: 0, skipped: 0 });
    // at the close: the one he draws waits; the other is the clock's, seconds away
    expect(raffleAlerts(db, CLOSE)).toEqual({ waiting: 1, skipped: 0 });
    // switched off, nothing draws by itself: both wait for him
    set('cards.raffle.enabled', false);
    expect(raffleAlerts(db, CLOSE)).toEqual({ waiting: 2, skipped: 0 });
    set('cards.raffle.enabled', true);
    set('cards.enabled', false);
    expect(raffleAlerts(db, CLOSE)).toEqual({ waiting: 2, skipped: 0 });
    set('cards.enabled', true);
    raffleTick(db, CLOSE, keep);
    expect(raffleAlerts(db, CLOSE)).toEqual({ waiting: 1, skipped: 0 });
    expect(rafflesAdmin(db, CLOSE).alerts.waiting).toBe(1);
    drawRound(db, manual, CLOSE + 5, 'fares', keep);
    expect(raffleAlerts(db, CLOSE + 6)).toEqual({ waiting: 0, skipped: 0 });
    expect(auto.id).toBe(2);
    // a daily raffle with no cards enough; stopped, it is told no more
    const d = daily({ title: 'يومية', winners: 30, openTime: '18:00', closeTime: '21:00' }, at(17, '10:00'));
    raffleTick(db, at(17, '18:00'));
    expect(raffleAlerts(db, at(17, '18:01'))).toEqual({ waiting: 0, skipped: 1 });
    changeRaffle(db, d.id, { status: 'stopped' }, at(17, '18:02'));
    expect(raffleAlerts(db, at(17, '18:03'))).toEqual({ waiting: 0, skipped: 0 });
  });

  it('the raffle in the overview: its switch, its hours, and how its rounds stand', () => {
    set('cards.raffle.winners_hours', 12);
    set('cards.raffle.repeat_days', 5);
    expect(overview(db, T).raffle).toEqual({ enabled: true, winnersHours: 12, repeatDays: 5, problem: null, open: 0, waiting: 0, soon: 0, daily: 0, skipped: 0 });
    once({ title: 'مفتوحة' });
    once({ title: 'تنتظر', draw: 'manual', closeAt: '2026-12-16T13:00' });
    once({ title: 'لاحقة', openAt: '2026-12-17T08:00', closeAt: '2026-12-17T21:00' });
    const d = daily({ title: 'يومية', winners: 30, openTime: '13:30', closeTime: '15:00' });
    // at the very second a registration closes its round waits, and is open no more
    expect(overview(db, at(16, '13:00') - 1).raffle).toMatchObject({ open: 2, waiting: 0, soon: 1, skipped: 0 });
    expect(overview(db, at(16, '13:00')).raffle).toMatchObject({ open: 1, waiting: 1, soon: 1, skipped: 0 });
    expect(overview(db, at(16, '14:00')).raffle).toEqual({ enabled: true, winnersHours: 12, repeatDays: 5, problem: null, open: 1, waiting: 1, soon: 1, daily: 1, skipped: 1 });
    // the look itself moves the time: a round that closed and draws by itself is drawn before it is counted
    expect(overview(db, CLOSE).raffle).toMatchObject({ open: 0, waiting: 1, soon: 1 });
    expect(overview(db, CLOSE).totals.reserved).toBe(4);
    // at the very second a registration opens its round is open, and "soon" no more
    expect(overview(db, at(17, '08:00') - 1).raffle).toMatchObject({ open: 0, soon: 1 });
    expect(overview(db, at(17, '08:00')).raffle).toMatchObject({ open: 1, soon: 0 });
    // a daily raffle that is stopped goes on no more
    changeRaffle(db, d.id, { status: 'stopped' }, at(17, '08:01'));
    expect(overview(db, at(17, '08:02')).raffle).toMatchObject({ daily: 0, skipped: 0 });
    set('cards.raffle.enabled', false);
    expect(overview(db, CLOSE).raffle).toMatchObject({ enabled: false, problem: 'off' });
    set('cards.enabled', false);
    expect(overview(db, CLOSE).raffle).toMatchObject({ enabled: false, problem: 'system_off' });
  });
});

describe('the clock and the nightly clean-up', () => {
  it('RaffleClock ticks at its start and tells only when something happened; an error is told, not thrown', () => {
    const r = roundOf(once());
    let now = CLOSE - 5;
    const told: TickResult[] = [];
    const errors: unknown[] = [];
    const clock = new RaffleClock({ db, now: () => now * 1000, everyMs: 3_600_000, lottery: keep, onTick: (t) => told.push(t), onError: (e) => errors.push(e) });
    clock.start();
    clock.start();
    expect(told).toEqual([]);
    now = CLOSE;
    clock.tick();
    expect(told).toEqual([{ opened: 0, skipped: [], drawn: [{ roundId: r, entrants: 0, eligible: 0, excluded: 0, winners: 0, given: 0, returned: 2, leftover: 0 }] }]);
    clock.tick();
    expect(told).toHaveLength(1);
    clock.stop();
    clock.stop();
    const closed = openDatabase(':memory:');
    closed.close();
    new RaffleClock({ db: closed, onError: (e) => errors.push(e) }).tick();
    expect(errors).toHaveLength(1);
    expect(() => new RaffleClock({ db: closed }).tick()).not.toThrow();
  });

  it('the entries of rounds closed 90 days ago go; the rounds and the winners\' log stay', () => {
    const r = roundOf(once({ winners: 1 }));
    join(who(1), r);
    join(who(2), r, 'مشترك', T + 1);
    raffleTick(db, CLOSE, keep);
    const open = roundOf(once({ title: 'مفتوحة', closeAt: '2027-02-01T21:00' }, CLOSE + 1));
    join(who(3), open, 'مشترك', CLOSE + 2);
    expect(deleteOldRaffleEntries(db, CLOSE + 90 * DAY)).toBe(0);
    const out = nightlyCleanup(db, (CLOSE + 90 * DAY + 1) * 1000);
    expect(out.error).toBeNull();
    expect(out.raffleEntries).toBe(2);
    expect(db.prepare('SELECT round_id FROM raffle_entries').all()).toEqual([{ round_id: open }]);
    expect(count('SELECT COUNT(*) AS n FROM raffle_rounds')).toBe(2);
    expect(listWins(db, { method: 'raffle' }).total).toBe(1);
    expect(rafflesAdmin(db, CLOSE + 91 * DAY).rounds.find((x) => x.id === r)).toMatchObject({ entrants: 2, eligible: 2, winnersList: [] });
  });
});
