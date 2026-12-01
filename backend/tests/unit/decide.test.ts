// T035 — The playback decision table (FR-101 to FR-107, plan R6, contract 3.9).
//
// decide() (T038, src/playback/decide.ts) is a pure function: one playable file, what this
// browser says it can play (Caps, contract 2), the subscriber's choices, and the state of route b.
// It answers with the route and the reasons in the contract's vocabulary.
//
// The rules this file pins down:
//   1. prefer = "external" -> c ["prefer_external"], for every kind of file (FR-106).
//   2. Audio items (sections of kind audio, FR-109) never go to b or c: a codec the browser cannot
//      play is converted to MP3 by Jellyfin (grant extra = 1, contract 4.1), route a, toMp3 = true.
//   3. Video items. Unknown streams -> c ["unknown_streams"]. Otherwise every problem is collected,
//      in this order: image_subtitles, video_codec, bit_depth, container, audio_codec, audio_track.
//        - no problem                                          -> a ["direct"]
//        - image_subtitles, video_codec or bit_depth among them -> c (FR-105: no live video encoding)
//        - only container / audio_codec / audio_track          -> b, unless the browser has no HLS
//          (no_hls), route b is switched off (remux_disabled) or full (remux_cap): then c, with that
//          one extra reason at the end.
//      bit_depth = H.264 deeper than 8 bits (no browser decodes it). HEVC follows Caps alone.
//      Route b carries only H.264 or HEVC (Jellyfin copies the picture into HLS, jellyfin/sessions.ts):
//      VP9 or AV1 that the browser plays, in a container or with a sound it does not, goes to c
//      with video_codec first (approved with T052, contract 3.9).
//      audio_track = the subscriber chose an audio track other than the file's default: a browser
//      plays the default track of a progressive file, so only route b can switch.
//   4. The audio track heard: the one asked for if the file has it, else the default, else the first.
//   5. The subtitle shown (proposal, see the T035 notes): -1 = none. An index the file has = that one.
//      null = automatic: when the sound is not Arabic, the best Arabic track (text before image, then
//      default/forced, then file order); otherwise a forced track if there is one; otherwise none.
//      If the subtitle shown is an image subtitle, the work goes to c (FR-107).
//   6. An index the file does not have (a stale choice kept on the phone) counts as null.

import { describe, expect, it } from 'vitest';
import { decide, playFileFromRow, type Caps, type DecideInput, type Decision, type PlayFile } from '../../src/playback/decide.js';
import { fileRows, type AudioTrack, type SubtitleTrack } from '../../src/jellyfin/mapping.js';
import type { BaseItemDto, MediaStream } from '../../src/jellyfin/types.js';

// ---- What T052 is expected to report on the phones that matter (illustrative, not exhaustive) ----

const ANDROID: Caps = {
  containers: ['mp4', 'm4v', 'mov', 'webm'],
  video: ['h264', 'vp8', 'vp9', 'av1'],
  audio: ['aac', 'mp3', 'opus', 'vorbis', 'flac'],
  hls: 'mse',
  device: 'android',
};
/** Android phones whose hardware decodes HEVC. */
const ANDROID_HEVC: Caps = { ...ANDROID, video: [...ANDROID.video, 'hevc'] };
const IOS: Caps = {
  containers: ['mp4', 'm4v', 'mov'],
  video: ['h264', 'hevc'],
  audio: ['aac', 'mp3', 'alac', 'flac', 'ac3', 'eac3'],
  hls: 'native',
  device: 'ios',
};
const DESKTOP: Caps = { ...ANDROID, device: 'desktop' };
/** An old browser without Media Source Extensions: no HLS at all. */
const NO_HLS: Caps = { ...ANDROID, hls: 'none', device: 'other' };
const DEVICES = { ANDROID, ANDROID_HEVC, IOS, DESKTOP } as const;

// ---- Building files ----

const aud = (index: number, codec: string | null, lang: string | null = null, isDefault = index === 1): AudioTrack => ({
  index, codec, channels: 2, lang, title: null, default: isDefault,
});
const sub = (index: number, lang: string | null, text: boolean, extra: Partial<SubtitleTrack> = {}): SubtitleTrack => ({
  index, codec: text ? 'subrip' : 'pgssub', lang, title: null, text, external: false, forced: false, default: false, ...extra,
});

