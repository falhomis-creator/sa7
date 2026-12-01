// Requests per address per minute (contract 1.6), in the backend's memory. A fixed one-minute
// window per address: simple, and at most twice the limit across a window edge, which is enough
// to stop a script without ever bothering a person.

export class RateLimiter {
  private readonly limit: number;
  private readonly windowMs: number;
  private readonly now: () => number;
  private readonly hits = new Map<string, { start: number; count: number }>();
  private lastSweep = 0;

  constructor(limit: number, o: { windowMs?: number; now?: () => number } = {}) {
    this.limit = limit;
    this.windowMs = o.windowMs ?? 60_000;
    this.now = o.now ?? Date.now;
  }

  /** Counts one request; ok = false with the seconds to wait once the limit is passed. */
  hit(key: string): { ok: true } | { ok: false; retryAfterS: number } {
    const now = this.now();
    if (now - this.lastSweep >= this.windowMs) {
      for (const [k, h] of this.hits) if (now - h.start >= this.windowMs) this.hits.delete(k);
      this.lastSweep = now;
    }
    let h = this.hits.get(key);
    if (!h || now - h.start >= this.windowMs) {
      h = { start: now, count: 0 };
      this.hits.set(key, h);
    }
    h.count++;
    if (h.count <= this.limit) return { ok: true };
    return { ok: false, retryAfterS: Math.max(1, Math.ceil((h.start + this.windowMs - now) / 1000)) };
  }
}
