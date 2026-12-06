// T045 — Browsing (contract 3.2 to 3.7, 1.4 ETag, 1.6 limits, 1.7 maintenance).

import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';
import { DEFAULT_BLOCKED_AGENTS, type StreamPolicy } from '../../src/stream/authorize.js';

const NOW = 1_796_083_200; // 2026-12-01T00:00:00Z
const DAY = 86_400;
const hex = (n: number, p = 'a') => `${p}${n.toString(16).padStart(31, '0')}`;

/**
 * Sections: 1 "الأفلام العربية" (movies, active, tab أفلام, second on the home page)
 *           2 "مسلسلات" (series, active, tab مسلسلات, first on the home page)
 *           3 pending · 4 "مدبلج" (active, not on the home page, dubbed by default) · 5 audio, active, empty
 * Section 1 holds 30 films: film i added i days ago, year 1960 + i (null for i % 7 = 0), rating i % 10 (null for i % 5 = 0).
 */
function seed(db: Db): void {
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, display_name, kind, status, tab_id, sort_order, home_row, lang_badge) VALUES
      (1, '${hex(1, 's')}', 'Arabic Movies', 'الأفلام العربية', 'movies', 'active', 1, 2, 1, NULL),
      (2, '${hex(2, 's')}', 'مسلسلات', NULL, 'series', 'active', 2, 1, 1, NULL),
      (3, '${hex(3, 's')}', 'جديد بانتظار التفعيل', NULL, 'movies', 'pending', 1, 0, 1, NULL),
      (4, '${hex(4, 's')}', 'مدبلج', NULL, 'movies', 'active', 1, 3, 0, 'dubbed'),
      (5, '${hex(5, 's')}', 'شيلات', NULL, 'audio', 'active', 4, 4, 1, NULL);
    INSERT INTO genres (id, name, label) VALUES (1, 'Comedy', 'كوميدي'), (2, 'Drama', 'دراما'), (3, 'Thriller', NULL);
  `);
  const t = db.prepare(
    `INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, year, rating, added_at, search_text, seen_run, quality, compat, lang_derived,
       season_count, episode_count, poster_tag, overview, runtime_s)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'x', 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (let i = 1; i <= 30; i++) {
    t.run(i, hex(i), 1, 'movie', `فيلم ${i}`, `film ${String(i).padStart(2, '0')}`, i % 7 === 0 ? null : 1960 + i, i % 5 === 0 ? null : i % 10,
      NOW - i * DAY, i % 3 === 0 ? '1080p' : '720p', i === 2 ? 'vlc' : 'web', i === 4 ? 'subbed' : null, 0, 0, `tag${i}`, null, 6000);
  }
  t.run(40, hex(40), 2, 'series', 'المسلسل', 'series', 2020, 8.1, NOW - DAY, null, 'remux', null, 2, 3, null, 'قصة', null);
  t.run(41, hex(41), 3, 'movie', 'في قسم معلّق', 'p', 2000, 5, NOW, null, 'web', null, 0, 0, null, null, null);
  t.run(42, hex(42), 4, 'movie', 'فيلم مدبلج', 'd', 2001, 6, NOW - 2 * DAY, '4K', 'web', 'subbed', 0, 0, null, null, 7000);
  db.raw.exec(`
    INSERT INTO title_genres (title_id, genre_id) VALUES (1, 1), (1, 2), (3, 1), (5, 1), (42, 3);
    INSERT INTO title_overrides (title_jf_id, hidden) VALUES ('${hex(6)}', 1);
    INSERT INTO title_overrides (title_jf_id, hidden_until) VALUES ('${hex(8)}', ${NOW + 3600});
    INSERT INTO seasons (id, jf_id, title_id, number, name, episode_count, poster_tag, seen_run) VALUES
      (2, '${hex(2, 'c')}', 40, 2, 'الموسم 2', 1, NULL, 1), (1, '${hex(1, 'c')}', 40, 1, 'الموسم 1', 2, 'st1', 1);
    INSERT INTO episodes (id, jf_id, title_id, season_id, season_no, number, name, runtime_s, added_at, sort_key, seen_run) VALUES
      (1, '${hex(1, 'e')}', 40, 1, 1, 2, 'الحلقة 2', 2600, ${NOW}, 20, 1),
      (2, '${hex(2, 'e')}', 40, 1, 1, 1, 'الحلقة 1', 2580, ${NOW}, 10, 1),
      (3, '${hex(3, 'e')}', 40, 2, 2, 1, 'الحلقة 1', 2700, ${NOW}, 30, 1);
    INSERT INTO media_files (jf_source_id, jf_item_id, title_id, episode_id, version_index, file_name, nas_path, container, quality, compat, bitrate, size, duration_s,
        audio_tracks, subtitle_tracks, seen_run) VALUES
      ('${hex(1, 'f')}', '${hex(1)}', 1, NULL, 0, 'secret.mp4', '\\\\\\\\nas\\\\share\\\\secret.mp4', 'mp4', '720p', 'web', 2000000, 900, 6000,
        '[{"index":1,"codec":"aac","lang":"ara","default":true}]', '[{"index":2,"codec":"subrip","lang":"eng","text":true}]', 1),
      ('${hex(2, 'f')}', '${hex(2, 'e')}', 40, 2, 0, 'e1.mkv', NULL, 'mkv', '1080p', 'remux', 30000000, 1, 2580, '[]', '[]', 1),
      ('${hex(3, 'f')}', '${hex(2, 'e')}', 40, 2, 1, 'e1b.avi', NULL, 'avi', 'SD', 'vlc', 1, 1, 2580, '[]', '[]', 1);
    -- ق-08, as the sync writes them: a title's one year is its newest, and the year it is listed under
    UPDATE titles SET latest_year = year;
    INSERT INTO title_years (title_id, year) SELECT id, year FROM titles WHERE year IS NOT NULL;
  `);
}

