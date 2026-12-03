// T105 — "الأكثر مشاهدة في الشبكة اليوم" (FR-801, FR-802; data-model.md, "005_stats"; contract 3.12).
//
// The works the most different addresses started in the last 24 hours, read from view_events
// (stats/views.ts). A series is one work whatever the episode. Counted in devices, never in
// events: one viewer watching for hours writes several events (decision d2).
//   - a work enters only when at least trending.min_devices different addresses watched it: what
//     one subscriber chose is not "the most watched", and is nobody else's business
//   - the row appears only with TRENDING_MIN_TITLES such works; under that the answer is empty
//   - sections the owner left out (sections.trending_excluded) and works a subscriber cannot see
//     (catalog/visibility.ts) are not in it; both are read as they are now, not as they were when
//     the viewing was written
// Asked by the row itself and never stored (no-store, as every /api answer without its own rule): the home page's own answer
// is kept by its ETag, which does not move with viewings (the reason of decision x8 for matches).

import type { FastifyInstance } from 'fastify';
import { readNewDays } from '../catalog/badges.js';
import { card, CARD_COLUMNS, type CardRow, type TitleCard } from '../catalog/routes.js';
import { VISIBLE_JOINS, VISIBLE_SQL } from '../catalog/visibility.js';
import type { Db } from '../db/db.js';
import { clientKey } from '../lib/clientKey.js';
import { AppError } from '../lib/errors.js';
import { RateLimiter } from '../lib/rateLimit.js';
import { isIntIn, readSetting } from '../settings/read.js';
import { maintenanceError, type StreamPolicy } from '../stream/authorize.js';

/** "Today": the last 24 hours, whatever the hour. */
export const TRENDING_WINDOW_S = 24 * 3600;
/** The row is this long at most. */
export const TRENDING_MAX = 10;
/** Fewer works than this is not a row. */
export const TRENDING_MIN_TITLES = 3;

export interface TrendingItem extends TitleCard {
  /** Different addresses that started it in the window. */
  devices: number;
}

export const minDevices = (db: Db): number => readSetting(db, 'trending.min_devices', 3, isIntIn(1, 50));

/** The row, the most watched first (then the most recently watched); empty under the minimum. */
export function trending(db: Db, nowS: number): TrendingItem[] {
  const rows = db
    .prepare(
      `SELECT ${CARD_COLUMNS}, COUNT(DISTINCT v.client_hash) AS devices, MAX(v.started_at) AS last_at
       FROM view_events v JOIN titles t ON t.jf_id = v.title_jf_id ${VISIBLE_JOINS}
       WHERE v.started_at > ? AND s.trending_excluded = 0 AND ${VISIBLE_SQL}
       GROUP BY t.id HAVING devices >= ?
       ORDER BY devices DESC, last_at DESC, t.id DESC LIMIT ?`,
    )
    .all(nowS - TRENDING_WINDOW_S, nowS, minDevices(db), TRENDING_MAX) as unknown as (CardRow & { devices: number })[];
  if (rows.length < TRENDING_MIN_TITLES) return [];
  const newDays = readNewDays(db);
  return rows.map((r) => ({ ...card(r, nowS, newDays), devices: Number(r.devices) }));
}

export interface TrendingDeps {
  db: Db;
  policy: () => StreamPolicy;
  /** Milliseconds; injected by the tests. */
  now?: () => number;
  /** contract 1.6: 300 a minute per address. */
  limiter?: RateLimiter;
}

export function trendingRoutes(app: FastifyInstance, d: TrendingDeps): void {
  const now = d.now ?? Date.now;
  const limiter = d.limiter ?? new RateLimiter(300, { now });

  app.get('/api/trending', async (req, reply) => {
    const lim = limiter.hit(clientKey(req));
    if (!lim.ok) {
      reply.header('Retry-After', String(lim.retryAfterS));
      throw new AppError('RATE_LIMITED');
    }
    const p = d.policy();
    if (p.maintenance) throw maintenanceError(p);
    return { items: trending(d.db, Math.floor(now() / 1000)) };
  });
}
