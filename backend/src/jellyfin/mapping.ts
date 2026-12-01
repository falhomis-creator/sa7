// T025 — From Jellyfin items to catalogue rows (pure functions, no database, no network).
//
// Column meanings and every rule below come from data-model.md: "titles" (badges), "media_files"
// (track lists, compat), and "خريطة الحقول من Jellyfin". The playback decision for one device is
// NOT made here (that is playback/decide.ts, T038); compat only says what to expect from a file
// whatever the device, for the "needs VLC" badge and the statistics.

import { normalizeJellyfinId } from '../config.js';
import { normalize, searchText } from '../db/normalize.js';
import type { BaseItemDto, MediaSourceInfo, MediaStream } from './types.js';

export type TitleKind = 'movie' | 'series' | 'video' | 'audio';
export type SectionKind = 'movies' | 'series' | 'clips' | 'audio';
export type Quality = '4K' | '1080p' | '720p' | 'SD';
export type Compat = 'web' | 'remux' | 'device' | 'vlc' | 'unknown';
export type Lang = 'subbed' | 'dubbed';

/** Fields asked of Jellyfin for titles (data-model.md, "خريطة الحقول"). */
export const TITLE_FIELDS = [
  'MediaSources', 'Path', 'Overview', 'Genres', 'DateCreated', 'DateLastMediaAdded', 'OriginalTitle',
  'SortName', 'ProviderIds', 'PrimaryImageAspectRatio', 'ChildCount', 'Etag',
];
export const EPISODE_FIELDS = ['MediaSources', 'Path', 'DateCreated', 'Overview'];
export const TITLE_TYPES = ['Movie', 'Series', 'Video', 'MusicVideo', 'Audio'];

export function titleKind(type: string | undefined): TitleKind | null {
  switch (type) {
    case 'Movie':
      return 'movie';
    case 'Series':
      return 'series';
    case 'Video':
    case 'MusicVideo':
      return 'video';
    case 'Audio':
      return 'audio';
    default:
      return null;
  }
}

/** Suggested kind for a new library; the owner can change it in /admin. */
export function sectionKind(collectionType: string | null | undefined): SectionKind {
  switch ((collectionType ?? '').toLowerCase()) {
    case 'movies':
      return 'movies';
    case 'tvshows':
      return 'series';
    case 'music':
      return 'audio';
    default:
      return 'clips';
  }
}

/** Name of the tab a new library of this kind goes under (tabs seeded by 001_init). */
export const TAB_FOR_KIND: Record<SectionKind, string> = { movies: 'أفلام', series: 'مسلسلات', clips: 'منوعات', audio: 'صوتيات' };

export const id = (v: string | null | undefined): string | null => (v ? normalizeJellyfinId(v) : null);

export function seconds(ticks: number | null | undefined): number | null {
  return typeof ticks === 'number' && ticks > 0 ? Math.round(ticks / 10_000_000) : null;
}

export function unixTime(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.floor(t / 1000) : null;
}

const bool = (v: boolean | undefined): number => (v ? 1 : 0);

/** File name from a Windows or Unix path. */
export function fileName(path: string | null | undefined): string {
  if (!path) return '';
  return path.split(/[\\/]/).pop() ?? '';
}

const CONTAINER_ALIASES: Record<string, string> = {
  matroska: 'mkv', webm: 'webm', mpegts: 'ts', m2ts: 'ts', mts: 'ts', mpg: 'mpeg', mpegvideo: 'mpeg', vob: 'mpeg',
  realmedia: 'rm', asf: 'wmv', '3gp': '3gp', '3g2': '3gp', m4v: 'm4v', mp4: 'mp4', mov: 'mov',
};

/**
 * One container name per file. Jellyfin sometimes gives ffprobe's list ("mov,mp4,m4a,3gp,3g2,mj2"):
 * the file's own extension picks the member of that list; failing that, the first member.
 */
export function container(src: Pick<MediaSourceInfo, 'Container' | 'Path'>): string | null {
  const ext = (fileName(src.Path).split('.').pop() ?? '').toLowerCase();
  const list = (src.Container ?? '').toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);
  const pick = list.length ? (list.includes(ext) ? ext : (list[0] as string)) : ext;
  if (!pick) return null;
  return CONTAINER_ALIASES[pick] ?? pick;
}

