// T070 — The registry of settings (data-model.md, "سجل الإعدادات"): every key the owner may change,
// its default, its range and where it applies. The backend checks every save against it (FR-303).
// The readers (playback/rate.ts, stream/authorize.ts, catalog/badges.ts, jellyfin/schedule.ts,
// server.ts) keep their own defaults and checks; tests/unit/settings-registry.test.ts proves that
// each of them takes exactly what this registry lets through, and falls back to the same default.
//
// `since`: a key whose effect does not exist yet is listed (so GET shows the whole table) but is
// refused when saved, with the task that brings it. As each task lands it removes its keys there:
//   T095/T096 community.*     T101 matches.enabled (done)
//   T105  trending.min_devices (done)     T107 suggest.min_rating
//   T110  dl.rate_kbps (becomes dl.rate_mbps), dl.allowed_exts (goes): story 10 as rewritten on 2026-12-03

import { DEFAULT_BLOCKED_AGENTS } from '../stream/blocklist.js';

export type SettingValue = number | boolean | string | string[];

export interface SettingDef {
  key: string;
  default: SettingValue | null;
  /** Numbers: the range; lists: the number of entries; text: the length. */
  min?: number;
  max?: number;
  unit?: 'KB/s' | 'KB' | 'GB' | 'x' | 'days' | 'minutes' | 'sessions' | 'connections' | 'devices' | 'per day' | null;
  /** A change needs "nginx -s reload" (the nginx settings manager, T071). */
  reload: boolean;
  /** Not in effect yet: saved values are refused until this task. */
  since?: string;
  /** Turns a value into what is stored, or explains why it is refused. */
  check: (v: unknown) => { ok: true; value: SettingValue } | { ok: false; why: string };
}

// ------------------------------------------------------------------ value checks
type Check = SettingDef['check'];
const ok = (value: SettingValue) => ({ ok: true as const, value });
const no = (why: string) => ({ ok: false as const, why });

const int = (min: number, max: number): Check => (v) =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max ? ok(v) : no(`a whole number from ${min} to ${max}`);
const num = (min: number, max: number, step = 0.1): Check => (v) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) return no(`a number from ${min} to ${max}`);
  // keep what the form shows: one decimal
  const r = Math.round(v / step) * step;
  return Math.abs(r - v) < 1e-9 ? ok(Number(r.toFixed(2))) : no(`steps of ${step}`);
};
const bool: Check = (v) => (typeof v === 'boolean' ? ok(v) : no('true or false'));
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/;
/** Text of min-max characters; `lines`: line breaks allowed (kept as \n). */
const text = (min: number, max: number, lines = false): Check => (v) => {
  if (typeof v !== 'string') return no('text');
  const t = v.normalize('NFC').replace(/\r\n?/g, '\n').trim();
  if ([...t].length < min || [...t].length > max) return no(`${min} to ${max} characters`);
  if (CONTROL.test(lines ? t.replace(/\n/g, '') : t)) return no(lines ? 'no control characters (line breaks are fine)' : 'no control characters');
  return ok(t);
};
const clock: Check = (v) => (typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v) ? ok(v) : no('HH:MM (Yemen time)'));

/** stream.blocked_agents: 0-200 entries of 2-60 characters; trimmed, lower case, each once. */
const agents: Check = (v) => {
  if (!Array.isArray(v)) return no('a list');
  const out: string[] = [];
  for (const x of v) {
    if (typeof x !== 'string') return no('a list of texts');
    const a = x.trim().toLowerCase();
    if (a.length < 2 || a.length > 60) return no(`each entry 2 to 60 characters ("${a.slice(0, 20)}")`);
    if (CONTROL.test(a)) return no('no control characters');
    if (!out.includes(a)) out.push(a);
  }
  return out.length <= 200 ? ok(out) : no('at most 200 entries');
};
/** dl.allowed_exts: up to 30 extensions with their dot, lower case. */
const exts: Check = (v) => {
  if (!Array.isArray(v) || v.length > 30) return no('a list of at most 30 extensions');
  const out: string[] = [];
  for (const x of v) {
    const e = typeof x === 'string' ? x.trim().toLowerCase() : '';
    if (!/^\.[a-z0-9]{1,10}$/.test(e)) return no(`an extension with its dot, like ".apk" ("${String(x).slice(0, 12)}")`);
    if (!out.includes(e)) out.push(e);
  }
  return ok(out);
};
/** live.dir: nginx/manager.ts checks that nginx can take the path and that the folder exists. */
const folder: Check = (v) => (typeof v === 'string' && v.trim() !== '' ? ok(v.trim()) : no('a folder on the server'));

