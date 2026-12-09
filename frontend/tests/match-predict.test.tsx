// T129.5 — "توقّع واربح" in today's matches card (FR-1612; contract 3.12; decisions ق-11.17 to
// ق-11.23, from ق-11.47): the offer under an opened match, the sheet, the score or who wins, the
// answer, the line until the kickoff and after the result, the winner's card. T131.3 (ق-11.88 to
// ق-11.95, ق-11.99): a match with its prizes; one prediction for both; never how cards are drawn.
// The tests of one prize build a match of one tier (`round`). T134 (ق-11.106 to ق-11.111): one path a
// match chosen by two buttons; «اسمك» asked and kept; the score's winners named on the home page.
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import type { TodayMatch } from '../src/components/MatchesCard';
import { pickText, resultText, type PickView, type SubMatch, type SubTier } from '../src/components/MatchPredict';
import { clearDevice, readDevice } from '../src/device/store';
import { makeQueryClient } from '../src/lib/queryClient';
import type { HomeResponse } from '../src/lib/types';

vi.unmock('../src/components/MatchesCard');
vi.unmock('../src/components/MatchPredict');

const HOME = { announcements: [], matches: null, trending: null, suggestEnabled: false, tabs: [], rows: [] } as unknown as HomeResponse;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const m = (id: number, home: string, away: string): TodayMatch => ({ id, competition: 'دوري روشن', home, away, kickoff: '2026-12-07T18:00:00Z', kickoffLocal: '21:00', status: 'scheduled', score: null, channelId: null });
type One = Omit<SubMatch, 'tiers'> & Pick<SubTier, 'kind' | 'winners' | 'verdict'> & { card: SubTier['cards'][number] | null; perWinner?: number; tiers?: SubTier[] };
/** A match of one prize (unless `tiers` is given): its kind, cards, verdict and card are the prize's. */
const round = (more: Partial<One> = {}): SubMatch => {
  const o: One = { id: 4, matchId: 1, competition: 'دوري روشن', home: 'الهلال', away: 'النصر', kind: 'score', winners: 2, kickoff: '2026-12-07T18:00:00Z', locksInS: 3600, state: 'open', note: null, mine: null, result: null, verdict: null, card: null, winnerNames: [], ...more };
  const { kind, winners, verdict, card, perWinner = 1, tiers, ...rest } = o;
  return { ...rest, tiers: tiers ?? [{ roundId: o.id, kind, winners, perWinner, state: o.state, verdict, cards: card ? [card] : [] }] };
};
const look = (...matches: SubMatch[]) => json({ status: 'active', note: null, matches });
/** This phone's prediction on a path (T134). */
const pick = (kind: 'score' | 'outcome', home: number | null, away: number | null, outcome: 'home' | 'draw' | 'away', name: string | null = 'سامي'): PickView => ({ kind, home, away, outcome, at: '2026-12-07T15:00:00Z', name });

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
  // the name given before, kept in this browser (T134); the tests of the name clear it
  localStorage.setItem('sa7.predictorName', 'سامي');
  calls = [];
  looked = () => look(round());
  sent = (b) => json({ ok: true, created: true, match: round({ mine: pick('score', (b.home as number) ?? null, (b.away as number) ?? null, 'home') }) }, 201);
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
const cleanupAll = () => cleanup();
const looks = () => calls.filter((c) => c.url === '/api/cards/predict' && c.method === 'GET');
const posts = () => calls.filter((c) => c.url === '/api/cards/predict' && c.method === 'POST');

