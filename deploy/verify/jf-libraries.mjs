// T058 — creates the Jellyfin libraries of the owner's approved plan (libraries-plan.json), one
// batch at a time, and takes them all the way to active portal sections.
//   node deploy\verify\jf-libraries.mjs --batch=1            what it would do (reads only)
//   node deploy\verify\jf-libraries.mjs --batch=1 --apply    does it
//
// With --apply, in this order, stopping at the first step that fails:
//   0. Checks, before anything is changed: every folder exists and Jellyfin can read it; no folder
//      is in, inside or around a folder of another library; a library that already exists has the
//      planned kind (a library's kind cannot be changed later).
//      A library with "shares": ["<library>", ...] in the plan may use the folders of those libraries
//      (the guarded experiment of the filmed shilat: a clip library on the folders of two audio
//      libraries). Their audio is counted first, kept in logs\verify\jf-libraries-guard.json, and
//      counted again after the scan: if any of them lost audio the script stops there, before the
//      catalogue sync, and says what to do. It never deletes a library itself.
//   1. If a scan is running, waits for it first (Jellyfin is slow to take changes while it scans).
//      Creates the libraries through Jellyfin's API with refreshLibrary=false, so that Jellyfin does
//      not start reading the NAS before the portal's options are on them. A library that is already
//      there only gets its missing folders. Nothing is ever deleted.
//   2. Runs jf-configure.mjs (nothing written to the NAS, no folder watching, Arabic metadata
//      first; clip and audio libraries from the files alone: no internet data, no picture cut from
//      the video), then checks those options on the new libraries. Not as wanted: no scan.
//   3. Starts the library scan and waits for it, showing its progress; then counts what each new
//      library holds.
//   4. Runs the catalogue sync (backend\dist\cli\sync.js), lists the sections and activates the
//      new ones. A section with no titles is not activated (the others still are).
//   5. Runs verify-us1.ps1 and reports its result.
// Guards added after 2026-12-03, when batch 7 made each Turkish library twice (decision ض):
//   - with --apply only one copy runs at a time (logs\verify\jf-libraries.lock);
//   - nothing is changed while Jellyfin holds a library named like another with a number after it,
//     or two libraries of one kind on the same folder (jf-twins.mjs takes a twin out);
//   - a library is looked for again just before it is created, and its numbered twin just after;
//   - a folder that holds a series' seasons directly (S1, S2 ...) is not added to a series library;
//   - after the scan, the files on the NAS are counted against what Jellyfin read (full-audit.mjs):
//     below 90% the batch fails; a few missing files are a warning.
// Options: --stop-after=create|configure|scan|sync   --scan-timeout=<minutes> (default 240)
//          --no-verify   --no-file-count (skips the count of step 3a)
//          --plan=<file> and --nas-root=<folder> (tests: another plan, a local folder instead of \\<host>)
//
// Safe to run again: it goes on from where things are. Results also in logs\verify\jf-libraries.txt.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ROOT, fail, finish, heading, info, jfFetch, jfJson, pass, readEnv, sleep, warn } from './lib/common.mjs';
import { describeSources, isLocalOnly, optionsDiff, optionsFor } from './lib/library-options.mjs';
import { filesUnder, holdsSeasonsDirectly, lockHolder, numberedTwins, readVerdict, samePath, seasonNamedFolders, sharedFolders } from './lib/library-guards.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n, d = null) => args.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3) ?? d;
const APPLY = flag('apply');
const BATCH = opt('batch');
const STOP_AFTER = opt('stop-after');
const SCAN_TIMEOUT_MS = Number(opt('scan-timeout', 240)) * 60_000;
const POLL_MS = Number(process.env.SA7_LIBS_POLL_MS || 5000);
// The four below are shortened by the tests only.
const CHANGE_TIMEOUT_MS = Number(process.env.SA7_LIBS_CHANGE_MS || 300_000);
const SLOW_CHANGE_WAIT_MS = Number(process.env.SA7_LIBS_SLOW_WAIT_MS || 300_000);
const SILENCE_MS = Number(process.env.SA7_LIBS_SILENCE_MS || 900_000);
const IDLE_RESTART_MS = Number(process.env.SA7_LIBS_IDLE_MS || 120_000);
const QUIET_LINE_MS = 600_000;
const OUT = path.join(ROOT, 'logs', 'verify');
const env = readEnv();
const key = env.JELLYFIN_ADMIN_API_KEY;

