import { describe, expect, it } from 'vitest';
import {
  compat, container, isArabicLanguage, fileName, fileRows, language, mostCommon, quality, sectionKind, seconds, titleKind, titleRow, unixTime, worstCompat,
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
    expect(language(f([a('ac3', 'eng')], [s('ara')]), 'en')).toEqual({ lang: 'subbed', source: 'tracks' });
  });
  it('Arabic sound beside another language -> dubbed', () => {
    expect(language(f([a('aac', 'ara'), a('aac', 'eng', 2)]), null)).toEqual({ lang: 'dubbed', source: 'tracks' });
  });
  it('Arabic sound on a work whose original language is not Arabic -> dubbed (Transformers One)', () => {
    expect(language(f([a('wmav2', 'ara')]), 'en')).toEqual({ lang: 'dubbed', source: 'tracks' });
  });
  it('Arabic films stay unbadged, whatever their international title (first real sync: Papicha, Mosul...)', () => {
    expect(language(f([a('aac', 'ara')], [], '\\\\nas\\Papicha.2019.720p.WEB-DL.mkv'), 'ar')).toEqual({ lang: null, source: null });
    expect(language(f([a('aac', 'ara')]), null)).toEqual({ lang: null, source: null });
    expect(language(f([a('aac', 'ara')]), 'und')).toEqual({ lang: null, source: null });
  });
  it('an Arabic film with Arabic sound gets no badge', () => {
    expect(language(f([a('aac', 'ara')], [], '\\\\nas\\sa7-02\\الافلام\\الافلام العربية\\عائلة زيزي.mkv'), null)).toEqual({ lang: null, source: null });
  });
  it('recognises every form of Arabic Jellyfin may give as the original language', () => {
    for (const code of ['ar', 'ara', 'AR', 'ar-EG', 'ar_SA', 'arz', 'apc', 'aeb', 'arq', 'acm', 'Arabic', 'Egyptian Arabic', 'العربية']) {
      expect(isArabicLanguage(code), code).toBe(true);
    }
    for (const code of ['en', 'eng', 'fr', 'tr', 'hi', 'arn', 'are', null, '']) expect(isArabicLanguage(code), String(code)).toBe(false);
  });
  it('an Egyptian film whose original language is Egyptian Arabic stays unbadged (second real sync: 18 يوم)', () => {
    for (const code of ['arz', 'ar-EG', 'apc', 'aeb', 'xx', 'unknown']) expect(language(f([a('aac', 'ara')]), code).lang, code).toBeNull();
    expect(language(f([a('aac', 'ara')]), 'tr').lang).toBe('dubbed');
  });

  it('falls back to words in the path', () => {
    expect(language(f([a('aac')], [], '\\\\nas\\sa7-02\\كرتون\\مدبلج\\x.mp4'), null)).toEqual({ lang: 'dubbed', source: 'filename' });
    expect(language(f([a('aac')], [], '\\\\nas\\sa7-02\\افلام\\The.Movie.2019.Arabic.Sub.mkv'), null)).toEqual({ lang: 'subbed', source: 'filename' });
    expect(language(f([a('aac')], [], '\\\\nas\\x\\مترجمة\\x.mkv'), null)).toEqual({ lang: 'subbed', source: 'filename' });
  });
  it('does not read a badge from a word that only contains the keyword', () => {
    expect(language(f([a('aac')], [], '\\\\nas\\x\\dubai nights.mkv'), null)).toEqual({ lang: null, source: null });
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
    const [r] = fileRows(item, null);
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
    const [r] = fileRows({ Id: 'a'.repeat(32), MediaSources: [{ Id: 'b'.repeat(32), Path: 'x.avi', MediaStreams: [] }] }, null);
    expect(r).toMatchObject({ streams_known: 0, compat: 'unknown', quality: null, container: 'avi' });
  });
  it('skips items without a usable id', () => {
    expect(fileRows({ Id: 'not-an-id', MediaSources: [{ Id: 'x' }] }, null)).toEqual([]);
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
