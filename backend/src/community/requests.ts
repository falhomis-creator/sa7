// T095 — "اطلب فيلماً أو مسلسلاً" (FR-1101 to FR-1104; contract 3.12 and 6.7; data-model 003_community).
//
// A subscriber asks for a title that is not in the library. The same title asked again (same words
// by their stems, in any order, and the same kind) is one request with one more vote: one vote per
// phone (address), five new votes a day per phone (community.requests_per_day). Past that the
// answer is the same success and nothing is written (contract 1.6: "يُتجاهل بصمت"). The phone keeps
// the numbers of its requests and asks how they stand; nothing tells one phone what another asked.
// The owner sees them by votes, moves them through new / in progress / done / rejected, links the
// done ones to the title (the phone then gets its card), and merges two that are the same title.
//
//   POST /api/requests                      { title, kind, note? } -> 201 { id, merged, status }
//   GET  /api/requests/status?ids=1,2       { items: [{ id, status, text, kind, title: TitleCard | null }] }
//   GET  /api/admin/requests?status=        { items: [AdminRequest], counts }
//   PUT  /api/admin/requests/{id}           { status?, linkedTitleId?, adminNote? } -> AdminRequest
//   POST /api/admin/requests/{id}/merge     { into } -> AdminRequest (the one kept)

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CARD_COLUMNS, card, type CardRow, type TitleCard } from '../catalog/routes.js';
import { readNewDays } from '../catalog/badges.js';
import { VISIBLE_JOINS, VISIBLE_SQL } from '../catalog/visibility.js';
import { normalizeJellyfinId } from '../config.js';
import type { Db } from '../db/db.js';
import { requestKey } from '../db/normalize.js';
import { clientHasher, type ClientHasher } from '../lib/clientHash.js';
import { clientKey } from '../lib/clientKey.js';
import { AppError } from '../lib/errors.js';
import { RateLimiter } from '../lib/rateLimit.js';
import { isIntIn, readSetting } from '../settings/read.js';
import { maintenanceError, type StreamPolicy } from '../stream/authorize.js';

export const TITLE_MAX = 120;
export const NOTE_MAX = 300;
export const ADMIN_NOTE_MAX = 300;
export const STATUS_IDS_MAX = 50;
export const KINDS = ['movie', 'series', 'other'] as const;
export const STATUSES = ['new', 'in_progress', 'done', 'rejected'] as const;
export type RequestKind = (typeof KINDS)[number];
export type RequestStatus = (typeof STATUSES)[number];
/** Yemen has no summer time: midnight there is 21:00 UTC. */
const YEMEN_OFFSET_S = 3 * 3600;
const OPEN = "status IN ('new', 'in_progress')";

export const startOfYemenDay = (nowS: number): number => Math.floor((nowS + YEMEN_OFFSET_S) / 86_400) * 86_400 - YEMEN_OFFSET_S;
export const perDay = (db: Db): number => readSetting(db, 'community.requests_per_day', 5, isIntIn(1, 50));

interface Row {
  id: number;
  title_text: string;
  title_key: string;
  kind: RequestKind;
  status: RequestStatus;
  votes: number;
  linked_title_jf_id: string | null;
  merged_into: number | null;
  admin_note: string | null;
  created_at: number;
  updated_at: number;
  last_vote_at: number;
}
const COLS = 'id, title_text, title_key, kind, status, votes, linked_title_jf_id, merged_into, admin_note, created_at, updated_at, last_vote_at';

const getRow = (db: Db, id: number): Row | undefined => db.prepare(`SELECT ${COLS} FROM requests WHERE id = ?`).get(id) as Row | undefined;

/** The request a merged one now lives in (merges can chain; a loop is impossible but guarded). */
function root(db: Db, r: Row): Row {
  let cur = r;
  for (let i = 0; i < 20 && cur.merged_into !== null; i++) {
    const next = getRow(db, cur.merged_into);
    if (!next) break;
    cur = next;
  }
  return cur;
}

function tx<T>(db: Db, fn: () => T): T {
  db.raw.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.raw.exec('COMMIT');
    return out;
  } catch (e) {
    db.raw.exec('ROLLBACK');
    throw e;
  }
}

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) throw new AppError('VALIDATION', { details: Object.fromEntries(r.error.issues.map((i) => [i.path.join('.') || 'body', i.message])) });
  return r.data;
}
const tidy = (s: string) => s.trim().replace(/\s+/g, ' ');

// ------------------------------------------------------------------ the subscriber
const asked = z.object({ title: z.string(), kind: z.enum(KINDS), note: z.string().nullable().optional() }).strict();

