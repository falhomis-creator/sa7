// T100 — Fetching the matches (FR-402, FR-406, R10): football-data.org's answer read, and the
// scheduler (15 minutes, 5 during a match, one fetch at a time, failures leave the card as it was).
// No network: football-data is a fake fetch here; the real one waits for the owner's token (T014).

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { roundsAdmin } from '../../src/cards/predict.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { FootballDataProvider, toMatch } from '../../src/matches/providers/footballData.js';
import { ProviderError, type FetchRequest, type FetchResult, type MatchProvider } from '../../src/matches/providers/types.js';
import { FAST_MS, fetchRange, FIRST_MS, MatchScheduler, NORMAL_MS, pollFast } from '../../src/matches/scheduler.js';
import { lastFetch, matchesToday, NOTES_MAX, providerState, saveFetched } from '../../src/matches/store.js';

const s = (iso: string): number => Date.parse(iso) / 1000;
const NOW = s('2026-12-03T12:00:00Z'); // 15:00 in Yemen

/** One match as football-data.org v4 writes it (docs: match resource). */
const fd = (o: Record<string, unknown> = {}) => ({
  id: 537_001,
  utcDate: '2026-12-03T20:00:00Z',
  status: 'TIMED',
  competition: { id: 2001, name: 'UEFA Champions League', code: 'CL' },
  homeTeam: { id: 86, name: 'Real Madrid CF', shortName: 'Real Madrid', tla: 'RMA' },
  awayTeam: { id: 65, name: 'Manchester City FC', shortName: 'Man City', tla: 'MCI' },
  score: { winner: null, duration: 'REGULAR', fullTime: { home: null, away: null }, halfTime: { home: null, away: null } },
  ...o,
});

