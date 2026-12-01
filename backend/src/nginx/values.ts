// T029 — Where each value in the nginx files comes from.
//   .env:     SA7_ROOT, SA7_PUBLIC_PORT (8088 while testing, 80 after Phase 5), NAS_HOST,
//             JELLYFIN_PORTAL_TOKEN, SA7_LIVE_DIR (first value of live.dir)
//   settings: stream.conn_per_client, dl.conn_per_client, live.dir (changed from /admin)
//   tables:   download_roots (from migration 006; until then there are no download folders)

import type { DatabaseSync } from 'node:sqlite';
import { ConfigError, loadJellyfinSettings, resolvePaths } from '../config.js';
import type { NginxValues } from './render.js';

export const DEFAULT_PUBLIC_PORT = 8088;

/** Reads a setting stored as JSON; anything missing or invalid gives the fallback. */
function setting<T>(db: DatabaseSync | null, key: string, fallback: T, ok: (v: unknown) => boolean): T {
  if (!db) return fallback;
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    if (!row) return fallback;
    const v: unknown = JSON.parse(row.value);
    return ok(v) ? (v as T) : fallback;
  } catch {
    return fallback;
  }
}

const intIn = (min: number, max: number) => (v: unknown) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const nonEmpty = (v: unknown) => typeof v === 'string' && v.trim() !== '';

function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

export function publicPort(env: NodeJS.ProcessEnv): number {
  const raw = env.SA7_PUBLIC_PORT?.trim();
  if (!raw) return DEFAULT_PUBLIC_PORT;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 65535) throw new ConfigError(['SA7_PUBLIC_PORT must be a whole number from 1 to 65535']);
  return n;
}

/** db may be null (no database yet): the defaults from data-model.md are used. */
export function nginxValues(env: NodeJS.ProcessEnv, db: DatabaseSync | null, now = new Date()): NginxValues {
  const paths = resolvePaths(env);
  const jf = loadJellyfinSettings(env);
  const folders =
    db && hasTable(db, 'download_roots')
      ? (db.prepare('SELECT id, path FROM download_roots ORDER BY id').all() as { id: number; path: string }[]).map((r) => ({ id: Number(r.id), path: String(r.path) }))
      : [];
  const jfUrl = new URL(jf.url);
  if (!jfUrl.port) throw new ConfigError(['JELLYFIN_URL must include the port (http://127.0.0.1:8096)']);
  const backendPort = Number(env.SA7_PORT?.trim() || 8787);
  return {
    root: paths.root,
    port: publicPort(env),
    backendPort,
    jellyfinAddr: `${jfUrl.hostname}:${jfUrl.port}`,
    nasRoot: `\\\\${jf.nasHost}`,
    liveDir: setting(db, 'live.dir', paths.liveDirInitial, nonEmpty),
    streamConn: setting(db, 'stream.conn_per_client', 3, intIn(1, 10)),
    dlConn: setting(db, 'dl.conn_per_client', 2, intIn(1, 6)),
    downloadFolders: folders,
    jellyfinToken: jf.token,
    generatedAt: now,
  };
}
