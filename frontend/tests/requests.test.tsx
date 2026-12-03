// T095 — "اطلب فيلماً أو مسلسلاً" and "طلباتي" (FR-1101, FR-1104), and the owner's page (FR-1103).
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { countOf, errorLines as adminErrors, since, type AdminRequest } from '../src/admin/Requests';
import { routes } from '../src/app/router';
import { addMyRequest, clearDevice, MY_REQUESTS_MAX, myRequests, readDevice, updateDevice } from '../src/device/store';
import { ApiError } from '../src/lib/api';
import { makeQueryClient } from '../src/lib/queryClient';
import { errorText, MATCH_WAIT_MS, sentText, type RequestState } from '../src/pages/Request';
import type { TitleCard } from '../src/lib/types';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const card = (id: string, name: string): TitleCard => ({ id, kind: 'movie', name, year: 2008, rating: null, sectionId: 1, posterTag: null, badges: { lang: null, quality: null, isNew: false, compat: 'direct' }, seasonCount: null, episodeCount: null }) as unknown as TitleCard;
const FILM = 'f'.repeat(32);

let calls: { method: string; url: string; body: unknown }[];
let searchFor: (q: string) => TitleCard[];
let states: RequestState[];
let answer: () => Response;
let admin: { items: AdminRequest[]; counts: Record<string, number> };
let limit: number;