function video(container: string | null, videoCodec: string | null, audioCodec: string | null, more: Partial<PlayFile> = {}): PlayFile {
  return {
    kind: 'video',
    container,
    videoCodec,
    bitDepth: 8,
    streamsKnown: true,
    audio: audioCodec === null ? [] : [aud(1, audioCodec)],
    subtitles: [],
    ...more,
  };
}
const song = (container: string, codec: string | null, more: Partial<PlayFile> = {}): PlayFile => ({
  kind: 'audio', container, videoCodec: null, bitDepth: null, streamsKnown: true, audio: [aud(0, codec, null, true)], subtitles: [], ...more,
});

const ROOM = { max: 10, active: 3 };
function run(file: PlayFile, caps: Caps, more: Partial<Omit<DecideInput, 'file' | 'caps'>> = {}): Decision {
  return decide({ file, caps, prefer: 'auto', audioIndex: null, subtitleIndex: null, remux: ROOM, ...more });
}
const route = (d: Decision): string => `${d.route} ${d.reasons.join(',')}`;

// ---- The table ----

describe('the reference files of the independent test (tasks.md, Phase 3)', () => {
  const MP4 = video('mp4', 'h264', 'aac');
  const MKV_DTS = video('mkv', 'h264', 'dts');
  const AVI = video('avi', 'mpeg4', 'mp3');
  const RMVB = video('rmvb', 'rv40', 'cook');

  it.each(Object.entries(DEVICES))('on %s: MP4 -> a, MKV with DTS -> b, AVI and RMVB -> c', (_name, caps) => {
    expect(route(run(MP4, caps))).toBe('a direct');
    expect(route(run(MKV_DTS, caps))).toBe('b container,audio_codec');
    expect(route(run(AVI, caps))).toBe('c video_codec,container');
    expect(route(run(RMVB, caps))).toBe('c video_codec,container,audio_codec');
  });
});

