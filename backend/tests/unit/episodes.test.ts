// T058c — episodes from files. The names are the formats found in the batch 3 sample on the
// server (libraries-plan.md, "فكّ الحلقات"), and what Jellyfin 12.4 did with them.

import { describe, expect, it } from 'vitest';
import {
  GROUP_BASE, episodeName, episodeNumber, foldersUnder, groupId, numberFoldersAreSeasons, seasonId, seasonOfFolder, splitEpisodes,
} from '../../src/jellyfin/episodes.js';
import { titleRow } from '../../src/jellyfin/mapping.js';
import { folderTitle } from '../../src/jellyfin/names.js';
import type { BaseItemDto } from '../../src/jellyfin/types.js';

const kindA = (s: string): string => new TextDecoder('windows-1256').decode(new TextEncoder().encode(s)); // UTF-8 read as Windows-1256
const NAS = '\\\\192.168.50.233\\sa7-04\\مسلسلات\\المسلسلات الهندية';
const num = (file: string, folders: string[] = []) => episodeNumber(`${NAS}\\x\\${file}`, folders);

describe('episodeNumber: the formats of the sample (rule 3 and 4)', () => {
  it('a name that is only a number: Jellyfin merged these into one episode; here each is its own', () => {
    expect(num('001.mp4', ['S1'])).toEqual({ season: 1, number: 1, numberEnd: null });
    expect(num('015.mp4', ['S1'])).toEqual({ season: 1, number: 15, numberEnd: null });
    expect(num('1.mp4')).toEqual({ season: 1, number: 1, numberEnd: null });
    expect(num('361.mkv', ['S2'])).toEqual({ season: 2, number: 361, numberEnd: null });
    expect(num('012 720p.mp4')).toEqual({ season: 1, number: 12, numberEnd: null }); // a quality mark only
    expect(num('05 HD.mp4')).toEqual({ season: 1, number: 5, numberEnd: null });
    expect(num('05 مدبلج.mp4')).toEqual({ season: 1, number: null, numberEnd: null }); // any other word: not a number name
  });
  it('Ep without a season: the number, and the season from the folder or 1', () => {
    expect(num('Dawene.Ep01.720p.WEB-DL.mp4')).toEqual({ season: 1, number: 1, numberEnd: null });
    expect(num('Dawene.Ep17.720p.mp4', ['S3'])).toEqual({ season: 3, number: 17, numberEnd: null });
    expect(num('Dawene S2 HD Ep05.mp4', ['S3'])).toEqual({ season: 2, number: 5, numberEnd: null }); // the season in the name, apart
    expect(num('Kumkum Episode 205.mp4')).toEqual({ season: 1, number: 205, numberEnd: null });
  });
  it('Se03.Ep01 and S01.Ep01: season and number from the name (Jellyfin lost the season)', () => {
    expect(num('Al-Rabta.Se03.Ep01.720p.mp4')).toEqual({ season: 3, number: 1, numberEnd: null });
    expect(num('Al-Rabta.S01.Ep12.mp4', ['S4'])).toEqual({ season: 1, number: 12, numberEnd: null });
    expect(num('Al-Rabta.Ep05.mp4', ['S4'])).toEqual({ season: 4, number: 5, numberEnd: null });
  });
  it('S01-E01 and S01E01, which Jellyfin read right', () => {
    expect(num('Li.Ajliki.Mahma.Kan.S01-E01.1080p.mp4')).toEqual({ season: 1, number: 1, numberEnd: null });
    expect(num('Show.S02E07.HDTV.x264.mkv')).toEqual({ season: 2, number: 7, numberEnd: null });
    expect(num('Season 2 Episode 3.mp4')).toEqual({ season: 2, number: 3, numberEnd: null });
    expect(num('Show.S02E07.mkv', ['S5'])).toEqual({ season: 2, number: 7, numberEnd: null }); // the name wins over the folder
  });
  it('Arabic names, which Jellyfin numbered wrong (S1E1 for 29 and 30, S2E2 for 23)', () => {
    expect(num('خفايا القلوب موسم 1 - الحلقة رقم 30.mp4')).toEqual({ season: 1, number: 30, numberEnd: null });
    expect(num('خفايا القلوب موسم 1 - الحلقة رقم 29.mp4')).toEqual({ season: 1, number: 29, numberEnd: null });
    expect(num('الرابطة موسم 2 حلقة 23 HD.mp4')).toEqual({ season: 2, number: 23, numberEnd: null });
    expect(num('الرابطة موسم 2 حلقة 31.mp4')).toEqual({ season: 2, number: 31, numberEnd: null });
    expect(num('حلاوة الحب الحلقة30.mp4')).toEqual({ season: 1, number: 30, numberEnd: null });
    expect(num('قرية الحلقة ١٥.mp4')).toEqual({ season: 1, number: 15, numberEnd: null }); // Eastern digits
    expect(num('مسلسل الموسم الثاني الحلقة 4.mp4')).toEqual({ season: 2, number: 4, numberEnd: null });
    expect(num(`${kindA('قلوب انانية الحلقة 7')}.mp4`)).toEqual({ season: 1, number: 7, numberEnd: null }); // a broken file name
  });
  it('double files: one episode with its first number, the second kept for the name', () => {
    expect(num('011+012.mp4')).toEqual({ season: 1, number: 11, numberEnd: 12 });
    expect(num('53-54.mp4')).toEqual({ season: 1, number: 53, numberEnd: 54 });
    expect(num('21 + 22.mp4')).toEqual({ season: 1, number: 21, numberEnd: 22 });
    expect(num('Show.S01E11-E12.mkv')).toEqual({ season: 1, number: 11, numberEnd: 12 });
    expect(num('Show.S01E11E12.mkv')).toEqual({ season: 1, number: 11, numberEnd: 12 });
    expect(num('Dawene.Ep03-Ep04.mp4')).toEqual({ season: 1, number: 3, numberEnd: 4 });
    expect(num('مسلسل الحلقة 11 و 12.mp4')).toEqual({ season: 1, number: 11, numberEnd: 12 });
  });
  it('a second number that is not a double: a year, a resolution, a far number', () => {
    expect(num('مسلسل الحلقة 5 2020.mp4')).toEqual({ season: 1, number: 5, numberEnd: null });
    expect(num('Show.S01E05-720p.mkv')).toEqual({ season: 1, number: 5, numberEnd: null });
    expect(num('Show.S01E05.1080p.mkv')).toEqual({ season: 1, number: 5, numberEnd: null });
    expect(num('005+009.mp4')).toEqual({ season: 1, number: 5, numberEnd: null });
    expect(num('12-03.mp4')).toEqual({ season: 1, number: 12, numberEnd: null }); // a smaller second number
  });
  it('the season folder: Latin and Arabic forms, nearest first, other folders skipped', () => {
    expect(num('001.mp4', ['Season 3'])).toMatchObject({ season: 3 });
    expect(num('001.mp4', ['S 02'])).toMatchObject({ season: 2 });
    expect(num('001.mp4', ['الموسم 4'])).toMatchObject({ season: 4 });
    expect(num('001.mp4', ['الموسم الثاني'])).toMatchObject({ season: 2 });
    expect(num('001.mp4', ['موسم ٣'])).toMatchObject({ season: 3 });
    expect(num('001.mp4', ['HD', 'S2', 'S7'])).toMatchObject({ season: 2 });
    expect(num('001.mp4', ['مترجم', '2023'])).toMatchObject({ season: 1 });
  });
  it('no number anywhere: no number (sorted after the numbered ones, by file name)', () => {
    expect(num('المقدمة.mp4')).toEqual({ season: 1, number: null, numberEnd: null });
    expect(num('Behind the scenes.mkv', ['S2'])).toEqual({ season: 2, number: null, numberEnd: null });
    expect(num('mission 2020.mp4')).toEqual({ season: 1, number: null, numberEnd: null }); // a word with a number is not a number name
  });
});

