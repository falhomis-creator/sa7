// Shared helpers for the Phase 0 gate scripts (deploy/verify/*.mjs).
// No npm dependencies: everything here uses Node's standard library only.

import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export const ROOT = process.env.SA7_ROOT
  ? path.resolve(process.env.SA7_ROOT)
  : path.resolve(here, '..', '..', '..');
export const OUT_DIR = path.join(ROOT, 'logs', 'phase0');
export const ENV_FILE = path.join(ROOT, '.env');
export const NGINX_DIR = process.env.SA7_NGINX_DIR ? path.resolve(process.env.SA7_NGINX_DIR) : path.join(ROOT, 'nginx');
export const NGINX_EXE = process.env.SA7_NGINX_EXE || path.join(NGINX_DIR, 'nginx.exe');
export const JF_URL = process.env.JELLYFIN_URL || 'http://127.0.0.1:8096';
export const JF_DEVICE_ID = 'sa7-portal-backend';
export const NAS_HOST = process.env.NAS_HOST || '192.168.50.233';
export const GATE_PORT = Number(process.env.SA7_GATE_PORT || 8088);

export const toFwd = (p) => p.replace(/\\/g, '/');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function ensureDir(d) {
  fs.mkdirSync(d, { recursive: true });
  return d;
}

process.on('unhandledRejection', (e) => {
  console.error('[ERR ] unexpected error:', e && e.message ? e.message : e);
});

// ------------------------------------------------------------------ reporting

const lines = [];
const records = [];

function emit(status, name, detail) {
  const rec = { status, name, detail: detail === undefined || detail === null ? '' : String(detail) };
  records.push(rec);
  const line = `[${status.padEnd(4)}] ${name}${rec.detail ? ' - ' + rec.detail : ''}`;
  lines.push(line);
  console.log(line);
}
export const pass = (n, d) => emit('PASS', n, d);
export const fail = (n, d) => emit('FAIL', n, d);
export const warn = (n, d) => emit('WARN', n, d);
export const info = (n, d) => emit('INFO', n, d);
export function heading(title) {
  const l = `\n--- ${title} ---`;
  lines.push(l);
  console.log(l);
}

/** Writes logs/phase0/<gate>.json and .txt, prints the RESULT line, returns true when nothing failed. */
export function finish(gate, extra = {}) {
  ensureDir(OUT_DIR);
  const failed = records.filter((r) => r.status === 'FAIL').length;
  const warned = records.filter((r) => r.status === 'WARN').length;
  const result = failed ? 'FAILED' : 'PASSED';
  const footer = `RESULT ${gate}: ${result} (${failed} failed, ${warned} warnings)`;
  lines.push(footer);
  console.log(footer);
  const doc = { ...extra, gate, result, time: new Date().toISOString(), node: process.version, records };
  fs.writeFileSync(path.join(OUT_DIR, `${gate}.json`), JSON.stringify(doc, null, 2));
  fs.writeFileSync(path.join(OUT_DIR, `${gate}.txt`), lines.join('\n') + '\n');
  return failed === 0;
}

// ------------------------------------------------------------------ .env

