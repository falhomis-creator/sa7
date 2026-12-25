// T129.1 — Giving one card to one person (decision ق-11.7; data-model.md "013_free_cards").
//
// One closed transaction (BEGIN IMMEDIATE, through Db.tx): the switch, the person's last card, the
// pool, the day's cap and the method's own count are read, the oldest free card of the pool is
// taken and the winner is written, all of it or none of it. The write lock is held from the first
// read, so no other draw, in this process or another, can read the same stock in between. And the
// database itself refuses a second winner for a card (card_wins.card_id is UNIQUE).
//
// Only the draws come here (the lucky hour and the hidden treasure). The cards of a match
// prediction are handed out by the owner's settling of the match (T129.5), outside the day's cap
// and the repeat rule (ق-11.21). A raffle's cards (T141.1, cards/raffle.ts) are given at its draw,
// inside both: a raffle's winner is a draw's winner for the repeat rule (ق-11.118), and its prize
// is counted in the cap of the day it closes from the moment it opens (`capUsed`, ق-11.117).
//
// Nothing here trusts the phone: the time is the server's, and who asks is the address nginx saw
// with the random id the browser keeps.

import type { Db } from '../db/db.js';
import type { DeviceKind } from '../downloads/clients.js';
import { yemenDay, yemenDayRange } from '../matches/time.js';
import { readCardSettings } from './settings.js';

export type DrawMethod = 'lucky' | 'treasure';
export type WinMethod = DrawMethod | 'prediction' | 'raffle';
/** The ways the day's cap and the repeat rule count (ق-11.9, ق-11.11; the raffle with them, ق-11.117 and ق-11.118). */
const COUNTED = "('lucky', 'treasure', 'raffle')";
const DAY_S = 86_400;

export interface Person {
  ip: string;
  /** The browser's random id (22 characters); null: a browser that keeps nothing, known by its address. */
  deviceId: string | null;
  device: DeviceKind;
}

export interface ClaimInput {
  method: DrawMethod;
  /** The pool the owner chose for this method; null: none chosen yet. */
  poolId: number | null;
  who: Person;
  nowS: number;
  /** The method's own count: at most `max` cards of this method since `sinceS` (the lucky hour's cards). */
  quota?: { max: number; sinceS: number };
  /** One card of this method per person since this moment, whatever the repeat rule says (ق-11.11). */
  oncePerPersonSince?: number;
}

export interface Win {
  id: number;
  cardId: number;
  code: string;
  method: WinMethod;
  wonAt: number;
}

/** Why nothing was given, the first reason that holds, in the order they are checked. */
export type Refusal = 'disabled' | 'repeat' | 'no_pool' | 'daily_cap' | 'quota' | 'empty';

export interface Earlier {
  method: WinMethod;
  wonAt: number;
  /** null: somebody else's card on the same address (ق-11.12). */
  code: string | null;
}

export type ClaimResult =
  | { ok: true; win: Win }
  | { ok: false; reason: Refusal; earlier: Earlier | null; /** When the repeat rule lets this person draw again. */ againAt: number | null };

export interface EarlierRow {
  method: WinMethod;
  won_at: number;
  device_id: string | null;
  code: string;
}

/**
 * This person's newest draw since `sinceS`, their own device's before another one's on the same
 * address. `mode` 'device' looks at the device alone; a browser with no id is its address.
 */
export function earlierDraw(db: Db, who: Person, sinceS: number, mode: 'either' | 'device', method: DrawMethod | null): EarlierRow | undefined {
  const person = who.deviceId === null ? 'w.ip = ?' : mode === 'either' ? '(w.device_id = ? OR w.ip = ?)' : 'w.device_id = ?';
  const args = who.deviceId === null ? [who.ip] : mode === 'either' ? [who.deviceId, who.ip] : [who.deviceId];
  return db
    .prepare(
      `SELECT w.method, w.won_at, w.device_id, c.code FROM card_wins w JOIN cards c ON c.id = w.card_id
        WHERE ${person} AND w.won_at >= ? AND ${method ? 'w.method = ?' : `w.method IN ${COUNTED}`}
        ORDER BY (w.device_id IS ?) DESC, w.won_at DESC, w.id DESC LIMIT 1`,
    )
    .get(...args, sinceS, ...(method ? [method] : []), who.deviceId) as EarlierRow | undefined;
}

