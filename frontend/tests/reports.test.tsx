// T096 — "أبلغ عن مشكلة" (FR-1201, FR-1202) and the owner's page (FR-1203, contract 6.6).
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { errorLines, techLine, type AdminTitle, type ReportGroup } from '../src/admin/Reports';
import { downloadResult, episodeLabel, TitleDownload, type AdminRate, type TitleDownloadState } from '../src/admin/TitleDownload';
import { routes } from '../src/app/router';
import { ReportSheet, type ReportTarget } from '../src/components/ReportSheet';
import { ApiError } from '../src/lib/api';
import { makeQueryClient } from '../src/lib/queryClient';
import type { TitleDetail } from '../src/lib/types';

const FILM = 'a'.repeat(32);
/** T110: no policy of its own: the general 1 MB/s; 1.5 GB in 26 minutes. */
const RATE: AdminRate = { own: { mode: 'inherit', value: null }, effective: { mode: 'fixed', value: 1, from: 'global' }, bytesPerSecond: 1_048_576, seconds: 1536 };
const EP = 'e'.repeat(32);
vi.mock('../src/player/capabilities', () => ({ browserCaps: () => ({ containers: ['mp4'], video: ['h264'], audio: ['aac'], hls: 'mse', device: 'android' }) }));
let play: unknown;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const detail = { id: FILM, kind: 'movie', name: 'الرسالة', year: 1976, rating: null, sectionId: 3, posterTag: null, badges: { quality: null, lang: null, isNew: false, needsVlc: false }, seasonCount: null, episodeCount: null, originalTitle: null, overview: null, genres: [], runtimeS: 100, officialRating: null, premiereDate: null, backdropTag: null, section: { id: 3, name: 'أفلام' }, files: [], seasons: [], album: null, artist: null } as unknown as TitleDetail;

let calls: { method: string; url: string; body: unknown }[];
let answer: () => Response;
let groups: { items: ReportGroup[]; counts: { open: number; resolved: number } };
let title: AdminTitle;
let found: { id: string; name: string; kind: string; year: number | null; section: string; visible: boolean }[];

