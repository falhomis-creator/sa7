// T113 — Browsing in three levels: the tabs, a tab's sections, a section (owner's decision 2026-12-03).
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { looseSections, sectionsOf, tabLink } from '../src/lib/browse';
import { makeQueryClient } from '../src/lib/queryClient';
import type { SectionsResponse } from '../src/lib/types';

const DATA: SectionsResponse = {
  tabs: [
    { id: 1, name: 'أفلام', icon: 'film', sectionIds: [3, 7] },
    { id: 2, name: 'مسلسلات', icon: 'tv', sectionIds: [5] },
  ],
  sections: [
    { id: 7, name: 'أفلام أجنبية', icon: 'globe', kind: 'movies', tabId: 1, itemCount: 1 },
    { id: 3, name: 'أفلام عربية', icon: null, kind: 'movies', tabId: 1, itemCount: 1244 },
    { id: 5, name: 'مسلسلات عربية', icon: null, kind: 'series', tabId: 2, itemCount: 12 },
    { id: 9, name: 'شيلات', icon: 'music', kind: 'audio', tabId: null, itemCount: 40 },
  ],
};
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
let calls: string[];
let home: unknown;
let section: unknown;

beforeEach(() => {
  calls = [];
  home = { announcements: [], matches: null, trending: null, suggestEnabled: false, tabs: DATA.tabs, rows: [] };
  section = (id: number) => ({ section: { id, name: id === 5 ? 'مسلسلات عربية' : 'أفلام عربية', icon: null, kind: 'movies', tab: id === 5 ? { id: 2, name: 'مسلسلات', sectionCount: 1 } : { id: 1, name: 'أفلام', sectionCount: 2 } }, items: [], total: 0, nextOffset: null });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      calls.push(url);
      const u = new URL(url, 'http://x');
      if (u.pathname === '/api/sections') return json(DATA);
      if (u.pathname === '/api/home') return json(home);
      if (u.pathname.endsWith('/filters')) return json({ genres: [], years: [] });
      const m = /^\/api\/sections\/(\d+)\/items$/.exec(u.pathname);
      if (m) return json((section as (id: number) => unknown)(Number(m[1])));
      return json({ items: [] });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function open(path: string) {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </QueryClientProvider>,
  );
}
const links = (el: HTMLElement) => within(el).getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')]);

describe('level 1: the tabs', () => {
  it('each tab with its sections and titles; a tab of one section opens it at once; sections in no tab under them', async () => {
    open('/browse');
    const tabs = await screen.findByRole('list', { name: 'التبويبات' });
    expect(links(tabs)).toEqual([
      ['أفلامقسمان · 1,245 عملاً', '/tab/1'],
      ['مسلسلاتقسم واحد · 12 عملاً', '/section/5'],
    ]);
    expect(links(screen.getByRole('list', { name: 'أقسام أخرى' }))).toEqual([['شيلات40 عملاً', '/section/9']]);
  });

  it('from "المزيد", and from the top of the home page with no request of its own (SC-001)', async () => {
    open('/more');
    expect((await screen.findByRole('link', { name: /^الأقسام/ })).getAttribute('href')).toBe('/browse');
    document.body.innerHTML = '';
    calls = [];
    open('/');
    const strip = await screen.findByRole('navigation', { name: 'تصفح الأقسام' });
    expect(links(strip)).toEqual([['أفلام', '/tab/1'], ['مسلسلات', '/section/5'], ['كل الأقسام', '/browse']]);
    expect(calls.filter((c) => c.startsWith('/api/sections'))).toEqual([]);
  });

  it('a backend older than T113 (no tabs on the home page): no strip', async () => {
    home = { announcements: [], matches: null, trending: null, suggestEnabled: false, rows: [] };
    open('/');
    await screen.findByText('لا توجد أعمال بعد');
    expect(screen.queryByRole('navigation', { name: 'تصفح الأقسام' })).toBeNull();
  });
});

describe('level 2: a tab', () => {
  it('its sections in the owner\'s order, with their counts; the way back to every tab', async () => {
    open('/tab/1');
    expect(await screen.findByRole('heading', { name: 'أفلام' })).toBeTruthy();
    expect(links(screen.getByRole('list', { name: 'أقسام أفلام' }))).toEqual([
      ['أأفلام عربية1,244 عملاً', '/section/3'],
      ['أفلام أجنبيةعمل واحد', '/section/7'],
    ]);
    expect(links(screen.getByRole('navigation', { name: 'مكانك في الأقسام' }))).toEqual([['الأقسام', '/browse']]);
  });

  it('a tab that is not there', async () => {
    open('/tab/99');
    expect(await screen.findByText('التبويب غير موجود')).toBeTruthy();
  });
});

describe('level 3: a section', () => {
  it('الأقسام ‹ its tab ‹ the section, from the section\'s own answer', async () => {
    open('/section/3');
    const crumbs = await screen.findByRole('navigation', { name: 'مكانك في الأقسام' });
    expect(links(crumbs)).toEqual([['الأقسام', '/browse'], ['أفلام', '/tab/1']]);
    expect(within(crumbs).getByText('أفلام عربية').getAttribute('aria-current')).toBe('page');
    expect(calls.filter((c) => c === '/api/sections')).toEqual([]); // the way back comes with the section's own answer
  });

  it('the only section of its tab: no step for the tab (it would lead here)', async () => {
    open('/section/5');
    const crumbs = await screen.findByRole('navigation', { name: 'مكانك في الأقسام' });
    expect(links(crumbs)).toEqual([['الأقسام', '/browse']]);
  });
});

it('helpers', () => {
  expect(sectionsOf(DATA, DATA.tabs[0] as never).map((s) => s.id)).toEqual([3, 7]);
  expect(looseSections(DATA).map((s) => s.id)).toEqual([9]);
  expect([tabLink(DATA.tabs[0] as never), tabLink(DATA.tabs[1] as never)]).toEqual(['/tab/1', '/section/5']);
});
