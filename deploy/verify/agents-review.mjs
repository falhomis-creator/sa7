// T060 — The download-program list (stream.blocked_agents) against what the server really sees.
//   node deploy\verify\agents-review.mjs              the last 30 days
//   node deploy\verify\agents-review.mjs --days=7
//
// Reads only: nginx's access log (logs\access.log and its rotated copies), data\sa7.db
// (read-only: the list in force and blocked_log), and the backend's own matcher
// (backend\dist\stream\blocklist.js), so what it reports is what the backend does.
// For the owner to decide what to add or remove; it changes nothing.
//   1. the list in force (the owner's, or the first one);
//   2. User-Agents on /s/ and /dl/ that the list refuses, with their addresses and counts;
//   3. User-Agents that a PROPOSED entry would refuse (not in force: evidence for a decision);
//   4. other User-Agents that are neither a browser nor a known player, largest first;
//   5. the addresses that took the most, with their User-Agents (a program that pretends to be a
//      browser is not stopped by the list: the speed cap and the connection limit hold it);
//   6. blocked_log: refusals by reason, and the refused programs.
// Results also in C:\Sa7Portal\logs\verify\agents-review.txt.

import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { NGINX_DIR, ROOT, fail, finish, heading, info, pass, warn } from './lib/common.mjs';

const opt = (n, d = null) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const DAYS = Math.max(1, Number(opt('days', 30)) || 30);
const SINCE = Date.now() - DAYS * 86_400_000;
const DB = path.join(ROOT, 'data', 'sa7.db');
const OUT = path.join(ROOT, 'logs', 'verify');
const LIB = path.join(ROOT, 'backend', 'dist', 'stream', 'blocklist.js');

// Proposed, not in force: candidates for the owner's decision.
const PROPOSED = [
  'jdownloader', 'flashget', 'getright', 'orbit downloader', 'uget', 'persepolis', 'motrix', 'xdman', 'xdm/', 'eagleget', 'gigaget',
  'neat download', 'neatdm', 'turbo download', 'loader droid', 'loaderdroid', 'go-http-client', 'libcurl', 'python-urllib', 'aiohttp',
  'httpx', 'node-fetch', 'axios/', 'java/', 'powershell', 'microsoft bits', 'lftp', 'rclone', 'yt-dlp', 'youtube-dl', 'lavf/',
];
// Browsers and the players that legitimately read /s/ (never on the list).
const KNOWN = /(chrome|crios|safari|firefox|fxios|edg|opera|samsungbrowser|applecoremedia|vlc|libvlc|stagefright|exoplayer|dalvik|okhttp|mxplayer|nsplayer|kodi|mpv|ucbrowser)/i;

