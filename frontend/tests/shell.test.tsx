import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { SEARCH_DELAY_MS } from '../src/app/SearchBox';
import { makeQueryClient } from '../src/lib/queryClient';

function renderAt(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

beforeEach(() => {
  // /api/home answers an empty catalogue; anything else the health answer.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const body = url.startsWith('/api/home') ? { announcements: [], matches: null, trending: null, suggestEnabled: false, rows: [] } : { status: 'ok', build: 'abc1234', time: '' };
      return new Response(JSON.stringify(body), { headers: { 'X-Sa7-Build': 'dev' } });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('layout', () => {
  it('shows the portal name and the five destinations, with the current one marked', async () => {
    renderAt('/more');
    expect(screen.getAllByText('نت صح')[0]).toBeTruthy();
    const bottom = screen.getAllByRole('navigation', { name: 'التنقل الرئيسي' }).at(-1) as HTMLElement;
    const links = bottom.querySelectorAll('a');
    expect([...links].map((a) => a.textContent)).toEqual(['الرئيسية', 'البث', 'البحث', 'مفضلتي', 'المزيد']);
    expect([...links].find((a) => a.getAttribute('aria-current') === 'page')?.textContent).toBe('المزيد');
  });

  it('"More": every line opens a page; the cancelled download centre is not among them (T111)', async () => {
    renderAt('/more');
    const list = (await screen.findByRole('heading', { level: 1, name: 'المزيد' })).nextElementSibling as HTMLElement;
    const lines = [...list.querySelectorAll('li')];
    // T141.3 (ق-11.136): «كروتي» is the first line; ق-04: the watch history after the sections
    expect(lines.map((li) => li.querySelector('a')?.getAttribute('href'))).toEqual(['/my-cards', '/browse', '/history', '/request', '/get-vlc', '/help']);
    expect(lines[0]?.textContent).toBe('كروتيالكروت المجانية التي ربحتها');
    expect(list.textContent).not.toMatch(/مركز التحميل|قريباً/);
  });

  it('home page reaches the backend through the API client, in one request', async () => {
    renderAt('/');
    expect(await screen.findByText('لا توجد أعمال بعد')).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith('/api/home', expect.objectContaining({ method: 'GET' }));
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('home page explains a dropped connection in Arabic and offers to try again', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    renderAt('/');
    expect(await screen.findByText(/تعذّر الاتصال بالاستراحة/, {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole('button', { name: /حاول مرة أخرى/ })).toBeTruthy();
  }, 10_000);

  it('unknown pages say so', () => {
    renderAt('/nowhere');
    expect(screen.getByText('الصفحة غير موجودة')).toBeTruthy();
  });

  // The old library's addresses, as subscribers' phones still ask for them (nginx log, 2026-12-02).
  it.each(['/Default.aspx?AccessStat=Home', '/Default.aspx?NewPath=XFxOQVNhN1xzYTctMDZc', '/default.ASPX', '/Ply/OSPlayer.aspx'])('an address of the old library opens the home page: %s', async (old) => {
    const router = renderAt(old);
    expect(await screen.findByText('لا توجد أعمال بعد')).toBeTruthy();
    expect(screen.queryByText('الصفحة غير موجودة')).toBeNull();
    expect(router.state.location.pathname).toBe('/');
    expect(router.state.location.search).toBe('');
    expect(fetch).toHaveBeenCalledWith('/api/home', expect.anything());
  });

  it('only those: another unknown address with "aspx" in it still says so', () => {
    renderAt('/aspx/notes');
    expect(screen.getByText('الصفحة غير موجودة')).toBeTruthy();
  });
});

describe('search box', () => {
  it('follows typing after a short pause and keeps one history entry', async () => {
    vi.useFakeTimers();
    const router = renderAt('/search');
    const box = screen.getByRole('searchbox', { name: 'ابحث عن فيلم أو مسلسل' });
    fireEvent.change(box, { target: { value: 'كوميد' } });
    fireEvent.change(box, { target: { value: 'كوميديا' } });
    expect(router.state.location.search).toBe('');
    await act(async () => {
      vi.advanceTimersByTime(SEARCH_DELAY_MS);
    });
    expect(decodeURIComponent(router.state.location.search)).toBe('?q=كوميديا');
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('clears with the x button', async () => {
    const router = renderAt('/search?q=abc');
    fireEvent.click(screen.getByRole('button', { name: 'امسح البحث' }));
    expect(router.state.location.search).toBe('');
  });
});
