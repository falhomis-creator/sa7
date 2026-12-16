// T067 — Admin sign-in (FR-010; contract 6 and 6.1; data-model.md "admin_users", "admin_sessions").
//
// Who may reach /api/admin/* at all, checked for every request before any route runs:
//   1. from the server itself only (decision B3: the owner works on the server through AnyDesk).
//      nginx already allows 127.0.0.1 only; the backend checks again (lib/clientKey.isFromServer).
//   2. a request that changes something (anything but GET/HEAD) carries "X-Sa7-Admin: 1": a page
//      on another site cannot add that header, so it cannot make the owner's browser act for it.
//   3. a session, except for POST /api/admin/login.
// The check uses the route Fastify matched, not the text of the address, so "/api/%61dmin/..." or
// any other spelling of the same route is checked like the plain one.
//
// Passwords: scrypt (built into Node), N=2^15 r=8 p=1, 16-byte salt, 32-byte result, stored as
// scrypt$N$r$p$<salt base64>$<hash base64>. Set only from the server with set-password.ts.
// Lock: 5 wrong passwords in a row lock the account for 15 minutes (the 5th answer is already 423).
// While locked the password is not even checked. A good sign-in clears the count.
// Sessions: a random token in the sa7_admin cookie; the database keeps only its sha256, so a copy
// of the database is not enough to sign in. 7 days at most, 12 hours without activity ends it.

