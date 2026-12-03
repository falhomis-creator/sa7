// T106 — The owner's picks page (FR-902; contract 6.7): finding a work and adding it with a note,
// what each line says, off and on, the note, the order, removing, and the server's refusals.
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_PAGES } from '../src/admin/nav';
import { aboutTitle, errorLines, NOTE_MAX, type AdminPick } from '../src/admin/Picks';
import { routes } from '../src/app/router';
import { ApiError } from '../src/lib/api';
import { makeQueryClient } from '../src/lib/queryClient';

const id = (n: number) => n.toString(16).padStart(32, '0');
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const pick = (n: number, name: string | null, more: Partial<AdminPick> = {}): AdminPick => ({
  id: n, titleId: id(n), note: null, active: true,
  title: name === null ? null : { name, kind: 'movie', year: 1985, rating: 8.4, section: 'الأفلام العربية', visible: true },
  ...more,
});
const FOUND = [
  { id: id(1), name: 'الكيف', kind: 'movie', year: 1985, section: 'الأفلام العربية', visible: true },
  { id: id(7), name: 'غربة البن', kind: 'series', year: 2021, section: 'المسلسلات اليمنية', visible: true },
  { id: id(8), name: 'الكيف 2', kind: 'movie', year: null, section: 'قسم موقوف', visible: false },
];
let picks: AdminPick[];
let found: typeof FOUND;
let calls: { method: string; url: string; body: unknown }[];
let searches: string[];
let next: (() => Response) | null;
let searchAnswer: (() => Response) | null;

beforeEach(() => {
  picks = [];
  found = FOUND;
  calls = [];
  searches = [];
  next = null;
  searchAnswer = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      const u = new URL(url, 'http://x');
      if (u.pathname === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0 } });
      if (method === 'GET' && u.pathname === '/api/admin/picks') return json({ items: picks });
      if (method === 'GET' && u.pathname === '/api/admin/titles') return (searches.push(u.searchParams.get('q') ?? ''), searchAnswer?.() ?? json({ items: found }));
      if (method !== 'GET') {
        calls.push({ method, url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
        return next?.() ?? json({});
      }
      return json({});
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function open() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/admin/picks'] })} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1, name: 'مختارات الإدارة' });
}
const list = () => screen.getByRole('list', { name: 'المختارات' });
const row = (name: string) => within(list()).getByRole('listitem', { name });
async function search(text: string) {
  fireEvent.change(screen.getByLabelText('اسم العمل'), { target: { value: text } });
  fireEvent.click(within(screen.getByRole('search', { name: 'ابحث عن عمل لإضافته' })).getByRole('button', { name: 'ابحث' }));
  return screen.findByRole('list', { name: 'نتائج المكتبة' });
}

describe('the page', () => {
  it('is in the panel\'s menu, built', async () => {
    expect(ADMIN_PAGES.find((p) => p.path === 'picks')).toMatchObject({ label: 'المختارات', task: 'T106' });
    await open();
    expect(screen.queryByText(/قيد البناء/)).toBeNull();
    expect(screen.getByRole('link', { name: 'المختارات' }).getAttribute('href')).toBe('/admin/picks');
  });

  it('nothing picked yet: says so and where to start', async () => {
    await open();
    expect(screen.getByText('لا مختارات بعد. ابحث عن عمل في الأعلى وأضفه.')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'المختارات' })).toBeNull();
  });

  it('each line: the work, what tells it from another, its note, and whether it is suggested now', async () => {
    picks = [
      pick(1, 'الكيف', { note: 'من كلاسيكيات الثمانينات' }),
      pick(2, 'غربة البن', { title: { name: 'غربة البن', kind: 'series', year: 2021, rating: null, section: 'المسلسلات اليمنية', visible: true }, active: false }),
      pick(3, 'فيلم مخفي', { title: { name: 'فيلم مخفي', kind: 'movie', year: null, rating: 6, section: 'الأفلام العربية', visible: false } }),
      pick(4, null, { note: 'كان هنا' }),
    ];
    await open();
    expect(within(list()).getAllByRole('listitem').map((li) => li.getAttribute('aria-label'))).toEqual(['الكيف', 'غربة البن', 'فيلم مخفي', 'عمل لم يعد في المكتبة']);
    expect(within(row('الكيف')).getByText('فيلم · 1985 · ★ 8.4 · الأفلام العربية')).toBeTruthy();
    expect(within(row('الكيف')).getByText('من كلاسيكيات الثمانينات')).toBeTruthy();
    expect(within(row('الكيف')).getByText('يُقترح')).toBeTruthy();
    expect(within(row('غربة البن')).getByText('مسلسل · 2021 · المسلسلات اليمنية')).toBeTruthy();
    expect(within(row('غربة البن')).getByText('موقوف')).toBeTruthy();
    expect(within(row('فيلم مخفي')).getByText('غير ظاهر للمشتركين')).toBeTruthy();
    const gone = row('عمل لم يعد في المكتبة');
    expect(within(gone).getByText('خرج من المكتبة')).toBeTruthy();
    expect(within(gone).getByText(id(4))).toBeTruthy();
    // 4 in the list, one of them suggested now
    expect(screen.getByRole('heading', { level: 2, name: /المختارات \(4\)/ }).textContent).toContain('يُقترح منها الآن 1');
  });

  it('all of them suggested: the count alone', async () => {
    picks = [pick(1, 'الكيف'), pick(2, 'ب')];
    await open();
    expect(screen.getByRole('heading', { level: 2, name: /المختارات/ }).textContent).toBe('المختارات (2)');
  });

  it('aboutTitle leaves out what is not known', () => {
    expect(aboutTitle({ kind: 'audio', year: null, rating: null, section: 'الشيلات' })).toBe('صوت · الشيلات');
    expect(aboutTitle({ kind: 'video', year: 2020, rating: 0, section: 'ق' })).toBe('مقطع · 2020 · ق');
    expect(aboutTitle({ kind: 'x', year: 2020, section: 'ق' })).toBe('x · 2020 · ق');
  });
});

