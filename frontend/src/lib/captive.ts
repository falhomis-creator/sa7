// T135.1 — The portal opened inside the network's sign-in window (FR-1617; decision ق-12.6).
//
// After the card's sign-in, the MikroTik's pages (T135.2) link here with ?src=hs. On a phone that
// window is not a browser: the iPhone's Captive Network Assistant forgets everything it kept when it
// closes, and Android's sign-in window has its own storage apart from Chrome. A prediction made
// there would belong to a device id (sa7.device in localStorage) the subscriber never sees again,
// so his card would be lost ( «كروتي» knows a phone by that id alone, ق-11.57). Inside it, then,
// the portal does not take a prediction: it says to open the portal in Safari or Chrome, with its
// address and a button that copies it (CaptiveNotice.tsx).
//
// How the window is told apart: the link came from the hotspot's pages (?src=hs, kept for this tab
// in sessionStorage, and taken out of the address so it is not copied along), and the browser is
// not a real one: on an iPhone (or a Mac) no "Safari/" in its User-Agent, and not the portal
// opened from the home screen; on Android a WebView ("; wv)"). Safari, Chrome and every other
// browser say "Safari/" and are not a WebView. Without ?src=hs nothing changes: another app's
// browser that opened the portal some other way is not taken for the sign-in window.

const KEY = 'sa7.src';
const HOTSPOT = 'hs';

/** Keeps ?src=hs for this tab and removes it from the address (the hash stays). Never throws. */
export function noteSource(loc: Pick<Location, 'search' | 'pathname' | 'hash'> = window.location): void {
  try {
    const params = new URLSearchParams(loc.search);
    if (params.get('src') !== HOTSPOT) return;
    sessionStorage.setItem(KEY, HOTSPOT);
    params.delete('src');
    const rest = params.toString();
    window.history.replaceState(window.history.state, '', `${loc.pathname}${rest ? `?${rest}` : ''}${loc.hash}`);
  } catch {
    // storage refused (a private window): the portal behaves as a browser's
  }
}

/** Whether this tab came from the hotspot's pages. */
export function fromHotspot(): boolean {
  try {
    return sessionStorage.getItem(KEY) === HOTSPOT;
  } catch {
    return false;
  }
}

/** A sign-in window by its User-Agent: not a real browser (see the head of this file). */
export function isSignInAgent(ua: string, standalone: boolean): boolean {
  if (/iPhone|iPad|iPod|Macintosh/.test(ua)) return !standalone && !/Safari\//.test(ua);
  if (/Android/.test(ua)) return /;\s*wv\)/.test(ua);
  return false;
}

/** The portal opened from the home screen (a phone's "app"): a real browser's storage. */
function standalone(): boolean {
  const nav = navigator as Navigator & { standalone?: boolean };
  try {
    return nav.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
  } catch {
    return nav.standalone === true;
  }
}

/** The portal is open inside the network's sign-in window: predictions are taken in a browser only. */
export function inSignInWindow(): boolean {
  return fromHotspot() && isSignInAgent(navigator.userAgent, standalone());
}

/** The portal's address to open in Safari or Chrome: the one this page came from. */
export const portalAddress = (): string => `${window.location.origin}/`;
