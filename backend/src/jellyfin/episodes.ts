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
// Decision غ (owner, 2026-12-04, after the full audit found 8,647 episode files shown as "versions"
// of other episodes in 373 series). Rules 4 and 5 were widened; nothing is merged across folders:
//   4a. more season folders: a season mark anywhere in the folder's name ("Lucifer S01",
//       "Vikings S02-C", "God's Quiz Season 2", "... الموسم الثاني", "الجزء 2", "قصص ج3"), and
//       the series' own name followed by a number ("همي همك6");
//   4b. folders named by a number only, looked at together (the folders side by side): a few
//       folders with several files each are seasons ("supernatural\1" ... "14"); many folders, or
//       folders of one file, are one folder per EPISODE ("العشق الممنوع\157", "صراع الملوك\06"):
//       the folder's number is the episode's, and its files are its parts ("الجزء 2");
//   4c. any other folder is a group of its own, named by the folder ("ناروتو\بورتو"): it is shown
//       where a season is shown;
//   5a. two files are two versions of one episode only when they lie in the SAME folder.
// Nothing on the NAS or in Jellyfin changes: playback asks Jellyfin for the episode item with the
// file's MediaSourceId, as it already does for a film's versions.

import { createHash } from 'node:crypto';
import { normalize } from '../db/normalize.js';
import { fileRows, id, itemYear, unixTime, type FileRow } from './mapping.js';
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
// On the normalised name (Arabic letters unified, signs turned into spaces, digits Western):
const AR_EP = /(?:^| )(?:ال)?(?:حلقه|حلقات|حلقتان|حلقتين)(?: رقم)? ?(\d{1,4})(?= |$)(?: (?:و ?)?(\d{1,4})(?= |$))?/;
const AR_SEASON = new RegExp(`(?:^| )(?:ال)?موسم(?: رقم)? ?(?:(\\d{1,2})(?= |$)|${ORDINAL}(?= |$))`);
// Rule 4a, on a folder's name. "الجزء الثاني", "الجزء 2", and "ج3" at the end of the name:
const AR_PART_FOLDER = new RegExp(`(?:^| )(?:ال)?جزء(?: رقم)? ?(?:(\\d{1,2})(?= |$)|${ORDINAL}(?= |$))`);
const AR_SHORT_PART_FOLDER = /(?:^| )ج ?(\d{1,2})$/;
const BARE_NUMBER = /^\d{1,4}$/;

function arabicSeason(m: RegExpExecArray | null): number | null {
  if (!m) return null;
  return m[1] !== undefined ? Number(m[1]) : (ORDINALS[m[2] as string] ?? null);
}

interface NameReading {
  /** The season the file's own name gives, or null. */
  season: number | null;
  number: number | null;
  numberEnd: number | null;
  /** The name is a number and nothing else ("015"): inside a folder per episode it counts the parts, not the episodes. */
  bare: boolean;
}

/** What the file's own name says (rule 3, and the first half of rule 4). */
function readFileName(filePath: string | null | undefined): NameReading {
  const base = titleFromFile(filePath);
  const plain = normalize(base);
  const m1 = SE_EP.exec(base);
  if (m1) {
    const number = Number(m1[2]);
    return { season: Number(m1[1]), number, numberEnd: end(number, m1[3]), bare: false };
  }
  const named = EP.exec(base) ?? AR_EP.exec(plain);
  const m2 = named ?? ONLY_NUMBER.exec(base.trim());
  const number = m2 ? Number(m2[1]) : null;
  const s = SEASON_IN_NAME.exec(base);
  return {
    season: arabicSeason(AR_SEASON.exec(plain)) ?? (s ? Number(s[1]) : null),
    number,
    numberEnd: number === null ? null : end(number, m2?.[2]),
    bare: m2 !== null && named === null,
  };
}

const compact = (text: string): string => normalize(text).replace(/ /g, '');

/**
 * The season a folder's name gives (rule 4a), or null. A name that is only a number is not
 * answered here: what it means depends on the folders beside it (rule 4b).
 */
export function seasonOfFolder(name: string, seriesName?: string | null): number | null {
  const t = name.trim();
  if (BARE_NUMBER.test(t)) return null;
  const latin = SEASON_IN_NAME.exec(t);
  if (latin) return Number(latin[1]);
  const plain = normalize(t);
  const arabic = arabicSeason(AR_SEASON.exec(plain)) ?? arabicSeason(AR_PART_FOLDER.exec(plain));
  if (arabic !== null) return arabic;
  const short = AR_SHORT_PART_FOLDER.exec(plain);
  if (short) return Number(short[1]);
  // the series' own name and a number: "همي همك6", "دموع جنات 2"
  const own = seriesName ? compact(seriesName) : '';
  const mine = compact(t);
  if (own && mine.startsWith(own) && /^\d{1,2}$/.test(mine.slice(own.length))) return Number(mine.slice(own.length));
  return null;
}

