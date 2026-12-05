// Decision ق-04 — "سجل المشاهدة" (FR-507): the page /history, the ways to it, and what the player
// writes into the history of this phone. The store itself is tested in store.test.ts.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import {
  clearDevice,
  continueWatching,
  favorites,
  lastEpisode,
  noteExternal,
  noteWatched,
  progressOf,
  saveProgress,
  setEpisodeNumbers,
  setLastEpisode,
  toggleFavorite,
  watchedOf,
  watchHistory,
} from '../src/device/store';
import { clock, watchedWhen } from '../src/lib/format';
import { makeQueryClient } from '../src/lib/queryClient';
import type { Caps, EpisodeInfo, PlayRequest, PlayResponse, SeasonEpisodes, TitleCard, TitleDetail } from '../src/lib/types';
import { nav } from '../src/player/external';
import { episodeWhere, HISTORY_PAGE, resume, watchedText } from '../src/pages/History';
import { CONTINUE_SEASONS_MAX } from '../src/pages/Title';

// ---- What the browser can play: set per test ----
const DESKTOP: Caps = { containers: ['mp4'], video: ['h264'], audio: ['aac'], hls: 'mse', device: 'desktop' };
const ANDROID: Caps = { ...DESKTOP, device: 'android' };
let caps: Caps;
vi.mock('../src/player/capabilities', () => ({ browserCaps: () => caps }));

// ---- The catalogue behind the page ----
const hex = (n: number) => n.toString(16).padStart(32, '0');
const FILM1 = hex(1);
const FILM2 = hex(2);
const FILM3 = hex(3);
const SHOW = hex(10);
const S1 = hex(11);
const S2 = hex(12);
const EP = (n: number) => hex(100 + n);

const card = (id: string, name: string, more: Partial<TitleCard> = {}): TitleCard => ({
  id, kind: 'movie', name, year: 2020, rating: null, sectionId: 1, posterTag: null,
  badges: { quality: null, lang: null, isNew: false, needsVlc: false }, seasonCount: null, episodeCount: null, ...more,
});
const episode = (n: number, season: number, more: Partial<EpisodeInfo> = {}): EpisodeInfo => ({
  id: EP(n), titleId: SHOW, seasonId: season === 1 ? S1 : S2, seasonNumber: season, number: n, numberEnd: null, name: `الحلقة ${n}`, overview: null,
  runtimeS: 2400, imageTag: null, quality: null, compat: 'web', highBitrate: false, download: false, ...more,
});
const SEASONS: Record<string, SeasonEpisodes> = {
  [S1]: { season: { id: S1, name: 'الموسم 1', number: 1, episodeCount: 3, posterTag: null }, titleId: SHOW, items: [episode(1, 1), episode(2, 1), episode(3, 1)] },
  [S2]: { season: { id: S2, name: 'الموسم 2', number: 2, episodeCount: 3, posterTag: null }, titleId: SHOW, items: [episode(4, 2), episode(5, 2), episode(6, 2, { numberEnd: 7, name: 'الحلقتان 6 و7' })] },
};
const showDetail = (): TitleDetail => ({
  ...card(SHOW, 'مسلسل الحارة', { kind: 'series', seasonCount: 2, episodeCount: 6 }), originalTitle: null, overview: null, genres: [], runtimeS: null, officialRating: null,
  premiereDate: null, backdropTag: null, section: { id: 2, name: 'المسلسلات' }, files: [], seasons: [SEASONS[S1]!.season, SEASONS[S2]!.season], album: null, artist: null, download: false,
});

let catalogue: TitleCard[];
/** A film is its own work; an episode (EP(n): 101 to 199) leads to its series. */
const owner = (id: string): string => {
  const n = Number.parseInt(id, 16);
  return n > 100 && n < 200 ? SHOW : id;
};
/** GET /api/titles?ids=… as the page asked them. */
let asked: string[];
/** GET /api/titles/{id} and /api/seasons/{id}/episodes: the player learning an episode's numbers, or the series page. */
let lookups: string[];
/** POST /api/play/{id}: what the player asked. */
let plays: { id: string; body: PlayRequest }[];
/** What the play answer says besides the defaults, per test. */
let playMore: Partial<PlayResponse>;
let cardsFail: boolean;
let seriesGone: boolean;
/** true: the series has one season more than the series page looks through; "limit": exactly as many. */
let manySeasons: boolean | 'limit';
let opened: string[];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'X-Sa7-Build': 'dev' } });
const notFound = () => json({ error: { code: 'NOT_FOUND', message: 'غير موجود.', details: null } }, 404);

function playAnswer(id: string, body: PlayRequest): PlayResponse {
  const film = owner(id) === id;
  return {
    playId: `G-${id}`,
    route: 'a',
    reasons: ['direct'],
    item: { id, titleId: owner(id), name: film ? 'فيلم' : 'مسلسل الحارة - حلقة', durationS: film ? 7200 : 2400, startS: body.startS },
    stream: { type: 'file', url: `/s/G/${id}.mp4`, mime: 'video/mp4' },
    audio: [],
    subtitles: [],
    external: { url: 'http://192.168.76.66/s/F/x.mp4', android: 'intent://x#Intent;end', ios: 'vlc-x-callback://x', subtitle: null },
    next: null,
    warnings: [],
    expiresAt: '2026-12-06T00:00:00Z',
    ...playMore,
  };
}

