// Decisions ض and ز (owner, 2026-12-04): the guards that keep a library from being made twice, and
// the rules for taking a numbered twin out (deploy/verify/lib/library-guards.mjs, jf-libraries.mjs,
// jf-twins.mjs). The scripts run on the server; here they run against a stand-in Jellyfin that
// names a second library "<name>2" as the real one does (LibraryManager.AddVirtualFolder).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

interface Lib {
  Name: string;
  CollectionType?: string;
  Locations: string[];
  ItemId?: string;
}
interface Guards {
  samePath(p: string): string;
  numberedTwins(libs: Lib[]): { original: string; twin: string; sameKind: boolean; sameFolders: boolean }[];
  sharedFolders(libs: Lib[]): { a: string; b: string; kind: string; folders: string[] }[];
  twinRemovalProblems(libs: Lib[], keep: string, remove: string, o?: { scanning?: boolean }): string[];
  lockHolder(text: string | null, isAlive: (pid: number) => boolean): { free: boolean; stale?: boolean; pid?: number; since?: string | null };
  readVerdict(nas: number, read: number): { level: 'pass' | 'warn' | 'fail'; missing: number; text: string };
  READ_SHARE_MIN: number;
}
const verifyDir = path.resolve(import.meta.dirname, '../../../deploy/verify');
const g = (await import(pathToFileURL(path.join(verifyDir, 'lib/library-guards.mjs')).href)) as Guards;

const TR = '\\\\192.168.50.233\\sa7-06\\قسم التركي المترجم';
const lib = (Name: string, Locations: string[], CollectionType: string | null = 'tvshows'): Lib => ({ Name, Locations, ...(CollectionType ? { CollectionType } : {}) });

describe('numberedTwins: a library named like another with a number after it', () => {
  it('the two pairs of 2026-12-03', () => {
    const libs = [
      lib('المسلسلات التركية المترجمة', [`${TR}\\2017`, `${TR}\\2018`]),
      lib('المسلسلات التركية المترجمة2', [`${TR}\\2018\\`, `${TR.toUpperCase()}/2017`]),
      lib('المسلسلات التركية المدبلجة', ['\\\\h\\sa7-07\\a']),
      lib('المسلسلات التركية المدبلجة2', ['\\\\h\\sa7-07\\a']),
      lib('الأفلام التركية', ['\\\\h\\sa7-02\\t'], 'movies'),
    ];
    expect(g.numberedTwins(libs)).toEqual([
      { original: 'المسلسلات التركية المترجمة', twin: 'المسلسلات التركية المترجمة2', sameKind: true, sameFolders: true },
      { original: 'المسلسلات التركية المدبلجة', twin: 'المسلسلات التركية المدبلجة2', sameKind: true, sameFolders: true },
    ]);
  });
  it('a third copy, other folders, another kind; a name that only ends with a number is no twin', () => {
    const libs = [lib('أفلام', ['\\\\h\\a']), lib('أفلام3', ['\\\\h\\a', '\\\\h\\b']), lib('أفلام12', ['\\\\h\\a'], 'movies'), lib('مسلسلات 2024', ['\\\\h\\c']), lib('2', ['\\\\h\\d'])];
    expect(g.numberedTwins(libs)).toEqual([
      { original: 'أفلام', twin: 'أفلام3', sameKind: true, sameFolders: false },
      { original: 'أفلام', twin: 'أفلام12', sameKind: false, sameFolders: true },
    ]);
    expect(g.numberedTwins([lib('مسلسلات 2024', ['\\\\h\\c']), lib('مسلسلات 202', ['\\\\h\\c'])])).toEqual([
      { original: 'مسلسلات 202', twin: 'مسلسلات 2024', sameKind: true, sameFolders: true },
    ]);
    expect(g.numberedTwins([lib('أفلام2', ['\\\\h\\a'])])).toEqual([]);
    // 1 is not a number Jellyfin gives, nor 02; a name that ends with a year can have a twin too
    expect(g.numberedTwins([lib('أفلام', ['\\\\h\\a']), lib('أفلام1', ['\\\\h\\a']), lib('أفلام02', ['\\\\h\\a'])])).toEqual([]);
    expect(g.numberedTwins([lib('رمضان 2024', ['\\\\h\\a']), lib('رمضان 20242', ['\\\\h\\a'])]).map((t) => t.twin)).toEqual(['رمضان 20242']);
  });
});

