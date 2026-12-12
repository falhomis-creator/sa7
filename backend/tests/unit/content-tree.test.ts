// T138.1 — decision ق-14 (FR-1619; contract 6.14): the content tree of /admin, read-only.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ContentTree, COLLECTIVE_MIN_FILES, counted, keyOf, PAGE } from '../../src/admin/contentTree.js';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { buildSectionFolders } from '../../src/catalog/folders.js';
import { refreshSearchText } from '../../src/catalog/searchNames.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { searchText } from '../../src/db/normalize.js';
import { NasTreeReader } from '../../src/nas/tree.js';
import type { DirEntry } from '../../src/nas/watch.js';

const H = '\\\\192.168.50.233';
const PLAYS = `${H}\\sa7-05\\SA7\\المسرحيات`;
const SHAMI = `${H}\\sa7-08\\مكتبة رمضان\\2018\\مسلسلات شامية`;
const SYR = `${SHAMI}\\مسلاسلات سورية تاريخية`;
const SHEILAT = `${H}\\sa7-02\\شيلات`;
const nums = (n: number, ext = 'mp4') => Array.from({ length: n }, (_, i) => `${i + 1}.${ext}`);

let db: Db;
let tree: ContentTree;
let clock: number;
let next = 0;
const fs: Record<string, string[] | 'fail'> = {};
const jfId = (id: number) => String(id).padStart(32, '0');

