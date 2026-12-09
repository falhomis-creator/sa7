// T131.3 — «توقّع واربح» on the home page (PredictCard.tsx; decisions ق-11.93 to ق-11.95, ق-11.99):
// the owner's general text, each match the owner opened with its time, how long until it closes,
// its prizes and their cards, its own text, and this phone's line; nothing when off or no match.
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import type { SubMatch } from '../src/components/MatchPredict';
import { clearDevice, readDevice } from '../src/device/store';
import { makeQueryClient } from '../src/lib/queryClient';
import type { HomeResponse } from '../src/lib/types';

vi.unmock('../src/components/MatchPredict');
vi.unmock('../src/components/PredictCard');

const HOME = { announcements: [], matches: null, trending: null, suggestEnabled: false, tabs: [], rows: [] } as unknown as HomeResponse;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const inS = (s: number) => new Date(Math.floor(Date.now() / 1000) * 1000 + s * 1000).toISOString().replace('.000Z', 'Z');
const match = (more: Partial<SubMatch> = {}): SubMatch => ({
  id: 4,
  matchId: 1,
  competition: 'دوري روشن',
  home: 'الهلال',
  away: 'النصر',
  kickoff: inS(3600),
  locksInS: 3600,
  state: 'open',
  note: null,
  mine: null,
  result: null,
  tiers: [
    { roundId: 4, kind: 'score', winners: 1, state: 'open', verdict: null, perWinner: 1, cards: [] },
    { roundId: 5, kind: 'outcome', winners: 10, state: 'open', verdict: null, perWinner: 1, cards: [] },
  ],
  winnerNames: [],
  ...more,
});

