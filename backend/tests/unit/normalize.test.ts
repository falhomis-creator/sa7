import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { matchQuery, normalize, requestKey, searchText, stem, words } from '../../src/db/normalize.js';

describe('normalize', () => {
  it.each([
    ['tatweel', 'كــــوميديا', 'كوميديا'],
    ['harakat', 'إِخْوَة', 'اخوه'],
    ['shadda and tanween', 'مُحَمَّدٌ', 'محمد'],
    ['hamza forms of alef', 'أحمد إبراهيم آدم ٱلله', 'احمد ابراهيم ادم الله'],
    ['taa marbuta', 'مدرسة', 'مدرسه'],
    ['alef maqsura', 'مصطفى', 'مصطفي'],
    ['hamza on waw and yaa', 'مؤمن قائد', 'مومن قايد'],
    ['superscript alef', 'هٰذا', 'هذا'],
    ['lam-alef ligature (NFKC)', 'ﻻ', 'لا'],
    ['Persian yeh and keheh', 'کتابی', 'كتابي'],
    ['Arabic-Indic digits', 'فيلم ٢٠٢٤', 'فيلم 2024'],
    ['Persian digits', '۱۹۹۸', '1998'],
    ['Latin is lower-cased', 'The Dark KNIGHT', 'the dark knight'],
    ['punctuation and file-name separators', 'باب.الحارة_ج2 (2006) - [HD]', 'باب الحاره ج2 2006 hd'],
    ['direction marks do not split words', 'مسل\u200Fسل\u200E', 'مسلسل'],
    ['spaces collapse', '   سهرة   \t كوميدية \n ', 'سهره كوميديه'],
  ])('%s', (_label, input, expected) => {
    expect(normalize(input)).toBe(expected);
  });

  it('returns an empty string for nothing', () => {
    expect(normalize('')).toBe('');
    expect(normalize(null)).toBe('');
    expect(normalize('ـــ ،؟!')).toBe('');
    expect(words('  ')).toEqual([]);
  });
});

describe('stem', () => {
  it.each([
    ['كوميديا', 'كوميد'],
    ['كوميديه', 'كوميد'],
    ['الافلام', 'افلام'],
    ['مسلسلات', 'مسلسل'],
    ['اخوه', 'اخو'],
    ['والمسلسلات', 'مسلسل'],
    ['بالعربيه', 'عرب'],
    ['المصريين', 'مصري'], // one prefix and one suffix only; "مصري" itself stems to "مصر"
    ['مصري', 'مصر'],
    ['تركيا', 'ترك'],
    ['تركي', 'ترك'],
  ])('%s -> %s', (word, expected) => {
    expect(stem(word)).toBe(expected);
  });

  it('leaves short, Latin, numeric and unchanged words alone', () => {
    expect(stem('فيلم')).toBeNull(); // no prefix or suffix
    expect(stem('حرب')).toBeNull(); // 3 letters
    expect(stem('comedy')).toBeNull();
    expect(stem('2024')).toBeNull();
    expect(stem('ج2')).toBeNull();
  });

  it('never leaves fewer than 3 letters', () => {
    expect(stem('الله')).toBe('الل'); // "ال" would leave 2, so only the suffix goes
    expect(stem('بنات')).toBeNull(); // "ات" would leave 2
  });
});

describe('searchText', () => {
  it('lists the words, then their stems, each once', () => {
    expect(searchText('سهرة كوميدية', 'Comedy Night', 2024)).toBe('سهره كوميديه comedy night 2024 سهر كوميد');
    expect(searchText('كوميديا كوميدية')).toBe('كوميديا كوميديه كوميد');
  });
  it('skips missing parts', () => {
    expect(searchText('فيلم', null, undefined, '')).toBe('فيلم');
  });
});

describe('matchQuery', () => {
  it('builds a prefix match per word, with the stem as an alternative', () => {
    expect(matchQuery('كوميديا')).toBe('("كوميديا"* OR "كوميد"*)');
    expect(matchQuery('مسلسل تركي')).toBe('"مسلسل"* AND ("تركي"* OR "ترك"*)');
    expect(matchQuery('كو')).toBe('"كو"*');
  });
  it('lets no FTS5 syntax through', () => {
    expect(matchQuery('"a" OR b* NEAR(c) -d ^e')).toBe('"a"* AND "or"* AND "b"* AND "near"* AND "c"* AND "d"* AND "e"*');
  });
  it('returns null when nothing searchable is left', () => {
    expect(matchQuery('')).toBeNull();
    expect(matchQuery('؟؟ ...')).toBeNull();
  });
  it('limits the length of the query', () => {
    const q = matchQuery(Array.from({ length: 20 }, (_, i) => `w${i}`).join(' ')) ?? '';
    expect(q.split(' AND ')).toHaveLength(8);
    // The typed text is cut at 60 characters; the query holds that word and its stem.
    expect(matchQuery('ب'.repeat(500))).toBe(`"${'ب'.repeat(60)}"*`);
  });
});