describe('container x video x audio x device', () => {
  // [what, file, Android, Android with HEVC, iPhone]
  const rows: [string, PlayFile, string, string, string][] = [
    ['MP4 H.264 AAC', video('mp4', 'h264', 'aac'), 'a direct', 'a direct', 'a direct'],
    ['M4V H.264 MP3', video('m4v', 'h264', 'mp3'), 'a direct', 'a direct', 'a direct'],
    ['MOV H.264 AAC', video('mov', 'h264', 'aac'), 'a direct', 'a direct', 'a direct'],
    ['MP4 H.264 without sound', video('mp4', 'h264', null), 'a direct', 'a direct', 'a direct'],
    ['MKV H.264 AAC', video('mkv', 'h264', 'aac'), 'b container', 'b container', 'b container'],
    ['TS H.264 AAC', video('ts', 'h264', 'aac'), 'b container', 'b container', 'b container'],
    ['FLV H.264 AAC', video('flv', 'h264', 'aac'), 'b container', 'b container', 'b container'],
    ['MP4 H.264 AC3', video('mp4', 'h264', 'ac3'), 'b audio_codec', 'b audio_codec', 'a direct'],
    ['MP4 H.264 DTS', video('mp4', 'h264', 'dts'), 'b audio_codec', 'b audio_codec', 'b audio_codec'],
    ['MKV H.264 AC3', video('mkv', 'h264', 'ac3'), 'b container,audio_codec', 'b container,audio_codec', 'b container'],
    ['AVI H.264 MP3', video('avi', 'h264', 'mp3'), 'b container', 'b container', 'b container'],
    ['MP4 HEVC AAC', video('mp4', 'hevc', 'aac'), 'c video_codec', 'a direct', 'a direct'],
    ['MKV HEVC EAC3', video('mkv', 'hevc', 'eac3'), 'c video_codec,container,audio_codec', 'b container,audio_codec', 'b container'],
    ['WEBM VP9 Opus', video('webm', 'vp9', 'opus'), 'a direct', 'a direct', 'c video_codec,container,audio_codec'],
    // route b cannot carry VP9 or AV1 (T052): the browser decodes them, but only as the file is
    ['MKV VP9 Opus', video('mkv', 'vp9', 'opus'), 'c video_codec,container', 'c video_codec,container', 'c video_codec,container,audio_codec'],
    ['WEBM VP9 AAC', video('webm', 'vp9', 'aac'), 'a direct', 'a direct', 'c video_codec,container'],
    ['MP4 AV1 AC3', video('mp4', 'av1', 'ac3'), 'c video_codec,audio_codec', 'c video_codec,audio_codec', 'c video_codec'],
    ['MKV VP8 Vorbis', video('mkv', 'vp8', 'vorbis'), 'c video_codec,container', 'c video_codec,container', 'c video_codec,container,audio_codec'],
    ['AVI Xvid MP3', video('avi', 'mpeg4', 'mp3'), 'c video_codec,container', 'c video_codec,container', 'c video_codec,container'],
    ['AVI DivX 3 MP3', video('avi', 'msmpeg4v3', 'mp3'), 'c video_codec,container', 'c video_codec,container', 'c video_codec,container'],
    ['RM RealVideo Cook', video('rm', 'rv30', 'cook'), 'c video_codec,container,audio_codec', 'c video_codec,container,audio_codec', 'c video_codec,container,audio_codec'],
    ['WMV WMV3 WMA', video('wmv', 'wmv3', 'wmav2'), 'c video_codec,container,audio_codec', 'c video_codec,container,audio_codec', 'c video_codec,container,audio_codec'],
    ['MPEG MPEG-2 MP2', video('mpeg', 'mpeg2video', 'mp2'), 'c video_codec,container,audio_codec', 'c video_codec,container,audio_codec', 'c video_codec,container,audio_codec'],
    ['FLV Sorenson MP3', video('flv', 'flv1', 'mp3'), 'c video_codec,container', 'c video_codec,container', 'c video_codec,container'],
    ['MKV VC-1 AC3', video('mkv', 'vc1', 'ac3'), 'c video_codec,container,audio_codec', 'c video_codec,container,audio_codec', 'c video_codec,container'],
    ['container unknown, H.264 AAC', video(null, 'h264', 'aac'), 'b container', 'b container', 'b container'],
    ['audio codec unknown', video('mp4', 'h264', null, { audio: [aud(1, null)] }), 'b audio_codec', 'b audio_codec', 'b audio_codec'],
  ];

  it.each(rows)('%s', (_what, file, android, androidHevc, ios) => {
    expect(route(run(file, ANDROID)), 'Android').toBe(android);
    expect(route(run(file, ANDROID_HEVC)), 'Android with HEVC').toBe(androidHevc);
    expect(route(run(file, IOS)), 'iPhone').toBe(ios);
    expect(route(run(file, DESKTOP)), 'desktop = Android here').toBe(android);
  });

  it('H.264 deeper than 8 bits goes to c whatever the device says', () => {
    const hi10 = (c: string) => video(c, 'h264', 'aac', { bitDepth: 10 });
    for (const caps of Object.values(DEVICES)) {
      expect(route(run(hi10('mp4'), caps))).toBe('c bit_depth');
      expect(route(run(hi10('mkv'), caps))).toBe('c bit_depth,container');
    }
  });

  it('HEVC 10-bit follows Caps (the iPhone plays Main 10)', () => {
    const main10 = video('mp4', 'hevc', 'aac', { bitDepth: 10 });
    expect(route(run(main10, IOS))).toBe('a direct');
    expect(route(run(main10, ANDROID))).toBe('c video_codec');
  });

  it('unknown streams go to c whatever the container says', () => {
    for (const caps of Object.values(DEVICES)) {
      expect(route(run(video('mp4', 'h264', 'aac', { streamsKnown: false }), caps))).toBe('c unknown_streams');
      expect(route(run(video('mp4', null, 'aac'), caps))).toBe('c unknown_streams');
    }
  });
});

