// T111 — User story 10 on the server: the "download" button of the videos, by the owner's
// permission and at the owner's speed (run by verify-us10.ps1; T112 is the owner's run of it).
//   node deploy\verify\us10.mjs [--port 80] [--seconds 8]
//
// It reads and asks only. It changes no permission and no setting, and writes nothing to the NAS
// or to disk but its own report. What it leaves behind:
//   - its own admin session (15 minutes), removed at the end
//   - UNLIKE the scripts of the other stories, it downloads for real: ONE short piece of ONE
//     allowed video (a Range request of about --seconds seconds at the allowed speed, 48 MB at
//     most, read and thrown away), because the speed can only be measured by downloading. While
//     that piece comes it asks for a second one, to see nginx refuse it.
//   - two refused tries on /dl/ (a damaged link, and a good link from another address), which
//     the page "refused attempts" of the panel shows under the server's own address: they are this
//     script's, not a subscriber's.
// With the download off everywhere (the state after deploy), it checks that nothing is offered and
// says what to turn on; the download itself is checked on the next run.
//
//   1. the database: migration 006_downloads and its copy; the permission and the speed at each
//      level (tab, section, title, episode); the general speed settings
//   2. as the owner (127.0.0.1): the speed settings in use; which sections download now; the nginx
//      file of the download path and its connections per subscriber; the owner's routes refused
//      from a phone and without a session
//   3. as a phone through nginx: the button's field title by title and episode by episode against
//      what the panel says; a video that is not allowed answers like one that does not exist; the
//      link, its name and size; the first byte, a piece from the middle (resuming); a download
//      program accepted here; a damaged link and another address refused; the measured speed
//      against the allowed one; a second download at the same time; what a phone's download
//      list needs, for that film and for the film with the LONGEST name (the whole size announced
//      and never compressed, the type of a video, a name short enough for a phone that ends
//      with the file's own extension); the page's build
// The phone side is the checklist: deploy/verify/checklist-us10.md.
// Results also in C:\Sa7Portal\logs\verify\us10.txt and .json.

import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NGINX_DIR, ROOT, fail, finish, heading, info, pass, readEnv, sleep, timedGet, warn } from './lib/common.mjs';

function arg(name, def) {
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : def;
}
const env = readEnv();
const port = Number(arg('port', env.SA7_PUBLIC_PORT || 8088));
const seconds = Number(arg('seconds', 8));
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('--port must be a port number');
  process.exit(2);
}
if (!(seconds >= 4 && seconds <= 60)) {
  console.error('--seconds must be between 4 and 60');
  process.exit(2);
}
const OUT = path.join(ROOT, 'logs', 'verify');
const DB = path.join(ROOT, 'data', 'sa7.db');
const BACKUPS = path.join(ROOT, 'data', 'backups');
const DL_CONF = path.join(NGINX_DIR, 'conf', 'sa7-dynamic-dl.conf');
const MB = 1_048_576;
const MEASURE_MAX = 48 * MB;
const UNCAPPED_BYTES = 16 * MB;
const SAMPLE = 4;
/** The longest name a phone is given to save a download under, in UTF-8 bytes (backend/src/stream/accel.ts). */
const NAME_BYTES = 200;
const CHROME = 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const DEFAULTS = { 'dl.rate_mode': 'fixed', 'dl.rate_mbps': 1, 'dl.rate_percent': 50, 'dl.ratio_max_mbps': 4, 'dl.conn_per_client': 1 };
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
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null;
  try {
    json = buf.length ? JSON.parse(buf.toString('utf8')) : null;
  } catch {
    // not JSON
  }
  return { status: res.status, headers: res.headers, bytes: buf.length, json };
}
const nowS = () => Math.floor(Date.now() / 1000);
const mbps = (bytesPerSecond) => `${(bytesPerSecond / MB).toFixed(2)} MB/s`;
const sizeText = (bytes) => (bytes >= 1024 * MB ? `${(bytes / 1024 / MB).toFixed(2)} GB` : `${(bytes / MB).toFixed(1)} MB`);
const timeText = (s) => (s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.round((s % 3600) / 60)} min` : s >= 60 ? `${Math.floor(s / 60)} min ${Math.round(s % 60)} s` : `${Math.round(s)} s`);
const fromText = (from) => (from === 'global' ? 'the general setting' : `its ${from}'s own`);
const policyText = (p) => (p.mode === 'fixed' ? (p.value === 0 ? 'no cap' : `${p.value} MB/s`) : `${p.value}% of the video's length`);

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
  db.prepare("INSERT INTO admin_sessions (id_hash, user_id, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, '127.0.0.1', 'deploy/verify/us10.mjs')").run(sha256(token), u.id, now, now, now + 900);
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
const setting = (key) => {
  const v = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
  if (v === undefined) return DEFAULTS[key];
  try {
    return JSON.parse(v);
  } catch {
    return DEFAULTS[key];
  }
};

