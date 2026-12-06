// The logic of deploy/verify/full-audit.mjs, without any disk or network access (tested in
// backend/tests/unit/full-audit.test.ts): what a file is by its name, how the three sides (NAS,
// Jellyfin, the portal's database) are matched file by file, which folders no library holds, which
// libraries overlap, why a file may have been left out, and the Arabic report.
//
// The three sides are matched by FILE PATH, never by counting Jellyfin's items: Jellyfin merges the
// numbered files of a season folder into one "episode" with many versions (T058c), so its episode
// count says little about how many files it read.

// ------------------------------------------------------------------ what a file is
// Jellyfin's own lists (Emby.Naming/Common/NamingOptions.cs, master, read 2026-12-04).
export const VIDEO_EXT = new Set(('001 3g2 3gp amv asf asx avi bin bivx divx dv dvr-ms f4v fli flv ifo img iso m2t m2ts m2v m4v mkv mk3d mov mp4 mpe mpeg mpg mts mxf ' +
  'nrg nsv nuv ogm ogv pva qt rec rm rmvb strm svq3 tp ts ty viv vob vp3 webm wmv wtv xvid').split(' '));
export const AUDIO_EXT = new Set(('669 3gp aa aac aax ac3 act adp adplug adx afc amf aif aifc aiff alac amr ape ast au awb cda cue dmf dsf dsm dsp dts dvf eac3 ec3 far flac ' +
  'gdm gsm gym hps imf it m15 m4a m4b mac med mka mmf mod mogg mp2 mp3 mpa mpc mpp mp+ msv nmf nsf nsv oga ogg okt opus pls ra rf64 rm s3m sfx shn sid stm strm ult uni vox wav wma wv xm xsp ymf').split(' '));
// Disc pieces and stubs are in Jellyfin's video list but are not films a phone can play.
const NOT_REALLY_MEDIA = new Set(['001', 'bin', 'ifo', 'img', 'iso', 'nrg', 'cue', 'cda', 'pls', 'it', 'mac', 'med', 'mod', 'sid', 'uni', 'au', 'act', 'aa', 'sfx', 'dsp', 'stm']);
/** Media a player may open but Jellyfin's lists do not hold: it never reads them. */
export const UNSUPPORTED_EXT = new Set('dat m4r mid midi swf 264 h264 h265 hevc mpv m1v mp4v m4p 3ga caf ram f4a f4b ogx tod trp evo dav vcd mjpeg mjpg rmv wmx wax amv2 mpga'.split(' '));
/** A download that never finished. */
export const INCOMPLETE_EXT = new Set('part crdownload !qb download filepart aria2 td tmp partial'.split(' '));

export function extOf(name) {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

/** 'video' | 'audio' | 'both' (Jellyfin reads it either way) | 'unsupported' | 'incomplete' | null (not media). */
export function fileKind(name) {
  const e = extOf(name);
  if (!e) return null;
  if (INCOMPLETE_EXT.has(e)) return 'incomplete';
  if (UNSUPPORTED_EXT.has(e)) return 'unsupported';
  if (NOT_REALLY_MEDIA.has(e)) return null;
  const v = VIDEO_EXT.has(e);
  const a = AUDIO_EXT.has(e);
  return v && a ? 'both' : v ? 'video' : a ? 'audio' : null;
}

/** What a library of this Jellyfin kind plays: 'video', 'audio' or 'any' (a library without a kind). */
export function wantedKind(collectionType) {
  switch ((collectionType ?? '').toLowerCase()) {
    case 'music':
      return 'audio';
    case 'movies':
    case 'tvshows':
    case 'homevideos':
    case 'musicvideos':
      return 'video';
    default:
      return 'any';
  }
}
export const fits = (kind, wanted) => kind === 'both' || (wanted === 'any' ? kind === 'video' || kind === 'audio' : kind === wanted);

/** Folders never part of a library (the NAS's and Windows' own); the scan does not enter them. */
export const SKIP_DIR = /^(\.|@|\$|#recycle|lost\+found$|System Volume Information$|Network Recycle Bin)/i;

// ------------------------------------------------------------------ paths
const MARKS = new RegExp(`[${String.fromCharCode(0x0640, 0x200b, 0x200c, 0x200d, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066, 0x2067, 0x2068, 0x2069, 0xfeff)}]`, 'g');
/** Folder names as people read them (the plan's rule): tatweel, direction marks, case and extra spaces do not count. */
export const readName = (s) => s.normalize('NFC').replace(MARKS, '').replace(/\s+/g, ' ').trim().toLowerCase();

const slashes = (p) => p.replace(/[\\/]+/g, '/').replace(/\/+$/, '');

/**
 * One key for the same file however a side spells it: "\\host\share\a\b.mp4", "//host/share/a/b.mp4"
 * and "<nasRoot>/share/a/b.mp4" all become "share/a/b.mp4" (lower case, NFC). The host is dropped:
 * one NAS, sometimes written by name and sometimes by address. A local path keeps its drive.
 */
export function makeKeyer(nasRoot) {
  const root = slashes(nasRoot.normalize('NFC')).toLowerCase();
  const hosts = new Set();
  const key = (p) => {
    if (!p) return null;
    const raw = p.normalize('NFC');
    const unc = /^[\\/]{2}[^\\/]/.test(raw);
    const s = slashes(raw);
    const low = s.toLowerCase();
    if (root && (low === root || low.startsWith(`${root}/`))) return low.slice(root.length + 1);
    if (unc) {
      const m = /^\/([^/]+)\/?(.*)$/.exec(low);
      if (m) {
        hosts.add(m[1]);
        return m[2];
      }
    }
    return `local:${low}`;
  };
  return { key, hosts };
}
export const shareOf = (key) => (key.startsWith('local:') ? key : key.split('/')[0]);
export const parentKey = (key) => (key.includes('/') ? key.slice(0, key.lastIndexOf('/')) : null);
export const isUnder = (key, folder) => key === folder || key.startsWith(`${folder}/`);

// ------------------------------------------------------------------ the NAS as a tree
export class NasTree {
  /** sep: what joins a folder and a file when a path is shown ("\\" on the real NAS). */
  constructor(sep = '/') {
    /** { key, path, name, parent, depth, files: [{ name, kind }], error, children: [], t: totals } */
    this.dirs = [];
    this.byKey = new Map();
    this.sep = sep;
  }

  addDir(key, displayPath, parent) {
    const p = parent === null ? null : this.dirs[parent];
    const d = { key, path: displayPath, name: displayPath.split(/[\\/]/).pop() ?? displayPath, parent, depth: p ? p.depth + 1 : 0, files: [], error: null, children: [], t: null };
    const i = this.dirs.push(d) - 1;
    this.byKey.set(key, i);
    if (p) p.children.push(i);
    return i;
  }

  addFile(dir, name, kind) {
    this.dirs[dir].files.push({ name, kind });
  }

  /** Totals of every folder with everything below it: video, audio, both, unsupported, incomplete, folders, unread. */
  finalize() {
    for (let i = this.dirs.length - 1; i >= 0; i--) {
      const d = this.dirs[i];
      const t = { video: 0, audio: 0, both: 0, unsupported: 0, incomplete: 0, dirs: 0, unread: d.error ? 1 : 0 };
      for (const f of d.files) t[f.kind]++;
      for (const c of d.children) {
        const ct = this.dirs[c].t;
        for (const k of Object.keys(t)) t[k] += ct[k];
        t.dirs++;
      }
      d.t = t;
    }
  }

  /** Every folder at and below i, parents first. */
  *below(i) {
    const stack = [i];
    while (stack.length) {
      const x = stack.pop();
      yield x;
      const c = this.dirs[x].children;
      for (let k = c.length - 1; k >= 0; k--) stack.push(c[k]);
    }
  }

  /** Media files at and below a folder key: [{ key, dir, name, kind }]. */
  filesUnder(folderKey) {
    const i = this.byKey.get(folderKey);
    const out = [];
    if (i === undefined) return out;
    for (const x of this.below(i)) {
      const d = this.dirs[x];
      for (const f of d.files) out.push({ key: `${d.key}/${f.name.normalize('NFC').toLowerCase()}`, dir: x, name: f.name, kind: f.kind });
    }
    return out;
  }
}
export const playable = (t) => t.video + t.audio + t.both;

// ------------------------------------------------------------------ seasons, shapes, names Jellyfin ignores
const AR_MAP = { 'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ة': 'ه', 'ى': 'ي' };
const arPlain = (s) =>
  readName(s)
    .replace(/[أإآةى]/g, (c) => AR_MAP[c])
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
const AR_ORDINAL = '(?:ال)?(?:اول|ثاني|ثالث|رابع|خامس|سادس|سابع|ثامن|تاسع|عاشر)';
// as backend jellyfin/episodes.ts reads a folder since decision غ (2026-12-04): the mark anywhere in the name
const PORTAL_AR_SEASON = new RegExp(`(?:^| )(?:ال)?(?:موسم|جزء)(?: رقم)? ?(?:\\d{1,2}|${AR_ORDINAL})(?= |$)|(?:^| )ج ?\\d{1,2}$`);
const SEASON_WORDS = /season|saison|staffel|temporada|sezon|series|part|موسم|جزء|سيزون|اجزاء|مواسم/;

/**
 * A folder inside a series, as each side reads it:
 *   jellyfin  Jellyfin takes it as a season (Emby.Naming SeasonPathParser: "Season 2", "S2", "2", "Specials")
 *   portal    the portal's episode splitter knows what it is (backend jellyfin/episodes.ts, decision غ:
 *             "Lucifer S01", "Season 2", "الموسم الثاني", "الجزء 2", a number alone); otherwise it
 *             is shown as a group named by the folder
 *   looks     a reader would call it a season or a part ("الجزء الثاني", "الموسم الأول مدبلج", "Part 2")
 */
export function seasonFolder(name) {
  const t = name.trim();
  const clean = t.replace(/[ ._\-[\]]/g, '');
  const jellyfin =
    /^(season|saison|staffel|series|temporada|sezon|serie)\d+/i.test(clean) || /^\d+(st|nd|rd|th)?(season|saison|staffel)/i.test(clean) ||
    /^s\d{1,4}$/i.test(clean) || /^\d{1,4}$/.test(clean) || /^(specials|extras)$/i.test(clean);
  const plain = arPlain(t);
  // (a number alone is a season or one episode's folder there, never left to season 1; the series' own name and a number is not known here)
  const portal = /(?:^|[^a-z0-9])(?:s|se|season)[\s._-]*\d{1,2}(?![0-9])/i.test(t) || /^\d{1,4}$/.test(t) || PORTAL_AR_SEASON.test(plain);
  return { jellyfin, portal, looks: jellyfin || portal || SEASON_WORDS.test(plain) || /^(ج|م|s)\s?\d{1,2}$/.test(plain) };
}

const BARE_NUMBER = /^\d{1,4}(?:\s*[+&-]\s*\d{1,4})?(?:[\s.-]+(?:hd|sd|fhd|uhd|4k|\d{3,4}p))*$/i;
const baseName = (file) => (file.lastIndexOf('.') > 0 ? file.slice(0, file.lastIndexOf('.')) : file);

/** Where a video sits in a series library, from its folders below the library folder (the last one is the file). */
export function tvShape(segs) {
  if (segs.length <= 1) return 'loose_in_library_root';
  const folders = segs.slice(1, -1);
  const bare = BARE_NUMBER.test(baseName(segs[segs.length - 1]).trim());
  if (!folders.length) return bare ? 'bare_number_in_series_folder' : 'named_file_in_series_folder';
  if (folders.length >= 2) return 'extra_depth';
  const s = seasonFolder(folders[0]);
  if (s.jellyfin) return bare ? 'bare_number_in_standard_season' : 'named_file_in_standard_season';
  return s.looks ? 'nonstandard_season_folder' : 'other_subfolder';
}

// Jellyfin's stacking rules (NamingOptions.VideoFileStackingRules): "film part2.mp4" is a piece of one film.
const STACK = /^(.*?)(?:(?<=[\])}])|[ _.-]+)[([]?(cd|dvd|part|pt|dis[ck])[ _.-]*([0-9]+|[a-d])[)\]]?(?:\.[^.]+)?$/i;
/** null, or { first: true } for the piece Jellyfin shows and { first: false } for the ones it tucks behind it. */
export function stackPart(file) {
  const m = STACK.exec(file);
  if (!m) return null;
  return { first: /^(0*1|a)$/i.test(m[3]) };
}

