// T108 — User story 9 on the server: "most watched today" and "suggest me an evening" (run by
// verify-us9.ps1).
//   node deploy\verify\us9.mjs [--port 80]
//
// It reads and asks only. The one thing it writes to the database is its own admin session
// (15 minutes), removed at the end. It plays nothing and sends no viewing: what it counts is what
// the subscribers did.
//   1. the database: migration 005_stats and its copy; the viewings of the last 24 hours and 30
//      days (and whether the nightly clean-up keeps 30 days); that they hold no address; whether
//      the subscribers' real addresses reach the server (several devices, not one behind NAT);
//      the picks, the genres, the two settings
//   2. what a phone gets through nginx: "most watched" checked work by work against the database,
//      the home page, the options of the suggestion, suggestions by "anything", by a genre and by
//      a section, by several genres, by several sections and by both together (the multi-select
//      of 2026-12-04), "another" five times without a repeat, the share of picks and trending, a
//      live channel's page opened by its link (l1)
//   3. what the owner gets on the server: the picks and the genres pages' data, the two settings
//      in use; the owner's routes refused from a phone and without a session
// The phone side is the checklist: deploy/verify/checklist-us9.md.
// Results also in C:\Sa7Portal\logs\verify\us9.txt and .json.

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
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('--port must be a port number');
  process.exit(2);
}
const OUT = path.join(ROOT, 'logs', 'verify');
const DB = path.join(ROOT, 'data', 'sa7.db');
const BACKUPS = path.join(ROOT, 'data', 'backups');
const DAY = 86_400;
const KEEP_DAYS = 30;
const TRENDING_MAX = 10;
const TRENDING_MIN_TITLES = 3;
const CHROME = 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const lans = Object.values(os.networkInterfaces())
  .flat()
  .filter((a) => a && a.family === 'IPv4' && !a.internal)
  .map((a) => a.address);
const lan = lans.find((a) => a.startsWith('192.168.76.')) ?? lans[0] ?? null;
/** As a phone (the server's LAN address) and as the owner on the server (127.0.0.1). */
const phone = `http://${lan ?? '127.0.0.1'}${port === 80 ? '' : `:${port}`}`;
const owner = `http://127.0.0.1:${port}`;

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
const nowS = () => Math.floor(Date.now() / 1000);
const isId = (v) => typeof v === 'string' && /^[0-9a-f]{32}$/.test(v);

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
  db.prepare("INSERT INTO admin_sessions (id_hash, user_id, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, '127.0.0.1', 'deploy/verify/us9.mjs')").run(sha256(token), u.id, now, now, now + 900);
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
const setting = (key, def) => {
  const v = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
  if (v === undefined) return def;
  try {
    return JSON.parse(v);
  } catch {
    return def;
  }
};

