// T106 — The owner's picks (FR-902; data-model.md, "005_stats"; contract 6.7).
//
// Works the owner recommends himself: "suggest me an evening" (T107) takes from them what has no
// rating to be chosen by, the local and Yemeni works above all. A pick is tied to the work by its
// Jellyfin id as text (decision d5 of the data model), so it outlives a resync; a work that left
// the catalogue stays in the list with no title, for the owner to remove or to wait for.
//   GET    /api/admin/picks           { items: [AdminPick] } in the owner's order
//   POST   /api/admin/picks           { titleId, note? } -> 201 AdminPick, first in the list
//   PUT    /api/admin/picks/order     { ids } -> { items }
//   PUT    /api/admin/picks/{id}      any of { note, active } -> AdminPick
//   DELETE /api/admin/picks/{id}      204
// Protected like every /api/admin route (admin/auth.ts).

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { VISIBLE_SQL } from '../catalog/visibility.js';
import { normalizeJellyfinId } from '../config.js';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';

/** A line about why, shown with the suggestion. */
export const NOTE_MAX = 120;
/** A list longer than this is not a selection any more. */
export const PICKS_MAX = 300;

export interface AdminPick {
  id: number;
  /** The work's Jellyfin id. */
  titleId: string;
  note: string | null;
  active: boolean;
  /** null: the work is not in the catalogue (any more). */
  title: { name: string; kind: string; year: number | null; rating: number | null; section: string; visible: boolean } | null;
}

interface Row {
  id: number;
  title_jf_id: string;
  note: string | null;
  active: number;
  name: string | null;
  kind: string | null;
  year: number | null;
  rating: number | null;
  section: string | null;
  visible: number | null;
}

const ALL = `SELECT p.id, p.title_jf_id, p.note, p.active, t.name, t.kind, t.year, t.rating,
    coalesce(s.display_name, s.jf_name) AS section, (${VISIBLE_SQL}) AS visible
  FROM picks p LEFT JOIN titles t ON t.jf_id = p.title_jf_id LEFT JOIN sections s ON s.id = t.section_id
    LEFT JOIN title_overrides o ON o.title_jf_id = p.title_jf_id`;

const toPick = (r: Row): AdminPick => ({
  id: r.id,
  titleId: r.title_jf_id,
  note: r.note,
  active: r.active === 1,
  title: r.name === null ? null : { name: r.name, kind: r.kind as string, year: r.year, rating: r.rating, section: r.section as string, visible: r.visible === 1 },
});

export function listPicks(db: Db, nowS: number): AdminPick[] {
  return (db.prepare(`${ALL} ORDER BY p.sort_order, p.id`).all(nowS) as unknown as Row[]).map(toPick);
}

function getPick(db: Db, id: number, nowS: number): AdminPick {
  const r = db.prepare(`${ALL} WHERE p.id = ?`).get(nowS, id) as Row | undefined;
  if (!r) throw new AppError('NOT_FOUND', { message: 'هذا العمل ليس في المختارات.' });
  return toPick(r);
}

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) throw new AppError('VALIDATION', { details: Object.fromEntries(r.error.issues.map((i) => [i.path.join('.') || 'body', i.message])) });
  return r.data;
}

/** The note as stored: spaces squeezed, nothing = NULL; too long is refused. */
function cleanNote(v: string | null | undefined): string | null {
  const note = (v ?? '').trim().replace(/\s+/g, ' ');
  if (note.length > NOTE_MAX) throw new AppError('VALIDATION', { details: { note: `${NOTE_MAX} characters at most` } });
  return note || null;
}

const added = z.object({ titleId: z.string(), note: z.string().nullable().optional() }).strict();
const change = z.object({ note: z.string().nullable(), active: z.boolean() }).partial().strict();
const idList = z.object({ ids: z.array(z.number().int().positive()).max(PICKS_MAX) }).strict();

