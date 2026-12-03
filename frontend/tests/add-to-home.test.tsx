// T092 — "أضف للشاشة الرئيسية" (FR-701 to FR-703; story 6).
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { FROM_VISIT, READ_DAYS, SNOOZE_DAYS, wayFor } from '../src/components/AddToHome';
import { clearDevice, countVisit, forgetVisitCounted, homeCardSnoozedUntil, readDevice, visits } from '../src/device/store';
import { makeQueryClient } from '../src/lib/queryClient';
import type { Caps } from '../src/lib/types';

let caps: Caps;
vi.mock('../src/player/capabilities', () => ({ browserCaps: () => caps }));
const BASE = { containers: ['mp4'], video: ['h264'], audio: ['aac'], hls: 'mse' as const };
const ANDROID = { ...BASE, device: 'android' } as Caps;
const IPHONE = { ...BASE, hls: 'native', device: 'ios' } as Caps;
const NOW = 1_764_000_000_000;
const DAY = 86_400_000;

let standalone: boolean;
beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW });
  clearDevice();
  localStorage.clear();
  sessionStorage.clear();
  forgetVisitCounted();
  caps = ANDROID;
  standalone = false;
  vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(display-mode: standalone)' && standalone, media: q, addEventListener: () => undefined, removeEventListener: () => undefined }));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ rows: [] }), { headers: { 'X-Sa7-Build': 'dev' } })));
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete (navigator as { standalone?: boolean }).standalone;
});

/** A new visit: a new tab (the session is new) opening the portal. */
function visit(path = '/') {
  sessionStorage.clear();
  forgetVisitCounted();
  document.body.innerHTML = '';
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </QueryClientProvider>,
  );
}
const card = () => screen.queryByRole('region', { name: 'أضف للشاشة الرئيسية' });

describe('counting visits', () => {
  it('once per tab: reloading the page is the same visit', () => {
    countVisit();
    countVisit();
    expect(visits()).toBe(1);
    forgetVisitCounted(); // a reload: the page starts again, the tab's session stays
    countVisit();
    expect(visits()).toBe(1);
    sessionStorage.clear();
    forgetVisitCounted();
    countVisit();
    expect(visits()).toBe(2);
  });

  it('no session storage (some private modes): each page load is a visit, but only once', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(function (this: Storage, k: string) {
      if (this === sessionStorage) throw new DOMException('no', 'SecurityError');
      return Object.prototype.hasOwnProperty.call(this, k) ? (this as unknown as Record<string, string>)[k] ?? null : null;
    });
    countVisit();
    countVisit();
    vi.restoreAllMocks();
    expect(visits()).toBe(1);
  });

  it('a visit that lands on any page counts', async () => {
    visit('/title/x');
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(visits()).toBe(1);
  });
});

