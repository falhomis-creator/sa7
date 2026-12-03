// T088 — GET /api/playlist/{seasonId}.m3u (contract 3.11, FR-602) and the `playlist` links in the
// answer of POST /api/play (contract 3.9).
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { RateLimiter } from '../../src/lib/rateLimit.js';
import type { Caps } from '../../src/playback/decide.js';
import { playlistTtl, verifyGrant } from '../../src/playback/grants.js';
import { playlistPath } from '../../src/playback/playlist.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';
import { DEFAULT_BLOCKED_AGENTS, type StreamPolicy } from '../../src/stream/authorize.js';

const SECRET = 'p'.repeat(64);
const NOW_S = 1_796_083_200;
const IP = '10.9.67.3';
const HOST = '192.168.76.66';
const id = (c: string) => c.repeat(32);
const SERIES = id('d');
const S1 = id('1');
const S2 = id('2');
const HIDDEN_SEASON = id('3');
const E = (n: number) => n.toString(16).padStart(32, 'e');
const ANDROID: Caps = { containers: ['mp4'], video: ['h264'], audio: ['aac'], hls: 'mse', device: 'android' };
const audio = (index: number, lang: string) => ({ index, codec: 'aac', channels: 2, lang, title: null, default: true });
const sub = (index: number, lang: string, text: boolean) => ({ index, codec: text ? 'subrip' : 'pgssub', lang, title: null, text, external: false, forced: false, default: false });

