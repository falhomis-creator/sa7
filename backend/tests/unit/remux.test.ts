// T043 — Route b: Jellyfin HLS sessions (jellyfin/sessions.ts), their life in the backend
// (playback/remux.ts), the /s/ playlist and segment routes, POST /api/play/stop, and the cleaning
// of the temporary folder. The real-nginx run is in tests/integration/stream.test.ts.

import { mkdirSync, mkdtempSync, readdirSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { JellyfinError, type PlaybackRequest } from '../../src/jellyfin/client.js';
import { fetchVariant, remuxProfile, rewriteVariant, segmentAccelUri, startRemux, type JellyfinRemuxApi } from '../../src/jellyfin/sessions.js';
import type { PlaybackInfoResponse } from '../../src/jellyfin/types.js';
import type { Caps } from '../../src/playback/decide.js';
import { verifyGrant } from '../../src/playback/grants.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';
import { RemuxManager, cleanTranscodes, isTranscodeDir } from '../../src/playback/remux.js';
import { DEFAULT_BLOCKED_AGENTS, type StreamPolicy } from '../../src/stream/authorize.js';

const ITEM = 'a'.repeat(32);
const KEY = 'SECRETKEY0123';
const BASE = `DeviceId=sa7-portal-backend&MediaSourceId=${ITEM}&PlaySessionId=ps1&VideoCodec=h264&AudioCodec=aac&SegmentContainer=ts&TranscodeReasons=ContainerNotSupported%2CAudioCodecNotSupported`;
const MASTER = `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\nmain.m3u8?${BASE}&api_key=${KEY}\n`;
const VARIANT = [
  '#EXTM3U', '#EXT-X-PLAYLIST-TYPE:VOD', '#EXT-X-VERSION:3', '#EXT-X-TARGETDURATION:6', '#EXT-X-MEDIA-SEQUENCE:0',
  '#EXTINF:6.0, nodesc', `hls1/main/0.ts?${BASE}&api_key=${KEY}&runtimeTicks=0&actualSegmentLengthTicks=60000000`,
  '#EXTINF:6.0, nodesc', `hls1/main/1.ts?${BASE}&api_key=${KEY}&runtimeTicks=60000000&actualSegmentLengthTicks=60000000`,
  '#EXT-X-ENDLIST', '',
].join('\n');

/** A Jellyfin that answers like 12.4 did in gate R7. */
class FakeJellyfin implements JellyfinRemuxApi {
  base = new URL('http://127.0.0.1:8096/');
  requests: { method: string; path: string }[] = [];
  infos: PlaybackRequest[] = [];
  stopped: string[] = [];
  reasons = 'ContainerNotSupported,AudioCodecNotSupported';
  variant = VARIANT;
  down = false;
  sessionNo = 0;
  async playbackInfo(_itemId: string, r: PlaybackRequest): Promise<PlaybackInfoResponse> {
    if (this.down) throw new JellyfinError('unreachable', 'connect ECONNREFUSED');
    this.infos.push(r);
    const ps = `ps${++this.sessionNo}`;
    // What 12.4 did on the server (T058): direct stream off -> a single-file stream, not HLS.
    if (r.enableDirectStream === false) {
      return { PlaySessionId: ps, MediaSources: [{ Id: ITEM, TranscodingSubProtocol: 'http', TranscodingUrl: `/videos/${ITEM}/stream?MediaSourceId=${ITEM}&PlaySessionId=${ps}&TranscodeReasons=DirectPlayError&api_key=${KEY}` }] };
    }
    return {
      PlaySessionId: ps,
      MediaSources: [{ Id: ITEM, TranscodingSubProtocol: 'hls', TranscodingUrl: `/videos/${ITEM}/master.m3u8?${BASE.replace('ps1', ps).replace(/TranscodeReasons=[^&]*/, `TranscodeReasons=${encodeURIComponent(this.reasons)}`)}&api_key=${KEY}` }],
    };
  }
  async stream(p: string): Promise<Response> {
    this.requests.push({ method: 'GET', path: p });
    if (this.down) throw new JellyfinError('unreachable', 'down');
    if (p.includes('/master.m3u8')) return new Response(MASTER);
    if (p.includes('/main.m3u8')) return new Response(this.variant);
    return new Response('no', { status: 404 });
  }
  async stopEncoding(ps: string): Promise<void> {
    this.stopped.push(ps);
  }
}

describe('jellyfin/sessions.ts', () => {
  it('asks for an HLS remux only: no direct play, picture copied, sound to stereo AAC (R7)', async () => {
    const jf = new FakeJellyfin();
    const s = await startRemux(jf, { itemId: ITEM, sourceId: ITEM, audioIndex: 2, startS: 90, hevc: false });
    expect(jf.infos[0]).toMatchObject({ mediaSourceId: ITEM, startTimeTicks: 900_000_000, audioStreamIndex: 2, subtitleStreamIndex: null, enableDirectPlay: false, enableDirectStream: true, enableTranscoding: true });
    expect(jf.infos[0]?.deviceProfile).toMatchObject({ DirectPlayProfiles: [], TranscodingProfiles: [{ Container: 'ts', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'hls', MaxAudioChannels: '2' }] });
    expect(s).toEqual({ path: `/videos/${ITEM}/master.m3u8`, dir: `/videos/${ITEM}/`, query: expect.any(String), playSessionId: 'ps1' });
    expect(s.query).not.toContain(KEY);
    expect(s.query).not.toMatch(/api_key/i);
  });

  it('HEVC gets fragmented MP4 segments (the browsers that play HEVC need them)', () => {
    expect(remuxProfile(true)).toMatchObject({ TranscodingProfiles: [{ Container: 'mp4', VideoCodec: 'hevc,h264' }] });
  });

  it('refuses a session in which Jellyfin would encode the picture again (constitution I)', async () => {
    for (const reason of ['VideoCodecNotSupported', 'ContainerNotSupported,VideoBitDepthNotSupported', 'InterlacedVideoNotSupported', 'VideoLevelNotSupported']) {
      const jf = new FakeJellyfin();
      jf.reasons = reason;
      await expect(startRemux(jf, { itemId: ITEM, sourceId: ITEM, audioIndex: null, startS: 0, hevc: false }), reason).rejects.toThrow('re-encode');
    }
  });

  it('refuses an answer without an HLS address, or pointing at another server', async () => {
    const jf = new FakeJellyfin();
    jf.playbackInfo = async () => ({ ErrorCode: 'NotAllowed', MediaSources: [{ Id: ITEM }] });
    await expect(startRemux(jf, { itemId: ITEM, sourceId: ITEM, audioIndex: null, startS: 0, hevc: false })).rejects.toThrow('NotAllowed');
    jf.playbackInfo = async () => ({ PlaySessionId: 'x', MediaSources: [{ Id: ITEM, TranscodingUrl: 'http://evil.example/videos/x/master.m3u8' }] });
    await expect(startRemux(jf, { itemId: ITEM, sourceId: ITEM, audioIndex: null, startS: 0, hevc: false })).rejects.toThrow();
  });

  it('HLS only: a single-file stream is refused at once, not read for a minute as a playlist (T058)', async () => {
    const jf = new FakeJellyfin();
    jf.playbackInfo = async () => ({ PlaySessionId: 'x', MediaSources: [{ Id: ITEM, TranscodingSubProtocol: 'http', TranscodingUrl: `/videos/${ITEM}/stream?TranscodeReasons=DirectPlayError` }] });
    await expect(startRemux(jf, { itemId: ITEM, sourceId: ITEM, audioIndex: null, startS: 0, hevc: false })).rejects.toThrow('not HLS');
    jf.playbackInfo = async () => ({ PlaySessionId: 'x', MediaSources: [{ Id: ITEM, TranscodingSubProtocol: 'http', TranscodingUrl: `/videos/${ITEM}/master.m3u8?x=1` }] });
    await expect(startRemux(jf, { itemId: ITEM, sourceId: ITEM, audioIndex: null, startS: 0, hevc: false })).rejects.toThrow('not HLS');
    expect(jf.requests).toEqual([]);
  });

  it('reads master then variant with the key in the header only, and rewrites the variant for the phone', async () => {
    const jf = new FakeJellyfin();
    const s = await startRemux(jf, { itemId: ITEM, sourceId: ITEM, audioIndex: null, startS: 0, hevc: false });
    const v = await fetchVariant(jf, s);
    expect(jf.requests.map((r) => r.path.split('?')[0])).toEqual([`/videos/${ITEM}/master.m3u8`, `/videos/${ITEM}/main.m3u8`]);
    for (const r of jf.requests) expect(r.path).not.toContain(KEY);
    expect(v.playlist).not.toContain(KEY);
    expect(v.playlist).not.toContain('DeviceId');
    expect(v.playlist.split('\n').filter((l) => !l.startsWith('#') && l)).toEqual([
      'hls/hls1/main/0.ts?runtimeTicks=0&actualSegmentLengthTicks=60000000',
      'hls/hls1/main/1.ts?runtimeTicks=60000000&actualSegmentLengthTicks=60000000',
    ]);
    expect(v.playlist).toContain('#EXT-X-ENDLIST');
    expect(new URLSearchParams(v.segmentQuery).get('PlaySessionId')).toBe('ps1');
    expect(v.segmentQuery).not.toMatch(/api_key|runtimeTicks/i);
  });

  it('rewrites the EXT-X-MAP of fragmented MP4, init segment -1 included', () => {
    const v = rewriteVariant(['#EXTM3U', `#EXT-X-MAP:URI="hls1/main/-1.mp4?${BASE}&api_key=${KEY}"`, '#EXTINF:6,', `hls1/main/0.mp4?${BASE}&runtimeTicks=0`].join('\n'));
    expect(v.playlist).toContain('#EXT-X-MAP:URI="hls/hls1/main/-1.mp4"');
    expect(v.playlist).toContain('hls/hls1/main/0.mp4?runtimeTicks=0');
  });

  it('a playlist line of an unexpected shape fails the whole playlist instead of reaching a phone', () => {
    for (const bad of ['../../System/Info', 'http://127.0.0.1:8096/videos/x/hls1/main/0.ts', 'hls1/main/../0.ts', 'hls1/main/0.exe']) {
      expect(() => rewriteVariant(`#EXTM3U\n#EXTINF:6,\n${bad}\n`), bad).toThrow();
    }
    expect(() => rewriteVariant('#EXTM3U\n#EXT-X-ENDLIST\n')).toThrow('without segments');
  });

  it('builds a segment path from the session; the phone may only give the timing', () => {
    const q = new URLSearchParams('runtimeTicks=60000000&actualSegmentLengthTicks=60000000&VideoCodec=hevc&api_key=steal&AudioCodec=flac');
    const uri = segmentAccelUri(`/videos/${ITEM}/`, 'PlaySessionId=ps1&VideoCodec=h264', 'hls1/main/1.ts', q);
    expect(uri).toBe(`/_jf/videos/${ITEM}/hls1/main/1.ts?PlaySessionId=ps1&VideoCodec=h264&runtimeTicks=60000000&actualSegmentLengthTicks=60000000`);
    expect(segmentAccelUri('/videos/x/', 'a=1', '../../System/Info', q)).toBeNull();
    expect(segmentAccelUri('/videos/x/', 'a=1', 'hls1/main/1.ts', new URLSearchParams('runtimeTicks=-1'))).toBe('/_jf/videos/x/hls1/main/1.ts?a=1');
  });
});

describe('RemuxManager', () => {
  let t = 1_796_083_200_000;
  const make = () => {
    const jf = new FakeJellyfin();
    const m = new RemuxManager({ jf, now: () => t, autoSweep: false });
    return { jf, m };
  };
  const open = (m: RemuxManager, more: Partial<Parameters<RemuxManager['open']>[0]> = {}) =>
    m.open({ fileId: 3, itemId: ITEM, sourceId: ITEM, ip: '10.9.67.3', audioIndex: null, subtitleIndex: null, startS: 0, videoCodec: 'h264', expiresS: t / 1000 + 3 * 3600, ...more });

  it('numbers sessions, counts them, serves the playlist once from Jellyfin', async () => {
    const { jf, m } = make();
    expect([await open(m), await open(m)]).toEqual([1, 2]);
    expect(m.active()).toBe(2);
    const a = await m.playlist(1, 3, '10.9.67.3');
    const b = await m.playlist(1, 3, '10.9.67.3');
    expect(a).toBe(b);
    expect(jf.requests.filter((r) => r.path.includes('main.m3u8'))).toHaveLength(1);
  });

  it('HEVC files ask Jellyfin for fragmented MP4, under any of the codec\'s names (T052)', async () => {
    const { jf, m } = make();
    await open(m, { videoCodec: 'hevc' });
    await open(m, { videoCodec: 'h265' });
    await open(m, { videoCodec: 'h264' });
    const containers = jf.infos.map((r) => (r.deviceProfile as { TranscodingProfiles: { Container: string }[] }).TranscodingProfiles[0]?.Container);
    expect(containers).toEqual(['mp4', 'mp4', 'ts']);
  });

  it('two first playlist requests at once read Jellyfin once', async () => {
    const { jf, m } = make();
    await open(m);
    await Promise.all([m.playlist(1, 3, '10.9.67.3'), m.playlist(1, 3, '10.9.67.3')]);
    expect(jf.requests.filter((r) => r.path.includes('master.m3u8'))).toHaveLength(1);
  });

  it('a session belongs to one file and one address', async () => {
    const { m } = make();
    await open(m);
    expect(await m.playlist(1, 4, '10.9.67.3')).toBeNull();
    expect(await m.playlist(1, 3, '10.9.67.4')).toBeNull();
    expect(await m.playlist(9, 3, '10.9.67.3')).toBeNull();
  });

  it('a segment needs the playlist read first, and a path Jellyfin wrote', async () => {
    const { m } = make();
    await open(m);
    expect(m.segment(1, 3, '10.9.67.3', 'hls1/main/0.ts', new URLSearchParams())).toBeNull();
    await m.playlist(1, 3, '10.9.67.3');
    expect(m.segment(1, 3, '10.9.67.3', 'hls1/main/0.ts', new URLSearchParams('runtimeTicks=0'))).toMatch(/^\/_jf\/videos\/a{32}\/hls1\/main\/0\.ts\?.*PlaySessionId=ps1.*runtimeTicks=0$/);
    expect(m.segment(1, 3, '10.9.67.3', 'hls1/main/x.ts', new URLSearchParams())).toBeNull();
  });

  it('after 90 s without a request: Jellyfin stopped, not counted; a later request resumes it', async () => {
    const { jf, m } = make();
    await open(m);
    await m.playlist(1, 3, '10.9.67.3');
    t += 89_000;
    expect(m.active()).toBe(1);
    t += 1_000;
    expect(m.active()).toBe(0);
    expect(jf.stopped).toEqual(['ps1']);
    expect(m.size).toBe(1);
    // The viewer comes back from a long pause.
    expect(m.segment(1, 3, '10.9.67.3', 'hls1/main/1.ts', new URLSearchParams())).not.toBeNull();
    expect(m.active()).toBe(1);
    expect(jf.stopped).toEqual(['ps1']);
  });

  it('forgets a session when its grant ends', async () => {
    const { jf, m } = make();
    await open(m, { expiresS: t / 1000 + 60 });
    t += 60_000;
    expect(m.active()).toBe(0);
    expect(m.size).toBe(0);
    expect(jf.stopped).toEqual(['ps1']);
  });

  it('stop() ends it at once; unknown or foreign sessions are ignored', async () => {
    const { jf, m } = make();
    await open(m);
    await m.stop(1, 3, '10.9.67.9');
    await m.stop(5, 3, '10.9.67.3');
    expect(m.size).toBe(1);
    await m.stop(1, 3, '10.9.67.3');
    expect([m.size, jf.stopped]).toEqual([0, ['ps1']]);
  });

  it('close() stops every running session in Jellyfin', async () => {
    const { jf, m } = make();
    await open(m);
    await open(m);
    await m.close();
    expect(jf.stopped.sort()).toEqual(['ps1', 'ps2']);
    expect(m.size).toBe(0);
  });

  it('Jellyfin down at open: the error goes up (POST /api/play answers 503 JELLYFIN_DOWN)', async () => {
    const { jf, m } = make();
    jf.down = true;
    await expect(open(m)).rejects.toMatchObject({ isDown: true });
    expect(m.size).toBe(0);
  });

  it('session numbers wrap within 16 bits and skip the ones in use', async () => {
    const { m } = make();
    (m as unknown as { lastNo: number }).lastNo = 65_534;
    expect([await open(m), await open(m), await open(m)]).toEqual([65_535, 1, 2]);
  });
});

// ---- Through the app: /api/play -> /s/<h>/index.m3u8 -> /s/<h>/hls/... -> /api/play/stop ----

describe('route b through the app', () => {
  const SECRET = 'r'.repeat(64);
  const NOW_S = 1_796_083_200;
  const apps: ReturnType<typeof buildApp>[] = [];
  afterEach(async () => {
    for (const a of apps.splice(0)) await a.close();
  });

  function setup() {
    const db: Db = openDatabase(':memory:');
    migrate(db);
    db.raw.exec(`
      INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES (1, '${'1'.repeat(32)}', 'أفلام', 'movies', 'active');
      INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, runtime_s, added_at, search_text, seen_run) VALUES (1, '${ITEM}', 1, 'movie', 'فيلم', 'x', 6000, 0, 'x', 1);
      INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, file_name, nas_path, bitrate, duration_s, container, video_codec, bit_depth, audio_tracks, subtitle_tracks, seen_run)
        VALUES (3, '${ITEM}', '${ITEM}', 1, 'f.mkv', NULL, 4000000, 6000, 'mkv', 'h264', 8, '[{"index":1,"codec":"dts","lang":"eng","default":true}]', '[]', 1);
    `);
    const jf = new FakeJellyfin();
    const now = () => NOW_S * 1000;
    const remux = new RemuxManager({ jf, now, autoSweep: false });
    const policy: StreamPolicy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
    const app = buildApp({
      db, build: 't', jellyfinUp: async () => true, syncRunning: () => false, grantSecret: SECRET,
      stream: { now, policy: () => policy, hls: remux },
      play: { remux },
    });
    apps.push(app);
    return { app, jf, remux, policy };
  }
  const CAPS: Caps = { containers: ['mp4'], video: ['h264'], audio: ['aac'], hls: 'mse', device: 'android' };
  const get = (app: ReturnType<typeof buildApp>, url: string, ip = '10.9.67.3') =>
    app.inject({ method: 'GET', url, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip } });

  it('plays, serves the rewritten playlist, hands segments to nginx, and stops', async () => {
    const { app, jf, remux } = setup();
    const r = await app.inject({ method: 'POST', url: `/api/play/${ITEM}`, remoteAddress: '127.0.0.1', headers: { host: 'h', 'x-real-ip': '10.9.67.3' }, payload: { caps: CAPS } });
    const b = r.json();
    expect([b.route, b.reasons, b.stream.type]).toEqual(['b', ['container', 'audio_codec'], 'hls']);
    expect(verifyGrant(SECRET, b.playId, { now: NOW_S, ip: '10.9.67.3', kinds: ['h'] })).toMatchObject({ ok: true, grant: { id: 3, extra: 1 } });

    const pl = await get(app, b.stream.url);
    expect(pl.statusCode).toBe(200);
    expect(pl.headers['content-type']).toBe('application/vnd.apple.mpegurl');
    expect(pl.headers['cache-control']).toBe('no-cache');
    expect(pl.body).toContain('hls/hls1/main/0.ts?runtimeTicks=0');
    expect(pl.body).not.toContain(KEY);

    const segUrl = b.stream.url.replace('index.m3u8', 'hls/hls1/main/1.ts?runtimeTicks=60000000&actualSegmentLengthTicks=60000000&api_key=x');
    const seg = await get(app, segUrl);
    expect(seg.statusCode).toBe(200);
    const accel = String(seg.headers['x-accel-redirect']);
    expect(accel).toMatch(new RegExp(`^/_jf/videos/${ITEM}/hls1/main/1\\.ts\\?`));
    expect(new URLSearchParams(accel.split('?')[1]).get('runtimeTicks')).toBe('60000000');
    expect(accel).not.toContain('api_key');
    expect(seg.headers['x-accel-limit-rate']).toBe('750000'); // 4 Mbps × 1.5 ÷ 8
    expect(seg.headers['x-sa7-burst']).toBe(String(4096 * 1024));
    expect((await get(app, segUrl)).headers['x-sa7-burst']).toBe('0');

    // Another address with the same grant: refused by the grant itself.
    expect((await get(app, segUrl, '10.9.67.4')).statusCode).toBe(403);
    // A file grant cannot open the playlist.
    const ext = /\/s\/([^/]+)\//.exec(b.external.url)?.[1] as string;
    expect((await get(app, `/s/${ext}/index.m3u8`)).statusCode).toBe(403);

    const stop = await app.inject({ method: 'POST', url: '/api/play/stop', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3', 'content-type': 'text/plain;charset=UTF-8' }, payload: JSON.stringify({ playId: b.playId }) });
    expect(stop.statusCode).toBe(204);
    expect(jf.stopped).toEqual(['ps1']);
    expect(remux.size).toBe(0);
    expect((await get(app, b.stream.url)).statusCode).toBe(404);
  });

  it('/api/play/stop answers 204 to anything', async () => {
    const { app, jf } = setup();
    for (const payload of ['', 'not json', JSON.stringify({ playId: 'x' }), JSON.stringify({})]) {
      const r = await app.inject({ method: 'POST', url: '/api/play/stop', remoteAddress: '127.0.0.1', headers: { 'content-type': 'text/plain' }, payload });
      expect(r.statusCode, payload).toBe(204);
    }
    expect(jf.stopped).toEqual([]);
  });

  it('Jellyfin down when the playlist is first read: 503, not logged as an attack', async () => {
    const { app, jf } = setup();
    const b = (await app.inject({ method: 'POST', url: `/api/play/${ITEM}`, remoteAddress: '127.0.0.1', headers: { host: 'h', 'x-real-ip': '10.9.67.3' }, payload: { caps: CAPS } })).json();
    jf.down = true;
    const r = await get(app, b.stream.url);
    expect([r.statusCode, r.body]).toEqual([503, 'unavailable']);
  });

  it('Jellyfin down when the session opens: 503 JELLYFIN_DOWN', async () => {
    const { app, jf } = setup();
    jf.down = true;
    const r = await app.inject({ method: 'POST', url: `/api/play/${ITEM}`, remoteAddress: '127.0.0.1', headers: { host: 'h', 'x-real-ip': '10.9.67.3' }, payload: { caps: CAPS } });
    expect([r.statusCode, r.json().error.code]).toEqual([503, 'JELLYFIN_DOWN']);
  });

  it('the cap counts running sessions: the 11th viewer goes to VLC', async () => {
    const { app } = setup();
    const play = () => app.inject({ method: 'POST', url: `/api/play/${ITEM}`, remoteAddress: '127.0.0.1', headers: { host: 'h', 'x-real-ip': '10.9.67.3' }, payload: { caps: CAPS } });
    for (let i = 0; i < 10; i++) expect((await play()).json().route).toBe('b');
    expect((await play()).json().reasons).toEqual(['container', 'audio_codec', 'remux_cap']);
  });
});

// ---- The temporary folder ----

describe('cleaning the temporary folder (FR-103, three layers)', () => {
  const NOW = 1_796_083_200_000;
  const MB = 1024 * 1024;
  function folder(files: [string, number, number][]): string {
    const dir = path.join(mkdtempSync(path.join(tmpdir(), 'sa7-clean-')), 'transcodes');
    mkdirSync(dir);
    for (const [name, sizeMb, ageMin] of files) {
      const f = path.join(dir, name);
      mkdirSync(path.dirname(f), { recursive: true });
      writeFileSync(f, Buffer.alloc(sizeMb * MB));
      const t = (NOW - ageMin * 60_000) / 1000;
      utimesSync(f, t, t);
    }
    return dir;
  }
  const left = (dir: string) => readdirSync(dir, { recursive: true }).map(String).sort();

  it('deletes what nobody wrote to for 10 minutes, keeps the rest', async () => {
    const dir = folder([['old.ts', 1, 11], ['new.ts', 1, 2], ['sub/old2.ts', 1, 30]]);
    const r = await cleanTranscodes(dir, { now: NOW, maxBytes: 1000 * MB });
    expect(left(dir)).toEqual(['new.ts']); // the emptied sub-folder went too
    expect([r.deleted, r.freedBytes, r.keptBytes]).toEqual([2, 2 * MB, MB]);
  });

  it('above the size cap, the oldest go first, down to 80%, never a file written in the last 30 s', async () => {
    const dir = folder([['a.ts', 4, 9], ['b.ts', 4, 8], ['c.ts', 4, 5], ['d.ts', 4, 0]]);
    await cleanTranscodes(dir, { now: NOW, maxBytes: 10 * MB });
    expect(left(dir)).toEqual(['c.ts', 'd.ts']);
    const hot = folder([['a.ts', 20, 0]]);
    await cleanTranscodes(hot, { now: NOW, maxBytes: 10 * MB });
    expect(left(hot)).toEqual(['a.ts']);
  });

  it('never follows a link out of the folder', async () => {
    const outside = mkdtempSync(path.join(tmpdir(), 'sa7-outside-'));
    writeFileSync(path.join(outside, 'precious.txt'), 'x');
    utimesSync(path.join(outside, 'precious.txt'), 1, 1);
    const dir = folder([]);
    symlinkSync(outside, path.join(dir, 'link'));
    await cleanTranscodes(dir, { now: NOW, maxBytes: 0 });
    expect(readdirSync(outside)).toEqual(['precious.txt']);
  });

  it('cleans only a folder whose name says it holds transcodes', async () => {
    const plain = mkdtempSync(path.join(tmpdir(), 'sa7-plain-'));
    writeFileSync(path.join(plain, 'x.ts'), 'x');
    utimesSync(path.join(plain, 'x.ts'), 1, 1);
    expect(await cleanTranscodes(plain, { now: NOW, maxBytes: 0 })).toEqual({ deleted: 0, freedBytes: 0, keptBytes: 0 });
    expect(readdirSync(plain)).toEqual(['x.ts']);
  });

  it.each([
    ['F:\\Sa7Temp\\transcodes', true],
    ['C:\\ProgramData\\Jellyfin\\Server\\cache\\transcodes', true],
    ['/var/lib/jellyfin/transcodes', true],
    ['F:\\', false],
    ['C:\\sharwa-backups', false],
    ['\\\\192.168.50.233\\sa7-02', false],
    ['transcodes', false],
    ['/', false],
  ])('isTranscodeDir(%s) = %s', (dir, want) => {
    expect(isTranscodeDir(dir)).toBe(want);
  });
});
