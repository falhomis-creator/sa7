// T044 — The badges on a poster and the details of each file (FR-1001 to FR-1003, FR-108;
// contract 2: TitleCard.badges, FileInfo, EpisodeInfo; data-model.md "titles").
//
// Most of it is computed by the sync and stored (quality, compat, the language found in the file);
// what is decided here, at request time, is what the subscriber sees:
//   quality   titles.quality (best version of a film; most common among a series' episodes)
//   lang      the owner's correction -> the section's default -> what the file says;
//             "none" at any level means no badge and stops the search (FR-1002)
//   isNew     added within badges.new_days (14); a series counts its newest episode
//   needsVlc  compat = vlc only: hevc ("device") plays on the iPhone, and unknown is not known

import type { Db } from '../db/db.js';
import type { AudioTrack, Compat, Lang, Quality, SubtitleTrack } from '../jellyfin/mapping.js';
import { trackLabel } from '../playback/labels.js';
import { isHighBitrate, type RateSettings } from '../playback/rate.js';
import { isIntIn, readSetting } from '../settings/read.js';

export interface Badges {
  quality: Quality | null;
  lang: Lang | null;
  isNew: boolean;
  needsVlc: boolean;
}

/** The columns badges() reads, for the SELECTs of T045: titles t, sections s, title_overrides o (LEFT JOIN). */
export const BADGE_COLUMNS = 't.quality, t.lang_derived, t.compat, t.added_at, o.lang_badge AS override_lang, s.lang_badge AS section_lang';

export interface BadgeRow {
  quality: string | null;
  lang_derived: string | null;
  compat: string;
  added_at: number;
  /** title_overrides.lang_badge: subbed | dubbed | none | null (no correction). */
  override_lang: string | null;
  /** sections.lang_badge: subbed | dubbed | none | null (decided by the file). */
  section_lang: string | null;
}

const QUALITIES: ReadonlySet<string> = new Set<Quality>(['4K', '1080p', '720p', 'SD']);
const asQuality = (q: string | null): Quality | null => (q !== null && QUALITIES.has(q) ? (q as Quality) : null);
const asLang = (v: string | null): Lang | null => (v === 'subbed' || v === 'dubbed' ? v : null);

/** FR-1002, in its order. "none" ends the search with no badge; null passes to the next level. */
export function languageBadge(override: string | null, section: string | null, derived: string | null): Lang | null {
  for (const level of [override, section]) {
    if (level === 'none') return null;
    const l = asLang(level);
    if (l) return l;
  }
  return asLang(derived);
}

export function badges(row: BadgeRow, nowS: number, newDays: number): Badges {
  return {
    quality: asQuality(row.quality),
    lang: languageBadge(row.override_lang, row.section_lang, row.lang_derived),
    isNew: nowS - row.added_at < newDays * 86_400 && row.added_at <= nowS + 300,
    needsVlc: row.compat === 'vlc',
  };
}

/** badges.new_days (1-90, default 14; data-model.md). */
export function readNewDays(db: Db): number {
  return readSetting(db, 'badges.new_days', 14, isIntIn(1, 90));
}

// ---- One file (contract 2, FileInfo) ----

export interface FileInfo {
  sourceId: string;
  quality: Quality | null;
  container: string | null;
  sizeBytes: number | null;
  durationS: number | null;
  compat: Compat;
  highBitrate: boolean;
  audio: { index: number; lang: string | null; label: string }[];
  subtitles: { index: number; lang: string | null; label: string; text: boolean }[];
}

/** The media_files columns fileInfo() reads. Never the path or the file name (contract 2). */
export const FILE_INFO_COLUMNS = 'jf_source_id, quality, container, size, duration_s, compat, bitrate, audio_tracks, subtitle_tracks';

export interface FileInfoRow {
  jf_source_id: string;
  quality: string | null;
  container: string | null;
  size: number | null;
  duration_s: number | null;
  compat: string;
  bitrate: number | null;
  audio_tracks: string;
  subtitle_tracks: string;
}

const COMPATS: ReadonlySet<string> = new Set<Compat>(['web', 'remux', 'device', 'vlc', 'unknown']);
const asCompat = (c: string): Compat => (COMPATS.has(c) ? (c as Compat) : 'unknown');

function list<T>(json: string): T[] {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

export function fileInfo(row: FileInfoRow, rate: RateSettings): FileInfo {
  return {
    sourceId: row.jf_source_id,
    quality: asQuality(row.quality),
    container: row.container,
    sizeBytes: row.size,
    durationS: row.duration_s,
    compat: asCompat(row.compat),
    highBitrate: isHighBitrate(row.bitrate, rate),
    audio: list<AudioTrack>(row.audio_tracks)
      .filter((t) => Number.isInteger(t?.index))
      .map((t) => ({ index: t.index, lang: t.lang ?? null, label: trackLabel(t.lang ?? null, t.title ?? null, t.index) })),
    subtitles: list<SubtitleTrack>(row.subtitle_tracks)
      .filter((s) => Number.isInteger(s?.index))
      .map((s) => ({ index: s.index, lang: s.lang ?? null, label: trackLabel(s.lang ?? null, s.title ?? null, s.index), text: s.text === true })),
  };
}

/** EpisodeInfo's per-file fields: the first version of the episode (contract 2). */
export function episodeFileBadges(row: { quality: string | null; compat: string; bitrate: number | null } | undefined, rate: RateSettings): {
  quality: Quality | null;
  compat: Compat;
  highBitrate: boolean;
} {
  if (!row) return { quality: null, compat: 'unknown', highBitrate: false };
  return { quality: asQuality(row.quality), compat: asCompat(row.compat), highBitrate: isHighBitrate(row.bitrate, rate) };
}
