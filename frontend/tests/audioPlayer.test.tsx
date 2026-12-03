// T057 — The audio player in the pages (FR-109): the bar, playlists from a section, and the way in.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';
import type { Caps, PlayRequest, PlayResponse, SectionPage, TitleCard, TitleDetail } from '../src/lib/types';

const caps: Caps = { containers: ['mp4'], video: ['h264'], audio: ['aac', 'mp3'], hls: 'mse', device: 'android' };
vi.mock('../src/player/capabilities', () => ({ browserCaps: () => caps }));

const SEC = 5;
const id = (n: number) => n.toString(16).padStart(32, 'd');
const card = (n: number): TitleCard => ({
  id: id(n), kind: 'audio', name: `شيلة ${n}`, year: null, rating: null, sectionId: SEC, posterTag: null,
  badges: { quality: null, lang: null, isNew: false, needsVlc: false }, seasonCount: null, episodeCount: null,
});
const TOTAL = 50;
const detail = (n: number): TitleDetail => ({
  ...card(n), originalTitle: null, overview: null, genres: [], runtimeS: 240, premiereDate: null, backdropTag: null,
  section: { id: SEC, name: 'شيلات' }, files: [{ sourceId: 'f'.repeat(32), quality: null, container: 'mp3', sizeBytes: 1, durationS: 240, compat: 'web', highBitrate: false, audio: [], subtitles: [] }],
  seasons: [], album: null, artist: n === 3 ? 'فرقة الأنصار' : null, officialRating: null, download: false,
}) as TitleDetail;
const playAnswer = (itemId: string, more: Partial<PlayResponse> = {}): PlayResponse => ({
  playId: `G${itemId.slice(-2)}`, route: 'a', reasons: ['direct'],
  item: { id: itemId, titleId: itemId, name: 'x', durationS: 240, startS: 0 },
  stream: { type: 'file', url: `/s/G${itemId.slice(-2)}/s.mp3`, mime: 'audio/mpeg' },
  audio: [], subtitles: [], external: { url: '', android: '', ios: '', subtitle: null },
  next: null, warnings: [], expiresAt: new Date(Date.now() + 3600_000).toISOString(), ...more,
});

let plays: { id: string; body: PlayRequest }[];
function serve() {
  plays = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const u = new URL(url, 'http://x');
    const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'X-Sa7-Build': 'dev' } });
    const play = /^\/api\/play\/([0-9a-f]{32})$/.exec(u.pathname);
    if (play && init.method === 'POST') {
      plays.push({ id: play[1] as string, body: JSON.parse(String(init.body)) });
      return json(playAnswer(play[1] as string));
    }
    if (u.pathname === `/api/sections/${SEC}/items`) {
      const offset = Number(u.searchParams.get('offset') ?? 0);
      const limit = Number(u.searchParams.get('limit') ?? 40);
      const items = Array.from({ length: Math.max(0, Math.min(limit, TOTAL - offset)) }, (_, i) => card(offset + i + 1));
      const page: SectionPage = { section: { id: SEC, name: 'شيلات', kind: 'audio', icon: null }, items, total: TOTAL, nextOffset: offset + items.length < TOTAL ? offset + items.length : null };
      return json(page);
    }
    const t = /^\/api\/titles\/([0-9a-f]{32})$/.exec(u.pathname);
    if (t) return json(detail(parseInt((t[1] as string).replace(/^d+/, ''), 16)));
    return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'لم نجد هذا العمل.', details: null } }), { status: 404 });
  }));
}

let playSpy: ReturnType<typeof vi.fn>;
let pauseSpy: ReturnType<typeof vi.fn>;
beforeEach(() => {
  serve();
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  playSpy = vi.fn(() => Promise.resolve());
  pauseSpy = vi.fn();
  HTMLMediaElement.prototype.play = playSpy as unknown as HTMLMediaElement['play'];
  HTMLMediaElement.prototype.pause = pauseSpy as unknown as HTMLMediaElement['pause'];
  HTMLMediaElement.prototype.load = vi.fn();
  localStorage.clear();
});
afterEach(() => vi.unstubAllGlobals());

