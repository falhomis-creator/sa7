// T107 — "اقترح لي سهرة" (FR-901, FR-902; contract 3.12).
//
// A subscriber picks a genre, a section or nothing, and gets one work he has not been offered lately.
// What may be offered: a work he can see that is either
//   rated      rating >= suggest.min_rating (7 unless the owner changed it)
//   picked     in the owner's picks and on (T106), with or without a rating
//   trending   in the "most watched today" row as it is now (T105), with or without a rating
// The last two are "recommended": the local and Yemeni works with no rating come in only through
// them, and they are few next to the rated ones. So, the owner's choice: while a recommended work
// of the choice is left, one suggestion in three comes from them, the rest from the rated; when
// either runs out, the other. Within each, every work has the same chance.
// The phone sends what it was offered lately (exclude, 50 at most, the newest first); when nothing
// of the choice is left, it starts again with all of it but the work just shown, rather than nothing.
// GET /api/suggest/options lists the genres the owner leaves in the suggestion and the active
// sections, each with how many works it holds. Both answers are computed on every request.

import type { FastifyInstance } from 'fastify';
import { readNewDays } from '../catalog/badges.js';
import { card, CARD_COLUMNS, type CardRow, type TitleCard } from '../catalog/routes.js';
import { VISIBLE_JOINS, VISIBLE_SQL } from '../catalog/visibility.js';
import { normalizeJellyfinId } from '../config.js';
import type { Db } from '../db/db.js';
import { clientKey } from '../lib/clientKey.js';
import { AppError } from '../lib/errors.js';
import { RateLimiter } from '../lib/rateLimit.js';
import { isNumIn, readSetting } from '../settings/read.js';
import { maintenanceError, type StreamPolicy } from '../stream/authorize.js';
import { trending } from './trending.js';

/** What the phone remembers it was offered. */
export const EXCLUDE_MAX = 50;
/** The share of the recommended (picks and trending) while any of the choice is left. */
export const RECOMMENDED_SHARE = 1 / 3;

export type Because = 'pick' | 'trending' | 'rating';
export interface SuggestItem extends TitleCard {
  because: Because;
  /** The owner's line for a pick (decision kh1). */
  note: string | null;
}
export type Choice = { genre: number } | { section: number } | null;

export const minRating = (db: Db): number => readSetting(db, 'suggest.min_rating', 7, isNumIn(0, 10));

/** The recommended works now: the picks that are on (with their note), then the trending row. */
function recommended(db: Db, nowS: number): Map<string, { because: Because; note: string | null }> {
  const out = new Map<string, { because: Because; note: string | null }>();
  for (const p of db.prepare('SELECT title_jf_id, note FROM picks WHERE active = 1').all() as { title_jf_id: string; note: string | null }[])
    out.set(p.title_jf_id, { because: 'pick', note: p.note });
  for (const t of trending(db, nowS)) if (!out.has(t.id)) out.set(t.id, { because: 'trending', note: null });
  return out;
}

/** The condition every work offered meets; parameters: now, min rating, the recommended ids (JSON). */
const IN_POOL = `${VISIBLE_SQL} AND (t.rating >= ? OR t.jf_id IN (SELECT value FROM json_each(?)))`;

/** Every work of the choice that may be offered, as cards. */
function pool(db: Db, choice: Choice, nowS: number, rec: Map<string, unknown>): CardRow[] {
  const args: (string | number)[] = [];
  let join = '';
  let where = '';
  if (choice && 'genre' in choice) {
    join = 'JOIN title_genres tg ON tg.title_id = t.id JOIN genres gn ON gn.id = tg.genre_id AND gn.suggest = 1';
    where = ' AND tg.genre_id = ?';
  } else if (choice) {
    where = ' AND t.section_id = ?';
  }
  if (choice) args.push('genre' in choice ? choice.genre : choice.section);
  return db
    .prepare(`SELECT ${CARD_COLUMNS} FROM titles t ${VISIBLE_JOINS} ${join} WHERE ${IN_POOL}${where} ORDER BY t.id`)
    .all(nowS, minRating(db), JSON.stringify([...rec.keys()]), ...args) as unknown as CardRow[];
}

const pickOne = <T>(xs: T[], random: () => number): T => xs[Math.min(xs.length - 1, Math.floor(random() * xs.length))] as T;

