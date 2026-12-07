// Decision ق-01 — Who asks for a download, and the speed the owner set for one subscriber
// (data-model.md "008_download_clients", decisions ق-01.1 to ق-01.7 and ق-01.13; contract 3.12, 5.2, 6.9).
//
// A subscriber has no account. What tells one phone from another:
//   - the address, which the grant is made for, but which a hotspot gives to someone else tomorrow;
//   - a random id the browser makes once, keeps on the phone and sends with POST /api/download
//     only: the same phone on another address, until its owner clears the browser's data.
// So a client is the id when there is one, and the address alone when there is none.
//
// The file itself is then asked by the browser or by a download program, with no header of ours:
// download_links remembers which client asked for which link, by what the grant carries (address,
// file, expiry). The grant's own format is unchanged.
//
// A limit is set on a client. It holds for that client wherever it shows up (the limit's address
// follows it), and for a client NOT SEEN BEFORE the limit, or without an id, that asks from the
// limit's address: a phone whose browser data was cleared. A client with another id that was known
// before the limit is somebody else on the same address, and is left alone.

import type { Db } from '../db/db.js';
import { yemenClock } from '../jellyfin/schedule.js';
import { connectionRate, FIXED_MAX_MBPS, MB, type DownloadSettings } from './rate.js';
import { isNumIn } from '../settings/read.js';

/** 16 random bytes as the browser writes them (base64url). */
export const DEVICE_ID = /^[A-Za-z0-9_-]{22}$/;
/** Clients one address may create; past it a new id from that address is treated as no id (ق-01.13). */
export const MAX_CLIENTS_PER_IP = 50;
const UA_CLIP = 200;

export type DeviceKind = 'android' | 'ios' | 'desktop' | 'other';

/** What kind of device asks, from its User-Agent (the download button sends nothing else about it). */
export function deviceOfAgent(userAgent: string | undefined): DeviceKind {
  const ua = (userAgent ?? '').toLowerCase();
  if (ua.includes('android')) return 'android';
  if (/iphone|ipad|ipod/.test(ua)) return 'ios';
  if (/windows|macintosh|mac os x|x11|linux|cros/.test(ua)) return 'desktop';
  return 'other';
}

export interface Limit {
  id: number;
  /** MB/s for the subscriber as a whole; 0 = no cap. */
  rateMbps: number;
  /** Seconds UTC; null: until the owner removes it. */
  expiresAt: number | null;
}

const ACTIVE = '(l.expires_at IS NULL OR l.expires_at > ?)';

interface ClientRow {
  id: number;
  first_at: number;
  limit_id: number | null;
}

/**
 * The client asking for a link: found by its id, or by its address when it sends none; created the
 * first time. Updates its address, device and time, and puts it under the limit of its address
 * when that limit is for it (a client not seen before the limit, or one without an id).
 * Returns the client and the limit that holds for it now.
 */