/**
 * ق-11.12 as ق-11.154 left it (T141.8): the card's number is shown again to the device that won
 * it, and to nobody else. Anybody else on the winner's address is told that a card went to this
 * address, not its number (`code` null). It used to be shown also to a browser "not seen before"
 * on that address, for a winner who cleared his browser's data; on a hotspot an address passes
 * from one subscriber to the next, and a router shares one among a household, so that showed one
 * card to several people (the owner's report of 2026-12-25: «نفس الكرت وصل لثلاثة فائزين»). A
 * win without a device's id (a browser that keeps none) is its address's, as before.
 */
export function shownAgain(who: Person, e: Pick<EarlierRow, 'method' | 'won_at' | 'device_id' | 'code'>): Earlier {
  return { method: e.method, wonAt: e.won_at, code: e.device_id === who.deviceId ? e.code : null };
}

/**
 * What the cap of a Yemen day already holds (ق-11.9, ق-11.117): the cards the lucky hour, the
 * treasure and the raffles gave on the day `atS` falls on, and the prizes of the raffles that
 * close on that day and are not drawn yet, held from their opening so the lucky hour cannot eat
 * them before the draw. A raffle drawn or cancelled holds nothing more: what it gave is counted as
 * given, and what it did not give is free again (the owner's note of 2026-12-16).
 */
export function capUsed(db: Db, atS: number): number {
  const { from, to } = yemenDayRange(atS);
  const given = (db.prepare(`SELECT COUNT(*) AS n FROM card_wins WHERE day = ? AND method IN ${COUNTED}`).get(yemenDay(atS)) as { n: number }).n;
  const held = (db.prepare("SELECT COALESCE(SUM(winners * per_winner), 0) AS n FROM raffle_rounds WHERE status = 'open' AND close_at >= ? AND close_at < ?").get(from, to) as { n: number }).n;
  return given + held;
}

export function claimCard(db: Db, i: ClaimInput): ClaimResult {
  return db.tx((): ClaimResult => {
    const no = (reason: Refusal, earlier: Earlier | null = null, againAt: number | null = null): ClaimResult => ({ ok: false, reason, earlier, againAt });
    const s = readCardSettings(db);
    if (!s.enabled) return no('disabled');

    // the person first: whoever comes back sees the card they have, even when nothing is left
    if (s.repeatBlock) {
      const e = earlierDraw(db, i.who, i.nowS - s.repeatDays * DAY_S + 1, s.repeatBy, null);
      if (e) return no('repeat', shownAgain(i.who, e), e.won_at + s.repeatDays * DAY_S);
    }
    if (i.oncePerPersonSince !== undefined) {
      const e = earlierDraw(db, i.who, i.oncePerPersonSince, s.repeatBy, i.method);
      if (e) return no('repeat', shownAgain(i.who, e));
    }

    const pool = i.poolId === null ? undefined : (db.prepare('SELECT archived FROM card_pools WHERE id = ?').get(i.poolId) as { archived: number } | undefined);
    if (!pool || pool.archived === 1) return no('no_pool');

    const day = yemenDay(i.nowS);
    if (s.dailyCap > 0 && capUsed(db, i.nowS) >= s.dailyCap) return no('daily_cap');
    if (i.quota) {
      const given = (db.prepare('SELECT COUNT(*) AS n FROM card_wins WHERE method = ? AND won_at >= ?').get(i.method, i.quota.sinceS) as { n: number }).n;
      if (given >= i.quota.max) return no('quota');
    }

    // the oldest free card of the pool, in the order it was uploaded
    const card = db
      .prepare(`UPDATE cards SET status = 'won' WHERE id = (SELECT id FROM cards WHERE pool_id = ? AND status = 'available' ORDER BY id LIMIT 1) RETURNING id, code`)
      .get(i.poolId) as { id: number; code: string } | undefined;
    if (!card) return no('empty');
    const w = db
      .prepare('INSERT INTO card_wins (card_id, method, ip, device_id, device, day, won_at, seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
      .get(card.id, i.method, i.who.ip, i.who.deviceId, i.who.device, day, i.nowS, i.nowS) as { id: number };
    return { ok: true, win: { id: w.id, cardId: card.id, code: card.code, method: i.method, wonAt: i.nowS } };
  });
}