// Emby.Server.Implementations/Library/IgnorePatterns.cs and NamingOptions.VideoExtraRules.
const IGNORED_DIRS = new Set(['sample', 'minta', 'metadata', 'ps3_update', 'ps3_vprm', 'extrafanart', 'extrathumbs', 'subs', 'temprec', 'tempsbe', 'eadir']);
const EXTRAS_DIRS = new Set(['trailers', 'backdrops', 'theme-music', 'behind the scenes', 'deleted scenes', 'interviews', 'scenes', 'samples', 'sample', 'shorts', 'featurettes', 'extras', 'extra', 'other', 'clips']);
const EXTRAS_SUFFIX = ['-trailer', '.trailer', '_trailer', '- trailer', '-sample', '.sample', '_sample', '- sample', '-scene', '-clip', '-interview', '-behindthescenes', '-deleted', '-deletedscene', '-featurette', '-short', '-extra', '-other'];

/** Why Jellyfin skips a file by its name or folder alone, or null. segs: folders below the library folder, then the file. */
export function ignoredByName(segs, collectionType) {
  const file = segs[segs.length - 1].toLowerCase();
  const base = baseName(file);
  const folders = segs.slice(0, -1).map((s) => s.toLowerCase());
  if (file.startsWith('.')) return 'dot_file';
  const hit = folders.find((f) => f.startsWith('.') || IGNORED_DIRS.has(f) || f.endsWith('.trickplay'));
  if (hit) return `ignored_folder:${hit}`;
  if (base === 'sample' || base === 'minta' || base.endsWith('.sample') || base.endsWith('.minta')) return 'sample_file';
  const type = (collectionType ?? '').toLowerCase();
  if (type === 'movies' || type === 'tvshows') {
    // in a series, "extras" and "specials" are season 0, not extras
    const extra = folders.find((f, i) => EXTRAS_DIRS.has(f) && !(type === 'tvshows' && i === 1 && (f === 'extras' || f === 'extra')));
    if (extra) return `extras_folder:${extra}`;
    if (base === 'trailer' || EXTRAS_SUFFIX.some((s) => base.endsWith(s))) return 'extras_file';
  }
  return null;
}

// ------------------------------------------------------------------ libraries against each other
/** Pairs of library folders that are the same folder or one inside the other. locs: [{ lib, key, path }]. */
export function overlaps(locs) {
  const out = [];
  for (let i = 0; i < locs.length; i++) {
    for (let j = i + 1; j < locs.length; j++) {
      const [a, b] = [locs[i], locs[j]];
      if (a.key === b.key) out.push({ kind: 'same', a, b });
      else if (isUnder(a.key, b.key)) out.push({ kind: 'inside', a, b });
      else if (isUnder(b.key, a.key)) out.push({ kind: 'inside', a: b, b: a });
    }
  }
  return out;
}

/** Libraries whose names differ only by a number at the end or by marks: [[name, name...]]. */
export function nameTwins(names) {
  const groups = new Map();
  for (const n of names) {
    const k = arPlain(n).replace(/\s*\d+$/, '').replace(/\s+/g, '');
    groups.set(k, [...(groups.get(k) ?? []), n]);
  }
  return [...groups.values()].filter((g) => g.length > 1);
}

// ------------------------------------------------------------------ the plan of batches
/** The plan's paths as readable segments: [{ lib, type, batch, each: bool, segs: [...], except: [...] }]. */
/**
 * A folder name as the batch script compares it (jf-libraries.mjs, norm): without the lengthening
 * sign, without invisible characters, runs of spaces as one, lower case. The plan spells
 * "البرامج التلفزيونية" where the NAS has lengthened letters and three spaces.
 */
