// T042 — POST /api/play/{id} (contract 3.9): the answer, the routes, the grants it issues, the
// links for VLC, episodes, visibility and every error. The /s/ side of the grants is T041.

import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { RateLimiter } from '../../src/lib/rateLimit.js';
import type { Caps } from '../../src/playback/decide.js';
import { externalLinks, isSafeHost, urlName } from '../../src/playback/external.js';
import { grantTtl, verifyGrant } from '../../src/playback/grants.js';
import { trackLabel } from '../../src/playback/labels.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';
import { nasFileCheck, type FileState, type RemuxOpen, type RemuxSessions } from '../../src/playback/routes.js';
import { DEFAULT_BLOCKED_AGENTS, type StreamPolicy } from '../../src/stream/authorize.js';
import { CatalogSync, type CatalogSource } from '../../src/jellyfin/sync.js';
import type { BaseItemDto } from '../../src/jellyfin/types.js';

const SECRET = 'p'.repeat(64);
const NOW_S = 1_796_083_200;
const IP = '10.9.67.3';
const HOST = '192.168.76.66:8088';
const id = (c: string) => c.repeat(32);
const NAS = (p: string) => `\\\\192.168.50.233\\sa7-02\\${p}`;

const ANDROID: Caps = { containers: ['mp4', 'm4v', 'mov', 'webm'], video: ['h264', 'vp9'], audio: ['aac', 'mp3', 'opus'], hls: 'mse', device: 'android' };

const audio = (index: number, codec: string, lang: string, def = true) => ({ index, codec, channels: 2, lang, title: null, default: def });
const sub = (index: number, lang: string, text: boolean) => ({ index, codec: text ? 'subrip' : 'pgssub', lang, title: null, text, external: false, forced: false, default: false });

