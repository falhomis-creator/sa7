// T058 follow-up — what Jellyfin made of the series libraries, against the files on the NAS.
//   node deploy\verify\jf-episodes.mjs                 every tvshows library
//   node deploy\verify\jf-episodes.mjs --max=40        more series per library (default 25)
//
// Reads only (Jellyfin's API and folder listings). For each series: the video files in its folder,
// the episodes Jellyfin has, and the files that are in no episode. A file can be missing because
// Jellyfin did not take it as an episode, or because it joined another file as a second version of
// the same episode (shown as "versions"). The series with the most missing files come first.
//
// Results also in C:\Sa7Portal\logs\verify\jf-episodes.txt.

import fs from 'node:fs';
import path from 'node:path';
import { ROOT, fail, finish, heading, info, jfJson, pass, readEnv, warn } from './lib/common.mjs';

const opt = (n, d = null) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const MAX = Number(opt('max', 25));
const key = readEnv().JELLYFIN_ADMIN_API_KEY;
const OUT = path.join(ROOT, 'logs', 'verify');
const VIDEO = new Set(['mkv', 'mp4', 'avi', 'rmvb', 'rm', 'wmv', 'flv', 'mov', 'mpg', 'mpeg', 'm4v', 'ts', 'm2ts', 'vob', '3gp', 'webm', 'divx', 'asf', 'dat', 'ogm']);
const same = (p) => p.replace(/\//g, '\\').toLowerCase();

/** Video files below a folder, as paths relative to it (4 levels, 5000 files at most). */
function videos(dir, rel = '', depth = 0, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (out.length >= 5000) break;
    const r = rel ? `${rel}\\${e.name}` : e.name;
    if (e.isDirectory()) {
      if (depth < 4) videos(path.join(dir, e.name), r, depth + 1, out);
    } else if (VIDEO.has(path.extname(e.name).slice(1).toLowerCase())) out.push(r);
  }
  return out;
}

const items = (q) => jfJson(`/Items?${new URLSearchParams(q)}`, { token: key, timeoutMs: 60000 });
const few = (list, n = 6) => {
  if (list.length <= n) return list;
  return Array.from({ length: n }, (_, i) => list[Math.floor((i * list.length) / n)]);
};

async function library(lib) {
  heading(`"${lib.Name}" [tvshows]`);
  const series = (await items({ parentId: lib.ItemId, recursive: 'true', includeItemTypes: 'Series', fields: 'Path', limit: '5000' })).Items ?? [];
  const rows = [];
  for (const s of series) {
    const eps = (await items({ parentId: s.Id, recursive: 'true', includeItemTypes: 'Episode', fields: 'Path,MediaSources', limit: '5000' })).Items ?? [];
    const disk = s.Path ? videos(s.Path) : [];
    const inJf = new Set();
    for (const e of eps) for (const p of [e.Path, ...(e.MediaSources ?? []).map((m) => m.Path)]) if (p) inJf.add(same(p));
    const missing = disk.filter((r) => !inJf.has(same(`${s.Path}\\${r}`)));
    rows.push({ s, eps, disk, missing, versions: eps.filter((e) => (e.MediaSources ?? []).length > 1).length });
  }
  const files = rows.reduce((n, r) => n + r.disk.length, 0);
  const episodes = rows.reduce((n, r) => n + r.eps.length, 0);
  const missing = rows.reduce((n, r) => n + r.missing.length, 0);
  (missing ? warn : pass)('Total', `${series.length} series, ${files} video files on the NAS, ${episodes} episodes in Jellyfin, ${missing} files in no episode`);
  rows.sort((a, b) => b.missing.length - a.missing.length);
  for (const r of rows.slice(0, MAX)) {
    info(`  ${r.s.Name}`, `${r.disk.length} files, ${r.eps.length} episodes${r.versions ? `, ${r.versions} with several versions` : ''}, ${r.missing.length} files in no episode | ${r.s.Path}`);
    for (const e of few(r.eps, 4)) {
      const where = e.ParentIndexNumber == null && e.IndexNumber == null ? 'no number' : `S${e.ParentIndexNumber ?? '?'}E${e.IndexNumber ?? '?'}${e.IndexNumberEnd ? `-${e.IndexNumberEnd}` : ''}`;
      const rel = e.Path && r.s.Path && same(e.Path).startsWith(same(r.s.Path)) ? e.Path.slice(r.s.Path.length + 1) : e.Path;
      info('     episode', `${where} "${e.Name}" <- ${rel}${(e.MediaSources ?? []).length > 1 ? ` (+${e.MediaSources.length - 1} more: ${e.MediaSources.slice(1, 4).map((m) => path.win32.basename(m.Path ?? '')).join(' | ')})` : ''}`);
    }
    if (r.missing.length) info('     in no episode', few(r.missing).join(' | ').slice(0, 400));
  }
  if (rows.length > MAX) info('  more series', `${rows.length - MAX} not listed (--max=${rows.length})`);
}

async function main() {
  if (!key) return fail('Jellyfin', 'JELLYFIN_ADMIN_API_KEY not in .env');
  const libs = (await jfJson('/Library/VirtualFolders', { token: key })).filter((l) => l.CollectionType === 'tvshows');
  if (!libs.length) return warn('Libraries', 'no tvshows library');
  for (const lib of libs) await library(lib);
}

await main().catch((e) => fail('Unexpected error', e.stack ?? e.message));
process.exit(finish('jf-episodes', {}, OUT) ? 0 : 1);
