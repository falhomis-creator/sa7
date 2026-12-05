// Decision ق-01 — The "التحميل" admin page (contract 6.9): who downloads now, the totals, who
// downloaded most, and a download speed for one subscriber.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EVERY_MS, rateText, speedText, untilText, type ClientInfo, type DownloadsData, type LimitInfo } from '../src/admin/Downloads';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';

const MB = 1_048_576;
const GB = 1024 * MB;
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-A155F)';
const limit = (o: Partial<LimitInfo> = {}): LimitInfo => ({ id: 1, rateMbps: 0.5, expiresAt: '2026-12-05T21:00:00.000Z', createdAt: '2026-12-05T10:00:00.000Z', createdBy: 'fares', ...o });
const client = (o: Partial<ClientInfo> = {}): ClientInfo => ({ id: 1, ip: '10.9.67.3', deviceId: 'a1B2c3D4', device: 'android', userAgent: ANDROID, lastAt: '2026-12-05T11:00:00.000Z', limit: null, ...o });
const HEAVY = client();
const QUIET = client({ id: 2, ip: '10.9.12.40', deviceId: 'Zz9_yX-8', device: 'ios', userAgent: 'Mozilla/5.0 (iPhone)' });
const NO_ID = client({ id: 3, ip: '10.9.50.7', deviceId: null, device: 'other', userAgent: 'ADM/14' });

const DATA: DownloadsData = {
  range: 'today',
  from: '2026-12-05',
  generatedAt: '2026-12-05T12:00:00.000Z',
  exact: true,
  connPerClient: 1,
  now: [
    {
      client: HEAVY,
      ip: HEAVY.ip,
      files: [
        { name: 'الرسالة', sizeBytes: 1.5 * GB, rateBps: MB, startedAt: '2026-12-05T11:50:00.000Z' },
        { name: 'باب الحارة - الحلقة 4', sizeBytes: 300 * MB, rateBps: MB, startedAt: '2026-12-05T11:55:00.000Z' },
      ],
      todayBytes: 2.5 * GB,
      estimated: true,
      uncounted: false,
    },
  ],
  totals: { bytes: 5.5 * GB, files: 14, clients: 3 },
  days: [{ day: '2026-12-05', bytes: 5.5 * GB }],
  top: [
    { client: HEAVY, bytes: 3 * GB, files: 9, lastDay: '2026-12-05' },
    { client: QUIET, bytes: 2 * GB, files: 5, lastDay: '2026-12-05' },
    { client: NO_ID, bytes: 512 * MB, files: 0, lastDay: '2026-12-05' },
  ],
  limits: [],
};

interface Call {
  method: string;
  url: string;
  body: unknown;
}
let calls: Call[];
let data: DownloadsData;
let fail: { status: number; body: unknown } | null;
const json = (b: unknown, status = 200) => new Response(b === undefined ? null : JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
/** What the server would say after a limit was set on, or taken off, a device. */
const withLimit = (d: DownloadsData, id: number, l: LimitInfo | null): DownloadsData => {
  const set = (c: ClientInfo | null) => (c && c.id === id ? { ...c, limit: l } : c);
  const all = [...d.now.map((n) => n.client), ...d.top.map((t) => t.client)].filter((c): c is ClientInfo => c !== null);
  const owner = all.find((c) => c.id === id) as ClientInfo;
  return {
    ...d,
    now: d.now.map((n) => ({ ...n, client: set(n.client) })),
    top: d.top.map((t) => ({ ...t, client: set(t.client) as ClientInfo })),
    limits: l ? [{ limit: l, ip: owner.ip, clients: [{ ...owner, limit: l }] }] : [],
  };
};

beforeEach(() => {
  calls = [];
  data = structuredClone(DATA);
  fail = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body });
      if (url === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0, newFolders: 0 } });
      if (url.startsWith('/api/admin/downloads?')) return json({ ...data, range: new URL(url, 'http://x').searchParams.get('range') });
      const m = /^\/api\/admin\/downloads\/clients\/(\d+)\/limit$/.exec(url);
      if (m && fail) return json(fail.body, fail.status);
      if (m && method === 'PUT') {
        const b = body as { rateMbps: number; until: 'today' | 'forever' };
        const l = limit({ id: 7, rateMbps: b.rateMbps, expiresAt: b.until === 'today' ? '2026-12-05T21:00:00.000Z' : null });
        data = withLimit(data, Number(m[1]), l);
        return json({ ...client({ id: Number(m[1]) }), limit: l });
      }
      if (m && method === 'DELETE') {
        data = withLimit(data, Number(m[1]), null);
        return new Response(null, { status: 204, headers: { 'X-Sa7-Build': 'dev' } });
      }
      return json({ error: { code: 'NOT_FOUND', message: 'x', details: null } }, 404);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open(path = '/admin/downloads') {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { name: 'التحميل' });
  await screen.findByRole('region', { name: /^يحمّلون الآن/ });
}
const changes = () => calls.filter((c) => c.method !== 'GET');
const asked = () => calls.filter((c) => c.url.startsWith('/api/admin/downloads?')).map((c) => c.url);
const region = (name: RegExp) => screen.getByRole('region', { name });

