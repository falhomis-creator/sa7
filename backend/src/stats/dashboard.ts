// T113 — The statistics page of /admin (FR-009; contract 6.7 "لوحة الإحصاءات", decisions ن1–ن8).
//
//   GET /api/admin/stats?range=today|7d|30d
//     now             playing and downloading at this moment (stats/now.ts), whatever the range
//     viewers         devices that played a work, opened a live channel, and both together
//     devices         android / ios / desktop / other, over works and live channels
//     routes          devices per playing route (a: in the portal, b: in the portal converted, c: VLC)
//     routesByDevice  the same for each kind of device
//     topIncompatible the 20 works watched by most devices among those not playing in every browser
//     live            devices per live channel
//     connRejected    429s of nginx's connection limit (stats/nginxLog.ts)
// Everything is counted in devices (different client_hash), never in events (decision d2). The
// ranges are Yemen days, like "المحاولات المرفوضة" (decision ن3). Asked every 15 seconds by the page,
// and computed each time: the viewings of 30 days are a few thousand rows on their own index.

import type { FastifyInstance } from 'fastify';
import { firstDay } from '../admin/blocked.js';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import type { Activity } from './now.js';
import type { AccessLog, RejectionSum } from './nginxLog.js';

export const RANGES = { today: 1, '7d': 7, '30d': 30 } as const;
export type Range = keyof typeof RANGES;
export const DEVICES = ['android', 'ios', 'desktop', 'other'] as const;
export type Device = (typeof DEVICES)[number];
export const ROUTES = ['a', 'b', 'c'] as const;
export type Route = (typeof ROUTES)[number];
/** Not playing in every browser (decision ن5); 'web' plays everywhere, 'unknown' was not read yet. */
export const INCOMPATIBLE = ['remux', 'device', 'vlc'] as const;
export const TOP_INCOMPATIBLE = 20;

type PerRoute = Record<Route, number>;

export interface Stats {
  range: Range;
  from: string;
  generatedAt: string;
  now: { playing: number; downloading: number; exact: boolean };
  viewers: { titles: number; live: number; all: number };
  devices: Record<Device, number>;
  routes: PerRoute;
  routesByDevice: Record<Device, PerRoute>;
  topIncompatible: { id: string; name: string; sectionName: string | null; compat: (typeof INCOMPATIBLE)[number]; devices: number; viaVlc: number }[];
  live: { channelId: number; name: string | null; devices: number }[];
  connRejected: RejectionSum & { known: boolean };
}

/** Midnight of a Yemen day (UTC+3 all year), in seconds. */
export const yemenMidnightS = (day: string): number => Date.parse(`${day}T00:00:00+03:00`) / 1000;

const zeroRoutes = (): PerRoute => ({ a: 0, b: 0, c: 0 });
const isDevice = (s: string): s is Device => (DEVICES as readonly string[]).includes(s);
const isRoute = (s: string): s is Route => (ROUTES as readonly string[]).includes(s);

