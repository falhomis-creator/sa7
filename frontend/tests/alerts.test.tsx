// T097 — What waits for the owner, at the top of every admin page (FR-1203, SC-011).
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { alertsOf, countFor, ME_EVERY_MS, titleWith } from '../src/admin/Alerts';
import type { AdminMe } from '../src/admin/api';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const me = (alerts: Partial<AdminMe['alerts']> = {}, maintenance = false): AdminMe => ({ username: 'fares', maintenance, alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0, ...alerts } });
let current: AdminMe;
let meCalls: number;

beforeEach(() => {
  current = me();
  meCalls = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const u = new URL(url, 'http://x');
      if (u.pathname === '/api/admin/me') return (meCalls++, json(current));
      if (u.pathname === '/api/admin/reports') return json({ items: [], counts: { open: 0, resolved: 0 } });
      if (u.pathname === '/api/admin/requests') return json({ items: [], counts: { new: 0, in_progress: 0, done: 0, rejected: 0 } });
      if (u.pathname === '/api/admin/settings') return json({ values: { 'community.requests_per_day': 5 }, meta: {} });
      return json({ items: [] });
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function open(path = '/admin') {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const header = () => screen.getByRole('banner');
const navLink = (label: string) => within(screen.getByRole('navigation', { name: 'أقسام الإدارة' })).getByRole('link', { name: new RegExp(`^${label}`) });

describe('the raffles in the header (T141.2, ق-11.126)', () => {
  it('a raffle that waits for the draw is as loud as a match without a result: a chip to the raffle\'s tab, the menu\'s number, a line on the overview', async () => {
    current = me({ matches: 1, raffles: 2, raffleSkipped: 1 });
    open();
    const chip = await screen.findByRole('link', { name: 'قرعات أُغلق تسجيلها وتنتظر «اسحب الآن»: 2' });
    expect([chip.textContent, chip.getAttribute('href')]).toEqual(['قرعة تنتظر سحبك: 2', '/admin/cards?tab=raffle']);
    const skipped = screen.getByRole('link', { name: 'قرعات يومية لم تُفتح جولتها: 1' });
    expect([skipped.textContent, skipped.getAttribute('href')]).toEqual(['قرعة يومية لم تُفتح: 1', '/admin/cards?tab=raffle']);
    // the same look as the matches' chip, and right after it
    const match = screen.getByRole('link', { name: /^مباريات بلا نتيجة/ });
    expect(chip.className).toBe(match.className);
    expect(within(header()).getAllByRole('link').map((a) => a.textContent).slice(1, 4)).toEqual(['مباريات تحتاجك: 1', 'قرعة تنتظر سحبك: 2', 'قرعة يومية لم تُفتح: 1']);
    // the menu counts both on the cards' page; the tab's title counts all
    expect(navLink('الكروت المجانية').textContent).toBe('الكروت المجانية3');
    expect(countFor(current, 'cards')).toBe(3);
    expect(countFor(current, 'matches')).toBe(1);
    expect(titleWith('لوحة الإدارة', current)).toBe('(4) لوحة الإدارة');
    const lines = within(await screen.findByRole('list', { name: 'ما ينتظرك' })).getAllByRole('status');
    const waiting = lines.find((li) => li.textContent?.includes('اسحب الآن')) as HTMLElement;
    expect(waiting.textContent).toBe('قرعتان أُغلق تسجيلهما وتنتظران «اسحب الآن». افتح الصفحة');
    expect(within(waiting).getByRole('link', { name: 'افتح الصفحة' }).getAttribute('href')).toBe('/admin/cards?tab=raffle');
    expect(lines.find((li) => li.textContent?.includes('يومية'))?.textContent).toBe('قرعة يومية لم تُفتح جولتها: المخزون أو السقف اليومي أو الفئة، أو جولة سابقة تنتظر سحبك. افتح الصفحة');
  });

  it('nothing waits: no chip, no number; one waiting says it in the singular', async () => {
    current = me({ raffles: 0, raffleSkipped: 0 });
    expect(alertsOf(current)).toEqual([]);
    expect(countFor(current, 'cards')).toBe(0);
    // a backend from before the raffle sends no such counts
    expect(alertsOf(me())).toEqual([]);
    const one = alertsOf(me({ raffles: 1 }));
    expect(one.map((a) => [a.key, a.page, a.query, a.count, a.tone, a.chip])).toEqual([['raffles', 'cards', '?tab=raffle', 1, 'warn', 'قرعة تنتظر سحبك: 1']]);
    expect(one[0]?.line).toBe('قرعة أُغلق تسجيلها وتنتظر «اسحب الآن».');
    expect(alertsOf(me({ raffles: 3, raffleSkipped: 2 })).map((a) => a.line)).toEqual(['3 قرعات أُغلق تسجيلها وتنتظر «اسحب الآن».', 'قرعتان يوميتان لم تُفتح جولتاهما: المخزون أو السقف اليومي أو الفئة، أو جولة سابقة تنتظر سحبك.']);
  });
});

describe('the header, the menu, the overview', () => {
  it('each thing that waits: a chip to its page, its number in the menu, a line on the overview, the total in the tab', async () => {
    current = me({ reports: 3, requests: 12, channelsDown: 1, pendingSections: 2 }, true);
    open();
    await screen.findByRole('link', { name: 'أعمال عليها بلاغات مفتوحة: 3' });
    expect(within(header()).getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')]).slice(1, 6)).toEqual([
      ['الصيانة مفعّلة', '/admin/protection'],
      ['قنوات توقفت: 1', '/admin/channels'],
      ['بلاغات: 3', '/admin/reports'],
      ['طلبات جديدة: 12', '/admin/requests'],
      ['أقسام جديدة: 2', '/admin/sections'],
    ]);
    expect(navLink('البلاغات').textContent).toBe('البلاغات3');
    expect(navLink('الطلبات').textContent).toBe('الطلبات12');
    expect(navLink('الإعلانات').textContent).toBe('الإعلانات');
    // the header's chips and the overview page arrive separately: the list is waited for (it was read at once, and on a slow run it was not there yet)
    const lines = [...(await screen.findByRole('list', { name: 'ما ينتظرك' })).querySelectorAll('li')].map((l) => l.textContent);
    expect(lines).toEqual([
      'قناة مباشرة توقفت ولم تطّلع عليها بعد. افتح الصفحة',
      '3 أعمال عليها بلاغات مفتوحة. افتح الصفحة',
      '12 طلباً جديداً من المشتركين. افتح الصفحة',
      'قسمان جديدان من Jellyfin بانتظار التفعيل. افتح الصفحة',
    ]);
    expect(document.title).toBe('(18) لوحة الإدارة - استراحة نت صح');
  });

  it('nothing waits: no chip, no number, no line, the plain title', async () => {
    open();
    await screen.findByRole('navigation', { name: 'أقسام الإدارة' });
    expect(within(header()).getAllByRole('link').map((a) => a.textContent)).not.toContain('بلاغات: 0');
    expect(screen.queryByRole('list', { name: 'ما ينتظرك' })).toBeNull();
    expect(document.title).toBe('لوحة الإدارة - استراحة نت صح');
  });

  it(`asked again every ${ME_EVERY_MS / 1000} seconds: a report that arrives shows, stands out, is said, and is plain again once its page is opened`, async () => {
    expect(ME_EVERY_MS).toBeLessThanOrEqual(10_000); // SC-011
    vi.useFakeTimers({ shouldAdvanceTime: true });
    current = me({ reports: 1 });
    const router = open('/admin/announcements');
    const chip = await screen.findByRole('link', { name: 'أعمال عليها بلاغات مفتوحة: 1' });
    expect(chip.dataset.fresh).toBeUndefined(); // there when the panel opened: not new
    current = me({ reports: 2, requests: 1 });
    await act(async () => void (await vi.advanceTimersByTimeAsync(ME_EVERY_MS + 100)));
    const fresh = await screen.findByRole('link', { name: 'أعمال عليها بلاغات مفتوحة: 2' });
    expect(fresh.dataset.fresh).toBe('true');
    expect(screen.getByRole('link', { name: 'طلبات جديدة: 1' }).dataset.fresh).toBe('true');
    expect(screen.getByTestId('arrivals').textContent).toBe('وصل بلاغ جديد. وصل طلب جديد.');
    expect(meCalls).toBeGreaterThanOrEqual(2);
    await act(() => router.navigate('/admin/reports'));
    await waitFor(() => expect(screen.getByRole('link', { name: 'أعمال عليها بلاغات مفتوحة: 2' }).dataset.fresh).toBeUndefined());
    expect(screen.getByRole('link', { name: 'طلبات جديدة: 1' }).dataset.fresh).toBe('true');
    expect(screen.getByTestId('arrivals').textContent).toBe('وصل طلب جديد.');
    // back to another page: the report stays seen; one resolved then a new one: equal count, but seen lower first
    await act(() => router.navigate('/admin/announcements'));
    current = me({ reports: 1, requests: 1 });
    await act(async () => void (await vi.advanceTimersByTimeAsync(ME_EVERY_MS + 100)));
    await screen.findByRole('link', { name: 'أعمال عليها بلاغات مفتوحة: 1' });
    current = me({ reports: 2, requests: 1 });
    await act(async () => void (await vi.advanceTimersByTimeAsync(ME_EVERY_MS + 100)));
    expect((await screen.findByRole('link', { name: 'أعمال عليها بلاغات مفتوحة: 2' })).dataset.fresh).toBe('true');
  }, 20_000);
});

describe('the backup is late (T114, ل8)', () => {
  const NOW = Date.parse('2026-12-08T06:00:00Z');
  const late = (b: NonNullable<AdminMe['backup']>) => ({ ...me(), backup: b });
  const text = (b: NonNullable<AdminMe['backup']>) => {
    render(<>{alertsOf(late(b), NOW)[0]?.line}</>);
    return document.body.textContent;
  };

  it('first of all, red, without a page to open: a chip in the header, a line above the statistics, one more in the title', async () => {
    current = { ...me({ reports: 1 }), backup: { lastOkAt: '2026-12-04T02:30:00.000Z', lastRunAt: '2026-12-06T02:30:00.000Z', lastError: 'database backup: the drive F:\\ is not there' } };
    open();
    const chip = await screen.findByLabelText('النسخة الاحتياطية متأخرة: لم تنجح نسخة منذ يومين');
    expect(chip.tagName).toBe('SPAN');
    expect(within(header()).getAllByRole('link').map((a) => a.textContent)).not.toContain('النسخة الاحتياطية متأخرة');
    const items = [...(await screen.findByRole('list', { name: 'ما ينتظرك' })).querySelectorAll('li')];
    expect(items[0]?.getAttribute('role')).toBe('alert');
    expect(items[0]?.querySelector('a')).toBeNull();
    expect(items[0]?.textContent).toContain('آخر محاولة');
    expect(items[1]?.textContent).toContain('افتح الصفحة');
    await waitFor(() => expect(document.title).toBe('(2) لوحة الإدارة - استراحة نت صح'));
    expect(alertsOf(current).map((a) => a.key)).toEqual(['backup', 'reports']);
  });

  it('the last success, how long ago, the last error and where the log is', () => {
    expect(text({ lastOkAt: '2026-12-04T02:30:00.000Z', lastRunAt: '2026-12-07T02:30:00.000Z', lastError: 'database backup: 10.0 MB free on F:\\, 900.0 MB needed' })).toBe(
      'لم تنجح نسخة احتياطية منذ 4 أيام: آخر نسخة ناجحة 2026-12-04 05:30. آخر محاولة (2026-12-07 05:30): database backup: 10.0 MB free on F:\\, 900.0 MB needed. السجل في C:\\Sa7Portal\\logs\\maintenance.',
    );
  });

  it('two days exactly says "يومين"; no error: no line of the last try', () => {
    expect(text({ lastOkAt: '2026-12-06T05:00:00.000Z', lastRunAt: '2026-12-06T05:00:00.000Z', lastError: null })).toMatch(/^لم تنجح نسخة احتياطية منذ يومين: آخر نسخة ناجحة .*\. السجل في /);
    expect(document.body.textContent).not.toContain('آخر محاولة');
  });

  it('ran but never succeeded; never ran; a status nobody can read', () => {
    expect(text({ lastOkAt: null, lastRunAt: '2026-12-07T02:30:00.000Z', lastError: 'database backup: x' })).toMatch(/^لم تنجح أي نسخة احتياطية بعد\. آخر محاولة \(.*\): database backup: x\. السجل في /);
    cleanup();
    expect(text({ lastOkAt: null, lastRunAt: null, lastError: null })).toBe('لا نسخة احتياطية مسجّلة: المهمة Sa7Maintenance لم تعمل بعد. تُسجَّل على السيرفر بـdeploy\\maintenance.ps1 -Install.');
    cleanup();
    expect(text({ lastOkAt: null, lastRunAt: null, lastError: 'upkeep-status.json cannot be read' })).toBe('تعذّرت قراءة حالة النسخ الاحتياطي: upkeep-status.json cannot be read.');
  });

  it('no alert while the backup is recent (backup: null) or from a backend that does not say', () => {
    expect(alertsOf({ ...me(), backup: null })).toEqual([]);
    expect(alertsOf(me())).toEqual([]);
  });
});

describe('helpers', () => {
  it('matches that need the owner (ق-16.14): in words, to their page; none from a backend that does not say', () => {
    expect(alertsOf(me({ matches: 1 })).map((a) => [a.key, a.page, a.count, a.chip, a.line])).toEqual([['matches', 'matches', 1, 'مباريات تحتاجك: 1', 'مباراة تنتظر نتيجتها، أو أعطى المصدر لها نتيجة غير نتيجتك.']]);
    expect(alertsOf(me({ matches: 5 }))[0]?.line).toBe('5 مباريات تنتظر نتائجها، أو أعطى المصدر لها نتيجة غير نتيجتك.');
    expect(countFor(me({ matches: 5 }), 'matches')).toBe(5);
    expect(alertsOf(me({ matches: 0 }))).toEqual([]);
    expect(alertsOf(me())).toEqual([]);
  });

  it('counts in words, the most urgent first', () => {
    expect(alertsOf(me({ requests: 1, reports: 2 })).map((a) => [a.key, a.line])).toEqual([
      ['reports', 'عملان عليهما بلاغات مفتوحة.'],
      ['requests', 'طلب جديد من المشتركين.'],
    ]);
    expect(alertsOf(me({ channelsDown: 11 }))[0]?.line).toBe('11 قناة مباشرة توقفت ولم تطّلع عليها بعد.');
    expect(countFor(me({ requests: 4 }), 'requests')).toBe(4);
    expect(countFor(me({ requests: 4 }), 'blocked')).toBe(0);
    expect(titleWith('ل', me({ reports: 150 }))).toBe('(99+) ل');
  });
});
