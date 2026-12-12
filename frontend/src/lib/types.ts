// Shapes from specs/001-sa7-portal/contracts/portal-api.md. Only what the front end reads;
// field names exactly as in the contract. Added to as each user story is built.

export type ErrorCode =
  | 'BAD_REQUEST' | 'VALIDATION' | 'NOT_FOUND' | 'FILE_MISSING' | 'CONFLICT' | 'RATE_LIMITED' | 'UNAUTHORIZED'
  | 'BAD_CREDENTIALS' | 'LOCKED' | 'FORBIDDEN' | 'NGINX_REJECTED' | 'MAINTENANCE' | 'JELLYFIN_DOWN' | 'NAS_DOWN' | 'INTERNAL';

/** §1.3 */
export interface ErrorBody {
  error: { code: ErrorCode; message: string; details: unknown };
}

/** §3.1 (as seen by a subscriber) */
export interface Health {
  status: 'ok' | 'degraded' | 'down';
  build: string;
  time: string;
}

/** §2 TitleCard.badges (FR-1001 to FR-1003) */
export interface Badges {
  quality: '4K' | '1080p' | '720p' | 'SD' | null;
  lang: 'subbed' | 'dubbed' | null;
  isNew: boolean;
  needsVlc: boolean;
}

/** §2 TitleCard */
export interface TitleCard {
  id: string;
  kind: 'movie' | 'series' | 'video' | 'audio';
  name: string;
  /** The year the title began. */
  year: number | null;
  /**
   * ق-08: the newest year it has something of: later than year for a series with a later part.
   * Left out by a card kept on the phone before this was added.
   */
  latestYear?: number | null;
  rating: number | null;
  sectionId: number;
  posterTag: string | null;
  badges: Badges;
  seasonCount: number | null;
  episodeCount: number | null;
}

/** §3.2, §3.3: a section as rows and pages show it */
export interface SectionRef {
  id: number;
  name: string;
  kind: 'movies' | 'series' | 'clips' | 'audio';
}

/** §3.3 GET /api/sections: visible tabs that have a section, and every active section with its count. */
export interface BrowseTab {
  id: number;
  name: string;
  icon: string | null;
  sectionIds: number[];
}
export interface BrowseSection {
  id: number;
  name: string;
  icon: string | null;
  kind: SectionRef['kind'];
  tabId: number | null;
  itemCount: number;
}
export interface SectionsResponse {
  tabs: BrowseTab[];
  sections: BrowseSection[];
}

/** T119: what a section can be narrowed to (GET /api/sections/{id}/filters). */
export interface SectionFilters {
  genres: { id: number; label: string; count: number }[];
  years: { year: number; count: number }[];
  /** ق-08: a series counts under each of its years, so a decade's count comes ready: each title once. */
  decades?: { from: number; count: number }[];
}
/** T119: the narrowing chosen, as the items and filters requests take it. */
export interface SectionChoice {
  genre?: number;
  yearFrom?: number;
  yearTo?: number;
  /** T139 (ق-15.9): the folder open, when the section is browsed by folders. */
  f?: number;
}

/** T139 (ق-15, contract 3.4): one level of a section's folders. */
export interface FolderTile {
  id: number;
  name: string;
  count: number;
  year: boolean;
  poster: { titleId: string; posterTag: string | null } | null;
}
export interface SectionFolders {
  browse: boolean;
  folder: { id: number; name: string } | null;
  crumbs: { id: number; name: string }[];
  folders: FolderTile[];
}

/** §1.1 */
export interface Page<T> {
  items: T[];
  total: number;
  nextOffset: number | null;
}

/** §3.12 GET /api/trending (T105): the most watched works of the last 24 hours, in order; empty under the minimum. */
export interface TrendingResponse {
  items: (TitleCard & { devices: number })[];
}

/** §3.12 GET /api/suggest/options (T107). */
export interface SuggestOptions {
  total: number;
  genres: { id: number; label: string; count: number }[];
  sections: { id: number; name: string; count: number }[];
}
/** §3.12 GET /api/suggest (T107): why it was offered, and the owner's line for a pick. */
export interface SuggestItem extends TitleCard {
  because: 'pick' | 'trending' | 'rating';
  note: string | null;
}
export interface SuggestResponse {
  item: SuggestItem | null;
  poolSize: number;
}

/** §3.2 GET /api/home. announcements (US7), matches (US8) and trending (US9) stay empty: each has its own route. */
export interface HomeResponse {
  announcements: unknown[];
  matches: unknown | null;
  trending: unknown | null;
  suggestEnabled: boolean;
  /** T113: the tabs, for the way into browsing (absent from a backend older than T113). */
  tabs?: BrowseTab[];
  rows: { section: SectionRef; items: TitleCard[] }[];
}

/** §4 GET /api/live/channels (T079-T081). status is the checker's word, one look a minute (T080). */
export type ChannelStatus = 'ok' | 'stalled' | 'missing' | 'unknown';
export interface LiveChannel {
  id: number;
  name: string;
  groupId: number | null;
  /** /live-logos/<file>?v=... or null. */
  logo: string | null;
  /** /live/<file>.m3u8 through nginx, or a full address elsewhere. */
  url: string;
  status: ChannelStatus;
}
export interface LiveResponse {
  groups: { id: number; name: string }[];
  channels: LiveChannel[];
}

