// Decision ق-01 — What each client downloaded, per day and per file (data-model.md
// "008_download_clients", decisions ق-01.8, ق-01.9 and ق-01.11; contract 6.9).
//
// The bytes come from nginx's access log, the only place that knows how much of a file really
// left the server: every GET on /dl/ answered 200 or 206, with $body_bytes_sent, counted on the
// Yemen day the request ended. stats/nginxLog.ts hands each such line here with what the backend
// remembered of the request when it let it through (stats/now.ts, by $request_id): the client and
// the file. A line whose request is not remembered (the backend was restarted while the download
// ran) is counted for its address, with no file.
//
// Nothing is counted twice: the totals of a read and the place the read stopped at in the log are
// written in ONE transaction. After a restart the reader goes on from that place, also when the
// log was turned in between (the file is known by its number, not its name).
//
// T130.1 (015_download_hours, decision ق-11.68): the same lines are also counted per hour, client and
// address, in the same transaction, for the hidden treasure's limit over any 24 hours in a row.

import type { Db } from '../db/db.js';
import { yemenClock } from '../jellyfin/schedule.js';

export interface LogPosition {
  /** The log file's number in the file system (its inode), as text. */
  fileId: string;
  /** Bytes of it read, up to the end of a whole line. */
  offset: number;
}

interface Pending {
  day: string;
  clientId: number | null;
  ip: string;
  fileId: number;
  bytes: number;
  requests: number;
}

interface PendingHour {
  hour: number;
  clientId: number | null;
  ip: string;
  bytes: number;
}

/** The hour of a moment: seconds since 1970 / 3600, whole (015_download_hours). */
export const hourOf = (ms: number): number => Math.floor(ms / 3_600_000);

export class DownloadUsage {
  private readonly db: Db;
  private readonly pending = new Map<string, Pending>();
  private readonly hours = new Map<string, PendingHour>();

  constructor(db: Db) {
    this.db = db;
  }

  /** Where the count stopped in the log; null: nothing was ever counted. */
  position(): LogPosition | null {
    const r = this.db.prepare('SELECT file_id, offset FROM download_log_position WHERE id = 1').get() as { file_id: string; offset: number } | undefined;
    return r ? { fileId: r.file_id, offset: Number(r.offset) } : null;
  }

  /** One finished download request. who: what was remembered of it, or null. */
  add(line: { atMs: number; ip: string; bytes: number }, who: { clientId: number | null; fileId: number } | null): void {
    const day = yemenClock(line.atMs).day;
    const clientId = who?.clientId ?? null;
    const fileId = who?.fileId ?? 0;
    const key = `${day}|${clientId ?? `ip:${line.ip}`}|${fileId}`;
    const p = this.pending.get(key);
    if (p) {
      p.bytes += line.bytes;
      p.requests++;
    } else this.pending.set(key, { day, clientId, ip: line.ip, fileId, bytes: line.bytes, requests: 1 });
    const hour = hourOf(line.atMs);
    const hk = `${hour}|${clientId ?? ''}|${line.ip}`;
    const h = this.hours.get(hk);
    if (h) h.bytes += line.bytes;
    else this.hours.set(hk, { hour, clientId, ip: line.ip, bytes: line.bytes });
  }

  /** Lines taken and not written yet (for the tests). */
  get pendingCount(): number {
    return this.pending.size;
  }

  /**
   * Writes what was taken, with the place the read stopped at. Called after every read of the
   * log; writes only when there is something to count, or when no place was ever kept (so the
   * first start pins "from here on"). Throws if the database refuses: the caller keeps the lines
   * for the next time.
   */
  flush(at: LogPosition, nowS: number): void {
    if (this.pending.size === 0 && this.position() !== null) return;
    const db = this.db;
    db.tx(() => {
      const up = db.prepare(
        `INSERT INTO download_usage (day, client_id, file_id, bytes, requests) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (day, client_id, file_id) DO UPDATE SET bytes = bytes + excluded.bytes, requests = requests + excluded.requests`,
      );
      // a client deleted since (the nightly clean-up never deletes one with totals, but a request
      // may end 35 days after its link) is counted for its address, like a request not remembered
      const clientFor = (clientId: number | null, ip: string): number =>
        clientId !== null && this.db.prepare('SELECT 1 AS x FROM download_clients WHERE id = ?').get(clientId) !== undefined ? clientId : addressClient(db, ip, nowS);
      for (const p of this.pending.values()) up.run(p.day, clientFor(p.clientId, p.ip), p.fileId, p.bytes, p.requests);
      const upHour = db.prepare(
        `INSERT INTO download_hours (hour, client_id, ip, bytes) VALUES (?, ?, ?, ?)
         ON CONFLICT (hour, client_id, ip) DO UPDATE SET bytes = bytes + excluded.bytes`,
      );
      for (const h of this.hours.values()) upHour.run(h.hour, clientFor(h.clientId, h.ip), h.ip, h.bytes);
      db.prepare('INSERT INTO download_log_position (id, file_id, offset) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET file_id = excluded.file_id, offset = excluded.offset').run(at.fileId, at.offset);
    });
    this.pending.clear();
    this.hours.clear();
  }
}

