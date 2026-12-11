// T025 — Catalogue sync: Jellyfin -> SQLite (FR-005, FR-1601, data-model.md "sync_runs").
//
// Three kinds of run, one at a time:
//   full         every library, every item. Items not seen in this run are deleted afterwards,
//                unless a library came back with less than half of its items (NAS hiccup guard).
//   incremental  only what Jellyfin saved since the last good run; never deletes titles.
//   section      a full run of one library (after "scan library now", T073).
//
// Browsing and search never wait for Jellyfin: they read SQLite only. Each page of items is
// written in its own short transaction, so readers keep answering during a run, and a run that
// fails half-way leaves good rows (it just never reaches the deletion step).
//
// Libraries: a new one appears as 'pending' (hidden from subscribers until the owner turns it on,
// FR-1601) under the tab that matches its kind. One that disappears becomes 'gone' and keeps its
// settings; if it comes back it returns as 'pending' so the owner confirms it.

import { buildFolders } from '../catalog/folders.js';
import { parentFolder, refreshSearchText } from '../catalog/searchNames.js';
import type { Db } from '../db/db.js';
import { JellyfinError, type JellyfinClient } from './client.js';
import {
  EPISODE_FIELDS, GENRE_LABELS, TAB_FOR_KIND, TITLE_FIELDS, TITLE_TYPES, fileRows, id, mostCommon, sectionKind, titleRow,
  titleYears, worstCompat, type Compat, type FileRow, type Lang, type Quality,
} from './mapping.js';
import { splitEpisodes, type Split } from './episodes.js';
import type { BaseItemDto } from './types.js';

export type CatalogSource = Pick<JellyfinClient, 'views' | 'pages' | 'items' | 'seasons' | 'episodes'> & Partial<Pick<JellyfinClient, 'adminSeries' | 'virtualFolders' | 'hasAdminKey'>>;
export type RunKind = 'full' | 'incremental' | 'section';
export type RunSource = 'boot' | 'timer' | 'nightly' | 'admin';
export type RunStatus = 'ok' | 'partial' | 'failed';

export interface RunSummary {
  runId: number;
  kind: RunKind;
  status: RunStatus;
  seen: number;
  changed: number;
  removed: number;
  message: string | null;
}

export interface SyncLog {
  info(msg: string): void;
  warn(msg: string): void;
}

export interface SyncOptions {
  log?: SyncLog;
  /** Milliseconds since 1970; tests move the clock. */
  now?: () => number;
  pageSize?: number;
  /** A library that comes back with fewer than this share of its titles is not pruned. */
  keepRatio?: number;
  /** The guard applies only to libraries with at least this many titles. */
  guardMin?: number;
}

interface SectionRow {
  id: number;
  jf_id: string;
  jf_name: string;
  status: 'pending' | 'active' | 'hidden' | 'gone';
}

/** Episode items of one series, fetched before its transaction (node:sqlite is synchronous). Its seasons come from the files (T058c). */
interface SeriesChildren {
  episodes: BaseItemDto[];
}

/**
 * T058d — files a series returned from outside its folder, gathered while a library is written.
 * Jellyfin shows the portal account one item for a series in two folders, with the files of both;
 * the other folder's series is listed with the admin key at the end of a full run and written as
 * its own title, and only the files no title took are reported.
 */
interface Leftovers {
  series: { titleId: number; name: string; path: string | null; ids: string[]; hasEpisodes: boolean }[];
  /** Episode items holding at least one of those files, by Jellyfin id. */
  items: Map<string, BaseItemDto>;
  /** Series written from the portal account's list in this library. */
  seen: Set<string>;
}
const newLeftovers = (): Leftovers => ({ series: [], items: new Map(), seen: new Set() });

class RunState {
  seen = 0;
  changed = 0;
  removed = 0;
  notes: string[] = [];
  /** ق-14: the sections where a work was written differently or removed; their folders are built again. */
  touched = new Set<number>();
  /** ق-13.3: the film folders this run put works in or took works from. */
  folders = new Map<string, { section: number; folder: string }>();
  readonly id: number;
  readonly total: number;
  constructor(runId: number, total: number) {
    this.id = runId;
    this.total = total;
  }
}

const silent: SyncLog = { info: () => undefined, warn: () => undefined };
const MARGIN_S = 120; // incremental runs look back a little further than the last start