/** By width, not height: letterboxed films are shorter than their class (data-model.md). */
export function quality(width: number | null | undefined): Quality | null {
  if (!width || width <= 0) return null;
  if (width >= 3200) return '4K';
  if (width >= 1800) return '1080p';
  if (width >= 1200) return '720p';
  return 'SD';
}

const WEB_CONTAINERS = new Set(['mp4', 'm4v', 'mov']);
const WEB_AUDIO = new Set(['aac', 'mp3']);

export function compat(c: string | null, video: MediaStream | undefined, audio: MediaStream | undefined, streamsKnown: boolean): Compat {
  if (!streamsKnown || !video) return 'unknown';
  const v = (video.Codec ?? '').toLowerCase();
  const eightBit = (video.BitDepth ?? 8) <= 8;
  if (v === 'h264' && eightBit) {
    const a = (audio?.Codec ?? '').toLowerCase();
    return c !== null && WEB_CONTAINERS.has(c) && (!audio || WEB_AUDIO.has(a)) ? 'web' : 'remux';
  }
  if (v === 'hevc' || v === 'h265') return 'device';
  return 'vlc';
}

const COMPAT_RANK: Record<Compat, number> = { unknown: -1, web: 0, remux: 1, device: 2, vlc: 3 };
/** Worst known value of several files (a series is as hard to play as its hardest episode). */
export function worstCompat(values: Compat[]): Compat {
  let out: Compat = 'unknown';
  for (const v of values) if (COMPAT_RANK[v] > COMPAT_RANK[out]) out = v;
  return out;
}

/** Most frequent value, ignoring nulls; ties go to the first seen. */
export function mostCommon<T extends string>(values: (T | null)[]): T | null {
  const n = new Map<T, number>();
  let best: T | null = null;
  for (const v of values) {
    if (v === null) continue;
    const c = (n.get(v) ?? 0) + 1;
    n.set(v, c);
    if (best === null || c > (n.get(best) ?? 0)) best = v;
  }
  return best;
}

// Arabic and its varieties, as language codes may come from files and metadata providers:
// ISO 639-1/2 (ar, ara), the macrolanguage member arb, and the ISO 639-3 regional varieties
// (Egyptian arz, Levantine apc/ajp, Iraqi acm, Gulf afb, Tunisian aeb, Algerian arq,
// Moroccan ary, Libyan ayl, Sudanese apd, Najdi ars, Hejazi acw, Yemeni acq/ayh/ayn, ...).
const ARABIC_CODES = new Set([
  'ar', 'ara', 'arb', 'arabic', 'العربيه', 'عربي',
  'arz', 'apc', 'ajp', 'acm', 'afb', 'aeb', 'arq', 'ary', 'ayl', 'apd', 'ars', 'acw', 'acq', 'ayh', 'ayn',
  'abv', 'acx', 'acy', 'adf', 'aec', 'aao', 'abh', 'auz', 'avl', 'ayp', 'pga', 'shu', 'ssh', 'jye', 'aju', 'jrb',
]);
/** "ar", "ar-EG", "ar_SA", "arz", "Arabic", "Egyptian Arabic" -> true. The region part is ignored. */
export function isArabicLanguage(code: string | null | undefined): boolean {
  const words = normalize(code).split(' ').filter(Boolean);
  if (!words.length) return false;
  return ARABIC_CODES.has(words[0] as string) || words.includes('arabic') || words.includes('عربي') || words.includes('العربيه');
}
const isArabic = (s: MediaStream): boolean =>
  isArabicLanguage(s.Language) || /\b(arabic|ara)\b|عربي/.test(normalize(`${s.Title ?? ''} ${s.DisplayTitle ?? ''}`));
/** A known original language that is not Arabic (ISO 639-1 or -2 codes from the metadata). */
const foreignOriginal = (lang: string | null | undefined): boolean => !!lang && !isArabicLanguage(lang) && !/^(und|unknown|xx|zxx|mul)\b/i.test(lang);

/** Words in a path that say the language outright (data-model.md, FR-1002). */
const DUB_WORDS = /(^| )(مدبلج|مدبلجه|dubbed|dub|arabic dub)( |$)/;
const SUB_WORDS = /(^| )(مترجم|مترجمه|subbed|arabic sub|arsub|ar sub)( |$)/;

