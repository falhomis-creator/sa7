// T129.5 — "توقّع المباراة واربح" (FR-1612; data-model.md "014_predictions"; decisions ق-11.17 to
// ق-11.24 and ق-11.47 onward).
//
// The owner opens a match for predictions: the kind (the score, or who wins), and its cards: held
// from a pool (ق-11.20) or pasted for this match alone (ق-11.19). A round knows its match by the
// source and the source's id, and follows its kickoff while the match is there; a match postponed
// or cancelled cancels its round and gives its pool's cards back. Subscribers predict until the
// kickoff by the server's clock, once each (the repeat rule's idea of a person, cards.repeat_by),
// and may change it, which makes it later. The owner approves the result; the cards go to the right
// predictions, the earliest first, all in one transaction (ق-11.21, ق-11.22). Outside the day's cap
// and the repeat rule. Card numbers are never logged: the callers log row ids and counts (ق-11.24).

import { z } from 'zod';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import { displayStatus, loadNames, UNKNOWN_TEAM } from '../matches/store.js';
import { yemenDay } from '../matches/time.js';
import { readSetting } from '../settings/read.js';
import { shownAgain, type Person } from './claim.js';
import { parseCodes, SAMPLES_MAX, UPLOAD_MAX_CARDS } from './codes.js';
import { readCardSettings } from './settings.js';

export type PredictKind = 'score' | 'outcome';
export type Outcome = 'home' | 'draw' | 'away';
export type RoundState = 'open' | 'waiting' | 'settled' | 'cancelled';
export type CancelReason = 'owner' | 'postponed' | 'cancelled';

/** The most goals a subscriber can predict for one team. */
export const PICK_MAX = 20;
/** The most goals in a result the owner approves. */
export const RESULT_MAX = 99;
/** The most winners a match can have. */
export const WINNERS_MAX = 10_000;
/** A closed round stays on the subscriber's card this long after its kickoff. */
export const SHOWN_AFTER_S = 2 * 86_400;
/** How far ahead the owner's list of matches to open reaches. */
export const UPCOMING_S = 7 * 86_400;
/** The predictions of a round closed longer than this are deleted by the nightly clean-up. */
export const PREDICTIONS_KEEP_DAYS = 90;
/** Closed rounds on the owner's list. */
export const CLOSED_SHOWN = 60;

const DAY_S = 86_400;
const iso = (s: number): string => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
const isBool = (v: unknown): v is boolean => typeof v === 'boolean';

export const outcomeOf = (home: number, away: number): Outcome => (home > away ? 'home' : home < away ? 'away' : 'draw');

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) throw new AppError('VALIDATION', { details: Object.fromEntries(r.error.issues.map((i) => [i.path.join('.') || 'body', i.message])) });
  return r.data;
}

// ------------------------------------------------------------------ the switch
export const readPredictEnabled = (db: Db): boolean => readSetting(db, 'cards.predict.enabled', false, isBool);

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
}

/** This person's prediction in the round: the repeat rule's idea of a person (cards.repeat_by), their own device's first. */
function mine(db: Db, roundId: number, who: Person): PredictionRow | undefined {
  const mode = readCardSettings(db).repeatBy;
  const person = who.deviceId === null ? 'ip = ?' : mode === 'either' ? '(device_id = ? OR ip = ?)' : 'device_id = ?';
  const args = who.deviceId === null ? [who.ip] : mode === 'either' ? [who.deviceId, who.ip] : [who.deviceId];
  return db.prepare(`SELECT * FROM predictions WHERE round_id = ? AND ${person} ORDER BY (device_id IS ?) DESC, id LIMIT 1`).get(roundId, ...args, who.deviceId) as PredictionRow | undefined;
}

const right = (r: Pick<RoundRow, 'kind' | 'home_score' | 'away_score'>, p: Pick<PredictionRow, 'home' | 'away' | 'outcome'>): boolean =>
  r.home_score !== null && r.away_score !== null && (r.kind === 'score' ? p.home === r.home_score && p.away === r.away_score : p.outcome === outcomeOf(r.home_score, r.away_score));

// ------------------------------------------------------------------ the subscriber
export interface PickView {
  home: number | null;
  away: number | null;
  outcome: Outcome;
  at: string;
}