function title(section: number, kind: string, name: string, o: { folder?: string; fileFolder?: string; files: string[]; seasons?: { name: string; files: string[] }[] }): number {
  const id = ++next;
  db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, folder, file_folder) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1, ?, ?)`).run(
    id, jfId(id), section, kind, name, name, searchText(name), o.folder ?? null, o.fileFolder ?? null,
  );
  let f = 0;
  const file = (path: string, season: number | null, episode: number | null) =>
    db.prepare(`INSERT INTO media_files (jf_source_id, jf_item_id, title_id, episode_id, version_index, file_name, nas_path, seen_run) VALUES (?, 'i', ?, ?, 0, ?, ?, 1)`).run(`${id}-${f++}`, id, episode, path.split('\\').pop() as string, path);
  for (const p of o.files) file(p, null, null);
  (o.seasons ?? []).forEach((s, si) => {
    const sid = Number(db.prepare('INSERT INTO seasons (jf_id, title_id, number, name, episode_count, seen_run) VALUES (?, ?, ?, ?, ?, 1)').run(`${id}s${si}`.padEnd(32, 'x'), id, si + 1, s.name, s.files.length).lastInsertRowid);
    s.files.forEach((p, ei) => {
      const eid = Number(db.prepare('INSERT INTO episodes (jf_id, title_id, season_id, season_no, number, name, added_at, sort_key, seen_run) VALUES (?, ?, ?, ?, ?, ?, 1, ?, 1)').run(`${id}e${si}-${ei}`.padEnd(32, 'y'), id, sid, si + 1, ei + 1, `الحلقة ${ei + 1}`, si * 1000 + ei).lastInsertRowid);
      file(p, sid, eid);
    });
  });
  refreshSearchText(db, id);
  return id;
}

beforeEach(async () => {
  next = 0;
  clock = Date.UTC(2026, 11, 12, 4, 0, 0);
  db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status, tab_id, sort_order) VALUES
      (1, '${'a'.repeat(32)}', 'المسرحيات', 'movies', 'active', 1, 1),
      (2, '${'b'.repeat(32)}', 'مسلسلات رمضان', 'series', 'active', 2, 1),
      (3, '${'c'.repeat(32)}', 'الشيلات', 'audio', 'hidden', 4, 1),
      (4, '${'d'.repeat(32)}', 'بلا تبويب', 'movies', 'active', NULL, 1);
    INSERT INTO sync_runs (kind, source, status) VALUES ('full', 'boot', 'ok');
  `);
  // plays: one in two parts, one alone
  title(1, 'movie', 'School 1', { fileFolder: `${PLAYS}\\مدرسة المشاغبين`, files: [`${PLAYS}\\مدرسة المشاغبين\\1.mp4`] });
  title(1, 'movie', 'School 2', { fileFolder: `${PLAYS}\\مدرسة المشاغبين`, files: [`${PLAYS}\\مدرسة المشاغبين\\2.mp4`] });
  const alone = title(1, 'movie', 'العيال كبرت', { fileFolder: `${PLAYS}\\العيال كبرت`, files: [`${PLAYS}\\العيال كبرت\\a.avi`] });
  db.prepare("INSERT INTO title_overrides (title_jf_id, hidden) VALUES (?, 1)").run(jfId(alone));
  // a folder read as one series, with two series in it; one has two files the portal lacks
  title(2, 'series', 'مسلاسلات سورية تاريخية', {
    folder: SYR, files: [],
    seasons: [
      { name: 'هارون الرشيد', files: nums(6).map((f) => `${SYR}\\هارون الرشيد\\${f}`) },
      { name: 'الزير سالم', files: nums(5).map((f) => `${SYR}\\الزير سالم\\${f}`) },
    ],
  });
  title(2, 'series', 'ضيعة ضايعة', { folder: `${SHAMI}\\ضيعة ضايعة`, files: [], seasons: [{ name: 'الموسم 1', files: nums(3).map((f) => `${SHAMI}\\ضيعة ضايعة\\S1\\${f}`) }] });
  title(3, 'audio', 'شيلة', { files: [`${SHEILAT}\\المنشد\\1.mp3`] });
  buildSectionFolders(db, 1, [PLAYS], 1);
  buildSectionFolders(db, 2, [SHAMI], 1);
  buildSectionFolders(db, 3, [SHEILAT], 1);
  // the NAS
  Object.assign(fs, {
    [`${H}\\sa7-05`]: ['SA7/', 'NVR/'],
    [`${H}\\sa7-05\\SA7`]: ['المسرحيات/', 'مسلسلات طويلة/'],
    [PLAYS]: ['مدرسة المشاغبين/', 'العيال كبرت/', 'صور/'],
    [`${PLAYS}\\صور`]: ['a.jpg', 'b.mp4.part', 'c.dat'],
    [`${PLAYS}\\مدرسة المشاغبين`]: ['1.mp4', '2.mp4', '3.mp4'],
    [`${PLAYS}\\العيال كبرت`]: ['a.avi'],
    [`${H}\\sa7-05\\SA7\\مسلسلات طويلة`]: ['الهيبة/', 'باب الحارة/'],
    [`${H}\\sa7-05\\SA7\\مسلسلات طويلة\\الهيبة`]: nums(12),
    [`${H}\\sa7-05\\SA7\\مسلسلات طويلة\\باب الحارة`]: 'fail',
    [`${H}\\sa7-08`]: ['مكتبة رمضان/'],
    [`${H}\\sa7-08\\مكتبة رمضان`]: ['2018/'],
    [`${H}\\sa7-08\\مكتبة رمضان\\2018`]: ['مسلسلات شامية/'],
    [SHAMI]: ['مسلاسلات سورية تاريخية/', 'ضيعة ضايعة/'],
    [SYR]: ['هارون الرشيد/', 'الزير سالم/'],
    [`${SYR}\\هارون الرشيد`]: nums(8),
    [`${SYR}\\الزير سالم`]: nums(5),
    [`${SHAMI}\\ضيعة ضايعة`]: ['S1/'],
    [`${SHAMI}\\ضيعة ضايعة\\S1`]: nums(3),
    [`${H}\\sa7-02`]: ['شيلات/'],
    [SHEILAT]: ['المنشد/'],
    [`${SHEILAT}\\المنشد`]: ['1.mp3'],
  });
  db.prepare("INSERT INTO settings (key, value) VALUES ('nas.watch_shares', '[\"sa7-02\",\"sa7-05\",\"sa7-08\"]')").run();
  const list = async (p: string): Promise<DirEntry[]> => {
    const e = fs[p];
    if (e === 'fail' || e === undefined) throw Object.assign(new Error('no answer'), { code: 'ETIMEDOUT' });
    return e.map((n) => (n.endsWith('/') ? { name: n.slice(0, -1), dir: true } : { name: n, dir: false }));
  };
  const libs = [{ Name: 'المسرحيات', Locations: [PLAYS] }, { Name: 'مسلسلات رمضان', Locations: [SHAMI] }, { Name: 'الشيلات', Locations: [SHEILAT] }];
  await new NasTreeReader({ db, jf: { hasAdminKey: true, virtualFolders: async () => libs }, nasRoot: H, list, now: () => clock }).start('admin')?.done;
  tree = new ContentTree(db, () => clock);
});
afterEach(() => db.close());

