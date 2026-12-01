// HTTP checks of the portal through nginx (T030, T031, T033). Run on the server only.
//   node deploy\verify\foundation.mjs --mode install|deploy|full [--port 8088]
//
// install  health through nginx, the phone view, admin closed to others, and nginx (running as the
//          service account) reading an Arabic-named NAS file with the same bytes as a direct read
// deploy   the final check of deploy.ps1: home page, health, front end and backend on the same
//          build, a poster, a grant-like answer (206). Quick: no speed measurements.
// full     everything above plus what Phase 0 could not test (contract 5.3, T033):
//          speed from X-Accel-Limit-Rate and burst from X-Sa7-Burst in /_nas/ and /_jf/,
//          3 connections per address then 429, the image cache, the live channels.
//
// Uses the server-only route /s/_probe/ (backend routes/probe.ts). Reads, changes nothing.
// Results are also written to C:\Sa7Portal\logs\verify\foundation-<mode>.txt and .json.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ROOT, fail, finish, heading, info, pass, readEnv, timedGet, warn } from './lib/common.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : def;
};
const mode = arg('mode', 'full');
if (!['install', 'deploy', 'full'].includes(mode)) {
  console.log('usage: foundation.mjs --mode install|deploy|full [--port 8088]');
  process.exit(1);
}
const env = readEnv();
const port = Number(arg('port', env.SA7_PUBLIC_PORT || 8088));
const base = `http://127.0.0.1:${port}`;
const MB = 1024 * 1024;

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const sec = (ms) => `${(ms / 1000).toFixed(2)} s`;

async function getJson(url, headers = {}) {
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(15000) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: res.status, headers: res.headers, json, text };
}

/** The server's own LAN address (192.168.76.66): requests to it count as a phone, not the server. */
function lanAddress() {
  const all = Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
  return all.find((a) => a.startsWith('192.168.76.')) ?? all[0] ?? null;
}

