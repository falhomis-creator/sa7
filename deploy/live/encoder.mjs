// The live encoder of the portal (service Sa7Live): one ffmpeg per channel, each from its own
// capture device to its own playlist in the live folder, started again by itself when it falls or
// hangs. It replaces pressing Start in OSCastPro, which runs one channel per window and stops the
// other window's channel (found on the server, 2026-12-02).
//
//   node deploy\live\encoder.mjs --config C:\Sa7Portal\live-encoders.json
//        [--status C:\Sa7Portal\data\live-status.json] [--logs C:\Sa7Portal\logs\live]
//   node deploy\live\encoder.mjs --check   --config ...   the settings, the commands, what is in the way
//   node deploy\live\encoder.mjs --devices --config ...   the capture devices as ffmpeg names them
//
// - A channel that falls starts again after 2, 5, 10, then every 30 seconds; a channel whose list
//   has not moved for 45 seconds (four segments) is taken for hung, stopped and started again.
// - After a fall the list goes on where it stopped when it is less than two minutes old; an older
//   list, and the segments left with it, are removed and the channel starts afresh.
// - ffmpeg's own lines go to <logs>\<name>.log (60 lines a minute at most; 5 MB, one old file kept).
// - <status> says every 10 seconds what runs (verify-us4.ps1 and install-live.ps1 read it).
// It writes only in the live folder (its channels' lists and segments), its logs and its status file.

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { APPEND_WITHIN_S, backoffMs, ffmpegArgs, makeLimiter, outputs, parseConfig, stallAfterS, writerOf } from './lib/encoder-core.mjs';

function arg(name, def = null) {
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : def;
}
const has = (name) => process.argv.includes(`--${name}`);
const configFile = path.resolve(arg('config', 'live-encoders.json'));
const statusFile = arg('status') ? path.resolve(arg('status')) : null;
const logsDir = arg('logs') ? path.resolve(arg('logs')) : null;
const LOG_MAX = 5 * 1024 * 1024;
const TICK_MS = Number(process.env.SA7_LIVE_TICK_MS || 5000);
/** After a start, ffmpeg is given this long to write its first segment before it can be called hung. */
const graceS = (ch) => ch.segmentS + 30;

/** The server's own clock, as in the other logs of the portal. */
function stamp() {
  const d = new Date();
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}
const say = (line) => console.log(`${stamp()} ${line}`);

function loadConfig() {
  let text;
  try {
    text = fs.readFileSync(configFile, 'utf8');
  } catch (e) {
    return { config: null, problems: [`${configFile}: ${e.code === 'ENOENT' ? 'not found (copy deploy\\live\\live-encoders.example.json there and fill it)' : e.message}`] };
  }
  const r = parseConfig(text);
  if (r.config) {
    if (!fs.existsSync(r.config.ffmpeg)) r.problems.push(`ffmpeg: ${r.config.ffmpeg} not found`);
    if (!fs.existsSync(r.config.dir) || !fs.statSync(r.config.dir).isDirectory()) r.problems.push(`dir: ${r.config.dir} is not a folder on this server`);
    if (r.problems.length) r.config = null;
  }
  return r;
}

/** Every process with its command line: Windows through PowerShell, elsewhere from /proc. Empty when it cannot be read. */
function processes() {
  try {
    if (process.platform === 'win32') {
      const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', 'Get-CimInstance Win32_Process | Select-Object ProcessId, Name, CommandLine | ConvertTo-Json -Compress'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true, timeout: 60_000 });
      const list = JSON.parse(r.stdout || '[]');
      return (Array.isArray(list) ? list : [list]).map((p) => ({ pid: p.ProcessId, name: p.Name ?? '', commandLine: p.CommandLine ?? '' }));
    }
    return fs.readdirSync('/proc').filter((d) => /^\d+$/.test(d)).map((d) => {
      try {
        const cl = fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').split('\0').filter(Boolean);
        return { pid: Number(d), name: path.basename(cl[0] ?? ''), commandLine: cl.join(' ') };
      } catch {
        return null;
      }
    }).filter(Boolean);
  } catch {
    return [];
  }
}

/** What is in the way of the channels: ffmpeg left from an earlier run of this encoder, another program writing the same lists, OSCastPro holding the devices. */
function inTheWay(config) {
  const ours = [];
  const foreign = [];
  let oscast = false;
  for (const p of processes()) {
    if (p.pid === process.pid) continue;
    if (/^oscastpro/i.test(p.name)) oscast = true;
    for (const ch of config.channels) {
      const w = writerOf(p.commandLine, config.dir, ch.name);
      if (w === 'ours') ours.push({ pid: p.pid, channel: ch.name });
      else if (w === 'foreign' && !/^(powershell|node|cmd)/i.test(p.name)) foreign.push({ pid: p.pid, channel: ch.name, name: p.name });
    }
  }
  return { ours, foreign, oscast };
}

