// Decision ز (owner, 2026-12-04) — takes out of Jellyfin a library that is the numbered twin of
// another: "<name>2" on exactly the folders of "<name>" (what Jellyfin made on 2026-12-03 when the
// request to create each Turkish library reached it twice).
//   node deploy\verify\jf-twins.mjs                       what it would remove (reads only)
//   node deploy\verify\jf-twins.mjs --apply               removes every exact twin
//   node deploy\verify\jf-twins.mjs --apply --only="<twin's name>"
//
// What "remove" means: DELETE /Library/VirtualFolders, which deletes the library's DEFINITION in
// Jellyfin (a small folder of shortcuts). No file on the NAS is touched, and the items stay: the
// other library is on the same folders, and an item's id comes from its path.
//
// It refuses unless ALL of this holds, and says which does not:
//   - the twin's name is the other's name followed by a number, and the other is in Jellyfin;
//   - both are the same kind, on exactly the same folders (not one more, not one less);
//   - no library scan is running, and the batch script (jf-libraries.mjs) is not at work.
// The library that is kept is never changed. No scan is started.
//
// After it, on the server: show the kept libraries' sections in the admin panel if they are hidden,
// run a full sync from the admin panel, then: node deploy\verify\full-audit.mjs --type=tvshows
// Results also in logs\verify\jf-twins.txt.

import fs from 'node:fs';
import path from 'node:path';
import { ROOT, fail, finish, heading, info, jfFetch, jfJson, pass, readEnv } from './lib/common.mjs';
import { lockHolder, numberedTwins, twinRemovalProblems } from './lib/library-guards.mjs';

const args = process.argv.slice(2);
const APPLY = args.includes('--apply');
const ONLY = args.find((a) => a.startsWith('--only='))?.slice('--only='.length) ?? null;
const OUT = path.join(ROOT, 'logs', 'verify');
const key = readEnv().JELLYFIN_ADMIN_API_KEY;

const libraries = () => jfJson('/Library/VirtualFolders', { token: key });
const scanning = async () => (await jfJson('/ScheduledTasks', { token: key })).find((t) => t.Key === 'RefreshLibrary')?.State !== 'Idle';
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
};
function batchScriptAtWork() {
  try {
    return !lockHolder(fs.readFileSync(path.join(OUT, 'jf-libraries.lock'), 'utf8'), alive).free;
  } catch {
    return false; // no lock file
  }
}

async function main() {
  if (!key) return fail('Jellyfin', 'JELLYFIN_ADMIN_API_KEY not in .env');
  heading(`Numbered twins in Jellyfin${APPLY ? '' : ' (nothing is changed)'}`);
  let libs = await libraries();
  const found = numberedTwins(libs);
  if (ONLY !== null && !found.some((t) => t.twin === ONLY)) return fail('--only', `"${ONLY}" is not a numbered twin in Jellyfin. Twins now: ${found.map((t) => `"${t.twin}"`).join(', ') || 'none'}`);
  const twins = found.filter((t) => ONLY === null || t.twin === ONLY);
  if (!twins.length) return pass('Twins', 'no library is named like another with a number after it');
  if (APPLY && batchScriptAtWork()) return fail('Twins', 'the batch script is changing the libraries (logs\\verify\\jf-libraries.lock): wait for it to end. Nothing was removed');

  let removed = 0;
  for (const t of twins) {
    const problems = twinRemovalProblems(libs, t.original, t.twin, { scanning: await scanning() });
    if (problems.length) {
      fail(`"${t.twin}" is NOT removed`, problems.join('; '));
      continue;
    }
    const folders = libs.find((l) => l.Name === t.original).Locations.length;
    info(`"${t.twin}" is an exact twin of "${t.original}"`, `${libs.find((l) => l.Name === t.twin).CollectionType ?? 'mixed'}, the same ${folders} folder(s)`);
    if (!APPLY) continue;
    const r = await jfFetch(`/Library/VirtualFolders?${new URLSearchParams({ name: t.twin, refreshLibrary: 'false' })}`, { method: 'DELETE', token: key, timeoutMs: 300_000 });
    if (!r.ok) {
      fail(`"${t.twin}" is NOT removed`, `Jellyfin answered HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
      continue;
    }
    libs = await libraries();
    const kept = libs.find((l) => l.Name === t.original);
    if (libs.some((l) => l.Name === t.twin)) fail(`"${t.twin}"`, 'Jellyfin still lists it after answering that it was removed');
    else pass(`"${t.twin}" removed`, 'its definition in Jellyfin only: no file on the NAS was touched, no scan was started');
    if (kept?.Locations.length === folders) pass(`"${t.original}" is still there with its ${folders} folder(s)`, '');
    else fail(`"${t.original}"`, `it had ${folders} folder(s) and now has ${kept ? kept.Locations.length : 'gone from Jellyfin'}: stop, and send this output`);
    removed += 1;
  }
  if (!APPLY) return info('Dry run', 'nothing was changed. To do it: the same command with --apply');
  if (removed) {
    info('Next', '1. admin panel, sections: show the kept libraries\' sections if they are hidden');
    info('Next', '2. admin panel: run a full sync (the titles move to the kept sections; the twins\' sections become "no longer in Jellyfin")');
    info('Next', '3. node deploy\\verify\\full-audit.mjs --type=tvshows   (no overlap, no twin names, the same file counts)');
  }
}

await main().catch((e) => fail('Unexpected error', e.stack ?? e.message));
process.exit(finish('jf-twins', { apply: APPLY, only: ONLY }, OUT) ? 0 : 1);
