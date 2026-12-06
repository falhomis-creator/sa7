// Decision ق-09 (T127) — "المحتوى الراكد وتوفير المساحة" in /admin (contract 6.10; data-model.md "011_stale").
//
//   GET  /api/admin/stale              the titles nobody watches, the largest first: the room each
//                                      takes on the NAS, its viewings, its path to copy, and the
//                                      room all that match would free
//   GET  /api/admin/stale/duplicates   the works that are on the NAS more than once
//   GET  /api/admin/stale/sizes        the measuring of sizes: running now, the last run, how many
//                                      titles are measured
//   POST /api/admin/stale/sizes        "تحديث الأحجام" -> 202 { runId }; 409 while one runs
//
// Read-only: nothing here deletes or moves anything, on the NAS or in Jellyfin. The owner copies a
// path and decides for himself.
//
// "Watched" is what the portal counted (title_views): Jellyfin counts nothing for the portal's
// account, and the portal has counted only since viewsSince, which every answer carries.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import { normalize } from '../db/normalize.js';
import { AppError } from '../lib/errors.js';
import { SIZED_KINDS, type SizeMeter, type SizeState, type UnitKind } from '../nas/sizes.js';
import { SHARE_NAME } from '../stream/accel.js';

export interface StaleDeps {
  db: Db;
  /** Absent in a backend run without the NAS (tests of other routes): the page shows what is there. */
  meter?: SizeMeter;
  /** Milliseconds; injected by the tests. */
  now?: () => number;
}

const DAY = 86_400;
export const DEFAULT_DAYS = 90;
export const DEFAULT_GRACE = 30;
export const MAX_DAYS = 3650;
export const PAGE_MAX = 200;
export const GROUPS_MAX = 300;

const iso = (s: number | null) => (s === null ? null : new Date(Number(s) * 1000).toISOString());
const int = (min: number, max: number) => z.string().regex(/^\d{1,9}$/).transform(Number).pipe(z.number().int().min(min).max(max));

const SORTS = {
  size: 'z.bytes',
  // never watched is the stalest of all: no date sorts before every date, so it comes first when the oldest do
  last: 'v.last_at',
  added: 't.added_at',
  views: 'coalesce(v.views, 0)',
  name: 't.sort_name',
} as const;

const listQuery = z
  .object({
    section: int(1, 1e9).optional(),
    share: z.string().regex(SHARE_NAME).max(60).optional(),
    /** stale: never watched, or not since `days`; never; older: watched, but not since `days`; all: every title. */
    state: z.enum(['stale', 'never', 'older', 'all']).optional(),
    days: int(1, MAX_DAYS).optional(),
    /** Titles added in the last `grace` days are left out; 0 turns that off. */
    grace: int(0, MAX_DAYS).optional(),
    sort: z.enum(['size', 'last', 'added', 'views', 'name']).optional(),
    order: z.enum(['asc', 'desc']).optional(),
    offset: int(0, 1e6).optional(),
    limit: int(1, 1e6).optional(),
  })
  .strict();

const dupQuery = z.object({ section: int(1, 1e9).optional(), share: z.string().regex(SHARE_NAME).max(60).optional() }).strict();

interface Row {
  jf_id: string;
  name: string;
  kind: string;
  year: number | null;
  latest_year: number | null;
  added_at: number;
  season_count: number;
  episode_count: number;
  section_id: number;
  section: string;
  section_status: string;
  unit: UnitKind;
  path: string;
  share: string;
  bytes: number;
  files: number;
  state: SizeState;
  measured_at: number | null;
  views: number | null;
  last_at: number | null;
}

const COLUMNS = `t.jf_id, t.name, t.kind, t.year, t.latest_year, t.added_at, t.season_count, t.episode_count,
  s.id AS section_id, coalesce(s.display_name, s.jf_name) AS section, s.status AS section_status,
  z.unit, z.path, z.share, z.bytes, z.files, z.state, z.measured_at, v.views, v.last_at`;
const FROM = `FROM title_sizes z JOIN titles t ON t.id = z.title_id JOIN sections s ON s.id = t.section_id
  LEFT JOIN title_views v ON v.title_jf_id = t.jf_id`;

