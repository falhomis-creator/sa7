// Decision ق-02 — nas/watch.ts: folders on the NAS that hold media and belong to no Jellyfin library.
// Most of it on a NAS made of an object in memory (no disk: the same on Windows and Linux); the real
// listing once, on a folder that is removed after everything on it is closed.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { nightlyCleanup } from '../../src/db/housekeeping.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import {
  applyLook, cleanIgnore, cleanShares, DEFAULT_IGNORE, DEFAULT_SHARES, GONE_KEEP_DAYS, isMediaFile, LIST_TIMEOUT_MS, listDir, lookForUnlinked, nasKey, NasWatcher, readName, readWatchSettings,
  SCANS_KEEP, SKIP_DIR, type DirEntry, type Library,
} from '../../src/nas/watch.js';

// ------------------------------------------------------------------ a NAS in memory
type Tree = { [name: string]: Tree | 1 };
const ROOT = '//nas';

function fakeNas(tree: Tree) {
  const calls: string[] = [];
  const broken = new Set<string>();
  const list = async (p: string): Promise<DirEntry[]> => {
    calls.push(p);
    if (broken.has(p)) throw Object.assign(new Error('no answer'), { code: 'ETIMEDOUT' });
    let at: Tree | 1 | undefined = tree;
    for (const seg of p.slice(ROOT.length + 1).split('/')) at = at === 1 || at === undefined ? undefined : at[seg];
    if (at === undefined || at === 1) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    return Object.entries(at).map(([name, v]) => ({ name, dir: v !== 1 }));
  };
  return { calls, broken, list };
}
const lib = (name: string, ...locations: string[]): Library => ({ name, locations: locations.map((l) => `\\\\192.168.50.233\\${l.replace(/\//g, '\\')}`) });
const look = (nas: ReturnType<typeof fakeNas>, shares: string[], libraries: Library[], o: Partial<Parameters<typeof lookForUnlinked>[0]> = {}) =>
  lookForUnlinked({ nasRoot: ROOT, sep: '/', shares, libraries, list: nas.list, ...o });

/** The Indian series as on the server: a library on each year folder. */
const indian = (extra: Tree = {}): Tree => ({
  'sa7-04': {
    مسلسلات: {
      'المسلسلات الهندية': {
        2020: { 'مسلسل أ': { 'e1.mkv': 1 } },
        2022: { 'مسلسل ب': { 'e1.mp4': 1 } },
        ...extra,
      },
    },
  },
});
const INDIAN = lib('المسلسلات الهندية', 'sa7-04/مسلسلات/المسلسلات الهندية/2020', 'sa7-04/مسلسلات/المسلسلات الهندية/2022');

describe('names and keys', () => {
  it('a film or a sound file by its name, as the full audit tells them (the same lists)', async () => {
    const audit = (await import(pathToFileURL(path.resolve(import.meta.dirname, '../../../deploy/verify/lib/audit-core.mjs')).href)) as {
      fileKind: (n: string) => string | null;
      VIDEO_EXT: Set<string>;
      AUDIO_EXT: Set<string>;
      UNSUPPORTED_EXT: Set<string>;
      INCOMPLETE_EXT: Set<string>;
      SKIP_DIR: RegExp;
    };
    const exts = new Set([...audit.VIDEO_EXT, ...audit.AUDIO_EXT, ...audit.UNSUPPORTED_EXT, ...audit.INCOMPLETE_EXT, 'txt', 'jpg', 'nfo', 'srt', 'exe', 'apk', '']);
    for (const e of exts) {
      const name = e ? `ملف.${e}` : 'ملف';
      const kind = audit.fileKind(name);
      expect(isMediaFile(name), name).toBe(kind === 'video' || kind === 'audio' || kind === 'both');
    }
    expect(isMediaFile('Film.MKV')).toBe(true);
    expect(isMediaFile('.mkv')).toBe(false); // a name that is only an extension
    expect(isMediaFile('film.mkv.part')).toBe(false);
    expect(SKIP_DIR.source).toBe(audit.SKIP_DIR.source);
    expect(SKIP_DIR.flags).toBe(audit.SKIP_DIR.flags);
  });

  it('one key however the folder is spelled: the address or a name for the NAS, either slash, any case', () => {
    const want = 'sa7-04/مسلسلات/2027';
    expect(nasKey('\\\\192.168.50.233\\SA7-04\\مسلسلات\\2027', '\\\\192.168.50.233')).toBe(want);
    expect(nasKey('\\\\QNAP\\sa7-04\\مسلسلات\\2027\\', '\\\\192.168.50.233')).toBe(want);
    expect(nasKey('//nas/sa7-04/مسلسلات/2027', '//nas')).toBe(want);
    expect(nasKey('/srv/nas/sa7-04/مسلسلات/2027', '/srv/nas')).toBe(want);
    // a library folder on the server's own disk is not on the NAS
    expect(nasKey('C:\\media\\films', '\\\\192.168.50.233')).toBeNull();
    expect(nasKey('/var/lib/films', '//nas')).toBeNull();
    // a root is a whole folder name: "nas2" is another host, "nasty" another folder
    expect(nasKey('//nas2/sa7-04/x', '//nas')).toBe('sa7-04/x');
    expect(nasKey('/srv/nasty/sa7-04/x', '/srv/nas')).toBeNull();
    // the host alone, or the root alone, is no folder
    expect(nasKey('\\\\192.168.50.233', '\\\\192.168.50.233')).toBeNull();
    expect(nasKey('\\\\QNAP\\', '\\\\192.168.50.233')).toBeNull();
    // composed and decomposed letters are the same folder
    expect(nasKey('//nas/s/أفلام'.normalize('NFD'), '//nas')).toBe('s/أفلام'.normalize('NFC'));
  });

  it('a name as people read it: tatweel, direction marks, case and extra spaces do not count', () => {
    const tatweel = String.fromCharCode(0x0640);
    const rlm = String.fromCharCode(0x200f);
    expect(readName(`  قســم${tatweel}  الجوال${rlm} `.replace(/ـ/g, tatweel))).toBe(readName('قسم الجوال'));
    expect(readName('NVR')).toBe('nvr');
    expect(readName('قسم الجوال')).not.toBe(readName('قسم الجوّال'));
  });
});