describe('toMatch: one entry of football-data.org', () => {
  it('a match to come: short names, the long ones beside them, kickoff in seconds, no score', () => {
    expect(toMatch(fd())).toEqual({
      providerMatchId: '537001', competitionCode: 'CL', home: 'Real Madrid', away: 'Man City', homeFull: 'Real Madrid CF', awayFull: 'Manchester City FC',
      kickoffAt: s('2026-12-03T20:00:00Z'), status: 'scheduled', homeScore: null, awayScore: null,
    });
  });
  it('no long name where it says nothing more than the short one, or there is none (T128)', () => {
    const same = toMatch(fd({ homeTeam: { name: ' Chelsea ', shortName: 'Chelsea' }, awayTeam: { name: null, shortName: 'Arsenal' } }));
    expect(same).toMatchObject({ home: 'Chelsea', away: 'Arsenal' });
    expect(same).not.toHaveProperty('homeFull');
    expect(same).not.toHaveProperty('awayFull');
    // the long name is the only one: it is the name, not a second one
    const only = toMatch(fd({ homeTeam: { name: 'Al Hilal SFC', shortName: null }, awayTeam: { name: '  ', shortName: null } }));
    expect(only).toMatchObject({ home: 'Al Hilal SFC', away: '' });
    expect(only).not.toHaveProperty('homeFull');
    expect(only).not.toHaveProperty('awayFull');
    // a short name left empty is no short name: the long one is the name
    const empty = toMatch(fd({ homeTeam: { name: 'Al Hilal SFC', shortName: '  ' }, awayTeam: { name: ' Arsenal FC ', shortName: ' Arsenal ' } }));
    expect(empty).toMatchObject({ home: 'Al Hilal SFC', away: 'Arsenal', awayFull: 'Arsenal FC' });
    expect(empty).not.toHaveProperty('homeFull');
  });
  it('the full name where there is no short one, and "" for a team not known yet', () => {
    const m = toMatch(fd({ homeTeam: { name: 'Al Hilal SFC', shortName: null }, awayTeam: { id: null, name: null, shortName: null } }));
    expect(m).toMatchObject({ home: 'Al Hilal SFC', away: '' });
    expect(toMatch(fd({ awayTeam: null }))).toMatchObject({ away: '' });
  });
  it("every state of the source becomes one of the card's", () => {
    const st = (status: string) => (toMatch(fd({ status })) as { status: string }).status;
    expect(['SCHEDULED', 'TIMED'].map(st)).toEqual(['scheduled', 'scheduled']);
    expect(['IN_PLAY', 'PAUSED', 'EXTRA_TIME', 'PENALTY_SHOOTOUT', 'LIVE'].map(st)).toEqual(Array(5).fill('live'));
    expect(['FINISHED', 'AWARDED'].map(st)).toEqual(['finished', 'finished']);
    expect(['POSTPONED', 'SUSPENDED'].map(st)).toEqual(['postponed', 'postponed']);
    expect(st('CANCELLED')).toBe('cancelled');
  });
  it('the running score while it plays, the final one after', () => {
    expect(toMatch(fd({ status: 'IN_PLAY', score: { fullTime: { home: 1, away: 0 } } }))).toMatchObject({ homeScore: 1, awayScore: 0 });
    expect(toMatch(fd({ status: 'FINISHED', score: { fullTime: { home: 2, away: 2 } } }))).toMatchObject({ homeScore: 2, awayScore: 2 });
    // a score the source sends before kickoff or for a postponed match is not shown
    expect(toMatch(fd({ status: 'POSTPONED', score: { fullTime: { home: 0, away: 0 } } }))).toMatchObject({ homeScore: null, awayScore: null });
  });
  it('after a shootout: the goals of the match, not the penalties (fullTime counts them)', () => {
    const shootout = { duration: 'PENALTY_SHOOTOUT', fullTime: { home: 7, away: 6 }, regularTime: { home: 1, away: 1 }, extraTime: { home: 0, away: 0 }, penalties: { home: 6, away: 5 } };
    expect(toMatch(fd({ status: 'FINISHED', score: shootout }))).toMatchObject({ homeScore: 1, awayScore: 1 });
    // the docs' own example still writes homeTeam/awayTeam
    const old = { fullTime: { homeTeam: 7, awayTeam: 6 }, penalties: { homeTeam: 6, awayTeam: 5 } };
    expect(toMatch(fd({ status: 'FINISHED', score: old }))).toMatchObject({ homeScore: 1, awayScore: 1 });
  });
  it('leaves out, with a reason: a time without a zone (t1), an unknown state, a broken entry', () => {
    expect(toMatch(fd({ utcDate: '2026-12-03T20:00:00' }))).toBe('match 537001 (CL, Real Madrid - Man City, 2026-12-03T20:00:00): time without a zone or not a date');
    // ق-16.7: the match can be found by its line, and the state is as it came (a date has been seen there)
    expect(toMatch(fd({ status: '2026-12-09 19:00:00Z' }))).toBe('match 537001 (CL, Real Madrid - Man City, 2026-12-03T20:00:00Z): unknown status "2026-12-09 19:00:00Z"');
    expect(toMatch(fd({ status: 'X'.repeat(60), homeTeam: null }))).toBe(`match 537001 (CL, ? - Man City, 2026-12-03T20:00:00Z): unknown status "${'X'.repeat(40)}"`);
    expect(toMatch({ id: 'x' })).toBe('match ?: unexpected shape (id)');
    expect(toMatch(null)).toBe('match ?: unexpected shape (not an object)');
    expect(toMatch(fd({ competition: {} }))).toBe('match 537001: unexpected shape (competition.code)');
  });
  it("the source's lastUpdated, in seconds, where it gives a good one (ق-16.8)", () => {
    expect(toMatch(fd({ lastUpdated: '2026-12-03T00:21:02Z' }))).toMatchObject({ updatedAt: s('2026-12-03T00:21:02Z') });
    for (const lastUpdated of [null, undefined, '', '2026-12-03T00:21:02']) expect(toMatch(fd({ lastUpdated }))).not.toHaveProperty('updatedAt');
  });
});