const shape = (r: Row) => ({
  id: r.jf_id,
  name: r.name,
  kind: r.kind,
  year: r.year === null ? null : Number(r.year),
  latestYear: r.latest_year === null ? null : Number(r.latest_year),
  section: { id: Number(r.section_id), name: r.section, status: r.section_status },
  seasonCount: r.kind === 'series' ? Number(r.season_count) : null,
  episodeCount: r.kind === 'series' ? Number(r.episode_count) : null,
  unit: r.unit,
  path: r.path,
  share: r.share,
  bytes: Number(r.bytes),
  files: Number(r.files),
  sizeState: r.state,
  measuredAt: iso(r.measured_at),
  views: Number(r.views ?? 0),
  lastViewAt: iso(r.last_at),
  addedAt: iso(r.added_at),
});

// ------------------------------------------------------------------ the works that are there twice
interface DupRow extends Omit<Row, 'unit' | 'path' | 'share' | 'bytes' | 'files' | 'state' | 'measured_at'> {
  tid: number;
  tmdb_id: string | null;
  quality: string | null;
  unit: UnitKind | null;
  path: string | null;
  share: string | null;
  bytes: number | null;
  files: number | null;
  state: SizeState | null;
}

export type DupReason = 'tmdb' | 'name' | 'versions';

/**
 * ق-09.7: two titles are one work when they are of the same kind and carry the same TMDB number,
 * or the same name as people read it (films: in the same year too; a name that is only digits says
 * nothing). And a film that Jellyfin holds as several "versions" is there several times by itself.
 * Series only: the copies' episodes are compared by season and number; when none is shared the
 * "copies" are most likely parts of one series (a season in each year folder), and are said to be.
 */
