// Decision ق-05.13 — the paths added to libraries from the admin panel, as part of the libraries plan.
//
// The plan the owner approved is deploy/verify/libraries-plan.json, a file of the repository: the
// backend must not write to it on the server (a changed file of the repository stops the next
// "git pull" of deploy.ps1). So what the panel adds is written beside the database, in
// data\libraries-added.json, and every reader of the plan that answers "which library takes this
// folder?" reads the two together: the panel's hints (admin/nasFolders.ts) and the full audit
// (deploy/verify/full-audit.mjs, through lib/audit-core.mjs addedToPlan()).
// The batch script (jf-libraries.mjs) does not need it: it only ever adds what its batch names.
//
//   { "about": "...", "added": [ { "library": "المسلسلات الآسيوية", "path": "sa7-05/SA7/المسلسلات الاسيوية",
//                                  "each": true, "at": "2026-12-06T08:30:00.000Z", "by": "fares" } ] }
//   path: "share/folder/folder" below \\<host>\, as in the plan. each: every folder inside it is a
//   path of the library (a folder of year folders), so a year added later belongs to the same library.
// The file is kept by the daily backup (upkeep/daily.ts SETTINGS_FILES).

import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface AddedEntry {
  library: string;
  path: string;
  each: boolean;
  at: string;
  by: string | null;
}

export const ADDED_ABOUT =
  'Paths added to Jellyfin libraries from the admin panel (decision q-05.13). Part of the libraries plan: read together with deploy/verify/libraries-plan.json by the panel and by full-audit.mjs. Written by the backend only; kept by the daily backup.';

/** The entries of the file; a missing file is none. A broken file is an error: it is never overwritten blindly. */
export function readAdded(file: string): AddedEntry[] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (e) {
    if ((e as { code?: string }).code === 'ENOENT') return [];
    throw e;
  }
  const list = (JSON.parse(text) as { added?: unknown } | null)?.added;
  if (!Array.isArray(list)) return [];
  const out: AddedEntry[] = [];
  for (const x of list as Partial<AddedEntry>[]) {
    if (typeof x?.library !== 'string' || typeof x.path !== 'string') continue;
    out.push({ library: x.library, path: x.path, each: x.each === true, at: typeof x.at === 'string' ? x.at : '', by: typeof x.by === 'string' ? x.by : null });
  }
  return out;
}

const same = (a: string, b: string): boolean => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase();

/**
 * Adds one entry and writes the file whole (a new file beside it, then a rename: a stop in the
 * middle leaves the old file). The same folder for the same library is written once.
 * Returns false when it was there already.
 */
export function recordAdded(file: string, entry: AddedEntry): boolean {
  const all = readAdded(file);
  if (all.some((e) => same(e.path, entry.path) && e.library === entry.library && e.each === entry.each)) return false;
  all.push(entry);
  mkdirSync(path.dirname(file), { recursive: true });
  const fresh = `${file}.new`;
  writeFileSync(fresh, `${JSON.stringify({ about: ADDED_ABOUT, added: all }, null, 2)}\n`);
  renameSync(fresh, file);
  return true;
}
