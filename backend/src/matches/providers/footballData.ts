// T100 — football-data.org (R10): the European competitions (CL, PL, PD, SA) on the free plan,
// 10 requests a minute; the scheduler makes one every 5 or 15 minutes.
//   GET https://api.football-data.org/v4/matches?competitions=CL,PL&dateFrom=…&dateTo=…
//   header X-Auth-Token: FOOTBALL_DATA_TOKEN from .env
// Docs: https://docs.football-data.org/general/v4/ (match resource, "Dealing with scores").
// dateTo itself is left out of the answer (the v4 release notes, "General": dateTo=2022-02-02 gives
// the matches until the 1st): the scheduler's fetchRange counts on it (ق-16.1).

import { z } from 'zod';
import { parseUtc } from '../time.js';
import { ProviderError, type FetchRequest, type FetchResult, type MatchProvider, type MatchStatus, type ProviderMatch } from './types.js';

export const FOOTBALL_DATA = 'football-data';
export const FOOTBALL_DATA_URL = 'https://api.football-data.org/v4';
const TIMEOUT_MS = 15_000;

/** The source's states (lookup tables, "status") -> the card's. Anything else is left out. */
const STATUS: Record<string, MatchStatus> = {
  SCHEDULED: 'scheduled',
  TIMED: 'scheduled',
  IN_PLAY: 'live',
  PAUSED: 'live', // half time
  EXTRA_TIME: 'live',
  PENALTY_SHOOTOUT: 'live',
  LIVE: 'live',
  FINISHED: 'finished',
  AWARDED: 'finished',
  POSTPONED: 'postponed',
  SUSPENDED: 'postponed',
  CANCELLED: 'cancelled',
};

const goals = z.number().int().min(0).nullable().optional();
// v4 writes home/away; its own example of a shootout still shows the older homeTeam/awayTeam
const pair = z.object({ home: goals, away: goals, homeTeam: goals, awayTeam: goals }).nullable().optional();
const team = z.object({ name: z.string().nullable().optional(), shortName: z.string().nullable().optional() }).nullable().optional();
const item = z.object({
  id: z.number().int(),
  utcDate: z.string(),
  status: z.string(),
  lastUpdated: z.string().nullable().optional(),
  competition: z.object({ code: z.string().min(1) }),
  homeTeam: team,
  awayTeam: team,
  score: z.object({ fullTime: pair, penalties: pair }).nullable().optional(),
});
const answer = z.object({ matches: z.array(z.unknown()) });

type Pair = z.infer<typeof pair>;
const side = (p: Pair, s: 'home' | 'away'): number | null => p?.[s] ?? p?.[s === 'home' ? 'homeTeam' : 'awayTeam'] ?? null;
/** The short name ("Real Madrid", "Man City") where there is one (an empty one is none). */
const nameOf = (t: z.infer<typeof team>): string => (t?.shortName ?? '').trim() || (t?.name ?? '').trim();
/** The long name ("Manchester City FC") where it says more than the short one (q-10.3), or ''. */
const fullOf = (t: z.infer<typeof team>): string => {
  const full = (t?.name ?? '').trim();
  return full === nameOf(t) ? '' : full;
};

/** The id of an entry that could not be read, where it has one. */
export function idOf(raw: unknown): string | null {
  const id = raw && typeof raw === 'object' ? (raw as { id?: unknown }).id : undefined;
  return Number.isInteger(id) ? String(id) : null;
}

/** One entry of the answer, or why it is left out: enough to find the match by (ق-16.7). */
export function toMatch(raw: unknown): ProviderMatch | string {
  const p = item.safeParse(raw);
  if (!p.success) return `match ${idOf(raw) ?? '?'}: unexpected shape (${p.error.issues[0]?.path.join('.') || 'not an object'})`;
  const m = p.data;
  const who = `match ${m.id} (${m.competition.code}, ${nameOf(m.homeTeam) || '?'} - ${nameOf(m.awayTeam) || '?'}, ${m.utcDate.slice(0, 30)})`;
  const status = STATUS[m.status];
  if (!status) return `${who}: unknown status "${m.status.slice(0, 40)}"`;
  const kickoffAt = parseUtc(m.utcDate);
  if (kickoffAt === null) return `${who}: time without a zone or not a date`; // t1
  const updatedAt = parseUtc(m.lastUpdated ?? '');
  let home = side(m.score?.fullTime, 'home');
  let away = side(m.score?.fullTime, 'away');
  // fullTime counts the shootout goals (7-6 for a 1-1 won 6-5 on penalties): the card shows the match
  const ph = side(m.score?.penalties, 'home');
  const pa = side(m.score?.penalties, 'away');
  if (home !== null && away !== null && ph !== null && pa !== null) {
    home = Math.max(0, home - ph);
    away = Math.max(0, away - pa);
  }
  const scored = status === 'live' || status === 'finished';
  const homeFull = fullOf(m.homeTeam);
  const awayFull = fullOf(m.awayTeam);
  return {
    providerMatchId: String(m.id),
    competitionCode: m.competition.code,
    home: nameOf(m.homeTeam),
    away: nameOf(m.awayTeam),
    ...(homeFull ? { homeFull } : {}),
    ...(awayFull ? { awayFull } : {}),
    kickoffAt,
    status,
    homeScore: scored ? home : null,
    awayScore: scored ? away : null,
    ...(updatedAt !== null ? { updatedAt } : {}),
  };
}

export interface FootballDataOptions {
  token: string;
  baseUrl?: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
}

export class FootballDataProvider implements MatchProvider {
  readonly id = FOOTBALL_DATA;
  private readonly o: FootballDataOptions;

  constructor(o: FootballDataOptions) {
    this.o = o;
  }

  async fetchMatches(r: FetchRequest): Promise<FetchResult> {
    const url = new URL(`${this.o.baseUrl ?? FOOTBALL_DATA_URL}/matches`);
    url.searchParams.set('competitions', r.codes.join(','));
    url.searchParams.set('dateFrom', r.dateFrom);
    url.searchParams.set('dateTo', r.dateTo);
    let res: Response;
    try {
      res = await (this.o.fetch ?? fetch)(url, { headers: { 'X-Auth-Token': this.o.token, Accept: 'application/json' }, signal: AbortSignal.timeout(this.o.timeoutMs ?? TIMEOUT_MS) });
    } catch (e) {
      const name = e instanceof Error ? e.name : '';
      throw new ProviderError(name === 'TimeoutError' || name === 'AbortError' ? 'no answer (timeout)' : 'no connection to football-data.org');
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      const why: Record<number, string> = { 400: 'request refused', 403: 'token refused, or a competition not in the plan', 429: 'too many requests' };
      throw new ProviderError(`HTTP ${res.status}${why[res.status] ? `: ${why[res.status]}` : ''}`);
    }
    let body: unknown;
    try {
      body = await res.json();
    } catch {
      throw new ProviderError('the answer is not JSON');
    }
    const a = answer.safeParse(body);
    if (!a.success) throw new ProviderError('the answer has no matches list');
    const skippedIds: (string | null)[] = [];
    const out: FetchResult = { matches: [], skipped: 0, reasons: [], skippedIds };
    for (const raw of a.data.matches) {
      const m = toMatch(raw);
      if (typeof m !== 'string') out.matches.push(m);
      else {
        out.skipped++;
        out.reasons.push(m);
        skippedIds.push(idOf(raw));
      }
    }
    return out;
  }
}
