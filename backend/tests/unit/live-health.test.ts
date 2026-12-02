// T080 — The checker of the live channels (FR-1404; data-model "channel_health"): what one look a
// minute makes of a playlist, when an alert opens, and what the owner and a phone then see.

import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { CHECK_INTERVAL_MS, firstVariant, LiveHealth, lookAt, shownStatus, STALE_AFTER_S, STALLED_AFTER } from '../../src/live/health.js';

const NOW = 1_796_083_200; // 2026-12-01T00:00:00Z
const PW = 'كلمة-سر-طويلة 2026';

let db: Db;
let app: ReturnType<typeof buildApp>;
let cookie: string;
let root: string;
let liveDir: string;
let clock = NOW * 1000;
let health: LiveHealth;
let logged: string[];

/** The playlist of a channel as the encoder writes it: the sequence moves with every segment. */
const playlist = (file: string, seq: number, more = '') => writeFileSync(path.join(liveDir, file), `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:4\n#EXT-X-MEDIA-SEQUENCE:${seq}\n#EXTINF:4.0,\nlive_${seq}.ts\n${more}`);
/** One look, a minute after the last. */
const look = () => ((clock += CHECK_INTERVAL_MS), health.check());
const state = (id = 1) => db.prepare('SELECT status, media_sequence AS seq, fail_count AS fails, alert_open AS alert, last_change_at AS moved, checked_at AS checked FROM channel_health WHERE channel_id = ?').get(id) as
  | { status: string; seq: number | null; fails: number; alert: number; moved: number | null; checked: number }
  | undefined;
const addChannel = (name: string, source: string, o: { visible?: boolean; type?: 'local' | 'url' } = {}) =>
  Number((db.prepare('INSERT INTO channels (name, source_type, source, visible, sort_order) VALUES (?, ?, ?, ?, (SELECT coalesce(max(sort_order), 0) + 1 FROM channels)) RETURNING id').get(name, o.type ?? 'local', source, o.visible === false ? 0 : 1) as { id: number }).id);

beforeEach(async () => {
  clock = NOW * 1000;
  logged = [];
  root = mkdtempSync(path.join(tmpdir(), 'sa7-health-'));
  liveDir = path.join(root, 'live');
  mkdirSync(liveDir);
  mkdirSync(path.join(root, 'data'));
  db = openDatabase(':memory:');
  migrate(db);
  setPassword(db, 'fares', PW, NOW * 1000);
  health = new LiveHealth({ db, liveDir: () => liveDir, now: () => clock, log: { info: (m) => logged.push(m), warn: (m) => logged.push(m) } });
  app = buildApp({
    db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false,
    admin: { now: () => clock }, stream: { now: () => clock }, live: { dataDir: path.join(root, 'data'), liveDirInitial: liveDir },
  });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
});
afterEach(async () => {
  health.stop();
  await app.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const admin = (method: 'GET' | 'POST', url: string) => app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) } });
