// T069 — The "الأقسام والترتيب" admin page (FR-1601, FR-1602; contract 6.2).
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generalRate, groupSections, moveSection, sectionDownloads, sectionRate, type AdminSection, type AdminTab } from '../src/admin/Sections';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';
import { ICON_NAMES } from '../src/lib/sectionIcons';

/** T110: no policy of its own: the general 1 MB/s applies. */
const NO_RATE = { downloadRate: { mode: 'inherit', value: null }, downloadRateEffective: { mode: 'fixed', value: 1, from: 'global' } } as const;
const tab = (id: number, name: string, sortOrder: number, o: Partial<AdminTab> = {}): AdminTab => ({ id, name, icon: null, visible: true, sortOrder, download: false, ...NO_RATE, ...o });
const sec = (id: number, jfName: string, tabId: number | null, sortOrder: number, o: Partial<AdminSection> = {}): AdminSection => ({
  id, jfName, displayName: null, icon: null, kind: 'movies', tabId, sortOrder, status: 'active', langBadge: null, homeRow: true,
  trendingExcluded: false, itemCount: 12, collectionType: 'movies', lastSyncedAt: null, download: 'inherit', ...NO_RATE, ...o,
});

interface Call {
  url: string;
  method: string;
  body: unknown;
  admin: string | undefined;
}
let calls: Call[];
let data: { tabs: AdminTab[]; sections: AdminSection[] };
let failNext: { status: number; code: string; message: string; details?: unknown } | null;

beforeEach(() => {
  calls = [];
  failNext = null;
  data = {
    tabs: [tab(1, 'أفلام', 1, { icon: 'film' }), tab(2, 'مسلسلات', 2, { icon: 'tv' }), tab(3, 'منوعات', 3)],
    sections: [
      sec(1, 'أفلام عربية', 1, 1),
      sec(2, 'أفلام أجنبية', 1, 2, { status: 'pending', itemCount: 66 }),
      sec(3, 'أفلام هندية', 1, 3, { displayName: 'بوليوود' }),
      sec(4, 'المسلسلات', 2, 4, { kind: 'series' }),
      sec(5, 'قديمة', 2, 5, { status: 'gone', itemCount: 0 }),
      sec(6, 'مسرحيات', 1, 6, { status: 'pending', itemCount: 0 }),
    ],
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body, admin: (init.headers as Record<string, string>)['X-Sa7-Admin'] });
      const json = (b: unknown, status = 200) => new Response(status === 204 ? null : JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
      if (url === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: data.sections.filter((s) => s.status === 'pending').length } });
      if (failNext && method !== 'GET') {
        const f = failNext;
        failNext = null;
        return json({ error: { code: f.code, message: f.message, details: f.details ?? null } }, f.status);
      }
      if (url === '/api/admin/sections' && method === 'GET') return json(data);
      // T139.3: the first level of a section's folders
      if (url === '/api/admin/sections/4/folders')
        return json({ browseFolders: false, showYears: true, foldersTotal: 12, folders: [
          { id: 10, name: '2024', count: 30, year: true, poster: null }, { id: 11, name: '2023', count: 21, year: true, poster: null }, { id: 12, name: 'مسلسلات خليجية', count: 40, year: false, poster: null },
        ] });
      if (url === '/api/admin/sections/1/folders') return json({ browseFolders: false, showYears: true, foldersTotal: 0, folders: [] });
      const m = /^\/api\/admin\/sections\/(\d+)$/.exec(url);
      if (m && method === 'PUT') {
        data.sections = data.sections.map((s) => (s.id === Number(m[1]) ? { ...s, ...body } : s));
        return json(data.sections.find((s) => s.id === Number(m[1])));
      }
      if (url === '/api/admin/sections/order') {
        let n = 0;
        for (const g of body.tabs as { id: number | null; sectionIds: number[] }[])
          for (const id of g.sectionIds) data.sections = data.sections.map((s) => (s.id === id ? { ...s, tabId: g.id, sortOrder: ++n } : s));
        return json(data);
      }
      if (url === '/api/admin/tabs' && method === 'POST') {
        const t = tab(9, body.name, 9, { icon: body.icon });
        data.tabs = [...data.tabs, t];
        return json(t, 201);
      }
      if (url === '/api/admin/tabs/order') {
        data.tabs = data.tabs.map((t) => ({ ...t, sortOrder: (body.ids as number[]).indexOf(t.id) + 1 }));
        return json(data);
      }
      const t = /^\/api\/admin\/tabs\/(\d+)$/.exec(url);
      if (t && method === 'PUT') {
        data.tabs = data.tabs.map((x) => (x.id === Number(t[1]) ? { ...x, ...body } : x));
        return json(data.tabs.find((x) => x.id === Number(t[1])));
      }
      if (t && method === 'DELETE') {
        data.tabs = data.tabs.filter((x) => x.id !== Number(t[1]));
        return json(null, 204);
      }
      return json({ error: { code: 'NOT_FOUND', message: 'x', details: null } }, 404);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function open() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/admin/sections'] })} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { name: 'الأقسام والترتيب' });
}
const changes = () => calls.filter((c) => c.method !== 'GET');
const tabBox = (n: string) => screen.getByRole('region', { name: `تبويب ${n}` });
const rowNames = (n: string) => [...tabBox(n).querySelectorAll('li[data-section]')].map((li) => Number(li.getAttribute('data-section')));

