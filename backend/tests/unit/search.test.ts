// T046 — GET /api/search (contract 3.8, FR-003, SC-010). The titles' search_text is built with the
// same searchText() the sync uses, so these results are the ones the server will give.

import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { searchText } from '../../src/db/normalize.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';
import { DEFAULT_BLOCKED_AGENTS, type StreamPolicy } from '../../src/stream/authorize.js';

const NOW = 1_796_083_200;
const hex = (n: number) => `a${n.toString(16).padStart(31, '0')}`;

// [id, name, original title, year, kind, section, added days ago]
const TITLES: [number, string, string | null, number | null, 'movie' | 'series', number, number][] = [
  [1, 'الرسالة', 'The Message', 1976, 'movie', 1, 300],
  [2, 'الرسالة الأخيرة', null, 2010, 'movie', 1, 5],
  [3, 'رسائل البحر', null, 2010, 'movie', 1, 50],
  [4, 'فيلم كوميدية', null, 2015, 'movie', 1, 40],
  [5, 'كوميديا سوداء', null, 2018, 'movie', 1, 30],
  [6, 'عائلة زيزي', null, 1963, 'movie', 1, 400],
  [7, 'إخوة التراب', null, 1996, 'series', 1, 20],
  [8, 'الرسالة المخفية', null, 2000, 'movie', 1, 1],
  [9, 'الرسالة المعلّقة', null, 2000, 'movie', 2, 1],
  [10, 'بابيشا', 'Papicha', 2019, 'movie', 1, 60],
  [11, 'مدرسة المشاغبين', null, 1973, 'movie', 1, 500],
];

