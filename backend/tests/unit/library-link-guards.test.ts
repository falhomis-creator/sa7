// Decision ق-05.2 and ق-05.3 — the backend's copy of the library guards (src/libraries/guards.ts)
// must answer exactly as the batch script's (deploy/verify/lib/library-guards.mjs): the two run
// here on the same cases. And the lock file is the script's own, taken and left the same way.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as ts from '../../src/libraries/guards.js';

interface Lib {
  Name: string;
  CollectionType?: string;
  Locations: string[];
}
interface Script {
  samePath(p: string): string;
  numberedTwins(libs: Lib[]): unknown[];
  sharedFolders(libs: Lib[]): unknown[];
  lockHolder(text: string | null, isAlive: (pid: number) => boolean): unknown;
  seasonNamedFolders(names: string[]): string[];
  holdsSeasonsDirectly(names: string[]): boolean;
}
const verifyDir = path.resolve(import.meta.dirname, '../../../deploy/verify');
const mjs = (await import(pathToFileURL(path.join(verifyDir, 'lib/library-guards.mjs')).href)) as Script;

const TR = '\\\\192.168.50.233\\sa7-06\\قسم التركي المترجم';
const lib = (Name: string, Locations: string[], CollectionType: string | null = 'tvshows'): Lib => ({ Name, Locations, ...(CollectionType ? { CollectionType } : {}) });

const LIBRARY_SETS: Lib[][] = [
  [],
  [lib('أ', [`${TR}\\2023`]), lib('ب', [`${TR}\\2024`])],
  // the two pairs of 2026-12-03
  [lib('المسلسلات التركية المترجمة', [`${TR}\\2023`, `${TR}\\2024`]), lib('المسلسلات التركية المترجمة2', [`${TR}\\2024`, `${TR}\\2023\\`])],
  [lib('مسلسلات', ['\\\\h\\s\\a']), lib('مسلسلات2', ['\\\\h\\s\\b']), lib('مسلسلات3', ['//h/s/a'], 'movies')],
  // a name that only ends in a number, or in 1, or in 02: not a twin
  [lib('أفلام 2024', ['\\\\h\\s\\a'], 'movies'), lib('أفلام 20241', ['\\\\h\\s\\b'], 'movies'), lib('قناة', ['x']), lib('قناة1', ['y']), lib('قناة02', ['z'])],
  // the same folder in two libraries: of one kind, of two kinds, of no kind
  [lib('أ', ['\\\\h\\s\\a', '\\\\h\\s\\b']), lib('ب', ['\\\\H\\S\\B\\']), lib('ج', ['\\\\h\\s\\a'], 'movies'), lib('د', ['\\\\h\\s\\q'], null), lib('هـ', ['//h/s/q'], null)],
];
const NAME_SETS: string[][] = [
  [],
  ['S1', 'S2', 's03', 'Season 4', 'SE5', 'saison 6', 'S 7', 'S.8', 'S-9', 'S_10'],
  ['الموسم 1', 'موسم ٢', 'الجزء الثاني', 'جزء 3', 'الموسم الأول'],
  ['S5', 'S6', 'Extras'],
  ['S5', 'Extras', 'صور', 'ملفات'],
  ['2023', '2024', 'وادي الذئاب', 'S100', 'Season', 'S1 مدبلج', 'الجزء', 'الموسم ١٢٣'],
  ['01', '02', '03'],
  [' S1 ', 'Specials'],
];

