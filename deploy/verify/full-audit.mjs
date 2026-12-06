// Full audit — every NAS share against Jellyfin and against the portal's database, file by file.
//   node deploy\verify\full-audit.mjs                              everything (sa7-02 .. sa7-08, every library)
//   node deploy\verify\full-audit.mjs --shares=sa7-06,sa7-07       only these shares
//   node deploy\verify\full-audit.mjs --type=tvshows               only libraries of this kind
//   node deploy\verify\full-audit.mjs --library="اسم المكتبة"       only this library
//
// READ ONLY. It lists folders on the NAS (no file is opened; a file's size and date are asked only
// for files Jellyfin did not read), sends Jellyfin GET requests only (no scan is started, no library
// is touched), opens data\sa7.db read-only, and asks Windows for the state of the services and the
// free space of the disks. It writes two files and nothing else:
//   logs\verify\full-audit.md     the report, in Arabic
//   logs\verify\full-audit.json   the same with the full lists, for the repair plan
//
// The six parts (the logic is in lib/audit-core.mjs):
//   1. every share, every folder below it (system folders left out): media files per folder, and
//      the folders that hold media and belong to no library, even next to a folder that does
//   2. libraries on the same folder or inside one another, twin names, empty libraries, a series
//      library folder that is itself one series
//   3. NAS <-> Jellyfin <-> portal for each library, by FILE PATH (Jellyfin merges numbered files
//      into one episode with versions, so its episode count is not a file count), per folder
//   4. why files were left out, as patterns with counts and samples
//   5. the portal's sections against the libraries: state, counts, orphans, merged episodes
//   6. the server: services, a running scan, Jellyfin's data folders and their sizes, disks
// A folder that cannot be read is written in the report and the audit goes on.
//
// Other options: --nas-root=<folder> (tests: a local folder instead of \\<host>), --out=<folder>,
//   --no-sizes (do not ask the NAS for sizes), --max-stat=<n> (default 30000), --page=<n> (default 300),
//   --plan=<file>, --added=<file> (what the panel added to the plan; default data\libraries-added.json),
//   --list-cap=<n> (paths kept per list in the JSON, default 20000).

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { NAS_HOST, ROOT, jfAuth, readEnv } from './lib/common.mjs';
import {
  NasTree, SKIP_DIR, extOf, fileKind, fits, isUnder, makeKeyer, matchLibrary, mergedAcrossFolders, nameTwins, overlaps, parseServices, addedEntries, planEntries, planNote, playable,
  readName, renderMarkdown, shareOf, shownPath, unlinked, wantedKind,
} from './lib/audit-core.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, d = null) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? d;

const env = readEnv();
const HOST = env.NAS_HOST || NAS_HOST;
const NAS = opt('nas-root') ?? `\\\\${HOST}`;
const SEP = NAS.startsWith('\\\\') ? '\\' : path.sep;
const OUT = opt('out') ?? path.join(ROOT, 'logs', 'verify');
const JF = (process.env.JELLYFIN_URL || env.JELLYFIN_URL || 'http://127.0.0.1:8096').replace(/\/+$/, '');
const ADMIN = env.JELLYFIN_ADMIN_API_KEY || null;
const PORTAL_TOKEN = env.JELLYFIN_PORTAL_TOKEN || null;
const PORTAL_USER = (env.JELLYFIN_PORTAL_USER_ID ?? '').replace(/-/g, '').toLowerCase() || null;
const DB_FILE = path.join(env.SA7_DATA_DIR || path.join(ROOT, 'data'), 'sa7.db');
const PAGE = Number(opt('page', 300));
const MAX_STAT = Number(opt('max-stat', 30000));
const LIST_CAP = Number(opt('list-cap', 20000));
const DEFAULT_SHARES = ['sa7-02', 'sa7-03', 'sa7-04', 'sa7-05', 'sa7-06', 'sa7-07', 'sa7-08'];
const FILTERS = { shares: opt('shares'), type: opt('type')?.toLowerCase() ?? null, library: opt('library') };
/** Item types that are one file to play. */
const FILE_TYPES = 'Movie,Episode,Video,MusicVideo,Audio,AudioBook,Trailer';
const TITLE_TYPES = 'Movie,Series,Video,MusicVideo,Audio';

const t0 = Date.now();
const clock = () => {
  const s = Math.floor((Date.now() - t0) / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};
const log = (text) => console.log(`[${clock()}] ${text}`);
const errors = [];
const problem = (where, e) => {
  const error = typeof e === 'string' ? e : e?.code || e?.message || String(e);
  errors.push({ where, error });
  log(`  ! ${where}: ${error}`);
};
const nid = (s) => (s ?? '').replace(/-/g, '').toLowerCase();
const q = (o) => new URLSearchParams(Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null))).toString();

