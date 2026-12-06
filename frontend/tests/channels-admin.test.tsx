// T079 — The "القنوات المباشرة" admin page (FR-1403; contract 6.7).
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ago, errorLines, freeFiles, moveId, type AdminChannel, type ChannelsData } from '../src/admin/Channels';
import { routes } from '../src/app/router';
import { ApiError } from '../src/lib/api';
import { makeQueryClient } from '../src/lib/queryClient';

const ch = (id: number, name: string, source: string, more: Partial<AdminChannel> = {}): AdminChannel => ({
  id, name, groupId: 1, logo: null, url: `/live/${source}`, status: 'unknown', sourceType: 'local', source, visible: true, sortOrder: id, checkedAt: null, ...more,
});
const DATA: ChannelsData = {
  liveDir: { path: 'C:\\media\\live', exists: true, files: ['live1.m3u8', 'live2.m3u8', 'live3.m3u8'] },
  groups: [
    { id: 1, name: 'رياضة', sortOrder: 1, channels: 2 },
    { id: 2, name: 'أخبار', sortOrder: 2, channels: 0 },
  ],
  channels: [ch(1, 'beIN 1', 'live1.m3u8', { status: 'ok' }), ch(2, 'beIN 2', 'live2.m3u8', { status: 'stalled', visible: false, logo: '/live-logos/2.png?v=5' })],
};

interface Call {
  method: string;
  url: string;
  body: unknown;
  headers: Record<string, string>;
}
let calls: Call[];
let data: ChannelsData;
/** alerts.channelsDown of /api/admin/me, and how many times the header asked for it. */
let down = 0;
let meCalls = 0;
/** The answer to the next change; by default a plain 200. */
let next: (c: Call) => Response | null;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const refuse = (details: Record<string, string>, status = 422, code = 'VALIDATION') => json({ error: { code, message: 'تحقق من القيم المدخلة.', details } }, status);

beforeEach(() => {
  calls = [];
  down = 0;
  meCalls = 0;
  data = structuredClone(DATA);
  next = () => null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      if (url === '/api/admin/me') return (meCalls++, json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: down, pendingSections: 0 } }));
      if (method === 'GET' && url === '/api/admin/channels') return json(data);
      const c: Call = { method, url, body: typeof init.body === 'string' ? JSON.parse(init.body) : init.body, headers: init.headers as Record<string, string> };
      calls.push(c);
      return next(c) ?? json({});
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function open() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/admin/channels'] })} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { name: 'القنوات المباشرة' });
  await screen.findByRole('form', { name: 'إضافة قناة' });
}
const row = (name: string) => within(screen.getByRole('list', { name: 'القنوات' })).getByRole('listitem', { name });
const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

describe('the page', () => {
  it('the folder, each channel with its group, source and state, and a hidden one marked', async () => {
    await open();
    expect(screen.getByText('فيه 3 ملف قائمة يصلح قناة.')).toBeTruthy();
    expect((screen.getByLabelText('مسار مجلد البث') as HTMLInputElement).value).toBe('C:\\media\\live');
    const a = row('beIN 1');
    expect(within(a).getByText('تعمل')).toBeTruthy();
    expect(within(a).getByText('live1.m3u8')).toBeTruthy();
    expect(within(a).getByText('بلا شعار')).toBeTruthy();
    const b = row('beIN 2');
    expect(within(b).getByText('متوقفة')).toBeTruthy();
    expect(within(b).getByText('(مخفية)')).toBeTruthy();
    expect(b.querySelector('img')?.getAttribute('src')).toBe('/live-logos/2.png?v=5');
    expect(within(b).getByRole('button', { name: 'إظهار' })).toBeTruthy();
  });

  it('a folder that is not on the server is said in red, and no file is offered', async () => {
    data.liveDir = { path: 'D:\\nowhere', exists: false, files: [] };
    await open();
    expect(screen.getByText(/هذا المجلد غير موجود على السيرفر/)).toBeTruthy();
    expect(within(screen.getByRole('form', { name: 'إضافة قناة' })).getByRole('option', { name: 'لا ملفات غير مستعملة' })).toBeTruthy();
  });

  it('no channels yet: says how to start', async () => {
    data.channels = [];
    await open();
    expect(screen.getByText(/لا قنوات بعد/)).toBeTruthy();
  });
});

