// T107 — "اقترح لي سهرة" (FR-901, FR-902; contract 3.12): what may be offered (rated, picked,
// trending, and visible), the choice by genre or section, the share of the recommended, the
// exclusion and the fresh start, the options, and the routes.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';
import { DEFAULT_BLOCKED_AGENTS, type StreamPolicy } from '../../src/stream/authorize.js';
import { choiceOf, EXCLUDE_MAX, excludeOf, minRating, RECOMMENDED_SHARE, suggest, suggestOptions } from '../../src/stats/suggest.js';

const NOW = 1_796_083_200;
const id = (n: number) => n.toString(16).padStart(32, '0');
let db: Db;

/**
 * Sections: 1 Arabic films (sort 2), 2 Yemeni series (sort 1), 3 hidden.
 * Genres: 1 Comedy (label كوميدي), 2 Horror, 3 Drama (left out of the suggestion).
 * Titles: 1 الكيف 8.4 comedy · 2 عائلة زيزي 7.0 comedy · 3 رعب 7.5 horror+drama · 4 ضعيف 5.0 comedy
 *         5 غربة البن (series, no rating) · 6 مسلسل يمني آخر (no rating) · 7 in the hidden section 9.0
 *         8 مخفي 9.0 hidden by the owner · 9 دراما 8.0 drama only
 */
beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, display_name, kind, status, sort_order) VALUES
      (1, '${id(0xa1)}', 'Arabic', 'الأفلام العربية', 'movies', 'active', 2),
      (2, '${id(0xa2)}', 'yemeni', 'المسلسلات اليمنية', 'series', 'active', 1),
      (3, '${id(0xa3)}', 'off', NULL, 'movies', 'hidden', 0);
    INSERT INTO genres (id, name, label, suggest) VALUES (1, 'Comedy', 'كوميدي', 1), (2, 'Horror', NULL, 1), (3, 'Drama', 'دراما', 0);
  `);
  const t = db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, year, rating, added_at, search_text, seen_run) VALUES (?, ?, ?, ?, ?, 'x', 2000, ?, 0, 'x', 1)`);
  t.run(1, id(1), 1, 'movie', 'الكيف', 8.4);
  t.run(2, id(2), 1, 'movie', 'عائلة زيزي', 7.0);
  t.run(3, id(3), 1, 'movie', 'رعب', 7.5);
  t.run(4, id(4), 1, 'movie', 'ضعيف', 5.0);
  t.run(5, id(5), 2, 'series', 'غربة البن', null);
  t.run(6, id(6), 2, 'series', 'مسلسل يمني آخر', null);
  t.run(7, id(7), 3, 'movie', 'في قسم مخفي', 9.0);
  t.run(8, id(8), 1, 'movie', 'مخفي', 9.0);
  t.run(9, id(9), 1, 'movie', 'دراما', 8.0);
  db.raw.exec(`
    INSERT INTO title_genres (title_id, genre_id) VALUES (1, 1), (2, 1), (4, 1), (3, 2), (3, 3), (9, 3), (8, 1), (7, 1);
    INSERT INTO title_overrides (title_jf_id, hidden) VALUES ('${id(8)}', 1);
  `);
});
afterEach(() => db.close());

const pick = (n: number, note: string | null = null, active = 1) => db.prepare('INSERT INTO picks (title_jf_id, note, active) VALUES (?, ?, ?)').run(id(n), note, active);
/** Makes title n trending: `devices` addresses watched it an hour ago. */
const watched = (n: number, devices = 3) => {
  const ins = db.prepare("INSERT INTO view_events (title_jf_id, client_hash, device, route, started_at) VALUES (?, ?, 'ios', 'a', ?)");
  for (let i = 0; i < devices; i++) ins.run(id(n), `h${n}-${i}`, NOW - 3600);
};
/** A draw that answers these numbers in turn: the source first (when both have works), then the work. */
const seq = (...xs: number[]) => {
  let i = 0;
  return () => xs[Math.min(i++, xs.length - 1)] as number;
};
/** Every answer the choice can give, over both sources and every place in each. */
const answers = (choice: Parameters<typeof suggest>[1], exclude = new Set<string>()) => {
  const out = new Map<string, { because: string; note: string | null }>();
  // with one source the first number already places the work; with two it chooses the source
  for (const draw of [(i: number) => seq(i / 100), (i: number) => seq(0, i / 100), (i: number) => seq(0.9, i / 100)])
    for (let i = 0; i < 100; i++) {
      const r = suggest(db, choice, exclude, NOW, draw(i));
      if (r.item) out.set(r.item.name, { because: r.item.because, note: r.item.note });
    }
  return out;
};
const reachable = (choice: Parameters<typeof suggest>[1], exclude = new Set<string>()) => [...answers(choice, exclude).keys()].sort();