// ---------------------------------------------------------------- 1. the database
function database() {
  heading('1. The database of this build (migration 006_downloads)');
  if (!fs.existsSync(DB)) {
    fail('data\\sa7.db', `${DB} not found`);
    return false;
  }
  db = new DatabaseSync(DB);
  db.exec('PRAGMA busy_timeout = 5000');
  const done = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()
    ? db.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version').all()
    : [];
  const m6 = done.find((m) => Number(m.version) === 6);
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'episode_overrides'").get();
  const column = db.prepare("SELECT 1 FROM pragma_table_info('sections') WHERE name = 'download'").get();
  if (!m6 || !table || !column) {
    fail('Migration 006_downloads', `not applied (found: ${done.map((m) => m.version).join(', ') || 'none'}): git pull, then deploy.ps1, then run this again`);
    return false;
  }
  pass('Migration 006_downloads', `applied ${new Date(Number(m6.applied_at) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC; the download columns and episode_overrides are there`);
  // 003 to 006 may come with the same deploy: one copy, before the first of them
  const copies = fs.existsSync(BACKUPS) ? fs.readdirSync(BACKUPS).filter((f) => /before-00[3456]\.db$/.test(f)).sort() : [];
  if (copies.length) pass('The copy before migrating', `data\\backups\\${copies.at(-1)}`);
  else warn('The copy before migrating', 'no data\\backups\\*-before-003/004/005/006.db: was the database new?');

  // the permission, level by level, as the owner set it
  const tabs = db.prepare('SELECT count(*) AS n, sum(download) AS on_ FROM tabs').get();
  const sec = db.prepare("SELECT sum(download = 'on') AS on_, sum(download = 'off') AS off_, sum(download = 'inherit') AS inherit FROM sections WHERE status = 'active'").get();
  const tit = db.prepare("SELECT sum(download = 'on') AS on_, sum(download = 'off') AS off_ FROM title_overrides").get();
  const epi = db.prepare("SELECT sum(download = 'on') AS on_, sum(download = 'off') AS off_ FROM episode_overrides").get();
  const n = (v) => Number(v ?? 0);
  info('The permission as set', `tabs on: ${n(tabs.on_)} of ${n(tabs.n)}; active sections: ${n(sec.on_)} on, ${n(sec.off_)} off, ${n(sec.inherit)} following their tab; titles: ${n(tit.on_)} on, ${n(tit.off_)} off; episodes: ${n(epi.on_)} on, ${n(epi.off_)} off`);
  const rates = ['tabs', 'sections', 'title_overrides', 'episode_overrides'].map((t) => `${t} ${n(db.prepare(`SELECT count(*) AS n FROM ${t} WHERE download_rate_mode <> 'inherit'`).get().n)}`);
  info('A speed of their own', rates.join(', '));

  const mode = setting('dl.rate_mode');
  const general = mode === 'ratio' ? `${setting('dl.rate_percent')}% of the video's length, ${setting('dl.ratio_max_mbps') === 0 ? 'no ceiling' : `${setting('dl.ratio_max_mbps')} MB/s at most`}` : setting('dl.rate_mbps') === 0 ? 'no cap' : `${setting('dl.rate_mbps')} MB/s`;
  if (mode === 'fixed' || mode === 'ratio') pass('The general speed', `${mode}: ${general}; ${setting('dl.conn_per_client')} download(s) at a time per subscriber`);
  else fail('The general speed', `dl.rate_mode is ${JSON.stringify(mode)} (fixed or ratio)`);
  const old = db.prepare("SELECT key FROM settings WHERE key IN ('dl.rate_kbps', 'dl.allowed_exts')").all().map((r) => r.key);
  if (old.length) info('Settings of the cancelled download centre', `${old.join(', ')} still stored; nothing reads them`);
  return true;
}