describe('the words', () => {
  it('a speed in the panel\'s unit with the same speed in megabits beside it; no cap says so', () => {
    expect(speedText(0.5)).toBe('0.5 ميجابايت/ث (4 ميجابت/ث)');
    expect(speedText(1)).toBe('1 ميجابايت/ث (8 ميجابت/ث)');
    expect(speedText(2.5)).toBe('2.5 ميجابايت/ث (20 ميجابت/ث)');
    expect(speedText(0.1)).toBe('0.1 ميجابايت/ث (0.8 ميجابت/ث)');
    expect(speedText(0)).toBe('بلا حد');
    // what nginx was told for one connection, in bytes a second
    expect(rateText(MB)).toBe('1 ميجابايت/ث (8 ميجابت/ث)');
    expect(rateText(Math.floor(0.2 * MB))).toBe('0.2 ميجابايت/ث (1.6 ميجابت/ث)');
    expect(rateText(102_400)).toBe('0.1 ميجابايت/ث (0.78 ميجابت/ث)');
    expect(rateText(0)).toBe('بلا حد');
  });

  it('how long a limit lasts', () => {
    expect(untilText({ expiresAt: null })).toBe('دائم');
    expect(untilText({ expiresAt: '2026-12-05T21:00:00.000Z' })).toBe('اليوم فقط، حتى منتصف الليل');
  });
});

