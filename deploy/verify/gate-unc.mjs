// T011 - Gate R11: can nginx for Windows serve a file straight from the NAS share,
// including folder and file names in Arabic?
// Usage: node deploy/verify/gate-unc.mjs [--share=sa7-02] [--file=<full path>] [--root=<folder>]
//
// Picks a video file on the share (an Arabic name if possible), reads its first 1 MB directly,
// then asks a throw-away nginx on port 8088 for the same bytes through an "alias" to the share.
// Tries two ways of writing the share path. Read-only. If it fails, the portal streams downloads
// through its backend instead (plan R11), which works either way.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { NAS_HOST, GATE_PORT, startNginx, confHeader, toFwd, timedGet, tail, pass, fail, warn, info, heading, finish } from './lib/common.mjs';

const GATE = 'gate-unc';
const opt = (n) => {
  const a = process.argv.find((x) => x.startsWith(`--${n}=`));
  return a ? a.slice(n.length + 3) : null;
};
const share = opt('share') || 'sa7-02';
const shareRoot = opt('root') || `\\\\${NAS_HOST}\\${share}`;
const AR = /[؀-ۿ]/;
const VIDEO = /\.(mp4|mkv|avi|m4v|wmv|rmvb|mov|mpg|ts)$/i;
const result = { shareRoot };

heading('Pick a file on the share');
let budget = 400;
function findFile(dir, depth) {
  if (budget-- <= 0) return null;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return null;
  }
  const files = entries.filter((e) => e.isFile() && VIDEO.test(e.name));
  const pick = files.find((f) => AR.test(f.name)) || files[0];
  if (pick) return path.join(dir, pick.name);
  if (depth <= 0) return null;
  const dirs = entries.filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('@'));
  dirs.sort((a, b) => (AR.test(b.name) ? 1 : 0) - (AR.test(a.name) ? 1 : 0));
  for (const d of dirs.slice(0, 12)) {
    const r = findFile(path.join(dir, d.name), depth - 1);
    if (r) return r;
  }
  return null;
}

const file = opt('file') || findFile(shareRoot, 4);
if (!file) {
  fail('Test file', `no video file found under ${shareRoot}`);
  process.exit(finish(GATE, { unc: result }) ? 0 : 1);
}
const rel = path.relative(shareRoot, file);
const arabic = AR.test(rel);
info('Test file', `${file}`);
info('Name contains Arabic', arabic ? 'yes' : 'no (no Arabic-named video found; result covers Latin names only)');
result.file = file;
result.arabic = arabic;

const size = fs.statSync(file).size;
const len = Math.min(1048576, size);
const buf = Buffer.alloc(len);
const fd = fs.openSync(file, 'r');
fs.readSync(fd, buf, 0, len, 0);
const t0 = performance.now();
const big = Buffer.alloc(Math.min(32 * 1048576, Math.max(0, size - len)));
if (big.length) fs.readSync(fd, big, 0, big.length, len);
const directMs = performance.now() - t0;
fs.closeSync(fd);
const directHash = crypto.createHash('sha256').update(buf).digest('hex');
if (big.length) info('Direct read speed (Node, SMB)', `${((big.length * 8) / (directMs / 1000) / 1e6).toFixed(0)} Mbps`);

const urlPath = '/unc/' + rel.split(path.sep).map(encodeURIComponent).join('/');
const variants =
  process.platform === 'win32'
    ? [
        ['forward slashes', `"//${NAS_HOST}/${share}/"`],
        ['backslashes', `"\\\\\\\\${NAS_HOST}\\\\${share}\\\\"`],
      ]
    : [['local folder', `"${toFwd(shareRoot)}/"`]];
if (opt('root') && process.platform === 'win32') variants.splice(0, variants.length, ['given folder', `"${toFwd(shareRoot)}/"`]);

heading('Serve the same bytes through nginx');
let ok = null;
for (const [label, alias] of variants) {
  const conf = `${confHeader('gate-unc')}
http {
  include mime.types;
  default_type application/octet-stream;
  access_log off;
  sendfile on;
  server {
    listen ${GATE_PORT};
    location /unc/ { alias ${alias}; }
  }
}
`;
  let ng = null;
  try {
    ng = await startNginx('gate-unc', conf);
    const r = await timedGet(`http://127.0.0.1:${GATE_PORT}${urlPath}`, { headers: { Range: `bytes=0-${len - 1}` }, timeoutMs: 60000 });
    if ((r.status === 206 || r.status === 200) && r.sha256 === directHash) {
      pass(`nginx reads the share (${label})`, `HTTP ${r.status}, first ${(len / 1048576).toFixed(0)} MB identical`);
      ok = label;
      if (big.length) {
        const s = await timedGet(`http://127.0.0.1:${GATE_PORT}${urlPath}`, { headers: { Range: `bytes=${len}-${len + big.length - 1}` }, timeoutMs: 120000 });
        info('nginx read speed from the share', `${((s.bytes * 8) / (s.ms / 1000) / 1e6).toFixed(0)} Mbps`);
      }
    } else {
      const why = r.status === 200 || r.status === 206 ? 'bytes differ' : `HTTP ${r.status}`;
      warn(`nginx reads the share (${label})`, `${why}; ${tail(ng.errorLog, 2)}`);
    }
  } catch (e) {
    warn(`nginx reads the share (${label})`, e.message);
  } finally {
    if (ng) await ng.stop();
  }
  if (ok) break;
}

result.aliasWorks = ok;
if (ok) pass('Decision R11', `nginx can serve NAS files directly (${ok})`);
else info('Decision R11', 'nginx cannot serve NAS files directly; downloads will stream through the backend (no change for users)');

process.exit(finish(GATE, { unc: result }) ? 0 : 1);
