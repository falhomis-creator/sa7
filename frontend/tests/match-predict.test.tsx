// T129.5 — "توقّع واربح" in today's matches card (FR-1612; contract 3.12; decisions ق-11.17 to
// ق-11.23, from ق-11.47): the offer under an opened match, the sheet, the score or who wins, the
// answer, the line until the kickoff and after the result, the winner's card.
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import type { TodayMatch } from '../src/components/MatchesCard';
import { pickText, resultText, type SubRound } from '../src/components/MatchPredict';
import { clearDevice, readDevice } from '../src/device/store';
import { makeQueryClient } from '../src/lib/queryClient';
import type { HomeResponse } from '../src/lib/types';

vi.unmock('../src/components/MatchesCard');
vi.unmock('../src/components/MatchPredict');

const HOME = { announcements: [], matches: null, trending: null, suggestEnabled: false, tabs: [], rows: [] } as unknown as HomeResponse;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const m = (id: number, home: string, away: string): TodayMatch => ({ id, competition: 'دوري روشن', home, away, kickoff: '2026-12-07T18:00:00Z', kickoffLocal: '21:00', status: 'scheduled', score: null, channelId: null });
const round = (more: Partial<SubRound> = {}): SubRound => ({
  id: 4,
  matchId: 1,
  competition: 'دوري روشن',
  home: 'الهلال',
  away: 'النصر',
  kind: 'score',
  winners: 2,
  kickoff: '2026-12-07T18:00:00Z',
  locksInS: 3600,
  state: 'open',
  mine: null,
  result: null,
  verdict: null,
  card: null,
  ...more,
});

interface Call {
  method: string;
  url: string;
  body: Record<string, unknown> | undefined;
  device: string | null;
}
let calls: Call[];
let looked: () => Response;
let sent: (body: Record<string, unknown>) => Response;

beforeEach(() => {
  clearDevice();
  localStorage.clear();
  calls = [];
  looked = () => json({ status: 'active', rounds: [round()] });
  sent = (b) => json({ ok: true, created: true, round: round({ mine: { home: (b.home as number) ?? null, away: (b.away as number) ?? null, outcome: 'home', at: '2026-12-07T15:00:00Z' } }) }, 201);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url, 'http://x');
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      const h = new Headers(init?.headers);
      calls.push({ method: init?.method ?? 'GET', url: u.pathname, body, device: h.get('X-Sa7-Device') });
      if (u.pathname === '/api/home') return json(HOME);
      if (u.pathname === '/api/matches/today') return json({ hidden: false, updatedAt: '2026-12-07T14:00:00Z', stale: false, matches: [m(1, 'الهلال', 'النصر'), m(2, 'الأهلي', 'الاتحاد')] });
      if (u.pathname === '/api/cards/predict' && init?.method === 'POST') return sent(body ?? {});
      if (u.pathname === '/api/cards/predict') return looked();
      return json({});
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function openHome() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/'] })} />
    </QueryClientProvider>,
  );
}
const line = async (name: string) => within(await screen.findByRole('listitem', { name }));
const looks = () => calls.filter((c) => c.url === '/api/cards/predict' && c.method === 'GET');
const posts = () => calls.filter((c) => c.url === '/api/cards/predict' && c.method === 'POST');

describe('the words', () => {
  it('names with the numbers; who wins; a result', () => {
    const r = round();
    expect(pickText(r, { home: 2, away: 1, outcome: 'home' })).toBe('الهلال 2، النصر 1');
    expect(pickText({ ...r, kind: 'outcome' }, { home: null, away: null, outcome: 'away' })).toBe('فوز النصر');
    expect(pickText({ ...r, kind: 'outcome' }, { home: null, away: null, outcome: 'draw' })).toBe('تعادل');
    expect(resultText(r, { home: 0, away: 3 })).toBe('الهلال 0، النصر 3');
  });
});

