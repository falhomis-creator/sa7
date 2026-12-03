// T082 — The player of a live channel (FR-1401, FR-1402, FR-1406; contract 4 and 5.7).
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { DEVICE_KEY, lastChannel, setLastChannel } from '../src/device/store';
import { makeQueryClient } from '../src/lib/queryClient';
import type { Caps, LiveChannel, LiveResponse } from '../src/lib/types';
import { AudioQueue } from '../src/player/audioQueue';
import { NO_APP_MS, nav } from '../src/player/external';
import { neighbours, vlcLinks } from '../src/player/LivePlayer';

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
    source: string | null = null;
    media: HTMLMediaElement | null = null;
    destroyed = false;
    handlers: Record<string, Handler[]> = {};
    recovered = 0;
    constructor() {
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
    recoverMediaError() {
      this.recovered++;
    }
    destroy() {
      this.destroyed = true;
    }
    emit(data: unknown) {
      for (const h of this.handlers.hlsError ?? []) h('hlsError', data);
    }
  }
  return { FakeHls };
});
vi.mock('hls.js/light', () => ({ default: hlsMock.FakeHls }));
const { FakeHls } = hlsMock;

const BASE = { containers: ['mp4'], video: ['h264'], audio: ['aac'] };
const ANDROID = { ...BASE, hls: 'mse', device: 'android' } as Caps;
const IPHONE = { ...BASE, hls: 'native', device: 'ios' } as Caps;
const DESKTOP = { ...BASE, hls: 'mse', device: 'desktop' } as Caps;

const ch = (id: number, name: string, groupId: number | null, more: Partial<LiveChannel> = {}): LiveChannel => ({ id, name, groupId, logo: null, url: `/live/live${id}.m3u8`, status: 'ok', ...more });
const DATA: LiveResponse = {
  groups: [{ id: 1, name: 'رياضة' }, { id: 2, name: 'أخبار' }],
  channels: [ch(3, 'beIN 1', 1), ch(1, 'الجزيرة', 2), ch(2, 'beIN 2', 1, { status: 'stalled' }), ch(7, 'خارجية', null, { url: 'https://tv.example:8443/hls/a.m3u8?k=1' })],
};

let data: LiveResponse;
let answer: () => Response;
let opened: string[];
let playSpy: ReturnType<typeof vi.fn>;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
beforeEach(() => {
  localStorage.clear();
  caps = ANDROID;
  data = structuredClone(DATA);
  answer = () => json(data);
  opened = [];
  FakeHls.instances = [];
  vi.spyOn(nav, 'go').mockImplementation((u: string) => void opened.push(u));
  playSpy = vi.fn(() => Promise.resolve());
  HTMLMediaElement.prototype.play = playSpy as unknown as HTMLMediaElement['play'];
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (url === '/api/live/channels' ? answer() : json({ error: { code: 'NOT_FOUND', message: 'x', details: null } }, 404))));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function open(path = '/live/3') {
  const router = createMemoryRouter(routes, { initialEntries: ['/live', path], initialIndex: 1 });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const video = () => document.querySelector('video') as HTMLVideoElement | null;
const hls = () => FakeHls.instances.filter((h) => !h.destroyed);
const strip = () => within(screen.getByRole('navigation', { name: 'القنوات' })).getAllByRole('link');

describe('playing a channel', () => {
  it('Android and computers: hls.js gets the playlist and the video; the page asks the backend for the list only', async () => {
    open();
    await screen.findByRole('heading', { name: 'beIN 1' });
    await waitFor(() => expect(hls()).toHaveLength(1));
    expect(hls()[0]?.source).toBe('/live/live3.m3u8');
    expect(hls()[0]?.media).toBe(video());
    expect(video()?.getAttribute('src')).toBeNull();
    expect(video()?.hasAttribute('controls')).toBe(true);
    expect(video()?.playsInline).toBe(true);
    expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0])).toEqual(['/api/live/channels']);
    expect(screen.getByText('رياضة')).toBeTruthy();
  });

  it('an iPhone plays the playlist itself: no hls.js', async () => {
    caps = IPHONE;
    open();
    await screen.findByRole('heading', { name: 'beIN 1' });
    expect(video()?.getAttribute('src')).toBe('/live/live3.m3u8');
    await new Promise((r) => setTimeout(r, 20));
    expect(FakeHls.instances).toEqual([]);
  });

  it('an outside address is played from where it is', async () => {
    open('/live/7');
    await screen.findByRole('heading', { name: 'خارجية' });
    await waitFor(() => expect(hls()[0]?.source).toBe('https://tv.example:8443/hls/a.m3u8?k=1'));
  });

  it('when the browser wants a tap before sound, one button asks for it', async () => {
    caps = IPHONE;
    playSpy.mockImplementation(() => Promise.reject(new DOMException('no', 'NotAllowedError')));
    open();
    await screen.findByRole('heading', { name: 'beIN 1' });
    fireEvent(video() as HTMLVideoElement, new Event('canplay'));
    const tap = await screen.findByRole('button', { name: 'اضغط للتشغيل' });
    playSpy.mockImplementation(() => Promise.resolve());
    fireEvent.click(tap);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'اضغط للتشغيل' })).toBeNull());
  });

  it('a browser that plays no HLS at all is told to use VLC, and the button is there', async () => {
    caps = { ...BASE, hls: 'none', device: 'desktop' } as Caps;
    open();
    await screen.findByRole('heading', { name: 'beIN 1' });
    expect(screen.getByText(/لا يشغّل البث المباشر/)).toBeTruthy();
    expect(video()).toBeNull();
    expect(screen.getByRole('button', { name: 'افتح في VLC' })).toBeTruthy();
  });

  it('the audio playlist is paused when a channel opens (as for a film)', async () => {
    const pause = vi.spyOn(AudioQueue.prototype, 'pause');
    open();
    await screen.findByRole('heading', { name: 'beIN 1' });
    expect(pause).toHaveBeenCalled();
  });

  it('the guards of the film player are not put on a live channel', async () => {
    open();
    await screen.findByRole('heading', { name: 'beIN 1' });
    const v = video() as HTMLVideoElement;
    expect(v.getAttribute('controlslist')).toBeNull();
    expect(v.hasAttribute('disablepictureinpicture')).toBe(false);
    expect(v.getAttribute('x-webkit-airplay')).toBeNull();
  });
});

