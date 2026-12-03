// T094 — Announcements (FR-1301, FR-1302; contract 3.12 and 6.7; data-model 003_community).
//
// The owner writes an offer, a piece of news or a maintenance notice from /admin, with a start
// and, if he wants, an end. GET /api/announcements gives the phones those that are on now, in
// his order. A subscriber closes one on his phone and it stays closed (the phone keeps id and
// version); an edited text is a new version and shows again. A maintenance notice cannot be
// closed.
//
//   GET    /api/announcements                 { items: [{ id, kind, text, link, version, dismissible }] }
//   GET    /api/admin/announcements           { items: [AdminAnnouncement] } (all, with their state)
//   POST   /api/admin/announcements           201 AdminAnnouncement
//   PUT    /api/admin/announcements/order     { ids } -> { items }
//   PUT    /api/admin/announcements/{id}      any part -> AdminAnnouncement
//   DELETE /api/admin/announcements/{id}      204
//
// A link is a page of the portal ("/title/…", "/live/2") or an http(s) address. Times are seconds
// since 1970; the admin page writes and reads them in the server's own time (Yemen).

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import { maintenanceError, type StreamPolicy } from '../stream/authorize.js';

export const TEXT_MAX = 300;
export const LINK_MAX = 500;
export const KINDS = ['offer', 'news', 'maintenance'] as const;
export type AnnouncementKind = (typeof KINDS)[number];
/** At most this many shown at once on the phones (the first ones in the owner's order). */
export const SHOWN_MAX = 3;

export interface PublicAnnouncement {
  id: number;
  kind: AnnouncementKind;
  text: string;
  link: string | null;
  /** Changes when the owner edits it: a closed announcement shows again. */
  version: number;
  dismissible: boolean;
}
export type AnnouncementState = 'live' | 'scheduled' | 'ended' | 'off';
export interface AdminAnnouncement {
  id: number;
  kind: AnnouncementKind;
  text: string;
  link: string | null;
  startsAt: number;
  endsAt: number | null;
  active: boolean;
  sortOrder: number;
  state: AnnouncementState;
  updatedAt: number;
}

interface Row {
  id: number;
  kind: AnnouncementKind;
  text: string;
  link_url: string | null;
  starts_at: number;
  ends_at: number | null;
  sort_order: number;
  active: number;
  updated_at: number;
}

/** A page of the portal (one leading slash, not "//") or an http(s) address with a host. */
export function linkProblem(link: string): string | null {
  if (link.length > LINK_MAX) return `${LINK_MAX} characters at most`;
  if (/\s/.test(link)) return 'no spaces';
  if (/^\/(?!\/)/.test(link)) return null;
  try {
    const u = new URL(link);
    if ((u.protocol === 'http:' || u.protocol === 'https:') && u.hostname) return null;
  } catch {
    // not an address
  }
  return 'a page of the portal (starting with /) or an http address';
}

export function stateOf(r: Pick<Row, 'active' | 'starts_at' | 'ends_at'>, nowS: number): AnnouncementState {
  if (!r.active) return 'off';
  if (r.ends_at !== null && r.ends_at <= nowS) return 'ended';
  if (r.starts_at > nowS) return 'scheduled';
  return 'live';
}

const toAdmin = (r: Row, nowS: number): AdminAnnouncement => ({
  id: r.id,
  kind: r.kind,
  text: r.text,
  link: r.link_url,
  startsAt: r.starts_at,
  endsAt: r.ends_at,
  active: r.active === 1,
  sortOrder: r.sort_order,
  state: stateOf(r, nowS),
  updatedAt: r.updated_at,
});

const ALL = 'SELECT id, kind, text, link_url, starts_at, ends_at, sort_order, active, updated_at FROM announcements';

/** What the phones show now, in the owner's order. */
export function liveAnnouncements(db: Db, nowS: number): PublicAnnouncement[] {
  const rows = db
    .prepare(`${ALL} WHERE active = 1 AND starts_at <= ? AND (ends_at IS NULL OR ends_at > ?) ORDER BY sort_order, id LIMIT ${SHOWN_MAX}`)
    .all(nowS, nowS) as unknown as Row[];
  return rows.map((r) => ({ id: r.id, kind: r.kind, text: r.text, link: r.link_url, version: r.updated_at, dismissible: r.kind !== 'maintenance' }));
}

export function listAnnouncements(db: Db, nowS: number): AdminAnnouncement[] {
  return (db.prepare(`${ALL} ORDER BY sort_order, id`).all() as unknown as Row[]).map((r) => toAdmin(r, nowS));
}

function getRow(db: Db, id: number): Row {
  const r = db.prepare(`${ALL} WHERE id = ?`).get(id) as Row | undefined;
  if (!r) throw new AppError('NOT_FOUND', { message: 'هذا الإعلان غير موجود.' });
  return r;
}

const seconds = z.number().int().min(0).max(4_102_444_800); // up to 2100
const body = z
  .object({
    kind: z.enum(KINDS),
    text: z.string(),
    link: z.string().nullable().optional(),
    startsAt: seconds.optional(),
    endsAt: seconds.nullable().optional(),
    active: z.boolean().optional(),
  })
  .strict();
const change = body.partial().strict();
type Body = z.infer<typeof change>;