/**
 * Language badge from the file: the tracks first, then words in the path (data-model.md, FR-1002).
 *   Arabic subtitles and no Arabic sound                                  -> subbed
 *   Arabic sound next to another language, or Arabic sound on a work whose
 *   original language (Jellyfin OriginalLanguage) is known and not Arabic -> dubbed
 * An Arabic film with Arabic sound gets nothing: there is nothing to tell the viewer.
 * The original TITLE is not used: Arabic films often carry their international title there
 * (Papicha, L'Insulte), which marked 7 Arabic films as dubbed in the first real sync.
 */
export function language(file: { audio: MediaStream[]; subs: MediaStream[]; path: string | null }, originalLanguage: string | null | undefined): {
  lang: Lang | null;
  source: 'tracks' | 'filename' | null;
} {
  const arAudio = file.audio.filter(isArabic);
  const otherAudio = file.audio.filter((a) => !isArabic(a) && a.Language && !/^und/i.test(a.Language));
  if (arAudio.length && (otherAudio.length || foreignOriginal(originalLanguage))) return { lang: 'dubbed', source: 'tracks' };
  if (!arAudio.length && file.subs.some(isArabic)) return { lang: 'subbed', source: 'tracks' };
  const words = ` ${normalize(file.path)} `;
  if (DUB_WORDS.test(words)) return { lang: 'dubbed', source: 'filename' };
  if (SUB_WORDS.test(words)) return { lang: 'subbed', source: 'filename' };
  return { lang: null, source: null };
}

export interface AudioTrack {
  index: number;
  codec: string | null;
  channels: number | null;
  lang: string | null;
  title: string | null;
  default: boolean;
}
export interface SubtitleTrack {
  index: number;
  codec: string | null;
  lang: string | null;
  title: string | null;
  text: boolean;
  external: boolean;
  forced: boolean;
  default: boolean;
}

/** A media_files row, without the ids that only the database knows. */
export interface FileRow {
  jf_source_id: string;
  jf_item_id: string;
  version_index: number;
  file_name: string;
  nas_path: string | null;
  container: string | null;
  size: number | null;
  bitrate: number | null;
  duration_s: number | null;
  video_codec: string | null;
  video_profile: string | null;
  width: number | null;
  height: number | null;
  bit_depth: number | null;
  video_range: string | null;
  interlaced: number;
  audio_tracks: string;
  subtitle_tracks: string;
  streams_known: number;
  quality: Quality | null;
  compat: Compat;
  /** For the title's language badge; not a column. */
  lang: { lang: Lang | null; source: 'tracks' | 'filename' | null };
}

/** The playable files of a movie, episode, video or audio item. */
export function fileRows(item: BaseItemDto, originalLanguage: string | null | undefined): FileRow[] {
  const itemId = id(item.Id);
  if (!itemId) return [];
  const out: FileRow[] = [];
  (item.MediaSources ?? []).forEach((src, i) => {
    const sourceId = id(src.Id) ?? (i === 0 ? itemId : null);
    if (!sourceId) return;
    const streams = src.MediaStreams ?? item.MediaStreams ?? [];
    const video = streams.find((s) => s.Type === 'Video');
    const audio = streams.filter((s) => s.Type === 'Audio');
    const subs = streams.filter((s) => s.Type === 'Subtitle');
    const defAudio = audio.find((a) => a.Index === src.DefaultAudioStreamIndex) ?? audio.find((a) => a.IsDefault) ?? audio[0];
    const known = streams.length > 0;
    const c = container(src);
    const path = src.Path ?? item.Path ?? null;
    out.push({
      jf_source_id: sourceId,
      jf_item_id: itemId,
      version_index: i,
      file_name: fileName(path) || (item.Name ?? ''),
      nas_path: path,
      container: c,
      size: src.Size ?? null,
      bitrate: src.Bitrate ?? null,
      duration_s: seconds(src.RunTimeTicks ?? item.RunTimeTicks),
      video_codec: video?.Codec?.toLowerCase() ?? null,
      video_profile: video?.Profile ?? null,
      width: video?.Width ?? null,
      height: video?.Height ?? null,
      bit_depth: video?.BitDepth ?? null,
      video_range: video?.VideoRange ?? null,
      interlaced: bool(video?.IsInterlaced),
      audio_tracks: JSON.stringify(
        audio.map<AudioTrack>((a) => ({
          index: a.Index ?? -1,
          codec: a.Codec?.toLowerCase() ?? null,
          channels: a.Channels ?? null,
          lang: a.Language ?? null,
          title: a.Title ?? null,
          default: a === defAudio,
        })),
      ),
      subtitle_tracks: JSON.stringify(
        subs.map<SubtitleTrack>((s) => ({
          index: s.Index ?? -1,
          codec: s.Codec?.toLowerCase() ?? null,
          lang: s.Language ?? null,
          title: s.Title ?? null,
          text: s.IsTextSubtitleStream ?? false,
          external: s.IsExternal ?? false,
          forced: s.IsForced ?? false,
          default: s.IsDefault ?? false,
        })),
      ),
      streams_known: bool(known),
      quality: quality(video?.Width),
      compat: compat(c, video, defAudio, known),
      lang: language({ audio, subs, path }, originalLanguage),
    });
  });
  return out;
}