/** What the database says for the range starting at `fromS` (seconds). */
export function periodStats(db: Db, fromS: number): Pick<Stats, 'viewers' | 'devices' | 'routes' | 'routesByDevice' | 'topIncompatible' | 'live'> {
  const one = (sql: string, ...args: number[]) => Number((db.prepare(sql).get(...args) as { n: number }).n);
  const viewers = {
    titles: one('SELECT COUNT(DISTINCT client_hash) AS n FROM view_events WHERE started_at >= ?', fromS),
    live: one('SELECT COUNT(DISTINCT client_hash) AS n FROM live_views WHERE started_at >= ?', fromS),
    all: one(
      'SELECT COUNT(*) AS n FROM (SELECT client_hash FROM view_events WHERE started_at >= ? UNION SELECT client_hash FROM live_views WHERE started_at >= ?)',
      fromS,
      fromS,
    ),
  };

  const devices: Record<Device, number> = { android: 0, ios: 0, desktop: 0, other: 0 };
  const byDevice = db
    .prepare(
      `SELECT device, COUNT(DISTINCT client_hash) AS n FROM (
         SELECT device, client_hash FROM view_events WHERE started_at >= ?
         UNION ALL SELECT device, client_hash FROM live_views WHERE started_at >= ?)
       GROUP BY device`,
    )
    .all(fromS, fromS) as { device: string; n: number }[];
  for (const r of byDevice) if (isDevice(r.device)) devices[r.device] = Number(r.n);

  const routes = zeroRoutes();
  for (const r of db.prepare('SELECT route, COUNT(DISTINCT client_hash) AS n FROM view_events WHERE started_at >= ? GROUP BY route').all(fromS) as { route: string; n: number }[]) {
    if (isRoute(r.route)) routes[r.route] = Number(r.n);
  }
  const routesByDevice = Object.fromEntries(DEVICES.map((dv) => [dv, zeroRoutes()])) as Record<Device, PerRoute>;
  const pairs = db
    .prepare('SELECT device, route, COUNT(DISTINCT client_hash) AS n FROM view_events WHERE started_at >= ? GROUP BY device, route')
    .all(fromS) as { device: string; route: string; n: number }[];
  for (const r of pairs) if (isDevice(r.device) && isRoute(r.route)) routesByDevice[r.device][r.route] = Number(r.n);

  const topIncompatible = (
    db
      .prepare(
        `SELECT t.jf_id AS id, t.name, COALESCE(s.display_name, s.jf_name) AS section_name, t.compat,
                COUNT(DISTINCT v.client_hash) AS devices,
                COUNT(DISTINCT CASE WHEN v.route = 'c' THEN v.client_hash END) AS via_vlc
         FROM view_events v JOIN titles t ON t.jf_id = v.title_jf_id LEFT JOIN sections s ON s.id = t.section_id
         WHERE v.started_at >= ? AND t.compat IN (${INCOMPATIBLE.map(() => '?').join(', ')})
         GROUP BY t.id ORDER BY devices DESC, via_vlc DESC, t.id LIMIT ${TOP_INCOMPATIBLE}`,
      )
      .all(fromS, ...INCOMPATIBLE) as { id: string; name: string; section_name: string | null; compat: Stats['topIncompatible'][number]['compat']; devices: number; via_vlc: number }[]
  ).map((r) => ({ id: r.id, name: r.name, sectionName: r.section_name, compat: r.compat, devices: Number(r.devices), viaVlc: Number(r.via_vlc) }));

  const live = (
    db
      .prepare(
        `SELECT l.channel_id, c.name, COUNT(DISTINCT l.client_hash) AS devices
         FROM live_views l LEFT JOIN channels c ON c.id = l.channel_id
         WHERE l.started_at >= ? GROUP BY l.channel_id ORDER BY devices DESC, l.channel_id`,
      )
      .all(fromS) as { channel_id: number; name: string | null; devices: number }[]
  ).map((r) => ({ channelId: Number(r.channel_id), name: r.name, devices: Number(r.devices) }));

  return { viewers, devices, routes, routesByDevice, topIncompatible, live };
}

export interface StatsDeps {
  db: Db;
  activity: Activity;
  /** nginx's access log; without it "now" counts the last two minutes only and the refusals are unknown. */
  log?: AccessLog | null;
  /** Milliseconds; injected by the tests. */
  now?: () => number;
}

export function stats(d: StatsDeps, range: Range): Stats {
  const nowMs = (d.now ?? Date.now)();
  const from = firstDay(nowMs, RANGES[range]);
  const exact = d.log?.healthy ?? false;
  const rejected = exact && d.log ? d.log.rejections.sum(from) : { stream: 0, download: 0, addresses: [] };
  return {
    range,
    from,
    generatedAt: new Date(nowMs).toISOString(),
    now: { playing: d.activity.count('play', exact), downloading: d.activity.count('download', exact), exact },
    ...periodStats(d.db, yemenMidnightS(from)),
    connRejected: { known: exact, ...rejected },
  };
}

export function adminStatsRoutes(app: FastifyInstance, d: StatsDeps): void {
  app.get<{ Querystring: { range?: string } }>('/api/admin/stats', async (req) => {
    const range = req.query.range ?? 'today';
    if (!Object.hasOwn(RANGES, range)) throw new AppError('BAD_REQUEST', { message: 'range: today أو 7d أو 30d.' });
    return stats(d, range as Range);
  });
}