describe('what may be offered (FR-901, FR-902)', () => {
  it('works rated at or above 7, that a subscriber can see; nothing unrated unless picked or trending', () => {
    expect(minRating(db)).toBe(7);
    expect(reachable(null)).toEqual(['الكيف', 'دراما', 'رعب', 'عائلة زيزي'].sort());
    expect(suggest(db, null, new Set(), NOW, () => 0).poolSize).toBe(4);
  });

  it('the owner\'s threshold: 8 leaves two, 0 takes every rated work, an invalid stored value runs 7', () => {
    const set = (v: unknown) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run('suggest.min_rating', JSON.stringify(v));
    set(8);
    expect(reachable(null)).toEqual(['الكيف', 'دراما'].sort());
    set(0);
    expect(reachable(null)).toEqual(['الكيف', 'دراما', 'رعب', 'ضعيف', 'عائلة زيزي'].sort());
    set(11);
    expect(minRating(db)).toBe(7);
  });

  it('an unrated Yemeni series comes in as a pick, with the owner\'s note; a pick switched off does not', () => {
    pick(5, 'كوميديا يمنية خفيفة');
    pick(6, null, 0);
    const r = suggest(db, { section: 2 }, new Set(), NOW, () => 0);
    expect(r).toEqual({
      poolSize: 1,
      item: {
        id: id(5), kind: 'series', name: 'غربة البن', year: 2000, rating: null, sectionId: 2, posterTag: null,
        badges: { quality: null, lang: null, isNew: false, needsVlc: false }, seasonCount: 0, episodeCount: 0,
        because: 'pick', note: 'كوميديا يمنية خفيفة',
      },
    });
  });

  it('an unrated work in the "most watched" row comes in as trending (only when the row shows)', () => {
    watched(6);
    watched(1);
    expect(reachable({ section: 2 })).toEqual([]); // two works watched: no row, nothing trending
    watched(9);
    expect(suggest(db, { section: 2 }, new Set(), NOW, () => 0).item).toMatchObject({ name: 'مسلسل يمني آخر', because: 'trending', note: null });
  });

  it('a rated work that is picked or trending is offered as such; a pick that is also trending is a pick', () => {
    pick(1, 'من كلاسيكيات الثمانينات');
    watched(1);
    watched(2);
    watched(3);
    const all = answers(null);
    expect(all.get('الكيف')).toEqual({ because: 'pick', note: 'من كلاسيكيات الثمانينات' });
    expect(all.get('عائلة زيزي')).toEqual({ because: 'trending', note: null });
    expect(all.get('رعب')).toEqual({ because: 'trending', note: null });
    expect(all.get('دراما')).toEqual({ because: 'rating', note: null });
  });

  it('hidden is never offered, picked or not: a hidden work, a work of a hidden section, one hidden for a while', () => {
    pick(8);
    pick(7);
    expect(reachable(null)).not.toContain('مخفي');
    expect(reachable(null)).not.toContain('في قسم مخفي');
    db.prepare('INSERT INTO title_overrides (title_jf_id, hidden_until) VALUES (?, ?)').run(id(1), NOW + 60);
    expect(reachable(null)).not.toContain('الكيف');
    expect(suggest(db, { genre: 1 }, new Set(), NOW + 60, () => 0).item?.name).toBeDefined();
    expect(reachable({ genre: 1 })).not.toContain('الكيف');
  });
});

describe('the choice', () => {
  it('a genre: its works only, its suggest flag respected; a genre left out or unknown gives nothing', () => {
    expect(reachable({ genre: 1 })).toEqual(['الكيف', 'عائلة زيزي'].sort());
    expect(reachable({ genre: 2 })).toEqual(['رعب']);
    expect(suggest(db, { genre: 3 }, new Set(), NOW)).toEqual({ item: null, poolSize: 0 });
    expect(suggest(db, { genre: 99 }, new Set(), NOW)).toEqual({ item: null, poolSize: 0 });
  });

  it('a section: its works only; a hidden or unknown section gives nothing', () => {
    expect(reachable({ section: 1 })).toEqual(['الكيف', 'دراما', 'رعب', 'عائلة زيزي'].sort());
    expect(suggest(db, { section: 2 }, new Set(), NOW)).toEqual({ item: null, poolSize: 0 });
    expect(suggest(db, { section: 3 }, new Set(), NOW)).toEqual({ item: null, poolSize: 0 });
    expect(suggest(db, { section: 42 }, new Set(), NOW)).toEqual({ item: null, poolSize: 0 });
  });
});

