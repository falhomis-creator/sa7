// Decision ق-01 — "التحميل" in /admin (contract 6.9; data-model.md "008_download_clients").
//
//   GET    /api/admin/downloads?range=today|7d|30d
//            now      who downloads at this moment (stats/now.ts): the address, the device, the
//                     files, what was downloaded today, the speed in force
//            totals   bytes, different files and devices of the range; days: the bytes of each day
//            top      the 20 devices that downloaded most in the range
//            limits   every speed the owner set that still holds, with the devices under it
//   PUT    /api/admin/downloads/clients/{id}/limit   { rateMbps, until: "today" | "forever" }
//   DELETE /api/admin/downloads/clients/{id}/limit   204
//
// The ranges are Yemen days, like the statistics. "Today" for a device is what finished today (the
// table) plus a guess of what is going on (time x speed, never more than was asked for), said to
// be a guess. A limit holds from the device's next request; an open connection ends at the speed
// it started with.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import { isLimitMbps, removeLimit, setLimit, type DeviceKind } from '../downloads/clients.js';
import { readDownloadSettings } from '../downloads/rate.js';
import { bytesOnDay, dailyBytes, periodTotals, topDownloaders, type PeriodTotals } from '../downloads/usage.js';
import { yemenClock } from '../jellyfin/schedule.js';
import { AppError } from '../lib/errors.js';
import { displayName } from '../playback/routes.js';
import { RANGES, type Range } from '../stats/dashboard.js';
import { estimatedBytes, type Activity } from '../stats/now.js';
import type { AccessLog } from '../stats/nginxLog.js';
import { firstDay } from './blocked.js';

export interface LimitInfo {
  id: number;
  rateMbps: number;
  /** null: until removed. */
  expiresAt: string | null;
  createdAt: string;
  createdBy: string | null;
}
export interface ClientInfo {
  id: number;
  ip: string;
  /** The first 8 characters of the phone's random id; null for a client known by its address alone. */
  deviceId: string | null;
  device: DeviceKind;
  userAgent: string | null;
  lastAt: string;
  limit: LimitInfo | null;
}
export interface DownloadingNow {
  /** null: only the address is known (the log is not read, or a link from before clients were kept). */
  client: ClientInfo | null;
  ip: string;
  files: { name: string | null; sizeBytes: number | null; rateBps: number; startedAt: string }[];
  /** Finished today plus the guess of what is going on. */
  todayBytes: number;
  /** todayBytes holds a guess (a download is going on at a known speed). */
  estimated: boolean;
  /** A download is going on without a cap: what it sent so far is not in todayBytes. */
  uncounted: boolean;
}
export interface DownloadsPage {
  range: Range;
  from: string;
  generatedAt: string;
  /** nginx's log is read: "now" is the open requests, and the totals are up to date. */
  exact: boolean;
  /** dl.conn_per_client: a limit is divided by it. */
  connPerClient: number;
  now: DownloadingNow[];
  totals: PeriodTotals;
  days: { day: string; bytes: number }[];
  top: { client: ClientInfo; bytes: number; files: number; lastDay: string }[];
  limits: { limit: LimitInfo; ip: string; clients: ClientInfo[] }[];
}

export interface DownloadsDeps {
  db: Db;
  activity: Activity;
  log?: AccessLog | null;
  /** Milliseconds; injected by the tests. */
  now?: () => number;
}

const iso = (s: number) => new Date(Number(s) * 1000).toISOString();
const SHOWN_ID = 8;

interface ClientRow {
  id: number;
  last_ip: string;
  device_id: string | null;
  device: DeviceKind;
  user_agent: string | null;
  last_at: number;
  limit_id: number | null;
  rate_mbps: number | null;
  expires_at: number | null;
  created_at: number | null;
  created_by: string | null;
}
const CLIENT_SQL = `SELECT c.id, c.last_ip, c.device_id, c.device, c.user_agent, c.last_at, l.id AS limit_id, l.rate_mbps, l.expires_at, l.created_at, l.created_by
  FROM download_clients c LEFT JOIN download_limits l ON l.id = c.limit_id AND (l.expires_at IS NULL OR l.expires_at > ?)`;