export function clientAsking(db: Db, o: { deviceId: string | null; ip: string; userAgent: string | undefined; nowS: number }): { clientId: number; limit: Limit | null } {
  const ua = o.userAgent ? o.userAgent.slice(0, UA_CLIP) : null;
  const device = deviceOfAgent(o.userAgent);
  return db.tx(() => {
    let row: ClientRow | undefined;
    if (o.deviceId !== null) {
      row = db.prepare('SELECT id, first_at, limit_id FROM download_clients WHERE device_id = ?').get(o.deviceId) as ClientRow | undefined;
      if (!row) {
        const n = Number((db.prepare('SELECT count(*) AS n FROM download_clients WHERE last_ip = ?').get(o.ip) as { n: number }).n);
        if (n < MAX_CLIENTS_PER_IP) {
          const id = Number(
            db.prepare('INSERT INTO download_clients (device_id, last_ip, device, user_agent, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?)').run(o.deviceId, o.ip, device, ua, o.nowS, o.nowS).lastInsertRowid,
          );
          row = { id, first_at: o.nowS, limit_id: null };
        }
      }
    }
    // no id, or an address that made too many: the address itself is the client
    const anonymous = row === undefined;
    if (!row) {
      row = db.prepare('SELECT id, first_at, limit_id FROM download_clients WHERE device_id IS NULL AND last_ip = ? ORDER BY id LIMIT 1').get(o.ip) as ClientRow | undefined;
      if (!row) {
        const id = Number(db.prepare('INSERT INTO download_clients (device_id, last_ip, device, user_agent, first_at, last_at) VALUES (NULL, ?, ?, ?, ?, ?)').run(o.ip, device, ua, o.nowS, o.nowS).lastInsertRowid);
        row = { id, first_at: o.nowS, limit_id: null };
      }
    }
    const clientId = Number(row.id);
    db.prepare('UPDATE download_clients SET last_ip = ?, device = ?, user_agent = ?, last_at = ? WHERE id = ?').run(o.ip, device, ua, o.nowS, clientId);

    type L = { id: number; rate_mbps: number; expires_at: number | null; created_at: number; ip: string };
    let limit = row.limit_id === null ? undefined : (db.prepare(`SELECT l.id, l.rate_mbps, l.expires_at, l.created_at, l.ip FROM download_limits l WHERE l.id = ? AND ${ACTIVE}`).get(Number(row.limit_id), o.nowS) as L | undefined);
    if (limit) {
      // its own limit follows it to the address it asks from now
      if (limit.ip !== o.ip) db.prepare('UPDATE download_limits SET ip = ? WHERE id = ?').run(o.ip, Number(limit.id));
    } else {
      // the newest limit of this address, if this client may be the limited phone with its data cleared
      const here = db.prepare(`SELECT l.id, l.rate_mbps, l.expires_at, l.created_at, l.ip FROM download_limits l WHERE l.ip = ? AND ${ACTIVE} ORDER BY l.id DESC LIMIT 1`).get(o.ip, o.nowS) as L | undefined;
      if (here && (anonymous || Number(row.first_at) >= Number(here.created_at))) {
        db.prepare('UPDATE download_clients SET limit_id = ? WHERE id = ?').run(Number(here.id), clientId);
        limit = here;
      }
    }
    return { clientId, limit: limit ? { id: Number(limit.id), rateMbps: Number(limit.rate_mbps), expiresAt: limit.expires_at === null ? null : Number(limit.expires_at) } : null };
  });
}

/** Remembers which client a link was issued to (the grant's address, file and expiry are its key). */
export function rememberLink(db: Db, o: { ip: string; fileId: number; expiresAt: number; clientId: number }): void {
  db.prepare('INSERT OR REPLACE INTO download_links (ip, file_id, expires_at, client_id) VALUES (?, ?, ?, ?)').run(o.ip, o.fileId, o.expiresAt, o.clientId);
}

/**
 * At a request on /dl/: the client the link was issued to, and the limit that holds for the request
 * now. A link without a row (issued before this existed) belongs to no client: the limit of its
 * address holds, if there is one. One read by primary key, and one more only for such a link.
 */
export function linkOwner(db: Db, o: { ip: string; fileId: number; expiresAt: number; nowS: number }): { clientId: number | null; limit: Limit | null } {
  const r = db
    .prepare(
      `SELECT k.client_id, l.id AS limit_id, l.rate_mbps, l.expires_at
       FROM download_links k JOIN download_clients c ON c.id = k.client_id LEFT JOIN download_limits l ON l.id = c.limit_id AND ${ACTIVE}
       WHERE k.ip = ? AND k.file_id = ? AND k.expires_at = ?`,
    )
    .get(o.nowS, o.ip, o.fileId, o.expiresAt) as { client_id: number; limit_id: number | null; rate_mbps: number | null; expires_at: number | null } | undefined;
  if (r) {
    return {
      clientId: Number(r.client_id),
      limit: r.limit_id === null ? null : { id: Number(r.limit_id), rateMbps: Number(r.rate_mbps), expiresAt: r.expires_at === null ? null : Number(r.expires_at) },
    };
  }
  const l = db.prepare(`SELECT l.id, l.rate_mbps, l.expires_at FROM download_limits l WHERE l.ip = ? AND ${ACTIVE} ORDER BY l.id DESC LIMIT 1`).get(o.ip, o.nowS) as
    | { id: number; rate_mbps: number; expires_at: number | null }
    | undefined;
  return { clientId: null, limit: l ? { id: Number(l.id), rateMbps: Number(l.rate_mbps), expiresAt: l.expires_at === null ? null : Number(l.expires_at) } : null };
}

/**
 * X-Accel-Limit-Rate of one connection under a limit, bytes/s; 0 = no cap. The limit is what the
 * subscriber may pull as a whole: divided by the downloads he may open at a time, with the same
 * floor per connection as the policy (the owner's decision; data-model ق-01.5).
 */