/** ق-08: a series in section 4 that began in one year and has parts in others (as the sync writes it). */
function seriesOfYears(db: Db, n: number, year: number | null, years: number[], extra: { rating?: number; genre?: number } = {}): void {
  db.prepare(
    `INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, year, latest_year, rating, added_at, search_text, seen_run, season_count, episode_count)
     VALUES (?, ?, 4, 'series', ?, ?, ?, ?, ?, ?, 'x', 1, 2, 20)`,
  ).run(n, hex(n), `مسلسل ${n}`, `s${n}`, year, years.length ? Math.max(...years) : null, extra.rating ?? null, NOW - n * DAY);
  for (const y of years) db.prepare('INSERT INTO title_years (title_id, year) VALUES (?, ?)').run(n, y);
  if (extra.genre) db.prepare('INSERT INTO title_genres (title_id, genre_id) VALUES (?, ?)').run(n, extra.genre);
}

interface Setup {
  db: Db;
  app: ReturnType<typeof buildApp>;
  policy: StreamPolicy;
  setNow: (s: number) => void;
}
const opened: Setup[] = [];
afterEach(async () => {
  for (const s of opened.splice(0)) await s.app.close();
});
function setup(): Setup {
  const db = openDatabase(':memory:');
  migrate(db);
  seed(db);
  let nowMs = NOW * 1000;
  const policy: StreamPolicy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
  const app = buildApp({ db, build: 'test', jellyfinUp: async () => true, syncRunning: () => false, stream: { now: () => nowMs, policy: () => policy } });
  const s = { db, app, policy, setNow: (x: number) => (nowMs = x * 1000) };
  opened.push(s);
  return s;
}
const get = (s: Setup, url: string, headers: Record<string, string> = {}) =>
  s.app.inject({ method: 'GET', url, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3', ...headers } });
const ids = (items: { id: string }[]) => items.map((x) => x.id);

describe('GET /api/home (contract 3.2)', () => {
  it('active sections on the home page in the owner order, 20 newest visible titles each', async () => {
    const s = setup();
    const r = await get(s, '/api/home');
    expect(r.statusCode).toBe(200);
    const b = r.json();
    expect(b).toMatchObject({ announcements: [], matches: null, trending: null, suggestEnabled: true });
    expect(b.rows.map((x: { section: { id: number } }) => x.section)).toEqual([
      { id: 2, name: 'مسلسلات', kind: 'series' },
      { id: 1, name: 'الأفلام العربية', kind: 'movies' },
    ]); // not 3 (pending), not 4 (off the home page), not 5 (empty)
    // T113: the tabs, for the way into browsing, in the same answer (one request, SC-001)
    expect(b.tabs).toEqual([
      { id: 1, name: 'أفلام', icon: 'film', sectionIds: [1, 4] },
      { id: 2, name: 'مسلسلات', icon: 'tv', sectionIds: [2] },
      { id: 4, name: 'صوتيات', icon: 'music', sectionIds: [5] },
    ]);
    const films = b.rows[1].items;
    expect(films).toHaveLength(20);
    expect(ids(films).slice(0, 6)).toEqual([hex(1), hex(2), hex(3), hex(4), hex(5), hex(7)]); // 6 hidden, 8 hidden until later
  });

  it('cards have the contract shape and the badges', async () => {
    const s = setup();
    const b = (await get(s, '/api/home')).json();
    expect(b.rows[0].items[0]).toEqual({
      id: hex(40), kind: 'series', name: 'المسلسل', year: 2020, latestYear: 2020, rating: 8.1, sectionId: 2, posterTag: null,
      badges: { quality: null, lang: null, isNew: true, needsVlc: false }, seasonCount: 2, episodeCount: 3,
    });
    const f = b.rows[1].items;
    expect(f[0]).toMatchObject({ id: hex(1), kind: 'movie', year: 1961, rating: 1, posterTag: 'tag1', seasonCount: null, episodeCount: null });
    expect(f[1].badges.needsVlc).toBe(true);
    expect(f[3].badges.lang).toBe('subbed');
    expect(f.find((x: { id: string }) => x.id === hex(13)).badges.isNew).toBe(true);
    expect(f.find((x: { id: string }) => x.id === hex(14)).badges.isNew).toBe(false); // exactly 14 days: no longer new
  });
});

describe('GET /api/sections (contract 3.3)', () => {
  it('active sections with their visible counts; tabs that hold at least one, in their order', async () => {
    const s = setup();
    const b = (await get(s, '/api/sections')).json();
    expect(b.sections).toEqual([
      { id: 2, name: 'مسلسلات', icon: null, kind: 'series', tabId: 2, itemCount: 1 },
      { id: 1, name: 'الأفلام العربية', icon: null, kind: 'movies', tabId: 1, itemCount: 28 },
      { id: 4, name: 'مدبلج', icon: null, kind: 'movies', tabId: 1, itemCount: 1 },
      { id: 5, name: 'شيلات', icon: null, kind: 'audio', tabId: 4, itemCount: 0 },
    ]);
    expect(b.tabs).toEqual([
      { id: 1, name: 'أفلام', icon: 'film', sectionIds: [1, 4] },
      { id: 2, name: 'مسلسلات', icon: 'tv', sectionIds: [2] },
      { id: 4, name: 'صوتيات', icon: 'music', sectionIds: [5] },
    ]); // منوعات holds no active section
  });
  it('a hidden tab is not listed', async () => {
    const s = setup();
    s.db.prepare('UPDATE tabs SET visible = 0 WHERE id = 4').run();
    expect(ids((await get(s, '/api/sections')).json().tabs).length).toBe(2);
    // T113: nor on the home page, and its section's page names no tab
    expect((await get(s, '/api/home')).json().tabs.map((t: { id: number }) => t.id)).toEqual([1, 2]);
    expect((await get(s, '/api/sections/5/items')).json().section.tab).toBeNull();
  });
});

describe('GET /api/sections/{id}/items (contract 3.4)', () => {
  const page = async (s: Setup, q: string) => (await get(s, `/api/sections/1/items${q}`)).json();

  it('newest first by default, 40 a page, total of visible titles', async () => {
    const s = setup();
    const b = await page(s, '');
    expect(b.section).toEqual({ id: 1, name: 'الأفلام العربية', icon: null, kind: 'movies', tab: { id: 1, name: 'أفلام', sectionCount: 2 } });
    expect([b.total, b.items.length, b.nextOffset]).toEqual([28, 28, null]);
    expect(b.items[0].id).toBe(hex(1));
  });

  it('pages: offset and limit, nextOffset null on the last page, no title twice', async () => {
    const s = setup();
    const a = await page(s, '?limit=10');
    const b = await page(s, '?limit=10&offset=10');
    const c = await page(s, '?limit=10&offset=20');
    expect([a.nextOffset, b.nextOffset, c.nextOffset, c.items.length]).toEqual([10, 20, null, 8]);
    expect(new Set([...ids(a.items), ...ids(b.items), ...ids(c.items)]).size).toBe(28);
  });

  it('sorts by name (A-Z by default), year and rating, unknown values last in either order', async () => {
    const s = setup();
    expect((await page(s, '?sort=name&limit=3')).items.map((x: { name: string }) => x.name)).toEqual(['فيلم 1', 'فيلم 2', 'فيلم 3']);
    expect((await page(s, '?sort=name&order=desc&limit=2')).items.map((x: { name: string }) => x.name)).toEqual(['فيلم 30', 'فيلم 29']);
    const byYear = (await page(s, '?sort=year')).items.map((x: { year: number | null }) => x.year);
    expect(byYear.slice(0, 2)).toEqual([1990, 1989]);
    expect(byYear.slice(-4)).toEqual([null, null, null, null]);
    const up = (await page(s, '?sort=rating&order=asc')).items.map((x: { rating: number | null }) => x.rating);
    expect(up[0]).toBe(1);
    expect(up.at(-1)).toBeNull();
  });

  it('filters by genre', async () => {
    const s = setup();
    const b = await page(s, '?genre=1');
    expect([b.total, ids(b.items)]).toEqual([3, [hex(1), hex(3), hex(5)]]);
    expect((await page(s, '?genre=99')).total).toBe(0);
  });

  it('T119: by years, alone or with a genre; unknown years left out', async () => {
    const s = setup();
    let b = await page(s, '?yearFrom=1961&yearTo=1963');
    expect([b.total, ids(b.items)]).toEqual([3, [hex(1), hex(2), hex(3)]]);
    b = await page(s, '?yearFrom=1985');
    expect(ids(b.items)).toEqual([hex(25), hex(26), hex(27), hex(29), hex(30)]);
    b = await page(s, '?yearTo=1962&sort=year&order=asc');
    expect(ids(b.items)).toEqual([hex(1), hex(2)]);
    b = await page(s, '?genre=1&yearFrom=1962&yearTo=1969');
    expect(ids(b.items)).toEqual([hex(3), hex(5)]);
  });

  it('a limit over 100 is cut to 100', async () => {
    const s = setup();
    expect((await page(s, '?limit=500')).items.length).toBe(28);
  });

  it.each(['?sort=views', '?order=up', '?limit=0', '?limit=x', '?offset=-1', '?genre=abc', '?yearFrom=1700', '?yearTo=2200', '?yearFrom=2001&yearTo=2000', '?yearTo=x'])('400 for %s', async (q) => {
    const r = await get(setup(), `/api/sections/1/items${q}`);
    expect([r.statusCode, r.json().error.code]).toEqual([400, 'BAD_REQUEST']);
  });

  it.each(['3', '99', 'x'])('404 for section %s (pending, missing, not a number)', async (id) => {
    expect((await get(setup(), `/api/sections/${id}/items`)).statusCode).toBe(404);
  });
});

describe('GET /api/sections/{id}/filters (T119)', () => {
  const filters = async (s: Setup, q = '') => (await get(s, `/api/sections/1/filters${q}`)).json();

  it('the genres of the section\'s visible titles, the most used first; its years, newest first', async () => {
    const s = setup();
    const b = await filters(s);
    expect(b.genres).toEqual([{ id: 1, label: 'كوميدي', count: 3 }, { id: 2, label: 'دراما', count: 1 }]);
    // 30 films: 6 hidden, 8 hidden until later, 7 14 21 28 without a year
    expect(b.years).toHaveLength(24);
    expect(b.years.slice(0, 2)).toEqual([{ year: 1990, count: 1 }, { year: 1989, count: 1 }]);
    expect(b.years.some((y: { year: number }) => [1966, 1967, 1968].includes(y.year))).toBe(false);
    // the decades, newest first: 1990 alone; the eighties less 1981 and 1988; the seventies less 1974; the sixties less 1966, 1967 and 1968 (1960 is no film)
    expect(b.decades).toEqual([{ from: 1990, count: 1 }, { from: 1980, count: 8 }, { from: 1970, count: 9 }, { from: 1960, count: 6 }]);
  });

  it('each counted within the other choice; a genre with nothing left is not listed, unless chosen', async () => {
    const s = setup();
    expect((await filters(s, '?yearFrom=1962&yearTo=1969')).genres).toEqual([{ id: 1, label: 'كوميدي', count: 2 }]);
    expect((await filters(s, '?genre=2&yearFrom=1962&yearTo=1969')).genres).toEqual([{ id: 1, label: 'كوميدي', count: 2 }, { id: 2, label: 'دراما', count: 0 }]);
    expect((await filters(s, '?genre=1')).years).toEqual([{ year: 1965, count: 1 }, { year: 1963, count: 1 }, { year: 1961, count: 1 }]);
  });

  it('a section with no genre (audio): an empty list; errors as for the items', async () => {
    const s = setup();
    expect((await get(s, '/api/sections/5/filters')).json()).toEqual({ genres: [], years: [], decades: [] });
    for (const id of ['3', '99', 'x']) expect((await get(s, `/api/sections/${id}/filters`)).statusCode).toBe(404);
    expect((await get(s, '/api/sections/1/filters?yearFrom=1700')).statusCode).toBe(400);
  });

  it('answered with an ETag like every catalogue read, one per choice', async () => {
    const s = setup();
    const a = await get(s, '/api/sections/1/filters');
    const b = await get(s, '/api/sections/1/filters?genre=1');
    expect(a.headers.etag).toBeTruthy();
    expect(a.headers.etag).not.toBe(b.headers.etag);
    expect((await get(s, '/api/sections/1/filters', { 'if-none-match': String(a.headers.etag) })).statusCode).toBe(304);
  });
});

describe('ق-08: a series is a work of each year it has a part in (T126, FR-1609)', () => {
  const page4 = async (s: Setup, q = '') => (await get(s, `/api/sections/4/items${q}`)).json();
  const filters4 = async (s: Setup, q = '') => (await get(s, `/api/sections/4/filters${q}`)).json();
  /** Section 4: film 42 of 2001; series 50 began 2024, parts 2024 and 2026; 51 of 2026; 52 without a start, in the folder of 2026; 53 of 2019 to 2021; 54 no year at all. */
  function withSeries(): Setup {
    const s = setup();
    seriesOfYears(s.db, 50, 2024, [2024, 2026], { rating: 7, genre: 1 });
    seriesOfYears(s.db, 51, 2026, [2026], { rating: 9 });
    seriesOfYears(s.db, 52, null, [2026]);
    seriesOfYears(s.db, 53, 2019, [2019, 2020, 2021], { genre: 1 });
    seriesOfYears(s.db, 54, null, []);
    return s;
  }

  it('the year 2026 finds the series that began in 2024, and 2024 still finds it; the year between does not', async () => {
    const s = withSeries();
    let b = await page4(s, '?yearFrom=2026&yearTo=2026');
    expect([b.total, ids(b.items)]).toEqual([3, [hex(50), hex(51), hex(52)]]);
    b = await page4(s, '?yearFrom=2024&yearTo=2024');
    expect(ids(b.items)).toEqual([hex(50)]);
    expect((await page4(s, '?yearFrom=2025&yearTo=2025')).total).toBe(0);
    // a decade holds it once, however many of its years lie in it
    b = await page4(s, '?yearFrom=2020&yearTo=2029');
    expect([b.total, ids(b.items)]).toEqual([4, [hex(50), hex(51), hex(52), hex(53)]]);
    // either end alone
    expect(ids((await page4(s, '?yearFrom=2025')).items)).toEqual([hex(50), hex(51), hex(52)]);
    expect(ids((await page4(s, '?yearTo=2019')).items)).toEqual([hex(42), hex(53)]);
    // with a genre
    expect(ids((await page4(s, '?genre=1&yearFrom=2026&yearTo=2026')).items)).toEqual([hex(50)]);
  });

  it('by year is by the newest year: the series of 2024 with a part of 2026 stands with the works of 2026; no year at all, last', async () => {
    const s = withSeries();
    const down = (await page4(s, '?sort=year')).items;
    expect(ids(down)).toEqual([hex(52), hex(51), hex(50), hex(53), hex(42), hex(54)]);
    const up = (await page4(s, '?sort=year&order=asc')).items;
    expect(ids(up)).toEqual([hex(42), hex(53), hex(50), hex(51), hex(52), hex(54)]);
  });

  it('the card says both: the year it began and its newest year', async () => {
    const s = withSeries();
    const cards = Object.fromEntries((await page4(s, '?sort=year')).items.map((x: { id: string; year: number | null; latestYear: number | null }) => [x.id, [x.year, x.latestYear]]));
    expect(cards).toEqual({ [hex(50)]: [2024, 2026], [hex(51)]: [2026, 2026], [hex(52)]: [null, 2026], [hex(53)]: [2019, 2021], [hex(42)]: [2001, 2001], [hex(54)]: [null, null] });
    expect((await get(s, `/api/titles/${hex(50)}`)).json()).toMatchObject({ year: 2024, latestYear: 2026 });
    expect((await get(s, `/api/titles?ids=${hex(50)}`)).json().items[0]).toMatchObject({ year: 2024, latestYear: 2026 });
  });

  it('the filters count it under each of its years, and once in a decade', async () => {
    const s = withSeries();
    const b = await filters4(s);
    expect(b.years).toEqual([
      { year: 2026, count: 3 }, { year: 2024, count: 1 }, { year: 2021, count: 1 }, { year: 2020, count: 1 }, { year: 2019, count: 1 }, { year: 2001, count: 1 },
    ]);
    expect(b.decades).toEqual([{ from: 2020, count: 4 }, { from: 2010, count: 1 }, { from: 2000, count: 1 }]);
    // a count is what the page of that choice holds
    for (const y of b.years) expect((await page4(s, `?yearFrom=${y.year}&yearTo=${y.year}`)).total, String(y.year)).toBe(y.count);
    for (const d of b.decades) expect((await page4(s, `?yearFrom=${d.from}&yearTo=${d.from + 9}`)).total, String(d.from)).toBe(d.count);
    // within a genre
    const g = await filters4(s, '?genre=1');
    expect(g.years.map((y: { year: number }) => y.year)).toEqual([2026, 2024, 2021, 2020, 2019]);
    expect(g.decades).toEqual([{ from: 2020, count: 2 }, { from: 2010, count: 1 }]);
    // the genres under the year 2026: the series that began in 2024 is one of its comedies
    expect((await filters4(s, '?yearFrom=2026&yearTo=2026')).genres).toEqual([{ id: 1, label: 'كوميدي', count: 1 }]);
  });

  it('a hidden series leaves the counts and the pages', async () => {
    const s = withSeries();
    s.db.prepare('INSERT INTO title_overrides (title_jf_id, hidden) VALUES (?, 1)').run(hex(50));
    expect((await filters4(s)).years.slice(0, 2)).toEqual([{ year: 2026, count: 2 }, { year: 2021, count: 1 }]);
    expect(ids((await page4(s, '?yearFrom=2026&yearTo=2026')).items)).toEqual([hex(51), hex(52)]);
  });
});

describe('GET /api/titles/{id} (contract 3.5)', () => {
  it('a film: the card, its details, its files without path or name, the section badge', async () => {
    const s = setup();
    const b = (await get(s, `/api/titles/${hex(1)}`)).json();
    expect(b).toEqual({
      id: hex(1), kind: 'movie', name: 'فيلم 1', year: 1961, latestYear: 1961, rating: 1, sectionId: 1, posterTag: 'tag1',
      badges: { quality: '720p', lang: null, isNew: true, needsVlc: false }, seasonCount: null, episodeCount: null,
      originalTitle: null, overview: null, genres: [{ id: 2, label: 'دراما' }, { id: 1, label: 'كوميدي' }], runtimeS: 6000, officialRating: null,
      premiereDate: null, backdropTag: null, section: { id: 1, name: 'الأفلام العربية' },
      files: [{
        sourceId: hex(1, 'f'), quality: '720p', container: 'mp4', sizeBytes: 900, durationS: 6000, compat: 'web', highBitrate: false,
        audio: [{ index: 1, lang: 'ara', label: 'العربية' }], subtitles: [{ index: 2, lang: 'eng', label: 'الإنجليزية', text: true }],
      }],
      seasons: [], album: null, artist: null,
      download: false, // T109: off everywhere until the owner turns it on (download-permission.test.ts)
    });
    const text = (await get(s, `/api/titles/${hex(1)}`)).body;
    expect(text).not.toContain('secret');
    expect(text).not.toContain('nas');
  });

  it('the section default language wins over the file (FR-1002); a genre without a label shows its name', async () => {
    const b = (await get(setup(), `/api/titles/${hex(42)}`)).json();
    expect(b.badges.lang).toBe('dubbed');
    expect(b.genres).toEqual([{ id: 3, label: 'Thriller' }]);
  });

  it('a series: its seasons in order, no files', async () => {
    const b = (await get(setup(), `/api/titles/${hex(40)}`)).json();
    expect(b.files).toEqual([]);
    expect(b.seasons).toEqual([
      { id: hex(1, 'c'), name: 'الموسم 1', number: 1, episodeCount: 2, posterTag: 'st1' },
      { id: hex(2, 'c'), name: 'الموسم 2', number: 2, episodeCount: 1, posterTag: null },
    ]);
  });

  it.each([
    ['hidden by the owner', hex(6)],
    ['hidden for now', hex(8)],
    ['in a pending section', hex(41)],
    ['an episode, not a title', hex(1, 'e')],
    ['unknown', hex(99)],
    ['not an id', 'abc'],
  ])('404 for a title %s', async (_w, id) => {
    expect((await get(setup(), `/api/titles/${id}`)).statusCode).toBe(404);
  });

  it('a temporary hiding ends on its own', async () => {
    const s = setup();
    s.setNow(NOW + 3600);
    expect((await get(s, `/api/titles/${hex(8)}`)).statusCode).toBe(200);
  });
});

describe('GET /api/titles?ids= (contract 3.6)', () => {
  it('cards in the order asked; an episode gives its series once; the rest is missing', async () => {
    const s = setup();
    const q = [hex(3), hex(1, 'e'), hex(1), hex(2, 'e'), hex(6), 'junk', hex(41), hex(99), hex(3)].join(',');
    const b = (await get(s, `/api/titles?ids=${q}`)).json();
    expect(ids(b.items)).toEqual([hex(3), hex(40), hex(1)]);
    expect(b.missing).toEqual([hex(6), 'junk', hex(41), hex(99)]);
  });
  it('nothing asked, nothing answered; more than 60 is refused', async () => {
    const s = setup();
    expect((await get(s, '/api/titles')).json()).toEqual({ items: [], missing: [] });
    const many = Array.from({ length: 61 }, (_, i) => hex(i)).join(',');
    expect((await get(s, `/api/titles?ids=${many}`)).statusCode).toBe(400);
  });
});

describe('GET /api/seasons/{id}/episodes (contract 3.7)', () => {
  it('episodes by sort_key, with the badges of their first version', async () => {
    const b = (await get(setup(), `/api/seasons/${hex(1, 'c')}/episodes`)).json();
    expect(b.season).toEqual({ id: hex(1, 'c'), name: 'الموسم 1', number: 1, episodeCount: 2, posterTag: 'st1' });
    expect(b.titleId).toBe(hex(40));
    expect(b.items).toEqual([
      {
        id: hex(2, 'e'), titleId: hex(40), seasonId: hex(1, 'c'), seasonNumber: 1, number: 1, numberEnd: null, name: 'الحلقة 1', overview: null,
        runtimeS: 2580, imageTag: null, quality: '1080p', compat: 'remux', highBitrate: true, download: false,
      },
      {
        id: hex(1, 'e'), titleId: hex(40), seasonId: hex(1, 'c'), seasonNumber: 1, number: 2, numberEnd: null, name: 'الحلقة 2', overview: null,
        runtimeS: 2600, imageTag: null, quality: null, compat: 'unknown', highBitrate: false, download: false,
      },
    ]);
  });
  it('404 when the series is not visible, or the season is unknown', async () => {
    const s = setup();
    s.db.prepare("UPDATE sections SET status = 'hidden' WHERE id = 2").run();
    expect((await get(s, `/api/seasons/${hex(1, 'c')}/episodes`)).statusCode).toBe(404);
    expect((await get(setup(), `/api/seasons/${hex(9, 'c')}/episodes`)).statusCode).toBe(404);
  });
});

describe('ETag (contract 1.4)', () => {
  const tagOf = async (s: Setup, url = '/api/home') => String((await get(s, url)).headers.etag);
  const again = async (s: Setup, tag: string, url = '/api/home') => (await get(s, url, { 'if-none-match': tag })).statusCode;

  it('no-cache with an ETag; the same tag back gives 304 without a body', async () => {
    const s = setup();
    const r = await get(s, '/api/home');
    expect(r.headers['cache-control']).toBe('no-cache');
    const tag = String(r.headers.etag);
    expect(tag).toMatch(/^"[\w-]{22}"$/);
    const r2 = await get(s, '/api/home', { 'if-none-match': `W/${tag}, "other"` });
    expect([r2.statusCode, r2.body]).toEqual([304, '']);
  });

  it('each address has its own tag', async () => {
    const s = setup();
    expect(await tagOf(s, '/api/home')).not.toBe(await tagOf(s, '/api/sections'));
    expect(await tagOf(s, '/api/sections/1/items')).not.toBe(await tagOf(s, '/api/sections/1/items?sort=name'));
  });

  it.each([
    ['a sync that changed something', (d: Db) => d.raw.exec("INSERT INTO sync_runs (kind, source, status, items_changed) VALUES ('incremental', 'timer', 'ok', 3)")],
    ['a sync running', (d: Db) => d.raw.exec("INSERT INTO sync_runs (kind, source, status, items_seen) VALUES ('full', 'timer', 'running', 500)")],
    // Rows written by the test carry the real time; an edit stamps a later one, as the admin pages will.
    ['a section edited', (d: Db) => d.raw.exec("UPDATE sections SET lang_badge = 'subbed', updated_at = 4000000000 WHERE id = 1")],
    ['a correction added', (d: Db) => d.raw.exec(`INSERT INTO title_overrides (title_jf_id, lang_badge) VALUES ('${hex(1)}', 'dubbed')`)],
    ['a correction removed', (d: Db) => d.raw.exec(`DELETE FROM title_overrides WHERE title_jf_id = '${hex(6)}'`)],
    ['a setting changed', (d: Db) => d.raw.exec("INSERT INTO settings (key, value) VALUES ('badges.new_days', '30')")],
    ['a tab hidden', (d: Db) => d.raw.exec('UPDATE tabs SET visible = 0 WHERE id = 3')],
  ])('changes after %s', async (_w, change) => {
    const s = setup();
    const tag = await tagOf(s);
    change(s.db);
    s.setNow(NOW + 3); // past the 2-second memory of the version
    expect(await again(s, tag)).toBe(200);
  });

  it('a sync that changed nothing keeps the tag', async () => {
    const s = setup();
    const tag = await tagOf(s);
    s.db.raw.exec("INSERT INTO sync_runs (kind, source, status, items_changed) VALUES ('incremental', 'timer', 'ok', 0)");
    s.setNow(NOW + 3);
    expect(await again(s, tag)).toBe(304);
  });

  it('changes when a temporary hiding ends, with nothing written', async () => {
    const s = setup();
    s.db.prepare('UPDATE title_overrides SET hidden_until = ? WHERE title_jf_id = ?').run(NOW + 1800, hex(8));
    s.setNow(NOW + 1000);
    const tag = await tagOf(s);
    s.setNow(NOW + 1500);
    expect(await again(s, tag)).toBe(304);
    s.setNow(NOW + 1803);
    expect(await again(s, tag)).toBe(200);
  });

  it('changes when the hour turns ("new" badges), not before', async () => {
    const s = setup();
    s.db.prepare('DELETE FROM title_overrides WHERE title_jf_id = ?').run(hex(8));
    s.setNow(NOW + 600);
    const tag = await tagOf(s);
    s.setNow(NOW + 3000);
    expect(await again(s, tag)).toBe(304);
    s.setNow(NOW + 3603);
    expect(await again(s, tag)).toBe(200);
  });
});

describe('limits and maintenance (contract 1.6, 1.7)', () => {
  it('503 MAINTENANCE on every browsing route', async () => {
    const s = setup();
    s.policy.maintenance = true;
    for (const u of ['/api/home', '/api/sections', '/api/sections/1/items', `/api/titles/${hex(1)}`, `/api/titles?ids=${hex(1)}`, `/api/seasons/${hex(1, 'c')}/episodes`]) {
      const r = await get(s, u);
      expect([r.statusCode, r.json().error.code], u).toEqual([503, 'MAINTENANCE']);
    }
    expect((await get(s, '/api/health')).statusCode).toBe(200);
  });

  it('300 a minute per address, then 429 with Retry-After', async () => {
    const s = setup();
    for (let i = 0; i < 300; i++) await get(s, '/api/sections');
    const r = await get(s, '/api/sections');
    expect([r.statusCode, r.json().error.code, r.headers['retry-after']]).toEqual([429, 'RATE_LIMITED', '60']);
    expect((await get(s, '/api/sections', { 'x-real-ip': '10.9.67.4' })).statusCode).toBe(200);
  });
});

describe('speed on a large library (SC-001)', () => {
  it('home and a section page on 20,000 titles in a few milliseconds each', async () => {
    const s = setup();
    const t = s.db.prepare(`INSERT INTO titles (jf_id, section_id, kind, name, sort_name, year, added_at, search_text, seen_run) VALUES (?, 1, 'movie', ?, ?, 2000, ?, 'x', 1)`);
    s.db.tx(() => {
      for (let i = 100; i < 20_100; i++) t.run(hex(i, 'b'), `فيلم ${i}`, `film ${i}`, NOW - i * 60);
    });
    const time = async (url: string) => {
      await get(s, url);
      const t0 = performance.now();
      for (let i = 0; i < 20; i++) await get(s, `${url}${url.includes('?') ? '&' : '?'}n=${i}`);
      return (performance.now() - t0) / 20;
    };
    expect(await time('/api/home')).toBeLessThan(30);
    expect(await time('/api/sections/1/items?sort=name&offset=10000')).toBeLessThan(60);
    expect(await time('/api/sections')).toBeLessThan(60);
  });
});