describe('sharedFolders: two libraries of one kind on the same folder', () => {
  it('each pair once, with the folders; another kind on the folder is not a pair (the filmed shilat)', () => {
    const libs = [
      lib('أ', ['\\\\h\\s\\1', '\\\\h\\s\\2']),
      lib('ب', ['\\\\H\\s\\2\\', '\\\\h\\s\\3']),
      lib('صوت', ['\\\\h\\s\\1'], 'music'),
      lib('بلا نوع', ['\\\\h\\s\\9'], null),
      lib('بلا نوع آخر', ['\\\\h\\s\\9'], null),
      lib('ج', ['\\\\h\\s\\1\\inside']),
    ];
    expect(g.sharedFolders(libs)).toEqual([
      { a: 'أ', b: 'ب', kind: 'tvshows', folders: ['\\\\h\\s\\2'] },
      { a: 'بلا نوع', b: 'بلا نوع آخر', kind: 'mixed', folders: ['\\\\h\\s\\9'] },
    ]);
  });
});

describe('twinRemovalProblems: only an exact twin may be taken out', () => {
  const libs = [lib('تركي', ['\\\\h\\a', '\\\\h\\b']), lib('تركي2', ['\\\\h\\b', '\\\\h\\a\\']), lib('تركي3', ['\\\\h\\a']), lib('تركي4', ['\\\\h\\a', '\\\\h\\b'], 'movies'), lib('هندي', ['\\\\h\\a', '\\\\h\\b'])];
  it('the exact twin passes', () => {
    expect(g.twinRemovalProblems(libs, 'تركي', 'تركي2')).toEqual([]);
  });
  it('every other case says why', () => {
    expect(g.twinRemovalProblems(libs, 'تركي2', 'تركي')).toEqual(['"تركي" is not "تركي2" followed by a number']);
    expect(g.twinRemovalProblems(libs, 'تركي', 'هندي')).toEqual(['"هندي" is not "تركي" followed by a number']);
    expect(g.twinRemovalProblems(libs, 'تركي', 'تركي')).toEqual(['"تركي" is not "تركي" followed by a number']);
    expect(g.twinRemovalProblems(libs, 'تركي', 'تركي3')).toEqual(['the folders differ: 0 only in "تركي3", 1 only in "تركي" (\\\\h\\b)']);
    expect(g.twinRemovalProblems(libs, 'تركي3', 'تركي32')).toEqual(['the library to remove, "تركي32", is not in Jellyfin']);
    expect(g.twinRemovalProblems(libs, 'تركي', 'تركي4')).toEqual(['the kinds differ: "تركي" is tvshows, "تركي4" is movies']);
    expect(g.twinRemovalProblems(libs, 'غائب', 'غائب2')).toEqual(['the library to keep, "غائب", is not in Jellyfin', 'the library to remove, "غائب2", is not in Jellyfin']);
    expect(g.twinRemovalProblems(libs, 'تركي', 'تركي2', { scanning: true })).toEqual(['a library scan is running: wait for it to finish']);
    expect(g.twinRemovalProblems([lib('فارغ', []), lib('فارغ2', [])], 'فارغ', 'فارغ2')).toEqual(['"فارغ" has no folders']);
    expect(g.twinRemovalProblems([lib('أ', ['\\\\h\\a']), lib('أ2', ['\\\\h\\a', '\\\\h\\z'])], 'أ', 'أ2')).toEqual(['the folders differ: 1 only in "أ2" (\\\\h\\z), 0 only in "أ"']);
  });
});

