// T066 — The nginx settings manager (src/nginx/manager.ts, built in T071): what "Save" in
// "الحماية والسرعة" does to the nginx files (contract 6.4, steps 1-5; FR-302, FR-303; plan, "الدمج مع Nginx").
//
//   1. every key and value checked against data-model.md before anything is written;
//      one bad value refuses the whole save, each key is logged "rejected"
//   2. the values saved inside one transaction
//   3. the nginx files rendered from deploy/nginx/ with the new values; only changed files written,
//      the previous ones kept in conf.prev\, then "nginx -t" on the files in place
//   4. a failed "nginx -t" or "nginx -s reload": the previous files back byte for byte, the
//      transaction undone, "rolled_back" logged with nginx's message, NGINX_REJECTED
//   5. a good test: "nginx -s reload", commit, "applied" logged, onApplied(keys) for the caches
//   Settings nginx does not use (speed, blocked programs...) never run nginx at all.
//
// The second part runs a real nginx (skipped where none is found, like tests/integration/nginx.test.ts):
// a reload during a transfer does not cut it (FR-302, the US3 independent test), the new number
// holds, and a configuration nginx refuses leaves the running one serving.
//
// Until T071 adds src/nginx/manager.ts this whole file is SKIPPED (shown as skipped, never as
// passing), so main stays green for deploy.ps1. T071 replaces the guard below with a plain import;
// the interface the tests use is written out here so that the import then type-checks against it.

import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { AppError } from '../../src/lib/errors.js';
import { nginxArgs, type Runner } from '../../src/nginx/apply.js';
import { renderNginx, TEMPLATES_DIR } from '../../src/nginx/render.js';
import { nginxValues } from '../../src/nginx/values.js';

// ------------------------------------------------------------------ the interface T071 builds
interface SaveContext {
  db: Db;
  /** .env values: SA7_ROOT (nginx dir = SA7_NGINX_DIR or <root>\nginx), Jellyfin, port... */
  env: NodeJS.ProcessEnv;
  /** Written to settings_audit.admin_user_id; null from a command-line tool. */
  adminUserId: number | null;
  /** deploy/nginx by default. */
  templatesDir?: string;
  /** nginx.exe in the nginx dir by default. */
  exe?: string;
  /** Runs "nginx -t" / "nginx -s reload" (apply.ts runProcess by default). */
  run?: Runner;
  /** After the commit only: the keys saved (PolicyCache.invalidate, maintenance files...). */
  onApplied?: (keys: string[]) => void;
}
interface SaveResult {
  /** The keys saved, in the order given. */
  applied: string[];
  /** true when the nginx files changed and nginx was reloaded. */
  reloaded: boolean;
  /** The nginx files that changed (none when only backend settings changed). */
  nginxFiles: string[];
}
type SaveSettings = (ctx: SaveContext, changes: Record<string, unknown>) => SaveResult;

const MANAGER_FILE = fileURLToPath(new URL('../../src/nginx/manager.ts', import.meta.url));
const saveSettings: SaveSettings | null = existsSync(MANAGER_FILE)
  ? ((await import(/* @vite-ignore */ MANAGER_FILE)) as { saveSettings: SaveSettings }).saveSettings
  : null;

// ------------------------------------------------------------------ helpers
const TOKEN = 'f00d'.repeat(8);
const baseEnv = (root: string, extra: Record<string, string> = {}): NodeJS.ProcessEnv => ({
  SA7_ROOT: root,
  SA7_LIVE_DIR: path.join(root, 'live'),
  JELLYFIN_PORTAL_TOKEN: TOKEN,
  JELLYFIN_PORTAL_USER_ID: 'b'.repeat(32),
  ...extra,
});

