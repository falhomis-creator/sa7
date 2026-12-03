// T014 - Gate R10: does football-data.org answer with what the matches card expects?
// Usage (on the server, after FOOTBALL_DATA_TOKEN is in .env):  node deploy\verify\gate-matches.mjs
// Read-only: a handful of GET requests to football-data.org (the free plan allows 10 a minute).
// Writes nothing but its own report in logs\phase0\gate-matches.{txt,json}; the token is never
// printed. What it checks, and why:
//   1. the token is accepted, and the plan covers the four competitions (CL, PL, PD, SA)
//   2. kickoff times carry a zone ("...Z"); the backend refuses any that does not (t1)
//   3. every match state is one the backend knows (backend/src/matches/providers/footballData.ts)
//   4. whether dateTo is included (the backend asks one day more either way, T100)
//   5. the backend's own reader understands every entry (when backend\dist is built)
//   6. a match decided on penalties, if one is in the last 10 days (x3: the card shows 1-1)

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { pass, fail, warn, info, heading, finish, readEnv, ROOT } from './lib/common.mjs';

const GATE = 'gate-matches';
// SA7_FOOTBALL_DATA_URL: a stand-in for trying this script away from the server
const API = process.env.SA7_FOOTBALL_DATA_URL || 'https://api.football-data.org/v4';
const CODES = ['CL', 'PL', 'PD', 'SA'];
const KNOWN = ['SCHEDULED', 'TIMED', 'IN_PLAY', 'PAUSED', 'EXTRA_TIME', 'PENALTY_SHOOTOUT', 'LIVE', 'FINISHED', 'AWARDED', 'POSTPONED', 'SUSPENDED', 'CANCELLED'];
heading('football-data.org (matches of the day)');

const token = process.env.FOOTBALL_DATA_TOKEN || readEnv().FOOTBALL_DATA_TOKEN || '';
const hide = (s) => (token ? String(s).split(token).join('[hidden]') : String(s));
if (!token) {
  fail('FOOTBALL_DATA_TOKEN in .env', 'missing: register at football-data.org (free plan) and add it, then run this again');
  finish(GATE);
  process.exit(1);
}
if (/^[A-Za-z0-9]{8,128}$/.test(token)) pass('FOOTBALL_DATA_TOKEN in .env', `${token.length} characters`);
else fail('FOOTBALL_DATA_TOKEN in .env', 'letters and digits only (the backend refuses to start otherwise)');

