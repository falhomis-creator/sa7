// Sa7 backend entry point (T026). Started by the Sa7Backend service:
//   node --env-file="C:\Sa7Portal\.env" "C:\Sa7Portal\backend\dist\server.js"
//
// Start-up order, each step stopping the start if it fails:
//   1. settings and secrets from .env (config.ts; names of missing values are printed)
//   2. database opened and brought up to date (a copy is taken before any migration)
//   3. Jellyfin client and catalogue sync; runs interrupted by the last stop are marked
//   4. HTTP app on 127.0.0.1 only (subscribers come through nginx)
//   5. sync scheduler: at start-up, every 15 minutes, nightly; the database clean-up at start-up and after the nightly run
//   6. route b: sessions in memory, Jellyfin's temporary folder cleaned now and every 10 minutes
//   7. matches (T100): football-data.org every 15 minutes (5 during a match), if FOOTBALL_DATA_TOKEN is set
// Logs are JSON lines on stdout; WinSW writes them to C:\Sa7Portal\logs\services (rolled by size).

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { FastifyInstance } from 'fastify';
import { buildApp } from './app.js';
import { readBuildInfo } from './buildInfo.js';
import { ConfigError, configNotices, loadConfig } from './config.js';
import { openDatabase } from './db/db.js';
import { migrate, MigrationError } from './db/migrate.js';
import { JellyfinClient } from './jellyfin/client.js';
import { nightlyCleanup } from './db/housekeeping.js';
import { SyncScheduler } from './jellyfin/schedule.js';
import { CatalogSync } from './jellyfin/sync.js';
import { hintFor, planReader } from './admin/nasFolders.js';
import { LibraryScanner } from './admin/scan.js';
import { TitleMatcher } from './admin/titleMatch.js';
import { recordAdded } from './libraries/added.js';
import { LibrariesLock } from './libraries/guards.js';
import { RemuxManager, scheduleTranscodeCleaning } from './playback/remux.js';
import { isIntIn, readSetting } from './settings/read.js';
import { syncMaintenanceFiles } from './admin/maintenance.js';
import { PROMO_FILE } from './hotspot/promo.js';
import { liveDirOf } from './live/channels.js';
import { LiveHealth } from './live/health.js';
import { MatchScheduler } from './matches/scheduler.js';
import { FootballDataProvider } from './matches/providers/footballData.js';
import { backupAlert } from './upkeep/status.js';
import { NasOps } from './nas/ops.js';
import { NasWatcher, listDir, readWatchSettings } from './nas/watch.js';
import { SizeMeter } from './nas/sizes.js';
import { NasTreeReader, readTreeSettings } from './nas/tree.js';
import { ContentTree } from './admin/contentTree.js';