interface Call {
  args: string[];
  /** conf\ as nginx would have read it at the moment of the call. */
  conf: Map<string, string>;
}
function readConf(dir: string): Map<string, string> {
  const out = new Map<string, string>();
  if (!existsSync(dir)) return out;
  for (const f of readdirSync(dir).sort()) out.set(f, readFileSync(path.join(dir, f), 'utf8'));
  return out;
}
/** A fake nginx: "-t" and "-s reload" answer with the status given; every call is recorded. */
function fakeNginx(confDir: string, status: { test?: number; reload?: number } = {}): Runner & { calls: Call[] } {
  const calls: Call[] = [];
  const r = ((_exe: string, args: string[]) => {
    calls.push({ args: args.slice(4), conf: readConf(confDir) });
    const isTest = args.includes('-t');
    const s = (isTest ? status.test : status.reload) ?? 0;
    const output = s === 0
      ? 'nginx: the configuration file conf/nginx.conf syntax is ok\nnginx: configuration file conf/nginx.conf test is successful'
      : isTest
        ? 'nginx: [emerg] invalid number of arguments in "limit_conn" directive in conf/sa7-dynamic.conf:7\nnginx: configuration file conf/nginx.conf test failed'
        : 'nginx: [error] OpenEvent("Global\\ngx_reload_1234") failed (2: The system cannot find the file specified)';
    return { status: s, output };
  }) as unknown as Runner & { calls: Call[] };
  r.calls = calls;
  return r;
}

interface AuditRow {
  admin_user_id: number | null;
  key: string;
  old_value: string | null;
  new_value: string;
  result: string;
  message: string | null;
}
const audit = (db: Db) => db.prepare('SELECT admin_user_id, key, old_value, new_value, result, message FROM settings_audit ORDER BY id').all() as unknown as AuditRow[];
const stored = (db: Db) =>
  Object.fromEntries((db.prepare('SELECT key, value FROM settings ORDER BY key').all() as { key: string; value: string }[]).map((r) => [r.key, r.value]));

/** The error the manager throws, or a failure if it did not throw one. */
function refusal(fn: () => unknown): AppError {
  try {
    fn();
  } catch (e) {
    if (e instanceof AppError) return e;
    throw new Error(`expected an AppError, got ${String(e)}`, { cause: e });
  }
  throw new Error('expected the save to be refused, it was accepted');
}

