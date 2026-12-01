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
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ status: 'ok', build: 'abc1234', time: '' }), { headers: { 'X-Sa7-Build': 'dev' } })));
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

  it('home page reaches the backend through the API client', async () => {
    renderAt('/');
    expect(await screen.findByText('الاستراحة تعمل')).toBeTruthy();
    expect(fetch).toHaveBeenCalledWith('/api/health', expect.objectContaining({ method: 'GET' }));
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
    expect(screen.getByText('البحث عن «كوميديا»')).toBeTruthy();
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('clears with the x button', async () => {
    const router = renderAt('/search?q=abc');
    fireEvent.click(screen.getByRole('button', { name: 'امسح البحث' }));
    expect(router.state.location.search).toBe('');
  });
});
