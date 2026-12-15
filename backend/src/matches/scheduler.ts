// T100 — When the server fetches the matches (FR-402, R10): every 15 minutes, every 5 while a
// match of an enabled competition may be playing (from 5 minutes before its kickoff while the
// source still says "scheduled", and while it says "live"). One request gives all the enabled
// competitions, from yesterday to the seventh day (ق-16.1). A failed fetch changes nothing on the card: the last
// matches stay, with their time (stale after 45 minutes). The next try comes at the usual time.
//
// Fetching does not wait for the admin's switch (matches.enabled): he can set the competitions,
// names and channels before he shows the card (x4). With no enabled competition nothing is asked.
// Phones never reach the internet for this: they read GET /api/matches/today from the database.

import type { Db } from '../db/db.js';
import type { MatchProvider, MatchStatus } from './providers/types.js';
import { ProviderError } from './providers/types.js';
import { enabledCodes, recentFetched, recordFailure, saveFetched } from './store.js';
import { LIVE_CARRY_S, yemenDayRange } from './time.js';

export const NORMAL_MS = 15 * 60_000;
export const FAST_MS = 5 * 60_000;
/** The first fetch after start-up waits this long (the backend settles first). */
export const FIRST_MS = 10_000;

/** Could a match be playing now? Then the next fetch is in 5 minutes. */
export function pollFast(rows: readonly { kickoffAt: number; status: MatchStatus }[], nowS: number): boolean {
  return rows.some((m) => {
    if (nowS - m.kickoffAt >= LIVE_CARRY_S) return false;
    if (m.status === 'live') return true;
    return m.status === 'scheduled' && nowS >= m.kickoffAt - FAST_MS / 1000;
  });
}

/** Days asked for from today on, today included: what "التوقعات" offers (ق-16.1). */
export const DAYS_AHEAD = 7;

/** The days to ask for (ق-16.1): all of yesterday in Yemen, so a result the source gives late is
 *  still taken, to the end of the seventh day. The dates are UTC and a Yemen day starts at 21:00
 *  UTC the day before, so the first is two UTC dates back. The source leaves dateTo itself out
 *  (v4 release notes): it is the date after the last one wanted. Nine days apart, one request. */
export function fetchRange(nowS: number): { dateFrom: string; dateTo: string } {
  const { from } = yemenDayRange(nowS);
  const day = (s: number) => new Date(s * 1000).toISOString().slice(0, 10);
  return { dateFrom: day(from - 86_400), dateTo: day(from + (DAYS_AHEAD + 1) * 86_400) };
}

export interface RunResult {
  /** false: no enabled competition, nothing was asked. */
  asked: boolean;
  ok: boolean;
  saved: number;
  /** Matches left as we hold them: the source gave an older copy (ق-16.8). */
  kept: number;
  removed: number;
  /** Entries the source gave that could not be used (t1, unknown status, unasked competition). */
  skipped: number;
  error: string | null;
}

export interface MatchSchedulerOptions {
  db: Db;
  provider: MatchProvider;
  now?: () => number;
  log?: { info(msg: string): void; warn(msg: string): void };
}

export class MatchScheduler {
  private readonly o: MatchSchedulerOptions;
  private readonly now: () => number;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<RunResult> | null = null;
  private stopped = true;
  private failing = false;
  /** Said in the log already, while it stays the same: the entries left out, the older copies. */
  private saidLeft = new Set<string>();
  private saidKept = '';

  constructor(o: MatchSchedulerOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  start(): void {
    this.stopped = false;
    this.schedule(FIRST_MS);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** "Refresh now" from the admin (T101), and every timer: one fetch at a time. */
  refresh(): Promise<RunResult> {
    if (this.running) return this.running;
    this.running = this.run().finally(() => {
      this.running = null;
      if (!this.stopped) this.schedule(this.nextDelayMs());
    });
    return this.running;
  }

  nextDelayMs(): number {
    const nowS = Math.floor(this.now() / 1000);
    return pollFast(recentFetched(this.o.db, this.o.provider.id, nowS), nowS) ? FAST_MS : NORMAL_MS;
  }

  private schedule(ms: number): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.refresh(), ms);
    this.timer.unref?.();
  }

  private async run(): Promise<RunResult> {
    const { db, provider, log } = this.o;
    const codes = enabledCodes(db, provider.id);
    if (!codes.length) return { asked: false, ok: true, saved: 0, kept: 0, removed: 0, skipped: 0, error: null };
    const req = { codes, ...fetchRange(Math.floor(this.now() / 1000)) };
    try {
      const r = await provider.fetchMatches(req);
      const s = saveFetched(db, provider.id, req, r, Math.floor(this.now() / 1000));
      const skipped = r.skipped + s.skipped;
      if (this.failing) log?.info(`matches: ${provider.id} answers again`);
      this.failing = false;
      // once each while it lasts, not every 5 minutes (ق-16.13)
      for (const why of new Set(r.reasons)) if (!this.saidLeft.has(why)) log?.warn(`matches: left out, not deleted: ${why}`);
      this.saidLeft = new Set(r.reasons);
      const kept = s.keptList.join('; ');
      if (kept && kept !== this.saidKept) log?.warn(`matches: ${provider.id} gave an older copy of ${s.kept}, ours stays (${kept})`);
      this.saidKept = kept;
      if (s.removed) log?.info(`matches: ${s.removed} not given by ${provider.id} any more, deleted (${s.removedList.join('; ')})`);
      return { asked: true, ok: true, saved: s.saved, kept: s.kept, removed: s.removed, skipped, error: null };
    } catch (e) {
      const msg = e instanceof ProviderError ? e.message : `internal: ${e instanceof Error ? e.message : String(e)}`;
      try {
        recordFailure(db, provider.id, msg, Math.floor(this.now() / 1000));
      } catch {
        // the database itself failed: the log below still says why
      }
      if (!this.failing) log?.warn(`matches: ${provider.id} failed (${msg}); the last matches stay on the card`);
      this.failing = true;
      return { asked: true, ok: false, saved: 0, kept: 0, removed: 0, skipped: 0, error: msg };
    }
  }
}