/**
 * Folders named by a number, side by side: seasons, or one folder per episode (rule 4b)? Measured
 * on the real library (2026-12-04): season folders are few and hold many files ("supernatural" 14
 * folders of 22, "Sherlock" 3 of 3); episode folders are many or hold one file ("العشق الممنوع"
 * 157 of 1, "صراع الملوك" 79 of 3, "الحلم الضائع" 101 of 7, "قلب شجاع" 63 to 81).
 */
export const SEASON_FOLDERS_MAX = 30;
export const SEASON_NUMBER_MAX = 40;
export const FEW_FOLDERS = 12;
export function numberFoldersAreSeasons(filesPerFolder: ReadonlyMap<number, number>): boolean {
  const count = filesPerFolder.size;
  if (count > SEASON_FOLDERS_MAX) return false;
  let files = 0;
  let highest = 0;
  for (const [n, f] of filesPerFolder) {
    files += f;
    if (n > highest) highest = n;
  }
  if (highest > SEASON_NUMBER_MAX) return false;
  // (no folder at all: 0 / 0 is not a number, and nothing is at least 2 then)
  return files / count >= (count <= FEW_FOLDERS ? 2 : 5);
}

/**
 * Season and episode number of one file from its name and its folders' names (rules 3, 4 and 4a).
 * Folders named by a number only are passed over here: splitEpisodes looks at them together.
 */