describe('episodeName (rule 6)', () => {
  it('"الحلقة N", a double, three at once, and the file name when there is no number', () => {
    expect(episodeName({ season: 1, number: 5, numberEnd: null }, 'x\\005.mp4')).toBe('الحلقة 5');
    expect(episodeName({ season: 1, number: 11, numberEnd: 12 }, 'x\\011+012.mp4')).toBe('الحلقتان 11 و12');
    expect(episodeName({ season: 1, number: 11, numberEnd: 13 }, 'x')).toBe('الحلقات 11 إلى 13');
    expect(episodeName({ season: 1, number: null, numberEnd: null }, 'x\\المقدمة_الرسمية.mp4')).toBe('المقدمة الرسمية');
  });
});

describe('foldersUnder (rule 2)', () => {
  const series = `${NAS}\\2020\\قلوب انانية`;
  it('the folders between the series and the file, nearest first', () => {
    expect(foldersUnder(series, `${series}\\S2\\HD\\001.mp4`)).toEqual(['HD', 'S2']);
    expect(foldersUnder(series, `${series}\\001.mp4`)).toEqual([]);
    expect(foldersUnder(`${series}\\`, `${series}\\S1\\001.mp4`)).toEqual(['S1']);
  });
  it('a file in another folder is not this series\' (the same series in another year)', () => {
    expect(foldersUnder(series, `${NAS}\\2023\\قلوب انانية\\001.mp4`)).toBeNull();
    expect(foldersUnder(series, `${series} 2\\001.mp4`)).toBeNull(); // a folder whose name only starts the same
  });
  it('compares without case and with either separator', () => {
    expect(foldersUnder('\\\\NAS\\Share\\Show', '//nas/share/show/S1/a.mp4')).toEqual(['S1']);
  });
  it('without a series folder: the file\'s own folder', () => {
    expect(foldersUnder(null, `${series}\\S3\\001.mp4`)).toEqual(['S3']);
  });
});

// ---- splitEpisodes ----

