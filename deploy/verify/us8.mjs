// T103 — User story 8 on the server: today's matches (run by verify-us8.ps1).
//   node deploy\verify\us8.mjs [--port 80] [--offline]
//
// It reads and asks only. The one thing it writes to the database is its own admin session
// (15 minutes), removed at the end; besides, the normal run keeps what the card shows in
// logs\verify\us8-card.json, so the run with --offline can compare. It never asks for a fetch:
// the scheduler does that by itself, and one request to football-data.org without the token
// (any answer will do) tells whether the source can be reached.
//   1. the database: migration 004_matches and its copy, the competitions, the source's state
//   2. what a phone gets through nginx: the card's answer checked match by match (Yemen time,
//      states, scores, channels that exist and are visible), the home page
//   3. what the owner gets on the server: the matches page's data, the rules, the names still
//      in English; the owner's routes refused from a phone and without a session
//   4. --offline (football-data.org blocked or the internet cut): the source cannot be reached,
//      the card still answers with the same matches, the failure is recorded, and when it turns
//      "may be old" (45 minutes after the last good fetch)
// The phone side is the checklist: deploy/verify/checklist-us8.md.
// Results also in C:\Sa7Portal\logs\verify\us8.txt and .json.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ROOT, fail, finish, heading, info, pass, readEnv, warn } from './lib/common.mjs';

function arg(name, def) {
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : def;
}
const env = readEnv();
const port = Number(arg('port', env.SA7_PUBLIC_PORT || 8088));
const OFFLINE = process.argv.includes('--offline');
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('--port must be a port number');
  process.exit(2);
}
const OUT = path.join(ROOT, 'logs', 'verify');
const SNAPSHOT = path.join(OUT, 'us8-card.json');
const DB = path.join(ROOT, 'data', 'sa7.db');
const BACKUPS = path.join(ROOT, 'data', 'backups');
// SA7_FOOTBALL_DATA_URL: a stand-in for trying this script away from the server (as gate-matches.mjs)
const SOURCE = process.env.SA7_FOOTBALL_DATA_URL || 'https://api.football-data.org/v4';
const STALE_AFTER_MIN = 45;
const CHROME = 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const lans = Object.values(os.networkInterfaces())
  .flat()
  .filter((a) => a && a.family === 'IPv4' && !a.internal)
  .map((a) => a.address);
const lan = lans.find((a) => a.startsWith('192.168.76.')) ?? lans[0] ?? null;
/** As a phone (the server's LAN address) and as the owner on the server (127.0.0.1). */
const phone = `http://${lan ?? '127.0.0.1'}${port === 80 ? '' : `:${port}`}`;
const owner = `http://127.0.0.1:${port}`;
const hasToken = Boolean(env.FOOTBALL_DATA_TOKEN);

