// T073 — "تحديث المكتبة الآن" (FR-1603; contract 6.3): the Jellyfin scan followed to its end, then
// the catalogue sync; the progress the panel shows; conflicts; Jellyfin stopping mid-scan.

import type { LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { LibraryScanner, type ScanSource, type SyncRunner } from '../../src/admin/scan.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { JellyfinError } from '../../src/jellyfin/client.js';
import type { RunKind, RunSummary } from '../../src/jellyfin/sync.js';
import type { TaskInfo, VirtualFolderInfo } from '../../src/jellyfin/types.js';

const T0 = Date.parse('2026-12-02T08:00:00Z');
const PW = 'كلمة-سر-طويلة 2026';
const POLL = 3000;
const SEC = (n: number) => `${n.toString(16).padStart(32, '0')}`;

// ------------------------------------------------------------------ fakes
let clock = T0;
const sleeps: (() => void)[] = [];
const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r));
};
/** Lets the scanner's next wait end (the clock moves by one poll). */
async function step(n = 1): Promise<void> {
  for (let i = 0; i < n; i++) {
    await flush();
    const r = sleeps.shift();
    if (!r) throw new Error('the scanner is not waiting');
    clock += POLL;
    r();
    await flush();
  }
}

/** Jellyfin: the task and the libraries answer from scripts; each look takes the next entry. */
class FakeJf implements ScanSource {
  hasAdminKey = true;
  calls: string[] = [];
  tasks: (Partial<TaskInfo> | Error)[] = [];
  lastTask: Partial<TaskInfo> = { State: 'Idle', LastExecutionResult: { EndTimeUtc: '2026-12-01T00:00:00Z', Status: 'Completed' } };
  folders: (VirtualFolderInfo[] | Error)[] = [];
  refreshFails: Error | null = null;
  async refreshLibrary() {
    this.calls.push('refreshLibrary');
    if (this.refreshFails) throw this.refreshFails;
  }
  async refreshItem(id: string) {
    this.calls.push(`refreshItem ${id}`);
    if (this.refreshFails) throw this.refreshFails;
  }
  async libraryScanTask() {
    await new Promise((r) => setImmediate(r)); // a real round trip: two clicks really overlap
    const t = this.tasks.length ? this.tasks.shift() : this.lastTask;
    if (t instanceof Error) throw t;
    this.lastTask = t as Partial<TaskInfo>;
    return { Key: 'RefreshLibrary', ...t } as TaskInfo;
  }
  async virtualFolders() {
    const f = this.folders.length > 1 ? this.folders.shift() : this.folders[0];
    if (f instanceof Error) throw f;
    return f ?? [];
  }
}
const ended = (msAfterT0: number, Status = 'Completed', ErrorMessage: string | null = null): Partial<TaskInfo> => ({
  State: 'Idle',
  LastExecutionResult: { EndTimeUtc: new Date(T0 + msAfterT0).toISOString(), Status, ErrorMessage },
});

/** The catalogue sync: records what was started; a run ends when the test says. */
class FakeSync implements SyncRunner {
  started: { kind: RunKind; source: string; sectionId?: number | undefined; runId: number }[] = [];
  private cur: { runId: number; kind: RunKind; end: () => void } | null = null;
  private readonly db: Db;
  constructor(db: Db) {
    this.db = db;
  }
  get running() {
    return this.cur ? { runId: this.cur.runId, kind: this.cur.kind } : null;
  }
  start(kind: RunKind, o: { source: 'boot' | 'timer' | 'nightly' | 'admin'; sectionId?: number }) {
    if (this.cur) return null;
    const runId = Number((this.db.prepare("INSERT INTO sync_runs (kind, section_id, source, started_at, progress) VALUES (?, ?, ?, ?, 40) RETURNING id").get(kind, o.sectionId ?? null, o.source, Math.floor(clock / 1000)) as { id: number }).id);
    this.started.push({ kind, source: o.source, sectionId: o.sectionId, runId });
    let end: () => void = () => undefined;
    const done = new Promise<RunSummary>((r) => {
      end = () => {
        this.db.prepare("UPDATE sync_runs SET status = 'ok', finished_at = ?, progress = 100, items_seen = 7 WHERE id = ?").run(Math.floor(clock / 1000), runId);
        this.cur = null;
        r({ runId, kind, status: 'ok', seen: 7, changed: 0, removed: 0, message: null });
      };
    });
    this.cur = { runId, kind, end };
    return { runId, kind, done };
  }
  finish() {
    this.cur?.end();
  }
}