export interface Asked {
  id: number;
  merged: boolean;
  status: RequestStatus;
}

/** One request from one phone. Over the day's limit: the same kind of answer, nothing written. */
export function askFor(db: Db, raw: unknown, client: string, nowS: number): Asked {
  const b = parse(asked, raw);
  const title = tidy(b.title);
  const note = b.note ? tidy(b.note) || null : null;
  const key = requestKey(title);
  const details: Record<string, string> = {};
  if (title.length < 1 || title.length > TITLE_MAX) details.title = `1 to ${TITLE_MAX} characters`;
  else if (!key) details.title = 'letters or numbers';
  if (note && note.length > NOTE_MAX) details.note = `${NOTE_MAX} characters at most`;
  if (Object.keys(details).length) throw new AppError('VALIDATION', { details });

  return tx(db, () => {
    // the same title open now, directly or through a request merged into an open one
    const found = (db.prepare(`SELECT ${COLS} FROM requests WHERE title_key = ? AND kind = ? AND ${OPEN} ORDER BY merged_into IS NOT NULL, id LIMIT 5`).all(key, b.kind) as unknown as Row[])
      .map((r) => root(db, r))
      .find((r) => r.status === 'new' || r.status === 'in_progress');
    const today = (db.prepare('SELECT COUNT(*) AS n FROM request_votes WHERE client_hash = ? AND created_at >= ?').get(client, startOfYemenDay(nowS)) as { n: number }).n;
    const over = today >= perDay(db);
    if (found) {
      const mine = db.prepare('SELECT 1 FROM request_votes WHERE request_id = ? AND client_hash = ?').get(found.id, client);
      if (!mine && !over) {
        db.prepare('INSERT INTO request_votes (request_id, client_hash, note, created_at) VALUES (?, ?, ?, ?)').run(found.id, client, note, nowS);
        db.prepare('UPDATE requests SET votes = votes + 1, last_vote_at = ? WHERE id = ?').run(nowS, found.id);
      }
      return { id: found.id, merged: true, status: found.status };
    }
    // over the limit and nothing to join: the same answer, no row, and no number the phone can keep
    if (over) return { id: 0, merged: false, status: 'new' };
    const r = db
      .prepare('INSERT INTO requests (title_text, title_key, kind, created_at, updated_at, last_vote_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id')
      .get(title, key, b.kind, nowS, nowS, nowS) as { id: number };
    db.prepare('INSERT INTO request_votes (request_id, client_hash, note, created_at) VALUES (?, ?, ?, ?)').run(r.id, client, note, nowS);
    return { id: r.id, merged: false, status: 'new' };
  });
}

export interface RequestState {
  id: number;
  status: RequestStatus;
  /** What was asked, as the first phone wrote it. */
  text: string;
  kind: RequestKind;
  /** The title in the library once done, if the subscriber may see it. */
  title: TitleCard | null;
}

export function requestStates(db: Db, ids: number[], nowS: number): RequestState[] {
  const newDays = readNewDays(db);
  const cardOf = db.prepare(`SELECT ${CARD_COLUMNS} FROM titles t ${VISIBLE_JOINS} WHERE t.jf_id = ? AND ${VISIBLE_SQL}`);
  const out: RequestState[] = [];
  for (const id of ids) {
    const asked = getRow(db, id);
    if (!asked) continue;
    const r = root(db, asked);
    const row = r.status === 'done' && r.linked_title_jf_id ? (cardOf.get(r.linked_title_jf_id, nowS) as CardRow | undefined) : undefined;
    out.push({ id, status: r.status, text: asked.title_text, kind: r.kind, title: row ? card(row, nowS, newDays) : null });
  }
  return out;
}

// ------------------------------------------------------------------ the owner
export interface AdminRequest {
  id: number;
  title: string;
  kind: RequestKind;
  status: RequestStatus;
  votes: number;
  /** What the subscribers wrote with their votes, the newest first (five at most). */
  notes: { text: string; at: number }[];
  linkedTitle: { id: string; name: string; kind: string } | null;
  adminNote: string | null;
  /** Requests merged into this one. */
  merged: { id: number; title: string }[];
  createdAt: number;
  updatedAt: number;
  lastVoteAt: number;
}
export type StatusFilter = RequestStatus | 'open' | 'all';
export const FILTERS: readonly StatusFilter[] = ['open', 'new', 'in_progress', 'done', 'rejected', 'all'];
export const LIST_MAX = 500;

