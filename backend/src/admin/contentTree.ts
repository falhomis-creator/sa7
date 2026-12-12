// T138.1 — Decision ق-14 (FR-1619; contract 6.14): "شجرة المحتوى" in /admin, read-only.
//
// Two views of everything the portal holds and everything the NAS holds, side by side:
//   the subscribers' view   tab -> section -> folders -> works -> seasons/groups -> episodes,
//                           with two branches on top: "على الـ NAS وغير مربوط" and "مربوط وغير ظاهر"
//   the NAS's view          share -> folders, from the picture of the NAS (nas/tree.ts)
// Every node carries the files the NAS has and those the portal has, and a verdict in one sentence
// (ق-14.17). Nothing here asks the NAS or Jellyfin, and nothing here writes (ق-14.20): the actions a
// node offers are the panel's own, each with its own guards (contract 6.6, 6.2, 6.8, 6.13).
//
//   ق-14.18  a folder read as one series: a series whose own folder holds two or more folders of
//            five media files or more each, named neither as a season, a part, a disc, a year nor a
//            number. Said, with what to do on the NAS; nothing is changed.
//   ق-14.19  the portal's files under every NAS folder are counted in memory: at the first ask
//            after a start (and warmed at start), again when the catalogue changed.
//   ق-14.21  works 100 a page; episodes 500 a season at most.

import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import { normalize } from '../db/normalize.js';
import { uncParts } from '../catalog/folders.js';
import { partLike } from '../catalog/searchNames.js';

export const PAGE = 100;
export const EPISODES_MAX = 500;
/** ق-14.18: what makes a folder inside a series' folder a series of its own. */
export const COLLECTIVE_MIN_FILES = 5;
export const COLLECTIVE_MIN_FOLDERS = 2;
const SEARCH_EACH = 20;

export type Tone = 'ok' | 'warn' | 'bad' | 'muted';
export interface Verdict {
  code:
    | 'visible' | 'section_off' | 'hidden' | 'partial' | 'not_in_portal' | 'unlinked' | 'has_libraries' | 'collective'
    | 'ignored' | 'unread' | 'pending' | 'empty' | 'none';
  text: string;
  tone: Tone;
}
export type NodeKind = 'branch' | 'group' | 'tab' | 'section' | 'folder' | 'title' | 'season' | 'episode' | 'nas';
export interface TreeNode {
  ref: string;
  kind: NodeKind;
  name: string;
  /** A short second line: the section's state, a work's kind and year, a library. */
  sub: string | null;
  leaf: boolean;
  /** Files on the NAS under it, and files the portal has under it; null when not known. */
  nas: number | null;
  portal: number | null;
  verdict: Verdict;
}
export interface Page {
  items: TreeNode[];
  next: number | null;
}
export type Action =
  | { type: 'reread'; folder: string }
  | { type: 'openNasFolders'; nasFolderId: number }
  | { type: 'scanNew' }
  | { type: 'syncFolder'; sectionId: number; path: string }
  | { type: 'syncLibrary'; sectionId: number }
  | { type: 'activateSection'; sectionId: number }
  | { type: 'unhide'; titleId: string }
  | { type: 'fixTitle'; titleId: string };
export interface NodeDetail {
  node: TreeNode;
  /** The refs from the top of its view down to it (for opening the tree there). */
  path: string[];
  view: 'portal' | 'nas';
  /** For the owner only (د2): the folder on the NAS. */
  nasPath: string | null;
  facts: { label: string; value: string }[];
  guidance: string | null;
  actions: Action[];
}

const V = {
  visible: (): Verdict => ({ code: 'visible', text: 'ظاهر في البوابة', tone: 'ok' }),
  sectionOff: (): Verdict => ({ code: 'section_off', text: 'في البوابة، لكن قسمه غير مفعّل للمشتركين', tone: 'warn' }),
  hidden: (): Verdict => ({ code: 'hidden', text: 'مخفي من الإدارة', tone: 'warn' }),
  partial: (missing: number): Verdict => ({ code: 'partial', text: `جزئي: ينقص البوابة ${counted(missing, FILES)} من ملفات الـ NAS`, tone: 'warn' }),
  notInPortal: (): Verdict => ({ code: 'not_in_portal', text: 'مربوط بمكتبة، ولم يصل البوابة شيء منه', tone: 'bad' }),
  unlinked: (): Verdict => ({ code: 'unlinked', text: 'غير مربوط: لا يقع في أي مكتبة', tone: 'bad' }),
  hasLibraries: (): Verdict => ({ code: 'has_libraries', text: 'فيه مجلدات مربوطة بمكتبات', tone: 'muted' }),
  collective: (): Verdict => ({ code: 'collective', text: 'مجلد جامع قُرئ مسلسلاً واحداً', tone: 'warn' }),
  ignored: (): Verdict => ({ code: 'ignored', text: 'مستثنى من القراءة', tone: 'muted' }),
  unread: (): Verdict => ({ code: 'unread', text: 'لم يُقرأ في آخر صورة', tone: 'warn' }),
  pending: (): Verdict => ({ code: 'pending', text: 'لم تصله قراءة الصورة بعد', tone: 'muted' }),
  empty: (): Verdict => ({ code: 'empty', text: 'لا ملفات يقرؤها Jellyfin', tone: 'muted' }),
  none: (): Verdict => ({ code: 'none', text: '', tone: 'muted' }),
};

