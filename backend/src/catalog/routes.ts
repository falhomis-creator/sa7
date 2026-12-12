// T045 — Browsing the catalogue (contract 3.2 to 3.7, FR-002, FR-004, FR-1602). SQLite only:
// browsing never waits for Jellyfin (plan R5).
//
//   GET /api/home                     one request for the whole home page (SC-001)
//   GET /api/sections                 active sections and the tabs that hold them
//   GET /api/sections/{id}/items      a section page by page, sorted, by genre
//   GET /api/titles/{id}              the title page
//   GET /api/titles?ids=a,b           cards for "continue watching" and favourites kept on the phone
//   GET /api/seasons/{id}/episodes    a season's episodes
//
// Every answer carries an ETag (contract 1.4): a phone that sends it back gets 304 without a body
// until a sync changes something, the owner edits sections, settings or corrections, a temporary
// hiding ends, or the hour turns ("new" badges).

import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { normalizeJellyfinId } from '../config.js';
import type { Db } from '../db/db.js';
import { YEAR_MIN, type TitleKind } from '../jellyfin/mapping.js';
import { clientKey } from '../lib/clientKey.js';
import { AppError } from '../lib/errors.js';
import { RateLimiter } from '../lib/rateLimit.js';
import { DOWNLOAD_COLUMNS, episodeAllows, onNas, titleAllows, type DownloadChoice, type DownloadLevels } from '../downloads/permission.js';
import { maintenanceError, type StreamPolicy } from '../stream/authorize.js';
import { BADGE_COLUMNS, FILE_INFO_COLUMNS, badges, episodeFileBadges, fileInfo, readNewDays, type BadgeRow, type Badges, type FileInfoRow } from './badges.js';
import { FolderBrowser } from './browse.js';
import { VISIBLE_JOINS, VISIBLE_SQL } from './visibility.js';

// ---- Shapes (contract 2) ----

export interface TitleCard {
  id: string;
  kind: TitleKind;
  name: string;
  year: number | null;
  /** ق-08: the newest year the title has something of (a series with a later part); the same as year otherwise. */
  latestYear: number | null;
  rating: number | null;
  sectionId: number;
  posterTag: string | null;
  badges: Badges;
  seasonCount: number | null;
  episodeCount: number | null;
}

export const CARD_COLUMNS = `t.id AS tid, t.jf_id, t.kind, t.name, t.year, t.latest_year, t.rating, t.section_id, t.poster_tag, t.season_count, t.episode_count, ${BADGE_COLUMNS}`;
export interface CardRow extends BadgeRow {
  tid: number;
  jf_id: string;
  kind: TitleKind;
  name: string;
  year: number | null;
  latest_year: number | null;
  rating: number | null;
  section_id: number;
  poster_tag: string | null;
  season_count: number;
  episode_count: number;
}

export function card(r: CardRow, nowS: number, newDays: number): TitleCard {
  const series = r.kind === 'series';
  return {
    id: r.jf_id,
    kind: r.kind,
    name: r.name,
    year: r.year,
    latestYear: r.latest_year,
    rating: r.rating,
    sectionId: r.section_id,
    posterTag: r.poster_tag,
    badges: badges(r, nowS, newDays),
    seasonCount: series ? r.season_count : null,
    episodeCount: series ? r.episode_count : null,
  };
}

// ---- The catalogue version behind the ETags ----

/**
 * Everything the answers depend on, read in one small query and kept 2 seconds. No new table: the
 * sync records what it changed, and the owner's edits stamp updated_at on their rows.
 * T109: the download permission of every level is part of it by its value (tabs have no updated_at,
 * and an exception removed and another added in the same second leave count and max as they were).
 * The download speed policy is not: nothing of it reaches the subscriber.
 */
export class CatalogVersion {
  private readonly db: Db;
  private readonly build: string;
  private readonly now: () => number;
  private value = '';
  private readAt = -Infinity;

  constructor(db: Db, build: string, now: () => number) {
    this.db = db;
    this.build = build;
    this.now = now;
  }

