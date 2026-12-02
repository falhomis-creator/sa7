// T064 — User story 2 on the server (run by verify-us2.ps1, task T065). Reads and asks; changes
// nothing (one route b session is opened for its list, then ended).
//   node deploy\verify\us2.mjs [--port 8088]
//
//   1. The portal's Jellyfin account (FR-201): its permissions as Jellyfin keeps them (read with the
//      admin key) and as the account itself sees them; Jellyfin refuses it the admin pages and the
//      download link.
//   2. Jellyfin and the backend out of reach (FR-202): neither answers on the server's network
//      addresses; nginx hands out nothing of Jellyfin's; no key, token or password from .env is in
//      a page, a script, an API answer or a route b list that a phone receives.
//   3. A video link and who may use it (FR-203, FR-206, FR-208): a real link answers a browser;
//      download programs, the same link from another address, a changed link and an expired one are
//      refused with the right answer, and the refusals are counted in blocked_log.
//   The 3-connection limit and the speed are checked by verify-foundation (T061); the phones by
//   checklist-us2.md. Secrets are never printed: only the names of the .env keys.
//
// Requests go through nginx from the server's own LAN address, so the backend sees a phone.
// Results also in C:\Sa7Portal\logs\verify\us2.txt and .json.

import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ROOT, fail, finish, heading, info, jfFetch, pass, readEnv, sleep, warn } from './lib/common.mjs';
import { policyProblems } from './lib/portal-policy.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : def;
};
const env = readEnv();
const port = Number(arg('port', env.SA7_PUBLIC_PORT || 8088));
const backendPort = Number(env.SA7_PORT || 8787);
const jfPort = Number(new URL(env.JELLYFIN_URL || 'http://127.0.0.1:8096').port || 8096);
const OUT = path.join(ROOT, 'logs', 'verify');
const DB = path.join(ROOT, 'data', 'sa7.db');

const CHROME = 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
/** One of each family in the default list (stream/blocklist.ts); the owner may change the list in /admin. */
const DOWNLOADERS = [
  ['IDM', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; Trident/7.0; rv:11.0) like Gecko IDM/6.42'],
  ['1DM', '1DM/16.3 (Android 13)'],
  ['ADM', 'ADM/14.0.6 (Linux; Android 12)'],
  ['wget', 'Wget/1.21.4'],
  ['curl', 'curl/8.4.0'],
  ['aria2', 'aria2/1.37.0'],
];
const ANDROID = { containers: ['mp4', 'm4v', 'webm'], video: ['h264', 'vp8', 'vp9'], audio: ['aac', 'mp3', 'opus', 'vorbis', 'flac'], hls: 'mse', device: 'android' };

const lans = Object.values(os.networkInterfaces())
  .flat()
  .filter((a) => a && a.family === 'IPv4' && !a.internal)
  .map((a) => a.address);
const lan = lans.find((a) => a.startsWith('192.168.76.')) ?? lans[0] ?? null;
const base = `http://${lan ?? '127.0.0.1'}:${port}`;
const abs = (u) => (u.startsWith('http') ? u : `${base}${u}`);

async function req(url, { method = 'GET', body, headers = {}, timeoutMs = 20000 } = {}) {
  const res = await fetch(url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: res.status, headers: res.headers, text, json };
}
/** The status and at most a few bytes: a refused request has a short body, an allowed one is cut. */
async function peek(url, headers = {}) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 15000);
  try {
    const res = await fetch(url, { headers: { Range: 'bytes=0-99', ...headers }, signal: ctl.signal });
    ctl.abort();
    return res.status;
  } finally {
    clearTimeout(t);
  }
}
const play = (itemId, more = {}) =>
  req(`${base}/api/play/${itemId}`, { method: 'POST', body: { sourceId: null, caps: ANDROID, prefer: 'auto', audioIndex: null, subtitleIndex: null, startS: 0, ...more }, timeoutMs: 60000 });
const stop = (playId) => fetch(`${base}/api/play/stop`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ playId }) }).catch(() => undefined);

/** 'open', 'refused' or 'no answer' for a TCP connection to address:port. */
function tcp(host, p) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port: p });
    const done = (v) => {
      s.destroy();
      resolve(v);
    };
    s.setTimeout(3000, () => done('no answer'));
    s.once('connect', () => done('open'));
    s.once('error', (e) => done(e.code === 'ECONNREFUSED' ? 'refused' : `no answer (${e.code})`));
  });
}