export class CatalogSync {
  private readonly log: SyncLog;
  private readonly now: () => number;
  private readonly pageSize: number;
  private readonly keepRatio: number;
  private readonly guardMin: number;
  private current: { runId: number; kind: RunKind; done: Promise<RunSummary> } | null = null;
  private readonly db: Db;
  private readonly source: CatalogSource;

  constructor(db: Db, source: CatalogSource, o: SyncOptions = {}) {
    this.db = db;
    this.source = source;
    this.log = o.log ?? silent;
    this.now = o.now ?? Date.now;
    this.pageSize = o.pageSize ?? 500;
    this.keepRatio = o.keepRatio ?? 0.5;
    this.guardMin = o.guardMin ?? 20;
  }

  get running(): { runId: number; kind: RunKind } | null {
    return this.current ? { runId: this.current.runId, kind: this.current.kind } : null;
  }

  private nowS(): number {
    return Math.floor(this.now() / 1000);
  }

  /** Runs left as 'running' by a backend that stopped mid-run. Called once at start-up. */
  recoverInterrupted(): number {
    return Number(
      this.db
        .prepare("UPDATE sync_runs SET status = 'failed', finished_at = ?, message = 'interrupted: the backend stopped during the run' WHERE status = 'running'")
        .run(this.nowS()).changes,
    );
  }

  /** Start time of the last full or incremental run that finished well, or null. */
  watermark(): number | null {
    const r = this.db
      .prepare("SELECT max(started_at) AS t FROM sync_runs WHERE kind IN ('full', 'incremental') AND status IN ('ok', 'partial')")
      .get() as { t: number | null };
    return r.t;
  }

  /** Start time of the last full run that finished well, or null (the boot check uses it). */
  lastFullAt(): number | null {
    const r = this.db.prepare("SELECT max(started_at) AS t FROM sync_runs WHERE kind = 'full' AND status IN ('ok', 'partial')").get() as {
      t: number | null;
    };
    return r.t;
  }

  /**
   * Starts a run and returns its id at once (the admin API answers 202 with it), or null if a
   * run is already going. An incremental run with no earlier good run becomes a full one.
   */
  start(kind: RunKind, o: { source: RunSource; sectionId?: number }): { runId: number; kind: RunKind; done: Promise<RunSummary> } | null {
    if (this.current) return null;
    if (kind === 'section' && o.sectionId === undefined) throw new Error('a section run needs sectionId');
    if (kind === 'incremental' && this.watermark() === null) kind = 'full';
    const since = kind === 'incremental' ? (this.watermark() as number) - MARGIN_S : null;
    const runId = Number(
      (
        this.db
          .prepare('INSERT INTO sync_runs (kind, section_id, source, started_at, progress) VALUES (?, ?, ?, ?, 0) RETURNING id')
          .get(kind, kind === 'section' ? (o.sectionId as number) : null, o.source, this.nowS()) as { id: number }
      ).id,
    );
    // Never rejects: a run that breaks (even the database closing under it at shutdown) ends as a
    // failed summary; the next start-up marks a run it could not record as interrupted.
    const done = this.execute(runId, kind, o.sectionId ?? null, since)
      .catch((err: unknown): RunSummary => {
        const message = err instanceof Error ? err.message : String(err);
        this.log.warn(`catalogue ${kind} sync #${runId} could not finish: ${message}`);
        return { runId, kind, status: 'failed', seen: 0, changed: 0, removed: 0, message };
      })
      .finally(() => {
        this.current = null;
      });
    this.current = { runId, kind, done };
    return { runId, kind, done };
  }

  /** start() and wait; null if another run is going. */
  async run(kind: RunKind, o: { source: RunSource; sectionId?: number }): Promise<RunSummary | null> {
    return (await this.start(kind, o)?.done) ?? null;
  }

  // ------------------------------------------------------------------ the run

