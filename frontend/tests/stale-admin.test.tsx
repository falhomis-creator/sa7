// Decision ق-09 (T127) — the "المحتوى الراكد وتوفير المساحة" admin page (contract 6.10).
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_PAGES } from '../src/admin/nav';
import { copyText, type DupData, type SizesInfo, type StaleData, type StaleItem } from '../src/admin/Stale';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';

const GB = 1024 ** 3;
const N = (p: string) => `\\\\192.168.50.233\\${p.replace(/\//g, '\\')}`;
const SIZES: SizesInfo = {
  available: true,
  counts: { estimated: 1, measured: 2, partial: 0, missing: 0 },
  running: null,
  last: { runId: 4, source: 'nightly', status: 'ok', startedAt: '2026-12-06T00:10:00.000Z', finishedAt: '2026-12-06T00:22:00.000Z', total: 3, done: 3, bytes: 1, message: null },
};
const CHOICES = {
  sections: [{ id: 2, name: 'المسلسلات', status: 'active', titles: 1, bytes: 120 * GB }, { id: 1, name: 'الأفلام العربية', status: 'active', titles: 2, bytes: 48 * GB }],
  shares: [{ share: 'sa7-02', titles: 2, bytes: 48 * GB }, { share: 'sa7-05', titles: 1, bytes: 120 * GB }],
  viewsSince: '2026-12-04T09:00:00.000Z',
};
const item = (more: Partial<StaleItem>): StaleItem => ({
  id: 'a'.repeat(32), name: 'الكبير', kind: 'movie', year: 2010, latestYear: 2010, section: { id: 1, name: 'الأفلام العربية', status: 'active' }, seasonCount: null, episodeCount: null,
  unit: 'files', path: N('sa7-02/الافلام/الكبير.mkv'), share: 'sa7-02', bytes: 40 * GB, files: 1, sizeState: 'measured', measuredAt: '2026-12-06T00:20:00.000Z',
  views: 0, lastViewAt: null, addedAt: '2025-11-01T00:00:00.000Z', ...more,
});
const LIST: StaleData = {
  ...CHOICES, sizes: SIZES,
  items: [
    item({ id: 'b'.repeat(32), name: 'مسلسل راكد', kind: 'series', year: 2024, latestYear: 2026, section: { id: 2, name: 'المسلسلات', status: 'active' }, seasonCount: 2, episodeCount: 30, unit: 'folder',
      path: N('sa7-05/tv/2024/مسلسل راكد'), share: 'sa7-05', bytes: 120 * GB, files: 64, sizeState: 'estimated', measuredAt: null }),
    item({}),
    item({ id: 'c'.repeat(32), name: 'القديم', bytes: 8 * GB, views: 3, lastViewAt: '2026-05-20T18:00:00.000Z', path: N('sa7-02/الافلام/القديم.avi') }),
  ],
  total: 3, nextOffset: null, totalBytes: 168 * GB, estimated: 1, missing: 0, generatedAt: '2026-12-06T12:00:00.000Z',
};
const DUPS: DupData = {
  ...CHOICES, sizes: SIZES, total: 2, extraBytes: 4 * GB, partsGroups: 1,
  groups: [
    {
      kind: 'movie', name: 'الرسالة', reason: 'tmdb', parts: false, tmdbId: '12345', totalBytes: 16 * GB, extraBytes: 4 * GB,
      copies: [
        { id: 'd'.repeat(32), name: 'The Message', year: 1976, latestYear: 1976, section: { id: 3, name: 'أفلام قديمة', status: 'hidden' }, quality: '1080p', unit: 'files', path: N('sa7-08/old/The Message.mkv'), share: 'sa7-08',
          bytes: 12 * GB, files: 1, sizeState: 'measured', seasonCount: null, episodeCount: null, sharedEpisodes: null, views: 0, lastViewAt: null, addedAt: '2025-01-01T00:00:00.000Z' },
        { id: 'e'.repeat(32), name: 'الرسالة', year: 1976, latestYear: 1976, section: { id: 1, name: 'الأفلام العربية', status: 'active' }, quality: '720p', unit: 'files', path: N('sa7-02/الافلام/الرسالة.mkv'), share: 'sa7-02',
          bytes: 4 * GB, files: 1, sizeState: 'measured', seasonCount: null, episodeCount: null, sharedEpisodes: null, views: 9, lastViewAt: '2026-12-03T18:00:00.000Z', addedAt: '2025-01-01T00:00:00.000Z' },
      ],
    },
    {
      kind: 'series', name: 'ليالي الحصن', reason: 'tmdb', parts: true, tmdbId: '60', totalBytes: 65 * GB, extraBytes: 30 * GB,
      copies: [
        { id: 'f'.repeat(32), name: 'ليالي الحصن', year: 2024, latestYear: 2026, section: { id: 2, name: 'المسلسلات', status: 'active' }, quality: null, unit: 'folder', path: N('sa7-05/tv/2026/ليالي الحصن'), share: 'sa7-05',
          bytes: 35 * GB, files: 12, sizeState: 'measured', seasonCount: 1, episodeCount: 10, sharedEpisodes: 0, views: 4, lastViewAt: '2026-12-05T18:00:00.000Z', addedAt: '2026-02-01T00:00:00.000Z' },
        { id: '9'.repeat(32), name: 'ليالي الحصن', year: 2024, latestYear: 2024, section: { id: 2, name: 'المسلسلات', status: 'active' }, quality: null, unit: 'folder', path: N('sa7-05/tv/2024/ليالي الحصن'), share: 'sa7-05',
          bytes: 30 * GB, files: 31, sizeState: 'measured', seasonCount: 1, episodeCount: 30, sharedEpisodes: 0, views: 0, lastViewAt: null, addedAt: '2024-04-01T00:00:00.000Z' },
      ],
    },
  ],
};