export function suggest(db: Db, choice: Choice, exclude: Set<string>, nowS: number, random: () => number = Math.random): { item: SuggestItem | null; poolSize: number } {
  const rec = recommended(db, nowS);
  const all = pool(db, choice, nowS, rec);
  if (all.length === 0) return { item: null, poolSize: 0 };
  let left = all.filter((r) => !exclude.has(r.jf_id));
  if (left.length === 0) {
    // everything of the choice was offered lately: again from the start, but not the one on the screen
    // (the phone sends the newest first) unless it is all there is
    const last = exclude.values().next().value;
    left = all.length > 1 ? all.filter((r) => r.jf_id !== last) : all;
  }
  const fromRec = left.filter((r) => rec.has(r.jf_id));
  const rated = left.filter((r) => !rec.has(r.jf_id));
  const useRec = fromRec.length > 0 && (rated.length === 0 || random() < RECOMMENDED_SHARE);
  const row = pickOne(useRec ? fromRec : rated, random);
  const why = rec.get(row.jf_id) ?? { because: 'rating' as const, note: null };
  return { item: { ...card(row, nowS, readNewDays(db)), because: why.because, note: why.note }, poolSize: all.length };
}

export interface SuggestOptions {
  total: number;
  genres: { id: number; label: string; count: number }[];
  sections: { id: number; name: string; count: number }[];
}

export function suggestOptions(db: Db, nowS: number): SuggestOptions {
  const rec = JSON.stringify([...recommended(db, nowS).keys()]);
  const args = [nowS, minRating(db), rec];
  const total = (db.prepare(`SELECT count(*) AS n FROM titles t ${VISIBLE_JOINS} WHERE ${IN_POOL}`).get(...args) as { n: number }).n;
  const genres = db
    .prepare(
      `SELECT gn.id, coalesce(gn.label, gn.name) AS label, count(*) AS count FROM titles t ${VISIBLE_JOINS}
       JOIN title_genres tg ON tg.title_id = t.id JOIN genres gn ON gn.id = tg.genre_id
       WHERE ${IN_POOL} AND gn.suggest = 1 GROUP BY gn.id ORDER BY count DESC, label`,
    )
    .all(...args) as { id: number; label: string; count: number }[];
  const sections = db
    .prepare(
      `SELECT s.id, coalesce(s.display_name, s.jf_name) AS name, count(*) AS count FROM titles t ${VISIBLE_JOINS}
       WHERE ${IN_POOL} GROUP BY s.id ORDER BY s.sort_order, s.id`,
    )
    .all(...args) as { id: number; name: string; count: number }[];
  return { total: Number(total), genres: genres.map((g) => ({ ...g, count: Number(g.count) })), sections: sections.map((x) => ({ ...x, count: Number(x.count) })) };
}

// ---- the routes ----

const ID = /^\d{1,9}$/;

/** ?genre= or ?section= or neither; both, or one that is not a number, is refused. */
export function choiceOf(q: Record<string, string | undefined>): Choice {
  const has = (v: string | undefined) => v !== undefined && v !== '';
  if (has(q.genre) && has(q.section)) throw new AppError('VALIDATION', { details: { genre: 'genre or section, not both' } });
  for (const k of ['genre', 'section'] as const) {
    const v = q[k];
    if (!has(v)) continue;
    if (!ID.test(v as string)) throw new AppError('VALIDATION', { details: { [k]: 'a number' } });
    return k === 'genre' ? { genre: Number(v) } : { section: Number(v) };
  }
  return null;
}

/** ?exclude=a,b,c: the valid ids among the first EXCLUDE_MAX; the rest is ignored. */
export function excludeOf(v: string | undefined): Set<string> {
  const out = new Set<string>();
  for (const raw of (v ?? '').split(',').slice(0, EXCLUDE_MAX)) {
    const id = normalizeJellyfinId(raw.trim());
    if (id) out.add(id);
  }
  return out;
}

export interface SuggestDeps {
  db: Db;
  policy: () => StreamPolicy;
  now?: () => number;
  /** Injected by the tests. */
  random?: () => number;
  limiter?: RateLimiter;
}

export function suggestRoutes(app: FastifyInstance, d: SuggestDeps): void {
  const now = d.now ?? Date.now;
  const limiter = d.limiter ?? new RateLimiter(300, { now });
  const gate = (req: Parameters<typeof clientKey>[0], reply: { header: (k: string, v: string) => unknown }) => {
    const lim = limiter.hit(clientKey(req));
    if (!lim.ok) {
      reply.header('Retry-After', String(lim.retryAfterS));
      throw new AppError('RATE_LIMITED');
    }
    const p = d.policy();
    if (p.maintenance) throw maintenanceError(p);
  };
  app.get('/api/suggest/options', async (req, reply) => {
    gate(req, reply);
    return suggestOptions(d.db, Math.floor(now() / 1000));
  });
  app.get<{ Querystring: Record<string, string | undefined> }>('/api/suggest', async (req, reply) => {
    gate(req, reply);
    const choice = choiceOf(req.query);
    return suggest(d.db, choice, excludeOf(req.query.exclude), Math.floor(now() / 1000), d.random);
  });
}
