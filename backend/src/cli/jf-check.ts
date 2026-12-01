// Command line: checks the Jellyfin client (T024) against the real server, read-only.
//   cd C:\Sa7Portal\backend
//   node --env-file=..\.env dist\cli\jf-check.js
// Needs only the Jellyfin values in .env. Changes nothing in Jellyfin. Prints RESULT lines and
// exits with 1 if a required check fails.
//
// What it answers:
//   - the client reaches Jellyfin and the portal account's token works;
//   - which libraries the portal account sees, and how many items in each;
//   - whether Jellyfin gives the portal account the file path (decision a1 serves files from the
//     NAS by that path; without it the sync must read it with the admin key);
//   - the portal account cannot administer Jellyfin (least privilege);
//   - the admin key works for the "scan library now" button.

import { buildServerVersion } from './shared.js';
import { ConfigError, loadJellyfinSettings } from '../config.js';
import { JellyfinClient, JellyfinError } from '../jellyfin/client.js';
import { isArabicLanguage } from '../jellyfin/mapping.js';

let failed = 0;
const line = (status: 'OK' | 'FAIL' | 'WARN' | 'INFO', label: string, detail = ''): void => {
  if (status === 'FAIL') failed++;
  console.log(`${status.padEnd(4)}  ${label}${detail ? ` - ${detail}` : ''}`);
};
const why = (e: unknown): string => (e instanceof JellyfinError ? `${e.kind}${e.status ? ` ${e.status}` : ''}: ${e.message}` : String(e));

async function main(): Promise<void> {
  let s;
  try {
    s = loadJellyfinSettings();
  } catch (e) {
    console.log(`RESULT jf-check: FAILED - ${e instanceof ConfigError ? e.problems.join('; ') : String(e)}`);
    process.exitCode = 1;
    return;
  }
  const jf = new JellyfinClient({ url: s.url, token: s.token, userId: s.userId, adminKey: s.adminKey, version: buildServerVersion() });

  try {
    const info = await jf.ping();
    line('OK', 'Jellyfin answers', `${info.ProductName ?? 'Jellyfin'} ${info.Version ?? '?'} on ${s.url}`);
    if (info.Version && info.Version !== '12.4.0') line('WARN', 'Version differs from the contract', `contract is 12.4.0, server is ${info.Version}`);
  } catch (e) {
    line('FAIL', 'Jellyfin answers', why(e));
    console.log('RESULT jf-check: FAILED');
    process.exitCode = 1;
    return;
  }

  let views: Awaited<ReturnType<JellyfinClient['views']>> = [];
  let tokenOk = false;
  try {
    views = await jf.views();
    tokenOk = true;
    line('OK', 'Portal account token works', `${views.length} libraries visible`);
  } catch (e) {
    line('FAIL', 'Portal account token works', why(e));
  }

  const types = ['Movie', 'Series', 'Video', 'MusicVideo', 'Audio'];
  let withPath = 0;
  let withLang = 0;
  let sampled = 0;
  let onNas = 0;
  let example = '';
  for (const v of views) {
    try {
      const count = await jf.items({ parentId: v.Id, recursive: true, includeItemTypes: types, limit: 0 });
      line('INFO', `Library "${v.Name}"`, `type ${v.CollectionType ?? 'mixed'}, ${count.TotalRecordCount ?? 0} items`);
      if (sampled < 20) {
        const r = await jf.items({ parentId: v.Id, recursive: true, includeItemTypes: ['Movie', 'Episode', 'Video', 'Audio'], fields: ['Path', 'MediaSources'], limit: 10 });
        for (const it of r.Items ?? []) {
          sampled++;
          if (it.OriginalLanguage) withLang++;
          const p = it.MediaSources?.[0]?.Path ?? it.Path ?? null;
          if (p) {
            withPath++;
            if (p.toLowerCase().startsWith(`\\\\${s.nasHost.toLowerCase()}\\`)) onNas++;
            if (!example) example = p.split('\\').slice(0, 5).join('\\') + '\\...';
          }
        }
      }
    } catch (e) {
      line('FAIL', `Library "${v.Name}"`, why(e));
    }
  }
  if (sampled === 0) line('WARN', 'File path given to the portal account', 'no playable item found to check');
  else if (withPath === sampled) line('OK', 'File path given to the portal account', `${withPath}/${sampled} items, ${onNas} on \\\\${s.nasHost}\\ (e.g. ${example})`);
  else line('FAIL', 'File path given to the portal account', `${withPath}/${sampled} items have it; the sync will read paths with the admin key instead`);
  if (sampled) {
    line('INFO', 'Original language known', `${withLang}/${sampled} items (used for the "dubbed" badge; without it only the sound tracks and file names decide)`);
  }
  // Every value Jellyfin gives as original language, over all titles (light: no file details).
  try {
    const counts = new Map<string, number>();
    for (const v of views) {
      for await (const page of jf.pages({ parentId: v.Id, recursive: true, includeItemTypes: ['Movie', 'Series', 'Video', 'Audio'] }, 1000)) {
        for (const it of page) {
          const k = it.OriginalLanguage ?? '(none)';
          counts.set(k, (counts.get(k) ?? 0) + 1);
        }
      }
    }
    const list = [...counts].sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k}${isArabicLanguage(k) ? '*' : ''} ${n}`).join(', ');
    line('INFO', 'Original languages (* = counted as Arabic)', list || 'none');
  } catch (e) {
    line('WARN', 'Original languages', why(e));
  }

  if (!tokenOk) line('WARN', 'Portal account cannot administer Jellyfin', 'not checked: the token itself was refused');
  else try {
    const r = await jf.stream('/ScheduledTasks');
    await r.body?.cancel();
    line('FAIL', 'Portal account cannot administer Jellyfin', 'it could read the scheduled tasks: remove its admin rights');
  } catch (e) {
    if (e instanceof JellyfinError && e.status === 403) line('OK', 'Portal account cannot administer Jellyfin', `refused with HTTP ${e.status}`);
    else line('WARN', 'Portal account cannot administer Jellyfin', `unexpected answer: ${why(e)}`);
  }

  if (!jf.hasAdminKey) line('WARN', 'Admin key', 'JELLYFIN_ADMIN_API_KEY not set: the "scan library now" button will be disabled');
  else {
    try {
      const t = await jf.libraryScanTask();
      line(t ? 'OK' : 'WARN', 'Admin key works', t ? `library scan task is ${t.State}${t.State === 'Running' ? ` (${Math.round(t.CurrentProgressPercentage ?? 0)}%)` : ''}` : 'scan task not found');
    } catch (e) {
      line('FAIL', 'Admin key works', why(e));
    }
  }

  console.log(failed ? `RESULT jf-check: FAILED (${failed})` : 'RESULT jf-check: OK');
  process.exitCode = failed ? 1 : 0;
}

void main();