beforeEach(() => {
  clearDevice();
  localStorage.clear();
  calls = [];
  searchFor = () => [];
  states = [];
  answer = () => json({ id: 7, merged: false, status: 'new' }, 201);
  admin = { items: [], counts: { new: 0, in_progress: 0, done: 0, rejected: 0 } };
  limit = 5;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      const u = new URL(url, 'http://x');
      calls.push({ method, url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      if (u.pathname === '/api/search') return json({ q: u.searchParams.get('q'), items: searchFor(u.searchParams.get('q') ?? ''), total: 0, tookMs: 1 });
      if (u.pathname === '/api/requests' && method === 'POST') return answer();
      if (u.pathname === '/api/requests/status') return json({ items: states.filter((s) => (u.searchParams.get('ids') ?? '').split(',').includes(String(s.id))) });
      if (u.pathname === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0 } });
      if (u.pathname === '/api/admin/requests' && method === 'GET') return json(admin);
      if (u.pathname === '/api/admin/settings' && method === 'GET') return json({ values: { 'community.requests_per_day': limit }, meta: {} });
      return json({});
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function open(path: string) {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </QueryClientProvider>,
  );
}
const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const form = () => screen.getByRole('form', { name: 'طلب جديد' });
const posts = () => calls.filter((c) => c.method !== 'GET');

describe('the request page', () => {
  it('what the library has under that name shows while typing (FR-1101)', async () => {
    searchFor = (q) => (q === 'الرسالة' ? [card(FILM, 'الرسالة')] : []);
    open('/request');
    await screen.findByRole('heading', { name: 'اطلب فيلماً أو مسلسلاً' });
    change(within(form()).getByRole('textbox', { name: 'اسم العمل' }), 'الرسالة');
    const found = await screen.findByRole('region', { name: 'موجود في الاستراحة' }, { timeout: MATCH_WAIT_MS + 2000 });
    expect(within(found).getByRole('link').getAttribute('href')).toBe(`/title/${FILM}`);
    // one letter: nothing asked
    change(within(form()).getByRole('textbox', { name: 'اسم العمل' }), 'ر');
    await new Promise((r) => setTimeout(r, MATCH_WAIT_MS + 100));
    expect(calls.filter((c) => c.url.includes('q=%D8%B1&'))).toEqual([]);
    expect(screen.queryByRole('region', { name: 'موجود في الاستراحة' })).toBeNull();
  });

  it('sent: what was written, the number kept on the phone, the form empty again', async () => {
    open('/request');
    await screen.findByRole('form', { name: 'طلب جديد' });
    const send = within(form()).getByRole('button', { name: 'أرسل الطلب' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    change(within(form()).getByRole('textbox', { name: 'اسم العمل' }), '  باب   الحارة ');
    fireEvent.click(within(form()).getByRole('radio', { name: 'مسلسل' }));
    change(within(form()).getByRole('textbox', { name: 'ملاحظة (اختياري)' }), 'الجزء 10');
    fireEvent.click(send);
    expect((await screen.findByRole('status')).textContent).toBe(sentText({ merged: false }));
    expect(posts()).toEqual([{ method: 'POST', url: '/api/requests', body: { title: 'باب الحارة', kind: 'series', note: 'الجزء 10' } }]);
    expect(myRequests()).toEqual([7]);
    expect((within(form()).getByRole('textbox', { name: 'اسم العمل' }) as HTMLInputElement).value).toBe('');
  });

  it('joined someone else\'s request: said so; over the daily limit (id 0): the same words, nothing kept', async () => {
    answer = () => json({ id: 3, merged: true, status: 'in_progress' }, 201);
    open('/request?q=الرسالة');
    await screen.findByRole('form', { name: 'طلب جديد' });
    expect((within(form()).getByRole('textbox', { name: 'اسم العمل' }) as HTMLInputElement).value).toBe('الرسالة');
    fireEvent.click(within(form()).getByRole('button', { name: 'أرسل الطلب' }));
    expect((await screen.findByRole('status')).textContent).toContain('أُضيف طلبك إليه');
    expect(posts()[0]?.body).toEqual({ title: 'الرسالة', kind: 'movie', note: null });
    answer = () => json({ id: 0, merged: false, status: 'new' }, 201);
    change(within(form()).getByRole('textbox', { name: 'اسم العمل' }), 'فيلم آخر');
    fireEvent.click(within(form()).getByRole('button', { name: 'أرسل الطلب' }));
    await waitFor(() => expect(posts()).toHaveLength(2));
    expect((await screen.findByRole('status')).textContent).toBe(sentText({ merged: false }));
    expect(myRequests()).toEqual([3]);
  });

  it('refused: said in Arabic, the text stays', async () => {
    answer = () => json({ error: { code: 'VALIDATION', message: 'تحقق من القيم المدخلة.', details: { title: 'letters or numbers' } } }, 422);
    open('/request');
    await screen.findByRole('form', { name: 'طلب جديد' });
    change(within(form()).getByRole('textbox', { name: 'اسم العمل' }), '!!!');
    fireEvent.click(within(form()).getByRole('button', { name: 'أرسل الطلب' }));
    expect((await screen.findByRole('alert')).textContent).toContain('اكتب اسم العمل');
    expect((within(form()).getByRole('textbox', { name: 'اسم العمل' }) as HTMLInputElement).value).toBe('!!!');
  });

  it('"طلباتي": the newest first, each with its state; a done one with its card and "شاهده الآن"; one the server forgot is left out', async () => {
    addMyRequest(1);
    addMyRequest(2);
    addMyRequest(3);
    states = [
      { id: 1, status: 'done', text: 'الرسالة', kind: 'movie', title: card(FILM, 'الرسالة') },
      { id: 3, status: 'in_progress', text: 'باب الحارة', kind: 'series', title: null },
    ];
    open('/request');
    const list = await screen.findByRole('list', { name: 'طلباتي' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual(['باب الحارة', 'الرسالة']);
    expect(rows[0]?.textContent).toContain('قيد التوفير');
    expect(within(rows[1] as HTMLElement).getByRole('link', { name: 'شاهده الآن' }).getAttribute('href')).toBe(`/title/${FILM}`);
    expect(calls.find((c) => c.url.startsWith('/api/requests/status'))?.url).toBe('/api/requests/status?ids=3%2C2%2C1');
  });

  it('no requests on this phone: no "طلباتي" and no question to the server', async () => {
    open('/request');
    await screen.findByRole('form', { name: 'طلب جديد' });
    expect(screen.queryByRole('heading', { name: 'طلباتي' })).toBeNull();
    expect(calls.some((c) => c.url.startsWith('/api/requests/status'))).toBe(false);
  });

  it('reached from "المزيد" and from a search that found nothing', async () => {
    open('/more');
    expect((await screen.findByRole('link', { name: /اطلب فيلماً أو مسلسلاً/ })).getAttribute('href')).toBe('/request');
    document.body.innerHTML = '';
    open('/search?q=فيلم غريب');
    expect((await screen.findByRole('link', { name: 'اطلبه منا' })).getAttribute('href')).toBe(`/request?q=${encodeURIComponent('فيلم غريب')}`);
  });
});

describe('what the phone keeps', () => {
  it('numbers only, once each, the newest first, 50 at most; 0 never', () => {
    for (let i = 1; i <= MY_REQUESTS_MAX + 3; i++) addMyRequest(i);
    addMyRequest(10);
    addMyRequest(0);
    const mine = myRequests();
    expect(mine).toHaveLength(MY_REQUESTS_MAX);
    expect(mine[0]).toBe(10);
    expect(mine).not.toContain(1);
    expect(readDevice().requests).toHaveLength(MY_REQUESTS_MAX);
    updateDevice((d) => ({ ...d, requests: [5, 'x', -1, 2.5, 5, 6] }));
    expect(myRequests()).toEqual([6, 5]);
    updateDevice((d) => ({ ...d, requests: 'x' }));
    expect(myRequests()).toEqual([]);
  });
  it('messages', () => {
    expect(errorText(new ApiError('VALIDATION', 'x', 422, { note: 'y' }))).toContain('الملاحظة');
    expect(errorText(new Error('x'))).toBe('تعذّر إرسال الطلب، حاول مرة أخرى.');
  });
});

describe('the owner\'s page', () => {
  const req = (id: number, title: string, more: Partial<AdminRequest> = {}): AdminRequest => ({
    id, title, kind: 'movie', status: 'new', votes: 1, notes: [], linkedTitle: null, adminNote: null, merged: [], createdAt: 1, updatedAt: 1, lastVoteAt: Math.floor(Date.now() / 1000) - 7200, ...more,
  });
  const openAdmin = async () => {
    open('/admin/requests');
    await screen.findByRole('heading', { name: 'الطلبات' });
    return screen.findByRole('list', { name: 'الطلبات' });
  };
  const row = (list: HTMLElement, t: string) => within(list).getByRole('listitem', { name: t });

  it('the most asked first with votes, notes and counts; status buttons send the status', async () => {
    admin = { items: [req(2, 'باب الحارة', { votes: 4, notes: [{ text: 'الجزء 10', at: 1 }], merged: [{ id: 5, title: 'باب الحاره' }] }), req(1, 'الرسالة')], counts: { new: 2, in_progress: 1, done: 3, rejected: 0 } };
    const list = await openAdmin();
    expect(within(screen.getByRole('tablist')).getAllByRole('tab').map((t) => t.textContent)).toEqual(['المفتوحة (3)', 'جديد (2)', 'قيد التوفير (1)', 'تم (3)', 'مرفوض (0)', 'الكل (6)']);
    const r = row(list, 'باب الحارة');
    expect(r.textContent).toContain('4');
    expect(r.textContent).toContain('«الجزء 10»');
    expect(r.textContent).toContain('مدموج فيه: باب الحاره');
    expect(r.textContent).toContain('منذ 2 ساعة');
    fireEvent.click(within(r).getByRole('button', { name: 'قيد التوفير' }));
    await waitFor(() => expect(posts().at(-1)).toEqual({ method: 'PUT', url: '/api/admin/requests/2', body: { status: 'in_progress' } }));
    fireEvent.click(within(row(list, 'الرسالة')).getByRole('button', { name: 'مرفوض' }));
    await waitFor(() => expect(posts().at(-1)).toEqual({ method: 'PUT', url: '/api/admin/requests/1', body: { status: 'rejected' } }));
  });

  it('a filter asks for its status; none: said so', async () => {
    open('/admin/requests');
    await screen.findByText('لا طلبات هنا.');
    fireEvent.click(screen.getByRole('tab', { name: /^تم/ }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/admin/requests?status=done')).toBe(true));
  });

  it('"تم": search the library, pick the title: done with it', async () => {
    admin = { items: [req(1, 'الرسالة')], counts: { new: 1, in_progress: 0, done: 0, rejected: 0 } };
    searchFor = (q) => (q === 'الرسالة' ? [card(FILM, 'الرسالة')] : []);
    const list = await openAdmin();
    fireEvent.click(within(row(list, 'الرسالة')).getByRole('button', { name: 'تم…' }));
    const results = await screen.findByRole('list', { name: 'نتائج المكتبة' });
    fireEvent.click(within(results).getByRole('button', { name: 'هذا هو' }));
    await waitFor(() => expect(posts().at(-1)).toEqual({ method: 'PUT', url: '/api/admin/requests/1', body: { status: 'done', linkedTitleId: FILM } }));
    expect((await screen.findByRole('status')).textContent).toContain('«الرسالة» تم: الرسالة.');
  });

  it('merge into another open request; the note is saved; the daily limit', async () => {
    admin = { items: [req(2, 'باب الحارة', { votes: 3 }), req(1, 'باب الحاره ١')], counts: { new: 2, in_progress: 0, done: 0, rejected: 0 } };
    const list = await openAdmin();
    const r = row(list, 'باب الحاره ١');
    change(within(r).getByRole('combobox', { name: 'ادمج «باب الحاره ١» في' }), '2');
    fireEvent.click(within(r).getByRole('button', { name: 'ادمج' }));
    await waitFor(() => expect(posts().at(-1)).toEqual({ method: 'POST', url: '/api/admin/requests/1/merge', body: { into: 2 } }));
    const f = within(row(list, 'باب الحارة')).getByRole('form');
    change(within(f).getByRole('textbox'), ' نبحث عنه ');
    fireEvent.click(within(f).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(posts().at(-1)).toEqual({ method: 'PUT', url: '/api/admin/requests/2', body: { adminNote: 'نبحث عنه' } }));
    const lim = await screen.findByRole('form', { name: 'حد الطلبات اليومي' });
    change(within(lim).getByRole('spinbutton', { name: 'الحد اليومي' }), '8');
    fireEvent.click(within(lim).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(posts().at(-1)).toEqual({ method: 'PUT', url: '/api/admin/settings', body: { changes: { 'community.requests_per_day': 8 } } }));
  });

  it('helpers', () => {
    expect(countOf({ new: 1, in_progress: 2, done: 3, rejected: 4 }, 'open')).toBe(3);
    expect(countOf({ new: 1, in_progress: 2, done: 3, rejected: 4 }, 'all')).toBe(10);
    const now = 1_800_000_000_000;
    expect([since(now / 1000, now), since(now / 1000 - 300, now), since(now / 1000 - 3 * 86400, now)]).toEqual(['الآن', 'منذ 5 دقيقة', 'منذ 3 يوم']);
    expect(adminErrors(new ApiError('VALIDATION', 'x', 422, { status: 'the same title is open in request 4: merge instead' }))).toEqual(['العمل نفسه مفتوح في طلب آخر: ادمجه فيه بدل إعادة الفتح']);
  });
});