export function addPick(db: Db, raw: unknown, nowS: number): AdminPick {
  const b = parse(added, raw);
  const note = cleanNote(b.note);
  const jf = normalizeJellyfinId(b.titleId.trim());
  const title = jf ? (db.prepare('SELECT jf_id FROM titles WHERE jf_id = ?').get(jf) as { jf_id: string } | undefined) : undefined;
  if (!title) throw new AppError('NOT_FOUND', { message: 'هذا العمل غير موجود في الفهرس.' });
  if (db.prepare('SELECT 1 FROM picks WHERE title_jf_id = ?').get(title.jf_id)) throw new AppError('CONFLICT', { message: 'هذا العمل في المختارات من قبل.' });
  const { n, first } = db.prepare('SELECT COUNT(*) AS n, MIN(sort_order) AS first FROM picks').get() as { n: number; first: number | null };
  if (n >= PICKS_MAX) throw new AppError('VALIDATION', { details: { titleId: `${PICKS_MAX} picks at most` } });
  // a new one goes first: the owner sees what he just added
  const r = db.prepare('INSERT INTO picks (title_jf_id, note, sort_order, created_at) VALUES (?, ?, ?, ?) RETURNING id').get(title.jf_id, note, (first ?? 1) - 1, nowS) as { id: number };
  return getPick(db, r.id, nowS);
}

export function updatePick(db: Db, id: number, raw: unknown, nowS: number): AdminPick {
  const b = parse(change, raw);
  const before = getPick(db, id, nowS);
  const note = b.note !== undefined ? cleanNote(b.note) : before.note;
  const active = b.active ?? before.active;
  db.prepare('UPDATE picks SET note = ?, active = ? WHERE id = ?').run(note, active ? 1 : 0, id);
  return getPick(db, id, nowS);
}

export function orderPicks(db: Db, raw: unknown): void {
  const { ids } = parse(idList, raw);
  const all = (db.prepare('SELECT id FROM picks').all() as { id: number }[]).map((r) => r.id);
  // as many as there are, and each of them in it: so none twice and none unknown
  if (ids.length !== all.length || !all.every((id) => ids.includes(id)))
    throw new AppError('VALIDATION', { details: { ids: 'every pick exactly once' } });
  const set = db.prepare('UPDATE picks SET sort_order = ? WHERE id = ?');
  db.raw.exec('BEGIN');
  try {
    ids.forEach((id, i) => set.run(i, id));
    db.raw.exec('COMMIT');
  } catch (e) {
    db.raw.exec('ROLLBACK');
    throw e;
  }
}

const idParam = (v: string): number => {
  if (!/^\d+$/.test(v)) throw new AppError('NOT_FOUND', { message: 'هذا العمل ليس في المختارات.' });
  return Number(v);
};

export function pickRoutes(app: FastifyInstance, d: { db: Db; now?: () => number }): void {
  const nowS = () => Math.floor((d.now ?? Date.now)() / 1000);
  const who = (req: { admin?: { username: string } | undefined }) => req.admin?.username;

  app.get('/api/admin/picks', async () => ({ items: listPicks(d.db, nowS()) }));
  app.post('/api/admin/picks', async (req, reply) => {
    const p = addPick(d.db, req.body, nowS());
    req.log.info({ admin: who(req), pick: p.id, title: p.titleId }, 'pick added');
    return reply.code(201).send(p);
  });
  app.put('/api/admin/picks/order', async (req) => {
    orderPicks(d.db, req.body);
    req.log.info({ admin: who(req) }, 'picks reordered');
    return { items: listPicks(d.db, nowS()) };
  });
  app.put<{ Params: { id: string } }>('/api/admin/picks/:id', async (req) => {
    const p = updatePick(d.db, idParam(req.params.id), req.body, nowS());
    req.log.info({ admin: who(req), pick: p.id }, 'pick changed');
    return p;
  });
  app.delete<{ Params: { id: string } }>('/api/admin/picks/:id', async (req, reply) => {
    const p = getPick(d.db, idParam(req.params.id), nowS());
    d.db.prepare('DELETE FROM picks WHERE id = ?').run(p.id);
    req.log.info({ admin: who(req), pick: p.id, title: p.titleId }, 'pick removed');
    return reply.code(204).send();
  });
}
