// Decision ق-07 — "تصحيح المطابقة" (src/admin/titleMatch.ts; contract 6.6): the year folder a title
// lies in, the candidates in its order, and the correction itself through a stand-in Jellyfin:
// the identity is checked before it is applied, applied once, and the catalogue's quick sync
// brings the title.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { SYNC_POLL_MS, TitleMatcher, folderYears, toCandidates, type MatchResult } from '../../src/admin/titleMatch.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { JellyfinError } from '../../src/jellyfin/client.js';
import type { BaseItemDto, RemoteSearchResult } from '../../src/jellyfin/types.js';
import { AppError } from '../../src/lib/errors.js';

const NOW = Date.parse('2026-12-06T11:00:00Z');
const PW = 'a long password 2026';
const ID = (n: number) => n.toString(16).padStart(32, '0');
const SERIES = ID(0xa1);
const FILM = ID(0xa2);
const CLIP = ID(0xa3);
const TR = '\\\\192.168.50.233\\sa7-06\\قسم التركي المترجم';

// TMDB as the stand-in Jellyfin answers for it: series and films are numbered apart
const TV: Record<string, RemoteSearchResult & { original: string }> = {
  '111': { Name: 'أصحاب الأرض', ProductionYear: 2025, ImageUrl: 'https://image.tmdb.org/t/p/original/a.jpg', Overview: 'مسلسل عربي', original: 'أصحاب الأرض' },
  '222': { Name: 'تحت الأرض', PremiereDate: '2026-01-21T00:00:00.0000000Z', ImageUrl: 'https://image.tmdb.org/t/p/original/b.jpg', Overview: 'مسلسل تركي', original: 'Yeraltı' },
  '333': { Name: 'تحت الأرض', ProductionYear: 2012, ImageUrl: 'http://elsewhere.example/c.jpg', Overview: 'x'.repeat(900), original: 'Underground' },
};
const MOVIES: Record<string, RemoteSearchResult & { original: string }> = { '900': { Name: 'فيلم', ProductionYear: 2020, original: 'Film' } };

let db: Db;
let items: Map<string, BaseItemDto>;
let calls: string[];
let searchFails: Error | null;
let applyFails: Error | null;
/** Asked for one TMDB number, Jellyfin answers with other entries beside it. */
let byNumberAnswersMore: boolean;
/** Jellyfin answers 204 and keeps the old identity. */
let applyIsLost: boolean;
let catalogRuns: number;
/** What each sync was asked as. */
let catalogKinds: string[];
let catalogBusyFor: number;
/** The quick sync brings the title (false: it runs and brings nothing). */
let catalogBrings: boolean;
let clock: number;
let matcher: TitleMatcher;