let calls = 0;
async function get(p) {
  calls++;
  const res = await fetch(`${API}${p}`, { headers: { 'X-Auth-Token': token, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  const left = res.headers.get('x-requests-available-minute');
  let body = null;
  try {
    body = await res.json();
  } catch {
    // not JSON: the status says enough
  }
  return { status: res.status, left, body };
}
const day = (d) => d.toISOString().slice(0, 10);
const plus = (d, n) => new Date(d.getTime() + n * 86_400_000);

try {
  // 1. the token and the plan
  const c = await get('/competitions');
  if (c.status === 403 || c.status === 400) {
    fail('token accepted', `HTTP ${c.status}: check the token in .env`);
    throw new Error('stop');
  }
  if (c.status !== 200) {
    fail('token accepted', `HTTP ${c.status}`);
    throw new Error('stop');
  }
  pass('token accepted', `requests left this minute: ${c.left ?? '?'}`);
  const have = new Map((c.body?.competitions ?? []).map((x) => [x.code, x]));
  for (const code of CODES) {
    const x = have.get(code);
    if (x) pass(`plan covers ${code}`, `${x.name} (${x.plan ?? 'plan ?'})`);
    else fail(`plan covers ${code}`, 'not in /competitions: the backend asks for it and the whole request would be refused (403); switch it off in /admin/matches');
  }
  const extra = [...have.keys()].filter((k) => !CODES.includes(k));
  if (extra.length) info('also in the plan', extra.join(', '));

  // 2, 3, 5. the next 10 days, as the scheduler asks (one request, all four competitions)
  const now = new Date();
  const asked = CODES.filter((k) => have.has(k)).join(',');
  const m = await get(`/matches?competitions=${asked}&dateFrom=${day(now)}&dateTo=${day(plus(now, 9))}`);
  if (m.status !== 200 || !Array.isArray(m.body?.matches)) {
    fail('matches of the next 10 days', `HTTP ${m.status}`);
    throw new Error('stop');
  }
  const list = m.body.matches;
  pass('matches of the next 10 days', `${list.length} matches`);
  const zoneless = list.filter((x) => !/(Z|[+-]\d{2}:\d{2})$/.test(String(x.utcDate)));
  if (!zoneless.length) pass('kickoff times carry a zone', list[0] ? `e.g. ${list[0].utcDate}` : 'no match to look at');
  else fail('kickoff times carry a zone', `${zoneless.length} without (e.g. ${zoneless[0].utcDate}): the backend leaves them out`);
  const states = [...new Set(list.map((x) => x.status))];
  const unknown = states.filter((s) => !KNOWN.includes(s));
  if (!unknown.length) pass('match states known to the backend', states.join(', ') || 'none seen');
  else fail('match states known to the backend', `unknown: ${unknown.join(', ')} (those matches are left out)`);
  const noShort = list.filter((x) => !x.homeTeam?.shortName || !x.awayTeam?.shortName).length;
  info('teams with a short name', `${list.length * 2 - noShort} of ${list.length * 2} (the others use the full name, x3)`);

  const reader = path.join(ROOT, 'backend', 'dist', 'matches', 'providers', 'footballData.js');
  if (fs.existsSync(reader)) {
    const { toMatch } = await import(pathToFileURL(reader).href);
    const bad = list.map(toMatch).filter((x) => typeof x === 'string');
    if (!bad.length) pass("the backend's reader understands every entry", `${list.length} of ${list.length}`);
    else fail("the backend's reader understands every entry", `${bad.length} left out: ${bad.slice(0, 3).join('; ')}`);
  } else warn("the backend's reader understands every entry", 'backend\\dist not built here: run deploy.ps1 first, then this again');

  // 4. is dateTo included? ask for one day with matches, with dateFrom = dateTo
  const busy = list.map((x) => String(x.utcDate).slice(0, 10)).sort()[0];
  if (busy) {
    const one = await get(`/matches?competitions=${asked}&dateFrom=${busy}&dateTo=${busy}`);
    const n = Array.isArray(one.body?.matches) ? one.body.matches.filter((x) => String(x.utcDate).startsWith(busy)).length : 0;
    if (one.status === 200 && n > 0) pass('dateTo is included', `${busy}: ${n} matches with dateFrom = dateTo`);
    else if (one.status === 200) info('dateTo is not included', `${busy}: none with dateFrom = dateTo; the backend asks a day more anyway (T100)`);
    else info('dateTo with dateFrom = dateTo', `HTTP ${one.status}; the backend asks a day more anyway (T100)`);
  } else info('dateTo is included', 'no match in the next 10 days to test it with');

  // 6. a shootout in the last 10 days
  const back = await get(`/matches?competitions=${asked}&dateFrom=${day(plus(now, -9))}&dateTo=${day(now)}&status=FINISHED`);
  const pens = (back.body?.matches ?? []).find((x) => x.score?.duration === 'PENALTY_SHOOTOUT');
  if (pens) {
    const s = pens.score;
    info('a match decided on penalties', `${pens.homeTeam?.shortName} - ${pens.awayTeam?.shortName}: fullTime ${JSON.stringify(s.fullTime)}, penalties ${JSON.stringify(s.penalties)}, regularTime ${JSON.stringify(s.regularTime)}`);
    if (fs.existsSync(reader)) {
      const { toMatch } = await import(pathToFileURL(reader).href);
      const r = toMatch(pens);
      info('the card would show', typeof r === 'string' ? r : `${r.homeScore} - ${r.awayScore}`);
    }
  } else info('a match decided on penalties', `none among ${back.body?.matches?.length ?? 0} finished in the last 10 days (nothing to check)`);
} catch (e) {
  if (e?.message !== 'stop') fail('football-data.org reachable', hide(e?.name === 'TimeoutError' ? 'no answer in 20 seconds' : e?.message ?? e));
}
info('requests made', String(calls));
const ok = finish(GATE);
process.exit(ok ? 0 : 1);
