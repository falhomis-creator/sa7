// T111 — The "تحميل" button of the subscriber (FR-1501, FR-1505; contract 3.5, 3.7, 3.12).
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DownloadButton, startDownload } from '../src/components/DownloadButton';
import { routes } from '../src/app/router';
import { fileSize } from '../src/lib/format';
import { makeQueryClient } from '../src/lib/queryClient';
import type { DownloadLink, EpisodeInfo, FileInfo, SeasonEpisodes, TitleDetail } from '../src/lib/types';

const MOVIE = 'a'.repeat(32);
const SERIES = 'b'.repeat(32);
const S1 = '1'.repeat(32);
const V2 = 'c'.repeat(32);
const MB = 1_048_576;

const file = (more: Partial<FileInfo> = {}): FileInfo => ({
  sourceId: 'f'.repeat(32), quality: '720p', container: 'mp4', sizeBytes: 700 * MB, durationS: 6120, compat: 'web', highBitrate: false,
  audio: [], subtitles: [], ...more,
});
const detail = (more: Partial<TitleDetail> = {}): TitleDetail => ({
  id: MOVIE, kind: 'movie', name: 'عائلة زيزي', year: 1963, rating: null, sectionId: 3, posterTag: null,
  badges: { quality: '720p', lang: null, isNew: false, needsVlc: false }, seasonCount: null, episodeCount: null,
  originalTitle: null, overview: null, genres: [], runtimeS: 6120, officialRating: null,
  premiereDate: null, backdropTag: null, section: { id: 3, name: 'الأفلام العربية' }, files: [file()], seasons: [], album: null, artist: null,
  download: true, ...more,
});
const ep = (n: number, more: Partial<EpisodeInfo> = {}): EpisodeInfo => ({
  id: `${n}`.padStart(32, 'e'), titleId: SERIES, seasonId: S1, seasonNumber: 1, number: n, numberEnd: null, name: `الحلقة ${n}`,
  overview: null, runtimeS: 2580, imageTag: null, quality: '1080p', compat: 'web', highBitrate: false, download: false, ...more,
});
const SERIES_DETAIL = detail({
  id: SERIES, kind: 'series', name: 'باب الحارة', runtimeS: null, seasonCount: 1, episodeCount: 3, files: [], download: false,
  seasons: [{ id: S1, name: 'الموسم 1', number: 1, episodeCount: 3, posterTag: null }],
});
const LINK: DownloadLink = { url: '/dl/GRANT/%D8%B9%D8%A7%D8%A6%D9%84%D8%A9.mp4', name: 'عائلة زيزي.mp4', sizeBytes: 700 * MB, expiresInS: 21600 };

type Answer = { status: number; body: unknown } | 'network';
const refusal = (status: number, code: string, message: string): Answer => ({ status, body: { error: { code, message, details: null } } });
const GONE = refusal(404, 'NOT_FOUND', 'لم نجد هذا العمل.');

interface World {
  title: TitleDetail;
  episodes?: EpisodeInfo[];
  /** What each press gets, in order; the last one repeats. */
  download: Answer[];
}
function serve(w: World) {
  const calls: { method: string; url: string; body: unknown }[] = [];
  let presses = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? 'GET';
      calls.push({ method, url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'X-Sa7-Build': 'dev' } });
      if (url.startsWith('/api/download/')) {
        const a = w.download[Math.min(presses++, w.download.length - 1)] as Answer;
        if (a === 'network') throw new TypeError('offline');
        return json(a.status, a.body);
      }
      if (url.startsWith('/api/titles/')) return json(200, w.title);
      if (url.startsWith('/api/seasons/')) return json(200, { season: SERIES_DETAIL.seasons[0], titleId: SERIES, items: w.episodes ?? [] } as SeasonEpisodes);
      return json(404, { error: { code: 'NOT_FOUND', message: 'لا شيء', details: null } });
    }),
  );
  return {
    calls,
    posts: () => calls.filter((c) => c.method === 'POST'),
    reads: (part: string) => calls.filter((c) => c.method === 'GET' && c.url.includes(part)).length,
  };
}
/** The page as the subscriber opens it; what the button would open is caught instead of opened. */
function open(path: string) {
  const anchors: { href: string; download: string }[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    if (this.hasAttribute('download')) anchors.push({ href: this.getAttribute('href') ?? '', download: this.download });
  });
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, anchors };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const button = (name: string | RegExp = /^تحميل /) => screen.getByRole('button', { name });
const noButton = () => expect(screen.queryByRole('button', { name: /تحميل/ })).toBeNull();

