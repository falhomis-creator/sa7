// T049 — Section page (contract 3.4, FR-004): pages of 40 while scrolling, sort in the address.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { counted, SEASONS, TITLES } from '../src/lib/format';
import { makeQueryClient } from '../src/lib/queryClient';
import type { SectionPage, TitleCard } from '../src/lib/types';

const card = (n: number): TitleCard => ({
  id: n.toString(16).padStart(32, '0'), kind: 'movie', name: `فيلم ${n}`, year: 2000, rating: null, sectionId: 3, posterTag: null,
  badges: { quality: null, lang: null, isNew: false, needsVlc: false }, seasonCount: null, episodeCount: null,
});

/** A section of `total` titles served like the backend: offset, limit, nextOffset. */
function serve(total: number, o: { failAt?: number; status?: number } = {}) {
  const calls: URLSearchParams[] = [];
  const f = vi.fn(async (url: string) => {
    const u = new URL(url, 'http://x');
    // T119: the genres and years of the section (none here: tests/section-filters.test.tsx has them)
    if (u.pathname.endsWith('/filters')) return new Response(JSON.stringify({ genres: [], years: [] }), { headers: { 'X-Sa7-Build': 'dev' } });
    // T139: a section not browsed by folders (tests/section-folders.test.tsx has one that is)
    if (u.pathname.endsWith('/folders')) return new Response(JSON.stringify({ browse: false, folder: null, crumbs: [], folders: [] }), { headers: { 'X-Sa7-Build': 'dev' } });
    calls.push(u.searchParams);
    if (o.status) return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'لم نجد هذا العمل.', details: null } }), { status: o.status });
    const offset = Number(u.searchParams.get('offset') ?? 0);
    const limit = Number(u.searchParams.get('limit') ?? 40);
    if (o.failAt !== undefined && offset === o.failAt) return new Response(JSON.stringify({ error: { code: 'BAD_REQUEST', message: 'طلب غير صالح.', details: null } }), { status: 400 });
    const items = Array.from({ length: Math.max(0, Math.min(limit, total - offset)) }, (_, i) => card(offset + i + 1));
    const body: SectionPage = {
      section: { id: 3, name: 'الأفلام العربية', kind: 'movies', icon: null },
      items, total, nextOffset: offset + items.length < total ? offset + items.length : null,
    };
    return new Response(JSON.stringify(body), { headers: { 'X-Sa7-Build': 'dev' } });
  });
  vi.stubGlobal('fetch', f);
  return calls;
}

let observers: { cb: IntersectionObserverCallback; el: Element | null }[] = [];
beforeEach(() => {
  observers = [];
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private readonly o: { cb: IntersectionObserverCallback; el: Element | null };
      constructor(cb: IntersectionObserverCallback) {
        this.o = { cb, el: null };
        observers.push(this.o);
      }
      observe(el: Element) {
        this.o.el = el;
      }
      disconnect() {
        observers = observers.filter((x) => x !== this.o);
      }
    },
  );
});
afterEach(() => vi.unstubAllGlobals());

/** The sentinel near the bottom comes into view. */
const scrollToEnd = () =>
  act(() => {
    for (const o of observers) o.cb([{ isIntersecting: true, target: o.el } as IntersectionObserverEntry], {} as IntersectionObserver);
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
const cards = () => screen.queryAllByRole('link', { name: /^فيلم/ });

describe('section page', () => {
  it('the section name, how many titles, and the first 40', async () => {
    const calls = serve(95);
    open('/section/3');
    expect(await screen.findByRole('heading', { level: 1, name: 'الأفلام العربية' })).toBeTruthy();
    expect(screen.getByText('95 عملاً')).toBeTruthy();
    expect(cards()).toHaveLength(40);
    expect([...(calls[0] as URLSearchParams)]).toEqual([['sort', 'added'], ['offset', '0'], ['limit', '40']]);
  });

  it('loads the next 40 as the end comes near, and stops at the last', async () => {
    const calls = serve(95);
    open('/section/3');
    await screen.findByText('95 عملاً');
    scrollToEnd();
    await waitFor(() => expect(cards()).toHaveLength(80));
    expect(calls[1]?.get('offset')).toBe('40');
    scrollToEnd();
    await waitFor(() => expect(cards()).toHaveLength(95));
    expect(screen.queryByRole('button', { name: 'عرض المزيد' })).toBeNull();
    scrollToEnd();
    expect(calls).toHaveLength(3);
  });

  it('"عرض المزيد" does the same for those without automatic loading', async () => {
    serve(50);
    open('/section/3');
    await screen.findByText('50 عملاً');
    fireEvent.click(screen.getByRole('button', { name: 'عرض المزيد' }));
    await waitFor(() => expect(cards()).toHaveLength(50));
  });

  it('the sort is in the address, starts again from the first page, and "الأحدث" is the default', async () => {
    const calls = serve(95);
    const router = open('/section/3');
    await screen.findByText('95 عملاً');
    expect(screen.getByRole('button', { name: 'الأحدث' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'الاسم' }));
    await waitFor(() => expect(calls.at(-1)?.get('sort')).toBe('name'));
    expect(calls.at(-1)?.get('offset')).toBe('0');
    expect(router.state.location.search).toBe('?sort=name');
    expect(screen.getByRole('button', { name: 'الاسم' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'الأحدث' }));
    await waitFor(() => expect(router.state.location.search).toBe(''));
  });

  it('an unknown sort in the address falls back to the newest', async () => {
    const calls = serve(3);
    open('/section/3?sort=views');
    await screen.findByText('3 أعمال');
    expect(calls[0]?.get('sort')).toBe('added');
  });

  it('a section that does not exist, or a number that is not one', async () => {
    serve(0, { status: 404 });
    open('/section/3');
    expect(await screen.findByText('القسم غير موجود')).toBeTruthy();
    const calls = serve(5);
    open('/section/abc');
    expect(screen.getAllByText('القسم غير موجود').length).toBeGreaterThan(0);
    expect(calls).toHaveLength(0);
  });

  it('an empty section says so', async () => {
    serve(0);
    open('/section/3');
    expect(await screen.findByText('لا توجد أعمال في هذا القسم بعد')).toBeTruthy();
  });

  it('a failed next page keeps what is shown and offers to try again', async () => {
    serve(95, { failAt: 40 });
    open('/section/3');
    await screen.findByText('95 عملاً');
    scrollToEnd();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(cards()).toHaveLength(40);
  });
});

describe('counted (Arabic number agreement)', () => {
  it.each([
    [0, 'لا أعمال'], [1, 'عمل واحد'], [2, 'عملان'], [3, '3 أعمال'], [10, '10 أعمال'], [11, '11 عملاً'], [99, '99 عملاً'],
    [100, '100 عمل'], [101, '101 عمل'], [102, '102 عمل'], [103, '103 أعمال'], [111, '111 عملاً'], [1000, '1,000 عمل'], [1244, '1,244 عملاً'],
  ])('%d -> %s', (n, text) => {
    expect(counted(n, TITLES)).toBe(text);
  });
  it('seasons', () => {
    expect([1, 2, 4, 12].map((n) => counted(n, SEASONS))).toEqual(['موسم واحد', 'موسمان', '4 مواسم', '12 موسماً']);
  });
});
