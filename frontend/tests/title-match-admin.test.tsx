// Decision ق-07 — "تصحيح المطابقة" inside the correction of a title (FR-1608; contract 6.6):
// nothing is asked until the box is opened; what the title is matched to now; the search by the
// folder's name and year, or by a TMDB number; the confirmation; the run and its result.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TitleFix } from '../src/admin/Reports';
import { MATCH_POLL_MS, TitleMatch, tmdbPage, type MatchCandidate, type MatchInfo, type MatchResult } from '../src/admin/TitleMatch';
import { makeQueryClient } from '../src/lib/queryClient';

const ID = 'a'.repeat(32);
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const INFO: MatchInfo = {
  supported: true,
  reason: null,
  kind: 'series',
  name: 'تحت الأرض',
  year: 2025,
  library: 'المسلسلات التركية المترجمة',
  jellyfinName: 'أصحاب الأرض',
  originalTitle: 'أصحاب الأرض',
  tmdbId: '111',
  folderName: 'تحت الأرض',
  path: '\\\\192.168.50.233\\sa7-06\\قسم التركي المترجم\\2026\\تحت الأرض',
  folderYears: { from: 2026, to: 2026 },
  running: false,
  last: null,
};
const cand = (o: Partial<MatchCandidate>): MatchCandidate => ({ tmdbId: '222', name: 'تحت الأرض', year: 2026, overview: 'مسلسل تركي', imageUrl: 'https://image.tmdb.org/t/p/w185/b.jpg', yearFit: 'same', current: false, ...o });
const CANDIDATES = [cand({}), cand({ tmdbId: '111', name: 'أصحاب الأرض', year: 2025, overview: null, imageUrl: null, yearFit: 'near', current: true }), cand({ tmdbId: '333', year: 2012, yearFit: 'other' })];
const OK: MatchResult = {
  status: 'ok',
  message: 'صار العمل «تحت الأرض» (2026) على TMDB رقم 222، وأخذته البوابة.',
  tmdbId: '222',
  before: { tmdbId: '111', name: 'أصحاب الأرض', year: 2025 },
  after: { name: 'تحت الأرض', originalTitle: 'Yeraltı', year: 2026, pictureChanged: true },
  synced: true,
  at: '2026-12-06T11:00:00.000Z',
  by: 'fares',
};

let calls: { method: string; url: string; body: unknown }[];
let info: MatchInfo;
let found: (body: Record<string, unknown>) => Response;
let applied: () => Response;
/** The subscribers see the title. */
let shown: boolean;
let titleKind: string;

