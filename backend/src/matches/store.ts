// T100 — The matches in the database (data-model.md "004_matches"): what a fetch writes, what the
// card reads. The database is the cache of FR-402: when the server loses the internet the last
// fetched matches stay on the card, with their "last update" time and stale = true.

import type { Db } from '../db/db.js';
import { newerView, type SourceView } from './merge.js';
import { NameMap, type NameKind } from './names.js';
import type { FetchRequest, FetchResult, MatchStatus } from './providers/types.js';
import { ruleChannel, shownChannel, type MatchRule } from './rules.js';
import { kickoffLocal, LIVE_CARRY_S, onTodayCard, yemenDay, yemenDayRange } from './time.js';

/** Past this without a good fetch the card says its matches may be old (three missed fetches). */
export const STALE_AFTER_S = 45 * 60;
/** A manual match left "scheduled" is shown live this long from its kickoff, then finished (x6). */
export const MANUAL_PLAY_S = 2 * 3600;
/** Past this from its kickoff a match that is not over waits for its result (ق-16.3, ق-16.10). */
export const AWAIT_AFTER_S = 3 * 3600;
/** A match to come that the source gives no more is deleted after this long without it (ق-16.12). */
export const MISSING_AFTER_S = 3600;
/** Reasons kept for the matches page (provider_state.last_notes); the log has them all. */
export const NOTES_MAX = 10;
/** Shown for a team the source does not know yet (a draw still to come). */
export const UNKNOWN_TEAM = 'لم يُحدَّد';
/** Matches older than this are deleted by the nightly clean-up. */
export const MATCHES_KEEP_DAYS = 7;

/** What is shown: the stored state, or "waiting for the result", which is never stored (ق-16.10). */
export type ShownStatus = MatchStatus | 'awaiting';

export interface TodayMatch {
  id: number;
  competition: string;
  home: string;
  away: string;
  kickoff: string;
  kickoffLocal: string;
  status: ShownStatus;
  score: { home: number; away: number } | null;
  channelId: number | null;
}

export interface MatchesToday {
  hidden: boolean;
  updatedAt: string | null;
  stale: boolean;
  matches: TodayMatch[];
}

interface Row {
  id: number;
  provider: string;
  competition_id: number;
  competition: string;
  home: string;
  away: string;
  home_full: string | null;
  away_full: string | null;
  kickoff_at: number;
  status: MatchStatus;
  home_score: number | null;
  away_score: number | null;
  channel_override_id: number | null;
  manual: number;
  updated_at: number;
}

/** The owner's dictionary with the built-in one under it (names.ts). Oldest entry first: of two
 *  owner's names for one built-in team, the newer holds (q-10.4). */
export const loadNames = (db: Db): NameMap =>
  new NameMap(
    (db.prepare('SELECT kind, source, name_ar FROM name_map ORDER BY id').all() as { kind: NameKind; source: string; name_ar: string }[]).map((r) => ({ kind: r.kind, source: r.source, nameAr: r.name_ar })),
  );

const isoOf = (s: number): string => new Date(s * 1000).toISOString().replace('.000Z', 'Z');

export const matchesEnabled = (db: Db): boolean => {
  const row = db.prepare("SELECT value FROM settings WHERE key = 'matches.enabled'").get() as { value: string } | undefined;
  return row?.value === 'true';
};

/** provider_code of the provider's enabled competitions, in the owner's order. */
export const enabledCodes = (db: Db, provider: string): string[] =>
  (db.prepare('SELECT provider_code FROM competitions WHERE provider = ? AND enabled = 1 ORDER BY sort_order, id').all(provider) as { provider_code: string }[]).map((r) => r.provider_code);

/** What the card shows. A manual match: "scheduled" turns live at kickoff and finished after
 *  MANUAL_PLAY_S, unless the admin set its state himself (x6). A fetched match is as fetched. Any
 *  match left "playing", and a fetched one left "not started", waits for its result from
 *  AWAIT_AFTER_S after its kickoff: never "playing" for ever (ق-16.3). */
