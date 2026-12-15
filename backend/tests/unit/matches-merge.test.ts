// T140 (ق-16.2, ق-16.8, ق-16.9) — newerView: when what the source says is written over what we hold.

import { describe, expect, it } from 'vitest';
import { newerView, type SourceView } from '../../src/matches/merge.js';

const s = (iso: string): number => Date.parse(iso) / 1000;
const NOW = s('2026-12-15T12:38:00Z');
const K = s('2026-12-14T17:30:00Z');
const OLD = s('2026-12-14T00:21:02Z');
const NEW = s('2026-12-14T21:40:00Z');
const v = (status: SourceView['status'], updatedAt: number | null = null, score: [number, number] | null = null, kickoffAt = K): SourceView => ({ kickoffAt, status, homeScore: score?.[0] ?? null, awayScore: score?.[1] ?? null, updatedAt });
const kept = (ours: SourceView, next: SourceView) => newerView(ours, next, NOW) === null;

describe('newerView', () => {
  it('an older lastUpdated is never written, whatever it says: a state, a score, a kickoff', () => {
    const ours = v('finished', NEW, [3, 0]);
    expect(kept(ours, v('scheduled', OLD))).toBe(true);
    expect(kept(ours, v('finished', OLD, [2, 0]))).toBe(true);
    expect(kept(ours, v('postponed', OLD))).toBe(true);
    expect(kept(v('scheduled', NEW), v('scheduled', OLD, null, K + 3600))).toBe(true);
    expect(kept(v('scheduled', NEW), v('finished', OLD, [1, 0]))).toBe(true);
  });

  it('forward is written: to come, playing, over; and the same state with a new score or time', () => {
    for (const [a, b] of [[null, null], [OLD, OLD], [OLD, NEW], [null, NEW], [NEW, null]] as const) {
      expect(newerView(v('scheduled', a), v('live', b, [0, 0]), NOW)).toEqual(v('live', b, [0, 0]));
      expect(newerView(v('live', a, [0, 0]), v('finished', b, [3, 0]), NOW)).toEqual(v('finished', b, [3, 0]));
    }
    expect(newerView(v('finished', OLD, [3, 0]), v('finished', NEW, [3, 1]), NOW)).toEqual(v('finished', NEW, [3, 1]));
    expect(newerView(v('scheduled', OLD), v('scheduled', NEW, null, K + 900), NOW)).toEqual(v('scheduled', NEW, null, K + 900));
  });

  it('back to "not started": not at the same kickoff, even with a newer lastUpdated or none; only for a time still to come', () => {
    for (const from of ['live', 'finished'] as const)
      for (const [a, b] of [[null, null], [OLD, OLD], [OLD, NEW], [null, NEW], [NEW, null]] as const) {
        expect(kept(v(from, a, [1, 0]), v('scheduled', b))).toBe(true);
        expect(kept(v(from, a, [1, 0]), v('scheduled', b, null, NOW))).toBe(true); // another time, gone by as well
        expect(newerView(v(from, a, [1, 0]), v('scheduled', b, null, NOW + 60), NOW)).toEqual(v('scheduled', b, null, NOW + 60));
      }
  });

  it('begun a few minutes early: its own kickoff, still to come, is no new time', () => {
    expect(kept(v('live', null, [0, 0], NOW + 120), v('scheduled', null, null, NOW + 120))).toBe(true);
  });

  it('over, then playing: only when the copy is the newer one (a correction of the source)', () => {
    for (const [a, b] of [[null, null], [OLD, OLD], [null, NEW], [NEW, null]] as const) expect(kept(v('finished', a, [1, 0]), v('live', b, [1, 0]))).toBe(true);
    expect(newerView(v('finished', OLD, [1, 0]), v('live', NEW, [1, 0]), NOW)).toEqual(v('live', NEW, [1, 0]));
  });

  it('postponed and cancelled come and go, unless the copy is older', () => {
    expect(kept(v('scheduled', OLD), v('postponed', NEW))).toBe(false);
    expect(kept(v('live', null, [0, 0]), v('cancelled', null))).toBe(false);
    expect(kept(v('postponed', OLD), v('scheduled', NEW))).toBe(false);
  });

  it('the same state without its score does not wipe ours', () => {
    expect(newerView(v('finished', OLD, [3, 0]), v('finished', NEW), NOW)).toEqual(v('finished', NEW, [3, 0]));
    expect(newerView(v('live', null, [1, 0]), { ...v('live'), homeScore: 2 }, NOW)).toEqual(v('live', null, [1, 0]));
    // another state without a score has none
    expect(newerView(v('live', OLD, [1, 0]), v('cancelled', NEW), NOW)).toEqual(v('cancelled', NEW));
  });
});
