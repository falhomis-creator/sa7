// T137.1 — Decision ق-14 (FR-1619; data-model.md "020_folders"): the folders of the catalogue.
//
// Every folder between a library's own folder (its "root") and the folder each work is shown in,
// built from the paths the sync already keeps (titles.folder, titles.file_folder, media_files). No
// request to the NAS or to Jellyfin is made here: the sync hands in the libraries' folders when it
// has them (ق-14.4). Kept in catalog_folders, each work pointing at its folder; the admin's tree
// (T138) and the subscribers' browsing (T139) read it.
//
//   ق-14.4  the roots of a section: the folders of its library in Jellyfin; without them, the
//           longest folder all its works share (one per share).
//   ق-14.15 the tree starts where the roots meet (topFolders): deep roots with the same name are
//           shown under the folders that tell them apart, never under a share's own name.
//   ق-14.5  the folder a work is shown in: a series, the one above its own folder; a film or a clip,
//           the one above its folder when nothing of another work lies there (a play in two parts is
//           a folder with two cards), else its folder; a sound file, the folder it lies in.
//   ق-14.6  a folder with one folder under it and no work of its own is marked pass_through.
//   ق-14.7  a folder is known by its section and its path: its id stays across builds; a folder
//           that is gone is deleted.
//   ق-14.8  the name shown to subscribers: its encoding put back, underscores as spaces, an id tag
//           and a leading number ("1-اليمنية", "02. ...") taken off, never a year ("2023", "2024 - x").
// Each folder knows how many works lie in it, under it, and how many files they have (the portal's
// side of the comparison with the NAS, nas/tree.ts). lo/hi number the folders of a section in order,
// so "everything under this folder" is one range.

import type { Db } from '../db/db.js';
import { repairText } from '../jellyfin/names.js';
import { partLike } from './searchNames.js';

// ---- paths ----

/** "\\host\share\a\b" as its parts after the host, as written ("share", "a", "b"); null when it is not on a share. */
export function uncParts(path: string | null | undefined): string[] | null {
  const p = (path ?? '').trim();
  if (!/^[\\/]{2}[^\\/]/.test(p)) return null;
  const parts = p.split(/[\\/]+/).filter(Boolean);
  return parts.length >= 2 ? parts.slice(1) : null;
}
/** The host a share path is written with ("192.168.50.233"), or null. */
export function uncHost(path: string | null | undefined): string | null {
  const m = /^[\\/]{2}([^\\/]+)/.exec((path ?? '').trim());
  return m ? (m[1] as string) : null;
}
const keyOfParts = (parts: readonly string[]): string => parts.join('/').normalize('NFC').toLowerCase();
const under = (key: string, folder: string): boolean => key === folder || key.startsWith(`${folder}/`);
const depthOf = (key: string): number => key.split('/').length;

// ---- ق-14.8: the name a subscriber sees ----

/** A leading number and its mark ("1-", "02.", "3 - ", "(4)"): never four digits (a year). */
const LEADING_NUMBER = /^\s*(?:\(\s*\d{1,3}\s*\)|\d{1,3}\s*[-._)\]]+)\s*/;
const tidy = (s: string): string => s.replace(/_/g, ' ').replace(/\s+/g, ' ').trim();

export function folderDisplayName(name: string): string {
  const base = repairText(name).replace(/\s*[[{(](?:tvdb|tmdb|imdb)(?:id)?[-=\s]*[a-z0-9]+[\]})]/gi, '').trim();
  // (the number is read before the underscores become spaces: "12_مسرح" is numbered, "7 أيام" is a name)
  const cut = tidy(base.replace(LEADING_NUMBER, ''));
  // only when a name is left that says something ("1-2" stays "1-2")
  return /\p{L}/u.test(cut) ? cut : tidy(base) || name;
}

// ---- the build ----

interface TitleRow {
  id: number;
  kind: string;
  folder: string | null;
  file_folder: string | null;
  catalog_folder_id: number | null;
}
interface FileRow {
  title_id: number;
  nas_path: string;
}
interface Node {
  key: string;
  host: string;
  parts: string[];
  parentKey: string | null;
  children: Set<string>;
  titlesHere: number;
  titlesTotal: number;
  filesTotal: number;
  lo: number;
  hi: number;
}

export interface FolderBuild {
  sectionId: number;
  folders: number;
  /** Works that have a folder; the others have no path on the NAS. */
  placed: number;
  unplaced: number;
  inserted: number;
  updated: number;
  deleted: number;
  /** Where the roots came from (ق-14.4). */
  roots: 'library' | 'shared';
}