  get(): string {
    const ms = this.now();
    if (ms - this.readAt < 2000) return this.value;
    const nowS = Math.floor(ms / 1000);
    const r = this.db
      .prepare(
        `SELECT
           (SELECT coalesce(max(id), 0) FROM sync_runs WHERE items_changed > 0 OR items_removed > 0) AS sync,
           (SELECT coalesce(group_concat(id || ':' || items_seen), '') FROM sync_runs WHERE status = 'running') AS running,
           (SELECT coalesce(group_concat(v, ','), '') FROM (SELECT id || ':' || status || ':' || sort_order || ':' || coalesce(tab_id, '') || ':' || kind || ':' || home_row || ':'
              || coalesce(lang_badge, '') || ':' || coalesce(icon, '') || ':' || coalesce(display_name, '') || ':' || download || ':' || browse_folders || ':' || show_years || ':' || updated_at AS v FROM sections ORDER BY id)) AS sections,
           (SELECT coalesce(max(built_at), 0) || ':' || count(*) || ':' || coalesce(sum(id), 0) FROM catalog_folders) AS folders,
           (SELECT coalesce(max(updated_at), 0) || ':' || count(*) FROM title_overrides) AS overrides,
           (SELECT coalesce(min(hidden_until), 0) FROM title_overrides WHERE hidden_until > ?) AS unhide,
           (SELECT coalesce(group_concat(v, ','), '') FROM (SELECT key || '=' || value AS v FROM settings ORDER BY key)) AS settings,
           (SELECT coalesce(group_concat(v, ','), '') FROM (SELECT id || ':' || name || ':' || coalesce(icon, '') || ':' || sort_order || ':' || visible || ':' || download AS v FROM tabs ORDER BY id)) AS tabs,
           (SELECT coalesce(group_concat(v, ','), '') FROM (SELECT id || ':' || coalesce(label, '') || ':' || suggest AS v FROM genres ORDER BY id)) AS genres,
           (SELECT coalesce(group_concat(v, ','), '') FROM (SELECT title_jf_id || ':' || download AS v FROM title_overrides WHERE download <> 'inherit' ORDER BY title_jf_id)) AS title_downloads,
           (SELECT coalesce(group_concat(v, ','), '') FROM (SELECT episode_jf_id || ':' || download AS v FROM episode_overrides WHERE download <> 'inherit' ORDER BY episode_jf_id)) AS episode_downloads`,
      )
      .get(nowS) as Record<string, string | number>;
    this.value = [this.build, Math.floor(nowS / 3600), ...Object.values(r)].join('|');
    this.readAt = ms;
    return this.value;
  }
}

// ---- Requests ----

// ق-08: by year is by the newest year, so a series with a part of 2026 stands among the works of 2026
const SORTS = { added: 't.added_at', name: 't.sort_name', year: 't.latest_year', rating: 't.rating' } as const;
type SortKey = keyof typeof SORTS;
/** T119: ?yearFrom=&yearTo= (one year: both the same; a decade: 2010 and 2019). Either may be left out. */
export { YEAR_MIN };
export const YEAR_MAX = 2100;
function yearRange(q: Record<string, string | undefined>): { from: number | null; to: number | null } | null {
  const from = intIn(q.yearFrom, YEAR_MIN, YEAR_MAX);
  const to = intIn(q.yearTo, YEAR_MIN, YEAR_MAX);
  if (from === null && to === null) return null;
  if (from !== null && to !== null && from > to) throw new AppError('BAD_REQUEST');
  return { from, to };
}
/**
 * The conditions of a genre and a year range, after "WHERE ... ", over titles t.
 * ق-08: a title is of every year in title_years, so a series is found under the year of each part.
 */
function filterSql(genre: number | null, years: { from: number | null; to: number | null } | null): { sql: string; args: number[] } {
  let sql = '';
  const args: number[] = [];
  if (genre !== null) {
    sql += ' AND t.id IN (SELECT title_id FROM title_genres WHERE genre_id = ?)';
    args.push(genre);
  }
  if (years) {
    sql += ' AND t.id IN (SELECT title_id FROM title_years WHERE 1 = 1';
    if (years.from !== null) {
      sql += ' AND year >= ?';
      args.push(years.from);
    }
    if (years.to !== null) {
      sql += ' AND year <= ?';
      args.push(years.to);
    }
    sql += ')';
  }
  return { sql, args };
}
const intIn = (v: string | undefined, min: number, max: number): number | null => {
  if (v === undefined) return null;
  if (!/^\d{1,9}$/.test(v)) throw new AppError('BAD_REQUEST');
  const n = Number(v);
  if (n < min || n > max) throw new AppError('BAD_REQUEST');
  return n;
};

