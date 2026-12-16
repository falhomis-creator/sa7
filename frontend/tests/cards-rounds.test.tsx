// T129.5 — The owner's side of "توقّع المباراة واربح" (contract 6.11; decisions ق-11.17 to ق-11.22, from
// ق-11.47): its switch and line, opening a match from a pool or with its own cards, changing it before
// the kickoff, the result with how many win before the button, the winners, the cards left.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { byMatch, pickWords, predictProblemText, predictRule, type NameView, type PredictionAdmin, type RoundAdmin, type RoundsList, type TierPreview, type UpcomingMatch } from '../src/admin/CardRounds';
import type { CardSettings, Pool } from '../src/admin/Cards';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';

const S = Math.floor(Date.parse('2026-12-07T15:00:00Z') / 1000);
const iso = (s: number) => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
const SETTINGS: CardSettings = { enabled: true, dailyCap: 0, repeatBlock: true, repeatDays: 7, repeatBy: 'either' };
const pool = (id: number, name: string, more: Partial<Pool> = {}): Pool => ({ id, name, sortOrder: id, archived: false, available: 0, reserved: 0, won: 0, createdAt: S, ...more });
const coming = (matchId: number, more: Partial<UpcomingMatch> = {}): UpcomingMatch => ({ matchId, competition: 'دوري روشن', home: 'الهلال', away: 'النصر', kickoff: iso(S + 3600), hidden: false, rounds: { score: null, outcome: null }, ...more });
const round = (id: number, more: Partial<RoundAdmin> = {}): RoundAdmin => ({
  id,
  matchId: id,
  competition: 'دوري روشن',
  home: 'الهلال',
  away: 'النصر',
  kickoff: iso(S + 3600),
  kind: 'score',
  draw: 'lottery',
  note: null,
  pairId: null,
  pool: { id: 1, name: 'عادي 200' },
  winners: 3,
  perWinner: 1,
  state: 'open',
  predictions: 0,
  cards: { held: 3, given: 0, leftover: 0 },
  sourceResult: null,
  result: null,
  closedAt: null,
  closedBy: null,
  cancelReason: null,
  winnersList: [],
  winnersUntil: null,
  createdAt: iso(S - 60),
  createdBy: 'fares',
  ...more,
});
/** A match's two prizes: the score's (id) and who wins (id + 1), paired. */
const pair = (id: number, more: Partial<RoundAdmin> = {}, other: Partial<RoundAdmin> = {}): RoundAdmin[] => [
  round(id, { pairId: id + 1, ...more }),
  round(id + 1, { matchId: id, kind: 'outcome', pairId: id, pool: null, winners: 10, cards: { held: 10, given: 0, leftover: 0 }, ...more, ...other }),
];

interface Call {
  method: string;
  url: string;
  body: Record<string, unknown> | undefined;
}
let calls: Call[];
let list: RoundsList;
let predictOn: boolean;
let predictNote: string | null;
let winnersHours: number;
/** T134: a prize's predictions with their names, by round. */
let predictionsOf: Record<number, PredictionAdmin[]>;
let nextId: number;
let previewed: TierPreview[] | null;
let override: (c: Call) => Response | null;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const refuse = (status: number, code: string, message: string) => json({ error: { code, message, details: null } }, status);
const pools = [pool(1, 'عادي 200', { available: 40 }), pool(2, 'مميز 500', { available: 2 }), pool(3, 'قديمة', { archived: true, available: 9 })];
/** The rounds of a round's match in the same state: itself and its pair. */
const matchOf = (id: number) => {
  const r = list.rounds.find((x) => x.id === id) as RoundAdmin;
  return list.rounds.filter((x) => x.id === r.id || (r.pairId !== null && x.id === r.pairId)).sort((x, y) => (x.kind === 'score' ? -1 : 1) - (y.kind === 'score' ? -1 : 1));
};

function backend(c: Call): Response {
  const path = c.url.split('?')[0] as string;
  const b = c.body ?? {};
  if (path === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0 } });
  if (path === '/api/admin/cards') {
    const off = { enabled: false, start: '21:00', count: 20, minutes: 60, poolId: null };
    return json({
      today: '2026-12-07',
      totals: { available: 40, reserved: 3, wonToday: 0, wonTotal: 0 },
      pools,
      settings: SETTINGS,
      lucky: { settings: off, pool: null, problem: 'off', state: { status: 'hidden', now: iso(S) }, window: { startAt: iso(S + 3 * 3600), endAt: iso(S + 4 * 3600), open: false } },
      treasure: { settings: { enabled: false, seconds: 120, chance: 20, daily: 0, poolId: null, dlBlock: true, dlGb: 2, dlHours: 24, note: '', dlNote: '' }, pool: null, problem: 'off', givenToday: 0, stopped: null, excluded: { devices: 0, addresses: 0 } },
      predict: { enabled: predictOn, note: predictNote, problem: predictOn ? null : 'off', open: list.rounds.filter((r) => r.state === 'open').length, waiting: list.rounds.filter((r) => r.state === 'waiting').length, winnersHours },
      raffle: { enabled: false, winnersHours: 24, problem: 'off', open: 0, waiting: 0, soon: 0, daily: 0, skipped: 0 },
    });
  }
  if (path === '/api/admin/settings' && c.method === 'PUT') {
    const ch = b.changes as Record<string, unknown>;
    if ('cards.predict.enabled' in ch) predictOn = ch['cards.predict.enabled'] === true;
    if ('cards.predict.note' in ch) predictNote = String(ch['cards.predict.note']).trim() || null;
    if ('cards.predict.winners_hours' in ch) winnersHours = ch['cards.predict.winners_hours'] as number;
    return json({ applied: [], reloaded: false, values: {} });
  }
  if (path === '/api/admin/cards/rounds' && c.method === 'GET') return json(list);
  if (path === '/api/admin/cards/rounds' && c.method === 'POST') {
    if (!b.commit) return json({ committed: false, look: { lines: 4, fresh: 2, duplicates: { inFile: 1, existing: 1, samples: ['K-1'] }, invalid: { count: 0, samples: [] } }, round: null });
    const kind = b.kind as RoundAdmin['kind'];
    const m = list.upcoming.find((x) => x.matchId === b.matchId) as UpcomingMatch;
    const other = kind === 'score' ? m.rounds.outcome : m.rounds.score;
    const r = round(nextId++, { matchId: b.matchId as number, kind, draw: b.draw as RoundAdmin['draw'], pairId: other, winners: (b.winners as number) ?? 2, pool: b.poolId ? { id: 1, name: 'عادي 200' } : null });
    list = {
      rounds: [...list.rounds.map((x) => (x.id === other ? { ...x, pairId: r.id } : x)), r],
      upcoming: list.upcoming.map((x) => (x.matchId === b.matchId ? { ...x, rounds: { ...x.rounds, [kind]: r.id } } : x)),
    };
    return json({ committed: true, look: { available: 40 }, round: r }, 201);
  }
  const preview = /^\/api\/admin\/cards\/rounds\/(\d+)\/preview$/.exec(path);
  if (preview) {
    if (previewed) return json({ tiers: previewed });
    return json({ tiers: matchOf(Number(preview[1])).map((r) => (b.home === 2 && b.away === 1 ? { roundId: r.id, kind: r.kind, draw: r.draw, right: 5, excluded: 0, winners: 3, perWinner: r.perWinner, cards: 3 * r.perWinner, late: 1 } : { roundId: r.id, kind: r.kind, draw: r.draw, right: 1, excluded: 0, winners: 1, perWinner: r.perWinner, cards: r.perWinner, late: 0 })) });
  }
  const settle = /^\/api\/admin\/cards\/rounds\/(\d+)\/settle$/.exec(path);
  if (settle) {
    const ids = matchOf(Number(settle[1])).map((r) => r.id);
    list = { ...list, rounds: list.rounds.map((r) => (ids.includes(r.id) ? { ...r, state: 'settled', result: { home: b.home as number, away: b.away as number } } : r)) };
    return json({ rounds: ids.map((id) => ({ round: list.rounds.find((r) => r.id === id), given: 3, returned: 0, leftover: 0 })) });
  }
  const cancel = /^\/api\/admin\/cards\/rounds\/(\d+)\/cancel$/.exec(path);
  if (cancel) {
    list = { ...list, rounds: list.rounds.map((r) => (r.id === Number(cancel[1]) ? { ...r, state: 'cancelled', cancelReason: 'owner', pairId: null } : r.pairId === Number(cancel[1]) ? { ...r, pairId: null } : r)) };
    return json(list.rounds[0]);
  }
  const cards = /^\/api\/admin\/cards\/rounds\/(\d+)\/cards$/.exec(path);
  if (cards) return json({ committed: b.commit === true, look: { lines: 2, fresh: 2, duplicates: { inFile: 0, existing: 0, samples: [] }, invalid: { count: 0, samples: [] } }, round: list.rounds[0] });
  const put = /^\/api\/admin\/cards\/rounds\/(\d+)$/.exec(path);
  if (put) {
    if ('note' in b) {
      const ids = matchOf(Number(put[1])).map((r) => r.id);
      const note = String(b.note ?? '').trim() || null;
      list = { ...list, rounds: list.rounds.map((r) => (ids.includes(r.id) ? { ...r, note } : r)) };
    }
    return json(list.rounds.find((r) => r.id === Number(put[1])));
  }
  if (/^\/api\/admin\/cards\/rounds\/(\d+)\/leftover$/.test(path)) return json({ moved: 2, deleted: 0, round: list.rounds[0] });
  const listed = /^\/api\/admin\/cards\/rounds\/(\d+)\/predictions$/.exec(path);
  if (listed) {
    const items = predictionsOf[Number(listed[1])] ?? [];
    return json({ items, total: items.length });
  }
  const name = /^\/api\/admin\/cards\/predictions\/(\d+)$/.exec(path);
  if (name && c.method === 'PUT') {
    const id = Number(name[1]);
    const fix = <T extends NameView>(v: T): T => (v.predictionId === id ? { ...v, ...('shownName' in b ? { shownName: b.shownName as string | null } : {}), ...('hidden' in b ? { hidden: b.hidden as boolean } : {}) } : v);
    for (const k of Object.keys(predictionsOf)) predictionsOf[Number(k)] = (predictionsOf[Number(k)] ?? []).map(fix);
    list = { ...list, rounds: list.rounds.map((r) => ({ ...r, winnersList: r.winnersList.map(fix) })) };
    return json({ predictionId: id });
  }
  return refuse(404, 'NOT_FOUND', 'x');
}