function seed(db: Db): void {
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES
      (1, '${id('1')}', 'الأفلام العربية', 'movies', 'active'),
      (2, '${id('2')}', 'بانتظار التفعيل', 'movies', 'pending'),
      (3, '${id('3')}', 'الشيلات', 'audio', 'active');
  `);
  const title = db.prepare(
    `INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, runtime_s, added_at, search_text, seen_run) VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'x', 1)`,
  );
  title.run(1, id('a'), 1, 'movie', 'عائلة زيزي', 'x', 6120);
  title.run(2, id('b'), 1, 'movie', 'فيلم قديم', 'x', 5400);
  title.run(3, id('c'), 1, 'movie', 'فيلم مدبلج', 'x', 7200);
  title.run(4, id('d'), 1, 'series', 'المسلسل', 'x', null);
  title.run(5, id('e'), 2, 'movie', 'في قسم غير مفعّل', 'x', 100);
  title.run(6, id('f'), 1, 'movie', 'مخفي', 'x', 100);
  title.run(7, id('9'), 3, 'audio', 'شيلة', 'x', 240);
  title.run(8, id('8'), 1, 'movie', 'بلا ملفات', 'x', 100);
  title.run(9, id('7'), 1, 'movie', 'نسختان', 'x', 100);
  db.raw.exec(`
    INSERT INTO episodes (id, jf_id, title_id, season_no, number, name, runtime_s, added_at, sort_key, seen_run) VALUES
      (1, '${id('5')}', 4, 1, 1, 'الحلقة 1', 2580, 0, 10, 1),
      (2, '${id('6')}', 4, 1, 2, 'الحلقة 2', 2610, 0, 20, 1);
    INSERT INTO title_overrides (title_jf_id, hidden) VALUES ('${id('f')}', 1);
  `);
  const file = db.prepare(
    `INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, episode_id, version_index, file_name, nas_path, size, bitrate, duration_s,
       container, video_codec, bit_depth, audio_tracks, subtitle_tracks, seen_run)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1000, ?, ?, ?, ?, 8, ?, ?, 1)`,
  );
  const j = (x: unknown) => JSON.stringify(x);
  file.run(1, id('a'), id('a'), 1, null, 0, 'عائلة زيزي 1963.mp4', NAS('الافلام\\عائلة زيزي 1963.mp4'), 2_000_000, 6120, 'mp4', 'h264',
    j([audio(1, 'aac', 'ara')]), j([sub(2, 'ara', true), sub(3, 'eng', false)]));
  file.run(2, id('b'), id('b'), 2, null, 0, 'old.rmvb', NAS('old.rmvb'), 600_000, 5400, 'rmvb', 'rv40', j([audio(1, 'cook', 'ara')]), '[]');
  file.run(3, id('c'), id('c'), 3, null, 0, 'dub.mkv', NAS('dub.mkv'), 20_000_000, 7200, 'mkv', 'h264',
    j([audio(1, 'dts', 'eng'), audio(2, 'aac', 'ara', false)]), j([sub(3, 'ara', true)]));
  file.run(4, id('5'), id('5'), 4, 1, 0, 'S01E01.mp4', NAS('s\\S01E01.mp4'), 1_000_000, 2580, 'mp4', 'h264', j([audio(1, 'aac', 'ara')]), '[]');
  file.run(5, id('6'), id('6'), 4, 2, 0, 'S01E02.mp4', null, 1_000_000, 2610, 'mp4', 'h264', j([audio(1, 'aac', 'ara')]), '[]');
  file.run(6, id('e'), id('e'), 5, null, 0, 'p.mp4', null, 1, 100, 'mp4', 'h264', '[]', '[]');
  file.run(7, id('f'), id('f'), 6, null, 0, 'h.mp4', null, 1, 100, 'mp4', 'h264', '[]', '[]');
  db.prepare(
    `INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, file_name, nas_path, bitrate, duration_s, container, audio_tracks, seen_run)
     VALUES (8, '${id('9')}', '${id('9')}', 7, 'شيلة.wma', NULL, 128000, 240, 'wmv', '${j([audio(0, 'wmav2', 'ara')])}', 1)`,
  ).run();
  file.run(9, id('7'), id('7'), 9, null, 0, 'v1.mp4', null, 1, 100, 'mp4', 'h264', '[]', '[]');
  file.run(10, '4'.repeat(32), id('7'), 9, null, 1, 'v2.mkv', null, 1, 100, 'mkv', 'h264', '[]', '[]');
}

class FakeRemux implements RemuxSessions {
  count = 3;
  opened: RemuxOpen[] = [];
  active(): number {
    return this.count;
  }
  stopped: [number, number, string][] = [];
  async open(o: RemuxOpen): Promise<number> {
    this.opened.push(o);
    return 7;
  }
  async stop(no: number, fileId: number, ip: string): Promise<void> {
    this.stopped.push([no, fileId, ip]);
  }
}

interface Setup {
  db: Db;
  app: ReturnType<typeof buildApp>;
  policy: StreamPolicy;
  checked: string[];
  setFile: (s: FileState) => void;
  setNow: (s: number) => void;
}
const opened: Setup[] = [];
afterEach(async () => {
  for (const s of opened.splice(0)) await s.app.close();
});

function setup(o: { remux?: RemuxSessions | null; limiter?: RateLimiter } = {}): Setup {
  const db = openDatabase(':memory:');
  migrate(db);
  seed(db);
  let nowMs = NOW_S * 1000;
  let fileState: FileState = 'ok';
  const checked: string[] = [];
  const policy: StreamPolicy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
  const app = buildApp({
    db, build: 'test', jellyfinUp: async () => true, syncRunning: () => false, nasHost: '192.168.50.233', grantSecret: SECRET,
    stream: { now: () => nowMs, policy: () => policy },
    play: {
      remux: o.remux ?? null,
      limiter: o.limiter,
      fileCheck: async (p) => {
        checked.push(p);
        return fileState;
      },
    },
  });
  const s: Setup = { db, app, policy, checked, setFile: (x) => (fileState = x), setNow: (x) => (nowMs = x * 1000) };
  opened.push(s);
  return s;
}

function play(s: Setup, itemId: string, body: Record<string, unknown> = {}, o: { host?: string; ip?: string } = {}) {
  return s.app.inject({
    method: 'POST',
    url: `/api/play/${itemId}`,
    remoteAddress: '127.0.0.1',
    headers: { host: o.host ?? HOST, 'x-real-ip': o.ip ?? IP, 'content-type': 'application/json' },
    payload: { caps: ANDROID, ...body },
  });
}
const verifyAs = (token: string, kinds: ('f' | 'h' | 'd')[]) => verifyGrant(SECRET, token, { now: NOW_S, ip: IP, kinds });

describe('route a: the full answer (contract 3.9)', () => {
  it('has every field, with a grant for this address and this file', async () => {
    const s = setup();
    const r = await play(s, id('a'));
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-store');
    const b = r.json();
    expect(b.route).toBe('a');
    expect(b.reasons).toEqual(['direct']);
    expect(b.playId).toHaveLength(45);
    expect(verifyAs(b.playId, ['f'])).toEqual({ ok: true, grant: { kind: 'f', ip: IP, expires: NOW_S + grantTtl(6120), id: 1, extra: 0 } });
    expect(b.item).toEqual({ id: id('a'), titleId: id('a'), name: 'عائلة زيزي', durationS: 6120, startS: 0 });
    expect(b.stream).toEqual({ type: 'file', url: `/s/${b.playId}/${encodeURIComponent('عائلة-زيزي')}.mp4`, mime: 'video/mp4' });
    expect(b.audio).toEqual([{ index: 1, lang: 'ara', label: 'العربية', selected: true }]);
    expect(b.subtitles).toEqual([
      { index: 2, lang: 'ara', label: 'العربية', default: false, text: true, vtt: `/s/${b.playId}/sub/2.vtt`, srt: `/s/${b.playId}/sub/2.srt` },
      { index: 3, lang: 'eng', label: 'الإنجليزية', default: false, text: false, vtt: null, srt: null },
    ]);
    expect(b.next).toBeNull();
    expect(b.warnings).toEqual([]);
    expect(b.expiresAt).toBe(new Date((NOW_S + grantTtl(6120)) * 1000).toISOString());
    expect(b.expiresInS).toBe(grantTtl(6120));
  });

  it('gives VLC complete links to the same file, with the host the phone used', async () => {
    const s = setup();
    const b = (await play(s, id('a'))).json();
    const path = `/s/${b.playId}/${encodeURIComponent('عائلة-زيزي')}.mp4`;
    expect(b.external.url).toBe(`http://${HOST}${path}`);
    expect(b.external.subtitle).toBeNull();
    expect(b.external.android).toBe(
      `intent://${HOST}${path}#Intent;scheme=http;type=video/*;package=org.videolan.vlc;S.title=${encodeURIComponent('عائلة زيزي')};` +
        // without VLC, Chrome opens the VLC page, which leads back to this item once VLC is in (T055)
        `S.browser_fallback_url=${encodeURIComponent(`http://${HOST}/get-vlc?item=${id('a')}`)};end`,
    );
    expect(b.external.ios).toBe(`vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(`http://${HOST}${path}`)}`);
  });

  it('never sends the NAS path or the real file name (contract 2, decision d2)', async () => {
    const s = setup();
    const text = (await play(s, id('a'))).body;
    for (const secret of ['192.168.50.233', 'sa7-02', 'الافلام', '1963', 'nas']) expect(text).not.toContain(secret);
  });

  it('the playId opens the file through /s/ for this address (T041)', async () => {
    const s = setup();
    const b = (await play(s, id('a'))).json();
    const r = await s.app.inject({ method: 'GET', url: b.stream.url, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': IP } });
    expect(r.statusCode).toBe(200);
    expect(r.headers['x-accel-redirect']).toContain('/_nas/sa7-02/');
    const sub2 = await s.app.inject({ method: 'GET', url: b.subtitles[0].vtt, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': IP } });
    expect(sub2.headers['x-accel-redirect']).toBe(`/_jf/Videos/${id('a')}/${id('a')}/Subtitles/2/0/Stream.vtt`);
  });

  it('a chosen text subtitle is the default, and VLC gets it as SRT', async () => {
    const s = setup();
    const b = (await play(s, id('a'), { subtitleIndex: 2 })).json();
    expect(b.route).toBe('a');
    expect(b.subtitles[0].default).toBe(true);
    expect(b.external.subtitle).toBe(`http://${HOST}/s/${b.playId}/sub/2.srt`);
    expect(b.external.android).toContain(`S.subtitles_location=${encodeURIComponent(`http://${HOST}/s/${b.playId}/sub/2.srt`)};`);
    expect(b.external.ios).toContain(`&sub=${encodeURIComponent(`http://${HOST}/s/${b.playId}/sub/2.srt`)}`);
  });

  it('a chosen image subtitle sends the work to VLC (FR-107)', async () => {
    const s = setup();
    const b = (await play(s, id('a'), { subtitleIndex: 3 })).json();
    expect(b.route).toBe('c');
    expect(b.reasons).toEqual(['image_subtitles']);
    expect(b.external.subtitle).toBeNull();
  });

  it('starts where asked, never past the end', async () => {
    const s = setup();
    expect((await play(s, id('a'), { startS: 600 })).json().item.startS).toBe(600);
    expect((await play(s, id('a'), { startS: 999_999 })).json().item.startS).toBe(6120);
  });

  it('prefer external sends even a web file to VLC', async () => {
    const s = setup();
    const b = (await play(s, id('a'), { prefer: 'external' })).json();
    expect([b.route, b.reasons]).toEqual(['c', ['prefer_external']]);
  });
});

describe('route c and route b', () => {
  it('RMVB goes to VLC; the stream link is the same file', async () => {
    const s = setup();
    const b = (await play(s, id('b'))).json();
    expect([b.route, b.reasons]).toEqual(['c', ['video_codec', 'container', 'audio_codec']]);
    expect(b.stream.type).toBe('file');
    expect(b.stream.mime).toBe('application/vnd.rn-realmedia');
    expect(b.external.url).toBe(`http://${HOST}${b.stream.url}`);
  });

  it('until T043 gives route b its sessions, a route-b file goes to VLC as "switched off"', async () => {
    const s = setup();
    const b = (await play(s, id('c'))).json();
    expect([b.route, b.reasons]).toEqual(['c', ['container', 'audio_codec', 'remux_disabled']]);
  });

  it('with sessions: HLS on an h grant for the session, and a separate f grant of the original for VLC', async () => {
    const remux = new FakeRemux();
    const s = setup({ remux });
    const b = (await play(s, id('c'), { audioIndex: 2, startS: 30 })).json();
    expect([b.route, b.reasons]).toEqual(['b', ['container', 'audio_track']]);
    expect(verifyAs(b.playId, ['h'])).toMatchObject({ ok: true, grant: { kind: 'h', id: 3, extra: 7 } });
    expect(b.stream).toEqual({ type: 'hls', url: `/s/${b.playId}/index.m3u8`, mime: 'application/vnd.apple.mpegurl' });
    expect(b.subtitles[0].vtt).toBe(`/s/${b.playId}/sub/3.vtt`);
    const ext = /\/s\/([^/]+)\//.exec(b.external.url)?.[1] as string;
    expect(ext).not.toBe(b.playId);
    expect(verifyAs(ext, ['f'])).toMatchObject({ ok: true, grant: { kind: 'f', id: 3, extra: 0 } });
    expect(b.external.url).toMatch(/\.mkv$/);
    expect(remux.opened).toEqual([
      { fileId: 3, itemId: id('c'), sourceId: id('c'), ip: IP, audioIndex: 2, subtitleIndex: null, startS: 30, videoCodec: 'h264', expiresS: NOW_S + grantTtl(7200) },
    ]);
  });

  it('at the cap the work goes to VLC and no session is opened', async () => {
    const remux = new FakeRemux();
    remux.count = 10;
    const s = setup({ remux });
    const b = (await play(s, id('c'))).json();
    expect([b.route, b.reasons]).toEqual(['c', ['container', 'audio_codec', 'remux_cap']]);
    expect(remux.opened).toEqual([]);
  });

  it('warns about a bitrate the cap cannot carry (FR-108)', async () => {
    const s = setup();
    expect((await play(s, id('c'))).json().warnings).toEqual(['high_bitrate']);
  });
});

describe('episodes, audio and versions', () => {
  it('an episode: its name with the series, and the next episode', async () => {
    const s = setup();
    const b = (await play(s, id('5'))).json();
    expect(b.item).toEqual({ id: id('5'), titleId: id('d'), name: 'المسلسل - الحلقة 1', durationS: 2580, startS: 0 });
    expect(b.next).toEqual({ id: id('6'), name: 'الحلقة 2' });
    expect(b.stream.url).toMatch(new RegExp(`/${encodeURIComponent('المسلسل-ح1')}\\.mp4$`));
    expect((await play(s, id('6'))).json().next).toBeNull();
  });

  it('a series itself is not played', async () => {
    expect((await play(setup(), id('d'))).statusCode).toBe(404);
  });

  it('a song the browser cannot play: MP3 for the browser (extra 1), the original for VLC', async () => {
    const s = setup();
    const b = (await play(s, id('9'))).json();
    expect([b.route, b.reasons]).toEqual(['a', ['audio_codec']]);
    expect(verifyAs(b.playId, ['f'])).toMatchObject({ ok: true, grant: { id: 8, extra: 1 } });
    expect(b.stream).toMatchObject({ type: 'file', mime: 'audio/mpeg' });
    expect(b.stream.url).toMatch(/\.mp3$/);
    expect(b.external.url).toMatch(/\.wma$/);
    expect(b.external.android).toContain(';type=audio/*;');
    const ext = /\/s\/([^/]+)\//.exec(b.external.url)?.[1] as string;
    expect(verifyAs(ext, ['f'])).toMatchObject({ ok: true, grant: { id: 8, extra: 0 } });
  });

  it('sourceId picks a version; an unknown one is 404', async () => {
    const s = setup();
    expect((await play(s, id('7'))).json().stream.url).toMatch(/\.mp4$/);
    expect((await play(s, id('7'), { sourceId: '4'.repeat(32) })).json().stream.url).toMatch(/\.mkv$/);
    expect((await play(s, id('7'), { sourceId: '3'.repeat(32) })).statusCode).toBe(404);
  });
});

describe('what may be played (data-model.md, title_overrides)', () => {
  it.each([
    ['a title in a section not active', id('e')],
    ['a title the owner hid', id('f')],
    ['an id not in the catalogue', id('0')],
    ['not an id at all', 'nonsense'],
  ])('404 for %s', async (_what, itemId) => {
    const r = await play(setup(), itemId);
    expect(r.statusCode).toBe(404);
    expect(r.json().error.code).toBe('NOT_FOUND');
  });

  it('a temporary hiding holds until its time, then the title plays again', async () => {
    const s = setup();
    s.db.prepare('INSERT INTO title_overrides (title_jf_id, hidden_until) VALUES (?, ?)').run(id('a'), NOW_S + 60);
    expect((await play(s, id('a'))).statusCode).toBe(404);
    s.setNow(NOW_S + 60);
    expect((await play(s, id('a'))).statusCode).toBe(200);
  });

  it('accepts the id with dashes or in capitals, as Jellyfin writes it elsewhere', async () => {
    const dashed = `${'A'.repeat(8)}-${'A'.repeat(4)}-${'A'.repeat(4)}-${'A'.repeat(4)}-${'A'.repeat(12)}`;
    expect((await play(setup(), dashed)).statusCode).toBe(200);
  });
});

describe('errors (contract 3.9, 1.6, 1.7)', () => {
  it('409 FILE_MISSING when the file left the NAS, or the title has no file', async () => {
    const s = setup();
    s.setFile('missing');
    const r = await play(s, id('a'));
    expect([r.statusCode, r.json().error.code]).toEqual([409, 'FILE_MISSING']);
    expect(s.checked).toEqual([NAS('الافلام\\عائلة زيزي 1963.mp4')]);
    s.setFile('ok');
    expect((await play(s, id('8'))).json().error.code).toBe('FILE_MISSING');
  });

  it('503 NAS_DOWN when the NAS does not answer', async () => {
    const s = setup();
    s.setFile('down');
    const r = await play(s, id('a'));
    expect([r.statusCode, r.json().error.code]).toEqual([503, 'NAS_DOWN']);
  });

  it('files without a NAS path are not looked for on the NAS', async () => {
    const s = setup();
    s.setFile('down');
    expect((await play(s, id('6'))).statusCode).toBe(200);
    expect(s.checked).toEqual([]);
  });

  it.each([
    ['no caps', { caps: undefined }],
    ['an unknown hls value', { caps: { ...ANDROID, hls: 'flash' } }],
    ['an unknown device', { caps: { ...ANDROID, device: 'tv' } }],
    ['a codec name in capitals', { caps: { ...ANDROID, video: ['H264'] } }],
    ['a codec name with a space', { caps: { ...ANDROID, audio: ['a ac'] } }],
    ['too many names', { caps: { ...ANDROID, audio: Array.from({ length: 41 }, (_, i) => `c${i}`) } }],
    ['a bad prefer', { prefer: 'vlc' }],
    ['a subtitle index below -1', { subtitleIndex: -2 }],
    ['a fractional start', { startS: 1.5 }],
    ['a bad sourceId', { sourceId: 'xyz' }],
  ])('422 VALIDATION for %s', async (_what, body) => {
    const r = await play(setup(), id('a'), body);
    expect(r.statusCode).toBe(422);
    expect(r.json().error.code).toBe('VALIDATION');
    expect(Array.isArray(r.json().error.details)).toBe(true);
  });

  it('400 for a Host header that cannot go into a link', async () => {
    for (const host of ['evil.com/x', 'a b', '"><script>']) expect((await play(setup(), id('a'), {}, { host })).statusCode, host).toBe(400);
  });

  it('503 MAINTENANCE', async () => {
    const s = setup();
    s.policy.maintenance = true;
    expect((await play(s, id('a'))).json().error.code).toBe('MAINTENANCE');
  });

  it('429 RATE_LIMITED after 30 a minute from one address, with Retry-After; others go on', async () => {
    let t = NOW_S * 1000;
    const s = setup({ limiter: new RateLimiter(30, { now: () => t }) });
    for (let i = 0; i < 30; i++) expect((await play(s, id('a'))).statusCode).toBe(200);
    t += 20_000;
    const r = await play(s, id('a'));
    expect([r.statusCode, r.json().error.code, r.headers['retry-after']]).toEqual([429, 'RATE_LIMITED', '40']);
    expect((await play(s, id('a'), {}, { ip: '10.9.67.4' })).statusCode).toBe(200);
    t += 40_000;
    expect((await play(s, id('a'))).statusCode).toBe(200);
  });
});

describe('helpers', () => {
  it('trackLabel: Arabic names, then the track title, then a number', () => {
    expect(trackLabel('ara', null, 1)).toBe('العربية');
    expect(trackLabel('ar-EG', null, 1)).toBe('العربية');
    expect(trackLabel('eng', null, 1)).toBe('الإنجليزية');
    expect(trackLabel('fre', null, 1)).toBe('الفرنسية');
    expect(trackLabel('xxx', 'Director comments', 4)).toBe('Director comments');
    expect(trackLabel(null, null, 4)).toBe('مسار 4');
  });

  it('urlName: a title and an extension, nothing that breaks a URL or a file name', () => {
    expect(urlName('عائلة زيزي', 'MKV')).toBe(`${encodeURIComponent('عائلة-زيزي')}.mkv`);
    expect(decodeURIComponent(urlName('a/b?c#d%e  f', 'mp4'))).toBe('abcde-f.mp4');
    expect(urlName('???', 'm p4')).toBe('video.mp4');
    expect(urlName(`x${String.fromCharCode(0, 10, 127)}y`, '')).toBe('xy.bin');
    expect(decodeURIComponent(urlName('ب'.repeat(200), 'mp4'))).toHaveLength(84);
    // an emoji across the 80th place: kept whole or left out, never half of it (that threw, and the request failed)
    expect(decodeURIComponent(urlName(`${'ب'.repeat(79)}🎬مم`, 'mp4'))).toBe(`${'ب'.repeat(79)}🎬.mp4`);
    expect(decodeURIComponent(urlName(`${'ب'.repeat(80)}🎬`, 'mp4'))).toBe(`${'ب'.repeat(80)}.mp4`);
    expect(urlName(`فيلم${'🎬'.slice(0, 1)}`, 'mkv')).toBe(`${encodeURIComponent('فيلم')}.mkv`);
  });

  it('isSafeHost: host and port only', () => {
    expect(['192.168.76.66', '192.168.76.66:8088', 'sa7.local']).toEqual(['192.168.76.66', '192.168.76.66:8088', 'sa7.local'].filter(isSafeHost));
    for (const h of [undefined, '', 'a/b', 'a b', 'a:b', 'x@y', `${'a'.repeat(254)}`]) expect(isSafeHost(h), String(h)).toBe(false);
  });

  it('externalLinks: the formats that passed on a real Android phone (T010)', () => {
    const l = externalLinks({ host: 'h:1', path: '/s/G/n.mkv', subtitlePath: '/s/G/sub/2.srt', title: 'أ ب', kind: 'video', itemId: 'f'.repeat(32) });
    expect(l).toEqual({
      url: 'http://h:1/s/G/n.mkv',
      subtitle: 'http://h:1/s/G/sub/2.srt',
      android:
        'intent://h:1/s/G/n.mkv#Intent;scheme=http;type=video/*;package=org.videolan.vlc;S.title=%D8%A3%20%D8%A8;' +
        `S.subtitles_location=http%3A%2F%2Fh%3A1%2Fs%2FG%2Fsub%2F2.srt;S.browser_fallback_url=http%3A%2F%2Fh%3A1%2Fget-vlc%3Fitem%3D${'f'.repeat(32)};end`,
      ios: 'vlc-x-callback://x-callback-url/stream?url=http%3A%2F%2Fh%3A1%2Fs%2FG%2Fn.mkv&sub=http%3A%2F%2Fh%3A1%2Fs%2FG%2Fsub%2F2.srt',
    });
  });

  it('nasFileCheck: found, missing, no answer within the time', async () => {
    const err = (code: string) => async () => Promise.reject(Object.assign(new Error(code), { code }));
    expect(await nasFileCheck({ statImpl: async () => ({}) })('x')).toBe('ok');
    expect(await nasFileCheck({ statImpl: err('ENOENT') })('x')).toBe('missing');
    expect(await nasFileCheck({ statImpl: err('ENOTDIR') })('x')).toBe('missing');
    expect(await nasFileCheck({ statImpl: err('EACCES') })('x')).toBe('down');
    expect(await nasFileCheck({ statImpl: err('EHOSTUNREACH') })('x')).toBe('down');
    const slow = () => new Promise((r) => setTimeout(r, 1000));
    expect(await nasFileCheck({ statImpl: slow, timeoutMs: 30 })('x')).toBe('down');
  });

  it('RateLimiter: a window per address, then a fresh one', () => {
    let t = 0;
    const l = new RateLimiter(2, { now: () => t });
    expect([l.hit('a'), l.hit('a'), l.hit('a'), l.hit('b')]).toEqual([{ ok: true }, { ok: true }, { ok: false, retryAfterS: 60 }, { ok: true }]);
    t = 59_500;
    expect(l.hit('a')).toEqual({ ok: false, retryAfterS: 1 });
    t = 60_000;
    expect(l.hit('a')).toEqual({ ok: true });
  });
});

describe('an episode split from a merged Jellyfin item (T058c)', () => {
  // Jellyfin 12.4: one episode item whose "versions" are the files of the season folder.
  const LIB = id('0').replace(/0$/, '1');
  const SERIES = id('2').replace(/2$/, '3');
  const MERGED = id('a').replace(/a$/, 'b');
  const SRC2 = id('c').replace(/c$/, 'd');
  const SRC3 = id('e').replace(/e$/, '1');
  const dir = NAS('كل جديد\\مسلسل');
  const src = (sid: string, file: string, codec: string) => ({
    Id: sid, Path: `${dir}\\S1\\${file}`, Container: file.split('.').pop(), Bitrate: 1_000_000, RunTimeTicks: 2_400 * 10_000_000,
    MediaStreams: [{ Type: 'Video' as const, Codec: 'h264', Width: 1280, BitDepth: 8 }, { Type: 'Audio' as const, Codec: codec, Index: 1, Language: 'ara' }],
  });
  const merged: BaseItemDto = {
    Id: MERGED, Type: 'Episode', Name: '001', SeriesId: SERIES, IndexNumber: 1, ParentIndexNumber: 0, DateCreated: '2026-11-01T00:00:00Z',
    MediaSources: [src(MERGED, '001.mp4', 'aac'), src(SRC3, '003.mp4', 'aac'), src(SRC2, '002.mkv', 'dts')],
  };
  const series: BaseItemDto = { Id: SERIES, Type: 'Series', Name: 'मीत', Path: dir, DateCreated: '2026-11-01T00:00:00Z' };
  const source: CatalogSource = {
    views: async () => [{ Id: LIB, Name: 'جديد المسلسلات', CollectionType: 'tvshows' }],
    items: async (q = {}) => ({ Items: q.limit === 0 ? [] : [series], TotalRecordCount: 1 }),
    pages: async function* () {
      yield [series];
    },
    seasons: async () => [],
    episodes: async () => [merged],
  };

  async function synced(o: { remux?: RemuxSessions } = {}) {
    const s = setup(o);
    const r = await new CatalogSync(s.db, source, { now: () => NOW_S * 1000 }).run('full', { source: 'admin' });
    expect(r?.status).toBe('ok');
    s.db.prepare("UPDATE sections SET status = 'active' WHERE jf_id = ?").run(LIB);
    return s;
  }

  it('each file is an episode with its own id, numbered from its name, under the folder\'s name', async () => {
    const s = await synced();
    expect(s.db.prepare('SELECT e.jf_id, e.season_no, e.number, e.name FROM episodes e JOIN titles t ON t.id = e.title_id WHERE t.jf_id = ? ORDER BY sort_key').all(SERIES).map((r) => ({ ...r })))
      .toEqual([
        { jf_id: MERGED, season_no: 1, number: 1, name: 'الحلقة 1' },
        { jf_id: SRC2, season_no: 1, number: 2, name: 'الحلقة 2' },
        { jf_id: SRC3, season_no: 1, number: 3, name: 'الحلقة 3' },
      ]);
    expect(s.db.prepare('SELECT name, episode_count, season_count FROM titles WHERE jf_id = ?').get(SERIES)).toEqual({ name: 'مسلسل', episode_count: 3, season_count: 1 });
  });

  it('the title page and the season list serve the seasons made from the files', async () => {
    const s = await synced();
    const t = (await s.app.inject({ method: 'GET', url: `/api/titles/${SERIES}`, headers: { 'x-real-ip': IP } })).json();
    expect(t.seasons).toEqual([{ id: expect.stringMatching(/^[0-9a-f]{32}$/), name: 'الموسم 1', number: 1, episodeCount: 3, posterTag: null }]);
    const se = (await s.app.inject({ method: 'GET', url: `/api/seasons/${t.seasons[0].id}/episodes`, headers: { 'x-real-ip': IP } })).json();
    expect(se.items.map((e: { id: string; number: number }) => [e.id, e.number])).toEqual([[MERGED, 1], [SRC2, 2], [SRC3, 3]]);
  });

  it('route b: the session asks Jellyfin for the merged item with this file as the source', async () => {
    const remux = new FakeRemux();
    const s = await synced({ remux });
    const b = (await play(s, SRC2)).json();
    expect(b.route).toBe('b');
    expect(remux.opened).toMatchObject([{ itemId: MERGED, sourceId: SRC2 }]);
    expect(b.item).toMatchObject({ id: SRC2, titleId: SERIES, name: 'مسلسل - الحلقة 2', durationS: 2400 });
    expect(b.next).toEqual({ id: SRC3, name: 'الحلقة 3' });
  });

  it('route a: the grant is for this file, not the first version of the item', async () => {
    const s = await synced();
    const b = (await play(s, SRC3)).json();
    const fileId = (s.db.prepare('SELECT id FROM media_files WHERE jf_source_id = ?').get(SRC3) as { id: number }).id;
    expect(b.route).toBe('a');
    expect(verifyAs(b.playId, ['f'])).toMatchObject({ ok: true, grant: { id: fileId } });
    expect(b.next).toBeNull();
  });
});
