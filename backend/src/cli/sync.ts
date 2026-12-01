// Command line: one catalogue sync now, then a summary of what is in the catalogue.
//   cd C:\Sa7Portal\backend
//   node --env-file=..\.env dist\cli\sync.js            full sync (the default)
//   node --env-file=..\.env dist\cli\sync.js --incremental
// Reads Jellyfin, writes C:\Sa7Portal\data\sa7.db (created and migrated if needed, with a backup
// before any migration). Changes nothing in Jellyfin or on the NAS. Needs only the Jellyfin values
// in .env. Refuses to start while another sync is marked as running (the Sa7Backend service).

import path from 'node:path';
import { ConfigError, loadJellyfinSettings, resolvePaths } from '../config.js';
import { openDatabase } from '../db/db.js';
import { migrate } from '../db/migrate.js';
import { JellyfinClient } from '../jellyfin/client.js';
import { CatalogSync } from '../jellyfin/sync.js';
import { buildServerVersion } from './shared.js';

const kind = process.argv.includes('--incremental') ? 'incremental' : 'full';

async function main(): Promise<number> {
  let s;
  try {
    s = loadJellyfinSettings();
  } catch (e) {
    console.log(`RESULT sync: FAILED - ${e instanceof ConfigError ? e.problems.join('; ') : String(e)}`);
    return 1;
  }
  const paths = resolvePaths();
  const db = openDatabase(paths.db);
  try {
    const m = migrate(db, { backupDir: path.join(paths.data, 'backups') });
    console.log(`database: ${paths.db} (version ${m.current})`);
    const busy = db.prepare("SELECT id FROM sync_runs WHERE status = 'running' AND started_at > unixepoch() - 6 * 3600").get() as { id: number } | undefined;
    if (busy) {
      console.log(`RESULT sync: FAILED - sync #${busy.id} is still running (is the Sa7Backend service running?)`);
      return 1;
    }

    const jf = new JellyfinClient({ url: s.url, token: s.token, userId: s.userId, adminKey: s.adminKey, version: buildServerVersion() });
    const sync = new CatalogSync(db, jf, { log: { info: (m) => console.log(m), warn: (m) => console.log(`WARN ${m}`) } });
    sync.recoverInterrupted();
    const t0 = performance.now();
    const r = await sync.run(kind, { source: 'admin' });
    const secs = ((performance.now() - t0) / 1000).toFixed(1);
    if (!r) return 1;

    console.log('');
    console.log('sections:');
    for (const x of db.prepare('SELECT id, jf_name, kind, status, item_count FROM sections ORDER BY sort_order').all() as {
      id: number; jf_name: string; kind: string; status: string; item_count: number;
    }[]) console.log(`  #${x.id} ${x.jf_name} - ${x.kind}, ${x.status}, ${x.item_count} titles`);

    const count = (sql: string): string =>
      (db.prepare(sql).all() as { k: string | null; n: number }[]).map((x) => `${x.k ?? 'none'} ${x.n}`).join(', ');
    console.log('');
    console.log(`titles:    ${count('SELECT kind AS k, count(*) AS n FROM titles GROUP BY kind ORDER BY n DESC')}`);
    console.log(`files:     ${count("SELECT CASE WHEN nas_path LIKE '\\\\%' THEN 'on NAS' ELSE 'other' END AS k, count(*) AS n FROM media_files GROUP BY k")}`);
    console.log(`container: ${count('SELECT container AS k, count(*) AS n FROM media_files GROUP BY container ORDER BY n DESC LIMIT 8')}`);
    console.log(`compat:    ${count('SELECT compat AS k, count(*) AS n FROM titles GROUP BY compat ORDER BY n DESC')}`);
    console.log(`quality:   ${count('SELECT quality AS k, count(*) AS n FROM titles GROUP BY quality ORDER BY n DESC')}`);
    console.log(`language:  ${count('SELECT lang_derived AS k, count(*) AS n FROM titles GROUP BY lang_derived ORDER BY n DESC')}`);
    console.log(`posters:   ${count("SELECT CASE WHEN poster_tag IS NULL THEN 'missing' ELSE 'yes' END AS k, count(*) AS n FROM titles GROUP BY k")}`);
    // T058c: every file of a series is an episode or a version of one. Compare the files with
    // jf-episodes.mjs (what Jellyfin lists) for the same library.
    for (const x of db
      .prepare(`SELECT s.jf_name AS lib, count(DISTINCT t.id) AS series, count(DISTINCT e.id) AS episodes, count(f.id) AS files
                FROM titles t JOIN sections s ON s.id = t.section_id JOIN episodes e ON e.title_id = t.id JOIN media_files f ON f.episode_id = e.id
                WHERE t.kind = 'series' GROUP BY s.id ORDER BY s.sort_order`)
      .all() as { lib: string; series: number; episodes: number; files: number }[]) {
      console.log(`episodes:  ${x.lib} - ${x.series} series, ${x.episodes} episodes, ${x.files} files`);
    }
    console.log(`genres:    ${count('SELECT coalesce(g.label, g.name) AS k, count(*) AS n FROM title_genres tg JOIN genres g ON g.id = tg.genre_id GROUP BY g.id ORDER BY n DESC LIMIT 8')}`);
    console.log('');
    console.log(`RESULT sync: ${r.status === 'failed' ? 'FAILED' : r.status.toUpperCase()} - ${r.kind} #${r.runId}, ${r.seen} seen, ${r.changed} changed, ${r.removed} removed, ${secs} s${r.message ? ` - ${r.message}` : ''}`);
    return r.status === 'failed' ? 1 : 0;
  } finally {
    db.close();
  }
}

main().then(
  (code) => (process.exitCode = code),
  (e: unknown) => {
    console.log(`RESULT sync: FAILED - ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  },
);
