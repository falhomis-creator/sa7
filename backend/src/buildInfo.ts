// Which build is running. deploy\deploy.ps1 writes dist/build.json next to server.js
// ({"build":"a1b2c3d","builtAt":"..."}); a development run without it reports "dev".
// The value is sent in the X-Sa7-Build header of every reply (contracts/portal-api.md §1.5).

import { readFileSync } from 'node:fs';

export interface BuildInfo {
  build: string;
  builtAt: string | null;
}

export function readBuildInfo(file: URL = new URL('./build.json', import.meta.url)): BuildInfo {
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (raw && typeof raw === 'object' && 'build' in raw && typeof raw.build === 'string' && /^[0-9a-f]{7,40}$/.test(raw.build)) {
      const builtAt = 'builtAt' in raw && typeof raw.builtAt === 'string' ? raw.builtAt : null;
      return { build: raw.build.slice(0, 7), builtAt };
    }
  } catch {
    // No build.json: development run.
  }
  return { build: 'dev', builtAt: null };
}
