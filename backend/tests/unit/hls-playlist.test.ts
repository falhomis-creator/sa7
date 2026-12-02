// What the server check of the live channels (deploy/verify/us4.mjs, T083) understands of a
// playlist. The tool itself runs on the server only; its reading is checked here, because
// deploy.ps1 runs these tests.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

interface Segment {
  uri: string;
  duration: number | null;
}
interface Playlist {
  valid: boolean;
  master: boolean;
  variants: string[];
  sequence: number | null;
  target: number | null;
  ended: boolean;
  segments: Segment[];
}
interface Lib {
  SERVED: RegExp;
  parsePlaylist(text: unknown): Playlist;
  resolveUri(playlistPath: string, uri: string): { path: string; here: boolean; served: boolean };
  newSegments(segments: Segment[], lastUri: string | null): Segment[];
}
const lib = (await import(pathToFileURL(path.resolve(import.meta.dirname, '../../../deploy/verify/lib/hls-playlist.mjs')).href)) as Lib;
const { parsePlaylist, resolveUri, newSegments } = lib;

const LIVE = ['#EXTM3U', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:4', '#EXT-X-MEDIA-SEQUENCE:812', '#EXTINF:4.000,', 'live1_812.ts', '#EXTINF:3.960,', 'live1_813.ts', '#EXTINF:4.000,', 'live1_814.ts', ''];

describe('parsePlaylist', () => {
  it('a live playlist: sequence, segment length, segments in order with their lengths', () => {
    expect(parsePlaylist(LIVE.join('\n'))).toEqual({
      valid: true, master: false, variants: [], sequence: 812, target: 4, ended: false,
      segments: [{ uri: 'live1_812.ts', duration: 4 }, { uri: 'live1_813.ts', duration: 3.96 }, { uri: 'live1_814.ts', duration: 4 }],
    });
  });

  it('Windows line ends, a byte-order mark and spaces change nothing', () => {
    const text = String.fromCharCode(0xfeff) + LIVE.map((l) => `  ${l} `).join('\r\n');
    expect(parsePlaylist(text)).toEqual(parsePlaylist(LIVE.join('\n')));
  });

  it('a playlist that has ended says so', () => {
    expect(parsePlaylist([...LIVE, '#EXT-X-ENDLIST'].join('\n')).ended).toBe(true);
    expect(parsePlaylist(LIVE.join('\n')).ended).toBe(false);
  });

  it('a master playlist: its qualities, no segments', () => {
    const p = parsePlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720\nlive1_720.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n# note\nlive1_360.m3u8\n');
    expect(p).toMatchObject({ valid: true, master: true, variants: ['live1_720.m3u8', 'live1_360.m3u8'], segments: [], sequence: null });
  });

  it('without the tags: sequence and length unknown; a segment without #EXTINF has no length', () => {
    expect(parsePlaylist('#EXTM3U\na.ts\n#EXTINF:2,\nb.ts\nc.ts\n')).toMatchObject({
      sequence: null, target: null,
      segments: [{ uri: 'a.ts', duration: null }, { uri: 'b.ts', duration: 2 }, { uri: 'c.ts', duration: null }],
    });
    expect(parsePlaylist('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:abc\n#EXT-X-TARGETDURATION:-4\n')).toMatchObject({ sequence: null, target: null });
  });

  it('anything that does not start with #EXTM3U is not a playlist', () => {
    for (const t of ['', '<html>not found</html>', 'live1_812.ts\n#EXTM3U', null, undefined]) {
      expect(parsePlaylist(t)).toMatchObject({ valid: false, segments: [], variants: [] });
    }
  });
});

describe('resolveUri: where a name in a playlist leads, and whether nginx serves it', () => {
  it('a plain name beside the playlist is served', () => {
    expect(resolveUri('/live/live1.m3u8', 'live1_812.ts')).toEqual({ path: '/live/live1_812.ts', here: true, served: true });
    expect(resolveUri('/live/live1.m3u8', 'live1_720.m3u8?x=1')).toMatchObject({ path: '/live/live1_720.m3u8', served: true });
    expect(resolveUri('/live/live1.m3u8', '/live/b-2.ts')).toMatchObject({ served: true });
  });

  it('a sub-folder, a climb out, another kind of file, odd letters and another server are not', () => {
    for (const uri of ['seg/live1_812.ts', '../live1_812.ts', 'live1_812.mp4', 'live1 812.ts', 'قناة.ts', 'live1.812.ts', '/s/abc/x.ts']) {
      expect(resolveUri('/live/live1.m3u8', uri).served, uri).toBe(false);
    }
    expect(resolveUri('/live/live1.m3u8', 'http://other.example/live/live1_812.ts')).toEqual({ path: '/live/live1_812.ts', here: false, served: false });
  });
});

describe('newSegments: what a viewer has not taken yet', () => {
  const segs = ['a', 'b', 'c', 'd'].map((uri) => ({ uri, duration: 2 }));
  it('only the newest for a viewer who just arrived', () => {
    expect(newSegments(segs, null).map((s) => s.uri)).toEqual(['d']);
  });
  it('every one after the last one taken; none when nothing is new', () => {
    expect(newSegments(segs, 'b').map((s) => s.uri)).toEqual(['c', 'd']);
    expect(newSegments(segs, 'd')).toEqual([]);
  });
  it('the last one taken has left the list: start again from the newest', () => {
    expect(newSegments(segs, 'zz').map((s) => s.uri)).toEqual(['d']);
  });
  it('an empty list', () => {
    expect(newSegments([], null)).toEqual([]);
    expect(newSegments([], 'a')).toEqual([]);
  });
});
