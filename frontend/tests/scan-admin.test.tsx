// T073 — The "تحديث المكتبة" admin page (FR-1603; contract 6.3).
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { duration, type ScanState } from '../src/admin/Scan';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';

const IDLE: ScanState = {
  running: null,
  last: { scanAt: '2026-12-02T05:00:00.000Z', syncAt: '2026-12-02T07:45:00.000Z', fullSyncAt: '2026-12-02T01:00:00.000Z', status: 'ok', message: null },
  runs: [
    { runId: 9, kind: 'full', sectionId: null, section: null, source: 'admin', startedAt: '2026-12-02T05:10:00.000Z', finishedAt: '2026-12-02T05:13:20.000Z', status: 'ok', progress: 100, seen: 7491, changed: 12, removed: 1, message: null },
    { runId: 8, kind: 'jf_scan', sectionId: 1, section: 'الأفلام العربية', source: 'admin', startedAt: '2026-12-02T05:00:00.000Z', finishedAt: '2026-12-02T05:09:00.000Z', status: 'failed', progress: 54, seen: 0, changed: 0, removed: 0, message: 'the scan stopped without finishing (Jellyfin restarted?)' },
  ],
};
const SECTIONS = {
  tabs: [],
  sections: [
    { id: 1, jfName: 'الأفلام العربية', displayName: null, status: 'active', itemCount: 1200, lastSyncedAt: '2026-12-02T07:45:00.000Z' },
    { id: 2, jfName: 'Foreign', displayName: 'الأفلام الأجنبية', status: 'pending', itemCount: 66, lastSyncedAt: null },
    { id: 3, jfName: 'قديمة', displayName: null, status: 'gone', itemCount: 0, lastSyncedAt: null },
  ],
};

let scan: ScanState;
let calls: { url: string; method: string; body: unknown; admin: string | undefined }[];
let refuse: { status: number; code: string; message: string } | null;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });

beforeEach(() => {
  scan = structuredClone(IDLE);
  calls = [];
  refuse = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      calls.push({ url, method, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined, admin: (init.headers as Record<string, string>)['X-Sa7-Admin'] });
      if (url === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 1 } });
      if (url === '/api/admin/sections') return json(SECTIONS);
      if (url === '/api/admin/scan' && method === 'GET') return json(scan);
      if (method === 'POST') {
        if (refuse) return json({ error: { code: refuse.code, message: refuse.message, details: null } }, refuse.status);
        scan = { ...scan, running: { runId: 10, kind: url.endsWith('/sync') ? 'incremental' : 'jf_scan', phase: url.endsWith('/sync') ? 'sync' : 'scan', sectionId: null, progress: 0, startedAt: '2026-12-02T08:00:00.000Z' } };
        return json({ runId: 10 }, 202);
      }
      return json({ error: { code: 'NOT_FOUND', message: 'x', details: null } }, 404);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/admin/scan'] })} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { name: 'تحديث المكتبة' });
}
const posts = () => calls.filter((c) => c.method === 'POST');
const btn = (name: string | RegExp) => screen.getByRole('button', { name }) as HTMLButtonElement;

describe('nothing running', () => {
  it('says when each last ran; the buttons are on; each library but those gone can be scanned', async () => {
    await open();
    const s = screen.getByRole('status');
    expect(s.textContent).toContain('لا شيء يعمل الآن');
    expect(s.textContent).toContain('آخر فحص:');
    expect(btn('فحص كل المكتبات الآن').disabled).toBe(false);
    await screen.findByRole('button', { name: 'فحص الأفلام العربية' });
    expect(screen.getByRole('button', { name: 'فحص الأفلام الأجنبية' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'فحص قديمة' })).toBeNull();
  });

  it('the last runs: kind, where from, how long, the counts, a failure\'s reason', async () => {
    await open();
    const table = screen.getByRole('table');
    expect(within(table).getByText('مزامنة كاملة')).toBeTruthy();
    expect(within(table).getByText('3 د 20 ث')).toBeTruthy();
    expect(within(table).getByText(/7491 عملاً، 12 تغيّر، 1 حُذف/)).toBeTruthy();
    expect(within(table).getByText('فشل')).toBeTruthy();
    expect(within(table).getByText('the scan stopped without finishing (Jellyfin restarted?)')).toBeTruthy();
    expect(within(table).getAllByText('من اللوحة')).toHaveLength(2);
  });
});