// ------------------------------------------------------------------ the app
let db: Db;
let jf: FakeJf;
let sync: FakeSync;
let scanner: LibraryScanner;
let app: ReturnType<typeof buildApp>;
let cookie: string;

beforeEach(async () => {
  clock = T0;
  sleeps.length = 0;
  db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status, tab_id, sort_order) VALUES
      (1, '${SEC(1)}', 'الأفلام العربية', 'movies', 'active', 1, 1),
      (2, '${SEC(2)}', 'الأفلام الأجنبية', 'movies', 'pending', 1, 2),
      (3, '${SEC(3)}', 'قديمة', 'movies', 'gone', 1, 3);
  `);
  setPassword(db, 'fares', PW, T0);
  jf = new FakeJf();
  sync = new FakeSync(db);
  scanner = new LibraryScanner({ db, jf, sync, now: () => clock, sleep: () => new Promise<void>((r) => sleeps.push(r)), pollMs: POLL, graceMs: 15_000, downMs: 60_000, maxMs: 3600_000, syncWaitMs: 60_000 });
  app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => sync.running !== null, admin: { now: () => clock }, scan: { scanner, sync } });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
});
afterEach(async () => {
  await app.close();
  db.close();
});

const post = (url: string, body: unknown = {}) => app.inject({ method: 'POST', url, remoteAddress: '127.0.0.1', headers: { cookie, 'x-sa7-admin': '1' }, payload: body as object });
const state = async () => (await app.inject({ url: '/api/admin/scan', remoteAddress: '127.0.0.1', headers: { cookie } })).json();
const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;
const row = (id: number) => db.prepare('SELECT kind, section_id, source, status, progress, message, finished_at FROM sync_runs WHERE id = ?').get(id) as Record<string, unknown>;

describe('every library', () => {
  it('asks Jellyfin, shows its progress, then a full sync; each step in sync_runs', async () => {
    jf.tasks = [{ State: 'Idle', LastExecutionResult: { EndTimeUtc: '2026-12-01T00:00:00Z', Status: 'Completed' } }, { State: 'Running', CurrentProgressPercentage: 12.34 }, { State: 'Running', CurrentProgressPercentage: 55 }, ended(9000)];
    const r = await post('/api/admin/scan');
    expect(r.statusCode).toBe(202);
    const { runId } = r.json();
    expect(jf.calls).toEqual(['refreshLibrary']);
    expect(row(runId)).toMatchObject({ kind: 'jf_scan', section_id: null, source: 'admin', status: 'running', progress: 0 });

    await step();
    expect((await state()).running).toEqual({ runId, kind: 'jf_scan', phase: 'scan', sectionId: null, progress: 12.3, startedAt: '2026-12-02T08:00:00.000Z' });
    await step();
    expect((await state()).running.progress).toBe(55);
    expect(row(runId).progress).toBe(55);
    await step();
    expect(row(runId)).toMatchObject({ status: 'ok', progress: 100, message: null });
    expect(sync.started).toEqual([{ kind: 'full', source: 'admin', sectionId: undefined, runId: runId + 1 }]);
    expect((await state()).running).toMatchObject({ runId: runId + 1, kind: 'full', phase: 'sync', progress: 40 });

    sync.finish();
    await scanner.done;
    const s = await state();
    expect(s.running).toBeNull();
    expect(s.last).toMatchObject({ scanAt: '2026-12-02T08:00:09.000Z', syncAt: '2026-12-02T08:00:09.000Z', fullSyncAt: '2026-12-02T08:00:09.000Z', status: 'ok' });
    expect(s.runs.map((x: { kind: string; status: string }) => [x.kind, x.status])).toEqual([
      ['full', 'ok'],
      ['jf_scan', 'ok'],
    ]);
  });

  it('a scan Jellyfin ends as failed or cancelled: the run fails with its reason, nothing is synced', async () => {
    jf.tasks = [jf.lastTask, { State: 'Running', CurrentProgressPercentage: 3 }, ended(6000, 'Cancelled', 'cancelled by user')];
    const { runId } = (await post('/api/admin/scan')).json();
    await step(2);
    await scanner.done;
    expect(row(runId)).toMatchObject({ status: 'failed', progress: 3, message: 'Jellyfin ended the scan as "Cancelled": cancelled by user' });
    expect(sync.started).toEqual([]);
  });

  it('Jellyfin stops answering mid-scan and comes back with the task stopped (as on 2026-12-02): failed, not synced', async () => {
    const down = new JellyfinError('unreachable', 'cannot reach Jellyfin for GET /ScheduledTasks: ECONNREFUSED');
    jf.tasks = [jf.lastTask, { State: 'Running', CurrentProgressPercentage: 54 }, down, down, down, { State: 'Idle', LastExecutionResult: { EndTimeUtc: '2026-12-01T00:00:00Z', Status: 'Completed' } }];
    const { runId } = (await post('/api/admin/scan')).json();
    await step(5);
    await scanner.done;
    expect(row(runId)).toMatchObject({ status: 'failed', progress: 54, message: 'the scan stopped without finishing (Jellyfin restarted?)' });
    expect(sync.started).toEqual([]);
    // and a new scan may be asked
    jf.tasks = [jf.lastTask];
    expect((await post('/api/admin/scan')).statusCode).toBe(202);
  });

  it('Jellyfin silent longer than allowed: failed with the reason', async () => {
    const down = new JellyfinError('unreachable', 'ECONNREFUSED');
    jf.tasks = [jf.lastTask, ...Array.from({ length: 30 }, () => down)];
    const { runId } = (await post('/api/admin/scan')).json();
    await step(22);
    await scanner.done;
    expect(row(runId)).toMatchObject({ status: 'failed' });
    expect(String(row(runId).message)).toMatch(/^Jellyfin did not answer for 1 minutes \(ECONNREFUSED\)$/);
  });

  it('Jellyfin never starts the scan: failed after the grace time', async () => {
    jf.tasks = [jf.lastTask];
    const { runId } = (await post('/api/admin/scan')).json();
    await step(6);
    await scanner.done;
    expect(row(runId)).toMatchObject({ status: 'failed', message: 'Jellyfin did not start the scan' });
  });

  it('longer than the most allowed: failed, Jellyfin goes on', async () => {
    jf.tasks = [jf.lastTask, ...Array.from({ length: 1300 }, () => ({ State: 'Running' as const, CurrentProgressPercentage: 50 }))];
    const { runId } = (await post('/api/admin/scan')).json();
    await step(1201);
    await scanner.done;
    expect(String(row(runId).message)).toMatch(/still running after 1 hours/);
  });

  it('a sync already going when the scan ends: ours starts once it is over', async () => {
    jf.tasks = [jf.lastTask, ended(3000)];
    const other = sync.start('incremental', { source: 'timer' });
    expect(other).not.toBeNull();
    const { runId } = (await post('/api/admin/scan')).json();
    await step();
    expect(row(runId).status).toBe('ok');
    expect((await state()).running).toMatchObject({ kind: 'incremental', phase: 'sync' });
    await step();
    expect(sync.started).toHaveLength(1);
    sync.finish();
    await step();
    expect(sync.started.map((s) => [s.kind, s.source])).toEqual([
      ['incremental', 'timer'],
      ['full', 'admin'],
    ]);
    sync.finish();
    await scanner.done;
  });
});

describe('one library', () => {
  const folder = (status: string, progress: number | null): VirtualFolderInfo[] => [
    { Name: 'other', ItemId: SEC(9), RefreshStatus: 'Active', RefreshProgress: 99 },
    { Name: 'الأفلام العربية', ItemId: SEC(1).replace(/^(.{8})(.{4})(.{4})(.{4})/, '$1-$2-$3-$4-'), RefreshStatus: status, RefreshProgress: progress },
  ];

  it('asks Jellyfin for that library, follows its progress, then a sync of that section', async () => {
    jf.folders = [folder('Active', 20), folder('Active', 75.55), folder('Idle', null)];
    const { runId } = (await post('/api/admin/scan', { sectionId: 1 })).json();
    expect(jf.calls).toEqual([`refreshItem ${SEC(1)}`]);
    await step();
    expect((await state()).running).toMatchObject({ phase: 'scan', sectionId: 1, progress: 20 });
    await step();
    expect((await state()).running.progress).toBe(75.6);
    await step();
    expect(row(runId)).toMatchObject({ kind: 'jf_scan', section_id: 1, status: 'ok' });
    expect(sync.started).toEqual([{ kind: 'section', source: 'admin', sectionId: 1, runId: runId + 1 }]);
    sync.finish();
    await scanner.done;
    expect((await state()).runs[0]).toMatchObject({ kind: 'section', section: 'الأفلام العربية' });
  });

  it('a refresh already over at the first look counts as done after the grace time', async () => {
    jf.folders = [folder('Idle', null)];
    const { runId } = (await post('/api/admin/scan', { sectionId: 1 })).json();
    await step(4);
    expect(row(runId).status).toBe('running');
    await step(2);
    expect(row(runId).status).toBe('ok');
    expect(sync.started).toHaveLength(1);
    sync.finish();
    await scanner.done;
  });

  it('a library that left Jellyfin meanwhile: failed', async () => {
    jf.folders = [[{ Name: 'other', ItemId: SEC(9), RefreshStatus: 'Idle' }]];
    const { runId } = (await post('/api/admin/scan', { sectionId: 1 })).json();
    await step();
    await scanner.done;
    expect(row(runId)).toMatchObject({ status: 'failed', message: 'this library is not in Jellyfin any more' });
  });

  it('an unknown section: 404; one Jellyfin no longer has: 409; a bad body: 422; nothing asked of Jellyfin', async () => {
    expect((await post('/api/admin/scan', { sectionId: 99 })).statusCode).toBe(404);
    expect(code(await post('/api/admin/scan', { sectionId: 3 }))).toBe('CONFLICT');
    for (const b of [{ sectionId: 'x' }, { sectionId: 0 }, { all: true }]) expect((await post('/api/admin/scan', b)).statusCode).toBe(422);
    expect(jf.calls).toEqual([]);
    expect(db.prepare("SELECT count(*) AS n FROM sync_runs WHERE kind = 'jf_scan'").get()).toEqual({ n: 0 });
  });
});

describe('refusals', () => {
  it('a second scan while one runs: 409, Jellyfin not asked again', async () => {
    jf.tasks = [jf.lastTask];
    expect((await post('/api/admin/scan')).statusCode).toBe(202);
    const r = await post('/api/admin/scan', { sectionId: 1 });
    expect(r.statusCode).toBe(409);
    expect(jf.calls).toEqual(['refreshLibrary']);
  });

  it('two clicks at the same moment start one scan', async () => {
    jf.tasks = [jf.lastTask, jf.lastTask];
    const [a, b] = await Promise.all([post('/api/admin/scan'), post('/api/admin/scan')]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([202, 409]);
    expect(jf.calls).toEqual(['refreshLibrary']);
  });

  it('Jellyfin already scanning (started elsewhere): 409 with its progress, nothing recorded', async () => {
    jf.tasks = [{ State: 'Running', CurrentProgressPercentage: 48.9 }];
    const r = await post('/api/admin/scan');
    expect(r.statusCode).toBe(409);
    expect(r.json().error.message).toContain('48%');
    expect(jf.calls).toEqual([]);
    expect(db.prepare('SELECT count(*) AS n FROM sync_runs').get()).toEqual({ n: 0 });
  });

  it('no admin key, or Jellyfin down when asked: 503 JELLYFIN_DOWN, nothing recorded, the next try works', async () => {
    jf.hasAdminKey = false;
    const a = await post('/api/admin/scan');
    expect([a.statusCode, code(a)]).toEqual([503, 'JELLYFIN_DOWN']);
    expect(a.json().error.message).toContain('مفتاح Jellyfin الإداري');
    jf.hasAdminKey = true;
    jf.refreshFails = new JellyfinError('unreachable', 'ECONNREFUSED');
    expect(code(await post('/api/admin/scan'))).toBe('JELLYFIN_DOWN');
    expect(db.prepare('SELECT count(*) AS n FROM sync_runs').get()).toEqual({ n: 0 });
    jf.refreshFails = null;
    expect((await post('/api/admin/scan')).statusCode).toBe(202);
  });

  it('only from the server, signed in, with X-Sa7-Admin', async () => {
    expect((await app.inject({ method: 'POST', url: '/api/admin/scan', remoteAddress: '127.0.0.1', headers: { cookie }, payload: {} })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/admin/scan', remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3', cookie } })).statusCode).toBe(403);
    expect((await app.inject({ url: '/api/admin/scan', remoteAddress: '127.0.0.1' })).statusCode).toBe(401);
    expect(jf.calls).toEqual([]);
  });
});

describe('POST /api/admin/sync (the catalogue only)', () => {
  it('incremental by default, full when asked; 409 while one runs; 422 for a bad body', async () => {
    const a = await post('/api/admin/sync');
    expect(a.statusCode).toBe(202);
    expect(sync.started[0]).toMatchObject({ kind: 'incremental', source: 'admin', runId: a.json().runId });
    expect(code(await post('/api/admin/sync', { full: true }))).toBe('CONFLICT');
    sync.finish();
    expect((await post('/api/admin/sync', { full: true })).statusCode).toBe(202);
    expect(sync.started[1]).toMatchObject({ kind: 'full', source: 'admin' });
    expect((await post('/api/admin/sync', { full: 'yes' })).statusCode).toBe(422);
    expect(jf.calls).toEqual([]);
  });
});

describe('GET /api/admin/scan', () => {
  it('nothing yet: no times; the last 20 runs, newest first, with the section name', async () => {
    expect((await state())).toEqual({ running: null, last: { scanAt: null, syncAt: null, fullSyncAt: null, status: null, message: null }, runs: [] });
    for (let i = 0; i < 25; i++) db.prepare("INSERT INTO sync_runs (kind, section_id, source, started_at, finished_at, status) VALUES ('section', 1, 'timer', ?, ?, 'ok')").run(1000 + i, 1001 + i);
    db.prepare("INSERT INTO sync_runs (kind, source, started_at, finished_at, status, message) VALUES ('incremental', 'timer', 5000, 5001, 'failed', 'boom')").run();
    const s = await state();
    expect(s.runs).toHaveLength(20);
    expect(s.runs[0]).toMatchObject({ kind: 'incremental', status: 'failed', message: 'boom', section: null });
    expect(s.runs[1]).toMatchObject({ kind: 'section', sectionId: 1, section: 'الأفلام العربية', seen: 0 });
    expect(s.last).toEqual({ scanAt: null, syncAt: new Date(1025 * 1000).toISOString(), fullSyncAt: null, status: 'failed', message: 'boom' });
  });
});
