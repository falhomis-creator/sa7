// T129.3 — "ساعة الحظ" (decisions ق-11.13, ق-11.14, ق-11.34 to ق-11.39; contract 3.12 and 6.11).
//
// Every day at the owner's time (Yemen clock) the hour opens for `minutes` minutes with `count`
// cards from the owner's pool. The fastest get them: the draw is claimCard (cards/claim.ts), one
// closed transaction, with the hour's own count (`quota`, the lucky cards given since the hour
// opened) and one card per person in the hour whatever the repeat rule says. The hour ends when its
// minutes run out, its cards are given, the pool is empty or the day's cap is reached, whichever
// comes first; what was not drawn is not carried to the next day.
//
// The server's clock decides, never the phone's: the state carries the server's time with the
// moment the hour opens, so a phone whose clock is wrong counts down right, and a draw before the
// opening or after the end is refused here whatever the phone shows.

import type { Db } from '../db/db.js';
import { yemenDay, yemenDayRange } from '../matches/time.js';
import { isClockTime, isIntIn, readSetting } from '../settings/read.js';
import { claimCard, earlierDraw, shownAgain, type Person, type Refusal, type WinMethod } from './claim.js';
import { readCardSettings } from './settings.js';

const DAY_S = 86_400;
export const LUCKY_MINUTES_MAX = 720;
export const LUCKY_COUNT_MAX = 10_000;

export interface LuckySettings {
  enabled: boolean;
  /** "21:00", Yemen time. */
  start: string;
  count: number;
  minutes: number;
  /** null: no pool chosen yet. */
  poolId: number | null;
}

const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isPoolId = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 999_999_999;

export function readLuckySettings(db: Db): LuckySettings {
  const pool = readSetting<number | null>(db, 'cards.lucky.pool', null, (v): v is number | null => isPoolId(v));
  return {
    enabled: readSetting(db, 'cards.lucky.enabled', false, isBool),
    start: readSetting(db, 'cards.lucky.start', '21:00', isClockTime),
    count: readSetting(db, 'cards.lucky.count', 20, isIntIn(1, LUCKY_COUNT_MAX)),
    minutes: readSetting(db, 'cards.lucky.minutes', 60, isIntIn(5, LUCKY_MINUTES_MAX)),
    poolId: pool,
  };
}

export interface LuckyWindow {
  /** The hour open now, or else the next one to open. */
  startAt: number;
  endAt: number;
  open: boolean;
  /** The latest opening at or before now (the hour that runs now, or the last one that ran). */
  lastStartAt: number;
}

/**
 * The hour that runs now, or the next one. The opening is the owner's time on the Yemen calendar
 * day; an hour that opens late in the evening runs past midnight into the next day.
 */
export function luckyWindow(start: string, minutes: number, nowS: number): LuckyWindow {
  const [h, m] = start.split(':').map(Number) as [number, number];
  const today = yemenDayRange(nowS).from + h * 3600 + m * 60;
  // yesterday's opening is always at or before now, tomorrow's always after it
  const last = nowS >= today ? today : today - DAY_S;
  const length = minutes * 60;
  if (nowS < last + length) return { startAt: last, endAt: last + length, open: true, lastStartAt: last };
  const next = nowS < today ? today : today + DAY_S;
  return { startAt: next, endAt: next + length, open: false, lastStartAt: last };
}

// ------------------------------------------------------------------ what a phone is told
export type LuckyStatus = 'hidden' | 'waiting' | 'open' | 'ended';
/** Why an hour still running gives nothing more. */
export type EndedBy = 'sold_out' | 'daily_cap';

export interface Mine {
  /** null: a card went to this address, not to this phone (ق-11.12). */
  code: string | null;
  method: WinMethod;
  wonAt: string;
}