/** The longest folder the given ones share, by their parts; per share when they are on several. */
export function sharedRoots(folders: readonly string[][]): string[][] {
  const byShare = new Map<string, string[][]>();
  for (const f of folders) {
    const share = (f[0] ?? '').normalize('NFC').toLowerCase();
    if (!byShare.has(share)) byShare.set(share, []);
    byShare.get(share)?.push(f);
  }
  const out: string[][] = [];
  for (const group of byShare.values()) {
    let common = group[0] as string[];
    for (const f of group.slice(1)) {
      let i = 0;
      while (i < common.length && i < f.length && keyOfParts([common[i] as string]) === keyOfParts([f[i] as string])) i++;
      common = common.slice(0, i);
    }
    out.push(common);
  }
  return out;
}

/**
 * ق-14.15: the folders a section's tree starts at. The roots alone, when they are few and say what
 * they are; but roots deep in the NAS ("…\2019\شامية", "…\2020\شامية") would show as twins: the
 * roots on one share start at the folder they share, when it is below the share itself; and a top
 * whose name another top has, or that is named as a part, a season or a number, is taken one folder
 * up, never to the share itself (د2: the share is
 * no folder for a subscriber). A top inside another top is not a top.
 */
export function topFolders(roots: readonly string[][]): string[][] {
  const tidy = (list: string[][]): string[][] => {
    const byKey = new Map<string, string[]>();
    for (const p of list) if (!byKey.has(keyOfParts(p))) byKey.set(keyOfParts(p), p);
    const keys = [...byKey.keys()];
    return keys.filter((k) => !keys.some((o) => o !== k && under(k, o))).map((k) => byKey.get(k) as string[]);
  };
  let tops = tidy([...roots]);
  const byShare = new Map<string, string[][]>();
  for (const t of tops) {
    const share = keyOfParts(t.slice(0, 1));
    byShare.set(share, [...(byShare.get(share) ?? []), t]);
  }
  tops = tidy(
    [...byShare.values()].flatMap((group) => {
      const common = sharedRoots(group)[0] ?? [];
      return common.length >= 2 ? [common] : group;
    }),
  );
  for (let round = 0; round < 10; round++) {
    const names = new Map<string, number>();
    for (const t of tops) names.set(folderDisplayName(t.at(-1) as string), (names.get(folderDisplayName(t.at(-1) as string)) ?? 0) + 1);
    let moved = false;
    tops = tidy(
      tops.map((t) => {
        const name = folderDisplayName(t.at(-1) as string);
        // a twin, or a part, a season or a bare number ("part1", "الموسم 2"): one folder up
        if (((names.get(name) ?? 0) < 2 && !partLike(name)) || t.length <= 2) return t;
        moved = true;
        return t.slice(0, -1);
      }),
    );
    if (!moved) break;
  }
  return tops;
}

/**
 * The folders of one section, written to catalog_folders and titles.catalog_folder_id.
 * `locations`: the paths of the section's library in Jellyfin, or null when they are not known.
 */