describe('the words', () => {
  it('names with the numbers; who wins; a result', () => {
    const r = round();
    expect(pickText(r, { home: 2, away: 1, outcome: 'home' })).toBe('الهلال 2، النصر 1');
    expect(pickText(r, { home: null, away: null, outcome: 'away' })).toBe('فوز النصر');
    expect(pickText(r, { home: null, away: null, outcome: 'draw' })).toBe('تعادل');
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
        return look();
      }),
    );
    openHome();
    await waitFor(() => expect(calls.some((c) => c.url === '/api/matches/today')).toBe(true));
    await new Promise((r) => setTimeout(r, 300));
    expect(looks()).toEqual([]);
  });

  it('a round whose match is gone from the card is not shown', async () => {
    looked = () => look(round({ matchId: null }));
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
    // the prize and its cards; nothing of how they are drawn (ق-11.99)
    expect(sheet.getByRole('list', { name: 'الجوائز' }).textContent).toBe('🏆النتيجة بالضبط:كرتان');
    expect(sheet.queryByText(/أسبق|قرعة|وقت التعديل/)).toBeNull();
    // the score alone: asked, no path to choose, no winner's buttons
    expect(sheet.queryByRole('group', { name: 'اختر مساراً واحداً' })).toBeNull();
    expect(sheet.queryByRole('radio')).toBeNull();
    const minus = sheet.getByRole('button', { name: 'أنقص أهداف الهلال' }) as HTMLButtonElement;
    expect(minus.disabled).toBe(true);
    fireEvent.click(sheet.getByRole('button', { name: 'زد أهداف الهلال' }));
    fireEvent.click(sheet.getByRole('button', { name: 'زد أهداف الهلال' }));
    fireEvent.click(sheet.getByRole('button', { name: 'زد أهداف النصر' }));
    expect(sheet.getByRole('status', { name: 'أهداف الهلال' }).textContent).toBe('2');
    expect(minus.disabled).toBe(false);
    // what the server answers after this send
    looked = () => look(round({ mine: pick('score', 2, 1, 'home') }));
    fireEvent.click(sheet.getByRole('button', { name: 'أرسل توقعي' }));
    expect((await sheet.findByRole('status', { name: '' })).textContent).toMatch(/^وصل توقعك \(النتيجة بالضبط\): الهلال 2، النصر 1\./);
    expect(posts()[0]?.body).toEqual({ deviceId: readDevice().id, roundId: 4, home: 2, away: 1, name: 'سامي' });
    expect(posts()[0]?.device).toBeNull();
    // the card asked again once the prediction was sent; the line says it
    await waitFor(() => expect(looks().length).toBeGreaterThan(1));
    fireEvent.click(sheet.getByRole('button', { name: 'إغلاق' }));
    expect(await (await line('الهلال ضد النصر')).findByRole('button', { name: 'توقعك (النتيجة بالضبط): الهلال 2، النصر 1. تعديل' })).toBeTruthy();
  });

  it('the plus stops at 20', async () => {
    looked = () => look(round({ mine: pick('score', 19, 0, 'home') }));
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
    looked = () => look(round({ kind: 'outcome', winners: 1 }));
    sent = () => json({ ok: true, created: true, match: round({ kind: 'outcome', mine: pick('outcome', null, null, 'draw') }) }, 201);
    openHome();
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: 'توقّع واربح · كرت واحد' }));
    const sheet = within(await screen.findByRole('dialog'));
    expect(sheet.getByRole('list', { name: 'الجوائز' }).textContent).toBe('⚽الفائز أو التعادل:كرت واحد');
    // who wins alone: no score to add
    expect(sheet.queryByRole('button', { name: /أضف النتيجة/ })).toBeNull();
    expect(sheet.getAllByRole('radio').map((r) => r.textContent)).toEqual(['فوز الهلال', 'تعادل', 'فوز النصر']);
    expect((sheet.getByRole('button', { name: 'أرسل توقعي' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(sheet.getByRole('radio', { name: 'تعادل' }));
    expect(sheet.getByRole('radio', { name: 'تعادل' }).getAttribute('aria-checked')).toBe('true');
    fireEvent.click(sheet.getByRole('button', { name: 'أرسل توقعي' }));
    expect((await sheet.findByRole('status')).textContent).toMatch(/وصل توقعك \(الفائز أو التعادل\): تعادل/);
    // who wins: no name asked, none sent (the owner, 15:23)
    expect(posts()[0]?.body).toEqual({ deviceId: readDevice().id, roundId: 4, outcome: 'draw' });
  });

  it('refused: the reason, and no send button once locked; an error without an answer says why', async () => {
    sent = () => json({ ok: false, reason: 'locked', match: round({ state: 'waiting', locksInS: 0 }) });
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
  const after = (r: SubMatch) => {
    looked = () => look(r);
    openHome();
    return line('الهلال ضد النصر');
  };
  const mine = pick('score', 2, 1, 'home');

  it('waiting for the result: this phone\'s prediction, or that it is closed', async () => {
    expect(await (await after(round({ state: 'waiting', locksInS: 0, mine }))).findByText('توقعك (النتيجة بالضبط): الهلال 2، النصر 1 · بانتظار النتيجة')).toBeTruthy();
  });
  it('closed without a prediction', async () => {
    expect(await (await after(round({ state: 'waiting', locksInS: 0 }))).findByText('أُقفل التوقع لهذه المباراة.')).toBeTruthy();
  });
  it('right but late; not right; cancelled', async () => {
    expect(await (await after(round({ state: 'settled', locksInS: 0, mine, result: { home: 2, away: 1 }, verdict: 'right' }))).findByText('أصبت التوقع، لكن الكروت ذهبت لغيرك هذه المرة.')).toBeTruthy();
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
    cleanupAll();
    expect(await (await after(round({ state: 'settled', locksInS: 0, mine, result: { home: 2, away: 1 }, verdict: 'won', card: null, perWinner: 3 }))).findByText('أصاب توقع هذا الخط، وصُرفت كروته لجهازه.')).toBeTruthy();
  });

  it('won: the card in the sheet, with the result and "نسخ الكرت"', async () => {
    const l = await after(round({ state: 'settled', locksInS: 0, mine, result: { home: 2, away: 1 }, verdict: 'won', card: { id: 12, code: '48217731', wonAt: '2026-12-07T20:10:00Z' } }));
    fireEvent.click(await l.findByRole('button', { name: 'مبروك! أصبت النتيجة بالضبط: اعرض كرتك' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'مبروك! أصبت التوقع' }));
    expect(sheet.getByText('النتيجة: الهلال 2، النصر 1.')).toBeTruthy();
    expect(sheet.getByText('أصبت النتيجة بالضبط. كرتك المجاني: أدخله في صفحة دخول الشبكة.')).toBeTruthy();
    expect(sheet.getByText('48217731').getAttribute('dir')).toBe('ltr');
    expect(sheet.getByRole('button', { name: 'نسخ الكرت' })).toBeTruthy();
    expect(sheet.queryByRole('button', { name: /أرسل|عدّل/ })).toBeNull();
    // shown here: seen, so no congratulations panel for it later (T129.6)
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/cards/seen').map((c) => c.body)).toEqual([{ deviceId: readDevice().id, ids: [12] }]));
  });
});

describe('the cards each winner takes (T132, ق-11.100, ق-11.104)', () => {
  const mine = pick('score', 2, 1, 'home');
  it('the prize counts all its cards, and how many each winner takes past one; the offer all the match\'s cards', async () => {
    looked = () =>
      look(
        round({
          tiers: [
            { roundId: 4, kind: 'score', winners: 2, perWinner: 3, state: 'open', verdict: null, cards: [] },
            { roundId: 5, kind: 'outcome', winners: 5, perWinner: 1, state: 'open', verdict: null, cards: [] },
          ],
        }),
      );
    openHome();
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: 'توقّع واربح · 11 كرتاً' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'توقّع واربح' }));
    expect(sheet.getByRole('list', { name: 'الجوائز' }).textContent).toBe('🏆النتيجة بالضبط:6 كروت· 3 كروت لكل فائز⚽الفائز أو التعادل:5 كروت');
    cleanupAll();
    looked = () => look(round({ winners: 1, perWinner: 2 }));
    openHome();
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: 'توقّع واربح · كرتان' }));
    expect(within(await screen.findByRole('dialog')).getByRole('list', { name: 'الجوائز' }).textContent).toBe('🏆النتيجة بالضبط:كرتان· كرتان لكل فائز');
  });

  it('won: every card in the sheet, the first first, each with its copy button; all seen together', async () => {
    const cards = [12, 13, 14].map((id) => ({ id, code: `4821773${id}`, wonAt: '2026-12-07T20:10:00Z' }));
    looked = () =>
      look(round({ state: 'settled', locksInS: 0, mine, result: { home: 2, away: 1 }, tiers: [{ roundId: 4, kind: 'score', winners: 1, perWinner: 3, state: 'settled', verdict: 'won', cards }] }));
    openHome();
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: 'مبروك! أصبت النتيجة بالضبط: اعرض كروتك' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'مبروك! أصبت التوقع' }));
    expect(sheet.getByText('أصبت النتيجة بالضبط. لك 3 كروت مجانية: أدخل كل كرت منها في صفحة دخول الشبكة.')).toBeTruthy();
    expect(within(sheet.getByRole('list', { name: 'كروتك' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'الكرت 1 من 3482177312نسخ الكرت',
      'الكرت 2 من 3482177313نسخ الكرت',
      'الكرت 3 من 3482177314نسخ الكرت',
    ]);
    expect(sheet.getAllByRole('button', { name: 'نسخ الكرت' })).toHaveLength(3);
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/cards/seen').map((c) => c.body)).toEqual([{ deviceId: readDevice().id, ids: [12, 13, 14] }]));
  });
});

