// T139.2 — decision ق-15 (contract 3.4): a section browsed by its folders.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';
import type { FolderTile, SectionFolders, TitleCard } from '../src/lib/types';
import { choiceOf } from '../src/pages/Section';

const card = (n: number): TitleCard => ({
  id: n.toString(16).padStart(32, '0'), kind: 'movie', name: `فيلم ${n}`, year: 2000, latestYear: 2000, rating: null, sectionId: 3, posterTag: null,
  badges: { quality: null, lang: null, isNew: false, needsVlc: false }, seasonCount: null, episodeCount: null,
});
const tile = (id: number, name: string, count: number, year = false): FolderTile => ({ id, name, count, year, poster: { titleId: card(id).id, posterTag: `p${id}` } });
const json = (b: unknown) => new Response(JSON.stringify(b), { headers: { 'X-Sa7-Build': 'dev' } });
const TOP: SectionFolders = { browse: true, folder: null, crumbs: [], folders: [tile(10, '2024', 30, true), tile(11, 'أكشن', 120), tile(12, 'رعب', 14)] };
const ACTION: SectionFolders = { browse: true, folder: { id: 11, name: 'أكشن' }, crumbs: [], folders: [tile(20, 'مارفل', 24), tile(21, 'جيمس بوند', 25)] };
const MARVEL: SectionFolders = { browse: true, folder: { id: 20, name: 'مارفل' }, crumbs: [{ id: 11, name: 'أكشن' }], folders: [] };

