// T052 — What this browser can play (contract 2 "Caps", plan R6, FR-101). Sent with every
// POST /api/play; the backend matches it against the file and picks route a, b or c.
//
// The device's real abilities, not a fixed list of formats (spec t6): an iPhone plays HEVC and
// AC-3 that many Android phones do not, and the reverse for Opus or WebM. So the page asks the
// browser itself, through canPlayType, about a fixed set of test types:
//
//   - A name is declared when any of its test types gets "probably" or "maybe" (as Jellyfin's own
//     web player does; "maybe" is all some browsers ever say for a plain type such as audio/mpeg).
//   - Only names a browser can decode at all are asked about. Old DivX/Xvid, RealVideo, WMV,
//     MPEG-2, DTS, TrueHD, AVI and RM files never play in a browser: they go to VLC (route c).
//   - m4v is an MP4 file under another name: it comes with mp4.
//
// HLS (route b): "native" when the browser plays it itself, "mse" when hls.js can play it through
// Media Source Extensions, "none" otherwise (route b is then never offered). Apple devices and
// Safari use their own player, which is how they play HLS best (plan R9); Android and computers use
// hls.js, which behaves the same everywhere. Route b copies the picture, so HEVC is declared only
// if the HLS player in use can show it too.
//
// The answer cannot change while the page is open, so it is worked out once.
import type { Caps } from '../lib/types';

/** What the detection reads from the browser; the real page by default, a fake one in tests. */
export interface MediaProbe {
  /** HTMLMediaElement.canPlayType: "probably", "maybe" or "". */
  canPlayType(type: string): string;
  /** MediaSource.isTypeSupported (or ManagedMediaSource on iPhones); null without MSE. */
  mseTypeSupported: ((type: string) => boolean) | null;
  userAgent: string;
  maxTouchPoints: number;
}

type Table = readonly (readonly [name: string, types: readonly string[]])[];

/** Containers, by the names the backend stores (jellyfin/mapping.ts). */
export const CONTAINER_PROBES: Table = [
  ['mp4', ['video/mp4; codecs="avc1.42E01E"', 'video/mp4']],
  ['mov', ['video/quicktime']],
  ['webm', ['video/webm; codecs="vp8"', 'video/webm; codecs="vp9"', 'video/webm']],
  ['mkv', ['video/x-matroska; codecs="avc1.640028"', 'video/x-matroska', 'video/matroska', 'video/mkv']],
];

/** Video codecs, by Jellyfin's names. H.264 is asked about in High profile, as films are made. */
export const VIDEO_PROBES: Table = [
  ['h264', ['video/mp4; codecs="avc1.640029"', 'video/mp4; codecs="avc1.4D401F"']],
  ['hevc', ['video/mp4; codecs="hvc1.1.6.L120.90"', 'video/mp4; codecs="hev1.1.6.L120.90"', 'video/mp4; codecs="hvc1.2.4.L120.90"']],
  ['vp8', ['video/webm; codecs="vp8"']],
  ['vp9', ['video/webm; codecs="vp9"', 'video/mp4; codecs="vp09.00.10.08"']],
  ['av1', ['video/mp4; codecs="av01.0.08M.08"', 'video/webm; codecs="av01.0.08M.08"']],
];

/** Audio codecs, by Jellyfin's names. */
export const AUDIO_PROBES: Table = [
  ['aac', ['audio/mp4; codecs="mp4a.40.2"', 'video/mp4; codecs="avc1.42E01E, mp4a.40.2"']],
  ['mp3', ['audio/mpeg', 'audio/mp3']],
  ['ac3', ['audio/mp4; codecs="ac-3"', 'audio/ac3']],
  ['eac3', ['audio/mp4; codecs="ec-3"', 'audio/eac3']],
  ['opus', ['audio/webm; codecs="opus"', 'audio/ogg; codecs="opus"', 'audio/mp4; codecs="opus"']],
  ['vorbis', ['audio/webm; codecs="vorbis"', 'audio/ogg; codecs="vorbis"']],
  ['flac', ['audio/flac', 'audio/x-flac', 'audio/mp4; codecs="flac"']],
  ['alac', ['audio/mp4; codecs="alac"']],
  ['pcm_s16le', ['audio/wav; codecs="1"', 'audio/wav', 'audio/x-wav']],
];

