// T096 — Correcting one title (contract 6.6; FR-1002, FR-1203): its language badge, and hiding it,
// for good or for a while (the "hide it for now" of the reports screen). Nothing here touches
// Jellyfin or the NAS: only title_overrides, whose updated_at moves the catalogue's ETags, and whose
// hidden_until the catalogue already watches (the title comes back by itself when it passes).
//
//   GET    /api/admin/titles?q=…              { items: [{ id, name, kind, year, section, hidden, hiddenUntil }] } (hidden ones too)
//   GET    /api/admin/titles/{id}             AdminTitle
//   PUT    /api/admin/titles/{id}/override    { langBadge?, hidden?, hiddenUntil?, hiddenReason? } -> AdminTitle
//   DELETE /api/admin/titles/{id}/override    204

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badges, BADGE_COLUMNS, FILE_INFO_COLUMNS, fileInfo, languageBadge, readNewDays, type Badges, type FileInfo, type FileInfoRow } from '../catalog/badges.js';
import { VISIBLE_SQL } from '../catalog/visibility.js';
import { normalizeJellyfinId } from '../config.js';
import type { Db } from '../db/db.js';
import { normalize } from '../db/normalize.js';
import { AppError } from '../lib/errors.js';
import type { StreamPolicy } from '../stream/authorize.js';

export const REASON_MAX = 200;
/** The longest temporary hiding: past this, hide it for good. */
export const HIDE_MAX_DAYS = 90;

export interface Override {
  langBadge: 'subbed' | 'dubbed' | 'none' | null;
  hidden: boolean;
  hiddenUntil: string | null;
  hiddenReason: string | null;
  updatedAt: number;
}
export interface AdminTitle {
  id: string;
  name: string;
  kind: string;
  year: number | null;
  posterTag: string | null;
  section: { id: number; name: string; status: string; langBadge: string | null };
  /** What the subscribers see now, the correction included. */
  badges: Badges;
  /** Seen by the subscribers now (its section active, not hidden). */
  visible: boolean;
  override: Override | null;
  /** What the file says, before any correction. */
  derived: { lang: string | null; langSource: string | null; compat: string };
  /** A film's versions with their file names (the owner only); [] for a series. */
  files: (FileInfo & { fileName: string })[];
  openReports: number;
}

interface Row {
  tid: number;
  jf_id: string;
  name: string;
  kind: string;
  year: number | null;
  poster_tag: string | null;
  section_id: number;
  section_name: string;
  section_status: string;
  section_lang: string | null;
  lang_derived: string | null;
  lang_source: string | null;
  compat: string;
  quality: string | null;
  added_at: number;
  override_lang: string | null;
  o_hidden: number | null;
  o_until: number | null;
  o_reason: string | null;
  o_updated: number | null;
  visible: number;
}

const iso = (s: number | null) => (s === null ? null : new Date(s * 1000).toISOString());

export function adminTitle(db: Db, rawId: string, nowS: number, policy: StreamPolicy): AdminTitle {
  const id = normalizeJellyfinId(rawId);
  const r = id
    ? (db
        .prepare(
          `SELECT t.id AS tid, t.jf_id, t.name, t.kind, t.year, t.poster_tag, t.section_id, coalesce(s.display_name, s.jf_name) AS section_name, s.status AS section_status,
                  t.lang_source, o.hidden AS o_hidden, o.hidden_until AS o_until, o.hidden_reason AS o_reason, o.updated_at AS o_updated, ${BADGE_COLUMNS},
                  (${VISIBLE_SQL}) AS visible
           FROM titles t JOIN sections s ON s.id = t.section_id LEFT JOIN title_overrides o ON o.title_jf_id = t.jf_id WHERE t.jf_id = ?`,
        )
        .get(nowS, id) as Row | undefined)
    : undefined;
  if (!r) throw new AppError('NOT_FOUND', { message: 'هذا العمل غير موجود في المكتبة.' });
  const files =
    r.kind === 'series'
      ? []
      : (db.prepare(`SELECT ${FILE_INFO_COLUMNS}, file_name FROM media_files WHERE title_id = ? AND episode_id IS NULL ORDER BY version_index`).all(r.tid) as unknown as (FileInfoRow & { file_name: string })[]).map(
          (f) => ({ ...fileInfo(f, policy.rate), fileName: f.file_name }),
        );
  const has = r.o_updated !== null;
  return {
    id: r.jf_id,
    name: r.name,
    kind: r.kind,
    year: r.year,
    posterTag: r.poster_tag,
    section: { id: r.section_id, name: r.section_name, status: r.section_status, langBadge: r.section_lang },
    badges: badges(r, nowS, readNewDays(db)),
    visible: r.visible === 1,
    override: has
      ? {
          langBadge: (r.override_lang as Override['langBadge']) ?? null,
          hidden: r.o_hidden === 1,
          hiddenUntil: r.o_until !== null && r.o_until > nowS ? iso(r.o_until) : null,
          hiddenReason: r.o_reason,
          updatedAt: r.o_updated as number,
        }
      : null,
    derived: { lang: languageBadge(null, null, r.lang_derived), langSource: r.lang_source, compat: r.compat },
    files,
    openReports: (db.prepare("SELECT COUNT(*) AS n FROM reports WHERE title_jf_id = ? AND status = 'open'").get(r.jf_id) as { n: number }).n,
  };
}

