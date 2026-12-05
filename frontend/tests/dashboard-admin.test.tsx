// T113 — "الإحصاءات", the first page of /admin (FR-009; contract 6.7, decisions ن1–ن8).
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { STATS_EVERY_MS, type Stats } from '../src/admin/Dashboard';
import { ADMIN_PAGES } from '../src/admin/nav';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';

// the real page, not the stand-in of tests/setup.ts
vi.unmock('../src/admin/Dashboard');

const DATA: Stats = {
  range: 'today',
  from: '2026-12-04',
  generatedAt: '2026-12-04T09:15:02.000Z',
  now: { playing: 12, downloading: 1, exact: true },
  viewers: { titles: 64, live: 30, all: 80 },
  devices: { android: 52, ios: 20, desktop: 7, other: 1 },
  routes: { a: 40, b: 9, c: 21 },
  routesByDevice: { android: { a: 30, b: 5, c: 18 }, ios: { a: 9, b: 4, c: 2 }, desktop: { a: 1, b: 0, c: 1 }, other: { a: 0, b: 0, c: 0 } },
  topIncompatible: [
    { id: 'a'.repeat(32), name: 'باب الحارة', sectionName: 'المسلسلات', compat: 'vlc', devices: 9, viaVlc: 6 },
    { id: 'b'.repeat(32), name: 'Inception', sectionName: null, compat: 'remux', devices: 2, viaVlc: 0 },
  ],
  live: [
    { channelId: 2, name: 'قناة 2', devices: 18 },
    { channelId: 9, name: null, devices: 1 },
  ],
  connRejected: { known: true, stream: 14, download: 3, addresses: [{ ip: '10.9.67.3', count: 11 }, { ip: '10.9.1.3', count: 1 }] },
};
const ME = { username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0 } };
let urls: string[];
let data: Stats;
let me: typeof ME;
let statsStatus = 200;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
beforeEach(() => {
  urls = [];
  data = structuredClone(DATA);
  me = structuredClone(ME);
  statsStatus = 200;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      if (url === '/api/admin/me') return json(me);
      if (url.startsWith('/api/admin/stats')) return statsStatus === 200 ? json(data) : json({ error: { code: 'INTERNAL', message: 'x', details: null } }, statsStatus);
      return json({ error: { code: 'NOT_FOUND', message: 'x', details: null } }, 404);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open(at = '/admin') {
  const router = createMemoryRouter(routes, { initialEntries: [at] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { name: 'الإحصاءات' });
  await screen.findByRole('heading', { name: 'الآن' });
  return router;
}
const statsUrls = () => urls.filter((u) => u.startsWith('/api/admin/stats'));
const region = (name: string) => screen.getByRole('region', { name });

describe('the first page of /admin (ن7)', () => {
  it('/admin opens the statistics, first in the menu, today unless asked', async () => {
    const router = await open();
    expect(router.state.location.pathname).toBe('/admin/stats');
    expect(ADMIN_PAGES[0]).toMatchObject({ path: 'stats', label: 'الإحصاءات' });
    const nav = screen.getByRole('navigation', { name: 'أقسام الإدارة' });
    expect(within(nav).getAllByRole('link')[0]?.textContent).toBe('الإحصاءات');
    expect(statsUrls()).toEqual(['/api/admin/stats?range=today']);
    expect(screen.getByRole('button', { name: 'اليوم' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('what waits (T097) is above the numbers', async () => {
    me.alerts.pendingSections = 8;
    await open();
    const waits = await screen.findByRole('list', { name: 'ما ينتظرك' });
    expect(waits.textContent).toContain('8 أقسام جديدة');
    expect(waits.compareDocumentPosition(region('الآن')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('the numbers', () => {
  it('now: playing and downloading, and live is said not to be counted at this moment (ن1, ن2)', async () => {
    await open();
    const now = region('الآن');
    expect(within(now).getByText('يشغّلون الآن').parentElement?.textContent).toContain('12');
    expect(within(now).getByText('يحمّلون الآن').parentElement?.textContent).toContain('1');
    expect(now.textContent).toContain('البث المباشر لا يُعدّ لحظياً');
    expect(now.textContent).not.toContain('سجل Nginx غير مقروء');
    expect(screen.getByText('آخر تحديث 12:15:02')).toBeTruthy(); // Yemen time
  });

  it('"now" points to the downloads page: who downloads, how much, and a speed for one subscriber (decision ق-01)', async () => {
    await open();
    const link = within(region('الآن')).getByRole('link', { name: 'صفحة التحميل' });
    expect(link.getAttribute('href')).toBe('/admin/downloads');
  });

  it('without the log: the warning on "now" and on the refusals', async () => {
    data.now.exact = false;
    data.connRejected = { known: false, stream: 0, download: 0, addresses: [] };
    await open();
    expect(region('الآن').textContent).toContain('سجل Nginx غير مقروء الآن، فالعدد من طلبات آخر دقيقتين وحدها');
    expect(region('الاتصالات الزائدة المرفوضة').textContent).toContain('عدد المرفوض غير معروف');
  });

  it('viewers of the range, devices and routes in devices, with the routes of each kind of device', async () => {
    await open();
    expect(region('المشاهدون اليوم').textContent).toContain('80');
    const dev = screen.getByRole('list', { name: 'الأجهزة' });
    expect([...dev.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['أندرويد52 جهازاً', 'آيفون20 جهازاً', 'حاسوب7 أجهزة', 'جهاز آخرجهاز واحد']);
    const rt = screen.getByRole('list', { name: 'مسارات التشغيل' });
    expect([...rt.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['داخل البوابة مباشرة40 جهازاً', 'داخل البوابة بتحويل خفيف9 أجهزة', 'VLC21 جهازاً']);
    // the longest bar is the largest number
    const bars = [...rt.querySelectorAll<HTMLElement>('[aria-hidden="true"] > div')].map((b) => b.style.width);
    expect(bars).toEqual(['100%', '22.5%', '52.5%']);
    const table = screen.getByRole('table', { name: 'مسارات التشغيل لكل نوع جهاز' });
    // a kind of device with no viewing has no row
    expect([...table.querySelectorAll('tbody tr')].map((tr) => tr.textContent)).toEqual(['أندرويد30518', 'آيفون942', 'حاسوب101']);
  });

  it('the works not playing in every browser: name, section, what they need, devices, of them in VLC (ن5)', async () => {
    await open();
    const rows = [...region('الأكثر مشاهدة من الملفات غير المتوافقة').querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent));
    expect(rows).toEqual([
      ['باب الحارة', 'المسلسلات', 'يحتاج VLC', '9 أجهزة', '6'],
      ['Inception', '—', 'تحويل خفيف', 'جهازان', '0'],
    ]);
  });

  it('live channels, a deleted one named so; the refusals with the addresses refused most and a link to the limits (ن6)', async () => {
    await open();
    const live = screen.getByRole('list', { name: 'مشاهدو القنوات' });
    expect([...live.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['قناة 218 جهازاً', 'قناة محذوفةجهاز واحد']);
    const rej = region('الاتصالات الزائدة المرفوضة');
    expect(within(rej).getByText('عند المشاهدة').parentElement?.textContent).toContain('14');
    expect(within(rej).getByText('عند التحميل').parentElement?.textContent).toContain('3');
    expect([...within(rej).getByRole('list', { name: 'أكثر العناوين رفضاً' }).querySelectorAll('li')].map((li) => li.textContent)).toEqual(['10.9.67.311 مرة', '10.9.1.3مرة واحدة']);
    expect(within(rej).getByRole('link', { name: 'الحماية والسرعة' }).getAttribute('href')).toBe('/admin/protection');
  });

  it('nothing in the range: plain sentences, not empty tables', async () => {
    data = { ...data, range: '7d', topIncompatible: [], live: [], connRejected: { known: true, stream: 0, download: 0, addresses: [] }, routesByDevice: { android: { a: 0, b: 0, c: 0 }, ios: { a: 0, b: 0, c: 0 }, desktop: { a: 0, b: 0, c: 0 }, other: { a: 0, b: 0, c: 0 } } };
    await open();
    fireEvent.click(screen.getByRole('button', { name: '7 أيام' }));
    await waitFor(() => expect(screen.getByRole('button', { name: '7 أيام' }).getAttribute('aria-pressed')).toBe('true'));
    expect(await screen.findByText('لم يُشاهَد عمل غير متوافق في آخر 7 أيام.')).toBeTruthy();
    expect(screen.getByText('لم تُفتح قناة في آخر 7 أيام.')).toBeTruthy();
    expect(screen.getByText('لم يُرفض اتصال في آخر 7 أيام.')).toBeTruthy();
    expect(screen.queryByRole('table', { name: 'مسارات التشغيل لكل نوع جهاز' })).toBeNull();
    expect(screen.getByRole('heading', { name: 'المشاهدون في آخر 7 أيام' })).toBeTruthy();
  });
});

describe('asking', () => {
  it('a range asks its own numbers; "تحديث الآن" asks again', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: '30 يوماً' }));
    await waitFor(() => expect(statsUrls()).toContain('/api/admin/stats?range=30d'));
    const n = statsUrls().length;
    fireEvent.click(screen.getByRole('button', { name: 'تحديث الآن' }));
    await waitFor(() => expect(statsUrls().length).toBe(n + 1));
    expect(statsUrls().at(-1)).toBe('/api/admin/stats?range=30d');
  });

  it(`asked again every ${STATS_EVERY_MS / 1000} seconds`, async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open();
    const n = statsUrls().length;
    await act(() => vi.advanceTimersByTimeAsync(STATS_EVERY_MS + 100));
    await waitFor(() => expect(statsUrls().length).toBeGreaterThan(n));
  });

  it('the backend failing: the usual error with "try again"', async () => {
    statsStatus = 500;
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/admin'] })} />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: 'الإحصاءات' });
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'الآن' })).toBeNull();
  });
});