describe('the offer', () => {
  it('under the opened match only, asked once with this phone\'s id in X-Sa7-Device', async () => {
    openHome();
    const hilal = await line('الهلال ضد النصر');
    expect(await hilal.findByRole('button', { name: 'توقّع واربح · كرتان' })).toBeTruthy();
    expect((await line('الأهلي ضد الاتحاد')).queryByRole('button', { name: /توقّع واربح/ })).toBeNull();
    expect(looks()).toHaveLength(1);
    expect(looks()[0]?.device).toBe(readDevice().id);
  });

  it('nothing while the owner has it off', async () => {
    looked = () => json({ status: 'hidden' });
    openHome();
    await line('الهلال ضد النصر');
    await waitFor(() => expect(looks()).toHaveLength(1));
    expect(screen.queryByRole('button', { name: /توقّع واربح/ })).toBeNull();
  });

  it('no match today: the card is not shown and the predictions are not asked', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const u = new URL(url, 'http://x');
        calls.push({ method: init?.method ?? 'GET', url: u.pathname, body: undefined, device: null });
        if (u.pathname === '/api/home') return json(HOME);
        if (u.pathname === '/api/matches/today') return json({ hidden: false, updatedAt: null, stale: false, matches: [] });
        return json({ status: 'active', rounds: [] });
      }),
    );
    openHome();
    await waitFor(() => expect(calls.some((c) => c.url === '/api/matches/today')).toBe(true));
    await new Promise((r) => setTimeout(r, 300));
    expect(looks()).toEqual([]);
  });

  it('a round whose match is gone from the card is not shown', async () => {
    looked = () => json({ status: 'active', rounds: [round({ matchId: null })] });
    openHome();
    await line('الهلال ضد النصر');
    await waitFor(() => expect(looks()).toHaveLength(1));
    expect(screen.queryByRole('button', { name: /توقّع واربح/ })).toBeNull();
  });
});

