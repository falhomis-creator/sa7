// T100 — The matches in the database (data-model.md "004_matches"): what a fetch writes, what the
// card reads. The database is the cache of FR-402: when the server loses the internet the last
// fetched matches stay on the card, with their "last update" time and stale = true.

import type { Db } from '../db/db.js';
import { NameMap, type NameKind } from './names.js';
import type { FetchRequest, FetchResult, MatchStatus } from './providers/types.js';
import { ruleChannel, shownChannel, type MatchRule } from './rules.js';
import { kickoffLocal, LIVE_CARRY_S, onTodayCard, yemenDay, yemenDayRange } from './time.js';

/** Past this without a good fetch the card says its matches may be old (three missed fetches). */
export const STALE_AFTER_S = 45 * 60;
/** A manual match left "scheduled" is shown live this long from its kickoff, then finished (x6). */
export const MANUAL_PLAY_S = 2 * 3600;
/** Shown for a team the source does not know yet (a draw still to come). */
export const UNKNOWN_TEAM = 'لم يُحدَّد';
/** Matches older than this are deleted by the nightly clean-up. */
export const MATCHES_KEEP_DAYS = 7;

export interface TodayMatch {
  id: number;
  competition: string;
  home: string;
  away: string;
  kickoff: string;
  kickoffLocal: string;
  status: MatchStatus;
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

/** What the card shows for a manual match: "scheduled" turns live at kickoff and finished after
 *  MANUAL_PLAY_S, unless the admin set its state himself (x6). A fetched match is as fetched. */
export function displayStatus(m: { status: MatchStatus; manual: boolean; kickoffAt: number }, nowS: number): MatchStatus {
  if (!m.manual || m.status !== 'scheduled' || nowS < m.kickoffAt) return m.status;
  return nowS < m.kickoffAt + MANUAL_PLAY_S ? 'live' : 'finished';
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

// ------------------------------------------------------------------ a good fetch
export interface SaveResult {
  saved: number;
  removed: number;
  /** Matches of a competition that was not asked for. */
  skipped: number;
}

/**
 * One good fetch, in one transaction: every match is written (the admin's channel and hidden
 * columns are left as they are), and a match of the asked competitions on today's Yemen day that
 * the source no longer gives is deleted (moved to another day, x5). Only today: a match moved inside
 * the asked days is written again on its new day, under the same id. Then provider_state.last_ok_at.
 */
export function saveFetched(db: Db, provider: string, req: FetchRequest, r: FetchResult, nowS: number): SaveResult {
  const out: SaveResult = { saved: 0, removed: 0, skipped: 0 };
  db.tx(() => {
    const comps = new Map<string, number>();
    for (const code of req.codes) {
      const c = db.prepare('SELECT id FROM competitions WHERE provider = ? AND provider_code = ?').get(provider, code) as { id: number } | undefined;
      if (c) comps.set(code, c.id);
    }
    const upsert = db.prepare(`INSERT INTO matches (provider, provider_match_id, competition_id, home, away, home_full, away_full, kickoff_at, status, home_score, away_score, fetched_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (provider, provider_match_id) DO UPDATE SET
        competition_id = excluded.competition_id, home = excluded.home, away = excluded.away, home_full = excluded.home_full, away_full = excluded.away_full, kickoff_at = excluded.kickoff_at,
        status = excluded.status, home_score = excluded.home_score, away_score = excluded.away_score,
        fetched_at = excluded.fetched_at, updated_at = excluded.updated_at`);
    const kept: string[] = [];
    for (const m of r.matches) {
      const comp = comps.get(m.competitionCode);
      if (comp === undefined) {
        out.skipped++;
        continue;
      }
      upsert.run(provider, m.providerMatchId, comp, m.home, m.away, m.homeFull ?? null, m.awayFull ?? null, m.kickoffAt, m.status, m.homeScore, m.awayScore, nowS, nowS);
      kept.push(m.providerMatchId);
      out.saved++;
    }
    if (comps.size) {
      const { from, to } = yemenDayRange(nowS);
      out.removed = Number(
        db
          .prepare(
            `DELETE FROM matches WHERE provider = ? AND kickoff_at >= ? AND kickoff_at < ?
               AND competition_id IN (SELECT value FROM json_each(?)) AND provider_match_id NOT IN (SELECT value FROM json_each(?))`,
          )
          .run(provider, from, to, JSON.stringify([...comps.values()]), JSON.stringify(kept)).changes,
      );
    }
    db.prepare(COUNT_REQUEST).run(provider, yemenDay(nowS));
    db.prepare('UPDATE provider_state SET last_ok_at = ? WHERE provider = ?').run(nowS, provider);
  });
  return out;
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
