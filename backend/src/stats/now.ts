// T113 — "المشاهدون الآن" (FR-009; contract 6.7 "لوحة الإحصاءات", decision ن1).
//
// Who is playing or downloading at this moment, kept in memory only (data-model.md, 005_stats):
//   - every /s/ or /dl/ answer the backend lets through is remembered for its address, and the
//     address counts for RECENT_MS after it (players of route b ask a segment every few seconds)
//   - a file answer also opens a request, by nginx's $request_id (X-Sa7-Request). It stays open
//     until nginx writes the line of that request in access.log (stats/nginxLog.ts calls
//     finished()), for OPEN_MAX_MS at most: one request for a film can last as long as the film,
//     at the speed the backend gave it, so "the last two minutes" alone would miss its viewer
// When the log is not read (exact = false) the open requests are not counted: without the end of
// a request they could only grow. A restart of the backend forgets everything; the number comes
// back with the next requests.
//
// Decision ق-01: an open download also remembers who asked and for what (the client, the file,
// the speed it was given and how much of the file was asked for), for "من يحمّل الآن" and so that
// the line nginx writes at its end is counted for the right client and file (downloads/usage.ts).
//
// T130.1 (decision ق-11.72): a play answer is also evidence of watching for the hidden treasure
// (stats/watch.ts): a short answer for its moment, a file answer until its line. T131.2 (decision
// ق-11.98): only a film's, an episode's or a video's; a song's is not (the caller says, `watched`).

import { WatchMeter } from './watch.js';

export type ActivityKind = 'play' | 'download';

/** An address counts this long after its last authorised request. */
export const RECENT_MS = 120_000;
/** An open request with no line in the log after this long is forgotten. */
export const OPEN_MAX_MS = 6 * 3600_000;
/** Open requests kept at most (the oldest go first): a log that never answers cannot fill memory. */
export const OPEN_MAX = 20_000;
/** nginx's $request_id: 32 hexadecimal characters. */
export const REQUEST_ID = /^[0-9a-f]{32}$/;

/** X-Sa7-Request, set by nginx from $request_id (sa7-proxy-backend.conf); null when absent or not an id. */
export function requestIdOf(headers: Record<string, string | string[] | undefined>): string | null {
  const h = headers['x-sa7-request'];
  const v = Array.isArray(h) ? h[0] : h;
  return v && REQUEST_ID.test(v) ? v : null;
}

/** What is remembered of a download the backend let through (decision ق-01). */
export interface DownloadInfo {
  /** download_clients.id; null for a link issued before clients were kept. */
  clientId: number | null;
  /** media_files.id */
  fileId: number;
  /** Bytes per second this connection was given; 0 = no cap. */
  rate: number;
  /** Bytes this request will send if it runs to its end (the whole file, or the range asked for); null: not known. */
  expect: number | null;
}

export interface Open {
  ip: string;
  kind: ActivityKind;
  /** Milliseconds. */
  at: number;
  /** Downloads only. */
  dl?: DownloadInfo;
}

/** A download going on: the request remembered, or an address alone when the log is not read. */
export interface DownloadNow {
  ip: string;
  at: number;
  dl: DownloadInfo | null;
}

/**
 * Bytes a request asks for: the whole file, or what its Range header names. null when the size is
 * not known, or the header is not one range of bytes (then the whole file is the best guess).
 */
export function expectedBytes(range: string | undefined, size: number | null): number | null {
  if (size === null || !(size > 0)) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec((range ?? '').trim());
  if (!m || (m[1] === '' && m[2] === '')) return size;
  if (m[1] === '') return Math.min(size, Number(m[2])); // the last N bytes
  const from = Number(m[1]);
  if (from >= size) return 0;
  const to = m[2] === '' ? size - 1 : Math.min(size - 1, Number(m[2]));
  return to >= from ? to - from + 1 : size;
}

/** What an open download has sent so far, at most: the time it ran at its speed, never more than it asked for. null: no cap, so no guess. */
export function estimatedBytes(o: { at: number; dl?: DownloadInfo | null }, nowMs: number): number | null {
  if (!o.dl || !(o.dl.rate > 0)) return null;
  const sent = Math.floor(((nowMs - o.at) / 1000) * o.dl.rate);
  return Math.max(0, o.dl.expect === null ? sent : Math.min(sent, o.dl.expect));
}

export class Activity {
  private readonly now: () => number;
  private readonly last: Record<ActivityKind, Map<string, number>> = { play: new Map(), download: new Map() };
  /** Insertion order is age order: the first entries are the oldest. */
  private readonly open = new Map<string, Open>();

  /** T130.1: how long each address has watched (the hidden treasure). */
  readonly watch: WatchMeter;

  constructor(o: { now?: () => number; watch?: WatchMeter } = {}) {
    this.now = o.now ?? Date.now;
    this.watch = o.watch ?? new WatchMeter({ now: this.now });
  }

  /**
   * An authorised /s/ or /dl/ answer. requestId: X-Sa7-Request of a file answer, or nothing. dl: who
   * downloads what (ق-01). watched: a play answer that counts for the treasure, a video's (ق-11.98).
   */
  seen(kind: ActivityKind, ip: string, requestId?: string | null, dl?: DownloadInfo, watched = true): void {
    const at = this.now();
    this.last[kind].set(ip, at);
    const fileAnswer = Boolean(requestId && REQUEST_ID.test(requestId));
    if (kind === 'play' && watched) {
      if (fileAnswer) this.watch.opened(ip, requestId as string, at);
      else this.watch.saw(ip, at);
    }
    if (requestId && fileAnswer) {
      this.open.delete(requestId);
      this.open.set(requestId, dl ? { ip, kind, at, dl } : { ip, kind, at });
      while (this.open.size > OPEN_MAX) this.open.delete(this.open.keys().next().value as string);
    }
  }

  /** nginx wrote the line of this request (at atMs): it is over. Returns what was remembered of it; null for an unknown id. */
  finished(requestId: string, atMs?: number): Open | null {
    const o = this.open.get(requestId) ?? null;
    this.open.delete(requestId);
    if (o?.kind === 'play') this.watch.closed(o.ip, requestId, atMs ?? this.now());
    return o;
  }

  /**
   * The downloads going on now (ق-01.10). exact: the requests still open, each with who and what;
   * otherwise the addresses that asked in the last two minutes, and nothing more is known.
   */
  downloads(exact: boolean): DownloadNow[] {
    const now = this.now();
    this.sweep(now);
    if (!exact) return [...this.last.download].map(([ip, at]) => ({ ip, at, dl: null }));
    return [...this.open.values()].filter((o) => o.kind === 'download').map((o) => ({ ip: o.ip, at: o.at, dl: o.dl ?? null }));
  }

  /** Requests still open (for the tests and the log). */
  get openCount(): number {
    return this.open.size;
  }

  /** Different addresses playing (or downloading) now. exact: the open requests are known. */
  count(kind: ActivityKind, exact: boolean): number {
    const now = this.now();
    this.sweep(now);
    const ips = new Set(this.last[kind].keys());
    if (exact) for (const o of this.open.values()) if (o.kind === kind) ips.add(o.ip);
    return ips.size;
  }

  /** Forgets the addresses quiet for RECENT_MS and the requests open for OPEN_MAX_MS. */
  private sweep(now: number): void {
    for (const last of Object.values(this.last)) for (const [ip, at] of last) if (now - at > RECENT_MS) last.delete(ip);
    for (const [id, o] of this.open) if (now - o.at > OPEN_MAX_MS) this.open.delete(id);
  }
}
