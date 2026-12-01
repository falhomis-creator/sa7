// A sample of the names Jellyfin gives the audio libraries, beside the file names on the NAS.
//   node deploy\verify\jf-names.mjs                 every music library, 12 good and 12 odd names each
//   node deploy\verify\jf-names.mjs --id=<item id>  one item, all its name fields
//
// Reads only (Jellyfin's API). Old MP3 files often carry tags in a broken encoding; Jellyfin then
// shows the tag where the file name on the NAS is fine. For each library: how many names look
// broken, of which kind, and samples with the characters' codes (a console can show them wrongly).
//   kind A: Arabic UTF-8 read as Windows-1256
//   kind L: Arabic Windows-1256 read as Latin (accented Latin letters, no Arabic)
//   kind ?: question marks or replacement characters where letters were
//
// Results also in C:\Sa7Portal\logs\verify\jf-names.txt (UTF-8).

import path from 'node:path';
import { ROOT, fail, finish, heading, info, jfJson, pass, readEnv, warn } from './lib/common.mjs';

const opt = (n, d = null) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const key = readEnv().JELLYFIN_ADMIN_API_KEY;
const OUT = path.join(ROOT, 'logs', 'verify');
const SAMPLES = Number(opt('samples', 12));

const count = (s, re) => (s.match(re) ?? []).length;
/** Which kind of broken name this looks like, or null. Deliberately simple: it only sorts the samples. */
function odd(name) {
  if (!name) return null;
  const letters = count(name, /\p{L}/gu) || 1;
  // UTF-8 Arabic read as Windows-1256: every letter became TAH or ZAH followed by another character.
  const pairs = count(name, /[\u0637\u0638][^\u0621-\u064A\s\d]/g);
  if (pairs >= 3 && pairs / letters > 0.2) return 'A';
  const latinHigh = count(name, /[\u00C0-\u00FF]/g);
  if (latinHigh >= 3 && latinHigh / letters > 0.4 && !/[\u0621-\u064A]/.test(name)) return 'L';
  if (count(name, /[\uFFFD?]/g) >= 3 && count(name, /[\uFFFD?]/g) / name.length > 0.3) return '?';
  return null;
}
const codes = (s) => [...s.slice(0, 14)].map((c) => c.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')).join(' ');
const base = (p) => (p ? path.win32.basename(p.replace(/\//g, '\\')) : '');
const fields = 'Path,Album,Artists,AlbumArtist,OriginalTitle,SortName';

function show(it) {
  info('   name', `"${it.Name}"`);
  info('   codes', codes(it.Name ?? ''));
  info('   file', base(it.Path));
  const more = [it.Album && `album "${it.Album}"`, it.Artists?.length && `artists "${it.Artists.join(', ')}"`, it.AlbumArtist && `album artist "${it.AlbumArtist}"`].filter(Boolean);
  if (more.length) info('   also', more.join(' | '));
}

async function library(lib) {
  heading(`"${lib.Name}" [music]`);
  const all = [];
  for (let start = 0; ; start += 1000) {
    const q = new URLSearchParams({ parentId: lib.ItemId, recursive: 'true', includeItemTypes: 'Audio', fields, startIndex: String(start), limit: '1000', sortBy: 'SortName' });
    const r = await jfJson(`/Items?${q}`, { token: key, timeoutMs: 120000 });
    all.push(...(r.Items ?? []));
    if ((r.Items ?? []).length < 1000) break;
  }
  const kinds = { A: [], L: [], '?': [] };
  const good = [];
  let sameAsFile = 0;
  let artistsOdd = 0;
  let albumsOdd = 0;
  for (const it of all) {
    const k = odd(it.Name);
    if (k) kinds[k].push(it);
    else good.push(it);
    if (it.Name && base(it.Path).toLowerCase().startsWith(it.Name.toLowerCase())) sameAsFile++;
    if ((it.Artists ?? []).some(odd) || odd(it.AlbumArtist)) artistsOdd++;
    if (odd(it.Album)) albumsOdd++;
  }
  const bad = kinds.A.length + kinds.L.length + kinds['?'].length;
  (bad ? warn : pass)('Names', `${all.length} audio items: ${bad} look broken (kind A ${kinds.A.length}, kind L ${kinds.L.length}, kind ? ${kinds['?'].length}); ${sameAsFile} are the file name itself; broken artist on ${artistsOdd}, broken album on ${albumsOdd}`);
  const spread = (list, n) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.floor((i * list.length) / n)]));
  for (const [k, list] of Object.entries(kinds)) {
    if (!list.length) continue;
    info(`Kind ${k}`, `${list.length} items; samples:`);
    for (const it of spread(list, SAMPLES)) show(it);
  }
  info('Names that look fine', `${good.length} items; samples:`);
  for (const it of spread(good, SAMPLES)) show(it);
}

async function main() {
  if (!key) return fail('Jellyfin', 'JELLYFIN_ADMIN_API_KEY not in .env');
  const id = opt('id');
  if (id) {
    heading(`Item ${id}`);
    const r = await jfJson(`/Items?${new URLSearchParams({ ids: id, fields: `${fields},MediaSources` })}`, { token: key });
    const it = r.Items?.[0];
    if (!it) return fail('Item', 'not found');
    show(it);
    info('   path', it.Path);
    info('   kind', `${it.Type}; looks ${odd(it.Name) ? `broken (kind ${odd(it.Name)})` : 'fine'}`);
    return;
  }
  const libs = (await jfJson('/Library/VirtualFolders', { token: key })).filter((l) => l.CollectionType === 'music');
  if (!libs.length) return warn('Libraries', 'no music library');
  for (const lib of libs) await library(lib);
}

await main().catch((e) => fail('Unexpected error', e.stack ?? e.message));
process.exit(finish('jf-names', {}, OUT) ? 0 : 1);