const withId = (id: string, r: RemoteSearchResult): RemoteSearchResult => ({ ...r, ProviderIds: { Tmdb: id }, SearchProviderName: 'TheMovieDb' });
const jf = {
  hasAdminKey: true,
  async itemAsAdmin(id: string) {
    calls.push(`item ${id}`);
    const it = items.get(id);
    return it ? structuredClone(it) : null;
  },
  async remoteSearch(kind: 'Series' | 'Movie', itemId: string, q: { name?: string; year?: number; tmdbId?: string }) {
    calls.push(`search ${kind} ${itemId === SERIES ? 'series' : 'film'} ${JSON.stringify(q)}`);
    if (searchFails) throw searchFails;
    const pool = kind === 'Series' ? TV : MOVIES;
    if (q.tmdbId && byNumberAnswersMore) return Object.entries(pool).map(([id, r]) => withId(id, r));
    if (q.tmdbId) return pool[q.tmdbId] ? [withId(q.tmdbId, pool[q.tmdbId] as RemoteSearchResult)] : [];
    // TMDB's own order: the Arabic series first, as at the scan that matched it wrongly
    return Object.entries(pool).map(([id, r]) => withId(id, r));
  },
  async applyRemoteMatch(itemId: string, pick: { tmdbId: string; name?: string | null; year?: number | null }) {
    calls.push(`apply ${itemId === SERIES ? 'series' : 'film'} ${JSON.stringify(pick)}`);
    if (!applyIsLost) {
      const entry = (itemId === SERIES ? TV : MOVIES)[pick.tmdbId] as RemoteSearchResult & { original: string };
      const it = items.get(itemId) as BaseItemDto;
      Object.assign(it, { Name: entry.Name, OriginalTitle: entry.original, ProductionYear: entry.ProductionYear ?? 2026, ProviderIds: { Tmdb: pick.tmdbId }, ImageTags: { Primary: `poster-${pick.tmdbId}` } });
    }
    if (applyFails) throw applyFails;
  },
};
const catalog = {
  get running(): unknown {
    return catalogBusyFor-- > 0 ? { runId: 1 } : null;
  },
  start(kind: string, o: { source: string }) {
    catalogRuns += 1;
    catalogKinds.push(`${kind} by ${o.source}`);
    if (catalogBrings) {
      for (const [id, it] of items) db.prepare('UPDATE titles SET year = ?, poster_tag = ? WHERE jf_id = ?').run(it.ProductionYear ?? null, it.ImageTags?.Primary ?? null, id);
    }
    return { runId: catalogRuns, done: Promise.resolve() };
  },
};

beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db);
  db.prepare("INSERT INTO sync_runs (id, kind, source, started_at, status) VALUES (1, 'full', 'boot', 1, 'ok')").run();
  db.prepare("INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES (1, 'lib1', 'المسلسلات التركية المترجمة', 'series', 'active'), (2, 'lib2', 'الأفلام التركية', 'movies', 'active'), (3, 'lib3', 'تيك توك', 'clips', 'active')").run();
  const title = db.prepare("INSERT INTO titles (jf_id, section_id, kind, name, sort_name, year, poster_tag, added_at, search_text, seen_run) VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'x', 1)");
  // the series is named by its folder in the portal; its year and picture are those of the wrong match
  title.run(SERIES, 1, 'series', 'تحت الأرض', 'تحت الأرض', 2025, 'poster-111');
  title.run(FILM, 2, 'movie', 'فيلم', 'فيلم', 2020, 'poster-900');
  title.run(CLIP, 3, 'video', 'مقطع', 'مقطع', null, null);
  items = new Map<string, BaseItemDto>([
    [SERIES, { Id: SERIES, Type: 'Series', Name: 'أصحاب الأرض', OriginalTitle: 'أصحاب الأرض', ProductionYear: 2025, Path: `${TR}\\2026\\تحت الأرض`, ProviderIds: { Tmdb: '111', Imdb: 'tt1' }, ImageTags: { Primary: 'poster-111' } }],
    [FILM, { Id: FILM, Type: 'Movie', Name: 'فيلم', ProductionYear: 2020, Path: '\\\\192.168.50.233\\sa7-02\\الافلام\\الافلام التركية\\2020\\Film.Name_(2020).mkv', ProviderIds: { tmdb: '900' }, ImageTags: { Primary: 'poster-900' } }],
  ]);
  calls = [];
  searchFails = null;
  applyFails = null;
  applyIsLost = false;
  byNumberAnswersMore = false;
  catalogKinds = [];
  catalogRuns = 0;
  catalogBusyFor = 0;
  catalogBrings = true;
  clock = NOW;
  matcher = new TitleMatcher({
    db,
    jf,
    catalog,
    now: () => clock,
    sleep: async (ms) => {
      clock += ms;
    },
  });
});
afterEach(() => db.close());

const refusal = async (p: Promise<unknown>): Promise<{ code: string; message: string }> => {
  try {
    await p;
  } catch (e) {
    if (e instanceof AppError) return { code: e.code, message: e.publicMessage };
    throw e;
  }
  throw new Error('it was not refused');
};
const corrected = async (id: string, tmdbId: string): Promise<MatchResult> => {
  await matcher.apply(id, tmdbId, 'fares');
  await matcher.done;
  return (await matcher.info(id)).last as MatchResult;
};

