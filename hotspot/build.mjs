// T135.2 — hotspot/src/sa7promo.js -> hotspot/hotspotScratch-Y/sa7promo.js: the same file with every
// character outside ASCII written as \uXXXX, so the browser reads it right whatever the page's charset.
//   node hotspot/build.mjs          writes it
//   node hotspot/build.mjs --check  exits 1 if the built file is not the source's (tests/hotspot.test.ts)
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;
const SRC = path.join(HERE, 'src', 'sa7promo.js');
const OUT = path.join(HERE, 'hotspotScratch-Y', 'sa7promo.js');

export function asciiOnly(text) {
  return text.replace(/[^\x00-\x7f]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}
const built = asciiOnly(readFileSync(SRC, 'utf8'));
if (process.argv.includes('--check')) {
  const now = readFileSync(OUT, 'utf8');
  if (now !== built) {
    console.error('hotspot/hotspotScratch-Y/sa7promo.js is not built from hotspot/src/sa7promo.js: run node hotspot/build.mjs');
    process.exit(1);
  }
} else {
  writeFileSync(OUT, built);
  console.log(`${OUT}: ${Buffer.byteLength(built)} bytes`);
}
