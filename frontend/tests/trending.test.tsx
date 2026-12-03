// T105 — "الأكثر مشاهدة في الشبكة اليوم" on the home page (FR-801, FR-802; contract 3.12): its own
// request, the order and the places, no row under the minimum, and silence when it fails.
import { focusManager, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { PosterRow } from '../src/components/PosterRow';
import { TRENDING_TITLE } from '../src/components/TrendingRow';
import { makeQueryClient } from '../src/lib/queryClient';
import type { HomeResponse, TitleCard, TrendingResponse } from '../src/lib/types';

vi.unmock('../src/components/TrendingRow');

const id = (n: number) => n.toString(16).padStart(32, '0');
const card = (n: number, name: string, more: Partial<TitleCard> = {}): TitleCard => ({
  id: id(n), kind: 'movie', name, year: 2020, rating: 7.5, sectionId: 3, posterTag: null,
  badges: { quality: null, lang: null, isNew: false, needsVlc: false }, seasonCount: null, episodeCount: null, ...more,
});
const HOME = {
  announcements: [], matches: null, trending: null, suggestEnabled: false, tabs: [],
  rows: [{ section: { id: 3, name: 'الأفلام العربية', kind: 'movies' }, items: [card(50, 'من القسم')] }],
} as unknown as HomeResponse;
const ROW: TrendingResponse = { items: [{ ...card(2, 'الأول'), devices: 12 }, { ...card(1, 'الثاني'), devices: 5 }, { ...card(20, 'مسلسل', { kind: 'series', seasonCount: 2 }), devices: 3 }] };

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
let answer: () => Response | Promise<Response>;
let asked: string[];
beforeEach(() => {
  localStorage.clear();
  asked = [];
  answer = () => json(ROW);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const u = new URL(url, 'http://x');
      asked.push(u.pathname);
      if (u.pathname === '/api/home') return json(HOME);
      if (u.pathname === '/api/trending') return answer();
      return json({});
    }),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function open() {
  const client = makeQueryClient();
  const router = createMemoryRouter(routes, { initialEntries: ['/'] });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router };
}
const trendingRow = () => screen.queryByRole('region', { name: TRENDING_TITLE });

describe('the row on the home page', () => {
  it('asks /api/trending by itself, once, and shows the works in the order given, each with its place', async () => {
    open();
    const row = await screen.findByRole('region', { name: 'الأكثر مشاهدة في الشبكة اليوم' });
    const links = within(row).getAllByRole('link');
    expect(links.map((l) => l.getAttribute('href'))).toEqual([`/title/${id(2)}`, `/title/${id(1)}`, `/title/${id(20)}`]);
    expect(links.map((l) => l.getAttribute('aria-label'))).toEqual(['رقم 1، الأول، 2020 · ★ 7.5', 'رقم 2، الثاني، 2020 · ★ 7.5', 'رقم 3، مسلسل، 2020 · موسمان']);
    expect(links.map((l) => l.querySelector('p')?.textContent)).toEqual(['1الأول', '2الثاني', '3مسلسل']);
    // no way to "all" (the row is the whole list), and how many watched is not said
    expect(within(row).queryByRole('link', { name: 'عرض الكل' })).toBeNull();
    expect(row.textContent).not.toMatch(/12|جهاز/);
    expect(asked.filter((p) => p === '/api/trending')).toHaveLength(1);
    expect(asked.filter((p) => p === '/api/home')).toHaveLength(1);
  });

  it('sits above the sections\' rows', async () => {
    open();
    await screen.findByRole('region', { name: TRENDING_TITLE });
    const headings = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent);
    expect(headings.indexOf(TRENDING_TITLE)).toBeGreaterThan(-1);
    expect(headings.indexOf(TRENDING_TITLE)).toBeLessThan(headings.indexOf('الأفلام العربية'));
  });

  it('under the minimum (an empty list): no row, and the page is as it was', async () => {
    answer = () => json({ items: [] });
    open();
    await screen.findByRole('region', { name: 'الأفلام العربية' });
    await waitFor(() => expect(asked).toContain('/api/trending'));
    expect(trendingRow()).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('maintenance, an error or no answer: no row and no message; the sections stay', async () => {
    for (const bad of [
      () => json({ error: { code: 'MAINTENANCE', message: 'صيانة', details: null } }, 503),
      () => json({ error: { code: 'RATE_LIMITED', message: 'x', details: null } }, 429),
      () => Promise.reject(new TypeError('network')),
    ]) {
      answer = bad;
      asked = [];
      open();
      await screen.findByRole('region', { name: 'الأفلام العربية' });
      await waitFor(() => expect(asked).toContain('/api/trending'));
      await new Promise((r) => setTimeout(r, 50)); // the answer has been read by now
      expect(trendingRow()).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText('صيانة')).toBeNull();
      document.body.innerHTML = '';
    }
  });

  it('within a minute it does not ask again (the page opened again, the tab coming back); after a minute, coming back asks', async () => {
    const { router } = open();
    await screen.findByRole('region', { name: TRENDING_TITLE });
    const times = () => asked.filter((p) => p === '/api/trending').length;
    // a request that was going to leave has left by then
    const settle = () => new Promise((r) => setTimeout(r, 30));
    const comeBack = async () => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await settle();
    };
    await router.navigate('/more');
    await waitFor(() => expect(trendingRow()).toBeNull());
    await router.navigate('/');
    await screen.findByRole('region', { name: TRENDING_TITLE });
    await comeBack();
    expect(times()).toBe(1);
    const real = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(real + 59_000);
    await comeBack();
    expect(times()).toBe(1);
    vi.spyOn(Date, 'now').mockReturnValue(real + 61_000);
    await comeBack();
    expect(times()).toBe(2);
    focusManager.setFocused(undefined);
  });
});

describe('a ranked row', () => {
  it('PosterRow shows places only when asked to', () => {
    const items = [card(1, 'أ'), card(2, 'ب')];
    const router = (ranked: boolean) =>
      render(<RouterProvider router={createMemoryRouter([{ path: '/', element: <PosterRow title="صف" items={items} moreTo={null} ranked={ranked} /> }])} />);
    const plain = router(false);
    expect(within(plain.container).getAllByRole('link').map((l) => l.getAttribute('aria-label'))).toEqual(['أ، 2020 · ★ 7.5', 'ب، 2020 · ★ 7.5']);
    plain.unmount();
    const ranked = router(true);
    expect(within(ranked.container).getAllByRole('link').map((l) => l.getAttribute('aria-label'))).toEqual(['رقم 1، أ، 2020 · ★ 7.5', 'رقم 2، ب، 2020 · ★ 7.5']);
  });
});