describe('folderYears: the year folder a title lies in', () => {
  it('the nearest folder above the title that is named as a year, or as a few years; at most three up; never the title itself', () => {
    expect(folderYears(`${TR}\\2026\\تحت الأرض`)).toEqual({ from: 2026, to: 2026 });
    expect(folderYears('//nas/sa7-05/SA7/المسلسلات الاسيوية/2021-2022/مسلسل')).toEqual({ from: 2021, to: 2022 });
    expect(folderYears('//nas/s/2019_21/مسلسل')).toEqual({ from: 2019, to: 2021 });
    expect(folderYears('//nas/s/٢٠٢٤/مسلسل')).toEqual({ from: 2024, to: 2024 });
    // a film: its file, or its own folder, below the year
    expect(folderYears('//nas/s/افلام/2020/Film (2020)/film.mkv')).toEqual({ from: 2020, to: 2020 });
    expect(folderYears('//nas/s/افلام/2020/film.mkv')).toEqual({ from: 2020, to: 2020 });
    // a series named as a year is not its own year folder; a year four levels up is too far
    expect(folderYears('//nas/s/مسلسلات/2012')).toBeNull();
    expect(folderYears('//nas/2020/a/b/c/مسلسل')).toBeNull();
    expect(folderYears('//nas/s/مسلسلات/كوري/مسلسل')).toBeNull();
    expect(folderYears(null)).toBeNull();
    expect(folderYears('')).toBeNull();
  });
});

describe('toCandidates: the answers of the wanted year first', () => {
  const answers = Object.entries(TV).map(([id, r]) => withId(id, r));

  it('the year of the folder first, then a year beside it, then the rest, TMDB\'s order kept inside each; the current identity is marked', () => {
    const c = toCandidates(answers, { from: 2026, to: 2026 }, '111');
    expect(c.map((x) => [x.tmdbId, x.year, x.yearFit, x.current])).toEqual([
      ['222', 2026, 'same', false],
      ['111', 2025, 'near', true],
      ['333', 2012, 'other', false],
    ]);
    // a few years: every year of the folder is "same"
    expect(toCandidates(answers, { from: 2024, to: 2025 }, null).map((x) => [x.tmdbId, x.yearFit])).toEqual([['111', 'same'], ['222', 'near'], ['333', 'other']]);
  });

  it('"near" is one year before the folder\'s or one after, no more', () => {
    const of = (year: number) => toCandidates([withId('7', { Name: 'n', ProductionYear: year })], { from: 2025, to: 2026 }, null)[0]?.yearFit;
    expect([2023, 2024, 2025, 2026, 2027, 2028].map(of)).toEqual(['other', 'near', 'same', 'same', 'near', 'other']);
    expect(toCandidates([withId('7', { Name: 'n' })], { from: 2026, to: 2026 }, null)[0]?.yearFit, 'no year known').toBe('other');
  });

  it('with no year to compare, TMDB\'s order is kept and nothing is marked', () => {
    expect(toCandidates(answers, null, null).map((x) => [x.tmdbId, x.yearFit])).toEqual([['111', null], ['222', null], ['333', null]]);
  });

  it('a picture only from TMDB\'s own server over https; the text is cut; an answer with no TMDB number, or twice, is dropped; twenty at most', () => {
    const c = toCandidates([...answers, { Name: 'بلا رقم', ProviderIds: { Imdb: 'tt9' } }, withId('222', { Name: 'مكرر' }), withId('12x', { Name: 'رقم غريب' }), withId('444', { Name: '  ', Overview: '   ' })], null, null);
    expect(c.map((x) => x.tmdbId)).toEqual(['111', '222', '333', '444']);
    expect(c[0]?.imageUrl, 'the small size, not the full picture').toBe('https://image.tmdb.org/t/p/w185/a.jpg');
    expect(c[2]?.imageUrl).toBeNull();
    for (const odd of ['https://image.tmdb.org.evil.example/t/p/original/a.jpg', 'https://image.tmdb.org/t/p/original/a.jpg?x=<script>', 'https://image.tmdb.org/other/a.jpg', 'javascript:alert(1)']) {
      expect(toCandidates([withId('5', { Name: 'n', ImageUrl: odd })], null, null)[0]?.imageUrl, odd).toBeNull();
    }
    expect(c[2]?.overview).toHaveLength(400);
    expect(c[3]).toMatchObject({ name: '444', year: null, overview: null });
    const many = Array.from({ length: 30 }, (_, i) => withId(String(1000 + i), { Name: `n${i}` }));
    expect(toCandidates(many, null, null)).toHaveLength(20);
  });
});

