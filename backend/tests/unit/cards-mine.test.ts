// T129.6 — cards/mine.ts: «كروتي» and "seen" (decisions ق-11.1, ق-11.12, ق-11.23, from ق-11.57).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claimCard, type Person } from '../../src/cards/claim.js';
import { KEEP_MIN_DAYS, keepDays, markSeen, MINE_MAX, myCards } from '../../src/cards/mine.js';
import { createRound, predict, settleRound } from '../../src/cards/predict.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { AppError } from '../../src/lib/errors.js';

const T = Math.floor(Date.parse('2026-12-07T15:00:00Z') / 1000);
const DAY = 86_400;
const iso = (s: number) => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
const dev = (n: number) => `device${String(n).padStart(16, '0')}`;
const who = (n: number, o: Partial<Person> = {}): Person => ({ ip: `10.9.${n}.3`, deviceId: dev(n), device: 'android', ...o });

let db: Db;
beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db);
  const codes = Array.from({ length: 80 }, (_, i) => `('K-${String(i + 1).padStart(2, '0')}', 1, 1)`).join(', ');
  db.raw.exec(`INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي 200', 1);
    INSERT INTO card_batches (id, pool_id, lines, added, duplicates, invalid, created_at) VALUES (1, 1, 80, 80, 0, 0, 1);
    INSERT INTO cards (code, pool_id, batch_id) VALUES ${codes};
    INSERT INTO competitions (id, provider, provider_code, name, enabled) VALUES (900, 'manual', 'T', 'ودية', 1);`);
  set('cards.enabled', true);
  set('cards.repeat_block', false);
});
afterEach(() => db.close());

function set(key: string, value: unknown): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}
const draw = (p: Person, at: number, method: 'lucky' | 'treasure' = 'lucky') => {
  const r = claimCard(db, { method, poolId: 1, who: p, nowS: at });
  if (!r.ok) throw new Error(r.reason);
  return r.win;
};
/** A prediction's card for `p`, won at `at`. */
function predicted(p: Person, at: number): number {
  db.prepare("INSERT INTO matches (id, provider, provider_match_id, competition_id, home, away, kickoff_at, status, manual) VALUES (1, 'manual', 'm1', 900, 'الهلال', 'النصر', ?, 'scheduled', 1)").run(at - 3600);
  set('cards.predict.enabled', true);
  createRound(db, { matchId: 1, kind: 'score', poolId: 1, winners: 1, commit: true }, at - 7200, 'fares');
  predict(db, p, { roundId: 1, home: 1, away: 0, name: 'مشترك' }, at - 7000);
  return (settleRound(db, 1, { home: 1, away: 0 }, at, 'fares').rounds[0] as { round: { id: number } }).round.id;
}
const fails = (f: () => unknown): AppError => {
  try {
    f();
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error('did not fail');
};

describe('«كروتي»', () => {
  it('this phone\'s cards, the newest first: the way, the match, when, and whether seen; a draw is seen at once, a prediction\'s card not', () => {
    const lucky = draw(who(1), T - 2 * DAY);
    const treasure = draw(who(1), T - DAY, 'treasure');
    predicted(who(1), T - 3600);
    draw(who(2), T - 60);
    const mine = myCards(db, who(1), T);
    expect(mine.keepDays).toBe(30);
    expect(mine.items).toEqual([
      { id: 3, code: 'K-03', method: 'prediction', match: 'الهلال × النصر', raffle: null, tier: 'score', prize: 3, wonAt: iso(T - 3600), seen: false },
      { id: 2, code: treasure.code, method: 'treasure', match: null, raffle: null, tier: null, prize: null, wonAt: iso(T - DAY), seen: true },
      { id: 1, code: lucky.code, method: 'lucky', match: null, raffle: null, tier: null, prize: null, wonAt: iso(T - 2 * DAY), seen: true },
    ]);
    expect(myCards(db, who(3), T).items).toEqual([]);
  });

  it('kept for the repeat rule\'s days or 30, whichever is longer', () => {
    expect(keepDays(db)).toBe(KEEP_MIN_DAYS);
    draw(who(1), T - 29 * DAY);
    draw(who(1), T - 31 * DAY);
    expect(myCards(db, who(1), T).items).toHaveLength(1);
    // the window's edge: won exactly 30 days ago is out
    draw(who(4), T - 30 * DAY);
    expect(myCards(db, who(4), T).items).toEqual([]);
    expect(myCards(db, who(4), T - 1).items).toHaveLength(1);
    expect(myCards(db, who(1), T - 30 * DAY + 1).items).toHaveLength(2);
    set('cards.repeat_days', 45);
    expect(keepDays(db)).toBe(45);
    expect(myCards(db, who(1), T)).toMatchObject({ keepDays: 45, items: [{}, {}] });
    set('cards.repeat_days', 7);
    expect(keepDays(db)).toBe(30);
  });

  it('shown with the system off (ق-11.1)', () => {
    draw(who(1), T - 60);
    set('cards.enabled', false);
    set('cards.lucky.enabled', false);
    expect(myCards(db, who(1), T).items).toHaveLength(1);
  });

  it('by the phone\'s id only, never its address (ق-11.57): another browser on the same address sees nothing; no id: nothing', () => {
    draw(who(1), T - 120);
    // a new id on 10.9.1.3 (another subscriber given that address, or the same phone with its data cleared)
    expect(myCards(db, who(9, { ip: '10.9.1.3' }), T).items).toEqual([]);
    expect(myCards(db, who(9, { ip: '10.9.1.3', deviceId: null }), T)).toEqual({ keepDays: 30, items: [] });
    // the winner on another address keeps its own
    expect(myCards(db, who(1, { ip: '10.9.77.3' }), T).items.map((c) => c.code)).toEqual(['K-01']);
  });

  it(`at most ${MINE_MAX}`, () => {
    for (let i = 0; i < MINE_MAX + 5; i++) draw(who(1), T - 1000 + i);
    const items = myCards(db, who(1), T).items;
    expect(items).toHaveLength(MINE_MAX);
    expect(items[0]?.wonAt).toBe(iso(T - 1000 + MINE_MAX + 4));
  });
});

describe('seen', () => {
  it('marks only the cards this phone would see, once; the rest are passed over', () => {
    predicted(who(1), T - 3600);
    const other = draw(who(2), T - 60);
    db.prepare('UPDATE card_wins SET seen_at = NULL WHERE id = ?').run(other.id);
    expect(markSeen(db, who(2), { ids: [1] }, T)).toEqual({ marked: 0 });
    expect(markSeen(db, who(1), { ids: [1, 1, other.id, 99] }, T)).toEqual({ marked: 1 });
    expect(myCards(db, who(1), T).items[0]?.seen).toBe(true);
    expect(db.prepare('SELECT seen_at FROM card_wins WHERE id = 1').get()).toEqual({ seen_at: T });
    expect(markSeen(db, who(1), { ids: [1] }, T + 5)).toEqual({ marked: 0 });
    expect(db.prepare('SELECT seen_at FROM card_wins WHERE id = ?').get(other.id)).toEqual({ seen_at: null });
  });

  it('the body: 1 to 50 numbers', () => {
    for (const bad of [{}, { ids: [] }, { ids: [0] }, { ids: ['1'] }, { ids: Array.from({ length: 51 }, (_, i) => i + 1) }, { ids: [1], x: 1 }, null])
      expect(fails(() => markSeen(db, who(1), bad, T)).code, JSON.stringify(bad)).toBe('VALIDATION');
  });
});