describe('helpers', () => {
  it('groups sections by tab in order; sections without a tab last', () => {
    const g = groupSections({ tabs: [tab(2, 'b', 1), tab(1, 'a', 2)], sections: [sec(1, 'x', 1, 3), sec(2, 'y', 2, 2), sec(3, 'z', null, 1), sec(4, 'w', 1, 1)] });
    expect(g.map(([t, l]) => [t, l.map((s) => s.id)])).toEqual([
      [2, [2]],
      [1, [4, 1]],
      [null, [3]],
    ]);
  });
  it('moves a section before another, or to the end of a tab, and always returns every section', () => {
    const g = groupSections(data);
    expect(moveSection(g, 3, 1, 1)).toEqual([
      { id: 1, sectionIds: [3, 1, 2, 6] },
      { id: 2, sectionIds: [4, 5] },
      { id: 3, sectionIds: [] },
    ]);
    expect(moveSection(g, 1, 3, null)).toEqual([
      { id: 1, sectionIds: [2, 3, 6] },
      { id: 2, sectionIds: [4, 5] },
      { id: 3, sectionIds: [1] },
    ]);
  });
  it('T109: a section downloads by its own choice, else by its tab; in no tab it does not', () => {
    expect(sectionDownloads('inherit', { download: true })).toBe(true);
    expect(sectionDownloads('inherit', { download: false })).toBe(false);
    expect(sectionDownloads('inherit', null)).toBe(false);
    expect(sectionDownloads('inherit', undefined)).toBe(false);
    expect(sectionDownloads('on', { download: false })).toBe(true);
    expect(sectionDownloads('on', null)).toBe(true);
    expect(sectionDownloads('off', { download: true })).toBe(false);
  });
  it('the icon names are the backend\'s list', () => {
    const src = readFileSync(path.resolve(import.meta.dirname, '../../backend/src/admin/sections.ts'), 'utf8');
    const list = /SECTION_ICONS = \[([^\]]+)\]/.exec(src)?.[1]?.match(/'([a-z]+)'/g)?.map((x) => x.slice(1, -1));
    expect(ICON_NAMES).toEqual(list);
  });
});

