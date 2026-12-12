// T119 — Genres and years on a section page (owner's decision 2026-12-03): the third level of browsing.
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';
import type { SectionFilters, TitleCard } from '../src/lib/types';
import { choiceOf, decades } from '../src/pages/Section';

const card = (n: number): TitleCard => ({
  id: n.toString(16).padStart(32, '0'), kind: 'movie', name: `فيلم ${n}`, year: 2000, rating: null, sectionId: 3, posterTag: null,
  badges: { quality: null, lang: null, isNew: false, needsVlc: false }, seasonCount: null, episodeCount: null,
});
const FILTERS: SectionFilters = {
  genres: [{ id: 4, label: 'أكشن', count: 120 }, { id: 9, label: 'رومانسي', count: 30 }],
  years: [{ year: 2023, count: 5 }, { year: 2021, count: 2 }, { year: 2019, count: 7 }, { year: 1998, count: 1 }],
};
const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'X-Sa7-Build': 'dev' } });
let items: URLSearchParams[];
let filters: URLSearchParams[];
let total: number;
let filtersAnswer: () => Response;

beforeEach(() => {
  items = [];
  filters = [];
  total = 3;
  filtersAnswer = () => json(FILTERS);
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const u = new URL(url, 'http://x');
      if (u.pathname === '/api/sections/3/filters') return (filters.push(u.searchParams), filtersAnswer());
      if (u.pathname === '/api/sections/3/folders') return json({ browse: false, folder: null, crumbs: [], folders: [] });
      items.push(u.searchParams);
      return json({ section: { id: 3, name: 'أفلام عربية', kind: 'movies', icon: null, tab: null }, items: Array.from({ length: total }, (_, i) => card(i + 1)), total, nextOffset: null });
    }),
  );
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
const genres = () => screen.getByRole('group', { name: 'التصنيف' });
const last = (l: URLSearchParams[]) => Object.fromEntries((l.at(-1) ?? new URLSearchParams()).entries());

describe('the genres', () => {
  it('a row of chips with their counts, "كل التصنيفات" first; a chip narrows the titles and is kept in the address', async () => {
    const router = open('/section/3?sort=name');
    await screen.findByRole('group', { name: 'التصنيف' });
    expect(within(genres()).getAllByRole('button').map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
      ['كل التصنيفات', 'true'], ['أكشن 120', 'false'], ['رومانسي 30', 'false'],
    ]);
    fireEvent.click(within(genres()).getByRole('button', { name: /أكشن/ }));
    await waitFor(() => expect(last(items)).toMatchObject({ sort: 'name', genre: '4', offset: '0' }));
    expect(router.state.location.search).toBe('?sort=name&genre=4');
    expect(last(filters)).toEqual({ genre: '4' });
    expect(within(genres()).getByRole('button', { name: /أكشن/ }).getAttribute('aria-pressed')).toBe('true');
    // again: off
    fireEvent.click(within(genres()).getByRole('button', { name: /أكشن/ }));
    await waitFor(() => expect(router.state.location.search).toBe('?sort=name'));
  });
});