const change = z
  .object({
    langBadge: z.enum(['subbed', 'dubbed', 'none']).nullable().optional(),
    hidden: z.boolean().optional(),
    hiddenUntil: z.string().nullable().optional(),
    hiddenReason: z.string().nullable().optional(),
  })
  .strict();

export function setOverride(db: Db, rawId: string, raw: unknown, nowS: number, policy: StreamPolicy): AdminTitle {
  const parsed = change.safeParse(raw ?? {});
  if (!parsed.success) throw new AppError('VALIDATION', { details: Object.fromEntries(parsed.error.issues.map((i) => [i.path.join('.') || 'body', i.message])) });
  const b = parsed.data;
  const t = adminTitle(db, rawId, nowS, policy);
  const cur = db.prepare('SELECT lang_badge, hidden, hidden_until, hidden_reason FROM title_overrides WHERE title_jf_id = ?').get(t.id) as
    | { lang_badge: string | null; hidden: number; hidden_until: number | null; hidden_reason: string | null }
    | undefined;
  const details: Record<string, string> = {};
  let until = cur?.hidden_until ?? null;
  if (b.hiddenUntil !== undefined) {
    if (b.hiddenUntil === null) until = null;
    else {
      const ms = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(b.hiddenUntil) ? Date.parse(b.hiddenUntil) : NaN;
      if (!Number.isFinite(ms)) details.hiddenUntil = 'an ISO time with its zone';
      else if (ms / 1000 <= nowS) details.hiddenUntil = 'in the future';
      else if (ms / 1000 > nowS + HIDE_MAX_DAYS * 86_400) details.hiddenUntil = `${HIDE_MAX_DAYS} days at most`;
      else until = Math.floor(ms / 1000);
    }
  }
  let reason = cur?.hidden_reason ?? null;
  if (b.hiddenReason !== undefined) {
    reason = b.hiddenReason ? b.hiddenReason.trim().replace(/\s+/g, ' ') || null : null;
    if (reason && reason.length > REASON_MAX) details.hiddenReason = `${REASON_MAX} characters at most`;
  }
  if (Object.keys(details).length) throw new AppError('VALIDATION', { details });
  const lang = b.langBadge !== undefined ? b.langBadge : (cur?.lang_badge ?? null);
  const hidden = b.hidden !== undefined ? (b.hidden ? 1 : 0) : (cur?.hidden ?? 0);
  // a past temporary hiding is cleaned away; nothing left to correct: no row
  if (until !== null && until <= nowS) until = null;
  if (lang === null && hidden === 0 && until === null) db.prepare('DELETE FROM title_overrides WHERE title_jf_id = ?').run(t.id);
  else
    db.prepare(
      `INSERT INTO title_overrides (title_jf_id, lang_badge, hidden, hidden_until, hidden_reason, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (title_jf_id) DO UPDATE SET lang_badge = excluded.lang_badge, hidden = excluded.hidden, hidden_until = excluded.hidden_until,
         hidden_reason = excluded.hidden_reason, updated_at = max(excluded.updated_at, title_overrides.updated_at + 1)`,
    ).run(t.id, lang, hidden, until, hidden || until !== null ? reason : null, nowS);
  return adminTitle(db, t.id, nowS, policy);
}

export function findTitles(db: Db, q: string, nowS: number): { id: string; name: string; kind: string; year: number | null; section: string; visible: boolean }[] {
  const text = normalize(q).trim();
  if (!text) return [];
  // normalize() leaves letters, digits and spaces only: nothing in it means anything to LIKE
  const like = `%${text}%`;
  return (
    db
      .prepare(
        `SELECT t.jf_id, t.name, t.kind, t.year, coalesce(s.display_name, s.jf_name) AS section, (${VISIBLE_SQL}) AS visible
         FROM titles t JOIN sections s ON s.id = t.section_id LEFT JOIN title_overrides o ON o.title_jf_id = t.jf_id
         WHERE t.search_text LIKE ? OR t.jf_id = ? ORDER BY length(t.name), t.name LIMIT 30`,
      )
      .all(nowS, like, normalizeJellyfinId(q.trim()) ?? '') as { jf_id: string; name: string; kind: string; year: number | null; section: string; visible: number }[]
  ).map((r) => ({ id: r.jf_id, name: r.name, kind: r.kind, year: r.year, section: r.section, visible: r.visible === 1 }));
}

export function adminTitleRoutes(app: FastifyInstance, d: { db: Db; policy: () => StreamPolicy; now?: () => number }): void {
  const nowS = () => Math.floor((d.now ?? Date.now)() / 1000);
  app.get<{ Querystring: { q?: string } }>('/api/admin/titles', async (req) => ({ items: findTitles(d.db, (req.query.q ?? '').slice(0, 120), nowS()) }));
  app.get<{ Params: { id: string } }>('/api/admin/titles/:id', async (req) => adminTitle(d.db, req.params.id, nowS(), d.policy()));
  app.put<{ Params: { id: string } }>('/api/admin/titles/:id/override', async (req) => {
    const t = setOverride(d.db, req.params.id, req.body, nowS(), d.policy());
    req.log.info({ admin: req.admin?.username, title: t.id, override: t.override }, 'title corrected');
    return t;
  });
  app.delete<{ Params: { id: string } }>('/api/admin/titles/:id/override', async (req, reply) => {
    const t = adminTitle(d.db, req.params.id, nowS(), d.policy());
    d.db.prepare('DELETE FROM title_overrides WHERE title_jf_id = ?').run(t.id);
    req.log.info({ admin: req.admin?.username, title: t.id }, 'title correction removed');
    return reply.code(204).send();
  });
}
