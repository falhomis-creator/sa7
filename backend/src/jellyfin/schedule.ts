// T025 — When the catalogue sync runs (FR-005, data-model.md "sync_runs"):
//   - at start-up: a full run if the last good full run is older than 24 hours, else incremental;
//   - every sync.interval_min minutes (default 15): incremental;
//   - every night at sync.nightly_at, Yemen time (default 04:00): full.
// A tick every minute decides; a tick that finds a run going does nothing. Settings are read at
// every tick, so a change in /admin applies without a restart.
// The nightly database clean-up (db/housekeeping.ts, T060) runs at start-up and after each
// nightly run, however that run ended. After it, on nightly runs only, afterNightly: the look for
// NAS folders no library holds (nas/watch.ts, decision ق-02).

import type { Db } from '../db/db.js';
import { isClockTime, isIntIn, readSetting } from '../settings/read.js';
import type { CatalogSync, RunKind, RunSource } from './sync.js';

/** Yemen is UTC+3 all year (no daylight saving). */
const YEMEN_OFFSET_MS = 3 * 3600_000;
const DAY_S = 86_400;

export interface ScheduleState {
  lastIncrementalAt: number | null;
  /** Yemen date (YYYY-MM-DD) of the last nightly run, or of start-up if it was already past the hour. */
  lastNightlyDay: string | null;
}

export interface ScheduleSettings {
  intervalMin: number;
  nightlyAt: string;
}

export function yemenClock(nowMs: number): { day: string; minutes: number } {
  const d = new Date(nowMs + YEMEN_OFFSET_MS);
  return { day: d.toISOString().slice(0, 10), minutes: d.getUTCHours() * 60 + d.getUTCMinutes() };
}

const minutesOf = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** What should run now, if anything. Pure: the scheduler and the tests both use it. */
export function dueRun(nowMs: number, s: ScheduleState, cfg: ScheduleSettings): { kind: RunKind; source: RunSource } | null {
  const { day, minutes } = yemenClock(nowMs);
  if (minutes >= minutesOf(cfg.nightlyAt) && s.lastNightlyDay !== day) return { kind: 'full', source: 'nightly' };
  if (s.lastIncrementalAt === null || nowMs - s.lastIncrementalAt >= cfg.intervalMin * 60_000) return { kind: 'incremental', source: 'timer' };
  return null;
}

/** The start-up run: full if the last good full run is missing or older than a day. */
export function bootRun(nowMs: number, lastFullAtS: number | null): RunKind {
  return lastFullAtS === null || nowMs / 1000 - lastFullAtS > DAY_S ? 'full' : 'incremental';
}

export class SyncScheduler {
  private timer: NodeJS.Timeout | null = null;
  private readonly state: ScheduleState = { lastIncrementalAt: null, lastNightlyDay: null };
  private readonly sync: CatalogSync;
  private readonly db: Db;
  private readonly now: () => number;
  private readonly tickMs: number;
  private readonly housekeeping: () => void;
  private readonly afterNightly: () => void;

  constructor(sync: CatalogSync, db: Db, o: { now?: () => number; tickMs?: number; housekeeping?: () => void; afterNightly?: () => void } = {}) {
    this.sync = sync;
    this.db = db;
    this.now = o.now ?? Date.now;
    this.tickMs = o.tickMs ?? 60_000;
    this.housekeeping = o.housekeeping ?? (() => undefined);
    this.afterNightly = o.afterNightly ?? (() => undefined);
  }

  settings(): ScheduleSettings {
    return {
      intervalMin: readSetting(this.db, 'sync.interval_min', 15, isIntIn(5, 120)),
      nightlyAt: readSetting(this.db, 'sync.nightly_at', '04:00', isClockTime),
    };
  }

  /** Starts the start-up run and the minute tick. */
  start(): void {
    const now = this.now();
    const { day, minutes } = yemenClock(now);
    // Started after tonight's hour: the boot run covers today, the next nightly run is tomorrow.
    if (minutes >= minutesOf(this.settings().nightlyAt)) this.state.lastNightlyDay = day;
    this.housekeeping();
    const kind = bootRun(now, this.sync.lastFullAt());
    if (this.sync.start(kind, { source: 'boot' })) this.state.lastIncrementalAt = now;
    this.timer = setInterval(() => this.tick(), this.tickMs);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One decision; returns what was started, for the tests. */
  tick(): { kind: RunKind; source: RunSource } | null {
    if (this.sync.running) return null;
    const now = this.now();
    const next = dueRun(now, this.state, this.settings());
    const run = next ? this.sync.start(next.kind, { source: next.source }) : null;
    if (!next || !run) return null;
    this.state.lastIncrementalAt = now;
    if (next.source === 'nightly') {
      this.state.lastNightlyDay = yemenClock(now).day;
      // done never rejects (sync.ts), and neither of the two throws (housekeeping.ts; server.ts).
      // After the clean-up: the look at the NAS folders (decision ق-02).
      void run.done.then(() => {
        this.housekeeping();
        this.afterNightly();
      });
    }
    return next;
  }
}
