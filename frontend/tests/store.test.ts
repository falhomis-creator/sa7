// T084 — What the phone remembers (frontend/src/device/store.ts): positions, the last episode of a
// series, favourites, and forgetting it all (FR-501, FR-502, FR-505, FR-506).
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearDevice,
  clearProgress,
  continueWatching,
  DEVICE_ID,
  DEVICE_KEY,
  deviceId,
  FAVORITES_MAX,
  favorites,
  isFavorite,
  LAST_EPISODE_MAX,
  lastEpisode,
  playerPref,
  PROGRESS_MAX,
  progressOf,
  readDevice,
  saveProgress,
  setLastEpisode,
  setPlayerPref,
  toggleFavorite,
} from '../src/device/store';
import { useDevice } from '../src/device/useDevice';

const stored = () => JSON.parse(localStorage.getItem(DEVICE_KEY) ?? 'null') as Record<string, unknown> | null;
const put = (data: unknown) => localStorage.setItem(DEVICE_KEY, JSON.stringify(data));
const HOUR = 3600;

beforeEach(() => {
  clearDevice();
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('where a film or an episode was left (FR-501)', () => {
  it('a place is remembered with its work, in whole seconds, and when', () => {
    expect(progressOf('film1')).toBeNull();
    expect(saveProgress('film1', 'film1', 1380.7, 5400.2, 1000)).toBe('saved');
    expect(progressOf('film1')).toEqual({ t: 'film1', pos: 1380, dur: 5400, at: 1000 });
    expect(stored()).toEqual({ v: 1, progress: { film1: { t: 'film1', pos: 1380, dur: 5400, at: 1000 } } });
  });

  it('the time of saving is now, in seconds, when none is given', () => {
    vi.useFakeTimers({ now: 1_764_567_890_123 });
    saveProgress('film1', 'film1', 600, HOUR);
    expect(progressOf('film1')?.at).toBe(1_764_567_890);
  });

  it('the first two minutes are not a place: nothing is written, and an older place stays', () => {
    expect(saveProgress('film1', 'film1', 119.9, HOUR)).toBe('ignored');
    expect(stored()).toBeNull();
    saveProgress('film1', 'film1', 900, HOUR, 5);
    expect(saveProgress('film1', 'film1', 30, HOUR, 9)).toBe('ignored');
    expect(progressOf('film1')).toMatchObject({ pos: 900, at: 5 });
    expect(saveProgress('film1', 'film1', 120, HOUR, 10)).toBe('saved');
  });

  it('past 95% the work is finished: its place is forgotten', () => {
    saveProgress('film1', 'film1', 900, HOUR, 5);
    expect(saveProgress('film1', 'film1', HOUR * 0.95, HOUR, 6)).toBe('saved'); // exactly 95% is still a place
    expect(saveProgress('film1', 'film1', HOUR * 0.95 + 1, HOUR, 7)).toBe('finished');
    expect(progressOf('film1')).toBeNull();
    expect(continueWatching()).toEqual([]);
    // a short clip: finished wins over "the first two minutes"
    expect(saveProgress('clip', 'clip', 59, 60, 8)).toBe('finished');
  });

  it('a length not known yet, or anything that is not a place, changes nothing', () => {
    saveProgress('film1', 'film1', 900, HOUR, 5);
    for (const [pos, dur] of [[900, 0], [900, Number.NaN], [900, Number.POSITIVE_INFINITY], [Number.NaN, HOUR], [-5, HOUR]] as const) {
      expect(saveProgress('film1', 'film1', pos, dur, 9), `${pos}/${dur}`).toBe('ignored');
    }
    expect(saveProgress('', 'film1', 900, HOUR)).toBe('ignored');
    expect(saveProgress('film1', '', 900, HOUR)).toBe('ignored');
    expect(saveProgress('x'.repeat(65), 'film1', 900, HOUR)).toBe('ignored');
    expect(progressOf('film1')).toEqual({ t: 'film1', pos: 900, dur: HOUR, at: 5 });
  });

  it(`${PROGRESS_MAX} places at most: the oldest go first, whatever the order they were written in`, () => {
    for (let i = 0; i < PROGRESS_MAX; i++) saveProgress(`f${i}`, `f${i}`, 600, HOUR, 1000 + ((i * 7) % PROGRESS_MAX));
    expect(Object.keys(stored()?.progress as object)).toHaveLength(PROGRESS_MAX);
    // the oldest is the one written with at = 1000 (i = 0); the next oldest at = 1001
    const second = [...Array(PROGRESS_MAX).keys()].find((i) => (i * 7) % PROGRESS_MAX === 1) as number;
    saveProgress('new1', 'new1', 600, HOUR, 5000);
    expect(progressOf('f0')).toBeNull();
    expect(progressOf(`f${second}`)).not.toBeNull();
    saveProgress('new2', 'new2', 600, HOUR, 5001);
    expect(progressOf(`f${second}`)).toBeNull();
    expect(Object.keys(stored()?.progress as object)).toHaveLength(PROGRESS_MAX);
    // saving a place that is already there removes nothing
    saveProgress('new1', 'new1', 700, HOUR, 5002);
    expect(Object.keys(stored()?.progress as object)).toHaveLength(PROGRESS_MAX);
  });

  it('"from the beginning" forgets one place and leaves the others', () => {
    saveProgress('a', 'a', 600, HOUR, 1);
    saveProgress('b', 'b', 600, HOUR, 2);
    clearProgress('a');
    expect([progressOf('a'), progressOf('b')?.pos]).toEqual([null, 600]);
    const before = localStorage.getItem(DEVICE_KEY);
    clearProgress('nothing-there');
    expect(localStorage.getItem(DEVICE_KEY)).toBe(before);
  });
});

describe('"أكمل المشاهدة" and the last episode of a series (FR-505)', () => {
  it('the newest first, and of a series only its newest episode', () => {
    saveProgress('film1', 'film1', 600, HOUR, 10);
    saveProgress('ep1', 'show', 600, HOUR, 20);
    saveProgress('film2', 'film2', 700, HOUR, 30);
    saveProgress('ep2', 'show', 300, HOUR, 40);
    expect(continueWatching().map((w) => [w.id, w.t, w.pos])).toEqual([['ep2', 'show', 300], ['film2', 'film2', 700], ['film1', 'film1', 600]]);
    // the older episode keeps its own place for when it is opened again
    expect(progressOf('ep1')?.pos).toBe(600);
  });

  it('an episode that plays is the last episode of its series; a film has none', () => {
    saveProgress('film1', 'film1', 600, HOUR);
    saveProgress('ep1', 'show', 600, HOUR);
    expect([lastEpisode('show'), lastEpisode('film1')]).toEqual(['ep1', null]);
    expect(stored()?.lastEpisode).toEqual({ show: 'ep1' });
    saveProgress('ep2', 'show', 600, HOUR);
    expect(lastEpisode('show')).toBe('ep2');
  });

  it('a finished episode leaves the row and stays the last episode: the next one follows from it', () => {
    saveProgress('ep1', 'show', 600, HOUR);
    expect(saveProgress('ep1', 'show', HOUR - 10, HOUR)).toBe('finished');
    expect(continueWatching()).toEqual([]);
    expect(lastEpisode('show')).toBe('ep1');
  });

  it('an episode opened in an outside player is remembered without a minute (FR-504)', () => {
    setLastEpisode('show', 'ep7');
    expect(lastEpisode('show')).toBe('ep7');
    expect(continueWatching()).toEqual([]);
    const before = localStorage.getItem(DEVICE_KEY);
    // the same episode again, or nothing to remember: no write at all (nothing to redraw either)
    const write = vi.spyOn(Storage.prototype, 'setItem');
    setLastEpisode('show', 'ep7');
    setLastEpisode('', 'ep7');
    setLastEpisode('show', '');
    expect(write).not.toHaveBeenCalled();
    expect(localStorage.getItem(DEVICE_KEY)).toBe(before);
  });

  it(`${LAST_EPISODE_MAX} series at most: the ones opened longest ago go first`, () => {
    for (let i = 0; i < LAST_EPISODE_MAX; i++) setLastEpisode(`s${i}`, `e${i}`);
    setLastEpisode('s0', 'e0b'); // opened again: s0 is the newest now, s1 the oldest
    setLastEpisode('new', 'e');
    expect([lastEpisode('s0'), lastEpisode('s1'), lastEpisode('s2'), lastEpisode('new')]).toEqual(['e0b', null, 'e2', 'e']);
    expect(Object.keys(stored()?.lastEpisode as object)).toHaveLength(LAST_EPISODE_MAX);
  });
});

describe('favourites (FR-502)', () => {
  it('the heart adds and removes; the one added last comes first', () => {
    expect([favorites(), isFavorite('a')]).toEqual([[], false]);
    expect(toggleFavorite('a')).toBe(true);
    expect(toggleFavorite('b')).toBe(true);
    expect([favorites(), isFavorite('a'), isFavorite('b')]).toEqual([['b', 'a'], true, true]);
    expect(toggleFavorite('a')).toBe(false);
    expect([favorites(), isFavorite('a')]).toEqual([['b'], false]);
    expect(toggleFavorite('a')).toBe(true);
    expect(favorites()).toEqual(['a', 'b']);
    expect(stored()).toEqual({ v: 1, favorites: ['b', 'a'] });
    expect(toggleFavorite('')).toBe(false);
  });

  it(`${FAVORITES_MAX} at most: the oldest go first`, () => {
    for (let i = 0; i < FAVORITES_MAX; i++) toggleFavorite(`t${i}`);
    toggleFavorite('new');
    expect(favorites()).toHaveLength(FAVORITES_MAX);
    expect([isFavorite('t0'), isFavorite('t1'), isFavorite('new'), favorites()[0]]).toEqual([false, true, true, 'new']);
  });
});

describe('what is in the storage is not trusted', () => {
  it('odd entries are passed over, the good ones beside them are used', () => {
    put({
      v: 1,
      progress: {
        good: { t: 'good', pos: 600, dur: HOUR, at: 9 },
        early: { t: 'early', pos: 20, dur: HOUR, at: 9 },
        done: { t: 'done', pos: HOUR, dur: HOUR, at: 9 },
        text: { t: 'text', pos: '600', dur: HOUR, at: 9 },
        noWork: { pos: 600, dur: HOUR, at: 9 },
        negative: { t: 'n', pos: 600, dur: HOUR, at: -1 },
        list: [600, HOUR],
        nothing: null,
      },
      lastEpisode: { show: 'ep3', bad: 7, other: ['x'] },
      favorites: ['a', 7, null, 'a', '', 'b', { id: 'c' }],
    });
    expect(continueWatching().map((w) => w.id)).toEqual(['good']);
    expect([progressOf('early'), progressOf('text'), progressOf('list')]).toEqual([null, null, null]);
    expect([lastEpisode('show'), lastEpisode('bad'), lastEpisode('other')]).toEqual(['ep3', null, null]);
    expect(favorites()).toEqual(['b', 'a']);
    // the next write cleans what it touches
    saveProgress('x', 'x', 600, HOUR, 10);
    expect(Object.keys(stored()?.progress as object).sort()).toEqual(['good', 'x']);
  });

  it.each([
    ['progress as a list', { v: 1, progress: [1, 2], lastEpisode: 'x', favorites: { a: 1 } }],
    ['another version', { v: 2, progress: { a: { t: 'a', pos: 600, dur: HOUR, at: 1 } }, favorites: ['a'] }],
    ['not an object', 'hello'],
  ])('%s counts as nothing saved, and writing works afterwards', (_what, data) => {
    put(data);
    expect([continueWatching(), favorites(), lastEpisode('a'), progressOf('a')]).toEqual([[], [], null, null]);
    expect(saveProgress('ep', 'show', 600, HOUR, 3)).toBe('saved');
    expect(toggleFavorite('f')).toBe(true);
    expect([continueWatching().map((w) => w.id), favorites(), lastEpisode('show')]).toEqual([['ep'], ['f'], 'ep']);
  });

  it('what another part of the portal keeps beside them is left alone', () => {
    put({ v: 1, prefs: { player: 'vlc', subLang: 'ara' }, live: { lastChannelId: 2 }, requests: [12], somethingNew: { a: 1 } });
    saveProgress('ep', 'show', 600, HOUR, 3);
    toggleFavorite('f');
    clearProgress('ep');
    expect(stored()).toEqual({ v: 1, prefs: { player: 'vlc', subLang: 'ara' }, live: { lastChannelId: 2 }, requests: [12], somethingNew: { a: 1 }, progress: {}, lastEpisode: { show: 'ep' }, favorites: ['f'] });
  });
});

describe('"امسح بياناتي من هذا الجهاز" (FR-506)', () => {
  it('everything the phone remembers is gone, the preference too', () => {
    saveProgress('ep', 'show', 600, HOUR);
    toggleFavorite('f');
    setPlayerPref('vlc');
    clearDevice();
    expect(localStorage.getItem(DEVICE_KEY)).toBeNull();
    expect([continueWatching(), favorites(), lastEpisode('show'), playerPref(), readDevice()]).toEqual([[], [], null, 'auto', { v: 1 }]);
  });

  it('a browser that refuses storage: everything works for the visit, and clearing forgets it', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('no', 'QuotaExceededError');
    });
    vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
      throw new DOMException('no', 'SecurityError');
    });
    expect(saveProgress('ep', 'show', 600, HOUR, 3)).toBe('saved');
    expect(toggleFavorite('f')).toBe(true);
    expect(saveProgress('ep2', 'show', 700, HOUR, 4)).toBe('saved');
    expect([continueWatching().map((w) => w.id), favorites(), lastEpisode('show'), progressOf('ep')?.pos]).toEqual([['ep2'], ['f'], 'ep2', 600]);
    expect(() => clearDevice()).not.toThrow();
    expect([continueWatching(), favorites()]).toEqual([[], []]);
  });
});

