// T113 — The statistics page (FR-009; contract 6.7 "لوحة الإحصاءات", decisions ن1–ن8):
// who plays now (stats/now.ts), nginx's access log (stats/nginxLog.ts), and the numbers of a range
// (stats/dashboard.ts) behind GET /api/admin/stats.

import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { issueGrant } from '../../src/playback/grants.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';
import { periodStats, RANGES, TOP_INCOMPATIBLE, yemenMidnightS, type Stats } from '../../src/stats/dashboard.js';
import { AccessLog, KEEP_DAYS, parseLine, pathKind, Rejections, STALE_MS, TOP_ADDRESSES } from '../../src/stats/nginxLog.js';
import { Activity, OPEN_MAX, OPEN_MAX_MS, RECENT_MS, requestIdOf } from '../../src/stats/now.js';
import { DEFAULT_BLOCKED_AGENTS, type HlsSource, type StreamPolicy } from '../../src/stream/authorize.js';

const NOW_S = 1_796_083_200; // 2026-12-01T00:00:00Z = 03:00 in Yemen, Tuesday 2026-12-01
const id = (n: number) => n.toString(16).padStart(32, '0');
const rid = (n: number) => n.toString(16).padStart(32, 'a');
const PW = 'a-long-password-1';
const SECRET = 's'.repeat(64);

/** One access.log line as log_format sa7 writes it. */
function line(o: { ip?: string; at?: string; path?: string; status?: number; ua?: string; id?: string | null } = {}): string {
  const tail = o.id === null ? '' : ` ${o.id ?? rid(1)}`;
  return `${o.ip ?? '10.9.67.3'} [${o.at ?? '2026-12-01T03:00:00+03:00'}] "GET ${o.path ?? '/s/AbC123~/x.mp4'}" ${o.status ?? 206} 1048576 12.004 "${o.ua ?? 'Mozilla/5.0 (Linux; Android 14)'}"${tail}\n`;
}

// ------------------------------------------------------------------ who plays now
describe('Activity: who plays now (ن1)', () => {
  let ms = NOW_S * 1000;
  const a = () => new Activity({ now: () => ms });
  beforeEach(() => (ms = NOW_S * 1000));

  it('an address counts for two minutes after its last request, once whatever its requests', () => {
    const act = a();
    act.seen('play', '10.0.0.1');
    act.seen('play', '10.0.0.1');
    act.seen('play', '10.0.0.2');
    expect(act.count('play', true)).toBe(2);
    ms += RECENT_MS;
    expect(act.count('play', true)).toBe(2);
    ms += 1;
    expect(act.count('play', true)).toBe(0);
  });

  it('a new request keeps the address counted from its own time', () => {
    const act = a();
    act.seen('play', '10.0.0.1');
    act.seen('play', '10.0.0.2');
    ms += 100_000;
    act.seen('play', '10.0.0.1');
    ms += 60_000;
    expect(act.count('play', true)).toBe(1);
  });

  it('an open file request counts until nginx logs its end, not only two minutes', () => {
    const act = a();
    act.seen('play', '10.0.0.1', rid(1));
    ms += 3600_000; // an hour into the film, one request
    expect(act.count('play', true)).toBe(1);
    act.finished(rid(1));
    expect(act.count('play', true)).toBe(0);
    expect(act.openCount).toBe(0);
  });

  it('without the log (exact = false) the open requests are not counted', () => {
    const act = a();
    act.seen('play', '10.0.0.1', rid(1));
    expect(act.count('play', false)).toBe(1); // still recent
    ms += RECENT_MS + 1;
    expect(act.count('play', false)).toBe(0);
    expect(act.count('play', true)).toBe(1);
  });

  it(`an open request is forgotten after ${OPEN_MAX_MS / 3600_000} hours, and memory stays bounded`, () => {
    const act = a();
    act.seen('play', '10.0.0.1', rid(1));
    ms += OPEN_MAX_MS;
    expect(act.count('play', true)).toBe(1);
    ms += 1;
    expect(act.count('play', true)).toBe(0);
    expect(act.openCount).toBe(0);
    for (let n = 0; n < OPEN_MAX + 5; n++) act.seen('play', `10.1.${n >> 8}.${n & 255}`, n.toString(16).padStart(32, '0'));
    expect(act.openCount).toBe(OPEN_MAX);
  });

  it('playing and downloading are counted apart; ids that are not nginx ids open nothing', () => {
    const act = a();
    act.seen('download', '10.0.0.5', rid(5));
    act.seen('play', '10.0.0.6', 'not-an-id');
    expect(act.count('download', true)).toBe(1);
    expect(act.count('play', true)).toBe(1);
    expect(act.openCount).toBe(1);
    ms += RECENT_MS + 1;
    expect([act.count('play', true), act.count('download', true)]).toEqual([0, 1]);
    act.finished(rid(9)); // unknown: nothing happens
    expect(act.openCount).toBe(1);
  });

  it('requestIdOf: X-Sa7-Request when it is 32 hex characters', () => {
    expect(requestIdOf({ 'x-sa7-request': rid(1) })).toBe(rid(1));
    expect(requestIdOf({ 'x-sa7-request': [rid(2), rid(3)] })).toBe(rid(2));
    expect(requestIdOf({ 'x-sa7-request': 'ABCDEF'.repeat(6).slice(0, 32) })).toBeNull();
    expect(requestIdOf({ 'x-sa7-request': `${rid(1)}0` })).toBeNull();
    expect(requestIdOf({})).toBeNull();
  });
});