describe('the page', () => {
  it('new libraries wait at the top with what is needed to decide (FR-1601)', async () => {
    await open();
    const box = screen.getByRole('region', { name: /مكتبات جديدة بانتظار التفعيل/ });
    expect(within(box).getByText('مكتبات جديدة بانتظار التفعيل (2)')).toBeTruthy();
    expect(within(box).getByText(/66 عملاً · تبويب: أفلام/)).toBeTruthy();
    expect(within(box).getByText(/لا أعمال فيها بعد/)).toBeTruthy(); // مسرحيات, 0
    fireEvent.click(within(box).getByRole('button', { name: 'تفعيل أفلام أجنبية' }));
    await waitFor(() => expect(screen.getByText('مكتبات جديدة بانتظار التفعيل (1)')).toBeTruthy());
    expect(changes()).toEqual([{ url: '/api/admin/sections/2', method: 'PUT', body: { status: 'active' }, admin: '1' }]);
    // the header counter is read again
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/admin/me').length).toBeGreaterThan(1));
  });

  it('each tab lists its sections in order, with their status; display names with the Jellyfin name beside', async () => {
    await open();
    expect(rowNames('أفلام')).toEqual([1, 2, 3, 6]);
    expect(rowNames('مسلسلات')).toEqual([4, 5]);
    expect(within(tabBox('منوعات')).getByText(/لا أقسام هنا/)).toBeTruthy();
    const hindi = tabBox('أفلام').querySelector('li[data-section="3"]') as HTMLElement;
    expect(within(hindi).getByText('بوليوود')).toBeTruthy();
    expect(within(hindi).getByText('(أفلام هندية)')).toBeTruthy();
    const gone = tabBox('مسلسلات').querySelector('li[data-section="5"]') as HTMLElement;
    expect(within(gone).getByText('لم تعد في Jellyfin')).toBeTruthy();
    expect(within(gone).queryByRole('button', { name: /إظهار|إخفاء/ })).toBeNull();
  });

  it('hide and show', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'إخفاء أفلام عربية' }));
    expect(await screen.findByRole('button', { name: 'إظهار أفلام عربية' })).toBeTruthy();
    expect(changes()[0]).toMatchObject({ url: '/api/admin/sections/1', body: { status: 'hidden' } });
  });

  it('up and down within a tab send the whole order', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'بوليوود: أعلى' }));
    await waitFor(() => expect(rowNames('أفلام')).toEqual([1, 3, 2, 6]));
    expect(changes()[0]).toEqual({
      url: '/api/admin/sections/order',
      method: 'PUT',
      admin: '1',
      body: { tabs: [{ id: 1, sectionIds: [1, 3, 2, 6] }, { id: 2, sectionIds: [4, 5] }, { id: 3, sectionIds: [] }] },
    });
    fireEvent.click(screen.getByRole('button', { name: 'أفلام عربية: أسفل' }));
    await waitFor(() => expect(rowNames('أفلام')).toEqual([3, 1, 2, 6]));
    expect((screen.getByRole('button', { name: 'بوليوود: أعلى' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'مسرحيات: أسفل' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('drag a section onto another, or onto another tab', async () => {
    await open();
    const row = (id: number) => document.querySelector(`li[data-section="${id}"]`) as HTMLElement;
    fireEvent.dragStart(row(6));
    fireEvent.dragOver(row(1));
    fireEvent.drop(row(1));
    await waitFor(() => expect(rowNames('أفلام')).toEqual([6, 1, 2, 3]));
    fireEvent.dragStart(row(1));
    fireEvent.drop(tabBox('منوعات'));
    await waitFor(() => expect(rowNames('منوعات')).toEqual([1]));
    // onto the empty space of a tab that has sections: at its end
    fireEvent.dragStart(row(4));
    fireEvent.drop(tabBox('أفلام'));
    await waitFor(() => expect(rowNames('أفلام')).toEqual([6, 2, 3, 4]));
    expect(changes().map((c) => (c.body as { tabs: unknown }).tabs)).toEqual([
      [{ id: 1, sectionIds: [6, 1, 2, 3] }, { id: 2, sectionIds: [4, 5] }, { id: 3, sectionIds: [] }],
      [{ id: 1, sectionIds: [6, 2, 3] }, { id: 2, sectionIds: [4, 5] }, { id: 3, sectionIds: [1] }],
      [{ id: 1, sectionIds: [6, 2, 3, 4] }, { id: 2, sectionIds: [5] }, { id: 3, sectionIds: [1] }],
    ]);
  });

  it('a refused order puts the list back as the server has it, with the reason', async () => {
    await open();
    failNext = { status: 422, code: 'VALIDATION', message: 'تحقق من القيم المدخلة.', details: { 'section 7': 'missing' } };
    fireEvent.click(screen.getByRole('button', { name: 'بوليوود: أعلى' }));
    expect((await screen.findByRole('alert')).textContent).toContain('تحقق من القيم المدخلة. (section 7)');
    await waitFor(() => expect(rowNames('أفلام')).toEqual([1, 2, 3, 6]));
  });

  it('the editor sends only what changed', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'تعديل أفلام عربية' }));
    const form = screen.getByRole('form', { name: 'تعديل أفلام عربية' });
    fireEvent.change(within(form).getByLabelText(/الاسم الظاهر/), { target: { value: '  أفلام الزمن الجميل ' } });
    fireEvent.change(within(form).getByLabelText('شارة اللغة الافتراضية'), { target: { value: 'dubbed' } });
    fireEvent.click(within(form).getByLabelText('صف في الصفحة الرئيسية'));
    fireEvent.change(within(form).getByLabelText('الأيقونة'), { target: { value: 'star' } });
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(screen.queryByRole('form', { name: 'تعديل أفلام عربية' })).toBeNull());
    expect(changes()).toEqual([
      { url: '/api/admin/sections/1', method: 'PUT', admin: '1', body: { displayName: 'أفلام الزمن الجميل', icon: 'star', langBadge: 'dubbed', homeRow: false } },
    ]);
    expect(screen.getByText('أفلام الزمن الجميل')).toBeTruthy();
    expect(screen.getByText(/ليس في الرئيسية · مدبلج/)).toBeTruthy();
  });

  it('editor: emptying the name gives the Jellyfin name back; nothing changed sends nothing', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'تعديل بوليوود' }));
    fireEvent.click(within(screen.getByRole('form', { name: 'تعديل بوليوود' })).getByRole('button', { name: 'حفظ' }));
    expect(screen.queryByRole('form', { name: 'تعديل بوليوود' })).toBeNull();
    expect(changes()).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'تعديل بوليوود' }));
    const form = screen.getByRole('form', { name: 'تعديل بوليوود' });
    fireEvent.change(within(form).getByLabelText(/الاسم الظاهر/), { target: { value: '   ' } });
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]?.body).toEqual({ displayName: null });
  });

  it('editor: another tab moves the section there (the list is read again)', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'تعديل أفلام عربية' }));
    const form = screen.getByRole('form', { name: 'تعديل أفلام عربية' });
    fireEvent.change(within(form).getByLabelText('التبويب'), { target: { value: '3' } });
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(rowNames('منوعات')).toEqual([1]));
    expect(changes()[0]?.body).toEqual({ tabId: 3 });
  });

  it('a section change the server refuses: the reason shows, the editor stays open', async () => {
    await open();
    failNext = { status: 409, code: 'CONFLICT', message: 'هذه المكتبة لم تعد في Jellyfin، فلا تُفعَّل ولا تُخفى.' };
    fireEvent.click(screen.getByRole('button', { name: 'إخفاء أفلام عربية' }));
    expect((await screen.findByRole('alert')).textContent).toContain('لم تعد في Jellyfin');
    fireEvent.click(screen.getByRole('button', { name: 'إغلاق' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('tabs', () => {
  it('add a tab with its icon', async () => {
    await open();
    const form = screen.getByRole('form', { name: 'إضافة تبويب' });
    expect((within(form).getByRole('button', { name: 'إضافة' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText('تبويب جديد'), { target: { value: ' مسرحيات ' } });
    fireEvent.change(within(form).getByLabelText('أيقونته'), { target: { value: 'theater' } });
    fireEvent.click(within(form).getByRole('button', { name: 'إضافة' }));
    expect(await screen.findByRole('region', { name: 'تبويب مسرحيات' })).toBeTruthy();
    expect(changes()[0]).toEqual({ url: '/api/admin/tabs', method: 'POST', admin: '1', body: { name: 'مسرحيات', icon: 'theater' } });
  });

  it('rename, hide, move, and delete only when empty', async () => {
    await open();
    expect((screen.getByRole('button', { name: 'حذف تبويب أفلام (فيه أقسام)' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'إخفاء تبويب مسلسلات' }));
    expect(await within(await screen.findByRole('region', { name: 'تبويب مسلسلات' })).findByText('مخفي عن المشتركين')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'تبويب منوعات: أعلى' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/admin/tabs/order')).toBe(true));
    expect(calls.find((c) => c.url === '/api/admin/tabs/order')?.body).toEqual({ ids: [1, 3, 2] });
    fireEvent.click(await screen.findByRole('button', { name: 'تعديل تبويب منوعات' }));
    const form = screen.getByRole('form', { name: 'تعديل تبويب منوعات' });
    fireEvent.change(within(form).getByLabelText('اسم التبويب'), { target: { value: 'وثائقيات' } });
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ' }));
    expect(await screen.findByRole('region', { name: 'تبويب وثائقيات' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'حذف تبويب وثائقيات' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'تبويب وثائقيات' })).toBeNull());
    expect(changes().map((c) => [c.method, c.url])).toEqual([
      ['PUT', '/api/admin/tabs/2'],
      ['PUT', '/api/admin/tabs/order'],
      ['PUT', '/api/admin/tabs/3'],
      ['DELETE', '/api/admin/tabs/3'],
    ]);
  });
});

describe('waiting for the server', () => {
  it('buttons are off while a change is on its way', async () => {
    await open();
    let release: () => void = () => undefined;
    const inner = fetch as unknown as (u: string, i?: RequestInit) => Promise<Response>;
    vi.stubGlobal('fetch', vi.fn((u: string, i?: RequestInit) => (i?.method === 'PUT' ? new Promise<Response>((r) => (release = () => void inner(u, i).then(r))) : inner(u, i))));
    fireEvent.click(screen.getByRole('button', { name: 'إخفاء أفلام عربية' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'إخفاء المسلسلات' }) as HTMLButtonElement).disabled).toBe(true));
    await act(async () => release());
    await waitFor(() => expect((screen.getByRole('button', { name: 'إخفاء المسلسلات' }) as HTMLButtonElement).disabled).toBe(false));
  });
});

describe('T109: the download permission of tabs and sections (FR-1503, contract 6.2)', () => {
  const row = (id: number) => document.querySelector(`li[data-section="${id}"]`) as HTMLElement;
  const tabSwitch = (n: string) => screen.getByRole('switch', { name: `التحميل في تبويب ${n}` });

  it('off everywhere at first: every switch off, no section marked', async () => {
    await open();
    for (const n of ['أفلام', 'مسلسلات', 'منوعات']) {
      expect(tabSwitch(n).getAttribute('aria-checked')).toBe('false');
      expect(tabSwitch(n).textContent).toBe('التحميل: موقوف');
    }
    expect(screen.queryByText(/يُحمَّل/)).toBeNull();
  });

  it('the switch of a tab: on for the sections that follow it, not for one that says off; and off again', async () => {
    data.sections = data.sections.map((x) => (x.id === 3 ? { ...x, download: 'off' } : x.id === 4 ? { ...x, download: 'on' } : x));
    await open();
    // a section that is on under a tab that is off is marked already
    expect(row(4).textContent).toContain('· يُحمَّل');
    expect(row(1).textContent).not.toContain('يُحمَّل');
    fireEvent.click(tabSwitch('أفلام'));
    await waitFor(() => expect(tabSwitch('أفلام').getAttribute('aria-checked')).toBe('true'));
    expect(changes()).toEqual([{ url: '/api/admin/tabs/1', method: 'PUT', admin: '1', body: { download: true } }]);
    expect(tabSwitch('أفلام').textContent).toBe('التحميل: مفعّل');
    expect(row(1).textContent).toContain('· يُحمَّل');
    expect(row(3).textContent).not.toContain('يُحمَّل'); // بوليوود says off
    expect(tabSwitch('مسلسلات').getAttribute('aria-checked')).toBe('false');
    fireEvent.click(tabSwitch('أفلام'));
    await waitFor(() => expect(tabSwitch('أفلام').getAttribute('aria-checked')).toBe('false'));
    expect(changes()[1]?.body).toEqual({ download: false });
    expect(row(1).textContent).not.toContain('يُحمَّل');
  });

  it('a section: follow the tab, on or off, with what each gives before saving; only the choice is sent', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'تعديل أفلام عربية' }));
    const form = screen.getByRole('form', { name: 'تعديل أفلام عربية' });
    const select = within(form).getByLabelText('تحميل الفيديوهات') as HTMLSelectElement;
    const result = () => within(form).getByTestId('download-result').textContent;
    expect(select.value).toBe('inherit');
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
      ['inherit', 'يتبع القسم الرئيسي «أفلام» (موقوف)'],
      ['on', 'مفعّل'],
      ['off', 'مخفي'],
    ]);
    expect(result()).toContain('النتيجة: لا يُحمَّل');
    fireEvent.change(select, { target: { value: 'on' } });
    expect(result()).toContain('النتيجة: يُحمَّل');
    expect(changes()).toEqual([]); // nothing is sent before "حفظ"
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(screen.queryByRole('form', { name: 'تعديل أفلام عربية' })).toBeNull());
    expect(changes()).toEqual([{ url: '/api/admin/sections/1', method: 'PUT', admin: '1', body: { download: 'on' } }]);
    expect(row(1).textContent).toContain('· يُحمَّل');
    expect(row(3).textContent).not.toContain('يُحمَّل');
  });

  it('a section that says off under a tab that is on; the choice follows the tab chosen in the same form', async () => {
    data.tabs = data.tabs.map((t) => (t.id === 1 ? { ...t, download: true } : t));
    await open();
    expect(row(1).textContent).toContain('· يُحمَّل');
    fireEvent.click(screen.getByRole('button', { name: 'تعديل أفلام عربية' }));
    const form = screen.getByRole('form', { name: 'تعديل أفلام عربية' });
    const select = within(form).getByLabelText('تحميل الفيديوهات') as HTMLSelectElement;
    const result = () => within(form).getByTestId('download-result').textContent;
    expect(select.options[0]?.textContent).toBe('يتبع القسم الرئيسي «أفلام» (مفعّل)');
    expect(result()).toContain('النتيجة: يُحمَّل');
    // moved, in the form, to a tab that is off: what following gives changes with it
    fireEvent.change(within(form).getByLabelText('التبويب'), { target: { value: '2' } });
    expect(select.options[0]?.textContent).toBe('يتبع القسم الرئيسي «مسلسلات» (موقوف)');
    expect(result()).toContain('النتيجة: لا يُحمَّل');
    fireEvent.change(within(form).getByLabelText('التبويب'), { target: { value: '' } });
    expect(select.options[0]?.textContent).toBe('يتبع القسم الرئيسي (بلا تبويب: موقوف)');
    expect(result()).toContain('النتيجة: لا يُحمَّل');
    fireEvent.change(within(form).getByLabelText('التبويب'), { target: { value: '1' } });
    fireEvent.change(select, { target: { value: 'off' } });
    expect(result()).toContain('النتيجة: لا يُحمَّل');
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]?.body).toEqual({ download: 'off' });
    await waitFor(() => expect(row(1).textContent).not.toContain('يُحمَّل'));
  });
});

