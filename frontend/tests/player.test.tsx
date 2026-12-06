// T053 — The player (contract 3.9, 3.10, 5.5; FR-102, FR-103, FR-107).
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';
import type { Caps, PlayRequest, PlayResponse } from '../src/lib/types';
import { clearDevice, continueWatching, DEVICE_KEY, lastEpisode, playerPref, progressOf, saveProgress } from '../src/device/store';
import { SAVE_EVERY_MS, STUCK_LOOK_MS, STUCK_RENEW_MS } from '../src/player/Player';
import { NO_APP_MS, nav } from '../src/player/external';
import { COUNTDOWN_S, forgetUnattended } from '../src/player/NextEpisode';

// ---- What the browser can play: set per test ----
let caps: Caps;
vi.mock('../src/player/capabilities', () => ({ browserCaps: () => caps }));

// ---- hls.js, faked: records what the player asks and lets a test raise its errors ----
const hlsMock = vi.hoisted(() => {
  type Handler = (event: string, data: unknown) => void;
  class FakeHls {
    static instances: FakeHls[] = [];
    static Events = { ERROR: 'hlsError' };
    static ErrorTypes = { NETWORK_ERROR: 'networkError', MEDIA_ERROR: 'mediaError' };
    static isSupported = () => true;
    config: Record<string, unknown>;
    source: string | null = null;
    media: HTMLMediaElement | null = null;
    destroyed = false;
    handlers: Record<string, Handler[]> = {};
    constructor(config: Record<string, unknown> = {}) {
      this.config = config;
      FakeHls.instances.push(this);
    }
    on(ev: string, h: Handler) {
      (this.handlers[ev] ??= []).push(h);
    }
    loadSource(u: string) {
      this.source = u;
    }
    attachMedia(m: HTMLMediaElement) {
      this.media = m;
    }
    recoverMediaError = vi.fn();
    destroy() {
      this.destroyed = true;
    }
    emit(ev: string, data: unknown) {
      for (const h of this.handlers[ev] ?? []) h(ev, data);
    }
  }
  return { FakeHls };
});
vi.mock('hls.js/light', () => ({ default: hlsMock.FakeHls }));
const { FakeHls } = hlsMock;

const ID = 'a'.repeat(32);
const SRC = 'c'.repeat(32);
const ANDROID: Caps = { containers: ['mp4', 'm4v', 'webm', 'mkv'], video: ['h264'], audio: ['aac', 'mp3'], hls: 'mse', device: 'android' };

function response(o: Partial<PlayResponse> & { n?: number } = {}): PlayResponse {
  const n = o.n ?? 1;
  const g = `G${n}`;
  return {
    playId: g,
    route: 'a',
    reasons: ['direct'],
    item: { id: ID, titleId: 'b'.repeat(32), name: 'عائلة زيزي', durationS: 6120, startS: 0 },
    stream: { type: 'file', url: `/s/${g}/عائلة-زيزي.mp4`, mime: 'video/mp4' },
    audio: [{ index: 1, lang: 'ara', label: 'العربية', selected: true }],
    subtitles: [
      { index: 2, lang: 'eng', label: 'الإنجليزية', default: true, text: true, vtt: `/s/${g}/sub/2.vtt`, srt: `/s/${g}/sub/2.srt` },
      { index: 3, lang: 'fre', label: 'الفرنسية', default: false, text: true, vtt: `/s/${g}/sub/3.vtt`, srt: `/s/${g}/sub/3.srt` },
      { index: 4, lang: 'ara', label: 'العربية', default: false, text: false, vtt: null, srt: null },
    ],
    external: {
      url: `http://192.168.76.66/s/F${n}/عائلة-زيزي.mp4`,
      android: `intent://192.168.76.66/s/F${n}/x.mp4#Intent;scheme=http;package=org.videolan.vlc;end`,
      ios: `vlc-x-callback://x-callback-url/stream?url=F${n}`,
      subtitle: null,
    },
    next: null,
    warnings: [],
    expiresAt: '2026-12-02T00:00:00Z',
    ...o,
  };
}
const hlsResponse = (n = 1, more: Partial<PlayResponse> = {}) =>
  response({ n, route: 'b', reasons: ['container', 'audio_codec'], stream: { type: 'hls', url: `/s/H${n}/index.m3u8`, mime: 'application/vnd.apple.mpegurl' }, playId: `H${n}`, ...more });

/** What a look at the stream itself (HEAD /s/...) answers: the file is there unless a test says otherwise. */
let probeStatus: number;
let probes: string[];
const probe = (url: string) => {
  probes.push(url);
  return new Response(null, { status: probeStatus });
};

/**
 * Decision ق-04: for the watch history the player asks the series of an episode for its season and
 * episode numbers (GET /api/titles/…, then its seasons). In these tests no series stands behind the
 * episode: the answer is "not found", and the history goes without numbers (watch-history.test.tsx
 * tests the numbers). `lookups` keeps what was asked.
 */
let lookups: string[];
const lookup = (url: string, init: RequestInit): Response | null => {
  if (init.method !== 'GET' || !/^\/api\/(titles|seasons)\//.test(url)) return null;
  lookups.push(url);
  return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'غير موجود.', details: null } }), { status: 404 });
};

/** The backend: answers each POST /api/play with the next of `answers` (the last one repeats). */
function serve(...answers: (PlayResponse | { status: number; code: string; message: string })[]) {
  const bodies: PlayRequest[] = [];
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === 'HEAD') return probe(url);
      const numbers = lookup(url, init);
      if (numbers) return numbers;
      urls.push(url);
      bodies.push(JSON.parse(String(init.body)) as PlayRequest);
      const a = answers[Math.min(bodies.length - 1, answers.length - 1)];
      if (a && 'status' in a) return new Response(JSON.stringify({ error: { code: a.code, message: a.message, details: null } }), { status: a.status });
      return new Response(JSON.stringify(a), { headers: { 'X-Sa7-Build': 'dev' } });
    }),
  );
  return { bodies, urls };
}

