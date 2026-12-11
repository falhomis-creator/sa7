// Decision ق-05 — "ربط ومزامنة" and "مزامنة مكتبة" on the page of NAS folders (contract 6.8):
// the one suggested library or a choice, the confirmation, a refusal in the backend's own words,
// the steps while it runs, and the proof at the end.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RUNNING_EVERY_MS, type NasFolder, type NasFoldersData } from '../src/admin/NasFolders';
import { filesOutOf, opTitle, type Browse, type FolderProof, type LinkProof, type NasOp, type SyncProof } from '../src/admin/NasLink';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';

const HINDI = '\\\\192.168.50.233\\sa7-04\\مسلسلات\\المسلسلات الهندية';
const folder = (o: Partial<NasFolder>): NasFolder => ({
  id: 1,
  name: '2027',
  path: `${HINDI}\\2027`,
  share: 'sa7-04',
  status: 'new',
  origin: 'scan',
  mediaFiles: 12,
  countedAll: true,
  siblingLibrary: 'المسلسلات الهندية',
  hint: { kind: 'batch', batch: 4, library: 'المسلسلات الهندية', command: 'node deploy\\verify\\jf-libraries.mjs --batch=4' },
  link: { library: 'المسلسلات الهندية', choose: false, near: [], refused: null },
  firstSeenAt: '2026-12-06T01:05:00.000Z',
  lastSeenAt: '2026-12-06T01:05:00.000Z',
  decidedAt: null,
  decidedBy: null,
  ...o,
});
const LIBRARIES = [
  { sectionId: 1, name: 'المسلسلات الهندية', kind: 'series' },
  { sectionId: 2, name: 'الأفلام الهندية', kind: 'movies' },
  { sectionId: 3, name: 'الأفلام التركية', kind: 'movies' },
];
const DATA: NasFoldersData = {
  enabled: true,
  shares: ['sa7-02', 'sa7-04'],
  ignore: ['NVR'],
  running: null,
  last: null,
  counts: { new: 5, known: 1, ignored: 0 },
  folders: [
    folder({}),
    folder({ id: 2, name: 'قسم جديد', path: '\\\\192.168.50.233\\sa7-02\\قسم جديد', siblingLibrary: null, hint: { kind: 'plan' }, link: { library: null, choose: true, near: [], refused: null } }),
    folder({
      id: 3,
      name: 'افلام جديدة',
      path: '\\\\192.168.50.233\\sa7-02\\الافلام\\افلام جديدة',
      siblingLibrary: 'الأفلام التركية، الأفلام الهندية',
      hint: { kind: 'library', library: 'الأفلام التركية، الأفلام الهندية' },
      link: { library: null, choose: true, near: ['الأفلام التركية', 'الأفلام الهندية'], refused: null },
    }),
    folder({
      id: 4,
      name: 'الهيبة',
      path: '\\\\192.168.50.233\\sa7-08\\المسلسلات العربية\\الهيبة',
      hint: { kind: 'excepted', batch: 5, library: 'المسلسلات العربية' },
      link: { library: null, choose: false, near: [], refused: 'خطة المكتبات تستثني هذا المجلد باسمه؛ يُرتَّب على الـ NAS أولاً.' },
    }),
    // the owner's case of 2026-12-06: Asian series beside the folders of one other library
    folder({
      id: 6,
      name: 'المسلسلات الاسيوية',
      path: '\\\\192.168.50.233\\sa7-05\\SA7\\المسلسلات الاسيوية',
      siblingLibrary: 'الأفلام الهندية',
      hint: { kind: 'library', library: 'الأفلام الهندية' },
      link: { library: null, choose: true, near: ['الأفلام الهندية'], refused: null },
    }),
    folder({ id: 5, name: '2019', path: `${HINDI}\\2019`, status: 'known', origin: 'baseline' }),
  ],
  linking: { libraries: LIBRARIES, running: null, recent: [] },
};

const LINK_PROOF: LinkProof = {
  added: true,
  scan: 'library',
  nasFiles: 12,
  nasCounted: true,
  portalFiles: 12,
  missingCount: 0,
  missing: [],
  titleCount: 2,
  titles: [
    { id: 'abc123', name: 'مسلسل جديد', kind: 'series' },
    { id: 'def456', name: 'مسلسل آخر', kind: 'series' },
  ],
  each: null,
  notAdded: [],
  plan: 'already',
  visible: true,
};
const op = (o: Partial<NasOp>): NasOp => ({
  id: 9,
  kind: 'link',
  status: 'running',
  step: 'add',
  folder: { id: 1, path: `${HINDI}\\2027`, name: '2027' },
  library: 'المسلسلات الهندية',
  sectionId: 1,
  message: null,
  scanProgress: null,
  scanPhase: null,
  result: null,
  startedAt: '2026-12-06T02:00:00.000Z',
  finishedAt: null,
  startedBy: 'fares',
  ...o,
});
const DONE = op({ status: 'ok', step: 'done', message: 'تم: أُضيف المسار وظهر 12 من 12 ملف (الأعمال: 2).', result: LINK_PROOF, finishedAt: '2026-12-06T02:03:00.000Z' });