function toAdmin(db: Db, r: Row): AdminRequest {
  const notes = db.prepare('SELECT note, created_at FROM request_votes WHERE request_id = ? AND note IS NOT NULL ORDER BY created_at DESC, id DESC LIMIT 5').all(r.id) as { note: string; created_at: number }[];
  const linked = r.linked_title_jf_id ? (db.prepare('SELECT jf_id, name, kind FROM titles WHERE jf_id = ?').get(r.linked_title_jf_id) as { jf_id: string; name: string; kind: string } | undefined) : undefined;
  const merged = db.prepare('SELECT id, title_text FROM requests WHERE merged_into = ? ORDER BY id').all(r.id) as { id: number; title_text: string }[];
  return {
    id: r.id,
    title: r.title_text,
    kind: r.kind,
    status: r.status,
    votes: r.votes,
    notes: notes.map((n) => ({ text: n.note, at: n.created_at })),
    // a title gone from the library since: the id stays, with no name
    linkedTitle: r.linked_title_jf_id ? { id: r.linked_title_jf_id, name: linked?.name ?? '', kind: linked?.kind ?? '' } : null,
    adminNote: r.admin_note,
    merged: merged.map((m) => ({ id: m.id, title: m.title_text })),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
    lastVoteAt: r.last_vote_at,
  };
}

export function listRequests(db: Db, filter: StatusFilter): { items: AdminRequest[]; counts: Record<RequestStatus, number> } {
  const where = filter === 'all' ? '' : filter === 'open' ? `AND ${OPEN}` : 'AND status = ?';
  const rows = db
    .prepare(`SELECT ${COLS} FROM requests WHERE merged_into IS NULL ${where} ORDER BY votes DESC, last_vote_at DESC, id DESC LIMIT ${LIST_MAX}`)
    .all(...(filter === 'all' || filter === 'open' ? [] : [filter])) as unknown as Row[];
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0])) as Record<RequestStatus, number>;
  for (const c of db.prepare('SELECT status, COUNT(*) AS n FROM requests WHERE merged_into IS NULL GROUP BY status').all() as { status: RequestStatus; n: number }[]) counts[c.status] = c.n;
  return { items: rows.map((r) => toAdmin(db, r)), counts };
}

const change = z
  .object({
    status: z.enum(STATUSES).optional(),
    linkedTitleId: z.string().nullable().optional(),
    adminNote: z.string().nullable().optional(),
  })
  .strict();

function editable(db: Db, id: number): Row {
  const r = getRow(db, id);
  if (!r) throw new AppError('NOT_FOUND', { message: 'هذا الطلب غير موجود.' });
  if (r.merged_into !== null) throw new AppError('VALIDATION', { details: { id: 'merged into another request' } });
  return r;
}

export function updateRequest(db: Db, id: number, raw: unknown, nowS: number): AdminRequest {
  const b = parse(change, raw);
  return tx(db, () => {
    const r = editable(db, id);
    const details: Record<string, string> = {};
    let linked = r.linked_title_jf_id;
    if (b.linkedTitleId !== undefined) {
      if (b.linkedTitleId === null || b.linkedTitleId === '') linked = null;
      else {
        const jf = normalizeJellyfinId(b.linkedTitleId);
        const t = jf ? db.prepare('SELECT jf_id FROM titles WHERE jf_id = ?').get(jf) : undefined;
        if (!t) details.linkedTitleId = 'no such title in the library';
        else linked = jf;
      }
    }
    const status = b.status ?? r.status;
    if (status === 'done' && !linked && !details.linkedTitleId) details.linkedTitleId = 'done needs the title';
    let note = r.admin_note;
    if (b.adminNote !== undefined) {
      note = b.adminNote ? tidy(b.adminNote) || null : null;
      if (note && note.length > ADMIN_NOTE_MAX) details.adminNote = `${ADMIN_NOTE_MAX} characters at most`;
    }
    // opened again while the same title is open in another request: merge instead
    if ((status === 'new' || status === 'in_progress') && r.status !== 'new' && r.status !== 'in_progress') {
      const other = db.prepare(`SELECT id FROM requests WHERE title_key = ? AND kind = ? AND ${OPEN} AND merged_into IS NULL AND id <> ?`).get(r.title_key, r.kind, r.id) as { id: number } | undefined;
      if (other) details.status = `the same title is open in request ${other.id}: merge instead`;
    }
    if (Object.keys(details).length) throw new AppError('VALIDATION', { details });
    db.prepare('UPDATE requests SET status = ?, linked_title_jf_id = ?, admin_note = ?, updated_at = ? WHERE id = ?').run(status, linked, note, nowS, id);
    return toAdmin(db, getRow(db, id) as Row);
  });
}

