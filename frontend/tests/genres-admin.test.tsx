// T107 — The genres page (decision y6; contract 6.7): each genre with its names and count, the
// shown name saved alone (spaces squeezed, empty = Jellyfin's), the suggestion flag, the errors.
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LABEL_MAX, type AdminGenre } from '../src/admin/Genres';
import { ADMIN_PAGES } from '../src/admin/nav';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
let genres: AdminGenre[];
let calls: { method: string; url: string; body: unknown }[];
let next: (() => Response) | null;

beforeEach(() => {
  genres = [
    { id: 1, name: 'Comedy', label: 'كوميدي', suggest: true, titles: 1200 },
    { id: 2, name: 'Horror', label: null, suggest: true, titles: 85 },
    { id: 3, name: 'Documentary', label: 'وثائقي', suggest: false, titles: 4 },
  ];
  calls = [];
  next = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      if (url === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0 } });
      if (method === 'GET' && url === '/api/admin/genres') return json({ items: genres });
      if (method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Partial<AdminGenre>;
        calls.push({ method, url, body });
        const r = next?.();
        if (r) return r;
        const gid = Number(url.split('/').pop());
        genres = genres.map((g) => (g.id === gid ? { ...g, ...body } : g));
        return json(genres.find((g) => g.id === gid));
      }
      return json({});
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function open() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/admin/genres'] })} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1, name: 'التصنيفات' });
}
const row = (name: string) => within(screen.getByRole('list', { name: 'التصنيفات' })).getByRole('listitem', { name });
const field = (r: HTMLElement) => within(r).getByLabelText('الاسم المعروض') as HTMLInputElement;
const saveBtn = (r: HTMLElement) => within(r).getByRole('button', { name: 'حفظ' }) as HTMLButtonElement;
const box = (r: HTMLElement) => within(r).getByRole('checkbox', { name: 'في الاقتراح' }) as HTMLInputElement;

describe('the genres page', () => {
  it('in the panel\'s menu; each genre by its shown name, with Jellyfin\'s name and its titles', async () => {
    expect(ADMIN_PAGES.find((p) => p.path === 'genres')).toMatchObject({ label: 'التصنيفات', task: 'T107' });
    await open();
    expect(within(screen.getByRole('list', { name: 'التصنيفات' })).getAllByRole('listitem').map((li) => li.getAttribute('aria-label'))).toEqual(['كوميدي', 'Horror', 'وثائقي']);
    expect(within(row('كوميدي')).getByText('Comedy')).toBeTruthy();
    expect(row('كوميدي').textContent).toContain('Comedy · 1,200 عمل');
    expect(row('Horror').textContent).toContain('Horror · 85 عملاً');
    expect(row('وثائقي').textContent).toContain('Documentary · 4 أعمال');
    expect(field(row('كوميدي')).value).toBe('كوميدي');
    expect(field(row('Horror')).value).toBe('');
    expect(field(row('Horror')).placeholder).toBe('Horror');
    expect(field(row('Horror')).maxLength).toBe(LABEL_MAX);
    expect([box(row('كوميدي')).checked, box(row('وثائقي')).checked]).toEqual([true, false]);
  });

  it('nothing yet: says so', async () => {
    genres = [];
    await open();
    expect(screen.getByText('لا تصنيفات بعد. تظهر هنا بعد مزامنة المكتبة.')).toBeTruthy();
  });

  it('a name: "حفظ" only when it changed; sent squeezed; the line then shows it', async () => {
    await open();
    const r = row('Horror');
    expect(saveBtn(r).disabled).toBe(true);
    fireEvent.change(field(r), { target: { value: '   ' } });
    expect(saveBtn(r).disabled).toBe(true); // spaces are no name: as it is
    fireEvent.change(field(r), { target: { value: '  رعب   وتشويق ' } });
    expect(saveBtn(r).disabled).toBe(false);
    fireEvent.click(saveBtn(r));
    expect((await screen.findByRole('status')).textContent).toBe('صار «Horror» يظهر «رعب وتشويق».');
    expect(calls).toEqual([{ method: 'PUT', url: '/api/admin/genres/2', body: { label: 'رعب وتشويق' } }]);
    // the line starts again from what was saved: the name as stored, nothing left to save
    const saved = await screen.findByRole('listitem', { name: 'رعب وتشويق' });
    expect(field(saved).value).toBe('رعب وتشويق');
    expect(saveBtn(saved).disabled).toBe(true);
  });

  it('Enter in a name that did not change sends nothing', async () => {
    await open();
    fireEvent.submit(within(row('كوميدي')).getByRole('form', { name: 'اسم كوميدي' }));
    fireEvent.change(field(row('كوميدي')), { target: { value: ' كوميدي ' } });
    fireEvent.submit(within(row('كوميدي')).getByRole('form', { name: 'اسم كوميدي' }));
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toEqual([]);
  });

  it('emptied: back to Jellyfin\'s name', async () => {
    await open();
    fireEvent.change(field(row('كوميدي')), { target: { value: '' } });
    fireEvent.click(saveBtn(row('كوميدي')));
    expect((await screen.findByRole('status')).textContent).toBe('عاد «Comedy» باسمه الأصلي.');
    expect(calls[0]?.body).toEqual({ label: null });
    expect(await screen.findByRole('listitem', { name: 'Comedy' })).toBeTruthy();
  });

  it('in the suggestion or not: sends the box as it is now', async () => {
    await open();
    fireEvent.click(box(row('كوميدي')));
    expect((await screen.findByRole('status')).textContent).toBe('«كوميدي» لم يعد خياراً في الاقتراح.');
    await waitFor(() => expect(box(row('كوميدي')).checked).toBe(false));
    fireEvent.click(box(row('وثائقي')));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(screen.getByRole('status').textContent).toBe('«وثائقي» خيار في الاقتراح.');
    expect(calls.map((c) => [c.url, c.body])).toEqual([
      ['/api/admin/genres/1', { suggest: false }],
      ['/api/admin/genres/3', { suggest: true }],
    ]);
  });

  it('refused by the server: a long name, or another reason, in an alert', async () => {
    await open();
    next = () => json({ error: { code: 'VALIDATION', message: 'x', details: { label: '40 characters at most' } } }, 422);
    fireEvent.change(field(row('Horror')), { target: { value: 'رعب' } });
    fireEvent.click(saveBtn(row('Horror')));
    expect((await screen.findByRole('alert')).textContent).toBe('الاسم: 40 حرفاً على الأكثر');
    next = () => json({ error: { code: 'NOT_FOUND', message: 'هذا التصنيف غير موجود.', details: null } }, 404);
    fireEvent.click(box(row('Horror')));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('هذا التصنيف غير موجود.'));
  });
});
