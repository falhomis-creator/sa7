// The portal's options for every Jellyfin library (jf-configure.mjs applies them, jf-libraries.mjs
// creates new libraries with them): no trickplay or chapter images (heavy daily work on an 80 TB
// NAS, not used by the portal), no real-time folder watching (unreliable on network shares),
// nothing written to the NAS, Arabic metadata first.

export const LIBRARY_OPTIONS = {
  Enabled: true,
  EnableTrickplayImageExtraction: false,
  ExtractTrickplayImagesDuringLibraryScan: false,
  SaveTrickplayWithMedia: false,
  EnableChapterImageExtraction: false,
  ExtractChapterImagesDuringLibraryScan: false,
  EnableRealtimeMonitor: false,
  EnableLUFSScan: false,
  SaveLocalMetadata: false,
  SaveSubtitlesWithMedia: false,
  SaveLyricsWithMedia: false,
  MetadataSavers: [],
  EnableInternetProviders: true,
  PreferredMetadataLanguage: 'ar',
  AllowEmbeddedSubtitles: 'AllowAll',
};
