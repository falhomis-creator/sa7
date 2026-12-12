// T137.1 — decision ق-14 (FR-1619; data-model.md "020_folders"): the folders of the catalogue.
import { beforeEach, describe, expect, it } from 'vitest';
import { buildSectionFolders, folderDisplayName, sharedRoots, topFolders, uncHost, uncParts } from '../../src/catalog/folders.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';

const H = '\\\\192.168.50.233';
const PLAYS = `${H}\\sa7-05\\SA7\\sa7\\المسرحيات`;
const ASIAN = `${H}\\sa7-05\\SA7\\المسلسلات الاسيوية`;

describe('the name a subscriber sees (ق-14.8)', () => {
  it.each([
    ['1-اليمنية', 'اليمنية'],
    ['02. مسلسلات خليجية', 'مسلسلات خليجية'],
    ['3 - كوميدي', 'كوميدي'],
    ['(4) أبو الفنون', 'أبو الفنون'],
    ['12_مسرح_مصر', 'مسرح مصر'],
    ['001-الحلقات الأولى', 'الحلقات الأولى'],
    ['2023', '2023'],
    ['2024 - رمضان', '2024 - رمضان'],
    ['2021-2022', '2021-2022'],
    ['1-2', '1-2'],
    ['7', '7'],
    ['7 أيام', '7 أيام'],
    ['سك_على_بناتك', 'سك على بناتك'],
    ['ريا وسكينة [tmdbid-12345]', 'ريا وسكينة'],
    ['\u0637\u00B4\u0638\u0679\u0638\u201E\u0637\u00A9', 'شيلة'],
    ['المسلسلات التركية', 'المسلسلات التركية'],
  ])('%s -> %s', (name, shown) => {
    expect(folderDisplayName(name)).toBe(shown);
  });
});

describe('paths', () => {
  it('the parts after the host, and the host', () => {
    expect(uncParts(`${PLAYS}\\x.mp4`)).toEqual(['sa7-05', 'SA7', 'sa7', 'المسرحيات', 'x.mp4']);
    expect(uncParts('//nas/sa7-02/a')).toEqual(['sa7-02', 'a']);
    expect(uncParts('D:\\media\\x.mp4')).toBeNull();
    expect(uncParts('\\\\nas')).toBeNull();
    expect(uncHost(`${PLAYS}\\x.mp4`)).toBe('192.168.50.233');
    expect(uncHost('C:\\x')).toBeNull();
  });
  it('the folder works share, one for each share', () => {
    expect(sharedRoots([['sa7-05', 'A', 'b'], ['SA7-05', 'a', 'c', 'd'], ['sa7-02', 'x'], ['sa7-02', 'x', 'y']])).toEqual([['sa7-05', 'A'], ['sa7-02', 'x']]);
    expect(sharedRoots([])).toEqual([]);
  });
});