describe('adding a work', () => {
  it('nothing is asked before a search; the search asks the library by what was written, trimmed', async () => {
    await open();
    expect(searches).toEqual([]);
    expect(screen.queryByRole('list', { name: 'نتائج المكتبة' })).toBeNull();
    const results = await search('  الكيف ');
    expect(searches).toEqual(['الكيف']);
    expect(within(results).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'الكيف · فيلم · 1985 · الأفلام العربيةأضف',
      'غربة البن · مسلسل · 2021 · المسلسلات اليمنيةأضف',
      'الكيف 2 · فيلم · قسم موقوف · غير ظاهرأضف',
    ]);
  });

  it('"أضف" sends the work with the note written, says so, and asks the list again', async () => {
    await open();
    const results = await search('غربة');
    fireEvent.change(screen.getByLabelText('ملاحظة للعمل المضاف (اختيارية)'), { target: { value: '  كوميديا يمنية خفيفة ' } });
    picks = [pick(7, 'غربة البن', { note: 'كوميديا يمنية خفيفة' })];
    fireEvent.click(within(results).getByRole('button', { name: 'أضف: غربة البن' }));
    expect((await screen.findByRole('status')).textContent).toBe('أُضيف «غربة البن» إلى المختارات.');
    expect(calls).toEqual([{ method: 'POST', url: '/api/admin/picks', body: { titleId: id(7), note: 'كوميديا يمنية خفيفة' } }]);
    await waitFor(() => expect(row('غربة البن')).toBeTruthy());
    // the note is for that one work: empty again for the next
    expect((screen.getByLabelText('ملاحظة للعمل المضاف (اختيارية)') as HTMLInputElement).value).toBe('');
    // and the work just added cannot be added twice
    expect(within(results).queryByRole('button', { name: 'أضف: غربة البن' })).toBeNull();
  });

  it('no note written: null; a work already picked says so in place of the button', async () => {
    picks = [pick(1, 'الكيف')];
    await open();
    const results = await search('الكيف');
    const lines = within(results).getAllByRole('listitem');
    expect(within(lines[0] as HTMLElement).getByText('في المختارات')).toBeTruthy();
    expect(within(lines[0] as HTMLElement).queryByRole('button')).toBeNull();
    fireEvent.click(within(results).getByRole('button', { name: 'أضف: الكيف 2' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toEqual({ titleId: id(8), note: null });
  });

  it('nothing found: says so, with no note field', async () => {
    found = [];
    await open();
    const results = await search('لا شيء');
    expect(within(results).getByText('لا شيء بهذا الاسم.')).toBeTruthy();
    expect(screen.queryByLabelText('ملاحظة للعمل المضاف (اختيارية)')).toBeNull();
  });

  it('a search that fails says so, and the next one works', async () => {
    await open();
    searchAnswer = () => json({ error: { code: 'VALIDATION', message: 'x', details: null } }, 422);
    fireEvent.change(screen.getByLabelText('اسم العمل'), { target: { value: 'أ' } });
    fireEvent.click(within(screen.getByRole('search', { name: 'ابحث عن عمل لإضافته' })).getByRole('button', { name: 'ابحث' }));
    expect(await screen.findByText('تعذّر البحث، حاول مرة أخرى.')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'نتائج المكتبة' })).toBeNull();
    searchAnswer = null;
    const results = await search('الكيف');
    expect(within(results).getAllByRole('listitem')).toHaveLength(3);
    expect(screen.queryByText('تعذّر البحث، حاول مرة أخرى.')).toBeNull();
  });

  it('the server refuses (already picked from another window, or the list is full): its reason in an alert', async () => {
    await open();
    const results = await search('الكيف');
    next = () => json({ error: { code: 'CONFLICT', message: 'هذا العمل في المختارات من قبل.', details: null } }, 409);
    fireEvent.click(within(results).getByRole('button', { name: 'أضف: الكيف' }));
    expect((await screen.findByRole('alert')).textContent).toBe('هذا العمل في المختارات من قبل.');
    next = () => json({ error: { code: 'VALIDATION', message: 'x', details: { titleId: '300 picks at most' } } }, 422);
    fireEvent.click(within(results).getByRole('button', { name: 'أضف: غربة البن' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('العمل: القائمة ممتلئة؛ احذف عملاً قبل إضافة آخر'));
  });
});

describe('a pick', () => {
  beforeEach(() => {
    picks = [pick(1, 'الكيف', { note: 'أول' }), pick(2, 'غربة البن', { active: false }), pick(3, 'ثالث')];
  });

  it('off and on: sends the opposite of what it is', async () => {
    await open();
    fireEvent.click(within(row('الكيف')).getByRole('button', { name: 'إيقاف: الكيف' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    fireEvent.click(within(row('غربة البن')).getByRole('button', { name: 'تشغيل: غربة البن' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls).toEqual([
      { method: 'PUT', url: '/api/admin/picks/1', body: { active: false } },
      { method: 'PUT', url: '/api/admin/picks/2', body: { active: true } },
    ]);
  });

  it('the note: opens with what is there, saves what changed (spaces squeezed, empty = none), and nothing when it did not change', async () => {
    await open();
    fireEvent.click(within(row('الكيف')).getByRole('button', { name: 'ملاحظة: الكيف' }));
    const form = within(row('الكيف')).getByRole('form', { name: 'ملاحظة الكيف' });
    const field = within(form).getByLabelText('الملاحظة') as HTMLInputElement;
    expect(field.value).toBe('أول');
    expect(field.maxLength).toBe(NOTE_MAX);
    expect(within(form).getByText(`3 / ${NOTE_MAX}`)).toBeTruthy();
    // the same note with spaces around: nothing to save
    fireEvent.change(field, { target: { value: '  أول ' } });
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ' }));
    expect(within(row('الكيف')).queryByRole('form')).toBeNull();
    expect(calls).toEqual([]);
    // changed
    fireEvent.click(within(row('الكيف')).getByRole('button', { name: 'ملاحظة: الكيف' }));
    fireEvent.change(within(row('الكيف')).getByLabelText('الملاحظة'), { target: { value: ' من  كلاسيكيات   الثمانينات ' } });
    fireEvent.click(within(row('الكيف')).getByRole('button', { name: 'حفظ' }));
    expect((await screen.findByRole('status')).textContent).toBe('حُفظت الملاحظة.');
    // emptied
    fireEvent.click(within(row('الكيف')).getByRole('button', { name: 'ملاحظة: الكيف' }));
    fireEvent.change(within(row('الكيف')).getByLabelText('الملاحظة'), { target: { value: '   ' } });
    fireEvent.click(within(row('الكيف')).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls).toEqual([
      { method: 'PUT', url: '/api/admin/picks/1', body: { note: 'من كلاسيكيات الثمانينات' } },
      { method: 'PUT', url: '/api/admin/picks/1', body: { note: null } },
    ]);
  });

  it('"إلغاء" closes the note without saving, and opening it again shows the stored one', async () => {
    await open();
    fireEvent.click(within(row('الكيف')).getByRole('button', { name: 'ملاحظة: الكيف' }));
    fireEvent.change(within(row('الكيف')).getByLabelText('الملاحظة'), { target: { value: 'غير محفوظة' } });
    fireEvent.click(within(row('الكيف')).getByRole('button', { name: 'إلغاء' }));
    expect(calls).toEqual([]);
    expect(within(row('الكيف')).getByText('أول')).toBeTruthy();
    fireEvent.click(within(row('الكيف')).getByRole('button', { name: 'ملاحظة: الكيف' }));
    expect((within(row('الكيف')).getByLabelText('الملاحظة') as HTMLInputElement).value).toBe('أول');
  });

  it('the order: up and down send the whole list; the first cannot go up nor the last down', async () => {
    await open();
    expect((within(row('الكيف')).getByRole('button', { name: 'تقديم: الكيف' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(row('ثالث')).getByRole('button', { name: 'تأخير: ثالث' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(row('ثالث')).getByRole('button', { name: 'تقديم: ثالث' }));
    await waitFor(() => expect(calls).toHaveLength(1));
    fireEvent.click(within(row('الكيف')).getByRole('button', { name: 'تأخير: الكيف' }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(calls).toEqual([
      { method: 'PUT', url: '/api/admin/picks/order', body: { ids: [1, 3, 2] } },
      { method: 'PUT', url: '/api/admin/picks/order', body: { ids: [2, 1, 3] } },
    ]);
  });

  it('removing asks first; "تراجع" removes nothing', async () => {
    await open();
    fireEvent.click(within(row('غربة البن')).getByRole('button', { name: 'حذف: غربة البن' }));
    fireEvent.click(within(row('غربة البن')).getByRole('button', { name: 'تراجع' }));
    expect(calls).toEqual([]);
    fireEvent.click(within(row('غربة البن')).getByRole('button', { name: 'حذف: غربة البن' }));
    picks = picks.filter((p) => p.id !== 2);
    fireEvent.click(within(row('غربة البن')).getByRole('button', { name: 'تأكيد الحذف' }));
    expect((await screen.findByRole('status')).textContent).toBe('حُذف «غربة البن» من المختارات.');
    expect(calls).toEqual([{ method: 'DELETE', url: '/api/admin/picks/2', body: undefined }]);
    await waitFor(() => expect(within(list()).getAllByRole('listitem')).toHaveLength(2));
  });

  it('a work that left the library can still be removed', async () => {
    picks = [pick(4, null)];
    await open();
    fireEvent.click(within(row('عمل لم يعد في المكتبة')).getByRole('button', { name: 'حذف: عمل لم يعد في المكتبة' }));
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد الحذف' }));
    await waitFor(() => expect(calls).toEqual([{ method: 'DELETE', url: '/api/admin/picks/4', body: undefined }]));
  });
});

describe('errorLines', () => {
  it('the server\'s reasons in Arabic, by field; its own message otherwise', () => {
    const e = (details: unknown, message = 'م') => new ApiError('VALIDATION', message, 422, details);
    expect(NOTE_MAX).toBe(120); // the server's own limit (backend/src/stats/picks.ts)
    expect(errorLines(e({ note: '120 characters at most' }))).toEqual(['الملاحظة: 120 حرفاً على الأكثر']);
    expect(errorLines(e({ ids: 'every pick exactly once' }))).toEqual(['الترتيب: تغيّرت القائمة، أعد المحاولة']);
    expect(errorLines(e({ other: 'something' }))).toEqual(['other: something']);
    expect(errorLines(e(null, 'هذا العمل غير موجود في الفهرس.'))).toEqual(['هذا العمل غير موجود في الفهرس.']);
    expect(errorLines(new Error('x'))).toEqual(['حدث خطأ، حاول مرة أخرى.']);
  });
});
