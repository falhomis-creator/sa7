// T054 — Opening VLC (FR-104, FR-106, plan R8) and the device's saved preference (data-model.md, "بيانات الجهاز").
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEVICE_KEY, playerPref, readDevice, setPlayerPref } from '../src/device/store';
import { NO_APP_MS, copyText, nav, openExternal } from '../src/player/external';

const LINKS = {
  url: 'http://192.168.76.66/s/F1/x.mkv',
  android: 'intent://192.168.76.66/s/F1/x.mkv#Intent;scheme=http;package=org.videolan.vlc;end',
  ios: 'vlc-x-callback://x-callback-url/stream?url=x',
  subtitle: null,
};

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the device store', () => {
  it('starts empty and remembers the player preference under one versioned key', () => {
    expect(playerPref()).toBe('auto');
    setPlayerPref('vlc');
    expect(playerPref()).toBe('vlc');
    expect(JSON.parse(localStorage.getItem(DEVICE_KEY) as string)).toEqual({ v: 1, prefs: { player: 'vlc' } });
    setPlayerPref('auto');
    expect(playerPref()).toBe('auto');
  });

  it('keeps what it does not know (favorites, progress... written by later tasks)', () => {
    localStorage.setItem(DEVICE_KEY, JSON.stringify({ v: 1, favorites: ['x'], prefs: { subLang: 'ara' } }));
    setPlayerPref('vlc');
    expect(JSON.parse(localStorage.getItem(DEVICE_KEY) as string)).toEqual({ v: 1, favorites: ['x'], prefs: { subLang: 'ara', player: 'vlc' } });
  });

  it.each([
    ['not JSON', '{oops'],
    ['another version', JSON.stringify({ v: 2, prefs: { player: 'vlc' } })],
    ['not an object', '[1,2]'],
    ['an unknown value', JSON.stringify({ v: 1, prefs: { player: 'mx' } })],
  ])('%s counts as nothing saved', (_what, raw) => {
    localStorage.setItem(DEVICE_KEY, raw);
    expect(playerPref()).toBe('auto');
  });

  it('a browser that refuses storage (private mode) still works for the visit', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new DOMException('denied', 'SecurityError');
    });
    expect(() => setPlayerPref('vlc')).not.toThrow();
    expect(playerPref()).toBe('vlc');
    expect(readDevice().v).toBe(1);
  });
});

describe('openExternal', () => {
  it('Android: the intent (VLC opens, or Chrome goes to the VLC page by itself)', () => {
    const go = vi.spyOn(nav, 'go').mockImplementation(() => undefined);
    const noApp = vi.fn();
    expect(openExternal(LINKS, 'android', noApp)).toBe('opened');
    expect(go).toHaveBeenCalledWith(LINKS.android);
  });

  it('iPhone: VLC\'s link, and a hint if the page is still there after two seconds', () => {
    vi.useFakeTimers();
    const go = vi.spyOn(nav, 'go').mockImplementation(() => undefined);
    const noApp = vi.fn();
    openExternal(LINKS, 'ios', noApp);
    expect(go).toHaveBeenCalledWith(LINKS.ios);
    vi.advanceTimersByTime(NO_APP_MS - 1);
    expect(noApp).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(noApp).toHaveBeenCalledTimes(1);
  });

  it.each(['visibilitychange', 'pagehide', 'blur'])('iPhone: no hint once VLC took over (%s)', (event) => {
    vi.useFakeTimers();
    vi.spyOn(nav, 'go').mockImplementation(() => undefined);
    const noApp = vi.fn();
    openExternal(LINKS, 'ios', noApp);
    if (event === 'visibilitychange') {
      vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
      document.dispatchEvent(new Event(event));
    } else window.dispatchEvent(new Event(event));
    vi.advanceTimersByTime(NO_APP_MS * 2);
    expect(noApp).not.toHaveBeenCalled();
  });

  it('iPhone: back from VLC before the two seconds are up, still no hint', () => {
    vi.useFakeTimers();
    vi.spyOn(nav, 'go').mockImplementation(() => undefined);
    const noApp = vi.fn();
    openExternal(LINKS, 'ios', noApp);
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    document.dispatchEvent(new Event('visibilitychange')); // VLC in front
    hidden.mockReturnValue(false); // and the subscriber already back in the browser
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(NO_APP_MS * 2);
    expect(noApp).not.toHaveBeenCalled();
  });

  it('iPhone: a page hidden when the two seconds end gives no hint', () => {
    vi.useFakeTimers();
    vi.spyOn(nav, 'go').mockImplementation(() => undefined);
    const noApp = vi.fn();
    openExternal(LINKS, 'ios', noApp);
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    vi.advanceTimersByTime(NO_APP_MS);
    expect(noApp).not.toHaveBeenCalled();
  });

  it('a computer cannot open VLC from a page: nothing is opened, the link is to be copied', () => {
    const go = vi.spyOn(nav, 'go').mockImplementation(() => undefined);
    expect(openExternal(LINKS, 'desktop', vi.fn())).toBe('copy');
    expect(openExternal(LINKS, 'other', vi.fn())).toBe('copy');
    expect(go).not.toHaveBeenCalled();
  });
});

describe('copyText', () => {
  it('uses the clipboard where the page may (HTTPS, localhost)', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('isSecureContext', true);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    expect(await copyText('abc')).toBe(true);
    expect(writeText).toHaveBeenCalledWith('abc');
    vi.unstubAllGlobals();
  });

  it('on plain http (the portal on the network) the old way still copies', async () => {
    vi.stubGlobal('isSecureContext', false);
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } }); // present, but not allowed here
    const exec = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
    expect(await copyText('abc')).toBe(true);
    expect(exec).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull(); // cleaned up
    expect(writeText).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