// ---------------------------------------------------------------- --check, --devices
if (has('check') || has('devices')) {
  const { config, problems } = loadConfig();
  if (!config) {
    for (const p of problems) console.log(`[FAIL] ${p}`);
    process.exit(2);
  }
  if (has('devices')) {
    const r = spawnSync(config.ffmpeg, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], { encoding: 'utf8', windowsHide: true });
    console.log((r.stderr || r.stdout || String(r.error ?? '')).trim());
    console.log('\nUse the "Alternative name" lines (they follow the USB socket, not the order of plugging) as video and audio in the settings file.');
    process.exit(0);
  }
  console.log(`[PASS] ${configFile}: ffmpeg ${config.ffmpeg}; live folder ${config.dir}`);
  for (const ch of config.channels) {
    console.log(`[${ch.enabled ? 'PASS' : 'INFO'}] ${ch.name}${ch.enabled ? '' : ' (not enabled)'}: ${ch.width}x${ch.height}, video ${ch.videoMinK}-${ch.videoMaxK}k, audio ${ch.audioK}k, segments of ${ch.segmentS} s, ${ch.listSize} in the list -> ${outputs(config.dir, ch.name).playlist}`);
    console.log(`       ${ch.input ? `input ${ch.input.join(' ')}` : `video ${ch.video}\n       audio ${ch.audio}`}`);
  }
  const way = inTheWay(config);
  let blocked = false;
  // the service itself may be running: its own ffmpeg is not in the way of a check
  if (way.ours.length) console.log(`[INFO] this encoder is running now: ${way.ours.map((o) => `${o.channel} (pid ${o.pid})`).join(', ')}`);
  for (const f of way.foreign) {
    blocked = true;
    console.log(`[FAIL] ${f.channel}.m3u8 is being written by another program: ${f.name} (pid ${f.pid}). Close it first (the cmd window of the trial, or OSCastPro).`);
  }
  if (way.oscast) {
    blocked = true;
    console.log('[FAIL] OSCastPro is open: it holds the capture devices. Press Stop in it and close it.');
  }
  process.exit(blocked ? 1 : 0);
}

// ---------------------------------------------------------------- run
const { config, problems } = loadConfig();
if (!config) {
  for (const p of problems) say(`settings: ${p}`);
  process.exit(2);
}
if (logsDir) fs.mkdirSync(logsDir, { recursive: true });

// One encoder at a time: a second one would stop the first one's channels to take their devices.
if (statusFile) {
  try {
    const st = JSON.parse(fs.readFileSync(statusFile, 'utf8'));
    const fresh = Date.now() - Date.parse(st.updatedAt) < 60_000;
    if (fresh && !st.stopping && Number.isInteger(st.pid) && st.pid !== process.pid) {
      process.kill(st.pid, 0); // throws when that process is gone
      say(`the live encoder is already running (pid ${st.pid}): stop the service Sa7Live first`);
      process.exit(3);
    }
  } catch {
    // no status file, an old one, or its process is gone: nothing runs
  }
}

class Channel {
  constructor(ch) {
    this.ch = ch;
    this.out = outputs(config.dir, ch.name);
    this.child = null;
    this.startedAt = 0;
    this.restarts = 0;
    this.quick = 0;
    this.lastExit = null;
    this.timer = null;
    this.killedFor = null;
    this.limit = makeLimiter(60);
    this.lastSweep = 0;
  }