describe('when it does not play', () => {
  it('hls.js gets over small errors by itself; a media error is recovered once; then the page says so', async () => {
    open();
    await waitFor(() => expect(hls()).toHaveLength(1));
    const h = hls()[0] as InstanceType<typeof FakeHls>;
    act(() => h.emit({ fatal: false, type: 'networkError' }));
    act(() => h.emit({ fatal: false, type: 'mediaError' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(h.recovered).toBe(0);
    expect(h.destroyed).toBe(false);
    act(() => h.emit({ fatal: true, type: 'mediaError' }));
    expect(h.recovered).toBe(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(h.destroyed).toBe(false);
    h.emit({ fatal: true, type: 'mediaError' });
    expect((await screen.findByRole('alert')).textContent).toContain('تعذّر تشغيل القناة.');
    await waitFor(() => expect(h.destroyed).toBe(true)); // nothing goes on loading behind the message
    expect(video()).toBeNull();
    expect(strip()).toHaveLength(4); // the other channels are still one tap away
  });

  it('"حاول مرة أخرى" sets the picture up afresh', async () => {
    open();
    await waitFor(() => expect(hls()).toHaveLength(1));
    hls()[0]?.emit({ fatal: true, type: 'networkError' });
    fireEvent.click(await screen.findByRole('button', { name: 'حاول مرة أخرى' }));
    await waitFor(() => expect(hls()).toHaveLength(1));
    expect(FakeHls.instances).toHaveLength(2);
    expect(hls()[0]?.source).toBe('/live/live3.m3u8');
    expect(hls()[0]?.media).toBe(video());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a channel that failed does not leave its message on the next one', async () => {
    open();
    await waitFor(() => expect(hls()).toHaveLength(1));
    act(() => hls()[0]?.emit({ fatal: true, type: 'networkError' }));
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'القناة التالية: الجزيرة' }));
    await screen.findByRole('heading', { name: 'الجزيرة' });
    await waitFor(() => expect(hls()[0]?.source).toBe('/live/live1.m3u8'));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(video()).not.toBeNull();
  });

  it('a media error is recovered once per channel, not once per visit', async () => {
    open();
    await waitFor(() => expect(hls()).toHaveLength(1));
    act(() => hls()[0]?.emit({ fatal: true, type: 'mediaError' }));
    fireEvent.click(screen.getByRole('button', { name: 'القناة التالية: الجزيرة' }));
    await waitFor(() => expect(hls()[0]?.source).toBe('/live/live1.m3u8'));
    const second = hls()[0] as InstanceType<typeof FakeHls>;
    act(() => second.emit({ fatal: true, type: 'mediaError' }));
    expect(second.recovered).toBe(1);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('the iPhone\'s own player failing says so too', async () => {
    caps = IPHONE;
    open();
    await screen.findByRole('heading', { name: 'beIN 1' });
    fireEvent(video() as HTMLVideoElement, new Event('error'));
    expect((await screen.findByRole('alert')).textContent).toContain('تعذّر تشغيل القناة.');
    fireEvent.click(screen.getByRole('button', { name: 'حاول مرة أخرى' }));
    await waitFor(() => expect(video()?.getAttribute('src')).toBe('/live/live3.m3u8'));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a channel the checker found stopped: said before trying, and the failure says "stopped"', async () => {
    open('/live/2');
    await screen.findByRole('heading', { name: 'beIN 2' });
    expect(screen.getByText(/متوقفة الآن حسب آخر فحص/)).toBeTruthy();
    await waitFor(() => expect(hls()).toHaveLength(1)); // still tried: it may be back
    hls()[0]?.emit({ fatal: true, type: 'networkError' });
    expect((await screen.findByRole('alert')).textContent).toContain('القناة متوقفة الآن.');
  });

  it('a channel that is not in the list (hidden, deleted, a wrong number): said, with the way to the list', async () => {
    for (const p of ['/live/99', '/live/abc', '/live/0', '/live/3abc', '/live/3.0']) {
      open(p);
      expect(await screen.findByText('هذه القناة غير موجودة')).toBeTruthy();
      expect(screen.getByRole('link', { name: 'كل القنوات' }).getAttribute('href')).toBe('/live');
      expect(video()).toBeNull();
      document.body.innerHTML = '';
    }
  });

  it('maintenance that closes the channels: the owner\'s message', async () => {
    answer = () => json({ error: { code: 'MAINTENANCE', message: 'نعود بعد ساعة', details: null } }, 503);
    open();
    expect(await screen.findByText('نعود بعد ساعة', {}, { timeout: 8000 })).toBeTruthy();
  }, 12_000);
});

describe('moving between channels', () => {
  it('the strip has every channel in order, this one marked; next and previous follow the same order', async () => {
    open('/live/1');
    await screen.findByRole('heading', { name: 'الجزيرة' });
    expect(strip().map((a) => [a.textContent, a.getAttribute('aria-current')])).toEqual([['beIN 1', null], ['الجزيرة', 'page'], ['beIN 2', null], ['خارجية', null]]);
    expect(screen.getByRole('button', { name: 'القناة السابقة: beIN 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'القناة التالية: beIN 2' })).toBeTruthy();
  });

  it('another channel: its playlist replaces the old one, and "back" then leads to the list, not through the channels', async () => {
    const router = open('/live/3');
    await waitFor(() => expect(hls()).toHaveLength(1));
    const first = hls()[0] as InstanceType<typeof FakeHls>;
    expect((screen.getByRole('button', { name: 'القناة السابقة' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'القناة التالية: الجزيرة' }));
    await screen.findByRole('heading', { name: 'الجزيرة' });
    await waitFor(() => expect(hls()[0]?.source).toBe('/live/live1.m3u8'));
    expect(first.destroyed).toBe(true);
    fireEvent.click(within(screen.getByRole('navigation', { name: 'القنوات' })).getByRole('link', { name: 'خارجية' }));
    await screen.findByRole('heading', { name: 'خارجية' });
    expect((screen.getByRole('button', { name: 'القناة التالية' }) as HTMLButtonElement).disabled).toBe(true);
    expect(router.state.location.pathname).toBe('/live/7');
    await router.navigate(-1);
    expect(router.state.location.pathname).toBe('/live');
  });

  it('"كل القنوات" returns to the tab of this channel\'s group', async () => {
    open('/live/1');
    await screen.findByRole('heading', { name: 'الجزيرة' });
    expect(screen.getByRole('link', { name: 'كل القنوات' }).getAttribute('href')).toBe('/live?g=2');
  });

  it('one channel only: no strip', async () => {
    data = { groups: [], channels: [ch(3, 'beIN 1', null)] };
    open();
    await screen.findByRole('heading', { name: 'beIN 1' });
    expect(screen.queryByRole('navigation', { name: 'القنوات' })).toBeNull();
  });
});

describe('the last channel (FR-1402)', () => {
  it('opening a channel remembers it on the phone, among whatever else is kept there', async () => {
    localStorage.setItem(DEVICE_KEY, JSON.stringify({ v: 1, prefs: { player: 'vlc' } }));
    open('/live/1');
    await screen.findByRole('heading', { name: 'الجزيرة' });
    await waitFor(() => expect(lastChannel()).toBe(1));
    expect(JSON.parse(localStorage.getItem(DEVICE_KEY) as string)).toEqual({ v: 1, prefs: { player: 'vlc' }, live: { lastChannelId: 1 } });
    fireEvent.click(screen.getByRole('button', { name: 'القناة التالية: beIN 2' }));
    await screen.findByRole('heading', { name: 'beIN 2' });
    await waitFor(() => expect(lastChannel()).toBe(2));
  });

  it('the list page offers it first; a channel that is gone is not offered', async () => {
    setLastChannel(1);
    open('/live');
    const link = await screen.findByRole('link', { name: 'تابع: الجزيرة' });
    expect(link.getAttribute('href')).toBe('/live/1');
    document.body.innerHTML = '';
    setLastChannel(42);
    open('/live');
    await screen.findByRole('list', { name: 'القنوات' });
    expect(screen.queryByRole('link', { name: /^تابع/ })).toBeNull();
  });

  it('nothing remembered: nothing offered; something odd in the storage is not a channel', async () => {
    expect(lastChannel()).toBeNull();
    for (const live of [{ lastChannelId: '3' }, { lastChannelId: -1 }, { lastChannelId: 1.5 }, 'x', null]) {
      localStorage.setItem(DEVICE_KEY, JSON.stringify({ v: 1, live }));
      expect(lastChannel()).toBeNull();
    }
  });
});

describe('"افتح في VLC" (FR-1406)', () => {
  it('Android: the intent for VLC with the channel\'s full address and name, and the VLC page when VLC is missing', async () => {
    open();
    await screen.findByRole('heading', { name: 'beIN 1' });
    fireEvent.click(screen.getByRole('button', { name: 'افتح في VLC' }));
    expect(opened).toEqual([
      `intent://${location.host}/live/live3.m3u8#Intent;scheme=http;type=video/*;package=org.videolan.vlc;S.title=beIN%201;S.browser_fallback_url=${encodeURIComponent(`${location.origin}/get-vlc`)};end`,
    ]);
  });

  it('iPhone: VLC\'s link; still here two seconds later: how to install it', async () => {
    caps = IPHONE;
    open();
    await screen.findByRole('heading', { name: 'beIN 1' });
    vi.useFakeTimers();
    fireEvent.click(screen.getByRole('button', { name: 'افتح في VLC' }));
    expect(opened).toEqual([`vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(`${location.origin}/live/live3.m3u8`)}`]);
    expect(screen.queryByText(/لم يُفتح VLC/)).toBeNull();
    await vi.advanceTimersByTimeAsync(NO_APP_MS + 10);
    vi.useRealTimers();
    expect(await screen.findByText(/لم يُفتح VLC/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'طريقة التثبيت' }).getAttribute('href')).toBe('/get-vlc');
  });

  it('a computer: the full address to copy, and nothing is opened', async () => {
    caps = DESKTOP;
    open();
    await screen.findByRole('heading', { name: 'beIN 1' });
    expect(screen.queryByLabelText('رابط القناة لـ VLC')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'افتح في VLC' }));
    expect((screen.getByLabelText('رابط القناة لـ VLC') as HTMLInputElement).value).toBe(`${location.origin}/live/live3.m3u8`);
    expect(opened).toEqual([]);
  });

  it('vlcLinks: an outside address keeps its own host, scheme and query', () => {
    const l = vlcLinks({ url: 'https://tv.example:8443/hls/a.m3u8?k=1', name: 'قناة' }, 'http://192.168.76.66');
    expect(l.url).toBe('https://tv.example:8443/hls/a.m3u8?k=1');
    expect(l.android).toBe(`intent://tv.example:8443/hls/a.m3u8?k=1#Intent;scheme=https;type=video/*;package=org.videolan.vlc;S.title=${encodeURIComponent('قناة')};S.browser_fallback_url=${encodeURIComponent('http://192.168.76.66/get-vlc')};end`);
    expect(l.ios).toBe(`vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent('https://tv.example:8443/hls/a.m3u8?k=1')}`);
    expect(vlcLinks({ url: '/live/live1.m3u8', name: 'x' }, 'http://192.168.76.66').url).toBe('http://192.168.76.66/live/live1.m3u8');
  });
});

describe('a viewing for the statistics (T104, contract 3.12)', () => {
  const fetchMock = () => fetch as unknown as ReturnType<typeof vi.fn>;
  const events = () =>
    fetchMock()
      .mock.calls.filter((c) => c[0] === '/api/events/view')
      .map((c) => {
        const init = c[1] as RequestInit;
        return { method: init.method, body: JSON.parse(String(init.body)) as unknown };
      });

  it('once the picture plays: one POST with the channel; pauses, a second "playing" or "try again" are not new viewings', async () => {
    open();
    await screen.findByRole('heading', { name: 'beIN 1' });
    expect(events()).toEqual([]); // not before it plays
    const v = video() as HTMLVideoElement;
    fireEvent.playing(v);
    fireEvent.pause(v);
    fireEvent.playing(v);
    await waitFor(() => expect(events()).toEqual([{ method: 'POST', body: { kind: 'live', channelId: 3 } }]));
    act(() => hls()[0]?.emit({ fatal: true, type: 'networkError' }));
    fireEvent.click(await screen.findByRole('button', { name: 'حاول مرة أخرى' }));
    fireEvent.playing(video() as HTMLVideoElement);
    expect(events()).toHaveLength(1);
  });

  it('another channel is another viewing', async () => {
    open();
    await screen.findByRole('heading', { name: 'beIN 1' });
    fireEvent.playing(video() as HTMLVideoElement);
    fireEvent.click(screen.getByRole('button', { name: 'القناة التالية: الجزيرة' }));
    await screen.findByRole('heading', { name: 'الجزيرة' });
    fireEvent.playing(video() as HTMLVideoElement);
    await waitFor(() => expect(events().map((e) => e.body)).toEqual([{ kind: 'live', channelId: 3 }, { kind: 'live', channelId: 1 }]));
  });

  it('a refused or lost answer shows nothing and stops nothing', async () => {
    open(); // the fetch mock answers 404 to everything but the list
    await screen.findByRole('heading', { name: 'beIN 1' });
    fireEvent.playing(video() as HTMLVideoElement);
    await waitFor(() => expect(events()).toHaveLength(1));
    fetchMock().mockImplementation(async (url: string) => {
      if (url === '/api/live/channels') return answer();
      throw new TypeError('network');
    });
    fireEvent.click(screen.getByRole('button', { name: 'القناة التالية: الجزيرة' }));
    await screen.findByRole('heading', { name: 'الجزيرة' });
    fireEvent.playing(video() as HTMLVideoElement);
    await waitFor(() => expect(events()).toHaveLength(2));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(video()).not.toBeNull();
  });

  it('VLC opened on a phone is a viewing; on a computer, once the address is copied', async () => {
    open();
    await screen.findByRole('heading', { name: 'beIN 1' });
    fireEvent.click(screen.getByRole('button', { name: 'افتح في VLC' }));
    await waitFor(() => expect(events().map((e) => e.body)).toEqual([{ kind: 'live', channelId: 3 }]));
  });

  it('a computer: showing the address is not a viewing, a refused copy neither, a copy is', async () => {
    caps = DESKTOP;
    const exec = vi.fn(() => false);
    Object.defineProperty(document, 'execCommand', { value: exec, configurable: true });
    open();
    await screen.findByRole('heading', { name: 'beIN 1' });
    fireEvent.click(screen.getByRole('button', { name: 'افتح في VLC' }));
    fireEvent.click(screen.getByRole('button', { name: 'انسخ الرابط' }));
    await screen.findByText(/لم يُنسخ وحده/);
    expect(events()).toEqual([]);
    exec.mockReturnValue(true);
    fireEvent.click(screen.getByRole('button', { name: 'انسخ الرابط' }));
    await screen.findByRole('button', { name: 'نُسخ الرابط' });
    await waitFor(() => expect(events().map((e) => e.body)).toEqual([{ kind: 'live', channelId: 3 }]));
  });
});

describe('neighbours', () => {
  it('the one before and the one after in the list; none at the ends or for an unknown channel', () => {
    const l = DATA.channels;
    expect([neighbours(l, 3).prev, neighbours(l, 3).next?.id]).toEqual([null, 1]);
    expect([neighbours(l, 2).prev?.id, neighbours(l, 2).next?.id]).toEqual([1, 7]);
    expect([neighbours(l, 7).prev?.id, neighbours(l, 7).next]).toEqual([2, null]);
    expect(neighbours(l, 99)).toEqual({ prev: null, next: null });
  });
});
