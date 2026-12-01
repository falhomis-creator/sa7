// The migrations must say exactly what data-model.md says (T018 is the reference, T022 copies it).
// Compares every SQL block of a "# NNN_name" section with migrations/NNN_name.sql, ignoring
// comments and spacing. Skipped when the specs folder is not next to the backend.

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { loadMigrations } from '../../src/db/migrate.js';

const DOC = new URL('../../../specs/001-sa7-portal/data-model.md', import.meta.url);

const normalize = (sql: string): string =>
  sql
    .replace(/--[^\n]*/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s*([(),;])\s*/g, '$1')
    .trim();

describe.skipIf(!existsSync(DOC))('migrations match data-model.md', () => {
  const doc = existsSync(DOC) ? readFileSync(DOC, 'utf8') : '';
  for (const m of loadMigrations()) {
    const tag = `${String(m.version).padStart(3, '0')}_${m.name}`;
    it(`${tag}.sql`, () => {
      const start = doc.indexOf(`\n# ${tag}`);
      expect(start, `section "# ${tag}" in data-model.md`).toBeGreaterThan(-1);
      const next = doc.indexOf('\n# ', start + 1);
      const section = doc.slice(start, next === -1 ? undefined : next);
      const blocks = [...section.matchAll(/```sql\n([\s\S]*?)```/g)].map((b) => b[1] ?? '');
      expect(normalize(m.sql)).toBe(normalize(blocks.join('\n')));
    });
  }
});
