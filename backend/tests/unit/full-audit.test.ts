// The full audit of the server tools (deploy/verify/full-audit.mjs and lib/audit-core.mjs): every NAS
// share against Jellyfin and against the portal's database, file by file, read only.
// The tool runs on the server; what it decides is checked here, on a small NAS in a folder, a
// stand-in Jellyfin and a real catalogue database, with the three faults the owner found by hand
// (a twin library on the same folder, files Jellyfin never read, a forgotten folder next to a linked one).

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';

const TOOLS = path.resolve(import.meta.dirname, '../../../deploy/verify');

interface Totals {
  video: number;
  audio: number;
  both: number;
  unsupported: number;
  incomplete: number;
  dirs: number;
  unread: number;
}
interface Tree {
  dirs: { key: string; path: string; error: string | null; t: Totals }[];
  byKey: Map<string, number>;
  addDir(key: string, shown: string, parent: number | null): number;
  addFile(dir: number, name: string, kind: string): void;
  finalize(): void;
}
interface Core {
  NasTree: new () => Tree;
  fileKind(name: string): string | null;
  makeKeyer(root: string): { key(p: string | null): string | null; hosts: Set<string> };
  seasonFolder(name: string): { jellyfin: boolean; portal: boolean; looks: boolean };
  tvShape(segs: string[]): string;
  stackPart(file: string): { first: boolean } | null;
  ignoredByName(segs: string[], type: string): string | null;
  overlaps(locs: { lib: number; key: string; path: string }[]): { kind: string; a: { path: string }; b: { path: string } }[];
  nameTwins(names: string[]): string[][];
  planEntries(plan: unknown): unknown[];
  planNote(entries: unknown[], segs: string[]): { note: string; lib: string; batch: string } | null;
  parseServices(text: string | null | undefined): { name: string; status: string; startType: string | null }[];
  unlinked(tree: Tree, roots: number[], locKeys: string[]): { folders: { path: string; video: number; siblingLinked: boolean; wholeShare: boolean }[]; loose: { path: string; video: number }[] };
  wasRead(tree: Tree, key: string, shares: Set<string>): boolean;
  mergedAcrossFolders(rows: { key: string; path: string; title: number; section: number; episode: number | null }[]): { title: number; episodes: number; files: number }[];
}
const core = (await import(pathToFileURL(path.join(TOOLS, 'lib/audit-core.mjs')).href)) as Core;

// ------------------------------------------------------------------ the rules
describe('what a file is, by Jellyfin\'s own lists', () => {
  it('video, audio, both, not read by Jellyfin, unfinished download, not media', () => {
    expect(['a.MKV', 'a.rmvb', 'a.mp3', 'a.wma', 'a.3gp', 'a.dat', 'a.mp4.part', 'a.srt', 'a.jpg', 'a.iso', 'noext', '.hidden'].map(core.fileKind)).toEqual([
      'video', 'video', 'audio', 'audio', 'both', 'unsupported', 'incomplete', null, null, null, null, null,
    ]);
  });
});

describe('one key for a file however a side writes it', () => {
  it('UNC by address or by name, slashes either way, case, and the folder that stands for the NAS in tests', () => {
    const k = core.makeKeyer('\\\\192.168.50.233');
    expect(k.key('\\\\192.168.50.233\\sa7-06\\قسم\\S1\\001.MP4')).toBe('sa7-06/قسم/s1/001.mp4');
    expect(k.key('//NAS/sa7-06/قسم/S1/001.mp4')).toBe('sa7-06/قسم/s1/001.mp4');
    expect([...k.hosts]).toEqual(['nas']);
    expect(k.key('D:\\Media\\a.mp4')).toBe('local:d:/media/a.mp4');
    expect(k.key(null)).toBeNull();
    expect(core.makeKeyer('/tmp/nas').key('/tmp/nas/sa7-02/A/b.mp4')).toBe('sa7-02/a/b.mp4');
    expect(core.makeKeyer('/tmp/nas').key('/tmp/nas2/sa7-02/b.mp4')).toBe('local:/tmp/nas2/sa7-02/b.mp4'); // another folder that starts alike
  });

  it('the same Arabic name composed two ways is one key', () => {
    const k = core.makeKeyer('/n');
    expect(k.key('/n/s/\u0623.mp4')).toBe(k.key('/n/s/\u0627\u0654.mp4'));
  });
});

describe('a folder inside a series, as each side reads it', () => {
  it('Jellyfin: Season 2, S2, a number; the portal since decision غ: those, a mark anywhere in the name, الموسم and الجزء', () => {
    const s = (n: string) => core.seasonFolder(n);
    expect(s('Season 2')).toEqual({ jellyfin: true, portal: true, looks: true });
    expect(s('S1')).toEqual({ jellyfin: true, portal: true, looks: true });
    expect(s('2')).toEqual({ jellyfin: true, portal: true, looks: true }); // a season or one episode's folder (decision غ)
    expect(s('الموسم 2')).toEqual({ jellyfin: false, portal: true, looks: true });
    expect(s('الموسم الثاني')).toEqual({ jellyfin: false, portal: true, looks: true });
    expect(s('الجزء الثاني')).toEqual({ jellyfin: false, portal: true, looks: true });
    expect(s('Lucifer S01')).toMatchObject({ portal: true });
    expect(s('قصص ج3')).toMatchObject({ portal: true });
    expect(s('بورتو')).toMatchObject({ portal: false });
    expect(s('الموسم الأول مدبلج')).toEqual({ jellyfin: false, portal: true, looks: true });
    expect(s('مترجم')).toEqual({ jellyfin: false, portal: false, looks: false });
  });

  it('where a video sits below the library folder', () => {
    expect(core.tvShape(['01.mp4'])).toBe('loose_in_library_root');
    expect(core.tvShape(['مسلسل', '01.mp4'])).toBe('bare_number_in_series_folder');
    expect(core.tvShape(['مسلسل', 'الحلقة الاولى.mp4'])).toBe('named_file_in_series_folder');
    expect(core.tvShape(['مسلسل', 'S1', '001.mp4'])).toBe('bare_number_in_standard_season');
    expect(core.tvShape(['مسلسل', 'S1', 'show.s01e02.mkv'])).toBe('named_file_in_standard_season');
    expect(core.tvShape(['مسلسل', 'الجزء الثاني', '01.mp4'])).toBe('nonstandard_season_folder');
    expect(core.tvShape(['مسلسل', 'مترجم', '01.mp4'])).toBe('other_subfolder');
    expect(core.tvShape(['2020', 'part1', 'مسلسل', '01.mp4'])).toBe('extra_depth');
  });
});