/** "sa7-05/sa7/المسرحيات" for "\\host\sa7-05\SA7\المسرحيات"; null when it is not on a share. */
export function keyOf(path: string | null | undefined): string | null {
  const parts = uncParts(path);
  return parts ? parts.join('/').normalize('NFC').toLowerCase() : null;
}
const ancestors = (key: string): string[] => {
  const out: string[] = [];
  for (let i = key.indexOf('/'); i > 0; i = key.indexOf('/', i + 1)) out.push(key.slice(0, i));
  return out;
};
/** A number with its counted word by the rules of Arabic (as frontend/src/lib/format.ts). */
interface Forms { one: string; two: string; few: string; many: string; unit: string; none: string }
const grouped = new Intl.NumberFormat('en-US');
export function counted(n: number, f: Forms): string {
  if (n === 0) return f.none;
  if (n === 1) return f.one;
  if (n === 2) return f.two;
  const r = n % 100;
  return `${grouped.format(n)} ${r >= 3 && r <= 10 ? f.few : r <= 2 ? f.unit : f.many}`;
}
const WORKS: Forms = { one: 'عمل واحد', two: 'عملان', few: 'أعمال', many: 'عملاً', unit: 'عمل', none: 'لا أعمال' };
const SECTIONS: Forms = { one: 'قسم واحد', two: 'قسمان', few: 'أقسام', many: 'قسماً', unit: 'قسم', none: 'لا أقسام' };
const FOLDERS: Forms = { one: 'مجلد واحد', two: 'مجلدان', few: 'مجلدات', many: 'مجلداً', unit: 'مجلد', none: 'لا مجلدات' };
const FILES: Forms = { one: 'ملف واحد', two: 'ملفان', few: 'ملفات', many: 'ملفاً', unit: 'ملف', none: 'لا ملفات' };
const EPISODES: Forms = { one: 'حلقة واحدة', two: 'حلقتان', few: 'حلقات', many: 'حلقة', unit: 'حلقة', none: 'لا حلقات' };
const SERIES: Forms = { one: 'مسلسل واحد', two: 'مسلسلان', few: 'مسلسلات', many: 'مسلسلاً', unit: 'مسلسل', none: 'لا مسلسلات' };
const COPIES: Forms = { one: 'نسخة واحدة', two: 'نسختان', few: 'نسخ', many: 'نسخة', unit: 'نسخة', none: 'لا نسخ' };
const KIND_LABEL: Record<string, string> = { movie: 'فيلم', series: 'مسلسل', video: 'مقطع', audio: 'صوت' };
const STATUS_LABEL: Record<string, string> = { active: 'مفعّل', pending: 'بانتظار التفعيل', hidden: 'مخفي', gone: 'لم يعد في Jellyfin' };

interface NasRow {
  id: number;
  parent_id: number | null;
  path_key: string;
  name: string;
  path: string;
  status: string;
  media_here: number;
  audio_here: number;
  other_here: number;
  dirs_here: number;
  media_total: number;
  libraries: string | null;
  is_location: number;
  gone_at: number | null;
  listed_at: number | null;
}
interface SectionInfo {
  id: number;
  name: string;
  jf_name: string;
  status: string;
  tab_id: number | null;
}
interface TitleRow {
  id: number;
  jf_id: string;
  kind: string;
  name: string;
  year: number | null;
  section_id: number;
  folder: string | null;
  catalog_folder_id: number | null;
  hidden: number | null;
  hidden_until: number | null;
}
const TITLE_COLUMNS = 't.id, t.jf_id, t.kind, t.name, t.year, t.section_id, t.folder, t.catalog_folder_id, o.hidden, o.hidden_until';
const TITLE_FROM = 'FROM titles t LEFT JOIN title_overrides o ON o.title_jf_id = t.jf_id';

