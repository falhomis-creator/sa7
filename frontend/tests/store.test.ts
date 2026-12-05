// T084 — What the phone remembers (frontend/src/device/store.ts): positions, the last episode of a
// series, favourites, and forgetting it all (FR-501, FR-502, FR-505, FR-506).
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearDevice,
  clearHistory,
  clearProgress,
  continueWatching,
  DEVICE_ID,
  DEVICE_KEY,
  deviceId,
  FAVORITES_MAX,
  favorites,
  HISTORY_MAX,
  isFavorite,
  LAST_EPISODE_MAX,
  lastEpisode,
  noteExternal,
  noteWatched,
  playerPref,
  PROGRESS_MAX,
  progressOf,
  readDevice,
  removeFromHistory,
  saveProgress,
  setEpisodeNumbers,
  setLastEpisode,
  setPlayerPref,
  toggleFavorite,
  watchedOf,
  watchHistory,
} from '../src/device/store';
import { deviceVersion } from '../src/device/store';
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
    // ق-04: the same write puts the work in the watch history
    expect(stored()).toEqual({
      v: 1,
      progress: { film1: { t: 'film1', pos: 1380, dur: 5400, at: 1000 } },
      history: { film1: { id: 'film1', at: 1000, state: 'watching', pos: 1380, dur: 5400 } },
    });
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
    expect(stored()).toEqual({
      v: 1, prefs: { player: 'vlc', subLang: 'ara' }, live: { lastChannelId: 2 }, requests: [12], somethingNew: { a: 1 },
      progress: {}, lastEpisode: { show: 'ep' }, favorites: ['f'],
      // ق-04: watched, then "from the beginning": in the history it only started
      history: { show: { id: 'ep', at: 3, state: 'started', pos: 0, dur: 0 } },
    });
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


