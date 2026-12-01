// Lists the Jellyfin user names straight from Jellyfin's database (read-only), and which are admins.
// For when the admin name is not known. Changes nothing.
// Usage: node deploy\verify\jf-users.mjs

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const candidates = [
  process.argv[2],
  path.join(process.env.LOCALAPPDATA || '', 'jellyfin', 'data', 'jellyfin.db'),
  path.join(process.env.ProgramData || 'C:\\ProgramData', 'Jellyfin', 'Server', 'data', 'jellyfin.db'),
].filter(Boolean);
const file = candidates.find((f) => fs.existsSync(f));
if (!file) {
  console.log('Jellyfin database not found. Looked in:\n  ' + candidates.join('\n  '));
  process.exit(1);
}
console.log(`Database: ${file}\n`);
const db = new DatabaseSync(file, { readOnly: true });
const users = db.prepare('SELECT Id, Username FROM Users ORDER BY Username').all();
let admins = new Set();
try {
  // PermissionKind 0 = IsAdministrator
  admins = new Set(db.prepare('SELECT UserId FROM Permissions WHERE Kind = 0 AND Value = 1').all().map((r) => String(r.UserId)));
} catch {}
for (const u of users) console.log(`  ${admins.has(String(u.Id)) ? 'ADMIN ' : '      '} ${u.Username}`);
console.log(`\n${users.length} user(s). Use an ADMIN name with deploy\\verify\\jf-setup.ps1`);
db.close();
