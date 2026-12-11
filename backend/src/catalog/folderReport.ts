// T137.3 — Decision ق-14: the folders of the catalogue and the picture of the NAS, as text, for the
// owner to read on the server (dist/cli/folders.js). Reads the database only.
//
//   sections            each section: its folders, the works placed in one and those without
//   section <n>         one section's folders as a tree, each with its works and files, and the NAS's count
//   nas [share]         the picture of the NAS as a tree: files on the NAS against files in the portal,
//                       the libraries a folder lies in, or "not in a library" when none holds it
//   find <text>         folders whose name holds the text, in the picture and in the catalogue

import type { Db } from '../db/db.js';
import { normalize } from '../db/normalize.js';
import { uncParts } from './folders.js';

export interface ReportOptions {
  /** Levels shown under the top (default 2). */
  depth?: number;
}

const keyOfParts = (parts: readonly string[]): string => parts.join('/').normalize('NFC').toLowerCase();

/** A folder in no library: "NOT IN A LIBRARY", or "partly in libraries" when a library's folder lies under it. */
function libraryText(db: Db): (r: { path_key: string; media_total: number; libraries: string | null }) => string {
  const locations = (db.prepare('SELECT path_key FROM nas_tree WHERE is_location = 1 AND gone_at IS NULL').all() as { path_key: string }[]).map((x) => x.path_key);
  return (r) => {
    if (r.libraries) return (JSON.parse(r.libraries) as string[]).join(', ');
    if (r.media_total === 0) return '-';
    return locations.some((l) => l.startsWith(`${r.path_key}/`)) ? 'partly in libraries' : 'NOT IN A LIBRARY';
  };
}
const pad = (n: number): string => '  '.repeat(n);

/** The files the portal has under every folder, by the folder's key (each file counts in all folders above it). */
export function portalFilesByFolder(db: Db): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of db.prepare('SELECT nas_path FROM media_files WHERE nas_path IS NOT NULL').iterate() as Iterable<{ nas_path: string }>) {
    const parts = uncParts(r.nas_path);
    if (!parts) continue;
    for (let n = parts.length - 1; n >= 1; n--) {
      const k = keyOfParts(parts.slice(0, n));
      out.set(k, (out.get(k) ?? 0) + 1);
    }
  }
  return out;
}

export function sectionsReport(db: Db): string[] {
  const rows = db
    .prepare(
      `SELECT s.id, coalesce(s.display_name, s.jf_name) AS name, s.status,
              (SELECT count(*) FROM catalog_folders f WHERE f.section_id = s.id) AS folders,
              (SELECT count(*) FROM titles t WHERE t.section_id = s.id AND t.catalog_folder_id IS NOT NULL) AS placed,
              (SELECT count(*) FROM titles t WHERE t.section_id = s.id AND t.catalog_folder_id IS NULL) AS unplaced,
              (SELECT group_concat(f.display_name, ' | ') FROM catalog_folders f WHERE f.section_id = s.id AND f.depth = 0) AS roots
       FROM sections s WHERE s.status <> 'gone' ORDER BY s.id`,
    )
    .all() as { id: number; name: string; status: string; folders: number; placed: number; unplaced: number; roots: string | null }[];
  const out = ['sections: id  status  folders  works in a folder / without  roots'];
  for (const r of rows) out.push(`  ${String(r.id).padStart(3)}  ${r.status.padEnd(7)} ${String(r.folders).padStart(6)}  ${String(r.placed).padStart(6)} / ${String(r.unplaced).padEnd(5)}  ${r.name}: ${r.roots ?? '-'}`);
  return out;
}

export function sectionReport(db: Db, sectionId: number, o: ReportOptions = {}): string[] {
  const depth = o.depth ?? 2;
  const s = db.prepare('SELECT coalesce(display_name, jf_name) AS name, status FROM sections WHERE id = ?').get(sectionId) as { name: string; status: string } | undefined;
  if (!s) return [`no section ${sectionId}`];
  const nas = new Map((db.prepare('SELECT path_key, media_total FROM nas_tree WHERE gone_at IS NULL').all() as { path_key: string; media_total: number }[]).map((r) => [r.path_key, r.media_total]));
  const rows = db
    .prepare('SELECT path_key, display_name, depth, pass_through, titles_here, titles_total, files_total, path FROM catalog_folders WHERE section_id = ? AND depth <= ? ORDER BY lo')
    .all(sectionId, depth) as { path_key: string; display_name: string; depth: number; pass_through: number; titles_here: number; titles_total: number; files_total: number; path: string }[];
  const out = [`section ${sectionId} "${s.name}" (${s.status}): folder - works here / under - files in the portal / on the NAS`];
  for (const r of rows) {
    const onNas = nas.get(r.path_key);
    const diff = onNas !== undefined && onNas !== r.files_total ? '  <- differs' : '';
    out.push(`${pad(r.depth + 1)}${r.display_name}${r.pass_through ? ' (passed through)' : ''} - ${r.titles_here} / ${r.titles_total} - ${r.files_total} / ${onNas ?? '?'}${diff}${r.depth === 0 ? `   ${r.path}` : ''}`);
  }
  if (!rows.length) out.push('  no folders: run a full sync');
  return out;
}

