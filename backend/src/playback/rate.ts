// T040 — Speed cap and first burst (FR-204, FR-205, contract 5.4). Pinned by tests/unit/rate.test.ts.
//
// Every /s/ answer carries two numbers for nginx (contract 5.3):
//   X-Accel-Limit-Rate  rate  = clamp(bitrate / 8 × stream.rate_factor, rate_min, rate_max)  bytes/s
//   X-Sa7-Burst         burst = bytes sent before the cap starts
// The burst fills the player's buffer at full speed when playback starts or jumps. It is given
// per request, not per file, so the backend must stop a program from earning it again and again
// by cutting the file into many requests (the reason for decision ع2):
//   - first request of a grant, or a seek            -> stream.burst_kb × 1024
//   - a request that carries on from the previous one -> 0
//   - and never more than 6 bursts in 60 seconds per grant (owner decision with T037)
// "Carries on" (owner decision with T037): it starts between (previous start − B) and
// (previous end + B), B being the burst size. A closed range (bytes=a-b) ends at b + 1; an open
// one (bytes=a-) is assumed to have delivered as much as it could: its own burst plus rate × time.

import type { Db } from '../db/db.js';
import { isIntIn, isNumIn, readSetting } from '../settings/read.js';

export interface RateSettings {
  /** stream.rate_factor: the cap as a multiple of the file's own bitrate. */
  factor: number;
  /** stream.rate_min_kbps, stream.rate_max_kbps: KB/s (× 1024). */
  minKbps: number;
  maxKbps: number;
  /** stream.burst_kb: KB (× 1024); 0 = no burst. */
  burstKb: number;
}

/** data-model.md, "settings". */
export const RATE_DEFAULTS: Readonly<RateSettings> = Object.freeze({ factor: 1.5, minKbps: 256, maxKbps: 2048, burstKb: 4096 });

/** The four values from the settings table; a value out of its range keeps its default alone. */
export function readRateSettings(db: Db): RateSettings {
  return {
    factor: readSetting(db, 'stream.rate_factor', RATE_DEFAULTS.factor, isNumIn(1, 4)),
    minKbps: readSetting(db, 'stream.rate_min_kbps', RATE_DEFAULTS.minKbps, isIntIn(64, 4096)),
    maxKbps: readSetting(db, 'stream.rate_max_kbps', RATE_DEFAULTS.maxKbps, isIntIn(256, 20480)),
    burstKb: readSetting(db, 'stream.burst_kb', RATE_DEFAULTS.burstKb, isIntIn(0, 65536)),
  };
}

const knownBitrate = (b: number | null): b is number => typeof b === 'number' && Number.isFinite(b) && b > 0;

/**
 * Bytes per second for a file of this bitrate (bits per second, as Jellyfin gives it). Unknown ->
 * the ceiling. A floor set above the ceiling loses: the ceiling is the protection. Route b uses the
 * bitrate of the original file.
 */
export function streamRate(bitrate: number | null, s: RateSettings): number {
  const max = s.maxKbps * 1024;
  if (!knownBitrate(bitrate)) return max;
  const min = Math.min(s.minKbps * 1024, max);
  return Math.floor(Math.min(max, Math.max(min, (bitrate / 8) * s.factor)));
}

/** FR-108: the ceiling cuts this file's rate, so it may stutter (contract 2, FileInfo.highBitrate). */
export function isHighBitrate(bitrate: number | null, s: RateSettings): boolean {
  return knownBitrate(bitrate) && (bitrate / 8) * s.factor > s.maxKbps * 1024;
}

/** Downloads (contract 5.4): dl.rate_kbps × 1024, and never a burst. */
export function downloadRate(kbps: number): number {
  return Math.floor(kbps * 1024);
}

// ---- The first burst ----

const FORGET_MS = 10 * 60_000;
const WINDOW_MS = 60_000;
const MAX_BURSTS = 6;
const SWEEP_MS = 60_000;

/** The requested bytes: bytes=start-end, end null for an open range (or no Range header: start 0). */
export interface ByteRange {
  start: number;
  end: number | null;
}

interface Seen {
  /** The previous request. */
  start: number;
  end: number | null;
  /** The burst it was given and the rate it was capped at, to estimate where an open range got to. */
  burst: number;
  rate: number;
  at: number;
  /** When the bursts of the last minute were given. */
  bursts: number[];
}

/**
 * Memory of the recent requests of each grant, in this process only (contract 5.4). Lost on a
 * restart, which costs at most one extra burst per grant. Grants unused for 10 minutes are
 * forgotten and swept away, so the map stays as small as the number of people watching.
 */
export class BurstTracker {
  private readonly now: () => number;
  private readonly seen = new Map<string, Seen>();
  private lastSweep: number;

  constructor(o: { now?: () => number } = {}) {
    this.now = o.now ?? Date.now;
    this.lastSweep = this.now();
  }

  /** Grants currently remembered. */
  get size(): number {
    return this.seen.size;
  }

  /**
   * The burst for this request, in bytes. key = the grant (one file for one address).
   * g.rate = the cap of this answer (bytes/s), g.burst = stream.burst_kb × 1024.
   */
  burst(key: string, range: ByteRange, g: { rate: number; burst: number }): number {
    const now = this.now();
    if (now - this.lastSweep >= SWEEP_MS) this.sweep(now);

    const start = Number.isFinite(range.start) && range.start > 0 ? range.start : 0;
    const end = range.end !== null && Number.isFinite(range.end) && range.end >= start ? range.end : null;
    const B = Number.isFinite(g.burst) && g.burst > 0 ? g.burst : 0;

    let prev = this.seen.get(key);
    if (prev && now - prev.at >= FORGET_MS) prev = undefined;

    let seek = true;
    if (prev) {
      const reach = prev.end !== null ? prev.end + 1 : prev.start + prev.burst + (prev.rate * (now - prev.at)) / 1000;
      seek = start < prev.start - B || start > reach + B;
    }
    const bursts = prev ? prev.bursts.filter((t) => now - t < WINDOW_MS) : [];
    const given = seek && B > 0 && bursts.length < MAX_BURSTS ? B : 0;
    if (given > 0) bursts.push(now);

    this.seen.set(key, { start, end, burst: given, rate: Number.isFinite(g.rate) && g.rate > 0 ? g.rate : 0, at: now, bursts });
    return given;
  }

  private sweep(now: number): void {
    for (const [k, s] of this.seen) if (now - s.at >= FORGET_MS) this.seen.delete(k);
    this.lastSweep = now;
  }
}