let beacons: { url: string; body: string }[];
let playSpy: ReturnType<typeof vi.fn>;
let opened: string[];
beforeEach(() => {
  clearDevice();
  localStorage.clear();
  opened = [];
  vi.spyOn(nav, 'go').mockImplementation((u: string) => void opened.push(u));
  caps = ANDROID;
  probeStatus = 206;
  probes = [];
  lookups = [];
  FakeHls.instances = [];
  beacons = [];
  Object.defineProperty(navigator, 'sendBeacon', {
    configurable: true,
    value: (url: string, body: Blob | string) => {
      beacons.push({ url, body: typeof body === 'string' ? body : '(blob)' });
      return true;
    },
  });
  playSpy = vi.fn(() => Promise.resolve());
  HTMLMediaElement.prototype.play = playSpy as unknown as HTMLMediaElement['play'];
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (navigator as { sendBeacon?: unknown }).sendBeacon;
});

function open(path = `/watch/${ID}`) {
  const router = createMemoryRouter(routes, { initialEntries: [`/title/${'b'.repeat(32)}`, path], initialIndex: 1 });
  const utils = render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, ...utils };
}
const video = () => document.querySelector('video') as HTMLVideoElement;
const tracks = () => [...document.querySelectorAll('video track')] as HTMLTrackElement[];
/** The media element reports where it is and fires an event. */
function media(event: string, at?: number) {
  const v = video();
  if (at !== undefined) Object.defineProperty(v, 'currentTime', { configurable: true, value: at, writable: true });
  fireEvent(v, new Event(event));
}

describe('asking to play', () => {
  it('sends what this browser can play, the version and the start time from the address', async () => {
    const { bodies, urls } = serve(response());
    open(`/watch/${ID}?source=${SRC}&t=95`);
    await waitFor(() => expect(video()).toBeTruthy());
    expect(urls).toEqual([`/api/play/${ID}`]);
    expect(bodies[0]).toEqual({ sourceId: SRC, caps: ANDROID, prefer: 'auto', audioIndex: null, subtitleIndex: null, startS: 95 });
  });

  it('ignores a malformed version or start time instead of failing', async () => {
    const { bodies } = serve(response());
    open(`/watch/${ID}?source=nope&t=-3`);
    await waitFor(() => expect(video()).toBeTruthy());
    expect(bodies[0]).toMatchObject({ sourceId: null, startS: 0 });
  });

  it('a backend error is shown in its own words, and trying again asks again', async () => {
    const { bodies } = serve({ status: 409, code: 'FILE_MISSING', message: 'هذا العمل غير متاح حالياً.' }, response());
    open();
    expect(await screen.findByText('هذا العمل غير متاح حالياً.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /حاول مرة أخرى/ }));
    await waitFor(() => expect(video()).toBeTruthy());
    expect(bodies).toHaveLength(2);
  });

  it('shows the name, and the way back to the title', async () => {
    serve(response());
    open();
    expect(await screen.findByRole('heading', { name: 'عائلة زيزي' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /صفحة العمل/ }).getAttribute('href')).toBe(`/title/${'b'.repeat(32)}`);
  });
});

describe('route a: the file as it is', () => {
  it('plays the file in the page, inline on phones, by itself', async () => {
    serve(response());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    expect(video().getAttribute('src')).toBe('/s/G1/عائلة-زيزي.mp4');
    expect(video().hasAttribute('playsinline')).toBe(true);
    expect(video().hasAttribute('controls')).toBe(true);
    media('loadedmetadata', 0);
    expect(playSpy).toHaveBeenCalled();
    expect(FakeHls.instances).toHaveLength(0);
  });

  it('starts where it was asked to', async () => {
    serve(response({ item: { ...response().item, startS: 95 } }));
    open(`/watch/${ID}?t=95`);
    await waitFor(() => expect(video()).toBeTruthy());
    media('loadedmetadata', 0);
    expect(video().currentTime).toBe(95);
  });

  it('when the browser refuses to start with sound, a button asks for one tap', async () => {
    playSpy.mockImplementation(() => Promise.reject(new DOMException('no gesture', 'NotAllowedError')));
    serve(response());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    media('loadedmetadata', 0);
    const tap = await screen.findByRole('button', { name: 'اضغط للتشغيل' });
    playSpy.mockImplementation(() => Promise.resolve());
    fireEvent.click(tap);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'اضغط للتشغيل' })).toBeNull());
  });
});

describe('subtitles (FR-107)', () => {
  it('every text subtitle is a track; the one the backend chose shows first', async () => {
    serve(response());
    open();
    await waitFor(() => expect(tracks()).toHaveLength(2));
    expect(tracks().map((t) => [t.getAttribute('src'), t.getAttribute('srclang'), t.getAttribute('label'), t.hasAttribute('default')])).toEqual([
      ['/s/G1/sub/2.vtt', 'en', 'الإنجليزية', true],
      ['/s/G1/sub/3.vtt', 'fr', 'الفرنسية', false],
    ]);
    expect(screen.getByRole('button', { name: 'الإنجليزية' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('choosing another text subtitle, or none, needs no new request', async () => {
    const { bodies } = serve(response());
    open();
    await waitFor(() => expect(tracks()).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: 'الفرنسية' }));
    expect(screen.getByRole('button', { name: 'الفرنسية' }).getAttribute('aria-pressed')).toBe('true');
    expect(tracks().map((t) => t.hasAttribute('default'))).toEqual([false, true]);
    fireEvent.click(screen.getByRole('button', { name: 'بلا ترجمة' }));
    expect(screen.getByRole('button', { name: 'بلا ترجمة' }).getAttribute('aria-pressed')).toBe('true');
    expect(tracks().map((t) => t.hasAttribute('default'))).toEqual([false, false]);
    expect(bodies).toHaveLength(1);
  });

  it('an image subtitle is marked for VLC; choosing it asks again from the same moment (route c)', async () => {
    const { bodies } = serve(response(), response({ n: 2, route: 'c', reasons: ['image_subtitles'], stream: { type: 'file', url: '/s/F2/x.mp4', mime: 'video/mp4' } }));
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    media('timeupdate', 600.4);
    fireEvent.click(screen.getByRole('button', { name: /العربية.*في VLC/ }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ subtitleIndex: 4, startS: 600 });
    expect(await screen.findByText(/ترجمته صور لا يعرضها المتصفح/)).toBeTruthy();
  });

  it('no subtitle line when the file has none', async () => {
    serve(response({ subtitles: [] }));
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    expect(screen.queryByRole('group', { name: 'الترجمة' })).toBeNull();
  });
});

describe('sound tracks', () => {
  const two = [
    { index: 1, lang: 'ara', label: 'العربية', selected: true },
    { index: 5, lang: 'eng', label: 'الإنجليزية', selected: false },
  ];
  it('choosing another sound asks again from the same moment, and ends the old route b session', async () => {
    const { bodies } = serve(hlsResponse(1, { audio: two }), hlsResponse(2, { audio: two.map((a) => ({ ...a, selected: a.index === 5 })) }));
    open();
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1));
    media('timeupdate', 1200.9);
    const sound = screen.getByRole('group', { name: 'الصوت' });
    fireEvent.click(sound.querySelector('button:not([aria-pressed="true"])') as HTMLButtonElement);
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ audioIndex: 5, startS: 1200 });
    await waitFor(() => expect(FakeHls.instances).toHaveLength(2));
    expect(FakeHls.instances[0]?.destroyed).toBe(true);
    expect(beacons).toEqual([{ url: '/api/play/stop', body: JSON.stringify({ playId: 'H1' }) }]);
  });

  it('one sound track: no choice shown', async () => {
    serve(response());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    expect(screen.queryByRole('group', { name: 'الصوت' })).toBeNull();
  });
});