describe('FootballDataProvider: the request and its failures', () => {
  const req: FetchRequest = { codes: ['CL', 'PL'], dateFrom: '2026-12-02', dateTo: '2026-12-03' };
  const answer = (status: number, body: unknown) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('one request, the token in its header only, every competition and day in it', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    const p = new FootballDataProvider({
      token: 'abcdef1234567890',
      fetch: async (url, init) => {
        calls.push({ url: String(url), headers: init?.headers as Record<string, string> });
        return answer(200, { filters: {}, resultSet: { count: 2 }, matches: [fd(), fd({ id: 2, status: 'ABANDONED' })] });
      },
    });
    const r = await p.fetchMatches(req);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe('https://api.football-data.org/v4/matches?competitions=CL%2CPL&dateFrom=2026-12-02&dateTo=2026-12-03');
    expect(calls[0]?.headers['X-Auth-Token']).toBe('abcdef1234567890');
    expect(r).toMatchObject({ skipped: 1, reasons: ['match 2 (CL, Real Madrid - Man City, 2026-12-03T20:00:00Z): unknown status "ABANDONED"'], skippedIds: ['2'] });
    expect(r.matches.map((m) => m.providerMatchId)).toEqual(['537001']);
  });

  it('says why it failed, without the token or the answer body', async () => {
    const fail = async (f: typeof fetch) => {
      try {
        await new FootballDataProvider({ token: 'abcdef1234567890', fetch: f, timeoutMs: 50 }).fetchMatches(req);
        return 'no error';
      } catch (e) {
        expect(e).toBeInstanceOf(ProviderError);
        return (e as Error).message;
      }
    };
    expect(await fail(async () => answer(403, { message: 'The resource you are looking for is restricted.' }))).toBe('HTTP 403: token refused, or a competition not in the plan');
    expect(await fail(async () => answer(429, { message: 'You reached your request limit.' }))).toBe('HTTP 429: too many requests');
    expect(await fail(async () => answer(502, 'bad gateway'))).toBe('HTTP 502');
    expect(await fail(async () => answer(200, '<html>portal login</html>'))).toBe('the answer is not JSON');
    expect(await fail(async () => answer(200, { errors: [] }))).toBe('the answer has no matches list');
    expect(await fail(async () => Promise.reject(new TypeError('fetch failed')))).toBe('no connection to football-data.org');
    const hang: typeof fetch = (_u, init) => new Promise((_r, rej) => init?.signal?.addEventListener('abort', () => rej(init.signal?.reason)));
    expect(await fail(hang)).toBe('no answer (timeout)');
  });
});

describe('pollFast and fetchRange', () => {
  const at = (kickoff: string, status: 'scheduled' | 'live' | 'finished' = 'scheduled') => ({ kickoffAt: s(kickoff), status });
  it('5 minutes from just before a kickoff, while it plays, and not for long after', () => {
    expect(pollFast([], NOW)).toBe(false);
    expect(pollFast([at('2026-12-03T12:06:00Z')], NOW)).toBe(false); // in 6 minutes
    expect(pollFast([at('2026-12-03T12:05:00Z')], NOW)).toBe(true); // in 5
    expect(pollFast([at('2026-12-03T11:00:00Z', 'live')], NOW)).toBe(true);
    expect(pollFast([at('2026-12-03T11:00:00Z')], NOW)).toBe(true); // should have started: the source is late
    expect(pollFast([at('2026-12-03T11:00:00Z', 'finished')], NOW)).toBe(false);
    expect(pollFast([at('2026-12-03T08:00:00Z', 'live')], NOW)).toBe(false); // 4 hours: the source forgot it
  });
  it('asks from yesterday to the seventh day, in Yemen days; dateTo is the date after the last (ق-16.1)', () => {
    expect(fetchRange(NOW)).toEqual({ dateFrom: '2026-12-01', dateTo: '2026-12-10' });
    expect(fetchRange(s('2026-12-02T21:00:00Z'))).toEqual({ dateFrom: '2026-12-01', dateTo: '2026-12-10' }); // 00:00 on the 3rd in Yemen
    expect(fetchRange(s('2026-12-03T20:59:59Z'))).toEqual({ dateFrom: '2026-12-01', dateTo: '2026-12-10' }); // its last second
    expect(fetchRange(s('2026-12-03T21:00:00Z'))).toEqual({ dateFrom: '2026-12-02', dateTo: '2026-12-11' }); // 00:00 on the 4th
    expect(fetchRange(s('2026-12-29T12:00:00Z'))).toEqual({ dateFrom: '2026-12-27', dateTo: '2027-01-05' }); // over the new year
  });
});

