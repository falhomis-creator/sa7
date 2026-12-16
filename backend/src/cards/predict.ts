// T129.5 — "توقّع المباراة واربح" (FR-1612; data-model.md "014_predictions"; decisions ق-11.17 to
// ق-11.24 and ق-11.47 onward). T131.2 (FR-1614; "016_predict_tiers"; ق-11.85 to ق-11.95, ق-11.99):
// by lottery, and in two kinds at once.
//
// The owner opens a match for predictions: the kind (the score, or who wins), and its cards: held
// from a pool (ق-11.20) or pasted for this match alone (ق-11.19). A match may have a round of each
// kind at once (ق-11.89), each with its own cards, winners and draw: the lottery (the default) or
// the earliest first (ق-11.85), the draw fixed once someone predicted (ق-11.87). A round knows its
// match by the source and the source's id, and follows its kickoff while the match is there; a
// match postponed or cancelled cancels its rounds and gives their pools' cards back.
//
// A subscriber makes one prediction for the match (ق-11.90): who wins, and the score if they like.
// The score makes the winner, so the server writes the person's row in each round it fits: the
// score's round gets the score, the winner's round the winner it makes; who wins alone goes to the
// winner's round only. Until the kickoff by the server's clock, once each (the repeat rule's idea of
// a person, cards.repeat_by), and may change it; a change makes the changed row later.
//
// The owner approves the result once for the match (ق-11.92): in one transaction the score's round
// first, then the winner's round among those who did not win a card already (ق-11.91, one card a
// person a match), each by its draw. Outside the day's cap and the repeat rule (ق-11.21). How the
// cards are drawn is the owner's business and never in a subscriber's answer (ق-11.99). Card
// numbers are never logged: the callers log row ids and counts (ق-11.24).
//
// T132 ("017_cards_per_winner"; ق-11.100 to ق-11.105): every winner of a prize takes the same number
// of cards (per_winner, 1 to 10), together. A pool holds winners × per_winner of its cards; pasted
// cards are that many (their count a whole number of winners). A winner's cards are one row each in
// the winners' log: the first is the prediction's (win_id), the others name it (lead_id).
//
// T134 ("018_predict_paths_names"; ق-11.106 to ق-11.111): one path a person a match: the exact
// score (goals alone) or who wins (the winner alone), one row in that prize's round, never both;
// switched freely before the kickoff. Each prize draws among its own path only. The person gives a
// name (2 to 40 letters); the owner may correct or hide it; the score's winners are named on the
// home page until winners_visible_until (cards.predict.winners_hours after the result).

import { randomInt } from 'node:crypto';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import { displayStatus, loadNames, UNKNOWN_TEAM } from '../matches/store.js';
import { yemenDay } from '../matches/time.js';
import { readSetting } from '../settings/read.js';
import { REGISTRY } from '../settings/registry.js';
import { shownAgain, type Person } from './claim.js';
import { parseCodes, SAMPLES_MAX, UPLOAD_MAX_CARDS } from './codes.js';
import { readCardSettings } from './settings.js';

export type PredictKind = 'score' | 'outcome';
export type Outcome = 'home' | 'draw' | 'away';
export type RoundState = 'open' | 'waiting' | 'settled' | 'cancelled';
export type CancelReason = 'owner' | 'postponed' | 'cancelled';
export type DrawMode = 'lottery' | 'first';
/** A whole number from 0 to n - 1, at random: the lottery's (crypto.randomInt unless a test fixes it). */
export type Lottery = (n: number) => number;

/** The most goals a subscriber can predict for one team. */
export const PICK_MAX = 20;
/** The most goals in a result the owner approves. */
export const RESULT_MAX = 99;
/** The most winners a match can have. */
export const WINNERS_MAX = 10_000;
/** The most cards one winner of a prize takes (ق-11.100). */
export const PER_WINNER_MAX = 10;
/** A closed round stays on the subscriber's card this long after its kickoff. */
export const SHOWN_AFTER_S = 2 * 86_400;
/** How far ahead the owner's list of matches to open reaches. */
export const UPCOMING_S = 7 * 86_400;
/** The predictions of a round closed longer than this are deleted by the nightly clean-up. */
export const PREDICTIONS_KEEP_DAYS = 90;
/** Closed rounds on the owner's list. */
export const CLOSED_SHOWN = 60;
/** The owner's texts: the general one (cards.predict.note) and a match's own (ق-11.93). */
export const NOTE_MAX = 300;
export const DEFAULT_NOTE = 'توقّع نتيجة المباراة قبل صافرة البداية، وقد تربح كرتاً مجانياً. بالتوفيق!';
/** The predictor's name, in letters after it is cleaned (ق-11.108). */
export const NAME_MIN = 2;
export const NAME_MAX = 40;
/** How long the score's winners are named on the home page, by default and at most (ق-11.110). */
export const WINNERS_HOURS_DEFAULT = 24;
export const WINNERS_HOURS_MAX = 720;
/** The owner's list of a round's predictions, at most. */
export const PREDICTIONS_LISTED = 2_000;

const DAY_S = 86_400;
const iso = (s: number): string => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';

export const outcomeOf = (home: number, away: number): Outcome => (home > away ? 'home' : home < away ? 'away' : 'draw');

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) throw new AppError('VALIDATION', { details: Object.fromEntries(r.error.issues.map((i) => [i.path.join('.') || 'body', i.message])) });
  return r.data;
}

/**
 * A name as it is kept (ق-11.108): one form of each letter, without control and invisible format
 * characters (a right-to-left override would turn what follows it around), the spaces made one and
 * trimmed. Its length is counted in letters, as SQLite counts it.
 */
export function cleanName(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}
const nameOk = (name: string): boolean => [...name].length >= NAME_MIN && [...name].length <= NAME_MAX;
export const nameSchema = z
  .string()
  .max(NAME_MAX * 8)
  .transform(cleanName)
  .refine(nameOk, `${NAME_MIN} to ${NAME_MAX} letters`);

/** cards.predict.winners_hours: the hours the score's winners are named, from the result. */
export const readWinnersHours = (db: Db): number =>
  readSetting(db, 'cards.predict.winners_hours', WINNERS_HOURS_DEFAULT, (v): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= WINNERS_HOURS_MAX);

// ------------------------------------------------------------------ the switch
export const readPredictEnabled = (db: Db): boolean => readSetting(db, 'cards.predict.enabled', false, isBool);

/** The owner's general text, as the registry stores it (trimmed); null when empty (ق-11.93). */
export function readPredictNote(db: Db): string | null {
  const raw = readSetting<unknown>(db, 'cards.predict.note', DEFAULT_NOTE, (v): v is unknown => typeof v === 'string');
  const r = REGISTRY.get('cards.predict.note')?.check(raw);
  const text = r?.ok && typeof r.value === 'string' ? r.value : DEFAULT_NOTE;
  return text || null;
}

/** Why subscribers see no prediction; null when they do. A round needs nothing more: its cards are its own. */
export function predictProblem(db: Db): 'system_off' | 'off' | null {
  if (!readCardSettings(db).enabled) return 'system_off';
  return readPredictEnabled(db) ? null : 'off';
}

// ------------------------------------------------------------------ rows
interface RoundRow {
  id: number;
  provider: string;
  provider_match_id: string;
  competition: string;
  home: string;
  away: string;
  kickoff_at: number;
  kind: PredictKind;
  pool_id: number | null;
  winners: number;
  status: 'open' | 'settled' | 'cancelled';
  home_score: number | null;
  away_score: number | null;
  closed_at: number | null;
  closed_by: string | null;
  cancel_reason: CancelReason | null;
  created_at: number;
  created_by: string | null;
  draw: DrawMode;
  note: string | null;
  per_winner: number;
  /** The score's winners are named on the home page until then (ق-11.110); null: not settled, or not the score's. */
  winners_visible_until: number | null;
}

interface MatchRow {
  id: number;
  provider: string;
  provider_match_id: string;
  competition: string;
  home: string;
  away: string;
  home_full: string | null;
  away_full: string | null;
  kickoff_at: number;
  status: 'scheduled' | 'live' | 'finished' | 'postponed' | 'cancelled';
  home_score: number | null;
  away_score: number | null;
  manual: number;
  hidden: number;
}

const MATCH = `SELECT m.id, m.provider, m.provider_match_id, c.name AS competition, m.home, m.away, m.home_full, m.away_full, m.kickoff_at, m.status,
  m.home_score, m.away_score, m.manual, m.hidden FROM matches m JOIN competitions c ON c.id = m.competition_id`;

