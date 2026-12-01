// T038 — The playback decision: which route one file takes on one browser (FR-101 to FR-107,
// plan R6, contract 3.9). Pure: no database, no network, no clock. Pinned by tests/unit/decide.test.ts.
//
//   route a  the browser plays the file as it is             (FR-102)
//   route b  Jellyfin repackages it as HLS, video copied     (FR-103)
//   route c  an external player (VLC)                        (FR-104)
//
// No live video encoding ever (FR-105): route b is only for files whose video the browser already
// decodes; anything else goes to c. Audio sections (FR-109) are the exception in the other
// direction: they stay in the browser, Jellyfin converting an unplayable codec to MP3.

import { isArabicLanguage, type AudioTrack, type SubtitleTrack, type TitleKind } from '../jellyfin/mapping.js';

/** What the browser says it can play (contract 2, "Caps"; detected in T052). Codec names as Jellyfin's, lower case. */
export interface Caps {
  containers: string[];
  video: string[];
  audio: string[];
  hls: 'native' | 'mse' | 'none';
  device: 'android' | 'ios' | 'desktop' | 'other';
}

/** One playable file, as the decision needs it. Built from a media_files row by playFileFromRow(). */
export interface PlayFile {
  /** "audio" for items of audio sections; "video" for everything else. */
  kind: 'video' | 'audio';
  container: string | null;
  videoCodec: string | null;
  bitDepth: number | null;
  /** false when Jellyfin has not read the streams of the file yet. */
  streamsKnown: boolean;
  audio: AudioTrack[];
  subtitles: SubtitleTrack[];
}

export interface DecideInput {
  file: PlayFile;
  caps: Caps;
  prefer: 'auto' | 'external';
  /** null = the file's default track. An index the file does not have counts as null. */
  audioIndex: number | null;
  /** -1 = none; null = automatic (see pickSubtitle). An index the file does not have counts as null. */
  subtitleIndex: number | null;
  /** Route b sessions: the owner's cap (0 = route b off) and how many are running. */
  remux: { max: number; active: number };
}

export type Reason =
  | 'direct'
  | 'prefer_external'
  | 'unknown_streams'
  | 'image_subtitles'
  | 'video_codec'
  | 'bit_depth'
  | 'container'
  | 'audio_codec'
  | 'audio_track'
  | 'no_hls'
  | 'remux_disabled'
  | 'remux_cap';

export interface Decision {
  route: 'a' | 'b' | 'c';
  /** Why, in the fixed order of contract 3.9; ["direct"] for a file that plays as it is. */
  reasons: Reason[];
  /** The audio track that will be heard; null for a file without sound. */
  audioIndex: number | null;
  /** The subtitle track to show; null for none. */
  subtitleIndex: number | null;
  /** Audio sections only: Jellyfin converts the file to MP3 (grant extra = 1, contract 4.1). */
  toMp3: boolean;
}

/** Problems that only route c can solve: they would need the video to be encoded again. */
const NEEDS_C: ReadonlySet<Reason> = new Set<Reason>(['image_subtitles', 'video_codec', 'bit_depth']);

/**
 * What route b can carry: Jellyfin copies the picture into HLS, and its profile names only these
 * (jellyfin/sessions.ts remuxProfile). VP9 or AV1 would be encoded again, which Jellyfin is not
 * allowed to do, so such a file goes to c instead of failing (approved with T052, contract 3.9).
 */
const REMUXABLE: ReadonlySet<string> = new Set(['h264', 'hevc']);

/** Other names some files or tools use for the same codec. */
const VIDEO_ALIASES: Record<string, string> = { h265: 'hevc', avc: 'h264', avc1: 'h264', x264: 'h264' };
export const videoName = (c: string): string => {
  const v = c.toLowerCase();
  return VIDEO_ALIASES[v] ?? v;
};
const lowerSet = (list: readonly string[]): Set<string> => new Set(list.map((x) => x.toLowerCase()));

/** The track a browser plays when nobody chooses: the flagged default, else the first. */
const fileDefaultAudio = (f: PlayFile): AudioTrack | null => f.audio.find((t) => t.default) ?? f.audio[0] ?? null;

export function pickAudio(f: PlayFile, wanted: number | null): AudioTrack | null {
  return (wanted === null ? undefined : f.audio.find((t) => t.index === wanted)) ?? fileDefaultAudio(f);
}

/**
 * The subtitle shown (contract 3.9, approved with T035):
 *   -1                       none
 *   an index the file has    that track
 *   null (or unknown index)  sound not Arabic: the best Arabic track (text before image, then
 *                            default, then forced, then file order); otherwise a forced track;
 *                            otherwise none.
 */
