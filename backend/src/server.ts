// Sa7 backend entry point.
// Starts Fastify on 127.0.0.1 with a minimal GET /api/health so the build, the service and nginx
// can be checked end to end. Settings and secrets come from config.ts (T021): the backend refuses
// to start if one is missing. T026 adds the full health check, logging, errors and routes.

import Fastify, { type FastifyInstance } from 'fastify';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readBuildInfo, type BuildInfo } from './buildInfo.js';
import { ConfigError, configNotices, loadConfig } from './config.js';
import { openDatabase } from './db/db.js';
import { migrate } from './db/migrate.js';

export function buildServer(info: BuildInfo = readBuildInfo()): FastifyInstance {
  const app = Fastify({ logger: false });

  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Sa7-Build', info.build);
  });

  app.get('/api/health', async () => ({
    status: 'ok',
    build: info.build,
    time: new Date().toISOString(),
  }));

  return app;
}

async function main(): Promise<void> {
  const config = loadConfig();
  for (const n of configNotices(config)) process.stdout.write(`notice: ${n}\n`);

  // Bring the database up to date before taking requests (deploy.ps1 normally did it already).
  const db = openDatabase(config.paths.db);
  const m = migrate(db, { backupDir: path.join(config.paths.data, 'backups') });
  if (m.backupFile) process.stdout.write(`database backup: ${m.backupFile}\n`);
  process.stdout.write(`database ${config.paths.db} at version ${m.current}${m.applied.length ? ` (${m.applied.length} applied)` : ''}\n`);

  const app = buildServer();
  app.addHook('onClose', async () => db.close());
  // 127.0.0.1 only: subscribers reach the backend through nginx, never directly (plan, contract §1.2).
  await app.listen({ host: '127.0.0.1', port: config.port });
  process.stdout.write(`sa7-backend ${readBuildInfo().build} listening on 127.0.0.1:${config.port}\n`);

  const stop = (): void => {
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

const isEntry = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntry) {
  main().catch((err: unknown) => {
    // ConfigError lists variable names only, never values.
    const msg = err instanceof ConfigError || err instanceof Error ? err.message : String(err);
    process.stderr.write(`sa7-backend failed to start: ${msg}\n`);
    process.exit(1);
  });
}
