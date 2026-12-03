// T099 — Arabic names for teams and competitions (FR-403, table name_map). The admin keeps the
// dictionary; a name not in it is shown as the source gives it.
// Case is ignored in every alphabet. SQLite's NOCASE folds only A-Z, so the admin routes (T101)
// also check for duplicates with nameKey, not with the UNIQUE constraint alone.

export type NameKind = 'team' | 'competition';

export interface NameRow {
  kind: NameKind;
  source: string;
  nameAr: string;
}

/** What a source name is looked up by: one form of each letter, spaces trimmed and collapsed,
 *  case ignored. */
export const nameKey = (s: string): string => s.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();

export class NameMap {
  private readonly map = new Map<string, string>();

  constructor(rows: Iterable<NameRow>) {
    for (const r of rows) {
      const ar = r.nameAr.trim();
      if (ar) this.map.set(`${r.kind}\u0000${nameKey(r.source)}`, ar);
    }
  }

  /** Whether the dictionary has an Arabic name for it (the admin's list of missing names, T101). */
  has(kind: NameKind, source: string): boolean {
    return this.map.has(`${kind}\u0000${nameKey(source)}`);
  }

  /** The Arabic name, or the source's own (trimmed) when the dictionary has none. */
  ar(kind: NameKind, source: string): string {
    return this.map.get(`${kind}\u0000${nameKey(source)}`) ?? source.trim();
  }
}