function open(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const bar = () => screen.queryByRole('region', { name: 'المشغل الصوتي' });
/** The player's own <audio> (not in the page): the last element play() was called on. */
const audioElement = () => playSpy.mock.contexts.filter((c) => c instanceof HTMLAudioElement).at(-1) as HTMLAudioElement;

describe('from a song\'s page', () => {
  it('"استماع" plays it in the bar and stays on the page; the artist on the second line', async () => {
    const router = open(`/title/${id(3)}`);
    fireEvent.click(await screen.findByRole('button', { name: 'استماع' }));
    await waitFor(() => expect(plays.map((p) => p.id)).toEqual([id(3)]));
    expect(plays[0]?.body.prefer).toBe('auto');
    expect(router.state.location.pathname).toBe(`/title/${id(3)}`);
    expect(within(bar() as HTMLElement).getByText('شيلة 3')).toBeTruthy();
    expect(within(bar() as HTMLElement).getByRole('status').textContent).toContain('فرقة الأنصار');
  });

  it('audio plays in the page even when the phone prefers VLC (FR-109)', async () => {
    localStorage.setItem('sa7.device', JSON.stringify({ v: 1, prefs: { player: 'vlc' } }));
    open(`/title/${id(3)}`);
    fireEvent.click(await screen.findByRole('button', { name: 'استماع' }));
    await waitFor(() => expect(plays[0]?.body.prefer).toBe('auto'));
  });

  it('coming from the section page, the playlist is the section in the order seen there, from this song', async () => {
    const router = open(`/section/${SEC}?sort=name`);
    fireEvent.click(await screen.findByRole('link', { name: /شيلة 4(?!\d)/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'استماع' }));
    await waitFor(() => expect(plays[0]?.id).toBe(id(4)));
    fireEvent.click(within(bar() as HTMLElement).getByRole('button', { name: 'قائمة التشغيل' }));
    const list = within(bar() as HTMLElement).getByRole('list', { name: 'قائمة التشغيل' });
    const rows = within(list).getAllByRole('button');
    expect(rows[0]?.textContent).toContain('شيلة 1');
    expect(rows.findIndex((r) => r.getAttribute('aria-current') === 'true')).toBe(3);
    expect(router.state.location.pathname).toBe(`/title/${id(4)}`);
  });

  it('from the section page too, the song started shows its page\'s details (the artist), not the list\'s', async () => {
    open(`/section/${SEC}`);
    fireEvent.click(await screen.findByRole('link', { name: /شيلة 3(?!\d)/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'استماع' }));
    await waitFor(() => expect(within(bar() as HTMLElement).getByRole('status').textContent).toContain('فرقة الأنصار'));
  });

  it('coming from elsewhere: this song, then the section from its start', async () => {
    open(`/title/${id(7)}`);
    fireEvent.click(await screen.findByRole('button', { name: 'استماع' }));
    fireEvent.click(await within(await waitFor(() => bar() as HTMLElement)).findByRole('button', { name: 'قائمة التشغيل' }));
    const list = await within(bar() as HTMLElement).findByRole('list', { name: 'قائمة التشغيل' });
    await waitFor(() => expect(within(list).getAllByRole('button').length).toBeGreaterThan(30));
    const names = within(list).getAllByRole('button').map((b) => b.textContent);
    expect(names[0]).toContain('شيلة 7');
    expect(names.filter((n) => n?.includes('شيلة 7 '))).toHaveLength(0);
    expect(names.filter((n) => /شيلة 7(?!\d)/.test(n ?? ''))).toHaveLength(1); // not twice
  });

  it('the song already playing: the button pauses it instead of starting again', async () => {
    open(`/title/${id(3)}`);
    fireEvent.click(await screen.findByRole('button', { name: 'استماع' }));
    await waitFor(() => expect(plays).toHaveLength(1));
    const el = audioElement();
    Object.defineProperty(el, 'paused', { configurable: true, get: () => false }); // jsdom's stubbed play() does not move it
    act(() => void el.dispatchEvent(new Event('playing')));
    const main = screen.getByRole('main');
    pauseSpy.mockClear();
    fireEvent.click(within(main).getByRole('button', { name: 'إيقاف مؤقت' }));
    expect(pauseSpy).toHaveBeenCalled();
    // not asked for again (the other request is the next song's, prepared while this one plays)
    expect(plays.filter((p) => p.id === id(3))).toHaveLength(1);
  });
});

describe('the section page', () => {
  it('an audio section has "تشغيل الكل": the list from the first song, in the order shown', async () => {
    open(`/section/${SEC}?sort=name`);
    fireEvent.click(await screen.findByRole('button', { name: /تشغيل الكل/ }));
    await waitFor(() => expect(plays[0]?.id).toBe(id(1)));
    expect(within(bar() as HTMLElement).getByText('شيلة 1')).toBeTruthy();
  });
});

describe('the bar', () => {
  it('next, previous, the list, and close', async () => {
    open(`/section/${SEC}`);
    fireEvent.click(await screen.findByRole('button', { name: /تشغيل الكل/ }));
    await waitFor(() => expect(plays).toHaveLength(1));
    const b = bar() as HTMLElement;
    fireEvent.click(within(b).getByRole('button', { name: 'التالي' }));
    await waitFor(() => expect(within(b).getByText('شيلة 2')).toBeTruthy());
    fireEvent.click(within(b).getByRole('button', { name: 'قائمة التشغيل' }));
    fireEvent.click(within(within(b).getByRole('list', { name: 'قائمة التشغيل' })).getAllByRole('button')[4] as HTMLElement);
    await waitFor(() => expect(within(b).getAllByText('شيلة 5').length).toBeGreaterThan(0));
    fireEvent.click(within(b).getByRole('button', { name: 'أغلق المشغل' }));
    expect(bar()).toBeNull();
  });

  it('goes on across pages (it lives in the frame, not in a page)', async () => {
    const router = open(`/section/${SEC}`);
    fireEvent.click(await screen.findByRole('button', { name: /تشغيل الكل/ }));
    await waitFor(() => expect(bar()).toBeTruthy());
    await act(() => router.navigate('/search'));
    expect(within(bar() as HTMLElement).getByText('شيلة 1')).toBeTruthy();
  });
});

describe('the way in through /watch, and videos', () => {
  it('/watch of a song (a shared link) hands it to the bar and shows its page', async () => {
    const router = open(`/watch/${id(9)}`);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/title/${id(9)}`));
    await waitFor(() => expect(within(bar() as HTMLElement).getByText('شيلة 9')).toBeTruthy());
  });

  it('a video that starts pauses the playlist', async () => {
    const router = open(`/section/${SEC}`);
    fireEvent.click(await screen.findByRole('button', { name: /تشغيل الكل/ }));
    await waitFor(() => expect(plays).toHaveLength(1));
    const el = audioElement();
    Object.defineProperty(el, 'paused', { configurable: true, get: () => false });
    act(() => void el.dispatchEvent(new Event('playing')));
    pauseSpy.mockClear();
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(playAnswer('a'.repeat(32), { stream: { type: 'file', url: '/s/V/v.mp4', mime: 'video/mp4' } })), { headers: { 'X-Sa7-Build': 'dev' } })));
    await act(() => router.navigate(`/watch/${'a'.repeat(32)}`));
    await waitFor(() => expect(document.querySelector('video')).toBeTruthy());
    expect(pauseSpy.mock.contexts).toContain(el);
  });
});
