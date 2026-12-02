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

// ---------------------------------------------------------------- per kind (batches 10 to 12)
//
// Clip and audio libraries (homevideos, music) take nothing from the internet, and no picture is
// cut out of the video:
//   - their titles are the file and folder names (T058a); an internet match can only be wrong
//     (a Quran reciter matched to a band, a comedy clip to a film);
//   - for a video without a picture Jellyfin runs ffmpeg on the file to cut one ("Screen Grabber"),
//     waiting up to 10 seconds for each file that fails (seen in the scan of batch 2). On tens of
//     thousands of clips that is most of the scan.
// What stays: art already inside the file (the cover of an mp3), which costs nothing extra.
// Film and series libraries are left exactly as they are (owner decision 2026-12-02).
//
// How: LibraryOptions.TypeOptions, one entry for each item type of the library, with the lists of
// fetchers that are on. The types and the fetcher names come from Jellyfin itself
// (GET /Libraries/AvailableOptions), nothing is written from memory except the pattern below; if no
// name matches it, the library simply gets no pictures, which is the safe side.

/** Library kinds that work from the files alone. */
export const LOCAL_ONLY_KINDS = ['homevideos', 'music'];
/** Image sources kept for them: art that is already inside the file. Never the screen grabber. */
export const KEPT_IMAGE_FETCHER = /^(embedded image extractor|image extractor)$/i;

export const isLocalOnly = (kind) => LOCAL_ONLY_KINDS.includes(kind);

const names = (list) => (list ?? []).map((f) => (typeof f === 'string' ? f : f?.Name)).filter(Boolean);

/**
 * The TypeOptions wanted for a library of this kind, or null when the kind is left alone.
 * available: TypeOptions of GET /Libraries/AvailableOptions?libraryContentType=<kind>.
 * current: the library's TypeOptions now; what they hold besides the two lists is kept.
 */
export function typeOptionsFor(kind, available, current = []) {
  if (!isLocalOnly(kind)) return null;
  return (available ?? []).filter((t) => t?.Type).map((t) => {
    const cur = (current ?? []).find((c) => c.Type === t.Type) ?? {};
    const images = names(t.ImageFetchers).filter((n) => KEPT_IMAGE_FETCHER.test(n));
    return { ...cur, Type: t.Type, MetadataFetchers: [], MetadataFetcherOrder: [], ImageFetchers: images, ImageFetcherOrder: images };
  });
}

/** The whole LibraryOptions to send for a library of this kind (current options kept where the portal has no say). */
export function optionsFor(kind, available, current = {}) {
  const o = { ...(current ?? {}), ...LIBRARY_OPTIONS };
  const wanted = typeOptionsFor(kind, available, current?.TypeOptions);
  if (wanted) {
    o.EnableInternetProviders = false;
    o.TypeOptions = [...wanted, ...(current?.TypeOptions ?? []).filter((c) => !wanted.some((w) => w.Type === c.Type))];
  }
  return o;
}

const same = (a, b) => JSON.stringify([...names(a)].sort()) === JSON.stringify([...names(b)].sort());

/** What in `current` is not as `wanted` (from optionsFor): option names, and "TypeOptions <type>" entries. Empty = as wanted. */
export function optionsDiff(kind, current, wanted) {
  const cur = current ?? {};
  const diff = Object.keys(LIBRARY_OPTIONS).filter((k) => JSON.stringify(cur[k]) !== JSON.stringify(wanted[k]));
  if (isLocalOnly(kind)) {
    for (const w of wanted.TypeOptions ?? []) {
      // only the types this kind owns are compared; the caller's other entries were carried over
      const c = (cur.TypeOptions ?? []).find((x) => x.Type === w.Type);
      if (!c || !same(c.MetadataFetchers, w.MetadataFetchers) || !same(c.ImageFetchers, w.ImageFetchers)) diff.push(`TypeOptions ${w.Type}`);
    }
  }
  return diff;
}

/** A line for the report: what a library of this kind takes its data and pictures from. */
export function describeSources(kind, wanted) {
  if (!isLocalOnly(kind)) return 'internet data and pictures as before';
  const types = wanted.TypeOptions ?? [];
  if (!types.length) return 'NO item types learned from Jellyfin: nothing could be switched off';
  const kept = [...new Set(types.flatMap((t) => t.ImageFetchers))];
  return `files only: no internet data, no picture cut from the video (${types.map((t) => t.Type).join(', ')}); pictures from ${kept.length ? kept.join(', ') : 'nowhere'}`;
}
