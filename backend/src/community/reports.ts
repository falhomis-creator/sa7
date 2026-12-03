// T096 — "أبلغ عن مشكلة" (FR-1201 to FR-1203; contract 3.12 and 6.7; data-model 003_community).
//
// A subscriber taps one of six quick reasons on a title, an episode or in the player, with a note
// if he wants. The backend adds what the owner needs to look at the file (FR-1202): the episode and
// its title, the file (the one played, else the first version), its container and codecs, the kind
// of device from the browser's own words, the route the player used and the minute. Ten a day per
// phone (community.reports_per_day); past that the same success, nothing written (contract 1.6).
// The owner sees them by title, the most reported first; "تم الحل" closes all of a title's open
// reports; hiding a title for a while is the override of contract 6.6 (admin/titles.ts).
//
//   POST /api/reports                     { itemId, kind, note?, route?, sourceId?, positionS? } -> 201 { id }
//   GET  /api/reports/status?ids=1,2      { items: [{ id, status, title }] } (T120: the phone's notice)
//   GET  /api/admin/reports?status=open   { items: [ReportGroup], counts: { open, resolved } }
//   POST /api/admin/reports/resolve       { titleId } -> { resolved }

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { normalizeJellyfinId } from '../config.js';
import type { Db } from '../db/db.js';
import { clientHasher, type ClientHasher } from '../lib/clientHash.js';
import { clientKey } from '../lib/clientKey.js';
import { AppError } from '../lib/errors.js';
import { RateLimiter } from '../lib/rateLimit.js';
import { isIntIn, readSetting } from '../settings/read.js';
import { maintenanceError, type StreamPolicy } from '../stream/authorize.js';
import { CARD_COLUMNS, card, type CardRow, type TitleCard } from '../catalog/routes.js';
import { readNewDays } from '../catalog/badges.js';
import { VISIBLE_JOINS, VISIBLE_SQL } from '../catalog/visibility.js';
import { STATUS_IDS_MAX, startOfYemenDay } from './requests.js';

export const KINDS = ['no_audio', 'subtitles', 'not_playing', 'stutter', 'wrong_file', 'other'] as const;
export type ReportKind = (typeof KINDS)[number];
export type Device = 'android' | 'ios' | 'desktop' | 'other';
export const NOTE_MAX = 500;
/** Reports shown under each title on the owner's page. */
export const GROUP_REPORTS = 20;
export const GROUPS_MAX = 300;

export const perDay = (db: Db): number => readSetting(db, 'community.reports_per_day', 10, isIntIn(1, 50));

/** The kind of device from the browser's own words (iPadOS calls itself a Mac: a computer here). */
export function deviceOf(ua: string | undefined): Device {
  const u = ua ?? '';
  if (/iPhone|iPad|iPod/.test(u)) return 'ios';
  if (/Android/.test(u)) return 'android';
  if (/Windows NT|Macintosh|X11|CrOS|Linux/.test(u)) return 'desktop';
  return 'other';
}

interface FileRow {
  jf_source_id: string;
  file_name: string;
  container: string | null;
  video_codec: string | null;
  bit_depth: number | null;
  width: number | null;
  height: number | null;
  audio_tracks: string;
  subtitle_tracks: string;
  compat: string;
}

/** What the file was, at the moment of the report (it stays right if the file changes after). */
export function techOf(f: FileRow | undefined, ua: string | undefined, positionS: number | null): Record<string, unknown> {
  const list = (json: string, pick: (t: Record<string, unknown>) => unknown) => {
    try {
      const a: unknown = JSON.parse(json);
      return Array.isArray(a) ? a.slice(0, 12).map((t) => pick((t ?? {}) as Record<string, unknown>)) : [];
    } catch {
      return [];
    }
  };
  return {
    ...(f
      ? {
          sourceId: f.jf_source_id,
          fileName: f.file_name,
          container: f.container,
          video: f.video_codec,
          bitDepth: f.bit_depth,
          size: f.width && f.height ? `${f.width}x${f.height}` : null,
          audio: list(f.audio_tracks, (t) => [t.codec, t.lang].filter(Boolean).join(' ')),
          subtitles: list(f.subtitle_tracks, (t) => [t.codec, t.lang, t.external ? 'external' : null].filter(Boolean).join(' ')),
          compat: f.compat,
        }
      : {}),
    positionS,
    ua: (ua ?? '').slice(0, 300),
  };
}