async function req(url, { method = 'GET', body, headers = {}, timeoutMs = 20000 } = {}) {
  const res = await fetch(url, {
    method,
    headers: { 'User-Agent': CHROME, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // not JSON
  }
  return { status: res.status, headers: res.headers, text, json };
}

// ---------------------------------------------------------------- Yemen time (UTC+3, no summer time)
const YEMEN_S = 3 * 3600;
const nowS = () => Math.floor(Date.now() / 1000);
const yemenDay = (s) => new Date((s + YEMEN_S) * 1000).toISOString().slice(0, 10);
const yemenClock = (s) => new Date((s + YEMEN_S) * 1000).toISOString().slice(11, 16);
const ago = (s) => {
  const m = Math.round((nowS() - s) / 60);
  return m < 1 ? 'just now' : m < 120 ? `${m} min ago` : `${Math.round(m / 60)} h ago`;
};

// ---------------------------------------------------------------- the session of this script
let db = null;
let token = null;
let cookie = '';
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
function openSession() {
  const u = db.prepare('SELECT id, username FROM admin_users ORDER BY id LIMIT 1').get();
  if (!u) return null;
  token = crypto.randomBytes(32).toString('base64url');
  const now = nowS();
  db.prepare("INSERT INTO admin_sessions (id_hash, user_id, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, '127.0.0.1', 'deploy/verify/us8.mjs')").run(sha256(token), u.id, now, now, now + 900);
  cookie = `sa7_admin=${token}`;
  return u.username;
}
function closeSession() {
  try {
    if (db && token) db.prepare('DELETE FROM admin_sessions WHERE id_hash = ?').run(sha256(token));
  } finally {
    db?.close();
  }
}
const admin = (p) => req(`${owner}${p}`, { headers: { Cookie: cookie } });
const state = () => db.prepare("SELECT last_ok_at, last_error, last_error_at, requests_today, requests_day FROM provider_state WHERE provider = 'football-data'").get() ?? null;

/** Can the server reach football-data.org? Any HTTP answer means yes (no token is sent). */
async function sourceReachable() {
  try {
    const r = await fetch(`${SOURCE}/competitions`, { signal: AbortSignal.timeout(10_000) });
    await r.body?.cancel().catch(() => undefined);
    return { ok: true, detail: `HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, detail: e?.name === 'TimeoutError' ? 'no answer in 10 seconds' : (e?.cause?.code ?? e?.message ?? String(e)) };
  }
}

// ---------------------------------------------------------------- 1. the database
function database() {
  heading('1. The database of this build (migration 004_matches)');
  if (!fs.existsSync(DB)) {
    fail('data\\sa7.db', `${DB} not found`);
    return false;
  }
  db = new DatabaseSync(DB);
  db.exec('PRAGMA busy_timeout = 5000');
  const done = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()
    ? db.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version').all()
    : [];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('competitions', 'matches', 'name_map', 'match_rules', 'provider_state')").all();
  const m4 = done.find((m) => Number(m.version) === 4);
  if (!m4 || tables.length !== 5) {
    fail('Migration 004_matches', `not applied (found: ${done.map((m) => m.version).join(', ') || 'none'}): git pull, then deploy.ps1, then run this again`);
    return false;
  }
  pass('Migration 004_matches', `applied ${new Date(Number(m4.applied_at) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC; tables competitions, matches, name_map, match_rules, provider_state`);
  // 003 and 004 come with the same deploy when story 7 was not deployed yet: one copy, before the first
  const copies = fs.existsSync(BACKUPS) ? fs.readdirSync(BACKUPS).filter((f) => /before-00[34]\.db$/.test(f)).sort() : [];
  if (copies.length) pass('The copy before migrating', `data\\backups\\${copies.at(-1)}`);
  else warn('The copy before migrating', 'no data\\backups\\*-before-003.db or -004.db: was the database new?');

  const comps = db.prepare('SELECT provider, provider_code, name, enabled FROM competitions ORDER BY sort_order, id').all();
  const on = comps.filter((c) => Number(c.enabled) === 1);
  if (!on.length) warn('Competitions', 'none switched on: the card has nothing to show');
  else pass('Competitions', `${on.length} on: ${on.map((c) => `${c.name} (${c.provider === 'manual' ? 'manual' : c.provider_code})`).join(', ')}${comps.length > on.length ? `; ${comps.length - on.length} off` : ''}`);
  const fetchedOn = on.filter((c) => c.provider === 'football-data').length;

  if (!hasToken) warn('FOOTBALL_DATA_TOKEN in .env', 'not set: manual matches only (T014: register, add it, restart Sa7Backend, run gate-matches.mjs)');
  else pass('FOOTBALL_DATA_TOKEN in .env', 'set (the value is not shown)');

  const s = state();
  if (hasToken && fetchedOn) {
    if (!s || s.last_ok_at === null) {
      const why = s?.last_error ? `; last error ${ago(Number(s.last_error_at))}: ${s.last_error}` : '';
      (OFFLINE ? warn : fail)('The last good fetch', `none yet${why}`);
    } else {
      const old = (nowS() - Number(s.last_ok_at)) / 60;
      const err = s.last_error && Number(s.last_error_at) > Number(s.last_ok_at) ? `; since then failing (${ago(Number(s.last_error_at))}): ${s.last_error}` : '';
      if (OFFLINE || old <= STALE_AFTER_MIN) pass('The last good fetch', `${ago(Number(s.last_ok_at))}${err}`);
      else fail('The last good fetch', `${ago(Number(s.last_ok_at))}, more than ${STALE_AFTER_MIN} minutes: the card says "may be old"${err}`);
    }
    if (s) info('Requests to football-data.org today', `${s.requests_day === yemenDay(nowS()) ? s.requests_today : 0} (the free plan allows 10 a minute; the server makes one every 5 or 15 minutes)`);
  } else if (hasToken) info('The last good fetch', 'no football-data competition switched on: nothing is fetched');

  const from = Date.parse(`${yemenDay(nowS())}T00:00:00Z`) / 1000 - YEMEN_S; // 00:00 today in Yemen
  const todayRows = db.prepare('SELECT provider, manual, hidden FROM matches WHERE kickoff_at >= ? AND kickoff_at < ?').all(from, from + 86_400);
  const manual = todayRows.filter((r) => Number(r.manual) === 1).length;
  info('Matches stored for today (Yemen)', `${todayRows.length}: ${todayRows.length - manual} fetched, ${manual} manual, ${todayRows.filter((r) => Number(r.hidden) === 1).length} hidden by you`);
  const oldest = db.prepare('SELECT MIN(kickoff_at) AS k FROM matches').get().k;
  if (oldest !== null && nowS() - Number(oldest) > 8 * 86_400) warn('Old matches', `the oldest kicked off ${ago(Number(oldest))}: the nightly clean-up keeps 7 days (does it run?)`);
  return true;
}

// ---------------------------------------------------------------- 2. as a phone
const STATUSES = ['scheduled', 'live', 'awaiting', 'finished', 'postponed', 'cancelled'];
let card = null;

async function asPhone() {
  heading(`2. What a phone gets through nginx (${phone})`);
  const enabled = db.prepare("SELECT value FROM settings WHERE key = 'matches.enabled'").get()?.value === 'true';
  const r = await req(`${phone}/api/matches/today`);
  if (r.status !== 200 || typeof r.json?.hidden !== 'boolean' || !Array.isArray(r.json?.matches)) {
    fail('GET /api/matches/today', `HTTP ${r.status} ${r.json?.error?.code ?? ''}`);
    return;
  }
  card = r.json;
  const cache = r.headers.get('cache-control') ?? '';
  if (cache.includes('no-store')) pass('GET /api/matches/today', `answers; Cache-Control ${cache}`);
  else fail('GET /api/matches/today', `Cache-Control "${cache}" (should be no-store)`);
  if (card.hidden !== !enabled) fail('Shown or hidden', `the setting says ${enabled ? 'shown' : 'hidden'}, the card says ${card.hidden ? 'hidden' : 'shown'}`);
  else if (card.hidden) warn('Shown or hidden', 'hidden: the phones show no card (the switch at the top of /admin/matches)');
  else pass('Shown or hidden', `shown, ${card.matches.length} match(es) today${card.updatedAt ? `, last update ${ago(Date.parse(card.updatedAt) / 1000)}` : ''}${card.stale ? ', marked "may be old"' : ''}`);

  const ch = await req(`${phone}/api/live/channels`);
  const visible = new Set((ch.json?.channels ?? []).map((c) => c.id));
  const bad = [];
  for (const m of card.matches) {
    const k = Date.parse(m.kickoff) / 1000;
    const name = `${m.home} - ${m.away}`;
    if (!/Z$/.test(m.kickoff) || !Number.isFinite(k)) bad.push(`${name}: kickoff "${m.kickoff}"`);
    else if (m.kickoffLocal !== yemenClock(k)) bad.push(`${name}: ${m.kickoffLocal} is not ${m.kickoff} in Yemen time`);
    if (!STATUSES.includes(m.status)) bad.push(`${name}: state "${m.status}"`);
    if (m.score && !['live', 'finished'].includes(m.status)) bad.push(`${name}: a score while ${m.status}`);
    if (m.channelId !== null && ch.status === 200 && !visible.has(m.channelId)) bad.push(`${name}: channel ${m.channelId} is not among the visible channels`);
  }
  if (bad.length) fail('Each match on the card', bad.slice(0, 5).join('; '));
  else if (card.matches.length) pass('Each match on the card', `Yemen time, state, score and channel right for all ${card.matches.length}`);
  for (const m of card.matches.slice(0, 12)) info(`  ${m.kickoffLocal}`, `${m.competition}: ${m.home} ${m.score ? `${m.score.home}-${m.score.away}` : '-'} ${m.away} [${m.status}]${m.channelId !== null ? ` channel ${m.channelId}` : ''}`);

  if (!OFFLINE && hasToken && card.stale && !card.hidden) fail('"May be old"', 'the card says so while the source should be answering: see the last fetch above');

  const home = await req(`${phone}/api/home`);
  if (home.status === 200 && home.json?.matches === null) pass('/api/home', 'its matches field stays null: the card asks its own route (x8)');
  else fail('/api/home', `HTTP ${home.status}, matches ${JSON.stringify(home.json?.matches)}`);
  const page = await req(`${phone}/`);
  if (page.status === 200 && /<div id="root"/.test(page.text)) pass('The home page', 'HTTP 200');
  else fail('The home page', `HTTP ${page.status}`);
}

// ---------------------------------------------------------------- 3. as the owner
async function asOwner() {
  heading('3. What the owner gets on the server (127.0.0.1)');
  let r = await admin('/api/admin/settings');
  if (r.status === 200) {
    const since = r.json.meta?.['matches.enabled']?.since ?? null;
    if (since) fail('matches.enabled', `still marked "not in use yet (${since})": this backend is older than T101`);
    else pass('matches.enabled', `${r.json.values['matches.enabled'] ? 'shown' : 'hidden'} (the switch on /admin/matches)`);
  } else fail('GET /api/admin/settings', `HTTP ${r.status}`);

  r = await admin('/api/admin/matches');
  if (r.status === 200) {
    const v = r.json;
    if (v.provider.configured !== hasToken) fail('The source in the backend', `.env ${hasToken ? 'has' : 'has no'} token but the running backend ${v.provider.configured ? 'has one' : 'has none'}: restart Sa7Backend after changing .env`);
    else pass('The source in the backend', v.provider.configured ? `football-data.org, ${v.provider.competitions} competition(s) fetched` : 'none: manual matches only');
    const missing = v.missing.team.length + v.missing.competition.length;
    if (missing) info('Names still in English', `${missing}: ${[...v.missing.competition, ...v.missing.team].slice(0, 10).join(', ')}${missing > 10 ? ', ...' : ''} (the dictionary tab)`);
    else pass('Names still in English', 'none');
  } else fail('GET /api/admin/matches', `HTTP ${r.status}`);

  r = await admin('/api/admin/match-rules');
  const comps = await admin('/api/admin/competitions');
  const chans = await admin('/api/admin/channels');
  if (r.status === 200 && comps.status === 200 && chans.status === 200) {
    const channels = new Map(chans.json.channels.map((c) => [c.id, c]));
    const rules = r.json.items.filter((x) => x.active);
    const onComps = comps.json.items.filter((c) => c.enabled);
    const lines = onComps.map((c) => {
      const mine = rules.filter((x) => x.competitionId === c.id).map((x) => channels.get(x.channelId));
      return `${c.nameAr ?? c.name}: ${mine.length ? mine.map((x) => (x ? `${x.name}${x.visible ? '' : ' (hidden)'}` : 'a deleted channel')).join(', ') : 'no channel'}`;
    });
    pass('Competition -> channel rules', lines.join('; ') || 'no competition on');
    const dead = rules.filter((x) => !channels.get(x.channelId)?.visible);
    if (dead.length) warn('Rules to a hidden or deleted channel', `${dead.length}: passed over, the next rule is used (t5)`);
  } else fail('The rules', `HTTP ${r.status} / ${comps.status} / ${chans.status}`);

  for (const p of ['/api/admin/matches', '/api/admin/competitions', '/api/admin/name-map', '/api/admin/match-rules']) {
    const fromPhone = await req(`${phone}${p}`);
    const noSession = await req(`${owner}${p}`);
    if (fromPhone.status === 403 && noSession.status === 401) pass(`${p} from a phone / without a session`, '403 / 401');
    else fail(`${p} from a phone / without a session`, `${fromPhone.status} / ${noSession.status}`);
  }
}

// ---------------------------------------------------------------- 4. the source, reachable or not
async function theSource() {
  heading(OFFLINE ? '4. Without the internet (football-data.org blocked or cut)' : '4. The source from the server');
  const reach = await sourceReachable();
  if (!OFFLINE) {
    if (!hasToken) info('football-data.org from the server', `${reach.ok ? 'reachable' : 'not reachable'} (${reach.detail}); no token, nothing is fetched`);
    else if (reach.ok) pass('football-data.org from the server', `reachable (${reach.detail})`);
    else fail('football-data.org from the server', `not reachable (${reach.detail}): is the internet up, or the test block still on? (verify-us8.ps1 -UnblockSource)`);
    if (card && !card.hidden) {
      fs.mkdirSync(OUT, { recursive: true });
      fs.writeFileSync(SNAPSHOT, JSON.stringify({ day: yemenDay(nowS()), at: new Date().toISOString(), updatedAt: card.updatedAt, matches: card.matches.map((m) => ({ id: m.id, home: m.home, away: m.away })) }, null, 2));
      info('What the card shows, kept', 'logs\\verify\\us8-card.json (the run with -Offline compares)');
    }
    return;
  }
  if (reach.ok) fail('football-data.org from the server', `still reachable (${reach.detail}): the block is not in effect (verify-us8.ps1 -BlockSource, as administrator)`);
  else pass('football-data.org from the server', `not reachable (${reach.detail}), as wanted for this test`);

  if (!card || card.hidden) {
    warn('The card without the internet', 'the card is hidden: switch it on to test this');
    return;
  }
  if (!card.matches.length) warn('The card without the internet', 'no match today to see');
  const before = fs.existsSync(SNAPSHOT) ? JSON.parse(fs.readFileSync(SNAPSHOT, 'utf8')) : null;
  if (!before) warn('Same matches as before the cut', 'no logs\\verify\\us8-card.json: run verify-us8.ps1 once before blocking');
  else if (before.day !== yemenDay(nowS())) info('Same matches as before the cut', `the kept card is from ${before.day}, not today: nothing to compare`);
  else {
    const now = new Set(card.matches.map((m) => m.id));
    const gone = before.matches.filter((m) => !now.has(m.id));
    if (gone.length) fail('Same matches as before the cut', `${gone.length} gone: ${gone.slice(0, 3).map((m) => `${m.home} - ${m.away}`).join(', ')}`);
    else pass('Same matches as before the cut', `all ${before.matches.length} still shown (kept ${before.at.slice(11, 16)} UTC)`);
  }

  const s = state();
  if (hasToken) {
    const failedAfter = s?.last_error && (s.last_ok_at === null || Number(s.last_error_at) > Number(s.last_ok_at));
    if (failedAfter) pass('The failure is recorded', `${ago(Number(s.last_error_at))}: ${s.last_error}`);
    else info('The failure is recorded', 'not yet: the next fetch is within 15 minutes (5 during a match); run this again then');
    const okAt = s?.last_ok_at ? Number(s.last_ok_at) : null;
    const minutes = okAt ? Math.floor((nowS() - okAt) / 60) : null;
    if (minutes === null) info('"May be old"', `stale: ${card.stale}`);
    else if (minutes > STALE_AFTER_MIN) {
      if (card.stale) pass('"May be old"', `shown: ${minutes} minutes since the last good fetch, "last update" still says it`);
      else fail('"May be old"', `${minutes} minutes since the last good fetch, but the card does not say it`);
    } else info('"May be old"', `not yet (${minutes} of ${STALE_AFTER_MIN} minutes): run this again in ${STALE_AFTER_MIN - minutes + 1} minutes to see it`);
  } else info('"May be old"', 'no token: manual matches are never marked old');
}

// ---------------------------------------------------------------- run
try {
  if (database()) {
    await asPhone().catch((e) => fail('phone stopped', e.message));
    const username = openSession();
    if (!username) fail('An admin account', 'none: run backend\\dist\\admin\\set-password.js first');
    else await asOwner().catch((e) => fail('owner stopped', e.message));
    await theSource().catch((e) => fail('source check stopped', e.message));
  }
} catch (e) {
  fail('us8 stopped', e.message);
} finally {
  closeSession();
}
const ok = finish('us8', { port, lan, offline: OFFLINE }, OUT);
process.exit(ok ? 0 : 1);
