// T100 — GET /api/matches/today (contract 3.12; FR-401, FR-402). From the database only: the
// answer is the same with or without the server's internet, and no phone waits on football-data.
// The admin routes (competitions, dictionary, rules, manual matches, refresh) are T101.

import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/db.js';
import { clientKey } from '../lib/clientKey.js';
import { AppError } from '../lib/errors.js';
import { RateLimiter } from '../lib/rateLimit.js';
import { maintenanceError, type StreamPolicy } from '../stream/authorize.js';
import { matchesToday } from './store.js';

export interface MatchRouteDeps {
  db: Db;
  policy: () => StreamPolicy;
  /** The providers that fetch on this server ('football-data' when FOOTBALL_DATA_TOKEN is set). */
  providers: readonly string[];
  now?: () => number;
  /** contract 1.6: 300 a minute per address, as the rest of /api/*. */
  limiter?: RateLimiter;
}

export function matchRoutes(app: FastifyInstance, d: MatchRouteDeps): void {
  const now = d.now ?? Date.now;
  const limiter = d.limiter ?? new RateLimiter(300, { now });

  app.get('/api/matches/today', async (req, reply) => {
    const lim = limiter.hit(clientKey(req));
    if (!lim.ok) {
      reply.header('Retry-After', String(lim.retryAfterS));
      throw new AppError('RATE_LIMITED');
    }
    if (d.policy().maintenance) throw maintenanceError(d.policy());
    return matchesToday(d.db, Math.floor(now() / 1000), d.providers);
  });
}