const plan = JSON.parse(fs.readFileSync(opt('plan') ?? path.join(here, 'libraries-plan.json'), 'utf8'));
const HOST = plan.host;
const NAS = opt('nas-root') ?? `\\\\${HOST}`;
const SEP = NAS.startsWith('\\\\') ? '\\' : path.sep;

const KINDS = { movies: 'movies', tvshows: 'series', music: 'audio', homevideos: 'clips', musicvideos: 'clips' };
/** What a library of each kind should hold after its scan (the first type must not be zero). */
const HOLDS = { movies: ['Movie'], tvshows: ['Series', 'Episode'], music: ['Audio'], homevideos: ['Video'], musicvideos: ['MusicVideo'] };
const SKIP = /^(\.|@|\$|#recycle|lost\+found$|System Volume Information$)/i;

/** Folder names as people read them: tatweel, direction marks, case and extra spaces do not count. */
const norm = (s) => s.normalize('NFC').replace(/[\u0640\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const related = (a, b) => {
  const [x, y] = [samePath(a), samePath(b)];
  return x === y || x.startsWith(y + '\\') || y.startsWith(x + '\\');
};

class Stop extends Error {}
const stop = (name, detail) => {
  fail(name, detail);
  throw new Stop();
};

// ---------------------------------------------------------------- the plan, as real folders

function folders(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !SKIP.test(e.name)).map((e) => e.name);
}

/** "share/folder/folder" -> the real path, each folder found by its name as people read it. */
function resolve(rel) {
  const [share, ...rest] = rel.split('/').filter(Boolean);
  let dir = `${NAS}${SEP}${share}`;
  for (const seg of rest) {
    let names;
    try {
      names = folders(dir);
    } catch (e) {
      throw new Error(`${dir} cannot be read (${e.code || e.message})`);
    }
    const hits = names.filter((n) => norm(n) === norm(seg));
    if (hits.length !== 1) throw new Error(`"${seg}" in ${dir}: ${hits.length ? `${hits.length} folders match` : 'no such folder'}`);
    dir = `${dir}${SEP}${hits[0]}`;
  }
  if (!fs.statSync(dir).isDirectory()) throw new Error(`${dir} is not a folder`);
  return dir;
}

/** A plan entry: "a/b" is one folder; { each: "a/b", except: [...] } is every folder inside a/b. */
function entryPaths(entry) {
  if (typeof entry === 'string') return [resolve(entry)];
  const parent = resolve(entry.each);
  const except = new Set((entry.except ?? []).map(norm));
  return folders(parent).filter((n) => !except.has(norm(n))).sort().map((n) => `${parent}${SEP}${n}`);
}

// ---------------------------------------------------------------- Jellyfin

const libraries = () => jfJson('/Library/VirtualFolders', { token: key });
const byName = (libs, name) => libs.find((l) => l.Name === name);

async function jellyfinReads(dir) {
  const r = await jfFetch('/Environment/ValidatePath', { method: 'POST', token: key, body: { Path: dir, IsFile: false, ValidateWritable: false }, timeoutMs: 20000 });
  return r.ok;
}

/** Item types and fetcher names of a library kind, from Jellyfin (only the kinds that work from the files alone need them). */
const availableByKind = new Map();
async function available(kind) {
  if (!isLocalOnly(kind)) return [];
  if (!availableByKind.has(kind)) {
    availableByKind.set(kind, (await jfJson(`/Libraries/AvailableOptions?libraryContentType=${encodeURIComponent(kind)}&isNewLibrary=false`, { token: key })).TypeOptions ?? []);
  }
  return availableByKind.get(kind);
}

/** How many audio items a library holds now (the guard of a library that shares its folders). */
async function audioCount(lib) {
  const q = new URLSearchParams({ parentId: lib.ItemId, recursive: 'true', includeItemTypes: 'Audio', limit: '0' });
  return (await jfJson(`/Items?${q}`, { token: key })).TotalRecordCount ?? 0;
}
const GUARD_FILE = path.join(OUT, 'jf-libraries-guard.json');
const readGuard = () => {
  try {
    return JSON.parse(fs.readFileSync(GUARD_FILE, 'utf8'));
  } catch {
    return {};
  }
};

function node(script, scriptArgs = [], { cwd = ROOT, quiet = false } = {}) {
  const r = spawnSync(process.execPath, [script, ...scriptArgs], { cwd, encoding: 'utf8', stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit', windowsHide: true });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}
/** One of the backend's command-line tools, as the owner runs them (with .env). */
function backendCli(name, cliArgs = [], quiet = true) {
  const r = spawnSync(process.execPath, [`--env-file-if-exists=${path.join(ROOT, '.env')}`, path.join('dist', 'cli', name), ...cliArgs], {
    cwd: path.join(ROOT, 'backend'), encoding: 'utf8', stdio: quiet ? ['ignore', 'pipe', 'pipe'] : 'inherit', windowsHide: true,
  });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

/** The portal's sections, from section.js --list. */
function sections() {
  const r = backendCli('section.js', ['--list']);
  if (r.code !== 0) stop('Sections', r.out.trim().split(/\r?\n/).pop());
  return r.out.split(/\r?\n/).map((l) => /^\s*(\d+)\s+(\S+)\s+(\S+)\s+(\d+) titles\s+(.+)$/.exec(l)).filter(Boolean)
    .map((m) => ({ id: Number(m[1]), status: m[2], kind: m[3], titles: Number(m[4]), name: m[5].trim() }));
}

// ---------------------------------------------------------------- steps

/** Step 0: the plan against the NAS and Jellyfin. Returns what has to be done; changes nothing. */
async function check(batch) {
  heading(`0. The plan, batch ${BATCH}: checks (nothing is changed)`);
  const libs = await libraries();
  info('Libraries now', libs.map((l) => `${l.Name} [${l.CollectionType ?? 'mixed'}]`).join(', ') || 'none');
  const todo = [];
  const planned = [];
  const guards = [];
  let ok = true;
  const bad = (name, detail) => {
    fail(name, detail);
    ok = false;
  };
  // Jellyfin as it is, before the plan is looked at: a twin anywhere stops every batch.
  for (const t of numberedTwins(libs)) {
    bad(`"${t.twin}"`, `named like "${t.original}" with a number after it${t.sameFolders ? ', on the same folders' : ''}: Jellyfin makes such a library when it is asked twice to create one. Remove it first: node deploy\\verify\\jf-twins.mjs`);
  }
  for (const t of sharedFolders(libs)) {
    bad(`"${t.a}" and "${t.b}"`, `two ${t.kind} libraries on the same folder (${t.folders.length} folder(s), first ${t.folders[0]}): they hold the same items. Remove one first: node deploy\\verify\\jf-twins.mjs`);
  }
  for (const lib of batch) {
    const label = `"${lib.name}" [${lib.type}]`;
    if (!HOLDS[lib.type]) {
      bad(label, `unknown kind ${lib.type}`);
      continue;
    }
    let paths;
    try {
      paths = lib.paths.flatMap(entryPaths);
    } catch (e) {
      bad(label, e.message);
      continue;
    }
    if (!paths.length) {
      bad(label, 'no folders');
      continue;
    }
    const shares = lib.shares ?? [];
    const unknown = shares.filter((n) => !byName(libs, n));
    if (unknown.length) {
      bad(label, `"shares" names a library that is not in Jellyfin: ${unknown.join(', ')}`);
      continue;
    }
    if (isLocalOnly(lib.type) && !(await available(lib.type)).length) {
      bad(label, `Jellyfin gave no item types for "${lib.type}" libraries: internet data and picture cutting could not be switched off`);
      continue;
    }
    const existing = byName(libs, lib.name);
    if (existing && (existing.CollectionType ?? 'mixed') !== lib.type) {
      bad(label, `a library with this name exists as ${existing.CollectionType ?? 'mixed'}: its kind cannot be changed`);
      continue;
    }
    const have = (existing?.Locations ?? []).map(samePath);
    const missing = [];
    let fine = true;
    for (const p of paths) {
      if (have.includes(samePath(p))) continue;
      // the folders of the libraries named in "shares" are allowed, and only the very same folder
      const clash = libs.flatMap((l) => (l.Locations ?? []).map((loc) => ({ lib: l.Name, loc }))).find((x) => related(p, x.loc) && !(shares.includes(x.lib) && samePath(p) === samePath(x.loc)));
      const twin = planned.find((x) => related(p, x.path));
      if (clash) bad(label, `${p} is the same as, inside or around ${clash.loc} of library "${clash.lib}"`);
      else if (twin) bad(label, `${p} is the same as, inside or around ${twin.path}, planned for "${twin.lib}"`);
      else if (lib.type === 'tvshows' && holdsSeasonsDirectly(folders(p))) {
        // every folder directly inside a series library's folder becomes a series
        const seasons = seasonNamedFolders(folders(p)).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
        bad(label, `${p} holds seasons directly (${seasons.slice(0, 3).join(', ')}${seasons.length > 3 ? ` ... ${seasons.length} in all` : ''}): each would become a series named like a season. On the NAS, make one folder named for the series inside it and move the season folders into that folder; then run this again`);
      } else if (!(await jellyfinReads(p))) bad(label, `Jellyfin cannot read ${p}`);
      else {
        missing.push(p);
        continue;
      }
      fine = false;
    }
    for (const p of paths) planned.push({ lib: lib.name, path: p });
    if (!fine) continue;
    if (!existing) {
      todo.push({ lib, create: paths });
      info(label, `to create, ${paths.length} folder(s):`);
    } else if (missing.length) {
      todo.push({ lib, add: missing });
      info(label, `already there; ${missing.length} folder(s) to add:`);
    } else pass(label, `already there with its ${paths.length} folder(s)`);
    for (const p of existing ? missing : paths) info('     +', p);
    if (shares.length) {
      // The numbers before the library exists are the ones to hold on to: a second run (after a
      // stop) must not take numbers already damaged as the start.
      const kept = readGuard()[lib.name] ?? null;
      const before = {};
      for (const n of shares) before[n] = kept?.[n] ?? (await audioCount(byName(libs, n)));
      guards.push({ lib: lib.name, before, fresh: !kept });
      warn(`${label} shares folders`, `with ${shares.map((n) => `"${n}" (${before[n]} audio${kept ? ', counted before the first run' : ''})`).join(', ')}: an experiment; if one of them loses audio after the scan the script stops before the catalogue sync`);
    }
  }
  if (!ok) stop('Plan', 'not applied: nothing was changed');
  pass('Plan', todo.length ? `${todo.length} library(ies) to create or extend` : 'everything is already in Jellyfin');
  return { todo, guards };
}

/** Writes the audio counts taken before a sharing library is created (once: never overwritten). */
function keepGuards(guards) {
  const fresh = guards.filter((g) => g.fresh);
  if (!fresh.length) return;
  const all = readGuard();
  for (const g of fresh) all[g.lib] = g.before;
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(GUARD_FILE, JSON.stringify(all, null, 2));
  info('Guard', `audio counts kept in ${GUARD_FILE}`);
}

/** After the scan: no library that shares its folders may have lost audio. */
async function checkGuards(guards) {
  if (!guards.length) return;
  heading('3b. The libraries that share their folders');
  const libs = await libraries();
  let lost = false;
  for (const g of guards) {
    for (const [name, before] of Object.entries(g.before)) {
      const l = byName(libs, name);
      const now = l ? await audioCount(l) : 0;
      if (now < before) {
        lost = true;
        fail(`"${name}" audio`, `${before} before "${g.lib}", ${now} now: ${before - now} lost`);
      } else pass(`"${name}" audio`, `${before} before "${g.lib}", ${now} now`);
    }
  }
  if (lost) {
    stop('Experiment', 'audio was lost. This script ran no catalogue sync, and the sync the portal runs every few minutes never removes titles, so subscribers still see what they had until the full sync of the night (04:00). Do NOT run sync.js. To undo before then: remove the new library in Jellyfin (Dashboard > Libraries; it only forgets the library, no file is touched), scan again, and run this command without --apply to count. Tell Claude first');
  }
}

/**
 * A change to the libraries. Jellyfin can take minutes over one (it did not answer in 30 s while
 * a scan was running, 2026-12-02), so it gets a long time; no answer at all returns null and the
 * caller looks at what Jellyfin shows instead of giving up.
 */
async function change(url, body) {
  try {
    return await jfFetch(url, { method: 'POST', token: key, body, timeoutMs: CHANGE_TIMEOUT_MS });
  } catch (e) {
    warn('Jellyfin was slow', `${e.message}: looking at what it shows now`);
    return null;
  }
}

/** Libraries are not changed while Jellyfin scans: it is slow to answer then, and a new library would wait for the next scan anyway. */
async function waitWhileScanning() {
  const t = await scanTask();
  if (!t || t.State === 'Idle') return;
  heading('0b. A library scan is running: waiting for it before changing the libraries');
  await waitForScan(null, Date.now() + SCAN_TIMEOUT_MS);
  pass('Library scan', 'the earlier one has finished');
}

async function create(todo) {
  heading('1. Libraries (created without a scan)');
  for (const t of todo) {
    let slow = false;
    if (t.create) {
      // looked for again at the last moment: a second request for a name that exists makes "<name>2"
      if (byName(await libraries(), t.lib.name)) stop(`"${t.lib.name}"`, 'appeared in Jellyfin since the checks above (another copy of this script, or the dashboard): nothing more was changed. Run this same command again: it goes on from what is there');
      const q = new URLSearchParams({ name: t.lib.name, collectionType: t.lib.type, refreshLibrary: 'false' });
      for (const p of t.create) q.append('paths', p);
      const r = await change(`/Library/VirtualFolders?${q}`, { LibraryOptions: optionsFor(t.lib.type, await available(t.lib.type)) });
      if (r && !r.ok) stop(`"${t.lib.name}" created`, `HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
      if (!r) slow = true;
    } else {
      for (const p of t.add) {
        const r = await change('/Library/VirtualFolders/Paths?refreshLibrary=false', { Name: t.lib.name, PathInfo: { Path: p } });
        if (r && !r.ok) stop(`"${t.lib.name}" folder added`, `${p}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
        if (!r) slow = true;
      }
    }
    const want = t.create ?? t.add;
    // Jellyfin goes on with a change after the answer was given up on: when one was slow, what
    // Jellyfin shows is asked again for a few minutes before saying it is not as planned.
    const until = Date.now() + (slow ? SLOW_CHANGE_WAIT_MS : 0);
    let now;
    let lost;
    for (;;) {
      now = byName(await libraries(), t.lib.name);
      lost = want.filter((p) => !(now?.Locations ?? []).map(samePath).includes(samePath(p)));
      if ((now && !lost.length) || Date.now() >= until) break;
      await sleep(POLL_MS);
    }
    if (!now || (now.CollectionType ?? 'mixed') !== t.lib.type || lost.length) stop(`"${t.lib.name}"`, `Jellyfin does not show it as planned (kind ${now?.CollectionType ?? 'none'}, missing ${lost.join(', ') || 'nothing'})${slow ? '. Jellyfin was slow to answer: run this same command again, it goes on from where things are' : ''}`);
    const twin = numberedTwins(await libraries()).find((x) => x.original === t.lib.name);
    if (twin) stop(`"${twin.twin}"`, `Jellyfin now also holds a library named like "${t.lib.name}" with a number after it: the request reached it twice. Do not scan. Remove the twin: node deploy\\verify\\jf-twins.mjs`);
    pass(`"${t.lib.name}" ${t.create ? 'created' : 'extended'}`, `${t.lib.type}, ${want.length} folder(s), no scan started`);
  }
  if (!todo.length) info('Libraries', 'nothing to create');
}

async function configure(batch) {
  heading('2. The portal options on every library (jf-configure.mjs)');
  const r = node(path.join(here, 'jf-configure.mjs'));
  if (r.code !== 0) stop('jf-configure.mjs', 'failed (above): no scan was started');
  const libs = await libraries();
  for (const lib of batch) {
    const o = byName(libs, lib.name)?.LibraryOptions ?? {};
    const wanted = optionsFor(lib.type, await available(lib.type), o);
    const wrong = optionsDiff(lib.type, o, wanted);
    if (wrong.length) stop(`Options "${lib.name}"`, `not as wanted: ${wrong.join(', ')}; no scan was started`);
    pass(`Options "${lib.name}"`, `nothing written to the NAS, no folder watching, no trickplay or chapter images; ${describeSources(lib.type, wanted)}`);
  }
}

const scanTask = async () => (await jfJson('/ScheduledTasks', { token: key })).find((t) => t.Key === 'RefreshLibrary');

/**
 * Waits until the scan task is idle. since: only a run that ended after this time counts as ours.
 * A scan of hours meets a Jellyfin that does not answer for a moment, or that was restarted: a
 * silence shorter than SILENCE_MS is waited out, and our own scan, found idle without having
 * ended (Jellyfin restarted and forgot it), is started again, a few times at most.
 */
async function waitForScan(since, deadline) {
  let shown = -1;
  let last = Date.now();
  let silentSince = null;
  let idleSince = null;
  let restarts = 0;
  for (;;) {
    if (Date.now() > deadline) stop('Library scan', `still running after ${Math.round(SCAN_TIMEOUT_MS / 60000)} minutes. It goes on in Jellyfin; run this same command again later and it will wait for it, then go on`);
    let t;
    try {
      t = await scanTask();
    } catch (e) {
      const first = silentSince === null;
      silentSince ??= Date.now();
      if (Date.now() - silentSince >= SILENCE_MS) stop('Library scan', `Jellyfin has not answered for ${Math.round(SILENCE_MS / 60000)} minutes (${e.message}). Start Jellyfin, then run this same command again: it goes on from where things are`);
      if (first || Date.now() - last >= 60_000) {
        warn('  Jellyfin does not answer', `${e.message}: waiting`);
        last = Date.now();
      }
      await sleep(POLL_MS);
      continue;
    }
    if (silentSince !== null) info('  Jellyfin answers again', `after ${Math.round((Date.now() - silentSince) / 1000)} s`);
    silentSince = null;
    if (!t) stop('Library scan', 'Jellyfin has no "RefreshLibrary" task');
    const ended = Date.parse(t.LastExecutionResult?.EndTimeUtc ?? '') || 0;
    if (t.State === 'Idle' && (since === null || ended >= since)) return t.LastExecutionResult ?? null;
    if (t.State === 'Idle') {
      // ours, and it is neither running nor ended
      idleSince ??= Date.now();
      if (Date.now() - idleSince >= IDLE_RESTART_MS) {
        if (restarts >= 3) stop('Library scan', 'it stopped without finishing, three times: look at the Jellyfin log, then run this same command again');
        restarts++;
        const r = await jfFetch('/Library/Refresh', { method: 'POST', token: key }).catch(() => null);
        warn('  scan', `not running and not finished (was Jellyfin restarted?): ${r?.ok ? 'started again' : 'could not be started again yet'} (${restarts} of 3)`);
        idleSince = null;
      }
    } else idleSince = null;
    const pct = Math.floor(t.CurrentProgressPercentage ?? 0);
    // a line when the number moves, and one every ten minutes while it does not
    if (t.State !== 'Idle' && (pct !== shown || Date.now() - last >= QUIET_LINE_MS)) {
      info('  scanning', `${pct}%`);
      shown = pct;
      last = Date.now();
    }
    await sleep(POLL_MS);
  }
}

async function scan(batch) {
  heading('3. Library scan');
  const deadline = Date.now() + SCAN_TIMEOUT_MS;
  const first = await scanTask();
  if (!first) stop('Library scan', 'Jellyfin has no "RefreshLibrary" task');
  if (first.State !== 'Idle') {
    info('Library scan', 'one is already running: waiting for it first');
    await waitForScan(null, deadline);
  }
  const t0 = Date.now() - 2000;
  const r = await jfFetch('/Library/Refresh', { method: 'POST', token: key });
  if (!r.ok) stop('Library scan', `could not start: HTTP ${r.status}`);
  info('Library scan', 'started; the first scan of a new folder reads every file once');
  const res = await waitForScan(t0, deadline);
  if (res?.Status !== 'Completed') stop('Library scan', `ended as ${res?.Status ?? 'unknown'}${res?.ErrorMessage ? `: ${res.ErrorMessage}` : ''}`);
  pass('Library scan', `completed in ${Math.round((Date.now() - t0) / 1000)} s`);
  const libs = await libraries();
  for (const lib of batch) {
    const id = byName(libs, lib.name)?.ItemId;
    const counts = [];
    try {
      for (const type of HOLDS[lib.type]) {
        const q = new URLSearchParams({ parentId: id, recursive: 'true', includeItemTypes: type, limit: '0' });
        counts.push([type, (await jfJson(`/Items?${q}`, { token: key })).TotalRecordCount ?? 0]);
      }
    } catch (e) {
      warn(`"${lib.name}" in Jellyfin`, `could not be counted (${e.message}); the catalogue sync below counts it`);
      continue;
    }
    const text = counts.map(([t, n]) => `${n} ${t}`).join(', ');
    if (counts[0][1] === 0) fail(`"${lib.name}" in Jellyfin`, `${text}: the scan found nothing to play there`);
    else pass(`"${lib.name}" in Jellyfin`, text);
  }
  if (flag('no-file-count')) return info('Files on the NAS', 'not counted, as asked (--no-file-count)');
  heading('3a. The files on the NAS against what Jellyfin read (full-audit.mjs, reads only)');
  for (const lib of batch) compareFiles(lib);
}

/**
 * One item in a library is not a library that was read (gap b1 of audit-review.md): the full audit
 * counts the library's files on the NAS and in Jellyfin by path. Its two reports for this library
 * stay in logs\verify\batch-<n>\<library>\.
 */
function compareFiles(lib) {
  const dir = path.join(OUT, `batch-${BATCH}`, lib.name);
  const pass_ = ['--no-server', `--library=${lib.name}`, `--out=${dir}`];
  if (opt('nas-root')) pass_.push(`--nas-root=${opt('nas-root')}`);
  if (opt('plan')) pass_.push(`--plan=${opt('plan')}`);
  info(`"${lib.name}"`, 'counting its files on the NAS (minutes on a large share)');
  const r = node(path.join(here, 'full-audit.mjs'), pass_, { quiet: true });
  let match = null;
  try {
    match = JSON.parse(fs.readFileSync(path.join(dir, 'full-audit.json'), 'utf8')).libraries.find((l) => l.name === lib.name)?.match ?? null;
  } catch {
    // said below
  }
  if (!match) return warn(`"${lib.name}" files`, `could not be counted (full-audit.mjs ended with ${r.code}: ${r.out.trim().split(/\r?\n/).pop() ?? ''}). Count them by hand: node deploy\\verify\\full-audit.mjs --library="${lib.name}"`);
  const v = readVerdict(match.nas, match.inJellyfin);
  const where = `details in ${path.join(dir, 'full-audit.md')}`;
  if (v.level === 'fail') fail(`"${lib.name}" files`, `${v.text}. The library was not read: ${where}`);
  else if (v.level === 'warn') warn(`"${lib.name}" files`, `${v.text}; ${where}`);
  else pass(`"${lib.name}" files`, v.text);
  // the folders the plan names one by one (not "each"), each with its own count: what a batch that
  // adds one folder to a large library is run for
  for (const entry of lib.paths.filter((p) => typeof p === 'string')) {
    let c;
    try {
      c = filesUnder(match.folders, resolve(entry));
    } catch {
      continue; // said by the checks above
    }
    const { nas, read } = c;
    const text = `${read} of ${nas} files read, in ${c.folders} folder(s)`;
    if (nas > 0 && read === nas) pass(`  ${entry}`, text);
    else warn(`  ${entry}`, nas ? text : 'no file of its kind found there');
  }
}

async function sync() {
  heading('4. Catalogue sync (backend\\dist\\cli\\sync.js)');
  for (let attempt = 1; ; attempt++) {
    const r = backendCli('sync.js');
    const lines = r.out.trim().split(/\r?\n/);
    const result = lines.findLast((l) => l.startsWith('RESULT sync:')) ?? lines.pop() ?? '';
    if (r.code === 0) return pass('Catalogue sync', result.replace('RESULT sync: ', ''));
    if (/is still running/.test(r.out) && attempt < 10) {
      info('Catalogue sync', 'the service is syncing right now: trying again in 30 s');
      await sleep(30_000);
      continue;
    }
    stop('Catalogue sync', result);
  }
}

function activate(batch) {
  heading('4. Sections');
  let list = sections();
  // One section failing does not keep the others from being activated.
  for (const lib of batch) {
    const s = list.find((x) => x.name === lib.name);
    if (!s) {
      fail(`Section "${lib.name}"`, 'not in the catalogue: does the portal account (sa7-portal) see this library?');
      continue;
    }
    if (s.kind !== KINDS[lib.type]) warn(`Section "${lib.name}"`, `kind ${s.kind}, expected ${KINDS[lib.type]}`);
    if (s.titles === 0) {
      fail(`Section "${lib.name}"`, 'no titles in the catalogue: not activated');
      continue;
    }
    if (s.status !== 'active') {
      const r = backendCli('section.js', ['--activate', String(s.id)]);
      if (r.code !== 0) {
        fail(`Section "${lib.name}"`, r.out.trim().split(/\r?\n/).pop());
        continue;
      }
      list = sections();
    }
    const now = list.find((x) => x.id === s.id);
    if (now?.status === 'active') pass(`Section "${lib.name}"`, `#${now.id}, ${now.kind}, ${now.titles} titles, active`);
    else fail(`Section "${lib.name}"`, `status ${now?.status}`);
  }
  info('All sections', list.map((x) => `#${x.id} ${x.name} (${x.status}, ${x.titles})`).join('; '));
}

function verify() {
  heading('5. verify-us1.ps1');
  if (process.platform !== 'win32') return info('verify-us1.ps1', 'not run (not Windows)');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(here, 'verify-us1.ps1')], { cwd: ROOT, stdio: 'inherit', windowsHide: true });
  if (r.status === 0) pass('verify-us1.ps1', `passed; details above and in ${path.join(ROOT, 'logs', 'verify-us1.txt')}`);
  else fail('verify-us1.ps1', `failed (exit ${r.status}); details above and in ${path.join(ROOT, 'logs', 'verify-us1.txt')}`);
}

// ---------------------------------------------------------------- one copy at a time

const LOCK_FILE = path.join(OUT, 'jf-libraries.lock');
const alive = (pid) => {
  try {
    process.kill(pid, 0); // asks only whether the process is there
    return true;
  } catch (e) {
    return e.code === 'EPERM'; // there, and not ours to signal
  }
};
/**
 * Two copies changing the libraries at once is how batch 7 made each library twice. The file is
 * made in one step that fails if it exists; one left by a copy that is gone is taken over.
 */
function takeLock() {
  fs.mkdirSync(OUT, { recursive: true });
  const mine = JSON.stringify({ pid: process.pid, since: new Date().toISOString(), batch: BATCH });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      fs.writeFileSync(LOCK_FILE, mine, { flag: 'wx' });
      process.on('exit', () => {
        try {
          if (lockHolder(fs.readFileSync(LOCK_FILE, 'utf8'), (pid) => pid === process.pid).free === false) fs.unlinkSync(LOCK_FILE);
        } catch {
          // already gone
        }
      });
      for (const sig of ['SIGINT', 'SIGTERM', 'SIGBREAK']) process.on(sig, () => process.exit(130));
      return;
    } catch (e) {
      if (e.code !== 'EEXIST') stop('One copy at a time', `the lock file could not be written (${LOCK_FILE}): ${e.message}`);
    }
    let text = null;
    try {
      text = fs.readFileSync(LOCK_FILE, 'utf8');
    } catch {
      continue; // removed in between: try again
    }
    const held = lockHolder(text, alive);
    if (!held.free) stop('One copy at a time', `another copy of this script is changing the libraries (process ${held.pid}, since ${held.since ?? 'an unknown time'}). Wait for it to end. Nothing was changed by this one`);
    warn('One copy at a time', 'a lock file was left by a copy that is no longer running: taken over');
    fs.rmSync(LOCK_FILE, { force: true });
  }
  stop('One copy at a time', `the lock file could not be taken (${LOCK_FILE})`);
}

// ----------------------------------------------------------------

async function main() {
  const batch = plan.batches?.[BATCH ?? ''];
  if (!batch) stop('Batch', `--batch=<${Object.keys(plan.batches ?? {}).join('|')}> is needed`);
  if (!key) stop('Jellyfin', 'JELLYFIN_ADMIN_API_KEY not in .env');
  if (APPLY) takeLock();
  const { todo, guards } = await check(batch);
  if (!APPLY) return info('Dry run', 'nothing was changed. To do it: the same command with --apply');
  keepGuards(guards);
  const done = (step) => STOP_AFTER === step && (info('Stopped', `after "${step}", as asked (--stop-after)`), true);
  if (todo.length) await waitWhileScanning();
  await create(todo);
  if (done('create')) return;
  await configure(batch);
  if (done('configure')) return;
  await scan(batch);
  await checkGuards(guards);
  if (done('scan')) return;
  await sync();
  if (done('sync')) return;
  activate(batch);
  if (!flag('no-verify')) verify();
}

await main().catch((e) => {
  if (!(e instanceof Stop)) fail('Unexpected error', e.stack ?? e.message);
});
process.exit(finish('jf-libraries', { batch: BATCH, apply: APPLY }, OUT) ? 0 : 1);
