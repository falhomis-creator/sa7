// T058c follow-up — which NAS files of a series library did not reach the portal, and why.
//   node deploy\verify\jf-series-files.mjs            every tvshows library
//
// Reads only: Jellyfin (as the admin key and as the portal account), folder listings on the NAS,
// and data\sa7.db (read-only). For each library:
//   1. series the admin sees but the portal account does not (Jellyfin may show the portal one
//      item for a series that sits in two folders);
//   2. for each series the portal account sees: the files of its episodes inside its own folder
//      and outside it (T058c rule 2), and whether another series' folder holds them (T058d);
//   3. video files on the NAS under each series folder that are not in the portal's catalogue;
//   4. the series the portal account does not see (the sync adds them with the admin key, T058d):
//      in the catalogue, and their poster through nginx's /img/ as a phone asks for it.
// Results also in C:\Sa7Portal\logs\verify\jf-series-files.txt.

import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { GATE_PORT, ROOT, fail, finish, heading, info, jfJson, pass, readEnv, timedGet, warn } from './lib/common.mjs';

const env = readEnv();
const adminKey = env.JELLYFIN_ADMIN_API_KEY;
const portalToken = env.JELLYFIN_PORTAL_TOKEN;
const portalUser = (env.JELLYFIN_PORTAL_USER_ID ?? '').replace(/-/g, '').toLowerCase();
const DB = path.join(ROOT, 'data', 'sa7.db');
const OUT = path.join(ROOT, 'logs', 'verify');
const VIDEO = new Set(['mkv', 'mp4', 'avi', 'rmvb', 'rm', 'wmv', 'flv', 'mov', 'mpg', 'mpeg', 'm4v', 'ts', 'm2ts', 'vob', '3gp', 'webm', 'divx', 'asf', 'dat', 'ogm']);
const same = (p) => (p ?? '').replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const nid = (s) => (s ?? '').replace(/-/g, '').toLowerCase();
const under = (file, folder) => same(file).startsWith(`${same(folder)}\\`);
const few = (list, n = 5) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.floor((i * list.length) / n)]));

function videos(dir, out = [], depth = 0) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth < 4) videos(p, out, depth + 1);
    } else if (VIDEO.has(path.extname(e.name).slice(1).toLowerCase())) out.push(p);
  }
  return out;
}

const q = (o) => new URLSearchParams(o).toString();
const asAdmin = (p) => jfJson(p, { token: adminKey, timeoutMs: 120000 });
const asPortal = (p) => jfJson(p, { token: portalToken, timeoutMs: 120000 });