describe('names Jellyfin tucks away or skips', () => {
  it('a later piece of a film in pieces', () => {
    expect(core.stackPart('film part2.mp4')).toEqual({ first: false });
    expect(core.stackPart('film-cd1.avi')).toEqual({ first: true });
    expect(core.stackPart('film (part b).mkv')).toEqual({ first: false });
    expect(core.stackPart('partner.mp4')).toBeNull();
    expect(core.stackPart('film 2.mp4')).toBeNull();
  });

  it('sample and extras folders, extras by suffix; "extras" in a series is season 0', () => {
    expect(core.ignoredByName(['فيلم', 'clips', 'a.mp4'], 'movies')).toBe('extras_folder:clips');
    expect(core.ignoredByName(['فيلم', 'Subs', 'a.mp4'], 'movies')).toBe('ignored_folder:subs');
    expect(core.ignoredByName(['فيلم', 'film-trailer.mp4'], 'movies')).toBe('extras_file');
    expect(core.ignoredByName(['فيلم', 'sample.mkv'], 'homevideos')).toBe('sample_file');
    expect(core.ignoredByName(['مسلسل', 'extras', '01.mp4'], 'tvshows')).toBeNull();
    expect(core.ignoredByName(['مسلسل', 'S1', 'other', '01.mp4'], 'tvshows')).toBe('extras_folder:other');
    expect(core.ignoredByName(['clips', 'a.mp4'], 'homevideos')).toBeNull(); // a clip library has no extras
    expect(core.ignoredByName(['فيلم', 'film.mp4'], 'movies')).toBeNull();
  });
});

describe('libraries against each other, and the plan', () => {
  it('the same folder twice, a folder inside another; not two folders that start alike', () => {
    const o = core.overlaps([
      { lib: 0, key: 'sa7-06/تركي/2020', path: 'A' },
      { lib: 1, key: 'sa7-06/تركي/2020', path: 'B' },
      { lib: 2, key: 'sa7-06/تركي', path: 'C' },
      { lib: 3, key: 'sa7-06/تركي 2', path: 'D' },
    ]);
    expect(o.map((x) => [x.kind, x.a.path, x.b.path])).toEqual([['same', 'A', 'B'], ['inside', 'A', 'C'], ['inside', 'B', 'C']]);
    // whichever comes first, "a" is the folder inside
    expect(core.overlaps([{ lib: 0, key: 's/x', path: 'outer' }, { lib: 1, key: 's/x/y', path: 'inner' }]).map((x) => [x.kind, x.a.path, x.b.path])).toEqual([['inside', 'inner', 'outer']]);
  });

  it('names that differ by a number at the end', () => {
    expect(core.nameTwins(['المسلسلات التركية المترجمة', 'المسلسلات التركية المترجمة2', 'المسلسلات التركية المدبلجة', 'الشيلات', 'الشيلات 2'])).toEqual([
      ['المسلسلات التركية المترجمة', 'المسلسلات التركية المترجمة2'],
      ['الشيلات', 'الشيلات 2'],
    ]);
  });

  it('what the plan of batches says about a folder: planned, left out on purpose, or nothing', () => {
    const entries = core.planEntries({ batches: { '7': [{ name: 'تركي', type: 'tvshows', paths: [{ each: 'sa7-06/قسم التركي المترجم', except: ['وادي الذئاب'] }, 'sa7-02/كل جديد'] }] } });
    expect(core.planNote(entries, ['sa7-06', 'قسم التركي المترجم', 'وادي الذئاب'])).toEqual({ note: 'excepted', lib: 'تركي', batch: '7' });
    expect(core.planNote(entries, ['sa7-06', 'قسم  التركي المترجم', '2027'])).toEqual({ note: 'planned', lib: 'تركي', batch: '7' });
    expect(core.planNote(entries, ['SA7-02', 'كل جديد'])).toMatchObject({ note: 'planned' });
    expect(core.planNote(entries, ['sa7-06', 'قسم التركي المترجم', 'وادي الذئاب', 'مترجم'])).toBeNull();
  });

  it('the plan names a folder without the lengthening sign and the extra spaces the NAS has (as the batch script does)', () => {
    // real case, 2026-12-04: batch 9 names the television programmes folder plainly; on the NAS it is lengthened and has three spaces
    const entries = core.planEntries({ batches: { '9': [{ name: 'البرامج التلفزيونية', type: 'tvshows', paths: [{ each: 'sa7-05/SA7/sa7/البرأمج التلفزيونية' }, 'sa7-05/SA7/sa7/Youtube'] }] } });
    expect(core.planNote(entries, ['sa7-05', 'SA7', 'sa7', 'البـرأمـــج   التلفزيونية', 'منوعات'])).toEqual({ note: 'planned', lib: 'البرامج التلفزيونية', batch: '9' });
    expect(core.planNote(entries, ['sa7-05', 'SA7', 'sa7', 'YOUTUBE'])).toMatchObject({ note: 'planned' });
    // none of its folders is linked yet, so the audit names the folder itself: still the plan's
    expect(core.planNote(entries, ['sa7-05', 'SA7', 'sa7', 'البـرأمـــج   التلفزيونية'])).toEqual({ note: 'planned', lib: 'البرامج التلفزيونية', batch: '9' });
    expect(core.planNote(entries, ['sa7-05', 'SA7', 'sa7', 'البـرأمـــج   التلفزيونية', 'منوعات', 'أعمق'])).toBeNull();
    expect(core.planNote(entries, ['sa7-05', 'SA7', 'sa7', 'برامج الكمبيوتر', 'منوعات'])).toBeNull();
  });

  it('the services command: its lines are read, and whatever else PowerShell prints is passed over', () => {
    const text = 'S|Sa7Backend|Running|Automatic\r\nS|JellyfinServer|Stopped|Manual\r\n\r\nWARNING: something\r\nP|nginx|2\r\nS|\r\nP\r\n';
    expect(core.parseServices(text)).toEqual([
      { name: 'Sa7Backend', status: 'Running', startType: 'Automatic' },
      { name: 'JellyfinServer', status: 'Stopped', startType: 'Manual' },
      { name: '(process) nginx', status: '2 running', startType: null },
    ]);
    expect(core.parseServices('')).toEqual([]);
    expect(core.parseServices('S|Sa7Nginx|Running|Automatic\nP|ffmpeg|1\n')).toEqual([
      { name: 'Sa7Nginx', status: 'Running', startType: 'Automatic' },
      { name: '(process) ffmpeg', status: '1 running', startType: null },
    ]);
    expect(core.parseServices(null)).toEqual([]);
    expect(core.parseServices('S|Sa7Live|Running')).toEqual([{ name: 'Sa7Live', status: 'Running', startType: null }]);
  });
});

