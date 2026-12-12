// T069 — "إدارة الأقسام والترتيب" (FR-1601, FR-1602, FR-1605; contract 6.2; data-model.md "tabs",
// "sections").
//
//   GET    /api/admin/sections          every tab and every section, whatever its status
//   GET    /api/admin/sections/{id}/folders  the first level of its folders, as subscribers would see it (T139.3, ق-15.11)
//   PUT    /api/admin/sections/{id}     display name, icon, kind, tab, status, language badge,
//                                       home row, trending exclusion (any of them)
//   PUT    /api/admin/sections/order    the whole result of a drag: { tabs: [{ id, sectionIds }] }
//   POST   /api/admin/tabs              PUT /api/admin/tabs/{id}   PUT /api/admin/tabs/order
//   DELETE /api/admin/tabs/{id}         only an empty tab
//
// Order: sections.sort_order is ONE sequence over all sections, tab by tab in the tabs' order, then
// the sections without a tab. Every reader (home rows, /api/sections, the CLI) orders by it alone,
// so after any change of order (sections or tabs) the whole sequence is written again.
//
// Only the portal's own tables change: nothing is written to the NAS or to Jellyfin's libraries
// (FR-1605). A section Jellyfin no longer has ("gone") keeps its settings but cannot be activated.
//
// T109 (FR-1503; data-model.md "006_downloads"): the first two levels of the download permission.
// A tab's "download" is on or off for everything under it; a section follows its tab ("inherit"),
// or is "on" or "off" by itself. What a title or an episode adds is in admin/titles.ts, and the rule
// that reads them all in downloads/permission.ts. Both fields are part of the catalogue's version,
// so a button appears or goes on the phones within two seconds of a save.
//
// T110 (FR-1504): the download speed policy of the same two levels, "downloadRate": follow the
// level above ("inherit"), a fixed speed in MB/s (0 = no cap), or a percentage of the video's
// length. Every tab and section answers with what applies to it now and from which level it
// comes ("downloadRateEffective"), so the owner sees what "inherit" means before he changes it.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import { DOWNLOAD_CHOICES, type DownloadChoice } from '../downloads/permission.js';
import { choiceOf, generalPolicy, parseRateChoice, readDownloadSettings, resolveRate, type EffectiveRate, type RateChoice, type RatePolicy } from '../downloads/rate.js';
import { AppError } from '../lib/errors.js';
import { FolderBrowser } from '../catalog/browse.js';

/** Icon names the front end can draw (frontend/src/lib/sectionIcons.tsx has the same list). */
export const SECTION_ICONS = ['film', 'tv', 'sparkles', 'music', 'mic', 'star', 'globe', 'kids', 'theater', 'book', 'ball', 'heart'] as const;
export type SectionIcon = (typeof SECTION_ICONS)[number];

export const KINDS = ['movies', 'series', 'clips', 'audio'] as const;
export const LANG_BADGES = ['subbed', 'dubbed', 'none'] as const;
export const DISPLAY_NAME_MAX = 60;
export const TAB_NAME_MAX = 30;

export interface AdminTab {
  id: number;
  name: string;
  icon: string | null;
  visible: boolean;
  sortOrder: number;
  /** T109: downloads on or off for every section of the tab that follows it. */
  download: boolean;
  /** T110: the tab's own speed policy, and what applies now (its own, else the general setting). */
  downloadRate: RateChoice;
  downloadRateEffective: EffectiveRate;
}
export interface AdminSection {
  id: number;
  jfName: string;
  displayName: string | null;
  icon: string | null;
  kind: string;
  tabId: number | null;
  sortOrder: number;
  status: 'pending' | 'active' | 'hidden' | 'gone';
  langBadge: 'subbed' | 'dubbed' | 'none' | null;
  homeRow: boolean;
  trendingExcluded: boolean;
  /** T139 (ق-15.2, ق-15.10): browsing by folders for subscribers (off until turned on), and the tiles of the years shown. */
  browseFolders: boolean;
  showYears: boolean;
  itemCount: number;
  collectionType: string | null;
  lastSyncedAt: string | null;
  /** T109: inherit = as its tab says (no tab: off). */
  download: DownloadChoice;
  /** T110: the section's own speed policy, and what applies now (its own, else its tab's, else the general setting). */
  downloadRate: RateChoice;
  downloadRateEffective: EffectiveRate;
}