describe('the look', () => {
  it('a year folder added beside linked ones is found, with its files and the library of its neighbours; a library folder is never opened', async () => {
    const nas = fakeNas(indian({ 2027: { 'مسلسل ج': { 'الموسم 1': { 'e1.mkv': 1, 'e2.mkv': 1, 'poster.jpg': 1 }, 'e0.avi': 1 } } }));
    const r = await look(nas, ['sa7-04'], [INDIAN]);
    expect(r.found).toEqual([
      { key: 'sa7-04/مسلسلات/المسلسلات الهندية/2027', path: '//nas/sa7-04/مسلسلات/المسلسلات الهندية/2027', name: '2027', share: 'sa7-04', mediaFiles: 3, countedAll: true, siblingLibrary: 'المسلسلات الهندية' },
    ]);
    expect(nas.calls.some((c) => c.includes('/2020') || c.includes('/2022'))).toBe(false);
    expect(r.sharesComplete).toEqual(['sa7-04']);
    expect(r.unreadable).toEqual([]);
    expect(r.cut).toBe(false);
    expect([...r.listed].sort()).toEqual(['sa7-04', 'sa7-04/مسلسلات', 'sa7-04/مسلسلات/المسلسلات الهندية', 'share:sa7-04'].sort());
    // the three folders that lead to the libraries, and the three of the new one
    expect(r.foldersRead).toBe(6);
  });

  it('nothing is found for a folder without media, a system folder, or files lying beside the folders', async () => {
    const nas = fakeNas(
      indian({
        2028: { 'قريباً': { 'readme.txt': 1, 'film.mkv.part': 1, 'disc.iso': 1 } },
        '@Recycle': { 'old.mkv': 1 },
        '.@__thumb': { 'x.mp4': 1 },
        'loose.mkv': 1,
      }),
    );
    const r = await look(nas, ['sa7-04'], [INDIAN]);
    expect(r.found).toEqual([]);
    expect(nas.calls.some((c) => c.includes('@Recycle') || c.includes('.@__thumb'))).toBe(false);
    // a file beside the folders is not taken for a folder
    expect(nas.calls.some((c) => c.includes('loose.mkv'))).toBe(false);
    expect(r.unreadable).toEqual([]);
    expect([...r.unsure]).toEqual([]);
    // inside a found folder too, a system folder is not counted
    const nas2 = fakeNas(indian({ 2027: { 'a.mkv': 1, '#recycle': { 'b.mkv': 1 }, '$RECYCLE.BIN': { 'c.mkv': 1 } } }));
    expect((await look(nas2, ['sa7-04'], [INDIAN])).found[0]?.mediaFiles).toBe(1);
  });

  it('a new section at the top of a share, and a section two levels down, each the highest folder no library holds', async () => {
    const tree = indian();
    (tree['sa7-04'] as Tree)['قسم جديد'] = { أ: { 'a.mp3': 1 }, ب: { 'b.mp3': 1 } };
    ((tree['sa7-04'] as Tree)['مسلسلات'] as Tree)['مسلسلات كورية'] = { 2026: { س: { '1.mkv': 1 } } };
    const r = await look(fakeNas(tree), ['sa7-04'], [INDIAN]);
    expect(r.found.map((f) => [f.key, f.mediaFiles, f.siblingLibrary])).toEqual([
      ['sa7-04/قسم جديد', 2, null],
      // beside the folder that leads to the Indian years, not beside a library folder
      ['sa7-04/مسلسلات/مسلسلات كورية', 1, null],
    ]);
  });

  it('a share with no library at all is itself the folder; a share that is a library folder is left alone', async () => {
    const nas = fakeNas({ 'sa7-03': { أفلام: { 'a.mkv': 1 } }, 'sa7-09': { 'x.mkv': 1 }, 'sa7-10': {} });
    const r = await look(nas, ['sa7-03', 'sa7-09', 'sa7-10'], [lib('كل شيء', 'sa7-09')]);
    expect(r.found).toEqual([{ key: 'sa7-03', path: '//nas/sa7-03', name: 'sa7-03', share: 'sa7-03', mediaFiles: 1, countedAll: true, siblingLibrary: null }]);
    expect(nas.calls.some((c) => c.includes('sa7-09'))).toBe(false);
    expect(r.sharesComplete.sort()).toEqual(['sa7-03', 'sa7-09', 'sa7-10']);
    expect(r.listed.has('share:sa7-03')).toBe(true);
  });

  it('libraries spelled another way are the same folders: the NAS by name, capitals, decomposed letters', async () => {
    // the share is "SA7-04" on this NAS, and written "sa7-04" nowhere
    const nas = fakeNas({ 'SA7-04': indian({ 2027: { 'a.mkv': 1 } })['sa7-04'] as Tree });
    const odd: Library = { name: 'هندي', locations: ['//QNAP/SA7-04/مسلسلات/المسلسلات الهندية/2020'.normalize('NFD'), '\\\\qnap\\sa7-04\\مسلسلات\\المسلسلات الهندية\\2022\\'] };
    const r = await look(nas, ['SA7-04'], [odd, { name: 'محلي', locations: ['C:\\films'] }]);
    expect(r.found.map((f) => f.key)).toEqual(['sa7-04/مسلسلات/المسلسلات الهندية/2027']);
    expect(r.found[0]?.path).toBe('//nas/SA7-04/مسلسلات/المسلسلات الهندية/2027');
    expect(r.sharesComplete).toEqual(['sa7-04']);
  });

  it('two libraries beside a folder are both named, in order', async () => {
    const nas = fakeNas({ s: { أ: { 'a.mkv': 1 }, ب: { 'b.mkv': 1 }, ج: { 'c.mkv': 1 } } });
    const r = await look(nas, ['s'], [lib('ياء', 's/أ'), lib('ألف', 's/ب'), lib('ياء', 's/أ')]);
    expect(r.found[0]?.siblingLibrary).toBe('ألف، ياء');
  });

  it('a folder that is only seen to be there is not opened', async () => {
    const nas = fakeNas(indian({ 2027: { 'a.mkv': 1 }, 'قسم الجوال': { 'x.mp4': 1 } }));
    const r = await look(nas, ['sa7-04'], [INDIAN], { skipCount: (_k, name) => name === 'قسم الجوال' });
    expect(r.found.map((f) => [f.name, f.mediaFiles])).toEqual([['2027', 1], ['قسم الجوال', null]]);
    expect(nas.calls.some((c) => c.endsWith('قسم الجوال'))).toBe(false);
  });

  it('the count stops at its ceiling and says "more than"', async () => {
    const many: Tree = {};
    for (let i = 0; i < 10; i++) many[`مسلسل ${i}`] = { 'e.mkv': 1 };
    const nas = fakeNas(indian({ 2027: many }));
    const r = await look(nas, ['sa7-04'], [INDIAN], { limits: { countDirs: 4 } });
    // the folder itself and three of the ten inside it
    expect(r.found[0]).toMatchObject({ mediaFiles: 3, countedAll: false });
    expect(r.cut).toBe(false);
    expect(r.sharesComplete).toEqual(['sa7-04']);
    const whole = await look(fakeNas(indian({ 2027: many })), ['sa7-04'], [INDIAN], { limits: { countDirs: 11 } });
    expect(whole.found[0]).toMatchObject({ mediaFiles: 10, countedAll: true });
  });

  it('the whole look stops at its ceiling: what it did not reach is neither found nor concluded', async () => {
    const tree = indian({ 2027: { أ: { 'a.mkv': 1 }, ب: { 'b.mkv': 1 } }, 2028: { 'c.mkv': 1 } });
    const r = await look(fakeNas(tree), ['sa7-04', 'sa7-05'], [INDIAN, lib('x', 'sa7-05/a/b')], { limits: { totalDirs: 4 } });
    // three folders to reach the years, one more: the count of 2027 was cut after its first folder,
    // before any file was met, and 2028 was not opened at all
    expect(r.cut).toBe(true);
    expect(r.foldersRead).toBe(4);
    expect(r.found).toEqual([]);
    expect([...r.unsure]).toEqual(['sa7-04/مسلسلات/المسلسلات الهندية/2027', 'sa7-04/مسلسلات/المسلسلات الهندية/2028']);
    expect(r.sharesComplete).toEqual([]);
    expect(r.listed.has('sa7-05')).toBe(false);
  });

  it('the time ceiling stops it too', async () => {
    let now = 0;
    const nas = fakeNas(indian({ 2027: { 'a.mkv': 1 } }));
    const slow = async (p: string) => {
      now += 400;
      return nas.list(p);
    };
    const r = await lookForUnlinked({ nasRoot: ROOT, sep: '/', shares: ['sa7-04'], libraries: [INDIAN], list: slow, now: () => now, limits: { totalMs: 1000 } });
    expect(r.cut).toBe(true);
    expect(r.foldersRead).toBe(3);
    expect(r.sharesComplete).toEqual([]);
  });

  it('a folder that does not answer is named; its share is not "read whole"; the rest goes on', async () => {
    const tree = indian({ 2027: { 'a.mkv': 1 } });
    tree['sa7-05'] = { SA7: { قسم: { 'a.mp3': 1 }, مكتبة: { 'b.mp3': 1 } } };
    const nas = fakeNas(tree);
    nas.broken.add('//nas/sa7-04/مسلسلات');
    const r = await look(nas, ['sa7-04', 'sa7-05', 'sa7-06'], [INDIAN, lib('م', 'sa7-05/SA7/مكتبة'), lib('غ', 'sa7-06/x/y')]);
    expect(r.unreadable).toEqual([
      { path: '//nas/sa7-04/مسلسلات', error: 'ETIMEDOUT' },
      { path: '//nas/sa7-06', error: 'ENOENT' },
    ]);
    expect(r.found.map((f) => f.key)).toEqual(['sa7-05/sa7/قسم']);
    expect(r.sharesComplete).toEqual(['sa7-05']);
    expect(r.listed.has('sa7-04')).toBe(true);
    expect(r.listed.has('sa7-04/مسلسلات')).toBe(false);
    expect(r.cut).toBe(false);
  });

  it('a found folder that does not answer is not concluded about; one inside it is only not counted', async () => {
    const nas = fakeNas(indian({ 2027: { أ: { 'a.mkv': 1 }, ب: { 'b.mkv': 1 } }, 2028: { 'c.mkv': 1 } }));
    nas.broken.add('//nas/sa7-04/مسلسلات/المسلسلات الهندية/2028');
    nas.broken.add('//nas/sa7-04/مسلسلات/المسلسلات الهندية/2027/ب');
    const r = await look(nas, ['sa7-04'], [INDIAN]);
    expect(r.found.map((f) => [f.name, f.mediaFiles, f.countedAll])).toEqual([['2027', 1, false]]);
    expect([...r.unsure]).toEqual(['sa7-04/مسلسلات/المسلسلات الهندية/2028']);
    // every folder that leads to a library was read: the share is read whole
    expect(r.sharesComplete).toEqual(['sa7-04']);
  });

  it('a share without a library, already known: seen to be there by listing it, since no parent lists it', async () => {
    const nas = fakeNas({ 'sa7-03': { 'a.mkv': 1 } });
    const there = await look(nas, ['sa7-03'], [INDIAN], { skipCount: () => true });
    expect(there.found.map((f) => [f.key, f.mediaFiles])).toEqual([['sa7-03', null]]);
    expect(there.sharesComplete).toEqual(['sa7-03']);
    nas.broken.add('//nas/sa7-03');
    const silent = await look(nas, ['sa7-03'], [INDIAN], { skipCount: () => true });
    expect(silent.found).toEqual([]);
    expect(silent.listed.size).toBe(0);
    expect(silent.sharesComplete).toEqual([]);
    expect(silent.unreadable).toEqual([{ path: '//nas/sa7-03', error: 'ETIMEDOUT' }]);
  });

  it('a share without a library cut before its count: nothing is concluded, and it is not "read whole"', async () => {
    const nas = fakeNas({ 'sa7-03': { عميق: { 'a.mkv': 1 } } });
    const r = await look(nas, ['sa7-03'], [INDIAN], { limits: { totalDirs: 2 } });
    // the listing that sees it is there, and its own folder: the file is one folder further
    expect(r.foldersRead).toBe(2);
    expect(r.found).toEqual([]);
    expect([...r.unsure]).toEqual(['sa7-03']);
    expect(r.sharesComplete).toEqual([]);
    expect(r.listed.size).toBe(0);
    // with a folder inside that does not answer and no file met: the same
    const nas2 = fakeNas({ 'sa7-03': { عميق: { 'a.mkv': 1 } } });
    nas2.broken.add('//nas/sa7-03/عميق');
    const r2 = await look(nas2, ['sa7-03'], [INDIAN]);
    expect([...r2.unsure]).toEqual(['sa7-03']);
    expect(r2.sharesComplete).toEqual([]);
  });

  it('a share without a library that does not answer is unread, not empty', async () => {
    const nas = fakeNas({ 'sa7-03': { 'a.mkv': 1 } });
    nas.broken.add('//nas/sa7-03');
    const r = await look(nas, ['sa7-03'], [INDIAN]);
    expect(r.found).toEqual([]);
    expect(r.listed.size).toBe(0);
    expect(r.sharesComplete).toEqual([]);
    expect(r.unreadable).toHaveLength(1);
  });
});