describe('MatchScheduler', () => {
  let db: Db;
  let clock: number;
  let calls: FetchRequest[];
  let next: () => Promise<FetchResult>;
  const provider: MatchProvider = {
    id: 'football-data',
    fetchMatches: async (r) => {
      calls.push(r);
      return next();
    },
  };
  const one = (id: string, kickoff: string, status: 'scheduled' | 'live' = 'scheduled'): FetchResult['matches'][number] => ({
    providerMatchId: id, competitionCode: 'CL', home: 'Real Madrid', away: 'Man City', kickoffAt: s(kickoff), status, homeScore: null, awayScore: null,
  });
  const lines: string[] = [];
  const log = { info: (m: string) => lines.push(`info ${m}`), warn: (m: string) => lines.push(`warn ${m}`) };

  beforeEach(() => {
    db = openDatabase(':memory:');
    migrate(db);
    clock = NOW * 1000;
    calls = [];
    lines.length = 0;
    next = async () => ({ matches: [one('1', '2026-12-03T20:00:00Z')], skipped: 0, reasons: [] });
  });
  afterEach(() => {
    vi.useRealTimers();
    db.close();
  });
  const make = () => new MatchScheduler({ db, provider, now: () => clock, log });

  it('asks for the enabled competitions in the owner\'s order, from yesterday to the seventh day, and saves', async () => {
    db.prepare("UPDATE competitions SET enabled = 0 WHERE provider_code = 'PD'").run();
    const r = await make().refresh();
    expect(calls).toEqual([{ codes: ['CL', 'PL', 'SA'], dateFrom: '2026-12-01', dateTo: '2026-12-10' }]);
    expect(r).toEqual({ asked: true, ok: true, saved: 1, kept: 0, removed: 0, skipped: 0, error: null });
    expect(providerState(db, 'football-data', NOW)).toEqual({ lastOkAt: NOW, lastError: null, lastErrorAt: null, requestsToday: 1 });
  });

  it('the week reaches "التوقعات", and yesterday\'s late result is taken: the source leaves dateTo out (ق-16.1)', async () => {
    const at = (iso: string) => s(iso);
    const all = [
      { ...one('yesterday', '2026-12-01T21:00:00Z'), status: 'finished' as const, homeScore: 2, awayScore: 0 }, // 00:00 on the 2nd in Yemen
      one('today', '2026-12-03T20:00:00Z'),
      one('fifth', '2026-12-07T12:30:00Z'),
      one('last', '2026-12-09T20:59:00Z'), // 23:59 on the seventh day
      one('after', '2026-12-10T17:00:00Z'),
    ];
    next = async () => {
      const r = calls.at(-1) as FetchRequest;
      const from = at(`${r.dateFrom}T00:00:00Z`);
      const to = at(`${r.dateTo}T00:00:00Z`);
      return { matches: all.filter((m) => m.kickoffAt >= from && m.kickoffAt < to), skipped: 0, reasons: [] };
    };
    db.prepare("INSERT INTO matches (provider, provider_match_id, competition_id, home, away, kickoff_at, status) SELECT 'football-data', 'yesterday', id, 'Real Madrid', 'Man City', ?, 'scheduled' FROM competitions WHERE provider_code = 'CL'").run(at('2026-12-01T21:00:00Z'));
    expect((await make().refresh()).saved).toBe(4);
    expect(calls).toHaveLength(1);
    expect(db.prepare("SELECT status, home_score FROM matches WHERE provider_match_id = 'yesterday'").get()).toEqual({ status: 'finished', home_score: 2 });
    expect(roundsAdmin(db, NOW).upcoming.map((m) => m.kickoff)).toEqual(['2026-12-03T20:00:00Z', '2026-12-07T12:30:00Z', '2026-12-09T20:59:00Z']);
    // the subscribers' card is still today's alone
    db.prepare("INSERT INTO settings (key, value) VALUES ('matches.enabled', 'true') ON CONFLICT (key) DO UPDATE SET value = excluded.value").run();
    expect(matchesToday(db, NOW, ['football-data']).matches.map((m) => m.kickoff)).toEqual(['2026-12-03T20:00:00Z']);
  });

  it('asks nothing when no competition of the provider is enabled (manual ones do not count)', async () => {
    db.prepare("UPDATE competitions SET enabled = 0 WHERE provider = 'football-data'").run();
    expect(await make().refresh()).toEqual({ asked: false, ok: true, saved: 0, kept: 0, removed: 0, skipped: 0, error: null });
    expect(calls).toEqual([]);
    expect(providerState(db, 'football-data', NOW).requestsToday).toBe(0);
  });

  it('a failure is recorded and leaves the saved matches as they were; it logs once, and once when it is back', async () => {
    const sch = make();
    await sch.refresh();
    next = async () => {
      throw new ProviderError('no connection to football-data.org');
    };
    clock += 15 * 60_000;
    expect(await sch.refresh()).toMatchObject({ ok: false, error: 'no connection to football-data.org' });
    clock += 15 * 60_000;
    await sch.refresh();
    expect(db.prepare('SELECT provider_match_id FROM matches').all()).toEqual([{ provider_match_id: '1' }]);
    expect(providerState(db, 'football-data', clock / 1000)).toEqual({ lastOkAt: NOW, lastError: 'no connection to football-data.org', lastErrorAt: clock / 1000, requestsToday: 3 });
    next = async () => ({ matches: [], skipped: 2, reasons: ['match 8: unknown status "X"', 'match 9: unknown status "X"'] });
    clock += 15 * 60_000;
    expect(await sch.refresh()).toMatchObject({ ok: true, skipped: 2 });
    expect(lines).toEqual([
      'warn matches: football-data failed (no connection to football-data.org); the last matches stay on the card',
      'info matches: football-data answers again',
      'warn matches: left out, not deleted: match 8: unknown status "X"',
      'warn matches: left out, not deleted: match 9: unknown status "X"',
    ]);
  });

  it('an entry left out is said once while it lasts, and again when it comes back; so is the list of older copies (ق-16.13)', async () => {
    const sch = make();
    const run = async (r: FetchResult) => {
      next = async () => r;
      clock += 5 * 60_000;
      lines.length = 0;
      await sch.refresh();
      return [...lines];
    };
    const bad = { matches: [], skipped: 1, reasons: ['match 9: unknown status "X"'] };
    const none = { matches: [], skipped: 0, reasons: [] };
    const said = 'warn matches: left out, not deleted: match 9: unknown status "X"';
    expect(await run(bad)).toEqual([said]);
    expect(await run(bad)).toEqual([]);
    expect(await run({ ...bad, skipped: 2, reasons: [...bad.reasons, 'match 7: unknown status "Y"'] })).toEqual(['warn matches: left out, not deleted: match 7: unknown status "Y"']);
    expect(await run(none)).toEqual([]);
    expect(await run(bad)).toEqual([said]);
    const over = { ...one('5', '2026-12-03T09:00:00Z'), status: 'finished' as const, homeScore: 1, awayScore: 0 };
    const old = { matches: [one('5', '2026-12-03T09:00:00Z')], skipped: 0, reasons: [] };
    const keptLine = 'warn matches: football-data gave an older copy of 1, ours stays (5 Real Madrid - Man City)';
    expect(await run({ matches: [over], skipped: 0, reasons: [] })).toEqual([]);
    expect(await run(old)).toEqual([keptLine]);
    expect(await run(old)).toEqual([]);
    expect(await run({ matches: [over], skipped: 0, reasons: [] })).toEqual([]);
    expect(await run(old)).toEqual([keptLine]);
  });

  it('what is deleted is named in the log (ق-16.12)', async () => {
    const sch = make();
    next = async () => ({ matches: [one('1', '2026-12-03T20:00:00Z'), one('2', '2026-12-05T20:00:00Z')], skipped: 0, reasons: [] });
    await sch.refresh();
    next = async () => ({ matches: [one('1', '2026-12-03T20:00:00Z')], skipped: 0, reasons: [] });
    clock += 60_000;
    await sch.refresh();
    expect(lines).toEqual([]);
    clock += 3600_000;
    expect(await sch.refresh()).toMatchObject({ removed: 1 });
    expect(lines).toEqual(['info matches: 1 not given by football-data any more, deleted (2 Real Madrid - Man City)']);
  });

  it('anything else that breaks is recorded too, never thrown', async () => {
    next = async () => {
      throw new Error('disk I/O error');
    };
    expect(await make().refresh()).toMatchObject({ ok: false, error: 'internal: disk I/O error' });
    expect(providerState(db, 'football-data', NOW).lastError).toBe('internal: disk I/O error');
  });

  it('one fetch at a time: a refresh while one runs gets the same one', async () => {
    let release!: () => void;
    next = () => new Promise((res) => (release = () => res({ matches: [], skipped: 0, reasons: [] })));
    const sch = make();
    const a = sch.refresh();
    const b = sch.refresh();
    expect(b).toBe(a);
    release();
    await a;
    expect(calls).toHaveLength(1);
  });

  it('first fetch soon after start-up, then every 15 minutes, every 5 while a match may be playing; stop ends it', async () => {
    vi.useFakeTimers();
    const sch = make();
    sch.start();
    await vi.advanceTimersByTimeAsync(FIRST_MS - 1);
    expect(calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(NORMAL_MS - 1);
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(calls).toHaveLength(2);
    // a match kicked off: every 5 minutes
    next = async () => ({ matches: [one('2', '2026-12-03T11:50:00Z', 'live')], skipped: 0, reasons: [] });
    await vi.advanceTimersByTimeAsync(NORMAL_MS);
    expect(calls).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(FAST_MS);
    expect(calls).toHaveLength(4);
    sch.stop();
    await vi.advanceTimersByTimeAsync(NORMAL_MS * 4);
    expect(calls).toHaveLength(4);
  });

  it('stopped during a fetch (the backend closing): nothing after it', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    next = () => new Promise((res) => (release = () => res({ matches: [], skipped: 0, reasons: [] })));
    const sch = make();
    sch.start();
    await vi.advanceTimersByTimeAsync(FIRST_MS);
    expect(calls).toHaveLength(1);
    sch.stop();
    release();
    await vi.advanceTimersByTimeAsync(NORMAL_MS * 4);
    expect(calls).toHaveLength(1);
  });
});