// ------------------------------------------------------------------ nginx's log
describe('parseLine and pathKind', () => {
  it('reads the line of log_format sa7, with and without $request_id', () => {
    expect(parseLine(line({ status: 429 }).trimEnd())).toEqual({
      ip: '10.9.67.3', atMs: Date.parse('2026-12-01T00:00:00Z'), method: 'GET', path: '/s/AbC123~/x.mp4', status: 429, bytes: 1048576, requestId: rid(1),
    });
    expect(parseLine(line({ id: null }).trimEnd())?.requestId).toBeNull();
  });

  it('a User-Agent with an escaped quote, an Arabic name in the path', () => {
    const l = parseLine(line({ ua: 'VLC \\"3.0\\" LibVLC', path: '/dl/AbC123~/%D9%81%D9%8A%D9%84%D9%85.mp4' }).trimEnd());
    expect(l).toMatchObject({ path: '/dl/AbC123~/%D9%81%D9%8A%D9%84%D9%85.mp4', requestId: rid(1) });
  });

  it('anything else is not a line', () => {
    for (const bad of ['', 'garbage', line().trimEnd().replace('[2026', '[x2026'), line().trimEnd().replace(' 206 ', ' 2060 '), `${line().trimEnd()}z`]) {
      expect(parseLine(bad)).toBeNull();
    }
  });

  it('/s/ is viewing, /dl/ downloading, the probe and the rest nothing', () => {
    expect(['/s/x/y.mp4', '/dl/x/y.mp4', '/s/_probe/file', '/api/play/1', '/live/live1.m3u8', '/sx'].map(pathKind)).toEqual(['stream', 'download', null, null, null, null]);
  });
});

describe('Rejections', () => {
  it('sums from a day on, the addresses refused most first, at most ten', () => {
    const r = new Rejections();
    r.add('2026-11-30', 'stream', '10.0.0.1');
    for (let n = 0; n < 3; n++) r.add('2026-12-01', 'stream', '10.0.0.2');
    r.add('2026-12-01', 'download', '10.0.0.2');
    r.add('2026-12-01', 'download', '10.0.0.3');
    expect(r.sum('2026-12-01')).toEqual({ stream: 3, download: 2, addresses: [{ ip: '10.0.0.2', count: 4 }, { ip: '10.0.0.3', count: 1 }] });
    r.add('2026-11-29', 'stream', '10.0.0.0');
    // equal counts: by address, not by the day they came
    expect(r.sum('2026-11-29').addresses.map((a) => a.ip)).toEqual(['10.0.0.2', '10.0.0.0', '10.0.0.1', '10.0.0.3']);
    for (let n = 0; n < 15; n++) r.add('2026-12-01', 'stream', `10.2.0.${n}`);
    expect(r.sum('2026-12-01').addresses).toHaveLength(TOP_ADDRESSES);
    r.prune('2026-12-01');
    expect(r.sum('2026-01-01').stream).toBe(18);
  });
});

