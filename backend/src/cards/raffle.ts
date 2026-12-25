// T141.1 — "القرعة", the fourth way of giving the free cards (FR-1621; decisions ق-11.112 to
// ق-11.124; data-model.md "023_raffles"; contract 3.12 and 6.11).
//
// The owner opens a raffle: once, with the Yemen date and time its registration opens and closes,
// or daily, with two times of the Yemen clock that come back every day (ق-11.113). Subscribers enter
// with a name while a round is open, once each (one entry a device and one an address, ق-11.138).
// At the close the winners are drawn among them by lottery, at once ("auto") or
// when the owner presses the button ("manual"); he may also draw early, or cancel (ق-11.114).
//
// The prize is `winners` × `per_winner` cards: from a pool, held from the moment the round opens
// (a raffle opened once: from the moment it is saved; a daily one: when each day's round opens),
// or the raffle's own cards, pasted for it alone and never mixed with a pool (once only). What is
// not won goes back to the pool by itself; a raffle's own cards left over wait for the owner
// (ق-11.115).
//
// The raffle obeys the cap of the free cards (ق-11.117): its prize is counted in the cap of the
// Yemen day it closes, from the moment it opens (claim.ts, capUsed), and freed from it when the
// round is cancelled or gives less than it held.
//
// Winning again (T141.7, ق-11.148 to ق-11.153; it replaces ق-11.118's part of the general repeat
// rule): the raffle has its own days, cards.raffle.repeat_days, and they work at the draw alone
// and silently. Everybody enters, also who won yesterday; at the draw, who won a raffle whose round
// closed within those days of the Yemen calendar before this round's close is left out of the
// lottery (excludedOf), and reads afterwards what every entrant who did not win reads. Nothing a
// phone is sent tells of it; the owner sees who and how many. Only a raffle's win counts, not the
// lucky hour's or the treasure's; and the general rule (cards.repeat_block, cards.repeat_days) has
// no say here. In turn a raffle's winner is still refused by the lucky hour and the treasure for
// the general rule's days (claim.ts, COUNTED), as before.
//
// Nothing here trusts the phone: the times are the server's. There is no page a subscriber must
// keep open: a small clock (RaffleClock, started by app.ts) opens the daily rounds and draws the
// ones that closed, and every read does the same first, so what a phone is told is never late. A
// server that was down at a close draws when it comes back, among those who entered before the
// close; a day whose whole window passed while it was down is not made up for.
//
// A card's number is never written to a log (ق-11.24): the callers log row ids and counts.

import { randomInt } from 'node:crypto';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import { fromYemenLocal, yemenDay, yemenDayNumber, yemenDayRange, yemenDayStart } from '../matches/time.js';
import { isClockTime, readSetting } from '../settings/read.js';
import { REGISTRY } from '../settings/registry.js';
import { capUsed, shownAgain, type EarlierRow, type Person } from './claim.js';
import { looked, nameSchema, shuffled, usablePool, wholeWinners, type Lottery, type PastedLook } from './predict.js';
import { readCardSettings } from './settings.js';

export type RaffleRepeat = 'once' | 'daily';
export type RaffleDraw = 'auto' | 'manual';
export type RaffleStatus = 'active' | 'stopped' | 'done';
/** Why a daily raffle's round did not open on a day (ق-11.120). */
export type SkipReason = 'stock' | 'cap' | 'pool' | 'waiting';
/** A round as it stands now: its registration not open yet, open, closed and waiting for its draw, drawn, cancelled. */
export type RoundState = 'soon' | 'open' | 'waiting' | 'drawn' | 'cancelled';

export const TITLE_MAX = 60;
export const NOTE_MAX = 300;
export const WINNERS_MAX = 10_000;
export const PER_WINNER_MAX = 10;
/** A raffle opened once closes at most this far ahead. */
export const AHEAD_MAX_S = 60 * 86_400;
/** A drawn round stays on the card of its winner this long (ق-11.139). */
export const SHOWN_AFTER_S = 2 * 86_400;
/** One who entered and did not win is told so at least this long after the draw, when the winners are not named so long (ق-11.140). */
export const LOSER_TOLD_S = 6 * 3600;
/** A cancelled round is told to those who entered this long. */
export const CANCELLED_SHOWN_S = 86_400;
/** A round not open yet is shown to subscribers from this long before it opens. */
export const SOON_S = 7 * 86_400;
/** The entries are kept this long after their round closed (the rounds and the winners' log stay). */
export const ENTRIES_KEEP_DAYS = 90;
/** The closed rounds the owner's page lists. */
export const CLOSED_SHOWN = 60;
/** The most entries the owner's list of one round holds. */
export const ENTRIES_LISTED = 2_000;
export const WINNERS_HOURS_DEFAULT = 24;
export const WINNERS_HOURS_MAX = 720;
/** cards.raffle.repeat_days (ق-11.148): a raffle's winner sits out the draws of this many days; 0: nobody is left out. */
export const REPEAT_DAYS_DEFAULT = 3;
export const REPEAT_DAYS_MAX = 365;

const DAY_S = 86_400;
const iso = (s: number): string => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const n = (db: Db, sql: string, ...args: (string | number | null)[]): number => (db.prepare(sql).get(...args) as { n: number }).n;

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) throw new AppError('VALIDATION', { details: Object.fromEntries(r.error.issues.map((i) => [i.path.join('.') || 'body', i.message])) });
  return r.data;
}

// ------------------------------------------------------------------ the switches
export const readRaffleEnabled = (db: Db): boolean => readSetting(db, 'cards.raffle.enabled', false, isBool);
/** cards.raffle.winners_hours: the hours a drawn round's winners are named on the home page (ق-11.119). */
export const readRaffleHours = (db: Db): number =>
  readSetting(db, 'cards.raffle.winners_hours', WINNERS_HOURS_DEFAULT, (v): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= WINNERS_HOURS_MAX);

/** cards.raffle.repeat_days: the days a raffle's winner is left out of the draws, silently (ق-11.148); 0: never. */
export const readRaffleRepeatDays = (db: Db): number =>
  readSetting(db, 'cards.raffle.repeat_days', REPEAT_DAYS_DEFAULT, (v): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= REPEAT_DAYS_MAX);

/** Why subscribers see no raffle, no round opens and none is drawn; null when the raffles run. */
export function raffleProblem(db: Db): 'system_off' | 'off' | null {
  if (!readCardSettings(db).enabled) return 'system_off';
  return readRaffleEnabled(db) ? null : 'off';
}

// ------------------------------------------------------------------ rows
interface RaffleRow {
  id: number;
  title: string;
  note: string | null;
  repeat: RaffleRepeat;
  open_time: string | null;
  close_time: string | null;
  draw: RaffleDraw;
  winners: number;
  per_winner: number;
  pool_id: number | null;
  hotspot: number;
  status: RaffleStatus;
  skipped_day: string | null;
  skip_reason: SkipReason | null;
  created_at: number;
  created_by: string | null;
}

interface RoundRow {
  id: number;
  raffle_id: number;
  day: string;
  open_at: number;
  close_at: number;
  winners: number;
  per_winner: number;
  pool_id: number | null;
  status: 'open' | 'drawn' | 'cancelled';
  closed_at: number | null;
  closed_by: string | null;
  entrants: number | null;
  eligible: number | null;
  winners_visible_until: number | null;
  created_at: number;
}

interface EntryRow {
  id: number;
  round_id: number;
  ip: string;
  device_id: string | null;
  device: string;
  name: string;
  shown_name: string | null;
  name_hidden: number;
  entered_at: number;
  win_id: number | null;
  /** 1: left out of its round's draw by the raffle's repeat days (ق-11.151); written at the draw. */
  excluded: number;
}

const raffleRow = (db: Db, id: number): RaffleRow | undefined => db.prepare('SELECT * FROM raffles WHERE id = ?').get(id) as RaffleRow | undefined;
const roundRow = (db: Db, id: number): RoundRow | undefined => db.prepare('SELECT * FROM raffle_rounds WHERE id = ?').get(id) as RoundRow | undefined;
function getRaffle(db: Db, id: number): RaffleRow {
  const f = raffleRow(db, id);
  if (!f) throw new AppError('NOT_FOUND', { message: 'هذه القرعة غير موجودة.' });
  return f;
}
function getRound(db: Db, id: number): RoundRow {
  const r = roundRow(db, id);
  if (!r) throw new AppError('NOT_FOUND', { message: 'هذه الجولة غير موجودة.' });
  return r;
}

export const stateOf = (r: Pick<RoundRow, 'status' | 'open_at' | 'close_at'>, nowS: number): RoundState =>
  r.status === 'open' ? (nowS < r.open_at ? 'soon' : nowS < r.close_at ? 'open' : 'waiting') : r.status;

// ------------------------------------------------------------------ the daily hours
export interface DailyWindow {
  /** The registration that runs now, or else the next one. */
  startAt: number;
  endAt: number;
  open: boolean;
}