describe('useDevice: a component follows the store', () => {
  it('reads again after every change of this tab, of another tab, and after clearing', () => {
    const { result } = renderHook(() => useDevice(() => ({ fav: isFavorite('a'), row: continueWatching().length })));
    expect(result.current).toEqual({ fav: false, row: 0 });
    act(() => void toggleFavorite('a'));
    expect(result.current).toEqual({ fav: true, row: 0 });
    act(() => void saveProgress('film1', 'film1', 600, HOUR));
    expect(result.current).toEqual({ fav: true, row: 1 });
    // another tab of the portal took the heart off
    act(() => {
      put({ v: 1, favorites: [] });
      window.dispatchEvent(new StorageEvent('storage', { key: DEVICE_KEY }));
    });
    expect(result.current).toEqual({ fav: false, row: 0 });
    act(() => void toggleFavorite('a'));
    act(() => clearDevice());
    expect(result.current).toEqual({ fav: false, row: 0 });
  });

  it('a key of some other site feature does not make it read again; a component that left is not called', () => {
    let reads = 0;
    const { unmount } = renderHook(() => useDevice(() => ++reads));
    const first = reads;
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'something.else' })));
    expect(reads).toBe(first);
    act(() => window.dispatchEvent(new StorageEvent('storage', { key: null })));
    expect(reads).toBeGreaterThan(first);
    const afterClear = reads;
    unmount();
    act(() => void toggleFavorite('z'));
    expect(reads).toBe(afterClear);
  });
});