/** The client that stands for an address alone, made if it is not there. */
export function addressClient(db: Db, ip: string, nowS: number): number {
  const r = db.prepare('SELECT id FROM download_clients WHERE device_id IS NULL AND last_ip = ? ORDER BY id LIMIT 1').get(ip) as { id: number } | undefined;
  if (r) return Number(r.id);
  return Number(db.prepare("INSERT INTO download_clients (device_id, last_ip, device, user_agent, first_at, last_at) VALUES (NULL, ?, 'other', NULL, ?, ?)").run(ip, nowS, nowS).lastInsertRowid);
}

// ------------------------------------------------------------------ reading the totals
export const TOP_DOWNLOADERS = 20;

export interface PeriodTotals {
  bytes: number;
  /** Different files something was downloaded of, whole or not. */
  files: number;
  clients: number;
}

/** Totals of the Yemen days from `fromDay` on. */
export function periodTotals(db: Db, fromDay: string): PeriodTotals {
  const r = db
    .prepare(
      `SELECT COALESCE(SUM(bytes), 0) AS bytes, COUNT(DISTINCT CASE WHEN file_id <> 0 THEN file_id END) AS files, COUNT(DISTINCT client_id) AS clients
       FROM download_usage WHERE day >= ? AND bytes > 0`,
    )
    .get(fromDay) as { bytes: number; files: number; clients: number };
  return { bytes: Number(r.bytes), files: Number(r.files), clients: Number(r.clients) };
}

/** Bytes of each day from `fromDay` to `toDay`, both included, the oldest first; a day without downloads is 0. */
export function dailyBytes(db: Db, fromDay: string, toDay: string): { day: string; bytes: number }[] {
  const have = new Map((db.prepare('SELECT day, SUM(bytes) AS bytes FROM download_usage WHERE day >= ? AND day <= ? GROUP BY day').all(fromDay, toDay) as { day: string; bytes: number }[]).map((r) => [r.day, Number(r.bytes)]));
  const out: { day: string; bytes: number }[] = [];
  for (let t = Date.parse(`${fromDay}T00:00:00Z`); t <= Date.parse(`${toDay}T00:00:00Z`); t += 86_400_000) {
    const day = new Date(t).toISOString().slice(0, 10);
    out.push({ day, bytes: have.get(day) ?? 0 });
  }
  return out;
}

export interface TopRow {
  clientId: number;
  bytes: number;
  files: number;
  lastDay: string;
}

/** The clients that downloaded most in the period, by bytes. */
export function topDownloaders(db: Db, fromDay: string, limit: number = TOP_DOWNLOADERS): TopRow[] {
  return (
    db
      .prepare(
        `SELECT client_id, SUM(bytes) AS bytes, COUNT(DISTINCT CASE WHEN file_id <> 0 THEN file_id END) AS files, MAX(day) AS last_day
         FROM download_usage WHERE day >= ? AND bytes > 0 GROUP BY client_id ORDER BY bytes DESC, client_id LIMIT ?`,
      )
      .all(fromDay, limit) as { client_id: number; bytes: number; files: number; last_day: string }[]
  ).map((r) => ({ clientId: Number(r.client_id), bytes: Number(r.bytes), files: Number(r.files), lastDay: r.last_day }));
}

/** What these clients downloaded on one day (finished requests only). */
export function bytesOnDay(db: Db, day: string, clientIds: readonly number[]): Map<number, number> {
  const out = new Map<number, number>();
  if (clientIds.length === 0) return out;
  const rows = db.prepare(`SELECT client_id, SUM(bytes) AS bytes FROM download_usage WHERE day = ? AND client_id IN (${clientIds.map(() => '?').join(', ')}) GROUP BY client_id`).all(day, ...clientIds) as { client_id: number; bytes: number }[];
  for (const r of rows) out.set(Number(r.client_id), Number(r.bytes));
  return out;
}