function readStart(file, bytes) {
  // The catalogue holds Windows paths; the Linux build container mounts test files at //host/share.
  const fd = fs.openSync(process.platform === 'win32' ? file : file.split(String.fromCharCode(92)).join('/'), 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

let probe = null;

async function checkHealth() {
  heading('Health through nginx');
  const h = await getJson(`${base}/api/health`);
  if (h.status !== 200 || !h.json) {
    fail('GET /api/health through nginx', `HTTP ${h.status}`);
    return null;
  }
  const j = h.json;
  const detail = `status ${j.status}, build ${h.headers.get('x-sa7-build')}, db ${j.db}, jellyfin ${j.jellyfin}, nas ${j.nas}, titles ${j.catalog?.titles ?? '?'}`;
  if (j.status === 'ok') pass('GET /api/health through nginx', detail);
  else warn('GET /api/health through nginx', detail);
  return { json: j, build: h.headers.get('x-sa7-build') };
}

async function checkPhoneView() {
  heading('As a phone (the server\'s LAN address)');
  const lan = lanAddress();
  if (!lan) {
    info('Phone view', 'no LAN address found; skipped');
    return;
  }
  const h = await getJson(`http://${lan}:${port}/api/health`);
  if (h.status === 200 && h.json && !('catalog' in h.json)) pass(`GET http://${lan}:${port}/api/health`, 'answers without the server details');
  else fail(`GET http://${lan}:${port}/api/health`, `HTTP ${h.status}${h.json && 'catalog' in h.json ? ', and it shows the server details' : ''}`);
  for (const p of ['/api/admin/settings', '/admin', '/s/_probe/file']) {
    const r = await fetch(`http://${lan}:${port}${p}`, { signal: AbortSignal.timeout(10000) });
    await r.arrayBuffer();
    if (r.status === 403) pass(`${p} closed to others`, 'HTTP 403');
    else fail(`${p} closed to others`, `HTTP ${r.status}, expected 403`);
  }
}

async function checkNasFile() {
  heading('nginx reads the NAS (as the service account)');
  const f = await getJson(`${base}/s/_probe/file`);
  if (f.status !== 200 || !f.json?.source) {
    fail('A catalogued NAS file to test with', `HTTP ${f.status} ${f.text.slice(0, 120)}`);
    return false;
  }
  probe = f.json;
  info('Test file', `${probe.fileName} (${(probe.size / MB).toFixed(0)} MB${probe.arabic ? ', Arabic name' : ''})`);
  let direct;
  try {
    direct = readStart(probe.nasPath, MB);
  } catch (e) {
    fail('Direct read of the same file (this PowerShell account)', e.message);
    return false;
  }
  const r = await timedGet(`${base}/s/_probe/nas/${probe.source}?rate=0&burst=0`, { headers: { Range: `bytes=0-${MB - 1}` } });
  if ((r.status === 206 || r.status === 200) && r.sha256 === sha(direct)) {
    pass('Arabic-named NAS file through /s/ -> /_nas/', `HTTP ${r.status}, first 1 MB identical, ${sec(r.ms)}, type ${r.headers.get('content-type')}`);
    return true;
  }
  const why = r.status === 206 || r.status === 200 ? 'the bytes differ' : `HTTP ${r.status}`;
  fail('Arabic-named NAS file through /s/ -> /_nas/', `${why}; if 403/404/500, see C:\\Sa7Portal\\nginx\\logs\\error.log (is Sa7Nginx running as .\\Administrator?)`);
  return false;
}

async function checkFrontend(health) {
  heading('Front end');
  const home = await fetch(`${base}/`, { signal: AbortSignal.timeout(10000) });
  const html = await home.text();
  if (home.status === 200 && html.includes('id="root"')) pass('Home page on port ' + port, 'HTTP 200');
  else {
    fail('Home page on port ' + port, `HTTP ${home.status}`);
    return;
  }
  if (fs.existsSync(path.join(ROOT, 'frontend', 'dist', 'maintenance.html'))) pass('Built-in maintenance page present');
  else fail('Built-in maintenance page present', 'frontend\\dist\\maintenance.html missing');
  const script = /<script[^>]+src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
  const build = health?.build;
  if (!script || !build) {
    warn('Front end and backend on the same build', 'could not find the script or the build header');
    return;
  }
  const js = await (await fetch(`${base}${script}`, { signal: AbortSignal.timeout(10000) })).text();
  if (build === 'dev') warn('Front end and backend on the same build', 'the backend reports "dev" (no build.json)');
  else if (['"', "'", '`'].some((q) => js.includes(`${q}${build}${q}`))) pass('Front end and backend on the same build', build);
  else fail('Front end and backend on the same build', `backend ${build}, the front end was built for another commit`);
}

async function checkImage() {
  heading('Posters');
  if (!probe) return;
  const url = `${base}/img/${probe.item}/Primary/240?t=verify`;
  const a = await timedGet(url);
  if (a.status === 200) pass('Poster through /img/ (Jellyfin -> WebP)', `${a.headers.get('content-type')}, ${a.bytes} bytes, cache ${a.headers.get('x-cache')}`);
  else if (a.status === 404) info('Poster through /img/', 'this title has no poster in Jellyfin (404 from Jellyfin, so the path works)');
  else {
    fail('Poster through /img/', `HTTP ${a.status}`);
    return;
  }
  if (mode === 'full' && a.status === 200) {
    const b = await timedGet(url);
    if (b.headers.get('x-cache') === 'HIT') pass('Second request served from the image cache', sec(b.ms));
    else warn('Second request served from the image cache', `X-Cache ${b.headers.get('x-cache')}`);
  }
  const bad = await timedGet(`${base}/img/${probe.item}/Primary/999`);
  if (bad.status === 404) pass('Odd image sizes refused by nginx', 'HTTP 404');
  else fail('Odd image sizes refused by nginx', `HTTP ${bad.status}`);
}

async function checkSpeed(route) {
  // nginx lets one second's worth pass at once (limit = rate x (seconds + 1)), so 768 KB at
  // 256 KB/s takes about 2 s; with a 1 MB burst the first 1 MB comes at once.
  const rate = 256 * 1024;
  const slow = await timedGet(`${base}/s/_probe/${route}/${probe.source}?rate=${rate}&burst=0`, { headers: { Range: `bytes=0-${3 * rate - 1}` } });
  const okSlow = slow.status === 206 && slow.bytes === 3 * rate && slow.ms > 1400 && slow.ms < 3800;
  (okSlow ? pass : fail)(`/_${route}/: speed from X-Accel-Limit-Rate`, `HTTP ${slow.status}, 768 KB at 256 KB/s in ${sec(slow.ms)} (expected about 2 s)`);
  const fast = await timedGet(`${base}/s/_probe/${route}/${probe.source}?rate=${rate}&burst=${MB}`, { headers: { Range: `bytes=0-${MB - 1}` } });
  const okFast = fast.status === 206 && fast.bytes === MB && fast.ms < 1500;
  (okFast ? pass : fail)(`/_${route}/: first burst from X-Sa7-Burst`, `HTTP ${fast.status}, 1 MB with a 1 MB burst in ${sec(fast.ms)} (expected well under 1 s)`);
}

async function checkJellyfinRoute() {
  const r = await timedGet(`${base}/s/_probe/jf/${probe.source}?rate=0&burst=0`, { headers: { Range: `bytes=0-${MB - 1}` } });
  let direct = null;
  try {
    direct = readStart(probe.nasPath, MB);
  } catch {
    // the NAS check above already reported it
  }
  if (r.status === 206 && direct && r.sha256 === sha(direct)) pass('Same file through /_jf/ (Jellyfin, portal token from sa7-secrets.conf)', `HTTP 206, first 1 MB identical, ${sec(r.ms)}`);
  else fail('Same file through /_jf/ (Jellyfin, portal token from sa7-secrets.conf)', `HTTP ${r.status}${r.status === 401 ? ' - the token in sa7-secrets.conf was refused' : ''}`);
  return r.status === 206;
}

async function checkConnections() {
  const one = (i) =>
    new Promise((r) => setTimeout(r, i * 100)).then(() =>
      timedGet(`${base}/s/_probe/nas/${probe.source}?rate=65536&burst=0`, { headers: { Range: `bytes=0-${3 * 65536 - 1}` }, timeoutMs: 20000 }),
    );
  const all = await Promise.all([0, 1, 2, 3].map(one));
  const codes = all.map((r) => r.status).sort();
  if (codes.join(',') === '206,206,206,429') pass('3 video connections per address, the 4th refused', codes.join(', '));
  else fail('3 video connections per address, the 4th refused', `got ${codes.join(', ')} (setting stream.conn_per_client is 3 unless changed)`);
}

async function checkLive() {
  heading('Live channels');
  let dir = null;
  try {
    const conf = fs.readFileSync(path.join(ROOT, 'nginx', 'conf', 'sa7-dynamic-live.conf'), 'utf8');
    dir = /alias "(.+)\/\$sa7_live\.m3u8"/.exec(conf)?.[1] ?? null;
  } catch {
    // no file
  }
  if (!dir) {
    warn('Live folder', 'not found in nginx\\conf\\sa7-dynamic-live.conf');
    return;
  }
  let list = [];
  try {
    list = fs.readdirSync(dir).filter((f) => /^[A-Za-z0-9_-]+\.m3u8$/.test(f));
  } catch (e) {
    info('Live folder', `${dir}: ${e.code ?? e.message} (OSCastPro not writing now?)`);
    return;
  }
  if (!list.length) {
    info('Live folder', `${dir}: no .m3u8 file now (OSCastPro not running?)`);
    return;
  }
  const r = await timedGet(`${base}/live/${list[0]}`);
  if (r.status === 200) pass(`/live/${list[0]}`, `${r.headers.get('content-type')}, cache ${r.headers.get('cache-control')}`);
  else fail(`/live/${list[0]}`, `HTTP ${r.status}`);
}

async function main() {
  info('Mode', `${mode}, nginx on port ${port}`);
  const health = await checkHealth();
  if (mode !== 'deploy') await checkPhoneView();
  if (mode !== 'install') await checkFrontend(health);
  const nasOk = await checkNasFile();
  if (mode !== 'install' && nasOk) await checkImage();
  if (mode === 'full' && nasOk) {
    heading('Speed, burst and connections (contract 5.3)');
    await checkSpeed('nas');
    if (await checkJellyfinRoute()) await checkSpeed('jf');
    await checkConnections();
  }
  if (mode === 'full') await checkLive();
}

try {
  await main();
} catch (e) {
  fail('unexpected error', e && e.message ? e.message : String(e));
}
const ok = finish(`foundation-${mode}`, { port }, path.join(ROOT, 'logs', 'verify'));
process.exitCode = ok ? 0 : 1;
