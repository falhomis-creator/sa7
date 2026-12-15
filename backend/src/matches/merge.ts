// T140 (ق-16.2, ق-16.8, ق-16.9) — Is what the source says now newer than what we hold?
// football-data.org answers at times from an old copy: on 2026-12-15 five finished matches came
// with their scores at 15:30 and as "TIMED", with yesterday's lastUpdated, at 15:38. An old copy
// is left whole (state, score, kickoff). Pure; store.ts writes what comes out of it.

import type { MatchStatus } from './providers/types.js';

/** What the source said of one match. */
export interface SourceView {
  kickoffAt: number;
  status: MatchStatus;
  homeScore: number | null;
  awayScore: number | null;
  /** The source's lastUpdated, UTC seconds; null when it gave none (or before migration 022). */
  updatedAt: number | null;
}

/** A match only moves forward: to come, playing, over. The other states have no place in it. */
const RANK: Partial<Record<MatchStatus, number>> = { scheduled: 0, live: 1, finished: 2 };

/** What we hold from now on, or null: ours is the newer one and nothing of `next` is written. */
export function newerView(ours: SourceView, next: SourceView, nowS: number): SourceView | null {
  const dated = ours.updatedAt !== null && next.updatedAt !== null;
  if (dated && (next.updatedAt as number) < (ours.updatedAt as number)) return null;
  const was = RANK[ours.status];
  const is = RANK[next.status];
  if (was !== undefined && is !== undefined && is < was) {
    // back to "not started": only for a new time that is still to come (played again)
    if (next.status === 'scheduled') {
      if (next.kickoffAt === ours.kickoffAt || next.kickoffAt <= nowS) return null;
    } else if (!dated || next.updatedAt === ours.updatedAt) return null; // over, then playing: a correction, when it is newer
  }
  // the same state without its score does not wipe the score we hold
  const bare = next.status === ours.status && (next.homeScore === null || next.awayScore === null);
  return bare ? { ...next, homeScore: ours.homeScore, awayScore: ours.awayScore } : next;
}
