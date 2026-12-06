// T024 — The parts of the Jellyfin 12.4 API the portal reads, as TypeScript types.
//
// Names are exactly those of specs/001-sa7-portal/contracts/jellyfin-openapi.json (schemas
// BaseItemDto, MediaSourceInfo, MediaStream, ...). Only fields the portal uses are listed, and every
// one is optional: Jellyfin leaves out what it does not know. tests/contract/jellyfin-contract.test.ts
// fails if a name here is not in the contract.

export type ItemKind = 'Movie' | 'Series' | 'Season' | 'Episode' | 'Video' | 'MusicVideo' | 'Audio' | 'CollectionFolder' | 'Folder';

export interface MediaStream {
  Type?: 'Video' | 'Audio' | 'Subtitle' | 'EmbeddedImage' | 'Data' | 'Lyric';
  Index?: number;
  Codec?: string | null;
  Profile?: string | null;
  Language?: string | null;
  Title?: string | null;
  DisplayTitle?: string | null;
  Channels?: number | null;
  BitRate?: number | null;
  BitDepth?: number | null;
  Width?: number | null;
  Height?: number | null;
  VideoRange?: string | null;
  IsInterlaced?: boolean;
  IsDefault?: boolean;
  IsForced?: boolean;
  IsExternal?: boolean;
  IsTextSubtitleStream?: boolean;
}

export interface MediaSourceInfo {
  Id?: string | null;
  Path?: string | null;
  Protocol?: string;
  Container?: string | null;
  Size?: number | null;
  Bitrate?: number | null;
  RunTimeTicks?: number | null;
  MediaStreams?: MediaStream[] | null;
  DefaultAudioStreamIndex?: number | null;
  DefaultSubtitleStreamIndex?: number | null;
  SupportsDirectPlay?: boolean;
  SupportsDirectStream?: boolean;
  SupportsTranscoding?: boolean;
  TranscodingUrl?: string | null;
  TranscodingSubProtocol?: string;
  TranscodingContainer?: string | null;
}

export interface BaseItemDto {
  Id?: string;
  Name?: string | null;
  OriginalTitle?: string | null;
  /** ISO 639 code from the metadata provider ("ar", "en"...), when known. Shown by jf-check only:
   *  it follows the production country or the metadata match, not the sound in the file. */
  OriginalLanguage?: string | null;
  SortName?: string | null;
  Type?: ItemKind | string;
  CollectionType?: string | null;
  Etag?: string | null;
  Path?: string | null;
  Overview?: string | null;
  ProductionYear?: number | null;
  PremiereDate?: string | null;
  DateCreated?: string | null;
  DateLastMediaAdded?: string | null;
  CommunityRating?: number | null;
  OfficialRating?: string | null;
  RunTimeTicks?: number | null;
  Genres?: string[] | null;
  Album?: string | null;
  AlbumArtist?: string | null;
  Artists?: string[] | null;
  SeriesId?: string | null;
  SeasonId?: string | null;
  ParentId?: string | null;
  IndexNumber?: number | null;
  IndexNumberEnd?: number | null;
  ParentIndexNumber?: number | null;
  ChildCount?: number | null;
  /** Ids at the internet sources ('Tmdb', 'Imdb', …); asked for with the field ProviderIds. */
  ProviderIds?: Record<string, string> | null;
  ImageTags?: Record<string, string> | null;
  BackdropImageTags?: string[] | null;
  PrimaryImageAspectRatio?: number | null;
  MediaSources?: MediaSourceInfo[] | null;
  MediaStreams?: MediaStream[] | null;
}

export interface ItemsResult {
  Items?: BaseItemDto[] | null;
  TotalRecordCount?: number;
  StartIndex?: number;
}

export interface PlaybackInfoResponse {
  MediaSources?: MediaSourceInfo[] | null;
  PlaySessionId?: string | null;
  ErrorCode?: string | null;
}

export interface PublicSystemInfo {
  ServerName?: string | null;
  Version?: string | null;
  ProductName?: string | null;
  Id?: string | null;
  StartupWizardCompleted?: boolean | null;
}

/** GET /Library/VirtualFolders: one library, and the progress of a refresh started on it. */
export interface VirtualFolderInfo {
  Name?: string | null;
  ItemId?: string | null;
  CollectionType?: string | null;
  /** The folders of the library, as they were given to Jellyfin (decision ق-02 reads them). */
  Locations?: string[] | null;
  /** 0-100 while a refresh of this library runs. */
  RefreshProgress?: number | null;
  RefreshStatus?: 'Idle' | 'Active' | string | null;
}

export interface TaskInfo {
  Name?: string | null;
  Key?: string | null;
  State?: 'Idle' | 'Cancelling' | 'Running';
  CurrentProgressPercentage?: number | null;
  LastExecutionResult?: { EndTimeUtc?: string; Status?: string; ErrorMessage?: string | null } | null;
}

/** One answer of POST /Items/RemoteSearch/{Series|Movie} (MediaBrowser.Model.Providers.RemoteSearchResult); decision ق-07. */
export interface RemoteSearchResult {
  Name?: string | null;
  ProviderIds?: Record<string, string> | null;
  ProductionYear?: number | null;
  PremiereDate?: string | null;
  ImageUrl?: string | null;
  SearchProviderName?: string | null;
  Overview?: string | null;
}