describe('route b: HLS, switched off, full', () => {
  const MKV = video('mkv', 'h264', 'aac');
  const MP4 = video('mp4', 'h264', 'aac');

  it('without HLS in the browser, b becomes c', () => {
    expect(route(run(MKV, NO_HLS))).toBe('c container,no_hls');
    expect(route(run(MP4, NO_HLS))).toBe('a direct');
  });
  it('0 sessions switches route b off', () => {
    expect(route(run(MKV, ANDROID, { remux: { max: 0, active: 0 } }))).toBe('c container,remux_disabled');
  });
  it('at the cap the next one goes to c without an error (edge case in spec.md)', () => {
    expect(route(run(MKV, ANDROID, { remux: { max: 10, active: 9 } }))).toBe('b container');
    expect(route(run(MKV, ANDROID, { remux: { max: 10, active: 10 } }))).toBe('c container,remux_cap');
    expect(route(run(MKV, ANDROID, { remux: { max: 10, active: 12 } }))).toBe('c container,remux_cap');
  });
  it('only one of no_hls, remux_disabled, remux_cap, in that order', () => {
    expect(route(run(MKV, NO_HLS, { remux: { max: 0, active: 0 } }))).toBe('c container,no_hls');
    expect(route(run(MKV, ANDROID, { remux: { max: 0, active: 5 } }))).toBe('c container,remux_disabled');
  });
  it('VP9 that needs repackaging goes to c whatever the state of route b (no no_hls or cap reason)', () => {
    const f = video('mkv', 'vp9', 'opus');
    expect(route(run(f, NO_HLS))).toBe('c video_codec,container');
    expect(route(run(f, ANDROID, { remux: { max: 0, active: 0 } }))).toBe('c video_codec,container');
    expect(route(run(f, ANDROID, { remux: { max: 10, active: 10 } }))).toBe('c video_codec,container');
  });

  it('a chosen audio track on a VP9 file cannot be switched in route b either', () => {
    const f = video('webm', 'vp9', 'opus', { audio: [aud(1, 'opus', 'ara'), aud(2, 'opus', 'eng', false)] });
    expect(route(run(f, ANDROID, { audioIndex: 2 }))).toBe('c video_codec,audio_track');
  });

  it('route a and route c files do not care about the cap', () => {
    expect(route(run(MP4, ANDROID, { remux: { max: 10, active: 10 } }))).toBe('a direct');
    expect(route(run(video('avi', 'mpeg4', 'mp3'), ANDROID, { remux: { max: 0, active: 0 } }))).toBe('c video_codec,container');
  });
});

describe('the subscriber chooses VLC (FR-106)', () => {
  it('prefer external sends anything to c, with that reason only', () => {
    for (const file of [video('mp4', 'h264', 'aac'), video('mkv', 'h264', 'dts'), video('avi', 'mpeg4', 'mp3'), song('mp3', 'mp3')]) {
      expect(route(run(file, ANDROID, { prefer: 'external' }))).toBe('c prefer_external');
    }
  });
  it('keeps the audio and subtitle choice for the external player', () => {
    const file = video('mkv', 'h264', 'aac', { audio: [aud(1, 'aac', 'eng'), aud(2, 'aac', 'ara', false)], subtitles: [sub(3, 'ara', true)] });
    const d = run(file, IOS, { prefer: 'external', audioIndex: 2, subtitleIndex: 3 });
    expect(d).toMatchObject({ route: 'c', audioIndex: 2, subtitleIndex: 3, toMp3: false });
  });
});

describe('audio tracks', () => {
  const twoTracks = (c = 'mp4') =>
    video(c, 'h264', 'aac', { audio: [aud(1, 'aac', 'eng', true), aud(2, 'aac', 'ara', false)] });

  it('without a choice, the default track plays in route a', () => {
    expect(run(twoTracks(), ANDROID)).toMatchObject({ route: 'a', reasons: ['direct'], audioIndex: 1 });
  });
  it('choosing the default track changes nothing', () => {
    expect(run(twoTracks(), ANDROID, { audioIndex: 1 })).toMatchObject({ route: 'a', audioIndex: 1 });
  });
  it('choosing another track needs route b', () => {
    expect(run(twoTracks(), ANDROID, { audioIndex: 2 })).toMatchObject({ route: 'b', reasons: ['audio_track'], audioIndex: 2 });
    expect(run(twoTracks('mkv'), ANDROID, { audioIndex: 2 })).toMatchObject({ route: 'b', reasons: ['container', 'audio_track'] });
  });
  it('the chosen track is the one whose codec counts', () => {
    const file = video('mp4', 'h264', 'aac', { audio: [aud(1, 'aac', 'eng', true), aud(2, 'ac3', 'ara', false)] });
    expect(route(run(file, ANDROID, { audioIndex: 2 }))).toBe('b audio_codec,audio_track');
    expect(route(run(file, ANDROID))).toBe('a direct');
  });
  it('the default flag wins over file order; without one, the first track', () => {
    const flagged = video('mp4', 'h264', 'aac', { audio: [aud(1, 'dts', 'eng', false), aud(2, 'aac', 'ara', true)] });
    expect(run(flagged, ANDROID)).toMatchObject({ route: 'a', audioIndex: 2 });
    const none = video('mp4', 'h264', 'aac', { audio: [aud(4, 'dts', 'eng', false), aud(5, 'aac', 'ara', false)] });
    expect(run(none, ANDROID)).toMatchObject({ route: 'b', reasons: ['audio_codec'], audioIndex: 4 });
  });
  it('an index the file does not have counts as no choice', () => {
    expect(run(twoTracks(), ANDROID, { audioIndex: 99 })).toMatchObject({ route: 'a', audioIndex: 1 });
  });
  it('a file without sound has no track', () => {
    expect(run(video('mp4', 'h264', null), ANDROID, { audioIndex: 1 })).toMatchObject({ route: 'a', audioIndex: null });
  });
});