async function library(lib, db) {
  heading(`"${lib.Name}" [tvshows]`);
  const fields = { parentId: lib.ItemId, recursive: 'true', includeItemTypes: 'Series', fields: 'Path', limit: '5000' };
  const admin = (await asAdmin(`/Items?${q(fields)}`)).Items ?? [];
  const portal = (await asPortal(`/Items?${q({ ...fields, userId: portalUser })}`)).Items ?? [];
  const portalIds = new Set(portal.map((s) => nid(s.Id)));

  // 1. what the portal account does not see
  const hidden = admin.filter((s) => !portalIds.has(nid(s.Id)));
  (hidden.length ? info : pass)('Series for the portal account', `${portal.length} of the ${admin.length} the admin sees${hidden.length ? ' (the sync adds the others with the admin key, T058d)' : ''}`);
  for (const s of hidden) info('  not seen by the portal', `"${s.Name}" | ${s.Path}`);
  for (const s of portal.filter((x) => !admin.some((a) => nid(a.Id) === nid(x.Id)))) info('  seen by the portal only', `"${s.Name}" | ${s.Path}`);

  // 2. episode files of each portal series: in its folder or outside it
  let outsideTotal = 0;
  for (const s of portal) {
    const eps = (await asPortal(`/Shows/${s.Id}/Episodes?${q({ userId: portalUser, fields: 'Path,MediaSources' })}`)).Items ?? [];
    const files = [...new Set(eps.flatMap((e) => (e.MediaSources ?? []).map((m) => m.Path)).filter(Boolean))];
    const outside = files.filter((f) => !under(f, s.Path));
    if (!outside.length) continue;
    outsideTotal += outside.length;
    const folders = [...new Set(outside.map((f) => path.win32.dirname(f)))];
    const owner = (f) => admin.find((a) => under(f, a.Path) && nid(a.Id) !== nid(s.Id));
    // since T058d the sync gives them to the series whose folder holds them, even one only the admin key sees
    const unowned = outside.filter((f) => !owner(f));
    (unowned.length ? warn : info)(
      `  "${s.Name}"`,
      `${files.length - outside.length} files in its folder, ${outside.length} outside it (${unowned.length} with no other series to take them) | ${s.Path}`,
    );
    for (const d of few(folders, 4)) info('     outside folder', d);
  }
  info('Episode files outside their series folder', String(outsideTotal));

  // 3. NAS files not in the catalogue
  const section = db.prepare('SELECT id FROM sections WHERE jf_id = ?').get(nid(lib.ItemId));
  if (!section) return warn('Catalogue', 'this library is not in data\\sa7.db yet: run sync.js');
  const known = new Set(
    db
      .prepare('SELECT f.nas_path AS p FROM media_files f JOIN titles t ON t.id = f.title_id WHERE t.section_id = ? AND f.nas_path IS NOT NULL')
      .all(section.id)
      .map((r) => same(r.p)),
  );
  let disk = 0;
  let missing = 0;
  for (const s of admin) {
    if (!s.Path) continue;
    const v = videos(s.Path);
    const m = v.filter((f) => !known.has(same(f)));
    disk += v.length;
    missing += m.length;
    if (m.length) info(`  missing "${s.Name}"`, `${m.length} of ${v.length} files | ${few(m.map((f) => path.relative(s.Path, f))).join(' | ').slice(0, 300)}`);
  }
  (missing ? warn : pass)('NAS files in the catalogue', `${disk - missing} of ${disk} (${known.size} files of this library in the catalogue)`);

  // 4. the series the portal account does not see: in the catalogue, and their poster through nginx
  for (const s of hidden) {
    const t = db.prepare("SELECT name, poster_tag AS tag, episode_count AS n FROM titles WHERE jf_id = ? AND kind = 'series'").get(nid(s.Id));
    if (!t) {
      fail(`  added series "${s.Name}"`, `not in the catalogue: is JELLYFIN_ADMIN_API_KEY in .env, and did a full sync run? | ${s.Path}`);
      continue;
    }
    pass(`  added series "${t.name}"`, `${t.n} episodes | ${s.Path}`);
    if (!t.tag) {
      info(`  poster of "${t.name}"`, 'Jellyfin has no poster for it');
      continue;
    }
    const url = `http://127.0.0.1:${GATE_PORT}/img/${nid(s.Id)}/Primary/240?t=${encodeURIComponent(t.tag)}`;
    const r = await timedGet(url, { maxBytes: 2_000_000 }).catch((e) => ({ status: 0, error: e.message, headers: new Headers(), bytes: 0 }));
    const type = r.headers.get('content-type') ?? '';
    if (r.status === 200 && type.startsWith('image/webp')) pass(`  poster of "${t.name}" through /img/`, `HTTP 200, ${type}, ${r.bytes} bytes, cache ${r.headers.get('x-cache') ?? '-'}`);
    else fail(`  poster of "${t.name}" through /img/`, `HTTP ${r.status}${r.error ? ` ${r.error}` : ''}, ${type || 'no type'} | ${url}`);
  }
}

async function main() {
  if (!adminKey || !portalToken || !portalUser) return fail('Settings', 'JELLYFIN_ADMIN_API_KEY, JELLYFIN_PORTAL_TOKEN and JELLYFIN_PORTAL_USER_ID are needed in .env');
  if (!fs.existsSync(DB)) return fail('Catalogue', `${DB} not found`);
  const db = new DatabaseSync(DB, { readOnly: true });
  try {
    const libs = (await asAdmin('/Library/VirtualFolders')).filter((l) => l.CollectionType === 'tvshows');
    if (!libs.length) return warn('Libraries', 'no tvshows library');
    for (const lib of libs) await library(lib, db);
  } finally {
    db.close();
  }
}

await main().catch((e) => fail('Unexpected error', e.stack ?? e.message));
process.exit(finish('jf-series-files', {}, OUT) ? 0 : 1);
