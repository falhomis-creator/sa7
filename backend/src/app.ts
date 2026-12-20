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
import { downloadRoutes, type DownloadDeps } from './downloads/serve.js';
import { PolicyCache, streamRoutes, type StreamDeps } from './stream/authorize.js';
import { adminAuthRoutes, type AdminDeps } from './admin/auth.js';
import { adminSectionRoutes } from './admin/sections.js';
import { adminProtectionRoutes } from './admin/protection.js';
import { saveSettings as saveWithNginx, type SaveContext } from './nginx/manager.js';
import { saveSettings as saveCore } from './settings/save.js';
import { REGISTRY } from './settings/registry.js';
import { MAINTENANCE_KEYS, syncMaintenanceFiles, type MaintenancePaths } from './admin/maintenance.js';
import { adminScanRoutes, type ScanDeps } from './admin/scan.js';
import { adminBlockedRoutes } from './admin/blocked.js';
import { adminNasFolderRoutes, type NasFoldersDeps } from './admin/nasFolders.js';
import { BlockedLog } from './stream/blocked.js';
import { announcementRoutes } from './community/announcements.js';
import { reportRoutes } from './community/reports.js';
import { requestRoutes } from './community/requests.js';
import { adminTitleRoutes } from './admin/titles.js';
import { titleMatchRoutes, type TitleMatcher } from './admin/titleMatch.js';
import { ContentTree, contentTreeRoutes } from './admin/contentTree.js';
import { adminNasTreeRoutes } from './admin/nasTree.js';
import { adminStaleRoutes } from './admin/stale.js';
import type { SizeMeter } from './nas/sizes.js';
import type { NasTreeReader } from './nas/tree.js';
import { clientHasher } from './lib/clientHash.js';
import { pickRoutes } from './stats/picks.js';
import { suggestRoutes } from './stats/suggest.js';
import { adminGenreRoutes } from './admin/genres.js';
import { trendingRoutes } from './stats/trending.js';
import { viewEventRoutes } from './stats/views.js';
import { adminStatsRoutes } from './stats/dashboard.js';
import { adminDownloadRoutes } from './admin/downloads.js';
import { DownloadUsage } from './downloads/usage.js';
import { AccessLog } from './stats/nginxLog.js';
import { Activity, estimatedBytes } from './stats/now.js';
import { liveDirOf, liveRoutes } from './live/channels.js';
import { matchRoutes } from './matches/routes.js';
import { matchAdminRoutes } from './matches/admin.js';
import type { RunResult } from './matches/scheduler.js';
import { cardAdminRoutes } from './cards/admin.js';
import { RaffleClock } from './cards/raffle.js';
import { cardRoutes } from './cards/routes.js';
import { TreasureDesk } from './cards/treasure.js';
import type { Running } from './cards/downloaders.js';
import { adminHotspotRoutes } from './hotspot/admin.js';
import { HotspotPromo } from './hotspot/promo.js';