export class ContentTree {
  private readonly db: Db;
  private readonly now: () => number;
  private portal: { token: string; counts: Map<string, number>; builtAt: number } | null = null;
  private nasInfo: { token: string; locationAncestors: Set<string>; unlinkedTop: number[]; collective: Map<number, string[]>; collectiveKeys: Map<string, string[]> } | null = null;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.now = now;
  }

  private nowS(): number {
    return Math.floor(this.now() / 1000);
  }

  // ---------------------------------------------------------------- ق-14.19: the counts in memory

  private catalogToken(): string {
    // cheap on every node: the files change only by a sync, and a sync adds rows (ids grow) or ends (a run)
    const r = this.db.prepare("SELECT (SELECT coalesce(max(id), 0) FROM sync_runs WHERE status <> 'running') AS run, (SELECT coalesce(max(id), 0) FROM media_files) AS files").get() as { run: number; files: number };
    return `${r.run}:${r.files}`;
  }

  /** The portal's files under every folder by its key; built at the first ask, again when the catalogue changed. */
  portalCounts(): Map<string, number> {
    const token = this.catalogToken();
    if (this.portal?.token === token) return this.portal.counts;
    const counts = new Map<string, number>();
    for (const r of this.db.prepare('SELECT nas_path FROM media_files WHERE nas_path IS NOT NULL').iterate() as Iterable<{ nas_path: string }>) {
      const parts = uncParts(r.nas_path);
      if (!parts) continue;
      let key = '';
      for (let n = 0; n < parts.length - 1; n++) {
        key = n === 0 ? (parts[0] as string).normalize('NFC').toLowerCase() : `${key}/${(parts[n] as string).normalize('NFC').toLowerCase()}`;
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
    }
    this.portal = { token, counts, builtAt: this.now() };
    return counts;
  }

  /** At start (ق-14.19): so the first page after a restart does not wait for the count. */
  warm(): void {
    this.portalCounts();
    this.nas();
  }

  private nasToken(): string {
    const r = this.db.prepare("SELECT coalesce(max(id), 0) AS run FROM nas_tree_runs WHERE status <> 'running'").get() as { run: number };
    return `${r.run}:${this.catalogToken()}`;
  }

  /** What the picture says beyond one row: the folders above a library's folder, the highest unlinked folders, the folders read as one series. */
  private nas(): { locationAncestors: Set<string>; unlinkedTop: number[]; collective: Map<number, string[]>; collectiveKeys: Map<string, string[]> } {
    const token = this.nasToken();
    if (this.nasInfo?.token === token) return this.nasInfo;
    const rows = this.db.prepare('SELECT id, parent_id, path_key, name, media_total, libraries, is_location, status FROM nas_tree WHERE gone_at IS NULL').all() as unknown as NasRow[];
    const locationAncestors = new Set<string>();
    for (const r of rows) if (r.is_location) for (const a of ancestors(r.path_key)) locationAncestors.add(a);
    const unlinked = (r: NasRow) => r.libraries === null && r.media_total > 0 && r.status !== 'ignored' && !locationAncestors.has(r.path_key) && !r.is_location;
    const byId = new Map(rows.map((r) => [r.id, r]));
    const unlinkedTop = rows
      .filter((r) => unlinked(r) && !(r.parent_id !== null && byId.has(r.parent_id) && unlinked(byId.get(r.parent_id) as NasRow)))
      .sort((a, b) => b.media_total - a.media_total || (a.path_key < b.path_key ? -1 : 1))
      .map((r) => r.id);
    // ق-14.18: a series' own folder holding folders that are series of their own
    const seriesByFolder = new Map<string, number[]>();
    for (const t of this.db.prepare("SELECT id, folder FROM titles WHERE kind = 'series' AND folder IS NOT NULL").all() as { id: number; folder: string }[]) {
      const k = keyOf(t.folder);
      if (k) seriesByFolder.set(k, [...(seriesByFolder.get(k) ?? []), t.id]);
    }
    const inner = new Map<string, string[]>();
    for (const r of rows) {
      if (r.parent_id === null || r.media_total < COLLECTIVE_MIN_FILES) continue;
      const parent = byId.get(r.parent_id);
      if (!parent || !seriesByFolder.has(parent.path_key)) continue;
      const name = r.name.trim();
      // no letters: a year or a number
      if ((name.match(/\p{L}/gu)?.length ?? 0) < 2 || partLike(name)) continue;
      inner.set(parent.path_key, [...(inner.get(parent.path_key) ?? []), name]);
    }
    const collective = new Map<number, string[]>();
    const collectiveKeys = new Map<string, string[]>();
    for (const [k, names] of inner) {
      if (names.length < COLLECTIVE_MIN_FOLDERS) continue;
      names.sort((a, b) => a.localeCompare(b, 'ar'));
      collectiveKeys.set(k, names);
      for (const id of seriesByFolder.get(k) ?? []) collective.set(id, names);
    }
    this.nasInfo = { token, locationAncestors, unlinkedTop, collective, collectiveKeys };
    return this.nasInfo;
  }

  // ---------------------------------------------------------------- verdicts

  private sections(): Map<number, SectionInfo> {
    return new Map((this.db.prepare("SELECT id, coalesce(display_name, jf_name) AS name, jf_name, status, tab_id FROM sections WHERE status <> 'gone'").all() as unknown as SectionInfo[]).map((s) => [s.id, s]));
  }
  private sectionsOfLibraries(libraries: string | null): SectionInfo[] {
    if (!libraries) return [];
    const names = new Set(JSON.parse(libraries) as string[]);
    return [...this.sections().values()].filter((s) => names.has(s.jf_name));
  }
  private nasRow(key: string): NasRow | undefined {
    return this.db.prepare('SELECT * FROM nas_tree WHERE path_key = ? AND gone_at IS NULL').get(key) as unknown as NasRow | undefined;
  }

  /** A folder of the picture: what it holds against what the portal holds. */
  private nasVerdict(r: NasRow, portal: number): Verdict {
    if (r.status === 'ignored') return V.ignored();
    if (r.status === 'unread') return V.unread();
    if (r.status === 'pending' && r.listed_at === null) return V.pending();
    if (r.media_total === 0) return V.empty();
    const info = this.nas();
    if (r.libraries === null) return info.locationAncestors.has(r.path_key) ? V.hasLibraries() : V.unlinked();
    if (portal === 0) return V.notInPortal();
    const secs = this.sectionsOfLibraries(r.libraries);
    if (secs.length && secs.every((s) => s.status !== 'active')) return V.sectionOff();
    if (info.collectiveKeys.has(r.path_key)) return V.collective();
    if (portal < r.media_total) return V.partial(r.media_total - portal);
    return V.visible();
  }
  private titleVerdict(t: TitleRow, sec: SectionInfo | undefined, nas: number | null, portal: number): Verdict {
    if (t.hidden === 1 || (t.hidden_until !== null && t.hidden_until > this.nowS())) return V.hidden();
    if (!sec || sec.status !== 'active') return V.sectionOff();
    if (this.nas().collective.has(t.id)) return V.collective();
    if (nas !== null && nas > portal) return V.partial(nas - portal);
    return V.visible();
  }

  // ---------------------------------------------------------------- nodes

  private nasNode(r: NasRow): TreeNode {
    const portal = this.portalCounts().get(r.path_key) ?? 0;
    const libs = r.libraries ? (JSON.parse(r.libraries) as string[]).join('، ') : null;
    return {
      ref: `nas:${r.id}`, kind: 'nas', name: r.name, sub: r.is_location ? `مسار مكتبة: ${libs}` : libs,
      leaf: r.dirs_here === 0 || r.status === 'ignored', nas: r.media_total, portal, verdict: this.nasVerdict(r, portal),
    };
  }
  private sectionNode(s: SectionInfo): TreeNode {
    const r = this.db
      .prepare('SELECT count(*) AS titles, (SELECT count(*) FROM media_files f JOIN titles t ON t.id = f.title_id WHERE t.section_id = ?) AS files FROM titles WHERE section_id = ?')
      .get(s.id, s.id) as { titles: number; files: number };
    const roots = this.db.prepare('SELECT path_key FROM catalog_folders WHERE section_id = ? AND depth = 0').all(s.id) as { path_key: string }[];
    const nasTotals = roots.map((x) => this.nasRow(x.path_key)?.media_total ?? null);
    const nas = nasTotals.length && nasTotals.every((n) => n !== null) ? (nasTotals as number[]).reduce((a, b) => a + b, 0) : null;
    const verdict = s.status !== 'active' ? { ...V.sectionOff(), text: `القسم ${STATUS_LABEL[s.status] ?? s.status}: لا يراه المشتركون` } : nas !== null && nas > r.files ? V.partial(nas - r.files) : V.visible();
    return { ref: `section:${s.id}`, kind: 'section', name: s.name, sub: `${counted(r.titles, WORKS)} · ${STATUS_LABEL[s.status] ?? s.status}`, leaf: r.titles === 0, nas, portal: r.files, verdict };
  }
  private folderNode(f: { id: number; section_id: number; path_key: string; display_name: string; name: string; titles_total: number; files_total: number; pass_through: number }): TreeNode {
    const sec = this.sections().get(f.section_id);
    const nas = this.nasRow(f.path_key)?.media_total ?? null;
    const verdict = !sec || sec.status !== 'active' ? V.sectionOff() : nas !== null && nas > f.files_total ? V.partial(nas - f.files_total) : V.visible();
    return {
      ref: `folder:${f.id}`, kind: 'folder', name: f.display_name, sub: `${counted(f.titles_total, WORKS)}${f.display_name !== f.name ? ` · اسم المجلد «${f.name}»` : ''}${f.pass_through ? ' · يُتجاوز في العرض' : ''}`,
      leaf: f.titles_total === 0, nas, portal: f.files_total, verdict,
    };
  }
  private titleNode(t: TitleRow): TreeNode {
    const sec = this.sections().get(t.section_id);
    const portal = (this.db.prepare('SELECT count(*) AS n FROM media_files WHERE title_id = ?').get(t.id) as { n: number }).n;
    const k = t.kind === 'series' ? keyOf(t.folder) : null;
    const nas = k ? (this.nasRow(k)?.media_total ?? null) : null;
    return {
      ref: `title:${t.jf_id}`, kind: 'title', name: t.name, sub: `${KIND_LABEL[t.kind] ?? t.kind}${t.year ? ` · ${t.year}` : ''}`,
      leaf: t.kind !== 'series', nas, portal, verdict: this.titleVerdict(t, sec, nas, portal),
    };
  }

  // ---------------------------------------------------------------- children

  children(ref: string, offset = 0): Page {
    const page = (items: TreeNode[], more: boolean): Page => ({ items, next: more ? offset + PAGE : null });
    const [kind, id] = ref.includes(':') ? [ref.slice(0, ref.indexOf(':')), ref.slice(ref.indexOf(':') + 1)] : [ref, ''];
    switch (kind) {
      case 'root': {
        const info = this.nas();
        const hidden = this.hiddenCounts();
        const items: TreeNode[] = [
          { ref: 'branch:unlinked', kind: 'branch', name: 'على الـ NAS وغير مربوط', sub: counted(info.unlinkedTop.length, FOLDERS), leaf: info.unlinkedTop.length === 0, nas: null, portal: null, verdict: info.unlinkedTop.length ? V.unlinked() : V.none() },
          { ref: 'branch:hidden', kind: 'branch', name: 'مربوط وغير ظاهر', sub: `أقسام غير مفعّلة: ${hidden.sections} · أعمال مخفية: ${hidden.titles} · مجلدات جامعة: ${hidden.collective}`, leaf: hidden.sections + hidden.titles + hidden.collective === 0, nas: null, portal: null, verdict: hidden.sections + hidden.titles + hidden.collective ? { ...V.sectionOff(), text: 'ما لا يراه المشتركون وهو في البوابة' } : V.none() },
        ];
        for (const t of this.db.prepare('SELECT id, name FROM tabs ORDER BY sort_order, id').all() as { id: number; name: string }[]) {
          const n = (this.db.prepare("SELECT count(*) AS n FROM sections WHERE tab_id = ? AND status <> 'gone'").get(t.id) as { n: number }).n;
          if (n) items.push({ ref: `tab:${t.id}`, kind: 'tab', name: t.name, sub: counted(n, SECTIONS), leaf: false, nas: null, portal: null, verdict: V.none() });
        }
        const loose = (this.db.prepare("SELECT count(*) AS n FROM sections WHERE tab_id IS NULL AND status <> 'gone'").get() as { n: number }).n;
        if (loose) items.push({ ref: 'notab', kind: 'tab', name: 'أقسام بلا تبويب', sub: counted(loose, SECTIONS), leaf: false, nas: null, portal: null, verdict: V.none() });
        return page(items, false);
      }
      case 'tab':
      case 'notab': {
        const rows = (kind === 'tab'
          ? this.db.prepare("SELECT id FROM sections WHERE tab_id = ? AND status <> 'gone' ORDER BY sort_order, id").all(Number(id))
          : this.db.prepare("SELECT id FROM sections WHERE tab_id IS NULL AND status <> 'gone' ORDER BY sort_order, id").all()) as { id: number }[];
        const secs = this.sections();
        return page(rows.map((r) => this.sectionNode(secs.get(r.id) as SectionInfo)), false);
      }
      case 'section': {
        const sid = Number(id);
        const folders = offset === 0 ? this.db.prepare('SELECT id, section_id, path_key, display_name, name, titles_total, files_total, pass_through FROM catalog_folders WHERE section_id = ? AND depth = 0 ORDER BY lo').all(sid) : [];
        const titles = this.db.prepare(`SELECT ${TITLE_COLUMNS} ${TITLE_FROM} WHERE t.section_id = ? AND t.catalog_folder_id IS NULL ORDER BY t.sort_name, t.id LIMIT ? OFFSET ?`).all(sid, PAGE + 1, offset) as unknown as TitleRow[];
        return page([...(folders as Parameters<ContentTree['folderNode']>[0][]).map((f) => this.folderNode(f)), ...titles.slice(0, PAGE).map((t) => this.titleNode(t))], titles.length > PAGE);
      }
      case 'folder': {
        const fid = Number(id);
        const folders = offset === 0 ? this.db.prepare('SELECT id, section_id, path_key, display_name, name, titles_total, files_total, pass_through FROM catalog_folders WHERE parent_id = ? ORDER BY lo').all(fid) : [];
        const titles = this.db.prepare(`SELECT ${TITLE_COLUMNS} ${TITLE_FROM} WHERE t.catalog_folder_id = ? ORDER BY t.sort_name, t.id LIMIT ? OFFSET ?`).all(fid, PAGE + 1, offset) as unknown as TitleRow[];
        return page([...(folders as Parameters<ContentTree['folderNode']>[0][]).map((f) => this.folderNode(f)), ...titles.slice(0, PAGE).map((t) => this.titleNode(t))], titles.length > PAGE);
      }
      case 'title': {
        const seasons = this.db
          .prepare('SELECT s.id, s.name, s.number, (SELECT count(*) FROM episodes e WHERE e.season_id = s.id) AS episodes FROM seasons s JOIN titles t ON t.id = s.title_id WHERE t.jf_id = ? ORDER BY s.number, s.id')
          .all(id) as { id: number; name: string; number: number | null; episodes: number }[];
        return page(seasons.map((s) => ({ ref: `season:${s.id}`, kind: 'season', name: s.name, sub: counted(s.episodes, EPISODES), leaf: s.episodes === 0, nas: null, portal: null, verdict: V.none() })), false);
      }
      case 'season': {
        const eps = this.db
          .prepare('SELECT e.jf_id, e.name, e.number, (SELECT count(*) FROM media_files f WHERE f.episode_id = e.id) AS files FROM episodes e WHERE e.season_id = ? ORDER BY e.sort_key, e.id LIMIT ?')
          .all(Number(id), EPISODES_MAX) as { jf_id: string; name: string; number: number | null; files: number }[];
        return page(eps.map((e) => ({ ref: `episode:${e.jf_id}`, kind: 'episode', name: e.name, sub: e.files > 1 ? counted(e.files, COPIES) : null, leaf: true, nas: null, portal: e.files, verdict: V.none() })), false);
      }
      case 'nasroot': {
        const rows = this.db.prepare('SELECT * FROM nas_tree WHERE parent_id IS NULL AND gone_at IS NULL ORDER BY path_key').all() as unknown as NasRow[];
        return page(rows.map((r) => this.nasNode(r)), false);
      }
      case 'nas': {
        const rows = this.db.prepare('SELECT * FROM nas_tree WHERE parent_id = ? AND gone_at IS NULL ORDER BY name LIMIT ? OFFSET ?').all(Number(id), PAGE + 1, offset) as unknown as NasRow[];
        return page(rows.slice(0, PAGE).map((r) => this.nasNode(r)), rows.length > PAGE);
      }
      case 'branch': {
        if (id === 'unlinked') {
          const ids = this.nas().unlinkedTop.slice(offset, offset + PAGE + 1);
          const rows = ids.map((i) => this.db.prepare('SELECT * FROM nas_tree WHERE id = ?').get(i) as unknown as NasRow).filter(Boolean);
          return page(rows.slice(0, PAGE).map((r) => this.nasNode(r)), rows.length > PAGE);
        }
        if (id === 'hidden') {
          const h = this.hiddenCounts();
          return page(
            [
              { ref: 'group:sections', kind: 'group', name: 'أقسام غير مفعّلة', sub: counted(h.sections, SECTIONS), leaf: h.sections === 0, nas: null, portal: null, verdict: V.none() },
              { ref: 'group:hidden', kind: 'group', name: 'أعمال مخفية من الإدارة', sub: counted(h.titles, WORKS), leaf: h.titles === 0, nas: null, portal: null, verdict: V.none() },
              { ref: 'group:collective', kind: 'group', name: 'مجلدات جامعة قُرئ كل منها مسلسلاً واحداً', sub: counted(h.collective, SERIES), leaf: h.collective === 0, nas: null, portal: null, verdict: V.none() },
            ] satisfies TreeNode[],
            false,
          );
        }
        return page([], false);
      }
      case 'group': {
        if (id === 'sections') {
          const secs = [...this.sections().values()].filter((s) => s.status !== 'active');
          return page(secs.map((s) => this.sectionNode(s)), false);
        }
        if (id === 'hidden') {
          const rows = this.db.prepare(`SELECT ${TITLE_COLUMNS} ${TITLE_FROM} WHERE o.hidden = 1 OR o.hidden_until > ? ORDER BY t.sort_name LIMIT ? OFFSET ?`).all(this.nowS(), PAGE + 1, offset) as unknown as TitleRow[];
          return page(rows.slice(0, PAGE).map((t) => this.titleNode(t)), rows.length > PAGE);
        }
        if (id === 'collective') {
          const ids = [...this.nas().collective.keys()].slice(offset, offset + PAGE + 1);
          const rows = ids.map((i) => this.db.prepare(`SELECT ${TITLE_COLUMNS} ${TITLE_FROM} WHERE t.id = ?`).get(i) as unknown as TitleRow).filter(Boolean);
          return page(rows.slice(0, PAGE).map((t) => this.titleNode(t)), rows.length > PAGE);
        }
        return page([], false);
      }
      default:
        return page([], false);
    }
  }

  private hiddenCounts(): { sections: number; titles: number; collective: number } {
    return {
      sections: [...this.sections().values()].filter((s) => s.status !== 'active').length,
      titles: (this.db.prepare('SELECT count(*) AS n FROM title_overrides WHERE hidden = 1 OR hidden_until > ?').get(this.nowS()) as { n: number }).n,
      collective: this.nas().collective.size,
    };
  }

  // ---------------------------------------------------------------- one node, in full

  private portalPathOfFolder(folderId: number): string[] {
    const chain: string[] = [];
    let f = this.db.prepare('SELECT id, parent_id, section_id FROM catalog_folders WHERE id = ?').get(folderId) as { id: number; parent_id: number | null; section_id: number } | undefined;
    const sectionId = f?.section_id;
    while (f) {
      chain.unshift(`folder:${f.id}`);
      f = f.parent_id === null ? undefined : (this.db.prepare('SELECT id, parent_id, section_id FROM catalog_folders WHERE id = ?').get(f.parent_id) as typeof f);
    }
    return sectionId === undefined ? chain : [...this.portalPathOfSection(sectionId), ...chain];
  }
  private portalPathOfSection(sectionId: number): string[] {
    const s = this.sections().get(sectionId);
    if (!s) return [];
    return ['root', s.tab_id === null ? 'notab' : `tab:${s.tab_id}`, `section:${s.id}`];
  }
  private nasPathOf(id: number): string[] {
    const chain: string[] = [];
    let r = this.db.prepare('SELECT id, parent_id FROM nas_tree WHERE id = ?').get(id) as { id: number; parent_id: number | null } | undefined;
    while (r) {
      chain.unshift(`nas:${r.id}`);
      r = r.parent_id === null ? undefined : (this.db.prepare('SELECT id, parent_id FROM nas_tree WHERE id = ?').get(r.parent_id) as typeof r);
    }
    return ['nasroot', ...chain];
  }

  /** The actions of a folder on the NAS (ق-14.20: the panel's own). */
  private folderActions(r: NasRow | undefined, portal: number, out: Action[]): string | null {
    if (!r || r.status === 'ignored') return null;
    out.push({ type: 'reread', folder: r.path_key });
    if (r.libraries === null && r.media_total > 0 && !this.nas().locationAncestors.has(r.path_key)) {
      const watched = this.db.prepare('SELECT id FROM nas_folders WHERE path_key = ? AND gone_at IS NULL').get(r.path_key) as { id: number } | undefined;
      if (watched) {
        out.push({ type: 'openNasFolders', nasFolderId: watched.id });
        return 'هذا المجلد في صفحة «مجلدات الـ NAS»: «ربط ومزامنة» هناك يضيفه إلى مكتبته ويُظهره في البوابة.';
      }
      // a folder under an unlinked one: the look of ق-02 knows its highest unlinked parent
      const top = ancestors(r.path_key).reverse().map((k) => this.db.prepare('SELECT id FROM nas_folders WHERE path_key = ? AND gone_at IS NULL').get(k) as { id: number } | undefined).find(Boolean);
      if (top) {
        out.push({ type: 'openNasFolders', nasFolderId: top.id });
        return 'المجلد الأعلى منه غير المربوط في صفحة «مجلدات الـ NAS»: «ربط ومزامنة» هناك يربطه بما فيه.';
      }
      out.push({ type: 'scanNew' });
      return 'فحص المجلدات الجديدة لم يسجّل هذا المجلد بعد: «فحص المجلدات الجديدة الآن» ثم «ربط ومزامنة» من صفحة «مجلدات الـ NAS».';
    }
    const secs = this.sectionsOfLibraries(r.libraries);
    if (secs.length && portal < r.media_total) {
      const s = secs[0] as SectionInfo;
      out.push({ type: 'syncFolder', sectionId: s.id, path: r.path }, { type: 'syncLibrary', sectionId: s.id });
    }
    for (const s of secs) if (s.status !== 'active') out.push({ type: 'activateSection', sectionId: s.id });
    return null;
  }

  node(ref: string): NodeDetail | null {
    const [kind, id] = ref.includes(':') ? [ref.slice(0, ref.indexOf(':')), ref.slice(ref.indexOf(':') + 1)] : [ref, ''];
    const actions: Action[] = [];
    const facts: { label: string; value: string }[] = [];
    let guidance: string | null = null;
    if (kind === 'nas') {
      const r = this.db.prepare('SELECT * FROM nas_tree WHERE id = ? AND gone_at IS NULL').get(Number(id)) as unknown as NasRow | undefined;
      if (!r) return null;
      const node = this.nasNode(r);
      facts.push(
        { label: 'على الـ NAS (هو وما تحته)', value: String(r.media_total) },
        { label: 'في البوابة', value: String(node.portal ?? 0) },
        { label: 'ملفات فيه مباشرة', value: `${r.media_here}${r.audio_here ? ` (منها صوت: ${r.audio_here})` : ''}` },
        ...(r.other_here ? [{ label: 'لا يقرؤها Jellyfin أو لم تكتمل', value: String(r.other_here) }] : []),
        { label: 'مجلدات فيه مباشرة', value: String(r.dirs_here) },
        { label: 'المكتبات', value: r.libraries ? (JSON.parse(r.libraries) as string[]).join('، ') : '—' },
      );
      guidance = this.folderActions(r, node.portal ?? 0, actions);
      if (node.verdict.code === 'collective') guidance = this.collectiveGuidance(r.path_key);
      return { node, path: this.nasPathOf(r.id), view: 'nas', nasPath: r.path, facts, guidance, actions };
    }
    if (kind === 'section') {
      const s = this.sections().get(Number(id));
      if (!s) return null;
      const node = this.sectionNode(s);
      facts.push({ label: 'الاسم في Jellyfin', value: s.jf_name }, { label: 'الحالة', value: STATUS_LABEL[s.status] ?? s.status });
      if (s.status !== 'active') actions.push({ type: 'activateSection', sectionId: s.id });
      actions.push({ type: 'syncLibrary', sectionId: s.id });
      return { node, path: this.portalPathOfSection(s.id), view: 'portal', nasPath: null, facts, guidance: null, actions };
    }
    if (kind === 'folder') {
      const f = this.db.prepare('SELECT id, section_id, path_key, path, display_name, name, titles_total, files_total, titles_here, pass_through FROM catalog_folders WHERE id = ?').get(Number(id)) as
        | { id: number; section_id: number; path_key: string; path: string; display_name: string; name: string; titles_total: number; files_total: number; titles_here: number; pass_through: number }
        | undefined;
      if (!f) return null;
      const node = this.folderNode(f);
      facts.push(
        { label: 'الاسم على الـ NAS', value: f.name },
        { label: 'أعمال فيه / تحته', value: `${f.titles_here} / ${f.titles_total}` },
        { label: 'ملفات البوابة / الـ NAS', value: `${f.files_total} / ${node.nas ?? '؟'}` },
      );
      const r = this.nasRow(f.path_key);
      guidance = this.folderActions(r, f.files_total, actions);
      const s = this.sections().get(f.section_id);
      if (s && s.status !== 'active' && !actions.some((a) => a.type === 'activateSection')) actions.push({ type: 'activateSection', sectionId: s.id });
      return { node, path: this.portalPathOfFolder(f.id), view: 'portal', nasPath: f.path, facts, guidance, actions };
    }
    if (kind === 'title') {
      const t = this.db.prepare(`SELECT ${TITLE_COLUMNS} ${TITLE_FROM} WHERE t.jf_id = ?`).get(id) as unknown as TitleRow | undefined;
      if (!t) return null;
      const node = this.titleNode(t);
      const sec = this.sections().get(t.section_id);
      facts.push({ label: 'القسم', value: sec ? `${sec.name} (${STATUS_LABEL[sec.status] ?? sec.status})` : '—' }, { label: 'ملفاته في البوابة', value: String(node.portal ?? 0) });
      const k = t.kind === 'series' ? keyOf(t.folder) : null;
      const r = k ? this.nasRow(k) : undefined;
      if (r) facts.push({ label: 'ملفات مجلده على الـ NAS', value: String(r.media_total) });
      if (node.verdict.code === 'hidden') actions.push({ type: 'unhide', titleId: t.jf_id });
      if (sec && sec.status !== 'active') actions.push({ type: 'activateSection', sectionId: sec.id });
      if (r) {
        actions.push({ type: 'reread', folder: r.path_key });
        if (node.portal !== null && r.media_total > node.portal && sec) actions.push({ type: 'syncFolder', sectionId: sec.id, path: r.path });
      }
      actions.push({ type: 'fixTitle', titleId: t.jf_id });
      if (node.verdict.code === 'collective' && k) guidance = this.collectiveGuidance(k);
      const path = t.catalog_folder_id !== null ? this.portalPathOfFolder(t.catalog_folder_id) : this.portalPathOfSection(t.section_id);
      return { node, path: [...path, ref], view: 'portal', nasPath: r?.path ?? t.folder, facts, guidance, actions };
    }
    return null;
  }

  private collectiveGuidance(key: string): string {
    const names = this.nas().collectiveKeys.get(key) ?? [];
    return `Jellyfin قرأ هذا المجلد مسلسلاً واحداً، وفيه مسلسلات: ${names.slice(0, 8).join('، ')}${names.length > 8 ? '…' : ''}. البحث يجدها بأسمائها. الحل الدائم على الـ NAS: انقل مجلداتها مستوى واحداً إلى أعلى، بجانب هذا المجلد، ثم «مزامنة مكتبة». المسلسلات المنقولة أعمال جديدة: يضيع منها «أكمل المشاهدة» والمفضلة.`;
  }

  // ---------------------------------------------------------------- search

  search(text: string): { node: TreeNode; path: string[]; view: 'portal' | 'nas' }[] {
    const q = normalize(text);
    if (q.length < 2) return [];
    const like = `%${q}%`;
    const out: { node: TreeNode; path: string[]; view: 'portal' | 'nas' }[] = [];
    const titles = this.db.prepare(`SELECT ${TITLE_COLUMNS} ${TITLE_FROM} WHERE t.search_text LIKE ? ORDER BY length(t.name), t.name LIMIT ?`).all(like, SEARCH_EACH) as unknown as TitleRow[];
    for (const t of titles) {
      const path = t.catalog_folder_id !== null ? this.portalPathOfFolder(t.catalog_folder_id) : this.portalPathOfSection(t.section_id);
      out.push({ node: this.titleNode(t), path: [...path, `title:${t.jf_id}`], view: 'portal' });
    }
    let folders = 0;
    for (const f of this.db.prepare('SELECT id, section_id, path_key, display_name, name, titles_total, files_total, pass_through FROM catalog_folders ORDER BY depth, lo').iterate() as Iterable<Parameters<ContentTree['folderNode']>[0]>) {
      if (!normalize(f.display_name).includes(q) && !normalize(f.name).includes(q)) continue;
      out.push({ node: this.folderNode(f), path: this.portalPathOfFolder(f.id), view: 'portal' });
      if (++folders >= SEARCH_EACH) break;
    }
    const nas = this.db.prepare('SELECT * FROM nas_tree WHERE gone_at IS NULL AND search_name LIKE ? ORDER BY length(path_key) LIMIT ?').all(like, SEARCH_EACH) as unknown as NasRow[];
    for (const r of nas) out.push({ node: this.nasNode(r), path: this.nasPathOf(r.id), view: 'nas' });
    return out;
  }

  // ---------------------------------------------------------------- the summary

  summary() {
    const info = this.nas();
    const h = this.hiddenCounts();
    const nasFiles = (this.db.prepare('SELECT coalesce(sum(media_total), 0) AS n FROM nas_tree WHERE parent_id IS NULL AND gone_at IS NULL').get() as { n: number }).n;
    const portalFiles = (this.db.prepare('SELECT count(*) AS n FROM media_files').get() as { n: number }).n;
    const unlinkedFiles = info.unlinkedTop.reduce((a, i) => a + ((this.db.prepare('SELECT media_total FROM nas_tree WHERE id = ?').get(i) as { media_total: number } | undefined)?.media_total ?? 0), 0);
    const last = this.db.prepare("SELECT status, finished_at FROM nas_tree_runs WHERE status <> 'running' ORDER BY id DESC LIMIT 1").get() as { status: string; finished_at: number | null } | undefined;
    this.portalCounts();
    return {
      nasFiles,
      portalFiles,
      unlinked: { folders: info.unlinkedTop.length, files: unlinkedFiles },
      hidden: h,
      picture: last ? { status: last.status, at: last.finished_at === null ? null : new Date(last.finished_at * 1000).toISOString() } : null,
      countedAt: this.portal ? new Date(this.portal.builtAt).toISOString() : null,
    };
  }
}

