// Section status by hand (owner decision with T042, option A): catalog/sections.ts (used by cli/section.ts).

import { describe, expect, it } from 'vitest';
import { listSections, setSectionStatus } from '../../src/catalog/sections.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';

function db(file = ':memory:'): Db {
  const d = openDatabase(file);
  migrate(d);
  d.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES
      (1, '${'a'.repeat(32)}', 'الأفلام العربية', 'movies', 'pending'),
      (2, '${'b'.repeat(32)}', 'مسلسلات', 'series', 'pending'),
      (3, '${'c'.repeat(32)}', 'قديم', 'movies', 'gone');
    INSERT INTO titles (jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run) VALUES ('${'d'.repeat(32)}', 1, 'movie', 'x', 'x', 0, 'x', 1);
  `);
  return d;
}

describe('setSectionStatus', () => {
  it('activates a section by number or by exact name, and nothing else', () => {
    const d = db();
    expect(setSectionStatus(d, '1', 'active', 100)).toMatchObject({ id: 1, status: 'active', titles: 1 });
    expect(setSectionStatus(d, 'مسلسلات', 'active')).toMatchObject({ id: 2, status: 'active' });
    expect(listSections(d).map((s) => [s.id, s.status])).toEqual([[1, 'active'], [2, 'active'], [3, 'gone']]);
    expect(d.prepare('SELECT updated_at FROM sections WHERE id = 1').get()).toEqual({ updated_at: 100 });
  });
  it('can hide it again or put it back to pending', () => {
    const d = db();
    setSectionStatus(d, '1', 'active');
    expect(setSectionStatus(d, '1', 'hidden').status).toBe('hidden');
    expect(setSectionStatus(d, '1', 'pending').status).toBe('pending');
  });
  it('refuses an unknown section, a section Jellyfin no longer has, and a name used twice', () => {
    const d = db();
    expect(() => setSectionStatus(d, '9', 'active')).toThrow('no section');
    expect(() => setSectionStatus(d, 'الأفلام', 'active')).toThrow('no section');
    expect(() => setSectionStatus(d, '3', 'active')).toThrow('no longer in Jellyfin');
    d.raw.exec(`INSERT INTO sections (id, jf_id, jf_name, kind) VALUES (4, '${'e'.repeat(32)}', 'مسلسلات', 'series')`);
    expect(() => setSectionStatus(d, 'مسلسلات', 'active')).toThrow('use its number');
  });
});