describe('subtitles (FR-107)', () => {
  const eng = aud(1, 'aac', 'eng');
  const ara = aud(1, 'aac', 'ara');
  const film = (audio: AudioTrack, subtitles: SubtitleTrack[], c = 'mp4') => video(c, 'h264', 'aac', { audio: [audio], subtitles });

  it('a foreign film shows its Arabic text subtitle by itself, in route a', () => {
    const f = film(eng, [sub(2, 'eng', true), sub(3, 'ara', true, { external: true })]);
    expect(run(f, ANDROID)).toMatchObject({ route: 'a', reasons: ['direct'], subtitleIndex: 3 });
  });
  it('a foreign film whose Arabic subtitle is an image goes to c', () => {
    const f = film(eng, [sub(2, 'ara', false)]);
    expect(run(f, ANDROID)).toMatchObject({ route: 'c', reasons: ['image_subtitles'], subtitleIndex: 2 });
    expect(route(run({ ...f, container: 'mkv' }, ANDROID))).toBe('c image_subtitles,container');
  });
  it('text before image among the Arabic tracks, whatever the order and flags', () => {
    const f = film(eng, [sub(2, 'ara', false, { default: true }), sub(3, 'ar', true)]);
    expect(run(f, ANDROID)).toMatchObject({ route: 'a', subtitleIndex: 3 });
  });
  it('among Arabic text tracks: default, then forced, then file order', () => {
    expect(run(film(eng, [sub(2, 'ara', true), sub(3, 'ara', true, { default: true })]), ANDROID).subtitleIndex).toBe(3);
    expect(run(film(eng, [sub(2, 'ara', true), sub(3, 'ara', true, { forced: true })]), ANDROID).subtitleIndex).toBe(3);
    expect(run(film(eng, [sub(2, 'ara', true), sub(3, 'ara', true)]), ANDROID).subtitleIndex).toBe(2);
  });
  it('an Arabic film shows nothing by itself, even with an image subtitle in the file', () => {
    expect(run(film(ara, [sub(2, 'ara', false), sub(3, 'eng', true, { default: true })]), ANDROID)).toMatchObject({
      route: 'a', subtitleIndex: null,
    });
  });
  it('a forced track is shown by itself; a forced image track sends the work to c', () => {
    expect(run(film(ara, [sub(2, 'ara', true, { forced: true })]), ANDROID)).toMatchObject({ route: 'a', subtitleIndex: 2 });
    expect(run(film(ara, [sub(2, 'eng', false, { forced: true })]), ANDROID)).toMatchObject({ route: 'c', reasons: ['image_subtitles'] });
  });
  it('a foreign film without Arabic subtitles shows nothing by itself', () => {
    expect(run(film(eng, [sub(2, 'eng', true, { default: true }), sub(3, 'fre', false)]), ANDROID)).toMatchObject({
      route: 'a', subtitleIndex: null,
    });
  });
  it('the subscriber choice wins: a text track stays in a, an image track goes to c', () => {
    const f = film(ara, [sub(2, 'eng', true), sub(3, 'eng', false)]);
    expect(run(f, ANDROID, { subtitleIndex: 2 })).toMatchObject({ route: 'a', subtitleIndex: 2 });
    expect(run(f, ANDROID, { subtitleIndex: 3 })).toMatchObject({ route: 'c', reasons: ['image_subtitles'], subtitleIndex: 3 });
  });
  it('-1 turns subtitles off, so an image-only film plays in the browser', () => {
    expect(run(film(eng, [sub(2, 'ara', false)]), ANDROID, { subtitleIndex: -1 })).toMatchObject({ route: 'a', subtitleIndex: null });
  });
  it('an index the file does not have counts as no choice', () => {
    expect(run(film(eng, [sub(2, 'ara', true)]), ANDROID, { subtitleIndex: 9 })).toMatchObject({ route: 'a', subtitleIndex: 2 });
  });
  it('sound without a language counts as not Arabic', () => {
    expect(run(film(aud(1, 'aac', null), [sub(2, 'ara', true)]), ANDROID).subtitleIndex).toBe(2);
    expect(run(film(aud(1, 'aac', 'und'), [sub(2, 'ara', true)]), ANDROID).subtitleIndex).toBe(2);
  });
  it('a text subtitle does not stop route b', () => {
    expect(run(film(eng, [sub(2, 'ara', true)], 'mkv'), ANDROID)).toMatchObject({ route: 'b', reasons: ['container'], subtitleIndex: 2 });
  });
});

