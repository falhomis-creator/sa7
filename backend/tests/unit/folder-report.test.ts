// T137.3 — decision ق-14: the text the owner reads on the server (dist/cli/folders.js).
import { beforeEach, describe, expect, it } from 'vitest';
import { buildSectionFolders } from '../../src/catalog/folders.js';
import { findReport, nasReport, portalFilesByFolder, sectionReport, sectionsReport } from '../../src/catalog/folderReport.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { searchText } from '../../src/db/normalize.js';
import { NasTreeReader } from '../../src/nas/tree.js';
import type { DirEntry } from '../../src/nas/watch.js';

const H = '\\\\192.168.50.233';
let db: Db;
const fs: Record<string, string[]> = {
  [`${H}\\sa7-05`]: ['SA7/'],
  [`${H}\\sa7-05\\SA7`]: ['المسرحيات/', 'مسلسلات طويلة/'],
  [`${H}\\sa7-05\\SA7\\المسرحيات`]: ['مدرسة المشاغبين/'],
  [`${H}\\sa7-05\\SA7\\المسرحيات\\مدرسة المشاغبين`]: ['1.mp4', '2.mp4', '3.mp4'],
  [`${H}\\sa7-05\\SA7\\مسلسلات طويلة`]: ['هارون الرشيد/'],
  [`${H}\\sa7-05\\SA7\\مسلسلات طويلة\\هارون الرشيد`]: ['1.mp4', '2.mp4'],
};

beforeEach(async () => {
  db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec(`INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES (1, '${'a'.repeat(32)}', 'المسرحيات', 'movies', 'active'), (2, '${'b'.repeat(32)}', 'فارغ', 'series', 'pending')`);
  const plays = `${H}\\sa7-05\\SA7\\المسرحيات`;
  for (const [id, part] of [[1, '1'], [2, '2']] as const) {
    db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, file_folder) VALUES (?, ?, 1, 'movie', ?, 'x', 1, ?, 1, ?)`).run(
      id, String(id).padStart(32, '0'), `School ${part}`, searchText('School of Troublemakers', 'مدرسة المشاغبين'), `${plays}\\مدرسة المشاغبين`,
    );
    db.prepare(`INSERT INTO media_files (jf_source_id, jf_item_id, title_id, version_index, file_name, nas_path, seen_run) VALUES (?, 'i', ?, 0, 'f', ?, 1)`).run(`s${id}`, id, `${plays}\\مدرسة المشاغبين\\${part}.mp4`);
  }
  buildSectionFolders(db, 1, [plays], 100);
  db.prepare("INSERT INTO settings (key, value) VALUES ('nas.watch_shares', '[\"sa7-05\"]')").run();
  const list = async (p: string): Promise<DirEntry[]> => (fs[p] ?? []).map((n) => (n.endsWith('/') ? { name: n.slice(0, -1), dir: true } : { name: n, dir: false }));
  const r = new NasTreeReader({ db, jf: { hasAdminKey: true, virtualFolders: async () => [{ Name: 'المسرحيات', Locations: [plays] }] }, nasRoot: H, list });
  await r.start('admin')?.done;
});

describe('the report', () => {
  it('the portal\'s files under every folder', () => {
    const m = portalFilesByFolder(db);
    expect([m.get('sa7-05'), m.get('sa7-05/sa7/المسرحيات'), m.get('sa7-05/sa7/المسرحيات/مدرسة المشاغبين'), m.get('sa7-05/sa7/مسلسلات طويلة')]).toEqual([2, 2, 2, undefined]);
  });

  it('the sections, with the works placed and not', () => {
    const t = sectionsReport(db).join('\n');
    expect(t).toMatch(/1 {2}active .* 2 \/ 0 .*المسرحيات: المسرحيات/);
    expect(t).toMatch(/2 {2}pending .* 0 \/ 0 .*فارغ: -/);
  });

  it('a section\'s folders against the NAS: the play has three files there and two in the portal', () => {
    const t = sectionReport(db, 1).join('\n');
    expect(t).toContain('مدرسة المشاغبين - 2 / 2 - 2 / 3  <- differs');
    expect(t).toContain(`المسرحيات (passed through) - 0 / 2 - 2 / 3  <- differs   ${H}\\sa7-05\\SA7\\المسرحيات`);
    expect(sectionReport(db, 2).join('\n')).toContain('no folders');
    expect(sectionReport(db, 9)).toEqual(['no section 9']);
  });

  it('the NAS: a folder in no library is said so; the last run', () => {
    const t = nasReport(db, 'sa7-05', { depth: 4 }).join('\n');
    expect(t).toContain('هارون الرشيد - 2 / 0 <- - NOT IN A LIBRARY');
    expect(t).toContain('المسرحيات - 3 / 2 <- - library folder: المسرحيات');
    // a folder with a library's folder under it is not called "not in a library"
    expect(t).toContain('SA7 - 5 / 2 <- - partly in libraries');
    expect(t).toContain('مسلسلات طويلة - 2 / 0 <- - NOT IN A LIBRARY');
    expect(t).toMatch(/last run: ok, 6 folders in 0 minutes/);
    expect(nasReport(db, 'sa7-05', { depth: 1 }).join('\n')).not.toContain('هارون');
  });

  it('find: on the NAS and in the portal', () => {
    const h = findReport(db, 'هارون').join('\n');
    expect(h).toContain(`${H}\\sa7-05\\SA7\\مسلسلات طويلة\\هارون الرشيد - 2 / 0 <- - NOT IN A LIBRARY`);
    expect(h).toContain('in the portal, works found by "هارون":\n  none');
    const m = findReport(db, 'مدرسه المشاغبين').join('\n');
    expect(m).toContain('School 1 (movie) - المسرحيات [active] - folder: مدرسة المشاغبين');
    expect(findReport(db, '!!')).toEqual(['nothing to look for']);
  });
});
