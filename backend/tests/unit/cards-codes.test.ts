// T129.1 — cards/codes.ts: an uploaded text read one card per line (decision ق-11.4).

import { describe, expect, it } from 'vitest';
import { CODE_MAX, CODE_MIN, isCode, parseCodes, SAMPLES_MAX, UPLOAD_MAX_CARDS } from '../../src/cards/codes.js';

describe('a card', () => {
  it('is 3 to 64 visible ASCII characters with no space inside', () => {
    expect([CODE_MIN, CODE_MAX]).toEqual([3, 64]);
    expect(UPLOAD_MAX_CARDS).toBe(20_000);
    for (const ok of ['123', '4821 7730'.replace(' ', ''), 'ab-12_cd.9', 'A@b!c~', '9'.repeat(64)]) expect(isCode(ok), ok).toBe(true);
    for (const bad of ['', '12', '9'.repeat(65), '12 34', '12\t34', '١٢٣٤٥', 'كرت123', 'abc\u200f', 'abc\u007f', 'a\u00e9bc']) expect(isCode(bad), JSON.stringify(bad)).toBe(false);
  });
});

describe('parseCodes', () => {
  it('reads one card per line: any line ending, the spaces around a line, empty lines and a byte-order mark left out', () => {
    const p = parseCodes('\uFEFF1111\r\n  2222  \n\n3333\r\t4444\t\n   \n');
    expect(p).toEqual({ lines: 4, codes: ['1111', '2222', '3333', '4444'], repeated: 0, invalid: 0, invalidSamples: [] });
  });

  it('counts a card written twice once, in the order of the text, and tells cards apart by their exact letters', () => {
    const p = parseCodes('b2\nabc\nABC\nabc\n1234\nabc\n1234');
    expect(p.codes).toEqual(['abc', 'ABC', '1234']);
    expect([p.lines, p.repeated, p.invalid]).toEqual([7, 3, 1]);
    expect(p.invalidSamples).toEqual([{ line: 1, text: 'b2' }]);
  });

  it('refuses a line that is not a card, and shows where it is and how it starts', () => {
    const long = 'x'.repeat(70);
    const p = parseCodes(`1111\nuser pass\n١٢٣٤\n${long}\nab\u200fcd\n2222`);
    expect(p.codes).toEqual(['1111', '2222']);
    expect([p.lines, p.invalid]).toEqual([6, 4]);
    expect(p.invalidSamples).toEqual([
      { line: 2, text: 'user pass' },
      { line: 3, text: '١٢٣٤' },
      { line: 4, text: 'x'.repeat(40) },
      { line: 5, text: 'ab?cd' },
    ]);
  });

  it('keeps only the first refused lines as examples, and counts them all', () => {
    const p = parseCodes(Array.from({ length: 25 }, (_, i) => `bad line ${i}`).join('\n'));
    expect(p.invalid).toBe(25);
    expect(p.invalidSamples).toHaveLength(SAMPLES_MAX);
    expect(p.invalidSamples[SAMPLES_MAX - 1]).toEqual({ line: SAMPLES_MAX, text: `bad line ${SAMPLES_MAX - 1}` });
  });

  it('an empty text has no line', () => {
    expect(parseCodes('')).toEqual({ lines: 0, codes: [], repeated: 0, invalid: 0, invalidSamples: [] });
    expect(parseCodes(' \n\r\n ').lines).toBe(0);
  });
});
