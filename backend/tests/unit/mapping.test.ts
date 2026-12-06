import { describe, expect, it } from 'vitest';
import {
  compat, container, isArabicLanguage, fileName, fileRows, itemYear, language, mostCommon, quality, sectionKind, seconds, titleKind, titleRow, titleYears, tmdbId, unixTime, worstCompat,
} from '../../src/jellyfin/mapping.js';
import type { BaseItemDto, MediaStream } from '../../src/jellyfin/types.js';

const v = (Codec: string, Width = 1280, BitDepth = 8): MediaStream => ({ Type: 'Video', Codec, Width, BitDepth });
const a = (Codec: string, Language: string | null = null, Index = 1): MediaStream => ({ Type: 'Audio', Codec, Language, Index });
const s = (Language: string, Codec = 'subrip', Index = 2): MediaStream => ({ Type: 'Subtitle', Codec, Language, Index, IsTextSubtitleStream: true });

describe('kinds, ids, units', () => {
  it('maps item and library types', () => {
    expect([titleKind('Movie'), titleKind('Series'), titleKind('MusicVideo'), titleKind('Audio'), titleKind('Episode')]).toEqual([
      'movie', 'series', 'video', 'audio', null,
    ]);
    expect([sectionKind('movies'), sectionKind('tvshows'), sectionKind('music'), sectionKind('homevideos'), sectionKind(null)]).toEqual([
      'movies', 'series', 'audio', 'clips', 'clips',
    ]);
  });
  it('converts ticks and dates', () => {
    expect(seconds(61_200_000_000)).toBe(6120);
    expect(seconds(0)).toBeNull();
    expect(unixTime('2026-12-01T00:00:00.0000000Z')).toBe(1796083200);
    expect(unixTime('nonsense')).toBeNull();
  });
  it('takes the file name from a NAS path', () => {
    expect(fileName('\\\\192.168.50.233\\sa7-02\\الافلام\\عائلة زيزي.rmvb')).toBe('عائلة زيزي.rmvb');
  });
});

describe('container', () => {
  it.each([
    [{ Container: 'mkv', Path: 'x.mkv' }, 'mkv'],
    [{ Container: 'mov,mp4,m4a,3gp,3g2,mj2', Path: 'x.mp4' }, 'mp4'],
    [{ Container: 'mov,mp4,m4a,3gp,3g2,mj2', Path: 'x.MOV' }, 'mov'],
    [{ Container: 'matroska,webm', Path: 'x.webm' }, 'webm'],
    [{ Container: 'rm', Path: 'x.rmvb' }, 'rm'],
    [{ Container: null, Path: 'x.RMVB' }, 'rmvb'],
    [{ Container: 'mpegts', Path: 'x.ts' }, 'ts'],
    [{ Container: null, Path: null }, null],
  ])('%j -> %s', (src, expected) => {
    expect(container(src)).toBe(expected);
  });
});

describe('quality from width', () => {
  it.each([[3840, '4K'], [1920, '1080p'], [1920 - 100, '1080p'], [1280, '720p'], [1200, '720p'], [720, 'SD'], [null, null]])('%s -> %s', (w, q) => {
    expect(quality(w)).toBe(q);
  });
});

describe('compat (data-model.md table)', () => {
  it.each([
    ['mp4', v('h264'), a('aac'), 'web'],
    ['mp4', v('h264'), undefined, 'web'],
    ['mkv', v('h264'), a('aac'), 'remux'],
    ['mp4', v('h264'), a('ac3'), 'remux'],
    ['mkv', v('hevc'), a('aac'), 'device'],
    ['mkv', v('h264', 1920, 10), a('aac'), 'vlc'],
    ['rm', v('rv40'), a('cook'), 'vlc'],
    ['avi', v('mpeg4'), a('mp3'), 'vlc'],
    ['flv', v('flv1'), a('mp3'), 'vlc'],
  ] as const)('%s %s -> %s', (c, video, audio, expected) => {
    expect(compat(c, video, audio, true)).toBe(expected);
  });
  it('is unknown before Jellyfin has read the streams', () => {
    expect(compat('mkv', undefined, undefined, false)).toBe('unknown');
  });
  it('a series is as hard as its hardest episode; unknown counts only if nothing is known', () => {
    expect(worstCompat(['web', 'remux', 'unknown'])).toBe('remux');
    expect(worstCompat(['web', 'vlc', 'device'])).toBe('vlc');
    expect(worstCompat(['unknown'])).toBe('unknown');
    expect(mostCommon(['720p', null, 'SD', '720p'])).toBe('720p');
  });
});

