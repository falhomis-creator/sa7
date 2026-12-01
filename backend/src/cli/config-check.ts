// Command line: check .env the way the backend will at start-up, without starting it.
//   node --env-file-if-exists=..\.env dist\cli\config-check.js
// Prints variable NAMES only, never a value. Used by install.ps1 and deploy.ps1 before they touch
// anything. Exit code 0 = the backend would accept .env, 1 = it would refuse to start.

import { ConfigError, configNotices, loadConfig } from '../config.js';
import { publicPort } from '../nginx/values.js';

try {
  const c = loadConfig();
  const port = publicPort(process.env);
  console.log(`root:        ${c.paths.root}`);
  console.log(`database:    ${c.paths.db}`);
  console.log(`backend:     127.0.0.1:${c.port}`);
  console.log(`public port: ${port}`);
  console.log(`jellyfin:    ${c.jellyfin.url}`);
  for (const n of configNotices(c)) console.log(`note:        ${n}`);
  console.log('RESULT config-check: OK');
} catch (e) {
  if (e instanceof ConfigError) {
    for (const p of e.problems) console.log(`problem:     ${p}`);
    console.log(`RESULT config-check: FAILED - ${e.problems.length} problem(s) in .env`);
  } else {
    console.log(`RESULT config-check: FAILED - ${e instanceof Error ? e.message : String(e)}`);
  }
  process.exitCode = 1;
}
