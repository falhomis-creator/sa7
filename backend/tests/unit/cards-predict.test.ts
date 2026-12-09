// T129.5 — cards/predict.ts: the rounds, the predictions, approving the result and giving the cards
// (decisions ق-11.17 to ق-11.24, and from ق-11.47). T131.2: by lottery and in two kinds (ق-11.85 to
// ق-11.95, ق-11.99), at the end. T132: the cards each winner takes (ق-11.100 to ق-11.105), last. The tests of one kind read a match as its one prize (`flat`), and
// open their rounds "the earliest first" unless they say otherwise.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claimCard, type Person } from '../../src/cards/claim.js';
import {
  addRoundCards,
  cancelRound,
  changePredictionName,
  changeRound,
  cleanName,
  createRound,
  deleteOldPredictions,
  leftover,
  predict,
  predictAdmin,
  predictLook,
  previewResult,
  readPredictEnabled,
  refreshRounds,
  roundPredictions,
  roundsAdmin,
  settleRound,
  type PredictLook,
  shuffled,
  type PredictAnswer,
  type RoundAdmin,
  type SettleAnswer,
  type SubMatch,
} from '../../src/cards/predict.js';
import { markSeen, myCards } from '../../src/cards/mine.js';
import { findCard, overview } from '../../src/cards/store.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { nightlyCleanup } from '../../src/db/housekeeping.js';
import { migrate } from '../../src/db/migrate.js';
import { AppError } from '../../src/lib/errors.js';

// 7 December, 18:00 in Yemen
const T = Math.floor(Date.parse('2026-12-07T15:00:00Z') / 1000);
const DAY = 86_400;
const iso = (s: number) => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
const dev = (n: number) => `device${String(n).padStart(16, '0')}`;
const who = (n: number, o: Partial<Person> = {}): Person => ({ ip: `10.9.${n}.3`, deviceId: dev(n), device: 'android', ...o });
const KICK = T + 3600;

let db: Db;
beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec(`INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي 200', 1), (2, 'مميز 500', 1), (3, 'قديمة', 1);
    UPDATE card_pools SET archived = 1 WHERE id = 3;
    INSERT INTO card_batches (id, pool_id, lines, added, duplicates, invalid, created_at) VALUES (1, 1, 6, 6, 0, 0, 1);
    INSERT INTO cards (code, pool_id, batch_id) VALUES ('K-1', 1, 1), ('K-2', 1, 1), ('K-3', 1, 1), ('K-4', 1, 1), ('K-5', 1, 1), ('K-6', 1, 1);
    INSERT INTO competitions (id, provider, provider_code, name, enabled) VALUES (900, 'football-data', 'TST', 'دوري التجربة', 1), (901, 'manual', 'MAN', 'ودية', 1);`);
  match(1, 'fd-1', KICK, 'الهلال', 'النصر');
  match(2, 'fd-2', T + 7200, 'الأهلي', 'الاتحاد');
  match(3, 'fd-3', T - 600, 'الشباب', 'الفتح', 'live');
  for (const [k, v] of [['cards.enabled', true], ['cards.predict.enabled', true]] as const) set(k, v);
});
afterEach(() => db.close());