describe('language badge', () => {
  const f = (audio: MediaStream[], subs: MediaStream[] = [], path: string | null = null) => ({ audio, subs, path });
  it('Arabic subtitles without Arabic sound -> subbed', () => {
    expect(language(f([a('ac3', 'eng')], [s('ara')]))).toEqual({ lang: 'subbed', source: 'tracks' });
  });
  it('Arabic sound beside another language -> dubbed', () => {
    expect(language(f([a('aac', 'ara'), a('aac', 'eng', 2)]))).toEqual({ lang: 'dubbed', source: 'tracks' });
  });
  it('a single Arabic sound track gets no badge, whatever the metadata says (real library: Papicha, 18 يوم, Mosul)', () => {
    expect(language(f([a('aac', 'ara')], [], '\\\\nas\\Papicha.2019.720p.WEB-DL.mkv'))).toEqual({ lang: null, source: null });
    expect(language(f([a('wmav2', 'ara')], [], '\\\\nas\\1.wmv'))).toEqual({ lang: null, source: null }); // Transformers One: set by the owner
  });
  it('an Arabic film with Arabic sound gets no badge', () => {
    expect(language(f([a('aac', 'ara')], [], '\\\\nas\\sa7-02\\الافلام\\الافلام العربية\\عائلة زيزي.mkv'))).toEqual({ lang: null, source: null });
  });
  it('recognises every form of Arabic Jellyfin may give as the original language', () => {
    for (const code of ['ar', 'ara', 'AR', 'ar-EG', 'ar_SA', 'arz', 'apc', 'aeb', 'arq', 'acm', 'Arabic', 'Egyptian Arabic', 'العربية']) {
      expect(isArabicLanguage(code), code).toBe(true);
    }
    for (const code of ['en', 'eng', 'fr', 'tr', 'hi', 'arn', 'are', null, '']) expect(isArabicLanguage(code), String(code)).toBe(false);
  });

  it('falls back to words in the path', () => {
    expect(language(f([a('aac')], [], '\\\\nas\\sa7-02\\كرتون\\مدبلج\\x.mp4'))).toEqual({ lang: 'dubbed', source: 'filename' });
    expect(language(f([a('aac')], [], '\\\\nas\\sa7-02\\افلام\\The.Movie.2019.Arabic.Sub.mkv'))).toEqual({ lang: 'subbed', source: 'filename' });
    expect(language(f([a('aac')], [], '\\\\nas\\x\\مترجمة\\x.mkv'))).toEqual({ lang: 'subbed', source: 'filename' });
  });
  it('does not read a badge from a word that only contains the keyword', () => {
    expect(language(f([a('aac')], [], '\\\\nas\\x\\dubai nights.mkv'))).toEqual({ lang: null, source: null });
  });
});

describe('fileRows', () => {
  const item: BaseItemDto = {
    Id: 'AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE',
    Name: 'عائلة زيزي',
    RunTimeTicks: 61_200_000_000,
    MediaSources: [
      {
        Id: 'aaaaaaaabbbbccccddddeeeeeeeeeeee',
        Path: '\\\\192.168.50.233\\sa7-02\\الافلام\\الافلام العربية\\عائلة زيزي.mkv',
        Container: 'mkv',
        Size: 734003200,
        Bitrate: 950000,
        DefaultAudioStreamIndex: 1,
        MediaStreams: [v('h264', 1280), a('ac3', 'ara', 1), s('ara', 'subrip', 2), { Type: 'Subtitle', Codec: 'PGSSUB', Language: 'eng', Index: 3, IsTextSubtitleStream: false }],
      },
    ],
  };
  it('describes each file for decide.ts and the badges, keeping the NAS path inside', () => {
    const [r] = fileRows(item);
    expect(r).toMatchObject({
      jf_source_id: 'aaaaaaaabbbbccccddddeeeeeeeeeeee',
      jf_item_id: 'aaaaaaaabbbbccccddddeeeeeeeeeeee',
      version_index: 0,
      file_name: 'عائلة زيزي.mkv',
      container: 'mkv',
      duration_s: 6120,
      video_codec: 'h264',
      quality: '720p',
      compat: 'remux',
      streams_known: 1,
    });
    expect(r?.nas_path).toContain('\\\\192.168.50.233\\sa7-02\\');
    expect(JSON.parse(r?.audio_tracks ?? '')).toEqual([{ index: 1, codec: 'ac3', channels: null, lang: 'ara', title: null, default: true }]);
    expect(JSON.parse(r?.subtitle_tracks ?? '')).toEqual([
      { index: 2, codec: 'subrip', lang: 'ara', title: null, text: true, external: false, forced: false, default: false },
      { index: 3, codec: 'pgssub', lang: 'eng', title: null, text: false, external: false, forced: false, default: false },
    ]);
  });
  it('marks files whose streams Jellyfin has not read yet', () => {
    const [r] = fileRows({ Id: 'a'.repeat(32), MediaSources: [{ Id: 'b'.repeat(32), Path: 'x.avi', MediaStreams: [] }] });
    expect(r).toMatchObject({ streams_known: 0, compat: 'unknown', quality: null, container: 'avi' });
  });
  it('skips items without a usable id', () => {
    expect(fileRows({ Id: 'not-an-id', MediaSources: [{ Id: 'x' }] })).toEqual([]);
  });
});