const roundRow = (db: Db, id: number): RoundRow | undefined => db.prepare('SELECT * FROM prediction_rounds WHERE id = ?').get(id) as RoundRow | undefined;
/** The rounds of this round's match that are not cancelled: the score's first (ق-11.89). */
const tiersOf = (db: Db, r: Pick<RoundRow, 'provider' | 'provider_match_id'>): RoundRow[] =>
  db
    .prepare("SELECT * FROM prediction_rounds WHERE provider = ? AND provider_match_id = ? AND status <> 'cancelled' ORDER BY CASE kind WHEN 'score' THEN 0 ELSE 1 END, id")
    .all(r.provider, r.provider_match_id) as unknown as RoundRow[];
const matchOf = (db: Db, r: Pick<RoundRow, 'provider' | 'provider_match_id'>): MatchRow | undefined =>
  db.prepare(`${MATCH} WHERE m.provider = ? AND m.provider_match_id = ?`).get(r.provider, r.provider_match_id) as MatchRow | undefined;

/** The names as the matches card shows them, kept with the round (the match goes after 7 days). */
function shownNames(names: ReturnType<typeof loadNames>, m: MatchRow): { competition: string; home: string; away: string } {
  const team = (s: string, full: string | null) => (s.trim() ? names.ar('team', s, full) : UNKNOWN_TEAM);
  return { competition: names.ar('competition', m.competition), home: team(m.home, m.home_full), away: team(m.away, m.away_full) };
}

const stateOf = (r: Pick<RoundRow, 'status' | 'kickoff_at'>, nowS: number): RoundState => (r.status === 'open' ? (nowS < r.kickoff_at ? 'open' : 'waiting') : r.status);

/** A pool's cards held for the round go back to it. */
const release = (db: Db, roundId: number, limit = -1): number =>
  Number(
    db
      .prepare(`UPDATE cards SET status = 'available', round_id = NULL WHERE id IN (SELECT id FROM cards WHERE round_id = ? AND status = 'reserved' ORDER BY id DESC LIMIT ?)`)
      .run(roundId, limit).changes,
  );

function cancel(db: Db, roundId: number, reason: CancelReason, nowS: number, admin: string | null): void {
  release(db, roundId);
  db.prepare("UPDATE prediction_rounds SET status = 'cancelled', cancel_reason = ?, closed_at = ?, closed_by = ? WHERE id = ?").run(reason, nowS, admin, roundId);
}

/**
 * The open rounds follow their match while it is there: its kickoff and names; a match postponed or
 * cancelled cancels its round and gives its pool's cards back (ق-11.17). A match that is gone (the
 * nightly clean-up, the owner deleted it, the source moved it to another day) leaves its round as
 * it was: the owner can still approve a result. Called before every read and change of the rounds.
 */
export function refreshRounds(db: Db, nowS: number): void {
  const open = db.prepare("SELECT * FROM prediction_rounds WHERE status = 'open'").all() as unknown as RoundRow[];
  if (!open.length) return;
  db.tx(() => {
    const names = loadNames(db);
    for (const r of open) {
      const now = roundRow(db, r.id);
      if (!now || now.status !== 'open') continue;
      const m = matchOf(db, r);
      if (!m) continue;
      if (m.status === 'postponed' || m.status === 'cancelled') {
        cancel(db, r.id, m.status, nowS, null);
        continue;
      }
      const n = shownNames(names, m);
      if (m.kickoff_at !== r.kickoff_at || n.home !== r.home || n.away !== r.away || n.competition !== r.competition)
        db.prepare('UPDATE prediction_rounds SET kickoff_at = ?, home = ?, away = ?, competition = ? WHERE id = ?').run(m.kickoff_at, n.home, n.away, n.competition, r.id);
    }
  });
}

// ------------------------------------------------------------------ the person
interface PredictionRow {
  id: number;
  round_id: number;
  ip: string;
  device_id: string | null;
  device: string;
  home: number | null;
  away: number | null;
  outcome: Outcome;
  predicted_at: number;
  win_id: number | null;
  predictor_name: string | null;
  shown_name: string | null;
  name_hidden: number;
}

/** This person's prediction in the round: the repeat rule's idea of a person (cards.repeat_by), their own device's first. */
function mine(db: Db, roundId: number, who: Person): PredictionRow | undefined {
  const mode = readCardSettings(db).repeatBy;
  const person = who.deviceId === null ? 'ip = ?' : mode === 'either' ? '(device_id = ? OR ip = ?)' : 'device_id = ?';
  const args = who.deviceId === null ? [who.ip] : mode === 'either' ? [who.deviceId, who.ip] : [who.deviceId];
  return db.prepare(`SELECT * FROM predictions WHERE round_id = ? AND ${person} ORDER BY (device_id IS ?) DESC, id LIMIT 1`).get(roundId, ...args, who.deviceId) as PredictionRow | undefined;
}

/** Two predictions are one person's by the repeat rule (cards.repeat_by), as `mine` finds them: one prize a person a match (ق-11.91). With one path a person (ق-11.106) a guard: two devices on one address become one person when the rule turns to `either`. */
const samePerson = (mode: 'either' | 'device', a: Pick<PredictionRow, 'ip' | 'device_id'>, b: Pick<PredictionRow, 'ip' | 'device_id'>): boolean =>
  (a.device_id !== null && a.device_id === b.device_id) || ((mode === 'either' || (a.device_id === null && b.device_id === null)) && a.ip === b.ip);

const right = (r: Pick<RoundRow, 'kind' | 'home_score' | 'away_score'>, p: Pick<PredictionRow, 'home' | 'away' | 'outcome'>): boolean =>
  r.home_score !== null && r.away_score !== null && (r.kind === 'score' ? p.home === r.home_score && p.away === r.away_score : p.outcome === outcomeOf(r.home_score, r.away_score));

// ------------------------------------------------------------------ the subscriber
export interface PickView {
  /** The path (ق-11.106): the exact score, or who wins. */
  kind: PredictKind;
  /** The score, on the score's path; null on who wins. */
  home: number | null;
  away: number | null;
  /** Who wins: the one chosen, or the one the score makes. */
  outcome: Outcome;
  at: string;
  /** The name this person gave (ق-11.108); null for a prediction made before names. */
  name: string | null;
}

/** One prize of the match as the subscriber sees it: its kind and how many cards, never how they are drawn (ق-11.99). */
export interface SubTier {
  roundId: number;
  kind: PredictKind;
  winners: number;
  /** The cards each winner takes, together (ق-11.100); the prize's cards are winners × perWinner. */
  perWinner: number;
  state: RoundState;
  /** After the cards were given: won, right but not among the winners, not right, or not drawn here because the score's card is theirs (ق-11.91). */
  verdict: 'won' | 'right' | 'wrong' | 'won_other' | null;
  /** The cards, for their winner (ق-11.12's rule for another browser on the winner's address), the first first; `id` is the win's, for "seen". Empty: none here. */
  cards: { id: number; code: string; wonAt: string }[];
}

export interface SubMatch {
  /** The match's first round (the score's when there is one): what the phone sends a prediction to. */
  id: number;
  /** The match on today's card; null when the match is no longer in the database. */
  matchId: number | null;
  competition: string;
  home: string;
  away: string;
  kickoff: string;
  /** Seconds from this answer to the kickoff, 0 once it passed (counted on the phone, not its clock). */
  locksInS: number;
  /** open before the kickoff; waiting for the owner's result; settled; cancelled when every prize was. */
  state: RoundState;
  /** The owner's text for this match (ق-11.93). */
  note: string | null;
  mine: PickView | null;
  result: { home: number; away: number } | null;
  /** The score's prize first. */
  tiers: SubTier[];
  /** The exact score's winners, by the names shown, while the owner names them (ق-11.110); empty otherwise. */
  winnerNames: string[];
}

export type PredictLook = { status: 'hidden' } | { status: 'active'; note: string | null; matches: SubMatch[] };

const matchKey = (r: Pick<RoundRow, 'provider' | 'provider_match_id'>): string => `${r.provider}\u0000${r.provider_match_id}`;