export interface AppDeps {
  db: Db;
  build: string;
  /** true if Jellyfin answers (JellyfinClient.ping). */
  jellyfinUp: () => Promise<boolean>;
  syncRunning: () => boolean;
  /** T107: the draw of "اقترح لي سهرة" (Math.random unless a test fixes it). */
  random?: () => number;
  /** Defaults to checking the folder of a catalogued NAS file. */
  nas?: () => Promise<ProbeState>;
  /** NAS_HOST from .env, for turning catalogued paths into /_nas/ paths. */
  nasHost?: string;
  /** SA7_SESSION_SECRET: the key behind client_hash (data-model). Without it a random key per process. */
  sessionSecret?: string;
  /** SA7_GRANT_SECRET. Without it the /s/ routes are not registered (tests of other routes). */
  grantSecret?: string;
  /** Test hooks for /s/ (clock, settings, burst memory, refusal log). */
  stream?: Omit<StreamDeps, 'db' | 'grantSecret' | 'nasHost'>;
  /** T110: test hooks for POST /api/download (the look at the NAS, the limiter). */
  download?: Partial<Pick<DownloadDeps, 'fileCheck' | 'limiter'>>;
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
  /** T072: where nginx looks for the maintenance flags and page. Without it maintenance.* is refused. */
  maintenance?: MaintenancePaths;
  /** T073: the library scanner and the catalogue sync behind /api/admin/scan and /sync. */
  scan?: Omit<ScanDeps, 'db'>;
  /** Decision ق-07: correcting a title's internet identity through Jellyfin. */
  titleMatch?: TitleMatcher;
  /** Decision ق-02: the look for NAS folders no library holds, behind /api/admin/nas-folders. */
  nasWatch?: Omit<NasFoldersDeps, 'db'>;
  /** ق-09: what measures the room each title takes on the NAS; without it the page shows estimates only. */
  stale?: { meter: SizeMeter };
  /** Decision ق-14 (T137.2): the picture of the NAS's folders. */
  nasTree?: { reader: NasTreeReader };
  /** Decision ق-14 (T138.1): the content tree; one is made when none is given. */
  contentTree?: ContentTree;
  /** T079: the live channels. dataDir holds the logos; liveDirInitial is SA7_LIVE_DIR, used until live.dir is set. */
  live?: { dataDir: string; liveDirInitial: string };
  /**
   * T113: nginx's access log (nginx\logs\access.log), read for "now" and the refusals of the
   * statistics. Tests give their own AccessLog, or nothing (then "now" counts the last two minutes).
   */
  accessLog?: string | AccessLog;
  /** T113: who is playing and downloading now; tests give their own clock. */
  activity?: Activity;
  /** T100: the match providers that fetch on this server (['football-data'] with FOOTBALL_DATA_TOKEN). Without it, manual matches only. */
  matches?: { providers: readonly string[]; refresh?: () => Promise<RunResult> };
  /** T129.4: the treasure's roll (0 <= x < 1); tests fix it. */
  cards?: {
    random?: () => number;
    lottery?: (n: number) => number;
    /** T141.1: the raffles' clock: the daily rounds open and the closed ones draw by themselves, every so many milliseconds. Without it nothing runs alone (tests of other routes); every read still does the same first. */
    raffleEveryMs?: number;
  };
  /**
   * T135.1 (ق-12): the file nginx serves at /api/public/hotspot-promo (<root>\data\public\hotspot-promo.json),
   * written when the app is ready, every 30 seconds and after every change under /api/admin/.
   * Without it nothing is written (tests of other routes); the owner's page still shows the answer.
   */
  hotspot?: { file: string; everyMs?: number };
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
  const nasHost = d.nasHost ?? '192.168.50.233';
  probeRoutes(app, { db: d.db, nasHost });
  // One settings cache for /s/, /api/play and the catalogue, so a change from /admin reaches all at once.
  const cache = new PolicyCache(d.db, { now: d.stream?.now });
  const policy = d.stream?.policy ?? (() => cache.get());
  catalogRoutes(app, { db: d.db, build: d.build, policy, now: d.stream?.now, nasHost });
  searchRoutes(app, { db: d.db, policy, now: d.stream?.now });
  vlcRoutes(app, d.apps ?? { dir: '' });
  // /api/admin/*: from the server only, X-Sa7-Admin on changes, a session (contract 6, T067).
  adminAuthRoutes(app, { ...d.admin, db: d.db });
  adminSectionRoutes(app, { ...d.admin, db: d.db });
  announcementRoutes(app, { db: d.db, policy, now: d.admin?.now ?? d.stream?.now });
  const hash = clientHasher(d.sessionSecret);
  requestRoutes(app, { db: d.db, policy, now: d.admin?.now ?? d.stream?.now, hash });
  reportRoutes(app, { db: d.db, policy, now: d.admin?.now ?? d.stream?.now, hash });
  adminTitleRoutes(app, { db: d.db, policy, nasHost, now: d.admin?.now ?? d.stream?.now });
  if (d.titleMatch) titleMatchRoutes(app, { matcher: d.titleMatch });
  pickRoutes(app, { db: d.db, now: d.admin?.now ?? d.stream?.now });
  adminGenreRoutes(app, { db: d.db, now: d.admin?.now ?? d.stream?.now });
  matchRoutes(app, { db: d.db, policy, providers: d.matches?.providers ?? [], now: d.admin?.now ?? d.stream?.now });
  viewEventRoutes(app, { db: d.db, policy, hash, now: d.admin?.now ?? d.stream?.now });
  trendingRoutes(app, { db: d.db, policy, now: d.admin?.now ?? d.stream?.now });
  suggestRoutes(app, { db: d.db, policy, now: d.admin?.now ?? d.stream?.now, random: d.random });
  matchAdminRoutes(app, { db: d.db, now: d.admin?.now ?? d.stream?.now, ...(d.matches?.refresh ? { refresh: d.matches.refresh } : {}) });
  // T113: the statistics. One memory of who plays now, fed by /s/ and /dl/ below and by nginx's log;
  // T130.1: with it, how long each address watched (the hidden treasure's condition)
  const activity = d.activity ?? new Activity({ now: d.stream?.now });
  // ق-01 (decision ق-01.10): the downloads going on now, at what they were let through; T130.1 adds them to the treasure's limit
  const running = (): Running[] => {
    if (!accessLog?.healthy) return [];
    const t = (d.stream?.now ?? Date.now)();
    return activity.downloads(true).flatMap((o) => {
      const bytes = estimatedBytes(o, t);
      return o.dl && bytes !== null && bytes > 0 ? [{ ip: o.ip, clientId: o.dl.clientId, bytes }] : [];
    });
  };
  // ق-11 (T129.1): the owner's side of the free cards: pools, uploads, the winners' log.
  cardAdminRoutes(app, { db: d.db, now: d.admin?.now ?? d.stream?.now, running, ...(d.cards?.lottery ? { lottery: d.cards.lottery } : {}) });
  // T129.3: what a subscriber sees of the free cards (the lucky hour, the treasure, the predictions, «كروتي»)
  cardRoutes(app, {
    db: d.db,
    policy,
    now: d.admin?.now ?? d.stream?.now,
    // T129.4: the treasure's tickets are signed with a key derived from SA7_GRANT_SECRET when there is one
    treasure: new TreasureDesk({
      ...(d.grantSecret ? { secret: d.grantSecret } : {}),
      ...(d.cards?.random ? { random: d.cards.random } : {}),
      watch: activity.watch,
      running,
    }),
  });
  // T141.1: the raffles open and draw with the time, whoever is or is not looking
  if (d.cards?.raffleEveryMs !== undefined) {
    const clock = new RaffleClock({
      db: d.db,
      now: d.admin?.now ?? d.stream?.now,
      everyMs: d.cards.raffleEveryMs,
      ...(d.cards.lottery ? { lottery: d.cards.lottery } : {}),
      // counts and row ids only: never a card's number, never a name (ق-11.24)
      onTick: (t) => app.log.info({ opened: t.opened, drawn: t.drawn.map((x) => ({ round: x.roundId, entrants: x.entrants, eligible: x.eligible, excluded: x.excluded, winners: x.winners, given: x.given, returned: x.returned })), skipped: t.skipped }, 'raffle clock'),
      onError: (e) => app.log.warn({ err: e instanceof Error ? e.message : String(e) }, 'raffle clock failed'),
    });
    app.addHook('onReady', async () => clock.start());
    app.addHook('onClose', async () => clock.stop());
  }
  // T135.1 (ق-12): «نافذة الهوتسبوت»: the public file, rewritten after any change the owner saves
  const promo = d.hotspot ? new HotspotPromo({ db: d.db, file: d.hotspot.file, now: d.admin?.now ?? d.stream?.now, everyMs: d.hotspot.everyMs, log: (m) => app.log.warn(m) }) : undefined;
  if (promo) {
    app.addHook('onReady', async () => promo.start());
    app.addHook('onClose', async () => promo.stop());
    // a refused change pokes too: the file comes out the same and is not rewritten
    app.addHook('onResponse', async (req) => {
      if (req.method !== 'GET' && req.method !== 'HEAD' && req.url.startsWith('/api/admin/')) promo.poke();
    });
  }
  adminHotspotRoutes(app, { db: d.db, now: d.admin?.now ?? d.stream?.now, ...(promo ? { promo } : {}) });
  // a saved setting reaches /s/, /api/play and the catalogue at once, not after the cache's seconds
  if (d.scan) adminScanRoutes(app, { ...d.scan, db: d.db });
  if (d.nasWatch) adminNasFolderRoutes(app, { now: d.admin?.now ?? d.stream?.now, ...d.nasWatch, db: d.db });
  // ق-09: "المحتوى الراكد وتوفير المساحة" (read-only: sizes, viewings, paths to copy)
  adminStaleRoutes(app, { db: d.db, now: d.admin?.now ?? d.stream?.now, ...(d.stale ? { meter: d.stale.meter } : {}) });
  adminNasTreeRoutes(app, { db: d.db, ...(d.nasTree ? { reader: d.nasTree.reader } : {}) });
  contentTreeRoutes(app, d.contentTree ?? new ContentTree(d.db, d.admin?.now ?? d.stream?.now));
  if (d.live) {
    const live = d.live;
    liveRoutes(app, { db: d.db, dataDir: live.dataDir, liveDir: () => liveDirOf(d.db, live.liveDirInitial), policy, now: d.admin?.now ?? d.stream?.now });
  }
  // One log of refused /s/ and /dl/ requests: written by the stream routes, read by the admin (T074)
  const blocked = d.stream?.blocked ?? new BlockedLog(d.db, { now: d.stream?.now });
  app.addHook('onClose', async () => blocked.close());
  adminBlockedRoutes(app, { db: d.db, now: d.stream?.now, flush: () => blocked.flush() });
  // ق-01: the same log gives the bytes of every finished download, counted per client and day
  const accessLog =
    typeof d.accessLog === 'string'
      ? new AccessLog({ file: d.accessLog, activity, usage: new DownloadUsage(d.db), onError: (m) => app.log.warn(m) })
      : (d.accessLog ?? null);
  app.addHook('onClose', async () => accessLog?.close());
  // T130.1 (ق-11.72): a file answer counts as watched until its line, only while the log is read
  activity.watch.setTrustOpen(() => accessLog?.healthy ?? false);
  adminStatsRoutes(app, { db: d.db, activity, log: accessLog, now: d.admin?.now ?? d.stream?.now });
  adminDownloadRoutes(app, { db: d.db, activity, log: accessLog, now: d.admin?.now ?? d.stream?.now });
  const nginx = d.nginx;
  const mp = d.maintenance;
  const isMaintenance = (k: string) => (MAINTENANCE_KEYS as readonly string[]).includes(k);
  // T072: the maintenance files follow the values inside the save's transaction, before nginx
  const files = (keys: string[]) => {
    if (mp && keys.some(isMaintenance)) syncMaintenanceFiles(d.db, mp);
  };
  const refuse = (k: string) =>
    !nginx && REGISTRY.get(k)?.reload ? 'nginx is not managed by this backend' : !mp && isMaintenance(k) ? 'the maintenance files are not managed by this backend' : null;
  adminProtectionRoutes(app, {
    ...d.admin,
    db: d.db,
    onApplied: () => cache.invalidate(),
    save: (o, changes) => {
      try {
        return nginx
          ? saveWithNginx({ ...nginx, db: o.db, adminUserId: o.adminUserId, beforeNginx: files, ...(o.now ? { now: o.now } : {}), ...(o.onApplied ? { onApplied: o.onApplied } : {}) }, changes)
          : saveCore({ ...o, extraCheck: refuse, inTx: (keys) => (files(keys), { reloaded: false, nginxFiles: [] }) }, changes);
      } catch (e) {
        // undone: the files go back to what the database says now
        // (a refused value touched nothing: only an undone save may have written them)
        if (mp && !(e instanceof AppError && e.code === 'VALIDATION') && Object.keys(changes).some(isMaintenance)) {
          try {
            syncMaintenanceFiles(d.db, mp);
          } catch (again) {
            app.log.error({ err: again }, 'maintenance files could not be put back');
          }
        }
        throw e;
      }
    },
  });
  if (d.grantSecret) {
    streamRoutes(app, { ...d.stream, db: d.db, grantSecret: d.grantSecret, nasHost, policy, blocked, activity });
    playRoutes(app, { remux: null, now: d.stream?.now, ...d.play, db: d.db, grantSecret: d.grantSecret, nasHost, policy, hash });
    downloadRoutes(app, { now: d.stream?.now, ...d.download, db: d.db, grantSecret: d.grantSecret, nasHost, policy, blocked, activity });
  }

  return app;
}