/** Checks what will be stored, as a whole; every problem at once. */
function checked(v: { kind: AnnouncementKind; text: string; link: string | null; startsAt: number; endsAt: number | null }) {
  const details: Record<string, string> = {};
  const text = v.text.trim().replace(/\s+/g, ' ');
  if (text.length < 1 || text.length > TEXT_MAX) details.text = `1 to ${TEXT_MAX} characters`;
  const link = v.link?.trim() || null;
  const lp = link ? linkProblem(link) : null;
  if (lp) details.link = lp;
  if (v.endsAt !== null && v.endsAt <= v.startsAt) details.endsAt = 'after the start';
  if (Object.keys(details).length) throw new AppError('VALIDATION', { details });
  return { ...v, text, link };
}

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) throw new AppError('VALIDATION', { details: Object.fromEntries(r.error.issues.map((i) => [i.path.join('.') || 'body', i.message])) });
  return r.data;
}

export function createAnnouncement(db: Db, raw: unknown, nowS: number): AdminAnnouncement {
  const b = parse(body, raw);
  const v = checked({ kind: b.kind, text: b.text, link: b.link ?? null, startsAt: b.startsAt ?? nowS, endsAt: b.endsAt ?? null });
  // a new one goes first: the owner usually wants the newest on top
  const first = (db.prepare('SELECT MIN(sort_order) AS m FROM announcements').get() as { m: number | null }).m;
  const r = db
    .prepare('INSERT INTO announcements (kind, text, link_url, starts_at, ends_at, sort_order, active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
    .get(v.kind, v.text, v.link, v.startsAt, v.endsAt, (first ?? 1) - 1, b.active === false ? 0 : 1, nowS, nowS) as { id: number };
  return toAdmin(getRow(db, r.id), nowS);
}

export function updateAnnouncement(db: Db, id: number, raw: unknown, nowS: number): AdminAnnouncement {
  const b: Body = parse(change, raw);
  const r = getRow(db, id);
  const v = checked({
    kind: b.kind ?? r.kind,
    text: b.text ?? r.text,
    link: b.link !== undefined ? b.link : r.link_url,
    startsAt: b.startsAt ?? r.starts_at,
    endsAt: b.endsAt !== undefined ? b.endsAt : r.ends_at,
  });
  const active = b.active === undefined ? r.active : b.active ? 1 : 0;
  // the version the phones compare: a closed announcement shows again only when what it says
  // changes (kind, text, link), not when it is moved, switched on or given another end
  const says = v.kind !== r.kind || v.text !== r.text || v.link !== r.link_url;
  const version = says ? Math.max(nowS, r.updated_at + 1) : r.updated_at;
  db.prepare('UPDATE announcements SET kind = ?, text = ?, link_url = ?, starts_at = ?, ends_at = ?, active = ?, updated_at = ? WHERE id = ?').run(
    v.kind, v.text, v.link, v.startsAt, v.endsAt, active, version, id,
  );
  return toAdmin(getRow(db, id), nowS);
}

export function orderAnnouncements(db: Db, ids: number[]): void {
  const all = (db.prepare('SELECT id FROM announcements').all() as { id: number }[]).map((r) => r.id);
  if (ids.length !== all.length || new Set(ids).size !== ids.length || !all.every((id) => ids.includes(id)))
    throw new AppError('VALIDATION', { details: { ids: 'every announcement exactly once' } });
  const set = db.prepare('UPDATE announcements SET sort_order = ? WHERE id = ?');
  db.raw.exec('BEGIN');
  try {
    ids.forEach((id, i) => set.run(i, id));
    db.raw.exec('COMMIT');
  } catch (e) {
    db.raw.exec('ROLLBACK');
    throw e;
  }
}

export function deleteAnnouncement(db: Db, id: number): void {
  getRow(db, id);
  db.prepare('DELETE FROM announcements WHERE id = ?').run(id);
}

const idParam = (v: string): number => {
  if (!/^\d{1,9}$/.test(v)) throw new AppError('NOT_FOUND', { message: 'هذا الإعلان غير موجود.' });
  return Number(v);
};
const idList = z.object({ ids: z.array(z.number().int().positive()).max(1000) }).strict();

export function announcementRoutes(app: FastifyInstance, d: { db: Db; now?: () => number; policy?: () => StreamPolicy }): void {
  const nowS = () => Math.floor((d.now ?? Date.now)() / 1000);
  const who = (req: { admin?: { username: string } | undefined }) => req.admin?.username;

  app.get('/api/announcements', async () => {
    // contract 1.7: every subscriber route answers 503 in maintenance (the pages are nginx's then)
    if (d.policy?.().maintenance) throw maintenanceError(d.policy());
    return { items: liveAnnouncements(d.db, nowS()) };
  });

  app.get('/api/admin/announcements', async () => ({ items: listAnnouncements(d.db, nowS()) }));
  app.post('/api/admin/announcements', async (req, reply) => {
    const a = createAnnouncement(d.db, req.body, nowS());
    req.log.info({ admin: who(req), announcement: a.id }, 'announcement added');
    return reply.code(201).send(a);
  });
  app.put('/api/admin/announcements/order', async (req) => {
    orderAnnouncements(d.db, parse(idList, req.body).ids);
    req.log.info({ admin: who(req) }, 'announcements reordered');
    return { items: listAnnouncements(d.db, nowS()) };
  });
  app.put<{ Params: { id: string } }>('/api/admin/announcements/:id', async (req) => {
    const a = updateAnnouncement(d.db, idParam(req.params.id), req.body, nowS());
    req.log.info({ admin: who(req), announcement: a.id }, 'announcement changed');
    return a;
  });
  app.delete<{ Params: { id: string } }>('/api/admin/announcements/:id', async (req, reply) => {
    deleteAnnouncement(d.db, idParam(req.params.id));
    req.log.info({ admin: who(req), announcement: req.params.id }, 'announcement deleted');
    return reply.code(204).send();
  });
}
