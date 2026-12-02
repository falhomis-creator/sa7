// T026 — The HTTP application: request ids, logging, standard headers, error replies, routes.
// server.ts builds the real dependencies and calls buildApp(); the tests call it with fakes.

import { randomBytes } from 'node:crypto';
import Fastify, { LogController, type FastifyInstance, type FastifyServerOptions } from 'fastify';
import type { Db } from './db/db.js';
import { JellyfinError } from './jellyfin/client.js';
import { AppError, errorBody } from './lib/errors.js';
import { cached, healthRoutes, nasProbe, type ProbeState } from './routes/health.js';
import { probeRoutes } from './routes/probe.js';
import { vlcRoutes, type VlcDeps } from './apps/vlc.js';
import { catalogRoutes } from './catalog/routes.js';
import { searchRoutes } from './catalog/search.js';
import { playRoutes, type PlayDeps } from './playback/routes.js';
import { PolicyCache, streamRoutes, type StreamDeps } from './stream/authorize.js';
import { adminAuthRoutes, type AdminDeps } from './admin/auth.js';
import { adminSectionRoutes } from './admin/sections.js';
import { adminProtectionRoutes } from './admin/protection.js';
import { saveSettings as saveWithNginx, type SaveContext } from './nginx/manager.js';
import { saveSettings as saveCore } from './settings/save.js';
import { REGISTRY } from './settings/registry.js';

export interface AppDeps {
  db: Db;
  build: string;
  /** true if Jellyfin answers (JellyfinClient.ping). */
  jellyfinUp: () => Promise<boolean>;
  syncRunning: () => boolean;
  /** Defaults to checking the folder of a catalogued NAS file. */
  nas?: () => Promise<ProbeState>;
  /** NAS_HOST from .env, for turning catalogued paths into /_nas/ paths. */
  nasHost?: string;
  /** SA7_GRANT_SECRET. Without it the /s/ routes are not registered (tests of other routes). */
  grantSecret?: string;
  /** Test hooks for /s/ (clock, settings, burst memory, refusal log). */
  stream?: Omit<StreamDeps, 'db' | 'grantSecret' | 'nasHost'>;
  /** Route b sessions (T043) and test hooks for POST /api/play. */
  play?: Partial<Omit<PlayDeps, 'db' | 'grantSecret' | 'nasHost' | 'policy'>>;
  logger?: FastifyServerOptions['logger'];
  /** T055: the folder nginx serves at /apps/ (<root>/data/apps). Without it GET /api/vlc says nothing is there. */
  apps?: VlcDeps;
  /** T067 on: test hooks for /api/admin (clock). */
  admin?: Omit<AdminDeps, 'db'>;
  /**
   * T071: what the nginx settings manager needs (.env for the nginx values; tests add a fake nginx).
   * Without it a setting that needs nginx is refused (a backend started for tests of other routes).
   */
  nginx?: Pick<SaveContext, 'env' | 'exe' | 'run' | 'templatesDir'>;
}

/** Grants travel in /s/<grant>/ and /dl/<grant>/ paths: logs show only their start. */
export function safeUrl(url: string): string {
  return url.split('?')[0]?.replace(/^\/(s|dl)\/([A-Za-z0-9_-]{6})[A-Za-z0-9_.-]*/, '/$1/$2…') ?? url;
}

