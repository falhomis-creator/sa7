// T086 — The heart and the page "مفضلتي" (FR-502; contract 3.6).
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { clearDevice, DEVICE_KEY, favorites, isFavorite, removeFavorite, toggleFavorite } from '../src/device/store';
import { makeQueryClient } from '../src/lib/queryClient';
import type { TitleCard, TitleDetail } from '../src/lib/types';
import { FAVORITES_PAGE } from '../src/pages/Favorites';

const id = (n: number) => n.toString(16).padStart(32, '0');
const card = (n: number, more: Partial<TitleCard> = {}): TitleCard => ({
  id: id(n), kind: 'movie', name: `عمل ${n}`, year: 2020, rating: null, sectionId: 1, posterTag: null,
  badges: { quality: null, lang: null, isNew: false, needsVlc: false }, seasonCount: null, episodeCount: null, ...more,
});
const detail = (n: number): TitleDetail => ({
  ...card(n), originalTitle: null, overview: null, genres: [], runtimeS: 6000, officialRating: null, premiereDate: null, backdropTag: null,
  section: { id: 1, name: 'الأفلام' }, files: [], seasons: [], album: null, artist: null, download: false,
});

let gone: Set<string>;
let asked: string[];
let failing: boolean;
beforeEach(() => {
  clearDevice();
  localStorage.clear();
  gone = new Set();
  asked = [];
  failing = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (!url.startsWith('/api/titles')) return new Response(JSON.stringify({ rows: [], groups: [], channels: [] }), { headers: { 'X-Sa7-Build': 'dev' } });
      asked.push(url);
      if (failing) return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'تعذّر التحميل.', details: null } }), { status: 500 });
      const one = /^\/api\/titles\/([0-9a-f]{32})$/.exec(url)?.[1];
      if (one) return new Response(JSON.stringify(detail(Number.parseInt(one, 16))), { headers: { 'X-Sa7-Build': 'dev' } });
      const ids = (/[?&]ids=([^&]*)/.exec(url)?.[1] ?? '').split(',').filter(Boolean);
      const items = ids.filter((i) => !gone.has(i)).map((i) => card(Number.parseInt(i, 16)));
      return new Response(JSON.stringify({ items, missing: ids.filter((i) => gone.has(i)) }), { headers: { 'X-Sa7-Build': 'dev' } });
    }),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const names = () => within(screen.getByRole('list', { name: 'مفضلتي' })).getAllByRole('link').map((a) => a.getAttribute('aria-label')?.split('،')[0]);