describe('FR-207: the player gives the file to nobody (T062)', () => {
  it('no download button, no picture in picture, no remote playback (casting, AirPlay)', async () => {
    serve(response());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    const v = video();
    expect(v.getAttribute('controlslist')?.split(' ')).toEqual(expect.arrayContaining(['nodownload', 'noremoteplayback']));
    expect(v.hasAttribute('disablepictureinpicture')).toBe(true);
    expect(v.hasAttribute('disableremoteplayback')).toBe(true);
    expect(v.getAttribute('x-webkit-airplay')).toBe('deny');
    expect(v.hasAttribute('controls')).toBe(true); // the subscriber still has play, seek, sound, full screen
    // T111: the download button lives on the title page only, whatever the title allows
    expect(screen.queryByRole('button', { name: /تحميل/ })).toBeNull();
    expect(document.querySelector('a[download]')).toBeNull();
  });

  it('no right-click or long-press menu on the video or around it, no dragging the video out', async () => {
    serve(response());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    const box = video().parentElement as HTMLElement;
    expect(fireEvent.contextMenu(video())).toBe(false); // false: the page prevented the menu
    expect(fireEvent.contextMenu(box)).toBe(false);
    expect(fireEvent.dragStart(video())).toBe(false);
    expect(box.className).toContain('[-webkit-touch-callout:none]');
  });

  it('picture in picture is left at once if a browser enters it anyway (Chrome and Safari ways); full screen stays', async () => {
    const exit = vi.fn(() => Promise.resolve());
    Object.defineProperty(document, 'exitPictureInPicture', { configurable: true, value: exit });
    serve(response());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    const v = video() as HTMLVideoElement & { webkitPresentationMode?: string; webkitSetPresentationMode?: (m: string) => void };
    v.dispatchEvent(new Event('enterpictureinpicture'));
    expect(exit).toHaveBeenCalledTimes(1);
    const setMode = vi.fn();
    v.webkitSetPresentationMode = setMode;
    v.webkitPresentationMode = 'fullscreen';
    v.dispatchEvent(new Event('webkitpresentationmodechanged'));
    expect(setMode).not.toHaveBeenCalled();
    v.webkitPresentationMode = 'picture-in-picture';
    v.dispatchEvent(new Event('webkitpresentationmodechanged'));
    expect(setMode).toHaveBeenCalledWith('inline');
    Reflect.deleteProperty(document, 'exitPictureInPicture');
  });

  it('the guard follows the video made again after a trouble message', async () => {
    const exit = vi.fn(() => Promise.resolve());
    Object.defineProperty(document, 'exitPictureInPicture', { configurable: true, value: exit });
    serve(response(), response({ n: 2 }));
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    media('error');
    fireEvent.click(await screen.findByRole('button', { name: 'حاول مرة أخرى' }));
    await waitFor(() => expect(video()?.getAttribute('src')).toBe('/s/G2/عائلة-زيزي.mp4'));
    video().dispatchEvent(new Event('enterpictureinpicture'));
    expect(exit).toHaveBeenCalledTimes(1);
    Reflect.deleteProperty(document, 'exitPictureInPicture');
  });

  it('no link to the file anywhere on the page (route a, and route b with hls.js)', async () => {
    for (const answer of [response(), hlsResponse()]) {
      serve(answer);
      const { unmount } = open();
      await waitFor(() => expect(video()).toBeTruthy());
      // the video's own src and its subtitle tracks are how it plays, not a link shown to anyone
      const html = document.body.innerHTML.replace(/<video[\s\S]*?<\/video>/g, '');
      expect(html).toContain('صفحة العمل'); // the rest of the page is there
      expect(html.match(/.{0,80}\/s\/[A-Za-z0-9_-]+.{0,20}/)?.[0] ?? null).toBeNull();
      expect(document.querySelectorAll('a[href*="/s/"], a[download]')).toHaveLength(0);
      unmount();
    }
  });
});

