// T058 — a read-only survey of the NAS, for the plan of Jellyfin libraries (portal sections).
//   node deploy\verify\nas-survey.mjs [--under=<folder>[;<folder>...]] [--budget=<seconds>]
//
// It only lists folders and asks Jellyfin two read-only questions. Nothing is created, changed or
// deleted, on the NAS or in Jellyfin, and no file is opened.
//
//   1. Jellyfin: the libraries it has now, their kind and folders (GET /Library/VirtualFolders).
//   2. The NAS shares: "net view" plus sa7-01 .. sa7-08, and whether Jellyfin itself can read each
//      (POST /Environment/ValidatePath, which only checks that the folder exists for Jellyfin).
//   3. Two levels of folders under each share (system and temporary folders left out). For each
//      folder: how many folders and files it holds, and a small sample below it (a few folders, a
//      few levels): video and audio files, files per folder, signs of seasons and episodes. From
//      that, a suggested Jellyfin kind (movies, tvshows, music), to be decided in the plan.
//      Folders already in a Jellyfin library are marked and not looked into.
//      A folder holding more than 40 folders is taken as one library and not listed one by one.
//   --under: look under these folders instead of the shares (to go one level deeper somewhere).
//   --budget: seconds for the samples (default 480); after that folders are listed without one.
//
// Results also in C:\Sa7Portal\logs\verify\nas-survey.txt and .json.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { NAS_HOST, ROOT, fail, finish, heading, info, jfFetch, jfJson, pass, readEnv, warn } from './lib/common.mjs';

const opt = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const env = readEnv();
const HOST = env.NAS_HOST || NAS_HOST;
const OUT = path.join(ROOT, 'logs', 'verify');
const deadline = Date.now() + Number(opt('budget') ?? 480) * 1000;
const UNDER = opt('under')?.split(';').map((s) => s.trim()).filter(Boolean) ?? null;