describe('the card on the home page', () => {
  it(`not on the first visit; from visit ${FROM_VISIT} on a phone`, async () => {
    visit();
    await screen.findByRole('heading', { name: 'الرئيسية' });
    expect(card()).toBeNull();
    visit();
    expect(await screen.findByRole('region', { name: 'أضف للشاشة الرئيسية' })).toBeTruthy();
    expect(screen.getByText('أضف «نت صح» إلى شاشتك الرئيسية')).toBeTruthy();
  });

  it('"كيف؟" on Android: the two steps of the browser menu, and that the icon opens the browser', async () => {
    visit();
    visit();
    fireEvent.click(await screen.findByRole('button', { name: 'كيف؟' }));
    const sheet = screen.getByRole('dialog', { name: 'أضف للشاشة الرئيسية' });
    const steps = within(sheet).getByRole('list', { name: 'خطوات الأندرويد' });
    expect(within(steps).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '1اضغط زر القائمة (النقاط الثلاث) أعلى الشاشة.',
      '2اختر إضافة إلى الشاشة الرئيسية ثم إضافة. تُفتح البوابة من أيقونتها في المتصفح.',
    ]);
  });

  it('"كيف؟" on an iPhone: share, then add; it opens full screen', async () => {
    caps = IPHONE;
    visit();
    visit();
    fireEvent.click(await screen.findByRole('button', { name: 'كيف؟' }));
    const steps = screen.getByRole('list', { name: 'خطوات الآيفون' });
    expect(steps.textContent).toContain('المشاركة');
    expect(steps.textContent).toContain('بملء الشاشة');
  });

  it(`"ليس الآن" puts it away for ${SNOOZE_DAYS} days, then it comes back`, async () => {
    visit();
    visit();
    fireEvent.click(await screen.findByRole('button', { name: 'ليس الآن' }));
    expect(card()).toBeNull();
    expect(homeCardSnoozedUntil()).toBe(NOW / 1000 + SNOOZE_DAYS * 86_400);
    vi.setSystemTime(NOW + (SNOOZE_DAYS - 1) * DAY);
    visit();
    await screen.findByRole('heading', { name: 'الرئيسية' });
    expect(card()).toBeNull();
    vi.setSystemTime(NOW + SNOOZE_DAYS * DAY + 1000);
    visit();
    expect(await screen.findByRole('region', { name: 'أضف للشاشة الرئيسية' })).toBeTruthy();
  });

  it(`having read the steps ("تمّ", a tap outside, or Escape) puts it away for ${READ_DAYS} days`, async () => {
    for (const leave of ['تمّ', 'outside', 'Escape'] as const) {
      clearDevice();
      visit();
      visit();
      fireEvent.click(await screen.findByRole('button', { name: 'كيف؟' }));
      const sheet = screen.getByRole('dialog');
      if (leave === 'تمّ') fireEvent.click(within(sheet).getByRole('button', { name: 'تمّ' }));
      else if (leave === 'outside') fireEvent.click(sheet.parentElement as HTMLElement);
      else fireEvent.keyDown(sheet, { key: 'Escape' });
      expect(screen.queryByRole('dialog'), leave).toBeNull();
      expect(card(), leave).toBeNull();
      expect(homeCardSnoozedUntil(), leave).toBe(Math.floor(Date.now() / 1000) + READ_DAYS * 86_400);
    }
  });

  it('a tap inside the steps does not close them', async () => {
    visit();
    visit();
    fireEvent.click(await screen.findByRole('button', { name: 'كيف؟' }));
    fireEvent.click(screen.getByRole('list', { name: 'خطوات الأندرويد' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('not when the portal is opened from its icon (iPhone full screen, or display-mode standalone)', async () => {
    caps = IPHONE;
    Object.defineProperty(navigator, 'standalone', { configurable: true, value: true });
    visit();
    visit();
    await screen.findByRole('heading', { name: 'الرئيسية' });
    expect(card()).toBeNull();
    delete (navigator as { standalone?: boolean }).standalone;
    standalone = true;
    visit();
    await screen.findByRole('heading', { name: 'الرئيسية' });
    expect(card()).toBeNull();
  });

  it('not on a computer', async () => {
    caps = { ...BASE, device: 'desktop' } as Caps;
    visit();
    visit();
    await screen.findByRole('heading', { name: 'الرئيسية' });
    expect(card()).toBeNull();
  });

  it('"امسح بياناتي" forgets the visits and the snooze with the rest', () => {
    countVisit();
    expect(readDevice()).toMatchObject({ visits: 1 });
    clearDevice();
    expect([visits(), homeCardSnoozedUntil()]).toEqual([0, 0]);
  });
});

describe('which steps', () => {
  it.each([
    ['ios', 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_3_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.3 Mobile/15E148 Safari/604.1', 'ios'],
    ['ios', 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/120.0 Mobile/15E148 Safari/604.1', 'ios-other'],
    ['android', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Mobile Safari/537.36', 'android'],
    ['android', 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/31.0 Chrome/148.0.0.0 Mobile Safari/537.36', 'samsung'],
    ['desktop', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', null],
    ['other', 'Mozilla/5.0 (SMART-TV; Tizen)', null],
  ] as const)('%s, %s', (device, ua, way) => {
    expect(wayFor(device, ua)).toBe(way);
  });

  it('Samsung\'s browser: its own menu, at the bottom', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (Linux; Android 10; K) SamsungBrowser/31.0 Chrome/148.0.0.0 Mobile Safari/537.36');
    visit();
    visit();
    fireEvent.click(await screen.findByRole('button', { name: 'كيف؟' }));
    expect(screen.getByRole('list', { name: 'خطوات الأندرويد' }).textContent).toContain('إضافة صفحة إلى');
  });

  it('Chrome on an iPhone: Safari first', async () => {
    caps = IPHONE;
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) CriOS/120.0 Mobile/15E148 Safari/604.1');
    visit();
    visit();
    fireEvent.click(await screen.findByRole('button', { name: 'كيف؟' }));
    expect(screen.getByText(/افتح البوابة في Safari أولاً/)).toBeTruthy();
  });
});

describe('the help page', () => {
  it('always has the steps for both, whatever the phone', async () => {
    caps = { ...BASE, device: 'desktop' } as Caps;
    visit('/help');
    expect(await screen.findByRole('heading', { name: 'أضف «نت صح» إلى شاشتك الرئيسية' })).toBeTruthy();
    expect(screen.getByRole('list', { name: 'خطوات الآيفون' })).toBeTruthy();
    expect(screen.getByRole('list', { name: 'خطوات الأندرويد' })).toBeTruthy();
  });
});