const names = (ref: string, offset = 0) => tree.children(ref, offset).items.map((n) => n.name);
const nasId = (path: string) => (db.prepare('SELECT id FROM nas_tree WHERE path_key = ?').get(keyOf(path)) as { id: number }).id;
const find = (ref: string, name: string) => tree.children(ref).items.find((n) => n.name === name);

describe('the subscribers\' view', () => {
  it('the top: the two branches, the tabs that hold sections, and the sections in no tab', () => {
    expect(names('root')).toEqual(['على الـ NAS وغير مربوط', 'مربوط وغير ظاهر', 'أفلام', 'مسلسلات', 'صوتيات', 'أقسام بلا تبويب']);
    expect(tree.children('root').items.map((n) => n.sub)).toEqual(['مجلد واحد', 'أقسام غير مفعّلة: 1 · أعمال مخفية: 1 · مجلدات جامعة: 1', 'قسم واحد', 'قسم واحد', 'قسم واحد', 'قسم واحد']);
    expect(tree.children('root').items[0]).toMatchObject({ ref: 'branch:unlinked', sub: 'مجلد واحد', verdict: { code: 'unlinked' } });
    expect(names('notab')).toEqual(['بلا تبويب']);
  });

  it('a tab\'s sections with the files on both sides and their verdict', () => {
    expect(tree.children('tab:1').items).toEqual([
      { ref: 'section:1', kind: 'section', name: 'المسرحيات', sub: '3 أعمال · مفعّل', leaf: false, nas: 4, portal: 3, verdict: { code: 'partial', text: 'جزئي: ينقص البوابة ملف واحد من ملفات الـ NAS', tone: 'warn' } },
    ]);
    expect(tree.children('tab:4').items[0]).toMatchObject({ name: 'الشيلات', verdict: { code: 'section_off', text: 'القسم مخفي: لا يراه المشتركون' } });
  });

  it('a section, its folders and works; a series, its groups and episodes', () => {
    expect(names('section:1')).toEqual(['المسرحيات']);
    const root = tree.children('section:1').items[0];
    expect(root).toMatchObject({ kind: 'folder', nas: 4, portal: 3 });
    expect(names(root?.ref as string)).toEqual(['مدرسة المشاغبين', 'العيال كبرت']);
    const parts = find(root?.ref as string, 'مدرسة المشاغبين');
    expect(parts).toMatchObject({ nas: 3, portal: 2, verdict: { code: 'partial' } });
    expect(find(root?.ref as string, 'العيال كبرت')).toMatchObject({ kind: 'title', verdict: { code: 'hidden' } });
    expect(names(parts?.ref as string)).toEqual(['School 1', 'School 2']);
    expect(counted(0, { one: 'a', two: 'b', few: 'c', many: 'd', unit: 'e', none: 'f' })).toBe('f');
    expect([3, 10, 11, 99, 100, 102, 103, 1244].map((n) => counted(n, { one: '', two: '', few: 'ملفات', many: 'ملفاً', unit: 'ملف', none: '' }))).toEqual(['3 ملفات', '10 ملفات', '11 ملفاً', '99 ملفاً', '100 ملف', '102 ملف', '103 ملفات', '1,244 ملفاً']);
    // the series read from a collective folder
    const shami = tree.children('section:2').items[0];
    const syr = find(shami?.ref as string, 'مسلاسلات سورية تاريخية');
    expect(syr).toMatchObject({ kind: 'title', nas: 13, portal: 11, verdict: { code: 'collective', text: 'مجلد جامع قُرئ مسلسلاً واحداً' } });
    expect(names(syr?.ref as string)).toEqual(['هارون الرشيد', 'الزير سالم']);
    const haroun = tree.children(syr?.ref as string).items[0];
    expect(haroun).toMatchObject({ kind: 'season', sub: '6 حلقات' });
    expect(names(haroun?.ref as string)).toHaveLength(6);
    // a series with a season folder is not collective
    expect(find(shami?.ref as string, 'ضيعة ضايعة')).toMatchObject({ verdict: { code: 'visible' } });
  });

  it('works a hundred a page (ق-14.21)', () => {
    const f = `${PLAYS}\\كثير`;
    for (let i = 0; i < PAGE + 5; i++) title(1, 'movie', `مسرحية ${String(i).padStart(3, '0')}`, { fileFolder: f, files: [`${f}\\${i}.mp4`] });
    buildSectionFolders(db, 1, [PLAYS], 2);
    const many = find(tree.children('section:1').items[0]?.ref as string, 'كثير');
    const p1 = tree.children(many?.ref as string);
    expect([p1.items.length, p1.next]).toEqual([PAGE, PAGE]);
    const p2 = tree.children(many?.ref as string, PAGE);
    expect([p2.items.length, p2.next, p2.items[0]?.name]).toEqual([5, null, 'مسرحية 100']);
  });

  it('works in a section outside any folder, a hundred a page; a section whose folder is not in the picture', () => {
    for (let i = 0; i < PAGE + 1; i++) title(4, 'movie', `فيلم ${i}`, { files: [] });
    expect([tree.children('section:4').items.length, tree.children('section:4').next]).toEqual([PAGE, PAGE]);
    db.prepare('UPDATE nas_tree SET gone_at = 1 WHERE path_key = ?').run(keyOf(SHEILAT));
    expect(tree.children('tab:4').items[0]).toMatchObject({ nas: null, portal: 1 });
  });

  it('the hidden branch: sections not on, works hidden, folders read as one series', () => {
    expect(tree.children('branch:hidden').items.map((n) => [n.name, n.sub])).toEqual([
      ['أقسام غير مفعّلة', 'قسم واحد'], ['أعمال مخفية من الإدارة', 'عمل واحد'], ['مجلدات جامعة قُرئ كل منها مسلسلاً واحداً', 'مسلسل واحد'],
    ]);
    expect(names('group:sections')).toEqual(['الشيلات']);
    expect(names('group:hidden')).toEqual(['العيال كبرت']);
    expect(names('group:collective')).toEqual(['مسلاسلات سورية تاريخية']);
    // a hiding for a while counts until it ends
    db.prepare("INSERT INTO title_overrides (title_jf_id, hidden_until) VALUES (?, ?)").run(jfId(1), Math.floor(clock / 1000) + 60);
    expect(names('group:hidden')).toEqual(['School 1', 'العيال كبرت']);
    expect(tree.node(`title:${jfId(1)}`)?.node.verdict.code).toBe('hidden');
    clock += 120_000;
    expect(names('group:hidden')).toEqual(['العيال كبرت']);
    expect(tree.node(`title:${jfId(1)}`)?.node.verdict.code).toBe('visible');
  });
});

