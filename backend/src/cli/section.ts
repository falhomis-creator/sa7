// Command line: list the sections, or change the status of one (owner decision with T042, option A).
// Subscribers see active sections only; this is how a section becomes active before /admin (US3).
//   node --env-file-if-exists=..\.env dist\cli\section.js --list
//   node --env-file-if-exists=..\.env dist\cli\section.js --activate 1
//   node --env-file-if-exists=..\.env dist\cli\section.js --activate "الأفلام العربية"
//   node --env-file-if-exists=..\.env dist\cli\section.js --hide 1      (back out of sight)
// The running backend sees the change at once (same database file).

import { existsSync } from 'node:fs';
import { resolvePaths } from '../config.js';
import { listSections, setSectionStatus, type SectionLine, type SectionStatus } from '../catalog/sections.js';
import { openDatabase } from '../db/db.js';

const arg = (name: string): string | null => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? (process.argv[i + 1] ?? null) : null;
};
const ACTIONS: Record<string, SectionStatus> = { activate: 'active', hide: 'hidden', pending: 'pending' };
const action = Object.keys(ACTIONS).find((a) => process.argv.includes(`--${a}`)) ?? null;
const ref = action ? arg(action) : null;

if (!process.argv.includes('--list') && !(action && ref)) {
  console.log('usage: section.js --list | --activate <number or name> | --hide <number or name> | --pending <number or name>');
  process.exit(1);
}

const paths = resolvePaths();
if (!existsSync(paths.db)) {
  console.log(`no database at ${paths.db}: run dist\\cli\\sync.js first`);
  process.exit(1);
}
const db = openDatabase(paths.db);
const show = (s: SectionLine) => console.log(`  ${String(s.id).padStart(3)}  ${s.status.padEnd(8)} ${s.kind.padEnd(7)} ${String(s.titles).padStart(6)} titles  ${s.name}`);

try {
  if (action && ref) {
    const s = setSectionStatus(db, ref, ACTIONS[action] as SectionStatus);
    console.log(`section ${s.id} "${s.name}" is now ${s.status}`);
  }
  console.log('sections:');
  for (const s of listSections(db)) show(s);
} catch (e) {
  console.log(`error: ${(e as Error).message}`);
  process.exitCode = 1;
} finally {
  db.close();
}