beforeEach(() => {
  // the fixtures are of 7 December: «اليوم» is said of that day, whatever day the tests run on
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-12-07T12:00:00Z'));
  calls = [];
  predictOn = false;
  predictNote = 'أهلاً بكم';
  winnersHours = 24;
  predictionsOf = {};
  nextId = 9;
  previewed = null;
  list = { rounds: [], upcoming: [coming(1), coming(2, { home: 'الأهلي', away: 'الاتحاد', hidden: true })] };
  override = () => null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const c: Call = { method: init?.method ?? 'GET', url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
      calls.push(c);
      return override(c) ?? backend(c);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open(path = '/admin/cards?tab=predictions') {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1, name: 'الكروت المجانية' });
  // the tab's own data
  if (path.includes('tab=predictions')) await screen.findByRole('heading', { name: 'افتح التوقع لمباراة' });
  if (path.includes('tab=methods')) await screen.findByRole('region', { name: 'توقّع المباراة واربح' });
}
const sent = (method: string, path: string) => calls.filter((c) => c.method === method && c.url.split('?')[0] === path);
const article = (name = 'الهلال ضد النصر') => screen.findByRole('article', { name });


const P = (more: Partial<{ enabled: boolean; note: string | null; problem: 'system_off' | 'off' | null; open: number; waiting: number }> = {}) => ({ enabled: true, note: null, problem: null, open: 0, waiting: 0, winnersHours: 24, ...more });

describe('the words', () => {
  it('why subscribers do not see it; the overview\'s line; a pick with the names', () => {
    expect(predictProblemText(P({ problem: 'system_off' }))).toBe('الزر العام موقوف: لا يرى المشتركون التوقع حتى تشغّله من أعلى الصفحة.');
    expect(predictProblemText(P({ enabled: false, problem: 'off' }))).toBe('توقّع المباراة موقوف: لا يراه المشتركون ولو فُتحت له مباريات.');
    expect(predictProblemText(P({ open: 2 }))).toBeNull();
    expect(predictRule(P({ enabled: false, problem: 'off', open: 4, waiting: 1 }))).toBe('توقّع المباراة: موقوف.');
    expect(predictRule(P())).toBe('توقّع المباراة: لا مباراة مفتوحة للتوقع الآن.');
    expect(predictRule(P({ open: 2, waiting: 1 }))).toBe('توقّع المباراة: مفتوحة للتوقع 2، وتنتظر النتيجة 1.');
    const r = round(1);
    expect(pickWords(r, { home: 2, away: 0, outcome: 'home' })).toBe('الهلال 2، النصر 0');
    expect(pickWords({ ...r, kind: 'outcome' }, { home: null, away: null, outcome: 'away' })).toBe('فوز النصر');
    expect(pickWords({ ...r, kind: 'outcome' }, { home: null, away: null, outcome: 'draw' })).toBe('تعادل');
  });

  it('the rounds by match: a pair in the same state together, the score\'s first; alone otherwise', () => {
    const [s1, o1] = pair(1) as [RoundAdmin, RoundAdmin];
    const lone = round(5);
    const halfCancelled = [round(6, { pairId: 7 }), round(7, { kind: 'outcome', pairId: 6, state: 'cancelled' })];
    expect(byMatch([o1, lone, s1, ...halfCancelled]).map((g) => g.map((r) => r.id))).toEqual([[1, 2], [5], [6], [7]]);
  });
});

describe('the card in "طرق التوزيع"', () => {
  it('cards.predict.enabled; its counts; the way to the tab; its line in the overview', async () => {
    list = { ...list, rounds: [round(1), round(2, { state: 'waiting' })] };
    await open('/admin/cards?tab=methods');
    const card = screen.getByRole('region', { name: 'توقّع المباراة واربح' });
    expect(within(card).getByRole('status', { name: 'حال توقّع المباراة' }).textContent).toBe('مفتوحة للتوقع: 1 · تنتظر النتيجة: 1');
    expect(within(card).getByText('توقّع المباراة موقوف: لا يراه المشتركون ولو فُتحت له مباريات.')).toBeTruthy();
    fireEvent.click(within(card).getByRole('switch', { name: 'تشغيل توقّع المباراة' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/settings')[0]?.body).toEqual({ changes: { 'cards.predict.enabled': true } }));
    await waitFor(() => expect(within(card).getByRole('switch', { name: 'تشغيل توقّع المباراة' }).getAttribute('aria-checked')).toBe('true'));
    fireEvent.click(within(card).getByRole('switch', { name: 'تشغيل توقّع المباراة' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/settings')[1]?.body).toEqual({ changes: { 'cards.predict.enabled': false } }));
    fireEvent.click(within(card).getByRole('button', { name: 'إلى التوقعات' }));
    expect(await screen.findByRole('heading', { name: 'افتح التوقع لمباراة' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('group', { name: 'أقسام الصفحة' })).getByRole('button', { name: 'نظرة عامة' }));
    expect(await screen.findByText('توقّع المباراة: موقوف.')).toBeTruthy();
  });

  it('the general text: shown as saved, counted, saved trimmed; too long refused before sending', async () => {
    await open('/admin/cards?tab=methods');
    const card = within(screen.getByRole('region', { name: 'توقّع المباراة واربح' }));
    const box = card.getByLabelText('النص العام فوق التوقعات') as HTMLTextAreaElement;
    expect(box.value).toBe('أهلاً بكم');
    const save = card.getByRole('button', { name: 'احفظ النص' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(box, { target: { value: 'ن'.repeat(301) } });
    expect(card.getByText(/301\/300/).parentElement?.className).toContain('text-danger');
    expect(save.disabled).toBe(true);
    fireEvent.change(box, { target: { value: '  شجّع فريقك\nواربح  ' } });
    fireEvent.click(save);
    await waitFor(() => expect(sent('PUT', '/api/admin/settings').map((c) => c.body)).toEqual([{ changes: { 'cards.predict.note': '  شجّع فريقك\nواربح  ' } }]));
    expect(await card.findByText('حُفظ.')).toBeTruthy();
    // its description: two prizes, the draw the owner's, the home page's card
    expect(card.getByText(/لا يراها المشترك/)).toBeTruthy();
    expect(card.getByText(/بطاقة «توقّع واربح» في الرئيسية/)).toBeTruthy();
  });
});

describe('opening a match', () => {
  it('the coming matches with a prize to open; the score\'s prize from a pool by lottery by default: the archived not offered, the winners checked', async () => {
    list = { ...list, upcoming: [...list.upcoming, coming(3, { home: 'الشباب', away: 'الفتح', rounds: { score: 7, outcome: 8 } }), coming(4, { home: 'الفيحاء', away: 'الرائد', rounds: { score: 6, outcome: null } })] };
    await open();
    const pick = screen.getByLabelText('المباراة');
    expect(within(pick).getAllByRole('option').map((o) => o.textContent)).toEqual(['اختر مباراة', 'الهلال ضد النصر · اليوم 7:00 م', 'الأهلي ضد الاتحاد · اليوم 7:00 م · مخفية من الكارت', 'الفيحاء ضد الرائد · اليوم 7:00 م · أضف جائزة']);
    fireEvent.change(pick, { target: { value: '1' } });
    const form = within(await screen.findByRole('form', { name: 'فتح التوقع: الهلال ضد النصر' }));
    // the score's prize on, who wins off
    expect((form.getByRole('checkbox', { name: 'الجائزة الكبرى: النتيجة بالضبط' }) as HTMLInputElement).checked).toBe(true);
    expect((form.getByRole('checkbox', { name: 'جائزة الفائز أو التعادل' }) as HTMLInputElement).checked).toBe(false);
    expect((form.getByRole('radio', { name: 'القرعة بين التوقعات الصحيحة' }) as HTMLInputElement).checked).toBe(true);
    expect(within(form.getByLabelText('الفئة')).getAllByRole('option').map((o) => o.textContent)).toEqual(['عادي 200 (40 متاح)', 'مميز 500 (2 متاح)']);
    fireEvent.change(form.getByLabelText('الفئة'), { target: { value: '2' } });
    fireEvent.change(form.getByLabelText('عدد الفائزين'), { target: { value: '3' } });
    expect(form.getByRole('alert').textContent).toBe('في «مميز 500» 2 كرت متاح فقط، والمطلوب 3.');
    expect((form.getByRole('button', { name: 'فعّل التوقع' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(form.getByLabelText('عدد الفائزين'), { target: { value: '0' } });
    expect(form.getByText('عدد الفائزين صحيح من 1 إلى 10,000.')).toBeTruthy();
    fireEvent.change(form.getByLabelText('عدد الفائزين'), { target: { value: '2' } });
    fireEvent.click(form.getByRole('button', { name: 'فعّل التوقع' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/rounds')[0]?.body).toEqual({ matchId: 1, kind: 'score', draw: 'lottery', perWinner: 1, poolId: 2, winners: 2, commit: true }));
    // no text written: none sent
    expect(sent('PUT', '/api/admin/cards/rounds/9')).toEqual([]);
    expect(await article()).toBeTruthy();
    // the match is still offered for its other prize
    expect(within(screen.getByLabelText('المباراة')).getAllByRole('option').map((o) => o.textContent)).toContain('الهلال ضد النصر · اليوم 7:00 م · أضف جائزة');
  });

  it('both prizes at once, the score\'s first, each with its draw and its cards; then the match\'s text on them', async () => {
    await open();
    fireEvent.change(screen.getByLabelText('المباراة'), { target: { value: '1' } });
    const form = within(await screen.findByRole('form', { name: 'فتح التوقع: الهلال ضد النصر' }));
    fireEvent.click(form.getByRole('checkbox', { name: 'جائزة الفائز أو التعادل' }));
    const winner = within(form.getByRole('group', { name: 'جائزة الفائز أو التعادل' }));
    fireEvent.click(winner.getByRole('radio', { name: 'الأسبقية: لأسبق التوقعات الصحيحة' }));
    fireEvent.click(winner.getByRole('radio', { name: 'كروت خاصة لهذه المباراة' }));
    expect((form.getByRole('button', { name: 'فعّل التوقع' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(winner.getByLabelText(/الصق الكروت/), { target: { value: 'M-1\r\nM-2\r\nM-2\r\nK-1' } });
    fireEvent.click(winner.getByRole('button', { name: 'افحص الكروت' }));
    const look = await winner.findByRole('list', { name: 'فحص الكروت' });
    expect(within(look).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['جديدة: 2 (عدد الفائزين)', 'مكررة: 2 (رُفع من قبل: K-1)']);
    expect(sent('POST', '/api/admin/cards/rounds')[0]?.body).toEqual({ matchId: 1, kind: 'outcome', draw: 'first', perWinner: 1, cards: 'M-1\nM-2\nM-2\nK-1', commit: false });
    fireEvent.change(form.getByLabelText('نص هذه المباراة (اختياري)'), { target: { value: 'الجائزة الكبرى كرت 500' } });
    fireEvent.click(form.getByRole('button', { name: 'فعّل التوقع' }));
    await waitFor(() =>
      expect(sent('POST', '/api/admin/cards/rounds').slice(1).map((c) => c.body)).toEqual([
        { matchId: 1, kind: 'score', draw: 'lottery', perWinner: 1, poolId: 1, winners: 1, commit: true },
        { matchId: 1, kind: 'outcome', draw: 'first', perWinner: 1, cards: 'M-1\nM-2\nM-2\nK-1', commit: true },
      ]),
    );
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/rounds/10').map((c) => c.body)).toEqual([{ note: 'الجائزة الكبرى كرت 500' }]));
    // one card for the match, its two prizes in it
    const a = within(await article());
    expect(a.getAllByRole('region').map((r) => r.getAttribute('aria-label'))).toEqual(['النتيجة بالضبط', 'الفائز أو التعادل']);
    expect(screen.queryByLabelText('المباراة') === null || !within(screen.getByLabelText('المباراة')).queryByText(/الهلال ضد النصر/)).toBe(true);
  });

  it('a prize already open shows as such; none chosen: nothing to open', async () => {
    list = { rounds: [round(6, { matchId: 4 })], upcoming: [coming(4, { rounds: { score: 6, outcome: null } })] };
    await open();
    fireEvent.change(screen.getByLabelText('المباراة'), { target: { value: '4' } });
    const form = within(await screen.findByRole('form', { name: 'فتح التوقع: الهلال ضد النصر' }));
    expect(form.getByText('مفتوحة لهذه المباراة من قبل.')).toBeTruthy();
    expect(form.queryByRole('checkbox', { name: 'الجائزة الكبرى: النتيجة بالضبط' })).toBeNull();
    // no text box here: the match's text is on its card
    expect(form.queryByLabelText('نص هذه المباراة (اختياري)')).toBeNull();
    // the one left to add starts on; off, nothing to open
    const add = form.getByRole('checkbox', { name: 'جائزة الفائز أو التعادل' }) as HTMLInputElement;
    expect(add.checked).toBe(true);
    fireEvent.click(add);
    expect(form.getByText('اختر جائزة واحدة على الأقل.')).toBeTruthy();
    expect((form.getByRole('button', { name: 'فعّل التوقع' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(add);
    fireEvent.click(form.getByRole('button', { name: 'فعّل التوقع' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/rounds')[0]?.body).toEqual({ matchId: 4, kind: 'outcome', draw: 'lottery', perWinner: 1, poolId: 1, winners: 3, commit: true }));
  });

  it('a refusal is said in the form', async () => {
    override = (c) => (c.method === 'POST' && c.url === '/api/admin/cards/rounds' ? refuse(409, 'CONFLICT', 'بدأت هذه المباراة أو أُجّلت: التوقع لمباراة لم تبدأ.') : null);
    await open();
    fireEvent.change(screen.getByLabelText('المباراة'), { target: { value: '1' } });
    const form = await screen.findByRole('form', { name: 'فتح التوقع: الهلال ضد النصر' });
    fireEvent.click(within(form).getByRole('button', { name: 'فعّل التوقع' }));
    expect((await within(form).findByRole('alert')).textContent).toBe('بدأت هذه المباراة أو أُجّلت: التوقع لمباراة لم تبدأ.');
  });

  it('nothing to open: said', async () => {
    list = { rounds: [], upcoming: [coming(1, { rounds: { score: 3, outcome: 4 } })] };
    await open();
    expect(await screen.findByText(/لا مباراة قادمة في الأيام السبعة/)).toBeTruthy();
  });
});

describe('an open match', () => {
  it('a pool\'s prize: its line; the winners; the kind and the draw until the first prediction; cancelled in two steps', async () => {
    list = { ...list, rounds: [round(1, { predictions: 4 })] };
    await open();
    const a = within(await article());
    expect(a.getByText(/· 3 كروت من «عادي 200» · بالقرعة · 4 توقعات/)).toBeTruthy();
    expect((a.getByLabelText('نوع التوقع') as HTMLSelectElement).disabled).toBe(true);
    expect((a.getByLabelText('طريقة التوزيع') as HTMLSelectElement).disabled).toBe(true);
    expect(a.getByText('لا يتغيّر النوع ولا طريقة التوزيع بعد أول توقع.')).toBeTruthy();
    expect((a.getByRole('button', { name: 'احفظ' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(a.getByLabelText('عدد الفائزين'), { target: { value: '5' } });
    fireEvent.click(a.getByRole('button', { name: 'احفظ' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/rounds/1')[0]?.body).toEqual({ winners: 5 }));
    fireEvent.click(a.getByRole('button', { name: 'ألغِ هذه الجائزة' }));
    const confirm = within(a.getByRole('group', { name: 'تأكيد إلغاء الجائزة' }));
    expect(confirm.getByText('تُلغى هذه الجائزة وتعود كروتها المحجوزة إلى فئتها.')).toBeTruthy();
    expect(sent('POST', '/api/admin/cards/rounds/1/cancel')).toEqual([]);
    fireEvent.click(confirm.getByRole('button', { name: 'ألغِ الجائزة' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/rounds/1/cancel')).toHaveLength(1));
    expect(await screen.findByText('ألغيتَ التوقع.')).toBeTruthy();
  });

  it('its own cards: no winners box; more pasted, looked at, added; the kind and the draw while nobody predicted', async () => {
    list = { ...list, rounds: [round(1, { pool: null, winners: 2 })] };
    await open();
    const a = within(await article());
    expect(a.queryByLabelText('عدد الفائزين')).toBeNull();
    expect(a.getByText(/· كرتان خاصة بالمباراة · بالقرعة · لا توقعات/)).toBeTruthy();
    fireEvent.change(a.getByLabelText('نوع التوقع'), { target: { value: 'outcome' } });
    fireEvent.change(a.getByLabelText('طريقة التوزيع'), { target: { value: 'first' } });
    fireEvent.click(a.getByRole('button', { name: 'احفظ' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/rounds/1')[0]?.body).toEqual({ kind: 'outcome', draw: 'first' }));
    fireEvent.change(a.getByLabelText(/كروت خاصة أخرى/), { target: { value: 'N-1\r\nN-2' } });
    expect((a.getByRole('button', { name: 'أضفها' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(a.getByRole('button', { name: 'افحص الكروت' }));
    await a.findByRole('list', { name: 'فحص الكروت' });
    fireEvent.click(a.getByRole('button', { name: 'أضفها' }));
    await waitFor(() =>
      expect(sent('POST', '/api/admin/cards/rounds/1/cards').map((c) => c.body)).toEqual([
        { cards: 'N-1\nN-2', commit: false },
        { cards: 'N-1\nN-2', commit: true },
      ]),
    );
  });

  it('both prizes in one card; the kind not offered with its pair; the match\'s text saved on both', async () => {
    list = { ...list, rounds: pair(1, { note: 'نص قديم' }) };
    await open();
    const a = within(await article());
    const [score, winner] = a.getAllByRole('region');
    expect(within(score as HTMLElement).getByText(/🏆 النتيجة بالضبط/)).toBeTruthy();
    expect(within(winner as HTMLElement).getByText(/⚽ الفائز أو التعادل/)).toBeTruthy();
    expect(a.queryByLabelText('نوع التوقع')).toBeNull();
    const note = a.getByLabelText('نص هذه المباراة') as HTMLTextAreaElement;
    expect(note.value).toBe('نص قديم');
    fireEvent.change(note, { target: { value: 'كرت 500 للنتيجة\nوكرت 200 للفائز' } });
    fireEvent.click(a.getByRole('button', { name: 'احفظ النص' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/rounds/1').map((c) => c.body)).toEqual([{ note: 'كرت 500 للنتيجة\nوكرت 200 للفائز' }]));
    expect(await a.findByText('حُفظ.')).toBeTruthy();
  });
});

describe('waiting for the result', () => {
  it('the source\'s result ready; how many win before the button; approved once', async () => {
    list = { ...list, rounds: [round(1, { state: 'waiting', predictions: 9, sourceResult: { home: 2, away: 1 } })] };
    await open();
    const form = within(await screen.findByRole('form', { name: 'نتيجة الهلال ضد النصر' }));
    expect(form.getByText(/النتيجة كما جاءت من المصدر/)).toBeTruthy();
    expect((form.getByLabelText('أهداف الهلال') as HTMLInputElement).value).toBe('2');
    expect((await form.findByRole('status', { name: 'من يفوز بهذه النتيجة' })).textContent).toBe('النتيجة بالضبط (بالقرعة): أصاب 5 توقعات، ويفوز 3 من 3. ولا يُحسب ما أُرسل بعد الصافرة: 1.');
    expect(sent('POST', '/api/admin/cards/rounds/1/preview')[0]?.body).toEqual({ home: 2, away: 1 });
    fireEvent.change(form.getByLabelText('أهداف النصر'), { target: { value: '3' } });
    await waitFor(() => expect(form.getByRole('status', { name: 'من يفوز بهذه النتيجة' }).textContent).toBe('النتيجة بالضبط (بالقرعة): أصاب توقع واحد، ويفوز 1 من 3. يعود 2 إلى «عادي 200».'));
    fireEvent.change(form.getByLabelText('أهداف النصر'), { target: { value: '100' } });
    await waitFor(() => expect((form.getByRole('button', { name: 'اعتمد النتيجة ووزّع الكروت' }) as HTMLButtonElement).disabled).toBe(true));
    fireEvent.change(form.getByLabelText('أهداف النصر'), { target: { value: '1' } });
    await waitFor(() => expect((form.getByRole('button', { name: 'اعتمد النتيجة ووزّع الكروت' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(form.getByRole('button', { name: 'اعتمد النتيجة ووزّع الكروت' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/rounds/1/settle').map((c) => c.body)).toEqual([{ home: 2, away: 1 }]));
    expect(await screen.findByText('النتيجة المعتمدة: الهلال 2، النصر 1.')).toBeTruthy();
  });

  it('both prizes: one form, one button, a line for each; who wins without the score\'s winners', async () => {
    list = { ...list, rounds: pair(1, { state: 'waiting', predictions: 9 }, { draw: 'first' }) };
    previewed = [
      { roundId: 1, kind: 'score', draw: 'lottery', right: 4, excluded: 0, winners: 3, perWinner: 1, cards: 3, late: 0 },
      { roundId: 2, kind: 'outcome', draw: 'first', right: 40, excluded: 3, winners: 10, perWinner: 1, cards: 10, late: 2 },
    ];
    await open();
    expect(screen.getAllByRole('form', { name: /^نتيجة / })).toHaveLength(1);
    const form = within(await screen.findByRole('form', { name: 'نتيجة الهلال ضد النصر' }));
    expect(form.getByText(/تُوزَّع الجائزتان معاً: النتيجة بالضبط أولاً، ثم الفائز على من لم يأخذ كرتها\./)).toBeTruthy();
    fireEvent.change(form.getByLabelText('أهداف الهلال'), { target: { value: '1' } });
    fireEvent.change(form.getByLabelText('أهداف النصر'), { target: { value: '0' } });
    const lines = within(await form.findByRole('status', { name: 'من يفوز بهذه النتيجة' })).getAllByRole('listitem').map((l) => l.textContent);
    expect(lines).toEqual(['النتيجة بالضبط (بالقرعة): أصاب 4 توقعات، ويفوز 3 من 3.', 'الفائز أو التعادل (للأسبق): أصاب 40 توقعاً، يخرج منها 3 لأن أصحابها أخذوا جائزة النتيجة، ويفوز 10 من 10. ولا يُحسب ما أُرسل بعد الصافرة: 2.']);
    // each prize waiting can still be cancelled alone
    expect(screen.getAllByRole('button', { name: 'ألغِ هذه الجائزة' })).toHaveLength(2);
    fireEvent.click(form.getByRole('button', { name: 'اعتمد النتيجة ووزّع الكروت' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/rounds/1/settle').map((c) => c.body)).toEqual([{ home: 1, away: 0 }]));
    expect(sent('POST', '/api/admin/cards/rounds/2/settle')).toEqual([]);
  });

  it('no result from the source: the owner writes it; a prize cancelled alone in two steps', async () => {
    list = { ...list, rounds: [round(1, { state: 'waiting', pool: null })] };
    await open();
    const form = within(await screen.findByRole('form', { name: 'نتيجة الهلال ضد النصر' }));
    expect(form.getByText(/اكتب النتيجة النهائية/)).toBeTruthy();
    expect((form.getByLabelText('أهداف الهلال') as HTMLInputElement).value).toBe('');
    expect(sent('POST', '/api/admin/cards/rounds/1/preview')).toEqual([]);
    fireEvent.change(form.getByLabelText('أهداف الهلال'), { target: { value: '0' } });
    fireEvent.change(form.getByLabelText('أهداف النصر'), { target: { value: '0' } });
    expect((await form.findByRole('status', { name: 'من يفوز بهذه النتيجة' })).textContent).toBe('النتيجة بالضبط (بالقرعة): أصاب توقع واحد، ويفوز 1 من 3. ويبقى 2 من كروتها لتنقلها أو تحذفها.');
    const a = within(await article());
    fireEvent.click(a.getByRole('button', { name: 'ألغِ هذه الجائزة' }));
    expect(sent('POST', '/api/admin/cards/rounds/1/cancel')).toEqual([]);
    fireEvent.click(a.getByRole('button', { name: 'تأكيد إلغاء الجائزة' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/rounds/1/cancel')).toHaveLength(1));
  });
});

describe('closed', () => {
  it('settled: the result and the winners of each prize, each card with its copy button', async () => {
    const w = (code: string, ip: string, device: string, pick: { home: number | null; away: number | null; outcome: 'home' }, at: number) => ({ predictionId: at, name: `مشترك ${code.slice(-1)}`, shownName: null, hidden: false, codes: [code], ip, device, pick, predictedAt: iso(at) });
    list = {
      ...list,
      rounds: pair(
        1,
        { state: 'settled', result: { home: 2, away: 1 }, cards: { held: 0, given: 2, leftover: 0 }, winnersList: [w('48217731', '10.9.2.3', 'android', { home: 2, away: 1, outcome: 'home' }, S - 600), w('48217732', '10.9.3.3', 'ios', { home: 2, away: 1, outcome: 'home' }, S - 500)] },
        { winnersList: [w('59000001', '10.9.4.3', 'desktop', { home: null, away: null, outcome: 'home' }, S - 400)], cards: { held: 0, given: 1, leftover: 0 } },
      ),
    };
    await open();
    const a = within(await article());
    expect(a.getAllByText('النتيجة المعتمدة: الهلال 2، النصر 1.')).toHaveLength(1);
    const [score, winner] = a.getAllByRole('table');
    expect(within(score as HTMLElement).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell').map((c) => c.textContent))).toEqual([
      ['مشترك 1عدّل الاسمأخفِ الاسم', '48217731نسخ', 'الهلال 2، النصر 1', '10.9.2.3 · أندرويد', 'اليوم 5:50 م'],
      ['مشترك 2عدّل الاسمأخفِ الاسم', '48217732نسخ', 'الهلال 2، النصر 1', '10.9.3.3 · آيفون', 'اليوم 5:51 م'],
    ]);
    expect(within(winner as HTMLElement).getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell').map((c) => c.textContent))).toEqual([['مشترك 1عدّل الاسمأخفِ الاسم', '59000001نسخ', 'فوز الهلال', '10.9.4.3 · كمبيوتر', 'اليوم 5:53 م']]);
    expect(a.getByText('48217731').getAttribute('dir')).toBe('ltr');
    expect(a.getByRole('button', { name: 'نسخ الكرت 48217731' })).toBeTruthy();
    expect(a.queryByRole('button', { name: 'انقلها إلى الفئة' })).toBeNull();
    // its text still editable after the cards were given
    expect(a.getByLabelText('نص هذه المباراة')).toBeTruthy();
  });

  it('nobody right: said; a match\'s own cards left: into a pool or deleted', async () => {
    list = { ...list, rounds: [round(1, { state: 'settled', pool: null, result: { home: 0, away: 0 }, cards: { held: 0, given: 0, leftover: 2 } })] };
    await open();
    const a = within(await article());
    expect(a.getByText('لم يفز أحد بهذه الجائزة.')).toBeTruthy();
    expect(a.getByText('بقي كرتان من كروت هذه المباراة بلا فائز.')).toBeTruthy();
    expect(within(a.getByLabelText('الفئة')).getAllByRole('option').map((o) => o.textContent)).toEqual(['عادي 200', 'مميز 500']);
    fireEvent.change(a.getByLabelText('الفئة'), { target: { value: '2' } });
    fireEvent.click(a.getByRole('button', { name: 'انقلها إلى الفئة' }));
    fireEvent.click(a.getByRole('button', { name: 'احذفها' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/rounds/1/leftover').map((c) => c.body)).toEqual([{ action: 'move', poolId: 2 }, { action: 'delete' }]));
  });

  it('cancelled by the match: why; no text box for a cancelled one', async () => {
    list = { ...list, rounds: [round(1, { state: 'cancelled', cancelReason: 'postponed' }), round(2, { state: 'cancelled', cancelReason: 'cancelled', home: 'الأهلي', away: 'الاتحاد' })] };
    await open();
    const a = within(await article());
    expect(a.getByText('أُجّلت المباراة، فأُلغي التوقع وحده.')).toBeTruthy();
    expect(a.queryByLabelText('نص هذه المباراة')).toBeNull();
    expect(within(await article('الأهلي ضد الاتحاد')).getByText('أُلغيت المباراة، فأُلغي التوقع وحده.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'انتهت (2)' })).toBeTruthy();
  });
});

describe('the cards each winner takes (T132, ق-11.100 to ق-11.104)', () => {
  const look = (fresh: number) => json({ committed: false, look: { lines: fresh, fresh, duplicates: { inFile: 0, existing: 0, samples: [] }, invalid: { count: 0, samples: [] } }, round: null });

  it('opening: 1 by default; the pool holds winners × the cards each takes; 1 to 10', async () => {
    await open();
    fireEvent.change(screen.getByLabelText('المباراة'), { target: { value: '1' } });
    const form = within(await screen.findByRole('form', { name: 'فتح التوقع: الهلال ضد النصر' }));
    const score = within(form.getByRole('group', { name: 'الجائزة الكبرى: النتيجة بالضبط' }));
    expect((score.getByLabelText('عدد الكروت لكل فائز') as HTMLInputElement).value).toBe('1');
    expect(score.queryByText(/يُحجز/)).toBeNull();
    fireEvent.change(score.getByLabelText('عدد الفائزين'), { target: { value: '2' } });
    fireEvent.change(score.getByLabelText('عدد الكروت لكل فائز'), { target: { value: '3' } });
    expect(score.getByText('يُحجز 6 كروت.')).toBeTruthy();
    // a pool short of the 6
    fireEvent.change(score.getByLabelText('الفئة'), { target: { value: '2' } });
    expect(form.getByRole('alert').textContent).toBe('في «مميز 500» 2 كرت متاح فقط، والمطلوب 6.');
    fireEvent.change(score.getByLabelText('الفئة'), { target: { value: '1' } });
    for (const bad of ['0', '11', 'x']) {
      fireEvent.change(score.getByLabelText('عدد الكروت لكل فائز'), { target: { value: bad } });
      expect(form.getByText('عدد الكروت لكل فائز صحيح من 1 إلى 10.')).toBeTruthy();
      expect((form.getByRole('button', { name: 'فعّل التوقع' }) as HTMLButtonElement).disabled).toBe(true);
    }
    fireEvent.change(score.getByLabelText('عدد الكروت لكل فائز'), { target: { value: '3' } });
    fireEvent.click(form.getByRole('button', { name: 'فعّل التوقع' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/rounds')[0]?.body).toEqual({ matchId: 1, kind: 'score', draw: 'lottery', perWinner: 3, poolId: 1, winners: 2, commit: true }));
  });

  it('opening with pasted cards: their count must divide by the cards each takes; the winners they make', async () => {
    let fresh = 7;
    override = (c) => (c.method === 'POST' && c.url === '/api/admin/cards/rounds' && c.body?.commit === false ? look(fresh) : null);
    await open();
    fireEvent.change(screen.getByLabelText('المباراة'), { target: { value: '1' } });
    const form = within(await screen.findByRole('form', { name: 'فتح التوقع: الهلال ضد النصر' }));
    const score = within(form.getByRole('group', { name: 'الجائزة الكبرى: النتيجة بالضبط' }));
    fireEvent.click(score.getByRole('radio', { name: 'كروت خاصة لهذه المباراة' }));
    expect(score.getByText('الصق الكروت، كرت في كل سطر. كل كرت جديد لفائز، ولا تدخل رصيد أي فئة.')).toBeTruthy();
    fireEvent.change(score.getByLabelText('عدد الكروت لكل فائز'), { target: { value: '2' } });
    expect(score.getByText('الصق الكروت، كرت في كل سطر. كل كرتين جديدين لفائز، ولا تدخل رصيد أي فئة.')).toBeTruthy();
    fireEvent.change(score.getByLabelText('عدد الكروت لكل فائز'), { target: { value: '3' } });
    expect(score.getByText('الصق الكروت، كرت في كل سطر. كل 3 كروت جديدة لفائز، ولا تدخل رصيد أي فئة.')).toBeTruthy();
    fireEvent.change(score.getByLabelText(/الصق الكروت/), { target: { value: 'M-1\nM-2\nM-3\nM-4\nM-5\nM-6\nM-7' } });
    fireEvent.click(score.getByRole('button', { name: 'افحص الكروت' }));
    let lines = await score.findByRole('list', { name: 'فحص الكروت' });
    expect(within(lines).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['جديدة: 7', 'عدد الكروت الجديدة 7 لا ينقسم على 3 (الكروت لكل فائز): يلزم 6 أو 9.']);
    expect((form.getByRole('button', { name: 'فعّل التوقع' }) as HTMLButtonElement).disabled).toBe(true);
    fresh = 6;
    fireEvent.change(score.getByLabelText(/الصق الكروت/), { target: { value: 'M-1\nM-2\nM-3\nM-4\nM-5\nM-6' } });
    fireEvent.click(score.getByRole('button', { name: 'افحص الكروت' }));
    lines = await score.findByRole('list', { name: 'فحص الكروت' });
    expect(within(lines).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['جديدة: 6 (فائزان، 3 كروت لكل فائز)']);
    fireEvent.click(form.getByRole('button', { name: 'فعّل التوقع' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/rounds').at(-1)?.body).toEqual({ matchId: 1, kind: 'score', draw: 'lottery', perWinner: 3, cards: 'M-1\nM-2\nM-3\nM-4\nM-5\nM-6', commit: true }));
  });

  it('an open prize: its line counts its cards; the cards each takes changed: the pool\'s line, or whether its own cards divide', async () => {
    list = { ...list, rounds: [round(1, { winners: 2, perWinner: 3, cards: { held: 6, given: 0, leftover: 0 } }), round(2, { matchId: 2, home: 'الأهلي', away: 'الاتحاد', pool: null, winners: 3, perWinner: 3, cards: { held: 9, given: 0, leftover: 0 } })] };
    await open();
    const a = within(await article());
    expect(a.getByText(/· 6 كروت \(فائزان، 3 كروت لكل فائز\) من «عادي 200» · بالقرعة/)).toBeTruthy();
    expect((a.getByLabelText('عدد الكروت لكل فائز') as HTMLInputElement).value).toBe('3');
    fireEvent.change(a.getByLabelText('عدد الكروت لكل فائز'), { target: { value: '4' } });
    expect(a.getByText('تُحجز لها 8 كروت من «عادي 200».')).toBeTruthy();
    fireEvent.click(a.getByRole('button', { name: 'احفظ' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/rounds/1')[0]?.body).toEqual({ perWinner: 4 }));
    // its own cards: 9, by 2 does not divide; by 9 makes one winner
    const own = within(await article('الأهلي ضد الاتحاد'));
    expect(own.getByText('كروت خاصة أخرى لهذه الجائزة (كل 3 كروت جديدة فائز آخر)')).toBeTruthy();
    fireEvent.change(own.getByLabelText('عدد الكروت لكل فائز'), { target: { value: '2' } });
    expect(own.getByRole('alert').textContent).toBe('كروت هذه المباراة 9، ولا تنقسم على 2 (الكروت لكل فائز): اختر عدداً يقسمها، أو ألصق كروتاً تكمّلها.');
    expect((own.getByRole('button', { name: 'احفظ' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(own.getByLabelText('عدد الكروت لكل فائز'), { target: { value: '9' } });
    expect(own.getByText('كروتها 9: فائز واحد.')).toBeTruthy();
    fireEvent.click(own.getByRole('button', { name: 'احفظ' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/rounds/2')[0]?.body).toEqual({ perWinner: 9 }));
  });

  it('more pasted for a prize of 3 a winner: fewer than 3, or not a multiple, cannot be added', async () => {
    let fresh = 2;
    override = (c) => (c.method === 'POST' && /\/cards$/.test(c.url) ? json({ committed: c.body?.commit === true, look: { lines: fresh, fresh, duplicates: { inFile: 0, existing: 0, samples: [] }, invalid: { count: 0, samples: [] } }, round: list.rounds[0] }) : null);
    list = { ...list, rounds: [round(1, { pool: null, winners: 1, perWinner: 3, cards: { held: 3, given: 0, leftover: 0 } })] };
    await open();
    const a = within(await article());
    fireEvent.change(a.getByLabelText(/كروت خاصة أخرى/), { target: { value: 'N-1\nN-2' } });
    fireEvent.click(a.getByRole('button', { name: 'افحص الكروت' }));
    let lines = await a.findByRole('list', { name: 'فحص الكروت' });
    expect(within(lines).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['جديدة: 2', 'عدد الكروت الجديدة 2 لا ينقسم على 3 (الكروت لكل فائز): يلزم 3.']);
    expect((a.getByRole('button', { name: 'أضفها' }) as HTMLButtonElement).disabled).toBe(true);
    fresh = 3;
    fireEvent.change(a.getByLabelText(/كروت خاصة أخرى/), { target: { value: 'N-1\nN-2\nN-3' } });
    fireEvent.click(a.getByRole('button', { name: 'افحص الكروت' }));
    lines = await a.findByRole('list', { name: 'فحص الكروت' });
    expect(within(lines).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['جديدة: 3 (فائز واحد، 3 كروت لكل فائز)']);
    fireEvent.click(a.getByRole('button', { name: 'أضفها' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/rounds/1/cards').at(-1)?.body).toEqual({ cards: 'N-1\nN-2\nN-3', commit: true }));
  });

  it('the preview: the winners and their cards; the closed prize: every winner\'s cards, each copied', async () => {
    list = { ...list, rounds: [round(1, { state: 'waiting', winners: 2, perWinner: 3, predictions: 5, cards: { held: 6, given: 0, leftover: 0 } })] };
    previewed = [{ roundId: 1, kind: 'score', draw: 'lottery', right: 1, excluded: 0, winners: 1, perWinner: 3, cards: 3, late: 0 }];
    await open();
    const a = within(await article());
    fireEvent.change(a.getByLabelText('أهداف الهلال'), { target: { value: '2' } });
    fireEvent.change(a.getByLabelText('أهداف النصر'), { target: { value: '1' } });
    await waitFor(() => expect(a.getByRole('status', { name: 'من يفوز بهذه النتيجة' }).textContent).toBe('النتيجة بالضبط (بالقرعة): أصاب توقع واحد، ويفوز 1 من 2، لكل فائز 3 كروت (3 كروت). يعود 3 إلى «عادي 200».'));
    cleanup();
    list = {
      ...list,
      rounds: [
        round(1, {
          state: 'settled',
          result: { home: 2, away: 1 },
          perWinner: 3,
          winners: 1,
          cards: { held: 0, given: 3, leftover: 0 },
          winnersList: [{ predictionId: 1, name: 'سامي', shownName: null, hidden: false, codes: ['48217731', '48217732', '48217733'], ip: '10.9.2.3', device: 'android', pick: { home: 2, away: 1, outcome: 'home' }, predictedAt: iso(S - 600) }],
        }),
      ],
    };
    await open();
    const s = within(await article());
    const table = within(s.getByRole('table', { name: 'الفائزون بكروت النتيجة بالضبط' }));
    expect(table.getByRole('columnheader', { name: 'الكروت' })).toBeTruthy();
    expect(within(table.getAllByRole('row')[1] as HTMLElement).getAllByRole('listitem').map((li) => li.textContent?.slice(0, 8))).toEqual(['48217731', '48217732', '48217733']);
    expect(s.getByText(/· صُرف 3/)).toBeTruthy();
  });
});

describe('T134: names and the winners on the home page (ق-11.108 to ق-11.111)', () => {
  const v = (predictionId: number, name: string | null, more: Partial<NameView> = {}): NameView => ({ predictionId, name, shownName: null, hidden: false, ...more });
  const p = (predictionId: number, name: string | null, more: Partial<PredictionAdmin> = {}): PredictionAdmin => ({
    ...v(predictionId, name),
    pick: { home: 2, away: 1, outcome: 'home' },
    predictedAt: iso(S - 600),
    ip: '10.9.2.3',
    device: 'android',
    late: false,
    won: false,
    ...more,
  });

  it('the hours the winners are named: 24 by default, saved as cards.predict.winners_hours, 0 to 720', async () => {
    predictOn = true;
    await open('/admin/cards?tab=methods');
    const card = within(screen.getByRole('region', { name: 'توقّع المباراة واربح' }));
    expect(card.getByText(/مسار واحد يختاره/)).toBeTruthy();
    const hours = card.getByLabelText('مدة عرض أسماء الفائزين بالساعات') as HTMLInputElement;
    expect(hours.value).toBe('24');
    const save = card.getByRole('button', { name: 'احفظ المدة' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    for (const bad of ['-1', '721', 'x', '1.5']) {
      fireEvent.change(hours, { target: { value: bad } });
      expect(card.getByText('المدة عدد صحيح من 0 إلى 720 ساعة.')).toBeTruthy();
      expect(save.disabled).toBe(true);
    }
    // the same hours: nothing sent, even by Enter
    fireEvent.change(hours, { target: { value: '24' } });
    fireEvent.submit(hours.closest('form') as HTMLFormElement);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(sent('PUT', '/api/admin/settings')).toEqual([]);
    fireEvent.change(hours, { target: { value: '48' } });
    fireEvent.click(save);
    await waitFor(() => expect(sent('PUT', '/api/admin/settings').at(-1)?.body).toEqual({ changes: { 'cards.predict.winners_hours': 48 } }));
    expect(await card.findByText('حُفظت.')).toBeTruthy();
  });

  it('a prize\'s predictions with their names, asked when opened; a name corrected, its own again, hidden', async () => {
    list = { ...list, rounds: [round(1, { predictions: 2 })] };
    predictionsOf = { 1: [p(5, 'اسم سيئ'), p(6, null, { late: true, pick: { home: 0, away: 0, outcome: 'draw' } })] };
    await open();
    const a = within(await article());
    expect(sent('GET', '/api/admin/cards/rounds/1/predictions')).toEqual([]);
    const details = a.getByText('التوقعات وأسماء أصحابها (2)').closest('details') as HTMLDetailsElement;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    const table = within(await a.findByRole('table', { name: 'توقعات النتيجة بالضبط' }));
    expect(table.getAllByRole('row').slice(1).map((r) => within(r).getAllByRole('cell').map((c) => c.textContent))).toEqual([
      ['اسم سيئعدّل الاسمأخفِ الاسم', 'الهلال 2، النصر 1', 'اليوم 5:50 م', '10.9.2.3 · أندرويد'],
      ['بلا اسمعدّل الاسمأخفِ الاسم', 'الهلال 0، النصر 0· بعد الصافرة', 'اليوم 5:50 م', '10.9.2.3 · أندرويد'],
    ]);
    const first = within(table.getAllByRole('row')[1] as HTMLElement);
    fireEvent.click(first.getByRole('button', { name: 'عدّل الاسم' }));
    const box = first.getByLabelText('الاسم المعروض') as HTMLInputElement;
    expect(box.value).toBe('اسم سيئ');
    fireEvent.change(box, { target: { value: 'س' } });
    expect(first.getByText('الاسم من 2 إلى 40 حرفاً.')).toBeTruthy();
    expect((first.getByRole('button', { name: 'احفظ الاسم' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(box, { target: { value: '  مشترك   كريم ' } });
    fireEvent.click(first.getByRole('button', { name: 'احفظ الاسم' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/predictions/5')[0]?.body).toEqual({ shownName: 'مشترك كريم' }));
    // asked again: the correction shown, the original struck
    const row = within((await a.findAllByRole('row')).find((r) => r.textContent?.includes('مشترك كريم')) as HTMLElement);
    expect(row.getByText('اسم سيئ').className).toMatch(/line-through/);
    fireEvent.click(row.getByRole('button', { name: 'الاسم الأصلي' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/predictions/5')[1]?.body).toEqual({ shownName: null }));
    const again = within((await a.findAllByRole('row')).filter((r) => r.textContent?.startsWith('اسم سيئ'))[0] as HTMLElement);
    fireEvent.click(again.getByRole('button', { name: 'أخفِ الاسم' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/predictions/5')[2]?.body).toEqual({ hidden: true }));
    expect(await a.findByText('مخفي من الرئيسية')).toBeTruthy();
    fireEvent.click(a.getByRole('button', { name: 'أظهر الاسم' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/predictions/5')[3]?.body).toEqual({ hidden: false }));
  });

  it('who wins: no name column unless a prediction has one; the score\'s always', async () => {
    const w = (id: number, name: string | null) => ({ ...v(id, name), codes: [`5900000${id}`], ip: '10.9.4.3', device: 'android', pick: { home: null, away: null, outcome: 'home' as const }, predictedAt: iso(S - 400) });
    list = {
      ...list,
      rounds: pair(
        1,
        { state: 'settled', result: { home: 2, away: 1 }, cards: { held: 0, given: 0, leftover: 0 }, winnersList: [], predictions: 1 },
        { winnersList: [w(1, null)], cards: { held: 0, given: 1, leftover: 0 }, predictions: 1 },
      ),
    };
    predictionsOf = { 2: [p(9, null, { pick: { home: null, away: null, outcome: 'home' }, won: true })], 1: [p(8, null)] };
    await open();
    const a = within(await article());
    const outcome = within(a.getByRole('region', { name: 'الفائز أو التعادل' }));
    const winners = within(outcome.getByRole('table', { name: 'الفائزون بكروت الفائز أو التعادل' }));
    expect(winners.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['الكرت', 'التوقع', 'العنوان والجهاز', 'وقته']);
    expect(winners.queryByRole('button', { name: 'عدّل الاسم' })).toBeNull();
    const details = outcome.getByText('التوقعات (1)').closest('details') as HTMLDetailsElement;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    const list2 = within(await outcome.findByRole('table', { name: 'توقعات الفائز أو التعادل' }));
    expect(list2.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['التوقع', 'وقته', 'العنوان والجهاز']);
    // the score's prize: its list with names, even without one
    const score = within(a.getByRole('region', { name: 'النتيجة بالضبط' }));
    const d2 = score.getByText('التوقعات وأسماء أصحابها (1)').closest('details') as HTMLDetailsElement;
    d2.open = true;
    fireEvent(d2, new Event('toggle'));
    const list1 = within(await score.findByRole('table', { name: 'توقعات النتيجة بالضبط' }));
    expect(list1.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['الاسم', 'التوقع', 'وقته', 'العنوان والجهاز']);
    cleanup();
    // who wins with a name (made before this rule): its column
    list = { ...list, rounds: list.rounds.map((r) => (r.kind === 'outcome' ? { ...r, winnersList: [w(1, 'سالم')] } : r)) };
    await open();
    const o2 = within(within(await article()).getByRole('region', { name: 'الفائز أو التعادل' }));
    expect(within(o2.getByRole('table', { name: 'الفائزون بكروت الفائز أو التعادل' })).getAllByRole('columnheader')[0]?.textContent).toBe('الاسم');
  });

  it('the exact score\'s settled prize: until when its winners are named; other hours; hidden now; nothing for who wins', async () => {
    // two hours before the panel's clock (12:00, 7 December)
    const closed = Math.floor(Date.parse('2026-12-07T10:00:00Z') / 1000);
    list = {
      ...list,
      rounds: pair(
        1,
        {
          state: 'settled',
          result: { home: 2, away: 1 },
          closedAt: iso(closed),
          winnersUntil: iso(closed + 24 * 3600),
          cards: { held: 0, given: 1, leftover: 0 },
          winnersList: [{ ...v(3, 'سامي', { hidden: true }), codes: ['48217731'], ip: '10.9.2.3', device: 'android', pick: { home: 2, away: 1, outcome: 'home' }, predictedAt: iso(S - 7200) }],
        },
        { winnersUntil: null, winnersList: [], cards: { held: 0, given: 0, leftover: 0 } },
      ),
    };
    await open();
    const a = within(await article());
    const score = within(a.getByRole('region', { name: 'النتيجة بالضبط' }));
    expect(score.getByRole('status', { name: 'أسماء الفائزين في الرئيسية' }).textContent).toBe('أسماء الفائزين ظاهرة في الرئيسية حتى غداً 1:00 م.');
    // the winner's name hidden from the home page, said in the winners' list
    expect(within(score.getByRole('table')).getByText('مخفي من الرئيسية')).toBeTruthy();
    expect((score.getByLabelText('تظهر كم ساعة من اعتماد النتيجة') as HTMLInputElement).value).toBe('24');
    fireEvent.change(score.getByLabelText('تظهر كم ساعة من اعتماد النتيجة'), { target: { value: '6' } });
    fireEvent.click(score.getByRole('button', { name: 'احفظ المدة' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/rounds/1').at(-1)?.body).toEqual({ winnersHours: 6 }));
    fireEvent.click(score.getByRole('button', { name: 'أخفِ الأسماء الآن' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/rounds/1').at(-1)?.body).toEqual({ hideWinners: true }));
    expect(within(a.getByRole('region', { name: 'الفائز أو التعادل' })).queryByRole('status', { name: 'أسماء الفائزين في الرئيسية' })).toBeNull();
    cleanup();
    // past its end: said, nothing to hide
    list = { ...list, rounds: list.rounds.map((r) => (r.kind === 'score' ? { ...r, winnersUntil: iso(closed + 60) } : r)) };
    await open();
    const b = within(within(await article()).getByRole('region', { name: 'النتيجة بالضبط' }));
    expect(b.getByRole('status', { name: 'أسماء الفائزين في الرئيسية' }).textContent).toBe('أسماء الفائزين لا تظهر في الرئيسية.');
    expect(b.queryByRole('button', { name: 'أخفِ الأسماء الآن' })).toBeNull();
    expect((b.getByLabelText('تظهر كم ساعة من اعتماد النتيجة') as HTMLInputElement).value).toBe('0');
  });
});