// ================================================================== part 1: a fake nginx
describe.skipIf(!saveSettings)('saveSettings (nginx manager, T071) with a fake nginx', () => {
  const save = saveSettings as SaveSettings;
  let root: string;
  let db: Db;
  let env: NodeJS.ProcessEnv;
  let confDir: string;
  let installed: Map<string, string>;
  let adminId: number;

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), 'sa7-manager-'));
    confDir = path.join(root, 'nginx', 'conf');
    mkdirSync(confDir, { recursive: true });
    mkdirSync(path.join(root, 'live'));
    env = baseEnv(root);
    db = openDatabase(':memory:');
    migrate(db);
    adminId = Number(db.prepare("INSERT INTO admin_users (username, password_hash) VALUES ('fares', 'x') RETURNING id").get()?.id);
    // What install.ps1 left: the files for the defaults, as cli/nginx-config writes them.
    for (const [name, text] of renderNginx(nginxValues(env, null))) writeFileSync(path.join(confDir, name), text);
    installed = readConf(confDir);
  });
  afterEach(() => {
    db.close();
    rmSync(root, { recursive: true, force: true });
  });
  const ctx = (run: Runner, more: Partial<SaveContext> = {}): SaveContext => ({ db, env, adminUserId: adminId, run, exe: 'nginx', ...more });
  /** What the files must be for the values now in the database, rendered independently of the manager. */
  const expectedConf = () => renderNginx(nginxValues(env, db.raw));

  describe('generating the files from the templates', () => {
    it('stream.conn_per_client: writes sa7-dynamic.conf from the template, tests it in place, then reloads', () => {
      const run = fakeNginx(confDir);
      const r = save(ctx(run), { 'stream.conn_per_client': 5 });
      expect(r).toEqual({ applied: ['stream.conn_per_client'], reloaded: true, nginxFiles: ['sa7-dynamic.conf'] });

      expect(run.calls.map((c) => c.args)).toEqual([['-t'], ['-s', 'reload']]);
      // nginx tested the new file, in its place, with the other files as they were
      const tested = run.calls[0]?.conf as Map<string, string>;
      expect(tested.get('sa7-dynamic.conf')).toMatch(/^limit_conn sa7_stream 5;$/m);
      expect(tested.get('sa7-dynamic.conf')).toBe(expectedConf().get('sa7-dynamic.conf'));
      for (const name of ['nginx.conf', 'sa7-secrets.conf', 'sa7-dynamic-dl.conf', 'sa7-dynamic-live.conf']) expect(tested.get(name), name).toBe(installed.get(name));
      expect([...tested.keys()].filter((f) => f.endsWith('.tmp'))).toEqual([]);

      expect(readConf(confDir)).toEqual(tested);
      expect(readFileSync(path.join(root, 'nginx', 'conf.prev', 'sa7-dynamic.conf'), 'utf8')).toBe(installed.get('sa7-dynamic.conf'));
      expect(readdirSync(path.join(root, 'nginx', 'conf.prev'))).toEqual(['sa7-dynamic.conf']);

      expect(stored(db)).toEqual({ 'stream.conn_per_client': '5' });
      expect(audit(db)).toEqual([expect.objectContaining({ admin_user_id: adminId, key: 'stream.conn_per_client', old_value: null, new_value: '5', result: 'applied' })]);
    });

    it('a second change: the stored value becomes old_value, conf.prev holds the previous file', () => {
      save(ctx(fakeNginx(confDir)), { 'stream.conn_per_client': 5 });
      const at5 = readFileSync(path.join(confDir, 'sa7-dynamic.conf'), 'utf8');
      save(ctx(fakeNginx(confDir)), { 'stream.conn_per_client': 7 });
      expect(readFileSync(path.join(confDir, 'sa7-dynamic.conf'), 'utf8')).toMatch(/^limit_conn sa7_stream 7;$/m);
      expect(readFileSync(path.join(root, 'nginx', 'conf.prev', 'sa7-dynamic.conf'), 'utf8')).toBe(at5);
      expect(audit(db).map((a) => [a.old_value, a.new_value, a.result])).toEqual([
        [null, '5', 'applied'],
        ['5', '7', 'applied'],
      ]);
    });

    it('accepts both ends of the ranges in data-model.md', () => {
      for (const v of [1, 10]) save(ctx(fakeNginx(confDir)), { 'stream.conn_per_client': v });
      for (const v of [1, 6]) save(ctx(fakeNginx(confDir)), { 'dl.conn_per_client': v });
      expect(stored(db)).toEqual({ 'dl.conn_per_client': '6', 'stream.conn_per_client': '10' });
      expect(readFileSync(path.join(confDir, 'sa7-dynamic.conf'), 'utf8')).toMatch(/^limit_conn sa7_stream 10;$/m);
    });

    it('settings nginx does not use are saved without running nginx at all', () => {
      const run = fakeNginx(confDir);
      const r = save(ctx(run), { 'stream.rate_max_kbps': 1536, 'stream.rate_factor': 2.5, 'stream.burst_kb': 0 });
      expect(r).toEqual({ applied: ['stream.rate_max_kbps', 'stream.rate_factor', 'stream.burst_kb'], reloaded: false, nginxFiles: [] });
      expect(run.calls).toEqual([]);
      expect(readConf(confDir)).toEqual(installed);
      expect(existsSync(path.join(root, 'nginx', 'conf.prev'))).toBe(false);
      expect(stored(db)).toEqual({ 'stream.burst_kb': '0', 'stream.rate_factor': '2.5', 'stream.rate_max_kbps': '1536' });
      expect(audit(db).map((a) => a.result)).toEqual(['applied', 'applied', 'applied']);
    });

    it('a value that leaves the files as they are (same number; dl.conn without download folders) needs no nginx', () => {
      const run = fakeNginx(confDir);
      expect(save(ctx(run), { 'stream.conn_per_client': 3 })).toEqual({ applied: ['stream.conn_per_client'], reloaded: false, nginxFiles: [] });
      // dl.conn_per_client is only written inside a download-folder block; there are none before T109
      expect(save(ctx(run), { 'dl.conn_per_client': 4 })).toEqual({ applied: ['dl.conn_per_client'], reloaded: false, nginxFiles: [] });
      expect(run.calls).toEqual([]);
      expect(readConf(confDir)).toEqual(installed);
      expect(stored(db)).toEqual({ 'dl.conn_per_client': '4', 'stream.conn_per_client': '3' });
    });

    it('live.dir: an existing folder regenerates sa7-dynamic-live.conf only', () => {
      const other = path.join(root, 'live2');
      mkdirSync(other);
      const run = fakeNginx(confDir);
      const r = save(ctx(run), { 'live.dir': other });
      expect(r).toEqual({ applied: ['live.dir'], reloaded: true, nginxFiles: ['sa7-dynamic-live.conf'] });
      expect(readFileSync(path.join(confDir, 'sa7-dynamic-live.conf'), 'utf8')).toBe(expectedConf().get('sa7-dynamic-live.conf'));
      expect(readFileSync(path.join(confDir, 'sa7-dynamic-live.conf'), 'utf8')).toContain(other.replace(/\\/g, '/'));
      expect(stored(db)).toEqual({ 'live.dir': JSON.stringify(other) });
    });

    it('a save of nginx and backend settings together: one test, one reload, all saved', () => {
      const run = fakeNginx(confDir);
      const r = save(ctx(run), { 'stream.rate_max_kbps': 4096, 'stream.conn_per_client': 4 });
      expect(r).toEqual({ applied: ['stream.rate_max_kbps', 'stream.conn_per_client'], reloaded: true, nginxFiles: ['sa7-dynamic.conf'] });
      expect(run.calls.map((c) => c.args)).toEqual([['-t'], ['-s', 'reload']]);
      expect(stored(db)).toEqual({ 'stream.conn_per_client': '4', 'stream.rate_max_kbps': '4096' });
    });

    it('calls onApplied once, after the commit, with the saved keys', () => {
      const seen: { keys: string[]; inTx: boolean; value: unknown }[] = [];
      save(ctx(fakeNginx(confDir), { onApplied: (keys) => seen.push({ keys, inTx: db.inTransaction, value: stored(db)['stream.conn_per_client'] }) }), {
        'stream.conn_per_client': 6,
        'stream.rate_min_kbps': 128,
      });
      expect(seen).toEqual([{ keys: ['stream.conn_per_client', 'stream.rate_min_kbps'], inTx: false, value: '6' }]);
    });

    it('records a save from a command-line tool with no admin user', () => {
      save(ctx(fakeNginx(confDir), { adminUserId: null }), { 'stream.burst_kb': 1024 });
      expect(audit(db)[0]).toMatchObject({ admin_user_id: null, result: 'applied' });
    });
  });

  describe('refusing values outside the ranges (nothing written, nothing saved, "rejected" logged)', () => {
    const bad: [string, unknown][] = [
      ['stream.conn_per_client', 0],
      ['stream.conn_per_client', 11],
      ['stream.conn_per_client', -3],
      ['stream.conn_per_client', 2.5],
      ['stream.conn_per_client', '5'],
      ['stream.conn_per_client', '5;\n}\nserver { listen 81'],
      ['stream.conn_per_client', null],
      ['stream.conn_per_client', true],
      ['stream.conn_per_client', [5]],
      ['stream.conn_per_client', 1e21],
      ['dl.conn_per_client', 0],
      ['dl.conn_per_client', 7],
      ['stream.rate_max_kbps', 255],
      ['stream.rate_max_kbps', 20481],
      ['stream.rate_factor', 0.9],
      ['stream.rate_factor', 4.01],
      ['stream.burst_kb', 65537],
      ['live.dir', ''],
      ['live.dir', 'relative\\folder'],
      ['live.dir', 'C:\\live"; include C:\\evil.conf; #'],
      ['live.dir', '/srv/$host/live'],
      ['live.dir', '/srv/live}'],
      ['live.dir', '/srv/../etc'],
      ['live.dir', 42],
      ['nginx.port', 80],
      ['stream.conn_per_client ', 4],
      ['__proto__', 1],
    ];
    it.each(bad)('%s = %j', (key, value) => {
      const run = fakeNginx(confDir);
      const err = refusal(() => save(ctx(run), { [key]: value }));
      expect(err.code).toBe('VALIDATION');
      expect(err.status).toBe(422);
      expect(Object.keys(err.details as object)).toEqual([key]);
      expect(typeof (err.details as Record<string, unknown>)[key]).toBe('string');
      expect(run.calls).toEqual([]);
      expect(readConf(confDir)).toEqual(installed);
      expect(existsSync(path.join(root, 'nginx', 'conf.prev'))).toBe(false);
      expect(stored(db)).toEqual({});
      expect(audit(db)).toEqual([{ admin_user_id: adminId, key, old_value: null, new_value: JSON.stringify(value), result: 'rejected', message: expect.any(String) }]);
      expect(db.inTransaction).toBe(false);
    });

    it('live.dir: a folder that does not exist on the server', () => {
      const run = fakeNginx(confDir);
      const err = refusal(() => save(ctx(run), { 'live.dir': path.join(root, 'no-such-folder') }));
      expect(err.code).toBe('VALIDATION');
      expect(Object.keys(err.details as object)).toEqual(['live.dir']);
      expect(run.calls).toEqual([]);
      expect(readConf(confDir)).toEqual(installed);
    });

    it('one bad value refuses the whole save; every key is logged, the reason only for the bad one', () => {
      save(ctx(fakeNginx(confDir)), { 'stream.conn_per_client': 5 });
      const before = readConf(confDir);
      const run = fakeNginx(confDir);
      const err = refusal(() => save(ctx(run), { 'stream.conn_per_client': 4, 'stream.rate_max_kbps': 99_999, 'stream.burst_kb': 8 }));
      expect(err.code).toBe('VALIDATION');
      expect(Object.keys(err.details as object)).toEqual(['stream.rate_max_kbps']);
      expect(run.calls).toEqual([]);
      expect(readConf(confDir)).toEqual(before);
      expect(stored(db)).toEqual({ 'stream.conn_per_client': '5' });
      expect(audit(db).slice(1).map((a) => [a.key, a.old_value, a.new_value, a.result])).toEqual([
        ['stream.conn_per_client', '5', '4', 'rejected'],
        ['stream.rate_max_kbps', null, '99999', 'rejected'],
        ['stream.burst_kb', null, '8', 'rejected'],
      ]);
    });

    it('several bad values: each one in details', () => {
      const err = refusal(() => save(ctx(fakeNginx(confDir)), { 'stream.conn_per_client': 0, 'dl.conn_per_client': 9, 'stream.rate_factor': 2 }));
      expect(Object.keys(err.details as object).sort()).toEqual(['dl.conn_per_client', 'stream.conn_per_client']);
    });

    it('an empty save is refused', () => {
      const run = fakeNginx(confDir);
      expect(refusal(() => save(ctx(run), {})).code).toBe('VALIDATION');
      expect(run.calls).toEqual([]);
      expect(audit(db)).toEqual([]);
    });
  });

  describe('going back when nginx refuses (FR-303: the previous configuration keeps running)', () => {
    it('nginx -t fails: the previous file back byte for byte, nothing saved, no reload, "rolled_back" with nginx\'s message', () => {
      save(ctx(fakeNginx(confDir)), { 'stream.conn_per_client': 5 });
      const before = readConf(confDir);
      const applied: string[][] = [];
      const run = fakeNginx(confDir, { test: 1 });
      const err = refusal(() => save(ctx(run, { onApplied: (k) => applied.push(k) }), { 'stream.conn_per_client': 8, 'stream.rate_max_kbps': 1024 }));

      expect(err.code).toBe('NGINX_REJECTED');
      expect(err.status).toBe(422);
      expect((err.details as { output: string }).output).toContain('invalid number of arguments in "limit_conn"');
      // nginx did test the new file, and was never asked to reload
      expect(run.calls.map((c) => c.args)).toEqual([['-t']]);
      expect(run.calls[0]?.conf.get('sa7-dynamic.conf')).toMatch(/^limit_conn sa7_stream 8;$/m);
      expect(readConf(confDir)).toEqual(before);
      // the whole save is undone, the backend setting too
      expect(stored(db)).toEqual({ 'stream.conn_per_client': '5' });
      expect(db.inTransaction).toBe(false);
      expect(applied).toEqual([]);
      expect(audit(db).slice(1)).toEqual([
        { admin_user_id: adminId, key: 'stream.conn_per_client', old_value: '5', new_value: '8', result: 'rolled_back', message: expect.stringContaining('limit_conn') },
        { admin_user_id: adminId, key: 'stream.rate_max_kbps', old_value: null, new_value: '1024', result: 'rolled_back', message: expect.stringContaining('limit_conn') },
      ]);
    });

    it('a file that did not exist before is removed again', () => {
      rmSync(path.join(confDir, 'sa7-dynamic-live.conf'));
      const before = readConf(confDir);
      const other = path.join(root, 'live2');
      mkdirSync(other);
      refusal(() => save(ctx(fakeNginx(confDir, { test: 1 })), { 'live.dir': other }));
      expect(readConf(confDir)).toEqual(before);
    });

    it('nginx -s reload fails: the files go back as well, so files, database and the running nginx agree', () => {
      const run = fakeNginx(confDir, { reload: 1 });
      const err = refusal(() => save(ctx(run), { 'stream.conn_per_client': 6 }));
      expect(err.code).toBe('NGINX_REJECTED');
      expect((err.details as { output: string }).output).toContain('ngx_reload');
      expect(run.calls.map((c) => c.args)).toEqual([['-t'], ['-s', 'reload']]);
      expect(readConf(confDir)).toEqual(installed);
      expect(stored(db)).toEqual({});
      expect(audit(db)).toEqual([expect.objectContaining({ key: 'stream.conn_per_client', result: 'rolled_back' })]);
    });

    it('the Jellyfin token from sa7-secrets.conf never reaches the error or the log', () => {
      const run = ((_e: string, args: string[]) =>
        args.includes('-t') ? { status: 1, output: `nginx: [emerg] unexpected "}" near "${TOKEN}" in conf/sa7-secrets.conf:4` } : { status: 0, output: '' }) as Runner;
      const err = refusal(() => save(ctx(run), { 'stream.conn_per_client': 4 }));
      expect(JSON.stringify(err.details)).not.toContain(TOKEN);
      expect(JSON.stringify(audit(db))).not.toContain(TOKEN);
    });

    it('after a refused or undone save, the next one works normally', () => {
      refusal(() => save(ctx(fakeNginx(confDir)), { 'stream.conn_per_client': 99 }));
      refusal(() => save(ctx(fakeNginx(confDir, { test: 1 })), { 'stream.conn_per_client': 4 }));
      refusal(() => save(ctx(fakeNginx(confDir, { reload: 1 })), { 'stream.conn_per_client': 4 }));
      const run = fakeNginx(confDir);
      expect(save(ctx(run), { 'stream.conn_per_client': 4 })).toMatchObject({ reloaded: true });
      expect(readFileSync(path.join(confDir, 'sa7-dynamic.conf'), 'utf8')).toMatch(/^limit_conn sa7_stream 4;$/m);
      expect(audit(db).map((a) => a.result)).toEqual(['rejected', 'rolled_back', 'rolled_back', 'applied']);
    });

    it('a template that cannot be filled: nothing written, nothing saved', () => {
      const tpl = mkdtempSync(path.join(tmpdir(), 'sa7-tpl-'));
      try {
        cpSync(TEMPLATES_DIR, tpl, { recursive: true });
        writeFileSync(path.join(tpl, 'sa7-dynamic.conf.tpl'), 'limit_conn sa7_stream {{STREAM_CONN}} {{NO_SUCH_VALUE}};\n');
        const run = fakeNginx(confDir);
        const err = refusal(() => save(ctx(run, { templatesDir: tpl }), { 'stream.conn_per_client': 4 }));
        expect(err.code).toBe('INTERNAL'); // not the owner's mistake: a broken deploy, logged
        expect(run.calls).toEqual([]);
        expect(readConf(confDir)).toEqual(installed);
        expect(stored(db)).toEqual({});
      } finally {
        rmSync(tpl, { recursive: true, force: true });
      }
    });
  });
});

