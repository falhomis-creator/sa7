// Decision ق-01 — who downloads, how much a day, and a download speed for one subscriber
// (data-model.md "008_download_clients"; contract 3.12, 5.2, 6.9):
//   downloads/clients.ts  the client behind a request, the link it was issued, the owner's limit
//   downloads/usage.ts    the bytes of every finished download, per client, day and file
//   stats/now.ts          what is remembered of an open download
//   stats/nginxLog.ts     the access log read for those bytes, each line once
//   admin/downloads.ts    the page of /admin and the two changes it makes
// nginx's half (the real speed, the real log) is in tests/integration/download-clients.test.ts.

import { appendFileSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import type { DownloadsPage } from '../../src/admin/downloads.js';
import { buildApp } from '../../src/app.js';
import { nightlyCleanup } from '../../src/db/housekeeping.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import {
  clientAsking, deleteOldDownloadRows, deviceOfAgent, HOURS_KEEP_DAYS, DEVICE_ID, endOfYemenDay, isLimitMbps, limitRate, linkOwner, MAX_CLIENTS_PER_IP, rememberLink, removeLimit, setLimit, USAGE_KEEP_DAYS,
} from '../../src/downloads/clients.js';
import { FLOOR_BPS } from '../../src/downloads/rate.js';
import { addressClient, hourOf, bytesOnDay, dailyBytes, DownloadUsage, periodTotals, topDownloaders, TOP_DOWNLOADERS } from '../../src/downloads/usage.js';
import { verifyGrant } from '../../src/playback/grants.js';
import { AccessLog } from '../../src/stats/nginxLog.js';
import { Activity, estimatedBytes, expectedBytes, RECENT_MS } from '../../src/stats/now.js';

const NOW = 1_796_083_200; // 2026-12-01T00:00:00Z = 03:00 in Yemen, 2026-12-01
const MB = 1_048_576;
const hex = (n: number, p = 'a') => `${p}${n.toString(16).padStart(31, '0')}`;
const rid = (n: number) => n.toString(16).padStart(32, 'a');
const dev = (c: string) => c.repeat(22);
const PW = 'كلمة-سر-طويلة 2026';
const SECRET = 'g'.repeat(64);
const NAS = '10.0.0.9';
const PHONE = '10.9.67.3';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; SM-A155F) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36';
const FILM = hex(1); // "الرسالة": 600 MB
const SERIES = hex(10);
const E1 = hex(1, 'e'); // "باب الحارة - الحلقة 1": 300 MB

