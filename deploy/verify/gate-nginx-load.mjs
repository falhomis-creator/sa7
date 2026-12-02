// T009 - Gate R2: can nginx for Windows carry the portal's video traffic?
// Usage: node deploy/verify/gate-nginx-load.mjs [--seconds 300] [--connections 300] [--mbps 800]
//
// Runs a throw-away nginx on port 8088 plus a tiny local "backend" on 127.0.0.1:8789, then:
//   1. checks the features the design relies on: shared memory (limit_conn_zone, proxy_cache),
//      X-Accel-Redirect from a backend, per-request speed via X-Accel-Limit-Rate, limit_conn;
//   2. streams a test file to N parallel connections, each capped so the total equals the target,
//      while measuring throughput, errors, response time and nginx CPU.
// Traffic stays inside the server (127.0.0.1). Uses cache/gate/ for a 256 MB test file.

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import {
  ROOT, GATE_PORT, startNginx, confHeader, toFwd, nginxVersion, ensureDir, sleep, timedGet, percentile,
  pass, fail, warn, info, heading, finish,
} from './lib/common.mjs';

const GATE = 'gate-nginx';
const argv = process.argv.slice(2);
// "--seconds 600" and "--seconds=600" (verify-phase0.ps1 passes the second form). A value that is
// not a positive number stops the script instead of falling back to the default without a word.
const arg = (n, d) => {
  let raw;
  const eq = argv.find((a) => a.startsWith(`--${n}=`));
  if (eq !== undefined) raw = eq.slice(n.length + 3);
  else {
    const i = argv.indexOf(`--${n}`);
    if (i >= 0) raw = argv[i + 1];
  }
  if (raw === undefined) return d;
  const v = Number(raw);
  if (!Number.isFinite(v) || v <= 0) {
    console.error(`--${n}: "${raw}" is not a positive number`);
    process.exit(2);
  }
  return v;
};
const SECONDS = arg('seconds', 300);
const CONNS = arg('connections', 300);
const TARGET_MBPS = arg('mbps', 800);
const RATE = Math.floor((TARGET_MBPS * 1e6) / 8 / CONNS); // bytes per second per connection
const BACKEND_PORT = 8789;
const WARMUP = 15; // seconds excluded from the averages
const base = `http://127.0.0.1:${GATE_PORT}`;
const metrics = {};

// ------------------------------------------------------------------ prepare
heading('Prepare');
const gateDir = ensureDir(path.join(ROOT, 'cache', 'gate'));
const filesDir = ensureDir(path.join(gateDir, 'files'));
const cacheDir = ensureDir(path.join(gateDir, 'pc'));
const BIG_MB = 256;
const big = path.join(filesDir, 'test.bin');
if (!fs.existsSync(big) || fs.statSync(big).size !== BIG_MB * 1048576) {
  const chunk = crypto.randomBytes(1048576);
  const fd = fs.openSync(big, 'w');
  for (let i = 0; i < BIG_MB; i++) fs.writeSync(fd, chunk);
  fs.closeSync(fd);
}
fs.writeFileSync(path.join(filesDir, 'small.bin'), crypto.randomBytes(4096));
info('Test files ready', `${BIG_MB} MB in ${filesDir}`);

const vtext = nginxVersion();
const has = (m) => vtext.includes(m);
info('nginx build', (vtext.split(/\r?\n/)[0] || '').replace(/^nginx version:\s*/, ''));
info('nginx modules', ['http_stub_status_module', 'http_realip_module', 'http_secure_link_module', 'http_sub_module', 'http_ssl_module']
  .map((m) => `${m.replace(/^http_|_module$/g, '')}=${has(m) ? 'yes' : 'no'}`).join(', '));

// ------------------------------------------------------------------ backend
let backendHits = 0;
const backend = http.createServer((req, res) => {
  backendHits++;
  const m = req.url.match(/^\/s\/(\d+)\/([\w.-]+)$/);
  if (m) {
    res.writeHead(200, { 'X-Accel-Redirect': `/_int/${m[2]}`, 'X-Accel-Limit-Rate': m[1] });
    return res.end();
  }
  if (req.url.startsWith('/raw/')) {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'max-age=60' });
    return res.end(`cached-ok ${Date.now()}`);
  }
  res.writeHead(404);
  res.end();
});
await new Promise((r) => backend.listen(BACKEND_PORT, '127.0.0.1', r));