describe('the sheet', () => {
  it('the score: a minus and a plus for each team, 0 to 20; sent with the id and the round; the line shows it after', async () => {
    openHome();
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: 'توقّع واربح · كرتان' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'توقّع واربح' }));
    expect(sheet.getByText(/كرتان لأسبق التوقعات الصحيحة/)).toBeTruthy();
    const minus = sheet.getByRole('button', { name: 'أنقص أهداف الهلال' }) as HTMLButtonElement;
    expect(minus.disabled).toBe(true);
    fireEvent.click(sheet.getByRole('button', { name: 'زد أهداف الهلال' }));
    fireEvent.click(sheet.getByRole('button', { name: 'زد أهداف الهلال' }));
    fireEvent.click(sheet.getByRole('button', { name: 'زد أهداف النصر' }));
    expect(sheet.getByRole('status', { name: 'أهداف الهلال' }).textContent).toBe('2');
    expect(minus.disabled).toBe(false);
    // what the server answers after this send
    looked = () => json({ status: 'active', rounds: [round({ mine: { home: 2, away: 1, outcome: 'home', at: '2026-12-07T15:00:00Z' } })] });
    fireEvent.click(sheet.getByRole('button', { name: 'أرسل توقعي' }));
    expect((await sheet.findByRole('status', { name: '' })).textContent).toMatch(/^وصل توقعك: الهلال 2، النصر 1\./);
    expect(posts()[0]?.body).toEqual({ deviceId: readDevice().id, roundId: 4, home: 2, away: 1 });
    expect(posts()[0]?.device).toBeNull();
    // the card asked again once the prediction was sent; the line says it
    await waitFor(() => expect(looks().length).toBeGreaterThan(1));
    fireEvent.click(sheet.getByRole('button', { name: 'إغلاق' }));
    expect(await (await line('الهلال ضد النصر')).findByRole('button', { name: 'توقعك: الهلال 2، النصر 1. تعديل' })).toBeTruthy();
  });

  it('the plus stops at 20', async () => {
    looked = () => json({ status: 'active', rounds: [round({ mine: { home: 19, away: 0, outcome: 'home', at: '2026-12-07T15:00:00Z' } })] });
    openHome();
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: /\. تعديل$/ }));
    const sheet = within(await screen.findByRole('dialog'));
    const plus = sheet.getByRole('button', { name: 'زد أهداف الهلال' }) as HTMLButtonElement;
    fireEvent.click(plus);
    expect(plus.disabled).toBe(true);
    expect(sheet.getByRole('status', { name: 'أهداف الهلال' }).textContent).toBe('20');
    expect(sheet.getByRole('button', { name: 'عدّل توقعي' })).toBeTruthy();
  });

  it('who wins: three choices, nothing sent until one is chosen', async () => {
    looked = () => json({ status: 'active', rounds: [round({ kind: 'outcome', winners: 1 })] });
    sent = () => json({ ok: true, created: true, round: round({ kind: 'outcome', mine: { home: null, away: null, outcome: 'draw', at: '2026-12-07T15:00:00Z' } }) }, 201);
    openHome();
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: 'توقّع واربح · كرت واحد' }));
    const sheet = within(await screen.findByRole('dialog'));
    expect(sheet.getByText(/كرت واحد لأسبق توقع صحيح/)).toBeTruthy();
    expect(sheet.getAllByRole('radio').map((r) => r.textContent)).toEqual(['فوز الهلال', 'تعادل', 'فوز النصر']);
    expect((sheet.getByRole('button', { name: 'أرسل توقعي' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(sheet.getByRole('radio', { name: 'تعادل' }));
    expect(sheet.getByRole('radio', { name: 'تعادل' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(sheet.getByRole('button', { name: 'أرسل توقعي' }));
    expect((await sheet.findByRole('status')).textContent).toMatch(/وصل توقعك: تعادل/);
    expect(posts()[0]?.body).toEqual({ deviceId: readDevice().id, roundId: 4, outcome: 'draw' });
  });

  it('refused: the reason, and no send button once locked; an error without an answer says why', async () => {
    sent = () => json({ ok: false, reason: 'locked', round: round({ state: 'waiting', locksInS: 0 }) });
    openHome();
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: /توقّع واربح/ }));
    let sheet = within(await screen.findByRole('dialog'));
    fireEvent.click(sheet.getByRole('button', { name: 'أرسل توقعي' }));
    expect((await sheet.findByRole('alert')).textContent).toBe('أُقفل التوقع: بدأت المباراة.');
    expect(sheet.queryByRole('button', { name: 'أرسل توقعي' })).toBeNull();
    fireEvent.click(sheet.getByRole('button', { name: 'إغلاق' }));

    sent = () => json({ error: { code: 'RATE_LIMITED', message: 'طلبات كثيرة، حاول بعد قليل.', details: null } }, 429);
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: /توقّع واربح|أُقفل/ }));
    sheet = within(await screen.findByRole('dialog'));
    fireEvent.click(sheet.getByRole('button', { name: 'أرسل توقعي' }));
    expect((await sheet.findByRole('alert')).textContent).toBe('طلبات كثيرة، حاول بعد قليل.');
    expect(sheet.getByRole('button', { name: 'أرسل توقعي' })).toBeTruthy();
  });

  it('a press outside the sheet does nothing (ق-11.97); its ✕ and Esc close it', async () => {
    openHome();
    const open = async () => {
      fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: /توقّع واربح/ }));
      return screen.findByRole('dialog', { name: 'توقّع واربح' });
    };
    const dialog = await open();
    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(screen.getByRole('dialog')).toBe(dialog);
    fireEvent.click(within(dialog).getByRole('button', { name: 'إغلاق النافذة' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await open();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('the line after the kickoff', () => {
  const after = (r: SubRound) => {
    looked = () => json({ status: 'active', rounds: [r] });
    openHome();
    return line('الهلال ضد النصر');
  };
  const mine = { home: 2, away: 1, outcome: 'home' as const, at: '2026-12-07T15:00:00Z' };

  it('waiting for the result: this phone\'s prediction, or that it is closed', async () => {
    expect(await (await after(round({ state: 'waiting', locksInS: 0, mine }))).findByText('توقعك: الهلال 2، النصر 1 · بانتظار النتيجة')).toBeTruthy();
  });
  it('closed without a prediction', async () => {
    expect(await (await after(round({ state: 'waiting', locksInS: 0 }))).findByText('أُقفل التوقع لهذه المباراة.')).toBeTruthy();
  });
  it('right but late; not right; cancelled', async () => {
    expect(await (await after(round({ state: 'settled', locksInS: 0, mine, result: { home: 2, away: 1 }, verdict: 'right' }))).findByText('أصبت التوقع، لكن سبقك غيرك إلى الكروت.')).toBeTruthy();
  });
  it('not right', async () => {
    expect(await (await after(round({ state: 'settled', locksInS: 0, mine, result: { home: 0, away: 0 }, verdict: 'wrong' }))).findByText('لم يصب توقعك هذه المرة.')).toBeTruthy();
  });
  it('cancelled, for one who predicted; nothing for the others', async () => {
    expect(await (await after(round({ state: 'cancelled', locksInS: 0, mine }))).findByText('أُلغي التوقع لهذه المباراة.')).toBeTruthy();
  });
  it('a cancelled round of someone who did not predict: nothing', async () => {
    const l = await after(round({ state: 'cancelled', locksInS: 0 }));
    await waitFor(() => expect(looks()).toHaveLength(1));
    expect(l.queryByLabelText('توقّع واربح')).toBeNull();
  });
  it('a settled round of someone who did not predict: nothing', async () => {
    const l = await after(round({ state: 'settled', locksInS: 0, result: { home: 1, away: 0 } }));
    await waitFor(() => expect(looks()).toHaveLength(1));
    expect(l.queryByLabelText('توقّع واربح')).toBeNull();
  });
  it('won by another phone of this line: said, without its number', async () => {
    expect(await (await after(round({ state: 'settled', locksInS: 0, mine, result: { home: 2, away: 1 }, verdict: 'won', card: null }))).findByText('أصاب توقع هذا الخط، وصُرف كرته لجهازه.')).toBeTruthy();
  });

  it('won: the card in the sheet, with the result and "نسخ الكرت"', async () => {
    const l = await after(round({ state: 'settled', locksInS: 0, mine, result: { home: 2, away: 1 }, verdict: 'won', card: { id: 12, code: '48217731', wonAt: '2026-12-07T20:10:00Z' } }));
    fireEvent.click(await l.findByRole('button', { name: 'مبروك! أصبت التوقع: اعرض كرتك' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'مبروك! أصبت التوقع' }));
    expect(sheet.getByText('النتيجة: الهلال 2، النصر 1.')).toBeTruthy();
    expect(sheet.getByText('48217731').getAttribute('dir')).toBe('ltr');
    expect(sheet.getByRole('button', { name: 'نسخ الكرت' })).toBeTruthy();
    expect(sheet.queryByRole('button', { name: /أرسل|عدّل/ })).toBeNull();
    // shown here: seen, so no congratulations panel for it later (T129.6)
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/cards/seen').map((c) => c.body)).toEqual([{ deviceId: readDevice().id, ids: [12] }]));
  });
});

describe('the kickoff', () => {
  it('a round already closed does not make the card ask again', async () => {
    looked = () => json({ status: 'active', rounds: [round({ state: 'waiting', locksInS: 0 }), round({ id: 5, matchId: 2, locksInS: 900 })] });
    openHome();
    await waitFor(() => expect(looks()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 2500));
    expect(looks()).toHaveLength(1);
  });

  it('the card asks again a second after the next round closes (the server\'s seconds)', async () => {
    looked = () => json({ status: 'active', rounds: [round({ locksInS: 1 }), round({ id: 5, matchId: 2, locksInS: 900 })] });
    openHome();
    await waitFor(() => expect(looks()).toHaveLength(1));
    looked = () => json({ status: 'active', rounds: [round({ state: 'waiting', locksInS: 0 }), round({ id: 5, matchId: 2, locksInS: 898 })] });
    await waitFor(() => expect(looks()).toHaveLength(2), { timeout: 3500 });
    expect(await (await line('الهلال ضد النصر')).findByText('أُقفل التوقع لهذه المباراة.')).toBeTruthy();
  });
});