describe('the NAS\'s view', () => {
  it('the shares and their folders: on the NAS against the portal, with a verdict each', () => {
    expect(tree.children('nasroot').items.map((n) => [n.name, n.nas, n.portal, n.verdict.code])).toEqual([
      ['sa7-02', 1, 1, 'has_libraries'], ['sa7-05', 16, 3, 'has_libraries'], ['sa7-08', 16, 14, 'has_libraries'],
    ]);
    const sa705 = `nas:${nasId(`${H}\\sa7-05`)}`;
    expect(tree.children(sa705).items.map((n) => [n.name, n.verdict.code])).toEqual([['NVR', 'ignored'], ['SA7', 'has_libraries']]);
    const long = `nas:${nasId(`${H}\\sa7-05\\SA7\\مسلسلات طويلة`)}`;
    expect(tree.children(long).items.map((n) => [n.name, n.nas, n.portal, n.verdict.code])).toEqual([['الهيبة', 12, 0, 'unlinked'], ['باب الحارة', 0, 0, 'unread']]);
    expect(find(`nas:${nasId(PLAYS)}`, 'مدرسة المشاغبين')).toMatchObject({ nas: 3, portal: 2, verdict: { code: 'partial' } });
    expect(find(`nas:${nasId(SHAMI)}`, 'مسلاسلات سورية تاريخية')).toMatchObject({ verdict: { code: 'collective' } });
    expect(find(`nas:${nasId(SHEILAT)}`, 'المنشد')).toMatchObject({ verdict: { code: 'section_off' } });
    expect(tree.children(`nas:${nasId(PLAYS)}`).items.map((n) => [n.name, n.verdict.code])).toEqual([['العيال كبرت', 'visible'], ['صور', 'empty'], ['مدرسة المشاغبين', 'partial']]);
  });

  it('the unlinked branch: the highest folders no library holds, the largest first', () => {
    expect(tree.children('branch:unlinked').items.map((n) => [n.name, n.nas])).toEqual([['مسلسلات طويلة', 12]]);
    // the library of the chants is gone: its share holds nothing linked, so the share itself is the highest
    db.prepare("UPDATE nas_tree SET libraries = NULL, is_location = 0 WHERE path_key LIKE 'sa7-02%'").run();
    db.prepare("INSERT INTO nas_tree_runs (source, status, started_at) VALUES ('admin', 'ok', 1)").run();
    expect(tree.children('branch:unlinked').items.map((n) => [n.name, n.nas])).toEqual([['مسلسلات طويلة', 12], ['sa7-02', 1]]);
  });

  it('a folder the library holds and the portal does not', () => {
    db.raw.exec('DELETE FROM media_files WHERE nas_path LIKE \'%ضيعة ضايعة%\'');
    db.prepare("INSERT INTO sync_runs (kind, source, status) VALUES ('incremental', 'timer', 'ok')").run();
    expect(find(`nas:${nasId(SHAMI)}`, 'ضيعة ضايعة')).toMatchObject({ portal: 0, verdict: { code: 'not_in_portal' } });
  });
});

