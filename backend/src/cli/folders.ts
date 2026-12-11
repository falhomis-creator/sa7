// T137.3 (decision ق-14): the folders of the catalogue and the picture of the NAS, read-only.
//   node --env-file-if-exists=..\.env dist\cli\folders.js --sections
//   node --env-file-if-exists=..\.env dist\cli\folders.js --section 3 [--depth 2]
//   node --env-file-if-exists=..\.env dist\cli\folders.js --nas [--share sa7-05] [--depth 2]
//   node --env-file-if-exists=..\.env dist\cli\folders.js --find "هارون الرشيد"
// Add --out <file> to write the same text to a file (UTF-8), easier to read than the console.
// The database is opened read-only: nothing is changed, nothing is asked of the NAS or of Jellyfin.

import { existsSync, writeFileSync } from 'node:fs';
import { findReport, nasReport, sectionReport, sectionsReport } from '../catalog/folderReport.js';
import { resolvePaths } from '../config.js';
import { openDatabase } from '../db/db.js';

const arg = (name: string): string | null => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? (process.argv[i + 1] ?? null) : null;
};
const has = (name: string): boolean => process.argv.includes(`--${name}`);
const depthArg = arg('depth');
const depth = depthArg !== null && /^\d{1,2}$/.test(depthArg) ? Number(depthArg) : 2;

const paths = resolvePaths();
if (!existsSync(paths.db)) {
  console.log(`no database at ${paths.db}`);
  process.exit(1);
}
const db = openDatabase(paths.db, { readOnly: true });
let lines: string[];
try {
  if (has('sections')) lines = sectionsReport(db);
  else if (arg('section') !== null && /^\d{1,9}$/.test(arg('section') as string)) lines = sectionReport(db, Number(arg('section')), { depth });
  else if (has('nas')) lines = nasReport(db, arg('share')?.toLowerCase() ?? null, { depth });
  else if (arg('find')) lines = findReport(db, arg('find') as string);
  else {
    console.log('usage: folders.js --sections | --section <id> [--depth n] | --nas [--share sa7-05] [--depth n] | --find "<name>"   [--out <file>]');
    process.exit(1);
  }
} finally {
  db.close();
}
const text = `${lines.join('\n')}\n`;
const out = arg('out');
if (out) {
  writeFileSync(out, text, 'utf8');
  console.log(`written to ${out} (${lines.length} lines)`);
} else process.stdout.write(text);
