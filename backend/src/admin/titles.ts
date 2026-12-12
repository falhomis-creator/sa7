// T096 — Correcting one title (contract 6.6; FR-1002, FR-1203): its language badge, and hiding it,
// for good or for a while (the "hide it for now" of the reports screen). Nothing here touches
// Jellyfin or the NAS: only title_overrides, whose updated_at moves the catalogue's ETags, and whose
// hidden_until the catalogue already watches (the title comes back by itself when it passes).
//
//   GET    /api/admin/titles?q=…              { items: [{ id, name, kind, year, section, hidden, hiddenUntil }] } (hidden ones too)
//   GET    /api/admin/titles/{id}             AdminTitle
//   PUT    /api/admin/titles/{id}/override    { langBadge?, hidden?, hiddenUntil?, hiddenReason?, download?, downloadRate?, searchAliases? } -> AdminTitle
//   DELETE /api/admin/titles/{id}/override    204
//   PUT    /api/admin/episodes/{id}/download  { download?, downloadRate? } -> AdminEpisode
//
// T109 (FR-1503; data-model.md "006_downloads"): the third level of the download permission. A
// title follows its section ("inherit"), or is "on" or "off" by itself; for a series that is the
// setting of all its episodes, and one episode may differ (a row in episode_overrides, only while it
// differs). The answer says what the title would take from its section, what the subscriber gets
// now, and what keeps a title that is "on" from having a button (hidden, or no file on the NAS).
//
// T110 (FR-1504): the download speed policy of a title and of an episode ("downloadRate", as for a
// tab or a section), with what applies now and from which level, and the numbers themselves for its
// first file: the bytes per second of one download and the seconds it takes. So the owner reads
// the real speed before and after a save.
//
// T136 (ق-13.6, ق-13.8; FR-1618): the owner's other names of a work ("searchAliases"), kept with his
// other corrections, and what the work is searched by beside its name ("searchNames": its own
// folder's name and its file names, as catalog/searchNames.ts reads them). A save writes the search
// text at once; it does not wait for a sync.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { badges, BADGE_COLUMNS, FILE_INFO_COLUMNS, fileInfo, languageBadge, readNewDays, type Badges, type FileInfo, type FileInfoRow } from '../catalog/badges.js';
import { VISIBLE_SQL } from '../catalog/visibility.js';
import { normalizeJellyfinId } from '../config.js';
import type { Db } from '../db/db.js';
import { normalize } from '../db/normalize.js';
import { DOWNLOAD_CHOICES, DOWNLOAD_COLUMNS, episodeAllows, onNas, sectionAllows, titleAllows, type DownloadChoice, type DownloadLevels } from '../downloads/permission.js';
import {
  choiceOf, downloadRate, downloadSeconds, effectiveRate, parseRateChoice, RATE_COLUMNS, readDownloadSettings,
  type DownloadSettings, type EffectiveRate, type RateChoice, type RateLevels,
} from '../downloads/rate.js';
import { refreshSearchText, parseAliases, searchNamesOf } from '../catalog/searchNames.js';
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
/** What no setting can lift: the title is not seen by the subscribers, or its file is not on the NAS. */
export type DownloadBlock = 'hidden' | 'no_file' | null;
export interface AdminDownload {
  own: DownloadChoice;
  /** What it takes from its section (the section's own setting, else its tab's). */
  inherited: boolean;
  /** What the subscriber gets now. For a series: what an episode that follows it gets. */
  effective: boolean;
  blocked: DownloadBlock;
}
export interface AdminRate {
  own: RateChoice;
  /** What applies now, and the level it comes from. */
  effective: EffectiveRate;
  /** One download of the first file: its speed, and how long it takes. null: no cap, a series, or nothing to measure. */
  bytesPerSecond: number | null;
  seconds: number | null;
}
export interface AdminEpisode {
  id: string;
  seasonNumber: number | null;
  number: number | null;
  name: string;
  download: { own: DownloadChoice; effective: boolean; blocked: DownloadBlock };
  downloadRate: AdminRate;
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
  download: AdminDownload;
  downloadRate: AdminRate;
  /** A series' episodes in order, each with its own setting; [] for anything else (it has none). */
  episodes: AdminEpisode[];
  /** T136 (ق-13.6): the owner's other names for the search, as he wrote them. */
  searchAliases: string[];
  /** T136 (ق-13.8, ق-13.10): what the work is searched by beside its name and the other names: its own folder's name, its file names, a series' groups. */
  searchNames: { folder: string | null; files: string[]; groups: string[] };
}

