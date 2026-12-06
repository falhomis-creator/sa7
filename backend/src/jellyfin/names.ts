// Names for the catalogue where Jellyfin's are not fit to show (found on the real library, T058).
//
// 1. Broken encodings. Old files carry Arabic that was written or read with the wrong code page:
//      A  UTF-8 read as Windows-1256: "\u0637\u00B4\u0638\u0679\u0638\u201E\u0637\u00A9" for "شيلة". Whole file names on the NAS look
//         like this, and Jellyfin takes its names from them.
//      U  UTF-8 read as Latin-1: "\u00D8\u00B4\u00D9\u008A\u00D9\u0084\u00D8\u00A9" for "شيلة" (ID3 tags).
//      L  Windows-1256 read as Latin-1: "\u00D4\u00ED\u00E1\u00C9" for "شيلة" (ID3 tags of old MP3 files).
//    Each is put back only when the result proves it: the bytes must be valid UTF-8 (A, U) or
//    come out as Arabic letters (L). Anything else is left exactly as it was. Nothing on the NAS
//    or in Jellyfin is changed: this is how the portal shows and searches the name.
// 2. Audio titles. In the shared folders the file name is the title people know; the tag is often
//    a studio's or a shop's stamp (the same "title" on hundreds of files, with a phone number), or
//    broken. So an audio title is its file name when that says something, otherwise the tag.

import { normalize } from '../db/normalize.js';

const TAH_ZAH_PAIR = /[\u0637\u0638][^\u0621-\u064A\s\d]/g;
const ARABIC = /[\u0621-\u064A]/g;
const LATIN_HIGH = /[\u0080-\u00FF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2013-\u203A\u20AC\u2122]/g;
const LETTER = /\p{L}/gu;
const count = (s: string, re: RegExp): number => s.match(re)?.length ?? 0;

/** Character -> byte for the upper half of a single-byte code page. */
function upperHalf(label: string): Map<number, number> {
  const d = new TextDecoder(label);
  const m = new Map<number, number>();
  for (let b = 0x80; b <= 0xff; b++) {
    const ch = d.decode(Uint8Array.of(b));
    const cp = ch.codePointAt(0);
    if (ch.length === 1 && cp !== undefined && cp !== 0xfffd) m.set(cp, b);
  }
  return m;
}
const CP1256 = upperHalf('windows-1256');
const CP1252 = upperHalf('windows-1252');

/** The bytes a text was made from, if every character has one in that code page (Latin-1 for the rest when allowed). */
function bytesOf(s: string, page: Map<number, number>, latin1: boolean): Uint8Array | null {
  const out = new Uint8Array(s.length);
  let n = 0;
  for (const ch of s) {
    const cp = ch.codePointAt(0) as number;
    const b = cp < 0x80 ? cp : (page.get(cp) ?? (latin1 && cp <= 0xff ? cp : undefined));
    if (b === undefined) return null;
    out[n++] = b;
  }
  return out.subarray(0, n);
}

/** Valid UTF-8 or nothing. A name cut in the middle of a letter (long file names) may lose its last letter. */
function utf8(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    for (let cut = 1; cut <= 3 && cut < bytes.length; cut++) {
      // only an unfinished letter at the very end, or right before the extension, is forgiven
      const dot = bytes.lastIndexOf(0x2e);
      for (const end of [bytes.length, dot]) {
        if (end <= cut) continue;
        try {
          const head = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, end - cut));
          return head + new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(end));
        } catch {
          // try a shorter head
        }
      }
    }
    return null;
  }
}

const mostlyArabic = (s: string): boolean => {
  const arabic = count(s, ARABIC);
  return arabic >= 2 && arabic / (count(s, LETTER) || 1) >= 0.75;
};

/** Puts back Arabic that was read with the wrong code page; any other text comes back unchanged. */
export function repairText(text: string): string {
  if (!text) return text;
  const letters = count(text, LETTER) || 1;
  const pairs = count(text, TAH_ZAH_PAIR);
  // (a quick look first; the proof is that the bytes are valid UTF-8)
  if (pairs >= 2 && pairs / letters > 0.2) {
    const bytes = bytesOf(text, CP1256, false);
    const fixed = bytes ? utf8(bytes) : null;
    if (fixed && count(fixed, ARABIC) >= 2) return fixed;
  }
  const high = count(text, LATIN_HIGH);
  if (high >= 3 && high / letters > 0.4 && count(text, ARABIC) === 0) {
    const bytes = bytesOf(text, CP1252, true);
    if (bytes) {
      const asUtf8 = utf8(bytes);
      if (asUtf8 && count(asUtf8, ARABIC) >= 2) return asUtf8;
      // Windows-1256 keeps the plain Latin letters, so accented French in capitals comes out half
      // Arabic: only a text that comes out nearly all Arabic is taken as Arabic.
      const as1256 = new TextDecoder('windows-1256').decode(bytes);
      if (mostlyArabic(as1256)) return as1256;
    }
  }
  return text;
}

/** A text whose letters were lost for good: question marks or replacement characters. */
export function isLostText(text: string): boolean {
  const lost = count(text, /[?\uFFFD]/g);
  return lost >= 3 && lost / text.length > 0.3;
}

