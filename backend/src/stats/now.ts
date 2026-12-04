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

interface Open {
  ip: string;
  kind: ActivityKind;
  at: number;
}

export class Activity {
  private readonly now: () => number;
  private readonly last: Record<ActivityKind, Map<string, number>> = { play: new Map(), download: new Map() };
  /** Insertion order is age order: the first entries are the oldest. */
  private readonly open = new Map<string, Open>();

  constructor(o: { now?: () => number } = {}) {
    this.now = o.now ?? Date.now;
  }

  /** An authorised /s/ or /dl/ answer. requestId: X-Sa7-Request of a file answer, or nothing. */
  seen(kind: ActivityKind, ip: string, requestId?: string | null): void {
    const at = this.now();
    this.last[kind].set(ip, at);
    if (requestId && REQUEST_ID.test(requestId)) {
      this.open.delete(requestId);
      this.open.set(requestId, { ip, kind, at });
      while (this.open.size > OPEN_MAX) this.open.delete(this.open.keys().next().value as string);
    }
  }

  /** nginx wrote the line of this request: it is over. Unknown ids are ignored. */
  finished(requestId: string): void {
    this.open.delete(requestId);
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
