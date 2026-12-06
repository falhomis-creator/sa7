// T104 — Viewing events (FR-801, FR-803; data-model.md, "005_stats"; contract 3.9 and 3.12).
//
// What "most watched today" (T105), "suggest me an evening" (T107) and the statistics (T113) read.
//   view_events  one row when POST /api/play answers 200: the title (a series, not its episode:
//                one work, FR-801), the episode, the title's section, the address disguised
//                (lib/clientHash.ts), the device the browser declared and the route chosen.
//   live_views   one row when a live channel starts playing (POST /api/events/view): nothing is
//                asked from the backend to play a channel, so the page says so itself.
// Once per (address, title) or (address, channel) every 30 minutes: seeking, a new grant after a 403,
// another audio track or the next episode is not a new viewing. Rows older than 30 days go in the
// nightly clean-up (db/housekeeping.ts). Recording never stands in the way of playing.
//   title_views  (decision ق-09) how many viewings each title had and when the last one was, with
//                no address and no device: it is not cleaned with the rows above, so "nobody has
//                watched this for a year" can be said a year from now.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import { deviceOf, type Device } from '../community/reports.js';
import type { ClientHasher } from '../lib/clientHash.js';
import { clientKey } from '../lib/clientKey.js';
import { AppError } from '../lib/errors.js';
import { RateLimiter } from '../lib/rateLimit.js';
import { maintenanceError, type StreamPolicy } from '../stream/authorize.js';

export type Route = 'a' | 'b' | 'c';

/** One viewing per address and title (or channel) in this many seconds. */
export const VIEW_GAP_S = 30 * 60;
/** FR-803: kept this many days. */
export const VIEWS_KEEP_DAYS = 30;

export interface TitleView {
  /** The film, clip, song or series: what is counted. */
  titleJf: string;
  /** The episode played, for a series. */
  episodeJf: string | null;
  /** clientHasher(address). */
  client: string;
  device: Device;
  route: Route;
  nowS: number;
}

/** Writes the viewing unless the same address started the same title less than 30 minutes ago. True when written. */
export function recordView(db: Db, v: TitleView): boolean {
  const r = db
    .prepare(
      `INSERT INTO view_events (title_jf_id, episode_jf_id, section_id, client_hash, device, route, started_at)
       SELECT ?, ?, (SELECT section_id FROM titles WHERE jf_id = ?), ?, ?, ?, ?
       WHERE NOT EXISTS (SELECT 1 FROM view_events WHERE title_jf_id = ? AND client_hash = ? AND started_at > ?)`,
    )
    .run(v.titleJf, v.episodeJf, v.titleJf, v.client, v.device, v.route, v.nowS, v.titleJf, v.client, v.nowS - VIEW_GAP_S);
  if (Number(r.changes) === 0) return false;
  // ق-09: the count that stays after the 30 days
  db.prepare(
    `INSERT INTO title_views (title_jf_id, views, first_at, last_at) VALUES (?, 1, ?, ?)
     ON CONFLICT (title_jf_id) DO UPDATE SET views = views + 1, first_at = min(first_at, excluded.first_at), last_at = max(last_at, excluded.last_at)`,
  ).run(v.titleJf, v.nowS, v.nowS);
  return true;
}

export interface LiveView {
  channelId: number;
  client: string;
  device: Device;
  nowS: number;
}

/** The same for a live channel; a channel that is not shown to subscribers is not counted. True when written. */
export function recordLiveView(db: Db, v: LiveView): boolean {
  const r = db
    .prepare(
      `INSERT INTO live_views (channel_id, client_hash, device, started_at)
       SELECT ?, ?, ?, ?
       WHERE EXISTS (SELECT 1 FROM channels WHERE id = ? AND visible = 1)
         AND NOT EXISTS (SELECT 1 FROM live_views WHERE channel_id = ? AND client_hash = ? AND started_at > ?)`,
    )
    .run(v.channelId, v.client, v.device, v.nowS, v.channelId, v.channelId, v.client, v.nowS - VIEW_GAP_S);
  return Number(r.changes) > 0;
}

/** The nightly clean-up: viewings of both kinds older than 30 days. The number of rows removed. */
export function deleteOldViews(db: Db, nowS: number): number {
  const cutoff = nowS - VIEWS_KEEP_DAYS * 86_400;
  return (
    Number(db.prepare('DELETE FROM view_events WHERE started_at < ?').run(cutoff).changes) +
    Number(db.prepare('DELETE FROM live_views WHERE started_at < ?').run(cutoff).changes)
  );
}

// ---- POST /api/events/view (contract 3.12) ----

const eventSchema = z.object({
  kind: z.literal('live'),
  channelId: z.number().int().min(1).max(2_147_483_647),
});

export interface ViewEventDeps {
  db: Db;
  policy: () => StreamPolicy;
  hash: ClientHasher;
  /** Milliseconds; injected by the tests. */
  now?: () => number;
  /** contract 1.6: 300 a minute per address. */
  limiter?: RateLimiter;
}

export function viewEventRoutes(app: FastifyInstance, d: ViewEventDeps): void {
  const now = d.now ?? Date.now;
  const limiter = d.limiter ?? new RateLimiter(300, { now });

  app.post('/api/events/view', async (req, reply) => {
    const ip = clientKey(req);
    const lim = limiter.hit(ip);
    if (!lim.ok) {
      reply.header('Retry-After', String(lim.retryAfterS));
      throw new AppError('RATE_LIMITED');
    }
    // the channels close in maintenance only when the owner closed them too (contract 1.7)
    const p = d.policy();
    if (p.maintenance && p.liveExempt === false) throw maintenanceError(p);

    let body: unknown = req.body ?? {};
    if (typeof body === 'string') {
      try {
        body = JSON.parse(body);
      } catch {
        body = null;
      }
    }
    const parsed = eventSchema.safeParse(body);
    if (!parsed.success) {
      throw new AppError('VALIDATION', { details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    }
    try {
      recordLiveView(d.db, {
        channelId: parsed.data.channelId,
        client: d.hash(ip),
        device: deviceOf(req.headers['user-agent']),
        nowS: Math.floor(now() / 1000),
      });
    } catch (err) {
      req.log.warn({ err }, 'live viewing not recorded');
    }
    // the same answer whether it was counted or not: the page has nothing to do with it
    return reply.code(204).send();
  });
}