describe('route b: HLS', () => {
  it('hls.js on Android, from where it was asked to start', async () => {
    serve(hlsResponse(1, { item: { ...response().item, startS: 300 } }));
    open(`/watch/${ID}?t=300`);
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1));
    const h = FakeHls.instances[0];
    expect(h?.source).toBe('/s/H1/index.m3u8');
    expect(h?.media).toBe(video());
    expect(h?.config.startPosition).toBe(300);
    // hls.js feeds the video itself: a src of its own would fight it
    expect(video().hasAttribute('src')).toBe(false);
  });

  it('the iPhone plays the list itself', async () => {
    caps = { ...ANDROID, hls: 'native', device: 'ios' };
    serve(hlsResponse());
    open();
    await waitFor(() => expect(video()?.getAttribute('src')).toBe('/s/H1/index.m3u8'));
    expect(FakeHls.instances).toHaveLength(0);
  });

  it('leaving the player ends the route b session at once (sendBeacon)', async () => {
    serve(hlsResponse());
    const { router } = open();
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1));
    await act(() => router.navigate(-1));
    expect(beacons).toEqual([{ url: '/api/play/stop', body: JSON.stringify({ playId: 'H1' }) }]);
    expect(FakeHls.instances[0]?.destroyed).toBe(true);
  });

  it('closing the page ends it too', async () => {
    serve(hlsResponse());
    open();
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1));
    fireEvent(window, new Event('pagehide'));
    expect(beacons).toHaveLength(1);
  });

  it('a route a file has no session to end', async () => {
    serve(response());
    const { router } = open();
    await waitFor(() => expect(video()).toBeTruthy());
    await act(() => router.navigate(-1));
    expect(beacons).toEqual([]);
  });
});