let n = 0;
const hex = (): string => (++n).toString(16).padStart(32, '0');
const source = (path: string, more: object = {}) => ({
  Id: hex(), Path: path, Container: 'mp4', RunTimeTicks: 25 * 60 * 10_000_000,
  MediaStreams: [{ Type: 'Video' as const, Codec: 'h264', Width: 1280, BitDepth: 8 }, { Type: 'Audio' as const, Codec: 'aac', Index: 1 }],
  ...more,
});
/** An episode item; the first source has the item's id, as in Jellyfin. */
const episode = (paths: string[], more: Partial<BaseItemDto> = {}): BaseItemDto => {
  const sources = paths.map((p) => source(p));
  return { Id: sources[0]?.Id, Type: 'Episode', Name: 'x', DateCreated: '2026-11-01T00:00:00Z', MediaSources: sources, ...more };
};
const show = (path: string): BaseItemDto => ({ Id: hex(), Type: 'Series', Name: 'मीत', Path: path });
const brief = (s: ReturnType<typeof splitEpisodes>) => s.episodes.map((e) => `${e.season}.${e.number ?? '-'}${e.numberEnd ? `-${e.numberEnd}` : ''}x${e.files.length}`);

describe('splitEpisodes (rules 1, 2, 5, 6)', () => {
  it('one merged item of 22 files (batch 1, "جديد المسلسلات") becomes 22 episodes, ids from the files', () => {
    const dir = '\\\\nas\\sa7-02\\كل جديد\\مسلسل';
    const files = Array.from({ length: 22 }, (_, i) => `${dir}\\S1\\${String(22 - i).padStart(3, '0')}.mp4`);
    const merged = episode(files, { IndexNumber: 1, ParentIndexNumber: 0, Overview: 'نص لحلقة أخرى', ImageTags: { Primary: 't' } });
    const s = splitEpisodes(show(dir), [merged]);
    expect(s.episodes.map((e) => e.number)).toEqual(Array.from({ length: 22 }, (_, i) => i + 1));
    expect(s.episodes.every((e) => e.season === 1 && e.files.length === 1 && e.files[0]?.version_index === 0)).toBe(true);
    expect(s.episodes.map((e) => e.jfId)).toEqual(s.episodes.map((e) => e.files[0]?.jf_source_id));
    expect(new Set(s.episodes.map((e) => e.jfId)).size).toBe(22);
    expect(s.episodes.every((e) => e.files[0]?.jf_item_id === merged.Id)).toBe(true); // played through the merged item
    expect(s.episodes[0]).toMatchObject({ name: 'الحلقة 1', overview: null, imageTag: null, runtimeS: 1500 });
    expect(s.episodes.every((e) => e.overview === null && e.imageTag === null)).toBe(true); // not even the file that has the item's id
    expect(s.seasons).toEqual([{ jfId: expect.stringMatching(/^[0-9a-f]{32}$/), number: 1, name: 'الموسم 1', episodeCount: 22 }]);
    expect(s.outside).toBe(0);
  });

  it('one series in two year folders: each item keeps the files of its own folder only', () => {
    const a = `${NAS}\\2020\\قلوب انانية`;
    const b = `${NAS}\\2023\\قلوب انانية`;
    const items = [episode([`${a}\\001.mp4`, `${a}\\002.mp4`]), episode([`${b}\\001.mp4`]), episode([`${b}\\002.mp4`])];
    const sa = splitEpisodes(show(a), items);
    const sb = splitEpisodes(show(b), items);
    expect([brief(sa), sa.outside]).toEqual([['1.1x1', '1.2x1'], 2]);
    expect([brief(sb), sb.outside]).toEqual([['1.1x1', '1.2x1'], 2]);
    expect(sa.episodes.some((e) => sb.episodes.some((f) => f.jfId === e.jfId))).toBe(false);
  });

  it('order: season, number, then file name; files without a number last in their season', () => {
    const dir = '\\\\nas\\s\\Show';
    const s = splitEpisodes(show(dir), [
      episode([`${dir}\\S2\\002.mp4`, `${dir}\\S2\\001.mp4`]),
      episode([`${dir}\\S1\\الخاتمة.mp4`, `${dir}\\S1\\010.mp4`, `${dir}\\S1\\002.mp4`, `${dir}\\S1\\المقدمة.mp4`]),
      episode([`${dir}\\Show.S00E01.mkv`]),
    ]);
    expect(brief(s)).toEqual(['0.1x1', '1.2x1', '1.10x1', '1.-x1', '1.-x1', '2.1x1', '2.2x1']);
    expect(s.episodes.slice(3, 5).map((e) => e.name)).toEqual(['الخاتمة', 'المقدمة']);
    expect(s.seasons.map((x) => [x.number, x.name, x.episodeCount])).toEqual([[0, 'حلقات خاصة', 1], [1, 'الموسم 1', 4], [2, 'الموسم 2', 2]]);
  });

  it('the number decides before the file name', () => {
    const dir = '\\\\nas\\s\\Show';
    expect(brief(splitEpisodes(show(dir), [episode([`${dir}\\A.S01E02.mkv`, `${dir}\\Z.S01E01.mkv`])]))).toEqual(['1.1x1', '1.2x1']);
  });

  it('two files with the same number in the same folder are two versions of one episode', () => {
    const dir = '\\\\nas\\s\\Show';
    const s = splitEpisodes(show(dir), [episode([`${dir}\\S1\\05 HD.mp4`]), episode([`${dir}\\S1\\Show.S01E05.mkv`, `${dir}\\S2\\005.mp4`])]);
    expect(brief(s)).toEqual(['1.5x2', '2.5x1']);
    const [first] = s.episodes;
    expect(first?.files.map((f) => [f.file_name, f.version_index])).toEqual([['05 HD.mp4', 0], ['Show.S01E05.mkv', 1]]);
    expect(first?.jfId).toBe(first?.files[0]?.jf_source_id);
  });

  it('a file listed twice (in two items) is one episode', () => {
    const dir = '\\\\nas\\s\\Show';
    const one = episode([`${dir}\\001.mp4`]);
    const twice = { ...one, Id: hex(), MediaSources: one.MediaSources };
    expect(brief(splitEpisodes(show(dir), [one, twice]))).toEqual(['1.1x1']);
  });

  it("an item with a single file of its own keeps its overview and picture (the picture is asked by the episode's id)", () => {
    const dir = '\\\\nas\\s\\Show';
    const s = splitEpisodes(show(dir), [episode([`${dir}\\Show.S01E01.mkv`], { Overview: 'البداية', ImageTags: { Primary: 'p1' } })]);
    expect(s.episodes[0]).toMatchObject({ overview: 'البداية', imageTag: 'p1' });
    expect(s.episodes[0]?.addedAt).toBe(Date.parse('2026-11-01T00:00:00Z') / 1000);
    const other = episode([`${dir}\\Show.S01E02.mkv`], { Overview: 'نص', ImageTags: { Primary: 'p2' } });
    other.Id = hex(); // its one file has another id: the picture asked by the file's id would not be this one
    expect(splitEpisodes(show(dir), [other]).episodes[0]).toMatchObject({ overview: null, imageTag: null });
  });

  it('season ids are the same at every sync, and differ between series and seasons', () => {
    expect(seasonId('a'.repeat(32), 1)).toBe(seasonId('a'.repeat(32), 1));
    expect(seasonId('a'.repeat(32), 1)).toMatch(/^[0-9a-f]{32}$/);
    expect(new Set([seasonId('a'.repeat(32), 1), seasonId('a'.repeat(32), 2), seasonId('b'.repeat(32), 1)]).size).toBe(3);
  });
});