function set(key: string, value: unknown): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}
function match(id: number, pid: string, kickoff: number, home: string, away: string, status = 'scheduled', provider = 'football-data', comp = 900): void {
  db.prepare('INSERT INTO matches (id, provider, provider_match_id, competition_id, home, away, kickoff_at, status, manual) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(id, provider, pid, comp, home, away, kickoff, status, provider === 'manual' ? 1 : 0);
}
const fromPool = (matchId = 1, winners = 2, kind: 'score' | 'outcome' = 'score', poolId = 1, draw: 'lottery' | 'first' = 'first') =>
  createRound(db, { matchId, kind, draw, poolId, winners, commit: true }, T, 'fares').round as RoundAdmin;
const pasted = (cards: string, matchId = 1, kind: 'score' | 'outcome' = 'score', draw: 'lottery' | 'first' = 'first') =>
  createRound(db, { matchId, kind, draw, cards, commit: true }, T, 'fares').round as RoundAdmin;
const fails = (f: () => unknown): AppError => {
  try {
    f();
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error('did not fail');
};
const status = (code: string) => (db.prepare('SELECT status, round_id AS roundId, pool_id AS poolId FROM cards WHERE code = ?').get(code) as { status: string; roundId: number | null; poolId: number | null }) ?? null;
/** A match of one prize as the tests of one kind read it: its fields and its one prize's. */
const flat = (m: SubMatch) => {
  const { tiers, note: _note, winnerNames: _names, ...rest } = m;
  const t = tiers[0];
  return { ...rest, kind: t?.kind, winners: t?.winners, verdict: t?.verdict ?? null, card: t?.cards[0] ?? null };
};
type Flat = ReturnType<typeof flat>;
const matches = (p: Person, at = T): SubMatch[] => {
  const l: PredictLook = predictLook(db, at, p);
  if (l.status !== 'active') throw new Error('hidden');
  return l.matches;
};
const look = (p: Person, at = T): Flat[] => matches(p, at).map(flat);
/** A prediction, with a name unless the body says (T134: the name is required). */
const answer = (p: Person, body: Record<string, unknown>, at = T): PredictAnswer => predict(db, p, { name: 'مشترك', ...body }, at);
const sent = (p: Person, body: Record<string, unknown>, at = T) => {
  const a = answer(p, body, at);
  return a.ok ? { ok: true as const, created: a.created, round: flat(a.match) } : { ok: false as const, reason: a.reason, round: a.match ? flat(a.match) : null };
};
/** The first prize settled (the tests of one kind have one). */
const settled = (s: SettleAnswer) => s.rounds[0] as SettleAnswer['rounds'][number];
const settleOne = (id: number, raw: unknown, at: number, by: string | null) => settled(settleRound(db, id, raw, at, by));
const previewOne = (id: number, raw: unknown, at: number) => {
  const t = previewResult(db, id, raw, at).tiers[0];
  return t ? { right: t.right, winners: t.winners, late: t.late } : null;
};

describe('the switch', () => {
  it('off by default; subscribers see nothing while the system or the prediction is off', () => {
    db.prepare("DELETE FROM settings WHERE key = 'cards.predict.enabled'").run();
    expect(readPredictEnabled(db)).toBe(false);
    expect(predictLook(db, T, who(1))).toEqual({ status: 'hidden' });
    set('cards.predict.enabled', 'yes');
    expect(readPredictEnabled(db)).toBe(false);
    set('cards.predict.enabled', true);
    fromPool();
    expect(look(who(1))).toHaveLength(1);
    set('cards.enabled', false);
    expect(predictLook(db, T, who(1))).toEqual({ status: 'hidden' });
    expect(sent(who(1), { roundId: 1, home: 1, away: 0 })).toEqual({ ok: false, reason: 'closed', round: null });
    expect(predictAdmin(db, T)).toEqual({ enabled: true, note: 'توقّع نتيجة المباراة قبل صافرة البداية، وقد تربح كرتاً مجانياً. بالتوفيق!', problem: 'system_off', open: 1, waiting: 0, winnersHours: 24 });
    set('cards.enabled', true);
    set('cards.predict.enabled', false);
    expect(predictAdmin(db, T)).toMatchObject({ enabled: false, problem: 'off', open: 1, waiting: 0 });
    expect(predictAdmin(db, KICK)).toMatchObject({ enabled: false, problem: 'off', open: 0, waiting: 1 });
  });
});

describe('opening a match', () => {
  it('from a pool: a look first, then the oldest free cards are held for it (ق-11.20), out of the lucky hour\'s reach', () => {
    expect(createRound(db, { matchId: 1, kind: 'score', poolId: 1, winners: 2, commit: false }, T, 'fares')).toEqual({ committed: false, look: { available: 6 }, round: null });
    expect(db.prepare('SELECT count(*) AS n FROM prediction_rounds').get()).toEqual({ n: 0 });
    const r = fromPool();
    expect(r).toEqual({
      id: 1,
      matchId: 1,
      competition: 'دوري التجربة',
      home: 'الهلال',
      away: 'النصر',
      kickoff: iso(KICK),
      kind: 'score',
      draw: 'first',
      note: null,
      pairId: null,
      pool: { id: 1, name: 'عادي 200' },
      winners: 2,
      perWinner: 1,
      state: 'open',
      predictions: 0,
      cards: { held: 2, given: 0, leftover: 0 },
      sourceResult: null,
      result: null,
      closedAt: null,
      closedBy: null,
      cancelReason: null,
      winnersList: [],
      winnersUntil: null,
      createdAt: iso(T),
      createdBy: 'fares',
    });
    expect(status('K-1')).toEqual({ status: 'reserved', roundId: 1, poolId: 1 });
    expect(status('K-2')).toEqual({ status: 'reserved', roundId: 1, poolId: 1 });
    expect(status('K-3')).toEqual({ status: 'available', roundId: null, poolId: 1 });
    // the lucky hour takes the next one
    set('cards.lucky.pool', 1);
    const w = claimCard(db, { method: 'lucky', poolId: 1, who: who(5), nowS: T });
    expect(w.ok && w.win.code).toBe('K-3');
    // the overview: held for matches, not free; "where is this card" names the match
    expect(overview(db, T).totals).toMatchObject({ available: 3, reserved: 2 });
    expect(findCard(db, { code: 'K-1' })).toMatchObject({ status: 'reserved', pool: { id: 1 }, roundId: 1, match: 'الهلال × النصر', win: null });
    expect(findCard(db, { code: 'K-3' })).toMatchObject({ roundId: null, match: null });
  });

  it('refused: a match started, postponed, gone, opened already; a pool archived, gone, or short; the cards from one place', () => {
    expect(fails(() => fromPool(3)).publicMessage).toBe('بدأت هذه المباراة أو أُجّلت: التوقع لمباراة لم تبدأ.');
    db.prepare("UPDATE matches SET status = 'postponed' WHERE id = 2").run();
    expect(fails(() => fromPool(2)).code).toBe('CONFLICT');
    expect(fails(() => fromPool(99)).code).toBe('NOT_FOUND');
    // the kickoff by the server's clock
    expect(fails(() => createRound(db, { matchId: 1, kind: 'score', poolId: 1, winners: 1, commit: true }, KICK, null)).code).toBe('CONFLICT');
    expect(fails(() => fromPool(1, 7)).publicMessage).toBe('في «عادي 200» 6 كرت متاح فقط، والمطلوب 7.');
    expect(fails(() => fromPool(1, 1, 'score', 3)).publicMessage).toBe('هذه الفئة مؤرشفة: أعدها أولاً أو اختر غيرها.');
    expect(fails(() => fromPool(1, 1, 'score', 99)).publicMessage).toBe('هذه الفئة غير موجودة.');
    expect(fails(() => createRound(db, { matchId: 1, kind: 'score', poolId: 1, commit: true }, T, null)).details).toEqual({ winners: 'how many winners' });
    expect(fails(() => createRound(db, { matchId: 1, kind: 'score', poolId: 1, winners: 1, cards: 'X-1', commit: true }, T, null)).code).toBe('VALIDATION');
    expect(fails(() => createRound(db, { matchId: 1, kind: 'score', commit: true }, T, null)).code).toBe('VALIDATION');
    expect(fails(() => createRound(db, { matchId: 1, kind: 'score', cards: 'X-1', winners: 1, commit: true }, T, null)).code).toBe('VALIDATION');
    expect(fails(() => createRound(db, { matchId: 1, kind: 'goals', poolId: 1, winners: 1, commit: true }, T, null)).code).toBe('VALIDATION');
    expect(fails(() => createRound(db, { matchId: 1, kind: 'score', poolId: 1, winners: 10_001, commit: true }, T, null)).code).toBe('VALIDATION');
    expect(fails(() => createRound(db, { matchId: 1, kind: 'score', poolId: 1, winners: 1, commit: true, extra: 1 }, T, null)).code).toBe('VALIDATION');
    expect(fails(() => createRound(db, { matchId: 1, kind: 'score', draw: 'random', poolId: 1, winners: 1, commit: true }, T, null)).code).toBe('VALIDATION');
    fromPool(1, 1);
    expect(fails(() => fromPool(1, 1)).publicMessage).toBe('فُتح توقّع النتيجة لهذه المباراة من قبل.');
    // nothing was held by the refused ones
    expect((db.prepare("SELECT count(*) AS n FROM cards WHERE status = 'reserved'").get() as { n: number }).n).toBe(1);
    // a cancelled round lets the match be opened again
    cancelRound(db, 1, T, 'fares');
    expect(fromPool(1, 1).id).toBe(2);
  });

  it('cards pasted for this match (ق-11.19): counted as an upload is; every new card is a winner, in no pool', () => {
    const text = 'M-1\nM-2\r\nM-2\nK-1\nبطاقة\n\nM-3\n';
    expect(createRound(db, { matchId: 1, kind: 'outcome', cards: text, commit: false }, T, 'fares')).toEqual({
      committed: false,
      look: { lines: 6, fresh: 3, duplicates: { inFile: 1, existing: 1, samples: ['K-1'] }, invalid: { count: 1, samples: [{ line: 5, text: 'بطاقة' }] } },
      round: null,
    });
    const r = pasted(text, 1, 'outcome');
    expect(r).toMatchObject({ kind: 'outcome', pool: null, winners: 3, cards: { held: 3, given: 0, leftover: 0 } });
    expect(status('M-1')).toEqual({ status: 'available', roundId: 1, poolId: null });
    expect(db.prepare('SELECT pool_id, round_id, label, lines, added, duplicates, invalid, created_by FROM card_batches WHERE round_id = 1').get()).toEqual({
      pool_id: null,
      round_id: 1,
      label: 'كروت خاصة: الهلال × النصر',
      lines: 6,
      added: 3,
      duplicates: 2,
      invalid: 1,
      created_by: 'fares',
    });
    // not in any pool's stock; held for matches in the overview
    expect(overview(db, T).totals).toMatchObject({ available: 6, reserved: 3 });
    // nothing new: refused; nothing at all: refused
    expect(fails(() => pasted('M-1\nK-2', 2)).publicMessage).toBe('لا كرت جديداً فيما ألصقته: كل ما فيه رُفع من قبل أو غير صالح.');
    expect(fails(() => pasted('\n \n', 2)).details).toEqual({ cards: 'no card: one card on each line' });
  });
});

describe('predicting', () => {
  it('the score: until the kickoff; a second send changes it and makes it later (ق-11.21)', () => {
    fromPool();
    const first = sent(who(1), { roundId: 1, home: 2, away: 1 }, T + 10);
    expect(first).toEqual({
      ok: true,
      created: true,
      round: {
        id: 1,
        matchId: 1,
        competition: 'دوري التجربة',
        home: 'الهلال',
        away: 'النصر',
        kind: 'score',
        winners: 2,
        kickoff: iso(KICK),
        locksInS: 3590,
        state: 'open',
        mine: { kind: 'score', home: 2, away: 1, outcome: 'home', at: iso(T + 10), name: 'مشترك' },
        result: null,
        verdict: null,
        card: null,
      },
    });
    const again = sent(who(1), { roundId: 1, home: 0, away: 0 }, T + 20);
    expect(again).toMatchObject({ ok: true, created: false, round: { mine: { home: 0, away: 0, outcome: 'draw', at: iso(T + 20) } } });
    expect(db.prepare('SELECT count(*) AS n FROM predictions').get()).toEqual({ n: 1 });
    // at the kickoff: locked, the prediction as it was
    const late = sent(who(1), { roundId: 1, home: 3, away: 0 }, KICK);
    expect(late).toMatchObject({ ok: false, reason: 'locked', round: { state: 'waiting', locksInS: 0, mine: { home: 0, away: 0 } } });
    expect(sent(who(2), { roundId: 1, home: 3, away: 0 }, KICK + 5)).toMatchObject({ ok: false, reason: 'locked', round: { mine: null, locksInS: 0 } });
  });

  it('who wins: home, draw or away; the body must fit the kind', () => {
    fromPool(1, 2, 'outcome');
    expect(sent(who(1), { roundId: 1, outcome: 'draw' })).toMatchObject({ ok: true, round: { kind: 'outcome', mine: { home: null, away: null, outcome: 'draw' } } });
    expect(fails(() => sent(who(1), { roundId: 1, home: 1, away: 0 })).code).toBe('VALIDATION');
    expect(fails(() => sent(who(1), { roundId: 1, home: 1, away: 0, outcome: 'home' })).code).toBe('VALIDATION');
    expect(fails(() => sent(who(1), { roundId: 1 })).code).toBe('VALIDATION');
    expect(fails(() => sent(who(1), { roundId: 1, outcome: 'tie' })).code).toBe('VALIDATION');
    fromPool(2, 1, 'score');
    for (const bad of [{ roundId: 2, home: 1 }, { roundId: 2, home: 1, away: 0, outcome: 'away' }, { roundId: 2, outcome: 'home' }, { roundId: 2, home: 21, away: 0 }, { roundId: 2, home: -1, away: 0 }, { roundId: 2, home: 1.5, away: 0 }, { roundId: 2, home: 1, away: 0, x: 1 }, { roundId: 0, home: 1, away: 0 }])
      expect(fails(() => sent(who(1), bad)).code, JSON.stringify(bad)).toBe('VALIDATION');
    expect(sent(who(1), { roundId: 2, home: 20, away: 0 }).ok).toBe(true);
    // one path (T134, ق-11.106): the goals alone, even with the winner they make
    expect(fails(() => sent(who(1), { roundId: 2, home: 1, away: 0, outcome: 'home' })).details).toEqual({ body: 'one path: the score (home, away) or who wins (outcome), not both' });
    expect(sent(who(1), { roundId: 99, home: 1, away: 0 })).toEqual({ ok: false, reason: 'gone', round: null });
  });

  it('one prediction a person: device or address by default, the device alone when the owner says so', () => {
    fromPool();
    sent(who(1), { roundId: 1, home: 1, away: 0 });
    // another browser on the same address is the same person ("either")
    sent(who(2, { ip: '10.9.1.3' }), { roundId: 1, home: 3, away: 3 }, T + 5);
    expect(db.prepare('SELECT ip, device_id, home, away FROM predictions').all()).toEqual([{ ip: '10.9.1.3', device_id: dev(1), home: 3, away: 3 }]);
    // a browser that keeps no id is its address
    expect(look(who(9, { ip: '10.9.1.3', deviceId: null }))[0]?.mine).toMatchObject({ home: 3, away: 3 });
    set('cards.repeat_by', 'device');
    expect(look(who(2, { ip: '10.9.1.3' }))[0]?.mine).toBeNull();
    sent(who(2, { ip: '10.9.1.3' }), { roundId: 1, home: 2, away: 2 }, T + 6);
    expect(db.prepare('SELECT device_id, home FROM predictions ORDER BY id').all()).toEqual([
      { device_id: dev(1), home: 3 },
      { device_id: dev(2), home: 2 },
    ]);
    // back to "either": two predictions on one address; each device finds its own first
    set('cards.repeat_by', 'either');
    expect(look(who(2, { ip: '10.9.1.3' }))[0]?.mine).toMatchObject({ home: 2 });
    expect(look(who(1))[0]?.mine).toMatchObject({ home: 3 });
    set('cards.repeat_by', 'device');
    // no id, same address as two predictions: its own (no id) one first, else the first one
    sent(who(9, { ip: '10.9.7.3', deviceId: null }), { roundId: 1, home: 1, away: 1 }, T + 7);
    expect(look(who(9, { ip: '10.9.7.3', deviceId: null }))[0]?.mine).toMatchObject({ home: 1, away: 1 });
    // under "the device alone" a browser that gets an id is a new device; under "either" it is
    // the same person, and its prediction takes the id
    set('cards.repeat_by', 'either');
    sent(who(10, { ip: '10.9.7.3' }), { roundId: 1, home: 4, away: 1 }, T + 8);
    expect(db.prepare("SELECT device_id, home FROM predictions WHERE ip = '10.9.7.3'").all()).toEqual([{ device_id: dev(10), home: 4 }]);
  });

  it('the rounds a phone sees: the open ones and those of the last two days; a match moved or gone', () => {
    fromPool(1);
    fromPool(2, 1);
    expect(look(who(1)).map((r) => [r.id, r.matchId, r.state])).toEqual([
      [1, 1, 'open'],
      [2, 2, 'open'],
    ]);
    settleOne(1, { home: 0, away: 0 }, KICK + 100, 'fares');
    expect(look(who(1), KICK + 2 * DAY - 1).map((r) => r.id)).toEqual([1, 2]);
    expect(look(who(1), KICK + 2 * DAY + 1).map((r) => r.id)).toEqual([2]);
    // the match deleted: the round stays, without a match on the card
    db.prepare('DELETE FROM matches WHERE id = 2').run();
    expect(look(who(1), T)[1]).toMatchObject({ id: 2, matchId: null, home: 'الأهلي' });
  });
});

describe('the round follows its match', () => {
  it('the kickoff and the names while the match is there; postponed or cancelled: the round is cancelled and its cards go back', () => {
    fromPool(1, 2);
    sent(who(1), { roundId: 1, home: 1, away: 0 });
    db.prepare('UPDATE matches SET away = ? WHERE id = 1').run('النصر السعودي');
    expect(look(who(1))[0]).toMatchObject({ kickoff: iso(KICK), away: 'النصر السعودي' });
    db.prepare('UPDATE matches SET kickoff_at = ?, home = ? WHERE id = 1').run(KICK + 1800, 'الهلال السعودي');
    expect(look(who(1))[0]).toMatchObject({ kickoff: iso(KICK + 1800), home: 'الهلال السعودي', locksInS: 5400 });
    // the source moved it to another day: a new row, a new id; same source id
    db.prepare('DELETE FROM matches WHERE id = 1').run();
    match(7, 'fd-1', KICK + DAY, 'الهلال', 'النصر');
    expect(look(who(1))[0]).toMatchObject({ matchId: 7, kickoff: iso(KICK + DAY) });
    db.prepare("UPDATE matches SET status = 'postponed' WHERE id = 7").run();
    refreshRounds(db, T);
    expect(db.prepare('SELECT status, cancel_reason, closed_at, closed_by FROM prediction_rounds').get()).toEqual({ status: 'cancelled', cancel_reason: 'postponed', closed_at: T, closed_by: null });
    expect(status('K-1')).toEqual({ status: 'available', roundId: null, poolId: 1 });
    expect(look(who(1))[0]).toMatchObject({ state: 'cancelled', mine: { home: 1 } });
    expect(sent(who(1), { roundId: 1, home: 2, away: 0 })).toMatchObject({ ok: false, reason: 'gone', round: { state: 'cancelled' } });
  });

  it('a cancelled match too; a settled round is left as it is', () => {
    fromPool(1, 1);
    fromPool(2, 1);
    settleOne(1, { home: 1, away: 0 }, KICK + 10, 'fares');
    db.prepare("UPDATE matches SET status = 'cancelled'").run();
    refreshRounds(db, KICK + 20);
    expect(db.prepare('SELECT id, status, cancel_reason FROM prediction_rounds ORDER BY id').all()).toEqual([
      { id: 1, status: 'settled', cancel_reason: null },
      { id: 2, status: 'cancelled', cancel_reason: 'cancelled' },
    ]);
  });
});

describe('changing a round before the kickoff', () => {
  it('the winners of a pool\'s round: more held, or the newest given back', () => {
    fromPool(1, 2);
    expect(changeRound(db, 1, { winners: 4 }, T)).toMatchObject({ winners: 4, cards: { held: 4 } });
    expect(['K-1', 'K-2', 'K-3', 'K-4', 'K-5'].map((c) => status(c).status)).toEqual(['reserved', 'reserved', 'reserved', 'reserved', 'available']);
    expect(changeRound(db, 1, { winners: 1 }, T)).toMatchObject({ winners: 1, cards: { held: 1 } });
    expect(['K-1', 'K-2', 'K-3', 'K-4'].map((c) => status(c).status)).toEqual(['reserved', 'available', 'available', 'available']);
    expect(fails(() => changeRound(db, 1, { winners: 7 }, T)).publicMessage).toBe('في «عادي 200» 5 كرت متاح فقط، والمطلوب 6.');
    expect(fails(() => changeRound(db, 1, {}, T)).code).toBe('VALIDATION');
  });

  it('the kind until the first prediction; nothing after the kickoff; a pasted round grows by pasting', () => {
    fromPool(1, 2);
    expect(changeRound(db, 1, { kind: 'outcome' }, T).kind).toBe('outcome');
    sent(who(1), { roundId: 1, outcome: 'away' });
    expect(fails(() => changeRound(db, 1, { kind: 'score' }, T)).publicMessage).toBe('توقّع مشتركون بالنوع الحالي: لا يتغيّر النوع بعد أول توقع.');
    expect(changeRound(db, 1, { kind: 'outcome', winners: 3 }, T).winners).toBe(3);
    expect(fails(() => changeRound(db, 1, { winners: 1 }, KICK)).publicMessage).toBe('بدأت المباراة: لا يتغيّر إعداد التوقع بعد الصافرة.');
    pasted('M-1\nM-2', 2);
    expect(fails(() => changeRound(db, 2, { winners: 5 }, T)).code).toBe('VALIDATION');
    expect(fails(() => changeRound(db, 2, { winners: 1 }, T)).code).toBe('VALIDATION');
    expect(fails(() => addRoundCards(db, 1, { cards: 'M-9', commit: true }, T, 'fares')).publicMessage).toBe('كروت هذه المباراة من فئة: غيّر عدد الفائزين بدل اللصق.');
    expect(addRoundCards(db, 2, { cards: 'M-2\nM-3\nM-4', commit: false }, T, 'fares')).toMatchObject({ committed: false, look: { fresh: 2, duplicates: { existing: 1 } }, round: { winners: 2 } });
    expect(addRoundCards(db, 2, { cards: 'M-2\nM-3\nM-4', commit: true }, T, 'fares')).toMatchObject({ committed: true, round: { winners: 4, cards: { held: 4 } } });
    expect(fails(() => addRoundCards(db, 2, { cards: 'M-5', commit: true }, T + 7200, 'fares')).code).toBe('CONFLICT');
    cancelRound(db, 2, T, 'fares');
    expect(fails(() => changeRound(db, 2, { winners: 1 }, T)).publicMessage).toBe('أُلغي التوقع لهذه المباراة.');
    expect(fails(() => changeRound(db, 99, { winners: 1 }, T)).code).toBe('NOT_FOUND');
  });
});

describe('approving the result and giving the cards', () => {
  function crowd(): void {
    // who sent what and when; 4 and 6 are right with 2-1 but 4 changed it last
    sent(who(1), { roundId: 1, home: 1, away: 1 }, T + 1);
    sent(who(2), { roundId: 1, home: 2, away: 1 }, T + 2);
    sent(who(3), { roundId: 1, home: 2, away: 1 }, T + 3);
    sent(who(4), { roundId: 1, home: 0, away: 0 }, T + 4);
    sent(who(5), { roundId: 1, home: 3, away: 1 }, T + 5);
    sent(who(6), { roundId: 1, home: 2, away: 1 }, T + 6);
    sent(who(4), { roundId: 1, home: 2, away: 1 }, T + 7);
    // the home goals right, the away wrong: wrong
    sent(who(7), { roundId: 1, home: 2, away: 0 }, T + 8);
  }

  it('the earliest right predictions win, one card each, the oldest first; the rest of the pool\'s cards go back (ق-11.21, ق-11.22)', () => {
    fromPool(1, 3);
    crowd();
    expect(fails(() => settleOne(1, { home: 2, away: 1 }, KICK - 1, 'fares')).publicMessage).toBe('لم تبدأ المباراة بعد: تُعتمد النتيجة بعد الصافرة.');
    expect(previewOne(1, { home: 2, away: 1 }, KICK + 7000)).toEqual({ right: 4, winners: 3, late: 0 });
    expect(previewOne(1, { home: 0, away: 0 }, KICK + 7000)).toEqual({ right: 0, winners: 0, late: 0 });
    const s = settleOne(1, { home: 2, away: 1 }, KICK + 7200, 'fares');
    expect(s).toMatchObject({ given: 3, returned: 0, leftover: 0, round: { state: 'settled', result: { home: 2, away: 1 }, closedAt: iso(KICK + 7200), closedBy: 'fares', cards: { held: 0, given: 3, leftover: 0 } } });
    expect(s.round.winnersList).toEqual([
      { predictionId: 2, name: 'مشترك', shownName: null, hidden: false, codes: ['K-1'], ip: '10.9.2.3', device: 'android', pick: { home: 2, away: 1, outcome: 'home' }, predictedAt: iso(T + 2) },
      { predictionId: 3, name: 'مشترك', shownName: null, hidden: false, codes: ['K-2'], ip: '10.9.3.3', device: 'android', pick: { home: 2, away: 1, outcome: 'home' }, predictedAt: iso(T + 3) },
      { predictionId: 6, name: 'مشترك', shownName: null, hidden: false, codes: ['K-3'], ip: '10.9.6.3', device: 'android', pick: { home: 2, away: 1, outcome: 'home' }, predictedAt: iso(T + 6) },
    ]);
    expect(db.prepare("SELECT method, round_id, ip, device_id, day, won_at, seen_at FROM card_wins WHERE card_id = (SELECT id FROM cards WHERE code = 'K-1')").get()).toEqual({
      method: 'prediction',
      round_id: 1,
      ip: '10.9.2.3',
      device_id: dev(2),
      day: '2026-12-07',
      won_at: KICK + 7200,
      seen_at: null,
    });
    // what each one sees
    const v = (n: number) => look(who(n), KICK + 7300)[0] as Flat;
    expect(v(2)).toMatchObject({ state: 'settled', result: { home: 2, away: 1 }, verdict: 'won', card: { id: 1, code: 'K-1', wonAt: iso(KICK + 7200) } });
    expect(v(6)).toMatchObject({ verdict: 'won', card: { id: 3, code: 'K-3' } });
    expect(v(4)).toMatchObject({ verdict: 'right', card: null });
    expect(v(1)).toMatchObject({ verdict: 'wrong', card: null });
    expect(v(7)).toMatchObject({ verdict: 'wrong', card: null });
    expect(v(9)).toMatchObject({ verdict: null, mine: null, card: null });
    // another browser on a winner's address: the card, unless it has cards of its own (ق-11.12)
    expect(look(who(20, { ip: '10.9.2.3' }), KICK + 7300)[0]).toMatchObject({ verdict: 'won', card: { code: 'K-1' } });
    db.raw.exec("INSERT INTO card_wins (card_id, method, ip, device_id, device, day, won_at) VALUES ((SELECT id FROM cards WHERE code = 'K-6'), 'lucky', '10.9.20.3', 'device0000000000000020', 'ios', '2026-12-07', 1)");
    db.raw.exec("UPDATE cards SET status = 'won' WHERE code = 'K-6'");
    expect(look(who(20, { ip: '10.9.2.3' }), KICK + 7300)[0]).toMatchObject({ verdict: 'won', card: null });
    // once
    expect(fails(() => settleOne(1, { home: 2, away: 1 }, KICK + 7400, 'fares')).publicMessage).toBe('وُزّعت كروت هذه المباراة من قبل.');
    expect(fails(() => cancelRound(db, 1, KICK + 7400, 'fares')).publicMessage).toBe('وُزّعت كروت هذه المباراة: لا تُلغى.');
  });

  it('fewer right than cards: the pool\'s rest goes back; outside the day\'s cap and the repeat rule (ق-11.21)', () => {
    fromPool(1, 4);
    set('cards.daily_cap', 1);
    set('cards.lucky.pool', 1);
    // 2 already won a lucky card today: the cap is reached and 2 is under the repeat rule
    expect(claimCard(db, { method: 'lucky', poolId: 1, who: who(2), nowS: T }).ok).toBe(true);
    expect(claimCard(db, { method: 'lucky', poolId: 1, who: who(3), nowS: T })).toMatchObject({ ok: false, reason: 'daily_cap' });
    crowd();
    const s = settleOne(1, { home: 3, away: 1 }, KICK + 60, 'fares');
    expect(s).toMatchObject({ given: 1, returned: 3 });
    expect(['K-1', 'K-2', 'K-3', 'K-4', 'K-5'].map((c) => status(c))).toEqual([
      { status: 'won', roundId: 1, poolId: 1 },
      { status: 'available', roundId: null, poolId: 1 },
      { status: 'available', roundId: null, poolId: 1 },
      { status: 'available', roundId: null, poolId: 1 },
      { status: 'won', roundId: null, poolId: 1 },
    ]);
    fromPool(2, 1);
    sent(who(2), { roundId: 2, home: 0, away: 0 }, T);
    expect(settleOne(2, { home: 0, away: 0 }, T + 7200, 'fares').given).toBe(1);
  });

  it('who wins: the outcome; a draw too', () => {
    fromPool(1, 2, 'outcome');
    sent(who(1), { roundId: 1, outcome: 'away' }, T + 1);
    sent(who(2), { roundId: 1, outcome: 'draw' }, T + 2);
    sent(who(3), { roundId: 1, outcome: 'draw' }, T + 3);
    sent(who(4), { roundId: 1, outcome: 'home' }, T + 4);
    expect(previewOne(1, { home: 1, away: 1 }, KICK)).toEqual({ right: 2, winners: 2, late: 0 });
    expect(previewOne(1, { home: 0, away: 3 }, KICK)).toEqual({ right: 1, winners: 1, late: 0 });
    expect(settleOne(1, { home: 2, away: 2 }, KICK, 'fares').round.winnersList.map((w) => w.ip)).toEqual(['10.9.2.3', '10.9.3.3']);
  });

  it('a prediction sent after the real kickoff does not count (the source moved the kickoff earlier)', () => {
    fromPool(1, 3);
    sent(who(1), { roundId: 1, home: 1, away: 0 }, T + 100);
    sent(who(3), { roundId: 1, home: 1, away: 0 }, T + 600);
    sent(who(2), { roundId: 1, home: 1, away: 0 }, T + 900);
    // the source says it kicked off at T + 600: the one sent at that very second is late too
    db.prepare('UPDATE matches SET kickoff_at = ? WHERE id = 1').run(T + 600);
    expect(previewOne(1, { home: 1, away: 0 }, T + 7200)).toEqual({ right: 1, winners: 1, late: 2 });
    expect(settleOne(1, { home: 1, away: 0 }, T + 7200, 'fares').round.winnersList.map((w) => w.ip)).toEqual(['10.9.1.3']);
  });

  it('the result: whole numbers 0 to 99', () => {
    fromPool(1, 1);
    for (const bad of [{ home: -1, away: 0 }, { home: 100, away: 0 }, { home: 1 }, { home: 1.5, away: 0 }, { home: 1, away: 0, x: 1 }])
      expect(fails(() => settleOne(1, bad, KICK, 'fares')).code, JSON.stringify(bad)).toBe('VALIDATION');
    expect(settleOne(1, { home: 99, away: 0 }, KICK, 'fares').round.result).toEqual({ home: 99, away: 0 });
    expect(fails(() => settleOne(99, { home: 1, away: 0 }, KICK, 'fares')).code).toBe('NOT_FOUND');
  });

  it('pasted cards: the oldest go first; the rest are left for the owner to move or delete (ق-11.19)', () => {
    pasted('M-1\nM-2\nM-3');
    sent(who(1), { roundId: 1, home: 1, away: 0 }, T + 1);
    expect(fails(() => leftover(db, 1, { action: 'delete' }, T)).publicMessage).toBe('المباراة ما زالت مفتوحة: الكروت الباقية تُدار بعد التوزيع أو الإلغاء.');
    const s = settleOne(1, { home: 1, away: 0 }, KICK, 'fares');
    expect(s).toMatchObject({ given: 1, returned: 0, leftover: 2, round: { cards: { held: 0, given: 1, leftover: 2 } } });
    expect(s.round.winnersList[0]?.codes).toEqual(['M-1']);
    expect(fails(() => leftover(db, 1, { action: 'move', poolId: 3 }, T)).publicMessage).toBe('هذه الفئة مؤرشفة: أعدها أولاً أو اختر غيرها.');
    expect(fails(() => leftover(db, 1, { action: 'move', poolId: 99 }, T)).code).toBe('VALIDATION');
    expect(fails(() => leftover(db, 1, { action: 'burn' }, T)).code).toBe('VALIDATION');
    // the won card stays whatever is done with the rest
    expect(fails(() => leftover(db, 1, { action: 'move', poolId: 3 }, T)).code).toBe('VALIDATION');
    expect(status('M-1')).toEqual({ status: 'won', roundId: 1, poolId: null });
    const moved = leftover(db, 1, { action: 'move', poolId: 2 }, T);
    expect(moved).toMatchObject({ moved: 2, deleted: 0, round: { cards: { leftover: 0 } } });
    expect(status('M-2')).toEqual({ status: 'available', roundId: null, poolId: 2 });
    // drawn like any card of that pool
    set('cards.lucky.pool', 2);
    const w = claimCard(db, { method: 'lucky', poolId: 2, who: who(30), nowS: T });
    expect(w.ok && w.win.code).toBe('M-2');
  });

  it('deleting what is left of a settled round\'s own cards leaves its winner\'s card', () => {
    pasted('M-1\nM-2\nM-3');
    sent(who(1), { roundId: 1, home: 1, away: 0 }, T + 1);
    settleOne(1, { home: 1, away: 0 }, KICK, 'fares');
    expect(leftover(db, 1, { action: 'delete' }, T)).toMatchObject({ deleted: 2, round: { cards: { given: 1, leftover: 0 } } });
    expect(status('M-1')).toEqual({ status: 'won', roundId: 1, poolId: null });
    expect(status('M-2')).toBeNull();
  });

  it('a cancelled round: the pool\'s cards back at once; its own cards left; deleted, their numbers can come again', () => {
    pasted('M-1\nM-2', 1);
    fromPool(2, 2);
    expect(cancelRound(db, 2, T, 'fares')).toMatchObject({ state: 'cancelled', cancelReason: 'owner', closedBy: 'fares', cards: { held: 0, leftover: 0 } });
    expect(status('K-1').status).toBe('available');
    expect(fails(() => cancelRound(db, 2, T, 'fares')).publicMessage).toBe('أُلغي التوقع لهذه المباراة من قبل.');
    expect(fails(() => settleOne(2, { home: 1, away: 0 }, KICK + 7200, 'fares')).publicMessage).toBe('أُلغي التوقع لهذه المباراة.');
    expect(cancelRound(db, 1, T, 'fares').cards).toEqual({ held: 0, given: 0, leftover: 2 });
    expect(leftover(db, 1, { action: 'delete' }, T)).toMatchObject({ moved: 0, deleted: 2, round: { cards: { leftover: 0 } } });
    expect(status('M-1')).toBeNull();
    expect(pasted('M-1', 2).winners).toBe(1);
  });
});

describe('the owner\'s list', () => {
  it('open rounds first, then the closed ones; the coming matches with their round; the source\'s result once finished', () => {
    fromPool(1, 1);
    fromPool(2, 1);
    match(4, 'fd-4', T + 8 * DAY, 'بعيد', 'جداً');
    match(6, 'fd-6', T + 1800, 'مؤجلة', 'لاحقاً', 'postponed');
    match(8, 'fd-8', T + 1200, 'ملغى', 'توقعها', 'scheduled');
    expect(fromPool(8, 1).id).toBe(3);
    cancelRound(db, 3, T, 'fares');
    match(5, 'm-5', T + 900, 'فريق أ', 'فريق ب', 'scheduled', 'manual', 901);
    db.prepare('UPDATE matches SET hidden = 1 WHERE id = 5').run();
    settleOne(1, { home: 1, away: 0 }, KICK + 60, 'fares');
    const l = roundsAdmin(db, T);
    expect(l.rounds.map((r) => [r.id, r.state])).toEqual([
      [2, 'open'],
      [1, 'settled'],
      [3, 'cancelled'],
    ]);
    expect(l.upcoming).toEqual([
      { matchId: 5, competition: 'ودية', home: 'فريق أ', away: 'فريق ب', kickoff: iso(T + 900), hidden: true, rounds: { score: null, outcome: null } },
      { matchId: 8, competition: 'دوري التجربة', home: 'ملغى', away: 'توقعها', kickoff: iso(T + 1200), hidden: false, rounds: { score: null, outcome: null } },
      { matchId: 1, competition: 'دوري التجربة', home: 'الهلال', away: 'النصر', kickoff: iso(KICK), hidden: false, rounds: { score: 1, outcome: null } },
      { matchId: 2, competition: 'دوري التجربة', home: 'الأهلي', away: 'الاتحاد', kickoff: iso(T + 7200), hidden: false, rounds: { score: 2, outcome: null } },
    ]);
    // the source's score, once the match finished
    db.prepare("UPDATE matches SET status = 'live', home_score = 1, away_score = 1 WHERE id = 2").run();
    expect(roundsAdmin(db, T + 7300).rounds[0]).toMatchObject({ state: 'waiting', sourceResult: null });
    db.prepare("UPDATE matches SET status = 'finished', home_score = 2, away_score = 1 WHERE id = 2").run();
    expect(roundsAdmin(db, T + 9000).rounds[0]).toMatchObject({ sourceResult: { home: 2, away: 1 } });
    // a manual match: finished two hours after its kickoff, with the score the owner wrote
    fromPool(5, 1);
    db.prepare('UPDATE matches SET home_score = 3, away_score = 0 WHERE id = 5').run();
    const manual = () => roundsAdmin(db, T + 900 + 3600).rounds.find((r) => r.id === 4);
    expect(manual()).toMatchObject({ state: 'waiting', sourceResult: null });
    expect(roundsAdmin(db, T + 900 + 7200).rounds.find((r) => r.id === 4)).toMatchObject({ sourceResult: { home: 3, away: 0 } });
  });
});

describe('the nightly clean-up', () => {
  it('the predictions of rounds closed more than 90 days ago; the rounds and the winners stay', () => {
    fromPool(1, 1);
    fromPool(2, 1);
    sent(who(1), { roundId: 1, home: 1, away: 0 });
    sent(who(1), { roundId: 2, home: 1, away: 0 });
    settleOne(1, { home: 1, away: 0 }, KICK, 'fares');
    expect(deleteOldPredictions(db, KICK + 90 * DAY)).toBe(0);
    // through the nightly clean-up itself
    expect(nightlyCleanup(db, (KICK + 90 * DAY + 1) * 1000).predictions).toBe(1);
    expect(db.prepare('SELECT round_id FROM predictions').all()).toEqual([{ round_id: 2 }]);
    expect(db.prepare('SELECT count(*) AS n FROM card_wins').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT count(*) AS n FROM prediction_rounds').get()).toEqual({ n: 2 });
  });
});

// ------------------------------------------------------------------ T131.2
describe('the lottery (ق-11.85, ق-11.86)', () => {
  function crowd(): void {
    // right with 2-1, in this order of time: 2, 3, 6, 4; 1 and 7 are wrong; 8 is right but late
    sent(who(1), { roundId: 1, home: 1, away: 1 }, T + 1);
    sent(who(2), { roundId: 1, home: 2, away: 1 }, T + 2);
    sent(who(3), { roundId: 1, home: 2, away: 1 }, T + 3);
    sent(who(6), { roundId: 1, home: 2, away: 1 }, T + 6);
    sent(who(4), { roundId: 1, home: 2, away: 1 }, T + 7);
    sent(who(7), { roundId: 1, home: 2, away: 0 }, T + 8);
  }

  it('a round is drawn by lottery unless the owner says otherwise', () => {
    const r = createRound(db, { matchId: 1, kind: 'score', poolId: 1, winners: 1, commit: true }, T, 'fares').round as RoundAdmin;
    expect(r.draw).toBe('lottery');
    expect(fromPool(2, 1, 'score', 1, 'first').draw).toBe('first');
  });

  it('the right ones made before the kickoff, in the lottery\'s order, take the cards; the wrong and the late never', () => {
    fromPool(1, 2, 'score', 1, 'lottery');
    crowd();
    // the kickoff moved earlier: 4's prediction (T + 7) is late now
    db.prepare('UPDATE matches SET kickoff_at = ? WHERE id = 1').run(T + 7);
    const asked: number[] = [];
    // always the first: [2, 3, 6] becomes [3, 6, 2]
    const s = settleRound(db, 1, { home: 2, away: 1 }, T + 7200, 'fares', (n) => {
      asked.push(n);
      return 0;
    });
    expect(asked).toEqual([3, 2]);
    expect(settled(s).round.winnersList.map((w) => w.ip)).toEqual(['10.9.3.3', '10.9.6.3']);
    expect(settled(s)).toMatchObject({ given: 2, returned: 0, round: { draw: 'lottery', state: 'settled' } });
    // each sees won or right; never how it was drawn (ق-11.99)
    const v = (n: number) => look(who(n), T + 7300)[0] as Flat;
    expect([v(3).verdict, v(6).verdict, v(2).verdict, v(1).verdict, v(4).verdict]).toEqual(['won', 'won', 'right', 'wrong', 'right']);
    expect(JSON.stringify(predictLook(db, T + 7300, who(2)))).not.toMatch(/lottery|"first"|"draw":/);
  });

  it('with the real lottery every right one can win, and none twice', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 400; i++) seen.add(shuffled(['أ', 'ب', 'ج']).join(''));
    expect([...seen].sort()).toEqual(['أبج', 'أجب', 'بأج', 'بجأ', 'جأب', 'جبأ']);
    expect(shuffled([])).toEqual([]);
    expect(shuffled([7])).toEqual([7]);
    expect(shuffled([1, 2, 3, 4], () => 0)).toEqual([2, 3, 4, 1]);
  });

  it('a pick sent again unchanged keeps its time; a changed one takes the new time (the earliest first counts it)', () => {
    fromPool(1, 1);
    sent(who(1), { roundId: 1, home: 2, away: 1 }, T + 1);
    sent(who(2), { roundId: 1, home: 2, away: 1 }, T + 2);
    expect(sent(who(1), { roundId: 1, home: 2, away: 1 }, T + 3).round?.mine?.at).toBe(iso(T + 1));
    expect(settleOne(1, { home: 2, away: 1 }, KICK, 'fares').round.winnersList.map((w) => w.ip)).toEqual(['10.9.1.3']);
    fromPool(2, 1);
    sent(who(1), { roundId: 2, home: 1, away: 0 }, T + 1);
    sent(who(2), { roundId: 2, home: 1, away: 0 }, T + 2);
    expect(sent(who(1), { roundId: 2, home: 0, away: 0 }, T + 3).round?.mine?.at).toBe(iso(T + 3));
    sent(who(1), { roundId: 2, home: 1, away: 0 }, T + 4);
    expect(settleOne(2, { home: 1, away: 0 }, T + 7200, 'fares').round.winnersList.map((w) => w.ip)).toEqual(['10.9.2.3']);
  });

  it('the draw changes until the first prediction (ق-11.87), never after the kickoff', () => {
    fromPool(1, 2, 'score', 1, 'lottery');
    expect(changeRound(db, 1, { draw: 'first' }, T).draw).toBe('first');
    expect(changeRound(db, 1, { draw: 'lottery' }, T).draw).toBe('lottery');
    sent(who(1), { roundId: 1, home: 1, away: 0 });
    expect(fails(() => changeRound(db, 1, { draw: 'first' }, T)).publicMessage).toBe('توقّع مشتركون: لا تتغيّر طريقة التوزيع بعد أول توقع.');
    // the same draw again is no change
    expect(changeRound(db, 1, { draw: 'lottery', winners: 3 }, T)).toMatchObject({ draw: 'lottery', winners: 3 });
    fromPool(2, 1, 'score', 1, 'lottery');
    expect(fails(() => changeRound(db, 2, { draw: 'first' }, T + 7200)).publicMessage).toBe('بدأت المباراة: لا يتغيّر إعداد التوقع بعد الصافرة.');
    expect(fails(() => changeRound(db, 2, { draw: 'random' }, T)).code).toBe('VALIDATION');
  });
});

describe('two prizes for a match (ق-11.89, ق-11.90)', () => {
  /** The score's prize from the pool, who wins from pasted cards. */
  const both = (scoreWinners = 1, outcomeCards = 'W-1\nW-2', draw: 'lottery' | 'first' = 'first') => {
    const s = fromPool(1, scoreWinners, 'score', 1, draw);
    const o = pasted(outcomeCards, 1, 'outcome', draw);
    return [s, o] as const;
  };

  it('a round of each kind; not two of one; the other kind may come later, and takes nothing of the score\'s predictions (T134, ق-11.106)', () => {
    fromPool(1, 1);
    sent(who(1), { roundId: 1, home: 2, away: 1 }, T + 1);
    sent(who(2), { roundId: 1, home: 0, away: 0 }, T + 2);
    const o = pasted('W-1', 1, 'outcome');
    expect(o).toMatchObject({ id: 2, kind: 'outcome', pairId: 1, predictions: 0 });
    expect(db.prepare('SELECT round_id FROM predictions ORDER BY id').all()).toEqual([{ round_id: 1 }, { round_id: 1 }]);
    expect(roundsAdmin(db, T).rounds.find((r) => r.id === 1)?.pairId).toBe(2);
    expect(fails(() => pasted('W-2', 1, 'outcome')).publicMessage).toBe('فُتح توقّع الفائز لهذه المباراة من قبل.');
    expect(fails(() => fromPool(1, 1)).publicMessage).toBe('فُتح توقّع النتيجة لهذه المباراة من قبل.');
    expect(roundsAdmin(db, T).upcoming.find((m) => m.matchId === 1)?.rounds).toEqual({ score: 1, outcome: 2 });
    // one match for the owner's counts
    expect(predictAdmin(db, T)).toMatchObject({ open: 1, waiting: 0 });
    // a kind cannot become the other's while that one is open
    fromPool(2, 1, 'outcome');
    pasted('W-3', 2, 'score');
    expect(fails(() => changeRound(db, 3, { kind: 'score' }, T)).publicMessage).toBe('للمباراة توقّع مفتوح من هذا النوع: لا يكون للمباراة نوعان متماثلان.');
    // cancelled, a kind may be opened again
    cancelRound(db, 2, T, 'fares');
    expect(pasted('W-4', 1, 'outcome')).toMatchObject({ kind: 'outcome', pairId: 1, predictions: 0 });
  });

  it('created once: a second send of who wins alone, with or without the score\'s prize, is a change', () => {
    pasted('W-1', 1, 'outcome');
    expect(answer(who(1), { roundId: 1, outcome: 'home' })).toMatchObject({ ok: true, created: true });
    expect(answer(who(1), { roundId: 1, outcome: 'away' })).toMatchObject({ ok: true, created: false });
    fromPool(1, 1);
    expect(answer(who(1), { roundId: 2, outcome: 'draw' })).toMatchObject({ ok: true, created: false });
    expect(answer(who(2), { roundId: 2, outcome: 'draw' })).toMatchObject({ ok: true, created: true });
    expect(answer(who(2), { roundId: 2, home: 1, away: 1 })).toMatchObject({ ok: true, created: false });
  });

  it('who wins opened first: the score\'s round opened later takes nothing (a winner makes no score)', () => {
    pasted('W-1', 1, 'outcome');
    sent(who(1), { roundId: 1, outcome: 'home' });
    expect(fromPool(1, 1)).toMatchObject({ kind: 'score', predictions: 0, pairId: 1 });
    expect(look(who(1))[0]).toMatchObject({ id: 2, mine: { home: null, away: null, outcome: 'home' } });
  });

  it('one path a person (T134, ق-11.106): the goals alone enter the score\'s prize only; who wins alone its own; a switch leaves the other', () => {
    both();
    const a = answer(who(1), { roundId: 2, home: 2, away: 1 }, T + 10);
    expect(a).toMatchObject({ ok: true, created: true, match: { id: 1, mine: { kind: 'score', home: 2, away: 1, outcome: 'home', at: iso(T + 10) }, tiers: [{ roundId: 1, kind: 'score' }, { roundId: 2, kind: 'outcome' }] } });
    const rows = () => db.prepare('SELECT round_id, home, away, outcome, predicted_at FROM predictions WHERE ip = ? ORDER BY round_id').all('10.9.1.3');
    expect(rows()).toEqual([{ round_id: 1, home: 2, away: 1, outcome: 'home', predicted_at: T + 10 }]);
    // another score: later
    expect(answer(who(1), { roundId: 1, home: 3, away: 0 }, T + 20)).toMatchObject({ ok: true, created: false });
    expect(rows()).toEqual([{ round_id: 1, home: 3, away: 0, outcome: 'home', predicted_at: T + 20 }]);
    // switched to who wins: out of the score's prize, into who wins
    expect(answer(who(1), { roundId: 1, outcome: 'draw' }, T + 30)).toMatchObject({ ok: true, created: false, match: { mine: { kind: 'outcome', home: null, away: null, outcome: 'draw', at: iso(T + 30) } } });
    expect(rows()).toEqual([{ round_id: 2, home: null, away: null, outcome: 'draw', predicted_at: T + 30 }]);
    // and back to the score
    expect(answer(who(1), { roundId: 2, home: 1, away: 1 }, T + 40)).toMatchObject({ ok: true, created: false, match: { mine: { kind: 'score', home: 1, away: 1 } } });
    expect(rows()).toEqual([{ round_id: 1, home: 1, away: 1, outcome: 'draw', predicted_at: T + 40 }]);
    // both paths at once: refused, whatever agrees; half a score; nothing
    for (const bad of [{ roundId: 1, home: 1, away: 0, outcome: 'home' }, { roundId: 1, home: 1, away: 0, outcome: 'away' }, { roundId: 1, home: 1 }, { roundId: 1, away: 1, outcome: 'away' }, { roundId: 1 }])
      expect(fails(() => answer(who(1), bad)).code, JSON.stringify(bad)).toBe('VALIDATION');
    expect(rows()).toEqual([{ round_id: 1, home: 1, away: 1, outcome: 'draw', predicted_at: T + 40 }]);
    // a winner alone where only the score is asked, a score where only the winner is
    fromPool(2, 1);
    expect(fails(() => answer(who(1), { roundId: 3, outcome: 'home' })).details).toEqual({ body: 'this match asks for the score: home and away' });
    match(10, 'fd-10', KICK, 'الشباب', 'الرائد');
    pasted('W-9', 10, 'outcome');
    expect(fails(() => answer(who(1), { roundId: 4, home: 1, away: 0 })).details).toEqual({ body: 'this match asks who wins: outcome' });
    // locked for both at the kickoff
    expect(answer(who(1), { roundId: 2, outcome: 'home' }, KICK)).toMatchObject({ ok: false, reason: 'locked', match: { state: 'waiting', mine: { kind: 'score', outcome: 'draw' } } });
    expect(rows()).toEqual([{ round_id: 1, home: 1, away: 1, outcome: 'draw', predicted_at: T + 40 }]);
  });

  it('what a phone sees: one match, the score\'s prize first, each with its cards; the owner\'s texts; nothing of how cards are drawn', () => {
    both(1, 'W-1\nW-2\nW-3', 'lottery');
    set('cards.predict.note', 'أهلاً بكم في التوقعات');
    changeRound(db, 2, { note: 'الجائزة الكبرى كرت 500' }, T);
    answer(who(1), { roundId: 1, home: 1, away: 1 }, T + 5);
    const l = predictLook(db, T, who(1));
    expect(l).toEqual({
      status: 'active',
      note: 'أهلاً بكم في التوقعات',
      matches: [
        {
          id: 1,
          matchId: 1,
          competition: 'دوري التجربة',
          home: 'الهلال',
          away: 'النصر',
          kickoff: iso(KICK),
          locksInS: 3600,
          state: 'open',
          note: 'الجائزة الكبرى كرت 500',
          mine: { kind: 'score', home: 1, away: 1, outcome: 'draw', at: iso(T + 5), name: 'مشترك' },
          result: null,
          tiers: [
            { roundId: 1, kind: 'score', winners: 1, perWinner: 1, state: 'open', verdict: null, cards: [] },
            { roundId: 2, kind: 'outcome', winners: 3, perWinner: 1, state: 'open', verdict: null, cards: [] },
          ],
          winnerNames: [],
        },
      ],
    });
    // one prize cancelled: the other stays; both: the match shows as cancelled to who predicted
    cancelRound(db, 1, T, 'fares');
    expect(matches(who(1)).map((m) => [m.id, m.state, m.tiers.map((t) => t.kind)])).toEqual([[2, 'open', ['outcome']]]);
    cancelRound(db, 2, T, 'fares');
    expect(matches(who(1)).map((m) => [m.state, m.tiers.length])).toEqual([['cancelled', 2]]);
    expect(matches(who(2))).toEqual([]);
    expect(answer(who(1), { roundId: 1, home: 1, away: 0 })).toMatchObject({ ok: false, reason: 'gone', match: { state: 'cancelled' } });
  });
});

describe('one result, both prizes, each its own path (ق-11.91, ق-11.92, T134: ق-11.106)', () => {
  it('the score\'s prize among the score\'s path alone, who wins among its own path alone: a right winner by a wrong score, or a right score not drawn, never enters who wins', () => {
    fromPool(1, 1, 'score', 1, 'first');
    pasted('W-1\nW-2\nW-3', 1, 'outcome', 'first');
    // the score's path: 1, 2 the exact score; 3 another home win. Who wins: 4 and 6 home, 5 a draw
    answer(who(1), { roundId: 1, home: 2, away: 1 }, T + 1);
    answer(who(2), { roundId: 1, home: 2, away: 1 }, T + 2);
    answer(who(3), { roundId: 1, home: 3, away: 0 }, T + 3);
    answer(who(4), { roundId: 2, outcome: 'home' }, T + 4);
    answer(who(5), { roundId: 2, outcome: 'draw' }, T + 5);
    answer(who(6), { roundId: 2, outcome: 'home' }, T + 6);
    expect(previewResult(db, 2, { home: 2, away: 1 }, KICK)).toEqual({
      tiers: [
        { roundId: 1, kind: 'score', draw: 'first', right: 2, excluded: 0, winners: 1, perWinner: 1, cards: 1, late: 0 },
        { roundId: 2, kind: 'outcome', draw: 'first', right: 2, excluded: 0, winners: 2, perWinner: 1, cards: 2, late: 0 },
      ],
    });
    expect(fails(() => settleRound(db, 2, { home: 2, away: 1 }, KICK - 1, 'fares')).code).toBe('CONFLICT');
    const s = settleRound(db, 2, { home: 2, away: 1 }, KICK, 'fares');
    expect(s.rounds.map((t) => [t.round.id, t.round.kind, t.given, t.round.state, t.round.result, t.leftover])).toEqual([
      [1, 'score', 1, 'settled', { home: 2, away: 1 }, 0],
      [2, 'outcome', 2, 'settled', { home: 2, away: 1 }, 1],
    ]);
    expect(s.rounds[0]?.round.winnersList.map((w) => w.ip)).toEqual(['10.9.1.3']);
    // who wins: its own path only; 2 (the exact score, not first) and 3 (the winner by a wrong score) stay out
    expect(s.rounds[1]?.round.winnersList.map((w) => w.ip)).toEqual(['10.9.4.3', '10.9.6.3']);
    expect(db.prepare('SELECT count(*) AS n FROM card_wins').get()).toEqual({ n: 3 });
    const verdicts = (n: number) => matches(who(n), KICK + 60)[0]?.tiers.map((t) => t.verdict);
    // a verdict on one's own path only
    expect([verdicts(1), verdicts(2), verdicts(3), verdicts(4), verdicts(5), verdicts(6)]).toEqual([
      ['won', null],
      ['right', null],
      ['wrong', null],
      [null, 'won'],
      [null, 'wrong'],
      [null, 'won'],
    ]);
    expect(matches(who(1), KICK + 60)[0]).toMatchObject({ state: 'settled', result: { home: 2, away: 1 } });
    expect(fails(() => settleRound(db, 1, { home: 2, away: 1 }, KICK + 60, 'fares')).publicMessage).toBe('وُزّعت كروت هذه المباراة من قبل.');
    // «كروتي» says which prize
    const mine = db.prepare('SELECT r.kind FROM card_wins w JOIN prediction_rounds r ON r.id = w.round_id WHERE w.device_id = ? ORDER BY w.id').all(dev(1));
    expect(mine).toEqual([{ kind: 'score' }]);
  });

  for (const mode of ['either', 'device'] as const)
    it(`the same person by the repeat rule (${mode}): another browser on a winner's address is ${mode === 'either' ? 'the winner' : 'another person'}`, () => {
      // two browsers on one address predicted as two people ("the device alone" at the time)
      set('cards.repeat_by', 'device');
      fromPool(1, 1, 'score', 1, 'first');
      fromPool(1, 1, 'outcome', 1, 'first');
      answer(who(1), { roundId: 1, home: 1, away: 0 }, T + 1);
      answer(who(2, { ip: '10.9.1.3' }), { roundId: 2, outcome: 'home' }, T + 2);
      // the rule when the cards are given decides: "either" makes them one person, who has the score's card
      set('cards.repeat_by', mode);
      const s = settleRound(db, 2, { home: 1, away: 0 }, KICK, 'fares');
      const ids = s.rounds.map((t) => db.prepare('SELECT device_id FROM card_wins WHERE round_id = ?').all(t.round.id).map((x) => (x as { device_id: string }).device_id));
      expect(ids).toEqual(mode === 'either' ? [[dev(1)], []] : [[dev(1)], [dev(2)]]);
    });

  it('the preview by lottery: out of who wins at most the score\'s winners among those on both paths by the repeat rule', () => {
    set('cards.repeat_by', 'device');
    fromPool(1, 1, 'score', 1, 'lottery');
    fromPool(1, 1, 'outcome', 1, 'lottery');
    answer(who(1), { roundId: 1, home: 1, away: 0 }, T + 1);
    answer(who(5), { roundId: 1, home: 1, away: 0 }, T + 2);
    answer(who(2, { ip: '10.9.1.3' }), { roundId: 2, outcome: 'home' }, T + 3);
    answer(who(3), { roundId: 2, outcome: 'home' }, T + 4);
    const excluded = () => previewResult(db, 1, { home: 1, away: 0 }, KICK).tiers.map((t) => t.excluded);
    expect(excluded()).toEqual([0, 0]);
    // "either": 2 is 1 on another browser; 1 may win the score's card: one may go
    set('cards.repeat_by', 'either');
    expect(excluded()).toEqual([0, 1]);
  });

  it('the preview to the earliest: out of who wins only the score\'s sure winners on both paths by the repeat rule', () => {
    set('cards.repeat_by', 'device');
    fromPool(1, 1, 'score', 1, 'first');
    fromPool(1, 2, 'outcome', 1, 'first');
    answer(who(1), { roundId: 1, home: 1, away: 0 }, T + 1);
    answer(who(5), { roundId: 1, home: 1, away: 0 }, T + 2);
    // 2 is 1 on another browser, 6 is 5 on another: by "either", 1 takes the score's card, 5 does not
    answer(who(2, { ip: '10.9.1.3' }), { roundId: 2, outcome: 'home' }, T + 3);
    answer(who(6, { ip: '10.9.5.3' }), { roundId: 2, outcome: 'home' }, T + 4);
    set('cards.repeat_by', 'either');
    expect(previewResult(db, 1, { home: 1, away: 0 }, KICK).tiers.map((t) => [t.right, t.excluded, t.winners])).toEqual([
      [2, 0, 1],
      [2, 1, 1],
    ]);
    const s = settleRound(db, 1, { home: 1, away: 0 }, KICK, 'fares');
    expect(s.rounds.map((t) => t.round.winnersList.map((w) => w.ip))).toEqual([['10.9.1.3'], ['10.9.5.3']]);
  });

  it('browsers that keep no id are people by their address: another address is another person', () => {
    set('cards.repeat_by', 'device');
    fromPool(1, 1, 'score', 1, 'first');
    fromPool(1, 1, 'outcome', 1, 'first');
    answer(who(1, { deviceId: null }), { roundId: 1, home: 1, away: 0 }, T + 1);
    answer(who(2, { deviceId: null }), { roundId: 2, outcome: 'home' }, T + 2);
    const s = settleRound(db, 2, { home: 1, away: 0 }, KICK, 'fares');
    expect(s.rounds.map((t) => t.round.winnersList.map((w) => w.ip))).toEqual([['10.9.1.3'], ['10.9.2.3']]);
  });

  it('by lottery: each prize draws among its own path; the score\'s right ones not drawn are not drawn again for who wins', () => {
    fromPool(1, 1, 'score', 1, 'lottery');
    pasted('W-1', 1, 'outcome', 'lottery');
    for (const n of [1, 2, 3]) answer(who(n), { roundId: 1, home: 1, away: 0 }, T + n);
    for (const n of [4, 5]) answer(who(n), { roundId: 1, outcome: 'home' }, T + n);
    // the preview by lottery: nobody of who wins is on the score's path, so nobody is taken out of it
    expect(previewResult(db, 1, { home: 1, away: 0 }, KICK).tiers.map((t) => [t.kind, t.right, t.excluded, t.winners])).toEqual([
      ['score', 3, 0, 1],
      ['outcome', 2, 0, 1],
    ]);
    // the lottery takes the last one each time: no change of order; 1 wins the score, 4 who wins
    const s = settleRound(db, 1, { home: 1, away: 0 }, KICK, 'fares', (n) => n - 1);
    expect(s.rounds.map((t) => t.round.winnersList.map((w) => w.ip))).toEqual([['10.9.1.3'], ['10.9.4.3']]);
    expect(previewResult(db, 1, { home: 1, away: 0 }, KICK).tiers.map((t) => t.kind)).toEqual(['score']);
  });
});

describe('the owner\'s texts (ق-11.93)', () => {
  it('the general one: its default, the owner\'s, none', () => {
    fromPool();
    const note = () => (predictLook(db, T, who(1)) as { note: string | null }).note;
    expect(note()).toBe('توقّع نتيجة المباراة قبل صافرة البداية، وقد تربح كرتاً مجانياً. بالتوفيق!');
    set('cards.predict.note', '  شجّع فريقك  ');
    expect(note()).toBe('شجّع فريقك');
    set('cards.predict.note', '');
    expect(note()).toBeNull();
    set('cards.predict.note', 5);
    expect(note()).toBe('توقّع نتيجة المباراة قبل صافرة البداية، وقد تربح كرتاً مجانياً. بالتوفيق!');
  });

  it('a match\'s own: on both its rounds, at any time, even after the cards were given; empty clears it', () => {
    fromPool(1, 1);
    pasted('W-1', 1, 'outcome');
    const notes = () => db.prepare('SELECT id, note FROM prediction_rounds ORDER BY id').all();
    expect(changeRound(db, 1, { note: '  كرت 500 للنتيجة\nوكرت 200 للفائز ' }, T)).toMatchObject({ note: 'كرت 500 للنتيجة\nوكرت 200 للفائز' });
    expect(notes()).toEqual([
      { id: 1, note: 'كرت 500 للنتيجة\nوكرت 200 للفائز' },
      { id: 2, note: 'كرت 500 للنتيجة\nوكرت 200 للفائز' },
    ]);
    settleRound(db, 1, { home: 0, away: 0 }, KICK, 'fares');
    expect(changeRound(db, 2, { note: 'شكراً لكل من شارك' }, KICK + 60).note).toBe('شكراً لكل من شارك');
    expect(changeRound(db, 2, { note: '   ' }, KICK + 60).note).toBeNull();
    expect(changeRound(db, 1, { note: null }, KICK + 60).note).toBeNull();
    expect(fails(() => changeRound(db, 1, { note: 'ن'.repeat(301) }, T)).publicMessage).toBe('نص المباراة 300 حرف على الأكثر.');
    expect(changeRound(db, 1, { note: 'ن'.repeat(300) }, KICK + 60).note).toHaveLength(300);
    // a round opened next to one with a text takes it
    fromPool(2, 1);
    changeRound(db, 3, { note: 'نص الأهلي' }, T);
    expect(pasted('W-5', 2, 'outcome').note).toBe('نص الأهلي');
  });
});

describe('the cards each winner takes (ق-11.100 to ق-11.105)', () => {
  const more = (n: number, pool = 1, from = 7) => {
    db.raw.exec(`INSERT INTO card_batches (id, pool_id, lines, added, duplicates, invalid, created_at) VALUES (${100 + pool}, ${pool}, ${n}, ${n}, 0, 0, 1)`);
    for (let i = from; i < from + n; i++) db.prepare('INSERT INTO cards (code, pool_id, batch_id) VALUES (?, ?, ?)').run(`K-${i}`, pool, 100 + pool);
  };
  const open = (body: Record<string, unknown>) => createRound(db, { matchId: 1, kind: 'score', draw: 'first', commit: true, ...body }, T, 'fares').round as RoundAdmin;
  const wins = () =>
    db.prepare('SELECT w.id, c.code, w.round_id AS roundId, w.device_id AS deviceId, w.lead_id AS lead FROM card_wins w JOIN cards c ON c.id = w.card_id ORDER BY w.id').all() as {
      id: number;
      code: string;
      roundId: number;
      deviceId: string;
      lead: number | null;
    }[];

  it('one by default; 1 to 10; a pool holds winners × the cards each takes, the oldest first', () => {
    expect(fromPool(1, 2).perWinner).toBe(1);
    cancelRound(db, 1, T, 'fares');
    for (const bad of [0, 11, 1.5, '2'])
      expect(fails(() => createRound(db, { matchId: 1, kind: 'score', poolId: 1, winners: 1, perWinner: bad, commit: true }, T, 'fares')).code, String(bad)).toBe('VALIDATION');
    const r = open({ poolId: 1, winners: 2, perWinner: 3 });
    expect(r).toMatchObject({ winners: 2, perWinner: 3, cards: { held: 6, given: 0, leftover: 0 } });
    expect(['K-1', 'K-2', 'K-3', 'K-4', 'K-5', 'K-6'].map((c) => status(c).status)).toEqual(Array(6).fill('reserved'));
    // the pool short of winners × the cards each takes
    match(4, 'fd-4', KICK, 'الفيحاء', 'الرائد');
    more(5);
    expect(fails(() => createRound(db, { matchId: 4, kind: 'score', poolId: 1, winners: 2, perWinner: 3, commit: true }, T, 'fares')).publicMessage).toBe('في «عادي 200» 5 كرت متاح فقط، والمطلوب 6.');
    expect(createRound(db, { matchId: 4, kind: 'score', poolId: 1, winners: 1, perWinner: 5, commit: true }, T, 'fares').round).toMatchObject({ winners: 1, perWinner: 5, cards: { held: 5 } });
    // what a phone sees: the winners and the cards each takes
    expect(matches(who(1))[0]?.tiers).toEqual([{ roundId: 2, kind: 'score', winners: 2, perWinner: 3, state: 'open', verdict: null, cards: [] }]);
  });

  it('changed before the kickoff: the pool holds the difference or takes it back; the winners and the cards each takes together', () => {
    more(6);
    open({ poolId: 1, winners: 2 });
    expect(changeRound(db, 1, { perWinner: 3 }, T)).toMatchObject({ winners: 2, perWinner: 3, cards: { held: 6 } });
    expect(changeRound(db, 1, { winners: 3, perWinner: 4 }, T)).toMatchObject({ winners: 3, perWinner: 4, cards: { held: 12 } });
    expect(changeRound(db, 1, { perWinner: 2 }, T)).toMatchObject({ winners: 3, perWinner: 2, cards: { held: 6 } });
    // the newest go back, as with the winners
    expect(['K-6', 'K-7'].map((c) => status(c).status)).toEqual(['reserved', 'available']);
    expect(changeRound(db, 1, { winners: 1 }, T)).toMatchObject({ winners: 1, perWinner: 2, cards: { held: 2 } });
    expect(fails(() => changeRound(db, 1, { perWinner: 11 }, T)).code).toBe('VALIDATION');
    expect(fails(() => changeRound(db, 1, { perWinner: 0 }, T)).code).toBe('VALIDATION');
    expect(fails(() => changeRound(db, 1, { winners: 2, perWinner: 7 }, T)).publicMessage).toBe('في «عادي 200» 10 كرت متاح فقط، والمطلوب 12.');
    expect(changeRound(db, 1, { winners: 1, perWinner: 2 }, T)).toMatchObject({ winners: 1, perWinner: 2, cards: { held: 2 } });
    expect(fails(() => changeRound(db, 1, { perWinner: 3 }, KICK)).publicMessage).toBe('بدأت المباراة: لا يتغيّر إعداد التوقع بعد الصافرة.');
  });

  it('pasted cards make whole winners: their count divided by the cards each takes (ق-11.102)', () => {
    expect(fails(() => open({ cards: 'M-1\nM-2\nM-3\nM-4\nM-5\nM-6\nM-7', perWinner: 3 })).publicMessage).toBe('عدد الكروت الجديدة 7 لا ينقسم على 3 (الكروت لكل فائز): يلزم 6 أو 9.');
    expect(fails(() => open({ cards: 'M-1\nM-2', perWinner: 3 })).publicMessage).toBe('عدد الكروت الجديدة 2 لا ينقسم على 3 (الكروت لكل فائز): يلزم 3.');
    // nothing kept from a refused paste
    expect(db.prepare('SELECT count(*) AS n FROM prediction_rounds').get()).toEqual({ n: 0 });
    expect(status('M-1')).toBeNull();
    // the look counts the new cards; the owner's screen divides them
    expect(createRound(db, { matchId: 1, kind: 'score', cards: 'M-1\nM-2\nM-3\nM-4\nM-5\nM-6\nM-7', perWinner: 3, commit: false }, T, 'fares')).toMatchObject({ committed: false, look: { fresh: 7 } });
    expect(open({ cards: 'M-1\nM-2\nM-3\nM-4\nM-5\nM-6\nK-1', perWinner: 3 })).toMatchObject({ winners: 2, perWinner: 3, cards: { held: 6 } });
    expect(fails(() => createRound(db, { matchId: 2, kind: 'score', cards: 'M-9', winners: 1, perWinner: 1, commit: true }, T, 'fares')).code).toBe('VALIDATION');
    // more pasted later: whole winners again
    expect(fails(() => addRoundCards(db, 1, { cards: 'M-7\nM-8', commit: true }, T, 'fares')).publicMessage).toBe('عدد الكروت الجديدة 2 لا ينقسم على 3 (الكروت لكل فائز): يلزم 3.');
    expect(status('M-7')).toBeNull();
    expect(addRoundCards(db, 1, { cards: 'M-7\nM-8', commit: false }, T, 'fares')).toMatchObject({ committed: false, look: { fresh: 2 } });
    expect(addRoundCards(db, 1, { cards: 'M-7\nM-8\nM-9', commit: true }, T, 'fares').round).toMatchObject({ winners: 3, cards: { held: 9 } });
    // the cards each takes changed: the winners follow, when the cards divide
    expect(changeRound(db, 1, { perWinner: 1 }, T)).toMatchObject({ winners: 9, perWinner: 1, cards: { held: 9 } });
    expect(fails(() => changeRound(db, 1, { perWinner: 2 }, T)).publicMessage).toBe('كروت هذه المباراة 9، ولا تنقسم على 2 (الكروت لكل فائز): اختر عدداً يقسمها، أو ألصق كروتاً تكمّلها.');
    expect(fails(() => changeRound(db, 1, { perWinner: 2 }, T)).details).toEqual({ perWinner: '9 cards are not a whole number of winners of 2' });
    // the winners sent with it must be those the cards make
    expect(fails(() => changeRound(db, 1, { perWinner: 9, winners: 2 }, T)).code).toBe('VALIDATION');
    expect(changeRound(db, 1, { perWinner: 9, winners: 1 }, T)).toMatchObject({ winners: 1, perWinner: 9, cards: { held: 9 } });
    expect(changeRound(db, 1, { winners: 1, draw: 'lottery' }, T)).toMatchObject({ winners: 1, draw: 'lottery' });
    expect(fails(() => changeRound(db, 1, { winners: 3 }, T)).code).toBe('VALIDATION');
  });

  it('each winner takes all its cards together, the oldest first; the first is the prediction\'s and the others name it (ق-11.103)', () => {
    open({ poolId: 1, winners: 2, perWinner: 3 });
    for (const n of [1, 2, 3]) answer(who(n), { roundId: 1, home: 2, away: 1 }, T + n);
    answer(who(4), { roundId: 1, home: 0, away: 0 }, T + 4);
    expect(previewResult(db, 1, { home: 2, away: 1 }, KICK).tiers).toEqual([{ roundId: 1, kind: 'score', draw: 'first', right: 3, excluded: 0, winners: 2, perWinner: 3, cards: 6, late: 0 }]);
    expect(previewResult(db, 1, { home: 1, away: 1 }, KICK).tiers[0]).toMatchObject({ right: 0, winners: 0, cards: 0 });
    const s = settleOne(1, { home: 2, away: 1 }, KICK + 60, 'fares');
    expect(s).toMatchObject({ winners: 2, given: 6, returned: 0, round: { cards: { held: 0, given: 6 } } });
    expect(wins()).toEqual([
      { id: 1, code: 'K-1', roundId: 1, deviceId: dev(1), lead: null },
      { id: 2, code: 'K-2', roundId: 1, deviceId: dev(1), lead: 1 },
      { id: 3, code: 'K-3', roundId: 1, deviceId: dev(1), lead: 1 },
      { id: 4, code: 'K-4', roundId: 1, deviceId: dev(2), lead: null },
      { id: 5, code: 'K-5', roundId: 1, deviceId: dev(2), lead: 4 },
      { id: 6, code: 'K-6', roundId: 1, deviceId: dev(2), lead: 4 },
    ]);
    expect(db.prepare('SELECT win_id FROM predictions WHERE round_id = 1 ORDER BY id').all()).toEqual([{ win_id: 1 }, { win_id: 4 }, { win_id: null }, { win_id: null }]);
    expect(s.round.winnersList.map((w) => w.codes)).toEqual([
      ['K-1', 'K-2', 'K-3'],
      ['K-4', 'K-5', 'K-6'],
    ]);
    // the winner's phone: all of them; the right one not drawn and the wrong one: none
    const t = (n: number) => matches(who(n), KICK + 120)[0]?.tiers[0];
    expect(t(2)).toMatchObject({ verdict: 'won', perWinner: 3 });
    expect(t(2)?.cards).toEqual([
      { id: 4, code: 'K-4', wonAt: iso(KICK + 60) },
      { id: 5, code: 'K-5', wonAt: iso(KICK + 60) },
      { id: 6, code: 'K-6', wonAt: iso(KICK + 60) },
    ]);
    expect(t(3)).toMatchObject({ verdict: 'right', cards: [] });
    expect(t(4)).toMatchObject({ verdict: 'wrong', cards: [] });
    // another browser on the winner's address sees them; one with cards of its own does not (ق-11.12)
    expect(matches(who(20, { ip: '10.9.1.3' }), KICK + 120)[0]?.tiers[0]?.cards.map((c) => c.code)).toEqual(['K-1', 'K-2', 'K-3']);
    // «كروتي»: every card, each its own line with the match and the prize; seen together
    const mine = myCards(db, who(1), KICK + 120);
    expect(mine.items.map((c) => [c.id, c.code, c.match, c.tier, c.prize, c.seen])).toEqual([
      [3, 'K-3', 'الهلال × النصر', 'score', 1, false],
      [2, 'K-2', 'الهلال × النصر', 'score', 1, false],
      [1, 'K-1', 'الهلال × النصر', 'score', 1, false],
    ]);
    expect(myCards(db, who(2), KICK + 120).items.map((c) => c.prize)).toEqual([4, 4, 4]);
    expect(markSeen(db, who(1), { ids: [1, 2, 3] }, KICK + 130)).toEqual({ marked: 3 });
    expect(markSeen(db, who(1), { ids: [4] }, KICK + 130)).toEqual({ marked: 0 });
  });

  it('all of a winner\'s cards or none: a winner the cards left cannot fill takes nothing, and they go back', () => {
    open({ poolId: 1, winners: 2, perWinner: 2 });
    for (const n of [1, 2]) answer(who(n), { roundId: 1, home: 1, away: 0 }, T + n);
    // one held card gone back by hand: three for two winners of two
    db.raw.exec("UPDATE cards SET status = 'available', round_id = NULL WHERE code = 'K-4'");
    const s = settleOne(1, { home: 1, away: 0 }, KICK, 'fares');
    expect(s).toMatchObject({ winners: 1, given: 2, returned: 1 });
    expect(wins().map((w) => [w.code, w.deviceId, w.lead])).toEqual([
      ['K-1', dev(1), null],
      ['K-2', dev(1), 1],
    ]);
    expect(status('K-3')).toEqual({ status: 'available', roundId: null, poolId: 1 });
  });

  it('two prizes, each its own count and its own path (ق-11.106); pasted cards too', () => {
    open({ poolId: 1, winners: 1, perWinner: 2 });
    createRound(db, { matchId: 1, kind: 'outcome', draw: 'first', cards: 'W-1\nW-2\nW-3\nW-4', perWinner: 2, commit: true }, T, 'fares');
    answer(who(1), { roundId: 1, home: 2, away: 0 }, T + 1);
    answer(who(2), { roundId: 1, outcome: 'home' }, T + 2);
    answer(who(3), { roundId: 1, outcome: 'home' }, T + 3);
    answer(who(4), { roundId: 1, outcome: 'home' }, T + 4);
    expect(previewResult(db, 1, { home: 2, away: 0 }, KICK).tiers.map((t) => [t.kind, t.right, t.excluded, t.winners, t.cards])).toEqual([
      ['score', 1, 0, 1, 2],
      ['outcome', 3, 0, 2, 4],
    ]);
    const s = settleRound(db, 1, { home: 2, away: 0 }, KICK, 'fares');
    expect(s.rounds.map((t) => [t.round.kind, t.winners, t.given, t.returned, t.leftover])).toEqual([
      ['score', 1, 2, 0, 0],
      ['outcome', 2, 4, 0, 0],
    ]);
    expect(wins().map((w) => [w.code, w.roundId, w.deviceId, w.lead])).toEqual([
      ['K-1', 1, dev(1), null],
      ['K-2', 1, dev(1), 1],
      ['W-1', 2, dev(2), null],
      ['W-2', 2, dev(2), 3],
      ['W-3', 2, dev(3), null],
      ['W-4', 2, dev(3), 5],
    ]);
    expect(matches(who(1), KICK + 60)[0]?.tiers.map((t) => [t.kind, t.verdict, t.cards.length])).toEqual([
      ['score', 'won', 2],
      ['outcome', null, 0],
    ]);
    expect(matches(who(4), KICK + 60)[0]?.tiers.map((t) => [t.kind, t.verdict, t.cards.length])).toEqual([
      ['score', null, 0],
      ['outcome', 'right', 0],
    ]);
  });
});

describe('T134: the predictor\'s name, and the score\'s winners named on the home page (ق-11.108 to ق-11.111)', () => {
  const row = (n: number) => db.prepare('SELECT predictor_name, shown_name, name_hidden, predicted_at FROM predictions WHERE device_id = ?').get(dev(n));
  const named = (n: number, body: Record<string, unknown>, name: unknown, at = T) => predict(db, who(n), { ...body, name }, at);

  it('a name is asked: 2 to 40 letters once cleaned (spaces made one, control and invisible marks out); sent again it changes, the time does not', () => {
    fromPool();
    for (const bad of [undefined, '', ' ', 'س', '  ع  ', 'ع'.repeat(41), 5, null, '\u202Eس'])
      expect(fails(() => named(1, { roundId: 1, home: 1, away: 0 }, bad)).details, JSON.stringify(bad)).toHaveProperty('name');
    expect(db.prepare('SELECT count(*) AS n FROM predictions').get()).toEqual({ n: 0 });
    expect(named(1, { roundId: 1, home: 1, away: 0 }, '  أبو \n  محمد\u200F ', T + 1)).toMatchObject({ ok: true, created: true, match: { mine: { name: 'أبو محمد' } } });
    expect(row(1)).toEqual({ predictor_name: 'أبو محمد', shown_name: null, name_hidden: 0, predicted_at: T + 1 });
    // the same pick, another name: the name changes, the time stays
    expect(named(1, { roundId: 1, home: 1, away: 0 }, 'ع'.repeat(40), T + 9)).toMatchObject({ ok: true, created: false });
    expect(row(1)).toEqual({ predictor_name: 'ع'.repeat(40), shown_name: null, name_hidden: 0, predicted_at: T + 1 });
    expect(cleanName('\u202Bسا\u0000مي\u2029\tنور ')).toBe('سا مي نور');
  });

  it('who wins needs no name (the owner, 15:23): sent without one, or switched to from the score; the score\'s path still asks it', () => {
    fromPool(1, 1, 'score', 1, 'first');
    pasted('W-1', 1, 'outcome', 'first');
    expect(predict(db, who(1), { roundId: 1, outcome: 'home' }, T + 1)).toMatchObject({ ok: true, created: true, match: { mine: { kind: 'outcome', name: null } } });
    expect(row(1)).toEqual({ predictor_name: null, shown_name: null, name_hidden: 0, predicted_at: T + 1 });
    expect(fails(() => predict(db, who(1), { roundId: 1, home: 1, away: 0 }, T + 2)).details).toEqual({ name: '2 to 40 letters' });
    named(1, { roundId: 1, home: 1, away: 0 }, 'سامي', T + 3);
    expect(row(1)).toMatchObject({ predictor_name: 'سامي' });
    // back to who wins without a name: none kept
    expect(predict(db, who(1), { roundId: 1, outcome: 'draw' }, T + 4)).toMatchObject({ ok: true, created: false, match: { mine: { kind: 'outcome', name: null } } });
    expect(row(1)).toEqual({ predictor_name: null, shown_name: null, name_hidden: 0, predicted_at: T + 4 });
    // a match of who wins alone
    match(4, 'fd-4', KICK, 'الفيحاء', 'الرائد');
    pasted('W-9', 4, 'outcome');
    expect(predict(db, who(2), { roundId: 3, outcome: 'away' }, T)).toMatchObject({ ok: true, created: true });
    // a name that is sent is checked even here
    expect(fails(() => predict(db, who(3), { roundId: 3, outcome: 'away', name: 'س' }, T)).details).toHaveProperty('name');
  });

  it('the owner corrects or hides a name; it follows the person across a switch of path; a hidden one stays hidden', () => {
    fromPool(1, 1, 'score', 1, 'first');
    pasted('W-1', 1, 'outcome', 'first');
    named(1, { roundId: 1, home: 1, away: 0 }, 'اسم غير لائق', T + 1);
    named(2, { roundId: 1, outcome: 'home' }, 'سالم', T + 2);
    const list = roundPredictions(db, 1);
    expect(list).toEqual({
      total: 1,
      items: [{ predictionId: 1, name: 'اسم غير لائق', shownName: null, hidden: false, pick: { home: 1, away: 0, outcome: 'home' }, predictedAt: iso(T + 1), ip: '10.9.1.3', device: 'android', late: false, won: false }],
    });
    expect(roundPredictions(db, 2).items.map((p) => [p.name, p.pick])).toEqual([['سالم', { home: null, away: null, outcome: 'home' }]]);
    expect(changePredictionName(db, 1, { shownName: '  مشترك  كريم ' })).toEqual({ predictionId: 1, name: 'اسم غير لائق', shownName: 'مشترك كريم', hidden: false });
    expect(changePredictionName(db, 1, { hidden: true })).toMatchObject({ shownName: 'مشترك كريم', hidden: true });
    for (const bad of [{}, { shownName: 'x' }, { shownName: 'ع'.repeat(41) }, { hidden: 'yes' }, { other: 1 }]) expect(fails(() => changePredictionName(db, 1, bad)).code, JSON.stringify(bad)).toBe('VALIDATION');
    expect(fails(() => changePredictionName(db, 99, { hidden: true })).code).toBe('NOT_FOUND');
    // a switch to who wins keeps the owner's correction and hiding
    named(1, { roundId: 1, outcome: 'home' }, 'اسم آخر', T + 3);
    expect(row(1)).toEqual({ predictor_name: 'اسم آخر', shown_name: 'مشترك كريم', name_hidden: 1, predicted_at: T + 3 });
    // the person's own again, and shown
    const id = (db.prepare('SELECT id FROM predictions WHERE device_id = ?').get(dev(1)) as { id: number }).id;
    expect(changePredictionName(db, id, { shownName: null, hidden: false })).toMatchObject({ name: 'اسم آخر', shownName: null, hidden: false });
    // late ones marked
    db.raw.exec(`UPDATE predictions SET predicted_at = ${KICK} WHERE id = ${id}`);
    expect(roundPredictions(db, 2).items.map((p) => p.late)).toEqual([false, true]);
    expect(fails(() => roundPredictions(db, 99)).code).toBe('NOT_FOUND');
  });

  it('after the result the score\'s winners are named on every phone for the owner\'s hours (24 by default), by the name shown, the hidden ones not; never who wins\' winners, never the others', () => {
    fromPool(1, 3, 'score', 1, 'first');
    pasted('W-1', 1, 'outcome', 'first');
    named(1, { roundId: 1, home: 2, away: 1 }, 'سامي', T + 1);
    named(2, { roundId: 1, home: 2, away: 1 }, 'نور', T + 2);
    named(3, { roundId: 1, home: 2, away: 1 }, 'اسم سيئ', T + 3);
    named(4, { roundId: 1, home: 0, away: 0 }, 'خاسر', T + 4);
    named(5, { roundId: 1, outcome: 'home' }, 'فائز الفائز', T + 5);
    expect(matches(who(9))[0]?.winnerNames).toEqual([]);
    changePredictionName(db, 3, { hidden: true });
    changePredictionName(db, 2, { shownName: 'نور الهدى' });
    const at = KICK + 600;
    settleRound(db, 1, { home: 2, away: 1 }, at, 'fares');
    expect(db.prepare('SELECT kind, winners_visible_until FROM prediction_rounds ORDER BY id').all()).toEqual([
      { kind: 'score', winners_visible_until: at + 24 * 3600 },
      { kind: 'outcome', winners_visible_until: null },
    ]);
    // a phone that predicted nothing sees them; the order they won
    expect(matches(who(9), at + 60)[0]).toMatchObject({ state: 'settled', result: { home: 2, away: 1 }, winnerNames: ['سامي', 'نور الهدى'] });
    // the owner's list says who won
    expect(roundPredictions(db, 1).items.map((x) => [x.name, x.won])).toEqual([
      ['سامي', true],
      ['نور', true],
      ['اسم سيئ', true],
      ['خاسر', false],
    ]);
    // past the two days a match stays on the card while its winners are named; then it goes
    set('cards.predict.winners_hours', 72);
    expect(changeRound(db, 1, { winnersHours: 72 }, at + 60)).toMatchObject({ winnersUntil: iso(at + 72 * 3600) });
    expect(matches(who(9), KICK + 3 * 86_400)[0]?.winnerNames).toEqual(['سامي', 'نور الهدى']);
    expect(matches(who(9), at + 72 * 3600)).toEqual([]);
    // hidden at once; then named again for 24 hours from the result, so already over two days later
    expect(changeRound(db, 1, { hideWinners: true }, at + 120)).toMatchObject({ winnersUntil: iso(at + 120) });
    expect(matches(who(9), at + 121)[0]?.winnerNames).toEqual([]);
    expect(changeRound(db, 1, { winnersHours: 24 }, at + 130).winnersUntil).toBe(iso(at + 24 * 3600));
    expect(matches(who(9), at + 24 * 3600 - 1)[0]?.winnerNames).toHaveLength(2);
    expect(matches(who(9), at + 24 * 3600)[0]?.winnerNames).toEqual([]);
    // hiding past the end leaves the end as it was
    expect(changeRound(db, 1, { hideWinners: true }, at + 30 * 3600).winnersUntil).toBe(iso(at + 24 * 3600));
    // the score's settled prize only; one of the two; 0 to 720
    for (const [id, body] of [[2, { winnersHours: 5 }], [2, { hideWinners: true }]] as const) expect(fails(() => changeRound(db, id, body, at)).publicMessage).toBe('أسماء الفائزين لجائزة النتيجة بالضبط بعد اعتماد نتيجتها.');
    for (const bad of [{ winnersHours: -1 }, { winnersHours: 721 }, { winnersHours: 1.5 }, { hideWinners: false }, { winnersHours: 5, hideWinners: true }]) expect(fails(() => changeRound(db, 1, bad, at)).code, JSON.stringify(bad)).toBe('VALIDATION');
  });

  it('the owner\'s hours when the result is approved; 0 names nobody; a score\'s prize still open has no time', () => {
    fromPool(1, 1);
    named(1, { roundId: 1, home: 1, away: 0 }, 'سامي');
    expect(fails(() => changeRound(db, 1, { winnersHours: 5 }, T)).code).toBe('CONFLICT');
    set('cards.predict.winners_hours', 0);
    settleRound(db, 1, { home: 1, away: 0 }, KICK, 'fares');
    expect(roundsAdmin(db, KICK).rounds[0]).toMatchObject({ winnersUntil: iso(KICK), winnersList: [{ name: 'سامي', shownName: null, hidden: false }] });
    expect(matches(who(9), KICK)[0]?.winnerNames).toEqual([]);
    match(4, 'fd-4', KICK, 'الفيحاء', 'الرائد');
    fromPool(4, 1);
    set('cards.predict.winners_hours', 48);
    expect(predictAdmin(db, KICK).winnersHours).toBe(48);
    set('cards.predict.winners_hours', 721);
    expect(predictAdmin(db, KICK).winnersHours).toBe(24);
    set('cards.predict.winners_hours', 'x');
    named(1, { roundId: 2, home: 0, away: 0 }, 'سامي');
    settleRound(db, 2, { home: 0, away: 0 }, KICK + 10, 'fares');
    // a stored value out of range: the default
    expect(roundsAdmin(db, KICK).rounds.find((r) => r.id === 2)?.winnersUntil).toBe(iso(KICK + 10 + 24 * 3600));
  });
});