describe('when playback breaks', () => {
  it('a lost permission (new address, backend restarted) is renewed silently from the same moment', async () => {
    const { bodies } = serve(hlsResponse(1), hlsResponse(2));
    open();
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1));
    media('playing', 0);
    media('timeupdate', 2500.2);
    act(() => FakeHls.instances[0]?.emit('hlsError', { fatal: true, type: 'networkError', response: { code: 410 } }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ startS: 2500 });
    await waitFor(() => expect(FakeHls.instances[1]?.source).toBe('/s/H2/index.m3u8'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('hls.js keeps a missing segment to itself (not fatal): 403/404/410 still renew at once, and once', async () => {
    const { bodies } = serve(hlsResponse(1), hlsResponse(2));
    open();
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1));
    media('playing', 0);
    media('timeupdate', 40.7);
    act(() => {
      const h = FakeHls.instances[0];
      h?.emit('hlsError', { fatal: false, type: 'networkError', details: 'fragLoadError', response: { code: 404 } });
      h?.emit('hlsError', { fatal: false, type: 'networkError', details: 'fragLoadError', response: { code: 404 } });
    });
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ startS: 40 });
    await waitFor(() => expect(FakeHls.instances[1]?.source).toBe('/s/H2/index.m3u8'));
    expect(bodies).toHaveLength(2);
    // the two errors counted as one renewal: one more break still renews
    media('playing', 0);
    act(() => FakeHls.instances[1]?.emit('hlsError', { fatal: false, type: 'networkError', response: { code: 404 } }));
    await waitFor(() => expect(bodies).toHaveLength(3));
    expect(screen.queryByText(/توقف التشغيل/)).toBeNull();
  });

  it('a late answer about a stream no longer on screen is ignored', async () => {
    let answerProbe: (r: Response) => void = () => undefined;
    let n = 0;
    const two = [
      { index: 1, lang: 'ara', label: 'العربية', selected: true },
      { index: 5, lang: 'eng', label: 'الإنجليزية', selected: false },
    ];
    vi.stubGlobal('fetch', vi.fn((url: string, init: RequestInit) => {
      if (init.method === 'HEAD') return new Promise<Response>((r) => (answerProbe = r));
      const numbers = lookup(url, init);
      if (numbers) return Promise.resolve(numbers);
      n += 1;
      return Promise.resolve(new Response(JSON.stringify(response({ n, audio: two })), { headers: { 'X-Sa7-Build': 'dev' } }));
    }));
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    media('error'); // the page looks at G1...
    fireEvent.click(screen.getByRole('group', { name: 'الصوت' }).querySelector('button:not([aria-pressed="true"])') as HTMLButtonElement);
    await waitFor(() => expect(video().getAttribute('src')).toBe('/s/G2/عائلة-زيزي.mp4'));
    await act(async () => answerProbe(new Response(null, { status: 429 }))); // ...and the answer about G1 comes late
    expect(screen.queryByText(/مشاهدات كثيرة/)).toBeNull();
    expect(video().getAttribute('src')).toBe('/s/G2/عائلة-زيزي.mp4');
  });

  it('the same video element stays through a renewal (a phone in full screen stays there), with a sign while it waits', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    let n = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === 'HEAD') return probe(url);
      const numbers = lookup(url, init);
      if (numbers) return numbers;
      n += 1;
      if (n === 2) await gate;
      return new Response(JSON.stringify(response({ n })), { headers: { 'X-Sa7-Build': 'dev' } });
    }));
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    const el = video();
    media('playing', 0);
    media('timeupdate', 61);
    media('error');
    expect(await screen.findByText('جارٍ الاستئناف…')).toBeTruthy();
    expect(video()).toBe(el);
    release();
    await waitFor(() => expect(video().getAttribute('src')).toBe('/s/G2/عائلة-زيزي.mp4'));
    expect(video()).toBe(el);
    expect(screen.queryByText('جارٍ الاستئناف…')).toBeNull();
  });

  it('the subtitle chosen stays chosen after a renewal', async () => {
    serve(response(), response({ n: 2 }));
    open();
    await waitFor(() => expect(tracks()).toHaveLength(2));
    fireEvent.click(screen.getByRole('button', { name: 'الفرنسية' }));
    media('playing', 0);
    media('error');
    await waitFor(() => expect(tracks()[0]?.getAttribute('src')).toBe('/s/G2/sub/2.vtt'));
    expect(tracks().map((t) => t.hasAttribute('default'))).toEqual([false, true]);
  });

  it('a file that stops mid-way is asked for again from where it stopped', async () => {
    const { bodies } = serve(response(), response({ n: 2 }));
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    media('playing', 0);
    media('timeupdate', 61);
    media('error');
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ startS: 61 });
    await waitFor(() => expect(video().getAttribute('src')).toBe('/s/G2/عائلة-زيزي.mp4'));
  });

  it('not more than twice in a row: then it says so', async () => {
    const { bodies } = serve(response(), response({ n: 2 }), response({ n: 3 }), response({ n: 4 }));
    open();
    for (let n = 1; n <= 3; n++) {
      await waitFor(() => expect(video()?.getAttribute('src')).toBe(`/s/G${n}/عائلة-زيزي.mp4`));
      media('playing', 0);
      media('error');
    }
    expect(await screen.findByText(/توقف التشغيل/)).toBeTruthy();
    expect(bodies).toHaveLength(3);
  });

  it('after half a minute of good playback, renewals count from zero again', async () => {
    const { bodies } = serve(...[1, 2, 3, 4, 5].map((n) => response({ n })));
    open();
    for (let n = 1; n <= 4; n++) {
      await waitFor(() => expect(video()?.getAttribute('src')).toBe(`/s/G${n}/عائلة-زيزي.mp4`));
      media('playing', 0);
      media('timeupdate', n * 100); // playing well, far past the place of the last renewal
      media('timeupdate', n * 100 + 31);
      media('error');
    }
    await waitFor(() => expect(bodies).toHaveLength(5));
    expect(screen.queryByText(/توقف التشغيل/)).toBeNull();
  });

  it('the page looks at the stream to learn why the video stopped (the video element never says)', async () => {
    const { bodies } = serve(response(), response({ n: 2 }));
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    media('playing', 0);
    media('error');
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(probes).toEqual(['/s/G1/عائلة-زيزي.mp4']);
  });

  it.each([403, 404, 410])('%s before it ever started: a new permission, not "your browser cannot play it"', async (status) => {
    probeStatus = status;
    const { bodies } = serve(response(), response({ n: 2 }));
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    media('error');
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(screen.queryByText(/لم يشتغل هذا العمل في متصفحك/)).toBeNull();
  });

  it('429: too many plays from this device or network, said as such (no VLC: it would hit the same limit)', async () => {
    probeStatus = 429;
    const { bodies } = serve(response());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    media('error');
    expect(await screen.findByText(/مشاهدات كثيرة/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /افتح في VLC/ })).toBeNull();
    expect(bodies).toHaveLength(1);
    probeStatus = 206;
    fireEvent.click(screen.getByRole('button', { name: /حاول مرة أخرى/ }));
    await waitFor(() => expect(bodies).toHaveLength(2));
  });

  it('503: playback stopped for a while (maintenance, the NAS)', async () => {
    probeStatus = 503;
    serve(response());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    media('playing', 0);
    media('error');
    expect(await screen.findByText(/التشغيل متوقف مؤقتاً/)).toBeTruthy();
  });

  it('hls.js gives the code itself: 429 is the same message, without a look of its own', async () => {
    serve(hlsResponse());
    open();
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1));
    // hls.js does not retry a 4xx and reports it as not fatal: the code decides
    act(() => FakeHls.instances[0]?.emit('hlsError', { fatal: false, type: 'networkError', response: { code: 429 } }));
    expect(await screen.findByText(/مشاهدات كثيرة/)).toBeTruthy();
    expect(probes).toEqual([]);
  });

  it('a file the browser cannot start offers VLC instead of a black screen', async () => {
    const { bodies } = serve(response(), response({ n: 2, route: 'c', reasons: ['prefer_external'] }));
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    media('error');
    expect(await screen.findByText(/لم يشتغل هذا العمل في متصفحك/)).toBeTruthy();
    expect(bodies).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: /افتح في VLC/ }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ prefer: 'external' });
  });

  it('hls.js media errors are first left to hls.js to recover', async () => {
    const { bodies } = serve(hlsResponse());
    open();
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1));
    act(() => FakeHls.instances[0]?.emit('hlsError', { fatal: true, type: 'mediaError' }));
    expect(FakeHls.instances[0]?.recoverMediaError).toHaveBeenCalledTimes(1);
    expect(bodies).toHaveLength(1);
  });

  it('errors hls.js gets over by itself change nothing', async () => {
    const { bodies } = serve(hlsResponse());
    open();
    await waitFor(() => expect(FakeHls.instances).toHaveLength(1));
    act(() => FakeHls.instances[0]?.emit('hlsError', { fatal: false, type: 'networkError' }));
    expect(bodies).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('route c: VLC (T054)', () => {
  const C = (more: Partial<PlayResponse> = {}) => response({ route: 'c', reasons: ['video_codec', 'container'], ...more });

  it('an Android phone is sent to VLC by itself, through the intent (scenario 2: no extra step)', async () => {
    serve(C());
    open();
    expect(await screen.findByText(/صيغته لا يشغّلها متصفحك/)).toBeTruthy();
    // React opens VLC in an effect, just after drawing the page
    await waitFor(() => expect(opened).toEqual([response().external.android]));
    expect(video()).toBeNull();
    // and the button opens it again
    fireEvent.click(screen.getByRole('button', { name: /افتح في VLC/ }));
    expect(opened).toEqual([response().external.android, response().external.android]);
  });

  it('an iPhone gets VLC\'s link, and after two seconds still here, how to install it (scenario 4)', async () => {
    caps = { ...ANDROID, hls: 'native', device: 'ios' };
    serve(C());
    open();
    await screen.findByText(/صيغته لا يشغّلها متصفحك/);
    await waitFor(() => expect(opened).toEqual([response().external.ios]));
    expect(screen.queryByText(/لم يُفتح VLC/)).toBeNull();
    await act(() => new Promise((r) => setTimeout(r, NO_APP_MS + 50)));
    expect(screen.getByText(/لم يُفتح VLC/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'طريقة التثبيت' }).getAttribute('href')).toBe('/get-vlc');
    fireEvent.click(screen.getByRole('button', { name: /افتح في VLC/ }));
    expect(screen.queryByText(/لم يُفتح VLC/)).toBeNull();
  });

  it('a computer cannot be sent to VLC: the link to copy, and where it goes in VLC', async () => {
    caps = { ...ANDROID, device: 'desktop' };
    vi.stubGlobal('isSecureContext', false);
    const exec = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
    serve(C({ external: { ...response().external, subtitle: 'http://192.168.76.66/s/F1/sub/2.srt' } }));
    open();
    const url = await screen.findByRole('textbox', { name: 'رابط العمل لـ VLC' });
    expect((url as HTMLInputElement).value).toBe(response().external.url);
    expect((screen.getByRole('textbox', { name: 'رابط الترجمة' }) as HTMLInputElement).value).toBe('http://192.168.76.66/s/F1/sub/2.srt');
    expect(screen.getByText(/فتح بث شبكي/)).toBeTruthy();
    expect(opened).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'انسخ الرابط' }));
    expect(await screen.findByRole('button', { name: 'نُسخ الرابط' })).toBeTruthy();
    expect(exec).toHaveBeenCalledWith('copy');
  });

  it('a full route b says why, not that the format is wrong', async () => {
    serve(C({ reasons: ['container', 'remux_cap'] }));
    open();
    expect(await screen.findByText(/التشغيل داخل البوابة مشغول الآن/)).toBeTruthy();
  });

  it('only because of an image subtitle: it can still play here, without subtitles', async () => {
    const { bodies } = serve(C({ reasons: ['image_subtitles'] }), response({ n: 2 }));
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'شاهده هنا بلا ترجمة' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ subtitleIndex: -1, prefer: 'auto' });
    await waitFor(() => expect(video()).toBeTruthy());
  });

  it('a format the browser cannot play offers no way back (there is none)', async () => {
    serve(C({ reasons: ['video_codec', 'image_subtitles'] }));
    open();
    await screen.findByRole('button', { name: /افتح في VLC/ });
    expect(screen.queryByRole('button', { name: /شاهده هنا/ })).toBeNull();
  });
});