import { createHash, randomBytes, scrypt as scryptCb, scryptSync, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import { clientKey, isFromServer } from '../lib/clientKey.js';
import { AppError } from '../lib/errors.js';
import { raffleAlerts } from '../cards/raffle.js';
import { openAlerts } from '../live/health.js';
import { attentionIds } from '../matches/store.js';
import { currentValue } from '../settings/save.js';
import { openReportTitles } from '../community/reports.js';
import type { BackupAlert } from '../upkeep/status.js';
import { newFolderCount } from './nasFolders.js';

export const COOKIE = 'sa7_admin';
export const MAX_FAILED = 5;
export const LOCK_S = 15 * 60;
export const SESSION_S = 7 * 24 * 3600;
export const SESSION_IDLE_S = 12 * 3600;
/** last_seen_at is written at most this often per session. */
const TOUCH_S = 60;

// ------------------------------------------------------------------ passwords
export const SCRYPT = { N: 2 ** 15, r: 8, p: 1, saltBytes: 16, keyBytes: 32 } as const;
export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 200;
export const USERNAME = /^[A-Za-z0-9._-]{3,32}$/;

const scryptAsync = (pw: string, salt: Buffer, len: number, o: ScryptOptions) =>
  new Promise<Buffer>((resolve, reject) => scryptCb(pw, salt, len, o, (err, key) => (err ? reject(err) : resolve(key))));
const maxmem = (N: number, r: number) => 128 * N * r * 2;

/** The same text whatever way the keyboard composed it (Arabic letters with marks, for example). */
const norm = (pw: string) => pw.normalize('NFC');

/** Why a new password is refused, or null. Counted in characters, not bytes. */
export function passwordProblem(pw: string): string | null {
  const n = [...norm(pw)].length;
  if (n < PASSWORD_MIN) return `at least ${PASSWORD_MIN} characters`;
  if (n > PASSWORD_MAX) return `at most ${PASSWORD_MAX} characters`;
  // eslint-disable-next-line no-control-regex
  if (/[\x00-\x1f\x7f]/.test(pw)) return 'no control characters';
  return null;
}

export function hashPassword(pw: string): string {
  const salt = randomBytes(SCRYPT.saltBytes);
  const { N, r, p } = SCRYPT;
  const key = scryptSync(norm(pw), salt, SCRYPT.keyBytes, { N, r, p, maxmem: maxmem(N, r) });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

interface Parsed {
  N: number;
  r: number;
  p: number;
  salt: Buffer;
  key: Buffer;
}
const B64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** Reads a stored hash. Anything unexpected (or parameters that would take minutes) is null. */
export function parseHash(stored: string): Parsed | null {
  const m = /^scrypt\$(\d{1,8})\$(\d{1,2})\$(\d{1,2})\$([^$]+)\$([^$]+)$/.exec(stored);
  if (!m) return null;
  const [N, r, p] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (N < 2 ** 14 || N > 2 ** 20 || (N & (N - 1)) !== 0 || r < 1 || r > 16 || p < 1 || p > 4) return null;
  if (!B64.test(m[4] as string) || !B64.test(m[5] as string)) return null;
  const salt = Buffer.from(m[4] as string, 'base64');
  const key = Buffer.from(m[5] as string, 'base64');
  if (salt.length < 16 || key.length < 32 || key.length > 64) return null;
  return { N, r, p, salt, key };
}

export async function verifyPassword(pw: string, stored: string): Promise<boolean> {
  const h = parseHash(stored);
  if (!h) return false;
  const key = await scryptAsync(norm(pw), h.salt, h.key.length, { N: h.N, r: h.r, p: h.p, maxmem: maxmem(h.N, h.r) });
  return timingSafeEqual(key, h.key);
}

/** Checked against when the name is unknown, so a wrong name takes as long as a wrong password. */
let dummy: string | null = null;
const dummyHash = () => (dummy ??= hashPassword(randomBytes(16).toString('hex')));

// ------------------------------------------------------------------ accounts (set-password.ts)
export interface SetPasswordResult {
  created: boolean;
  /** Sessions of this account ended by the change. */
  sessionsEnded: number;
}

/** Creates the account or replaces its password; unlocks it and signs it out everywhere. */
export function setPassword(db: Db, username: string, password: string, now: number = Date.now()): SetPasswordResult {
  if (!USERNAME.test(username)) throw new Error('the user name must be 3-32 letters, digits, ".", "_" or "-"');
  const why = passwordProblem(password);
  if (why) throw new Error(`password refused: ${why}`);
  const hash = hashPassword(password);
  const s = Math.floor(now / 1000);
  return db.tx(() => {
    const row = db.prepare('SELECT id FROM admin_users WHERE username = ?').get(username) as { id: number } | undefined;
    if (!row) {
      db.prepare('INSERT INTO admin_users (username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?)').run(username, hash, s, s);
      return { created: true, sessionsEnded: 0 };
    }
    db.prepare('UPDATE admin_users SET password_hash = ?, failed_attempts = 0, locked_until = NULL, updated_at = ? WHERE id = ?').run(hash, s, row.id);
    const ended = Number(db.prepare('DELETE FROM admin_sessions WHERE user_id = ?').run(row.id).changes);
    return { created: false, sessionsEnded: ended };
  });
}

// ------------------------------------------------------------------ sessions
export interface AdminUser {
  id: number;
  username: string;
}

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const TOKEN = /^[A-Za-z0-9_-]{43}$/;

/** The sa7_admin cookie's value, if it has the shape of a token. */
export function sessionToken(req: Pick<FastifyRequest, 'headers'>): string | null {
  const raw = req.headers.cookie;
  if (typeof raw !== 'string') return null;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0 || part.slice(0, i).trim() !== COOKIE) continue;
    const v = part.slice(i + 1).trim();
    return TOKEN.test(v) ? v : null;
  }
  return null;
}