// 2026-12-05 21:00 in Yemen
const NOW = Date.parse('2026-12-05T18:00:00Z');
const T = NOW / 1000;
const HOUR = 3600;
const DAY = 86_400;

beforeEach(() => {
  clearDevice();
  localStorage.clear();
  // only the clock is fixed; timers run, so waiting for the page works as usual
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  caps = DESKTOP;
  catalogue = [card(FILM1, 'فيلم أول'), card(FILM2, 'فيلم ثانٍ'), card(FILM3, 'فيلم ثالث'), card(SHOW, 'مسلسل الحارة', { kind: 'series', seasonCount: 2 })];
  asked = [];
  lookups = [];
  plays = [];
  playMore = {};
  cardsFail = false;
  seriesGone = false;
  manySeasons = false;
  opened = [];
  vi.spyOn(nav, 'go').mockImplementation((u: string) => void opened.push(u));
  HTMLMediaElement.prototype.play = vi.fn(() => Promise.resolve()) as unknown as HTMLMediaElement['play'];
  HTMLMediaElement.prototype.pause = vi.fn();
  HTMLMediaElement.prototype.load = vi.fn();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === 'HEAD') return new Response(null, { status: 206 });
      const play = /^\/api\/play\/([^/?]+)$/.exec(url)?.[1];
      if (play && init.method === 'POST') {
        const body = JSON.parse(String(init.body)) as PlayRequest;
        plays.push({ id: play, body });
        return json(playAnswer(play, body));
      }
      if (url.startsWith('/api/titles?')) {
        asked.push(url);
        if (cardsFail) return json({ error: { code: 'INTERNAL', message: 'تعذّر التحميل.', details: null } }, 500);
        const ids = (/[?&]ids=([^&]*)/.exec(url)?.[1] ?? '').split(',').filter(Boolean);
        const items: TitleCard[] = [];
        const missing: string[] = [];
        for (const id of ids) {
          const c = catalogue.find((x) => x.id === owner(id));
          if (!c) missing.push(id);
          else if (!items.includes(c)) items.push(c);
        }
        return json({ items, missing });
      }
      const title = /^\/api\/titles\/([0-9a-f]{32})$/.exec(url)?.[1];
      if (title) {
        lookups.push(url);
        if (title !== SHOW || seriesGone) return notFound();
        const detail = showDetail();
        // empty seasons before the real ones: the episode is in the last season looked at
        const extra = manySeasons === false ? 0 : CONTINUE_SEASONS_MAX - 2 + (manySeasons === true ? 1 : 0);
        const empty = Array.from({ length: extra }, (_, i) => ({ id: hex(500 + i), name: `موسم ${i}`, number: 100 + i, episodeCount: 0, posterTag: null }));
        return json({ ...detail, seasons: [...empty, ...detail.seasons] });
      }
      const season = /^\/api\/seasons\/([0-9a-f]{32})\/episodes$/.exec(url)?.[1];
      if (season) {
        lookups.push(url);
        if (Number.parseInt(season, 16) >= 500) return json({ season: { id: season, name: 'موسم', number: 100, episodeCount: 0, posterTag: null }, titleId: SHOW, items: [] });
        return SEASONS[season] ? json(SEASONS[season]) : notFound();
      }
      return json({ rows: [], groups: [], channels: [], items: [] });
    }),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function open(path: string) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const list = () => screen.getByRole('list', { name: 'سجل المشاهدة' });
const lines = () => within(list()).getAllByRole('link').map((a) => [a.getAttribute('href'), a.getAttribute('aria-label')]);
const line = (name: RegExp) => within(list()).getByRole('link', { name }).closest('li') as HTMLElement;
const video = () => document.querySelector('video') as HTMLVideoElement;
function media(event: string, at?: number) {
  const v = video();
  if (at !== undefined) Object.defineProperty(v, 'currentTime', { configurable: true, value: at, writable: true });
  fireEvent(v, new Event(event));
}

/** A film left at 24:15, a finished episode with one after it, a film opened in VLC, and a film that only started. */
function watchFour() {
  saveProgress(FILM1, FILM1, 1455, 2 * HOUR, T - 3 * DAY);
  saveProgress(EP(5), SHOW, 2390, 2400, T - DAY - 2 * HOUR);
  setEpisodeNumbers(SHOW, EP(5), { season: 2, episode: 5, episodeEnd: null });
  setLastEpisode(SHOW, EP(6));
  noteExternal(FILM2, FILM2, T - HOUR);
  noteWatched(FILM3, FILM3, T - 600);
}