// ------------------------------------------------------------------ reading
const SECTION_COLUMNS = `s.id, s.jf_name, s.display_name, s.icon, s.kind, s.tab_id, s.sort_order, s.status, s.lang_badge,
  s.home_row, s.trending_excluded, s.browse_folders, s.show_years, s.jf_collection_type, s.last_synced_at, s.download, s.download_rate_mode, s.download_rate_value,
  (SELECT tb.download_rate_mode FROM tabs tb WHERE tb.id = s.tab_id) AS tab_rate_mode, (SELECT tb.download_rate_value FROM tabs tb WHERE tb.id = s.tab_id) AS tab_rate_value, (SELECT count(*) FROM titles t WHERE t.section_id = s.id) AS titles`;

interface SectionRow {
  id: number;
  jf_name: string;
  display_name: string | null;
  icon: string | null;
  kind: string;
  tab_id: number | null;
  sort_order: number;
  status: AdminSection['status'];
  lang_badge: AdminSection['langBadge'];
  home_row: number;
  trending_excluded: number;
  browse_folders: number;
  show_years: number;
  jf_collection_type: string | null;
  last_synced_at: number | null;
  download: DownloadChoice;
  download_rate_mode: string;
  download_rate_value: number | null;
  tab_rate_mode: string | null;
  tab_rate_value: number | null;
  titles: number;
}

function section(r: SectionRow, general: RatePolicy): AdminSection {
  const own = choiceOf(r.download_rate_mode, r.download_rate_value);
  return {
    id: Number(r.id),
    jfName: r.jf_name,
    displayName: r.display_name,
    icon: r.icon,
    kind: r.kind,
    tabId: r.tab_id === null ? null : Number(r.tab_id),
    sortOrder: Number(r.sort_order),
    status: r.status,
    langBadge: r.lang_badge,
    homeRow: r.home_row === 1,
    trendingExcluded: r.trending_excluded === 1,
    browseFolders: r.browse_folders === 1,
    showYears: r.show_years === 1,
    itemCount: Number(r.titles),
    collectionType: r.jf_collection_type,
    lastSyncedAt: r.last_synced_at === null ? null : new Date(Number(r.last_synced_at) * 1000).toISOString(),
    download: r.download,
    downloadRate: own,
    downloadRateEffective: resolveRate([['section', own], ['tab', choiceOf(r.tab_rate_mode, r.tab_rate_value)]], general),
  };
}

interface TabRow {
  id: number;
  name: string;
  icon: string | null;
  visible: number;
  sort_order: number;
  download: number;
  download_rate_mode: string;
  download_rate_value: number | null;
}
function tab(r: TabRow, general: RatePolicy): AdminTab {
  const own = choiceOf(r.download_rate_mode, r.download_rate_value);
  return {
    id: Number(r.id), name: r.name, icon: r.icon, visible: r.visible === 1, sortOrder: Number(r.sort_order), download: r.download === 1,
    downloadRate: own,
    downloadRateEffective: resolveRate([['tab', own]], general),
  };
}

const general = (db: Db): RatePolicy => generalPolicy(readDownloadSettings(db));

export function listTabs(db: Db): AdminTab[] {
  const g = general(db);
  return (db.prepare('SELECT id, name, icon, visible, sort_order, download, download_rate_mode, download_rate_value FROM tabs ORDER BY sort_order, id').all() as unknown as TabRow[]).map((r) => tab(r, g));
}
export function listAdminSections(db: Db): AdminSection[] {
  const g = general(db);
  return (db.prepare(`SELECT ${SECTION_COLUMNS} FROM sections s ORDER BY s.sort_order, s.id`).all() as unknown as SectionRow[]).map((r) => section(r, g));
}
function oneSection(db: Db, id: number): AdminSection | null {
  const r = db.prepare(`SELECT ${SECTION_COLUMNS} FROM sections s WHERE s.id = ?`).get(id) as SectionRow | undefined;
  return r ? section(r, general(db)) : null;
}

/**
 * Writes sort_order 1..n over all sections: tab by tab in the tabs' order, then those without a tab.
 * Inside a tab, `inTab` gives the order (a drag); otherwise the current order is kept.
 */
function renumber(db: Db, now: number, inTab?: Map<number | null, number[]>): void {
  const all = db.prepare('SELECT id, tab_id, sort_order FROM sections ORDER BY sort_order, id').all() as { id: number; tab_id: number | null; sort_order: number }[];
  const groups = new Map<number | null, number[]>();
  for (const t of listTabs(db)) groups.set(t.id, []);
  groups.set(null, []);
  for (const s of all) (groups.get(s.tab_id) ?? (groups.get(null) as number[])).push(Number(s.id));
  if (inTab) for (const [k, ids] of inTab) groups.set(k, ids);
  const set = db.prepare('UPDATE sections SET sort_order = ?, updated_at = ? WHERE id = ? AND sort_order <> ?');
  let n = 0;
  for (const ids of groups.values()) for (const id of ids) set.run(++n, now, id, n);
}

