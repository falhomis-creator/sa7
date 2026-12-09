// T130.1 — How long each address has really been watching (decisions ق-11.62, ق-11.63, ق-11.72;
// data-model.md, "013_free_cards"). What the hidden treasure asks before a roll (cards/treasure.ts).
//
// The phone is not believed: the evidence is what reached the backend, every /s/ answer of a film,
// an episode or a video the backend lets through (stream/authorize.ts, through Activity.seen): the
// playlist and segments of route b, a subtitle, a file. T131.2 (decision ق-11.98, the owner's ask):
// the treasure is for films and series alone. A song (a title of an audio section, or a video's
// sound converted to MP3) is no evidence, and live channels never were once nginx's copy of their
// playlists went (T130.1's "mirror"): nginx serves them alone and nothing reaches the backend.
// Two pieces of evidence GAP_MS apart or less: the time between them is watched. More: the count
// starts again from nothing (what was watched before the pause and not spent is gone). A file answer (route a, VLC, a song) is one request that lasts as long as it
// sends: while nginx has not written its line it counts all along, from its start to its end, when
// the log is read (`trustOpen`). When it is not read the end of a request is never known, so an open
// request adds nothing beyond its moment, and none is kept open for longer than OPEN_MAX_MS.
// The credit is spent by a roll (spend), and an address with no evidence and no open request for
// KEEP_MS is forgotten. Memory only: a restart of the backend forgets everything.

/** Evidence this far apart or closer is one watching. */
export const GAP_MS = 60_000;
/** An address with nothing new for this long is forgotten, its credit with it. */
export const KEEP_MS = 30 * 60_000;
/** An open request with no end after this long is forgotten (stats/now.ts OPEN_MAX_MS). */
export const OPEN_MAX_MS = 6 * 3600_000;
/** Addresses kept at most (the least recent go first). */
export const ADDRESSES_MAX = 50_000;

interface Entry {
  /** Milliseconds watched and not spent yet. */
  credit: number;
  /** The last moment counted. */
  last: number;
  /** Request id -> when it opened: file answers nginx has not finished yet. */
  open: Map<string, number>;
}

export interface WatchMeterOptions {
  now?: () => number;
  /** nginx's log is being read, so open requests will be closed (AccessLog.healthy). */
  trustOpen?: () => boolean;
}

export class WatchMeter {
  private readonly now: () => number;
  private trustOpen: () => boolean;
  /** Insertion order is the order of the last evidence: the first entries are the stalest. */
  private readonly byIp = new Map<string, Entry>();
  private lastSweep = 0;

  constructor(o: WatchMeterOptions = {}) {
    this.now = o.now ?? Date.now;
    this.trustOpen = o.trustOpen ?? (() => false);
  }

  /** The log reader is made after the meter (app.ts): it says later whether open requests are known. */
  setTrustOpen(f: () => boolean): void {
    this.trustOpen = f;
  }

  private entry(ip: string, at: number): Entry {
    let e = this.byIp.get(ip);
    if (e) this.byIp.delete(ip);
    else e = { credit: 0, last: at, open: new Map() };
    this.byIp.set(ip, e); // the most recent last
    while (this.byIp.size > ADDRESSES_MAX) this.byIp.delete(this.byIp.keys().next().value as string);
    return e;
  }

  /** Moves the entry's clock to `at`, counting the time between when it is one watching. */
  private advance(e: Entry, at: number): void {
    if (at <= e.last) return;
    const running = this.trustOpen() && e.open.size > 0;
    // one watching goes on; a pause of more than GAP_MS starts the count again (ق-11.63)
    if (running || at - e.last <= GAP_MS) e.credit += at - e.last;
    else e.credit = 0;
    e.last = at;
  }

  /** A short answer: a segment, a playlist, a subtitle. */
  saw(ip: string, at: number = this.now()): void {
    this.sweep(at);
    this.advance(this.entry(ip, at), at);
  }

  /** A file answer began: it counts until closed (nginx wrote its line). */
  opened(ip: string, requestId: string, at: number = this.now()): void {
    this.sweep(at);
    const e = this.entry(ip, at);
    this.advance(e, at);
    e.open.set(requestId, at);
  }

  /** The line of a file answer: it is over. Unknown ids are ignored. */
  closed(ip: string, requestId: string, at: number = this.now()): void {
    const e = this.byIp.get(ip);
    if (!e || !e.open.has(requestId)) return;
    this.advance(e, Math.min(at, this.now()));
    e.open.delete(requestId);
  }

  /** Seconds watched from this address and not spent. */
  watchedS(ip: string): number {
    const now = this.now();
    this.sweep(now);
    const e = this.byIp.get(ip);
    if (!e) return 0;
    const trusted = this.trustOpen() && e.open.size > 0;
    // forgotten even before the next sweep
    if (!trusted && now - e.last > KEEP_MS) return 0;
    const running = trusted ? Math.max(0, now - e.last) : 0;
    return Math.floor((e.credit + running) / 1000);
  }

  /** A roll took the credit: what is watched from now on counts for the next one. */
  spend(ip: string): void {
    const now = this.now();
    const e = this.byIp.get(ip);
    if (!e) return;
    e.credit = 0;
    e.last = Math.max(e.last, now);
  }

  /** Addresses remembered (for the tests). */
  get size(): number {
    return this.byIp.size;
  }

  private sweep(now: number): void {
    if (now - this.lastSweep < 60_000) return;
    this.lastSweep = now;
    for (const [ip, e] of this.byIp) {
      for (const [id, at] of e.open) if (now - at > OPEN_MAX_MS) e.open.delete(id);
      if (e.open.size === 0 && now - e.last > KEEP_MS) this.byIp.delete(ip);
    }
  }
}