const me = async () => ((await admin('GET', '/api/admin/me')).json() as { alerts: { channelsDown: number } }).alerts.channelsDown;
interface Ch { id: number; name: string; status: string; alert?: boolean; checkedAt?: string | null; lastChangeAt?: string | null }
const panel = async () => ((await admin('GET', '/api/admin/channels')).json() as { channels: Ch[] }).channels;
const phone = async () => ((await app.inject({ url: '/api/live/channels', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3' } })).json() as { channels: Ch[] }).channels;

describe('a channel that runs', () => {
  it('unknown at the first look (nothing to compare with), ok as soon as its sequence has moved', async () => {
    addChannel('beIN 1', 'live1.m3u8');
    playlist('live1.m3u8', 100);
    expect(look()).toEqual({ checked: 1, opened: [] });
    expect(state()).toMatchObject({ status: 'unknown', seq: 100, fails: 0, alert: 0, moved: null });
    playlist('live1.m3u8', 115);
    look();
    expect(state()).toMatchObject({ status: 'ok', seq: 115, fails: 0, alert: 0, moved: clock / 1000, checked: clock / 1000 });
    expect((await phone())[0]).toMatchObject({ status: 'ok' });
    expect((await panel())[0]).toMatchObject({ status: 'ok', alert: false, lastChangeAt: new Date(clock).toISOString() });
    expect(await me()).toBe(0);
    expect(logged).toEqual([]);
  });

  it('an encoder started again counts from a lower number: still moving', () => {
    addChannel('beIN 1', 'live1.m3u8');
    playlist('live1.m3u8', 5000);
    look();
    playlist('live1.m3u8', 3);
    look();
    expect(state()).toMatchObject({ status: 'ok', seq: 3 });
  });
});

describe('a channel that stops', () => {
  beforeEach(() => {
    addChannel('beIN 1', 'live1.m3u8');
    playlist('live1.m3u8', 100);
    look();
    playlist('live1.m3u8', 115);
    look(); // ok
  });

  it('one look without progress changes nothing; the second in a row: stalled, an alert, a line in the log', async () => {
    expect(STALLED_AFTER).toBe(2);
    expect(look().opened).toEqual([]);
    expect(state()).toMatchObject({ status: 'ok', fails: 1, alert: 0 });
    const moved = state()?.moved;
    const r = look();
    expect(r.opened).toEqual([{ id: 1, name: 'beIN 1', status: 'stalled' }]);
    expect(state()).toMatchObject({ status: 'stalled', fails: 2, alert: 1, moved }); // when it last moved is kept
    expect(logged).toEqual(['live channel "beIN 1" (#1) is stalled']);
    expect((await phone())[0]).toMatchObject({ status: 'stalled' });
    expect((await panel())[0]).toMatchObject({ status: 'stalled', alert: true });
    expect(await me()).toBe(1);
  });

  it('a slow minute between two good ones is not a stop', () => {
    look(); // no progress once
    playlist('live1.m3u8', 130);
    look();
    expect(state()).toMatchObject({ status: 'ok', fails: 0, alert: 0 });
  });

  it('still stopped: no second alert, no second log line', () => {
    look();
    look();
    logged.length = 0;
    expect(look().opened).toEqual([]);
    expect(state()).toMatchObject({ status: 'stalled', fails: 3, alert: 1 });
    expect(logged).toEqual([]);
  });

  it('back again: ok at once; the alert stays until the owner has seen it', async () => {
    look();
    look(); // stalled
    playlist('live1.m3u8', 131);
    look();
    expect(state()).toMatchObject({ status: 'ok', fails: 0, alert: 1 });
    expect((await phone())[0]).toMatchObject({ status: 'ok' });
    expect(await me()).toBe(1);
    expect((await panel())[0]).toMatchObject({ status: 'ok', alert: true });
  });

  it('"seen" closes every alert; a channel still stopped stays marked, and stops again later: a new alert', async () => {
    look();
    look(); // stalled, alert
    const r = await admin('POST', '/api/admin/channels/alerts/seen');
    expect(r.statusCode).toBe(200);
    expect((r.json() as { channels: Ch[] }).channels[0]).toMatchObject({ status: 'stalled', alert: false });
    expect(await me()).toBe(0);
    look(); // still stopped: nothing new
    expect(await me()).toBe(0);
    playlist('live1.m3u8', 200);
    look(); // back
    look();
    expect(look().opened).toEqual([{ id: 1, name: 'beIN 1', status: 'stalled' }]);
    expect(await me()).toBe(1);
  });

  it('a playlist that says it has ended is a stop even if its number changed', () => {
    playlist('live1.m3u8', 116, '#EXT-X-ENDLIST\n');
    look();
    playlist('live1.m3u8', 117, '#EXT-X-ENDLIST\n');
    expect(look().opened).toHaveLength(1);
    expect(state()).toMatchObject({ status: 'stalled' });
  });
});

describe('a file that is not there', () => {
  it('missing at the first look, with an alert; when it returns: unknown, then ok once it moves', async () => {
    addChannel('الجزيرة', 'live2.m3u8');
    expect(look().opened).toEqual([{ id: 1, name: 'الجزيرة', status: 'missing' }]);
    expect(state()).toMatchObject({ status: 'missing', seq: null, alert: 1 });
    expect((await phone())[0]).toMatchObject({ status: 'missing' });
    playlist('live2.m3u8', 1);
    look();
    expect(state()).toMatchObject({ status: 'unknown', seq: 1, fails: 0 });
    playlist('live2.m3u8', 9);
    look();
    expect(state()).toMatchObject({ status: 'ok', alert: 1 });
  });

  it('a running channel whose file is deleted: missing at once, one alert; from stalled to missing: no second alert', () => {
    addChannel('beIN 1', 'live1.m3u8');
    playlist('live1.m3u8', 1);
    look();
    look();
    expect(look().opened).toHaveLength(1); // stalled
    rmSync(path.join(liveDir, 'live1.m3u8'));
    expect(look().opened).toEqual([]);
    expect(state()).toMatchObject({ status: 'missing', alert: 1, seq: null });
  });

  it('a file that returns with another number but does not move is not "ok": what was known before it went is not compared', () => {
    addChannel('beIN 1', 'live1.m3u8');
    playlist('live1.m3u8', 500);
    look();
    playlist('live1.m3u8', 501);
    look(); // ok at 501
    rmSync(path.join(liveDir, 'live1.m3u8'));
    look(); // missing
    playlist('live1.m3u8', 7); // put back, and left as it is
    look();
    expect(state()).toMatchObject({ status: 'unknown', seq: 7 });
    look();
    look();
    expect(state()).toMatchObject({ status: 'stalled' });
  });

  it('the whole live folder gone: every local channel is missing', () => {
    addChannel('أ', 'live1.m3u8');
    addChannel('ب', 'live2.m3u8');
    rmSync(liveDir, { recursive: true });
    expect(look().opened.map((o) => o.status)).toEqual(['missing', 'missing']);
  });
});

describe('what is not judged', () => {
  it('a hidden channel is looked at but raises no alert', async () => {
    addChannel('مخفية', 'live1.m3u8', { visible: false });
    expect(look()).toEqual({ checked: 1, opened: [] });
    expect(state()).toMatchObject({ status: 'missing', alert: 0 });
    expect(await me()).toBe(0);
    expect((await panel())[0]).toMatchObject({ status: 'missing', alert: false });
  });

  it('a channel at an outside address is not looked at: unknown, no row, no alert', async () => {
    addChannel('خارجية', 'http://10.0.0.5/hls/a.m3u8', { type: 'url' });
    expect(look()).toEqual({ checked: 0, opened: [] });
    expect(state()).toBeUndefined();
    expect((await phone())[0]).toMatchObject({ status: 'unknown' });
  });

  it('a file that cannot be read this instant says nothing: the state and its time stay', () => {
    addChannel('beIN 1', 'live1.m3u8');
    playlist('live1.m3u8', 1);
    look();
    playlist('live1.m3u8', 2);
    look();
    const before = state();
    rmSync(path.join(liveDir, 'live1.m3u8'));
    mkdirSync(path.join(liveDir, 'live1.m3u8')); // reading it fails with something other than "not there"
    expect(look()).toEqual({ checked: 0, opened: [] });
    expect(state()).toEqual(before);
  });

  it('a state older than five minutes (the checker is not running) is shown as unknown, to the owner and to phones', async () => {
    addChannel('beIN 1', 'live1.m3u8');
    playlist('live1.m3u8', 1);
    look();
    playlist('live1.m3u8', 2);
    look();
    clock += STALE_AFTER_S * 1000;
    expect((await phone())[0]).toMatchObject({ status: 'ok' });
    clock += 1000;
    expect((await phone())[0]).toMatchObject({ status: 'unknown' });
    expect((await panel())[0]).toMatchObject({ status: 'unknown' });
    expect(shownStatus('stalled', NOW, NOW + STALE_AFTER_S)).toBe('stalled');
    expect(shownStatus('stalled', NOW, NOW + STALE_AFTER_S + 1)).toBe('unknown');
    expect(shownStatus(null, null, NOW)).toBe('unknown');
  });
});

describe('lookAt', () => {
  it('reads the media sequence; without the tag, the second the file was written', () => {
    playlist('a.m3u8', 4521);
    expect(lookAt(path.join(liveDir, 'a.m3u8'))).toEqual({ kind: 'found', marker: 4521, ended: false });
    writeFileSync(path.join(liveDir, 'b.m3u8'), '#EXTM3U\n#EXTINF:4,\nx.ts\n#EXT-X-ENDLIST\n');
    utimesSync(path.join(liveDir, 'b.m3u8'), NOW, NOW + 77);
    expect(lookAt(path.join(liveDir, 'b.m3u8'))).toEqual({ kind: 'found', marker: NOW + 77, ended: true });
    writeFileSync(path.join(liveDir, 'c.m3u8'), '#EXTM3U\r\n#EXT-X-MEDIA-SEQUENCE: 12 \r\n'); // Windows line ends, spaces
    expect(lookAt(path.join(liveDir, 'c.m3u8'))).toMatchObject({ marker: 12 });
    expect(lookAt(path.join(liveDir, 'none.m3u8'))).toEqual({ kind: 'missing' });
    expect(lookAt(path.join(liveDir, 'a.m3u8', 'x'))).toEqual({ kind: 'missing' }); // under a file
  });

  it('a channel that just started is seen moving while its list fills (the first number stays 0)', () => {
    const filling = (n: number) => writeFileSync(path.join(liveDir, 'new.m3u8'), `#EXTM3U\n#EXT-X-TARGETDURATION:10\n#EXT-X-MEDIA-SEQUENCE:0\n${Array.from({ length: n }, (_, i) => `#EXTINF:10.0,\nnew_${i}.ts\n`).join('')}`);
    filling(1);
    expect(lookAt(path.join(liveDir, 'new.m3u8'))).toMatchObject({ marker: 0 });
    filling(4);
    expect(lookAt(path.join(liveDir, 'new.m3u8'))).toMatchObject({ marker: 3 });
    addChannel('جديدة', 'new.m3u8');
    filling(2);
    look();
    filling(6);
    look();
    expect(state()).toMatchObject({ status: 'ok', seq: 5, fails: 0 });
    // full list: from here the first number moves and the count stays
    writeFileSync(path.join(liveDir, 'new.m3u8'), `#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:1\n${Array.from({ length: 6 }, (_, i) => `#EXTINF:10.0,\nnew_${i + 1}.ts\n`).join('')}`);
    look();
    expect(state()).toMatchObject({ status: 'ok', seq: 6, fails: 0 });
  });

  it('a master playlist is judged by the first quality it lists, once', () => {
    const master = (name: string, ...lines: string[]) => writeFileSync(path.join(liveDir, name), ['#EXTM3U', ...lines, ''].join('\r\n'));
    master('m.m3u8', '#EXT-X-STREAM-INF:BANDWIDTH=2000000,RESOLUTION=1280x720', '# a note', 'm_720.m3u8', '#EXT-X-STREAM-INF:BANDWIDTH=800000', 'm_360.m3u8');
    playlist('m_720.m3u8', 900);
    playlist('m_360.m3u8', 5);
    expect(lookAt(path.join(liveDir, 'm.m3u8'))).toEqual({ kind: 'found', marker: 900, ended: false });
    // the quality is not there: the channel cannot play
    master('gone.m3u8', '#EXT-X-STREAM-INF:BANDWIDTH=1', 'nothing_here.m3u8');
    expect(lookAt(path.join(liveDir, 'gone.m3u8'))).toEqual({ kind: 'missing' });
    // a quality somewhere else (another folder, another server) is not followed: the file's own time, as before
    for (const [i, where] of ['sub/m_720.m3u8', '../m_720.m3u8', 'http://tv.example/m_720.m3u8', 'm_720.ts'].entries()) {
      master(`far${i}.m3u8`, '#EXT-X-STREAM-INF:BANDWIDTH=1', where);
      utimesSync(path.join(liveDir, `far${i}.m3u8`), NOW, NOW + 5);
      expect(lookAt(path.join(liveDir, `far${i}.m3u8`))).toEqual({ kind: 'found', marker: NOW + 5, ended: false });
    }
    // a master that lists a master: followed once only
    master('loop.m3u8', '#EXT-X-STREAM-INF:BANDWIDTH=1', 'loop.m3u8');
    utimesSync(path.join(liveDir, 'loop.m3u8'), NOW, NOW + 9);
    expect(lookAt(path.join(liveDir, 'loop.m3u8'))).toEqual({ kind: 'found', marker: NOW + 9, ended: false });
    expect(firstVariant('#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:3\n#EXTINF:4,\nx.ts\n')).toBeNull();
  });

  it('a channel with qualities: working while its first quality moves, stopped when it does not', () => {
    addChannel('بجودات', 'm.m3u8');
    writeFileSync(path.join(liveDir, 'm.m3u8'), '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2000000\nm_720.m3u8\n');
    playlist('m_720.m3u8', 10);
    look();
    playlist('m_720.m3u8', 20);
    look();
    expect(state()).toMatchObject({ status: 'ok', seq: 20 });
    look();
    look();
    expect(state()).toMatchObject({ status: 'stalled' });
  });

  it('a channel without the tag is judged by the time its file was written', () => {
    addChannel('بلا رقم', 'b.m3u8');
    const f = path.join(liveDir, 'b.m3u8');
    writeFileSync(f, '#EXTM3U\n#EXTINF:4,\nx.ts\n');
    utimesSync(f, NOW, NOW);
    look();
    utimesSync(f, NOW, NOW + 30);
    look();
    expect(state()).toMatchObject({ status: 'ok' });
    look();
    look();
    expect(state()).toMatchObject({ status: 'stalled', alert: 1 });
  });
});

describe('the routes', () => {
  it('"seen" is the owner\'s only: a phone gets 403, and without the admin header nothing closes', async () => {
    addChannel('beIN 1', 'live1.m3u8');
    look(); // missing, alert
    const fromPhone = await app.inject({ method: 'POST', url: '/api/admin/channels/alerts/seen', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3', cookie, 'x-sa7-admin': '1' } });
    expect(fromPhone.statusCode).toBe(403);
    const noHeader = await app.inject({ method: 'POST', url: '/api/admin/channels/alerts/seen', remoteAddress: '127.0.0.1', headers: { cookie } });
    expect(noHeader.statusCode).toBe(403);
    expect(await me()).toBe(1);
  });

  it('start and stop: a first look after a moment, then one each interval; none after stop', async () => {
    addChannel('beIN 1', 'live1.m3u8');
    playlist('live1.m3u8', 1);
    health.start(40, 5);
    await new Promise((r) => setTimeout(r, 25));
    expect(state()).toMatchObject({ status: 'unknown', seq: 1 });
    playlist('live1.m3u8', 2);
    await new Promise((r) => setTimeout(r, 60));
    expect(state()).toMatchObject({ status: 'ok' });
    health.stop();
    const checked = state()?.checked;
    clock += 60_000;
    await new Promise((r) => setTimeout(r, 90));
    expect(state()?.checked).toBe(checked);
  });

  it('a failure inside a round is logged and the next round still runs', () => {
    addChannel('beIN 1', 'live1.m3u8');
    playlist('live1.m3u8', 1);
    const broken = new LiveHealth({ db, liveDir: () => { throw new Error('boom'); }, now: () => clock, log: { info: () => undefined, warn: (m) => logged.push(m) } });
    expect(broken.check()).toEqual({ checked: 0, opened: [] });
    expect(logged).toEqual(['live channels check failed: boom']);
    expect(look().checked).toBe(1);
  });
});