describe('one node in full', () => {
  it('an unlinked folder: the page of NAS folders when its look knows it (or its parent); else the look itself', () => {
    const long = keyOf(`${H}\\sa7-05\\SA7\\مسلسلات طويلة`) as string;
    let d = tree.node(`nas:${nasId(`${H}\\sa7-05\\SA7\\مسلسلات طويلة\\الهيبة`)}`);
    expect(d?.actions).toEqual([{ type: 'reread', folder: `${long}/الهيبة` }, { type: 'scanNew' }]);
    expect(d?.guidance).toContain('«فحص المجلدات الجديدة الآن»');
    db.prepare("INSERT INTO nas_folders (id, path_key, path, name, share, status, origin, first_seen_at, last_seen_at) VALUES (7, ?, 'p', 'مسلسلات طويلة', 'sa7-05', 'new', 'scan', 1, 1)").run(long);
    d = tree.node(`nas:${nasId(`${H}\\sa7-05\\SA7\\مسلسلات طويلة\\الهيبة`)}`);
    expect(d?.actions).toEqual([{ type: 'reread', folder: `${long}/الهيبة` }, { type: 'openNasFolders', nasFolderId: 7 }]);
    expect(d?.guidance).toContain('المجلد الأعلى منه');
    d = tree.node(`nas:${nasId(`${H}\\sa7-05\\SA7\\مسلسلات طويلة`)}`);
    expect(d).toMatchObject({ view: 'nas', nasPath: `${H}\\sa7-05\\SA7\\مسلسلات طويلة`, actions: [{ type: 'reread' }, { type: 'openNasFolders', nasFolderId: 7 }] });
    expect(d?.path).toEqual(['nasroot', `nas:${nasId(`${H}\\sa7-05`)}`, `nas:${nasId(`${H}\\sa7-05\\SA7`)}`, `nas:${nasId(`${H}\\sa7-05\\SA7\\مسلسلات طويلة`)}`]);
    expect(d?.facts.map((f) => f.label)).toEqual(['على الـ NAS (هو وما تحته)', 'في البوابة', 'ملفات فيه مباشرة', 'مجلدات فيه مباشرة', 'المكتبات']);
    // what Jellyfin does not read, only when there is some
    expect(tree.node(`nas:${nasId(`${PLAYS}\\صور`)}`)?.facts.slice(2, 4)).toEqual([{ label: 'ملفات فيه مباشرة', value: '0' }, { label: 'لا يقرؤها Jellyfin أو لم تكتمل', value: '2' }]);
  });

  it('a folder short of files: sync this folder or the library; a section not on: turn it on', () => {
    const f = find(tree.children('section:1').items[0]?.ref as string, 'مدرسة المشاغبين');
    const d = tree.node(f?.ref as string);
    expect(d?.actions).toEqual([
      { type: 'reread', folder: keyOf(`${PLAYS}\\مدرسة المشاغبين`) },
      { type: 'syncFolder', sectionId: 1, path: `${H}\\sa7-05\\SA7\\المسرحيات\\مدرسة المشاغبين` },
      { type: 'syncLibrary', sectionId: 1 },
    ]);
    expect(d?.path).toEqual(['root', 'tab:1', 'section:1', tree.children('section:1').items[0]?.ref, f?.ref]);
    expect(tree.node(`nas:${nasId(`${SHEILAT}\\المنشد`)}`)?.actions).toContainEqual({ type: 'activateSection', sectionId: 3 });
    // a folder the portal holds in full: read it again, nothing to sync
    expect(tree.node(`nas:${nasId(`${PLAYS}\\العيال كبرت`)}`)?.actions).toEqual([{ type: 'reread', folder: keyOf(`${PLAYS}\\العيال كبرت`) }]);
    // above a library's folder: nothing to link
    expect(tree.node(`nas:${nasId(`${H}\\sa7-05\\SA7`)}`)).toMatchObject({ guidance: null, actions: [{ type: 'reread' }] });
    expect(tree.node('section:3')?.actions).toEqual([{ type: 'activateSection', sectionId: 3 }, { type: 'syncLibrary', sectionId: 3 }]);
  });

  it('a work: its corrections; hidden, shown again; read as one series: what to do on the NAS', () => {
    expect(tree.node(`title:${jfId(3)}`)?.actions).toEqual([{ type: 'unhide', titleId: jfId(3) }, { type: 'fixTitle', titleId: jfId(3) }]);
    const syr = tree.node(`title:${jfId(4)}`);
    expect(syr?.node.verdict.code).toBe('collective');
    expect(syr?.guidance).toContain('وفيه مسلسلات: الزير سالم، هارون الرشيد');
    expect(syr?.guidance).toContain('انقل مجلداتها مستوى واحداً إلى أعلى');
    expect(syr?.actions.map((a) => a.type)).toEqual(['reread', 'syncFolder', 'fixTitle']);
    expect(syr?.nasPath).toBe(`${H}\\sa7-08\\مكتبة رمضان\\2018\\مسلسلات شامية\\مسلاسلات سورية تاريخية`);
    expect(tree.node(`nas:${nasId(SYR)}`)?.guidance).toContain('هارون الرشيد');
    expect(tree.node('title:' + 'f'.repeat(32))).toBeNull();
  });

  it('a series short of files on its folder', () => {
    db.prepare('UPDATE nas_tree SET media_total = 5 WHERE path_key = ?').run(keyOf(`${SHAMI}\\ضيعة ضايعة`));
    expect(tree.node(`title:${jfId(5)}`)?.node).toMatchObject({ nas: 5, portal: 3, verdict: { code: 'partial', text: 'جزئي: ينقص البوابة ملفان من ملفات الـ NAS' } });
  });

  it('ق-14.18: not collective when the folders inside are seasons, parts or years', () => {
    db.prepare("UPDATE nas_tree SET name = 'الموسم 1' WHERE path_key = ?").run(keyOf(`${SYR}\\هارون الرشيد`));
    db.prepare("INSERT INTO nas_tree_runs (source, status, started_at) VALUES ('admin', 'ok', 1)").run();
    expect(tree.node(`title:${jfId(4)}`)?.node.verdict.code).not.toBe('collective');
    db.prepare("UPDATE nas_tree SET name = '2018' WHERE path_key = ?").run(keyOf(`${SYR}\\هارون الرشيد`));
    db.prepare("INSERT INTO nas_tree_runs (source, status, started_at) VALUES ('admin', 'ok', 2)").run();
    expect(tree.node(`title:${jfId(4)}`)?.node.verdict.code).not.toBe('collective');
    db.prepare("UPDATE nas_tree SET name = 'هارون' WHERE path_key = ?").run(keyOf(`${SYR}\\هارون الرشيد`));
    db.prepare("INSERT INTO nas_tree_runs (source, status, started_at) VALUES ('admin', 'ok', 3)").run();
    expect(tree.node(`title:${jfId(4)}`)?.node.verdict.code).toBe('collective');
  });

  it('ق-14.18: not collective with too few files in one of them', () => {
    fs[`${SYR}\\الزير سالم`] = nums(COLLECTIVE_MIN_FILES - 1);
    db.prepare('UPDATE nas_tree SET media_here = ?, media_total = ? WHERE path_key = ?').run(COLLECTIVE_MIN_FILES - 1, COLLECTIVE_MIN_FILES - 1, keyOf(`${SYR}\\الزير سالم`));
    db.prepare("INSERT INTO nas_tree_runs (source, status, started_at) VALUES ('admin', 'ok', 1)").run();
    expect(tree.node(`title:${jfId(4)}`)?.node.verdict.code).not.toBe('collective');
  });
});