describe('the kickoff', () => {
  it('a round already closed does not make the card ask again', async () => {
    looked = () => look(round({ state: 'waiting', locksInS: 0 }), round({ id: 5, matchId: 2, locksInS: 900 }));
    openHome();
    await waitFor(() => expect(looks()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 2500));
    expect(looks()).toHaveLength(1);
  });

  it('the card asks again a second after the next round closes (the server\'s seconds)', async () => {
    looked = () => look(round({ locksInS: 1 }), round({ id: 5, matchId: 2, locksInS: 900 }));
    openHome();
    await waitFor(() => expect(looks()).toHaveLength(1));
    looked = () => look(round({ state: 'waiting', locksInS: 0 }), round({ id: 5, matchId: 2, locksInS: 898 }));
    await waitFor(() => expect(looks()).toHaveLength(2), { timeout: 3500 });
    expect(await (await line('الهلال ضد النصر')).findByText('أُقفل التوقع لهذه المباراة.')).toBeTruthy();
  });
});

describe('two prizes, one path (T134, ق-11.106)', () => {
  const both = (more: Partial<One> = {}) =>
    round({
      note: 'الجائزة الكبرى كرت 500\nوالفائز كرت 200',
      tiers: [
        { roundId: 4, kind: 'score', winners: 2, state: more.state ?? 'open', verdict: null, perWinner: 1, cards: [] },
        { roundId: 5, kind: 'outcome', winners: 10, state: more.state ?? 'open', verdict: null, perWinner: 1, cards: [] },
      ],
      ...more,
    });
  const openSheet = async () => {
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: /توقّع واربح|تعديل$/ }));
    return within(await screen.findByRole('dialog'));
  };
  const pressed = (sheet: ReturnType<typeof within>) =>
    within(sheet.getByRole('group', { name: 'اختر مساراً واحداً' }))
      .getAllByRole('button')
      .filter((b: HTMLElement) => b.getAttribute('aria-pressed') === 'true')
      .map((b: HTMLElement) => b.textContent);
  const send = (sheet: ReturnType<typeof within>) => sheet.getByRole('button', { name: /أرسل توقعي|عدّل توقعي/ }) as HTMLButtonElement;

  it('the offer counts both prizes; two buttons choose one path; nothing to fill or send before the choice', async () => {
    looked = () => look(both());
    openHome();
    expect(await (await line('الهلال ضد النصر')).findByRole('button', { name: 'توقّع واربح · 12 كرتاً' })).toBeTruthy();
    const sheet = await openSheet();
    expect(sheet.getByRole('list', { name: 'الجوائز' }).textContent).toBe('🏆النتيجة بالضبط:كرتان⚽الفائز أو التعادل:10 كروت');
    expect(sheet.getByText(/الجائزة الكبرى كرت 500/).textContent).toBe('الجائزة الكبرى كرت 500\nوالفائز كرت 200');
    expect(sheet.queryByText(/أسبق|قرعة|وقت التعديل/)).toBeNull();
    const paths = within(sheet.getByRole('group', { name: 'اختر مساراً واحداً' })).getAllByRole('button');
    expect(paths.map((b) => b.textContent)).toEqual(['🏆 النتيجة بالضبطالجائزة الكبرى: اكتب الأهداف', '⚽ الفائز أو التعادلاختر الفائز أو التعادل']);
    expect(pressed(sheet)).toEqual([]);
    expect(sheet.queryByRole('radio')).toBeNull();
    expect(sheet.queryByRole('group', { name: 'النتيجة بالضبط' })).toBeNull();
    expect(send(sheet).disabled).toBe(true);
  });

  it('the score\'s path: the goals alone, no winner\'s buttons; sent as the score alone', async () => {
    looked = () => look(both());
    openHome();
    const sheet = await openSheet();
    fireEvent.click(sheet.getByRole('button', { name: /^النتيجة بالضبط/ }));
    expect(pressed(sheet)).toEqual(['🏆 النتيجة بالضبطالجائزة الكبرى: اكتب الأهداف']);
    expect(sheet.queryByRole('radio')).toBeNull();
    const score = within(sheet.getByRole('group', { name: 'النتيجة بالضبط' }));
    fireEvent.click(score.getByRole('button', { name: 'زد أهداف النصر' }));
    expect(send(sheet).disabled).toBe(false);
    fireEvent.click(send(sheet));
    await waitFor(() => expect(posts()[0]?.body).toEqual({ deviceId: readDevice().id, roundId: 4, home: 0, away: 1, name: 'سامي' }));
  });

  it('who wins\' path: the three choices alone, no goals; sent as the winner alone', async () => {
    looked = () => look(both());
    sent = () => json({ ok: true, created: true, match: both({ mine: pick('outcome', null, null, 'away') }) }, 201);
    openHome();
    const sheet = await openSheet();
    fireEvent.click(sheet.getByRole('button', { name: /^الفائز أو التعادل/ }));
    expect(sheet.queryByRole('group', { name: 'النتيجة بالضبط' })).toBeNull();
    expect(sheet.getAllByRole('radio').map((r) => r.textContent)).toEqual(['فوز الهلال', 'تعادل', 'فوز النصر']);
    // no name on this path
    expect(sheet.queryByRole('textbox', { name: 'اسمك' })).toBeNull();
    expect(send(sheet).disabled).toBe(true);
    fireEvent.click(sheet.getByRole('radio', { name: 'فوز النصر' }));
    fireEvent.click(send(sheet));
    expect((await sheet.findByRole('status')).textContent).toBe('وصل توقعك (الفائز أو التعادل): فوز النصر. يُقفل التوقع عند صافرة البداية.');
    expect(posts()[0]?.body).toEqual({ deviceId: readDevice().id, roundId: 4, outcome: 'away' });
  });

  it('a prediction made: its path chosen, its pick back; switching is said and sends the other path alone', async () => {
    looked = () => look(both({ mine: pick('score', 3, 1, 'home') }));
    openHome();
    expect(await (await line('الهلال ضد النصر')).findByRole('button', { name: 'توقعك (النتيجة بالضبط): الهلال 3، النصر 1. تعديل' })).toBeTruthy();
    let sheet = await openSheet();
    expect(pressed(sheet)).toEqual(['🏆 النتيجة بالضبطالجائزة الكبرى: اكتب الأهداف']);
    expect(within(sheet.getByRole('group', { name: 'النتيجة بالضبط' })).getByRole('status', { name: 'أهداف الهلال' }).textContent).toBe('3');
    expect(sheet.queryByText(/يحل هذا محل/)).toBeNull();
    fireEvent.click(sheet.getByRole('button', { name: /^الفائز أو التعادل/ }));
    expect(sheet.getByText('يحل هذا محل توقعك في «النتيجة بالضبط».')).toBeTruthy();
    // a winner is chosen afresh: the score's winner is not carried over
    expect(sheet.getAllByRole('radio').filter((r) => r.getAttribute('aria-checked') === 'true')).toEqual([]);
    fireEvent.click(sheet.getByRole('radio', { name: 'تعادل' }));
    fireEvent.click(send(sheet));
    await waitFor(() => expect(posts()[0]?.body).toEqual({ deviceId: readDevice().id, roundId: 4, outcome: 'draw' }));
    fireEvent.click(sheet.getByRole('button', { name: 'إغلاق' }));
    // back to the score: its numbers as they were
    sheet = await openSheet();
    fireEvent.click(sheet.getByRole('button', { name: /^الفائز أو التعادل/ }));
    fireEvent.click(sheet.getByRole('button', { name: /^النتيجة بالضبط/ }));
    expect(within(sheet.getByRole('group', { name: 'النتيجة بالضبط' })).getByRole('status', { name: 'أهداف النصر' }).textContent).toBe('1');
  });

  it('the score\'s card: said as the exact score; who wins as the winner; right without a card, neutrally', async () => {
    const card = { id: 12, code: '48217731', wonAt: '2026-12-07T20:10:00Z' };
    const settled = (score: SubTier['verdict'], winner: SubTier['verdict'], withCard: 'score' | 'outcome' | null, mine: PickView) =>
      both({
        state: 'settled',
        locksInS: 0,
        result: { home: 2, away: 1 },
        mine,
        tiers: [
          { roundId: 4, kind: 'score', winners: 2, state: 'settled', verdict: score, perWinner: 1, cards: withCard === 'score' ? [card] : [] },
          { roundId: 5, kind: 'outcome', winners: 10, state: 'settled', verdict: winner, perWinner: 1, cards: withCard === 'outcome' ? [card] : [] },
        ],
      });
    looked = () => look(settled('won', null, 'score', pick('score', 2, 1, 'home')));
    openHome();
    expect(await (await line('الهلال ضد النصر')).findByRole('button', { name: 'مبروك! أصبت النتيجة بالضبط: اعرض كرتك' })).toBeTruthy();
    cleanupAll();
    looked = () => look(settled(null, 'won', 'outcome', pick('outcome', null, null, 'home')));
    openHome();
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: 'مبروك! أصبت الفائز: اعرض كرتك' }));
    expect(within(await screen.findByRole('dialog')).getByText('أصبت الفائز. كرتك المجاني: أدخله في صفحة دخول الشبكة.')).toBeTruthy();
    cleanupAll();
    looked = () => look(settled('right', null, null, pick('score', 2, 1, 'home')));
    openHome();
    expect(await (await line('الهلال ضد النصر')).findByText('أصبت التوقع، لكن الكروت ذهبت لغيرك هذه المرة.')).toBeTruthy();
    cleanupAll();
    // the winner right by a wrong score: wrong on its path, nothing of who wins
    looked = () => look(settled('wrong', null, null, pick('score', 3, 1, 'home')));
    openHome();
    expect(await (await line('الهلال ضد النصر')).findByText('لم يصب توقعك هذه المرة.')).toBeTruthy();
  });
});