interface Row extends DownloadLevels, RateLevels {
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

/** The levels say `allowed`; hidden from the subscribers or without a file on the NAS, still no button. */
function outcome(allowed: boolean, visible: boolean, file: boolean): { effective: boolean; blocked: DownloadBlock } {
  const blocked: DownloadBlock = !visible ? 'hidden' : !file ? 'no_file' : null;
  return { effective: allowed && blocked === null, blocked };
}

/** The policy that applies and what it gives one download of this file (null: a series, or no file). */
function rateOf(own: RateChoice, effective: EffectiveRate, file: { size: number | null; duration_s: number | null } | null, s: DownloadSettings): AdminRate {
  const rate = file ? downloadRate(effective, file, s) : 0;
  return { own, effective, bytesPerSecond: rate > 0 ? rate : null, seconds: file ? downloadSeconds(file.size, rate) : null };
}

/** A series' episodes (or the one with this id) with what each gets, by the first version of its file. */
function episodesOf(db: Db, tid: number, levels: DownloadLevels & RateLevels, visible: boolean, nasHost: string, only?: string): AdminEpisode[] {
  const rows = db
    .prepare(
      `SELECT e.jf_id, e.season_no, e.number, e.name, COALESCE(eo.download, 'inherit') AS dl_episode, eo.download_rate_mode AS e_mode, eo.download_rate_value AS e_value,
              f.id AS file_id, f.nas_path, f.size, f.duration_s
       FROM episodes e LEFT JOIN episode_overrides eo ON eo.episode_jf_id = e.jf_id
       LEFT JOIN media_files f ON f.id = (SELECT f2.id FROM media_files f2 WHERE f2.episode_id = e.id ORDER BY f2.version_index LIMIT 1)
       WHERE e.title_id = ? AND (? IS NULL OR e.jf_id = ?) ORDER BY e.sort_key, e.id`,
    )
    .all(tid, only ?? null, only ?? null) as {
    jf_id: string; season_no: number | null; number: number | null; name: string; dl_episode: DownloadChoice; e_mode: string | null; e_value: number | null;
    file_id: number | null; nas_path: string | null; size: number | null; duration_s: number | null;
  }[];
  const s = readDownloadSettings(db);
  return rows.map((e) => {
    const own = choiceOf(e.e_mode, e.e_value);
    return {
      id: e.jf_id,
      seasonNumber: e.season_no,
      number: e.number,
      name: e.name,
      download: { own: e.dl_episode, ...outcome(episodeAllows(levels, e.dl_episode), visible, onNas(e.nas_path, nasHost)) },
      downloadRate: rateOf(own, effectiveRate(levels, s, own), e.file_id === null ? null : e, s),
    };
  });
}

export function adminTitle(db: Db, rawId: string, nowS: number, policy: StreamPolicy, nasHost: string): AdminTitle {
  const id = normalizeJellyfinId(rawId);
  const r = id
    ? (db
        .prepare(
          `SELECT t.id AS tid, t.jf_id, t.name, t.kind, t.year, t.poster_tag, t.section_id, coalesce(s.display_name, s.jf_name) AS section_name, s.status AS section_status,
                  t.lang_source, o.hidden AS o_hidden, o.hidden_until AS o_until, o.hidden_reason AS o_reason, o.updated_at AS o_updated, ${BADGE_COLUMNS},
                  ${DOWNLOAD_COLUMNS}, ${RATE_COLUMNS}, (${VISIBLE_SQL}) AS visible
           FROM titles t JOIN sections s ON s.id = t.section_id LEFT JOIN title_overrides o ON o.title_jf_id = t.jf_id WHERE t.jf_id = ?`,
        )
        .get(nowS, id) as Row | undefined)
    : undefined;
  if (!r) throw new AppError('NOT_FOUND', { message: 'هذا العمل غير موجود في المكتبة.' });
  const series = r.kind === 'series';
  const rows = series
    ? []
    : (db.prepare(`SELECT ${FILE_INFO_COLUMNS}, file_name, nas_path FROM media_files WHERE title_id = ? AND episode_id IS NULL ORDER BY version_index`).all(r.tid) as unknown as (FileInfoRow & {
        file_name: string;
        nas_path: string | null;
      })[]);
  const files = rows.map((f) => ({ ...fileInfo(f, policy.rate), fileName: f.file_name }));
  const visible = r.visible === 1;
  const has = r.o_updated !== null;
  const settings = readDownloadSettings(db);
  return {
    id: r.jf_id,
    name: r.name,
    kind: r.kind,
    year: r.year,
    posterTag: r.poster_tag,
    section: { id: r.section_id, name: r.section_name, status: r.section_status, langBadge: r.section_lang },
    badges: badges(r, nowS, readNewDays(db)),
    visible,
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
    // a film's button follows its first version, the one a download gives; a series has none of its own
    download: { own: r.dl_title, inherited: sectionAllows(r), ...outcome(titleAllows(r), visible, series || onNas(rows[0]?.nas_path ?? null, nasHost)) },
    // the speed of the same first version; a series has no file of its own, each episode has
    downloadRate: rateOf(choiceOf(r.rt_title_mode, r.rt_title_value), effectiveRate(r, settings), rows[0] ?? null, settings),
    episodes: episodesOf(db, r.tid, r, visible, nasHost),
    ...searchFields(db, r.tid),
  };
}

function searchFields(db: Db, tid: number): Pick<AdminTitle, 'searchAliases' | 'searchNames'> {
  const n = searchNamesOf(db, tid);
  return { searchAliases: n?.aliases ?? [], searchNames: { folder: n?.folder ?? null, files: n?.files ?? [], groups: n?.groups ?? [] } };
}

const change = z
  .object({
    langBadge: z.enum(['subbed', 'dubbed', 'none']).nullable().optional(),
    hidden: z.boolean().optional(),
    hiddenUntil: z.string().nullable().optional(),
    hiddenReason: z.string().nullable().optional(),
    download: z.enum(DOWNLOAD_CHOICES).optional(),
    downloadRate: z.unknown().optional(),
    searchAliases: z.unknown().optional(),
  })
  .strict();

/** `downloadRate` of a body, checked; undefined when the body has none. Adds to `details` when refused. */
function rateIn(v: unknown, details: Record<string, string>): RateChoice | undefined {
  if (v === undefined) return undefined;
  const r = parseRateChoice(v);
  if (r.ok) return r.choice;
  details.downloadRate = r.why;
  return undefined;
}

export function setOverride(db: Db, rawId: string, raw: unknown, nowS: number, policy: StreamPolicy, nasHost: string): AdminTitle {
  const parsed = change.safeParse(raw ?? {});
  if (!parsed.success) throw new AppError('VALIDATION', { details: Object.fromEntries(parsed.error.issues.map((i) => [i.path.join('.') || 'body', i.message])) });
  const b = parsed.data;
  const t = adminTitle(db, rawId, nowS, policy, nasHost);
  const cur = db
    .prepare('SELECT lang_badge, hidden, hidden_until, hidden_reason, download, download_rate_mode, download_rate_value, search_aliases FROM title_overrides WHERE title_jf_id = ?')
    .get(t.id) as
    | { lang_badge: string | null; hidden: number; hidden_until: number | null; hidden_reason: string | null; download: DownloadChoice; download_rate_mode: string; download_rate_value: number | null; search_aliases: string | null }
    | undefined;
  const details: Record<string, string> = {};
  const rate = rateIn(b.downloadRate, details) ?? choiceOf(cur?.download_rate_mode, cur?.download_rate_value);
  let aliases = cur?.search_aliases ?? null;
  if (b.searchAliases !== undefined) {
    const a = parseAliases(b.searchAliases);
    if (a.ok) aliases = a.names.length ? a.names.join('\n') : null;
    else details.searchAliases = a.why;
  }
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
  const download = b.download ?? cur?.download ?? 'inherit';
  // a past temporary hiding is cleaned away; nothing left to correct: no row. A download setting is
  // a correction too, and so is a speed policy of its own: the row stays for them.
  if (until !== null && until <= nowS) until = null;
  if (lang === null && hidden === 0 && until === null && download === 'inherit' && rate.mode === 'inherit' && aliases === null) db.prepare('DELETE FROM title_overrides WHERE title_jf_id = ?').run(t.id);
  else
    db.prepare(
      `INSERT INTO title_overrides (title_jf_id, lang_badge, hidden, hidden_until, hidden_reason, download, download_rate_mode, download_rate_value, search_aliases, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (title_jf_id) DO UPDATE SET lang_badge = excluded.lang_badge, hidden = excluded.hidden, hidden_until = excluded.hidden_until,
         hidden_reason = excluded.hidden_reason, download = excluded.download, download_rate_mode = excluded.download_rate_mode,
         download_rate_value = excluded.download_rate_value, search_aliases = excluded.search_aliases,
         updated_at = max(excluded.updated_at, title_overrides.updated_at + 1)`,
    ).run(t.id, lang, hidden, until, hidden || until !== null ? reason : null, download, rate.mode, rate.value, aliases, nowS);
  // ق-13.6: the other names count in the search from now, not from the next sync
  if (b.searchAliases !== undefined) refreshByJfId(db, t.id);
  return adminTitle(db, t.id, nowS, policy, nasHost);
}

function refreshByJfId(db: Db, jfId: string): void {
  const row = db.prepare('SELECT id FROM titles WHERE jf_id = ?').get(jfId) as { id: number } | undefined;
  if (row) refreshSearchText(db, row.id);
}

const episodeChange = z
  .object({ download: z.enum(DOWNLOAD_CHOICES).optional(), downloadRate: z.unknown().optional() })
  .strict()
  .refine((o) => o.download !== undefined || o.downloadRate !== undefined, 'download or downloadRate');

/**
 * One episode against its series (ش1), in the permission, in the speed, or in both. An episode has a
 * row only while it differs from its series: back to "inherit" in both, the row goes.
 */
export function setEpisodeDownload(db: Db, rawId: string, raw: unknown, nowS: number, nasHost: string): AdminEpisode {
  const parsed = episodeChange.safeParse(raw ?? {});
  const details: Record<string, string> = parsed.success ? {} : Object.fromEntries(parsed.error.issues.map((i) => [i.path.join('.') || 'body', i.message]));
  const newRate = parsed.success ? rateIn(parsed.data.downloadRate, details) : undefined;
  if (!parsed.success || Object.keys(details).length) throw new AppError('VALIDATION', { details });
  const id = normalizeJellyfinId(rawId);
  const e = id
    ? (db
        .prepare(
          `SELECT e.title_id, ${DOWNLOAD_COLUMNS}, ${RATE_COLUMNS}, (${VISIBLE_SQL}) AS visible
           FROM episodes e JOIN titles t ON t.id = e.title_id JOIN sections s ON s.id = t.section_id LEFT JOIN title_overrides o ON o.title_jf_id = t.jf_id WHERE e.jf_id = ?`,
        )
        .get(nowS, id) as (DownloadLevels & RateLevels & { title_id: number; visible: number }) | undefined)
    : undefined;
  if (!id || !e) throw new AppError('NOT_FOUND', { message: 'هذه الحلقة غير موجودة في المكتبة.' });
  const cur = db.prepare('SELECT download, download_rate_mode, download_rate_value FROM episode_overrides WHERE episode_jf_id = ?').get(id) as
    | { download: DownloadChoice; download_rate_mode: string; download_rate_value: number | null }
    | undefined;
  const download = parsed.data.download ?? cur?.download ?? 'inherit';
  const rate = newRate ?? choiceOf(cur?.download_rate_mode, cur?.download_rate_value);
  // the table refuses a row that follows its series in both (and checks it before any ON CONFLICT)
  if (download === 'inherit' && rate.mode === 'inherit') db.prepare('DELETE FROM episode_overrides WHERE episode_jf_id = ?').run(id);
  else
    db.prepare(
      `INSERT INTO episode_overrides (episode_jf_id, download, download_rate_mode, download_rate_value, updated_at) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT (episode_jf_id) DO UPDATE SET download = excluded.download, download_rate_mode = excluded.download_rate_mode,
         download_rate_value = excluded.download_rate_value, updated_at = excluded.updated_at`,
    ).run(id, download, rate.mode, rate.value, nowS);
  return episodesOf(db, e.title_id, e, e.visible === 1, nasHost, id)[0] as AdminEpisode;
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

export function adminTitleRoutes(app: FastifyInstance, d: { db: Db; policy: () => StreamPolicy; nasHost: string; now?: () => number }): void {
  const nowS = () => Math.floor((d.now ?? Date.now)() / 1000);
  app.get<{ Querystring: { q?: string } }>('/api/admin/titles', async (req) => ({ items: findTitles(d.db, (req.query.q ?? '').slice(0, 120), nowS()) }));
  app.get<{ Params: { id: string } }>('/api/admin/titles/:id', async (req) => adminTitle(d.db, req.params.id, nowS(), d.policy(), d.nasHost));
  app.put<{ Params: { id: string } }>('/api/admin/titles/:id/override', async (req) => {
    const t = setOverride(d.db, req.params.id, req.body, nowS(), d.policy(), d.nasHost);
    req.log.info({ admin: req.admin?.username, title: t.id, override: t.override, download: t.download.own, downloadRate: t.downloadRate.own, searchAliases: t.searchAliases }, 'title corrected');
    return t;
  });
  app.put<{ Params: { id: string } }>('/api/admin/episodes/:id/download', async (req) => {
    const e = setEpisodeDownload(d.db, req.params.id, req.body, nowS(), d.nasHost);
    req.log.info({ admin: req.admin?.username, episode: e.id, download: e.download.own, downloadRate: e.downloadRate.own }, 'episode download changed');
    return e;
  });
  app.delete<{ Params: { id: string } }>('/api/admin/titles/:id/override', async (req, reply) => {
    const t = adminTitle(d.db, req.params.id, nowS(), d.policy(), d.nasHost);
    d.db.prepare('DELETE FROM title_overrides WHERE title_jf_id = ?').run(t.id);
    refreshByJfId(d.db, t.id); // its other names go with the rest (ق-13.6)
    req.log.info({ admin: req.admin?.username, title: t.id }, 'title correction removed');
    return reply.code(204).send();
  });
}