// ------------------------------------------------------------------ checks
const nul = <T extends z.ZodType>(t: T) => t.nullable();
// eslint-disable-next-line no-control-regex
const plainText = (max: number) => z.string().transform((s) => s.normalize('NFC').trim()).pipe(z.string().max(max).regex(/^[^\x00-\x1f\x7f]*$/, 'no control characters'));
const icon = z.enum(SECTION_ICONS);
/** { mode, value } of contract 6.2, checked by downloads/rate.ts (the one place that knows the ranges). */
const rateChoice = z.unknown().transform((v, ctx): RateChoice => {
  const r = parseRateChoice(v);
  if (r.ok) return r.choice;
  ctx.addIssue({ code: 'custom', message: r.why });
  return z.NEVER;
});

const sectionPatch = z
  .object({
    displayName: nul(plainText(DISPLAY_NAME_MAX)),
    icon: nul(icon),
    kind: z.enum(KINDS),
    tabId: nul(z.number().int().positive()),
    status: z.enum(['active', 'hidden']),
    langBadge: nul(z.enum(LANG_BADGES)),
    homeRow: z.boolean(),
    trendingExcluded: z.boolean(),
    browseFolders: z.boolean(),
    showYears: z.boolean(),
    download: z.enum(DOWNLOAD_CHOICES),
    downloadRate: rateChoice,
  })
  .partial()
  .strict()
  .refine((o) => Object.keys(o).length > 0, 'nothing to change');

const tabBody = z.object({ name: plainText(TAB_NAME_MAX).pipe(z.string().min(1)), icon: nul(icon).optional(), visible: z.boolean().optional() }).strict();
// a new tab starts with downloads off (ش2): the switch is on the tab once it exists
const tabPatch = tabBody.extend({ download: z.boolean(), downloadRate: rateChoice }).partial().strict().refine((o) => Object.keys(o).length > 0, 'nothing to change');
const sectionOrder = z.object({ tabs: z.array(z.object({ id: nul(z.number().int().positive()), sectionIds: z.array(z.number().int().positive()).max(1000) }).strict()).max(200) }).strict();
const tabOrder = z.object({ ids: z.array(z.number().int().positive()).max(200) }).strict();

/** { field: "why" } from a zod error, for 422 VALIDATION. */
function invalid(e: z.ZodError): AppError {
  const details: Record<string, string> = {};
  for (const i of e.issues) details[i.path.length ? i.path.join('.') : 'body'] ??= i.message;
  return new AppError('VALIDATION', { details });
}
function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw invalid(r.error);
  return r.data;
}
const idParam = (v: string): number => {
  if (!/^\d{1,9}$/.test(v)) throw new AppError('NOT_FOUND', { message: 'غير موجود.' });
  return Number(v);
};
const tabExists = (db: Db, id: number) => db.prepare('SELECT 1 FROM tabs WHERE id = ?').get(id) !== undefined;

// ------------------------------------------------------------------ changes
export type SectionPatch = z.infer<typeof sectionPatch>;