describe('info and search', () => {
  it('info: what Jellyfin holds now, the folder it searched by, and the year folder', async () => {
    expect(await matcher.info(SERIES)).toEqual({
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
      path: `${TR}\\2026\\تحت الأرض`,
      folderYears: { from: 2026, to: 2026 },
      running: false,
      last: null,
    });
    // a film: its file's name without the ending and the year; the id is read whatever the case of its key
    expect(await matcher.info(FILM)).toMatchObject({ kind: 'movie', tmdbId: '900', folderName: 'Film Name', folderYears: { from: 2020, to: 2020 } });
  });

  it('a clip has no internet identity; a title that is not there is 404; one gone from Jellyfin says what to do', async () => {
    expect(await matcher.info(CLIP)).toMatchObject({ supported: false, reason: expect.stringContaining('لا يأخذ بياناته من الإنترنت'), tmdbId: null });
    expect(calls).toEqual([]);
    expect((await refusal(matcher.info(ID(0xff)))).code).toBe('NOT_FOUND');
    expect((await refusal(matcher.info('not an id'))).code).toBe('NOT_FOUND');
    items.delete(SERIES);
    expect((await refusal(matcher.info(SERIES))).message).toContain('لم يعد في Jellyfin');
    expect((await refusal(matcher.search(CLIP, {}))).code).toBe('CONFLICT');
  });

  it('search with nothing given: by the FOLDER\'s name (not the wrongly matched one) and the folder\'s year, the right series first', async () => {
    const r = await matcher.search(SERIES, {});
    expect(r.query).toEqual({ name: 'تحت الأرض', year: 2026, tmdbId: null });
    expect(calls.at(-1)).toBe('search Series series {"name":"تحت الأرض","year":2026}');
    expect(r.candidates.map((c) => [c.tmdbId, c.yearFit, c.current])).toEqual([['222', 'same', false], ['111', 'near', true], ['333', 'other', false]]);
  });

  it('a name and a year typed are used; year null asks with no year and compares with the folder\'s; a TMDB number asks for that entry alone', async () => {
    const typed = await matcher.search(SERIES, { name: '  Yeraltı ', year: 2012 });
    expect(typed.query).toEqual({ name: 'Yeraltı', year: 2012, tmdbId: null });
    expect(typed.candidates[0]).toMatchObject({ tmdbId: '333', yearFit: 'same' });
    const none = await matcher.search(SERIES, { year: null });
    expect(calls.at(-1)).toBe('search Series series {"name":"تحت الأرض"}');
    expect(none.candidates[0]).toMatchObject({ tmdbId: '222', yearFit: 'same' });
    const byId = await matcher.search(SERIES, { tmdbId: '333', name: 'ignored' });
    expect(calls.at(-1)).toBe('search Series series {"tmdbId":"333"}');
    expect(byId).toMatchObject({ query: { name: null, year: null, tmdbId: '333' }, candidates: [{ tmdbId: '333' }] });
    expect((await matcher.search(SERIES, { tmdbId: '900' })).candidates, 'a film\'s number is not a series').toEqual([]);
    expect((await matcher.search(FILM, { tmdbId: '900' })).candidates).toHaveLength(1);
    expect(calls.at(-1)).toContain('search Movie film');
  });

  it('asked for one number, only that number is a candidate, whatever else Jellyfin answers; and a number it does not answer is not applied', async () => {
    byNumberAnswersMore = true;
    expect((await matcher.search(SERIES, { tmdbId: '333' })).candidates.map((c) => c.tmdbId)).toEqual(['333']);
    expect((await matcher.search(SERIES, { tmdbId: '900' })).candidates).toEqual([]);
    expect((await refusal(matcher.apply(SERIES, '900', 'fares'))).message).toContain('لا مسلسل على TMDB بالرقم 900');
    expect(calls.filter((c) => c.startsWith('apply'))).toEqual([]);
  });

  it('Jellyfin down is 503; a search Jellyfin refuses is said', async () => {
    searchFails = new JellyfinError('unreachable', 'cannot reach Jellyfin');
    expect((await refusal(matcher.search(SERIES, {}))).code).toBe('JELLYFIN_DOWN');
    searchFails = new JellyfinError('http', 'Jellyfin answered HTTP 400 to POST /Items/RemoteSearch/Series', 400);
    expect(await refusal(matcher.search(SERIES, {}))).toEqual({ code: 'CONFLICT', message: 'Jellyfin لم يُجرِ البحث: Jellyfin answered HTTP 400 to POST /Items/RemoteSearch/Series' });
  });
});

