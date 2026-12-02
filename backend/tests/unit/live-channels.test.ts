// T079 — The live channels (FR-1401, FR-1402, FR-1403; contract 4 and 6.7; data-model "002_live"):
// what the owner does from /admin and what a phone gets from /api/live/channels after each change.

import type { LightMyRequestResponse } from 'fastify';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { imageKind, IMPORT_MAX_LINES, LOCAL_SOURCE, LOGO_MAX_BYTES, readLiveFolder, sourceProblem } from '../../src/live/channels.js';

const NOW = 1_796_083_200; // 2026-12-01T00:00:00Z
const PW = 'كلمة-سر-طويلة 2026';
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(40, 2)]);
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([40, 0, 0, 0]), Buffer.from('WEBP'), Buffer.alloc(40, 3)]);

let db: Db;
let app: ReturnType<typeof buildApp>;
let cookie: string;
let root: string;
let liveDir: string;
let dataDir: string;
let clock = NOW * 1000;

beforeEach(async () => {
  clock = NOW * 1000;
  root = mkdtempSync(path.join(tmpdir(), 'sa7-live-'));
  liveDir = path.join(root, 'live');
  dataDir = path.join(root, 'data');
  mkdirSync(liveDir);
  mkdirSync(dataDir);
  for (const f of ['live1.m3u8', 'live2.m3u8', 'sport_hd-2.m3u8', 'live1_00012.ts', 'notes.txt']) writeFileSync(path.join(liveDir, f), '#EXTM3U\n');
  db = openDatabase(':memory:');
  migrate(db);
  setPassword(db, 'fares', PW, NOW * 1000);
  app = buildApp({
    db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false,
    admin: { now: () => clock }, stream: { now: () => clock }, live: { dataDir, liveDirInitial: liveDir },
  });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
});
afterEach(async () => {
  await app.close();
  db.close();
  rmSync(root, { recursive: true, force: true });
});

const admin = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, body?: unknown) =>
  app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) }, ...(body !== undefined ? { payload: body as object } : {}) });
const upload = (id: number, picture: Buffer, type = 'image/png') =>
  app.inject({ method: 'POST', url: `/api/admin/channels/${id}/logo`, remoteAddress: '127.0.0.1', headers: { cookie, 'x-sa7-admin': '1', 'content-type': type }, payload: picture });
