// Section status changed by hand until the admin pages exist (US3, T069): owner decision with T042,
// "option A". Only the status changes; the rule that subscribers see active sections only stays.

import type { Db } from '../db/db.js';

export type SectionStatus = 'pending' | 'active' | 'hidden';

export interface SectionLine {
  id: number;
  name: string;
  kind: string;
  status: string;
  titles: number;
}

export function listSections(db: Db): SectionLine[] {
  return db
    .prepare(
      `SELECT s.id, coalesce(s.display_name, s.jf_name) AS name, s.kind, s.status, (SELECT count(*) FROM titles t WHERE t.section_id = s.id) AS titles
       FROM sections s ORDER BY s.sort_order, s.id`,
    )
    .all() as unknown as SectionLine[];
}

/**
 * Sets the status of one section, found by its number or its exact name. A section Jellyfin no
 * longer has ("gone") cannot be changed: the sync owns that state. Returns the section as it is now.
 */
export function setSectionStatus(db: Db, ref: string, status: SectionStatus, nowS = Math.floor(Date.now() / 1000)): SectionLine {
  const all = listSections(db);
  const found = /^\d+$/.test(ref) ? all.filter((s) => s.id === Number(ref)) : all.filter((s) => s.name === ref);
  if (found.length === 0) throw new Error(`no section "${ref}"`);
  if (found.length > 1) throw new Error(`more than one section is called "${ref}": use its number`);
  const s = found[0] as SectionLine;
  if (s.status === 'gone') throw new Error(`section ${s.id} is no longer in Jellyfin`);
  db.prepare('UPDATE sections SET status = ?, updated_at = ? WHERE id = ?').run(status, nowS, s.id);
  return { ...s, status };
}