describe('VLC from a page that plays (FR-106)', () => {
  it('"افتح في VLC" asks for VLC once, from the same moment, and VLC opens', async () => {
    const { bodies } = serve(response(), C2());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    media('timeupdate', 300.6);
    fireEvent.click(screen.getByRole('button', { name: 'افتح في VLC' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ prefer: 'external', startS: 300 });
    await waitFor(() => expect(opened).toEqual([C2().external.android]));
    expect(playerPref()).toBe('auto'); // once is not a preference
    // and back to the browser
    fireEvent.click(screen.getByRole('button', { name: 'شاهده هنا' }));
    await waitFor(() => expect(bodies).toHaveLength(3));
    expect(bodies[2]).toMatchObject({ prefer: 'auto' });
  });

  it('"always in VLC on this phone" is remembered, and the next title opens in VLC', async () => {
    const { bodies } = serve(response(), C2());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    fireEvent.click(screen.getByRole('switch', { name: 'شغّل دائماً في VLC على هذا الجهاز' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ prefer: 'external' });
    expect(playerPref()).toBe('vlc');
    expect(JSON.parse(localStorage.getItem(DEVICE_KEY) as string)).toMatchObject({ v: 1, prefs: { player: 'vlc' } });
    expect(await screen.findByText('اخترت تشغيل الأعمال في VLC على هذا الجهاز.')).toBeTruthy();
    expect(screen.getByRole('switch', { name: 'شغّل دائماً في VLC على هذا الجهاز' }).getAttribute('aria-checked')).toBe('true');
  });

  it('with the preference saved, the first request already asks for VLC', async () => {
    localStorage.setItem(DEVICE_KEY, JSON.stringify({ v: 1, prefs: { player: 'vlc' } }));
    const { bodies } = serve(C2());
    open();
    await screen.findByText('اخترت تشغيل الأعمال في VLC على هذا الجهاز.');
    expect(bodies[0]).toMatchObject({ prefer: 'external' });
  });

  it('turning the preference off plays here again, and is remembered', async () => {
    localStorage.setItem(DEVICE_KEY, JSON.stringify({ v: 1, prefs: { player: 'vlc' } }));
    const { bodies } = serve(C2(), response({ n: 2 }));
    open();
    fireEvent.click(await screen.findByRole('switch', { name: 'شغّل دائماً في VLC على هذا الجهاز' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ prefer: 'auto' });
    expect(playerPref()).toBe('auto');
    await waitFor(() => expect(video()).toBeTruthy());
  });
});

/** The answer when VLC was asked for. */
function C2(): PlayResponse {
  return response({ n: 2, route: 'c', reasons: ['prefer_external'] });
}

describe('high bitrate (FR-108)', () => {
  it('the player says it under the picture', async () => {
    serve(response({ warnings: ['high_bitrate'] }));
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    expect(screen.getByRole('note').textContent).toContain('جودة عالية وقد تتقطع');
  });

  it('VLC too: the network is the same for it', async () => {
    serve(response({ route: 'c', reasons: ['video_codec'], warnings: ['high_bitrate'] }));
    open();
    expect((await screen.findByRole('note')).textContent).toContain('جودة عالية وقد تتقطع');
  });

  it('nothing for a light file', async () => {
    serve(response());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    expect(screen.queryByRole('note')).toBeNull();
  });
});

// ---------------------------------------------------------------- T085
const TITLE = 'b'.repeat(32);
/** The video says how long it is and whether it is paused (jsdom's own never plays). */
function shape(o: { duration?: number; paused?: boolean }) {
  const v = video();
  if (o.duration !== undefined) Object.defineProperty(v, 'duration', { configurable: true, value: o.duration });
  if (o.paused !== undefined) Object.defineProperty(v, 'paused', { configurable: true, value: o.paused });
}

describe('T085: the place is kept on the phone, and the film goes on from it (FR-501, FR-505)', () => {
  it('without a moment in the address the film is asked from where this phone left it; the address wins', async () => {
    saveProgress(ID, ID, 1380, 6120);
    const first = serve(response({ item: { ...response().item, startS: 1380 } }));
    const a = open();
    await waitFor(() => expect(first.bodies).toHaveLength(1));
    expect(first.bodies[0]).toMatchObject({ startS: 1380 });
    a.unmount();
    const second = serve(response());
    open(`/watch/${ID}?t=95`);
    await waitFor(() => expect(second.bodies).toHaveLength(1));
    expect(second.bodies[0]).toMatchObject({ startS: 95 });
    // the moment came from the address, not from the kept place: nothing to go back from
    await waitFor(() => expect(video()).toBeTruthy());
    expect(screen.queryByRole('button', { name: 'من البداية' })).toBeNull();
  });

  it('nothing kept: from the start, and no note', async () => {
    const { bodies } = serve(response());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    expect(bodies[0]).toMatchObject({ startS: 0 });
    expect(screen.queryByRole('button', { name: 'من البداية' })).toBeNull();
  });

  it('the place is written while the picture moves: at once, then every ten seconds, and on pause', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: 1_764_000_000_000 });
    serve(response());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    shape({ duration: 6120.4 });
    media('timeupdate', 300); // not playing yet (the browser reports a position while it loads)
    expect(progressOf(ID)).toBeNull();
    media('playing', 300);
    media('timeupdate', 300);
    expect(progressOf(ID)).toEqual({ t: TITLE, pos: 300, dur: 6120, at: 1_764_000_000 });
    media('timeupdate', 305);
    expect(progressOf(ID)?.pos).toBe(300);
    vi.setSystemTime(Date.now() + SAVE_EVERY_MS);
    media('timeupdate', 310);
    expect(progressOf(ID)?.pos).toBe(310);
    media('pause', 312);
    expect(progressOf(ID)?.pos).toBe(312);
  });

  it('the length comes from the answer when the video does not know it (a list still loading)', async () => {
    serve(response());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    media('playing', 400);
    media('timeupdate', 400);
    expect(progressOf(ID)).toMatchObject({ pos: 400, dur: 6120 });
  });

  it('a film watched to its end leaves "continue watching"', async () => {
    serve(response());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    shape({ duration: 6120 });
    media('playing', 3000);
    media('timeupdate', 3000);
    expect(continueWatching()).toHaveLength(1);
    media('ended', 6120);
    expect(continueWatching()).toEqual([]);
  });

  it('an episode is the last of its series; watched to its end, the one after it is the one to go on with', async () => {
    const NEXT = 'c'.repeat(32);
    serve(response({ item: { ...response().item, id: ID, titleId: TITLE }, next: { id: NEXT, name: 'الحلقة 8' } }));
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    shape({ duration: 2400 });
    media('playing', 600);
    media('timeupdate', 600);
    expect(lastEpisode(TITLE)).toBe(ID);
    media('ended', 2400);
    expect(lastEpisode(TITLE)).toBe(NEXT);
    expect(progressOf(ID)).toBeNull();
  });

  it('leaving the player, or the browser putting the page away, writes the last moment', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    serve(response());
    const { unmount } = open();
    await waitFor(() => expect(video()).toBeTruthy());
    media('playing', 500);
    media('timeupdate', 500);
    media('timeupdate', 507); // inside the ten seconds: not written yet
    expect(progressOf(ID)?.pos).toBe(500);
    window.dispatchEvent(new Event('pagehide'));
    expect(progressOf(ID)?.pos).toBe(507);
    media('timeupdate', 509);
    unmount();
    expect(progressOf(ID)?.pos).toBe(509);
  });

  it('a film that goes on from a kept place says so, and "من البداية" forgets the place and goes back', async () => {
    saveProgress(ID, ID, 1380, 6120);
    serve(response({ item: { ...response().item, startS: 1380 } }));
    open();
    const back = await screen.findByRole('button', { name: 'من البداية' });
    expect(screen.getByRole('status').textContent).toContain('تُكمل من حيث توقفت، بعد 23 دقيقة');
    media('loadedmetadata', 0);
    expect(video().currentTime).toBe(1380);
    fireEvent.click(back);
    expect(video().currentTime).toBe(0);
    expect(progressOf(ID)).toBeNull();
    expect(screen.queryByRole('button', { name: 'من البداية' })).toBeNull();
  });
});