describe('the words of a line', () => {
  it('a place as a player\'s clock shows it', () => {
    expect([clock(0), clock(59.9), clock(60), clock(1455), clock(3599), clock(3600), clock(3727), clock(36_000 + 61)]).toEqual(['0:00', '0:59', '1:00', '24:15', '59:59', '1:00:00', '1:02:07', '10:01:01']);
    expect(clock(-5)).toBe('0:00');
  });

  it('when: today and yesterday by Yemen\'s day, then the date, and the year alone once it is another year', () => {
    expect(watchedWhen(T - 15 * 60, T)).toBe('اليوم 8:45 م');
    expect(watchedWhen(T, T)).toBe('اليوم 9:00 م');
    // 00:30 in Yemen is today there, though still yesterday by the world's clock
    const afterMidnight = Date.parse('2026-12-04T21:30:00Z') / 1000;
    expect(watchedWhen(afterMidnight, T)).toBe('اليوم 12:30 ص');
    expect(watchedWhen(afterMidnight - HOUR, T)).toBe('أمس 11:30 م');
    expect(watchedWhen(T - DAY, T)).toBe('أمس 9:00 م');
    expect(watchedWhen(T - 2 * DAY, T)).toBe('3 ديسمبر، 9:00 م');
    expect(watchedWhen(Date.parse('2026-01-01T06:05:00Z') / 1000, T)).toBe('1 يناير، 9:05 ص');
    // 23:30 on the last night of 2025 in Yemen
    expect(watchedWhen(Date.parse('2025-12-31T20:30:00Z') / 1000, T)).toBe('31 ديسمبر 2025');
    // a phone whose clock was behind when it watched: never "tomorrow"
    expect(watchedWhen(T + DAY, T)).toBe('اليوم 9:00 م');
    // 00:30 on the first day of 2026 in Yemen, still 2025 by the world's clock: this year
    expect(watchedWhen(Date.parse('2025-12-31T21:30:00Z') / 1000, T)).toBe('1 يناير، 12:30 ص');
    expect(watchedWhen(Number.NaN, T)).toBe('');
  });

  it('the season and the episode, as the portal numbers them', () => {
    expect(episodeWhere({ season: 2, episode: 5 })).toBe('الموسم 2 · الحلقة 5');
    expect(episodeWhere({ season: 1, episode: 11, episodeEnd: 12 })).toBe('الموسم 1 · الحلقتان 11 و12');
    expect(episodeWhere({ season: 1, episode: 11, episodeEnd: 13 })).toBe('الموسم 1 · الحلقات 11 إلى 13');
    expect(episodeWhere({ season: 1, episode: 11, episodeEnd: 11 })).toBe('الموسم 1 · الحلقة 11');
    // specials (season 0) and a season without a number: the episode alone
    expect(episodeWhere({ season: 0, episode: 3 })).toBe('الحلقة 3');
    expect(episodeWhere({ episode: 1244 })).toBe('الحلقة 1244');
    expect(episodeWhere({ season: 3 })).toBe('الموسم 3');
    expect(episodeWhere({})).toBe('');
  });

  it('how far, and where a tap leads', () => {
    const w = (more: object) => ({ t: FILM1, id: FILM1, at: 1, state: 'watching' as const, pos: 1455, dur: 7200, ...more });
    expect([watchedText(w({})), watchedText(w({ state: 'done' })), watchedText(w({ state: 'external' })), watchedText(w({ state: 'started' }))]).toEqual(['متوقف عند 24:15', 'مكتمل', 'فُتح في VLC', 'بدأت مشاهدته']);
    // the player keeps the place: the plain address; it does not any more: the place goes in the address
    expect(resume(w({}), null, true)).toEqual({ to: `/watch/${FILM1}`, verb: 'أكمل', follows: false });
    expect(resume(w({ pos: 1455.9 }), null, false)).toEqual({ to: `/watch/${FILM1}?t=1455`, verb: 'أكمل', follows: false });
    expect(resume(w({ state: 'done' }), null, false)).toEqual({ to: `/watch/${FILM1}`, verb: 'أعد مشاهدة', follows: false });
    expect(resume(w({ state: 'started' }), null, false).verb).toBe('شغّل');
    expect(resume(w({ state: 'external' }), null, true)).toEqual({ to: `/watch/${FILM1}`, verb: 'شغّل', follows: false });
    // a finished episode: the one after it, when there is one
    const ep = w({ t: SHOW, id: EP(5), state: 'done' });
    expect(resume(ep, EP(6), false)).toEqual({ to: `/watch/${EP(6)}`, verb: 'تابع', follows: true });
    expect(resume(ep, EP(5), false)).toEqual({ to: `/watch/${EP(5)}`, verb: 'أعد مشاهدة', follows: false });
    expect(resume(ep, null, false).to).toBe(`/watch/${EP(5)}`);
    // an episode still being watched goes on itself, whatever the episode to go on with says
    expect(resume(w({ t: SHOW, id: EP(5) }), EP(6), true).to).toBe(`/watch/${EP(5)}`);
    // a film has no episode after it
    expect(resume(w({ state: 'done' }), EP(6), false).to).toBe(`/watch/${FILM1}`);
  });
});