function openDb() {
  if (!fs.existsSync(DB)) return null;
  return new DatabaseSync(DB, { readOnly: true });
}

/** Active files, first of each title, chosen the way us1.mjs does. */
function candidates(db, where) {
  return db
    .prepare(
      `SELECT f.id AS fileId, f.jf_item_id AS jfItem, COALESCE(e.jf_id, t.jf_id) AS item, t.jf_id AS title, t.name AS name
       FROM media_files f JOIN titles t ON t.id = f.title_id JOIN sections s ON s.id = t.section_id LEFT JOIN episodes e ON e.id = f.episode_id
       WHERE s.status = 'active' AND f.streams_known = 1 AND f.version_index = 0 AND ${where}
       ORDER BY f.id LIMIT 30`,
    )
    .all();
}
const MP4 = "f.container IN ('mp4','m4v') AND f.video_codec IN ('h264','avc') AND IFNULL(f.bit_depth, 8) <= 8";
const MKV = "f.container = 'mkv' AND f.video_codec IN ('h264','avc') AND IFNULL(f.bit_depth, 8) <= 8";

// ---------------------------------------------------------------- 1. the portal's account

async function account(db) {
  heading("1. The portal's Jellyfin account (FR-201)");
  const uid = env.JELLYFIN_PORTAL_USER_ID;
  const tok = env.JELLYFIN_PORTAL_TOKEN;
  const key = env.JELLYFIN_ADMIN_API_KEY;
  if (!uid || !tok) return fail('The account in .env', 'JELLYFIN_PORTAL_USER_ID or JELLYFIN_PORTAL_TOKEN missing: run deploy\\verify\\jf-setup.ps1');

  if (!key) warn('Permissions kept by Jellyfin', 'JELLYFIN_ADMIN_API_KEY not in .env: read as the account only (below)');
  else {
    const r = await jfFetch(`/Users/${uid}`, { token: key });
    if (!r.ok) fail('Permissions kept by Jellyfin', `HTTP ${r.status} for the account ${uid}`);
    else {
      const u = await r.json();
      const bad = policyProblems(u.Policy);
      if (bad.length) fail(`Permissions kept by Jellyfin (${u.Name})`, `${bad.map((b) => `${b.key} is ${b.have}, should be ${b.want}`).join('; ')} - run deploy\\verify\\jf-setup.ps1 to apply them again`);
      else pass(`Permissions kept by Jellyfin (${u.Name})`, 'play only: no admin, no downloads, no video transcoding, no deleting; audio conversion and remux on; hidden from the login screen');
    }
  }

  const me = await jfFetch('/Users/Me', { token: tok });
  if (me.status === 401) return fail('The portal token', 'refused (401): the token in .env no longer works - run deploy\\verify\\jf-setup.ps1');
  if (!me.ok) return fail('The account as it sees itself', `HTTP ${me.status}`);
  const meU = await me.json();
  const pol = meU.Policy ?? {};
  const own = [];
  if (pol.IsAdministrator !== false) own.push(`IsAdministrator ${pol.IsAdministrator}`);
  if (pol.EnableContentDownloading !== false) own.push(`EnableContentDownloading ${pol.EnableContentDownloading}`);
  if (pol.EnableVideoPlaybackTranscoding !== false) own.push(`EnableVideoPlaybackTranscoding ${pol.EnableVideoPlaybackTranscoding}`);
  if (own.length) fail(`The account as it sees itself (${meU.Name})`, own.join(', '));
  else pass(`The account as it sees itself (${meU.Name})`, 'not an administrator, no downloads, no video transcoding');
  if (key && uid.replace(/-/g, '').toLowerCase() !== String(meU.Id).replace(/-/g, '').toLowerCase())
    fail('The token and the account id in .env', 'the token belongs to another account - run deploy\\verify\\jf-setup.ps1');

  for (const p of ['/Library/VirtualFolders', '/Auth/Keys', '/System/Logs']) {
    const r = await jfFetch(p, { token: tok });
    if (r.status === 401 || r.status === 403) pass(`Admin page ${p} refused to the account`, `HTTP ${r.status}`);
    else fail(`Admin page ${p} refused to the account`, `HTTP ${r.status}`);
  }

  const row = db ? candidates(db, `${MP4} AND f.jf_item_id IS NOT NULL`)[0] : null;
  if (!row) return warn('The download link refused to the account', 'no active MP4 in the catalogue to try it on');
  const dl = await jfFetch(`/Items/${row.jfItem}/Download`, { token: tok, headers: { Range: 'bytes=0-0' }, timeoutMs: 15000 });
  dl.body?.cancel().catch(() => undefined);
  if (dl.status === 403 || dl.status === 401) pass('The download link refused to the account', `HTTP ${dl.status} for "${row.name}"`);
  else fail('The download link refused to the account', `HTTP ${dl.status} for "${row.name}": Jellyfin lets the account download`);
}

