// Guards of the batch script and of jf-twins.mjs (decisions ض and ز, owner 2026-12-04).
//
// What happened on 2026-12-03: the two Turkish libraries of batch 7 were each created twice, one
// thousandth of a second apart. Jellyfin does not refuse a second library with a name that
// exists: it adds a number to the name (LibraryManager.AddVirtualFolder: "name2"). Two libraries
// of one kind on the same folders hold the SAME items (an item's id comes from its path), so the
// portal moved every title back and forth between two sections.
//
// Pure functions: the scripts do the asking and the stopping.

/**
 * The folders of a would-be series library folder that are named like SEASONS ("S5", "Season 2",
 * "الموسم الثاني"). Jellyfin takes every folder directly inside a library folder as a series: a
 * folder that holds a series' seasons directly ("وادي الذئاب\\مترجم\\S5 ... S10") would give six
 * series named S5 to S10. A number alone is not counted: year folders are numbers.
 * (\u0645\u0648\u0633\u0645 and \u062c\u0632\u0621 below are the Arabic words for season and part.)
 */
export function seasonNamedFolders(names) {
  return names.filter((n) => {
    const t = String(n).trim().replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660));
    // the whole name is the mark: "S5", "Season 02", "الموسم 2", "الجزء الثاني". A series called "… الموسم الثاني" is a series.
    return /^(?:s|se|season|saison)[\s._-]*\d{1,2}$/i.test(t) || /^(?:\u0627\u0644)?(?:\u0645\u0648\u0633\u0645|\u062c\u0632\u0621)\s+(?:\d{1,2}|[\u0621-\u064a]{3,8})$/.test(t);
  });
}

/** True when a folder must not become a series library's folder as it is: half of its folders or more are seasons. */
export function holdsSeasonsDirectly(names) {
  const seasons = seasonNamedFolders(names).length;
  return seasons > 0 && seasons * 2 >= names.length;
}

/** A path as Jellyfin and the plan write it, for comparing: one kind of separator, no ending one, lower case. */
export const samePath = (p) => String(p).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

const kindOf = (lib) => lib.CollectionType ?? 'mixed';
const folderSet = (lib) => [...new Set((lib.Locations ?? []).map(samePath))].sort();
const sameSet = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * Libraries whose name is another library's name followed by a number, as Jellyfin names a second
 * library created with a name that exists. sameFolders: its folders are exactly the other's.
 */
export function numberedTwins(libs) {
  const out = [];
  for (const twin of libs) {
    for (const original of libs) {
      const name = original.Name ?? '';
      if (!name || !(twin.Name ?? '').startsWith(name)) continue; // (itself: no number follows)
      // Jellyfin's first number is 2 ("<name>2", then 3 ...)
      const number = twin.Name.slice(name.length);
      if (!/^[1-9]\d*$/.test(number) || Number(number) < 2) continue;
      out.push({
        original: name,
        twin: twin.Name,
        sameKind: kindOf(original) === kindOf(twin),
        sameFolders: sameSet(folderSet(original), folderSet(twin)),
      });
    }
  }
  return out;
}

/** Two libraries of the same kind on the very same folder: each pair once, with the folders they share. */
export function sharedFolders(libs) {
  const out = [];
  for (let i = 0; i < libs.length; i += 1) {
    for (let j = i + 1; j < libs.length; j += 1) {
      const [a, b] = [libs[i], libs[j]];
      if (kindOf(a) !== kindOf(b)) continue;
      const mine = new Set(folderSet(a));
      const folders = folderSet(b).filter((p) => mine.has(p));
      if (folders.length) out.push({ a: a.Name, b: b.Name, kind: kindOf(a), folders });
    }
  }
  return out;
}

/**
 * May the library `remove` be taken out of Jellyfin as the numbered twin of `keep`? Every reason
 * why not, in words; an empty list means yes. Nothing but an exact twin passes: a name that is
 * the other's name and a number, the same kind, exactly the same folders, and no scan running.
 */