// ------------------------------------------------------------------ Jellyfin: GET only
/** The only way this tool talks to Jellyfin: a GET. Three tries for a slow or busy server. */
async function get(pathAndQuery, { token = ADMIN, timeoutMs = 180_000, tries = 3 } = {}) {
  let last;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const res = await fetch(JF + pathAndQuery, { method: 'GET', headers: { Authorization: jfAuth(token), Accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
      const text = await res.text();
      if (res.ok) return text ? JSON.parse(text) : null;
      last = new Error(`HTTP ${res.status} on ${pathAndQuery.split('?')[0]}`);
      if (res.status < 500) throw last;
    } catch (e) {
      last = e instanceof Error && e.message.startsWith('HTTP') ? e : new Error(`${e.cause?.code || e.name || 'network error'} on ${pathAndQuery.split('?')[0]}`);
      if (/^HTTP 4/.test(last.message)) throw last;
    }
    if (attempt < tries) await new Promise((r) => setTimeout(r, 3000 * attempt));
  }
  throw last;
}

async function readJellyfin() {
  const J = { url: JF, error: null, version: null, libraries: [], scan: null, info: null, portalViews: null };
  try {
    J.version = (await get('/System/Info/Public', { token: null, timeoutMs: 15000, tries: 2 }))?.Version ?? null;
    if (!ADMIN) throw new Error('JELLYFIN_ADMIN_API_KEY is not in .env');
    const folders = await get('/Library/VirtualFolders');
    J.libraries = (folders ?? []).map((l) => ({
      name: l.Name, type: (l.CollectionType ?? 'mixed').toLowerCase(), itemId: nid(l.ItemId), rawLocations: l.Locations ?? [],
      refresh: l.RefreshStatus ?? null, refreshProgress: l.RefreshProgress ?? null,
    }));
  } catch (e) {
    J.error = e.message;
    problem('Jellyfin', e);
    return J;
  }
  try {
    const t = ((await get('/ScheduledTasks')) ?? []).find((x) => x.Key === 'RefreshLibrary');
    if (t) {
      J.scan = {
        running: t.State !== 'Idle', progress: t.CurrentProgressPercentage === undefined || t.CurrentProgressPercentage === null ? null : Math.floor(t.CurrentProgressPercentage),
        lastStart: t.LastExecutionResult?.StartTimeUtc ?? null, lastEnd: t.LastExecutionResult?.EndTimeUtc ?? null, lastStatus: t.LastExecutionResult?.Status ?? null,
      };
    }
  } catch (e) {
    problem('Jellyfin scheduled tasks', e);
  }
  try {
    J.info = await get('/System/Info');
  } catch (e) {
    problem('Jellyfin system info', e);
  }
  if (PORTAL_TOKEN && PORTAL_USER) {
    try {
      J.portalViews = new Set(((await get(`/UserViews?${q({ userId: PORTAL_USER })}`, { token: PORTAL_TOKEN }))?.Items ?? []).map((v) => nid(v.Id)));
    } catch (e) {
      problem('Jellyfin libraries of the portal account', e);
    }
  }
  return J;
}

/** Every playable file of one library as Jellyfin returns it, page by page. */
async function readLibrary(lib, index, jf, keyer, nasKeys) {
  const out = { files: 0, series: 0, counts: {}, withoutFile: 0, twiceInLibrary: 0, titles: null, titlesPortal: null, seriesPaths: new Map(), error: null };
  const base = { parentId: lib.itemId, recursive: 'true', enableImages: 'false', enableUserData: 'false' };
  try {
    const mine = new Set();
    for (let start = 0, total = null; ;) {
      const r = await get(`/Items?${q({ ...base, includeItemTypes: FILE_TYPES, fields: 'Path,MediaSources,DateCreated', sortBy: 'DateCreated,SortName', sortOrder: 'Ascending', startIndex: start, limit: PAGE })}`);
      const items = r?.Items ?? [];
      total = r?.TotalRecordCount ?? total;
      for (const it of items) {
        out.counts[it.Type] = (out.counts[it.Type] ?? 0) + 1;
        const sources = (it.MediaSources ?? []).map((m) => m.Path).filter((p) => p && !/^[a-z]+:\/\//i.test(p));
        const paths = [...new Set(sources.length ? sources : it.Path && it.LocationType !== 'Virtual' ? [it.Path] : [])];
        if (!paths.length) out.withoutFile++;
        for (const p of paths) {
          const key = keyer.key(p);
          if (mine.has(key)) {
            out.twiceInLibrary++;
            continue;
          }
          mine.add(key);
          const refs = jf.get(key) ?? [];
          // Jellyfin's own spelling is kept only for a file the scan did not see (the tree shows the others)
          refs.push({ lib: index, type: it.Type, seriesId: it.SeriesId ? nid(it.SeriesId) : null, created: Date.parse(it.DateCreated ?? '') / 1000 || null, path: nasKeys.has(key) ? null : p });
          jf.set(key, refs);
        }
      }
      start += items.length;
      if (items.length) log(`    "${lib.name}": ${start}${total ? ` of ${total}` : ''} items, ${mine.size} files`);
      if (items.length < PAGE || (total !== null && start >= total)) break;
    }
    out.files = mine.size;
    const series = (await get(`/Items?${q({ ...base, includeItemTypes: 'Series', fields: 'Path', limit: 20000 })}`))?.Items ?? [];
    out.series = series.length;
    for (const s of series) if (s.Path) out.seriesPaths.set(nid(s.Id), keyer.key(s.Path));
    for (const type of ['Season', 'MusicAlbum', 'Folder', 'BoxSet', 'Photo']) {
      out.counts[type] = (await get(`/Items?${q({ ...base, includeItemTypes: type, limit: 0 })}`))?.TotalRecordCount ?? 0;
    }
    out.titles = (await get(`/Items?${q({ ...base, includeItemTypes: TITLE_TYPES, limit: 0 })}`))?.TotalRecordCount ?? 0;
    if (PORTAL_TOKEN && PORTAL_USER) {
      out.titlesPortal = (await get(`/Items?${q({ ...base, userId: PORTAL_USER, includeItemTypes: TITLE_TYPES, limit: 0 })}`, { token: PORTAL_TOKEN }).catch(() => null))?.TotalRecordCount ?? null;
    }
  } catch (e) {
    out.error = e.message;
    problem(`Jellyfin library "${lib.name}"`, e);
  }
  return out;
}

// ------------------------------------------------------------------ the NAS: listing folders only
const skippedDirs = {};
const unsupportedExt = {};

async function scanShare(tree, share, keyer) {
  const started = Date.now();
  let shown = Date.now();
  let media = 0;
  const done = () => {
    share.seconds = Math.round((Date.now() - started) / 1000);
  };
  try {
    await fsp.readdir(share.path);
  } catch (e) {
    share.error = e.code || e.message;
    problem(share.path, e);
    done();
    return null;
  }
  const root = tree.addDir(keyer.key(share.path), share.path, null);
  const stack = [root];
  let folders = 0;
  while (stack.length) {
    const i = stack.pop();
    const d = tree.dirs[i];
    folders++;
    let entries;
    try {
      entries = await fsp.readdir(d.path, { withFileTypes: true });
    } catch (e) {
      d.error = e.code || e.message;
      problem(d.path, e);
      continue;
    }
    for (const e of entries) {
      if (e.isDirectory()) {
        if (SKIP_DIR.test(e.name)) {
          skippedDirs[e.name] = (skippedDirs[e.name] ?? 0) + 1;
          continue;
        }
        stack.push(tree.addDir(`${d.key}/${e.name.normalize('NFC').toLowerCase()}`, `${d.path}${SEP}${e.name}`, i));
      } else if (e.isFile()) {
        const kind = fileKind(e.name);
        if (!kind) continue;
        tree.addFile(i, e.name, kind);
        media++;
        if (kind === 'unsupported' || kind === 'incomplete') unsupportedExt[extOf(e.name)] = (unsupportedExt[extOf(e.name)] ?? 0) + 1;
      }
    }
    if (Date.now() - shown >= 3000) {
      shown = Date.now();
      log(`    ${share.name}: ${folders} folders, ${media} media files ... ${d.path.slice(-70)}`);
    }
  }
  done();
  log(`  ${share.name}: ${folders} folders, ${media} media files, ${share.seconds} s`);
  return root;
}

/** Size and dates of the files Jellyfin did not read (eight at a time). */
async function sizesOf(list) {
  const sizes = new Map();
  let next = 0;
  let shown = Date.now();
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= list.length) return;
      try {
        const st = await fsp.stat(list[i].path);
        sizes.set(list[i].key, { size: st.size, mtime: Math.max(st.mtimeMs, st.birthtimeMs || 0) });
      } catch (e) {
        if (errors.length < 5000) errors.push({ where: list[i].path, error: e.code || e.message });
      }
      if (Date.now() - shown >= 3000) {
        shown = Date.now();
        log(`    sizes: ${i + 1} of ${list.length}`);
      }
    }
  };
  await Promise.all(Array.from({ length: 8 }, worker));
  return sizes;
}