describe('a film', () => {
  it('download: false leaves no trace: no button, enabled or not, and no word about downloading', async () => {
    serve({ title: detail({ download: false }), download: [GONE] });
    open(`/title/${MOVIE}`);
    await screen.findByRole('link', { name: 'تشغيل' });
    noButton();
    const page = screen.getByRole('article');
    expect(page.textContent).not.toMatch(/تحميل|تنزيل/);
    expect(within(page).queryByRole('status')).toBeNull();
  });

  it('download: true: the button beside "play", named for the title, with the size of the file', async () => {
    serve({ title: detail(), download: [{ status: 200, body: LINK }] });
    open(`/title/${MOVIE}`);
    const b = await screen.findByRole('button', { name: 'تحميل عائلة زيزي' });
    expect(b.textContent).toBe('تحميل700 ميجابايت');
    expect(b.parentElement).toBe(screen.getByRole('link', { name: 'تشغيل' }).parentElement);
    expect((b as HTMLButtonElement).disabled).toBe(false);
  });

  it('nothing is asked before the press; the press asks for the link of the first version and opens it', async () => {
    const s = serve({ title: detail(), download: [{ status: 200, body: LINK }] });
    const { anchors } = open(`/title/${MOVIE}`);
    const b = await screen.findByRole('button', { name: 'تحميل عائلة زيزي' });
    expect(s.posts()).toEqual([]);
    fireEvent.click(b);
    expect((await screen.findByRole('status')).textContent).toMatch(/^بدأ التحميل\./);
    expect(s.posts()).toEqual([{ method: 'POST', url: `/api/download/${MOVIE}`, body: { sourceId: null, deviceId: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/) } }]);
    // the real startDownload ran: a hidden link with "download", pressed and taken away
    expect(anchors).toEqual([{ href: LINK.url, download: LINK.name }]);
    expect(document.querySelector('a[download]')).toBeNull();
    // the button is still there: a second press is a second link
    fireEvent.click(button());
    await waitFor(() => expect(s.posts()).toHaveLength(2));
  });

  it('while the link is asked for the button waits and says so; a second press asks nothing', async () => {
    let answer: (r: Response) => void = () => undefined;
    const s = serve({ title: detail(), download: [] });
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((url: string, init?: RequestInit) => {
      if (!url.startsWith('/api/download/')) return real(url, init);
      void real(url, init).catch(() => undefined); // counted
      return new Promise<Response>((res) => { answer = res; });
    }));
    open(`/title/${MOVIE}`);
    fireEvent.click(await screen.findByRole('button', { name: 'تحميل عائلة زيزي' }));
    const b = button() as HTMLButtonElement;
    expect(b.disabled).toBe(true);
    expect(b.getAttribute('aria-busy')).toBe('true');
    expect(b.textContent).toBe('جارٍ التحضير…');
    fireEvent.click(b);
    expect(s.posts()).toHaveLength(1);
    answer(new Response(JSON.stringify(LINK), { headers: { 'X-Sa7-Build': 'dev' } }));
    await screen.findByRole('status');
    expect((button() as HTMLButtonElement).disabled).toBe(false);
    expect(button().getAttribute('aria-busy')).toBe('false');
    expect(button().textContent).toBe('تحميل700 ميجابايت');
  });

  it('another version: its own size, and the press asks for that version', async () => {
    const s = serve({ title: detail({ files: [file(), file({ sourceId: V2, quality: '1080p', container: 'mkv', sizeBytes: 1536 * MB })] }), download: [{ status: 200, body: LINK }] });
    open(`/title/${MOVIE}`);
    const group = await screen.findByRole('group', { name: 'النسخة' });
    fireEvent.click(within(group).getAllByRole('button')[1] as HTMLElement);
    expect(button().textContent).toBe('تحميل1.5 جيجابايت');
    fireEvent.click(button());
    await screen.findByRole('status');
    expect(s.posts()[0]?.body).toEqual({ sourceId: V2, deviceId: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/) });
    // back to the first: a new button, without the word of the other one
    fireEvent.click(within(group).getAllByRole('button')[0] as HTMLElement);
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(button());
    await screen.findByRole('status');
    expect(s.posts()[1]?.body).toEqual({ sourceId: null, deviceId: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/) });
    // the same phone both times (decision ق-01)
    expect((s.posts()[1]?.body as { deviceId: string }).deviceId).toBe((s.posts()[0]?.body as { deviceId: string }).deviceId);
  });

  it('404: the owner turned it off since the page was read. The button goes without a word and the title is read again', async () => {
    const world: World = { title: detail(), download: [GONE] };
    const s = serve(world);
    const { anchors } = open(`/title/${MOVIE}`);
    const b = await screen.findByRole('button', { name: 'تحميل عائلة زيزي' });
    expect(s.reads('/api/titles/')).toBe(1);
    world.title = detail({ download: false, overview: 'قرئ من جديد' });
    fireEvent.click(b);
    await waitFor(() => noButton());
    expect(await screen.findByText('قرئ من جديد')).toBeTruthy();
    expect(s.reads('/api/titles/')).toBe(2);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('article').textContent).not.toMatch(/تحميل|لم نجد/);
    expect(anchors).toEqual([]);
    expect(screen.getByRole('link', { name: 'تشغيل' })).toBeTruthy(); // the film still plays
  });

  it('404 while the title still says true (a cached answer): the button stays away all the same', async () => {
    const s = serve({ title: detail(), download: [GONE] });
    open(`/title/${MOVIE}`);
    fireEvent.click(await screen.findByRole('button', { name: 'تحميل عائلة زيزي' }));
    await waitFor(() => expect(s.reads('/api/titles/')).toBe(2));
    noButton();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['the file is not on the NAS just now', refusal(409, 'FILE_MISSING', 'الملف غير متاح حالياً.'), 'الملف غير متاح حالياً.'],
    ['too many presses', refusal(429, 'RATE_LIMITED', 'طلبات كثيرة، انتظر قليلاً.'), 'طلبات كثيرة، انتظر قليلاً.'],
    ['maintenance', refusal(503, 'MAINTENANCE', 'الاستراحة متوقفة للصيانة.'), 'الاستراحة متوقفة للصيانة.'],
    ['no network', 'network' as Answer, /الاتصال|الشبكة/],
  ])('any other refusal is said in its own words and the button stays: %s', async (_n, answer, said) => {
    const s = serve({ title: detail(), download: [answer, { status: 200, body: LINK }] });
    const { anchors } = open(`/title/${MOVIE}`);
    fireEvent.click(await screen.findByRole('button', { name: 'تحميل عائلة زيزي' }));
    const alert = await screen.findByRole('alert');
    if (typeof said === 'string') expect(alert.textContent).toBe(said);
    else expect(alert.textContent).toMatch(said);
    expect(anchors).toEqual([]);
    expect(s.reads('/api/titles/')).toBe(1); // nothing is read again: the title did not change
    expect((button() as HTMLButtonElement).disabled).toBe(false);
    // the next press works, and the error goes
    fireEvent.click(button());
    await screen.findByRole('status');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(anchors).toHaveLength(1);
  });

  it('a song has it beside "استماع"', async () => {
    serve({ title: detail({ kind: 'audio', files: [file({ container: 'mp3', sizeBytes: 5 * MB })] }), download: [GONE] });
    open(`/title/${MOVIE}`);
    const listen = await screen.findByRole('button', { name: 'استماع' });
    expect(button().parentElement).toBe(listen.parentElement);
    expect(button().textContent).toBe('تحميل5 ميجابايت');
  });

  it('a title with no file: no button whatever it says', async () => {
    serve({ title: detail({ files: [] }), download: [GONE] });
    open(`/title/${MOVIE}`);
    await screen.findByText('هذا العمل غير متاح حالياً');
    noButton();
  });
});

