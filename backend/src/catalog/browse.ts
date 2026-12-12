// T139.1 — Decision ق-15 (FR-1619; contract 3.4): a section browsed by its folders, for subscribers.
//
// The folders are the catalogue's (catalog_folders, built by the sync: 020_folders). Opening a
// folder shows its folders as tiles above the works under it; the works keep the sort, the genre
// and the year (ق-15.1, ق-15.4). Nothing here reads the NAS or asks Jellyfin.
//
//   ق-15.5  a section's only root is the section itself; a folder at the depth of a share
//           (sa7-05) is never shown: what is under it stands in its place (د2)
//   ق-15.6  a folder with one folder under it and no work (pass_through) is not seen: its tile
//           opens the first folder below it with a choice in it, and keeps the upper name
//   ق-15.7  a tile: the shown name, the visible works under it, the poster of its newest work;
//           a folder with no visible work is not shown; years first, the newest first, then by name
//   ق-15.10 years folded: the tiles of the folders named as years are not shown, nothing else
//   ق-15.14 per section, the tiles are worked out once for each version of the catalogue

import type { Db } from '../db/db.js';
import { yearNamedFolders } from '../jellyfin/names.js';
import { VISIBLE_JOINS, VISIBLE_SQL } from './visibility.js';

export interface Tile {
  /** The folder it opens (below a pass_through chain). */
  id: number;
  name: string;
  count: number;
  /** Named as a year or years (ق-15.3). */
  year: boolean;
  poster: { titleId: string; posterTag: string | null } | null;
}
export interface Crumb {
  id: number;
  name: string;
}
export interface Level {
  /** The folder open, null at the top of the section. */
  folder: Crumb | null;
  /** From the top of the section down to the folder open, without it. */
  crumbs: Crumb[];
  folders: Tile[];
}

interface Row {
  id: number;
  parent_id: number | null;
  path_key: string;
  display_name: string;
  pass_through: number;
  lo: number;
  hi: number;
}
interface Work {
  lo: number;
  added: number;
  tid: number;
  jf: string;
  poster: string | null;
}
interface SectionData {
  key: string;
  rows: Map<number, Row>;
  children: Map<number | null, Row[]>;
  /** The visible works that have a folder, by the lo of their folder. */
  works: Work[];
  /** What the tiles of a folder (null: the top) are, once worked out. */
  levels: Map<number | null, Tile[]>;
}

const isShare = (r: Row) => !r.path_key.includes('/');
/** The newest year a year-named folder stands for ("2021-2022" -> 2022). */
export function yearOf(name: string): number | null {
  if (!yearNamedFolders([name]).length) return null;
  const digits = name.trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
  const all = [...digits.matchAll(/\d{2,4}/g)].map((m) => m[0]);
  const from = Number(all[0]);
  const last = all.length > 1 ? (all[all.length - 1] as string) : null;
  if (last === null) return from;
  const to = last.length === 4 ? Number(last) : Math.floor(from / 100) * 100 + Number(last);
  return Math.max(from, to);
}

export class FolderBrowser {
  private readonly db: Db;
  private readonly cache = new Map<number, SectionData>();

  constructor(db: Db) {
    this.db = db;
  }

  /** The folders and visible works of a section, kept while the catalogue's version is the same (ق-15.14). */
  private data(sectionId: number, key: string, nowS: number): SectionData {
    const had = this.cache.get(sectionId);
    if (had && had.key === key) return had;
    const rows = new Map<number, Row>();
    const children = new Map<number | null, Row[]>();
    for (const r of this.db.prepare('SELECT id, parent_id, path_key, display_name, pass_through, lo, hi FROM catalog_folders WHERE section_id = ? ORDER BY lo').all(sectionId) as unknown as Row[]) {
      rows.set(r.id, r);
      const list = children.get(r.parent_id) ?? [];
      list.push(r);
      children.set(r.parent_id, list);
    }
    const works = this.db
      .prepare(
        `SELECT cf.lo AS lo, t.added_at AS added, t.id AS tid, t.jf_id AS jf, t.poster_tag AS poster FROM titles t ${VISIBLE_JOINS}
         JOIN catalog_folders cf ON cf.id = t.catalog_folder_id WHERE t.section_id = ? AND ${VISIBLE_SQL} ORDER BY cf.lo`,
      )
      .all(sectionId, nowS) as unknown as Work[];
    const d: SectionData = { key, rows, children, works, levels: new Map() };
    this.cache.set(sectionId, d);
    return d;
  }

  /** Below a folder that is only a way through (ق-15.6), a share with one folder in it included (ق-15.5). */
  private descend(d: SectionData, r: Row): Row {
    let cur = r;
    for (;;) {
      const kids = d.children.get(cur.id) ?? [];
      // a share with one folder and nothing else is pass_through too (built so by catalog/folders.ts)
      if (kids.length !== 1 || !cur.pass_through) return cur;
      cur = kids[0] as Row;
    }
  }

