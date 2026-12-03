// T120 — The notice inside the portal when a subscriber's request is provided (FR-1104) or his
// report resolved (FR-1203): the numbers kept on the phone, the bar at the top, once.
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { NOTICES_SHOWN, noticesFrom } from '../src/components/ResolvedNotices';
import { ReportSheet } from '../src/components/ReportSheet';
import { addMyReport, addMyRequest, clearDevice, isNoticed, markNoticed, MY_REPORTS_MAX, myReports, NOTICED_MAX, readDevice } from '../src/device/store';
import { makeQueryClient } from '../src/lib/queryClient';
import type { TitleCard } from '../src/lib/types';

vi.unmock('../src/components/ResolvedNotices');

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const card = (n: number, name: string): TitleCard =>
  ({ id: n.toString(16).padStart(32, '0'), kind: 'movie', name, year: 2008, rating: null, sectionId: 1, posterTag: null, badges: { lang: null, quality: null, isNew: false, compat: 'web' }, seasonCount: null, episodeCount: null }) as unknown as TitleCard;
const FILM = card(1, 'الرسالة');
const SERIES = card(2, 'باب الحارة');

type Item = { id: number; status: string; title: TitleCard | null };
let requests: Item[];
let reports: Item[];
let asked: string[];
let fail: boolean;