const limitOf = (r: ClientRow): LimitInfo | null =>
  r.limit_id === null
    ? null
    : { id: Number(r.limit_id), rateMbps: Number(r.rate_mbps), expiresAt: r.expires_at === null ? null : iso(r.expires_at), createdAt: iso(r.created_at as number), createdBy: r.created_by };
const clientOf = (r: ClientRow): ClientInfo => ({
  id: Number(r.id),
  ip: r.last_ip,
  deviceId: r.device_id === null ? null : r.device_id.slice(0, SHOWN_ID),
  device: r.device,
  userAgent: r.user_agent,
  lastAt: iso(r.last_at),
  limit: limitOf(r),
});

/** The clients with these ids, each with the limit that holds for it now. */
export function clientsById(db: Db, ids: readonly number[], nowS: number): Map<number, ClientInfo> {
  const out = new Map<number, ClientInfo>();
  if (ids.length === 0) return out;
  const rows = db.prepare(`${CLIENT_SQL} WHERE c.id IN (${ids.map(() => '?').join(', ')})`).all(nowS, ...ids) as unknown as ClientRow[];
  for (const r of rows) out.set(Number(r.id), clientOf(r));
  return out;
}

/** "المسلسل - الحلقة 4" for each file; a file no longer in the catalogue has no name. */
function fileNames(db: Db, ids: readonly number[]): Map<number, { name: string; size: number | null }> {
  const out = new Map<number, { name: string; size: number | null }>();
  if (ids.length === 0) return out;
  const rows = db
    .prepare(
      `SELECT f.id, f.size, f.episode_id, t.name AS title_name, e.name AS episode_name, e.number AS episode_no
       FROM media_files f JOIN titles t ON t.id = f.title_id LEFT JOIN episodes e ON e.id = f.episode_id WHERE f.id IN (${ids.map(() => '?').join(', ')})`,
    )
    .all(...ids) as { id: number; size: number | null; episode_id: number | null; title_name: string; episode_name: string | null; episode_no: number | null }[];
  for (const r of rows) out.set(Number(r.id), { name: displayName({ titleName: r.title_name, episodeId: r.episode_id, episodeName: r.episode_name, episodeNo: r.episode_no }), size: r.size === null ? null : Number(r.size) });
  return out;
}