export async function main(): Promise<FastifyInstance> {
  const config = loadConfig();
  const build = readBuildInfo().build;

  const db = openDatabase(config.paths.db);
  let app: FastifyInstance | null = null;
  try {
    const m = migrate(db, { backupDir: path.join(config.paths.data, 'backups') });
    const maintenancePaths = { dataDir: config.paths.data, builtInPage: path.join(config.paths.root, 'frontend', 'dist', 'maintenance.html') };

    const jf = new JellyfinClient({
      url: config.jellyfin.url,
      token: config.secrets.jellyfinToken,
      userId: config.jellyfin.userId,
      adminKey: config.secrets.jellyfinAdminKey,
      version: build,
    });

    // Route b sessions (T043). Logged through the app once it exists.
    const remuxLog = { warn: (o: object, msg: string) => app?.log.warn(o, msg) };
    const remux = new RemuxManager({ jf, log: remuxLog });
    // The catalogue sync and the admin's library scan (T025, T073), logged through the app too.
    const syncLog = { info: (s: string) => app?.log.info(s), warn: (s: string) => app?.log.warn(s) };
    const sync = new CatalogSync(db, jf, { log: syncLog });
    const scanner = new LibraryScanner({ db, jf, sync, log: syncLog });
    // Decision ق-02: folders on the NAS that no library holds (names only; nothing is written there)
    const nasWatcher = new NasWatcher({ db, jf, nasRoot: `\\\\${config.nasHost}`, log: syncLog });
    // Decision ق-09: the room each title takes on the NAS, for "المحتوى الراكد" (sizes are read; nothing is written there)
    const sizeMeter = new SizeMeter({ db, nasHost: config.nasHost, log: syncLog });
    // Decision ق-14 (T138.1): the content tree of /admin; its counts are warmed once the backend listens (ق-14.19)
    const contentTree = new ContentTree(db);
    // Decision ق-14 (T137.2): the picture of the NAS's folders (names only), one reader of the NAS at a time
    const nasTree = new NasTreeReader({
      db,
      jf,
      nasRoot: `\\\\${config.nasHost}`,
      log: syncLog,
      busy: () => (nasWatcher.running ? 'فحص المجلدات الجديدة جارٍ الآن.' : sizeMeter.running ? 'قياس الأحجام جارٍ الآن.' : null),
    });
    // Decision ق-05: "ربط ومزامنة" from /admin, under the batch script's own guards and lock file
    const planFile = path.join(config.paths.root, 'deploy', 'verify', 'libraries-plan.json');
    // what the panel adds to the plan is kept beside the database: the plan itself is a file of the repository (ق-05.13)
    const addedFile = path.join(config.paths.data, 'libraries-added.json');
    const readPlan = planReader(planFile, addedFile);
    const nasOps = new NasOps({
      db,
      jf,
      scanner,
      lock: new LibrariesLock(path.join(config.paths.logs, 'verify', 'jf-libraries.lock')),
      nasRoot: `\\\\${config.nasHost}`,
      list: listDir(),
      hintFor: (key, sibling) => hintFor(readPlan(), key, sibling),
      recordAdded: (entry) => void recordAdded(addedFile, entry),
      catalog: sync,
      log: syncLog,
    });
    // T100: without the token the card shows the admin's manual matches only (configNotices says so)
    const token = config.secrets.footballDataToken;
    const matchProvider = token ? new FootballDataProvider({ token }) : null;
    const matches = matchProvider ? new MatchScheduler({ db, provider: matchProvider, log: syncLog }) : null;

    app = buildApp({
      db,
      build,
      jellyfinUp: () => jf.ping(1500).then(() => true, () => false),
      syncRunning: () => sync.running !== null,
      nasHost: config.nasHost,
      grantSecret: config.secrets.grantSecret,
      sessionSecret: config.secrets.sessionSecret,
      // the folder nginx serves at /apps/ (deploy/nginx/nginx.conf: {{ROOT}}/data/apps)
      apps: { dir: path.join(config.paths.root, 'data', 'apps') },
      // T071: "Save" in /admin writes nginx\conf\ and reloads the Sa7Nginx service (same account)
      nginx: { env: process.env },
      // T072: data\maintenance*.* for nginx; the page the owner's message goes into
      maintenance: maintenancePaths,
      // T073: "تحديث المكتبة الآن" (Jellyfin scan with the admin key, then the catalogue sync)
      scan: { scanner, sync },
      // ق-02: the page of unlinked NAS folders; the plan of batches says which batch takes a folder
      nasWatch: { watcher: nasWatcher, planFile, addedFile, ops: nasOps },
      stale: { meter: sizeMeter },
      nasTree: { reader: nasTree },
      contentTree,
      titleMatch: new TitleMatcher({ db, jf, catalog: sync, log: syncLog }),
      // T079: the live channels; logos in data\\logos (nginx: /live-logos/), SA7_LIVE_DIR until live.dir is set
      live: { dataDir: config.paths.data, liveDirInitial: config.paths.liveDirInitial },
      // T135.1 (ق-12): the file the MikroTik hotspot pages read through nginx
      hotspot: { file: path.join(config.paths.data, PROMO_FILE) },
      // T141.1: the raffles' clock: daily rounds open and closed ones draw every 20 seconds
      cards: { raffleEveryMs: 20_000 },
      // T101: "تحديث الآن" on the matches page is the scheduler's own fetch
      matches: { providers: matchProvider ? [matchProvider.id] : [], ...(matches ? { refresh: () => matches.refresh() } : {}) },
      // T114 (ل8): the alert of /admin when no backup succeeded for two days (data\upkeep-status.json)
      admin: { backupAlert: () => backupAlert(config.paths.data, Date.now()) },
      // T113: "now" and nginx's refusals on the statistics page
      accessLog: path.join(config.paths.nginxDir, 'logs', 'access.log'),
      stream: { hls: remux },
      play: { remux },
      logger: {
        level: config.logLevel,
        base: { svc: 'sa7-backend', build },
        timestamp: () => `,"time":"${new Date().toISOString()}"`,
        redact: ['req.headers.authorization', 'req.headers.cookie', 'headers.authorization', 'headers.cookie'],
      },
    });
    const log = app.log;
    for (const n of configNotices(config)) log.warn(n);
    // T072: the maintenance files follow the database, whatever happened while the backend was stopped
    try {
      const mt = syncMaintenanceFiles(db, maintenancePaths);
      if (mt.enabled) log.warn(`maintenance is ON${mt.liveExempt ? ' (live channels open)' : ''}`);
    } catch (e) {
      log.error({ err: e }, 'maintenance files could not be written');
    }
    if (m.backupFile) log.info({ file: m.backupFile }, 'database copied before migrating');
    log.info({ db: config.paths.db, version: m.current, applied: m.applied.map((x) => x.name) }, 'database ready');

    const interrupted = sync.recoverInterrupted();
    if (interrupted) log.warn(`${interrupted} catalogue sync(s) were interrupted by the last stop`);
    if (nasWatcher.recoverInterrupted()) log.warn('a look at the NAS folders was interrupted by the last stop');
    if (nasOps.recoverInterrupted()) log.warn('a link or a library sync asked from /admin was interrupted by the last stop');
    if (sizeMeter.recoverInterrupted()) log.warn('a measure of the sizes on the NAS was interrupted by the last stop');
    if (nasTree.recoverInterrupted()) log.warn('a reading of the NAS picture was interrupted by the last stop');
    const scheduler = new SyncScheduler(sync, db, {
      housekeeping: () => {
        const h = nightlyCleanup(db);
        if (h.error) log.warn(`database clean-up failed: ${h.error}`);
        else log.info(`database clean-up: ${h.blocked} refused-attempt rows, ${h.sessions} admin sessions, ${h.syncRuns} sync runs, ${h.reports} reports, ${h.matches} matches, ${h.views} viewings, ${h.nas} NAS-folder rows, ${h.downloads} download rows removed`);
      },
      // ق-02: after the nightly sync and the clean-up; a look already running (asked from /admin) is enough
      afterNightly: () => {
        let look: Promise<unknown> | undefined;
        try {
          if (readWatchSettings(db).enabled) look = nasWatcher.start('nightly')?.done;
        } catch (e) {
          log.warn(`the look at the NAS folders did not start: ${e instanceof Error ? e.message : String(e)}`);
        }
        // ق-09: then the sizes, one reader of the NAS at a time; a run already going (asked from /admin) is enough
        void Promise.resolve(look)
          .then(() => {
            try {
              return sizeMeter.start('nightly')?.done;
            } catch (e) {
              log.warn(`the measure of the sizes did not start: ${e instanceof Error ? e.message : String(e)}`);
              return undefined;
            }
          })
          // ق-14.11: then the picture of the NAS's folders
          .then(() => {
            try {
              if (readTreeSettings(db).enabled) void nasTree.start('nightly')?.done;
            } catch (e) {
              log.warn(`the picture of the NAS did not start: ${e instanceof Error ? e.message : String(e)}`);
            }
          });
      },
    });

    const stopCleaning = scheduleTranscodeCleaning(
      config.paths.transcodeDir,
      () => readSetting(db, 'remux.temp_max_gb', 50, isIntIn(5, 500)) * 1024 ** 3,
      { log: remuxLog },
    );

    // T080: a look at every live channel's playlist once a minute; a stop opens an alert in /admin
    const liveHealth = new LiveHealth({ db, liveDir: () => liveDirOf(db, config.paths.liveDirInitial), log: syncLog });

    app.addHook('onClose', async () => {
      scheduler.stop();
      liveHealth.stop();
      matches?.stop();
      stopCleaning();
      await remux.close(); // stops every route b session in Jellyfin
      db.close();
    });

    // 127.0.0.1 only: subscribers reach the backend through nginx, never directly (contract §1.2).
    await app.listen({ host: '127.0.0.1', port: config.port });
    log.info({ port: config.port }, `sa7-backend ${build} listening on 127.0.0.1:${config.port}`);
    scheduler.start();
    // ق-14.19: the portal's files under every NAS folder, counted once at start rather than at the first page
    setTimeout(() => {
      try {
        contentTree.warm();
      } catch (e) {
        log.warn(`the content tree's counts were not warmed: ${e instanceof Error ? e.message : String(e)}`);
      }
    }, 2000).unref();
    liveHealth.start();
    matches?.start();
    return app;
  } catch (err) {
    if (app) await app.close().catch(() => undefined);
    else db.close();
    throw err;
  }
}

const isEntry = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntry) {
  main().then(
    (app) => {
      let stopping = false;
      const stop = (signal: string): void => {
        if (stopping) return;
        stopping = true;
        app.log.info(`stopping (${signal})`);
        // A stuck close must not keep the service from stopping (WinSW waits 15 s).
        setTimeout(() => process.exit(1), 10_000).unref();
        app.close().then(
          () => process.exit(0),
          () => process.exit(1),
        );
      };
      // SIGBREAK: Windows Ctrl+Break, which service managers may send on stop.
      for (const s of ['SIGINT', 'SIGTERM', 'SIGBREAK'] as const) process.on(s, () => stop(s));
    },
    (err: unknown) => {
      // ConfigError lists variable names only; MigrationError says which file and why.
      const msg = err instanceof ConfigError || err instanceof MigrationError || err instanceof Error ? err.message : String(err);
      process.stderr.write(`sa7-backend failed to start: ${msg}\n`);
      process.exit(1);
    },
  );
}