export function displayStatus(m: { status: MatchStatus; manual: boolean; kickoffAt: number }, nowS: number): ShownStatus {
  if (m.manual && m.status === 'scheduled' && nowS >= m.kickoffAt) return nowS < m.kickoffAt + MANUAL_PLAY_S ? 'live' : 'finished';
  if ((m.status === 'scheduled' || m.status === 'live') && nowS >= m.kickoffAt + AWAIT_AFTER_S) return 'awaiting';
  return m.status;
}

// ------------------------------------------------------------------ provider_state
const COUNT_REQUEST = `INSERT INTO provider_state (provider, requests_today, requests_day) VALUES (?, 1, ?)
  ON CONFLICT (provider) DO UPDATE SET
    requests_today = CASE WHEN requests_day = excluded.requests_day THEN requests_today + 1 ELSE 1 END,
    requests_day = excluded.requests_day`;

export interface ProviderState {
  lastOkAt: number | null;
  lastError: string | null;
  lastErrorAt: number | null;
  requestsToday: number;
}

export function providerState(db: Db, provider: string, nowS: number): ProviderState {
  const r = db.prepare('SELECT last_ok_at, last_error, last_error_at, requests_today, requests_day FROM provider_state WHERE provider = ?').get(provider) as
    | { last_ok_at: number | null; last_error: string | null; last_error_at: number | null; requests_today: number; requests_day: string | null }
    | undefined;
  if (!r) return { lastOkAt: null, lastError: null, lastErrorAt: null, requestsToday: 0 };
  return { lastOkAt: r.last_ok_at, lastError: r.last_error, lastErrorAt: r.last_error_at, requestsToday: r.requests_day === yemenDay(nowS) ? r.requests_today : 0 };
}

export function recordFailure(db: Db, provider: string, message: string, nowS: number): void {
  db.tx(() => {
    db.prepare(COUNT_REQUEST).run(provider, yemenDay(nowS));
    db.prepare('UPDATE provider_state SET last_error = ?, last_error_at = ? WHERE provider = ?').run(message.slice(0, 300), nowS, provider);
  });
}

/** The counts of the last good fetch (ق-16.5); null before the first one since migration 022. */
export interface LastFetch {
  saved: number;
  kept: number;
  skipped: number;
  /** Why entries were left out, the first NOTES_MAX. */
  notes: string[];
}

export function lastFetch(db: Db, provider: string): LastFetch | null {
  const r = db.prepare('SELECT last_saved, last_kept, last_skipped, last_notes FROM provider_state WHERE provider = ?').get(provider) as
    | { last_saved: number | null; last_kept: number | null; last_skipped: number | null; last_notes: string | null }
    | undefined;
  if (!r || r.last_saved === null) return null;
  return { saved: r.last_saved, kept: r.last_kept ?? 0, skipped: r.last_skipped ?? 0, notes: r.last_notes ? (JSON.parse(r.last_notes) as string[]) : [] };
}

// ------------------------------------------------------------------ a good fetch
export interface SaveResult {
  /** Matches written as the source gave them. */
  saved: number;
  /** Matches whose answer was an older copy than ours: left as they are (ق-16.8). */
  kept: number;
  removed: number;
  /** Matches of a competition that was not asked for. */
  skipped: number;
  /** For the log, "558497 Atalanta - Genoa" each: the kept ones, and the deleted ones. */
  keptList: string[];
  removedList: string[];
}

interface StoredRow {
  id: number;
  kickoff_at: number;
  status: MatchStatus;
  home_score: number | null;
  away_score: number | null;
  source_updated_at: number | null;
  result_by_admin: number;
  source_status: MatchStatus | null;
  source_home: number | null;
  source_away: number | null;
}