// ---------------------------------------------------------------- 1. the database
function database() {
  heading('1. The database of this build (migration 005_stats)');
  if (!fs.existsSync(DB)) {
    fail('data\\sa7.db', `${DB} not found`);
    return false;
  }
  db = new DatabaseSync(DB);
  db.exec('PRAGMA busy_timeout = 5000');
  const done = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()
    ? db.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version').all()
    : [];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('view_events', 'live_views', 'picks')").all();
  const m5 = done.find((m) => Number(m.version) === 5);
  if (!m5 || tables.length !== 3) {
    fail('Migration 005_stats', `not applied (found: ${done.map((m) => m.version).join(', ') || 'none'}): git pull, then deploy.ps1, then run this again`);
    return false;
  }
  pass('Migration 005_stats', `applied ${new Date(Number(m5.applied_at) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC; tables view_events, live_views, picks`);
  // 003, 004 and 005 may come with the same deploy: one copy, before the first of them
  const copies = fs.existsSync(BACKUPS) ? fs.readdirSync(BACKUPS).filter((f) => /before-00[345]\.db$/.test(f)).sort() : [];
  if (copies.length) pass('The copy before migrating', `data\\backups\\${copies.at(-1)}`);
  else warn('The copy before migrating', 'no data\\backups\\*-before-003/004/005.db: was the database new?');

  const now = nowS();
  const day = db.prepare('SELECT count(*) AS n, count(DISTINCT client_hash) AS devices, count(DISTINCT title_jf_id) AS titles FROM view_events WHERE started_at > ?').get(now - DAY);
  const month = db.prepare('SELECT count(*) AS n, count(DISTINCT client_hash) AS devices, min(started_at) AS oldest FROM view_events').get();
  const live = db.prepare('SELECT count(*) AS n, count(DISTINCT client_hash) AS devices FROM live_views WHERE started_at > ?').get(now - DAY);
  if (Number(month.n) === 0) warn('Viewings', 'none yet: play a few works from phones (checklist part A) and run this again');
  else pass('Viewings', `last 24 hours: ${day.n} viewing(s) of ${day.titles} work(s) by ${day.devices} device(s); kept: ${month.n} by ${month.devices} device(s)`);
  info('Live channel viewings, last 24 hours', `${live.n} by ${live.devices} device(s)`);
  const byDevice = db.prepare('SELECT device, count(*) AS n FROM view_events WHERE started_at > ? GROUP BY device ORDER BY n DESC').all(now - DAY);
  const byRoute = db.prepare('SELECT route, count(*) AS n FROM view_events WHERE started_at > ? GROUP BY route ORDER BY route').all(now - DAY);
  if (byDevice.length) info('By device / by route (24 h)', `${byDevice.map((r) => `${r.device} ${r.n}`).join(', ')} / ${byRoute.map((r) => `${r.route} ${r.n}`).join(', ')}`);

  // NAT (B1 in spec.md, settled in research.md): with the server exempted, each subscriber is his own address
  if (Number(day.n) >= 10 && Number(day.devices) === 1) fail('Real addresses', `${day.n} viewings in 24 hours, all from one address: the subscribers reach the server through NAT, so "most watched" cannot count them (the MikroTik exemption, T001)`);
  else if (Number(day.devices) >= 2) pass('Real addresses', `${day.devices} different addresses in 24 hours: each phone is counted on its own`);
  else info('Real addresses', 'not enough viewings yet to tell');

  // FR-803: no address kept, and 30 days only
  const badHash = db.prepare("SELECT count(*) AS n FROM (SELECT client_hash FROM view_events UNION ALL SELECT client_hash FROM live_views) WHERE length(client_hash) <> 16 OR client_hash GLOB '*[^0-9a-f]*'").get().n;
  if (Number(badHash) === 0) pass('No address kept', 'every viewing holds a 16-character disguise, not an address');
  else fail('No address kept', `${badHash} viewing(s) with something else than the disguise`);
  if (month.oldest !== null && now - Number(month.oldest) > (KEEP_DAYS + 1) * DAY) warn('30 days kept', `the oldest viewing is ${Math.floor((now - Number(month.oldest)) / DAY)} days old: does the nightly clean-up run?`);
  else if (month.oldest !== null) pass('30 days kept', `the oldest viewing is ${Math.floor((now - Number(month.oldest)) / DAY)} day(s) old`);

  const picks = db.prepare('SELECT count(*) AS n, sum(active) AS on_ FROM picks').get();
  const gone = db.prepare('SELECT count(*) AS n FROM picks p WHERE NOT EXISTS (SELECT 1 FROM titles t WHERE t.jf_id = p.title_jf_id)').get().n;
  if (Number(picks.n) === 0) warn('Picks', 'none yet: the works with no rating (the Yemeni ones) are suggested only from /admin/picks or "most watched"');
  else pass('Picks', `${picks.n} (${picks.on_ ?? 0} on)${Number(gone) ? `; ${gone} no longer in the library` : ''}`);

  const g = db.prepare("SELECT count(*) AS n, sum(label IS NOT NULL) AS labelled, sum(suggest = 0) AS out_, sum(label IS NULL AND name NOT GLOB '*[^ -~]*') AS english FROM genres").get();
  info('Genres', `${g.n}: ${g.labelled ?? 0} with an Arabic name of yours, ${g.english ?? 0} still shown in English, ${g.out_ ?? 0} left out of the suggestion`);
  info('Settings', `trending.min_devices = ${setting('trending.min_devices', 3)}, suggest.min_rating = ${setting('suggest.min_rating', 7)}`);
  return true;
}

