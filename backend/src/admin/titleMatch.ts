// Decision ق-07 — "تصحيح المطابقة": the owner corrects the internet identity (TMDB) of one film or
// series from the admin panel, without opening Jellyfin (contract 6.6; FR-1608).
//
// Who matches: Jellyfin, not the portal. At a scan its TMDB provider searches by the folder's
// name, with a year only when the folder is named "Name (2026)", and takes TMDB's FIRST answer
// (TmdbSeriesProvider.GetMetadata, read in the source of 10.11.11): no year from the folder above,
// no language. Two series with alike names are told apart by nothing. The portal cannot change
// that search; it can correct its outcome:
//
//   GET  /api/admin/titles/{id}/match          what the title is matched to now, its folder and
//                                              the year folder it lies in, and the last correction
//   POST /api/admin/titles/{id}/match/search   { name?, year?, tmdbId? } -> candidates, asked of TMDB
//                                              through Jellyfin (POST /Items/RemoteSearch/Series|Movie)
//   POST /api/admin/titles/{id}/match          { tmdbId } -> 202: Jellyfin is given that identity
//                                              (POST /Items/RemoteSearch/Apply/{itemId}) and fetches
//                                              the title again; then the catalogue's quick sync
//                                              brings it, and the result says what changed
//
// The year: taken from the year folder above the title's folder ("…\2026\<series>"), offered as
// the search's year, and used to put the candidates of that year first (for a series Jellyfin does
// not pass a year to TMDB at all). The language: Jellyfin's answers do not carry it, so candidates
// cannot be ordered by it here (data-model.md ق-07.4 says what would).
// Nothing is written to the NAS. One correction runs at a time; its result is kept in memory.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { normalizeJellyfinId } from '../config.js';
import type { Db } from '../db/db.js';
import { JellyfinError, type JellyfinClient } from '../jellyfin/client.js';
import { fileName } from '../jellyfin/mapping.js';
import { folderTitle } from '../jellyfin/names.js';
import type { BaseItemDto, RemoteSearchResult } from '../jellyfin/types.js';
import { AppError } from '../lib/errors.js';
import { yearNamedFolders } from '../nas/ops.js';

export type YearFit = 'same' | 'near' | 'other';
export interface Candidate {
  tmdbId: string;
  name: string;
  year: number | null;
  overview: string | null;
  /** A small picture on TMDB's own server (image.tmdb.org, width 185), or null. */
  imageUrl: string | null;
  /** Against the year folder (or the year asked for); null when there is no year to compare with. */
  yearFit: YearFit | null;
  /** The identity the title has now. */
  current: boolean;
}
export interface MatchResult {
  status: 'ok' | 'partial' | 'failed';
  message: string;
  tmdbId: string;
  before: { tmdbId: string | null; name: string | null; year: number | null };
  /** As Jellyfin has the title after the correction; null when it could not be read. */
  after: { name: string | null; originalTitle: string | null; year: number | null; pictureChanged: boolean } | null;
  /** The catalogue took it: the title's year and picture in the portal are Jellyfin's. */
  synced: boolean;
  at: string;
  by: string | null;
}
export interface MatchInfo {
  supported: boolean;
  /** Arabic: why this title has no internet identity to correct. */
  reason: string | null;
  kind: string;
  name: string;
  year: number | null;
  library: string;
  /** What Jellyfin holds now. */
  jellyfinName: string | null;
  originalTitle: string | null;
  tmdbId: string | null;
  /** The name Jellyfin searched by: the title's folder (a film: its file). */
  folderName: string | null;
  path: string | null;
  /** The year folder above it: one year, or a few ("2021-2022"). */
  folderYears: { from: number; to: number } | null;
  running: boolean;
  last: MatchResult | null;
}