export function updateSection(db: Db, id: number, patch: SectionPatch, now: number): AdminSection {
  return db.tx(() => {
    const cur = oneSection(db, id);
    if (!cur) throw new AppError('NOT_FOUND', { message: 'لا يوجد قسم بهذا الرقم.' });
    if (patch.status && cur.status === 'gone') throw new AppError('CONFLICT', { message: 'هذه المكتبة لم تعد في Jellyfin، فلا تُفعَّل ولا تُخفى.' });
    if (patch.tabId != null && !tabExists(db, patch.tabId)) throw new AppError('VALIDATION', { details: { tabId: 'no such tab' } });
    const cols: [string, unknown][] = [];
    if ('displayName' in patch) cols.push(['display_name', patch.displayName === '' || patch.displayName === undefined ? null : patch.displayName]);
    if ('icon' in patch) cols.push(['icon', patch.icon ?? null]);
    if (patch.kind) cols.push(['kind', patch.kind]);
    if ('tabId' in patch) cols.push(['tab_id', patch.tabId ?? null]);
    if (patch.status) cols.push(['status', patch.status]);
    if ('langBadge' in patch) cols.push(['lang_badge', patch.langBadge ?? null]);
    if (patch.homeRow !== undefined) cols.push(['home_row', patch.homeRow ? 1 : 0]);
    if (patch.trendingExcluded !== undefined) cols.push(['trending_excluded', patch.trendingExcluded ? 1 : 0]);
    if (patch.browseFolders !== undefined) cols.push(['browse_folders', patch.browseFolders ? 1 : 0]);
    if (patch.showYears !== undefined) cols.push(['show_years', patch.showYears ? 1 : 0]);
    if (patch.download) cols.push(['download', patch.download]);
    if (patch.downloadRate) cols.push(['download_rate_mode', patch.downloadRate.mode], ['download_rate_value', patch.downloadRate.value]);
    db.prepare(`UPDATE sections SET ${cols.map(([c]) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...(cols.map(([, v]) => v) as never[]), now, id);
    // A section moved to another tab goes to the end of that tab.
    if ('tabId' in patch && (patch.tabId ?? null) !== cur.tabId) {
      db.prepare('UPDATE sections SET sort_order = (SELECT coalesce(max(sort_order), 0) + 1 FROM sections) WHERE id = ?').run(id);
      renumber(db, now);
    }
    return oneSection(db, id) as AdminSection;
  });
}

export function orderSections(db: Db, groups: { id: number | null; sectionIds: number[] }[], now: number): void {
  db.tx(() => {
    const all = new Set((db.prepare('SELECT id FROM sections').all() as { id: number }[]).map((r) => Number(r.id)));
    const seenTabs = new Set<number | null>();
    const seen = new Set<number>();
    const details: Record<string, string> = {};
    for (const g of groups) {
      if (seenTabs.has(g.id)) details[`tab ${g.id ?? 'none'}`] = 'listed twice';
      seenTabs.add(g.id);
      if (g.id !== null && !tabExists(db, g.id)) details[`tab ${g.id}`] = 'no such tab';
      for (const s of g.sectionIds) {
        if (seen.has(s)) details[`section ${s}`] = 'listed twice';
        else if (!all.has(s)) details[`section ${s}`] = 'no such section';
        seen.add(s);
      }
    }
    for (const s of all) if (!seen.has(s)) details[`section ${s}`] = 'missing';
    if (Object.keys(details).length) throw new AppError('VALIDATION', { details });
    const move = db.prepare('UPDATE sections SET tab_id = ?, updated_at = ? WHERE id = ? AND tab_id IS NOT ?');
    const inTab = new Map<number | null, number[]>();
    for (const g of groups) {
      for (const s of g.sectionIds) move.run(g.id, now, s, g.id);
      inTab.set(g.id, g.sectionIds);
    }
    renumber(db, now, inTab);
  });
}

export function createTab(db: Db, body: { name: string; icon?: string | null | undefined }): AdminTab {
  return db.tx(() => {
    if (db.prepare('SELECT 1 FROM tabs WHERE name = ?').get(body.name)) throw new AppError('VALIDATION', { details: { name: 'a tab with this name exists' } });
    const r = db.prepare('INSERT INTO tabs (name, icon, sort_order) VALUES (?, ?, (SELECT coalesce(max(sort_order), 0) + 1 FROM tabs)) RETURNING id').get(body.name, body.icon ?? null) as { id: number };
    return listTabs(db).find((t) => t.id === Number(r.id)) as AdminTab;
  });
}

export function updateTab(
  db: Db,
  id: number,
  patch: { name?: string | undefined; icon?: string | null | undefined; visible?: boolean | undefined; download?: boolean | undefined; downloadRate?: RateChoice | undefined },
): AdminTab {
  return db.tx(() => {
    if (!tabExists(db, id)) throw new AppError('NOT_FOUND', { message: 'لا يوجد تبويب بهذا الرقم.' });
    if (patch.name !== undefined && db.prepare('SELECT 1 FROM tabs WHERE name = ? AND id <> ?').get(patch.name, id))
      throw new AppError('VALIDATION', { details: { name: 'a tab with this name exists' } });
    if (patch.name !== undefined) db.prepare('UPDATE tabs SET name = ? WHERE id = ?').run(patch.name, id);
    if (patch.icon !== undefined) db.prepare('UPDATE tabs SET icon = ? WHERE id = ?').run(patch.icon, id);
    if (patch.visible !== undefined) db.prepare('UPDATE tabs SET visible = ? WHERE id = ?').run(patch.visible ? 1 : 0, id);
    if (patch.download !== undefined) db.prepare('UPDATE tabs SET download = ? WHERE id = ?').run(patch.download ? 1 : 0, id);
    if (patch.downloadRate) db.prepare('UPDATE tabs SET download_rate_mode = ?, download_rate_value = ? WHERE id = ?').run(patch.downloadRate.mode, patch.downloadRate.value, id);
    return listTabs(db).find((t) => t.id === id) as AdminTab;
  });
}

export function orderTabs(db: Db, ids: number[], now: number): void {
  db.tx(() => {
    const all = listTabs(db).map((t) => t.id);
    if (ids.length !== all.length || new Set(ids).size !== ids.length || !all.every((id) => ids.includes(id)))
      throw new AppError('VALIDATION', { details: { ids: 'every tab exactly once' } });
    const set = db.prepare('UPDATE tabs SET sort_order = ? WHERE id = ?');
    ids.forEach((id, i) => set.run(i + 1, id));
    renumber(db, now);
  });
}

export function deleteTab(db: Db, id: number): void {
  db.tx(() => {
    if (!tabExists(db, id)) throw new AppError('NOT_FOUND', { message: 'لا يوجد تبويب بهذا الرقم.' });
    const n = Number((db.prepare('SELECT count(*) AS n FROM sections WHERE tab_id = ?').get(id) as { n: number }).n);
    if (n > 0) throw new AppError('CONFLICT', { message: `في هذا التبويب ${n} قسم: انقلها إلى تبويب آخر أولاً.`, details: { sections: n } });
    db.prepare('DELETE FROM tabs WHERE id = ?').run(id);
  });
}

// ------------------------------------------------------------------ routes
export interface SectionsDeps {
  db: Db;
  now?: () => number;
}

export function adminSectionRoutes(app: FastifyInstance, d: SectionsDeps): void {
  const nowS = () => Math.floor((d.now ?? Date.now)() / 1000);
  const both = () => ({ tabs: listTabs(d.db), sections: listAdminSections(d.db) });

  app.get('/api/admin/sections', async () => both());

  // T139.3 (ق-15.11): the first level of a section's folders as subscribers would see it, before it is turned on;
  // the years folded are still listed, marked (year: true), so the owner sees what folding hides
  app.get<{ Params: { id: string } }>('/api/admin/sections/:id/folders', async (req) => {
    const id = idParam(req.params.id);
    const s = d.db.prepare('SELECT browse_folders, show_years FROM sections WHERE id = ?').get(id) as { browse_folders: number; show_years: number } | undefined;
    if (!s) throw new AppError('NOT_FOUND', { message: 'لا يوجد قسم بهذا الرقم.' });
    const level = new FolderBrowser(d.db).level(id, null, { key: 'preview', nowS: nowS(), showYears: true });
    const folders = (d.db.prepare('SELECT count(*) AS n FROM catalog_folders WHERE section_id = ?').get(id) as { n: number }).n;
    return { browseFolders: s.browse_folders === 1, showYears: s.show_years === 1, foldersTotal: folders, folders: level.folders };
  });

  app.put('/api/admin/sections/order', async (req) => {
    orderSections(d.db, parse(sectionOrder, req.body).tabs, nowS());
    req.log.info({ admin: req.admin?.username }, 'sections reordered');
    return both();
  });

  app.put<{ Params: { id: string } }>('/api/admin/sections/:id', async (req) => {
    const id = idParam(req.params.id);
    const patch = parse(sectionPatch, req.body);
    const s = updateSection(d.db, id, patch, nowS());
    req.log.info({ admin: req.admin?.username, section: id, fields: Object.keys(patch), ...(patch.download ? { download: patch.download } : {}), ...(patch.downloadRate ? { downloadRate: patch.downloadRate } : {}) }, 'section changed');
    return s;
  });

  app.post('/api/admin/tabs', async (req, reply) => {
    const t = createTab(d.db, parse(tabBody, req.body));
    req.log.info({ admin: req.admin?.username, tab: t.id }, 'tab added');
    return reply.code(201).send(t);
  });

  app.put('/api/admin/tabs/order', async (req) => {
    orderTabs(d.db, parse(tabOrder, req.body).ids, nowS());
    return both();
  });

  app.put<{ Params: { id: string } }>('/api/admin/tabs/:id', async (req) => {
    const id = idParam(req.params.id);
    const patch = parse(tabPatch, req.body);
    const t = updateTab(d.db, id, patch);
    req.log.info({ admin: req.admin?.username, tab: id, fields: Object.keys(patch), ...(patch.download !== undefined ? { download: patch.download } : {}), ...(patch.downloadRate ? { downloadRate: patch.downloadRate } : {}) }, 'tab changed');
    return t;
  });

  app.delete<{ Params: { id: string } }>('/api/admin/tabs/:id', async (req, reply) => {
    deleteTab(d.db, idParam(req.params.id));
    req.log.info({ admin: req.admin?.username, tab: req.params.id }, 'tab deleted');
    return reply.code(204).send();
  });
}