const phone = (url = '/api/live/channels') => (clock += 3000, app.inject({ method: 'GET', url, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3' } }));
const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;
const details = (r: LightMyRequestResponse) => (r.json() as { error: { details: Record<string, string> } }).error.details;
interface Ch { id: number; name: string; groupId: number | null; logo: string | null; url: string; status: string; sourceType?: string; source?: string; visible?: boolean; sortOrder?: number }
interface Listing { liveDir: { path: string; exists: boolean; files: string[] }; groups: { id: number; name: string; sortOrder: number; channels: number }[]; channels: Ch[] }
const listing = async () => (await admin('GET', '/api/admin/channels')).json() as Listing;
const live = async () => (await phone()).json() as { groups: { id: number; name: string }[]; channels: Ch[] };
const add = async (body: Record<string, unknown>) => (await admin('POST', '/api/admin/channels', body)).json() as Ch;

describe('the migration', () => {
  it('brings the four groups of the plan, in order, and no channel', async () => {
    const l = await listing();
    expect(l.groups.map((g) => [g.name, g.sortOrder, g.channels])).toEqual([['رياضة', 1, 0], ['أخبار', 2, 0], ['أطفال', 3, 0], ['منوعات', 4, 0]]);
    expect(l.channels).toEqual([]);
    expect(await live()).toEqual({ groups: [], channels: [] });
  });

  it('the database itself refuses a local source that is a path', () => {
    const ins = (s: string) => db.prepare("INSERT INTO channels (name, source_type, source) VALUES ('x', 'local', ?)").run(s);
    for (const bad of ['../x.m3u8', 'a/b.m3u8', 'a' + String.fromCharCode(92) + 'b.m3u8', 'x.ts', 'a..b.m3u8']) expect(() => ins(bad), bad).toThrow();
    expect(() => ins('ok_1.m3u8')).not.toThrow();
  });
});

describe('the guard covers these routes too', () => {
  it('a phone: 403 on the admin routes, and the list of channels is open to it', async () => {
    for (const [m, u] of [['GET', '/api/admin/channels'], ['POST', '/api/admin/channels'], ['POST', '/api/admin/channel-groups'], ['PUT', '/api/admin/channels/order'], ['POST', '/api/admin/channels/1/logo']] as const) {
      const r = await app.inject({ method: m, url: u, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3', cookie, 'x-sa7-admin': '1' } });
      expect(r.statusCode, `${m} ${u}`).toBe(403);
    }
    expect((await phone()).statusCode).toBe(200);
  });

  it('no session: 401; a change without X-Sa7-Admin: 403, and nothing is added', async () => {
    expect((await app.inject({ url: '/api/admin/channels', remoteAddress: '127.0.0.1' })).statusCode).toBe(401);
    const r = await app.inject({ method: 'POST', url: '/api/admin/channels', remoteAddress: '127.0.0.1', headers: { cookie }, payload: { name: 'x', sourceType: 'local', source: 'live1.m3u8' } });
    expect(r.statusCode).toBe(403);
    expect((await listing()).channels).toEqual([]);
  });
});

describe('the live folder', () => {
  it('is shown with the playlists a channel could use, and only those', async () => {
    const l = await listing();
    expect(l.liveDir).toEqual({ path: liveDir, exists: true, files: ['live1.m3u8', 'live2.m3u8', 'sport_hd-2.m3u8'] });
  });

  it('a folder that is not there is said so, and a local channel is refused with the reason', async () => {
    rmSync(liveDir, { recursive: true });
    expect((await listing()).liveDir).toEqual({ path: liveDir, exists: false, files: [] });
    const r = await admin('POST', '/api/admin/channels', { name: 'beIN 1', sourceType: 'local', source: 'live1.m3u8' });
    expect(r.statusCode).toBe(422);
    expect(details(r).source).toMatch(/live folder does not exist/);
  });

  it('follows the setting live.dir once the owner has set it', async () => {
    const other = path.join(root, 'live-b');
    mkdirSync(other);
    writeFileSync(path.join(other, 'ch9.m3u8'), '#EXTM3U\n');
    db.prepare("INSERT INTO settings (key, value) VALUES ('live.dir', ?)").run(JSON.stringify(other));
    expect((await listing()).liveDir).toEqual({ path: other, exists: true, files: ['ch9.m3u8'] });
    expect((await admin('POST', '/api/admin/channels', { name: 'تسعة', sourceType: 'local', source: 'ch9.m3u8' })).statusCode).toBe(201);
    expect((await admin('POST', '/api/admin/channels', { name: 'واحد', sourceType: 'local', source: 'live1.m3u8' })).statusCode).toBe(422);
  });

  it('readLiveFolder: a file instead of a folder is "not there"; names sort as people count', () => {
    expect(readLiveFolder(path.join(liveDir, 'notes.txt'))).toEqual({ path: path.join(liveDir, 'notes.txt'), exists: false, files: [] });
    for (const f of ['live10.m3u8', 'live9.m3u8']) writeFileSync(path.join(liveDir, f), '');
    expect(readLiveFolder(liveDir).files).toEqual(['live1.m3u8', 'live2.m3u8', 'live9.m3u8', 'live10.m3u8', 'sport_hd-2.m3u8']);
  });
});

describe('adding a channel', () => {
  it('a local playlist: 201, last in the order, visible; the phone gets it at /live/<file> with its group', async () => {
    const r = await admin('POST', '/api/admin/channels', { name: '  beIN Sports 1 ', groupId: 1, sourceType: 'local', source: 'live1.m3u8' });
    expect(r.statusCode).toBe(201);
    expect(r.json()).toEqual({ id: 1, name: 'beIN Sports 1', groupId: 1, logo: null, url: '/live/live1.m3u8', status: 'unknown', sourceType: 'local', source: 'live1.m3u8', visible: true, sortOrder: 1, checkedAt: null, lastChangeAt: null, alert: false });
    const second = await add({ name: 'الجزيرة', groupId: 2, sourceType: 'local', source: 'live2.m3u8' });
    expect(second.sortOrder).toBe(2);
    expect(await live()).toEqual({
      groups: [{ id: 1, name: 'رياضة' }, { id: 2, name: 'أخبار' }],
      channels: [
        { id: 1, name: 'beIN Sports 1', groupId: 1, logo: null, url: '/live/live1.m3u8', status: 'unknown' },
        { id: 2, name: 'الجزيرة', groupId: 2, logo: null, url: '/live/live2.m3u8', status: 'unknown' },
      ],
    });
  });

  it('an outside address is kept as it is; one with a password in it, or not http, is refused', async () => {
    const ok = await add({ name: 'قناة خارجية', sourceType: 'url', source: 'http://10.0.0.5:8080/hls/ch1.m3u8?x=1' });
    expect(ok).toMatchObject({ url: 'http://10.0.0.5:8080/hls/ch1.m3u8?x=1', sourceType: 'url', groupId: null });
    for (const [bad, why] of [['http://user:pw@host/a.m3u8', /user name or password/], ['rtmp://host/live', /http:\/\/ or https:\/\//], ['live1.m3u8', /full address/], ['javascript:alert(1)', /http:\/\/ or https:\/\//]] as const) {
      const r = await admin('POST', '/api/admin/channels', { name: 'x', sourceType: 'url', source: bad });
      expect(r.statusCode, bad).toBe(422);
      expect(details(r).source, bad).toMatch(why);
    }
  });

  it('a local source must be a plain playlist name whose file is in the folder now', async () => {
    const cases: [string, RegExp][] = [
      ['live7.m3u8', /no such file/], // not there
      ['../live1.m3u8', /playlist name/], ['sub/live1.m3u8', /playlist name/], ['live1.ts', /playlist name/], ['live 1.m3u8', /playlist name/],
      ['قناة.m3u8', /playlist name/], ['live1.m3u8.bak', /playlist name/], ['.m3u8', /playlist name/],
    ];
    for (const [source, why] of cases) {
      const r = await admin('POST', '/api/admin/channels', { name: 'x', sourceType: 'local', source });
      expect(r.statusCode, source).toBe(422);
      expect(details(r).source, source).toMatch(why);
    }
    expect((await listing()).channels).toEqual([]);
  });

  it('the file is found letter for letter (Windows would open LIVE1.m3u8 too, nginx would then be asked for another name)', () => {
    expect(sourceProblem('local', 'LIVE1.m3u8', liveDir)).toMatch(/no such file/);
    expect(sourceProblem('local', 'live1.m3u8', liveDir)).toBeNull();
  });

  it('the same file or address cannot be two channels', async () => {
    await add({ name: 'أ', sourceType: 'local', source: 'live1.m3u8' });
    const r = await admin('POST', '/api/admin/channels', { name: 'ب', sourceType: 'local', source: 'live1.m3u8' });
    expect(r.statusCode).toBe(422);
    expect(details(r).source).toMatch(/another channel/);
  });

  it('a name is needed, 60 characters at most, no control characters; a group must exist; no unknown field', async () => {
    const base = { sourceType: 'local', source: 'live1.m3u8' };
    for (const body of [{ ...base }, { ...base, name: '   ' }, { ...base, name: 'س'.repeat(61) }, { ...base, name: 'a' + String.fromCharCode(7) + 'b' }, { ...base, name: 'x', groupId: 99 }, { ...base, name: 'x', logoFile: '../x' }, { ...base, name: 'x', sourceType: 'file' }]) {
      const r = await admin('POST', '/api/admin/channels', body);
      expect(r.statusCode, JSON.stringify(body)).toBe(422);
      expect(code(r)).toBe('VALIDATION');
    }
    expect((await admin('POST', '/api/admin/channels', { ...base, name: 'س'.repeat(60) })).statusCode).toBe(201);
  });
});

describe('changing a channel', () => {
  beforeEach(async () => {
    await add({ name: 'beIN 1', groupId: 1, sourceType: 'local', source: 'live1.m3u8' });
    await add({ name: 'الجزيرة', groupId: 2, sourceType: 'local', source: 'live2.m3u8' });
  });

  it('name, group, visibility: any of them; a hidden channel leaves the phone, and its group with it', async () => {
    expect((await admin('PUT', '/api/admin/channels/1', { name: 'beIN Sports 1 HD' })).json()).toMatchObject({ id: 1, name: 'beIN Sports 1 HD', groupId: 1 });
    expect((await admin('PUT', '/api/admin/channels/1', { groupId: null })).json()).toMatchObject({ groupId: null, name: 'beIN Sports 1 HD' });
    expect((await admin('PUT', '/api/admin/channels/2', { visible: false })).json()).toMatchObject({ visible: false });
    const l = await live();
    expect(l.channels.map((c) => c.id)).toEqual([1]);
    expect(l.groups).toEqual([]); // channel 1 has no group now, and the news group has nothing to show
    expect((await listing()).channels.map((c) => [c.id, c.visible])).toEqual([[1, true], [2, false]]);
  });

  it('another source is checked like a new one; the same source again is not looked at', async () => {
    expect((await admin('PUT', '/api/admin/channels/1', { source: 'live7.m3u8' })).statusCode).toBe(422);
    expect((await admin('PUT', '/api/admin/channels/1', { source: 'live2.m3u8' })).statusCode).toBe(422); // channel 2 has it
    expect((await admin('PUT', '/api/admin/channels/1', { source: 'sport_hd-2.m3u8' })).json()).toMatchObject({ url: '/live/sport_hd-2.m3u8' });
    expect((await admin('PUT', '/api/admin/channels/1', { sourceType: 'url', source: 'https://tv.example/a.m3u8' })).json()).toMatchObject({ url: 'https://tv.example/a.m3u8', sourceType: 'url' });
    // changing only the kind leaves a source that does not fit it
    expect((await admin('PUT', '/api/admin/channels/2', { sourceType: 'url' })).statusCode).toBe(422);
  });

  it('a channel whose file is gone for now can still be renamed and hidden', async () => {
    rmSync(path.join(liveDir, 'live1.m3u8'));
    expect((await admin('PUT', '/api/admin/channels/1', { name: 'beIN (متوقفة)', visible: false })).statusCode).toBe(200);
    expect((await admin('PUT', '/api/admin/channels/1', { source: 'live1.m3u8', name: 'x' })).statusCode).toBe(200); // unchanged source: not looked at
  });

  it('what the checker knew belongs to the old source: it is forgotten when the source changes, kept otherwise', async () => {
    db.prepare("INSERT INTO channel_health (channel_id, status, checked_at) VALUES (1, 'stalled', ?), (2, 'ok', ?)").run(NOW, NOW);
    expect((await live()).channels.map((c) => c.status)).toEqual(['stalled', 'ok']);
    await admin('PUT', '/api/admin/channels/2', { name: 'الجزيرة مباشر' });
    await admin('PUT', '/api/admin/channels/1', { source: 'sport_hd-2.m3u8' });
    expect((await listing()).channels.map((c) => [c.status, (c as unknown as { checkedAt: string | null }).checkedAt])).toEqual([['unknown', null], ['ok', '2026-12-01T00:00:00.000Z']]);
  });

  it('nothing to change, a number that is not there, an id that is not a number', async () => {
    expect((await admin('PUT', '/api/admin/channels/1', {})).statusCode).toBe(422);
    expect((await admin('PUT', '/api/admin/channels/99', { name: 'x' })).statusCode).toBe(404);
    expect((await admin('PUT', '/api/admin/channels/abc', { name: 'x' })).statusCode).toBe(404);
    expect((await admin('DELETE', '/api/admin/channels/99')).statusCode).toBe(404);
  });

  it('deleting: 204, gone from both lists, its logo file removed, the other channel untouched', async () => {
    await upload(1, PNG);
    expect(readdirSync(path.join(dataDir, 'logos'))).toEqual(['1.png']);
    expect((await admin('DELETE', '/api/admin/channels/1')).statusCode).toBe(204);
    expect((await listing()).channels.map((c) => c.id)).toEqual([2]);
    expect((await live()).channels.map((c) => c.id)).toEqual([2]);
    expect(readdirSync(path.join(dataDir, 'logos'))).toEqual([]);
  });
});

describe('the order', () => {
  beforeEach(async () => {
    for (const [n, s] of [['أ', 'live1.m3u8'], ['ب', 'live2.m3u8'], ['ج', 'sport_hd-2.m3u8']] as const) await add({ name: n, sourceType: 'local', source: s });
  });

  it('every channel once, in the wanted order: the phone sees it at once', async () => {
    const r = await admin('PUT', '/api/admin/channels/order', { ids: [3, 1, 2] });
    expect(r.statusCode).toBe(200);
    expect((r.json() as Listing).channels.map((c) => [c.id, c.sortOrder])).toEqual([[3, 1], [1, 2], [2, 3]]);
    expect((await live()).channels.map((c) => c.name)).toEqual(['ج', 'أ', 'ب']);
  });

  it('one missing, one twice, one unknown: refused, and the order stays', async () => {
    for (const ids of [[3, 1], [3, 1, 1], [3, 1, 2, 9], []]) expect((await admin('PUT', '/api/admin/channels/order', { ids })).statusCode, String(ids)).toBe(422);
    expect((await listing()).channels.map((c) => c.id)).toEqual([1, 2, 3]);
  });
});

describe('groups', () => {
  it('add, rename, reorder; the phone gets the groups in that order', async () => {
    const g = await admin('POST', '/api/admin/channel-groups', { name: ' أفلام ' });
    expect(g.statusCode).toBe(201);
    expect(g.json()).toEqual({ id: 5, name: 'أفلام', sortOrder: 5, channels: 0 });
    expect((await admin('PUT', '/api/admin/channel-groups/5', { name: 'قنوات الأفلام' })).json()).toMatchObject({ id: 5, name: 'قنوات الأفلام' });
    await add({ name: 'أ', groupId: 5, sourceType: 'local', source: 'live1.m3u8' });
    await add({ name: 'ب', groupId: 1, sourceType: 'local', source: 'live2.m3u8' });
    const r = await admin('PUT', '/api/admin/channel-groups/order', { ids: [5, 4, 3, 2, 1] });
    expect((r.json() as Listing).groups.map((x) => x.id)).toEqual([5, 4, 3, 2, 1]);
    expect((await live()).groups).toEqual([{ id: 5, name: 'قنوات الأفلام' }, { id: 1, name: 'رياضة' }]);
  });

  it('a name that exists, an empty one, one too long, an order with a group missing: refused', async () => {
    expect((await admin('POST', '/api/admin/channel-groups', { name: 'رياضة' })).statusCode).toBe(422);
    expect((await admin('PUT', '/api/admin/channel-groups/2', { name: 'رياضة' })).statusCode).toBe(422);
    expect((await admin('PUT', '/api/admin/channel-groups/2', { name: 'أخبار' })).statusCode).toBe(200); // its own name
    expect((await admin('POST', '/api/admin/channel-groups', { name: ' ' })).statusCode).toBe(422);
    expect((await admin('POST', '/api/admin/channel-groups', { name: 'س'.repeat(31) })).statusCode).toBe(422);
    expect((await admin('PUT', '/api/admin/channel-groups/order', { ids: [1, 2, 3] })).statusCode).toBe(422);
    expect((await admin('PUT', '/api/admin/channel-groups/77', { name: 'x' })).statusCode).toBe(404);
  });

  it('only an empty group is deleted; one with channels says how many', async () => {
    await add({ name: 'أ', groupId: 1, sourceType: 'local', source: 'live1.m3u8' });
    const r = await admin('DELETE', '/api/admin/channel-groups/1');
    expect(r.statusCode).toBe(409);
    expect((r.json() as { error: { message: string; details: { channels: number } } }).error).toMatchObject({ details: { channels: 1 } });
    expect((await admin('DELETE', '/api/admin/channel-groups/4')).statusCode).toBe(204);
    expect((await listing()).groups.map((g) => g.id)).toEqual([1, 2, 3]);
    expect((await admin('DELETE', '/api/admin/channel-groups/4')).statusCode).toBe(404);
  });
});

describe('logos', () => {
  beforeEach(async () => {
    await add({ name: 'beIN 1', sourceType: 'local', source: 'live1.m3u8' });
  });

  it('a PNG: written as <id>.png in data/logos, and the phone gets its address', async () => {
    const r = await upload(1, PNG);
    expect(r.statusCode).toBe(200);
    expect((r.json() as Ch).logo).toBe(`/live-logos/1.png?v=${NOW}`);
    expect(readFileSync(path.join(dataDir, 'logos', '1.png')).equals(PNG)).toBe(true);
    expect((await live()).channels[0]?.logo).toBe(`/live-logos/1.png?v=${NOW}`);
  });

  it('the kind is read from the picture, not from what the request says; another kind replaces the old file', async () => {
    await upload(1, PNG);
    clock += 60_000;
    const r = await upload(1, WEBP, 'image/png');
    expect((r.json() as Ch).logo).toBe(`/live-logos/1.webp?v=${NOW + 60}`); // a new address: the phone does not keep the old picture
    expect(readdirSync(path.join(dataDir, 'logos'))).toEqual(['1.webp']);
    await upload(1, JPG, 'image/webp');
    expect(readdirSync(path.join(dataDir, 'logos'))).toEqual(['1.jpg']);
  });

  it('not a picture, an SVG, an empty body, JSON: 422 and nothing written', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    for (const [b, t] of [[Buffer.from('hello world, not a picture'), 'image/png'], [svg, 'image/png'], [Buffer.alloc(0), 'image/png']] as const) {
      const r = await upload(1, b, t);
      expect(r.statusCode, t).toBe(422);
      expect(details(r).logo).toMatch(/PNG, JPEG or WebP/);
    }
    expect((await admin('POST', '/api/admin/channels/1/logo', { picture: 'x' })).statusCode).toBe(422);
    expect((await upload(1, svg, 'image/svg+xml')).statusCode).toBeGreaterThanOrEqual(400);
    expect(existsSync(path.join(dataDir, 'logos')) ? readdirSync(path.join(dataDir, 'logos')) : []).toEqual([]);
    expect((await listing()).channels[0]?.logo).toBeNull();
  });

  it('512 KB at most', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(LOGO_MAX_BYTES)]);
    expect((await upload(1, big)).statusCode).toBe(413);
    const fits = Buffer.concat([PNG, Buffer.alloc(LOGO_MAX_BYTES - PNG.length)]);
    expect((await upload(1, fits)).statusCode).toBe(200);
  });

  it('a channel that is not there: 404, and no file is left', async () => {
    expect((await upload(9, PNG)).statusCode).toBe(404);
    expect(existsSync(path.join(dataDir, 'logos', '9.png'))).toBe(false);
  });

  it('removing it: the file goes, the channel stays', async () => {
    await upload(1, PNG);
    const r = await admin('DELETE', '/api/admin/channels/1/logo');
    expect((r.json() as Ch).logo).toBeNull();
    expect(readdirSync(path.join(dataDir, 'logos'))).toEqual([]);
    expect((await admin('DELETE', '/api/admin/channels/1/logo')).statusCode).toBe(200); // again: nothing to remove, no error
  });

  it('imageKind', () => {
    expect([imageKind(PNG), imageKind(JPG), imageKind(WEBP)]).toEqual(['png', 'jpg', 'webp']);
    expect(imageKind(Buffer.from('RIFF....WAVEfmt '))).toBeNull();
    expect(imageKind(Buffer.from('GIF89a'))).toBeNull();
    expect(imageKind(Buffer.alloc(2))).toBeNull();
  });
});

describe('import', () => {
  it('a line a channel: name, file or address, group; a new group is made; both commas work', async () => {
    const lines = ['beIN 1,live1.m3u8,رياضة', '', 'الجزيرة، live2.m3u8 ، أخبار', ' قناة أفلام , http://10.0.0.5/hls/m.m3u8 , أفلام عربية', 'بلا مجموعة,sport_hd-2.m3u8'].join('\n');
    const r = await admin('POST', '/api/admin/channels/import', { lines });
    expect(r.statusCode).toBe(200);
    const body = r.json() as Listing & { added: number; groupsAdded: string[] };
    expect(body.added).toBe(4);
    expect(body.groupsAdded).toEqual(['أفلام عربية']);
    expect(body.channels.map((c) => [c.name, c.url, c.groupId, c.sortOrder])).toEqual([
      ['beIN 1', '/live/live1.m3u8', 1, 1], ['الجزيرة', '/live/live2.m3u8', 2, 2], ['قناة أفلام', 'http://10.0.0.5/hls/m.m3u8', 5, 3], ['بلا مجموعة', '/live/sport_hd-2.m3u8', null, 4],
    ]);
    expect((await live()).channels).toHaveLength(4);
  });

  it('all or nothing: every bad line is named by its number, and no channel or group is added', async () => {
    await add({ name: 'موجودة', sourceType: 'local', source: 'live2.m3u8' });
    const lines = ['beIN 1,live1.m3u8,رياضة', 'ناقص', 'مكرر,live1.m3u8', 'مستعمل,live2.m3u8', 'غير موجود,live9.m3u8,مجموعة جديدة', ',live1.m3u8', `${'س'.repeat(61)},sport_hd-2.m3u8`].join('\n');
    const r = await admin('POST', '/api/admin/channels/import', { lines });
    expect(r.statusCode).toBe(422);
    expect(details(r)).toEqual({
      'line 2': 'name,file or address,group',
      'line 3': 'the same file or address is on an earlier line',
      'line 4': 'a channel already uses it',
      'line 5': 'no such file in the live folder: live9.m3u8',
      'line 6': 'the name: 1 to 60 characters',
      'line 7': 'the name: 1 to 60 characters',
    });
    const l = await listing();
    expect(l.channels.map((c) => c.name)).toEqual(['موجودة']);
    expect(l.groups).toHaveLength(4);
  });

  it('nothing to import, and too many lines', async () => {
    expect(details(await admin('POST', '/api/admin/channels/import', { lines: ' \n\n' }))).toEqual({ lines: 'nothing to import' });
    const many = Array.from({ length: IMPORT_MAX_LINES + 1 }, (_, i) => `ق${i},http://h/${i}.m3u8`).join('\n');
    expect(details(await admin('POST', '/api/admin/channels/import', { lines: many }))).toEqual({ lines: `${IMPORT_MAX_LINES} lines at most` });
    expect((await admin('POST', '/api/admin/channels/import', {})).statusCode).toBe(422);
  });
});

describe('maintenance (contract 1.7)', () => {
  const set = (k: string, v: unknown) => db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(k, JSON.stringify(v));
  beforeEach(async () => {
    await add({ name: 'beIN 1', sourceType: 'local', source: 'live1.m3u8' });
  });

  it('the channels stay listed in maintenance by default, while the catalogue answers 503', async () => {
    set('maintenance.enabled', true);
    expect((await phone('/api/home')).statusCode).toBe(503);
    const r = await phone();
    expect(r.statusCode).toBe(200);
    expect((r.json() as { channels: Ch[] }).channels).toHaveLength(1);
  });

  it('closed too when the owner did not keep them open: 503 with his message', async () => {
    set('maintenance.enabled', true);
    set('maintenance.live_exempt', false);
    set('maintenance.message', 'نعود بعد ساعة');
    const r = await phone();
    expect(r.statusCode).toBe(503);
    expect(r.json()).toMatchObject({ error: { code: 'MAINTENANCE', message: 'نعود بعد ساعة' } });
    // and with maintenance off the choice does not matter
    set('maintenance.enabled', false);
    clock += 60_000; // written straight into the table here: the settings cache is read again after its seconds
    expect((await phone()).statusCode).toBe(200);
  });
});

describe('names nginx serves', () => {
  it('LOCAL_SOURCE takes what the location in sa7-dynamic-live.conf.tpl takes', () => {
    const tpl = readFileSync(path.resolve(import.meta.dirname, '../../../deploy/nginx/sa7-dynamic-live.conf.tpl'), 'utf8');
    expect(tpl).toContain('location ~ ^/live/(?<sa7_live>[A-Za-z0-9_-]+)' + String.fromCharCode(92) + '.m3u8$');
    for (const ok of ['live1.m3u8', 'A-b_9.m3u8']) expect(LOCAL_SOURCE.test(ok), ok).toBe(true);
    for (const bad of ['live.1.m3u8', 'live1.M3U8', 'x.m3u8 ', 'a/b.m3u8', `${'a'.repeat(81)}.m3u8`]) expect(LOCAL_SOURCE.test(bad), bad).toBe(false);
  });
});