export type LuckyState =
  | { status: 'hidden'; now: string }
  | {
      status: Exclude<LuckyStatus, 'hidden'>;
      /** The server's time: the phone counts down from it, not from its own clock. */
      now: string;
      /** The hour that runs (open, ended) or the next one (waiting). */
      startAt: string;
      endAt: string;
      /** The opening as the owner set it, "21:00". */
      start: string;
      /** The cards of one hour. */
      count: number;
      /** Drawn in this hour (waiting: 0). */
      given: number;
      /** What may still be drawn in this hour (0 unless open). */
      remaining: number;
      endedBy: EndedBy | null;
      /** Waiting: the hour that already ran today, and how many it gave. */
      previous: { startAt: string; given: number } | null;
      /** The card this person has (ق-11.12): shown instead of the button. */
      mine: Mine | null;
      /** When the repeat rule lets this person draw again; null when it does not hold. */
      againAt: string | null;
    };

const iso = (s: number): string => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
const n = (db: Db, sql: string, ...args: (string | number)[]): number => (db.prepare(sql).get(...args) as { n: number }).n;
const givenBetween = (db: Db, from: number, to: number): number => n(db, "SELECT COUNT(*) AS n FROM card_wins WHERE method = 'lucky' AND won_at >= ? AND won_at < ?", from, to);

/** Why the hour is not offered at all, or null when it is. */
export type LuckyProblem = 'system_off' | 'off' | 'no_pool' | 'pool_gone' | 'pool_archived';

function problemOf(db: Db, l: LuckySettings): LuckyProblem | null {
  if (!readCardSettings(db).enabled) return 'system_off';
  if (!l.enabled) return 'off';
  if (l.poolId === null) return 'no_pool';
  const p = db.prepare('SELECT archived FROM card_pools WHERE id = ?').get(l.poolId) as { archived: number } | undefined;
  if (!p) return 'pool_gone';
  return p.archived === 1 ? 'pool_archived' : null;
}

/** What may still be drawn in the open hour, and why nothing may. */
function stock(db: Db, l: LuckySettings, given: number, nowS: number): { remaining: number; endedBy: EndedBy | null } {
  const hour = Math.max(0, l.count - given);
  const pool = n(db, "SELECT COUNT(*) AS n FROM cards WHERE pool_id = ? AND status = 'available'", l.poolId ?? 0);
  const cap = readCardSettings(db).dailyCap;
  const capLeft = cap > 0 ? Math.max(0, cap - n(db, "SELECT COUNT(*) AS n FROM card_wins WHERE day = ? AND method IN ('lucky', 'treasure')", yemenDay(nowS))) : Infinity;
  const remaining = Math.min(hour, pool, capLeft);
  if (remaining > 0) return { remaining, endedBy: null };
  return { remaining: 0, endedBy: hour === 0 || pool === 0 ? 'sold_out' : 'daily_cap' };
}

/** The card this person has, by the same rules as the draw: the repeat rule, or one card in the hour. */
function mineOf(db: Db, who: Person, w: LuckyWindow, nowS: number): { mine: Mine | null; againAt: string | null } {
  const s = readCardSettings(db);
  if (s.repeatBlock) {
    const e = earlierDraw(db, who, nowS - s.repeatDays * DAY_S + 1, s.repeatBy, null);
    if (!e) return { mine: null, againAt: null };
    const shown = shownAgain(db, who, e);
    return { mine: { code: shown.code, method: shown.method, wonAt: iso(shown.wonAt) }, againAt: iso(e.won_at + s.repeatDays * DAY_S) };
  }
  const e = earlierDraw(db, who, w.lastStartAt, s.repeatBy, 'lucky');
  if (!e) return { mine: null, againAt: null };
  const shown = shownAgain(db, who, e);
  return { mine: { code: shown.code, method: shown.method, wonAt: iso(shown.wonAt) }, againAt: null };
}

