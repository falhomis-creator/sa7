// What deploy/verify/us4.mjs (T083) needs to know of an HLS playlist. Pure functions, checked in
// backend/tests/unit/hls-playlist.test.ts (deploy.ps1 runs those tests).

/** What nginx serves under /live/ (sa7-dynamic-live.conf): letters, digits, "_" and "-", then .m3u8 or .ts. */
export const SERVED = /^\/live\/[A-Za-z0-9_-]+\.(m3u8|ts)$/;

/**
 * A playlist as text ->
 *   valid     it starts with #EXTM3U
 *   master    it lists other playlists (qualities), in variants
 *   sequence  #EXT-X-MEDIA-SEQUENCE (null without the tag)
 *   target    #EXT-X-TARGETDURATION in seconds (null without the tag)
 *   ended     #EXT-X-ENDLIST: not a live channel any more
 *   segments  [{ uri, duration }] in the order of the file, the newest last
 */
export function parsePlaylist(text) {
  // trim() also takes a byte-order mark off the first line
  const lines = String(text ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const out = { valid: lines[0] === '#EXTM3U', master: false, variants: [], sequence: null, target: null, ended: false, segments: [] };
  if (!out.valid) return out;
  let duration = null;
  const whole = (s) => (/^\d{1,15}$/.test(s.trim()) ? Number(s.trim()) : null);
  for (const l of lines.slice(1)) {
    if (l.startsWith('#EXT-X-STREAM-INF')) out.master = true;
    else if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) out.sequence = whole(l.slice('#EXT-X-MEDIA-SEQUENCE:'.length));
    else if (l.startsWith('#EXT-X-TARGETDURATION:')) out.target = whole(l.slice('#EXT-X-TARGETDURATION:'.length));
    else if (l === '#EXT-X-ENDLIST') out.ended = true;
    else if (l.startsWith('#EXTINF:')) {
      const d = Number.parseFloat(l.slice('#EXTINF:'.length));
      duration = Number.isFinite(d) && d >= 0 ? d : null;
    } else if (l.startsWith('#')) continue;
    else if (out.master) out.variants.push(l);
    else {
      out.segments.push({ uri: l, duration });
      duration = null;
    }
  }
  return out;
}

/**
 * Where a name written in a playlist leads, seen from the playlist's own address on the portal
 * (/live/x.m3u8): its path, whether it stays on the portal, and whether nginx serves that path.
 */
export function resolveUri(playlistPath, uri) {
  const u = new URL(uri, `http://portal.invalid${playlistPath}`);
  const here = u.host === 'portal.invalid';
  return { path: u.pathname, here, served: here && SERVED.test(u.pathname) };
}

/** The segments a viewer has not taken yet: only the newest for one who just arrived, then every new one. */
export function newSegments(segments, lastUri) {
  if (!segments.length) return [];
  const at = lastUri === null ? -1 : segments.findIndex((s) => s.uri === lastUri);
  // not in the list any more (a long pause): start again from the newest, as a player does
  return at < 0 ? segments.slice(-1) : segments.slice(at + 1);
}
