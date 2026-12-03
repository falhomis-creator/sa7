// T094 — Announcements: the bar on the subscribers' pages (FR-1301, FR-1302) and the owner's page.
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorLines, fromLocalInput, toLocalInput, type AdminAnnouncement } from '../src/admin/Announcements';
import { routes } from '../src/app/router';
import { onPlayer, type Announcement } from '../src/components/AnnouncementBar';
import { clearDevice, dismissAnnouncement, DISMISSED_MAX, isDismissed, readDevice, updateDevice } from '../src/device/store';
import { ApiError } from '../src/lib/api';
import { makeQueryClient } from '../src/lib/queryClient';

vi.unmock('../src/components/AnnouncementBar');

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
let live: Announcement[];
let admin: AdminAnnouncement[];
let calls: { method: string; url: string; body: unknown }[];
let next: (() => Response) | null;
let annCalls: number;

beforeEach(() => {
  clearDevice();
  localStorage.clear();
  calls = [];
  next = null;
  annCalls = 0;
  live = [];
  admin = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      if (url === '/api/announcements') return (annCalls++, json({ items: live }));
      if (url === '/api/live/channels') return json({ groups: [], channels: [{ id: 7, name: 'قناة', groupId: null, logo: null, url: '/live/live1.m3u8', status: 'ok' }] });
      if (url === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0 } });
      if (method === 'GET' && url === '/api/admin/announcements') return json({ items: admin });
      if (method !== 'GET') {
        calls.push({ method, url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
        return next?.() ?? json({}, method === 'DELETE' ? 200 : 200);
      }
      return json({ rows: [] });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function open(path = '/') {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </QueryClientProvider>,
  );
}
const ann = (id: number, kind: Announcement['kind'], text: string, more: Partial<Announcement> = {}): Announcement => ({ id, kind, text, link: null, version: 1000 + id, dismissible: kind !== 'maintenance', ...more });
const bar = () => screen.findByRole('region', { name: 'إعلانات' });

describe('the bar on the subscribers\' pages', () => {
  it('in the owner\'s order, each with its kind; maintenance has no ✕', async () => {
    live = [ann(3, 'maintenance', 'صيانة الليلة من 2 إلى 4'), ann(1, 'offer', 'عرض الأسبوع'), ann(2, 'news', 'مسلسل جديد')];
    open();
    const b = await bar();
    expect([...b.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['صيانة الليلة من 2 إلى 4', 'عرض الأسبوع', 'مسلسل جديد']);
    expect(within(b).getByRole('alert').textContent).toContain('صيانة');
    // the badge beside the text: news is shown as «تنويه» (owner, 2026-12-03)
    expect([...b.querySelectorAll('span')].map((s) => s.textContent).filter((x) => ['صيانة', 'عرض', 'تنويه', 'خبر'].includes(x ?? ''))).toEqual(['صيانة', 'عرض', 'تنويه']);
    expect(within(b).getAllByRole('button').map((x) => x.getAttribute('aria-label'))).toEqual(['إغلاق: عرض الأسبوع', 'إغلاق: مسلسل جديد']);
  });

  it('closed on this phone: gone, and still gone on the next visit; an edited text shows again', async () => {
    live = [ann(1, 'offer', 'عرض الأسبوع'), ann(2, 'news', 'مسلسل جديد')];
    open();
    fireEvent.click(within(await bar()).getByRole('button', { name: 'إغلاق: عرض الأسبوع' }));
    await waitFor(() => expect(screen.queryByText('عرض الأسبوع')).toBeNull());
    expect(readDevice().dismissed).toEqual({ 1: 1001 });
    document.body.innerHTML = '';
    open();
    await screen.findByText('مسلسل جديد');
    expect(screen.queryByText('عرض الأسبوع')).toBeNull();
    // the owner changed it: a new version
    live = [ann(1, 'offer', 'عرض الأسبوع (مُحدَّث)', { version: 2000 })];
    document.body.innerHTML = '';
    open();
    expect(await screen.findByText('عرض الأسبوع (مُحدَّث)')).toBeTruthy();
  });

  it('a maintenance notice stays even if the phone says it was closed', async () => {
    updateDevice((d) => ({ ...d, dismissed: { 5: 1005 } }));
    live = [ann(5, 'maintenance', 'صيانة الليلة')];
    open();
    expect(await screen.findByText('صيانة الليلة')).toBeTruthy();
  });

  it('a page of the portal opens in place; an outside address in a new tab', async () => {
    live = [ann(1, 'news', 'أ', { link: '/live' }), ann(2, 'offer', 'ب', { link: 'https://example.com/x' })];
    open();
    const links = within(await bar()).getAllByRole('link', { name: 'التفاصيل' });
    expect(links[0]?.getAttribute('href')).toBe('/live');
    expect(links[0]?.hasAttribute('target')).toBe(false);
    expect(links[1]?.getAttribute('href')).toBe('https://example.com/x');
    expect(links[1]?.getAttribute('target')).toBe('_blank');
    expect(links[1]?.getAttribute('rel')).toBe('noopener noreferrer');
  });

  it('on the players only a maintenance notice shows', async () => {
    live = [ann(1, 'offer', 'عرض الأسبوع'), ann(2, 'maintenance', 'صيانة الليلة')];
    open('/live/7');
    await screen.findByText('صيانة الليلة');
    expect(screen.getAllByText('قناة').length).toBeGreaterThan(0); // the player page itself is there
    expect(screen.queryByText('عرض الأسبوع')).toBeNull();
    expect([onPlayer('/watch/abc'), onPlayer('/live/2'), onPlayer('/live'), onPlayer('/title/abc')]).toEqual([true, true, false, false]);
  });

  it('nothing on: no bar; the server not answering: no bar and no error', async () => {
    open();
    await waitFor(() => expect(annCalls).toBe(1));
    expect(screen.queryByRole('region', { name: 'إعلانات' })).toBeNull();
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { code: 'INTERNAL', message: 'x' } }, 500)));
    document.body.innerHTML = '';
    open();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('region', { name: 'إعلانات' })).toBeNull();
  });
});