// T113 added $request_id after the User-Agent; older lines have none.
const LINE = /^(\S+) \[([^\]]+)\] "(\S+) (\S+)[^"]*" (\d{3}) (\d+) (\S+) "(.*)"(?: [0-9a-f]{32})?$/;
const few = (set, n = 4) => [...set].slice(0, n).join(', ') + (set.size > n ? ` +${set.size - n}` : '');
const mb = (b) => `${(b / 1024 / 1024).toFixed(b >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
const clip = (s, n = 140) => (s.length > n ? `${s.slice(0, n)}...` : s) || '(none)';

function logFiles() {
  const dir = path.join(NGINX_DIR, 'logs');
  let names = [];
  try {
    names = fs.readdirSync(dir).filter((n) => /^access\.log(\.\d+|-\d+.*)?$/.test(n));
  } catch {
    return [];
  }
  return names.map((n) => path.join(dir, n)).filter((f) => fs.statSync(f).mtimeMs >= SINCE);
}

function readLog(files) {
  const byAgent = new Map();
  const byIp = new Map();
  let lines = 0;
  for (const f of files) {
    for (const line of fs.readFileSync(f, 'utf8').split(/\r?\n/)) {
      const m = LINE.exec(line);
      if (!m) continue;
      const [, ip, time, , uri, status, bytes, , ua] = m;
      if (!/^\/(s|dl)\//.test(uri) || Date.parse(time) < SINCE) continue;
      lines++;
      const a = byAgent.get(ua) ?? { ua, n: 0, bytes: 0, ips: new Set(), status: new Map() };
      a.n++;
      a.bytes += Number(bytes);
      a.ips.add(ip);
      a.status.set(status, (a.status.get(status) ?? 0) + 1);
      byAgent.set(ua, a);
      const p = byIp.get(ip) ?? { ip, bytes: 0, n: 0, agents: new Set() };
      p.bytes += Number(bytes);
      p.n++;
      p.agents.add(ua || '(none)');
      byIp.set(ip, p);
    }
  }
  return { byAgent, byIp, lines };
}

const statusText = (m) => [...m].sort((a, b) => b[1] - a[1]).map(([s, n]) => `${s}x${n}`).join(' ');

async function main() {
  if (!fs.existsSync(LIB)) return fail('The backend', `${LIB} not found: run deploy\\deploy.ps1 first`);
  if (!fs.existsSync(DB)) return fail('The catalogue', `${DB} not found`);
  const { DEFAULT_BLOCKED_AGENTS, isAgentList, matchedAgent, prepareAgents } = await import(pathToFileURL(LIB).href);
  const db = new DatabaseSync(DB, { readOnly: true });
  try {
    // 1. the list in force
    heading('1. The list in force');
    const row = db.prepare("SELECT value FROM settings WHERE key = 'stream.blocked_agents'").get();
    let saved = null;
    try {
      saved = row ? JSON.parse(row.value) : null;
    } catch {
      saved = null;
    }
    const own = saved !== null && isAgentList(saved);
    const list = prepareAgents(own ? saved : DEFAULT_BLOCKED_AGENTS);
    info(own ? "The owner's list" : 'The first list (none saved in /admin)', `${list.length} entries: ${list.join(' | ')}`);
    if (row && !own) warn('Saved list', 'stream.blocked_agents is saved but not valid: the first list is in force');

    // 2-5. nginx's log
    const files = logFiles();
    const { byAgent, byIp, lines } = readLog(files);
    heading(`2. Refused by the list (nginx log, ${DAYS} days)`);
    info('Log files read', files.length ? files.map((f) => path.basename(f)).join(', ') : `none in ${path.join(NGINX_DIR, 'logs')}`);
    info('Requests on /s/ and /dl/', `${lines} from ${byAgent.size} User-Agents and ${byIp.size} addresses`);
    const agents = [...byAgent.values()];
    const refused = agents.filter((a) => matchedAgent(a.ua, list)).sort((a, b) => b.n - a.n);
    if (!refused.length) info('Refused User-Agents', 'none seen');
    for (const a of refused.slice(0, 25)) {
      const through = a.status.get('200') || a.status.get('206') ? ' (SOME GOT THROUGH)' : '';
      (through ? warn : info)(`  [${matchedAgent(a.ua, list)}]`, `${a.n} requests, ${statusText(a.status)}, ${mb(a.bytes)}${through} | ${few(a.ips)} | ${clip(a.ua)}`);
    }

    heading('3. What a proposed entry would refuse (NOT in force)');
    const proposed = agents.filter((a) => !matchedAgent(a.ua, list) && (matchedAgent(a.ua, PROPOSED) || !a.ua)).sort((a, b) => b.bytes - a.bytes);
    if (!proposed.length) pass('Proposed entries', 'none of them seen in the log: nothing to add for now');
    for (const a of proposed.slice(0, 25)) {
      const known = KNOWN.test(a.ua) ? ' | ALSO LOOKS LIKE A PLAYER: check before adding' : '';
      warn(`  [${a.ua ? matchedAgent(a.ua, PROPOSED) : 'no User-Agent'}]`, `${a.n} requests, ${statusText(a.status)}, ${mb(a.bytes)} | ${few(a.ips)} | ${clip(a.ua)}${known}`);
    }

    heading('4. Other User-Agents (neither a browser nor a known player)');
    const other = agents.filter((a) => a.ua && !matchedAgent(a.ua, list) && !matchedAgent(a.ua, PROPOSED) && !KNOWN.test(a.ua)).sort((a, b) => b.bytes - a.bytes);
    if (!other.length) pass('Other User-Agents', 'none');
    for (const a of other.slice(0, 30)) info('  ', `${a.n} requests, ${statusText(a.status)}, ${mb(a.bytes)} | ${few(a.ips)} | ${clip(a.ua)}`);

    heading('5. The addresses that took the most');
    for (const p of [...byIp.values()].sort((a, b) => b.bytes - a.bytes).slice(0, 10)) {
      info(`  ${p.ip}`, `${mb(p.bytes)} in ${p.n} requests | ${clip(few(p.agents, 2), 200)}`);
    }

    // 6. blocked_log
    heading(`6. blocked_log (${DAYS} days)`);
    const day = new Date(SINCE + 3 * 3600_000).toISOString().slice(0, 10);
    const reasons = db.prepare('SELECT reason, sum(count) AS n, count(DISTINCT ip) AS ips FROM blocked_log WHERE day >= ? GROUP BY reason ORDER BY n DESC').all(day);
    if (!reasons.length) info('Refusals', 'none recorded');
    for (const r of reasons) info(`  ${r.reason}`, `${r.n} refusals from ${r.ips} addresses`);
    for (const r of db
      .prepare("SELECT user_agent AS ua, sum(count) AS n, count(DISTINCT ip) AS ips FROM blocked_log WHERE day >= ? AND reason = 'blocked_agent' GROUP BY user_agent ORDER BY n DESC LIMIT 15")
      .all(day)) {
      info(`  refused program [${matchedAgent(r.ua ?? '', list) ?? 'not on today\'s list'}]`, `${r.n} from ${r.ips} addresses | ${clip(r.ua ?? '')}`);
    }
  } finally {
    db.close();
  }
}

await main().catch((e) => fail('Unexpected error', e.stack ?? e.message));
process.exit(finish('agents-review', {}, OUT) ? 0 : 1);