describe('the backend guards answer as the script guards', () => {
  it('paths: one spelling for comparing', () => {
    for (const p of ['\\\\H\\S\\A\\', '//h/s/a', '\\\\h\\s\\a\\\\', 'C:/Media/أفلام/', TR]) expect(ts.samePath(p), p).toBe(mjs.samePath(p));
  });

  it('numbered twins and shared folders, set by set', () => {
    for (const [i, libs] of LIBRARY_SETS.entries()) {
      expect(ts.numberedTwins(libs), `twins of set ${i}`).toEqual(mjs.numberedTwins(libs));
      expect(ts.sharedFolders(libs), `shared folders of set ${i}`).toEqual(mjs.sharedFolders(libs));
    }
    // and the cases are not all empty
    expect(ts.numberedTwins(LIBRARY_SETS[2] as Lib[])).toHaveLength(1);
    expect(ts.numberedTwins(LIBRARY_SETS[3] as Lib[])).toHaveLength(2);
    expect(ts.numberedTwins(LIBRARY_SETS[4] as Lib[])).toHaveLength(0);
    expect(ts.sharedFolders(LIBRARY_SETS[5] as Lib[]).map((s) => `${s.a}+${s.b}`)).toEqual(['أ+ب', 'د+هـ']);
  });

  it('season folders, list by list', () => {
    for (const [i, names] of NAME_SETS.entries()) {
      expect(ts.seasonNamedFolders(names), `season names of list ${i}`).toEqual(mjs.seasonNamedFolders(names));
      expect(ts.holdsSeasonsDirectly(names), `verdict of list ${i}`).toBe(mjs.holdsSeasonsDirectly(names));
    }
    expect(NAME_SETS.map((n) => ts.holdsSeasonsDirectly(n))).toEqual([false, true, true, true, false, false, false, true]);
  });

  it('the lock file: who holds it', () => {
    const texts = [null, '', '{', 'null', '{}', '{"pid":"x"}', '{"pid":-4}', '{"pid":4321}', '{"pid":4321,"since":"2026-12-06T01:00:00.000Z","batch":7}', '{"pid":77,"since":5}'];
    for (const text of texts) {
      for (const isAlive of [() => true, () => false, (pid: number) => pid === 4321]) {
        expect(ts.lockHolder(text, isAlive), String(text)).toEqual(mjs.lockHolder(text, isAlive));
      }
    }
    expect(ts.lockHolder('{"pid":4321,"since":"2026-12-06T01:00:00.000Z"}', () => true)).toEqual({ free: false, pid: 4321, since: '2026-12-06T01:00:00.000Z' });
  });

  it('related: the same folder, inside it, or around it; never a folder that only starts with the same letters', () => {
    expect(ts.related(`${TR}\\2023`, `${TR}\\2023\\`)).toBe(true);
    expect(ts.related(`${TR}\\2023\\مسلسل`, `${TR}\\2023`)).toBe(true);
    expect(ts.related(TR, `${TR}\\2023`)).toBe(true);
    expect(ts.related(`${TR}\\2023`, `${TR}\\2024`)).toBe(false);
    expect(ts.related(`${TR}\\20234`, `${TR}\\2023`)).toBe(false);
  });
});

describe('LibrariesLock: logs\\verify\\jf-libraries.lock, shared with jf-libraries.mjs --apply', () => {
  let dir: string;
  let file: string;
  const NOW = Date.parse('2026-12-06T02:00:00Z');
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'sa7-lock-'));
    file = path.join(dir, 'logs', 'verify', 'jf-libraries.lock');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('takes a free lock (making its folder), writes what the script reads, and leaves it', () => {
    const lock = new ts.LibrariesLock(file, () => true, 500);
    expect(lock.take('admin-link', NOW)).toBeNull();
    expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual({ pid: 500, since: '2026-12-06T02:00:00.000Z', batch: 'admin-link' });
    // the script, asking who holds it
    expect(mjs.lockHolder(readFileSync(file, 'utf8'), () => true)).toEqual({ free: false, pid: 500, since: '2026-12-06T02:00:00.000Z' });
    lock.release();
    expect(existsSync(file)).toBe(false);
    lock.release(); // twice is nothing
  });

  it('refuses while the script holds it, and never removes the script\'s file', () => {
    const lock = new ts.LibrariesLock(file, (pid) => pid === 9001, 500);
    expect(lock.take('x', NOW)).toBeNull();
    lock.release();
    writeFileSync(file, JSON.stringify({ pid: 9001, since: '2026-12-06T01:59:00.000Z', batch: 7 }));
    expect(lock.take('admin-link', NOW)).toEqual({ free: false, pid: 9001, since: '2026-12-06T01:59:00.000Z' });
    lock.release();
    expect(JSON.parse(readFileSync(file, 'utf8')).pid).toBe(9001);
  });

  it('takes over a file left by a copy that is gone, or cut short while written', () => {
    const lock = new ts.LibrariesLock(file, () => false, 500);
    expect(lock.take('x', NOW)).toBeNull();
    lock.release();
    for (const left of [JSON.stringify({ pid: 9001, since: 'x', batch: 7 }), '{"pid":90']) {
      writeFileSync(file, left);
      expect(lock.take('admin-link', NOW), left).toBeNull();
      expect(JSON.parse(readFileSync(file, 'utf8')).pid).toBe(500);
      lock.release();
    }
  });
});
