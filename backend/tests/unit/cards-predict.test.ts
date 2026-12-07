// T129.5 — cards/predict.ts: the rounds, the predictions, approving the result and giving the cards
// (decisions ق-11.17 to ق-11.24, and from ق-11.47).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claimCard, type Person } from '../../src/cards/claim.js';
import {
  addRoundCards,
  cancelRound,
  changeRound,
  createRound,
  deleteOldPredictions,
  leftover,
  predict,
  predictAdmin,
  predictLook,
  previewResult,
  readPredictEnabled,
  refreshRounds,
  roundsAdmin,
  settleRound,
  type PredictLook,
  type RoundAdmin,
  type SubRound,
} from '../../src/cards/predict.js';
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
const fromPool = (matchId = 1, winners = 2, kind: 'score' | 'outcome' = 'score', poolId = 1) => createRound(db, { matchId, kind, poolId, winners, commit: true }, T, 'fares').round as RoundAdmin;
const pasted = (cards: string, matchId = 1, kind: 'score' | 'outcome' = 'score') => createRound(db, { matchId, kind, cards, commit: true }, T, 'fares').round as RoundAdmin;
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
const look = (p: Person, at = T): SubRound[] => {
  const l: PredictLook = predictLook(db, at, p);
  if (l.status !== 'active') throw new Error('hidden');
  return l.rounds;
};
const sent = (p: Person, body: Record<string, unknown>, at = T) => predict(db, p, body, at);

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
    expect(predictAdmin(db, T)).toEqual({ enabled: true, problem: 'system_off', open: 1, waiting: 0 });
    set('cards.enabled', true);
    set('cards.predict.enabled', false);
    expect(predictAdmin(db, T)).toEqual({ enabled: false, problem: 'off', open: 1, waiting: 0 });
    expect(predictAdmin(db, KICK)).toEqual({ enabled: false, problem: 'off', open: 0, waiting: 1 });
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
      pool: { id: 1, name: 'عادي 200' },
      winners: 2,
      state: 'open',
      predictions: 0,
      cards: { held: 2, given: 0, leftover: 0 },
      sourceResult: null,
      result: null,
      closedAt: null,
      closedBy: null,
      cancelReason: null,
      winnersList: [],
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
    fromPool(1, 1);
    expect(fails(() => fromPool(1, 1)).publicMessage).toBe('فُعّل التوقع لهذه المباراة من قبل.');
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
        mine: { home: 2, away: 1, outcome: 'home', at: iso(T + 10) },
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
    for (const bad of [{ roundId: 2, home: 1 }, { roundId: 2, home: 1, away: 0, outcome: 'home' }, { roundId: 2, outcome: 'home' }, { roundId: 2, home: 21, away: 0 }, { roundId: 2, home: -1, away: 0 }, { roundId: 2, home: 1.5, away: 0 }, { roundId: 2, home: 1, away: 0, x: 1 }, { roundId: 0, home: 1, away: 0 }])
      expect(fails(() => sent(who(1), bad)).code, JSON.stringify(bad)).toBe('VALIDATION');
    expect(sent(who(1), { roundId: 2, home: 20, away: 0 }).ok).toBe(true);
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
    settleRound(db, 1, { home: 0, away: 0 }, KICK + 100, 'fares');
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
    settleRound(db, 1, { home: 1, away: 0 }, KICK + 10, 'fares');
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
    expect(fails(() => settleRound(db, 1, { home: 2, away: 1 }, KICK - 1, 'fares')).publicMessage).toBe('لم تبدأ المباراة بعد: تُعتمد النتيجة بعد الصافرة.');
    expect(previewResult(db, 1, { home: 2, away: 1 }, KICK + 7000)).toEqual({ right: 4, winners: 3, late: 0 });
    expect(previewResult(db, 1, { home: 0, away: 0 }, KICK + 7000)).toEqual({ right: 0, winners: 0, late: 0 });
    const s = settleRound(db, 1, { home: 2, away: 1 }, KICK + 7200, 'fares');
    expect(s).toMatchObject({ given: 3, returned: 0, leftover: 0, round: { state: 'settled', result: { home: 2, away: 1 }, closedAt: iso(KICK + 7200), closedBy: 'fares', cards: { held: 0, given: 3, leftover: 0 } } });
    expect(s.round.winnersList).toEqual([
      { code: 'K-1', ip: '10.9.2.3', device: 'android', pick: { home: 2, away: 1, outcome: 'home' }, predictedAt: iso(T + 2) },
      { code: 'K-2', ip: '10.9.3.3', device: 'android', pick: { home: 2, away: 1, outcome: 'home' }, predictedAt: iso(T + 3) },
      { code: 'K-3', ip: '10.9.6.3', device: 'android', pick: { home: 2, away: 1, outcome: 'home' }, predictedAt: iso(T + 6) },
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
    const v = (n: number) => look(who(n), KICK + 7300)[0] as SubRound;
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
    expect(fails(() => settleRound(db, 1, { home: 2, away: 1 }, KICK + 7400, 'fares')).publicMessage).toBe('وُزّعت كروت هذه المباراة من قبل.');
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
    const s = settleRound(db, 1, { home: 3, away: 1 }, KICK + 60, 'fares');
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
    expect(settleRound(db, 2, { home: 0, away: 0 }, T + 7200, 'fares').given).toBe(1);
  });

  it('who wins: the outcome; a draw too', () => {
    fromPool(1, 2, 'outcome');
    sent(who(1), { roundId: 1, outcome: 'away' }, T + 1);
    sent(who(2), { roundId: 1, outcome: 'draw' }, T + 2);
    sent(who(3), { roundId: 1, outcome: 'draw' }, T + 3);
    sent(who(4), { roundId: 1, outcome: 'home' }, T + 4);
    expect(previewResult(db, 1, { home: 1, away: 1 }, KICK)).toEqual({ right: 2, winners: 2, late: 0 });
    expect(previewResult(db, 1, { home: 0, away: 3 }, KICK)).toEqual({ right: 1, winners: 1, late: 0 });
    expect(settleRound(db, 1, { home: 2, away: 2 }, KICK, 'fares').round.winnersList.map((w) => w.ip)).toEqual(['10.9.2.3', '10.9.3.3']);
  });

  it('a prediction sent after the real kickoff does not count (the source moved the kickoff earlier)', () => {
    fromPool(1, 3);
    sent(who(1), { roundId: 1, home: 1, away: 0 }, T + 100);
    sent(who(3), { roundId: 1, home: 1, away: 0 }, T + 600);
    sent(who(2), { roundId: 1, home: 1, away: 0 }, T + 900);
    // the source says it kicked off at T + 600: the one sent at that very second is late too
    db.prepare('UPDATE matches SET kickoff_at = ? WHERE id = 1').run(T + 600);
    expect(previewResult(db, 1, { home: 1, away: 0 }, T + 7200)).toEqual({ right: 1, winners: 1, late: 2 });
    expect(settleRound(db, 1, { home: 1, away: 0 }, T + 7200, 'fares').round.winnersList.map((w) => w.ip)).toEqual(['10.9.1.3']);
  });

  it('the result: whole numbers 0 to 99', () => {
    fromPool(1, 1);
    for (const bad of [{ home: -1, away: 0 }, { home: 100, away: 0 }, { home: 1 }, { home: 1.5, away: 0 }, { home: 1, away: 0, x: 1 }])
      expect(fails(() => settleRound(db, 1, bad, KICK, 'fares')).code, JSON.stringify(bad)).toBe('VALIDATION');
    expect(settleRound(db, 1, { home: 99, away: 0 }, KICK, 'fares').round.result).toEqual({ home: 99, away: 0 });
    expect(fails(() => settleRound(db, 99, { home: 1, away: 0 }, KICK, 'fares')).code).toBe('NOT_FOUND');
  });

  it('pasted cards: the oldest go first; the rest are left for the owner to move or delete (ق-11.19)', () => {
    pasted('M-1\nM-2\nM-3');
    sent(who(1), { roundId: 1, home: 1, away: 0 }, T + 1);
    expect(fails(() => leftover(db, 1, { action: 'delete' }, T)).publicMessage).toBe('المباراة ما زالت مفتوحة: الكروت الباقية تُدار بعد التوزيع أو الإلغاء.');
    const s = settleRound(db, 1, { home: 1, away: 0 }, KICK, 'fares');
    expect(s).toMatchObject({ given: 1, returned: 0, leftover: 2, round: { cards: { held: 0, given: 1, leftover: 2 } } });
    expect(s.round.winnersList[0]?.code).toBe('M-1');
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
    settleRound(db, 1, { home: 1, away: 0 }, KICK, 'fares');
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
    expect(fails(() => settleRound(db, 2, { home: 1, away: 0 }, KICK + 7200, 'fares')).publicMessage).toBe('أُلغي التوقع لهذه المباراة.');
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
    settleRound(db, 1, { home: 1, away: 0 }, KICK + 60, 'fares');
    const l = roundsAdmin(db, T);
    expect(l.rounds.map((r) => [r.id, r.state])).toEqual([
      [2, 'open'],
      [1, 'settled'],
      [3, 'cancelled'],
    ]);
    expect(l.upcoming).toEqual([
      { matchId: 5, competition: 'ودية', home: 'فريق أ', away: 'فريق ب', kickoff: iso(T + 900), hidden: true, roundId: null },
      { matchId: 8, competition: 'دوري التجربة', home: 'ملغى', away: 'توقعها', kickoff: iso(T + 1200), hidden: false, roundId: null },
      { matchId: 1, competition: 'دوري التجربة', home: 'الهلال', away: 'النصر', kickoff: iso(KICK), hidden: false, roundId: 1 },
      { matchId: 2, competition: 'دوري التجربة', home: 'الأهلي', away: 'الاتحاد', kickoff: iso(T + 7200), hidden: false, roundId: 2 },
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
    settleRound(db, 1, { home: 1, away: 0 }, KICK, 'fares');
    expect(deleteOldPredictions(db, KICK + 90 * DAY)).toBe(0);
    // through the nightly clean-up itself
    expect(nightlyCleanup(db, (KICK + 90 * DAY + 1) * 1000).predictions).toBe(1);
    expect(db.prepare('SELECT round_id FROM predictions').all()).toEqual([{ round_id: 2 }]);
    expect(db.prepare('SELECT count(*) AS n FROM card_wins').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT count(*) AS n FROM prediction_rounds').get()).toEqual({ n: 2 });
  });
});