/** A titles row, without section_id, seen_run and the counts the sync fills in. */
export interface TitleRow {
  jf_id: string;
  kind: TitleKind;
  name: string;
  original_title: string | null;
  sort_name: string;
  year: number | null;
  overview: string | null;
  rating: number | null;
  official_rating: string | null;
  runtime_s: number | null;
  album: string | null;
  artist: string | null;
  poster_tag: string | null;
  backdrop_tag: string | null;
  poster_ratio: number | null;
  added_at: number;
  premiere_date: string | null;
  search_text: string;
  jf_etag: string | null;
  genres: string[];
}

export function titleRow(item: BaseItemDto, now: number): TitleRow | null {
  const jfId = id(item.Id);
  const kind = titleKind(item.Type);
  if (!jfId || !kind) return null;
  const name = (item.Name ?? '').trim() || fileName(item.Path) || jfId;
  const artist = item.AlbumArtist ?? item.Artists?.[0] ?? null;
  const added = kind === 'series' ? (unixTime(item.DateLastMediaAdded) ?? unixTime(item.DateCreated)) : unixTime(item.DateCreated);
  return {
    jf_id: jfId,
    kind,
    name,
    original_title: item.OriginalTitle && item.OriginalTitle !== name ? item.OriginalTitle : null,
    sort_name: (item.SortName ?? '').trim() || normalize(name),
    year: item.ProductionYear ?? null,
    overview: item.Overview ?? null,
    rating: typeof item.CommunityRating === 'number' ? Math.round(item.CommunityRating * 10) / 10 : null,
    official_rating: item.OfficialRating ?? null,
    runtime_s: kind === 'series' ? null : seconds(item.RunTimeTicks),
    album: kind === 'audio' ? (item.Album ?? null) : null,
    artist: kind === 'audio' ? artist : null,
    poster_tag: item.ImageTags?.Primary ?? null,
    backdrop_tag: item.BackdropImageTags?.[0] ?? null,
    poster_ratio: item.PrimaryImageAspectRatio ?? null,
    added_at: added ?? now,
    premiere_date: item.PremiereDate ? item.PremiereDate.slice(0, 10) : null,
    search_text: searchText(name, item.OriginalTitle, item.ProductionYear, kind === 'audio' ? artist : null, kind === 'audio' ? item.Album : null),
    jf_etag: item.Etag ?? null,
    genres: [...new Set((item.Genres ?? []).map((g) => g.trim()).filter(Boolean))],
  };
}

/** Arabic labels written the first time a genre appears; editable in /admin later. */
export const GENRE_LABELS: Record<string, string> = {
  action: 'أكشن', adventure: 'مغامرة', animation: 'رسوم متحركة', comedy: 'كوميدي', crime: 'جريمة',
  documentary: 'وثائقي', drama: 'دراما', family: 'عائلي', fantasy: 'خيال', history: 'تاريخي', horror: 'رعب',
  music: 'موسيقي', mystery: 'غموض', romance: 'رومانسي', 'science fiction': 'خيال علمي', thriller: 'إثارة',
  war: 'حرب', western: 'غربي', 'tv movie': 'فيلم تلفزيوني', kids: 'أطفال', reality: 'واقعي',
};
