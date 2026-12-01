// T058c — A series' episodes from its files (solution b, owner's decision 2026-12-01).
//
// Jellyfin 12.4 merges the files of a season folder with numeric names (001.mp4, 002.mp4, ...)
// into ONE episode with many "versions", and reads Arabic names with the wrong numbers
// ("موسم 2 حلقة 23" -> S2E2). The portal therefore builds episodes from the files, not from
// Jellyfin's episode items (libraries-plan.md, "فكّ الحلقات", rules 1-7):
//   1. every file (every MediaSource of every episode item) is an episode;
//   2. a series takes only the files under its own folder (one series in two year folders is two
//      items in Jellyfin, and each returns the episodes of both);
//   3. the episode number comes from the file name: S01E05 / S01-E05 / S01Ep05 / Se03.Ep05, then
//      Ep05, then "الحلقة (رقم) 5" / "حلقة 5", then a name that is only a number (015, 1). A double
//      file (011+012, 53-54) is one episode numbered by its first number;
//   4. the season from the file name (S01, Se03, "موسم 2"), else from the season folder (S4,
//      "الموسم 2", "الموسم الثاني", Season 1), else 1. Jellyfin's numbers are not used;
//   5. order: season, number, file name. Two files with the same number in the same season are
//      two versions of one episode;
//   6. name "الحلقة N"; public id = the file's id in Jellyfin (MediaSource.Id, 32 characters);
//   7. the series' name is its folder's name (names.ts, folderTitle).
// Nothing on the NAS or in Jellyfin changes: playback asks Jellyfin for the episode item with the
// file's MediaSourceId, as it already does for a film's versions.

import { createHash } from 'node:crypto';
import { normalize } from '../db/normalize.js';
import { fileRows, id, unixTime, type FileRow } from './mapping.js';
import { titleFromFile } from './names.js';
import type { BaseItemDto } from './types.js';

export interface EpisodeNumber {
  season: number;
  number: number | null;
  numberEnd: number | null;
}

/** Folders of a path in lower case with one kind of separator, for comparing. */
const folderKey = (p: string): string => p.replace(/[\\/]+/g, '/').replace(/\/+$/, '').toLowerCase();

/**
 * The folders between the series folder and the file, nearest to the file first. Null when the
 * file is not under the series folder. With no series folder known: the file's own folder.
 */
export function foldersUnder(seriesPath: string | null | undefined, filePath: string | null | undefined): string[] | null {
  const file = (filePath ?? '').replace(/[\\/]+/g, '/');
  const dirs = file.split('/').slice(0, -1);
  if (!seriesPath) return dirs.slice(-1);
  const root = folderKey(seriesPath);
  if (!root || !folderKey(file).startsWith(`${root}/`)) return null;
  const depth = root.split('/').length;
  return dirs.slice(depth).reverse();
}

// A double episode is accepted only when the second number follows closely (11+12, 53-54, up to
// three at once): "الحلقة 5 2020" or "S01E05-720" is not an episode 5 to 2020.
const end = (start: number, e: string | undefined): number | null => {
  const n = e === undefined ? NaN : Number(e);
  return Number.isInteger(n) && n > start && n <= start + 3 ? n : null;
};

const ORDINALS: Record<string, number> = {
  اول: 1, ثاني: 2, ثالث: 3, رابع: 4, خامس: 5, سادس: 6, سابع: 7, ثامن: 8, تاسع: 9, عاشر: 10,
};
const ORDINAL = `(?:ال)?(${Object.keys(ORDINALS).join('|')})`;

// On the name as it is (Latin letters, any separators):
const SE_EP = /(?:^|[^a-z0-9])s(?:e(?:ason)?)?[\s._-]*(\d{1,2})[\s._-]*e(?:p(?:isode)?)?[\s._-]*(\d{1,4})(?![0-9])(?:[\s._]*(?:-|\+|&|e|ep)[\s._-]*(?:e|ep)?(\d{1,4})(?![0-9]))?/i;
const EP = /(?:^|[^a-z0-9])ep(?:isode)?[\s._-]*(\d{1,4})(?![0-9])(?:[\s._]*(?:-|\+|&)[\s._-]*(?:ep)?(\d{1,4})(?![0-9]))?/i;
const SEASON_IN_NAME = /(?:^|[^a-z0-9])(?:s|se|season)[\s._-]*(\d{1,2})(?![0-9])/i;
// (a quality mark after the number still makes a number name: "05 HD", "012 720p")
const ONLY_NUMBER = /^(\d{1,4})(?:\s*[+&-]\s*(\d{1,4}))?(?:[\s.-]+(?:hd|sd|fhd|uhd|4k|\d{3,4}p))*$/i;
const SEASON_FOLDER = /^(?:s|se|season)[\s._-]*(\d{1,2})$/i;
// On the normalised name (Arabic letters unified, signs turned into spaces, digits Western):
const AR_EP = /(?:^| )(?:ال)?(?:حلقه|حلقات|حلقتان|حلقتين)(?: رقم)? ?(\d{1,4})(?= |$)(?: (?:و ?)?(\d{1,4})(?= |$))?/;
const AR_SEASON = new RegExp(`(?:^| )(?:ال)?موسم(?: رقم)? ?(?:(\\d{1,2})(?= |$)|${ORDINAL}(?= |$))`);
const AR_SEASON_FOLDER = new RegExp(`^(?:ال)?موسم(?: رقم)? (?:(\\d{1,2})|${ORDINAL})$`);

function arabicSeason(m: RegExpExecArray | null): number | null {
  if (!m) return null;
  return m[1] !== undefined ? Number(m[1]) : (ORDINALS[m[2] as string] ?? null);
}