// ------------------------------------------------------------------ the portal's database, read-only
function readPortal(keyer) {
  const P = { file: DB_FILE, error: null, sections: [], files: new Map(), episodeRows: [], runs: [], lastSyncStart: null, emptySeries: 0, emptySeriesSamples: [], titleNames: new Map() };
  if (!fs.existsSync(DB_FILE)) {
    P.error = `${DB_FILE} not found`;
    problem('Portal database', P.error);
    return P;
  }
  let db;
  try {
    db = new DatabaseSync(DB_FILE, { readOnly: true });
    const by = (sql) => new Map(db.prepare(sql).all().map((r) => [r.s, r]));
    const titles = by("SELECT section_id AS s, count(*) AS n, sum(kind = 'series') AS series FROM titles GROUP BY section_id");
    const episodes = by('SELECT t.section_id AS s, count(*) AS n FROM episodes e JOIN titles t ON t.id = e.title_id GROUP BY t.section_id');
    const files = by('SELECT t.section_id AS s, count(*) AS n FROM media_files f JOIN titles t ON t.id = f.title_id GROUP BY t.section_id');
    const hidden = by(`SELECT t.section_id AS s, count(*) AS n FROM title_overrides o JOIN titles t ON t.jf_id = o.title_jf_id
                       WHERE o.hidden = 1 OR o.hidden_until > ${Math.floor(Date.now() / 1000)} GROUP BY t.section_id`);
    P.sections = db
      .prepare(`SELECT s.id, s.jf_id, s.jf_name, s.display_name, s.status, s.kind, s.item_count, s.last_synced_at, t.name AS tab, t.visible AS tab_visible
                FROM sections s LEFT JOIN tabs t ON t.id = s.tab_id ORDER BY s.sort_order, s.id`)
      .all()
      .map((s) => ({
        id: Number(s.id), jfId: s.jf_id, jfName: s.jf_name, displayName: s.display_name, status: s.status, kind: s.kind, tab: s.tab, tabVisible: s.tab_visible === null ? null : Boolean(s.tab_visible),
        itemCount: Number(s.item_count ?? 0), lastSyncedAt: s.last_synced_at === null ? null : Number(s.last_synced_at),
        titles: Number(titles.get(s.id)?.n ?? 0), series: Number(titles.get(s.id)?.series ?? 0), episodes: Number(episodes.get(s.id)?.n ?? 0), files: Number(files.get(s.id)?.n ?? 0), hidden: Number(hidden.get(s.id)?.n ?? 0),
      }));
    for (const r of db.prepare('SELECT f.nas_path AS p, f.title_id AS t, f.episode_id AS e, f.version_index AS v, t.section_id AS s FROM media_files f JOIN titles t ON t.id = f.title_id WHERE f.nas_path IS NOT NULL').iterate()) {
      const key = keyer.key(r.p);
      const ref = { section: Number(r.s), title: Number(r.t), episode: r.e === null ? null : Number(r.e), version: Number(r.v ?? 0) };
      const list = P.files.get(key);
      if (list) list.push(ref);
      else P.files.set(key, [ref]);
      if (ref.episode !== null) P.episodeRows.push({ ...ref, key });
    }
    const empty = db.prepare("SELECT name FROM titles WHERE kind = 'series' AND episode_count = 0 ORDER BY name").all();
    P.emptySeries = empty.length;
    P.emptySeriesSamples = empty.slice(0, 5).map((r) => r.name);
    P.runs = db
      .prepare('SELECT id, kind, source, started_at, finished_at, status, items_seen, items_changed, items_removed, message FROM sync_runs ORDER BY id DESC LIMIT 8')
      .all()
      .map((r) => ({ id: Number(r.id), kind: r.kind, source: r.source, startedAt: Number(r.started_at), status: r.status, seen: Number(r.items_seen ?? 0), changed: Number(r.items_changed ?? 0), removed: Number(r.items_removed ?? 0), message: r.message }));
    const last = db.prepare("SELECT max(started_at) AS t FROM sync_runs WHERE kind IN ('full', 'incremental') AND status IN ('ok', 'partial')").get();
    P.lastSyncStart = last?.t === null || last?.t === undefined ? null : Number(last.t);
    for (const r of db.prepare("SELECT id, name FROM titles WHERE kind = 'series'").iterate()) P.titleNames.set(Number(r.id), r.name);
  } catch (e) {
    P.error = e.message;
    problem('Portal database', e);
  } finally {
    db?.close();
  }
  return P;
}