describe('the share of the recommended (the owner\'s choice: one in three)', () => {
  beforeEach(() => {
    pick(5);
    pick(6);
  });

  it(`a draw under ${RECOMMENDED_SHARE.toFixed(3)} takes a recommended work, any other a rated one`, () => {
    expect(RECOMMENDED_SHARE).toBeCloseTo(1 / 3, 10);
    const draw = (x: number) => suggest(db, null, new Set(), NOW, () => x).item?.because;
    expect(draw(0)).toBe('pick');
    expect(draw(0.333)).toBe('pick');
    expect(draw(1 / 3)).toBe('rating'); // random() is in [0, 1): below a third is one draw in three
    expect(draw(0.334)).toBe('rating');
    expect(draw(0.99)).toBe('rating');
  });

  it('over many draws: about a third recommended', () => {
    let seed = 7;
    const rng = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
    let rec = 0;
    for (let i = 0; i < 3000; i++) if (suggest(db, null, new Set(), NOW, rng).item?.because !== 'rating') rec++;
    expect(rec / 3000).toBeGreaterThan(0.3);
    expect(rec / 3000).toBeLessThan(0.37);
  });

  it('within each source, every work can come: the draw spreads over the list', () => {
    const recs = new Set<string>();
    const rated = new Set<string>();
    for (let i = 0; i < 100; i++) {
      recs.add(suggest(db, null, new Set(), NOW, seq(0, i / 100)).item?.name ?? '');
      rated.add(suggest(db, null, new Set(), NOW, seq(0.9, i / 100)).item?.name ?? '');
    }
    expect([...recs].sort()).toEqual(['غربة البن', 'مسلسل يمني آخر'].sort());
    expect([...rated].sort()).toEqual(['الكيف', 'دراما', 'رعب', 'عائلة زيزي'].sort());
  });

  it('no recommended work left: a rated one whatever the draw; no rated left: a recommended one whatever the draw', () => {
    const ex = new Set([id(5), id(6)]);
    expect(suggest(db, null, ex, NOW, () => 0).item?.because).toBe('rating');
    const rated = new Set([id(1), id(2), id(3), id(9)]);
    expect(suggest(db, null, rated, NOW, () => 0.99).item?.because).toBe('pick');
  });

  it('a section with only recommended works, or only rated ones, takes from what it has', () => {
    expect(reachable({ section: 2 })).toEqual(['غربة البن', 'مسلسل يمني آخر'].sort());
    expect(suggest(db, { section: 1 }, new Set(), NOW, () => 0).item?.because).toBe('rating');
  });
});

describe('not offered again', () => {
  it('what the phone was offered lately is left out; the size of the choice stays the whole of it', () => {
    const ex = new Set([id(1), id(2), id(3)]);
    for (let i = 0; i < 10; i++) {
      const r = suggest(db, null, ex, NOW, () => i / 10);
      expect(r.item?.name).toBe('دراما');
      expect(r.poolSize).toBe(4);
    }
  });

  it('five times "another": five different works while there are enough (the acceptance test)', () => {
    pick(5);
    const seen: string[] = [];
    let seed = 3;
    const rng = () => ((seed = (seed * 48271) % 2147483647) - 1) / 2147483646;
    for (let i = 0; i < 5; i++) {
      const r = suggest(db, null, new Set(seen), NOW, rng);
      seen.push(r.item?.id as string);
    }
    expect(new Set(seen).size).toBe(5);
  });

  it('everything of the choice offered: starts again with all of it but the one just shown (the newest sent)', () => {
    for (let i = 0; i < 10; i++) {
      expect(suggest(db, { genre: 1 }, new Set([id(1), id(2)]), NOW, () => i / 10)).toMatchObject({ poolSize: 2, item: { id: id(2) } });
      expect(suggest(db, { genre: 1 }, new Set([id(2), id(1)]), NOW, () => i / 10)).toMatchObject({ poolSize: 2, item: { id: id(1) } });
    }
    // a choice of one work: that work again
    expect(suggest(db, { genre: 2 }, new Set([id(3)]), NOW, () => 0)).toMatchObject({ poolSize: 1, item: { id: id(3) } });
  });
});

describe('the options', () => {
  it('the total, the genres left in the suggestion with works (the most first, by their shown name), the sections in the owner\'s order', () => {
    pick(5);
    expect(suggestOptions(db, NOW)).toEqual({
      total: 5,
      genres: [
        { id: 1, label: 'كوميدي', count: 2 },
        { id: 2, label: 'Horror', count: 1 },
      ],
      sections: [
        { id: 2, name: 'المسلسلات اليمنية', count: 1 },
        { id: 1, name: 'الأفلام العربية', count: 4 },
      ],
    });
  });

  it('a genre the owner leaves out appears again when he puts it back; one with nothing to offer does not appear', () => {
    db.raw.exec('UPDATE genres SET suggest = 1 WHERE id = 3');
    expect(suggestOptions(db, NOW).genres.map((g) => [g.label, g.count])).toEqual([['دراما', 2], ['كوميدي', 2], ['Horror', 1]]);
    db.raw.exec('UPDATE settings SET value = 1 WHERE 0'); // nothing
    db.prepare("INSERT INTO settings (key, value) VALUES ('suggest.min_rating', '9')").run();
    expect(suggestOptions(db, NOW)).toEqual({ total: 0, genres: [], sections: [] });
  });
});