describe('the real listing', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'sa7-nas-'));
  });
  // nothing is left open on it: listDir reads names and closes (Windows refuses to remove a folder in use)
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('names of files and folders; a missing folder is refused with its reason', async () => {
    mkdirSync(path.join(dir, 'sa7-04', 'مسلسلات', '2020', 'مسلسل'), { recursive: true });
    mkdirSync(path.join(dir, 'sa7-04', 'مسلسلات', '2027', 'جديد'), { recursive: true });
    writeFileSync(path.join(dir, 'sa7-04', 'مسلسلات', '2020', 'مسلسل', 'e1.mkv'), 'x');
    writeFileSync(path.join(dir, 'sa7-04', 'مسلسلات', '2027', 'جديد', 'e1.mkv'), 'x');
    writeFileSync(path.join(dir, 'sa7-04', 'مسلسلات', '2027', 'e0.mp4'), 'x');
    const list = listDir();
    expect((await list(path.join(dir, 'sa7-04', 'مسلسلات', '2027'))).sort((a, b) => (a.name < b.name ? -1 : 1))).toEqual([
      { name: 'e0.mp4', dir: false },
      { name: 'جديد', dir: true },
    ]);
    await expect(list(path.join(dir, 'nothing'))).rejects.toMatchObject({ code: 'ENOENT' });
    // the whole look on a real folder, with the separator of this machine
    const r = await lookForUnlinked({ nasRoot: dir, sep: path.sep, shares: ['sa7-04'], libraries: [{ name: 'هندي', locations: [path.join(dir, 'sa7-04', 'مسلسلات', '2020')] }], list });
    expect(r.found).toEqual([
      { key: 'sa7-04/مسلسلات/2027', path: path.join(dir, 'sa7-04', 'مسلسلات', '2027'), name: '2027', share: 'sa7-04', mediaFiles: 2, countedAll: true, siblingLibrary: 'هندي' },
    ]);
    expect(r.sharesComplete).toEqual(['sa7-04']);
  });

  it('a folder that does not answer in time is refused, and the look is not held', async () => {
    expect(LIST_TIMEOUT_MS).toBe(15_000);
    const never = () => new Promise<never>(() => undefined);
    const list = listDir(20, never);
    const t0 = Date.now();
    await expect(list(dir)).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

// ------------------------------------------------------------------ what a look leaves in the database
let db: Db;
beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db);
});
afterEach(() => db.close());