// ------------------------------------------------------------------ the server
async function httpState(url) {
  try {
    const r = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(8000) });
    const text = (await r.text()).slice(0, 160).replace(/\s+/g, ' ');
    return `HTTP ${r.status} ${r.ok ? text : ''}`.trim();
  } catch (e) {
    return `لا يرد (${e.cause?.code || e.name})`;
  }
}

async function folderSize(dir, budgetMs) {
  const until = Date.now() + budgetMs;
  const out = { bytes: 0, files: 0, partial: false, error: null };
  const stack = [dir];
  while (stack.length) {
    if (Date.now() > until) {
      out.partial = true;
      break;
    }
    const d = stack.pop();
    let entries;
    try {
      entries = await fsp.readdir(d, { withFileTypes: true });
    } catch (e) {
      if (d === dir) out.error = e.code || e.message;
      continue;
    }
    for (const e of entries) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) stack.push(p);
      else if (e.isFile()) {
        try {
          out.bytes += (await fsp.stat(p)).size;
          out.files++;
        } catch {
          // a file that went away while it was counted
        }
      }
    }
  }
  return out;
}

async function readServer(J, shares) {
  const S = { services: [], backend: null, nginx: null, jellyfinDirs: [], disks: [] };
  log('6. The server');
  S.backend = await httpState(`http://127.0.0.1:${env.SA7_PORT || 8787}/api/health`);
  S.nginx = await httpState(`http://127.0.0.1:${env.SA7_PUBLIC_PORT || 80}/api/health`);
  if (process.platform === 'win32') {
    // PowerShell ends with code 1 when the LAST command met an error it was told to be silent
    // about: Get-Process for a name that is not running (no ffmpeg when nobody transcodes) did
    // that on the real server (2026-12-04) and the whole answer was thrown away. So the names are
    // filtered instead of asked for, the script ends with "exit 0", and whatever it printed is
    // read even when the exit code is not 0.
    const ps = "$ErrorActionPreference = 'SilentlyContinue'; " +
      "Get-Service | Where-Object { $_.Name -like 'Sa7*' -or $_.Name -like 'Jellyfin*' } | ForEach-Object { 'S|' + $_.Name + '|' + $_.Status + '|' + $_.StartType }; " +
      "Get-Process | Where-Object { 'jellyfin','nginx','ffmpeg' -contains $_.ProcessName } | Group-Object ProcessName | ForEach-Object { 'P|' + $_.Name + '|' + $_.Count }; " +
      'exit 0';
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', ps], { encoding: 'utf8', timeout: 60000, windowsHide: true });
    S.services = parseServices(r.stdout);
    if (!S.services.length) {
      const why = r.error ? r.error.message : `exit code ${r.status}${r.signal ? `, ${r.signal}` : ''}: ${String(r.stderr ?? '').trim().slice(0, 300) || 'nothing printed'}`;
      problem('Windows services', new Error(why));
    }
  }
  // Jellyfin's own folders, for the decision about backing them up
  const info = J.info ?? {};
  const base = info.ProgramDataPath;
  const seen = new Set();
  const addDir = async (label, p, budget = 60000) => {
    if (!p || seen.has(p.toLowerCase())) return;
    seen.add(p.toLowerCase());
    S.jellyfinDirs.push({ label, path: p, ...(await folderSize(p, budget)) });
  };
  if (base) {
    let children = [];
    try {
      children = (await fsp.readdir(base, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
    } catch (e) {
      S.jellyfinDirs.push({ label: 'ProgramDataPath', path: base, bytes: 0, files: 0, partial: false, error: e.code || e.message });
    }
    for (const c of children) {
      log(`  Jellyfin folder: ${c}`);
      await addDir(c, path.join(base, c));
    }
    // the databases one by one: they are what a backup is about
    try {
      const data = path.join(base, 'data');
      for (const e of await fsp.readdir(data, { withFileTypes: true })) {
        if (!e.isFile()) continue;
        const st = await fsp.stat(path.join(data, e.name));
        if (st.size >= 1024 * 1024) S.jellyfinDirs.push({ label: `data${path.sep}${e.name}`, path: path.join(data, e.name), bytes: st.size, files: 1, partial: false, error: null });
      }
    } catch {
      // no data folder there: the rows above already say what exists
    }
  }
  for (const [label, p] of [['CachePath', info.CachePath], ['InternalMetadataPath', info.InternalMetadataPath], ['LogPath', info.LogPath], ['TranscodingTempPath', info.TranscodingTempPath]]) {
    if (p && !(base && isUnder(p.toLowerCase().replace(/\\/g, '/'), base.toLowerCase().replace(/\\/g, '/')))) await addDir(label, p);
  }
  const drive = (p) => (p && /^[a-z]:/i.test(p) ? `${p.slice(0, 2).toUpperCase()}\\` : null);
  const disks = process.platform === 'win32' ? ['C:\\', 'D:\\', 'F:\\', drive(ROOT), drive(base), drive(env.SA7_TRANSCODE_DIR)] : ['/'];
  for (const p of [...new Set(disks.filter(Boolean)), ...shares.filter((s) => !s.error).map((s) => s.path)]) {
    try {
      const st = fs.statfsSync(p);
      S.disks.push({ path: p, total: st.blocks * st.bsize, free: st.bavail * st.bsize, error: null });
    } catch (e) {
      S.disks.push({ path: p, total: null, free: null, error: e.code || e.message });
    }
  }
  return S;
}

// ------------------------------------------------------------------ main
async function main() {
  log(`Full audit, read only. NAS ${NAS}, Jellyfin ${JF}, database ${DB_FILE}`);
  const keyer = makeKeyer(NAS);
  const plan = (() => {
    try {
      return JSON.parse(fs.readFileSync(opt('plan') ?? path.join(here, 'libraries-plan.json'), 'utf8'));
    } catch (e) {
      problem('libraries-plan.json', e);
      return null;
    }
  })();
  // what the admin panel added to libraries is part of the plan (decision q-05.13); no file: nothing was added
  const addedFile = opt('added') ?? path.join(path.dirname(DB_FILE), 'libraries-added.json');
  const added = (() => {
    try {
      return JSON.parse(fs.readFileSync(addedFile, 'utf8'));
    } catch (e) {
      if (e.code !== 'ENOENT') problem('libraries-added.json', e);
      return null;
    }
  })();
  const entries = [...planEntries(plan), ...addedEntries(added)];

  log('Jellyfin: libraries, scan state');
  const J = await readJellyfin();
  const libs = J.libraries.map((l) => ({ ...l, locations: l.rawLocations.map((p) => ({ path: p, key: keyer.key(p) })) }));
  const selected = libs.map((l) => (!FILTERS.type || l.type === FILTERS.type) && (!FILTERS.library || readName(l.name) === readName(FILTERS.library)));
  if ((FILTERS.type || FILTERS.library) && !selected.some(Boolean) && !J.error) problem('Options', `no library matches ${FILTERS.type ? `--type=${FILTERS.type} ` : ''}${FILTERS.library ? `--library="${FILTERS.library}"` : ''}`);
  log(`  ${libs.length} libraries${J.scan?.running ? `; A LIBRARY SCAN IS RUNNING (${J.scan.progress ?? '?'}%): Jellyfin's numbers may still grow` : ''}`);

  // ---- 1. the shares
  const uncShare = (key) => !key.startsWith('local:');
  const picked = libs.filter((_, i) => selected[i]);
  let names;
  if (FILTERS.shares) names = FILTERS.shares.split(',').map((s) => s.trim()).filter(Boolean);
  else if (FILTERS.type || FILTERS.library) names = [...new Set(picked.flatMap((l) => l.locations.map((x) => x.key)).filter(uncShare).map(shareOf))];
  else names = [...new Set([...DEFAULT_SHARES, ...libs.flatMap((l) => l.locations.map((x) => x.key)).filter(uncShare).map(shareOf), ...entries.map((e) => e.segs[0])])];
  const shares = names.sort().map((name) => ({ name, path: `${NAS}${SEP}${name}`, key: name.normalize('NFC').toLowerCase(), error: null, seconds: 0 }));
  // a library folder that is not on the NAS (a local disk) is scanned as a share of its own
  if (!FILTERS.shares) {
    for (const l of picked) for (const x of l.locations) if (!uncShare(x.key) && !shares.some((s) => isUnder(x.key, s.key))) shares.push({ name: x.path, path: x.path, key: x.key, error: null, seconds: 0 });
  }
  log(`1. The NAS: ${shares.length} share(s): ${shares.map((s) => s.name).join(', ')}`);
  const tree = new NasTree(SEP);
  const roots = [];
  for (const s of shares) {
    const r = await scanShare(tree, s, keyer);
    if (r !== null) roots.push(r);
    s.root = r;
  }
  tree.finalize();
  const scannedShares = new Set(shares.filter((s) => s.root !== null).map((s) => s.key));
  const locKeys = libs.flatMap((l) => l.locations.map((x) => x.key));
  for (const s of shares) {
    const t = s.root === null ? { video: 0, audio: 0, both: 0, unsupported: 0, incomplete: 0, dirs: 0, unread: 0 } : tree.dirs[s.root].t;
    Object.assign(s, t, { linked: locKeys.some((k) => isUnder(k, s.key)) });
  }
  const nasKeys = new Set();
  for (const d of tree.dirs) for (const f of d.files) nasKeys.add(`${d.key}/${f.name.normalize('NFC').toLowerCase()}`);

  // ---- 3a. Jellyfin's files
  log(`3. Jellyfin: the files of ${picked.length} librar${picked.length === 1 ? 'y' : 'ies'}`);
  const jf = new Map();
  const read = [];
  for (let i = 0; i < libs.length; i++) {
    read.push(selected[i] && !J.error ? await readLibrary(libs[i], i, jf, keyer, nasKeys) : null);
    if (read[i]) log(`  "${libs[i].name}" [${libs[i].type}]: ${read[i].files} files, ${read[i].series} series${read[i].error ? ` (stopped: ${read[i].error})` : ''}`);
  }

  // ---- 5a. the portal
  log('5. The portal database (read-only)');
  const P = readPortal(keyer);
  const sectionOf = new Map(P.sections.map((s) => [s.jfId, s]));
  log(`  ${P.sections.length} sections, ${P.files.size} files`);

  // ---- 4a. sizes of what Jellyfin did not read
  let sizes = new Map();
  if (!flag('no-sizes') && !J.error) {
    const want = new Map();
    for (let i = 0; i < libs.length; i++) {
      if (!read[i]) continue;
      const wanted = wantedKind(libs[i].type);
      for (const loc of libs[i].locations) {
        for (const f of tree.filesUnder(loc.key)) if (fits(f.kind, wanted) && !jf.has(f.key)) want.set(f.key, { key: f.key, path: `${tree.dirs[f.dir].path}${SEP}${f.name}` });
      }
    }
    let list = [...want.values()];
    if (list.length > MAX_STAT) {
      log(`  ${list.length} files not read by Jellyfin: sizes asked for ${MAX_STAT} of them, spread evenly (--max-stat)`);
      list = Array.from({ length: MAX_STAT }, (_, k) => list[Math.floor((k * list.length) / MAX_STAT)]);
    }
    if (list.length) {
      log(`4. Sizes and dates of ${list.length} files Jellyfin did not read`);
      sizes = await sizesOf(list);
    }
  }

  // ---- 3b and 4b. each library
  const lastScanStart = Date.parse(J.scan?.lastStart ?? '') || null;
  const result = libs.map((l, i) => {
    const section = sectionOf.get(l.itemId) ?? null;
    const planned = entries.find((e) => e.lib === l.name)?.batch ?? null;
    const row = {
      name: l.name, type: l.type, itemId: l.itemId, locations: l.locations.map((x) => x.path), created: null, planned, refresh: l.refresh,
      portalSees: J.portalViews ? J.portalViews.has(l.itemId) : null, section, jellyfin: null, match: null,
    };
    if (!read[i]) return row;
    const r = read[i];
    row.jellyfin = { files: r.files, series: r.series, counts: r.counts, withoutFile: r.withoutFile, twiceInLibrary: r.twiceInLibrary, titles: r.titles, titlesPortalAccount: r.titlesPortal, error: r.error };
    row.match = matchLibrary(tree, l, jf, P.files, {
      libIndex: i, sectionId: section && section.status !== 'gone' ? section.id : null, sizes, lastScanStart, seriesPaths: r.seriesPaths, lastSyncStart: P.lastSyncStart,
      portalSees: row.portalSees, listCap: LIST_CAP, nasKeys, scannedShares,
    });
    return row;
  });
  // when each library was made (the twins of a library made later by hand show here)
  if (!J.error && libs.length) {
    try {
      const made = (await get(`/Items?${q({ ids: libs.map((l) => l.itemId).join(','), fields: 'DateCreated', enableImages: 'false', enableUserData: 'false' })}`))?.Items ?? [];
      for (const m of made) {
        const row = result.find((x) => x.itemId === nid(m.Id));
        if (row) row.created = m.DateCreated ?? null;
      }
    } catch {
      // not every Jellyfin answers this for library folders: the column stays empty
    }
  }

  // ---- 1b. what no library holds, 2. overlaps
  // (without Jellyfin's list of libraries no folder can be called "in no library")
  const U = J.error ? { folders: [], loose: [], covered: new Set() } : unlinked(tree, roots, locKeys);
  const rootDepthSegs = (d) => {
    const segs = [];
    for (let p = d; p !== null; p = tree.dirs[p].parent) segs.unshift(tree.dirs[p].name);
    return segs;
  };
  for (const f of U.folders) {
    f.plan = planNote(entries, rootDepthSegs(f.dir));
    delete f.dir;
  }
  for (const f of U.loose) delete f.dir;
  const locs = libs.flatMap((l, i) => l.locations.map((x) => ({ lib: i, libName: l.name, key: x.key, path: x.path })));
  const O = overlaps(locs);

  // ---- 5b. sections against libraries
  const libByItem = new Map(libs.map((l, i) => [l.itemId, i]));
  for (const s of P.sections) {
    const i = libByItem.get(s.jfId);
    s.library = i === undefined ? (J.error ? undefined : null) : libs[i].name;
    // a view the portal account has that is no library of folders (collections, playlists): not an orphan
    s.view = i === undefined && Boolean(J.portalViews?.has(s.jfId));
    if (i !== undefined && read[i]) {
      s.jfTitles = read[i].titles;
      s.jfTitlesPortal = read[i].titlesPortal;
    }
  }
  const merged = mergedAcrossFolders(P.episodeRows).map((t) => ({
    ...t, sample: t.sample.map((k) => shownPath(tree, k)), name: P.titleNames.get(t.title) ?? null, sectionName: P.sections.find((s) => s.id === t.section)?.jfName ?? null,
  }));
  // the whole picture once: a file in two libraries counts once
  const totals = { nasMedia: 0, inLibraries: 0, inJellyfin: 0, inPortal: 0 };
  for (const s of shares) totals.nasMedia += s.video + s.audio + s.both;
  const counted = new Set();
  for (let i = 0; i < libs.length; i++) {
    if (!read[i]) continue;
    const wanted = wantedKind(libs[i].type);
    for (const loc of libs[i].locations) {
      for (const f of tree.filesUnder(loc.key)) {
        if (!fits(f.kind, wanted) || counted.has(f.key)) continue;
        counted.add(f.key);
        totals.inLibraries++;
        if (jf.has(f.key)) totals.inJellyfin++;
        if (P.files.has(f.key)) totals.inPortal++;
      }
    }
  }
  const readSections = new Set(result.filter((r) => r.match && r.section).map((r) => r.section.id));
  let stale = 0;
  for (const [key, refs] of P.files) if (!jf.has(key) && refs.some((r) => readSections.has(r.section))) stale++;

  const S = flag('no-server') ? { services: [], backend: 'لم يُفحص', nginx: 'لم يُفحص', jellyfinDirs: [], disks: [] } : await readServer(J, shares);

  const R = {
    tool: 'full-audit', startedAt: new Date(t0).toISOString(), durationS: Math.round((Date.now() - t0) / 1000), node: process.version, nasRoot: NAS, filters: FILTERS,
    hosts: [...keyer.hosts], totals,
    localLocations: libs.flatMap((l) => l.locations.filter((x) => !uncShare(x.key)).map((x) => x.path)),
    shares: shares.map(({ root, key, ...s }) => s),
    nasFolders: tree.dirs.filter((d) => d.depth <= 3 && playable(d.t) + d.t.unsupported > 0).map((d) => ({ path: d.path, ...d.t, state: U.covered.has(tree.byKey.get(d.key)) ? 'in a library' : locKeys.some((k) => isUnder(k, d.key)) ? 'leads to libraries' : 'no library' })),
    unlinked: U.folders.length || U.loose.length ? { folders: U.folders, loose: U.loose } : { folders: [], loose: [] },
    overlaps: O, nameTwins: nameTwins(libs.map((l) => l.name)),
    jellyfin: { url: JF, error: J.error, version: J.version, scan: J.scan },
    libraries: result,
    portal: {
      file: P.file, error: P.error, sections: P.sections, runs: P.runs, lastSyncStart: P.lastSyncStart, emptySeries: P.emptySeries, emptySeriesSamples: P.emptySeriesSamples, merged, stale,
      staleCounts: P.sections.filter((s) => s.status !== 'gone' && s.itemCount !== s.titles).map((s) => ({ name: s.displayName ?? s.jfName, itemCount: s.itemCount, titles: s.titles })),
    },
    server: S, errors, skippedDirs, unsupportedExt,
  };
  delete R.unlinked.covered;

  fs.mkdirSync(OUT, { recursive: true });
  const jsonFile = path.join(OUT, 'full-audit.json');
  const mdFile = path.join(OUT, 'full-audit.md');
  fs.writeFileSync(jsonFile, JSON.stringify(R, null, 1));
  fs.writeFileSync(mdFile, renderMarkdown(R));
  log(`Written: ${mdFile}`);
  log(`Written: ${jsonFile}`);
  const audited = result.filter((r) => r.match);
  const sum = (f) => audited.reduce((a, r) => a + f(r.match), 0);
  console.log(`RESULT full-audit: DONE - ${audited.length} libraries, ${sum((m) => m.nas)} NAS files in them, ${sum((m) => m.missingJellyfin)} not read by Jellyfin, ${sum((m) => m.missingPortal)} not in the portal, ` +
    `${U.folders.length} folders with media in no library, ${O.length} overlaps, ${errors.length} unreadable`);
}

await main().catch((e) => {
  console.error(`RESULT full-audit: FAILED - ${e.stack ?? e.message}`);
  process.exitCode = 1;
});