/** What the source last said of a stored match: beside the owner's result where he gave one. */
const sourceOf = (r: StoredRow): SourceView => ({
  kickoffAt: r.kickoff_at,
  ...(r.result_by_admin === 1 ? { status: r.source_status ?? 'scheduled', homeScore: r.source_home, awayScore: r.source_away } : { status: r.status, homeScore: r.home_score, awayScore: r.away_score }),
  updatedAt: r.source_updated_at,
});

/**
 * One good fetch, in one transaction. A match is written unless the source's copy is older than
 * ours (merge.ts); the admin's channel and hidden columns are left as they are, and so is the
 * result he gave (ق-16.4): what the source says then is kept beside it, and waits for him to see it
 * when it changes. Then what the source gives no more (forget), and provider_state.
 */
export function saveFetched(db: Db, provider: string, req: FetchRequest, r: FetchResult, nowS: number): SaveResult {
  const out: SaveResult = { saved: 0, kept: 0, removed: 0, skipped: 0, keptList: [], removedList: [] };
  db.tx(() => {
    const comps = new Map<string, number>();
    for (const code of req.codes) {
      const c = db.prepare('SELECT id FROM competitions WHERE provider = ? AND provider_code = ?').get(provider, code) as { id: number } | undefined;
      if (c) comps.set(code, c.id);
    }
    const find = db.prepare('SELECT id, kickoff_at, status, home_score, away_score, source_updated_at, result_by_admin, source_status, source_home, source_away FROM matches WHERE provider = ? AND provider_match_id = ?');
    const insert = db.prepare(`INSERT INTO matches (provider, provider_match_id, competition_id, home, away, home_full, away_full, kickoff_at, status, home_score, away_score, source_updated_at, fetched_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const seen = db.prepare('UPDATE matches SET fetched_at = ?, missing_since = NULL WHERE id = ?');
    const names = db.prepare('UPDATE matches SET competition_id = ?, home = ?, away = ?, home_full = ?, away_full = ?, source_updated_at = COALESCE(?, source_updated_at) WHERE id = ?');
    const write = db.prepare('UPDATE matches SET kickoff_at = ?, status = ?, home_score = ?, away_score = ?, updated_at = ? WHERE id = ?');
    const beside = db.prepare(`UPDATE matches SET source_status = ?1, source_home = ?2, source_away = ?3,
      source_seen = CASE WHEN source_status IS ?1 AND source_home IS ?2 AND source_away IS ?3 THEN source_seen ELSE 0 END WHERE id = ?4`);
    for (const m of r.matches) {
      const comp = comps.get(m.competitionCode);
      if (comp === undefined) {
        out.skipped++;
        continue;
      }
      const next: SourceView = { kickoffAt: m.kickoffAt, status: m.status, homeScore: m.homeScore, awayScore: m.awayScore, updatedAt: m.updatedAt ?? null };
      const row = find.get(provider, m.providerMatchId) as StoredRow | undefined;
      if (!row) {
        insert.run(provider, m.providerMatchId, comp, m.home, m.away, m.homeFull ?? null, m.awayFull ?? null, next.kickoffAt, next.status, next.homeScore, next.awayScore, next.updatedAt, nowS, nowS);
        out.saved++;
        continue;
      }
      seen.run(nowS, row.id);
      const view = newerView(sourceOf(row), next, nowS);
      if (!view) {
        out.kept++;
        out.keptList.push(`${m.providerMatchId} ${m.home} - ${m.away}`);
        continue;
      }
      names.run(comp, m.home, m.away, m.homeFull ?? null, m.awayFull ?? null, view.updatedAt, row.id);
      if (row.result_by_admin === 1) beside.run(view.status, view.homeScore, view.awayScore, row.id);
      else write.run(view.kickoffAt, view.status, view.homeScore, view.awayScore, nowS, row.id);
      out.saved++;
    }
    out.removedList = forget(db, provider, req, r, [...comps.values()], nowS);
    out.removed = out.removedList.length;
    db.prepare(COUNT_REQUEST).run(provider, yemenDay(nowS));
    const notes = JSON.stringify(r.reasons.slice(0, NOTES_MAX));
    db.prepare('UPDATE provider_state SET last_ok_at = ?, last_saved = ?, last_kept = ?, last_skipped = ?, last_notes = ? WHERE provider = ?').run(nowS, out.saved, out.kept, r.skipped + out.skipped, notes, provider);
  });
  return out;
}

/**
 * Matches the source gives no more (moved past the asked days, or dropped: x5 as changed by
 * ق-16.12). Only those not started, with their time still to come, in the asked competitions and
 * days, and only after MISSING_AFTER_S of answers without them: one answer may be an old copy. An
 * answer with no match at all says nothing, and neither does one with an entry that has no id.
 * Gives the names of the deleted ones.
 */
function forget(db: Db, provider: string, req: FetchRequest, r: FetchResult, comps: number[], nowS: number): string[] {
  if (!r.matches.length) return [];
  const unread = r.skippedIds ?? (r.skipped ? [null] : []);
  if (unread.includes(null)) return [];
  const given = JSON.stringify([...r.matches.map((m) => m.providerMatchId), ...unread]);
  const gone = `provider = ? AND status = 'scheduled' AND result_by_admin = 0 AND kickoff_at > ? AND kickoff_at < ?
    AND competition_id IN (SELECT value FROM json_each(?)) AND provider_match_id NOT IN (SELECT value FROM json_each(?))`;
  const args = [provider, nowS, Date.parse(`${req.dateTo}T00:00:00Z`) / 1000, JSON.stringify(comps), given] as const;
  db.prepare(`UPDATE matches SET missing_since = ? WHERE missing_since IS NULL AND ${gone}`).run(nowS, ...args);
  const rows = db.prepare(`DELETE FROM matches WHERE missing_since <= ? AND ${gone} RETURNING provider_match_id AS id, home, away`).all(nowS - MISSING_AFTER_S, ...args) as { id: string; home: string; away: string }[];
  return rows.map((x) => `${x.id} ${x.home} - ${x.away}`);
}

// ------------------------------------------------------------------ what waits for the owner
/** Does the source say otherwise than the owner's result, and he has not seen it yet (ق-16.11)? */
export function sourceDiffers(m: { result_by_admin: number; source_seen: number; source_status: MatchStatus | null; source_home: number | null; source_away: number | null; home_score: number | null; away_score: number | null }): boolean {
  if (m.result_by_admin !== 1 || m.source_seen === 1) return false;
  if (m.source_status === 'postponed' || m.source_status === 'cancelled') return true;
  return m.source_status === 'finished' && m.source_home !== null && m.source_away !== null && (m.source_home !== m.home_score || m.source_away !== m.away_score);
}

/** The matches that need him: waiting for a result, or given another one by the source (ق-16.14). */
export function attentionIds(db: Db, nowS: number): number[] {
  const rows = db
    .prepare(
      `SELECT m.id, m.status, m.manual, m.kickoff_at, m.home_score, m.away_score, m.result_by_admin, m.source_seen, m.source_status, m.source_home, m.source_away
         FROM matches m JOIN competitions c ON c.id = m.competition_id
        WHERE c.enabled = 1 AND m.hidden = 0 AND m.kickoff_at <= ?
        ORDER BY m.kickoff_at, m.id`,
    )
    .all(nowS) as unknown as (Parameters<typeof sourceDiffers>[0] & { id: number; status: MatchStatus; manual: number; kickoff_at: number })[];
  return rows.filter((m) => sourceDiffers(m) || displayStatus({ status: m.status, manual: m.manual === 1, kickoffAt: m.kickoff_at }, nowS) === 'awaiting').map((m) => m.id);
}

/** Kickoff and state of the provider's matches that could be playing now (the scheduler's 5 minutes). */
export const recentFetched = (db: Db, provider: string, nowS: number): { kickoffAt: number; status: MatchStatus }[] =>
  db
    .prepare(
      `SELECT m.kickoff_at AS kickoffAt, m.status FROM matches m JOIN competitions c ON c.id = m.competition_id
        WHERE m.provider = ? AND c.enabled = 1 AND m.kickoff_at BETWEEN ? AND ?`,
    )
    .all(provider, nowS - LIVE_CARRY_S, nowS + 3600) as { kickoffAt: number; status: MatchStatus }[];

// ------------------------------------------------------------------ the card
/**
 * GET /api/matches/today. `providers`: the providers that fetch on this server (football-data when
 * FOOTBALL_DATA_TOKEN is set); a provider with no enabled competition does not make the card stale.
 */
export function matchesToday(db: Db, nowS: number, providers: readonly string[]): MatchesToday {
  if (!matchesEnabled(db)) return { hidden: true, updatedAt: null, stale: false, matches: [] };
  const { from, to } = yemenDayRange(nowS);
  const rows = db
    .prepare(
      `SELECT m.id, m.provider, m.competition_id, c.name AS competition, m.home, m.away, m.home_full, m.away_full, m.kickoff_at, m.status, m.home_score, m.away_score,
              m.channel_override_id, m.manual, m.updated_at
         FROM matches m JOIN competitions c ON c.id = m.competition_id
        WHERE c.enabled = 1 AND m.hidden = 0 AND m.kickoff_at >= ? AND m.kickoff_at < ?
        ORDER BY m.kickoff_at, c.sort_order, c.id, m.id`,
    )
    .all(from - LIVE_CARRY_S, to) as unknown as Row[];
  const names = loadNames(db);
  const rules = (
    db.prepare('SELECT id, competition_id, channel_id, priority, active FROM match_rules').all() as { id: number; competition_id: number; channel_id: number; priority: number; active: number }[]
  ).map((r): MatchRule => ({ id: r.id, competitionId: r.competition_id, channelId: r.channel_id, priority: r.priority, active: r.active === 1 }));
  const visible = new Set((db.prepare('SELECT id FROM channels WHERE visible = 1').all() as { id: number }[]).map((r) => r.id));
  const usable = (id: number) => visible.has(id);
  const team = (s: string, full: string | null) => (s.trim() ? names.ar('team', s, full) : UNKNOWN_TEAM);

  const matches: TodayMatch[] = [];
  let newest: number | null = null;
  for (const r of rows) {
    const status = displayStatus({ status: r.status, manual: r.manual === 1, kickoffAt: r.kickoff_at }, nowS);
    if (!onTodayCard({ kickoffAt: r.kickoff_at, status }, nowS)) continue;
    if (r.manual === 1) newest = Math.max(newest ?? 0, r.updated_at);
    const scored = (status === 'live' || status === 'finished') && r.home_score !== null && r.away_score !== null;
    matches.push({
      id: r.id,
      competition: names.ar('competition', r.competition),
      home: team(r.home, r.home_full),
      away: team(r.away, r.away_full),
      kickoff: isoOf(r.kickoff_at),
      kickoffLocal: kickoffLocal(r.kickoff_at),
      status,
      score: scored ? { home: r.home_score as number, away: r.away_score as number } : null,
      channelId: shownChannel({ channelId: ruleChannel(rules, r.competition_id, usable), channelOverrideId: r.channel_override_id }, usable),
    });
  }
  let stale = false;
  for (const p of providers) {
    if (!enabledCodes(db, p).length) continue;
    const ok = providerState(db, p, nowS).lastOkAt;
    if (ok !== null) newest = Math.max(newest ?? 0, ok);
    if (ok === null || nowS - ok > STALE_AFTER_S) stale = true;
  }
  return { hidden: false, updatedAt: newest === null ? null : isoOf(newest), stale, matches };
}

/** The nightly clean-up's part (db/housekeeping.ts). */
export const deleteOldMatches = (db: Db, nowS: number): number =>
  Number(db.prepare('DELETE FROM matches WHERE kickoff_at < ?').run(nowS - MATCHES_KEEP_DAYS * 86_400).changes);