/** `id` goes into `into`: its votes move (one per phone), its number answers with into's state. */
export function mergeRequest(db: Db, id: number, raw: unknown, nowS: number): AdminRequest {
  const { into } = parse(z.object({ into: z.number().int().positive() }).strict(), raw);
  return tx(db, () => {
    if (into === id) throw new AppError('VALIDATION', { details: { into: 'another request' } });
    const from = editable(db, id);
    const to = getRow(db, into);
    if (!to) throw new AppError('VALIDATION', { details: { into: 'no such request' } });
    if (to.merged_into !== null) throw new AppError('VALIDATION', { details: { into: 'merged into another request' } });
    db.prepare('UPDATE OR IGNORE request_votes SET request_id = ? WHERE request_id = ?').run(into, from.id);
    db.prepare('DELETE FROM request_votes WHERE request_id = ?').run(from.id); // the same phone voted for both
    db.prepare('UPDATE requests SET merged_into = ?, votes = 0, updated_at = ? WHERE id = ?').run(into, nowS, from.id);
    // requests merged into `from` before now live in `into` too
    db.prepare('UPDATE requests SET merged_into = ? WHERE merged_into = ?').run(into, from.id);
    const n = (db.prepare('SELECT COUNT(*) AS n FROM request_votes WHERE request_id = ?').get(into) as { n: number }).n;
    db.prepare('UPDATE requests SET votes = ?, last_vote_at = max(last_vote_at, ?), updated_at = ? WHERE id = ?').run(Math.max(n, 1), from.last_vote_at, nowS, into);
    return toAdmin(db, getRow(db, into) as Row);
  });
}

// ------------------------------------------------------------------ routes
export interface RequestDeps {
  db: Db;
  policy: () => StreamPolicy;
  now?: () => number;
  hash?: ClientHasher;
  /** contract 1.6: 300 a minute per address, as the rest of /api/*. */
  limiter?: RateLimiter;
}

const idParam = (v: string): number => {
  if (!/^\d{1,9}$/.test(v)) throw new AppError('NOT_FOUND', { message: 'هذا الطلب غير موجود.' });
  return Number(v);
};

export function requestRoutes(app: FastifyInstance, d: RequestDeps): void {
  const now = d.now ?? Date.now;
  const nowS = () => Math.floor(now() / 1000);
  const hash = d.hash ?? clientHasher();
  const limiter = d.limiter ?? new RateLimiter(300, { now });
  const guard = (req: Parameters<typeof clientKey>[0], reply: { header: (k: string, v: string) => unknown }) => {
    const lim = limiter.hit(clientKey(req));
    if (!lim.ok) {
      reply.header('Retry-After', String(lim.retryAfterS));
      throw new AppError('RATE_LIMITED');
    }
    if (d.policy().maintenance) throw maintenanceError(d.policy());
  };

  app.post('/api/requests', async (req, reply) => {
    guard(req, reply);
    const a = askFor(d.db, req.body, hash(clientKey(req)), nowS());
    return reply.code(201).send(a);
  });

  app.get<{ Querystring: { ids?: string } }>('/api/requests/status', async (req, reply) => {
    guard(req, reply);
    const raw = (req.query.ids ?? '').split(',').map((s) => s.trim()).filter(Boolean);
    if (raw.length > STATUS_IDS_MAX || raw.some((s) => !/^\d{1,9}$/.test(s))) throw new AppError('BAD_REQUEST');
    return { items: requestStates(d.db, [...new Set(raw.map(Number))], nowS()) };
  });

  const who = (req: { admin?: { username: string } | undefined }) => req.admin?.username;
  app.get<{ Querystring: { status?: string } }>('/api/admin/requests', async (req) => {
    const f = (req.query.status ?? 'open') as StatusFilter;
    if (!FILTERS.includes(f)) throw new AppError('VALIDATION', { details: { status: FILTERS.join(', ') } });
    return listRequests(d.db, f);
  });
  app.put<{ Params: { id: string } }>('/api/admin/requests/:id', async (req) => {
    const r = updateRequest(d.db, idParam(req.params.id), req.body, nowS());
    req.log.info({ admin: who(req), request: r.id, status: r.status }, 'request changed');
    return r;
  });
  app.post<{ Params: { id: string } }>('/api/admin/requests/:id/merge', async (req) => {
    const r = mergeRequest(d.db, idParam(req.params.id), req.body, nowS());
    req.log.info({ admin: who(req), request: req.params.id, into: r.id }, 'request merged');
    return r;
  });
}