export function readEnv() {
  const out = {};
  if (!fs.existsSync(ENV_FILE)) return out;
  for (const raw of fs.readFileSync(ENV_FILE, 'utf8').replace(/^﻿/, '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i < 1) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

/** Sets KEY=value in .env, keeping every other line and the file's line endings. */
export function setEnv(key, value) {
  if (!/^[A-Z0-9_]+$/.test(key)) throw new Error(`bad env key ${key}`);
  if (/[\r\n]/.test(String(value))) throw new Error(`value for ${key} contains a line break`);
  const text = fs.existsSync(ENV_FILE) ? fs.readFileSync(ENV_FILE, 'utf8') : '';
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const rows = text.length ? text.split(/\r?\n/) : [];
  const re = new RegExp(`^\\s*${key}\\s*=`);
  let found = false;
  for (let i = 0; i < rows.length; i++) {
    if (re.test(rows[i])) {
      rows[i] = `${key}=${value}`;
      found = true;
    }
  }
  if (!found) {
    if (rows.length && rows[rows.length - 1] === '') rows.splice(rows.length - 1, 0, `${key}=${value}`);
    else rows.push(`${key}=${value}`);
  }
  fs.writeFileSync(ENV_FILE, rows.join(eol));
}

// ------------------------------------------------------------------ console input

// Piped (non-console) input: one shared line queue so lines that arrive together are not lost.
let pipedBuf = '';
let pipedEnded = false;
let pipedListening = false;
const pipedWaiters = [];
function pipedFlush() {
  while (pipedWaiters.length) {
    const i = pipedBuf.indexOf('\n');
    if (i < 0) {
      if (!pipedEnded) return;
      pipedWaiters.shift()(pipedBuf.replace(/\r$/, ''));
      pipedBuf = '';
      continue;
    }
    const line = pipedBuf.slice(0, i).replace(/\r$/, '');
    pipedBuf = pipedBuf.slice(i + 1);
    pipedWaiters.shift()(line);
  }
  process.stdin.pause();
}

/** Reads one line from the console. With hidden=true nothing is echoed (for passwords and keys). */
export function prompt(question, { hidden = false } = {}) {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    process.stdout.write(question);
    stdin.setEncoding('utf8');
    if (!stdin.isTTY) {
      process.stdout.write('\n');
      pipedWaiters.push(resolve);
      if (!pipedListening) {
        pipedListening = true;
        stdin.on('data', (d) => {
          pipedBuf += d;
          pipedFlush();
        });
        stdin.on('end', () => {
          pipedEnded = true;
          pipedFlush();
        });
      }
      stdin.resume();
      pipedFlush();
      return;
    }
    let input = '';
    const done = (fn) => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener('data', onData);
      process.stdout.write('\n');
      fn();
    };
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n') return done(() => resolve(input));
        if (c === '\u0003') return done(() => reject(new Error('cancelled by user')));
        if (c === '\u0008' || c === '\u007f') {
          if (input.length) {
            input = input.slice(0, -1);
            if (!hidden) process.stdout.write('\b \b');
          }
          continue;
        }
        if (c < ' ') continue;
        input += c;
        if (!hidden) process.stdout.write(c);
      }
    };
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on('data', onData);
  });
}

// ------------------------------------------------------------------ Jellyfin

const CLIENT_FIELDS = `Client="Sa7Portal", Device="Sa7Server", DeviceId="${JF_DEVICE_ID}", Version="0.1.0"`;

export function jfAuth(token) {
  return `MediaBrowser ${CLIENT_FIELDS}${token ? `, Token="${token}"` : ''}`;
}

export function jfFetch(p, { token, method = 'GET', body, headers = {}, timeoutMs = 30000 } = {}) {
  const h = { Authorization: jfAuth(token), ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  return fetch(JF_URL + p, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  }).catch((e) => {
    // "fetch failed" alone says nothing; add the network reason (ECONNREFUSED, ETIMEDOUT, ...).
    const why = e.cause?.code || e.cause?.message || e.name;
    const hint = why === 'ECONNREFUSED' ? ' (nothing listens there: is Jellyfin running, and on this address?)' : '';
    throw new Error(`cannot reach ${JF_URL}: ${why}${hint}`);
  });
}

export async function jfJson(p, opts) {
  const res = await jfFetch(p, opts);
  const text = await res.text();
  if (!res.ok) {
    const e = new Error(`HTTP ${res.status} on ${p.split('?')[0]}`);
    e.status = res.status;
    e.body = text.slice(0, 300);
    throw e;
  }
  return text ? JSON.parse(text) : null;
}

// ------------------------------------------------------------------ HTTP measurement

/** GET a URL, read the body (up to maxBytes), and return status, headers, bytes, timings and sha256. */
export async function timedGet(url, { headers = {}, maxBytes = Infinity, timeoutMs = 60000 } = {}) {
  const t0 = performance.now();
  const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  let ttfb = null;
  if (res.body) {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (ttfb === null) ttfb = performance.now() - t0;
      bytes += value.length;
      hash.update(value);
      if (bytes >= maxBytes) {
        await reader.cancel().catch(() => {});
        break;
      }
    }
  }
  return { status: res.status, headers: res.headers, bytes, ms: performance.now() - t0, ttfb, sha256: hash.digest('hex') };
}