beforeEach(() => {
  calls = [];
  answer = () => json({ id: 5 }, 201);
  groups = { items: [], counts: { open: 0, resolved: 0 } };
  found = [];
  play = null;
  HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve()) as unknown as HTMLMediaElement['play'];
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();
  title = { id: FILM, name: 'الرسالة', kind: 'movie', year: 1976, section: { id: 3, name: 'أفلام', status: 'active', langBadge: null }, badges: { lang: 'subbed' }, visible: true, override: null, derived: { lang: 'subbed', langSource: 'tracks', compat: 'web' }, files: [{ sourceId: 's', fileName: 'Risala.mkv', container: 'mkv' }], openReports: 2, download: { own: 'inherit', inherited: false, effective: false, blocked: null }, downloadRate: RATE, episodes: [] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      const u = new URL(url, 'http://x');
      calls.push({ method, url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      if (u.pathname === '/api/reports') return answer();
      if (u.pathname.startsWith('/api/play/') && u.pathname !== '/api/play/stop') return typeof play === 'function' ? (play as () => Response)() : json(play);
      if (method === 'HEAD') return new Response(null, { status: 206 });
      if (u.pathname === `/api/titles/${FILM}`) return json(detail);
      if (u.pathname === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 1, requests: 0, channelsDown: 0, pendingSections: 0 } });
      if (u.pathname === '/api/admin/reports') return json(groups);
      if (u.pathname === `/api/admin/titles/${FILM}` && method === 'GET') return json(title);
      if (u.pathname === '/api/admin/titles') return json({ items: found });
      return json({});
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function open(path: string) {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </QueryClientProvider>,
  );
}
const posts = () => calls.filter((c) => c.method !== 'GET');
const sheet = () => screen.getByRole('dialog', { name: 'أبلغ عن مشكلة' });

describe('the sheet', () => {
  it('from the title page: a reason, a note, sent with the title; thanked', async () => {
    open(`/title/${FILM}?source=${'b'.repeat(32)}`);
    fireEvent.click(await screen.findByRole('button', { name: 'أبلغ عن مشكلة' }));
    const send = within(sheet()).getByRole('button', { name: 'أرسل البلاغ' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(within(sheet()).getAllByRole('radio').map((r) => r.closest('label')?.textContent)).toEqual(['لا يشتغل', 'يتقطع', 'بدون صوت', 'الترجمة متأخرة أو غير موجودة', 'ملف خاطئ (عمل أو حلقة أخرى)', 'شيء آخر']);
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'بدون صوت' }));
    fireEvent.change(within(sheet()).getByRole('textbox'), { target: { value: '  من الدقيقة 10 ' } });
    fireEvent.click(send);
    expect((await within(sheet()).findByRole('status')).textContent).toContain('وصل بلاغك');
    expect(posts()).toEqual([{ method: 'POST', url: '/api/reports', body: { itemId: FILM, kind: 'no_audio', note: 'من الدقيقة 10', route: null, sourceId: 'b'.repeat(32), positionS: null } }]);
    fireEvent.click(within(sheet()).getByRole('button', { name: 'تمّ' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('from the player: the route, the file and the minute when it was opened', async () => {
    let at = 754.6;
    const target: ReportTarget = { itemId: FILM, name: 'الحلقة 3', route: 'b', sourceId: 'c'.repeat(32), position: () => at };
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <ReportSheet target={target} onClose={() => undefined} />
      </QueryClientProvider>,
    );
    at = 900; // the video went on behind the sheet
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'يتقطع' }));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'أرسل البلاغ' }));
    await waitFor(() => expect(posts()).toHaveLength(1));
    expect(posts()[0]?.body).toEqual({ itemId: FILM, kind: 'stutter', note: null, route: 'b', sourceId: 'c'.repeat(32), positionS: 754 });
  });

  it('"شيء آخر" needs a word; a refusal is said and the sheet stays', async () => {
    answer = () => json({ error: { code: 'RATE_LIMITED', message: 'طلبات كثيرة، انتظر قليلاً.' } }, 429);
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <ReportSheet target={{ itemId: FILM, name: 'x' }} onClose={() => undefined} />
      </QueryClientProvider>,
    );
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'شيء آخر' }));
    const send = within(sheet()).getByRole('button', { name: 'أرسل البلاغ' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    fireEvent.change(within(sheet()).getByRole('textbox', { name: 'اكتب المشكلة' }), { target: { value: 'الصورة مقلوبة' } });
    fireEvent.click(send);
    expect((await within(sheet()).findByRole('alert')).textContent).toBe('طلبات كثيرة، انتظر قليلاً.');
  });

  it('Escape or the backdrop closes it', async () => {
    open(`/title/${FILM}`);
    fireEvent.click(await screen.findByRole('button', { name: 'أبلغ عن مشكلة' }));
    fireEvent.keyDown(sheet(), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('in the player', () => {
  const answerFor = (route: 'a' | 'c') => ({
    playId: 'G1', route, reasons: route === 'a' ? ['direct'] : ['container'], item: { id: EP, titleId: 'b'.repeat(32), name: 'الحلقة 3', durationS: 2500, startS: 0 },
    stream: { type: 'file', url: '/s/G1/x.mp4', mime: 'video/mp4' }, audio: [], subtitles: [],
    external: { url: 'http://192.168.76.66/s/F1/x.mp4', android: 'intent://x', ios: 'vlc-x-callback://x', subtitle: null }, next: null, warnings: [], expiresAt: '2026-12-04T00:00:00Z',
  });

  it('under the video: the episode, the route, the version in the address and the minute', async () => {
    play = answerFor('a');
    open(`/watch/${EP}?source=${'c'.repeat(32)}`);
    await waitFor(() => expect(document.querySelector('video')).toBeTruthy());
    const v = document.querySelector('video') as HTMLVideoElement;
    Object.defineProperty(v, 'currentTime', { configurable: true, value: 312.4, writable: true });
    fireEvent.click(screen.getByRole('button', { name: 'أبلغ عن مشكلة' }));
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'لا يشتغل' }));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'أرسل البلاغ' }));
    await waitFor(() => expect(posts().some((c) => c.url === '/api/reports')).toBe(true));
    expect(posts().find((c) => c.url === '/api/reports')?.body).toEqual({ itemId: EP, kind: 'not_playing', note: null, route: 'a', sourceId: 'c'.repeat(32), positionS: 312 });
  });

  it('in VLC (route c), and under an error that kept it from starting', async () => {
    play = answerFor('c');
    open(`/watch/${EP}`);
    fireEvent.click(await screen.findByRole('button', { name: 'أبلغ عن مشكلة' }));
    expect(screen.getByRole('heading', { name: 'ما المشكلة في «الحلقة 3»؟' })).toBeTruthy();
    document.body.innerHTML = '';
    play = () => json({ error: { code: 'FILE_MISSING', message: 'هذا العمل غير متاح حالياً.', details: null } }, 409);
    open(`/watch/${EP}`);
    await screen.findByText('هذا العمل غير متاح حالياً.');
    fireEvent.click(screen.getByRole('button', { name: 'أبلغ عن مشكلة' }));
    fireEvent.click(within(sheet()).getByRole('radio', { name: 'ملف خاطئ (عمل أو حلقة أخرى)' }));
    fireEvent.click(within(sheet()).getByRole('button', { name: 'أرسل البلاغ' }));
    await waitFor(() => expect(posts().find((c) => c.url === '/api/reports')?.body).toMatchObject({ itemId: EP, kind: 'wrong_file', route: null }));
  });
});

