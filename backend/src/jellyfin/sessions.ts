// T043 — Route b on the Jellyfin side: starting an HLS session that copies the picture and converts
// only the sound (FR-103, R7, contract 5.5), reading its playlists, and the paths of its segments.
//
// The flow is the one gate R7 proved on the server (deploy/verify/jf-probe.mjs, test B):
// PlaybackInfo with a profile that allows only an HLS transcode -> TranscodingUrl (master playlist)
// -> its single variant playlist -> segments. The client never builds an HLS path itself: the
// 12.4 OpenAPI file does not describe them, so the paths come from Jellyfin's own answers.
// Jellyfin's key never reaches a phone (decision a3): parseTranscodingUrl drops it, and segment
// lines keep only their two timing parameters.

import { normalizeJellyfinId } from '../config.js';
import { JellyfinError, parseTranscodingUrl, type JellyfinClient, type PlaybackRequest } from './client.js';

/** What route b needs from the Jellyfin client (a fake in the tests). */
export type JellyfinRemuxApi = Pick<JellyfinClient, 'playbackInfo' | 'stream' | 'stopEncoding' | 'base'>;

/** Segment paths Jellyfin writes in its playlists, relative to the master playlist folder (contract 5.5). */
export const SEGMENT_PATH = /^hls1\/[A-Za-z0-9_-]+\/-?\d+\.(ts|mp4|m4s)$/;
/** The only parameters a phone may send with a segment: where it is and how long it is. */
const TIMING = ['runtimeTicks', 'actualSegmentLengthTicks'] as const;
const CREDENTIALS = new Set(['api_key', 'apikey', 'x-emby-token', 'x-mediabrowser-token', 'token']);

/**
 * The device profile for route b: no direct play, one HLS transcode that copies H.264 (or HEVC in
 * fragmented MP4 for the browsers that play it) and converts the sound to stereo AAC. Subtitles
 * are served beside the video (/s/.../sub/), never burned in.
 */
export function remuxProfile(hevc: boolean): unknown {
  return {
    Name: 'Sa7Remux',
    MaxStreamingBitrate: 120_000_000,
    MaxStaticBitrate: 120_000_000,
    MusicStreamingTranscodingBitrate: 192_000,
    DirectPlayProfiles: [],
    TranscodingProfiles: [
      hevc
        ? { Container: 'mp4', Type: 'Video', VideoCodec: 'hevc,h264', AudioCodec: 'aac', Protocol: 'hls', Context: 'Streaming', MaxAudioChannels: '2', MinSegments: 1, BreakOnNonKeyFrames: true }
        : { Container: 'ts', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'hls', Context: 'Streaming', MaxAudioChannels: '2', MinSegments: 1, BreakOnNonKeyFrames: true },
    ],
    ContainerProfiles: [],
    CodecProfiles: [],
    SubtitleProfiles: [{ Format: 'vtt', Method: 'External' }],
  };
}

export interface RemuxStart {
  /** Master playlist path on Jellyfin, e.g. "/videos/<id>/master.m3u8". */
  path: string;
  /** Its folder, where the segment paths start: "/videos/<id>/". */
  dir: string;
  /** Master playlist parameters, without any credential. */
  query: string;
  playSessionId: string;
}

/** Reasons in Jellyfin's TranscodeReasons that mean the picture itself would be encoded again. */
const VIDEO_REASON = /Video(Codec|Profile|Level|BitDepth|Resolution|Framerate|Bitrate|RangeType)NotSupported|InterlacedVideoNotSupported|AnamorphicVideoNotSupported|RefFramesNotSupported/;

/**
 * The PlaybackInfo question for route b. enableDirectStream stays true: with it false, Jellyfin
 * 12.4 answers with a single-file stream (/videos/<id>/stream, "DirectPlayError") instead of HLS
 * (T058, deploy/verify/jf-hls.mjs on the server). Nothing is streamed directly anyway: the profile
 * has no DirectPlayProfiles, so Jellyfin can only remux, and enableDirectPlay is false.
 */
export function remuxRequest(o: { sourceId: string; audioIndex: number | null; startS: number; hevc: boolean }): PlaybackRequest {
  return {
    mediaSourceId: o.sourceId,
    startTimeTicks: Math.max(0, Math.floor(o.startS)) * 10_000_000,
    audioStreamIndex: o.audioIndex,
    subtitleStreamIndex: null,
    deviceProfile: remuxProfile(o.hevc),
    enableDirectPlay: false,
    enableDirectStream: true,
    enableTranscoding: true,
  };
}