export function twinRemovalProblems(libs, keep, remove, { scanning = false } = {}) {
  const problems = [];
  const k = libs.find((l) => l.Name === keep);
  const r = libs.find((l) => l.Name === remove);
  if (!k) problems.push(`the library to keep, "${keep}", is not in Jellyfin`);
  if (!r) problems.push(`the library to remove, "${remove}", is not in Jellyfin`);
  if (!/^\d+$/.test(remove.startsWith(keep) ? remove.slice(keep.length) : '')) problems.push(`"${remove}" is not "${keep}" followed by a number`);
  if (k && r) {
    if (kindOf(k) !== kindOf(r)) problems.push(`the kinds differ: "${keep}" is ${kindOf(k)}, "${remove}" is ${kindOf(r)}`);
    const [kf, rf] = [folderSet(k), folderSet(r)];
    if (!kf.length) problems.push(`"${keep}" has no folders`);
    if (!sameSet(kf, rf)) {
      const onlyRemove = rf.filter((p) => !kf.includes(p));
      const onlyKeep = kf.filter((p) => !rf.includes(p));
      problems.push(`the folders differ: ${onlyRemove.length} only in "${remove}"${onlyRemove.length ? ` (${onlyRemove[0]})` : ''}, ${onlyKeep.length} only in "${keep}"${onlyKeep.length ? ` (${onlyKeep[0]})` : ''}`);
    }
  }
  if (scanning) problems.push('a library scan is running: wait for it to finish');
  return problems;
}

/**
 * After the scan, one folder of a library on its own: the files on the NAS under it and how many
 * of them Jellyfin read. folders: the audit's rows of a library (match.folders: path, nas,
 * inJellyfin), one per folder directly inside a library folder.
 */
export function filesUnder(folders, location) {
  const at = `${samePath(location)}\\`;
  const under = folders.filter((f) => `${samePath(f.path)}\\`.startsWith(at));
  return { folders: under.length, nas: under.reduce((n, f) => n + f.nas, 0), read: under.reduce((n, f) => n + f.inJellyfin, 0) };
}

/**
 * The lock file of a script that must run alone. text: what the file holds now (null: no file).
 * Returns { free: true } or { free: false, pid, since } when the copy that wrote it still runs.
 * A file left by a copy that is gone (closed window, restart) does not hold the lock.
 */
export function lockHolder(text, isAlive) {
  if (text === null) return { free: true, stale: false };
  let held = null;
  try {
    held = JSON.parse(text);
  } catch {
    // a file cut short while being written: nobody holds it
  }
  const pid = Number(held?.pid);
  if (!Number.isInteger(pid) || pid <= 0 || !isAlive(pid)) return { free: true, stale: true };
  return { free: false, pid, since: held.since ?? null };
}

/** The least share of a library's NAS files Jellyfin must have read for a batch to pass. */
export const READ_SHARE_MIN = 0.9;

/**
 * After the scan: the library's files on the NAS (of the kind it plays) against what Jellyfin read.
 * 'fail' below READ_SHARE_MIN or when nothing was read; 'warn' when some files are missing
 * (a second part of a split film, a name that starts with a dot: the full audit says which);
 * 'pass' when every file was read. A library with no file of its kind on the NAS is a 'fail' too.
 */
export function readVerdict(nas, read) {
  const missing = nas - read; // (below zero when files left the NAS after the scan: a pass)
  const text = `${read} of ${nas} files on the NAS read by Jellyfin`;
  if (nas <= 0) return { level: 'fail', missing: 0, text: 'no file of its kind found in its folders on the NAS' };
  if (read / nas < READ_SHARE_MIN) return { level: 'fail', missing, text: `${text}: ${missing} missing (${Math.round((missing / nas) * 100)}%)` };
  if (missing > 0) return { level: 'warn', missing, text: `${text}: ${missing} missing` };
  return { level: 'pass', missing: 0, text };
}