describe('adding', () => {
  it('only the files no channel uses are offered; the request carries name, group, kind and file', async () => {
    await open();
    const form = screen.getByRole('form', { name: 'إضافة قناة' });
    const files = within(form).getByLabelText('ملف القائمة');
    expect(within(files).getAllByRole('option').map((o) => o.textContent)).toEqual(['اختر الملف', 'live3.m3u8']);
    const submit = within(form).getByRole('button', { name: 'إضافة' }) as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    change(within(form).getByLabelText('اسم القناة'), ' الجزيرة ');
    change(within(form).getByLabelText('مجموعة القناة الجديدة'), '2');
    change(files, 'live3.m3u8');
    fireEvent.click(submit);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/admin/channels', body: { name: 'الجزيرة', groupId: 2, sourceType: 'local', source: 'live3.m3u8' } });
    expect(calls[0]?.headers['X-Sa7-Admin']).toBe('1');
    expect(await screen.findByText('أُضيفت «الجزيرة».')).toBeTruthy();
  });

  it('an outside address is typed; the refusal of the server is shown in Arabic', async () => {
    next = () => refuse({ source: 'an address with a user name or password in it is shown to every subscriber: not accepted' });
    await open();
    const form = screen.getByRole('form', { name: 'إضافة قناة' });
    change(within(form).getByLabelText('اسم القناة'), 'خارجية');
    change(within(form).getByLabelText('نوع المصدر'), 'url');
    change(within(form).getByLabelText('رابط القناة'), 'http://u:p@host/a.m3u8');
    fireEvent.click(within(form).getByRole('button', { name: 'إضافة' }));
    expect((await screen.findByRole('alert')).textContent).toBe('المصدر: رابط فيه اسم مستخدم أو كلمة مرور يراه كل المشتركين: غير مقبول');
    expect(calls[0]?.body).toMatchObject({ sourceType: 'url', source: 'http://u:p@host/a.m3u8', groupId: null });
  });
});