// ---- decision غ (2026-12-04): the shapes the full audit found on the real NAS ----

describe('seasonOfFolder (rule 4a): more season folders', () => {
  it('a season mark anywhere in the name, Latin', () => {
    expect(seasonOfFolder('Lucifer S01')).toBe(1);
    expect(seasonOfFolder('Vikings S02-C')).toBe(2);
    expect(seasonOfFolder("God's Quiz Season 2")).toBe(2);
    expect(seasonOfFolder('StartUp.Season.1.Complete.720p')).toBe(1);
    expect(seasonOfFolder('Liar Game s1  2013')).toBe(1);
    expect(seasonOfFolder(' S 03 ')).toBe(3);
  });
  it('Arabic: "الموسم" and "الجزء" with a number or a word, and "ج3" at the end', () => {
    expect(seasonOfFolder('Love ft Marriage and Divorce قصة زواح وحب الموسم الثالث')).toBe(3);
    expect(seasonOfFolder('الكبير اوي الموسم 2')).toBe(2);
    expect(seasonOfFolder('الجزء الثاني')).toBe(2);
    expect(seasonOfFolder('باكي الخطاف الجزء 2')).toBe(2);
    expect(seasonOfFolder('جزء رقم ٤')).toBe(4);
    expect(seasonOfFolder('قصص ج٣')).toBe(3);
    expect(seasonOfFolder('ج 2 قصص')).toBeNull(); // only at the end: "ج" alone is a letter
  });
  it("the series' own name and a number", () => {
    expect(seasonOfFolder('همي همك6', 'همي همك')).toBe(6);
    expect(seasonOfFolder('دموع جنات 2', 'دموع جنات')).toBe(2);
    expect(seasonOfFolder('دموع  جنات - 3', 'دموع جنات')).toBe(3);
    expect(seasonOfFolder('دموع جنات 2')).toBeNull(); // the series is not known
    expect(seasonOfFolder('دموع جنات 2', 'ورد وشوك')).toBeNull();
    expect(seasonOfFolder('همي همك123', 'همي همك')).toBeNull(); // not a season number
    expect(seasonOfFolder('همي همك', 'همي همك')).toBeNull();
    expect(seasonOfFolder('1 2')).toBeNull(); // no series name: digits with a space are not "nothing and a number"
    expect(seasonOfFolder('- 7', '')).toBeNull();
  });
  it('what is not a season', () => {
    expect(seasonOfFolder('بورتو')).toBeNull();
    expect(seasonOfFolder('Class 07')).toBeNull();
    expect(seasonOfFolder('Blue S 2020')).toBeNull();
    expect(seasonOfFolder('Extras')).toBeNull();
    expect(seasonOfFolder('12')).toBeNull(); // a number alone is judged with the folders beside it
    expect(seasonOfFolder('12', '1')).toBeNull();
  });
  it('episodeNumber takes it from the folders, nearest first, and the file name still comes first', () => {
    expect(num('001.mp4', ['Lucifer S03'])).toMatchObject({ season: 3, number: 1 });
    expect(num('001.mp4', ['720p', 'الجزء الثاني'])).toMatchObject({ season: 2 });
    expect(num('Show.S05E01.mkv', ['Lucifer S03'])).toMatchObject({ season: 5 });
    expect(episodeNumber(`${NAS}\\x\\001.mp4`, ['همي همك6'], 'همي همك')).toMatchObject({ season: 6 });
    expect(num('001.mp4', ['7'])).toMatchObject({ season: 1 }); // a number alone: not here
  });
});