describe('audio sections (FR-109)', () => {
  it('a format the browser plays goes as it is', () => {
    expect(run(song('mp3', 'mp3'), ANDROID)).toMatchObject({ route: 'a', reasons: ['direct'], toMp3: false, audioIndex: 0 });
    expect(run(song('m4a', 'aac'), IOS)).toMatchObject({ route: 'a', toMp3: false });
    expect(run(song('flac', 'flac'), ANDROID)).toMatchObject({ route: 'a', toMp3: false });
  });
  it('anything else is converted to MP3, still in the browser (never b or c)', () => {
    expect(run(song('wma', 'wmav2'), ANDROID)).toMatchObject({ route: 'a', reasons: ['audio_codec'], toMp3: true });
    expect(run(song('m4a', 'alac'), ANDROID)).toMatchObject({ route: 'a', reasons: ['audio_codec'], toMp3: true });
    expect(run(song('ogg', 'opus'), IOS)).toMatchObject({ route: 'a', reasons: ['audio_codec'], toMp3: true });
    expect(run(song('mp3', 'mp3'), { ...ANDROID, audio: [] })).toMatchObject({ route: 'a', toMp3: true });
  });
  it('unknown streams are converted too', () => {
    expect(run(song('mp3', 'mp3', { streamsKnown: false }), ANDROID)).toMatchObject({ route: 'a', reasons: ['unknown_streams'], toMp3: true });
    expect(run(song('mp3', null), ANDROID)).toMatchObject({ route: 'a', reasons: ['audio_codec'], toMp3: true });
  });
  it('route b being full or off does not touch them', () => {
    expect(run(song('wma', 'wmav2'), NO_HLS, { remux: { max: 0, active: 0 } })).toMatchObject({ route: 'a', toMp3: true });
  });
  it('video files are never converted to MP3', () => {
    expect(run(video('mkv', 'h264', 'dts'), ANDROID).toMp3).toBe(false);
  });
});

// ---- Every combination: the rules above must hold whatever the mix ----