describe('AccessLog', () => {
  let dir: string;
  let file: string;
  let ms = NOW_S * 1000;
  beforeEach(() => {
    ms = NOW_S * 1000;
    dir = mkdtempSync(path.join(tmpdir(), 'sa7-log-'));
    file = path.join(dir, 'access.log');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const make = (o: { activity?: Activity; errors?: string[] } = {}) =>
    new AccessLog({ file, autoPoll: false, now: () => ms, activity: o.activity, onError: (m) => o.errors?.push(m) });

  it('counts the 429s of /s/ and /dl/ per Yemen day, nothing else', async () => {
    writeFileSync(
      file,
      [
        line({ status: 429 }),
        line({ status: 429, path: '/dl/AbC123~/x.mp4', ip: '10.9.1.3' }),
        line({ status: 429, path: '/api/play/1' }), // the backend's own limit: not nginx's
        line({ status: 429, path: '/s/_probe/file' }),
        line({ status: 206 }),
        line({ status: 403 }),
        line({ status: 404, path: '/dl/AbC123~/x.mp4' }),
        line({ status: 499 }),
        line({ status: 503 }),
        line({ status: 429, at: '2026-11-30T20:59:59Z' }), // 23:59:59 in Yemen: yesterday
        line({ status: 429, at: '2026-11-30T21:00:00Z' }), // midnight in Yemen: today
      ].join(''),
    );
    const log = make();
    await log.poll();
    expect(log.healthy).toBe(true);
    expect(log.rejections.sum('2026-12-01')).toEqual({ stream: 2, download: 1, addresses: [{ ip: '10.9.67.3', count: 2 }, { ip: '10.9.1.3', count: 1 }] });
    expect(log.rejections.sum('2026-11-30').stream).toBe(3);
  });

  it('reads only what was added, and a line cut between two reads once', async () => {
    writeFileSync(file, line({ status: 429 }));
    const log = make();
    await log.poll();
    // nginx writes bytes outside ASCII as \xHH: an Arabic User-Agent is plain ASCII in the file
    const bytes = Buffer.from(line({ status: 429, ua: 'Dalvik \\xD9\\x85' }));
    const cut = bytes.indexOf('Dalvik') + 3;
    appendFileSync(file, bytes.subarray(0, cut));
    await log.poll();
    expect(log.rejections.sum('2026-12-01').stream).toBe(1);
    appendFileSync(file, bytes.subarray(cut));
    await log.poll();
    await log.poll();
    expect(log.rejections.sum('2026-12-01').stream).toBe(2);
  });

  it('Windows line ends are read too', async () => {
    writeFileSync(file, line({ status: 429 }).replace('\n', '\r\n'));
    const log = make();
    await log.poll();
    expect(log.rejections.sum('2026-12-01').stream).toBe(1);
  });

  it('ends the open requests whose line is written, whatever the status', async () => {
    const activity = new Activity({ now: () => ms });
    activity.seen('play', '10.9.67.3', rid(1));
    activity.seen('play', '10.9.67.4', rid(2));
    activity.seen('download', '10.9.67.5', rid(3));
    writeFileSync(file, line({ id: rid(1), status: 499 }) + line({ id: rid(3), status: 200, path: '/dl/x/y' }) + line({ id: rid(2), path: '/api/home' }));
    await make({ activity }).poll();
    expect(activity.openCount).toBe(1); // the /api/ line ends nothing
  });

  it('T130.1: a play request ends at the time of its line, and the watching it gave counts up to then', async () => {
    const activity = new Activity({ now: () => ms });
    activity.watch.setTrustOpen(() => true);
    activity.seen('play', '10.9.67.3', rid(1));
    // its line says it ended 100 seconds later; the log is read 5 minutes later
    writeFileSync(file, line({ id: rid(1), status: 206, at: new Date((NOW_S + 100) * 1000).toISOString().replace('.000Z', 'Z') }));
    ms += 300_000;
    await make({ activity }).poll();
    expect(activity.openCount).toBe(0);
    expect(activity.watch.watchedS('10.9.67.3')).toBe(100);
  });

  it('a file shorter than what was read (rotated or emptied) is read from its start, and the counts stay', async () => {
    writeFileSync(file, line({ status: 429 }) + line({ status: 429 }));
    const log = make();
    await log.poll();
    writeFileSync(file, line({ status: 429, path: '/dl/a/b' }));
    await log.poll();
    expect(log.rejections.sum('2026-12-01')).toMatchObject({ stream: 2, download: 1 });
  });

  it('no file: not healthy, said once, read when it comes', async () => {
    const errors: string[] = [];
    const log = make({ errors });
    await log.poll();
    await log.poll();
    expect(log.healthy).toBe(false);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^nginx access log not read: /);
    writeFileSync(file, line({ status: 429 }));
    await log.poll();
    expect(log.healthy).toBe(true);
    expect(log.rejections.sum('2026-12-01').stream).toBe(1);
  });

  it(`not read for ${STALE_MS / 1000} seconds: no longer healthy`, async () => {
    writeFileSync(file, '');
    const log = make();
    await log.poll();
    ms += STALE_MS;
    expect(log.healthy).toBe(true);
    ms += 1;
    expect(log.healthy).toBe(false);
    expect(new AccessLog({ file: null, autoPoll: false }).healthy).toBe(false);
  });

  it(`lines older than ${KEEP_DAYS} days are not kept`, async () => {
    writeFileSync(file, line({ status: 429, at: '2026-10-25T12:00:00+03:00' }) + line({ status: 429, at: '2026-11-02T12:00:00+03:00' }));
    const log = make();
    await log.poll();
    expect(log.rejections.sum('2000-01-01').stream).toBe(1);
  });

  it('at start, the copies turned by the daily upkeep (T114) in the last 31 days too, each once (ل6)', async () => {
    const at = (d: string) => `2026-${d}T12:00:00+03:00`;
    writeFileSync(path.join(dir, 'access.log-2026-10-30'), line({ status: 429, at: at('10-30') })); // read, then pruned: too old
    writeFileSync(path.join(dir, 'access.log-2026-11-28'), line({ status: 429, at: at('11-28') }));
    writeFileSync(path.join(dir, 'access.log-2026-11-28-2'), line({ status: 429, at: at('11-28') }) + line({ status: 429, at: at('11-28'), path: '/dl/a/b' }));
    writeFileSync(path.join(dir, 'error.log-2026-11-29'), line({ status: 429, at: at('11-29') })); // not the access log
    writeFileSync(path.join(dir, 'access.log.1'), line({ status: 429, at: at('11-29') })); // not a name the upkeep gives
    writeFileSync(path.join(dir, 'access.log-2026-11-29.bak'), line({ status: 429, at: at('11-29') })); // nor this
    writeFileSync(file, line({ status: 429 }));
    const log = make();
    await log.poll();
    await log.poll();
    expect(log.rejections.sum('2026-11-01')).toMatchObject({ stream: 3, download: 1 });
  });

  it('turned while running: the end of the old file from its new name, then the new file from its start (ل6)', async () => {
    const activity = new Activity({ now: () => ms });
    activity.seen('play', '10.9.67.3', rid(7));
    writeFileSync(file, line({ status: 429 }));
    const log = make({ activity });
    await log.poll();
    appendFileSync(file, line({ status: 429 }) + line({ id: rid(7), status: 200 })); // written before the turn, not read yet
    renameSync(file, path.join(dir, 'access.log-2026-12-01'));
    writeFileSync(file, line({ status: 429, path: '/dl/a/b' }));
    await log.poll();
    expect(log.rejections.sum('2026-12-01')).toMatchObject({ stream: 2, download: 1 });
    expect(activity.openCount).toBe(0);
    await log.poll();
    expect(log.rejections.sum('2026-12-01')).toMatchObject({ stream: 2, download: 1 });
  });

  it('two reads at once are one read', async () => {
    writeFileSync(file, line({ status: 429 }));
    const log = make();
    await Promise.all([log.poll(), log.poll()]);
    expect(log.rejections.sum('2026-12-01').stream).toBe(1);
  });
});

// ------------------------------------------------------------------ the numbers of a range
/** Sections 1 (films, renamed), 2 (series), 3 (hidden); works of every compat; two channels. */
function seed(db: Db): void {
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, display_name, kind, status) VALUES
      (1, '${id(0xa1)}', 'arabic', 'الأفلام العربية', 'movies', 'active'),
      (2, '${id(0xa2)}', 'المسلسلات', NULL, 'series', 'active'),
      (3, '${id(0xa3)}', 'قسم مخفي', NULL, 'movies', 'hidden');
    INSERT INTO channels (id, name, source_type, source) VALUES (1, 'قناة 1', 'local', 'live1.m3u8'), (2, 'قناة 2', 'local', 'live2.m3u8');
  `);
  const t = db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, compat, added_at, search_text, seen_run) VALUES (?, ?, ?, ?, ?, 'x', ?, 0, 'x', 1)`);
  t.run(1, id(1), 1, 'movie', 'فيلم متوافق', 'web');
  t.run(2, id(2), 1, 'movie', 'فيلم VLC', 'vlc');
  t.run(3, id(3), 2, 'series', 'مسلسل بتحويل', 'remux');
  t.run(4, id(4), 1, 'movie', 'فيلم HEVC', 'device');
  t.run(5, id(5), 1, 'movie', 'لم يُقرأ', 'unknown');
  t.run(6, id(6), 3, 'movie', 'في قسم مخفي', 'vlc');
}
const view = (db: Db, title: number, hash: string, device: string, route: string, ago = 600) =>
  db.prepare('INSERT INTO view_events (title_jf_id, client_hash, device, route, started_at) VALUES (?, ?, ?, ?, ?)').run(id(title), hash, device, route, NOW_S - ago);
