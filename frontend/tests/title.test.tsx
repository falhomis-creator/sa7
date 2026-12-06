// T050 — Title page (contract 3.5, 3.7, FR-004, FR-107).
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearDevice, saveProgress, setLastEpisode } from '../src/device/store';
import { routes } from '../src/app/router';
import { duration } from '../src/lib/format';
import { makeQueryClient } from '../src/lib/queryClient';
import type { EpisodeInfo, FileInfo, SeasonEpisodes, TitleDetail } from '../src/lib/types';
import { defaultSeason, episodeTitle, trackList, versionLabel } from '../src/pages/Title';

const MOVIE = 'a'.repeat(32);
const SERIES = 'b'.repeat(32);
const S1 = '1'.repeat(32);
const S2 = '2'.repeat(32);
const S0 = '0'.repeat(32);

const file = (more: Partial<FileInfo> = {}): FileInfo => ({
  sourceId: 'f'.repeat(32), quality: '720p', container: 'rmvb', sizeBytes: 1, durationS: 6120, compat: 'vlc', highBitrate: false,
  audio: [{ index: 1, lang: 'ara', label: 'العربية' }],
  subtitles: [{ index: 2, lang: 'ara', label: 'العربية', text: true }, { index: 3, lang: 'eng', label: 'الإنجليزية', text: false }],
  ...more,
});
const detail = (more: Partial<TitleDetail> = {}): TitleDetail => ({
  id: MOVIE, kind: 'movie', name: 'عائلة زيزي', year: 1963, rating: 7.9, sectionId: 3, posterTag: 'p',
  badges: { quality: '720p', lang: null, isNew: false, needsVlc: true }, seasonCount: null, episodeCount: null,
  originalTitle: 'Zizi Family', overview: 'قصة عائلة.', genres: [{ id: 1, label: 'كوميدي' }], runtimeS: 6120, officialRating: null,
  premiereDate: null, backdropTag: null, section: { id: 3, name: 'الأفلام العربية' }, files: [file()], seasons: [], album: null, artist: null, download: false,
  ...more,
});
const ep = (n: number, season: string, more: Partial<EpisodeInfo> = {}): EpisodeInfo => ({
  id: `${n}`.padStart(32, 'e'), titleId: SERIES, seasonId: season, seasonNumber: 1, number: n, numberEnd: null, name: `الحلقة ${n}`,
  overview: null, runtimeS: 2580, imageTag: null, quality: '1080p', compat: 'remux', highBitrate: false, download: false, ...more,
});
const SERIES_DETAIL = detail({
  id: SERIES, kind: 'series', name: 'باب الحارة', runtimeS: null, seasonCount: 2, episodeCount: 3, files: [],
  badges: { quality: '720p', lang: null, isNew: false, needsVlc: false },
  seasons: [
    { id: S1, name: 'الموسم 1', number: 1, episodeCount: 2, posterTag: null },
    { id: S2, name: 'الموسم 2', number: 2, episodeCount: 1, posterTag: null },
    { id: S0, name: 'حلقات خاصة', number: 0, episodeCount: 0, posterTag: null },
  ],
});
const EPISODES: Record<string, SeasonEpisodes> = {
  [S1]: { season: SERIES_DETAIL.seasons[0] as never, titleId: SERIES, items: [ep(1, S1, { name: 'البداية' }), ep(2, S1, { compat: 'vlc' })] },
  [S2]: { season: SERIES_DETAIL.seasons[1] as never, titleId: SERIES, items: [ep(3, S2, { number: 1, numberEnd: 2, name: 'الحلقة 1' })] },
};