  log(line) {
    if (!logsDir) return;
    const file = path.join(logsDir, `${this.ch.name}.log`);
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > LOG_MAX) fs.renameSync(file, `${file}.1`);
      fs.appendFileSync(file, `${stamp()} ${line}\n`);
    } catch {
      // a log that cannot be written must not stop a channel
    }
  }

  listAgeS() {
    try {
      return (Date.now() - fs.statSync(this.out.playlist).mtimeMs) / 1000;
    } catch {
      return null;
    }
  }

  /** Segments of this channel that its list no longer names (left by a fall): removed once two minutes old. */
  sweep(all = false) {
    let named = '';
    try {
      named = fs.readFileSync(this.out.playlist, 'utf8');
    } catch {
      // no list: every segment of this channel is a leftover
    }
    let n = 0;
    for (const f of fs.readdirSync(config.dir)) {
      if (!this.out.isSegment(f) || (!all && named.includes(f))) continue;
      const file = path.join(config.dir, f);
      try {
        if (all || Date.now() - fs.statSync(file).mtimeMs > 120_000) {
          fs.rmSync(file, { force: true });
          n++;
        }
      } catch {
        // held this instant: next time
      }
    }
    return n;
  }

  start() {
    this.timer = null;
    if (stopping) return;
    const age = this.listAgeS();
    const append = age !== null && age <= APPEND_WITHIN_S;
    if (!append) {
      // an old list names segments that are gone: a phone would get the list and no picture
      fs.rmSync(this.out.playlist, { force: true });
      const n = this.sweep(true);
      if (n) this.log(`removed ${n} old segment(s)`);
    }
    const args = ffmpegArgs(config.dir, this.ch, { append });
    this.killedFor = null;
    this.startedAt = Date.now();
    const child = spawn(config.ffmpeg, args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    this.child = child;
    say(`${this.ch.name}: started (pid ${child.pid ?? '?'})${append ? ', carrying on its list' : ''}`);
    this.log(`---- started (pid ${child.pid ?? '?'})${append ? ', carrying on the list' : ''}: ${config.ffmpeg} ${args.join(' ')}`);
    let rest = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (d) => {
      const lines = (rest + d).split(/\r?\n|\r/);
      rest = lines.pop() ?? '';
      for (const l of lines) if (l.trim()) for (const o of this.limit(l)) this.log(o);
    });
    child.stdin.on('error', () => undefined);
    child.on('error', (e) => this.ended(child, null, `could not start: ${e.message}`));
    child.on('exit', (code, signal) => this.ended(child, code, this.killedFor ?? (signal ? `signal ${signal}` : `exit code ${code}`)));
  }

  ended(child, code, reason) {
    if (this.child !== child) return;
    this.child = null;
    const ranS = Math.round((Date.now() - this.startedAt) / 1000);
    this.lastExit = { at: new Date().toISOString(), code, reason, ranS };
    this.log(`---- ended after ${ranS} s: ${reason}`);
    if (stopping) return;
    // a channel that ran ten minutes fell once; one that keeps falling at once waits longer each time
    this.quick = ranS >= 600 ? 1 : this.quick + 1;
    this.restarts++;
    const wait = backoffMs(this.quick);
    say(`${this.ch.name}: ended after ${ranS} s (${reason}); starting again in ${wait / 1000} s`);
    this.timer = setTimeout(() => this.start(), wait);
  }

  /** Every few seconds: a running ffmpeg whose list does not move is hung. */
  tick() {
    if (!this.child) return;
    const ranS = (Date.now() - this.startedAt) / 1000;
    const age = this.listAgeS();
    if (ranS > graceS(this.ch) && (age === null || age > stallAfterS(this.ch)) && !this.killedFor) {
      this.killedFor = age === null ? `no list after ${Math.round(ranS)} s` : `the list did not move for ${Math.round(age)} s`;
      say(`${this.ch.name}: ${this.killedFor}; stopping it to start again`);
      this.child.kill('SIGKILL');
    }
    if (Date.now() - this.lastSweep > 60_000) {
      this.lastSweep = Date.now();
      this.sweep();
    }
  }

  stop() {
    if (this.timer) clearTimeout(this.timer);
    const child = this.child;
    if (!child) return Promise.resolve();
    return new Promise((resolve) => {
      const hard = setTimeout(() => child.kill('SIGKILL'), 4000);
      child.once('exit', () => {
        clearTimeout(hard);
        resolve();
      });
      // "q" lets ffmpeg close its last segment and its list
      try {
        child.stdin.write('q\n');
      } catch {
        child.kill('SIGKILL');
      }
    });
  }

  state() {
    const age = this.listAgeS();
    return {
      name: this.ch.name,
      state: !this.ch.enabled ? 'disabled' : this.child ? 'running' : 'waiting',
      pid: this.child?.pid ?? null,
      startedAt: this.child ? new Date(this.startedAt).toISOString() : null,
      restarts: this.restarts,
      lastExit: this.lastExit,
      listAgeS: age === null ? null : Math.round(age),
    };
  }
}

let stopping = false;
const channels = config.channels.map((ch) => new Channel(ch));

function writeStatus() {
  if (!statusFile) return;
  try {
    const tmp = `${statusFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ updatedAt: new Date().toISOString(), pid: process.pid, config: configFile, dir: config.dir, stopping, channels: channels.map((c) => c.state()) }, null, 2));
    fs.renameSync(tmp, statusFile);
  } catch {
    // the status file is for people; the channels do not depend on it
  }
}

say(`live encoder: ${config.channels.filter((c) => c.enabled).length} channel(s) from ${configFile} into ${config.dir}`);
const way = inTheWay(config);
for (const o of way.ours) {
  // an ffmpeg of an earlier run that outlived it: two writers of one list would spoil it
  try {
    process.kill(o.pid, 'SIGKILL');
    say(`${o.channel}: stopped an ffmpeg left from an earlier run (pid ${o.pid})`);
  } catch (e) {
    say(`${o.channel}: an ffmpeg left from an earlier run (pid ${o.pid}) could not be stopped: ${e.message}`);
  }
}
for (const f of way.foreign) say(`${f.channel}: WARNING: ${f.name} (pid ${f.pid}) is writing ${f.channel}.m3u8 too; close it, or this channel cannot open its device`);
if (way.oscast) say('WARNING: OSCastPro is open; while it holds the capture devices the channels cannot start');

for (const c of channels) if (c.ch.enabled) c.start();
writeStatus();
const ticker = setInterval(() => {
  for (const c of channels) c.tick();
}, TICK_MS);
const statusTimer = setInterval(writeStatus, Math.min(10_000, TICK_MS * 2));

async function shutdown(why) {
  if (stopping) return;
  stopping = true;
  say(`live encoder: stopping (${why})`);
  clearInterval(ticker);
  clearInterval(statusTimer);
  await Promise.all(channels.map((c) => c.stop()));
  writeStatus();
  say('live encoder: stopped');
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('Ctrl+C'));
process.on('SIGTERM', () => void shutdown('asked to stop'));
process.on('SIGBREAK', () => void shutdown('asked to stop'));
