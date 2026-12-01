// T023 — Arabic text normalisation and light stemming for search (FR-003, SC-010).
//
// The same functions run on titles when the catalogue is indexed and on what a subscriber types,
// otherwise the two would never match. The rules are written out in data-model.md, section
// "البحث: التطبيع والجذوع" (decision d3), and every example there is a test case.

// Harakat, superscript alef, Quranic marks, and tatweel ("كــــوميديا").
const DIACRITICS = /[ً-ٰٟۖ-ۭـ]/g;
// Invisible direction and joining marks often found in file names: removed, not turned into spaces,
// so they never split a word in two.
const INVISIBLE = /[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g;
const LETTER_MAP: Record<string, string> = {
  'أ': 'ا', 'إ': 'ا', 'آ': 'ا', 'ٱ': 'ا',
  'ة': 'ه',
  'ى': 'ي',
  'ؤ': 'و',
  'ئ': 'ي',
  // Persian keyboard forms that look the same to a reader.
  'ی': 'ي', 'ک': 'ك',
};
const LETTERS = new RegExp(`[${Object.keys(LETTER_MAP).join('')}]`, 'g');
const EASTERN_DIGITS = /[٠-٩۰-۹]/g;
const NOT_WORD = /[^\p{L}\p{N}]+/gu;

/** Lower-case, no diacritics, unified letters and digits, words separated by single spaces. */
export function normalize(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(INVISIBLE, '')
    .replace(DIACRITICS, '')
    .replace(LETTERS, (c) => LETTER_MAP[c] ?? c)
    .replace(EASTERN_DIGITS, (d) => {
      const c = d.charCodeAt(0);
      return String(c >= 0x06f0 ? c - 0x06f0 : c - 0x0660);
    })
    .replace(NOT_WORD, ' ')
    .trim();
}

export function words(text: string | null | undefined): string[] {
  const n = normalize(text);
  return n ? n.split(' ') : [];
}

const ARABIC_WORD = /^[ء-ي]+$/;
const MIN_STEM = 3;
const PREFIXES = ['وال', 'بال', 'فال', 'كال', 'لل', 'ال'];
// Longest first, so "يات" is tried before "ات".
const SUFFIXES = ['يات', 'ات', 'ون', 'ين', 'ان', 'يه', 'يا', 'ها', 'ه', 'ي', 'ا'];

/**
 * Light stem of one normalised word: at most one prefix and one suffix removed, never leaving
 * fewer than 3 letters. Only Arabic words of 4+ letters. Returns null when nothing changes.
 *   كوميديا -> كوميد    كوميديه -> كوميد    الافلام -> افلام    مسلسلات -> مسلسل
 */
export function stem(word: string): string | null {
  if (word.length < MIN_STEM + 1 || !ARABIC_WORD.test(word)) return null;
  let s = word;
  for (const p of PREFIXES) {
    if (s.startsWith(p) && s.length - p.length >= MIN_STEM) {
      s = s.slice(p.length);
      break;
    }
  }
  for (const x of SUFFIXES) {
    if (s.endsWith(x) && s.length - x.length >= MIN_STEM) {
      s = s.slice(0, -x.length);
      break;
    }
  }
  return s === word ? null : s;
}

/**
 * Text stored in titles.search_text and download_files.search_text: the normalised words of all
 * parts, then the stems that differ from the words. Each word appears once.
 */
export function searchText(...parts: (string | number | null | undefined)[]): string {
  const ws = words(parts.filter((p) => p !== null && p !== undefined && p !== '').join(' '));
  const out = new Set(ws);
  for (const w of ws) {
    const s = stem(w);
    if (s) out.add(s);
  }
  return [...out].join(' ');
}

export const MAX_QUERY_CHARS = 60;
export const MAX_QUERY_WORDS = 8;

/**
 * FTS5 MATCH expression for what the subscriber typed, or null if nothing searchable is left.
 * Every word must match, either as typed or by its stem, as a prefix (results while typing):
 *   "مسلسل تركي"  ->  "مسلسل"* AND ("تركي"* OR "ترك"*)
 * normalize() leaves only letters, digits and spaces, so no FTS5 syntax can get through.
 */
export function matchQuery(input: string | null | undefined): string | null {
  const ws = words((input ?? '').slice(0, MAX_QUERY_CHARS * 2))
    .join(' ')
    .slice(0, MAX_QUERY_CHARS)
    .split(' ')
    .filter(Boolean)
    .slice(0, MAX_QUERY_WORDS);
  if (!ws.length) return null;
  return ws
    .map((w) => {
      const s = stem(w);
      return s ? `("${w}"* OR "${s}"*)` : `"${w}"*`;
    })
    .join(' AND ');
}

/**
 * Key that groups requests for the same title (requests.title_key, FR-1102): stems in place of
 * words, each once, sorted, so "مسلسل الأخوة" and "الاخوه مسلسل" give the same key.
 */
export function requestKey(text: string | null | undefined): string {
  return [...new Set(words(text).map((w) => stem(w) ?? w))].sort().join(' ');
}