// ---------------------------------------------------------------- 2. out of reach

async function outOfReach(db) {
  heading('2. Jellyfin and the backend out of reach (FR-202)');
  if (!lans.length) warn('Network addresses', 'none found: the direct checks are skipped');
  for (const a of lans) {
    for (const [p, what] of [
      [jfPort, 'Jellyfin'],
      [backendPort, 'the backend'],
    ]) {
      const s = await tcp(a, p);
      if (s === 'open') fail(`${what} on ${a}:${p}`, 'answers on the network: subscribers could reach it (jf-bind-local.mjs, firewall.ps1)');
      else pass(`${what} on ${a}:${p}`, s);
    }
  }

  const JF_SIGNS = /"ServerName"\s*:|"ProductName"\s*:\s*"Jellyfin|<title>\s*Jellyfin/i;
  const leaks = [];
  for (const p of ['/System/Info/Public', '/Users/Public', '/web/index.html', '/Items', '/_jf/System/Info/Public', '/jellyfin/System/Info/Public', '/emby/System/Info/Public']) {
    const r = await req(`${base}${p}`).catch((e) => ({ status: 0, text: '', error: e.message }));
    if (JF_SIGNS.test(r.text)) leaks.push(`${p} (HTTP ${r.status})`);
  }
  if (leaks.length) fail('nginx hands out nothing of Jellyfin', `Jellyfin answers through ${leaks.join(', ')}`);
  else pass('nginx hands out nothing of Jellyfin', '7 Jellyfin paths tried, none answers with Jellyfin');

  // What a phone receives: the page, its scripts and styles, API answers, a video link, a route b list.
  const secrets = Object.entries(env).filter(([k, v]) => /TOKEN|KEY|PASSWORD|PASS|SECRET/i.test(k) && v && v.length >= 8);
  const texts = [];
  const add = (where, r) => r && typeof r.text === 'string' && texts.push({ where, text: r.text });
  const home = await req(`${base}/`);
  add('/', home);
  for (const m of home.text.matchAll(/(?:src|href)="(\/[^"]+\.(?:js|css))"/g)) add(m[1], await req(`${base}${m[1]}`));
  for (const p of ['/api/home', '/api/sections', `/api/search?q=${encodeURIComponent('حب')}`, '/api/health', '/api/vlc']) add(p, await req(`${base}${p}`));
  const a = db ? candidates(db, MP4)[0] : null;
  if (a) {
    add(`/api/titles/${a.title}`, await req(`${base}/api/titles/${a.title}`));
    add(`/api/play (route a)`, await play(a.item));
  }
  let bDone = false;
  for (const c of db ? candidates(db, MKV).slice(0, 8) : []) {
    const p = await play(c.item);
    if (p.json?.route !== 'b') continue;
    add('/api/play (route b)', p);
    const list = await req(abs(p.json.stream.url), { timeoutMs: 60000 }).catch(() => null);
    add('route b list', list);
    await stop(p.json.playId);
    bDone = true;
    break;
  }
  if (!bDone) info('Route b list', 'no MKV played by route b right now: that list is not checked');
  const found = [];
  for (const t of texts) {
    for (const [k, v] of secrets) if (t.text.includes(v)) found.push(`${k} in ${t.where}`);
    const m = /api_key=|X-Emby-Token|X-MediaBrowser-Token|MediaBrowser Token=|ApiKey=/i.exec(t.text);
    if (m) found.push(`"${m[0]}" in ${t.where}`);
  }
  const kb = Math.round(texts.reduce((n, t) => n + t.text.length, 0) / 1024);
  if (found.length) fail('No key or token in what a phone receives', found.join('; '));
  else pass('No key or token in what a phone receives', `${texts.length} answers (${kb} KB) checked against ${secrets.length} values from .env (${secrets.map(([k]) => k).join(', ')})`);
}

// ---------------------------------------------------------------- 3. the link and who may use it