describe('numberFoldersAreSeasons (rule 4b): the real folders of 2026-12-04', () => {
  const folders = (count: number, files: number, from = 1) => new Map(Array.from({ length: count }, (_, i) => [from + i, files] as const));
  it('few folders with several files each are seasons', () => {
    expect(numberFoldersAreSeasons(folders(14, 22))).toBe(true); // supernatural
    expect(numberFoldersAreSeasons(folders(3, 3))).toBe(true); // Sherlock
    expect(numberFoldersAreSeasons(folders(1, 3))).toBe(true); // About a Boy\1
    expect(numberFoldersAreSeasons(folders(12, 2))).toBe(true);
    expect(numberFoldersAreSeasons(folders(13, 5))).toBe(true);
    expect(numberFoldersAreSeasons(folders(30, 5))).toBe(true);
    expect(numberFoldersAreSeasons(folders(2, 10, 39))).toBe(true); // 39 and 40
  });
  it('many folders, or folders of one file, are one folder per episode', () => {
    expect(numberFoldersAreSeasons(folders(157, 1))).toBe(false); // العشق الممنوع
    expect(numberFoldersAreSeasons(folders(79, 3))).toBe(false); // صراع الملوك
    expect(numberFoldersAreSeasons(folders(101, 7))).toBe(false); // الحلم الضائع
    expect(numberFoldersAreSeasons(folders(31, 5))).toBe(false);
    expect(numberFoldersAreSeasons(folders(13, 4))).toBe(false); // حي الحكمة
    expect(numberFoldersAreSeasons(folders(12, 1))).toBe(false); // بقايا صور
    expect(numberFoldersAreSeasons(folders(4, 1))).toBe(false); // رايح فين 1
    expect(numberFoldersAreSeasons(folders(5, 4, 63))).toBe(false); // قلب شجاع\63 ... 67
    expect(numberFoldersAreSeasons(folders(2, 10, 40))).toBe(false); // 40 and 41
    expect(numberFoldersAreSeasons(new Map())).toBe(false);
  });
  it('the average decides, not each folder', () => {
    expect(numberFoldersAreSeasons(new Map([[1, 1], [2, 3]]))).toBe(true); // 4 files in 2 folders
    expect(numberFoldersAreSeasons(new Map([[1, 1], [2, 2]]))).toBe(false);
  });
});

