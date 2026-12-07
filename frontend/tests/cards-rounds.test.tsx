// T129.5 — The owner's side of "توقّع المباراة واربح" (contract 6.11; decisions ق-11.17 to ق-11.22, from
// ق-11.47): its switch and line, opening a match from a pool or with its own cards, changing it before
// the kickoff, the result with how many win before the button, the winners, the cards left.
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { pickWords, predictProblemText, predictRule, type RoundAdmin, type RoundsList, type UpcomingMatch } from '../src/admin/CardRounds';
import type { CardSettings, Pool } from '../src/admin/Cards';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';

const S = Math.floor(Date.parse('2026-12-07T15:00:00Z') / 1000);
const iso = (s: number) => new Date(s * 1000).toISOString().replace('.000Z', 'Z');
const SETTINGS: CardSettings = { enabled: true, dailyCap: 0, repeatBlock: true, repeatDays: 7, repeatBy: 'either' };
const pool = (id: number, name: string, more: Partial<Pool> = {}): Pool => ({ id, name, sortOrder: id, archived: false, available: 0, reserved: 0, won: 0, createdAt: S, ...more });
const coming = (matchId: number, more: Partial<UpcomingMatch> = {}): UpcomingMatch => ({ matchId, competition: 'دوري روشن', home: 'الهلال', away: 'النصر', kickoff: iso(S + 3600), hidden: false, roundId: null, ...more });
const round = (id: number, more: Partial<RoundAdmin> = {}): RoundAdmin => ({
  id,
  matchId: id,
  competition: 'دوري روشن',
  home: 'الهلال',
  away: 'النصر',
  kickoff: iso(S + 3600),
  kind: 'score',
  pool: { id: 1, name: 'عادي 200' },
  winners: 3,
  state: 'open',
  predictions: 0,
  cards: { held: 3, given: 0, leftover: 0 },
  sourceResult: null,
  result: null,
  closedAt: null,
  closedBy: null,
  cancelReason: null,
  winnersList: [],
  createdAt: iso(S - 60),
  createdBy: 'fares',
  ...more,
});

interface Call {
  method: string;
  url: string;
  body: Record<string, unknown> | undefined;
}
let calls: Call[];
let list: RoundsList;
let predictOn: boolean;
let override: (c: Call) => Response | null;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const refuse = (status: number, code: string, message: string) => json({ error: { code, message, details: null } }, status);
const pools = [pool(1, 'عادي 200', { available: 40 }), pool(2, 'مميز 500', { available: 2 }), pool(3, 'قديمة', { archived: true, available: 9 })];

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
      predict: { enabled: predictOn, problem: predictOn ? null : 'off', open: list.rounds.filter((r) => r.state === 'open').length, waiting: list.rounds.filter((r) => r.state === 'waiting').length },
    });
  }
  if (path === '/api/admin/settings' && c.method === 'PUT') {
    predictOn = (b.changes as Record<string, unknown>)['cards.predict.enabled'] === true;
    return json({ applied: [], reloaded: false, values: {} });
  }
  if (path === '/api/admin/cards/rounds' && c.method === 'GET') return json(list);
  if (path === '/api/admin/cards/rounds' && c.method === 'POST') {
    if (!b.commit) return json({ committed: false, look: { lines: 4, fresh: 2, duplicates: { inFile: 1, existing: 1, samples: ['K-1'] }, invalid: { count: 0, samples: [] } }, round: null });
    const r = round(9, { matchId: b.matchId as number, kind: b.kind as RoundAdmin['kind'], winners: (b.winners as number) ?? 2, pool: b.poolId ? { id: 1, name: 'عادي 200' } : null });
    list = { rounds: [...list.rounds, r], upcoming: list.upcoming.map((m) => (m.matchId === b.matchId ? { ...m, roundId: 9 } : m)) };
    return json({ committed: true, look: { available: 40 }, round: r }, 201);
  }
  const preview = /^\/api\/admin\/cards\/rounds\/(\d+)\/preview$/.exec(path);
  if (preview) return json(b.home === 2 && b.away === 1 ? { right: 5, winners: 3, late: 1 } : { right: 1, winners: 1, late: 0 });
  const settle = /^\/api\/admin\/cards\/rounds\/(\d+)\/settle$/.exec(path);
  if (settle) {
    list = { ...list, rounds: list.rounds.map((r) => (r.id === Number(settle[1]) ? { ...r, state: 'settled', result: { home: b.home as number, away: b.away as number } } : r)) };
    return json({ round: list.rounds[0], given: 3, returned: 0, leftover: 0 });
  }
  const cancel = /^\/api\/admin\/cards\/rounds\/(\d+)\/cancel$/.exec(path);
  if (cancel) {
    list = { ...list, rounds: list.rounds.map((r) => (r.id === Number(cancel[1]) ? { ...r, state: 'cancelled', cancelReason: 'owner' } : r)) };
    return json(list.rounds[0]);
  }
  const cards = /^\/api\/admin\/cards\/rounds\/(\d+)\/cards$/.exec(path);
  if (cards) return json({ committed: b.commit === true, look: { lines: 2, fresh: 2, duplicates: { inFile: 0, existing: 0, samples: [] }, invalid: { count: 0, samples: [] } }, round: list.rounds[0] });
  if (/^\/api\/admin\/cards\/rounds\/(\d+)$/.test(path)) return json(list.rounds[0]);
  if (/^\/api\/admin\/cards\/rounds\/(\d+)\/leftover$/.test(path)) return json({ moved: 2, deleted: 0, round: list.rounds[0] });
  return refuse(404, 'NOT_FOUND', 'x');
}