describe('what the phone keeps', () => {
  it('one version per announcement, the oldest forgotten past the limit, nonsense passed over', () => {
    for (let i = 1; i <= DISMISSED_MAX + 5; i++) dismissAnnouncement(i, 100 + i);
    const kept = readDevice().dismissed as Record<string, number>;
    expect(Object.keys(kept)).toHaveLength(DISMISSED_MAX);
    expect(isDismissed(1, 101)).toBe(false);
    expect(isDismissed(DISMISSED_MAX + 5, 100 + DISMISSED_MAX + 5)).toBe(true);
    expect(isDismissed(DISMISSED_MAX + 5, 1)).toBe(false);
    updateDevice((d) => ({ ...d, dismissed: { x: 1, 7: 'a', 8: 9 } }));
    expect([isDismissed(7, 0), isDismissed(8, 9)]).toEqual([false, true]);
    updateDevice((d) => ({ ...d, dismissed: [1, 2] }));
    expect(isDismissed(1, 2)).toBe(false);
  });
});

describe('the owner\'s page', () => {
  const a = (id: number, text: string, more: Partial<AdminAnnouncement> = {}): AdminAnnouncement => ({
    id, kind: 'news', text, link: null, startsAt: 1_796_083_200, endsAt: null, active: true, sortOrder: id, state: 'live', updatedAt: 1_796_083_200, ...more,
  });
  const openAdmin = async () => {
    open('/admin/announcements');
    await screen.findByRole('heading', { name: 'الإعلانات' });
    await screen.findByRole('form', { name: 'إعلان جديد' });
  };
  const form = () => screen.getByRole('form', { name: 'إعلان جديد' });
  const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

  it('a new one, from now: only what was written is sent', async () => {
    await openAdmin();
    const f = form();
    const add = within(f).getByRole('button', { name: 'إضافة' });
    expect((add as HTMLButtonElement).disabled).toBe(true);
    // «تنويه» on the page, news to the server
    expect([...(within(f).getByRole('combobox', { name: 'نوع الإعلان' }) as HTMLSelectElement).options].map((o) => [o.value, o.textContent])).toEqual([['offer', 'عرض'], ['news', 'تنويه'], ['maintenance', 'صيانة (لا يُغلق)']]);
    change(within(f).getByRole('combobox', { name: 'نوع الإعلان' }), 'offer');
    change(within(f).getByRole('textbox', { name: 'نص الإعلان' }), '  عرض الأسبوع  ');
    change(within(f).getByRole('textbox', { name: 'الرابط (اختياري)' }), '/title/abc');
    fireEvent.click(add);
    await screen.findByText('أُضيف الإعلان.');
    expect(calls).toEqual([{ method: 'POST', url: '/api/admin/announcements', body: { kind: 'offer', text: 'عرض الأسبوع', link: '/title/abc', endsAt: null } }]);
  });

  it('with a start and an end, in this computer\'s time', async () => {
    await openAdmin();
    const f = form();
    change(within(f).getByRole('textbox', { name: 'نص الإعلان' }), 'مباراة الليلة');
    change(within(f).getByLabelText('يبدأ'), '2026-12-05T20:00');
    change(within(f).getByLabelText('ينتهي'), '2026-12-05T23:30');
    fireEvent.click(within(f).getByRole('button', { name: 'إضافة' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toEqual({ kind: 'news', text: 'مباراة الليلة', link: null, startsAt: new Date(2026, 11, 5, 20, 0).getTime() / 1000, endsAt: new Date(2026, 11, 5, 23, 30).getTime() / 1000 });
  });

  it('too long: said before sending', async () => {
    await openAdmin();
    change(within(form()).getByRole('textbox', { name: 'نص الإعلان' }), 'x'.repeat(301));
    expect((within(form()).getByRole('button', { name: 'إضافة' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(form()).getByText('301 / 300').className).toContain('text-danger');
  });

  it('the list: states, order, switch off, edit sends only what changed, delete asks first', async () => {
    admin = [a(1, 'أول'), a(2, 'ثانٍ', { state: 'scheduled', startsAt: 1_796_100_000 }), a(3, 'ثالث', { active: false, state: 'off', link: '/live' })];
    await openAdmin();
    const list = screen.getByRole('list', { name: 'الإعلانات' });
    const row = (t: string) => within(list).getByRole('listitem', { name: t });
    expect(within(row('أول')).getByText('ظاهر الآن')).toBeTruthy();
    expect(within(row('ثانٍ')).getByText('مجدول')).toBeTruthy();
    expect(within(row('ثالث')).getByText('موقوف')).toBeTruthy();
    expect((within(row('أول')).getByRole('button', { name: 'تقديم: أول' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(within(row('ثالث')).getByRole('button', { name: 'تقديم: ثالث' }));
    await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'PUT', url: '/api/admin/announcements/order', body: { ids: [1, 3, 2] } }));
    fireEvent.click(within(row('أول')).getByRole('button', { name: 'إيقاف' }));
    await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'PUT', url: '/api/admin/announcements/1', body: { active: false } }));

    // opened and saved untouched: nothing sent
    const n = calls.length;
    fireEvent.click(within(row('ثالث')).getByRole('button', { name: 'تعديل' }));
    fireEvent.click(within(row('ثالث')).getByRole('button', { name: 'حفظ' }));
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toHaveLength(n);
    fireEvent.click(within(row('ثالث')).getByRole('button', { name: 'تعديل' }));
    const edit = within(row('ثالث')).getByRole('form', { name: 'تعديل الإعلان' });
    change(within(edit).getByRole('textbox', { name: 'نص الإعلان' }), 'ثالث مُعدَّل');
    change(within(edit).getByRole('textbox', { name: 'الرابط (اختياري)' }), '');
    fireEvent.click(within(edit).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'PUT', url: '/api/admin/announcements/3', body: { text: 'ثالث مُعدَّل', link: null } }));

    fireEvent.click(within(row('ثانٍ')).getByRole('button', { name: 'حذف: ثانٍ' }));
    expect(calls.at(-1)?.method).toBe('PUT');
    fireEvent.click(within(row('ثانٍ')).getByRole('button', { name: 'تأكيد الحذف' }));
    await waitFor(() => expect(calls.at(-1)).toEqual({ method: 'DELETE', url: '/api/admin/announcements/2', body: undefined }));
  });

  it('more than three on: the owner is told which do not reach the phones', async () => {
    admin = [a(1, 'أ'), a(2, 'ب'), a(3, 'ج'), a(4, 'د')];
    await openAdmin();
    expect(screen.getByRole('note').textContent).toContain('إعلان ظاهر لا يصل إلى الجوالات');
  });

  it('the server\'s refusals, in Arabic, every one', async () => {
    await openAdmin();
    next = () => json({ error: { code: 'VALIDATION', message: 'تحقق من القيم المدخلة.', details: { link: 'a page of the portal (starting with /) or an http address', endsAt: 'after the start' } } }, 422);
    change(within(form()).getByRole('textbox', { name: 'نص الإعلان' }), 'x');
    fireEvent.click(within(form()).getByRole('button', { name: 'إضافة' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('الرابط: صفحة من البوابة تبدأ بـ / أو رابط يبدأ بـ http:// أو https://');
    expect(alert.textContent).toContain('النهاية: النهاية بعد البداية');
  });

  it('helpers', () => {
    const s = new Date(2026, 11, 3, 9, 5).getTime() / 1000;
    expect(toLocalInput(s)).toBe('2026-12-03T09:05');
    expect(fromLocalInput('2026-12-03T09:05')).toBe(s);
    expect([fromLocalInput(''), fromLocalInput('غدا')]).toEqual([null, null]);
    expect(errorLines(new Error('x'))).toEqual(['حدث خطأ، حاول مرة أخرى.']);
    expect(errorLines(new ApiError('VALIDATION', 'رسالة'))).toEqual(['رسالة']);
  });
});