describe('«اسمك» (T134, ق-11.108)', () => {
  const field = (sheet: ReturnType<typeof within>) => sheet.getByRole('textbox', { name: 'اسمك' }) as HTMLInputElement;

  it('asked: empty the first time, nothing sent until it has 2 to 40 letters; cleaned when sent; kept for the next match', async () => {
    localStorage.clear();
    openHome();
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: 'توقّع واربح · كرتان' }));
    const sheet = within(await screen.findByRole('dialog'));
    expect(field(sheet).value).toBe('');
    // not said wrong before the subscriber left the box
    expect(field(sheet).getAttribute('aria-invalid')).toBe('false');
    expect(sheet.getByText('إن فزت بالنتيجة بالضبط يظهر اسمك في الرئيسية.')).toBeTruthy();
    const send = sheet.getByRole('button', { name: 'أرسل توقعي' }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    for (const bad of ['س', '   ع   ', 'ع'.repeat(41), '\u200Fس\u200F']) {
      fireEvent.change(field(sheet), { target: { value: bad } });
      fireEvent.blur(field(sheet));
      expect(send.disabled, bad).toBe(true);
      expect(sheet.getByText('اكتب اسمك: من 2 إلى 40 حرفاً.')).toBeTruthy();
      expect(field(sheet).getAttribute('aria-invalid')).toBe('true');
    }
    fireEvent.change(field(sheet), { target: { value: '  أبو   محمد ' } });
    expect(send.disabled).toBe(false);
    expect(field(sheet).getAttribute('aria-invalid')).toBe('false');
    fireEvent.click(send);
    await waitFor(() => expect(posts()[0]?.body).toEqual({ deviceId: readDevice().id, roundId: 4, home: 0, away: 0, name: 'أبو محمد' }));
    await waitFor(() => expect(localStorage.getItem('sa7.predictorName')).toBe('أبو محمد'));
  });

  it('filled from this browser, else from the prediction itself; a refused send keeps nothing', async () => {
    localStorage.setItem('sa7.predictorName', 'نور');
    openHome();
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: /توقّع واربح/ }));
    expect(field(within(await screen.findByRole('dialog'))).value).toBe('نور');
    cleanupAll();
    // this browser's name first, the latest the subscriber used; one not fit to send is passed over
    looked = () => look(round({ mine: pick('score', 1, 0, 'home', 'سالم') }));
    openHome();
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: /تعديل$/ }));
    expect(field(within(await screen.findByRole('dialog'))).value).toBe('نور');
    cleanupAll();
    localStorage.setItem('sa7.predictorName', 'س');
    openHome();
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: /تعديل$/ }));
    expect(field(within(await screen.findByRole('dialog'))).value).toBe('سالم');
    cleanupAll();
    localStorage.clear();
    looked = () => look(round({ mine: pick('score', 1, 0, 'home', 'سالم') }));
    sent = () => json({ error: { code: 'RATE_LIMITED', message: 'طلبات كثيرة، حاول بعد قليل.', details: null } }, 429);
    openHome();
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: /تعديل$/ }));
    const sheet = within(await screen.findByRole('dialog'));
    expect(field(sheet).value).toBe('سالم');
    fireEvent.change(field(sheet), { target: { value: 'سالم الجديد' } });
    fireEvent.click(sheet.getByRole('button', { name: 'عدّل توقعي' }));
    await sheet.findByRole('alert');
    expect(localStorage.getItem('sa7.predictorName')).toBeNull();
  });
});

