// T129.4 — "الكنز المخفي" (decisions ق-11.15, ق-11.16, ق-11.41 to ق-11.46; contract 3.12 and 6.11).
//
// While a subscriber browses, the phone counts the pages and the time on them; when it reaches
// what the owner set (`pages` or `seconds`, whichever comes first) it asks the server for a roll.
// The server decides: no box when this person could not get a card anyway (the pool empty, the
// day's cap or the treasure's own share reached, the repeat rule), no roll sooner than `seconds`
// after the last one of this phone or this address, and otherwise a chance of `chance` in a
// hundred. A box comes with a ticket signed by the server, bound to this address and this phone,
// good for two minutes and once. Opening it draws through claimCard (cards/claim.ts) like any
// draw. The ticket holds no card: the stock may run out before it is opened.
//
// So a script that asks for rolls wins no more than a person who browses: the rolls are paced by
// the server, the chance is the server's, and without a ticket of its own there is nothing to open.
// What the server remembers of rolls and opened tickets lives in memory and a restart forgets it.
// With SA7_GRANT_SECRET the key outlives a restart, so a ticket of the last two minutes still opens
// after one, even one that was opened before it: the repeat rule (one card per person for days) is
// then what stops a second card. Without the secret the key is new and no older ticket opens.

import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db/db.js';
import { yemenDay, yemenDayRange } from '../matches/time.js';
import { isIntIn, readSetting } from '../settings/read.js';
import { claimCard, earlierDraw, type Person, type Refusal, type WinMethod } from './claim.js';
import { offerProblem, poolView, type OfferProblem } from './offer.js';
import { readCardSettings } from './settings.js';

const DAY_S = 86_400;
/** How long a box stays and can be opened. */
export const TICKET_S = 120;
/** A roll this much sooner than `seconds` after the last one still counts as on time (the phone's own clock). */
export const ROLL_SLACK_S = 2;

export interface TreasureSettings {
  enabled: boolean;
  /** Pages browsed before the phone asks. */
  pages: number;
  /** Seconds browsed before the phone asks; also the least time between two rolls of one person. */
  seconds: number;
  /** In a hundred. */
  chance: number;
  /** The treasure's own share of a Yemen day; 0: the general cap alone. */
  daily: number;
  poolId: number | null;
}

const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isPoolId = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 999_999_999;

export function readTreasureSettings(db: Db): TreasureSettings {
  return {
    enabled: readSetting(db, 'cards.treasure.enabled', false, isBool),
    pages: readSetting(db, 'cards.treasure.pages', 5, isIntIn(1, 100)),
    seconds: readSetting(db, 'cards.treasure.seconds', 120, isIntIn(10, 3600)),
    chance: readSetting(db, 'cards.treasure.chance', 20, isIntIn(1, 100)),
    daily: readSetting(db, 'cards.treasure.daily', 0, isIntIn(0, 100_000)),
    poolId: readSetting<number | null>(db, 'cards.treasure.pool', null, (v): v is number | null => isPoolId(v)),
  };
}

/** What a phone needs to count: nothing while the treasure is not offered. */
export type TreasureLook = { status: 'hidden' } | { status: 'active'; pages: number; seconds: number };

export function treasureLook(db: Db): TreasureLook {
  const s = readTreasureSettings(db);
  if (offerProblem(db, s.enabled, s.poolId)) return { status: 'hidden' };
  return { status: 'active', pages: s.pages, seconds: s.seconds };
}

const count = (db: Db, sql: string, ...args: (string | number)[]): number => (db.prepare(sql).get(...args) as { n: number }).n;

/** Why a box would give this person nothing now; null when it could give a card. */
export type NoBox = 'stock' | 'daily_cap' | 'share' | 'repeat';

export function noBoxReason(db: Db, s: TreasureSettings, who: Person, nowS: number): NoBox | null {
  if (count(db, "SELECT COUNT(*) AS n FROM cards WHERE pool_id = ? AND status = 'available'", s.poolId ?? 0) === 0) return 'stock';
  const c = readCardSettings(db);
  if (c.dailyCap > 0 && count(db, "SELECT COUNT(*) AS n FROM card_wins WHERE day = ? AND method IN ('lucky', 'treasure')", yemenDay(nowS)) >= c.dailyCap) return 'daily_cap';
  if (s.daily > 0 && count(db, "SELECT COUNT(*) AS n FROM card_wins WHERE method = 'treasure' AND won_at >= ?", yemenDayRange(nowS).from) >= s.daily) return 'share';
  if (c.repeatBlock && earlierDraw(db, who, nowS - c.repeatDays * DAY_S + 1, c.repeatBy, null)) return 'repeat';
  return null;
}

const iso = (s: number): string => new Date(s * 1000).toISOString().replace('.000Z', 'Z');

/** `expiresInS`: the box's life from now, for a phone whose own clock may be wrong. */
export type RollAnswer = { box: false } | { box: true; ticket: string; expiresAt: string; expiresInS: number };

export type TreasureRefusal = 'closed' | 'bad_ticket' | 'expired' | 'used' | Exclude<Refusal, 'disabled' | 'no_pool'>;
export interface Earlier {
  code: string | null;
  method: WinMethod;
  wonAt: string;
}
export type OpenAnswer = { ok: true; card: { code: string; wonAt: string } } | { ok: false; reason: TreasureRefusal; earlier: Earlier | null; againAt: string | null };

const TICKET = /^(\d{10})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