/** A winner's cards in the winners' log: the prediction's first, then those that name it (ق-11.103). */
const winsOf = (db: Db, winId: number) =>
  db
    .prepare('SELECT w.id, w.method, w.won_at, w.device_id, c.code FROM card_wins w JOIN cards c ON c.id = w.card_id WHERE w.id = ? OR w.lead_id = ? ORDER BY w.id')
    .all(winId, winId) as { id: number; method: 'prediction'; won_at: number; device_id: string | null; code: string }[];

function subTier(db: Db, r: RoundRow, p: PredictionRow | undefined, wonOther: boolean, who: Person, nowS: number): SubTier {
  const cards: SubTier['cards'] = [];
  if (p?.win_id)
    for (const w of winsOf(db, p.win_id)) {
      const shown = shownAgain(db, who, w);
      if (shown.code !== null) cards.push({ id: w.id, code: shown.code, wonAt: iso(w.won_at) });
    }
  const settled = r.status === 'settled';
  return {
    roundId: r.id,
    kind: r.kind,
    winners: r.winners,
    perWinner: r.per_winner,
    state: stateOf(r, nowS),
    verdict: settled && p ? (p.win_id ? 'won' : wonOther ? 'won_other' : right(r, p) ? 'right' : 'wrong') : null,
    cards,
  };
}

/** A match as this person sees it, from its rounds (the score's first; the cancelled ones only when nothing else is left). */
/** The name the public sees: the owner's correction, or the person's own; none when hidden (ق-11.109). */
const publicName = (p: Pick<PredictionRow, 'predictor_name' | 'shown_name' | 'name_hidden'>): string | null => (p.name_hidden ? null : (p.shown_name ?? p.predictor_name));

/** The exact score's winners by their public names, while they are named (ق-11.110), in the order they won. */
function winnerNames(db: Db, rounds: RoundRow[], nowS: number): string[] {
  // only the score's round has a time (018's CHECK): the settled one with it
  const r = rounds.find((x) => x.status === 'settled' && x.winners_visible_until !== null);
  if (!r || r.winners_visible_until === null || nowS >= r.winners_visible_until) return [];
  return (db.prepare('SELECT predictor_name, shown_name, name_hidden FROM predictions WHERE round_id = ? AND win_id IS NOT NULL ORDER BY win_id').all(r.id) as Pick<PredictionRow, 'predictor_name' | 'shown_name' | 'name_hidden'>[])
    .map(publicName)
    .filter((n): n is string => n !== null);
}

function subMatch(db: Db, rounds: RoundRow[], who: Person, nowS: number): SubMatch {
  const first = rounds[0] as RoundRow;
  const m = matchOf(db, first);
  const picks = rounds.map((r) => mine(db, r.id, who));
  const scoreAt = rounds.findIndex((r) => r.kind === 'score');
  const scorePick = scoreAt >= 0 ? picks[scoreAt] : undefined;
  const wonScore = Boolean(scorePick?.win_id);
  // one path a person (ق-11.106): the row of one prize; the score's first, were there two (a guard)
  const at = picks.findIndex((p) => p !== undefined);
  const pick = picks[at];
  const settledOne = rounds.find((r) => r.status === 'settled');
  const states = rounds.map((r) => stateOf(r, nowS));
  return {
    id: first.id,
    matchId: m?.id ?? null,
    competition: first.competition,
    home: first.home,
    away: first.away,
    kickoff: iso(first.kickoff_at),
    locksInS: Math.max(0, first.kickoff_at - nowS),
    state: states.includes('open') ? 'open' : states.includes('waiting') ? 'waiting' : states.includes('settled') ? 'settled' : 'cancelled',
    note: rounds.find((r) => r.note !== null)?.note ?? null,
    mine: pick ? { kind: (rounds[at] as RoundRow).kind, home: pick.home, away: pick.away, outcome: pick.outcome, at: iso(pick.predicted_at), name: pick.predictor_name } : null,
    result: settledOne ? { home: settledOne.home_score as number, away: settledOne.away_score as number } : null,
    tiers: rounds.map((r, i) => subTier(db, r, picks[i], r.kind === 'outcome' && wonScore, who, nowS)),
    winnerNames: winnerNames(db, rounds, nowS),
  };
}

/** The rounds of the last two days and the coming ones, by match: the score's first; a match's cancelled rounds only when none is left that is not. */
function groups(rows: RoundRow[]): RoundRow[][] {
  const by = new Map<string, RoundRow[]>();
  for (const r of rows) {
    const k = matchKey(r);
    by.set(k, [...(by.get(k) ?? []), r]);
  }
  return [...by.values()].map((rs) => {
    const live = rs.filter((r) => r.status !== 'cancelled');
    const shown = live.length ? live : rs.filter((r) => r.closed_at === Math.max(...rs.map((x) => x.closed_at ?? 0)));
    return shown.sort((a, b) => (a.kind === b.kind ? a.id - b.id : a.kind === 'score' ? -1 : 1));
  });
}

/** GET /api/cards/predict: the matches of the last two days and the coming ones, as this person sees them. */
export function predictLook(db: Db, nowS: number, who: Person): PredictLook {
  if (predictProblem(db)) return { status: 'hidden' };
  refreshRounds(db, nowS);
  // the last two days, and a match whose winners are still named (ق-11.110) however long ago it was
  const rows = db
    .prepare(
      `SELECT * FROM prediction_rounds WHERE status = 'open' OR kickoff_at >= ?
        OR (provider, provider_match_id) IN (SELECT provider, provider_match_id FROM prediction_rounds WHERE winners_visible_until > ?) ORDER BY kickoff_at, id`,
    )
    .all(nowS - SHOWN_AFTER_S, nowS) as unknown as RoundRow[];
  const matches = groups(rows)
    .map((rs) => subMatch(db, rs, who, nowS))
    // a match cancelled before this person predicted is not theirs to see (as before T131)
    .filter((m) => m.state !== 'cancelled' || m.mine !== null);
  return { status: 'active', note: readPredictNote(db), matches };
}

const pickBody = z
  .object({
    roundId: z.number().int().positive(),
    home: z.number().int().min(0).max(PICK_MAX).optional(),
    away: z.number().int().min(0).max(PICK_MAX).optional(),
    outcome: z.enum(['home', 'draw', 'away']).optional(),
    /** The predictor's name (ق-11.108): asked on the exact score's path alone. */
    name: nameSchema.optional(),
  })
  .strict();

export type PredictRefusal = 'closed' | 'locked' | 'gone';
export type PredictAnswer = { ok: true; created: boolean; match: SubMatch } | { ok: false; reason: PredictRefusal; match: SubMatch | null };

/**
 * Writes the person's pick in one round: a new row, or the old one changed (its time the change's
 * when the pick changed; the name always). `from`: their row in the match's other prize, left for
 * this one: the owner's correction and hiding of the name go with it (ق-11.109).
 */