// ---------------------------------------------------------------- 2. as a phone
async function asPhone() {
  heading(`2. What a phone gets through nginx (${phone})`);
  const now = nowS();
  const minDevices = setting('trending.min_devices', 3);

  // "most watched today"
  const t = await req(`${phone}/api/trending`);
  if (t.status !== 200 || !Array.isArray(t.json?.items)) {
    fail('GET /api/trending', `HTTP ${t.status} ${t.json?.error?.code ?? ''}`);
  } else {
    const items = t.json.items;
    const cache = t.headers.get('cache-control') ?? '';
    if (cache.includes('no-store') && !t.headers.get('etag')) pass('GET /api/trending', `answers; Cache-Control ${cache}, no ETag`);
    else fail('GET /api/trending', `Cache-Control "${cache}", ETag ${t.headers.get('etag') ?? 'none'} (should be no-store, none)`);
    const bad = [];
    if (items.length > TRENDING_MAX) bad.push(`${items.length} works (${TRENDING_MAX} at most)`);
    if (items.length > 0 && items.length < TRENDING_MIN_TITLES) bad.push(`${items.length} works (a row needs ${TRENDING_MIN_TITLES})`);
    const count = db.prepare('SELECT count(DISTINCT client_hash) AS n FROM view_events WHERE title_jf_id = ? AND started_at > ?');
    let last = Infinity;
    for (const it of items) {
      if (!isId(it.id) || typeof it.devices !== 'number') bad.push(`a card without id or devices: ${JSON.stringify(it).slice(0, 80)}`);
      if (it.devices < minDevices) bad.push(`${it.name}: ${it.devices} device(s), under ${minDevices}`);
      if (it.devices > last) bad.push(`${it.name}: out of order`);
      last = it.devices;
      // the database a moment later can only have as many or more
      const n = Number(count.get(it.id, now - DAY - 60).n);
      if (n < it.devices) bad.push(`${it.name}: ${it.devices} device(s) in the answer, ${n} in the database`);
    }
    if (bad.length) fail('Each work of the row', bad.slice(0, 5).join('; '));
    else if (items.length) pass('Each work of the row', `${items.length} work(s), most devices first, each counted as the database counts it`);
    else {
      const eligible = db
        .prepare('SELECT count(*) AS n FROM (SELECT title_jf_id FROM view_events WHERE started_at > ? GROUP BY title_jf_id HAVING count(DISTINCT client_hash) >= ?)')
        .get(now - DAY, minDevices).n;
      info('The row', `empty: ${eligible} work(s) reach ${minDevices} device(s) in 24 hours (a row needs ${TRENDING_MIN_TITLES}; hidden works and sections left out do not count)`);
    }
    for (const [i, it] of items.entries()) info(`  ${i + 1}.`, `${it.name} (${it.devices} device(s))`);
  }

  const home = await req(`${phone}/api/home`);
  if (home.status === 200 && home.json?.trending === null && home.json?.suggestEnabled === true) pass('/api/home', 'trending stays null (the row asks its own route), suggestEnabled true');
  else fail('/api/home', `HTTP ${home.status}, trending ${JSON.stringify(home.json?.trending)}, suggestEnabled ${home.json?.suggestEnabled}`);

  // "suggest me an evening": the options
  const o = await req(`${phone}/api/suggest/options`);
  if (o.status !== 200 || typeof o.json?.total !== 'number') {
    fail('GET /api/suggest/options', `HTTP ${o.status} ${o.json?.error?.code ?? ''}`);
    return;
  }
  const opts = o.json;
  const offGenres = new Set(db.prepare('SELECT id FROM genres WHERE suggest = 0').all().map((r) => Number(r.id)));
  const leaked = opts.genres.filter((x) => offGenres.has(x.id));
  if (leaked.length) fail('The options', `genre(s) you left out are offered: ${leaked.map((x) => x.label).join(', ')}`);
  else if (opts.total === 0) warn('The options', 'nothing to suggest: no work rated at or above the threshold, no pick, no trending row');
  else pass('The options', `${opts.total} work(s) to suggest; ${opts.genres.length} genre(s): ${opts.genres.slice(0, 8).map((x) => `${x.label} ${x.count}`).join(', ')}${opts.genres.length > 8 ? ', ...' : ''}; ${opts.sections.length} section(s)`);
  if (opts.total === 0) return;

  // "anything", five times with "another": no repeat while there are enough
  const seen = [];
  const because = { pick: 0, trending: 0, rating: 0 };
  const bad = [];
  for (let i = 0; i < 5; i++) {
    const q = seen.length ? `?exclude=${[...seen].reverse().join(',')}` : '';
    const r = await req(`${phone}/api/suggest${q}`);
    const it = r.json?.item;
    if (r.status !== 200 || !it) {
      bad.push(`try ${i + 1}: HTTP ${r.status} ${r.json?.error?.code ?? 'no work'}`);
      break;
    }
    if (r.headers.get('cache-control')?.includes('no-store') !== true) bad.push('not no-store');
    if (!['pick', 'trending', 'rating'].includes(it.because)) bad.push(`${it.name}: because "${it.because}"`);
    if (it.because === 'rating' && !(it.rating >= setting('suggest.min_rating', 7))) bad.push(`${it.name}: rated ${it.rating}, under the threshold`);
    seen.push(it.id);
  }
  const distinct = new Set(seen).size;
  if (bad.length) fail('"Anything" and "another" x5', bad.slice(0, 4).join('; '));
  else if (distinct === Math.min(5, opts.total)) pass('"Anything" and "another" x5', `${distinct} different work(s), no repeat`);
  else fail('"Anything" and "another" x5', `${distinct} different in ${seen.length} (${opts.total} to choose from)`);

  // a genre and a section: what comes belongs to them
  const inGenre = db.prepare('SELECT 1 FROM title_genres tg JOIN titles t ON t.id = tg.title_id WHERE t.jf_id = ? AND tg.genre_id = ?');
  for (const g of opts.genres.slice(0, 3)) {
    const r = await req(`${phone}/api/suggest?genres=${g.id}`);
    const it = r.json?.item;
    if (r.status === 200 && it && inGenre.get(it.id, g.id) && r.json.poolSize === g.count) pass(`Genre "${g.label}"`, `${it.name} (of ${g.count})`);
    else fail(`Genre "${g.label}"`, `HTTP ${r.status}: ${it ? `${it.name}, ${inGenre.get(it.id, g.id) ? 'in it' : 'NOT in it'}, pool ${r.json.poolSize} / ${g.count}` : 'no work'}`);
  }
  for (const s of opts.sections.slice(0, 3)) {
    const r = await req(`${phone}/api/suggest?sections=${s.id}`);
    const it = r.json?.item;
    if (r.status === 200 && it && it.sectionId === s.id && r.json.poolSize === s.count) pass(`Section "${s.name}"`, `${it.name} (of ${s.count})`);
    else fail(`Section "${s.name}"`, `HTTP ${r.status}: ${it ? `${it.name} of section ${it.sectionId}, pool ${r.json.poolSize} / ${s.count}` : 'no work'}`);
  }
  // several at once (the owner's change of 2026-12-04): "or" within a list, "and" between the two
  const [g1, g2] = opts.genres;
  const [s1, s2] = opts.sections;
  if (g1 && g2) {
    const r = await req(`${phone}/api/suggest?genres=${g1.id},${g2.id}`);
    const it = r.json?.item;
    const n = r.json?.poolSize;
    const inEither = it && (inGenre.get(it.id, g1.id) || inGenre.get(it.id, g2.id));
    // a work with both genres is counted once: between the larger of the two and their sum
    if (r.status === 200 && inEither && n >= Math.max(g1.count, g2.count) && n <= g1.count + g2.count) pass(`Genres "${g1.label}" or "${g2.label}"`, `${it.name} (of ${n}; ${g1.count} and ${g2.count} alone)`);
    else fail(`Genres "${g1.label}" or "${g2.label}"`, `HTTP ${r.status} ${r.json?.error?.code ?? ''}: ${it ? `${it.name}, ${inEither ? 'in one of them' : 'in NEITHER'}, pool ${n} (${g1.count} and ${g2.count} alone)` : 'no work'}`);
  }
  if (s1 && s2) {
    const r = await req(`${phone}/api/suggest?sections=${s1.id},${s2.id}`);
    const it = r.json?.item;
    if (r.status === 200 && it && [s1.id, s2.id].includes(it.sectionId) && r.json.poolSize === s1.count + s2.count) pass(`Sections "${s1.name}" or "${s2.name}"`, `${it.name} (of ${r.json.poolSize})`);
    else fail(`Sections "${s1.name}" or "${s2.name}"`, `HTTP ${r.status} ${r.json?.error?.code ?? ''}: ${it ? `${it.name} of section ${it.sectionId}, pool ${r.json.poolSize} / ${s1.count + s2.count}` : 'no work'}`);
  }
  if (g1 && s1) {
    const r = await req(`${phone}/api/suggest?genres=${g1.id}&sections=${s1.id}`);
    const it = r.json?.item;
    const n = r.json?.poolSize;
    const old = await req(`${phone}/api/suggest?genre=${g1.id}&section=${s1.id}`);
    const bad = [];
    if (r.status !== 200) bad.push(`HTTP ${r.status} ${r.json?.error?.code ?? ''}: is this backend older than the multi-select?`);
    else {
      if (!(n <= Math.min(g1.count, s1.count))) bad.push(`pool ${n}, more than the genre (${g1.count}) or the section (${s1.count}) alone`);
      if (it && !(it.sectionId === s1.id && inGenre.get(it.id, g1.id))) bad.push(`${it.name} is not in both`);
      if (!it && n !== 0) bad.push(`no work with a pool of ${n}`);
      if (old.status !== 200 || old.json?.poolSize !== n) bad.push(`the older spelling (genre=, section=) answers HTTP ${old.status} with a pool of ${old.json?.poolSize}, not ${n}`);
    }
    if (bad.length) fail(`Genre "${g1.label}" and section "${s1.name}" together`, bad.join('; '));
    else pass(`Genre "${g1.label}" and section "${s1.name}" together`, it ? `${it.name} (of ${n}); the older spelling answers the same` : 'nothing carries both, and the answer says so; the older spelling answers the same');
  }
  const wrong = await req(`${phone}/api/suggest?genres=1,x`);
  if (wrong.status === 422) pass('A list with something that is not a number', '422, as it should');
  else fail('A list with something that is not a number', `HTTP ${wrong.status} (should be 422)`);

  // the share of the recommended (the owner's choice: one in three while any is left)
  const recommended = Number(db.prepare('SELECT count(*) AS n FROM picks WHERE active = 1').get().n) + (await req(`${phone}/api/trending`)).json?.items?.length;
  for (let i = 0; i < 30; i++) {
    const r = await req(`${phone}/api/suggest`);
    const b = r.json?.item?.because;
    if (b in because) because[b]++;
  }
  const rec = because.pick + because.trending;
  if (recommended > 0) info('30 suggestions of "anything"', `${because.pick} from the picks, ${because.trending} from "most watched", ${because.rating} rated (about 10 of 30 are expected from the first two while any is left)`);
  else info('30 suggestions of "anything"', `all rated (${because.rating}): no pick on and no trending row yet`);
  if (recommended > 0 && rec === 0) warn('The share of picks and trending', 'none in 30: are the picks visible to subscribers, and do they match?');

  // l1: a channel's page by its link
  const ch = await req(`${phone}/api/live/channels`);
  const first = ch.json?.channels?.[0];
  if (first) {
    const page = await req(`${phone}/live/${first.id}`);
    if (page.status === 200 && /<div id="root"/.test(page.text)) pass(`/live/${first.id} by its link (l1)`, 'the portal\'s page, not a 404');
    else fail(`/live/${first.id} by its link (l1)`, `HTTP ${page.status}: deploy the nginx files and reload nginx`);
  } else info('A channel\'s page by its link (l1)', 'no visible channel to try');
  const ev = await req(`${phone}/api/events/view`, { method: 'POST', body: {} });
  if (ev.status === 422) pass('POST /api/events/view', 'there (an empty body is refused with 422; nothing written)');
  else fail('POST /api/events/view', `HTTP ${ev.status} (should be 422 for an empty body)`);
}

