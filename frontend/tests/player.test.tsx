// T053 — The player (contract 3.9, 3.10, 5.5; FR-102, FR-103, FR-107).
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';
import type { Caps, PlayRequest, PlayResponse } from '../src/lib/types';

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

/** The backend: answers each POST /api/play with the next of `answers` (the last one repeats). */
function serve(...answers: (PlayResponse | { status: number; code: string; message: string })[]) {
  const bodies: PlayRequest[] = [];
  const urls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === 'HEAD') return probe(url);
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
beforeEach(() => {
  caps = ANDROID;
  probeStatus = 206;
  probes = [];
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
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
      if (init.method === 'HEAD') return new Promise<Response>((r) => (answerProbe = r));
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

describe('route c: VLC', () => {
  it.each([
    ['android', 'intent://192.168.76.66/s/F1/x.mp4#Intent;scheme=http;package=org.videolan.vlc;end'],
    ['ios', 'vlc-x-callback://x-callback-url/stream?url=F1'],
    ['desktop', 'http://192.168.76.66/s/F1/عائلة-زيزي.mp4'],
  ] as const)('on %s the button opens VLC the way that device does', async (device, href) => {
    caps = { ...ANDROID, device };
    serve(response({ route: 'c', reasons: ['video_codec', 'container'] }));
    open();
    expect(await screen.findByText(/صيغته لا يشغّلها متصفحك/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /افتح في VLC/ }).getAttribute('href')).toBe(href);
    expect(video()).toBeNull();
  });

  it('only because of an image subtitle: it can still play here, without subtitles', async () => {
    const { bodies } = serve(response({ route: 'c', reasons: ['image_subtitles'] }), response({ n: 2 }));
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'شاهده هنا بلا ترجمة' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ subtitleIndex: -1, prefer: 'auto' });
    await waitFor(() => expect(video()).toBeTruthy());
  });

  it('chosen VLC: the way back to the browser', async () => {
    const { bodies } = serve(response({ route: 'c', reasons: ['prefer_external'] }), response({ n: 2 }));
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'شاهده هنا' }));
    await waitFor(() => expect(bodies).toHaveLength(2));
    expect(bodies[1]).toMatchObject({ prefer: 'auto' });
  });

  it('a format the browser cannot play offers no way back (there is none)', async () => {
    serve(response({ route: 'c', reasons: ['video_codec', 'image_subtitles'] }));
    open();
    await screen.findByRole('link', { name: /افتح في VLC/ });
    expect(screen.queryByRole('button', { name: /شاهده هنا/ })).toBeNull();
  });

  it('a full route b says why, not that the format is wrong', async () => {
    serve(response({ route: 'c', reasons: ['container', 'remux_cap'] }));
    open();
    expect(await screen.findByText(/التشغيل داخل البوابة مشغول الآن/)).toBeTruthy();
  });

  it('a page that plays in the browser still offers VLC (FR-106)', async () => {
    serve(response());
    open();
    await waitFor(() => expect(video()).toBeTruthy());
    expect(screen.getByRole('link', { name: /افتح في VLC/ }).getAttribute('href')).toBe(response().external.android);
  });
});