/** The browser plays HLS itself. */
export const HLS_NATIVE_PROBES: readonly string[] = ['application/vnd.apple.mpegurl', 'application/x-mpegURL'];
/** hls.js needs MSE that takes H.264 with AAC: what route b sends for H.264 files. */
export const HLS_MSE_PROBE = 'video/mp4; codecs="avc1.42E01E,mp4a.40.2"';
/** Route b keeps HEVC as it is (fragmented MP4): hls.js can show it only if MSE takes it. */
export const HEVC_MSE_PROBE = 'video/mp4; codecs="hvc1.1.6.L120.90"';

/** A browser that throws on an odd type (it happens on some TVs) counts as "no". */
function says(answer: () => string | boolean): boolean {
  try {
    const a = answer();
    return typeof a === 'boolean' ? a : a !== '' && a !== 'no';
  } catch {
    return false;
  }
}

function supported(p: MediaProbe, table: Table): string[] {
  return table.filter(([, types]) => types.some((t) => says(() => p.canPlayType(t)))).map(([name]) => name);
}

export function deviceOf(ua: string, maxTouchPoints: number): Caps['device'] {
  if (/SMART-TV|SmartTV|Tizen|Web0S|webOS|NetCast|KAIOS|CrKey|BRAVIA|AFT[A-Z]/i.test(ua)) return 'other';
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/.test(ua)) return 'ios';
  // iPadOS asks for desktop pages and says "Macintosh"; only the touch screen gives it away.
  if (/Macintosh/.test(ua) && maxTouchPoints > 1) return 'ios';
  if (/Windows|Macintosh|X11|Linux|CrOS/.test(ua)) return 'desktop';
  return 'other';
}

/** Safari on a Mac (on iPhones every browser is Safari underneath, see deviceOf). */
const isMacSafari = (ua: string): boolean => /Version\/[\d.]+.*Safari\//.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Firefox|FxiOS|Android/.test(ua);

export function detectCaps(p: MediaProbe): Caps {
  const device = deviceOf(p.userAgent, p.maxTouchPoints);
  const mse = (t: string): boolean => p.mseTypeSupported !== null && says(() => (p.mseTypeSupported as (t: string) => boolean)(t));

  const native = HLS_NATIVE_PROBES.some((t) => says(() => p.canPlayType(t)));
  const viaMse = mse(HLS_MSE_PROBE);
  const apple = device === 'ios' || isMacSafari(p.userAgent);
  const hls: Caps['hls'] = native && (apple || !viaMse) ? 'native' : viaMse ? 'mse' : 'none';

  const containers = supported(p, CONTAINER_PROBES);
  if (containers.includes('mp4')) containers.splice(containers.indexOf('mp4') + 1, 0, 'm4v');

  let video = supported(p, VIDEO_PROBES);
  if (hls === 'mse' && !mse(HEVC_MSE_PROBE)) video = video.filter((v) => v !== 'hevc');

  return { containers, video, audio: supported(p, AUDIO_PROBES), hls, device };
}

/** The real page. */
export function browserProbe(): MediaProbe {
  const el = document.createElement('video');
  const w = window as Window & { ManagedMediaSource?: typeof MediaSource };
  const Source = typeof MediaSource !== 'undefined' ? MediaSource : w.ManagedMediaSource;
  return {
    canPlayType: (t) => el.canPlayType(t),
    mseTypeSupported: Source && typeof Source.isTypeSupported === 'function' ? (t) => Source.isTypeSupported(t) : null,
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
  };
}

let cached: Caps | null = null;

/** What this browser can play, worked out on first use. */
export function browserCaps(): Caps {
  cached ??= detectCaps(browserProbe());
  return cached;
}
