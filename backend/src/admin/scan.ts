// T073 — "تحديث المكتبة الآن" (FR-1603; contract 6.3; data-model.md "sync_runs").
//
//   POST /api/admin/scan   {} for every library, { sectionId } for one -> 202 { runId }
//        Jellyfin looks for new and removed files (admin key), then the catalogue is synced:
//        a full sync after a scan of everything, a section sync after a scan of one library.
//   POST /api/admin/sync   { full } -> 202 { runId }: the catalogue only, no file scan.
//   GET  /api/admin/scan   what runs now with its progress, the last times, the last 20 runs.
//
// Progress of the scan:
//   every library: Jellyfin's "Scan media library" task (GET /ScheduledTasks, RefreshLibrary),
//     the way deploy/verify/jf-libraries.mjs follows it on the server;
//   one library:  GET /Library/VirtualFolders, RefreshStatus/RefreshProgress of that library
//     (no task runs for it). A refresh that is already over at the first look counts as done.
// The scan is Jellyfin's own work: if the backend stops, Jellyfin goes on; the run is then marked
// interrupted at the next start (CatalogSync.recoverInterrupted). If Jellyfin stops answering for
// more than 10 minutes, or comes back with the task stopped, the run fails and nothing is synced:
// the owner may sync by hand ("مزامنة الفهرس").
// Nothing here writes to the NAS: Jellyfin only reads the folders (library options, T013/T063).

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import type { JellyfinClient } from '../jellyfin/client.js';
import type { CatalogSync, RunKind } from '../jellyfin/sync.js';

export type ScanSource = Pick<JellyfinClient, 'hasAdminKey' | 'refreshLibrary' | 'refreshItem' | 'libraryScanTask' | 'virtualFolders'>;
export type SyncRunner = Pick<CatalogSync, 'start' | 'running'>;

export interface ScannerOptions {
  db: Db;
  jf: ScanSource;
  sync: SyncRunner;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: { info: (s: string) => void; warn: (s: string) => void };
  /** Between two looks at Jellyfin. */
  pollMs?: number;
  /** A one-library refresh not seen running after this long is taken as already over. */
  graceMs?: number;
  /** Jellyfin not answering this long: the run fails. */
  downMs?: number;
  /** The whole scan: after this the run fails (Jellyfin may go on). */
  maxMs?: number;
  /** Waiting for a sync already running before starting ours. */
  syncWaitMs?: number;
}

export interface ScanState {
  runId: number;
  sectionId: number | null;
  phase: 'scan' | 'sync';
  progress: number;
  startedAt: number;
  /** The sync run that follows, once started. */
  syncRunId: number | null;
}

const realSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class LibraryScanner {
  private readonly o: Required<Omit<ScannerOptions, 'log'>> & { log: NonNullable<ScannerOptions['log']> };
  private state: ScanState | null = null;
  /** The background work of the current scan (the tests wait for it). */
  done: Promise<void> = Promise.resolve();

  constructor(o: ScannerOptions) {
    this.o = {
      now: Date.now,
      sleep: realSleep,
      log: { info: () => undefined, warn: () => undefined },
      pollMs: 3000,
      graceMs: 15_000,
      downMs: 10 * 60_000,
      maxMs: 12 * 3600_000,
      syncWaitMs: 30 * 60_000,
      ...o,
    };
  }

  get current(): ScanState | null {
    return this.state ? { ...this.state } : null;
  }

  private nowS(): number {
    return Math.floor(this.o.now() / 1000);
  }

  /** Starts a scan of every library (null) or of one section; answers once Jellyfin has accepted it. */
  async start(sectionId: number | null): Promise<{ runId: number }> {
    const { db, jf } = this.o;
    if (this.state) throw new AppError('CONFLICT', { message: 'تحديث المكتبة جارٍ الآن، انتظر انتهاءه.' });
    if (!jf.hasAdminKey) throw new AppError('JELLYFIN_DOWN', { message: 'مفتاح Jellyfin الإداري غير مضبوط في .env، فلا يمكن طلب الفحص.' });
    let jfId: string | null = null;
    if (sectionId !== null) {
      const s = db.prepare('SELECT jf_id, status FROM sections WHERE id = ?').get(sectionId) as { jf_id: string; status: string } | undefined;
      if (!s) throw new AppError('NOT_FOUND', { message: 'لا يوجد قسم بهذا الرقم.' });
      if (s.status === 'gone') throw new AppError('CONFLICT', { message: 'هذه المكتبة لم تعد في Jellyfin.' });
      jfId = s.jf_id;
    }
    // Hold the place before the first await: two clicks never start two scans.
    const startedMs = this.o.now();
    this.state = { runId: 0, sectionId, phase: 'scan', progress: 0, startedAt: Math.floor(startedMs / 1000), syncRunId: null };
    try {
      const task = await jf.libraryScanTask();
      if (task?.State === 'Running' || task?.State === 'Cancelling') {
        throw new AppError('CONFLICT', { message: `Jellyfin يفحص المكتبات الآن (${Math.floor(task.CurrentProgressPercentage ?? 0)}%)، بدأه غير هذه اللوحة. انتظر انتهاءه.` });
      }
      if (jfId) await jf.refreshItem(jfId);
      else await jf.refreshLibrary();
    } catch (e) {
      this.state = null;
      if (e instanceof AppError) throw e;
      throw new AppError('JELLYFIN_DOWN', { cause: e });
    }
    const runId = Number(
      (db.prepare("INSERT INTO sync_runs (kind, section_id, source, started_at, progress) VALUES ('jf_scan', ?, 'admin', ?, 0) RETURNING id").get(sectionId, this.state.startedAt) as { id: number }).id,
    );
    this.state.runId = runId;
    this.o.log.info(`library scan #${runId} started (${sectionId === null ? 'every library' : `section ${sectionId}`})`);
    this.done = this.follow(runId, jfId, startedMs).catch((e: unknown) => {
      this.o.log.warn(`library scan #${runId}: ${e instanceof Error ? e.message : String(e)}`);
      this.state = null;
    });
    return { runId };
  }

  private setProgress(runId: number, p: number): void {
    const v = Math.max(0, Math.min(100, Math.round(p * 10) / 10));
    if (this.state && this.state.runId === runId) this.state.progress = v;
    this.o.db.prepare("UPDATE sync_runs SET progress = ? WHERE id = ? AND status = 'running'").run(v, runId);
  }

  private finish(runId: number, status: 'ok' | 'failed', message: string | null): void {
    this.o.db.prepare("UPDATE sync_runs SET status = ?, finished_at = ?, progress = CASE WHEN ? = 'ok' THEN 100 ELSE progress END, message = ? WHERE id = ? AND status = 'running'").run(status, this.nowS(), status, message, runId);
    (status === 'ok' ? this.o.log.info : this.o.log.warn)(`library scan #${runId} ${status}${message ? `: ${message}` : ''}`);
  }

  /** Follows the scan to its end, then starts the sync. */
  private async follow(runId: number, jfId: string | null, startedMs: number): Promise<void> {
    const o = this.o;
    let seenRunning = false;
    let downSince: number | null = null;
    let lastProblem = '';
    const result = await (async (): Promise<{ ok: true } | { ok: false; why: string }> => {
      for (;;) {
        await o.sleep(o.pollMs);
        const now = o.now();
        if (now - startedMs > o.maxMs) return { ok: false, why: `still running after ${Math.round(o.maxMs / 3600_000)} hours; Jellyfin goes on, sync by hand when it ends` };
        try {
          if (jfId === null) {
            const t = await o.jf.libraryScanTask();
            if (!t) return { ok: false, why: 'Jellyfin has no "Scan media library" task' };
            downSince = null;
            if (t.State === 'Running' || t.State === 'Cancelling') {
              seenRunning = true;
              this.setProgress(runId, t.CurrentProgressPercentage ?? 0);
              continue;
            }
            const ended = Date.parse(t.LastExecutionResult?.EndTimeUtc ?? '') || 0;
            if (ended >= startedMs - 2000) {
              const st = t.LastExecutionResult?.Status ?? 'Completed';
              return st === 'Completed' ? { ok: true } : { ok: false, why: `Jellyfin ended the scan as "${st}"${t.LastExecutionResult?.ErrorMessage ? `: ${t.LastExecutionResult.ErrorMessage}` : ''}` };
            }
            if (seenRunning) return { ok: false, why: 'the scan stopped without finishing (Jellyfin restarted?)' };
            if (now - startedMs > o.graceMs) return { ok: false, why: 'Jellyfin did not start the scan' };
          } else {
            const f = (await o.jf.virtualFolders()).find((v) => (v.ItemId ?? '').replace(/-/g, '').toLowerCase() === jfId);
            downSince = null;
            if (!f) return { ok: false, why: 'this library is not in Jellyfin any more' };
            if (f.RefreshStatus === 'Active') {
              seenRunning = true;
              this.setProgress(runId, f.RefreshProgress ?? 0);
              continue;
            }
            if (seenRunning || now - startedMs > o.graceMs) return { ok: true };
          }
        } catch (e) {
          lastProblem = e instanceof Error ? e.message : String(e);
          downSince ??= now;
          if (now - downSince > o.downMs) return { ok: false, why: `Jellyfin did not answer for ${Math.round(o.downMs / 60_000)} minutes (${lastProblem})` };
        }
      }
    })();

    if (!result.ok) {
      this.finish(runId, 'failed', result.why.slice(0, 1000));
      this.state = null;
      return;
    }
    this.finish(runId, 'ok', null);

    // The catalogue: wait for a sync that is already going, then ours.
    const sectionId = this.state?.sectionId ?? null;
    if (this.state) this.state.phase = 'sync';
    const kind: RunKind = sectionId === null ? 'full' : 'section';
    const waitFrom = o.now();
    for (;;) {
      const run = o.sync.start(kind, { source: 'admin', ...(sectionId !== null ? { sectionId } : {}) });
      if (run) {
        if (this.state) this.state.syncRunId = run.runId;
        await run.done;
        break;
      }
      if (o.now() - waitFrom > o.syncWaitMs) {
        o.log.warn(`library scan #${runId}: another catalogue sync kept running; ours was not started`);
        break;
      }
      await o.sleep(o.pollMs);
    }
    this.state = null;
  }
}

