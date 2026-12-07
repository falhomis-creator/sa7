// T113 — nginx's access log, read for the statistics (FR-009; contract 6.7, decisions ن1 and ن6).
//
// Two things come from it:
//   - the refusals of nginx's connection limit: lines answered 429 on /s/ (viewing) and /dl/
//     (downloads). The backend never answers 429 on these two paths, so every such line is nginx's
//     limit_conn (deploy/nginx/nginx.conf). Counted per Yemen day, per path and per address.
//   - the end of a request: the line carries $request_id last, the same id the backend got in
//     X-Sa7-Request, so Activity (stats/now.ts) knows the file answer is over.
//   - decision ق-01: the bytes of every finished download (GET on /dl/ answered 200 or 206), given
//     to downloads/usage.ts with what Activity remembered of the request. Unlike the refusals these
//     are kept in the database, so a line must be counted once: only lines after the place the
//     count stopped at (kept with the totals) are given, across restarts and turned logs.
// The whole file is read when the backend starts, with the copies the daily upkeep turned in the last
// KEEP_DAYS days (T114, decision ل6), then what was added every 10 seconds (nginx writes its buffer
// every 10 seconds: flush=10s). A new file in its place (turned) is read from its start, after the
// end of the old one from its new name; a file shorter than what was read (emptied) is read again
// from its start. The counts live in memory only (decision ن6).
//
// Line (log_format sa7):
//   10.9.67.3 [2026-12-04T03:00:00+03:00] "GET /s/AbC123~/x.mp4" 206 1048576 12.004 "UA" 5f0e…(32 hex)
// Lines written before $request_id was added have no id; they still count for the refusals.
// nginx writes the log in ASCII: a quote, a backslash and every byte outside 32-126 become \xHH
// (log_format escape=default), so a line cut between two reads is plain text either side.
// Days older than KEEP_DAYS are dropped after each read (prune), whatever the file still holds.