const live = (db: Db, channel: number, hash: string, device: string, ago = 600) =>
  db.prepare('INSERT INTO live_views (channel_id, client_hash, device, started_at) VALUES (?, ?, ?, ?)').run(channel, hash, device, NOW_S - ago);

describe('periodStats', () => {
  let db: Db;
  beforeEach(() => {
    db = openDatabase(':memory:');
    migrate(db);
    seed(db);
  });
  afterEach(() => db.close());
  const today = () => periodStats(db, yemenMidnightS('2026-12-01'));

  it('devices, not events (d2): one address all day counts once; works and live apart and together', () => {
    for (const ago of [60, 1800, 3600]) view(db, 1, 'h1', 'android', 'a', ago);
    view(db, 2, 'h2', 'ios', 'c');
    live(db, 1, 'h1', 'android');
    live(db, 1, 'h3', 'desktop');
    live(db, 1, 'h3', 'desktop', 120);
    expect(today().viewers).toEqual({ titles: 2, live: 2, all: 3 });
    expect(today().devices).toEqual({ android: 1, ios: 1, desktop: 1, other: 0 });
  });

  it('routes and routes per device: one device in each route it used (ن4)', () => {
    view(db, 1, 'h1', 'android', 'a');
    view(db, 2, 'h1', 'android', 'c');
    view(db, 3, 'h2', 'android', 'b');
    view(db, 1, 'h3', 'ios', 'a');
    view(db, 1, 'h3', 'ios', 'a', 900);
    const s = today();
    expect(s.routes).toEqual({ a: 2, b: 1, c: 1 });
    expect(s.routesByDevice).toEqual({ android: { a: 1, b: 1, c: 1 }, ios: { a: 1, b: 0, c: 0 }, desktop: { a: 0, b: 0, c: 0 }, other: { a: 0, b: 0, c: 0 } });
  });

  it('the range starts at midnight in Yemen (ن3)', () => {
    view(db, 1, 'before', 'android', 'a', 3 * 3600 + 1); // 23:59:59 yesterday in Yemen
    view(db, 1, 'midnight', 'android', 'a', 3 * 3600); // 00:00:00
    expect(today().viewers.titles).toBe(1);
    expect(periodStats(db, yemenMidnightS('2026-11-30')).viewers.titles).toBe(2);
    expect(yemenMidnightS('2026-12-01')).toBe(NOW_S - 3 * 3600);
  });

  it('works not playing in every browser: remux, device and vlc; not web, not unknown; hidden ones too (ن5)', () => {
    for (const h of ['h1', 'h2', 'h3']) view(db, 2, h, 'android', h === 'h1' ? 'a' : 'c');
    view(db, 2, 'h2', 'android', 'c', 1200); // h2 again: still one device
    for (const h of ['h1', 'h2', 'h3', 'h4']) view(db, 3, h, 'ios', 'b');
    view(db, 4, 'h1', 'ios', 'a');
    view(db, 6, 'h5', 'android', 'c');
    for (const h of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']) view(db, 1, h, 'android', 'a');
    for (const h of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']) view(db, 5, h, 'android', 'c');
    expect(today().topIncompatible).toEqual([
      { id: id(3), name: 'مسلسل بتحويل', sectionName: 'المسلسلات', compat: 'remux', devices: 4, viaVlc: 0 },
      { id: id(2), name: 'فيلم VLC', sectionName: 'الأفلام العربية', compat: 'vlc', devices: 3, viaVlc: 2 },
      { id: id(6), name: 'في قسم مخفي', sectionName: 'قسم مخفي', compat: 'vlc', devices: 1, viaVlc: 1 },
      { id: id(4), name: 'فيلم HEVC', sectionName: 'الأفلام العربية', compat: 'device', devices: 1, viaVlc: 0 },
    ]);
  });

  it(`at most ${TOP_INCOMPATIBLE}, the most devices first; a work gone from the catalogue is not in it`, () => {
    const t = db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, compat, added_at, search_text, seen_run) VALUES (?, ?, 1, 'movie', ?, 'x', 'vlc', 0, 'x', 1)`);
    for (let n = 100; n < 125; n++) {
      t.run(n, id(n), `فيلم ${n}`);
      view(db, n, `h${n}`, 'android', 'c');
    }
    view(db, 124, 'other', 'android', 'c');
    view(db, 999, 'h1', 'android', 'c'); // no such work any more
    const top = today().topIncompatible;
    expect(top).toHaveLength(TOP_INCOMPATIBLE);
    expect(top[0]).toMatchObject({ name: 'فيلم 124', devices: 2 });
    expect(top.slice(1).map((x) => x.name)).toEqual(Array.from({ length: TOP_INCOMPATIBLE - 1 }, (_, i) => `فيلم ${100 + i}`));
  });

  it('live: every channel watched, the most devices first; a deleted channel has no name (ن2)', () => {
    live(db, 1, 'h1', 'android');
    live(db, 2, 'h1', 'android');
    live(db, 2, 'h2', 'ios');
    live(db, 2, 'h2', 'ios', 60);
    live(db, 7, 'h3', 'android');
    expect(today().live).toEqual([
      { channelId: 2, name: 'قناة 2', devices: 2 },
      { channelId: 1, name: 'قناة 1', devices: 1 },
      { channelId: 7, name: null, devices: 1 },
    ]);
  });

  it('nothing watched: zeros, empty lists', () => {
    view(db, 2, 'old', 'android', 'c', 40 * 86400);
    expect(today()).toEqual({
      viewers: { titles: 0, live: 0, all: 0 },
      devices: { android: 0, ios: 0, desktop: 0, other: 0 },
      routes: { a: 0, b: 0, c: 0 },
      routesByDevice: { android: { a: 0, b: 0, c: 0 }, ios: { a: 0, b: 0, c: 0 }, desktop: { a: 0, b: 0, c: 0 }, other: { a: 0, b: 0, c: 0 } },
      topIncompatible: [],
      live: [],
    });
  });
});

// ------------------------------------------------------------------ the route
describe('GET /api/admin/stats', () => {
  let db: Db;
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  let clock = NOW_S * 1000;
  let dir: string;
  let file: string;
  let activity: Activity;
  let log: AccessLog;
  const policy: StreamPolicy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
  /** Route b of one session, as playback/remux.ts answers it. */
  const hls: HlsSource = {
    playlist: async () => '#EXTM3U\n',
    segment: () => '/_jf/videos/x/hls1/main/0.ts',
  };

  beforeEach(async () => {
    clock = NOW_S * 1000;
    dir = mkdtempSync(path.join(tmpdir(), 'sa7-stats-'));
    file = path.join(dir, 'access.log');
    writeFileSync(file, '');
    db = openDatabase(':memory:');
    migrate(db);
    seed(db);
    db.prepare(`INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, file_name, nas_path, size, bitrate, subtitle_tracks, seen_run) VALUES (1, ?, ?, 2, 'x.avi', ?, 1000000, 1000000, '[{"index":2,"text":true}]', 1)`).run(
      'b'.repeat(32),
      id(2),
      '\\\\192.168.50.233\\sa7-02\\x.avi',
    );
    setPassword(db, 'fares', PW, clock);
    activity = new Activity({ now: () => clock });
    log = new AccessLog({ file, autoPoll: false, activity, now: () => clock });
    app = buildApp({
      db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, nasHost: '192.168.50.233', grantSecret: SECRET,
      admin: { now: () => clock }, stream: { now: () => clock, policy: () => policy, hls }, activity, accessLog: log,
    });
    const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
    cookie = String(r.headers['set-cookie']).split(';')[0] as string;
  });
  afterEach(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const get = (q = '') => app.inject({ method: 'GET', url: `/api/admin/stats${q}`, remoteAddress: '127.0.0.1', headers: { cookie } });
  const body = async (q = '') => {
    const r = await get(q);
    expect(r.statusCode, r.body).toBe(200);
    return r.json() as Stats;
  };
  const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;
  /** A file request of a phone through nginx, with the id nginx gives it. */
  const play = (ip: string, reqId: string | null, grantIp = ip) =>
    app.inject({
      method: 'GET',
      url: `/s/${issueGrant(SECRET, { kind: 'f', ip: grantIp, expires: NOW_S + 3600, id: 1, extra: 0 })}/x.avi`,
      remoteAddress: '127.0.0.1',
      headers: { 'x-real-ip': ip, ...(reqId ? { 'x-sa7-request': reqId } : {}) },
    });

  it('today unless asked; the range, its first day and the time; no-store', async () => {
    await log.poll();
    view(db, 2, 'h1', 'android', 'c');
    const r = await get();
    expect(r.headers['cache-control']).toBe('no-store');
    const b = r.json() as Stats;
    expect(Object.keys(b).sort()).toEqual(['connRejected', 'devices', 'from', 'generatedAt', 'live', 'now', 'range', 'routes', 'routesByDevice', 'topIncompatible', 'viewers']);
    expect(b).toMatchObject({ range: 'today', from: '2026-12-01', generatedAt: '2026-12-01T00:00:00.000Z', viewers: { titles: 1 } });
    expect((await body('?range=7d')).from).toBe('2026-11-25');
    expect((await body('?range=30d')).from).toBe('2026-11-02');
    expect(Object.keys(RANGES)).toEqual(['today', '7d', '30d']);
  });

  it('another range is refused', async () => {
    for (const q of ['?range=1d', '?range=', '?range=TODAY', '?range=constructor', '?range=toString']) {
      const r = await get(q);
      expect(r.statusCode, q).toBe(400);
      expect(code(r)).toBe('BAD_REQUEST');
    }
  });

  it('for the owner only: a session, from the server', async () => {
    const none = await app.inject({ method: 'GET', url: '/api/admin/stats', remoteAddress: '127.0.0.1' });
    expect(none.statusCode).toBe(401);
    const phone = await app.inject({ method: 'GET', url: '/api/admin/stats', remoteAddress: '127.0.0.1', headers: { cookie, 'x-real-ip': '10.9.67.3' } });
    expect(phone.statusCode).toBe(403);
  });

  it('now: a film answered through nginx counts until its line is in the log (ن1)', async () => {
    await log.poll();
    expect((await play('10.9.67.3', rid(1))).statusCode).toBe(200);
    expect((await play('10.9.67.4', rid(2))).statusCode).toBe(200);
    expect((await play('10.9.67.5', rid(3), '10.9.99.9')).statusCode).toBe(403); // refused: not playing
    expect((await body()).now).toEqual({ playing: 2, downloading: 0, exact: true });
    clock += 20 * 60_000; // twenty minutes into the film, no new request
    await log.poll();
    expect((await body()).now.playing).toBe(2);
    appendFileSync(file, line({ ip: '10.9.67.3', id: rid(1), status: 200 }));
    await log.poll();
    expect((await body()).now).toEqual({ playing: 1, downloading: 0, exact: true });
  });

  it('now: route b (playlist, segments) and subtitles count for two minutes after each request', async () => {
    await log.poll();
    const g = (kind: 'f' | 'h', ip: string) => issueGrant(SECRET, { kind, ip, expires: NOW_S + 3600, id: 1, extra: 1 });
    const ask = (ip: string, url: string) => app.inject({ method: 'GET', url, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip, 'x-sa7-request': rid(ip.length) } });
    expect((await ask('10.9.1.1', `/s/${g('h', '10.9.1.1')}/index.m3u8`)).statusCode).toBe(200);
    expect((await ask('10.9.1.22', `/s/${g('h', '10.9.1.22')}/hls/hls1/main/0.ts`)).statusCode).toBe(200);
    expect((await ask('10.9.1.133', `/s/${g('h', '10.9.1.133')}/sub/2.vtt`)).statusCode).toBe(200);
    expect((await body()).now.playing).toBe(3);
    clock += RECENT_MS + 1; // short answers: nothing stays open, whatever nginx's id
    await log.poll();
    expect((await body()).now).toEqual({ playing: 0, downloading: 0, exact: true });
  });

  it('now without the log: the last two minutes only, and said so', async () => {
    expect((await play('10.9.67.3', rid(1))).statusCode).toBe(200);
    const b = await body();
    expect(b.now).toEqual({ playing: 1, downloading: 0, exact: false });
    expect(b.connRejected).toEqual({ known: false, stream: 0, download: 0, addresses: [] });
    clock += RECENT_MS + 1;
    expect((await body()).now.playing).toBe(0);
  });

  it('the refusals of the range from the log, by path and address (ن6)', async () => {
    appendFileSync(file, line({ status: 429, ip: '10.9.1.3' }) + line({ status: 429, ip: '10.9.1.3', at: '2026-11-28T12:00:00+03:00' }) + line({ status: 429, path: '/dl/x/y', ip: '10.9.2.3' }));
    await log.poll();
    expect((await body()).connRejected).toEqual({ known: true, stream: 1, download: 1, addresses: [{ ip: '10.9.1.3', count: 1 }, { ip: '10.9.2.3', count: 1 }] });
    expect((await body('?range=7d')).connRejected).toMatchObject({ stream: 2, addresses: [{ ip: '10.9.1.3', count: 2 }, { ip: '10.9.2.3', count: 1 }] });
  });

  it('a log not read for two minutes: "now" and the refusals are said unknown, not stale numbers', async () => {
    appendFileSync(file, line({ status: 429 }));
    await log.poll();
    expect((await body()).connRejected).toMatchObject({ known: true, stream: 1 });
    clock += STALE_MS + 1;
    expect((await body()).connRejected).toEqual({ known: false, stream: 0, download: 0, addresses: [] });
    expect((await body()).now.exact).toBe(false);
  });

  it('a backend without a log (no accessLog): the page still answers', async () => {
    const other = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => clock } });
    const r = await other.inject({ method: 'GET', url: '/api/admin/stats', remoteAddress: '127.0.0.1', headers: { cookie } });
    expect(r.statusCode).toBe(200);
    expect((r.json() as Stats).now).toEqual({ playing: 0, downloading: 0, exact: false });
    await other.close();
  });
});
