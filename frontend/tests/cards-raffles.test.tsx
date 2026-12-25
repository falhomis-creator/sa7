// T141.2 — The owner's side of "القرعة" (contract 6.11; decisions ق-11.112 to ق-11.130): its card in
// "طرق التوزيع" with what its hours mean, a new raffle (once or daily, from a pool or with its own
// cards), a daily raffle with the days its pool covers and why a day was passed over, the rounds by
// their state with «اسحب الآن» and «إلغاء القرعة», the winners and the names, the cards left.
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hoursText, prizeText, raffleProblemText, raffleRule, repeatText, skipText, stockText, type EntryAdmin, type RaffleAdmin, type RaffleRound, type RafflesAdmin, type RaffleSummary } from '../src/admin/CardRaffles';
import type { CardSettings, Pool, WinRow } from '../src/admin/Cards';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';

// 16 December 2026, 12:00 in Yemen
const NOW = Date.parse('2026-12-16T09:00:00Z');
const S = Math.floor(NOW / 1000);
const iso = (s: number) => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
/** A moment of the Yemen clock on a day of December 2026. */
const at = (day: number, hhmm: string): string => iso(Math.floor(Date.parse(`2026-12-${String(day).padStart(2, '0')}T${hhmm}:00+03:00`) / 1000));
const SETTINGS: CardSettings = { enabled: true, dailyCap: 0, repeatBlock: true, repeatDays: 7, repeatBy: 'either' };
const pool = (id: number, name: string, more: Partial<Pool> = {}): Pool => ({ id, name, sortOrder: id, archived: false, available: 0, reserved: 0, won: 0, createdAt: S, ...more });
const pools = [pool(1, 'عادي 200', { available: 40 }), pool(2, 'مميز 500', { available: 2 }), pool(3, 'قديمة', { archived: true, available: 9 })];

/** A round as the server sends it: who the draw takes in is who entered less who is left out, unless said; a cancelled round has neither number. */
const round = (id: number, more: Partial<RaffleRound> = {}): RaffleRound => {
  const r = roundAs(id, more);
  if (r.state === 'cancelled') return { ...r, eligible: more.eligible ?? null, excluded: more.excluded ?? null };
  const excluded = more.excluded ?? 0;
  return { ...r, excluded, eligible: more.eligible ?? r.entrants - (excluded ?? 0) };
};
const roundAs = (id: number, more: Partial<RaffleRound> = {}): RaffleRound => ({
  id,
  raffleId: id,
  title: 'قرعة الخميس',
  day: '2026-12-16',
  state: 'open',
  openAt: at(16, '08:00'),
  closeAt: at(16, '21:00'),
  winners: 5,
  perWinner: 2,
  pool: { id: 1, name: 'عادي 200' },
  cards: { held: 10, given: 0, leftover: 0 },
  entrants: 0,
  eligible: null,
  excluded: null,
  closedAt: null,
  closedBy: null,
  winnersUntil: null,
  winnersList: [],
  ...more,
});
const raffle = (id: number, more: Partial<RaffleAdmin> = {}): RaffleAdmin => ({
  id,
  title: 'قرعة الخميس',
  note: null,
  repeat: 'once',
  openTime: null,
  closeTime: null,
  draw: 'auto',
  winners: 5,
  perWinner: 2,
  pool: { id: 1, name: 'عادي 200', available: 40, archived: false },
  hotspot: true,
  status: 'active',
  skipped: null,
  daysOfStock: null,
  next: null,
  current: null,
  createdAt: iso(S - 60),
  createdBy: 'fares',
  ...more,
});
const daily = (id: number, more: Partial<RaffleAdmin> = {}): RaffleAdmin => raffle(id, { title: 'قرعة اليوم', repeat: 'daily', openTime: '08:00', closeTime: '21:00', daysOfStock: 4, next: { openAt: at(17, '08:00'), closeAt: at(17, '21:00') }, ...more });
const winner = (entryId: number, name: string, codes: string[], more: Partial<RaffleRound['winnersList'][number]> = {}) => ({ entryId, name, shownName: null, hidden: false, codes, ip: `10.9.${entryId}.3`, device: 'android', enteredAt: at(16, '10:00'), ...more });
const entry = (entryId: number, name: string, more: Partial<EntryAdmin> = {}): EntryAdmin => ({ entryId, name, shownName: null, hidden: false, ip: `10.9.${entryId}.3`, device: 'android', deviceTag: 'device', enteredAt: at(16, '10:00'), won: false, excluded: false, shared: false, ...more });

interface Call {
  method: string;
  url: string;
  body: Record<string, unknown> | undefined;
}
let calls: Call[];
let data: RafflesAdmin;
let summary: RaffleSummary;
let settings: CardSettings;
let entriesOf: Record<number, EntryAdmin[]>;
let wins: WinRow[];
let override: (c: Call) => Response | null;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const refuse = (status: number, code: string, message: string) => json({ error: { code, message, details: null } }, status);
const empty = (): RafflesAdmin => ({ settings: { enabled: true, winnersHours: 24, repeatDays: 3 }, problem: null, cap: null, raffles: [], rounds: [], alerts: { waiting: 0, skipped: [] } });
const LOOK = { lines: 5, fresh: 4, duplicates: { inFile: 1, existing: 0, samples: [] }, invalid: { count: 0, samples: [] } };

function backend(c: Call): Response {
  const path = c.url.split('?')[0] as string;
  const b = c.body ?? {};
  if (path === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0 } });
  if (path === '/api/admin/cards') {
    const off = { enabled: false, start: '21:00', count: 20, minutes: 60, poolId: null };
    return json({
      today: '2026-12-16',
      totals: { available: 40, reserved: 10, wonToday: 0, wonTotal: 0 },
      pools,
      settings,
      lucky: { settings: off, pool: null, problem: 'off', state: { status: 'hidden', now: iso(S) }, window: { startAt: iso(S + 3 * 3600), endAt: iso(S + 4 * 3600), open: false } },
      treasure: { settings: { enabled: false, seconds: 120, chance: 20, daily: 0, poolId: null, dlBlock: true, dlGb: 2, dlHours: 24, note: '', dlNote: '' }, pool: null, problem: 'off', givenToday: 0, stopped: null, excluded: { devices: 0, addresses: 0 } },
      predict: { enabled: false, note: null, problem: 'off', open: 0, waiting: 0, winnersHours: 24 },
      raffle: summary,
    });
  }
  if (path === '/api/admin/settings' && c.method === 'PUT') {
    const ch = b.changes as Record<string, unknown>;
    if ('cards.raffle.enabled' in ch) summary = { ...summary, enabled: ch['cards.raffle.enabled'] === true, problem: ch['cards.raffle.enabled'] === true ? null : 'off' };
    if ('cards.raffle.winners_hours' in ch) summary = { ...summary, winnersHours: ch['cards.raffle.winners_hours'] as number };
    if ('cards.raffle.repeat_days' in ch) summary = { ...summary, repeatDays: ch['cards.raffle.repeat_days'] as number };
    return json({ applied: [], reloaded: false, values: {} });
  }
  if (path === '/api/admin/cards/raffles' && c.method === 'GET') return json(data);
  if (path === '/api/admin/cards/raffles' && c.method === 'POST') {
    const look = { need: 4, winners: 2, available: null, pasted: LOOK, cap: null, openAt: iso(S), closeAt: at(16, '21:00') };
    if (!b.commit) return json({ committed: false, look, raffle: null });
    const f = raffle(9, { title: b.title as string, repeat: b.repeat as RaffleAdmin['repeat'] });
    data = { ...data, raffles: [f, ...data.raffles] };
    return json({ committed: true, look, raffle: f }, 201);
  }
  const put = /^\/api\/admin\/cards\/raffles\/(\d+)$/.exec(path);
  if (put && c.method === 'PUT') {
    const id = Number(put[1]);
    data = { ...data, raffles: data.raffles.map((f) => (f.id === id ? { ...f, ...(b as Partial<RaffleAdmin>) } : f)) };
    return json(data.raffles.find((f) => f.id === id));
  }
  const act = /^\/api\/admin\/cards\/raffle-rounds\/(\d+)\/(draw|cancel|leftover|entries)$/.exec(path);
  if (act) {
    const id = Number(act[1]);
    const r = data.rounds.find((x) => x.id === id) as RaffleRound;
    if (act[2] === 'entries') {
      const items = entriesOf[id] ?? [];
      return json({ items, total: items.length });
    }
    const next: RaffleRound =
      act[2] === 'draw'
        ? { ...r, state: 'drawn', closedAt: iso(S), closedBy: 'fares', winnersUntil: iso(S + 24 * 3600), cards: { held: 0, given: 2, leftover: 0 }, winnersList: [winner(1, 'أبو خالد', ['K-01', 'K-02'])] }
        : act[2] === 'cancel'
          ? { ...r, state: 'cancelled', closedAt: iso(S), closedBy: 'fares', cards: { held: 0, given: 0, leftover: 0 } }
          : { ...r, cards: { ...r.cards, leftover: 0 } };
    data = { ...data, rounds: data.rounds.map((x) => (x.id === id ? next : x)), alerts: { ...data.alerts, waiting: 0 } };
    return json(act[2] === 'draw' ? { result: {}, round: next } : act[2] === 'cancel' ? { returned: 10, round: next } : { moved: 2, deleted: 0, round: next });
  }
  const roundPut = /^\/api\/admin\/cards\/raffle-rounds\/(\d+)$/.exec(path);
  if (roundPut && c.method === 'PUT') {
    const id = Number(roundPut[1]);
    data = { ...data, rounds: data.rounds.map((x) => (x.id === id ? { ...x, winnersUntil: 'hideWinners' in b ? iso(S) : iso(Date.parse(x.closedAt as string) / 1000 + (b.winnersHours as number) * 3600) } : x)) };
    return json(data.rounds.find((x) => x.id === id));
  }
  const name = /^\/api\/admin\/cards\/raffle-entries\/(\d+)$/.exec(path);
  if (name && c.method === 'PUT') {
    const id = Number(name[1]);
    const fix = <T extends { entryId: number; shownName: string | null; hidden: boolean }>(v: T): T => (v.entryId === id ? { ...v, ...('shownName' in b ? { shownName: b.shownName as string | null } : {}), ...('hidden' in b ? { hidden: b.hidden as boolean } : {}) } : v);
    for (const k of Object.keys(entriesOf)) entriesOf[Number(k)] = (entriesOf[Number(k)] ?? []).map(fix);
    data = { ...data, rounds: data.rounds.map((r) => ({ ...r, winnersList: r.winnersList.map(fix) })) };
    return json({ entryId: id });
  }
  if (path === '/api/admin/cards/wins') return json({ items: wins, total: wins.length, offset: 0, limit: 50 });
  if (path === '/api/admin/cards/find')
    return json({ code: 'K-01', status: 'reserved', pool: { id: 1, name: 'عادي 200' }, roundId: null, match: null, raffle: 'قرعة الخميس', raffleRoundId: 1, batch: { id: 1, label: null, fileName: null, createdAt: S }, win: null });
  return refuse(404, 'NOT_FOUND', 'x');
}