// ------------------------------------------------------------------ the registry
const def = (key: string, d: SettingValue | null, check: Check, o: Partial<Omit<SettingDef, 'key' | 'default' | 'check'>> = {}): SettingDef => ({ key, default: d, check, reload: false, unit: null, ...o });

export const SETTINGS: readonly SettingDef[] = Object.freeze([
  def('stream.rate_factor', 1.5, num(1, 4), { min: 1, max: 4, unit: 'x' }),
  def('stream.rate_min_kbps', 256, int(64, 4096), { min: 64, max: 4096, unit: 'KB/s' }),
  def('stream.rate_max_kbps', 2048, int(256, 20480), { min: 256, max: 20480, unit: 'KB/s' }),
  def('stream.burst_kb', 4096, int(0, 65536), { min: 0, max: 65536, unit: 'KB' }),
  def('stream.conn_per_client', 3, int(1, 10), { min: 1, max: 10, unit: 'connections', reload: true }),
  def('stream.remux_max_sessions', 10, int(0, 40), { min: 0, max: 40, unit: 'sessions' }),
  def('stream.blocked_agents', [...DEFAULT_BLOCKED_AGENTS], agents, { min: 0, max: 200 }),
  def('dl.rate_kbps', 1024, int(64, 10240), { min: 64, max: 10240, unit: 'KB/s', since: 'T109' }),
  def('dl.conn_per_client', 2, int(1, 6), { min: 1, max: 6, unit: 'connections', reload: true }),
  def('dl.allowed_exts', ['.exe', '.zip', '.rar', '.apk'], exts, { min: 0, max: 30, since: 'T109' }),
  def('maintenance.enabled', false, bool),
  def('maintenance.message', 'الاستراحة متوقفة مؤقتاً للصيانة، نعود قريباً.', text(1, 300, true), { min: 1, max: 300 }),
  def('maintenance.live_exempt', true, bool),
  def('live.dir', null, folder, { reload: true }),
  def('badges.new_days', 14, int(1, 90), { min: 1, max: 90, unit: 'days' }),
  def('suggest.min_rating', 7.0, num(0, 10), { min: 0, max: 10, since: 'T107' }),
  def('trending.min_devices', 3, int(1, 50), { min: 1, max: 50, unit: 'devices' }),
  def('community.requests_per_day', 5, int(1, 50), { min: 1, max: 50, unit: 'per day' }),
  def('community.reports_per_day', 10, int(1, 50), { min: 1, max: 50, unit: 'per day' }),
  def('matches.enabled', false, bool),
  def('sync.interval_min', 15, int(5, 120), { min: 5, max: 120, unit: 'minutes' }),
  def('sync.nightly_at', '04:00', clock),
  def('remux.temp_max_gb', 50, int(5, 500), { min: 5, max: 500, unit: 'GB' }),
]);

export const REGISTRY: ReadonlyMap<string, SettingDef> = new Map(SETTINGS.map((d) => [d.key, d]));

/**
 * Checks that only make sense between keys, on the values after the save:
 * the floor of the speed may not be above its ceiling.
 */
export function crossCheck(after: (key: string) => unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const min = after('stream.rate_min_kbps');
  const max = after('stream.rate_max_kbps');
  if (typeof min === 'number' && typeof max === 'number' && min > max) out['stream.rate_min_kbps'] = `not above stream.rate_max_kbps (${max})`;
  return out;
}
