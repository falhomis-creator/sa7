// T107 — The genres in /admin (decision y6; contract 6.7): the name shown for each genre Jellyfin
// gives, and whether it is one of the choices of "اقترح لي سهرة". The sync adds genres and removes
// those left with no title; it never touches label nor suggest of one it keeps.
//   GET /api/admin/genres        { items: [{ id, name, label, suggest, titles }] } the most titles first
//   PUT /api/admin/genres/{id}   any of { label, suggest } -> the item

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { VISIBLE_JOINS, VISIBLE_SQL } from '../catalog/visibility.js';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';

export const LABEL_MAX = 40;

export interface AdminGenre {
  id: number;
  /** As Jellyfin gives it. */
  name: string;
  /** The name shown; null shows name. */
  label: string | null;
  suggest: boolean;
  /** Titles a subscriber can see in it. */
  titles: number;
}

const ALL = (where: string) => `SELECT g.id, g.name, g.label, g.suggest,
    (SELECT count(*) FROM title_genres tg JOIN titles t ON t.id = tg.title_id ${VISIBLE_JOINS} WHERE tg.genre_id = g.id AND ${VISIBLE_SQL}) AS titles
  FROM genres g ${where}`;
type Row = { id: number; name: string; label: string | null; suggest: number; titles: number };
const toGenre = (r: Row): AdminGenre => ({ id: r.id, name: r.name, label: r.label, suggest: r.suggest === 1, titles: Number(r.titles) });

export function listGenres(db: Db, nowS: number): AdminGenre[] {
  return (db.prepare(`${ALL('')} ORDER BY titles DESC, coalesce(g.label, g.name)`).all(nowS) as Row[]).map(toGenre);
}

function getGenre(db: Db, id: number, nowS: number): AdminGenre {
  const r = db.prepare(ALL('WHERE g.id = ?')).get(nowS, id) as Row | undefined;
  if (!r) throw new AppError('NOT_FOUND', { message: 'هذا التصنيف غير موجود.' });
  return toGenre(r);
}

const change = z.object({ label: z.string().nullable(), suggest: z.boolean() }).partial().strict();

export function updateGenre(db: Db, id: number, raw: unknown, nowS: number): AdminGenre {
  const r = change.safeParse(raw ?? {});
  if (!r.success) throw new AppError('VALIDATION', { details: Object.fromEntries(r.error.issues.map((i) => [i.path.join('.') || 'body', i.message])) });
  const before = getGenre(db, id, nowS);
  let label = before.label;
  if (r.data.label !== undefined) {
    label = (r.data.label ?? '').trim().replace(/\s+/g, ' ') || null;
    if (label && label.length > LABEL_MAX) throw new AppError('VALIDATION', { details: { label: `${LABEL_MAX} characters at most` } });
  }
  const suggest = r.data.suggest ?? before.suggest;
  db.prepare('UPDATE genres SET label = ?, suggest = ? WHERE id = ?').run(label, suggest ? 1 : 0, id);
  return getGenre(db, id, nowS);
}

export function adminGenreRoutes(app: FastifyInstance, d: { db: Db; now?: () => number }): void {
  const nowS = () => Math.floor((d.now ?? Date.now)() / 1000);
  app.get('/api/admin/genres', async () => ({ items: listGenres(d.db, nowS()) }));
  app.put<{ Params: { id: string } }>('/api/admin/genres/:id', async (req) => {
    if (!/^\d+$/.test(req.params.id)) throw new AppError('NOT_FOUND', { message: 'هذا التصنيف غير موجود.' });
    const g = updateGenre(d.db, Number(req.params.id), req.body, nowS());
    req.log.info({ admin: req.admin?.username, genre: g.id, label: g.label, suggest: g.suggest }, 'genre changed');
    return g;
  });
}