beforeEach(() => {
  // the fixtures are of 16 December: «اليوم» is said of that day, whatever day the tests run on
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  calls = [];
  data = empty();
  summary = { enabled: true, winnersHours: 24, repeatDays: 3, problem: null, open: 0, waiting: 0, soon: 0, daily: 0, skipped: 0 };
  settings = SETTINGS;
  entriesOf = {};
  wins = [];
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
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function open(path = '/admin/cards?tab=raffle') {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1, name: 'الكروت المجانية' });
  if (path.includes('tab=raffle')) await screen.findByRole('heading', { name: 'قرعة جديدة' });
  if (path.includes('tab=methods')) await screen.findByRole('region', { name: 'القرعة' });
  return router;
}
const sent = (method: string, path: string) => calls.filter((c) => c.method === method && c.url.split('?')[0] === path);
const article = (name: string | RegExp) => screen.findByRole('article', { name });
/** The round's numbers as its card lists them: the label, and what stands beside it. */
const numbers = (card: ReturnType<typeof within>): Record<string, string> => {
  const dl = card.getByText('المسجّلون').closest('dl') as HTMLElement;
  const out: Record<string, string> = {};
  for (const dt of Array.from(dl.querySelectorAll('dt'))) if (['المسجّلون', 'المؤهلون للسحب', 'دخلوا السحب', 'مستثنون بالتكرار'].includes(dt.textContent ?? '')) out[dt.textContent ?? ''] = dt.nextElementSibling?.textContent ?? '';
  return out;
};
const setup = async () => {
  fireEvent.click(screen.getByRole('button', { name: 'افتح قرعة' }));
  return within(await screen.findByRole('form', { name: 'قرعة جديدة' }));
};
const type = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });

describe('the words', () => {
  it('why subscribers see no raffle; the overview\'s line', () => {
    expect(raffleProblemText('system_off')).toBe('الزر العام موقوف: لا يرى المشتركون القرعة، ولا تُفتح جولة ولا تُسحب، حتى تشغّله من أعلى الصفحة.');
    expect(raffleProblemText('off')).toBe('القرعة موقوفة: لا يراها المشتركون، ولا تُفتح جولة ولا تُسحب، حتى تشغّلها من «طرق التوزيع».');
    expect(raffleProblemText(null)).toBeNull();
    const s = (more: Partial<RaffleSummary> = {}): RaffleSummary => ({ enabled: true, winnersHours: 24, repeatDays: 3, problem: null, open: 0, waiting: 0, soon: 0, daily: 0, skipped: 0, ...more });
    expect(raffleRule(s({ enabled: false, open: 3 }))).toBe('القرعة: موقوفة.');
    expect(raffleRule(s())).toBe('القرعة: لا قرعة مفتوحة الآن.');
    expect(raffleRule(s({ open: 2, waiting: 1, daily: 1 }))).toBe('القرعة: تسجيلها مفتوح 2، وتنتظر السحب 1، واليومية المستمرة 1.');
    expect(raffleRule(s({ soon: 1 }))).toBe('القرعة: تسجيلها مفتوح 0، وتنتظر السحب 0، واليومية المستمرة 0.');
    expect(raffleRule(s({ open: 1 }))).toBe('القرعة: تسجيلها مفتوح 1، وتنتظر السحب 0، واليومية المستمرة 0.');
    // the raffle's own repeat days (ق-11.148), in the days as they are counted
    expect(repeatText(0)).toBe('الاستثناء الصامت موقوف: كل المسجّلين مؤهلون للسحب، ولو فازوا أمس.');
    expect(repeatText(1)).toBe('الاستثناء الصامت: من فاز في قرعة يسجّل كغيره، ولا يدخل سحب القرعات التي تُغلق يوم فوزه أو في اليوم التالي.');
    expect(repeatText(2)).toBe('الاستثناء الصامت: من فاز في قرعة يسجّل كغيره، ولا يدخل سحب القرعات التي تُغلق يوم فوزه أو في اليومين التاليين.');
    expect(repeatText(3)).toBe('الاستثناء الصامت: من فاز في قرعة يسجّل كغيره، ولا يدخل سحب القرعات التي تُغلق يوم فوزه أو في الأيام الـ3 التالية.');
    expect(repeatText(30)).toBe('الاستثناء الصامت: من فاز في قرعة يسجّل كغيره، ولا يدخل سحب القرعات التي تُغلق يوم فوزه أو في الأيام الـ30 التالية.');
    expect(raffleRule(s({ waiting: 1 }))).toBe('القرعة: تسجيلها مفتوح 0، وتنتظر السحب 1، واليومية المستمرة 0.');
    expect(raffleRule(s({ daily: 1 }))).toBe('القرعة: تسجيلها مفتوح 0، وتنتظر السحب 0، واليومية المستمرة 1.');
  });

  it('the prize and the daily hours', () => {
    expect(prizeText(1, 1)).toBe('فائز واحد · كرت لكل فائز');
    expect(prizeText(5, 1)).toBe('5 فائزين · كرت لكل فائز');
    expect(prizeText(5, 2)).toBe('5 فائزين · كرتان لكل فائز (10 كروت)');
    expect(prizeText(2, 3)).toBe('فائزان · 3 كروت لكل فائز (6 كروت)');
    expect(hoursText('08:00', '21:00')).toBe('من 8:00 ص إلى 9:00 م');
    expect(hoursText('20:00', '02:00')).toBe('من 8:00 م إلى 2:00 ص (اليوم التالي)');
  });

  it('for how many days the pool covers the prize, louder as they run out', () => {
    const f = (daysOfStock: number | null, available = 40) => ({ daysOfStock, pool: { id: 1, name: 'عادي 200', available, archived: false } });
    expect(stockText(f(null))).toBeNull();
    expect(stockText(f(0, 7))).toEqual({ text: 'المخزون لا يكفي جولة واحدة (المتاح في «عادي 200»: 7).', tone: 'danger' });
    expect(stockText(f(1, 12))).toEqual({ text: 'المخزون يكفي يوم واحد (المتاح في «عادي 200»: 12).', tone: 'warn' });
    expect(stockText(f(2, 20))).toEqual({ text: 'المخزون يكفي يومين (المتاح في «عادي 200»: 20).', tone: 'warn' });
    expect(stockText(f(3, 30))).toEqual({ text: 'المخزون يكفي 3 أيام (المتاح في «عادي 200»: 30).', tone: 'ok' });
    expect(stockText(f(4))).toEqual({ text: 'المخزون يكفي 4 أيام (المتاح في «عادي 200»: 40).', tone: 'ok' });
    expect(stockText({ daysOfStock: 0, pool: null })).toEqual({ text: 'المخزون لا يكفي جولة واحدة (الفئة غير موجودة).', tone: 'danger' });
  });

  it('why a day was passed over: each of the four reasons, with what to do', () => {
    const f = (reason: 'stock' | 'cap' | 'pool' | 'waiting') => ({ skipped: { day: '2026-12-16', reason }, pool: { id: 1, name: 'عادي 200', available: 7, archived: false }, winners: 5, perWinner: 2 });
    expect(skipText({ ...f('stock'), skipped: null })).toBeNull();
    expect(skipText(f('stock'))).toEqual({
      title: 'لم تُفتح جولة 16 ديسمبر: المخزون لا يكفي الجائزة',
      what: 'الجائزة 10 كروت، والمتاح في «عادي 200» 7. ارفع كروتاً إلى الفئة أو صغّر الجائزة: تُفتح الجولة وحدها ما دام وقت التسجيل جارياً، وإلا في اليوم التالي.',
    });
    expect(skipText(f('cap'))).toEqual({
      title: 'لم تُفتح جولة 16 ديسمبر: لا يتسع لها باقي السقف اليومي',
      what: 'الجائزة 10 كروت، والباقي من السقف اليومي أقل منها. ارفع السقف من «الإعدادات» أو صغّر الجائزة: تُفتح الجولة وحدها ما دام وقت التسجيل جارياً.',
    });
    expect(skipText(f('pool'))).toEqual({ title: 'لم تُفتح جولة 16 ديسمبر: فئة الكروت مؤرشفة أو محذوفة', what: 'أعد الفئة من «الفئات والرفع»، أو اختر فئة أخرى من «عدّل القرعة».' });
    expect(skipText(f('waiting'))).toEqual({
      title: 'لم تُفتح جولة 16 ديسمبر: جولة سابقة تنتظر سحبك',
      what: 'جولة واحدة للقرعة في المرة: اسحب الجولة المنتظرة أو ألغها، فتُفتح جولة اليوم وحدها ما دام وقت التسجيل جارياً.',
    });
    expect(skipText({ ...f('stock'), pool: null })?.what).toContain('ولا شيء في فئتها.');
  });
});

