// install.ps1 (T030): fills the portal's own values in C:\Sa7Portal\.env when they are missing.
//   node deploy\lib\ensure-env.mjs --port 8088
// - SA7_GRANT_SECRET and SA7_SESSION_SECRET: 32 random bytes each (base64url, 43 characters), made
//   here with Node's crypto. Filled only when empty or not valid; a good secret is never replaced,
//   because that would end every playback grant and admin session in use.
// - SA7_PUBLIC_PORT: the port nginx listens on (8088 now), only if missing.
// Every other line of .env stays as it is. Before a change, .env is copied to .env.bak-<time>
// (covered by .gitignore). Prints key NAMES and what happened, never a value.
// Exit code 0 = .env has what the backend needs from this script, 1 = failed.

import crypto from 'node:crypto';
import fs from 'node:fs';
import { ENV_FILE, readEnv, setEnv } from '../verify/lib/common.mjs';

const SECRET = /^[A-Za-z0-9+/=_-]{43,}$/;
const i = process.argv.indexOf('--port');
const port = i > 0 ? process.argv[i + 1] : '8088';
if (!/^\d{1,5}$/.test(port ?? '')) {
  console.log('RESULT ensure-env: FAILED - --port must be a number');
  process.exit(1);
}
if (!fs.existsSync(ENV_FILE)) {
  console.log(`RESULT ensure-env: FAILED - ${ENV_FILE} not found (it was made in Phase 0 by jf-setup)`);
  process.exit(1);
}

const env = readEnv();
const changes = [];
const newSecret = () => crypto.randomBytes(32).toString('base64url');

let grant = env.SA7_GRANT_SECRET ?? '';
let session = env.SA7_SESSION_SECRET ?? '';
if (!SECRET.test(grant)) {
  changes.push(['SA7_GRANT_SECRET', grant ? 'replaced (was not valid)' : 'generated']);
  grant = newSecret();
}
if (!SECRET.test(session) || session === grant) {
  changes.push(['SA7_SESSION_SECRET', session ? (session === grant ? 'replaced (was the same as the grant secret)' : 'replaced (was not valid)') : 'generated']);
  session = newSecret();
}
const wantPort = !env.SA7_PUBLIC_PORT;
if (wantPort) changes.push(['SA7_PUBLIC_PORT', `set to ${port}`]);

if (changes.length) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const backup = `${ENV_FILE}.bak-${stamp}`;
  fs.copyFileSync(ENV_FILE, backup);
  for (const [key] of changes) {
    if (key === 'SA7_GRANT_SECRET') setEnv(key, grant);
    if (key === 'SA7_SESSION_SECRET') setEnv(key, session);
    if (key === 'SA7_PUBLIC_PORT') setEnv(key, port);
  }
  for (const [key, what] of changes) console.log(`${key}: ${what}`);
  console.log(`previous .env copied to ${backup}`);
} else {
  console.log('SA7_GRANT_SECRET: present');
  console.log('SA7_SESSION_SECRET: present');
  console.log(`SA7_PUBLIC_PORT: ${env.SA7_PUBLIC_PORT}`);
}

// Read back: the file must now hold valid, different secrets.
const after = readEnv();
if (!SECRET.test(after.SA7_GRANT_SECRET ?? '') || !SECRET.test(after.SA7_SESSION_SECRET ?? '') || after.SA7_GRANT_SECRET === after.SA7_SESSION_SECRET) {
  console.log('RESULT ensure-env: FAILED - the secrets did not read back correctly');
  process.exit(1);
}
console.log('RESULT ensure-env: OK');