export function nasReport(db: Db, share: string | null, o: ReportOptions = {}): string[] {
  const depth = o.depth ?? 2;
  const portal = portalFilesByFolder(db);
  const rows = db
    .prepare(
      `SELECT id, parent_id, path_key, name, path, depth, status, media_total, other_here, libraries, is_location FROM nas_tree
       WHERE gone_at IS NULL AND depth <= ? AND (? IS NULL OR share = ?) ORDER BY path_key`,
    )
    .all(depth, share, share) as { id: number; parent_id: number | null; path_key: string; name: string; path: string; depth: number; status: string; media_total: number; other_here: number; libraries: string | null; is_location: number }[];
  const children = new Map<number | null, typeof rows>();
  for (const r of rows) {
    const list = children.get(r.parent_id) ?? [];
    list.push(r);
    children.set(r.parent_id, list);
  }
  const out = ['the NAS: folder - files on the NAS / in the portal - libraries'];
  const libsOf = libraryText(db);
  const show = (r: (typeof rows)[number]): void => {
    const libs = libsOf(r);
    const state = r.status === 'listed' ? '' : ` [${r.status}]`;
    const p = portal.get(r.path_key) ?? 0;
    out.push(`${pad(r.depth + 1)}${r.name}${state} - ${r.media_total} / ${p}${r.media_total !== p ? ' <-' : ''} - ${r.is_location ? 'library folder: ' : ''}${libs}`);
    for (const c of children.get(r.id) ?? []) show(c);
  };
  const tops = rows.filter((r) => r.depth === 0 || !rows.some((x) => x.id === r.parent_id));
  for (const t of tops) show(t);
  if (!rows.length) out.push('  nothing yet: run "تحديث صورة الـ NAS" in /admin (NAS folders)');
  const last = db.prepare('SELECT status, started_at, finished_at, folders_read, message FROM nas_tree_runs ORDER BY id DESC LIMIT 1').get() as
    | { status: string; started_at: number; finished_at: number | null; folders_read: number; message: string | null }
    | undefined;
  if (last) out.push(`last run: ${last.status}, ${last.folders_read} folders in ${last.finished_at ? Math.round((last.finished_at - last.started_at) / 60) : '?'} minutes${last.message ? ` (${last.message})` : ''}`);
  return out;
}

export function findReport(db: Db, text: string): string[] {
  const t = normalize(text);
  if (!t) return ['nothing to look for'];
  const like = `%${t}%`;
  const portal = portalFilesByFolder(db);
  const nas = db
    .prepare('SELECT path_key, path, status, media_total, libraries FROM nas_tree WHERE gone_at IS NULL AND search_name LIKE ? ORDER BY path_key LIMIT 100')
    .all(like) as { path_key: string; path: string; status: string; media_total: number; libraries: string | null }[];
  const out = [`on the NAS, names holding "${text}": files on the NAS / in the portal - libraries`];
  const libsOf = libraryText(db);
  for (const r of nas) {
    const p = portal.get(r.path_key) ?? 0;
    out.push(`  ${r.path} - ${r.media_total} / ${p}${r.media_total !== p ? ' <-' : ''} - ${libsOf(r)}${r.status === 'listed' ? '' : ` [${r.status}]`}`);
  }
  if (!nas.length) out.push('  none (is the picture of the NAS read? see "nas")');
  const titles = db
    .prepare(
      `SELECT t.name, t.kind, coalesce(s.display_name, s.jf_name) AS section, s.status, f.display_name AS folder
       FROM titles t JOIN sections s ON s.id = t.section_id LEFT JOIN catalog_folders f ON f.id = t.catalog_folder_id
       WHERE t.search_text LIKE ? ORDER BY length(t.name) LIMIT 30`,
    )
    .all(like) as { name: string; kind: string; section: string; status: string; folder: string | null }[];
  out.push(`in the portal, works found by "${text}":`);
  for (const r of titles) out.push(`  ${r.name} (${r.kind}) - ${r.section} [${r.status}] - folder: ${r.folder ?? '-'}`);
  if (!titles.length) out.push('  none');
  return out;
}