beforeEach(() => {
  calls = [];
  shown = true;
  titleKind = 'series';
  info = INFO;
  found = () => json({ query: { name: 'تحت الأرض', year: 2026, tmdbId: null }, candidates: CANDIDATES });
  applied = () => json({ started: true }, 202);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      calls.push({ method, url, body });
      if (url === `/api/admin/titles/${ID}/match` && method === 'GET') return json(info);
      if (url === `/api/admin/titles/${ID}/match/search`) return found(body ?? {});
      if (url === `/api/admin/titles/${ID}/match` && method === 'POST') return applied();
      if (url === `/api/admin/titles/${ID}`) return json({ id: ID, name: 'تحت الأرض', kind: titleKind, year: 2025, section: { id: 3, name: 'تركي', status: 'active', langBadge: null }, badges: { lang: null }, visible: true, override: null, derived: { lang: null, langSource: null, compat: null }, files: [], download: { own: 'inherit', inherited: false, effective: false, blocked: null }, downloadRate: { own: { mode: 'inherit', value: null }, effective: { mode: 'fixed', value: 1, from: 'global' }, bytesPerSecond: null, seconds: null }, episodes: [] });
      return json({});
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const posts = () => calls.filter((c) => c.method !== 'GET');
const gets = (url: string) => calls.filter((c) => c.method === 'GET' && c.url === url).length;
function mount() {
  const qc = makeQueryClient();
  render(
    <QueryClientProvider client={qc}>
      <TitleMatch id={ID} visible={shown} />
    </QueryClientProvider>,
  );
  return qc;
}
async function opened() {
  const qc = mount();
  // jsdom does not open <details> on a click of its summary
  const d = screen.getByText('تصحيح المطابقة (بيانات العمل وصورته من الإنترنت)').closest('details') as HTMLDetailsElement;
  d.open = true;
  fireEvent(d, new Event('toggle'));
  await screen.findByText(info.supported ? 'اسم المجلد:' : (info.reason as string));
  return qc;
}
const searched = async () => {
  await opened();
  fireEvent.submit(screen.getByRole('form', { name: 'ابحث عن المطابقة الصحيحة' }));
  return screen.findByRole('list', { name: 'المرشحون' });
};

describe('the box', () => {
  it('folded: Jellyfin is not asked until it is opened', async () => {
    mount();
    expect(screen.getByText('تصحيح المطابقة (بيانات العمل وصورته من الإنترنت)')).toBeTruthy();
    await act(async () => undefined);
    expect(calls).toEqual([]);
  });

  it('opened: what the title is matched to now, the folder searched by, the year folder, and that the two years disagree', async () => {
    await opened();
    const now = await screen.findByLabelText('المطابقة الحالية');
    expect(now.textContent).toContain('«أصحاب الأرض» (2025)');
    expect(now.textContent, 'the original title is not said twice').not.toContain('الاسم الأصلي');
    expect((within(now).getByRole('link', { name: 'TMDB 111' }) as HTMLAnchorElement).href).toBe('https://www.themoviedb.org/tv/111');
    expect(now.textContent).toContain('اسم المجلد:تحت الأرض');
    expect(now.textContent).toContain('مجلد السنة:2026');
    expect(now.textContent, '2025 is beside 2026: no warning').not.toContain('الأرجح أن المطابقة خاطئة');
    // the form starts from the folder: its name and its year
    expect((screen.getByRole('textbox', { name: 'اسم البحث' }) as HTMLInputElement).value).toBe('تحت الأرض');
    expect((screen.getByRole('textbox', { name: 'سنة البحث' }) as HTMLInputElement).value).toBe('2026');
    expect(posts()).toEqual([]);
  });

  it('a year far from the folder\'s is said; an original title that differs is shown; no identity is said; a film links to /movie/', async () => {
    info = { ...INFO, year: 2019, originalTitle: 'Mucize Doktor' };
    await opened();
    const now = await screen.findByLabelText('المطابقة الحالية');
    expect(now.textContent).toContain('سنة المطابَق (2019) ليست سنة مجلده: الأرجح أن المطابقة خاطئة.');
    expect(now.textContent).toContain('الاسم الأصلي: Mucize Doktor');
    expect(tmdbPage(false, '900')).toBe('https://www.themoviedb.org/movie/900');
  });

  it('no identity at all, a folder of a few years, or no year folder', async () => {
    info = { ...INFO, tmdbId: null, jellyfinName: null, originalTitle: null, folderYears: { from: 2021, to: 2022 } };
    await opened();
    const now = await screen.findByLabelText('المطابقة الحالية');
    expect(now.textContent).toContain('لا هوية على TMDB: لم يجد Jellyfin له مطابقة.');
    expect(now.textContent).toContain('مجلد السنة:2021-2022');
    expect((screen.getByRole('textbox', { name: 'سنة البحث' }) as HTMLInputElement).value, 'two years: none is assumed').toBe('');
  });

  it('a clip: the reason, and nothing to search with', async () => {
    info = { ...INFO, supported: false, reason: 'هذا القسم لا يأخذ بياناته من الإنترنت (مقاطع أو صوتيات): اسمه من ملفه، ولا مطابقة تُصحَّح.', kind: 'video', tmdbId: null };
    await opened();
    expect(await screen.findByText(/لا يأخذ بياناته من الإنترنت/)).toBeTruthy();
    expect(screen.queryByRole('form')).toBeNull();
  });
});

describe('the search', () => {
  it('by the folder\'s name and year; the candidates in the server\'s order, the folder\'s year and the current one marked', async () => {
    const list = await searched();
    expect(posts()).toEqual([{ method: 'POST', url: `/api/admin/titles/${ID}/match/search`, body: { name: 'تحت الأرض', year: 2026 } }]);
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.querySelector('p')?.textContent)).toEqual(['تحت الأرض (2026)من سنة المجلد', 'أصحاب الأرض (2025)المطابَق الآن', 'تحت الأرض (2012)']);
    const img = rows[0]?.querySelector('img') as HTMLImageElement;
    expect([img.src, img.getAttribute('referrerpolicy')]).toEqual(['https://image.tmdb.org/t/p/w185/b.jpg', 'no-referrer']);
    expect(rows[1]?.querySelector('img')).toBeNull();
    expect(rows[1]?.textContent).toContain('بلا صورة');
    // a picture the browser cannot reach is said, not left as a broken frame
    fireEvent.error(img);
    expect(rows[0]?.querySelector('img')).toBeNull();
    expect(rows[0]?.textContent).toContain('تعذّر تحميل الصورة');
    expect((within(rows[0] as HTMLElement).getByRole('link', { name: 'TMDB 222' }) as HTMLAnchorElement).target).toBe('_blank');
    expect(within(rows[1] as HTMLElement).getByRole('button').textContent).toBe('أعد جلب بياناته');
  });

  it('a name and a year typed; an empty year is sent as "no year"; a year that is not one stops the button', async () => {
    await opened();
    fireEvent.change(screen.getByRole('textbox', { name: 'اسم البحث' }), { target: { value: ' Yeraltı ' } });
    fireEvent.change(screen.getByRole('textbox', { name: 'سنة البحث' }), { target: { value: '20' } });
    expect((screen.getByRole('button', { name: 'ابحث في TMDB' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('السنة أربعة أرقام، أو اتركها فارغة.')).toBeTruthy();
    fireEvent.change(screen.getByRole('textbox', { name: 'سنة البحث' }), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'ابحث في TMDB' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body).toEqual({ name: 'Yeraltı', year: null });
  });

  it('by a TMDB number: digits only; that entry alone; none found is said with what to check', async () => {
    await opened();
    const show = screen.getByRole('button', { name: 'اعرض هذا الرقم' }) as HTMLButtonElement;
    expect(show.disabled).toBe(true);
    fireEvent.change(screen.getByRole('textbox', { name: 'رقم TMDB' }), { target: { value: 'tt123' } });
    expect(show.disabled).toBe(true);
    found = (b) => json({ query: { name: null, year: null, tmdbId: b.tmdbId }, candidates: [] });
    fireEvent.change(screen.getByRole('textbox', { name: 'رقم TMDB' }), { target: { value: ' 900 ' } });
    fireEvent.click(show);
    expect((await screen.findByRole('status', { name: 'نتيجة البحث' })).textContent).toBe('لا مسلسل على TMDB بالرقم 900. تأكد من أنه رقم مسلسل (tv) لا فيلم.');
    expect(posts()[0]?.body).toEqual({ tmdbId: '900' });
    expect(screen.getByText('/tv/')).toBeTruthy();
  });

  it('nothing found by name says what to try; a refusal is said in the server\'s words', async () => {
    found = () => json({ query: { name: 'x', year: null, tmdbId: null }, candidates: [] });
    await opened();
    fireEvent.submit(screen.getByRole('form', { name: 'ابحث عن المطابقة الصحيحة' }));
    expect((await screen.findByRole('status', { name: 'نتيجة البحث' })).textContent).toContain('لا نتائج. جرّب الاسم بلغته الأصلية');
    found = () => json({ error: { code: 'JELLYFIN_DOWN', message: 'Jellyfin لا يجيب الآن. حاول بعد دقائق.' } }, 503);
    fireEvent.submit(screen.getByRole('form', { name: 'ابحث عن المطابقة الصحيحة' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Jellyfin لا يجيب الآن. حاول بعد دقائق.');
  });
});

describe('the correction', () => {
  it('a pick is confirmed first, saying what will change; cancel sends nothing and the list is back', async () => {
    const list = await searched();
    fireEvent.click(within(list).getByRole('button', { name: 'اختر تحت الأرض (2026)، رقم 222' }));
    const confirm = screen.getByRole('group', { name: 'تأكيد التصحيح' });
    expect(confirm.textContent).toContain('سيأخذ «تحت الأرض» بياناته وصوره من «تحت الأرض» (2026) · TMDB 222 بدل الحالية.');
    expect(confirm.textContent).toContain('تتغير صورته ونبذته وسنته وتقييمه وتصنيفاته ونبذات حلقاته. اسمه في البوابة يبقى اسم مجلده، وحلقاته بأرقام ملفاتها.');
    expect(screen.queryByRole('list', { name: 'المرشحون' })).toBeNull();
    expect(posts()).toHaveLength(1);
    fireEvent.click(within(confirm).getByRole('button', { name: 'إلغاء' }));
    expect(screen.queryByRole('group', { name: 'تأكيد التصحيح' })).toBeNull();
    expect(screen.getByRole('list', { name: 'المرشحون' })).toBeTruthy();
    expect(posts()).toHaveLength(1);
  });

  it('confirmed: one POST with the number; while it runs the page says so, asks every 3 seconds and nothing can be sent; then the result', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const list = await searched();
    fireEvent.click(within(list).getByRole('button', { name: 'اختر تحت الأرض (2026)، رقم 222' }));
    applied = () => {
      info = { ...INFO, running: true };
      return json({ started: true }, 202);
    };
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد التصحيح' }));
    expect((await screen.findByRole('status', { name: 'تصحيح المطابقة جارٍ' })).textContent).toContain('Jellyfin يجلب بيانات العمل وصوره من جديد');
    expect(posts().at(-1)).toEqual({ method: 'POST', url: `/api/admin/titles/${ID}/match`, body: { tmdbId: '222' } });
    expect(posts().filter((p) => p.url.endsWith('/match'))).toHaveLength(1);
    expect(screen.queryByRole('group', { name: 'تأكيد التصحيح' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'المرشحون' })).toBeNull();
    for (const name of ['ابحث في TMDB', 'اعرض هذا الرقم']) expect((screen.getByRole('button', { name }) as HTMLButtonElement).disabled, name).toBe(true);
    expect((screen.getByRole('textbox', { name: 'اسم البحث' }) as HTMLInputElement).disabled).toBe(true);

    const before = gets(`/api/admin/titles/${ID}/match`);
    await act(() => vi.advanceTimersByTimeAsync(MATCH_POLL_MS + 50));
    expect(gets(`/api/admin/titles/${ID}/match`)).toBe(before + 1);
    info = { ...INFO, tmdbId: '222', jellyfinName: 'تحت الأرض', originalTitle: 'Yeraltı', year: 2026, running: false, last: OK };
    await act(() => vi.advanceTimersByTimeAsync(MATCH_POLL_MS + 50));
    const card = await screen.findByRole('status', { name: 'نتيجة تصحيح المطابقة' });
    expect(card.querySelector('p')?.textContent).toBe('تم: صار العمل «تحت الأرض» (2026) على TMDB رقم 222، وأخذته البوابة.');
    expect(card.textContent).toContain('كان: «أصحاب الأرض» (2025) · TMDB 111');
    expect(card.textContent).toContain('صار: «تحت الأرض» (2026) (Yeraltı) · TMDB 222 · الصورة تغيّرت');
    expect((within(card).getByRole('link') as HTMLAnchorElement).getAttribute('href')).toBe(`/title/${ID}`);
    expect(screen.getByLabelText('المطابقة الحالية').textContent).toContain('TMDB 222');
    // done: the pick and the list of before are gone, not offered again
    expect(screen.queryByRole('group', { name: 'تأكيد التصحيح' })).toBeNull();
    expect(screen.queryByRole('list', { name: 'المرشحون' })).toBeNull();
    expect((screen.getByRole('button', { name: 'ابحث في TMDB' }) as HTMLButtonElement).disabled).toBe(false);
    // it ended: the page stops asking
    const after = gets(`/api/admin/titles/${ID}/match`);
    await act(() => vi.advanceTimersByTimeAsync(3 * MATCH_POLL_MS));
    expect(gets(`/api/admin/titles/${ID}/match`)).toBe(after);
  });

  it('a refusal (a wrong number, another correction running) is said and the pick stays to be tried again or cancelled', async () => {
    const list = await searched();
    fireEvent.click(within(list).getByRole('button', { name: 'اختر تحت الأرض (2026)، رقم 222' }));
    applied = () => json({ error: { code: 'CONFLICT', message: 'تصحيح مطابقة آخر جارٍ الآن، انتظر انتهاءه.' } }, 409);
    fireEvent.click(screen.getByRole('button', { name: 'تأكيد التصحيح' }));
    expect((await screen.findByRole('alert')).textContent).toBe('تصحيح مطابقة آخر جارٍ الآن، انتظر انتهاءه.');
    expect(screen.getByRole('group', { name: 'تأكيد التصحيح' })).toBeTruthy();
  });

  it('a result that failed or is partial is shown as such, with no "after" when nothing changed', async () => {
    info = { ...INFO, last: { ...OK, status: 'failed', message: 'Jellyfin لم يقبل الهوية الجديدة: HTTP 500', after: null, synced: false } };
    await opened();
    const card = await screen.findByRole('status', { name: 'نتيجة تصحيح المطابقة' });
    expect(card.textContent).toContain('لم يتم: Jellyfin لم يقبل الهوية الجديدة: HTTP 500');
    expect(card.textContent).not.toContain('صار:');
    expect(card.className).toContain('danger');
    expect(within(card).getByRole('link').getAttribute('href')).toBe(`/title/${ID}`);
  });

  it('a title the subscribers do not see has no link to its page', async () => {
    shown = false;
    info = { ...INFO, last: OK };
    await opened();
    const card = await screen.findByRole('status', { name: 'نتيجة تصحيح المطابقة' });
    expect(within(card).queryByRole('link')).toBeNull();
  });
});

describe('inside the correction of a title', () => {
  it('a clip or a sound has no such box: nothing of it comes from the internet', async () => {
    for (const kind of ['video', 'audio']) {
      titleKind = kind;
      const { unmount } = render(
        <QueryClientProvider client={makeQueryClient()}>
          <TitleFix id={ID} busy={false} run={() => undefined} />
        </QueryClientProvider>,
      );
      const group = await screen.findByRole('group', { name: 'تصحيح «تحت الأرض»' });
      expect(within(group).queryByText('تصحيح المطابقة (بيانات العمل وصورته من الإنترنت)'), kind).toBeNull();
      unmount();
    }
    titleKind = 'movie';
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <TitleFix id={ID} busy={false} run={() => undefined} />
      </QueryClientProvider>,
    );
    expect(within(await screen.findByRole('group', { name: 'تصحيح «تحت الأرض»' })).getByText('تصحيح المطابقة (بيانات العمل وصورته من الإنترنت)')).toBeTruthy();
  });

  it('a film or a series has the box; when a correction ends the title above is read again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    info = { ...INFO, running: true };
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <TitleFix id={ID} busy={false} run={() => undefined} />
      </QueryClientProvider>,
    );
    const group = await screen.findByRole('group', { name: 'تصحيح «تحت الأرض»' });
    const d = within(group).getByText('تصحيح المطابقة (بيانات العمل وصورته من الإنترنت)').closest('details') as HTMLDetailsElement;
    d.open = true;
    fireEvent(d, new Event('toggle'));
    expect((await screen.findByRole('status', { name: 'تصحيح المطابقة جارٍ' })).textContent).toContain('Jellyfin يجلب');
    const before = gets(`/api/admin/titles/${ID}`);
    info = { ...INFO, running: false, last: OK };
    await act(() => vi.advanceTimersByTimeAsync(MATCH_POLL_MS + 50));
    await screen.findByRole('status', { name: 'نتيجة تصحيح المطابقة' });
    await waitFor(() => expect(gets(`/api/admin/titles/${ID}`)).toBe(before + 1));
  });
});