describe('search, and the counts', () => {
  it('a name finds the work (by its groups), the catalogue\'s folders and the NAS\'s, each with the way down to it', () => {
    const r = tree.search('هارون الرشيد');
    expect(r.map((x) => [x.view, x.node.kind, x.node.name])).toEqual([['portal', 'title', 'مسلاسلات سورية تاريخية'], ['nas', 'nas', 'هارون الرشيد']]);
    expect(r[0]?.path.at(-1)).toBe(`title:${jfId(4)}`);
    expect(r[1]?.path[0]).toBe('nasroot');
    // the two works find it by their folder's name (ق-13.1), then the catalogue's folder, then the NAS's
    expect(tree.search('المشاغبين').map((x) => x.node.kind)).toEqual(['title', 'title', 'folder', 'nas']);
    expect(tree.search('ه')).toEqual([]);
  });

  it('ق-14.19: counted at the first ask, again when the catalogue changed, and warmed', () => {
    const t2 = new ContentTree(db, () => clock);
    t2.warm();
    expect(t2.portalCounts().get(keyOf(`${PLAYS}\\مدرسة المشاغبين`) as string)).toBe(2);
    db.prepare("INSERT INTO media_files (jf_source_id, jf_item_id, title_id, version_index, file_name, nas_path, seen_run) VALUES ('new', 'i', 1, 1, '3.mp4', ?, 1)").run(`${PLAYS}\\مدرسة المشاغبين\\3.mp4`);
    expect(t2.portalCounts().get(keyOf(`${PLAYS}\\مدرسة المشاغبين`) as string)).toBe(3);
    const at = t2.summary().countedAt;
    clock += 60_000;
    expect(t2.summary().countedAt).toBe(at);
    expect(t2.summary()).toMatchObject({ nasFiles: 33, portalFiles: 19, unlinked: { folders: 1, files: 12 }, hidden: { sections: 1, titles: 1, collective: 1 }, picture: { status: 'partial' } });
  });
});