// ---------------------------------------------------------------- 3. as the owner
async function asOwner() {
  heading('3. What the owner gets on the server (127.0.0.1)');
  let r = await admin('/api/admin/settings');
  if (r.status === 200) {
    for (const k of ['trending.min_devices', 'suggest.min_rating']) {
      const since = r.json.meta?.[k]?.since ?? null;
      if (since) fail(k, `still marked "not in use yet (${since})": this backend is older than T105/T107`);
      else pass(k, `${r.json.values[k]} (the protection page)`);
    }
  } else fail('GET /api/admin/settings', `HTTP ${r.status}`);

  r = await admin('/api/admin/picks');
  if (r.status === 200) {
    const items = r.json.items;
    const hidden = items.filter((p) => p.title && !p.title.visible).length;
    const gone = items.filter((p) => !p.title).length;
    const suggested = items.filter((p) => p.active && p.title?.visible).length;
    pass('/api/admin/picks', `${items.length} pick(s), ${suggested} suggested now${hidden ? `, ${hidden} not visible to subscribers` : ''}${gone ? `, ${gone} no longer in the library` : ''}`);
  } else fail('/api/admin/picks', `HTTP ${r.status}`);

  r = await admin('/api/admin/genres');
  if (r.status === 200) {
    const items = r.json.items;
    const english = items.filter((g) => g.label === null && /^[\x20-\x7e]+$/.test(g.name));
    pass('/api/admin/genres', `${items.length} genre(s)`);
    if (english.length) info('Genres still in English', `${english.length}: ${english.slice(0, 10).map((g) => `${g.name} (${g.titles})`).join(', ')}${english.length > 10 ? ', ...' : ''} (the genres page)`);
  } else fail('/api/admin/genres', `HTTP ${r.status}`);

  for (const p of ['/api/admin/picks', '/api/admin/genres']) {
    const fromPhone = await req(`${phone}${p}`);
    const noSession = await req(`${owner}${p}`);
    if (fromPhone.status === 403 && noSession.status === 401) pass(`${p} from a phone / without a session`, '403 / 401');
    else fail(`${p} from a phone / without a session`, `${fromPhone.status} / ${noSession.status}`);
  }
}

// ---------------------------------------------------------------- run
try {
  if (database()) {
    await asPhone().catch((e) => fail('phone stopped', e.message));
    const username = openSession();
    if (!username) fail('An admin account', 'none: run backend\\dist\\admin\\set-password.js first');
    else await asOwner().catch((e) => fail('owner stopped', e.message));
  }
} catch (e) {
  fail('us9 stopped', e.message);
} finally {
  closeSession();
}
const ok = finish('us9', { port, lan }, OUT);
process.exit(ok ? 0 : 1);
