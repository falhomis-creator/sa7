// Refused /s/ and /dl/ requests, for the owner (FR-208, data-model.md "blocked_log").
//
// One row per day, address and reason, with a count: a download program that repeats a refused
// request thousands of times adds to a number instead of filling the disk. Counts are gathered in
// memory and written in one short transaction every few seconds, so a flood of refusals costs no
// database write per request (contract 5.2: the /s/ check stays under 20 ms). A crash loses at
// most the last few seconds of counts.

import type { Db } from '../db/db.js';
import { yemenClock } from '../jellyfin/schedule.js';

export type BlockedReason = 'blocked_agent' | 'bad_grant' | 'expired' | 'ip_mismatch' | 'maintenance' | 'not_found';

interface Pending {
  day: string;
  ip: string;
  reason: BlockedReason;
  count: number;
  first: number;
  last: number;
  userAgent: string | null;
  path: string | null;
}

const FLUSH_MS = 5_000;
/** Distinct (day, address, reason) waiting in memory before an early write. */
const MAX_PENDING = 5_000;
const CLIP = 200;

/** "/s/<grant>/فيلم.mkv" -> "/s/…/فيلم.mkv": the log never keeps a usable grant (data-model.md). */
export function pathWithoutGrant(url: string): string {
  const p = url.split('?')[0] ?? '';
  return p.replace(/^\/(s|dl)\/[^/]*/, '/$1/…').slice(0, CLIP);
}

export class BlockedLog {
  private readonly db: Db;
  private readonly now: () => number;
  private readonly pending = new Map<string, Pending>();
  private timer: NodeJS.Timeout | null = null;

  constructor(db: Db, o: { now?: () => number; autoFlush?: boolean } = {}) {
    this.db = db;
    this.now = o.now ?? Date.now;
    if (o.autoFlush !== false) {
      this.timer = setInterval(() => this.flush(), FLUSH_MS);
      this.timer.unref();
    }
  }

  add(ip: string, reason: BlockedReason, userAgent: string | undefined, url: string): void {
    const ms = this.now();
    const at = Math.floor(ms / 1000);
    const day = yemenClock(ms).day;
    const key = `${day}|${ip}|${reason}`;
    const p = this.pending.get(key);
    const ua = userAgent ? userAgent.slice(0, CLIP) : null;
    const path = pathWithoutGrant(url);
    if (p) {
      p.count++;
      p.last = at;
      p.userAgent = ua;
      p.path = path;
    } else {
      this.pending.set(key, { day, ip, reason, count: 1, first: at, last: at, userAgent: ua, path });
      if (this.pending.size >= MAX_PENDING) this.flush();
    }
  }

  /** Writes what is waiting. Never throws: a failed write must not break video. */
  flush(): number {
    if (this.pending.size === 0) return 0;
    const rows = [...this.pending.values()];
    this.pending.clear();
    try {
      const st = this.db.prepare(
        `INSERT INTO blocked_log (day, ip, reason, count, first_at, last_at, user_agent, sample_path)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (day, ip, reason) DO UPDATE SET
           count = count + excluded.count, last_at = excluded.last_at,
           user_agent = excluded.user_agent, sample_path = excluded.sample_path`,
      );
      this.db.tx(() => {
        for (const r of rows) st.run(r.day, r.ip, r.reason, r.count, r.first, r.last, r.userAgent, r.path);
      });
      return rows.length;
    } catch {
      return 0;
    }
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.flush();
  }
}