const folders = () =>
  (db.prepare('SELECT path_key, status, origin, media_files, counted_all, sibling_library, gone_at FROM nas_folders ORDER BY path_key').all() as Record<string, unknown>[]).map((r) => ({ ...r }));
const statuses = () => Object.fromEntries((db.prepare('SELECT name, status, gone_at FROM nas_folders ORDER BY id').all() as { name: string; status: string; gone_at: number | null }[]).map((r) => [r.name, r.gone_at === null ? r.status : `${r.status} (gone)`]));
const S = 1_800_000_000;

describe('applyLook', () => {
  const run = async (tree: Tree, o: { shares?: string[]; ignore?: string[]; nowS?: number; libraries?: Library[]; broken?: string[]; limits?: { totalDirs?: number } } = {}) => {
    const nas = fakeNas(tree);
    for (const b of o.broken ?? []) nas.broken.add(b);
    const ignore = o.ignore ?? [];
    const names = new Set(ignore.map(readName));
    const status = new Map((db.prepare('SELECT path_key, status FROM nas_folders').all() as { path_key: string; status: string }[]).map((x) => [x.path_key, x.status]));
    const r = await look(nas, o.shares ?? ['sa7-04'], o.libraries ?? [INDIAN], {
      skipCount: (key, name) => (status.has(key) ? status.get(key) !== 'new' : names.has(readName(name))),
      ...(o.limits ? { limits: o.limits } : {}),
    });
    return { r, nas, applied: applyLook(db, r, { shares: o.shares ?? ['sa7-04'], ignore, nowS: o.nowS ?? S }) };
  };

  it('the first look of a share: what is there is known, with no alert (the owner\'s decision 3); later a new folder is an alert', async () => {
    const first = await run(indian({ 'وادي الذئاب': { 'a.mkv': 1 } }));
    expect(first.applied).toEqual({ foundNew: 0, gone: 0 });
    expect(folders()).toEqual([{ path_key: 'sa7-04/مسلسلات/المسلسلات الهندية/وادي الذئاب', status: 'known', origin: 'baseline', media_files: 1, counted_all: 1, sibling_library: 'المسلسلات الهندية', gone_at: null }]);
    expect(db.prepare('SELECT share, baseline_at FROM nas_shares').all()).toEqual([{ share: 'sa7-04', baseline_at: S }]);

    const second = await run(indian({ 'وادي الذئاب': { 'a.mkv': 1, 'b.mkv': 1 }, 2027: { 'a.mkv': 1 } }), { nowS: S + 86_400 });
    expect(second.applied).toEqual({ foundNew: 1, gone: 0 });
    expect(statuses()).toEqual({ 'وادي الذئاب': 'known', 2027: 'new' });
    // the known one was only seen to be there: not opened, its count as it was
    expect(second.nas.calls.some((c) => c.endsWith('وادي الذئاب'))).toBe(false);
    expect(db.prepare("SELECT media_files, first_seen_at, last_seen_at FROM nas_folders WHERE name = 'وادي الذئاب'").get()).toEqual({ media_files: 1, first_seen_at: S, last_seen_at: S + 86_400 });
    expect(db.prepare("SELECT origin, first_seen_at FROM nas_folders WHERE name = '2027'").get()).toEqual({ origin: 'scan', first_seen_at: S + 86_400 });
    // the baseline is the first one, not moved by later looks
    expect(db.prepare('SELECT baseline_at FROM nas_shares').get()).toEqual({ baseline_at: S });
  });

  it('a folder that waits is counted again at every look', async () => {
    await run(indian());
    await run(indian({ 2027: { 'a.mkv': 1 } }));
    await run(indian({ 2027: { 'a.mkv': 1, 'b.mkv': 1, س: { 'c.mkv': 1 } } }), { nowS: S + 60 });
    expect(db.prepare("SELECT media_files, last_seen_at FROM nas_folders WHERE name = '2027'").get()).toEqual({ media_files: 3, last_seen_at: S + 60 });
  });

  it('a share not read whole the first night has no baseline: the next night still alerts for nothing', async () => {
    const tree = indian({ 2027: { 'a.mkv': 1 } });
    tree['sa7-05'] = { SA7: { قسم: { 'a.mp3': 1 }, مكتبة: { 'b.mp3': 1 }, آخر: { عميق: { لب: { 'x.mp3': 1 } } } } };
    const libs = [INDIAN, lib('م', 'sa7-05/SA7/مكتبة'), lib('ع', 'sa7-05/SA7/آخر/عميق/لب')];
    // night 1: a folder of sa7-05 that leads to a library does not answer
    await run(tree, { shares: ['sa7-04', 'sa7-05'], libraries: libs, broken: ['//nas/sa7-05/SA7/آخر'] });
    expect(db.prepare('SELECT share FROM nas_shares ORDER BY share').all()).toEqual([{ share: 'sa7-04' }]);
    expect(statuses()).toEqual({ 2027: 'known', قسم: 'known' });
    // night 2: everything answers; a folder nobody saw before is in a share read whole for the first time
    ((tree['sa7-05'] as Tree)['SA7'] as Tree)['قسم ثانٍ'] = { 'y.mp3': 1 };
    const n2 = await run(tree, { shares: ['sa7-04', 'sa7-05'], libraries: libs, nowS: S + 86_400 });
    expect(n2.applied.foundNew).toBe(0);
    expect(statuses()).toEqual({ 2027: 'known', قسم: 'known', 'قسم ثانٍ': 'known' });
    // night 3: from now on a new folder there is an alert
    ((tree['sa7-05'] as Tree)['SA7'] as Tree)['قسم ثالث'] = { 'z.mp3': 1 };
    expect((await run(tree, { shares: ['sa7-04', 'sa7-05'], libraries: libs, nowS: S + 2 * 86_400 })).applied.foundNew).toBe(1);
    expect(statuses()['قسم ثالث']).toBe('new');
  });

  it('a look cut by its ceiling gives no baseline either', async () => {
    await run(indian({ 2027: { أ: { 'a.mkv': 1 } } }), { limits: { totalDirs: 4 } });
    expect(db.prepare('SELECT count(*) AS n FROM nas_shares').get()).toEqual({ n: 0 });
  });

  it('a folder the owner\'s list names is ignored and not opened, wherever it is and however it is spelled', async () => {
    await run(indian());
    const tatweel = String.fromCharCode(0x0640);
    const r = await run(indian({ [`قسم   الجو${tatweel}ال`]: { 'a.mp4': 1 }, NVR: { 'cam.mp4': 1 }, 2027: { 'a.mkv': 1 } }), { ignore: ['قسم الجوال', 'nvr'] });
    expect(r.applied.foundNew).toBe(1);
    expect(db.prepare('SELECT name, status, origin, media_files FROM nas_folders ORDER BY name').all()).toEqual([
      { name: '2027', status: 'new', origin: 'scan', media_files: 1 },
      { name: 'NVR', status: 'ignored', origin: 'rule', media_files: 0 },
      { name: `قسم   الجو${tatweel}ال`, status: 'ignored', origin: 'rule', media_files: 0 },
    ]);
    expect(r.nas.calls.some((c) => c.endsWith('NVR') || c.includes('الجو'))).toBe(false);
  });

  it('linked, moved or deleted: the alert goes by itself; unlinked again, it comes back as it was', async () => {
    await run(indian());
    await run(indian({ 2027: { 'a.mkv': 1 }, 2028: { 'b.mkv': 1 } }));
    db.prepare("UPDATE nas_folders SET status = 'ignored' WHERE name = '2028'").run();
    // 2027 gets its library; 2028 is deleted from the NAS
    const linked = lib('المسلسلات الهندية', 'sa7-04/مسلسلات/المسلسلات الهندية/2020', 'sa7-04/مسلسلات/المسلسلات الهندية/2022', 'sa7-04/مسلسلات/المسلسلات الهندية/2027');
    const r = await run(indian({ 2027: { 'a.mkv': 1 } }), { libraries: [linked], nowS: S + 50 });
    expect(r.applied).toEqual({ foundNew: 0, gone: 2 });
    const goneRows = [
      { name: '2027', status: 'new', gone_at: S + 50 },
      { name: '2028', status: 'ignored', gone_at: S + 50 },
    ];
    expect(db.prepare('SELECT name, status, gone_at FROM nas_folders ORDER BY name').all()).toEqual(goneRows);
    // gone once: the next look does not count it again, nor move the time it went
    expect((await run(indian({ 2027: { 'a.mkv': 1 } }), { libraries: [linked], nowS: S + 70 })).applied).toEqual({ foundNew: 0, gone: 0 });
    expect(db.prepare('SELECT name, status, gone_at FROM nas_folders ORDER BY name').all()).toEqual(goneRows);
    // the library loses the folder again, and 2028 is copied back
    const back = await run(indian({ 2027: { 'a.mkv': 1, 'c.mkv': 1 }, 2028: { 'b.mkv': 1 } }), { nowS: S + 99 });
    expect(back.applied).toEqual({ foundNew: 0, gone: 0 });
    expect(db.prepare('SELECT name, status, gone_at, media_files FROM nas_folders ORDER BY name').all()).toEqual([
      { name: '2027', status: 'new', gone_at: null, media_files: 2 },
      { name: '2028', status: 'ignored', gone_at: null, media_files: 1 },
    ]);
  });

  it('a waiting folder emptied of its media is no alert any more', async () => {
    await run(indian());
    await run(indian({ 2027: { 'a.mkv': 1 } }));
    expect((await run(indian({ 2027: { 'readme.txt': 1 } }))).applied.gone).toBe(1);
  });

  it('nothing is concluded about what the look did not read: a parent that did not answer, a folder that did not answer, a ceiling', async () => {
    await run(indian());
    await run(indian({ 2027: { 'a.mkv': 1 }, 2028: { 'b.mkv': 1 } }));
    const tree = indian({ 2027: { 'a.mkv': 1 }, 2028: { 'b.mkv': 1 } });
    // the parent of both does not answer
    expect((await run(tree, { broken: ['//nas/sa7-04/مسلسلات/المسلسلات الهندية'] })).applied.gone).toBe(0);
    // one of them does not answer: it is still there, it could not be counted
    expect((await run(tree, { broken: ['//nas/sa7-04/مسلسلات/المسلسلات الهندية/2028'] })).applied.gone).toBe(0);
    // the look is cut before it reaches them
    expect((await run(tree, { limits: { totalDirs: 2 } })).applied.gone).toBe(0);
    expect((await run(tree, { limits: { totalDirs: 3 } })).applied.gone).toBe(0);
    expect(statuses()).toEqual({ 2027: 'new', 2028: 'new' });
    // and when everything answers, a folder that is really gone goes
    expect((await run(indian({ 2027: { 'a.mkv': 1 } }))).applied.gone).toBe(1);
  });

  it('a whole share: gone only when the share itself was read without media; a share no longer watched is nobody\'s alert', async () => {
    const libs = [INDIAN];
    const tree = indian();
    tree['sa7-03'] = { 'a.mkv': 1 };
    await run(tree, { shares: ['sa7-04', 'sa7-03'], libraries: libs });
    expect(statuses()).toEqual({ 'sa7-03': 'known' });
    db.prepare("UPDATE nas_folders SET status = 'new'").run();
    // the share does not answer: still an alert
    expect((await run(tree, { shares: ['sa7-04', 'sa7-03'], libraries: libs, broken: ['//nas/sa7-03'] })).applied.gone).toBe(0);
    // it is taken out of the watched shares
    expect((await run(tree, { shares: ['sa7-04'], libraries: libs })).applied.gone).toBe(1);
    expect(statuses()).toEqual({ 'sa7-03': 'new (gone)' });
    // back in the list: there again
    await run(tree, { shares: ['sa7-04', 'sa7-03'], libraries: libs });
    expect(statuses()).toEqual({ 'sa7-03': 'new' });
    // emptied: gone
    tree['sa7-03'] = { 'readme.txt': 1 };
    expect((await run(tree, { shares: ['sa7-04', 'sa7-03'], libraries: libs })).applied.gone).toBe(1);
  });
});