export function buildApp(d: AppDeps): FastifyInstance {
  const app = Fastify({
    logger: d.logger ?? false,
    // Fastify's own per-request lines are off; the onResponse hook below writes shorter ones.
    logController: new LogController({ disableRequestLogging: true }),
    // Our own short ids; an id sent by the client is ignored.
    requestIdHeader: false,
    genReqId: () => randomBytes(6).toString('base64url'),
    bodyLimit: 64 * 1024,
    // Behind nginx on 127.0.0.1: the subscriber address comes from lib/clientKey.ts, never from here.
    trustProxy: false,
  });

  app.addHook('onSend', async (req, reply) => {
    reply.header('X-Sa7-Build', d.build);
    reply.header('X-Request-Id', req.id);
    if (req.url.startsWith('/api/') && !reply.hasHeader('Cache-Control')) reply.header('Cache-Control', 'no-store');
  });

  // One line per answered request at debug level; server errors always.
  app.addHook('onResponse', async (req, reply) => {
    const line = { reqId: req.id, method: req.method, url: safeUrl(req.url), status: reply.statusCode, ms: Math.round(reply.elapsedTime) };
    if (reply.statusCode >= 500) req.log.error(line, 'request failed');
    else req.log.debug(line, 'request');
  });

  app.setNotFoundHandler((_req, reply) => {
    void reply.code(404).send(errorBody('NOT_FOUND'));
  });

  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof AppError) {
      if (err.status >= 500) req.log.error({ err: err.cause ?? err }, err.code);
      return reply.code(err.status).send(errorBody(err.code, err.publicMessage, err.details));
    }
    if (err instanceof JellyfinError && err.isDown) {
      req.log.warn({ kind: err.kind, msg: err.message }, 'Jellyfin down');
      return reply.code(503).send(errorBody('JELLYFIN_DOWN'));
    }
    const e = err as { validation?: unknown; statusCode?: number; message?: string };
    if (e.validation) return reply.code(422).send(errorBody('VALIDATION', undefined, e.validation));
    if (e.statusCode && e.statusCode >= 400 && e.statusCode < 500) {
      // Body that is not JSON, too large, unsupported type...
      return reply.code(e.statusCode).send(errorBody('BAD_REQUEST'));
    }
    req.log.error({ err }, 'unexpected error');
    return reply.code(500).send(errorBody('INTERNAL'));
  });

  healthRoutes(app, {
    db: d.db,
    build: d.build,
    jellyfin: cached(d.jellyfinUp, 10_000),
    nas: cached(d.nas ?? nasProbe(d.db), 30_000),
    syncRunning: d.syncRunning,
  });
  probeRoutes(app, { db: d.db, nasHost: d.nasHost ?? '192.168.50.233' });
  // One settings cache for /s/, /api/play and the catalogue, so a change from /admin reaches all at once.
  const cache = new PolicyCache(d.db, { now: d.stream?.now });
  const policy = d.stream?.policy ?? (() => cache.get());
  catalogRoutes(app, { db: d.db, build: d.build, policy, now: d.stream?.now });
  searchRoutes(app, { db: d.db, policy, now: d.stream?.now });
  vlcRoutes(app, d.apps ?? { dir: '' });
  // /api/admin/*: from the server only, X-Sa7-Admin on changes, a session (contract 6, T067).
  adminAuthRoutes(app, { ...d.admin, db: d.db });
  adminSectionRoutes(app, { ...d.admin, db: d.db });
  // a saved setting reaches /s/, /api/play and the catalogue at once, not after the cache's seconds
  const nginx = d.nginx;
  adminProtectionRoutes(app, {
    ...d.admin,
    db: d.db,
    onApplied: () => cache.invalidate(),
    save: nginx
      ? (o, changes) => saveWithNginx({ ...nginx, db: o.db, adminUserId: o.adminUserId, ...(o.now ? { now: o.now } : {}), ...(o.onApplied ? { onApplied: o.onApplied } : {}) }, changes)
      : (o, changes) => saveCore({ ...o, extraCheck: (k) => (REGISTRY.get(k)?.reload ? 'nginx is not managed by this backend' : null) }, changes),
  });
  if (d.grantSecret) {
    const nasHost = d.nasHost ?? '192.168.50.233';
    streamRoutes(app, { ...d.stream, db: d.db, grantSecret: d.grantSecret, nasHost, policy });
    playRoutes(app, { remux: null, now: d.stream?.now, ...d.play, db: d.db, grantSecret: d.grantSecret, nasHost, policy });
  }

  return app;
}
