// Decision ق-02 — "مجلدات جديدة على الـ NAS" in /admin (contract 6.8; data-model.md "007_nas_watch").
//
//   GET  /api/admin/nas-folders        the folders no library holds (those still there), the last
//                                      look, what is watched and what is left out by name
//   POST /api/admin/nas-folders/scan   "فحص المجلدات الجديدة الآن" -> 202 { scanId }; 409 while one runs
//   PUT  /api/admin/nas-folders/{id}   { status: "ignored" | "new" }: "تجاهل", or back to an alert
//
//
// Decision ق-05 (it replaces the owner's decision ق-02 (5), "no linking from the panel"):
//   POST /api/admin/nas-folders/{id}/link   { library? } -> 202 { opId }: the folder is added to a
//                                           library that exists, that library is scanned and synced
//   POST /api/admin/nas-folders/sync        { sectionId? } -> 202 { opId }: one library, or all
//   GET  /api/admin/nas-folders/ops/{id}    one operation, with its proof once it ended
//   GET  /api/admin/nas-folders/browse      ?sectionId=&path=: the folders of a library to pick from (ق-05.14)
//   POST /api/admin/nas-folders/sync-folder { sectionId, path } -> 202 { opId }: that folder alone
// The work and its guards are nas/ops.ts. Creating a library stays with the guarded script.
//
// The count of folders that wait ('new', still there) goes in GET /api/admin/me (alerts.newFolders).

import { readFileSync, statSync } from 'node:fs';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import { readAdded, type AddedEntry } from '../libraries/added.js';
import { linkTarget, type NasOps } from '../nas/ops.js';
import { readName, readWatchSettings, type FolderStatus, type NasWatcher } from '../nas/watch.js';

// ------------------------------------------------------------------ what to do with a folder
export type Hint =
  /** A batch of the plan takes every folder beside it: run it. */
  | { kind: 'batch'; batch: number; library: string; command: string }
  /** The plan leaves this folder out by name. */
  | { kind: 'excepted'; batch: number; library: string }
  /** A folder added from the panel (data\libraries-added.json) takes it: its library is decided (ق-05.13). */
  | { kind: 'added'; library: string }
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

/** Batch number of what the panel added: no batch of the plan. */
export const ADDED_BATCH = 0;
/** The panel's own additions (libraries/added.ts) as entries of the plan. */
export function addedEntries(added: readonly AddedEntry[]): PlanEntry[] {
  return added.map((a) => ({ library: a.library, batch: ADDED_BATCH, each: a.each, segs: a.path.split('/').filter(Boolean).map(readName), except: [] }));
}

const sameSegs = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);
export const batchCommand = (batch: number): string => `node deploy\\verify\\jf-libraries.mjs --batch=${batch}`;

/** What the plan says about a folder ("share/a/b" as nas_folders.path_key keeps it). */
export function hintFor(entries: readonly PlanEntry[], pathKey: string, siblingLibrary: string | null): Hint {
  const segs = pathKey.split('/').map(readName);
  for (const e of entries) {
    const named = (): Hint => (e.batch === ADDED_BATCH ? { kind: 'added', library: e.library } : { kind: 'batch', batch: e.batch, library: e.library, command: batchCommand(e.batch) });
    if (sameSegs(e.segs, segs)) return named();
    if (e.each && segs.length === e.segs.length + 1 && sameSegs(e.segs, segs.slice(0, -1))) {
      return e.except.includes(segs[segs.length - 1] as string) ? { kind: 'excepted', batch: e.batch, library: e.library } : named();
    }
  }
  return siblingLibrary ? { kind: 'library', library: siblingLibrary } : { kind: 'plan' };
}

/**
 * Reads the plan file again only when it changed. A missing or broken file is an empty plan.
 * addedFile: what the panel added (ق-05.13), read with it; the plan's own batches come first.
 */
export function planReader(file: string | null, addedFile: string | null = null): () => PlanEntry[] {
  let at = -1;
  let entries: PlanEntry[] = [];
  let addedAt = -1;
  let added: PlanEntry[] = [];
  let all: PlanEntry[] = [];
  const mtime = (f: string): number => {
    try {
      return statSync(f).mtimeMs;
    } catch {
      return -2; // not there
    }
  };
  return () => {
    let changed = false;
    if (file) {
      const m = mtime(file);
      if (m !== at) {
        try {
          entries = m === -2 ? [] : planEntries(JSON.parse(readFileSync(file, 'utf8')));
        } catch {
          entries = [];
        }
        at = m;
        changed = true;
      }
    }
    if (addedFile) {
      const m = mtime(addedFile);
      if (m !== addedAt) {
        try {
          added = m === -2 ? [] : addedEntries(readAdded(addedFile));
        } catch {
          added = [];
        }
        addedAt = m;
        changed = true;
      }
    }
    if (changed) all = [...entries, ...added];
    return all;
  };
}