// ------------------------------------------------------------------ the watcher
describe('NasWatcher', () => {
  const jfWith = (libraries: Library[], o: { key?: boolean; fail?: string } = {}) => ({
    hasAdminKey: o.key ?? true,
    calls: 0,
    async virtualFolders() {
      this.calls++;
      if (o.fail) throw new Error(o.fail);
      return libraries.map((l) => ({ Name: l.name, Locations: l.locations }));
    },
  });
  const watcher = (tree: Tree, jf: ReturnType<typeof jfWith>, o: { broken?: string[]; now?: () => number; log?: string[] } = {}) => {
    const nas = fakeNas(tree);
    for (const b of o.broken ?? []) nas.broken.add(b);
    const w = new NasWatcher({ db, jf, nasRoot: ROOT, sep: '/', list: nas.list, now: o.now ?? (() => S * 1000), log: { info: (s) => o.log?.push(`info ${s}`), warn: (s) => o.log?.push(`warn ${s}`) } });
    return { w, nas };
  };
  const only04 = () => db.prepare("INSERT INTO settings (key, value) VALUES ('nas.watch_shares', '[\"sa7-04\"]')").run();
  const scans = () => db.prepare('SELECT source, status, started_at, finished_at, folders_read, found_new, message FROM nas_scans ORDER BY id').all();

  it('a look from start to end: the row of the look, the folders, the log; then a new folder is an alert', async () => {
    only04();
    const log: string[] = [];
    const tree = indian({ 'قسم الجوال': { 'a.mp4': 1 }, قديم: { 'b.mkv': 1 } });
    const { w, nas } = watcher(tree, jfWith([INDIAN]), { log });
    const run = w.start('nightly');
    expect(w.running).toEqual({ scanId: 1, startedAt: S });
    expect(scans()).toEqual([{ source: 'nightly', status: 'running', started_at: S, finished_at: null, folders_read: 0, found_new: 0, message: null }]);
    expect(await run?.done).toEqual({ scanId: 1, status: 'ok', foldersRead: 4, foundNew: 0, message: null });
    expect(w.running).toBeNull();
    expect(scans()).toEqual([{ source: 'nightly', status: 'ok', started_at: S, finished_at: S, folders_read: 4, found_new: 0, message: null }]);
    // the default list of the owner names "قسم الجوال": ignored, not opened; the other is known
    expect(statuses()).toEqual({ 'قسم الجوال': 'ignored', قديم: 'known' });
    expect(nas.calls.some((c) => c.endsWith('قسم الجوال'))).toBe(false);
    expect(log).toEqual(['info NAS folders: look 1 (nightly) ok: 4 folders read, 0 new']);

    (((tree['sa7-04'] as Tree)['مسلسلات'] as Tree)['المسلسلات الهندية'] as Tree)['2027'] = { 'a.mkv': 1 };
    expect(await w.start('admin')?.done).toMatchObject({ scanId: 2, status: 'ok', foundNew: 1 });
    expect(statuses()).toEqual({ 'قسم الجوال': 'ignored', قديم: 'known', 2027: 'new' });
    // the known folder was opened once, at the look that found it; since then it is only seen to be there
    expect(nas.calls.filter((c) => c.endsWith('قديم'))).toHaveLength(1);
  });

  it('one look at a time', async () => {
    only04();
    const { w } = watcher(indian(), jfWith([INDIAN]));
    const first = w.start('admin');
    expect(w.start('nightly')).toBeNull();
    await first?.done;
    expect(w.start('nightly')).not.toBeNull();
  });

  it('without the admin key, or when Jellyfin does not answer, or holds no library on the NAS: failed, and nothing changes', async () => {
    only04();
    await watcher(indian(), jfWith([INDIAN])).w.start('admin')?.done;
    await watcher(indian({ 2027: { 'a.mkv': 1 } }), jfWith([INDIAN])).w.start('admin')?.done;
    expect(statuses()).toEqual({ 2027: 'new' });
    const tree = indian(); // 2027 is not there any more: a look that worked would say it is gone
    const noKey = jfWith([INDIAN], { key: false });
    expect(await watcher(tree, noKey).w.start('admin')?.done).toMatchObject({ status: 'failed', foldersRead: 0, message: expect.stringContaining('JELLYFIN_ADMIN_API_KEY') });
    expect(noKey.calls).toBe(0);
    expect(await watcher(tree, jfWith([INDIAN], { fail: 'ECONNREFUSED' })).w.start('admin')?.done).toMatchObject({ status: 'failed', message: 'Jellyfin did not give its libraries: ECONNREFUSED' });
    // no library at all, or libraries on the server's own disk only: every folder would look unlinked
    for (const libs of [[], [{ name: 'محلي', locations: ['C:\\films'] }]]) {
      const w = watcher(tree, jfWith(libs));
      expect(await w.w.start('admin')?.done).toMatchObject({ status: 'failed', message: 'Jellyfin has no library on the NAS: nothing to compare with' });
      expect(w.nas.calls).toEqual([]);
    }
    expect(statuses()).toEqual({ 2027: 'new' });
    expect((scans() as { status: string }[]).map((s) => s.status)).toEqual(['ok', 'ok', 'failed', 'failed', 'failed', 'failed']);
  });

  it('the NAS does not answer at all: failed, nothing changes; part of it: partial, with the first folder named', async () => {
    only04();
    await watcher(indian(), jfWith([INDIAN])).w.start('admin')?.done;
    await watcher(indian({ 2027: { 'a.mkv': 1 } }), jfWith([INDIAN])).w.start('admin')?.done;
    const log: string[] = [];
    const down = watcher(indian(), jfWith([INDIAN]), { broken: ['//nas/sa7-04'], log });
    expect(await down.w.start('nightly')?.done).toEqual({ scanId: 3, status: 'failed', foldersRead: 1, foundNew: 0, message: 'the NAS did not answer: //nas/sa7-04 (ETIMEDOUT)' });
    expect(statuses()).toEqual({ 2027: 'new' });
    expect(log[0]).toMatch(/^warn NAS folders: look 3 \(nightly\) failed/);
    const part = watcher(indian({ 2027: { 'a.mkv': 1 }, 2028: { 'b.mkv': 1 } }), jfWith([INDIAN]), { broken: ['//nas/sa7-04/مسلسلات/المسلسلات الهندية/2028'] });
    expect(await part.w.start('admin')?.done).toMatchObject({ status: 'partial', message: '1 folder(s) not read, first: //nas/sa7-04/مسلسلات/المسلسلات الهندية/2028 (ETIMEDOUT)' });
  });

  it('a look cut by its ceiling is partial and says so', async () => {
    only04();
    const nas = fakeNas(indian({ 2027: { أ: { 'a.mkv': 1 } } }));
    const w = new NasWatcher({ db, jf: jfWith([INDIAN]), nasRoot: ROOT, sep: '/', list: nas.list, now: () => S * 1000, limits: { totalDirs: 4 } });
    expect(await w.start('admin')?.done).toMatchObject({ status: 'partial', foldersRead: 4, message: 'stopped at its ceiling' });
  });

  it('an ignored folder the owner asks to be alerted about is counted, though the list still names it', async () => {
    only04();
    const tree = indian({ 'قسم الجوال': { 'a.mp4': 1, 'b.mp4': 1 } });
    await watcher(tree, jfWith([INDIAN])).w.start('admin')?.done;
    db.prepare("UPDATE nas_folders SET status = 'new'").run();
    const again = watcher(tree, jfWith([INDIAN]));
    await again.w.start('admin')?.done;
    expect(db.prepare('SELECT status, media_files FROM nas_folders').get()).toEqual({ status: 'new', media_files: 2 });
    expect(again.nas.calls.some((c) => c.endsWith('قسم الجوال'))).toBe(true);
  });

  it('a look left running by a backend that stopped is marked interrupted at the next start', () => {
    db.prepare("INSERT INTO nas_scans (source, started_at, status) VALUES ('nightly', ?, 'running'), ('admin', ?, 'ok')").run(S - 100, S - 50);
    const { w } = watcher(indian(), jfWith([INDIAN]));
    expect(w.recoverInterrupted()).toBe(1);
    expect(db.prepare('SELECT status, finished_at, message FROM nas_scans ORDER BY id').all()).toEqual([
      { status: 'interrupted', finished_at: S, message: 'the backend stopped during the look' },
      { status: 'ok', finished_at: null, message: null },
    ]);
    expect(w.recoverInterrupted()).toBe(0);
  });

  it('a failure nobody expected ends the look as failed, never as a rejected promise; the next look can start', async () => {
    only04();
    const { w } = watcher(indian(), jfWith([INDIAN]));
    db.raw.exec('DROP TABLE nas_shares');
    const r = await w.start('admin')?.done;
    expect(r).toMatchObject({ status: 'failed', foundNew: 0 });
    expect(r?.message).toMatch(/nas_shares/);
    expect(w.running).toBeNull();
    expect(db.prepare('SELECT status FROM nas_scans').get()).toEqual({ status: 'failed' });
  });
});