function put(db: Db, r: RoundRow, who: Person, pick: { home: number | null; away: number | null; outcome: Outcome; name: string | null }, nowS: number, from?: PredictionRow): boolean {
  const p = mine(db, r.id, who);
  if (!p) {
    db.prepare(
      'INSERT INTO predictions (round_id, ip, device_id, device, home, away, outcome, predicted_at, predictor_name, shown_name, name_hidden) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ).run(r.id, who.ip, who.deviceId, who.device, pick.home, pick.away, pick.outcome, nowS, pick.name, from?.shown_name ?? null, from?.name_hidden ?? 0);
    return true;
  }
  const changed = p.home !== pick.home || p.away !== pick.away || p.outcome !== pick.outcome;
  // the same person; a browser that kept no id before gets this one
  db.prepare('UPDATE predictions SET home = ?, away = ?, outcome = ?, predicted_at = ?, predictor_name = ?, device_id = COALESCE(device_id, ?), device = ? WHERE id = ?').run(
    pick.home,
    pick.away,
    pick.outcome,
    changed ? nowS : p.predicted_at,
    pick.name,
    p.device_id === null && who.deviceId !== null && !db.prepare('SELECT 1 FROM predictions WHERE round_id = ? AND device_id = ?').get(r.id, who.deviceId) ? who.deviceId : null,
    who.device,
    p.id,
  );
  return false;
}

/**
 * POST /api/cards/predict: { roundId (any round of the match), home, away and name, or outcome (name?) }.
 * One prediction a person a match, on one path (ق-11.106): the score's goals alone go to the score's
 * round, who wins alone to the winner's round, never both; the other path's row, if any, goes (a
 * switch before the kickoff). Until the kickoff by the server's clock.
 */
export function predict(db: Db, who: Person, raw: unknown, nowS: number): PredictAnswer {
  const b = parse(pickBody, raw);
  if (predictProblem(db)) return { ok: false, reason: 'closed', match: null };
  refreshRounds(db, nowS);
  return db.tx((): PredictAnswer => {
    const asked = roundRow(db, b.roundId);
    const tiers = asked ? tiersOf(db, asked) : [];
    if (!asked || !tiers.length) return { ok: false, reason: 'gone', match: asked ? subMatch(db, [asked], who, nowS) : null };
    const score = tiers.find((r) => r.kind === 'score');
    const winner = tiers.find((r) => r.kind === 'outcome');
    const scored = b.home !== undefined || b.away !== undefined;
    if (scored && (b.home === undefined || b.away === undefined)) throw new AppError('VALIDATION', { details: { body: 'the score: home and away' } });
    // one path: the goals alone, or who wins alone (ق-11.106)
    if (scored && b.outcome !== undefined) throw new AppError('VALIDATION', { details: { body: 'one path: the score (home, away) or who wins (outcome), not both' } });
    if (scored && !score) throw new AppError('VALIDATION', { details: { body: 'this match asks who wins: outcome' } });
    // the name: on the exact score's path, whose winners are named on the home page; who wins needs none (ق-11.108)
    if (scored && b.name === undefined) throw new AppError('VALIDATION', { details: { name: `${NAME_MIN} to ${NAME_MAX} letters` } });
    if (!scored && (b.outcome === undefined || !winner)) throw new AppError('VALIDATION', { details: { body: winner ? 'who wins: outcome' : 'this match asks for the score: home and away' } });
    // the prizes of a match share its kickoff (refreshRounds): one state for all
    if (stateOf(tiers[0] as RoundRow, nowS) !== 'open') return { ok: false, reason: 'locked', match: subMatch(db, tiers, who, nowS) };

    const [to, other] = scored ? [score as RoundRow, winner] : [winner as RoundRow, score];
    const left = other ? mine(db, other.id, who) : undefined;
    if (left) db.prepare('DELETE FROM predictions WHERE id = ?').run(left.id);
    const pick = scored ? { home: b.home as number, away: b.away as number, outcome: outcomeOf(b.home as number, b.away as number) } : { home: null, away: null, outcome: b.outcome as Outcome };
    const created = put(db, to, who, { ...pick, name: b.name ?? null }, nowS, left) && !left;
    return { ok: true, created, match: subMatch(db, tiers, who, nowS) };
  });
}

// ------------------------------------------------------------------ the owner
export interface UpcomingMatch {
  matchId: number;
  competition: string;
  home: string;
  away: string;
  kickoff: string;
  hidden: boolean;
  /** Its rounds that are not cancelled, by kind (ق-11.89): a prize opened, and the other still to open. */
  rounds: { score: number | null; outcome: number | null };
}

/** A prediction's name as the owner sees it (ق-11.108, ق-11.109). */
export interface NameView {
  /** The prediction's id, for correcting or hiding its name. */
  predictionId: number;
  /** What the person wrote; null for a prediction made before names. */
  name: string | null;
  /** The owner's correction, shown instead. */
  shownName: string | null;
  /** Hidden from the home page by the owner. */
  hidden: boolean;
}

export interface RoundWinner extends NameView {
  /** The winner's cards, the first first (ق-11.100). */
  codes: string[];
  ip: string;
  device: string;
  pick: { home: number | null; away: number | null; outcome: Outcome };
  predictedAt: string;
}

export interface RoundAdmin {
  id: number;
  matchId: number | null;
  competition: string;
  home: string;
  away: string;
  kickoff: string;
  kind: PredictKind;
  /** The lottery or the earliest first (ق-11.85); changed until the first prediction (ق-11.87). */
  draw: DrawMode;
  /** The owner's text for the match, the same on its rounds (ق-11.93). */
  note: string | null;
  /** The match's round of the other kind, not cancelled (ق-11.89). */
  pairId: number | null;
  /** The pool the cards are held from; null: cards pasted for this match. */
  pool: { id: number; name: string } | null;
  winners: number;
  /** The cards each winner takes (ق-11.100). */
  perWinner: number;
  state: RoundState;
  predictions: number;
  cards: {
    /** Waiting for winners: held from the pool, or this match's own cards not given. */
    held: number;
    given: number;
    /** This match's own cards left after the cards were given or the round cancelled (ق-11.19). */
    leftover: number;
  };
  /** The match's score as the source (or the owner on the matches page) has it, once finished. */
  sourceResult: { home: number; away: number } | null;
  result: { home: number; away: number } | null;
  closedAt: string | null;
  closedBy: string | null;
  cancelReason: CancelReason | null;
  winnersList: RoundWinner[];
  /** The exact score's settled prize: its winners are named on the home page until then (ق-11.110); null otherwise. */
  winnersUntil: string | null;
  createdAt: string;
  createdBy: string | null;
}

function roundAdmin(db: Db, r: RoundRow, nowS: number): RoundAdmin {
  const m = matchOf(db, r);
  const n = (sql: string, ...args: (string | number)[]) => (db.prepare(sql).get(...args) as { n: number }).n;
  const pool = r.pool_id === null ? null : (db.prepare('SELECT id, name FROM card_pools WHERE id = ?').get(r.pool_id) as { id: number; name: string } | undefined) ?? null;
  const own = n("SELECT COUNT(*) AS n FROM cards WHERE round_id = ? AND pool_id IS NULL AND status = 'available'", r.id);
  const scored = m && m.home_score !== null && m.away_score !== null && displayStatus({ status: m.status, manual: m.manual === 1, kickoffAt: m.kickoff_at }, nowS) === 'finished' ? m : null;
  const pair = r.status === 'cancelled' ? undefined : tiersOf(db, r).find((x) => x.kind !== r.kind);
  return {
    id: r.id,
    matchId: m?.id ?? null,
    competition: r.competition,
    home: r.home,
    away: r.away,
    kickoff: iso(r.kickoff_at),
    kind: r.kind,
    draw: r.draw,
    note: r.note,
    pairId: pair?.id ?? null,
    pool,
    winners: r.winners,
    perWinner: r.per_winner,
    state: stateOf(r, nowS),
    predictions: n('SELECT COUNT(*) AS n FROM predictions WHERE round_id = ?', r.id),
    cards: {
      held: n("SELECT COUNT(*) AS n FROM cards WHERE round_id = ? AND status = 'reserved'", r.id) + (r.status === 'open' ? own : 0),
      given: n("SELECT COUNT(*) AS n FROM card_wins WHERE round_id = ? AND method = 'prediction'", r.id),
      leftover: r.status === 'open' ? 0 : own,
    },
    sourceResult: scored ? { home: scored.home_score as number, away: scored.away_score as number } : null,
    result: r.status === 'settled' ? { home: r.home_score as number, away: r.away_score as number } : null,
    closedAt: r.closed_at === null ? null : iso(r.closed_at),
    closedBy: r.closed_by,
    cancelReason: r.cancel_reason,
    winnersList:
      r.status === 'settled'
        ? (
            db
              .prepare(
                `SELECT p.id, p.win_id, w.ip, w.device, p.home, p.away, p.outcome, p.predicted_at, p.predictor_name, p.shown_name, p.name_hidden FROM predictions p JOIN card_wins w ON w.id = p.win_id
                  WHERE p.round_id = ? ORDER BY p.predicted_at, p.id`,
              )
              .all(r.id) as unknown as (PredictionRow & { win_id: number })[]
          ).map((x) => ({
            ...nameView(x),
            codes: winsOf(db, x.win_id).map((w) => w.code),
            ip: x.ip,
            device: x.device,
            pick: { home: x.home, away: x.away, outcome: x.outcome },
            predictedAt: iso(x.predicted_at),
          }))
        : [],
    winnersUntil: r.winners_visible_until === null ? null : iso(r.winners_visible_until),
    createdAt: iso(r.created_at),
    createdBy: r.created_by,
  };
}

const nameView = (p: Pick<PredictionRow, 'id' | 'predictor_name' | 'shown_name' | 'name_hidden'>): NameView => ({
  predictionId: p.id,
  name: p.predictor_name,
  shownName: p.shown_name,
  hidden: p.name_hidden === 1,
});

/** GET /api/admin/cards/rounds: the open rounds and the last closed ones, and the matches that can be opened. */
export function roundsAdmin(db: Db, nowS: number): { rounds: RoundAdmin[]; upcoming: UpcomingMatch[] } {
  refreshRounds(db, nowS);
  const rows = [
    ...(db.prepare("SELECT * FROM prediction_rounds WHERE status = 'open' ORDER BY kickoff_at, id").all() as unknown as RoundRow[]),
    ...(db.prepare("SELECT * FROM prediction_rounds WHERE status <> 'open' ORDER BY closed_at DESC, id DESC LIMIT ?").all(CLOSED_SHOWN) as unknown as RoundRow[]),
  ];
  const names = loadNames(db);
  const open = db.prepare("SELECT id, kind FROM prediction_rounds WHERE provider = ? AND provider_match_id = ? AND status <> 'cancelled'");
  const upcoming = (db.prepare(`${MATCH} WHERE m.status = 'scheduled' AND m.kickoff_at > ? AND m.kickoff_at <= ? ORDER BY m.kickoff_at, m.id LIMIT 300`).all(nowS, nowS + UPCOMING_S) as unknown as MatchRow[]).map(
    (m): UpcomingMatch => ({
      matchId: m.id,
      ...shownNames(names, m),
      kickoff: iso(m.kickoff_at),
      hidden: m.hidden === 1,
      rounds: Object.fromEntries([
        ['score', null],
        ['outcome', null],
        ...(open.all(m.provider, m.provider_match_id) as { id: number; kind: PredictKind }[]).map((x) => [x.kind, x.id]),
      ]) as UpcomingMatch['rounds'],
    }),
  );
  return { rounds: rows.map((r) => roundAdmin(db, r, nowS)), upcoming };
}

/** The overview's line and the "طرق التوزيع" card. */
export interface PredictAdmin {
  enabled: boolean;
  /** The general text (cards.predict.note), null when empty. */
  note: string | null;
  problem: 'system_off' | 'off' | null;
  open: number;
  waiting: number;
  /** T134: the hours the exact score's winners are named on the home page, from the result (ق-11.110). */
  winnersHours: number;
}

export function predictAdmin(db: Db, nowS: number): PredictAdmin {
  refreshRounds(db, nowS);
  const n = (sql: string) => (db.prepare(sql).get(nowS) as { n: number }).n;
  return {
    enabled: readPredictEnabled(db),
    note: readPredictNote(db),
    problem: predictProblem(db),
    // matches, not rounds: a match with both prizes is one (ق-11.89)
    open: n("SELECT COUNT(DISTINCT provider || ' ' || provider_match_id) AS n FROM prediction_rounds WHERE status = 'open' AND kickoff_at > ?"),
    waiting: n("SELECT COUNT(DISTINCT provider || ' ' || provider_match_id) AS n FROM prediction_rounds WHERE status = 'open' AND kickoff_at <= ?"),
    winnersHours: readWinnersHours(db),
  };
}

const getRound = (db: Db, id: number): RoundRow => {
  const r = roundRow(db, id);
  if (!r) throw new AppError('NOT_FOUND', { message: 'هذه الجولة غير موجودة.' });
  return r;
};
const beforeKickoff = (r: RoundRow, nowS: number) => {
  if (r.status !== 'open') throw new AppError('CONFLICT', { message: r.status === 'settled' ? 'وُزّعت كروت هذه المباراة.' : 'أُلغي التوقع لهذه المباراة.' });
  if (nowS >= r.kickoff_at) throw new AppError('CONFLICT', { message: 'بدأت المباراة: لا يتغيّر إعداد التوقع بعد الصافرة.' });
};

/** What pasted cards hold: counted as an upload is (ق-11.19). */
export interface PastedLook {
  lines: number;
  fresh: number;
  duplicates: { inFile: number; existing: number; samples: string[] };
  invalid: { count: number; samples: { line: number; text: string }[] };
}

export function looked(db: Db, text: string): { look: PastedLook; fresh: string[] } {
  const p = parseCodes(text);
  if (p.lines === 0) throw new AppError('VALIDATION', { details: { cards: 'no card: one card on each line' } });
  if (p.codes.length > UPLOAD_MAX_CARDS) throw new AppError('VALIDATION', { details: { cards: `${UPLOAD_MAX_CARDS} cards at most` } });
  const there = db.prepare('SELECT 1 FROM cards WHERE code = ?');
  const fresh: string[] = [];
  const samples: string[] = [];
  let existing = 0;
  for (const code of p.codes) {
    if (!there.get(code)) fresh.push(code);
    else if (existing++ < SAMPLES_MAX) samples.push(code);
  }
  return { look: { lines: p.lines, fresh: fresh.length, duplicates: { inFile: p.repeated, existing, samples }, invalid: { count: p.invalid, samples: p.invalidSamples } }, fresh };
}

function addOwn(db: Db, r: Pick<RoundRow, 'id' | 'home' | 'away'>, fresh: string[], look: PastedLook, nowS: number, admin: string | null): void {
  const batch = db
    .prepare('INSERT INTO card_batches (round_id, label, lines, added, duplicates, invalid, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
    .get(r.id, `كروت خاصة: ${r.home} × ${r.away}`.slice(0, 120), look.lines, fresh.length, look.duplicates.inFile + look.duplicates.existing, look.invalid.count, nowS, admin) as { id: number };
  const add = db.prepare('INSERT INTO cards (code, round_id, batch_id) VALUES (?, ?, ?)');
  for (const code of fresh) add.run(code, r.id, batch.id);
}

/**
 * Pasted cards make whole winners (ق-11.102): their count divided by the cards each winner takes.
 * `pasted`: new cards being pasted (the owner may paste another count); otherwise the match's own
 * cards, when the cards each winner takes change.
 */
export function wholeWinners(cards: number, per: number, pasted = true): number {
  if (cards % per === 0) return cards / per;
  const below = cards - (cards % per);
  const fits = below > 0 ? `${below} أو ${below + per}` : `${per}`;
  throw new AppError('VALIDATION', {
    message: pasted
      ? `عدد الكروت الجديدة ${cards} لا ينقسم على ${per} (الكروت لكل فائز): يلزم ${fits}.`
      : `كروت هذه المباراة ${cards}، ولا تنقسم على ${per} (الكروت لكل فائز): اختر عدداً يقسمها، أو ألصق كروتاً تكمّلها.`,
    details: { [pasted ? 'cards' : 'perWinner']: `${cards} cards are not a whole number of winners of ${per}` },
  });
}

const reserve = (db: Db, roundId: number, poolId: number, count: number): number =>
  Number(
    db
      .prepare(`UPDATE cards SET status = 'reserved', round_id = ? WHERE id IN (SELECT id FROM cards WHERE pool_id = ? AND status = 'available' ORDER BY id LIMIT ?)`)
      .run(roundId, poolId, count).changes,
  );

export function usablePool(db: Db, poolId: number, need: number): { name: string } {
  const p = db.prepare("SELECT name, archived, (SELECT COUNT(*) FROM cards c WHERE c.pool_id = p.id AND c.status = 'available') AS available FROM card_pools p WHERE id = ?").get(poolId) as
    | { name: string; archived: number; available: number }
    | undefined;
  if (!p) throw new AppError('VALIDATION', { message: 'هذه الفئة غير موجودة.', details: { poolId: 'no such pool' } });
  if (p.archived === 1) throw new AppError('VALIDATION', { message: 'هذه الفئة مؤرشفة: أعدها أولاً أو اختر غيرها.', details: { poolId: 'archived' } });
  if (p.available < need) throw new AppError('CONFLICT', { message: `في «${p.name}» ${p.available} كرت متاح فقط، والمطلوب ${need}.`, details: { winners: `${p.available} available` } });
  return p;
}

const createBody = z
  .object({
    matchId: z.number().int().positive(),
    kind: z.enum(['score', 'outcome']),
    /** The lottery unless the owner says otherwise (ق-11.85). */
    draw: z.enum(['lottery', 'first']).default('lottery'),
    poolId: z.number().int().positive().optional(),
    winners: z.number().int().min(1).max(WINNERS_MAX).optional(),
    /** The cards each winner takes, together (ق-11.100). */
    perWinner: z.number().int().min(1).max(PER_WINNER_MAX).default(1),
    cards: z.string().max(1_000_000).optional(),
    commit: z.boolean(),
  })
  .strict();

export interface CreateAnswer {
  committed: boolean;
  /** What a save would hold: the pool's free cards, or what the pasted cards are. */
  look: { available: number } | PastedLook;
  round: RoundAdmin | null;
}

/**
 * POST /api/admin/cards/rounds: opens a match for predictions (ق-11.17), one kind; the other kind
 * may be opened too (ق-11.89). Its cards are held from a pool at once (ق-11.20), or pasted for it
 * alone (ق-11.19): winners × perWinner of them, held from the pool; pasted, perWinner new cards a
 * winner (ق-11.101, ق-11.102). Drawn by lottery unless the owner says
 * otherwise (ق-11.85). A round opened next to the other prize takes the match's text; the
 * predictions already made stay on their path (ق-11.106: no longer copied into who wins).
 * `commit: false` only looks. A match not started and not postponed; one round for a match.
 */
export function createRound(db: Db, raw: unknown, nowS: number, admin: string | null): CreateAnswer {
  const b = parse(createBody, raw);
  const fromPool = b.poolId !== undefined;
  if (fromPool === (b.cards !== undefined)) throw new AppError('VALIDATION', { details: { body: 'the cards come from a pool (poolId, winners) or are pasted (cards)' } });
  if (fromPool && b.winners === undefined) throw new AppError('VALIDATION', { details: { winners: 'how many winners' } });
  if (!fromPool && b.winners !== undefined) throw new AppError('VALIDATION', { details: { winners: 'pasted cards: one winner for each perWinner new cards' } });
  refreshRounds(db, nowS);
  return db.tx((): CreateAnswer => {
    const m = db.prepare(`${MATCH} WHERE m.id = ?`).get(b.matchId) as MatchRow | undefined;
    if (!m) throw new AppError('NOT_FOUND', { message: 'هذه المباراة غير موجودة.' });
    if (m.status !== 'scheduled' || nowS >= m.kickoff_at) throw new AppError('CONFLICT', { message: 'بدأت هذه المباراة أو أُجّلت: التوقع لمباراة لم تبدأ.' });
    if (db.prepare("SELECT 1 FROM prediction_rounds WHERE provider = ? AND provider_match_id = ? AND kind = ? AND status <> 'cancelled'").get(m.provider, m.provider_match_id, b.kind))
      throw new AppError('CONFLICT', { message: b.kind === 'score' ? 'فُتح توقّع النتيجة لهذه المباراة من قبل.' : 'فُتح توقّع الفائز لهذه المباراة من قبل.' });

    let look: CreateAnswer['look'];
    let fresh: string[] = [];
    if (fromPool) {
      const available = (db.prepare("SELECT COUNT(*) AS n FROM cards WHERE pool_id = ? AND status = 'available'").get(b.poolId as number) as { n: number }).n;
      look = { available };
      if (!b.commit) return { committed: false, look, round: null };
      usablePool(db, b.poolId as number, (b.winners as number) * b.perWinner);
    } else {
      const l = looked(db, b.cards as string);
      look = l.look;
      fresh = l.fresh;
      if (!b.commit) return { committed: false, look, round: null };
      if (!fresh.length) throw new AppError('VALIDATION', { message: 'لا كرت جديداً فيما ألصقته: كل ما فيه رُفع من قبل أو غير صالح.', details: { cards: 'no new card' } });
    }
    const n = shownNames(loadNames(db), m);
    const winners = fromPool ? (b.winners as number) : wholeWinners(fresh.length, b.perWinner);
    const pair = tiersOf(db, m)[0];
    const r = db
      .prepare(
        `INSERT INTO prediction_rounds (provider, provider_match_id, competition, home, away, kickoff_at, kind, pool_id, winners, created_at, created_by, draw, note, per_winner)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(m.provider, m.provider_match_id, n.competition, n.home, n.away, m.kickoff_at, b.kind, fromPool ? (b.poolId as number) : null, winners, nowS, admin, b.draw, pair?.note ?? null, b.perWinner) as unknown as RoundRow;
    if (fromPool) reserve(db, r.id, b.poolId as number, winners * b.perWinner);
    else addOwn(db, r, fresh, look as PastedLook, nowS, admin);
    return { committed: true, look, round: roundAdmin(db, r, nowS) };
  });
}

const changeBody = z
  .object({
    kind: z.enum(['score', 'outcome']).optional(),
    winners: z.number().int().min(1).max(WINNERS_MAX).optional(),
    perWinner: z.number().int().min(1).max(PER_WINNER_MAX).optional(),
    draw: z.enum(['lottery', 'first']).optional(),
    /** The match's text; null or empty: none (ق-11.93). */
    note: z.string().max(NOTE_MAX * 4).nullable().optional(),
    /** The exact score's settled prize: its winners named this many hours from the result (ق-11.110). */
    winnersHours: z.number().int().min(0).max(WINNERS_HOURS_MAX).optional(),
    /** The exact score's settled prize: its winners no longer named, from now. */
    hideWinners: z.literal(true).optional(),
  })
  .strict()
  .refine(
    (b) => b.kind !== undefined || b.winners !== undefined || b.perWinner !== undefined || b.draw !== undefined || b.note !== undefined || b.winnersHours !== undefined || b.hideWinners !== undefined,
    { message: 'nothing to change' },
  )
  .refine((b) => b.winnersHours === undefined || b.hideWinners === undefined, { message: 'winnersHours or hideWinners, not both' });

/** The match's text as the registry keeps texts: trimmed, one form of each letter; null when empty. */
function noteText(raw: string | null): string | null {
  const r = REGISTRY.get('cards.predict.note')?.check(raw ?? '');
  if (!r?.ok || typeof r.value !== 'string') throw new AppError('VALIDATION', { message: `نص المباراة ${NOTE_MAX} حرف على الأكثر.`, details: { note: `${NOTE_MAX} characters at most` } });
  return r.value || null;
}

/**
 * PUT /api/admin/cards/rounds/{id}. The match's text, at any time (ق-11.93), on all its rounds.
 * The rest before the kickoff: the kind and the draw while nobody predicted (ق-11.87); the
 * winners of a pool's round; the cards each winner takes (ق-11.101: the pool holds the difference,
 * or takes it back; a match's own cards make whole winners again, ق-11.102). After the result, the
 * exact score's winners named on the home page: for so many hours from the result, or no longer
 * from now (ق-11.110).
 */
export function changeRound(db: Db, id: number, raw: unknown, nowS: number): RoundAdmin {
  const b = parse(changeBody, raw);
  refreshRounds(db, nowS);
  return db.tx(() => {
    const r = getRound(db, id);
    if (b.note !== undefined) db.prepare('UPDATE prediction_rounds SET note = ? WHERE provider = ? AND provider_match_id = ?').run(noteText(b.note), r.provider, r.provider_match_id);
    if (b.winnersHours !== undefined || b.hideWinners !== undefined) {
      if (r.kind !== 'score' || r.status !== 'settled') throw new AppError('CONFLICT', { message: 'أسماء الفائزين لجائزة النتيجة بالضبط بعد اعتماد نتيجتها.' });
      const until = b.hideWinners ? Math.min(nowS, r.winners_visible_until ?? nowS) : (r.closed_at as number) + (b.winnersHours as number) * 3600;
      db.prepare('UPDATE prediction_rounds SET winners_visible_until = ? WHERE id = ?').run(until, id);
      return roundAdmin(db, getRound(db, id), nowS);
    }
    if (b.kind === undefined && b.winners === undefined && b.perWinner === undefined && b.draw === undefined) return roundAdmin(db, getRound(db, id), nowS);
    beforeKickoff(r, nowS);
    const predicted = () => db.prepare('SELECT 1 FROM predictions WHERE round_id = ? LIMIT 1').get(id) !== undefined;
    if (b.kind !== undefined && b.kind !== r.kind) {
      if (predicted()) throw new AppError('CONFLICT', { message: 'توقّع مشتركون بالنوع الحالي: لا يتغيّر النوع بعد أول توقع.' });
      if (tiersOf(db, r).some((x) => x.kind === b.kind)) throw new AppError('CONFLICT', { message: 'للمباراة توقّع مفتوح من هذا النوع: لا يكون للمباراة نوعان متماثلان.' });
      db.prepare('UPDATE prediction_rounds SET kind = ? WHERE id = ?').run(b.kind, id);
    }
    if (b.draw !== undefined && b.draw !== r.draw) {
      if (predicted()) throw new AppError('CONFLICT', { message: 'توقّع مشتركون: لا تتغيّر طريقة التوزيع بعد أول توقع.' });
      db.prepare('UPDATE prediction_rounds SET draw = ? WHERE id = ?').run(b.draw, id);
    }
    const per = b.perWinner ?? r.per_winner;
    if (r.pool_id === null) {
      // the match's own cards stay as they are: the winners follow the cards each takes
      const own = (db.prepare("SELECT COUNT(*) AS n FROM cards WHERE round_id = ? AND pool_id IS NULL AND status = 'available'").get(id) as { n: number }).n;
      const winners = per === r.per_winner ? r.winners : wholeWinners(own, per, false);
      if (b.winners !== undefined && b.winners !== winners) throw new AppError('VALIDATION', { details: { winners: 'pasted cards: add cards to add winners' } });
      if (per !== r.per_winner) db.prepare('UPDATE prediction_rounds SET winners = ?, per_winner = ? WHERE id = ?').run(winners, per, id);
    } else {
      const winners = b.winners ?? r.winners;
      if (winners !== r.winners || per !== r.per_winner) {
        // what the pool holds for it now, and what it is to hold: winners × the cards each takes (ق-11.101)
        const held = (db.prepare("SELECT COUNT(*) AS n FROM cards WHERE round_id = ? AND status = 'reserved'").get(id) as { n: number }).n;
        const need = winners * per;
        if (need > held) {
          usablePool(db, r.pool_id, need - held);
          reserve(db, id, r.pool_id, need - held);
        } else release(db, id, held - need);
        db.prepare('UPDATE prediction_rounds SET winners = ?, per_winner = ? WHERE id = ?').run(winners, per, id);
      }
    }
    return roundAdmin(db, getRound(db, id), nowS);
  });
}

const pasteBody = z.object({ cards: z.string().max(1_000_000), commit: z.boolean() }).strict();

/** POST /api/admin/cards/rounds/{id}/cards: more cards of its own for a match, before the kickoff; one more winner for each perWinner of them (ق-11.102). */
export function addRoundCards(db: Db, id: number, raw: unknown, nowS: number, admin: string | null): { committed: boolean; look: PastedLook; round: RoundAdmin } {
  const b = parse(pasteBody, raw);
  refreshRounds(db, nowS);
  return db.tx(() => {
    const r = getRound(db, id);
    beforeKickoff(r, nowS);
    if (r.pool_id !== null) throw new AppError('CONFLICT', { message: 'كروت هذه المباراة من فئة: غيّر عدد الفائزين بدل اللصق.' });
    const { look, fresh } = looked(db, b.cards);
    if (!b.commit) return { committed: false, look, round: roundAdmin(db, r, nowS) };
    if (!fresh.length) throw new AppError('VALIDATION', { message: 'لا كرت جديداً فيما ألصقته: كل ما فيه رُفع من قبل أو غير صالح.', details: { cards: 'no new card' } });
    const more = wholeWinners(fresh.length, r.per_winner);
    addOwn(db, r, fresh, look, nowS, admin);
    db.prepare('UPDATE prediction_rounds SET winners = winners + ? WHERE id = ?').run(more, id);
    return { committed: true, look, round: roundAdmin(db, getRound(db, id), nowS) };
  });
}

const resultBody = z.object({ home: z.number().int().min(0).max(RESULT_MAX), away: z.number().int().min(0).max(RESULT_MAX) }).strict();

/** The predictions the result makes right, made before the kickoff (ق-11.51), the earliest first (the order of "first"; a lottery shuffles it). */
const rightOnes = (db: Db, r: RoundRow, home: number, away: number): PredictionRow[] =>
  db
    .prepare(`SELECT * FROM predictions WHERE round_id = ? AND predicted_at < ? AND ${r.kind === 'score' ? 'home = ? AND away = ?' : 'outcome = ?'} ORDER BY predicted_at, id`)
    .all(r.id, r.kickoff_at, ...(r.kind === 'score' ? [home, away] : [outcomeOf(home, away)])) as unknown as PredictionRow[];

/** The order of a lottery (ق-11.86): every right prediction once, at random (Fisher and Yates). */
export function shuffled<T>(list: readonly T[], lottery: Lottery = randomInt): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = lottery(i + 1);
    [out[i], out[j]] = [out[j] as T, out[i] as T];
  }
  return out;
}

export interface TierPreview {
  roundId: number;
  kind: PredictKind;
  draw: DrawMode;
  /** Right and made before the kickoff. */
  right: number;
  /** Of them, those the score's card takes out of who wins (ق-11.91); 0 for the score's prize. */
  excluded: number;
  /** Winners: the right ones left, up to the round's winners. */
  winners: number;
  /** The cards each winner takes, and the cards that go: winners × perWinner (ق-11.104). */
  perWinner: number;
  cards: number;
  /** Right but made after the kickoff: they never win (ق-11.51). */
  late: number;
}

/**
 * POST /api/admin/cards/rounds/{id}/preview: before the button, for every open prize of the match
 * (the score's first), how many are right and how many cards go with this result. Who wins is
 * known only with the button when a prize is drawn by lottery.
 */
export function previewResult(db: Db, id: number, raw: unknown, nowS: number): { tiers: TierPreview[] } {
  const b = parse(resultBody, raw);
  refreshRounds(db, nowS);
  const r0 = getRound(db, id);
  const mode = readCardSettings(db).repeatBy;
  const tiers = r0.status === 'open' ? tiersOf(db, r0).filter((r) => r.status === 'open') : [r0];
  let scoreRight: PredictionRow[] = [];
  let scoreWins = 0;
  const out: TierPreview[] = [];
  for (const r of tiers) {
    const list = rightOnes(db, r, b.home, b.away);
    const late = (
      db
        .prepare(`SELECT COUNT(*) AS n FROM predictions WHERE round_id = ? AND predicted_at >= ? AND ${r.kind === 'score' ? 'home = ? AND away = ?' : 'outcome = ?'}`)
        .get(r.id, r.kickoff_at, ...(r.kind === 'score' ? [b.home, b.away] : [outcomeOf(b.home, b.away)])) as { n: number }
    ).n;
    let excluded = 0;
    if (r.kind === 'outcome' && scoreWins > 0) {
      // one path a person (ق-11.106): only the same person on two devices by the repeat rule can be in both.
      // All of the score's right ones win, or the first ones do: then exactly those; by lottery, at most as
      // many as its winners among those in both
      const among = (ws: PredictionRow[]) => list.filter((p) => ws.some((w) => samePerson(mode, p, w))).length;
      const sure = scoreRight.length <= scoreWins ? scoreRight : r.draw === 'first' || tiers[0]?.draw === 'first' ? scoreRight.slice(0, scoreWins) : null;
      excluded = sure ? among(sure) : Math.min(scoreWins, among(scoreRight));
    }
    const winners = Math.min(list.length - excluded, r.winners);
    if (r.kind === 'score') {
      scoreRight = list;
      scoreWins = winners;
    }
    out.push({ roundId: r.id, kind: r.kind, draw: r.draw, right: list.length, excluded, winners, perWinner: r.per_winner, cards: winners * r.per_winner, late });
  }
  return { tiers: out };
}

export interface TierSettled {
  round: RoundAdmin;
  /** Winners who took their cards, and the cards they took (winners × its perWinner, ق-11.103). */
  winners: number;
  given: number;
  /** The pool's held cards that went back to it. */
  returned: number;
  /** This match's own cards left (ق-11.19). */
  leftover: number;
}

export interface SettleAnswer {
  /** Every prize of the match settled now, the score's first. */
  rounds: TierSettled[];
}

/**
 * POST /api/admin/cards/rounds/{id}/settle: "اعتمد النتيجة ووزّع الكروت" (ق-11.22, ق-11.92), once
 * for the match: every open prize of it, with one result, after the kickoff. In one transaction,
 * the score's prize first: its right predictions in their draw's order (the lottery's, or the
 * earliest first), each taking the round's oldest cards, as many as its perWinner and all together
 * (ق-11.103), each card a row of the winners' log, the first the prediction's (outside
 * the cap and the repeat rule, ق-11.21); then who wins, among those who did not win the score's
 * card (ق-11.91). The pool's cards nobody won go back to it. A result is not changed after this.
 */
export function settleRound(db: Db, id: number, raw: unknown, nowS: number, admin: string | null, lottery: Lottery = randomInt): SettleAnswer {
  const b = parse(resultBody, raw);
  refreshRounds(db, nowS);
  return db.tx((): SettleAnswer => {
    const r0 = getRound(db, id);
    if (r0.status !== 'open') throw new AppError('CONFLICT', { message: r0.status === 'settled' ? 'وُزّعت كروت هذه المباراة من قبل.' : 'أُلغي التوقع لهذه المباراة.' });
    if (nowS < r0.kickoff_at) throw new AppError('CONFLICT', { message: 'لم تبدأ المباراة بعد: تُعتمد النتيجة بعد الصافرة.' });
    const day = yemenDay(nowS);
    const mode = readCardSettings(db).repeatBy;
    const hours = readWinnersHours(db);
    const write = db.prepare(
      "INSERT INTO card_wins (card_id, method, round_id, ip, device_id, device, day, won_at, lead_id) VALUES (?, 'prediction', ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    );
    const mark = db.prepare('UPDATE predictions SET win_id = ? WHERE id = ?');
    const give = db.prepare("UPDATE cards SET status = 'won' WHERE id = ?");
    const won: PredictionRow[] = [];
    const done: { id: number; winners: number; given: number; returned: number }[] = [];
    for (const r of tiersOf(db, r0).filter((x) => x.status === 'open')) {
      const take = db.prepare(`SELECT id FROM cards WHERE round_id = ? AND ${r.pool_id === null ? "pool_id IS NULL AND status = 'available'" : "status = 'reserved'"} ORDER BY id LIMIT ?`);
      let list = rightOnes(db, r, b.home, b.away);
      if (r.kind === 'outcome') list = list.filter((p) => !won.some((w) => samePerson(mode, p, w)));
      if (r.draw === 'lottery') list = shuffled(list, lottery);
      let winners = 0;
      let given = 0;
      for (const p of list.slice(0, r.winners)) {
        const cards = take.all(r.id, r.per_winner) as { id: number }[];
        // all of a winner's cards or none (ق-11.103): the round holds winners × perWinner, so this is a guard
        if (cards.length < r.per_winner) break;
        let lead: number | null = null;
        for (const c of cards) {
          give.run(c.id);
          const w = write.get(c.id, r.id, p.ip, p.device_id, p.device, day, nowS, lead) as { id: number };
          lead ??= w.id;
        }
        mark.run(lead, p.id);
        won.push(p);
        winners++;
        given += cards.length;
      }
      const returned = release(db, r.id);
      db.prepare("UPDATE prediction_rounds SET status = 'settled', home_score = ?, away_score = ?, closed_at = ?, closed_by = ?, winners_visible_until = ? WHERE id = ?").run(
        b.home,
        b.away,
        nowS,
        admin,
        // the exact score's winners named on the home page from now, for the owner's hours (ق-11.110)
        r.kind === 'score' ? nowS + hours * 3600 : null,
        r.id,
      );
      done.push({ id: r.id, winners, given, returned });
    }
    return {
      rounds: done.map((d) => {
        const round = roundAdmin(db, getRound(db, d.id), nowS);
        return { round, winners: d.winners, given: d.given, returned: d.returned, leftover: round.cards.leftover };
      }),
    };
  });
}

/** One prediction on the owner's list (ق-11.108): its name next to it. */
export interface PredictionAdmin extends NameView {
  pick: { home: number | null; away: number | null; outcome: Outcome };
  predictedAt: string;
  ip: string;
  device: string;
  /** Made after the kickoff: it never wins (ق-11.51). */
  late: boolean;
  won: boolean;
}

/** GET /api/admin/cards/rounds/{id}/predictions: a prize's predictions, the earliest first, with their names. */
export function roundPredictions(db: Db, id: number): { items: PredictionAdmin[]; total: number } {
  const r = getRound(db, id);
  const rows = db.prepare('SELECT * FROM predictions WHERE round_id = ? ORDER BY predicted_at, id LIMIT ?').all(id, PREDICTIONS_LISTED) as unknown as PredictionRow[];
  const total = (db.prepare('SELECT COUNT(*) AS n FROM predictions WHERE round_id = ?').get(id) as { n: number }).n;
  return {
    total,
    items: rows.map((p) => ({
      ...nameView(p),
      pick: { home: p.home, away: p.away, outcome: p.outcome },
      predictedAt: iso(p.predicted_at),
      ip: p.ip,
      device: p.device,
      late: p.predicted_at >= r.kickoff_at,
      won: p.win_id !== null,
    })),
  };
}

const nameBody = z
  .object({
    /** The owner's correction; null: the person's own again. */
    shownName: nameSchema.nullable().optional(),
    hidden: z.boolean().optional(),
  })
  .strict()
  .refine((b) => b.shownName !== undefined || b.hidden !== undefined, { message: 'nothing to change' });

/** PUT /api/admin/cards/predictions/{id}: the owner corrects a name, or hides it from the home page (ق-11.109). */
export function changePredictionName(db: Db, id: number, raw: unknown): NameView {
  const b = parse(nameBody, raw);
  return db.tx(() => {
    const p = db.prepare('SELECT * FROM predictions WHERE id = ?').get(id) as PredictionRow | undefined;
    if (!p) throw new AppError('NOT_FOUND', { message: 'هذا التوقع غير موجود.' });
    if (b.shownName !== undefined) db.prepare('UPDATE predictions SET shown_name = ? WHERE id = ?').run(b.shownName, id);
    if (b.hidden !== undefined) db.prepare('UPDATE predictions SET name_hidden = ? WHERE id = ?').run(b.hidden ? 1 : 0, id);
    return nameView(db.prepare('SELECT * FROM predictions WHERE id = ?').get(id) as unknown as PredictionRow);
  });
}

/** POST /api/admin/cards/rounds/{id}/cancel: before the cards are given. The pool's cards go back. */
export function cancelRound(db: Db, id: number, nowS: number, admin: string | null): RoundAdmin {
  refreshRounds(db, nowS);
  return db.tx(() => {
    const r = getRound(db, id);
    if (r.status !== 'open') throw new AppError('CONFLICT', { message: r.status === 'settled' ? 'وُزّعت كروت هذه المباراة: لا تُلغى.' : 'أُلغي التوقع لهذه المباراة من قبل.' });
    cancel(db, id, 'owner', nowS, admin);
    return roundAdmin(db, getRound(db, id), nowS);
  });
}

const leftoverBody = z.discriminatedUnion('action', [z.object({ action: z.literal('move'), poolId: z.number().int().positive() }).strict(), z.object({ action: z.literal('delete') }).strict()]);

/**
 * POST /api/admin/cards/rounds/{id}/leftover: a closed round's own cards nobody won (ق-11.19):
 * into a pool, where they are drawn like any card of it, or out of the database (their numbers
 * may then be uploaded again).
 */
export function leftover(db: Db, id: number, raw: unknown, nowS: number): { moved: number; deleted: number; round: RoundAdmin } {
  const b = parse(leftoverBody, raw);
  return db.tx(() => {
    const r = getRound(db, id);
    if (r.status === 'open') throw new AppError('CONFLICT', { message: 'المباراة ما زالت مفتوحة: الكروت الباقية تُدار بعد التوزيع أو الإلغاء.' });
    let moved = 0;
    let deleted = 0;
    if (b.action === 'move') {
      const p = db.prepare('SELECT archived FROM card_pools WHERE id = ?').get(b.poolId) as { archived: number } | undefined;
      if (!p) throw new AppError('VALIDATION', { message: 'هذه الفئة غير موجودة.', details: { poolId: 'no such pool' } });
      if (p.archived === 1) throw new AppError('VALIDATION', { message: 'هذه الفئة مؤرشفة: أعدها أولاً أو اختر غيرها.', details: { poolId: 'archived' } });
      moved = Number(db.prepare("UPDATE cards SET pool_id = ?, round_id = NULL WHERE round_id = ? AND pool_id IS NULL AND status = 'available'").run(b.poolId, id).changes);
    } else deleted = Number(db.prepare("DELETE FROM cards WHERE round_id = ? AND pool_id IS NULL AND status = 'available'").run(id).changes);
    return { moved, deleted, round: roundAdmin(db, getRound(db, id), nowS) };
  });
}

/** The nightly clean-up's part (db/housekeeping.ts): the predictions of rounds closed long ago. The rounds and the winners' log stay. */
export const deleteOldPredictions = (db: Db, nowS: number): number =>
  Number(
    db
      .prepare("DELETE FROM predictions WHERE round_id IN (SELECT id FROM prediction_rounds WHERE status <> 'open' AND closed_at < ?)")
      .run(nowS - PREDICTIONS_KEEP_DAYS * DAY_S).changes,
  );

