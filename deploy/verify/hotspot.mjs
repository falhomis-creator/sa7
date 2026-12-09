// T135.1 — «نافذة الهوتسبوت» on the server (FR-1617; decision ق-12; run by verify-hotspot.ps1).
//   node deploy\verify\hotspot.mjs [--port 80]
//
// It reads and asks only: no admin session, no setting changed. One refused POST to the public path
// (nginx answers 403 without writing anything).
//
//   1. the settings hotspot.promo.* as set, and what else decides the answer (the free cards and the
//      predictions switched on, maintenance, the matches open for predictions now)
//   2. the file the backend writes (data\public\hotspot-promo.json): there, JSON of version 1, and
//      no item whose kickoff passed more than two minutes ago (that would say the backend stopped
//      rewriting it)
//   3. as the hotspot page asks (another origin) through nginx: the same text as the file, as JSON,
//      CORS open, cached 15 seconds, no cookie; a POST refused; nothing else under /api/public/;
//      every item with exactly the fields of the contract and a path into the portal, never an
//      address; no other field (cards, pools, winners, draws, row ids)
//   4. nginx's access log: no line for this path (one line per sign-in otherwise)
//   5. the line for the MikroTik's walled garden, to apply in T135.3 (printed, not applied)
// Results also in C:\Sa7Portal\logs\verify\hotspot.txt and .json.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NGINX_DIR, ROOT, fail, finish, heading, info, pass, readEnv, warn } from './lib/common.mjs';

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
const FILE = path.join(ROOT, 'data', 'public', 'hotspot-promo.json');
const PATH = '/api/public/hotspot-promo';
const ACCESS_LOG = path.join(NGINX_DIR, 'logs', 'access.log');
const LOG_TAIL = 8 * 1_048_576;
/** The portal's address the subscribers use (the MikroTik pages keep it fixed, T135.2). */
const PORTAL_HOST = arg('host', '192.168.76.66');
const ITEM_KEYS = ['countdownTo', 'cap', 'cta', 'key', 'kind', 'sub', 'title', 'until', 'where', 'body'].sort();
const TOP_KEYS = ['items', 'note', 'on', 'ttl', 'v'].sort();
const CTA_KEYS = ['label', 'path'];