// ------------------------------------------------------------------ routes
export interface NasFoldersDeps {
  db: Db;
  watcher: NasWatcher;
  /** deploy\verify\libraries-plan.json on the server; null: no plan to read. */
  planFile?: string | null;
  /** data\libraries-added.json: what the panel added to the plan (ق-05.13). */
  addedFile?: string | null;
  /** Decision ق-05: "ربط ومزامنة" and "مزامنة مكتبة". Without it the page only reads and decides. */
  ops?: NasOps;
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
/** The last operations shown on the page (ق-05). */
export const RECENT_OPS = 8;
/** Folders in one answer; the alerts come first, so none of them is ever cut off. */
export const MAX_FOLDERS = 1000;

/** Folders that wait for the owner: new, and still there (GET /api/admin/me). */
export function newFolderCount(db: Db): number {
  return Number((db.prepare("SELECT count(*) AS n FROM nas_folders WHERE status = 'new' AND gone_at IS NULL").get() as { n: number }).n);
}

export function adminNasFolderRoutes(app: FastifyInstance, d: NasFoldersDeps): void {
  const now = d.now ?? Date.now;
  const plan = planReader(d.planFile ?? null, d.addedFile ?? null);
  const linkOf = (hint: Hint, status: FolderStatus, pathKey: string) => {
    if (!d.ops) return null;
    if (status === 'ignored') return { library: null, choose: false, near: [], refused: 'متجاهَل: ألغِ التجاهل أولاً.' };
    const t = linkTarget(hint, pathKey);
    return { library: t.library, choose: t.library === null && t.refused === null, near: t.near, refused: t.refused };
  };
  const shape = (r: FolderRow) => {
    const hint = hintFor(plan(), r.path_key, r.sibling_library);
    return { ...shapeRow(r, hint), link: linkOf(hint, r.status, r.path_key) };
  };
  const shapeRow = (r: FolderRow, hint: Hint) => ({
    id: Number(r.id),
    name: r.name,
    path: r.path,
    share: r.share,
    status: r.status,
    origin: r.origin,
    mediaFiles: Number(r.media_files),
    countedAll: Number(r.counted_all) === 1,
    siblingLibrary: r.sibling_library,
    hint,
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
      // ق-05: null when the backend runs without the operations (tests of other routes)
      linking: d.ops
        ? {
            libraries: d.ops.sections().map((x) => ({ sectionId: Number(x.id), name: x.jf_name, kind: x.kind })),
            running: d.ops.running === null ? null : d.ops.view(d.ops.running),
            recent: d.ops.recent(RECENT_OPS).filter((o) => o.status !== 'running'),
          }
        : null,
    };
  });

  // ---------------------------------------------------------------- ق-05
  const ops = (): NasOps => {
    if (!d.ops) throw new AppError('CONFLICT', { message: 'الربط من اللوحة غير مفعّل في هذا التشغيل.' });
    return d.ops;
  };
  const linkBody = z.object({ library: z.string().trim().min(1).max(200).optional() }).strict();
  app.post<{ Params: { id: string } }>('/api/admin/nas-folders/:id/link', async (req, reply) => {
    if (!/^\d{1,15}$/.test(req.params.id)) throw new AppError('NOT_FOUND', { message: 'لم نجد هذا المجلد.' });
    const b = linkBody.safeParse(req.body ?? {});
    if (!b.success) throw new AppError('VALIDATION', { details: { library: 'a library name' } });
    const r = await ops().link(Number(req.params.id), b.data.library, req.admin?.username ?? null);
    return reply.code(202).send(r);
  });

  const syncBody = z.object({ sectionId: z.number().int().positive().nullable().optional() }).strict();
  app.post('/api/admin/nas-folders/sync', async (req, reply) => {
    const b = syncBody.safeParse(req.body ?? {});
    if (!b.success) throw new AppError('VALIDATION', { details: { sectionId: 'a section id, or nothing for every library' } });
    const r = await ops().sync(b.data.sectionId ?? null, req.admin?.username ?? null);
    return reply.code(202).send(r);
  });

  // ق-05.14: one folder inside a library, without scanning the library
  const browseQuery = z.object({ sectionId: z.coerce.number().int().positive(), path: z.string().min(1).max(1000).optional() }).strict();
  app.get('/api/admin/nas-folders/browse', async (req) => {
    const q = browseQuery.safeParse(req.query ?? {});
    if (!q.success) throw new AppError('VALIDATION', { details: { sectionId: 'a section id', path: 'a folder inside the library, or nothing' } });
    return ops().browse(q.data.sectionId, q.data.path ?? null);
  });
  const folderBody = z.object({ sectionId: z.number().int().positive(), path: z.string().trim().min(1).max(1000) }).strict();
  app.post('/api/admin/nas-folders/sync-folder', async (req, reply) => {
    const b = folderBody.safeParse(req.body ?? {});
    if (!b.success) throw new AppError('VALIDATION', { message: 'اختر المكتبة والمجلد.', details: { sectionId: 'a section id', path: 'a folder inside the library' } });
    const r = await ops().syncFolder(b.data.sectionId, b.data.path, req.admin?.username ?? null);
    return reply.code(202).send(r);
  });

  app.get<{ Params: { id: string } }>('/api/admin/nas-folders/ops/:id', async (req) => {
    const v = /^\d{1,15}$/.test(req.params.id) ? ops().view(Number(req.params.id)) : null;
    if (!v) throw new AppError('NOT_FOUND', { message: 'لا توجد عملية بهذا الرقم.' });
    return v;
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