/** The year folder a title lies in: the nearest folder above its own that is named as a year, at most three up. */
export function folderYears(path: string | null | undefined): { from: number; to: number } | null {
  const segs = (path ?? '').split(/[\\/]+/).filter(Boolean);
  for (let i = segs.length - 2; i >= Math.max(0, segs.length - 4); i -= 1) {
    const name = segs[i] as string;
    if (!yearNamedFolders([name]).length) continue;
    const digits = name.trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
    const from = Number(digits.slice(0, 4));
    const tail = /(\d{2,4})\s*$/.exec(digits.slice(4))?.[1];
    let to = tail === undefined ? from : tail.length === 4 ? Number(tail) : Math.floor(from / 100) * 100 + Number(tail);
    if (to < from) to = from;
    return { from, to };
  }
  return null;
}

const fitOf = (year: number | null, want: { from: number; to: number } | null): YearFit | null => {
  if (!want) return null;
  if (year === null) return 'other';
  if (year >= want.from && year <= want.to) return 'same';
  return year >= want.from - 1 && year <= want.to + 1 ? 'near' : 'other';
};
const RANK: Record<YearFit, number> = { same: 0, near: 1, other: 2 };
export const MAX_CANDIDATES = 20;

/** Jellyfin's answers as candidates: those of the wanted year first, TMDB's own order kept inside each group. */
export function toCandidates(results: readonly RemoteSearchResult[], want: { from: number; to: number } | null, currentId: string | null): Candidate[] {
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const r of results) {
    const tmdbId = Object.entries(r.ProviderIds ?? {}).find(([k]) => k.toLowerCase() === 'tmdb')?.[1];
    if (!tmdbId || !/^\d{1,10}$/.test(tmdbId) || seen.has(tmdbId)) continue;
    seen.add(tmdbId);
    const premiere = /^(\d{4})-/.exec(r.PremiereDate ?? '')?.[1];
    const year = r.ProductionYear ?? (premiere ? Number(premiere) : null);
    const image = r.ImageUrl ?? '';
    out.push({
      tmdbId,
      name: (r.Name ?? '').trim() || tmdbId,
      year,
      overview: r.Overview ? r.Overview.trim().slice(0, 400) || null : null,
      // a small one: Jellyfin hands the full-size picture, megabytes each
      imageUrl: /^https:\/\/image\.tmdb\.org\/t\/p\/[a-z0-9]+\/[\w.-]+$/i.test(image) ? image.replace(/\/t\/p\/[a-z0-9]+\//i, '/t/p/w185/') : null,
      yearFit: fitOf(year, want),
      current: tmdbId === currentId,
    });
  }
  return out
    .map((c, i) => ({ c, i }))
    .sort((a, b) => (a.c.yearFit && b.c.yearFit ? RANK[a.c.yearFit] - RANK[b.c.yearFit] : 0) || a.i - b.i)
    .map((x) => x.c)
    .slice(0, MAX_CANDIDATES);
}

export type MatchJellyfin = Pick<JellyfinClient, 'hasAdminKey' | 'itemAsAdmin' | 'remoteSearch' | 'applyRemoteMatch'>;
export interface MatchCatalog {
  readonly running: unknown;
  start(kind: 'incremental', o: { source: 'admin' }): { runId: number; done: Promise<unknown> } | null;
}
export interface MatcherOptions {
  db: Db;
  jf: MatchJellyfin;
  catalog: MatchCatalog;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: { info: (s: string) => void; warn: (s: string) => void };
}

interface TitleRow {
  id: number;
  jf_id: string;
  kind: string;
  name: string;
  year: number | null;
  poster_tag: string | null;
  library: string;
}
const ITEM_FIELDS = ['ProviderIds', 'Path', 'OriginalTitle'];
const tmdbOf = (item: Pick<BaseItemDto, 'ProviderIds'> | RemoteSearchResult | null): string | null => Object.entries(item?.ProviderIds ?? {}).find(([k]) => k.toLowerCase() === 'tmdb')?.[1] ?? null;
const refuse = (message: string): AppError => new AppError('CONFLICT', { message });
const down = (e: unknown): AppError => new AppError('JELLYFIN_DOWN', { message: 'Jellyfin لا يجيب الآن. حاول بعد دقائق.', cause: e });
/** How long a sync that already runs is waited for before ours, and between two looks. */
export const SYNC_WAIT_MS = 120_000;
export const SYNC_POLL_MS = 2_000;

