// T070 — The registry of settings (data-model.md, "سجل الإعدادات"): every key the owner may change,
// its default, its range and where it applies. The backend checks every save against it (FR-303).
// The readers (playback/rate.ts, stream/authorize.ts, catalog/badges.ts, jellyfin/schedule.ts,
// server.ts) keep their own defaults and checks; tests/unit/settings-registry.test.ts proves that
// each of them takes exactly what this registry lets through, and falls back to the same default.
//
// `since`: a key whose effect does not exist yet is listed (so GET shows the whole table) but is
// refused when saved, with the task that brings it. As each task lands it removes its keys there:
//   T095/T096 community.*     T101 matches.enabled (done)
//   T105  trending.min_devices (done)     T107 suggest.min_rating (done)
//   T110  dl.rate_kbps became dl.rate_mode, dl.rate_mbps and dl.rate_percent (with dl.ratio_max_mbps),
//         dl.allowed_exts went: story 10 as rewritten on 2026-12-03 (done). No key waits for a task now.

import { MINUTES_MAX, MINUTES_MIN, PARALLEL_MAX } from '../nas/tree.js';
import { cleanIgnore, cleanShares, DEFAULT_IGNORE, DEFAULT_SHARES, IGNORE_MAX, SHARES_MAX } from '../nas/watch.js';
import { DEFAULT_BLOCKED_AGENTS } from '../stream/blocklist.js';

export type SettingValue = number | boolean | string | string[];