  /** The folder that is the top of the section (ق-15.5): below its only root; null with several roots. */
  private top(d: SectionData): Row | null {
    const roots = d.children.get(null) ?? [];
    return roots.length === 1 ? this.descend(d, roots[0] as Row) : null;
  }

  /** The tiles of a folder (null: the top), whatever the years: worked out once per version. */
  private tiles(d: SectionData, at: Row | null): Tile[] {
    const known = d.levels.get(at?.id ?? null);
    if (known) return known;
    const out: Tile[] = [];
    const add = (list: Row[]) => {
      for (const c of list) {
        // a share is never a tile: what is under it stands in its place (د2)
        if (isShare(c) && (d.children.get(c.id)?.length ?? 0) > 1) {
          add(d.children.get(c.id) ?? []);
          continue;
        }
        const target = this.descend(d, c);
        const name = isShare(c) ? target.display_name : c.display_name;
        const { count, newest } = this.under(d, c.lo, c.hi);
        if (count === 0) continue;
        out.push({ id: target.id, name, count, year: yearOf(name) !== null, poster: newest ? { titleId: newest.jf, posterTag: newest.poster } : null });
      }
    };
    add(at ? (d.children.get(at.id) ?? []) : (d.children.get(null) ?? []));
    const years = out.filter((t) => t.year).sort((a, b) => (yearOf(b.name) as number) - (yearOf(a.name) as number));
    // the others by name, as the sync orders a folder's folders (a share's folders among them, ق-15.5)
    const others = out.filter((t) => !t.year).sort((a, b) => a.name.localeCompare(b.name, 'ar', { numeric: true }));
    const result = [...years, ...others];
    d.levels.set(at?.id ?? null, result);
    return result;
  }

  /** The visible works whose folder is in [lo, hi], and the newest of them. */
  private under(d: SectionData, lo: number, hi: number): { count: number; newest: Work | null } {
    const w = d.works;
    let a = 0;
    let b = w.length;
    while (a < b) {
      const m = (a + b) >> 1;
      if ((w[m] as Work).lo < lo) a = m + 1;
      else b = m;
    }
    let count = 0;
    let newest: Work | null = null;
    for (let i = a; i < w.length && (w[i] as Work).lo <= hi; i++) {
      const x = w[i] as Work;
      count++;
      if (!newest || x.added > newest.added || (x.added === newest.added && x.tid > newest.tid)) newest = x;
    }
    return { count, newest };
  }

  /** Is r the top of the section, or above it (then it is the section itself)? */
  private atTop(d: SectionData, r: Row): boolean {
    const top = this.top(d);
    return top !== null && r.lo <= top.lo && top.lo <= r.hi;
  }

  /** Is r the section itself: its top, above it, or a share (a handmade address)? */
  private at(d: SectionData, r: Row): boolean {
    return this.atTop(d, r) || isShare(this.descend(d, r));
  }

  /**
   * One level of a section: the folder open (null at the top; a folder no longer in the section is
   * the top), the way down to it, and its tiles. `key` is the catalogue's version (ق-15.14).
   */
  level(sectionId: number, folderId: number | null, o: { key: string; nowS: number; showYears: boolean }): Level {
    const d = this.data(sectionId, o.key, o.nowS);
    const row = folderId === null ? undefined : d.rows.get(folderId);
    const shown = (list: Tile[]) => (o.showYears ? list : list.filter((t) => !t.year));
    if (!row || this.at(d, row)) {
      const top = this.top(d);
      return { folder: null, crumbs: [], folders: shown(this.tiles(d, top)) };
    }
    const open = this.descend(d, row);
    // the folders from below the top down to it; a pass_through one and the one under it are one step
    const chain: Row[] = [];
    for (let cur: Row | undefined = open; cur && !this.atTop(d, cur); cur = cur.parent_id === null ? undefined : d.rows.get(cur.parent_id)) chain.unshift(cur);
    const steps: Crumb[] = [];
    let joined = false;
    for (const r of chain) {
      if (isShare(r)) {
        joined = false;
        continue;
      }
      const last = steps[steps.length - 1];
      if (joined && last) last.id = r.id;
      else steps.push({ id: r.id, name: r.display_name });
      joined = r.pass_through === 1 && (d.children.get(r.id)?.length ?? 0) === 1;
    }
    const folder = steps.pop() ?? null;
    return { folder, crumbs: steps, folders: shown(this.tiles(d, open)) };
  }

  /**
   * The folders whose works a page of the section is narrowed to: the folder's range, or null for the
   * whole section (no folder, a folder no longer there, or the top itself).
   */
  range(sectionId: number, folderId: number | null, o: { key: string; nowS: number }): { id: number; lo: number; hi: number } | null {
    if (folderId === null) return null;
    const d = this.data(sectionId, o.key, o.nowS);
    const row = d.rows.get(folderId);
    if (!row || this.at(d, row)) return null;
    const open = this.descend(d, row);
    return { id: open.id, lo: row.lo, hi: row.hi };
  }
}
