// Decision ق-02 — The "مجلدات الـ NAS" admin page and its alert (contract 6.8).
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { alertsOf, countFor, titleWith } from '../src/admin/Alerts';
import type { AdminMe } from '../src/admin/api';
import { filesText, IDLE_EVERY_MS, RUNNING_EVERY_MS, yemenStamp, type NasFolder, type NasFoldersData } from '../src/admin/NasFolders';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';

const folder = (o: Partial<NasFolder>): NasFolder => ({
  id: 1,
  name: '2027',
  path: '\\\\192.168.50.233\\sa7-04\\مسلسلات\\المسلسلات الهندية\\2027',
  share: 'sa7-04',
  status: 'new',
  origin: 'scan',
  mediaFiles: 12,
  countedAll: true,
  siblingLibrary: 'المسلسلات الهندية',
  hint: { kind: 'batch', batch: 4, library: 'المسلسلات الهندية', command: 'node deploy\\verify\\jf-libraries.mjs --batch=4' },
  link: null, // a backend without the operations of ق-05 (those are in nas-link-admin.test.tsx)
  firstSeenAt: '2026-12-05T01:05:00.000Z',
  lastSeenAt: '2026-12-05T01:05:00.000Z',
  decidedAt: null,
  decidedBy: null,
  ...o,
});
const DATA: NasFoldersData = {
  enabled: true,
  shares: ['sa7-02', 'sa7-04'],
  ignore: ['NVR', 'قسم الجوال'],
  running: null,
  last: { scanId: 7, source: 'nightly', startedAt: '2026-12-05T01:05:00.000Z', finishedAt: '2026-12-05T01:05:20.000Z', status: 'ok', foldersRead: 214, foundNew: 1, message: null },
  counts: { new: 1, known: 2, ignored: 1 },
  linking: null,
  folders: [
    folder({}),
    folder({ id: 2, name: 'وادي الذئاب', path: '\\\\192.168.50.233\\sa7-06\\قسم التركي المترجم\\وادي الذئاب', share: 'sa7-06', status: 'known', origin: 'baseline', mediaFiles: 300, countedAll: false, hint: { kind: 'excepted', batch: 7, library: 'المسلسلات التركية المترجمة' } }),
    folder({ id: 3, name: 'قسم جديد', path: '\\\\192.168.50.233\\sa7-02\\قسم جديد', share: 'sa7-02', status: 'known', origin: 'baseline', mediaFiles: 2, siblingLibrary: null, hint: { kind: 'plan' } }),
    folder({ id: 4, name: 'قسم الجوال', path: '\\\\192.168.50.233\\sa7-05\\SA7\\قسم الجوال', share: 'sa7-05', status: 'ignored', origin: 'rule', mediaFiles: 0, siblingLibrary: null, hint: { kind: 'plan' } }),
  ],
};

interface Call {
  method: string;
  url: string;
  body: unknown;
}
let calls: Call[];
let data: NasFoldersData;
let fail: { url: string; status: number; body: unknown } | null;
let newFolders: number;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });

beforeEach(() => {
  calls = [];
  data = structuredClone(DATA);
  fail = null;
  newFolders = 1;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body });
      if (url === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0, newFolders } });
      if (fail && url === fail.url && method !== 'GET') return json(fail.body, fail.status);
      if (url === '/api/admin/nas-tree') return json({ settings: { enabled: true, parallel: 1, maxMinutes: 60 }, running: null, runs: [], shares: [], totals: { folders: 0, files: 0 }, blockedBy: null });
      if (url === '/api/admin/nas-folders') return json(data);
      if (url === '/api/admin/nas-folders/scan' && method === 'POST') {
        data = { ...data, running: { scanId: 8, startedAt: '2026-12-05T02:00:00.000Z' } };
        return json({ scanId: 8 }, 202);
      }
      const m = /^\/api\/admin\/nas-folders\/(\d+)$/.exec(url);
      if (m && method === 'PUT') {
        const status = (body as { status: 'ignored' | 'new' }).status;
        const before = data.folders.find((f) => f.id === Number(m[1])) as NasFolder;
        const after = { ...before, status, decidedBy: 'fares', decidedAt: '2026-12-05T02:00:00.000Z' };
        const counts = { ...data.counts, [before.status]: data.counts[before.status] - 1, [status]: data.counts[status] + 1 };
        data = { ...data, counts, folders: data.folders.map((f) => (f.id === after.id ? after : f)) };
        newFolders = counts.new;
        return json(after);
      }
      if (url === '/api/admin/settings' && method === 'PUT') {
        const c = (body as { changes: Record<string, unknown> }).changes;
        data = { ...data, enabled: (c['nas.watch_enabled'] as boolean | undefined) ?? data.enabled, shares: (c['nas.watch_shares'] as string[] | undefined) ?? data.shares, ignore: (c['nas.watch_ignore'] as string[] | undefined) ?? data.ignore };
        return json({ applied: Object.keys(c), reloaded: false, values: {} });
      }
      return json({ error: { code: 'NOT_FOUND', message: 'x', details: null } }, 404);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/admin/nas-folders'] })} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { name: 'مجلدات الـ NAS' });
  await screen.findByRole('button', { name: 'فحص المجلدات الجديدة الآن' });
}
const changes = () => calls.filter((c) => c.method !== 'GET');
const region = (name: RegExp | string) => screen.getByRole('region', { name });

describe('the alert', () => {
  const me = (n: number | undefined): AdminMe => ({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0, ...(n === undefined ? {} : { newFolders: n }) } });

  it('new folders wait: a chip to the page, its number in the menu, a line in the right count, the total in the tab', () => {
    expect(alertsOf(me(3))).toEqual([
      { key: 'newFolders', page: 'nas-folders', count: 3, tone: 'warn', chip: 'مجلدات جديدة: 3', label: 'مجلدات جديدة على الـ NAS غير مربوطة بمكتبة: 3', line: '3 مجلدات جديدة على الـ NAS فيها وسائط وغير مربوطة بأي مكتبة.' },
    ]);
    expect(alertsOf(me(1))[0]?.line).toBe('مجلد جديد على الـ NAS فيه وسائط وغير مربوط بأي مكتبة.');
    expect(alertsOf(me(2))[0]?.line).toBe('مجلدان جديدان على الـ NAS فيهما وسائط وغير مربوطين بأي مكتبة.');
    expect(alertsOf(me(11))[0]?.line).toBe('11 مجلداً جديداً على الـ NAS فيها وسائط وغير مربوطة بأي مكتبة.');
    expect(countFor(me(3), 'nas-folders')).toBe(3);
    expect(titleWith('لوحة', me(3))).toBe('(3) لوحة');
  });

  it('none, or a backend from before the decision: nothing', () => {
    expect(alertsOf(me(0))).toEqual([]);
    expect(alertsOf(me(undefined))).toEqual([]);
    expect(countFor(me(undefined), 'nas-folders')).toBe(0);
  });

  it('in the header of the panel and beside the page in the menu', async () => {
    await open();
    const chip = await screen.findByRole('link', { name: 'مجلدات جديدة على الـ NAS غير مربوطة بمكتبة: 1' });
    expect(chip.getAttribute('href')).toBe('/admin/nas-folders');
    const nav = within(screen.getByRole('navigation', { name: 'أقسام الإدارة' })).getByRole('link', { name: /^مجلدات الـ NAS/ });
    expect(nav.getAttribute('href')).toBe('/admin/nas-folders');
    expect(nav.textContent).toBe('مجلدات الـ NAS1');
  });
});