export function duplicateGroups(db: Db, filter: { section?: number; share?: string } = {}) {
  const rows = db
    .prepare(
      `SELECT t.id AS tid, t.jf_id, t.name, t.kind, t.year, t.latest_year, t.added_at, t.season_count, t.episode_count, t.tmdb_id, t.quality,
              s.id AS section_id, coalesce(s.display_name, s.jf_name) AS section, s.status AS section_status,
              z.unit, z.path, z.share, z.bytes, z.files, z.state, v.views, v.last_at
       FROM titles t JOIN sections s ON s.id = t.section_id LEFT JOIN title_sizes z ON z.title_id = t.id LEFT JOIN title_views v ON v.title_jf_id = t.jf_id
       WHERE t.kind IN ('movie', 'series') ORDER BY t.id`,
    )
    .all() as unknown as DupRow[];

  // titles joined by what they share
  const parent = new Map<number, number>();
  const find = (x: number): number => {
    let r = x;
    while (parent.get(r) !== r) r = parent.get(r) as number;
    parent.set(x, r);
    return r;
  };
  const byKey = new Map<string, number>();
  const viaTmdb = new Set<number>();
  for (const r of rows) parent.set(Number(r.tid), Number(r.tid));
  for (const r of rows) {
    const id = Number(r.tid);
    const name = normalize(r.name);
    const keys: [string, boolean][] = [];
    if (r.tmdb_id) keys.push([`${r.kind}|tmdb|${r.tmdb_id}`, true]);
    if (name.length >= 2 && !/^[\d ]+$/.test(name)) keys.push([`${r.kind}|name|${name}|${r.kind === 'movie' ? (r.year ?? '') : ''}`, false]);
    for (const [k, tmdb] of keys) {
      const other = byKey.get(k);
      if (other === undefined) {
        byKey.set(k, id);
        continue;
      }
      if (tmdb) {
        viaTmdb.add(id);
        viaTmdb.add(other);
      }
      const a = find(id);
      const b = find(other);
      if (a !== b) parent.set(Math.max(a, b), Math.min(a, b));
    }
  }
  const members = new Map<number, DupRow[]>();
  for (const r of rows) {
    const root = find(Number(r.tid));
    const list = members.get(root);
    if (list) list.push(r);
    else members.set(root, [r]);
  }

  const copyOf = (r: DupRow, shared: number | null) => ({
    id: r.jf_id,
    name: r.name,
    year: r.year === null ? null : Number(r.year),
    latestYear: r.latest_year === null ? null : Number(r.latest_year),
    section: { id: Number(r.section_id), name: r.section, status: r.section_status },
    quality: r.quality,
    unit: r.unit,
    path: r.path,
    share: r.share,
    bytes: r.bytes === null ? null : Number(r.bytes),
    files: r.files === null ? null : Number(r.files),
    sizeState: r.state,
    seasonCount: r.kind === 'series' ? Number(r.season_count) : null,
    episodeCount: r.kind === 'series' ? Number(r.episode_count) : null,
    /** Series: how many of its episodes (season and number) another copy has too. */
    sharedEpisodes: shared,
    views: Number(r.views ?? 0),
    lastViewAt: iso(r.last_at),
    addedAt: iso(r.added_at),
  });
  type Copy = ReturnType<typeof copyOf>;
  interface Group {
    kind: string;
    name: string;
    reason: DupReason;
    /** Series whose copies share no episode: most likely parts, not copies. Left out of the total. */
    parts: boolean;
    tmdbId: string | null;
    copies: Copy[];
    totalBytes: number;
    /** What the copies beside the largest take. */
    extraBytes: number;
  }
  const groups: Group[] = [];
  const episodesOf = db.prepare('SELECT season_no, number FROM episodes WHERE title_id = ? AND number IS NOT NULL');
  const sized = (copies: Copy[]): Pick<Group, 'totalBytes' | 'extraBytes'> => {
    const sizes = copies.map((c) => c.bytes ?? 0);
    const totalBytes = sizes.reduce((a, b) => a + b, 0);
    return { totalBytes, extraBytes: totalBytes - Math.max(...sizes) };
  };

  for (const list of members.values()) {
    if (list.length < 2) continue;
    const first = list[0] as DupRow;
    let shared: (number | null)[] = list.map(() => null);
    if (first.kind === 'series') {
      const sets = list.map((r) => new Set((episodesOf.all(Number(r.tid)) as { season_no: number | null; number: number }[]).map((e) => `${e.season_no ?? ''}|${e.number}`)));
      shared = sets.map((mine, i) => [...mine].filter((e) => sets.some((other, j) => j !== i && other.has(e))).length);
    }
    const copies = list.map((r, i) => copyOf(r, shared[i] as number | null)).sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
    groups.push({
      kind: first.kind,
      name: first.name,
      reason: list.some((r) => viaTmdb.has(Number(r.tid))) ? 'tmdb' : 'name',
      // (a film's copies have no count of shared episodes at all, so they are never "parts")
      parts: shared.every((n) => n === 0),
      tmdbId: list.find((r) => r.tmdb_id)?.tmdb_id ?? null,
      copies,
      ...sized(copies),
    });
  }

  // a film held as several versions: its files are the copies
  const versions = db
    .prepare(
      `SELECT f.title_id, f.nas_path, f.file_name, f.size, f.quality FROM media_files f JOIN titles t ON t.id = f.title_id
       WHERE t.kind = 'movie' AND f.episode_id IS NULL AND f.title_id IN (SELECT title_id FROM media_files WHERE episode_id IS NULL GROUP BY title_id HAVING count(*) > 1)
       ORDER BY f.title_id, f.version_index`,
    )
    .all() as { title_id: number; nas_path: string | null; file_name: string; size: number | null; quality: string | null }[];
  const titleRow = new Map(rows.map((r) => [Number(r.tid), r]));
  const filesOf = new Map<number, typeof versions>();
  for (const f of versions) {
    const list = filesOf.get(Number(f.title_id));
    if (list) list.push(f);
    else filesOf.set(Number(f.title_id), [f]);
  }
  for (const [tid, files] of filesOf) {
    const t = titleRow.get(tid);
    if (!t) continue;
    const copies = files
      .map((f) => ({ ...copyOf(t, null), unit: 'files' as const, path: f.nas_path ?? f.file_name, bytes: f.size === null ? null : Number(f.size), files: 1, sizeState: 'estimated' as const, quality: f.quality }))
      .sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0));
    groups.push({ kind: t.kind, name: t.name, reason: 'versions', parts: false, tmdbId: t.tmdb_id, copies, ...sized(copies) });
  }

  const wanted = groups.filter((g) => g.copies.some((c) => (filter.section === undefined || c.section.id === filter.section) && (filter.share === undefined || c.share === filter.share)));
  // what frees the most first; what is most likely not a copy at all, last
  wanted.sort((a, b) => Number(a.parts) - Number(b.parts) || b.extraBytes - a.extraBytes || a.name.localeCompare(b.name, 'ar'));
  const counted = wanted.filter((g) => !g.parts);
  return {
    groups: wanted.slice(0, GROUPS_MAX),
    total: wanted.length,
    /** The room the copies beside the largest of each work take; "parts" are not counted. */
    extraBytes: counted.reduce((n, g) => n + g.extraBytes, 0),
    partsGroups: wanted.length - counted.length,
  };
}

