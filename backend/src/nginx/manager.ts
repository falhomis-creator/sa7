// T071 — The nginx settings manager (FR-302, FR-303; contract 6.4 steps 1-6; decisions m1-m5 of
// T066). Pinned by tests/unit/nginx-manager.test.ts (T066).
//
// settings/save.ts does the checks, the transaction and the change log; this adds the nginx step
// inside that transaction, for the keys nginx reads (registry "reload": stream.conn_per_client,
// dl.conn_per_client, live.dir):
//   1. render every file from deploy/nginx/ with the values now in the transaction
//   2. no file changed (same number, dl.conn without download folders) -> nginx is not run at all
//   3. apply.ts: copy the files about to change to conf.prev\, write them, "nginx -t"
//      failed  -> apply.ts puts them back; NGINX_REJECTED, the save undone, "rolled_back"
//   4. "nginx -s reload": running requests finish on the old workers (FR-302)
//      failed  -> the files go back too (m1), NGINX_REJECTED (step "reload")
// nginx's output reaches the admin and the log without the Jellyfin token (m4). A template that
// cannot be filled is a broken deploy, not the owner's mistake: INTERNAL (m3).
//
// Everything here is synchronous (node:sqlite, spawnSync), so two saves never interleave. The
// database write lock is held while nginx tests and reloads (about a second).

import { copyFileSync, existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import path from 'node:path';
import { resolvePaths } from '../config.js';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import { REGISTRY, type SettingValue } from '../settings/registry.js';
import { saveSettings as saveCore, type SaveResult } from '../settings/save.js';
import { applyNginx, NginxApplyError, nginxExe, type Runner } from './apply.js';
import { nginxPath, NginxValueError, renderNginx } from './render.js';
import { nginxValues } from './values.js';

export interface SaveContext {
  db: Db;
  /** .env: SA7_ROOT (nginx dir = SA7_NGINX_DIR or <root>\nginx), JELLYFIN_*, SA7_PUBLIC_PORT... */
  env: NodeJS.ProcessEnv;
  adminUserId: number | null;
  templatesDir?: string;
  exe?: string;
  run?: Runner;
  onApplied?: (keys: string[]) => void;
  now?: () => number;
  /** Inside the transaction, before the nginx step (T072: the maintenance files). Throws to undo. */
  beforeNginx?: (keys: string[]) => void;
}
export type { SaveResult };

/** live.dir: a path nginx can take, and a folder that exists on the server. */
function liveDirProblem(v: SettingValue): string | null {
  if (typeof v !== 'string') return 'a folder on the server';
  try {
    nginxPath('live.dir', v);
  } catch (e) {
    return e instanceof NginxValueError ? e.message : 'not a usable path';
  }
  try {
    return statSync(v).isDirectory() ? null : 'not a folder';
  } catch {
    return 'no such folder on the server';
  }
}

export function saveSettings(ctx: SaveContext, changes: Record<string, unknown>): SaveResult {
  const nginxDir = resolvePaths(ctx.env).nginxDir;
  const confDir = path.join(nginxDir, 'conf');
  const prevDir = path.join(nginxDir, 'conf.prev');
  const token = ctx.env.JELLYFIN_PORTAL_TOKEN?.trim() ?? '';
  const scrub = (s: string) => (token.length >= 8 ? s.split(token).join('***') : s);

  return saveCore(
    {
      db: ctx.db,
      adminUserId: ctx.adminUserId,
      ...(ctx.now ? { now: ctx.now } : {}),
      ...(ctx.onApplied ? { onApplied: ctx.onApplied } : {}),
      extraCheck: (key, value) => (key === 'live.dir' ? liveDirProblem(value) : null),
      inTx: (keys) => {
        ctx.beforeNginx?.(keys);
        if (!keys.some((k) => REGISTRY.get(k)?.reload)) return { reloaded: false, nginxFiles: [] };

        // 1. the files for the values inside this transaction
        let files: Map<string, string>;
        try {
          files = renderNginx(nginxValues(ctx.env, ctx.db.raw), ctx.templatesDir);
        } catch (e) {
          throw new AppError('INTERNAL', { cause: e });
        }
        // 2. nothing to do when nothing changes
        const changed = [...files].filter(([name, text]) => {
          try {
            return readFileSync(path.join(confDir, name), 'utf8') !== text;
          } catch {
            return true;
          }
        }).map(([name]) => name);
        if (changed.length === 0) return { reloaded: false, nginxFiles: [] };

        // 3 and 4
        const run = { nginxDir, files, test: true, reload: true, exe: ctx.exe ?? nginxExe(nginxDir), ...(ctx.run ? { run: ctx.run } : {}) };
        try {
          const r = applyNginx(run);
          return { reloaded: r.reloaded, nginxFiles: r.changed };
        } catch (e) {
          if (!(e instanceof NginxApplyError)) throw e;
          if (e.step === 'reload') {
            // m1: the running nginx still has the old configuration; the files go back to it
            for (const name of changed) {
              const prev = path.join(prevDir, name);
              if (existsSync(prev)) copyFileSync(prev, path.join(confDir, name));
              else rmSync(path.join(confDir, name), { force: true });
            }
          }
          throw new AppError('NGINX_REJECTED', { details: { output: scrub(e.output), step: e.step } });
        }
      },
    },
    changes,
  );
}