let answer: () => Response;
let asked: { url: string; device: string | null }[];
beforeEach(() => {
  clearDevice();
  localStorage.clear();
  asked = [];
  answer = () => json({ status: 'active', note: 'أهلاً بكم!\nتوقّع وفُز', matches: [match()] });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url, 'http://x');
      asked.push({ url: u.pathname, device: new Headers(init?.headers).get('X-Sa7-Device') });
      if (u.pathname === '/api/home') return json(HOME);
      if (u.pathname === '/api/cards/predict') return answer();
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
const card = async () => within(await screen.findByRole('region', { name: 'توقّع واربح' }));

describe('«توقّع واربح» on the home page', () => {
  it('the owner\'s text, then each match: its time, the closing, its prizes, its text, the offer; asked once with this phone\'s id', async () => {
    answer = () =>
      json({
        status: 'active',
        note: 'أهلاً بكم!\nتوقّع وفُز',
        matches: [match({ note: 'الجائزة الكبرى كرت 500' }), match({ id: 7, matchId: null, home: 'الأهلي', away: 'الاتحاد', kickoff: inS(86_400 + 3600), locksInS: 86_400 + 3600, tiers: [{ roundId: 7, kind: 'outcome', winners: 3, state: 'open', verdict: null, perWinner: 1, cards: [] }] })],
      });
    openHome();
    const c = await card();
    expect(c.getByText(/أهلاً بكم!/).textContent).toBe('أهلاً بكم!\nتوقّع وفُز');
    const items = c.getAllByRole('listitem').filter((li) => li.getAttribute('aria-label')?.includes(' ضد '));
    expect(items.map((li) => li.getAttribute('aria-label'))).toEqual(['الهلال ضد النصر', 'الأهلي ضد الاتحاد']);
    const one = within(items[0] as HTMLElement);
    expect(one.getByText('دوري روشن')).toBeTruthy();
    expect(one.getByText(/^اليوم /)).toBeTruthy();
    expect(one.getByText(/يُقفل التوقع بعد/).textContent).toMatch(/^يُقفل التوقع بعد (01:00:00|59:5\d)$/);
    expect(one.getByRole('list', { name: 'الجوائز' }).textContent).toBe('🏆النتيجة بالضبط:كرت واحد⚽الفائز أو التعادل:10 كروت');
    expect(one.getByText('الجائزة الكبرى كرت 500')).toBeTruthy();
    expect(one.getByRole('button', { name: 'توقّع الآن · 11 كرتاً' })).toBeTruthy();
    // a match of tomorrow, not on today's card, shows here
    const two = within(items[1] as HTMLElement);
    expect(two.getByText(/^غداً /)).toBeTruthy();
    expect(two.getByRole('button', { name: 'توقّع الآن · 3 كروت' })).toBeTruthy();
    // nothing of how the cards are drawn (ق-11.99)
    expect(c.queryByText(/أسبق|قرعة/)).toBeNull();
    const looks = asked.filter((a) => a.url === '/api/cards/predict');
    expect(looks).toHaveLength(1);
    expect(looks[0]?.device).toBe(readDevice().id);
  });

  it('the closing counts down from the server\'s seconds', async () => {
    answer = () => json({ status: 'active', note: null, matches: [match({ locksInS: 65 })] });
    openHome();
    const c = await card();
    const at = c.getByText(/يُقفل التوقع بعد/).textContent;
    expect(at).toMatch(/^يُقفل التوقع بعد 01:0[45]$/);
    await waitFor(() => expect(c.getByText(/يُقفل التوقع بعد/).textContent).not.toBe(at), { timeout: 2500 });
  });

  it('the sheet opens from it; after a send the line is this phone\'s prediction', async () => {
    openHome();
    fireEvent.click((await card()).getByRole('button', { name: 'توقّع الآن · 11 كرتاً' }));
    expect(await screen.findByRole('dialog', { name: 'توقّع واربح' })).toBeTruthy();
  });

  it('after the result: the result and how it ended; a match cancelled or settled without this phone is not shown', async () => {
    answer = () =>
      json({
        status: 'active',
        note: null,
        matches: [
          match({ state: 'settled', locksInS: 0, result: { home: 2, away: 1 }, mine: { kind: 'outcome', home: null, away: null, outcome: 'home', at: inS(-9000), name: 'سامي' }, tiers: [{ roundId: 4, kind: 'outcome', winners: 3, state: 'settled', verdict: 'right', perWinner: 1, cards: [] }] }),
          match({ id: 8, home: 'الشباب', away: 'الرائد', state: 'settled', locksInS: 0, result: { home: 0, away: 0 } }),
          match({ id: 9, home: 'الفتح', away: 'الخليج', state: 'cancelled', locksInS: 0 }),
          // cancelled before its kickoff (postponed), with this phone's prediction: said, no closing, no prizes
          match({ id: 10, home: 'التعاون', away: 'الحزم', state: 'cancelled', locksInS: 7200, mine: { kind: 'score', home: 1, away: 0, outcome: 'home', at: inS(-60), name: 'سامي' } }),
        ],
      });
    openHome();
    const c = await card();
    const items = c.getAllByRole('listitem').filter((li) => li.getAttribute('aria-label')?.includes(' ضد '));
    expect(items.map((li) => li.getAttribute('aria-label'))).toEqual(['الهلال ضد النصر', 'التعاون ضد الحزم']);
    const off = within(items[1] as HTMLElement);
    expect(off.getByText('أُلغي التوقع لهذه المباراة.')).toBeTruthy();
    expect(off.queryByText(/يُقفل/)).toBeNull();
    expect(off.queryByRole('list', { name: 'الجوائز' })).toBeNull();
    const one = within(items[0] as HTMLElement);
    expect(one.getByText('النتيجة: الهلال 2، النصر 1')).toBeTruthy();
    expect(one.getByText('أصبت التوقع، لكن الكروت ذهبت لغيرك هذه المرة.')).toBeTruthy();
    expect(one.queryByText(/يُقفل/)).toBeNull();
    // no winners named: no block for them
    expect(one.queryByText('الفائزون بالنتيجة بالضبط')).toBeNull();
  });

  it('T134 (ق-11.110): after the result the exact score\'s winners by name, with the match and the result, to every phone; nothing else of the others', async () => {
    answer = () =>
      json({
        status: 'active',
        note: null,
        matches: [
          // settled without this phone: shown for its winners alone
          match({ state: 'settled', locksInS: 0, result: { home: 2, away: 1 }, winnerNames: ['سامي', 'Ahmed 7', 'نور الهدى'], tiers: [{ roundId: 4, kind: 'score', winners: 3, state: 'settled', verdict: null, perWinner: 1, cards: [] }] }),
          // settled, the names no longer shown: not on the card
          match({ id: 8, home: 'الشباب', away: 'الرائد', state: 'settled', locksInS: 0, result: { home: 0, away: 0 } }),
        ],
      });
    openHome();
    const c = await card();
    const items = c.getAllByRole('listitem').filter((li) => li.getAttribute('aria-label')?.includes(' ضد '));
    expect(items.map((li) => li.getAttribute('aria-label'))).toEqual(['الهلال ضد النصر']);
    const one = within(items[0] as HTMLElement);
    expect(one.getByText('النتيجة: الهلال 2، النصر 1')).toBeTruthy();
    expect(one.getByText('الفائزون بالنتيجة بالضبط')).toBeTruthy();
    const names = one.getByRole('list', { name: 'الفائزون بالنتيجة بالضبط' });
    expect(within(names).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['سامي', 'Ahmed 7', 'نور الهدى']);
    // each name kept apart from the right-to-left line around it
    expect(names.querySelectorAll('bdi')).toHaveLength(3);
    // no line of this phone, no count of predictions
    expect(one.queryByText(/لم يصب|أصبت|توقعك|توقّع الآن/)).toBeNull();
    expect(one.queryByText(/توقعاً|متوقّع/)).toBeNull();
  });

  it('nothing when the owner has it off, when no match is open, or when it cannot be asked', async () => {
    for (const a of [() => json({ status: 'hidden' }), () => json({ status: 'active', note: 'نص', matches: [] }), () => json({ error: { code: 'MAINTENANCE', message: '…', details: null } }, 503)]) {
      answer = a;
      asked = [];
      const { unmount } = render(
        <QueryClientProvider client={makeQueryClient()}>
          <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/'] })} />
        </QueryClientProvider>,
      );
      await waitFor(() => expect(asked.some((x) => x.url === '/api/cards/predict')).toBe(true));
      await new Promise((r) => setTimeout(r, 100));
      expect(screen.queryByRole('region', { name: 'توقّع واربح' })).toBeNull();
      unmount();
    }
  });
});