function serve(titles: Record<string, TitleDetail | null>) {
  const calls: string[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      calls.push(url);
      const t = /\/api\/titles\/([^/?]+)/.exec(url)?.[1];
      const s = /\/api\/seasons\/([^/]+)\/episodes/.exec(url)?.[1];
      const body = t ? titles[t] : s ? EPISODES[s] : undefined;
      if (!body) return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'لم نجد هذا العمل.', details: null } }), { status: 404 });
      return new Response(JSON.stringify(body), { headers: { 'X-Sa7-Build': 'dev' } });
    }),
  );
  return calls;
}
function open(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
afterEach(() => vi.unstubAllGlobals());

describe('a film', () => {
  it('its name, details, badges and genres, and the section it is in', async () => {
    serve({ [MOVIE]: detail() });
    open(`/title/${MOVIE}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'عائلة زيزي' })).toBeTruthy();
    expect(screen.getByText('Zizi Family')).toBeTruthy();
    expect(screen.getByText('1963 · ساعة و42 دقيقة · ★ 7.9')).toBeTruthy();
    const about = screen.getByRole('list', { name: 'عن العمل' });
    expect(within(about).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['720p', 'يعمل في VLC', 'كوميدي']);
    expect(screen.getByRole('link', { name: 'الأفلام العربية' }).getAttribute('href')).toBe('/section/3');
  });

  it('ق-08: a series with a later part shows the year it began and its newest, left to right; a series of one year, that year', async () => {
    serve({ [SERIES]: { ...SERIES_DETAIL, year: 2024, latestYear: 2026, rating: null }, [MOVIE]: detail({ kind: 'series', runtimeS: null, files: [], year: null, latestYear: 2026, rating: null }) });
    open(`/title/${SERIES}`);
    await screen.findByRole('heading', { level: 1, name: 'باب الحارة' });
    const years = screen.getByText('2024 – 2026');
    expect([years.tagName, years.getAttribute('dir'), years.parentElement?.textContent]).toEqual(['SPAN', 'ltr', '2024 – 2026 · موسمان']);
  });

  it('ق-08: a series with no year of its own shows the year of its folder alone', async () => {
    serve({ [MOVIE]: detail({ kind: 'series', runtimeS: null, files: [], year: null, latestYear: 2026, rating: null }) });
    open(`/title/${MOVIE}`);
    await screen.findByRole('heading', { level: 1, name: 'عائلة زيزي' });
    const line = screen.getByText('2026');
    expect([line.tagName, line.querySelector('span')]).toEqual(['P', null]);
  });

  it('play opens /watch/{id}; sound and subtitles listed, image subtitles marked as VLC (FR-107)', async () => {
    serve({ [MOVIE]: detail() });
    const router = open(`/title/${MOVIE}`);
    const play = await screen.findByRole('link', { name: 'تشغيل' });
    expect(play.getAttribute('href')).toBe(`/watch/${MOVIE}`);
    expect(screen.getByText('العربية، الإنجليزية (في VLC)')).toBeTruthy();
    expect(screen.getByText(/يُفتح في تطبيق VLC/)).toBeTruthy();
    fireEvent.click(play);
    expect(router.state.location.pathname).toBe(`/watch/${MOVIE}`);
  });

  it('several versions: choose one, and play opens that one; the choice is in the address', async () => {
    const v2 = file({ sourceId: 'c'.repeat(32), quality: '1080p', container: 'mkv', compat: 'remux' });
    serve({ [MOVIE]: detail({ files: [file(), v2] }) });
    const router = open(`/title/${MOVIE}`);
    const group = await screen.findByRole('group', { name: 'النسخة' });
    const buttons = within(group).getAllByRole('button');
    expect(buttons.map((b) => b.getAttribute('aria-pressed'))).toEqual(['true', 'false']);
    fireEvent.click(buttons[1] as HTMLElement);
    expect(router.state.location.search).toBe(`?source=${'c'.repeat(32)}`);
    expect(screen.getByRole('link', { name: 'تشغيل' }).getAttribute('href')).toBe(`/watch/${MOVIE}?source=${'c'.repeat(32)}`);
    expect(screen.queryByText(/يُفتح في تطبيق VLC/)).toBeNull();
  });

  it('a song says "استماع"; a title without a file says it is not available', async () => {
    serve({ [MOVIE]: detail({ kind: 'audio', artist: 'فرقة', album: 'شيلات' }), ['c'.repeat(32)]: detail({ id: 'c'.repeat(32), files: [] }) });
    open(`/title/${MOVIE}`);
    expect(await screen.findByRole('button', { name: 'استماع' })).toBeTruthy(); // the audio player, not /watch (T057)
    expect(screen.getByText('فرقة · شيلات')).toBeTruthy();
    open(`/title/${'c'.repeat(32)}`);
    expect(await screen.findByText('هذا العمل غير متاح حالياً')).toBeTruthy();
  });

  it('a long story is cut to four lines with "المزيد"', async () => {
    serve({ [MOVIE]: detail({ overview: 'ق'.repeat(400) }) });
    open(`/title/${MOVIE}`);
    const more = await screen.findByRole('button', { name: 'المزيد' });
    expect(more.previousElementSibling?.className).toContain('line-clamp-4');
    fireEvent.click(more);
    expect(screen.getByRole('button', { name: 'أقل' }).previousElementSibling?.className).not.toContain('line-clamp-4');
  });

  it('not found, or not an id at all', async () => {
    serve({});
    open(`/title/${MOVIE}`);
    expect(await screen.findByText('العمل غير موجود')).toBeTruthy();
    const calls = serve({});
    open('/title/xyz');
    expect(screen.getAllByText('العمل غير موجود').length).toBeGreaterThan(0);
    expect(calls).toEqual([]);
  });
});

describe('a series', () => {
  it('opens on the first numbered season, lists its episodes, each playing on its own', async () => {
    serve({ [SERIES]: SERIES_DETAIL });
    open(`/title/${SERIES}`);
    const group = await screen.findByRole('group', { name: 'الموسم' });
    expect(within(group).getByRole('button', { name: 'الموسم 1' }).getAttribute('aria-pressed')).toBe('true');
    expect(await screen.findByText('البداية')).toBeTruthy();
    const links = screen.getAllByRole('link', { name: /^تشغيل الحلقة/ });
    expect(links.map((l) => l.getAttribute('href'))).toEqual([`/watch/${'1'.padStart(32, 'e')}`, `/watch/${'2'.padStart(32, 'e')}`]);
    expect(links[1]?.getAttribute('aria-label')).toBe('تشغيل الحلقة 2، 43 دقيقة، يعمل في VLC');
    expect(screen.queryByRole('link', { name: 'تشغيل' })).toBeNull();
  });

  it('another season: its episodes, and the choice in the address', async () => {
    const calls = serve({ [SERIES]: SERIES_DETAIL });
    const router = open(`/title/${SERIES}`);
    fireEvent.click(await screen.findByRole('button', { name: 'الموسم 2' }));
    expect(router.state.location.search).toBe(`?season=${S2}`);
    expect(await screen.findByText('الحلقة 1-2')).toBeTruthy();
    expect(calls.some((c) => c.includes(`/api/seasons/${S2}/episodes`))).toBe(true);
  });

  it('an episode picture that fails to load gives way to its number', async () => {
    EPISODES[S1] = { ...(EPISODES[S1] as SeasonEpisodes), items: [ep(7, S1, { imageTag: 'x' })] };
    serve({ [SERIES]: SERIES_DETAIL });
    open(`/title/${SERIES}`);
    const link = await screen.findByRole('link', { name: /^تشغيل الحلقة 7/ });
    fireEvent.error(link.querySelector('img') as HTMLImageElement);
    expect(link.querySelector('img')).toBeNull();
    expect(within(link).getAllByText('7').length).toBeGreaterThan(0);
  });

  it('opening with ?season= shows that season', async () => {
    serve({ [SERIES]: SERIES_DETAIL });
    open(`/title/${SERIES}?season=${S2}`);
    expect(await screen.findByText('الحلقة 1-2')).toBeTruthy();
  });
});

describe('helpers', () => {
  it.each([
    [6120, 'ساعة و42 دقيقة'], [2580, '43 دقيقة'], [7200, 'ساعتان'], [3660, 'ساعة ودقيقة'], [7320, 'ساعتان ودقيقتان'],
    [36000, '10 ساعات'], [40, 'دقيقة'], [0, ''], [null, ''],
  ])('duration(%s) = %s', (s, text) => {
    expect(duration(s)).toBe(text);
  });

  it('the default season is the first numbered one, specials only when alone', () => {
    expect(defaultSeason(SERIES_DETAIL.seasons)?.id).toBe(S1);
    expect(defaultSeason([SERIES_DETAIL.seasons[2] as never])?.id).toBe(S0);
    expect(defaultSeason([])).toBeUndefined();
  });

  it('episode names that only repeat the number are not shown twice', () => {
    expect(episodeTitle({ number: 4, numberEnd: null, name: 'الحلقة 4' })).toEqual({ number: '4', name: null });
    expect(episodeTitle({ number: 11, numberEnd: 12, name: 'الحلقتان 11 و12' })).toEqual({ number: '11-12', name: null }); // T058c
    expect(episodeTitle({ number: 11, numberEnd: 13, name: 'الحلقات 11 إلى 13' })).toEqual({ number: '11-13', name: null });
    expect(episodeTitle({ number: 4, numberEnd: null, name: 'Episode 4' })).toEqual({ number: '4', name: null });
    expect(episodeTitle({ number: 4, numberEnd: 5, name: 'العودة' })).toEqual({ number: '4-5', name: 'العودة' });
    expect(episodeTitle({ number: null, numberEnd: null, name: 'خاصة' })).toEqual({ number: '', name: 'خاصة' });
  });

  it('version labels: quality and container; the length only when the versions differ', () => {
    const a = file();
    const b = file({ sourceId: 'c'.repeat(32), quality: '1080p', container: 'mkv', durationS: 6100 });
    expect([versionLabel(a, [a, b]), versionLabel(b, [a, b])]).toEqual(['720p · RMVB', '1080p · MKV']);
    const cut = file({ sourceId: 'd'.repeat(32), quality: null, container: 'mp4', durationS: 7500 });
    expect(versionLabel(cut, [a, cut])).toBe('MP4 · ساعتان و5 دقائق');
  });

  it('track lists without repeats', () => {
    expect(trackList([{ label: 'العربية' }, { label: 'العربية' }, { label: 'الإنجليزية', text: false }])).toBe('العربية، الإنجليزية (في VLC)');
  });
});

describe('back', () => {
  it('there is always a way back', async () => {
    serve({ [MOVIE]: detail() });
    open(`/title/${MOVIE}`);
    await waitFor(() => expect(screen.getByRole('button', { name: 'رجوع' })).toBeTruthy());
  });
});

describe('high bitrate (FR-108): said before playing', () => {
  const heavy = (more: Partial<FileInfo> = {}) => file({ sourceId: 'a'.repeat(32), quality: '1080p', container: 'mkv', compat: 'remux', highBitrate: true, ...more });
  const light = file({ sourceId: 'b'.repeat(32), quality: '720p', container: 'mp4', compat: 'web' });

  it('the only version is heavy: the warning under the play button', async () => {
    serve({ [MOVIE]: detail({ files: [heavy()] }) });
    open(`/title/${MOVIE}`);
    const note = await screen.findByRole('note');
    expect(note.textContent).toContain('جودة عالية وقد تتقطع');
    expect(within(note).queryByRole('button')).toBeNull();
  });

  it('a lighter version exists: the warning offers it, and choosing it clears the warning', async () => {
    serve({ [MOVIE]: detail({ files: [heavy(), light] }) });
    const router = open(`/title/${MOVIE}`);
    const group = await screen.findByRole('group', { name: 'النسخة' });
    expect(within(group).getAllByRole('button').map((b) => b.textContent)).toEqual(['1080p · MKVقد تتقطع', '720p · MP4']);
    fireEvent.click(within(screen.getByRole('note')).getByRole('button', { name: 'جرّب نسخة 720p · MP4' }));
    expect(router.state.location.search).toBe(`?source=${'b'.repeat(32)}`);
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('two heavy versions and a light one: the light one is offered, not the other heavy one', async () => {
    const uhd = heavy({ sourceId: 'c'.repeat(32), quality: '4K', container: 'mkv' });
    serve({ [MOVIE]: detail({ files: [uhd, heavy(), light] }) });
    open(`/title/${MOVIE}`);
    const note = await screen.findByRole('note');
    expect(within(note).getByRole('button').textContent).toBe('جرّب نسخة 720p · MP4');
  });

  it('a light version says nothing', async () => {
    serve({ [MOVIE]: detail({ files: [light] }) });
    open(`/title/${MOVIE}`);
    await screen.findByRole('link', { name: 'تشغيل' });
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.queryByText('قد تتقطع')).toBeNull();
  });

  it('a heavy episode is marked in its row, and said to screen readers', async () => {
    const eps: SeasonEpisodes = { ...EPISODES[S1] as SeasonEpisodes, items: [ep(1, S1, { highBitrate: true }), ep(2, S1)] };
    const saved = EPISODES[S1];
    EPISODES[S1] = eps;
    try {
      serve({ [SERIES]: SERIES_DETAIL });
      open(`/title/${SERIES}`);
      const links = await screen.findAllByRole('link', { name: /^تشغيل الحلقة/ });
      expect(links[0]?.textContent).toContain('قد تتقطع');
      expect(links[0]?.getAttribute('aria-label')).toContain('جودة عالية وقد تتقطع');
      expect(links[1]?.textContent).not.toContain('قد تتقطع');
    } finally {
      EPISODES[S1] = saved as SeasonEpisodes;
    }
  });
});

describe('T085: "تابع الحلقة كذا" (FR-505)', () => {
  // an earlier test leaves another list in season 1: this group sets its own and puts the old one back
  let before: SeasonEpisodes | undefined;
  beforeEach(() => {
    clearDevice();
    localStorage.clear();
    before = EPISODES[S1];
    EPISODES[S1] = { ...(before as SeasonEpisodes), items: [ep(1, S1, { name: 'البداية' }), ep(2, S1)] };
  });
  afterEach(() => {
    EPISODES[S1] = before as SeasonEpisodes;
  });

  it('nothing kept on this phone: no button', async () => {
    serve({ [SERIES]: SERIES_DETAIL });
    open(`/title/${SERIES}`);
    await screen.findByRole('heading', { name: 'باب الحارة' });
    await screen.findByText('البداية');
    expect(screen.queryByRole('link', { name: /^تابع/ })).toBeNull();
  });

  it('the episode last played, with its season and the place it was left at; it opens the player', async () => {
    const e2 = EPISODES[S1]?.items[1] as EpisodeInfo;
    saveProgress(e2.id, SERIES, 1380, 2580);
    serve({ [SERIES]: SERIES_DETAIL });
    open(`/title/${SERIES}`);
    const link = await screen.findByRole('link', { name: 'تابع الحلقة 2 · الموسم 1' });
    expect(link.getAttribute('href')).toBe(`/watch/${e2.id}`);
    expect(link.textContent).toContain('من حيث توقفت، بعد 23 دقيقة');
  });

  it('an episode of another season than the one shown is found; without a kept place only its name is said', async () => {
    const e3 = EPISODES[S2]?.items[0] as EpisodeInfo;
    setLastEpisode(SERIES, e3.id);
    serve({ [SERIES]: SERIES_DETAIL });
    open(`/title/${SERIES}`);
    const link = await screen.findByRole('link', { name: 'تابع الحلقة 1-2 · الموسم 2' });
    expect(link.getAttribute('href')).toBe(`/watch/${e3.id}`);
    expect(link.textContent).not.toContain('من حيث توقفت');
  });

  it('an episode that is no longer in the series: no button, the page as usual', async () => {
    setLastEpisode(SERIES, 'd'.repeat(32));
    serve({ [SERIES]: SERIES_DETAIL });
    open(`/title/${SERIES}`);
    await screen.findByText('البداية');
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole('link', { name: /^تابع/ })).toBeNull();
  });

  it('a film has no such button', async () => {
    saveProgress(MOVIE, MOVIE, 1380, 6120);
    serve({ [MOVIE]: detail() });
    open(`/title/${MOVIE}`);
    await screen.findByRole('heading', { name: 'عائلة زيزي' });
    expect(screen.queryByRole('link', { name: /^تابع/ })).toBeNull();
  });
});