export function pickSubtitle(f: PlayFile, wanted: number | null, audio: AudioTrack | null): SubtitleTrack | null {
  if (wanted === -1) return null;
  const chosen = wanted === null ? undefined : f.subtitles.find((s) => s.index === wanted);
  if (chosen) return chosen;
  if (!isArabicLanguage(audio?.lang)) {
    let best: SubtitleTrack | null = null;
    let bestScore = Infinity;
    for (const s of f.subtitles) {
      if (!isArabicLanguage(s.lang)) continue;
      const score = (s.text ? 0 : 4) + (s.default ? 0 : s.forced ? 1 : 2);
      if (score < bestScore) [best, bestScore] = [s, score]; // strict: the first one wins a tie
    }
    if (best) return best;
  }
  return f.subtitles.find((s) => s.forced) ?? null;
}

export function decide(input: DecideInput): Decision {
  const { file: f, caps } = input;
  const audio = pickAudio(f, input.audioIndex);
  const answer = (route: Decision['route'], reasons: Reason[], subtitle: SubtitleTrack | null, toMp3 = false): Decision => ({
    route,
    reasons,
    audioIndex: audio?.index ?? null,
    subtitleIndex: subtitle?.index ?? null,
    toMp3,
  });
  const audioCaps = lowerSet(caps.audio);
  const audioPlays = (t: AudioTrack | null): boolean => t === null || (t.codec !== null && audioCaps.has(t.codec.toLowerCase()));

  // Audio sections (FR-109): never b or c, except by the subscriber's own choice.
  if (f.kind === 'audio') {
    if (input.prefer === 'external') return answer('c', ['prefer_external'], null);
    if (!f.streamsKnown) return answer('a', ['unknown_streams'], null, true);
    if (audio === null || !audioPlays(audio)) return answer('a', ['audio_codec'], null, true);
    return answer('a', ['direct'], null);
  }

  const subtitle = pickSubtitle(f, input.subtitleIndex, audio);
  if (input.prefer === 'external') return answer('c', ['prefer_external'], subtitle);
  if (!f.streamsKnown || !f.videoCodec) return answer('c', ['unknown_streams'], subtitle);

  // Every problem, in the order of contract 3.9.
  const problems: Reason[] = [];
  if (subtitle && !subtitle.text) problems.push('image_subtitles');
  const video = videoName(f.videoCodec);
  if (!lowerSet(caps.video).has(video)) problems.push('video_codec');
  else if (video === 'h264' && (f.bitDepth ?? 8) > 8) problems.push('bit_depth'); // no browser decodes High 10
  if (f.container === null || !lowerSet(caps.containers).has(f.container.toLowerCase())) problems.push('container');
  if (!audioPlays(audio)) problems.push('audio_codec');
  // A progressive file plays its default track; another one needs route b to pick it.
  if (audio !== null && f.audio.length > 1 && audio !== fileDefaultAudio(f)) problems.push('audio_track');

  if (problems.length === 0) return answer('a', ['direct'], subtitle);
  if (problems.some((p) => NEEDS_C.has(p))) return answer('c', problems, subtitle);
  if (!REMUXABLE.has(video)) return answer('c', ['video_codec', ...problems], subtitle);
  if (caps.hls === 'none') return answer('c', [...problems, 'no_hls'], subtitle);
  if (input.remux.max <= 0) return answer('c', [...problems, 'remux_disabled'], subtitle);
  if (input.remux.active >= input.remux.max) return answer('c', [...problems, 'remux_cap'], subtitle);
  return answer('b', problems, subtitle);
}

// ---- From the database ----

/** The media_files columns the decision reads (data-model.md). */
export interface MediaFileColumns {
  container: string | null;
  video_codec: string | null;
  bit_depth: number | null;
  streams_known: number;
  audio_tracks: string;
  subtitle_tracks: string;
}

function parseList<T>(json: string, ok: (x: unknown) => x is T): T[] | null {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) && v.every(ok) ? v : null;
  } catch {
    return null;
  }
}
const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null;
const isAudio = (x: unknown): x is AudioTrack => isObj(x) && Number.isInteger(x.index) && typeof x.default === 'boolean';
const isSub = (x: unknown): x is SubtitleTrack =>
  isObj(x) && Number.isInteger(x.index) && typeof x.text === 'boolean' && typeof x.forced === 'boolean' && typeof x.default === 'boolean';

/**
 * A media_files row and the kind of its title -> PlayFile. Track lists that cannot be read
 * (written by an older sync, edited by hand) make the streams unknown, so the file goes to VLC
 * (or to MP3 for audio) instead of failing in the browser.
 */
export function playFileFromRow(row: MediaFileColumns, titleKind: TitleKind): PlayFile {
  const audio = parseList(row.audio_tracks, isAudio);
  const subtitles = parseList(row.subtitle_tracks, isSub);
  const readable = audio !== null && subtitles !== null;
  return {
    kind: titleKind === 'audio' ? 'audio' : 'video',
    container: row.container?.toLowerCase() ?? null,
    videoCodec: row.video_codec?.toLowerCase() ?? null,
    bitDepth: row.bit_depth,
    streamsKnown: row.streams_known === 1 && readable,
    audio: audio ?? [],
    subtitles: subtitles ?? [],
  };
}
