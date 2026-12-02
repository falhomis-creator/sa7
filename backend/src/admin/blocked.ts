// T074 — "المحاولات المرفوضة" (FR-208; contract 6.5; data-model.md "blocked_log").
//
//   GET /api/admin/blocked?days=7[&reason=blocked_agent]
//     items     one row per day, address and reason: count, last time, last User-Agent, last path
//               (without the grant: stream/blocked.ts; shown decoded), newest first, at most 500
//     totals    refusals per reason over the days asked
//     addresses the 20 addresses refused most, with their reasons: who to look at in the network
// Days are Yemen days (blocked_log.day). What waits in memory (stream/blocked.ts writes every
// 5 seconds) is written first, so the screen shows the refusals of the last seconds too.
// The nightly clean-up keeps 30 days (db/housekeeping.ts).

import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/db.js';
import { yemenClock } from '../jellyfin/schedule.js';
import { AppError } from '../lib/errors.js';
import type { BlockedReason } from '../stream/blocked.js';

export const REASONS: readonly BlockedReason[] = ['blocked_agent', 'bad_grant', 'expired', 'ip_mismatch', 'maintenance', 'not_found'];
export const MAX_ITEMS = 500;
export const MAX_DAYS = 31;

export interface BlockedDeps {
  db: Db;
  now?: () => number;
  /** Writes what the stream routes still hold in memory. */
  flush?: () => void;
}

interface Row {
  day: string;
  ip: string;
  reason: BlockedReason;
  count: number;
  first_at: number;
  last_at: number;
  user_agent: string | null;
  sample_path: string | null;
}
const iso = (s: number) => new Date(Number(s) * 1000).toISOString();
/** "/s/…/%D9%81..." -> "/s/…/ف...", for reading; left as it is if it does not decode. */
export function readablePath(p: string | null): string | null {
  if (p === null) return null;
  try {
    return decodeURIComponent(p);
  } catch {
    return p;
  }
}

/** The first Yemen day of the last `days` days, today included. */
export function firstDay(nowMs: number, days: number): string {
  return yemenClock(nowMs - (days - 1) * 86_400_000).day;
}

export function adminBlockedRoutes(app: FastifyInstance, d: BlockedDeps): void {
  const now = d.now ?? Date.now;

  app.get<{ Querystring: { days?: string; reason?: string } }>('/api/admin/blocked', async (req) => {
    const rawDays = req.query.days ?? '7';
    if (!/^\d{1,2}$/.test(rawDays) || Number(rawDays) < 1 || Number(rawDays) > MAX_DAYS) throw new AppError('BAD_REQUEST', { message: `days من 1 إلى ${MAX_DAYS}.` });
    const reason = req.query.reason;
    if (reason !== undefined && !(REASONS as readonly string[]).includes(reason)) throw new AppError('BAD_REQUEST', { message: 'سبب غير معروف.' });
    d.flush?.();

    const from = firstDay(now(), Number(rawDays));
    const where = `day >= ?${reason ? ' AND reason = ?' : ''}`;
    const args = reason ? [from, reason] : [from];
    const items = d.db
      .prepare(`SELECT day, ip, reason, count, first_at, last_at, user_agent, sample_path FROM blocked_log WHERE ${where} ORDER BY last_at DESC, id DESC LIMIT ${MAX_ITEMS}`)
      .all(...args) as unknown as Row[];
    const totals = Object.fromEntries(REASONS.map((r) => [r, 0])) as Record<BlockedReason, number>;
    for (const t of d.db.prepare('SELECT reason, sum(count) AS n FROM blocked_log WHERE day >= ? GROUP BY reason').all(from) as { reason: BlockedReason; n: number }[]) {
      totals[t.reason] = Number(t.n);
    }
    const addresses = (
      d.db
        .prepare(
          `SELECT ip, sum(count) AS n, max(last_at) AS last, group_concat(DISTINCT reason) AS reasons
           FROM blocked_log WHERE ${where} GROUP BY ip ORDER BY n DESC, last DESC LIMIT 20`,
        )
        .all(...args) as { ip: string; n: number; last: number; reasons: string }[]
    ).map((a) => ({ ip: a.ip, count: Number(a.n), lastAt: iso(a.last), reasons: a.reasons.split(',').sort() }));

    return {
      from,
      items: items.map((r) => ({
        day: r.day,
        ip: r.ip,
        reason: r.reason,
        count: Number(r.count),
        firstAt: iso(r.first_at),
        lastAt: iso(r.last_at),
        userAgent: r.user_agent,
        samplePath: readablePath(r.sample_path),
      })),
      totals,
      addresses,
    };
  });
}
