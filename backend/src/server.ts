// Sa7 backend entry point (T026). Started by the Sa7Backend service:
//   node --env-file="C:\Sa7Portal\.env" "C:\Sa7Portal\backend\dist\server.js"
//
// Start-up order, each step stopping the start if it fails:
//   1. settings and secrets from .env (config.ts; names of missing values are printed)
//   2. database opened and brought up to date (a copy is taken before any migration)
//   3. Jellyfin client and catalogue sync; runs interrupted by the last stop are marked
//   4. HTTP app on 127.0.0.1 only (subscribers come through nginx)
//   5. sync scheduler: at start-up, every 15 minutes, nightly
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
import { SyncScheduler } from './jellyfin/schedule.js';
import { CatalogSync } from './jellyfin/sync.js';

export async function main(): Promise<FastifyInstance> {
  const config = loadConfig();
  const build = readBuildInfo().build;

  const db = openDatabase(config.paths.db);
  let app: FastifyInstance | null = null;
  try {
    const m = migrate(db, { backupDir: path.join(config.paths.data, 'backups') });

    const jf = new JellyfinClient({
      url: config.jellyfin.url,
      token: config.secrets.jellyfinToken,
      userId: config.jellyfin.userId,
      adminKey: config.secrets.jellyfinAdminKey,
      version: build,
    });

    app = buildApp({
      db,
      build,
      jellyfinUp: () => jf.ping(1500).then(() => true, () => false),
      syncRunning: () => sync.running !== null,
      nasHost: config.nasHost,
      grantSecret: config.secrets.grantSecret,
      logger: {
        level: config.logLevel,
        base: { svc: 'sa7-backend', build },
        timestamp: () => `,"time":"${new Date().toISOString()}"`,
        redact: ['req.headers.authorization', 'req.headers.cookie', 'headers.authorization', 'headers.cookie'],
      },
    });
    const log = app.log;
    for (const n of configNotices(config)) log.warn(n);
    if (m.backupFile) log.info({ file: m.backupFile }, 'database copied before migrating');
    log.info({ db: config.paths.db, version: m.current, applied: m.applied.map((x) => x.name) }, 'database ready');

    const sync = new CatalogSync(db, jf, { log: { info: (s) => log.info(s), warn: (s) => log.warn(s) } });
    const interrupted = sync.recoverInterrupted();
    if (interrupted) log.warn(`${interrupted} catalogue sync(s) were interrupted by the last stop`);
    const scheduler = new SyncScheduler(sync, db);

    app.addHook('onClose', async () => {
      scheduler.stop();
      db.close();
    });

    // 127.0.0.1 only: subscribers reach the backend through nginx, never directly (contract §1.2).
    await app.listen({ host: '127.0.0.1', port: config.port });
    log.info({ port: config.port }, `sa7-backend ${build} listening on 127.0.0.1:${config.port}`);
    scheduler.start();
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