describe('apply: the correction', () => {
  it('checks the number, gives Jellyfin the identity once, runs the quick sync, and says what changed', async () => {
    const r = await corrected(SERIES, '222');
    expect(calls.filter((c) => !c.startsWith('item'))).toEqual(['search Series series {"tmdbId":"222"}', 'apply series {"tmdbId":"222","name":"تحت الأرض","year":2026}']);
    expect(catalogKinds, 'the quick sync, never the whole catalogue').toEqual(['incremental by admin']);
    expect(r).toEqual({
      status: 'ok',
      message: 'صار العمل «تحت الأرض» (2026) على TMDB رقم 222، وأخذته البوابة.',
      tmdbId: '222',
      before: { tmdbId: '111', name: 'أصحاب الأرض', year: 2025 },
      after: { name: 'تحت الأرض', originalTitle: 'Yeraltı', year: 2026, pictureChanged: true },
      synced: true,
      at: new Date(NOW).toISOString(),
      by: 'fares',
    });
    expect(db.prepare('SELECT year, poster_tag FROM titles WHERE jf_id = ?').get(SERIES)).toEqual({ year: 2026, poster_tag: 'poster-222' });
    expect(await matcher.info(SERIES)).toMatchObject({ tmdbId: '222', running: false, last: { status: 'ok' } });
    // the other title has no result of its own
    expect((await matcher.info(FILM)).last).toBeNull();
  });

  it('a number that is no series on TMDB (a film\'s, or none) is refused before Jellyfin is given anything', async () => {
    expect(await refusal(matcher.apply(SERIES, '900', 'fares'))).toEqual({ code: 'CONFLICT', message: 'لا مسلسل على TMDB بالرقم 900. تأكد من الرقم، ومن أنه رقم مسلسل (tv) لا فيلم.' });
    expect((await refusal(matcher.apply(FILM, '222', 'fares'))).message).toBe('لا فيلم على TMDB بالرقم 222. تأكد من الرقم، ومن أنه رقم فيلم (movie) لا مسلسل.');
    expect((await refusal(matcher.apply(CLIP, '222', 'fares'))).code).toBe('CONFLICT');
    expect((await refusal(matcher.apply(ID(0xff), '222', 'fares'))).code).toBe('NOT_FOUND');
    expect(calls.filter((c) => c.startsWith('apply'))).toEqual([]);
    expect(catalogRuns).toBe(0);
    // and the matcher is free again
    expect((await corrected(SERIES, '222')).status).toBe('ok');
  });

  it('one correction at a time', async () => {
    let release: () => void = () => undefined;
    const real = jf.applyRemoteMatch;
    jf.applyRemoteMatch = async (...a: Parameters<typeof real>) => {
      await new Promise<void>((r) => (release = r));
      return real(...a);
    };
    try {
      await matcher.apply(SERIES, '222', 'fares');
      expect((await matcher.info(SERIES)).running).toBe(true);
      expect((await matcher.info(FILM)).running).toBe(false);
      expect((await refusal(matcher.apply(FILM, '900', 'fares'))).message).toBe('تصحيح مطابقة آخر جارٍ الآن، انتظر انتهاءه.');
      for (let i = 0; i < 20 && release.name === ''; i++) await new Promise((r) => setImmediate(r));
      release();
      await matcher.done;
      expect((await matcher.info(SERIES)).running).toBe(false);
    } finally {
      jf.applyRemoteMatch = real;
    }
  });

  it('Jellyfin refuses the identity: failed, the catalogue is not touched', async () => {
    applyIsLost = true;
    applyFails = new JellyfinError('http', 'Jellyfin answered HTTP 500 to POST /Items/RemoteSearch/Apply', 500);
    const r = await corrected(SERIES, '222');
    expect(r).toMatchObject({ status: 'failed', message: 'Jellyfin لم يقبل الهوية الجديدة: Jellyfin answered HTTP 500 to POST /Items/RemoteSearch/Apply', after: null, synced: false });
    expect(catalogRuns).toBe(0);
  });

  it('Jellyfin answers and the title does not carry the identity: failed, not guessed', async () => {
    applyIsLost = true;
    const r = await corrected(SERIES, '222');
    expect(r).toMatchObject({ status: 'failed', message: 'Jellyfin قبل الطلب لكن العمل لا يحمل الهوية الجديدة. لم يتغير شيء في البوابة.' });
    expect(catalogRuns).toBe(0);
  });

  it('no answer in time (a long series still being fetched): the identity is looked for; there, the sync goes on and the result is partial', async () => {
    applyFails = new JellyfinError('timeout', 'Jellyfin did not answer within 900000 ms');
    const r = await corrected(SERIES, '222');
    expect(r.status).toBe('partial');
    expect(r.message).toBe('صار العمل «تحت الأرض» (2026) على TMDB رقم 222. Jellyfin لم يُنهِ جلب البيانات في المهلة، وقد يكون ما زال يجلب. اضغط «مزامنة سريعة» بعد دقائق لتأخذ البوابة بقية الحلقات.');
    expect(r.synced).toBe(true);
    expect(calls.filter((c) => c.startsWith('apply')), 'never sent twice').toHaveLength(1);
    // not there after the timeout: failed, with the same words about the wait
    items.get(SERIES)!.ProviderIds = { Tmdb: '111' };
    applyIsLost = true;
    expect(await corrected(SERIES, '222')).toMatchObject({ status: 'failed', message: 'Jellyfin لم يُنهِ جلب البيانات في المهلة، وقد يكون ما زال يجلب.' });
  });

  it('a sync that already runs is waited for, not started over; one that brings nothing is tried once more, then said', async () => {
    catalogBusyFor = 3;
    const waited = await corrected(SERIES, '222');
    expect(waited.status).toBe('ok');
    expect(catalogRuns).toBe(1);
    expect(clock - NOW, 'three looks found it busy').toBe(3 * SYNC_POLL_MS);

    catalogBrings = false;
    catalogRuns = 0;
    const r = await corrected(SERIES, '333');
    expect(catalogRuns).toBe(2);
    expect(r).toMatchObject({ status: 'partial', synced: false, after: { year: 2012, pictureChanged: true } });
    expect(r.message).toBe('صار العمل «تحت الأرض» (2012) على TMDB رقم 333 في Jellyfin، والبوابة لم تأخذه بعد: تأخذه المزامنة السريعة التالية (كل 15 دقيقة)، أو اضغطها من «تحديث المكتبة».');
  });
});