describe('titleRow', () => {
  it('fills the columns and the search text', () => {
    const r = titleRow(
      {
        Id: 'a'.repeat(32), Type: 'Movie', Name: 'سهرة كوميدية', OriginalTitle: 'Comedy Night', SortName: 'سهره',
        ProductionYear: 2001, CommunityRating: 7.86, RunTimeTicks: 54_000_000_000, DateCreated: '2026-11-30T10:00:00Z',
        PremiereDate: '2001-05-01T00:00:00.0000000Z', ImageTags: { Primary: 'tag1' }, BackdropImageTags: ['bd1'], Etag: 'e1',
        Genres: ['Comedy', 'Comedy ', 'Family'],
      },
      0,
    );
    expect(r).toMatchObject({
      jf_id: 'a'.repeat(32), kind: 'movie', name: 'سهرة كوميدية', original_title: 'Comedy Night', sort_name: 'سهره', year: 2001,
      rating: 7.9, runtime_s: 5400, poster_tag: 'tag1', backdrop_tag: 'bd1', added_at: 1796032800, premiere_date: '2001-05-01',
      jf_etag: 'e1', genres: ['Comedy', 'Family'],
    });
    expect(r?.search_text).toBe('سهره كوميديه comedy night 2001 سهر كوميد');
  });
  it('uses the latest episode date for a series and has no runtime', () => {
    const r = titleRow({ Id: 'b'.repeat(32), Type: 'Series', Name: 'باب الحارة', DateCreated: '2020-01-01T00:00:00Z', DateLastMediaAdded: '2026-11-30T10:00:00Z', RunTimeTicks: 1 }, 0);
    expect(r).toMatchObject({ kind: 'series', added_at: 1796032800, runtime_s: null, original_title: null });
  });
  it('ignores episodes, seasons and folders', () => {
    expect(titleRow({ Id: 'c'.repeat(32), Type: 'Episode', Name: 'x' }, 0)).toBeNull();
  });
});

describe('ق-08: the years of a title (T126)', () => {
  it('itemYear: the day it was first shown, else its year; nothing when Jellyfin has neither', () => {
    expect(itemYear({ PremiereDate: '2026-02-18T00:00:00.0000000Z', ProductionYear: 2025 })).toBe(2026);
    expect(itemYear({ ProductionYear: 2025 })).toBe(2025);
    expect(itemYear({ PremiereDate: null, ProductionYear: null })).toBeNull();
    expect(itemYear({})).toBeNull();
    expect(itemYear({ PremiereDate: 'soon', ProductionYear: 2024 })).toBe(2024);
    expect(itemYear({ PremiereDate: '20261231', ProductionYear: 2024 })).toBe(2024); // digits that are not a day
    expect(itemYear({ ProductionYear: 0 })).toBeNull();
    expect(itemYear({ ProductionYear: 2024.5 })).toBeNull();
  });

  const SERIES = '\\\\192.168.50.233\\sa7-03\\المسلسلات العربية';
  it('titleYears: the highest of the year it began, its episodes\' years and its year folder', () => {
    expect(titleYears('series', 2024, `${SERIES}\\مسلسل`, [2024, 2026], 2027)).toEqual({ latest: 2026, years: [2024, 2026] });
    expect(titleYears('series', 2024, `${SERIES}\\2026\\مسلسل`, [], 2027)).toEqual({ latest: 2026, years: [2024, 2026] });
    expect(titleYears('series', 2024, `${SERIES}\\2025\\مسلسل`, [2026, 2024, 2026], 2027)).toEqual({ latest: 2026, years: [2024, 2025, 2026] });
    expect(titleYears('series', null, `${SERIES}\\2026\\مسلسل`, [], 2027)).toEqual({ latest: 2026, years: [2026] });
    expect(titleYears('series', null, `${SERIES}\\مسلسل`, [], 2027)).toEqual({ latest: null, years: [] });
    expect(titleYears('series', 2024, null, [], 2027)).toEqual({ latest: 2024, years: [2024] });
    // the year folder may be up to three folders above the series
    expect(titleYears('series', 2020, `${SERIES}\\2026\\رمضان\\مصر\\مسلسل`, [], 2027).latest).toBe(2026);
    expect(titleYears('series', 2020, `${SERIES}\\2026\\رمضان\\مصر\\كوميدي\\مسلسل`, [], 2027).latest).toBe(2020);
    // the series' own folder named as a year is its name, not its year
    expect(titleYears('series', 2020, `${SERIES}\\2026`, [], 2027).latest).toBe(2020);
  });
  it('titleYears: a folder of a few years gives its last, unless the series\' own newest year is already one of them', () => {
    expect(titleYears('series', 2021, `${SERIES}\\2021-2022\\مسلسل`, [], 2027)).toEqual({ latest: 2021, years: [2021] });
    expect(titleYears('series', 2022, `${SERIES}\\2021-2022\\مسلسل`, [], 2027)).toEqual({ latest: 2022, years: [2022] });
    expect(titleYears('series', 2020, `${SERIES}\\2021-2022\\مسلسل`, [], 2027)).toEqual({ latest: 2022, years: [2020, 2022] });
    expect(titleYears('series', 2020, `${SERIES}\\2021-2022\\مسلسل`, [2021], 2027)).toEqual({ latest: 2021, years: [2020, 2021] });
    expect(titleYears('series', 2024, `${SERIES}\\2021-2022\\مسلسل`, [], 2027)).toEqual({ latest: 2024, years: [2022, 2024] });
  });
  it('titleYears: next year is the last year believed, 1880 the first; the year it began is kept as it is', () => {
    expect(titleYears('series', 2024, `${SERIES}\\2027\\مسلسل`, [2027], 2027).latest).toBe(2027);
    expect(titleYears('series', 2024, `${SERIES}\\2028\\مسلسل`, [2028, 1879], 2027)).toEqual({ latest: 2024, years: [2024] });
    expect(titleYears('series', 2024, `${SERIES}\\مسلسل`, [1880], 2027).years).toEqual([1880, 2024]);
    expect(titleYears('series', 2030, `${SERIES}\\مسلسل`, [], 2027)).toEqual({ latest: 2030, years: [2030] });
  });
  it('titleYears: a film, a clip and a sound file have their one year, whatever folder or dates', () => {
    for (const kind of ['movie', 'video', 'audio'] as const) {
      expect(titleYears(kind, 2020, `${SERIES}\\2026\\ملف.mkv`, [2026], 2027)).toEqual({ latest: 2020, years: [2020] });
      expect(titleYears(kind, null, `${SERIES}\\2026\\ملف.mkv`, [2026], 2027)).toEqual({ latest: null, years: [] });
    }
  });
});

