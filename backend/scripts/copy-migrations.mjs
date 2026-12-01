// Part of "npm run build": tsc compiles only .ts files, so the .sql migrations are copied next to
// the compiled runner (dist/db/migrations). The built dist/ folder is then complete on its own.
import { cpSync, mkdirSync, readdirSync, rmSync } from 'node:fs';

const from = new URL('../src/db/migrations/', import.meta.url);
const to = new URL('../dist/db/migrations/', import.meta.url);
rmSync(to, { recursive: true, force: true });
mkdirSync(to, { recursive: true });
let n = 0;
for (const f of readdirSync(from)) {
  if (!f.endsWith('.sql')) continue;
  cpSync(new URL(f, from), new URL(f, to));
  n++;
}
console.log(`copied ${n} migration file(s) to dist/db/migrations`);