let levels: Record<string, SectionFolders>;
let items: URLSearchParams[];
let filters: URLSearchParams[];
let total: (q: URLSearchParams) => number;
beforeEach(() => {
  levels = { '': TOP, '11': ACTION, '20': MARVEL };
  items = [];
  filters = [];
  total = (q) => (q.get('f') === '20' ? 24 : q.get('f') === '11' ? 120 : 500);
  vi.stubGlobal('IntersectionObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('matchMedia', undefined);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const u = new URL(url, 'http://x');
      if (u.pathname === '/api/sections/3/folders') return json(levels[u.searchParams.get('f') ?? ''] ?? { ...TOP });
      if (u.pathname === '/api/sections/3/filters') return (filters.push(u.searchParams), json({ genres: [{ id: 4, label: 'كوميدي', count: 3 }], years: [] }));
      items.push(u.searchParams);
      const n = u.searchParams.get('genre') && u.searchParams.get('f') ? 0 : Math.min(total(u.searchParams), 40);
      return json({ section: { id: 3, name: 'الأفلام الأجنبية', kind: 'movies', icon: null, tab: { id: 1, name: 'أفلام', sectionCount: 4 } }, folderId: Number(u.searchParams.get('f')) || null, items: Array.from({ length: n }, (_, i) => card(i + 1)), total: n ? total(u.searchParams) : 0, nextOffset: null });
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
const crumbs = () => within(screen.getByRole('navigation', { name: 'مكانك في الأقسام' })).getAllByRole('listitem').map((l) => l.textContent?.replace('‹', ''));
const last = (l: URLSearchParams[]) => Object.fromEntries((l.at(-1) ?? new URLSearchParams()).entries());

describe('a section browsed by folders', () => {
  it('the top: its folders above the works, each with its works; a phone: one row that scrolls', async () => {
    open('/section/3');
    const nav = await screen.findByRole('navigation', { name: 'المجلدات' });
    expect(within(nav).getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['202430 عملاً', '/section/3?f=10'], ['أكشن120 عملاً', '/section/3?f=11'], ['رعب14 عملاً', '/section/3?f=12'],
    ]);
    expect(nav.className).toContain('overflow-x-auto');
    expect(screen.queryByRole('button', { name: /عرض الكل/ })).toBeNull();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('الأفلام الأجنبية');
  });

  it('a folder: its works with the sort and the filters kept, its own folders, and the way back up', async () => {
    const router = open('/section/3?sort=name&genre=4');
    await screen.findByRole('navigation', { name: 'المجلدات' });
    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: /أكشن/ }));
    });
    await screen.findByRole('link', { name: /مارفل/ });
    expect(router.state.location.search).toBe('?sort=name&genre=4&f=11');
    await waitFor(() => expect(last(items)).toMatchObject({ sort: 'name', genre: '4', f: '11' }));
    expect(last(filters)).toMatchObject({ genre: '4', f: '11' });
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('أكشن');
    expect(crumbs()).toEqual(['الأقسام', 'أفلام', 'الأفلام الأجنبية', 'أكشن']);
    // one more down: the folders above it are steps back up, each with the sort and the filters
    await act(async () => {
      fireEvent.click(screen.getByRole('link', { name: /مارفل/ }));
    });
    await waitFor(() => expect(crumbs()).toEqual(['الأقسام', 'أفلام', 'الأفلام الأجنبية', 'أكشن', 'مارفل']));
    const nav = screen.getByRole('navigation', { name: 'مكانك في الأقسام' });
    expect(within(nav).getByRole('link', { name: 'أكشن' }).getAttribute('href')).toBe('/section/3?sort=name&genre=4&f=11');
    expect(within(nav).getByRole('link', { name: 'الأفلام الأجنبية' }).getAttribute('href')).toBe('/section/3?sort=name&genre=4');
    expect(screen.queryByRole('navigation', { name: 'المجلدات' })).toBeNull();
  });

  it('the owner\'s note: nothing in a folder with a filter says so, and «مسح الفلاتر» keeps the folder and the sort', async () => {
    const router = open('/section/3?f=20&sort=year&genre=4&decade=2010');
    expect(await screen.findByText('لا أعمال في هذا المجلد بهذا الاختيار')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'مسح الفلاتر' }));
    await waitFor(() => expect(router.state.location.search).toBe('?f=20&sort=year'));
    await screen.findAllByText('فيلم 1');
  });

  it('a folder no longer there goes to the top; the address names the folder really open', async () => {
    const router = open('/section/3?f=999&sort=name');
    await waitFor(() => expect(router.state.location.search).toBe('?sort=name'));
    levels['55'] = { ...ACTION, folder: { id: 11, name: 'أكشن' } };
    const r2 = open('/section/3?f=55');
    await waitFor(() => expect(r2.state.location.search).toBe('?f=11'));
  });

  it('a section not browsed by folders: no folders, and ?f= leaves the address', async () => {
    levels = { '': { browse: false, folder: null, crumbs: [], folders: [] }, '11': { browse: false, folder: null, crumbs: [], folders: [] } };
    const router = open('/section/3?f=11');
    await waitFor(() => expect(router.state.location.search).toBe(''));
    await screen.findAllByText('فيلم 1');
    expect(screen.queryByRole('navigation', { name: 'المجلدات' })).toBeNull();
  });

  it('a wide screen: two rows at most, then «عرض الكل (العدد)»', async () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(min-width: 768px)', addEventListener() {}, removeEventListener() {} }));
    levels[''] = { ...TOP, folders: Array.from({ length: 11 }, (_, i) => tile(100 + i, `مجلد ${i + 1}`, 3)) };
    open('/section/3');
    const nav = await screen.findByRole('navigation', { name: 'المجلدات' });
    expect(within(nav).getAllByRole('link')).toHaveLength(8);
    fireEvent.click(within(nav).getByRole('button', { name: 'عرض الكل (11)' }));
    expect(within(nav).getAllByRole('link')).toHaveLength(11);
    fireEvent.click(within(nav).getByRole('button', { name: 'عرض أقل' }));
    expect(within(nav).getAllByRole('link')).toHaveLength(8);
  });

  it('?f= in the address is part of the choice; anything odd is left out', () => {
    expect(choiceOf(new URLSearchParams('f=12&genre=4'))).toEqual({ f: 12, genre: 4 });
    expect(choiceOf(new URLSearchParams('f=0'))).toEqual({});
    expect(choiceOf(new URLSearchParams('f=x'))).toEqual({});
  });
});