export function limitRate(limit: Limit, s: Pick<DownloadSettings, 'conn'>): number {
  return connectionRate(limit.rateMbps * MB, s.conn);
}

// ------------------------------------------------------------------ what the owner sets
export type Until = 'today' | 'forever';

/** MB/s as the panel sends it: 0 (no cap) or 0.1 to 100, in steps of 0.1. */
export const isLimitMbps = (v: unknown): v is number => isNumIn(0, FIXED_MAX_MBPS)(v) && Math.abs(Math.round(v * 10) / 10 - v) < 1e-9;

/** The next midnight in Yemen (UTC+3 all year), in seconds: where "today only" ends. */
export function endOfYemenDay(nowMs: number): number {
  return Date.parse(`${yemenClock(nowMs).day}T00:00:00+03:00`) / 1000 + 86_400;
}

/**
 * Sets the speed of one client, replacing the limit it had. The old limit goes for every client
 * that was under it (they were the same subscriber). Returns null for a client that does not exist.
 */
export function setLimit(db: Db, o: { clientId: number; rateMbps: number; until: Until; nowMs: number; by: string | null }): Limit | null {
  const nowS = Math.floor(o.nowMs / 1000);
  return db.tx(() => {
    const c = db.prepare('SELECT last_ip, limit_id FROM download_clients WHERE id = ?').get(o.clientId) as { last_ip: string; limit_id: number | null } | undefined;
    if (!c) return null;
    if (c.limit_id !== null) db.prepare('DELETE FROM download_limits WHERE id = ?').run(Number(c.limit_id));
    const expiresAt = o.until === 'today' ? endOfYemenDay(o.nowMs) : null;
    const rate = Math.round(o.rateMbps * 10) / 10;
    const id = Number(db.prepare('INSERT INTO download_limits (ip, rate_mbps, expires_at, created_at, created_by) VALUES (?, ?, ?, ?, ?)').run(c.last_ip, rate, expiresAt, nowS, o.by).lastInsertRowid);
    db.prepare('UPDATE download_clients SET limit_id = ? WHERE id = ?').run(id, o.clientId);
    return { id, rateMbps: rate, expiresAt };
  });
}

/** Removes the limit a client is under, for every client under it. false: no such client, or no limit. */
export function removeLimit(db: Db, clientId: number): boolean {
  return db.tx(() => {
    const c = db.prepare('SELECT limit_id FROM download_clients WHERE id = ?').get(clientId) as { limit_id: number | null } | undefined;
    if (!c || c.limit_id === null) return false;
    // ON DELETE SET NULL frees every client that was under it
    db.prepare('DELETE FROM download_limits WHERE id = ?').run(Number(c.limit_id));
    return true;
  });
}

// ------------------------------------------------------------------ the nightly clean-up
export const USAGE_KEEP_DAYS = 35;

/** Old totals, links whose grant ended, limits that ended, clients long unseen with nothing kept for them (ق-01.12). */
/** T130.1: download_hours kept this many days: the longest window (24 + 168 hours) and a day more. */
export const HOURS_KEEP_DAYS = 9;

export function deleteOldDownloadRows(db: Db, nowMs: number): number {
  const nowS = Math.floor(nowMs / 1000);
  const cutoffDay = yemenClock(nowMs - USAGE_KEEP_DAYS * 86_400_000).day;
  const usage = Number(db.prepare('DELETE FROM download_usage WHERE day < ?').run(cutoffDay).changes);
  // T130.1 (ق-11.77): the hours are kept as long as the longest window of the treasure's limit needs
  const hours = Number(db.prepare('DELETE FROM download_hours WHERE hour < ?').run(Math.floor(nowMs / 3_600_000) - HOURS_KEEP_DAYS * 24).changes);
  const links = Number(db.prepare('DELETE FROM download_links WHERE expires_at <= ?').run(nowS).changes);
  const limits = Number(db.prepare('DELETE FROM download_limits WHERE expires_at IS NOT NULL AND expires_at <= ?').run(nowS).changes);
  const clients = Number(
    db
      .prepare('DELETE FROM download_clients WHERE last_at < ? AND limit_id IS NULL AND NOT EXISTS (SELECT 1 FROM download_usage u WHERE u.client_id = download_clients.id)')
      .run(nowS - USAGE_KEEP_DAYS * 86_400).changes,
  );
  return usage + hours + links + limits + clients;
}
