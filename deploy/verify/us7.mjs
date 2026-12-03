// T098 — User story 7 on the server: announcements, requests, reports, the owner's alerts (run by
// verify-us7.ps1).
//   node deploy\verify\us7.mjs [--port 80]
//
// It reads and asks only. The one thing it writes is its own admin session (15 minutes) in
// data\sa7.db, removed at the end: no password is asked or kept. No announcement, request or
// report is added: the two sends it tries are ones the backend refuses before writing, and the
// counts are compared before and after to show it.
//   1. the database of this build (migration 003_community, its copy before migrating), and no
//      subscriber address stored: only the keyed hash (data-model, client_hash)
//   2. what a phone gets through nginx: the announcements, the state of its requests, a request
//      and a report refused as they should be, the pages /request and /help
//   3. what the owner gets on the server: the pages' data, the header's counts as the database
//      has them, the daily limits; the owner's routes refused from a phone and without a session
// The phone side (sending, closing, the bar, the sheet, the alerts arriving) is the checklist:
// deploy/verify/checklist-us7.md.
// Results also in C:\Sa7Portal\logs\verify\us7.txt and .json.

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
  db.prepare("INSERT INTO admin_sessions (id_hash, user_id, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, '127.0.0.1', 'deploy/verify/us7.mjs')").run(sha256(token), u.id, now, now, now + 900);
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
const counts = () => ({
  requests: Number(db.prepare('SELECT COUNT(*) AS n FROM requests').get().n),
  votes: Number(db.prepare('SELECT COUNT(*) AS n FROM request_votes').get().n),
  reports: Number(db.prepare('SELECT COUNT(*) AS n FROM reports').get().n),
});

// ---------------------------------------------------------------- 1. the database
function database() {
  heading('1. The database of this build (migration 003_community)');
  if (!fs.existsSync(DB)) {
    fail('data\\sa7.db', `${DB} not found`);
    return false;
  }
  db = new DatabaseSync(DB);
  db.exec('PRAGMA busy_timeout = 5000');
  const done = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()
    ? db.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version').all()
    : [];
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('announcements', 'requests', 'request_votes', 'reports')").all().map((r) => r.name);
  const m3 = done.find((m) => Number(m.version) === 3);
  if (!m3 || tables.length !== 4) {
    fail('Migration 003_community', `not applied (found: ${done.map((m) => m.version).join(', ') || 'none'}): git pull, then deploy.ps1, then run this again`);
    return false;
  }
  pass('Migration 003_community', `applied ${new Date(Number(m3.applied_at) * 1000).toISOString().slice(0, 16).replace('T', ' ')} UTC; tables announcements, requests, request_votes, reports`);
  const copies = fs.existsSync(BACKUPS) ? fs.readdirSync(BACKUPS).filter((f) => /before-003\.db$/.test(f)) : [];
  if (copies.length) pass('The copy before migrating', `data\\backups\\${copies.sort().at(-1)}`);
  else warn('The copy before migrating', 'no data\\backups\\*-before-003.db: was the database new when 003 was applied?');

  if (!env.SA7_SESSION_SECRET) fail('SA7_SESSION_SECRET in .env', 'missing: the subscribers\' hash needs it');
  else pass('SA7_SESSION_SECRET in .env', 'present (the key of the subscribers\' hash)');
  const hashes = [
    ...db.prepare('SELECT client_hash AS h FROM request_votes').all(),
    ...db.prepare('SELECT client_hash AS h FROM reports').all(),
  ].map((r) => String(r.h));
  const odd = hashes.filter((h) => !/^[0-9a-f]{16}$/.test(h));
  if (odd.length) fail('No subscriber address stored', `${odd.length} row(s) whose client_hash is not a 16-character hash`);
  else pass('No subscriber address stored', hashes.length ? `${hashes.length} row(s), each a 16-character keyed hash` : 'no request or report yet');
  const c = counts();
  info('Now in the database', `${Number(db.prepare('SELECT COUNT(*) AS n FROM announcements').get().n)} announcement(s), ${c.requests} request(s) with ${c.votes} vote(s), ${c.reports} report(s)`);
  return true;
}

