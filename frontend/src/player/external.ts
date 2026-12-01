// T054 — Opening the external player (FR-104, FR-106, plan R8). The links themselves come from the
// backend (contract 3.9 "external"), in the formats that passed on a real Android phone (T010).
//
//   Android  the intent: VLC opens with the title and the subtitle; without VLC, Chrome follows
//            the intent's fallback to /get-vlc by itself (T055).
//   iPhone   VLC's x-callback link. Nothing tells the page whether VLC opened, so if the page is
//            still in front two seconds later, the page shows a hint with the way to install it.
//   computer A page cannot open VLC there: the link is shown, to copy into VLC (Media > Open
//            Network Stream).
import type { Caps, PlayResponse } from '../lib/types';

export const NO_APP_MS = 2000;

/** Where navigation goes; replaced in tests (jsdom cannot leave the page). */
export const nav = { go: (url: string): void => window.location.assign(url) };

/**
 * Opens VLC on this device. "opened": the phone was sent to VLC; "copy": this device cannot be sent
 * there, the page shows the link instead. On an iPhone, noApp() is called if VLC did not take over.
 */
export function openExternal(links: PlayResponse['external'], device: Caps['device'], noApp: () => void): 'opened' | 'copy' {
  if (device === 'android') {
    nav.go(links.android);
    return 'opened';
  }
  if (device === 'ios') {
    const timer = setTimeout(() => {
      stop();
      if (!document.hidden) noApp();
    }, NO_APP_MS);
    const gone = () => {
      if (document.hidden) stop();
    };
    const stop = () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', gone);
      window.removeEventListener('pagehide', stop);
      window.removeEventListener('blur', stop);
    };
    document.addEventListener('visibilitychange', gone);
    window.addEventListener('pagehide', stop);
    window.addEventListener('blur', stop);
    nav.go(links.ios);
    return 'opened';
  }
  return 'copy';
}

/**
 * Copies text. The clipboard API needs a secure page (HTTPS or localhost), and the portal is plain
 * http on the network (plan R13), so the old way is the one that usually works here.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (window.isSecureContext && navigator.clipboard) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the old way
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    // refused: the page says so and the subscriber copies by hand
  }
  area.remove();
  return ok;
}