export function planName(name) {
  return String(name).normalize('NFC').replace(/[\u0640\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

export function planEntries(plan) {
  const out = [];
  for (const [batch, libs] of Object.entries(plan?.batches ?? {})) {
    for (const lib of libs) {
      for (const p of lib.paths ?? []) {
        const each = typeof p !== 'string';
        const segs = (each ? p.each : p).split('/').filter(Boolean).map(planName);
        out.push({ lib: lib.name, type: lib.type, batch, each, segs, except: each ? (p.except ?? []).map(planName) : [] });
      }
    }
  }
  return out;
}

/** The batch name of what the admin panel added: no batch of the plan. */
export const ADDED_BATCH = 'اللوحة';
/**
 * What the admin panel added to libraries (data\libraries-added.json, decision q-05.13), as
 * entries of the plan: read after the plan's own, so a batch that names a folder is named first.
 * Anything unexpected in the file is passed over.
 */
export function addedEntries(file) {
  const out = [];
  for (const a of Array.isArray(file?.added) ? file.added : []) {
    if (typeof a?.library !== 'string' || typeof a.path !== 'string') continue;
    out.push({ lib: a.library, type: null, batch: ADDED_BATCH, each: a.each === true, segs: a.path.split('/').filter(Boolean).map(planName), except: [] });
  }
  return out;
}

/** What the plan says about a folder (by its display path below the NAS root), or null. */
export function planNote(entries, displaySegs) {
  const segs = displaySegs.map(planName);
  const eq = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
  for (const e of entries) {
    // the folder itself, or the folder whose every folder the plan takes (when none of them is linked yet, the audit names the parent)
    if (eq(e.segs, segs)) return { note: 'planned', lib: e.lib, batch: e.batch };
    if (e.each && segs.length === e.segs.length + 1 && eq(e.segs, segs.slice(0, -1))) {
      return e.except.includes(segs[segs.length - 1]) ? { note: 'excepted', lib: e.lib, batch: e.batch } : { note: 'planned', lib: e.lib, batch: e.batch };
    }
  }
  return null;
}

/**
 * What the services command printed, line by line: "S|name|status|start type" for a service,
 * "P|name|count" for running processes. Anything else (a warning, an empty line) is passed over.
 */
export function parseServices(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    const [k, name, a, b] = line.trim().split('|'); // trim: Windows line ends
    if (k === 'S' && name) out.push({ name, status: a ?? '', startType: b ?? null });
    if (k === 'P' && name) out.push({ name: `(process) ${name}`, status: `${a} running`, startType: null });
  }
  return out;
}

// ------------------------------------------------------------------ folders no library holds
/**
 * The highest folders holding media that are neither a library folder nor inside one, and the media
 * lying directly in a folder that only leads to library folders.
 * roots: indexes of the scanned shares; locKeys: every library folder key.
 */
export function unlinked(tree, roots, locKeys) {
  const covered = new Set();
  const leads = new Set();
  for (const k of locKeys) {
    const i = tree.byKey.get(k);
    if (i === undefined) continue;
    for (const x of tree.below(i)) covered.add(x);
    for (let p = tree.dirs[i].parent; p !== null; p = tree.dirs[p].parent) leads.add(p);
  }
  const folders = [];
  const loose = [];
  const visit = (i) => {
    if (covered.has(i)) return;
    const d = tree.dirs[i];
    if (!leads.has(i)) {
      if (playable(d.t) + d.t.unsupported > 0) {
        folders.push({
          dir: i, path: d.path, key: d.key, wholeShare: d.parent === null, ...d.t,
          siblingLinked: d.parent !== null && tree.dirs[d.parent].children.some((c) => covered.has(c)),
          children: d.children.map((c) => ({ name: tree.dirs[c].name, ...tree.dirs[c].t })).filter((c) => playable(c) > 0).sort((a, b) => playable(b) - playable(a)),
        });
      }
      return;
    }
    const direct = { video: 0, audio: 0, both: 0, unsupported: 0, incomplete: 0 };
    for (const f of d.files) direct[f.kind]++;
    if (playable(direct) > 0) loose.push({ dir: i, path: d.path, key: d.key, ...direct, samples: d.files.filter((f) => f.kind !== 'incomplete').slice(0, 3).map((f) => f.name) });
    for (const c of d.children) visit(c);
  };
  for (const r of roots) visit(r);
  folders.sort((a, b) => playable(b) - playable(a));
  return { folders, loose, covered };
}

// ------------------------------------------------------------------ one library, file by file
const pick = (list, n) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.floor((i * list.length) / n)]));
const TINY = { video: 1024 * 1024, audio: 20 * 1024, both: 20 * 1024 };
export const MAX_PATH = 260;

/**
 * lib: { name, type, itemId, locations: [{ key, path }] }
 * jf:  Map key -> [{ lib, type, seriesId, created }]            every file Jellyfin returned, all libraries
 * portal: Map key -> [{ section, title, episode, version }]     every file in the portal's database
 * ctx: { libIndex, sectionId, sizes: Map key -> { size, mtime }, lastScanStart, seriesPaths: Map id -> key,
 *        lastSyncStart, portalSees, listCap }
 */