function seed(db: Db): void {
  const j = (x: unknown) => JSON.stringify(x);
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES (1, '${id('a')}', 'المسلسلات', 'series', 'active'), (2, '${id('b')}', 'بانتظار', 'series', 'pending');
    INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run) VALUES
      (1, '${SERIES}', 1, 'series', 'باب
الحارة', 'x', 0, 'x', 1),
      (2, '${id('c')}', 2, 'series', 'في قسم غير مفعّل', 'x', 0, 'x', 1);
    INSERT INTO seasons (id, jf_id, title_id, number, name, seen_run) VALUES
      (1, '${S1}', 1, 1, 'الموسم 1', 1), (2, '${S2}', 1, 2, 'الموسم 2', 1), (3, '${HIDDEN_SEASON}', 2, 1, 'الموسم 1', 1);
  `);
  const ep = db.prepare('INSERT INTO episodes (id, jf_id, title_id, season_id, season_no, number, name, runtime_s, added_at, sort_key, seen_run) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 1)');
  ep.run(1, E(1), 1, 1, 1, 1, 'الحلقة 1', 2580, 10);
  ep.run(2, E(2), 1, 1, 1, 2, 'العودة', null, 20);
  ep.run(3, E(3), 1, 1, 1, 3, 'الحلقة 3', 2700, 30); // no file
  ep.run(4, E(4), 1, 1, 1, 4, 'الحلقة 4', 2600, 40);
  ep.run(5, E(5), 1, 2, 2, 1, 'الحلقة 1', 2500, 50);
  ep.run(6, E(6), 2, 3, 1, 1, 'الحلقة 1', 2500, 10);
  const file = db.prepare(
    `INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, episode_id, version_index, file_name, nas_path, size, bitrate, duration_s,
       container, video_codec, bit_depth, audio_tracks, subtitle_tracks, seen_run)
     VALUES (?, ?, ?, 1, ?, ?, ?, NULL, 1000, 1000000, ?, ?, 'h264', 8, ?, ?, 1)`,
  );
  file.run(11, id('1').slice(0, 31) + '1', E(1), 1, 0, 'S01E01.mp4', 2581, 'mp4', j([audio(1, 'ara')]), '[]');
  // a foreign episode with an Arabic text subtitle: it goes with the line
  file.run(12, id('1').slice(0, 31) + '2', E(2), 2, 0, 'S01E02.mkv', null, 'mkv', j([audio(1, 'eng')]), j([sub(2, 'eng', true), sub(3, 'ara', true)]));
  // two versions: the first one is in the list
  file.run(14, id('1').slice(0, 31) + '4', E(4), 4, 0, 'S01E04 720.mp4', 2600, 'mp4', j([audio(1, 'eng')]), j([sub(2, 'ara', false)]));
  file.run(15, id('1').slice(0, 31) + '5', E(4), 4, 1, 'S01E04 1080.mkv', 2600, 'mkv', j([audio(1, 'ara')]), '[]');
  file.run(16, id('1').slice(0, 31) + '6', E(5), 5, 0, 'S02E01.mp4', 2500, 'mp4', j([audio(1, 'ara')]), '[]');
  file.run(17, id('1').slice(0, 31) + '7', E(6), 6, 0, 'x.mp4', 2500, 'mp4', j([audio(1, 'ara')]), '[]');
  db.prepare('UPDATE media_files SET title_id = 2 WHERE id = 17').run();
}

const opened: { app: ReturnType<typeof buildApp> }[] = [];
afterEach(async () => {
  for (const s of opened.splice(0)) await s.app.close();
});
function setup(o: { limiter?: RateLimiter } = {}) {
  const db = openDatabase(':memory:');
  migrate(db);
  seed(db);
  const policy: StreamPolicy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
  const app = buildApp({
    db, build: 'test', jellyfinUp: async () => true, syncRunning: () => false, nasHost: '192.168.50.233', grantSecret: SECRET,
    stream: { now: () => NOW_S * 1000, policy: () => policy },
    play: { remux: null, limiter: o.limiter, fileCheck: async () => 'ok' },
  });
  const s = { db, app, policy };
  opened.push(s);
  return s;
}
type S = ReturnType<typeof setup>;
const list = (s: S, path: string, o: { host?: string; ip?: string } = {}) =>
  s.app.inject({ method: 'GET', url: path, remoteAddress: '127.0.0.1', headers: { host: o.host ?? HOST, 'x-real-ip': o.ip ?? IP, 'user-agent': 'VLC/3.0.21 LibVLC/3.0.21' } });
/** The lines of a list, and each episode's grant checked as /s/ would check it. */
function read(body: string) {
  const lines = body.trimEnd().split('\n');
  const urls = lines.filter((l) => l.startsWith('http://'));
  const grants = urls.map((u) => {
    const g = /\/s\/([^/]+)\//.exec(u)?.[1] as string;
    return verifyGrant(SECRET, g, { now: NOW_S, ip: IP, kinds: ['f'] });
  });
  return { lines, urls, grants };
}

describe('the list of a season (contract 3.11)', () => {
  it('every episode with a file, in the order of the series, each with its name, length and own grant for this address', async () => {
    const s = setup();
    const r = await list(s, playlistPath(S1, null));
    expect(r.statusCode).toBe(200);
    expect(r.headers['content-type']).toBe('audio/x-mpegurl; charset=utf-8');
    expect(r.headers['cache-control']).toBe('no-store');
    const { lines, grants } = read(r.body);
    const g = grants.map((x) => (x.ok ? x.grant : null));
    expect(lines[0]).toBe('#EXTM3U');
    // the series' name has a line break in it (a name from Jellyfin): one line in #EXTINF; the file
    // name drops it, as urlName does for /api/play
    expect(lines.slice(1)).toEqual([
      '#EXTINF:2581,باب الحارة - الحلقة 1',
      `http://${HOST}/s/${/\/s\/([^/]+)\//.exec(lines[2] as string)?.[1]}/${encodeURIComponent('بابالحارة-ح1')}.mp4`,
      '#EXTINF:-1,باب الحارة - العودة',
      expect.stringMatching(new RegExp(`^#EXTVLCOPT:sub-file=http://${HOST.replace(/\./g, '\\.')}/s/[^/]+/sub/3\\.srt$`)),
      expect.stringMatching(/\.mkv$/),
      '#EXTINF:2600,باب الحارة - الحلقة 4',
      expect.stringMatching(new RegExp(`/${encodeURIComponent('بابالحارة-ح4')}\\.mp4$`)),
    ]);
    expect(g.map((x) => x?.id)).toEqual([11, 12, 14]);
    expect(g.every((x) => x?.kind === 'f' && x.extra === 0 && x.ip === IP)).toBe(true);
    // the subtitle line uses the same grant as its episode
    expect((lines[4] as string).split('/s/')[1]?.split('/')[0]).toBe((lines[5] as string).split('/s/')[1]?.split('/')[0]);
  });

  it('the grants last what is left of the season plus two hours (an episode of unknown length counts an hour)', async () => {
    const s = setup();
    const { grants } = read((await list(s, playlistPath(S1, null))).body);
    const want = NOW_S + playlistTtl(2581 + 3600 + 2600);
    for (const g of grants) expect(g.ok && g.grant.expires).toBe(want);
    const later = read((await list(s, playlistPath(S1, E(4)))).body);
    expect(later.grants[0]?.ok && later.grants[0].grant.expires).toBe(NOW_S + playlistTtl(2600));
  });

  it('from an episode: that one first, then the rest of the season; the next season is not in it', async () => {
    const s = setup();
    const { grants, lines } = read((await list(s, playlistPath(S1, E(2)))).body);
    expect(grants.map((g) => g.ok && g.grant.id)).toEqual([12, 14]);
    expect(lines[1]).toBe('#EXTINF:-1,باب الحارة - العودة');
  });

  it('a grant is for the address that asked: another one is refused at /s/', async () => {
    const s = setup();
    const { urls } = read((await list(s, playlistPath(S1, null))).body);
    const g = /\/s\/([^/]+)\//.exec(urls[0] as string)?.[1] as string;
    expect(verifyGrant(SECRET, g, { now: NOW_S, ip: '10.9.67.4', kinds: ['f'] })).toMatchObject({ ok: false, status: 403 });
  });

  it.each([
    ['a season not shown (its section is not active)', () => playlistPath(HIDDEN_SEASON, null)],
    ['an unknown season', () => playlistPath(id('9'), null)],
    ['an episode of another season', () => playlistPath(S1, E(5))],
    ['an episode without a file', () => playlistPath(S1, E(3))],
    ['a malformed season', () => '/api/playlist/abc.m3u'],
    ['another extension', () => `/api/playlist/${S1}.m3u8`],
    ['a malformed episode', () => `${playlistPath(S1, null)}?from=xyz`],
  ])('%s: 404', async (_what, path) => {
    expect((await list(setup(), path())).statusCode).toBe(404);
  });

  it('a series hidden by the owner: 404', async () => {
    const s = setup();
    s.db.raw.exec(`INSERT INTO title_overrides (title_jf_id, hidden) VALUES ('${SERIES}', 1)`);
    expect((await list(s, playlistPath(S1, null))).statusCode).toBe(404);
  });

  it('maintenance: 503; a host that is not a host: 400; counted with /api/play (30 a minute per address)', async () => {
    const s = setup({ limiter: new RateLimiter(2, { now: () => NOW_S * 1000 }) });
    s.policy.maintenance = true;
    expect((await list(s, playlistPath(S1, null))).statusCode).toBe(503);
    s.policy.maintenance = false;
    expect((await list(s, playlistPath(S1, null), { host: 'x y' })).statusCode).toBe(400);
    const r = await list(s, playlistPath(S1, null));
    expect(r.statusCode).toBe(429);
    expect(r.headers['retry-after']).toBeTruthy();
  });

  it('dashes in the ids are accepted, as everywhere else', async () => {
    const s = setup();
    const dashed = (x: string) => `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20)}`;
    const r = await list(s, `/api/playlist/${dashed(S1)}.m3u?from=${dashed(E(4))}`);
    expect(r.statusCode).toBe(200);
    expect(read(r.body).grants.map((g) => g.ok && g.grant.id)).toEqual([14]);
  });
});