/** System and temporary folders of the NAS and of Windows: never part of a library. */
const SKIP = /^(\.|@|\$|#recycle|lost\+found$|System Volume Information$|Thumbs\.db$|desktop\.ini$|Network Recycle Bin)/i;
const VIDEO = new Set(['mkv', 'mp4', 'avi', 'rmvb', 'rm', 'wmv', 'flv', 'mov', 'mpg', 'mpeg', 'm4v', 'ts', 'm2ts', 'vob', '3gp', 'webm', 'divx', 'asf', 'dat', 'ogm']);
const AUDIO = new Set(['mp3', 'wma', 'm4a', 'aac', 'flac', 'wav', 'ogg', 'opus', 'amr', 'ra', 'ape', 'wv', 'mp2', 'mka']);
const SEASON_DIR = /(^|[\s._-])(season|s)\s?\d{1,2}\b|الموسم|موسم|الجزء/i;
const EPISODE_FILE = /s\d{1,2}[\s._-]?e\d{1,3}|الحلق[ةه]|حلق[ةه]|(^|[\s._-])ep?\.?\s?\d{1,3}\b/i;
const NAME_HINT = [
  [/مسلسل|series|حلقات/i, 'tvshows'],
  [/شيل|اناشيد|أناشيد|نشيد|قصائد|قصيد|زوامل|زامل|اغاني|أغاني|صوتيات|قرآن|قران|تلاو|mp3|music|audio/i, 'music'],
  [/[اأ]فلام|فلم|فيلم|movies?|films?/i, 'movies'],
];

const MANY = 40;
const MAX_DIRS = 12;
const PER_LEVEL = 6;
const MAX_DEPTH = 3;

function list(dir) {
  try {
    const all = fs.readdirSync(dir, { withFileTypes: true });
    return { entries: all.filter((e) => !SKIP.test(e.name)), skipped: all.filter((e) => SKIP.test(e.name)).map((e) => e.name) };
  } catch (e) {
    return { error: e.code || e.message };
  }
}

/** n names spread evenly over the list (not just the first ones). */
function spread(names, n) {
  if (names.length <= n) return names;
  return Array.from({ length: n }, (_, i) => names[Math.floor((i * names.length) / n)]);
}

/** A small look below a folder: at most MAX_DIRS folders, MAX_DEPTH levels down. */
function sample(dir, first) {
  const s = { video: 0, audio: 0, other: 0, read: 0, seasonDirs: 0, episodeFiles: 0, videoFolders: 0, exts: {}, more: false };
  const queue = [{ dir, entries: first, depth: 0 }];
  while (queue.length && s.read < MAX_DIRS && Date.now() < deadline) {
    const cur = queue.shift();
    const entries = cur.entries ?? list(cur.dir).entries;
    if (!entries) continue;
    s.read++;
    let videos = 0;
    const subs = [];
    for (const e of entries.slice(0, 5000)) {
      if (e.isDirectory()) {
        subs.push(e.name);
        if (SEASON_DIR.test(e.name)) s.seasonDirs++;
        continue;
      }
      const ext = path.extname(e.name).slice(1).toLowerCase();
      if (VIDEO.has(ext)) {
        videos++;
        if (EPISODE_FILE.test(e.name)) s.episodeFiles++;
      } else if (AUDIO.has(ext)) s.audio++;
      else s.other++;
      if (VIDEO.has(ext) || AUDIO.has(ext)) s.exts[ext] = (s.exts[ext] ?? 0) + 1;
    }
    s.video += videos;
    if (videos) s.videoFolders++;
    if (cur.depth < MAX_DEPTH) for (const name of spread(subs, PER_LEVEL)) queue.push({ dir: path.join(cur.dir, name), depth: cur.depth + 1 });
  }
  s.more = queue.length > 0;
  return s;
}

function guess(name, s) {
  const byName = NAME_HINT.find(([re]) => re.test(name))?.[1] ?? null;
  let bySample = null;
  if (s) {
    const perFolder = s.videoFolders ? s.video / s.videoFolders : 0;
    if (s.audio >= 3 && s.audio > s.video * 2) bySample = 'music';
    else if (s.video && (s.seasonDirs > 0 || s.episodeFiles >= Math.max(3, s.video / 3) || perFolder >= 5)) bySample = 'tvshows';
    else if (s.video) bySample = 'movies';
    else if (s.audio) bySample = 'music';
  }
  return { byName, bySample };
}

const norm = (p) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
function relation(dir, libs) {
  const d = norm(dir);
  for (const l of libs) {
    for (const loc of l.Locations ?? []) {
      const x = norm(loc);
      if (d === x) return { kind: 'same', lib: l.Name };
      if (d.startsWith(x + '\\')) return { kind: 'inside', lib: l.Name };
      if (x.startsWith(d + '\\')) return { kind: 'contains', lib: l.Name };
    }
  }
  return null;
}

function netView(host) {
  try {
    const out = execFileSync('net', ['view', `\\\\${host}`, '/all'], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
    const names = [];
    for (const line of out.split(/\r?\n/)) {
      const m = /^(.+?)\s{2,}Disk\b/.exec(line);
      if (m) names.push(m[1].trim());
    }
    return { names };
  } catch (e) {
    return { names: [], error: (e.stderr || e.message || '').toString().split(/\r?\n/).find((l) => l.trim()) ?? 'failed' };
  }
}

const tree = [];

function describe(level, dir, name, libs) {
  const rel = relation(dir, libs);
  const node = { level, path: dir, name, relation: rel };
  tree.push(node);
  const pad = '  '.repeat(level);
  if (rel && rel.kind !== 'contains') {
    node.inJellyfin = true;
    info(`${pad}${name}`, `ALREADY IN JELLYFIN (${rel.kind === 'same' ? 'the folder of' : 'inside'} library "${rel.lib}") - not looked into`);
    return null;
  }
  const l = list(dir);
  if (l.error) {
    node.error = l.error;
    warn(`${pad}${name}`, `cannot be read (${l.error})`);
    return null;
  }
  const dirs = l.entries.filter((e) => e.isDirectory()).map((e) => e.name);
  const files = l.entries.length - dirs.length;
  node.folders = dirs.length;
  node.files = files;
  let text = `${dirs.length} folders, ${files} files`;
  if (Date.now() < deadline) {
    const s = sample(dir, l.entries);
    const g = guess(name, s);
    Object.assign(node, { sample: s, guess: g });
    const exts = Object.entries(s.exts).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([k, v]) => `${k} ${v}`).join(', ');
    text += ` | sample of ${s.read} folder(s)${s.more ? ' (more below)' : ''}: video ${s.video}, audio ${s.audio}${exts ? ` (${exts})` : ''}`;
    if (s.video) text += `, ${(s.video / s.videoFolders).toFixed(1)} videos per folder, season folders ${s.seasonDirs}, episode-like names ${s.episodeFiles}`;
    text += ` | looks like: ${g.bySample ?? 'nothing to play'}${g.byName && g.byName !== g.bySample ? ` (the name says ${g.byName})` : ''}`;
  } else text += ' | not sampled (time budget used up: run again with --under for this folder)';
  if (rel) text += ` | CONTAINS the folder of library "${rel.lib}"`;
  info(`${pad}${name}`, text);
  const fileNames = l.entries.filter((e) => !e.isDirectory()).map((e) => e.name);
  if (dirs.length) info(`${pad}   folders e.g.`, spread(dirs, 5).join(' | ').slice(0, 300));
  if (fileNames.length) info(`${pad}   files e.g.`, spread(fileNames, 3).join(' | ').slice(0, 300));
  if (l.skipped.length) info(`${pad}   left out`, l.skipped.join(', ').slice(0, 200));
  return dirs;
}

async function main() {
  heading('Jellyfin libraries now');
  const key = env.JELLYFIN_ADMIN_API_KEY;
  let libs = [];
  if (!key) warn('Jellyfin', 'JELLYFIN_ADMIN_API_KEY not in .env: the libraries cannot be listed');
  else {
    try {
      libs = await jfJson('/Library/VirtualFolders', { token: key });
      if (!libs.length) info('Libraries', 'none');
      for (const l of libs) info(`Library "${l.Name}"`, `[${l.CollectionType ?? 'mixed'}] ${(l.Locations ?? []).join(' | ')}`);
    } catch (e) {
      fail('Jellyfin', e.message);
    }
  }
  const jellyfinReads = async (dir) => {
    if (!key) return null;
    try {
      const r = await jfFetch('/Environment/ValidatePath', { method: 'POST', token: key, body: { Path: dir, IsFile: false, ValidateWritable: false }, timeoutMs: 20000 });
      return r.ok;
    } catch {
      return null;
    }
  };

  let roots;
  if (UNDER) roots = UNDER.map((p) => ({ name: p, dir: p }));
  else {
    heading(`Shares on \\\\${HOST}`);
    const nv = netView(HOST);
    if (nv.error) info('net view', `no list (${nv.error}): trying the known names`);
    else info('net view', nv.names.join(', ') || 'no disk shares listed');
    const names = [...new Set([...nv.names, ...Array.from({ length: 8 }, (_, i) => `sa7-0${i + 1}`)])].filter((n) => !n.endsWith('$'));
    roots = names.map((n) => ({ name: n, dir: `\\\\${HOST}\\${n}` }));
  }

  for (const r of roots) {
    heading(r.dir);
    const top = describe(0, r.dir, r.dir, libs);
    if (!top) continue;
    const jf = await jellyfinReads(r.dir);
    if (jf === true) pass('Jellyfin reads it', r.dir);
    else if (jf === false) warn('Jellyfin reads it', `NO: Jellyfin does not see ${r.dir} (its account's access to this share)`);
    for (const a of top.slice(0, MANY * 2)) {
      const second = describe(1, path.join(r.dir, a), a, libs);
      if (!second) continue;
      // A folder with very many folders is one library (a folder per film or per series), not a
      // group of libraries: its count and sample say enough.
      if (second.length > MANY) info(`     ${a}`, `${second.length} folders: not listed one by one (to look inside: --under="${path.join(r.dir, a)}")`);
      else for (const b of second) describe(2, path.join(r.dir, a, b), b, libs);
    }
    if (top.length > MANY * 2) info('  more folders', `${top.length - MANY * 2} not listed (to look inside: --under="${r.dir}")`);
  }
  if (Date.now() >= deadline) warn('Time budget', 'used up: the last folders were listed without a sample');
}

await main().catch((e) => fail('Unexpected error', e.stack ?? e.message));
process.exit(finish('nas-survey', { host: HOST, tree }, OUT) ? 0 : 1);
