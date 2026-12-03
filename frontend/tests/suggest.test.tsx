// T107 — "اقترح لي سهرة" on the home page (FR-901, FR-902; contract 3.12): the button, the choices,
// one work at a time with its reason, "another" that sends what was offered, the phone's memory,
// and the empty and failed cases.
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { becauseText, suggestPath, SUGGEST_TITLE } from '../src/components/SuggestSheet';
import { addSuggested, clearDevice, readDevice, suggestedIds, SUGGESTED_MAX, updateDevice } from '../src/device/store';
import { makeQueryClient } from '../src/lib/queryClient';
import type { HomeResponse, SuggestItem, SuggestOptions, SuggestResponse } from '../src/lib/types';

const id = (n: number) => n.toString(16).padStart(32, '0');
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const item = (n: number, name: string, more: Partial<SuggestItem> = {}): SuggestItem => ({
  id: id(n), kind: 'movie', name, year: 1985, rating: 8.4, sectionId: 1, posterTag: null,
  badges: { quality: null, lang: null, isNew: false, needsVlc: false }, seasonCount: null, episodeCount: null,
  because: 'rating', note: null, ...more,
});
const OPTIONS: SuggestOptions = {
  total: 40,
  genres: [{ id: 1, label: 'كوميدي', count: 20 }, { id: 2, label: 'رعب', count: 8 }],
  sections: [{ id: 5, name: 'المسلسلات اليمنية', count: 6 }, { id: 1, name: 'الأفلام العربية', count: 30 }],
};
let home: Partial<HomeResponse>;
let options: () => Response;
let answers: SuggestResponse[];
let asked: string[];