describe('the page', () => {
  it('the last look; the folder that waits with its files, its path and the command of its batch', async () => {
    await open();
    const status = screen.getAllByRole('status')[0] as HTMLElement;
    // 01:05:20 UTC is 04:05 in Yemen
    expect(status.textContent).toBe('آخر فحص (الليلي) 2026-12-05 04:05: اكتمل · قرأ 214 مجلداً');
    const waiting = region(/^مجلدات جديدة تنتظرك \(1\)$/);
    const item = within(waiting).getByRole('listitem');
    // the name (the same text is the last part of the path too)
    expect(within(item).getByText('2027', { selector: 'p > bdi' })).toBeTruthy();
    expect(within(item).getByText('12 ملفاً')).toBeTruthy();
    expect(item.textContent).toContain('ظهر 2026-12-05 04:05');
    // the path left to right, each folder name isolated so that two Arabic names do not swap places
    const shown = item.querySelector('span[dir="ltr"]') as HTMLElement;
    expect(shown.textContent).toBe('\\\\192.168.50.233\\sa7-04\\مسلسلات\\المسلسلات الهندية\\2027');
    expect([...shown.querySelectorAll('bdi')].map((b) => b.textContent)).toEqual(['', '192.168.50.233', 'sa7-04', 'مسلسلات', 'المسلسلات الهندية', '2027']);
    expect(item.textContent).toContain('تأخذه الدفعة 4 من الخطة (مكتبة «المسلسلات الهندية»). على السيرفر شغّل node deploy\\verify\\jf-libraries.mjs --batch=4 ليعرض ما سيفعله، ثم الأمر نفسه مع --apply.');
    // Latin inside Arabic is wrapped left to right, never with a direction mark
    expect(within(item).getByText('node deploy\\verify\\jf-libraries.mjs --batch=4').getAttribute('dir')).toBe('ltr');
    expect(document.body.textContent).not.toMatch(new RegExp(`[${String.fromCharCode(0x200e)}${String.fromCharCode(0x200f)}]`));
  });

  it('the known and the ignored, each with what can be done; a count that stopped at its ceiling says "more than"', async () => {
    await open();
    const known = region(/^معروفة مسبقاً \(2\)$/);
    const rows = within(known).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getAllByRole('cell')[1]?.textContent)).toEqual(['أكثر من 300 ملف', 'ملفان']);
    expect(within(rows[0] as HTMLElement).getAllByRole('button').map((b) => b.textContent)).toEqual(['نبّهني', 'تجاهل']);
    const ignored = region(/^متجاهَلة \(1\)$/);
    const row = within(ignored).getAllByRole('row')[1] as HTMLElement;
    expect(within(row).getAllByRole('cell')[1]?.textContent).toBe('لم تُعدّ ملفاته');
    expect(within(row).getAllByRole('button').map((b) => b.textContent)).toEqual(['إلغاء التجاهل']);
  });

  it('what each hint says', async () => {
    data.folders = [
      folder({ id: 1, hint: { kind: 'excepted', batch: 5, library: 'المسلسلات العربية' } }),
      folder({ id: 2, name: 'ب', hint: { kind: 'library', library: 'الأفلام الهندية' } }),
      folder({ id: 3, name: 'ج', hint: { kind: 'plan' } }),
    ];
    data.counts = { new: 3, known: 0, ignored: 0 };
    await open();
    const items = within(region(/^مجلدات جديدة تنتظرك \(3\)$/)).getAllByRole('listitem');
    expect(items[0]?.textContent).toContain('مستثنى بالاسم في الدفعة 5 من الخطة (مكتبة «المسلسلات العربية»). لربطه يُحذف اسمه من except في libraries-plan.json؛ وإن كان مستثنى عن قصد فاضغط «تجاهل».');
    expect(items[1]?.textContent).toContain('بجانبه مجلدات مكتبة «الأفلام الهندية»، ولا دفعة في الخطة تأخذه: يُضاف مساره إلى تلك المكتبة في libraries-plan.json.');
    expect(items[2]?.textContent).toContain('لا مكتبة بجانبه: يحتاج دفعة جديدة في الخطة (libraries-plan.json).');
  });

  it('a time is shown in Yemen time, also across midnight', () => {
    expect(yemenStamp('2026-12-04T22:30:00.000Z')).toBe('2026-12-05 01:30');
    expect(yemenStamp('2026-12-05T20:59:59.000Z')).toBe('2026-12-05 23:59');
  });

  it('the words of a count', () => {
    expect(filesText({ mediaFiles: 1, countedAll: true, origin: 'scan', status: 'new' })).toBe('ملف واحد');
    expect(filesText({ mediaFiles: 1244, countedAll: false, origin: 'scan', status: 'new' })).toBe('أكثر من 1,244 ملف');
    expect(filesText({ mediaFiles: 0, countedAll: true, origin: 'rule', status: 'ignored' })).toBe('لم تُعدّ ملفاته');
    // ignored by its name, then asked for: its files are counted at the next look
    expect(filesText({ mediaFiles: 0, countedAll: true, origin: 'rule', status: 'new' })).toBe('يُعدّ في الفحص التالي');
  });

  it('nothing waits, nothing known: says so, with no empty table', async () => {
    data = { ...data, folders: [], counts: { new: 0, known: 0, ignored: 0 }, last: null };
    await open();
    expect(screen.getAllByRole('status')[0]?.textContent).toBe('لم يجرِ أي فحص بعد. الفحص الأول يسجّل ما يجده «معروفاً مسبقاً» بلا تنبيه، والتنبيه لما يظهر بعده.');
    expect(within(region(/^مجلدات جديدة تنتظرك \(0\)$/)).getByText('لا مجلد جديد غير مربوط.')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('a look that failed or was cut says why', async () => {
    data.last = { ...(data.last as NonNullable<NasFoldersData['last']>), status: 'failed', source: 'admin', foldersRead: 1, message: 'the NAS did not answer: \\\\192.168.50.233\\sa7-02 (ETIMEDOUT)' };
    await open();
    const status = screen.getAllByRole('status')[0] as HTMLElement;
    expect(status.textContent).toBe('آخر فحص (من اللوحة) 2026-12-05 04:05: فشل · قرأ مجلد واحد · the NAS did not answer: \\\\192.168.50.233\\sa7-02 (ETIMEDOUT)');
    expect(within(status).getByText('فشل').className).toContain('text-danger');
  });

  it('more folders than one answer holds: says how many are shown', async () => {
    data.counts = { new: 1, known: 1500, ignored: 1 };
    await open();
    expect(screen.getByText('تظهر أول 4 مجلد فقط؛ الجديدة كلها بينها.')).toBeTruthy();
  });
});

describe('"فحص المجلدات الجديدة الآن"', () => {
  it('asks for a look, says it began, and shows it running with the button off', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'فحص المجلدات الجديدة الآن' }));
    await waitFor(() => expect(changes()).toEqual([{ method: 'POST', url: '/api/admin/nas-folders/scan', body: {} }]));
    await screen.findByText('بدأ الفحص. يقرأ أسماء المجلدات فقط، ولا يكتب شيئاً على الـ NAS.');
    await waitFor(() => expect(screen.getAllByRole('status')[0]?.textContent).toBe('الفحص جارٍ الآن، بدأ 2026-12-05 05:00.'));
    expect((screen.getByRole('button', { name: 'فحص المجلدات الجديدة الآن' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a look already running: the server\'s words, as an alert', async () => {
    fail = { url: '/api/admin/nas-folders/scan', status: 409, body: { error: { code: 'CONFLICT', message: 'فحص المجلدات جارٍ الآن، انتظر انتهاءه.', details: null } } };
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'فحص المجلدات الجديدة الآن' }));
    expect((await screen.findByRole('alert')).textContent).toBe('فحص المجلدات جارٍ الآن، انتظر انتهاءه.');
  });

  it('while a look runs the page asks every 3 seconds; otherwise every 30', async () => {
    expect([RUNNING_EVERY_MS, IDLE_EVERY_MS]).toEqual([3000, 30_000]);
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open();
    const asked = () => calls.filter((c) => c.url === '/api/admin/nas-folders' && c.method === 'GET').length;
    const idle = asked();
    await act(async () => void (await vi.advanceTimersByTimeAsync(RUNNING_EVERY_MS * 3)));
    expect(asked()).toBe(idle);
    await act(async () => void (await vi.advanceTimersByTimeAsync(IDLE_EVERY_MS)));
    expect(asked()).toBe(idle + 1);
    data = { ...data, running: { scanId: 9, startedAt: '2026-12-05T02:00:00.000Z' } };
    await act(async () => void (await vi.advanceTimersByTimeAsync(IDLE_EVERY_MS)));
    const running = asked();
    await act(async () => void (await vi.advanceTimersByTimeAsync(RUNNING_EVERY_MS * 3)));
    expect(asked()).toBe(running + 3);
  });
});