describe('the page', () => {
  it('who downloads now: the address, the device and the start of its id, the files with their speed, today with the guess said', async () => {
    await open();
    expect(asked()[0]).toBe('/api/admin/downloads?range=today');
    const now = region(/^يحمّلون الآن \(1\)$/);
    const item = within(now).getAllByRole('listitem')[0] as HTMLElement;
    expect(within(item).getByText('10.9.67.3').getAttribute('dir')).toBe('ltr');
    expect(item.textContent).toContain('أندرويد · المعرّف a1B2c3D4');
    expect(item.textContent).toContain('الرسالة · 1.5 جيجابايت · بسرعة 1 ميجابايت/ث (8 ميجابت/ث)');
    expect(item.textContent).toContain('باب الحارة - الحلقة 4 · 300 ميجابايت · بسرعة 1 ميجابايت/ث (8 ميجابت/ث)');
    expect(item.textContent).toContain('حمّل اليوم: 2.5 جيجابايت (تقريبي: فيه تقدير ما يجري الآن)');
    expect(item.textContent).not.toContain('بلا حد سرعة');
    // the whole User-Agent is there for who wants it
    expect(within(item).getByTitle(ANDROID)).toBeTruthy();
  });

  it('the totals of the range and who downloaded most, the most first; files not known are said so', async () => {
    await open();
    const totals = region(/^ما حُمّل اليوم$/);
    expect(totals.textContent).toContain('إجمالي الحجم5.5 جيجابايت');
    expect(totals.textContent).toContain('ملفات مختلفة14');
    expect(totals.textContent).toContain('أجهزة حمّلت3');
    // one day: no list of days
    expect(within(totals).queryByRole('list', { name: 'كل يوم' })).toBeNull();
    const rows = within(region(/^الأكثر تحميلاً اليوم$/)).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getAllByRole('cell').slice(0, 5).map((c) => c.textContent))).toEqual([
      ['1', '10.9.67.3أندرويد · المعرّف a1B2c3D4', '3 جيجابايت', '9 ملفات', '2026-12-05'],
      ['2', '10.9.12.40آيفون · المعرّف Zz9_yX-8', '2 جيجابايت', '5 ملفات', '2026-12-05'],
      ['3', '10.9.50.7جهاز آخر · بلا معرّف (يُعرف بعنوانه)', '512 ميجابايت', 'غير معروفة', '2026-12-05'],
    ]);
    expect(region(/^سرعات خاصة سارية \(0\)$/).textContent).toContain('لا سرعة خاصة لأحد');
  });

  it('7 or 30 days: asked of the server, with each day as a bar against the busiest, the newest first', async () => {
    data.days = [
      { day: '2026-12-03', bytes: GB },
      { day: '2026-12-04', bytes: 0 },
      { day: '2026-12-05', bytes: 4 * GB },
    ];
    await open();
    fireEvent.click(within(screen.getByRole('group', { name: 'المدة' })).getByRole('button', { name: '7 أيام' }));
    await waitFor(() => expect(asked()).toContain('/api/admin/downloads?range=7d'));
    const days = await screen.findByRole('list', { name: 'كل يوم' });
    expect(within(days).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['2026-12-054 جيجابايت', '2026-12-04لا شيء', '2026-12-031 جيجابايت']);
    expect([...days.querySelectorAll<HTMLElement>('span span')].map((b) => b.style.width)).toEqual(['100%', '0%', '25%']);
    await screen.findByRole('region', { name: /^الأكثر تحميلاً في آخر 7 أيام$/ });
    fireEvent.click(screen.getByRole('button', { name: '30 يوماً' }));
    await waitFor(() => expect(asked()).toContain('/api/admin/downloads?range=30d'));
    await screen.findByRole('region', { name: /^ما حُمّل في آخر 30 يوماً$/ });
  });

  it('nobody downloads, nobody downloaded: said, with no empty table', async () => {
    data = { ...data, now: [], top: [], totals: { bytes: 0, files: 0, clients: 0 } };
    await open();
    expect(within(region(/^يحمّلون الآن \(0\)$/)).getByText('لا أحد يحمّل الآن.')).toBeTruthy();
    expect(within(region(/^الأكثر تحميلاً اليوم$/)).getByText('لم يحمّل أحد اليوم.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(region(/^ما حُمّل اليوم$/).textContent).toContain('إجمالي الحجم0');
  });

  it('nginx\'s log not read: said; an address alone has no speed button', async () => {
    data = { ...data, exact: false, now: [{ client: null, ip: '10.9.67.3', files: [], todayBytes: 0, estimated: false, uncounted: false }] };
    await open();
    const now = region(/^يحمّلون الآن \(1\)$/);
    expect(now.textContent).toContain('سجل Nginx غير مقروء الآن');
    const item = within(now).getByRole('listitem');
    expect(item.textContent).toContain('لا يُعرف عنه غير عنوانه');
    expect(item.textContent).toContain('حمّل اليوم: 0');
    expect(within(item).queryByRole('button')).toBeNull();
    expect(within(item).queryByRole('list')).toBeNull(); // no files known: no empty list of them
  });

  it('a download without a cap is not guessed, and a file gone from the library has no name', async () => {
    data.now = [{ client: client({ limit: limit({ rateMbps: 0, expiresAt: null }) }), ip: HEAVY.ip, files: [{ name: null, sizeBytes: null, rateBps: 0, startedAt: '2026-12-05T11:50:00.000Z' }], todayBytes: 700 * MB, estimated: false, uncounted: true }];
    await open();
    const item = within(region(/^يحمّلون الآن/)).getAllByRole('listitem')[0] as HTMLElement;
    expect(item.textContent).toContain('عمل لم يعد في المكتبة · بسرعة بلا حد');
    expect(item.textContent).toContain('حمّل اليوم: 700 ميجابايت · تحميل جارٍ بلا حد سرعة لا يُقدَّر، ويُحسب عند انتهائه');
    expect(item.textContent).not.toContain('تقريبي');
    expect(item.textContent).toContain('سرعته: بلا حد · دائم');
  });

  it('read again every 15 seconds, and when asked', async () => {
    expect(EVERY_MS).toBe(15_000);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open();
    const n = asked().length;
    await act(async () => void (await vi.advanceTimersByTimeAsync(EVERY_MS)));
    expect(asked()).toHaveLength(n + 1);
    fireEvent.click(screen.getByRole('button', { name: 'تحديث الآن' }));
    await waitFor(() => expect(asked()).toHaveLength(n + 2));
  });

  it('in the menu of the panel', async () => {
    await open();
    const nav = within(screen.getByRole('navigation', { name: 'أقسام الإدارة' })).getByRole('link', { name: 'التحميل' });
    expect(nav.getAttribute('href')).toBe('/admin/downloads');
    expect(nav.getAttribute('aria-current')).toBe('page');
  });
});