describe('settings', () => {
  it('the defaults: the seven shares (sa7-01 left out) and the owner\'s list of folders outside every library', () => {
    expect(readWatchSettings(db)).toEqual({ enabled: true, shares: [...DEFAULT_SHARES], ignore: [...DEFAULT_IGNORE] });
    expect(DEFAULT_SHARES).toEqual(['sa7-02', 'sa7-03', 'sa7-04', 'sa7-05', 'sa7-06', 'sa7-07', 'sa7-08']);
    expect(DEFAULT_IGNORE).toContain('برامج الكمبيوتر');
    expect(DEFAULT_IGNORE).toContain('قسم الجوال');
  });

  it('share names: 1 to 20, each once whatever its case, nothing that is not a share name', () => {
    expect(cleanShares([' sa7-02 ', 'SA7-02', 'sa7_03.x'])).toEqual(['sa7-02', 'sa7_03.x']);
    expect(cleanShares(Array.from({ length: 20 }, (_, i) => `s${i}`))).toHaveLength(20);
    for (const bad of [[], Array.from({ length: 21 }, (_, i) => `s${i}`), ['a/b'], ['قسم'], ['a b'], [''], [5], 'sa7-02', null, ['x'.repeat(81)]]) expect(cleanShares(bad), JSON.stringify(bad)).toBeNull();
  });

  it('folder names: up to 100 of 1 to 120 characters, each once as read; no path, no control character', () => {
    const tatweel = String.fromCharCode(0x0640);
    expect(cleanIgnore(['  قسم   الجوال ', `قسم الجو${tatweel}ال`, 'NVR', 'nvr'])).toEqual(['قسم الجوال', 'NVR']);
    expect(cleanIgnore([])).toEqual([]);
    // a tab or a line break between two words is a space like any other
    expect(cleanIgnore(['قسم\tالجوال'])).toEqual(['قسم الجوال']);
    expect(cleanIgnore(['م'.repeat(120)])).toHaveLength(1);
    expect(cleanIgnore(Array.from({ length: 100 }, (_, i) => `f${i}`))).toHaveLength(100);
    for (const bad of [['م'.repeat(121)], [' '], ['a/b'], ['a\\b'], [`a${String.fromCharCode(1)}b`], [1], 'x', null, Array.from({ length: 101 }, (_, i) => `f${i}`)]) expect(cleanIgnore(bad), JSON.stringify(bad)).toBeNull();
  });

  it('a stored value the registry would refuse falls back to the default', () => {
    db.prepare("INSERT INTO settings (key, value) VALUES ('nas.watch_enabled', '\"yes\"'), ('nas.watch_shares', '[\"a/b\"]'), ('nas.watch_ignore', '[\"a/b\"]')").run();
    expect(readWatchSettings(db)).toEqual({ enabled: true, shares: [...DEFAULT_SHARES], ignore: [...DEFAULT_IGNORE] });
    for (const bad of ['null', '5', '"sa7-02"', '{}', '[]']) {
      db.prepare("UPDATE settings SET value = ? WHERE key = 'nas.watch_shares'").run(bad);
      expect(readWatchSettings(db).shares, bad).toEqual([...DEFAULT_SHARES]);
    }
    for (const bad of ['null', '5', '"NVR"', '{}']) {
      db.prepare("UPDATE settings SET value = ? WHERE key = 'nas.watch_ignore'").run(bad);
      expect(readWatchSettings(db).ignore, bad).toEqual([...DEFAULT_IGNORE]);
    }
    // a list written by hand is read as the registry would have stored it
    db.prepare("UPDATE settings SET value = '[\" sa7-02 \", \"SA7-02\"]' WHERE key = 'nas.watch_shares'").run();
    expect(readWatchSettings(db).shares).toEqual(['sa7-02']);
    db.prepare("UPDATE settings SET value = 'false' WHERE key = 'nas.watch_enabled'").run();
    db.prepare("UPDATE settings SET value = '[\"sa7-09\"]' WHERE key = 'nas.watch_shares'").run();
    db.prepare("UPDATE settings SET value = '[]' WHERE key = 'nas.watch_ignore'").run();
    expect(readWatchSettings(db)).toEqual({ enabled: false, shares: ['sa7-09'], ignore: [] });
  });
});