export function episodeNumber(filePath: string | null | undefined, folders: readonly string[], seriesName?: string | null): EpisodeNumber {
  const r = readFileName(filePath);
  let season = r.season;
  for (const f of folders) {
    if (season !== null) break;
    season = seasonOfFolder(f, seriesName);
  }
  return { season: season ?? 1, number: r.number, numberEnd: r.numberEnd };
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

/** A group's public id: from its folder, so that a new folder beside it changes no other group's id. */
export function groupId(seriesJfId: string, folder: string): string {
  // (a group's folder is never a number alone, so this is never a numbered season's id)
  return createHash('md5').update(`sa7-season:${seriesJfId}:${folder}`).digest('hex');
}

export interface SplitEpisode {
  /** Public id: the id of the episode's first file. */
  jfId: string;
  /** The key of its season or group among this series' (SplitSeason.number). */
  season: number;
  /** The season's real number; null in a group named by its folder (rule 4c). */
  seasonNo: number | null;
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
  /** ق-08: the years Jellyfin dates the episode items of this folder's files by, oldest first, each once. */
  years: number[];
}

const collator = new Intl.Collator('ar', { numeric: true, sensitivity: 'base' });

/** Groups named by their folder come after the numbered seasons (rule 4c). */
export const GROUP_BASE = 1000;

interface Placed {
  f: FileRow;
  item: BaseItemDto;
  single: boolean;
  r: NameReading;
  /** Folders between the series and the file, nearest first. */
  folders: string[];
  /** The file's own folder, for rule 5a. */
  dir: string;
  season: number | null;
  /** Rule 4c: the folders that name its group, outermost first; empty in a numbered season. */
  group: string[];
  number: number | null;
  numberEnd: number | null;
  /** Rule 4b: its number is its folder's, so the files of that folder are parts of one episode. */
  part: boolean;
  key: number;
}

const dirKey = (folders: readonly string[]): string => folders.map((x) => x.trim().toLowerCase()).reverse().join('/');

/** Rules 1-6: the episodes and seasons of one series from the files of its episode items. */
export function splitEpisodes(series: BaseItemDto, items: readonly BaseItemDto[]): Split {
  const seriesJf = id(series.Id) ?? '';
  const seriesName = (series.Path ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() || null;
  const seen = new Set<string>();
  const outsideIds: string[] = [];
  const files: Placed[] = [];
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
      files.push({
        f, item, single: rows.length === 1, r: readFileName(f.nas_path ?? f.file_name), folders, dir: dirKey(folders),
        season: null, group: [], number: null, numberEnd: null, part: false, key: 1,
      });
    }
  }

  // Rule 4b: the folders named by a number, counted with the folders beside them.
  const beside = new Map<string, Map<number, number>>();
  for (const x of files) {
    x.folders.forEach((name, i) => {
      if (!BARE_NUMBER.test(name.trim())) return;
      const parent = dirKey(x.folders.slice(i + 1));
      const set = beside.get(parent) ?? new Map<number, number>();
      set.set(Number(name), (set.get(Number(name)) ?? 0) + 1);
      beside.set(parent, set);
    });
  }
  const seasons4b = new Map<string, boolean>();
  for (const [parent, set] of beside) seasons4b.set(parent, numberFoldersAreSeasons(set));

  for (const x of files) {
    let season = x.r.season;
    let episodeFolder: number | null = null;
    const names: string[] = [];
    if (season === null) {
      // from the series' folder down to the file's
      for (let i = x.folders.length - 1; i >= 0; i -= 1) {
        const name = (x.folders[i] as string).trim();
        if (BARE_NUMBER.test(name)) {
          if (season === null && seasons4b.get(dirKey(x.folders.slice(i + 1)))) season = Number(name);
          else episodeFolder = Number(name);
          continue;
        }
        const n = seasonOfFolder(name, seriesName);
        if (n !== null) season = n;
        // inside a season, a folder that says nothing ("720p") changes nothing
        else if (season === null) names.push(name);
      }
      // a season inside a folder of its own ("مسلسلات مهمة\\Jack Ryan\\S1") is that folder's, not the series'
      if (names.length && season !== null) {
        names.push(`الموسم ${season}`);
        season = null;
      }
    }
    x.group = names;
    x.season = season ?? (names.length ? null : 1);
    x.part = episodeFolder !== null && (x.r.number === null || x.r.bare);
    x.number = x.part ? episodeFolder : x.r.number;
    x.numberEnd = x.part ? null : x.r.numberEnd;
  }

  // The groups, in the order of their names, after the numbered seasons.
  const groupName = (x: Placed): string => x.group.join(' · ');
  const groups = [...new Set(files.filter((x) => x.season === null).map((x) => dirKey([...x.group].reverse())))];
  const shown = new Map<string, string>();
  for (const x of files) {
    if (x.season !== null) continue;
    const k = dirKey([...x.group].reverse());
    const had = shown.get(k);
    // one folder written with other capitals in two paths: always the same one of the two
    if (had === undefined || groupName(x) < had) shown.set(k, groupName(x));
  }
  groups.sort((a, b) => collator.compare(shown.get(a) as string, shown.get(b) as string) || (a < b ? -1 : 1));
  for (const x of files) x.key = x.season ?? GROUP_BASE + groups.indexOf(dirKey([...x.group].reverse()));

  files.sort(
    (a, b) =>
      a.key - b.key ||
      (a.number ?? Infinity) - (b.number ?? Infinity) ||
      (a.dir < b.dir ? -1 : a.dir > b.dir ? 1 : 0) ||
      collator.compare(a.f.file_name, b.f.file_name) ||
      (a.f.file_name < b.f.file_name ? -1 : a.f.file_name > b.f.file_name ? 1 : 0),
  );

  const episodes: SplitEpisode[] = [];
  const placedOf: Placed[] = [];
  for (const x of files) {
    const prev = episodes[episodes.length - 1];
    const before = placedOf[placedOf.length - 1];
    // rule 5a: versions only in the same folder; rule 4b: the files of an episode's folder are its parts
    if (prev && before && !x.part && x.number !== null && before.key === x.key && prev.number === x.number && before.dir === x.dir) {
      prev.files.push({ ...x.f, version_index: prev.files.length });
      continue;
    }
    const own = x.single && x.f.jf_source_id === id(x.item.Id);
    episodes.push({
      jfId: x.f.jf_source_id,
      season: x.key,
      seasonNo: x.season,
      number: x.number,
      numberEnd: x.numberEnd,
      name: episodeName({ season: x.key, number: x.number, numberEnd: x.numberEnd }, x.f.nas_path ?? x.f.file_name),
      overview: own ? (x.item.Overview ?? null) : null,
      imageTag: own ? (x.item.ImageTags?.Primary ?? null) : null,
      runtimeS: x.f.duration_s,
      addedAt: unixTime(x.item.DateCreated),
      files: [{ ...x.f, version_index: 0 }],
    });
    placedOf.push(x);
  }
  // Rule 4b: several files in one episode's folder are named as its parts, in the order of their names.
  for (let i = 0; i < episodes.length; ) {
    let j = i + 1;
    const a = placedOf[i] as Placed;
    // (the files of one folder that take its number: the same season and the same number, one after the other)
    while (a.part && j < episodes.length && (placedOf[j] as Placed).part && (placedOf[j] as Placed).dir === a.dir) j += 1;
    if (j - i > 1) for (let k = i; k < j; k += 1) (episodes[k] as SplitEpisode).name = `الجزء ${k - i + 1}`;
    i = j;
  }

  const counts = new Map<number, number>();
  for (const e of episodes) counts.set(e.season, (counts.get(e.season) ?? 0) + 1);
  const seasons = [...counts].map(([number, episodeCount]) => {
    const group = number >= GROUP_BASE ? (groups[number - GROUP_BASE] as string) : null;
    return {
      jfId: group === null ? seasonId(seriesJf, number) : groupId(seriesJf, group),
      number,
      name: group !== null ? (shown.get(group) as string) : number === 0 ? 'حلقات خاصة' : `الموسم ${number}`,
      episodeCount,
    };
  });
  // ق-08: only the items whose files this series took; a merged item dates all its files by one episode
  const years = [...new Set(files.map((x) => itemYear(x.item)).filter((y): y is number => y !== null))].sort((a, b) => a - b);
  return { seasons, episodes, outside: outsideIds.length, outsideIds, years };
}