// ------------------------------------------------------------------ the routes
export function adminStaleRoutes(app: FastifyInstance, d: StaleDeps): void {
  const now = d.now ?? Date.now;
  const db = d.db;

  /** Where the sizes come from: what is measured, the last run, the one going. */
  const sizes = () => {
    const counts: Record<SizeState, number> = { estimated: 0, measured: 0, partial: 0, missing: 0 };
    for (const c of db.prepare('SELECT state, count(*) AS n FROM title_sizes GROUP BY state').all() as { state: SizeState; n: number }[]) counts[c.state] = Number(c.n);
    const last = db
      .prepare("SELECT id, source, status, started_at, finished_at, titles_total, titles_done, bytes, message FROM size_runs WHERE status <> 'running' ORDER BY id DESC LIMIT 1")
      .get() as { id: number; source: string; status: string; started_at: number; finished_at: number | null; titles_total: number; titles_done: number; bytes: number; message: string | null } | undefined;
    const running = d.meter?.running ?? null;
    return {
      available: d.meter !== undefined,
      counts,
      running: running ? { runId: running.runId, startedAt: iso(running.startedAt), total: running.total, done: running.done } : null,
      last: last
        ? { runId: Number(last.id), source: last.source, status: last.status, startedAt: iso(last.started_at), finishedAt: iso(last.finished_at), total: Number(last.titles_total), done: Number(last.titles_done), bytes: Number(last.bytes), message: last.message }
        : null,
    };
  };
  /** What the lists can be narrowed to: the libraries that hold something sized, and the shares. */
  const choices = () => ({
    sections: (db.prepare(`SELECT s.id, coalesce(s.display_name, s.jf_name) AS name, s.status, count(*) AS n, sum(z.bytes) AS bytes FROM title_sizes z JOIN titles t ON t.id = z.title_id JOIN sections s ON s.id = t.section_id
                           GROUP BY s.id ORDER BY s.sort_order, s.id`).all() as { id: number; name: string; status: string; n: number; bytes: number }[])
      .map((s) => ({ id: Number(s.id), name: s.name, status: s.status, titles: Number(s.n), bytes: Number(s.bytes) })),
    shares: (db.prepare('SELECT share, count(*) AS n, sum(bytes) AS bytes FROM title_sizes GROUP BY share ORDER BY share').all() as { share: string; n: number; bytes: number }[])
      .map((s) => ({ share: s.share, titles: Number(s.n), bytes: Number(s.bytes) })),
  });
  const viewsSince = () => iso((db.prepare('SELECT min(first_at) AS t FROM title_views').get() as { t: number | null }).t);

  app.get('/api/admin/stale', async (req) => {
    const q = listQuery.safeParse(req.query ?? {});
    if (!q.success) throw new AppError('VALIDATION', { details: Object.fromEntries(q.error.issues.map((i) => [i.path.join('.') || 'query', i.message])) });
    d.meter?.ensure();
    const state = q.data.state ?? 'stale';
    const days = q.data.days ?? DEFAULT_DAYS;
    const grace = q.data.grace ?? DEFAULT_GRACE;
    const sort = q.data.sort ?? 'size';
    const order = q.data.order ?? (sort === 'name' || sort === 'last' ? 'asc' : 'desc');
    const offset = q.data.offset ?? 0;
    const limit = Math.min(q.data.limit ?? 50, PAGE_MAX);
    const nowS = Math.floor(now() / 1000);

    let where = `WHERE t.kind IN (${SIZED_KINDS})`;
    const args: (number | string)[] = [];
    if (q.data.section !== undefined) {
      where += ' AND t.section_id = ?';
      args.push(q.data.section);
    }
    if (q.data.share !== undefined) {
      where += ' AND z.share = ?';
      args.push(q.data.share.toLowerCase());
    }
    // the grace of what was just added (a series: of its last file added): not yet given its chance
    if (grace > 0) {
      where += ' AND t.added_at <= ?';
      args.push(nowS - grace * DAY);
    }
    const before = nowS - days * DAY;
    if (state === 'never') where += ' AND v.title_jf_id IS NULL';
    else if (state === 'older') {
      where += ' AND v.last_at < ?';
      args.push(before);
    } else if (state === 'stale') {
      where += ' AND (v.title_jf_id IS NULL OR v.last_at < ?)';
      args.push(before);
    }

    const sum = db.prepare(`SELECT count(*) AS n, coalesce(sum(z.bytes), 0) AS bytes, coalesce(sum(z.state = 'estimated'), 0) AS estimated, coalesce(sum(z.state = 'missing'), 0) AS missing ${FROM} ${where}`).get(...args) as {
      n: number; bytes: number; estimated: number; missing: number;
    };
    const dir = order === 'asc' ? 'ASC' : 'DESC';
    const items = (db.prepare(`SELECT ${COLUMNS} ${FROM} ${where} ORDER BY ${SORTS[sort]} ${dir}, z.bytes DESC, t.id LIMIT ? OFFSET ?`).all(...args, limit, offset) as unknown as Row[]).map(shape);
    const total = Number(sum.n);
    return {
      filters: { section: q.data.section ?? null, share: q.data.share?.toLowerCase() ?? null, state, days, grace, sort, order },
      items,
      total,
      nextOffset: offset + items.length < total ? offset + items.length : null,
      /** The room every title that matches takes (all pages), and how many of them are estimates or not found. */
      totalBytes: Number(sum.bytes),
      estimated: Number(sum.estimated),
      missing: Number(sum.missing),
      viewsSince: viewsSince(),
      generatedAt: iso(nowS),
      ...choices(),
      sizes: sizes(),
    };
  });

  app.get('/api/admin/stale/duplicates', async (req) => {
    const q = dupQuery.safeParse(req.query ?? {});
    if (!q.success) throw new AppError('VALIDATION', { details: Object.fromEntries(q.error.issues.map((i) => [i.path.join('.') || 'query', i.message])) });
    d.meter?.ensure();
    const filter = { ...(q.data.section !== undefined ? { section: q.data.section } : {}), ...(q.data.share !== undefined ? { share: q.data.share.toLowerCase() } : {}) };
    return { filters: { section: q.data.section ?? null, share: q.data.share?.toLowerCase() ?? null }, ...duplicateGroups(db, filter), viewsSince: viewsSince(), ...choices(), sizes: sizes() };
  });

  app.get('/api/admin/stale/sizes', async () => sizes());

  app.post('/api/admin/stale/sizes', async (req, reply) => {
    const body = z.object({}).strict().safeParse(req.body ?? {});
    if (!body.success) throw new AppError('VALIDATION', { details: { body: 'nothing' } });
    if (!d.meter) throw new AppError('CONFLICT', { message: 'قياس الأحجام غير مفعّل في هذا التشغيل.' });
    const run = d.meter.start('admin');
    if (!run) throw new AppError('CONFLICT', { message: 'قياس الأحجام جارٍ الآن، انتظر انتهاءه.' });
    void run.done;
    req.log.info({ admin: req.admin?.username, runId: run.runId }, 'sizes measure asked');
    return reply.code(202).send({ runId: run.runId });
  });
}
