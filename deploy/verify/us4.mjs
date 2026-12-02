// T083 — User story 4 on the server: the live channels (run by verify-us4.ps1).
//   node deploy\verify\us4.mjs [--port 80] [--watch 30] [--expect 2] [--viewers 200 --seconds 60]
//
// It reads and asks only. The one thing it writes is its own admin session (15 minutes) in
// data\sa7.db, removed at the end: no password is asked or kept. Nothing is written in the live
// folder, and no channel is added, changed or stopped.
//   1. the database of this build (migration 002_live) and the checker of the channels
//   2. the live folder and the channels entered in /admin/channels (T079, T080)
//   3. what a phone gets: the list in the owner's order, the logos (T081)
//   4. every channel through nginx, as a phone: the playlist, its newest segment, and the playlist
//      moving for --watch seconds (FR-1401)
//   5. no connection limit and no permit on the channels, VLC is not turned away, and only
//      playlists and segments are served (FR-1406, contract 5.7)
// With --viewers N (a quiet time is not needed: it reads small files):
//   6. N viewers on the first channel for --seconds: each asks the playlist again and again and
//      takes every new segment, as a player does (FR-1405, SC-004)
// Results also in C:\Sa7Portal\logs\verify\us4.txt and .json.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NGINX_DIR, ROOT, fail, finish, heading, info, pass, percentile, readEnv, sleep, warn } from './lib/common.mjs';
import { newSegments, parsePlaylist, resolveUri } from './lib/hls-playlist.mjs';

function arg(name, def) {
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : def;
}
function whole(name, def, min, max) {
  const raw = String(arg(name, def));
  const n = Number(raw);
  if (!/^\d+$/.test(raw) || n < min || n > max) {
    console.error(`--${name} must be a whole number from ${min} to ${max} (got "${raw}")`);
    process.exit(2);
  }
  return n;
}
const env = readEnv();
const port = whole('port', env.SA7_PUBLIC_PORT || 8088, 1, 65535);
const WATCH_S = whole('watch', 30, 10, 300);
const EXPECT = whole('expect', 2, 0, 500);
const VIEWERS = whole('viewers', 0, 0, 2000);
const SECONDS = whole('seconds', 60, 10, 1800);
/** How long to wait for the checker's first verdict on a channel just added (two looks, a minute apart). */
const VERDICT_WAIT_MS = Number(process.env.SA7_US4_VERDICT_MS || 130_000);
/** The checker looks every 60 s: a state older than this means it is not running. */
const CHECK_FRESH_S = Number(process.env.SA7_US4_FRESH_S || 150);

const OUT = path.join(ROOT, 'logs', 'verify');
const DB = path.join(ROOT, 'data', 'sa7.db');
const LIVE_CONF = path.join(NGINX_DIR, 'conf', 'sa7-dynamic-live.conf');
const CHROME = 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const VLC = 'VLC/3.0.21 LibVLC/3.0.21';

const lans = Object.values(os.networkInterfaces())
  .flat()
  .filter((a) => a && a.family === 'IPv4' && !a.internal)
  .map((a) => a.address);
const lan = lans.find((a) => a.startsWith('192.168.76.')) ?? lans[0] ?? null;
/** As a phone (the server's LAN address) and as the owner on the server (127.0.0.1). */
const phone = `http://${lan ?? '127.0.0.1'}${port === 80 ? '' : `:${port}`}`;
const owner = `http://127.0.0.1:${port}`;

async function req(url, { headers = {}, timeoutMs = 20000, bytes = false } = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': CHROME, ...headers }, signal: AbortSignal.timeout(timeoutMs) });
  const buf = Buffer.from(await res.arrayBuffer());
  const text = bytes ? '' : buf.toString('utf8');
  let json = null;
  try {
    json = bytes ? null : JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: res.status, headers: res.headers, text, json, buf };
}