export interface SettingDef {
  key: string;
  default: SettingValue | null;
  /** Numbers: the range; lists: the number of entries; text: the length. */
  min?: number;
  max?: number;
  unit?: 'KB/s' | 'MB/s' | '%' | 'KB' | 'GB' | 'x' | 'days' | 'minutes' | 'sessions' | 'connections' | 'devices' | 'per day' | 'hours' | null;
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
const oneOf = (...allowed: string[]): Check => (v) => (typeof v === 'string' && allowed.includes(v) ? ok(v) : no(`one of: ${allowed.join(', ')}`));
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
/** nas.watch_shares and nas.watch_ignore (decision ق-02): the lists as nas/watch.ts reads them. */
const shares: Check = (v) => {
  const s = cleanShares(v);
  return s ? ok(s) : no(`1 to ${SHARES_MAX} share names (letters, digits, . _ -)`);
};
const folderNames: Check = (v) => {
  const s = cleanIgnore(v);
  return s ? ok(s) : no(`at most ${IGNORE_MAX} folder names of 1 to 120 characters, without / or \\`);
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
  // The general download speed policy, the top of the chain (downloads/rate.ts): all at once, no reload.
  def('dl.rate_mode', 'fixed', oneOf('fixed', 'ratio')),
  def('dl.rate_mbps', 1, num(0, 100), { min: 0, max: 100, unit: 'MB/s' }),
  def('dl.rate_percent', 50, int(5, 200), { min: 5, max: 200, unit: '%' }),
  def('dl.ratio_max_mbps', 4, num(0, 100), { min: 0, max: 100, unit: 'MB/s' }),
  def('dl.conn_per_client', 1, int(1, 6), { min: 1, max: 6, unit: 'connections', reload: true }),
  def('maintenance.enabled', false, bool),
  def('maintenance.message', 'الاستراحة متوقفة مؤقتاً للصيانة، نعود قريباً.', text(1, 300, true), { min: 1, max: 300 }),
  def('maintenance.live_exempt', true, bool),
  def('live.dir', null, folder, { reload: true }),
  def('badges.new_days', 14, int(1, 90), { min: 1, max: 90, unit: 'days' }),
  def('suggest.min_rating', 7.0, num(0, 10), { min: 0, max: 10 }),
  def('trending.min_devices', 3, int(1, 50), { min: 1, max: 50, unit: 'devices' }),
  def('community.requests_per_day', 5, int(1, 50), { min: 1, max: 50, unit: 'per day' }),
  def('community.reports_per_day', 10, int(1, 50), { min: 1, max: 50, unit: 'per day' }),
  def('matches.enabled', false, bool),
  def('sync.interval_min', 15, int(5, 120), { min: 5, max: 120, unit: 'minutes' }),
  def('sync.nightly_at', '04:00', clock),
  def('remux.temp_max_gb', 50, int(5, 500), { min: 5, max: 500, unit: 'GB' }),
  // decision ق-02: the look for folders on the NAS that no library holds
  def('nas.watch_enabled', true, bool),
  def('nas.watch_shares', [...DEFAULT_SHARES], shares, { min: 1, max: SHARES_MAX }),
  def('nas.watch_ignore', [...DEFAULT_IGNORE], folderNames, { min: 0, max: IGNORE_MAX }),
  // decision ق-14 (T137.2): the picture of the NAS's folders (nas/tree.ts reads them)
  def('nas.tree_enabled', true, bool),
  def('nas.tree_parallel', 1, int(1, PARALLEL_MAX), { min: 1, max: PARALLEL_MAX }),
  def('nas.tree_max_minutes', 60, int(MINUTES_MIN, MINUTES_MAX), { min: MINUTES_MIN, max: MINUTES_MAX, unit: 'minutes' }),
  // decision ق-11 (T129.1): the free cards. Off until the owner turns them on (cards/settings.ts reads them).
  def('cards.enabled', false, bool),
  def('cards.daily_cap', 0, int(0, 100000), { min: 0, max: 100000, unit: 'per day' }),
  def('cards.repeat_block', true, bool),
  def('cards.repeat_days', 7, int(1, 365), { min: 1, max: 365, unit: 'days' }),
  def('cards.repeat_by', 'either', oneOf('either', 'device')),
  // T129.3: the lucky hour (cards/lucky.ts reads them)
  def('cards.lucky.enabled', false, bool),
  def('cards.lucky.start', '21:00', clock),
  def('cards.lucky.count', 20, int(1, 10000), { min: 1, max: 10000 }),
  def('cards.lucky.minutes', 60, int(5, 720), { min: 5, max: 720, unit: 'minutes' }),
  def('cards.lucky.pool', null, int(1, 999_999_999), { min: 1, max: 999_999_999 }),
  // T129.4: the hidden treasure (cards/treasure.ts reads them)
  def('cards.treasure.enabled', false, bool),
  def('cards.treasure.seconds', 120, int(10, 3600), { min: 10, max: 3600 }),
  def('cards.treasure.chance', 20, int(1, 100), { min: 1, max: 100, unit: '%' }),
  def('cards.treasure.daily', 0, int(0, 100000), { min: 0, max: 100000, unit: 'per day' }),
  def('cards.treasure.pool', null, int(1, 999_999_999), { min: 1, max: 999_999_999 }),
  // T130.1: watchers only (cards.treasure.pages went: the watching is the condition), downloaders left out, the owner's texts
  def('cards.treasure.dl_block', true, bool),
  def('cards.treasure.dl_gb', 2, num(0.5, 1000, 0.5), { min: 0.5, max: 1000, unit: 'GB' }),
  def('cards.treasure.dl_hours', 24, int(1, 168), { min: 1, max: 168, unit: 'hours' }),
  def('cards.treasure.note', 'شاهد فيلماً أو حلقة، وقد تظهر لك «هدية المشاهدة» عند خروجك من المشغّل: صندوق فيه كرت مجاني.', text(0, 300, true), { min: 0, max: 300 }),
  def('cards.treasure.dl_note', 'هدية المشاهدة متوقفة مؤقتاً لهذا الجهاز لأن تحميله تجاوز الحد. تعود تلقائياً بعد انتهاء المدة.', text(0, 300, true), { min: 0, max: 300 }),
  // T129.5: the match prediction (cards/predict.ts reads it)
  def('cards.predict.enabled', false, bool),
  // T131.2: the owner's general text over the predictions (ق-11.93); empty: none
  def('cards.predict.note', 'توقّع نتيجة المباراة قبل صافرة البداية، وقد تربح كرتاً مجانياً. بالتوفيق!', text(0, 300, true), { min: 0, max: 300 }),
  // T134: how long the exact score's winners are named on the home page, from the result (ق-11.110)
  def('cards.predict.winners_hours', 24, int(0, 720), { min: 0, max: 720, unit: 'hours' }),
  // T141.1: the raffle (cards/raffle.ts reads them): its switch, and how long a drawn round's winners are named (ق-11.119)
  def('cards.raffle.enabled', false, bool),
  def('cards.raffle.winners_hours', 24, int(0, 720), { min: 0, max: 720, unit: 'hours' }),
  // T141.7 (ق-11.148): the days a raffle's winner is left out of the raffles' draws, silently; the raffle's own, apart from cards.repeat_days; 0: nobody
  def('cards.raffle.repeat_days', 3, int(0, 365), { min: 0, max: 365, unit: 'days' }),
  // T135.1 (ق-12): «نافذة الهوتسبوت», the file the MikroTik pages read (hotspot/promo.ts reads them)
  def('hotspot.promo.enabled', true, bool),
  def('hotspot.promo.note', 'أفلام ومسلسلات وقنوات مباشرة في انتظارك داخل «استراحة نت صح».', text(0, 200, true), { min: 0, max: 200 }),
  def('hotspot.promo.cap_hours', 0, int(0, 72), { min: 0, max: 72, unit: 'hours' }),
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