describe('the years', () => {
  it('a list by decade, the newest first, a whole decade or one year; with a genre too', async () => {
    const router = open('/section/3?genre=9');
    const select = (await screen.findByRole('combobox', { name: 'السنة' })) as HTMLSelectElement;
    expect([...select.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['2020–2029', '2010–2019', '1990–1999']);
    expect([...select.options].map((o) => o.textContent)).toEqual(['كل السنوات', 'كل 2020–2029 (7)', '2023 (5)', '2021 (2)', 'كل 2010–2019 (7)', '2019 (7)', 'كل 1990–1999 (1)', '1998 (1)']);
    fireEvent.change(select, { target: { value: 'd2020' } });
    await waitFor(() => expect(last(items)).toMatchObject({ genre: '9', yearFrom: '2020', yearTo: '2029' }));
    expect(router.state.location.search).toBe('?genre=9&decade=2020');
    fireEvent.change(screen.getByRole('combobox', { name: 'السنة' }), { target: { value: '2019' } });
    await waitFor(() => expect(last(items)).toMatchObject({ yearFrom: '2019', yearTo: '2019' }));
    expect(router.state.location.search).toBe('?genre=9&year=2019');
    expect((screen.getByRole('combobox', { name: 'السنة' }) as HTMLSelectElement).value).toBe('2019');
  });

  it('"أزل التصنيف والسنة" clears both, keeps the sort', async () => {
    const router = open('/section/3?sort=year&genre=4&year=2023');
    fireEvent.click(await screen.findByRole('button', { name: 'أزل التصنيف والسنة' }));
    await waitFor(() => expect(router.state.location.search).toBe('?sort=year'));
  });
});

describe('what is left', () => {
  it('nothing for the choice: said so, with the way out', async () => {
    total = 0;
    open('/section/3?genre=4&decade=1990');
    expect(await screen.findByText('لا أعمال بهذا الاختيار')).toBeTruthy();
  });

  it('a section without genres or years (songs), or a backend older than T119: no row, the titles as before', async () => {
    filtersAnswer = () => json({ genres: [], years: [] });
    open('/section/3');
    await screen.findAllByText('فيلم 1');
    expect(screen.queryByRole('group', { name: 'التصنيف' })).toBeNull();
    expect(screen.queryByRole('combobox', { name: 'السنة' })).toBeNull();
    document.body.innerHTML = '';
    filtersAnswer = () => new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'x', details: null } }), { status: 404 });
    open('/section/3');
    await screen.findAllByText('فيلم 1');
    expect(screen.queryByRole('group', { name: 'التصنيف' })).toBeNull();
  });

  it('odd values in the address are left out', () => {
    const c = (q: string) => choiceOf(new URLSearchParams(q));
    expect(c('genre=x&year=99999')).toEqual({});
    expect(c('decade=2015')).toEqual({});
    expect(c('decade=2010')).toEqual({ yearFrom: 2010, yearTo: 2019 });
    expect(c('year=2015&decade=2010&genre=7')).toEqual({ genre: 7, yearFrom: 2015, yearTo: 2015 });
    expect(decades([{ year: 2001, count: 1 }, { year: 2009, count: 2 }]).map((d) => [d.from, d.count, d.years.map((y) => y.year)])).toEqual([[2000, 3, [2009, 2001]]]);
  });

  it('ق-08: a decade shows the count the server made (a series of 2024 and 2026 is one work of the twenties), and the sum of its years when it made none', async () => {
    const years = [{ year: 2026, count: 3 }, { year: 2024, count: 1 }, { year: 2019, count: 2 }];
    expect(decades(years, [{ from: 2020, count: 3 }, { from: 2010, count: 2 }]).map((d) => [d.from, d.count])).toEqual([[2020, 3], [2010, 2]]);
    expect(decades(years, [{ from: 2020, count: 3 }]).map((d) => [d.from, d.count])).toEqual([[2020, 3], [2010, 2]]);
    expect(decades(years).map((d) => [d.from, d.count])).toEqual([[2020, 4], [2010, 2]]);

    filtersAnswer = () => json({ genres: [], years, decades: [{ from: 2020, count: 3 }, { from: 2010, count: 2 }] });
    open('/section/3');
    const select = (await screen.findByRole('combobox', { name: 'السنة' })) as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toEqual(['كل السنوات', 'كل 2020–2029 (3)', '2026 (3)', '2024 (1)', 'كل 2010–2019 (2)', '2019 (2)']);
  });

  it('ق-08: the order by year is named "السنة": it goes by the newest year of a work', async () => {
    open('/section/3');
    await screen.findAllByText('فيلم 1');
    const order = screen.getByRole('group', { name: 'ترتيب الأعمال' });
    expect(within(order).getAllByRole('button').map((x) => x.textContent)).toEqual(['الأحدث', 'الاسم', 'السنة', 'التقييم']);
    fireEvent.click(within(order).getByRole('button', { name: 'السنة' }));
    await waitFor(() => expect(last(items).sort).toBe('year'));
  });
});

it('the songs of a narrowed section play on with the same narrowing (the audio bar asks for the next pages with it)', async () => {
  const { sectionLoader } = await import('../src/player/AudioPlayer');
  const more = sectionLoader(3, 'name', 40, { genre: 4, yearFrom: 2010, yearTo: 2019 });
  await more?.();
  expect(last(items)).toEqual({ sort: 'name', genre: '4', yearFrom: '2010', yearTo: '2019', offset: '40', limit: '40' });
});