// ------------------------------------------------------------------ routes

export interface ScanDeps {
  db: Db;
  scanner: LibraryScanner;
  sync: SyncRunner;
}

interface RunRow {
  id: number;
  kind: string;
  section_id: number | null;
  section: string | null;
  source: string;
  started_at: number;
  finished_at: number | null;
  status: string;
  progress: number | null;
  items_seen: number;
  items_changed: number;
  items_removed: number;
  message: string | null;
}
const iso = (s: number | null) => (s === null ? null : new Date(Number(s) * 1000).toISOString());

export function adminScanRoutes(app: FastifyInstance, d: ScanDeps): void {
  const scanBody = z.object({ sectionId: z.number().int().positive().optional() }).strict();
  const syncBody = z.object({ full: z.boolean().optional() }).strict();
  const lastOf = (where: string) =>
    (d.db.prepare(`SELECT max(finished_at) AS t FROM sync_runs WHERE ${where} AND status IN ('ok', 'partial')`).get() as { t: number | null }).t;

  app.post('/api/admin/scan', async (req, reply) => {
    const b = scanBody.safeParse(req.body ?? {});
    if (!b.success) throw new AppError('VALIDATION', { details: { sectionId: 'a section number, or nothing for every library' } });
    const r = await d.scanner.start(b.data.sectionId ?? null);
    req.log.info({ admin: req.admin?.username, runId: r.runId, sectionId: b.data.sectionId ?? null }, 'library scan asked');
    return reply.code(202).send(r);
  });

  app.post('/api/admin/sync', async (req, reply) => {
    const b = syncBody.safeParse(req.body ?? {});
    if (!b.success) throw new AppError('VALIDATION', { details: { full: 'true or false' } });
    const run = d.sync.start(b.data.full ? 'full' : 'incremental', { source: 'admin' });
    if (!run) throw new AppError('CONFLICT', { message: 'مزامنة الفهرس جارية الآن، انتظر انتهاءها.' });
    void run.done;
    req.log.info({ admin: req.admin?.username, runId: run.runId, kind: run.kind }, 'catalogue sync asked');
    return reply.code(202).send({ runId: run.runId });
  });

  app.get('/api/admin/scan', async () => {
    const s = d.scanner.current;
    const syncing = d.sync.running;
    let running: { runId: number; kind: string; phase: 'scan' | 'sync'; sectionId: number | null; progress: number; startedAt: string } | null = null;
    if (s && s.phase === 'scan') running = { runId: s.runId, kind: 'jf_scan', phase: 'scan', sectionId: s.sectionId, progress: s.progress, startedAt: iso(s.startedAt) as string };
    else if (syncing) {
      const row = d.db.prepare('SELECT section_id, progress, started_at FROM sync_runs WHERE id = ?').get(syncing.runId) as { section_id: number | null; progress: number | null; started_at: number } | undefined;
      running = { runId: syncing.runId, kind: syncing.kind, phase: 'sync', sectionId: row?.section_id ?? null, progress: Number(row?.progress ?? 0), startedAt: iso(row?.started_at ?? null) as string };
    } else if (s) {
      // between the end of the scan and the start of its sync (waiting for another sync)
      running = { runId: s.runId, kind: 'jf_scan', phase: 'sync', sectionId: s.sectionId, progress: 100, startedAt: iso(s.startedAt) as string };
    }
    const lastRun = d.db.prepare("SELECT status, message FROM sync_runs WHERE status <> 'running' ORDER BY id DESC LIMIT 1").get() as { status: string; message: string | null } | undefined;
    const runs = d.db
      .prepare(
        `SELECT r.id, r.kind, r.section_id, coalesce(s.display_name, s.jf_name) AS section, r.source, r.started_at, r.finished_at, r.status, r.progress,
                r.items_seen, r.items_changed, r.items_removed, r.message
         FROM sync_runs r LEFT JOIN sections s ON s.id = r.section_id ORDER BY r.id DESC LIMIT 20`,
      )
      .all() as unknown as RunRow[];
    return {
      running,
      last: {
        scanAt: iso(lastOf("kind = 'jf_scan'")),
        syncAt: iso(lastOf("kind IN ('full', 'incremental', 'section')")),
        fullSyncAt: iso(lastOf("kind = 'full'")),
        status: lastRun?.status ?? null,
        message: lastRun?.message ?? null,
      },
      runs: runs.map((r) => ({
        runId: Number(r.id),
        kind: r.kind,
        sectionId: r.section_id === null ? null : Number(r.section_id),
        section: r.section,
        source: r.source,
        startedAt: iso(r.started_at),
        finishedAt: iso(r.finished_at),
        status: r.status,
        progress: r.progress,
        seen: Number(r.items_seen),
        changed: Number(r.items_changed),
        removed: Number(r.items_removed),
        message: r.message,
      })),
    };
  });
}