describe('the page "سجل المشاهدة"', () => {
  it('nothing watched yet: says so, and asks the portal for nothing', async () => {
    open('/history');
    expect(await screen.findByText('لا شيء في سجل المشاهدة بعد')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: 'سجل المشاهدة' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'مسح السجل' })).toBeNull();
    expect(asked).toEqual([]);
  });

  it('everything watched, the newest first, in one request; a line says the work, the episode, how far and when, and plays at a tap', async () => {
    watchFour();
    open('/history');
    await screen.findByRole('list', { name: 'سجل المشاهدة' });
    // by the film or the episode itself: an episode that is gone is known as gone
    expect(asked).toEqual([`/api/titles?ids=${FILM3},${FILM2},${EP(5)},${FILM1}`]);
    expect(lines()).toEqual([
      [`/watch/${FILM3}`, 'شغّل فيلم ثالث، بدأت مشاهدته، آخر مشاهدة اليوم 8:50 م'],
      [`/watch/${FILM2}`, 'شغّل فيلم ثانٍ، فُتح في VLC، آخر مشاهدة اليوم 8:00 م'],
      // a finished episode: the tap goes on to the one after it
      [`/watch/${EP(6)}`, 'تابع مسلسل الحارة، الموسم 2 · الحلقة 5، مكتمل، ثم الحلقة التالية، آخر مشاهدة أمس 7:00 م'],
      [`/watch/${FILM1}`, 'أكمل فيلم أول، متوقف عند 24:15، آخر مشاهدة 2 ديسمبر، 9:00 م'],
    ]);
    expect(screen.getByText('4 أعمال')).toBeTruthy();

    const film = line(/فيلم أول/);
    expect(within(film).getByText('فيلم أول', { selector: 'p' })).toBeTruthy();
    const bar = within(film).getByRole('progressbar', { name: 'ما شوهد' });
    expect(bar.getAttribute('aria-valuenow')).toBe('20'); // 1455 of 7200 seconds
    expect((bar.firstElementChild as HTMLElement).style.width).toBe('20%');
    expect(within(film).getByText(/^متوقف عند/).textContent).toBe('متوقف عند 24:15');
    expect(within(film).getByText('24:15').getAttribute('dir')).toBe('ltr');
    const when = film.querySelector('time') as HTMLElement;
    expect([when.textContent, when.getAttribute('datetime')]).toEqual(['2 ديسمبر، 9:00 م', '2026-12-02T18:00:00.000Z']);
    expect(within(film).queryByText('مكتمل')).toBeNull();

    const show = line(/مسلسل الحارة/);
    expect(within(show).getByText('الموسم 2 · الحلقة 5')).toBeTruthy();
    expect(within(show).getByText('مكتمل')).toBeTruthy();
    expect(within(show).getByText('اضغط للحلقة التالية')).toBeTruthy();
    expect(within(show).queryByRole('progressbar')).toBeNull();

    expect(within(line(/فيلم ثانٍ/)).getByText('فُتح في VLC')).toBeTruthy();
    expect(within(line(/فيلم ثالث/)).getByText('بدأت مشاهدته')).toBeTruthy();
    expect(within(line(/فيلم ثالث/)).queryByRole('progressbar')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a finished film is watched again from its start; a finished episode with none after it too, and says nothing of a next one', async () => {
    saveProgress(FILM1, FILM1, 7190, 7200, T - 60);
    saveProgress(EP(6), SHOW, 2399, 2400, T - 120); // the player named no episode after it: lastEpisode is itself
    open('/history');
    await screen.findByRole('list', { name: 'سجل المشاهدة' });
    expect(lines()).toEqual([
      [`/watch/${FILM1}`, 'أعد مشاهدة فيلم أول، مكتمل، آخر مشاهدة اليوم 8:59 م'],
      [`/watch/${EP(6)}`, 'أعد مشاهدة مسلسل الحارة، مكتمل، آخر مشاهدة اليوم 8:58 م'],
    ]);
    expect(screen.queryByText('اضغط للحلقة التالية')).toBeNull();
    expect(screen.getByText('عملان')).toBeTruthy();
  });

  it('one tap goes on from where it stopped: the player asks from that second and says so', async () => {
    watchFour();
    const router = open('/history');
    fireEvent.click(within(await screen.findByRole('list', { name: 'سجل المشاهدة' })).getByRole('link', { name: /^أكمل فيلم أول/ }));
    expect(router.state.location.pathname + router.state.location.search).toBe(`/watch/${FILM1}`);
    await waitFor(() => expect(video()).toBeTruthy());
    expect(plays).toEqual([{ id: FILM1, body: expect.objectContaining({ startS: 1455 }) as PlayRequest }]);
    expect(screen.getByText(/^تُكمل من حيث توقفت/)).toBeTruthy();
  });

  it('a place the player no longer keeps goes in the address, and the player starts from it all the same', async () => {
    watchFour();
    // the place itself went (more than 200 newer ones); the history still has it
    const d = JSON.parse(localStorage.getItem('sa7.device') as string) as { progress: Record<string, unknown> };
    delete d.progress[FILM1];
    localStorage.setItem('sa7.device', JSON.stringify(d));
    expect(progressOf(FILM1)).toBeNull();
    const router = open('/history');
    fireEvent.click(within(await screen.findByRole('list', { name: 'سجل المشاهدة' })).getByRole('link', { name: /^أكمل فيلم أول/ }));
    expect(router.state.location.pathname + router.state.location.search).toBe(`/watch/${FILM1}?t=1455`);
    await waitFor(() => expect(plays).toHaveLength(1));
    expect(plays[0]?.body.startS).toBe(1455);
  });

  it('"x" takes one work out at once, with its place and its episode to go on with; nothing is asked again, the others stay', async () => {
    watchFour();
    saveProgress(EP(1), SHOW, 600, 2400, T - 5 * DAY); // an older episode of the same series has a place too
    toggleFavorite(SHOW);
    open('/history');
    await screen.findByRole('list', { name: 'سجل المشاهدة' });
    fireEvent.click(screen.getByRole('button', { name: 'احذف مسلسل الحارة من السجل' }));
    expect(lines().map((l) => l[0])).toEqual([`/watch/${FILM3}`, `/watch/${FILM2}`, `/watch/${FILM1}`]);
    expect(watchHistory().map((w) => w.t)).toEqual([FILM3, FILM2, FILM1]);
    expect([progressOf(EP(1)), lastEpisode(SHOW)]).toEqual([null, null]);
    expect(favorites()).toEqual([SHOW]);
    expect(screen.getByText('3 أعمال')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'احذف فيلم أول من السجل' }));
    expect(lines().map((l) => l[0])).toEqual([`/watch/${FILM3}`, `/watch/${FILM2}`]);
    expect(continueWatching()).toEqual([]);
    expect(asked).toHaveLength(1);
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('"مسح السجل" asks first on the page; "إلغاء" keeps everything', async () => {
    watchFour();
    open('/history');
    await screen.findByRole('list', { name: 'سجل المشاهدة' });
    fireEvent.click(screen.getByRole('button', { name: 'مسح السجل' }));
    const ask = screen.getByRole('alertdialog', { name: 'تأكيد مسح السجل' });
    expect(ask.textContent).toContain('يُمسح سجل مشاهدتك كله من هذا الجهاز (4 أعمال)، ومعه مواضع التوقف في «أكمل المشاهدة». مفضلتك تبقى. لا يمكن التراجع.');
    expect(screen.queryByRole('button', { name: 'مسح السجل' })).toBeNull(); // the question is open: not twice
    expect(watchHistory()).toHaveLength(4);
    fireEvent.click(within(ask).getByRole('button', { name: 'إلغاء' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(watchHistory()).toHaveLength(4);
    expect(lines()).toHaveLength(4);
    expect(screen.getByRole('button', { name: 'مسح السجل' })).toBeTruthy();
  });

  it('"نعم، امسح السجل": the history and the places are gone, the favourites stay, and the server is asked nothing', async () => {
    watchFour();
    toggleFavorite(FILM1);
    open('/history');
    await screen.findByRole('list', { name: 'سجل المشاهدة' });
    const calls = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'مسح السجل' }));
    fireEvent.click(screen.getByRole('button', { name: 'نعم، امسح السجل' }));
    expect(screen.getByText('لا شيء في سجل المشاهدة بعد')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'سجل المشاهدة' })).toBeNull();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect([watchHistory(), continueWatching(), progressOf(FILM1), lastEpisode(SHOW)]).toEqual([[], [], null, null]);
    expect(favorites()).toEqual([FILM1]);
    expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(calls);
    // watching again starts a new history, with a clean question
    act(() => noteWatched(FILM2, FILM2, T));
    expect(await screen.findByRole('list', { name: 'سجل المشاهدة' })).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });

  it('a work that is no longer in the catalogue is not shown and breaks nothing; it is kept until the subscriber takes it out', async () => {
    watchFour();
    catalogue = catalogue.filter((c) => c.id !== FILM2 && c.id !== SHOW);
    open('/history');
    await screen.findByRole('list', { name: 'سجل المشاهدة' });
    expect(lines().map((l) => l[0])).toEqual([`/watch/${FILM3}`, `/watch/${FILM1}`]);
    const note = screen.getByRole('status');
    expect(note.textContent).toBe('غير متوفر في المكتبة الآن: عملان من سجلّك.احذفها من السجل');
    expect(screen.queryByRole('alert')).toBeNull();
    // still on the phone: a section hidden for a day comes back with its history
    expect(watchHistory().map((w) => w.t)).toEqual([FILM3, FILM2, SHOW, FILM1]);
    expect(lastEpisode(SHOW)).toBe(EP(6));
    fireEvent.click(within(note).getByRole('button', { name: 'احذفها من السجل' }));
    expect(watchHistory().map((w) => w.t)).toEqual([FILM3, FILM1]);
    expect(lastEpisode(SHOW)).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(lines()).toHaveLength(2);
    expect(screen.getByText('عملان')).toBeTruthy();
  });

  it('nothing of the history is in the catalogue any more: no list, only the line that says so', async () => {
    noteWatched(FILM1, FILM1, T - 60);
    catalogue = [];
    open('/history');
    expect((await screen.findByRole('status')).textContent).toContain('غير متوفر في المكتبة الآن: عمل واحد من سجلّك.');
    expect(screen.queryByRole('list', { name: 'سجل المشاهدة' })).toBeNull();
    expect(screen.getByRole('button', { name: 'مسح السجل' })).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('while the portal has not answered yet: grey lines in place of the list, and nothing called gone', async () => {
    watchFour();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const real = fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.startsWith('/api/titles?')) await gate;
      return real(url, init);
    }));
    open('/history');
    await screen.findByRole('heading', { level: 1, name: 'سجل المشاهدة' });
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')?.children).toHaveLength(3));
    expect(screen.queryByRole('list', { name: 'سجل المشاهدة' })).toBeNull();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText('4 أعمال')).toBeTruthy();
    release();
    await screen.findByRole('list', { name: 'سجل المشاهدة' });
    expect(document.querySelector('[aria-busy="true"]')).toBeNull();
    expect(lines()).toHaveLength(4);
  });

  it('the portal does not answer: says so and tries again; the history itself is untouched', async () => {
    watchFour();
    cardsFail = true;
    open('/history');
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'سجل المشاهدة' })).toBeNull();
    expect(watchHistory()).toHaveLength(4);
    cardsFail = false;
    fireEvent.click(screen.getByRole('button', { name: /حاول مرة أخرى/ }));
    await screen.findByRole('list', { name: 'سجل المشاهدة' });
    expect(lines()).toHaveLength(4);
  });

  it(`${HISTORY_PAGE} lines at a time, and "عرض المزيد" for the older ones`, async () => {
    expect(HISTORY_PAGE).toBe(60); // more ids than that in one request is a 400 (contract 3.6)
    const n = HISTORY_PAGE + 2;
    for (let i = 1; i <= n; i++) {
      catalogue.push(card(hex(1000 + i), `عمل ${i}`));
      noteWatched(hex(1000 + i), hex(1000 + i), T - 1000 + i);
    }
    open('/history');
    await screen.findByRole('list', { name: 'سجل المشاهدة' });
    expect(asked).toHaveLength(1);
    expect(asked[0]?.split(',')).toHaveLength(HISTORY_PAGE);
    expect(asked[0]).toContain(`ids=${hex(1000 + n)},`); // the newest first
    expect(lines()).toHaveLength(HISTORY_PAGE);
    // the two not asked for yet are not "gone from the catalogue"
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByText(`${n} عملاً`)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'عرض المزيد' }));
    await waitFor(() => expect(lines()).toHaveLength(n));
    expect(asked[1]).toBe(`/api/titles?ids=${hex(1002)},${hex(1001)}`);
    expect(screen.queryByRole('button', { name: 'عرض المزيد' })).toBeNull();
    expect(lines().at(-1)?.[0]).toBe(`/watch/${hex(1001)}`);
  });

  it('exactly one page: no "عرض المزيد"', async () => {
    for (let i = 1; i <= HISTORY_PAGE; i++) {
      catalogue.push(card(hex(1000 + i), `عمل ${i}`));
      noteWatched(hex(1000 + i), hex(1000 + i), T - 1000 + i);
    }
    open('/history');
    await waitFor(() => expect(lines()).toHaveLength(HISTORY_PAGE));
    expect(screen.queryByRole('button', { name: 'عرض المزيد' })).toBeNull();
  });

  it('something watched meanwhile (another tab) comes to the top; a line that only changed asks nothing again', async () => {
    watchFour();
    open('/history');
    await screen.findByRole('list', { name: 'سجل المشاهدة' });
    // the film in VLC plays in the browser now: the same line, new words, no request
    act(() => void saveProgress(FILM2, FILM2, 1260, 7200, T));
    expect(lines()[0]).toEqual([`/watch/${FILM2}`, 'أكمل فيلم ثانٍ، متوقف عند 21:00، آخر مشاهدة اليوم 9:00 م']);
    // 17.5% of the film: the bar says the nearest whole percent
    expect(within(line(/فيلم ثانٍ/)).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('18');
    expect(asked).toHaveLength(1);
    // another episode of the series: the list is taken afresh
    act(() => void saveProgress(EP(2), SHOW, 600, 2400, T + 1));
    await waitFor(() => expect(asked).toHaveLength(2));
    expect(asked[1]).toBe(`/api/titles?ids=${EP(2)},${FILM2},${FILM3},${FILM1}`);
    await waitFor(() => expect(lines()[0]?.[0]).toBe(`/watch/${EP(2)}`));
    expect(lines()).toHaveLength(4);
  });
});

