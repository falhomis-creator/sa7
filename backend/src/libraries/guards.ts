// Decision ق-05 — the guards of deploy/verify/lib/library-guards.mjs, for the backend.
//
// The batch script (jf-libraries.mjs) and the admin panel ("ربط ومزامنة") both add a folder to a
// Jellyfin library, and both must refuse the same things. The script runs on the server from the
// sources, the backend from its build, so the rules are written twice, in the same words, and
// tests/unit/library-link-guards.test.ts runs the two on the same cases: one may not change
// without the other.
//
// What happened on 2026-12-03 and why these exist: see library-guards.mjs.

import { readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';

export interface LibraryLike {
  Name?: string | null;
  CollectionType?: string | null;
  Locations?: string[] | null;
}

/** A path as Jellyfin and the plan write it, for comparing: one kind of separator, no ending one, lower case. */
export const samePath = (p: string): string => String(p).replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();

const kindOf = (lib: LibraryLike): string => lib.CollectionType ?? 'mixed';
const folderSet = (lib: LibraryLike): string[] => [...new Set((lib.Locations ?? []).map(samePath))].sort();
const sameSet = (a: string[], b: string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** The same folder, or one inside the other. */
export function related(a: string, b: string): boolean {
  const [x, y] = [samePath(a), samePath(b)];
  return x === y || x.startsWith(`${y}\\`) || y.startsWith(`${x}\\`);
}

/** Libraries named like another with a number after it ("<name>2": Jellyfin's name for a library created twice). */
export function numberedTwins(libs: readonly LibraryLike[]): { original: string; twin: string; sameKind: boolean; sameFolders: boolean }[] {
  const out = [];
  for (const twin of libs) {
    for (const original of libs) {
      const name = original.Name ?? '';
      if (!name || !(twin.Name ?? '').startsWith(name)) continue;
      const number = (twin.Name as string).slice(name.length);
      if (!/^[1-9]\d*$/.test(number) || Number(number) < 2) continue;
      out.push({ original: name, twin: twin.Name as string, sameKind: kindOf(original) === kindOf(twin), sameFolders: sameSet(folderSet(original), folderSet(twin)) });
    }
  }
  return out;
}

/** Two libraries of the same kind on the very same folder. */
export function sharedFolders(libs: readonly LibraryLike[]): { a: string; b: string; kind: string; folders: string[] }[] {
  const out = [];
  for (let i = 0; i < libs.length; i += 1) {
    for (let j = i + 1; j < libs.length; j += 1) {
      const [a, b] = [libs[i] as LibraryLike, libs[j] as LibraryLike];
      if (kindOf(a) !== kindOf(b)) continue;
      const mine = new Set(folderSet(a));
      const folders = folderSet(b).filter((p) => mine.has(p));
      if (folders.length) out.push({ a: a.Name ?? '', b: b.Name ?? '', kind: kindOf(a), folders });
    }
  }
  return out;
}

/** Folders whose whole name is a season mark: "S5", "Season 02", the Arabic for "season 2" or "part two". */
export function seasonNamedFolders(names: readonly string[]): string[] {
  return names.filter((n) => {
    const t = String(n).trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
    return /^(?:s|se|season|saison)[\s._-]*\d{1,2}$/i.test(t) || /^(?:ال)?(?:موسم|جزء)\s+(?:\d{1,2}|[ء-ي]{3,8})$/.test(t);
  });
}

/** True when a folder must not become a series library's folder as it is: half of its folders or more are seasons. */
export function holdsSeasonsDirectly(names: readonly string[]): boolean {
  const seasons = seasonNamedFolders(names).length;
  return seasons > 0 && seasons * 2 >= names.length;
}

// ------------------------------------------------------------------ the lock shared with the batch script

export interface LockState {
  free: boolean;
  stale?: boolean;
  pid?: number;
  since?: string | null;
}
/** Who holds the lock file (text: what it holds now; null: no file). As lockHolder() of the script. */
export function lockHolder(text: string | null, isAlive: (pid: number) => boolean): LockState {
  if (text === null) return { free: true, stale: false };
  let held: { pid?: unknown; since?: unknown } | null = null;
  try {
    held = JSON.parse(text) as { pid?: unknown; since?: unknown } | null;
  } catch {
    // a file cut short while being written: nobody holds it
  }
  const pid = Number(held?.pid);
  if (!Number.isInteger(pid) || pid <= 0 || !isAlive(pid)) return { free: true, stale: true };
  return { free: false, pid, since: (held?.since as string | undefined) ?? null };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0); // asks only whether the process is there
    return true;
  } catch (e) {
    return (e as { code?: string }).code === 'EPERM';
  }
};

/**
 * logs\verify\jf-libraries.lock, the very file jf-libraries.mjs takes with --apply: while the panel
 * changes a library the script refuses to start, and the other way round.
 * take() returns null when taken, or who holds it. release() removes it only if it is ours.
 */
export class LibrariesLock {
  private readonly file: string;
  private readonly isAlive: (pid: number) => boolean;
  private readonly pid: number;

  constructor(file: string, isAlive: (pid: number) => boolean = alive, pid: number = process.pid) {
    this.file = file;
    this.isAlive = isAlive;
    this.pid = pid;
  }

  private read(): string | null {
    try {
      return readFileSync(this.file, 'utf8');
    } catch {
      return null;
    }
  }

  take(what: string, nowMs: number): LockState | null {
    mkdirSync(path.dirname(this.file), { recursive: true });
    const mine = JSON.stringify({ pid: this.pid, since: new Date(nowMs).toISOString(), batch: what });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        writeFileSync(this.file, mine, { flag: 'wx' });
        return null;
      } catch (e) {
        if ((e as { code?: string }).code !== 'EEXIST') throw e;
      }
      const held = lockHolder(this.read(), this.isAlive);
      if (!held.free) return held;
      rmSync(this.file, { force: true }); // left by a copy that is gone
    }
    return { free: false };
  }

  release(): void {
    const held = lockHolder(this.read(), (pid) => pid === this.pid);
    if (!held.free) rmSync(this.file, { force: true });
  }
}