export class TitleMatcher {
  private readonly o: MatcherOptions;
  private readonly now: () => number;
  private current: string | null = null;
  private readonly last = new Map<string, MatchResult>();
  /** The background work of the running correction (the tests wait for it). */
  done: Promise<void> = Promise.resolve();

  constructor(o: MatcherOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
  }

  private title(id: string): TitleRow {
    const jfId = normalizeJellyfinId(id);
    const t = jfId
      ? (this.o.db.prepare('SELECT t.id, t.jf_id, t.kind, t.name, t.year, t.poster_tag, s.jf_name AS library FROM titles t JOIN sections s ON s.id = t.section_id WHERE t.jf_id = ?').get(jfId) as unknown as TitleRow | undefined)
      : undefined;
    if (!t) throw new AppError('NOT_FOUND', { message: 'لا يوجد عمل بهذا المعرّف.' });
    return t;
  }

  /** Why a title cannot be corrected, or null. */
  private unsupported(t: TitleRow): string | null {
    if (t.kind !== 'series' && t.kind !== 'movie') return 'هذا القسم لا يأخذ بياناته من الإنترنت (مقاطع أو صوتيات): اسمه من ملفه، ولا مطابقة تُصحَّح.';
    if (!this.o.jf.hasAdminKey) return 'مفتاح Jellyfin الإداري غير مضبوط في .env.';
    return null;
  }

  private async item(t: TitleRow): Promise<BaseItemDto> {
    let item: BaseItemDto | null;
    try {
      item = await this.o.jf.itemAsAdmin(t.jf_id, ITEM_FIELDS);
    } catch (e) {
      throw down(e);
    }
    if (!item) throw refuse('هذا العمل لم يعد في Jellyfin. اضغط «مزامنة سريعة» من «تحديث المكتبة».');
    return item;
  }

