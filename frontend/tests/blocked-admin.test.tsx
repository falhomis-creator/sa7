// T074 — The "المحاولات المرفوضة" admin page (FR-208; contract 6.5).
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { REASON, type BlockedData } from '../src/admin/Blocked';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';

const DATA: BlockedData = {
  from: '2026-11-26',
  items: [
    { day: '2026-12-02', ip: '10.9.67.3', reason: 'blocked_agent', count: 1520, firstAt: '2026-12-02T06:00:00.000Z', lastAt: '2026-12-02T08:10:00.000Z', userAgent: 'Internet Download Manager/6.42', samplePath: '/s/…/فيلم.mkv' },
    { day: '2026-12-02', ip: '10.9.12.40', reason: 'ip_mismatch', count: 3, firstAt: '2026-12-02T07:00:00.000Z', lastAt: '2026-12-02T07:05:00.000Z', userAgent: null, samplePath: null },
  ],
  totals: { blocked_agent: 1520, bad_grant: 0, expired: 12, ip_mismatch: 3, maintenance: 0, not_found: 0 },
  addresses: [
    { ip: '10.9.67.3', count: 1520, lastAt: '2026-12-02T08:10:00.000Z', reasons: ['blocked_agent'] },
    { ip: '10.9.12.40', count: 15, lastAt: '2026-12-02T07:05:00.000Z', reasons: ['expired', 'ip_mismatch'] },
  ],
};
let urls: string[];
let data: BlockedData;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
beforeEach(() => {
  urls = [];
  data = structuredClone(DATA);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      urls.push(url);
      if (url === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0 } });
      if (url.startsWith('/api/admin/blocked')) return json(data);
      return json({ error: { code: 'NOT_FOUND', message: 'x', details: null } }, 404);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function open() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/admin/blocked'] })} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { name: 'المحاولات المرفوضة' });
  await screen.findByRole('group', { name: 'السبب' });
}
const blockedUrls = () => urls.filter((u) => u.startsWith('/api/admin/blocked'));

describe('the page', () => {
  it('7 days by default; the reasons with their totals; the addresses refused most; each row in words', async () => {
    await open();
    expect(blockedUrls()[0]).toBe('/api/admin/blocked?days=7');
    const reasons = screen.getByRole('group', { name: 'السبب' });
    expect(within(reasons).getByRole('button', { name: 'الكل (1,535)' }).getAttribute('aria-pressed')).toBe('true');
    expect(within(reasons).getByRole('button', { name: 'برنامج تحميل (1,520)' })).toBeTruthy();
    expect(within(reasons).getByRole('button', { name: 'رابط منتهي (12)' })).toBeTruthy();
    const top = screen.getByRole('region', { name: 'أكثر العناوين رفضاً' });
    expect(within(top).getByText('1,520 مرة')).toBeTruthy();
    expect(within(top).getByText(/رابط منتهي، رابط من جهاز آخر/)).toBeTruthy();
    const table = screen.getByRole('table');
    expect(within(table).getByText('Internet Download Manager/6.42')).toBeTruthy();
    expect(within(table).getByText('/s/…/فيلم.mkv')).toBeTruthy();
    expect(within(table).getByText('بلا User-Agent')).toBeTruthy();
    expect(within(table).getByText('رابط من جهاز آخر')).toBeTruthy();
  });

  it('today or 30 days, and one reason: asked of the server, with what that reason means', async () => {
    await open();
    fireEvent.click(within(screen.getByRole('group', { name: 'المدة' })).getByRole('button', { name: 'اليوم' }));
    await waitFor(() => expect(blockedUrls()).toContain('/api/admin/blocked?days=1'));
    fireEvent.click(screen.getByRole('button', { name: 'برنامج تحميل (1,520)' }));
    await waitFor(() => expect(blockedUrls()).toContain('/api/admin/blocked?days=1&reason=blocked_agent'));
    expect(screen.getByText(REASON.blocked_agent.about, { exact: false })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'تعديل القائمة' }).getAttribute('href')).toBe('/admin/protection');
    fireEvent.click(screen.getByRole('button', { name: 'الكل (1,535)' }));
    await waitFor(() => expect(blockedUrls().at(-1)).toBe('/api/admin/blocked?days=1'));
  });

  it('nothing refused: says so for the days and reason chosen', async () => {
    data = { ...data, items: [], addresses: [], totals: { blocked_agent: 0, bad_grant: 0, expired: 0, ip_mismatch: 0, maintenance: 0, not_found: 0 } };
    await open();
    expect(screen.getByRole('status').textContent).toBe('لا محاولات مرفوضة في آخر 7 أيام.');
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('"refresh now" asks again', async () => {
    await open();
    const n = blockedUrls().length;
    fireEvent.click(screen.getByRole('button', { name: 'تحديث الآن' }));
    await waitFor(() => expect(blockedUrls().length).toBe(n + 1));
  });
});