export function matchLibrary(tree, lib, jf, portal, ctx) {
  const wanted = wantedKind(lib.type);
  const tv = (lib.type ?? '').toLowerCase() === 'tvshows';
  const movies = (lib.type ?? '').toLowerCase() === 'movies';
  const mine = (key) => (jf.get(key) ?? []).some((r) => r.lib === ctx.libIndex);
  const inSection = (key) => (portal.get(key) ?? []).some((r) => r.section === ctx.sectionId);
  const cap = ctx.listCap ?? 20000;
  const out = {
    name: lib.name, type: lib.type ?? 'mixed', scanned: true,
    nas: 0, nasOtherKind: 0, nasUnsupported: 0, nasIncomplete: 0, inJellyfin: 0, inPortal: 0, missingJellyfin: 0, missingPortal: 0,
    readByOtherLibrary: 0, inOtherSection: 0, locations: [], folders: [], series: [], patterns: {}, missing: [], missingTruncated: false, flags: [],
  };
  const pattern = (name, shown) => {
    const p = (out.patterns[name] ??= { count: 0, samples: [] });
    p.count++;
    if (p.samples.length < 400) p.samples.push(shown);
  };

  for (const loc of lib.locations) {
    const root = tree.byKey.get(loc.key);
    const row = { path: loc.path, key: loc.key, scanned: root !== undefined, nas: 0, inJellyfin: 0, inPortal: 0, looseInRoot: 0, childFolders: 0, seasonLikeChildren: 0 };
    out.locations.push(row);
    if (root === undefined) {
      out.scanned = false;
      continue;
    }
    const rootDir = tree.dirs[root];
    const depth0 = rootDir.depth;
    // each folder directly inside the library folder: a series, a year, an album
    const child = new Map();
    for (const c of rootDir.children) {
      const d = tree.dirs[c];
      if (playable(d.t) + d.t.unsupported === 0) continue;
      row.childFolders++;
      if (seasonFolder(d.name).looks) row.seasonLikeChildren++;
      child.set(c, { path: d.path, name: d.name, nas: 0, inJellyfin: 0, inPortal: 0, episodes: new Set(), versions: 0, seasonFolders: [], shapes: {} });
    }
    for (const x of tree.below(root)) {
      const d = tree.dirs[x];
      // the folder directly inside the library folder that holds x
      let top = x;
      while (top !== root && tree.dirs[top].parent !== root) top = tree.dirs[top].parent;
      const c = top === root ? null : child.get(top);
      if (c && d.parent === top && d.t.video + d.t.both > 0) c.seasonFolders.push(d.name);
      const segsBase = [];
      for (let p = x; p !== root; p = tree.dirs[p].parent) segsBase.unshift(tree.dirs[p].name);
      const expected = d.files.filter((f) => fits(f.kind, wanted)).length;
      for (const f of d.files) {
        if (f.kind === 'unsupported') out.nasUnsupported++;
        else if (f.kind === 'incomplete') out.nasIncomplete++;
        else if (!fits(f.kind, wanted)) out.nasOtherKind++;
        if (!fits(f.kind, wanted)) continue;
        const key = `${d.key}/${f.name.normalize('NFC').toLowerCase()}`;
        const shown = `${d.path}${tree.sep}${f.name}`;
        const segs = [...segsBase, f.name];
        const shape = tv ? tvShape(segs) : null;
        out.nas++;
        row.nas++;
        if (c) {
          c.nas++;
          if (shape) c.shapes[shape] = (c.shapes[shape] ?? 0) + 1;
        }
        if (d.depth === depth0) row.looseInRoot++;
        const p = (portal.get(key) ?? []).filter((r) => r.section === ctx.sectionId);
        if (p.length) {
          out.inPortal++;
          row.inPortal++;
          if (c) {
            c.inPortal++;
            for (const r of p) {
              if (r.episode !== null) c.episodes.add(r.episode);
              if (r.version > 0) c.versions++;
            }
          }
        } else if (portal.has(key)) out.inOtherSection++;
        if (mine(key)) {
          out.inJellyfin++;
          row.inJellyfin++;
          if (c) c.inJellyfin++;
          continue;
        }
        // ---- on the NAS, not in this library: the first reason that fits
        out.missingJellyfin++;
        const st = ctx.sizes?.get(key);
        let why;
        if (jf.has(key)) {
          why = 'read_by_another_library';
          out.readByOtherLibrary++;
        } else if (st && st.size === 0) why = 'empty_file';
        else if ((why = ignoredByName(segs, lib.type))) {
          // kept as it is: "extras_folder:clips" names the folder
        } else if (st && st.size < TINY[f.kind]) why = 'tiny_file';
        else if (shown.length >= MAX_PATH) why = 'long_path';
        else if (st && ctx.lastScanStart && st.mtime > ctx.lastScanStart) why = 'newer_than_last_scan';
        else if (tv) why = shape;
        else if (movies && stackPart(f.name)?.first === false) why = 'later_part_of_a_stacked_film';
        else if (movies && expected > 1) why = 'several_videos_in_one_folder';
        else why = 'no_visible_reason';
        pattern(why, shown);
        if (out.missing.length < cap) out.missing.push({ path: shown, why, size: st?.size ?? null });
        else out.missingTruncated = true;
      }
    }
    for (const c of child.values()) {
      const jfNames = c.seasonFolders.filter((n) => seasonFolder(n).jellyfin).length;
      const notPortal = c.seasonFolders.filter((n) => !seasonFolder(n).portal);
      out.folders.push({
        path: c.path, nas: c.nas, inJellyfin: c.inJellyfin, inPortal: c.inPortal, missingJellyfin: c.nas - c.inJellyfin, missingPortal: c.nas - c.inPortal,
        ...(tv ? { portalEpisodes: c.episodes.size, portalVersions: c.versions, subfolders: c.seasonFolders.length, subfoldersJellyfinSeasons: jfNames, subfoldersNotPortalSeasons: notPortal.slice(0, 12), shapes: c.shapes } : {}),
      });
    }
    // A series library folder that is itself a series: its seasons become "series", its own files
    // have no series. Told by what is inside it: mostly season folders, or mostly videos of its own.
    // (A stray file or two beside many series folders is the pattern loose_in_library_root, not this.)
    if (tv && rootDir.t.video + rootDir.t.both > 0) {
      const share = row.childFolders ? row.seasonLikeChildren / row.childFolders : 0;
      if ((row.childFolders >= 1 && share >= 0.5) || (row.looseInRoot >= 2 && row.looseInRoot > row.childFolders)) {
        out.flags.push({ flag: 'location_looks_like_a_series_folder', path: loc.path, looseVideos: row.looseInRoot, childFolders: row.childFolders, seasonLikeChildren: row.seasonLikeChildren });
      }
    }
  }
  out.folders.sort((a, b) => b.missingJellyfin - a.missingJellyfin || b.missingPortal - a.missingPortal || (a.path < b.path ? -1 : 1));
  out.missingPortal = out.nas - out.inPortal;

  // ---- what Jellyfin holds for this library, against the NAS and the portal
  const j = { files: 0, notOnNas: 0, notInPortal: 0, alsoInLibraries: {}, reasons: {}, notInPortalList: [], notOnNasSamples: [] };
  const reason = (name, shown) => {
    const p = (j.reasons[name] ??= { count: 0, samples: [] });
    p.count++;
    if (p.samples.length < 400) p.samples.push(shown);
  };
  for (const [key, refs] of jf) {
    const r = refs.find((x) => x.lib === ctx.libIndex);
    if (!r) continue;
    j.files++;
    for (const o of refs) if (o.lib !== ctx.libIndex) j.alsoInLibraries[o.lib] = (j.alsoInLibraries[o.lib] ?? 0) + 1;
    // "not on the NAS" only where the folder was read: a folder that could not be listed proves nothing
    const shown = r.path ?? shownPath(tree, key);
    const gone = !ctx.nasKeys.has(key) && wasRead(tree, key, ctx.scannedShares);
    if (gone) {
      j.notOnNas++;
      if (j.notOnNasSamples.length < 400) j.notOnNasSamples.push(shown);
    }
    if (inSection(key)) continue;
    j.notInPortal++;
    let why;
    if (ctx.sectionId === null) why = ctx.portalSees === false ? 'library_not_visible_to_the_portal_account' : 'library_has_no_section';
    else if (portal.has(key)) why = 'in_another_section';
    else if (r.type === 'Episode' && !r.seriesId) why = 'episode_without_a_series';
    else if (!['Movie', 'Episode', 'Video', 'MusicVideo', 'Audio'].includes(r.type)) why = `type_not_synced:${r.type}`;
    else if (r.type === 'Episode' && ctx.seriesPaths?.get(r.seriesId) && !isUnder(key, ctx.seriesPaths.get(r.seriesId))) why = 'outside_its_series_folder';
    else if (ctx.lastSyncStart && r.created && r.created > ctx.lastSyncStart) why = 'added_after_the_last_sync';
    else if (gone) why = 'file_gone_from_the_nas';
    else why = 'no_visible_reason';
    reason(why, shown);
    if (j.notInPortalList.length < cap) j.notInPortalList.push({ path: shown, why });
  }
  out.jellyfin = j;
  return out;
}

/** A file as the NAS shows it, from its key; the key itself when the scan did not see it. */
export function shownPath(tree, key) {
  const i = tree.byKey.get(parentKey(key) ?? '');
  if (i === undefined) return key;
  const d = tree.dirs[i];
  const name = key.slice(key.lastIndexOf('/') + 1);
  const f = d.files.find((x) => x.name.normalize('NFC').toLowerCase() === name);
  return f ? `${d.path}${tree.sep}${f.name}` : key;
}

/** True when the scan read the folder a file should be in (or found that folder gone): its absence then means something. */
export function wasRead(tree, key, scannedShares) {
  if (!scannedShares.has(shareOf(key))) {
    // a local library folder is its own "share"
    if (![...scannedShares].some((s) => isUnder(key, s))) return false;
  }
  for (let k = parentKey(key); k !== null; k = parentKey(k)) {
    const i = tree.byKey.get(k);
    if (i !== undefined) return !tree.dirs[i].error;
  }
  return false;
}

/** Episodes the portal holds as "versions" of one episode although their files sit in different folders. */
export function mergedAcrossFolders(rows) {
  const byEpisode = new Map();
  for (const r of rows) {
    if (r.episode === null) continue;
    byEpisode.set(r.episode, [...(byEpisode.get(r.episode) ?? []), r]);
  }
  const titles = new Map();
  for (const list of byEpisode.values()) {
    if (list.length < 2) continue;
    const dirs = new Set(list.map((r) => parentKey(r.key)));
    if (dirs.size < 2) continue;
    const t = titles.get(list[0].title) ?? { title: list[0].title, section: list[0].section, episodes: 0, files: 0, sample: list.slice(0, 3).map((r) => r.key) };
    t.episodes++;
    t.files += list.length - 1;
    titles.set(list[0].title, t);
  }
  return [...titles.values()].sort((a, b) => b.files - a.files);
}