import { open, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { yemenClock } from '../jellyfin/schedule.js';
import type { DownloadUsage } from '../downloads/usage.js';
import type { Activity } from './now.js';

export interface LogLine {
  ip: string;
  atMs: number;
  method: string;
  path: string;
  status: number;
  /** $body_bytes_sent: what really left the server for this request. */
  bytes: number;
  requestId: string | null;
}

const LINE = /^(\S+) \[([^\]]+)\] "(\S+) (\S+)[^"]*" (\d{3}) (\d+) \S+ "(?:[^"\\]|\\.)*"(?: ([0-9a-f]{32}))?$/;

export function parseLine(text: string): LogLine | null {
  const m = LINE.exec(text);
  if (!m) return null;
  const atMs = Date.parse(m[2] as string);
  if (!Number.isFinite(atMs)) return null;
  return { ip: m[1] as string, atMs, method: m[3] as string, path: m[4] as string, status: Number(m[5]), bytes: Number(m[6]), requestId: m[7] ?? null };
}

/** "/s/…" -> 'stream', "/dl/…" -> 'download', anything else null. The probe is the server's own. */
export function pathKind(path: string): 'stream' | 'download' | null {
  if (path.startsWith('/s/_probe/')) return null;
  if (path.startsWith('/s/')) return 'stream';
  if (path.startsWith('/dl/')) return 'download';
  return null;
}

/** A copy turned by the daily upkeep (T114, upkeep/daily.ts): access.log-2026-12-04, access.log-2026-12-04-2. */
const ROTATED = /^access\.log-\d{4}-\d{2}-\d{2}(?:-\d+)?$/;

/** Days kept in memory: the longest range of the dashboard and one more. */
export const KEEP_DAYS = 31;
export const TOP_ADDRESSES = 10;

interface Day {
  stream: number;
  download: number;
  byIp: Map<string, number>;
}

export interface RejectionSum {
  stream: number;
  download: number;
  addresses: { ip: string; count: number }[];
}

/** 429s of nginx's connection limit, per Yemen day. */
export class Rejections {
  private readonly days = new Map<string, Day>();

  add(day: string, kind: 'stream' | 'download', ip: string): void {
    let d = this.days.get(day);
    if (!d) {
      d = { stream: 0, download: 0, byIp: new Map() };
      this.days.set(day, d);
    }
    d[kind]++;
    d.byIp.set(ip, (d.byIp.get(ip) ?? 0) + 1);
  }

  /** Days from `fromDay` (YYYY-MM-DD, Yemen) on. */
  sum(fromDay: string): RejectionSum {
    const out = { stream: 0, download: 0 };
    const byIp = new Map<string, number>();
    for (const [day, d] of this.days) {
      if (day < fromDay) continue;
      out.stream += d.stream;
      out.download += d.download;
      for (const [ip, n] of d.byIp) byIp.set(ip, (byIp.get(ip) ?? 0) + n);
    }
    const addresses = [...byIp]
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, TOP_ADDRESSES)
      .map(([ip, count]) => ({ ip, count }));
    return { ...out, addresses };
  }

  /** Forget the days before `fromDay`. */
  prune(fromDay: string): void {
    for (const day of this.days.keys()) if (day < fromDay) this.days.delete(day);
  }
}

const CHUNK = 1024 * 1024;
export const POLL_MS = 10_000;
/** The log is "read" while a read succeeded this recently (two missed polls and more). */
export const STALE_MS = 120_000;

export interface AccessLogOptions {
  /** nginx\logs\access.log; null: there is no log to read (a backend without nginx, tests). */
  file: string | null;
  activity?: Activity;
  /** Decision ق-01: where the bytes of finished downloads are counted (downloads/usage.ts). */
  usage?: DownloadUsage;
  now?: () => number;
  /** Read every POLL_MS on its own (false in the tests, which call poll()). */
  autoPoll?: boolean;
  onError?: (message: string) => void;
}

export class AccessLog {
  readonly rejections = new Rejections();
  private readonly o: AccessLogOptions;
  private readonly now: () => number;
  private offset = 0;
  private ino = -1;
  private carry = '';
  private lastOkAt: number | null = null;
  private running: Promise<void> | null = null;
  private timer: NodeJS.Timeout | null = null;
  private lastError: string | null = null;
  private started = false;
  /** Lines of the log that start at or after this byte count for the download totals (ق-01.9). */
  private usageFrom = 0;

  constructor(o: AccessLogOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    if (o.file && o.autoPoll !== false) {
      void this.poll();
      this.timer = setInterval(() => void this.poll(), POLL_MS);
      this.timer.unref();
    }
  }

  /** The log was read in the last STALE_MS. */
  get healthy(): boolean {
    return this.lastOkAt !== null && this.now() - this.lastOkAt <= STALE_MS;
  }

  /** Reads what was added since the last time. Never throws; one read at a time. */
  poll(): Promise<void> {
    this.running ??= this.read().finally(() => (this.running = null));
    return this.running;
  }

  close(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private restart(): void {
    this.offset = 0;
    this.carry = '';
    this.usageFrom = 0; // a new file: all of it is new to the download totals too
    // the counts stay: the lines of the old file happened, and the new file holds only new ones
  }

  /**
   * Reads [from, to) of a file into take(). Returns where it stopped. usageFrom: the lines from
   * this byte on are new to the download totals (always the start of a line: the end of the last
   * whole line counted, kept with the totals).
   */
  private async readRange(file: string, from: number, to: number, usageFrom: number): Promise<number> {
    let at = from;
    const fh = await open(file, 'r');
    try {
      const buf = Buffer.alloc(CHUNK);
      while (at < to) {
        // the lines before usageFrom and those after it never share a chunk
        const end = at < usageFrom && usageFrom < to ? usageFrom : to;
        const { bytesRead } = await fh.read(buf, 0, Math.min(CHUNK, end - at), at);
        if (bytesRead === 0) break;
        this.take(buf.toString('latin1', 0, bytesRead), at >= usageFrom);
        at += bytesRead;
      }
    } finally {
      await fh.close();
    }
    return at;
  }

  /**
   * The turned copies beside the log (T114: access.log-<Yemen date>), with their sizes. In no
   * particular order: the counts add up the same. The upkeep deletes them after 30 days, and
   * days older than KEEP_DAYS are pruned after the read.
   */
  private async rotated(file: string): Promise<{ path: string; ino: number; size: number }[]> {
    const dir = path.dirname(file);
    const out: { path: string; ino: number; size: number }[] = [];
    for (const name of await readdir(dir)) {
      if (!ROTATED.test(name)) continue;
      const st = await stat(path.join(dir, name));
      out.push({ path: path.join(dir, name), ino: Number(st.ino), size: st.size });
    }
    return out;
  }

  private async read(): Promise<void> {
    const file = this.o.file;
    if (!file) return;
    try {
      const st = await stat(file);
      const ino = Number(st.ino);
      // once, when the backend starts: the copies turned by the daily upkeep, for the refusals of
      // 7 and 30 days (decision ل6)
      if (!this.started) {
        this.started = true;
        // ق-01.9: of all that is read now, only what follows the place the count of downloads
        // stopped at is new to it. That place is in the log itself, or in a copy turned since.
        const counted = this.o.usage?.position() ?? null;
        for (const r of await this.rotated(file)) {
          this.carry = '';
          await this.readRange(r.path, 0, r.size, counted && counted.fileId === String(r.ino) && counted.offset <= r.size ? counted.offset : r.size);
        }
        this.carry = '';
        if (counted === null) this.usageFrom = st.size; // the very first time: nothing of the past is counted
        else if (counted.fileId === String(ino) && counted.offset <= st.size) this.usageFrom = counted.offset;
        else this.usageFrom = 0; // the count stopped in a file turned since: this one is all new
      }
      const replaced = this.ino !== -1 && ino !== 0 && ino !== this.ino;
      if (replaced) {
        // turned: what nginx wrote into the old file after the last read is read from its new name
        const old = (await this.rotated(file)).find((r) => r.ino === this.ino);
        if (old && old.size > this.offset) await this.readRange(old.path, this.offset, old.size, this.usageFrom);
      }
      // turned (a new file in its place) or emptied: from the start again
      if (replaced || st.size < this.offset) this.restart();
      this.ino = ino;
      if (st.size > this.offset) this.offset = await this.readRange(file, this.offset, st.size, this.usageFrom);
      // ق-01.9: the totals of this read and the place it stopped at (the end of the last whole
      // line), in one transaction. A refusal of the database keeps the lines for the next read.
      this.o.usage?.flush({ fileId: String(ino), offset: this.offset - Buffer.byteLength(this.carry, 'latin1') }, Math.floor(this.now() / 1000));
      this.lastOkAt = this.now();
      this.lastError = null;
      this.rejections.prune(yemenClock(this.now() - (KEEP_DAYS - 1) * 86_400_000).day);
    } catch (e) {
      const msg = `nginx access log not read: ${e instanceof Error ? e.message : String(e)}`;
      if (msg !== this.lastError) this.o.onError?.(msg); // once, not every 10 seconds
      this.lastError = msg;
    }
  }

  /** countDownloads: these lines are new to the download totals (false for what was counted before a restart). */
  private take(text: string, countDownloads: boolean): void {
    const parts = (this.carry + text).split('\n');
    this.carry = parts.pop() ?? '';
    for (const raw of parts) {
      const l = parseLine(raw.endsWith('\r') ? raw.slice(0, -1) : raw);
      if (!l) continue;
      const kind = pathKind(l.path);
      if (!kind) continue;
      const was = l.requestId ? (this.o.activity?.finished(l.requestId, l.atMs) ?? null) : null;
      if (l.status === 429) this.rejections.add(yemenClock(l.atMs).day, kind, l.ip);
      // ق-01.8: a download that sent something (a HEAD or a refusal sends no file)
      if (countDownloads && kind === 'download' && l.method === 'GET' && (l.status === 200 || l.status === 206) && l.bytes > 0) {
        this.o.usage?.add(l, was?.dl ? { clientId: was.dl.clientId, fileId: was.dl.fileId } : null);
      }
    }
  }
}