const clockS = (t: string): number => {
  const [h, m] = t.split(':').map(Number) as [number, number];
  return h * 3600 + m * 60;
};

/**
 * A daily raffle's registration: from `openTime` to `closeTime` on the Yemen clock, every day. A
 * close at or before the opening is the next day's (from 20:00 to 02:00 runs past midnight), so a
 * window is always shorter than a day and two never overlap.
 */
export function dailyWindow(openTime: string, closeTime: string, nowS: number): DailyWindow {
  const o = clockS(openTime);
  const c = clockS(closeTime);
  const length = c > o ? c - o : c - o + DAY_S;
  const today = yemenDayRange(nowS).from + o;
  // yesterday's opening is always at or before now, tomorrow's always after it
  const last = nowS >= today ? today : today - DAY_S;
  if (nowS < last + length) return { startAt: last, endAt: last + length, open: true };
  const next = nowS < today ? today : today + DAY_S;
  return { startAt: next, endAt: next + length, open: false };
}

// ------------------------------------------------------------------ the cards of a round
/** A pool's oldest free cards, held for the round: all of them or an error (the callers counted first). */
function reserve(db: Db, roundId: number, poolId: number, count: number): void {
  const held = Number(
    db
      .prepare(`UPDATE cards SET status = 'reserved', raffle_round_id = ? WHERE id IN (SELECT id FROM cards WHERE pool_id = ? AND status = 'available' ORDER BY id LIMIT ?)`)
      .run(roundId, poolId, count).changes,
  );
  if (held !== count) throw new AppError('CONFLICT', { message: 'تغيّر مخزون الفئة أثناء الحجز: أعد المحاولة.' });
}

/** A pool's cards held for the round go back to it, free again. */
const release = (db: Db, roundId: number): number =>
  Number(db.prepare("UPDATE cards SET status = 'available', raffle_round_id = NULL WHERE raffle_round_id = ? AND status = 'reserved'").run(roundId).changes);

/** The round's cards not given yet: held from its pool, or its own. */
const heldCount = (db: Db, r: Pick<RoundRow, 'id' | 'pool_id'>): number =>
  r.pool_id === null
    ? n(db, "SELECT COUNT(*) AS n FROM cards WHERE raffle_round_id = ? AND pool_id IS NULL AND status = 'available'", r.id)
    : n(db, "SELECT COUNT(*) AS n FROM cards WHERE raffle_round_id = ? AND status = 'reserved'", r.id);