async function req(url, { method = 'GET', headers = {}, body } = {}) {
  const res = await fetch(url, { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
  return { status: res.status, headers: res.headers, text: await res.text() };
}
const sameKeys = (o, want) => JSON.stringify(Object.keys(o).sort()) === JSON.stringify(want);

// ---------------------------------------------------------------- 1. the settings
function settings() {
  heading('1. The settings and what decides the answer');
  if (!fs.existsSync(DB)) {
    fail('The database', `${DB} not found`);
    return;
  }
  const db = new DatabaseSync(DB, { readOnly: true });
  try {
    const get = (k, d) => {
      const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
      if (!r) return d;
      try {
        return JSON.parse(r.value);
      } catch {
        return d;
      }
    };
    info('hotspot.promo.enabled', JSON.stringify(get('hotspot.promo.enabled', true)));
    info('hotspot.promo.note', JSON.stringify(get('hotspot.promo.note', '(the default)')));
    info('hotspot.promo.cap_hours', JSON.stringify(get('hotspot.promo.cap_hours', 0)));
    info('The free cards / the predictions', `cards.enabled ${JSON.stringify(get('cards.enabled', false))}, cards.predict.enabled ${JSON.stringify(get('cards.predict.enabled', false))}`);
    info('Maintenance', JSON.stringify(get('maintenance.enabled', false)));
    const now = Math.floor(Date.now() / 1000);
    const open = db.prepare("SELECT COUNT(DISTINCT provider || '/' || provider_match_id) AS n FROM prediction_rounds WHERE status = 'open' AND kickoff_at > ?").get(now);
    info('Matches open for predictions now', String(open?.n ?? 0));
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------- 2. the file
function file() {
  heading('2. The file the backend writes');
  if (!fs.existsSync(FILE)) {
    fail('The file', `${FILE} not found: is the backend of T135.1 deployed and running?`);
    return null;
  }
  const text = fs.readFileSync(FILE, 'utf8');
  let doc;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    fail('The file', `not JSON: ${e.message}`);
    return null;
  }
  const st = fs.statSync(FILE);
  if (doc.v === 1 && sameKeys(doc, TOP_KEYS)) pass('The file', `version 1, ${doc.items.length} item(s), on ${doc.on}, last changed ${st.mtime.toISOString()}`);
  else fail('The file', `unexpected shape: ${text.slice(0, 200)}`);
  const late = doc.items?.filter((x) => typeof x.until === 'number' && x.until < Date.now() / 1000 - 120) ?? [];
  if (late.length) fail('Rewritten in time', `${late.length} item(s) past their kickoff by more than 2 minutes: the backend does not rewrite the file (its log says why)`);
  else pass('Rewritten in time', 'no item past its kickoff');
  return text;
}

// ---------------------------------------------------------------- 3. through nginx
async function public_(fileText) {
  heading('3. As the hotspot page asks, through nginx');
  const base = `http://127.0.0.1:${port}`;
  const r = await req(`${base}${PATH}`, { headers: { Origin: 'http://sa7.com', Host: PORTAL_HOST } });
  if (r.status !== 200) {
    fail('The answer', `status ${r.status} (nginx.conf of T135.1 not deployed?)`);
    return;
  }
  const h = (k) => r.headers.get(k);
  const want = { 'content-type': 'application/json; charset=utf-8', 'access-control-allow-origin': '*', 'cache-control': 'public, max-age=15', 'x-content-type-options': 'nosniff' };
  const wrong = Object.entries(want).filter(([k, v]) => h(k) !== v);
  if (h('set-cookie')) wrong.push(['set-cookie', 'none']);
  if (wrong.length) fail('The answer\'s headers', wrong.map(([k, v]) => `${k}: ${h(k)} (want ${v})`).join('; '));
  else pass('The answer\'s headers', 'JSON, CORS for the hotspot\'s pages, cached 15 seconds, no cookie');
  if (fileText !== null) {
    if (r.text === fileText) pass('The same as the file', `${Buffer.byteLength(r.text)} bytes`);
    else warn('The same as the file', 'different (the backend rewrote it between the two reads? run again)');
  }
  let doc;
  try {
    doc = JSON.parse(r.text);
  } catch {
    fail('The answer', 'not JSON');
    return;
  }
  const bad = (doc.items ?? []).filter((x) => !sameKeys(x, ITEM_KEYS) || typeof x.cta?.path !== 'string' || !x.cta.path.startsWith('/') || x.cta.path.startsWith('//'));
  if (bad.length) fail('The items', `${bad.length} item(s) not as the contract says (fields, or a link that is not a path of the portal)`);
  else pass('The items', `${doc.items?.length ?? 0} item(s), each with the contract's fields and a path into the portal`);
  // the contract's fields and no other: no count of cards or predictions, no pool, no draw, no row id
  const extra = !sameKeys(doc, TOP_KEYS) || (doc.items ?? []).some((x) => typeof x.cta !== 'object' || !sameKeys(x.cta, CTA_KEYS) || !/^p-[0-9a-f]{12}$/.test(String(x.key)));
  if (extra) fail('Nothing internal', 'fields beyond the contract\'s, or a key that is not a hash');
  else pass('Nothing internal', 'only the contract\'s fields: no cards, pools, winners, draws or row ids');
  for (const x of doc.items ?? []) info(`  ${x.title}`, `${x.sub} · ${x.body ?? '(no text)'}`);

  const post = await req(`${base}${PATH}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  if (post.status === 403) pass('Only GET', 'a POST is refused (403)');
  else fail('Only GET', `a POST got ${post.status}`);
  const other = await req(`${base}/api/public/other`);
  if (other.status === 404) pass('Nothing else under /api/public/', '404');
  else fail('Nothing else under /api/public/', `got ${other.status}`);
}

// ---------------------------------------------------------------- 4. the access log
function accessLog() {
  heading('4. nginx\'s access log');
  if (!fs.existsSync(ACCESS_LOG)) {
    warn('The access log', `${ACCESS_LOG} not found`);
    return;
  }
  const size = fs.statSync(ACCESS_LOG).size;
  const len = Math.min(size, LOG_TAIL);
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(ACCESS_LOG, 'r');
  fs.readSync(fd, buf, 0, len, size - len);
  fs.closeSync(fd);
  const n = (buf.toString('utf8').match(/"[A-Z]+ \/api\/public\/hotspot-promo"/g) ?? []).length;
  if (n) fail('Not in the access log', `${n} line(s) for ${PATH} in the last 8 MB: nginx.conf of T135.1 not in effect?`);
  else pass('Not in the access log', `no line for ${PATH} in the last 8 MB`);
}

// ---------------------------------------------------------------- run
try {
  settings();
  const text = file();
  await public_(text);
  accessLog();
  heading('5. For the MikroTik (T135.3, not applied here)');
  info('Walled garden', `/ip hotspot walled-garden add dst-host=${PORTAL_HOST} path=${PATH} action=allow comment="sa7 promo"`);
  info('From a phone before the sign-in', `http://${PORTAL_HOST}${PATH} answers through the walled garden only after that line`);
} catch (e) {
  fail('The check stopped', e instanceof Error ? e.message : String(e));
}
const ok = finish('hotspot', { port }, OUT);
process.exit(ok ? 0 : 1);