describe('the nightly clean-up (decision ق-02.10)', () => {
  it('looks beyond the last 200, and folders gone for more than 90 days; a running look and a folder still there stay', () => {
    const ins = db.prepare("INSERT INTO nas_scans (source, started_at, status) VALUES ('nightly', ?, ?)");
    ins.run(S - 999, 'running');
    for (let i = 0; i < SCANS_KEEP + 5; i++) ins.run(S + i, 'ok');
    const f = db.prepare("INSERT INTO nas_folders (path_key, path, name, share, status, origin, first_seen_at, last_seen_at, gone_at) VALUES (?, ?, ?, 's', ?, 'scan', 1, 1, ?)");
    f.run('s/old', 'p', 'old', 'new', S - GONE_KEEP_DAYS * 86_400 - 1);
    f.run('s/edge', 'p', 'edge', 'new', S - GONE_KEEP_DAYS * 86_400);
    f.run('s/ignored-old', 'p', 'ignored-old', 'ignored', S - 400 * 86_400);
    f.run('s/here', 'p', 'here', 'ignored', null);
    const h = nightlyCleanup(db, S * 1000);
    expect(h.error).toBeNull();
    expect(h.nas).toBe(5 + 2);
    expect(db.prepare('SELECT count(*) AS n FROM nas_scans').get()).toEqual({ n: SCANS_KEEP + 1 });
    expect(db.prepare("SELECT count(*) AS n FROM nas_scans WHERE status = 'running'").get()).toEqual({ n: 1 });
    expect((db.prepare('SELECT name FROM nas_folders ORDER BY name').all() as { name: string }[]).map((r) => r.name)).toEqual(['edge', 'here']);
  });
});

