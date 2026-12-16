// T067 — Admin sign-in: passwords, sessions, the lock and the guard on /api/admin/* (FR-010;
// contract 6 and 6.1; data-model.md "admin_users", "admin_sessions"), and set-password.ts.

import { createHash, scryptSync } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance, LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  hashPassword,
  LOCK_S,
  parseHash,
  passwordProblem,
  SESSION_IDLE_S,
  SESSION_S,
  setPassword,
  verifyPassword,
} from '../../src/admin/auth.js';
import { run, type Io } from '../../src/admin/set-password.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';

const PW = 'كلمة-سر-طويلة 2026';
const T0 = Date.parse('2026-12-02T01:00:00Z');

function fresh(): Db {
  const db = openDatabase(':memory:');
  migrate(db);
  return db;
}

describe('passwords (scrypt, data-model.md)', () => {
  it('stores scrypt$N$r$p$salt$hash with the parameters of data-model.md, a new salt each time', () => {
    const a = hashPassword(PW);
    const b = hashPassword(PW);
    expect(a).toMatch(/^scrypt\$32768\$8\$1\$[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=$/);
    expect(a).not.toBe(b);
    // the stored hash is what scrypt gives for that salt, computed independently
    const [, , , , salt, key] = a.split('$');
    const again = scryptSync(PW.normalize('NFC'), Buffer.from(salt as string, 'base64'), 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    expect(again.toString('base64')).toBe(key);
  });

  it('checks a password against the stored hash', async () => {
    const h = hashPassword(PW);
    expect(await verifyPassword(PW, h)).toBe(true);
    expect(await verifyPassword(`${PW} `, h)).toBe(false);
    expect(await verifyPassword('', h)).toBe(false);
  });

  it('Arabic typed with combined or separate marks is the same password (NFC)', async () => {
    const composed = 'آمنة-جداً-2026'; // alef with madda as one letter
    const separate = composed.normalize('NFD');
    expect(separate).not.toBe(composed);
    expect(await verifyPassword(separate, hashPassword(composed))).toBe(true);
  });

  it('refuses stored values it does not understand, or that would take minutes to check', async () => {
    const good = hashPassword(PW);
    const parts = good.split('$');
    const bad = [
      '',
      'plain',
      `bcrypt$${parts.slice(1).join('$')}`,
      good.replace('$32768$', '$1048577$'), // not a power of two
      good.replace('$32768$', '$2097152$'), // too large
      good.replace('$32768$', '$1024$'), // too small
      good.replace('$8$1$', '$64$1$'),
      good.replace('$8$1$', '$8$9$'),
      `${parts.slice(0, 5).join('$')}$${Buffer.alloc(8).toString('base64')}`, // short hash
      `${parts.slice(0, 4).join('$')}$!!!$${parts[5]}`,
    ];
    for (const b of bad) {
      expect(parseHash(b), b).toBeNull();
      expect(await verifyPassword(PW, b), b).toBe(false);
    }
  });

  it('new passwords: 10 to 200 characters (letters, not bytes), no control characters', () => {
    expect(passwordProblem('123456789')).not.toBeNull();
    expect(passwordProblem('1234567890')).toBeNull();
    expect(passwordProblem('أبتثجحخدذر')).toBeNull(); // 10 Arabic letters = 20 bytes
    expect(passwordProblem('أبتثجحخدذ')).not.toBeNull();
    expect(passwordProblem('x'.repeat(200))).toBeNull();
    expect(passwordProblem('x'.repeat(201))).not.toBeNull();
    expect(passwordProblem('abcdefghij\n')).not.toBeNull();
    expect(passwordProblem('abcdefghij\t')).not.toBeNull();
  });
});

describe('setPassword (accounts from the server only)', () => {
  it('creates the account, then replaces the password, unlocks it and signs it out everywhere', async () => {
    const db = fresh();
    expect(setPassword(db, 'fares', PW, T0)).toEqual({ created: true, sessionsEnded: 0 });
    const u = db.prepare('SELECT id, username, password_hash FROM admin_users').get() as { id: number; username: string; password_hash: string };
    expect(u.username).toBe('fares');
    expect(u.password_hash).not.toContain(PW);
    expect(await verifyPassword(PW, u.password_hash)).toBe(true);

    db.prepare('UPDATE admin_users SET failed_attempts = 3, locked_until = 9999999999').run();
    for (const h of ['a', 'b']) db.prepare("INSERT INTO admin_sessions (id_hash, user_id, expires_at, ip) VALUES (?, ?, 9999999999, '127.0.0.1')").run(h, u.id);
    expect(setPassword(db, 'FARES', 'كلمة سر جديدة تماماً', T0)).toEqual({ created: false, sessionsEnded: 2 });
    const after = db.prepare('SELECT failed_attempts, locked_until, password_hash FROM admin_users').get() as { failed_attempts: number; locked_until: number | null; password_hash: string };
    expect(after).toMatchObject({ failed_attempts: 0, locked_until: null });
    expect(await verifyPassword(PW, after.password_hash)).toBe(false);
    expect(db.prepare('SELECT count(*) AS n FROM admin_users').get()).toEqual({ n: 1 });
  });

  it('refuses a bad name or a short password and writes nothing', () => {
    const db = fresh();
    expect(() => setPassword(db, 'ab', PW)).toThrow(/user name/);
    expect(() => setPassword(db, 'fa res', PW)).toThrow(/user name/);
    expect(() => setPassword(db, "fares'--", PW)).toThrow(/user name/);
    expect(() => setPassword(db, 'fares', 'short')).toThrow(/password refused/);
    expect(db.prepare('SELECT count(*) AS n FROM admin_users').get()).toEqual({ n: 0 });
  });
});

// ------------------------------------------------------------------ the HTTP side
describe('/api/admin sign-in and guard (contract 6, 6.1)', () => {
  let db: Db;
  let app: FastifyInstance;
  let now: number;
  beforeEach(() => {
    db = fresh();
    now = T0;
    setPassword(db, 'fares', PW, T0);
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => now } });
  });
  afterEach(async () => {
    await app.close();
    db.close();
  });

  type Opts = { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; body?: unknown; cookie?: string | null; headers?: Record<string, string>; from?: string; marker?: boolean };
  const call = (url: string, o: Opts = {}) =>
    app.inject({
      method: o.method ?? 'GET',
      url,
      remoteAddress: '127.0.0.1',
      headers: {
        'x-real-ip': o.from ?? '127.0.0.1',
        ...(o.marker === false || (o.method ?? 'GET') === 'GET' ? {} : { 'x-sa7-admin': '1' }),
        ...(o.cookie ? { cookie: o.cookie } : {}),
        ...o.headers,
      },
      ...(o.body !== undefined ? { payload: o.body as object } : {}),
    });
  const login = (username: string, password: string, o: Opts = {}) => call('/api/admin/login', { method: 'POST', body: { username, password }, ...o });
  const cookieOf = (r: LightMyRequestResponse) => {
    const set = String(r.headers['set-cookie'] ?? '');
    return set.split(';')[0] as string;
  };
  const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;
  const signIn = async () => {
    const r = await login('fares', PW);
    expect(r.statusCode).toBe(200);
    return cookieOf(r);
  };

  describe('the guard', () => {
    it('anyone but the server gets 403, signed in or not, on every route and on routes that do not exist', async () => {
      const c = await signIn();
      for (const [url, method] of [
        ['/api/admin/login', 'POST'],
        ['/api/admin/me', 'GET'],
        ['/api/admin/logout', 'POST'],
        ['/api/admin/settings', 'GET'],
        ['/api/admin', 'GET'],
      ] as const) {
        const r = await call(url, { method, cookie: c, from: '10.9.67.3', body: method === 'POST' ? { username: 'fares', password: PW } : undefined });
        expect(r.statusCode, url).toBe(403);
        expect(code(r), url).toBe('FORBIDDEN');
      }
      // a phone talking to the backend directly (it listens on 127.0.0.1 only, but still)
      const direct = await app.inject({ url: '/api/admin/me', remoteAddress: '192.168.76.20', headers: { cookie: c } });
      expect(direct.statusCode).toBe(403);
      expect(db.prepare('SELECT failed_attempts FROM admin_users').get()).toEqual({ failed_attempts: 0 });
    });

    it('other spellings of an admin route are checked the same way', async () => {
      for (const url of ['/api/%61dmin/me', '/api/admin/%6De', '/api/admin/me?x=1']) {
        const r = await call(url, { from: '10.9.67.3' });
        expect(r.statusCode, url).toBe(403);
        expect((await call(url)).statusCode, url).toBe(401);
      }
    });

    it('a change without X-Sa7-Admin: 1 is refused (another site cannot add the header)', async () => {
      const c = await signIn();
      for (const headers of [{}, { 'x-sa7-admin': '0' }, { 'x-sa7-admin': 'true' }] as Record<string, string>[]) {
        expect((await login('fares', PW, { marker: false, headers })).statusCode).toBe(403);
        expect((await call('/api/admin/logout', { method: 'POST', cookie: c, marker: false, headers })).statusCode).toBe(403);
      }
      expect((await call('/api/admin/me', { cookie: c })).statusCode).toBe(200);
    });

    it('not signed in: 401 everywhere except login; a made-up or malformed cookie is not signed in', async () => {
      expect(code(await call('/api/admin/me'))).toBe('UNAUTHORIZED');
      expect((await call('/api/admin/logout', { method: 'POST' })).statusCode).toBe(401);
      for (const cookie of ['sa7_admin=x', `sa7_admin=${'A'.repeat(43)}`, `other=1; sa7_admin=${'A'.repeat(44)}`, 'sa7_admin=', 'sa7_admin']) {
        expect((await call('/api/admin/me', { cookie })).statusCode, cookie).toBe(401);
      }
    });

    it('a signed-in admin reaches routes that do not exist as 404, not as a hint they exist', async () => {
      const c = await signIn();
      expect((await call('/api/admin/nothing-here', { cookie: c })).statusCode).toBe(404);
    });
  });

  describe('signing in', () => {
    it('sets the session cookie (HttpOnly, SameSite=Strict, Path=/, 7 days, no Secure) and keeps only its sha256', async () => {
      const r = await login('fares', PW, { headers: { 'user-agent': 'Mozilla/5.0 '.repeat(40) } });
      expect(r.statusCode).toBe(200);
      expect(r.json()).toEqual({ username: 'fares' });
      const set = String(r.headers['set-cookie']);
      expect(set).toMatch(/^sa7_admin=[A-Za-z0-9_-]{43}; /);
      const attrs = set.split(';').slice(1).map((a) => a.trim());
      expect(attrs.sort()).toEqual(['HttpOnly', `Max-Age=${SESSION_S}`, 'Path=/', 'SameSite=Strict']);
      const token = cookieOf(r).slice('sa7_admin='.length);
      const row = db.prepare('SELECT id_hash, created_at, last_seen_at, expires_at, ip, user_agent FROM admin_sessions').get() as Record<string, unknown>;
      expect(row.id_hash).toBe(createHash('sha256').update(token).digest('hex'));
      expect(JSON.stringify(row)).not.toContain(token);
      expect(row).toMatchObject({ created_at: T0 / 1000, last_seen_at: T0 / 1000, expires_at: T0 / 1000 + SESSION_S, ip: '127.0.0.1' });
      expect(String(row.user_agent)).toHaveLength(200);
      expect(db.prepare('SELECT last_login_at FROM admin_users').get()).toEqual({ last_login_at: T0 / 1000 });
    });

    it('the name is not case-sensitive; the reply gives the stored name', async () => {
      expect((await login('FaReS', PW)).json()).toEqual({ username: 'fares' });
    });

    it('a wrong name and a wrong password get the same answer', async () => {
      const a = await login('nobody', PW);
      const b = await login('fares', 'wrong password here');
      expect([a.statusCode, b.statusCode]).toEqual([401, 401]);
      expect(a.json()).toEqual(b.json());
      expect(code(a)).toBe('BAD_CREDENTIALS');
    });

    it('a wrong name takes as long as a wrong password (the name cannot be guessed from the time)', async () => {
      const time = async (name: string) => {
        let best = Infinity;
        for (let i = 0; i < 3; i++) {
          const t = performance.now();
          await login(name, `nope ${i} xxxxxxxx`);
          best = Math.min(best, performance.now() - t);
        }
        return best;
      };
      await login('warm-up', 'xxxxxxxxxx');
      const wrongName = await time('nobody');
      const wrongPassword = await time('fares');
      expect(wrongName).toBeGreaterThan(wrongPassword * 0.4);
    });

    it('a body that is not {username, password} is 422, and counts nothing', async () => {
      for (const body of [{}, { username: 'fares' }, { username: 'fares', password: 5 }, { username: 'fares', password: PW, admin: true }, { username: '', password: PW }]) {
        const r = await call('/api/admin/login', { method: 'POST', body });
        expect(r.statusCode, JSON.stringify(body)).toBe(422);
      }
      expect(db.prepare('SELECT failed_attempts FROM admin_users').get()).toEqual({ failed_attempts: 0 });
    });

    it('me: the name and the header counters (pending sections now, the others with their stories)', async () => {
      db.raw.exec(`INSERT INTO sections (jf_id, jf_name, kind, status) VALUES ('${'a'.repeat(32)}', 'x', 'movies', 'pending'), ('${'b'.repeat(32)}', 'y', 'movies', 'pending'), ('${'c'.repeat(32)}', 'z', 'movies', 'active')`);
      const r = await call('/api/admin/me', { cookie: await signIn() });
      expect(r.json()).toEqual({ username: 'fares', maintenance: false, backup: null, alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 2, newFolders: 0, matches: 0, raffles: 0, raffleSkipped: 0 } });
      expect(r.headers['cache-control']).toBe('no-store');
    });

    it('works during maintenance (contract 1.7, FR-304)', async () => {
      db.prepare("INSERT INTO settings (key, value) VALUES ('maintenance.enabled', 'true')").run();
      const c = await signIn();
      expect((await call('/api/admin/me', { cookie: c })).statusCode).toBe(200);
    });
  });

  describe('the lock: 5 wrong passwords in a row, 15 minutes (FR-010)', () => {
    it('4 wrong: 401; the 5th: 423 with Retry-After; while locked even the right password is 423', async () => {
      for (let i = 1; i <= 4; i++) expect((await login('fares', `wrong ${i} xxxxxxxx`)).statusCode).toBe(401);
      const fifth = await login('fares', 'wrong 5 xxxxxxxx');
      expect(fifth.statusCode).toBe(423);
      expect(code(fifth)).toBe('LOCKED');
      expect(fifth.headers['retry-after']).toBe(String(LOCK_S));

      now += 10 * 60 * 1000;
      const right = await login('fares', PW);
      expect(right.statusCode).toBe(423);
      expect(right.headers['retry-after']).toBe(String(5 * 60));
      expect(right.headers['set-cookie']).toBeUndefined();
      expect(db.prepare('SELECT count(*) AS n FROM admin_sessions').get()).toEqual({ n: 0 });
    });

    it('while locked the password is not even checked (hammering costs the server nothing)', async () => {
      const best = async (fn: () => Promise<unknown>) => {
        let b = Infinity;
        for (let i = 0; i < 3; i++) {
          const t = performance.now();
          await fn();
          b = Math.min(b, performance.now() - t);
        }
        return b;
      };
      const checked = await best(() => login('fares', 'checked xxxxxxxx'));
      for (let i = 1; i <= 2; i++) await login('fares', `wrong ${i} xxxxxxxx`);
      const locked = await best(() => login('fares', 'locked xxxxxxxx'));
      expect((await login('fares', PW)).statusCode).toBe(423);
      expect(locked).toBeLessThan(checked * 0.5);
    });

    it('after 15 minutes the right password works and the count starts again', async () => {
      for (let i = 1; i <= 5; i++) await login('fares', `wrong ${i} xxxxxxxx`);
      now += LOCK_S * 1000;
      expect((await login('fares', PW)).statusCode).toBe(200);
      expect(db.prepare('SELECT failed_attempts, locked_until FROM admin_users').get()).toEqual({ failed_attempts: 0, locked_until: null });
      for (let i = 1; i <= 4; i++) expect((await login('fares', `again ${i} xxxxxxxx`)).statusCode).toBe(401);
      expect((await login('fares', PW)).statusCode).toBe(200);
      // "in a row": the good one cleared the four
      for (let i = 1; i <= 4; i++) expect((await login('fares', `third ${i} xxxxxxxx`)).statusCode).toBe(401);
      expect(db.prepare('SELECT failed_attempts FROM admin_users').get()).toEqual({ failed_attempts: 4 });
    });

    it('wrong passwords sent at the same time still lock at the 5th', async () => {
      const all = await Promise.all([1, 2, 3, 4, 5, 6, 7].map((i) => login('fares', `together ${i} xxxxxxxx`)));
      const codes = all.map((r) => r.statusCode).sort();
      expect(codes.filter((c) => c === 401)).toHaveLength(4);
      expect(codes.filter((c) => c === 423)).toHaveLength(3);
      expect((await login('fares', PW)).statusCode).toBe(423);
    });

    it('wrong names lock nothing', async () => {
      for (let i = 0; i < 8; i++) expect((await login('someone', PW)).statusCode).toBe(401);
      expect((await login('fares', PW)).statusCode).toBe(200);
    });

    it('set-password on the server unlocks the account', async () => {
      for (let i = 1; i <= 5; i++) await login('fares', `wrong ${i} xxxxxxxx`);
      setPassword(db, 'fares', 'كلمة سر جديدة تماماً', now);
      expect((await login('fares', 'كلمة سر جديدة تماماً')).statusCode).toBe(200);
    });
  });

  describe('sessions: 7 days at most, 12 hours idle (data-model.md)', () => {
    it('an active session lasts until its 7 days, then is removed', async () => {
      const c = await signIn();
      for (let h = 11; h < 7 * 24; h += 11) {
        now = T0 + h * 3600_000;
        expect((await call('/api/admin/me', { cookie: c })).statusCode, `hour ${h}`).toBe(200);
      }
      now = T0 + SESSION_S * 1000;
      expect((await call('/api/admin/me', { cookie: c })).statusCode).toBe(401);
      expect(db.prepare('SELECT count(*) AS n FROM admin_sessions').get()).toEqual({ n: 0 });
    });

    it('12 hours without a request ends it', async () => {
      const c = await signIn();
      now = T0 + (SESSION_IDLE_S - 1) * 1000;
      expect((await call('/api/admin/me', { cookie: c })).statusCode).toBe(200);
      now += SESSION_IDLE_S * 1000;
      expect((await call('/api/admin/me', { cookie: c })).statusCode).toBe(401);
      expect(db.prepare('SELECT count(*) AS n FROM admin_sessions').get()).toEqual({ n: 0 });
    });

    it('last_seen_at is written at most once a minute', async () => {
      const c = await signIn();
      now += 30_000;
      await call('/api/admin/me', { cookie: c });
      expect(db.prepare('SELECT last_seen_at FROM admin_sessions').get()).toEqual({ last_seen_at: T0 / 1000 });
      now += 31_000;
      await call('/api/admin/me', { cookie: c });
      expect(db.prepare('SELECT last_seen_at FROM admin_sessions').get()).toEqual({ last_seen_at: T0 / 1000 + 61 });
    });

    it('logout ends this session only and clears the cookie', async () => {
      const a = await signIn();
      const b = await signIn();
      const r = await call('/api/admin/logout', { method: 'POST', cookie: a });
      expect(r.statusCode).toBe(204);
      expect(String(r.headers['set-cookie'])).toMatch(/^sa7_admin=; .*Max-Age=0/);
      expect((await call('/api/admin/me', { cookie: a })).statusCode).toBe(401);
      expect((await call('/api/admin/me', { cookie: b })).statusCode).toBe(200);
    });

    it('a new password signs out every session', async () => {
      const c = await signIn();
      setPassword(db, 'fares', 'كلمة سر جديدة تماماً', now);
      expect((await call('/api/admin/me', { cookie: c })).statusCode).toBe(401);
    });
  });
});

