// T094 — Announcements (FR-1301, FR-1302): the owner's page, and what the phones get.
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { linkProblem, SHOWN_MAX, stateOf, TEXT_MAX } from '../../src/community/announcements.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';

const NOW = 1_796_083_200;
const PW = 'a-long-password-2026';
const HOUR = 3600;
let db: Db;
let app: ReturnType<typeof buildApp>;
let cookie: string;
let clock = NOW * 1000;

beforeEach(async () => {
  clock = NOW * 1000;
  db = openDatabase(':memory:');
  migrate(db);
  setPassword(db, 'fares', PW, NOW * 1000);
  app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => clock }, stream: { now: () => clock } });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
});
afterEach(async () => {
  await app.close();
  db.close();
});

const admin = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, body?: unknown) =>
  app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) }, ...(body !== undefined ? { payload: body as object } : {}) });
const phone = () => app.inject({ method: 'GET', url: '/api/announcements', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3' } });
const shown = async () => ((await phone()).json() as { items: { id: number; text: string }[] }).items;
const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;
const add = async (body: Record<string, unknown>) => {
  const r = await admin('POST', '/api/admin/announcements', { kind: 'news', text: 'خبر', ...body });
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as { id: number; state: string; startsAt: number; endsAt: number | null; sortOrder: number; updatedAt: number; text: string; link: string | null };
};

describe('the owner writes an announcement', () => {
  it('an offer with a link, from now: on the phones at once, with what they need and nothing else', async () => {
    const a = await add({ kind: 'offer', text: '  عرض   الأسبوع:  باقة شهرية  ', link: '/title/abc' });
    expect(a).toMatchObject({ kind: 'offer', text: 'عرض الأسبوع: باقة شهرية', link: '/title/abc', startsAt: NOW, endsAt: null, active: true, state: 'live' });
    expect((await phone()).json()).toEqual({ items: [{ id: a.id, kind: 'offer', text: 'عرض الأسبوع: باقة شهرية', link: '/title/abc', version: NOW, dismissible: true }] });
  });

  it('a maintenance notice cannot be closed (FR-1302)', async () => {
    await add({ kind: 'maintenance', text: 'صيانة الليلة' });
    expect((await phone()).json().items[0]).toMatchObject({ kind: 'maintenance', dismissible: false });
  });

  it('scheduled: not before its start, gone at its end; the owner sees each state', async () => {
    const a = await add({ text: 'مباراة الليلة', startsAt: NOW + HOUR, endsAt: NOW + 3 * HOUR });
    expect(a.state).toBe('scheduled');
    expect(await shown()).toEqual([]);
    clock = (NOW + HOUR) * 1000;
    expect((await shown()).map((x) => x.id)).toEqual([a.id]);
    clock = (NOW + 3 * HOUR) * 1000;
    expect(await shown()).toEqual([]);
    expect((await admin('GET', '/api/admin/announcements')).json().items[0].state).toBe('ended');
  });

  it('switched off: not shown, kept for later', async () => {
    const a = await add({ text: 'x' });
    expect((await admin('PUT', `/api/admin/announcements/${a.id}`, { active: false })).json().state).toBe('off');
    expect(await shown()).toEqual([]);
    await admin('PUT', `/api/admin/announcements/${a.id}`, { active: true });
    expect(await shown()).toHaveLength(1);
  });

  it('a new one goes first; the owner\'s order is kept; the phones get the first three', async () => {
    const ids: number[] = [];
    for (const t of ['أ', 'ب', 'ج', 'د']) ids.push((await add({ text: t })).id);
    expect((await shown()).map((x) => x.text)).toEqual(['د', 'ج', 'ب'].slice(0, SHOWN_MAX));
    const r = await admin('PUT', '/api/admin/announcements/order', { ids });
    expect(r.json().items.map((x: { text: string }) => x.text)).toEqual(['أ', 'ب', 'ج', 'د']);
    expect((await shown()).map((x) => x.text)).toEqual(['أ', 'ب', 'ج']);
    for (const bad of [{ ids: ids.slice(1) }, { ids: [...ids, ids[0]] }, { ids: [...ids.slice(1), 999] }, { ids: [...ids, 999] }, {}]) {
      expect(code(await admin('PUT', '/api/admin/announcements/order', bad))).toBe('VALIDATION');
    }
  });

  it('what it says changed: a new version (a phone that closed it sees it again); moved or switched: the same', async () => {
    const a = await add({ text: 'قديم' });
    clock += 60_000;
    const moved = (await admin('PUT', `/api/admin/announcements/${a.id}`, { endsAt: NOW + 10 * HOUR, active: true })).json();
    expect(moved.updatedAt).toBe(a.updatedAt);
    const edited = (await admin('PUT', `/api/admin/announcements/${a.id}`, { text: 'جديد' })).json();
    expect(edited.updatedAt).toBe(NOW + 60);
    // two edits in the same second still give a new version
    const again = (await admin('PUT', `/api/admin/announcements/${a.id}`, { link: 'https://example.com/x' })).json();
    expect(again.updatedAt).toBe(NOW + 61);
    expect((await phone()).json().items[0]).toMatchObject({ text: 'جديد', link: 'https://example.com/x', version: NOW + 61 });
  });

  it('deleted: gone everywhere; an unknown one: 404', async () => {
    const a = await add({ text: 'x' });
    expect((await admin('DELETE', `/api/admin/announcements/${a.id}`)).statusCode).toBe(204);
    expect(await shown()).toEqual([]);
    expect((await admin('GET', '/api/admin/announcements')).json().items).toEqual([]);
    for (const [m, u] of [['DELETE', `/api/admin/announcements/${a.id}`], ['PUT', '/api/admin/announcements/999'], ['PUT', '/api/admin/announcements/abc']] as const) {
      expect((await admin(m, u, m === 'PUT' ? { text: 'y' } : undefined)).statusCode).toBe(404);
    }
  });

  it('what is refused, every problem at once, nothing stored', async () => {
    const r = await admin('POST', '/api/admin/announcements', { kind: 'news', text: ' ', link: 'javascript:alert(1)', startsAt: NOW, endsAt: NOW });
    expect(r.statusCode).toBe(422);
    expect(Object.keys(r.json().error.details).sort()).toEqual(['endsAt', 'link', 'text']);
    for (const body of [
      { kind: 'ad', text: 'x' },
      { kind: 'news', text: 'x'.repeat(TEXT_MAX + 1) },
      { kind: 'news', text: 'x', color: 'red' },
      { kind: 'news', text: 'x', startsAt: -1 },
      { kind: 'news', text: 'x', startsAt: 1.5 },
      { text: 'x' },
    ]) expect(code(await admin('POST', '/api/admin/announcements', body)), JSON.stringify(body)).toBe('VALIDATION');
    const a = await add({ text: 'x', endsAt: NOW + HOUR });
    expect(code(await admin('PUT', `/api/admin/announcements/${a.id}`, { startsAt: NOW + 2 * HOUR }))).toBe('VALIDATION');
    expect((await admin('GET', '/api/admin/announcements')).json().items).toHaveLength(1);
  });

  it('the owner\'s routes are his only: from a phone, refused', async () => {
    for (const [method, url] of [['GET', '/api/admin/announcements'], ['POST', '/api/admin/announcements']] as const) {
      const r = await app.inject({ method, url, remoteAddress: '10.9.67.3', payload: method === 'POST' ? { kind: 'news', text: 'x' } : undefined });
      expect(r.statusCode).toBe(403);
    }
  });
});

describe('helpers', () => {
  it.each([
    ['/title/abc', null], ['/live/2', null], ['/', null], ['http://192.168.76.66/get-vlc', null], ['https://example.com/a?b=c', null],
    ['//evil.example/x', 'x'], ['javascript:alert(1)', 'x'], ['ftp://x/y', 'x'], ['title/abc', 'x'], ['/a b', 'x'], ['http://', 'x'], [`/${'a'.repeat(500)}`, 'x'],
  ])('link %s', (link, problem) => {
    expect(linkProblem(link) === null).toBe(problem === null);
  });

  it('states', () => {
    const r = (o: Partial<{ active: number; starts_at: number; ends_at: number | null }>) => stateOf({ active: 1, starts_at: NOW, ends_at: null, ...o }, NOW);
    expect([r({}), r({ starts_at: NOW + 1 }), r({ ends_at: NOW }), r({ ends_at: NOW + 1 }), r({ active: 0 })]).toEqual(['live', 'scheduled', 'ended', 'live', 'off']);
  });
});
