// T051 — Search page (contract 3.8, FR-003, SC-010): results follow typing.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { SEARCH_DELAY_MS } from '../src/app/SearchBox';
import { counted, RESULTS } from '../src/lib/format';
import { makeQueryClient } from '../src/lib/queryClient';
import type { SearchResponse, TitleCard } from '../src/lib/types';
import { RESULT_LIMIT, searchKey } from '../src/pages/Search';

const card = (n: number, name = `فيلم ${n}`): TitleCard => ({
  id: n.toString(16).padStart(32, '0'), kind: 'movie', name, year: 2000, rating: null, sectionId: 3, posterTag: null,
  badges: { quality: null, lang: null, isNew: false, needsVlc: false }, seasonCount: null, episodeCount: null,
});

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'X-Sa7-Build': 'dev' } });
const answer = (q: string, items: TitleCard[], total = items.length): SearchResponse => ({ q, items, total, tookMs: 3 });

/** The backend: `results(q)` gives the titles for each search; every request is recorded. */
function serve(results: (q: string) => TitleCard[] | 'error', o: { total?: number } = {}) {
  const calls: URLSearchParams[] = [];
  const f = vi.fn(async (url: string) => {
    const u = new URL(url, 'http://x');
    if (u.pathname !== '/api/search') return json({ error: { code: 'NOT_FOUND', message: 'لم نجد هذا العمل.', details: null } }, 404);
    calls.push(u.searchParams);
    const q = u.searchParams.get('q') ?? '';
    const r = results(q);
    if (r === 'error') return json({ error: { code: 'BAD_REQUEST', message: 'طلب غير صالح.', details: null } }, 400);
    return json(answer(q, r, o.total ?? r.length));
  });
  vi.stubGlobal('fetch', f);
  return calls;
}