// ---------------------------------------------------------------- the session of this script
let db = null;
let token = null;
let cookie = '';
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
function openSession() {
  const u = db.prepare('SELECT id, username FROM admin_users ORDER BY id LIMIT 1').get();
  if (!u) return null;
  token = crypto.randomBytes(32).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  db.prepare("INSERT INTO admin_sessions (id_hash, user_id, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, '127.0.0.1', 'deploy/verify/us4.mjs')").run(sha256(token), u.id, now, now, now + 900);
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

// ---------------------------------------------------------------- 1. the database of this build
function database() {
  heading('1. The database of this build (migration 002_live)');
  if (!fs.existsSync(DB)) {
    fail('data\\sa7.db', `${DB} not found`);
    return false;
  }
  db = new DatabaseSync(DB);
  db.exec('PRAGMA busy_timeout = 5000');
  const done = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()
    ? db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all()
    : [];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('channels', 'channel_groups', 'channel_health')").all().map((r) => r.name);
  if (done.some((m) => Number(m.version) === 2) && tables.length === 3) {
    pass('Migration 002_live', `applied (${done.map((m) => `${m.version} ${m.name}`).join(', ')}); tables channels, channel_groups, channel_health`);
    return true;
  }
  fail('Migration 002_live', `not applied (found: ${done.map((m) => m.version).join(', ') || 'none'}): git pull, then deploy.ps1, then run this again`);
  return false;
}

// ---------------------------------------------------------------- 2. the folder and the channels
const ageS = (iso) => (iso ? Math.round((Date.now() - Date.parse(iso)) / 1000) : null);

async function entered() {
  heading('2. The live folder and the channels entered (T079, T080)');
  let r = await admin('/api/admin/channels');
  if (r.status !== 200) {
    fail('GET /api/admin/channels', `HTTP ${r.status} ${r.json?.error?.code ?? ''}`);
    return null;
  }
  const dir = r.json.liveDir;
  if (!dir.exists) fail('The live folder', `"${dir.path}" does not exist: set it on /admin/channels (the folder OSCastPro writes into)`);
  else if (!dir.files.length) warn('The live folder', `"${dir.path}" has no .m3u8 playlist: is OSCastPro writing there?`);
  else pass('The live folder', `"${dir.path}": ${dir.files.length} playlist(s): ${dir.files.slice(0, 8).join(', ')}${dir.files.length > 8 ? ', ...' : ''}`);

  const isLocal = (c) => c.sourceType === 'local';
  const shown = () => r.json.channels.filter((c) => c.visible);
  const unused = dir.files.filter((f) => !r.json.channels.some((c) => isLocal(c) && c.source === f));
  if (unused.length) info('  playlists not entered as channels', unused.slice(0, 8).join(', '));
  const all = r.json.channels;
  if (!shown().some(isLocal)) {
    fail('Channels entered', `${all.length} channel(s), none of them a shown channel from the live folder: add them on http://127.0.0.1:${port}/admin/channels`);
    return null;
  }
  const count = `${shown().length} shown (${shown().filter(isLocal).length} from the folder, ${shown().filter((c) => !isLocal(c)).length} at an outside address), ${all.length - shown().length} hidden, ${r.json.groups.length} group(s)`;
  if (shown().length < EXPECT) warn('Channels entered', `${count}; ${EXPECT} expected (--expect)`);
  else pass('Channels entered', count);

  // a channel just added has no verdict until the checker has looked twice
  const waiting = () => shown().filter((c) => isLocal(c) && c.status === 'unknown');
  if (waiting().length) {
    info('  waiting for the checker', `${waiting().map((c) => `"${c.name}"`).join(', ')}: no verdict yet (up to ${Math.round(VERDICT_WAIT_MS / 1000)} s)`);
    const until = Date.now() + VERDICT_WAIT_MS;
    while (waiting().length && Date.now() < until) {
      await sleep(Math.min(10_000, VERDICT_WAIT_MS / 5));
      const again = await admin('/api/admin/channels');
      if (again.status === 200) r = again;
    }
  }

  const groupName = (id) => r.json.groups.find((g) => g.id === id)?.name ?? 'no group';
  for (const c of shown()) {
    const what = `"${c.name}" (${groupName(c.groupId)})`;
    if (!c.logo) warn(`${what}: logo`, 'none: the name is shown on a coloured card instead');
    if (!isLocal(c)) {
      info(`${what}: outside address`, `${c.source}: not looked at by the checker nor by this script (owner decision k1)`);
      continue;
    }
    const age = ageS(c.checkedAt);
    if (c.status === 'ok' && age !== null && age <= CHECK_FRESH_S) pass(`${what}: the checker`, `working; looked ${age} s ago, last new segment ${ageS(c.lastChangeAt)} s ago`);
    else if (c.status === 'stalled') fail(`${what}: the checker`, `STOPPED: ${c.source} has not moved ${c.lastChangeAt ? `for ${ageS(c.lastChangeAt)} s` : 'since the first look'}`);
    else if (c.status === 'missing') fail(`${what}: the checker`, `${c.source} is not in the live folder`);
    else if (age === null || age > CHECK_FRESH_S) fail(`${what}: the checker`, `no look ${age === null ? 'yet' : `for ${age} s`}: it runs inside Sa7Backend every minute (see logs\\sync.log)`);
    else fail(`${what}: the checker`, `no verdict after ${Math.round(VERDICT_WAIT_MS / 1000)} s (state "${c.status}")`);
  }
  encoderStatus();
  const me = await admin('/api/admin/me');
  const open = me.json?.alerts?.channelsDown;
  if (me.status === 200 && typeof open === 'number') info('Alerts open in the panel', open ? `${open}: see /admin/channels (the "seen" button closes them)` : 'none');
  else fail('GET /api/admin/me', `HTTP ${me.status}; no alerts.channelsDown`);
  return { channels: shown(), local: shown().filter(isLocal) };
}

/** What the live encoder (service Sa7Live, deploy/live/encoder.mjs) says of itself, when it is the one writing the channels. */
function encoderStatus() {
  const file = path.join(ROOT, 'data', 'live-status.json');
  if (!fs.existsSync(file)) return info('The live encoder (Sa7Live)', 'not installed: the channels are written by another program (deploy\\live\\install-live.ps1)');
  let st;
  try {
    st = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return warn('The live encoder (Sa7Live)', `data\\live-status.json cannot be read: ${e.message}`);
  }
  const age = ageS(st.updatedAt);
  if (st.stopping || age === null || age > 60) return warn('The live encoder (Sa7Live)', `not running: its last word is ${age ?? '?'} s old${st.stopping ? ' and says it was stopped' : ''}`);
  for (const c of st.channels ?? []) {
    if (c.state === 'disabled') continue;
    const detail = `${c.state}${c.pid ? ` (pid ${c.pid})` : ''}, ${c.restarts} restart(s) since the service started${c.lastExit ? `; last end: ${c.lastExit.reason} after ${c.lastExit.ranS} s` : ''}`;
    if (c.state === 'running') info(`The live encoder: ${c.name}`, detail);
    else warn(`The live encoder: ${c.name}`, detail);
  }
}

// ---------------------------------------------------------------- 3. what a phone gets
async function phoneList(shown) {
  heading('3. What a phone gets (T081)');
  const r = await req(`${phone}/api/live/channels`);
  if (r.status === 503) return fail('GET /api/live/channels', `HTTP 503 ${r.json?.error?.code ?? ''}: maintenance is on and the live channels are not kept open`);
  if (r.status !== 200 || !Array.isArray(r.json?.channels)) return fail('GET /api/live/channels', `HTTP ${r.status}`);
  const got = r.json.channels.map((c) => c.id).join(',');
  const want = shown.map((c) => c.id).join(',');
  if (got === want) pass('The list', `${r.json.channels.length} channel(s) in the owner's order, ${r.json.groups.length} tab(s): ${r.json.groups.map((g) => g.name).join(', ') || 'none'} (asked from ${lan ?? '127.0.0.1'})`);
  else fail('The list', `channels ${got || 'none'}, the panel shows ${want}`);
  for (const c of r.json.channels.filter((x) => x.logo)) {
    const l = await req(`${phone}${c.logo}`, { bytes: true });
    const type = l.headers.get('content-type') ?? '';
    if (l.status === 200 && type.startsWith('image/') && l.buf.length > 0) pass(`Logo of "${c.name}"`, `${type}, ${l.buf.length} bytes`);
    else fail(`Logo of "${c.name}"`, `HTTP ${l.status} ${type} (${c.logo})`);
  }
  const page = await req(`${phone}/live`);
  if (page.status === 200 && /<div id="root"/.test(page.text)) pass('The page /live', 'HTTP 200');
  else fail('The page /live', `HTTP ${page.status}`);
}

// ---------------------------------------------------------------- 4. every channel through nginx
/** The playlist a player ends up reading: the channel's own, or the first quality of a master playlist. */
async function mediaPlaylist(url) {
  const first = await req(`${phone}${url}`);
  const problems = [];
  if (first.status !== 200) return { problems: [`HTTP ${first.status}`] };
  const type = first.headers.get('content-type') ?? '';
  if (type !== 'application/vnd.apple.mpegurl') problems.push(`Content-Type "${type}"`);
  if (first.headers.get('cache-control') !== 'no-cache') problems.push(`Cache-Control "${first.headers.get('cache-control')}" (a phone would keep an old list)`);
  let p = parsePlaylist(first.text);
  if (!p.valid) return { problems: [...problems, 'not a playlist: it does not start with #EXTM3U'] };
  let at = url;
  let qualities = 0;
  if (p.master) {
    qualities = p.variants.length;
    const bad = p.variants.map((v) => ({ v, to: resolveUri(url, v) })).filter((x) => !x.to.served);
    if (bad.length) return { problems: [...problems, `it lists a quality nginx does not serve: "${bad[0].v}" (names: letters, digits, _ and -, in the live folder itself)`] };
    at = resolveUri(url, p.variants[0]).path;
    const second = await req(`${phone}${at}`);
    if (second.status !== 200) return { problems: [...problems, `its first quality ${at}: HTTP ${second.status}`] };
    p = parsePlaylist(second.text);
    if (!p.valid || p.master) return { problems: [...problems, `its first quality ${at} is not a list of segments`] };
  }
  return { problems, at, playlist: p, qualities };
}

async function oneChannel(c) {
  const out = { name: c.name, url: c.url, lines: [] };
  const say = (status, name, detail) => out.lines.push([status, `"${c.name}": ${name}`, detail]);
  const m = await mediaPlaylist(c.url);
  if (!m.playlist) {
    say('FAIL', 'the playlist', `${c.url}: ${m.problems.join('; ')}`);
    return out;
  }
  const p = m.playlist;
  const total = p.segments.reduce((a, s) => a + (s.duration ?? 0), 0);
  const shape = `${m.qualities ? `${m.qualities} quality(ies), read ${m.at}; ` : ''}${p.segments.length} segment(s) of about ${p.target ?? '?'} s (${Math.round(total)} s in the list), sequence ${p.sequence ?? 'not written'}`;
  if (m.problems.length) say('FAIL', 'the playlist', `${c.url}: ${m.problems.join('; ')}`);
  else if (p.ended) say('FAIL', 'the playlist', `${c.url} says it has ended (#EXT-X-ENDLIST): not a live channel`);
  else if (!p.segments.length) say('FAIL', 'the playlist', `${c.url} lists no segment`);
  else say('PASS', 'the playlist', `${c.url}: ${shape}`);
  if (!p.segments.length) return out;

  const notServed = p.segments.map((s) => ({ s, to: resolveUri(m.at, s.uri) })).filter((x) => !x.to.served);
  if (notServed.length) {
    say('FAIL', 'the segments', `"${notServed[0].s.uri}" is not a name nginx serves (letters, digits, _ and -, then .ts, in the live folder itself): phones would get the list and no picture`);
    return out;
  }
  const newest = resolveUri(m.at, p.segments[p.segments.length - 1].uri).path;
  const s = await req(`${phone}${newest}`, { bytes: true });
  const type = s.headers.get('content-type') ?? '';
  const cache = s.headers.get('cache-control') ?? '';
  if (s.status !== 200 || !s.buf.length) say('FAIL', 'the newest segment', `${newest}: HTTP ${s.status}, ${s.buf.length} bytes`);
  else if (type !== 'video/mp2t' || !cache.includes('max-age=60')) say('FAIL', 'the newest segment', `${newest}: Content-Type "${type}", Cache-Control "${cache}"`);
  else if (s.buf[0] !== 0x47) say('WARN', 'the newest segment', `${newest}: ${s.buf.length} bytes, but it does not start as an MPEG-TS file (first byte ${s.buf[0]})`);
  else say('PASS', 'the newest segment', `${newest}: ${(s.buf.length / 1024).toFixed(0)} KB, video/mp2t${p.segments[p.segments.length - 1].duration ? `, about ${Math.round((s.buf.length * 8) / 1000 / p.segments[p.segments.length - 1].duration)} kbit/s` : ''}`);

  // the playlist must move: a player asks it again every few seconds and takes what is new
  const watch = Math.max(WATCH_S, (p.target ?? 4) * 3 + 5);
  const until = Date.now() + watch * 1000;
  let last = p.segments[p.segments.length - 1].uri;
  let fresh = 0;
  let misses = 0;
  while (Date.now() < until) {
    await sleep(2000);
    const again = await req(`${phone}${m.at}`).catch(() => null);
    if (!again || again.status !== 200) {
      misses++;
      continue;
    }
    const q = parsePlaylist(again.text);
    const added = newSegments(q.segments, last);
    if (added.length) {
      fresh += added.length;
      last = q.segments[q.segments.length - 1].uri;
    }
  }
  if (misses) say('FAIL', 'the playlist while watching', `${misses} request(s) without an answer in ${watch} s`);
  // steps 5 and 6 are tried on a channel that plays: one whose segment came and whose list moved
  out.working = fresh > 0 && s.status === 200 && s.buf.length > 0;
  if (fresh > 0) say('PASS', `moving for ${watch} s`, `${fresh} new segment(s), the last one ${last}`);
  else say('FAIL', `moving for ${watch} s`, 'no new segment: the program writing this channel has stopped, or it writes somewhere else');
  return out;
}

async function throughNginx(local) {
  heading(`4. Every channel through nginx, as a phone (about ${WATCH_S} s; FR-1401)`);
  // watched together, so two channels take the time of one
  const done = await Promise.all(local.map((c) => oneChannel(c).catch((e) => ({ name: c.name, url: c.url, lines: [['FAIL', `"${c.name}"`, `stopped: ${e.message}`]] }))));
  for (const d of done) for (const [status, name, detail] of d.lines) ({ PASS: pass, FAIL: fail, WARN: warn })[status](name, detail);
  return done;
}

// ---------------------------------------------------------------- 5. no limit, no permit
async function open(first, settings) {
  heading('5. No limit and no permit on the channels (FR-1406, contract 5.7)');
  if (fs.existsSync(LIVE_CONF)) {
    const conf = fs.readFileSync(LIVE_CONF, 'utf8').split(/\r?\n/).filter((l) => !l.trim().startsWith('#')).join('\n');
    const found = ['limit_conn', 'limit_rate', 'limit_req', 'auth_request', 'proxy_pass'].filter((w) => conf.includes(w));
    if (found.length) fail('nginx: the live locations', `${path.basename(LIVE_CONF)} has ${found.join(', ')}: the channels must be plain files`);
    else pass('nginx: the live locations', `${path.basename(LIVE_CONF)}: plain files from the folder, no limit, no permit, no backend`);
  } else warn('nginx: the live locations', `${LIVE_CONF} not found`);

  // the newest segment now: the one read in step 4 has left the folder since
  const now = first ? await mediaPlaylist(first.url).catch(() => null) : null;
  const newest = now?.playlist?.segments.length ? resolveUri(now.at, now.playlist.segments[now.playlist.segments.length - 1].uri).path : null;
  if (newest) {
    const per = Number(settings?.['stream.conn_per_client'] ?? 3);
    const n = Math.max(12, per * 4);
    const all = await Promise.all(Array.from({ length: n }, () => req(`${phone}${newest}`, { bytes: true }).then((r) => r.status, () => 0)));
    const ok = all.filter((s) => s === 200).length;
    if (ok === n) pass(`${n} requests at once from one address`, `all answered 200 (films allow ${per} connection(s) per subscriber)`);
    else fail(`${n} requests at once from one address`, `${ok} answered 200; the others: ${[...new Set(all.filter((x) => x !== 200))].map((x) => (x ? `HTTP ${x}` : 'no answer')).join(', ')}`);
    const vlc = await req(`${phone}${first.url}`, { headers: { 'User-Agent': VLC } });
    if (vlc.status === 200) pass('VLC asks for a channel', `HTTP 200 (${VLC})`);
    else fail('VLC asks for a channel', `HTTP ${vlc.status}: the "open in VLC" button would not work`);
  } else warn('Requests at once, VLC', 'not tried: no channel is playing now');

  const none = [];
  for (const p of ['/live/sa7-verify-none.m3u8', '/live/sa7-verify-none.ts', '/live/', '/live/sa7-verify.mp4', '/live/sa7-verify.txt', '/live/sub/sa7-verify.m3u8']) {
    const r = await req(`${phone}${p}`);
    if (r.status !== 404) none.push(`${p} -> HTTP ${r.status}`);
  }
  if (none.length) fail('Only playlists and segments', none.join('; '));
  else pass('Only playlists and segments', 'a missing channel, another kind of file and a sub-folder all answer 404');
}

// ---------------------------------------------------------------- 6. many viewers on one channel
async function viewers(first) {
  heading(`6. ${VIEWERS} viewers on "${first.name}" for ${SECONDS} s (FR-1405, SC-004)`);
  const m = await mediaPlaylist(first.url);
  if (!m.playlist) return fail('The channel', m.problems.join('; '));
  const listUrl = `${phone}${m.at}`;
  const st = { requests: 0, errors: 0, why: new Map(), listMs: [], segMs: [], late: 0, bytes: 0, segments: 0 };
  const wrong = (w) => {
    st.errors++;
    st.why.set(w, (st.why.get(w) ?? 0) + 1);
  };
  const until = Date.now() + SECONDS * 1000;
  async function viewer(delay) {
    await sleep(delay);
    let last = null;
    while (Date.now() < until) {
      let target = 2;
      try {
        const t0 = performance.now();
        const res = await fetch(listUrl, { headers: { 'User-Agent': CHROME }, signal: AbortSignal.timeout(15000) });
        const text = await res.text();
        st.requests++;
        st.listMs.push(performance.now() - t0);
        if (res.status !== 200) wrong(`playlist HTTP ${res.status}`);
        else {
          const p = parsePlaylist(text);
          target = p.target ?? 2;
          for (const s of newSegments(p.segments, last)) {
            const t1 = performance.now();
            const r = await fetch(`${phone}${resolveUri(m.at, s.uri).path}`, { headers: { 'User-Agent': CHROME }, signal: AbortSignal.timeout(30000) });
            const n = (await r.arrayBuffer()).byteLength;
            const ms = performance.now() - t1;
            st.requests++;
            if (r.status !== 200) wrong(`segment HTTP ${r.status}`);
            else {
              st.segments++;
              st.bytes += n;
              st.segMs.push(ms);
              if (ms > (s.duration ?? target) * 1000) st.late++;
            }
          }
          if (p.segments.length) last = p.segments[p.segments.length - 1].uri;
        }
      } catch (e) {
        st.requests++;
        wrong(e.name === 'TimeoutError' ? 'no answer in time' : (e.cause?.code ?? e.message));
      }
      // a player asks again about once per segment
      await sleep(Math.max(1000, target * 1000));
    }
  }
  const spread = Math.min(5000, (m.playlist.target ?? 2) * 1000);
  const t0 = Date.now();
  await Promise.all(Array.from({ length: VIEWERS }, (_, i) => viewer((i / VIEWERS) * spread)));
  const seconds = (Date.now() - t0) / 1000;
  const ms = (v) => (v === null ? '?' : `${Math.round(v)} ms`);
  const detail = `${st.requests} request(s), ${st.errors} failed; playlist p50 ${ms(percentile(st.listMs, 50))}, p95 ${ms(percentile(st.listMs, 95))}; ${st.segments} segment(s): p50 ${ms(percentile(st.segMs, 50))}, p95 ${ms(percentile(st.segMs, 95))}, ${st.late} slower than their own length; ${((st.bytes * 8) / 1e6 / seconds).toFixed(1)} Mbit/s on average`;
  const reasons = [...st.why].map(([w, n]) => `${w} x${n}`).join(', ');
  const perViewer = st.segments / VIEWERS;
  if (st.segments === 0) fail(`${VIEWERS} viewers`, `no segment was read; ${detail}; ${reasons}`);
  else if (st.errors > st.requests * 0.005 || st.late > st.segments * 0.01) fail(`${VIEWERS} viewers`, `${detail}${reasons ? `; ${reasons}` : ''}`);
  else if (st.errors || st.late) warn(`${VIEWERS} viewers`, `${detail}${reasons ? `; ${reasons}` : ''}`);
  else pass(`${VIEWERS} viewers`, detail);
  info('  each viewer', `${perViewer.toFixed(1)} segment(s) in ${Math.round(seconds)} s; asked from this server itself: this measures nginx and the disk, not the Wi-Fi`);
  return st;
}

// ---------------------------------------------------------------- run
let load = null;
try {
  if (database()) {
    const username = openSession();
    if (!username) fail('An admin account', 'none: run backend\\dist\\admin\\set-password.js first');
    else {
      const e = await entered().catch((x) => (fail('entered stopped', x.message), null));
      if (e) {
        await phoneList(e.channels).catch((x) => fail('phoneList stopped', x.message));
        const done = await throughNginx(e.local).catch((x) => (fail('throughNginx stopped', x.message), []));
        const first = done.find((d) => d.working) ?? null;
        const settings = (await admin('/api/admin/settings').catch(() => null))?.json?.values ?? null;
        await open(first, settings).catch((x) => fail('open stopped', x.message));
        if (!VIEWERS) info('Many viewers', 'not tried: run with -Viewers 200 for step 6');
        else if (!first) fail('Many viewers', 'no channel is playing now');
        else load = await viewers(first).catch((x) => (fail('viewers stopped', x.message), null));
      }
    }
  }
} catch (e) {
  fail('us4 stopped', e.message);
} finally {
  closeSession();
}
const ok = finish('us4', { port, lan, watch: WATCH_S, viewers: VIEWERS, seconds: SECONDS, load: load ? { requests: load.requests, errors: load.errors, segments: load.segments, late: load.late, bytes: load.bytes } : null }, OUT);
process.exit(ok ? 0 : 1);