beforeEach(() => {
  clearDevice();
  localStorage.clear();
  home = { announcements: [], matches: null, trending: null, suggestEnabled: true, tabs: [], rows: [] };
  options = () => json(OPTIONS);
  answers = [{ item: item(1, 'الكيف'), poolSize: 20 }];
  asked = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const u = new URL(url, 'http://x');
      if (u.pathname === '/api/home') return json(home);
      if (u.pathname === '/api/suggest/options') return (asked.push(url), options());
      if (u.pathname === '/api/suggest') {
        asked.push(url);
        const a = answers.length > 1 ? answers.shift() : answers[0];
        return a === undefined ? json({ error: { code: 'INTERNAL', message: 'x', details: null } }, 500) : json(a);
      }
      return json({});
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function open() {
  const router = createMemoryRouter(routes, { initialEntries: ['/'] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
async function openSheet() {
  fireEvent.click(await screen.findByRole('button', { name: /اقترح لي سهرة/ }));
  return screen.findByRole('dialog', { name: SUGGEST_TITLE });
}
const suggestCalls = () => asked.filter((u) => u.startsWith('/api/suggest?') || u === '/api/suggest');

describe('the button on the home page', () => {
  it('there when the home page says so; nothing is asked before it is pressed', async () => {
    open();
    expect(await screen.findByRole('button', { name: /اقترح لي سهرة/ })).toBeTruthy();
    expect(asked).toEqual([]);
  });

  it('not there when the home page says no', async () => {
    home.suggestEnabled = false;
    open();
    await screen.findByRole('heading', { level: 1, name: 'الرئيسية' });
    await waitFor(() => expect(screen.queryByText('لا توجد أعمال بعد')).toBeTruthy());
    expect(screen.queryByRole('button', { name: /اقترح لي سهرة/ })).toBeNull();
  });
});

describe('the sheet', () => {
  it('the choices: anything, the genres, the sections; nothing suggested before one is chosen', async () => {
    open();
    const d = await openSheet();
    const genres = await within(d).findByRole('group', { name: 'أي شيء أو حسب النوع' });
    expect(within(genres).getAllByRole('button').map((b) => b.textContent)).toEqual(['أي شيء', 'كوميدي', 'رعب']);
    expect(within(within(d).getByRole('group', { name: 'حسب القسم' })).getAllByRole('button').map((b) => b.textContent)).toEqual(['المسلسلات اليمنية', 'الأفلام العربية']);
    expect(suggestCalls()).toEqual([]);
  });

  it('a genre: one work with its year and rating, how many the choice holds, and the way to it', async () => {
    const router = open();
    const d = await openSheet();
    fireEvent.click(await within(d).findByRole('button', { name: 'كوميدي' }));
    expect(await within(d).findByText('الكيف', { selector: 'p' })).toBeTruthy();
    expect(suggestCalls()).toEqual(['/api/suggest?genre=1']);
    expect(within(d).getAllByRole('button', { pressed: true }).map((b) => b.textContent)).toEqual(['كوميدي']);
    expect(within(d).getByText('1985 · ★ 8.4')).toBeTruthy();
    expect(within(d).getByText('في هذا الاختيار 20 عملاً')).toBeTruthy();
    const go = within(d).getByRole('link', { name: 'اذهب إلى العمل' });
    expect(go.getAttribute('href')).toBe(`/title/${id(1)}`);
    fireEvent.click(go);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/title/${id(1)}`));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('"another" sends what this phone was offered, the newest first, and the phone remembers each', async () => {
    answers = [{ item: item(1, 'الكيف'), poolSize: 3 }, { item: item(2, 'عائلة زيزي'), poolSize: 3 }, { item: item(3, 'إشاعة حب'), poolSize: 3 }];
    open();
    const d = await openSheet();
    fireEvent.click(await within(d).findByRole('button', { name: 'الأفلام العربية' }));
    await within(d).findByText('الكيف', { selector: 'p' });
    fireEvent.click(within(d).getByRole('button', { name: 'اقتراح آخر' }));
    await within(d).findByText('عائلة زيزي', { selector: 'p' });
    fireEvent.click(within(d).getByRole('button', { name: 'اقتراح آخر' }));
    await within(d).findByText('إشاعة حب', { selector: 'p' });
    expect(suggestCalls()).toEqual(['/api/suggest?section=1', `/api/suggest?section=1&exclude=${id(1)}`, `/api/suggest?section=1&exclude=${id(2)}%2C${id(1)}`]);
    expect(suggestedIds()).toEqual([id(3), id(2), id(1)]);
  });

  it('"anything" asks with no choice; another chip asks again with it', async () => {
    open();
    const d = await openSheet();
    fireEvent.click(await within(d).findByRole('button', { name: 'أي شيء' }));
    await within(d).findByText('الكيف', { selector: 'p' });
    fireEvent.click(within(d).getByRole('button', { name: 'رعب' }));
    await waitFor(() => expect(suggestCalls()).toHaveLength(2));
    expect(suggestCalls()).toEqual(['/api/suggest', `/api/suggest?genre=2&exclude=${id(1)}`]);
    expect(within(d).getByRole('button', { name: 'أي شيء' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('a pick says the owner\'s line; a trending work says so; a rated one says nothing more', async () => {
    answers = [
      { item: item(5, 'غربة البن', { kind: 'series', rating: null, year: 2021, seasonCount: 1, because: 'pick', note: 'كوميديا يمنية خفيفة' }), poolSize: 1 },
      { item: item(6, 'مسلسل', { because: 'trending' }), poolSize: 6 },
    ];
    open();
    const d = await openSheet();
    fireEvent.click(await within(d).findByRole('button', { name: 'المسلسلات اليمنية' }));
    expect(await within(d).findByText('كوميديا يمنية خفيفة')).toBeTruthy();
    expect(within(d).getByText('2021 · موسم واحد')).toBeTruthy();
    // one work in the choice: no count
    expect(within(d).queryByText(/في هذا الاختيار/)).toBeNull();
    fireEvent.click(within(d).getByRole('button', { name: 'اقتراح آخر' }));
    expect(await within(d).findByText('من الأكثر مشاهدة في الشبكة اليوم')).toBeTruthy();
  });

  it('nothing in the choice: says so, with no "another"', async () => {
    answers = [{ item: null, poolSize: 0 }];
    open();
    const d = await openSheet();
    fireEvent.click(await within(d).findByRole('button', { name: 'رعب' }));
    expect(await within(d).findByText('لا شيء في هذا الاختيار الآن، جرّب غيره.')).toBeTruthy();
    expect(within(d).queryByRole('button', { name: 'اقتراح آخر' })).toBeNull();
    expect(suggestedIds()).toEqual([]);
  });

  it('nothing to suggest at all: says so, with no choices', async () => {
    options = () => json({ total: 0, genres: [], sections: [] });
    open();
    const d = await openSheet();
    expect(await within(d).findByText('لا اقتراحات الآن. عد لاحقاً.')).toBeTruthy();
    expect(within(d).queryByRole('button', { name: 'أي شيء' })).toBeNull();
  });

  it('the choices fail to load: says so and tries again on request', async () => {
    options = () => json({ error: { code: 'MAINTENANCE', message: 'صيانة', details: null } }, 503);
    open();
    const d = await openSheet();
    const alert = await within(d).findByRole('alert', {}, { timeout: 4000 });
    expect(alert.textContent).toContain('تعذّر تحميل الاختيارات.');
    options = () => json(OPTIONS);
    fireEvent.click(within(alert).getByRole('button', { name: 'حاول مرة أخرى' }));
    expect(await within(d).findByRole('button', { name: 'أي شيء' })).toBeTruthy();
  });

  it('a suggestion that fails: says so, and the button tries the same choice again', async () => {
    answers = [];
    open();
    const d = await openSheet();
    fireEvent.click(await within(d).findByRole('button', { name: 'كوميدي' }));
    expect((await within(d).findByRole('alert')).textContent).toBe('تعذّر الاقتراح، حاول مرة أخرى.');
    answers = [{ item: item(1, 'الكيف'), poolSize: 2 }];
    fireEvent.click(within(d).getByRole('button', { name: 'حاول مرة أخرى' }));
    expect(await within(d).findByText('الكيف', { selector: 'p' })).toBeTruthy();
    expect(suggestCalls()).toEqual(['/api/suggest?genre=1', '/api/suggest?genre=1']);
  });

  it('closes by ✕, by Escape and by the backdrop', async () => {
    open();
    let d = await openSheet();
    fireEvent.click(within(d).getByRole('button', { name: 'إغلاق' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    d = await openSheet();
    fireEvent.keyDown(d, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    d = await openSheet();
    fireEvent.click(d.parentElement as HTMLElement);
    expect(screen.queryByRole('dialog')).toBeNull();
    // a click inside does not close it
    d = await openSheet();
    fireEvent.click(d);
    expect(screen.getByRole('dialog')).toBeTruthy();
  });
});

describe('the pieces', () => {
  it('suggestPath', () => {
    expect(suggestPath({ kind: 'any' }, [])).toBe('/api/suggest');
    expect(suggestPath({ kind: 'genre', id: 4, label: 'x' }, [])).toBe('/api/suggest?genre=4');
    expect(suggestPath({ kind: 'section', id: 2, label: 'x' }, ['a', 'b'])).toBe('/api/suggest?section=2&exclude=a%2Cb');
    expect(suggestPath({ kind: 'any' }, ['a'])).toBe('/api/suggest?exclude=a');
  });

  it('becauseText', () => {
    expect(becauseText(item(1, 'x', { because: 'pick', note: 'سطر' }))).toBe('سطر');
    expect(becauseText(item(1, 'x', { because: 'pick', note: null }))).toBe('من مختارات الإدارة');
    expect(becauseText(item(1, 'x', { because: 'trending' }))).toBe('من الأكثر مشاهدة في الشبكة اليوم');
    expect(becauseText(item(1, 'x'))).toBeNull();
  });

  it(`the phone keeps the last ${SUGGESTED_MAX} offered, once each, the newest first; nonsense is dropped`, () => {
    expect(SUGGESTED_MAX).toBe(50);
    for (let i = 0; i < 55; i++) addSuggested(id(i));
    addSuggested(id(10)); // again: becomes the newest
    addSuggested('');
    const ids = suggestedIds();
    expect(ids).toHaveLength(50);
    expect(ids[0]).toBe(id(10));
    expect(ids[1]).toBe(id(54));
    expect(ids).not.toContain(id(4));
    expect(ids).toContain(id(5));
    expect(ids.filter((x) => x === id(10))).toHaveLength(1);
    updateDevice((d) => ({ ...d, suggested: [5, 'x'.repeat(65), id(1), id(1), null] }));
    expect(suggestedIds()).toEqual([id(1)]);
    updateDevice((d) => ({ ...d, suggested: 'nope' }));
    expect(suggestedIds()).toEqual([]);
    expect(readDevice().v).toBe(1);
  });
});
