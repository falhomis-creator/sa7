// T089 — "المساعدة" and "امسح بياناتي من هذا الجهاز" (FR-506).
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { clearDevice, DEVICE_KEY, favorites, saveProgress, setLastEpisode, setPlayerPref, toggleFavorite } from '../src/device/store';
import { makeQueryClient } from '../src/lib/queryClient';

beforeEach(() => {
  clearDevice();
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ rows: [] }), { headers: { 'X-Sa7-Build': 'dev' } })));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function open(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const HOUR = 3600;
function keepSomething() {
  saveProgress('film1', 'film1', 600, HOUR);
  saveProgress('ep1', 'show', 900, HOUR);
  setLastEpisode('show2', 'ep9');
  toggleFavorite('a');
  toggleFavorite('b');
  toggleFavorite('c');
  setPlayerPref('vlc');
}

describe('the help page', () => {
  it('"المزيد" leads to it; it says what the phone keeps and that clearing the browser loses it', async () => {
    const router = open('/more');
    fireEvent.click(await screen.findByRole('link', { name: /المساعدة/ }));
    expect(router.state.location.pathname).toBe('/help');
    expect(await screen.findByRole('heading', { name: 'المساعدة', level: 1 })).toBeTruthy();
    for (const h of ['كيف تشاهد', 'تثبيت VLC', 'أكمل المشاهدة والمفضلة', 'البث المباشر', 'إن توقف التشغيل', 'امسح بياناتي من هذا الجهاز']) {
      expect(screen.getByRole('heading', { name: h, level: 2 })).toBeTruthy();
    }
    expect(screen.getByText(/مسح بيانات المتصفح أو التصفح الخفي يضيّعه/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'تحميل VLC' }).getAttribute('href')).toBe('/get-vlc');
  });
});

describe('"امسح بياناتي من هذا الجهاز" (FR-506)', () => {
  it('says what is kept; the first tap only asks; "نعم، امسح" clears everything, nothing is asked of the server', async () => {
    keepSomething();
    open('/help');
    // ق-04: the two works being watched are the watch history too, and it is named
    expect(await screen.findByText('محفوظ على هذا الجهاز: عملان في «أكمل المشاهدة»، وعملان في سجل المشاهدة، و3 أعمال في المفضلة.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'امسح بياناتي من هذا الجهاز' }));
    expect(localStorage.getItem(DEVICE_KEY)).not.toBeNull();
    const ask = screen.getByRole('alertdialog', { name: 'تأكيد المسح' });
    expect(ask.textContent).toContain('لا يمكن التراجع');
    const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'نعم، امسح' }));
    expect(localStorage.getItem(DEVICE_KEY)).toBeNull();
    expect(screen.getByRole('status').textContent).toBe('مُسح كل ما كانت البوابة تحفظه على هذا الجهاز.');
    expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls);
  });

  it('"إلغاء" keeps everything', async () => {
    keepSomething();
    open('/help');
    fireEvent.click(await screen.findByRole('button', { name: 'امسح بياناتي من هذا الجهاز' }));
    fireEvent.click(screen.getByRole('button', { name: 'إلغاء' }));
    expect(favorites()).toEqual(['c', 'b', 'a']);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'امسح بياناتي من هذا الجهاز' })).toBeTruthy();
  });

  it('only a preference kept: the button still clears it, without counting works', async () => {
    setPlayerPref('vlc');
    open('/help');
    const button = await screen.findByRole('button', { name: 'امسح بياناتي من هذا الجهاز' });
    expect(screen.queryByText(/محفوظ على هذا الجهاز:/)).toBeNull();
    fireEvent.click(button);
    expect(screen.getByRole('alertdialog').textContent).toContain('يُمسح من هذا الجهاز كل ما حفظته البوابة، ومعه تفضيل VLC');
    fireEvent.click(screen.getByRole('button', { name: 'نعم، امسح' }));
    expect(localStorage.getItem(DEVICE_KEY)).toBeNull();
  });

  it('nothing kept: no button, said as such', async () => {
    open('/help');
    expect(await screen.findByText('لا شيء محفوظ على هذا الجهاز الآن.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'امسح بياناتي من هذا الجهاز' })).toBeNull();
  });

  it('something kept again after clearing (another tab): the button comes back', async () => {
    keepSomething();
    open('/help');
    fireEvent.click(await screen.findByRole('button', { name: 'امسح بياناتي من هذا الجهاز' }));
    fireEvent.click(screen.getByRole('button', { name: 'نعم، امسح' }));
    act(() => void toggleFavorite('z'));
    expect(screen.getByRole('button', { name: 'امسح بياناتي من هذا الجهاز' })).toBeTruthy();
    expect(screen.getByText('محفوظ على هذا الجهاز: عمل واحد في المفضلة.')).toBeTruthy();
  });
});