describe('saveFetched', () => {
  let db: Db;
  beforeEach(() => {
    db = openDatabase(':memory:');
    migrate(db);
  });
  afterEach(() => db.close());
  const req: FetchRequest = { codes: ['CL', 'PL'], dateFrom: '2026-12-02', dateTo: '2026-12-04' };
  const m = (id: string, o: Partial<FetchResult['matches'][number]> = {}): FetchResult['matches'][number] => ({
    providerMatchId: id, competitionCode: 'CL', home: 'A', away: 'B', kickoffAt: s('2026-12-03T20:00:00Z'), status: 'scheduled', homeScore: null, awayScore: null, ...o,
  });
  const res = (...matches: FetchResult['matches']): FetchResult => ({ matches, skipped: 0, reasons: [] });
  const rows = () => db.prepare('SELECT provider_match_id AS id, status, home_score, kickoff_at, channel_override_id, hidden FROM matches ORDER BY id').all();

  it('writes the long names beside the short ones, and takes them away when the source no longer gives them (T128)', () => {
    const names = () => db.prepare('SELECT home, away, home_full, away_full FROM matches').all();
    saveFetched(db, 'football-data', req, res(m('1', { home: 'Man City', away: 'Inter', homeFull: 'Manchester City FC' })), NOW);
    expect(names()).toEqual([{ home: 'Man City', away: 'Inter', home_full: 'Manchester City FC', away_full: null }]);
    saveFetched(db, 'football-data', req, res(m('1', { home: 'Man City', away: 'Inter', awayFull: 'FC Internazionale Milano' })), NOW + 300);
    expect(names()).toEqual([{ home: 'Man City', away: 'Inter', home_full: null, away_full: 'FC Internazionale Milano' }]);
  });

  it('updates a match in place and keeps what the admin set on it', () => {
    saveFetched(db, 'football-data', req, res(m('1')), NOW);
    db.prepare("UPDATE matches SET channel_override_id = 4, hidden = 1 WHERE provider_match_id = '1'").run();
    saveFetched(db, 'football-data', req, res(m('1', { status: 'live', homeScore: 1, awayScore: 0 })), NOW + 300);
    expect(rows()).toEqual([{ id: '1', status: 'live', home_score: 1, kickoff_at: s('2026-12-03T20:00:00Z'), channel_override_id: 4, hidden: 1 }]);
  });

  describe('what the source gives no more (x5 as changed by ق-16.6, ق-16.12)', () => {
    const put = (id: string, kickoff: string, o: { code?: string; provider?: string; status?: string; own?: boolean } = {}) =>
      db.prepare(`INSERT INTO matches (provider, provider_match_id, competition_id, home, away, kickoff_at, status, manual, result_by_admin) SELECT ?, ?, id, 'C', 'D', ?, ?, ?, ? FROM competitions WHERE provider_code = ?`)
        .run(o.provider ?? 'football-data', id, s(kickoff), o.status ?? 'scheduled', o.provider ? 1 : 0, o.own ? 1 : 0, o.code ?? 'CL');
    const ids = () => (rows() as { id: string }[]).map((x) => x.id).sort();
    const fetchAt = (after: number, r: FetchResult) => saveFetched(db, 'football-data', req, r, NOW + after);
    const given = res(m('1'));

    it('not started, its time to come, in the asked competitions and days: deleted after an hour of answers without it, not at the first', () => {
      put('today', '2026-12-03T18:00:00Z');
      put('tomorrow', '2026-12-03T23:59:00Z'); // the last asked minute
      put('past the days', '2026-12-04T00:00:00Z');
      put('not asked', '2026-12-03T18:00:00Z', { code: 'SA' });
      put('its time came', '2026-12-03T11:00:00Z');
      put('playing', '2026-12-03T18:00:00Z', { status: 'live' });
      put('postponed', '2026-12-03T18:00:00Z', { status: 'postponed' });
      put('his result', '2026-12-03T18:00:00Z', { own: true });
      put('manual', '2026-12-03T18:00:00Z', { provider: 'manual' });
      expect(fetchAt(0, given)).toMatchObject({ saved: 1, removed: 0 });
      expect(fetchAt(3599, given)).toMatchObject({ removed: 0 });
      expect(ids()).toHaveLength(10);
      expect(fetchAt(3600, given)).toMatchObject({ removed: 2, removedList: ['today C - D', 'tomorrow C - D'] });
      expect(ids()).toEqual(['1', 'his result', 'its time came', 'manual', 'not asked', 'past the days', 'playing', 'postponed']);
    });

    it('given again in between (an old copy had left it out): the hour starts over', () => {
      put('2', '2026-12-03T20:00:00Z');
      fetchAt(0, given);
      fetchAt(1800, res(m('1'), m('2')));
      expect(fetchAt(3600, given)).toMatchObject({ removed: 0 });
      expect(fetchAt(7199, given)).toMatchObject({ removed: 0 });
      expect(fetchAt(7200, given)).toMatchObject({ removed: 1 });
    });

    it('an empty answer deletes nothing, however long', () => {
      put('2', '2026-12-03T20:00:00Z');
      fetchAt(0, given);
      for (const t of [3600, 7200]) expect(fetchAt(t, res())).toMatchObject({ saved: 0, removed: 0 });
      expect(ids()).toEqual(['1', '2']);
    });

    it('a match that came but could not be read is not gone; with an entry without an id nothing is', () => {
      put('2', '2026-12-03T20:00:00Z');
      const left = (skippedIds?: (string | null)[]): FetchResult => ({ ...given, skipped: 1, reasons: ['x'], ...(skippedIds ? { skippedIds } : {}) });
      for (const t of [0, 3600]) expect(fetchAt(t, left(['2']))).toMatchObject({ removed: 0 });
      for (const t of [7200, 10800]) expect(fetchAt(t, left([null]))).toMatchObject({ removed: 0 });
      for (const t of [14400, 18000]) expect(fetchAt(t, left())).toMatchObject({ removed: 0 });
      expect(ids()).toEqual(['1', '2']);
      // another one unread: this one is counted
      fetchAt(18300, left(['9']));
      expect(fetchAt(21900, left(['9']))).toMatchObject({ removed: 1 });
    });
  });

  describe('an older copy of the source (ق-16.2, ق-16.8)', () => {
    const K = '2026-12-03T09:00:00Z';
    const at = (iso: string) => ({ kickoffAt: s(K), updatedAt: s(iso) });
    const look = () => db.prepare('SELECT status, home_score AS h, away_score AS a, source_updated_at AS u, updated_at AS w, fetched_at AS f FROM matches').get();

    it('the five matches of 14 December: over with their scores, then "TIMED" with the lastUpdated of the night before: ours stays', () => {
      saveFetched(db, 'football-data', req, res(m('1', { ...at('2026-12-03T00:21:02Z') })), NOW);
      saveFetched(db, 'football-data', req, res(m('1', { ...at('2026-12-03T11:10:00Z'), status: 'finished', homeScore: 3, awayScore: 0 })), NOW + 900);
      const held = { status: 'finished', h: 3, a: 0, u: s('2026-12-03T11:10:00Z'), w: NOW + 900 };
      expect(look()).toEqual({ ...held, f: NOW + 900 });
      expect(saveFetched(db, 'football-data', req, res(m('1', { ...at('2026-12-03T00:21:02Z'), home: 'Old' })), NOW + 1800)).toMatchObject({ saved: 0, kept: 1, keptList: ['1 Old - B'] });
      expect(look()).toEqual({ ...held, f: NOW + 1800 });
      expect(db.prepare('SELECT home FROM matches').get()).toEqual({ home: 'A' });
      // a newer copy again: written
      expect(saveFetched(db, 'football-data', req, res(m('1', { ...at('2026-12-03T11:30:00Z'), status: 'finished', homeScore: 3, awayScore: 1 })), NOW + 2700)).toMatchObject({ saved: 1, kept: 0 });
      expect(look()).toMatchObject({ a: 1, u: s('2026-12-03T11:30:00Z') });
    });

    it('a match over since before the migration (no lastUpdated held) does not go back either', () => {
      db.prepare("INSERT INTO matches (provider, provider_match_id, competition_id, home, away, kickoff_at, status, home_score, away_score) VALUES ('football-data', '1', 1, 'A', 'B', ?, 'finished', 2, 0)").run(s(K));
      expect(saveFetched(db, 'football-data', req, res(m('1', at('2026-12-03T00:21:02Z'))), NOW)).toMatchObject({ kept: 1 });
      expect(look()).toMatchObject({ status: 'finished', h: 2, a: 0, u: null });
    });

    it('a copy without lastUpdated does not take away the one we hold: the next old copy is still seen as old', () => {
      const u = '2026-12-03T10:00:00Z';
      saveFetched(db, 'football-data', req, res(m('1', { ...at(u), status: 'live', homeScore: 0, awayScore: 0 })), NOW);
      saveFetched(db, 'football-data', req, res(m('1', { kickoffAt: s(K), status: 'finished', homeScore: 1, awayScore: 0 })), NOW + 300);
      expect(look()).toMatchObject({ status: 'finished', u: s(u) });
      expect(saveFetched(db, 'football-data', req, res(m('1', { ...at('2026-12-03T00:21:02Z'), status: 'postponed' })), NOW + 600)).toMatchObject({ kept: 1 });
    });

    it('the last fetch is counted: written, kept, left out and why (ق-16.5)', () => {
      expect(lastFetch(db, 'football-data')).toBeNull();
      saveFetched(db, 'football-data', req, res(m('1', { kickoffAt: s(K), status: 'finished', homeScore: 1, awayScore: 1 })), NOW);
      expect(lastFetch(db, 'football-data')).toEqual({ saved: 1, kept: 0, skipped: 0, notes: [] });
      const reasons = Array.from({ length: NOTES_MAX + 2 }, (_, i) => `match ${i}`);
      saveFetched(db, 'football-data', req, { matches: [m('1', { kickoffAt: s(K) }), m('2'), m('3', { competitionCode: 'BL1' })], skipped: 12, reasons }, NOW + 900);
      expect(lastFetch(db, 'football-data')).toEqual({ saved: 1, kept: 1, skipped: 13, notes: reasons.slice(0, NOTES_MAX) });
    });
  });

  it('a match of a competition that was not asked for is left out', () => {
    expect(saveFetched(db, 'football-data', req, res(m('1', { competitionCode: 'BL1' })), NOW)).toMatchObject({ saved: 0, removed: 0, skipped: 1 });
  });

  it('counts the requests of the Yemen day', () => {
    saveFetched(db, 'football-data', req, res(), NOW);
    saveFetched(db, 'football-data', req, res(), s('2026-12-03T20:59:00Z'));
    expect(providerState(db, 'football-data', s('2026-12-03T20:59:00Z')).requestsToday).toBe(2);
    expect(providerState(db, 'football-data', s('2026-12-03T21:00:00Z')).requestsToday).toBe(0); // a new day in Yemen
    saveFetched(db, 'football-data', req, res(), s('2026-12-03T21:00:00Z'));
    expect(providerState(db, 'football-data', s('2026-12-03T21:00:00Z')).requestsToday).toBe(1);
  });
});
