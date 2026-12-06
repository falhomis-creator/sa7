// T105 — "الأكثر مشاهدة في الشبكة اليوم" (FR-801, FR-802; contract 3.12): devices not events, the last
// 24 hours, a minimum of devices per work and of works per row, sections left out by the owner,
// works a subscriber cannot see, the order, and the route.

import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';
import { DEFAULT_BLOCKED_AGENTS, type StreamPolicy } from '../../src/stream/authorize.js';
import { minDevices, trending, TRENDING_MAX, TRENDING_MIN_TITLES, TRENDING_WINDOW_S } from '../../src/stats/trending.js';

const NOW_S = 1_796_083_200;
const id = (n: number) => n.toString(16).padStart(32, '0');

/** Sections 1 (films), 2 (series), 3 (left out of trending), 4 (hidden); 14 films in section 1, a series, and one work in each other section. */
function seed(db: Db): void {
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status, trending_excluded) VALUES
      (1, '${id(0xa1)}', 'الأفلام العربية', 'movies', 'active', 0),
      (2, '${id(0xa2)}', 'المسلسلات', 'series', 'active', 0),
      (3, '${id(0xa3)}', 'الشيلات', 'audio', 'active', 1),
      (4, '${id(0xa4)}', 'قسم مخفي', 'movies', 'hidden', 0);
  `);
  const title = db.prepare(
    `INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, year, rating, added_at, search_text, seen_run) VALUES (?, ?, ?, ?, ?, 'x', 2020, 7.5, 0, 'x', 1)`,
  );
  for (let n = 1; n <= 14; n++) title.run(n, id(n), 1, 'movie', `فيلم ${n}`);
  title.run(20, id(20), 2, 'series', 'المسلسل');
  title.run(30, id(30), 3, 'audio', 'شيلة');
  title.run(40, id(40), 4, 'movie', 'في قسم مخفي');
  db.raw.exec(`INSERT INTO episodes (id, jf_id, title_id, season_no, number, name, added_at, sort_key, seen_run) VALUES
    (1, '${id(0xe1)}', 20, 1, 1, 'الحلقة 1', 0, 10, 1), (2, '${id(0xe2)}', 20, 1, 2, 'الحلقة 2', 0, 20, 1);`);
}

function fresh(): Db {
  const db = openDatabase(':memory:');
  migrate(db);
  seed(db);
  return db;
}
/** Viewings of one title: one row per device name given, `ago` seconds before now. */
function watch(db: Db, title: number, devices: string[], ago = 3600, episode: string | null = null): void {
  const ins = db.prepare("INSERT INTO view_events (title_jf_id, episode_jf_id, section_id, client_hash, device, route, started_at) VALUES (?, ?, NULL, ?, 'android', 'a', ?)");
  for (const d of devices) ins.run(id(title), episode, d, NOW_S - ago);
}
const devs = (n: number, prefix = 'd') => Array.from({ length: n }, (_, i) => `${prefix}${i}`);
const names = (db: Db, nowS = NOW_S) => trending(db, nowS).map((t) => [t.name, t.devices]);
const setting = (db: Db, key: string, value: unknown) => db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(value));

describe('trending()', () => {
  it('the acceptance scenario: 12 devices come before 5, and the cards are the catalogue\'s own', () => {
    const db = fresh();
    watch(db, 1, devs(5));
    watch(db, 2, devs(12));
    watch(db, 3, devs(3));
    const row = trending(db, NOW_S);
    expect(row.map((t) => [t.name, t.devices])).toEqual([['فيلم 2', 12], ['فيلم 1', 5], ['فيلم 3', 3]]);
    expect(row[0]).toEqual({
      id: id(2), kind: 'movie', name: 'فيلم 2', year: 2020, latestYear: null, rating: 7.5, sectionId: 1, posterTag: null,
      badges: { quality: null, lang: null, isNew: false, needsVlc: false }, seasonCount: null, episodeCount: null, devices: 12,
    });
  });

  it('devices, not events: one address watching for hours counts once (d2)', () => {
    const db = fresh();
    watch(db, 1, ['a', 'b', 'c']);
    watch(db, 2, ['a', 'b', 'c', 'd']);
    watch(db, 3, ['a', 'b', 'c']);
    for (const ago of [600, 2400, 4200, 6000, 7800]) watch(db, 3, ['a'], ago); // the same viewer, five more events
    expect(names(db)).toEqual([['فيلم 2', 4], ['فيلم 3', 3], ['فيلم 1', 3]]);
  });

  it('a series is one work whatever the episode (FR-801)', () => {
    const db = fresh();
    watch(db, 20, ['a', 'b'], 3600, id(0xe1));
    watch(db, 20, ['c', 'd'], 3000, id(0xe2));
    watch(db, 1, devs(3));
    watch(db, 2, devs(3));
    const row = trending(db, NOW_S);
    expect(row.map((t) => [t.name, t.devices])[0]).toEqual(['المسلسل', 4]);
    expect(row[0]).toMatchObject({ kind: 'series', sectionId: 2 });
  });

  it('a work enters with trending.min_devices different devices (3 unless the owner changed it), not with fewer', () => {
    const db = fresh();
    watch(db, 1, devs(4));
    watch(db, 2, devs(3));
    watch(db, 3, devs(3));
    watch(db, 4, devs(2)); // one short
    expect(names(db)).toEqual([['فيلم 1', 4], ['فيلم 3', 3], ['فيلم 2', 3]]);
    setting(db, 'trending.min_devices', 2);
    expect(names(db).map((n) => n[0])).toContain('فيلم 4');
    setting(db, 'trending.min_devices', 4);
    expect(names(db)).toEqual([]); // one work left: not a row
    // a stored value the registry would refuse runs the default
    setting(db, 'trending.min_devices', 0);
    expect(minDevices(db)).toBe(3);
    expect(names(db)).toHaveLength(3);
  });

  it(`fewer than ${TRENDING_MIN_TITLES} works is not a row (FR-802); exactly ${TRENDING_MIN_TITLES} is`, () => {
    const db = fresh();
    expect(trending(db, NOW_S)).toEqual([]);
    watch(db, 1, devs(9));
    watch(db, 2, devs(9));
    expect(trending(db, NOW_S)).toEqual([]);
    watch(db, 3, devs(3));
    expect(trending(db, NOW_S)).toHaveLength(3);
    expect(TRENDING_MIN_TITLES).toBe(3);
  });

  it('the last 24 hours only: a viewing 24 hours old is out, one second younger is in', () => {
    const db = fresh();
    watch(db, 1, devs(3));
    watch(db, 2, devs(3));
    watch(db, 3, ['a', 'b'], 600);
    watch(db, 3, ['c'], TRENDING_WINDOW_S); // exactly 24 hours ago
    expect(names(db)).toEqual([]);
    watch(db, 3, ['e'], TRENDING_WINDOW_S - 1);
    expect(names(db).map((n) => n[0])).toContain('فيلم 3');
    // and a day later nothing of today is left
    expect(names(db, NOW_S + TRENDING_WINDOW_S)).toEqual([]);
    expect(TRENDING_WINDOW_S).toBe(86_400);
  });

  it('sections the owner left out are not in it, as they are now and not as they were when watched', () => {
    const db = fresh();
    for (const t of [1, 2, 3]) watch(db, t, devs(3));
    watch(db, 30, devs(20)); // the audio section is left out
    expect(names(db).map((n) => n[0])).not.toContain('شيلة');
    db.raw.exec('UPDATE sections SET trending_excluded = 0 WHERE id = 3');
    expect(names(db)[0]).toEqual(['شيلة', 20]);
    db.raw.exec('UPDATE sections SET trending_excluded = 1 WHERE id = 1');
    expect(names(db)).toEqual([]); // only the song is left
  });

  it('what a subscriber cannot see is not in it: a hidden section, a hidden work, a work hidden for a while, a work gone from the catalogue', () => {
    const db = fresh();
    for (const t of [1, 2, 3, 4, 5]) watch(db, t, devs(5));
    watch(db, 40, devs(30)); // its section is hidden
    watch(db, 99, devs(30)); // not in the catalogue any more
    db.prepare('INSERT INTO title_overrides (title_jf_id, hidden) VALUES (?, 1)').run(id(4));
    db.prepare('INSERT INTO title_overrides (title_jf_id, hidden, hidden_until) VALUES (?, 0, ?)').run(id(5), NOW_S + 60);
    expect(names(db).map((n) => n[0]).sort()).toEqual(['فيلم 1', 'فيلم 2', 'فيلم 3']);
    // the temporary hiding passes
    expect(trending(db, NOW_S + 60).map((t) => t.name)).toContain('فيلم 5');
  });

  it(`the ${TRENDING_MAX} most watched; ties go to the most recently watched, then to the newest in the catalogue`, () => {
    const db = fresh();
    for (let t = 1; t <= 12; t++) watch(db, t, devs(3 + t), 3600); // 4 to 15 devices
    watch(db, 13, devs(15), 1800); // as many as film 12, watched later
    watch(db, 14, devs(15), 3600); // as many as film 12, at the same second: the higher id first
    const row = names(db);
    expect(row).toHaveLength(TRENDING_MAX);
    expect(TRENDING_MAX).toBe(10);
    expect(row.slice(0, 4)).toEqual([['فيلم 13', 15], ['فيلم 14', 15], ['فيلم 12', 15], ['فيلم 11', 14]]);
    expect(row.at(-1)).toEqual(['فيلم 5', 8]);
  });
});

describe('GET /api/trending (contract 3.12)', () => {
  const opened: ReturnType<typeof buildApp>[] = [];
  afterEach(async () => {
    for (const a of opened.splice(0)) await a.close();
  });
  function setup() {
    const db = fresh();
    const policy: StreamPolicy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
    const app = buildApp({ db, build: 'test', jellyfinUp: async () => true, syncRunning: () => false, stream: { now: () => NOW_S * 1000, policy: () => policy } });
    opened.push(app);
    const get = (ip = '10.9.67.3') => app.inject({ method: 'GET', url: '/api/trending', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip } });
    return { db, app, policy, get };
  }

  it('the row, never stored by the phone; empty under the minimum', async () => {
    const s = setup();
    const none = await s.get();
    expect(none.statusCode).toBe(200);
    expect(none.json()).toEqual({ items: [] });
    for (const t of [1, 2, 3]) watch(s.db, t, devs(2 + t));
    const r = await s.get();
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers.etag).toBeUndefined();
    expect((r.json() as { items: { name: string; devices: number }[] }).items.map((t) => [t.name, t.devices])).toEqual([['فيلم 3', 5], ['فيلم 2', 4], ['فيلم 1', 3]]);
    // nothing about who watched
    expect(r.body).not.toMatch(/client|hash|d0/);
  });

  it('a viewing written by POST /api/play shows in the next answer (nothing is kept between requests)', async () => {
    const s = setup();
    for (const t of [1, 2]) watch(s.db, t, devs(3));
    watch(s.db, 3, devs(2));
    expect((await s.get()).json()).toEqual({ items: [] });
    watch(s.db, 3, ['late'], 0);
    expect(((await s.get()).json() as { items: unknown[] }).items).toHaveLength(3);
  });

  it('503 in maintenance with the owner\'s message; 300 a minute per address', async () => {
    const s = setup();
    s.policy.maintenance = true;
    s.policy.maintenanceMessage = 'نعود بعد ساعة';
    const m = await s.get();
    expect(m.statusCode).toBe(503);
    expect(m.json().error).toMatchObject({ code: 'MAINTENANCE', message: 'نعود بعد ساعة' });
    s.policy.maintenance = false;
    for (let i = 0; i < 299; i++) expect((await s.get()).statusCode).toBe(200);
    const over = await s.get();
    expect(over.statusCode).toBe(429);
    expect(over.headers['retry-after']).toBe('60');
    expect((await s.get('10.9.70.3')).statusCode).toBe(200);
  });

  it('the home page still says trending: null (the row asks its own route, like the matches)', async () => {
    const s = setup();
    for (const t of [1, 2, 3]) watch(s.db, t, devs(5));
    const home = await s.app.inject({ method: 'GET', url: '/api/home', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3' } });
    expect(home.json().trending).toBeNull();
  });
});