describe('a channel', () => {
  it('hide and show are one request each', async () => {
    await open();
    fireEvent.click(within(row('beIN 1')).getByRole('button', { name: 'إخفاء' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'PUT', url: '/api/admin/channels/1', body: { visible: false } });
    fireEvent.click(within(row('beIN 2')).getByRole('button', { name: 'إظهار' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ url: '/api/admin/channels/2', body: { visible: true } });
  });

  it('editing sends only what changed; its own file stays in the list of files', async () => {
    await open();
    fireEvent.click(within(row('beIN 1')).getByRole('button', { name: 'تعديل' }));
    const form = screen.getByRole('form', { name: 'تعديل beIN 1' });
    expect(within(within(form).getByLabelText('ملف القائمة')).getAllByRole('option').map((o) => o.textContent)).toEqual(['اختر الملف', 'live1.m3u8', 'live3.m3u8']);
    change(within(form).getByLabelText('الاسم'), 'beIN Sports 1');
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'PUT', url: '/api/admin/channels/1', body: { name: 'beIN Sports 1' } });
    expect(Object.keys(calls[0]?.body as object)).toEqual(['name']);
  });

  it('saving with nothing changed sends nothing', async () => {
    await open();
    fireEvent.click(within(row('beIN 1')).getByRole('button', { name: 'تعديل' }));
    fireEvent.click(within(screen.getByRole('form', { name: 'تعديل beIN 1' })).getByRole('button', { name: 'حفظ' }));
    await new Promise((r) => setTimeout(r, 30));
    expect(calls).toEqual([]);
  });

  it('the order: one step up or down sends every id; the ends cannot move further', async () => {
    await open();
    expect((within(row('beIN 1')).getByRole('button', { name: 'تقديم beIN 1' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(row('beIN 2')).getByRole('button', { name: 'تأخير beIN 2' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(row('beIN 2')).getByRole('button', { name: 'تقديم beIN 2' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'PUT', url: '/api/admin/channels/order', body: { ids: [2, 1] } });
  });

  it('deleting asks once more; "تراجع" sends nothing', async () => {
    await open();
    fireEvent.click(within(row('beIN 1')).getByRole('button', { name: 'حذف beIN 1' }));
    fireEvent.click(within(row('beIN 1')).getByRole('button', { name: 'تراجع' }));
    expect(calls).toEqual([]);
    fireEvent.click(within(row('beIN 1')).getByRole('button', { name: 'حذف beIN 1' }));
    fireEvent.click(within(row('beIN 1')).getByRole('button', { name: 'تأكيد الحذف' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'DELETE', url: '/api/admin/channels/1' });
    expect(await screen.findByText('حُذفت «beIN 1».')).toBeTruthy();
  });

  it('a logo is sent as the picture itself, with its kind and the admin header', async () => {
    await open();
    const file = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'logo.png', { type: 'image/png' });
    fireEvent.change(within(row('beIN 1')).getByLabelText('شعار beIN 1'), { target: { files: [file] } });
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/admin/channels/1/logo' });
    expect(calls[0]?.body).toBe(file);
    expect(calls[0]?.headers).toMatchObject({ 'X-Sa7-Admin': '1', 'Content-Type': 'image/png' });
    expect(await screen.findByText('حُفظ الشعار.')).toBeTruthy();
  });

  it('a picture over 512 KB is refused on the page, without sending it', async () => {
    await open();
    const big = new File([new Uint8Array(512 * 1024 + 1)], 'big.png', { type: 'image/png' });
    fireEvent.change(within(row('beIN 1')).getByLabelText('شعار beIN 1'), { target: { files: [big] } });
    expect((await screen.findByRole('alert')).textContent).toBe('الصورة أكبر من 512 كيلوبايت.');
    expect(calls).toEqual([]);
  });

  it('removing a logo: only offered where there is one', async () => {
    await open();
    expect(within(row('beIN 1')).queryByRole('button', { name: 'حذف الشعار' })).toBeNull();
    fireEvent.click(within(row('beIN 2')).getByRole('button', { name: 'حذف الشعار' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'DELETE', url: '/api/admin/channels/2/logo' });
  });
});

describe('the folder', () => {
  it('saved through the settings; unchanged it cannot be sent; a refusal is explained', async () => {
    next = () => refuse({ 'live.dir': 'not an existing folder on the server' });
    await open();
    const form = screen.getByRole('form', { name: 'مجلد البث' });
    const save = within(form).getByRole('button', { name: 'حفظ المجلد' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    change(within(form).getByLabelText('مسار مجلد البث'), ' D:\\live ');
    fireEvent.click(save);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'PUT', url: '/api/admin/settings', body: { changes: { 'live.dir': 'D:\\live' } } });
    expect((await screen.findByRole('alert')).textContent).toBe('مجلد البث: المجلد غير موجود على السيرفر أو مساره غير مقبول');
  });
});

describe('groups', () => {
  it('add, rename, move; a group with channels cannot be deleted from here', async () => {
    await open();
    const list = screen.getByRole('list', { name: 'المجموعات' });
    expect((within(list).getByRole('button', { name: 'حذف مجموعة رياضة' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(list).getByRole('button', { name: 'حذف مجموعة أخبار' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'DELETE', url: '/api/admin/channel-groups/2' });

    fireEvent.click(within(list).getByRole('button', { name: 'تأخير مجموعة رياضة' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls[1]).toMatchObject({ method: 'PUT', url: '/api/admin/channel-groups/order', body: { ids: [2, 1] } });

    fireEvent.click(within(within(list).getByRole('listitem', { name: 'رياضة' })).getByRole('button', { name: 'تسمية' }));
    change(within(list).getByLabelText('اسم المجموعة'), 'قنوات رياضية');
    fireEvent.click(within(list).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(calls).toHaveLength(3));
    expect(calls[2]).toMatchObject({ method: 'PUT', url: '/api/admin/channel-groups/1', body: { name: 'قنوات رياضية' } });

    const add = screen.getByRole('form', { name: 'إضافة مجموعة' });
    change(within(add).getByLabelText('اسم المجموعة الجديدة'), ' أفلام ');
    fireEvent.click(within(add).getByRole('button', { name: 'إضافة مجموعة' }));
    await waitFor(() => expect(calls).toHaveLength(4));
    expect(calls[3]).toMatchObject({ method: 'POST', url: '/api/admin/channel-groups', body: { name: 'أفلام' } });
  });
});

describe('import', () => {
  it('sends the lines as typed; every refused line is shown with its number, and the text stays to be fixed', async () => {
    next = () => refuse({ 'line 2': 'no such file in the live folder: live9.m3u8', 'line 3': 'a channel already uses it' });
    await open();
    const form = screen.getByRole('form', { name: 'استيراد قنوات' });
    const text = 'أ,live3.m3u8,رياضة\nب,live9.m3u8\nج,live1.m3u8';
    change(within(form).getByLabelText('قائمة القنوات'), text);
    fireEvent.click(within(form).getByRole('button', { name: 'استيراد' }));
    const alert = await screen.findByRole('alert');
    expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/admin/channels/import', body: { lines: text } });
    expect([...alert.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['السطر 2: الملف غير موجود في مجلد البث الآن', 'السطر 3: مستعمل في قناة أخرى']);
    expect((within(form).getByLabelText('قائمة القنوات') as HTMLTextAreaElement).value).toBe(text);
  });

  it('accepted: the box is emptied', async () => {
    next = () => json({ added: 2 });
    await open();
    const form = screen.getByRole('form', { name: 'استيراد قنوات' });
    change(within(form).getByLabelText('قائمة القنوات'), 'أ,live3.m3u8');
    fireEvent.click(within(form).getByRole('button', { name: 'استيراد' }));
    expect(await screen.findByText('أُضيفت القنوات.')).toBeTruthy();
    expect((within(form).getByLabelText('قائمة القنوات') as HTMLTextAreaElement).value).toBe('');
  });
});

describe('channels that stopped (T080)', () => {
  beforeEach(() => {
    down = 2;
    data.channels = [
      ch(1, 'beIN 1', 'live1.m3u8', { status: 'stalled', alert: true, lastChangeAt: new Date(Date.now() - 7 * 60_000).toISOString() }),
      ch(2, 'beIN 2', 'live2.m3u8', { status: 'ok', alert: true }),
      ch(3, 'الجزيرة', 'live3.m3u8', { status: 'missing', alert: true }),
      ch(4, 'تعمل', 'live4.m3u8', { status: 'ok' }),
    ];
  });

  it('the header counts them and leads to the channels page; the overview says it too', async () => {
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/admin'] })} />
      </QueryClientProvider>,
    );
    const badge = await screen.findByRole('link', { name: 'قنوات توقفت: 2' });
    expect(badge.getAttribute('href')).toBe('/admin/channels');
    // the overview is another request than the header's: it is waited for, not expected to be there already
    expect(await screen.findByText(/قناتان مباشرتان توقفتا/)).toBeTruthy();
  });

  it('no badge when none stopped', async () => {
    down = 0;
    data.channels = [ch(4, 'تعمل', 'live4.m3u8', { status: 'ok' })];
    await open();
    expect(screen.queryByRole('link', { name: /قنوات توقفت/ })).toBeNull();
    expect(screen.queryByRole('alert', { name: 'قنوات توقفت' })).toBeNull();
  });

  it('the page lists each with what happened: still stopped (since when), back again, file gone', async () => {
    await open();
    const box = screen.getByRole('alert', { name: 'قنوات توقفت' });
    expect(within(box).getByText('3 قنوات توقفت')).toBeTruthy();
    expect(within(box).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'beIN 1: برنامج البث لا يكتب فيها (آخر حركة منذ 7 دقيقة)',
      'beIN 2: توقفت ثم عادت تعمل',
      'الجزيرة: ملفها غير موجود في مجلد البث',
    ]);
  });

  it('"تمّ الاطلاع" tells the server, and the header count is asked again', async () => {
    await open();
    const before = meCalls;
    next = () => {
      down = 0;
      data.channels.forEach((c) => (c.alert = false));
      return json(data);
    };
    fireEvent.click(within(screen.getByRole('alert', { name: 'قنوات توقفت' })).getByRole('button', { name: 'تمّ الاطلاع' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ method: 'POST', url: '/api/admin/channels/alerts/seen' });
    await waitFor(() => expect(screen.queryByRole('alert', { name: 'قنوات توقفت' })).toBeNull());
    await waitFor(() => expect(meCalls).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByRole('link', { name: /قنوات توقفت/ })).toBeNull());
    expect(within(row('beIN 1')).getByText('متوقفة')).toBeTruthy(); // still marked in its row
  });

  it('an outside address says it is not checked, whatever its state', async () => {
    data.channels = [ch(5, 'خارجية', 'http://10.0.0.5/a.m3u8', { sourceType: 'url', url: 'http://10.0.0.5/a.m3u8', status: 'unknown' })];
    await open();
    expect(within(row('خارجية')).getByText('رابط خارجي: لا يُفحص')).toBeTruthy();
    expect(within(row('خارجية')).queryByText('لم تُفحص بعد')).toBeNull();
  });

  it('ago', () => {
    const now = Date.parse('2026-12-02T12:00:00Z');
    const at = (min: number) => new Date(now - min * 60_000).toISOString();
    expect([ago(at(0.2), now), ago(at(1), now), ago(at(59), now), ago(at(60), now), ago(at(47 * 60), now), ago(at(72 * 60), now)]).toEqual(['منذ أقل من دقيقة', 'منذ 1 دقيقة', 'منذ 59 دقيقة', 'منذ 1 ساعة', 'منذ 47 ساعة', 'منذ 3 يوم']);
    expect(ago(null, now)).toBeNull();
  });
});

describe('helpers', () => {
  it('moveId', () => {
    expect(moveId([1, 2, 3], 2, -1)).toEqual([2, 1, 3]);
    expect(moveId([1, 2, 3], 2, 1)).toEqual([1, 3, 2]);
    expect(moveId([1, 2, 3], 1, -1)).toEqual([1, 2, 3]);
    expect(moveId([1, 2, 3], 3, 1)).toEqual([1, 2, 3]);
    expect(moveId([1, 2, 3], 9, 1)).toEqual([1, 2, 3]);
  });

  it('freeFiles: an outside address with the same text does not take a file', () => {
    const d = structuredClone(DATA);
    d.channels.push(ch(3, 'x', 'live3.m3u8', { sourceType: 'url' }));
    expect(freeFiles(d)).toEqual(['live3.m3u8']);
    expect(freeFiles(d, d.channels[0])).toEqual(['live1.m3u8', 'live3.m3u8']);
  });

  it('errorLines: details in Arabic, an unknown reason as it came, no details the message, another error the general line', () => {
    expect(errorLines(new ApiError('VALIDATION', 'تحقق', 422, { name: 'a group with this name exists', other: 'something new' }))).toEqual(['الاسم: توجد مجموعة بهذا الاسم', 'other: something new']);
    expect(errorLines(new ApiError('CONFLICT', 'في هذه المجموعة 2 قناة', 409, { channels: 2 }))).toEqual(['في هذه المجموعة 2 قناة']);
    expect(errorLines(new Error('x'))).toEqual(['حدث خطأ، حاول مرة أخرى.']);
  });
});
