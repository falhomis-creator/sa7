// T110 — How fast may this file be downloaded? (FR-1504; contract 5.4; data-model.md
// "006_downloads", decisions ش3 and ش7 to ش10, and ر1: the ceiling of the ratio mode.)
//
// The policy is chosen like the permission, one level higher: the most specific level that is not
// "inherit" decides.
//
//   the episode (episode_overrides)  <- the title (title_overrides)  <- the section (sections)
//     <- the tab (tabs)  <- the general setting (dl.rate_mode with dl.rate_mbps or dl.rate_percent)
//
// A policy is a fixed speed in MB/s (0 = no cap), or a share of the video's length: the download
// takes that percentage of the time the video plays, whatever its size.
//
//   fixed:  budget = value × 1,048,576                              bytes/s; 0 = no cap
//   ratio:  budget = size ÷ (duration_s × percent ÷ 100)            from the file asked for (ش10 ب)
//           no size or no length known: budget = dl.rate_mbps × 1,048,576   (ش10 أ)
//           and never above dl.ratio_max_mbps × 1,048,576 (0 = no ceiling)  (ر1)
//   one connection: rate = max(budget ÷ dl.conn_per_client, 102,400)   the floor last (ش10 ج)
//           no cap: rate = 0, nothing divided and no floor
//
// The budget is what ONE subscriber may pull from the download path, however many downloads he
// opens: nginx lets him open dl.conn_per_client at a time, and each gets its share (ش3). Nothing
// here reads stream.* and nothing of it enters the speed of watching or of the live channels.
// Computed at every request on /dl/, so a change at any level applies from the next request, a
// resumed download included, without any nginx reload.

import type { Db } from '../db/db.js';
import { isIntIn, isNumIn, readSetting } from '../settings/read.js';

export const MB = 1_048_576;
/** ش9: below this a phone's browser gives the connection up. */
export const FLOOR_BPS = 102_400;
export const FIXED_MAX_MBPS = 100;
export const RATIO_MIN = 5;
export const RATIO_MAX = 200;

export type RateMode = 'fixed' | 'ratio';
/** fixed: MB/s, 0 = no cap. ratio: percent of the video's length. */
export interface RatePolicy {
  mode: RateMode;
  value: number;
}
/** What one level holds: a policy of its own, or "as the level above". */
export type RateChoice = RatePolicy | { mode: 'inherit'; value: null };
export type RateFrom = 'global' | 'tab' | 'section' | 'title' | 'episode';
export interface EffectiveRate extends RatePolicy {
  from: RateFrom;
}

export const INHERIT: RateChoice = Object.freeze({ mode: 'inherit', value: null });

// ---- The general setting ----

export interface DownloadSettings {
  /** dl.rate_mode */
  mode: RateMode;
  /** dl.rate_mbps: the general fixed speed; also what the ratio mode falls back to. Kept whatever the mode. */
  mbps: number;
  /** dl.rate_percent */
  percent: number;
  /** dl.ratio_max_mbps: the ceiling of the ratio mode, 0 = none. */
  ratioMaxMbps: number;
  /** dl.conn_per_client: downloads at the same time per address (nginx enforces it). */
  conn: number;
}

/** data-model.md, "سجل الإعدادات". */
export const DOWNLOAD_DEFAULTS: Readonly<DownloadSettings> = Object.freeze({ mode: 'fixed', mbps: 1, percent: 50, ratioMaxMbps: 4, conn: 1 });

const isMode = (v: unknown): v is RateMode => v === 'fixed' || v === 'ratio';
/** MB/s as the registry stores it: 0 to 100 in steps of 0.1. */
const isMbps = (v: unknown): v is number => isNumIn(0, FIXED_MAX_MBPS)(v) && Math.abs(Math.round(v * 10) / 10 - v) < 1e-9;

/** The five values from the settings table; a value out of its range keeps its default alone. */
export function readDownloadSettings(db: Db): DownloadSettings {
  return {
    mode: readSetting(db, 'dl.rate_mode', DOWNLOAD_DEFAULTS.mode, isMode),
    mbps: readSetting(db, 'dl.rate_mbps', DOWNLOAD_DEFAULTS.mbps, isMbps),
    percent: readSetting(db, 'dl.rate_percent', DOWNLOAD_DEFAULTS.percent, isIntIn(RATIO_MIN, RATIO_MAX)),
    ratioMaxMbps: readSetting(db, 'dl.ratio_max_mbps', DOWNLOAD_DEFAULTS.ratioMaxMbps, isMbps),
    conn: readSetting(db, 'dl.conn_per_client', DOWNLOAD_DEFAULTS.conn, isIntIn(1, 6)),
  };
}

/** The top of the chain: it never inherits. */
export function generalPolicy(s: DownloadSettings): RatePolicy {
  return s.mode === 'ratio' ? { mode: 'ratio', value: s.percent } : { mode: 'fixed', value: s.mbps };
}

// ---- The levels ----

/**
 * The policy columns of the three stored levels above an episode, for a SELECT over titles t,
 * sections s and the LEFT JOINed title_overrides o. The tab's are NULL for a section in no tab.
 */
