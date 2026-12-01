// T057 — The audio sections' player (FR-109): a playlist that goes on with the screen off.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../src/lib/api';
import type { Caps, PlayRequest, PlayResponse } from '../src/lib/types';
import { AudioQueue, MAX_FAILURES, type QueueItem } from '../src/player/audioQueue';

const CAPS: Caps = { containers: ['mp4'], video: ['h264'], audio: ['aac', 'mp3'], hls: 'mse', device: 'android' };
const item = (n: number): QueueItem => ({ id: n.toString(16).padStart(32, '0'), name: `شيلة ${n}`, sub: 'شيلات', posterTag: n % 2 ? `p${n}` : null });

function answer(id: string, more: Partial<PlayResponse> = {}): PlayResponse {
  return {
    playId: `G-${id}`, route: 'a', reasons: ['direct'],
    item: { id, titleId: id, name: `اسم ${id.slice(-2)}`, durationS: 240, startS: 0 },
    stream: { type: 'file', url: `/s/G-${id}/song.mp3`, mime: 'audio/mpeg' },
    audio: [], subtitles: [], external: { url: '', android: '', ios: '', subtitle: null },
    next: null, warnings: [], expiresAt: new Date(Date.now() + 3 * 3600_000).toISOString(), ...more,
  };
}

/** A media session that records what the lock screen gets. */
function fakeSession() {
  const handlers: Record<string, ((d?: { seekTime?: number }) => void) | null> = {};
  return {
    metadata: null as unknown,
    playbackState: 'none',
    handlers,
    setActionHandler: vi.fn((a: string, h: ((d?: { seekTime?: number }) => void) | null) => {
      handlers[a] = h;
    }),
    setPositionState: vi.fn(),
  };
}

let calls: { id: string; body: PlayRequest }[];
let fail: Record<string, ApiError>;
let session: ReturnType<typeof fakeSession>;
let probe: number | null;
function make() {
  const q = new AudioQueue({
    caps: () => CAPS,
    start: async (id, body) => {
      calls.push({ id, body });
      if (fail[id]) throw fail[id];
      return answer(id);
    },
    status: async () => probe,
    session: session as unknown as MediaSession,
    metadata: (m) => m,
  });
  return q;
}
const flush = () => new Promise((r) => setTimeout(r, 0));
const fire = (q: AudioQueue, event: string, at?: number) => {
  if (at !== undefined) Object.defineProperty(q.audio, 'currentTime', { configurable: true, writable: true, value: at });
  q.audio.dispatchEvent(new Event(event));
};

let playSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  calls = [];
  fail = {};
  probe = 206;
  session = fakeSession();
  playSpy = vi.fn(() => Promise.resolve());
  HTMLMediaElement.prototype.play = playSpy as unknown as HTMLMediaElement['play'];
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();
});
afterEach(() => vi.restoreAllMocks());

describe('starting a playlist', () => {
  it('asks for the chosen track only (audio: always in the page, never VLC), and plays it', async () => {
    const q = make();
    q.play([item(1), item(2), item(3)], 1);
    expect(q.state.index).toBe(1);
    await flush();
    expect(calls[0]).toEqual({ id: item(2).id, body: { sourceId: null, caps: CAPS, prefer: 'auto', audioIndex: null, subtitleIndex: null, startS: 0 } });
    expect(q.audio.getAttribute('src')).toBe(`/s/G-${item(2).id}/song.mp3`);
    expect(playSpy).toHaveBeenCalled();
  });

  it('unlocks the element within the tap itself (an iPhone plays later tracks only on an element a tap started)', () => {
    const q = make();
    q.play([item(1)], 0);
    // before any request has answered, play() was already called once, synchronously
    expect(playSpy).toHaveBeenCalledTimes(1);
  });

  it('the next track\'s permission is fetched while this one plays: no request needed when the screen is off', async () => {
    const q = make();
    q.play([item(1), item(2)], 0);
    await flush();
    fire(q, 'playing');
    await flush();
    expect(calls.map((c) => c.id)).toEqual([item(1).id, item(2).id]);
    fire(q, 'ended');
    await flush();
    expect(calls).toHaveLength(2); // nothing new: the prepared answer was used
    expect(q.state.index).toBe(1);
    expect(q.audio.getAttribute('src')).toBe(`/s/G-${item(2).id}/song.mp3`);
  });

  it('a prepared permission that is about to run out is asked for again', async () => {
    const q = make();
    q.play([item(1), item(2)], 0);
    await flush();
    fire(q, 'playing');
    await flush();
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3 * 3600_000);
    fire(q, 'ended');
    await flush();
    expect(calls.map((c) => c.id)).toEqual([item(1).id, item(2).id, item(2).id]);
  });
});