describe('the card in "طرق التوزيع"', () => {
  it('cards.raffle.enabled; how the raffles stand; what waits; the way to the tab; its line in the overview', async () => {
    summary = { ...summary, enabled: false, problem: 'off', open: 1, waiting: 2, soon: 1, daily: 1, skipped: 1 };
    await open('/admin/cards?tab=methods');
    const card = screen.getByRole('region', { name: 'القرعة' });
    expect(within(card).getByRole('status', { name: 'حال القرعة' }).textContent).toBe('تسجيلها مفتوح: 1 · تنتظر السحب: 2 · لم يبدأ تسجيلها: 1 · يومية مستمرة: 1');
    expect(within(card).getByText('القرعة موقوفة: لا يراها المشتركون، ولا تُفتح جولة ولا تُسحب، حتى تشغّلها من «طرق التوزيع».')).toBeTruthy();
    expect(within(card).getByText('قرعة يومية لم تُفتح جولتها: 1. السبب وما يلزم في تبويب «القرعة».')).toBeTruthy();
    // while it is off the waiting ones wait for the switch, not for the button
    expect(within(card).queryByText(/بانتظار «اسحب الآن»/)).toBeNull();
    fireEvent.click(within(card).getByRole('switch', { name: 'تشغيل القرعة' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/settings')[0]?.body).toEqual({ changes: { 'cards.raffle.enabled': true } }));
    await waitFor(() => expect(within(card).getByRole('switch', { name: 'تشغيل القرعة' }).getAttribute('aria-checked')).toBe('true'));
    expect(within(card).getByText('جولتان بانتظار «اسحب الآن».')).toBeTruthy();
    fireEvent.click(within(card).getByRole('switch', { name: 'تشغيل القرعة' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/settings')[1]?.body).toEqual({ changes: { 'cards.raffle.enabled': false } }));
    fireEvent.click(within(card).getByRole('button', { name: 'إلى القرعة' }));
    expect(await screen.findByRole('heading', { name: 'قرعة جديدة' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('group', { name: 'أقسام الصفحة' })).getByRole('button', { name: 'نظرة عامة' }));
    expect(await screen.findByText('القرعة: موقوفة.')).toBeTruthy();
    expect(screen.getByText('محجوز لمباريات وقرعات')).toBeTruthy();
  });

  it('the hours of the names say what they are for: the names in the home page\'s card, nothing else; saved as cards.raffle.winners_hours, 0 to 720', async () => {
    await open('/admin/cards?tab=methods');
    const card = within(screen.getByRole('region', { name: 'القرعة' }));
    const box = card.getByLabelText('مدة عرض أسماء الفائزين في بطاقة القرعة بالرئيسية (بالساعات)') as HTMLInputElement;
    expect(box.value).toBe('24');
    const help = document.getElementById(box.getAttribute('aria-describedby') as string)?.textContent ?? '';
    expect(help).toContain('بعد السحب تظهر أسماء الفائزين لكل المشتركين في بطاقة «القرعة» بالصفحة الرئيسية هذه المدة، ثم تختفي الأسماء.');
    expect(help).toContain('هذا الإعداد للأسماء وحدها: لا يغيّر موعد السحب، ولا مدة بقاء الكرت عند الفائز في «كروتي».');
    expect(help).toContain('0: لا تظهر الأسماء.');
    const save = card.getByRole('button', { name: 'احفظ المدة' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    for (const bad of ['721', '-1', '1.5', '']) {
      type(box, bad);
      expect(save.disabled, bad).toBe(true);
      expect(card.getByText('المدة عدد صحيح من 0 إلى 720 ساعة.')).toBeTruthy();
    }
    type(box, '48');
    fireEvent.click(save);
    await waitFor(() => expect(sent('PUT', '/api/admin/settings').map((c) => c.body)).toEqual([{ changes: { 'cards.raffle.winners_hours': 48 } }]));
    expect(await card.findByText('حُفظت.')).toBeTruthy();
    type(card.getByLabelText(/مدة عرض أسماء الفائزين/), '0');
    expect(card.queryByText('حُفظت.')).toBeNull();
    fireEvent.click(card.getByRole('button', { name: 'احفظ المدة' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/settings')[1]?.body).toEqual({ changes: { 'cards.raffle.winners_hours': 0 } }));
  });

  it('T141.7: «مدة الاستثناء الصامت لفائز القرعة» says what it is and that it is the raffle\'s own; saved as cards.raffle.repeat_days, 0 to 365, 0 for nobody; the hours beside it are not touched', async () => {
    await open('/admin/cards?tab=methods');
    const card = within(screen.getByRole('region', { name: 'القرعة' }));
    const box = card.getByLabelText('مدة الاستثناء الصامت لفائز القرعة (بالأيام)') as HTMLInputElement;
    expect(box.value).toBe('3');
    expect(box.getAttribute('inputmode')).toBe('numeric');
    const help = (document.getElementById(box.getAttribute('aria-describedby') as string)?.textContent ?? '').replace(/\s+/g, ' ');
    expect(help).toContain('من فاز في قرعة يسجّل في القرعات التالية كغيره، لكنه لا يدخل سحب القرعات التي تُغلق خلال هذه الأيام بعد يوم فوزه (بتقويم اليمن)، ولا يُقال له شيء: يقرأ بعد السحب «لم تفز هذه المرة».');
    expect(help).toContain('المدة خاصة بالقرعة ومستقلة عن «منع التكرار» العام في الإعدادات، ولا يُحسب فيها إلا الفوز في قرعة سابقة.');
    expect(help).toContain('0: بلا استثناء، والكل مؤهل.');
    expect(help).toContain('عدد المستثنين وأسماؤهم في تبويب «القرعة» لك وحدك.');
    const save = card.getByRole('button', { name: 'احفظ الأيام' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    for (const bad of ['366', '-1', '1.5', '', 'ثلاثة']) {
      type(box, bad);
      expect(save.disabled, bad).toBe(true);
      expect(box.getAttribute('aria-invalid'), bad).toBe('true');
      expect(card.getByText('المدة عدد صحيح من 0 إلى 365 يوماً.')).toBeTruthy();
    }
    // the same number again is nothing to save
    type(box, '3');
    expect(save.disabled).toBe(true);
    fireEvent.submit(box.closest('form') as HTMLFormElement);
    await new Promise((r) => setTimeout(r, 20));
    expect(sent('PUT', '/api/admin/settings')).toEqual([]);
    expect(card.queryByText(/المدة عدد صحيح من 0 إلى 365/)).toBeNull();
    type(box, '365');
    fireEvent.click(save);
    await waitFor(() => expect(sent('PUT', '/api/admin/settings').map((c) => c.body)).toEqual([{ changes: { 'cards.raffle.repeat_days': 365 } }]));
    expect(await card.findByText('حُفظت.')).toBeTruthy();
    // 0 is a choice: nobody left out
    type(card.getByLabelText(/مدة الاستثناء الصامت/), '0');
    expect(card.queryByText('حُفظت.')).toBeNull();
    fireEvent.click(card.getByRole('button', { name: 'احفظ الأيام' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/settings')[1]?.body).toEqual({ changes: { 'cards.raffle.repeat_days': 0 } }));
    // the names' hours stand as they were, with their own button
    expect((card.getByLabelText(/مدة عرض أسماء الفائزين/) as HTMLInputElement).value).toBe('24');
    expect((card.getByRole('button', { name: 'احفظ المدة' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('T141.7: a save refused is said, and nothing is called saved', async () => {
    await open('/admin/cards?tab=methods');
    const card = within(screen.getByRole('region', { name: 'القرعة' }));
    override = (c) => (c.method === 'PUT' && c.url === '/api/admin/settings' ? refuse(422, 'VALIDATION', 'قيمة غير مقبولة.') : null);
    type(card.getByLabelText(/مدة الاستثناء الصامت/), '9');
    fireEvent.click(card.getByRole('button', { name: 'احفظ الأيام' }));
    expect(await card.findByText('قيمة غير مقبولة.')).toBeTruthy();
    expect(card.queryByText('حُفظت.')).toBeNull();
  });
});

describe('a new raffle', () => {
  it('nothing yet: said, with the way to open one; off: said why nothing runs', async () => {
    data = { ...empty(), problem: 'system_off' };
    await open();
    expect(screen.getByText('لا قرعة بعد.')).toBeTruthy();
    expect(screen.getByText('الزر العام موقوف: لا يرى المشتركون القرعة، ولا تُفتح جولة ولا تُسحب، حتى تشغّله من أعلى الصفحة.')).toBeTruthy();
    expect(screen.queryByRole('form', { name: 'قرعة جديدة' })).toBeNull();
    const form = await setup();
    fireEvent.click(form.getByRole('button', { name: 'إلغاء' }));
    expect(screen.queryByRole('form', { name: 'قرعة جديدة' })).toBeNull();
  });

  it('once, from a pool, drawn by itself: what will happen is said before the button, and sent as typed, the times as Yemen\'s', async () => {
    await open();
    const form = await setup();
    const go = form.getByRole('button', { name: 'افتح القرعة' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    // the defaults: once, now, drawn by itself, from a pool (the archived not offered), shown in the hotspot
    expect((form.getByRole('radio', { name: 'مرة واحدة' }) as HTMLInputElement).checked).toBe(true);
    expect((form.getByRole('radio', { name: 'يبدأ التسجيل الآن' }) as HTMLInputElement).checked).toBe(true);
    expect((form.getByRole('radio', { name: 'تلقائي: يُسحب الفائزون فور إغلاق التسجيل' }) as HTMLInputElement).checked).toBe(true);
    expect((form.getByRole('radio', { name: 'من فئة (تُحجز الآن)' }) as HTMLInputElement).checked).toBe(true);
    expect((form.getByRole('checkbox', { name: 'اعرضها في نافذة الهوتسبوت عند دخول الشبكة' }) as HTMLInputElement).checked).toBe(true);
    expect(within(form.getByLabelText('الفئة')).getAllByRole('option').map((o) => o.textContent)).toEqual(['عادي 200 (40 متاح)', 'مميز 500 (2 متاح)']);
    expect(form.queryByLabelText('بدء التسجيل')).toBeNull();
    type(form.getByLabelText('اسم القرعة (يراه المشتركون)'), '  قرعة   الخميس ');
    type(form.getByLabelText('نص الإعلان (اختياري)'), 'سحب على كروت 500\nبالتوفيق');
    expect(form.queryByRole('status', { name: 'ملخص القرعة' })).toBeNull();
    type(form.getByLabelText('إغلاق التسجيل'), '2026-12-16T21:00');
    type(form.getByLabelText('عدد الكروت لكل فائز'), '2');
    expect(form.getByRole('status', { name: 'ملخص القرعة' }).textContent).toBe('الجائزة: 5 فائزين · كرتان لكل فائز (10 كروت). التسجيل من الآن إلى 16 ديسمبر 9:00 م. السحب تلقائي عند الإغلاق.');
    expect(go.disabled).toBe(false);
    fireEvent.click(go);
    await waitFor(() =>
      expect(sent('POST', '/api/admin/cards/raffles')[0]?.body).toEqual({ title: 'قرعة الخميس', note: 'سحب على كروت 500\nبالتوفيق', repeat: 'once', draw: 'auto', perWinner: 2, hotspot: true, poolId: 1, winners: 5, closeAt: '2026-12-16T21:00', commit: true }),
    );
    // saved: the form goes
    await waitFor(() => expect(screen.queryByRole('form', { name: 'قرعة جديدة' })).toBeNull());
  });

  it('at a date, drawn by the owner, not in the hotspot; a pool that cannot give the prize, a close before the opening and wrong numbers stop it before sending', async () => {
    await open();
    const form = await setup();
    const go = form.getByRole('button', { name: 'افتح القرعة' }) as HTMLButtonElement;
    type(form.getByLabelText('اسم القرعة (يراه المشتركون)'), 'قرعة العيد');
    fireEvent.click(form.getByRole('radio', { name: 'يبدأ في موعد' }));
    type(form.getByLabelText('إغلاق التسجيل'), '2026-12-20T08:00');
    // «في موعد» with no moment typed yet
    expect(go.disabled).toBe(true);
    type(form.getByLabelText('بدء التسجيل'), '2026-12-20T08:00');
    expect(form.getByText('وقت الإغلاق يجب أن يكون بعد وقت بدء التسجيل.')).toBeTruthy();
    expect(go.disabled).toBe(true);
    type(form.getByLabelText('إغلاق التسجيل'), '2026-12-20T21:30');
    expect(go.disabled).toBe(false);
    fireEvent.change(form.getByLabelText('الفئة'), { target: { value: '2' } });
    expect(form.getByRole('alert').textContent).toBe('المتاح في «مميز 500» 2 فقط، والمطلوب 5.');
    expect(go.disabled).toBe(true);
    type(form.getByLabelText('عدد الفائزين'), '0');
    expect(form.getByText('عدد الفائزين صحيح من 1 إلى 10,000.')).toBeTruthy();
    type(form.getByLabelText('عدد الفائزين'), '2');
    // the prize is the winners times the cards each
    type(form.getByLabelText('عدد الكروت لكل فائز'), '2');
    expect(form.getByRole('alert').textContent).toBe('المتاح في «مميز 500» 2 فقط، والمطلوب 4.');
    expect(go.disabled).toBe(true);
    type(form.getByLabelText('عدد الكروت لكل فائز'), '11');
    expect(form.getByText(/عدد الكروت لكل فائز صحيح من 1 إلى 10/)).toBeTruthy();
    expect(go.disabled).toBe(true);
    type(form.getByLabelText('عدد الكروت لكل فائز'), '1');
    type(form.getByLabelText('اسم القرعة (يراه المشتركون)'), 'ق'.repeat(61));
    expect(form.getByText('اسم القرعة من حرف إلى 60 حرفاً.')).toBeTruthy();
    expect(go.disabled).toBe(true);
    type(form.getByLabelText('اسم القرعة (يراه المشتركون)'), 'ق'.repeat(60));
    expect(form.queryByText('اسم القرعة من حرف إلى 60 حرفاً.')).toBeNull();
    expect(go.disabled).toBe(false);
    type(form.getByLabelText('اسم القرعة (يراه المشتركون)'), 'قرعة العيد');
    type(form.getByLabelText('نص الإعلان (اختياري)'), 'ن'.repeat(301));
    expect(go.disabled).toBe(true);
    type(form.getByLabelText('نص الإعلان (اختياري)'), '   ');
    fireEvent.click(form.getByRole('radio', { name: 'يدوي: يُغلق التسجيل في موعده وينتظر ضغطك على «اسحب الآن»' }));
    fireEvent.click(form.getByRole('checkbox', { name: 'اعرضها في نافذة الهوتسبوت عند دخول الشبكة' }));
    expect(form.getByRole('status', { name: 'ملخص القرعة' }).textContent).toBe('الجائزة: فائزان · كرت لكل فائز. التسجيل من 20 ديسمبر 8:00 ص إلى 20 ديسمبر 9:30 م. السحب بزرّك بعد الإغلاق.');
    expect(sent('POST', '/api/admin/cards/raffles')).toEqual([]);
    fireEvent.click(go);
    await waitFor(() =>
      expect(sent('POST', '/api/admin/cards/raffles')[0]?.body).toEqual({ title: 'قرعة العيد', repeat: 'once', draw: 'manual', perWinner: 1, hotspot: false, poolId: 2, winners: 2, openAt: '2026-12-20T08:00', closeAt: '2026-12-20T21:30', commit: true }),
    );
  });

  it('with its own cards: looked at first (one winner for each perWinner cards), then sent; a remainder is said and stops it', async () => {
    await open();
    const form = await setup();
    const go = form.getByRole('button', { name: 'افتح القرعة' }) as HTMLButtonElement;
    type(form.getByLabelText('اسم القرعة (يراه المشتركون)'), 'قرعة خاصة');
    type(form.getByLabelText('إغلاق التسجيل'), '2026-12-17T21:00');
    fireEvent.click(form.getByRole('radio', { name: 'كروت خاصة لهذه القرعة' }));
    expect(form.queryByLabelText('الفئة')).toBeNull();
    expect(form.queryByLabelText('عدد الفائزين')).toBeNull();
    type(form.getByLabelText('عدد الكروت لكل فائز'), '2');
    expect(go.disabled).toBe(true);
    type(form.getByLabelText(/الصق الكروت/), 'R-1\r\nR-2\r\nR-3\r\nR-4\r\nR-4');
    fireEvent.click(form.getByRole('button', { name: 'افحص الكروت' }));
    const look = await form.findByRole('list', { name: 'فحص الكروت' });
    expect(within(look).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['جديدة: 4 (فائزان، كرتان لكل فائز)', 'مكررة: 1']);
    // only the cards are looked at: nothing is saved by the look
    expect(sent('POST', '/api/admin/cards/raffles')[0]?.body).toMatchObject({ repeat: 'once', perWinner: 2, cards: 'R-1\nR-2\nR-3\nR-4\nR-4', commit: false });
    expect(form.getByRole('status', { name: 'ملخص القرعة' }).textContent).toBe('الجائزة: فائزان · كرتان لكل فائز (4 كروت). التسجيل من الآن إلى 17 ديسمبر 9:00 م. السحب تلقائي عند الإغلاق.');
    expect(go.disabled).toBe(false);
    // three cards each: four do not make whole winners
    type(form.getByLabelText('عدد الكروت لكل فائز'), '3');
    expect(within(form.getByRole('list', { name: 'فحص الكروت' })).getByText('عدد الكروت الجديدة 4 لا ينقسم على 3 (الكروت لكل فائز): يلزم 3 أو 6.')).toBeTruthy();
    expect(go.disabled).toBe(true);
    type(form.getByLabelText('عدد الكروت لكل فائز'), '2');
    // the cards changed: looked at again before the save
    type(form.getByLabelText(/الصق الكروت/), 'R-1\nR-2\nR-3\nR-4');
    expect(form.queryByRole('list', { name: 'فحص الكروت' })).toBeNull();
    expect(go.disabled).toBe(true);
    fireEvent.click(form.getByRole('button', { name: 'افحص الكروت' }));
    await form.findByRole('list', { name: 'فحص الكروت' });
    fireEvent.click(go);
    await waitFor(() => expect(sent('POST', '/api/admin/cards/raffles').at(-1)?.body).toEqual({ title: 'قرعة خاصة', repeat: 'once', draw: 'auto', perWinner: 2, hotspot: true, cards: 'R-1\nR-2\nR-3\nR-4', closeAt: '2026-12-17T21:00', commit: true }));
  });

  it('its own cards all known already: no winner to draw for, nothing to save', async () => {
    override = (c) => (c.method === 'POST' && c.url === '/api/admin/cards/raffles' ? json({ committed: false, look: { need: 0, winners: 0, available: null, pasted: { lines: 2, fresh: 0, duplicates: { inFile: 0, existing: 2, samples: [] }, invalid: { count: 0, samples: [] } }, cap: null, openAt: iso(S), closeAt: at(17, '21:00') }, raffle: null }) : null);
    await open();
    const form = await setup();
    type(form.getByLabelText('اسم القرعة (يراه المشتركون)'), 'قرعة خاصة');
    type(form.getByLabelText('إغلاق التسجيل'), '2026-12-17T21:00');
    fireEvent.click(form.getByRole('radio', { name: 'كروت خاصة لهذه القرعة' }));
    type(form.getByLabelText(/الصق الكروت/), 'R-1\nR-2');
    fireEvent.click(form.getByRole('button', { name: 'افحص الكروت' }));
    await form.findByRole('list', { name: 'فحص الكروت' });
    expect((form.getByRole('button', { name: 'افتح القرعة' }) as HTMLButtonElement).disabled).toBe(true);
    expect(form.queryByRole('status', { name: 'ملخص القرعة' })).toBeNull();
  });

  it('daily: two times of the Yemen clock, from a pool always; a pool short today is said and saved all the same; a prize over the cap is not', async () => {
    data = { ...empty(), cap: { limit: 12, room: 9 } };
    await open();
    expect(screen.getByRole('status', { name: 'السقف اليومي' }).textContent).toBe('السقف اليومي 12 كرتاً: بقي منه اليوم 9، بعد ما صُرف وما هو محجوز لقرعات تُغلق اليوم.');
    const form = await setup();
    const go = form.getByRole('button', { name: 'افتح القرعة' }) as HTMLButtonElement;
    type(form.getByLabelText('اسم القرعة (يراه المشتركون)'), 'قرعة اليوم');
    fireEvent.click(form.getByRole('radio', { name: 'كروت خاصة لهذه القرعة' }));
    fireEvent.click(form.getByRole('radio', { name: 'يومية: تتكرر كل يوم بالتوقيت نفسه' }));
    // its own cards are not for a daily raffle: back to a pool
    expect((form.getByRole('radio', { name: 'كروت خاصة لهذه القرعة' }) as HTMLInputElement).disabled).toBe(true);
    expect((form.getByRole('radio', { name: 'من فئة (تُحجز عند فتح جولة كل يوم)' }) as HTMLInputElement).checked).toBe(true);
    expect(form.getByText('القرعة اليومية من فئة دائماً.')).toBeTruthy();
    expect(form.queryByLabelText('إغلاق التسجيل')).toBeNull();
    expect((form.getByLabelText('يبدأ التسجيل كل يوم') as HTMLInputElement).value).toBe('08:00');
    expect((form.getByLabelText('يُغلق التسجيل') as HTMLInputElement).value).toBe('21:00');
    expect(form.getByText('المخزون الحالي يكفي 8 أيام.')).toBeTruthy();
    type(form.getByLabelText('يُغلق التسجيل'), '08:00');
    expect(form.getByText('وقت الإغلاق هو وقت البدء نفسه.')).toBeTruthy();
    expect(go.disabled).toBe(true);
    type(form.getByLabelText('يبدأ التسجيل كل يوم'), '20:00');
    type(form.getByLabelText('يُغلق التسجيل'), '02:00');
    expect(form.getByText('من 8:00 م إلى 2:00 ص (اليوم التالي)، كل يوم.')).toBeTruthy();
    // over the cap itself: never
    type(form.getByLabelText('عدد الفائزين'), '13');
    expect(form.getByText('جائزة القرعة 13 كرتاً، والسقف اليومي 12: صغّر الجائزة أو ارفع السقف من «الإعدادات».')).toBeTruthy();
    expect(go.disabled).toBe(true);
    type(form.getByLabelText('عدد الفائزين'), '12');
    expect(form.queryByText(/والسقف اليومي 12: صغّر الجائزة/)).toBeNull();
    expect(go.disabled).toBe(false);
    expect(form.getByText('المخزون الحالي يكفي 3 أيام.')).toBeTruthy();
    // short today: saved, and said
    type(form.getByLabelText('عدد الفائزين'), '5');
    fireEvent.change(form.getByLabelText('الفئة'), { target: { value: '2' } });
    expect(form.getByText('المتاح في «مميز 500» 2، وجائزة اليوم 5: تُحفظ القرعة، ولا تُفتح جولتها حتى ترفع كروتاً.')).toBeTruthy();
    expect(form.queryByText(/فقط، والمطلوب/)).toBeNull();
    expect(go.disabled).toBe(false);
    expect(form.getByRole('status', { name: 'ملخص القرعة' }).textContent).toBe('الجائزة: 5 فائزين · كرت لكل فائز. التسجيل من 8:00 م إلى 2:00 ص (اليوم التالي) كل يوم. السحب تلقائي عند الإغلاق. السقف اليومي 12: تُحسب 5 من سقف يوم السحب من لحظة فتح الجولة.');
    fireEvent.click(go);
    await waitFor(() => expect(sent('POST', '/api/admin/cards/raffles')[0]?.body).toEqual({ title: 'قرعة اليوم', repeat: 'daily', draw: 'auto', perWinner: 1, hotspot: true, poolId: 2, winners: 5, openTime: '20:00', closeTime: '02:00', commit: true }));
  });

  it('what the backend refuses is said, and the form stays as typed', async () => {
    override = (c) => (c.method === 'POST' && c.body?.commit === true ? refuse(409, 'CONFLICT', 'الباقي من السقف اليومي ليوم السحب 4 كرتاً، وجائزة القرعة 5: صغّر الجائزة أو ارفع السقف.') : null);
    await open();
    const form = await setup();
    type(form.getByLabelText('اسم القرعة (يراه المشتركون)'), 'قرعة');
    type(form.getByLabelText('إغلاق التسجيل'), '2026-12-16T21:00');
    fireEvent.click(form.getByRole('button', { name: 'افتح القرعة' }));
    expect((await form.findByRole('alert')).textContent).toBe('الباقي من السقف اليومي ليوم السحب 4 كرتاً، وجائزة القرعة 5: صغّر الجائزة أو ارفع السقف.');
    expect((form.getByLabelText('اسم القرعة (يراه المشتركون)') as HTMLInputElement).value).toBe('قرعة');
  });
});

describe('a daily raffle', () => {
  it('its hours, its prize, the days its pool covers, its next round; stopped after asking once more, and going on again', async () => {
    data = { ...empty(), raffles: [daily(3, { note: 'كل يوم', draw: 'manual', hotspot: false })] };
    await open();
    const card = within(await article('قرعة اليوم'));
    expect(screen.queryByText('لا قرعة بعد.')).toBeNull();
    expect(card.getByText('يومية مستمرة')).toBeTruthy();
    expect(card.getByText('من 8:00 ص إلى 9:00 م كل يوم، بتوقيت اليمن')).toBeTruthy();
    expect(card.getByText('5 فائزين · كرتان لكل فائز (10 كروت) · من «عادي 200»')).toBeTruthy();
    expect(card.getByText('يدوي: ينتظر ضغطك على «اسحب الآن»')).toBeTruthy();
    expect(card.getByText('لا تُعرض في نافذة الهوتسبوت')).toBeTruthy();
    const stock = card.getByRole('status', { name: 'مخزون القرعة' });
    expect(stock.textContent).toBe('المخزون يكفي 4 أيام (المتاح في «عادي 200»: 40).');
    expect(stock.className).not.toContain('danger');
    expect(card.getByText('الجولة التالية: يبدأ تسجيلها غداً 8:00 ص.')).toBeTruthy();
    expect(card.queryByRole('alert')).toBeNull();
    fireEvent.click(card.getByRole('button', { name: 'أوقف التكرار' }));
    expect(sent('PUT', '/api/admin/cards/raffles/3')).toEqual([]);
    fireEvent.click(card.getByRole('button', { name: 'تراجع' }));
    fireEvent.click(card.getByRole('button', { name: 'أوقف التكرار' }));
    fireEvent.click(card.getByRole('button', { name: 'تأكيد: لا جولة جديدة بعد اليوم' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/raffles/3')[0]?.body).toEqual({ status: 'stopped' }));
    const stopped = within(await article('قرعة اليوم'));
    expect(await stopped.findByText('التكرار موقوف')).toBeTruthy();
    fireEvent.click(stopped.getByRole('button', { name: 'استأنف التكرار' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/raffles/3')[1]?.body).toEqual({ status: 'active' }));
  });

  it('a day passed over: why, and what to do, in the card and at the top of the tab; the stock said in red; nothing of it for a stopped raffle', async () => {
    const f = daily(3, { skipped: { day: '2026-12-16', reason: 'stock' }, daysOfStock: 0, pool: { id: 1, name: 'عادي 200', available: 7, archived: false }, next: null });
    data = { ...empty(), raffles: [f, daily(4, { title: 'قرعة المساء', skipped: { day: '2026-12-15', reason: 'waiting' } })], alerts: { waiting: 0, skipped: [{ raffleId: 3, title: 'قرعة اليوم', day: '2026-12-16', reason: 'stock' }, { raffleId: 4, title: 'قرعة المساء', day: '2026-12-15', reason: 'waiting' }] } };
    await open();
    const top = within(screen.getByRole('alert', { name: 'ما ينتظرك في القرعة' }));
    expect(top.getByText('«قرعة اليوم» لم تُفتح جولة 16 ديسمبر: المخزون لا يكفي الجائزة.')).toBeTruthy();
    expect(top.getByText('«قرعة المساء» لم تُفتح جولة 15 ديسمبر: جولة سابقة تنتظر سحبك.')).toBeTruthy();
    // no round waits: nothing is said of one
    expect(top.queryByText(/تنتظر «اسحب الآن»/)).toBeNull();
    const card = within(await article('قرعة اليوم'));
    const why = card.getByRole('alert');
    expect(why.textContent).toBe('لم تُفتح جولة 16 ديسمبر: المخزون لا يكفي الجائزةالجائزة 10 كروت، والمتاح في «عادي 200» 7. ارفع كروتاً إلى الفئة أو صغّر الجائزة: تُفتح الجولة وحدها ما دام وقت التسجيل جارياً، وإلا في اليوم التالي.');
    const stock = card.getByRole('status', { name: 'مخزون القرعة' });
    expect(stock.textContent).toBe('المخزون لا يكفي جولة واحدة (المتاح في «عادي 200»: 7).');
    expect(stock.className).toContain('text-danger');
    expect(within(await article('قرعة المساء')).getByRole('alert').textContent).toContain('جولة سابقة تنتظر سحبك');
    cleanup();
    // the other two reasons
    for (const [reason, words] of [['cap', 'لا يتسع لها باقي السقف اليومي'], ['pool', 'فئة الكروت مؤرشفة أو محذوفة']] as const) {
      data = { ...empty(), raffles: [daily(3, { skipped: { day: '2026-12-16', reason } })] };
      await open();
      expect(within(await article('قرعة اليوم')).getByRole('alert').textContent, reason).toContain(`لم تُفتح جولة 16 ديسمبر: ${words}`);
      cleanup();
    }
    data = { ...empty(), raffles: [daily(3, { status: 'stopped', skipped: { day: '2026-12-16', reason: 'stock' }, next: null })] };
    await open();
    const stopped = within(await article('قرعة اليوم'));
    expect(stopped.queryByRole('alert')).toBeNull();
    expect(stopped.getByText('لا تُفتح جولة جديدة حتى تستأنف التكرار.')).toBeTruthy();
  });

  it('changed: only what changed is sent, and the prize, the pool and the hours are said to hold from the next round', async () => {
    const r = round(7, { raffleId: 3, title: 'قرعة اليوم' });
    data = { ...empty(), raffles: [daily(3, { current: r, next: null })], rounds: [r] };
    await open();
    const card = within(await article('قرعة اليوم'));
    expect(card.getByText('جولة 16 ديسمبر: التسجيل مفتوح (تفاصيلها أدناه).')).toBeTruthy();
    const form = within(card.getByRole('form', { name: 'تعديل قرعة اليوم' }));
    expect(form.getByText('الجولة المفتوحة تبقى بجائزتها وموعدها كما أُعلنت؛ ما تغيّره هنا يسري من الجولة التالية.')).toBeTruthy();
    const save = form.getByRole('button', { name: 'احفظ التعديل' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    type(form.getByLabelText('عدد الفائزين'), '3');
    type(form.getByLabelText('يُغلق'), '22:30');
    fireEvent.click(form.getByRole('radio', { name: 'السحب يدوي: ينتظر ضغطك على «اسحب الآن»' }));
    fireEvent.click(save);
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/raffles/3')[0]?.body).toEqual({ draw: 'manual', winners: 3, closeTime: '22:30' }));
    // the round that is open keeps the prize it opened with
    const itsRound = within(await article(/^قرعة اليوم، 16 ديسمبر$/));
    expect(itsRound.getByText(/5 فائزين · كرتان لكل فائز \(10 كروت\)/)).toBeTruthy();
    expect(itsRound.queryByRole('form')).toBeNull();
  });

  it('wrong values are said and not sent; a text emptied is sent as none', async () => {
    data = { ...empty(), raffles: [daily(3, { note: 'نص قديم' })] };
    await open();
    const form = within(within(await article('قرعة اليوم')).getByRole('form', { name: 'تعديل قرعة اليوم' }));
    const save = form.getByRole('button', { name: 'احفظ التعديل' }) as HTMLButtonElement;
    type(form.getByLabelText('يُغلق'), '08:00');
    expect(form.getByRole('alert').textContent).toContain('وقت الإغلاق غير وقت البدء');
    expect(save.disabled).toBe(true);
    type(form.getByLabelText('يُغلق'), '21:00');
    expect(form.queryByRole('alert')).toBeNull();
    type(form.getByLabelText('اسم القرعة'), '   ');
    expect(save.disabled).toBe(true);
    // with a change to save, each wrong number alone stops it
    type(form.getByLabelText('اسم القرعة'), 'قرعة الليل');
    expect(save.disabled).toBe(false);
    type(form.getByLabelText('عدد الكروت لكل فائز'), '0');
    expect(save.disabled).toBe(true);
    expect(form.getByRole('alert').textContent).toContain('والأعداد');
    type(form.getByLabelText('عدد الكروت لكل فائز'), '2');
    type(form.getByLabelText('عدد الفائزين'), '0');
    expect(save.disabled).toBe(true);
    type(form.getByLabelText('عدد الفائزين'), '5');
    expect(save.disabled).toBe(false);
    type(form.getByLabelText('نص الإعلان'), '  ');
    fireEvent.change(form.getByLabelText('الفئة'), { target: { value: '2' } });
    fireEvent.click(form.getByRole('checkbox', { name: 'تُعرض في نافذة الهوتسبوت' }));
    fireEvent.click(save);
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/raffles/3')[0]?.body).toEqual({ title: 'قرعة الليل', note: null, hotspot: false, poolId: 2 }));
    expect(await form.findByText('حُفظ.')).toBeTruthy();
  });
});

describe('the rounds', () => {
  it('one that waits for the owner comes first and says so; «اسحب الآن» asks once more, then draws; the winners with their cards', async () => {
    const waiting = round(1, { state: 'waiting', entrants: 12, closeAt: at(16, '11:00') });
    data = { ...empty(), raffles: [raffle(1, { draw: 'manual', current: waiting }), raffle(2, { title: 'قرعة مفتوحة' })], rounds: [waiting, round(2, { raffleId: 2, title: 'قرعة مفتوحة' })], alerts: { waiting: 1, skipped: [] } };
    await open();
    expect(within(screen.getByRole('alert', { name: 'ما ينتظرك في القرعة' })).getByText('جولة واحدة أُغلق تسجيلها وتنتظر «اسحب الآن».')).toBeTruthy();
    // the groups in their order
    expect(screen.getAllByRole('region').map((s) => s.getAttribute('aria-label')).filter((n) => n && n !== 'ما ينتظرك في القرعة')).toEqual(['تنتظر السحب', 'التسجيل مفتوح']);
    const card = within(await article('قرعة الخميس، 16 ديسمبر'));
    expect(screen.queryByText('لا قرعة بعد.')).toBeNull();
    expect(card.getByText('بانتظار السحب')).toBeTruthy();
    expect(card.getByRole('alert').textContent).toBe('أُغلق التسجيل اليوم 11:00 ص: القرعة تنتظر ضغطك على «اسحب الآن».');
    expect(card.getByText('12 مسجّلاً')).toBeTruthy();
    expect(card.getByText(/محجوز لها 10 كروت/)).toBeTruthy();
    fireEvent.click(card.getByRole('button', { name: 'اسحب الآن' }));
    expect(sent('POST', '/api/admin/cards/raffle-rounds/1/draw')).toEqual([]);
    fireEvent.click(card.getByRole('button', { name: 'تأكيد السحب بين 12 مؤهلاً' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/raffle-rounds/1/draw')).toHaveLength(1));
    const drawn = within(await screen.findByRole('region', { name: 'انتهت' }));
    const done = within(drawn.getByRole('article', { name: 'قرعة الخميس، 16 ديسمبر' }));
    expect(done.getByText(/سُحبت اليوم 12:00 م بيد fares · صُرف كرتان\./)).toBeTruthy();
    expect(done.queryByText(/لم يُحسب|فازوا في قرعة/)).toBeNull();
    expect(done.queryByText(/محجوز لها/)).toBeNull();
    const table = within(done.getByRole('table', { name: 'الفائزون في قرعة الخميس' }));
    expect(table.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['الاسم', 'الكروت', 'العنوان والجهاز', 'سجّل']);
    expect(table.getByText('أبو خالد')).toBeTruthy();
    expect(table.getByText('K-01')).toBeTruthy();
    expect(table.getByRole('button', { name: 'نسخ الكرت K-02' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('alert', { name: 'ما ينتظرك في القرعة' })).toBeNull());
  });

  it('a round that draws by itself and waits says why: a moment, or the switch', async () => {
    const waiting = round(1, { state: 'waiting' });
    data = { ...empty(), raffles: [raffle(1, { current: waiting })], rounds: [waiting] };
    await open();
    expect(within(await article('قرعة الخميس، 16 ديسمبر')).getByRole('alert').textContent).toBe('أُغلق التسجيل: تُسحب تلقائياً خلال لحظات.');
    cleanup();
    data = { ...data, problem: 'off' };
    await open();
    expect(within(await article('قرعة الخميس، 16 ديسمبر')).getByRole('alert').textContent).toBe('أُغلق التسجيل، ولا يُسحب شيء والكروت أو القرعة موقوفة: شغّلها ثم اسحب.');
  });

  it('an open one: drawn early after asking, with how many entered; cancelled after asking; what the backend refuses is said', async () => {
    const open1 = round(1, { entrants: 3 });
    data = { ...empty(), raffles: [raffle(1, { current: open1 })], rounds: [open1] };
    await open();
    let card = within(await article('قرعة الخميس، 16 ديسمبر'));
    expect(card.getByText('من اليوم 8:00 ص إلى اليوم 9:00 م')).toBeTruthy();
    expect(card.getByText('تلقائي عند إغلاق التسجيل')).toBeTruthy();
    expect(card.queryByRole('alert')).toBeNull();
    override = (c) => (c.url.endsWith('/draw') ? refuse(409, 'CONFLICT', 'القرعة موقوفة من طرق التوزيع: شغّلها ثم اسحب.') : null);
    fireEvent.click(card.getByRole('button', { name: 'اسحب الآن' }));
    fireEvent.click(card.getByRole('button', { name: 'تأكيد: ينتهي التسجيل الآن ويُسحب بين 3 مؤهلين' }));
    expect((await card.findByRole('alert')).textContent).toBe('القرعة موقوفة من طرق التوزيع: شغّلها ثم اسحب.');
    override = () => null;
    fireEvent.click(card.getByRole('button', { name: 'إلغاء القرعة' }));
    expect(sent('POST', '/api/admin/cards/raffle-rounds/1/cancel')).toEqual([]);
    fireEvent.click(card.getByRole('button', { name: 'تأكيد الإلغاء: ترجع الكروت إلى فئتها' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/raffle-rounds/1/cancel')).toHaveLength(1));
    card = within(await within(await screen.findByRole('region', { name: 'انتهت' })).findByRole('article', { name: 'قرعة الخميس، 16 ديسمبر' }));
    expect(card.getByText('أُلغيت اليوم 12:00 م بيد fares.')).toBeTruthy();
    expect(card.queryByRole('button', { name: 'اسحب الآن' })).toBeNull();
    expect(card.queryByRole('button', { name: 'إلغاء القرعة' })).toBeNull();
  });

  it('one whose registration has not opened: no draw yet, it may be cancelled; a raffle opened once is changed in its name, text, draw and hotspot alone', async () => {
    const soon = round(1, { state: 'soon', day: '2026-12-18', openAt: at(18, '08:00'), closeAt: at(18, '21:00'), pool: null, cards: { held: 4, given: 0, leftover: 0 } });
    data = { ...empty(), raffles: [raffle(1, { pool: null, current: soon, note: 'نص' })], rounds: [soon] };
    await open();
    const card = within(await article('قرعة الخميس، 18 ديسمبر'));
    expect(card.getByText('لم يبدأ التسجيل')).toBeTruthy();
    expect(card.getByText(/كروت خاصة بها/)).toBeTruthy();
    expect(card.queryByRole('button', { name: 'اسحب الآن' })).toBeNull();
    fireEvent.click(card.getByRole('button', { name: 'إلغاء القرعة' }));
    expect(card.getByRole('button', { name: 'تأكيد الإلغاء' })).toBeTruthy();
    fireEvent.click(card.getByRole('button', { name: 'تراجع' }));
    const form = within(card.getByRole('form', { name: 'تعديل قرعة الخميس' }));
    expect(form.queryByLabelText('عدد الفائزين')).toBeNull();
    expect(form.getByText('جائزة قرعة المرة الواحدة ومواعيدها لا تتغير بعد فتحها: ألغها وافتح غيرها.')).toBeTruthy();
    type(form.getByLabelText('نص الإعلان'), 'نص جديد');
    fireEvent.click(form.getByRole('button', { name: 'احفظ التعديل' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/raffles/1')[0]?.body).toEqual({ note: 'نص جديد' }));
  });

  it('a drawn one (before T141.7: who was kept out is not known by name); a name corrected or hidden; the names\' hours for this round, or hidden now', async () => {
    const drawn = round(1, { state: 'drawn', entrants: 9, eligible: 7, closedAt: at(16, '11:00'), closedBy: null, winnersUntil: at(17, '11:00'), cards: { held: 0, given: 4, leftover: 0 }, winnersList: [winner(1, 'أبو خالد', ['K-01', 'K-02']), winner(2, 'سالم', ['K-03', 'K-04'], { shownName: 'سالم ع.', hidden: true })] });
    data = { ...empty(), raffles: [raffle(1, { status: 'done' })], rounds: [drawn] };
    await open();
    const card = within(await article('قرعة الخميس، 16 ديسمبر'));
    expect(card.getByText(/سُحبت اليوم 11:00 ص تلقائياً · صُرف 4 كروت\./)).toBeTruthy();
    expect(card.getByText('9 مسجّلين')).toBeTruthy();
    expect(numbers(card)).toEqual({ 'المسجّلون': '9 مسجّلين', 'دخلوا السحب': '7 · 2 لم يُحسب (للعنوان الواحد فرصة واحدة مهما تعددت تسجيلاته، أو قاعدة منع التكرار السابقة)', 'مستثنون بالتكرار': '0' });
    expect(card.getByText('مخفي من الرئيسية')).toBeTruthy();
    expect(card.queryByRole('form', { name: 'تعديل قرعة الخميس' })).toBeNull();
    const rows = within(card.getByRole('table', { name: 'الفائزون في قرعة الخميس' })).getAllByRole('row');
    const first = within(rows[1] as HTMLElement);
    fireEvent.click(first.getByRole('button', { name: 'عدّل الاسم' }));
    type(first.getByLabelText('الاسم المعروض'), '  خالد   اليمني ');
    fireEvent.click(first.getByRole('button', { name: 'احفظ الاسم' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/raffle-entries/1')[0]?.body).toEqual({ shownName: 'خالد اليمني' }));
    fireEvent.click(within(rows[2] as HTMLElement).getByRole('button', { name: 'أظهر الاسم' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/raffle-entries/2')[0]?.body).toEqual({ hidden: false }));
    // the names on the home page
    expect(card.getByRole('status', { name: 'أسماء الفائزين في الرئيسية' }).textContent).toBe('أسماء الفائزين ظاهرة للمشتركين في بطاقة القرعة بالرئيسية حتى غداً 11:00 ص.');
    const hours = card.getByLabelText('تظهر الأسماء كم ساعة من السحب') as HTMLInputElement;
    expect(hours.value).toBe('24');
    type(hours, '900');
    expect(card.getByText('المدة عدد صحيح من 0 إلى 720 ساعة.')).toBeTruthy();
    type(hours, '6');
    fireEvent.click(card.getByRole('button', { name: 'احفظ المدة' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/raffle-rounds/1')[0]?.body).toEqual({ winnersHours: 6 }));
    fireEvent.click(await within(await article('قرعة الخميس، 16 ديسمبر')).findByRole('button', { name: 'أخفِ الأسماء الآن' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/raffle-rounds/1')[1]?.body).toEqual({ hideWinners: true }));
    expect(await within(await article('قرعة الخميس، 16 ديسمبر')).findByText('أسماء الفائزين لا تظهر في الرئيسية.')).toBeTruthy();
  });

  it('nobody entered: said; its own cards nobody won: into a pool (not an archived one), or deleted', async () => {
    const drawn = round(1, { state: 'drawn', pool: null, entrants: 0, eligible: 0, closedAt: at(16, '11:00'), winnersUntil: at(17, '11:00'), cards: { held: 0, given: 0, leftover: 4 } });
    data = { ...empty(), raffles: [raffle(1, { status: 'done', pool: null })], rounds: [drawn] };
    await open();
    const card = within(await article('قرعة الخميس، 16 ديسمبر'));
    expect(card.getByText('لم يسجّل أحد: لا فائز، ورجعت الجائزة كلها.')).toBeTruthy();
    expect(card.queryByRole('status', { name: 'أسماء الفائزين في الرئيسية' })).toBeNull();
    expect(card.queryByText(/المسجّلون وأسماؤهم/)).toBeNull();
    expect(card.getByText('بقي 4 كروت من كروت هذه القرعة بلا فائز.')).toBeTruthy();
    expect(within(card.getByLabelText('الفئة')).getAllByRole('option').map((o) => o.textContent)).toEqual(['عادي 200', 'مميز 500']);
    fireEvent.change(card.getByLabelText('الفئة'), { target: { value: '2' } });
    fireEvent.click(card.getByRole('button', { name: 'انقلها إلى الفئة' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/raffle-rounds/1/leftover')[0]?.body).toEqual({ action: 'move', poolId: 2 }));
    await waitFor(() => expect(within(screen.getByRole('article', { name: 'قرعة الخميس، 16 ديسمبر' })).queryByText(/بلا فائز/)).toBeNull());
    cleanup();
    data = { ...empty(), raffles: [raffle(1, { status: 'done', pool: null })], rounds: [{ ...drawn, state: 'cancelled' }] };
    await open();
    fireEvent.click(within(await article('قرعة الخميس، 16 ديسمبر')).getByRole('button', { name: 'احذفها' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/raffle-rounds/1/leftover').at(-1)?.body).toEqual({ action: 'delete' }));
  });

  it('T141.7: every round not drawn says how many the draw takes in and how many it leaves out, and «اسحب الآن» asks with the same numbers; the tab says the days', async () => {
    const waiting = round(1, { state: 'waiting', entrants: 40, excluded: 3, closeAt: at(16, '11:00') });
    const open2 = round(2, { raffleId: 2, title: 'قرعة مفتوحة', entrants: 12 });
    const soon = round(3, { raffleId: 3, title: 'قرعة قادمة', state: 'soon', openAt: at(17, '08:00'), closeAt: at(17, '21:00') });
    const allOut = round(4, { raffleId: 4, title: 'قرعة الفائزين', entrants: 2, excluded: 2 });
    const twice = round(5, { raffleId: 5, title: 'قرعة قديمة', entrants: 5, excluded: 1, eligible: 3 });
    data = { ...empty(), raffles: [raffle(1, { draw: 'manual', current: waiting }), raffle(2), raffle(3), raffle(4), raffle(5)], rounds: [waiting, open2, soon, allOut, twice], alerts: { waiting: 1, skipped: [] } };
    await open();
    expect(screen.getByRole('status', { name: 'الاستثناء الصامت' }).textContent?.replace(/\s+/g, ' ').trim()).toBe(
      'الاستثناء الصامت: من فاز في قرعة يسجّل كغيره، ولا يدخل سحب القرعات التي تُغلق يوم فوزه أو في الأيام الـ3 التالية. تُعدَّل المدة من «طرق التوزيع».',
    );
    let card = within(await article('قرعة الخميس، 16 ديسمبر'));
    expect(numbers(card)).toEqual({ 'المسجّلون': '40 مسجّلاً', 'المؤهلون للسحب': '37', 'مستثنون بالتكرار': '3 · فازوا في قرعة خلال مدة الاستثناء، ولا يظهر لهم شيء' });
    fireEvent.click(card.getByRole('button', { name: 'اسحب الآن' }));
    expect(card.getByRole('button', { name: 'تأكيد السحب بين 37 مؤهلاً · المستثنون بالتكرار: 3' })).toBeTruthy();
    // nobody left out: said as a number, without more
    card = within(await article('قرعة مفتوحة، 16 ديسمبر'));
    expect(numbers(card)).toEqual({ 'المسجّلون': '12 مسجّلاً', 'المؤهلون للسحب': '12', 'مستثنون بالتكرار': '0' });
    fireEvent.click(card.getByRole('button', { name: 'اسحب الآن' }));
    expect(card.getByRole('button', { name: 'تأكيد: ينتهي التسجيل الآن ويُسحب بين 12 مؤهلاً' })).toBeTruthy();
    // nobody entered yet: only that
    card = within(await article('قرعة قادمة، 16 ديسمبر'));
    expect(numbers(card)).toEqual({ 'المسجّلون': 'لا مسجّلين' });
    // everybody who entered is left out: the owner sees it before he draws
    card = within(await article('قرعة الفائزين، 16 ديسمبر'));
    expect(numbers(card)).toMatchObject({ 'المؤهلون للسحب': '0', 'مستثنون بالتكرار': '2 · فازوا في قرعة خلال مدة الاستثناء، ولا يظهر لهم شيء' });
    fireEvent.click(card.getByRole('button', { name: 'اسحب الآن' }));
    expect(card.getByRole('button', { name: 'تأكيد: ينتهي التسجيل الآن ويُسحب بين لا أحد مؤهل · المستثنون بالتكرار: 2' })).toBeTruthy();
    // a second entry of an address is neither: said apart
    card = within(await article('قرعة قديمة، 16 ديسمبر'));
    expect(numbers(card)).toEqual({ 'المسجّلون': '5 مسجّلين', 'المؤهلون للسحب': '3 · 1 لم يُحسب (للعنوان الواحد فرصة واحدة مهما تعددت تسجيلاته، أو قاعدة منع التكرار السابقة)', 'مستثنون بالتكرار': '1 · فازوا في قرعة خلال مدة الاستثناء، ولا يظهر لهم شيء' });
  });

  it('T141.7: after the draw the numbers are as they were at it; a cancelled round has none; the days switched off are said so in the tab', async () => {
    const drawn = round(1, { state: 'drawn', entrants: 40, excluded: 3, closedAt: at(16, '11:00'), closedBy: 'fares', winnersUntil: at(17, '11:00'), cards: { held: 0, given: 2, leftover: 0 }, winnersList: [winner(1, 'أبو خالد', ['K-01', 'K-02'])] });
    const cancelled = round(2, { raffleId: 2, title: 'قرعة ملغاة', state: 'cancelled', entrants: 4, closedAt: at(16, '10:00'), closedBy: 'fares' });
    data = { ...empty(), settings: { enabled: true, winnersHours: 24, repeatDays: 0 }, raffles: [raffle(1, { status: 'done' }), raffle(2, { status: 'done' })], rounds: [drawn, cancelled] };
    await open();
    expect(screen.getByRole('status', { name: 'الاستثناء الصامت' }).textContent?.replace(/\s+/g, ' ').trim()).toBe('الاستثناء الصامت موقوف: كل المسجّلين مؤهلون للسحب، ولو فازوا أمس. تُعدَّل المدة من «طرق التوزيع».');
    expect(numbers(within(await article('قرعة الخميس، 16 ديسمبر')))).toEqual({ 'المسجّلون': '40 مسجّلاً', 'دخلوا السحب': '37', 'مستثنون بالتكرار': '3 · فازوا في قرعة خلال مدة الاستثناء، ولا يظهر لهم شيء' });
    expect(numbers(within(await article('قرعة ملغاة، 16 ديسمبر')))).toEqual({ 'المسجّلون': '4 مسجّلين' });
  });

  it('T141.7: an answer of the backend before it (met while the server is being replaced) has no such numbers: the entrants alone are said and asked about', async () => {
    const { excluded: _none, ...old } = { ...round(1, { state: 'waiting', entrants: 12, closeAt: at(16, '11:00') }), eligible: null };
    data = { ...empty(), raffles: [raffle(1, { draw: 'manual' })], rounds: [old as RaffleRound], alerts: { waiting: 1, skipped: [] } };
    await open();
    const card = within(await article('قرعة الخميس، 16 ديسمبر'));
    expect(numbers(card)).toEqual({ 'المسجّلون': '12 مسجّلاً' });
    fireEvent.click(card.getByRole('button', { name: 'اسحب الآن' }));
    expect(card.getByRole('button', { name: 'تأكيد السحب بين 12 مسجّلاً' })).toBeTruthy();
    expect(card.queryByText(/NaN|undefined/)).toBeNull();
    cleanup();
    // its drawn round said who the lottery took in, and no more; and half of the two numbers is none
    const { excluded: _gone, ...drawnOld } = round(2, { state: 'drawn', entrants: 9, eligible: 7, closedAt: at(16, '11:00'), winnersUntil: at(17, '11:00') });
    data = { ...empty(), raffles: [raffle(2, { status: 'done' }), raffle(3)], rounds: [drawnOld as RaffleRound, { ...round(3, { raffleId: 3, title: 'قرعة ثالثة', entrants: 4 }), eligible: null }] };
    await open();
    expect(numbers(within(await article('قرعة الخميس، 16 ديسمبر')))).toEqual({ 'المسجّلون': '9 مسجّلين' });
    expect(numbers(within(await article('قرعة ثالثة، 16 ديسمبر')))).toEqual({ 'المسجّلون': '4 مسجّلين' });
    expect(document.body.textContent).not.toMatch(/NaN|undefined/);
  });

  it('T141.7: in the list of who entered, the one left out carries «مستثنى بالتكرار», and nobody else does', async () => {
    const open1 = round(1, { entrants: 3, excluded: 1 });
    data = { ...empty(), raffles: [raffle(1, { current: open1 })], rounds: [open1] };
    entriesOf = { 1: [entry(1, 'أبو خالد', { excluded: true }), entry(2, 'سالم', { shared: true }), entry(3, 'منى', { won: true, shared: true })] };
    await open();
    const card = within(await article('قرعة الخميس، 16 ديسمبر'));
    const details = card.getByText('المسجّلون وأسماؤهم (3)').closest('details') as HTMLDetailsElement;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    const rows = within(await card.findByRole('table', { name: 'المسجّلون في قرعة الخميس' })).getAllByRole('row');
    const tag = within(rows[1] as HTMLElement).getByText('مستثنى بالتكرار');
    expect(tag.getAttribute('title')).toBe('فاز في قرعة خلال مدة الاستثناء الصامت: لا يدخل هذا السحب، ولا يظهر له شيء');
    expect(within(rows[2] as HTMLElement).queryByText('مستثنى بالتكرار')).toBeNull();
    expect(within(rows[3] as HTMLElement).queryByText('مستثنى بالتكرار')).toBeNull();
    expect(rows[3]?.textContent).toContain('فاز');
    // T141.8: the entries that share an address are marked, each of them, and no other
    expect(within(rows[1] as HTMLElement).queryByText('عنوان مشترك')).toBeNull();
    const sharedTag = within(rows[2] as HTMLElement).getByText('عنوان مشترك');
    expect(sharedTag.getAttribute('title')).toBe('من هذا العنوان أكثر من تسجيل في هذه القرعة (نافذة خفية، متصفح آخر، أو أكثر من مشترك على العنوان نفسه): للعنوان فرصة واحدة في السحب');
    expect(within(rows[3] as HTMLElement).getByText('عنوان مشترك')).toBeTruthy();
  });

  it('who entered: asked only when opened, the owner\'s alone; a name hidden from there', async () => {
    const open1 = round(1, { entrants: 2 });
    data = { ...empty(), raffles: [raffle(1, { current: open1 })], rounds: [open1] };
    entriesOf = { 1: [entry(1, 'أبو خالد'), entry(2, 'سالم', { deviceTag: null, won: true, device: 'ios' })] };
    await open();
    const card = within(await article('قرعة الخميس، 16 ديسمبر'));
    expect(sent('GET', '/api/admin/cards/raffle-rounds/1/entries')).toEqual([]);
    const details = card.getByText('المسجّلون وأسماؤهم (2)').closest('details') as HTMLDetailsElement;
    details.open = true;
    fireEvent(details, new Event('toggle'));
    const table = within(await card.findByRole('table', { name: 'المسجّلون في قرعة الخميس' }));
    const rows = table.getAllByRole('row');
    expect(rows).toHaveLength(3);
    expect(within(rows[1] as HTMLElement).getByText('اليوم 10:00 ص')).toBeTruthy();
    expect(rows[1]?.textContent).toContain('10.9.1.3 · أندرويد');
    expect(rows[2]?.textContent).toContain('فاز');
    expect(rows[2]?.textContent).toContain('10.9.2.3 · آيفون');
    fireEvent.click(within(rows[1] as HTMLElement).getByRole('button', { name: 'أخفِ الاسم' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/raffle-entries/1')[0]?.body).toEqual({ hidden: true }));
    expect(await table.findByRole('button', { name: 'أظهر الاسم' })).toBeTruthy();
    expect(sent('GET', '/api/admin/cards/raffle-rounds/1/entries').length).toBeGreaterThan(1);
  });

  it('a daily raffle\'s round names its day; the state of every kind stands in its own group', async () => {
    const f = daily(3);
    data = {
      ...empty(),
      raffles: [f],
      rounds: [round(5, { raffleId: 3, title: 'قرعة اليوم', state: 'soon', day: '2026-12-17' }), round(4, { raffleId: 3, title: 'قرعة اليوم', state: 'drawn', day: '2026-12-15', entrants: 2, eligible: 0, excluded: 2, closedAt: at(15, '21:00'), winnersUntil: at(16, '21:00') })],
    };
    await open();
    expect(screen.getAllByRole('region').map((s) => s.getAttribute('aria-label')).filter(Boolean)).toEqual(['القرعات اليومية', 'لم يبدأ تسجيلها', 'انتهت']);
    expect(within(await article('قرعة اليوم، 17 ديسمبر')).getByText('جولة 17 ديسمبر')).toBeTruthy();
    expect(within(await article('قرعة اليوم، 15 ديسمبر')).getByText('لم يفز أحد: كل المسجّلين مستثنون بالتكرار.')).toBeTruthy();
  });
});

describe('the winners\' log and "where is this card"', () => {
  it('«القرعة» among the ways; a raffle\'s card names it, and its own card is said to be a raffle\'s; a card held for one says so', async () => {
    wins = [
      { id: 2, code: 'R-01', pool: null, method: 'raffle', roundId: null, match: null, raffle: 'قرعة العيد', ip: '10.9.2.3', device: 'android', deviceTag: null, wonAt: S },
      { id: 1, code: 'K-01', pool: { id: 1, name: 'عادي 200' }, method: 'raffle', roundId: null, match: null, raffle: 'قرعة الخميس', ip: '10.9.1.3', device: 'ios', deviceTag: 'device', wonAt: S - 60 },
    ];
    await open('/admin/cards?tab=wins');
    const filter = await screen.findByLabelText('الطريقة');
    expect(within(filter).getAllByRole('option').map((o) => o.textContent)).toEqual(['كل الطرق', 'ساعة الحظ', 'هدية المشاهدة', 'توقّع المباراة', 'القرعة']);
    const rows = within(await screen.findByRole('table')).getAllByRole('row');
    expect(rows[1]?.textContent).toContain('خاص بقرعة');
    expect(rows[1]?.textContent).toContain('القرعةقرعة العيد');
    expect(rows[2]?.textContent).toContain('عادي 200');
    expect(rows[2]?.textContent).toContain('القرعةقرعة الخميس');
    fireEvent.change(filter, { target: { value: 'raffle' } });
    await waitFor(() => expect(calls.some((c) => c.url.includes('/api/admin/cards/wins') && c.url.includes('method=raffle'))).toBe(true));
    type(screen.getByLabelText('رقم الكرت'), 'K-01');
    fireEvent.click(screen.getByRole('button', { name: 'ابحث' }));
    const found = within(await screen.findByLabelText('حالة الكرت'));
    expect(found.getByText('محجوز لقرعة')).toBeTruthy();
    expect(found.getByText('· قرعة الخميس')).toBeTruthy();
  });
});