describe('the ways to the history', () => {
  it('the top bar of every page: a button on phones and tablets, and a link after "مفضلتي" on wider screens', async () => {
    const router = open('/more');
    await screen.findByRole('heading', { level: 1, name: 'المزيد' });
    const top = screen.getByRole('banner');
    const wide = within(top).getByRole('navigation', { name: 'التنقل الرئيسي' });
    expect(within(wide).getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['الرئيسية', '/'],
      ['البث المباشر', '/live'],
      ['مفضلتي', '/favorites'],
      ['سجل المشاهدة', '/history'],
      ['المزيد', '/more'],
    ]);
    const both = within(top).getAllByRole('link', { name: 'سجل المشاهدة' });
    expect(both).toHaveLength(2);
    const button = both.find((a) => !wide.contains(a)) as HTMLElement;
    // one of the two at any width: the button below 1024 px, the link from there up
    expect(button.className.split(' ')).toContain('lg:hidden');
    expect((both.find((a) => wide.contains(a)) as HTMLElement).closest('li')?.className).toBe('hidden lg:block');
    expect(within(wide).getAllByRole('listitem').filter((li) => li.className !== '').length).toBe(1);
    expect(button.getAttribute('aria-current')).toBeNull();
    fireEvent.click(button);
    expect(router.state.location.pathname).toBe('/history');
    expect(await screen.findByRole('heading', { level: 1, name: 'سجل المشاهدة' })).toBeTruthy();
    // both mark the page that is open
    expect(within(screen.getByRole('banner')).getAllByRole('link', { name: 'سجل المشاهدة' }).map((a) => a.getAttribute('aria-current'))).toEqual(['page', 'page']);
  });

  it('the bottom bar keeps its five places', async () => {
    open('/history');
    await screen.findByRole('heading', { level: 1, name: 'سجل المشاهدة' });
    const bottom = screen.getAllByRole('navigation', { name: 'التنقل الرئيسي' }).at(-1) as HTMLElement;
    expect([...bottom.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['الرئيسية', 'البث', 'البحث', 'مفضلتي', 'المزيد']);
  });

  it('"مفضلتي" and the history lead to each other, and the one open is marked', async () => {
    toggleFavorite(FILM1);
    const router = open('/favorites');
    const tabs = await screen.findByRole('navigation', { name: 'مكتبتي' });
    expect(within(tabs).getAllByRole('link').map((a) => [a.textContent, a.getAttribute('href'), a.getAttribute('aria-current')])).toEqual([
      ['المفضلة', '/favorites', 'page'],
      ['سجل المشاهدة', '/history', null],
    ]);
    fireEvent.click(within(tabs).getByRole('link', { name: 'سجل المشاهدة' }));
    expect(router.state.location.pathname).toBe('/history');
    const there = await screen.findByRole('navigation', { name: 'مكتبتي' });
    expect(within(there).getAllByRole('link').map((a) => a.getAttribute('aria-current'))).toEqual([null, 'page']);
    fireEvent.click(within(there).getByRole('link', { name: 'المفضلة' }));
    expect(router.state.location.pathname).toBe('/favorites');
  });

  it('the tabs are there with nothing kept too: an empty "مفضلتي" still leads to the history, and back', async () => {
    open('/favorites');
    await screen.findByText('لا شيء في مفضلتك بعد');
    expect(within(screen.getByRole('navigation', { name: 'مكتبتي' })).getByRole('link', { name: 'سجل المشاهدة' }).getAttribute('href')).toBe('/history');
  });

  it('"المزيد" has its line, and the help page says where it is', async () => {
    const router = open('/more');
    const list = (await screen.findByRole('heading', { level: 1, name: 'المزيد' })).nextElementSibling as HTMLElement;
    fireEvent.click(within(list).getByRole('link', { name: /سجل المشاهدة/ }));
    expect(router.state.location.pathname).toBe('/history');
    await act(() => router.navigate('/help'));
    const help = await screen.findByRole('heading', { level: 2, name: 'أكمل المشاهدة والمفضلة' });
    expect(within(help.parentElement as HTMLElement).getByRole('link', { name: 'سجل المشاهدة' }).getAttribute('href')).toBe('/history');
  });
});