describe('reading the request', () => {
  it('choiceOf: genre, section or nothing; both, or not a number, refused', () => {
    expect(choiceOf({})).toBeNull();
    expect(choiceOf({ genre: '', section: '' })).toBeNull();
    expect(choiceOf({ genre: '4' })).toEqual({ genre: 4 });
    expect(choiceOf({ section: '12' })).toEqual({ section: 12 });
    for (const q of [{ genre: '1', section: '2' }, { genre: 'x' }, { section: '-1' }, { genre: '1.5' }, { genre: '1234567890' }])
      expect(() => choiceOf(q), JSON.stringify(q)).toThrow(expect.objectContaining({ code: 'VALIDATION' }));
  });

  it(`excludeOf: the valid ids among the first ${EXCLUDE_MAX}, in any spelling Jellyfin uses`, () => {
    expect(EXCLUDE_MAX).toBe(50);
    expect([...excludeOf(undefined)]).toEqual([]);
    expect([...excludeOf(`${id(1)}, junk ,,${id(2).toUpperCase()}`)]).toEqual([id(1), id(2)]);
    const many = Array.from({ length: 60 }, (_, i) => id(100 + i)).join(',');
    const ex = excludeOf(many);
    expect(ex.size).toBe(50);
    expect(ex.has(id(149))).toBe(true);
    expect(ex.has(id(150))).toBe(false);
  });
});

describe('the routes', () => {
  let app: ReturnType<typeof buildApp>;
  let policy: StreamPolicy;
  let draw = 0;
  beforeEach(() => {
    draw = 0;
    policy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, syncRunning: () => false, random: () => draw, stream: { now: () => NOW * 1000, policy: () => policy } });
  });
  afterEach(async () => app.close());
  const get = (url: string, ip = '10.9.67.3') => app.inject({ method: 'GET', url, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip } });

  it('GET /api/suggest: the item and the size, never stored by the phone', async () => {
    pick(5, 'خفيفة');
    const r = await get('/api/suggest?section=2');
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toMatchObject({ poolSize: 1, item: { id: id(5), because: 'pick', note: 'خفيفة' } });
    // the draw decides (Comedy holds الكيف then عائلة زيزي), and what the phone sends is left out
    draw = 0;
    expect((await get('/api/suggest?genre=1')).json()).toMatchObject({ poolSize: 2, item: { id: id(1) } });
    draw = 0.9;
    expect((await get('/api/suggest?genre=1')).json()).toMatchObject({ poolSize: 2, item: { id: id(2) } });
    draw = 0;
    const ex = await get(`/api/suggest?genre=1&exclude=${id(1)}`);
    expect(ex.json()).toMatchObject({ poolSize: 2, item: { id: id(2), because: 'rating' } });
    expect((await get('/api/suggest?genre=3')).json()).toEqual({ item: null, poolSize: 0 });
  });

  it('a bad choice: 422 VALIDATION', async () => {
    for (const q of ['genre=1&section=1', 'genre=abc', 'section=-4']) {
      const r = await get(`/api/suggest?${q}`);
      expect([r.statusCode, r.json().error.code], q).toEqual([422, 'VALIDATION']);
    }
  });

  it('GET /api/suggest/options', async () => {
    const r = await get('/api/suggest/options');
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.json()).toEqual(suggestOptions(db, NOW));
  });

  it('503 in maintenance, 300 a minute per address, for both', async () => {
    policy.maintenance = true;
    for (const u of ['/api/suggest', '/api/suggest/options']) expect((await get(u)).json().error.code).toBe('MAINTENANCE');
    policy.maintenance = false;
    for (let i = 0; i < 298; i++) await get(i % 2 ? '/api/suggest' : '/api/suggest/options');
    const over = await get('/api/suggest');
    expect([over.statusCode, over.headers['retry-after']]).toEqual([429, '60']);
    expect((await get('/api/suggest/options')).statusCode).toBe(429);
    expect((await get('/api/suggest', '10.9.70.3')).statusCode).toBe(200);
  });

  it('the home page says the button is there', async () => {
    expect((await get('/api/home')).json().suggestEnabled).toBe(true);
  });
});