/** Yemen's day (UTC+3), as blocked_log writes it. */
const yemenDay = () => new Date(Date.now() + 3 * 3600e3).toISOString().slice(0, 10);
function refusals(db) {
  const out = {};
  try {
    for (const r of db.prepare('SELECT reason, SUM(count) AS n FROM blocked_log WHERE day = ? GROUP BY reason').all(yemenDay())) out[r.reason] = Number(r.n);
  } catch {
    // table missing: reported below
  }
  return out;
}

/** The same grant with another expiry, signed with SA7_GRANT_SECRET (playback/grants.ts, contract 4.1). */
function withExpiry(grant, expires) {
  const p = Buffer.from(grant.split('.')[0], 'base64url');
  p.writeUInt32BE(expires, 6);
  const sig = crypto.createHmac('sha256', env.SA7_GRANT_SECRET).update(p).digest().subarray(0, 16);
  return `${p.toString('base64url')}.${sig.toString('base64url')}`;
}

async function theLink(db) {
  heading('3. A video link and who may use it (FR-203, FR-206, FR-208)');
  if (!db) return fail('The catalogue', `${DB} not found`);
  let p = null;
  let name = '';
  for (const c of candidates(db, MP4).slice(0, 10)) {
    const r = await play(c.item);
    if (r.json?.route === 'a') {
      p = r.json;
      name = c.name;
      break;
    }
  }
  if (!p) return fail('A route a link', 'no active MP4 plays by route a right now');
  const url = p.stream.url;
  const m = /^\/s\/([^/]+)\/(.+)$/.exec(url);
  if (!m) return fail('A route a link', `unexpected shape ${url.slice(0, 12)}...`);
  info('The link', `"${name}", route a`);
  const before = refusals(db);

  const ok = await peek(abs(url), { 'User-Agent': CHROME });
  if (ok === 206 || ok === 200) pass('A browser on the phone', `HTTP ${ok}`);
  else if (ok === 503) warn('A browser on the phone', 'HTTP 503: maintenance is on, the refusals below say nothing');
  else fail('A browser on the phone', `HTTP ${ok}`);

  let agents = 0;
  for (const [what, ua] of DOWNLOADERS) {
    const s = await peek(abs(url), { 'User-Agent': ua });
    if (s === 403) {
      agents++;
      pass(`${what} refused`, 'HTTP 403');
    } else fail(`${what} refused`, `HTTP ${s}: is it still in the list in /admin?`);
  }

  const other = await peek(`http://127.0.0.1:${port}${url}`, { 'User-Agent': CHROME });
  if (other === 403) pass('The same link from another address', 'HTTP 403 (asked from 127.0.0.1, given to the LAN address)');
  else fail('The same link from another address', `HTTP ${other}`);

  const g = m[1];
  const flipped = g.slice(0, -1) + (g.endsWith('A') ? 'B' : 'A');
  const changed = await peek(abs(`/s/${flipped}/${m[2]}`), { 'User-Agent': CHROME });
  if (changed === 403) pass('A changed link', 'HTTP 403');
  else fail('A changed link', `HTTP ${changed}`);

  let expiredTried = false;
  if (!env.SA7_GRANT_SECRET) warn('An expired link', 'SA7_GRANT_SECRET not in .env: not tried');
  else {
    const old = withExpiry(g, Math.floor(Date.now() / 1000) - 60);
    const ex = await peek(abs(`/s/${old}/${m[2]}`), { 'User-Agent': CHROME });
    expiredTried = true;
    if (ex === 410) pass('An expired link', 'HTTP 410 (the same link, ended a minute ago)');
    else fail('An expired link', `HTTP ${ex}`);
  }

  await sleep(6500); // blocked_log is written every 5 seconds (stream/blocked.ts)
  const after = refusals(db);
  const grew = (r) => (after[r] ?? 0) - (before[r] ?? 0);
  const want = { blocked_agent: agents, ip_mismatch: 1, bad_grant: 1, ...(expiredTried ? { expired: 1 } : {}) };
  const short = Object.entries(want).filter(([r, n]) => grew(r) < n);
  const got = Object.keys(want).map((r) => `${r} +${grew(r)}`).join(', ');
  if (short.length) fail('The refusals counted for /admin (blocked_log)', `${got}; expected at least ${short.map(([r, n]) => `${r} +${n}`).join(', ')}`);
  else pass('The refusals counted for /admin (blocked_log)', got);
}

const db = openDb();
try {
  for (const step of [account, outOfReach, theLink]) await step(db).catch((e) => fail(`${step.name} stopped`, e.message));
} finally {
  db?.close();
}
const ok = finish('us2', { port, lan }, OUT);
process.exit(ok ? 0 : 1);