describe('splitEpisodes, decision غ: nothing is merged across folders', () => {
  const root = '\\\\nas\\s';
  const each = (dir: string, files: string[]): BaseItemDto[] => files.map((f) => episode([`${dir}\\${f}`]));
  const names = (s: ReturnType<typeof splitEpisodes>) => s.seasons.map((x) => `${x.number}:${x.name}:${x.episodeCount}`);

  it('season folders named by a number (supernatural: 307 files were shown as 23 episodes)', () => {
    const dir = `${root}\\supernatural`;
    // Jellyfin gives the two files numbered 001 as one item
    const series = show(dir);
    const s = splitEpisodes(series, [episode([`${dir}\\1\\001.avi`, `${dir}\\2\\001.avi`]), ...each(dir, ['1\\002.avi', '2\\002.avi', '2\\003.avi'])]);
    expect(s.seasons.map((x) => x.jfId)).toEqual([seasonId(String(series.Id), 1), seasonId(String(series.Id), 2)]); // the ids these seasons had before
    expect(brief(s)).toEqual(['1.1x1', '1.2x1', '2.1x1', '2.2x1', '2.3x1']);
    expect(names(s)).toEqual(['1:الموسم 1:2', '2:الموسم 2:3']);
    expect(s.episodes.map((e) => e.seasonNo)).toEqual([1, 1, 2, 2, 2]);
  });

  it('season folders with the series name before the mark, and the series name with a number', () => {
    const dir = `${root}\\همي همك`;
    const s = splitEpisodes(show(dir), each(dir, ['همي همك6\\001.mp4', 'همي همك 2\\001.mp4', 'Lucifer S03\\001.mp4', 'الجزء الرابع\\001.mp4', '001.mp4']));
    expect(brief(s)).toEqual(['1.1x1', '2.1x1', '3.1x1', '4.1x1', '6.1x1']);
  });

  it('any other folder is a group of its own, after the seasons, named by the folder (ناروتو)', () => {
    const dir = `${root}\\ناروتو`;
    const series = show(dir);
    const s = splitEpisodes(series, each(dir, ['شيبودن\\001.mp4', 'بورتو\\001.MP4', 'الموسم الاول\\001.mp4', 'بورتو\\002.MP4']));
    expect(brief(s)).toEqual(['1.1x1', `${GROUP_BASE}.1x1`, `${GROUP_BASE}.2x1`, `${GROUP_BASE + 1}.1x1`]);
    expect(names(s)).toEqual(['1:الموسم 1:1', `${GROUP_BASE}:بورتو:2`, `${GROUP_BASE + 1}:شيبودن:1`]);
    expect(s.episodes.map((e) => e.seasonNo)).toEqual([1, null, null, null]);
    expect(s.episodes.map((e) => e.name)).toEqual(['الحلقة 1', 'الحلقة 1', 'الحلقة 2', 'الحلقة 1']);
    // a group's id comes from its folder: a new folder before it moves its key, not its id
    const id = String(series.Id);
    expect(s.seasons.map((x) => x.jfId)).toEqual([seasonId(id, 1), groupId(id, 'بورتو'), groupId(id, 'شيبودن')]);
    const more = splitEpisodes(series, each(dir, ['شيبودن\\001.mp4', 'أفلام\\001.mp4']));
    expect(more.seasons.map((x) => [x.number, x.jfId])).toEqual([[GROUP_BASE, groupId(id, 'أفلام')], [GROUP_BASE + 1, groupId(id, 'شيبودن')]]);
    expect(groupId(id, 'بورتو')).toMatch(/^[0-9a-f]{32}$/);
    expect(new Set([groupId(id, 'بورتو'), groupId(id, 'شيبودن'), groupId('f'.repeat(32), 'بورتو'), seasonId(id, GROUP_BASE)]).size).toBe(4);
  });

  it('a group inside a group is named by both folders, outermost first; the same folder written with other capitals is one group', () => {
    const dir = `${root}\\منوع`;
    const s = splitEpisodes(show(dir), each(dir, ['Kids\\Tom\\1.mp4', 'kids\\tom\\2.mp4', 'Kids\\Jerry\\1.mp4']));
    expect(names(s)).toEqual([`${GROUP_BASE}:Kids · Jerry:1`, `${GROUP_BASE + 1}:Kids · Tom:2`]);
  });

  it('one folder per episode with one file each (العشق الممنوع): the folder numbers the episode', () => {
    const dir = `${root}\\العشق الممنوع`;
    const s = splitEpisodes(show(dir), each(dir, Array.from({ length: 13 }, (_, i) => `${i + 1}\\video.mp4`)));
    expect(s.episodes.map((e) => `${e.season}.${e.number}:${e.name}`)).toEqual(Array.from({ length: 13 }, (_, i) => `1.${i + 1}:الحلقة ${i + 1}`));
    expect(names(s)).toEqual(['1:الموسم 1:13']);
  });

  it('one folder per episode with its parts (صراع الملوك: 251 files were shown as 37 episodes)', () => {
    const dir = `${root}\\صراع الملوك`;
    const folders = Array.from({ length: 13 }, (_, i) => String(i + 1).padStart(2, '0'));
    const s = splitEpisodes(show(dir), each(dir, folders.flatMap((f) => (f === '13' ? [`${f}\\01.mp4`] : [`${f}\\02.mp4`, `${f}\\01.mp4`, `${f}\\03.mp4`]))));
    expect(s.episodes).toHaveLength(12 * 3 + 1);
    expect(s.episodes.slice(0, 4).map((e) => `${e.season}.${e.number}:${e.name}:${e.files[0]?.file_name}x${e.files.length}`)).toEqual([
      '1.1:الجزء 1:01.mp4x1', '1.1:الجزء 2:02.mp4x1', '1.1:الجزء 3:03.mp4x1', '1.2:الجزء 1:01.mp4x1',
    ]);
    // an episode whose folder holds one file is not a "part"
    expect(s.episodes[36]).toMatchObject({ number: 13, name: 'الحلقة 13', numberEnd: null });
  });

  it("in an episode's folder a file that names its own episode keeps it, and files without a number are parts", () => {
    const dir = `${root}\\الحلم الضائع`;
    const all = Array.from({ length: 13 }, (_, i) => `${i + 1}\\x.mp4`).filter((f) => !f.startsWith('10\\') && !f.startsWith('5\\'));
    const s = splitEpisodes(show(dir), each(dir, [...all, '10\\الحلقة 11.mp4', '5\\7olm_v5_Part2.mp4', '5\\7olm_v5_Part1.mp4', '5\\011-012.mp4']));
    const at = (n: number) => s.episodes.filter((e) => e.number === n).map((e) => `${e.name}:${e.numberEnd}`);
    expect(at(11)).toEqual(['الحلقة 11:null', 'الحلقة 11:null']); // folder 11's own file, and the one that says 11 in folder 10
    expect(at(10)).toEqual([]);
    expect(at(5)).toEqual(['الجزء 1:null', 'الجزء 2:null', 'الجزء 3:null']); // a bare double number counts parts here, not episodes
  });

  it('episode folders inside a group or a season (الاوراق المتساقطة 2)', () => {
    const dir = `${root}\\الاوراق المتساقطة 2`;
    const inner = Array.from({ length: 13 }, (_, i) => `الاوراق  المتســاقطة\\${i + 60}\\01.flv`);
    const s = splitEpisodes(show(dir), each(dir, [...inner, 'الاوراق المتساقطة - 4\\79.flv', 'S2\\07\\a.mp4', 'S2\\07\\b.mp4']));
    expect(names(s)).toEqual(['2:الموسم 2:2', `${GROUP_BASE}:الاوراق  المتســاقطة:13`, `${GROUP_BASE + 1}:الاوراق المتساقطة - 4:1`]);
    expect(s.episodes.slice(0, 3).map((e) => `${e.number}:${e.name}`)).toEqual(['7:الجزء 1', '7:الجزء 2', '60:الحلقة 60']);
    expect(s.episodes[15]).toMatchObject({ number: 79, seasonNo: null });
  });

  it('rule 5a: the same number in two folders of one season is two episodes; a folder that says nothing inside a season changes nothing', () => {
    const dir = `${root}\\Show`;
    const s = splitEpisodes(show(dir), each(dir, ['S1\\05.mp4', 'S1\\720p\\05.mp4', 'S1\\720p\\05 HD.mp4', 'Sherlock S01\\05.mp4']));
    expect(brief(s)).toEqual(['1.5x1', '1.5x2', '1.5x1']);
    expect(names(s)).toEqual(['1:الموسم 1:3']);
    expect(s.episodes[1]?.files.map((f) => f.file_name)).toEqual(['05 HD.mp4', '05.mp4']);
  });

  it('a season folder inside a folder of its own belongs to that folder (مسلسلات مهمة): two works never share "الموسم 1"', () => {
    const dir = `${root}\\مسلسلات مهمة`;
    const s = splitEpisodes(show(dir), each(dir, [
      'Jack Ryan\\S1\\001.mkv', 'Jack Ryan\\S2\\001.mkv', 'Pennyworth\\S1\\001.mkv', 'Dark Blue\\01- dark blue\\01.avi',
      'Shooter\\1\\01.mkv', 'Shooter\\1\\02.mkv', 'Shooter\\2\\01.mkv', 'Shooter\\2\\02.mkv', 'S3\\001.mkv',
    ]));
    expect(names(s)).toEqual([
      '3:الموسم 3:1',
      `${GROUP_BASE}:Dark Blue · 01- dark blue:1`,
      `${GROUP_BASE + 1}:Jack Ryan · الموسم 1:1`,
      `${GROUP_BASE + 2}:Jack Ryan · الموسم 2:1`,
      `${GROUP_BASE + 3}:Pennyworth · الموسم 1:1`,
      `${GROUP_BASE + 4}:Shooter · الموسم 1:2`,
      `${GROUP_BASE + 5}:Shooter · الموسم 2:2`,
    ]);
    expect(s.episodes.filter((e) => e.seasonNo !== null).map((e) => e.seasonNo)).toEqual([3]);
  });

  it('number folders are judged with the folders beside them only: seasons in one work, episodes in the work next to it', () => {
    const dir = `${root}\\منوع`;
    const s = splitEpisodes(show(dir), each(dir, [
      'A\\1\\01.mp4', 'A\\1\\02.mp4', 'A\\2\\01.mp4', 'A\\2\\02.mp4',
      ...Array.from({ length: 13 }, (_, i) => `B\\${i + 1}\\x.mp4`),
    ]));
    expect(names(s)).toEqual([`${GROUP_BASE}:A · الموسم 1:2`, `${GROUP_BASE + 1}:A · الموسم 2:2`, `${GROUP_BASE + 2}:B:13`]);
  });

  it('in one folder, the same number in two seasons named by the files is two episodes; of two number folders the nearest numbers the episode', () => {
    const dir = `${root}\\Show`;
    const s = splitEpisodes(show(dir), each(dir, ['Show.S01E05.mkv', 'Show.S02E05.mkv', 'S4\\09\\03\\a.mp4', 'S4\\09\\03\\b.mp4']));
    expect(s.episodes.map((e) => `${e.season}.${e.number}:${e.name}`)).toEqual(['1.5:الحلقة 5', '2.5:الحلقة 5', '4.3:الجزء 1', '4.3:الجزء 2']);
    // of two season folders, the nearest (as before)
    expect(brief(splitEpisodes(show(dir), each(dir, ['S7\\S2\\HD\\01.mp4'])))).toEqual(['2.1x1']);
  });

  it("the file's own season comes before its folder, group or number folder", () => {
    const dir = `${root}\\Show`;
    const s = splitEpisodes(show(dir), each(dir, ['بورتو\\Show.S02E03.mkv', 'بورتو\\004.mkv', '1\\Show.S03E01.mkv', '1\\موسم 4 حلقة 2.mp4']));
    expect(brief(s)).toEqual(['2.3x1', '3.1x1', '4.2x1', `${GROUP_BASE}.4x1`]);
  });

  it('files without a number in one folder are never versions of each other', () => {
    const dir = `${root}\\Show`;
    const s = splitEpisodes(show(dir), each(dir, ['بورتو\\فيلم.mp4', 'بورتو\\خاص.mp4']));
    expect(brief(s)).toEqual([`${GROUP_BASE}.-x1`, `${GROUP_BASE}.-x1`]);
  });
});

