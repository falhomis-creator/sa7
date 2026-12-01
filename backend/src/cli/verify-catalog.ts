// Command line (T033): does the catalogue hold what Jellyfin shows the portal account?
//   node --env-file-if-exists=..\.env dist\cli\verify-catalog.js
// For each library the catalogue knows (not "gone"), asks Jellyfin how many titles it has, with the
// same query the sync uses, and compares with the titles in the database. Read-only on both sides.
// Exit code 0 = every library matches, 1 = a difference or an error. A small difference right after
// adding films only means the next sync (every 15 minutes) has not run yet.
// Series the sync added with the admin key (T058d: a series in two folders that Jellyfin shows the
// portal account as one) are counted apart: catalogue = Jellyfin + those series.

import { existsSync } from 'node:fs';
import { ConfigError, loadJellyfinSettings, resolvePaths } from '../config.js';
import { openDatabase } from '../db/db.js';
import { JellyfinClient } from '../jellyfin/client.js';
import { TITLE_TYPES, id } from '../jellyfin/mapping.js';
import { buildServerVersion } from './shared.js';

async function main(): Promise<number> {
  let s;
  try {
    s = loadJellyfinSettings();
  } catch (e) {
    console.log(`RESULT verify-catalog: FAILED - ${e instanceof ConfigError ? e.problems.join('; ') : String(e)}`);
    return 1;
  }
  const paths = resolvePaths();
  if (!existsSync(paths.db)) {
    console.log(`RESULT verify-catalog: FAILED - no database at ${paths.db}`);
    return 1;
  }
  const db = openDatabase(paths.db, { readOnly: true });
  try {
    const jf = new JellyfinClient({ url: s.url, token: s.token, userId: s.userId, version: buildServerVersion() });
    const sections = db
      .prepare(
        `SELECT s.id, s.jf_id, coalesce(s.display_name, s.jf_name) AS name, s.status,
                (SELECT count(*) FROM titles t WHERE t.section_id = s.id) AS titles
         FROM sections s WHERE s.status <> 'gone' ORDER BY s.id`,
      )
      .all() as { id: number; jf_id: string; name: string; status: string; titles: number }[];
    const last = db.prepare("SELECT max(finished_at) AS t FROM sync_runs WHERE status IN ('ok', 'partial')").get() as { t: number | null };
    console.log(`last sync: ${last.t ? new Date(last.t * 1000).toISOString() : 'never'}`);
    if (!sections.length) {
      console.log('RESULT verify-catalog: FAILED - the catalogue has no libraries (has a sync run yet?)');
      return 1;
    }
    let catalogue = 0;
    let jellyfin = 0;
    let diff = 0;
    for (const sec of sections) {
      const r = await jf.items({ parentId: sec.jf_id, recursive: true, includeItemTypes: TITLE_TYPES, limit: 0 });
      const n = r?.TotalRecordCount ?? 0;
      // series in the catalogue that the portal account does not see: added by the sync with the admin key
      const series = db.prepare("SELECT jf_id FROM titles WHERE section_id = ? AND kind = 'series'").all(sec.id) as { jf_id: string }[];
      let added = 0;
      if (series.length) {
        const seen = new Set(((await jf.items({ parentId: sec.jf_id, recursive: true, includeItemTypes: ['Series'], limit: 20_000 }))?.Items ?? []).map((x) => id(x.Id)));
        added = series.filter((x) => !seen.has(x.jf_id)).length;
      }
      catalogue += sec.titles;
      jellyfin += n + added;
      const same = n + added === sec.titles;
      if (!same) diff++;
      const extra = added ? ` + ${added} series added with the admin key (T058d)` : '';
      console.log(`${same ? 'same' : 'DIFF'}  #${sec.id} ${sec.name} (${sec.status}): catalogue ${sec.titles}, Jellyfin ${n}${extra}`);
    }
    console.log(`total: catalogue ${catalogue}, Jellyfin ${jellyfin}`);
    if (diff) {
      console.log(`RESULT verify-catalog: FAILED - ${diff} librar${diff === 1 ? 'y differs' : 'ies differ'} (run again after the next sync)`);
      return 1;
    }
    console.log(`RESULT verify-catalog: OK (${catalogue} titles in ${sections.length} libraries)`);
    return 0;
  } catch (e) {
    console.log(`RESULT verify-catalog: FAILED - ${e instanceof Error ? e.message : String(e)}`);
    return 1;
  } finally {
    db.close();
  }
}

process.exitCode = await main();