describe('the name on the exact score\'s path alone (the owner, 15:23)', () => {
  it('none before a path; the score shows it, who wins hides it; who wins sends without one, even with none kept', async () => {
    localStorage.clear();
    looked = () =>
      look(
        round({
          tiers: [
            { roundId: 4, kind: 'score', winners: 1, perWinner: 1, state: 'open', verdict: null, cards: [] },
            { roundId: 5, kind: 'outcome', winners: 3, perWinner: 1, state: 'open', verdict: null, cards: [] },
          ],
        }),
      );
    openHome();
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: /توقّع واربح/ }));
    const sheet = within(await screen.findByRole('dialog'));
    expect(sheet.queryByRole('textbox', { name: 'اسمك' })).toBeNull();
    fireEvent.click(sheet.getByRole('button', { name: /^النتيجة بالضبط/ }));
    expect(sheet.getByRole('textbox', { name: 'اسمك' })).toBeTruthy();
    expect((sheet.getByRole('button', { name: 'أرسل توقعي' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(sheet.getByRole('button', { name: /^الفائز أو التعادل/ }));
    expect(sheet.queryByRole('textbox', { name: 'اسمك' })).toBeNull();
    expect(sheet.queryByText(/يظهر اسمك/)).toBeNull();
    fireEvent.click(sheet.getByRole('radio', { name: 'تعادل' }));
    const send = sheet.getByRole('button', { name: 'أرسل توقعي' }) as HTMLButtonElement;
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await waitFor(() => expect(posts()[0]?.body).toEqual({ deviceId: readDevice().id, roundId: 4, outcome: 'draw' }));
    // nothing kept: no name was given
    expect(localStorage.getItem('sa7.predictorName')).toBeNull();
  });

  it('a match of who wins alone: no name at all', async () => {
    localStorage.clear();
    looked = () => look(round({ kind: 'outcome', winners: 1 }));
    openHome();
    fireEvent.click(await (await line('الهلال ضد النصر')).findByRole('button', { name: /توقّع واربح/ }));
    const sheet = within(await screen.findByRole('dialog'));
    expect(sheet.queryByRole('textbox', { name: 'اسمك' })).toBeNull();
    fireEvent.click(sheet.getByRole('radio', { name: 'فوز الهلال' }));
    fireEvent.click(sheet.getByRole('button', { name: 'أرسل توقعي' }));
    await waitFor(() => expect(posts()[0]?.body).toEqual({ deviceId: readDevice().id, roundId: 4, outcome: 'home' }));
  });
});