describe('T110: the download speed policy of tabs and sections (FR-1504, contract 6.2)', () => {
  const HALF = { downloadRate: { mode: 'ratio', value: 50 }, downloadRateEffective: { mode: 'ratio', value: 50, from: 'tab' } } as const;

  it('helpers: what a section gets, and where the general setting is read from', () => {
    const general = { mode: 'fixed', value: 1, from: 'global' } as const;
    expect(sectionRate({ mode: 'inherit', value: null }, HALF, general)).toEqual(HALF.downloadRateEffective);
    expect(sectionRate({ mode: 'inherit', value: null }, null, general)).toEqual(general);
    expect(sectionRate({ mode: 'inherit', value: null }, null, null)).toBeNull();
    expect(sectionRate({ mode: 'fixed', value: 2 }, HALF, general)).toEqual({ mode: 'fixed', value: 2, from: 'section' });
    expect(generalRate(data)).toEqual(general);
    expect(generalRate({ tabs: [tab(1, 'a', 1, HALF)], sections: [sec(1, 'x', 1, 1, { downloadRateEffective: HALF.downloadRateEffective })] })).toBeNull();
  });

  it('a tab: follows the general setting; a share of the length with a quick choice, sent with nothing else', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'تعديل تبويب أفلام' }));
    const form = screen.getByRole('form', { name: 'تعديل تبويب أفلام' });
    const select = within(form).getByRole('combobox', { name: 'سرعة التحميل لتبويب أفلام' }) as HTMLSelectElement;
    expect(select.value).toBe('inherit');
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([['inherit', 'يتبع الإعداد العام'], ['fixed', 'سرعة ثابتة'], ['ratio', 'نسبة من مدة الفيديو']]);
    expect(within(form).getByTestId('tab-rate-result').textContent).toBe('يسري الآن: سرعة ثابتة 1 ميجابايت/ث (من الإعداد العام)');
    fireEvent.change(select, { target: { value: 'ratio' } });
    expect((within(form).getByRole('spinbutton', { name: 'سرعة التحميل لتبويب أفلام: النسبة' }) as HTMLInputElement).value).toBe('50');
    fireEvent.click(within(form).getByRole('button', { name: '30%' }));
    expect(within(form).getByTestId('tab-rate-result').textContent).toBe('يسري الآن: 30% من مدة الفيديو (إعداده الخاص)');
    expect(changes()).toEqual([]);
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]).toEqual({ url: '/api/admin/tabs/1', method: 'PUT', admin: '1', body: { downloadRate: { mode: 'ratio', value: 30 } } });
  });

  it('a tab: a fixed speed; a value out of range is said and not sent; back to following', async () => {
    data.tabs = data.tabs.map((t) => (t.id === 1 ? { ...t, ...HALF } : t));
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'تعديل تبويب أفلام' }));
    const form = screen.getByRole('form', { name: 'تعديل تبويب أفلام' });
    const select = within(form).getByRole('combobox', { name: 'سرعة التحميل لتبويب أفلام' }) as HTMLSelectElement;
    expect(select.value).toBe('ratio');
    expect(within(form).getByRole('button', { name: '50%' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.change(select, { target: { value: 'fixed' } });
    const speed = within(form).getByRole('spinbutton', { name: 'سرعة التحميل لتبويب أفلام: ميجابايت في الثانية' }) as HTMLInputElement;
    fireEvent.change(speed, { target: { value: '500' } });
    expect(within(form).getByRole('alert').textContent).toContain('من 0.1 إلى 100');
    expect((within(form).getByRole('button', { name: 'حفظ' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.submit(form);
    expect(changes()).toEqual([]);
    fireEvent.change(speed, { target: { value: '0' } });
    expect(within(form).getByTestId('tab-rate-result').textContent).toBe('يسري الآن: بلا حد (إعداده الخاص)');
    fireEvent.change(select, { target: { value: 'inherit' } });
    // the other tabs still follow the general setting, so the page knows what it is
    expect(within(form).getByTestId('tab-rate-result').textContent).toBe('يسري الآن: سرعة ثابتة 1 ميجابايت/ث (من الإعداد العام)');
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]?.body).toEqual({ downloadRate: { mode: 'inherit', value: null } });
  });

  it('a section: follows its tab, shows what that gives in the tab chosen in the form, and sends its own policy alone', async () => {
    data.tabs = data.tabs.map((t) => (t.id === 1 ? { ...t, ...HALF } : t));
    data.sections = data.sections.map((x) => (x.tabId === 1 ? { ...x, downloadRateEffective: HALF.downloadRateEffective } : x));
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'تعديل أفلام عربية' }));
    const form = screen.getByRole('form', { name: 'تعديل أفلام عربية' });
    const select = within(form).getByRole('combobox', { name: 'سرعة التحميل' }) as HTMLSelectElement;
    const result = () => within(form).getByTestId('rate-result').textContent;
    expect(select.options[0]?.textContent).toBe('يتبع القسم الرئيسي «أفلام»');
    expect(result()).toBe('يسري الآن: 50% من مدة الفيديو (من القسم الرئيسي)');
    fireEvent.change(within(form).getByLabelText('التبويب'), { target: { value: '2' } }); // a tab that follows the general setting
    expect(select.options[0]?.textContent).toBe('يتبع القسم الرئيسي «مسلسلات»');
    expect(result()).toBe('يسري الآن: سرعة ثابتة 1 ميجابايت/ث (من الإعداد العام)');
    fireEvent.change(within(form).getByLabelText('التبويب'), { target: { value: '' } });
    expect(select.options[0]?.textContent).toBe('يتبع الإعداد العام');
    expect(result()).toBe('يسري الآن: سرعة ثابتة 1 ميجابايت/ث (من الإعداد العام)');
    fireEvent.change(within(form).getByLabelText('التبويب'), { target: { value: '1' } });
    fireEvent.change(select, { target: { value: 'fixed' } });
    fireEvent.change(within(form).getByRole('spinbutton', { name: 'سرعة التحميل: ميجابايت في الثانية' }), { target: { value: '2.5' } });
    expect(result()).toBe('يسري الآن: سرعة ثابتة 2.5 ميجابايت/ث (إعداده الخاص)');
    fireEvent.change(within(form).getByRole('spinbutton', { name: 'سرعة التحميل: ميجابايت في الثانية' }), { target: { value: '' } });
    expect(within(form).getByRole('alert').textContent).toContain('بخطوات 0.1');
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ' }));
    expect(changes()).toEqual([]);
    fireEvent.change(within(form).getByRole('spinbutton', { name: 'سرعة التحميل: ميجابايت في الثانية' }), { target: { value: '2.5' } });
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]).toEqual({ url: '/api/admin/sections/1', method: 'PUT', admin: '1', body: { downloadRate: { mode: 'fixed', value: 2.5 } } });
  });

  it('a tab renamed without touching its speed sends the name alone', async () => {
    data.tabs = data.tabs.map((t) => (t.id === 1 ? { ...t, ...HALF } : t));
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'تعديل تبويب أفلام' }));
    const form = screen.getByRole('form', { name: 'تعديل تبويب أفلام' });
    fireEvent.change(within(form).getByLabelText('اسم التبويب'), { target: { value: 'سينما' } });
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]?.body).toEqual({ name: 'سينما' });
  });

  it('a form opened and saved without touching the speed sends nothing about it', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'تعديل أفلام عربية' }));
    const form = screen.getByRole('form', { name: 'تعديل أفلام عربية' });
    fireEvent.click(within(form).getByLabelText('صف في الصفحة الرئيسية'));
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(changes()).toHaveLength(1));
    expect(changes()[0]?.body).toEqual({ homeRow: false });
  });
});