  private async execute(runId: number, kind: RunKind, sectionId: number | null, since: number | null): Promise<RunSummary> {
    let st = new RunState(runId, 0);
    let status: RunStatus = 'ok';
    try {
      const sections = await this.syncSections(st, sectionId);
      const targets = sections.filter((s) => s.status !== 'gone' && (sectionId === null || s.id === sectionId));
      if (sectionId !== null && !targets.length) throw new Error(`section ${sectionId} is not in Jellyfin any more`);

      // Counts first, for the progress bar in /admin.
      let total = 0;
      if (kind !== 'incremental') {
        for (const s of targets) {
          const r = await this.source.items({ parentId: s.jf_id, recursive: true, includeItemTypes: TITLE_TYPES, limit: 0 });
          total += r?.TotalRecordCount ?? 0;
        }
      }
      st = Object.assign(new RunState(runId, total), { notes: st.notes });

      for (const s of targets) {
        if (kind === 'incremental') await this.incrementalSection(st, s, since as number);
        else await this.fullSection(st, s);
        this.settleFolders(st);
        this.db.prepare('UPDATE sections SET item_count = (SELECT count(*) FROM titles WHERE section_id = ?), last_synced_at = ?, updated_at = ? WHERE id = ?')
          .run(s.id, this.nowS(), this.nowS(), s.id);
      }
      // ق-14: the folders of the catalogue, for every section of a full run, for those that changed otherwise
      await this.writeFolders(kind === 'incremental' ? [...st.touched] : targets.map((s) => s.id));
      // Every section's counter again, once all are done: a title that sits in two libraries
      // (a library made twice on the same folders, 2026-12-03) is counted in the first and then
      // taken by the second, and a library that is gone from Jellyfin is not synced at all.
      this.db.prepare('UPDATE sections SET item_count = (SELECT count(*) FROM titles WHERE section_id = sections.id) WHERE item_count <> (SELECT count(*) FROM titles WHERE section_id = sections.id)').run();
      // Genres no title uses any more (stamps dropped by names.ts, T058b, or titles gone) leave the
      // filters. A genre that comes back is written again with its default label.
      this.db.prepare('DELETE FROM genres WHERE NOT EXISTS (SELECT 1 FROM title_genres tg WHERE tg.genre_id = genres.id)').run();
      if (st.notes.length) status = 'partial';
    } catch (err) {
      status = 'failed';
      st.notes.push(err instanceof Error ? err.message : String(err));
    }

    const message = st.notes.length ? st.notes.join(' | ').slice(0, 1000) : null;
    this.db
      .prepare(`UPDATE sync_runs SET finished_at = ?, status = ?, progress = CASE WHEN ? = 'failed' THEN progress ELSE 100 END,
                items_seen = ?, items_changed = ?, items_removed = ?, message = ? WHERE id = ?`)
      .run(this.nowS(), status, status, st.seen, st.changed, st.removed, message, runId);
    if (kind === 'full' && status !== 'failed') {
      this.db.prepare('DELETE FROM sync_runs WHERE id NOT IN (SELECT id FROM sync_runs ORDER BY id DESC LIMIT 500)').run();
    }
    const summary: RunSummary = { runId, kind, status, seen: st.seen, changed: st.changed, removed: st.removed, message };
    (status === 'ok' ? this.log.info : this.log.warn)(
      `catalogue ${kind} sync #${runId} ${status}: ${st.seen} seen, ${st.changed} changed, ${st.removed} removed${message ? ` (${message})` : ''}`,
    );
    return summary;
  }

  /** Libraries from Jellyfin -> sections. Returns every section row after the update. */
  private async syncSections(st: RunState, onlyId: number | null): Promise<SectionRow[]> {
    const views = await this.source.views();
    const now = this.nowS();
    const seen = new Set<string>();
    this.db.tx(() => {
      for (const v of views) {
        const jfId = id(v.Id);
        if (!jfId) continue;
        seen.add(jfId);
        const kind = sectionKind(v.CollectionType);
        this.db
          .prepare(`INSERT INTO sections (jf_id, jf_name, jf_collection_type, kind, tab_id, sort_order, status, first_seen_at, updated_at)
                    VALUES (?, ?, ?, ?, (SELECT id FROM tabs WHERE name = ?), (SELECT coalesce(max(sort_order), 0) + 1 FROM sections), 'pending', ?, ?)
                    ON CONFLICT (jf_id) DO UPDATE SET
                      jf_name = excluded.jf_name,
                      jf_collection_type = excluded.jf_collection_type,
                      status = CASE WHEN sections.status = 'gone' THEN 'pending' ELSE sections.status END,
                      updated_at = excluded.updated_at`)
          .run(jfId, v.Name ?? jfId, v.CollectionType ?? null, kind, TAB_FOR_KIND[kind], now, now);
      }
      // No library at all is more likely an account or Jellyfin problem than an empty server.
      if (seen.size === 0) {
        const active = this.db.prepare("SELECT count(*) AS n FROM sections WHERE status <> 'gone'").get() as { n: number };
        if (active.n > 0) {
          st.notes.push('Jellyfin listed no library for the portal account; libraries were kept as they were');
          return;
        }
      }
      if (onlyId === null) {
        const mark = this.db.prepare("UPDATE sections SET status = 'gone', updated_at = ? WHERE id = ?");
        for (const s of this.db.prepare("SELECT id, jf_id FROM sections WHERE status <> 'gone'").all() as { id: number; jf_id: string }[]) {
          if (!seen.has(s.jf_id)) mark.run(now, s.id);
        }
      }
    });
    return this.db.prepare('SELECT id, jf_id, jf_name, status FROM sections ORDER BY sort_order, id').all() as unknown as SectionRow[];
  }