const body = z
  .object({
    itemId: z.string(),
    kind: z.enum(KINDS),
    note: z.string().nullable().optional(),
    route: z.enum(['a', 'b', 'c']).nullable().optional(),
    sourceId: z.string().nullable().optional(),
    positionS: z.number().min(0).max(86_400 * 2).nullable().optional(),
  })
  .strict();

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) throw new AppError('VALIDATION', { details: Object.fromEntries(r.error.issues.map((i) => [i.path.join('.') || 'body', i.message])) });
  return r.data;
}

const FILE_COLS = 'jf_source_id, file_name, container, video_codec, bit_depth, width, height, audio_tracks, subtitle_tracks, compat';

/** One report from one phone; 0 when the day's limit was passed (nothing written). */
export function report(db: Db, raw: unknown, o: { client: string; ua: string | undefined; nowS: number }): { id: number } {
  const b = parse(body, raw);
  const note = b.note ? b.note.trim().replace(/[ \t]+/g, ' ') || null : null;
  if (note && note.length > NOTE_MAX) throw new AppError('VALIDATION', { details: { note: `${NOTE_MAX} characters at most` } });
  const item = normalizeJellyfinId(b.itemId);
  // the item: a title (film, clip, song, or a series as a whole) or an episode
  const title = item ? (db.prepare('SELECT id, jf_id FROM titles WHERE jf_id = ?').get(item) as { id: number; jf_id: string } | undefined) : undefined;
  const episode =
    !title && item
      ? (db.prepare('SELECT e.id, e.jf_id, t.jf_id AS title_jf FROM episodes e JOIN titles t ON t.id = e.title_id WHERE e.jf_id = ?').get(item) as { id: number; jf_id: string; title_jf: string } | undefined)
      : undefined;
  if (!title && !episode) throw new AppError('NOT_FOUND', { message: 'هذا العمل غير موجود.' });

  const today = (db.prepare('SELECT COUNT(*) AS n FROM reports WHERE client_hash = ? AND created_at >= ?').get(o.client, startOfYemenDay(o.nowS)) as { n: number }).n;
  if (today >= perDay(db)) return { id: 0 };

  // the file played if it belongs to the item, else the item's first version
  const of = episode ? 'episode_id = ?' : 'title_id = ? AND episode_id IS NULL';
  const owner = episode ? episode.id : (title as { id: number }).id;
  const source = b.sourceId ? normalizeJellyfinId(b.sourceId) ?? b.sourceId : null;
  const file =
    (source ? (db.prepare(`SELECT ${FILE_COLS} FROM media_files WHERE jf_source_id = ? AND ${of}`).get(source, owner) as FileRow | undefined) : undefined) ??
    (db.prepare(`SELECT ${FILE_COLS} FROM media_files WHERE ${of} ORDER BY version_index LIMIT 1`).get(owner) as FileRow | undefined);
  const positionS = b.positionS === null || b.positionS === undefined ? null : Math.floor(b.positionS);
  const r = db
    .prepare(
      `INSERT INTO reports (title_jf_id, episode_jf_id, jf_source_id, kind, note, device, route, tech, client_hash, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    )
    .get(
      episode ? episode.title_jf : (title as { jf_id: string }).jf_id,
      episode ? episode.jf_id : null,
      file?.jf_source_id ?? null,
      b.kind,
      note,
      deviceOf(o.ua),
      b.route ?? null,
      JSON.stringify(techOf(file, o.ua, positionS)),
      o.client,
      o.nowS,
    ) as { id: number };
  return { id: r.id };
}

// ------------------------------------------------------------------ the owner
export interface ReportItem {
  id: number;
  kind: ReportKind;
  note: string | null;
  episode: { id: string; name: string; season: number | null; number: number | null } | null;
  device: Device;
  route: 'a' | 'b' | 'c' | null;
  tech: Record<string, unknown>;
  createdAt: number;
  resolvedAt: number | null;
}
export interface ReportGroup {
  titleId: string;
  /** '' when the title left the library since. */
  name: string;
  kind: string | null;
  section: string | null;
  count: number;
  /** Different phones that reported it. */
  devices: number;
  kinds: Partial<Record<ReportKind, number>>;
  firstAt: number;
  lastAt: number;
  /** The owner's hiding, from title_overrides (contract 6.6). */
  hidden: boolean;
  /** ISO time (contract 6.6), while the temporary hiding lasts. */
  hiddenUntil: string | null;
  reports: ReportItem[];
}

export function reportGroups(db: Db, status: 'open' | 'resolved', nowS: number): { items: ReportGroup[]; counts: { open: number; resolved: number } } {
  const groups = db
    .prepare(
      `SELECT r.title_jf_id, COUNT(*) AS n, COUNT(DISTINCT r.client_hash) AS devices, MIN(r.created_at) AS first_at, MAX(r.created_at) AS last_at, MAX(r.resolved_at) AS resolved_last,
              t.name, t.kind, coalesce(s.display_name, s.jf_name) AS section, o.hidden, o.hidden_until
       FROM reports r LEFT JOIN titles t ON t.jf_id = r.title_jf_id LEFT JOIN sections s ON s.id = t.section_id LEFT JOIN title_overrides o ON o.title_jf_id = r.title_jf_id
       WHERE r.status = ? GROUP BY r.title_jf_id
       ORDER BY ${status === 'open' ? 'n DESC, last_at DESC' : 'resolved_last DESC, last_at DESC'} LIMIT ${GROUPS_MAX}`,
    )
    .all(status) as {
    title_jf_id: string; n: number; devices: number; first_at: number; last_at: number; name: string | null; kind: string | null; section: string | null; hidden: number | null; hidden_until: number | null;
  }[];
  const reportsOf = db.prepare(
    `SELECT r.id, r.kind, r.note, r.episode_jf_id, r.device, r.route, r.tech, r.created_at, r.resolved_at, e.name AS ep_name, e.season_no, e.number AS ep_number
     FROM reports r LEFT JOIN episodes e ON e.jf_id = r.episode_jf_id WHERE r.title_jf_id = ? AND r.status = ? ORDER BY r.created_at DESC, r.id DESC LIMIT ${GROUP_REPORTS}`,
  );
  const kindsOf = db.prepare('SELECT kind, COUNT(*) AS n FROM reports WHERE title_jf_id = ? AND status = ? GROUP BY kind');
  const items = groups.map((g): ReportGroup => ({
    titleId: g.title_jf_id,
    name: g.name ?? '',
    kind: g.kind,
    section: g.section,
    count: g.n,
    devices: g.devices,
    kinds: Object.fromEntries((kindsOf.all(g.title_jf_id, status) as { kind: ReportKind; n: number }[]).map((k) => [k.kind, k.n])),
    firstAt: g.first_at,
    lastAt: g.last_at,
    hidden: g.hidden === 1,
    hiddenUntil: g.hidden_until !== null && g.hidden_until > nowS ? new Date(g.hidden_until * 1000).toISOString() : null,
    reports: (
      reportsOf.all(g.title_jf_id, status) as {
        id: number; kind: ReportKind; note: string | null; episode_jf_id: string | null; device: Device; route: 'a' | 'b' | 'c' | null; tech: string; created_at: number; resolved_at: number | null;
        ep_name: string | null; season_no: number | null; ep_number: number | null;
      }[]
    ).map((r) => ({
      id: r.id,
      kind: r.kind,
      note: r.note,
      episode: r.episode_jf_id ? { id: r.episode_jf_id, name: r.ep_name ?? '', season: r.season_no, number: r.ep_number } : null,
      device: r.device,
      route: r.route,
      tech: JSON.parse(r.tech) as Record<string, unknown>,
      createdAt: r.created_at,
      resolvedAt: r.resolved_at,
    })),
  }));
  const counts = { open: 0, resolved: 0 };
  for (const c of db.prepare('SELECT status, COUNT(DISTINCT title_jf_id) AS n FROM reports GROUP BY status').all() as { status: 'open' | 'resolved'; n: number }[]) counts[c.status] = c.n;
  return { items, counts };
}

/** "تم الحل": every open report of the title. */
export function resolveTitle(db: Db, raw: unknown, nowS: number): { resolved: number } {
  const { titleId } = parse(z.object({ titleId: z.string() }).strict(), raw);
  const id = normalizeJellyfinId(titleId);
  if (!id) throw new AppError('VALIDATION', { details: { titleId: 'a title id' } });
  const n = db.prepare("UPDATE reports SET status = 'resolved', resolved_at = ? WHERE title_jf_id = ? AND status = 'open'").run(nowS, id).changes;
  return { resolved: Number(n) };
}

export interface ReportState {
  id: number;
  status: 'open' | 'resolved';
  /** The title (not the episode) once resolved, if the subscriber may see it (as decision v5). */
  title: TitleCard | null;
}

/** T120: the state of the reports a phone sent (it keeps their numbers). Nothing about who sent
 *  them; a number that does not exist is left out. */
export function reportStates(db: Db, ids: number[], nowS: number): ReportState[] {
  const newDays = readNewDays(db);
  const get = db.prepare('SELECT id, title_jf_id, status FROM reports WHERE id = ?');
  const cardOf = db.prepare(`SELECT ${CARD_COLUMNS} FROM titles t ${VISIBLE_JOINS} WHERE t.jf_id = ? AND ${VISIBLE_SQL}`);
  const out: ReportState[] = [];
  for (const id of ids) {
    const r = get.get(id) as { id: number; title_jf_id: string; status: 'open' | 'resolved' } | undefined;
    if (!r) continue;
    const row = r.status === 'resolved' ? (cardOf.get(r.title_jf_id, nowS) as CardRow | undefined) : undefined;
    out.push({ id: r.id, status: r.status, title: row ? card(row, nowS, newDays) : null });
  }
  return out;
}

/** For the header of /admin: titles with open reports (T097 shows it). */
export const openReportTitles = (db: Db): number => (db.prepare("SELECT COUNT(DISTINCT title_jf_id) AS n FROM reports WHERE status = 'open'").get() as { n: number }).n;

export interface ReportDeps {
  db: Db;
  policy: () => StreamPolicy;
  now?: () => number;
  hash?: ClientHasher;
  limiter?: RateLimiter;
}

export function reportRoutes(app: FastifyInstance, d: ReportDeps): void {
  const now = d.now ?? Date.now;
  const nowS = () => Math.floor(now() / 1000);
  const hash = d.hash ?? clientHasher();
  const limiter = d.limiter ?? new RateLimiter(300, { now });

  app.post('/api/reports', async (req, reply) => {
    const lim = limiter.hit(clientKey(req));
    if (!lim.ok) {
      void reply.header('Retry-After', String(lim.retryAfterS));
      throw new AppError('RATE_LIMITED');
    }
    if (d.policy().maintenance) throw maintenanceError(d.policy());
    const r = report(d.db, req.body, { client: hash(clientKey(req)), ua: req.headers['user-agent'], nowS: nowS() });
    if (r.id) req.log.info({ report: r.id }, 'report received');
    return reply.code(201).send(r);
  });

  app.get<{ Querystring: { ids?: string } }>('/api/reports/status', async (req, reply) => {
    const lim = limiter.hit(clientKey(req));
    if (!lim.ok) {
      void reply.header('Retry-After', String(lim.retryAfterS));
      throw new AppError('RATE_LIMITED');
    }
    if (d.policy().maintenance) throw maintenanceError(d.policy());
    const raw = (req.query.ids ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (raw.length > STATUS_IDS_MAX || raw.some((s) => !/^\d{1,9}$/.test(s))) throw new AppError('BAD_REQUEST');
    return { items: reportStates(d.db, [...new Set(raw.map(Number))], nowS()) };
  });

  app.get<{ Querystring: { status?: string } }>('/api/admin/reports', async (req) => {
    const s = req.query.status ?? 'open';
    if (s !== 'open' && s !== 'resolved') throw new AppError('VALIDATION', { details: { status: 'open or resolved' } });
    return reportGroups(d.db, s, nowS());
  });
  app.post('/api/admin/reports/resolve', async (req) => {
    const r = resolveTitle(d.db, req.body, nowS());
    req.log.info({ admin: req.admin?.username, resolved: r.resolved }, 'reports resolved');
    return r;
  });
}