export async function startRemux(
  jf: JellyfinRemuxApi,
  o: { itemId: string; sourceId: string; audioIndex: number | null; startS: number; hevc: boolean },
): Promise<RemuxStart> {
  const pi = await jf.playbackInfo(o.itemId, remuxRequest(o));
  const source = (pi.MediaSources ?? []).find((m) => (m.Id ? normalizeJellyfinId(m.Id) : null) === o.sourceId) ?? pi.MediaSources?.[0];
  const t = source ? parseTranscodingUrl(source, jf.base.href) : null;
  if (!t) throw new JellyfinError('bad_response', `no HLS address from Jellyfin${pi.ErrorCode ? ` (${pi.ErrorCode})` : ''}`);
  // HLS only. A single-file stream (/videos/<id>/stream) takes the whole film to arrive: read as a
  // playlist it would keep the phone waiting until a timeout (T058, the first run on the server).
  const sub = source?.TranscodingSubProtocol?.toLowerCase();
  if (!/\.m3u8$/i.test(t.path) || (sub !== undefined && sub !== 'hls')) {
    throw new JellyfinError('bad_response', `Jellyfin offered a single-file stream (${t.path}, ${sub ?? '?'}), not HLS`);
  }
  // Constitution I: never encode the picture again. The sa7-portal account may not do it anyway;
  // this refuses the session before a single segment is asked for if Jellyfin would try.
  const reasons = t.params.get('TranscodeReasons') ?? '';
  if (VIDEO_REASON.test(reasons)) throw new JellyfinError('bad_response', `Jellyfin would re-encode the video (${reasons})`);
  const playSessionId = pi.PlaySessionId ?? t.params.get('PlaySessionId') ?? t.params.get('playSessionId');
  if (!playSessionId) throw new JellyfinError('bad_response', 'no PlaySessionId from Jellyfin');
  const dir = t.path.slice(0, t.path.lastIndexOf('/') + 1);
  return { path: t.path, dir, query: t.params.toString(), playSessionId };
}

async function text(jf: JellyfinRemuxApi, pathAndQuery: string): Promise<string> {
  const res = await jf.stream(pathAndQuery, { timeoutMs: 60_000 });
  const body = await res.text();
  if (!res.ok) throw new JellyfinError(res.status >= 502 ? 'http' : 'bad_response', `HLS playlist HTTP ${res.status}`, res.status);
  return body;
}

/** The first URI line of a playlist (a variant or a segment). */
const firstUri = (playlist: string): string | null => playlist.split(/\r?\n/).find((l) => l.trim() !== '' && !l.startsWith('#'))?.trim() ?? null;

export interface Variant {
  /** The variant playlist with every segment line rewritten for the phone. */
  playlist: string;
  /** Parameters Jellyfin put on its segment lines, without timing and credentials: reused for every segment. */
  segmentQuery: string;
}

/** Fetches the master playlist, then its variant, and rewrites the variant for the phone. */
export async function fetchVariant(jf: JellyfinRemuxApi, s: RemuxStart): Promise<Variant> {
  const master = await text(jf, `${s.path}?${s.query}`);
  const ref = firstUri(master);
  if (!ref) throw new JellyfinError('bad_response', 'empty HLS master playlist');
  const u = new URL(ref, `http://jellyfin${s.path}`);
  if (u.host !== 'jellyfin' || !u.pathname.startsWith(s.dir)) throw new JellyfinError('bad_response', 'HLS variant outside the session folder');
  const params = new URLSearchParams();
  for (const [k, v] of u.searchParams) if (!CREDENTIALS.has(k.toLowerCase())) params.append(k, v);
  const variant = await text(jf, `${u.pathname}?${params}`);
  return rewriteVariant(variant);
}

function splitSegment(uri: string): { path: string; params: URLSearchParams } {
  const q = uri.indexOf('?');
  return { path: q < 0 ? uri : uri.slice(0, q), params: new URLSearchParams(q < 0 ? '' : uri.slice(q + 1)) };
}

function phoneUri(uri: string): string {
  const { path, params } = splitSegment(uri);
  if (!SEGMENT_PATH.test(path)) throw new JellyfinError('bad_response', 'unexpected HLS segment line');
  const keep = new URLSearchParams();
  for (const k of TIMING) {
    const v = params.get(k);
    if (v !== null && /^\d{1,15}$/.test(v)) keep.set(k, v);
  }
  const q = keep.toString();
  return `hls/${path}${q ? `?${q}` : ''}`;
}

/**
 * Every segment line (and the EXT-X-MAP of fragmented MP4) becomes "hls/<path>?<timing only>",
 * relative to /s/<grant>/index.m3u8. A line of an unexpected shape fails the whole playlist rather
 * than reach a phone.
 */
export function rewriteVariant(variant: string): Variant {
  let segmentQuery: string | null = null;
  const out = variant.split(/\r?\n/).map((line) => {
    const map = /^(#EXT-X-MAP:.*URI=")([^"]+)(".*)$/.exec(line);
    if (map) return `${map[1]}${phoneUri(map[2] as string)}${map[3]}`;
    if (line.trim() === '' || line.startsWith('#')) return line;
    if (segmentQuery === null) {
      const p = splitSegment(line.trim()).params;
      const base = new URLSearchParams();
      for (const [k, v] of p) if (!CREDENTIALS.has(k.toLowerCase()) && !(TIMING as readonly string[]).includes(k)) base.append(k, v);
      segmentQuery = base.toString();
    }
    return phoneUri(line.trim());
  });
  if (segmentQuery === null) throw new JellyfinError('bad_response', 'HLS variant without segments');
  return { playlist: out.join('\n'), segmentQuery };
}

/**
 * The internal nginx path of one segment (contract 5.5, step 3): the path must be one Jellyfin
 * writes, the phone gives only the timing, everything else comes from the session.
 */
export function segmentAccelUri(dir: string, segmentQuery: string, segPath: string, phoneQuery: URLSearchParams): string | null {
  if (!SEGMENT_PATH.test(segPath)) return null;
  const q = new URLSearchParams(segmentQuery);
  for (const k of TIMING) {
    const v = phoneQuery.get(k);
    if (v !== null && /^\d{1,15}$/.test(v)) q.set(k, v);
  }
  return `/_jf${dir}${segPath}?${q}`;
}