// ---------------------------------------------------------------- 2. as the owner
/** The sections that download now, from what the panel itself answers. */
let allowedSections = [];
let refusedSections = [];
let blockedAgents = [];
async function asOwner() {
  heading('2. What the owner gets on the server (127.0.0.1)');
  let r = await admin('/api/admin/settings');
  if (r.status === 200) {
    const bad = [];
    for (const k of Object.keys(DEFAULTS)) {
      const m = r.json.meta?.[k];
      if (!m) bad.push(`${k}: unknown to this backend`);
      else if (m.since) bad.push(`${k}: still marked "not in use yet (${m.since})"`);
      else if (JSON.stringify(r.json.values[k]) !== JSON.stringify(setting(k))) bad.push(`${k}: the panel says ${JSON.stringify(r.json.values[k])}, the database ${JSON.stringify(setting(k))}`);
    }
    for (const k of ['dl.rate_kbps', 'dl.allowed_exts']) if (r.json.meta?.[k]) bad.push(`${k}: still offered (the cancelled download centre)`);
    if (bad.length) fail('The speed settings (the protection page)', `${bad.join('; ')}: this backend is older than T110`);
    else pass('The speed settings (the protection page)', 'the five dl.* settings are in use, with the values of the database');
    blockedAgents = Array.isArray(r.json.values['stream.blocked_agents']) ? r.json.values['stream.blocked_agents'] : [];
  } else fail('GET /api/admin/settings', `HTTP ${r.status}`);

  r = await admin('/api/admin/sections');
  if (r.status !== 200 || !Array.isArray(r.json?.sections) || !Array.isArray(r.json?.tabs)) {
    fail('GET /api/admin/sections', `HTTP ${r.status}`);
  } else {
    const tabOn = new Map(r.json.tabs.map((t) => [t.id, t.download]));
    const shape = r.json.tabs.every((t) => typeof t.download === 'boolean') && r.json.sections.every((s) => ['inherit', 'on', 'off'].includes(s.download) && s.downloadRateEffective);
    if (!shape) fail('The download fields of the panel', 'a tab without download true/false, or a section without download and its speed: this backend is older than T110');
    const active = r.json.sections.filter((s) => s.status === 'active');
    const allows = (s) => s.download === 'on' || (s.download === 'inherit' && tabOn.get(s.tabId) === true);
    allowedSections = active.filter(allows);
    refusedSections = active.filter((s) => !allows(s));
    const name = (s) => s.displayName ?? s.jfName;
    if (shape) pass('The download fields of the panel', `${r.json.tabs.filter((t) => t.download).length} tab(s) on of ${r.json.tabs.length}`);
    if (allowedSections.length === 0) {
      warn('Sections that download now', 'none: the download is off everywhere, as after deploy. Turn it on for ONE section (/admin/sections, edit the section, "download the videos": on), then run this again');
    } else {
      pass('Sections that download now', `${allowedSections.length} of ${active.length} active`);
      for (const s of allowedSections.slice(0, 12)) info(`  ${name(s)}`, `${s.download === 'on' ? 'on by itself' : 'follows its tab'}; speed: ${policyText(s.downloadRateEffective)} (${fromText(s.downloadRateEffective.from)})`);
    }
  }

  // nginx: the download path and its connections per subscriber
  const conn = setting('dl.conn_per_client');
  if (!fs.existsSync(DL_CONF)) fail('nginx: sa7-dynamic-dl.conf', `${DL_CONF} not found: deploy.ps1 writes it`);
  else {
    const conf = fs.readFileSync(DL_CONF, 'utf8');
    const got = /limit_conn\s+sa7_dl\s+(\d+)\s*;/.exec(conf)?.[1];
    if (!/location\s+~\s+\^\/_dln\//.test(conf)) fail('nginx: sa7-dynamic-dl.conf', 'no /_dln/ location: the file is from before T110; run deploy.ps1');
    else if (Number(got) !== Number(conn)) fail('nginx: sa7-dynamic-dl.conf', `limit_conn sa7_dl ${got ?? '(none)'}, the setting says ${conn}: save the protection page again, or run deploy.ps1`);
    else pass('nginx: sa7-dynamic-dl.conf', `/_dln/ with ${got} download(s) at a time per subscriber, as the setting`);
  }

  for (const p of ['/api/admin/sections', `/api/admin/titles/${'0'.repeat(32)}`]) {
    const fromPhone = lan ? await req(`${phone}${p}`) : null;
    const noSession = await req(`${owner}${p}`);
    if ((fromPhone === null || fromPhone.status === 403) && noSession.status === 401) pass(`${p.slice(0, 26)} from a phone / without a session`, `${fromPhone?.status ?? 'no LAN address'} / 401`);
    else fail(`${p.slice(0, 26)} from a phone / without a session`, `${fromPhone?.status ?? '-'} / ${noSession.status}`);
  }
}

// ---------------------------------------------------------------- 3. as a phone
/** The headers of the whole file as a phone's browser asks for it (it takes compressed answers); no byte is read. */
function wholeHeaders(url) {
  return new Promise((resolve, reject) => {
    const r = http.get(url, { agent: false, timeout: 20000, headers: { 'User-Agent': CHROME, 'Accept-Encoding': 'gzip, deflate, br' } }, (res) => {
      resolve({ status: res.statusCode, headers: res.headers });
      res.destroy();
    });
    r.on('timeout', () => r.destroy(new Error('no answer in 20 s')));
    r.on('error', reject);
  });
}

/**
 * What the download list of a phone needs from one film: the size of the whole file (else it shows
 * "x MB / ?" and no time left), the type of a video (a page's type makes the phone save ".html"),
 * and a name it can store that ends with the extension of the file.
 */
async function announced(label, film) {
  const file = db.prepare('SELECT f.file_name, f.size FROM media_files f JOIN titles t ON t.id = f.title_id WHERE t.jf_id = ? AND f.episode_id IS NULL ORDER BY f.version_index, f.id LIMIT 1').get(film.id);
  const link = await req(`${phone}/api/download/${film.id}`, { method: 'POST', body: {} });
  if (link.status !== 200) {
    fail(label, `${film.name.slice(0, 40)}: the link answers HTTP ${link.status} ${link.json?.error?.code ?? ''}`);
    return;
  }
  const name = String(link.json.name ?? '');
  const ext = /\.([A-Za-z0-9]{1,5})$/.exec(file?.file_name ?? '')?.[1]?.toLowerCase() ?? null;
  const h = await wholeHeaders(`${phone}${link.json.url}`);
  const bad = [];
  if (h.status !== 200) bad.push(`HTTP ${h.status}${h.status === 429 ? ' (another download from this machine is open)' : ''}`);
  else {
    const type = String(h.headers['content-type'] ?? '');
    const length = h.headers['content-length'];
    if (h.headers['content-encoding']) bad.push(`compressed (Content-Encoding: ${h.headers['content-encoding']}): nginx must not compress this path ("gzip off" in sa7-dynamic-dl.conf; run deploy.ps1)`);
    if (length === undefined) bad.push(`no Content-Length${h.headers['transfer-encoding'] ? ` (Transfer-Encoding: ${h.headers['transfer-encoding']})` : ''}: the phone shows "x MB / ?" and no time left`);
    else if (file?.size && Number(length) !== Number(file.size)) bad.push(`Content-Length ${length}, the index says ${file.size}: refresh the library`);
    if (!/^(video|audio)\/|^application\/(vnd\.rn-realmedia|octet-stream)/.test(type)) bad.push(`Content-Type "${type}" is not a video's: a phone saves the file as a page (.html)`);
    let saved = null;
    try {
      saved = decodeURIComponent(/^attachment; filename\*=UTF-8''(.+)$/.exec(String(h.headers['content-disposition'] ?? ''))?.[1] ?? '');
    } catch {
      // a broken name
    }
    if (saved !== name || name === '') bad.push(`Content-Disposition does not carry "${name.slice(0, 30)}..."`);
  }
  if (ext && !name.toLowerCase().endsWith(`.${ext}`)) bad.push(`the name ends with "${name.slice(-8)}", the file is .${ext}`);
  if (Buffer.byteLength(name) > NAME_BYTES) bad.push(`the name is ${Buffer.byteLength(name)} bytes (${NAME_BYTES} at most): this backend is older than the fix of 2026-12-04`);
  const facts = `title ${[...film.name].length} characters; saved as ${[...name].length} characters, ${Buffer.byteLength(name)} bytes, ending "${name.slice(-12)}"; file .${ext ?? '?'}, ${h.headers?.['content-type'] ?? '-'}, Content-Length ${h.headers?.['content-length'] ?? 'none'}`;
  if (bad.length) fail(label, `${bad.join('; ')} [${facts}]`);
  else pass(label, facts);
}

const filmsOf = (sectionId, limit) =>
  db
    .prepare("SELECT t.jf_id AS id, t.name FROM titles t WHERE t.section_id = ? AND t.kind <> 'series' AND EXISTS (SELECT 1 FROM media_files f WHERE f.title_id = t.id AND f.episode_id IS NULL) ORDER BY t.added_at DESC, t.id LIMIT ?")
    .all(sectionId, limit);
const seriesOf = (sectionId) =>
  db.prepare("SELECT t.jf_id AS id, t.name FROM titles t WHERE t.section_id = ? AND t.kind = 'series' AND t.episode_count > 0 ORDER BY t.added_at DESC, t.id LIMIT 1").get(sectionId);

/** One title as the phone gets it against what the panel says. Returns the two answers. */
async function compareTitle(t, problems) {
  const [p, a] = [await req(`${phone}/api/titles/${t.id}`), await admin(`/api/admin/titles/${t.id}`)];
  if (a.status !== 200) {
    problems.push(`${t.name}: the panel answers HTTP ${a.status}`);
    return null;
  }
  if (p.status === 404 && !a.json.visible) return { phone: null, admin: a.json };
  if (p.status !== 200) {
    problems.push(`${t.name}: HTTP ${p.status} for a phone`);
    return null;
  }
  if (typeof p.json.download !== 'boolean') problems.push(`${t.name}: no "download" true/false in the phone's answer (a backend older than T109)`);
  else if (a.json.kind === 'series' ? p.json.download !== false : p.json.download !== a.json.download.effective) {
    problems.push(`${t.name}: the phone gets download ${p.json.download}, the panel says ${a.json.download.effective}${a.json.download.blocked ? ` (${a.json.download.blocked})` : ''}`);
  }
  return { phone: p.json, admin: a.json };
}

async function asPhone() {
  heading(`3. What a phone gets through nginx (${phone})`);
  if (!lan) warn('The LAN address', 'this machine has no LAN address: asking as 127.0.0.1, so "another address" cannot be tried');

  // 3a. the button's field, title by title: the phone against the panel
  const problems = [];
  const films = { on: [], off: [] };
  for (const [key, sections] of [['on', allowedSections], ['off', refusedSections]]) {
    for (const s of sections) {
      if (films[key].length >= SAMPLE) break;
      for (const t of filmsOf(s.id, 2)) {
        const c = await compareTitle(t, problems);
        if (c?.phone) films[key].push({ ...t, phone: c.phone, admin: c.admin });
      }
    }
  }
  const all = [...films.on, ...films.off];
  if (problems.length) fail('The button, film by film', problems.slice(0, 5).join('; '));
  else if (all.length === 0) warn('The button, film by film', 'no film or clip in an active section to look at');
  else pass('The button, film by film', `${all.length} looked at: ${all.filter((t) => t.phone.download).length} with the button, ${all.filter((t) => !t.phone.download).length} without, each as the panel says`);

  // 3b. the same for the episodes of one series
  const sectionWithSeries = [...allowedSections, ...refusedSections].map((s) => seriesOf(s.id)).find(Boolean);
  if (sectionWithSeries) {
    const eProblems = [];
    const c = await compareTitle(sectionWithSeries, eProblems);
    let looked = 0;
    let withButton = 0;
    if (c?.phone) {
      const says = new Map(c.admin.episodes.map((e) => [e.id, e.download.effective]));
      for (const season of c.phone.seasons.slice(0, 3)) {
        const r = await req(`${phone}/api/seasons/${season.id}/episodes`);
        for (const e of r.json?.items ?? []) {
          looked++;
          if (e.download === true) withButton++;
          if (typeof e.download !== 'boolean') eProblems.push(`${e.name}: no "download" true/false`);
          else if (says.has(e.id) && says.get(e.id) !== e.download) eProblems.push(`episode ${e.number ?? e.name}: the phone gets ${e.download}, the panel says ${says.get(e.id)}`);
        }
      }
    }
    if (eProblems.length) fail(`The button, episode by episode (${sectionWithSeries.name})`, eProblems.slice(0, 5).join('; '));
    else if (looked) pass(`The button, episode by episode (${sectionWithSeries.name})`, `${looked} episode(s): ${withButton} with the button, each as the panel says; none for the series itself`);
  } else info('The button, episode by episode', 'no series in an active section');

  // 3c. what is not allowed answers exactly like what does not exist
  const unknown = await req(`${phone}/api/download/${'0'.repeat(31)}1`, { method: 'POST', body: {} });
  if (unknown.status !== 404 || unknown.json?.error?.code !== 'NOT_FOUND') {
    fail('POST /api/download of an unknown video', `HTTP ${unknown.status} ${unknown.json?.error?.code ?? ''} (should be 404 NOT_FOUND): is this backend T110 or newer?`);
    return;
  }
  const refused = films.off.find((t) => t.phone.download === false);
  if (refused) {
    const r = await req(`${phone}/api/download/${refused.id}`, { method: 'POST', body: {} });
    if (r.status === 404 && JSON.stringify(r.json) === JSON.stringify(unknown.json)) pass('A video that is not allowed', `${refused.name}: 404, word for word the answer of a video that does not exist`);
    else fail('A video that is not allowed', `${refused.name}: HTTP ${r.status} ${JSON.stringify(r.json).slice(0, 120)} (should be the same 404 as an unknown video)`);
  } else info('A video that is not allowed', 'none to try: every film looked at may be downloaded');
  const strict = await req(`${phone}/api/download/${'0'.repeat(31)}1`, { method: 'POST', body: { speed: 9 } });
  if (strict.status === 422) pass('A request with a field of its own', '422: the phone chooses nothing but the version');
  else fail('A request with a field of its own', `HTTP ${strict.status} (should be 422)`);

  // 3d. the link of one allowed film
  const pick = films.on.filter((t) => t.phone.download === true).sort((a, b) => (b.phone.files[0]?.sizeBytes ?? 0) - (a.phone.files[0]?.sizeBytes ?? 0))[0];
  if (!pick) {
    if (allowedSections.length) warn('The download itself', 'no film with the button in the sections that download (series only, or their files are not on the NAS): nothing to download');
    else info('The download itself', 'not tried: nothing is allowed yet (see the warning in part 2)');
    return;
  }
  const size = Number(db.prepare('SELECT f.size FROM media_files f JOIN titles t ON t.id = f.title_id WHERE t.jf_id = ? AND f.episode_id IS NULL ORDER BY f.id LIMIT 1').get(pick.id)?.size ?? 0);
  const link = await req(`${phone}/api/download/${pick.id}`, { method: 'POST', body: {} });
  if (link.status !== 200) {
    fail(`The link of "${pick.name}"`, `HTTP ${link.status} ${link.json?.error?.code ?? ''}${link.json?.error?.code === 'NAS_DOWN' || link.json?.error?.code === 'FILE_MISSING' ? ': the file is not reachable on the NAS just now' : ''}`);
    return;
  }
  const L = link.json;
  const lBad = [];
  if (!/^\/dl\/[A-Za-z0-9_.-]{20,}\/[^/]+$/.test(L.url ?? '')) lBad.push(`url ${String(L.url).slice(0, 60)}`);
  if (typeof L.name !== 'string' || !/\.[a-z0-9]{2,5}$/i.test(L.name)) lBad.push(`name ${L.name}`);
  if (L.sizeBytes !== pick.phone.files[0]?.sizeBytes) lBad.push(`sizeBytes ${L.sizeBytes}, the title page says ${pick.phone.files[0]?.sizeBytes}`);
  if (!(L.expiresInS >= 3600 && L.expiresInS <= 86400)) lBad.push(`expiresInS ${L.expiresInS} (1 to 24 hours)`);
  if (link.headers.get('cache-control')?.includes('no-store') !== true) lBad.push('not no-store');
  if (lBad.length) fail(`The link of "${pick.name}"`, lBad.join('; '));
  else pass(`The link of "${pick.name}"`, `saved as "${L.name}", ${sizeText(L.sizeBytes ?? 0)}, good for ${timeText(L.expiresInS)}`);
  if (lBad.length && !/^\/dl\//.test(L.url ?? '')) return;
  const url = `${phone}${L.url}`;

  // 3e. the first byte: an attachment under the title's name, resumable, nothing internal shown
  const first = await req(url, { headers: { Range: 'bytes=0-0' } });
  const disp = first.headers.get('content-disposition') ?? '';
  const named = /^attachment; filename\*=UTF-8''(.+)$/.exec(disp)?.[1];
  const hBad = [];
  if (first.status !== 206 || first.bytes !== 1) hBad.push(`HTTP ${first.status}, ${first.bytes} byte(s) (should be 206 and 1)`);
  let total = null;
  const cr = /^bytes 0-0\/(\d+)$/.exec(first.headers.get('content-range') ?? '');
  if (!cr) hBad.push(`Content-Range "${first.headers.get('content-range')}"`);
  else {
    total = Number(cr[1]);
    if (size > 0 && total !== size) hBad.push(`the file is ${total} bytes on the NAS, ${size} in the index: refresh the library`);
  }
  let decoded = null;
  try {
    decoded = named ? decodeURIComponent(named) : null;
  } catch {
    // a broken name
  }
  if (decoded !== L.name) hBad.push(`Content-Disposition "${disp.slice(0, 80)}" (should carry "${L.name}")`);
  for (const [k] of first.headers) if (k.startsWith('x-accel')) hBad.push(`${k} reaches the phone`);
  if (first.status === 206 && hBad.length === 0) pass('The first byte', `206, an attachment named "${decoded}", ${total} bytes in all`);
  else fail('The first byte', hBad.join('; ') + (first.status === 404 ? ': nginx cannot read the file (the NAS path, or the Sa7Nginx account)' : ''));
  if (first.status !== 206 || total === null) return;

  // 3f. resuming: a piece from the middle
  if (total > 4096) {
    const mid = Math.floor(total / 2);
    const piece = await req(url, { headers: { Range: `bytes=${mid}-${mid + 1023}` } });
    if (piece.status === 206 && piece.bytes === 1024 && piece.headers.get('content-range') === `bytes ${mid}-${mid + 1023}/${total}`) pass('Resuming (a piece from the middle)', `206, bytes ${mid}-${mid + 1023}`);
    else fail('Resuming (a piece from the middle)', `HTTP ${piece.status}, ${piece.bytes} bytes, Content-Range "${piece.headers.get('content-range')}"`);
  }

  // 3g. a download program is accepted on this path (owner's decision with T110)
  const agent = blockedAgents[0];
  if (agent) {
    const dm = await req(url, { headers: { Range: 'bytes=0-0', 'User-Agent': `${agent}/1.0 (sa7 verify)` } });
    if (dm.status === 206) pass(`A download program ("${agent}") on /dl/`, 'accepted: it is refused on the viewing path only');
    else fail(`A download program ("${agent}") on /dl/`, `HTTP ${dm.status} (should be 206)`);
  } else info('A download program on /dl/', 'no program is blocked on the viewing path, so nothing to tell apart');

  // 3h. a damaged link, and the same link from another address
  const cut = L.url.split('/');
  const g = cut[2];
  cut[2] = g.slice(0, -1) + (g.endsWith('A') ? 'B' : 'A');
  const damaged = await req(`${phone}${cut.join('/')}`, { headers: { Range: 'bytes=0-0' } });
  if (damaged.status === 403 && damaged.bytes < 64) pass('A damaged link', '403');
  else fail('A damaged link', `HTTP ${damaged.status}, ${damaged.bytes} bytes (should be 403 and no file)`);
  if (lan) {
    const other = await req(`${owner}${L.url}`, { headers: { Range: 'bytes=0-0' } });
    if (other.status === 403 && other.bytes < 64) pass('The link from another address (127.0.0.1)', '403: a link is for the phone that asked for it');
    else fail('The link from another address (127.0.0.1)', `HTTP ${other.status}, ${other.bytes} bytes (should be 403)`);
  }

  // 3i. the speed: a real piece, timed
  const allowed = pick.admin.downloadRate.bytesPerSecond;
  const eff = pick.admin.downloadRate.effective;
  const conn = Number(setting('dl.conn_per_client'));
  info('The speed allowed for it', `${policyText(eff)} (${fromText(eff.from)})${allowed ? ` = ${mbps(allowed)} for one download${pick.admin.downloadRate.seconds ? `, the whole file in ${timeText(pick.admin.downloadRate.seconds)}` : ''}` : ''}`);
  const want = allowed ? Math.min(total, MEASURE_MAX, Math.round(allowed * seconds)) : Math.min(total, UNCAPPED_BYTES);
  let second = null;
  const probe = (async () => {
    await sleep(1500);
    second = await req(url, { headers: { Range: 'bytes=0-0' } }).catch(() => ({ status: 0 }));
  })();
  const got = await timedGet(url, { headers: { 'User-Agent': CHROME, Range: `bytes=0-${want - 1}` }, timeoutMs: (allowed ? want / allowed : 60) * 3000 + 30000 }).catch((e) => ({ error: e.message }));
  await probe;
  if (got.error || got.status !== 206 || got.bytes !== want) {
    fail('The measured speed', got.error ? `stopped: ${got.error}` : `HTTP ${got.status}, ${got.bytes} of ${want} bytes`);
  } else {
    const took = got.ms / 1000;
    const measured = want / took;
    const text = `${sizeText(want)} in ${took.toFixed(1)} s = ${mbps(measured)}`;
    if (!allowed) info('The measured speed', `${text} (no cap: this is the link between the NAS, the server and this machine)`);
    else {
      const expected = want / allowed;
      // nginx paces in whole seconds, so a short piece may end a second early or late
      if (expected < 3) info('The measured speed', `${text}; the piece is too short to judge (${expected.toFixed(1)} s at the allowed speed): a larger file tells more`);
      else if (took < expected - 1.5) fail('The measured speed', `${text}: FASTER than the ${mbps(allowed)} allowed (${expected.toFixed(1)} s expected). The cap does not hold`);
      else if (took > expected * 1.5 + 2) warn('The measured speed', `${text}: slower than the ${mbps(allowed)} allowed (${expected.toFixed(1)} s expected). The NAS or the disk is the limit here, not the cap`);
      else pass('The measured speed', `${text}; allowed ${mbps(allowed)} (${expected.toFixed(1)} s expected)`);
    }
  }
  const long = got.ms > 2500;
  if (!long) info('A second download at the same time', 'not judged: the piece ended before the second one was asked');
  else if (conn === 1 && second?.status === 429) pass('A second download at the same time', '429: one at a time per subscriber');
  else if (conn === 1) fail('A second download at the same time', `HTTP ${second?.status}: nginx let it through with dl.conn_per_client = 1`);
  else if (second?.status === 206) pass('A second download at the same time', `accepted: ${conn} at a time are allowed (the speed is shared between them)`);
  else fail('A second download at the same time', `HTTP ${second?.status} with dl.conn_per_client = ${conn}`);

  // 3j. what a phone's download list needs: this film, and the film with the longest name
  await sleep(1200); // the connection of the piece above is closed by now
  await announced('The size, the type and the name a phone gets', pick);
  const marks = allowedSections.map(() => '?').join(',');
  const longest = db
    .prepare(`SELECT t.jf_id AS id, t.name FROM titles t WHERE t.section_id IN (${marks}) AND t.kind <> 'series' AND EXISTS (SELECT 1 FROM media_files f WHERE f.title_id = t.id AND f.episode_id IS NULL AND f.nas_path IS NOT NULL) ORDER BY length(t.name) DESC, t.id LIMIT 8`)
    .all(...allowedSections.map((s) => s.id));
  let other = null;
  for (const t of longest) {
    if (t.id === pick.id) break; // the film above is the longest itself
    const p = await req(`${phone}/api/titles/${t.id}`);
    if (p.status === 200 && p.json.download === true) {
      other = t;
      break;
    }
  }
  if (other) await announced(`The same for the longest name (${[...other.name].length} characters)`, other);
  else info('The same for the longest name', 'the film above has the longest name among those that download');

  // 3k. the page: the build that has the button
  const html = await (await fetch(`${phone}/title/${pick.id}`, { headers: { 'User-Agent': CHROME }, signal: AbortSignal.timeout(20000) })).text();
  const src = /<script[^>]+src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
  if (!src) warn('The page of the portal', 'could not find its script in the page');
  else {
    const js = await (await fetch(`${phone}${src}`, { signal: AbortSignal.timeout(20000) })).text();
    if (js.includes('/api/download/')) pass('The page of the portal', `${src} has the download button`);
    else fail('The page of the portal', `${src} has no download button: the frontend is older than T111 (deploy.ps1 builds it)`);
  }
}

// ---------------------------------------------------------------- run
try {
  if (database()) {
    const username = openSession();
    if (!username) fail('An admin account', 'none: run backend\\dist\\admin\\set-password.js first');
    else {
      await asOwner().catch((e) => fail('owner stopped', e.message));
      await asPhone().catch((e) => fail('phone stopped', e.message));
    }
  }
} catch (e) {
  fail('us10 stopped', e.message);
} finally {
  closeSession();
}
const ok = finish('us10', { port, lan, seconds }, OUT);
process.exit(ok ? 0 : 1);