describe('moving along', () => {
  it('next and previous; previous after a few seconds goes back to the start of the track', async () => {
    const q = make();
    q.play([item(1), item(2), item(3)], 0);
    await flush();
    q.next();
    await flush();
    expect(q.state.index).toBe(1);
    fire(q, 'timeupdate', 40);
    q.prev();
    expect(q.state.index).toBe(1);
    expect(q.audio.currentTime).toBe(0);
    fire(q, 'timeupdate', 1);
    q.prev();
    await flush();
    expect(q.state.index).toBe(0);
  });

  it('the end of the list stops there; jumping to any track works', async () => {
    const q = make();
    q.play([item(1), item(2)], 1);
    await flush();
    fire(q, 'ended');
    await flush();
    expect(q.state).toMatchObject({ index: 1, playing: false });
    q.jump(0);
    await flush();
    expect(q.state.index).toBe(0);
    expect(q.audio.getAttribute('src')).toBe(`/s/G-${item(1).id}/song.mp3`);
  });

  it('more of the section is loaded before the list runs out', async () => {
    const more = vi.fn(async () => [item(3), item(1), item(4)]);
    const q = make();
    q.play([item(1), item(2)], 0, more);
    await flush();
    expect(more).toHaveBeenCalledTimes(1);
    await flush();
    // item 1 is already there: not twice
    expect(q.state.items.map((i) => i.name)).toEqual(['شيلة 1', 'شيلة 2', 'شيلة 3', 'شيلة 4']);
  });

  it('a new playlist replaces the old one', async () => {
    const q = make();
    q.play([item(1), item(2)], 0);
    await flush();
    q.play([item(7)], 0);
    await flush();
    expect(q.state.items.map((i) => i.name)).toEqual(['شيلة 7']);
    expect(q.audio.getAttribute('src')).toBe(`/s/G-${item(7).id}/song.mp3`);
  });

  it('close stops and empties it', async () => {
    const q = make();
    q.play([item(1)], 0);
    await flush();
    q.close();
    expect(q.state.items).toEqual([]);
    expect(q.audio.hasAttribute('src')).toBe(false);
    expect(session.playbackState).toBe('none');
  });
});

describe('the lock screen and the notification (Media Session)', () => {
  it('shows the track, and its buttons work', async () => {
    const q = make();
    q.play([item(1), item(2)], 0);
    await flush();
    expect(session.metadata).toMatchObject({ title: 'شيلة 1', artist: 'شيلات', artwork: [{ src: expect.stringContaining(`/img/${item(1).id}/Primary/`) }] });
    fire(q, 'playing');
    expect(session.playbackState).toBe('playing');
    session.handlers.nexttrack?.();
    await flush();
    expect(q.state.index).toBe(1);
    expect(session.metadata).toMatchObject({ title: 'شيلة 2', artwork: [] }); // no picture: none sent
    session.handlers.pause?.();
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
    session.handlers.seekto?.({ seekTime: 75 });
    expect(q.audio.currentTime).toBe(75);
  });
});

describe('when a track fails', () => {
  it('a track the backend cannot give (missing file) is skipped, and said', async () => {
    fail[item(2).id] = new ApiError('FILE_MISSING', 'هذا العمل غير متاح حالياً.', 409);
    const q = make();
    q.play([item(1), item(2), item(3)], 1);
    await flush();
    await flush();
    expect(q.state.index).toBe(2);
    expect(q.state.notice).toBe('تخطّينا «شيلة 2»: هذا العمل غير متاح حالياً.');
  });

  it(`stops after ${MAX_FAILURES} failures in a row instead of running through the whole list`, async () => {
    const down = new ApiError('NAS_DOWN', 'التشغيل متوقف مؤقتاً، حاول بعد دقائق.', 503);
    for (let n = 1; n <= 6; n++) fail[item(n).id] = down;
    const q = make();
    q.play([1, 2, 3, 4, 5, 6].map(item), 0);
    for (let i = 0; i < 10; i++) await flush();
    expect(calls).toHaveLength(MAX_FAILURES);
    expect(q.state).toMatchObject({ playing: false, notice: 'التشغيل متوقف مؤقتاً، حاول بعد دقائق.' });
  });

  it('a lost permission mid-track (403/404/410) is renewed from the same moment, once', async () => {
    probe = 410;
    const q = make();
    q.play([item(1), item(2)], 0);
    await flush();
    fire(q, 'playing');
    await flush();
    fire(q, 'timeupdate', 130.6);
    fire(q, 'error');
    await flush();
    await flush();
    expect(calls.at(-1)).toMatchObject({ id: item(1).id, body: { startS: 130 } });
    expect(q.state.index).toBe(0);
  });

  it('a file the browser cannot play goes on to the next', async () => {
    probe = 206;
    const q = make();
    q.play([item(1), item(2)], 0);
    await flush();
    fire(q, 'error');
    await flush();
    await flush();
    expect(q.state.index).toBe(1);
  });
});

describe('FR-207 (T062): the audio element gives the file to nobody', () => {
  it('no controls, no remote playback (the media notification cast button, AirPlay), no menu', () => {
    const q = make();
    expect(q.audio.controls).toBe(false);
    expect(q.audio.getAttribute('controlslist')?.split(' ')).toEqual(expect.arrayContaining(['nodownload', 'noremoteplayback']));
    expect(q.audio.hasAttribute('disableremoteplayback')).toBe(true);
    expect(q.audio.getAttribute('x-webkit-airplay')).toBe('deny');
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true });
    q.audio.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
  });
});