describe('the routes', () => {
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  beforeEach(async () => {
    setPassword(db, 'fares', PW, NOW);
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => NOW }, titleMatch: matcher });
    const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
    cookie = String(r.headers['set-cookie']).split(';')[0] as string;
  });
  afterEach(async () => {
    await matcher.done;
    await app.close();
  });
  const call = (method: 'GET' | 'POST', url: string, payload?: unknown, from = '127.0.0.1') =>
    app.inject({ method, url, remoteAddress: from, headers: { cookie, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) }, ...(payload === undefined ? {} : { payload: payload as object }) });

  it('GET …/match, POST …/match/search, POST …/match -> 202, then the result in GET …/match', async () => {
    expect((await call('GET', `/api/admin/titles/${SERIES}/match`)).json()).toMatchObject({ supported: true, tmdbId: '111', folderName: 'تحت الأرض', folderYears: { from: 2026, to: 2026 } });
    const s = await call('POST', `/api/admin/titles/${SERIES}/match/search`, {});
    expect(s.statusCode).toBe(200);
    expect(s.json().candidates[0]).toMatchObject({ tmdbId: '222', name: 'تحت الأرض', year: 2026, yearFit: 'same', imageUrl: 'https://image.tmdb.org/t/p/w185/b.jpg' });
    const a = await call('POST', `/api/admin/titles/${SERIES}/match`, { tmdbId: '222' });
    expect(a.statusCode).toBe(202);
    expect(a.json()).toEqual({ started: true });
    await matcher.done;
    expect((await call('GET', `/api/admin/titles/${SERIES}/match`)).json()).toMatchObject({ tmdbId: '222', running: false, last: { status: 'ok', by: 'fares', synced: true } });
  });

  it('odd bodies are 422; a wrong number is 409 with its sentence; a title that is not there is 404', async () => {
    for (const body of [{ year: 1500 }, { year: '2026' }, { name: '' }, { tmdbId: '12a' }, { tmdbId: 222 }, { name: 'x', deep: true }]) {
      expect((await call('POST', `/api/admin/titles/${SERIES}/match/search`, body)).statusCode, JSON.stringify(body)).toBe(422);
    }
    for (const body of [{}, { tmdbId: '' }, { tmdbId: 'tt123' }, { tmdbId: '222', name: 'x' }]) {
      expect((await call('POST', `/api/admin/titles/${SERIES}/match`, body)).statusCode, JSON.stringify(body)).toBe(422);
    }
    const wrong = await call('POST', `/api/admin/titles/${SERIES}/match`, { tmdbId: '900' });
    expect(wrong.statusCode).toBe(409);
    expect(wrong.json().error.message).toContain('لا مسلسل على TMDB بالرقم 900');
    expect((await call('GET', `/api/admin/titles/${ID(0xff)}/match`)).statusCode).toBe(404);
    expect(calls.filter((c) => c.startsWith('apply'))).toEqual([]);
  });

  it('the admin\'s only: no session, another machine, or no admin header is refused and nothing is applied', async () => {
    const bare = await app.inject({ method: 'POST', url: `/api/admin/titles/${SERIES}/match`, remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { tmdbId: '222' } });
    expect(bare.statusCode).toBe(401);
    expect((await call('POST', `/api/admin/titles/${SERIES}/match`, { tmdbId: '222' }, '10.9.1.5')).statusCode).toBeGreaterThanOrEqual(400);
    expect((await call('POST', `/api/admin/titles/${SERIES}/match/search`, {}, '10.9.1.5')).statusCode).toBeGreaterThanOrEqual(400);
    expect((await call('GET', `/api/admin/titles/${SERIES}/match`, undefined, '10.9.1.5')).statusCode).toBeGreaterThanOrEqual(400);
    const noHeader = await app.inject({ method: 'POST', url: `/api/admin/titles/${SERIES}/match`, remoteAddress: '127.0.0.1', headers: { cookie }, payload: { tmdbId: '222' } });
    expect(noHeader.statusCode).toBeGreaterThanOrEqual(400);
    expect(calls).toEqual([]);
  });
});