describe('"تحديد السرعة"', () => {
  const form = (ip = '10.9.67.3') => screen.getByRole('form', { name: `سرعة التحميل لـ${ip}` });
  const openFor = (where: RegExp, ip = '10.9.67.3') => fireEvent.click(within(region(where)).getByRole('button', { name: `تحديد السرعة: ${ip}` }));

  it('opens under the device it was asked for, one form at a time; starts at 0.5 MB/s for today only, with its megabits beside it', async () => {
    await open();
    expect(screen.queryByRole('form')).toBeNull();
    openFor(/^يحمّلون الآن/);
    const f = form();
    expect(region(/^يحمّلون الآن/).contains(f)).toBe(true);
    expect((within(f).getByRole('spinbutton', { name: 'السرعة (ميجابايت/ث)' }) as HTMLInputElement).value).toBe('0.5');
    expect(f.textContent).toContain('= 4 ميجابت/ث');
    expect((within(f).getByRole('radio', { name: 'اليوم فقط' }) as HTMLInputElement).checked).toBe(true);
    expect((within(f).getByRole('radio', { name: 'دائم' }) as HTMLInputElement).checked).toBe(false);
    // no limit yet: nothing to remove
    expect(within(f).queryByRole('button', { name: 'إلغاء القيد' })).toBeNull();
    expect(f.textContent).toContain('تسري من طلبه التالي؛ التحميل الجاري الآن يكمل بسرعته حتى ينتهي أو ينقطع.');
    expect(f.textContent).not.toContain('تُقسم');
    // the same device in the table: its form opens there, and this one closes
    openFor(/^الأكثر تحميلاً/);
    expect(screen.getAllByRole('form')).toHaveLength(1);
    expect(region(/^الأكثر تحميلاً/).contains(form())).toBe(true);
    // pressed again: closed; and "إغلاق" closes too
    openFor(/^الأكثر تحميلاً/);
    expect(screen.queryByRole('form')).toBeNull();
    openFor(/^الأكثر تحميلاً/, '10.9.12.40');
    fireEvent.click(within(form('10.9.12.40')).getByRole('button', { name: 'إغلاق' }));
    expect(screen.queryByRole('form')).toBeNull();
    expect(changes()).toEqual([]);
  });

  it('the megabits follow what is typed; several downloads at a time are said to share the speed', async () => {
    data.connPerClient = 3;
    await open();
    openFor(/^يحمّلون الآن/);
    const input = within(form()).getByRole('spinbutton');
    fireEvent.change(input, { target: { value: '2.5' } });
    expect(form().textContent).toContain('= 20 ميجابت/ث');
    fireEvent.change(input, { target: { value: '0' } });
    expect(form().textContent).toContain('بلا حد: أسرع ما تعطيه الشبكة');
    fireEvent.change(input, { target: { value: '0.05' } });
    expect(form().textContent).toContain('قيمة غير صالحة');
    expect(form().textContent).toContain('المسموح 3 تحميلات في وقت واحد، فالسرعة تُقسم عليها: هي للمشترك كله لا لكل تحميل.');
  });

  it('saves the speed for today from the table of who downloaded most: asked of the server, said, and shown on the device', async () => {
    await open();
    openFor(/^الأكثر تحميلاً/, '10.9.12.40');
    fireEvent.change(within(form('10.9.12.40')).getByRole('spinbutton'), { target: { value: '0.2' } });
    fireEvent.click(within(form('10.9.12.40')).getByRole('button', { name: 'حفظ السرعة' }));
    await waitFor(() => expect(changes()).toEqual([{ method: 'PUT', url: '/api/admin/downloads/clients/2/limit', body: { rateMbps: 0.2, until: 'today' } }]));
    expect((await screen.findByRole('status')).textContent).toBe('حُفظت سرعة 10.9.12.40: 0.2 ميجابايت/ث (1.6 ميجابت/ث)، اليوم فقط. تسري من طلبه التالي.');
    expect(screen.queryByRole('form')).toBeNull();
    // the page is read again: the device carries its speed, and the limit is listed
    const limits = await screen.findByRole('region', { name: /^سرعات خاصة سارية \(1\)$/ });
    expect(limits.textContent).toContain('0.2 ميجابايت/ث (1.6 ميجابت/ث)اليوم فقط، حتى منتصف الليل');
    expect(limits.textContent).toContain('وُضعت 2026-12-05 13:00 بيد fares');
    expect(limits.textContent).toContain('10.9.12.40آيفون · المعرّف Zz9_yX-8');
    const row = within(region(/^الأكثر تحميلاً/)).getAllByRole('row')[2] as HTMLElement;
    expect(row.textContent).toContain('سرعته: 0.2 ميجابايت/ث (1.6 ميجابت/ث) · اليوم فقط، حتى منتصف الليل');
  });

  it('"دائم", and a speed above the policy: sent as chosen', async () => {
    await open();
    openFor(/^يحمّلون الآن/);
    fireEvent.change(within(form()).getByRole('spinbutton'), { target: { value: '12' } });
    fireEvent.click(within(form()).getByRole('radio', { name: 'دائم' }));
    fireEvent.click(within(form()).getByRole('button', { name: 'حفظ السرعة' }));
    await waitFor(() => expect(changes()[0]?.body).toEqual({ rateMbps: 12, until: 'forever' }));
    expect((await screen.findByRole('status')).textContent).toBe('حُفظت سرعة 10.9.67.3: 12 ميجابايت/ث (96 ميجابت/ث)، دائماً. تسري من طلبه التالي.');
  });

  it('a device that has a limit: the form starts from it, and "إلغاء القيد" takes it off', async () => {
    data = withLimit(data, 1, limit({ rateMbps: 2, expiresAt: null }));
    await open();
    openFor(/^سرعات خاصة سارية/);
    const f = form();
    expect((within(f).getByRole('spinbutton') as HTMLInputElement).value).toBe('2');
    expect((within(f).getByRole('radio', { name: 'دائم' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(f).getByRole('button', { name: 'إلغاء القيد' }));
    await waitFor(() => expect(changes()).toEqual([{ method: 'DELETE', url: '/api/admin/downloads/clients/1/limit', body: undefined }]));
    expect((await screen.findByRole('status')).textContent).toBe('أُلغيت السرعة الخاصة لـ10.9.67.3: عاد إلى السياسة العامة من طلبه التالي.');
    await screen.findByRole('region', { name: /^سرعات خاصة سارية \(0\)$/ });
  });

  it('a limit for today opens on "اليوم فقط"; a removal the server refuses is said, and the limit stays', async () => {
    data = withLimit(data, 1, limit({ rateMbps: 2 }));
    await open();
    openFor(/^سرعات خاصة سارية/);
    expect((within(form()).getByRole('radio', { name: 'اليوم فقط' }) as HTMLInputElement).checked).toBe(true);
    expect((within(form()).getByRole('radio', { name: 'دائم' }) as HTMLInputElement).checked).toBe(false);
    fail = { status: 404, body: { error: { code: 'NOT_FOUND', message: 'لم نجد هذا الجهاز.', details: null } } };
    fireEvent.click(within(form()).getByRole('button', { name: 'إلغاء القيد' }));
    await waitFor(() => expect(within(form()).getByRole('alert').textContent).toBe('لم نجد هذا الجهاز.'));
    expect(screen.queryByRole('status')).toBeNull();
    region(/^سرعات خاصة سارية \(1\)$/);
  });

  it('a value that is not a speed is not sent, and says what is; what the server refuses is said in its words', async () => {
    await open();
    openFor(/^يحمّلون الآن/);
    for (const bad of ['', '0.05', '101', '-1', '0.25']) {
      fireEvent.change(within(form()).getByRole('spinbutton'), { target: { value: bad } });
      fireEvent.submit(form());
      expect(within(form()).getByRole('alert').textContent, bad).toBe('السرعة من 0.1 إلى 100 ميجابايت/ث بخطوات 0.1، أو 0 لرفع الحد عنه.');
    }
    expect(changes()).toEqual([]);
    fail = { status: 404, body: { error: { code: 'NOT_FOUND', message: 'لم نجد هذا الجهاز.', details: null } } };
    fireEvent.change(within(form()).getByRole('spinbutton'), { target: { value: '1' } });
    fireEvent.submit(form());
    await waitFor(() => expect(within(form()).getByRole('alert').textContent).toBe('لم نجد هذا الجهاز.'));
    // the form stays open with what was typed
    expect((within(form()).getByRole('spinbutton') as HTMLInputElement).value).toBe('1');
  });
});