  private async fullSection(st: RunState, s: SectionRow): Promise<void> {
    const before = (this.db.prepare('SELECT count(*) AS n FROM titles WHERE section_id = ?').get(s.id) as { n: number }).n;
    let seenHere = 0;
    const left = newLeftovers();
    for await (const page of this.source.pages(
      { parentId: s.jf_id, recursive: true, includeItemTypes: TITLE_TYPES, fields: TITLE_FIELDS },
      this.pageSize,
    )) {
      seenHere += await this.writePage(st, s, page, left);
    }
    seenHere += await this.adoptHidden(st, s, left);
    this.reportLeftovers(st, left);

    if (before >= this.guardMin && seenHere < before * this.keepRatio) {
      st.notes.push(`"${s.jf_name}": Jellyfin returned ${seenHere} of ${before} titles; nothing was removed (is the NAS reachable?)`);
      return;
    }
    for (const r of this.db.prepare('SELECT DISTINCT file_folder FROM titles WHERE section_id = ? AND seen_run <> ? AND file_folder IS NOT NULL').all(s.id, st.id) as { file_folder: string }[]) {
      this.touchFolder(st, s.id, r.file_folder);
    }
    const removed = this.db.prepare('DELETE FROM titles WHERE section_id = ? AND seen_run <> ?').run(s.id, st.id).changes;
    st.removed += Number(removed);
    if (removed) st.touched.add(s.id);
  }

