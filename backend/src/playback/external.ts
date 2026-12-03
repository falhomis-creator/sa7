// Links for the external player (FR-104, FR-106, plan R8, contract 3.9 "external"). The formats are
// the ones that passed on a real Android phone in Phase 0 (deploy/verify/phone-test.mjs, T010).
// VLC does not understand relative paths, so every link is complete, with the host the phone used.

import { cutText, printable } from '../stream/accel.js';

/** Host[:port] as the phone wrote it; anything else is refused (it ends up inside links). */
const HOST = /^[A-Za-z0-9.-]{1,253}(:\d{1,5})?$/;
export const isSafeHost = (h: string | undefined): h is string => typeof h === 'string' && HOST.test(h);

/**
 * The cosmetic file name at the end of a /s/ URL: gives VLC a title and an extension. Spaces become
 * "-", characters with a meaning in URLs or file systems are dropped, then percent-encoded.
 */
export function urlName(title: string, ext: string): string {
  const clean = [...title.normalize('NFC')]
    .filter(printable)
    .join('')
    .replace(/[/\\?#%&=+:;"'<>|*{}[\]^`]/g, '')
    .trim()
    .replace(/\s+/g, '-');
  // whole characters: half of a pair at the cut would make encodeURIComponent throw
  const base = cutText(clean, 80) || 'video';
  const e = ext.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 5) || 'bin';
  return `${encodeURIComponent(base)}.${e}`;
}

export interface ExternalLinks {
  url: string;
  android: string;
  ios: string;
  subtitle: string | null;
}

/**
 * host: as the phone wrote it. path: "/s/<grant>/<urlName>". subtitlePath: "/s/<grant>/sub/<n>.srt" or null.
 * Android: an intent for VLC, with the title, the subtitle, and the VLC page when VLC is missing.
 * itemId: the playable item (32 hex), for the way back from the VLC page.
 * iPhone: VLC's x-callback URL (the front end shows a hint if nothing opens within 2 seconds).
 */
export function externalLinks(o: { host: string; path: string; subtitlePath: string | null; title: string; kind: 'video' | 'audio'; itemId: string }): ExternalLinks {
  const url = `http://${o.host}${o.path}`;
  const subtitle = o.subtitlePath ? `http://${o.host}${o.subtitlePath}` : null;
  let android =
    `intent://${o.host}${o.path}#Intent;scheme=http;type=${o.kind}/*;package=org.videolan.vlc;` + `S.title=${encodeURIComponent(o.title)};`;
  if (subtitle) android += `S.subtitles_location=${encodeURIComponent(subtitle)};`;
  // Without VLC, Chrome opens the VLC page by itself; ?item= lets that page lead back to this item
  // once VLC is installed (T055).
  android += `S.browser_fallback_url=${encodeURIComponent(`http://${o.host}/get-vlc?item=${o.itemId}`)};end`;
  const ios = `vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(url)}${subtitle ? `&sub=${encodeURIComponent(subtitle)}` : ''}`;
  return { url, android, ios, subtitle };
}