describe('the routes (contract 6.14)', () => {
  const PW = 'a-long-password-2026';
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  beforeEach(async () => {
    setPassword(db, 'fares', PW, clock);
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, sessionSecret: 's'.repeat(64), admin: { now: () => clock }, contentTree: tree });
    const l = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
    cookie = String(l.headers['set-cookie']).split(';')[0] as string;
  });
  afterEach(async () => app.close());
  const get = (url: string) => app.inject({ method: 'GET', url, remoteAddress: '127.0.0.1', headers: { cookie } });

  it('read the tree; refuse what is no node', async () => {
    expect((await get('/api/admin/tree/summary')).json()).toMatchObject({ portalFiles: 18 });
    expect((await get('/api/admin/tree/children')).json().items[0].ref).toBe('branch:unlinked');
    expect((await get('/api/admin/tree/children?ref=section:1')).json().items).toHaveLength(1);
    expect((await get(`/api/admin/tree/node?ref=title:${jfId(4)}`)).json().node.verdict.code).toBe('collective');
    expect((await get(`/api/admin/tree/search?q=${encodeURIComponent('الهيبة')}`)).json().items).toHaveLength(1);
    expect((await get('/api/admin/tree/children?ref=x:1')).statusCode).toBe(422);
    expect((await get('/api/admin/tree/children?ref=root&offset=-1')).statusCode).toBe(422);
    expect((await get('/api/admin/tree/node?ref=root')).statusCode).toBe(422);
    expect((await get('/api/admin/tree/node?ref=nas:999')).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/admin/tree/summary', remoteAddress: '10.0.0.5' })).statusCode).toBe(403);
  });
});