/** The signed-in user, or null. An ended session is removed on the way. */
export function sessionUser(db: Db, token: string | null, now: number): AdminUser | null {
  if (!token) return null;
  const s = Math.floor(now / 1000);
  const id = sha256(token);
  const row = db
    .prepare('SELECT s.user_id, s.expires_at, s.last_seen_at, u.username FROM admin_sessions s JOIN admin_users u ON u.id = s.user_id WHERE s.id_hash = ?')
    .get(id) as { user_id: number; expires_at: number; last_seen_at: number; username: string } | undefined;
  if (!row) return null;
  if (row.expires_at <= s || row.last_seen_at <= s - SESSION_IDLE_S) {
    db.prepare('DELETE FROM admin_sessions WHERE id_hash = ?').run(id);
    return null;
  }
  if (s - row.last_seen_at >= TOUCH_S) db.prepare('UPDATE admin_sessions SET last_seen_at = ? WHERE id_hash = ?').run(s, id);
  return { id: Number(row.user_id), username: String(row.username) };
}

function cookie(token: string, maxAge: number): string {
  // No "Secure": the portal has no HTTPS (contract 6).
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}`;
}

// ------------------------------------------------------------------ sign-in
export type LoginResult =
  | { ok: true; user: AdminUser; token: string }
  | { ok: false; code: 'BAD_CREDENTIALS' }
  | { ok: false; code: 'LOCKED'; retryAfter: number };

interface UserRow {
  id: number;
  username: string;
  password_hash: string;
  locked_until: number | null;
}

export async function login(db: Db, username: string, password: string, o: { now: number; ip: string; userAgent?: string | undefined }): Promise<LoginResult> {
  const s = () => Math.floor(o.now / 1000);
  const find = () => db.prepare('SELECT id, username, password_hash, locked_until FROM admin_users WHERE username = ?').get(username) as UserRow | undefined;
  const locked = (u: UserRow | undefined): LoginResult | null =>
    u?.locked_until != null && u.locked_until > s() ? { ok: false, code: 'LOCKED', retryAfter: u.locked_until - s() } : null;

  const user = find();
  const before = locked(user);
  if (before) return before;
  const good = await verifyPassword(password, user?.password_hash ?? dummyHash());
  if (!user) return { ok: false, code: 'BAD_CREDENTIALS' };

  // Read again: another attempt may have locked the account while this one was hashing.
  const during = locked(find());
  if (during) return during;
  if (!good) {
    const n = Number((db.prepare('UPDATE admin_users SET failed_attempts = failed_attempts + 1 WHERE id = ? RETURNING failed_attempts').get(user.id) as { failed_attempts: number }).failed_attempts);
    if (n < MAX_FAILED) return { ok: false, code: 'BAD_CREDENTIALS' };
    db.prepare('UPDATE admin_users SET failed_attempts = 0, locked_until = ? WHERE id = ?').run(s() + LOCK_S, user.id);
    return { ok: false, code: 'LOCKED', retryAfter: LOCK_S };
  }

  const token = randomBytes(32).toString('base64url');
  db.tx(() => {
    db.prepare('UPDATE admin_users SET failed_attempts = 0, locked_until = NULL, last_login_at = ? WHERE id = ?').run(s(), user.id);
    db.prepare('INSERT INTO admin_sessions (id_hash, user_id, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      sha256(token),
      user.id,
      s(),
      s(),
      s() + SESSION_S,
      o.ip,
      o.userAgent?.slice(0, 200) ?? null,
    );
  });
  return { ok: true, user: { id: user.id, username: user.username }, token };
}

// ------------------------------------------------------------------ the guard and the routes
declare module 'fastify' {
  interface FastifyRequest {
    /** Set by the admin guard on every /api/admin/* route except login. */
    admin?: AdminUser;
  }
}

export interface AdminDeps {
  db: Db;
  now?: () => number;
  /** T114 (ل8): the backup is late (upkeep/status.ts). Without it /api/admin/me says backup: null. */
  backupAlert?: () => BackupAlert | null;
}

const ADMIN = /^\/api\/admin(\/|$)/;
const SAFE = new Set(['GET', 'HEAD']);

/** The route an /api/admin request reached: Fastify's matched pattern, or the decoded path for a 404. */
function adminPath(req: FastifyRequest): string | null {
  const route = req.routeOptions.url;
  if (route) return ADMIN.test(route) ? route : null;
  let p = req.url.split('?')[0] ?? '';
  try {
    p = decodeURIComponent(p);
  } catch {
    // not decodable: checked as it is
  }
  p = p.replace(/\/{2,}/g, '/');
  return ADMIN.test(p) ? p : null;
}

/** Registers the guard for every /api/admin/* route (now and later) and the sign-in routes. */
export function adminAuthRoutes(app: FastifyInstance, d: AdminDeps): void {
  const now = d.now ?? Date.now;

  app.addHook('onRequest', async (req) => {
    const route = adminPath(req);
    if (route === null) return;
    if (!isFromServer(req)) throw new AppError('FORBIDDEN');
    if (!SAFE.has(req.method) && req.headers['x-sa7-admin'] !== '1') throw new AppError('FORBIDDEN');
    if (route === '/api/admin/login') return;
    const user = sessionUser(d.db, sessionToken(req), now());
    if (!user) throw new AppError('UNAUTHORIZED');
    req.admin = user;
  });

  const loginBody = z.object({ username: z.string().min(1).max(64), password: z.string().min(1).max(1000) }).strict();

  app.post('/api/admin/login', async (req, reply) => {
    const body = loginBody.safeParse(req.body ?? {});
    if (!body.success) throw new AppError('VALIDATION', { details: { body: 'username and password' } });
    const r = await login(d.db, body.data.username, body.data.password, { now: now(), ip: clientKey(req), userAgent: req.headers['user-agent'] });
    if (r.ok) {
      req.log.info({ admin: r.user.username }, 'admin signed in');
      return reply.header('Set-Cookie', cookie(r.token, SESSION_S)).send({ username: r.user.username });
    }
    if (r.code === 'LOCKED') {
      req.log.warn({ admin: body.data.username }, 'admin sign-in refused: account locked');
      reply.header('Retry-After', String(r.retryAfter));
      throw new AppError('LOCKED');
    }
    req.log.warn('admin sign-in refused: wrong name or password');
    throw new AppError('BAD_CREDENTIALS');
  });

  app.post('/api/admin/logout', async (req, reply: FastifyReply) => {
    const token = sessionToken(req);
    if (token) d.db.prepare('DELETE FROM admin_sessions WHERE id_hash = ?').run(sha256(token));
    return reply.code(204).header('Set-Cookie', cookie('', 0)).send();
  });

  app.get('/api/admin/me', async (req) => {
    const pending = Number((d.db.prepare("SELECT count(*) AS n FROM sections WHERE status = 'pending'").get() as { n: number }).n);
    // reports: titles with open reports (T096); requests: new ones (T095), merged ones aside.
    // channelsDown: channels that stopped and that the owner has not said he saw yet (T080).
    const maintenance = currentValue(d.db, 'maintenance.enabled') === true; // the header shows it (T072)
    const requests = (d.db.prepare("SELECT COUNT(*) AS n FROM requests WHERE status = 'new' AND merged_into IS NULL").get() as { n: number }).n;
    // newFolders: folders on the NAS no library holds, found after the first look (decision ق-02)
    // matches: those that wait for a result, or that the source gives another one than his (ق-16.14)
    const matches = attentionIds(d.db, Math.floor(now() / 1000)).length;
    // backup: null while a backup succeeded in the last 48 hours (T114, decision ل8)
    const backup = d.backupAlert?.() ?? null;
    // raffles: rounds that wait for his «اسحب الآن»; raffleSkipped: daily raffles whose day was passed over (ق-11.126)
    const raffle = raffleAlerts(d.db, Math.floor(now() / 1000));
    return {
      username: req.admin?.username,
      maintenance,
      backup,
      alerts: { reports: openReportTitles(d.db), requests, channelsDown: openAlerts(d.db), pendingSections: pending, newFolders: newFolderCount(d.db), matches, raffles: raffle.waiting, raffleSkipped: raffle.skipped },
    };
  });
}
