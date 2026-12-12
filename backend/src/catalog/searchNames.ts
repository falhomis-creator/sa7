// T136 — Decision ق-13 (FR-1618): the names a work is searched by, beside the name it is shown by.
//
// A film's shown name comes from Jellyfin, which takes it from TMDB when it matched the work. When
// that match was wrong, or the name is a foreign one, the subscribers typed the name they know
// (the one on the folder or the file) and found nothing. So the search text of a work is now
// (data-model.md "019_search_names"):
//   its name, its original title, its year, for audio its artist and album        (as before)
//   + for a film or a clip: the cleaned names of its files, three at most          (ق-13.4, ق-13.5)
//   + for a film or a clip: its own folder's name, when the folder is its own       (ق-13.3)
//   + the other names the owner wrote for it in the panel, for any work            (ق-13.6)
//   + for a series: the names of its groups of episodes that say something, not a
//     season, a part or a number ("هارون الرشيد" in a folder read as one series)  (ق-13.10)
// all through the same normalisation as what the subscriber types (letters and hamza unified,
// diacritics gone: db/normalize.ts), then the stems. The ranking of /api/search does not change
// (ق-13.7): the extra names only let the work be found.
//
// Everything is read from the database (the titles row, its files, the owner's correction), so the
// sync after it writes a title and the panel after it saves the other names compose the same text.

import type { Db } from '../db/db.js';
import { normalize, searchText, stem, words } from '../db/normalize.js';
import { seasonOfFolder } from '../jellyfin/episodes.js';
import { repairText, titleFromFile } from '../jellyfin/names.js';

/** ق-13.3: a folder holding the files of more works than this (in its section) is a category, not a work's own. */
export const FOLDER_MAX_TITLES = 6;
/** ق-13.5: the file names of one work that are searched by (its versions). */
export const FILE_NAMES_MAX = 3;
/** ق-13.10: the names of a series' groups that are searched by. */
export const GROUP_NAMES_MAX = 30;
/** ق-13.10: names of groups that say nothing of a work. */
const GENERIC_GROUPS = new Set(['حلقات', 'الحلقات', 'حلقات خاصه', 'الحلقات الخاصه', 'specials', 'special', 'extras', 'extra', 'bonus'].map((w) => normalize(w)));
/** ق-13.6: the owner's other names for one work. */
export const ALIASES_MAX = 10;
export const ALIAS_MIN_CHARS = 2;
export const ALIAS_MAX_CHARS = 80;

// ---- ق-13.4: a file name as a name ----