describe('ق-09: what tells two copies of one work apart, and where a series lies (T127)', () => {
  it('tmdbId: the number among the ids Jellyfin holds, whatever capitals the key has; nothing else is a number', () => {
    expect(tmdbId({ ProviderIds: { Imdb: 'tt0074896', Tmdb: '12345' } })).toBe('12345');
    expect(tmdbId({ ProviderIds: { TMDB: ' 7 ' } })).toBe('7');
    expect(tmdbId({ ProviderIds: { tmdb: '' } })).toBeNull();
    expect(tmdbId({ ProviderIds: { Tmdb: 'tt123' } })).toBeNull();
    expect(tmdbId({ ProviderIds: { Tmdb: '1234567890123' } })).toBeNull();
    expect(tmdbId({ ProviderIds: { Imdb: 'tt1' } })).toBeNull();
    expect(tmdbId({ ProviderIds: null })).toBeNull();
    expect(tmdbId({})).toBeNull();
  });
  it('titleRow: a series keeps its folder (no slash at its end) and its number; a film its number only; a clip or a sound file neither', () => {
    const src = [{ Id: 'b'.repeat(32), Path: '\\\\nas\\s\\f.mkv', Container: 'mkv' }];
    const ids = { ProviderIds: { Tmdb: '55' } };
    const series = titleRow({ Id: 'a'.repeat(32), Type: 'Series', Name: 'x', Path: '\\\\nas\\tv\\2026\\مسلسل\\', ...ids }, 0);
    expect([series?.folder, series?.tmdb_id]).toEqual(['\\\\nas\\tv\\2026\\مسلسل', '55']);
    expect(titleRow({ Id: 'a'.repeat(32), Type: 'Series', Name: 'x' }, 0)?.folder).toBeNull();
    const film = titleRow({ Id: 'a'.repeat(32), Type: 'Movie', Name: 'x', Path: '\\\\nas\\s\\f.mkv', MediaSources: src, ...ids }, 0);
    expect([film?.folder, film?.tmdb_id]).toEqual([null, '55']);
    for (const Type of ['Video', 'Audio']) {
      const other = titleRow({ Id: 'a'.repeat(32), Type, Name: 'x', Path: '\\\\nas\\s\\f.mkv', MediaSources: src, ...ids }, 0);
      expect([other?.folder, other?.tmdb_id], Type).toEqual([null, null]);
    }
  });
});
