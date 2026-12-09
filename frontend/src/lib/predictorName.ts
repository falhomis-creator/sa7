// T134 (FR-1616; ق-11.108): the predictor's name. Asked in the prediction sheet, 2 to 40 letters once
// cleaned as the backend cleans it (one form of each letter, no control or invisible format
// characters, the spaces made one and trimmed), and kept in this browser so the next match fills it.
// Storage may be missing or full (a private window): then the name is simply asked again.

export const NAME_MIN = 2;
export const NAME_MAX = 40;
const KEY = 'sa7.predictorName';

export function cleanName(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** The cleaned name's length in letters, as the backend counts it. */
export const nameLength = (raw: string): number => [...cleanName(raw)].length;
export const nameOk = (raw: string): boolean => nameLength(raw) >= NAME_MIN && nameLength(raw) <= NAME_MAX;

export function readName(): string | null {
  try {
    const v = window.localStorage.getItem(KEY);
    return v && nameOk(v) ? cleanName(v) : null;
  } catch {
    return null;
  }
}

export function keepName(name: string): void {
  try {
    window.localStorage.setItem(KEY, cleanName(name));
  } catch {
    // no storage here: asked again next time
  }
}
