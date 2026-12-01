// Command line: write the nginx files for the portal from deploy\nginx\ and .env.
//   cd C:\Sa7Portal\backend
//   node --env-file-if-exists=..\.env dist\cli\nginx-config.js            write + "nginx -t"
//   node --env-file-if-exists=..\.env dist\cli\nginx-config.js --reload   ... then "nginx -s reload"
//   node --env-file-if-exists=..\.env dist\cli\nginx-config.js --no-test  write only (nginx not installed yet)
// Files go to C:\Sa7Portal\nginx\conf\ (SA7_NGINX_DIR). The previous versions of changed files are
// kept in nginx\conf.prev\ and come back by themselves if "nginx -t" fails. Used by install.ps1 and
// deploy.ps1. Prints file names only, never the content (sa7-secrets.conf holds the Jellyfin token).
// Exit code 0 = ok, 1 = failed.

import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ConfigError, resolvePaths } from '../config.js';
import { applyNginx, NginxApplyError, nginxExe } from '../nginx/apply.js';
import { NginxValueError, renderNginx } from '../nginx/render.js';
import { nginxValues } from '../nginx/values.js';

const args = process.argv.slice(2);
const reload = args.includes('--reload');
const test = !args.includes('--no-test');

function main(): number {
  const paths = resolvePaths();
  let db: DatabaseSync | null = null;
  try {
    if (existsSync(paths.db)) db = new DatabaseSync(paths.db, { readOnly: true });
    const values = nginxValues(process.env, db);
    const files = renderNginx(values);
    // nginx -t creates the image cache folder but not its parent; the others are aliases.
    for (const d of ['cache/img', 'data/logos', 'data/apps']) mkdirSync(path.join(paths.root, d), { recursive: true });
    if (test && !existsSync(nginxExe(paths.nginxDir))) {
      console.log(`RESULT nginx-config: FAILED - nginx not found at ${nginxExe(paths.nginxDir)}`);
      return 1;
    }
    const r = applyNginx({ nginxDir: paths.nginxDir, files, test, reload });
    console.log(`folder:   ${path.join(paths.nginxDir, 'conf')}`);
    console.log(`port:     ${values.port}`);
    console.log(`changed:  ${r.changed.length ? r.changed.join(', ') : '(none)'}`);
    if (r.tested) console.log(`nginx -t: ${r.message || 'ok'}`);
    if (r.reloaded) console.log('reload:   done');
    console.log('RESULT nginx-config: OK');
    return 0;
  } catch (e) {
    const why =
      e instanceof ConfigError ? e.problems.join('; ') : e instanceof NginxValueError || e instanceof NginxApplyError ? e.message : e instanceof Error ? e.message : String(e);
    console.log(`RESULT nginx-config: FAILED - ${why}`);
    if (e instanceof NginxApplyError && e.step === 'test') console.log('The previous nginx files were put back; nothing was reloaded.');
    return 1;
  } finally {
    db?.close();
  }
}

process.exitCode = main();