describe('folders no library holds', () => {
  const build = () => {
    const t = new core.NasTree();
    const share = t.addDir('s', '/n/s', null);
    const wadi = t.addDir('s/wadi', '/n/s/wadi', share);
    const films = t.addDir('s/wadi/films', '/n/s/wadi/films', wadi);
    const sub = t.addDir('s/wadi/sub', '/n/s/wadi/sub', wadi);
    const deep = t.addDir('s/wadi/sub/s1', '/n/s/wadi/sub/s1', sub);
    const empty = t.addDir('s/empty', '/n/s/empty', share);
    const other = t.addDir('o', '/n/o', null);
    t.addFile(films, 'f.mp4', 'video');
    t.addFile(deep, '1.mp4', 'video');
    t.addFile(deep, '2.mp4', 'video');
    t.addFile(wadi, 'loose.mp4', 'video');
    t.addFile(empty, 'notes.dat', 'unsupported');
    t.addFile(other, 'x.mp4', 'video');
    t.finalize();
    return { t, share, other, sub };
  };

  it('the highest unlinked folder of each branch, the sibling of a linked one, a whole share, and loose files beside library folders', () => {
    const { t, share, other } = build();
    const u = core.unlinked(t, [share, other], ['s/wadi/films']);
    expect(u.folders.map((f) => [f.path, f.video, f.siblingLinked, f.wholeShare])).toEqual([
      ['/n/s/wadi/sub', 2, true, false],
      ['/n/o', 1, false, true],
      ['/n/s/empty', 0, false, false], // only a file Jellyfin cannot read: still said
    ]);
    expect(u.loose.map((f) => [f.path, f.video])).toEqual([['/n/s/wadi', 1]]);
  });

  it('a file missing from a folder proves something only where that folder (or the nearest one above it) was read', () => {
    const { t, sub } = build();
    const shares = new Set(['s']);
    expect(core.wasRead(t, 's/wadi/films/gone.mp4', shares)).toBe(true);
    expect(core.wasRead(t, 's/wadi/gone-folder/x.mp4', shares)).toBe(true); // the folder itself is gone
    (t.dirs[sub] as { error: string | null }).error = 'EACCES';
    expect(core.wasRead(t, 's/wadi/sub/s1x/1.mp4', shares)).toBe(false);
    expect(core.wasRead(t, 'unscanned/a.mp4', shares)).toBe(false);
  });
});

describe('episodes the portal holds as versions of one episode', () => {
  it('only when their files sit in different folders', () => {
    const row = (episode: number | null, key: string, title = 1) => ({ key, path: key, title, section: 1, episode });
    expect(core.mergedAcrossFolders([
      row(1, 's/show/p1/01.mp4'), row(1, 's/show/p2/01.mp4'), row(1, 's/show/p3/01.mp4'), // three seasons as one episode
      row(2, 's/show/p1/02.mp4'), row(2, 's/show/p1/02 hd.mp4'), // two real versions, same folder
      row(3, 's/other/a/01.mp4', 2), row(3, 's/other/b/01.mp4', 2),
      row(null, 's/film/a.mp4', 3), row(null, 's/film2/a.mp4', 3),
    ])).toEqual([
      expect.objectContaining({ title: 1, episodes: 1, files: 2 }),
      expect.objectContaining({ title: 2, episodes: 1, files: 1 }),
    ]);
  });
});

// ------------------------------------------------------------------ the whole tool
interface Pattern {
  count: number;
  samples: string[];
}
interface Match {
  nas: number;
  nasOtherKind: number;
  nasUnsupported: number;
  nasIncomplete: number;
  inJellyfin: number;
  inPortal: number;
  missingJellyfin: number;
  missingPortal: number;
  readByOtherLibrary: number;
  inOtherSection: number;
  scanned: boolean;
  patterns: Record<string, Pattern>;
  flags: { flag: string; path: string; looseVideos: number }[];
  folders: { path: string; nas: number; inJellyfin: number; inPortal: number; portalEpisodes?: number; portalVersions?: number; subfoldersNotPortalSeasons?: string[] }[];
  missing: { path: string; why: string; size: number | null }[];
  jellyfin: { files: number; notOnNas: number; notInPortal: number; alsoInLibraries: Record<string, number>; reasons: Record<string, Pattern> };
}
interface Report {
  shares: { name: string; error: string | null; linked: boolean; video: number; audio: number; unsupported: number; incomplete: number }[];
  unlinked: { folders: { path: string; video: number; wholeShare: boolean; siblingLinked: boolean; plan: { note: string } | null }[]; loose: { path: string; video: number }[] };
  overlaps: { kind: string; a: { libName: string }; b: { libName: string } }[];
  nameTwins: string[][];
  jellyfin: { error: string | null; version: string | null; scan: { running: boolean; progress: number | null } | null };
  libraries: { name: string; type: string; planned: string | null; portalSees: boolean | null; section: { status: string } | null; jellyfin: { files: number; series: number; counts: Record<string, number> } | null; match: Match | null }[];
  portal: { error: string | null; sections: { jfName: string; library: string | null; view: boolean; titles: number; itemCount: number }[]; merged: { name: string; files: number }[]; staleCounts: { name: string }[]; emptySeries: number; stale: number; runs: unknown[] };
  nasFolders: { path: string; state: string }[];
  totals: { nasMedia: number; inLibraries: number; inJellyfin: number; inPortal: number };
  localLocations: string[];
  server: { backend: string; nginx: string; jellyfinDirs: { label: string; bytes: number; files: number }[]; disks: { path: string; free: number | null }[] };
  errors: { where: string; error: string }[];
  skippedDirs: Record<string, number>;
  unsupportedExt: Record<string, number>;
}