/** File names that say nothing: recorder and messenger defaults, numbers, hashes. */
const GENERIC = /^(aud|vid|img|ptt|rec|voice|audio|track|untitled|new recording|recording)[\s._-]*\d|^[0-9a-f\s._()-]+$/i;

/** A file name as a title: no folder, no extension, its encoding put back, underscores as spaces. */
export function titleFromFile(path: string | null | undefined): string {
  const base = (path ?? '').split(/[\\/]/).pop() ?? '';
  const noExt = base.replace(/\.[A-Za-z0-9]{2,5}$/, '');
  return repairText(noExt).replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * A series' name from its folder (T058c, rule 7, owner's decision 2026-12-01): the name the
 * subscribers know. Names from the internet were wrong on the real library (an Arabic series
 * named in Hindi, another as an Italian one). Encoding put back, underscores as spaces, and a
 * metadata id the folder may carry ("[tvdbid-123]") left out. Empty when there is no folder.
 */
export function folderTitle(path: string | null | undefined): string {
  const base = (path ?? '').replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? '';
  return repairText(base)
    .replace(/\s*[[{(](?:tvdb|tmdb|imdb)(?:id)?[-=\s]*[a-z0-9]+[\]})]/gi, '')
    .replace(/_/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function saysSomething(name: string): boolean {
  return count(name, LETTER) >= 5 && !GENERIC.test(name);
}

/** The title of an audio file: its file name when that says something, otherwise its tag. */
export function audioTitle(tag: string | null | undefined, path: string | null | undefined): string {
  const file = titleFromFile(path);
  if (saysSomething(file)) return file;
  const fromTag = repairText((tag ?? '').trim());
  if (fromTag && !isLostText(fromTag)) return fromTag;
  return file || fromTag;
}

const STAMP = /\d{7,}|@|https?:|www\.|\.(com|net|org)\b|inst\s*:|twit+er|^(new|unknown|various)\s+(artists?|titles?|albums?)$|^\d{4}$/i;

/**
 * An artist or album to show beside a title, or null: lost text, a stamp (a phone number, an
 * account, a site, "New Artist", a bare year), or the same words as the tag's own title (a stamp
 * written into every field).
 */
export function credit(value: string | null | undefined, tagTitle?: string | null): string | null {
  const v = repairText((value ?? '').trim()).replace(/\s+/g, ' ').trim();
  if (!v || isLostText(v) || STAMP.test(v)) return null;
  if (tagTitle && repairText(tagTitle.trim()).replace(/\s+/g, ' ').trim() === v) return null;
  return v;
}

// Genres (T058b). On the server the genre field of shop-stamped files held the stamp itself:
// "ثري دي ماكس 775594833 شارع مازدا" on 1062 titles, "انترنت امل الشعوب" (no number) on 101.
// Owner's decision (2026-12-01): audio titles keep no genre at all (their tags are the shops'),
// films, series and clips keep theirs once repaired and cleared of stamps. A stamp without a
// number is caught by the words a shop puts in its name (compared on the normalised text).
const SHOP_WORDS = /(^| )(انترنت|انترنيت|نت|تسجيلات|استوديو|ستوديو|استديو|ستديو|موسسه|محل|محلات|شبكه|internet|studio|records)( |$)/;

/** A genre to keep, or null: lost text, a stamp, or a shop's name. Repaired and with single spaces. */
export function genreName(value: string | null | undefined): string | null {
  const v = repairText((value ?? '').trim()).replace(/\s+/g, ' ').trim();
  if (!v || isLostText(v) || STAMP.test(v) || SHOP_WORDS.test(normalize(v))) return null;
  return v;
}

/** The genres of one title: none for audio, otherwise each kept genre once (case aside, as the database compares them). */
export function genreNames(values: readonly (string | null | undefined)[] | null | undefined, audio: boolean): string[] {
  if (audio) return [];
  const out = new Map<string, string>();
  for (const g of values ?? []) {
    const v = genreName(g);
    if (v && !out.has(v.toLowerCase())) out.set(v.toLowerCase(), v);
  }
  return [...out.values()];
}

// ---- Year folders (ق-05.12, ق-07.3, ق-08) ----

/** Folders named as a year, or as a few years: "2023", "٢٠٢٤", "2021-2022", "2021 - 22". */
export function yearNamedFolders(names: readonly string[]): string[] {
  return names.filter((n) => /^(?:19|20)\d{2}(?:\s*[-_\u2013]\s*(?:(?:19|20)\d{2}|\d{2}))?$/.test(String(n).trim().replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))));
}

/** The year folder a title lies in: the nearest folder above its own that is named as a year, at most three up. */
export function folderYears(path: string | null | undefined): { from: number; to: number } | null {
  const segs = (path ?? '').split(/[\\/]+/).filter(Boolean);
  for (let i = segs.length - 2; i >= Math.max(0, segs.length - 4); i -= 1) {
    const name = segs[i] as string;
    if (!yearNamedFolders([name]).length) continue;
    const digits = name.trim().replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660));
    const from = Number(digits.slice(0, 4));
    const tail = /(\d{2,4})\s*$/.exec(digits.slice(4))?.[1];
    let to = tail === undefined ? from : tail.length === 4 ? Number(tail) : Math.floor(from / 100) * 100 + Number(tail);
    if (to < from) to = from;
    return { from, to };
  }
  return null;
}