describe('T139.3: browsing by folders (ق-15.2, ق-15.10, ق-15.11)', () => {
  it('a section from before T139 shows no switches', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'تعديل المسلسلات' }));
    expect(within(screen.getByRole('form', { name: 'تعديل المسلسلات' })).queryByText('التصفح بالمجلدات')).toBeNull();
  });

  it('off and years shown at first; the first level previewed, the years folded marked; only the switches are sent; the row says it', async () => {
    data.sections = data.sections.map((x) => ({ ...x, browseFolders: false, showYears: true }));
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'تعديل المسلسلات' }));
    const form = screen.getByRole('form', { name: 'تعديل المسلسلات' });
    const on = within(form).getByLabelText(/يتصفح المشتركون هذا القسم بمجلداته/) as HTMLInputElement;
    const years = within(form).getByLabelText(/إظهار مستوى السنوات/) as HTMLInputElement;
    expect([on.checked, years.checked]).toEqual([false, true]);
    const preview = await within(form).findByRole('group', { name: 'ما يراه المشتركون أولاً في المسلسلات' });
    expect(within(preview).getByText(/ما يراه المشتركون أولاً/).textContent).toBe('ما يراه المشتركون أولاً (3 مجلدات من 12 مجلداً في القسم):');
    expect(within(preview).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['2024 30 عملاً', '2023 21 عملاً', 'مسلسلات خليجية 40 عملاً']);
    fireEvent.click(on);
    fireEvent.click(years);
    expect(within(preview).getByText(/ما يراه المشتركون أولاً/).textContent).toBe('ما يراه المشتركون أولاً (مجلد واحد من 12 مجلداً في القسم):');
    expect(within(preview).getAllByRole('listitem')[0]?.className).toContain('line-through');
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(changes()).toEqual([{ url: '/api/admin/sections/4', method: 'PUT', admin: '1', body: { browseFolders: true, showYears: false } }]));
    expect(await screen.findByText(/يُتصفح بالمجلدات/)).toBeTruthy();
  });

  it('a section with no folders yet says the full sync builds them', async () => {
    data.sections = data.sections.map((x) => ({ ...x, browseFolders: false, showYears: true }));
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'تعديل أفلام عربية' }));
    expect(await screen.findByText('لا مجلدات في هذا القسم بعد: تبنيها «المزامنة الكاملة».')).toBeTruthy();
  });
});