export interface CatalogDeps {
  db: Db;
  build: string;
  policy: () => StreamPolicy;
  /** Milliseconds; injected by the tests. */
  now?: () => number;
  /** contract 1.6: 300 a minute per address for the rest of /api/*. */
  limiter?: RateLimiter;
  /** NAS_HOST: only a file nginx reads from the NAS has a download button (T109, ش4). */
  nasHost: string;
}

export function catalogRoutes(app: FastifyInstance, d: CatalogDeps): void {
  const now = d.now ?? Date.now;
  const limiter = d.limiter ?? new RateLimiter(300, { now });
  const version = new CatalogVersion(d.db, d.build, now);
  const db = d.db;
  // T139 (ق-15): the tiles of each section, worked out once per version of the catalogue
  const browser = new FolderBrowser(db);
  /** ?f= of a section page: a folder of the section, when the section is browsed by folders (ق-15.9). */
  function folderRange(sectionId: number, raw: string | undefined, nowS: number): { id: number; lo: number; hi: number } | null {
    const f = intIn(raw, 1, 1e12);
    if (f === null) return null;
    const on = db.prepare('SELECT browse_folders FROM sections WHERE id = ?').get(sectionId) as { browse_folders: number } | undefined;
    return on?.browse_folders ? browser.range(sectionId, f, { key: version.get(), nowS }) : null;
  }
  const inRange = (r: { lo: number; hi: number } | null, sectionId: number): { sql: string; args: number[] } =>
    r ? { sql: ' AND t.catalog_folder_id IN (SELECT id FROM catalog_folders WHERE section_id = ? AND lo >= ? AND lo <= ?)', args: [sectionId, r.lo, r.hi] } : { sql: '', args: [] };

  /** Limits and maintenance, then the ETag: a 304 costs one small query, never the answer itself. */
  function guard(req: FastifyRequest, reply: FastifyReply): { done: true } | { done: false; nowS: number; newDays: number } {
    const lim = limiter.hit(clientKey(req));
    if (!lim.ok) {
      reply.header('Retry-After', String(lim.retryAfterS));
      throw new AppError('RATE_LIMITED');
    }
    if (d.policy().maintenance) throw maintenanceError(d.policy());
    const tag = `"${createHash('sha1').update(`${version.get()}|${req.url}`).digest('base64url').slice(0, 22)}"`;
    reply.header('ETag', tag).header('Cache-Control', 'no-cache');
    const sent = req.headers['if-none-match'];
    if (sent && sent.split(',').some((t) => t.trim().replace(/^W\//, '') === tag)) {
      void reply.code(304).send();
      return { done: true };
    }
    return { done: false, nowS: Math.floor(now() / 1000), newDays: readNewDays(db) };
  }

  const sectionName = 'coalesce(s.display_name, s.jf_name)';

  // 3.2 — the home page
  app.get('/api/home', async (req, reply) => {
    const g = guard(req, reply);
    if (g.done) return reply;
    const sections = db
      .prepare(`SELECT s.id, ${sectionName} AS name, s.kind FROM sections s WHERE s.status = 'active' AND s.home_row = 1 ORDER BY s.sort_order, s.id`)
      .all() as { id: number; name: string; kind: string }[];
    const latest = db.prepare(
      `SELECT ${CARD_COLUMNS} FROM titles t ${VISIBLE_JOINS} WHERE t.section_id = ? AND ${VISIBLE_SQL} ORDER BY t.added_at DESC, t.id DESC LIMIT 20`,
    );
    const rows = sections
      .map((s) => ({ section: s, items: (latest.all(s.id, g.nowS) as unknown as CardRow[]).map((r) => card(r, g.nowS, g.newDays)) }))
      .filter((r) => r.items.length > 0);
    // T113: the tabs, for the way into browsing at the top of the page (still one request, SC-001)
    const tabs = browseTabs().map(({ id, name, icon, sectionIds }) => ({ id, name, icon, sectionIds }));
    return reply.send({ announcements: [], matches: null, trending: null, suggestEnabled: true, tabs, rows });
  });

  /** T113: visible tabs with at least one active section, each with its sections in the owner's order. */
  function browseTabs(): { id: number; name: string; icon: string | null; sectionIds: number[] }[] {
    const active = db.prepare("SELECT id, tab_id FROM sections WHERE status = 'active' AND tab_id IS NOT NULL ORDER BY sort_order, id").all() as { id: number; tab_id: number }[];
    return (db.prepare('SELECT id, name, icon FROM tabs WHERE visible = 1 ORDER BY sort_order, id').all() as { id: number; name: string; icon: string | null }[])
      .map((t) => ({ ...t, sectionIds: active.filter((x) => x.tab_id === t.id).map((x) => x.id) }))
      .filter((t) => t.sectionIds.length > 0);
  }

  // 3.3 — sections and tabs
  app.get('/api/sections', async (req, reply) => {
    const g = guard(req, reply);
    if (g.done) return reply;
    const counts = new Map(
      (
        db.prepare(`SELECT t.section_id AS id, count(*) AS n FROM titles t ${VISIBLE_JOINS} WHERE ${VISIBLE_SQL} GROUP BY t.section_id`).all(g.nowS) as {
          id: number;
          n: number;
        }[]
      ).map((r) => [r.id, r.n]),
    );
    const sections = (
      db.prepare(`SELECT s.id, ${sectionName} AS name, s.icon, s.kind, s.tab_id FROM sections s WHERE s.status = 'active' ORDER BY s.sort_order, s.id`).all() as {
        id: number;
        name: string;
        icon: string | null;
        kind: string;
        tab_id: number | null;
      }[]
    ).map((s) => ({ id: s.id, name: s.name, icon: s.icon, kind: s.kind, tabId: s.tab_id, itemCount: counts.get(s.id) ?? 0 }));
    return reply.send({ tabs: browseTabs(), sections });
  });

  // 3.4 — one section, page by page
  app.get<{ Params: { id: string }; Querystring: Record<string, string | undefined> }>('/api/sections/:id/items', async (req, reply) => {
    const q = req.query;
    const sort = (q.sort ?? 'added') as SortKey;
    if (!(sort in SORTS)) throw new AppError('BAD_REQUEST');
    const order = q.order ?? (sort === 'name' ? 'asc' : 'desc');
    if (order !== 'asc' && order !== 'desc') throw new AppError('BAD_REQUEST');
    const genre = intIn(q.genre, 1, 1e9);
    const years = yearRange(q);
    const offset = intIn(q.offset, 0, 1e6) ?? 0;
    const limit = Math.min(intIn(q.limit, 1, 1e6) ?? 40, 100);
    const sectionId = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : null;

    const g = guard(req, reply);
    if (g.done) return reply;
    const section = sectionId === null ? undefined : (db
      .prepare(`SELECT s.id, ${sectionName} AS name, s.icon, s.kind FROM sections s WHERE s.id = ? AND s.status = 'active'`)
      .get(sectionId) as { id: number; name: string; icon: string | null; kind: string } | undefined);
    if (!section) throw new AppError('NOT_FOUND');
    // T113: the tab it is in, for the way back (null: in no visible tab)
    const tab = browseTabs().find((t) => t.sectionIds.includes(section.id));
    const sectionOut = { ...section, tab: tab ? { id: tab.id, name: tab.name, sectionCount: tab.sectionIds.length } : null };

    const f = filterSql(genre, years);
    // T139 (ق-15.4): in a folder, the works under it
    const range = folderRange(section.id, q.f, g.nowS);
    const r = inRange(range, section.id);
    const where = `t.section_id = ? AND ${VISIBLE_SQL}${f.sql}${r.sql}`;
    const args: (number | string)[] = [section.id, g.nowS, ...f.args, ...r.args];
    const total = (db.prepare(`SELECT count(*) AS n FROM titles t ${VISIBLE_JOINS} WHERE ${where}`).get(...args) as { n: number }).n;
    // Unknown years and ratings last whatever the order; the id keeps pages stable between requests.
    const dir = order === 'asc' ? 'ASC' : 'DESC';
    const items = (
      db
        .prepare(`SELECT ${CARD_COLUMNS} FROM titles t ${VISIBLE_JOINS} WHERE ${where} ORDER BY ${SORTS[sort]} ${dir} NULLS LAST, t.id ${dir} LIMIT ? OFFSET ?`)
        .all(...args, limit, offset) as unknown as CardRow[]
    ).map((r) => card(r, g.nowS, g.newDays));
    return reply.send({ section: sectionOut, folderId: range?.id ?? null, items, total, nextOffset: offset + items.length < total ? offset + items.length : null });
  });

  // T119 — what a section can be narrowed to: its genres and its years, each counted within the
  // other choice (a genre's count under the years chosen, a year's count under the genre chosen),
  // so a chip never leads to an empty page. Only visible titles; a genre with nothing left is not
  // listed, unless it is the one chosen.
  app.get<{ Params: { id: string }; Querystring: Record<string, string | undefined> }>('/api/sections/:id/filters', async (req, reply) => {
    const genre = intIn(req.query.genre, 1, 1e9);
    const years = yearRange(req.query);
    const sectionId = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : null;
    const g = guard(req, reply);
    if (g.done) return reply;
    const ok = sectionId !== null && db.prepare("SELECT 1 FROM sections WHERE id = ? AND status = 'active'").get(sectionId);
    if (!ok) throw new AppError('NOT_FOUND');
    // T139 (ق-15.4): counted within the folder open
    const r = inRange(folderRange(sectionId, req.query.f, g.nowS), sectionId);
    const inYears = filterSql(null, years);
    inYears.sql += r.sql;
    inYears.args.push(...r.args);
    const genres = db
      .prepare(
        `SELECT gn.id, coalesce(gn.label, gn.name) AS label, count(*) AS n FROM titles t ${VISIBLE_JOINS}
         JOIN title_genres tg ON tg.title_id = t.id JOIN genres gn ON gn.id = tg.genre_id
         WHERE t.section_id = ? AND ${VISIBLE_SQL}${inYears.sql} GROUP BY gn.id ORDER BY n DESC, label`,
      )
      .all(sectionId, g.nowS, ...inYears.args) as { id: number; label: string; n: number }[];
    if (genre !== null && !genres.some((x) => x.id === genre)) {
      const chosen = db.prepare('SELECT id, coalesce(label, name) AS label FROM genres WHERE id = ?').get(genre) as { id: number; label: string } | undefined;
      if (chosen) genres.push({ ...chosen, n: 0 });
    }
    const inGenre = filterSql(genre, null);
    inGenre.sql += r.sql;
    inGenre.args.push(...r.args);
    // ق-08: a series counts under each of its years, and once in a decade it has several years in
    const yearsFrom = `FROM title_years ty JOIN titles t ON t.id = ty.title_id ${VISIBLE_JOINS} WHERE t.section_id = ? AND ${VISIBLE_SQL}${inGenre.sql}`;
    const yearRows = db.prepare(`SELECT ty.year, count(*) AS n ${yearsFrom} GROUP BY ty.year ORDER BY ty.year DESC`).all(sectionId, g.nowS, ...inGenre.args) as { year: number; n: number }[];
    const decadeRows = db
      .prepare(`SELECT ty.year / 10 * 10 AS decade, count(DISTINCT t.id) AS n ${yearsFrom} GROUP BY decade ORDER BY decade DESC`)
      .all(sectionId, g.nowS, ...inGenre.args) as { decade: number; n: number }[];
    return reply.send({
      genres: genres.map((x) => ({ id: x.id, label: x.label, count: x.n })),
      years: yearRows.map((y) => ({ year: y.year, count: y.n })),
      decades: decadeRows.map((x) => ({ from: x.decade, count: x.n })),
    });
  });

  // T139 (ق-15, contract 3.4) — the folders of a section, one level: the folder open, the way to it, its tiles
  app.get<{ Params: { id: string }; Querystring: Record<string, string | undefined> }>('/api/sections/:id/folders', async (req, reply) => {
    const f = intIn(req.query.f, 1, 1e12);
    const sectionId = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : null;
    const g = guard(req, reply);
    if (g.done) return reply;
    const s = sectionId === null ? undefined : (db.prepare("SELECT browse_folders, show_years FROM sections WHERE id = ? AND status = 'active'").get(sectionId) as { browse_folders: number; show_years: number } | undefined);
    if (!s || sectionId === null) throw new AppError('NOT_FOUND');
    if (!s.browse_folders) return reply.send({ browse: false, folder: null, crumbs: [], folders: [] });
    return reply.send({ browse: true, ...browser.level(sectionId, f, { key: version.get(), nowS: g.nowS, showYears: s.show_years === 1 }) });
  });

  // 3.6 — several cards at once (registered before 3.5 is irrelevant: different paths)
  app.get<{ Querystring: { ids?: string } }>('/api/titles', async (req, reply) => {
    const raw = (req.query.ids ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (raw.length > 60) throw new AppError('BAD_REQUEST');
    const g = guard(req, reply);
    if (g.done) return reply;
    const ids = raw.map((r) => ({ raw: r, id: normalizeJellyfinId(r) }));
    const valid = [...new Set(ids.map((x) => x.id).filter((x): x is string => x !== null))];
    const marks = valid.map(() => '?').join(',');
    const titles = new Map<string, CardRow>();
    const episodeTitle = new Map<string, string>();
    if (valid.length) {
      for (const r of db.prepare(`SELECT ${CARD_COLUMNS} FROM titles t ${VISIBLE_JOINS} WHERE t.jf_id IN (${marks}) AND ${VISIBLE_SQL}`).all(...valid, g.nowS) as unknown as CardRow[])
        titles.set(r.jf_id, r);
      const eps = db
        .prepare(`SELECT e.jf_id AS ep, ${CARD_COLUMNS} FROM episodes e JOIN titles t ON t.id = e.title_id ${VISIBLE_JOINS} WHERE e.jf_id IN (${marks}) AND ${VISIBLE_SQL}`)
        .all(...valid, g.nowS) as unknown as (CardRow & { ep: string })[];
      for (const r of eps) {
        episodeTitle.set(r.ep, r.jf_id);
        titles.set(r.jf_id, r);
      }
    }
    const items: TitleCard[] = [];
    const seen = new Set<string>();
    const missing: string[] = [];
    for (const x of ids) {
      const tid = x.id === null ? undefined : titles.has(x.id) ? x.id : episodeTitle.get(x.id);
      if (!tid) {
        missing.push(x.raw);
        continue;
      }
      if (seen.has(tid)) continue;
      seen.add(tid);
      items.push(card(titles.get(tid) as CardRow, g.nowS, g.newDays));
    }
    return reply.send({ items, missing });
  });

  // 3.5 — the title page
  app.get<{ Params: { id: string } }>('/api/titles/:id', async (req, reply) => {
    const g = guard(req, reply);
    if (g.done) return reply;
    const id = normalizeJellyfinId(req.params.id);
    const r = id
      ? (db
          .prepare(
            `SELECT ${CARD_COLUMNS}, t.original_title, t.overview, t.runtime_s, t.official_rating, t.premiere_date, t.backdrop_tag, t.album, t.artist,
                    ${sectionName} AS section_name, ${DOWNLOAD_COLUMNS}
             FROM titles t ${VISIBLE_JOINS} WHERE t.jf_id = ? AND ${VISIBLE_SQL}`,
          )
          .get(id, g.nowS) as
          | (CardRow & DownloadLevels & {
              original_title: string | null; overview: string | null; runtime_s: number | null; official_rating: string | null;
              premiere_date: string | null; backdrop_tag: string | null; album: string | null; artist: string | null; section_name: string;
            })
          | undefined)
      : undefined;
    if (!r) throw new AppError('NOT_FOUND');
    const policy = d.policy();
    const genres = db
      .prepare('SELECT g.id, coalesce(g.label, g.name) AS label FROM title_genres tg JOIN genres g ON g.id = tg.genre_id WHERE tg.title_id = ? ORDER BY label')
      .all(r.tid) as { id: number; label: string }[];
    const series = r.kind === 'series';
    const files = series
      ? []
      : (db.prepare(`SELECT ${FILE_INFO_COLUMNS} FROM media_files WHERE title_id = ? AND episode_id IS NULL ORDER BY version_index`).all(r.tid) as unknown as FileInfoRow[]).map(
          (f) => fileInfo(f, policy.rate),
        );
    // T109: the button of the film, clip or audio file (its first version, the one a download gives).
    // A series has none: each episode has its own (contract 2).
    const download =
      !series &&
      titleAllows(r) &&
      onNas((db.prepare('SELECT nas_path FROM media_files WHERE title_id = ? AND episode_id IS NULL ORDER BY version_index LIMIT 1').get(r.tid) as { nas_path: string | null } | undefined)?.nas_path ?? null, d.nasHost);
    const seasons = series
      ? (
          db.prepare('SELECT jf_id, name, number, episode_count, poster_tag FROM seasons WHERE title_id = ? ORDER BY number IS NULL, number, id').all(r.tid) as {
            jf_id: string; name: string; number: number | null; episode_count: number; poster_tag: string | null;
          }[]
        ).map((s) => ({ id: s.jf_id, name: s.name, number: s.number, episodeCount: s.episode_count, posterTag: s.poster_tag }))
      : [];
    return reply.send({
      ...card(r, g.nowS, g.newDays),
      originalTitle: r.original_title,
      overview: r.overview,
      genres,
      runtimeS: r.runtime_s,
      officialRating: r.official_rating,
      premiereDate: r.premiere_date,
      backdropTag: r.backdrop_tag,
      section: { id: r.section_id, name: r.section_name },
      files,
      seasons,
      album: r.album,
      artist: r.artist,
      download,
    });
  });

  // 3.7 — a season's episodes
  app.get<{ Params: { id: string } }>('/api/seasons/:id/episodes', async (req, reply) => {
    const g = guard(req, reply);
    if (g.done) return reply;
    const id = normalizeJellyfinId(req.params.id);
    const season = id
      ? (db
          .prepare(
            `SELECT se.id AS sid, se.jf_id, se.name, se.number, se.episode_count, se.poster_tag, t.jf_id AS title_jf, ${DOWNLOAD_COLUMNS}
             FROM seasons se JOIN titles t ON t.id = se.title_id ${VISIBLE_JOINS} WHERE se.jf_id = ? AND ${VISIBLE_SQL}`,
          )
          .get(id, g.nowS) as
          | ({ sid: number; jf_id: string; name: string; number: number | null; episode_count: number; poster_tag: string | null; title_jf: string } & DownloadLevels)
          | undefined)
      : undefined;
    if (!season) throw new AppError('NOT_FOUND');
    const rate = d.policy().rate;
    const eps = db
      .prepare(
        `SELECT e.id, e.jf_id, e.season_no, e.number, e.number_end, e.name, e.overview, e.runtime_s, e.image_tag, COALESCE(eo.download, 'inherit') AS dl_episode
         FROM episodes e LEFT JOIN episode_overrides eo ON eo.episode_jf_id = e.jf_id WHERE e.season_id = ? ORDER BY e.sort_key, e.id`,
      )
      .all(season.sid) as {
      id: number; jf_id: string; season_no: number | null; number: number | null; number_end: number | null;
      name: string; overview: string | null; runtime_s: number | null; image_tag: string | null; dl_episode: DownloadChoice;
    }[];
    // The first version of each episode, in one query.
    const firsts = new Map<number, { quality: string | null; compat: string; bitrate: number | null; nas_path: string | null }>();
    for (const f of db
      .prepare('SELECT episode_id, quality, compat, bitrate, nas_path FROM media_files WHERE episode_id IN (SELECT id FROM episodes WHERE season_id = ?) ORDER BY version_index DESC')
      .all(season.sid) as { episode_id: number; quality: string | null; compat: string; bitrate: number | null; nas_path: string | null }[])
      firsts.set(f.episode_id, f);
    return reply.send({
      season: { id: season.jf_id, name: season.name, number: season.number, episodeCount: season.episode_count, posterTag: season.poster_tag },
      titleId: season.title_jf,
      items: eps.map((e) => ({
        id: e.jf_id,
        titleId: season.title_jf,
        seasonId: season.jf_id,
        seasonNumber: e.season_no,
        number: e.number,
        numberEnd: e.number_end,
        name: e.name,
        overview: e.overview,
        runtimeS: e.runtime_s,
        imageTag: e.image_tag,
        ...episodeFileBadges(firsts.get(e.id), rate),
        // T109: this episode's button: its own setting, else its series'; and its first file on the NAS
        download: episodeAllows(season, e.dl_episode) && onNas(firsts.get(e.id)?.nas_path ?? null, d.nasHost),
      })),
    });
  });
}
