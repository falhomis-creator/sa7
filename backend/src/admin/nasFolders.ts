// Decision ق-02 — "مجلدات جديدة على الـ NAS" in /admin (contract 6.8; data-model.md "007_nas_watch").
//
//   GET  /api/admin/nas-folders        the folders no library holds (those still there), the last
//                                      look, what is watched and what is left out by name
//   POST /api/admin/nas-folders/scan   "فحص المجلدات الجديدة الآن" -> 202 { scanId }; 409 while one runs
//   PUT  /api/admin/nas-folders/{id}   { status: "ignored" | "new" }: "تجاهل", or back to an alert
//
// The count of folders that wait ('new', still there) goes in GET /api/admin/me (alerts.newFolders).
// Linking a folder to its library is not done here (the owner's decision 5): the page says which
// batch of deploy\verify\libraries-plan.json takes it, and the guarded script does the rest.

import { readFileSync, statSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import { readName, readWatchSettings, type FolderStatus, type NasWatcher } from '../nas/watch.js';

// ------------------------------------------------------------------ what to do with a folder
export type Hint =
  /** A batch of the plan takes every folder beside it: run it. */
  | { kind: 'batch'; batch: number; library: string; command: string }
  /** The plan leaves this folder out by name. */
  | { kind: 'excepted'; batch: number; library: string }
  /** Folders beside it are in this library, but no batch takes it by itself. */
  | { kind: 'library'; library: string }
  /** Nothing near it is in a library: a new batch. */
  | { kind: 'plan' };

interface PlanEntry {
  library: string;
  batch: number;
  each: boolean;
  segs: string[];
  except: string[];
}

/** The plan's paths as readable segments, the highest batch first. Anything unexpected is passed over. */
export function planEntries(plan: unknown): PlanEntry[] {
  const out: PlanEntry[] = [];
  const batches = (plan as { batches?: unknown } | null)?.batches;
  if (!batches || typeof batches !== 'object') return out;
  for (const [n, libs] of Object.entries(batches as Record<string, unknown>)) {
    const batch = Number(n);
    if (!Number.isInteger(batch) || !Array.isArray(libs)) continue;
    for (const lib of libs as { name?: unknown; paths?: unknown }[]) {
      if (typeof lib?.name !== 'string' || !Array.isArray(lib.paths)) continue;
      for (const p of lib.paths as unknown[]) {
        const each = typeof p !== 'string';
        const text = each ? (p as { each?: unknown } | null)?.each : p;
        if (typeof text !== 'string') continue;
        const except = each ? (p as { except?: unknown }).except : [];
        out.push({
          library: lib.name,
          batch,
          each,
          segs: text.split('/').filter(Boolean).map(readName),
          except: Array.isArray(except) ? except.filter((x): x is string => typeof x === 'string').map(readName) : [],
        });
      }
    }
  }
  return out.sort((a, b) => b.batch - a.batch);
}

const sameSegs = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
export const batchCommand = (batch: number): string => `node deploy\\verify\\jf-libraries.mjs --batch=${batch}`;

/** What the plan says about a folder ("share/a/b" as nas_folders.path_key keeps it). */
export function hintFor(entries: readonly PlanEntry[], pathKey: string, siblingLibrary: string | null): Hint {
  const segs = pathKey.split('/').map(readName);
  for (const e of entries) {
    if (sameSegs(e.segs, segs)) return { kind: 'batch', batch: e.batch, library: e.library, command: batchCommand(e.batch) };
    if (e.each && segs.length === e.segs.length + 1 && sameSegs(e.segs, segs.slice(0, -1))) {
      return e.except.includes(segs[segs.length - 1] as string)
        ? { kind: 'excepted', batch: e.batch, library: e.library }
        : { kind: 'batch', batch: e.batch, library: e.library, command: batchCommand(e.batch) };
    }
  }
  return siblingLibrary ? { kind: 'library', library: siblingLibrary } : { kind: 'plan' };
}

/** Reads the plan file again only when it changed. A missing or broken file is an empty plan. */
export function planReader(file: string | null): () => PlanEntry[] {
  let at = -1;
  let entries: PlanEntry[] = [];
  return () => {
    if (!file) return entries;
    try {
      const m = statSync(file).mtimeMs;
      if (m !== at) {
        entries = planEntries(JSON.parse(readFileSync(file, 'utf8')));
        at = m;
      }
    } catch {
      entries = [];
      at = -1;
    }
    return entries;
  };
}

// ------------------------------------------------------------------ routes
export interface NasFoldersDeps {
  db: Db;
  watcher: NasWatcher;
  /** deploy\verify\libraries-plan.json on the server; null: no plan to read. */
  planFile?: string | null;
  now?: () => number;
}

interface FolderRow {
  id: number;
  path_key: string;
  path: string;
  name: string;
  share: string;
  status: FolderStatus;
  origin: string;
  media_files: number;
  counted_all: number;
  sibling_library: string | null;
  first_seen_at: number;
  last_seen_at: number;
  decided_at: number | null;
  decided_by: string | null;
}
const iso = (s: number | null) => (s === null ? null : new Date(Number(s) * 1000).toISOString());
/** Folders in one answer; the alerts come first, so none of them is ever cut off. */
export const MAX_FOLDERS = 1000;

/** Folders that wait for the owner: new, and still there (GET /api/admin/me). */
export function newFolderCount(db: Db): number {
  return Number((db.prepare("SELECT count(*) AS n FROM nas_folders WHERE status = 'new' AND gone_at IS NULL").get() as { n: number }).n);
}

export function adminNasFolderRoutes(app: FastifyInstance, d: NasFoldersDeps): void {
  const now = d.now ?? Date.now;
  const plan = planReader(d.planFile ?? null);
  const shape = (r: FolderRow) => ({
    id: Number(r.id),
    name: r.name,
    path: r.path,
    share: r.share,
    status: r.status,
    origin: r.origin,
    mediaFiles: Number(r.media_files),
    countedAll: Number(r.counted_all) === 1,
    siblingLibrary: r.sibling_library,
    hint: hintFor(plan(), r.path_key, r.sibling_library),
    firstSeenAt: iso(r.first_seen_at),
    lastSeenAt: iso(r.last_seen_at),
    decidedAt: iso(r.decided_at),
    decidedBy: r.decided_by,
  });
  const COLUMNS = 'id, path_key, path, name, share, status, origin, media_files, counted_all, sibling_library, first_seen_at, last_seen_at, decided_at, decided_by';

  app.get('/api/admin/nas-folders', async () => {
    const s = readWatchSettings(d.db);
    const rows = d.db
      .prepare(
        `SELECT ${COLUMNS} FROM nas_folders WHERE gone_at IS NULL
         ORDER BY CASE status WHEN 'new' THEN 0 WHEN 'known' THEN 1 ELSE 2 END, first_seen_at DESC, path_key LIMIT ?`,
      )
      .all(MAX_FOLDERS) as unknown as FolderRow[];
    const counts = { new: 0, known: 0, ignored: 0 };
    for (const c of d.db.prepare('SELECT status, count(*) AS n FROM nas_folders WHERE gone_at IS NULL GROUP BY status').all() as { status: FolderStatus; n: number }[]) counts[c.status] = Number(c.n);
    const last = d.db.prepare("SELECT id, source, started_at, finished_at, status, folders_read, found_new, message FROM nas_scans WHERE status <> 'running' ORDER BY id DESC LIMIT 1").get() as
      | { id: number; source: string; started_at: number; finished_at: number | null; status: string; folders_read: number; found_new: number; message: string | null }
      | undefined;
    const running = d.watcher.running;
    return {
      enabled: s.enabled,
      shares: s.shares,
      ignore: s.ignore,
      running: running ? { scanId: running.scanId, startedAt: iso(running.startedAt) } : null,
      last: last
        ? { scanId: Number(last.id), source: last.source, startedAt: iso(last.started_at), finishedAt: iso(last.finished_at), status: last.status, foldersRead: Number(last.folders_read), foundNew: Number(last.found_new), message: last.message }
        : null,
      counts,
      folders: rows.map(shape),
    };
  });

  app.post('/api/admin/nas-folders/scan', async (req, reply) => {
    const body = z.object({}).strict().safeParse(req.body ?? {});
    if (!body.success) throw new AppError('VALIDATION', { details: { body: 'nothing' } });
    const run = d.watcher.start('admin');
    if (!run) throw new AppError('CONFLICT', { message: 'فحص المجلدات جارٍ الآن، انتظر انتهاءه.' });
    void run.done;
    req.log.info({ admin: req.admin?.username, scanId: run.scanId }, 'NAS folders look asked');
    return reply.code(202).send({ scanId: run.scanId });
  });

  const putBody = z.object({ status: z.enum(['ignored', 'new']) }).strict();
  app.put<{ Params: { id: string } }>('/api/admin/nas-folders/:id', async (req) => {
    if (!/^\d{1,15}$/.test(req.params.id)) throw new AppError('NOT_FOUND', { message: 'لم نجد هذا المجلد.' });
    const b = putBody.safeParse(req.body ?? {});
    if (!b.success) throw new AppError('VALIDATION', { details: { status: 'ignored or new' } });
    const id = Number(req.params.id);
    const r = d.db
      .prepare('UPDATE nas_folders SET status = ?, decided_at = ?, decided_by = ? WHERE id = ? AND gone_at IS NULL')
      .run(b.data.status, Math.floor(now() / 1000), req.admin?.username ?? null, id);
    if (Number(r.changes) === 0) throw new AppError('NOT_FOUND', { message: 'لم نجد هذا المجلد.' });
    const row = d.db.prepare(`SELECT ${COLUMNS} FROM nas_folders WHERE id = ?`).get(id) as unknown as FolderRow;
    req.log.info({ admin: req.admin?.username, folder: row.path, status: row.status }, 'NAS folder decided');
    return shape(row);
  });
}
