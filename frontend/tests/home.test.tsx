// T048 — Home page (contract 3.2, FR-002, SC-001).
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';
import type { HomeResponse, TitleCard } from '../src/lib/types';

const card = (n: number, name: string): TitleCard => ({
  id: n.toString(16).padStart(32, '0'), kind: 'movie', name, year: 2000 + n, rating: null, sectionId: 1, posterTag: `t${n}`,
  badges: { quality: null, lang: null, isNew: false, needsVlc: false }, seasonCount: null, episodeCount: null,
});
const HOME: HomeResponse = {
  announcements: [], matches: null, trending: null, suggestEnabled: false,
  rows: [
    { section: { id: 2, name: 'مسلسلات', kind: 'series' }, items: [card(1, 'إخوة التراب'), card(2, 'باب الحارة')] },
    { section: { id: 3, name: 'الأفلام العربية', kind: 'movies' }, items: Array.from({ length: 6 }, (_, i) => card(10 + i, `فيلم ${i}`)) },
  ],
};

function respond(...answers: (() => Response | Promise<Response>)[]) {
  const f = vi.fn(async () => (answers.length > 1 ? (answers.shift() as () => Response)() : (answers[0] as () => Response)()));
  vi.stubGlobal('fetch', f);
  return f;
}
const json = (b: unknown, status = 200) => () => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
function renderHome() {
  const router = createMemoryRouter(routes, { initialEntries: ['/'] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
afterEach(() => vi.unstubAllGlobals());

describe('home page', () => {
  it('one row per section, in the order the backend gives, each linking to its section page', async () => {
    const f = respond(json(HOME));
    renderHome();
    const rows = await screen.findAllByRole('region');
    expect(rows.map((r) => within(r).getByRole('heading', { level: 2 }).textContent)).toEqual(['مسلسلات', 'الأفلام العربية']);
    expect(within(rows[0] as HTMLElement).getAllByRole('listitem')).toHaveLength(2);
    expect(within(rows[1] as HTMLElement).getByRole('link', { name: 'عرض الكل' }).getAttribute('href')).toBe('/section/3');
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('cards open their title page', async () => {
    respond(json(HOME));
    const router = renderHome();
    fireEvent.click(await screen.findByRole('link', { name: /إخوة التراب/ }));
    expect(router.state.location.pathname).toBe(`/title/${card(1, '').id}`);
  });

  it('only the first row loads its first posters at once (SC-001)', async () => {
    respond(json(HOME));
    renderHome();
    const rows = await screen.findAllByRole('region');
    const loading = (r: HTMLElement) => [...r.querySelectorAll('img')].map((i) => i.getAttribute('loading'));
    expect(loading(rows[0] as HTMLElement)).toEqual(['eager', 'eager']);
    expect(loading(rows[1] as HTMLElement).every((l) => l === 'lazy')).toBe(true);
  });

  it('placeholders while loading', async () => {
    let release: (r: Response) => void = () => undefined;
    respond(() => new Promise<Response>((r) => (release = r)));
    const { container } = render(
      <QueryClientProvider client={makeQueryClient()}>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/'] })} />
      </QueryClientProvider>,
    );
    expect(container.querySelector('[aria-busy="true"]')).toBeTruthy();
    release(json(HOME)());
    expect(await screen.findByText('مسلسلات')).toBeTruthy();
  });

  it('no active section yet: says so instead of an empty page', async () => {
    respond(json({ ...HOME, rows: [] }));
    renderHome();
    expect(await screen.findByText('لا توجد أعمال بعد')).toBeTruthy();
  });

  it('maintenance or an error: the message from the backend, and a button to try again that works', async () => {
    // A 503 is retried twice by itself (queryClient.ts) before the page shows it.
    const down = json({ error: { code: 'MAINTENANCE', message: 'الاستراحة متوقفة مؤقتاً للصيانة.', details: null } }, 503);
    respond(down, down, down, json(HOME));
    renderHome();
    expect(await screen.findByText('الاستراحة متوقفة مؤقتاً للصيانة.', {}, { timeout: 8000 })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /حاول مرة أخرى/ }));
    expect(await screen.findByText('مسلسلات')).toBeTruthy();
  }, 12_000);

  it('the page has a heading for screen readers', async () => {
    respond(json(HOME));
    renderHome();
    expect(await screen.findByRole('heading', { level: 1, name: 'الرئيسية' })).toBeTruthy();
  });
});
