// T101 — The owner's matches page, its API (FR-403 to FR-405; contract 6.7): the day's matches,
// manual matches in Yemen time, the channel override and hiding, competitions, the Arabic
// dictionary, competition -> channel rules, "refresh now", and the switch that shows the card.

import type { LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { roundsAdmin } from '../../src/cards/predict.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { FOOTBALL_DATA_FREE, type AdminCompetition, type AdminMatch } from '../../src/matches/admin.js';
import { BUILTIN_NAMES, NameMap } from '../../src/matches/names.js';
import type { RunResult } from '../../src/matches/scheduler.js';
import { saveFetched } from '../../src/matches/store.js';

const s = (iso: string): number => Date.parse(iso) / 1000;
const NOW = s('2026-12-03T12:00:00Z'); // 15:00 in Yemen, 3 December
const PW = 'a-long-password-2026';
let db: Db;
let app: ReturnType<typeof buildApp>;
let cookie: string;
let refreshes: number;
const OK: RunResult = { asked: true, ok: true, saved: 3, kept: 0, removed: 0, skipped: 0, error: null };

async function start(refresh = true) {
  app = buildApp({
    db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => NOW * 1000 }, stream: { now: () => NOW * 1000 },
    matches: { providers: ['football-data'], ...(refresh ? { refresh: async () => (refreshes++, OK) } : {}) },
  });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
}
beforeEach(async () => {
  db = openDatabase(':memory:');
  migrate(db);
  setPassword(db, 'fares', PW, NOW * 1000);
  refreshes = 0;
  await start();
});
afterEach(async () => {
  await app.close();
  db.close();
});

type Method = 'GET' | 'PUT' | 'POST' | 'DELETE';
const admin = (method: Method, url: string, body?: unknown) =>
  app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) }, ...(body !== undefined ? { payload: body as object } : {}) });
const ok = async <T>(method: Method, url: string, body?: unknown, status = 200): Promise<T> => {
  const r = await admin(method, url, body);
  expect(r.statusCode, r.body).toBe(status);
  return (r.body ? r.json() : null) as T;
};
const details = (r: LightMyRequestResponse) => (r.json() as { error: { code: string; details: Record<string, string> } }).error.details;
const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;
const comp = (code: string): number => (db.prepare('SELECT id FROM competitions WHERE provider_code = ?').get(code) as { id: number }).id;
const channel = (name: string, visible = true): number =>
  Number(db.prepare("INSERT INTO channels (name, source_type, source, visible) VALUES (?, 'local', ?, ?)").run(name, `${name}.m3u8`, visible ? 1 : 0).lastInsertRowid);
const fetched = (id: string, kickoff: string, o: { code?: string; home?: string; away?: string } = {}): number =>
  Number(
    db
      .prepare("INSERT INTO matches (provider, provider_match_id, competition_id, home, away, kickoff_at, status) VALUES ('football-data', ?, ?, ?, ?, ?, 'scheduled')")
      .run(id, comp(o.code ?? 'CL'), o.home ?? 'Real Madrid', o.away ?? 'Man City', s(kickoff)).lastInsertRowid,
  );