/**
 * The server's side of the treasure: the rolls of each phone and address, and the tickets already
 * opened. One per backend.
 */
export class TreasureDesk {
  private readonly key: Buffer;
  private readonly random: () => number;
  /** "d:<id>" and "i:<address>" -> when it last rolled. */
  private readonly rolls = new Map<string, number>();
  /** The nonce of each opened ticket -> when the ticket expires. */
  private readonly used = new Map<string, number>();
  private lastSweep = 0;

  /**
   * `secret`: SA7_GRANT_SECRET when the backend has it (the key is derived from it, for this use
   * alone); otherwise a random key for the life of the process. `random`: 0 <= x < 1, for tests.
   */
  constructor(o: { secret?: string; random?: () => number } = {}) {
    this.key = createHmac('sha256', o.secret ?? randomBytes(32).toString('hex')).update('sa7 treasure ticket v1').digest();
    this.random = o.random ?? (() => randomInt(1_000_000) / 1_000_000);
  }

  private sign(expiresAt: number, nonce: string, who: Person): string {
    return createHmac('sha256', this.key).update(`${expiresAt}.${nonce}.${who.ip}.${who.deviceId ?? ''}`).digest('base64url');
  }

  private sweep(nowS: number): void {
    if (nowS - this.lastSweep < 60) return;
    this.lastSweep = nowS;
    for (const [k, t] of this.rolls) if (nowS - t > 3600) this.rolls.delete(k);
    for (const [k, t] of this.used) if (t < nowS) this.used.delete(k);
  }

  /** A roll: a box with its ticket, or nothing (the same answer whatever the reason). */
  roll(db: Db, who: Person, nowS: number): RollAnswer {
    this.sweep(nowS);
    const s = readTreasureSettings(db);
    if (offerProblem(db, s.enabled, s.poolId)) return { box: false };
    const keys = [`i:${who.ip}`, ...(who.deviceId ? [`d:${who.deviceId}`] : [])];
    // paced by the server: not sooner than `seconds` after this phone's or this address's last roll
    if (keys.some((k) => nowS - (this.rolls.get(k) ?? -Infinity) < s.seconds - ROLL_SLACK_S)) return { box: false };
    for (const k of keys) this.rolls.set(k, nowS);
    if (noBoxReason(db, s, who, nowS)) return { box: false };
    if (this.random() * 100 >= s.chance) return { box: false };
    const expiresAt = nowS + TICKET_S;
    const nonce = randomBytes(16).toString('base64url');
    return { box: true, ticket: `${expiresAt}.${nonce}.${this.sign(expiresAt, nonce, who)}`, expiresAt: iso(expiresAt), expiresInS: TICKET_S };
  }

  /** Opening a box: the ticket checked and spent, then a draw like any other. */
  open(db: Db, who: Person, ticket: string, nowS: number): OpenAnswer {
    this.sweep(nowS);
    const no = (reason: TreasureRefusal): OpenAnswer => ({ ok: false, reason, earlier: null, againAt: null });
    const m = TICKET.exec(ticket);
    if (!m) return no('bad_ticket');
    const [, exp, nonce, sig] = m as unknown as [string, string, string, string];
    const want = Buffer.from(this.sign(Number(exp), nonce, who));
    const got = Buffer.from(sig);
    // signed by this server for this address and this phone, or nothing
    if (want.length !== got.length || !timingSafeEqual(want, got)) return no('bad_ticket');
    if (Number(exp) < nowS) return no('expired');
    if (this.used.has(nonce)) return no('used');
    this.used.set(nonce, Number(exp));

    const s = readTreasureSettings(db);
    if (offerProblem(db, s.enabled, s.poolId)) return no('closed');
    const r = claimCard(db, { method: 'treasure', poolId: s.poolId, who, nowS, ...(s.daily > 0 ? { quota: { max: s.daily, sinceS: yemenDayRange(nowS).from } } : {}) });
    if (r.ok) return { ok: true, card: { code: r.win.code, wonAt: iso(r.win.wonAt) } };
    if (r.reason === 'disabled' || r.reason === 'no_pool') return no('closed');
    return {
      ok: false,
      reason: r.reason,
      earlier: r.earlier ? { code: r.earlier.code, method: r.earlier.method, wonAt: iso(r.earlier.wonAt) } : null,
      againAt: r.againAt === null ? null : iso(r.againAt),
    };
  }
}

// ------------------------------------------------------------------ the owner's view
export interface TreasureAdmin {
  settings: TreasureSettings;
  pool: { id: number; name: string; available: number; archived: boolean } | null;
  problem: OfferProblem | null;
  /** Treasure cards given today (Yemen day). */
  givenToday: number;
  /** Why a box can give nothing to anyone now (the pool empty, the day's cap or the treasure's share reached). */
  stopped: Exclude<NoBox, 'repeat'> | null;
}

export function treasureAdmin(db: Db, nowS: number): TreasureAdmin {
  const s = readTreasureSettings(db);
  const problem = offerProblem(db, s.enabled, s.poolId);
  // nobody's repeat rule: an address that never drew
  const why = problem ? null : noBoxReason(db, s, { ip: '', deviceId: null, device: 'other' }, nowS);
  return {
    settings: s,
    pool: poolView(db, s.poolId),
    problem,
    givenToday: count(db, "SELECT COUNT(*) AS n FROM card_wins WHERE method = 'treasure' AND day = ?", yemenDay(nowS)),
    stopped: why === 'repeat' ? null : why,
  };
}