const F = toFwd(filesDir) + '/';
const conf = `${confHeader('gate-nginx', 8192)}
http {
  include mime.types;
  default_type application/octet-stream;
  access_log off;
  sendfile on;
  keepalive_timeout 30;
  limit_conn_zone $binary_remote_addr zone=gate_conn:10m;
  limit_conn_status 429;
  proxy_cache_path ${toFwd(cacheDir)} levels=1 keys_zone=gate_cache:2m max_size=50m inactive=1m;
  server {
    listen ${GATE_PORT};
    location /s/ { proxy_pass http://127.0.0.1:${BACKEND_PORT}; proxy_http_version 1.1; proxy_set_header Connection ""; }
    location /_int/ { internal; alias ${F}; }
    location /lc/ { limit_conn gate_conn 3; limit_rate 50k; alias ${F}; }
    location /small/ { alias ${F}; }
    location /cached/ {
      proxy_pass http://127.0.0.1:${BACKEND_PORT}/raw/;
      proxy_cache gate_cache;
      proxy_cache_valid 200 1m;
      add_header X-Cache $upstream_cache_status;
    }
${has('http_stub_status_module') ? '    location = /status { stub_status; }\n' : ''}  }
}
`;

let ng = null;
try {
  heading('Features the design relies on');
  try {
    ng = await startNginx('gate-nginx', conf);
    pass('nginx starts with poll, limit_conn_zone and proxy_cache (shared memory)');
  } catch (e) {
    fail('nginx starts with poll, limit_conn_zone and proxy_cache (shared memory)', e.message);
    throw e;
  }

  // proxy_cache
  {
    await (await fetch(`${base}/cached/a`)).text();
    const r2 = await fetch(`${base}/cached/a`);
    await r2.text();
    const st = r2.headers.get('x-cache');
    if (st === 'HIT') pass('proxy_cache serves repeated requests from cache');
    else fail('proxy_cache serves repeated requests from cache', `X-Cache ${st}`);
  }

  // X-Accel-Redirect + X-Accel-Limit-Rate
  {
    const want = 200000;
    const res = await fetch(`${base}/s/${want}/test.bin`);
    const reader = res.body.getReader();
    const t0 = performance.now();
    let bytes = 0;
    let mark = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      const t = performance.now() - t0;
      if (!mark && t > 1000) mark = { t, bytes };
      if (t > 6000) break;
    }
    await reader.cancel().catch(() => {});
    const t = performance.now() - t0;
    const rate = mark ? (bytes - mark.bytes) / ((t - mark.t) / 1000) : 0;
    if (res.status === 200 && backendHits > 0) pass('X-Accel-Redirect from the backend serves the file');
    else fail('X-Accel-Redirect from the backend serves the file', `HTTP ${res.status}`);
    const ratio = rate / want;
    if (ratio > 0.75 && ratio < 1.25) pass('X-Accel-Limit-Rate sets the speed per request', `asked ${want / 1000} KB/s, got ${(rate / 1000).toFixed(0)} KB/s`);
    else fail('X-Accel-Limit-Rate sets the speed per request', `asked ${want / 1000} KB/s, got ${(rate / 1000).toFixed(0)} KB/s`);
  }

  // limit_conn
  {
    const ctrl = new AbortController();
    const rs = await Promise.all(
      Array.from({ length: 5 }, () => fetch(`${base}/lc/test.bin`, { signal: ctrl.signal }).catch((e) => ({ status: 0, e }))),
    );
    const statuses = rs.map((r) => r.status);
    ctrl.abort();
    const ok = statuses.filter((s) => s === 200).length;
    const limited = statuses.filter((s) => s === 429).length;
    if (ok === 3 && limited === 2) pass('limit_conn allows 3 connections per address and refuses the rest', statuses.join(','));
    else fail('limit_conn allows 3 connections per address and refuses the rest', statuses.join(','));
    await sleep(500);
  }

  // ---------------------------------------------------------------- load
  heading(`Load: ${CONNS} streams x ${(RATE / 1000).toFixed(0)} KB/s = ${TARGET_MBPS} Mbps for ${SECONDS} s`);
  const agent = new http.Agent({ keepAlive: false, maxSockets: Infinity });
  const reqs = new Set();
  let running = true;
  let total = 0;
  let errors = 0;
  let opened = 0;
  const reopen = () => running && setTimeout(openStream, 500);
  function openStream() {
    if (!running) return;
    opened++;
    const req = http.get({ host: '127.0.0.1', port: GATE_PORT, path: `/s/${RATE}/test.bin`, agent }, (res) => {
      if (res.statusCode !== 200) {
        errors++;
        res.resume();
        res.on('end', reopen);
        return;
      }
      res.on('data', (c) => (total += c.length));
      res.on('end', () => running && openStream());
      res.on('error', () => {
        if (running) {
          errors++;
          reopen();
        }
      });
    });
    req.on('error', () => {
      if (running) {
        errors++;
        reopen();
      }
    });
    reqs.add(req);
    req.on('close', () => reqs.delete(req));
  }

  const cpuSamples = [];
  const nginxCpuSeconds = () =>
    new Promise((resolve) => {
      if (process.platform !== 'win32') return resolve(null);
      execFile(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-Command', '(Get-Process nginx -ErrorAction SilentlyContinue | Measure-Object -Property CPU -Sum).Sum'],
        { windowsHide: true, timeout: 10000 },
        (err, stdout) => resolve(err ? null : parseFloat(String(stdout).trim().replace(',', '.'))),
      );
    });

  for (let i = 0; i < CONNS; i++) {
    openStream();
    if (i % 50 === 49) await sleep(100);
  }

  const perSecond = [];
  const latencies = [];
  const t0 = Date.now();
  let last = total;
  let lastCpu = { t: Date.now(), v: await nginxCpuSeconds() };
  const nodeCpu0 = process.cpuUsage();
  while ((Date.now() - t0) / 1000 < SECONDS) {
    await sleep(1000);
    const now = total;
    perSecond.push(now - last);
    last = now;
    const elapsed = Math.round((Date.now() - t0) / 1000);
    timedGet(`${base}/small/small.bin`, { timeoutMs: 10000 }).then((r) => latencies.push({ t: elapsed, ms: r.ms })).catch(() => latencies.push({ t: elapsed, ms: 10000 }));
    if (elapsed % 5 === 0) {
      const v = await nginxCpuSeconds();
      const t = Date.now();
      if (v !== null && lastCpu.v !== null && elapsed > WARMUP) cpuSamples.push(((v - lastCpu.v) / ((t - lastCpu.t) / 1000)) * 100);
      lastCpu = { t, v };
    }
    if (elapsed % 30 === 0) {
      const win = perSecond.slice(-10);
      const mbps = (win.reduce((a, b) => a + b, 0) * 8) / win.length / 1e6;
      console.log(`       ${elapsed}s: ${mbps.toFixed(0)} Mbps, ${reqs.size} open streams, ${errors} errors`);
    }
  }
  running = false;
  const nodeCpu = process.cpuUsage(nodeCpu0);
  for (const r of reqs) r.destroy();
  agent.destroy();

  const steady = perSecond.slice(WARMUP);
  const avgMbps = steady.length ? (steady.reduce((a, b) => a + b, 0) * 8) / steady.length / 1e6 : 0;
  const minMbps = steady.length ? (Math.min(...steady) * 8) / 1e6 : 0;
  const lat = latencies.filter((l) => l.t > WARMUP).map((l) => l.ms);
  const p50 = percentile(lat, 50);
  const p95 = percentile(lat, 95);
  const errRate = opened ? errors / opened : 0;
  const cpuAvg = cpuSamples.length ? cpuSamples.reduce((a, b) => a + b, 0) / cpuSamples.length : null;
  const cpuMax = cpuSamples.length ? Math.max(...cpuSamples) : null;
  const nodeCorePct = ((nodeCpu.user + nodeCpu.system) / 1e6 / SECONDS) * 100;
  Object.assign(metrics, { seconds: SECONDS, connections: CONNS, targetMbps: TARGET_MBPS, avgMbps, minMbps, errors, opened, p50, p95, cpuAvg, cpuMax, nodeCorePct });

  info('Throughput', `average ${avgMbps.toFixed(0)} Mbps, lowest second ${minMbps.toFixed(0)} Mbps (target ${TARGET_MBPS})`);
  if (avgMbps >= TARGET_MBPS * 0.9) pass('Throughput reaches 90% of the target', `${avgMbps.toFixed(0)} of ${TARGET_MBPS} Mbps`);
  else fail('Throughput reaches 90% of the target', `${avgMbps.toFixed(0)} of ${TARGET_MBPS} Mbps`);
  if (errRate <= 0.005) pass('Errors under 0.5%', `${errors} of ${opened} requests`);
  else fail('Errors under 0.5%', `${errors} of ${opened} requests`);
  if (p95 !== null && p95 < 300) pass('Page response under load (95% of requests)', `${p95.toFixed(0)} ms, median ${p50.toFixed(0)} ms`);
  else fail('Page response under load (95% of requests)', `${p95 === null ? 'no samples' : p95.toFixed(0) + ' ms'}`);
  if (cpuAvg === null) warn('nginx CPU', 'not measured on this system');
  else if (cpuAvg < 80) pass('nginx CPU stays below 80% of one core', `average ${cpuAvg.toFixed(0)}%, peak ${cpuMax.toFixed(0)}% of one core`);
  else fail('nginx CPU stays below 80% of one core', `average ${cpuAvg.toFixed(0)}%, peak ${cpuMax.toFixed(0)}% of one core`);
  info('Load generator CPU (this script, same server)', `${nodeCorePct.toFixed(0)}% of one core`);
} catch (e) {
  if (!String(e.message).startsWith('nginx')) fail('Gate run', e.message);
} finally {
  if (ng) await ng.stop();
  backend.close();
}

process.exit(finish(GATE, { metrics }) ? 0 : 1);
