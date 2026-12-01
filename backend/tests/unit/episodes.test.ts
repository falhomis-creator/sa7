// T058c — episodes from files. The names are the formats found in the batch 3 sample on the
// server (libraries-plan.md, "فكّ الحلقات"), and what Jellyfin 12.4 did with them.

import { describe, expect, it } from 'vitest';
import { episodeName, episodeNumber, foldersUnder, seasonId, splitEpisodes } from '../../src/jellyfin/episodes.js';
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

  it('two files with the same number in the same season are two versions of one episode', () => {
    const dir = '\\\\nas\\s\\Show';
    const s = splitEpisodes(show(dir), [episode([`${dir}\\S1\\05 HD.mp4`]), episode([`${dir}\\Show.S01E05.mkv`, `${dir}\\S2\\005.mp4`])]);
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