describe("the phone's random id (decision ق-01.1)", () => {
  it('made the first time it is asked for, 22 characters of base64url, and the same from then on', () => {
    expect(stored()).toBeNull(); // not before a download is asked for
    const id = deviceId();
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(DEVICE_ID.test(id)).toBe(true);
    expect(deviceId()).toBe(id);
    expect(stored()).toEqual({ v: 1, id });
    // what else the phone remembers stays as it is
    toggleFavorite('f');
    saveProgress('ep', 'show', 600, HOUR);
    expect(deviceId()).toBe(id);
    expect(favorites()).toEqual(['f']);
  });

  it('two phones do not get the same one', () => {
    const a = deviceId();
    clearDevice();
    localStorage.clear();
    const b = deviceId();
    expect(b).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(b).not.toBe(a);
  });

  it('"امسح بياناتي" forgets it: the next download is a new phone to the server', () => {
    const a = deviceId();
    toggleFavorite('f');
    clearDevice();
    expect(localStorage.getItem(DEVICE_KEY)).toBeNull();
    expect(deviceId()).not.toBe(a);
  });

  it('something under "id" that is not one of ours is replaced; the rest is kept', () => {
    for (const odd of ['short', 5, null, 'a'.repeat(23), `${'a'.repeat(21)}+`]) {
      put({ v: 1, id: odd, favorites: ['f'] });
      const id = deviceId();
      expect(id, String(odd)).toMatch(/^[A-Za-z0-9_-]{22}$/);
      expect(stored()).toEqual({ v: 1, id, favorites: ['f'] });
    }
  });

  it('a browser that refuses storage: the same id for the visit', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('no', 'QuotaExceededError');
    });
    const id = deviceId();
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(deviceId()).toBe(id);
  });

  it('a browser without crypto still gets an id of the same shape', () => {
    vi.stubGlobal('crypto', undefined);
    const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
    try {
      const id = deviceId();
      expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
      // sixteen bytes of 128 each, not sixteen zeros
      expect(random).toHaveBeenCalledTimes(16);
      expect(id).toBe('gICAgICAgICAgICAgICAgA');
      expect(deviceId()).toBe(id);
    } finally {
      random.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('the bytes are the ones the browser gave, as base64url without padding', () => {
    const spy = vi.spyOn(crypto, 'getRandomValues').mockImplementation((arr) => {
      (arr as Uint8Array).set([0xfb, 0xff, 0xbf, 0xfe, 0xfb, 0xff, 0xbf, 0xfe, 0xfb, 0xff, 0xbf, 0xfe, 0xfb, 0xff, 0xbf, 0xfe]);
      return arr;
    });
    // + and / of plain base64 become - and _, and the == at the end is gone
    expect(deviceId()).toBe('-_-__vv_v_77_7_--_-__g');
    expect(spy).toHaveBeenCalledTimes(1);
  });
});