interface Call {
  method: string;
  url: string;
  body: unknown;
}
let calls: Call[];
let data: NasFoldersData;
let meCalls: number;
let refuse: { status: number; code: string; message: string } | null;
/** ق-05.14: what GET .../browse answers, by the path asked for ('' for the library's own folders). */
let browse: Record<string, Browse | { error: string }>;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });

beforeEach(() => {
  calls = [];
  data = structuredClone(DATA);
  meCalls = 0;
  refuse = null;
  browse = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body });
      if (url === '/api/admin/me') {
        meCalls += 1;
        return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0, newFolders: data.counts.new } });
      }
      if (url === '/api/admin/nas-tree') return json({ settings: { enabled: true, parallel: 1, maxMinutes: 60 }, running: null, runs: [], shares: [], totals: { folders: 0, files: 0 }, blockedBy: null });
      if (url === '/api/admin/nas-folders') return json(data);
      if (url.startsWith('/api/admin/nas-folders/browse?')) {
        const q = new URLSearchParams(url.slice(url.indexOf('?') + 1));
        const answer = browse[q.get('path') ?? ''];
        if (!answer) return json({ error: { code: 'NOT_FOUND', message: 'no such folder in the test', details: null } }, 404);
        return 'error' in answer ? json({ error: { code: 'CONFLICT', message: answer.error, details: null } }, 409) : json(answer);
      }
      if (url === '/api/admin/nas-folders/sync-folder' && method === 'POST') {
        if (refuse) return json({ error: { code: refuse.code, message: refuse.message, details: null } }, refuse.status);
        const b = body as { sectionId: number; path: string };
        const linking = data.linking as NonNullable<NasFoldersData['linking']>;
        data = { ...data, linking: { ...linking, running: op({ kind: 'sync', step: 'scan', folder: { id: null, path: b.path, name: b.path.split(/[\\/]/).filter(Boolean).pop() ?? '' }, sectionId: b.sectionId, library: LIBRARIES.find((l) => l.sectionId === b.sectionId)?.name ?? null }) } };
        return json({ opId: 9 }, 202);
      }
      const linking = data.linking as NonNullable<NasFoldersData['linking']>;
      const link = /^\/api\/admin\/nas-folders\/(\d+)\/link$/.exec(url);
      if ((link || url === '/api/admin/nas-folders/sync') && method === 'POST') {
        if (refuse) return json({ error: { code: refuse.code, message: refuse.message, details: null } }, refuse.status);
        const running = link
          ? op({ folder: { id: Number(link[1]), path: 'p', name: data.folders.find((f) => f.id === Number(link[1]))?.name ?? '' }, library: (body as { library?: string }).library ?? 'المسلسلات الهندية' })
          : op({ kind: 'sync', step: 'scan', folder: null, sectionId: (body as { sectionId?: number }).sectionId ?? null, library: LIBRARIES.find((l) => l.sectionId === (body as { sectionId?: number }).sectionId)?.name ?? null });
        data = { ...data, linking: { ...linking, running } };
        return json({ opId: 9 }, 202);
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
}
const changes = () => calls.filter((c) => c.method !== 'GET');
const region = (name: RegExp | string) => screen.getByRole('region', { name });
// the name as the card's own heading (the path below it holds the name too)
const card = (name: string) => within(region(/مجلدات جديدة تنتظرك/)).getByText(name, { selector: 'p > bdi' }).closest('li') as HTMLElement;
/** The next question the page asks by itself (an operation runs: every 3 seconds). */
const nextPoll = async () => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(RUNNING_EVERY_MS + 50);
  });
};