function seed(db: Db): void {
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES
      (1, '${'b'.repeat(32)}', 'أفلام', 'movies', 'active'), (2, '${'c'.repeat(32)}', 'معلّق', 'movies', 'pending');
  `);
  const t = db.prepare(
    `INSERT INTO titles (id, jf_id, section_id, kind, name, original_title, sort_name, year, added_at, search_text, seen_run, season_count, episode_count, compat)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'web')`,
  );
  for (const [id, name, orig, year, kind, sec, ago] of TITLES) {
    t.run(id, hex(id), sec, kind, name, orig, name, year, NOW - ago * 86_400, searchText(name, orig, year), kind === 'series' ? 2 : 0, kind === 'series' ? 30 : 0);
  }
  db.prepare('INSERT INTO title_overrides (title_jf_id, hidden) VALUES (?, 1)').run(hex(8));
}

interface Setup {
  db: Db;
  app: ReturnType<typeof buildApp>;
  policy: StreamPolicy;
}
const opened: Setup[] = [];
afterEach(async () => {
  for (const s of opened.splice(0)) await s.app.close();
});
function setup(): Setup {
  const db = openDatabase(':memory:');
  migrate(db);
  seed(db);
  const policy: StreamPolicy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
  const app = buildApp({ db, build: 't', jellyfinUp: async () => true, syncRunning: () => false, stream: { now: () => NOW * 1000, policy: () => policy } });
  const s = { db, app, policy };
  opened.push(s);
  return s;
}
const search = async (s: Setup, q: string, more = '', ip = '10.9.67.3') =>
  s.app.inject({ method: 'GET', url: `/api/search?q=${encodeURIComponent(q)}${more}`, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip } });
const names = async (s: Setup, q: string) => (await search(s, q)).json().items.map((x: { name: string }) => x.name);

describe('the ways Arabic is written do not matter (FR-003, SC-010)', () => {
  it('"كوميديا" finds "كوميدية" and the other way round (light stem, data-model.md d3)', async () => {
    const s = setup();
    expect((await names(s, 'كوميديا')).sort()).toEqual(['فيلم كوميدية', 'كوميديا سوداء']);
    expect((await names(s, 'كوميدية')).sort()).toEqual(['فيلم كوميدية', 'كوميديا سوداء']);
  });

  it.each(['الرسالة', 'الرساله', 'الرِّسَالَة', 'الرســـالة', 'رسالة', 'رساله'])('"%s" finds the two visible "الرسالة" titles', async (q) => {
    const s = setup();
    const n = await names(s, q);
    expect(n.slice(0, 2)).toEqual(['الرسالة', 'الرسالة الأخيرة']);
    expect(n).not.toContain('الرسالة المخفية');
    expect(n).not.toContain('الرسالة المعلّقة');
  });

  it('hamza, alef and Persian keyboard letters', async () => {
    const s = setup();
    expect(await names(s, 'اخوه')).toEqual(['إخوة التراب']);
    expect(await names(s, 'أخوة')).toEqual(['إخوة التراب']);
    expect(await names(s, 'مدرسه المشاغبین')).toEqual(['مدرسة المشاغبين']); // Persian ی
  });

  it('original titles, Latin in any case, and years in any digits', async () => {
    const s = setup();
    expect(await names(s, 'PAPICHA')).toEqual(['بابيشا']);
    expect(await names(s, 'the message')).toEqual(['الرسالة']);
    expect(await names(s, '١٩٦٣')).toEqual(['عائلة زيزي']);
  });

  it('results while typing: a word not finished yet matches by its start', async () => {
    const s = setup();
    expect(await names(s, 'عائ')).toEqual(['عائلة زيزي']);
    expect(await names(s, 'الرسالة الاخ')).toEqual(['الرسالة الأخيرة']);
  });

  it('one letter searches by prefix only', async () => {
    const s = setup();
    expect(await names(s, 'ع')).toEqual(['عائلة زيزي']);
  });

  it('every word must match', async () => {
    const s = setup();
    expect(await names(s, 'الرسالة البحر')).toEqual([]);
    expect(await names(s, 'رسائل البحر')).toEqual(['رسائل البحر']);
  });
});

describe('ranking', () => {
  it('the name as typed first, then names that start with it, then the rest by bm25', async () => {
    const s = setup();
    expect(await names(s, 'الرسالة')).toEqual(['الرسالة', 'الرسالة الأخيرة']);
  });
  it('a name that starts with the text comes before one that only contains it, even when newer', async () => {
    const s = setup();
    expect(await names(s, 'كوميد')).toEqual(['كوميديا سوداء', 'فيلم كوميدية']);
    const t = s.db.prepare(`INSERT INTO titles (jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run) VALUES (?, 1, 'movie', ?, 'x', ?, ?, 1)`);
    t.run(hex(50), 'ليلة سوداء', NOW - 86_400, searchText('ليلة سوداء'));
    t.run(hex(51), 'سوداء الليل', NOW - 900 * 86_400, searchText('سوداء الليل'));
    expect((await names(s, 'سوداء'))[0]).toBe('سوداء الليل');
  });
});

describe('the answer (contract 3.8)', () => {
  it('cards, the text searched as normalised, the total and the time taken', async () => {
    const s = setup();
    s.db.prepare('UPDATE titles SET latest_year = 1998 WHERE id = 7').run(); // ق-08: a second part two years later
    const r = await search(s, 'إخوة');
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const b = r.json();
    expect(b).toEqual({
      q: 'اخوه',
      items: [{
        id: hex(7), kind: 'series', name: 'إخوة التراب', year: 1996, latestYear: 1998, rating: null, sectionId: 1, posterTag: null,
        badges: { quality: null, lang: null, isNew: false, needsVlc: false }, seasonCount: 2, episodeCount: 30,
      }],
      total: 1,
      tookMs: expect.any(Number),
    });
  });

  it.each(['', '   ', '؟؟ ...', '!!!'])('nothing searchable (%j): an empty answer, not an error', async (q) => {
    const s = setup();
    expect((await search(s, q)).json()).toEqual({ q: '', items: [], total: 0, tookMs: 0 });
  });

  it('FTS5 syntax typed by a subscriber is only text', async () => {
    const s = setup();
    for (const q of ['NEAR(" OR *', '"الرسالة" OR 1', 'a* -b ^c', 'titles_fts MATCH x']) expect((await search(s, q)).statusCode, q).toBe(200);
  });

  it('cuts the text at 60 characters', async () => {
    const s = setup();
    expect((await search(s, 'ب'.repeat(200))).json().q).toHaveLength(60);
  });

  it('limit: 24 by default, 1 to 50, total counts everything', async () => {
    const s = setup();
    const t = s.db.prepare(`INSERT INTO titles (jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run) VALUES (?, 1, 'movie', ?, 'x', 0, ?, 1)`);
    for (let i = 100; i < 160; i++) t.run(hex(i), `حكاية ${i}`, searchText(`حكاية ${i}`));
    const d = (await search(s, 'حكاية')).json();
    expect([d.items.length, d.total]).toEqual([24, 60]);
    expect((await search(s, 'حكاية', '&limit=50')).json().items).toHaveLength(50);
    for (const bad of ['0', '51', 'x', '-1']) expect((await search(s, 'حكاية', `&limit=${bad}`)).statusCode, bad).toBe(400);
  });

  it('503 in maintenance; 120 a minute per address, then 429', async () => {
    const s = setup();
    s.policy.maintenance = true;
    expect((await search(s, 'x')).json().error.code).toBe('MAINTENANCE');
    s.policy.maintenance = false;
    for (let i = 0; i < 120; i++) await search(s, 'الرسالة');
    const r = await search(s, 'الرسالة');
    expect([r.statusCode, r.headers['retry-after']]).toEqual([429, '60']);
    expect((await search(s, 'الرسالة', '', '10.9.67.4')).statusCode).toBe(200);
  });
});

describe('speed (SC-010: under half a second)', () => {
  it('on 30,000 titles, common words and single letters answer in a few milliseconds', async () => {
    const s = setup();
    const words = ['الحب', 'الحرب', 'العائلة', 'المدينة', 'الليل', 'القلب', 'البحر', 'الطريق', 'السر', 'الحلم', 'كوميديا', 'رعب', 'مسلسل', 'تركي', 'هندي'];
    const t = s.db.prepare(`INSERT INTO titles (jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run) VALUES (?, 1, 'movie', ?, 'x', ?, ?, 1)`);
    s.db.tx(() => {
      for (let i = 1000; i < 31_000; i++) {
        const name = `${words[i % 15]} ${words[(i * 7) % 15]} ${i % 97}`;
        t.run(hex(i), name, NOW - i, searchText(name, null, 1950 + (i % 75)));
      }
    });
    for (const q of ['الحب', 'ح', 'الحرب الطريق', 'كوميد', '1987']) {
      await search(s, q);
      const t0 = performance.now();
      for (let i = 0; i < 10; i++) await search(s, q, '', `10.0.${i}.1`);
      const ms = (performance.now() - t0) / 10;
      expect(ms, q).toBeLessThan(100);
    }
  });
});