// Decision ق-04 (2026-12-05) — the watch history (FR-507): everything this phone watched, one entry
// per work, the newest first, kept after the work is finished.
describe('the watch history (decision ق-04, FR-507)', () => {
  const works = () => watchHistory().map((w) => w.t);

  it('a film that starts to play is added: when, and that it only started; nothing else is written', () => {
    expect(watchHistory()).toEqual([]);
    expect(watchedOf('film1')).toBeNull();
    noteWatched('film1', 'film1', 100);
    expect(watchHistory()).toEqual([{ t: 'film1', id: 'film1', at: 100, state: 'started', pos: 0, dur: 0 }]);
    expect(watchedOf('film1')).toEqual({ t: 'film1', id: 'film1', at: 100, state: 'started', pos: 0, dur: 0 });
    expect(stored()).toEqual({ v: 1, history: { film1: { id: 'film1', at: 100, state: 'started', pos: 0, dur: 0 } } });
    expect(continueWatching()).toEqual([]);
  });

  it('the time of watching is now, in seconds, when none is given', () => {
    vi.useFakeTimers({ now: 1_764_567_890_400 });
    noteWatched('film1', 'film1');
    noteExternal('film2', 'film2');
    expect(watchHistory().map((w) => w.at)).toEqual([1_764_567_890, 1_764_567_890]);
  });

  it('it is updated as the film goes on: its place in whole seconds, and when', () => {
    noteWatched('film1', 'film1', 100);
    expect(saveProgress('film1', 'film1', 1455.9, 5400.2, 200)).toBe('saved');
    expect(watchHistory()).toEqual([{ t: 'film1', id: 'film1', at: 200, state: 'watching', pos: 1455, dur: 5400 }]);
    saveProgress('film1', 'film1', 1500, 5400, 210);
    expect(watchHistory()).toEqual([{ t: 'film1', id: 'film1', at: 210, state: 'watching', pos: 1500, dur: 5400 }]);
  });

  it('a finished film leaves "أكمل المشاهدة" and stays in the history as done, at its whole length', () => {
    saveProgress('film1', 'film1', 1455, 5400, 200);
    expect(saveProgress('film1', 'film1', 5300.5, 5400.7, 300)).toBe('finished');
    expect(continueWatching()).toEqual([]);
    expect(progressOf('film1')).toBeNull();
    expect(watchHistory()).toEqual([{ t: 'film1', id: 'film1', at: 300, state: 'done', pos: 5400, dur: 5400 }]);
  });

  it('the first two minutes change nothing: a film that only started, an older place, and "done" all stay', () => {
    noteWatched('film1', 'film1', 100);
    expect(saveProgress('film1', 'film1', 60, 5400, 150)).toBe('ignored');
    expect(watchedOf('film1')).toMatchObject({ at: 100, state: 'started' });
    saveProgress('film2', 'film2', 1455, 5400, 200);
    saveProgress('film2', 'film2', 30, 5400, 250);
    expect(watchedOf('film2')).toMatchObject({ at: 200, state: 'watching', pos: 1455 });
    saveProgress('film3', 'film3', 5399, 5400, 300);
    saveProgress('film3', 'film3', 30, 5400, 350);
    expect(watchedOf('film3')).toMatchObject({ at: 300, state: 'done' });
  });

  it('a film watched again moves to the top and keeps what is known of it', () => {
    saveProgress('film1', 'film1', 1455, 5400, 100);
    saveProgress('film2', 'film2', 5399, 5400, 200);
    saveProgress('film3', 'film3', 600, 5400, 300);
    expect(works()).toEqual(['film3', 'film2', 'film1']);
    noteWatched('film1', 'film1', 400);
    expect(works()).toEqual(['film1', 'film3', 'film2']);
    expect(watchedOf('film1')).toEqual({ t: 'film1', id: 'film1', at: 400, state: 'watching', pos: 1455, dur: 5400 });
    noteWatched('film2', 'film2', 500);
    expect(watchedOf('film2')).toEqual({ t: 'film2', id: 'film2', at: 500, state: 'done', pos: 5400, dur: 5400 });
    expect(works()).toEqual(['film2', 'film1', 'film3']);
  });

  it('the newest first whatever the order of writing; two works of the same second in the order they were watched', () => {
    noteWatched('c', 'c', 300);
    noteWatched('a', 'a', 100);
    noteWatched('b', 'b', 200);
    expect(works()).toEqual(['c', 'b', 'a']);
    noteWatched('x', 'x', 300);
    noteWatched('y', 'y', 300);
    expect(works()).toEqual(['y', 'x', 'c', 'b', 'a']);
  });

  it('a series is one entry: the episode watched last, each episode with what is known of it', () => {
    saveProgress('ep1', 'show', 600, 2400, 100);
    setEpisodeNumbers('show', 'ep1', { season: 1, episode: 1, episodeEnd: null });
    expect(watchHistory()).toEqual([{ t: 'show', id: 'ep1', at: 100, state: 'watching', pos: 600, dur: 2400, season: 1, episode: 1 }]);
    // the next episode starts: the entry is that episode now, without the numbers of the one before
    noteWatched('ep2', 'show', 200);
    expect(watchHistory()).toEqual([{ t: 'show', id: 'ep2', at: 200, state: 'started', pos: 0, dur: 0 }]);
    saveProgress('ep2', 'show', 2390, 2400, 300);
    expect(watchedOf('show')).toMatchObject({ id: 'ep2', state: 'done', at: 300 });
    // back to the first episode, which still has its place
    noteWatched('ep1', 'show', 400);
    expect(watchHistory()).toEqual([{ t: 'show', id: 'ep1', at: 400, state: 'watching', pos: 600, dur: 2400 }]);
    // an episode written straight by the player's clock, without a start noted
    saveProgress('ep3', 'show', 700, 2400, 500);
    expect(watchHistory()).toEqual([{ t: 'show', id: 'ep3', at: 500, state: 'watching', pos: 700, dur: 2400 }]);
    // and that way too the numbers of the episode before do not pass to it
    setEpisodeNumbers('show', 'ep3', { season: 1, episode: 3, episodeEnd: null });
    saveProgress('ep4', 'show', 800, 2400, 600);
    expect(watchHistory()).toEqual([{ t: 'show', id: 'ep4', at: 600, state: 'watching', pos: 800, dur: 2400 }]);
  });

  it(`${HISTORY_MAX} works at most: the ones watched longest ago go first, whatever the order they were written in`, () => {
    expect(HISTORY_MAX).toBe(200); // the owner's ceiling (150 to 200)
    for (let i = HISTORY_MAX + 5; i >= 1; i--) noteWatched(`f${i}`, `f${i}`, i);
    const kept = works();
    expect(kept).toHaveLength(HISTORY_MAX);
    expect(kept[0]).toBe(`f${HISTORY_MAX + 5}`);
    expect(kept.at(-1)).toBe('f6');
    expect(watchedOf('f5')).toBeNull();
    // exactly the limit loses nothing
    removeFromHistory('f6');
    noteWatched('new', 'new', 1);
    expect(works()).toHaveLength(HISTORY_MAX);
    expect(watchedOf('new')).not.toBeNull();
    expect(watchedOf('f7')).not.toBeNull();
  });

  it('opened in VLC: in the history without a minute; a place or "done" the portal knows stays', () => {
    noteExternal('film1', 'film1', 100);
    expect(watchHistory()).toEqual([{ t: 'film1', id: 'film1', at: 100, state: 'external', pos: 0, dur: 0 }]);
    saveProgress('film2', 'film2', 1455, 5400, 200);
    noteExternal('film2', 'film2', 300);
    expect(watchedOf('film2')).toEqual({ t: 'film2', id: 'film2', at: 300, state: 'watching', pos: 1455, dur: 5400 });
    saveProgress('film3', 'film3', 5399, 5400, 400);
    noteExternal('film3', 'film3', 500);
    expect(watchedOf('film3')).toMatchObject({ at: 500, state: 'done' });
    // an episode with a kept place, opened in VLC after another episode took the entry
    saveProgress('ep1', 'show', 600, 2400, 600);
    noteWatched('ep2', 'show', 700);
    noteExternal('ep1', 'show', 800);
    expect(watchedOf('show')).toEqual({ t: 'show', id: 'ep1', at: 800, state: 'watching', pos: 600, dur: 2400 });
    expect(works()).toEqual(['show', 'film3', 'film2', 'film1']);
  });

  it('what was only opened in VLC and then plays in the browser has started there; in VLC again after that, it is VLC again', () => {
    noteExternal('film1', 'film1', 100);
    noteWatched('film1', 'film1', 200);
    expect(watchedOf('film1')).toEqual({ t: 'film1', id: 'film1', at: 200, state: 'started', pos: 0, dur: 0 });
    noteExternal('film1', 'film1', 300);
    expect(watchedOf('film1')).toMatchObject({ at: 300, state: 'external' });
  });

  it('the season and episode numbers: kept with their episode through its updates, and only numbers', () => {
    noteWatched('ep5', 'show', 100);
    setEpisodeNumbers('show', 'ep5', { season: 2, episode: 11, episodeEnd: 12 });
    expect(watchedOf('show')).toMatchObject({ season: 2, episode: 11, episodeEnd: 12 });
    saveProgress('ep5', 'show', 600, 2400, 200);
    noteWatched('ep5', 'show', 300);
    noteExternal('ep5', 'show', 400);
    saveProgress('ep5', 'show', 2399, 2400, 500);
    expect(watchedOf('show')).toEqual({ t: 'show', id: 'ep5', at: 500, state: 'done', pos: 2400, dur: 2400, season: 2, episode: 11, episodeEnd: 12 });
    // the same numbers again: nothing is written
    const before = deviceVersion();
    setEpisodeNumbers('show', 'ep5', { season: 2, episode: 11, episodeEnd: 12 });
    expect(deviceVersion()).toBe(before);
    // the second number alone changed (the episode was split again): written
    setEpisodeNumbers('show', 'ep5', { season: 2, episode: 11, episodeEnd: 13 });
    expect(watchedOf('show')).toMatchObject({ season: 2, episode: 11, episodeEnd: 13 });
    expect(deviceVersion()).toBe(before + 1);
    // numbers that are not known leave no trace; season 0 (specials) is a number
    setEpisodeNumbers('show', 'ep5', { season: 0, episode: null, episodeEnd: null });
    expect(watchedOf('show')).toEqual({ t: 'show', id: 'ep5', at: 500, state: 'done', pos: 2400, dur: 2400, season: 0 });
    expect(stored()?.history).toEqual({ show: { id: 'ep5', at: 500, state: 'done', pos: 2400, dur: 2400, season: 0 } });
    for (const bad of [-1, 1.5, Number.NaN, 100_001, '3'] as unknown as number[]) {
      setEpisodeNumbers('show', 'ep5', { season: bad, episode: bad, episodeEnd: bad });
      expect(watchedOf('show')).toEqual({ t: 'show', id: 'ep5', at: 500, state: 'done', pos: 2400, dur: 2400 });
      // not in the storage either
      expect(stored()?.history).toEqual({ show: { id: 'ep5', at: 500, state: 'done', pos: 2400, dur: 2400 } });
    }
    setEpisodeNumbers('show', 'ep5', { season: 100_000, episode: 0, episodeEnd: null });
    expect(watchedOf('show')).toMatchObject({ season: 100_000, episode: 0 });
  });

  it('numbers that come late, for an episode that is no longer the one in the history, are dropped', () => {
    noteWatched('ep5', 'show', 100);
    noteWatched('ep6', 'show', 200);
    const before = deviceVersion();
    setEpisodeNumbers('show', 'ep5', { season: 2, episode: 5, episodeEnd: null });
    setEpisodeNumbers('nothing', 'ep5', { season: 2, episode: 5, episodeEnd: null });
    expect(deviceVersion()).toBe(before);
    expect(watchedOf('show')).toEqual({ t: 'show', id: 'ep6', at: 200, state: 'started', pos: 0, dur: 0 });
  });

  it('"من البداية": the place is forgotten, and in the history the work has only started; other entries are not touched', () => {
    saveProgress('film1', 'film1', 1455, 5400, 100);
    saveProgress('ep1', 'show', 600, 2400, 200);
    saveProgress('ep2', 'show', 700, 2400, 300);
    saveProgress('film2', 'film2', 5399, 5400, 400);
    clearProgress('film1');
    expect(watchedOf('film1')).toEqual({ t: 'film1', id: 'film1', at: 100, state: 'started', pos: 0, dur: 0 });
    // the place of an episode that is not the one in the history: the entry stays as it is
    clearProgress('ep1');
    expect(watchedOf('show')).toEqual({ t: 'show', id: 'ep2', at: 300, state: 'watching', pos: 700, dur: 2400 });
    clearProgress('film2'); // no place: nothing to forget
    expect(watchedOf('film2')).toMatchObject({ state: 'done' });
    expect(works()).toEqual(['film2', 'show', 'film1']);
  });

  it('one work taken out: its entry, the places of all its episodes and the episode to go on with; the rest stays, its heart too', () => {
    saveProgress('ep1', 'show', 600, 2400, 100);
    saveProgress('ep2', 'show', 700, 2400, 200);
    saveProgress('film1', 'film1', 1455, 5400, 300);
    saveProgress('epA', 'other', 800, 2400, 400);
    toggleFavorite('show');
    removeFromHistory('show');
    expect(works()).toEqual(['other', 'film1']);
    expect([progressOf('ep1'), progressOf('ep2'), lastEpisode('show')]).toEqual([null, null, null]);
    expect(continueWatching().map((w) => w.id)).toEqual(['epA', 'film1']);
    expect(lastEpisode('other')).toBe('epA');
    expect(favorites()).toEqual(['show']);
    expect(stored()).toEqual({
      v: 1,
      favorites: ['show'],
      progress: { film1: { t: 'film1', pos: 1455, dur: 5400, at: 300 }, epA: { t: 'other', pos: 800, dur: 2400, at: 400 } },
      lastEpisode: { other: 'epA' },
      history: { film1: { id: 'film1', at: 300, state: 'watching', pos: 1455, dur: 5400 }, other: { id: 'epA', at: 400, state: 'watching', pos: 800, dur: 2400 } },
    });
    // a work that is not in the history: nothing is written
    const before = deviceVersion();
    removeFromHistory('show');
    expect(deviceVersion()).toBe(before);
  });

  it('the whole history cleared: every entry, every place, every episode to go on with; the favourites and the rest stay', () => {
    saveProgress('ep1', 'show', 600, 2400, 100);
    saveProgress('film1', 'film1', 5399, 5400, 200);
    noteExternal('film2', 'film2', 300);
    toggleFavorite('film1');
    setPlayerPref('vlc');
    const id = deviceId();
    clearHistory();
    expect(watchHistory()).toEqual([]);
    expect(continueWatching()).toEqual([]);
    expect(lastEpisode('show')).toBeNull();
    expect(stored()).toEqual({ v: 1, id, favorites: ['film1'], prefs: { player: 'vlc' }, history: {}, progress: {}, lastEpisode: {} });
    // and it starts again from nothing
    noteWatched('film3', 'film3', 400);
    expect(works()).toEqual(['film3']);
  });

  it('a phone that watched before this decision starts with the places it has: one entry per work, the newest first', () => {
    put({ v: 1, progress: { ep1: { t: 'show', pos: 600, dur: 2400, at: 300 }, film1: { t: 'film1', pos: 1455, dur: 5400, at: 200 }, ep2: { t: 'show', pos: 700, dur: 2400, at: 100 }, film2: { t: 'film2', pos: 900, dur: 5400, at: 400 } } });
    expect(watchHistory()).toEqual([
      { t: 'film2', id: 'film2', at: 400, state: 'watching', pos: 900, dur: 5400 },
      { t: 'show', id: 'ep1', at: 300, state: 'watching', pos: 600, dur: 2400 },
      { t: 'film1', id: 'film1', at: 200, state: 'watching', pos: 1455, dur: 5400 },
    ]);
    // reading writes nothing
    expect(stored()).not.toHaveProperty('history');
    // the first thing watched after it is written with them
    saveProgress('film1', 'film1', 5399, 5400, 500);
    expect(works()).toEqual(['film1', 'film2', 'show']);
    expect(Object.keys(stored()?.history as object)).toEqual(['show', 'film2', 'film1']);
  });

  it('a history that was cleared is not filled again from places written later by an older tab', () => {
    put({ v: 1, history: {}, progress: { film1: { t: 'film1', pos: 1455, dur: 5400, at: 200 } } });
    expect(watchHistory()).toEqual([]);
  });

  it('what is in the storage is not trusted: odd entries are passed over, the good ones beside them are used', () => {
    put({
      v: 1,
      history: {
        good: { id: 'good', at: 100, state: 'watching', pos: 600, dur: 2400, season: 1, episode: 3, episodeEnd: 4, extra: 'x' },
        vlc: { id: 'ep', at: 90, state: 'external', pos: 77, dur: 88, season: -1, episode: 1.5, episodeEnd: '2' },
        whole: { id: 'whole', at: 80, state: 'done', pos: 2400, dur: 2400, season: 2.5, episode: 100_001, episodeEnd: Number.NaN },
        noState: { id: 'a', at: 70, pos: 0, dur: 0 },
        oddState: { id: 'a', at: 70, state: 'paused', pos: 0, dur: 0 },
        noId: { at: 70, state: 'started', pos: 0, dur: 0 },
        longId: { id: 'x'.repeat(65), at: 70, state: 'started', pos: 0, dur: 0 },
        noTime: { id: 'a', state: 'started', pos: 0, dur: 0 },
        farTime: { id: 'a', at: 1e12, state: 'started', pos: 0, dur: 0 },
        noLength: { id: 'a', at: 70, state: 'watching', pos: 600, dur: 0 },
        nothingAtAll: { id: 'a', at: 70, state: 'watching', pos: 0, dur: 0 },
        pastEnd: { id: 'a', at: 70, state: 'watching', pos: 2401, dur: 2400 },
        noPlace: { id: 'a', at: 70, state: 'done', dur: 2400 },
        text: 'film',
        list: ['film'],
        nothing: null,
        ['k'.repeat(65)]: { id: 'a', at: 70, state: 'started', pos: 0, dur: 0 },
      },
    });
    expect(watchHistory()).toEqual([
      { t: 'good', id: 'good', at: 100, state: 'watching', pos: 600, dur: 2400, season: 1, episode: 3, episodeEnd: 4 },
      // without a place there is no minute, whatever was written
      { t: 'vlc', id: 'ep', at: 90, state: 'external', pos: 0, dur: 0 },
      { t: 'whole', id: 'whole', at: 80, state: 'done', pos: 2400, dur: 2400 },
    ]);
    // a time just inside the limit is a time
    put({ v: 1, history: { a: { id: 'a', at: 1e11, state: 'started', pos: 0, dur: 0 } } });
    expect(works()).toEqual(['a']);
    for (const odd of ['films', 5, ['a'], null]) {
      put({ v: 1, history: odd, progress: { film1: { t: 'film1', pos: 1455, dur: 5400, at: 200 } } });
      expect(watchHistory()).toEqual([]);
    }
  });

  it('ids that are not ids write nothing', () => {
    const before = deviceVersion();
    noteWatched('', 'film1', 1);
    noteWatched('film1', '', 1);
    noteExternal('', 'film1', 1);
    noteExternal('film1', 'x'.repeat(65), 1);
    expect(deviceVersion()).toBe(before);
    expect(stored()).toBeNull();
  });

  it('"امسح بياناتي من هذا الجهاز" clears it with the rest', () => {
    saveProgress('film1', 'film1', 1455, 5400, 100);
    clearDevice();
    expect(watchHistory()).toEqual([]);
  });

  it('a component that shows the history follows it', () => {
    const { result } = renderHook(() => useDevice(watchHistory));
    expect(result.current).toEqual([]);
    act(() => noteWatched('film1', 'film1', 100));
    expect(result.current.map((w) => w.t)).toEqual(['film1']);
    act(() => removeFromHistory('film1'));
    expect(result.current).toEqual([]);
  });
});