// ------------------------------------------------------------------ the report
const n = (x) => (x === null || x === undefined ? '—' : Number(x).toLocaleString('en-US'));
const pct = (part, whole) => (whole ? `${((part / whole) * 100).toFixed(part && part / whole < 0.1 ? 1 : 0)}%` : '—');
const code = (s) => `\`${String(s).replace(/`/g, "'")}\``;
const table = (head, rows) => (rows.length ? [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`), ''].join('\n') : '');
const bytes = (b) => (b === null || b === undefined ? '—' : b >= 1024 ** 3 ? `${(b / 1024 ** 3).toFixed(1)} GB` : b >= 1024 ** 2 ? `${(b / 1024 ** 2).toFixed(1)} MB` : `${Math.ceil(b / 1024)} KB`);
const when = (ms) => (ms ? new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + 'Z' : '—');

export const TYPE_LABEL = { movies: 'الأفلام (movies)', tvshows: 'المسلسلات والأنمي (tvshows)', music: 'الصوتيات (music)', homevideos: 'المرئيات (homevideos)', musicvideos: 'الكليبات (musicvideos)', mixed: 'بلا نوع (mixed)' };
export const WHY_LABEL = {
  read_by_another_library: 'مقروء في مكتبة أخرى (تداخل مكتبات)',
  dot_file: 'اسم الملف يبدأ بنقطة (Jellyfin يتجاهله)',
  ignored_folder: 'داخل مجلد يتجاهله Jellyfin (sample، subs، metadata…)',
  sample_file: 'ملف عيّنة (sample)',
  extras_folder: 'داخل مجلد يعدّه Jellyfin إضافات (extras، trailers، clips، other…)',
  extras_file: 'اسم الملف ينتهي بلاحقة إضافات (-trailer، -clip…)',
  empty_file: 'ملف فارغ (0 بايت)',
  tiny_file: 'ملف صغير جداً (أقل من 1MB للفيديو أو 20KB للصوت): ناقص أو تالف غالباً',
  long_path: 'مسار طويل (260 حرفاً أو أكثر)',
  newer_than_last_scan: 'أُضيف أو عُدّل بعد بداية آخر فحص لـJellyfin',
  loose_in_library_root: 'ملف مباشرة في مجلد المكتبة، بلا مجلد مسلسل',
  bare_number_in_series_folder: 'رقم مجرد (01.mp4) مباشرة في مجلد المسلسل، بلا مجلد موسم',
  named_file_in_series_folder: 'ملف باسم (غير رقم مجرد) مباشرة في مجلد المسلسل',
  bare_number_in_standard_season: 'رقم مجرد داخل مجلد موسم قياسي (S1، Season 1)',
  named_file_in_standard_season: 'ملف باسم داخل مجلد موسم قياسي',
  nonstandard_season_folder: 'داخل مجلد موسم باسم عربي أو غير قياسي (الجزء الثاني، الموسم الأول مدبلج…)',
  other_subfolder: 'داخل مجلد فرعي ليس موسماً',
  extra_depth: 'عمق زائد: مجلدان أو أكثر بين مجلد المسلسل والملف',
  later_part_of_a_stacked_film: 'جزء ثانٍ أو تالٍ من فيلم مقسوم (part2، cd2): Jellyfin يضمّه خلف الجزء الأول',
  several_videos_in_one_folder: 'عدة ملفات فيديو في مجلد واحد داخل مكتبة أفلام',
  no_visible_reason: 'لا سبب ظاهر من الاسم أو الحجم أو التاريخ (يُراجع سجل Jellyfin)',
  library_not_visible_to_the_portal_account: 'المكتبة لا يراها حساب البوابة في Jellyfin',
  library_has_no_section: 'المكتبة بلا قسم في قاعدة البوابة (لم تُزامَن بعد)',
  in_another_section: 'الملف في قسم آخر في البوابة (العمل نفسه في مكتبتين)',
  episode_without_a_series: 'حلقة بلا مسلسل في Jellyfin: المزامنة تقرأ الحلقات من مسلسلاتها فقط',
  type_not_synced: 'نوع عنصر لا تأخذه المزامنة',
  outside_its_series_folder: 'ملف الحلقة خارج مجلد مسلسلها (قاعدة T058c)',
  added_after_the_last_sync: 'أُضيف إلى Jellyfin بعد آخر مزامنة ناجحة',
  file_gone_from_the_nas: 'الملف لم يعد على الـ NAS في مساره، وما زال في Jellyfin',
};
const whyLabel = (k) => WHY_LABEL[k.split(':')[0]] + (k.includes(':') ? ` [${k.split(':').slice(1).join(':')}]` : '');
/** Patterns that describe where the file sits, not a proven cause. */
const SHAPE_ONLY = new Set(['bare_number_in_series_folder', 'named_file_in_series_folder', 'bare_number_in_standard_season', 'named_file_in_standard_season', 'nonstandard_season_folder', 'other_subfolder', 'extra_depth', 'several_videos_in_one_folder']);
const STATUS_LABEL = { active: 'مفعّل', hidden: 'مخفي', pending: 'بانتظار التفعيل', gone: 'اختفت مكتبته' };

/** The whole report as Markdown. R: the object full-audit.mjs builds (also written as JSON). */
export function renderMarkdown(R) {
  const L = [];
  const add = (...s) => L.push(...s);
  const libs = R.libraries;
  const audited = libs.filter((l) => l.match);
  add(`# الفحص الشامل: NAS ↔ Jellyfin ↔ قاعدة البوابة`, '');
  add(`- **وقت الفحص:** ${R.startedAt} (استغرق ${Math.round(R.durationS / 60)} دقيقة و${R.durationS % 60} ثانية).`);
  add(`- **قراءة فقط:** لم يُغيَّر شيء على الـ NAS ولا في Jellyfin ولا في القاعدة. كُتب هذا الملف و\`full-audit.json\` فقط.`);
  add(`- **المشاركات المفحوصة:** ${R.shares.map((s) => code(s.name)).join('، ') || 'لا شيء'}.`);
  if (R.filters.type || R.filters.library || R.filters.shares) add(`- **فحص جزئي:** ${[R.filters.shares && `المشاركات ${R.filters.shares}`, R.filters.type && `النوع ${R.filters.type}`, R.filters.library && `المكتبة «${R.filters.library}»`].filter(Boolean).join('، ')}. ما لم يُفحص مكتوب «لم تُفحص»، وليس صفراً.`);
  add(`- **كيف تُحسب الأرقام:** المطابقة بمسار كل ملف، لا بعدد عناصر Jellyfin. Jellyfin يدمج ملفات الموسم المرقّمة في «حلقة» واحدة بعدة نسخ، فعدد حلقاته أقل من عدد الملفات التي قرأها.`, '');

  // ---------------- 0. summary
  add('## 0. الملخص التنفيذي', '');
  const tot = R.totals;
  const unl = R.unlinked.folders.reduce((a, f) => a + f.video + f.audio + f.both, 0);
  add(table(['', 'العدد'], [
    ['ملفات الوسائط على الـ NAS (كل المشاركات المفحوصة)', n(R.shares.reduce((a, s) => a + s.video + s.audio + s.both, 0))],
    ['منها داخل مجلدات المكتبات المفحوصة، من النوع الذي تشغّله المكتبة (الملف في مكتبتين يُعدّ مرة)', n(tot.inLibraries)],
    ['… قرأها Jellyfin', `${n(tot.inJellyfin)} (${pct(tot.inJellyfin, tot.inLibraries)})`],
    ['… وصلت إلى قاعدة البوابة', `${n(tot.inPortal)} (${pct(tot.inPortal, tot.inLibraries)})`],
    ['ملفات وسائط في مجلدات لا تتبع أي مكتبة', n(unl)],
  ]));
  const alerts = [];
  if (R.jellyfin.error) alerts.push(`**Jellyfin لم يُقرأ:** ${code(R.jellyfin.error)}. أعمدة Jellyfin كلها ناقصة.`);
  if (R.portal.error) alerts.push(`**قاعدة البوابة لم تُقرأ:** ${code(R.portal.error)}. أعمدة البوابة كلها ناقصة.`);
  if (R.jellyfin.scan?.running) alerts.push(`**فحص Jellyfin جارٍ الآن** (${R.jellyfin.scan.progress ?? '?'}%): أرقام Jellyfin قد تزيد بعد انتهائه. يُعاد هذا الفحص بعده.`);
  if (R.overlaps.length) alerts.push(`**مسارات مكتبات متداخلة أو مكررة:** ${n(R.overlaps.length)} (القسم 2).`);
  if (R.localLocations.length) alerts.push(`**مسارات مكتبات ليست بصيغة \\\\NAS\\share:** ${R.localLocations.map(code).join('، ')}. مُسحت كما هي، ولا تُطابَق مع مجلدات المشاركات.`);
  if (R.nameTwins.length) alerts.push(`**مكتبات بأسماء متشابهة:** ${R.nameTwins.map((g) => g.map((x) => `«${x}»`).join(' و')).join('؛ ')}.`);
  const seriesLoc = audited.flatMap((l) => l.match.flags.filter((f) => f.flag === 'location_looks_like_a_series_folder'));
  if (seriesLoc.length) alerts.push(`**مسارات مكتبات مسلسلات تبدو مجلد مسلسل واحد لا مجلداً للمسلسلات:** ${n(seriesLoc.length)} (القسم 2). ملفاتها المباشرة تبقى بلا مسلسل، ومواسمها تصير «مسلسلات».`);
  const empty = libs.filter((l) => l.jellyfin && l.jellyfin.files === 0 && l.jellyfin.series === 0);
  if (empty.length) alerts.push(`**مكتبات فارغة في Jellyfin:** ${empty.map((l) => `«${l.name}»`).join('، ')}.`);
  if (R.unlinked.folders.some((f) => f.wholeShare)) alerts.push(`**مشاركات كاملة غير مربوطة:** ${R.unlinked.folders.filter((f) => f.wholeShare).map((f) => code(f.path)).join('، ')}.`);
  if (R.portal.merged?.length) alerts.push(`**ملفات حلقات مدموجة في البوابة كنسخة من حلقة أخرى في مجلد مختلف:** ${n(R.portal.merged.reduce((a, t) => a + t.files, 0))} (عدد المسلسلات: ${n(R.portal.merged.length)}، القسم 5).`);
  if (R.portal.staleCounts?.length) alerts.push(`**أقسام عدّادها المحفوظ لا يطابق أعمالها الفعلية:** ${n(R.portal.staleCounts.length)} (القسم 5).`);
  if (R.errors.length) alerts.push(`**مجلدات أو طلبات تعذّرت قراءتها:** ${n(R.errors.length)} (الملحق). الفحص أكمل بدونها.`);
  if (R.hosts.length > 1) alerts.push(`**الـ NAS مكتوب بأكثر من اسم مضيف:** ${R.hosts.map(code).join('، ')}. عدّتها الأداة جهازاً واحداً.`);
  add('### أهم ما وجده الفحص', '', ...(alerts.length ? alerts.map((a) => `- ${a}`) : ['- لا تنبيهات.']), '');

  const gaps = audited.filter((l) => l.match.scanned && (l.match.missingJellyfin || l.match.missingPortal)).sort((a, b) => b.match.missingPortal - a.match.missingPortal).slice(0, 15);
  add('### أكبر الفجوات (مكتبات)', '');
  add(gaps.length ? table(['المكتبة', 'النوع', 'ملفات NAS', 'لم يقرأها Jellyfin', 'لم تصل البوابة'], gaps.map((l) => [`«${l.name}»`, l.type, n(l.match.nas), `${n(l.match.missingJellyfin)} (${pct(l.match.missingJellyfin, l.match.nas)})`, `${n(l.match.missingPortal)} (${pct(l.match.missingPortal, l.match.nas)})`])) : 'لا فجوة في أي مكتبة مفحوصة.\n');
  const fgaps = audited.flatMap((l) => l.match.folders.filter((f) => f.missingPortal > 0).map((f) => ({ ...f, lib: l.name }))).sort((a, b) => b.missingPortal - a.missingPortal).slice(0, 20);
  if (fgaps.length) {
    add('### أكبر الفجوات (مجلدات داخل المكتبات)', '');
    add(table(['المجلد', 'المكتبة', 'ملفات NAS', 'لم يقرأها Jellyfin', 'لم تصل البوابة'], fgaps.map((f) => [code(f.path), `«${f.lib}»`, n(f.nas), n(f.missingJellyfin), n(f.missingPortal)])));
  }

  // ---------------- 1. shares and unlinked folders
  add('## 1. المشاركات والمجلدات غير المربوطة', '');
  add(table(['المشاركة', 'الحالة', 'مجلدات', 'فيديو', 'صوت', 'غير مدعوم', 'تنزيل ناقص', 'مجلدات لم تُقرأ', 'مدة المسح'],
    R.shares.map((s) => [code(s.path), s.error ? `تعذّر: ${s.error}` : s.linked ? 'فيها مكتبات' : '**غير مربوطة**', n(s.dirs), n(s.video + s.both), n(s.audio), n(s.unsupported), n(s.incomplete), n(s.unread), `${s.seconds} ث`])));
  const uf = R.unlinked.folders;
  add(`### مجلدات فيها وسائط ولا تتبع أي مكتبة (${n(uf.length)})`, '');
  if (R.jellyfin.error) add('لا يُحكم على المجلدات دون قائمة مكتبات Jellyfin. أعداد كل مجلد في `nasFolders` داخل `full-audit.json`.', '');
  else if (uf.length) {
    add('الأعلى في كل فرع فقط: المجلد المذكور كله غير مربوط بما تحته.', '');
    add(table(['المجلد', 'فيديو', 'صوت', 'مجلدات تحته', 'ملاحظة'], uf.slice(0, 80).map((f) => [
      code(f.path), n(f.video + f.both), n(f.audio), n(f.dirs),
      [f.wholeShare ? '**مشاركة كاملة**' : null, f.plan?.note === 'excepted' ? `مستثنى في خطة الدُّفَع (دفعة ${f.plan.batch}، «${f.plan.lib}»)` : null,
        f.plan?.note === 'planned' ? `**تشمله الخطة ولم يُربط** (دفعة ${f.plan.batch}، «${f.plan.lib}»)` : null, f.siblingLinked ? 'مجلد شقيق له مربوط' : null,
        f.children.length ? `أكبر ما فيه: ${f.children.slice(0, 4).map((c) => `${c.name} (${n(c.video + c.audio + c.both)})`).join('، ')}` : null].filter(Boolean).join('. '),
    ])));
    if (uf.length > 80) add(`والباقي (${n(uf.length - 80)}) في \`full-audit.json\`.`, '');
  } else add('لا يوجد.', '');
  if (R.unlinked.loose.length) {
    add(`### وسائط مباشرة في مجلد أب (بجانب مجلدات المكتبات لا داخلها) (${n(R.unlinked.loose.length)})`, '');
    add(table(['المجلد', 'فيديو', 'صوت', 'أمثلة'], R.unlinked.loose.slice(0, 40).map((f) => [code(f.path), n(f.video + f.both), n(f.audio), f.samples.map(code).join(' ')])));
  }

  // ---------------- 2. duplicates and overlap
  add('## 2. التكرار والتداخل في Jellyfin', '');
  add(table(['المكتبة', 'النوع', 'مسارات', 'أُنشئت', 'ملفات قرأها', 'مسلسلات', 'في الخطة'], libs.map((l) => [`«${l.name}»`, l.type, n(l.locations.length), l.created ? l.created.slice(0, 10) : '—', l.jellyfin ? n(l.jellyfin.files) : 'لم تُفحص', l.jellyfin ? n(l.jellyfin.series) : '—', l.planned ? `دفعة ${l.planned}` : 'لا'])));
  add(`### مسار واحد في أكثر من مكتبة، أو مسار داخل آخر (${n(R.overlaps.length)})`, '');
  add(R.overlaps.length ? table(['النوع', 'المسار', 'مكتبته', 'المسار الآخر', 'مكتبته'], R.overlaps.slice(0, 200).map((o) => [o.kind === 'same' ? '**المسار نفسه**' : 'داخل الآخر', code(o.a.path), `«${o.a.libName}»`, code(o.b.path), `«${o.b.libName}»`])) : 'لا يوجد.\n');
  if (R.overlaps.length > 200) add(`والباقي (${n(R.overlaps.length - 200)}) في \`full-audit.json\`.`, '');
  const shared = audited.flatMap((l) => Object.entries(l.match.jellyfin.alsoInLibraries).map(([o, c]) => ({ a: l.name, b: libs[Number(o)]?.name ?? o, c }))).filter((x) => x.a < x.b);
  add(`### ملفات أعادها Jellyfin في أكثر من مكتبة`, '');
  add(shared.length ? table(['مكتبة', 'مكتبة', 'ملفات مشتركة'], shared.map((x) => [`«${x.a}»`, `«${x.b}»`, n(x.c)])) : 'لا يوجد.\n');
  add(`### مسارات مكتبات مسلسلات تبدو مجلد مسلسل واحد (${n(seriesLoc.length)})`, '');
  add(seriesLoc.length ? 'في مكتبة المسلسلات كل مجلد مباشرة داخل مسار المكتبة «مسلسل». فإن كان المسار نفسه مجلد مسلسل، صارت مواسمه مسلسلات باسم S1 وS2، وبقيت ملفاته المباشرة حلقات بلا مسلسل لا تصل البوابة.\n' : '');
  add(seriesLoc.length ? table(['مسار المكتبة', 'فيديو مباشر فيه', 'مجلدات داخله', 'منها بأسماء مواسم'], seriesLoc.map((f) => [code(f.path), n(f.looseVideos), n(f.childFolders), n(f.seasonLikeChildren)])) : 'لا يوجد.\n');

  // ---------------- 3. the matching table
  add('## 3. جدول المطابقة لكل قسم (NAS ↔ Jellyfin ↔ البوابة)', '');
  add('«ملفات NAS» هي ملفات النوع الذي تشغّله المكتبة داخل مساراتها. «قرأها Jellyfin» و«في البوابة» من تلك الملفات نفسها، بالمسار.', '');
  for (const type of ['movies', 'tvshows', 'music', 'homevideos', 'musicvideos', 'mixed']) {
    const group = libs.filter((l) => l.type === type);
    if (!group.length) continue;
    add(`### ${TYPE_LABEL[type]}`, '');
    const extraHead = type === 'tvshows' ? ['مجلدات مسلسلات NAS', 'مسلسلات Jellyfin / البوابة', 'حلقات Jellyfin (عناصر) / البوابة'] : type === 'music' ? ['ألبومات Jellyfin', 'مسارات Jellyfin / أعمال البوابة'] : ['عناصر Jellyfin / أعمال البوابة'];
    add(table(['المكتبة', 'القسم', 'ملفات NAS', 'قرأها Jellyfin', 'في البوابة', 'فجوة NAS←Jellyfin', 'فجوة NAS←البوابة', ...extraHead], group.map((l) => {
      const m = l.match;
      const sec = l.section ? `${STATUS_LABEL[l.section.status] ?? l.section.status}` : '**بلا قسم**';
      if (!m) return [`«${l.name}»`, sec, 'لم تُفحص', '—', '—', '—', '—', ...extraHead.map(() => '—')];
      const j = l.jellyfin?.counts ?? {};
      const p = l.section ?? {};
      const extra = type === 'tvshows' ? [n(m.folders.length), `${n(l.jellyfin?.series)} / ${n(p.series)}`, `${n(j.Episode)} / ${n(p.episodes)}`]
        : type === 'music' ? [n(j.MusicAlbum), `${n(j.Audio)} / ${n(p.titles)}`] : [`${n((j.Movie ?? 0) + (j.Video ?? 0) + (j.MusicVideo ?? 0))} / ${n(p.titles)}`];
      return [`«${l.name}»`, sec, m.scanned ? n(m.nas) : `${n(m.nas)} (مسار لم يُمسح)`, n(m.inJellyfin), n(m.inPortal), `${n(m.missingJellyfin)} (${pct(m.missingJellyfin, m.nas)})`, `${n(m.missingPortal)} (${pct(m.missingPortal, m.nas)})`, ...extra];
    })));
    for (const l of group.filter((x) => x.match)) {
      const m = l.match;
      if (!m.missingJellyfin && !m.missingPortal && !m.nasOtherKind && !m.nasUnsupported && !m.jellyfin.notOnNas && !m.jellyfin.notInPortal) continue;
      add(`#### «${l.name}»`, '');
      const side = [m.nasOtherKind && `${n(m.nasOtherKind)} ملف وسائط من نوع لا تشغّله هذه المكتبة (${type === 'music' ? 'فيديو في مكتبة صوت' : 'صوت في مكتبة فيديو'})`, m.nasUnsupported && `${n(m.nasUnsupported)} ملف بامتداد لا يقرؤه Jellyfin`, m.nasIncomplete && `${n(m.nasIncomplete)} تنزيل ناقص`,
        m.jellyfin.notOnNas && `${n(m.jellyfin.notOnNas)} ملف في Jellyfin لم يعد على الـ NAS في مساره`, m.jellyfin.notInPortal && `${n(m.jellyfin.notInPortal)} ملف في Jellyfin ليس في قسمه في البوابة`].filter(Boolean);
      if (side.length) add(...side.map((s) => `- ${s}.`), '');
      if (m.locations.length > 1) {
        const rows = [...m.locations].sort((a, b) => (b.nas - b.inPortal) - (a.nas - a.inPortal)).slice(0, 40);
        add(table(['مسار المكتبة', 'ملفات NAS', 'قرأها Jellyfin', 'في البوابة', 'الفجوة'], rows.map((r) => [code(r.path), r.scanned ? n(r.nas) : 'لم يُمسح', n(r.inJellyfin), n(r.inPortal), r.scanned ? `${n(r.nas - r.inPortal)} (${pct(r.nas - r.inPortal, r.nas)})` : '—'])));
      }
      const worst = m.folders.filter((f) => f.missingJellyfin || f.missingPortal).slice(0, 15);
      if (worst.length) {
        add(type === 'tvshows' ? 'أكبر الفجوات بين مجلدات المسلسلات:' : 'أكبر الفجوات بين المجلدات الفرعية:', '');
        add(type === 'tvshows'
          ? table(['المجلد', 'ملفات NAS', 'قرأها Jellyfin', 'في البوابة', 'حلقات البوابة', 'مجلدات داخله', 'منها تظهر مجموعة باسم مجلدها'], worst.map((f) => [code(f.path), n(f.nas), n(f.inJellyfin), n(f.inPortal), n(f.portalEpisodes), n(f.subfolders), f.subfoldersNotPortalSeasons.length ? f.subfoldersNotPortalSeasons.slice(0, 4).map(code).join(' ') : '—']))
          : table(['المجلد', 'ملفات NAS', 'قرأها Jellyfin', 'في البوابة'], worst.map((f) => [code(f.path), n(f.nas), n(f.inJellyfin), n(f.inPortal)])));
      }
    }
  }

  // ---------------- 4. reasons
  add('## 4. تشخيص أسباب السقوط', '');
  add('لكل ملف على الـ NAS لم يقرأه Jellyfin سبب واحد، هو أول ما ينطبق بهذا الترتيب: مقروء في مكتبة أخرى، فارغ، اسم أو مجلد يتجاهله Jellyfin، صغير جداً، مسار طويل، أحدث من آخر فحص، ثم مكانه في المجلدات. **الأنماط المعلَّمة «شكل» تصف مكان الملف وليست سبباً مؤكداً**: Jellyfin يقرأ مثلها عادة، فكثرتها في مكتبة تدل على أن الخلل في مسار المكتبة أو في فحص لم يكتمل.', '');
  let any = false;
  for (const l of audited) {
    const m = l.match;
    const pats = Object.entries(m.patterns).sort((a, b) => b[1].count - a[1].count);
    const reasons = Object.entries(m.jellyfin.reasons).sort((a, b) => b[1].count - a[1].count);
    if (!pats.length && !reasons.length) continue;
    any = true;
    add(`### «${l.name}» [${l.type}]`, '');
    if (pats.length) {
      add(`على الـ NAS ولم يقرأها Jellyfin: ${n(m.missingJellyfin)} من ${n(m.nas)}.`, '');
      add(table(['النمط', 'ملفات', 'أمثلة'], pats.map(([k, v]) => [`${SHAPE_ONLY.has(k) ? '(شكل) ' : ''}${whyLabel(k)}`, n(v.count), pick(v.samples, 3).map(code).join('<br>')])));
    }
    if (reasons.length) {
      add(`في Jellyfin وليست في قسمها في البوابة: ${n(m.jellyfin.notInPortal)} من ${n(m.jellyfin.files)}.`, '');
      add(table(['السبب', 'ملفات', 'أمثلة'], reasons.map(([k, v]) => [whyLabel(k), n(v.count), pick(v.samples, 3).map(code).join('<br>')])));
    }
  }
  if (!any) add('لا فجوة تحتاج تشخيصاً في المكتبات المفحوصة.', '');

  // ---------------- 5. the portal
  add('## 5. الأقسام والمزامنة في قاعدة البوابة', '');
  if (R.portal.error) add(`تعذّرت قراءة القاعدة: ${code(R.portal.error)}`, '');
  else {
    add(table(['القسم', 'الحالة', 'التبويب', 'مكتبة Jellyfin', 'أعمال (فعلي)', 'العدّاد المحفوظ', 'حلقات', 'ملفات', 'أعمال مخفية', 'عناصر Jellyfin (مدير / حساب البوابة)', 'آخر مزامنة'], R.portal.sections.map((s) => [
      `«${s.displayName ?? s.jfName}»`, STATUS_LABEL[s.status] ?? s.status, s.tab ? `${s.tab}${s.tabVisible ? '' : ' (مخفي)'}` : '—', s.view ? 'عرض في Jellyfin بلا مجلدات' : s.library === null ? '**غير موجودة**' : s.library === undefined ? '—' : `«${s.library}»`,
      n(s.titles), s.itemCount === s.titles ? n(s.itemCount) : `**${n(s.itemCount)}**`, n(s.episodes), n(s.files), n(s.hidden), s.jfTitles === undefined ? '—' : `${n(s.jfTitles)} / ${n(s.jfTitlesPortal)}`, when(s.lastSyncedAt ? s.lastSyncedAt * 1000 : null),
    ])));
    const noSection = libs.filter((l) => !l.section);
    if (noSection.length) add(`**مكتبات في Jellyfin بلا قسم في البوابة:** ${noSection.map((l) => `«${l.name}»${l.portalSees === false ? ' (لا يراها حساب البوابة)' : ''}`).join('، ')}.`, '');
    const orphans = R.portal.sections.filter((s) => s.library === null && !s.view);
    if (orphans.length) add(`**أقسام يتيمة (مكتبتها لم تعد في Jellyfin):** ${orphans.map((s) => `«${s.displayName ?? s.jfName}» (${STATUS_LABEL[s.status] ?? s.status}، ${n(s.titles)} عملاً)`).join('، ')}.`, '');
    const zero = R.portal.sections.filter((s) => s.titles === 0 && s.library !== null && s.library !== undefined);
    if (zero.length) add(`**أقسام بلا أي عمل:** ${zero.map((s) => `«${s.displayName ?? s.jfName}» (${STATUS_LABEL[s.status] ?? s.status})`).join('، ')}.`, '');
    if (R.portal.staleCounts.length) add(`**أقسام عدّادها المحفوظ لا يطابق أعمالها:** ${R.portal.staleCounts.map((s) => `«${s.name}» (المحفوظ ${n(s.itemCount)}، الفعلي ${n(s.titles)})`).join('، ')}. يحدث حين يظهر العمل نفسه في مكتبتين: يذهب إلى القسم الذي زُومن آخراً، ويبقى عدّاد الأول كما كان.`, '');
    if (R.portal.emptySeries) add(`**مسلسلات في البوابة بلا أي حلقة:** ${n(R.portal.emptySeries)}${R.portal.emptySeriesSamples.length ? ` (مثل ${R.portal.emptySeriesSamples.map((x) => `«${x}»`).join('، ')})` : ''}.`, '');
    if (R.portal.merged.length) {
      add(`### حلقات مدموجة كنُسخ من مجلدات مختلفة (${n(R.portal.merged.length)} مسلسل)`, '');
      add('منذ القرار غ (2026-12-04) لا تدمج البوابة ملفين من مجلدين مختلفين في حلقة واحدة. **كل ما يظهر هنا بقية من قبل التعديل تنتظر «مزامنة كاملة»، أو خلل يُراجع.**', '');
      add(table(['المسلسل', 'القسم', 'حلقات فيها دمج', 'ملفات مدموجة', 'مثال'], R.portal.merged.slice(0, 30).map((t) => [`«${t.name ?? t.title}»`, `«${t.sectionName ?? t.section}»`, n(t.episodes), n(t.files), t.sample.slice(0, 2).map(code).join('<br>')])));
    }
    if (R.portal.stale) add(`**ملفات في قاعدة البوابة لم يُعِدها Jellyfin لهذا الفحص:** ${n(R.portal.stale)} (تُحذف مع المزامنة الكاملة التالية إن كانت اختفت فعلاً).`, '');
    add('### آخر تشغيلات المزامنة', '');
    add(table(['#', 'النوع', 'المصدر', 'بدأت', 'الحالة', 'شوهد / تغيّر / حُذف', 'الرسالة'], R.portal.runs.map((r) => [n(r.id), r.kind, r.source, when(r.startedAt * 1000), r.status, `${n(r.seen)} / ${n(r.changed)} / ${n(r.removed)}`, r.message ? code(r.message.slice(0, 300)) : '—'])));
  }

  // ---------------- 6. the server
  add('## 6. صحة السيرفر والبيئة', '');
  const S = R.server;
  add(table(['الشيء', 'الحالة'], [
    ['Jellyfin', R.jellyfin.error ? `**لا يرد:** ${R.jellyfin.error}` : `يعمل، النسخة ${R.jellyfin.version ?? '?'}`],
    ['فحص مكتبة Jellyfin', R.jellyfin.scan ? (R.jellyfin.scan.running ? `**جارٍ الآن** (${R.jellyfin.scan.progress ?? '?'}%)` : `متوقف. آخر فحص: بدأ ${R.jellyfin.scan.lastStart ?? '—'}، انتهى ${R.jellyfin.scan.lastEnd ?? '—'} (${R.jellyfin.scan.lastStatus ?? '—'})`) : '—'],
    ['الخلفية (مباشرة)', S.backend], ['البوابة عبر Nginx', S.nginx],
    ...S.services.map((x) => [`خدمة ${x.name}`, `${x.status}${x.startType ? `، ${x.startType}` : ''}`]),
  ]));
  if (S.jellyfinDirs.length) {
    add('### مجلدات Jellyfin وأحجامها (لقرار النسخ الاحتياطي)', '');
    add(table(['المجلد', 'المسار', 'الحجم', 'ملفات'], S.jellyfinDirs.map((d) => [d.label, code(d.path), d.error ? `تعذّر: ${d.error}` : `${d.partial ? 'أكثر من ' : ''}${bytes(d.bytes)}`, d.error ? '—' : n(d.files)])));
  }
  add('### الأقراص', '');
  add(table(['القرص', 'الحجم', 'الفارغ'], S.disks.map((d) => [code(d.path), d.error ? `تعذّر: ${d.error}` : bytes(d.total), d.error ? '—' : `${bytes(d.free)} (${pct(d.free, d.total)})`])));

  // ---------------- appendix
  add('## ملحق: ما تعذّرت قراءته وما لم يُدخَل', '');
  add(R.errors.length ? table(['أين', 'الخطأ'], R.errors.slice(0, 100).map((e) => [code(e.where), code(e.error)])) : 'لم يتعذّر شيء.\n');
  if (R.errors.length > 100) add(`والباقي (${n(R.errors.length - 100)}) في \`full-audit.json\`.`, '');
  const skipped = Object.entries(R.skippedDirs).sort((a, b) => b[1] - a[1]);
  if (skipped.length) add(`**مجلدات النظام التي لم يدخلها المسح:** ${skipped.map(([k, v]) => `${code(k)} (${n(v)})`).join('، ')}.`, '');
  const unsup = Object.entries(R.unsupportedExt).sort((a, b) => b[1] - a[1]);
  if (unsup.length) add(`**امتدادات لا يقرؤها Jellyfin أو تنزيلات ناقصة (في كل ما مُسح):** ${unsup.map(([k, v]) => `${code(`.${k}`)} (${n(v)})`).join('، ')}.`, '');
  return L.join('\n').replace(/\n{3,}/g, '\n\n') + '\n';
}
