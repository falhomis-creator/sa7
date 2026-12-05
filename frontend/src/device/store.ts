// Data kept on the subscriber's phone (data-model.md, "بيانات الجهاز"): one versioned key in
// localStorage. Nothing of it is ever sent to the server (FR-503): two phones on the same line see
// nothing of each other. Fields this file does not know are kept as they are.
//
// One exception since the owner's decision ق-01 (2026-12-05): `id`, a random name of this phone,
// made at the first press on "تحميل" and sent with the request for a download link only
// (deviceId()). It says nothing of what the phone watched; it tells the owner's panel that two
// downloads are the same phone when its address changed. "امسح بياناتي" removes it with the rest.
//
// T084 adds what "continue watching" and the favourites stand on (FR-501, FR-502, FR-505, FR-506):
//   - progress: where each film or episode was left, 200 at most (the oldest go first). Less than
//     two minutes in is not worth remembering; past 95% the work is finished and is forgotten.
//   - lastEpisode: the episode last opened of each series, 300 series at most.
//   - favorites: 500 at most (the oldest go first).
//   - clearDevice: everything this phone remembers, gone.
// What is read from storage is checked piece by piece: something odd there (an older build, a
// hand, another program) is passed over, never an error on the screen.
//
// localStorage can be missing or refuse to write (private browsing, storage turned off, full):
// then the data lives in memory for the visit, and nothing fails.

export const DEVICE_KEY = 'sa7.device';

export interface DevicePrefs {
  /** "vlc": always play in VLC on this phone (FR-106). */
  player?: 'auto' | 'vlc';
  [key: string]: unknown;
}
export interface DeviceData {
  v: 1;
  prefs?: DevicePrefs;
  [key: string]: unknown;
}

let memory: DeviceData | null = null;