export interface SubRound {
  id: number;
  /** The match on today's card; null when the match is no longer in the database. */
  matchId: number | null;
  competition: string;
  home: string;
  away: string;
  kind: PredictKind;
  winners: number;
  kickoff: string;
  /** Seconds from this answer to the kickoff, 0 once it passed (counted on the phone, not its clock). */
  locksInS: number;
  state: RoundState;
  mine: PickView | null;
  result: { home: number; away: number } | null;
  /** After the cards were given: won, right but others were earlier, or not right. */
  verdict: 'won' | 'right' | 'wrong' | null;
  /** The card, for its winner (ق-11.12's rule for another browser on the winner's address); `id` is the win's, for "seen". */
  card: { id: number; code: string; wonAt: string } | null;
}

export type PredictLook = { status: 'hidden' } | { status: 'active'; rounds: SubRound[] };

function subRound(db: Db, r: RoundRow, who: Person, nowS: number): SubRound {
  const p = mine(db, r.id, who);
  const m = matchOf(db, r);
  let card: SubRound['card'] = null;
  if (p?.win_id) {
    const w = db.prepare('SELECT w.method, w.won_at, w.device_id, c.code FROM card_wins w JOIN cards c ON c.id = w.card_id WHERE w.id = ?').get(p.win_id) as
      | { method: 'prediction'; won_at: number; device_id: string | null; code: string }
      | undefined;
    if (w) {
      const shown = shownAgain(db, who, w);
      if (shown.code !== null) card = { id: p.win_id, code: shown.code, wonAt: iso(w.won_at) };
    }
  }
  const settled = r.status === 'settled';
  return {
    id: r.id,
    matchId: m?.id ?? null,
    competition: r.competition,
    home: r.home,
    away: r.away,
    kind: r.kind,
    winners: r.winners,
    kickoff: iso(r.kickoff_at),
    locksInS: Math.max(0, r.kickoff_at - nowS),
    state: stateOf(r, nowS),
    mine: p ? { home: p.home, away: p.away, outcome: p.outcome, at: iso(p.predicted_at) } : null,
    result: settled ? { home: r.home_score as number, away: r.away_score as number } : null,
    verdict: settled && p ? (p.win_id ? 'won' : right(r, p) ? 'right' : 'wrong') : null,
    card,
  };
}

/** GET /api/cards/predict: the rounds of the last two days and the coming ones, as this person sees them. */
export function predictLook(db: Db, nowS: number, who: Person): PredictLook {
  if (predictProblem(db)) return { status: 'hidden' };
  refreshRounds(db, nowS);
  const rows = db.prepare("SELECT * FROM prediction_rounds WHERE status = 'open' OR kickoff_at >= ? ORDER BY kickoff_at, id").all(nowS - SHOWN_AFTER_S) as unknown as RoundRow[];
  return { status: 'active', rounds: rows.map((r) => subRound(db, r, who, nowS)) };
}

const pickBody = z
  .object({
    roundId: z.number().int().positive(),
    home: z.number().int().min(0).max(PICK_MAX).optional(),
    away: z.number().int().min(0).max(PICK_MAX).optional(),
    outcome: z.enum(['home', 'draw', 'away']).optional(),
  })
  .strict();

export type PredictRefusal = 'closed' | 'locked' | 'gone';
export type PredictAnswer = { ok: true; created: boolean; round: SubRound } | { ok: false; reason: PredictRefusal; round: SubRound | null };

/**
 * POST /api/cards/predict. One prediction for the person in the round; another sends its change,
 * and its time becomes the change's (ق-11.21). Until the kickoff by the server's clock.
 */
