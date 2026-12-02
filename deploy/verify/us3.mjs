// T075 — User story 3 on the server: the admin panel (run by verify-us3.ps1).
//   node deploy\verify\us3.mjs [--port 8088] [--change]
//
// Without --change it reads and asks; the only things it writes:
//   - its own admin session (15 minutes) in data\sa7.db, removed at the end: no password is asked
//     or kept anywhere (the owner's password stays his);
//   - two "rejected" lines in the settings change log (the two wrong values it sends on purpose);
//   - one refused /s/ request from the server's LAN address in the refused-attempts log.
//   1. who may reach the panel (FR-010, contract 6): from 127.0.0.1 only, a session, X-Sa7-Admin
//   2. the pages' data: sections, settings and their log, the library scan, the refused attempts
//   3. wrong values refused with nothing changed (FR-303), the nginx file untouched
//   4. the maintenance files in data\ agree with the setting (T072)
//   5. a refusal of a second ago is on the refused-attempts screen at once (T074)
// With --change (a quiet time: each change lasts seconds and is undone):
//   6. "connections per subscriber" +1 and back: nginx reloaded twice BY THE BACKEND SERVICE
//      (T071), while a real video is being read through nginx: it must not be cut (FR-302)
//   7. maintenance on and off: a phone sees the page and the 503 with the message (T072, FR-304)
//   8. the smallest active section hidden and shown again: gone from the home page and back (T069)
// Results also in C:\Sa7Portal\logs\verify\us3.txt and .json.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NGINX_DIR, ROOT, fail, finish, heading, info, pass, readEnv, sleep, warn } from './lib/common.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : def;
};
const CHANGE = process.argv.includes('--change');
const env = readEnv();
const port = Number(arg('port', env.SA7_PUBLIC_PORT || 8088));
const OUT = path.join(ROOT, 'logs', 'verify');
const DB = path.join(ROOT, 'data', 'sa7.db');
const DATA = path.join(ROOT, 'data');
const DYNAMIC = path.join(NGINX_DIR, 'conf', 'sa7-dynamic.conf');

const CHROME = 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const ANDROID = { containers: ['mp4', 'm4v', 'webm'], video: ['h264', 'vp8', 'vp9'], audio: ['aac', 'mp3', 'opus', 'vorbis', 'flac'], hls: 'mse', device: 'android' };

const lans = Object.values(os.networkInterfaces())
  .flat()
  .filter((a) => a && a.family === 'IPv4' && !a.internal)
  .map((a) => a.address);
const lan = lans.find((a) => a.startsWith('192.168.76.')) ?? lans[0] ?? null;
/** As a phone (the server's LAN address) and as the owner on the server (127.0.0.1). */
const phone = `http://${lan ?? '127.0.0.1'}:${port}`;
const owner = `http://127.0.0.1:${port}`;