// ------------------------------------------------------------------ set-password.ts
describe('set-password.ts', () => {
  function io(answers: string[]): Io & { lines: string[] } {
    const lines: string[] = [];
    return { lines, ask: async () => answers.shift() ?? '', print: (l) => lines.push(l) };
  }
  const env = { SA7_PUBLIC_PORT: '8088' } as NodeJS.ProcessEnv;

  it('creates the account from two equal answers and says where to sign in; the password is never printed', async () => {
    const db = fresh();
    const o = io([PW, PW]);
    expect(await run(['fares'], o, () => db, env)).toBe(0);
    expect(o.lines.at(-1)).toBe('RESULT set-password: OK - "fares": account created');
    expect(o.lines).toContain('Sign in on the server at http://127.0.0.1:8088/admin');
    expect(o.lines.join('\n')).not.toContain(PW);
    expect(db.raw.isOpen).toBe(false);
    const again = fresh();
    setPassword(again, 'fares', PW);
    const o2 = io(['كلمة سر جديدة تماماً', 'كلمة سر جديدة تماماً']);
    expect(await run(['fares'], o2, () => again, { SA7_PUBLIC_PORT: '80' } as NodeJS.ProcessEnv)).toBe(0);
    expect(o2.lines.at(-1)).toMatch(/password changed, account unlocked, 0 session\(s\) signed out$/);
    expect(o2.lines).toContain('Sign in on the server at http://127.0.0.1/admin');
  });

  it('changes nothing when the answers differ, the password is too short, the name is bad or missing', async () => {
    const cases: [string[], string[], RegExp][] = [
      [['fares'], [PW, `${PW}x`], /not the same/],
      [['fares'], ['short', 'short'], /at least 10/],
      [['fa res'], [PW, PW], /user name/],
      [[], [PW, PW], /usage/],
      [['fares', 'other'], [PW, PW], /usage/],
    ];
    const dir = mkdtempSync(path.join(tmpdir(), 'sa7-setpw-'));
    try {
      const file = path.join(dir, 'sa7.db');
      const setup = openDatabase(file);
      migrate(setup);
      setup.close();
      for (const [args, answers, why] of cases) {
        const o = io(answers);
        expect(await run(args, o, () => openDatabase(file), env)).toBe(1);
        expect(o.lines.at(-1)).toMatch(/^RESULT set-password: FAILED - /);
        expect(o.lines.at(-1)).toMatch(why);
        expect(o.lines.join('\n')).not.toContain(PW);
        const left = openDatabase(file);
        expect(left.prepare('SELECT count(*) AS n FROM admin_users').get()).toEqual({ n: 0 });
        left.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a database without the admin tables, or none at all', async () => {
    const empty = openDatabase(':memory:');
    const o = io([PW, PW]);
    expect(await run(['fares'], o, () => empty, env)).toBe(1);
    expect(o.lines.at(-1)).toMatch(/start the backend once/);
    const o2 = io([PW, PW]);
    expect(
      await run(['fares'], o2, () => {
        throw new Error('no database at C:\\Sa7Portal\\data\\sa7.db: start the backend once');
      }, env),
    ).toBe(1);
    expect(o2.lines.at(-1)).toMatch(/no database/);
  });
});