// ---------------------------------------------------------------- the routes (contract 6.14)

const REF = /^(root|notab|nasroot|tab:\d{1,9}|section:\d{1,9}|folder:\d{1,12}|title:[0-9a-f]{32}|season:\d{1,12}|nas:\d{1,12}|branch:(unlinked|hidden)|group:(sections|hidden|collective))$/;
const NODE_REF = /^(section:\d{1,9}|folder:\d{1,12}|title:[0-9a-f]{32}|nas:\d{1,12})$/;

export function contentTreeRoutes(app: FastifyInstance, tree: ContentTree): void {
  app.get('/api/admin/tree/summary', async () => tree.summary());
  app.get<{ Querystring: { ref?: string; offset?: string } }>('/api/admin/tree/children', async (req) => {
    const ref = req.query.ref ?? 'root';
    const offset = req.query.offset ?? '0';
    if (!REF.test(ref) || !/^\d{1,7}$/.test(offset)) throw new AppError('VALIDATION', { details: { ref: 'a node of the tree', offset: 'a number' } });
    return tree.children(ref, Number(offset));
  });
  app.get<{ Querystring: { ref?: string } }>('/api/admin/tree/node', async (req) => {
    const ref = req.query.ref ?? '';
    if (!NODE_REF.test(ref)) throw new AppError('VALIDATION', { details: { ref: 'a section, a folder, a work or a folder of the NAS' } });
    const d = tree.node(ref);
    if (!d) throw new AppError('NOT_FOUND', { message: 'لم تعد هذه العقدة في الشجرة. حدّث الصفحة.' });
    return d;
  });
  app.get<{ Querystring: { q?: string } }>('/api/admin/tree/search', async (req) => ({ items: tree.search((req.query.q ?? '').slice(0, 120)) }));
}