export function downloadsPage(d: DownloadsDeps, range: Range): DownloadsPage {
  const nowMs = (d.now ?? Date.now)();
  const nowS = Math.floor(nowMs / 1000);
  const today = yemenClock(nowMs).day;
  const from = firstDay(nowMs, RANGES[range]);
  const exact = d.log?.healthy ?? false;

  // ---- now: the open downloads, one line per client (or per address when no client is known)
  const open = d.activity.downloads(exact);
  const groups = new Map<string, { clientId: number | null; ip: string; items: typeof open }>();
  for (const o of open) {
    const clientId = o.dl?.clientId ?? null;
    const key = clientId === null ? `ip:${o.ip}` : `c:${clientId}`;
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { clientId, ip: o.ip, items: [] }));
    g.items.push(o);
  }
  const top = topDownloaders(d.db, from);
  const limited = d.db.prepare(`${CLIENT_SQL} WHERE l.id IS NOT NULL ORDER BY l.id DESC, c.last_at DESC, c.id`).all(nowS) as unknown as ClientRow[];
  const nowIds = [...groups.values()].flatMap((g) => (g.clientId === null ? [] : [g.clientId]));
  const clients = clientsById(d.db, [...new Set([...nowIds, ...top.map((t) => t.clientId)])], nowS);
  const names = fileNames(d.db, [...new Set(open.flatMap((o) => (o.dl ? [o.dl.fileId] : [])))]);
  const finishedToday = bytesOnDay(d.db, today, nowIds);

  const now: DownloadingNow[] = [...groups.values()]
    .map((g) => {
      let guess = 0;
      let estimated = false;
      let uncounted = false;
      for (const o of g.items) {
        const e = estimatedBytes(o, nowMs);
        if (e === null) uncounted = uncounted || o.dl !== null;
        else {
          guess += e;
          estimated = true;
        }
      }
      return {
        client: g.clientId === null ? null : (clients.get(g.clientId) ?? null),
        ip: g.ip,
        // in the order they were let through (the order Activity keeps them in)
        files: g.items
          .filter((o) => o.dl !== null)
          .map((o) => {
            const f = names.get((o.dl as NonNullable<typeof o.dl>).fileId);
            return { name: f?.name ?? null, sizeBytes: f?.size ?? null, rateBps: (o.dl as NonNullable<typeof o.dl>).rate, startedAt: new Date(o.at).toISOString() };
          }),
        todayBytes: (g.clientId === null ? 0 : (finishedToday.get(g.clientId) ?? 0)) + guess,
        estimated,
        uncounted,
      };
    })
    .sort((a, b) => b.todayBytes - a.todayBytes || (a.ip < b.ip ? -1 : a.ip > b.ip ? 1 : 0));

  // ---- the limits that hold, each with the clients under it
  const byLimit = new Map<number, { limit: LimitInfo; ip: string; clients: ClientInfo[] }>();
  const limitIp = new Map((d.db.prepare('SELECT id, ip FROM download_limits').all() as { id: number; ip: string }[]).map((r) => [Number(r.id), r.ip]));
  for (const r of limited) {
    const limit = limitOf(r) as LimitInfo;
    let e = byLimit.get(limit.id);
    if (!e) byLimit.set(limit.id, (e = { limit, ip: limitIp.get(limit.id) ?? r.last_ip, clients: [] }));
    e.clients.push(clientOf(r));
  }

  return {
    range,
    from,
    generatedAt: new Date(nowMs).toISOString(),
    exact,
    connPerClient: readDownloadSettings(d.db).conn,
    now,
    totals: periodTotals(d.db, from),
    days: dailyBytes(d.db, from, today),
    top: top.flatMap((t) => {
      const client = clients.get(t.clientId);
      return client ? [{ client, bytes: t.bytes, files: t.files, lastDay: t.lastDay }] : [];
    }),
    limits: [...byLimit.values()],
  };
}

export function adminDownloadRoutes(app: FastifyInstance, d: DownloadsDeps): void {
  const now = d.now ?? Date.now;
  const NO_CLIENT = { message: 'لم نجد هذا الجهاز.' };
  const idOf = (raw: string): number => {
    if (!/^\d{1,15}$/.test(raw)) throw new AppError('NOT_FOUND', NO_CLIENT);
    return Number(raw);
  };

  app.get<{ Querystring: { range?: string } }>('/api/admin/downloads', async (req) => {
    const range = req.query.range ?? 'today';
    if (!Object.hasOwn(RANGES, range)) throw new AppError('BAD_REQUEST', { message: 'range: today أو 7d أو 30d.' });
    return downloadsPage(d, range as Range);
  });

  const body = z.object({ rateMbps: z.number().refine(isLimitMbps), until: z.enum(['today', 'forever']) }).strict();
  app.put<{ Params: { id: string } }>('/api/admin/downloads/clients/:id/limit', async (req) => {
    const id = idOf(req.params.id);
    const b = body.safeParse(req.body ?? {});
    if (!b.success) throw new AppError('VALIDATION', { details: { rateMbps: 'MB/s: 0 (no cap) or 0.1 to 100, in steps of 0.1', until: 'today or forever' } });
    const limit = setLimit(d.db, { clientId: id, rateMbps: b.data.rateMbps, until: b.data.until, nowMs: now(), by: req.admin?.username ?? null });
    if (!limit) throw new AppError('NOT_FOUND', NO_CLIENT);
    req.log.info({ admin: req.admin?.username, client: id, rateMbps: limit.rateMbps, until: b.data.until }, 'download speed set for a subscriber');
    return clientsById(d.db, [id], Math.floor(now() / 1000)).get(id);
  });

  app.delete<{ Params: { id: string } }>('/api/admin/downloads/clients/:id/limit', async (req, reply) => {
    const id = idOf(req.params.id);
    if (!removeLimit(d.db, id)) throw new AppError('NOT_FOUND', { message: 'لا قيد على هذا الجهاز.' });
    req.log.info({ admin: req.admin?.username, client: id }, 'download speed of a subscriber removed');
    return reply.code(204).send();
  });
}
