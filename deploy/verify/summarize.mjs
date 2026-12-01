// T016 - Collects the Phase 0 gate results into logs/phase0/phase0-summary.txt (the one file to upload).
// It never copies secrets: .env values are reported only as "set" / "missing".
// Usage: node deploy/verify/summarize.mjs

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OUT_DIR, readEnv, ensureDir } from './lib/common.mjs';

ensureDir(OUT_DIR);
const out = [];
const read = (f) => (fs.existsSync(path.join(OUT_DIR, f)) ? fs.readFileSync(path.join(OUT_DIR, f), 'utf8') : null);
const json = (f) => {
  const t = read(f);
  try {
    return t ? JSON.parse(t) : null;
  } catch {
    return null;
  }
};

out.push('Sa7 Portal - Phase 0 summary');
out.push(`Created ${new Date().toISOString()} on ${os.hostname()} (${os.platform()} ${os.release()}), Node ${process.version}`);
out.push('');

const GATES = [
  ['jf-setup', 'T006 sa7-portal account and API key (from the terminal)'],
  ['jf-configure', 'Jellyfin settings: LAN networks, libraries, no trickplay'],
  ['gate-sqlite', 'T008 SQLite and Arabic search'],
  ['gate-jellyfin', 'T007 Jellyfin probe (playback paths A/B/C, subtitles, images)'],
  ['gate-unc', 'T011 nginx reading the NAS (UNC path)'],
  ['gate-nginx', 'T009 nginx features and load'],
  ['gate-jellyfin-service', 'T015 Jellyfin as a Windows service'],
];
const overview = [];
for (const [gate, title] of GATES) {
  const doc = json(`${gate}.json`);
  const txt = read(`${gate}.txt`);
  let status = 'NOT RUN';
  if (doc && typeof doc.result === 'string') status = doc.result;
  else if (txt) status = (txt.match(/RESULT [\w-]+: (\w+)/) || [])[1] || 'UNKNOWN';
  overview.push(`  ${status.padEnd(8)} ${title}`);
}
const phone = read('phone-test.txt');
overview.push(`  ${(phone ? 'RAN' : 'NOT RUN').padEnd(8)} T010 phone test (Android / iPhone)`);
out.push('Overview', ...overview, '');

const envh = readEnv();
const keys = ['JELLYFIN_URL', 'JELLYFIN_PORTAL_TOKEN', 'JELLYFIN_PORTAL_USER_ID', 'JELLYFIN_PORTAL_PASSWORD', 'JELLYFIN_ADMIN_API_KEY', 'SA7_LIVE_DIR', 'FOOTBALL_DATA_API_KEY'];
out.push('.env (values hidden)');
for (const k of keys) out.push(`  ${k.padEnd(26)} ${envh[k] ? 'set' : 'missing'}`);
if (envh.SA7_LIVE_DIR) out.push(`  live folder exists: ${fs.existsSync(envh.SA7_LIVE_DIR) ? 'yes' : 'NO'}`);
out.push('');

const probe = json('probe.json');
if (probe) {
  out.push('Library sample (from the Jellyfin probe)');
  out.push(`  server ${probe.server?.name} ${probe.server?.version}, portal account ${probe.user?.name}`);
  if (probe.counts) out.push(`  counts: ${Object.entries(probe.counts).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  const s = probe.stats || {};
  const top = (o) => Object.entries(o || {}).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v}`).join(', ');
  out.push(`  sampled ${s.sampled} items`);
  out.push(`  containers: ${top(s.container)}`);
  out.push(`  video: ${top(s.video)}`);
  out.push(`  audio: ${top(s.audio)}`);
  if (s.bitrateMbps) out.push(`  bitrate Mbps: median ${s.bitrateMbps.p50}, p90 ${s.bitrateMbps.p90}, max ${s.bitrateMbps.max}`);
  out.push('');
}

for (const [gate] of GATES) {
  const txt = read(`${gate}.txt`);
  if (!txt) continue;
  out.push(`----- ${gate} -----`, txt.trimEnd(), '');
}
if (phone) out.push('----- phone test -----', phone.trimEnd(), '');

for (const f of ['jellyfin-openapi.json', 'jellyfin-cmdline.json']) {
  const p = path.join(OUT_DIR, f);
  if (fs.existsSync(p)) out.push(`Also present: ${f} (${Math.round(fs.statSync(p).size / 1024)} KB)`);
}

// Last guard: never write anything that looks like a stored secret.
let text = out.join('\n') + '\n';
for (const k of ['JELLYFIN_PORTAL_TOKEN', 'JELLYFIN_ADMIN_API_KEY', 'FOOTBALL_DATA_API_KEY', 'JELLYFIN_PORTAL_PASSWORD']) {
  const v = envh[k];
  if (v && v.length >= 8) text = text.split(v).join('[hidden]');
}
const file = path.join(OUT_DIR, 'phase0-summary.txt');
fs.writeFileSync(file, text);
console.log(text);
console.log(`Saved: ${file}`);