export function percentile(values, p) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

// ------------------------------------------------------------------ nginx

function nginxArgs(confFile, extra = []) {
  return ['-p', toFwd(NGINX_DIR) + '/', '-c', toFwd(confFile), ...extra];
}

export function nginxVersion() {
  const r = spawnSync(NGINX_EXE, ['-V'], { encoding: 'utf8' });
  return ((r.stderr || '') + (r.stdout || '')).trim();
}

export function portInUse(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const s = net.connect({ port, host });
    s.once('connect', () => {
      s.destroy();
      resolve(true);
    });
    s.once('error', () => resolve(false));
    s.setTimeout(1500, () => {
      s.destroy();
      resolve(false);
    });
  });
}

/** Lines every gate config starts with: one worker (nginx for Windows uses one), poll, own pid and error log. */
export function confHeader(name, workerConnections = 1024) {
  return [
    'worker_processes 1;',
    `error_log logs/${name}-error.log warn;`,
    `pid logs/${name}.pid;`,
    // On Windows, "poll" lifts the 1024-connection limit of the default "select" method.
    `events { ${process.platform === 'win32' ? 'use poll; ' : ''}worker_connections ${workerConnections}; }`,
  ].join('\n');
}

/** Writes nginx/conf/<name>.conf, tests it with -t, starts nginx on GATE_PORT and returns { stop }. */
export async function startNginx(name, confText) {
  if (!fs.existsSync(NGINX_EXE)) throw new Error(`nginx not found at ${NGINX_EXE}`);
  ensureDir(path.join(NGINX_DIR, 'logs'));
  ensureDir(path.join(NGINX_DIR, 'temp'));
  const confFile = path.join(NGINX_DIR, 'conf', `${name}.conf`);
  fs.writeFileSync(confFile, confText);
  if (await portInUse(GATE_PORT)) throw new Error(`port ${GATE_PORT} is already in use`);
  const t = spawnSync(NGINX_EXE, nginxArgs(confFile, ['-t']), { cwd: NGINX_DIR, encoding: 'utf8' });
  if (t.status !== 0) throw new Error(`nginx -t failed: ${((t.stderr || '') + (t.stdout || '')).trim()}`);
  const child = spawn(NGINX_EXE, nginxArgs(confFile), { cwd: NGINX_DIR, detached: true, stdio: 'ignore', windowsHide: true });
  child.unref();
  for (let i = 0; i < 50 && !(await portInUse(GATE_PORT)); i++) await sleep(200);
  if (!(await portInUse(GATE_PORT))) {
    const log = tail(path.join(NGINX_DIR, 'logs', `${name}-error.log`), 3);
    throw new Error(`nginx did not start on port ${GATE_PORT}${log ? ': ' + log : ''}`);
  }
  const pidFile = path.join(NGINX_DIR, 'logs', `${name}.pid`);
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    spawnSync(NGINX_EXE, nginxArgs(confFile, ['-s', 'stop']), { cwd: NGINX_DIR, encoding: 'utf8' });
    for (let i = 0; i < 25 && (await portInUse(GATE_PORT)); i++) await sleep(200);
    if (await portInUse(GATE_PORT)) {
      try {
        const pid = fs.readFileSync(pidFile, 'utf8').trim();
        if (/^\d+$/.test(pid)) {
          if (process.platform === 'win32') spawnSync('taskkill', ['/PID', pid, '/T', '/F']);
          else process.kill(Number(pid), 'SIGKILL');
        }
      } catch {}
    }
  };
  return { confFile, stop, errorLog: path.join(NGINX_DIR, 'logs', `${name}-error.log`) };
}

export function tail(file, n) {
  try {
    return fs.readFileSync(file, 'utf8').trim().split(/\r?\n/).slice(-n).join(' | ');
  } catch {
    return '';
  }
}