describe('the series name is its folder (rule 7, owner 2026-12-01)', () => {
  it('folderTitle: the last folder, its encoding put back, ids and underscores out', () => {
    expect(folderTitle(`${NAS}\\2022\\خفايا القلوب`)).toBe('خفايا القلوب');
    expect(folderTitle(`${NAS}\\2022\\خفايا القلوب\\`)).toBe('خفايا القلوب');
    expect(folderTitle(`${NAS}\\2022\\${kindA('حلاوة الحب')}`)).toBe('حلاوة الحب');
    expect(folderTitle('\\\\nas\\s\\Breaking_Bad [tvdbid-81189]')).toBe('Breaking Bad');
    expect(folderTitle('\\\\nas\\s\\Dr.Stone')).toBe('Dr.Stone'); // a dot is not an extension in a folder name
    expect(folderTitle(null)).toBe('');
  });
  it('titleRow: the folder name, no internet name kept or searched; a series with no path keeps Jellyfin\'s', () => {
    const r = titleRow({ Id: 'e'.repeat(32), Type: 'Series', Name: 'मीत', OriginalTitle: 'Meet', SortName: 'meet', Path: `${NAS}\\2022\\خفايا القلوب`, DateCreated: '2026-12-01T00:00:00Z' }, 0);
    expect(r).toMatchObject({ name: 'خفايا القلوب', original_title: null, sort_name: 'خفايا القلوب' });
    expect(r?.search_text).not.toMatch(/meet|मीत/i);
    expect(titleRow({ Id: 'e'.repeat(32), Type: 'Series', Name: 'Dolce Amore', DateCreated: '2026-12-01T00:00:00Z' }, 0)?.name).toBe('Dolce Amore');
    const film = titleRow({ Id: 'f'.repeat(32), Type: 'Movie', Name: 'Papicha', Path: '\\\\nas\\x\\بابيشة.mkv', DateCreated: '2026-12-01T00:00:00Z' }, 0);
    expect(film?.name).toBe('Papicha'); // films keep their names
  });
});