describe('lockHolder: one copy at a time', () => {
  const alive = (pid: number): boolean => pid === 4242;
  it('no file, a copy that still runs, and a file left by one that is gone', () => {
    expect(g.lockHolder(null, alive)).toEqual({ free: true, stale: false });
    expect(g.lockHolder('{"pid":4242,"since":"2026-12-03T15:13:00Z"}', alive)).toEqual({ free: false, pid: 4242, since: '2026-12-03T15:13:00Z' });
    expect(g.lockHolder('{"pid":4242}', alive)).toEqual({ free: false, pid: 4242, since: null });
    expect(g.lockHolder('{"pid":7}', alive)).toEqual({ free: true, stale: true });
  });
  it('a file that says nothing usable holds nothing', () => {
    for (const text of ['', '{"pid":', '{"pid":"x"}', '{"pid":0}', '{"pid":-4242}', '{"pid":4242.5}', 'null', '[]']) expect(g.lockHolder(text, () => true)).toEqual({ free: true, stale: true });
  });
});

describe('readVerdict: the files on the NAS against what Jellyfin read', () => {
  it('everything read passes; a few missing files warn; below nine in ten fails', () => {
    expect(g.readVerdict(15102, 15102)).toEqual({ level: 'pass', missing: 0, text: '15102 of 15102 files on the NAS read by Jellyfin' });
    expect(g.readVerdict(1837, 1788)).toMatchObject({ level: 'warn', missing: 49 }); // the plays: second parts of split films
    expect(g.readVerdict(100, 90)).toMatchObject({ level: 'warn', missing: 10 });
    expect(g.readVerdict(100, 89)).toEqual({ level: 'fail', missing: 11, text: '89 of 100 files on the NAS read by Jellyfin: 11 missing (11%)' });
    expect(g.readVerdict(15094, 948)).toMatchObject({ level: 'fail', missing: 14146 });
    expect(g.READ_SHARE_MIN).toBe(0.9);
  });
  it('nothing read, nothing on the NAS, and more in Jellyfin than on the NAS', () => {
    expect(g.readVerdict(3, 0)).toMatchObject({ level: 'fail', missing: 3 });
    expect(g.readVerdict(0, 0)).toEqual({ level: 'fail', missing: 0, text: 'no file of its kind found in its folders on the NAS' });
    expect(g.readVerdict(0, 5)).toMatchObject({ level: 'fail' });
    expect(g.readVerdict(10, 12)).toMatchObject({ level: 'pass', missing: 0 }); // files gone from the NAS since the scan
  });
});

// ---------------------------------------------------------------- the scripts against a stand-in Jellyfin

let root: string;
let server: http.Server;
let libs: Lib[];
let posts: string[];
let deletes: string[];
/** What the stand-in does beyond its normal answers, per test. */
let quirks: { createDelayMs?: number; createTwice?: boolean; appearOnTasks?: Lib; scanning?: boolean };

const nasDir = (...p: string[]): string => path.join(root, 'nas', ...p);
const lockFile = (): string => path.join(root, 'logs', 'verify', 'jf-libraries.lock');