  private folderName(t: TitleRow, item: BaseItemDto): string {
    // a series was searched by its folder's name; a film by its file's, without a year in brackets at its end
    if (t.kind === 'series') return folderTitle(item.Path);
    const file = fileName(item.Path).replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[._]+/g, ' ').trim();
    return file.replace(/\s*[[(]?(?:19|20)\d{2}[\])]?\s*$/, '').trim() || file;
  }

  async info(id: string): Promise<MatchInfo> {
    const t = this.title(id);
    const base = { kind: t.kind, name: t.name, year: t.year === null ? null : Number(t.year), library: t.library, running: this.current === t.jf_id, last: this.last.get(t.jf_id) ?? null };
    const reason = this.unsupported(t);
    if (reason) return { ...base, supported: false, reason, jellyfinName: null, originalTitle: null, tmdbId: null, folderName: null, path: null, folderYears: null };
    const item = await this.item(t);
    return {
      ...base,
      supported: true,
      reason: null,
      jellyfinName: item.Name ?? null,
      originalTitle: item.OriginalTitle ?? null,
      tmdbId: tmdbOf(item),
      folderName: this.folderName(t, item),
      path: item.Path ?? null,
      folderYears: folderYears(item.Path),
    };
  }

  /**
   * Candidates from TMDB through Jellyfin. With tmdbId: that entry alone. Else by name (the
   * folder's name unless one is given) and year (the year folder's unless one is given; null: none).
   */
  async search(id: string, q: { name?: string | undefined; year?: number | null | undefined; tmdbId?: string | undefined }): Promise<{ query: { name: string | null; year: number | null; tmdbId: string | null }; candidates: Candidate[] }> {
    const t = this.title(id);
    const reason = this.unsupported(t);
    if (reason) throw refuse(reason);
    const item = await this.item(t);
    const folder = folderYears(item.Path);
    const kind = t.kind === 'series' ? 'Series' : 'Movie';
    let results: RemoteSearchResult[];
    let query: { name: string | null; year: number | null; tmdbId: string | null };
    let want = folder;
    try {
      if (q.tmdbId) {
        query = { name: null, year: null, tmdbId: q.tmdbId };
        results = (await this.o.jf.remoteSearch(kind, t.jf_id, { tmdbId: q.tmdbId })).filter((r) => tmdbOf(r) === q.tmdbId);
      } else {
        const name = (q.name ?? '').trim() || this.folderName(t, item);
        const year = q.year === undefined ? (folder && folder.from === folder.to ? folder.from : null) : q.year;
        if (year !== null) want = { from: year, to: year };
        query = { name, year, tmdbId: null };
        results = await this.o.jf.remoteSearch(kind, t.jf_id, { name, ...(year !== null ? { year } : {}) });
      }
    } catch (e) {
      if (e instanceof JellyfinError && !e.isDown && e.kind !== 'auth') throw refuse(`Jellyfin لم يُجرِ البحث: ${e.message.slice(0, 200)}`);
      throw down(e);
    }
    return { query, candidates: toCandidates(results, want, tmdbOf(item)) };
  }

  /** Checks, then starts the correction; what it did is read with info(). */
  async apply(id: string, tmdbId: string, admin: string | null): Promise<{ started: true }> {
    if (this.current !== null) throw refuse('تصحيح مطابقة آخر جارٍ الآن، انتظر انتهاءه.');
    const t = this.title(id);
    const reason = this.unsupported(t);
    if (reason) throw refuse(reason);
    this.current = t.jf_id;
    let started = false;
    try {
      const item = await this.item(t);
      // The entry must exist on TMDB as a series (or a film): the two are numbered apart, and an
      // identity that leads nowhere would leave the title with no text and no picture.
      const found = (await this.search(id, { tmdbId })).candidates[0];
      if (!found) throw refuse(`لا ${t.kind === 'series' ? 'مسلسل' : 'فيلم'} على TMDB بالرقم ${tmdbId}. تأكد من الرقم، ومن أنه رقم ${t.kind === 'series' ? 'مسلسل (tv) لا فيلم' : 'فيلم (movie) لا مسلسل'}.`);
      const before = { tmdbId: tmdbOf(item), name: item.Name ?? null, year: item.ProductionYear ?? null, picture: item.ImageTags?.Primary ?? null };
      this.o.log?.info(`title match: "${t.name}" (${t.jf_id}) from TMDB ${before.tmdbId ?? 'none'} to ${tmdbId} "${found.name}" (by ${admin ?? '?'})`);
      this.done = this.run(t, found, before, admin)
        .catch((e: unknown) => this.finish(t, { status: 'failed', message: `حدث خطأ غير متوقع: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`, tmdbId, before, after: null, synced: false }, admin))
        .finally(() => {
          this.current = null;
        });
      started = true;
      return { started: true };
    } finally {
      if (!started) this.current = null;
    }
  }

  private finish(t: TitleRow, r: Omit<MatchResult, 'at' | 'by' | 'before'> & { before: MatchResult['before'] & { picture?: string | null } }, admin: string | null): void {
    const { picture: _picture, ...before } = r.before;
    const result: MatchResult = { ...r, before, at: new Date(this.now()).toISOString(), by: admin };
    this.last.delete(t.jf_id);
    this.last.set(t.jf_id, result);
    for (const k of this.last.keys()) {
      if (this.last.size <= 50) break;
      this.last.delete(k);
    }
    (result.status === 'ok' ? this.o.log?.info : this.o.log?.warn)?.(`title match: "${t.name}" ${result.status}: ${result.message}`);
  }

  private async run(t: TitleRow, pick: Candidate, before: { tmdbId: string | null; name: string | null; year: number | null; picture: string | null }, admin: string | null): Promise<void> {
    const { jf, catalog, db } = this.o;
    const sleep = this.o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const base = { tmdbId: pick.tmdbId, before };
    let slow: string | null = null;
    try {
      await jf.applyRemoteMatch(t.jf_id, { tmdbId: pick.tmdbId, name: pick.name, year: pick.year });
    } catch (e) {
      // no answer in time is not a refusal: Jellyfin may still be fetching a long series
      if (e instanceof JellyfinError && e.kind === 'timeout') slow = 'Jellyfin لم يُنهِ جلب البيانات في المهلة، وقد يكون ما زال يجلب.';
      else return this.finish(t, { ...base, status: 'failed', message: `Jellyfin لم يقبل الهوية الجديدة: ${e instanceof Error ? e.message.slice(0, 200) : String(e)}`, after: null, synced: false }, admin);
    }
    let item: BaseItemDto | null = null;
    try {
      item = await jf.itemAsAdmin(t.jf_id, ITEM_FIELDS);
    } catch {
      // read below as "not known"
    }
    if (!item || tmdbOf(item) !== pick.tmdbId) {
      return this.finish(t, { ...base, status: 'failed', message: slow ?? 'Jellyfin قبل الطلب لكن العمل لا يحمل الهوية الجديدة. لم يتغير شيء في البوابة.', after: null, synced: false }, admin);
    }
    const after = { name: item.Name ?? null, originalTitle: item.OriginalTitle ?? null, year: item.ProductionYear ?? null, pictureChanged: (item.ImageTags?.Primary ?? null) !== before.picture };

    // the catalogue's quick sync: only what Jellyfin saved since the last one, which now holds this title
    const inPortal = (): boolean => {
      const row = db.prepare('SELECT year, poster_tag FROM titles WHERE id = ?').get(t.id) as { year: number | null; poster_tag: string | null } | undefined;
      return !!row && (row.poster_tag ?? null) === (item?.ImageTags?.Primary ?? null) && (row.year === null ? null : Number(row.year)) === (item?.ProductionYear ?? null);
    };
    let synced = false;
    for (let attempt = 0; attempt < 2 && !synced; attempt += 1) {
      for (let waited = 0; catalog.running && waited < SYNC_WAIT_MS; waited += SYNC_POLL_MS) await sleep(SYNC_POLL_MS);
      const run = catalog.running ? null : catalog.start('incremental', { source: 'admin' });
      if (run) await run.done;
      synced = inPortal();
      if (!synced && attempt === 0) await sleep(SYNC_POLL_MS);
    }
    const what = `صار العمل «${after.name ?? pick.name}»${after.year ? ` (${after.year})` : ''} على TMDB رقم ${pick.tmdbId}`;
    if (slow) return this.finish(t, { ...base, status: 'partial', message: `${what}. ${slow} اضغط «مزامنة سريعة» بعد دقائق لتأخذ البوابة بقية الحلقات.`, after, synced }, admin);
    if (!synced) return this.finish(t, { ...base, status: 'partial', message: `${what} في Jellyfin، والبوابة لم تأخذه بعد: تأخذه المزامنة السريعة التالية (كل 15 دقيقة)، أو اضغطها من «تحديث المكتبة».`, after, synced }, admin);
    return this.finish(t, { ...base, status: 'ok', message: `${what}، وأخذته البوابة.`, after, synced }, admin);
  }
}