/** The lucky hour as a phone sees it; `who` null: as the owner sees it (no card of anyone's). */
export function luckyState(db: Db, nowS: number, who: Person | null): LuckyState {
  const l = readLuckySettings(db);
  if (problemOf(db, l)) return { status: 'hidden', now: iso(nowS) };
  const w = luckyWindow(l.start, l.minutes, nowS);
  const person = who ? mineOf(db, who, w, nowS) : { mine: null, againAt: null };
  const base = { now: iso(nowS), startAt: iso(w.startAt), endAt: iso(w.endAt), start: l.start, count: l.count, ...person };
  if (w.open) {
    const given = givenBetween(db, w.startAt, w.endAt);
    const { remaining, endedBy } = stock(db, l, given, nowS);
    return { ...base, status: remaining > 0 ? 'open' : 'ended', given, remaining, endedBy, previous: null };
  }
  // the hour that ran earlier today (or ended today, when it opened before midnight)
  const lastEnd = w.lastStartAt + l.minutes * 60;
  const previous = lastEnd >= yemenDayRange(nowS).from ? { startAt: iso(w.lastStartAt), given: givenBetween(db, w.lastStartAt, lastEnd) } : null;
  return { ...base, status: 'waiting', given: 0, remaining: 0, endedBy: null, previous };
}

// ------------------------------------------------------------------ the draw
export type LuckyRefusal = 'closed' | 'not_open' | Exclude<Refusal, 'disabled' | 'no_pool'>;

export type LuckyDraw =
  | { ok: true; card: { code: string; wonAt: string } }
  | { ok: false; reason: LuckyRefusal; earlier: Mine | null; againAt: string | null };

export function luckyDraw(db: Db, who: Person, nowS: number): LuckyDraw {
  const l = readLuckySettings(db);
  const no = (reason: LuckyRefusal): LuckyDraw => ({ ok: false, reason, earlier: null, againAt: null });
  if (problemOf(db, l)) return no('closed');
  const w = luckyWindow(l.start, l.minutes, nowS);
  if (!w.open) return no('not_open');
  const r = claimCard(db, { method: 'lucky', poolId: l.poolId, who, nowS, quota: { max: l.count, sinceS: w.startAt }, oncePerPersonSince: w.startAt });
  if (r.ok) return { ok: true, card: { code: r.win.code, wonAt: iso(r.win.wonAt) } };
  // the switch or the pool changed between the look above and the draw
  if (r.reason === 'disabled' || r.reason === 'no_pool') return no('closed');
  return {
    ok: false,
    reason: r.reason,
    earlier: r.earlier ? { code: r.earlier.code, method: r.earlier.method, wonAt: iso(r.earlier.wonAt) } : null,
    againAt: r.againAt === null ? null : iso(r.againAt),
  };
}

// ------------------------------------------------------------------ the owner's view
export interface LuckyAdmin {
  settings: LuckySettings;
  /** The pool's name, when it exists. */
  pool: { id: number; name: string; available: number; archived: boolean } | null;
  /** Why subscribers see nothing; null when the hour is offered. */
  problem: LuckyProblem | null;
  /** The hour as a phone sees it (with no card of anyone's); hidden while there is a problem. */
  state: LuckyState;
  /** The hour as it would run if it were offered: the owner sees the times before he turns it on. */
  window: { startAt: string; endAt: string; open: boolean };
}

export function luckyAdmin(db: Db, nowS: number): LuckyAdmin {
  const l = readLuckySettings(db);
  const p =
    l.poolId === null
      ? undefined
      : (db.prepare("SELECT id, name, archived, (SELECT COUNT(*) FROM cards c WHERE c.pool_id = p.id AND c.status = 'available') AS available FROM card_pools p WHERE id = ?").get(l.poolId) as
          | { id: number; name: string; archived: number; available: number }
          | undefined);
  const w = luckyWindow(l.start, l.minutes, nowS);
  return {
    settings: l,
    pool: p ? { id: p.id, name: p.name, available: p.available, archived: p.archived === 1 } : null,
    problem: problemOf(db, l),
    state: luckyState(db, nowS, null),
    window: { startAt: iso(w.startAt), endAt: iso(w.endAt), open: w.open },
  };
}