describe('a film left for hours, and a picture that stands still without an error', () => {
  it('the permission is asked again a minute before it ends, when the film plays on', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { bodies } = serve(response({ n: 1, expiresInS: 3 * 3600 }), response({ n: 2, expiresInS: 3 * 3600 }));
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    media('playing', 0);
    media('timeupdate', 900);
    media('pause', 900);
    vi.setSystemTime(Date.now() + (3 * 3600 - 61) * 1000);
    media('play', 900);
    expect(bodies).toHaveLength(1); // not yet
    vi.setSystemTime(Date.now() + 2000);
    media('play', 900);
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ startS: 900 });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a backend that does not say how long the permission lasts: nothing is asked again by the clock', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { bodies } = serve(response());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    media('playing', 0);
    vi.setSystemTime(Date.now() + 24 * 3600 * 1000);
    media('play', 900);
    await act(() => vi.advanceTimersByTimeAsync(100));
    expect(bodies).toHaveLength(1);
  });

  it('standing still while it should play: the page looks at the stream, and a permission that is gone is renewed at once', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { bodies } = serve(response({ n: 1 }), response({ n: 2 }));
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    shape({ paused: false });
    media('playing', 1800);
    media('timeupdate', 1800);
    probeStatus = 410;
    await act(() => vi.advanceTimersByTimeAsync(STUCK_LOOK_MS - 100));
    expect(probes).toEqual([]);
    await act(() => vi.advanceTimersByTimeAsync(5200));
    expect(probes).toEqual(['/s/G1/عائلة-زيزي.mp4']);
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ startS: 1800 });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a stream that answers: slow Wi-Fi is left alone for a minute, then the film is started again from that second', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { bodies } = serve(response({ n: 1 }), response({ n: 2 }));
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    shape({ paused: false });
    media('playing', 1800);
    media('timeupdate', 1800);
    await act(() => vi.advanceTimersByTimeAsync(STUCK_RENEW_MS - STUCK_LOOK_MS + 5000));
    expect(probes.length).toBeGreaterThanOrEqual(3);
    expect(bodies).toHaveLength(1);
    await act(() => vi.advanceTimersByTimeAsync(STUCK_LOOK_MS));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ startS: 1800 });
  });

  it('paused, moving, not started yet, or off the network: nothing is looked at or asked again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { bodies } = serve(response());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    // not started yet
    shape({ paused: false });
    await act(() => vi.advanceTimersByTimeAsync(STUCK_RENEW_MS + 20_000));
    // paused
    media('playing', 100);
    shape({ paused: true });
    await act(() => vi.advanceTimersByTimeAsync(STUCK_RENEW_MS + 20_000));
    // moving
    shape({ paused: false });
    for (let i = 1; i <= 16; i++) {
      media('timeupdate', 100 + i * 5);
      await act(() => vi.advanceTimersByTimeAsync(5000));
    }
    expect(probes).toEqual([]);
    // standing still with the network gone: looked at, never asked again
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('offline'))));
    await act(() => vi.advanceTimersByTimeAsync(STUCK_RENEW_MS * 2));
    expect(bodies).toHaveLength(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('T087: the next episode from inside the player (FR-601)', () => {
  const NEXT = 'c'.repeat(32);
  const episode = (n: number, more: Partial<PlayResponse> = {}) => response({ n, item: { ...response().item, durationS: 2400 }, next: { id: NEXT, name: 'الحلقة 8' }, ...more });
  beforeEach(() => forgetUnattended());

  it('nothing before the last 30 seconds; then the button, and it opens the next episode in place of this one', async () => {
    serve(episode(1), episode(2, { next: null }));
    const { router } = open();
    await waitFor(() => expect(video()).toBeTruthy());
    shape({ duration: 2400 });
    media('playing', 100);
    media('timeupdate', 2369);
    expect(screen.queryByRole('button', { name: 'الحلقة التالية' })).toBeNull();
    media('timeupdate', 2370);
    fireEvent.click(screen.getByRole('button', { name: 'الحلقة التالية' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/watch/${NEXT}`));
    await router.navigate(-1);
    expect(router.state.location.pathname).toBe(`/title/${TITLE}`);
  });

  it('going back before the end takes the button away', async () => {
    serve(episode(1));
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    shape({ duration: 2400 });
    media('playing', 100);
    media('timeupdate', 2390);
    expect(screen.getByRole('button', { name: 'الحلقة التالية' })).toBeTruthy();
    media('timeupdate', 600);
    expect(screen.queryByRole('button', { name: 'الحلقة التالية' })).toBeNull();
  });

  it('the episode ends: ten seconds, then the next one by itself', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    serve(episode(1), episode(2, { next: null }));
    const { router } = open();
    await waitFor(() => expect(video()).toBeTruthy());
    shape({ duration: 2400 });
    media('playing', 100);
    media('ended', 2400);
    expect(screen.getByText(`تبدأ الحلقة التالية خلال ${COUNTDOWN_S} ث`)).toBeTruthy();
    for (let i = 0; i < COUNTDOWN_S - 1; i++) await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(router.state.location.pathname).toBe(`/watch/${ID}`);
    await act(() => vi.advanceTimersByTimeAsync(1100));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/watch/${NEXT}`));
  });

  it('a film, or the last episode: nothing is offered', async () => {
    serve(response({ item: { ...response().item, durationS: 2400 } }));
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    shape({ duration: 2400 });
    media('playing', 100);
    media('timeupdate', 2395);
    media('ended', 2400);
    expect(screen.queryByText(/الحلقة التالية/)).toBeNull();
  });
});

describe('T088: an episode goes to VLC with the rest of its season (FR-602, FR-504)', () => {
  const EP_TITLE = 'b'.repeat(32);
  const LIST = {
    url: 'http://192.168.76.66/api/playlist/S.m3u?from=E',
    android: 'intent://192.168.76.66/api/playlist/S.m3u?from=E#Intent;scheme=http;type=video/*;package=org.videolan.vlc;end',
    ios: 'vlc-x-callback://x-callback-url/stream?url=LIST',
    subtitle: null,
  };
  const episodeC = (more: Partial<PlayResponse> = {}) =>
    response({ route: 'c', reasons: ['video_codec'], item: { ...response().item, id: ID, titleId: EP_TITLE }, playlist: LIST, ...more });

  it('Android: VLC gets the list from this episode, by itself and from the button; the episode is the one to go on with', async () => {
    serve(episodeC());
    open();
    await waitFor(() => expect(opened).toEqual([LIST.android]));
    expect(lastEpisode(EP_TITLE)).toBe(ID);
    fireEvent.click(screen.getByRole('button', { name: /افتح في VLC/ }));
    expect(opened).toEqual([LIST.android, LIST.android]);
  });

  it('iPhone: the list through VLC\'s link', async () => {
    caps = { ...ANDROID, hls: 'native', device: 'ios' };
    serve(episodeC());
    open();
    await waitFor(() => expect(opened).toEqual([LIST.ios]));
  });

  it('a computer: the list\'s link to copy, said as such; the episode is still the one to go on with', async () => {
    caps = { ...ANDROID, device: 'desktop' };
    serve(episodeC({ external: { ...response().external, subtitle: 'http://192.168.76.66/s/F1/sub/2.srt' } }));
    open();
    const url = await screen.findByRole('textbox', { name: 'رابط الحلقات لـ VLC' });
    expect((url as HTMLInputElement).value).toBe(LIST.url);
    expect(screen.getByText(/فيه هذه الحلقة وما بعدها من الموسم/)).toBeTruthy();
    // the subtitles go inside the list
    expect(screen.queryByRole('textbox', { name: 'رابط الترجمة' })).toBeNull();
    expect(opened).toEqual([]);
    // kept by an effect, which may run after the link is already on the page (it did, once, on the
    // server: deploy of 2026-12-06 19:08)
    await waitFor(() => expect(lastEpisode(EP_TITLE)).toBe(ID));
  });

  it('a film: the file itself, and nothing is kept as an episode', async () => {
    serve(response({ route: 'c', reasons: ['video_codec'], item: { ...response().item, id: ID, titleId: ID } }));
    open();
    await waitFor(() => expect(opened).toEqual([response().external.android]));
    expect(lastEpisode(ID)).toBeNull();
  });

  it('a backend older than T088 (no list): the episode\'s own file', async () => {
    serve(episodeC({ playlist: undefined }));
    open();
    await waitFor(() => expect(opened).toEqual([response().external.android]));
    expect(lastEpisode(EP_TITLE)).toBe(ID);
  });

  it('"شغّل دائماً في VLC" with an episode: the list too', async () => {
    serve(episodeC({ reasons: ['prefer_external'] }));
    open();
    await waitFor(() => expect(opened).toEqual([LIST.android]));
  });
});