describe('the owner\'s page', () => {
  const group = (more: Partial<ReportGroup> = {}): ReportGroup => ({
    titleId: FILM, name: 'الرسالة', kind: 'movie', section: 'أفلام', count: 3, devices: 2, kinds: { no_audio: 2, stutter: 1 }, firstAt: 1, lastAt: 1_796_000_000, hidden: false, hiddenUntil: null,
    reports: [{ id: 9, kind: 'no_audio', note: 'لا صوت', episode: null, device: 'ios', route: 'b', tech: { container: 'mkv', video: 'h264', audio: ['ac3 ara'], positionS: 754, fileName: 'Risala.mkv' }, createdAt: 1_796_000_000, resolvedAt: null }],
    ...more,
  });
  const openAdmin = async () => {
    open('/admin/reports');
    await screen.findByRole('heading', { name: 'البلاغات' });
  };

  it('by title, with counts, reasons and the details the backend attached; asked again every 10 seconds (SC-011)', async () => {
    groups = { items: [group()], counts: { open: 1, resolved: 4 } };
    await openAdmin();
    const row = within(await screen.findByRole('list', { name: 'البلاغات' })).getByRole('listitem', { name: 'الرسالة' });
    expect(row.textContent).toContain('من 2 أجهزة');
    expect(within(row).getByRole('list', { name: 'أنواع المشكلة' }).textContent).toBe('بدون صوت × 2يتقطع ');
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual(['مفتوحة (1)', 'تم الحل (4)']);
    fireEvent.click(within(row).getByRole('button', { name: 'التفاصيل' }));
    const details = within(row).getByRole('list', { name: 'بلاغات «الرسالة»' });
    expect(details.textContent).toContain('آيفون · المتصفح (تحويل)');
    expect(details.textContent).toContain('«لا صوت»');
    expect(details.textContent).toContain('Risala.mkv');
    const before = calls.filter((c) => c.url.startsWith('/api/admin/reports')).length;
    await new Promise((r) => setTimeout(r, 10_500));
    expect(calls.filter((c) => c.url.startsWith('/api/admin/reports')).length).toBeGreaterThan(before);
  }, 20_000);

  it('"تم الحل", hide it for a day, show it again', async () => {
    groups = { items: [group()], counts: { open: 1, resolved: 0 } };
    await openAdmin();
    const row = () => within(screen.getByRole('list', { name: 'البلاغات' })).getByRole('listitem', { name: 'الرسالة' });
    await screen.findByRole('list', { name: 'البلاغات' });
    fireEvent.click(within(row()).getByRole('button', { name: 'تم الحل' }));
    await waitFor(() => expect(posts().at(-1)).toEqual({ method: 'POST', url: '/api/admin/reports/resolve', body: { titleId: FILM } }));
    const t0 = Date.now();
    fireEvent.click(within(row()).getByRole('button', { name: 'يوماً' }));
    await waitFor(() => expect(posts().at(-1)?.url).toBe(`/api/admin/titles/${FILM}/override`));
    const b = posts().at(-1)?.body as { hiddenUntil: string; hiddenReason: string };
    expect(b.hiddenReason).toBe('بلاغات');
    expect(Math.abs(Date.parse(b.hiddenUntil) - t0 - 86_400_000)).toBeLessThan(5000);
    groups = { items: [group({ hiddenUntil: '2026-12-04T09:00:00.000Z' })], counts: { open: 1, resolved: 0 } };
    await waitFor(() => expect(within(row()).queryByRole('button', { name: 'أظهره الآن' })).toBeTruthy(), { timeout: 12_000 });
    expect(row().textContent).toContain('مخفي عن المشتركين حتى');
    fireEvent.click(within(row()).getByRole('button', { name: 'أظهره الآن' }));
    await waitFor(() => expect(posts().at(-1)).toEqual({ method: 'PUT', url: `/api/admin/titles/${FILM}/override`, body: { hiddenUntil: null } }));
  }, 20_000);

  it('the correction of one title: the language badge, hidden for good', async () => {
    groups = { items: [group()], counts: { open: 1, resolved: 0 } };
    await openAdmin();
    const row = within(await screen.findByRole('list', { name: 'البلاغات' })).getByRole('listitem', { name: 'الرسالة' });
    fireEvent.click(within(row).getByRole('button', { name: 'صحّح العمل' }));
    const fix = await within(row).findByRole('group', { name: 'تصحيح «الرسالة»' });
    const select = within(fix).getByRole('combobox', { name: 'شارة اللغة' }) as HTMLSelectElement;
    expect(select.options[0]?.textContent).toBe('بلا تصحيح (الملف: مترجم)');
    fireEvent.change(select, { target: { value: 'dubbed' } });
    await waitFor(() => expect(posts().at(-1)).toEqual({ method: 'PUT', url: `/api/admin/titles/${FILM}/override`, body: { langBadge: 'dubbed' } }));
    fireEvent.change(select, { target: { value: '' } });
    await waitFor(() => expect(posts().at(-1)).toEqual({ method: 'PUT', url: `/api/admin/titles/${FILM}/override`, body: { langBadge: null } }));
    fireEvent.click(within(fix).getByRole('button', { name: 'أخفه دائماً' }));
    await waitFor(() => expect(posts().at(-1)).toEqual({ method: 'PUT', url: `/api/admin/titles/${FILM}/override`, body: { hidden: true } }));
  });

  it('any title, hidden ones too, from the search at the top', async () => {
    found = [{ id: FILM, name: 'الرسالة', kind: 'movie', year: 1976, section: 'أفلام', visible: false }];
    await openAdmin();
    fireEvent.click(screen.getByText('صحّح عملاً آخر (شارة اللغة أو الإخفاء أو التحميل أو المطابقة)'));
    fireEvent.change(screen.getByRole('textbox', { name: 'اسم العمل' }), { target: { value: 'رسالة' } });
    fireEvent.submit(screen.getByRole('search', { name: 'ابحث عن عمل لتصحيحه' }));
    const res = await screen.findByRole('list', { name: 'نتائج المكتبة' });
    expect(res.textContent).toContain('غير ظاهر');
    fireEvent.click(within(res).getByRole('button'));
    expect(await screen.findByRole('group', { name: 'تصحيح «الرسالة»' })).toBeTruthy();
    expect(calls.some((c) => c.url === '/api/admin/titles?q=%D8%B1%D8%B3%D8%A7%D9%84%D8%A9')).toBe(true);
  });

  // ---- T109: the download permission of one title and of an episode (FR-1503, contract 6.6) ----
  const openFix = async () => {
    found = [{ id: FILM, name: title.name, kind: title.kind, year: 1976, section: 'أفلام', visible: true }];
    await openAdmin();
    fireEvent.click(screen.getByText('صحّح عملاً آخر (شارة اللغة أو الإخفاء أو التحميل أو المطابقة)'));
    fireEvent.change(screen.getByRole('textbox', { name: 'اسم العمل' }), { target: { value: 'x' } });
    fireEvent.submit(screen.getByRole('search', { name: 'ابحث عن عمل لتصحيحه' }));
    fireEvent.click(within(await screen.findByRole('list', { name: 'نتائج المكتبة' })).getByRole('button'));
    return screen.findByRole('group', { name: `تحميل «${title.name}»` });
  };

  it('T109: a film follows its section, or is on or off by itself; each choice is saved alone', async () => {
    const box = await openFix();
    const select = within(box).getByRole('combobox', { name: 'التحميل' }) as HTMLSelectElement;
    expect(select.value).toBe('inherit');
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([
      ['inherit', 'يتبع القسم (موقوف)'],
      ['on', 'مفعّل'],
      ['off', 'مخفي'],
    ]);
    expect(within(box).getByTestId('title-download-result').textContent).toBe('لا زر تحميل.');
    expect(within(box).queryByRole('list')).toBeNull(); // a film has no episodes
    title = { ...title, download: { own: 'on', inherited: false, effective: true, blocked: null } };
    fireEvent.change(select, { target: { value: 'on' } });
    await waitFor(() => expect(posts().at(-1)).toEqual({ method: 'PUT', url: `/api/admin/titles/${FILM}/override`, body: { download: 'on' } }));
    // the title is read again after the save: the answer of the server is what shows
    await waitFor(() => expect(within(screen.getByRole('group', { name: 'تحميل «الرسالة»' })).getByTestId('title-download-result').textContent).toBe('زر «تحميل» ظاهر للمشتركين.'));
    expect((await screen.findByRole('status')).textContent).toContain('حُفظ إعداد التحميل لـ«الرسالة».');
    const again = within(screen.getByRole('group', { name: 'تحميل «الرسالة»' })).getByRole('combobox', { name: 'التحميل' }) as HTMLSelectElement;
    expect(again.value).toBe('on');
    fireEvent.change(again, { target: { value: 'off' } });
    await waitFor(() => expect(posts().at(-1)?.body).toEqual({ download: 'off' }));
    fireEvent.change(again, { target: { value: 'inherit' } });
    await waitFor(() => expect(posts().at(-1)?.body).toEqual({ download: 'inherit' }));
  });

  it('T109: a series: its setting for all its episodes, and one episode against it', async () => {
    const ep = (n: number, own: 'inherit' | 'on' | 'off', effective: boolean, blocked: 'no_file' | null = null) => ({ id: `${n}`.repeat(32), seasonNumber: 1, number: n, name: `الحلقة ${n}`, download: { own, effective, blocked }, downloadRate: { ...RATE, bytesPerSecond: 1_048_576, seconds: 300 } });
    title = { ...title, name: 'باب الحارة', kind: 'series', files: [], download: { own: 'inherit', inherited: true, effective: true, blocked: null }, episodes: [ep(1, 'inherit', true), ep(2, 'off', false), ep(3, 'inherit', false, 'no_file')] };
    const box = await openFix();
    expect((within(box).getByRole('combobox', { name: 'التحميل' }) as HTMLSelectElement).options[0]?.textContent).toBe('يتبع القسم (مفعّل)');
    expect(within(box).getByTestId('title-download-result').textContent).toBe('حلقاته تُحمَّل، إلا ما استثنيته منها.');
    expect(within(box).getByText(/حلقة بعينها تخالف المسلسل \(3 حلقات، منها 1 بإعداد خاص\)/)).toBeTruthy();
    const list = within(box).getByRole('list', { name: 'حلقات «باب الحارة»' });
    const rows = within(list).getAllByRole('listitem');
    expect(rows.map((r) => r.getAttribute('aria-label'))).toEqual(['م1 ح1 · الحلقة 1', 'م1 ح2 · الحلقة 2', 'م1 ح3 · الحلقة 3']);
    expect(rows.map((r) => (within(r).getByRole('combobox') as HTMLSelectElement).value)).toEqual(['inherit', 'off', 'inherit']);
    expect(rows[0]?.textContent).toContain('تُحمَّل');
    expect(rows[0]?.textContent).not.toContain('لا تُحمَّل');
    expect(rows[1]?.textContent).toContain('لا تُحمَّل');
    expect(rows[2]?.textContent).toContain('لا تُحمَّل: ملفها ليس على الـ NAS');
    const second = within(rows[1] as HTMLElement).getByRole('combobox', { name: 'تحميل م1 ح2 · الحلقة 2' }) as HTMLSelectElement;
    expect([...second.options].map((o) => [o.value, o.textContent])).toEqual([['inherit', 'تتبع المسلسل'], ['on', 'مفعّل'], ['off', 'مخفي']]);
    fireEvent.change(second, { target: { value: 'inherit' } });
    await waitFor(() => expect(posts().at(-1)).toEqual({ method: 'PUT', url: `/api/admin/episodes/${'2'.repeat(32)}/download`, body: { download: 'inherit' } }));
    expect((await screen.findByRole('status')).textContent).toContain('حُفظ إعداد التحميل لـ«م1 ح2 · الحلقة 2».');
    // the series itself, in the same panel
    fireEvent.change(within(screen.getByRole('group', { name: 'تحميل «باب الحارة»' })).getByRole('combobox', { name: 'التحميل' }), { target: { value: 'off' } });
    await waitFor(() => expect(posts().at(-1)).toEqual({ method: 'PUT', url: `/api/admin/titles/${FILM}/override`, body: { download: 'off' } }));
  });

  it('T109: the line beside the choice says what the subscriber gets, and why not when a setting that says yes is stopped', () => {
    const d = (own: TitleDownloadState['own'], inherited: boolean, effective: boolean, blocked: TitleDownloadState['blocked'] = null): TitleDownloadState => ({ own, inherited, effective, blocked });
    expect(downloadResult(false, d('on', false, true))).toBe('زر «تحميل» ظاهر للمشتركين.');
    expect(downloadResult(false, d('off', true, false))).toBe('لا زر تحميل.');
    expect(downloadResult(false, d('inherit', false, false))).toBe('لا زر تحميل.');
    expect(downloadResult(false, d('on', false, false, 'hidden'))).toBe('لا زر تحميل: غير ظاهر للمشتركين.');
    expect(downloadResult(false, d('inherit', true, false, 'no_file'))).toBe('لا زر تحميل: ملفه ليس على الـ NAS.');
    // the settings say no anyway: the reason would mislead (fixing it would bring no button)
    expect(downloadResult(false, d('off', true, false, 'no_file'))).toBe('لا زر تحميل.');
    expect(downloadResult(false, d('inherit', false, false, 'hidden'))).toBe('لا زر تحميل.');
    expect(downloadResult(true, d('on', false, true))).toBe('حلقاته تُحمَّل، إلا ما استثنيته منها.');
    expect(downloadResult(true, d('inherit', false, false))).toBe('حلقاته لا تُحمَّل، إلا ما فعّلته منها.');
    expect(downloadResult(true, d('on', false, false, 'hidden'))).toBe('لا تُحمَّل حلقاته: غير ظاهر للمشتركين.');
    expect(episodeLabel({ seasonNumber: 2, number: 14, name: 'الحلقة 14' })).toBe('م2 ح14 · الحلقة 14');
    expect(episodeLabel({ seasonNumber: null, number: 3, name: 'الوداع' })).toBe('ح3 · الوداع');
    expect(episodeLabel({ seasonNumber: 1, number: null, name: 'حلقة خاصة' })).toBe('م1 · حلقة خاصة');
    expect(episodeLabel({ seasonNumber: null, number: null, name: 'حلقة خاصة' })).toBe('حلقة خاصة');
  });

  // ---- T110: the download speed of one title and of an episode (FR-1504, contract 6.6) ----
  it('T110: a film: what applies, where it comes from and the real numbers; a policy of its own is sent with its button', async () => {
    const box = await openFix();
    const form = within(box).getByRole('form', { name: 'سرعة تحميل «الرسالة»' });
    const select = within(form).getByRole('combobox', { name: 'سرعة تحميل «الرسالة»' }) as HTMLSelectElement;
    const save = () => within(form).getByRole('button', { name: 'حفظ السرعة' }) as HTMLButtonElement;
    expect(select.value).toBe('inherit');
    expect([...select.options].map((o) => o.textContent)).toEqual(['يتبع القسم', 'سرعة ثابتة', 'نسبة من مدة الفيديو']);
    expect(within(form).getByTestId('rate-now').textContent).toBe('يسري الآن: سرعة ثابتة 1 ميجابايت/ث (من الإعداد العام) · 1 ميجابايت/ث · يكتمل في 26 دقيقة');
    expect(save().disabled).toBe(true);
    fireEvent.submit(form); // Enter in a field that was not changed: nothing to send
    await new Promise((r) => setTimeout(r, 50));
    expect(posts()).toEqual([]);
    fireEvent.change(select, { target: { value: 'ratio' } });
    fireEvent.click(within(form).getByRole('button', { name: '25%' }));
    expect(within(form).getByTestId('rate-now').textContent).toContain('لم يُحفظ التغيير بعد');
    expect(posts()).toEqual([]); // typing sends nothing
    title = { ...title, downloadRate: { own: { mode: 'ratio', value: 25 }, effective: { mode: 'ratio', value: 25, from: 'title' }, bytesPerSecond: 894_784, seconds: 1801 } };
    fireEvent.click(save());
    await waitFor(() => expect(posts().at(-1)).toEqual({ method: 'PUT', url: `/api/admin/titles/${FILM}/override`, body: { downloadRate: { mode: 'ratio', value: 25 } } }));
    expect((await screen.findByRole('status')).textContent).toContain('حُفظت سرعة التحميل لـ«الرسالة».');
    // the answer of the server: its own policy now, with the new numbers, and nothing left unsaved
    await waitFor(() => expect(screen.getByTestId('rate-now').textContent).toBe('يسري الآن: 25% من مدة الفيديو (إعداده الخاص) · 874 كيلوبايت/ث · يكتمل في 30 دقيقة'));
    const again = screen.getByRole('form', { name: 'سرعة تحميل «الرسالة»' });
    expect((within(again).getByRole('combobox', { name: 'سرعة تحميل «الرسالة»' }) as HTMLSelectElement).value).toBe('ratio');
    expect(within(again).getByRole('button', { name: '25%' }).getAttribute('aria-pressed')).toBe('true');
    // a value that cannot be sent: said, and the button stays off
    fireEvent.change(within(again).getByRole('spinbutton', { name: 'سرعة تحميل «الرسالة»: النسبة' }), { target: { value: '500' } });
    expect(within(again).getByRole('alert').textContent).toContain('من 5 إلى 200');
    expect((within(again).getByRole('button', { name: 'حفظ السرعة' }) as HTMLButtonElement).disabled).toBe(true);
    // back to following its section
    fireEvent.change(within(again).getByRole('combobox', { name: 'سرعة تحميل «الرسالة»' }), { target: { value: 'inherit' } });
    fireEvent.click(within(again).getByRole('button', { name: 'حفظ السرعة' }));
    await waitFor(() => expect(posts().at(-1)?.body).toEqual({ downloadRate: { mode: 'inherit', value: null } }));
  });

  it('T110: a series has no numbers of its own; one episode at a time opens its speed, and is sent to the episode', async () => {
    const ep = (n: number, rate: Partial<AdminRate> = {}) => ({ id: `${n}`.repeat(32), seasonNumber: 1, number: n, name: `الحلقة ${n}`, download: { own: 'inherit' as const, effective: true, blocked: null }, downloadRate: { ...RATE, bytesPerSecond: 1_048_576, seconds: 300, ...rate } });
    title = {
      ...title, name: 'باب الحارة', kind: 'series', files: [],
      download: { own: 'on', inherited: false, effective: true, blocked: null },
      downloadRate: { own: { mode: 'ratio', value: 100 }, effective: { mode: 'ratio', value: 100, from: 'title' }, bytesPerSecond: null, seconds: null },
      episodes: [ep(1, { effective: { mode: 'ratio', value: 100, from: 'title' }, bytesPerSecond: 116_508, seconds: 2701 }), ep(2, { own: { mode: 'fixed', value: 0 }, effective: { mode: 'fixed', value: 0, from: 'episode' }, bytesPerSecond: null, seconds: null })],
    };
    const box = await openFix();
    expect(within(within(box).getByRole('form', { name: 'سرعة تحميل «باب الحارة»' })).getByTestId('rate-now').textContent).toBe('يسري الآن: 100% من مدة الفيديو (إعداده الخاص)');
    expect(within(box).getByText(/حلقة بعينها تخالف المسلسل \(حلقتان، منها 1 بإعداد خاص\)/)).toBeTruthy(); // the second differs in its speed
    const rows = within(within(box).getByRole('list', { name: 'حلقات «باب الحارة»' })).getAllByRole('listitem');
    const first = within(rows[0] as HTMLElement).getByRole('button', { name: 'سرعة م1 ح1 · الحلقة 1' });
    expect([first.textContent, within(rows[1] as HTMLElement).getByRole('button', { name: 'سرعة م1 ح2 · الحلقة 2' }).textContent]).toEqual(['السرعة', 'سرعة خاصة']);
    expect(within(box).queryByRole('form', { name: /سرعة تحميل م1/ })).toBeNull();
    fireEvent.click(first);
    const form = within(rows[0] as HTMLElement).getByRole('form', { name: 'سرعة تحميل م1 ح1 · الحلقة 1' });
    expect((within(form).getByRole('combobox') as HTMLSelectElement).options[0]?.textContent).toBe('تتبع المسلسل');
    expect(within(form).getByTestId('rate-now').textContent).toBe('يسري الآن: 100% من مدة الفيديو (من العمل) · 114 كيلوبايت/ث · يكتمل في 45 دقيقة');
    fireEvent.change(within(form).getByRole('combobox'), { target: { value: 'fixed' } });
    fireEvent.change(within(form).getByRole('spinbutton'), { target: { value: '2' } });
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ السرعة' }));
    await waitFor(() => expect(posts().at(-1)).toEqual({ method: 'PUT', url: `/api/admin/episodes/${'1'.repeat(32)}/download`, body: { downloadRate: { mode: 'fixed', value: 2 } } }));
    expect((await screen.findByRole('status')).textContent).toContain('حُفظت سرعة التحميل لـ«م1 ح1 · الحلقة 1».');
    // the other episode: no cap, nothing to measure; opening it closes the first
    fireEvent.click(screen.getByRole('button', { name: 'سرعة م1 ح2 · الحلقة 2' }));
    expect(screen.queryByRole('form', { name: 'سرعة تحميل م1 ح1 · الحلقة 1' })).toBeNull();
    expect(within(screen.getByRole('form', { name: 'سرعة تحميل م1 ح2 · الحلقة 2' })).getByTestId('rate-now').textContent).toBe('يسري الآن: بلا حد (إعداده الخاص)');
    fireEvent.click(screen.getByRole('button', { name: 'سرعة م1 ح2 · الحلقة 2' }));
    expect(screen.queryByRole('form', { name: /سرعة تحميل م1/ })).toBeNull();
  });

  it('T110: what was typed and not saved does not follow the owner to another title, nor survive a save from elsewhere', () => {
    const dl: TitleDownloadState = { own: 'inherit', inherited: false, effective: false, blocked: null };
    const panel = (id: string, name: string, rate: AdminRate) => <TitleDownload id={id} name={name} series={false} download={dl} downloadRate={rate} episodes={[]} busy={false} run={() => {}} />;
    const { rerender } = render(panel(FILM, 'الرسالة', RATE));
    fireEvent.change(screen.getByRole('combobox', { name: 'سرعة تحميل «الرسالة»' }), { target: { value: 'fixed' } });
    expect(screen.getByTestId('rate-now').textContent).toContain('لم يُحفظ التغيير بعد');
    // another title, with the same saved policy: its own form, nothing typed in it
    rerender(panel(EP, 'عمر المختار', RATE));
    expect((screen.getByRole('combobox', { name: 'سرعة تحميل «عمر المختار»' }) as HTMLSelectElement).value).toBe('inherit');
    expect(screen.getByTestId('rate-now').textContent).not.toContain('لم يُحفظ');
    // the same title after its policy changed on the server: the form starts from the new one
    fireEvent.change(screen.getByRole('combobox', { name: 'سرعة تحميل «عمر المختار»' }), { target: { value: 'fixed' } });
    rerender(panel(EP, 'عمر المختار', { ...RATE, own: { mode: 'ratio', value: 30 }, effective: { mode: 'ratio', value: 30, from: 'title' } }));
    expect((screen.getByRole('combobox', { name: 'سرعة تحميل «عمر المختار»' }) as HTMLSelectElement).value).toBe('ratio');
    expect((screen.getByRole('spinbutton', { name: 'سرعة تحميل «عمر المختار»: النسبة' }) as HTMLInputElement).value).toBe('30');
  });

  it('none: said so; helpers', async () => {
    await openAdmin();
    expect(await screen.findByText('لا بلاغات مفتوحة.')).toBeTruthy();
    expect(techLine({ container: 'mkv', video: 'hevc', bitDepth: 10, size: '1920x1080', audio: ['eac3 eng'], subtitles: [], positionS: 65 })).toContain('MKV · hevc 10bit · 1920x1080 · صوت: eac3 eng · عند');
    expect(techLine({})).toBe('');
    expect(errorLines(new ApiError('VALIDATION', 'x', 422, { hiddenUntil: '90 days at most' }))).toEqual(['الإخفاء المؤقت 90 يوماً على الأكثر']);
  });
});