// ================================================================== part 2: a real nginx
function findNginx(): string | null {
  if (process.env.SA7_TEST_NGINX) return process.env.SA7_TEST_NGINX;
  if (process.platform === 'win32') return null;
  const r = spawnSync('sh', ['-c', 'command -v nginx'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}
const NGINX = findNginx();
const MB = 1024 * 1024;
const ITEM = 'c'.repeat(32);

interface Res {
  status: number;
  body: Buffer;
}
function get(port: number, url: string, headers: Record<string, string> = {}): Promise<Res> {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: url, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}
const listen = (s: http.Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));
async function freePort(): Promise<number> {
  const s = http.createServer();
  const p = await listen(s);
  await new Promise((r) => s.close(r));
  return p;
}
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe.skipIf(!saveSettings || !NGINX)('saveSettings (nginx manager, T071) with a real nginx', () => {
  const save = saveSettings as SaveSettings;
  let root: string;
  let port: number;
  let db: Db;
  let env: NodeJS.ProcessEnv;
  let video: Buffer;
  const backend = http.createServer();
  const jellyfin = http.createServer();
  const nginxDir = () => path.join(root, 'nginx');
  const ctx = (more: Partial<SaveContext> = {}): SaveContext => ({ db, env, adminUserId: null, exe: NGINX as string, ...more });
  /** A video through /s/ -> /_jf/ (counted by limit_conn), sent at `rate` bytes a second. */
  const video206 = (rate: number, bytes = video.length) => get(port, `/s/g/jf?rate=${rate}`, { Range: `bytes=0-${bytes - 1}` });

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'sa7-manager-nginx-'));
    video = randomBytes(2 * MB);
    for (const d of ['frontend/dist', 'data', 'live', 'cache/img', 'nginx/conf', 'nginx/logs', 'nginx/temp']) mkdirSync(path.join(root, d), { recursive: true });
    writeFileSync(path.join(root, 'frontend/dist/index.html'), '<!doctype html><title>sa7</title>');
    const mime = ['/etc/nginx/mime.types', path.join(path.dirname(NGINX as string), 'conf', 'mime.types')].find((f) => existsSync(f));
    if (!mime) throw new Error('mime.types not found next to nginx');
    cpSync(mime, path.join(root, 'nginx/conf/mime.types'));

    backend.on('request', (req, res) => {
      const u = new URL(req.url ?? '/', 'http://x');
      if (u.pathname !== '/s/g/jf') return res.writeHead(404).end();
      res
        .writeHead(200, {
          'X-Accel-Redirect': `/_jf/Videos/${ITEM}/stream?static=true&mediaSourceId=${ITEM}`,
          'X-Accel-Limit-Rate': u.searchParams.get('rate') ?? '0',
          'X-Sa7-Burst': '0',
          'Content-Type': 'video/mp4',
        })
        .end();
    });
    jellyfin.on('request', (req, res) => {
      const range = /bytes=(\d+)-(\d+)?/.exec(req.headers.range ?? '');
      const from = range ? Number(range[1]) : 0;
      const to = range?.[2] ? Number(range[2]) : video.length - 1;
      res.writeHead(range ? 206 : 200, {
        'Content-Type': 'video/mp4',
        'Content-Length': String(to - from + 1),
        ...(range ? { 'Content-Range': `bytes ${from}-${to}/${video.length}` } : {}),
      });
      res.end(video.subarray(from, to + 1));
    });
    const backendPort = await listen(backend);
    const jfPort = await listen(jellyfin);
    port = await freePort();
    env = baseEnv(root, { SA7_PUBLIC_PORT: String(port), SA7_PORT: String(backendPort), JELLYFIN_URL: `http://127.0.0.1:${jfPort}` });
    db = openDatabase(':memory:');
    migrate(db);
    db.prepare("INSERT INTO settings (key, value) VALUES ('stream.conn_per_client', '1')").run();

    for (const [name, text] of renderNginx(nginxValues(env, db.raw))) writeFileSync(path.join(root, 'nginx/conf', name), text);
    // Workers run as "nobody" when the tests run as root.
    spawnSync('chmod', ['-R', 'a+rX', root]);
    for (const d of ['cache/img', 'nginx/temp']) chmodSync(path.join(root, d), 0o777);
    const s = spawnSync(NGINX as string, nginxArgs(nginxDir(), ['-g', 'daemon on;']), { encoding: 'utf8' });
    if (s.status !== 0) throw new Error(`nginx start: ${s.stderr}`);
    for (let i = 0; i < 50; i++) {
      if (await get(port, '/').then(() => true, () => false)) break;
      await sleep(100);
    }
  }, 30_000);

  afterAll(async () => {
    if (root) spawnSync(NGINX as string, nginxArgs(nginxDir(), ['-s', 'stop']));
    await sleep(200);
    backend.close();
    jellyfin.close();
    db?.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('starts with 1 video connection per address', async () => {
    const both = await Promise.all([video206(256 * 1024, 256 * 1024), sleep(150).then(() => video206(0, 100))]);
    expect(both.map((r) => r.status)).toEqual([206, 429]);
  }, 10_000);

  it('a save during a transfer reloads nginx without cutting it (FR-302), and the new number holds at once', async () => {
    // 2 MB at 512 KB/s: about 4 seconds, the save comes in the middle
    const watching = video206(512 * 1024);
    await sleep(800);
    const r = save(ctx(), { 'stream.conn_per_client': 2 });
    expect(r).toEqual({ applied: ['stream.conn_per_client'], reloaded: true, nginxFiles: ['sa7-dynamic.conf'] });
    const done = await watching;
    expect(done.status).toBe(206);
    expect(done.body.length).toBe(video.length);
    expect(sha(done.body)).toBe(sha(video));

    const three = await Promise.all([0, 1, 2].map((i) => sleep(i * 100).then(() => video206(256 * 1024, 384 * 1024))));
    expect(three.map((x) => x.status).sort()).toEqual([206, 206, 429]);
    expect(audit(db).map((a) => a.result)).toEqual(['applied']);
  }, 20_000);

  it('a configuration the real nginx refuses: NGINX_REJECTED, the file back, nginx still serving with the saved number', async () => {
    const tpl = mkdtempSync(path.join(tmpdir(), 'sa7-tpl-'));
    try {
      cpSync(TEMPLATES_DIR, tpl, { recursive: true });
      // a zone nginx.conf never declares: "nginx -t" fails on it
      writeFileSync(path.join(tpl, 'sa7-dynamic.conf.tpl'), 'limit_conn sa7_stream {{STREAM_CONN}};\nlimit_conn sa7_no_such_zone 1;\n');
      const before = readConf(path.join(nginxDir(), 'conf'));
      const err = refusal(() => save(ctx({ templatesDir: tpl }), { 'stream.conn_per_client': 4 }));
      expect(err.code).toBe('NGINX_REJECTED');
      expect((err.details as { output: string }).output).toContain('sa7_no_such_zone');
      expect(readConf(path.join(nginxDir(), 'conf'))).toEqual(before);
      expect(stored(db)).toEqual({ 'stream.conn_per_client': '2' });
      expect(audit(db).at(-1)).toMatchObject({ key: 'stream.conn_per_client', result: 'rolled_back' });

      const three = await Promise.all([0, 1, 2].map((i) => sleep(i * 100).then(() => video206(256 * 1024, 384 * 1024))));
      expect(three.map((x) => x.status).sort()).toEqual([206, 206, 429]);
    } finally {
      rmSync(tpl, { recursive: true, force: true });
    }
  }, 20_000);
});