/** Release and quality marks, as whole words after the name is cut at dots, underscores, hyphens and spaces. */
const TAGS = new Set(
  (
    '4k 8k uhd fhd hd sd hq lq hdr hdr10 dv dovi sdr 10bit 8bit 12bit ' +
    'web dl webdl webrip web-dl rip hdrip brrip bdrip bluray blu ray bdremux remux dvdrip dvdscr dvd hdtv hdcam cam ts tc scr r5 vhs vhsrip ' +
    'x264 x265 h264 h265 hevc avc xvid divx mpeg mpeg2 mpeg4 vp9 av1 aac ac3 eac3 dd dd2 dd5 ddp ddp5 dts truehd atmos mp3 flac opus 2ch 6ch ' +
    'proper repack extended uncut unrated remastered internal limited multi dual audio subs sub nf amzn dsnp hmax netflix yts yify rarbg ettv eztv ' +
    'mkv mp4 avi'
  ).split(' '),
);
const RESOLUTION = /^\d{3,4}[pi]$/i;
/** Stamps: a site, an account, a phone number. */
const STAMP = /^(www|https?|com|net|org)$|@|^\d{7,}$/i;
/** Audio channels ("DDP5.1", "AAC2.0", "5.1"): taken out before the name is cut at its dots, so a part number stays. */
/** A site written into the name ("www.cima4u.com", "egybest.net"), and a codec written with a dot ("H.265"): taken out whole. */
const SITE = /(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+\.(?:com|net|org|tv|me|co|info|xyz|live|online|site|cc|io)(?![a-z0-9])/gi;
const DOTTED_CODEC = /(?<![a-z0-9])[hx]\.26[45](?![0-9])/gi;
const CHANNELS = /(?:(?:aac|e?ac3|ddp?\+?|dts|truehd|atmos)[\s.]?|(?<![0-9a-z]))[2578]\.[01](?![0-9])/gi;

/**
 * The name a file says, for the search: no folder and no extension, its encoding put back (names.ts),
 * what is between [ ] or { } dropped (sites, groups), then the release and quality marks and stamps.
 * The year and what is between ( ) stay. Empty when nothing is left that says something.
 */
export function cleanFileName(path: string | null | undefined): string {
  const base = titleFromFile(path).replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ').replace(SITE, ' ').replace(DOTTED_CODEC, ' ').replace(CHANNELS, ' ');
  const kept = base.split(/[\s._-]+/).filter((w) => {
    if (!w) return false;
    const low = w.toLowerCase().replace(/[()]/g, '');
    if (!low) return false;
    return !(TAGS.has(low) || RESOLUTION.test(low) || STAMP.test(w));
  });
  const name = kept.join(' ').replace(/\(\s*\)/g, ' ').replace(/\s+/g, ' ').trim();
  return /\p{L}/u.test(name) ? name : '';
}

// ---- ق-13.3: the work's own folder ----

/** The folder a path lies in (its last part taken off), as data-model.md "019_search_names" fills it. */
export function parentFolder(path: string | null | undefined): string | null {
  const p = (path ?? '').trim();
  const i = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'));
  return i > 0 ? p.slice(0, i) : null;
}

const lastPart = (folder: string): string => folder.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
/** A part, a season, a disc or a bare number ("الجزء الثاني", "Season 2", "CD1", "2"): the work's folder is the one above. */
export const partLike = (name: string): boolean => /^(cd|dvd|disc|disk|part|pt)[\s._-]*\d{1,2}$/i.test(name.trim()) || /^\d{1,3}$/.test(name.trim()) || seasonOfFolder(name) !== null;
const stems = (s: string): string[] => words(s).map((w) => stem(w) ?? w);
/** Every word of the folder's name is a word of the section's name ("الافلام" in "الأفلام العربية"), by their stems. */
const withinName = (folder: string, section: string): boolean => {
  const f = stems(folder);
  const s = new Set(stems(section));
  return f.length > 0 && f.every((w) => s.has(w));
};

/**
 * The name of a film's own folder, or null (ق-13.3). The folder its first file lies in, or the one
 * above it when that is a part, a season or a disc. Not a folder named as a year, not one whose
 * words are all in its section's name, and not one where the files of more than FOLDER_MAX_TITLES works of the section lie
 * (`titlesThere`: how many works of the section have their first file in `fileFolder`).
 */
export function ownFolderName(fileFolder: string | null, sectionNames: readonly string[], titlesThere: number): string | null {
  if (!fileFolder || titlesThere > FOLDER_MAX_TITLES) return null;
  let name = lastPart(fileFolder);
  if (partLike(name)) {
    const up = parentFolder(fileFolder.replace(/[\\/]+$/, ''));
    name = up ? lastPart(up) : '';
  }
  name = repairText(name).replace(/\s*[[{(](?:tvdb|tmdb|imdb)(?:id)?[-=\s]*[a-z0-9]+[\]})]/gi, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
  // (a year, "2021-2022" or any other name without two letters says nothing of the work)
  if ((name.match(/\p{L}/gu)?.length ?? 0) < 2 || partLike(name)) return null;
  if (sectionNames.some((s) => withinName(name, s))) return null;
  return name;
}

// ---- ق-13.6: the owner's other names ----

/** The stored text (one name a line) as a list. */
export function aliasesOf(stored: string | null | undefined): string[] {
  return (stored ?? '').split('\n').map((s) => s.trim()).filter(Boolean);
}

/**
 * The names the owner sent, checked: each one trimmed with single spaces, empty ones and repeats
 * (after the search's normalisation) dropped. Returns the list, or why it is refused.
 */
export function parseAliases(v: unknown): { ok: true; names: string[] } | { ok: false; why: string } {
  if (v === null) return { ok: true, names: [] };
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) return { ok: false, why: 'a list of names, or null' };
  const names: string[] = [];
  const seen = new Set<string>();
  for (const raw of v as string[]) {
    const n = raw.replace(/\s+/g, ' ').trim();
    if (!n) continue;
    if (n.length < ALIAS_MIN_CHARS || n.length > ALIAS_MAX_CHARS) return { ok: false, why: `each name ${ALIAS_MIN_CHARS} to ${ALIAS_MAX_CHARS} characters` };
    if (!normalize(n)) return { ok: false, why: 'each name needs letters or digits' };
    const key = normalize(n);
    if (seen.has(key)) continue;
    seen.add(key);
    names.push(n);
  }
  if (names.length > ALIASES_MAX) return { ok: false, why: `${ALIASES_MAX} names at most` };
  return { ok: true, names };
}

// ---- the whole text ----

export interface SearchNames {
  /** The film's own folder name that is searched by, or null. */
  folder: string | null;
  /** The cleaned file names that are searched by. */
  files: string[];
  /** The owner's other names. */
  aliases: string[];
  /** A series' groups of episodes that are searched by (ق-13.10). */
  groups: string[];
}

interface Row {
  kind: string;
  name: string;
  original_title: string | null;
  year: number | null;
  artist: string | null;
  album: string | null;
  section_id: number;
  file_folder: string | null;
  jf_name: string;
  display_name: string | null;
  search_aliases: string | null;
}

/** What one work is searched by beside its name, from the database. null: no such title. */
export function searchNamesOf(db: Db, titleId: number): (SearchNames & { row: Row }) | null {
  const row = db
    .prepare(
      `SELECT t.kind, t.name, t.original_title, t.year, t.artist, t.album, t.section_id, t.file_folder, s.jf_name, s.display_name, o.search_aliases
       FROM titles t JOIN sections s ON s.id = t.section_id LEFT JOIN title_overrides o ON o.title_jf_id = t.jf_id WHERE t.id = ?`,
    )
    .get(titleId) as Row | undefined;
  if (!row) return null;
  const film = row.kind === 'movie' || row.kind === 'video';
  let folder: string | null = null;
  const files: string[] = [];
  if (film) {
    const there = row.file_folder
      ? (db.prepare('SELECT count(*) AS n FROM titles WHERE section_id = ? AND file_folder = ?').get(row.section_id, row.file_folder) as { n: number }).n
      : 0;
    folder = ownFolderName(row.file_folder, [row.jf_name, row.display_name ?? ''].filter(Boolean), there);
    const seen = new Set<string>();
    for (const f of db.prepare('SELECT file_name FROM media_files WHERE title_id = ? AND episode_id IS NULL ORDER BY version_index, id').all(titleId) as { file_name: string }[]) {
      const n = cleanFileName(f.file_name);
      const key = normalize(n);
      if (!n || seen.has(key)) continue;
      seen.add(key);
      files.push(n);
      if (files.length >= FILE_NAMES_MAX) break;
    }
  }
  const groups: string[] = [];
  if (row.kind === 'series') {
    const seen = new Set<string>([normalize(row.name)]);
    for (const g of db.prepare('SELECT name FROM seasons WHERE title_id = ? ORDER BY number, id').all(titleId) as { name: string }[]) {
      const n = g.name.replace(/\s+/g, ' ').trim();
      const key = normalize(n);
      if ((n.match(/\p{L}/gu)?.length ?? 0) < 2 || partLike(n) || GENERIC_GROUPS.has(key) || seen.has(key)) continue;
      seen.add(key);
      groups.push(n);
      if (groups.length >= GROUP_NAMES_MAX) break;
    }
  }
  return { folder, files, aliases: aliasesOf(row.search_aliases), groups, row };
}

/** The search text of one work as data-model.md "البحث" and "019_search_names" define it. null: no such title. */
export function composeSearchText(db: Db, titleId: number): string | null {
  const n = searchNamesOf(db, titleId);
  if (!n) return null;
  const r = n.row;
  return searchText(r.name, r.original_title, r.year, r.artist, r.album, n.folder, ...n.files, ...n.aliases, ...n.groups);
}

/** Writes the work's search text when it differs (the index follows by its trigger). Returns the text, and whether it changed. */
export function refreshSearchText(db: Db, titleId: number): { text: string; changed: boolean } | null {
  const text = composeSearchText(db, titleId);
  if (text === null) return null;
  const r = db.prepare('UPDATE titles SET search_text = ? WHERE id = ? AND search_text <> ?').run(text, titleId, text);
  return { text, changed: Number(r.changes) > 0 };
}