let calls: { method: string; url: string }[];
let listData: StaleData;
let dupData: DupData;
let postAnswer: () => Response;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
beforeEach(() => {
  calls = [];
  listData = structuredClone(LIST);
  dupData = structuredClone(DUPS);
  postAnswer = () => json({ runId: 5 }, 202);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url });
      if (url === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0 } });
      if (url.startsWith('/api/admin/stale/duplicates')) return json(dupData);
      if (url === '/api/admin/stale/sizes' && method === 'POST') return postAnswer();
      if (url.startsWith('/api/admin/stale')) return json(listData);
      return json({ error: { code: 'NOT_FOUND', message: 'x', details: null } }, 404);
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(path = '/admin/stale') {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1, name: 'المحتوى الراكد وتوفير المساحة' });
  await screen.findByRole('region', { name: 'الأحجام' });
  return router;
}
const lists = () => calls.filter((c) => c.method === 'GET' && c.url.startsWith('/api/admin/stale?')).map((c) => Object.fromEntries(new URL(c.url, 'http://x').searchParams));
const lastList = () => lists().at(-1);
const rowOf = (name: string) => screen.getByRole('link', { name }).closest('tr') as HTMLElement;

describe('the page and its place in /admin', () => {
  it('is one of the admin pages, under its full name, and says it only reports', async () => {
    expect(ADMIN_PAGES.find((p) => p.path === 'stale')).toMatchObject({ label: 'المحتوى الراكد وتوفير المساحة', task: 'T127' });
    await open();
    const about = screen.getByText(/تقرير للقراءة فقط: لا شيء يُحذف من هنا/);
    expect(within(about).getByRole('link', { name: 'تحديث المكتبة' }).getAttribute('href')).toBe('/admin/scan');
    // nothing on the page deletes, moves or hides
    expect(screen.queryByRole('button', { name: /حذف|احذف|إزالة|نقل/ })).toBeNull();
    const tabs = screen.getByRole('group', { name: 'القائمة' });
    expect(within(tabs).getAllByRole('button').map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['المحتوى الراكد', 'true'], ['المكررات', 'false']]);
  });
});

