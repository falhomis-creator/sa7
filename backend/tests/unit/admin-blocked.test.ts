// T074 — "المحاولات المرفوضة" (FR-208; contract 6.5): what /s/ refused, for the owner.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { firstDay, MAX_ITEMS, readablePath } from '../../src/admin/blocked.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';

// 2026-12-02 22:30 UTC = 2026-12-03 01:30 in Yemen: "today" is the 3rd there
const NOW = Date.parse('2026-12-02T22:30:00Z');
const S = Math.floor(NOW / 1000);
const PW = 'كلمة-سر-طويلة 2026';

let db: Db;
let app: ReturnType<typeof buildApp>;
let cookie: string;
beforeEach(async () => {
  db = openDatabase(':memory:');
  migrate(db);
  setPassword(db, 'fares', PW, NOW);
  app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, grantSecret: 'k'.repeat(64), admin: { now: () => NOW }, stream: { now: () => NOW } });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
});
afterEach(async () => {
  await app.close();
  db.close();
});

const get = (q = '') => app.inject({ url: `/api/admin/blocked${q}`, remoteAddress: '127.0.0.1', headers: { cookie } });
const seed = (day: string, ip: string, reason: string, count: number, last: number, ua: string | null = 'x', path: string | null = '/s/…/f.mp4') =>
  db.prepare('INSERT INTO blocked_log (day, ip, reason, count, first_at, last_at, user_agent, sample_path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(day, ip, reason, count, last - 60, last, ua, path);

it('paths are shown decoded; one that does not decode as it is', () => {
  expect(readablePath('/s/…/%D9%81%D9%8A%D9%84%D9%85.mp4')).toBe('/s/…/فيلم.mp4');
  expect(readablePath('/s/…/100%.mp4')).toBe('/s/…/100%.mp4');
  expect(readablePath(null)).toBeNull();
});

it('the first day of a range is a Yemen day', () => {
  expect(firstDay(NOW, 1)).toBe('2026-12-03');
  expect(firstDay(NOW, 7)).toBe('2026-11-27');
});

describe('GET /api/admin/blocked', () => {
  it('a refusal of a moment ago is there at once (written from memory first), the grant never shown', async () => {
    for (let i = 0; i < 3; i++) {
      const r = await app.inject({ url: '/s/notagrant/فيلم.mp4', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3', 'user-agent': 'Wget/1.21.4' } });
      expect(r.statusCode).toBe(403);
    }
    const b = (await get()).json();
    expect(b.items).toEqual([
      { day: '2026-12-03', ip: '10.9.67.3', reason: 'bad_grant', count: 3, firstAt: new Date(S * 1000).toISOString(), lastAt: new Date(S * 1000).toISOString(), userAgent: 'Wget/1.21.4', samplePath: '/s/…/فيلم.mp4' },
    ]);
    expect(JSON.stringify(b)).not.toContain('notagrant');
    expect(b.totals).toEqual({ blocked_agent: 0, bad_grant: 3, expired: 0, ip_mismatch: 0, maintenance: 0, not_found: 0 });
  });

  it('newest first; the last 7 Yemen days by default; 1 or 30 when asked', async () => {
    seed('2026-12-03', '10.9.1.1', 'blocked_agent', 40, S - 100, 'IDM/6.42');
    seed('2026-12-02', '10.9.1.2', 'expired', 2, S - 30_000);
    seed('2026-11-27', '10.9.1.3', 'ip_mismatch', 5, S - 6 * 86_400);
    seed('2026-11-26', '10.9.1.4', 'not_found', 9, S - 7 * 86_400);
    const week = (await get()).json();
    expect(week.from).toBe('2026-11-27');
    expect(week.items.map((i: { ip: string }) => i.ip)).toEqual(['10.9.1.1', '10.9.1.2', '10.9.1.3']);
    expect((await get('?days=1')).json().items.map((i: { ip: string }) => i.ip)).toEqual(['10.9.1.1']);
    expect((await get('?days=30')).json().items).toHaveLength(4);
  });

  it('one reason: only its rows; the totals still count every reason (for the filter buttons)', async () => {
    seed('2026-12-03', '10.9.1.1', 'blocked_agent', 40, S - 100);
    seed('2026-12-03', '10.9.1.2', 'expired', 2, S - 50);
    const b = (await get('?reason=blocked_agent')).json();
    expect(b.items.map((i: { reason: string }) => i.reason)).toEqual(['blocked_agent']);
    expect(b.totals).toMatchObject({ blocked_agent: 40, expired: 2 });
    expect(b.addresses).toEqual([{ ip: '10.9.1.1', count: 40, lastAt: new Date((S - 100) * 1000).toISOString(), reasons: ['blocked_agent'] }]);
  });

  it('the addresses refused most, over the days and reasons, with their reasons', async () => {
    seed('2026-12-03', '10.9.1.1', 'blocked_agent', 40, S - 100);
    seed('2026-12-02', '10.9.1.1', 'expired', 5, S - 30_000);
    seed('2026-12-03', '10.9.1.2', 'ip_mismatch', 60, S - 10);
    seed('2026-12-03', '10.9.1.3', 'not_found', 1, S - 5);
    const a = (await get()).json().addresses;
    expect(a.map((x: { ip: string; count: number; reasons: string[] }) => [x.ip, x.count, x.reasons])).toEqual([
      ['10.9.1.2', 60, ['ip_mismatch']],
      ['10.9.1.1', 45, ['blocked_agent', 'expired']],
      ['10.9.1.3', 1, ['not_found']],
    ]);
  });

  it(`at most ${MAX_ITEMS} rows, the newest`, async () => {
    db.tx(() => {
      for (let i = 0; i < MAX_ITEMS + 30; i++) seed('2026-12-03', `10.9.${Math.floor(i / 250)}.${i % 250}`, 'expired', 1, S - i);
    });
    const items = (await get()).json().items;
    expect(items).toHaveLength(MAX_ITEMS);
    expect(items[0].ip).toBe('10.9.0.0');
  });

  it('bad days or reason: 400', async () => {
    for (const q of ['?days=0', '?days=32', '?days=x', '?days=7.5', '?reason=nope', '?reason=']) expect((await get(q)).statusCode, q).toBe(400);
  });

  it('only from the server and signed in', async () => {
    expect((await app.inject({ url: '/api/admin/blocked', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3', cookie } })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/admin/blocked', remoteAddress: '127.0.0.1' })).statusCode).toBe(401);
  });
});
