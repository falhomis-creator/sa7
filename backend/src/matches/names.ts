// T099, T128 — Arabic names for teams and competitions (FR-403, FR-1611; table name_map).
//
// Two dictionaries, the owner's first:
//   1. name_map: what the owner wrote in /admin. Looked up by the name exactly as the source
//      writes it (case and spacing ignored, t7).
//   2. The built-in dictionary (dictionary.ts, decision q-10): the well-known clubs, national
//      teams and competitions, shipped with the code. Looked up loosely (teamKey): "Real Madrid CF",
//      "Real Madrid" and "REAL MADRID C.F." are one team. No request to anything outside the server.
// A name in neither is shown as the source gives it (the fallback of FR-403).
// An owner's name for any spelling of a built-in team holds for every spelling of that team
// (q-10.4): he renames "Man City" once, and "Manchester City FC" follows.
// Case is ignored in every alphabet. SQLite's NOCASE folds only A-Z, so the admin routes (T101)
// also check for duplicates with nameKey, not with the UNIQUE constraint alone.

import { COMPETITIONS, TEAMS } from './dictionary.js';

export type NameKind = 'team' | 'competition';
/** Who gave the Arabic name: the owner in /admin, or the dictionary shipped with the code. */
export type NameOrigin = 'admin' | 'builtin';

export interface NameRow {
  kind: NameKind;
  source: string;
  nameAr: string;
}

/** What a source name is looked up by: one form of each letter, spaces trimmed and collapsed,
 *  case ignored. */
export const nameKey = (s: string): string => s.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();

// ------------------------------------------------------------------ the loose keys (q-10.2)
/** Letters that do not come apart into a plain letter and a mark. */
const PLAIN: Record<string, string> = { ß: 'ss', ø: 'o', æ: 'ae', œ: 'oe', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i' };

/** Marks, case and punctuation ignored: "Atlético" is "atletico", "Bodø/Glimt" is "bodo glimt",
 *  "M'gladbach" is "mgladbach". */
export function foldKey(s: string): string {
  return s
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[ßøæœłđðþı]/g, (c) => PLAIN[c] as string)
    .replace(/['’`´]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

/** What clubs put around their name and the sources write or leave out as they please. */
const AFFIXES = new Set([
  'fc', 'cf', 'afc', 'sc', 'ac', 'as', 'ss', 'ssc', 'us', 'cd', 'ud', 'rcd', 'rc', 'sv', 'vfb', 'vfl', 'tsg', 'fsv', 'sk', 'fk', 'nk', 'bk', 'if', 'kv', 'krc', 'rsc', 'kaa',
  'ca', 'cp', 'sfc', 'bc', 'acf', 'cfc', 'uc', 'sl', 'ff', 'jk', 'tc', 'bsc', 'gnk', 'club', 'calcio', 'and',
]);

/** A team's loose key: foldKey without the club affixes and the bare numbers ("1. FSV Mainz 05"
 *  is "mainz", "Brighton & Hove Albion FC" is "brighton hove albion"). A name made of nothing
 *  else keeps all of it. */
export function teamKey(s: string): string {
  const all = foldKey(s).split(' ').filter(Boolean);
  const kept = all.filter((t) => !AFFIXES.has(t) && !/^\d+$/.test(t));
  return (kept.length ? kept : all).join(' ');
}

/** Competitions keep their numbers and every word: "Ligue 1" is not "Ligue 2". */
export const looseKey = (kind: NameKind, s: string): string => (kind === 'team' ? teamKey(s) : foldKey(s));

// ------------------------------------------------------------------ the built-in dictionary
export interface BuiltinName {
  /** Its place in the dictionary: what the owner's own name for it is kept by. */
  id: number;
  kind: NameKind;
  nameAr: string;
  /** The first spelling: how the admin page lists it. */
  source: string;
}

function build(): { list: BuiltinName[]; byKey: Map<string, BuiltinName> } {
  const list: BuiltinName[] = [];
  const byKey = new Map<string, BuiltinName>();
  const add = (kind: NameKind, rows: readonly (readonly string[])[]) => {
    for (const [nameAr, ...spellings] of rows) {
      const entry: BuiltinName = { id: list.length, kind, nameAr: nameAr as string, source: spellings[0] as string };
      list.push(entry);
      for (const s of spellings) {
        // no spelling belongs to two rows of a kind (names-builtin.test.ts)
        byKey.set(`${kind}\u0000${looseKey(kind, s)}`, entry);
      }
    }
  };
  add('team', TEAMS);
  add('competition', COMPETITIONS);
  return { list, byKey };
}
const BUILT = build();

/** Every built-in name, teams first, in the dictionary's order. */
export const BUILTIN_NAMES: readonly BuiltinName[] = BUILT.list;

/** The built-in entry a source name belongs to, whatever its spelling. */
export function builtinName(kind: NameKind, source: string): BuiltinName | null {
  return BUILT.byKey.get(`${kind}\u0000${looseKey(kind, source)}`) ?? null;
}

// ------------------------------------------------------------------ both together
export interface ResolvedName {
  nameAr: string;
  origin: NameOrigin;
}

export class NameMap {
  private readonly exact = new Map<string, string>();
  /** The owner's name for a built-in entry, by the entry's id. */
  private readonly renamed = new Map<number, string>();

  /** `rows`: name_map, oldest first (of two owner's names for one built-in team, the newer holds
   *  for the spellings neither names). */
  constructor(rows: Iterable<NameRow>) {
    for (const r of rows) {
      const ar = r.nameAr.trim();
      if (!ar) continue;
      this.exact.set(`${r.kind}\u0000${nameKey(r.source)}`, ar);
      const b = builtinName(r.kind, r.source);
      if (b) this.renamed.set(b.id, ar);
    }
  }

  /** The owner's own entry for exactly this name (case and spacing ignored, t7), or null. */
  private own(kind: NameKind, source: string): string | null {
    return this.exact.get(`${kind}\u0000${nameKey(source)}`) ?? null;
  }

  /** The Arabic name and who gave it; null when neither dictionary has one. `full` is a second
   *  spelling of the same name where the source gives one (football-data's long name beside the
   *  short one): tried in the built-in dictionary after `source`. */
  resolve(kind: NameKind, source: string, full?: string | null): ResolvedName | null {
    const mine = this.own(kind, source);
    if (mine !== null) return { nameAr: mine, origin: 'admin' };
    const b = builtinName(kind, source) ?? builtinName(kind, full ?? '');
    if (!b) return null;
    const renamed = this.renamed.get(b.id);
    return renamed !== undefined ? { nameAr: renamed, origin: 'admin' } : { nameAr: b.nameAr, origin: 'builtin' };
  }

  /** Whether either dictionary has an Arabic name for it (the admin's list of missing names, T101). */
  has(kind: NameKind, source: string, full?: string | null): boolean {
    return this.resolve(kind, source, full) !== null;
  }

  /** The Arabic name, or the source's own (trimmed) when no dictionary has one. */
  ar(kind: NameKind, source: string, full?: string | null): string {
    return this.resolve(kind, source, full)?.nameAr ?? source.trim();
  }
}