describe('ق-08: the years of the episodes a series took (T126)', () => {
  const ROOT = '\\\\nas\\s\\مسلسل';
  const ep = (n: number, path: string, extra: Partial<BaseItemDto> = {}): BaseItemDto => ({
    Id: n.toString(16).padStart(32, '0'), Type: 'Episode', ...extra,
    MediaSources: [{ Id: n.toString(16).padStart(32, '0'), Path: path, Container: 'mp4', MediaStreams: [{ Type: 'Video', Codec: 'h264', Width: 720 }] }],
  });
  it('each year once, oldest first; from the day first shown, else the year; the files of another folder do not count', () => {
    const split = splitEpisodes({ Id: 'f'.repeat(32), Type: 'Series', Path: ROOT }, [
      ep(1, `${ROOT}\\S2\\1.mp4`, { PremiereDate: '2026-02-18T00:00:00.0000000Z' }),
      ep(2, `${ROOT}\\S1\\1.mp4`, { PremiereDate: '2024-03-11T00:00:00.0000000Z', ProductionYear: 2023 }),
      ep(3, `${ROOT}\\S1\\2.mp4`, { ProductionYear: 2024 }),
      ep(4, `${ROOT}\\S1\\3.mp4`),
      ep(5, '\\\\nas\\s\\2030\\مسلسل\\S3\\1.mp4', { PremiereDate: '2030-01-01T00:00:00.0000000Z' }),
    ]);
    expect(split.years).toEqual([2024, 2026]);
    expect(split.outside).toBe(1);
  });
  it('no date at all: no year', () => {
    expect(splitEpisodes({ Id: 'f'.repeat(32), Type: 'Series', Path: ROOT }, [ep(1, `${ROOT}\\1.mp4`)]).years).toEqual([]);
    expect(splitEpisodes({ Id: 'f'.repeat(32), Type: 'Series', Path: ROOT }, []).years).toEqual([]);
  });
});