describe('a series', () => {
  const EPS = [ep(1, { download: true, name: 'البداية' }), ep(2), ep(3, { download: true, number: null, name: 'حلقة خاصة' })];

  it('a button at each episode that allows it and nothing at the others; none for the series itself', async () => {
    serve({ title: { ...SERIES_DETAIL, download: true }, episodes: EPS, download: [GONE] });
    open(`/title/${SERIES}`);
    await screen.findByText('البداية');
    expect(screen.getAllByRole('button', { name: /^تحميل/ }).map((b) => b.getAttribute('aria-label'))).toEqual(['تحميل الحلقة 1', 'تحميل حلقة خاصة']);
    const rows = screen.getAllByRole('listitem').filter((li) => li.querySelector('a[href^="/watch/"]'));
    expect(rows.map((li) => li.querySelectorAll('button').length)).toEqual([1, 0, 1]);
    expect(rows[1]?.textContent).not.toMatch(/تحميل/);
    // the round button has no word of its own, and is not inside the link that plays
    const b = button('تحميل الحلقة 1');
    expect(b.textContent).toBe('');
    expect(b.closest('a')).toBeNull();
  });

  it('the press asks for that episode and does not start playing it', async () => {
    const s = serve({ title: SERIES_DETAIL, episodes: EPS, download: [{ status: 200, body: { ...LINK, name: 'باب الحارة - 1.mp4' } }] });
    const { router, anchors } = open(`/title/${SERIES}`);
    fireEvent.click(await screen.findByRole('button', { name: 'تحميل الحلقة 1' }));
    expect((await screen.findByRole('status')).textContent).toMatch(/^بدأ التحميل\./);
    expect(s.posts()).toEqual([{ method: 'POST', url: `/api/download/${'1'.padStart(32, 'e')}`, body: { sourceId: null, deviceId: expect.stringMatching(/^[A-Za-z0-9_-]{22}$/) } }]);
    expect(anchors).toEqual([{ href: LINK.url, download: 'باب الحارة - 1.mp4' }]);
    expect(router.state.location.pathname).toBe(`/title/${SERIES}`);
  });

  it('404 on an episode: its button goes without a word, the season is read again, the others stay', async () => {
    const world: World = { title: SERIES_DETAIL, episodes: EPS, download: [GONE] };
    const s = serve(world);
    open(`/title/${SERIES}`);
    const b = await screen.findByRole('button', { name: 'تحميل الحلقة 1' });
    expect(s.reads('/api/seasons/')).toBe(1);
    world.episodes = [ep(1, { name: 'البداية' }), ep(2), ep(3, { download: true, number: null, name: 'حلقة خاصة' })];
    fireEvent.click(b);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'تحميل الحلقة 1' })).toBeNull());
    await waitFor(() => expect(s.reads('/api/seasons/')).toBe(2));
    expect(s.reads('/api/titles/')).toBe(1);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('button', { name: 'تحميل حلقة خاصة' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /^تشغيل الحلقة 1/ })).toBeTruthy();
  });

  it('an error at an episode is said in its row', async () => {
    serve({ title: SERIES_DETAIL, episodes: EPS, download: [refusal(503, 'NAS_DOWN', 'المكتبة غير متصلة الآن.')] });
    open(`/title/${SERIES}`);
    fireEvent.click(await screen.findByRole('button', { name: 'تحميل الحلقة 1' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toBe('المكتبة غير متصلة الآن.');
    expect(alert.closest('li')).toBe(button('تحميل الحلقة 1').closest('li'));
  });
});

describe('the button by itself', () => {
  const show = (props: Partial<Parameters<typeof DownloadButton>[0]> = {}) => {
    const onGone = vi.fn();
    const start = vi.fn();
    render(<DownloadButton itemId={MOVIE} label="تحميل فيلم" onGone={onGone} start={start} {...props} />);
    return { onGone, start };
  };

  it('opens what the backend gave, as given', async () => {
    serve({ title: detail(), download: [{ status: 200, body: LINK }] });
    const { start, onGone } = show();
    fireEvent.click(button());
    await screen.findByRole('status');
    expect(start.mock.calls).toEqual([[LINK.url, LINK.name]]);
    expect(onGone).not.toHaveBeenCalled();
  });

  it('404 tells the page once, and draws nothing from then on', async () => {
    serve({ title: detail(), download: [GONE] });
    const { start, onGone } = show();
    fireEvent.click(button());
    await waitFor(() => expect(onGone).toHaveBeenCalledTimes(1));
    expect(document.body.textContent).toBe('');
    expect(start).not.toHaveBeenCalled();
  });

  it('another error does not tell the page', async () => {
    serve({ title: detail(), download: [refusal(409, 'FILE_MISSING', 'الملف غير متاح حالياً.')] });
    const { onGone } = show();
    fireEvent.click(button());
    await screen.findByRole('alert');
    expect(onGone).not.toHaveBeenCalled();
  });

  it('a browser that refuses to open the link: a plain word, not a silent button', async () => {
    serve({ title: detail(), download: [{ status: 200, body: LINK }] });
    show({ start: () => { throw new Error('blocked'); } });
    fireEvent.click(button());
    expect((await screen.findByRole('alert')).textContent).toBe('حدث خطأ، حاول مرة أخرى.');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('no size known: the word alone; an id is sent safely', async () => {
    const s = serve({ title: detail(), download: [{ status: 200, body: LINK }] });
    show({ itemId: 'a/b?c', sizeBytes: null });
    expect(button().textContent).toBe('تحميل');
    fireEvent.click(button());
    await screen.findByRole('status');
    expect(s.posts()[0]?.url).toBe('/api/download/a%2Fb%3Fc');
  });
});

describe('startDownload', () => {
  it('a hidden link with the address and the name, pressed once and removed', () => {
    const seen: { href: string | null; download: string; rel: string; shown: string; inPage: boolean }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      seen.push({ href: this.getAttribute('href'), download: this.download, rel: this.rel, shown: this.style.display, inPage: document.body.contains(this) });
    });
    startDownload('/dl/G/x.mp4', 'فيلم.mp4');
    expect(seen).toEqual([{ href: '/dl/G/x.mp4', download: 'فيلم.mp4', rel: 'noopener', shown: 'none', inPage: true }]);
    expect(document.querySelector('a')).toBeNull();
  });
});

describe('fileSize', () => {
  it.each([
    [700 * MB, '700 ميجابايت'], [1536 * MB, '1.5 جيجابايت'], [999 * MB, '999 ميجابايت'], [1000 * MB, '1 جيجابايت'], [4 * 1024 * MB, '4 جيجابايت'],
    [MB, '1 ميجابايت'], [MB - 1, '1 ميجابايت'], [1023 * 1024, '1023 كيلوبايت'], [1023.6 * 1024, '1 ميجابايت'], [999.6 * MB, '1 جيجابايت'], [1100 * MB, '1.1 جيجابايت'], [512 * 1024, '512 كيلوبايت'], [10, '1 كيلوبايت'], [0, ''], [-5, ''], [null, ''],
  ])('%s -> "%s"', (bytes, text) => {
    expect(fileSize(bytes)).toBe(text);
  });
});
