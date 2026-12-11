// T137.2 — Decision ق-14 (contract 6.13; FR-1619): the picture of the NAS's folders, from /admin.
//
//   GET  /api/admin/nas-tree           the run going now, the last runs, each share (read whole when,
//                                      folders, files), the totals, why a run cannot start now
//   POST /api/admin/nas-tree/refresh   {} the whole picture -> 202 { runId }
//                                      { folder: "<path_key>" } that folder and what is under it -> 202
//                                      409 while a run, or another reader of the NAS, works (ق-14.11);
//                                      404 for a folder the picture does not hold
// Reads the database only; a run reads names on the NAS, never writes there.

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import { readTreeSettings, type NasTreeReader } from '../nas/tree.js';

export interface NasTreeDeps {
  db: Db;
  reader?: NasTreeReader;
}

const iso = (s: number | null) => (s === null ? null : new Date(s * 1000).toISOString());

export function nasTreeStatus(db: Db, reader?: NasTreeReader) {
  const running = reader?.running ?? null;
  const runs = (db.prepare('SELECT id, source, folder_key, status, started_at, finished_at, folders_read, unreadable, shares_done, message FROM nas_tree_runs ORDER BY id DESC LIMIT 10').all() as {
    id: number; source: string; folder_key: string | null; status: string; started_at: number; finished_at: number | null; folders_read: number; unreadable: number; shares_done: string | null; message: string | null;
  }[]).map((r) => ({
    id: r.id, source: r.source, folder: r.folder_key, status: r.status, startedAt: iso(r.started_at), finishedAt: iso(r.finished_at), foldersRead: r.folders_read, unreadable: r.unreadable,
    sharesDone: r.shares_done ? (JSON.parse(r.shares_done) as string[]) : [], message: r.message,
  }));
  const shares = (db.prepare(
    `SELECT t.share, s.completed_at, count(*) AS folders, sum(CASE WHEN t.status = 'unread' THEN 1 ELSE 0 END) AS unread,
            sum(CASE WHEN t.status = 'pending' THEN 1 ELSE 0 END) AS pending, (SELECT media_total FROM nas_tree r WHERE r.path_key = t.share) AS media
     FROM nas_tree t LEFT JOIN nas_tree_shares s ON s.share = t.share WHERE t.gone_at IS NULL GROUP BY t.share ORDER BY t.share`,
  ).all() as { share: string; completed_at: number | null; folders: number; unread: number; pending: number; media: number | null }[]).map((s) => ({
    share: s.share, completedAt: iso(s.completed_at), folders: s.folders, files: s.media ?? 0, unread: s.unread, notReadYet: s.pending,
  }));
  return {
    settings: readTreeSettings(db),
    running: running ? { runId: running.runId, source: running.source, folder: running.folderKey, startedAt: iso(running.startedAt), foldersRead: running.foldersRead } : null,
    runs,
    shares,
    totals: { folders: shares.reduce((a, s) => a + s.folders, 0), files: shares.reduce((a, s) => a + s.files, 0) },
    blockedBy: reader ? reader.whyNot() : 'صورة الـ NAS غير مفعّلة في هذا التشغيل.',
  };
}

export function adminNasTreeRoutes(app: FastifyInstance, d: NasTreeDeps): void {
  app.get('/api/admin/nas-tree', async () => nasTreeStatus(d.db, d.reader));
  app.post('/api/admin/nas-tree/refresh', async (req, reply) => {
    const body = z.object({ folder: z.string().min(1).max(2000).optional() }).strict().safeParse(req.body ?? {});
    if (!body.success) throw new AppError('VALIDATION', { details: Object.fromEntries(body.error.issues.map((i) => [i.path.join('.') || 'body', i.message])) });
    if (!d.reader) throw new AppError('CONFLICT', { message: 'صورة الـ NAS غير مفعّلة في هذا التشغيل.' });
    const folder = body.data.folder ?? null;
    if (folder !== null) {
      const row = d.db.prepare('SELECT status, gone_at FROM nas_tree WHERE path_key = ?').get(folder) as { status: string; gone_at: number | null } | undefined;
      if (!row || row.gone_at !== null) throw new AppError('NOT_FOUND', { message: 'هذا المجلد ليس في صورة الـ NAS.' });
      if (row.status === 'ignored') throw new AppError('CONFLICT', { message: 'هذا المجلد في قائمة المستثنيات، فلا يُقرأ.' });
    }
    const run = d.reader.start(folder === null ? 'admin' : 'folder', folder);
    if (!run) throw new AppError('CONFLICT', { message: d.reader.whyNot() ?? 'لا يمكن البدء الآن.' });
    void run.done;
    req.log.info({ admin: req.admin?.username, runId: run.runId, folder }, 'NAS picture asked');
    return reply.code(202).send({ runId: run.runId });
  });
}