describe('asking', () => {
  it('every library: POST {} with X-Sa7-Admin, then the progress shows and the buttons wait', async () => {
    await open();
    fireEvent.click(btn('فحص كل المكتبات الآن'));
    expect(await screen.findByText('Jellyfin يفحص الملفات: كل المكتبات')).toBeTruthy();
    expect(posts()).toEqual([{ url: '/api/admin/scan', method: 'POST', body: {}, admin: '1' }]);
    expect(btn('فحص كل المكتبات الآن').disabled).toBe(true);
    expect(btn('مزامنة سريعة').disabled).toBe(true);
  });

  it('one library: POST { sectionId }', async () => {
    await open();
    fireEvent.click(await screen.findByRole('button', { name: 'فحص الأفلام الأجنبية' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body).toEqual({ sectionId: 2 });
  });

  it('sync only: quick = {}, full = { full: true }', async () => {
    await open();
    fireEvent.click(btn('مزامنة كاملة'));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]).toMatchObject({ url: '/api/admin/sync', body: { full: true } });
  });

  it('a refusal (Jellyfin busy, no admin key...) shows the server\'s words', async () => {
    refuse = { status: 409, code: 'CONFLICT', message: 'Jellyfin يفحص المكتبات الآن (48%)، بدأه غير هذه اللوحة. انتظر انتهاءه.' };
    await open();
    fireEvent.click(btn('فحص كل المكتبات الآن'));
    expect((await screen.findByRole('alert')).textContent).toContain('بدأه غير هذه اللوحة');
  });
});

describe('while running', () => {
  it('the progress bar, the library\'s name, the phase; asked again every 3 seconds; when it ends the libraries are read again', async () => {
    scan.running = { runId: 10, kind: 'jf_scan', phase: 'scan', sectionId: 1, progress: 54.4, startedAt: '2026-12-02T08:00:00.000Z' };
    await open();
    expect(screen.getByText('Jellyfin يفحص الملفات: الأفلام العربية')).toBeTruthy();
    const bar = screen.getByRole('progressbar', { name: 'التقدم' });
    expect(bar.getAttribute('aria-valuenow')).toBe('54');
    const before = calls.filter((c) => c.url === '/api/admin/scan').length;
    scan.running = { ...scan.running, kind: 'section', phase: 'sync', progress: 80 };
    await waitFor(() => expect(screen.getByText('مزامنة الفهرس (مزامنة قسم): الأفلام العربية')).toBeTruthy(), { timeout: 5000 });
    expect(calls.filter((c) => c.url === '/api/admin/scan').length).toBeGreaterThan(before);
    const sectionsBefore = calls.filter((c) => c.url === '/api/admin/sections').length;
    scan.running = null;
    await waitFor(() => expect(screen.getByText(/لا شيء يعمل الآن/)).toBeTruthy(), { timeout: 5000 });
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/admin/sections').length).toBeGreaterThan(sectionsBefore));
  }, 15_000);
});

it('duration', () => {
  expect([
    duration('2026-12-02T08:00:00Z', '2026-12-02T08:00:42Z'),
    duration('2026-12-02T08:00:00Z', '2026-12-02T08:03:20Z'),
    duration('2026-12-02T08:00:00Z', '2026-12-02T12:05:00Z'),
    duration(null, '2026-12-02T08:00:00Z'),
  ]).toEqual(['42 ث', '3 د 20 ث', '4 س 5 د', '']);
});