describe('the heart on a work\'s page', () => {
  it('adds the work to this phone\'s favourites and takes it out, and says which it is', async () => {
    open(`/title/${id(5)}`);
    const heart = await screen.findByRole('button', { name: 'أضف إلى المفضلة' });
    expect(heart.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(heart);
    expect(isFavorite(id(5))).toBe(true);
    // beside the visits the portal counts on this phone (T092)
    expect(JSON.parse(localStorage.getItem(DEVICE_KEY) as string)).toMatchObject({ v: 1, favorites: [id(5)] });
    const on = screen.getByRole('button', { name: 'في مفضلتي' });
    expect(on.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(on);
    expect(isFavorite(id(5))).toBe(false);
    expect(screen.getByRole('button', { name: 'أضف إلى المفضلة' })).toBeTruthy();
  });

  it('a work already in the favourites opens with its heart on', async () => {
    toggleFavorite(id(5));
    open(`/title/${id(5)}`);
    expect((await screen.findByRole('button', { name: 'في مفضلتي' })).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('the page "مفضلتي"', () => {
  it('nothing yet: says how to add, and asks the portal for nothing', async () => {
    open('/favorites');
    expect(await screen.findByText('لا شيء في مفضلتك بعد')).toBeTruthy();
    expect(asked).toEqual([]);
  });

  it('the cards of this phone\'s favourites in one request, the one added last first, each leading to its page', async () => {
    for (const n of [1, 2, 3]) toggleFavorite(id(n));
    open('/favorites');
    await screen.findByRole('list', { name: 'مفضلتي' });
    expect(asked).toEqual([`/api/titles?ids=${id(3)},${id(2)},${id(1)}`]);
    expect(names()).toEqual(['عمل 3', 'عمل 2', 'عمل 1']);
    expect(screen.getByText('3 أعمال')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /عمل 3/ })[0]?.getAttribute('href')).toBe(`/title/${id(3)}`);
  });

  it('a work that is no longer in the catalogue leaves the phone quietly', async () => {
    for (const n of [1, 2, 3]) toggleFavorite(id(n));
    gone.add(id(2));
    open('/favorites');
    await screen.findByRole('list', { name: 'مفضلتي' });
    await waitFor(() => expect(favorites()).toEqual([id(3), id(1)]));
    await waitFor(() => expect(names()).toEqual(['عمل 3', 'عمل 1']));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a heart taken off (on another page, in another tab) leaves the list at once', async () => {
    for (const n of [1, 2, 3]) toggleFavorite(id(n));
    open('/favorites');
    await screen.findByRole('list', { name: 'مفضلتي' });
    act(() => void toggleFavorite(id(3)));
    expect(names()).toEqual(['عمل 2', 'عمل 1']); // before any new answer from the portal
    act(() => {
      toggleFavorite(id(2));
      toggleFavorite(id(1));
    });
    expect(await screen.findByText('لا شيء في مفضلتك بعد')).toBeTruthy();
  });

  it('taking a heart off asks the portal for nothing; a work added meanwhile (another tab) appears', async () => {
    for (const n of [1, 2]) toggleFavorite(id(n));
    open('/favorites');
    await screen.findByRole('list', { name: 'مفضلتي' });
    act(() => void toggleFavorite(id(1)));
    expect(asked).toHaveLength(1);
    act(() => void toggleFavorite(id(9)));
    await waitFor(() => expect(names()).toEqual(['عمل 9', 'عمل 2']));
    expect(asked[1]).toBe(`/api/titles?ids=${id(9)},${id(2)}`);
  });

  it(`more than ${FAVORITES_PAGE}: the first ${FAVORITES_PAGE} are asked, "عرض المزيد" asks the rest`, async () => {
    for (let n = 1; n <= FAVORITES_PAGE + 7; n++) toggleFavorite(id(n));
    open('/favorites');
    const more = await screen.findByRole('button', { name: 'عرض المزيد' });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.split(',')).toHaveLength(FAVORITES_PAGE);
    expect(names()).toHaveLength(FAVORITES_PAGE);
    expect(names()[0]).toBe(`عمل ${FAVORITES_PAGE + 7}`);
    fireEvent.click(more);
    await waitFor(() => expect(names()).toHaveLength(FAVORITES_PAGE + 7));
    expect(asked[1]?.split(',')).toHaveLength(7);
    expect(screen.queryByRole('button', { name: 'عرض المزيد' })).toBeNull();
    expect(names()[FAVORITES_PAGE + 6]).toBe('عمل 1');
  });

  it('the portal does not answer: said, and trying again works', async () => {
    toggleFavorite(id(1));
    failing = true;
    open('/favorites');
    const retry = await screen.findByRole('button', { name: /حاول|أعد/ }, { timeout: 8000 });
    failing = false;
    fireEvent.click(retry);
    await waitFor(() => expect(names()).toEqual(['عمل 1']));
  }, 12_000);

  it('"مفضلتي" in the navigation leads to the page', async () => {
    const router = open('/');
    fireEvent.click((await screen.findAllByRole('link', { name: 'مفضلتي' }))[0] as HTMLElement);
    expect(router.state.location.pathname).toBe('/favorites');
    expect(await screen.findByRole('heading', { name: 'مفضلتي' })).toBeTruthy();
  });
});

describe('removeFavorite', () => {
  it('takes one out and leaves the rest; a work that is not there changes nothing', () => {
    for (const n of [1, 2, 3]) toggleFavorite(id(n));
    removeFavorite(id(2));
    expect(favorites()).toEqual([id(3), id(1)]);
    const write = vi.spyOn(Storage.prototype, 'setItem');
    removeFavorite(id(2));
    removeFavorite('nothing');
    expect(write).not.toHaveBeenCalled();
  });
});
