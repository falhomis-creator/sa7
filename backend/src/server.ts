// Sa7 backend entry point.
// T020 skeleton: starts Fastify on 127.0.0.1 with a minimal GET /api/health so the build,
// the service and nginx can be checked end to end. T021 adds config.ts (settings and secrets
// from .env, checked at start-up), T026 the full health check, logging, errors and routes.

import Fastify, { type FastifyInstance } from 'fastify';
import { pathToFileURL } from 'node:url';
import { readBuildInfo, type BuildInfo } from './buildInfo.js';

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
  const port = Number(process.env.SA7_PORT ?? 8787);
  const app = buildServer();
  // 127.0.0.1 only: subscribers reach the backend through nginx, never directly (plan, contract §1.2).
  await app.listen({ host: '127.0.0.1', port });
  process.stdout.write(`sa7-backend ${readBuildInfo().build} listening on 127.0.0.1:${port}\n`);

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
    process.stderr.write(`sa7-backend failed to start: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  });
}