beforeEach(() => {
  clearDevice();
  localStorage.clear();
  requests = [];
  reports = [];
  asked = [];
  fail = false;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const u = new URL(url, 'http://x');
      const ids = (u.searchParams.get('ids') ?? '').split(',').filter(Boolean).map(Number);
      if (u.pathname === '/api/requests/status' || u.pathname === '/api/reports/status') {
        asked.push(`${u.pathname.split('/')[2]}:${u.searchParams.get('ids')}`);
        if (fail) return json({ error: { code: 'MAINTENANCE', message: 'صيانة', details: null } }, 503);
        return json({ items: (u.pathname === '/api/requests/status' ? requests : reports).filter((x) => ids.includes(x.id)) });
      }
      if (u.pathname === '/api/reports' && init.method === 'POST') return json({ id: 41 }, 201);
      if (u.pathname.startsWith('/api/titles/')) return json({ error: { code: 'NOT_FOUND', message: 'لم نجد هذا العمل.', details: null } }, 404);
      if (u.pathname === '/api/live/channels') return json({ groups: [], channels: [{ id: 3, name: 'beIN 1', groupId: null, logo: null, url: '/live/live1.m3u8', status: 'ok' }] });
      if (u.pathname === '/api/home') return json({ announcements: [], matches: null, trending: null, suggestEnabled: false, tabs: [], rows: [] });
      return json({});
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function open(path = '/') {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const bar = () => screen.findByRole('region', { name: 'إشعارات' });
const reopen = (path = '/') => {
  document.body.innerHTML = '';
  return open(path);
};
const settle = async () => {
  await screen.findByRole('heading', { name: 'الرئيسية' });
  await new Promise((r) => setTimeout(r, 30));
};

describe('what the phone keeps', () => {
  it('its reports\' numbers, newest first, 50 at most; 0 (over the daily limit) is not kept', () => {
    addMyReport(3);
    addMyReport(0);
    addMyReport(7);
    addMyReport(3);
    expect(myReports()).toEqual([3, 7]);
    expect(readDevice().reports).not.toContain(0);
    for (let i = 100; i < 100 + MY_REPORTS_MAX; i++) addMyReport(i);
    expect(myReports()).toHaveLength(MY_REPORTS_MAX);
    expect(myReports()[0]).toBe(100 + MY_REPORTS_MAX - 1);
  });

  it('what it was told, per kind, 100 at most', () => {
    markNoticed('requests', [5]);
    expect([isNoticed('requests', 5), isNoticed('reports', 5)]).toEqual([true, false]);
    markNoticed('reports', Array.from({ length: NOTICED_MAX + 5 }, (_, i) => i + 1));
    expect(isNoticed('reports', 1)).toBe(false);
    expect(isNoticed('reports', NOTICED_MAX + 5)).toBe(true);
    expect(readDevice().noticed).toMatchObject({ requests: [5] });
  });

  it('a report sent from the sheet is kept by its number', async () => {
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <ReportSheet target={{ itemId: FILM.id, name: 'الرسالة' }} onClose={() => undefined} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByLabelText('بدون صوت'));
    fireEvent.click(screen.getByRole('button', { name: 'أرسل البلاغ' }));
    await waitFor(() => expect(myReports()).toEqual([41]));
  });

  it('only provided with a title the subscriber can open', () => {
    expect(noticesFrom('requests', [{ id: 1, status: 'done', title: FILM }, { id: 2, status: 'done', title: null }, { id: 3, status: 'in_progress', title: FILM }, { id: 4, status: 'rejected', title: FILM }]).map((n) => n.id)).toEqual([1]);
    expect(noticesFrom('reports', [{ id: 1, status: 'resolved', title: FILM }, { id: 2, status: 'open', title: FILM }, { id: 3, status: 'resolved', title: null }]).map((n) => n.id)).toEqual([1]);
  });
});

describe('the notice', () => {
  it('nothing kept on the phone: nothing asked', async () => {
    open();
    await settle();
    expect(asked).toEqual([]);
    expect(screen.queryByRole('region', { name: 'إشعارات' })).toBeNull();
  });

  it('a request provided: a clear bar with the title, a button to it, and told once (not on the next visit)', async () => {
    addMyRequest(12);
    addMyRequest(13);
    requests = [{ id: 12, status: 'done', title: FILM }, { id: 13, status: 'in_progress', title: null }];
    const router = open();
    const b = await bar();
    expect(within(b).getByRole('status').textContent).toContain('تم توفير طلبك: الرسالة');
    expect(asked).toEqual(['requests:13,12']);
    expect(isNoticed('requests', 12)).toBe(true);
    expect(isNoticed('requests', 13)).toBe(false);
    fireEvent.click(within(b).getByRole('link', { name: 'شاهده الآن' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/title/${FILM.id}`));
    // followed: the notice has done its work (the frame is still there, the title page under it)
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole('main')).toBeTruthy();
    expect(screen.queryByRole('region', { name: 'إشعارات' })).toBeNull();
    // the next visit: not told again, and 12 is not even asked
    reopen();
    await settle();
    expect(screen.queryByRole('region', { name: 'إشعارات' })).toBeNull();
    expect(asked.at(-1)).toBe('requests:13');
  });

  it('a report resolved: "تم حل المشكلة في", the title\'s page', async () => {
    addMyReport(41);
    reports = [{ id: 41, status: 'resolved', title: SERIES }];
    open();
    const b = await bar();
    expect(within(b).getByRole('status').textContent).toContain('تم حل المشكلة في: باب الحارة');
    expect(within(b).getByRole('link', { name: 'افتحه' }).getAttribute('href')).toBe(`/title/${SERIES.id}`);
    expect(isNoticed('reports', 41)).toBe(true);
  });

  it('not yet: open, in progress, or provided but its title hidden; asked again on the next visit', async () => {
    addMyRequest(12);
    addMyReport(41);
    requests = [{ id: 12, status: 'done', title: null }];
    reports = [{ id: 41, status: 'open', title: null }];
    open();
    await settle();
    await waitFor(() => expect(asked.sort()).toEqual(['reports:41', 'requests:12']));
    expect(screen.queryByRole('region', { name: 'إشعارات' })).toBeNull();
    expect([isNoticed('requests', 12), isNoticed('reports', 41)]).toEqual([false, false]);
    requests = [{ id: 12, status: 'done', title: FILM }];
    reopen();
    expect((await bar()).textContent).toContain('الرسالة');
  });

  it('closed with ✕: gone; it stays while moving through the portal until then', async () => {
    addMyRequest(12);
    requests = [{ id: 12, status: 'done', title: FILM }];
    const router = open();
    await bar();
    await router.navigate('/more');
    expect((await bar()).textContent).toContain('الرسالة');
    fireEvent.click(within(await bar()).getByRole('button', { name: 'إغلاق: تم توفير طلبك: الرسالة' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'إشعارات' })).toBeNull());
  });

  it('on the players it waits, and shows back on the other pages', async () => {
    addMyReport(41);
    reports = [{ id: 41, status: 'resolved', title: SERIES }];
    const router = open('/live/3');
    await waitFor(() => expect(asked).toEqual(['reports:41']));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole('region', { name: 'إشعارات' })).toBeNull();
    await router.navigate('/');
    expect((await bar()).textContent).toContain('باب الحارة');
  });

  it(`${NOTICES_SHOWN} at once, the next after one is closed`, async () => {
    for (const id of [1, 2, 3, 4]) addMyRequest(id);
    requests = [1, 2, 3, 4].map((id) => ({ id, status: 'done', title: card(id, `فيلم ${id}`) }));
    open();
    const b = await bar();
    expect(within(b).getAllByRole('status')).toHaveLength(NOTICES_SHOWN);
    fireEvent.click(within(b).getAllByRole('button')[0] as HTMLElement);
    await waitFor(() => expect(within(b).getAllByRole('status')).toHaveLength(NOTICES_SHOWN));
    expect(b.textContent).toContain('فيلم');
    expect([1, 2, 3, 4].every((id) => isNoticed('requests', id))).toBe(true);
  });

  it('no answer (maintenance): nothing shown, nothing marked, no error', async () => {
    addMyRequest(12);
    requests = [{ id: 12, status: 'done', title: FILM }];
    fail = true;
    open();
    await settle();
    await waitFor(() => expect(asked).toEqual(['requests:12']));
    expect(screen.queryByRole('region', { name: 'إشعارات' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(isNoticed('requests', 12)).toBe(false);
  });
});
