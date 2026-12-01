// T026 — GET /api/health (contract §3.1, FR-008, SC-009).
//   status  ok        everything answers
//           degraded  Jellyfin or the NAS does not answer: browsing and search still work
//           down      the database cannot be read (HTTP 503)
// From the server itself (scripts, the owner) the reply has every detail; from anywhere else only
// status, build and time. Jellyfin and NAS results are cached briefly so a monitor polling every
// few seconds does not add load. Not affected by maintenance mode.

import { stat } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/db.js';
import { isFromServer } from '../lib/clientKey.js';

export type ProbeState = 'ok' | 'down' | 'unknown';

export interface HealthDeps {
  db: Db;
  build: string;
  /** true if Jellyfin answers. */
  jellyfin: () => Promise<boolean>;
  nas: () => Promise<ProbeState>;
  syncRunning: () => boolean;
  now?: () => number;
}

/** Remembers a probe's answer for ttlMs; concurrent callers share one probe. */
export function cached<T>(fn: () => Promise<T>, ttlMs: number, now: () => number = Date.now): () => Promise<T> {
  let value: { at: number; v: T } | null = null;
  let pending: Promise<T> | null = null;
  return () => {
    if (value && now() - value.at < ttlMs) return Promise.resolve(value.v);
    pending ??= fn()
      .then((v) => {
        value = { at: now(), v };
        return v;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  };
}

/**
 * NAS check: the folder of one catalogued file must answer within timeoutMs. SMB calls cannot be
 * cancelled, so a hung share is reported as down at the deadline and the call is left to finish.
 */
export function nasProbe(db: Db, o: { timeoutMs?: number; statImpl?: (p: string) => Promise<unknown> } = {}): () => Promise<ProbeState> {
  const timeoutMs = o.timeoutMs ?? 2000;
  const statImpl = o.statImpl ?? stat;
  return async () => {
    const row = db.prepare("SELECT nas_path FROM media_files WHERE nas_path LIKE '\\\\%' LIMIT 1").get() as { nas_path: string } | undefined;
    if (!row) return 'unknown';
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<ProbeState>((resolve) => {
      timer = setTimeout(() => resolve('down'), timeoutMs);
    });
    const check = statImpl(path.win32.dirname(row.nas_path)).then(
      (): ProbeState => 'ok',
      (): ProbeState => 'down',
    );
    try {
      return await Promise.race([check, deadline]);
    } finally {
      clearTimeout(timer);
    }
  };
}

const iso = (s: number | null): string | null => (s === null ? null : new Date(s * 1000).toISOString());

export function healthRoutes(app: FastifyInstance, d: HealthDeps): void {
  const now = d.now ?? Date.now;
  app.get('/api/health', async (req, reply) => {
    let db: 'ok' | 'error' = 'ok';
    let catalog: { titles: number; lastSyncAt: string | null; lastFullSyncAt: string | null; syncRunning: boolean } | null = null;
    try {
      const c = d.db
        .prepare(`SELECT (SELECT count(*) FROM titles) AS titles,
                         (SELECT max(finished_at) FROM sync_runs WHERE status IN ('ok', 'partial')) AS last_sync,
                         (SELECT max(finished_at) FROM sync_runs WHERE kind = 'full' AND status IN ('ok', 'partial')) AS last_full`)
        .get() as { titles: number; last_sync: number | null; last_full: number | null };
      catalog = { titles: c.titles, lastSyncAt: iso(c.last_sync), lastFullSyncAt: iso(c.last_full), syncRunning: d.syncRunning() };
    } catch {
      db = 'error';
    }
    const [jfOk, nas] = await Promise.all([d.jellyfin().catch(() => false), d.nas().catch((): ProbeState => 'down')]);
    const jellyfin = jfOk ? 'ok' : 'down';
    const status = db === 'error' ? 'down' : jellyfin === 'down' || nas === 'down' ? 'degraded' : 'ok';

    reply.code(status === 'down' ? 503 : 200).header('Cache-Control', 'no-store');
    const base = { status, build: d.build, time: new Date(now()).toISOString() };
    if (!isFromServer(req)) return base;
    return { ...base, db, jellyfin, nas, catalog };
  });
}