export const RATE_COLUMNS = `(SELECT tb.download_rate_mode FROM tabs tb WHERE tb.id = s.tab_id) AS rt_tab_mode,
  (SELECT tb.download_rate_value FROM tabs tb WHERE tb.id = s.tab_id) AS rt_tab_value,
  s.download_rate_mode AS rt_section_mode, s.download_rate_value AS rt_section_value,
  o.download_rate_mode AS rt_title_mode, o.download_rate_value AS rt_title_value`;

export interface RateLevels {
  rt_tab_mode: string | null;
  rt_tab_value: number | null;
  rt_section_mode: string;
  rt_section_value: number | null;
  rt_title_mode: string | null;
  rt_title_value: number | null;
}

/** A stored pair as a choice; anything that is not a whole policy is "inherit". */
export function choiceOf(mode: string | null | undefined, value: number | null | undefined): RateChoice {
  return (mode === 'fixed' || mode === 'ratio') && typeof value === 'number' ? { mode, value } : INHERIT;
}

/** The first level that has a policy of its own, from the most specific; the general setting at the end. */
export function resolveRate(levels: readonly (readonly [RateFrom, RateChoice])[], general: RatePolicy): EffectiveRate {
  for (const [from, c] of levels) if (c.mode !== 'inherit') return { mode: c.mode, value: c.value, from };
  return { ...general, from: 'global' };
}

/** A title's policy (episode: the one episode's own choice, when the file is an episode's). */
export function effectiveRate(l: RateLevels, s: DownloadSettings, episode?: RateChoice): EffectiveRate {
  return resolveRate(
    [
      ['episode', episode ?? INHERIT],
      ['title', choiceOf(l.rt_title_mode, l.rt_title_value)],
      ['section', choiceOf(l.rt_section_mode, l.rt_section_value)],
      ['tab', choiceOf(l.rt_tab_mode, l.rt_tab_value)],
    ],
    generalPolicy(s),
  );
}

// ---- The numbers ----

const known = (n: number | null | undefined): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/** What one subscriber may pull for this file, bytes/s; 0 = no cap. */
export function downloadBudget(p: RatePolicy, file: { size: number | null; duration_s: number | null }, s: DownloadSettings): number {
  if (p.mode === 'fixed') return p.value * MB;
  if (!known(file.size) || !known(file.duration_s)) return s.mbps * MB;
  const budget = file.size / (file.duration_s * (p.value / 100));
  return s.ratioMaxMbps > 0 ? Math.min(budget, s.ratioMaxMbps * MB) : budget;
}

/** X-Accel-Limit-Rate of one connection, bytes/s, whole; 0 = no cap. */
export function connectionRate(budget: number, conn: number): number {
  if (!(budget > 0)) return 0;
  return Math.floor(Math.max(budget / conn, FLOOR_BPS));
}

/** Policy, file and settings to the speed of one connection. */
export function downloadRate(p: RatePolicy, file: { size: number | null; duration_s: number | null }, s: DownloadSettings): number {
  return connectionRate(downloadBudget(p, file, s), s.conn);
}

/** How long one download of this file takes at that speed, seconds; null: no cap, or the size is not known. */
export function downloadSeconds(size: number | null, rate: number): number | null {
  return known(size) && rate > 0 ? Math.ceil(size / rate) : null;
}

const HOUR = 3600;
/**
 * Lifetime of a d grant (contract 4.2, ش10 هـ): the time the download takes at the speed computed
 * when the link is issued × 1.5 + half an hour, between 1 and 24 hours; 6 hours when there is no
 * cap or the size is not known.
 */
export function downloadTtl(size: number | null, rate: number): number {
  const seconds = downloadSeconds(size, rate);
  if (seconds === null) return 6 * HOUR;
  return Math.round(Math.min(24 * HOUR, Math.max(HOUR, seconds * 1.5 + HOUR / 2)));
}

// ---- What the owner sends for one level (contract 6.2, 6.6) ----

/**
 * { mode, value } as the admin pages send it, checked: "inherit" without a value; "fixed" 0 or
 * 0.1-100 MB/s in steps of 0.1; "ratio" a whole percentage from 5 to 200. Returns why it is refused.
 */
export function parseRateChoice(v: unknown): { ok: true; choice: RateChoice } | { ok: false; why: string } {
  if (typeof v !== 'object' || v === null) return { ok: false, why: '{ "mode": "inherit" | "fixed" | "ratio", "value": number | null }' };
  const o = v as Record<string, unknown>;
  if (Object.keys(o).some((k) => k !== 'mode' && k !== 'value')) return { ok: false, why: 'only mode and value' };
  if (o.mode === 'inherit') return o.value === null || o.value === undefined ? { ok: true, choice: INHERIT } : { ok: false, why: 'no value with "inherit"' };
  if (o.mode === 'fixed') {
    return isMbps(o.value) ? { ok: true, choice: { mode: 'fixed', value: Math.round(o.value * 10) / 10 } } : { ok: false, why: `MB/s: 0 (no cap) or 0.1 to ${FIXED_MAX_MBPS}, in steps of 0.1` };
  }
  if (o.mode === 'ratio') {
    return isIntIn(RATIO_MIN, RATIO_MAX)(o.value) ? { ok: true, choice: { mode: 'ratio', value: o.value } } : { ok: false, why: `a whole percentage from ${RATIO_MIN} to ${RATIO_MAX}` };
  }
  return { ok: false, why: 'mode: inherit, fixed or ratio' };
}