describe('every combination (container x video x audio x subtitle x device x route b state)', () => {
  const CONTAINERS = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'rm', 'rmvb', 'flv', 'mpeg', 'ts', 'wmv', null];
  const VIDEOS: [string, number][] = [
    ['h264', 8], ['h264', 10], ['hevc', 8], ['hevc', 10], ['vp9', 8], ['av1', 10], ['mpeg4', 8], ['msmpeg4v3', 8],
    ['rv40', 8], ['wmv3', 8], ['mpeg2video', 8], ['vc1', 8], ['flv1', 8],
  ];
  const AUDIOS = ['aac', 'mp3', 'ac3', 'eac3', 'dts', 'truehd', 'flac', 'opus', 'cook', 'wmav2', 'mp2', null];
  const SUBS: [string, SubtitleTrack[]][] = [
    ['none', []],
    ['Arabic text', [sub(2, 'ara', true)]],
    ['Arabic image', [sub(2, 'ara', false)]],
    ['English image', [sub(2, 'eng', false)]],
  ];
  const ALL_CAPS = [ANDROID, ANDROID_HEVC, IOS, DESKTOP, NO_HLS];
  const REMUX = [ROOM, { max: 10, active: 10 }, { max: 0, active: 0 }];
  const ROUTE_B_ONLY = new Set(['container', 'audio_codec', 'audio_track']);
  const has = (list: string[], v: string | null) => v !== null && list.includes(v);

  it('holds for all of them', () => {
    // One expect per failure, not per check: 121,680 combinations stay well under a second.
    const failures: string[] = [];
    let n = 0;
    for (const caps of ALL_CAPS)
      for (const c of CONTAINERS)
        for (const [vc, depth] of VIDEOS)
          for (const ac of AUDIOS)
            for (const [subName, subtitles] of SUBS)
              for (const remux of REMUX) {
                const file = video(c, vc, null, { bitDepth: depth, audio: ac === null ? [] : [aud(1, ac, 'eng')], subtitles });
                const d = run(file, caps, { remux });
                n++;
                const at = `${caps.device}/${caps.hls} ${c} ${vc}@${depth} ${ac} subs=${subName} remux=${remux.active}/${remux.max} -> ${route(d)}`;
                const check = (ok: boolean, why: string) => {
                  if (!ok && failures.length < 20) failures.push(`${at}: ${why}`);
                };

                const videoOk = has(caps.video, vc) && !(vc === 'h264' && depth > 8);
                const containerOk = has(caps.containers, c);
                const audioOk = ac === null || has(caps.audio, ac);
                const imageShown = subName === 'Arabic image'; // the sound is English here
                const aPossible = videoOk && containerOk && audioOk && !imageShown;
                const remuxable = vc === 'h264' || vc === 'hevc'; // what route b can carry
                const bPossible = videoOk && !imageShown && remuxable;
                const bAvailable = caps.hls !== 'none' && remux.max > 0 && remux.active < remux.max;

                check(!d.toMp3, 'video converted to MP3');
                check(d.reasons.length > 0, 'no reason');
                check(new Set(d.reasons).size === d.reasons.length, 'a reason twice');
                // Route a only when the browser plays every part of the file as it is; and then always a.
                check((d.route === 'a') === aPossible, aPossible ? 'a was possible' : 'a although something does not play');
                // FR-105: route b never touches the video, so the video must already be playable.
                if (d.route === 'b') {
                  check(bPossible && bAvailable, 'b although the video does not play or b is unavailable');
                  check(d.reasons.every((r) => ROUTE_B_ONLY.has(r)), 'b with a reason b cannot fix');
                }
                // Route c only when a is impossible and b is impossible or unavailable.
                if (d.route === 'c') check(!aPossible && !(bPossible && bAvailable), 'c although a or b works');

                // Reasons name exactly the problems found, in the documented order.
                const expected = [
                  imageShown && 'image_subtitles',
                  (!has(caps.video, vc) || (videoOk && !remuxable && !imageShown && !aPossible)) && 'video_codec',
                  has(caps.video, vc) && vc === 'h264' && depth > 8 && 'bit_depth',
                  !containerOk && 'container',
                  !audioOk && 'audio_codec',
                ].filter((x): x is string => typeof x === 'string');
                const want = expected.length > 0 ? expected : ['direct'];
                const exact = expected.length === 0 || d.route === 'b' || d.route === 'a';
                const head = exact ? d.reasons : d.reasons.slice(0, want.length);
                check(head.join() === want.join(), `reasons should ${exact ? 'be' : 'start with'} ${want.join()}`);
              }
    expect(failures).toEqual([]);
    expect(n).toBe(ALL_CAPS.length * CONTAINERS.length * VIDEOS.length * AUDIOS.length * SUBS.length * REMUX.length);
  });
});

// ---- T038: from a media_files row, and agreement with the sync's compat badge ----