const card = async () => (await app.inject({ method: 'GET', url: '/api/matches/today', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3' } })).json() as {
  hidden: boolean;
  updatedAt: string | null;
  matches: { id: number; home: string; away: string; competition: string; kickoffLocal: string; status: string; score: unknown; channelId: number | null }[];
};
const manual = (more: Record<string, unknown> = {}) => ({ competitionId: comp('roshn'), home: 'الهلال', away: 'النصر', day: '2026-12-03', time: '20:00', ...more });

describe('access', () => {
  it('only with a session, and changes only with X-Sa7-Admin', async () => {
    const anon = await app.inject({ method: 'GET', url: '/api/admin/matches', remoteAddress: '127.0.0.1' });
    expect(anon.statusCode).toBe(401);
    const noHeader = await app.inject({ method: 'POST', url: '/api/admin/matches', remoteAddress: '127.0.0.1', headers: { cookie }, payload: manual() });
    expect(noHeader.statusCode).toBe(403);
    const fromPhone = await app.inject({ method: 'GET', url: '/api/admin/competitions', remoteAddress: '127.0.0.1', headers: { cookie, 'x-real-ip': '10.9.67.3' } });
    expect(fromPhone.statusCode).toBe(403);
  });
});

describe('the day (GET /api/admin/matches)', () => {
  it('today in Yemen by default, every match as stored with what the card shows', async () => {
    const beIN = channel('beIN 1');
    db.prepare('INSERT INTO match_rules (competition_id, channel_id) VALUES (?, ?)').run(comp('CL'), beIN);
    db.prepare("INSERT INTO name_map (kind, source, name_ar) VALUES ('team', 'Real Madrid', 'الملكي')").run();
    const id = fetched('1', '2026-12-03T18:45:00Z');
    fetched('2', '2026-12-03T21:00:00Z'); // 00:00 on the 4th in Yemen
    const v = await ok<{ day: string; today: string; enabled: boolean; matches: AdminMatch[]; provider: { configured: boolean; competitions: number; requestsToday: number }; channels: unknown[]; competitions: AdminCompetition[] }>('GET', '/api/admin/matches');
    expect(v).toMatchObject({ day: '2026-12-03', today: '2026-12-03', enabled: false, provider: { configured: true, competitions: 4, requestsToday: 0 }, channels: [{ id: beIN, name: 'beIN 1', visible: true }] });
    expect(v.competitions.map((c) => c.providerCode)).toEqual(['CL', 'PL', 'PD', 'SA', 'roshn']);
    expect(v.matches).toEqual([
      {
        id, provider: 'football-data', manual: false, competitionId: comp('CL'), competition: 'دوري أبطال أوروبا', competitionEnabled: true,
        home: 'Real Madrid', away: 'Man City', homeAr: 'الملكي', awayAr: 'مانشستر سيتي', homeArFrom: 'admin', awayArFrom: 'builtin', kickoffAt: s('2026-12-03T18:45:00Z'), day: '2026-12-03', time: '21:45',
        status: 'scheduled', shownStatus: 'scheduled', homeScore: null, awayScore: null, hidden: false, channelOverrideId: null, ruleChannelId: beIN, channelId: beIN, updatedAt: expect.any(Number), ownResult: null,
      },
    ]);
    const next = await ok<{ matches: AdminMatch[] }>('GET', '/api/admin/matches?day=2026-12-04');
    expect(next.matches.map((m) => m.time)).toEqual(['00:00']);
    const bad = await admin('GET', '/api/admin/matches?day=3-12-2026');
    expect([bad.statusCode, details(bad)]).toEqual([422, { day: 'YYYY-MM-DD' }]);
  });

  it('without a token: not configured', async () => {
    await app.close();
    await start(false);
    expect((await ok<{ provider: { configured: boolean } }>('GET', '/api/admin/matches')).provider.configured).toBe(false);
    expect(await ok('POST', '/api/admin/matches/refresh')).toEqual({ configured: false, result: null });
  });

  it('"refresh now" is the scheduler\'s fetch', async () => {
    expect(await ok('POST', '/api/admin/matches/refresh')).toEqual({ configured: true, result: OK });
    expect(refreshes).toBe(1);
  });

  it('the switch: matches.enabled through the settings, and the card shows', async () => {
    fetched('1', '2026-12-03T18:45:00Z');
    expect((await card()).hidden).toBe(true);
    await ok('PUT', '/api/admin/settings', { changes: { 'matches.enabled': true } });
    expect((await ok<{ enabled: boolean }>('GET', '/api/admin/matches')).enabled).toBe(true);
    expect((await card()).matches).toHaveLength(1);
  });
});

describe('manual matches (FR-405)', () => {
  it('added in Yemen time; on the card with the rules of its competition', async () => {
    await ok('PUT', '/api/admin/settings', { changes: { 'matches.enabled': true } });
    const ssc = channel('SSC 1');
    db.prepare('INSERT INTO match_rules (competition_id, channel_id) VALUES (?, ?)').run(comp('roshn'), ssc);
    const m = await ok<AdminMatch>('POST', '/api/admin/matches', manual({ home: '  الهلال  ', time: '20:00' }), 201);
    expect(m).toMatchObject({ provider: 'manual', manual: true, home: 'الهلال', kickoffAt: s('2026-12-03T17:00:00Z'), day: '2026-12-03', time: '20:00', status: 'scheduled', channelId: ssc, homeAr: null });
    const c = await card();
    expect(c.matches).toEqual([{ id: m.id, competition: 'دوري روشن السعودي', home: 'الهلال', away: 'النصر', kickoff: '2026-12-03T17:00:00Z', kickoffLocal: '20:00', status: 'scheduled', score: null, channelId: ssc }]);
    expect(c.updatedAt).toBe('2026-12-03T12:00:00Z');
  });

  it('a match after midnight in Yemen belongs to the next Yemen day', async () => {
    const m = await ok<AdminMatch>('POST', '/api/admin/matches', manual({ day: '2026-12-04', time: '00:30' }), 201);
    expect(m.kickoffAt).toBe(s('2026-12-03T21:30:00Z'));
    expect((await ok<{ matches: AdminMatch[] }>('GET', '/api/admin/matches?day=2026-12-04')).matches.map((x) => x.id)).toEqual([m.id]);
  });

  it('every problem at once', async () => {
    const r = await admin('POST', '/api/admin/matches', { competitionId: 999, home: ' ', away: 'x'.repeat(61), day: '2026-02-30', time: '20:00', homeScore: 1, channelOverrideId: 77 });
    expect(r.statusCode).toBe(422);
    expect(details(r)).toEqual({ competitionId: 'no such competition', home: '1 to 60 characters', away: '1 to 60 characters', day: 'a Yemen date and time (YYYY-MM-DD, HH:MM)', homeScore: 'both scores or none', channelOverrideId: 'no such channel' });
    const same = await admin('POST', '/api/admin/matches', manual({ away: 'الهلال ' }));
    expect(details(same)).toEqual({ away: 'the same team twice' });
    const shape = await admin('POST', '/api/admin/matches', { ...manual(), status: 'half-time', extra: 1 });
    expect(Object.keys(details(shape)).sort()).toEqual(['body', 'status']); // an unknown field, and an unknown state
    expect(db.prepare('SELECT COUNT(*) AS n FROM matches').get()).toEqual({ n: 0 });
  });

  it('edited: a new time keeps its day, a result, a state; the card follows', async () => {
    await ok('PUT', '/api/admin/settings', { changes: { 'matches.enabled': true } });
    const m = await ok<AdminMatch>('POST', '/api/admin/matches', manual({ time: '14:00' }), 201);
    expect((await card()).matches[0]?.status).toBe('live'); // x6: 14:00, it is 15:00
    const e = await ok<AdminMatch>('PUT', `/api/admin/matches/${m.id}`, { time: '21:15' });
    expect([e.day, e.time, e.kickoffAt]).toEqual(['2026-12-03', '21:15', s('2026-12-03T18:15:00Z')]);
    await ok('PUT', `/api/admin/matches/${m.id}`, { time: '13:00', status: 'live', homeScore: 2, awayScore: 1 });
    expect((await card()).matches[0]).toMatchObject({ status: 'live', score: { home: 2, away: 1 } });
    const half = await admin('PUT', `/api/admin/matches/${m.id}`, { homeScore: null });
    expect(details(half)).toEqual({ homeScore: 'both scores or none' });
    await ok('PUT', `/api/admin/matches/${m.id}`, { status: 'postponed', homeScore: null, awayScore: null });
    expect((await card()).matches[0]).toMatchObject({ status: 'postponed', score: null });
  });

  it('the admin sees the state as stored and as the card shows it (x6); created hidden stays off the card', async () => {
    await ok('PUT', '/api/admin/settings', { changes: { 'matches.enabled': true } });
    const m = await ok<AdminMatch>('POST', '/api/admin/matches', manual({ time: '14:00' }), 201);
    expect([m.status, m.shownStatus]).toEqual(['scheduled', 'live']);
    await ok('POST', '/api/admin/matches', manual({ home: 'الاتحاد', away: 'الأهلي', hidden: true }), 201);
    expect((await card()).matches.map((x) => x.home)).toEqual(['الهلال']);
  });

  it('a new time alone keeps the Yemen day, after midnight too; an edit is the card\'s new "last update"', async () => {
    db.prepare("INSERT INTO matches (provider, provider_match_id, competition_id, home, away, kickoff_at, status, manual, updated_at) VALUES ('manual', 'm-old', ?, 'الهلال', 'النصر', ?, 'scheduled', 1, ?)").run(
      comp('roshn'), s('2026-12-03T21:30:00Z'), NOW - 86_400,
    ); // 00:30 on the 4th in Yemen
    const id = (db.prepare("SELECT id FROM matches WHERE provider_match_id = 'm-old'").get() as { id: number }).id;
    const e = await ok<AdminMatch>('PUT', `/api/admin/matches/${id}`, { time: '01:15' });
    expect([e.day, e.time, e.kickoffAt, e.updatedAt]).toEqual(['2026-12-04', '01:15', s('2026-12-03T22:15:00Z'), NOW]);
  });

  it('deleted; a fetched match is not (it would come back): hide it', async () => {
    const m = await ok<AdminMatch>('POST', '/api/admin/matches', manual(), 201);
    await ok('DELETE', `/api/admin/matches/${m.id}`, undefined, 204);
    expect((await admin('DELETE', `/api/admin/matches/${m.id}`)).statusCode).toBe(404);
    const f = fetched('1', '2026-12-03T18:00:00Z');
    const r = await admin('DELETE', `/api/admin/matches/${f}`);
    expect([r.statusCode, code(r)]).toEqual([409, 'CONFLICT']);
    expect((await admin('PUT', '/api/admin/matches/abc', {})).statusCode).toBe(404);
  });
});

describe('a fetched match: the channel and hiding only (FR-404)', () => {
  it('override, "no channel", back to the rule; hidden from the card', async () => {
    await ok('PUT', '/api/admin/settings', { changes: { 'matches.enabled': true } });
    const one = channel('beIN 1');
    const two = channel('beIN 2');
    db.prepare('INSERT INTO match_rules (competition_id, channel_id) VALUES (?, ?)').run(comp('CL'), one);
    const id = fetched('1', '2026-12-03T18:00:00Z');
    expect((await ok<AdminMatch>('PUT', `/api/admin/matches/${id}`, { channelOverrideId: two })).channelId).toBe(two);
    expect((await card()).matches[0]?.channelId).toBe(two);
    expect((await ok<AdminMatch>('PUT', `/api/admin/matches/${id}`, { channelOverrideId: 0 })).channelId).toBeNull();
    expect((await ok<AdminMatch>('PUT', `/api/admin/matches/${id}`, { channelOverrideId: null })).channelId).toBe(one);
    await ok('PUT', `/api/admin/matches/${id}`, { hidden: true });
    expect((await card()).matches).toEqual([]);
  });

  it('what the source gives cannot be changed here', async () => {
    const id = fetched('1', '2026-12-03T18:00:00Z');
    const r = await admin('PUT', `/api/admin/matches/${id}`, { home: 'X', time: '20:00', hidden: true, channelOverrideId: 55 });
    expect(details(r)).toEqual({ home: 'set by the source (football-data)', time: 'set by the source (football-data)', channelOverrideId: 'no such channel' });
    expect(db.prepare('SELECT home, hidden FROM matches').get()).toEqual({ home: 'Real Madrid', hidden: 0 });
  });
});

describe('competitions (FR-403)', () => {
  type List = { items: AdminCompetition[]; available: { code: string; name: string }[] };
  it('the free plan\'s others offered; one added comes with its Arabic name, once', async () => {
    const l = await ok<List>('GET', '/api/admin/competitions');
    expect(l.items.map((c) => [c.providerCode, c.nameAr, c.enabled])).toEqual([
      ['CL', 'دوري أبطال أوروبا', true], ['PL', 'الدوري الإنجليزي الممتاز', true], ['PD', 'الدوري الإسباني', true], ['SA', 'الدوري الإيطالي', true], ['roshn', null, true],
    ]);
    expect(l.available.map((c) => c.code)).toEqual(['BL1', 'FL1', 'DED', 'PPL', 'ELC', 'BSA', 'WC', 'EC']);
    const bl = await ok<AdminCompetition>('POST', '/api/admin/competitions', { provider: 'football-data', providerCode: 'BL1' }, 201);
    expect(bl).toMatchObject({ provider: 'football-data', providerCode: 'BL1', name: 'Bundesliga', nameAr: 'الدوري الألماني', enabled: true, sortOrder: 6 });
    expect(details(await admin('POST', '/api/admin/competitions', { provider: 'football-data', providerCode: 'BL1' }))).toEqual({ providerCode: 'already added' });
    expect(details(await admin('POST', '/api/admin/competitions', { provider: 'football-data', providerCode: 'MLS' }))).toEqual({ providerCode: expect.stringContaining('one of CL, PL') });
    // T128: its Arabic name is the built-in dictionary's, so nothing is written to the owner's
    expect(db.prepare("SELECT COUNT(*) AS n FROM name_map WHERE source = 'Bundesliga'").get()).toEqual({ n: 0 });
    // deleted and added again: the owner's own name for it is kept
    await ok('PUT', '/api/admin/name-map', { kind: 'competition', source: 'Bundesliga', nameAr: 'البوندسليغا' });
    await ok('DELETE', `/api/admin/competitions/${bl.id}`, undefined, 204);
    expect((await ok<AdminCompetition>('POST', '/api/admin/competitions', { provider: 'football-data', providerCode: 'BL1' }, 201)).nameAr).toBe('البوندسليغا');
    expect(db.prepare("SELECT name_ar FROM name_map WHERE source = 'Bundesliga'").all()).toEqual([{ name_ar: 'البوندسليغا' }]);
  });

  it('every competition of the free plan has its Arabic name in the built-in dictionary, the one offered (z2)', () => {
    const map = new NameMap([]);
    for (const c of FOOTBALL_DATA_FREE) expect(map.resolve('competition', c.name), c.code).toEqual({ nameAr: c.nameAr, origin: 'builtin' });
  });

  it('a manual one (the Arab cups), named in Arabic; the same name twice is refused', async () => {
    const c = await ok<AdminCompetition>('POST', '/api/admin/competitions', { provider: 'manual', name: '  كأس   الملك ' }, 201);
    expect(c).toMatchObject({ provider: 'manual', name: 'كأس الملك', enabled: true });
    expect(c.providerCode).toMatch(/^m-[0-9a-f]{8}$/);
    expect(details(await admin('POST', '/api/admin/competitions', { provider: 'manual', name: 'كأس الملك' }))).toEqual({ name: 'already added' });
    expect(details(await admin('POST', '/api/admin/competitions', { provider: 'manual', name: '' }))).toEqual({ name: '1 to 100 characters' });
    expect((await ok<AdminCompetition>('PUT', `/api/admin/competitions/${c.id}`, { name: 'كأس خادم الحرمين' })).name).toBe('كأس خادم الحرمين');
    expect(details(await admin('PUT', `/api/admin/competitions/${comp('CL')}`, { name: 'أبطال' }))).toEqual({ name: 'set by the source: give it an Arabic name in the dictionary' });
  });

  it('switched off: off the card and not fetched; order; deleted with its matches and rules', async () => {
    await ok('PUT', '/api/admin/settings', { changes: { 'matches.enabled': true } });
    fetched('1', '2026-12-03T18:00:00Z', { code: 'PL' });
    db.prepare('INSERT INTO match_rules (competition_id, channel_id) VALUES (?, ?)').run(comp('PL'), channel('beIN 1'));
    expect((await ok<AdminCompetition>('PUT', `/api/admin/competitions/${comp('PL')}`, { enabled: false })).enabled).toBe(false);
    expect((await card()).matches).toEqual([]);
    const ids = [comp('roshn'), comp('SA'), comp('PD'), comp('PL'), comp('CL')];
    expect((await ok<List>('PUT', '/api/admin/competitions/order', { ids })).items.map((c) => c.providerCode)).toEqual(['roshn', 'SA', 'PD', 'PL', 'CL']);
    expect(details(await admin('PUT', '/api/admin/competitions/order', { ids: ids.slice(1) }))).toEqual({ ids: 'every competition exactly once' });
    await ok('DELETE', `/api/admin/competitions/${comp('PL')}`, undefined, 204);
    expect(db.prepare('SELECT (SELECT COUNT(*) FROM matches) AS m, (SELECT COUNT(*) FROM match_rules) AS r').get()).toEqual({ m: 0, r: 0 });
  });
});

describe('the Arabic dictionary (FR-403, t7)', () => {
  type Names = {
    items: { id: number; kind: string; source: string; nameAr: string }[];
    missing: { team: string[]; competition: string[] };
    builtin: { kind: string; source: string; nameAr: string; original: string | null }[];
  };
  it('the names it misses: teams of the stored matches in another alphabet that no dictionary knows, and competitions', async () => {
    fetched('1', '2026-12-03T18:00:00Z', { home: 'Sa7 Rovers', away: 'Man City' }); // Man City: the built-in dictionary has it
    fetched('2', '2026-12-04T18:00:00Z', { home: 'sa7 rovers', away: 'Zed United' });
    await ok('POST', '/api/admin/matches', manual(), 201); // Arabic names need nothing
    await ok('POST', '/api/admin/competitions', { provider: 'manual', name: 'Sa7 Cup' }, 201);
    await ok('POST', '/api/admin/competitions', { provider: 'manual', name: 'Arab Cup' }, 201); // built in
    const n = await ok<Names>('GET', '/api/admin/name-map');
    expect(n.missing).toEqual({ team: ['Sa7 Rovers', 'Zed United'], competition: ['Sa7 Cup'] });
    const e = await ok<{ id: number }>('POST', '/api/admin/name-map', { kind: 'team', source: ' Zed  United ', nameAr: 'زد يونايتد' }, 201);
    expect(e).toEqual({ id: e.id, kind: 'team', source: 'Zed United', nameAr: 'زد يونايتد' });
    expect((await ok<Names>('GET', '/api/admin/name-map')).missing.team).toEqual(['Sa7 Rovers']);
    expect((await ok<{ matches: AdminMatch[] }>('GET', '/api/admin/matches?day=2026-12-04')).matches[0]).toMatchObject({ homeAr: null, homeArFrom: null, awayAr: 'زد يونايتد', awayArFrom: 'admin' });
  });

  it('a team whose short name is not known but whose long name is: not missing (T128)', async () => {
    const id = fetched('1', '2026-12-03T18:00:00Z', { home: 'Gunners', away: 'Citizens' });
    db.prepare("UPDATE matches SET home_full = 'Arsenal FC', away_full = 'Sa7 Citizens' WHERE id = ?").run(id);
    expect((await ok<Names>('GET', '/api/admin/name-map')).missing.team).toEqual(['Citizens']);
    expect((await ok<{ matches: AdminMatch[] }>('GET', '/api/admin/matches')).matches[0]).toMatchObject({ homeAr: 'أرسنال', homeArFrom: 'builtin', awayAr: null, awayArFrom: null });
    // a team with no name is not known yet, whatever a long name left beside it says
    db.prepare("UPDATE matches SET home = '', away = '  ', away_full = 'Chelsea FC' WHERE id = ?").run(id);
    expect((await ok<{ matches: AdminMatch[] }>('GET', '/api/admin/matches')).matches[0]).toMatchObject({ homeAr: null, homeArFrom: null, awayAr: null, awayArFrom: null });
    expect((await ok<Names>('GET', '/api/admin/name-map')).missing.team).toEqual([]);
  });

  describe('PUT /api/admin/name-map: the Arabic name of a source name from now on (T128, q-10.5)', () => {
    const day = async () => (await ok<{ matches: AdminMatch[] }>('GET', '/api/admin/matches')).matches;
    const rows = () => db.prepare("SELECT source, name_ar FROM name_map WHERE kind = 'team' ORDER BY id").all();

    it('a team no dictionary has: written, and every match of it is in Arabic at once, on the card too', async () => {
      await ok('PUT', '/api/admin/settings', { changes: { 'matches.enabled': true } });
      fetched('1', '2026-12-03T18:00:00Z', { home: 'Sa7 Rovers', away: 'Man City' });
      fetched('2', '2026-12-03T19:00:00Z', { home: 'Arsenal', away: 'SA7 ROVERS' });
      const e = await ok<{ id: number }>('PUT', '/api/admin/name-map', { kind: 'team', source: ' Sa7  Rovers ', nameAr: '  روفرز   صح ' });
      expect(e).toEqual({ id: e.id, kind: 'team', source: 'Sa7 Rovers', nameAr: 'روفرز صح' });
      expect((await day()).map((m) => [m.homeAr, m.homeArFrom, m.awayAr, m.awayArFrom])).toEqual([['روفرز صح', 'admin', 'مانشستر سيتي', 'builtin'], ['أرسنال', 'builtin', 'روفرز صح', 'admin']]);
      expect((await card()).matches.map((m) => [m.home, m.away])).toEqual([['روفرز صح', 'مانشستر سيتي'], ['أرسنال', 'روفرز صح']]);
      // a match of the same team fetched later needs nothing more
      fetched('3', '2026-12-03T20:00:00Z', { home: 'Sa7 Rovers', away: 'Inter' });
      expect((await card()).matches[2]).toMatchObject({ home: 'روفرز صح', away: 'إنتر ميلان' });
    });

    it('a built-in name the owner does not like: his own from now on, for every spelling; deleted, the built-in one is back', async () => {
      const id = fetched('1', '2026-12-03T18:00:00Z', { home: 'Man City', away: 'Bayern' });
      db.prepare("UPDATE matches SET home_full = 'Manchester City FC' WHERE id = ?").run(id);
      fetched('2', '2026-12-03T19:00:00Z', { home: 'Manchester City', away: 'Chelsea' });
      const e = await ok<{ id: number }>('PUT', '/api/admin/name-map', { kind: 'team', source: 'Man City', nameAr: 'السيتي' });
      expect((await day()).map((m) => [m.homeAr, m.homeArFrom])).toEqual([['السيتي', 'admin'], ['السيتي', 'admin']]);
      const b = (await ok<Names>('GET', '/api/admin/name-map')).builtin;
      expect(b.find((x) => x.source === 'Manchester City')).toEqual({ kind: 'team', source: 'Manchester City', nameAr: 'السيتي', original: 'مانشستر سيتي' });
      expect(b.find((x) => x.source === 'Chelsea')).toEqual({ kind: 'team', source: 'Chelsea', nameAr: 'تشيلسي', original: null });
      await ok('DELETE', `/api/admin/name-map/${e.id}`, undefined, 204);
      expect((await day()).map((m) => [m.homeAr, m.homeArFrom])).toEqual([['مانشستر سيتي', 'builtin'], ['مانشستر سيتي', 'builtin']]);
    });

    it('said again for the same name (another case or spacing): the entry is changed, never a second one', async () => {
      const a = await ok<{ id: number }>('PUT', '/api/admin/name-map', { kind: 'team', source: 'Sa7 Rovers', nameAr: 'روفرز' });
      const b = await ok<{ id: number }>('PUT', '/api/admin/name-map', { kind: 'team', source: 'SA7  rovers', nameAr: 'روفرز صح' });
      expect(b).toEqual({ id: a.id, kind: 'team', source: 'Sa7 Rovers', nameAr: 'روفرز صح' });
      expect(rows()).toEqual([{ source: 'Sa7 Rovers', name_ar: 'روفرز صح' }]);
      // a competition of the same name is another entry
      await ok('PUT', '/api/admin/name-map', { kind: 'competition', source: 'Sa7 Rovers', nameAr: 'كأس' });
      expect(rows()).toEqual([{ source: 'Sa7 Rovers', name_ar: 'روفرز صح' }]);
      expect(db.prepare("SELECT COUNT(*) AS n FROM name_map WHERE kind = 'competition' AND source = 'Sa7 Rovers'").get()).toEqual({ n: 1 });
    });

    it('of two names of the owner for one built-in team, each holds for its own spelling and the newer for the rest', async () => {
      fetched('1', '2026-12-03T18:00:00Z', { home: 'Man City', away: 'Manchester City' });
      fetched('2', '2026-12-03T19:00:00Z', { home: 'Manchester City FC', away: 'Chelsea' });
      await ok('PUT', '/api/admin/name-map', { kind: 'team', source: 'Man City', nameAr: 'السيتي' });
      await ok('PUT', '/api/admin/name-map', { kind: 'team', source: 'Manchester City', nameAr: 'مان سيتي' });
      expect((await day()).map((m) => [m.homeAr, m.awayAr])).toEqual([['السيتي', 'مان سيتي'], ['مان سيتي', 'تشيلسي']]);
    });

    it('every problem at once; nothing written; only with X-Sa7-Admin', async () => {
      const bad = await admin('PUT', '/api/admin/name-map', { kind: 'team', source: ' ', nameAr: '' });
      expect([bad.statusCode, details(bad)]).toEqual([422, { source: '1 to 100 characters', nameAr: '1 to 100 characters' }]);
      expect(details(await admin('PUT', '/api/admin/name-map', { kind: 'team', source: 'x'.repeat(101), nameAr: 'ع'.repeat(101) }))).toEqual({ source: '1 to 100 characters', nameAr: '1 to 100 characters' });
      expect((await admin('PUT', '/api/admin/name-map', { kind: 'player', source: 'a', nameAr: 'b' })).statusCode).toBe(422);
      expect((await admin('PUT', '/api/admin/name-map', { kind: 'team', source: 'a', nameAr: 'b', id: 1 })).statusCode).toBe(422);
      await ok('PUT', '/api/admin/name-map', { kind: 'team', source: 'x'.repeat(100), nameAr: 'ع'.repeat(100) });
      expect(rows()).toHaveLength(1);
      const noHeader = await app.inject({ method: 'PUT', url: '/api/admin/name-map', remoteAddress: '127.0.0.1', headers: { cookie }, payload: { kind: 'team', source: 'a', nameAr: 'b' } });
      expect(noHeader.statusCode).toBe(403);
      expect(rows()).toHaveLength(1);
    });
  });

  it('the built-in dictionary is listed as it shows now: teams first, each with its first spelling', async () => {
    const b = (await ok<Names>('GET', '/api/admin/name-map')).builtin;
    expect(b.length).toBe(BUILTIN_NAMES.length);
    expect(b[0]).toEqual({ kind: 'team', source: 'Arsenal', nameAr: 'أرسنال', original: null });
    expect(b.findIndex((x) => x.kind === 'competition')).toBe(b.filter((x) => x.kind === 'team').length);
    // the four competitions the migration wrote for the owner say what the built-in dictionary says
    expect(b.filter((x) => x.kind === 'competition' && x.original !== null)).toEqual([]);
    expect(b.find((x) => x.source === 'UEFA Champions League')).toEqual({ kind: 'competition', source: 'UEFA Champions League', nameAr: 'دوري أبطال أوروبا', original: null });
  });

  it('the same name in another case or spacing is refused; a team and a competition may share one', async () => {
    await ok('POST', '/api/admin/name-map', { kind: 'team', source: 'Club Atlético de Madrid', nameAr: 'أتلتيكو مدريد' }, 201);
    const dup = await admin('POST', '/api/admin/name-map', { kind: 'team', source: 'CLUB ATLÉTICO  DE MADRID', nameAr: 'x' });
    expect([dup.statusCode, details(dup)]).toEqual([422, { source: 'already in the dictionary' }]);
    await ok('POST', '/api/admin/name-map', { kind: 'competition', source: 'Club Atlético de Madrid', nameAr: 'y' }, 201);
    expect(details(await admin('POST', '/api/admin/name-map', { kind: 'team', source: '', nameAr: '' }))).toEqual({ source: '1 to 100 characters', nameAr: '1 to 100 characters' });
  });

  it('edited and deleted', async () => {
    const a = await ok<{ id: number }>('POST', '/api/admin/name-map', { kind: 'team', source: 'Inter', nameAr: 'انتر' }, 201);
    const b = await ok<{ id: number }>('POST', '/api/admin/name-map', { kind: 'team', source: 'Milan', nameAr: 'ميلان' }, 201);
    expect(await ok('PUT', `/api/admin/name-map/${a.id}`, { nameAr: 'إنتر ميلان' })).toEqual({ id: a.id, kind: 'team', source: 'Inter', nameAr: 'إنتر ميلان' });
    expect(details(await admin('PUT', `/api/admin/name-map/${b.id}`, { source: 'INTER' }))).toEqual({ source: 'already in the dictionary' });
    expect(await ok('PUT', `/api/admin/name-map/${a.id}`, { source: 'inter' })).toMatchObject({ source: 'inter' }); // itself
    await ok('DELETE', `/api/admin/name-map/${a.id}`, undefined, 204);
    expect((await admin('DELETE', `/api/admin/name-map/${a.id}`)).statusCode).toBe(404);
    expect((await ok<Names>('GET', '/api/admin/name-map')).items.filter((i) => i.kind === 'team').map((i) => i.source)).toEqual(['Milan']);
  });
});

describe('competition -> channel rules (FR-404)', () => {
  it('added, every problem at once, no duplicate; priority and switching change the card at once', async () => {
    await ok('PUT', '/api/admin/settings', { changes: { 'matches.enabled': true } });
    const one = channel('beIN 1');
    const two = channel('beIN 2');
    fetched('1', '2026-12-03T18:00:00Z');
    const bad = await admin('POST', '/api/admin/match-rules', { competitionId: 999, channelId: 999 });
    expect(details(bad)).toEqual({ competitionId: 'no such competition', channelId: 'no such channel' });
    const r1 = await ok<{ id: number }>('POST', '/api/admin/match-rules', { competitionId: comp('CL'), channelId: one }, 201);
    expect(r1).toEqual({ id: r1.id, competitionId: comp('CL'), channelId: one, priority: 0, active: true });
    expect(details(await admin('POST', '/api/admin/match-rules', { competitionId: comp('CL'), channelId: one, priority: 3 }))).toEqual({ channelId: 'this rule exists' });
    const r2 = await ok<{ id: number }>('POST', '/api/admin/match-rules', { competitionId: comp('CL'), channelId: two, priority: -1 }, 201);
    expect((await card()).matches[0]?.channelId).toBe(one);
    await ok('PUT', `/api/admin/match-rules/${r2.id}`, { priority: 5 });
    expect((await card()).matches[0]?.channelId).toBe(two);
    await ok('PUT', `/api/admin/match-rules/${r2.id}`, { active: false });
    expect((await card()).matches[0]?.channelId).toBe(one);
    expect(details(await admin('PUT', `/api/admin/match-rules/${r2.id}`, { channelId: one }))).toEqual({ channelId: 'this rule exists' });
    expect(details(await admin('PUT', `/api/admin/match-rules/${r2.id}`, { priority: 101 }))).toHaveProperty('priority');
    // by competition, then the highest priority first
    expect((await ok<{ items: { id: number }[] }>('GET', '/api/admin/match-rules')).items.map((r) => r.id)).toEqual([r2.id, r1.id]);
    await ok('DELETE', `/api/admin/match-rules/${r1.id}`, undefined, 204);
    expect((await card()).matches[0]?.channelId).toBeNull();
    expect((await admin('DELETE', `/api/admin/match-rules/${r1.id}`)).statusCode).toBe(404);
  });
});

describe("the owner's result of a match the source does not finish (T140, ق-16.4, ق-16.11)", () => {
  const PATH = (id: number) => `/api/admin/matches/${id}/result`;
  const req = { codes: ['CL'], dateFrom: '2026-12-01', dateTo: '2026-12-10' };
  type Given = { status: 'scheduled' | 'live' | 'finished' | 'postponed' | 'cancelled'; score?: [number, number]; updatedAt?: number; kickoff?: string };
  const source = (g: Given, after = 60) =>
    saveFetched(db, 'football-data', req, {
      matches: [{ providerMatchId: 'f1', competitionCode: 'CL', home: 'Real Madrid', away: 'Man City', kickoffAt: s(g.kickoff ?? '2026-12-03T08:00:00Z'), status: g.status, homeScore: g.score?.[0] ?? null, awayScore: g.score?.[1] ?? null, ...(g.updatedAt ? { updatedAt: g.updatedAt } : {}) }],
      skipped: 0, reasons: [],
    }, NOW + after);
  const late = () => fetched('f1', '2026-12-03T08:00:00Z'); // 11:00 in Yemen, four hours ago
  const day = () => ok<{ matches: AdminMatch[]; attention: AdminMatch[]; provider: { last: unknown } }>('GET', '/api/admin/matches');
  const alerts = async () => (await ok<{ alerts: { matches: number } }>('GET', '/api/admin/me')).alerts.matches;
  beforeEach(() => void db.prepare("INSERT INTO settings (key, value) VALUES ('matches.enabled', 'true')").run());

  it('waits on the card and in the panel; his result ends it, and no fetch changes it', async () => {
    const id = late();
    expect((await card()).matches).toMatchObject([{ id, status: 'awaiting', score: null }]);
    expect(await alerts()).toBe(1);
    expect((await day()).attention).toMatchObject([{ id, shownStatus: 'awaiting', ownResult: null }]);
    expect(await ok('PUT', PATH(id), { home: 3, away: 0 })).toMatchObject({ status: 'finished', shownStatus: 'finished', homeScore: 3, awayScore: 0, ownResult: { status: 'scheduled', homeScore: null, awayScore: null, differs: false } });
    expect(await alerts()).toBe(0);
    const held = { id, status: 'finished', score: { home: 3, away: 0 } };
    for (const g of [{ status: 'scheduled' }, { status: 'live', score: [1, 0] }, { status: 'scheduled' }, { status: 'finished', score: [3, 0] }] as Given[]) {
      source(g);
      expect((await card()).matches, JSON.stringify(g)).toMatchObject([held]);
      expect(await alerts(), JSON.stringify(g)).toBe(0); // the same result, or none: nothing to say
    }
  });

  it('another result from the source: an alert, not a change; kept, it is quiet until the source says something new', async () => {
    const id = late();
    await ok('PUT', PATH(id), { home: 3, away: 0 });
    source({ status: 'finished', score: [3, 1], updatedAt: NOW - 600 });
    expect((await card()).matches).toMatchObject([{ status: 'finished', score: { home: 3, away: 0 } }]);
    expect(await alerts()).toBe(1);
    expect((await day()).attention).toMatchObject([{ id, homeScore: 3, awayScore: 0, ownResult: { status: 'finished', homeScore: 3, awayScore: 1, differs: true } }]);
    // an old copy after it changes nothing: the alert stays
    expect(source({ status: 'scheduled', updatedAt: NOW - 40_000 })).toMatchObject({ kept: 1 });
    expect(await alerts()).toBe(1);
    // "keep mine"
    expect(await ok('PUT', PATH(id), { home: 3, away: 0 })).toMatchObject({ homeScore: 3, awayScore: 0, ownResult: { homeScore: 3, awayScore: 1, differs: false } });
    source({ status: 'finished', score: [3, 1], updatedAt: NOW - 300 });
    expect(await alerts()).toBe(0);
    source({ status: 'finished', score: [4, 1], updatedAt: NOW - 200 });
    expect(await alerts()).toBe(1);
    // "take the source's"
    expect(await ok('DELETE', PATH(id))).toMatchObject({ status: 'finished', homeScore: 4, awayScore: 1, ownResult: null });
    expect(await alerts()).toBe(0);
    source({ status: 'finished', score: [4, 2], updatedAt: NOW - 100 });
    expect((await card()).matches).toMatchObject([{ score: { home: 4, away: 2 } }]);
  });

  it('postponed or cancelled by the source after his result: an alert too', async () => {
    const id = late();
    await ok('PUT', PATH(id), { home: 1, away: 1 });
    for (const status of ['postponed', 'cancelled'] as const) {
      source({ status });
      expect((await day()).attention).toMatchObject([{ id, status: 'finished', ownResult: { status, differs: true } }]);
      await ok('PUT', PATH(id), { home: 1, away: 1 });
    }
  });

  it('changed by him; taken off before the source said anything: it waits again', async () => {
    const id = late();
    await ok('PUT', PATH(id), { home: 1, away: 1 });
    expect(await ok('PUT', PATH(id), { home: 2, away: 1 })).toMatchObject({ homeScore: 2, ownResult: { status: 'scheduled' } });
    expect(await ok('DELETE', PATH(id))).toMatchObject({ status: 'scheduled', shownStatus: 'awaiting', homeScore: null, awayScore: null, ownResult: null });
  });

  it('a result the source gave half of (still "playing") goes beside his, and comes back', async () => {
    const id = late();
    source({ status: 'live', score: [1, 0] });
    expect(await ok('PUT', PATH(id), { home: 2, away: 0 })).toMatchObject({ ownResult: { status: 'live', homeScore: 1, awayScore: 0 } });
    expect(await ok('DELETE', PATH(id))).toMatchObject({ status: 'live', homeScore: 1, awayScore: 0, shownStatus: 'awaiting' });
  });

  it('refused: a match that does not wait, a manual one, a wrong body, no result to take off, no such match, no session', async () => {
    const soon = fetched('f2', '2026-12-03T09:00:01Z'); // a second less than three hours ago
    expect(code(await admin('PUT', PATH(soon), { home: 1, away: 0 }))).toBe('CONFLICT');
    const own = await ok<AdminMatch>('POST', '/api/admin/matches', manual({ time: '08:00', status: 'live' }), 201);
    expect(code(await admin('PUT', PATH(own.id), { home: 1, away: 0 }))).toBe('CONFLICT');
    expect((await day()).attention.map((m) => m.id)).toEqual([own.id]); // but it waits for him: "تعديل"
    const id = late();
    expect(code(await admin('DELETE', PATH(id)))).toBe('CONFLICT');
    for (const body of [{}, { home: 1 }, { home: -1, away: 0 }, { home: 1.5, away: 0 }, { home: 100, away: 0 }, { home: 1, away: 0, status: 'live' }]) expect((await admin('PUT', PATH(id), body)).statusCode, JSON.stringify(body)).toBe(422);
    expect((await admin('PUT', PATH(999), { home: 1, away: 0 })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PUT', url: PATH(id), remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { home: 1, away: 0 } })).statusCode).toBe(401);
    expect(db.prepare('SELECT COUNT(*) AS n FROM matches WHERE result_by_admin = 1').get()).toEqual({ n: 0 });
  });

  it('hidden, or of a competition switched off: nobody is called; a match not due is not either', async () => {
    const id = late();
    fetched('f3', '2026-12-03T20:00:00Z');
    expect(await alerts()).toBe(1);
    await ok('PUT', `/api/admin/matches/${id}`, { hidden: true });
    expect(await alerts()).toBe(0);
    await ok('PUT', `/api/admin/matches/${id}`, { hidden: false });
    db.prepare("UPDATE competitions SET enabled = 0 WHERE provider_code = 'CL'").run();
    expect(await alerts()).toBe(0);
  });

  it('the last fetch beside "last good fetch" (ق-16.5)', async () => {
    expect((await day()).provider.last).toBeNull();
    source({ status: 'live', score: [0, 0] });
    expect((await day()).provider.last).toEqual({ saved: 1, kept: 0, skipped: 0, notes: [] });
  });

  it('his result is the one "التوقعات" offers to approve', async () => {
    const id = late();
    db.prepare("INSERT INTO prediction_rounds (provider, provider_match_id, competition, home, away, kickoff_at, kind, status, winners, created_at) VALUES ('football-data', 'f1', 'c', 'h', 'a', ?, 'outcome', 'open', 1, 1)").run(s('2026-12-03T08:00:00Z'));
    const result = () => roundsAdmin(db, NOW).rounds[0]?.sourceResult;
    expect(result()).toBeNull();
    await ok('PUT', PATH(id), { home: 3, away: 0 });
    expect(result()).toEqual({ home: 3, away: 0 });
  });
});