export function titleMatchRoutes(app: FastifyInstance, d: { matcher: TitleMatcher }): void {
  app.get<{ Params: { id: string } }>('/api/admin/titles/:id/match', async (req) => d.matcher.info(req.params.id));

  const searchBody = z
    .object({ name: z.string().trim().min(1).max(200).optional(), year: z.number().int().min(1900).max(2100).nullable().optional(), tmdbId: z.string().regex(/^\d{1,10}$/).optional() })
    .strict();
  app.post<{ Params: { id: string } }>('/api/admin/titles/:id/match/search', async (req) => {
    const b = searchBody.safeParse(req.body ?? {});
    if (!b.success) throw new AppError('VALIDATION', { message: 'اكتب اسماً، أو سنة بين 1900 و2100، أو رقم TMDB (أرقام فقط).', details: { name: 'text', year: '1900-2100 or null', tmdbId: 'digits' } });
    return d.matcher.search(req.params.id, b.data);
  });

  const applyBody = z.object({ tmdbId: z.string().regex(/^\d{1,10}$/) }).strict();
  app.post<{ Params: { id: string } }>('/api/admin/titles/:id/match', async (req, reply) => {
    const b = applyBody.safeParse(req.body ?? {});
    if (!b.success) throw new AppError('VALIDATION', { message: 'رقم TMDB أرقام فقط.', details: { tmdbId: 'digits' } });
    await d.matcher.apply(req.params.id, b.data.tmdbId, req.admin?.username ?? null);
    return reply.code(202).send({ started: true });
  });
}