describe('playFileFromRow (T038)', () => {
  const row = (more: Partial<Parameters<typeof playFileFromRow>[0]> = {}) => ({
    container: 'MKV', video_codec: 'H264', bit_depth: 8, streams_known: 1,
    audio_tracks: JSON.stringify([aud(1, 'aac', 'ara')]), subtitle_tracks: JSON.stringify([sub(2, 'eng', true)]), ...more,
  });

  it('reads the columns, lower-cases names, keeps the track lists', () => {
    expect(playFileFromRow(row(), 'movie')).toEqual({
      kind: 'video', container: 'mkv', videoCodec: 'h264', bitDepth: 8, streamsKnown: true,
      audio: [aud(1, 'aac', 'ara')], subtitles: [sub(2, 'eng', true)],
    });
    expect(playFileFromRow(row(), 'audio').kind).toBe('audio');
    expect(playFileFromRow(row(), 'series').kind).toBe('video');
  });

  it('unreadable track lists make the streams unknown, so the file goes to VLC rather than fail', () => {
    for (const bad of [{ audio_tracks: '{}' }, { subtitle_tracks: '[{"index":"x"}]' }, { audio_tracks: 'not json' }, { audio_tracks: '[1,2]' }]) {
      const f = playFileFromRow(row(bad), 'movie');
      expect(f.streamsKnown, JSON.stringify(bad)).toBe(false);
      expect(route(run(f, IOS))).toBe('c unknown_streams');
    }
    expect(playFileFromRow(row({ streams_known: 0 }), 'movie').streamsKnown).toBe(false);
  });

  it('other names of H.264 and HEVC count as the same codec', () => {
    expect(route(run(video('mp4', 'h265', 'aac'), IOS))).toBe('a direct');
    expect(route(run(video('mp4', 'avc1', 'aac'), ANDROID))).toBe('a direct');
  });
});

describe('the sync badge and the decision agree (data-model.md compat, FR-1003)', () => {
  const v = (Codec: string, BitDepth = 8): MediaStream => ({ Type: 'Video', Codec, Width: 1280, BitDepth });
  const a = (Codec: string): MediaStream => ({ Type: 'Audio', Codec, Language: 'ara', Index: 1, IsDefault: true });
  const item = (Container: string, ext: string, streams: MediaStream[]): BaseItemDto => ({
    Id: 'a'.repeat(32), Type: 'Movie', Name: 'x',
    MediaSources: [{ Id: 'a'.repeat(32), Container, Path: `\\\\192.168.50.233\\sa7-02\\x.${ext}`, MediaStreams: streams }],
  });
  const cases: BaseItemDto[] = [
    item('mov,mp4,m4a,3gp,3g2,mj2', 'mp4', [v('h264'), a('aac')]),
    item('mov,mp4,m4a,3gp,3g2,mj2', 'mp4', [v('h264'), a('ac3')]),
    item('matroska,webm', 'mkv', [v('h264'), a('dts')]),
    item('avi', 'avi', [v('h264'), a('mp3')]),
    item('matroska,webm', 'mkv', [v('hevc'), a('aac')]),
    item('avi', 'avi', [v('mpeg4'), a('mp3')]),
    item('rm', 'rmvb', [v('rv40'), a('cook')]),
    item('mov,mp4,m4a,3gp,3g2,mj2', 'mp4', [v('h264', 10), a('aac')]),
    item('asf', 'wmv', [v('wmv3'), a('wmav2')]),
    item('mpeg', 'mpg', [v('mpeg2video'), a('mp2')]),
  ];

  it.each(cases.map((c) => [c.MediaSources?.[0]?.Path, c] as const))('%s', (_path, it_) => {
    const r = fileRows(it_)[0];
    if (!r) throw new Error('no row');
    const f = playFileFromRow(r, 'movie');
    const onAll = (want: string) => {
      for (const caps of Object.values(DEVICES)) expect(run(f, caps).route, `${r.compat} on ${caps.device}`).toBe(want);
    };
    if (r.compat === 'web') onAll('a');
    if (r.compat === 'vlc') onAll('c'); // the "needs VLC" badge never shows on a file a browser plays
    if (r.compat === 'remux') {
      expect(run(f, ANDROID).route).not.toBe('c');
      expect(run(f, IOS).route).not.toBe('c');
    }
    if (r.compat === 'device') {
      expect(run(f, IOS).route).not.toBe('c');
      expect(run(f, ANDROID).route).toBe('c');
    }
  });
});
