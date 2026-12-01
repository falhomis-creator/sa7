// The portal's options for every Jellyfin library (jf-configure.mjs applies them, jf-libraries.mjs
// creates new libraries with them): no trickplay or chapter images (heavy daily work on an 80 TB
// NAS, not used by the portal), no real-time folder watching (unreliable on network shares),
// nothing written to the NAS, Arabic metadata first. Series libraries: a series in two folders stays
// two series (T058d): merged, Jellyfin shows the portal account one of them with the files of both,
// and the portal (which takes only the files under a series' own folder) lost the other folder.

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
  EnableAutomaticSeriesGrouping: false,
};
