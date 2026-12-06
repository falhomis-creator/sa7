// T046 — GET /api/search?q=... (contract 3.8, FR-003, SC-010: results in under half a second, and
// the ways Arabic is written do not matter).
//
// The work is in db/normalize.ts (T023): the same normalisation on the stored text and on what the
// subscriber types, a light stem for each word, and matchQuery() that turns the input into an FTS5
// expression no syntax can get through. Here:
//   - only titles the subscriber may see (catalog/visibility.ts)
//   - ranking: the name exactly as typed first, then names that start with it (search_text begins
//     with the name's words), then FTS5's bm25, then the newest. The database orders the best
//     candidates (up to 200); the exact name, which needs the normalised name, is put first here.
//   - one letter searches by prefix only (no stem for so short a word)
//   - 120 a minute per address, 503 in maintenance, never cached (contract 1.4, 1.6)

import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/db.js';
import { MAX_QUERY_CHARS, matchQuery, normalize, stem, words } from '../db/normalize.js';
import { clientKey } from '../lib/clientKey.js';
import { AppError } from '../lib/errors.js';
import { RateLimiter } from '../lib/rateLimit.js';
import { maintenanceError, type StreamPolicy } from '../stream/authorize.js';
import { BADGE_COLUMNS, badges, readNewDays, type BadgeRow } from './badges.js';
import type { TitleCard } from './routes.js';
import { VISIBLE_JOINS, VISIBLE_SQL } from './visibility.js';

/** How many of the best matches the database hands over for the final ordering. */
const CANDIDATES = 200;

export interface SearchDeps {
  db: Db;
  policy: () => StreamPolicy;
  now?: () => number;
  /** contract 1.6: 120 a minute per address. */
  limiter?: RateLimiter;
}

/** The normalised text that is searched, as the answer shows it back. */
export function searchedText(q: string | undefined): string {
  return words((q ?? '').slice(0, MAX_QUERY_CHARS * 2))
    .join(' ')
    .slice(0, MAX_QUERY_CHARS)
    .trim();
}

/** "الرسالة الأخيرة" -> "رسال اخير": the words by their stems, for comparing names. */
const stemmed = (text: string): string => words(text).map((w) => stem(w) ?? w).join(' ');

interface Row extends BadgeRow {
  jf_id: string;
  kind: TitleCard['kind'];
  name: string;
  year: number | null;
  latest_year: number | null;
  rating: number | null;
  section_id: number;
  poster_tag: string | null;
  season_count: number;
  episode_count: number;
}

export function searchRoutes(app: FastifyInstance, d: SearchDeps): void {
  const now = d.now ?? Date.now;
  const limiter = d.limiter ?? new RateLimiter(120, { now });

  app.get<{ Querystring: { q?: string; limit?: string } }>('/api/search', async (req, reply) => {
    const lim = limiter.hit(clientKey(req));
    if (!lim.ok) {
      reply.header('Retry-After', String(lim.retryAfterS));
      throw new AppError('RATE_LIMITED');
    }
    if (d.policy().maintenance) throw maintenanceError(d.policy());
    const rawLimit = req.query.limit;
    if (rawLimit !== undefined && !/^\d{1,2}$/.test(rawLimit)) throw new AppError('BAD_REQUEST');
    const limit = rawLimit === undefined ? 24 : Number(rawLimit);
    if (limit < 1 || limit > 50) throw new AppError('BAD_REQUEST');

    const t0 = performance.now();
    const q = searchedText(req.query.q);
    const match = matchQuery(q);
    if (!match) return reply.send({ q, items: [], total: 0, tookMs: 0 });

    const nowS = Math.floor(now() / 1000);
    const from = `FROM titles_fts JOIN titles t ON t.id = titles_fts.rowid ${VISIBLE_JOINS} WHERE titles_fts MATCH ? AND ${VISIBLE_SQL}`;
    const total = (d.db.prepare(`SELECT count(*) AS n ${from}`).get(match, nowS) as { n: number }).n;
    const candidates = d.db
      .prepare(
        `SELECT t.jf_id, t.kind, t.name, t.year, t.latest_year, t.rating, t.section_id, t.poster_tag, t.season_count, t.episode_count, ${BADGE_COLUMNS}
         ${from}
         ORDER BY (t.search_text = ? OR t.search_text LIKE ? || ' %') DESC, (t.search_text LIKE ? || '%') DESC,
                  bm25(titles_fts), t.added_at DESC, t.id
         LIMIT ?`,
      )
      .all(match, nowS, q, q, q, Math.max(limit, CANDIDATES)) as unknown as Row[];
    // Stable: the name exactly as typed first, then the same name by stems ("رسالة" for
    // "الرسالة"); everything else keeps the database order.
    const qStems = stemmed(q);
    const tier = (r: Row): number => (normalize(r.name) === q ? 0 : stemmed(r.name) === qStems ? 1 : 2);
    const rows = candidates
      .map((r, i) => ({ r, i, k: tier(r) }))
      .sort((a, b) => a.k - b.k || a.i - b.i)
      .slice(0, limit)
      .map((x) => x.r);
    const newDays = readNewDays(d.db);
    const items: TitleCard[] = rows.map((r) => ({
      id: r.jf_id,
      kind: r.kind,
      name: r.name,
      year: r.year,
      latestYear: r.latest_year,
      rating: r.rating,
      sectionId: r.section_id,
      posterTag: r.poster_tag,
      badges: badges(r, nowS, newDays),
      seasonCount: r.kind === 'series' ? r.season_count : null,
      episodeCount: r.kind === 'series' ? r.episode_count : null,
    }));
    return reply.send({ q, items, total, tookMs: Math.round(performance.now() - t0) });
  });
}