describe('the button on a folder', () => {
  it('a folder with one suggested library: no choice, the library is named, and nothing is sent before the confirmation', async () => {
    await open();
    const c = within(card('2027'));
    expect(c.getByText('يُربط بمكتبة «المسلسلات الهندية»')).toBeTruthy();
    expect(c.queryByRole('combobox')).toBeNull();
    // the hint no longer sends the person to a command on the server
    expect(c.queryByText(/jf-libraries/)).toBeNull();
    fireEvent.click(c.getByRole('button', { name: 'ربط ومزامنة: 2027' }));
    const confirm = c.getByRole('group', { name: 'تأكيد ربط 2027' });
    expect(confirm.textContent).toContain('سيُضاف مجلد «2027» إلى مكتبة «المسلسلات الهندية»');
    expect(changes()).toEqual([]);
    fireEvent.click(within(confirm).getByRole('button', { name: 'إلغاء' }));
    expect(c.queryByRole('group')).toBeNull();
    expect(changes()).toEqual([]);
    fireEvent.click(c.getByRole('button', { name: 'ربط ومزامنة: 2027' }));
    fireEvent.click(c.getByRole('button', { name: 'تأكيد الربط' }));
    // the suggested library is the backend's to apply: the body names none
    await waitFor(() => expect(changes()).toEqual([{ method: 'POST', url: '/api/admin/nas-folders/1/link', body: {} }]));
  });

  it('no suggestion: the person chooses among every library, each with what it holds, and the button waits for the choice', async () => {
    await open();
    const c = within(card('قسم جديد'));
    const button = c.getByRole('button', { name: 'ربط ومزامنة: قسم جديد' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const select = c.getByLabelText('مكتبته:') as HTMLSelectElement;
    expect([...select.options].map((o) => o.text)).toEqual(['اختر…', 'المسلسلات الهندية (مسلسلات)', 'الأفلام الهندية (أفلام)', 'الأفلام التركية (أفلام)']);
    expect(select.querySelectorAll('optgroup')).toHaveLength(0);
    fireEvent.change(select, { target: { value: 'الأفلام الهندية' } });
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    expect(c.getByRole('group').textContent).toContain('إلى مكتبة «الأفلام الهندية»');
    expect(c.getByRole('group').textContent).not.toContain('تنبيه');
    expect(c.getByRole('group').textContent, 'a library of films').not.toContain('مجلد سنة');
    fireEvent.click(c.getByRole('button', { name: 'تأكيد الربط' }));
    await waitFor(() => expect(changes()).toEqual([{ method: 'POST', url: '/api/admin/nas-folders/2/link', body: { library: 'الأفلام الهندية' } }]));
  });

  it('ق-05.11: neighbours of two libraries: both come first under their own heading, and every other library is still there', async () => {
    await open();
    expect(within(card('افلام جديدة')).getByText(/بجانبه مجلدات أكثر من مكتبة \(الأفلام التركية، الأفلام الهندية\)/)).toBeTruthy();
    const select = within(card('افلام جديدة')).getByLabelText('مكتبته:') as HTMLSelectElement;
    const groups = [...select.querySelectorAll('optgroup')].map((g) => [g.label, [...g.querySelectorAll('option')].map((o) => o.text)]);
    expect(groups).toEqual([
      ['مكتبات المجلدات المجاورة', ['الأفلام الهندية (أفلام)', 'الأفلام التركية (أفلام)']],
      ['كل المكتبات الأخرى', ['المسلسلات الهندية (مسلسلات)']],
    ]);
    // two neighbours: none is chosen for the person
    expect(select.value).toBe('');
  });

  it('ق-05.11: one neighbour is offered already chosen, and another library can be taken instead, with a warning before the confirmation', async () => {
    await open();
    const c = within(card('المسلسلات الاسيوية'));
    const select = c.getByLabelText('مكتبته:') as HTMLSelectElement;
    expect(select.value).toBe('الأفلام الهندية');
    // the neighbour as it is: no warning
    fireEvent.click(c.getByRole('button', { name: 'ربط ومزامنة: المسلسلات الاسيوية' }));
    expect(c.getByRole('group').textContent).not.toContain('تنبيه');
    fireEvent.click(c.getByRole('button', { name: 'إلغاء' }));
    // a library that is not beside it (the list is drawn again after the confirmation closes)
    fireEvent.change(c.getByLabelText('مكتبته:'), { target: { value: 'المسلسلات الهندية' } });
    fireEvent.click(c.getByRole('button', { name: 'ربط ومزامنة: المسلسلات الاسيوية' }));
    const confirm = c.getByRole('group', { name: 'تأكيد ربط المسلسلات الاسيوية' });
    expect(confirm.textContent).toContain('إلى مكتبة «المسلسلات الهندية» ويُسجَّل في خطة المكتبات');
    expect(confirm.textContent).toContain('تنبيه: المجلدات التي بجانبه تتبع «الأفلام الهندية»، لا «المسلسلات الهندية».');
    // a library of series: what happens to a folder of year folders is said before the confirmation
    expect(confirm.textContent).toContain('أُضيف كل مجلد سنة وحده');
    expect(changes()).toEqual([]);
    fireEvent.click(within(confirm).getByRole('button', { name: 'تأكيد الربط' }));
    await waitFor(() => expect(changes()).toEqual([{ method: 'POST', url: '/api/admin/nas-folders/6/link', body: { library: 'المسلسلات الهندية' } }]));
  });

  it('a folder the plan leaves out has no button, and says why; a known folder has the button in its row', async () => {
    await open();
    const c = within(card('الهيبة'));
    expect(c.queryByRole('button', { name: /ربط ومزامنة/ })).toBeNull();
    expect(c.getByText(/لا يُربط من هنا: خطة المكتبات تستثني هذا المجلد باسمه/)).toBeTruthy();
    expect(within(region(/معروفة مسبقاً/)).getByRole('button', { name: 'ربط ومزامنة: 2019' })).toBeTruthy();
  });

  it('what a guard refuses is shown in the backend\'s own words, and nothing runs', async () => {
    refuse = { status: 409, code: 'CONFLICT', message: 'هذا المجلد فيه مواسم مسلسل واحد مباشرة (S5، S6). أنشئ داخله مجلداً باسم المسلسل وانقل إليه مجلدات المواسم.' };
    await open();
    const c = within(card('2027'));
    fireEvent.click(c.getByRole('button', { name: 'ربط ومزامنة: 2027' }));
    fireEvent.click(c.getByRole('button', { name: 'تأكيد الربط' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe(refuse.message);
    expect(screen.queryByRole('region', { name: /جارٍ الآن/ })).toBeNull();
    // the button is there again for after the folder is put right
    expect((c.getByRole('button', { name: 'ربط ومزامنة: 2027' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('while it runs, and the proof', () => {
  it('the steps move with the backend, every button waits, and the end shows the three proofs with links to the titles', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await open();
    const c = within(card('2027'));
    fireEvent.click(c.getByRole('button', { name: 'ربط ومزامنة: 2027' }));
    fireEvent.click(c.getByRole('button', { name: 'تأكيد الربط' }));
    const running = await screen.findByRole('region', { name: 'جارٍ الآن: ربط «2027» بمكتبة «المسلسلات الهندية»' });
    const steps = () => within(running).getAllByRole('listitem').map((li) => li.textContent);
    expect(steps()).toEqual([
      '●إضافة المسار إلى المكتبة في Jellyfin (الآن)',
      '○Jellyfin يفحص مكتبة «المسلسلات الهندية» (لم تبدأ)',
      '○مزامنة البوابة (لم تبدأ)',
      '○التحقق: عدّ ما ظهر في البوابة (لم تبدأ)',
    ]);
    // nothing else may start meanwhile: a folder whose library is known, and a sync whose library is chosen
    const other = within(region(/معروفة مسبقاً/)).getByRole('button', { name: 'ربط ومزامنة: 2019' }) as HTMLButtonElement;
    const syncBox = within(region('مزامنة مكتبة'));
    fireEvent.change(syncBox.getByLabelText('المكتبة'), { target: { value: '1' } });
    await waitFor(() => expect(other.disabled).toBe(true));
    expect((syncBox.getByRole('button', { name: 'مزامنة' }) as HTMLButtonElement).disabled).toBe(true);

    const linking = () => data.linking as NonNullable<NasFoldersData['linking']>;
    data = { ...data, linking: { ...linking(), running: op({ step: 'scan', scanPhase: 'scan', scanProgress: 40.6 }) } };
    await nextPoll();
    expect(steps().slice(0, 3)).toEqual(['✓إضافة المسار إلى المكتبة في Jellyfin (انتهت)', '●Jellyfin يفحص مكتبة «المسلسلات الهندية» 40% (الآن)', '○مزامنة البوابة (لم تبدأ)']);
    data = { ...data, linking: { ...linking(), running: op({ step: 'scan', scanPhase: 'sync', scanProgress: null }) } };
    await nextPoll();
    expect(steps().slice(1, 3)).toEqual(['✓Jellyfin يفحص مكتبة «المسلسلات الهندية» (انتهت)', '●مزامنة البوابة (الآن)']);
    data = { ...data, linking: { ...linking(), running: op({ step: 'scan_all', scanPhase: 'scan', scanProgress: 3 }) } };
    await nextPoll();
    expect(steps()[1]).toBe('●Jellyfin يفحص كل المكتبات 3% (الآن)');
    expect(within(running).getByText(/فحص المكتبة وحدها لم يقرأ المجلد الجديد/)).toBeTruthy();
    data = { ...data, linking: { ...linking(), running: op({ step: 'verify' }) } };
    await nextPoll();
    expect(steps()[3]).toBe('●التحقق: عدّ ما ظهر في البوابة (الآن)');

    // the end: the folder left the list, the operation is the newest of the last ones
    const before = meCalls;
    data = { ...data, counts: { ...data.counts, new: 3 }, folders: data.folders.filter((f) => f.id !== 1), linking: { ...linking(), running: null, recent: [DONE] } };
    await nextPoll();
    expect(screen.queryByRole('region', { name: /جارٍ الآن/ })).toBeNull();
    // the result takes the place of the steps, at the top; it is not repeated among the last operations
    const last = region('نتيجة العملية');
    expect(screen.queryByRole('region', { name: 'آخر العمليات' })).toBeNull();
    expect(within(last).getByText('تمّت')).toBeTruthy();
    expect(within(last).getByText('تم: أُضيف المسار وظهر 12 من 12 ملف (الأعمال: 2).')).toBeTruthy();
    expect(within(last).getByText('المسار أُضيف إلى مكتبة «المسلسلات الهندية» في Jellyfin.')).toBeTruthy();
    expect(within(last).getByText('12 من 12 ملف')).toBeTruthy();
    const links = within(last).getAllByRole('link') as HTMLAnchorElement[];
    expect(links.map((a) => [a.textContent, a.getAttribute('href'), a.target])).toEqual([
      ['مسلسل جديد', '/title/abc123', '_blank'],
      ['مسلسل آخر', '/title/def456', '_blank'],
    ]);
    expect(within(region(/مجلدات جديدة تنتظرك/)).queryByText('2027', { selector: 'p > bdi' })).toBeNull();
    // and the buttons are live again
    expect(other.disabled).toBe(false);
    expect((syncBox.getByRole('button', { name: 'مزامنة' }) as HTMLButtonElement).disabled).toBe(false);
    // the count in the header is asked again
    await waitFor(() => expect(meCalls).toBeGreaterThan(before));
  });

  it('a link with files that did not arrive names them; one that needed the full scan, and a hidden section, say so', async () => {
    const partial: LinkProof = { ...LINK_PROOF, scan: 'all', portalFiles: 10, missingCount: 25, missing: ['مسلسل/S01/E03.mkv', 'مسلسل/S01/E04.mkv'], visible: false };
    data = { ...data, linking: { libraries: LIBRARIES, running: null, recent: [op({ status: 'partial', step: 'done', message: 'أُضيف المسار وظهر 10 من 12 ملف (الأعمال: 2). بعض الملفات لم يظهر.', result: partial, finishedAt: '2026-12-06T02:03:00.000Z' })] } };
    await open();
    const last = within(await screen.findByRole('region', { name: 'آخر العمليات' }));
    expect(last.getByText('تمّت وفيها نقص')).toBeTruthy();
    expect(last.getByText('10 من 12 ملف')).toBeTruthy();
    expect(last.getByText('مسلسل/S01/E03.mkv')).toBeTruthy();
    expect(last.getByText('لم يظهر (25):')).toBeTruthy();
    expect(last.getByText('وغيرها: 23.')).toBeTruthy();
    expect(last.getByText(/احتاج الأمر فحص كل المكتبات/)).toBeTruthy();
    expect(last.getByText(/القسم غير ظاهر للمشتركين بعد/)).toBeTruthy();
  });

  it('ق-05.12 and ق-05.13: year folders added one by one are named, one that Jellyfin did not add too, and what the plan was told', async () => {
    const years: LinkProof = { ...LINK_PROOF, added: false, each: ['2023', '2024', '2026'], notAdded: ['2024'], plan: 'recorded', portalFiles: 8, missingCount: 4, missing: ['2024/م/1.mkv'] };
    const failed: LinkProof = { ...LINK_PROOF, plan: 'failed' };
    data = {
      ...data,
      linking: {
        libraries: LIBRARIES,
        running: null,
        recent: [
          op({ id: 11, status: 'partial', step: 'done', message: 'ظهر 8 من 12 ملف (الأعمال: 2)، لكن Jellyfin لم يُضف: «2024».', result: years, finishedAt: '2026-12-06T09:00:00.000Z' }),
          op({ id: 10, status: 'partial', step: 'done', message: 'x', result: failed, finishedAt: '2026-12-06T08:00:00.000Z' }),
          // an operation kept from before these fields existed
          op({ id: 9, status: 'ok', step: 'done', message: 'y', result: { ...LINK_PROOF, each: undefined, notAdded: undefined, plan: undefined }, finishedAt: '2026-12-06T02:03:00.000Z' }),
        ],
      },
    };
    await open();
    const last = within(await screen.findByRole('region', { name: 'آخر العمليات' }));
    expect(last.getByText(/المجلد فيه مجلدات سنوات، فأُضيف كل مجلد منها مساراً في مكتبة «المسلسلات الهندية»/).textContent).toContain('2023، 2026');
    expect(last.getByText(/لم يُضف:/, { selector: 'span' }).textContent).toBe('لم يُضف: 2024.');
    expect(last.getByText('سُجّل في خطة المكتبات: ما يوضع بجانبه لاحقاً يتبع المكتبة نفسها.')).toBeTruthy();
    expect(last.getByText('تعذّر تسجيله في خطة المكتبات. أبلغ المدير.')).toBeTruthy();
    // the old one shows as a plain added path, with no line about the plan
    expect(last.getAllByText('المسار أُضيف إلى مكتبة «المسلسلات الهندية» في Jellyfin.')).toHaveLength(2);
  });

  it('a link that showed nothing is said plainly', async () => {
    const nothing: LinkProof = { ...LINK_PROOF, scan: 'all', portalFiles: 0, missingCount: 12, missing: ['a.mkv'], titleCount: 0, titles: [] };
    data = { ...data, linking: { libraries: LIBRARIES, running: null, recent: [op({ status: 'failed', step: 'done', message: 'أُضيف المسار، لكن لم يظهر منه شيء في البوابة (0 من 12 ملف).', result: nothing, finishedAt: '2026-12-06T02:03:00.000Z' })] } };
    await open();
    const last = within(await screen.findByRole('region', { name: 'آخر العمليات' }));
    expect(last.getByText('لم تنجح')).toBeTruthy();
    expect(last.getByText('0 من 12 ملف')).toBeTruthy();
    expect(last.getByText('لم يظهر أي عمل من هذا المجلد.')).toBeTruthy();
    expect(last.queryAllByRole('link')).toEqual([]);
  });

  it('filesOutOf and opTitle', () => {
    expect(filesOutOf({ portalFiles: 12, nasFiles: 12, nasCounted: true })).toBe('12 من 12 ملف');
    expect(filesOutOf({ portalFiles: 1500, nasFiles: 20000, nasCounted: false })).toBe('1,500 من أكثر من 20,000 ملف');
    expect(opTitle({ kind: 'sync', folder: null, library: null })).toBe('مزامنة كل المكتبات');
    expect(opTitle({ kind: 'sync', folder: null, library: 'الشيلات' })).toBe('مزامنة مكتبة «الشيلات»');
  });
});

describe('"مزامنة مكتبة"', () => {
  it('one library by its section, or all; the button waits for a choice', async () => {
    await open();
    const box = within(region('مزامنة مكتبة'));
    const button = box.getByRole('button', { name: 'مزامنة' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    const select = box.getByLabelText('المكتبة') as HTMLSelectElement;
    expect([...select.options].map((o) => o.text)).toEqual(['اختر…', 'المسلسلات الهندية', 'الأفلام الهندية', 'الأفلام التركية', 'كل المكتبات (أطول)']);
    fireEvent.change(select, { target: { value: '2' } });
    fireEvent.click(button);
    await waitFor(() => expect(changes()).toEqual([{ method: 'POST', url: '/api/admin/nas-folders/sync', body: { sectionId: 2 } }]));
    const running = await screen.findByRole('region', { name: 'جارٍ الآن: مزامنة مكتبة «الأفلام الهندية»' });
    // a sync has no "add" step
    expect(within(running).getAllByRole('listitem')).toHaveLength(3);
  });

  it('every library sends no section', async () => {
    await open();
    const box = within(region('مزامنة مكتبة'));
    fireEvent.change(box.getByLabelText('المكتبة'), { target: { value: 'all' } });
    fireEvent.click(box.getByRole('button', { name: 'مزامنة' }));
    await waitFor(() => expect(changes()).toEqual([{ method: 'POST', url: '/api/admin/nas-folders/sync', body: {} }]));
    expect(await screen.findByRole('region', { name: 'جارٍ الآن: مزامنة كل المكتبات' })).toBeTruthy();
  });

  it('its proof: the new titles as links, and the folders that hold files and show no title', async () => {
    const proof: SyncProof = {
      newTitleCount: 1,
      newTitles: [{ id: 'new1', name: 'مسلسل وصل', kind: 'series' }],
      newFiles: 31,
      notShownCount: 1,
      notShown: [{ name: 'لم يُقرأ', path: `${HINDI}\\2020\\لم يُقرأ`, library: 'المسلسلات الهندية', files: 4 }],
      checkedAll: true,
    };
    const older = op({ id: 7, kind: 'sync', status: 'ok', step: 'done', folder: null, library: null, sectionId: null, message: 'لا جديد في هذه المزامنة.', result: { newTitleCount: 0, newTitles: [], newFiles: 0, notShownCount: 0, notShown: [], checkedAll: true }, finishedAt: '2026-12-05T20:00:00.000Z' });
    data = {
      ...data,
      linking: { libraries: LIBRARIES, running: null, recent: [op({ id: 8, kind: 'sync', status: 'partial', step: 'done', folder: null, message: 'أعمال جديدة: 1، ملفات جديدة: 31. مجلدات فيها ملفات ولم يظهر لها عمل: 1.', result: proof, finishedAt: '2026-12-06T02:03:00.000Z' }), older] },
    };
    await open();
    const last = within(await screen.findByRole('region', { name: 'آخر العمليات' }));
    expect((last.getByRole('link', { name: 'مسلسل وصل' }) as HTMLAnchorElement).getAttribute('href')).toBe('/title/new1');
    expect(last.getByText('لم يُقرأ', { selector: 'bdi.font-medium' })).toBeTruthy();
    expect(last.getByText(/4 ملفات، مكتبة «المسلسلات الهندية»/)).toBeTruthy();
    // the older operation is folded, with its verdict in the line
    expect(last.getByText(/مزامنة كل المكتبات/).closest('summary')?.textContent).toContain('تمّت');
  });
});

describe('ق-05.14: "مزامنة هذا المجلد فقط"', () => {
  const YEAR = `${HINDI}\\2020`;
  const SERIES = `${YEAR}\\مسلسل وصل`;
  const TOP: Browse = { sectionId: 1, library: 'المسلسلات الهندية', path: null, parent: null, atTop: true, folders: [{ name: 'المسلسلات الهندية / 2020', path: YEAR }, { name: 'المسلسلات الهندية / 2021', path: `${HINDI}\\2021` }] };
  const IN_YEAR: Browse = { ...TOP, path: YEAR, atTop: false, folders: [{ name: 'مسلسل قديم', path: `${YEAR}\\مسلسل قديم` }, { name: 'مسلسل وصل', path: SERIES }] };
  const IN_SERIES: Browse = { ...TOP, path: SERIES, parent: YEAR, atTop: false, folders: [] };
  beforeEach(() => {
    browse = { '': TOP, [YEAR]: IN_YEAR, [SERIES]: IN_SERIES };
  });
  const folderMode = async () => {
    await open();
    const box = within(region('مزامنة مكتبة'));
    // the choice appears once a library is chosen, and "the whole library" is the one checked
    expect(box.queryByRole('radio')).toBeNull();
    fireEvent.change(box.getByLabelText('المكتبة'), { target: { value: '1' } });
    expect((box.getByRole('radio', { name: 'المكتبة كلها' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(box.getByRole('radio', { name: 'مجلد منها فقط' }));
    return box;
  };

  it('walks down the library\'s own folders to the folder, and sends that folder alone', async () => {
    const box = await folderMode();
    const button = box.getByRole('button', { name: 'مزامنة هذا المجلد فقط' }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(box.queryByRole('button', { name: 'مزامنة' })).toBeNull();
    const top = await box.findByRole('list', { name: 'مجلدات المكتبة' });
    expect(within(top).getAllByRole('button').map((b) => b.textContent)).toEqual(['المسلسلات الهندية / 2020', 'المسلسلات الهندية / 2021']);
    fireEvent.click(within(top).getByRole('button', { name: 'المسلسلات الهندية / 2020' }));
    const inYear = await box.findByRole('list', { name: 'المجلدات بداخله' });
    expect(within(inYear).getAllByRole('button').map((b) => b.textContent)).toEqual(['مسلسل قديم', 'مسلسل وصل']);
    // the year itself can be synced: the button is live
    expect(button.disabled).toBe(false);
    fireEvent.click(within(inYear).getByRole('button', { name: 'مسلسل وصل' }));
    expect(await box.findByText('لا مجلدات بداخله.')).toBeTruthy();
    // back goes to the folder above, then to the library's folders
    fireEvent.click(box.getByRole('button', { name: 'رجوع' }));
    await box.findByRole('list', { name: 'المجلدات بداخله' });
    fireEvent.click(box.getByRole('button', { name: 'رجوع' }));
    await box.findByRole('list', { name: 'مجلدات المكتبة' });
    expect(button.disabled).toBe(true);
    fireEvent.click(within(await box.findByRole('list', { name: 'مجلدات المكتبة' })).getByRole('button', { name: 'المسلسلات الهندية / 2020' }));
    fireEvent.click(within(await box.findByRole('list', { name: 'المجلدات بداخله' })).getByRole('button', { name: 'مسلسل وصل' }));
    await box.findByText('لا مجلدات بداخله.');
    expect(changes()).toEqual([]);
    fireEvent.click(button);
    await waitFor(() => expect(changes()).toEqual([{ method: 'POST', url: '/api/admin/nas-folders/sync-folder', body: { sectionId: 1, path: SERIES } }]));
    const running = await screen.findByRole('region', { name: 'جارٍ الآن: مزامنة مجلد «مسلسل وصل» وحده من مكتبة «المسلسلات الهندية»' });
    expect(within(running).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      '✓إبلاغ Jellyfin بالمجلد (انتهت)',
      '●Jellyfin يقرأ هذا المجلد وحده، والبوابة تجلب ما قرأه (الآن)',
      '○التحقق: عدّ ما ظهر في البوابة (لم تبدأ)',
    ]);
    expect(within(running).getByText(/المكتبة نفسها لا تُفحص/)).toBeTruthy();
  });

  it('a typed or pasted path is sent as it is (trimmed), and comes before a picked folder', async () => {
    const box = await folderMode();
    fireEvent.click(within(await box.findByRole('list', { name: 'مجلدات المكتبة' })).getByRole('button', { name: 'المسلسلات الهندية / 2020' }));
    await box.findByRole('list', { name: 'المجلدات بداخله' });
    fireEvent.change(box.getByLabelText('أو اكتب المسار أو الصقه:'), { target: { value: '  المسلسلات الهندية/2020/مسلسل وصل  ' } });
    fireEvent.click(box.getByRole('button', { name: 'مزامنة هذا المجلد فقط' }));
    await waitFor(() => expect(changes()).toEqual([{ method: 'POST', url: '/api/admin/nas-folders/sync-folder', body: { sectionId: 1, path: 'المسلسلات الهندية/2020/مسلسل وصل' } }]));
  });

  it('a refusal is shown in the backend\'s words; the folders that cannot be read say so; another library starts the choice again', async () => {
    refuse = { status: 409, code: 'CONFLICT', message: 'هذا المسار ليس داخل مسارات مكتبة «المسلسلات الهندية». لمجلد خارج المكتبات استعمل «ربط ومزامنة».' };
    const box = await folderMode();
    await box.findByRole('list', { name: 'مجلدات المكتبة' });
    fireEvent.change(box.getByLabelText('أو اكتب المسار أو الصقه:'), { target: { value: '\\\\192.168.50.233\\sa7-08\\x' } });
    fireEvent.click(box.getByRole('button', { name: 'مزامنة هذا المجلد فقط' }));
    expect((await screen.findByRole('alert')).textContent).toBe(refuse.message);
    expect(screen.queryByRole('region', { name: /جارٍ الآن/ })).toBeNull();
    // another library: what was typed and picked is forgotten
    browse = { '': { error: 'هذه المكتبة لم تعد في Jellyfin.' } };
    fireEvent.change(box.getByLabelText('المكتبة'), { target: { value: '2' } });
    expect((box.getByLabelText('أو اكتب المسار أو الصقه:') as HTMLInputElement).value).toBe('');
    expect(await box.findByText('هذه المكتبة لم تعد في Jellyfin.')).toBeTruthy();
    // "every library" has no folder to pick
    fireEvent.change(box.getByLabelText('المكتبة'), { target: { value: 'all' } });
    expect(box.queryByRole('radio')).toBeNull();
    expect(box.getByRole('button', { name: 'مزامنة' })).toBeTruthy();
  });

  it('while it waits: the files of the folder as they arrive, then the check', async () => {
    const running = (o: Partial<NasOp>) => op({ kind: 'sync', step: 'scan', folder: { id: null, path: SERIES, name: 'مسلسل وصل' }, ...o });
    data = { ...data, linking: { libraries: LIBRARIES, running: running({ folderProgress: { portalFiles: 2, nasFiles: 3, delayS: 60 } }), recent: [] } };
    await open();
    const box = await screen.findByRole('region', { name: /جارٍ الآن: مزامنة مجلد «مسلسل وصل» وحده/ });
    expect(within(box).getAllByRole('listitem')[1]?.textContent).toBe('●Jellyfin يقرأ هذا المجلد وحده، والبوابة تجلب ما قرأه: ظهر 2 من 3 ملف (الآن)');
    expect(within(box).getByText(/Jellyfin ينتظر 60 ثانية قبل أن يبدأ القراءة/)).toBeTruthy();
  });

  it('the proof: files of the folder in the portal out of those on the NAS, what is new, the titles as links, and that the library was not scanned', async () => {
    const done: FolderProof = { folder: true, nasFiles: 3, nasCounted: true, portalBefore: 1, portalFiles: 3, missingCount: 0, missing: [], titleCount: 1, titles: [{ id: 'new1', name: 'مسلسل وصل', kind: 'series' }], waitedS: 90, delayS: 60, complete: true };
    const part: FolderProof = { ...done, portalBefore: 0, portalFiles: 2, missingCount: 1, missing: ['S2/e1.mkv'], waitedS: 240, complete: false };
    const none: FolderProof = { ...done, portalBefore: 0, portalFiles: 0, missingCount: 3, missing: ['a.mkv'], titleCount: 0, titles: [], waitedS: 210, complete: false };
    const folder = { id: null, path: SERIES, name: 'مسلسل وصل' };
    data = {
      ...data,
      linking: {
        libraries: LIBRARIES,
        running: null,
        recent: [
          op({ id: 13, kind: 'sync', status: 'ok', step: 'done', folder, message: 'تم: ظهر 3 من 3 ملف من هذا المجلد (الجديد: 2).', result: done, finishedAt: '2026-12-06T09:30:00.000Z' }),
          op({ id: 12, kind: 'sync', status: 'partial', step: 'done', folder, message: 'p', result: part, finishedAt: '2026-12-06T09:20:00.000Z' }),
          op({ id: 11, kind: 'sync', status: 'failed', step: 'done', folder, message: 'f', result: none, finishedAt: '2026-12-06T09:10:00.000Z' }),
        ],
      },
    };
    await open();
    const last = within(await screen.findByRole('region', { name: 'آخر العمليات' }));
    expect(last.getAllByText('مزامنة مجلد «مسلسل وصل» وحده من مكتبة «المسلسلات الهندية»:', { exact: false })).toHaveLength(3);
    expect(last.getByText('3 من 3 ملف')).toBeTruthy();
    expect(last.getByText('الجديد في هذه العملية: 2؛ كان ظاهراً قبلها: 1.')).toBeTruthy();
    expect((last.getAllByRole('link', { name: 'مسلسل وصل' })[0] as HTMLAnchorElement).getAttribute('href')).toBe('/title/new1');
    expect(last.getByText('المكتبة نفسها لم تُفحص. مدة الانتظار 90 ثانية (منها 60 يتعمّدها Jellyfin قبل القراءة).')).toBeTruthy();
    // the partial one: the file that did not arrive, and why the wait ended
    expect(last.getByText('2 من 3 ملف')).toBeTruthy();
    expect(last.getByText('S2/e1.mkv')).toBeTruthy();
    expect(last.getAllByText(/انتهى الانتظار لأن الجديد توقف عن الوصول/)).toHaveLength(2);
    // the one that brought nothing
    expect(last.getByText('0 من 3 ملف')).toBeTruthy();
    expect(last.getByText('لا عمل في البوابة من هذا المجلد.')).toBeTruthy();
    expect(last.getByText('لا جديد في هذه العملية.')).toBeTruthy();
  });
});

it('a backend without the operations shows the page as before: no button, no box', async () => {
  data = { ...data, linking: null, folders: data.folders.map((f) => ({ ...f, link: null })) };
  await open();
  expect(screen.queryByRole('button', { name: /ربط ومزامنة/ })).toBeNull();
  expect(screen.queryByRole('region', { name: 'مزامنة مكتبة' })).toBeNull();
  expect(within(card('2027')).getByText(/--apply/)).toBeTruthy();
});
