// T129.6 — «كروتي» and the congratulations panel (FR-1612; decisions ق-11.1, ق-11.23, and from
// ق-11.57).
//
// A phone's cards: those won by its own id, for the repeat rule's days or 30 days, whichever is
// longer (ق-11.23). By its id ONLY, never by its address (ق-11.57): addresses go to other
// subscribers within days, and «كروتي» shows its cards unasked for a month. (The repeat rule shows
// an address's card to the one who tries to draw on it, ق-11.12; that stays as it is.) A browser
// with no id has no cards here. Shown whatever the switches say: a card won before the owner turned
// the system off stays its winner's (ق-11.1).
// "seen": a card drawn (the lucky hour, the treasure) is seen at once; a prediction's card is seen
// once its winner has had the congratulations panel, or opened it in the matches card.
// The numbers go to their owner only; the callers log counts.
// T132: a prediction's winner may take more than one card (ق-11.100): each is an item, and `prize`
// names the first of them, so the phone shows them in one congratulations panel (ق-11.104).
// T141.1: a raffle's cards the same way (ق-11.123): seen once their winner has had the panel, the
// cards of one winner under one `prize`, and `raffle` the name the owner gave it.

import { z } from 'zod';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import type { Person, WinMethod } from './claim.js';
import { readCardSettings } from './settings.js';

/** «كروتي» keeps a card at least this long. */
export const KEEP_MIN_DAYS = 30;
/** The most cards a phone is sent. */
export const MINE_MAX = 50;

const DAY_S = 86_400;
const iso = (s: number): string => new Date(s * 1000).toISOString().replace('.000Z', 'Z');

export interface MyCard {
  /** The win's number: what "seen" names. */
  id: number;
  code: string;
  method: WinMethod;
  /** The match of a prediction's card, «الهلال × النصر». */
  match: string | null;
  /** The name of a raffle's card, as the owner wrote it (T141.1); null for the other ways. */
  raffle: string | null;
  /** The prize of a prediction's card: the exact score, or who wins (ق-11.92); null for the other ways. */
  tier: 'score' | 'outcome' | null;
  /** The first card of its winner's prize (a prediction's, a raffle's), the same for all of them (ق-11.104): the phone shows them together. Null for the draws. */
  prize: number | null;
  wonAt: string;
  seen: boolean;
}

export interface MyCards {
  /** How long a card stays here, in days. */
  keepDays: number;
  items: MyCard[];
}

export const keepDays = (db: Db): number => Math.max(KEEP_MIN_DAYS, readCardSettings(db).repeatDays);


interface Row {
  id: number;
  code: string;
  method: WinMethod;
  match: string | null;
  raffle: string | null;
  tier: 'score' | 'outcome' | null;
  prize: number | null;
  won_at: number;
  seen_at: number | null;
}

/** GET /api/cards/mine. */
export function myCards(db: Db, who: Person, nowS: number): MyCards {
  const days = keepDays(db);
  if (who.deviceId === null) return { keepDays: days, items: [] };
  const rows = db
    .prepare(
      `SELECT w.id, c.code, w.method, r.home || ' × ' || r.away AS match, f.title AS raffle, r.kind AS tier, CASE WHEN w.method IN ('prediction', 'raffle') THEN coalesce(w.lead_id, w.id) END AS prize, w.won_at, w.seen_at
         FROM card_wins w JOIN cards c ON c.id = w.card_id LEFT JOIN prediction_rounds r ON r.id = w.round_id
         LEFT JOIN raffle_rounds rr ON rr.id = w.raffle_round_id LEFT JOIN raffles f ON f.id = rr.raffle_id
        WHERE w.device_id = ? AND w.won_at > ? ORDER BY w.won_at DESC, w.id DESC LIMIT ?`,
    )
    .all(who.deviceId, nowS - days * DAY_S, MINE_MAX) as unknown as Row[];
  return { keepDays: days, items: rows.map((r) => ({ id: r.id, code: r.code, method: r.method, match: r.match, raffle: r.raffle, tier: r.tier, prize: r.prize, wonAt: iso(r.won_at), seen: r.seen_at !== null })) };
}

const seenBody = z.object({ ids: z.array(z.number().int().positive()).min(1).max(MINE_MAX) }).strict();

/**
 * POST /api/cards/seen: the congratulations panel was shown (ق-11.23). Only cards this phone would
 * see in «كروتي» are marked; the others are passed over. The number marked now.
 */
export function markSeen(db: Db, who: Person, raw: unknown, nowS: number): { marked: number } {
  const r = seenBody.safeParse(raw ?? {});
  if (!r.success) throw new AppError('VALIDATION', { details: { ids: 'the numbers of the cards shown, 1 to 50' } });
  const visible = new Set(myCards(db, who, nowS).items.map((c) => c.id));
  const ids = [...new Set(r.data.ids)].filter((id) => visible.has(id));
  if (!ids.length) return { marked: 0 };
  return {
    marked: Number(db.prepare(`UPDATE card_wins SET seen_at = ? WHERE seen_at IS NULL AND id IN (SELECT value FROM json_each(?))`).run(nowS, JSON.stringify(ids)).changes),
  };
}