describe('the folders of a section', () => {
  let db: Db;
  let next = 0;
  const title = (kind: string, o: { folder?: string; fileFolder?: string; files: string[]; section?: number }): number => {
    const id = ++next;
    db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, folder, file_folder) VALUES (?, ?, ?, ?, ?, 'x', 1, 'x', 1, ?, ?)`).run(
      id, String(id).padStart(32, '0'), o.section ?? 1, kind, `w${id}`, o.folder ?? null, o.fileFolder ?? null,
    );
    o.files.forEach((p, i) => db.prepare(`INSERT INTO media_files (jf_source_id, jf_item_id, title_id, version_index, file_name, nas_path, seen_run) VALUES (?, 'i', ?, ?, 'f', ?, 1)`).run(`${id}-${i}`, id, i, p));
    return id;
  };
  const film = (folder: string, ...names: string[]): number => title('movie', { fileFolder: folder, files: names.map((n) => `${folder}\\${n}`) });
  const rows = (section = 1) =>
    db.prepare('SELECT id, path_key, display_name, depth, pass_through, lo, hi, titles_here, titles_total, files_total, parent_id FROM catalog_folders WHERE section_id = ? ORDER BY lo').all(section) as {
      id: number; path_key: string; display_name: string; depth: number; pass_through: number; lo: number; hi: number; titles_here: number; titles_total: number; files_total: number; parent_id: number | null;
    }[];
  const folderOf = (titleId: number) => (db.prepare('SELECT f.display_name FROM titles t LEFT JOIN catalog_folders f ON f.id = t.catalog_folder_id WHERE t.id = ?').get(titleId) as { display_name: string | null }).display_name;

  beforeEach(() => {
    next = 0;
    db = openDatabase(':memory:');
    migrate(db);
    db.raw.exec(`INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES (1, '${'a'.repeat(32)}', 'المسرحيات', 'movies', 'active'), (2, '${'b'.repeat(32)}', 'آسيوي', 'series', 'active'), (3, '${'c'.repeat(32)}', 'شيلات', 'audio', 'active')`);
  });

  it('plays: a play alone in its folder is shown in the library\'s folder; one in two parts is a folder of two works; a performer\'s folder holds his plays', () => {
    const parts1 = film(`${PLAYS}\\مدرسة المشاغبين`, 'الجزء 1.mp4');
    const parts2 = film(`${PLAYS}\\مدرسة المشاغبين`, 'الجزء 2.mp4');
    const alone = film(`${PLAYS}\\العيال كبرت`, 'a.avi', 'b.avi');
    const loose = film(PLAYS, 'الواد سيد الشغال.mp4');
    const adel1 = film(`${PLAYS}\\1-عادل امام\\شاهد ماشفش حاجة`, 'x.avi');
    const adel2 = film(`${PLAYS}\\1-عادل امام\\الزعيم`, 'x.avi');
    const r = buildSectionFolders(db, 1, [PLAYS], 100);
    expect(r).toMatchObject({ folders: 3, placed: 6, unplaced: 0, inserted: 3, updated: 0, deleted: 0, roots: 'library' });
    expect(rows().map(({ id: _i, parent_id: _p, ...x }) => x)).toEqual([
      { path_key: 'sa7-05/sa7/sa7/المسرحيات', display_name: 'المسرحيات', depth: 0, pass_through: 0, lo: 1, hi: 3, titles_here: 2, titles_total: 6, files_total: 7 },
      { path_key: 'sa7-05/sa7/sa7/المسرحيات/1-عادل امام', display_name: 'عادل امام', depth: 1, pass_through: 0, lo: 2, hi: 2, titles_here: 2, titles_total: 2, files_total: 2 },
      { path_key: 'sa7-05/sa7/sa7/المسرحيات/مدرسة المشاغبين', display_name: 'مدرسة المشاغبين', depth: 1, pass_through: 0, lo: 3, hi: 3, titles_here: 2, titles_total: 2, files_total: 2 },
    ]);
    expect([parts1, parts2, alone, loose, adel1, adel2].map(folderOf)).toEqual(['مدرسة المشاغبين', 'مدرسة المشاغبين', 'المسرحيات', 'المسرحيات', 'عادل امام', 'عادل امام']);
    const [root, adel] = rows();
    expect(adel?.parent_id).toBe(root?.id);
    expect(db.prepare('SELECT path FROM catalog_folders WHERE depth = 1 ORDER BY lo').all()).toEqual([{ path: `${PLAYS}\\1-عادل امام` }, { path: `${PLAYS}\\مدرسة المشاغبين` }]);
  });

  it('a library on year folders: the tree starts where they meet (ق-14.15); a series whose folder is the library\'s own is shown there; one outside every root has no folder', () => {
    const y23 = title('series', { section: 2, folder: `${ASIAN}\\2023\\مسلسل أ`, files: [`${ASIAN}\\2023\\مسلسل أ\\1.mp4`, `${ASIAN}\\2023\\مسلسل أ\\2.mp4`] });
    const y24 = title('series', { section: 2, folder: `${ASIAN}\\2024\\الكوري\\مسلسل ب`, files: [`${ASIAN}\\2024\\الكوري\\مسلسل ب\\S1\\1.mp4`] });
    const itself = title('series', { section: 2, folder: `${ASIAN}\\مسلسل طويل`, files: [`${ASIAN}\\مسلسل طويل\\1.mp4`] });
    const outside = title('series', { section: 2, folder: `${H}\\sa7-07\\غيره`, files: [`${H}\\sa7-07\\غيره\\1.mp4`] });
    const r = buildSectionFolders(db, 2, [`${ASIAN}\\2023`, `${ASIAN}\\2024`, `${ASIAN}\\مسلسل طويل`], 100);
    expect(r).toMatchObject({ placed: 3, unplaced: 1, roots: 'library' });
    expect(rows(2).map((x) => [x.display_name, x.depth, x.titles_here, x.titles_total, x.pass_through])).toEqual([
      ['المسلسلات الاسيوية', 0, 0, 3, 0],
      ['2023', 1, 1, 1, 0],
      ['2024', 1, 0, 1, 1],
      ['الكوري', 2, 1, 1, 0],
      ['مسلسل طويل', 1, 1, 1, 0],
    ]);
    expect([y23, y24, itself, outside].map(folderOf)).toEqual(['2023', 'الكوري', 'مسلسل طويل', null]);
  });

  it('without the library\'s folders: the folder its works share, on each share (ق-14.4)', () => {
    title('series', { section: 2, folder: `${ASIAN}\\2023\\أ`, files: [`${ASIAN}\\2023\\أ\\1.mp4`] });
    title('series', { section: 2, folder: `${ASIAN}\\2024\\ب`, files: [`${ASIAN}\\2024\\ب\\1.mp4`] });
    title('series', { section: 2, folder: `${H}\\sa7-07\\x\\ج`, files: [`${H}\\sa7-07\\x\\ج\\1.mp4`] });
    expect(buildSectionFolders(db, 2, null, 100)).toMatchObject({ roots: 'shared', placed: 3 });
    expect(rows(2).map((x) => [x.path_key, x.depth])).toEqual([
      ['sa7-05/sa7/المسلسلات الاسيوية', 0], ['sa7-05/sa7/المسلسلات الاسيوية/2023', 1], ['sa7-05/sa7/المسلسلات الاسيوية/2024', 1], ['sa7-07/x', 0],
    ]);
  });

  it('sound files: the folder each lies in; a work with no path on the NAS has none', () => {
    const a = title('audio', { section: 3, files: [`${H}\\sa7-02\\شيلات\\المنشد\\1.mp3`] });
    const b = title('audio', { section: 3, files: [`${H}\\sa7-02\\شيلات\\المنشد\\2.mp3`] });
    const c = title('audio', { section: 3, files: ['D:\\local\\3.mp3'] });
    const d = title('audio', { section: 3, files: [] });
    expect(buildSectionFolders(db, 3, [`${H}\\sa7-02\\شيلات`], 100)).toMatchObject({ placed: 2, unplaced: 2 });
    expect([a, b, c, d].map(folderOf)).toEqual(['المنشد', 'المنشد', null, null]);
  });

  it('a folder with one folder under it and no work is passed through (ق-14.6); the range holds what is under', () => {
    film(`${PLAYS}\\قديم\\الأبيض والأسود\\أ`, 'x.mp4');
    film(`${PLAYS}\\قديم\\الأبيض والأسود\\ب`, 'x.mp4');
    film(`${PLAYS}\\جديد\\ج\\د`, 'x.mp4');
    film(`${PLAYS}\\قديم\\الأبيض والأسود\\أ\\ب\\ت`, 'x.mp4');
    buildSectionFolders(db, 1, [PLAYS], 100);
    expect(rows().map((x) => [x.display_name, x.pass_through, x.lo, x.hi, x.titles_here, x.titles_total])).toEqual([
      ['المسرحيات', 0, 1, 7, 0, 4],
      ['جديد', 1, 2, 3, 0, 1],
      ['ج', 0, 3, 3, 1, 1],
      ['قديم', 1, 4, 7, 0, 3],
      // «أ» now holds the files of two works: the film in it is shown there, and a folder with one
      // folder under it and a work of its own is not passed through
      ['الأبيض والأسود', 0, 5, 7, 1, 3],
      ['أ', 0, 6, 7, 1, 2],
      ['ب', 0, 7, 7, 1, 1],
    ]);
  });

  it('the numbers stay (ق-14.7): the same build changes nothing; a new folder is added; a work that moves follows; a gone folder goes', () => {
    const a = film(`${PLAYS}\\أ\\x`, 'x.mp4');
    const b = film(`${PLAYS}\\ب\\y`, 'y.mp4');
    buildSectionFolders(db, 1, [PLAYS], 100);
    const ids = new Map(rows().map((x) => [x.path_key, x.id]));
    expect(buildSectionFolders(db, 1, [PLAYS], 200)).toMatchObject({ inserted: 0, updated: 0, deleted: 0 });
    expect(db.prepare('SELECT max(built_at) AS t FROM catalog_folders').get()).toEqual({ t: 100 });
    // a third folder between them: the ranges after it move, the numbers do not
    film(`${PLAYS}\\آ\\z`, 'z.mp4');
    expect(buildSectionFolders(db, 1, [PLAYS], 300)).toMatchObject({ inserted: 1, deleted: 0 });
    for (const [key, id] of ids) expect(rows().find((x) => x.path_key === key)?.id).toBe(id);
    // b moves into أ; ب is gone
    db.prepare('UPDATE media_files SET nas_path = ? WHERE title_id = ?').run(`${PLAYS}\\أ\\w\\y.mp4`, b);
    db.prepare('UPDATE titles SET file_folder = ? WHERE id = ?').run(`${PLAYS}\\أ\\w`, b);
    expect(buildSectionFolders(db, 1, [PLAYS], 400)).toMatchObject({ deleted: 1 });
    expect(folderOf(b)).toBe('أ');
    expect(folderOf(a)).toBe('أ');
    expect(rows().map((x) => x.display_name)).toEqual(['المسرحيات', 'أ', 'آ']);
    // everything gone: no folder left, no work pointing at one
    db.raw.exec('DELETE FROM titles');
    expect(buildSectionFolders(db, 1, [PLAYS], 500)).toMatchObject({ folders: 0, deleted: 3 });
    expect(rows()).toEqual([]);
  });

  it('films loose in a share\'s own folder: that folder is theirs to be shown in', () => {
    const a = title('movie', { files: [`${H}\\sa7-09\\a.mp4`] });
    const b = title('movie', { files: [`${H}\\sa7-09\\b.mp4`] });
    expect(buildSectionFolders(db, 1, null, 100)).toMatchObject({ placed: 2, folders: 1 });
    expect([a, b].map(folderOf)).toEqual(['sa7-09', 'sa7-09']);
  });

  it('a film alone in a share\'s own folder: shown at the root, with the library\'s folders or without', () => {
    const a = title('movie', { files: [`${H}\\sa7-09\\a.mp4`] });
    expect(buildSectionFolders(db, 1, [`${H}\\sa7-09`], 100)).toMatchObject({ placed: 1 });
    expect(folderOf(a)).toBe('sa7-09');
    db.raw.exec('DELETE FROM catalog_folders');
    expect(buildSectionFolders(db, 1, null, 100)).toMatchObject({ placed: 1, roots: 'shared' });
    expect(folderOf(a)).toBe('sa7-09');
  });

  it('a library with a folder and a folder inside it: the tree starts at the outer, the work is shown at the inner', () => {
    const s = title('series', { section: 2, folder: `${ASIAN}\\2023\\أ`, files: [`${ASIAN}\\2023\\أ\\1.mp4`] });
    buildSectionFolders(db, 2, [ASIAN, `${ASIAN}\\2023`], 100);
    expect(rows(2).map((x) => [x.display_name, x.depth])).toEqual([['المسلسلات الاسيوية', 0], ['2023', 1]]);
    expect(folderOf(s)).toBe('2023');
  });

  it('a work that leaves every root while its folder stays: it has no folder any more', () => {
    const a = film(`${PLAYS}\\أ\\x`, 'x.mp4');
    film(`${PLAYS}\\أ\\y`, 'y.mp4');
    buildSectionFolders(db, 1, [PLAYS], 100);
    expect(folderOf(a)).toBe('أ');
    db.prepare('UPDATE media_files SET nas_path = ? WHERE title_id = ?').run(`${H}\\sa7-07\\z\\x.mp4`, a);
    db.prepare('UPDATE titles SET file_folder = ? WHERE id = ?').run(`${H}\\sa7-07\\z`, a);
    expect(buildSectionFolders(db, 1, [PLAYS], 200)).toMatchObject({ placed: 1, unplaced: 1 });
    expect(folderOf(a)).toBeNull();
  });

  it('the sections are their own: the same folder in two libraries is a row in each', () => {
    film(`${PLAYS}\\أ\\x`, 'x.mp4');
    title('video', { section: 3, fileFolder: `${PLAYS}\\أ\\x`, files: [`${PLAYS}\\أ\\x\\x.mp4`] });
    buildSectionFolders(db, 1, [PLAYS], 100);
    buildSectionFolders(db, 3, [PLAYS], 100);
    expect(db.prepare('SELECT section_id, path_key FROM catalog_folders ORDER BY section_id, lo').all()).toEqual([
      { section_id: 1, path_key: 'sa7-05/sa7/sa7/المسرحيات' }, { section_id: 1, path_key: 'sa7-05/sa7/sa7/المسرحيات/أ' },
      { section_id: 3, path_key: 'sa7-05/sa7/sa7/المسرحيات' }, { section_id: 3, path_key: 'sa7-05/sa7/sa7/المسرحيات/أ' },
    ]);
  });
});

describe('where a section\'s tree starts (ق-14.15)', () => {
  const p = (s: string) => uncParts(`${H}\\${s}`) as string[];
  const names = (tops: string[][]) => tops.map((t) => t.join('/'));
  it('one root: itself', () => {
    expect(names(topFolders([p('sa7-02\\الافلام\\الافلام العربية')]))).toEqual(['sa7-02/الافلام/الافلام العربية']);
  });
  it('roots on one share start where they meet, below the share', () => {
    const ramadan = ['2019\\شامية', '2020\\شامية', '2018\\جميع المسلاسلات الرمضانية 2018\\مسلسلات شامية'].map((x) => p(`sa7-08\\مكتبة رمضان\\${x}`));
    expect(names(topFolders(ramadan))).toEqual(['sa7-08/مكتبة رمضان']);
  });
  it('roots that meet only at the share stay as they are, unless their names are twins: then each goes one folder up, never to the share', () => {
    expect(names(topFolders([p('sa7-02\\افلام'), p('sa7-02\\الافلام التركية')]))).toEqual(['sa7-02/افلام', 'sa7-02/الافلام التركية']);
    // the same name on two shares: each is shown under its parent
    expect(names(topFolders([p('sa7-05\\SA7\\المسلسلات الاسيوية\\2023'), p('sa7-07\\كوري\\2023')]))).toEqual(['sa7-05/SA7/المسلسلات الاسيوية', 'sa7-07/كوري']);
    // twins right under their shares cannot go up
    expect(names(topFolders([p('sa7-05\\2023'), p('sa7-07\\2023')]))).toEqual(['sa7-05/2023', 'sa7-07/2023']);
  });
  it('parts of series as roots: under the series', () => {
    const anime = [p('sa7-04\\انمي\\سيبستون\\part1'), p('sa7-06\\قديم\\ون بيس\\part1'), p('sa7-06\\قديم\\ون بيس\\part2')];
    expect(names(topFolders(anime))).toEqual(['sa7-04/انمي/سيبستون', 'sa7-06/قديم/ون بيس']);
  });
  it('a root inside another is not a top; the same root twice is one', () => {
    expect(names(topFolders([p('sa7-05\\a\\b'), p('sa7-05\\a'), p('SA7-05\\A')]))).toEqual(['sa7-05/a']);
    // roots that meet only at the share, one inside another
    expect(names(topFolders([p('sa7-05\\a'), p('sa7-05\\a\\x'), p('sa7-05\\b')]))).toEqual(['sa7-05/a', 'sa7-05/b']);
  });
});
