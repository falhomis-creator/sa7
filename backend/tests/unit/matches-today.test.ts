// T100 — GET /api/matches/today (contract 3.12; FR-401, FR-402, FR-404): what a phone gets, from
// the database only. Arabic names, Yemen time, the channel from the rules or the admin's override,
// manual matches, "last update" and stale, the switch, maintenance and the rate limit.

import type { LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { nightlyCleanup } from '../../src/db/housekeeping.js';
import { migrate } from '../../src/db/migrate.js';
import { RateLimiter } from '../../src/lib/rateLimit.js';
import { matchRoutes } from '../../src/matches/routes.js';
import { AWAIT_AFTER_S, displayStatus, MANUAL_PLAY_S, matchesToday, STALE_AFTER_S, UNKNOWN_TEAM, type MatchesToday } from '../../src/matches/store.js';
import Fastify from 'fastify';

const s = (iso: string): number => Date.parse(iso) / 1000;
const NOW = s('2026-12-03T12:00:00Z'); // 15:00 in Yemen, 3 December
const FD = ['football-data'];
let db: Db;

const comp = (code: string): number => (db.prepare('SELECT id FROM competitions WHERE provider_code = ?').get(code) as { id: number }).id;
let nextId = 1;
function match(o: { code?: string; kickoff: string; status?: string; home?: string; away?: string; hs?: number | null; as?: number | null; manual?: boolean; override?: number | null; hidden?: boolean; updatedAt?: number }): number {
  const manual = o.manual ?? false;
  const r = db
    .prepare(
      `INSERT INTO matches (provider, provider_match_id, competition_id, home, away, kickoff_at, status, home_score, away_score, channel_override_id, manual, hidden, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      manual ? 'manual' : 'football-data', String(nextId++), comp(o.code ?? (manual ? 'roshn' : 'CL')), o.home ?? 'Real Madrid', o.away ?? 'Man City', s(o.kickoff), o.status ?? 'scheduled',
      o.hs ?? null, o.as ?? null, o.override ?? null, manual ? 1 : 0, o.hidden ? 1 : 0, o.updatedAt ?? NOW,
    );
  return Number(r.lastInsertRowid);
}
const channel = (name: string, visible = true): number =>
  Number(db.prepare("INSERT INTO channels (name, source_type, source, visible) VALUES (?, 'local', ?, ?)").run(name, `${name}.m3u8`, visible ? 1 : 0).lastInsertRowid);
const rule = (code: string, channelId: number, priority = 0, active = true) =>
  db.prepare('INSERT INTO match_rules (competition_id, channel_id, priority, active) VALUES (?, ?, ?, ?)').run(comp(code), channelId, priority, active ? 1 : 0);
const enable = (on = true) => db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('matches.enabled', ?)").run(on ? 'true' : 'false');
const fetchedAt = (t: number) => db.prepare("INSERT OR REPLACE INTO provider_state (provider, last_ok_at, requests_today, requests_day) VALUES ('football-data', ?, 1, '2026-12-03')").run(t);
const today = (nowS = NOW, providers = FD) => matchesToday(db, nowS, providers);

beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db);
  nextId = 1;
  enable();
});
afterEach(() => db.close());

describe('matchesToday: the card', () => {
  it('hidden by the admin (the default until T101): nothing else is sent', () => {
    enable(false);
    match({ kickoff: '2026-12-03T18:00:00Z' });
    expect(today()).toEqual({ hidden: true, updatedAt: null, stale: false, matches: [] });
    db.prepare("DELETE FROM settings WHERE key = 'matches.enabled'").run();
    expect(today().hidden).toBe(true);
  });

  it("a match in the contract's shape: Arabic names (the owner's, then the built-in dictionary's), UTC and Yemen time", () => {
    db.prepare("INSERT INTO name_map (kind, source, name_ar) VALUES ('team', 'Real Madrid', 'الملكي')").run();
    fetchedAt(NOW - 60);
    const id = match({ kickoff: '2026-12-03T18:45:00Z' });
    expect(today()).toEqual({
      hidden: false,
      updatedAt: '2026-12-03T11:59:00Z',
      stale: false,
      matches: [{ id, competition: 'دوري أبطال أوروبا', home: 'الملكي', away: 'مانشستر سيتي', kickoff: '2026-12-03T18:45:00Z', kickoffLocal: '21:45', status: 'scheduled', score: null, channelId: null }],
    });
  });

  describe('the names on the card (T128, FR-1611)', () => {
    const names = () => today().matches.map((m) => [m.competition, m.home, m.away]);
    const full = (id: number, home: string | null, away: string | null) => db.prepare('UPDATE matches SET home_full = ?, away_full = ? WHERE id = ?').run(home, away, id);

    it('a team no dictionary knows is shown as the source writes it, beside one that is known', () => {
      match({ kickoff: '2026-12-03T18:00:00Z', home: ' Sa7 Rovers ', away: 'Barça' });
      expect(names()).toEqual([['دوري أبطال أوروبا', 'Sa7 Rovers', 'برشلونة']]);
    });
    it('the long name is tried where the short one is not known, and the short one stays the fallback', () => {
      const a = match({ kickoff: '2026-12-03T18:00:00Z', home: 'Gunners', away: 'Citizens' });
      full(a, 'Arsenal FC', 'Sa7 Citizens AFC');
      expect(names()).toEqual([['دوري أبطال أوروبا', 'أرسنال', 'Citizens']]);
    });
    it("the owner's name for the short spelling wins over the built-in one for either spelling", () => {
      const a = match({ kickoff: '2026-12-03T18:00:00Z', home: 'Man City', away: 'Inter' });
      full(a, 'Manchester City FC', 'FC Internazionale Milano');
      db.prepare("INSERT INTO name_map (kind, source, name_ar) VALUES ('team', 'man  city', 'السيتي')").run();
      expect(names()).toEqual([['دوري أبطال أوروبا', 'السيتي', 'إنتر ميلان']]);
    });
    it("the owner's name for one spelling of a built-in team holds for its other spellings", () => {
      match({ kickoff: '2026-12-03T18:00:00Z', home: 'Manchester City FC', away: 'Man United' });
      db.prepare("INSERT INTO name_map (kind, source, name_ar) VALUES ('team', 'Man City', 'السيتي'), ('team', 'Manchester Utd', 'اليونايتد')").run();
      expect(names()).toEqual([['دوري أبطال أوروبا', 'السيتي', 'اليونايتد']]);
    });
    it('a manual match typed in English is translated like a fetched one; one typed in Arabic is left alone', () => {
      match({ manual: true, kickoff: '2026-12-03T18:00:00Z', home: 'Al-Hilal', away: 'Al Nassr FC' });
      match({ manual: true, kickoff: '2026-12-03T19:00:00Z', home: 'الأهلي', away: 'الاتحاد' });
      expect(names()).toEqual([['دوري روشن السعودي', 'الهلال', 'النصر'], ['دوري روشن السعودي', 'الأهلي', 'الاتحاد']]);
    });
    it('a competition added later is named by the built-in dictionary; the owner can rename it', () => {
      db.prepare("INSERT INTO competitions (provider, provider_code, name, enabled, sort_order) VALUES ('football-data', 'BL1', 'Bundesliga', 1, 9), ('manual', 'x', 'Sa7 Cup', 1, 10)").run();
      match({ code: 'BL1', kickoff: '2026-12-03T18:00:00Z', home: 'Bayern', away: 'Dortmund' });
      match({ code: 'x', manual: true, kickoff: '2026-12-03T19:00:00Z', home: 'أ', away: 'ب' });
      expect(names()).toEqual([['الدوري الألماني', 'بايرن ميونخ', 'بوروسيا دورتموند'], ['Sa7 Cup', 'أ', 'ب']]);
      db.prepare("INSERT INTO name_map (kind, source, name_ar) VALUES ('competition', '1. Bundesliga', 'البوندسليغا')").run();
      expect(names()[0]).toEqual(['البوندسليغا', 'بايرن ميونخ', 'بوروسيا دورتموند']);
    });
    it('a team not known yet is "لم يُحدَّد" whatever the dictionaries hold', () => {
      const a = match({ kickoff: '2026-12-03T18:00:00Z', home: '', away: '  ' });
      full(a, 'Arsenal FC', null);
      expect(names()).toEqual([['دوري أبطال أوروبا', 'لم يُحدَّد', 'لم يُحدَّد']]);
    });
  });

  it('today on the Yemen calendar, by kickoff then the competitions\' order', () => {
    const a = match({ code: 'PL', kickoff: '2026-12-03T17:00:00Z' });
    const b = match({ code: 'CL', kickoff: '2026-12-03T17:00:00Z' });
    const c = match({ kickoff: '2026-12-02T21:00:00Z', status: 'finished', hs: 0, as: 0 }); // 00:00 today
    match({ kickoff: '2026-12-02T20:59:00Z', status: 'finished', hs: 1, as: 1 }); // 23:59 yesterday
    match({ kickoff: '2026-12-03T21:00:00Z' }); // 00:00 tomorrow
    expect(today().matches.map((m) => m.id)).toEqual([c, b, a]);
  });

  it('the score only when there is one, live or finished', () => {
    match({ kickoff: '2026-12-03T11:00:00Z', status: 'live', hs: 2, as: 1 });
    match({ kickoff: '2026-12-03T09:00:00Z', status: 'finished', hs: 0, as: 3 });
    match({ kickoff: '2026-12-03T10:00:00Z', status: 'postponed', hs: 0, as: 0 }); // a score left from before: not shown
    match({ kickoff: '2026-12-03T10:30:00Z', status: 'live' }); // just started, the source has no score yet
    expect(today().matches.map((m) => [m.status, m.score])).toEqual([
      ['finished', { home: 0, away: 3 }],
      ['postponed', null],
      ['live', null],
      ['live', { home: 2, away: 1 }],
    ]);
  });

  it('leaves out matches the admin hid, and competitions he turned off', () => {
    match({ kickoff: '2026-12-03T18:00:00Z', hidden: true });
    match({ code: 'PL', kickoff: '2026-12-03T18:00:00Z' });
    db.prepare("UPDATE competitions SET enabled = 0 WHERE provider_code = 'PL'").run();
    expect(today().matches).toEqual([]);
  });

  it('a team not known yet', () => {
    match({ kickoff: '2026-12-03T18:00:00Z', away: '' });
    expect(today().matches[0]?.away).toBe(UNKNOWN_TEAM);
  });

  it('a match still live from last night stays (t3)', () => {
    match({ kickoff: '2026-12-02T20:00:00Z', status: 'live', hs: 1, as: 1 }); // 23:00 yesterday
    expect(today(s('2026-12-02T22:30:00Z')).matches).toHaveLength(1); // 01:30 today
    expect(today(s('2026-12-03T00:00:00Z')).matches).toHaveLength(0); // 4 hours after its kickoff
  });
});

describe('matchesToday: the channel (FR-404; t4-t6, x1)', () => {
  it('from the rules at the time of reading: a new rule, a hidden channel, the next rule', () => {
    const id = match({ kickoff: '2026-12-03T18:00:00Z' });
    const one = channel('beIN 1');
    const two = channel('beIN 2');
    const ch = () => today().matches.find((m) => m.id === id)?.channelId;
    expect(ch()).toBeNull();
    rule('CL', one, 1);
    expect(ch()).toBe(one);
    rule('CL', two, 5);
    expect(ch()).toBe(two);
    db.prepare('UPDATE channels SET visible = 0 WHERE id = ?').run(two);
    expect(ch()).toBe(one);
    db.prepare('UPDATE match_rules SET active = 0').run();
    expect(ch()).toBeNull();
  });

  it("the admin's override wins; 0 means no channel; a deleted one falls back to the rule", () => {
    const one = channel('beIN 1');
    const two = channel('beIN 2');
    rule('CL', one);
    const a = match({ kickoff: '2026-12-03T18:00:00Z', override: two });
    const b = match({ kickoff: '2026-12-03T19:00:00Z', override: 0 });
    const c = match({ kickoff: '2026-12-03T20:00:00Z', override: 999 });
    expect(today().matches.map((m) => [m.id, m.channelId])).toEqual([[a, two], [b, null], [c, one]]);
  });

  it('manual matches get the rules of their competition too', () => {
    const roshn = channel('SSC 1');
    rule('roshn', roshn);
    match({ manual: true, kickoff: '2026-12-03T17:00:00Z', home: 'الهلال', away: 'النصر' });
    expect(today().matches[0]).toMatchObject({ competition: 'دوري روشن السعودي', home: 'الهلال', away: 'النصر', channelId: roshn });
  });
});

describe('manual matches (FR-405, x6)', () => {
  it('"scheduled" turns live at kickoff and finished two hours later; a state the admin set stays', () => {
    const k = s('2026-12-03T17:00:00Z');
    const m = (status: 'scheduled' | 'postponed' | 'finished', manual = true) => ({ status, manual, kickoffAt: k });
    expect(displayStatus(m('scheduled'), k - 1)).toBe('scheduled');
    expect(displayStatus(m('scheduled'), k)).toBe('live');
    expect(displayStatus(m('scheduled'), k + MANUAL_PLAY_S - 1)).toBe('live');
    expect(displayStatus(m('scheduled'), k + MANUAL_PLAY_S)).toBe('finished');
    expect(displayStatus(m('postponed'), k + 60)).toBe('postponed');
    expect(displayStatus(m('scheduled', false), k + 60)).toBe('scheduled'); // fetched: as the source says
  });

  it('3 hours after its kickoff a match that is not over waits for its result, never "playing" for ever (ق-16.3, ق-16.10)', () => {
    const k = s('2026-12-03T17:00:00Z');
    const at = (status: 'scheduled' | 'live' | 'finished' | 'postponed' | 'cancelled', manual: boolean, after: number) => displayStatus({ status, manual, kickoffAt: k }, k + after);
    for (const status of ['scheduled', 'live'] as const) {
      expect(at(status, false, AWAIT_AFTER_S - 1)).toBe(status);
      expect(at(status, false, AWAIT_AFTER_S)).toBe('awaiting');
    }
    expect(at('live', true, AWAIT_AFTER_S - 1)).toBe('live'); // set by the admin himself
    expect(at('live', true, AWAIT_AFTER_S)).toBe('awaiting');
    expect(at('scheduled', true, AWAIT_AFTER_S)).toBe('finished'); // x6 as it was
    for (const status of ['finished', 'postponed', 'cancelled'] as const) expect(at(status, false, AWAIT_AFTER_S)).toBe(status);
    expect(AWAIT_AFTER_S).toBe(3 * 3600);
  });
  it('on the card: waiting, without the score of half the match; gone with its day', () => {
    match({ kickoff: '2026-12-03T09:00:00Z', status: 'live', hs: 1, as: 0 });
    expect(today(NOW - 1).matches[0]).toMatchObject({ status: 'live', score: { home: 1, away: 0 } });
    expect(today().matches[0]).toMatchObject({ status: 'awaiting', score: null });
    expect(today(s('2026-12-03T21:00:00Z')).matches).toEqual([]);
  });

  it('on the card: live with no score', () => {
    match({ manual: true, kickoff: '2026-12-03T11:00:00Z' });
    expect(today().matches[0]).toMatchObject({ status: 'live', score: null });
  });
  it('a manual match from last night stays while it is live, its two hours', () => {
    match({ manual: true, kickoff: '2026-12-02T20:30:00Z' }); // 23:30 yesterday
    expect(today(s('2026-12-02T22:00:00Z')).matches.map((x) => x.status)).toEqual(['live']); // 01:00 today
    expect(today(s('2026-12-02T22:30:00Z')).matches.map((x) => x.status)).toEqual([]);
  });
});

describe('matchesToday: "last update" and stale (FR-402)', () => {
  it('stale when the provider has not answered for 45 minutes, or never; the time stays the last good one', () => {
    match({ kickoff: '2026-12-03T18:00:00Z' });
    expect(today()).toMatchObject({ updatedAt: null, stale: true });
    fetchedAt(NOW - STALE_AFTER_S);
    expect(today()).toMatchObject({ updatedAt: '2026-12-03T11:15:00Z', stale: false });
    fetchedAt(NOW - STALE_AFTER_S - 1);
    expect(today()).toMatchObject({ stale: true });
  });

  it('manual only (no token): never stale; the time is the newest manual change shown', () => {
    match({ manual: true, kickoff: '2026-12-03T17:00:00Z', updatedAt: NOW - 3600 });
    match({ manual: true, kickoff: '2026-12-03T18:00:00Z', updatedAt: NOW - 600 });
    match({ manual: true, kickoff: '2026-12-01T18:00:00Z', updatedAt: NOW - 60 }); // not on the card
    expect(today(NOW, [])).toMatchObject({ updatedAt: '2026-12-03T11:50:00Z', stale: false });
    expect(today(NOW, []).matches).toHaveLength(2);
  });

  it('a provider with no enabled competition does not make the card stale', () => {
    db.prepare("UPDATE competitions SET enabled = 0 WHERE provider = 'football-data'").run();
    expect(today()).toMatchObject({ updatedAt: null, stale: false });
  });

  it('the newer of the fetch and the manual changes', () => {
    fetchedAt(NOW - 900);
    match({ manual: true, kickoff: '2026-12-03T17:00:00Z', updatedAt: NOW - 300 });
    expect(today().updatedAt).toBe('2026-12-03T11:55:00Z');
  });
});

describe('the nightly clean-up deletes matches older than 7 days', () => {
  it('kickoff 7 days ago or more: gone; newer: kept', () => {
    match({ kickoff: '2026-11-26T11:59:59Z' });
    match({ kickoff: '2026-11-26T12:00:00Z' });
    match({ manual: true, kickoff: '2026-11-20T12:00:00Z' });
    expect(nightlyCleanup(db, NOW * 1000).matches).toBe(2);
    expect(db.prepare('SELECT kickoff_at FROM matches').all()).toEqual([{ kickoff_at: s('2026-11-26T12:00:00Z') }]);
  });
});

describe('GET /api/matches/today', () => {
  let app: ReturnType<typeof buildApp>;
  let clock: number;
  beforeEach(() => {
    clock = NOW * 1000;
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => clock }, stream: { now: () => clock }, matches: { providers: FD } });
  });
  afterEach(async () => app.close());
  const phone = (ip = '10.9.67.3') => app.inject({ method: 'GET', url: '/api/matches/today', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip } });
  const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;

  it('the card, not stored by the phone', async () => {
    fetchedAt(NOW);
    match({ kickoff: '2026-12-03T18:45:00Z' });
    const r = await phone();
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const body = r.json() as MatchesToday;
    expect(body).toMatchObject({ hidden: false, stale: false, updatedAt: '2026-12-03T12:00:00Z' });
    expect(body.matches[0]).toMatchObject({ kickoffLocal: '21:45', status: 'scheduled' });
  });

  it('without a provider (no token): manual matches, never stale', async () => {
    await app.close();
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, stream: { now: () => clock } });
    match({ kickoff: '2026-12-03T18:45:00Z' });
    expect((await phone()).json()).toMatchObject({ stale: false, updatedAt: null });
  });

  it('503 in maintenance, with the owner\'s message', async () => {
    db.prepare("INSERT INTO settings (key, value) VALUES ('maintenance.enabled', 'true'), ('maintenance.message', '\"صيانة\"')").run();
    await app.close();
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, stream: { now: () => clock, policy: () => ({ maintenance: true, maintenanceMessage: 'صيانة' }) as never } });
    const r = await phone();
    expect([r.statusCode, code(r), (r.json() as { error: { message: string } }).error.message]).toEqual([503, 'MAINTENANCE', 'صيانة']);
  });

  it('300 a minute per address, then 429 with Retry-After', async () => {
    const small = Fastify();
    let t = NOW * 1000;
    matchRoutes(small, { db, policy: () => ({ maintenance: false }) as never, providers: FD, now: () => t, limiter: new RateLimiter(2, { now: () => t }) });
    const get = (ip: string) => small.inject({ method: 'GET', url: '/api/matches/today', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip } });
    expect((await get('10.0.0.1')).statusCode).toBe(200);
    expect((await get('10.0.0.1')).statusCode).toBe(200);
    const r = await get('10.0.0.1');
    expect(r.statusCode).toBe(429);
    expect(r.headers['retry-after']).toBeDefined();
    expect((await get('10.0.0.2')).statusCode).toBe(200);
    t += 60_000;
    expect((await get('10.0.0.1')).statusCode).toBe(200);
    await small.close();
  });
});