beforeEach(() => {
  // the fixtures are of 7 December: «اليوم» is said of that day, whatever day the tests run on
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(Date.parse('2026-12-07T12:00:00Z'));
  calls = [];
  predictOn = false;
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

describe('the words', () => {
  it('why subscribers do not see it; the overview\'s line; a pick with the names', () => {
    expect(predictProblemText({ enabled: true, problem: 'system_off', open: 0, waiting: 0 })).toBe('الزر العام موقوف: لا يرى المشتركون التوقع حتى تشغّله من أعلى الصفحة.');
    expect(predictProblemText({ enabled: false, problem: 'off', open: 0, waiting: 0 })).toBe('توقّع المباراة موقوف: لا يراه المشتركون ولو فُتحت له مباريات.');
    expect(predictProblemText({ enabled: true, problem: null, open: 2, waiting: 0 })).toBeNull();
    expect(predictRule({ enabled: false, problem: 'off', open: 4, waiting: 1 })).toBe('توقّع المباراة: موقوف.');
    expect(predictRule({ enabled: true, problem: null, open: 0, waiting: 0 })).toBe('توقّع المباراة: لا مباراة مفتوحة للتوقع الآن.');
    expect(predictRule({ enabled: true, problem: null, open: 2, waiting: 1 })).toBe('توقّع المباراة: مفتوحة للتوقع 2، وتنتظر النتيجة 1.');
    expect(predictRule({ enabled: true, problem: null, open: 0, waiting: 2 })).toBe('توقّع المباراة: مفتوحة للتوقع 0، وتنتظر النتيجة 2.');
    const r = round(1);
    expect(pickWords(r, { home: 2, away: 0, outcome: 'home' })).toBe('الهلال 2، النصر 0');
    expect(pickWords({ ...r, kind: 'outcome' }, { home: null, away: null, outcome: 'away' })).toBe('فوز النصر');
    expect(pickWords({ ...r, kind: 'outcome' }, { home: null, away: null, outcome: 'draw' })).toBe('تعادل');
  });
});

describe('the switch in "طرق التوزيع"', () => {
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
    await waitFor(() => expect(within(card).getByRole('switch', { name: 'تشغيل توقّع المباراة' }).getAttribute('aria-checked')).toBe('false'));
    fireEvent.click(within(card).getByRole('button', { name: 'إلى التوقعات' }));
    expect(await screen.findByRole('heading', { name: 'افتح التوقع لمباراة' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('group', { name: 'أقسام الصفحة' })).getByRole('button', { name: 'نظرة عامة' }));
    // turned off again: the overview says so
    expect(await screen.findByText('توقّع المباراة: موقوف.')).toBeTruthy();
  });
});

describe('opening a match', () => {
  it('the coming matches not opened yet; from a pool: the archived not offered, the winners checked against its stock', async () => {
    list = { ...list, upcoming: [...list.upcoming, coming(3, { home: 'الشباب', away: 'الفتح', roundId: 7 })] };
    await open();
    const pick = screen.getByLabelText('المباراة');
    expect(within(pick).getAllByRole('option').map((o) => o.textContent)).toEqual(['اختر مباراة', 'الهلال ضد النصر · اليوم 7:00 م', 'الأهلي ضد الاتحاد · اليوم 7:00 م · مخفية من الكارت']);
    fireEvent.change(pick, { target: { value: '1' } });
    const form = await screen.findByRole('form', { name: 'فتح التوقع: الهلال ضد النصر' });
    expect(within(within(form).getByLabelText('الفئة')).getAllByRole('option').map((o) => o.textContent)).toEqual(['عادي 200 (40 متاح)', 'مميز 500 (2 متاح)']);
    expect((within(form).getByRole('radio', { name: 'النتيجة بالأرقام' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.change(within(form).getByLabelText('الفئة'), { target: { value: '2' } });
    expect(within(form).getByRole('alert').textContent).toBe('في «مميز 500» 2 كرت متاح فقط.');
    expect((within(form).getByRole('button', { name: 'فعّل التوقع' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText('عدد الفائزين'), { target: { value: '0' } });
    expect(within(form).getByText('عدد الفائزين صحيح من 1 إلى 10,000.')).toBeTruthy();
    fireEvent.change(within(form).getByLabelText('عدد الفائزين'), { target: { value: '2' } });
    fireEvent.click(within(form).getByRole('button', { name: 'فعّل التوقع' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/rounds')[0]?.body).toEqual({ matchId: 1, kind: 'score', poolId: 2, winners: 2, commit: true }));
    // the round is on the list, the match no longer offered
    expect(await article()).toBeTruthy();
    expect(within(screen.getByLabelText('المباراة')).getAllByRole('option').map((o) => o.textContent)).toEqual(['اختر مباراة', 'الأهلي ضد الاتحاد · اليوم 7:00 م · مخفية من الكارت']);
  });

  it('its own cards: pasted, looked at, then opened; the line ends as the backend reads them', async () => {
    await open();
    fireEvent.change(screen.getByLabelText('المباراة'), { target: { value: '1' } });
    const form = await screen.findByRole('form', { name: 'فتح التوقع: الهلال ضد النصر' });
    fireEvent.click(within(form).getByRole('radio', { name: 'كروت خاصة لهذه المباراة' }));
    fireEvent.click(within(form).getByRole('radio', { name: 'الفائز أو التعادل' }));
    expect((within(form).getByRole('button', { name: 'فعّل التوقع' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(within(form).getByLabelText(/الصق الكروت/), { target: { value: 'M-1\r\nM-2\r\nM-2\r\nK-1' } });
    fireEvent.click(within(form).getByRole('button', { name: 'افحص الكروت' }));
    const look = await within(form).findByRole('list', { name: 'فحص الكروت' });
    expect(within(look).getAllByRole('listitem').map((l) => l.textContent)).toEqual(['جديدة: 2 (عدد الفائزين)', 'مكررة: 2 (رُفع من قبل: K-1)']);
    expect(sent('POST', '/api/admin/cards/rounds')[0]?.body).toEqual({ matchId: 1, kind: 'outcome', cards: 'M-1\nM-2\nM-2\nK-1', commit: false });
    fireEvent.click(within(form).getByRole('button', { name: 'فعّل التوقع' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/rounds')[1]?.body).toEqual({ matchId: 1, kind: 'outcome', cards: 'M-1\nM-2\nM-2\nK-1', commit: true }));
    // a change of the text asks for a new look
    expect(await article()).toBeTruthy();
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
    list = { rounds: [], upcoming: [coming(1, { roundId: 3 })] };
    await open();
    expect(await screen.findByText(/لا مباراة قادمة في الأيام السبعة/)).toBeTruthy();
  });
});

describe('an open round', () => {
  it('the winners of a pool\'s round; the kind until the first prediction; cancelled in two steps', async () => {
    list = { ...list, rounds: [round(1, { predictions: 4 })] };
    await open();
    const a = within(await article());
    expect(a.getByText('النتيجة بالأرقام · 3 كروت من «عادي 200» · 4 توقعات')).toBeTruthy();
    expect((a.getByLabelText('نوع التوقع') as HTMLSelectElement).disabled).toBe(true);
    expect(a.getByText('لا يتغيّر النوع بعد أول توقع.')).toBeTruthy();
    expect((a.getByRole('button', { name: 'احفظ' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(a.getByLabelText('عدد الفائزين'), { target: { value: '5' } });
    fireEvent.click(a.getByRole('button', { name: 'احفظ' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/rounds/1')[0]?.body).toEqual({ winners: 5 }));
    fireEvent.click(a.getByRole('button', { name: 'ألغِ التوقع لهذه المباراة' }));
    const confirm = within(a.getByRole('group', { name: 'تأكيد إلغاء التوقع' }));
    expect(confirm.getByText('يُلغى التوقع وتعود الكروت المحجوزة إلى فئتها.')).toBeTruthy();
    expect(sent('POST', '/api/admin/cards/rounds/1/cancel')).toEqual([]);
    fireEvent.click(confirm.getByRole('button', { name: 'ألغِ التوقع' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/rounds/1/cancel')).toHaveLength(1));
    expect(await screen.findByText('ألغيتَ التوقع.')).toBeTruthy();
  });

  it('a round of its own cards: no winners box; more cards pasted, looked at, added; the kind while nobody predicted', async () => {
    list = { ...list, rounds: [round(1, { pool: null, winners: 2 })] };
    await open();
    const a = within(await article());
    expect(a.queryByLabelText('عدد الفائزين')).toBeNull();
    expect(a.getByText('النتيجة بالأرقام · كرتان خاصة بالمباراة · لا توقعات')).toBeTruthy();
    fireEvent.change(a.getByLabelText('نوع التوقع'), { target: { value: 'outcome' } });
    fireEvent.click(a.getByRole('button', { name: 'احفظ' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/rounds/1')[0]?.body).toEqual({ kind: 'outcome' }));
    fireEvent.change(a.getByLabelText(/كروت خاصة أخرى/), { target: { value: 'N-1\r\nN-2' } });
    expect((a.getByRole('button', { name: 'أضفها' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(a.getByRole('button', { name: 'افحص الكروت' }));
    await a.findByRole('list', { name: 'فحص الكروت' });
    fireEvent.click(a.getByRole('button', { name: 'أضفها' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/rounds/1/cards').map((c) => c.body)).toEqual([
      { cards: 'N-1\nN-2', commit: false },
      { cards: 'N-1\nN-2', commit: true },
    ]));
  });
});

describe('waiting for the result', () => {
  it('the source\'s result ready; how many win before the button; approved once', async () => {
    list = { ...list, rounds: [round(1, { state: 'waiting', predictions: 9, sourceResult: { home: 2, away: 1 } })] };
    await open();
    const form = within(await screen.findByRole('form', { name: 'نتيجة الهلال ضد النصر' }));
    expect(form.getByText(/النتيجة كما جاءت من المصدر/)).toBeTruthy();
    expect((form.getByLabelText('أهداف الهلال') as HTMLInputElement).value).toBe('2');
    expect((form.getByLabelText('أهداف النصر') as HTMLInputElement).value).toBe('1');
    expect((await form.findByRole('status', { name: 'من يفوز بهذه النتيجة' })).textContent).toBe('أصاب 5 توقعات، ويفوز 3 من 3. ولا يُحسب ما أُرسل بعد الصافرة من التوقعات الصحيحة: 1.');
    expect(sent('POST', '/api/admin/cards/rounds/1/preview')[0]?.body).toEqual({ home: 2, away: 1 });
    // another result: asked again, and the rest of the pool's cards go back
    fireEvent.change(form.getByLabelText('أهداف النصر'), { target: { value: '3' } });
    await waitFor(() => expect(form.getByRole('status', { name: 'من يفوز بهذه النتيجة' }).textContent).toBe('أصاب توقع واحد، ويفوز 1 من 3. يعود 2 إلى «عادي 200».'));
    // a wrong number: no answer, no button
    fireEvent.change(form.getByLabelText('أهداف النصر'), { target: { value: '100' } });
    await waitFor(() => expect((form.getByRole('button', { name: 'اعتمد النتيجة ووزّع الكروت' }) as HTMLButtonElement).disabled).toBe(true));
    fireEvent.change(form.getByLabelText('أهداف النصر'), { target: { value: '1' } });
    await waitFor(() => expect((form.getByRole('button', { name: 'اعتمد النتيجة ووزّع الكروت' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(form.getByRole('button', { name: 'اعتمد النتيجة ووزّع الكروت' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/rounds/1/settle').map((c) => c.body)).toEqual([{ home: 2, away: 1 }]));
    expect(await screen.findByText('النتيجة المعتمدة: الهلال 2، النصر 1.')).toBeTruthy();
  });

  it('no result from the source: the owner writes it', async () => {
    list = { ...list, rounds: [round(1, { state: 'waiting', pool: null })] };
    await open();
    const form = within(await screen.findByRole('form', { name: 'نتيجة الهلال ضد النصر' }));
    expect(form.getByText(/اكتب النتيجة النهائية/)).toBeTruthy();
    expect((form.getByLabelText('أهداف الهلال') as HTMLInputElement).value).toBe('');
    expect(sent('POST', '/api/admin/cards/rounds/1/preview')).toEqual([]);
    fireEvent.change(form.getByLabelText('أهداف الهلال'), { target: { value: '0' } });
    fireEvent.change(form.getByLabelText('أهداف النصر'), { target: { value: '0' } });
    expect((await form.findByRole('status', { name: 'من يفوز بهذه النتيجة' })).textContent).toBe('أصاب توقع واحد، ويفوز 1 من 3. ويبقى 2 من كروت المباراة لتنقلها أو تحذفها.');
  });
});

describe('closed', () => {
  it('settled: the result and the winners, each card with its copy button', async () => {
    list = {
      ...list,
      rounds: [
        round(1, {
          state: 'settled',
          result: { home: 2, away: 1 },
          cards: { held: 0, given: 2, leftover: 0 },
          winnersList: [
            { code: '48217731', ip: '10.9.2.3', device: 'android', pick: { home: 2, away: 1, outcome: 'home' }, predictedAt: iso(S - 600) },
            { code: '48217732', ip: '10.9.3.3', device: 'ios', pick: { home: 2, away: 1, outcome: 'home' }, predictedAt: iso(S - 500) },
          ],
        }),
      ],
    };
    await open();
    const a = within(await article());
    expect(a.getByText('النتيجة المعتمدة: الهلال 2، النصر 1.')).toBeTruthy();
    expect(a.getByText(/· صُرف 2$/)).toBeTruthy();
    const rows = within(a.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows.map((r) => within(r).getAllByRole('cell').map((c) => c.textContent))).toEqual([
      ['48217731نسخ', 'الهلال 2، النصر 1', '10.9.2.3 · أندرويد', 'اليوم 5:50 م'],
      ['48217732نسخ', 'الهلال 2، النصر 1', '10.9.3.3 · آيفون', 'اليوم 5:51 م'],
    ]);
    expect(a.getByText('48217731').getAttribute('dir')).toBe('ltr');
    expect(a.getByRole('button', { name: 'نسخ الكرت 48217731' })).toBeTruthy();
    // nothing of its own left: no box for it
    expect(a.queryByRole('button', { name: 'انقلها إلى الفئة' })).toBeNull();
  });

  it('nobody right: said; a match\'s own cards left: into a pool or deleted', async () => {
    list = { ...list, rounds: [round(1, { state: 'settled', pool: null, result: { home: 0, away: 0 }, cards: { held: 0, given: 0, leftover: 2 } })] };
    await open();
    const a = within(await article());
    expect(a.getByText('لم يصب أحد.')).toBeTruthy();
    expect(a.getByText('بقي كرتان من كروت هذه المباراة بلا فائز.')).toBeTruthy();
    expect(within(a.getByLabelText('الفئة')).getAllByRole('option').map((o) => o.textContent)).toEqual(['عادي 200', 'مميز 500']);
    fireEvent.change(a.getByLabelText('الفئة'), { target: { value: '2' } });
    fireEvent.click(a.getByRole('button', { name: 'انقلها إلى الفئة' }));
    fireEvent.click(a.getByRole('button', { name: 'احذفها' }));
    await waitFor(() => expect(sent('POST', '/api/admin/cards/rounds/1/leftover').map((c) => c.body)).toEqual([{ action: 'move', poolId: 2 }, { action: 'delete' }]));
  });

  it('cancelled by the match: why', async () => {
    list = { ...list, rounds: [round(1, { state: 'cancelled', cancelReason: 'postponed' }), round(2, { state: 'cancelled', cancelReason: 'cancelled', home: 'الأهلي', away: 'الاتحاد' })] };
    await open();
    expect(within(await article()).getByText('أُجّلت المباراة، فأُلغي التوقع وحده.')).toBeTruthy();
    expect(within(await article('الأهلي ضد الاتحاد')).getByText('أُلغيت المباراة، فأُلغي التوقع وحده.')).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'انتهت (2)' })).toBeTruthy();
  });
});
