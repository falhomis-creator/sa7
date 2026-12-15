// Why are the matches of football-data.org stuck? READ ONLY.
//   node C:\Sa7Portal\deploy\verify\matches-diag.mjs      (it runs from any folder)
// - opens data\sa7.db read-only, reads the backend's log lines about the matches
// - makes 3 GET requests to football-data.org (the free plan allows 10 a minute)
// - never prints the token; writes only its own report: logs\verify\matches-diag.txt
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { DatabaseSync } from 'node:sqlite';

const ROOT = process.env.SA7_ROOT || 'C:\\Sa7Portal';
const API = process.env.SA7_FOOTBALL_DATA_URL || 'https://api.football-data.org/v4';
const DAY = 86_400;
const now = process.env.SA7_NOW ? Date.parse(process.env.SA7_NOW) / 1000 : Math.floor(Date.now() / 1000);
const out = [];
const say = (s = '') => { out.push(s); console.log(s); };
const ymd = (s) => new Date(s * 1000).toISOString().slice(0, 10);
const yemen = (s) => new Date((s + 3 * 3600) * 1000).toISOString().slice(0, 16).replace('T', ' ');
const todayFrom = Math.floor((now + 10800) / DAY) * DAY - 10800; // 00:00 today in Yemen
let token = process.env.FOOTBALL_DATA_TOKEN || '';
const hide = (s) => (token ? String(s).split(token).join('[hidden]') : String(s));

say(`matches-diag  ${yemen(now)} (Yemen)`);

// 1. the database
let ids = [];
let codes = 'CL,PL,PD,SA';
try {
  const db = new DatabaseSync(path.join(ROOT, 'data', 'sa7.db'), { readOnly: true });
  const comps = db.prepare("SELECT provider_code AS c FROM competitions WHERE provider = 'football-data' AND enabled = 1 ORDER BY sort_order, id").all();
  if (comps.length) codes = comps.map((r) => r.c).join(',');
  say('\n--- 1. database ---');
  say(`competitions on: ${comps.map((r) => r.c).join(',') || 'none'}`);
  const p = db.prepare("SELECT * FROM provider_state WHERE provider = 'football-data'").get();
  if (p) say(`last ok ${p.last_ok_at ? yemen(p.last_ok_at) : '-'} | last error ${p.last_error_at ? `${yemen(p.last_error_at)} ${p.last_error}` : '-'} | requests ${p.requests_today} on ${p.requests_day}`);
  const rows = db.prepare("SELECT m.provider_match_id AS id, c.provider_code AS c, m.home, m.away, m.kickoff_at AS k, m.status, m.home_score AS h, m.away_score AS a, m.fetched_at AS f FROM matches m JOIN competitions c ON c.id = m.competition_id WHERE m.provider = 'football-data' AND m.kickoff_at >= ? ORDER BY m.kickoff_at").all(todayFrom - 2 * DAY);
  for (const r of rows) say(`${r.id} ${r.c} ${yemen(r.k)} ${r.home} - ${r.away}: ${r.status} ${r.h ?? '-'}:${r.a ?? '-'} | last written ${yemen(r.f)}`);
  if (!rows.length) say('no fetched match since the day before yesterday');
  ids = rows.filter((r) => r.status === 'scheduled' && r.k < now - 3 * 3600).map((r) => r.id);
  say(`stuck (3 h after kickoff and still "scheduled"): ${ids.length}`);
  db.close();
} catch (e) { say(`database: ${hide(e.message)}`); }

// 2. the backend's log, last 3 days
say('\n--- 2. backend log (3 days) ---');
try {
  const dir = path.join(ROOT, 'logs', 'services');
  const seen = new Map();
  for (const f of fs.readdirSync(dir).filter((x) => /backend/i.test(x))) {
    const file = path.join(dir, f);
    if (fs.statSync(file).mtimeMs / 1000 < now - 3 * DAY) continue;
    for await (const line of readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity })) {
      if (!/"msg":"(matches|database ready)/.test(line)) continue;
      let j;
      try { j = JSON.parse(line); } catch { continue; }
      const t = Math.floor(new Date(j.time).getTime() / 1000); // the backend writes ISO text, pino's default is a number
      if (!(t > now - 3 * DAY)) continue;
      const msg = j.msg + (j.saved === undefined ? '' : ` (ok ${j.ok}, saved ${j.saved})`);
      const s = seen.get(msg) ?? { n: 0, first: t, last: t };
      s.n++; s.first = Math.min(s.first, t); s.last = Math.max(s.last, t);
      seen.set(msg, s);
    }
  }
  for (const [m, s] of [...seen].sort((a, b) => a[1].first - b[1].first)) say(`${yemen(s.first)} .. ${yemen(s.last)} x${s.n} ${hide(m)}`);
  if (!seen.size) say('no line about the matches');
} catch (e) { say(`log: ${hide(e.message)}`); }

// 3. what the source says now
say('\n--- 3. football-data.org now ---');
try {
  if (!token) token = (/^\s*FOOTBALL_DATA_TOKEN\s*=\s*(.*?)\s*$/m.exec(fs.readFileSync(path.join(ROOT, '.env'), 'utf8')) ?? [])[1] ?? '';
  if (!token) throw new Error('no FOOTBALL_DATA_TOKEN in .env');
  const get = async (p) => {
    const r = await fetch(API + p, { headers: { 'X-Auth-Token': token, Accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
    const b = await r.json().catch(() => null);
    return { http: r.status, b };
  };
  const show = (m) => say(`  ${m.id} ${m.competition?.code ?? ''} ${m.utcDate} ${m.homeTeam?.shortName ?? m.homeTeam?.name} - ${m.awayTeam?.shortName ?? m.awayTeam?.name}: ${m.status} ${m.score?.fullTime?.home ?? '-'}:${m.score?.fullTime?.away ?? '-'} | lastUpdated ${m.lastUpdated ?? '-'}`);
  const list = async (title, from, to) => {
    const r = await get(`/matches?competitions=${codes}&dateFrom=${from}&dateTo=${to}`);
    const ms = r.b?.matches;
    say(`${title}: ${from} -> ${to}: HTTP ${r.http}, ${Array.isArray(ms) ? `${ms.length} matches` : hide(JSON.stringify(r.b)).slice(0, 200)}`);
    for (const m of ms ?? []) show(m);
  };
  await list('A. exactly what the portal asks today', ymd(todayFrom), ymd(todayFrom + 2 * DAY - 1));
  await list('B. the proposed window (9 days)', ymd(todayFrom - DAY), ymd(todayFrom + 8 * DAY - 1));
  if (ids.length) {
    const r = await get(`/matches/${ids[0]}`);
    say(`C. one stuck match asked alone: HTTP ${r.http}`);
    if (r.b?.id) show(r.b);
  }
} catch (e) { say(`source: ${hide(e.cause?.code ?? e.message)}`); }

const dir = path.join(ROOT, 'logs', 'verify');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'matches-diag.txt'), out.join('\r\n') + '\r\n');
console.log(`\nsaved: ${path.join(dir, 'matches-diag.txt')}`);