describe('المحتوى الراكد', () => {
  it('asks for the stale titles as the owner\'s defaults say, the largest first', async () => {
    await open();
    expect(lists()[0]).toEqual({ state: 'stale', days: '90', grace: '30', sort: 'size', offset: '0', limit: '50' });
  });

  it('above the list: the room all that match would free, how many they are, and how many sizes are estimates', async () => {
    await open();
    const total = screen.getByRole('region', { name: 'إجمالي المساحة القابلة للتوفير' });
    expect(within(total).getByText('168 جيجابايت')).toBeTruthy();
    expect(within(total).getByText('في 3 أعمال تطابق هذه الشروط. منها 1 بحجم تقديري لم يُقَس بعد.')).toBeTruthy();
  });

  it('the total is the one the server made for every page, not the sum of the rows shown; a library subscribers do not see is said so', async () => {
    Object.assign(listData, { total: 120, nextOffset: 50, totalBytes: 900 * GB, estimated: 0 });
    (listData.items[1] as StaleItem).section = { id: 3, name: 'أفلام قديمة', status: 'hidden' };
    await open();
    const total = screen.getByRole('region', { name: 'إجمالي المساحة القابلة للتوفير' });
    expect(within(total).getByText('900 جيجابايت')).toBeTruthy();
    expect(within(total).getByText('في 120 عملاً تطابق هذه الشروط.')).toBeTruthy();
    expect(rowOf('الكبير').querySelector('td')?.textContent).toBe('الكبيرفيلم · 2010 · أفلام قديمة (غير ظاهر)');
    expect(rowOf('القديم').querySelector('td')?.textContent).toBe('القديمفيلم · 2010 · الأفلام العربية');
  });

  it('each row: the title and its library, its size and how it is known, its viewings, its last one, when it was added, its path', async () => {
    await open();
    const series = rowOf('مسلسل راكد');
    expect(within(series).getByRole('link', { name: 'مسلسل راكد' }).getAttribute('href')).toBe(`/title/${'b'.repeat(32)}`);
    expect(series.querySelector('td')?.textContent).toBe('مسلسل راكدمسلسل · 2024 – 2026 · 30 حلقة · المسلسلات');
    expect(within(series).getByText('2024 – 2026').getAttribute('dir')).toBe('ltr');
    expect(within(series).getByText('120 جيجابايت')).toBeTruthy();
    expect(within(series).getByText('تقديري')).toBeTruthy();
    expect(within(series).getByText('المجلد كله: 64 ملفاً')).toBeTruthy();
    expect(within(series).getByText('لم يُشاهد أبداً')).toBeTruthy();
    // the path left to right, each folder name by itself: an Arabic name never turns the order of the folders round
    const path = within(series).getByTitle(N('sa7-05/tv/2024/مسلسل راكد'));
    expect([path.getAttribute('dir'), path.textContent]).toEqual(['ltr', N('sa7-05/tv/2024/مسلسل راكد')]);
    expect([...path.querySelectorAll('bdi')].map((b) => b.textContent)).toEqual(['', '', '192.168.50.233', 'sa7-05', 'tv', '2024', 'مسلسل راكد']);

    const old = rowOf('القديم');
    expect([...old.querySelectorAll('td')].slice(1, 5).map((td) => td.textContent)).toEqual(['8 جيجابايتملف واحد', '3 مشاهدات', '20 مايو 2026', '1 نوفمبر 2025']);
    expect(within(rowOf('الكبير')).queryByText('تقديري')).toBeNull();
  });

  it('"نسخ المسار" puts the path on the clipboard exactly as it is on the NAS, and says so', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'نسخ مسار مسلسل راكد' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('\\\\192.168.50.233\\sa7-05\\tv\\2024\\مسلسل راكد'));
    expect(await within(rowOf('مسلسل راكد')).findByText('نُسخ ✓')).toBeTruthy();
    expect(within(rowOf('الكبير')).getByRole('button', { name: 'نسخ مسار الكبير' }).textContent).toBe('نسخ المسار');
  });

  it('copying where the clipboard is refused (an address that is not "secure"): the older way, and a word when that fails too', async () => {
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: async () => Promise.reject(new Error('NotAllowedError')) } });
    const exec = vi.fn(() => true);
    Object.assign(document, { execCommand: exec });
    expect(await copyText('\\\\nas\\a')).toBe(true);
    expect(exec).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea'), 'nothing is left in the page').toBeNull();
    exec.mockReturnValue(false);
    expect(await copyText('x')).toBe(false);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'نسخ مسار الكبير' }));
    expect((await within(rowOf('الكبير')).findByRole('alert')).textContent).toBe('تعذّر النسخ؛ حدّد المسار وانسخه بيدك.');
  });

  it('says since when viewings are counted, and what "never" means', async () => {
    await open();
    expect(screen.getByText(/المشاهدات تُعدّ منذ/).textContent).toContain('4 ديسمبر 2026');
    expect(screen.getByText(/«لم يُشاهد أبداً» معناها: منذ ذلك اليوم/)).toBeTruthy();
    // 90 days asked, and the log is two days old
    expect(screen.getByText('المدة التي اخترتها أطول من عمر السجل (2 يوماً): لا يُعرف ما شوهد قبله.')).toBeTruthy();
  });

  it('no warning once the log is older than the time asked; and a word when nothing was ever counted', async () => {
    listData.viewsSince = '2026-01-01T00:00:00.000Z';
    await open();
    expect(screen.queryByText(/أطول من عمر السجل/)).toBeNull();
  });
  it('nothing counted yet: every title is "never watched", and the page says not to judge by it', async () => {
    listData.viewsSince = null;
    await open();
    expect(screen.getByText('لم تُسجَّل أي مشاهدة بعد، فكل الأعمال «لم تُشاهد». انتظر حتى يمتلئ السجل قبل أن تحكم.')).toBeTruthy();
  });

  it('the library and the share, each with what it holds', async () => {
    const router = await open();
    const lib = screen.getByRole('combobox', { name: 'المكتبة' }) as HTMLSelectElement;
    expect([...lib.options].map((o) => o.textContent)).toEqual(['كل المكتبات', 'المسلسلات (120 جيجابايت)', 'الأفلام العربية (48 جيجابايت)']);
    fireEvent.change(lib, { target: { value: '1' } });
    await waitFor(() => expect(lastList()).toMatchObject({ section: '1' }));
    const share = screen.getByRole('combobox', { name: 'القرص' }) as HTMLSelectElement;
    expect([...share.options].map((o) => o.textContent)).toEqual(['كل الأقراص', 'sa7-02 (48 جيجابايت)', 'sa7-05 (120 جيجابايت)']);
    fireEvent.change(share, { target: { value: 'sa7-05' } });
    await waitFor(() => expect(lastList()).toMatchObject({ section: '1', share: 'sa7-05' }));
    expect(router.state.location.search).toBe('?section=1&share=sa7-05');
    fireEvent.change(lib, { target: { value: '' } });
    await waitFor(() => expect(lastList()).not.toHaveProperty('section'));
  });

  it('how stale: never, or left for a time the owner writes himself, in days or months', async () => {
    const router = await open();
    const state = screen.getByRole('combobox', { name: 'حالة الركود' }) as HTMLSelectElement;
    expect([...state.options].map((o) => o.textContent)).toEqual(['لم يُشاهد أبداً، أو لم يُشاهد منذ المدة', 'لم يُشاهد أبداً', 'شوهد ثم تُرك منذ المدة', 'كل الأعمال']);
    const n = screen.getByLabelText('المدة: أكثر من') as HTMLInputElement;
    expect(n.value).toBe('90');
    fireEvent.change(n, { target: { value: '45' } });
    await waitFor(() => expect(lastList()).toMatchObject({ state: 'stale', days: '45' }));
    // months: a number that is no whole count of months is kept as written (45 days -> 45 months), and sent as days
    const unit = () => screen.getByRole('combobox', { name: 'وحدة المدة' });
    fireEvent.change(unit(), { target: { value: 'm' } });
    await waitFor(() => expect(lastList()).toMatchObject({ days: '1350' }));
    expect((screen.getByLabelText('المدة: أكثر من') as HTMLInputElement).value).toBe('45');
    // a whole count of months is the same time in the other unit: 2 months are 60 days, and back
    fireEvent.change(screen.getByLabelText('المدة: أكثر من'), { target: { value: '2' } });
    await waitFor(() => expect(lastList()).toMatchObject({ days: '60' }));
    fireEvent.change(unit(), { target: { value: 'd' } });
    await waitFor(() => expect(router.state.location.search).toBe('?n=60'));
    fireEvent.change(unit(), { target: { value: 'm' } });
    await waitFor(() => expect(router.state.location.search).toBe('?n=2&unit=m'));
    expect(lastList()).toMatchObject({ days: '60' });
    fireEvent.change(screen.getByLabelText('المدة: أكثر من'), { target: { value: '6' } });
    await waitFor(() => expect(lastList()).toMatchObject({ days: '180' }));
    expect(router.state.location.search).toBe('?n=6&unit=m');
    // a number that is none changes nothing
    const before = lists().length;
    fireEvent.change(screen.getByLabelText('المدة: أكثر من'), { target: { value: '0' } });
    fireEvent.change(screen.getByLabelText('المدة: أكثر من'), { target: { value: '' } });
    expect(lists()).toHaveLength(before);

    fireEvent.change(state, { target: { value: 'older' } });
    await waitFor(() => expect(lastList()).toMatchObject({ state: 'older', days: '180' }));
    // "never" and "all" have no time to write
    fireEvent.change(state, { target: { value: 'never' } });
    await waitFor(() => expect(lastList()).toMatchObject({ state: 'never' }));
    expect(screen.queryByLabelText('المدة: أكثر من')).toBeNull();
    expect(screen.queryByText(/أطول من عمر السجل/)).toBeNull();
  });

  it('the grace of what was just added: 30, 60, 90, any number of days, or none', async () => {
    const router = await open();
    const group = screen.getByRole('group', { name: 'فترة السماح للمضاف حديثاً' });
    const input = within(group).getByLabelText('استبعد ما أُضيف خلال آخر') as HTMLInputElement;
    expect(input.value).toBe('30');
    expect(within(group).getByRole('button', { name: '30' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(group).getByRole('button', { name: '90' }));
    await waitFor(() => expect(lastList()).toMatchObject({ grace: '90' }));
    fireEvent.change(input, { target: { value: '14' } });
    await waitFor(() => expect(lastList()).toMatchObject({ grace: '14' }));
    expect(within(group).getAllByRole('button').filter((b) => b.getAttribute('aria-pressed') === 'true')).toEqual([]);
    fireEvent.click(within(group).getByRole('button', { name: 'بلا استبعاد' }));
    await waitFor(() => expect(lastList()).toMatchObject({ grace: '0' }));
    expect(router.state.location.search).toBe('?grace=0');
    expect((within(group).getByLabelText('استبعد ما أُضيف خلال آخر') as HTMLInputElement).value).toBe('0');
    fireEvent.click(within(group).getByRole('button', { name: '30' }));
    await waitFor(() => expect(lastList()).toMatchObject({ grace: '30' }));
    expect(router.state.location.search).toBe('');
  });

  it('other orders: what was watched longest ago, the fewest viewings, the oldest additions, the name', async () => {
    await open();
    const sort = screen.getByRole('combobox', { name: 'الترتيب' }) as HTMLSelectElement;
    expect([...sort.options].map((o) => o.textContent)).toEqual(['الأكبر حجماً', 'الأقدم مشاهدةً', 'الأقل مشاهدةً', 'الأقدم إضافةً', 'الاسم']);
    fireEvent.change(sort, { target: { value: 'views' } });
    await waitFor(() => expect(lastList()).toMatchObject({ sort: 'views', order: 'asc' }));
    fireEvent.change(sort, { target: { value: 'added' } });
    await waitFor(() => expect(lastList()).toMatchObject({ sort: 'added', order: 'asc' }));
    fireEvent.change(sort, { target: { value: 'last' } });
    await waitFor(() => expect(lastList()).toMatchObject({ sort: 'last' }));
    expect(lastList()).not.toHaveProperty('order');
  });

  it('what is chosen is in the address: a reload keeps it; anything odd there is left out', async () => {
    await open('/admin/stale?section=2&share=sa7-05&state=older&n=4&unit=m&grace=60&sort=name&offset=50');
    expect(lists()[0]).toEqual({ state: 'older', days: '120', grace: '60', sort: 'name', section: '2', share: 'sa7-05', offset: '50', limit: '50' });
    expect((screen.getByRole('combobox', { name: 'المكتبة' }) as HTMLSelectElement).value).toBe('2');
    expect((screen.getByLabelText('المدة: أكثر من') as HTMLInputElement).value).toBe('4');
  });
  it('odd values in the address fall back to the defaults', async () => {
    await open('/admin/stale?state=x&n=0&grace=-5&sort=bytes&offset=abc&section=x&tab=x');
    expect(lists()[0]).toEqual({ state: 'stale', days: '90', grace: '30', sort: 'size', offset: '0', limit: '50' });
  });

  it('page by page, and a change of a filter goes back to the first', async () => {
    listData.total = 120;
    listData.nextOffset = 50;
    const router = await open();
    const pages = screen.getByRole('navigation', { name: 'الصفحات' });
    expect(within(pages).getByText('1–3 من 120')).toBeTruthy();
    expect((within(pages).getByRole('button', { name: 'السابق' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(pages).getByRole('button', { name: 'التالي' }));
    await waitFor(() => expect(lastList()).toMatchObject({ offset: '50' }));
    expect(router.state.location.search).toBe('?offset=50');
    fireEvent.click(within(screen.getByRole('navigation', { name: 'الصفحات' })).getByRole('button', { name: 'السابق' }));
    await waitFor(() => expect(lastList()).toMatchObject({ offset: '0' }));
    expect(router.state.location.search).toBe('');
    fireEvent.click(within(screen.getByRole('navigation', { name: 'الصفحات' })).getByRole('button', { name: 'التالي' }));
    await waitFor(() => expect(router.state.location.search).toBe('?offset=50'));
    fireEvent.change(screen.getByRole('combobox', { name: 'حالة الركود' }), { target: { value: 'never' } });
    await waitFor(() => expect(router.state.location.search).toBe('?state=never'));
  });

  it('nothing matches: said so, with no table and no total', async () => {
    Object.assign(listData, { items: [], total: 0, totalBytes: 0, estimated: 0 });
    await open();
    const total = screen.getByRole('region', { name: 'إجمالي المساحة القابلة للتوفير' });
    expect(within(total).getByText('لا أعمال بهذه الشروط.')).toBeTruthy();
    expect(within(total).getByText('—')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('navigation', { name: 'الصفحات' })).toBeNull();
  });

  it('a title not found where the catalogue says, and one whose size is "at least", are told apart', async () => {
    listData.items = [item({ sizeState: 'missing', bytes: 0, files: 0 }), item({ id: 'c'.repeat(32), name: 'ناقص', sizeState: 'partial' })];
    listData.missing = 1;
    await open();
    expect(within(rowOf('الكبير')).getByText('غير موجود على الـ NAS')).toBeTruthy();
    expect(within(rowOf('ناقص')).getByText('على الأقل')).toBeTruthy();
    expect(screen.getByText(/و1 غير موجود في مساره \(لا يُحسب\)/)).toBeTruthy();
  });
});

describe('the sizes and "تحديث الأحجام"', () => {
  const bar = () => screen.getByRole('region', { name: 'الأحجام' });

  it('says how many are measured and when, and what the rest are', async () => {
    await open();
    expect(within(bar()).getByText('قيس 2 من 3 أعمال، و1 بحجم تقديري من الفهرس.')).toBeTruthy();
    expect(within(bar()).getByText(/آخر قياس ليلي: 6 ديسمبر/).textContent).toContain('اكتمل (3 عملاً)');
  });

  it('the button starts a measure and the page follows it', async () => {
    await open();
    const before = lists().length;
    // (what the list answers once the run has started)
    listData.sizes.running = { runId: 5, startedAt: '2026-12-06T12:00:00.000Z', total: 3, done: 1 };
    fireEvent.click(within(bar()).getByRole('button', { name: 'تحديث الأحجام' }));
    await waitFor(() => expect(calls.filter((c) => c.method === 'POST' && c.url === '/api/admin/stale/sizes')).toHaveLength(1));
    // the list is asked again, and now says a run is going
    await waitFor(() => expect(lists().length).toBeGreaterThan(before));
    expect((await within(bar()).findByRole('status')).textContent).toContain('يُقاس الآن: 1 من 3');
  });

  it('while a measure runs: how far it is, and no second start', async () => {
    listData.sizes.running = { runId: 5, startedAt: '2026-12-06T12:00:00.000Z', total: 300, done: 120 };
    await open();
    expect(within(bar()).getByRole('status').textContent).toBe('يُقاس الآن: 120 من 300. الصفحة تعمل أثناء القياس، والأرقام تتحدث وحدها.');
    const b = within(bar()).getByRole('button', { name: 'يُقاس الآن…' }) as HTMLButtonElement;
    expect(b.disabled).toBe(true);
  });

  it('a start that is refused says why', async () => {
    postAnswer = () => json({ error: { code: 'CONFLICT', message: 'قياس الأحجام جارٍ الآن، انتظر انتهاءه.', details: null } }, 409);
    await open();
    fireEvent.click(within(bar()).getByRole('button', { name: 'تحديث الأحجام' }));
    expect((await within(bar()).findByRole('alert')).textContent).toBe('قياس الأحجام جارٍ الآن، انتظر انتهاءه.');
  });

  it('never measured yet: says the numbers are estimates and when they will be measured; a run that did not finish, failed or was cut', async () => {
    listData.sizes = { available: true, counts: { estimated: 3, measured: 0, partial: 0, missing: 0 }, running: null, last: null };
    await open();
    expect(within(bar()).getByText('قيس 0 من 3 أعمال، و3 بحجم تقديري من الفهرس.')).toBeTruthy();
    expect(within(bar()).getByText('لم تُقَس الأحجام بعد: الأرقام تقدير من الفهرس. القياس يجري كل ليلة بعد تحديث المكتبة، أو الآن بالزر.')).toBeTruthy();
  });
  it.each([
    ['partial', 'لم يكتمل: 40 من 90، ويُكمل في القياس التالي'],
    ['failed', 'فشل: لم يجب الـ NAS'],
    ['interrupted', 'قطعه توقف الخلفية'],
  ])('the last run %s', async (status, text) => {
    listData.sizes.last = { runId: 4, source: 'admin', status, startedAt: '2026-12-06T10:00:00.000Z', finishedAt: null, total: 90, done: 40, bytes: 1, message: 'x' };
    await open();
    expect(within(bar()).getByText(/آخر قياس من اللوحة/).textContent).toContain(text);
  });

  it('a backend that runs without the measuring shows what there is, with no button', async () => {
    listData.sizes.available = false;
    await open();
    expect(within(bar()).queryByRole('button')).toBeNull();
  });
});

describe('المكررات', () => {
  const group = (name: string) => screen.getByRole('region', { name });

  it('asks for the duplicates; above: what the copies beside the largest take, and what is most likely not a copy', async () => {
    await open('/admin/stale?tab=dups');
    expect(calls.some((c) => c.url === '/api/admin/stale/duplicates')).toBe(true);
    expect(lists()).toEqual([]);
    const extra = screen.getByRole('region', { name: 'ما تأخذه النسخ الزائدة' });
    expect(within(extra).getByText('4 جيجابايت')).toBeTruthy();
    expect(within(extra).getByText('عمل واحد بأكثر من نسخة: هذا ما يتحرر إن أبقيت أكبر نسخة من كل عمل. وعمل واحد في آخر القائمة الأرجح أنها أجزاء لا نسخ، ولم تُحسب.')).toBeTruthy();
  });

  it('a film in two libraries: why they are one work, each copy with its library, quality, size, viewings and path', async () => {
    await open('/admin/stale?tab=dups');
    const g = group('الرسالة');
    expect(within(g).getByText(/فيلم · نسختان · رقم TMDB نفسه/).textContent).toContain('(12345)');
    expect(within(g).getByText('الزائد:').textContent).toBe('الزائد: 4 جيجابايت');
    const copies = within(g).getAllByRole('listitem');
    expect(copies).toHaveLength(2);
    expect(copies[0]?.textContent).toContain('12 جيجابايت');
    expect(copies[0]?.textContent).toContain('أفلام قديمة (غير ظاهر) · The Message · 1976 · 1080p');
    expect(copies[0]?.textContent).toContain('لم يُشاهد');
    expect(copies[1]?.textContent).toContain('9 مشاهدات، آخرها 3 ديسمبر 2026');
    expect(within(copies[0] as HTMLElement).getByTitle(N('sa7-08/old/The Message.mkv')).getAttribute('dir')).toBe('ltr');
    expect(within(g).queryByRole('note'), 'the caution is for series').toBeNull();
  });

  it('copying a copy\'s path', async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    await open('/admin/stale?tab=dups');
    fireEvent.click(screen.getByRole('button', { name: 'نسخ مسار The Message، أفلام قديمة' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('\\\\192.168.50.233\\sa7-08\\old\\The Message.mkv'));
  });

  it('a series in two year folders with no episode in common is said to be parts, not copies, and nothing is counted for it', async () => {
    await open('/admin/stale?tab=dups');
    const g = group('ليالي الحصن');
    expect(within(g).getByText('أجزاء على الأرجح، لا نسخ')).toBeTruthy();
    expect(within(g).queryByText('الزائد:')).toBeNull();
    expect(within(g).getByRole('note').textContent).toBe('لا حلقة مشتركة بين هذه المجلدات: مسلسل واحد وُضع كل جزء منه في مجلد (مجلد لكل سنة مثلاً). لا تحذف شيئاً منها على أنه مكرر.');
    const copies = within(g).getAllByRole('listitem');
    expect(copies[0]?.textContent).toContain('المسلسلات · 2024 – 2026 · 10 حلقات');
    expect(copies[1]?.textContent).toContain('المسلسلات · 2024 · 30 حلقة');
  });

  it('series that do share episodes: how many, and a caution all the same', async () => {
    const g = dupData.groups[1] as DupData['groups'][number];
    g.parts = false;
    g.copies[0] = { ...(g.copies[0] as DupData['groups'][number]['copies'][number]), sharedEpisodes: 10 };
    g.copies[1] = { ...(g.copies[1] as DupData['groups'][number]['copies'][number]), sharedEpisodes: 10 };
    await open('/admin/stale?tab=dups');
    const el = group('ليالي الحصن');
    expect(within(el).getByRole('note').textContent).toBe('مسلسل: قد تكون «النسخ» أجزاء مختلفة رُقّمت حلقاتها بالأرقام نفسها. قارن مجلد السنة وعدد الحلقات قبل أي حذف.');
    expect(within(el).getAllByRole('listitem')[0]?.textContent).toContain('10 حلقات (10 منها في نسخة أخرى)');
    expect(within(el).getByText('الزائد:').textContent).toBe('الزائد: 30 جيجابايت');
  });

  it('a film held as several versions: each file with its own size; the viewings are the film\'s', async () => {
    dupData.groups = [{
      kind: 'movie', name: 'فيلم بنسختين', reason: 'versions', parts: false, tmdbId: '71', totalBytes: 14 * GB, extraBytes: 2 * GB,
      copies: ['b 1080p.mkv', 'a 720p.mp4'].map((f, i) => ({
        id: 'd'.repeat(32), name: 'فيلم بنسختين', year: 2020, latestYear: 2020, section: { id: 1, name: 'الأفلام العربية', status: 'active' }, quality: i ? '720p' : '1080p', unit: 'files' as const,
        path: N(`sa7-02/الافلام/فيلم بنسختين/${f}`), share: 'sa7-02', bytes: (i ? 2 : 12) * GB, files: 1, sizeState: 'estimated' as const, seasonCount: null, episodeCount: null, sharedEpisodes: null,
        views: 5, lastViewAt: '2026-12-01T18:00:00.000Z', addedAt: '2025-01-01T00:00:00.000Z',
      })),
    }];
    Object.assign(dupData, { total: 1, partsGroups: 0, extraBytes: 2 * GB });
    await open('/admin/stale?tab=dups');
    const g = group('فيلم بنسختين');
    expect(within(g).getByText(/فيلم · نسختان · عدة نسخ للفيلم نفسه/).textContent).toBe('فيلم · نسختان · عدة نسخ للفيلم نفسه');
    const copies = within(g).getAllByRole('listitem');
    expect(copies[0]?.textContent).toContain('12 جيجابايت');
    expect(copies[0]?.textContent).toContain('5 مشاهدات، آخرها 1 ديسمبر 2026 (للفيلم كله)');
    expect(copies[1]?.textContent).not.toContain('للفيلم كله');
    expect(within(g).queryByText('تقديري'), 'a file\'s size is the one Jellyfin read').toBeNull();
  });

  it('the library and the share narrow it; switching lists keeps them', async () => {
    const router = await open('/admin/stale?tab=dups');
    fireEvent.change(screen.getByRole('combobox', { name: 'القرص' }), { target: { value: 'sa7-02' } });
    await waitFor(() => expect(calls.at(-1)?.url).toBe('/api/admin/stale/duplicates?share=sa7-02'));
    fireEvent.click(within(screen.getByRole('group', { name: 'القائمة' })).getByRole('button', { name: 'المحتوى الراكد' }));
    await waitFor(() => expect(lastList()).toMatchObject({ share: 'sa7-02' }));
    expect(router.state.location.search).toBe('?share=sa7-02');
    fireEvent.click(within(screen.getByRole('group', { name: 'القائمة' })).getByRole('button', { name: 'المكررات' }));
    await waitFor(() => expect(router.state.location.search).toBe('?share=sa7-02&tab=dups'));
  });

  it('nothing is there twice: said so', async () => {
    Object.assign(dupData, { groups: [], total: 0, extraBytes: 0, partsGroups: 0 });
    await open('/admin/stale?tab=dups');
    const extra = screen.getByRole('region', { name: 'ما تأخذه النسخ الزائدة' });
    expect(within(extra).getByText('لا أعمال مكررة.')).toBeTruthy();
    expect(within(extra).getByText('—')).toBeTruthy();
  });

  it('a copy with nothing on the NAS is shown without a path to copy', async () => {
    const c = (dupData.groups[0] as DupData['groups'][number]).copies[1] as DupData['groups'][number]['copies'][number];
    Object.assign(c, { path: null, bytes: null, sizeState: null, unit: null, share: null, files: null });
    await open('/admin/stale?tab=dups');
    const copies = within(group('الرسالة')).getAllByRole('listitem');
    expect(copies[1]?.textContent).toContain('ليس له ملف على الـ NAS في الفهرس.');
    expect(within(copies[1] as HTMLElement).queryByRole('button')).toBeNull();
  });
});