describe('what the player writes into the history', () => {
  it('a film: nothing until its picture moves; then it has started, then its place, then done; its numbers are never asked', async () => {
    open(`/watch/${FILM1}`);
    await waitFor(() => expect(video()).toBeTruthy());
    expect(watchHistory()).toEqual([]);
    media('playing', 0);
    expect(watchHistory()).toEqual([{ t: FILM1, id: FILM1, at: T, state: 'started', pos: 0, dur: 0 }]);
    media('timeupdate', 1455);
    expect(watchedOf(FILM1)).toEqual({ t: FILM1, id: FILM1, at: T, state: 'watching', pos: 1455, dur: 7200 });
    // playing again after a pause or a seek: the same entry, not written again
    vi.setSystemTime(NOW + 60_000);
    media('playing', 1460);
    expect(watchedOf(FILM1)?.at).toBe(T);
    media('pause', 7199);
    expect(watchedOf(FILM1)).toEqual({ t: FILM1, id: FILM1, at: T + 60, state: 'done', pos: 7200, dur: 7200 });
    expect(continueWatching()).toEqual([]);
    expect(lookups).toEqual([]);
  });

  it('an episode reached by a link: its series is asked for its season and number, season after season until it is found', async () => {
    open(`/watch/${EP(5)}`);
    await waitFor(() => expect(video()).toBeTruthy());
    expect(lookups).toEqual([]);
    media('playing', 0);
    await waitFor(() => expect(watchedOf(SHOW)).toEqual({ t: SHOW, id: EP(5), at: T, state: 'started', pos: 0, dur: 0, season: 2, episode: 5 }));
    expect(lookups).toEqual([`/api/titles/${SHOW}`, `/api/seasons/${S1}/episodes`, `/api/seasons/${S2}/episodes`]);
    // the numbers stay as the episode goes on, and are not asked again
    media('timeupdate', 600);
    media('playing', 600);
    expect(watchedOf(SHOW)).toEqual({ t: SHOW, id: EP(5), at: T, state: 'watching', pos: 600, dur: 2400, season: 2, episode: 5 });
    expect(lookups).toHaveLength(3);
  });

  it('an episode opened from its series page: the list the page showed has its numbers, and nothing more is asked', async () => {
    const router = open(`/title/${SHOW}`);
    fireEvent.click(await screen.findByRole('link', { name: /^تشغيل الحلقة 2،/ }));
    expect(router.state.location.pathname).toBe(`/watch/${EP(2)}`);
    await waitFor(() => expect(video()).toBeTruthy());
    const before = [...lookups];
    expect(before).toEqual([`/api/titles/${SHOW}`, `/api/seasons/${S1}/episodes`]);
    // the picture moves two minutes later (a slow start): the list is no longer fresh, and still serves
    vi.setSystemTime(NOW + 120_000);
    media('playing', 0);
    await waitFor(() => expect(watchedOf(SHOW)).toMatchObject({ id: EP(2), season: 1, episode: 2 }));
    expect(lookups).toEqual(before);
  });

  it('an episode whose numbers the phone already has: nothing is asked when it plays again', async () => {
    saveProgress(EP(5), SHOW, 600, 2400, T - DAY);
    setEpisodeNumbers(SHOW, EP(5), { season: 2, episode: 5, episodeEnd: null });
    open(`/watch/${EP(5)}`);
    await waitFor(() => expect(video()).toBeTruthy());
    media('playing', 600);
    expect(watchedOf(SHOW)).toEqual({ t: SHOW, id: EP(5), at: T, state: 'watching', pos: 600, dur: 2400, season: 2, episode: 5 });
    await new Promise((r) => setTimeout(r, 20));
    expect(lookups).toEqual([]);
  });

  it('a series of more seasons than the series page itself looks through: only the series is asked, and the history goes without numbers', async () => {
    manySeasons = true;
    open(`/watch/${EP(5)}`);
    await waitFor(() => expect(video()).toBeTruthy());
    media('playing', 0);
    await waitFor(() => expect(lookups).toEqual([`/api/titles/${SHOW}`]));
    await new Promise((r) => setTimeout(r, 20));
    expect(lookups).toHaveLength(1);
    expect(watchedOf(SHOW)).toEqual({ t: SHOW, id: EP(5), at: T, state: 'started', pos: 0, dur: 0 });
  });

  it('as many seasons as the series page looks through are looked through', async () => {
    manySeasons = 'limit';
    open(`/watch/${EP(5)}`);
    await waitFor(() => expect(video()).toBeTruthy());
    media('playing', 0);
    await waitFor(() => expect(watchedOf(SHOW)).toMatchObject({ season: 2, episode: 5 }));
    expect(lookups).toHaveLength(1 + CONTINUE_SEASONS_MAX);
  });

  it('a double episode keeps both its numbers, and the page says them', async () => {
    open(`/watch/${EP(6)}`);
    await waitFor(() => expect(video()).toBeTruthy());
    media('playing', 0);
    await waitFor(() => expect(watchedOf(SHOW)).toMatchObject({ season: 2, episode: 6, episodeEnd: 7 }));
    expect(episodeWhere(watchedOf(SHOW)!)).toBe('الموسم 2 · الحلقتان 6 و7');
  });

  it('numbers that cannot be had (the series does not answer, or does not list the episode): the episode is in the history without them, and nothing shows on the page', async () => {
    seriesGone = true;
    open(`/watch/${EP(5)}`);
    await waitFor(() => expect(video()).toBeTruthy());
    media('playing', 0);
    await waitFor(() => expect(lookups).toEqual([`/api/titles/${SHOW}`]));
    expect(watchedOf(SHOW)).toEqual({ t: SHOW, id: EP(5), at: T, state: 'started', pos: 0, dur: 0 });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('an episode no season lists: every season is looked at once, and the history goes without numbers', async () => {
    open(`/watch/${EP(9)}`);
    await waitFor(() => expect(video()).toBeTruthy());
    media('playing', 0);
    await waitFor(() => expect(lookups).toHaveLength(3));
    await new Promise((r) => setTimeout(r, 20));
    expect(watchedOf(SHOW)).toEqual({ t: SHOW, id: EP(9), at: T, state: 'started', pos: 0, dur: 0 });
  });

  it('sent to VLC on a phone: in the history as opened in VLC, an episode with its numbers', async () => {
    caps = ANDROID;
    playMore = { route: 'c', reasons: ['video_codec'] };
    open(`/watch/${EP(4)}`);
    await waitFor(() => expect(opened).toEqual(['intent://x#Intent;end']));
    await waitFor(() => expect(watchedOf(SHOW)).toEqual({ t: SHOW, id: EP(4), at: T, state: 'external', pos: 0, dur: 0, season: 2, episode: 4 }));
    expect(continueWatching()).toEqual([]);
  });

  it('a computer shown the VLC link: in the history too, as the episode to go on with is', async () => {
    playMore = { route: 'c', reasons: ['video_codec'] };
    open(`/watch/${FILM1}`);
    expect(await screen.findByRole('button', { name: 'انسخ الرابط' })).toBeTruthy();
    expect(watchHistory()).toEqual([{ t: FILM1, id: FILM1, at: T, state: 'external', pos: 0, dur: 0 }]);
    expect(lookups).toEqual([]);
  });

  it('a song sent to VLC is not something watched', async () => {
    playMore = { route: 'c', reasons: ['audio_codec'], stream: { type: 'file', url: '/s/G/x.wma', mime: 'audio/x-ms-wma' } };
    open(`/watch/${FILM1}`);
    expect(await screen.findByRole('button', { name: 'انسخ الرابط' })).toBeTruthy();
    expect(watchHistory()).toEqual([]);
  });

  it('from the player to the page: what was just watched is the first line, with its place', async () => {
    noteWatched(FILM2, FILM2, T - HOUR);
    const router = open(`/watch/${FILM1}`);
    await waitFor(() => expect(video()).toBeTruthy());
    media('playing', 0);
    media('timeupdate', 754);
    await act(() => router.navigate('/history'));
    await screen.findByRole('list', { name: 'سجل المشاهدة' });
    expect(lines()).toEqual([
      [`/watch/${FILM1}`, 'أكمل فيلم أول، متوقف عند 12:34، آخر مشاهدة اليوم 9:00 م'],
      [`/watch/${FILM2}`, 'شغّل فيلم ثانٍ، بدأت مشاهدته، آخر مشاهدة اليوم 8:00 م'],
    ]);
  });
});