export function buildSectionFolders(db: Db, sectionId: number, locations: readonly string[] | null, nowS: number): FolderBuild {
  const titles = db.prepare('SELECT id, kind, folder, file_folder, catalog_folder_id FROM titles WHERE section_id = ?').all(sectionId) as unknown as TitleRow[];
  const files = db
    .prepare('SELECT f.title_id, f.nas_path FROM media_files f JOIN titles t ON t.id = f.title_id WHERE t.section_id = ? AND f.nas_path IS NOT NULL ORDER BY f.title_id, f.episode_id IS NOT NULL, f.version_index, f.id')
    .all(sectionId) as unknown as FileRow[];

  const filesOf = new Map<number, string[][]>();
  const hostOf = new Map<number, string>();
  for (const f of files) {
    if (!hostOf.has(f.title_id)) hostOf.set(f.title_id, uncHost(f.nas_path) ?? '');
    const parts = uncParts(f.nas_path);
    if (!parts || parts.length < 2) continue;
    const list = filesOf.get(f.title_id) ?? [];
    list.push(parts);
    filesOf.set(f.title_id, list);
  }

  // a film's folder, and whose files lie under it (ق-14.5)
  const filmFolder = new Map<number, string[]>();
  for (const t of titles) {
    if (t.kind !== 'movie' && t.kind !== 'video') continue;
    const own = uncParts(t.file_folder) ?? filesOf.get(t.id)?.[0]?.slice(0, -1) ?? null;
    if (own && own.length >= 1) filmFolder.set(t.id, own);
  }
  const owners = new Map<string, Set<number>>();
  for (const parts of filmFolder.values()) owners.set(keyOfParts(parts), new Set());
  if (owners.size) {
    for (const [titleId, list] of filesOf) {
      for (const parts of list) {
        for (let n = parts.length - 1; n >= 1; n--) owners.get(keyOfParts(parts.slice(0, n)))?.add(titleId);
      }
    }
  }

  /** Where a work lies (its own folder or file) and the folder it is shown in, by parts. */
  const place = new Map<number, { self: string[]; home: string[] }>();
  for (const t of titles) {
    const list = filesOf.get(t.id) ?? [];
    let self: string[] | null = null;
    let home: string[] | null = null;
    if (t.kind === 'series') {
      self = uncParts(t.folder) ?? (list.length ? (sharedRoots(list.map((p) => p.slice(0, -1)))[0] ?? null) : null);
      home = self ? self.slice(0, -1) : null;
    } else if (t.kind === 'movie' || t.kind === 'video') {
      const f = filmFolder.get(t.id) ?? null;
      if (f) {
        const alone = (owners.get(keyOfParts(f))?.size ?? 0) <= 1;
        // not alone: the work is its file, and its folder is where it is shown
        self = alone ? f : (list[0] ?? f);
        home = alone ? f.slice(0, -1) : f;
      }
    } else {
      const first = list[0];
      if (first) {
        self = first;
        home = first.slice(0, -1);
      }
    }
    // (a film alone in a share's own folder has no folder above: it is shown at its root)
    if (self && home) place.set(t.id, { self, home });
  }

  // ق-14.4: the roots
  const fromLibrary = (locations ?? []).map(uncParts).filter((p): p is string[] => p !== null && p.length >= 1);
  const rootsBy = fromLibrary.length ? 'library' : 'shared';
  const roots = fromLibrary.length ? fromLibrary : sharedRoots([...place.values()].map((p) => (p.home.length ? p.home : p.self)));
  const rootKeys = roots.map((r) => ({ parts: r, key: keyOfParts(r) })).sort((a, b) => b.key.length - a.key.length);
  const tops = topFolders(roots).map((t) => ({ parts: t, key: keyOfParts(t) }));

  // the chain of folders from its root to each work's folder
  const nodes = new Map<string, Node>();
  const ensure = (parts: string[], rootLen: number, host: string): Node => {
    const key = keyOfParts(parts);
    let node = nodes.get(key);
    if (node) return node;
    const parentKey = parts.length > rootLen ? keyOfParts(parts.slice(0, -1)) : null;
    node = { key, host, parts, parentKey, children: new Set(), titlesHere: 0, titlesTotal: 0, filesTotal: 0, lo: 0, hi: 0 };
    nodes.set(key, node);
    if (parentKey !== null) ensure(parts.slice(0, -1), rootLen, host).children.add(key);
    return node;
  };
  const homeOf = new Map<number, string>();
  for (const [titleId, p] of place) {
    const selfKey = keyOfParts(p.self);
    const root = rootKeys.find((r) => under(selfKey, r.key));
    if (!root) continue;
    // a work whose own folder is the library's folder itself is shown at that folder
    const home = under(keyOfParts(p.home), root.key) ? p.home : root.parts;
    const top = tops.find((t) => under(root.key, t.key)) ?? root;
    const node = ensure(home, top.parts.length, hostOf.get(titleId) ?? '');
    node.titlesHere++;
    homeOf.set(titleId, node.key);
    const fileCount = filesOf.get(titleId)?.length ?? 0;
    for (let n: Node | undefined = node; n; n = n.parentKey ? nodes.get(n.parentKey) : undefined) {
      n.titlesTotal++;
      n.filesTotal += fileCount;
    }
  }

  // lo/hi in the order a subscriber reads them
  const byName = (a: string, b: string): number => folderDisplayName((nodes.get(a) as Node).parts.at(-1) as string).localeCompare(folderDisplayName((nodes.get(b) as Node).parts.at(-1) as string), 'ar', { numeric: true }) || (a < b ? -1 : a > b ? 1 : 0);
  let next = 0;
  const order: Node[] = [];
  const walk = (key: string): number => {
    const n = nodes.get(key) as Node;
    n.lo = ++next;
    order.push(n);
    let hi = n.lo;
    for (const c of [...n.children].sort(byName)) hi = walk(c);
    n.hi = hi;
    return hi;
  };
  for (const k of [...nodes.values()].filter((n) => n.parentKey === null).map((n) => n.key).sort(byName)) walk(k);

  // write: by (section, path_key); parents first, so a parent's id is known
  const out: FolderBuild = { sectionId, folders: nodes.size, placed: homeOf.size, unplaced: titles.length - homeOf.size, inserted: 0, updated: 0, deleted: 0, roots: rootsBy };
  db.tx(() => {
    const old = new Map(
      (db.prepare('SELECT id, path_key, parent_id, path, name, display_name, depth, pass_through, lo, hi, titles_here, titles_total, files_total FROM catalog_folders WHERE section_id = ?').all(sectionId) as Record<string, unknown>[]).map((r) => [r.path_key as string, r]),
    );
    const ids = new Map<string, number>();
    const insert = db.prepare(`INSERT INTO catalog_folders (section_id, parent_id, path_key, path, name, display_name, depth, pass_through, lo, hi, titles_here, titles_total, files_total, built_at)
                               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    const update = db.prepare(`UPDATE catalog_folders SET parent_id = ?, path = ?, name = ?, display_name = ?, depth = ?, pass_through = ?, lo = ?, hi = ?, titles_here = ?, titles_total = ?, files_total = ?, built_at = ?
                               WHERE id = ?`);
    for (const n of order) {
      const name = n.parts.at(-1) as string;
      const row = {
        parent_id: n.parentKey === null ? null : (ids.get(n.parentKey) as number),
        path: `\\\\${[n.host, ...n.parts].join('\\')}`,
        name,
        display_name: folderDisplayName(name),
        depth: n.parentKey === null ? 0 : depthOf(n.key) - depthOf(rootKeyOf(n)),
        pass_through: n.children.size === 1 && n.titlesHere === 0 ? 1 : 0,
        lo: n.lo,
        hi: n.hi,
        titles_here: n.titlesHere,
        titles_total: n.titlesTotal,
        files_total: n.filesTotal,
      };
      const was = old.get(n.key);
      if (!was) {
        const r = insert.run(sectionId, row.parent_id, n.key, row.path, row.name, row.display_name, row.depth, row.pass_through, row.lo, row.hi, row.titles_here, row.titles_total, row.files_total, nowS);
        ids.set(n.key, Number(r.lastInsertRowid));
        out.inserted++;
        continue;
      }
      ids.set(n.key, was.id as number);
      if ((Object.keys(row) as (keyof typeof row)[]).some((k) => was[k] !== row[k])) {
        update.run(row.parent_id, row.path, row.name, row.display_name, row.depth, row.pass_through, row.lo, row.hi, row.titles_here, row.titles_total, row.files_total, nowS, was.id as number);
        out.updated++;
      }
    }
    // the works first, then the folders that are gone (a work's folder may be one of them)
    const point = db.prepare('UPDATE titles SET catalog_folder_id = ? WHERE id = ?');
    for (const t of titles) {
      const want = homeOf.has(t.id) ? (ids.get(homeOf.get(t.id) as string) as number) : null;
      if (t.catalog_folder_id !== want) point.run(want, t.id);
    }
    const drop = db.prepare('DELETE FROM catalog_folders WHERE id = ?');
    // deepest first: a gone folder's gone children are not left to the cascade
    for (const [key, was] of [...old].sort((a, b) => b[0].length - a[0].length)) {
      if (!nodes.has(key)) {
        out.deleted += Number(drop.run(was.id as number).changes);
      }
    }
  });
  return out;

  function rootKeyOf(n: Node): string {
    let r = n;
    while (r.parentKey !== null) r = nodes.get(r.parentKey) as Node;
    return r.key;
  }
}

/** Every section of the list, each in its own transaction; the libraries' folders by section jf_id when known. */
export function buildFolders(db: Db, sectionIds: readonly number[], locations: Map<string, string[]> | null, nowS: number): FolderBuild[] {
  const jf = new Map((db.prepare('SELECT id, jf_id FROM sections').all() as { id: number; jf_id: string }[]).map((s) => [s.id, s.jf_id]));
  return sectionIds.map((id) => buildSectionFolders(db, id, locations ? (locations.get(jf.get(id) ?? '') ?? []) : null, nowS));
}