describe('requestKey', () => {
  it('groups the same title written differently', () => {
    expect(requestKey('مسلسل الأخوة')).toBe(requestKey('الاخوه   مسلسل'));
    expect(requestKey('مسلسل الإخْوَة!')).toBe(requestKey('مسلسل الاخوة'));
    expect(requestKey('مسلسل الأخوة')).not.toBe(requestKey('مسلسل الحفرة'));
  });
});

describe('search through the real titles_fts index (US1 scenario 6)', () => {
  const db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec(`INSERT INTO sync_runs (kind, source) VALUES ('full', 'boot');
    INSERT INTO sections (jf_id, jf_name, kind, status) VALUES ('${'a'.repeat(32)}', 'أفلام', 'movies', 'active');`);
  const add = db.prepare(`INSERT INTO titles (jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run)
                          VALUES (?, 1, 'movie', ?, ?, 0, ?, 1)`);
  const names = ['فيلم كــــوميديا رمضان', 'سهرة كوميدية', 'دراما الأخوة', 'المسلسلات التركية المدبلجة', 'Comedy Nights', 'رعب في الليل'];
  names.forEach((n, i) => add.run(String(i).padStart(32, '0'), n, n, searchText(n)));
  const find = (q: string): string[] => {
    const m = matchQuery(q);
    if (!m) return [];
    return (db.prepare('SELECT t.name FROM titles_fts f JOIN titles t ON t.id = f.rowid WHERE titles_fts MATCH ? ORDER BY t.name').all(m) as {
      name: string;
    }[]).map((r) => r.name);
  };

  it('"كوميديا" also finds "كــــوميديا" and "كوميدية"', () => {
    expect(find('كوميديا')).toEqual(['سهرة كوميدية', 'فيلم كــــوميديا رمضان']);
  });
  it('works with hamza, taa marbuta and diacritics in the query', () => {
    expect(find('الإِخْوَة')).toEqual(['دراما الأخوة']);
    expect(find('الاخوه')).toEqual(['دراما الأخوة']);
  });
  it('matches plural and adjective forms', () => {
    expect(find('مسلسل تركي')).toEqual(['المسلسلات التركية المدبلجة']);
  });
  it('matches while typing and ignores case', () => {
    expect(find('كوم')).toEqual(['سهرة كوميدية', 'فيلم كــــوميديا رمضان']);
    expect(find('COMEDY')).toEqual(['Comedy Nights']);
  });
  it('requires every word', () => {
    expect(find('كوميديا رعب')).toEqual([]);
  });
});

// data-model.md is the reference: its example table must hold for the code.
const DOC = new URL('../../../specs/001-sa7-portal/data-model.md', import.meta.url);
describe.skipIf(!existsSync(DOC))('examples in data-model.md', () => {
  const doc = existsSync(DOC) ? readFileSync(DOC, 'utf8') : '';
  const start = doc.indexOf('| المدخل | المطبَّع | الجذع |');
  const lines = doc.slice(start).split('\n').slice(2);
  const end = lines.findIndex((l) => !l.startsWith('|'));
  const rows = lines
    .slice(0, end === -1 ? undefined : end)
    // A cell is `value`; a stem cell that is not (e.g. "(لا جذع ...)") means no stem.
    .map((l) => l.split('|').slice(1, 4).map((c) => /^\s*`([^`]*)`\s*$/.exec(c)?.[1]));
  it('the table exists', () => {
    expect(start).toBeGreaterThan(-1);
    expect(rows.length).toBeGreaterThanOrEqual(6);
  });
  for (const [input = '', norm, st] of rows) {
    it(`${input}`, () => {
      expect(normalize(input)).toBe(norm);
      const stems = (norm ?? '').split(' ').map(stem).filter(Boolean);
      expect(stems.length ? stems.join(' ') : undefined).toBe(st);
    });
  }
});