  /**
   * ق-14.4: the libraries' own folders from Jellyfin (admin key) as the roots; without the key, the
   * folder each section's works share. When Jellyfin does not answer, the folders are left as they
   * are this time (other roots would change their numbers).
   */
  private async writeFolders(sectionIds: number[]): Promise<void> {
    if (!sectionIds.length) return;
    let locations: Map<string, string[]> | null = null;
    if (this.source.virtualFolders && this.source.hasAdminKey) {
      try {
        locations = new Map((await this.source.virtualFolders()).map((v) => [(v.ItemId ?? '').replace(/-/g, '').toLowerCase(), (v.Locations ?? []).filter((l): l is string => typeof l === 'string')]));
      } catch (e) {
        this.log.warn(`catalogue folders not built this time: Jellyfin did not give its libraries (${e instanceof Error ? e.message : String(e)})`);
        return;
      }
    }
    try {
      const built = buildFolders(this.db, sectionIds, locations, this.nowS());
      const changed = built.filter((b) => b.inserted || b.updated || b.deleted);
      if (changed.length) this.log.info(`catalogue folders: ${changed.map((b) => `section ${b.sectionId} ${b.folders} (+${b.inserted} ~${b.updated} -${b.deleted})`).join(', ')}`);
    } catch (e) {
      this.log.warn(`catalogue folders could not be built: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  /** ق-13.3: a folder this run puts a work in or takes one from. */
  private touchFolder(st: RunState, section: number, folder: string | null): void {
    if (folder) st.folders.set(`${section}\n${folder}`, { section, folder });
  }

  /**
   * ق-13.3: the works of a folder whose number of works changed during the run, composed again once
   * the run is done with the section: those written before the last of them came were composed with
   * the count of that moment (a new folder of seven films: the first six took its name). Only a
   * folder a work came into or left is looked at; a full run where nothing moved looks at none.
   */
  private settleFolders(st: RunState): void {
    this.db.tx(() => {
      for (const f of st.folders.values()) {
        for (const t of this.db.prepare('SELECT id FROM titles WHERE section_id = ? AND file_folder = ?').all(f.section, f.folder) as { id: number }[]) {
          refreshSearchText(this.db, t.id);
        }
      }
    });
    st.folders.clear();
  }

  private async incrementalSection(st: RunState, s: SectionRow, since: number): Promise<void> {
    const seriesIds = new Set<string>();
    const left = newLeftovers();
    for await (const page of this.source.pages(
      {
        parentId: s.jf_id,
        recursive: true,
        includeItemTypes: [...TITLE_TYPES, 'Season', 'Episode'],
        fields: TITLE_FIELDS,
        minDateLastSaved: new Date(since * 1000),
      },
      this.pageSize,
    )) {
      const direct: BaseItemDto[] = [];
      for (const it of page) {
        if (it.Type === 'Episode' || it.Type === 'Season') {
          const sid = it.SeriesId ?? (it.Type === 'Season' ? it.ParentId : null);
          if (sid) seriesIds.add(sid);
        } else if (it.Type === 'Series') {
          if (it.Id) seriesIds.add(it.Id);
        } else direct.push(it);
      }
      if (direct.length) await this.writePage(st, s, direct, left);
    }
    // A changed episode refreshes its whole series (the series item itself may be unchanged).
    const ids = [...seriesIds];
    for (let i = 0; i < ids.length; i += 50) {
      const r = await this.source.items({ ids: ids.slice(i, i + 50), fields: TITLE_FIELDS });
      const series = (r?.Items ?? []).filter((x) => x.Type === 'Series');
      if (series.length) await this.writePage(st, s, series, left);
    }
    // No admin list here: a series written by the last full run keeps the files it took.
    this.reportLeftovers(st, left);
  }

  /**
   * T058d: the series the admin key sees in this library and the portal account does not, written
   * as titles of their own from the files their visible twin returned. One request, and only when
   * some files came back from outside their series' folder. Without an admin key, nothing.
   */
  private async adoptHidden(st: RunState, s: SectionRow, left: Leftovers): Promise<number> {
    if (!left.series.length || !this.source.adminSeries) return 0;
    let all: BaseItemDto[] | null;
    try {
      all = await this.source.adminSeries(s.jf_id, TITLE_FIELDS);
    } catch (err) {
      if (err instanceof JellyfinError && err.isDown) throw err;
      st.notes.push(`"${s.jf_name}": the series list could not be read with the admin key (${err instanceof Error ? err.message : String(err)})`);
      return 0;
    }
    if (!all) return 0;
    const pool = [...left.items.values()];
    const hidden = all.filter((x) => x.Type === 'Series' && x.Path && !left.seen.has(id(x.Id) ?? '') && splitEpisodes(x, pool).episodes.length > 0);
    if (!hidden.length) return 0;
    let written = 0;
    this.db.tx(() => {
      for (const h of hidden) if (this.writeTitle(st, s, h, { episodes: pool })) written++;
    });
    st.seen += written;
    return written;
  }

  /** The files no title took: a series that returned them gets a note, and the run is partial. */
  private reportLeftovers(st: RunState, left: Leftovers): void {
    const taken = this.db.prepare('SELECT 1 AS x FROM media_files WHERE jf_source_id = ? AND title_id <> ?');
    for (const x of left.series) {
      const n = x.ids.filter((sid) => !taken.get(sid, x.titleId)).length;
      if (!n) continue;
      st.notes.push(
        `series "${x.name}": ${n} of its files are outside its folder (${x.path ?? 'no path'}) and were left out` + (x.hasEpisodes ? '' : '; it has no episode'),
      );
    }
  }

  /** Writes one page of titles in one transaction. Returns how many titles were written. */
  private async writePage(st: RunState, s: SectionRow, items: BaseItemDto[], left: Leftovers): Promise<number> {
    const children = new Map<string, SeriesChildren | null>();
    for (const it of items) {
      if (it.Type !== 'Series' || !it.Id) continue;
      try {
        children.set(it.Id, { episodes: await this.source.episodes(it.Id, EPISODE_FIELDS) });
      } catch (err) {
        if (err instanceof JellyfinError && err.isDown) throw err;
        children.set(it.Id, null);
        st.notes.push(`series "${it.Name ?? it.Id}": episodes could not be read (${err instanceof Error ? err.message : String(err)})`);
      }
    }
    let written = 0;
    this.db.tx(() => {
      for (const it of items) if (this.writeTitle(st, s, it, it.Id ? children.get(it.Id) : undefined, left)) written++;
    });
    st.seen += written;
    this.db.prepare('UPDATE sync_runs SET items_seen = ?, progress = ? WHERE id = ?')
      .run(st.seen, st.total ? Math.min(99, Math.round((st.seen / st.total) * 1000) / 10) : null, st.id);
    return written;
  }

  /**
   * One title with its files (and for a series: seasons, episodes and their files).
   * children === null: the series' episodes could not be read; its old ones are kept as they are.
   */
  private writeTitle(st: RunState, s: SectionRow, item: BaseItemDto, children: SeriesChildren | null | undefined, left?: Leftovers): boolean {
    const now = this.nowS();
    const row = titleRow(item, now);
    if (!row) return false;

    let files: FileRow[] = [];
    let quality: Quality | null;
    let compat: Compat;
    let lang: { lang: Lang | null; source: 'tracks' | 'filename' | null };
    let split: Split | null = null;

    if (row.kind === 'series') {
      // T058c: episodes from the files under this series' folder, not Jellyfin's episode items.
      split = children ? splitEpisodes(item, children.episodes) : null;
      const firsts = (split?.episodes ?? []).map((e) => e.files[0] as FileRow);
      quality = mostCommon(firsts.map((f) => f.quality));
      compat = worstCompat(firsts.map((f) => f.compat));
      const l = mostCommon(firsts.map((f) => f.lang.lang));
      lang = { lang: l, source: l ? (firsts.find((f) => f.lang.lang === l)?.lang.source ?? null) : null };
    } else {
      files = fileRows(item);
      if (!files.length) return false; // nothing to play (missing or virtual item)
      const order: Quality[] = ['SD', '720p', '1080p', '4K'];
      quality = files.map((f) => f.quality).reduce<Quality | null>((best, q) => (q && (!best || order.indexOf(q) > order.indexOf(best)) ? q : best), null);
      compat = (files[0] as FileRow).compat;
      lang = (files[0] as FileRow).lang;
    }

    const old = this.db.prepare('SELECT id, section_id, jf_etag, search_text, latest_year, file_folder FROM titles WHERE jf_id = ?').get(row.jf_id) as
      | { id: number; section_id: number; jf_etag: string | null; search_text: string; latest_year: number | null; file_folder: string | null }
      | undefined;

    // ق-08: the newest year, and every year the title is listed under. A series whose episodes
    // could not be read this time keeps the years it had (a film's are not looked at: it has its one year).
    const hadYears = old ? this.yearsOf(old.id) : [];
    const years = titleYears(row.kind, row.year, item.Path, split ? split.years : hadYears, new Date(this.now()).getUTCFullYear() + 1);

    // ق-13.3: the folder a film's first file lies in, for its own folder's name in the search.
    const fileFolder = row.kind === 'movie' || row.kind === 'video' ? parentFolder(files.find((f) => f.nas_path)?.nas_path) : null;
    if (fileFolder !== (old?.file_folder ?? null) || (old && old.section_id !== s.id)) {
      this.touchFolder(st, s.id, fileFolder);
      if (old) this.touchFolder(st, old.section_id, old.file_folder);
    }

    // search_text is left out of the UPDATE: rewriting it would rewrite the search index row. It is
    // composed once the files are written (catalog/searchNames.ts, ق-13), and written when it differs.
    const titleId = Number(
      (
        this.db
          .prepare(`INSERT INTO titles (jf_id, section_id, kind, name, original_title, sort_name, year, overview, rating, official_rating,
                      runtime_s, album, artist, poster_tag, backdrop_tag, poster_ratio, added_at, premiere_date, season_count, episode_count,
                      quality, lang_derived, lang_source, compat, search_text, jf_etag, seen_run, updated_at, latest_year, folder, tmdb_id, file_folder)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT (jf_id) DO UPDATE SET
                      section_id = excluded.section_id, kind = excluded.kind, name = excluded.name, original_title = excluded.original_title,
                      sort_name = excluded.sort_name, year = excluded.year, overview = excluded.overview, rating = excluded.rating,
                      official_rating = excluded.official_rating, runtime_s = excluded.runtime_s, album = excluded.album, artist = excluded.artist,
                      poster_tag = excluded.poster_tag, backdrop_tag = excluded.backdrop_tag, poster_ratio = excluded.poster_ratio,
                      added_at = excluded.added_at, premiere_date = excluded.premiere_date, quality = excluded.quality,
                      lang_derived = excluded.lang_derived, lang_source = excluded.lang_source, compat = excluded.compat,
                      jf_etag = excluded.jf_etag, seen_run = excluded.seen_run, updated_at = excluded.updated_at,
                      latest_year = excluded.latest_year, folder = excluded.folder, tmdb_id = excluded.tmdb_id, file_folder = excluded.file_folder
                    RETURNING id`)
          .get(
            row.jf_id, s.id, row.kind, row.name, row.original_title, row.sort_name, row.year, row.overview, row.rating, row.official_rating,
            row.runtime_s, row.album, row.artist, row.poster_tag, row.backdrop_tag, row.poster_ratio, row.added_at, row.premiere_date,
            quality, lang.lang, lang.source, compat, row.search_text, row.jf_etag, st.id, now, years.latest, row.folder, row.tmdb_id, fileFolder,
          ) as { id: number }
      ).id,
    );
    // (a year that moved is a change too: the cards and the year filter show it, and their ETags follow the count)
    const yearsMoved = this.writeYears(titleId, hadYears, years.years);

    this.writeGenres(titleId, row.genres);
    // Files outside the series' folder are left out here (T058c rule 2); another series may take them (T058d).
    if (left && row.kind === 'series') {
      left.seen.add(row.jf_id);
      if (split?.outsideIds.length) {
        left.series.push({ titleId, name: row.name, path: item.Path ?? null, ids: split.outsideIds, hasEpisodes: split.episodes.length > 0 });
        const out = new Set(split.outsideIds);
        for (const ep of children?.episodes ?? []) {
          if (ep.Id && (ep.MediaSources ?? []).some((m) => out.has(id(m.Id) ?? ''))) left.items.set(ep.Id, ep);
        }
      }
    }

    if (row.kind === 'series') {
      if (split) this.writeSeries(st, titleId, split);
    } else {
      for (const f of files) this.writeFile(st, titleId, null, f);
      this.db.prepare('DELETE FROM media_files WHERE title_id = ? AND seen_run <> ?').run(titleId, st.id);
    }
    // ق-13: the search text from the name, the files just written and the owner's other names
    const search = refreshSearchText(this.db, titleId);
    if (!old || old.jf_etag !== row.jf_etag || search?.changed || old.latest_year !== years.latest || yearsMoved) {
      st.changed++;
      st.touched.add(s.id);
      if (old && old.section_id !== s.id) st.touched.add(old.section_id);
    }
    return true;
  }

  private writeSeries(st: RunState, titleId: number, split: Split): void {
    const now = this.nowS();
    const seasonRow = new Map<number, number>();
    for (const se of split.seasons) {
      const r = this.db
        .prepare(`INSERT INTO seasons (jf_id, title_id, number, name, poster_tag, episode_count, seen_run, updated_at)
                  VALUES (?, ?, ?, ?, NULL, ?, ?, ?)
                  ON CONFLICT (jf_id) DO UPDATE SET title_id = excluded.title_id, number = excluded.number, name = excluded.name,
                    poster_tag = NULL, episode_count = excluded.episode_count, seen_run = excluded.seen_run, updated_at = excluded.updated_at
                  RETURNING id`)
        .get(se.jfId, titleId, se.number, se.name, se.episodeCount, st.id, now) as { id: number };
      seasonRow.set(se.number, Number(r.id));
    }

    const epStmt = this.db.prepare(`INSERT INTO episodes (jf_id, title_id, season_id, season_no, number, number_end, name, overview, runtime_s,
                                      image_tag, added_at, sort_key, seen_run, updated_at)
                                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                                    ON CONFLICT (jf_id) DO UPDATE SET title_id = excluded.title_id, season_id = excluded.season_id,
                                      season_no = excluded.season_no, number = excluded.number, number_end = excluded.number_end, name = excluded.name,
                                      overview = excluded.overview, runtime_s = excluded.runtime_s, image_tag = excluded.image_tag,
                                      added_at = excluded.added_at, sort_key = excluded.sort_key, seen_run = excluded.seen_run, updated_at = excluded.updated_at
                                    RETURNING id`);
    split.episodes.forEach((e, index) => {
      const r = epStmt.get(
        e.jfId, titleId, seasonRow.get(e.season) ?? null, e.seasonNo, e.number, e.numberEnd, e.name, e.overview, e.runtimeS, e.imageTag,
        e.addedAt ?? now, index, st.id, now,
      ) as { id: number };
      for (const f of e.files) this.writeFile(st, titleId, Number(r.id), f);
    });

    // What the series no longer has (episodes and their files cascade with their rows).
    this.db.prepare('DELETE FROM media_files WHERE title_id = ? AND seen_run <> ?').run(titleId, st.id);
    this.db.prepare('DELETE FROM episodes WHERE title_id = ? AND seen_run <> ?').run(titleId, st.id);
    this.db.prepare('DELETE FROM seasons WHERE title_id = ? AND seen_run <> ?').run(titleId, st.id);
    this.db.prepare('UPDATE titles SET season_count = ?, episode_count = ? WHERE id = ?').run(seasonRow.size, split.episodes.length, titleId);
  }

  private writeFile(st: RunState, titleId: number, episodeId: number | null, f: FileRow): void {
    this.db
      .prepare(`INSERT INTO media_files (jf_source_id, jf_item_id, title_id, episode_id, version_index, file_name, nas_path, container, size,
                  bitrate, duration_s, video_codec, video_profile, width, height, bit_depth, video_range, interlaced, audio_tracks, subtitle_tracks,
                  streams_known, quality, compat, seen_run, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT (jf_source_id) DO UPDATE SET jf_item_id = excluded.jf_item_id, title_id = excluded.title_id,
                  episode_id = excluded.episode_id, version_index = excluded.version_index, file_name = excluded.file_name,
                  nas_path = excluded.nas_path, container = excluded.container, size = excluded.size, bitrate = excluded.bitrate,
                  duration_s = excluded.duration_s, video_codec = excluded.video_codec, video_profile = excluded.video_profile,
                  width = excluded.width, height = excluded.height, bit_depth = excluded.bit_depth, video_range = excluded.video_range,
                  interlaced = excluded.interlaced, audio_tracks = excluded.audio_tracks, subtitle_tracks = excluded.subtitle_tracks,
                  streams_known = excluded.streams_known, quality = excluded.quality, compat = excluded.compat,
                  seen_run = excluded.seen_run, updated_at = excluded.updated_at`)
      .run(
        f.jf_source_id, f.jf_item_id, titleId, episodeId, f.version_index, f.file_name, f.nas_path, f.container, f.size, f.bitrate, f.duration_s,
        f.video_codec, f.video_profile, f.width, f.height, f.bit_depth, f.video_range, f.interlaced, f.audio_tracks, f.subtitle_tracks,
        f.streams_known, f.quality, f.compat, st.id, this.nowS(),
      );
  }

  private yearsOf(titleId: number): number[] {
    return (this.db.prepare('SELECT year FROM title_years WHERE title_id = ? ORDER BY year').all(titleId) as { year: number }[]).map((r) => Number(r.year));
  }

  /** ق-08: the years a title is listed under. True when they are not the ones it had. */
  private writeYears(titleId: number, had: readonly number[], years: readonly number[]): boolean {
    if (had.length === years.length && had.every((y, i) => y === years[i])) return false;
    this.db.prepare('DELETE FROM title_years WHERE title_id = ?').run(titleId);
    const add = this.db.prepare('INSERT INTO title_years (title_id, year) VALUES (?, ?)');
    for (const y of years) add.run(titleId, y);
    return true;
  }

  private writeGenres(titleId: number, names: string[]): void {
    this.db.prepare('DELETE FROM title_genres WHERE title_id = ?').run(titleId);
    for (const name of names) {
      const g = this.db
        .prepare(`INSERT INTO genres (name, label) VALUES (?, ?)
                  ON CONFLICT (name) DO UPDATE SET name = genres.name
                  RETURNING id`)
        .get(name, GENRE_LABELS[name.toLowerCase()] ?? null) as { id: number };
      this.db.prepare('INSERT OR IGNORE INTO title_genres (title_id, genre_id) VALUES (?, ?)').run(titleId, g.id);
    }
  }
}