async function req(url, { method = 'GET', body, headers = {}, timeoutMs = 30000 } = {}) {
  const res = await fetch(url, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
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

// ---------------------------------------------------------------- the session of this script
let db = null;
let token = null;
let cookie = '';
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

function openSession() {
  if (!fs.existsSync(DB)) throw new Error(`${DB} not found`);
  db = new DatabaseSync(DB);
  db.exec('PRAGMA busy_timeout = 5000');
  const u = db.prepare('SELECT id, username FROM admin_users ORDER BY id LIMIT 1').get();
  if (!u) return null;
  token = crypto.randomBytes(32).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  db.prepare("INSERT INTO admin_sessions (id_hash, user_id, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, '127.0.0.1', 'deploy/verify/us3.mjs')").run(
    sha256(token),
    u.id,
    now,
    now,
    now + 900,
  );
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
const admin = (p, o = {}) =>
  req(`${owner}${p}`, { ...o, headers: { Cookie: cookie, ...(o.method && o.method !== 'GET' ? { 'X-Sa7-Admin': '1' } : {}), ...o.headers } });
const save = (changes) => admin('/api/admin/settings', { method: 'PUT', body: { changes } });

// ---------------------------------------------------------------- 1. who may reach the panel
async function access(username) {
  heading('1. Who may reach the panel (FR-010, contract 6)');
  const page = await req(`${owner}/admin`);
  if (page.status === 200 && /<div id="root"/.test(page.text)) pass('/admin on the server (127.0.0.1)', 'HTTP 200, the page');
  else fail('/admin on the server (127.0.0.1)', `HTTP ${page.status}`);
  for (const p of ['/admin', '/api/admin/me']) {
    const r = await req(`${phone}${p}`);
    if (r.status === 403) pass(`${p} from a phone`, `HTTP 403 (asked from ${lan})`);
    else fail(`${p} from a phone`, `HTTP ${r.status}: the panel must be refused off the server`);
  }
  const anon = await req(`${owner}/api/admin/me`);
  if (anon.status === 401) pass('Not signed in', 'HTTP 401');
  else fail('Not signed in', `HTTP ${anon.status}`);
  const nobody = await req(`${owner}/api/admin/login`, { method: 'POST', headers: { 'X-Sa7-Admin': '1' }, body: { username: 'sa7-verify-nobody', password: crypto.randomBytes(12).toString('hex') } });
  if (nobody.status === 401 && nobody.json?.error?.code === 'BAD_CREDENTIALS') pass('Sign-in with a wrong name', 'HTTP 401 BAD_CREDENTIALS (no account counted)');
  else fail('Sign-in with a wrong name', `HTTP ${nobody.status} ${nobody.json?.error?.code ?? ''}`);
  const noMarker = await req(`${owner}/api/admin/logout`, { method: 'POST', headers: { Cookie: cookie } });
  if (noMarker.status === 403) pass('A change without X-Sa7-Admin', 'HTTP 403');
  else fail('A change without X-Sa7-Admin', `HTTP ${noMarker.status}`);
  const me = await admin('/api/admin/me');
  if (me.status === 200 && me.json?.username === username) pass('Signed in', `"${username}"${me.json.maintenance ? ', maintenance ON' : ''}, new sections waiting: ${me.json.alerts?.pendingSections ?? '?'}`);
  else fail('Signed in', `HTTP ${me.status}`);
  return me.json;
}

// ---------------------------------------------------------------- 2. the pages' data
async function pages() {
  heading("2. The panel's pages (T069-T074)");
  const s = await admin('/api/admin/sections');
  if (s.status === 200) {
    const by = (st) => s.json.sections.filter((x) => x.status === st).length;
    pass('Sections and order', `${s.json.tabs.length} tab(s); sections: ${by('active')} shown, ${by('pending')} waiting, ${by('hidden')} hidden, ${by('gone')} gone`);
  } else fail('Sections and order', `HTTP ${s.status}`);
  const st = await admin('/api/admin/settings');
  if (st.status === 200) {
    const v = st.json.values;
    const later = Object.entries(st.json.meta).filter(([, m]) => m.since).map(([k, m]) => `${k} (${m.since})`);
    pass('Protection and speed', `ceiling ${v['stream.rate_max_kbps']} KB/s, factor ${v['stream.rate_factor']}, ${v['stream.conn_per_client']} connection(s) per subscriber, ${v['stream.blocked_agents'].length} program(s) blocked, maintenance ${v['maintenance.enabled'] ? 'ON' : 'off'}`);
    info('  not in use yet', later.join(', ') || 'none');
  } else fail('Protection and speed', `HTTP ${st.status}`);
  const au = await admin('/api/admin/settings/audit?limit=5');
  if (au.status === 200) pass('Change log', `${au.json.items.length} recent line(s)`);
  else fail('Change log', `HTTP ${au.status}`);
  const sc = await admin('/api/admin/scan');
  if (sc.status === 200) {
    const r = sc.json.running;
    pass('Library update', r ? `running now: ${r.kind} ${Math.round(r.progress)}%` : `last scan ${sc.json.last.scanAt ?? 'never'}, last sync ${sc.json.last.syncAt ?? 'never'}, last full ${sc.json.last.fullSyncAt ?? 'never'}`);
  } else fail('Library update', `HTTP ${sc.status}`);
  const bl = await admin('/api/admin/blocked?days=7');
  if (bl.status === 200) {
    const t = Object.entries(bl.json.totals).filter(([, n]) => n > 0).map(([k, n]) => `${k} ${n}`);
    pass('Refused attempts (7 days)', t.join(', ') || 'none');
  } else fail('Refused attempts (7 days)', `HTTP ${bl.status}`);
  return st.json?.values ?? null;
}

// ---------------------------------------------------------------- 3. wrong values
async function wrongValues(values) {
  heading('3. Wrong values are refused, nothing changes (FR-303)');
  const conf = fs.existsSync(DYNAMIC) ? fs.readFileSync(DYNAMIC, 'utf8') : null;
  for (const [key, value] of [['stream.rate_max_kbps', 999999], ['stream.conn_per_client', 0]]) {
    const r = await save({ [key]: value });
    const now = (await admin('/api/admin/settings')).json?.values?.[key];
    if (r.status === 422 && r.json?.error?.code === 'VALIDATION' && now === values?.[key]) pass(`${key} = ${value}`, `HTTP 422, the reason: "${r.json.error.details?.[key]}"; still ${now}`);
    else fail(`${key} = ${value}`, `HTTP ${r.status} ${r.json?.error?.code ?? ''}; now ${now}`);
  }
  if (conf !== null && fs.readFileSync(DYNAMIC, 'utf8') === conf) pass('nginx file untouched', path.basename(DYNAMIC));
  else if (conf === null) warn('nginx file untouched', `${DYNAMIC} not found`);
  else fail('nginx file untouched', `${DYNAMIC} changed`);
}

// ---------------------------------------------------------------- 4. maintenance files
function maintenanceFiles(values) {
  heading('4. The maintenance files follow the setting (T072)');
  const on = values?.['maintenance.enabled'] === true;
  const flag = fs.existsSync(path.join(DATA, 'maintenance.flag'));
  const live = fs.existsSync(path.join(DATA, 'maintenance-live.flag'));
  const page = fs.existsSync(path.join(DATA, 'maintenance.html'));
  if (flag === on && (!live || on)) pass('data\\maintenance.flag', on ? 'there: maintenance is on' : 'not there: maintenance is off');
  else fail('data\\maintenance.flag', `${flag ? 'there' : 'not there'} while the setting says ${on ? 'on' : 'off'}: restart Sa7Backend (it writes them at start)`);
  if (page && fs.readFileSync(path.join(DATA, 'maintenance.html'), 'utf8').includes('<p data-sa7-message>')) pass('data\\maintenance.html', "written by the backend, with the owner's message");
  else warn('data\\maintenance.html', 'not written yet: the backend writes it at start (from this build on)');
}

// ---------------------------------------------------------------- 5. a refusal of a second ago
async function refusedNow() {
  heading('5. A refusal of a second ago is on the screen at once (T074)');
  if (!lan) return warn('A refused link', 'no LAN address on this server');
  const name = `verify-us3-${Date.now()}.mp4`;
  const r = await req(`${phone}/s/not-a-grant/${name}`, { headers: { 'User-Agent': CHROME } });
  if (r.status !== 403) return fail('A refused link', `HTTP ${r.status}, expected 403`);
  const b = await admin('/api/admin/blocked?days=1&reason=bad_grant');
  const row = b.json?.items?.find((i) => i.ip === lan && i.samplePath?.endsWith(name));
  if (row) pass('On /admin/blocked at once', `${row.ip}, bad_grant, ${row.samplePath}`);
  else fail('On /admin/blocked at once', `not among the ${b.json?.items?.length ?? 0} line(s) of today`);
}

// ---------------------------------------------------------------- 6-8. with --change
/** Reads a real route a video through nginx as a phone, until stopped. */
async function viewing() {
  const db2 = new DatabaseSync(DB, { readOnly: true });
  const rows = db2
    .prepare(
      `SELECT COALESCE(e.jf_id, t.jf_id) AS item, t.name AS name FROM media_files f JOIN titles t ON t.id = f.title_id JOIN sections s ON s.id = t.section_id
       LEFT JOIN episodes e ON e.id = f.episode_id
       WHERE s.status = 'active' AND f.streams_known = 1 AND f.version_index = 0 AND f.container IN ('mp4','m4v') AND f.video_codec IN ('h264','avc')
         AND IFNULL(f.bit_depth, 8) <= 8 AND f.size > 200000000 ORDER BY f.id LIMIT 10`,
    )
    .all();
  db2.close();
  for (const c of rows) {
    const p = await req(`${phone}/api/play/${c.item}`, { method: 'POST', body: { sourceId: null, caps: ANDROID, prefer: 'auto', audioIndex: null, subtitleIndex: null, startS: 0 }, timeoutMs: 60000 });
    if (p.json?.route !== 'a') continue;
    const ctl = new AbortController();
    const res = await fetch(`${phone}${p.json.stream.url}`, { headers: { 'User-Agent': CHROME }, signal: ctl.signal });
    if (res.status !== 200 && res.status !== 206) {
      ctl.abort();
      continue;
    }
    const v = { name: c.name, bytes: 0, error: null, ended: false, stop: () => ctl.abort() };
    (async () => {
      try {
        const rd = res.body.getReader();
        for (;;) {
          const x = await rd.read();
          if (x.done) {
            v.ended = true;
            break;
          }
          v.bytes += x.value.length;
        }
      } catch (e) {
        if (!ctl.signal.aborted) v.error = e.message;
      }
    })();
    return v;
  }
  return null;
}
const mb = (n) => `${(n / 1048576).toFixed(1)} MB`;
const limitIn = () => /^limit_conn sa7_stream (\d+);$/m.exec(fs.readFileSync(DYNAMIC, 'utf8'))?.[1] ?? '?';

async function reloadDuringViewing(values) {
  heading('6. Connections per subscriber +1 and back, during a viewing (T071, FR-302)');
  const was = values['stream.conn_per_client'];
  const next = was >= 10 ? was - 1 : was + 1;
  const v = await viewing();
  if (!v) warn('A viewing in progress', 'no large route a MP4 found to read: the reload is checked without it');
  else info('A viewing in progress', `"${v.name}" read through nginx as a phone`);
  await sleep(3000);
  const at1 = v?.bytes ?? 0;
  let changed = false;
  try {
    const a = await save({ 'stream.conn_per_client': next });
    if (a.status === 200 && a.json?.reloaded === true && limitIn() === String(next)) {
      changed = true;
      pass(`${was} -> ${next}`, 'saved, nginx reloaded by the Sa7Backend service, sa7-dynamic.conf says so');
    } else fail(`${was} -> ${next}`, `HTTP ${a.status} ${a.json?.error?.code ?? ''} ${a.json?.error?.details?.output ?? ''} (file says ${limitIn()})`);
    await sleep(3000);
  } finally {
    const b = await save({ 'stream.conn_per_client': was });
    if (b.status === 200 && limitIn() === String(was)) pass(`${next} -> ${was} (back)`, `reloaded: ${b.json?.reloaded}`);
    else if (changed) fail(`${next} -> ${was} (back)`, `HTTP ${b.status}: set it back by hand in /admin/protection`);
  }
  if (v) {
    await sleep(3000);
    const at2 = v.bytes;
    v.stop();
    if (v.error) fail('The viewing during the two reloads', `cut: ${v.error}`);
    else if (at2 > at1) pass('The viewing during the two reloads', `not cut: ${mb(at1)} before, ${mb(at2)} after${v.ended ? ' (the file ended)' : ''}`);
    else fail('The viewing during the two reloads', `stopped receiving at ${mb(at1)}`);
  }
}

async function maintenanceOnOff(values) {
  heading('7. Maintenance on and off (T072, FR-304)');
  if (values['maintenance.enabled']) return warn('Maintenance', 'already on: not touched');
  const msg = values['maintenance.message'];
  try {
    const on = await save({ 'maintenance.enabled': true });
    if (on.status !== 200) return fail('Turned on', `HTTP ${on.status} ${on.json?.error?.code ?? ''}`);
    pass('Turned on', `no nginx reload: ${on.json.reloaded === false}`);
    const page = await req(`${phone}/`);
    if (page.status === 503 && page.text.includes('data-sa7-message')) pass('A phone opens the portal', 'HTTP 503, the maintenance page with the message');
    else fail('A phone opens the portal', `HTTP ${page.status}`);
    await sleep(2500);
    const api = await req(`${phone}/api/home`);
    if (api.status === 503 && api.json?.error?.code === 'MAINTENANCE' && api.json.error.message === msg) pass('A phone already on the portal', '503 MAINTENANCE with the message');
    else fail('A phone already on the portal', `HTTP ${api.status} ${api.json?.error?.code ?? ''}`);
    const me = await admin('/api/admin/me');
    if (me.status === 200 && me.json.maintenance === true) pass('/admin during maintenance', 'works, says maintenance is on');
    else fail('/admin during maintenance', `HTTP ${me.status}`);
  } finally {
    const off = await save({ 'maintenance.enabled': false });
    if (off.status === 200 && !fs.existsSync(path.join(DATA, 'maintenance.flag'))) pass('Turned off', 'the flag is gone');
    else fail('Turned off', `HTTP ${off.status}: turn it off by hand in /admin/protection`);
  }
  const back = await req(`${phone}/`);
  if (back.status === 200) pass('The portal is back', 'HTTP 200');
  else fail('The portal is back', `HTTP ${back.status}`);
}

async function hideAndShow() {
  heading('8. A section hidden and shown again (T069)');
  const s = (await admin('/api/admin/sections')).json;
  const pick = s?.sections.filter((x) => x.status === 'active' && x.itemCount > 0 && x.homeRow).sort((a, b) => a.itemCount - b.itemCount)[0];
  if (!pick) return warn('A section', 'no active section on the home page');
  const name = pick.displayName ?? pick.jfName;
  const onHome = async () => {
    await sleep(2500); // the catalogue version is read at most every 2 seconds
    return ((await req(`${phone}/api/home`)).json?.rows ?? []).some((r) => r.section?.id === pick.id);
  };
  try {
    const h = await admin(`/api/admin/sections/${pick.id}`, { method: 'PUT', body: { status: 'hidden' } });
    if (h.status === 200 && !(await onHome())) pass(`"${name}" hidden`, 'gone from the home page');
    else fail(`"${name}" hidden`, `HTTP ${h.status}; still on the home page`);
  } finally {
    const b = await admin(`/api/admin/sections/${pick.id}`, { method: 'PUT', body: { status: 'active' } });
    if (b.status === 200 && (await onHome())) pass(`"${name}" shown again`, 'back on the home page');
    else fail(`"${name}" shown again`, `HTTP ${b.status}: show it by hand in /admin/sections`);
  }
}

// ---------------------------------------------------------------- run
try {
  const username = openSession();
  if (!username) fail('An admin account', 'none: run backend\\dist\\admin\\set-password.js first');
  else {
    await access(username).catch((e) => fail('access stopped', e.message));
    const values = await pages().catch((e) => (fail('pages stopped', e.message), null));
    await wrongValues(values).catch((e) => fail('wrongValues stopped', e.message));
    maintenanceFiles(values);
    await refusedNow().catch((e) => fail('refusedNow stopped', e.message));
    if (!CHANGE) info('Changes', 'not tried: run with -Change at a quiet time for steps 6-8');
    else if (values) {
      for (const step of [reloadDuringViewing, maintenanceOnOff, hideAndShow]) await step(values).catch((e) => fail(`${step.name} stopped`, e.message));
    }
  }
} catch (e) {
  fail('us3 stopped', e.message);
} finally {
  closeSession();
}
const ok = finish('us3', { port, lan, change: CHANGE }, OUT);
process.exit(ok ? 0 : 1);