describe('"تجاهل" and its way back', () => {
  it('ignoring the folder that waits: asked of the server, said, the folder moves, the alert in the header goes', async () => {
    await open();
    await screen.findByRole('link', { name: 'مجلدات جديدة على الـ NAS غير مربوطة بمكتبة: 1' });
    fireEvent.click(screen.getByRole('button', { name: 'تجاهل 2027' }));
    await waitFor(() => expect(changes()).toEqual([{ method: 'PUT', url: '/api/admin/nas-folders/1', body: { status: 'ignored' } }]));
    await screen.findByText('«2027» متجاهَل الآن: لا تنبيه عليه.');
    await screen.findByRole('region', { name: /^متجاهَلة \(2\)$/ });
    expect(within(region(/^مجلدات جديدة تنتظرك \(0\)$/)).queryByRole('listitem')).toBeNull();
    await waitFor(() => expect(screen.queryByRole('link', { name: /^مجلدات جديدة على الـ NAS/ })).toBeNull());
  });

  it('"إلغاء التجاهل" and "نبّهني" make the folder an alert again', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'إلغاء التجاهل: قسم الجوال' }));
    await screen.findByText('«قسم الجوال» عاد تنبيهاً في «ما ينتظرك».');
    fireEvent.click(screen.getByRole('button', { name: 'نبّهني: وادي الذئاب' }));
    await waitFor(() =>
      expect(changes()).toEqual([
        { method: 'PUT', url: '/api/admin/nas-folders/4', body: { status: 'new' } },
        { method: 'PUT', url: '/api/admin/nas-folders/2', body: { status: 'new' } },
      ]),
    );
    await screen.findByRole('region', { name: /^مجلدات جديدة تنتظرك \(3\)$/ });
  });

  it('a known folder can be ignored too; a refusal is said as an alert', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'تجاهل: قسم جديد' }));
    await waitFor(() => expect(changes()).toEqual([{ method: 'PUT', url: '/api/admin/nas-folders/3', body: { status: 'ignored' } }]));
    fail = { url: '/api/admin/nas-folders/2', status: 404, body: { error: { code: 'NOT_FOUND', message: 'لم نجد هذا المجلد.', details: null } } };
    fireEvent.click(await screen.findByRole('button', { name: 'تجاهل: وادي الذئاب' }));
    expect((await screen.findByRole('alert')).textContent).toBe('لم نجد هذا المجلد.');
  });
});