export function predict(db: Db, who: Person, raw: unknown, nowS: number): PredictAnswer {
  const b = parse(pickBody, raw);
  if (predictProblem(db)) return { ok: false, reason: 'closed', round: null };
  refreshRounds(db, nowS);
  return db.tx((): PredictAnswer => {
    const r = roundRow(db, b.roundId);
    if (!r || r.status === 'cancelled') return { ok: false, reason: 'gone', round: r ? subRound(db, r, who, nowS) : null };
    const score = b.home !== undefined || b.away !== undefined;
    if (r.kind === 'score' && (b.home === undefined || b.away === undefined || b.outcome !== undefined))
      throw new AppError('VALIDATION', { details: { body: 'this match asks for the score: home and away' } });
    if (r.kind === 'outcome' && (score || b.outcome === undefined)) throw new AppError('VALIDATION', { details: { body: 'this match asks who wins: outcome' } });
    if (stateOf(r, nowS) !== 'open') return { ok: false, reason: 'locked', round: subRound(db, r, who, nowS) };

    const home = r.kind === 'score' ? (b.home as number) : null;
    const away = r.kind === 'score' ? (b.away as number) : null;
    const outcome = r.kind === 'score' ? outcomeOf(home as number, away as number) : (b.outcome as Outcome);
    const p = mine(db, r.id, who);
    if (p) {
      // the same person: their pick and its time change; a browser that kept no id before gets this one
      db.prepare('UPDATE predictions SET home = ?, away = ?, outcome = ?, predicted_at = ?, device_id = COALESCE(device_id, ?), device = ? WHERE id = ?').run(
        home,
        away,
        outcome,
        nowS,
        p.device_id === null && who.deviceId !== null && !db.prepare('SELECT 1 FROM predictions WHERE round_id = ? AND device_id = ?').get(r.id, who.deviceId) ? who.deviceId : null,
        who.device,
        p.id,
      );
    } else {
      db.prepare('INSERT INTO predictions (round_id, ip, device_id, device, home, away, outcome, predicted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(r.id, who.ip, who.deviceId, who.device, home, away, outcome, nowS);
    }
    return { ok: true, created: !p, round: subRound(db, r, who, nowS) };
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
  /** Its round, when one is open for it. */
  roundId: number | null;
}

export interface RoundWinner {
  code: string;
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
  /** The pool the cards are held from; null: cards pasted for this match. */
  pool: { id: number; name: string } | null;
  winners: number;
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
  createdAt: string;
  createdBy: string | null;
}

function roundAdmin(db: Db, r: RoundRow, nowS: number): RoundAdmin {
  const m = matchOf(db, r);
  const n = (sql: string, ...args: (string | number)[]) => (db.prepare(sql).get(...args) as { n: number }).n;
  const pool = r.pool_id === null ? null : (db.prepare('SELECT id, name FROM card_pools WHERE id = ?').get(r.pool_id) as { id: number; name: string } | undefined) ?? null;
  const own = n("SELECT COUNT(*) AS n FROM cards WHERE round_id = ? AND pool_id IS NULL AND status = 'available'", r.id);
  const scored = m && m.home_score !== null && m.away_score !== null && displayStatus({ status: m.status, manual: m.manual === 1, kickoffAt: m.kickoff_at }, nowS) === 'finished' ? m : null;
  return {
    id: r.id,
    matchId: m?.id ?? null,
    competition: r.competition,
    home: r.home,
    away: r.away,
    kickoff: iso(r.kickoff_at),
    kind: r.kind,
    pool,
    winners: r.winners,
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
                `SELECT c.code, w.ip, w.device, p.home, p.away, p.outcome, p.predicted_at FROM predictions p JOIN card_wins w ON w.id = p.win_id JOIN cards c ON c.id = w.card_id
                  WHERE p.round_id = ? ORDER BY p.predicted_at, p.id`,
              )
              .all(r.id) as { code: string; ip: string; device: string; home: number | null; away: number | null; outcome: Outcome; predicted_at: number }[]
          ).map((x) => ({ code: x.code, ip: x.ip, device: x.device, pick: { home: x.home, away: x.away, outcome: x.outcome }, predictedAt: iso(x.predicted_at) }))
        : [],
    createdAt: iso(r.created_at),
    createdBy: r.created_by,
  };
}

/** GET /api/admin/cards/rounds: the open rounds and the last closed ones, and the matches that can be opened. */
export function roundsAdmin(db: Db, nowS: number): { rounds: RoundAdmin[]; upcoming: UpcomingMatch[] } {
  refreshRounds(db, nowS);
  const rows = [
    ...(db.prepare("SELECT * FROM prediction_rounds WHERE status = 'open' ORDER BY kickoff_at, id").all() as unknown as RoundRow[]),
    ...(db.prepare("SELECT * FROM prediction_rounds WHERE status <> 'open' ORDER BY closed_at DESC, id DESC LIMIT ?").all(CLOSED_SHOWN) as unknown as RoundRow[]),
  ];
  const names = loadNames(db);
  const open = db.prepare("SELECT id FROM prediction_rounds WHERE provider = ? AND provider_match_id = ? AND status <> 'cancelled'");
  const upcoming = (db.prepare(`${MATCH} WHERE m.status = 'scheduled' AND m.kickoff_at > ? AND m.kickoff_at <= ? ORDER BY m.kickoff_at, m.id LIMIT 300`).all(nowS, nowS + UPCOMING_S) as unknown as MatchRow[]).map(
    (m): UpcomingMatch => ({
      matchId: m.id,
      ...shownNames(names, m),
      kickoff: iso(m.kickoff_at),
      hidden: m.hidden === 1,
      roundId: (open.get(m.provider, m.provider_match_id) as { id: number } | undefined)?.id ?? null,
    }),
  );
  return { rounds: rows.map((r) => roundAdmin(db, r, nowS)), upcoming };
}

/** The overview's line and the "طرق التوزيع" card. */
export interface PredictAdmin {
  enabled: boolean;
  problem: 'system_off' | 'off' | null;
  open: number;
  waiting: number;
}

export function predictAdmin(db: Db, nowS: number): PredictAdmin {
  refreshRounds(db, nowS);
  const n = (sql: string) => (db.prepare(sql).get(nowS) as { n: number }).n;
  return {
    enabled: readPredictEnabled(db),
    problem: predictProblem(db),
    open: n("SELECT COUNT(*) AS n FROM prediction_rounds WHERE status = 'open' AND kickoff_at > ?"),
    waiting: n("SELECT COUNT(*) AS n FROM prediction_rounds WHERE status = 'open' AND kickoff_at <= ?"),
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

function looked(db: Db, text: string): { look: PastedLook; fresh: string[] } {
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

const reserve = (db: Db, roundId: number, poolId: number, count: number): number =>
  Number(
    db
      .prepare(`UPDATE cards SET status = 'reserved', round_id = ? WHERE id IN (SELECT id FROM cards WHERE pool_id = ? AND status = 'available' ORDER BY id LIMIT ?)`)
      .run(roundId, poolId, count).changes,
  );

function usablePool(db: Db, poolId: number, need: number): { name: string } {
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
    poolId: z.number().int().positive().optional(),
    winners: z.number().int().min(1).max(WINNERS_MAX).optional(),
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
 * POST /api/admin/cards/rounds: opens a match for predictions (ق-11.17). Its cards are held from a
 * pool at once (ق-11.20), or pasted for it alone (ق-11.19), where every new card is a winner's.
 * `commit: false` only looks. A match not started and not postponed; one round for a match.
 */
export function createRound(db: Db, raw: unknown, nowS: number, admin: string | null): CreateAnswer {
  const b = parse(createBody, raw);
  const fromPool = b.poolId !== undefined;
  if (fromPool === (b.cards !== undefined)) throw new AppError('VALIDATION', { details: { body: 'the cards come from a pool (poolId, winners) or are pasted (cards)' } });
  if (fromPool && b.winners === undefined) throw new AppError('VALIDATION', { details: { winners: 'how many winners' } });
  if (!fromPool && b.winners !== undefined) throw new AppError('VALIDATION', { details: { winners: 'pasted cards: one winner for each new card' } });
  refreshRounds(db, nowS);
  return db.tx((): CreateAnswer => {
    const m = db.prepare(`${MATCH} WHERE m.id = ?`).get(b.matchId) as MatchRow | undefined;
    if (!m) throw new AppError('NOT_FOUND', { message: 'هذه المباراة غير موجودة.' });
    if (m.status !== 'scheduled' || nowS >= m.kickoff_at) throw new AppError('CONFLICT', { message: 'بدأت هذه المباراة أو أُجّلت: التوقع لمباراة لم تبدأ.' });
    if (db.prepare("SELECT 1 FROM prediction_rounds WHERE provider = ? AND provider_match_id = ? AND status <> 'cancelled'").get(m.provider, m.provider_match_id))
      throw new AppError('CONFLICT', { message: 'فُعّل التوقع لهذه المباراة من قبل.' });

    let look: CreateAnswer['look'];
    let fresh: string[] = [];
    if (fromPool) {
      const available = (db.prepare("SELECT COUNT(*) AS n FROM cards WHERE pool_id = ? AND status = 'available'").get(b.poolId as number) as { n: number }).n;
      look = { available };
      if (!b.commit) return { committed: false, look, round: null };
      usablePool(db, b.poolId as number, b.winners as number);
    } else {
      const l = looked(db, b.cards as string);
      look = l.look;
      fresh = l.fresh;
      if (!b.commit) return { committed: false, look, round: null };
      if (!fresh.length) throw new AppError('VALIDATION', { message: 'لا كرت جديداً فيما ألصقته: كل ما فيه رُفع من قبل أو غير صالح.', details: { cards: 'no new card' } });
    }
    const n = shownNames(loadNames(db), m);
    const winners = fromPool ? (b.winners as number) : fresh.length;
    const r = db
      .prepare(
        `INSERT INTO prediction_rounds (provider, provider_match_id, competition, home, away, kickoff_at, kind, pool_id, winners, created_at, created_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      )
      .get(m.provider, m.provider_match_id, n.competition, n.home, n.away, m.kickoff_at, b.kind, fromPool ? (b.poolId as number) : null, winners, nowS, admin) as unknown as RoundRow;
    if (fromPool) reserve(db, r.id, b.poolId as number, winners);
    else addOwn(db, r, fresh, look as PastedLook, nowS, admin);
    return { committed: true, look, round: roundAdmin(db, r, nowS) };
  });
}

const changeBody = z
  .object({ kind: z.enum(['score', 'outcome']).optional(), winners: z.number().int().min(1).max(WINNERS_MAX).optional() })
  .strict()
  .refine((b) => b.kind !== undefined || b.winners !== undefined, { message: 'nothing to change' });

/** PUT /api/admin/cards/rounds/{id}: before the kickoff. The kind while nobody predicted; the winners of a pool's round. */
export function changeRound(db: Db, id: number, raw: unknown, nowS: number): RoundAdmin {
  const b = parse(changeBody, raw);
  refreshRounds(db, nowS);
  return db.tx(() => {
    const r = getRound(db, id);
    beforeKickoff(r, nowS);
    if (b.kind !== undefined && b.kind !== r.kind) {
      if (db.prepare('SELECT 1 FROM predictions WHERE round_id = ? LIMIT 1').get(id)) throw new AppError('CONFLICT', { message: 'توقّع مشتركون بالنوع الحالي: لا يتغيّر النوع بعد أول توقع.' });
      db.prepare('UPDATE prediction_rounds SET kind = ? WHERE id = ?').run(b.kind, id);
    }
    if (b.winners !== undefined && b.winners !== r.winners) {
      if (r.pool_id === null) throw new AppError('VALIDATION', { details: { winners: 'pasted cards: add cards to add winners' } });
      if (b.winners > r.winners) {
        usablePool(db, r.pool_id, b.winners - r.winners);
        reserve(db, id, r.pool_id, b.winners - r.winners);
      } else release(db, id, r.winners - b.winners);
      db.prepare('UPDATE prediction_rounds SET winners = ? WHERE id = ?').run(b.winners, id);
    }
    return roundAdmin(db, getRound(db, id), nowS);
  });
}

const pasteBody = z.object({ cards: z.string().max(1_000_000), commit: z.boolean() }).strict();

/** POST /api/admin/cards/rounds/{id}/cards: more cards of its own for a match, before the kickoff; one more winner each. */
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
    addOwn(db, r, fresh, look, nowS, admin);
    db.prepare('UPDATE prediction_rounds SET winners = winners + ? WHERE id = ?').run(fresh.length, id);
    return { committed: true, look, round: roundAdmin(db, getRound(db, id), nowS) };
  });
}

const resultBody = z.object({ home: z.number().int().min(0).max(RESULT_MAX), away: z.number().int().min(0).max(RESULT_MAX) }).strict();

/** The predictions the result makes right, in the order they win: made before the kickoff (ق-11.51), the earliest first. */
const rightOnes = (db: Db, r: RoundRow, home: number, away: number): PredictionRow[] =>
  db
    .prepare(`SELECT * FROM predictions WHERE round_id = ? AND predicted_at < ? AND ${r.kind === 'score' ? 'home = ? AND away = ?' : 'outcome = ?'} ORDER BY predicted_at, id`)
    .all(r.id, r.kickoff_at, ...(r.kind === 'score' ? [home, away] : [outcomeOf(home, away)])) as unknown as PredictionRow[];

/** POST /api/admin/cards/rounds/{id}/preview: before the button, how many win with this result. */
export function previewResult(db: Db, id: number, raw: unknown, nowS: number): { right: number; winners: number; late: number } {
  const b = parse(resultBody, raw);
  refreshRounds(db, nowS);
  const r = getRound(db, id);
  const right = rightOnes(db, r, b.home, b.away).length;
  const late = (
    db
      .prepare(`SELECT COUNT(*) AS n FROM predictions WHERE round_id = ? AND predicted_at >= ? AND ${r.kind === 'score' ? 'home = ? AND away = ?' : 'outcome = ?'}`)
      .get(r.id, r.kickoff_at, ...(r.kind === 'score' ? [b.home, b.away] : [outcomeOf(b.home, b.away)])) as { n: number }
  ).n;
  return { right, winners: Math.min(right, r.winners), late };
}

export interface SettleAnswer {
  round: RoundAdmin;
  given: number;
  /** The pool's held cards that went back to it. */
  returned: number;
  /** This match's own cards left (ق-11.19). */
  leftover: number;
}

/**
 * POST /api/admin/cards/rounds/{id}/settle: "اعتمد النتيجة ووزّع الكروت" (ق-11.22). After the
 * kickoff, once. In one transaction: the result is kept, each right prediction in turn takes the
 * round's oldest card and is written in the winners' log (outside the cap and the repeat rule,
 * ق-11.21), the pool's cards nobody won go back to it. A result is not changed after this.
 */
export function settleRound(db: Db, id: number, raw: unknown, nowS: number, admin: string | null): SettleAnswer {
  const b = parse(resultBody, raw);
  refreshRounds(db, nowS);
  return db.tx((): SettleAnswer => {
    const r = getRound(db, id);
    if (r.status !== 'open') throw new AppError('CONFLICT', { message: r.status === 'settled' ? 'وُزّعت كروت هذه المباراة من قبل.' : 'أُلغي التوقع لهذه المباراة.' });
    if (nowS < r.kickoff_at) throw new AppError('CONFLICT', { message: 'لم تبدأ المباراة بعد: تُعتمد النتيجة بعد الصافرة.' });
    const day = yemenDay(nowS);
    const take = db.prepare(
      `UPDATE cards SET status = 'won' WHERE id = (SELECT id FROM cards WHERE round_id = ? AND ${r.pool_id === null ? "pool_id IS NULL AND status = 'available'" : "status = 'reserved'"} ORDER BY id LIMIT 1) RETURNING id`,
    );
    const write = db.prepare("INSERT INTO card_wins (card_id, method, round_id, ip, device_id, device, day, won_at) VALUES (?, 'prediction', ?, ?, ?, ?, ?, ?) RETURNING id");
    const mark = db.prepare('UPDATE predictions SET win_id = ? WHERE id = ?');
    let given = 0;
    for (const p of rightOnes(db, r, b.home, b.away).slice(0, r.winners)) {
      const card = take.get(r.id) as { id: number } | undefined;
      if (!card) break;
      const w = write.get(card.id, r.id, p.ip, p.device_id, p.device, day, nowS) as { id: number };
      mark.run(w.id, p.id);
      given++;
    }
    const returned = release(db, r.id);
    db.prepare("UPDATE prediction_rounds SET status = 'settled', home_score = ?, away_score = ?, closed_at = ?, closed_by = ? WHERE id = ?").run(b.home, b.away, nowS, admin, id);
    const round = roundAdmin(db, getRound(db, id), nowS);
    return { round, given, returned, leftover: round.cards.leftover };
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