function seed(db: Db): void {
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status, tab_id, sort_order, updated_at) VALUES
      (1, '${hex(1, 's')}', 'أفلام عربية', 'movies', 'active', 1, 1, ${NOW - 999}),
      (2, '${hex(2, 's')}', 'مسلسلات', 'series', 'active', 2, 2, ${NOW - 999});
    UPDATE tabs SET download = 1;
    INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, quality, compat, season_count, episode_count, runtime_s) VALUES
      (1, '${FILM}', 1, 'movie', 'الرسالة', 'a', ${NOW - 100}, 'x', 1, '720p', 'web', 0, 0, 7200),
      (10, '${SERIES}', 2, 'series', 'باب الحارة', 'e', ${NOW - 100}, 'x', 1, '720p', 'web', 1, 1, NULL);
    INSERT INTO seasons (id, jf_id, title_id, number, name, episode_count, seen_run) VALUES (1, '${hex(1, 'c')}', 10, 1, 'الموسم 1', 1, 1);
    INSERT INTO episodes (id, jf_id, title_id, season_id, season_no, number, name, runtime_s, added_at, sort_key, seen_run) VALUES (1, '${E1}', 10, 1, 1, 1, 'الحلقة 1', 2700, ${NOW}, 10, 1);
    INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, episode_id, version_index, file_name, nas_path, container, quality, compat, size, duration_s, seen_run) VALUES
      (1, '${hex(1, 'f')}', '${FILM}', 1, NULL, 0, 'm.mkv', '\\\\${NAS}\\sa7-02\\m.mkv', 'mkv', '720p', 'web', ${600 * MB}, 7200, 1),
      (11, '${hex(11, 'f')}', '${E1}', 10, 1, 0, 'e1.mp4', '\\\\${NAS}\\sa7-02\\e1.mp4', 'mp4', '720p', 'web', ${300 * MB}, 2700, 1);
  `);
}

let db: Db;
beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db);
  seed(db);
});
afterEach(() => db.close());

const asking = (deviceId: string | null, ip = PHONE, nowS = NOW, userAgent: string | undefined = ANDROID) => clientAsking(db, { deviceId, ip, userAgent, nowS });
const clients = () => db.prepare('SELECT id, device_id, last_ip, device, limit_id, first_at, last_at FROM download_clients ORDER BY id').all() as { id: number; device_id: string | null; last_ip: string; device: string; limit_id: number | null; first_at: number; last_at: number }[];
const limits = () => db.prepare('SELECT id, ip, rate_mbps, expires_at, created_at, created_by FROM download_limits ORDER BY id').all();

// ------------------------------------------------------------------ the client
describe('who asks', () => {
  it('the kind of device from its User-Agent', () => {
    expect(deviceOfAgent(ANDROID)).toBe('android');
    expect(deviceOfAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1')).toBe('ios');
    expect(deviceOfAgent('Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)')).toBe('ios');
    expect(deviceOfAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0')).toBe('desktop');
    expect(deviceOfAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)')).toBe('desktop');
    expect(deviceOfAgent('Mozilla/5.0 (X11; Linux x86_64)')).toBe('desktop');
    // a download program on a phone says what it is, not what it runs on
    expect(deviceOfAgent('ADM/14.0')).toBe('other');
    expect(deviceOfAgent(undefined)).toBe('other');
    expect(deviceOfAgent('')).toBe('other');
  });

  it('the id is 22 characters of base64url, nothing else', () => {
    for (const ok of ['a'.repeat(22), 'AbC-_0123456789xyzXYZq']) expect(DEVICE_ID.test(ok), ok).toBe(true);
    for (const bad of ['a'.repeat(21), 'a'.repeat(23), `${'a'.repeat(21)}+`, `${'a'.repeat(21)}=`, `${'a'.repeat(21)} `, '']) expect(DEVICE_ID.test(bad), bad).toBe(false);
  });

  it('a phone is the same client whatever its address; its address, device and time follow it', () => {
    expect(asking(dev('a'))).toEqual({ clientId: 1, limit: null });
    expect(asking(dev('a'), '10.9.80.20', NOW + 500, 'Mozilla/5.0 (iPhone)')).toEqual({ clientId: 1, limit: null });
    expect(asking(dev('b'))).toEqual({ clientId: 2, limit: null });
    expect(clients()).toEqual([
      { id: 1, device_id: dev('a'), last_ip: '10.9.80.20', device: 'ios', limit_id: null, first_at: NOW, last_at: NOW + 500 },
      { id: 2, device_id: dev('b'), last_ip: PHONE, device: 'android', limit_id: null, first_at: NOW, last_at: NOW },
    ]);
  });

  it('without an id, the address is the client: one row per address', () => {
    expect(asking(null).clientId).toBe(1);
    expect(asking(null, PHONE, NOW + 60).clientId).toBe(1);
    expect(asking(null, '10.9.67.4').clientId).toBe(2);
    // a phone with an id on the same address is another client
    expect(asking(dev('a')).clientId).toBe(3);
    expect(asking(null).clientId).toBe(1);
    expect(clients().map((c) => [c.device_id, c.last_ip, c.last_at])).toEqual([[null, PHONE, NOW], [null, '10.9.67.4', NOW], [dev('a'), PHONE, NOW]]);
  });

  it('the User-Agent is kept, cut at 200 characters; none is kept as none', () => {
    asking(dev('a'), PHONE, NOW, `IDM/${'9'.repeat(300)}`);
    clientAsking(db, { deviceId: dev('b'), ip: PHONE, userAgent: undefined, nowS: NOW });
    expect((db.prepare('SELECT user_agent FROM download_clients ORDER BY id').all() as { user_agent: string | null }[]).map((r) => r.user_agent?.length ?? null)).toEqual([200, null]);
  });

  it(`an address that sent ${MAX_CLIENTS_PER_IP} ids gets no more rows: its next ids are the address itself (ق-01.13)`, () => {
    const id = (n: number) => `id${String(n).padStart(20, '0')}`;
    for (let n = 0; n < MAX_CLIENTS_PER_IP; n++) asking(id(n));
    expect(clients()).toHaveLength(MAX_CLIENTS_PER_IP);
    const a = asking(id(900)).clientId;
    expect(asking(id(901)).clientId).toBe(a);
    expect(clients()).toHaveLength(MAX_CLIENTS_PER_IP + 1);
    expect(clients().at(-1)?.device_id).toBeNull();
    // an id already known still is itself, and another address is not held back
    expect(asking(id(7)).clientId).toBe(8);
    expect(asking(id(902), '10.9.67.99').clientId).toBe(MAX_CLIENTS_PER_IP + 2);
    expect(clients().at(-1)).toMatchObject({ device_id: id(902), last_ip: '10.9.67.99' });
  });
});

// ------------------------------------------------------------------ the owner's limit
describe('a speed for one subscriber', () => {
  const at = (iso: string) => Date.parse(iso);

  it('"today only" ends at the next midnight in Yemen; "forever" never', () => {
    // 03:00 in Yemen on the 1st: the day ends 21 hours later
    expect(endOfYemenDay(NOW * 1000)).toBe(NOW + 21 * 3600);
    expect(endOfYemenDay(at('2026-12-01T20:59:59Z'))).toBe(at('2026-12-01T21:00:00Z') / 1000);
    expect(endOfYemenDay(at('2026-12-01T21:00:00Z'))).toBe(at('2026-12-02T21:00:00Z') / 1000);
    const c = asking(dev('a')).clientId;
    expect(setLimit(db, { clientId: c, rateMbps: 0.5, until: 'today', nowMs: NOW * 1000, by: 'fares' })).toEqual({ id: 1, rateMbps: 0.5, expiresAt: NOW + 21 * 3600 });
    expect(limits()).toEqual([{ id: 1, ip: PHONE, rate_mbps: 0.5, expires_at: NOW + 21 * 3600, created_at: NOW, created_by: 'fares' }]);
    expect(setLimit(db, { clientId: c, rateMbps: 2, until: 'forever', nowMs: (NOW + 5) * 1000, by: null })).toMatchObject({ rateMbps: 2, expiresAt: null });
    // one limit per client: the new one took the old one's place
    expect(limits()).toMatchObject([{ ip: PHONE, rate_mbps: 2, expires_at: null, created_at: NOW + 5, created_by: null }]);
    expect(clients()[0]?.limit_id).toBe((limits()[0] as { id: number }).id);
    expect(setLimit(db, { clientId: 99, rateMbps: 1, until: 'today', nowMs: NOW * 1000, by: null })).toBeNull();
    expect(limits()).toHaveLength(1);
  });

  it('the speed as the panel sends it: 0 (no cap) or 0.1 to 100 in steps of 0.1', () => {
    for (const ok of [0, 0.1, 0.5, 1, 2.5, 99.9, 100]) expect(isLimitMbps(ok), String(ok)).toBe(true);
    for (const bad of [-0.1, 0.05, 0.15, 100.1, Number.NaN, Number.POSITIVE_INFINITY, '1', null, undefined]) expect(isLimitMbps(bad), String(bad)).toBe(false);
    // what is kept is the step itself, not a float beside it
    const c = asking(dev('a')).clientId;
    expect(setLimit(db, { clientId: c, rateMbps: 0.30000000000000004, until: 'forever', nowMs: NOW * 1000, by: null })?.rateMbps).toBe(0.3);
  });

  it('holds for the client at its next request, wherever it asks from; the limit\'s address follows it', () => {
    const c = asking(dev('a')).clientId;
    setLimit(db, { clientId: c, rateMbps: 0.5, until: 'today', nowMs: NOW * 1000, by: 'fares' });
    expect(asking(dev('a'), PHONE, NOW + 10).limit).toEqual({ id: 1, rateMbps: 0.5, expiresAt: NOW + 21 * 3600 });
    expect(asking(dev('a'), '10.9.80.20', NOW + 20).limit?.id).toBe(1);
    expect(limits()).toMatchObject([{ id: 1, ip: '10.9.80.20' }]);
  });

  it('ends by itself: after its time the client is as anyone', () => {
    const c = asking(dev('a')).clientId;
    setLimit(db, { clientId: c, rateMbps: 0.5, until: 'today', nowMs: NOW * 1000, by: null });
    const end = NOW + 21 * 3600;
    expect(asking(dev('a'), PHONE, end - 1).limit?.id).toBe(1);
    expect(asking(dev('a'), PHONE, end).limit).toBeNull();
    // and its address is not moved by a limit that is over
    asking(dev('a'), '10.9.1.1', end + 5);
    expect(limits()).toMatchObject([{ ip: PHONE }]);
  });

  it('a phone not seen before the limit, asking from the limit\'s address, is the limited phone with its data cleared', () => {
    const c = asking(dev('a'), PHONE, NOW - 100).clientId;
    setLimit(db, { clientId: c, rateMbps: 0.5, until: 'forever', nowMs: NOW * 1000, by: null });
    const fresh = asking(dev('n'), PHONE, NOW + 60);
    expect(fresh).toEqual({ clientId: 2, limit: { id: 1, rateMbps: 0.5, expiresAt: null } });
    expect(clients().map((x) => x.limit_id)).toEqual([1, 1]);
    // made in the very second of the limit: taken as after it
    expect(asking(dev('s'), PHONE, NOW).limit?.id).toBe(1);
    // under the limit now, it carries it to another address too
    expect(asking(dev('n'), '10.9.80.20', NOW + 120).limit?.id).toBe(1);
    expect(limits()).toMatchObject([{ ip: '10.9.80.20' }]);
  });

  it('a phone known before the limit is somebody else on the same address: left alone', () => {
    const other = asking(dev('o'), PHONE, NOW - 500).clientId;
    const c = asking(dev('a'), PHONE, NOW - 100).clientId;
    setLimit(db, { clientId: c, rateMbps: 0.5, until: 'forever', nowMs: NOW * 1000, by: null });
    expect(asking(dev('o'), PHONE, NOW + 60)).toEqual({ clientId: other, limit: null });
    expect(clients().find((x) => x.id === other)?.limit_id).toBeNull();
  });

  it('a request without an id from the limit\'s address is under it; from another address it is not', () => {
    const c = asking(dev('a')).clientId;
    setLimit(db, { clientId: c, rateMbps: 0.5, until: 'forever', nowMs: NOW * 1000, by: null });
    expect(asking(null, '10.9.67.4', NOW + 60).limit).toBeNull();
    expect(asking(null, PHONE, NOW + 60).limit?.id).toBe(1);
  });

  it('the address itself, known as a client before the limit, is under a limit set on that address', () => {
    const address = asking(null, PHONE, NOW - 500).clientId;
    const c = asking(dev('a'), PHONE, NOW - 100).clientId;
    setLimit(db, { clientId: c, rateMbps: 0.5, until: 'forever', nowMs: NOW * 1000, by: null });
    expect(asking(null, PHONE, NOW + 60)).toEqual({ clientId: address, limit: { id: 1, rateMbps: 0.5, expiresAt: null } });
  });

  it('two limits on one address: the newest is the one a new phone falls under', () => {
    const a = asking(dev('a'), PHONE, NOW - 100).clientId;
    const b = asking(dev('b'), PHONE, NOW - 100).clientId;
    setLimit(db, { clientId: a, rateMbps: 0.5, until: 'forever', nowMs: NOW * 1000, by: null });
    setLimit(db, { clientId: b, rateMbps: 3, until: 'forever', nowMs: (NOW + 10) * 1000, by: null });
    expect(asking(dev('n'), PHONE, NOW + 60).limit).toMatchObject({ id: 2, rateMbps: 3 });
    // each of the two keeps its own
    expect(asking(dev('a'), PHONE, NOW + 61).limit?.id).toBe(1);
    expect(asking(dev('b'), PHONE, NOW + 62).limit?.id).toBe(2);
  });

  it('removed: gone for every phone that was under it; nothing to remove is said so', () => {
    const c = asking(dev('a'), PHONE, NOW - 100).clientId;
    setLimit(db, { clientId: c, rateMbps: 0.5, until: 'forever', nowMs: NOW * 1000, by: null });
    const fresh = asking(dev('n'), PHONE, NOW + 60).clientId;
    // removed from the second phone: the subscriber is one, the limit is one
    expect(removeLimit(db, fresh)).toBe(true);
    expect(limits()).toEqual([]);
    expect(clients().map((x) => x.limit_id)).toEqual([null, null]);
    expect(asking(dev('a'), PHONE, NOW + 90).limit).toBeNull();
    expect(removeLimit(db, c)).toBe(false);
    expect(removeLimit(db, 99)).toBe(false);
  });

  it('the speed of one connection: the limit for the subscriber as a whole, divided by the downloads he may open, never under the floor; 0 is no cap', () => {
    const l = (rateMbps: number) => ({ id: 1, rateMbps, expiresAt: null });
    expect(limitRate(l(2), { conn: 1 })).toBe(2 * MB);
    expect(limitRate(l(2), { conn: 4 })).toBe(MB / 2);
    expect(limitRate(l(0.1), { conn: 1 })).toBe(Math.floor(0.1 * MB));
    // divided below the floor: the floor, for each connection (ش10 ج)
    expect(limitRate(l(0.1), { conn: 2 })).toBe(FLOOR_BPS);
    expect(limitRate(l(0), { conn: 3 })).toBe(0);
  });
});

// ------------------------------------------------------------------ whose link
describe('the link and the request on it', () => {
  it('the request on /dl/ is its client\'s, by what the grant carries; the limit is read at that moment', () => {
    const a = asking(dev('a')).clientId;
    const b = asking(dev('b')).clientId;
    rememberLink(db, { ip: PHONE, fileId: 1, expiresAt: NOW + 5000, clientId: a });
    rememberLink(db, { ip: PHONE, fileId: 1, expiresAt: NOW + 5001, clientId: b });
    rememberLink(db, { ip: PHONE, fileId: 11, expiresAt: NOW + 5000, clientId: b });
    const own = (fileId: number, expiresAt: number, nowS = NOW + 10, ip = PHONE) => linkOwner(db, { ip, fileId, expiresAt, nowS });
    expect(own(1, NOW + 5000)).toEqual({ clientId: a, limit: null });
    expect(own(1, NOW + 5001)).toEqual({ clientId: b, limit: null });
    expect(own(11, NOW + 5000)).toEqual({ clientId: b, limit: null });
    // another expiry is another link: nobody's
    expect(own(1, NOW + 4000)).toEqual({ clientId: null, limit: null });
    // the limit set after the link was issued holds at its next request, for that client only
    setLimit(db, { clientId: a, rateMbps: 0.5, until: 'today', nowMs: NOW * 1000, by: null });
    expect(own(1, NOW + 5000)).toEqual({ clientId: a, limit: { id: 1, rateMbps: 0.5, expiresAt: NOW + 21 * 3600 } });
    expect(own(1, NOW + 5001)).toEqual({ clientId: b, limit: null });
    // and no longer once it is over
    expect(own(1, NOW + 5000, NOW + 21 * 3600).limit).toBeNull();
  });

  it('the same link asked again is the last asker\'s (two phones behind one address, the same second)', () => {
    const a = asking(dev('a')).clientId;
    const b = asking(dev('b')).clientId;
    rememberLink(db, { ip: PHONE, fileId: 1, expiresAt: NOW + 5000, clientId: a });
    rememberLink(db, { ip: PHONE, fileId: 1, expiresAt: NOW + 5000, clientId: b });
    expect(linkOwner(db, { ip: PHONE, fileId: 1, expiresAt: NOW + 5000, nowS: NOW }).clientId).toBe(b);
    expect(db.prepare('SELECT count(*) AS n FROM download_links').get()).toEqual({ n: 1 });
  });

  it('a link from before clients were kept is nobody\'s: the limit of its address holds, if there is one', () => {
    const none = { ip: PHONE, fileId: 1, expiresAt: NOW + 5000, nowS: NOW + 10 };
    expect(linkOwner(db, none)).toEqual({ clientId: null, limit: null });
    const a = asking(dev('a')).clientId;
    setLimit(db, { clientId: a, rateMbps: 0.5, until: 'today', nowMs: NOW * 1000, by: null });
    expect(linkOwner(db, none)).toEqual({ clientId: null, limit: { id: 1, rateMbps: 0.5, expiresAt: NOW + 21 * 3600 } });
    expect(linkOwner(db, { ...none, ip: '10.9.1.1' }).limit).toBeNull();
    expect(linkOwner(db, { ...none, nowS: NOW + 21 * 3600 }).limit).toBeNull();
  });
});

// ------------------------------------------------------------------ what is remembered of an open download
describe('an open download', () => {
  it('how much a request asks for: the whole file, or its Range', () => {
    expect(expectedBytes(undefined, 1000)).toBe(1000);
    expect(expectedBytes('bytes=0-', 1000)).toBe(1000);
    expect(expectedBytes('bytes=400-', 1000)).toBe(600);
    expect(expectedBytes('bytes=400-499', 1000)).toBe(100);
    expect(expectedBytes(' bytes=400-499 ', 1000)).toBe(100);
    expect(expectedBytes('bytes=400-5000', 1000)).toBe(600);
    expect(expectedBytes('bytes=-200', 1000)).toBe(200);
    expect(expectedBytes('bytes=-5000', 1000)).toBe(1000);
    expect(expectedBytes('bytes=1000-', 1000)).toBe(0);
    // not one range of bytes: the whole file is the best guess
    for (const odd of ['bytes=0-99,200-299', 'bytes=-', 'items=0-5', 'bytes=500-400', '']) expect(expectedBytes(odd, 1000), odd).toBe(1000);
    expect(expectedBytes('bytes=0-99', null)).toBeNull();
    expect(expectedBytes(undefined, 0)).toBeNull();
  });

  it('what it sent so far, at most: its time at its speed, never more than it asked for; no cap, no guess', () => {
    const at = NOW * 1000;
    const dl = (rate: number, expect_: number | null) => ({ at, dl: { clientId: 1, fileId: 1, rate, expect: expect_ } });
    expect(estimatedBytes(dl(MB, 100 * MB), at + 10_000)).toBe(10 * MB);
    expect(estimatedBytes(dl(MB, 4 * MB), at + 10_000)).toBe(4 * MB);
    expect(estimatedBytes(dl(MB, null), at + 2500)).toBe(Math.floor(2.5 * MB));
    expect(estimatedBytes(dl(MB, 100 * MB), at)).toBe(0);
    expect(estimatedBytes(dl(MB, 100 * MB), at - 5000)).toBe(0); // a clock that went back
    expect(estimatedBytes(dl(0, 100 * MB), at + 10_000)).toBeNull();
    expect(estimatedBytes({ at }, at + 10_000)).toBeNull();
    expect(estimatedBytes({ at, dl: null }, at + 10_000)).toBeNull();
  });

  it('remembered until nginx writes its line; the line gives it back once', () => {
    let ms = NOW * 1000;
    const act = new Activity({ now: () => ms });
    const info = { clientId: 5, fileId: 11, rate: MB, expect: 300 * MB };
    act.seen('download', PHONE, rid(1), info);
    act.seen('download', PHONE, rid(2), { ...info, fileId: 1 });
    act.seen('play', PHONE, rid(3));
    act.seen('download', '10.9.1.1', null, info); // no id from nginx: counted "now" for two minutes only
    ms += 5000;
    expect(act.downloads(true)).toEqual([
      { ip: PHONE, at: NOW * 1000, dl: info },
      { ip: PHONE, at: NOW * 1000, dl: { ...info, fileId: 1 } },
    ]);
    expect(act.finished(rid(1))).toEqual({ ip: PHONE, kind: 'download', at: NOW * 1000, dl: info });
    expect(act.finished(rid(1))).toBeNull();
    expect(act.finished(rid(3))).toEqual({ ip: PHONE, kind: 'play', at: NOW * 1000 });
    expect(act.downloads(true)).toHaveLength(1);
    // the log is not read: the addresses of the last two minutes, and nothing more is known of them
    expect(act.downloads(false)).toEqual([{ ip: PHONE, at: NOW * 1000, dl: null }, { ip: '10.9.1.1', at: NOW * 1000, dl: null }]);
    ms += RECENT_MS;
    expect(act.downloads(false)).toEqual([]);
    expect(act.downloads(true)).toHaveLength(1);
  });
});

// ------------------------------------------------------------------ the totals
describe('DownloadUsage', () => {
  const at = (iso: string) => Date.parse(iso);
  const usage = () => db.prepare('SELECT day, client_id, file_id, bytes, requests FROM download_usage ORDER BY day, client_id, file_id').all();
  const POS = { fileId: '77', offset: 1234 };

  it('adds up per Yemen day, client and file, and is written with the place the read stopped at', () => {
    const a = asking(dev('a')).clientId;
    const u = new DownloadUsage(db);
    expect(u.position()).toBeNull();
    u.add({ atMs: at('2026-12-01T10:00:00Z'), ip: PHONE, bytes: 100 }, { clientId: a, fileId: 1 });
    u.add({ atMs: at('2026-12-01T11:00:00Z'), ip: PHONE, bytes: 50 }, { clientId: a, fileId: 1 });
    u.add({ atMs: at('2026-12-01T11:00:00Z'), ip: PHONE, bytes: 7 }, { clientId: a, fileId: 11 });
    // 21:00 UTC is midnight in Yemen: the next day
    u.add({ atMs: at('2026-12-01T21:00:00Z'), ip: PHONE, bytes: 9 }, { clientId: a, fileId: 1 });
    expect(u.pendingCount).toBe(3);
    expect(usage()).toEqual([]);
    u.flush(POS, NOW);
    expect(u.pendingCount).toBe(0);
    expect(usage()).toEqual([
      { day: '2026-12-01', client_id: a, file_id: 1, bytes: 150, requests: 2 },
      { day: '2026-12-01', client_id: a, file_id: 11, bytes: 7, requests: 1 },
      { day: '2026-12-02', client_id: a, file_id: 1, bytes: 9, requests: 1 },
    ]);
    expect(u.position()).toEqual(POS);
    // more of the same day and file is added to the row
    u.add({ atMs: at('2026-12-01T12:00:00Z'), ip: PHONE, bytes: 1 }, { clientId: a, fileId: 1 });
    u.flush({ fileId: '77', offset: 2000 }, NOW);
    expect(usage()[0]).toEqual({ day: '2026-12-01', client_id: a, file_id: 1, bytes: 151, requests: 3 });
    expect(u.position()).toEqual({ fileId: '77', offset: 2000 });
  });

  it('nothing to count: the place is written the first time only (so the first start pins "from here on")', () => {
    const u = new DownloadUsage(db);
    u.flush(POS, NOW);
    expect(u.position()).toEqual(POS);
    u.flush({ fileId: '77', offset: 9999 }, NOW);
    expect(u.position()).toEqual(POS);
  });

  it('a request nobody remembers, or whose client is gone, is its address\'s, with no file', () => {
    const a = asking(dev('a')).clientId;
    const u = new DownloadUsage(db);
    u.add({ atMs: NOW * 1000, ip: '10.9.5.5', bytes: 40 }, null);
    u.add({ atMs: NOW * 1000, ip: '10.9.5.5', bytes: 2 }, null);
    u.add({ atMs: NOW * 1000, ip: PHONE, bytes: 8 }, { clientId: null, fileId: 11 }); // a link from before clients were kept
    u.add({ atMs: NOW * 1000, ip: '10.9.5.5', bytes: 5 }, { clientId: 999, fileId: 1 }); // a client deleted since
    u.add({ atMs: NOW * 1000, ip: '10.9.6.6', bytes: 70 }, null); // another address nobody remembers: its own
    u.flush(POS, NOW + 3);
    const five = addressClient(db, '10.9.5.5', NOW);
    const phone = addressClient(db, PHONE, NOW);
    const six = addressClient(db, '10.9.6.6', NOW);
    expect(new Set([a, five, phone, six]).size).toBe(4);
    expect(usage()).toEqual([
      { day: '2026-12-01', client_id: five, file_id: 0, bytes: 42, requests: 2 },
      { day: '2026-12-01', client_id: five, file_id: 1, bytes: 5, requests: 1 },
      { day: '2026-12-01', client_id: phone, file_id: 11, bytes: 8, requests: 1 },
      { day: '2026-12-01', client_id: six, file_id: 0, bytes: 70, requests: 1 },
    ]);
    expect(db.prepare('SELECT device_id, last_ip, device, first_at FROM download_clients WHERE id = ?').get(five)).toEqual({ device_id: null, last_ip: '10.9.5.5', device: 'other', first_at: NOW + 3 });
    // the same address again: the same client
    expect(addressClient(db, '10.9.5.5', NOW + 99)).toBe(five);
  });

  it('the database refuses: the lines are kept and written the next time, once', () => {
    const a = asking(dev('a')).clientId;
    const u = new DownloadUsage(db);
    u.add({ atMs: NOW * 1000, ip: PHONE, bytes: 100 }, { clientId: a, fileId: 1 });
    db.raw.exec('ALTER TABLE download_log_position RENAME TO gone');
    expect(() => u.flush(POS, NOW)).toThrow();
    expect(usage()).toEqual([]); // the totals went back with the place
    expect(u.pendingCount).toBe(1);
    db.raw.exec('ALTER TABLE gone RENAME TO download_log_position');
    u.flush(POS, NOW);
    expect(usage()).toEqual([{ day: '2026-12-01', client_id: a, file_id: 1, bytes: 100, requests: 1 }]);
  });

  it('T130.1: the same lines per hour, client and address, in the same transaction; refused, written once later', () => {
    const hours = () => db.prepare('SELECT hour, client_id, ip, bytes FROM download_hours ORDER BY hour, client_id, ip').all();
    const a = asking(dev('a')).clientId;
    const u = new DownloadUsage(db);
    const h10 = Math.floor(at('2026-12-01T10:00:00Z') / 3_600_000);
    expect(hourOf(at('2026-12-01T10:59:59.999Z'))).toBe(h10);
    expect(hourOf(at('2026-12-01T11:00:00Z'))).toBe(h10 + 1);
    u.add({ atMs: at('2026-12-01T10:00:00Z'), ip: PHONE, bytes: 100 }, { clientId: a, fileId: 1 });
    u.add({ atMs: at('2026-12-01T10:59:59Z'), ip: PHONE, bytes: 50 }, { clientId: a, fileId: 2 });
    u.add({ atMs: at('2026-12-01T10:30:00Z'), ip: '10.9.8.8', bytes: 7 }, { clientId: a, fileId: 1 }); // the same phone from another address
    u.add({ atMs: at('2026-12-01T11:00:00Z'), ip: PHONE, bytes: 9 }, { clientId: a, fileId: 1 });
    u.add({ atMs: at('2026-12-01T11:10:00Z'), ip: '10.9.5.5', bytes: 3 }, null); // nobody remembered: its address's client
    db.raw.exec('ALTER TABLE download_log_position RENAME TO gone');
    expect(() => u.flush(POS, NOW)).toThrow();
    expect(hours()).toEqual([]);
    db.raw.exec('ALTER TABLE gone RENAME TO download_log_position');
    u.flush(POS, NOW);
    const five = addressClient(db, '10.9.5.5', NOW);
    expect(hours()).toEqual([
      { hour: h10, client_id: a, ip: PHONE, bytes: 150 },
      { hour: h10, client_id: a, ip: '10.9.8.8', bytes: 7 },
      { hour: h10 + 1, client_id: a, ip: PHONE, bytes: 9 },
      { hour: h10 + 1, client_id: five, ip: '10.9.5.5', bytes: 3 },
    ]);
    // more in the same hour is added to its row; nothing pending is written twice
    u.add({ atMs: at('2026-12-01T10:05:00Z'), ip: PHONE, bytes: 1 }, { clientId: a, fileId: 1 });
    u.flush({ fileId: '77', offset: 2000 }, NOW);
    u.flush({ fileId: '77', offset: 2000 }, NOW);
    expect(hours()).toContainEqual({ hour: h10, client_id: a, ip: PHONE, bytes: 151 });
  });

  it('the totals of a range, each day of it, and who downloaded most', () => {
    const [a, b, c] = [asking(dev('a')).clientId, asking(dev('b')).clientId, asking(dev('c')).clientId];
    const row = db.prepare('INSERT INTO download_usage (day, client_id, file_id, bytes, requests) VALUES (?, ?, ?, ?, ?)');
    row.run('2026-11-28', a, 1, 500, 2);
    row.run('2026-11-30', a, 1, 300, 1);
    row.run('2026-11-30', a, 11, 200, 1);
    row.run('2026-11-30', b, 11, 900, 3);
    row.run('2026-12-01', b, 0, 50, 1); // a request not remembered: bytes, no file
    row.run('2026-12-01', c, 1, 0, 1); // nothing sent: not a downloader
    row.run('2026-11-20', c, 1, 9999, 1); // before the range
    expect(periodTotals(db, '2026-11-28')).toEqual({ bytes: 1950, files: 2, clients: 2 });
    expect(periodTotals(db, '2026-12-01')).toEqual({ bytes: 50, files: 0, clients: 1 });
    expect(periodTotals(db, '2026-12-02')).toEqual({ bytes: 0, files: 0, clients: 0 });
    expect(dailyBytes(db, '2026-11-28', '2026-12-01')).toEqual([
      { day: '2026-11-28', bytes: 500 },
      { day: '2026-11-29', bytes: 0 },
      { day: '2026-11-30', bytes: 1400 },
      { day: '2026-12-01', bytes: 50 },
    ]);
    expect(dailyBytes(db, '2026-12-01', '2026-12-01')).toEqual([{ day: '2026-12-01', bytes: 50 }]);
    expect(topDownloaders(db, '2026-11-28')).toEqual([
      { clientId: a, bytes: 1000, files: 2, lastDay: '2026-11-30' },
      { clientId: b, bytes: 950, files: 1, lastDay: '2026-12-01' },
    ]);
    expect(topDownloaders(db, '2026-11-28', 1)).toHaveLength(1);
    expect(TOP_DOWNLOADERS).toBe(20);
    expect(bytesOnDay(db, '2026-11-30', [a, b, c])).toEqual(new Map([[a, 500], [b, 900]]));
    expect(bytesOnDay(db, '2026-11-30', [])).toEqual(new Map());
  });
});

// ------------------------------------------------------------------ the log, each line once
describe('the access log read for the download totals', () => {
  let dir: string;
  let file: string;
  let ms = NOW * 1000;
  beforeEach(() => {
    ms = NOW * 1000;
    dir = mkdtempSync(path.join(tmpdir(), 'sa7-dlog-'));
    file = path.join(dir, 'access.log');
  });
  // the log is opened and closed at every read: nothing holds it when the folder goes (Windows)
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const line = (o: { id?: string | null; path?: string; status?: number; bytes?: number; method?: string; ip?: string; at?: string } = {}) =>
    `${o.ip ?? PHONE} [${o.at ?? '2026-12-01T03:00:00+03:00'}] "${o.method ?? 'GET'} ${o.path ?? '/dl/AbC123~/x.mkv'}" ${o.status ?? 200} ${o.bytes ?? 1000} 12.004 "ADM/14"${o.id === null ? '' : ` ${o.id ?? rid(1)}`}\n`;
  const reader = (activity?: Activity) => new AccessLog({ file, autoPoll: false, now: () => ms, usage: new DownloadUsage(db), ...(activity ? { activity } : {}) });
  const total = () => Number((db.prepare('SELECT COALESCE(SUM(bytes), 0) AS n FROM download_usage').get() as { n: number }).n);
  const rows = () => db.prepare('SELECT client_id, file_id, bytes, requests FROM download_usage ORDER BY client_id, file_id').all();

  it('the first start counts nothing of the past, and everything after it', async () => {
    writeFileSync(file, line({ bytes: 5000 }));
    const log = reader();
    await log.poll();
    expect(total()).toBe(0);
    expect(new DownloadUsage(db).position()).toMatchObject({ offset: Buffer.byteLength(line({ bytes: 5000 })) });
    appendFileSync(file, line({ bytes: 700 }));
    await log.poll();
    await log.poll();
    expect(total()).toBe(700);
  });

  it('only what a download sent: GET on /dl/ answered 200 or 206, with bytes', async () => {
    writeFileSync(file, '');
    const log = reader();
    await log.poll();
    appendFileSync(
      file,
      [
        line({ status: 200, bytes: 1000 }),
        line({ status: 206, bytes: 300 }),
        line({ status: 206, bytes: 0 }), // cut before the first byte
        line({ method: 'HEAD', bytes: 0 }),
        line({ method: 'HEAD', bytes: 55 }),
        line({ status: 404, bytes: 20 }),
        line({ status: 429, bytes: 162 }),
        line({ status: 304, bytes: 0 }),
        line({ path: '/s/AbC123~/x.mkv', bytes: 9999 }), // watching is not downloading
        line({ path: '/api/download/x', bytes: 120 }),
      ].join(''),
    );
    await log.poll();
    expect(rows()).toMatchObject([{ file_id: 0, bytes: 1300, requests: 2 }]);
    expect(log.rejections.sum('2026-12-01').download).toBe(1);
  });

  it('a line is its request\'s: the client and the file the backend remembered; a line nobody remembers is its address\'s', async () => {
    const a = asking(dev('a')).clientId;
    writeFileSync(file, '');
    const activity = new Activity({ now: () => ms });
    const log = reader(activity);
    await log.poll();
    activity.seen('download', PHONE, rid(1), { clientId: a, fileId: 11, rate: MB, expect: 300 * MB });
    activity.seen('download', PHONE, rid(2), { clientId: a, fileId: 1, rate: MB, expect: 600 * MB });
    activity.seen('play', PHONE, rid(3));
    appendFileSync(file, line({ id: rid(1), status: 206, bytes: 400 }) + line({ id: rid(2), bytes: 600 }) + line({ id: rid(9), bytes: 50 }) + line({ id: null, bytes: 5 }) + line({ id: rid(3), bytes: 7 }));
    await log.poll();
    const address = addressClient(db, PHONE, NOW);
    expect(rows()).toEqual([
      { client_id: a, file_id: 1, bytes: 600, requests: 1 },
      { client_id: a, file_id: 11, bytes: 400, requests: 1 },
      // unknown id, no id, and a /dl/ line whose id was a viewing's (never happens; it has no client)
      { client_id: address, file_id: 0, bytes: 62, requests: 3 },
    ]);
    expect(activity.openCount).toBe(0);
  });

  it('after a restart the count goes on from where it stopped: nothing twice, nothing lost', async () => {
    writeFileSync(file, '');
    const first = reader();
    await first.poll();
    appendFileSync(file, line({ bytes: 100 }) + line({ bytes: 200 }));
    await first.poll();
    expect(total()).toBe(300);
    first.close();
    // written while the backend was stopped (a download that was running ended)
    appendFileSync(file, line({ bytes: 40 }));
    const second = reader();
    await second.poll();
    expect(total()).toBe(340);
    // the refusals, kept in memory only, are read again from the start of the file as before
    appendFileSync(file, line({ status: 429 }));
    await second.poll();
    expect(second.rejections.sum('2026-12-01').download).toBe(1);
    second.close();
    const third = reader();
    await third.poll();
    await third.poll();
    expect(total()).toBe(340);
    expect(third.rejections.sum('2026-12-01').download).toBe(1);
  });

  it('a line cut between two reads is counted once, also across a restart', async () => {
    writeFileSync(file, '');
    const first = reader();
    await first.poll();
    const whole = Buffer.from(line({ bytes: 100 }) + line({ bytes: 20 }));
    const cut = line({ bytes: 100 }).length + 30;
    appendFileSync(file, whole.subarray(0, cut));
    await first.poll();
    expect(total()).toBe(100);
    // the place kept is the end of the last whole line, not of what was read
    expect(new DownloadUsage(db).position()?.offset).toBe(line({ bytes: 100 }).length);
    first.close();
    appendFileSync(file, whole.subarray(cut));
    const second = reader();
    await second.poll();
    expect(total()).toBe(120);
  });

  it('turned while the backend was stopped: the end of the old file from its new name, then the new file whole', async () => {
    writeFileSync(file, line({ bytes: 1 }));
    const first = reader();
    await first.poll();
    appendFileSync(file, line({ bytes: 100 }));
    await first.poll();
    expect(total()).toBe(100);
    first.close();
    appendFileSync(file, line({ bytes: 30 })); // after the last read, before the turn
    renameSync(file, path.join(dir, 'access.log-2026-12-01'));
    writeFileSync(path.join(dir, 'access.log-2026-11-30'), line({ bytes: 5000 })); // an older copy: counted long ago, or never ours
    writeFileSync(file, line({ bytes: 7 }));
    const second = reader();
    await second.poll();
    await second.poll();
    expect(total()).toBe(137);
  });

  it('turned while running: the end of the old file, then the new one, each line once', async () => {
    writeFileSync(file, line({ bytes: 4000 }) + line({ bytes: 4000 })); // the past, longer than the new file will be
    const log = reader();
    await log.poll();
    appendFileSync(file, line({ bytes: 100 }));
    await log.poll();
    appendFileSync(file, line({ bytes: 30 }));
    renameSync(file, path.join(dir, 'access.log-2026-12-01'));
    writeFileSync(file, line({ bytes: 7 }));
    await log.poll();
    await log.poll();
    expect(total()).toBe(137);
    log.close();
    // and a restart after it finds its place in the new file
    appendFileSync(file, line({ bytes: 2 }));
    const again = reader();
    await again.poll();
    expect(total()).toBe(139);
  });

  it('emptied in place: read from its start again, all of it new', async () => {
    writeFileSync(file, line({ bytes: 4000 })); // the past
    const log = reader();
    await log.poll();
    appendFileSync(file, line({ bytes: 100 }) + line({ bytes: 100 }));
    await log.poll();
    writeFileSync(file, line({ bytes: 9 }));
    await log.poll();
    expect(total()).toBe(209);
  });

  it('the place kept is not in this file (the copy it was in is gone): the file is counted whole', async () => {
    // the place kept is the end of a line of that other file; here it happens to be the end of a line too
    new DownloadUsage(db).flush({ fileId: 'no-such-file', offset: line({ bytes: 11 }).length }, NOW);
    writeFileSync(file, line({ bytes: 11 }) + line({ bytes: 4 }));
    await reader().poll();
    expect(total()).toBe(15);
  });

  it('the place kept is past the end of this file (emptied while stopped): counted from its start', async () => {
    writeFileSync(file, line({ bytes: 100 }) + line({ bytes: 100 }));
    const first = reader();
    await first.poll();
    appendFileSync(file, line({ bytes: 1 }));
    await first.poll();
    first.close();
    writeFileSync(file, line({ bytes: 9 }));
    await reader().poll();
    expect(total()).toBe(10);
  });

  it('the database refuses the totals: said once as the log not read, and counted at the next read', async () => {
    writeFileSync(file, '');
    const errors: string[] = [];
    const log = new AccessLog({ file, autoPoll: false, now: () => ms, usage: new DownloadUsage(db), onError: (m) => errors.push(m) });
    await log.poll();
    db.raw.exec('ALTER TABLE download_usage RENAME TO gone');
    appendFileSync(file, line({ bytes: 100 }));
    await log.poll();
    await log.poll();
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^nginx access log not read: .*download_usage/);
    db.raw.exec('ALTER TABLE gone RENAME TO download_usage');
    appendFileSync(file, line({ bytes: 1 }));
    await log.poll();
    expect(total()).toBe(101);
  });

  it('without the totals (a backend built without them) the log is read as before', async () => {
    writeFileSync(file, line({ status: 429 }) + line({ bytes: 100 }));
    const log = new AccessLog({ file, autoPoll: false, now: () => ms });
    await log.poll();
    expect(log.healthy).toBe(true);
    expect(log.rejections.sum('2026-12-01').download).toBe(1);
    expect(total()).toBe(0);
    expect(new DownloadUsage(db).position()).toBeNull();
  });
});

// ------------------------------------------------------------------ the nightly clean-up
describe('the nightly clean-up (ق-01.12)', () => {
  it(`totals older than ${USAGE_KEEP_DAYS} days, links and limits that ended, clients long unseen with nothing kept for them`, () => {
    const nowMs = NOW * 1000;
    const old = NOW - USAGE_KEEP_DAYS * 86_400;
    const seen = (c: string, lastAt: number) => asking(dev(c), `10.9.0.${c.charCodeAt(0)}`, lastAt).clientId;
    const [gone, kept, withUsage, limited, edge] = [seen('g', old - 1), seen('k', NOW - 100), seen('u', old - 1), seen('l', old - 1), seen('e', old)];
    const row = db.prepare('INSERT INTO download_usage (day, client_id, file_id, bytes, requests) VALUES (?, ?, 1, 10, 1)');
    row.run('2026-10-26', withUsage); // 36 days before the 1st of December in Yemen
    row.run('2026-10-27', withUsage); // 35 days: kept
    row.run('2026-12-01', kept);
    setLimit(db, { clientId: limited, rateMbps: 1, until: 'forever', nowMs: (old - 50) * 1000, by: null });
    setLimit(db, { clientId: kept, rateMbps: 1, until: 'today', nowMs: (NOW - 30 * 3600) * 1000, by: null }); // ended at the last midnight
    rememberLink(db, { ip: PHONE, fileId: 1, expiresAt: NOW, clientId: kept });
    rememberLink(db, { ip: PHONE, fileId: 1, expiresAt: NOW + 1, clientId: kept });
    // T130.1 (ق-11.77): the hours, kept 9 days
    const hour = db.prepare('INSERT INTO download_hours (hour, client_id, ip, bytes) VALUES (?, ?, ?, 10)');
    const nowH = Math.floor(nowMs / 3_600_000);
    hour.run(nowH - HOURS_KEEP_DAYS * 24 - 1, kept, PHONE);
    hour.run(nowH - HOURS_KEEP_DAYS * 24, kept, PHONE);
    hour.run(nowH, kept, PHONE);
    expect(HOURS_KEEP_DAYS).toBe(9);
    expect(deleteOldDownloadRows(db, nowMs)).toBe(1 + 1 + 1 + 1 + 1);
    expect(db.prepare('SELECT hour FROM download_hours ORDER BY hour').all()).toEqual([{ hour: nowH - HOURS_KEEP_DAYS * 24 }, { hour: nowH }]);
    expect(db.prepare('SELECT day FROM download_usage ORDER BY day').all()).toEqual([{ day: '2026-10-27' }, { day: '2026-12-01' }]);
    expect(db.prepare('SELECT expires_at FROM download_links').all()).toEqual([{ expires_at: NOW + 1 }]);
    expect(limits()).toMatchObject([{ expires_at: null }]);
    expect(clients().map((c) => c.id).sort()).toEqual([kept, withUsage, limited, edge].sort());
    expect(clients().some((c) => c.id === gone)).toBe(false);
    // the limit that ended freed its client
    expect(clients().find((c) => c.id === kept)?.limit_id).toBeNull();
    // through the nightly clean-up itself
    const h = nightlyCleanup(db, nowMs + USAGE_KEEP_DAYS * 86_400_000 + 86_400_000);
    expect(h.error).toBeNull();
    expect(h.downloads).toBeGreaterThan(0);
  });
});

// ------------------------------------------------------------------ through the backend, as a phone and as the owner
describe('the backend', () => {
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  let clock: number;
  let activity: Activity;
  let log: AccessLog;
  let dir: string;
  let file: string;

  beforeEach(async () => {
    clock = NOW * 1000;
    dir = mkdtempSync(path.join(tmpdir(), 'sa7-dlapp-'));
    file = path.join(dir, 'access.log');
    writeFileSync(file, '');
    setPassword(db, 'fares', PW, clock);
    activity = new Activity({ now: () => clock });
    log = new AccessLog({ file, autoPoll: false, activity, usage: new DownloadUsage(db), now: () => clock });
    app = buildApp({
      db, build: 'test', nasHost: NAS, grantSecret: SECRET, jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false,
      admin: { now: () => clock }, stream: { now: () => clock }, download: { fileCheck: async () => 'ok' }, activity, accessLog: log,
    });
    const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
    cookie = String(r.headers['set-cookie']).split(';')[0] as string;
    await log.poll(); // the first start: from here on
  });
  afterEach(async () => {
    await app.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const nowS = () => Math.floor(clock / 1000);
  const admin = (method: 'GET' | 'PUT' | 'DELETE', url: string, body?: unknown) =>
    app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) }, ...(body !== undefined ? { payload: body as object } : {}) });
  const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;
  const ask = (id: string, body: unknown = {}, ip = PHONE, ua = ANDROID) =>
    app.inject({ method: 'POST', url: `/api/download/${id}`, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': ip, 'user-agent': ua }, payload: body as object });
  const link = async (id: string, deviceId: string | null, ip = PHONE) => {
    const r = await ask(id, deviceId === null ? {} : { deviceId }, ip);
    expect(r.statusCode, r.body).toBe(200);
    return r.json() as { url: string; expiresInS: number };
  };
  /** GET on the link as nginx passes it on; rate: X-Accel-Limit-Rate. */
  const dl = async (url: string, o: { ip?: string; request?: string; range?: string } = {}) => {
    const r = await app.inject({ url, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': o.ip ?? PHONE, ...(o.request ? { 'x-sa7-request': o.request } : {}), ...(o.range ? { range: o.range } : {}) } });
    return { status: r.statusCode, rate: Number(r.headers['x-accel-limit-rate']) };
  };
  const page = async (range = '') => (await admin('GET', `/api/admin/downloads${range}`)).json() as DownloadsPage;
  const limit = (clientId: number, rateMbps: number, until: 'today' | 'forever' = 'today') => admin('PUT', `/api/admin/downloads/clients/${clientId}/limit`, { rateMbps, until });
  const finish = async (request: string, bytes: number, status = 200, ip = PHONE) => {
    const stamp = new Date(clock + 3 * 3600_000).toISOString().slice(0, 19);
    appendFileSync(file, `${ip} [${stamp}+03:00] "GET /dl/AbC123~/x.mkv" ${status} ${bytes} 1.000 "ADM/14" ${request}\n`);
    await log.poll();
  };

  describe('POST /api/download/{id}', () => {
    it('the phone\'s id makes its client, and the link is remembered as its own', async () => {
      const l = await link(FILM, dev('a'));
      expect(clients()).toEqual([{ id: 1, device_id: dev('a'), last_ip: PHONE, device: 'android', limit_id: null, first_at: NOW, last_at: NOW }]);
      const grant = l.url.split('/')[2] as string;
      const g = verifyGrant(SECRET, grant, { now: NOW, ip: PHONE, kinds: ['d'] });
      expect(g.ok && g.grant).toMatchObject({ id: 1, extra: 0 }); // the grant itself is as before
      expect(db.prepare('SELECT ip, file_id, expires_at, client_id FROM download_links').all()).toEqual([{ ip: PHONE, file_id: 1, expires_at: NOW + l.expiresInS, client_id: 1 }]);
      // a page built before the id sends none: its address is its client
      await link(FILM, null, '10.9.67.4');
      expect(clients().map((c) => [c.device_id, c.last_ip])).toEqual([[dev('a'), PHONE], [null, '10.9.67.4']]);
    });

    it('an id that is not one is refused; nothing is kept of a request that is refused', async () => {
      for (const deviceId of ['short', 'a'.repeat(23), `${'a'.repeat(21)}+`, 5, ['x'], { id: 1 }]) {
        const r = await ask(FILM, { deviceId });
        expect(r.statusCode, JSON.stringify(deviceId)).toBe(422);
      }
      expect((await ask(FILM, { deviceId: dev('a'), extra: 1 })).statusCode).toBe(422);
      // a title that may not be downloaded, and one that does not exist
      db.raw.exec('UPDATE tabs SET download = 0');
      expect((await ask(FILM, { deviceId: dev('a') })).statusCode).toBe(404);
      expect((await ask(hex(99), { deviceId: dev('a') })).statusCode).toBe(404);
      expect(clients()).toEqual([]);
      expect(db.prepare('SELECT count(*) AS n FROM download_links').get()).toEqual({ n: 0 });
      // null is "no id", as a page that has none
      db.raw.exec('UPDATE tabs SET download = 1');
      expect((await ask(FILM, { deviceId: null })).statusCode).toBe(200);
    });
  });

  describe('the speed nginx is told', () => {
    it('the policy for everyone (1 MB/s), the owner\'s speed for the subscriber he chose, lower or higher, from his next request', async () => {
      const a = await link(FILM, dev('a'));
      const b = await link(FILM, dev('b'), '10.9.67.4');
      expect((await dl(a.url)).rate).toBe(MB);
      expect((await limit(1, 0.2)).statusCode).toBe(200);
      // the link issued before the limit is slowed at its next request; the other subscriber is not
      expect(await dl(a.url)).toEqual({ status: 200, rate: Math.floor(0.2 * MB) });
      expect((await dl(b.url, { ip: '10.9.67.4' })).rate).toBe(MB);
      // higher than the policy: the limit wins that way too
      await limit(1, 5, 'forever');
      expect((await dl(a.url)).rate).toBe(5 * MB);
      // 0: no cap for him, while the policy caps everyone else
      await limit(1, 0);
      expect((await dl(a.url)).rate).toBe(0);
      expect((await admin('DELETE', '/api/admin/downloads/clients/1/limit')).statusCode).toBe(204);
      expect((await dl(a.url)).rate).toBe(MB);
    });

    it('the limit takes the policy\'s place whatever the policy is: a title\'s own speed, the ratio mode and its ceiling', async () => {
      db.prepare("INSERT INTO title_overrides (title_jf_id, download_rate_mode, download_rate_value) VALUES (?, 'fixed', 8)").run(FILM);
      db.prepare("INSERT INTO settings (key, value) VALUES ('dl.rate_mode', '\"ratio\"'), ('dl.rate_percent', '50'), ('dl.ratio_max_mbps', '0.5')").run();
      const film = await link(FILM, dev('a'));
      const ep = await link(E1, dev('a'));
      expect((await dl(film.url)).rate).toBe(8 * MB);
      // 300 MB in half of its 45 minutes: 0.22 MB/s, under the ceiling of the ratio mode
      expect((await dl(ep.url)).rate).toBe(Math.floor((300 * MB) / 1350));
      await limit(1, 2);
      expect((await dl(film.url)).rate).toBe(2 * MB);
      expect((await dl(ep.url)).rate).toBe(2 * MB);
    });

    it('divided by the downloads he may open at a time, so the ceiling is for the subscriber, not for each connection', async () => {
      db.prepare("INSERT INTO settings (key, value) VALUES ('dl.conn_per_client', '4')").run();
      const a = await link(FILM, dev('a'));
      await limit(1, 2);
      expect((await dl(a.url)).rate).toBe(MB / 2);
      await limit(1, 0.2);
      expect((await dl(a.url)).rate).toBe(FLOOR_BPS);
    });

    it('the link lasts as long as the download takes at the limited speed', async () => {
      const free = await link(FILM, dev('a'));
      // 600 MB at 1 MB/s: 600 s x 1.5 + half an hour, but never under an hour
      expect(free.expiresInS).toBe(3600);
      await limit(1, 0.1);
      const slow = await link(FILM, dev('a'));
      // 600 MB at 0.1 MB/s is 6000 s: x 1.5 + 1800
      expect(slow.expiresInS).toBe(Math.round(Math.ceil((600 * MB) / Math.floor(0.1 * MB)) * 1.5 + 1800));
    });

    it('a phone on the limited address that was not seen before is under the limit; one known before is not', async () => {
      clock -= 600_000;
      await link(FILM, dev('o')); // another phone behind the same address, ten minutes ago
      const a = await link(FILM, dev('a'));
      clock += 600_000;
      await limit(2, 0.2, 'forever');
      clock += 60_000;
      const fresh = await link(FILM, dev('n')); // the limited phone after its data was cleared
      const other = await link(FILM, dev('o'));
      expect((await dl(fresh.url)).rate).toBe(Math.floor(0.2 * MB));
      expect((await dl(a.url)).rate).toBe(Math.floor(0.2 * MB));
      expect((await dl(other.url)).rate).toBe(MB);
      // the limit follows the phone to a new address
      const moved = await link(FILM, dev('a'), '10.9.80.20');
      expect((await dl(moved.url, { ip: '10.9.80.20' })).rate).toBe(Math.floor(0.2 * MB));
    });

    it('"today only" is over at midnight in Yemen', async () => {
      const a = await link(E1, dev('a'));
      await limit(1, 0.2, 'today');
      clock += 21 * 3600_000 - 1000;
      const late = await link(E1, dev('a'));
      expect((await dl(late.url)).rate).toBe(Math.floor(0.2 * MB));
      clock += 1000;
      expect((await dl(late.url)).rate).toBe(MB);
      expect(a.url).not.toBe(late.url);
    });

    it('a link nobody is remembered for (issued before this) is slowed by the limit of its address', async () => {
      const a = await link(FILM, dev('a'));
      db.raw.exec('DELETE FROM download_links');
      expect((await dl(a.url)).rate).toBe(MB);
      await limit(1, 0.2);
      expect((await dl(a.url)).rate).toBe(Math.floor(0.2 * MB));
    });
  });

  describe('GET /api/admin/downloads', () => {
    it('nobody yet: the page with nothing in it', async () => {
      expect(await page()).toEqual({
        range: 'today', from: '2026-12-01', generatedAt: new Date(clock).toISOString(), exact: true, connPerClient: 1,
        now: [], totals: { bytes: 0, files: 0, clients: 0 }, days: [{ day: '2026-12-01', bytes: 0 }], top: [], limits: [],
      });
      expect((await page('?range=7d')).days.map((d) => d.day)).toEqual(['2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01']);
      expect((await page('?range=30d')).days).toHaveLength(30);
      const bad = await admin('GET', '/api/admin/downloads?range=year');
      expect([bad.statusCode, code(bad)]).toEqual([400, 'BAD_REQUEST']);
    });

    it('who downloads now: the address, the device, the files, the speed, and today with what is going on guessed', async () => {
      const film = await link(FILM, dev('a'));
      const ep = await link(E1, dev('a'));
      await dl(film.url, { request: rid(1) });
      clock += 10_000;
      await dl(ep.url, { request: rid(2), range: `bytes=${295 * MB}-` }); // the end of a cut download: 5 MB left
      clock += 20_000;
      const p = await page();
      expect(p.now).toEqual([
        {
          client: { id: 1, ip: PHONE, deviceId: 'aaaaaaaa', device: 'android', userAgent: ANDROID, lastAt: new Date(NOW * 1000).toISOString(), limit: null },
          ip: PHONE,
          files: [
            { name: 'الرسالة', sizeBytes: 600 * MB, rateBps: MB, startedAt: new Date(NOW * 1000).toISOString() },
            { name: 'باب الحارة - الحلقة 1', sizeBytes: 300 * MB, rateBps: MB, startedAt: new Date(NOW * 1000 + 10_000).toISOString() },
          ],
          // 30 s at 1 MB/s, and the 5 MB that were left of the episode (not 20 s of it)
          todayBytes: 30 * MB + 5 * MB,
          estimated: true,
          uncounted: false,
        },
      ]);
      // the episode ends: its real bytes take the guess's place
      await finish(rid(2), 5 * MB, 206);
      const after = await page();
      expect(after.now[0]?.files.map((f) => f.name)).toEqual(['الرسالة']);
      expect(after.now[0]?.todayBytes).toBe(30 * MB + 5 * MB);
      expect(after.totals).toEqual({ bytes: 5 * MB, files: 1, clients: 1 });
      // the film is cut after 12 MB: no longer "now", and today is what really left the server
      await finish(rid(1), 12 * MB);
      const done = await page();
      expect(done.now).toEqual([]);
      expect(done.totals).toEqual({ bytes: 17 * MB, files: 2, clients: 1 });
      expect(done.top).toEqual([{ client: expect.objectContaining({ id: 1, deviceId: 'aaaaaaaa' }), bytes: 17 * MB, files: 2, lastDay: '2026-12-01' }]);
      expect(done.days).toEqual([{ day: '2026-12-01', bytes: 17 * MB }]);
    });

    it('a download without a cap is not guessed, and says so; two subscribers, the one who downloaded more first', async () => {
      const a = await link(FILM, dev('a'));
      const b = await link(E1, dev('b'), '10.9.67.4');
      await limit(1, 0); // no cap for the first
      await dl(a.url, { request: rid(1) });
      await dl(b.url, { request: rid(2), ip: '10.9.67.4' });
      clock += 8000;
      const p = await page();
      expect(p.now.map((n) => [n.ip, n.todayBytes, n.estimated, n.uncounted, n.files[0]?.rateBps])).toEqual([
        ['10.9.67.4', 8 * MB, true, false, MB],
        [PHONE, 0, false, true, 0],
      ]);
      expect(p.now[1]?.client?.limit).toMatchObject({ rateMbps: 0, createdBy: 'fares' });
    });

    it('two phones behind one address, both downloading: each is its own line', async () => {
      const a = await link(FILM, dev('a'));
      const b = await link(E1, dev('b'));
      await dl(a.url, { request: rid(1) });
      clock += 2000;
      await dl(b.url, { request: rid(2) });
      // (the address allows one download at a time: nginx would refuse the second; the backend lets both through)
      clock += 3000;
      const p = await page();
      expect(p.now.map((n) => [n.client?.deviceId, n.ip, n.files.map((f) => f.name), n.todayBytes])).toEqual([
        ['aaaaaaaa', PHONE, ['الرسالة'], 5 * MB],
        ['bbbbbbbb', PHONE, ['باب الحارة - الحلقة 1'], 3 * MB],
      ]);
    });

    it('nginx\'s log not read: the addresses of the last two minutes, and no guess', async () => {
      const a = await link(FILM, dev('a'));
      await dl(a.url, { request: rid(1) });
      const b = await link(E1, dev('b'), '10.9.67.4');
      clock += 121_000; // past the two minutes the log counts as read
      expect((await page()).now).toEqual([]); // and past the two minutes an address counts for
      await dl(b.url, { request: rid(3), ip: '10.9.67.4' });
      await dl(a.url, { request: rid(2), ip: PHONE });
      const p = await page();
      expect(p.exact).toBe(false);
      // each address its own line, though nothing else is known of either; equal, they are in the order of their addresses
      expect(p.now).toEqual([
        { client: null, ip: PHONE, files: [], todayBytes: 0, estimated: false, uncounted: false },
        { client: null, ip: '10.9.67.4', files: [], todayBytes: 0, estimated: false, uncounted: false },
      ]);
    });

    it('a link nobody is remembered for shows by its address, with its file', async () => {
      const a = await link(FILM, dev('a'));
      db.raw.exec('DELETE FROM download_links');
      await dl(a.url, { request: rid(1) });
      clock += 4000;
      const p = await page();
      expect(p.now).toMatchObject([{ client: null, ip: PHONE, files: [{ name: 'الرسالة' }], todayBytes: 4 * MB, estimated: true }]);
      // its bytes are its address's
      await finish(rid(1), 3 * MB);
      const done = await page();
      expect(done.top).toMatchObject([{ client: { ip: PHONE, deviceId: null, device: 'other' }, bytes: 3 * MB, files: 1 }]);
    });

    it('a file that left the catalogue has no name; the days of a range; the most first, 20 at most', async () => {
      const row = db.prepare('INSERT INTO download_usage (day, client_id, file_id, bytes, requests) VALUES (?, ?, ?, ?, 1)');
      for (let n = 0; n < 22; n++) {
        const c = clientAsking(db, { deviceId: `id${String(n).padStart(20, '0')}`, ip: `10.9.3.${n}`, userAgent: ANDROID, nowS: NOW - 86_400 }).clientId;
        row.run(n % 2 ? '2026-11-30' : '2026-11-25', c, 1, (n + 1) * MB);
      }
      const week = await page('?range=7d');
      expect(week.top).toHaveLength(20);
      expect(week.top.slice(0, 2).map((t) => [t.client.ip, t.bytes, t.lastDay])).toEqual([['10.9.3.21', 22 * MB, '2026-11-30'], ['10.9.3.20', 21 * MB, '2026-11-25']]);
      expect(week.totals).toEqual({ bytes: (22 * 23 * MB) / 2, files: 1, clients: 22 });
      expect(week.days.find((d) => d.day === '2026-11-30')?.bytes).toBe((2 + 4 + 6 + 8 + 10 + 12 + 14 + 16 + 18 + 20 + 22) * MB);
      expect((await page()).top).toEqual([]);
      // a download going on of a file deleted since
      const a = await link(FILM, dev('a'));
      await dl(a.url, { request: rid(1) });
      db.raw.exec('DELETE FROM media_files WHERE id = 1');
      expect((await page()).now[0]?.files).toEqual([{ name: null, sizeBytes: null, rateBps: MB, startedAt: new Date(clock).toISOString() }]);
    });

    it('the limits that hold, each with the phones under it, also when nobody downloads', async () => {
      await link(FILM, dev('a'));
      await limit(1, 0.5, 'forever');
      clock += 60_000;
      await link(FILM, dev('n')); // falls under it
      await link(FILM, dev('z'), '10.9.99.9');
      await limit(3, 3, 'today');
      const p = await page();
      expect(p.limits).toEqual([
        {
          limit: { id: 2, rateMbps: 3, expiresAt: new Date((NOW + 21 * 3600) * 1000).toISOString(), createdAt: new Date(clock).toISOString(), createdBy: 'fares' },
          ip: '10.9.99.9',
          clients: [expect.objectContaining({ id: 3, deviceId: 'zzzzzzzz' })],
        },
        {
          limit: { id: 1, rateMbps: 0.5, expiresAt: null, createdAt: new Date(NOW * 1000).toISOString(), createdBy: 'fares' },
          ip: PHONE,
          clients: [expect.objectContaining({ id: 2, deviceId: 'nnnnnnnn' }), expect.objectContaining({ id: 1, deviceId: 'aaaaaaaa' })],
        },
      ]);
      // over at midnight, to the second: no longer listed (in steps: the owner's session ends after 12 idle hours)
      clock += 11 * 3600_000;
      expect((await page()).limits.map((l) => l.limit.id)).toEqual([2, 1]);
      clock = (NOW + 21 * 3600) * 1000 - 1000;
      expect((await page()).limits.map((l) => l.limit.id)).toEqual([2, 1]);
      clock += 1000;
      expect((await page()).limits.map((l) => l.limit.id)).toEqual([1]);
    });
  });

  describe('PUT and DELETE …/clients/{id}/limit', () => {
    it('sets the speed and says what holds; replaces the one before; removes it', async () => {
      await link(FILM, dev('a'));
      const r = await limit(1, 0.5, 'today');
      expect(r.json()).toEqual({
        id: 1, ip: PHONE, deviceId: 'aaaaaaaa', device: 'android', userAgent: ANDROID, lastAt: new Date(NOW * 1000).toISOString(),
        limit: { id: 1, rateMbps: 0.5, expiresAt: new Date((NOW + 21 * 3600) * 1000).toISOString(), createdAt: new Date(NOW * 1000).toISOString(), createdBy: 'fares' },
      });
      expect((await limit(1, 2, 'forever')).json().limit).toMatchObject({ rateMbps: 2, expiresAt: null, createdBy: 'fares' });
      expect(limits()).toHaveLength(1);
      expect((await admin('DELETE', '/api/admin/downloads/clients/1/limit')).statusCode).toBe(204);
      expect(limits()).toEqual([]);
      const again = await admin('DELETE', '/api/admin/downloads/clients/1/limit');
      expect([again.statusCode, again.json().error.message]).toEqual([404, 'لا قيد على هذا الجهاز.']);
    });

    it('refuses a speed or a duration that is not one, another field, and a device that does not exist', async () => {
      await link(FILM, dev('a'));
      for (const body of [{ rateMbps: 0.05, until: 'today' }, { rateMbps: 101, until: 'today' }, { rateMbps: -1, until: 'today' }, { rateMbps: '1', until: 'today' }, { rateMbps: 1, until: 'week' }, { rateMbps: 1 }, { until: 'today' }, { rateMbps: 1, until: 'today', ip: PHONE }, {}]) {
        const r = await admin('PUT', '/api/admin/downloads/clients/1/limit', body);
        expect([r.statusCode, code(r)], JSON.stringify(body)).toEqual([422, 'VALIDATION']);
      }
      expect(limits()).toEqual([]);
      for (const id of ['99', 'abc', '0x1', '1.5', '-1', '%201', '9'.repeat(16)]) {
        const put = await admin('PUT', `/api/admin/downloads/clients/${id}/limit`, { rateMbps: 1, until: 'today' });
        expect([put.statusCode, put.json().error.message], id).toEqual([404, 'لم نجد هذا الجهاز.']);
        expect((await admin('DELETE', `/api/admin/downloads/clients/${id}/limit`)).statusCode, id).toBe(404);
      }
      expect(limits()).toEqual([]);
    });

    it('the owner only, from the server, with the admin header on changes', async () => {
      await link(FILM, dev('a'));
      const from = (headers: Record<string, string>, method: 'GET' | 'PUT' | 'DELETE' = 'GET', url = '/api/admin/downloads') =>
        app.inject({ method, url, remoteAddress: '127.0.0.1', headers, ...(method === 'PUT' ? { payload: { rateMbps: 1, until: 'today' } } : {}) }).then((r) => r.statusCode);
      expect(await from({})).toBe(401);
      expect(await from({ cookie, 'x-real-ip': PHONE })).toBe(403);
      expect(await from({ cookie }, 'PUT', '/api/admin/downloads/clients/1/limit')).toBe(403);
      expect(await from({ cookie }, 'DELETE', '/api/admin/downloads/clients/1/limit')).toBe(403);
      expect(await from({ 'x-sa7-admin': '1' }, 'PUT', '/api/admin/downloads/clients/1/limit')).toBe(401);
      expect(limits()).toEqual([]);
      expect(nowS()).toBe(NOW);
    });
  });
});

describe('the backend started as on the server (the log by its path)', () => {
  it('counts the downloads of that log: the first read pins where the count starts', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'sa7-dlpath-'));
    const file = path.join(dir, 'access.log');
    const past = `10.9.67.3 [2026-12-01T03:00:00+03:00] "GET /dl/AbC123~/x.mkv" 200 5000 1.000 "ADM/14" ${rid(1)}\n`;
    writeFileSync(file, past);
    const app = buildApp({ db, build: 'test', nasHost: NAS, grantSecret: SECRET, jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, accessLog: file });
    try {
      const position = () => new DownloadUsage(db).position();
      for (let i = 0; i < 100 && position() === null; i++) await new Promise((resolve) => setTimeout(resolve, 20));
      expect(position()).toMatchObject({ offset: past.length });
      // nothing of the past is counted
      expect(db.prepare('SELECT count(*) AS n FROM download_usage').get()).toEqual({ n: 0 });
    } finally {
      await app.close(); // stops the reader: nothing holds the log when the folder goes
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