describe('full-audit.mjs on a small NAS, a stand-in Jellyfin and a real database', () => {
  let root: string;
  let nas: string;
  let server: http.Server;
  const asked: { method: string; url: string; token: string }[] = [];
  let R: Report;
  let md: string;
  let stdout = '';
  let before = '';
  let dbHash = '';
  const id = (n: number) => n.toString(16).padStart(32, '0');
  /** A path on the stand-in NAS; "@x" is a folder of the server's own disk instead. */
  const p = (...segs: string[]) => (segs[0]?.startsWith('@') ? path.join(root, (segs[0] as string).slice(1), ...segs.slice(1)) : path.join(nas, ...segs));
  const put = (rel: string, bytes = 2 * 1024 * 1024) => {
    mkdirSync(path.dirname(p(rel)), { recursive: true });
    writeFileSync(p(rel), bytes ? Buffer.alloc(bytes) : '');
  };
  /** Every file and folder under a folder with its size and date: nothing may change. */
  const snapshot = (dir: string): string => {
    const out: string[] = [];
    const walk = (d: string) => {
      for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const f = path.join(d, e.name);
        const st = statSync(f);
        out.push(`${f}|${e.isDirectory() ? 'dir' : st.size}|${st.mtimeMs}`);
        if (e.isDirectory()) walk(f);
      }
    };
    walk(dir);
    return out.join('\n');
  };
  const run = (args: string[], env: Record<string, string> = {}) =>
    new Promise<{ code: number; out: string }>((resolve) => {
      execFile(process.execPath, [path.join(TOOLS, 'full-audit.mjs'), `--nas-root=${nas}`, ...args], {
        env: { ...process.env, SA7_ROOT: root, JELLYFIN_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, NODE_NO_WARNINGS: '1', ...env }, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
      }, (err, out, errOut) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${out}${errOut}` }));
    });

  // Jellyfin's items: [library ids that return it, type, files, series id, item id]
  const TR = 'sa7-06/قسم التركي المترجم';
  const LIBS = [
    { Name: 'أفلام عربية', CollectionType: 'movies', ItemId: id(0xa0), loc: ['sa7-02/الافلام/افلام عربية'] },
    { Name: 'المسلسلات التركية المترجمة', CollectionType: 'tvshows', ItemId: id(0xa1), loc: [`${TR}/2020`, `${TR}/مسلسل مباشر`] },
    { Name: 'المسلسلات التركية المترجمة2', CollectionType: 'tvshows', ItemId: id(0xa2), loc: [`${TR}/2020`] },
    { Name: 'الأفلام التركية', CollectionType: 'movies', ItemId: id(0xa3), loc: [`${TR}/وادي الذئاب/افلام`] },
    { Name: 'الشيلات', CollectionType: 'music', ItemId: id(0xa4), loc: ['sa7-05/SA7/قسم الشيلات'] },
    { Name: 'فارغة', CollectionType: 'homevideos', ItemId: id(0xa5), loc: ['sa7-05/SA7/فارغ'] },
    { Name: 'على قرص السيرفر', CollectionType: 'homevideos', ItemId: id(0xa6), loc: ['@local/clips'] },
  ];
  const A = 'sa7-02/الافلام/افلام عربية';
  const ITEMS: { libs: number[]; type: string; files: string[]; series?: number; virtual?: boolean }[] = [
    { libs: [0], type: 'Movie', files: [`${A}/فيلم 1 (2020)/فيلم 1.mp4`] },
    { libs: [0], type: 'Movie', files: [`${A}/فيلم 2.mkv`] },
    { libs: [0], type: 'Movie', files: [`${A}/فيلم 3 part1.mp4`] },
    { libs: [0], type: 'Movie', files: [`${A}/حُذف من القرص.mp4`] }, // still in Jellyfin, gone from the NAS
    // the twin library returns the same items of the shared folder
    { libs: [1, 2], type: 'Episode', series: 0x51, files: [`${TR}/2020/مسلسل ا/S1/001.mp4`, `${TR}/2020/مسلسل ا/S1/002.mp4`] }, // merged by Jellyfin: one episode, two versions
    { libs: [1, 2], type: 'Episode', series: 0x51, files: [`${TR}/2020/مسلسل ا/S2/001.mp4`] },
    { libs: [1, 2], type: 'Episode', series: 0x52, files: [`${TR}/2020/مسلسل ب/01.mp4`] },
    { libs: [1, 2], type: 'Episode', series: 0x52, files: [`${TR}/2020/مسلسل ب/02.mp4`] },
    { libs: [2], type: 'Episode', series: 0x52, files: [`${TR}/2020/مسلسل ب/03.mp4`] }, // Jellyfin gave this one to the twin only
    { libs: [1, 2], type: 'Episode', series: 0x53, files: [`${TR}/2020/مسلسل ج/الجزء الاول/01.mp4`] },
    { libs: [1, 2], type: 'Episode', series: 0x53, files: [`${TR}/2020/مسلسل ج/الجزء الثاني/01.mp4`] },
    { libs: [1, 2], type: 'Episode', files: [`${TR}/2020/ملف يتيم.mp4`] }, // an episode with no series
    { libs: [1, 2], type: 'Episode', series: 0x53, files: [], virtual: true }, // an episode from the internet, no file
    { libs: [1], type: 'Episode', series: 0x54, files: [`${TR}/مسلسل مباشر/S1/001.mp4`] }, // the season became a "series"
    { libs: [3], type: 'Movie', files: [`${TR}/وادي الذئاب/افلام/فيلم.mp4`] },
    { libs: [4], type: 'Audio', files: ['sa7-05/SA7/قسم الشيلات/شيلة.mp3'] },
    { libs: [6], type: 'Video', files: ['@local/clips/مقطع.mp4'] },
  ];
  const SERIES = [
    { id: 0x51, libs: [1, 2], path: `${TR}/2020/مسلسل ا` }, { id: 0x52, libs: [1, 2], path: `${TR}/2020/مسلسل ب` }, { id: 0x53, libs: [1, 2], path: `${TR}/2020/مسلسل ج` },
    { id: 0x54, libs: [1], path: `${TR}/مسلسل مباشر/S1` },
  ];

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'sa7-audit-'));
    nas = path.join(root, 'nas');
    // ---- the NAS
    put(`${A}/فيلم 1 (2020)/فيلم 1.mp4`);
    put(`${A}/فيلم 2.mkv`);
    put(`${A}/فيلم 3 part1.mp4`);
    put(`${A}/فيلم 3 part2.mp4`); // tucked behind part1
    put(`${A}/فيلم 4/clips/مقطع.mp4`); // an "extras" folder
    put(`${A}/فارغ.mp4`, 0);
    put(`${A}/مقطوع.mp4`, 4000); // a few KB: a broken copy
    put(`${A}/لم يُقرأ.mp4`); // nothing explains it
    put(`${A}/اغنية.mp3`, 50_000); // audio in a film library
    put(`${A}/قديم.dat`); // not in Jellyfin's lists
    put(`${A}/تنزيل.mp4.part`);
    put(`${A}/ترجمة.srt`, 100);
    put('sa7-02/الافلام/افلام جديدة/فيلم 9.mp4'); // a folder nobody linked, next to a linked one
    put('sa7-02/الافلام/loose.mp4'); // beside the library folders
    put('sa7-02/@Recycle/محذوف.mp4'); // the NAS's own folder: not entered
    for (const f of ['S1/001.mp4', 'S1/002.mp4', 'S2/001.mp4']) put(`${TR}/2020/مسلسل ا/${f}`);
    for (const f of ['01.mp4', '02.mp4', '03.mp4', '04.mp4']) put(`${TR}/2020/مسلسل ب/${f}`); // 03 read by the twin only, 04 by nobody
    put(`${TR}/2020/مسلسل ج/الجزء الاول/01.mp4`);
    put(`${TR}/2020/مسلسل ج/الجزء الثاني/01.mp4`);
    put(`${TR}/2020/مسلسل د/الموسم 1/part1/01.mp4`); // too deep, not read
    put(`${TR}/2020/ملف يتيم.mp4`);
    for (const f of ['01.mp4', '02.mp4', 'S1/001.mp4']) put(`${TR}/مسلسل مباشر/${f}`); // a series folder used as a library folder
    put(`${TR}/وادي الذئاب/افلام/فيلم.mp4`);
    for (const f of ['001.mp4', '002.mp4', '003.mp4']) put(`${TR}/وادي الذئاب/مترجم/${f}`); // left out of the plan
    for (const f of ['001.mp4', '002.mp4']) put(`${TR}/وادي الذئاب/مدبلج/${f}`);
    put('sa7-07/مسلسلات تركية مدبلجة/مسلسل/1.mp4'); // a whole share with no library
    put('sa7-05/SA7/قسم الشيلات/شيلة.mp3', 50_000);
    put('sa7-05/SA7/قسم الشيلات/شيلة مصورة.mp4'); // video in an audio library
    put('sa7-05/SA7/قسم الشيلات/شيلة جديدة.mp3', 50_000); // copied after Jellyfin's last scan began
    utimesSync(p('sa7-05/SA7/قسم الشيلات/شيلة جديدة.mp3'), new Date('2031-01-01'), new Date('2031-01-01'));
    mkdirSync(p('sa7-05/SA7/فارغ'), { recursive: true });
    put('@local/clips/مقطع.mp4'); // a library on the server's own disk
    // ---- Jellyfin's own folders
    for (const [f, n] of [['jf/data/library.db', 3 * 1024 * 1024], ['jf/data/small.db', 1000], ['jf/config/system.xml', 500], ['jf/metadata/a/b.jpg', 7000]] as const) {
      mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      writeFileSync(path.join(root, f), Buffer.alloc(n));
    }

    // ---- the stand-in Jellyfin (it records every request)
    const dto = (it: (typeof ITEMS)[number], n: number) => ({
      Id: id(0x1000 + n), Type: it.type, Name: `item ${n}`, DateCreated: '2026-12-01T00:00:00Z', SeriesId: it.series ? id(it.series) : undefined,
      Path: it.files[0] ? p(it.files[0]) : undefined, LocationType: it.virtual ? 'Virtual' : 'FileSystem',
      MediaSources: it.files.map((f, i) => ({ Id: id(0x2000 + n * 16 + i), Path: p(f), Protocol: 'File' })),
    });
    server = http.createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://x');
      const token = /Token="([^"]*)"/.exec(req.headers.authorization ?? '')?.[1] ?? '';
      asked.push({ method: req.method ?? '', url: u.pathname + u.search, token });
      const send = (body: unknown, status = 200) => res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
      const q = u.searchParams;
      if (u.pathname === '/api/health') return send({ status: 'ok' });
      if (u.pathname === '/System/Info/Public') return send({ Version: '12.4.0' });
      if (token !== 'admin-key' && token !== 'portal-token') return send({}, 401);
      if (u.pathname === '/Library/VirtualFolders') return send(LIBS.map((l) => ({ Name: l.Name, CollectionType: l.CollectionType, ItemId: l.ItemId, Locations: l.loc.map((x) => p(x)), RefreshStatus: 'Idle' })));
      if (u.pathname === '/ScheduledTasks') return send([{ Key: 'RefreshLibrary', State: 'Running', CurrentProgressPercentage: 41.7, LastExecutionResult: { StartTimeUtc: '2030-01-01T01:00:00Z', EndTimeUtc: '2030-01-01T03:00:00Z', Status: 'Completed' } }]);
      if (u.pathname === '/System/Info') return send({ ProgramDataPath: path.join(root, 'jf'), CachePath: path.join(root, 'jf', 'cache'), LogPath: path.join(root, 'jf', 'log') });
      if (u.pathname === '/UserViews') return send({ Items: [...LIBS.filter((l) => l.Name !== 'فارغة').map((l) => ({ Id: l.ItemId })), { Id: id(0xb0) }] }); // the portal account does not see one, and has a view that is no library
      if (u.pathname === '/Items') {
        if (q.get('ids')) return send({ Items: LIBS.map((l, i) => ({ Id: l.ItemId, DateCreated: i === 2 ? '2026-12-03T10:00:00Z' : '2026-12-01T10:00:00Z' })) });
        const lib = LIBS.findIndex((l) => l.ItemId === q.get('parentId'));
        const types = (q.get('includeItemTypes') ?? '').split(',');
        if (types.includes('Series') && types.length === 1) return send({ Items: SERIES.filter((s) => s.libs.includes(lib)).map((s) => ({ Id: id(s.id), Type: 'Series', Path: p(s.path) })) });
        const all = ITEMS.map(dto).filter((_, n) => (ITEMS[n] as (typeof ITEMS)[number]).libs.includes(lib) && types.includes((ITEMS[n] as (typeof ITEMS)[number]).type));
        const start = Number(q.get('startIndex') ?? 0);
        const limit = Number(q.get('limit') ?? 100);
        const titles = types.includes('Series') ? all.filter((x) => x.Type !== 'Episode').length + SERIES.filter((s) => s.libs.includes(lib)).length : all.length;
        return send({ Items: limit ? all.slice(start, start + limit) : [], TotalRecordCount: types.includes('Series') ? titles : all.length });
      }
      return send({}, 404);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));

    // ---- the portal's database
    mkdirSync(path.join(root, 'data'));
    const db = openDatabase(path.join(root, 'data', 'sa7.db'));
    migrate(db);
    db.raw.exec(`
      INSERT INTO sections (id, jf_id, jf_name, kind, status, item_count) VALUES
        (1, '${id(0xa0)}', 'أفلام عربية', 'movies', 'active', 3),
        (2, '${id(0xa1)}', 'المسلسلات التركية المترجمة', 'series', 'active', 3),
        (3, '${id(0xa2)}', 'المسلسلات التركية المترجمة2', 'series', 'pending', 3),
        (4, '${id(0xa3)}', 'الأفلام التركية', 'movies', 'hidden', 1),
        (5, '${id(0xa4)}', 'الشيلات', 'audio', 'active', 1),
        (6, '${id(0xee)}', 'مكتبة حُذفت', 'movies', 'active', 0),
        (7, '${id(0xa6)}', 'على قرص السيرفر', 'clips', 'active', 1),
        (8, '${id(0xb0)}', 'Collections', 'clips', 'pending', 0);
      INSERT INTO sync_runs (id, kind, source, started_at, finished_at, status, items_seen, message) VALUES
        (1, 'full', 'nightly', 1796100000, 1796100600, 'partial', 9, 'series "x": 2 of its files are outside its folder');
    `);
    const title = db.prepare("INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, episode_count) VALUES (?, ?, ?, ?, ?, 'x', 0, 'x', 1, ?)");
    const episode = db.prepare("INSERT INTO episodes (id, jf_id, title_id, name, added_at, sort_key, seen_run) VALUES (?, ?, ?, 'x', 0, 0, 1)");
    const file = db.prepare('INSERT INTO media_files (jf_source_id, jf_item_id, title_id, episode_id, version_index, file_name, nas_path, seen_run) VALUES (?, ?, ?, ?, ?, ?, ?, 1)');
    let n = 0;
    const add = (t: number, e: number | null, rel: string, version = 0) => file.run(id(0x9000 + ++n), id(0x9000 + n), t, e, version, path.basename(rel), p(rel));
    title.run(1, id(1), 1, 'movie', 'فيلم 1', 0);
    add(1, null, `${A}/فيلم 1 (2020)/فيلم 1.mp4`);
    title.run(2, id(2), 1, 'movie', 'فيلم 2', 0);
    add(2, null, `${A}/فيلم 2.mkv`);
    title.run(3, id(3), 1, 'movie', 'فيلم 3', 0);
    add(3, null, `${A}/فيلم 3 part1.mp4`);
    // the twin library was synced last: the series of the shared folder ended in ITS section (3)
    title.run(10, id(0x51), 3, 'series', 'مسلسل ا', 3);
    for (const [e, f] of [[101, 'S1/001.mp4'], [102, 'S1/002.mp4'], [103, 'S2/001.mp4']] as const) {
      episode.run(e, id(e), 10);
      add(10, e, `${TR}/2020/مسلسل ا/${f}`);
    }
    title.run(11, id(0x52), 3, 'series', 'مسلسل ب', 2);
    for (const [e, f] of [[111, '01.mp4'], [112, '02.mp4']] as const) {
      episode.run(e, id(e), 11);
      add(11, e, `${TR}/2020/مسلسل ب/${f}`);
    }
    // as the catalogue was before decision غ: "الجزء الاول" and "الجزء الثاني" were not seasons for the portal, one episode with two versions
    title.run(12, id(0x53), 3, 'series', 'مسلسل ج', 1);
    episode.run(121, id(121), 12);
    add(12, 121, `${TR}/2020/مسلسل ج/الجزء الاول/01.mp4`, 0);
    add(12, 121, `${TR}/2020/مسلسل ج/الجزء الثاني/01.mp4`, 1);
    title.run(13, id(0x54), 2, 'series', 'S1', 1);
    episode.run(131, id(131), 13);
    add(13, 131, `${TR}/مسلسل مباشر/S1/001.mp4`);
    title.run(14, id(0x55), 2, 'series', 'بلا حلقات', 0);
    title.run(20, id(20), 4, 'movie', 'فيلم', 0);
    add(20, null, `${TR}/وادي الذئاب/افلام/فيلم.mp4`);
    title.run(30, id(30), 5, 'audio', 'شيلة', 0);
    add(30, null, 'sa7-05/SA7/قسم الشيلات/شيلة.mp3');
    title.run(40, id(40), 7, 'video', 'مقطع', 0);
    add(40, null, '@local/clips/مقطع.mp4');
    db.raw.exec(`INSERT INTO title_overrides (title_jf_id, hidden, updated_at) VALUES ('${id(2)}', 1, 0)`);
    db.close();

    writeFileSync(path.join(root, '.env'), ['JELLYFIN_ADMIN_API_KEY=admin-key', 'JELLYFIN_PORTAL_TOKEN=portal-token', `JELLYFIN_PORTAL_USER_ID=${id(7)}`, `SA7_PORT=${(server.address() as AddressInfo).port}`, 'SA7_PUBLIC_PORT=1', ''].join('\n'));
    writeFileSync(path.join(root, 'plan.json'), JSON.stringify({ host: 'x', batches: { '7': [{ name: 'المسلسلات التركية المترجمة', type: 'tvshows', paths: [{ each: TR, except: ['وادي الذئاب'] }] }], '2': [{ name: 'أفلام جديدة', type: 'movies', paths: ['sa7-02/الافلام/افلام جديدة'] }] } }));

    before = snapshot(nas);
    dbHash = createHash('sha256').update(readFileSync(path.join(root, 'data', 'sa7.db'))).digest('hex');
    const r = await run([`--plan=${path.join(root, 'plan.json')}`, '--page=4']);
    stdout = r.out;
    expect(r.code, r.out).toBe(0);
    R = JSON.parse(readFileSync(path.join(root, 'logs/verify/full-audit.json'), 'utf8')) as Report;
    md = readFileSync(path.join(root, 'logs/verify/full-audit.md'), 'utf8');
  }, 60_000);

  afterAll(async () => {
    await new Promise((r) => server.close(r));
    rmSync(root, { recursive: true, force: true });
  });
  const lib = (name: string) => R.libraries.find((l) => l.name === name) as Report['libraries'][number];
  /** A path below the stand-in NAS with "/" whatever the system. */
  const rel = (full: string) => path.relative(nas, full).split(path.sep).join('/');
  const m = (name: string) => lib(name).match as Match;

  it('reads only: GET requests alone, the NAS and the database untouched, two files written', () => {
    expect(asked.length).toBeGreaterThan(20);
    expect(asked.filter((a) => a.method !== 'GET')).toEqual([]);
    expect(snapshot(nas)).toBe(before);
    expect(createHash('sha256').update(readFileSync(path.join(root, 'data', 'sa7.db'))).digest('hex')).toBe(dbHash);
    expect(readdirSync(path.join(root, 'logs/verify')).sort()).toEqual(['full-audit.json', 'full-audit.md']);
    expect(readdirSync(root).sort()).toEqual(['.env', 'data', 'jf', 'local', 'logs', 'nas', 'plan.json']);
  });

  it('1. every share: media per kind, a share that cannot be read does not stop the rest, system folders are not entered', () => {
    // sa7-02 .. sa7-08 unless told otherwise, and a library folder that is not on the NAS as a share of its own
    expect(R.shares.map((s) => [s.name, s.error, s.linked])).toEqual([
      ['sa7-02', null, true], ['sa7-03', 'ENOENT', false], ['sa7-04', 'ENOENT', false], ['sa7-05', null, true], ['sa7-06', null, true], ['sa7-07', null, false], ['sa7-08', 'ENOENT', false],
      [p('@local/clips'), null, true],
    ]);
    expect(R.localLocations).toEqual([p('@local/clips')]);
    expect(lib('على قرص السيرفر').match).toMatchObject({ nas: 1, inJellyfin: 1, inPortal: 1, scanned: true });
    expect(R.shares.find((s) => s.name === 'sa7-02')).toMatchObject({ video: 10, audio: 1, unsupported: 1, incomplete: 1 });
    expect(R.skippedDirs).toEqual({ '@Recycle': 1 });
    expect(R.unsupportedExt).toEqual({ dat: 1, part: 1 });
    expect(R.errors.map((e) => [path.basename(e.where), e.error])).toEqual([['sa7-03', 'ENOENT'], ['sa7-04', 'ENOENT'], ['sa7-08', 'ENOENT']]);
    expect(stdout).toMatch(/sa7-06: 19 folders, 20 media files/);
  });

  it('1. folders with media in no library: the sibling of a linked folder, a whole share, what the plan says, loose files', () => {
    expect(R.unlinked.folders.map((f) => [rel(f.path), f.video, f.wholeShare, f.siblingLinked, f.plan?.note ?? null])).toEqual([
      ['sa7-06/قسم التركي المترجم/وادي الذئاب/مترجم', 3, false, true, null],
      ['sa7-06/قسم التركي المترجم/وادي الذئاب/مدبلج', 2, false, true, null],
      ['sa7-02/الافلام/افلام جديدة', 1, false, true, 'planned'],
      ['sa7-07', 1, true, false, null],
    ]);
    expect(R.unlinked.loose.map((f) => [rel(f.path), f.video])).toEqual([['sa7-02/الافلام', 1]]);
    // the first levels of every share, for the repair plan: in a library, on the way to one, or in none
    const state = (rel: string) => R.nasFolders.find((d) => d.path === p(rel))?.state;
    expect([state(TR), state(`${TR}/2020`), state(`${TR}/2020/مسلسل ا`), state(`${TR}/وادي الذئاب/مترجم`), state('sa7-07')]).toEqual(['leads to libraries', 'in a library', 'in a library', 'no library', 'no library']);
  });

  it('2. the twin library: the same folder twice, twin names, the files both return, an empty library', () => {
    expect(R.overlaps.map((o) => [o.kind, o.a.libName, o.b.libName])).toEqual([['same', 'المسلسلات التركية المترجمة', 'المسلسلات التركية المترجمة2']]);
    expect(R.nameTwins).toEqual([['المسلسلات التركية المترجمة', 'المسلسلات التركية المترجمة2']]);
    expect(m('المسلسلات التركية المترجمة').jellyfin.alsoInLibraries).toEqual({ 2: 8 });
    expect(lib('فارغة')).toMatchObject({ jellyfin: { files: 0, series: 0 }, section: null, portalSees: false });
    expect(lib('المسلسلات التركية المترجمة')).toMatchObject({ planned: '7', portalSees: true });
  });

  it('0. the whole picture counts a file once, even in two libraries', () => {
    expect(R.totals).toEqual({ nasMedia: 36, inLibraries: 26, inJellyfin: 16, inPortal: 14 });
  });

  it('3. files, not Jellyfin\'s items: two files merged into one episode count as two', () => {
    const tr = lib('المسلسلات التركية المترجمة');
    expect(tr.jellyfin).toMatchObject({ files: 9, series: 4, counts: { Episode: 9 } }); // 8 episode items with a file, and a virtual one
    expect(tr.match).toMatchObject({ nas: 14, inJellyfin: 9, missingJellyfin: 5, readByOtherLibrary: 1, inPortal: 1, missingPortal: 13, inOtherSection: 7, scanned: true });
    expect(m('المسلسلات التركية المترجمة2')).toMatchObject({ nas: 11, inJellyfin: 9, missingJellyfin: 2, readByOtherLibrary: 0, inPortal: 7 });
  });

  it('3. a film library: every kind of file counted where it belongs', () => {
    expect(m('أفلام عربية')).toMatchObject({ nas: 8, inJellyfin: 3, missingJellyfin: 5, inPortal: 3, nasOtherKind: 1, nasUnsupported: 1, nasIncomplete: 1 });
    expect(m('أفلام عربية').jellyfin).toMatchObject({ files: 4, notOnNas: 1, notInPortal: 1 });
    expect(m('الشيلات')).toMatchObject({ nas: 2, inJellyfin: 1, inPortal: 1, nasOtherKind: 1, missingJellyfin: 1, patterns: { newer_than_last_scan: { count: 1 } } });
    expect(m('الأفلام التركية')).toMatchObject({ nas: 1, inJellyfin: 1, inPortal: 1 });
  });

  it('3. per folder inside a library: the series with a gap first, and folders the portal does not take as seasons', () => {
    const f = m('المسلسلات التركية المترجمة').folders.map((x) => [path.basename(x.path), x.nas, x.inJellyfin, x.inPortal]);
    expect(f.slice(0, 2)).toEqual([['مسلسل ب', 4, 2, 0], ['مسلسل د', 1, 0, 0]]);
    const twin = m('المسلسلات التركية المترجمة2').folders.find((x) => x.path.endsWith('مسلسل ج'));
    expect(twin).toMatchObject({ nas: 2, inPortal: 2, portalEpisodes: 1, portalVersions: 1, subfoldersNotPortalSeasons: [] }); // both are seasons for the portal since decision غ: the merge is a leftover
  });

  it('4. why Jellyfin did not read a file: one pattern each, with its sample', () => {
    const pat = (name: string) => Object.fromEntries(Object.entries(m(name).patterns).map(([k, v]) => [k, v.count]));
    expect(pat('أفلام عربية')).toEqual({ later_part_of_a_stacked_film: 1, 'extras_folder:clips': 1, empty_file: 1, tiny_file: 1, several_videos_in_one_folder: 1 });
    expect(pat('المسلسلات التركية المترجمة')).toEqual({ read_by_another_library: 1, bare_number_in_series_folder: 1, extra_depth: 1, loose_in_library_root: 2 });
    expect(pat('المسلسلات التركية المترجمة2')).toEqual({ bare_number_in_series_folder: 1, extra_depth: 1 });
    expect(m('أفلام عربية').patterns.tiny_file?.samples[0]).toBe(p(`${A}/مقطوع.mp4`));
    expect(m('أفلام عربية').missing.find((x) => x.why === 'tiny_file')).toMatchObject({ size: 4000 });
  });

  it('4. a series folder used as a library folder is said outright', () => {
    expect(m('المسلسلات التركية المترجمة').flags).toEqual([expect.objectContaining({ flag: 'location_looks_like_a_series_folder', path: p(`${TR}/مسلسل مباشر`), looseVideos: 2 })]);
  });

  it('4. why a file Jellyfin holds is not in its section of the portal', () => {
    const why = (name: string) => Object.fromEntries(Object.entries(m(name).jellyfin.reasons).map(([k, v]) => [k, v.count]));
    expect(why('المسلسلات التركية المترجمة')).toEqual({ in_another_section: 7, episode_without_a_series: 1 });
    expect(why('المسلسلات التركية المترجمة2')).toEqual({ episode_without_a_series: 1, no_visible_reason: 1 });
    expect(why('أفلام عربية')).toEqual({ file_gone_from_the_nas: 1 });
    expect(m('أفلام عربية').jellyfin.reasons.file_gone_from_the_nas?.samples).toEqual([p(`${A}/حُذف من القرص.mp4`)]); // as Jellyfin writes it
    expect(m('المسلسلات التركية المترجمة').jellyfin.reasons.episode_without_a_series?.samples).toEqual([p(`${TR}/2020/ملف يتيم.mp4`)]); // as the NAS shows it
  });

  it('5. sections: an orphan, a counter that no longer matches, a series without episodes, episodes merged across folders', () => {
    expect(R.portal.error).toBeNull();
    expect(R.portal.sections.find((s) => s.jfName === 'مكتبة حُذفت')).toMatchObject({ library: null, view: false });
    expect(R.portal.sections.find((s) => s.jfName === 'Collections')).toMatchObject({ library: null, view: true }); // a Jellyfin view, not an orphan
    expect(md).toContain('**أقسام يتيمة (مكتبتها لم تعد في Jellyfin):** «مكتبة حُذفت» (مفعّل، 0 عملاً).');
    expect(R.portal.staleCounts.map((s) => s.name)).toEqual(['المسلسلات التركية المترجمة']); // 3 kept, 2 real
    expect(R.portal.emptySeries).toBe(1);
    expect(R.portal.merged).toEqual([expect.objectContaining({ name: 'مسلسل ج', files: 1, sample: [p(`${TR}/2020/مسلسل ج/الجزء الاول/01.mp4`), p(`${TR}/2020/مسلسل ج/الجزء الثاني/01.mp4`)] })]);
    expect(R.portal.runs).toHaveLength(1);
  });

  it('6. the server: a running scan, the backend, Jellyfin\'s folders with their sizes, a disk', () => {
    expect(R.jellyfin).toMatchObject({ error: null, version: '12.4.0', scan: { running: true, progress: 41 } });
    expect(R.server.backend).toMatch(/^HTTP 200/);
    expect(R.server.nginx).toMatch(/^لا يرد/);
    expect(R.server.jellyfinDirs.map((d) => [d.label, d.bytes, d.files])).toEqual([['config', 500, 1], ['data', 3 * 1024 * 1024 + 1000, 2], ['metadata', 7000, 1], [`data${path.sep}library.db`, 3 * 1024 * 1024, 1]]);
    expect(R.server.disks[0]?.free).toBeGreaterThan(0);
  });

  it('the report, in Arabic: the summary first, the six parts, the owner\'s three findings in words', () => {
    expect(md.split('\n').filter((l) => l.startsWith('## ')).map((l) => l.slice(3, 5))).toEqual(['0.', '1.', '2.', '3.', '4.', '5.', '6.', 'مل']);
    expect(md).toContain('**فحص Jellyfin جارٍ الآن** (41%)');
    expect(md).toContain('**مكتبات بأسماء متشابهة:** «المسلسلات التركية المترجمة» و«المسلسلات التركية المترجمة2»');
    expect(md).toContain('| **المسار نفسه** |');
    expect(md).toContain('**مسارات مكتبات ليست بصيغة \\\\NAS\\share:**');
    expect(md).toContain('| … قرأها Jellyfin | 16 (62%) |');
    expect(md).toContain('مجلد شقيق له مربوط');
    expect(md).toContain('**تشمله الخطة ولم يُربط** (دفعة 2، «أفلام جديدة»)');
    expect(md).toContain('**مشاركة كاملة**');
    expect(md).toContain('رقم مجرد (01.mp4) مباشرة في مجلد المسلسل، بلا مجلد موسم');
    expect(md).toContain('| «المسلسلات التركية المترجمة» | مفعّل | 14 | 9 | 1 | 5 (36%) | 13 (93%) |');
    expect(md).not.toMatch(/undefined|NaN|\[object/);
    expect(md).not.toMatch(/[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/);
  });

  it('--library and --type audit a part, scan only its shares, and say what was not audited', async () => {
    const r = await run(['--library=الشـيلات ', '--no-server', `--out=${path.join(root, 'out2')}`, `--plan=${path.join(root, 'plan.json')}`]);
    expect(r.code, r.out).toBe(0);
    const part = JSON.parse(readFileSync(path.join(root, 'out2/full-audit.json'), 'utf8')) as Report;
    expect(part.shares.map((s) => s.name)).toEqual(['sa7-05']);
    expect(part.libraries.filter((l) => l.match).map((l) => l.name)).toEqual(['الشيلات']);
    expect(part.overlaps).toHaveLength(1); // the libraries are still compared with each other
    expect(part.totals).toEqual({ nasMedia: 3, inLibraries: 2, inJellyfin: 1, inPortal: 1 });
    expect(readFileSync(path.join(root, 'out2/full-audit.md'), 'utf8')).toContain('| «أفلام عربية» | مفعّل | لم تُفحص |');
    const t = await run(['--type=movies', '--no-server', '--no-sizes', `--out=${path.join(root, 'out3')}`, `--plan=${path.join(root, 'plan.json')}`]);
    const movies = JSON.parse(readFileSync(path.join(root, 'out3/full-audit.json'), 'utf8')) as Report;
    expect(t.code).toBe(0);
    expect(movies.shares.map((s) => s.name)).toEqual(['sa7-02', 'sa7-06']);
    expect(Object.keys((movies.libraries.find((l) => l.name === 'أفلام عربية')?.match as Match).patterns).sort()).toEqual(['extras_folder:clips', 'later_part_of_a_stacked_film', 'several_videos_in_one_folder']);
    // a share left out: what Jellyfin holds there is not called "gone from the NAS"
    const s = await run(['--type=movies', '--shares=sa7-06', '--no-server', `--out=${path.join(root, 'out5')}`, `--plan=${path.join(root, 'plan.json')}`]);
    expect(s.code).toBe(0);
    const arabic = (JSON.parse(readFileSync(path.join(root, 'out5/full-audit.json'), 'utf8')) as Report).libraries.find((l) => l.name === 'أفلام عربية')?.match as Match;
    expect(arabic).toMatchObject({ scanned: false, nas: 0, jellyfin: { files: 4, notOnNas: 0 } });
    // decision ق-05.13: what the admin panel added (data\\libraries-added.json) is read with the plan
    const addedFile = path.join(root, 'added.json');
    writeFileSync(addedFile, JSON.stringify({ about: 'x', added: [{ library: 'المسلسلات التركية المدبلجة', path: `${TR}/وادي الذئاب`, each: true, at: '2026-12-06T08:00:00.000Z', by: 'fares' }] }));
    const a = await run(['--type=tvshows', '--no-server', '--no-sizes', `--out=${path.join(root, 'out6')}`, `--plan=${path.join(root, 'plan.json')}`, `--added=${addedFile}`]);
    expect(a.code, a.out).toBe(0);
    const withAdded = JSON.parse(readFileSync(path.join(root, 'out6/full-audit.json'), 'utf8')) as Report & { unlinked: { folders: { path: string; plan: { note: string; lib: string; batch: string } | null }[] } };
    expect(withAdded.unlinked.folders.filter((f) => f.path.includes('وادي الذئاب')).map((f) => [f.path.split(/[\\/]/).pop(), f.plan])).toEqual([
      ['مترجم', { note: 'planned', lib: 'المسلسلات التركية المدبلجة', batch: 'اللوحة' }],
      ['مدبلج', { note: 'planned', lib: 'المسلسلات التركية المدبلجة', batch: 'اللوحة' }],
    ]);
    expect(readFileSync(path.join(root, 'out6/full-audit.md'), 'utf8')).toContain('**تشمله الخطة ولم يُربط** (دفعة اللوحة، «المسلسلات التركية المدبلجة»)');
    // a broken file is a problem said in the report, not a stop
    writeFileSync(addedFile, '{ broken');
    const b = await run(['--type=tvshows', '--no-server', '--no-sizes', `--out=${path.join(root, 'out7')}`, `--plan=${path.join(root, 'plan.json')}`, `--added=${addedFile}`]);
    expect(readFileSync(path.join(root, 'out7/full-audit.md'), 'utf8')).toContain('libraries-added.json');
    expect(b.out).not.toContain('TypeError');
    for (const d of ['out2', 'out3', 'out5', 'out6', 'out7']) rmSync(path.join(root, d), { recursive: true });
  }, 60_000);

  it('Jellyfin not answering: the NAS and the database are still audited, and the report says what is missing', async () => {
    const r = await run(['--no-server', '--shares=sa7-07', `--out=${path.join(root, 'out4')}`], { JELLYFIN_URL: 'http://127.0.0.1:1' });
    expect(r.code, r.out).toBe(0);
    const down = JSON.parse(readFileSync(path.join(root, 'out4/full-audit.json'), 'utf8')) as Report;
    expect(down.jellyfin.error).toBeTruthy();
    expect(down.shares.map((s) => [s.name, s.video])).toEqual([['sa7-07', 1]]);
    expect(down.portal.sections).toHaveLength(8);
    expect(down.unlinked.folders).toEqual([]); // nothing can be called "in no library" without the libraries
    expect(readFileSync(path.join(root, 'out4/full-audit.md'), 'utf8')).toContain('لا يُحكم على المجلدات دون قائمة مكتبات Jellyfin');
    expect(readFileSync(path.join(root, 'out4/full-audit.md'), 'utf8')).toContain('**Jellyfin لم يُقرأ:**');
    rmSync(path.join(root, 'out4'), { recursive: true });
  }, 60_000);
});