function open(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const box = () => screen.getByRole('searchbox', { name: 'ابحث عن فيلم أو مسلسل' });
const cards = () => screen.queryAllByRole('link', { name: /^فيلم/ });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('search page', () => {
  it('with nothing typed: a hint, the box focused, no request', () => {
    const calls = serve(() => []);
    open('/search');
    expect(screen.getByText('ابحث في الاستراحة')).toBeTruthy();
    expect(document.activeElement).toBe(box());
    expect(calls).toHaveLength(0);
  });

  it('spaces alone count as nothing typed', () => {
    const calls = serve(() => []);
    open('/search?q=%20%20');
    expect(screen.getByText('ابحث في الاستراحة')).toBeTruthy();
    expect(calls).toHaveLength(0);
  });

  it('asks the backend for what is in the address and shows the results with their count', async () => {
    const calls = serve(() => [card(1), card(2), card(3)]);
    open('/search?q=%20%D9%83%D9%88%D9%85%D9%8A%D8%AF%D9%8A%D8%A7%20');
    await waitFor(() => expect(cards()).toHaveLength(3));
    expect([...(calls[0] as URLSearchParams)]).toEqual([['q', 'كوميديا'], ['limit', String(RESULT_LIMIT)]]);
    expect(screen.getByRole('status').textContent).toBe('3 نتائج');
    expect(cards()[0]?.getAttribute('href')).toBe(`/title/${card(1).id}`);
  });

  it('a page opened with results does not take the focus (the keyboard would cover them)', async () => {
    serve(() => [card(1)]);
    open('/search?q=abc');
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(document.activeElement).not.toBe(box());
  });

  it('when there are more than it shows, says so and asks for another word', async () => {
    serve(() => Array.from({ length: RESULT_LIMIT }, (_, i) => card(i + 1)), { total: 130 });
    open('/search?q=a');
    await waitFor(() => expect(cards()).toHaveLength(RESULT_LIMIT));
    expect(screen.getByRole('status').textContent).toBe('130 نتيجة');
    expect(screen.getByText(`تظهر أول ${RESULT_LIMIT}. أضف كلمة لتضييق البحث.`)).toBeTruthy();
  });

  it('no results: says so with what was typed, and how to try again', async () => {
    serve(() => []);
    open('/search?q=Zizi');
    expect(await screen.findByText('لا نتائج للبحث عن', { exact: false })).toBeTruthy();
    expect(screen.getByText('Zizi').tagName).toBe('BDI');
    expect(screen.getByText(/جرّب جزءاً من الاسم/)).toBeTruthy();
  });

  it('while typing, the previous results stay (faded) until the new ones arrive', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const q = new URL(url, 'http://x').searchParams.get('q') ?? '';
        if (q === 'باب الحارة') await gate;
        return json(answer(q, q === 'باب' ? [card(1, 'فيلم باب'), card(2, 'فيلم الباب')] : [card(3, 'فيلم باب الحارة')]));
      }),
    );
    const router = open('/search?q=%D8%A8%D8%A7%D8%A8');
    await waitFor(() => expect(cards()).toHaveLength(2));

    vi.useFakeTimers();
    fireEvent.change(box(), { target: { value: 'باب الحارة' } });
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DELAY_MS);
    });
    vi.useRealTimers();
    expect(decodeURIComponent(router.state.location.search)).toBe('?q=باب الحارة');
    // still the old two, marked busy, not a grid of placeholders
    expect(cards()).toHaveLength(2);
    expect(screen.getByRole('list', { name: 'نتائج البحث' }).closest('[aria-busy]')?.getAttribute('aria-busy')).toBe('true');

    release();
    await waitFor(() => expect(cards().map((a) => a.textContent)).toEqual([expect.stringContaining('فيلم باب الحارة')]));
    expect(screen.getByRole('list', { name: 'نتائج البحث' }).closest('[aria-busy]')?.getAttribute('aria-busy')).toBe('false');
    expect(screen.getByRole('status').textContent).toBe('نتيجة واحدة');
  });

  it('after a search that found nothing, the old message does not stay while the next one loads', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        const q = new URL(url, 'http://x').searchParams.get('q') ?? '';
        if (q === 'xyz') return json(answer(q, []));
        await gate;
        return json(answer(q, [card(1)]));
      }),
    );
    open('/search?q=xyz');
    expect(await screen.findByText('لا نتائج للبحث عن', { exact: false })).toBeTruthy();
    vi.useFakeTimers();
    fireEvent.change(box(), { target: { value: 'abc' } });
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DELAY_MS);
    });
    vi.useRealTimers();
    expect(screen.queryByText('لا نتائج للبحث عن', { exact: false })).toBeNull();
    release();
    await waitFor(() => expect(cards()).toHaveLength(1));
  });

  it('coming back from a title shows the same results without asking again', async () => {
    const calls = serve(() => [card(1)]);
    const router = open('/search?q=abc');
    await waitFor(() => expect(cards()).toHaveLength(1));
    await act(() => router.navigate(`/title/${card(1).id}`));
    await act(() => router.navigate(-1));
    expect(cards()).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it('an error is explained, and trying again asks again', async () => {
    let fail = true;
    const calls = serve(() => (fail ? 'error' : [card(1)]));
    open('/search?q=abc');
    expect(await screen.findByText('طلب غير صالح.')).toBeTruthy();
    fail = false;
    fireEvent.click(screen.getByRole('button', { name: /حاول مرة أخرى/ }));
    await waitFor(() => expect(cards()).toHaveLength(1));
    expect(calls).toHaveLength(2);
  });

  it('Enter searches at once and lowers the keyboard', async () => {
    serve(() => [card(1)]);
    const router = open('/search');
    fireEvent.change(box(), { target: { value: 'abc' } });
    fireEvent.submit(screen.getByRole('search'));
    expect(router.state.location.search).toBe('?q=abc');
    expect(document.activeElement).not.toBe(box());
    await waitFor(() => expect(cards()).toHaveLength(1));
  });
});

describe('search helpers', () => {
  it('one key for the same words however they are spaced', () => {
    expect(searchKey('  باب   الحارة ')).toBe('باب الحارة');
    expect(searchKey(' ')).toBe('');
  });

  it('counts results in Arabic', () => {
    expect([0, 1, 2, 3, 10, 11, 100, 103].map((n) => counted(n, RESULTS))).toEqual([
      'لا نتائج', 'نتيجة واحدة', 'نتيجتان', '3 نتائج', '10 نتائج', '11 نتيجة', '100 نتيجة', '103 نتائج',
    ]);
  });
});
