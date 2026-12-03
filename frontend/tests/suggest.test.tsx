// T107 — "اقترح لي سهرة" on the home page (FR-901, FR-902; contract 3.12): the button, the choices
// (several genres and sections at once since 2026-12-04, "anything" lit when nothing is), one work
// at a time with its reason, "another" that sends what was offered, the phone's memory, and the
// empty and failed cases.
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { ANYTHING, becauseText, isAnything, suggestPath, SUGGEST_TITLE, toggled } from '../src/components/SuggestSheet';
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
/** When on, an answer to /api/suggest waits for release(); a request given up by the page is in `dropped`. */
let slow: boolean;
/** When on, /api/suggest cannot be reached at all (the kind of failure the app tries again by itself elsewhere). */
let offline: boolean;
let waiting: (() => void)[];
let dropped: string[];
const release = () => waiting.splice(0).forEach((go) => go());

beforeEach(() => {
  clearDevice();
  localStorage.clear();
  home = { announcements: [], matches: null, trending: null, suggestEnabled: true, tabs: [], rows: [] };
  options = () => json(OPTIONS);
  answers = [{ item: item(1, 'الكيف'), poolSize: 20 }];
  asked = [];
  slow = false;
  offline = false;
  waiting = [];
  dropped = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url, 'http://x');
      if (u.pathname === '/api/home') return json(home);
      if (u.pathname === '/api/suggest/options') return (asked.push(url), options());
      if (u.pathname === '/api/suggest') {
        asked.push(url);
        if (offline) throw new TypeError('offline');
        if (slow)
          await new Promise<void>((go, stop) => {
            waiting.push(go);
            init?.signal?.addEventListener('abort', () => (dropped.push(url), stop(new DOMException('aborted', 'AbortError'))));
          });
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
/** The choice of each request, without what the phone was offered: "genres=1,2&sections=5", "" for anything. */
const choiceOf = (url: string) => {
  const q = new URL(url, 'http://x').searchParams;
  q.delete('exclude');
  return decodeURIComponent(q.toString());
};
const choices = () => suggestCalls().map(choiceOf);
const lit = (d: HTMLElement) => within(d).getAllByRole('button', { pressed: true }).map((b) => b.textContent);
const chipOf = (d: HTMLElement, name: string) => within(d).getByRole('button', { name });
const shown = (d: HTMLElement, name: string) => within(d).findByText(name, { selector: 'p' });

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
  it('opens on "anything", lit, with a suggestion already there', async () => {
    open();
    const d = await openSheet();
    expect(await shown(d, 'الكيف')).toBeTruthy();
    expect(lit(d)).toEqual(['أي شيء']);
    expect(suggestCalls()).toEqual(['/api/suggest']);
    expect(suggestedIds()).toEqual([id(1)]);
    expect(within(d).getByText('ماذا تحب أن تشاهد؟ اختر واحداً أو أكثر.')).toBeTruthy();
  });

  it('two groups, each under its small heading, with a line between them; "anything" stands apart', async () => {
    open();
    const d = await openSheet();
    const genres = await within(d).findByRole('group', { name: 'التصنيفات' });
    const sections = within(d).getByRole('group', { name: 'الأقسام' });
    expect(within(genres).getAllByRole('button').map((b) => b.textContent)).toEqual(['كوميدي', 'رعب']);
    expect(within(sections).getAllByRole('button').map((b) => b.textContent)).toEqual(['المسلسلات اليمنية', 'الأفلام العربية']);
    expect(within(d).getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['التصنيفات', 'الأقسام']);
    expect(genres.previousElementSibling?.textContent).toBe('التصنيفات');
    expect(sections.previousElementSibling?.textContent).toBe('الأقسام');
    // the line is between the two groups, and nowhere else
    const lines = d.querySelectorAll('hr');
    expect(lines).toHaveLength(1);
    expect(lines[0]?.previousElementSibling).toBe(genres.parentElement);
    expect(lines[0]?.nextElementSibling).toBe(sections.parentElement);
    const any = chipOf(d, 'أي شيء');
    expect(genres.contains(any) || sections.contains(any)).toBe(false);
    // every chip says whether it is lit
    for (const b of [...within(genres).getAllByRole('button'), ...within(sections).getAllByRole('button')]) expect(b.getAttribute('aria-pressed')).toBe('false');
  });

  it('only genres, or only sections: one group and no line', async () => {
    options = () => json({ ...OPTIONS, sections: [] });
    open();
    let d = await openSheet();
    await within(d).findByRole('group', { name: 'التصنيفات' });
    expect(within(d).queryByRole('group', { name: 'الأقسام' })).toBeNull();
    expect(within(d).queryByRole('heading', { level: 3, name: 'الأقسام' })).toBeNull();
    expect(d.querySelector('hr')).toBeNull();
    fireEvent.click(within(d).getByRole('button', { name: 'إغلاق' }));
    options = () => json({ ...OPTIONS, genres: [] });
    d = await openSheet();
    await within(d).findByRole('group', { name: 'الأقسام' });
    expect(within(d).queryByRole('group', { name: 'التصنيفات' })).toBeNull();
    expect(within(d).queryByRole('heading', { level: 3, name: 'التصنيفات' })).toBeNull();
    expect(d.querySelector('hr')).toBeNull();
  });

  it('a genre puts "anything" out and asks for it: one work with its year and rating, how many the choice holds, and the way to it', async () => {
    const router = open();
    const d = await openSheet();
    await shown(d, 'الكيف');
    answers = [{ item: item(2, 'عائلة زيزي'), poolSize: 20 }];
    fireEvent.click(chipOf(d, 'كوميدي'));
    expect(lit(d)).toEqual(['كوميدي']); // at once, before the answer
    expect(await shown(d, 'عائلة زيزي')).toBeTruthy();
    expect(choices()).toEqual(['', 'genres=1']);
    expect(within(d).getByText('1985 · ★ 8.4')).toBeTruthy();
    expect(within(d).getByText('في هذا الاختيار 20 عملاً')).toBeTruthy();
    const go = within(d).getByRole('link', { name: 'اذهب إلى العمل' });
    expect(go.getAttribute('href')).toBe(`/title/${id(2)}`);
    fireEvent.click(go);
    await waitFor(() => expect(router.state.location.pathname).toBe(`/title/${id(2)}`));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('several at once: the chips light together, and every change asks with all of them, in rising order', async () => {
    open();
    const d = await openSheet();
    await shown(d, 'الكيف');
    fireEvent.click(chipOf(d, 'رعب'));
    await waitFor(() => expect(choices()).toHaveLength(2));
    fireEvent.click(chipOf(d, 'كوميدي'));
    await waitFor(() => expect(choices()).toHaveLength(3));
    expect(lit(d)).toEqual(['كوميدي', 'رعب']);
    fireEvent.click(chipOf(d, 'المسلسلات اليمنية'));
    await waitFor(() => expect(choices()).toHaveLength(4));
    fireEvent.click(chipOf(d, 'الأفلام العربية'));
    await waitFor(() => expect(choices()).toHaveLength(5));
    expect(choices()).toEqual(['', 'genres=2', 'genres=1,2', 'genres=1,2&sections=5', 'genres=1,2&sections=1,5']);
    expect(lit(d)).toEqual(['كوميدي', 'رعب', 'المسلسلات اليمنية', 'الأفلام العربية']);
    expect(chipOf(d, 'أي شيء').getAttribute('aria-pressed')).toBe('false');
    // lit means the accent colour, on the chip itself
    expect(chipOf(d, 'رعب').className).toContain('bg-accent');
    expect(chipOf(d, 'أي شيء').className).not.toContain('bg-accent');
  });

  it('sections alone: several of them, without genres', async () => {
    open();
    const d = await openSheet();
    await shown(d, 'الكيف');
    fireEvent.click(chipOf(d, 'الأفلام العربية'));
    fireEvent.click(chipOf(d, 'المسلسلات اليمنية'));
    await waitFor(() => expect(choices().at(-1)).toBe('sections=1,5'));
    expect(lit(d)).toEqual(['المسلسلات اليمنية', 'الأفلام العربية']);
  });

  it('a second press puts a chip out; the last one out lights "anything" again, and anything is asked', async () => {
    open();
    const d = await openSheet();
    await shown(d, 'الكيف');
    fireEvent.click(chipOf(d, 'كوميدي'));
    fireEvent.click(chipOf(d, 'الأفلام العربية'));
    await waitFor(() => expect(choices().at(-1)).toBe('genres=1&sections=1'));
    fireEvent.click(chipOf(d, 'كوميدي'));
    await waitFor(() => expect(choices().at(-1)).toBe('sections=1'));
    expect(lit(d)).toEqual(['الأفلام العربية']);
    fireEvent.click(chipOf(d, 'الأفلام العربية'));
    await waitFor(() => expect(choices().at(-1)).toBe(''));
    expect(lit(d)).toEqual(['أي شيء']);
    expect(chipOf(d, 'أي شيء').className).toContain('bg-accent');
  });

  it('"anything" pressed puts every chip out; pressed while lit it asks nothing', async () => {
    open();
    const d = await openSheet();
    await shown(d, 'الكيف');
    fireEvent.click(chipOf(d, 'أي شيء'));
    fireEvent.click(chipOf(d, 'رعب'));
    fireEvent.click(chipOf(d, 'المسلسلات اليمنية'));
    await waitFor(() => expect(choices().at(-1)).toBe('genres=2&sections=5'));
    const before = choices().length;
    fireEvent.click(chipOf(d, 'أي شيء'));
    expect(lit(d)).toEqual(['أي شيء']);
    await waitFor(() => expect(choices()).toHaveLength(before + 1));
    expect(choices().at(-1)).toBe('');
    await waitFor(() => expect(within(d).getByRole('button', { name: 'اقتراح آخر' })).toHaveProperty('disabled', false));
    fireEvent.click(chipOf(d, 'أي شيء'));
    await new Promise((r) => setTimeout(r, 30));
    expect(choices()).toHaveLength(before + 1);
  });

  it('"another" asks again with the same choice, sends what this phone was offered, the newest first, and the phone remembers each', async () => {
    answers = [{ item: item(1, 'الكيف'), poolSize: 3 }, { item: item(2, 'عائلة زيزي'), poolSize: 3 }, { item: item(3, 'إشاعة حب'), poolSize: 3 }, { item: item(4, 'رابع'), poolSize: 3 }];
    open();
    const d = await openSheet();
    await shown(d, 'الكيف');
    fireEvent.click(chipOf(d, 'الأفلام العربية'));
    await shown(d, 'عائلة زيزي');
    fireEvent.click(chipOf(d, 'رعب'));
    await shown(d, 'إشاعة حب');
    fireEvent.click(within(d).getByRole('button', { name: 'اقتراح آخر' }));
    await shown(d, 'رابع');
    expect(suggestCalls().at(-1)).toBe(`/api/suggest?genres=2&sections=1&exclude=${id(3)}%2C${id(2)}%2C${id(1)}`);
    fireEvent.click(within(d).getByRole('button', { name: 'اقتراح آخر' }));
    await waitFor(() => expect(suggestCalls().at(-1)).toBe(`/api/suggest?genres=2&sections=1&exclude=${id(4)}%2C${id(3)}%2C${id(2)}%2C${id(1)}`));
    expect(lit(d)).toEqual(['رعب', 'الأفلام العربية']);
    expect(suggestedIds().slice(0, 4)).toEqual([id(4), id(3), id(2), id(1)]);
    expect(choices()).toEqual(['', 'sections=1', 'genres=2&sections=1', 'genres=2&sections=1', 'genres=2&sections=1']);
  });

  it('while the next work comes the last one stays, dimmed, and "another" waits', async () => {
    answers = [{ item: item(1, 'الكيف'), poolSize: 9 }, { item: item(2, 'عائلة زيزي'), poolSize: 9 }];
    open();
    const d = await openSheet();
    await shown(d, 'الكيف');
    const panel = () => within(d).getByTestId('suggest-offer');
    expect(panel().className ?? '').not.toContain('opacity');
    expect(panel().parentElement?.getAttribute('aria-busy')).toBe('false');
    slow = true;
    fireEvent.click(chipOf(d, 'كوميدي'));
    await waitFor(() => expect(waiting).toHaveLength(1));
    expect(within(panel()).getByText('الكيف', { selector: 'p' })).toBeTruthy();
    expect(panel().className).toContain('opacity-40');
    expect(panel().parentElement?.getAttribute('aria-busy')).toBe('true');
    expect(within(d).getByRole('button', { name: 'اقتراح آخر' })).toHaveProperty('disabled', true);
    expect(within(d).queryByText('نختار لك…')).toBeNull();
    release();
    await shown(d, 'عائلة زيزي');
    expect(panel().className ?? '').not.toContain('opacity');
    expect(within(d).getByRole('button', { name: 'اقتراح آخر' })).toHaveProperty('disabled', false);
  });

  it('the first work of all: "نختار لك…" until it comes', async () => {
    slow = true;
    open();
    const d = await openSheet();
    expect(await within(d).findByText('نختار لك…')).toBeTruthy();
    expect(within(d).queryByRole('button', { name: 'اقتراح آخر' })).toBeNull();
    await waitFor(() => expect(waiting).toHaveLength(1));
    release();
    await shown(d, 'الكيف');
    expect(within(d).queryByText('نختار لك…')).toBeNull();
  });

  it('an answer that did not come before the choice changed is given up: not shown, not kept as offered', async () => {
    // the server answers each request it is not made to give up, in turn
    answers = [{ item: item(1, 'الكيف'), poolSize: 9 }, { item: item(3, 'إشاعة حب'), poolSize: 9 }];
    open();
    const d = await openSheet();
    await shown(d, 'الكيف');
    slow = true;
    fireEvent.click(chipOf(d, 'كوميدي'));
    await waitFor(() => expect(waiting).toHaveLength(1));
    fireEvent.click(chipOf(d, 'رعب'));
    await waitFor(() => expect(waiting).toHaveLength(2));
    expect(dropped.map(choiceOf)).toEqual(['genres=1']);
    slow = false;
    release();
    await shown(d, 'إشاعة حب');
    expect(lit(d)).toEqual(['كوميدي', 'رعب']);
    expect(suggestedIds()).toEqual([id(3), id(1)]);
    expect(choices()).toEqual(['', 'genres=1', 'genres=1,2']);
  });

  it('a pick says the owner\'s line; a trending work says so; a rated one says nothing more', async () => {
    answers = [
      { item: item(1, 'الكيف'), poolSize: 40 },
      { item: item(5, 'غربة البن', { kind: 'series', rating: null, year: 2021, seasonCount: 1, because: 'pick', note: 'كوميديا يمنية خفيفة' }), poolSize: 1 },
      { item: item(6, 'مسلسل', { because: 'trending' }), poolSize: 6 },
    ];
    open();
    const d = await openSheet();
    await shown(d, 'الكيف');
    expect(within(d).queryByText(/من مختارات|من الأكثر مشاهدة/)).toBeNull();
    fireEvent.click(chipOf(d, 'المسلسلات اليمنية'));
    expect(await within(d).findByText('كوميديا يمنية خفيفة')).toBeTruthy();
    expect(within(d).getByText('2021 · موسم واحد')).toBeTruthy();
    // one work in the choice: no count
    expect(within(d).queryByText(/في هذا الاختيار/)).toBeNull();
    fireEvent.click(within(d).getByRole('button', { name: 'اقتراح آخر' }));
    expect(await within(d).findByText('من الأكثر مشاهدة في الشبكة اليوم')).toBeTruthy();
  });

  it('nothing in the choice: says so, with no "another"; the chips stay to change it', async () => {
    open();
    const d = await openSheet();
    await shown(d, 'الكيف');
    answers = [{ item: null, poolSize: 0 }];
    fireEvent.click(chipOf(d, 'رعب'));
    expect(await within(d).findByText('لا شيء في هذا الاختيار الآن، جرّب غيره.')).toBeTruthy();
    expect(within(d).queryByRole('button', { name: 'اقتراح آخر' })).toBeNull();
    expect(within(d).queryByTestId('suggest-offer')).toBeNull();
    expect(suggestedIds()).toEqual([id(1)]);
    // one more chip, still nothing: the line stays (dimmed while asking), and the chips with it
    fireEvent.click(chipOf(d, 'المسلسلات اليمنية'));
    await waitFor(() => expect(choices().at(-1)).toBe('genres=2&sections=5'));
    expect(within(d).getByText('لا شيء في هذا الاختيار الآن، جرّب غيره.')).toBeTruthy();
    expect(lit(d)).toEqual(['رعب', 'المسلسلات اليمنية']);
    // a chip put out: a work again, and the line goes
    answers = [{ item: item(9, 'عاد'), poolSize: 2 }];
    fireEvent.click(chipOf(d, 'رعب'));
    expect(await shown(d, 'عاد')).toBeTruthy();
    expect(within(d).queryByText('لا شيء في هذا الاختيار الآن، جرّب غيره.')).toBeNull();
    expect(within(d).getByRole('button', { name: 'اقتراح آخر' })).toBeTruthy();
  });

  it('nothing to suggest at all: says so, with no choices, and no work is asked for', async () => {
    options = () => json({ total: 0, genres: [], sections: [] });
    open();
    const d = await openSheet();
    expect(await within(d).findByText('لا اقتراحات الآن. عد لاحقاً.')).toBeTruthy();
    expect(within(d).queryByRole('button', { name: 'أي شيء' })).toBeNull();
    expect(within(d).queryByText('نختار لك…')).toBeNull();
    await new Promise((r) => setTimeout(r, 30));
    expect(suggestCalls()).toEqual([]);
  });

  it('the choices fail to load: says so and tries again on request; no work is asked for meanwhile', async () => {
    options = () => json({ error: { code: 'MAINTENANCE', message: 'صيانة', details: null } }, 503);
    open();
    const d = await openSheet();
    const alert = await within(d).findByRole('alert', {}, { timeout: 4000 });
    expect(alert.textContent).toContain('تعذّر تحميل الاختيارات.');
    expect(suggestCalls()).toEqual([]);
    options = () => json(OPTIONS);
    fireEvent.click(within(alert).getByRole('button', { name: 'حاول مرة أخرى' }));
    expect(await within(d).findByRole('button', { name: 'أي شيء' })).toBeTruthy();
    expect(await shown(d, 'الكيف')).toBeTruthy();
  });

  it('a suggestion that fails: says so at once, and the button tries the same choice again', async () => {
    open();
    const d = await openSheet();
    await shown(d, 'الكيف');
    answers = [];
    fireEvent.click(chipOf(d, 'كوميدي'));
    fireEvent.click(chipOf(d, 'الأفلام العربية'));
    expect((await within(d).findByRole('alert')).textContent).toBe('تعذّر الاقتراح، حاول مرة أخرى.');
    expect(within(d).queryByTestId('suggest-offer')).toBeNull();
    const calls = suggestCalls().length; // no retry by itself
    await new Promise((r) => setTimeout(r, 50));
    expect(suggestCalls()).toHaveLength(calls);
    answers = [{ item: item(2, 'عائلة زيزي'), poolSize: 2 }];
    fireEvent.click(within(d).getByRole('button', { name: 'حاول مرة أخرى' }));
    expect(await shown(d, 'عائلة زيزي')).toBeTruthy();
    expect(within(d).queryByRole('alert')).toBeNull();
    expect(choices().slice(-2)).toEqual(['genres=1&sections=1', 'genres=1&sections=1']);
    expect(lit(d)).toEqual(['كوميدي', 'الأفلام العربية']);
  });

  it('no network: said at once too, and asked once (a new press is the way to try again)', async () => {
    open();
    const d = await openSheet();
    await shown(d, 'الكيف');
    offline = true;
    fireEvent.click(chipOf(d, 'رعب'));
    expect((await within(d).findByRole('alert', {}, { timeout: 1000 })).textContent).toBe('تعذّر الاقتراح، حاول مرة أخرى.');
    expect(choices()).toEqual(['', 'genres=2']);
    offline = false;
    answers = [{ item: item(2, 'عائلة زيزي'), poolSize: 2 }];
    fireEvent.click(within(d).getByRole('button', { name: 'حاول مرة أخرى' }));
    expect(await shown(d, 'عائلة زيزي')).toBeTruthy();
    expect(choices()).toEqual(['', 'genres=2', 'genres=2']);
  });

  it('the choice is not kept: opened again, it is "anything" again, and a new work is asked for', async () => {
    answers = [{ item: item(1, 'الكيف'), poolSize: 9 }, { item: item(2, 'عائلة زيزي'), poolSize: 9 }, { item: item(3, 'إشاعة حب'), poolSize: 9 }];
    open();
    let d = await openSheet();
    await shown(d, 'الكيف');
    fireEvent.click(chipOf(d, 'رعب'));
    await shown(d, 'عائلة زيزي');
    fireEvent.click(within(d).getByRole('button', { name: 'إغلاق' }));
    d = await openSheet();
    expect(await shown(d, 'إشاعة حب')).toBeTruthy();
    expect(lit(d)).toEqual(['أي شيء']);
    expect(choices()).toEqual(['', 'genres=2', '']);
    expect(suggestCalls().at(-1)).toBe(`/api/suggest?exclude=${id(2)}%2C${id(1)}`);
  });

  it('the work stays under the choices: they scroll, it does not', async () => {
    open();
    const d = await openSheet();
    await shown(d, 'الكيف');
    const scroll = within(d).getByTestId('suggest-choices');
    expect(scroll.className).toContain('overflow-y-auto');
    expect(scroll.className).toContain('min-h-0');
    expect(scroll.contains(within(d).getByRole('group', { name: 'الأقسام' }))).toBe(true);
    expect(scroll.contains(chipOf(d, 'أي شيء'))).toBe(true);
    const panel = within(d).getByTestId('suggest-offer').parentElement as HTMLElement;
    expect(scroll.contains(panel)).toBe(false);
    expect(panel.className).toContain('shrink-0');
    // and it keeps its height when there is only a line to say, so the chips stay under the finger
    expect(panel.className).toMatch(/(^| )min-h-\[13\.75rem\]( |$)/);
    answers = [{ item: null, poolSize: 0 }];
    fireEvent.click(chipOf(d, 'رعب'));
    const line = await within(d).findByText('لا شيء في هذا الاختيار الآن، جرّب غيره.');
    expect(line.parentElement).toBe(panel);
    expect(panel.getAttribute('aria-live')).toBe('polite');
    expect(d.className).toContain('flex-col');
    expect(d.className).not.toContain('overflow-y-auto');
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
  it('suggestPath: the two lists as given, each only when it holds something, then what was offered', () => {
    expect(suggestPath(ANYTHING, [])).toBe('/api/suggest');
    expect(suggestPath({ genres: [4], sections: [] }, [])).toBe('/api/suggest?genres=4');
    expect(suggestPath({ genres: [1, 4, 9], sections: [] }, [])).toBe('/api/suggest?genres=1%2C4%2C9');
    expect(suggestPath({ genres: [], sections: [2, 7] }, ['a', 'b'])).toBe('/api/suggest?sections=2%2C7&exclude=a%2Cb');
    expect(suggestPath({ genres: [3], sections: [2] }, ['a'])).toBe('/api/suggest?genres=3&sections=2&exclude=a');
    expect(suggestPath(ANYTHING, ['a'])).toBe('/api/suggest?exclude=a');
  });

  it('toggled: in if it was out, out if it was in, always in rising order, the list given left alone', () => {
    const list = [5, 9];
    expect(toggled(list, 7)).toEqual([5, 7, 9]);
    expect(toggled(list, 1)).toEqual([1, 5, 9]);
    expect(toggled(list, 30)).toEqual([5, 9, 30]);
    expect(toggled([10, 9], 100)).toEqual([9, 10, 100]); // by number, not by spelling
    expect(toggled(list, 5)).toEqual([9]);
    expect(toggled([5], 5)).toEqual([]);
    expect(toggled([], 5)).toEqual([5]);
    expect(list).toEqual([5, 9]);
  });

  it('isAnything: both lists empty', () => {
    expect(ANYTHING).toEqual({ genres: [], sections: [] });
    expect(isAnything(ANYTHING)).toBe(true);
    expect(isAnything({ genres: [1], sections: [] })).toBe(false);
    expect(isAnything({ genres: [], sections: [1] })).toBe(false);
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