describe('what is watched', () => {
  const form = () => screen.getByRole('form', { name: 'ما يُفحص' });
  const box = (name: RegExp) => within(form()).getByRole('textbox', { name }) as HTMLTextAreaElement;

  it('shows the nightly look, the shares and the names left out; nothing to save until something changes', async () => {
    await open();
    expect((within(form()).getByRole('checkbox', { name: 'فحص تلقائي كل ليلة بعد المزامنة الليلية' }) as HTMLInputElement).checked).toBe(true);
    expect(box(/^المشاركات المفحوصة/).value).toBe('sa7-02\nsa7-04');
    expect(box(/^مجلدات مستثناة بالاسم/).value).toBe('NVR\nقسم الجوال');
    expect((within(form()).getByRole('button', { name: 'حفظ' }) as HTMLButtonElement).disabled).toBe(true);
    // the form sent some other way (Enter in a field) with nothing changed: nothing is asked of the server
    fireEvent.submit(form());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(changes()).toEqual([]);
  });

  it('saves only what changed, one name a line, empty lines and spaces aside', async () => {
    await open();
    fireEvent.change(box(/^مجلدات مستثناة بالاسم/), { target: { value: 'NVR\n\n  قسم الجوال  \nبرامج الكمبيوتر\n' } });
    fireEvent.click(within(form()).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(changes()).toEqual([{ method: 'PUT', url: '/api/admin/settings', body: { changes: { 'nas.watch_ignore': ['NVR', 'قسم الجوال', 'برامج الكمبيوتر'] } } }]));
    await screen.findByText('حُفظ. يسري من الفحص التالي.');
    // the form starts again from what was saved
    await waitFor(() => expect(box(/^مجلدات مستثناة بالاسم/).value).toBe('NVR\nقسم الجوال\nبرامج الكمبيوتر'));
    expect((within(form()).getByRole('button', { name: 'حفظ' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('the nightly look off, and a share added, in one save', async () => {
    await open();
    fireEvent.click(within(form()).getByRole('checkbox'));
    fireEvent.change(box(/^المشاركات المفحوصة/), { target: { value: 'sa7-02\nsa7-04\nsa7-09' } });
    fireEvent.click(within(form()).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(changes()[0]?.body).toEqual({ changes: { 'nas.watch_enabled': false, 'nas.watch_shares': ['sa7-02', 'sa7-04', 'sa7-09'] } }));
  });

  it('a value the server refuses: its words and which value, and what was typed stays', async () => {
    fail = { url: '/api/admin/settings', status: 422, body: { error: { code: 'VALIDATION', message: 'تحقق من القيم المدخلة.', details: { 'nas.watch_shares': '1 to 20 share names (letters, digits, . _ -)' } } } };
    await open();
    fireEvent.change(box(/^المشاركات المفحوصة/), { target: { value: 'قسم' } });
    fireEvent.click(within(form()).getByRole('button', { name: 'حفظ' }));
    expect((await within(form()).findByRole('alert')).textContent).toBe('تحقق من القيم المدخلة. (1 to 20 share names (letters, digits, . _ -))');
    expect(box(/^المشاركات المفحوصة/).value).toBe('قسم');
  });
});

describe('the library page points here', () => {
  it('a link from "تحديث المكتبة"', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0, newFolders: 0 } });
        if (url === '/api/admin/scan') return json({ running: null, last: { scanAt: null, syncAt: null, fullSyncAt: null, status: null, message: null }, runs: [] });
        if (url === '/api/admin/sections') return json({ tabs: [], sections: [] });
        return json({ items: [] });
      }),
    );
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/admin/scan'] })} />
      </QueryClientProvider>,
    );
    await screen.findByRole('heading', { name: 'تحديث المكتبة' });
    const link = within(screen.getByRole('main')).getByRole('link', { name: 'مجلدات الـ NAS' });
    expect(link.getAttribute('href')).toBe('/admin/nas-folders');
  });
});

describe('opened from the content tree (ق-14, T138.2)', () => {
  it('#nas-folder-<id> marks that folder, new or in a table', async () => {
    for (const [id, tag] of [[1, 'LI'], [2, 'TR']] as const) {
      const { unmount } = render(
        <QueryClientProvider client={makeQueryClient()}>
          <RouterProvider router={createMemoryRouter(routes, { initialEntries: [`/admin/nas-folders#nas-folder-${id}`] })} />
        </QueryClientProvider>,
      );
      await screen.findByRole('heading', { name: 'مجلدات الـ NAS' });
      const el = await waitFor(() => document.getElementById(`nas-folder-${id}`) as HTMLElement);
      expect(el.tagName).toBe(tag);
      expect(el.className).toMatch(tag === 'LI' ? /ring-2 ring-accent/ : /bg-accent\/10/);
      const other = document.getElementById(`nas-folder-${id === 1 ? 2 : 1}`) as HTMLElement;
      expect(other.className).not.toMatch(/ring-2|bg-accent\/10/);
      unmount();
    }
  });
});
