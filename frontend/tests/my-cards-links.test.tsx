// T141.3 — The ways to «كروتي» (components/MyCardsLinks.tsx; decision ق-11.136): the ticket in the
// top bar of every page, the strip on the home page for a phone that has cards, and the first line
// of «المزيد» with their number. They read the one look of /api/cards/mine; none asks on its own.
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { clearDevice, readDevice } from '../src/device/store';
import type { MyCard } from '../src/lib/myCards';
import { makeQueryClient } from '../src/lib/queryClient';
import type { HomeResponse } from '../src/lib/types';

vi.unmock('../src/components/MyCardsLinks');

const HOME = { announcements: [], matches: null, trending: null, suggestEnabled: false, tabs: [{ id: 1, name: 'أفلام', icon: null, sectionIds: [1, 2] }], rows: [] } as unknown as HomeResponse;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const cards = (n: number): MyCard[] => Array.from({ length: n }, (_, i) => ({ id: i + 1, code: `48217${i}`, method: 'raffle', match: null, raffle: 'قرعة الخميس', wonAt: '2026-12-16T15:00:00Z', seen: true }));

let mine: () => Response;
let asked: { url: string; device: string | null }[];
beforeEach(() => {
  clearDevice();
  localStorage.clear();
  asked = [];
  mine = () => json({ keepDays: 30, items: cards(3) });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url, 'http://x');
      asked.push({ url: u.pathname, device: new Headers(init?.headers).get('X-Sa7-Device') });
      if (u.pathname === '/api/home') return json(HOME);
      if (u.pathname === '/api/cards/mine') return mine();
      if (u.pathname === '/api/cards/treasure') return json({ status: 'hidden' });
      return json({});
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function openAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const header = () => within(screen.getByRole('banner'));
const mineAsked = () => asked.filter((a) => a.url === '/api/cards/mine');

describe('the ticket in the top bar', () => {
  it('on every page, beside the watch history; with the number of this phone\'s cards when it has any; one look for the whole page', async () => {
    openAt('/');
    const link = await header().findByRole('link', { name: 'كروتي: 3 كروت' });
    expect(link.getAttribute('href')).toBe('/my-cards');
    expect(link.textContent).toBe('3');
    expect(link.className).toContain('text-accent');
    // right before «سجل المشاهدة» in the bar's buttons
    const buttons = header().getAllByRole('link').map((a) => a.getAttribute('aria-label')).filter(Boolean);
    expect(buttons.slice(0, 2)).toEqual(['كروتي: 3 كروت', 'سجل المشاهدة']);
    await screen.findByRole('region', { name: 'كروتي' });
    expect(mineAsked()).toHaveLength(1);
    expect(mineAsked()[0]?.device).toBe(readDevice().id);
    cleanup();
    for (const path of ['/more', '/favorites', '/search', '/help']) {
      openAt(path);
      expect((await header().findByRole('link', { name: 'كروتي: 3 كروت' })).getAttribute('href'), path).toBe('/my-cards');
      cleanup();
    }
  });

  it('no card, or no answer: the ticket alone, quiet, still the way to the page', async () => {
    mine = () => json({ keepDays: 30, items: [] });
    openAt('/more');
    await waitFor(() => expect(mineAsked()).toHaveLength(1));
    const link = header().getByRole('link', { name: 'كروتي' });
    expect(link.textContent).toBe('');
    expect(link.className).toContain('text-muted');
    expect(link.className).not.toContain('text-accent');
    fireEvent.click(link);
    expect(await screen.findByRole('heading', { level: 1, name: 'كروتي' })).toBeTruthy();
    // on its page it is marked as the place
    expect(header().getByRole('link', { name: 'كروتي' }).getAttribute('aria-current')).toBe('page');
    expect(header().getByRole('link', { name: 'كروتي' }).className).toContain('text-accent');
    cleanup();
    mine = () => json({ error: { code: 'INTERNAL', message: 'x', details: null } }, 500);
    openAt('/more');
    await waitFor(() => expect(mineAsked().length).toBeGreaterThan(0));
    expect(header().getByRole('link', { name: 'كروتي' }).textContent).toBe('');
  });

  it('the number in words for the screen reader, and «9+» past nine', async () => {
    for (const [n, name, badge] of [[1, 'كروتي: كرت واحد', '1'], [2, 'كروتي: كرتان', '2'], [9, 'كروتي: 9 كروت', '9'], [10, 'كروتي: 10 كروت', '9+'], [12, 'كروتي: 12 كرتاً', '9+']] as const) {
      mine = () => json({ keepDays: 30, items: cards(n) });
      openAt('/more');
      expect((await header().findByRole('link', { name })).textContent, name).toBe(badge);
      cleanup();
    }
  });
});

describe('the strip on the home page', () => {
  it('for a phone that has cards: how many, and «افتح كروتي»; above the offers, under the tabs', async () => {
    const router = openAt('/');
    const strip = await screen.findByRole('region', { name: 'كروتي' });
    expect(strip.textContent).toBe('لديك 3 كروت في «كروتي»افتح كروتي');
    const tabs = screen.getByRole('navigation', { name: 'تصفح الأقسام' });
    expect(tabs.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(strip.parentElement).toBe(tabs.parentElement);
    fireEvent.click(within(strip).getByRole('link', { name: 'افتح كروتي' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'كروتي' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/my-cards');
  });

  it('one card, two: said as they are counted', async () => {
    for (const [n, words] of [[1, 'لديك كرت واحد في «كروتي»'], [2, 'لديك كرتان في «كروتي»'], [11, 'لديك 11 كرتاً في «كروتي»']] as const) {
      mine = () => json({ keepDays: 30, items: cards(n) });
      openAt('/');
      expect(within(await screen.findByRole('region', { name: 'كروتي' })).getByText(words)).toBeTruthy();
      cleanup();
    }
  });

  it('no card, or no answer: no strip', async () => {
    for (const answer of [() => json({ keepDays: 30, items: [] }), () => json({ error: { code: 'INTERNAL', message: 'x', details: null } }, 500)]) {
      mine = answer;
      openAt('/');
      await screen.findByRole('navigation', { name: 'تصفح الأقسام' });
      await waitFor(() => expect(mineAsked().length).toBeGreaterThan(0));
      await new Promise((r) => setTimeout(r, 30));
      expect(screen.queryByRole('region', { name: 'كروتي' })).toBeNull();
      cleanup();
      asked = [];
    }
  });
});

describe('«المزيد»', () => {
  it('«كروتي» is its first line, with the number of this phone\'s cards; with none, what the page is', async () => {
    openAt('/more');
    const list = (await screen.findByRole('heading', { level: 1, name: 'المزيد' })).nextElementSibling as HTMLElement;
    const first = () => list.querySelector('li') as HTMLElement;
    await waitFor(() => expect(first().textContent).toBe('كروتيلديك 3 كروت'));
    expect(first().querySelector('a')?.getAttribute('href')).toBe('/my-cards');
    cleanup();
    mine = () => json({ keepDays: 30, items: cards(1) });
    openAt('/more');
    const one = (await screen.findByRole('heading', { level: 1, name: 'المزيد' })).nextElementSibling as HTMLElement;
    await waitFor(() => expect(one.querySelector('li')?.textContent).toBe('كروتيلديك كرت واحد'));
    cleanup();
    asked = [];
    mine = () => json({ keepDays: 30, items: [] });
    openAt('/more');
    const empty = (await screen.findByRole('heading', { level: 1, name: 'المزيد' })).nextElementSibling as HTMLElement;
    await waitFor(() => expect(mineAsked().length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 30));
    expect(empty.querySelector('li')?.textContent).toBe('كروتيالكروت المجانية التي ربحتها');
  });
});