function addOwn(db: Db, roundId: number, title: string, fresh: string[], look: PastedLook, nowS: number, admin: string | null): void {
  const batch = db
    .prepare('INSERT INTO card_batches (raffle_round_id, label, lines, added, duplicates, invalid, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
    .get(roundId, `كروت خاصة: قرعة ${title}`.slice(0, 120), look.lines, fresh.length, look.duplicates.inFile + look.duplicates.existing, look.invalid.count, nowS, admin) as { id: number };
  const add = db.prepare('INSERT INTO cards (code, raffle_round_id, batch_id) VALUES (?, ?, ?)');
  for (const code of fresh) add.run(code, roundId, batch.id);
}

/** What the cap of the day `atS` falls on still has room for; null: no cap (ق-11.117). */
export function capRoom(db: Db, atS: number): { limit: number; room: number } | null {
  const limit = readCardSettings(db).dailyCap;
  return limit > 0 ? { limit, room: Math.max(0, limit - capUsed(db, atS)) } : null;
}

// ------------------------------------------------------------------ the person
/**
 * This device's entry in the round (T141.8, ق-11.155; it replaces ق-11.138's "or the address"):
 * the entry made with the id this browser keeps, and no other. A browser that keeps no id is known
 * by its address, among the entries made without one. An address is nobody's own on a hotspot: it
 * passes from one subscriber to the next, and a router shares one among several phones. While the
 * address stood for the person, the second subscriber on it read «أنت مسجّل باسم» the first, could
 * change that name, and after the draw was shown the first one's card (the owner's reports of
 * 2026-12-24 and 2026-12-25). What stops one person entering many times from one phone is the
 * draw, not the registration: one chance an address (standing).
 */
function mine(db: Db, roundId: number, who: Person): EntryRow | undefined {
  return (
    who.deviceId === null
      ? db.prepare('SELECT * FROM raffle_entries WHERE round_id = ? AND device_id IS NULL AND ip = ?').get(roundId, who.ip)
      : db.prepare('SELECT * FROM raffle_entries WHERE round_id = ? AND device_id = ?').get(roundId, who.deviceId)
  ) as EntryRow | undefined;
}

/** The most entries one address may have in a round: far more than a household behind a router, far fewer than a script would make. */
export const ADDRESS_ENTRIES_MAX = 30;

/**
 * Who of the round's entrants won a raffle lately (ق-11.148 to ق-11.150): the entries whose person
 * has a card of another round that closed, on the Yemen calendar, within cards.raffle.repeat_days
 * days before the day this round closes (the same day, and the day exactly that many days before,
 * included). The days are the rounds' closing days, not the seconds of their draws: yesterday's
 * winner is out of today's draw whether today's runs a moment earlier or later than yesterday's
 * did, and a draw the owner made late or early moves nothing. The person is the general rule's
 * (cards.repeat_by): the device alone, or the device or the address; an entry without a device's id
 * is known by its address. 0 days: nobody. Only a raffle's card names a round, so only those are
 * found; and the round itself has given none while it is asked (before its draw, and at it).
 */
function excludedOf(db: Db, r: Pick<RoundRow, 'id' | 'close_at'>): Set<number> {
  const days = readRaffleRepeatDays(db);
  if (days === 0) return new Set();
  const person = readCardSettings(db).repeatBy === 'either' ? '(w.ip = e.ip OR w.device_id = e.device_id)' : 'CASE WHEN e.device_id IS NULL THEN w.ip = e.ip ELSE w.device_id = e.device_id END';
  const rows = db
    .prepare(
      `SELECT e.id FROM raffle_entries e
        WHERE e.round_id = ?1 AND EXISTS (
          SELECT 1 FROM card_wins w JOIN raffle_rounds o ON o.id = w.raffle_round_id
           WHERE o.close_at >= ?2 AND ${person})`,
    )
    .all(r.id, yemenDayStart(yemenDayNumber(r.close_at) - days)) as { id: number }[];
  return new Set(rows.map((x) => x.id));
}
/**
 * Who the lottery takes in and who it leaves out, as the round stands (ق-11.156): **one chance an
 * address**, however many entries it has. `chances` are the addresses that have an entry not left
 * out by the raffle's repeat days, each with those entries, in the order they first entered. A
 * private window, a second browser or cleared data makes a new entry and no new chance; and two
 * subscribers who really share an address in one round share its chance.
 */
function standing(db: Db, r: Pick<RoundRow, 'id' | 'close_at'>): { entries: EntryRow[]; chances: EntryRow[][]; excluded: Set<number> } {
  const entries = db.prepare('SELECT * FROM raffle_entries WHERE round_id = ? ORDER BY entered_at, id').all(r.id) as unknown as EntryRow[];
  const excluded = excludedOf(db, r);
  const byAddress = new Map<string, EntryRow[]>();
  for (const e of entries) {
    if (excluded.has(e.id)) continue;
    const group = byAddress.get(e.ip);
    if (group) group.push(e);
    else byAddress.set(e.ip, [e]);
  }
  return { entries, chances: [...byAddress.values()], excluded };
}

// ------------------------------------------------------------------ the draw
export interface DrawResult {
  roundId: number;
  /** Who entered, who of them the lottery took in, and who it left out by the raffle's repeat days (ق-11.151). */
  entrants: number;
  eligible: number;
  excluded: number;
  winners: number;
  /** Cards given, cards gone back to their pool, the raffle's own cards left over. */
  given: number;
  returned: number;
  leftover: number;
}

/**
 * The draw of one open round, inside the caller's transaction (ق-11.114, ق-11.138, ق-11.148): those
 * who entered and did not win a raffle within the raffle's repeat days (excludedOf), one chance an
 * address (of several entries of one address, one stands for it, chosen by the lottery), in a random order (Fisher and Yates, crypto.randomInt); the first `winners` take
 * `per_winner` of the round's oldest cards each, all of them or none, each card a row of the
 * winners' log, the first the entry's. A pool's cards nobody won go back to it. Fewer in the lottery
 * than winners: all of them win, and who was left out never does. Who was left out is written on
 * their entry, for the owner's list alone.
 */
function drawTx(db: Db, r: RoundRow, f: RaffleRow, nowS: number, admin: string | null, lottery: Lottery): DrawResult {
  const { entries, chances, excluded } = standing(db, r);
  // the address's chance goes to one of its entries, by the lottery too: not to whoever entered first
  const eligible = chances.map((group) => group[group.length === 1 ? 0 : lottery(group.length)] as EntryRow);
  const out = db.prepare('UPDATE raffle_entries SET excluded = 1 WHERE id = ?');
  for (const id of excluded) out.run(id);
  const take = db.prepare(`SELECT id FROM cards WHERE raffle_round_id = ? AND ${r.pool_id === null ? "pool_id IS NULL AND status = 'available'" : "status = 'reserved'"} ORDER BY id LIMIT ?`);
  const give = db.prepare("UPDATE cards SET status = 'won' WHERE id = ?");
  const write = db.prepare("INSERT INTO card_wins (card_id, method, raffle_round_id, ip, device_id, device, day, won_at, lead_id) VALUES (?, 'raffle', ?, ?, ?, ?, ?, ?, ?) RETURNING id");
  const mark = db.prepare('UPDATE raffle_entries SET win_id = ? WHERE id = ?');
  const day = yemenDay(nowS);
  const won: EntryRow[] = [];
  let given = 0;
  for (const e of shuffled(eligible, lottery)) {
    if (won.length >= r.winners) break;
    const cards = take.all(r.id, r.per_winner) as { id: number }[];
    // all of a winner's cards or none: the round holds winners × per_winner, so this is a guard
    if (cards.length < r.per_winner) break;
    let lead: number | null = null;
    for (const c of cards) {
      give.run(c.id);
      const w = write.get(c.id, r.id, e.ip, e.device_id, e.device, day, nowS, lead) as { id: number };
      lead ??= w.id;
    }
    mark.run(lead, e.id);
    won.push(e);
    given += cards.length;
  }
  const returned = release(db, r.id);
  db.prepare("UPDATE raffle_rounds SET status = 'drawn', closed_at = ?, closed_by = ?, entrants = ?, eligible = ?, winners_visible_until = ? WHERE id = ?").run(
    nowS,
    admin,
    entries.length,
    eligible.length,
    nowS + readRaffleHours(db) * 3600,
    r.id,
  );
  if (f.repeat === 'once') db.prepare("UPDATE raffles SET status = 'done' WHERE id = ?").run(f.id);
  return { roundId: r.id, entrants: entries.length, eligible: eligible.length, excluded: excluded.size, winners: won.length, given, returned, leftover: heldCount(db, r) };
}

// ------------------------------------------------------------------ the clock
/** Why a daily raffle's round cannot open now; null when it can (ق-11.120). */
function whyNotOpen(db: Db, f: RaffleRow, w: DailyWindow): SkipReason | null {
  // one round of a raffle at a time: yesterday's still waits for the owner's draw
  if (db.prepare("SELECT 1 FROM raffle_rounds WHERE raffle_id = ? AND status = 'open'").get(f.id)) return 'waiting';
  const pool = db.prepare("SELECT archived, (SELECT COUNT(*) FROM cards c WHERE c.pool_id = p.id AND c.status = 'available') AS available FROM card_pools p WHERE id = ?").get(f.pool_id) as
    | { archived: number; available: number }
    | undefined;
  if (!pool || pool.archived === 1) return 'pool';
  const need = f.winners * f.per_winner;
  if (pool.available < need) return 'stock';
  const cap = capRoom(db, w.endAt);
  return cap && cap.room < need ? 'cap' : null;
}

/** The daily raffles whose registration runs now and has no round yet, with why it cannot open (null: it can). */
function dailyDue(db: Db, nowS: number): { f: RaffleRow; w: DailyWindow; day: string; reason: SkipReason | null }[] {
  const out: { f: RaffleRow; w: DailyWindow; day: string; reason: SkipReason | null }[] = [];
  for (const f of db.prepare("SELECT * FROM raffles WHERE repeat = 'daily' AND status = 'active' ORDER BY id").all() as unknown as RaffleRow[]) {
    const w = dailyWindow(f.open_time as string, f.close_time as string, nowS);
    if (!w.open) continue;
    const day = yemenDay(w.startAt);
    if (db.prepare('SELECT 1 FROM raffle_rounds WHERE raffle_id = ? AND day = ?').get(f.id, day)) continue;
    out.push({ f, w, day, reason: whyNotOpen(db, f, w) });
  }
  return out;
}

const dueDraws = (db: Db, nowS: number): RoundRow[] =>
  db
    .prepare("SELECT r.* FROM raffle_rounds r JOIN raffles f ON f.id = r.raffle_id WHERE r.status = 'open' AND r.close_at <= ? AND f.draw = 'auto' ORDER BY r.close_at, r.id")
    .all(nowS) as unknown as RoundRow[];

export interface TickResult {
  /** Daily rounds opened, rounds drawn, and days newly passed over (for lack of cards, of room in the cap, ...). */
  opened: number;
  drawn: DrawResult[];
  skipped: { raffleId: number; day: string; reason: SkipReason }[];
}

/**
 * What the time brings (ق-11.114, ق-11.120): the rounds that closed and draw by themselves are
 * drawn, then each daily raffle whose registration runs now gets its round of the day, its prize
 * held from its pool; a day it cannot open (no cards enough, no room in the day's cap, its pool
 * gone, yesterday's round still waiting for the owner) is passed over and remembered for the
 * owner's page, and tried again at every call while its hours run, so cards uploaded in time still
 * open it. Nothing while the free cards or the raffles are switched off. Called by the clock and
 * before every read and change; it takes the write lock only when there is something to do.
 */
export function raffleTick(db: Db, nowS: number, lottery: Lottery = randomInt): TickResult {
  const out: TickResult = { opened: 0, drawn: [], skipped: [] };
  if (raffleProblem(db) !== null) return out;
  const news = (d: { f: RaffleRow; day: string; reason: SkipReason | null }) => d.reason === null || d.f.skipped_day !== d.day || d.f.skip_reason !== d.reason;
  if (!dueDraws(db, nowS).length && !dailyDue(db, nowS).some(news)) return out;
  db.tx(() => {
    // the draws first: a round drawn frees its raffle for today's round, and the day's cap for the others
    for (const r of dueDraws(db, nowS)) out.drawn.push(drawTx(db, r, getRaffle(db, r.raffle_id), nowS, null, lottery));
    for (const d of dailyDue(db, nowS)) {
      if (d.reason !== null) {
        if (!news(d)) continue;
        db.prepare('UPDATE raffles SET skipped_day = ?, skip_reason = ? WHERE id = ?').run(d.day, d.reason, d.f.id);
        out.skipped.push({ raffleId: d.f.id, day: d.day, reason: d.reason });
        continue;
      }
      const r = db
        .prepare('INSERT INTO raffle_rounds (raffle_id, day, open_at, close_at, winners, per_winner, pool_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
        .get(d.f.id, d.day, d.w.startAt, d.w.endAt, d.f.winners, d.f.per_winner, d.f.pool_id, nowS) as { id: number };
      reserve(db, r.id, d.f.pool_id as number, d.f.winners * d.f.per_winner);
      db.prepare('UPDATE raffles SET skipped_day = NULL, skip_reason = NULL WHERE id = ?').run(d.f.id);
      out.opened++;
    }
  });
  return out;
}

export interface RaffleClockOptions {
  db: Db;
  now?: (() => number) | undefined;
  everyMs?: number | undefined;
  lottery?: Lottery | undefined;
  /** Told only when something happened: a round opened or drawn, a day passed over. */
  onTick?: (t: TickResult) => void;
  onError?: (e: unknown) => void;
}

/** The small clock of the raffles: a tick at the start and then every `everyMs` (20 seconds). */
export class RaffleClock {
  private timer: ReturnType<typeof setInterval> | null = null;
  private readonly o: RaffleClockOptions;
  constructor(o: RaffleClockOptions) {
    this.o = o;
  }

  tick(): void {
    try {
      const t = raffleTick(this.o.db, Math.floor((this.o.now ?? Date.now)() / 1000), this.o.lottery);
      if (t.opened || t.drawn.length || t.skipped.length) this.o.onTick?.(t);
    } catch (e) {
      // a locked database or a closing one: the next tick tries again
      this.o.onError?.(e);
    }
  }

  start(): void {
    if (this.timer) return;
    this.tick();
    this.timer = setInterval(() => this.tick(), this.o.everyMs ?? 20_000);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }
}

// ------------------------------------------------------------------ the subscriber
export interface SubRaffle {
  /** The round, for the entry; null: a daily raffle whose next round has not opened yet. */
  roundId: number | null;
  /** The raffle the round is of: a daily raffle's next round goes under its result (ق-11.142). */
  raffleId: number;
  /** The same while the round is the same: for the phone's list. */
  key: string;
  title: string;
  /** The owner's announcement; null: none. */
  note: string | null;
  state: RoundState;
  openAt: string;
  closeAt: string;
  /** The prize: how many win, and the cards each takes. Never how many entered (ق-11.121). */
  winners: number;
  perWinner: number;
  /** This person's entry: the name they gave. */
  entry: { name: string; enteredAt: string } | null;
  /** After the draw, for those who entered. */
  verdict: 'won' | 'lost' | null;
  /**
   * The winner's cards, the first first, each with its win's number for POST /api/cards/seen. Shown
   * by the rule of every card (ق-11.12, as a prediction's, ق-11.52): to the device that entered, and
   * to a browser not seen before on its address; a device with cards of its own is told the address
   * won, not the numbers.
   */
  cards: { id: number; code: string; wonAt: string }[];
  /**
   * After the draw, the winners as they are shown, without the hidden ones: for the owner's hours
   * (cards.raffle.winners_hours), and only for the newest drawn round of its raffle (ق-11.139). Empty
   * otherwise: the round is then told to its winner and to those it still owes an answer alone.
   */
  winnerNames: string[];
}

export type RaffleLook = { status: 'hidden' } | { status: 'active'; now: string; raffles: SubRaffle[] };

/** A winner's cards in the winners' log: the entry's first, then those that name it. */
const winsOf = (db: Db, winId: number) =>
  db.prepare('SELECT w.id, w.method, w.won_at, w.device_id, c.code FROM card_wins w JOIN cards c ON c.id = w.card_id WHERE w.id = ?1 OR w.lead_id = ?1 ORDER BY w.id').all(winId) as unknown as (EarlierRow & { id: number })[];
const codesOf = (db: Db, winId: number): string[] => winsOf(db, winId).map((x) => x.code);

/** A newer round of the same raffle has ended: a drawn one hides an older result; a drawn or a cancelled one, an older cancelled round (ق-11.139). */
function laterEnded(db: Db, r: RoundRow): boolean {
  const ended = r.status === 'drawn' ? "('drawn')" : "('drawn', 'cancelled')";
  return db.prepare(`SELECT 1 FROM raffle_rounds WHERE raffle_id = ?1 AND status IN ${ended} AND (close_at > ?2 OR (close_at = ?2 AND id > ?3)) LIMIT 1`).get(r.raffle_id, r.close_at, r.id) !== undefined;
}

/** `named`: the winners' names may be told (the owner's hours, and the newest drawn round of its raffle). */
function subRound(db: Db, f: RaffleRow, r: RoundRow, who: Person, nowS: number, newest = true): SubRaffle {
  const state = stateOf(r, nowS);
  const e = mine(db, r.id, who);
  const named = newest && r.status === 'drawn' && r.winners_visible_until !== null && nowS < r.winners_visible_until;
  const cards: SubRaffle['cards'] = [];
  if (e?.win_id != null)
    for (const w of winsOf(db, e.win_id)) {
      const shown = shownAgain(who, w);
      if (shown.code !== null) cards.push({ id: w.id, code: shown.code, wonAt: iso(w.won_at) });
    }
  return {
    roundId: r.id,
    raffleId: f.id,
    key: `r${r.id}`,
    title: f.title,
    note: f.note,
    state,
    openAt: iso(r.open_at),
    closeAt: iso(r.close_at),
    winners: r.winners,
    perWinner: r.per_winner,
    entry: e ? { name: e.name, enteredAt: iso(e.entered_at) } : null,
    verdict: e && r.status === 'drawn' ? (e.win_id === null ? 'lost' : 'won') : null,
    cards,
    winnerNames: named
      ? (db.prepare('SELECT COALESCE(shown_name, name) AS name FROM raffle_entries WHERE round_id = ? AND win_id IS NOT NULL AND name_hidden = 0 ORDER BY win_id').all(r.id) as { name: string }[]).map((x) => x.name)
      : [],
  };
}

/** The order on the card (ق-11.142): what can be entered, what waits for its draw, the results, then what comes later. */
const ORDER: Record<RoundState, number> = { open: 0, waiting: 1, drawn: 2, cancelled: 3, soon: 4 };

/**
 * GET /api/cards/raffle (ق-11.121, ق-11.139, ق-11.140): the rounds whose registration is open or
 * about to open (within SOON_S) or waits for its draw, for everybody. A drawn round for everybody,
 * with its winners' names, while the owner shows them (cards.raffle.winners_hours) and no newer
 * round of its raffle was drawn; after that for its winner alone (on the device that entered, ق-11.155),
 * for SHOWN_AFTER_S, without names; for one who entered and lost, while it is shown to everybody or
 * for LOSER_TOLD_S, as long as no newer round was drawn. A cancelled one for those who entered, for a
 * day, while no newer round of its raffle ended. And a daily raffle between two rounds, with the
 * time its next registration opens, while its pool could give the prize.
 */
export function raffleLook(db: Db, nowS: number, who: Person): RaffleLook {
  if (raffleProblem(db) !== null) return { status: 'hidden' };
  raffleTick(db, nowS);
  const rounds = db
    .prepare(
      `SELECT * FROM raffle_rounds
        WHERE (status = 'open' AND open_at < ?1 + ${SOON_S})
           OR (status = 'drawn' AND closed_at > ?1 - ${SHOWN_AFTER_S})
           OR (status = 'cancelled' AND closed_at > ?1 - ${CANCELLED_SHOWN_S})
        ORDER BY close_at, id`,
    )
    .all(nowS) as unknown as RoundRow[];
  const raffles: SubRaffle[] = [];
  for (const r of rounds) {
    const ended = r.status === 'drawn' || r.status === 'cancelled';
    const later = ended && laterEnded(db, r);
    const s = subRound(db, getRaffle(db, r.raffle_id), r, who, nowS, !later);
    if (r.status === 'drawn') {
      const forAll = s.winnerNames.length > 0;
      const told = s.verdict === 'won' || forAll || (s.verdict === 'lost' && !later && nowS < (r.closed_at as number) + LOSER_TOLD_S);
      if (!told) continue;
    }
    if (r.status === 'cancelled' && (!s.entry || later)) continue;
    raffles.push(s);
  }
  for (const f of db.prepare("SELECT * FROM raffles WHERE repeat = 'daily' AND status = 'active' ORDER BY id").all() as unknown as RaffleRow[]) {
    const w = dailyWindow(f.open_time as string, f.close_time as string, nowS);
    // between two rounds only: a registration that runs has its round above, or was passed over
    if (w.open || whyNotOpen(db, f, w) !== null) continue;
    raffles.push({
      roundId: null,
      raffleId: f.id,
      key: `f${f.id}`,
      title: f.title,
      note: f.note,
      state: 'soon',
      openAt: iso(w.startAt),
      closeAt: iso(w.endAt),
      winners: f.winners,
      perWinner: f.per_winner,
      entry: null,
      verdict: null,
      cards: [],
      winnerNames: [],
    });
  }
  // the nearest close first; of the results, the newest first
  const ended = (s: RoundState) => s === 'drawn' || s === 'cancelled';
  raffles.sort((a, b) => ORDER[a.state] - ORDER[b.state] || (a.closeAt < b.closeAt ? -1 : a.closeAt > b.closeAt ? 1 : 0) * (ended(a.state) ? -1 : 1));
  return { status: 'active', now: iso(nowS), raffles };
}

export type EnterRefusal = 'gone' | 'not_open' | 'closed';
export type EnterAnswer = { ok: true; created: boolean; raffle: SubRaffle } | { ok: false; reason: EnterRefusal; raffle: SubRaffle | null };

const enterBody = z.object({ roundId: z.number().int().positive(), name: nameSchema }).strict();

/**
 * POST /api/cards/raffle/enter: { roundId, name }. One entry a device a round (ق-11.155), while
 * its registration is open by the server's clock. Sent again by that device, it changes its name
 * only. Another device on the same address makes its own entry (and the address still has one
 * chance at the draw, ق-11.156), up to ADDRESS_ENTRIES_MAX an address. Nobody is
 * refused for having won lately (ق-11.149): that is judged at the draw, silently.
 */
export function enter(db: Db, who: Person, raw: unknown, nowS: number): EnterAnswer {
  const b = parse(enterBody, raw);
  if (raffleProblem(db) !== null) return { ok: false, reason: 'gone', raffle: null };
  raffleTick(db, nowS);
  return db.tx((): EnterAnswer => {
    const r = roundRow(db, b.roundId);
    if (!r) return { ok: false, reason: 'gone', raffle: null };
    const f = getRaffle(db, r.raffle_id);
    const view = () => subRound(db, f, getRound(db, r.id), who, nowS);
    const state = stateOf(r, nowS);
    if (state !== 'open') return { ok: false, reason: state === 'soon' ? 'not_open' : 'closed', raffle: view() };
    const e = mine(db, r.id, who);
    if (e) {
      db.prepare('UPDATE raffle_entries SET name = ?, device = ? WHERE id = ?').run(b.name, who.device, e.id);
      return { ok: true, created: false, raffle: view() };
    }
    if (n(db, 'SELECT COUNT(*) AS n FROM raffle_entries WHERE round_id = ? AND ip = ?', r.id, who.ip) >= ADDRESS_ENTRIES_MAX)
      throw new AppError('RATE_LIMITED', { message: 'تسجيلات كثيرة من هذه الشبكة في هذه القرعة.' });
    db.prepare('INSERT INTO raffle_entries (round_id, ip, device_id, device, name, entered_at) VALUES (?, ?, ?, ?, ?, ?)').run(r.id, who.ip, who.deviceId, who.device, b.name, nowS);
    return { ok: true, created: true, raffle: view() };
  });
}

// ------------------------------------------------------------------ the owner's view
export interface RaffleWinner {
  entryId: number;
  /** What the person wrote, the owner's correction shown instead, and whether he hid it. */
  name: string;
  shownName: string | null;
  hidden: boolean;
  /** The winner's cards, the first first. */
  codes: string[];
  ip: string;
  device: string;
  enteredAt: string;
}

export interface RaffleRoundAdmin {
  id: number;
  raffleId: number;
  title: string;
  /** The Yemen day its registration opened on. */
  day: string;
  state: RoundState;
  openAt: string;
  closeAt: string;
  winners: number;
  perWinner: number;
  /** null: the raffle's own cards. */
  pool: { id: number; name: string } | null;
  /** Held for it and not given yet; given; its own cards nobody won, waiting for the owner. */
  cards: { held: number; given: number; leftover: number };
  /**
   * Who entered so far, or at the draw; who of them the lottery takes in (took in, after the draw);
   * and who it leaves out for a raffle won within the raffle's repeat days (ق-11.151). Before the
   * draw the two are as the round stands now; a cancelled round has neither.
   */
  entrants: number;
  eligible: number | null;
  excluded: number | null;
  closedAt: string | null;
  /** null with a drawn round: it drew by itself. */
  closedBy: string | null;
  winnersUntil: string | null;
  winnersList: RaffleWinner[];
}

export interface RaffleAdmin {
  id: number;
  title: string;
  note: string | null;
  repeat: RaffleRepeat;
  /** A daily raffle's hours on the Yemen clock. */
  openTime: string | null;
  closeTime: string | null;
  draw: RaffleDraw;
  winners: number;
  perWinner: number;
  pool: { id: number; name: string; available: number; archived: boolean } | null;
  hotspot: boolean;
  status: RaffleStatus;
  /** The last day its round did not open, and why; null: nothing to tell. */
  skipped: { day: string; reason: SkipReason } | null;
  /** A daily raffle: the days its pool's free cards still cover. */
  daysOfStock: number | null;
  /** A daily raffle that goes on: its next registration, when no round is open. */
  next: { openAt: string; closeAt: string } | null;
  /** Its round not closed yet. */
  current: RaffleRoundAdmin | null;
  createdAt: string;
  createdBy: string | null;
}

const poolName = (db: Db, id: number | null): { id: number; name: string } | null => {
  if (id === null) return null;
  const p = db.prepare('SELECT id, name FROM card_pools WHERE id = ?').get(id) as { id: number; name: string } | undefined;
  return p ?? null;
};

function roundAdmin(db: Db, r: RoundRow, f: RaffleRow, nowS: number): RaffleRoundAdmin {
  const winners =
    r.status === 'drawn'
      ? (db.prepare('SELECT * FROM raffle_entries WHERE round_id = ? AND win_id IS NOT NULL ORDER BY win_id').all(r.id) as unknown as (EntryRow & { win_id: number })[]).map((e) => ({
          entryId: e.id,
          name: e.name,
          shownName: e.shown_name,
          hidden: e.name_hidden === 1,
          codes: codesOf(db, e.win_id),
          ip: e.ip,
          device: e.device,
          enteredAt: iso(e.entered_at),
        }))
      : [];
  const left = heldCount(db, r);
  const now = r.status === 'open' ? standing(db, r) : null;
  return {
    id: r.id,
    raffleId: f.id,
    title: f.title,
    day: r.day,
    state: stateOf(r, nowS),
    openAt: iso(r.open_at),
    closeAt: iso(r.close_at),
    winners: r.winners,
    perWinner: r.per_winner,
    pool: poolName(db, r.pool_id),
    cards: {
      held: r.status === 'open' ? left : 0,
      given: n(db, 'SELECT COUNT(*) AS n FROM card_wins WHERE raffle_round_id = ?', r.id),
      leftover: r.status === 'open' ? 0 : left,
    },
    entrants: r.entrants ?? n(db, 'SELECT COUNT(*) AS n FROM raffle_entries WHERE round_id = ?', r.id),
    eligible: now ? now.chances.length : r.eligible,
    excluded: now ? now.excluded.size : r.status === 'drawn' ? n(db, 'SELECT COUNT(*) AS n FROM raffle_entries WHERE round_id = ? AND excluded = 1', r.id) : null,
    closedAt: r.closed_at === null ? null : iso(r.closed_at),
    closedBy: r.closed_by,
    winnersUntil: r.winners_visible_until === null ? null : iso(r.winners_visible_until),
    winnersList: winners,
  };
}

function raffleAdmin(db: Db, f: RaffleRow, nowS: number): RaffleAdmin {
  const pool =
    f.pool_id === null
      ? undefined
      : (db.prepare("SELECT id, name, archived, (SELECT COUNT(*) FROM cards c WHERE c.pool_id = p.id AND c.status = 'available') AS available FROM card_pools p WHERE id = ?").get(f.pool_id) as
          | { id: number; name: string; archived: number; available: number }
          | undefined);
  const current = db.prepare("SELECT * FROM raffle_rounds WHERE raffle_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1").get(f.id) as RoundRow | undefined;
  const goesOn = f.repeat === 'daily' && f.status === 'active';
  const w = goesOn ? dailyWindow(f.open_time as string, f.close_time as string, nowS) : null;
  return {
    id: f.id,
    title: f.title,
    note: f.note,
    repeat: f.repeat,
    openTime: f.open_time,
    closeTime: f.close_time,
    draw: f.draw,
    winners: f.winners,
    perWinner: f.per_winner,
    pool: pool ? { id: pool.id, name: pool.name, available: pool.available, archived: pool.archived === 1 } : null,
    hotspot: f.hotspot === 1,
    status: f.status,
    skipped: f.skipped_day !== null && f.skip_reason !== null ? { day: f.skipped_day, reason: f.skip_reason } : null,
    daysOfStock: f.repeat === 'daily' && pool ? Math.floor(pool.available / (f.winners * f.per_winner)) : null,
    next: w && !current && !w.open ? { openAt: iso(w.startAt), closeAt: iso(w.endAt) } : null,
    current: current ? roundAdmin(db, current, f, nowS) : null,
    createdAt: iso(f.created_at),
    createdBy: f.created_by,
  };
}

export interface RafflesAdmin {
  settings: { enabled: boolean; winnersHours: number; repeatDays: number };
  /** Why subscribers see no raffle; null when they do. */
  problem: 'system_off' | 'off' | null;
  /** The day's cap as it stands for today; null: no cap. */
  cap: { limit: number; room: number } | null;
  /** The raffles that go on or wait (not done), the newest first; then the last done ones. */
  raffles: RaffleAdmin[];
  /** The rounds not closed, the nearest close first; then the last closed ones, the newest first. */
  rounds: RaffleRoundAdmin[];
  /** What needs the owner (ق-11.114, ق-11.120): the rounds waiting for his draw, the daily raffles passed over. */
  alerts: { waiting: number; skipped: { raffleId: number; title: string; day: string; reason: SkipReason }[] };
}

/** GET /api/admin/cards/raffles. */
export function rafflesAdmin(db: Db, nowS: number): RafflesAdmin {
  raffleTick(db, nowS);
  const raffles = [
    ...(db.prepare("SELECT * FROM raffles WHERE status <> 'done' ORDER BY id DESC").all() as unknown as RaffleRow[]),
    ...(db.prepare(`SELECT * FROM raffles WHERE status = 'done' ORDER BY id DESC LIMIT ${CLOSED_SHOWN}`).all() as unknown as RaffleRow[]),
  ];
  const rounds = [
    ...(db.prepare("SELECT * FROM raffle_rounds WHERE status = 'open' ORDER BY close_at, id").all() as unknown as RoundRow[]),
    ...(db.prepare(`SELECT * FROM raffle_rounds WHERE status <> 'open' ORDER BY closed_at DESC, id DESC LIMIT ${CLOSED_SHOWN}`).all() as unknown as RoundRow[]),
  ].map((r) => roundAdmin(db, r, getRaffle(db, r.raffle_id), nowS));
  const views = raffles.map((f) => raffleAdmin(db, f, nowS));
  return {
    settings: { enabled: readRaffleEnabled(db), winnersHours: readRaffleHours(db), repeatDays: readRaffleRepeatDays(db) },
    problem: raffleProblem(db),
    cap: capRoom(db, nowS),
    raffles: views,
    rounds,
    alerts: {
      waiting: raffleAlerts(db, nowS).waiting,
      skipped: views.filter((v) => v.status === 'active' && v.skipped !== null).map((v) => ({ raffleId: v.id, title: v.title, day: (v.skipped as { day: string }).day, reason: (v.skipped as { reason: SkipReason }).reason })),
    },
  };
}

/**
 * What needs the owner, counted cheaply for the header of every admin page (GET /api/admin/me, asked
 * every 10 seconds; ق-11.126): the rounds whose registration closed and that wait for him (those he
 * draws by his button; and those that draw by themselves while the cards or the raffles are
 * switched off, which nothing but he can move), and the daily raffles whose last day was passed over.
 */
export function raffleAlerts(db: Db, nowS: number): { waiting: number; skipped: number } {
  const stuck = raffleProblem(db) !== null;
  return {
    waiting: n(db, `SELECT COUNT(*) AS n FROM raffle_rounds r JOIN raffles f ON f.id = r.raffle_id WHERE r.status = 'open' AND r.close_at <= ?${stuck ? '' : " AND f.draw = 'manual'"}`, nowS),
    skipped: n(db, "SELECT COUNT(*) AS n FROM raffles WHERE repeat = 'daily' AND status = 'active' AND skip_reason IS NOT NULL"),
  };
}

export interface RaffleSummary {
  enabled: boolean;
  /** The hours a drawn round's winners are named in the raffle's card of the home page (cards.raffle.winners_hours). */
  winnersHours: number;
  /** The days a raffle's winner is left out of the draws, silently (cards.raffle.repeat_days); 0: never. */
  repeatDays: number;
  problem: 'system_off' | 'off' | null;
  /** Rounds whose registration is open, that wait for their draw, and whose registration has not opened yet. */
  open: number;
  waiting: number;
  soon: number;
  /** Daily raffles that go on, and those of them whose last day was passed over. */
  daily: number;
  skipped: number;
}

/** The raffle in GET /api/admin/cards (the card of «طرق التوزيع» and the overview's line), as the lucky hour and the prediction are. */
export function raffleSummary(db: Db, nowS: number): RaffleSummary {
  raffleTick(db, nowS);
  return {
    enabled: readRaffleEnabled(db),
    winnersHours: readRaffleHours(db),
    repeatDays: readRaffleRepeatDays(db),
    problem: raffleProblem(db),
    open: n(db, "SELECT COUNT(*) AS n FROM raffle_rounds WHERE status = 'open' AND open_at <= ?1 AND close_at > ?1", nowS),
    waiting: n(db, "SELECT COUNT(*) AS n FROM raffle_rounds WHERE status = 'open' AND close_at <= ?", nowS),
    soon: n(db, "SELECT COUNT(*) AS n FROM raffle_rounds WHERE status = 'open' AND open_at > ?", nowS),
    daily: n(db, "SELECT COUNT(*) AS n FROM raffles WHERE repeat = 'daily' AND status = 'active'"),
    skipped: raffleAlerts(db, nowS).skipped,
  };
}

// ------------------------------------------------------------------ opening a raffle
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/;
const tidy = (s: string): string => s.normalize('NFC').trim().replace(/\s+/g, ' ');

function titleText(raw: string): string {
  const t = tidy(raw);
  if ([...t].length < 1 || [...t].length > TITLE_MAX || CONTROL.test(t)) throw new AppError('VALIDATION', { message: `اسم القرعة من حرف إلى ${TITLE_MAX} حرفاً.`, details: { title: `1 to ${TITLE_MAX} characters` } });
  return t;
}

/** The announcement as the registry keeps texts: trimmed, one form of each letter, its lines kept; null when empty. */
function noteText(raw: string | null | undefined): string | null {
  const r = REGISTRY.get('cards.predict.note')?.check(raw ?? '');
  if (!r?.ok || typeof r.value !== 'string') throw new AppError('VALIDATION', { message: `نص الإعلان ${NOTE_MAX} حرف على الأكثر.`, details: { note: `${NOTE_MAX} characters at most` } });
  return r.value || null;
}

/** "2026-12-20T21:00" on the Yemen clock, in seconds; a text that is not one is refused. */
function yemenMoment(raw: string, field: string): number {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/.exec(raw);
  const s = m ? fromYemenLocal(m[1] as string, m[2] as string) : null;
  if (s === null) throw new AppError('VALIDATION', { details: { [field]: 'YYYY-MM-DDTHH:MM (Yemen time)' } });
  return s;
}

const clockField = z.string().refine(isClockTime, 'HH:MM (Yemen time)');
const createBody = z
  .object({
    title: z.string(),
    note: z.string().nullable().optional(),
    repeat: z.enum(['once', 'daily']),
    draw: z.enum(['auto', 'manual']),
    /** With a pool: how many win. Pasted cards make their own count (one winner for each perWinner cards). */
    winners: z.number().int().min(1).max(WINNERS_MAX).optional(),
    perWinner: z.number().int().min(1).max(PER_WINNER_MAX).default(1),
    poolId: z.number().int().positive().optional(),
    /** The raffle's own cards, one on each line (once only). */
    cards: z.string().optional(),
    /** Once: the Yemen date and time the registration opens (left out: now) and closes. */
    openAt: z.string().optional(),
    closeAt: z.string().optional(),
    /** Daily: the Yemen times, every day. */
    openTime: clockField.optional(),
    closeTime: clockField.optional(),
    hotspot: z.boolean().default(true),
    commit: z.boolean(),
  })
  .strict();

export interface CreateLook {
  /** The cards of one round's prize. */
  need: number;
  winners: number;
  /** A pool's free cards now; null: the raffle's own cards. */
  available: number | null;
  /** What the pasted cards hold; null: from a pool. */
  pasted: PastedLook | null;
  /** The cap of the day the (first) round closes, and what is left of it; null: no cap. */
  cap: { limit: number; room: number } | null;
  /** The (first) registration as the server reads the times. */
  openAt: string;
  closeAt: string;
}

export interface CreateAnswer {
  committed: boolean;
  look: CreateLook;
  /** The raffle as saved; null for a look. */
  raffle: RaffleAdmin | null;
}

const capMessage = (cap: { limit: number; room: number }, need: number): string =>
  need > cap.limit
    ? `جائزة القرعة ${need} كرتاً، والسقف اليومي ${cap.limit}: صغّر الجائزة أو ارفع السقف.`
    : `الباقي من السقف اليومي ليوم السحب ${cap.room} كرتاً، وجائزة القرعة ${need}: صغّر الجائزة أو ارفع السقف.`;

/**
 * POST /api/admin/cards/raffles. `commit: false` only looks. A raffle opened once is saved with
 * its round, and its prize is held (or its own cards kept) at once, even when its registration
 * opens later: what the owner announces is there (ق-11.115). A daily raffle is saved alone: its
 * round of each day opens with the clock, today's at once when its hours already run. The prize
 * must fit the day's cap (ق-11.117).
 */
export function createRaffle(db: Db, raw: unknown, nowS: number, admin: string | null): CreateAnswer {
  const b = parse(createBody, raw);
  const title = titleText(b.title);
  const note = noteText(b.note);
  const fromPool = b.poolId !== undefined;
  const details: Record<string, string> = {};
  if (fromPool === (b.cards !== undefined)) details.body = 'the cards come from a pool (poolId, winners) or are pasted (cards)';
  else if (fromPool && b.winners === undefined) details.winners = 'how many winners';
  else if (!fromPool && b.winners !== undefined) details.winners = 'pasted cards: one winner for each perWinner new cards';
  let openAt = nowS;
  let closeAt = 0;
  if (b.repeat === 'daily') {
    if (!fromPool && !details.body) details.cards = 'a daily raffle takes its cards from a pool';
    if (b.openTime === undefined || b.closeTime === undefined) details.openTime = 'openTime and closeTime (HH:MM, Yemen time)';
    else if (b.openTime === b.closeTime) details.closeTime = 'not the opening time';
    if (b.openAt !== undefined || b.closeAt !== undefined) details.openAt = 'a daily raffle has times (openTime, closeTime), not dates';
  } else {
    if (b.openTime !== undefined || b.closeTime !== undefined) details.openTime = 'a raffle opened once has dates (openAt, closeAt)';
    if (b.closeAt === undefined) details.closeAt = 'when the registration closes';
    else {
      closeAt = yemenMoment(b.closeAt, 'closeAt');
      if (b.openAt !== undefined) openAt = yemenMoment(b.openAt, 'openAt');
    }
  }
  if (Object.keys(details).length) throw new AppError('VALIDATION', { details });
  if (b.repeat === 'once') {
    if (closeAt <= nowS) throw new AppError('VALIDATION', { message: 'وقت إغلاق التسجيل مضى.', details: { closeAt: 'in the future' } });
    if (closeAt <= openAt) throw new AppError('VALIDATION', { message: 'وقت الإغلاق يجب أن يكون بعد وقت بدء التسجيل.', details: { closeAt: 'after openAt' } });
    if (closeAt > nowS + AHEAD_MAX_S) throw new AppError('VALIDATION', { message: 'وقت الإغلاق بعيد: 60 يوماً على الأكثر من الآن.', details: { closeAt: 'at most 60 days ahead' } });
  } else {
    const w = dailyWindow(b.openTime as string, b.closeTime as string, nowS);
    openAt = w.startAt;
    closeAt = w.endAt;
  }
  return db.tx((): CreateAnswer => {
    let pasted: PastedLook | null = null;
    let fresh: string[] = [];
    let available: number | null = null;
    if (fromPool) {
      const p = db.prepare("SELECT archived, (SELECT COUNT(*) FROM cards c WHERE c.pool_id = p.id AND c.status = 'available') AS available FROM card_pools p WHERE id = ?").get(b.poolId as number) as
        | { archived: number; available: number }
        | undefined;
      if (!p) throw new AppError('VALIDATION', { message: 'هذه الفئة غير موجودة.', details: { poolId: 'no such pool' } });
      if (p.archived === 1) throw new AppError('VALIDATION', { message: 'هذه الفئة مؤرشفة: أعدها أولاً أو اختر غيرها.', details: { poolId: 'archived' } });
      available = p.available;
    } else {
      const l = looked(db, b.cards as string);
      pasted = l.look;
      fresh = l.fresh;
    }
    if (b.commit && !fromPool && !fresh.length) throw new AppError('VALIDATION', { message: 'لا كرت جديداً فيما ألصقته: كل ما فيه رُفع من قبل أو غير صالح.', details: { cards: 'no new card' } });
    // pasted cards make whole winners (ق-11.102): a look counts them, the save refuses a remainder
    const winners = fromPool ? (b.winners as number) : b.commit ? wholeWinners(fresh.length, b.perWinner) : Math.floor(fresh.length / b.perWinner);
    const need = fromPool ? winners * b.perWinner : fresh.length;
    const cap = capRoom(db, closeAt);
    const look: CreateLook = { need, winners, available, pasted, cap, openAt: iso(openAt), closeAt: iso(closeAt) };
    if (!b.commit) return { committed: false, look, raffle: null };
    // a daily raffle's prize must fit the cap itself; a day the cap has no room left is passed over (ق-11.120)
    if (cap && (b.repeat === 'once' ? need > cap.room : need > cap.limit)) throw new AppError('CONFLICT', { message: capMessage(cap, need), details: { winners: `the day's cap has room for ${cap.room}` } });
    if (fromPool && b.repeat === 'once') usablePool(db, b.poolId as number, need);
    const f = db
      .prepare(
        `INSERT INTO raffles (title, note, repeat, open_time, close_time, draw, winners, per_winner, pool_id, hotspot, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(title, note, b.repeat, b.openTime ?? null, b.closeTime ?? null, b.draw, winners, b.perWinner, fromPool ? (b.poolId as number) : null, b.hotspot ? 1 : 0, nowS, admin) as unknown as RaffleRow;
    if (b.repeat === 'once') {
      const r = db
        .prepare('INSERT INTO raffle_rounds (raffle_id, day, open_at, close_at, winners, per_winner, pool_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
        .get(f.id, yemenDay(openAt), openAt, closeAt, winners, b.perWinner, f.pool_id, nowS) as { id: number };
      if (fromPool) reserve(db, r.id, b.poolId as number, need);
      else addOwn(db, r.id, title, fresh, pasted as PastedLook, nowS, admin);
    }
    // a daily raffle whose hours already run opens its round of today at once
    else raffleTick(db, nowS);
    return { committed: true, look, raffle: raffleAdmin(db, getRaffle(db, f.id), nowS) };
  });
}

const changeBody = z
  .object({
    title: z.string().optional(),
    note: z.string().nullable().optional(),
    draw: z.enum(['auto', 'manual']).optional(),
    hotspot: z.boolean().optional(),
    /** A daily raffle: stopped (no new round opens) or going on again. */
    status: z.enum(['active', 'stopped']).optional(),
    /** A daily raffle, from its next round. */
    winners: z.number().int().min(1).max(WINNERS_MAX).optional(),
    perWinner: z.number().int().min(1).max(PER_WINNER_MAX).optional(),
    poolId: z.number().int().positive().optional(),
    openTime: clockField.optional(),
    closeTime: clockField.optional(),
  })
  .strict()
  .refine((b) => Object.values(b).some((v) => v !== undefined), { message: 'nothing to change' });

/**
 * PUT /api/admin/cards/raffles/{id}. The name, the announcement, the way it draws and the hotspot
 * window, while the raffle is not done. A daily raffle also: stopped or going on again, and its
 * prize, pool and hours, which hold from its next round: a round that is open keeps the prize and
 * the hours it opened with, as they were announced (ق-11.122).
 */
export function changeRaffle(db: Db, id: number, raw: unknown, nowS: number): RaffleAdmin {
  const b = parse(changeBody, raw);
  return db.tx(() => {
    const f = getRaffle(db, id);
    if (f.status === 'done') throw new AppError('CONFLICT', { message: 'انتهت هذه القرعة: لا يتغيّر فيها شيء.' });
    const daily = ['status', 'winners', 'perWinner', 'poolId', 'openTime', 'closeTime'] as const;
    if (f.repeat === 'once') {
      const asked = daily.filter((k) => b[k] !== undefined);
      if (asked.length)
        throw new AppError('VALIDATION', {
          message: 'جائزة القرعة ومواعيدها لا تتغيّر بعد فتحها: ألغها وافتح غيرها.',
          details: Object.fromEntries(asked.map((k) => [k, 'a daily raffle only'])),
        });
    }
    const title = b.title === undefined ? f.title : titleText(b.title);
    const note = b.note === undefined ? f.note : noteText(b.note);
    const winners = b.winners ?? f.winners;
    const per = b.perWinner ?? f.per_winner;
    const poolId = b.poolId ?? f.pool_id;
    const openTime = b.openTime ?? f.open_time;
    const closeTime = b.closeTime ?? f.close_time;
    if (f.repeat === 'daily') {
      if (openTime === closeTime) throw new AppError('VALIDATION', { message: 'وقت الإغلاق هو وقت البدء نفسه.', details: { closeTime: 'not the opening time' } });
      if (b.poolId !== undefined) {
        const p = db.prepare('SELECT archived FROM card_pools WHERE id = ?').get(b.poolId) as { archived: number } | undefined;
        if (!p) throw new AppError('VALIDATION', { message: 'هذه الفئة غير موجودة.', details: { poolId: 'no such pool' } });
        if (p.archived === 1) throw new AppError('VALIDATION', { message: 'هذه الفئة مؤرشفة: أعدها أولاً أو اختر غيرها.', details: { poolId: 'archived' } });
      }
      const limit = readCardSettings(db).dailyCap;
      if ((b.winners !== undefined || b.perWinner !== undefined) && limit > 0 && winners * per > limit)
        throw new AppError('CONFLICT', { message: capMessage({ limit, room: limit }, winners * per), details: { winners: `the day's cap is ${limit}` } });
    }
    const status = b.status ?? f.status;
    // going on again, or a new prize or pool: what kept its last day closed is looked at afresh
    const fresh = b.status === 'active' || b.winners !== undefined || b.perWinner !== undefined || b.poolId !== undefined;
    db.prepare('UPDATE raffles SET title = ?, note = ?, draw = ?, hotspot = ?, status = ?, winners = ?, per_winner = ?, pool_id = ?, open_time = ?, close_time = ?, skipped_day = ?, skip_reason = ? WHERE id = ?').run(
      title,
      note,
      b.draw ?? f.draw,
      (b.hotspot ?? f.hotspot === 1) ? 1 : 0,
      status,
      winners,
      per,
      poolId,
      openTime,
      closeTime,
      fresh ? null : f.skipped_day,
      fresh ? null : f.skip_reason,
      id,
    );
    return raffleAdmin(db, getRaffle(db, id), nowS);
  });
}

// ------------------------------------------------------------------ the owner's buttons
/**
 * POST /api/admin/cards/raffle-rounds/{id}/draw: «اسحب الآن» (ق-11.114). A round that waits for
 * the owner, or one still open: its registration ends here and the winners are drawn among those
 * who entered so far. Not before its registration opened, and not while the cards are switched off.
 */
export function drawRound(db: Db, id: number, nowS: number, admin: string | null, lottery: Lottery = randomInt): { result: DrawResult; round: RaffleRoundAdmin } {
  return db.tx(() => {
    const r = getRound(db, id);
    if (r.status !== 'open') throw new AppError('CONFLICT', { message: r.status === 'drawn' ? 'سُحبت هذه القرعة من قبل.' : 'أُلغيت هذه القرعة.' });
    if (nowS < r.open_at) throw new AppError('CONFLICT', { message: 'لم يبدأ التسجيل في هذه القرعة بعد.' });
    const problem = raffleProblem(db);
    if (problem) throw new AppError('CONFLICT', { message: problem === 'system_off' ? 'الكروت المجانية موقوفة من الزر العام: شغّلها ثم اسحب.' : 'القرعة موقوفة من طرق التوزيع: شغّلها ثم اسحب.' });
    const f = getRaffle(db, r.raffle_id);
    const result = drawTx(db, r, f, nowS, admin, lottery);
    return { result, round: roundAdmin(db, getRound(db, id), f, nowS) };
  });
}

/**
 * POST /api/admin/cards/raffle-rounds/{id}/cancel: «إلغاء القرعة», before the draw. A pool's cards
 * go back to it and its share of the day's cap is free again; the raffle's own cards wait for the
 * owner (leftover). A raffle opened once is done; a daily one goes on tomorrow.
 */
export function cancelRaffleRound(db: Db, id: number, nowS: number, admin: string | null): { returned: number; round: RaffleRoundAdmin } {
  return db.tx(() => {
    const r = getRound(db, id);
    if (r.status !== 'open') throw new AppError('CONFLICT', { message: r.status === 'drawn' ? 'سُحبت هذه القرعة: لا تُلغى.' : 'أُلغيت هذه القرعة من قبل.' });
    const f = getRaffle(db, r.raffle_id);
    const returned = release(db, id);
    db.prepare("UPDATE raffle_rounds SET status = 'cancelled', closed_at = ?, closed_by = ? WHERE id = ?").run(nowS, admin, id);
    if (f.repeat === 'once') db.prepare("UPDATE raffles SET status = 'done' WHERE id = ?").run(f.id);
    return { returned, round: roundAdmin(db, getRound(db, id), getRaffle(db, f.id), nowS) };
  });
}

const roundBody = z
  .object({
    /** The hours the winners are named on the home page, from the draw; 0: not named. */
    winnersHours: z.number().int().min(0).max(WINNERS_HOURS_MAX).optional(),
    /** true: not named from now on. */
    hideWinners: z.literal(true).optional(),
  })
  .strict()
  .refine((b) => (b.winnersHours === undefined) !== (b.hideWinners === undefined), { message: 'winnersHours or hideWinners' });

/** PUT /api/admin/cards/raffle-rounds/{id}: a drawn round's winners named for so many hours from its draw, or no longer from now (ق-11.119). */
export function changeRaffleRound(db: Db, id: number, raw: unknown, nowS: number): RaffleRoundAdmin {
  const b = parse(roundBody, raw);
  return db.tx(() => {
    const r = getRound(db, id);
    if (r.status !== 'drawn' || r.closed_at === null) throw new AppError('CONFLICT', { message: 'أسماء الفائزين تُضبط بعد السحب.' });
    db.prepare('UPDATE raffle_rounds SET winners_visible_until = ? WHERE id = ?').run(b.winnersHours !== undefined ? r.closed_at + b.winnersHours * 3600 : nowS, id);
    return roundAdmin(db, getRound(db, id), getRaffle(db, r.raffle_id), nowS);
  });
}

const leftoverBody = z.discriminatedUnion('action', [z.object({ action: z.literal('move'), poolId: z.number().int().positive() }).strict(), z.object({ action: z.literal('delete') }).strict()]);

/**
 * POST /api/admin/cards/raffle-rounds/{id}/leftover: a closed round's own cards nobody won
 * (ق-11.115): into a pool, where they are drawn like any card of it, or out of the database
 * (their numbers may then be uploaded again).
 */
export function raffleLeftover(db: Db, id: number, raw: unknown, nowS: number): { moved: number; deleted: number; round: RaffleRoundAdmin } {
  const b = parse(leftoverBody, raw);
  return db.tx(() => {
    const r = getRound(db, id);
    if (r.status === 'open') throw new AppError('CONFLICT', { message: 'القرعة ما زالت مفتوحة: الكروت الباقية تُدار بعد السحب أو الإلغاء.' });
    let moved = 0;
    let deleted = 0;
    if (b.action === 'move') {
      const p = db.prepare('SELECT archived FROM card_pools WHERE id = ?').get(b.poolId) as { archived: number } | undefined;
      if (!p) throw new AppError('VALIDATION', { message: 'هذه الفئة غير موجودة.', details: { poolId: 'no such pool' } });
      if (p.archived === 1) throw new AppError('VALIDATION', { message: 'هذه الفئة مؤرشفة: أعدها أولاً أو اختر غيرها.', details: { poolId: 'archived' } });
      moved = Number(db.prepare("UPDATE cards SET pool_id = ?, raffle_round_id = NULL WHERE raffle_round_id = ? AND pool_id IS NULL AND status = 'available'").run(b.poolId, id).changes);
    } else deleted = Number(db.prepare("DELETE FROM cards WHERE raffle_round_id = ? AND pool_id IS NULL AND status = 'available'").run(id).changes);
    return { moved, deleted, round: roundAdmin(db, getRound(db, id), getRaffle(db, r.raffle_id), nowS) };
  });
}

// ------------------------------------------------------------------ the entries and their names
export interface EntryAdmin {
  entryId: number;
  name: string;
  shownName: string | null;
  hidden: boolean;
  ip: string;
  device: string;
  /** Tells two phones on one address apart; the first 6 characters of the browser's id. */
  deviceTag: string | null;
  enteredAt: string;
  won: boolean;
  /** Left out of the draw for a raffle won within the raffle's repeat days (ق-11.151): as the round stands before the draw, as it was at the draw after it. The owner's alone. */
  excluded: boolean;
  /** Another entry of the round came from the same address (ق-11.156): they have one chance between them. The owner's alone. */
  shared: boolean;
}

const entryAdmin = (db: Db, e: EntryRow, excluded = e.excluded === 1): EntryAdmin => ({
  entryId: e.id,
  name: e.name,
  shownName: e.shown_name,
  hidden: e.name_hidden === 1,
  ip: e.ip,
  device: e.device,
  deviceTag: e.device_id === null ? null : e.device_id.slice(0, 6),
  enteredAt: iso(e.entered_at),
  won: e.win_id !== null,
  excluded,
  shared: db.prepare('SELECT 1 FROM raffle_entries WHERE round_id = ? AND ip = ? AND id <> ? LIMIT 1').get(e.round_id, e.ip, e.id) !== undefined,
});

/** GET /api/admin/cards/raffle-rounds/{id}/entries: who entered, the earliest first, with their names. The owner alone sees how many. */
export function raffleEntries(db: Db, id: number): { items: EntryAdmin[]; total: number } {
  const r = getRound(db, id);
  const rows = db.prepare('SELECT * FROM raffle_entries WHERE round_id = ? ORDER BY entered_at, id LIMIT ?').all(id, ENTRIES_LISTED) as unknown as EntryRow[];
  // before the draw nothing is written yet: who would be left out now
  const now = r.status === 'open' ? excludedOf(db, r) : null;
  return { total: n(db, 'SELECT COUNT(*) AS n FROM raffle_entries WHERE round_id = ?', id), items: rows.map((e) => (now ? entryAdmin(db, e, now.has(e.id)) : entryAdmin(db, e))) };
}

const nameBody = z
  .object({
    /** The owner's correction; null: the person's own again. */
    shownName: nameSchema.nullable().optional(),
    hidden: z.boolean().optional(),
  })
  .strict()
  .refine((b) => b.shownName !== undefined || b.hidden !== undefined, { message: 'nothing to change' });

/** PUT /api/admin/cards/raffle-entries/{id}: the owner corrects a name, or hides it from the home page (ق-11.119). */
export function changeEntryName(db: Db, id: number, raw: unknown): EntryAdmin {
  const b = parse(nameBody, raw);
  return db.tx(() => {
    const e = db.prepare('SELECT * FROM raffle_entries WHERE id = ?').get(id) as EntryRow | undefined;
    if (!e) throw new AppError('NOT_FOUND', { message: 'هذا التسجيل غير موجود.' });
    if (b.shownName !== undefined) db.prepare('UPDATE raffle_entries SET shown_name = ? WHERE id = ?').run(b.shownName, id);
    if (b.hidden !== undefined) db.prepare('UPDATE raffle_entries SET name_hidden = ? WHERE id = ?').run(b.hidden ? 1 : 0, id);
    const after = db.prepare('SELECT * FROM raffle_entries WHERE id = ?').get(id) as unknown as EntryRow;
    const r = getRound(db, after.round_id);
    return r.status === 'open' ? entryAdmin(db, after, excludedOf(db, r).has(after.id)) : entryAdmin(db, after);
  });
}

/** The nightly clean-up's part (db/housekeeping.ts): the entries of rounds closed long ago. The rounds and the winners' log stay. */
export const deleteOldRaffleEntries = (db: Db, nowS: number): number =>
  Number(db.prepare("DELETE FROM raffle_entries WHERE round_id IN (SELECT id FROM raffle_rounds WHERE status <> 'open' AND closed_at < ?)").run(nowS - ENTRIES_KEEP_DAYS * DAY_S).changes);