beforeEach(async () => {
  root = mkdtempSync(path.join(os.tmpdir(), 'sa7-guards-'));
  mkdirSync(nasDir('share', 'tv', 'مسلسل'), { recursive: true });
  writeFileSync(nasDir('share', 'tv', 'مسلسل', '01.mp4'), 'x');
  writeFileSync(path.join(root, '.env'), 'JELLYFIN_ADMIN_API_KEY=admin-key\n');
  writeFileSync(path.join(root, 'plan.json'), JSON.stringify({ host: 'nas', batches: { '7': [{ name: 'تركي', type: 'tvshows', paths: ['share/tv'] }] } }));
  libs = [];
  posts = [];
  deletes = [];
  quirks = {};
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://x');
    const send = (code: number, body?: unknown): void => {
      res.writeHead(code, { 'content-type': 'application/json' });
      res.end(body === undefined ? '' : JSON.stringify(body));
    };
    req.resume();
    req.on('end', () => {
      if (req.method === 'GET' && url.pathname === '/Library/VirtualFolders') return send(200, libs);
      if (req.method === 'POST' && url.pathname === '/Environment/ValidatePath') return send(204);
      if (req.method === 'GET' && url.pathname === '/ScheduledTasks') {
        if (quirks.appearOnTasks) libs.push(quirks.appearOnTasks);
        return send(200, [{ Key: 'RefreshLibrary', State: quirks.scanning ? 'Running' : 'Idle' }]);
      }
      if (req.method === 'POST' && url.pathname === '/Library/VirtualFolders') {
        posts.push(url.searchParams.get('name') ?? '');
        const create = (): void => {
          // as Jellyfin does: a name that exists gets a number, first 2
          let name = url.searchParams.get('name') ?? '';
          for (let n = 2; libs.some((l) => l.Name === name); n += 1) name = `${url.searchParams.get('name')}${n}`;
          libs.push({ Name: name, CollectionType: url.searchParams.get('collectionType') ?? undefined, Locations: url.searchParams.getAll('paths'), ItemId: `id-${name}` });
        };
        return void setTimeout(() => {
          create();
          if (quirks.createTwice) create();
          send(204);
        }, quirks.createDelayMs ?? 0);
      }
      if (req.method === 'DELETE' && url.pathname === '/Library/VirtualFolders') {
        deletes.push(`${url.searchParams.get('name')}|refresh=${url.searchParams.get('refreshLibrary')}`);
        libs = libs.filter((l) => l.Name !== url.searchParams.get('name'));
        return send(204);
      }
      return send(404, { path: url.pathname });
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
});
afterEach(async () => {
  await new Promise((r) => server.close(r));
  rmSync(root, { recursive: true, force: true });
});

interface Ran {
  code: number | null;
  out: string;
}
function start(script: string, args: string[]): { done: Promise<Ran>; pid: number | undefined } {
  const child = spawn(process.execPath, [path.join(verifyDir, script), ...args], {
    env: { ...process.env, SA7_ROOT: root, JELLYFIN_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, NODE_NO_WARNINGS: '1', SA7_LIBS_POLL_MS: '20', SA7_LIBS_SLOW_WAIT_MS: '200' },
  });
  let out = '';
  child.stdout.on('data', (d: Buffer) => (out += d.toString()));
  child.stderr.on('data', (d: Buffer) => (out += d.toString()));
  return { pid: child.pid, done: new Promise((resolve) => child.on('close', (code) => resolve({ code, out }))) };
}
const batch = (...more: string[]): { done: Promise<Ran>; pid: number | undefined } =>
  start('jf-libraries.mjs', ['--batch=7', `--plan=${path.join(root, 'plan.json')}`, `--nas-root=${path.join(root, 'nas')}`, ...more]);
const until = async (what: () => boolean): Promise<void> => {
  for (let i = 0; i < 400 && !what(); i += 1) await new Promise((r) => setTimeout(r, 25));
  expect(what()).toBe(true);
};

describe('jf-libraries.mjs: a library is never made twice (decision ض)', () => {
  it('alone, it creates the library once and leaves no lock behind', async () => {
    const r = await batch('--apply', '--stop-after=create').done;
    expect(r.out).toContain('"تركي" created');
    expect(r.code).toBe(0);
    expect(libs.map((l) => l.Name)).toEqual(['تركي']);
    expect(libs[0]?.Locations).toEqual([nasDir('share', 'tv')]);
    expect(existsSync(lockFile())).toBe(false);
  });

  it('two copies at once, as on 2026-12-03: the second changes nothing and says who holds the libraries', async () => {
    quirks.createDelayMs = 700;
    const first = batch('--apply', '--stop-after=create');
    await until(() => existsSync(lockFile()));
    const second = await batch('--apply', '--stop-after=create').done;
    expect(second.code).toBe(1);
    expect(second.out).toContain(`another copy of this script is changing the libraries (process ${first.pid},`);
    expect(existsSync(lockFile())).toBe(true); // the first copy's: the second must not take it away
    const one = await first.done;
    expect(one.code).toBe(0);
    expect(posts).toEqual(['تركي']);
    expect(libs.map((l) => l.Name)).toEqual(['تركي']);
    expect(existsSync(lockFile())).toBe(false);
  }, 20_000);

  it('a dry run needs no lock and takes none', async () => {
    mkdirSync(path.dirname(lockFile()), { recursive: true });
    writeFileSync(lockFile(), JSON.stringify({ pid: process.pid, since: 'now' }));
    const r = await batch().done;
    expect(r.out).toContain('Dry run');
    expect(r.code).toBe(0);
    expect(JSON.parse(readFileSync(lockFile(), 'utf8'))).toEqual({ pid: process.pid, since: 'now' });
    expect(posts).toEqual([]);
  });

  it('a lock left by a copy that is gone is taken over, with a word about it', async () => {
    mkdirSync(path.dirname(lockFile()), { recursive: true });
    writeFileSync(lockFile(), JSON.stringify({ pid: 2 ** 22 + 12345, since: '2026-12-03T15:13:00Z' }));
    const r = await batch('--apply', '--stop-after=create').done;
    expect(r.out).toContain('a lock file was left by a copy that is no longer running: taken over');
    expect(r.code).toBe(0);
    expect(libs.map((l) => l.Name)).toEqual(['تركي']);
    expect(existsSync(lockFile())).toBe(false);
  });

  it('a numbered twin anywhere in Jellyfin stops every batch before anything is changed', async () => {
    libs = [lib('هندي', ['\\\\h\\i']), lib('هندي2', ['\\\\h\\i'])];
    const r = await batch('--apply', '--stop-after=create').done;
    expect(r.code).toBe(1);
    expect(r.out).toContain('"هندي2"');
    expect(r.out).toContain('named like "هندي" with a number after it, on the same folders');
    expect(r.out).toContain('"هندي" and "هندي2"');
    expect(r.out).toContain('jf-twins.mjs');
    expect(r.out).toContain('not applied: nothing was changed');
    expect(posts).toEqual([]);
    expect((await batch().done).code).toBe(1); // the dry run says it too
  });

  it('two libraries of one kind on one folder, whatever their names, stop it too; another kind on the folder does not', async () => {
    libs = [lib('أ', ['\\\\h\\x']), lib('صوت', ['\\\\h\\x'], 'music')];
    expect((await batch().done).code).toBe(0);
    libs.push(lib('ب', ['\\\\H\\x\\']));
    const r = await batch().done;
    expect(r.code).toBe(1);
    expect(r.out).toContain('"أ" and "ب"');
    expect(r.out).toContain('two tvshows libraries on the same folder (1 folder(s), first \\\\h\\x)');
  });

  it('a library that appears between the checks and the creation is not asked for again', async () => {
    quirks.appearOnTasks = lib('تركي', [nasDir('share', 'tv')]);
    const r = await batch('--apply', '--stop-after=create').done;
    expect(r.code).toBe(1);
    expect(r.out).toContain('appeared in Jellyfin since the checks above');
    expect(posts).toEqual([]);
    expect(libs.map((l) => l.Name)).toEqual(['تركي']);
  });

  it('a request that reached Jellyfin twice is seen at once, before any scan', async () => {
    quirks.createTwice = true;
    const r = await batch('--apply', '--stop-after=create').done;
    expect(libs.map((l) => l.Name)).toEqual(['تركي', 'تركي2']);
    expect(r.code).toBe(1);
    expect(r.out).toContain('"تركي2"');
    expect(r.out).toContain('the request reached it twice. Do not scan');
    expect(r.out).not.toContain('"تركي" created');
  });
});

describe('jf-twins.mjs: taking a numbered twin out of Jellyfin (decision ز)', () => {
  const twins = (...more: string[]): Promise<Ran> => start('jf-twins.mjs', more).done;
  const pair = (): Lib[] => [lib('تركي', ['\\\\h\\a', '\\\\h\\b']), lib('تركي2', ['\\\\h\\b', '\\\\h\\a']), lib('هندي', ['\\\\h\\i'])];

  it('without --apply it says what it would remove and removes nothing', async () => {
    libs = pair();
    const r = await twins();
    expect(r.out).toContain('"تركي2" is an exact twin of "تركي"');
    expect(r.out).toContain('Dry run');
    expect(r.code).toBe(0);
    expect(deletes).toEqual([]);
    expect(libs).toHaveLength(3);
  });

  it('with --apply it removes the twin only, without starting a scan, and looks again', async () => {
    libs = pair();
    const r = await twins('--apply');
    expect(deletes).toEqual(['تركي2|refresh=false']);
    expect(libs.map((l) => l.Name)).toEqual(['تركي', 'هندي']);
    expect(r.out).toContain('"تركي2" removed');
    expect(r.out).toContain('"تركي" is still there with its 2 folder(s)');
    expect(r.code).toBe(0);
  });

  it('nothing to remove is said plainly', async () => {
    libs = [lib('تركي', ['\\\\h\\a'])];
    const r = await twins('--apply');
    expect(r.out).toContain('no library is named like another with a number after it');
    expect(r.code).toBe(0);
    expect(deletes).toEqual([]);
  });

  it('a twin that is not exact is left alone, with the reason; an exact one beside it is still removed', async () => {
    libs = [...pair(), lib('هندي2', ['\\\\h\\i', '\\\\h\\more'])];
    const r = await twins('--apply');
    expect(deletes).toEqual(['تركي2|refresh=false']);
    expect(r.out).toContain('"هندي2" is NOT removed');
    expect(r.out).toContain('the folders differ: 1 only in "هندي2" (\\\\h\\more), 0 only in "هندي"');
    expect(r.code).toBe(1);
    expect(libs.map((l) => l.Name)).toEqual(['تركي', 'هندي', 'هندي2']);
  });

  it('nothing is removed while Jellyfin scans, or while the batch script is changing the libraries', async () => {
    libs = pair();
    quirks.scanning = true;
    const scanning = await twins('--apply');
    expect(scanning.out).toContain('a library scan is running: wait for it to finish');
    expect(scanning.code).toBe(1);
    quirks.scanning = false;
    mkdirSync(path.dirname(lockFile()), { recursive: true });
    writeFileSync(lockFile(), JSON.stringify({ pid: process.pid, since: 'now' }));
    const locked = await twins('--apply');
    expect(locked.out).toContain('the batch script is changing the libraries');
    expect(locked.code).toBe(1);
    expect(deletes).toEqual([]);
  });

  it('--only names one twin; a name that is no twin is refused', async () => {
    libs = [...pair(), lib('هندي2', ['\\\\h\\i'])];
    const no = await twins('--apply', '--only=هندي');
    expect(no.code).toBe(1);
    expect(no.out).toContain('"هندي" is not a numbered twin in Jellyfin');
    expect(deletes).toEqual([]);
    const r = await twins('--apply', '--only=هندي2');
    expect(deletes).toEqual(['هندي2|refresh=false']);
    expect(r.code).toBe(0);
    expect(libs.map((l) => l.Name)).toEqual(['تركي', 'تركي2', 'هندي']);
  });
});