// ---------------------------------------------------------------- 2. as a phone
async function asPhone() {
  heading(`2. What a phone gets through nginx (${phone})`);
  let r = await req(`${phone}/api/announcements`);
  if (r.status !== 200 || !Array.isArray(r.json?.items)) fail('GET /api/announcements', `HTTP ${r.status} ${r.json?.error?.code ?? ''}`);
  else {
    const items = r.json.items;
    const cache = r.headers.get('cache-control') ?? '';
    const ok = items.length <= 3 && items.every((a) => a.dismissible === (a.kind !== 'maintenance') && typeof a.version === 'number');
    if (ok && cache.includes('no-store')) pass('GET /api/announcements', `${items.length} on now${items.length ? `: ${items.map((a) => `${a.kind} "${String(a.text).slice(0, 40)}"`).join('; ')}` : ''}; Cache-Control ${cache}`);
    else fail('GET /api/announcements', `${items.length} item(s); Cache-Control "${cache}"; shape ${ok ? 'ok' : 'wrong'}`);
  }

  r = await req(`${phone}/api/requests/status?ids=`);
  if (r.status === 200 && Array.isArray(r.json?.items)) pass('GET /api/requests/status', 'answers (a phone with no request: an empty list)');
  else fail('GET /api/requests/status', `HTTP ${r.status}`);
  r = await req(`${phone}/api/requests/status?ids=${Array.from({ length: 51 }, (_, i) => i + 1).join(',')}`);
  if (r.status === 400) pass('More than 50 numbers at once', 'refused (400)');
  else fail('More than 50 numbers at once', `HTTP ${r.status}`);

  const before = counts();
  r = await req(`${phone}/api/requests`, { method: 'POST', body: { title: '', kind: 'movie' } });
  if (r.status === 422 && r.json?.error?.code === 'VALIDATION') pass('A request with no name', 'refused (422 VALIDATION)');
  else fail('A request with no name', `HTTP ${r.status} ${r.json?.error?.code ?? ''}`);
  const unknown = '0'.repeat(31) + '1';
  r = await req(`${phone}/api/reports`, { method: 'POST', body: { itemId: unknown, kind: 'other', note: 'deploy/verify/us7.mjs' } });
  if (r.status === 404) pass('A report on a title that does not exist', 'refused (404)');
  else fail('A report on a title that does not exist', `HTTP ${r.status} ${r.json?.error?.code ?? ''}`);
  const after = counts();
  if (JSON.stringify(after) === JSON.stringify(before)) pass('Nothing written by those two', 'the counts are the same');
  else warn('Nothing written by those two', `counts changed ${JSON.stringify(before)} -> ${JSON.stringify(after)} (a subscriber sending at the same moment?)`);

  for (const p of ['/request', '/help']) {
    const page = await req(`${phone}${p}`);
    if (page.status === 200 && /<div id="root"/.test(page.text)) pass(`The page ${p}`, 'HTTP 200');
    else fail(`The page ${p}`, `HTTP ${page.status}`);
  }
}

// ---------------------------------------------------------------- 3. as the owner
async function asOwner() {
  heading('3. What the owner gets on the server (127.0.0.1)');
  let r = await admin('/api/admin/announcements');
  if (r.status === 200) {
    const by = (s) => r.json.items.filter((a) => a.state === s).length;
    pass('Announcements', `${r.json.items.length}: ${by('live')} on now, ${by('scheduled')} scheduled, ${by('ended')} ended, ${by('off')} off`);
    if (by('live') > 3) warn('  more than three on now', 'the phones show the first three only (decision e1)');
  } else fail('GET /api/admin/announcements', `HTTP ${r.status}`);

  r = await admin('/api/admin/requests?status=all');
  let fresh = null;
  if (r.status === 200) {
    fresh = r.json.counts.new;
    const top = r.json.items.filter((x) => x.status === 'new' || x.status === 'in_progress').slice(0, 3);
    pass('Requests', `new ${r.json.counts.new}, in progress ${r.json.counts.in_progress}, done ${r.json.counts.done}, rejected ${r.json.counts.rejected}${top.length ? `; most asked: ${top.map((x) => `"${x.title}" (${x.votes})`).join(', ')}` : ''}`);
  } else fail('GET /api/admin/requests', `HTTP ${r.status}`);

  r = await admin('/api/admin/reports?status=open');
  let open = null;
  if (r.status === 200) {
    open = r.json.counts.open;
    pass('Reports', `${r.json.counts.open} title(s) with open reports, ${r.json.counts.resolved} with resolved ones${r.json.items.length ? `; most reported: ${r.json.items.slice(0, 3).map((g) => `"${g.name || g.titleId}" (${g.count})`).join(', ')}` : ''}`);
  } else fail('GET /api/admin/reports', `HTTP ${r.status}`);

  r = await admin('/api/admin/titles?q=a');
  if (r.status === 200 && Array.isArray(r.json?.items)) pass('Finding a title to correct', `answers (${r.json.items.length} for "a")`);
  else fail('GET /api/admin/titles?q=', `HTTP ${r.status}`);

  r = await admin('/api/admin/me');
  if (r.status === 200) {
    const a = r.json.alerts;
    const same = (fresh === null || a.requests === fresh) && (open === null || a.reports === open);
    if (same) pass("The header's counts", `reports ${a.reports}, new requests ${a.requests}, channels stopped ${a.channelsDown}, new libraries ${a.pendingSections}`);
    else fail("The header's counts", `me says reports ${a.reports}, requests ${a.requests}; the pages say ${open}, ${fresh}`);
  } else fail('GET /api/admin/me', `HTTP ${r.status}`);

  r = await admin('/api/admin/settings');
  if (r.status === 200) {
    for (const k of ['community.requests_per_day', 'community.reports_per_day']) {
      const since = r.json.meta?.[k]?.since ?? null;
      if (since) fail(k, `still marked "not in use yet (${since})": this backend is older than T095/T096`);
      else pass(k, `${r.json.values[k]} a day per phone`);
    }
  } else fail('GET /api/admin/settings', `HTTP ${r.status}`);

  for (const p of ['/api/admin/requests', '/api/admin/reports', '/api/admin/announcements']) {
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
  fail('us7 stopped', e.message);
} finally {
  closeSession();
}
const ok = finish('us7', { port, lan }, OUT);
process.exit(ok ? 0 : 1);