// ---- who wants to know that something changed (useDevice.ts): this tab's own writes, and another
// tab of the portal writing the same key
let version = 0;
const listeners = new Set<() => void>();
let watchingTabs = false;
function changed(): void {
  version++;
  for (const l of [...listeners]) l();
}
export function subscribeDevice(listener: () => void): () => void {
  if (!watchingTabs && typeof window !== 'undefined') {
    watchingTabs = true;
    window.addEventListener('storage', (e) => {
      // key null: the whole storage was cleared
      if (e.key === DEVICE_KEY || e.key === null) changed();
    });
  }
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
/** A number that grows with every change: what a component compares to know it must read again. */
export const deviceVersion = (): number => version;

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

export function readDevice(): DeviceData {
  if (memory) return memory;
  try {
    const raw = localStorage.getItem(DEVICE_KEY);
    if (raw) {
      const data: unknown = JSON.parse(raw);
      if (isRecord(data) && data.v === 1) return data as DeviceData;
    }
  } catch {
    // no storage, or something unreadable in it: start afresh
  }
  return { v: 1 };
}

export function updateDevice(change: (d: DeviceData) => DeviceData): void {
  const next = change(readDevice());
  try {
    localStorage.setItem(DEVICE_KEY, JSON.stringify(next));
    memory = null;
  } catch {
    memory = next;
  }
  changed();
}

/** "امسح بياناتي من هذا الجهاز" (FR-506): positions, favourites, preferences, everything. */
export function clearDevice(): void {
  memory = null;
  try {
    localStorage.removeItem(DEVICE_KEY);
  } catch {
    // no storage: what was kept in memory is gone already
  }
  changed();
}

// ---------------------------------------------------------------- the phone's random id (decision ق-01.1)
/** 16 random bytes as 22 characters of base64url: what the backend takes as a device id. */
export const DEVICE_ID = /^[A-Za-z0-9_-]{22}$/;

function randomId(): string {
  const bytes = new Uint8Array(16);
  // getRandomValues works on plain http too (only crypto.subtle needs https)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(bytes);
  else for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * This phone's id, made the first time it is asked for and kept with the rest. Without storage it
 * lasts for the visit. Something else under `id` (another program, a hand) is replaced.
 */
export function deviceId(): string {
  const kept = readDevice().id;
  if (typeof kept === 'string' && DEVICE_ID.test(kept)) return kept;
  const id = randomId();
  updateDevice((d) => ({ ...d, id }));
  return id;
}

// ---------------------------------------------------------------- positions (FR-501, FR-505)
export const PROGRESS_MAX = 200;
export const LAST_EPISODE_MAX = 300;
export const FAVORITES_MAX = 500;
/** Less than this from the start is not a place worth coming back to. */
export const RESUME_MIN_S = 120;
/** Past this share of the length the work is finished (the credits). */
export const RESUME_MAX_RATIO = 0.95;

export interface Progress {
  /** The work: the film itself, or the series of an episode. */
  t: string;
  /** Seconds from the start. */
  pos: number;
  /** Length in seconds. */
  dur: number;
  /** When it was saved, in seconds since 1970. */
  at: number;
}
export interface Watching extends Progress {
  /** The film or the episode to play. */
  id: string;
}

const isId = (x: unknown): x is string => typeof x === 'string' && x.length > 0 && x.length <= 64;
const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const nowS = (): number => Math.floor(Date.now() / 1000);
const worthResuming = (pos: number, dur: number): boolean => dur > 0 && pos >= RESUME_MIN_S && pos <= dur * RESUME_MAX_RATIO;

function asProgress(x: unknown): Progress | null {
  if (!isRecord(x) || !isId(x.t) || !isCount(x.pos) || !isCount(x.dur) || !isCount(x.at)) return null;
  return worthResuming(x.pos, x.dur) ? { t: x.t, pos: x.pos, dur: x.dur, at: x.at } : null;
}
/** The positions kept on this phone that can be trusted, by film or episode. */
function progressMap(d: DeviceData): Record<string, Progress> {
  const out: Record<string, Progress> = {};
  if (!isRecord(d.progress)) return out;
  for (const [id, raw] of Object.entries(d.progress)) {
    const p = isId(id) ? asProgress(raw) : null;
    if (p) out[id] = p;
  }
  return out;
}
function lastEpisodeMap(d: DeviceData): Record<string, string> {
  const out: Record<string, string> = {};
  if (!isRecord(d.lastEpisode)) return out;
  for (const [t, e] of Object.entries(d.lastEpisode)) if (isId(t) && isId(e)) out[t] = e;
  return out;
}

/** Where this film or episode was left, or null. */
export function progressOf(id: string): Progress | null {
  return progressMap(readDevice())[id] ?? null;
}

/**
 * Called by the player as a film or an episode plays (T085).
 *   "saved"    the place is remembered
 *   "finished" past 95%: the place is forgotten, the work leaves "continue watching"
 *   "ignored"  the first two minutes, or a length not known yet: nothing changes
 * An episode (id differs from titleId) is also remembered as the last one of its series.
 */
export function saveProgress(id: string, titleId: string, pos: number, dur: number, at: number = nowS()): 'saved' | 'finished' | 'ignored' {
  if (!isId(id) || !isId(titleId) || !isCount(pos) || !isCount(dur) || dur === 0) return 'ignored';
  const finished = pos > dur * RESUME_MAX_RATIO;
  if (!finished && pos < RESUME_MIN_S) return 'ignored';
  updateDevice((d) => {
    const progress = progressMap(d);
    delete progress[id];
    if (!finished) {
      progress[id] = { t: titleId, pos: Math.floor(pos), dur: Math.floor(dur), at };
      const ids = Object.keys(progress);
      if (ids.length > PROGRESS_MAX) {
        ids.sort((a, b) => (progress[a] as Progress).at - (progress[b] as Progress).at);
        for (const old of ids.slice(0, ids.length - PROGRESS_MAX)) delete progress[old];
      }
    }
    const next: DeviceData = { ...d, progress };
    if (id !== titleId) next.lastEpisode = withLastEpisode(lastEpisodeMap(d), titleId, id);
    return next;
  });
  return finished ? 'finished' : 'saved';
}

/** "من البداية": the place of one film or episode is forgotten. */
export function clearProgress(id: string): void {
  if (!progressOf(id)) return;
  updateDevice((d) => {
    const progress = progressMap(d);
    delete progress[id];
    return { ...d, progress };
  });
}

/** The row "أكمل المشاهدة": the newest first, one entry per work (of a series, its newest episode). */
export function continueWatching(): Watching[] {
  const all = Object.entries(progressMap(readDevice())).map(([id, p]) => ({ id, ...p }));
  all.sort((a, b) => b.at - a.at);
  const seen = new Set<string>();
  return all.filter((w) => (seen.has(w.t) ? false : (seen.add(w.t), true)));
}

function withLastEpisode(map: Record<string, string>, titleId: string, episodeId: string): Record<string, string> {
  // taken out and put back: the series opened last is the last key, the oldest ones are the first
  const { [titleId]: _gone, ...rest } = map;
  const next = { ...rest, [titleId]: episodeId };
  const keys = Object.keys(next);
  for (const old of keys.slice(0, Math.max(0, keys.length - LAST_EPISODE_MAX))) delete next[old];
  return next;
}

/** The episode last opened of a series ("تابع الحلقة كذا", FR-505), or null. */
export function lastEpisode(titleId: string): string | null {
  return lastEpisodeMap(readDevice())[titleId] ?? null;
}

/** An episode opened where the portal cannot follow the minute (an outside player, FR-504). */
export function setLastEpisode(titleId: string, episodeId: string): void {
  if (!isId(titleId) || !isId(episodeId) || lastEpisode(titleId) === episodeId) return;
  updateDevice((d) => ({ ...d, lastEpisode: withLastEpisode(lastEpisodeMap(d), titleId, episodeId) }));
}

// ---------------------------------------------------------------- favourites (FR-502)
function favoriteList(d: DeviceData): string[] {
  return Array.isArray(d.favorites) ? [...new Set(d.favorites.filter(isId))] : [];
}

/** The favourites of this phone, the one added last first. */
export function favorites(): string[] {
  return favoriteList(readDevice()).reverse();
}

export function isFavorite(titleId: string): boolean {
  return favoriteList(readDevice()).includes(titleId);
}

/** A favourite that is no longer in the catalogue leaves the phone (contract 3.6). */
export function removeFavorite(titleId: string): void {
  if (!isFavorite(titleId)) return;
  updateDevice((d) => ({ ...d, favorites: favoriteList(d).filter((f) => f !== titleId) }));
}

/** The heart: adds or removes, and says whether the work is a favourite now. */
export function toggleFavorite(titleId: string): boolean {
  if (!isId(titleId)) return false;
  const adding = !isFavorite(titleId);
  updateDevice((d) => {
    const list = favoriteList(d).filter((f) => f !== titleId);
    if (adding) list.push(titleId);
    return { ...d, favorites: list.slice(-FAVORITES_MAX) };
  });
  return adding;
}

/** The live channel last opened on this phone (FR-1402), or null. */
export function lastChannel(): number | null {
  const live = readDevice().live;
  const id = isRecord(live) ? live.lastChannelId : null;
  return typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : null;
}

export function setLastChannel(id: number): void {
  if (lastChannel() === id) return;
  updateDevice((d) => ({ ...d, live: { ...(isRecord(d.live) ? d.live : {}), lastChannelId: id } }));
}

export function playerPref(): 'auto' | 'vlc' {
  return readDevice().prefs?.player === 'vlc' ? 'vlc' : 'auto';
}

export function setPlayerPref(player: 'auto' | 'vlc'): void {
  updateDevice((d) => ({ ...d, prefs: { ...(isRecord(d.prefs) ? d.prefs : {}), player } }));
}

// ---------------------------------------------------------------- "أضف للشاشة الرئيسية" (T092)
const VISIT_KEY = 'sa7.visit';
let visitCounted = false;

/** Counts this visit once (a visit: the portal opened in a tab; reloading it is the same visit). */
export function countVisit(): void {
  if (visitCounted) return;
  visitCounted = true;
  try {
    if (sessionStorage.getItem(VISIT_KEY)) return;
    sessionStorage.setItem(VISIT_KEY, '1');
  } catch {
    // no session storage: every load is a visit
  }
  updateDevice((d) => ({ ...d, visits: Math.min(visits() + 1, 1_000_000) }));
}
/** For tests: forget that this page counted its visit. */
export function forgetVisitCounted(): void {
  visitCounted = false;
}

/** Visits of the portal on this phone. */
export function visits(): number {
  const v = readDevice().visits;
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : 0;
}

/** Until when (seconds since 1970) the card is not shown; 0 when it may be. */
export function homeCardSnoozedUntil(): number {
  const u = readDevice().a2hsUntil;
  return typeof u === 'number' && Number.isFinite(u) && u > 0 ? u : 0;
}

/** The card is put away for so many days. */
export function snoozeHomeCard(days: number, now: number = Date.now()): void {
  updateDevice((d) => ({ ...d, a2hsUntil: Math.floor(now / 1000) + days * 86_400 }));
}

// ---------------------------------------------------------------- announcements (T094, FR-1302)
export const DISMISSED_MAX = 50;

function dismissedMap(d: DeviceData): Record<string, number> {
  const out: Record<string, number> = {};
  if (!isRecord(d.dismissed)) return out;
  for (const [id, v] of Object.entries(d.dismissed)) if (/^\d{1,9}$/.test(id) && isCount(v)) out[id] = v;
  return out;
}

/** This announcement, at this version, was closed on this phone. An edited text is a new version. */
export function isDismissed(id: number, version: number): boolean {
  return dismissedMap(readDevice())[String(id)] === version;
}

/** Closed on this phone; the oldest closings are forgotten past DISMISSED_MAX (those announcements are long gone). */
export function dismissAnnouncement(id: number, version: number): void {
  updateDevice((d) => {
    const map = dismissedMap(d);
    delete map[String(id)];
    map[String(id)] = version;
    const kept = Object.entries(map).slice(-DISMISSED_MAX);
    return { ...d, dismissed: Object.fromEntries(kept) };
  });
}

// ---------------------------------------------------------------- my requests (T095, FR-1104)
export const MY_REQUESTS_MAX = 50;

/** The numbers of the requests sent from this phone, the newest first. */
export function myRequests(): number[] {
  const r = readDevice().requests;
  if (!Array.isArray(r)) return [];
  const ok = r.filter((x): x is number => typeof x === 'number' && Number.isInteger(x) && x > 0 && x < 1e9);
  return [...new Set(ok)].reverse();
}

/** Kept once, the oldest forgotten past MY_REQUESTS_MAX. 0 (nothing was written) is not kept. */
export function addMyRequest(id: number): void {
  if (!Number.isInteger(id) || id <= 0) return;
  updateDevice((d) => {
    const list = myRequests().reverse().filter((x) => x !== id);
    list.push(id);
    return { ...d, requests: list.slice(-MY_REQUESTS_MAX) };
  });
}

// ---------------------------------------------------------------- suggest me an evening (T107, FR-901)
export const SUGGESTED_MAX = 50;

/** The works "اقترح لي سهرة" offered on this phone, the newest first: what it asks not to be offered again. */
export function suggestedIds(): string[] {
  const r = readDevice().suggested;
  if (!Array.isArray(r)) return [];
  return [...new Set(r.filter(isId))].reverse();
}

/** Kept once (again: moved to the newest), the oldest forgotten past SUGGESTED_MAX. */
export function addSuggested(id: string): void {
  if (!isId(id)) return;
  updateDevice((d) => {
    const list = suggestedIds().reverse().filter((x) => x !== id);
    list.push(id);
    return { ...d, suggested: list.slice(-SUGGESTED_MAX) };
  });
}

// ---------------------------------------------------------------- the matches card (T102, FR-405)
/** The subscriber folded "مباريات اليوم" on this phone (data-model: prefs.matchesCollapsed). */
export function matchesCollapsed(): boolean {
  return readDevice().prefs?.matchesCollapsed === true;
}
export function setMatchesCollapsed(collapsed: boolean): void {
  if (matchesCollapsed() === collapsed) return;
  updateDevice((d) => ({ ...d, prefs: { ...(isRecord(d.prefs) ? d.prefs : {}), matchesCollapsed: collapsed } }));
}

// ---------------------------------------------------------------- my reports and the notices (T120)
export const MY_REPORTS_MAX = 50;
/** Notices remembered as seen, per kind; the oldest forgotten past this (their requests are long gone). */
export const NOTICED_MAX = 100;
export type NoticeKind = 'requests' | 'reports';

/** The numbers of the reports sent from this phone, the newest first (like myRequests, decision v4). */
export function myReports(): number[] {
  const r = readDevice().reports;
  if (!Array.isArray(r)) return [];
  const ok = r.filter((x): x is number => typeof x === 'number' && Number.isInteger(x) && x > 0 && x < 1e9);
  return [...new Set(ok)].reverse();
}

/** Kept once, the oldest forgotten past MY_REPORTS_MAX. 0 (over the daily limit, nothing written) is not kept. */
export function addMyReport(id: number): void {
  if (!Number.isInteger(id) || id <= 0) return;
  updateDevice((d) => {
    const list = myReports().reverse().filter((x) => x !== id);
    list.push(id);
    return { ...d, reports: list.slice(-MY_REPORTS_MAX) };
  });
}

function noticedList(d: DeviceData, kind: NoticeKind): number[] {
  const n = isRecord(d.noticed) ? d.noticed[kind] : null;
  return Array.isArray(n) ? n.filter((x): x is number => typeof x === 'number' && Number.isInteger(x) && x > 0) : [];
}

/** This phone was told already that this request is provided (or this report resolved). */
export function isNoticed(kind: NoticeKind, id: number): boolean {
  return noticedList(readDevice(), kind).includes(id);
}

/** Told: not again on a later visit. */
export function markNoticed(kind: NoticeKind, ids: number[]): void {
  const fresh = ids.filter((id) => Number.isInteger(id) && id > 0 && !isNoticed(kind, id));
  if (!fresh.length) return;
  updateDevice((d) => {
    const noticed = isRecord(d.noticed) ? d.noticed : {};
    return { ...d, noticed: { ...noticed, [kind]: [...noticedList(d, kind), ...fresh].slice(-NOTICED_MAX) } };
  });
}