/** §3.4 GET /api/sections/{id}/items */
export type SectionSort = 'added' | 'name' | 'year' | 'rating';
export interface SectionPage extends Page<TitleCard> {
  /** T113: tab is the tab it is in, for the way back (absent from a backend older than T113). */
  section: SectionRef & { icon: string | null; tab?: { id: number; name: string; sectionCount: number } | null };
  /** T139: the folder the page is narrowed to, or null (absent from a backend older than T139). */
  folderId?: number | null;
}

/** §2 Caps: what this browser can play, sent with every POST /api/play (player/capabilities.ts). */
export interface Caps {
  containers: string[];
  video: string[];
  audio: string[];
  hls: 'native' | 'mse' | 'none';
  device: 'android' | 'ios' | 'desktop' | 'other';
}

/** §3.9 POST /api/play/{id} */
export interface PlayRequest {
  sourceId: string | null;
  caps: Caps;
  prefer: 'auto' | 'external';
  /** null = the file's default track. */
  audioIndex: number | null;
  /** -1 = none; null = automatic. */
  subtitleIndex: number | null;
  startS: number;
}
export type PlayReason =
  | 'direct' | 'container' | 'audio_codec' | 'video_codec' | 'bit_depth' | 'image_subtitles' | 'remux_cap'
  | 'remux_disabled' | 'prefer_external' | 'unknown_streams' | 'no_hls' | 'audio_track';
export interface PlayAudio {
  index: number;
  lang: string | null;
  label: string;
  selected: boolean;
}
export interface PlaySubtitle {
  index: number;
  lang: string | null;
  label: string;
  default: boolean;
  /** false = an image subtitle: VLC only, and vtt/srt are null. */
  text: boolean;
  vtt: string | null;
  srt: string | null;
}
export interface PlayResponse {
  playId: string;
  route: 'a' | 'b' | 'c';
  reasons: PlayReason[];
  item: { id: string; titleId: string; name: string; durationS: number | null; startS: number };
  stream: { type: 'file' | 'hls'; url: string; mime: string };
  audio: PlayAudio[];
  subtitles: PlaySubtitle[];
  external: { url: string; android: string; ios: string; subtitle: string | null };
  /** T088: for an episode, the same links to the rest of its season as one list (absent from a backend older than T088). */
  playlist?: { url: string; android: string; ios: string; subtitle: string | null } | null;
  next: { id: string; name: string } | null;
  warnings: 'high_bitrate'[];
  expiresAt: string;
  /** Seconds the stream's permission lasts from the answer (absent from a backend older than T085). */
  expiresInS?: number;
}

/** GET /api/vlc (T055): the VLC files for Android on the server, the one to offer first in the top-level fields. */
export interface VlcFile {
  abi: 'arm64-v8a' | 'armeabi-v7a' | 'x86_64' | 'x86' | null;
  version: string | null;
  sizeBytes: number;
  url: string;
}
export interface VlcAnswer {
  available: boolean;
  version: string | null;
  sizeBytes: number | null;
  url: string | null;
  files: VlcFile[];
}

/** §3.8 GET /api/search: `q` is the text as the backend searched it (normalised). */
export interface SearchResponse {
  q: string;
  items: TitleCard[];
  total: number;
  tookMs: number;
}

/** §2 FileInfo */
export interface FileInfo {
  sourceId: string;
  quality: Badges['quality'];
  container: string | null;
  sizeBytes: number | null;
  durationS: number | null;
  compat: 'web' | 'remux' | 'device' | 'vlc' | 'unknown';
  highBitrate: boolean;
  audio: { index: number; lang: string | null; label: string }[];
  subtitles: { index: number; lang: string | null; label: string; text: boolean }[];
}

/** §2 SeasonInfo */
export interface SeasonInfo {
  id: string;
  name: string;
  number: number | null;
  episodeCount: number;
  posterTag: string | null;
}

/** §2 EpisodeInfo */
export interface EpisodeInfo {
  id: string;
  titleId: string;
  seasonId: string;
  seasonNumber: number | null;
  number: number | null;
  numberEnd: number | null;
  name: string;
  overview: string | null;
  runtimeS: number | null;
  imageTag: string | null;
  quality: Badges['quality'];
  compat: FileInfo['compat'];
  highBitrate: boolean;
  /** T109: the "تحميل" button of this episode. false says nothing about why. */
  download: boolean;
}

/** §2 TitleDetail (GET /api/titles/{id}, §3.5) */
export interface TitleDetail extends TitleCard {
  originalTitle: string | null;
  overview: string | null;
  genres: { id: number; label: string }[];
  runtimeS: number | null;
  officialRating: string | null;
  premiereDate: string | null;
  backdropTag: string | null;
  section: { id: number; name: string };
  files: FileInfo[];
  seasons: SeasonInfo[];
  album: string | null;
  artist: string | null;
  /** T109: the "تحميل" button of a film, a clip or an audio file; always false for a series. */
  download: boolean;
}

/** §3.12 POST /api/download/{id} */
export interface DownloadLink {
  /** "/dl/<grant>/<name>": opening it starts the download. */
  url: string;
  /** The title with the file's extension: the name it is saved under. */
  name: string;
  sizeBytes: number | null;
  expiresInS: number;
}

/** §3.7 GET /api/seasons/{id}/episodes */
export interface SeasonEpisodes {
  season: SeasonInfo;
  titleId: string;
  items: EpisodeInfo[];
}