describe('the play answer gives VLC the season from this episode (contract 3.9)', () => {
  const play = (s: S, item: string) =>
    s.app.inject({
      method: 'POST', url: `/api/play/${item}`, remoteAddress: '127.0.0.1',
      headers: { host: HOST, 'x-real-ip': IP, 'content-type': 'application/json' }, payload: { caps: ANDROID },
    });

  it('an episode: links for VLC to the list, from this episode', async () => {
    const b = (await play(setup(), E(2))).json();
    const url = `http://${HOST}${playlistPath(S1, E(2))}`;
    expect(b.playlist).toEqual({
      url,
      android:
        `intent://${HOST}${playlistPath(S1, E(2))}#Intent;scheme=http;type=video/*;package=org.videolan.vlc;S.title=${encodeURIComponent('باب\nالحارة - العودة')};` +
        `S.browser_fallback_url=${encodeURIComponent(`http://${HOST}/get-vlc?item=${E(2)}`)};end`,
      ios: `vlc-x-callback://x-callback-url/stream?url=${encodeURIComponent(url)}`,
      subtitle: null,
    });
  });

  it('a film has none', async () => {
    const s = setup();
    s.db.raw.exec(`
      INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run) VALUES (9, '${id('f')}', 1, 'movie', 'فيلم', 'x', 0, 'x', 1);
      INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, version_index, file_name, size, duration_s, container, video_codec, audio_tracks, seen_run)
        VALUES (90, '${id('7')}', '${id('f')}', 9, 0, 'f.mp4', 1, 100, 'mp4', 'h264', '[]', 1);
    `);
    expect((await play(s, id('f'))).json().playlist).toBeNull();
  });

  it('an episode outside any season has none', async () => {
    const s = setup();
    s.db.raw.exec('UPDATE episodes SET season_id = NULL WHERE id = 1');
    expect((await play(s, E(1))).json().playlist).toBeNull();
  });
});