/** Season and episode number of one file (rules 3 and 4). */
export function episodeNumber(filePath: string | null | undefined, folders: readonly string[]): EpisodeNumber {
  const base = titleFromFile(filePath);
  const plain = normalize(base);
  let season: number | null;
  let number: number | null = null;
  let numberEnd: number | null = null;

  const m1 = SE_EP.exec(base);
  if (m1) {
    season = Number(m1[1]);
    number = Number(m1[2]);
    numberEnd = end(number, m1[3]);
  } else {
    const m2 = EP.exec(base) ?? AR_EP.exec(plain) ?? ONLY_NUMBER.exec(base.trim());
    if (m2) {
      number = Number(m2[1]);
      numberEnd = end(number, m2[2]);
    }
    const s = SEASON_IN_NAME.exec(base);
    season = arabicSeason(AR_SEASON.exec(plain)) ?? (s ? Number(s[1]) : null);
  }
  if (season === null) {
    for (const f of folders) {
      const t = f.trim();
      const m = SEASON_FOLDER.exec(t);
      season = m ? Number(m[1]) : arabicSeason(AR_SEASON_FOLDER.exec(normalize(t)));
      if (season !== null) break;
    }
  }
  return { season: season ?? 1, number, numberEnd };
}

/** "الحلقة 5", "الحلقتان 11 و12", "الحلقات 11 إلى 13"; the file's own name when it has no number. */
export function episodeName(n: EpisodeNumber, filePath: string | null | undefined): string {
  if (n.number === null) return titleFromFile(filePath) || 'حلقة';
  if (n.numberEnd === null) return `الحلقة ${n.number}`;
  if (n.numberEnd === n.number + 1) return `الحلقتان ${n.number} و${n.numberEnd}`;
  return `الحلقات ${n.number} إلى ${n.numberEnd}`;
}

/** A season's public id: the same for the same series and number at every sync, 32 hex characters like Jellyfin's. */
export function seasonId(seriesJfId: string, season: number): string {
  return createHash('md5').update(`sa7-season:${seriesJfId}:${season}`).digest('hex');
}

export interface SplitEpisode {
  /** Public id: the id of the episode's first file. */
  jfId: string;
  season: number;
  number: number | null;
  numberEnd: number | null;
  name: string;
  /** Only from an episode item with this single file: a merged item's text and picture are another file's. */
  overview: string | null;
  imageTag: string | null;
  runtimeS: number | null;
  addedAt: number | null;
  /** The versions, version_index renumbered from 0. */
  files: FileRow[];
}
export interface SplitSeason {
  jfId: string;
  number: number;
  name: string;
  episodeCount: number;
}
export interface Split {
  seasons: SplitSeason[];
  /** In display order: sort_key is the index. */
  episodes: SplitEpisode[];
  /** Files of the episode items that are not under this series' folder (another item's folder). */
  outside: number;
  /** Their MediaSource ids: another series may take them (T058d). */
  outsideIds: string[];
}

const collator = new Intl.Collator('ar', { numeric: true, sensitivity: 'base' });

/** Rules 1-6: the episodes and seasons of one series from the files of its episode items. */
export function splitEpisodes(series: BaseItemDto, items: readonly BaseItemDto[]): Split {
  const seriesJf = id(series.Id) ?? '';
  const seen = new Set<string>();
  const outsideIds: string[] = [];
  const files: { f: FileRow; n: EpisodeNumber; item: BaseItemDto; single: boolean }[] = [];
  for (const item of items) {
    const rows = fileRows(item);
    for (const f of rows) {
      if (seen.has(f.jf_source_id)) continue;
      seen.add(f.jf_source_id);
      const folders = foldersUnder(series.Path, f.nas_path);
      if (folders === null) {
        outsideIds.push(f.jf_source_id);
        continue;
      }
      files.push({ f, n: episodeNumber(f.nas_path ?? f.file_name, folders), item, single: rows.length === 1 });
    }
  }
  files.sort(
    (a, b) =>
      a.n.season - b.n.season ||
      (a.n.number ?? Infinity) - (b.n.number ?? Infinity) ||
      collator.compare(a.f.file_name, b.f.file_name) ||
      (a.f.file_name < b.f.file_name ? -1 : a.f.file_name > b.f.file_name ? 1 : 0),
  );

  const episodes: SplitEpisode[] = [];
  for (const x of files) {
    const prev = episodes[episodes.length - 1];
    if (prev && x.n.number !== null && prev.season === x.n.season && prev.number === x.n.number) {
      prev.files.push({ ...x.f, version_index: prev.files.length });
      continue;
    }
    const own = x.single && x.f.jf_source_id === id(x.item.Id);
    episodes.push({
      jfId: x.f.jf_source_id,
      season: x.n.season,
      number: x.n.number,
      numberEnd: x.n.numberEnd,
      name: episodeName(x.n, x.f.nas_path ?? x.f.file_name),
      overview: own ? (x.item.Overview ?? null) : null,
      imageTag: own ? (x.item.ImageTags?.Primary ?? null) : null,
      runtimeS: x.f.duration_s,
      addedAt: unixTime(x.item.DateCreated),
      files: [{ ...x.f, version_index: 0 }],
    });
  }

  const counts = new Map<number, number>();
  for (const e of episodes) counts.set(e.season, (counts.get(e.season) ?? 0) + 1);
  const seasons = [...counts].map(([number, episodeCount]) => ({
    jfId: seasonId(seriesJf, number),
    number,
    name: number === 0 ? 'حلقات خاصة' : `الموسم ${number}`,
    episodeCount,
  }));
  return { seasons, episodes, outside: outsideIds.length, outsideIds };
}
