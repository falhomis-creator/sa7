// T129.1 — Reading an uploaded list of cards (decision ق-11.4): one card on each line.
//
// A card is 3 to 64 visible ASCII characters with no space inside: what a hotspot card is. Anything
// else on a line (a space in the middle, a letter that is not ASCII, an invisible mark pasted with
// it) is counted as invalid and never stored, so no card can sit in the stock looking like another
// one. A card written twice in the same text counts once.

export const CODE_MIN = 3;
export const CODE_MAX = 64;
/** Cards in one upload. */
export const UPLOAD_MAX_CARDS = 20_000;
/** Lines shown back to the owner as examples of what was refused or already there. */
export const SAMPLES_MAX = 10;
const SAMPLE_CLIP = 40;

const CODE = new RegExp(`^[\\x21-\\x7e]{${CODE_MIN},${CODE_MAX}}$`);

export const isCode = (s: string): boolean => CODE.test(s);

export interface ParsedCodes {
  /** Lines that are not empty. */
  lines: number;
  /** The cards, each once, in the order of the text. */
  codes: string[];
  /** Lines that repeat a card already read from this text. */
  repeated: number;
  invalid: number;
  /** The first refused lines: where they are and how they start. */
  invalidSamples: { line: number; text: string }[];
}

/** What a refused line shows as: clipped, with anything that is not a visible character as "?". */
const shown = (s: string): string => [...s].slice(0, SAMPLE_CLIP).map((c) => (/[\p{L}\p{N}\p{P}\p{S} ]/u.test(c) ? c : '?')).join('');

export function parseCodes(text: string): ParsedCodes {
  const out: ParsedCodes = { lines: 0, codes: [], repeated: 0, invalid: 0, invalidSamples: [] };
  const seen = new Set<string>();
  // trim() below also takes the byte-order mark a Windows editor puts before the first line
  const rows = text.split(/\r\n|\n|\r/);
  for (let i = 0; i < rows.length; i++) {
    const line = (rows[i] as string).trim();
    if (line === '') continue;
    out.lines++;
    if (!isCode(line)) {
      out.invalid++;
      if (out.invalidSamples.length < SAMPLES_MAX) out.invalidSamples.push({ line: i + 1, text: shown(line) });
    } else if (seen.has(line)) out.repeated++;
    else {
      seen.add(line);
      out.codes.push(line);
    }
  }
  return out;
}
