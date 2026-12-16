// T129.3 — "ساعة الحظ" on the home page (FR-1612; contract 3.12; decisions ق-11.34 to ق-11.39):
// the countdown on the server's clock, the button at zero, what is left, the card with its copy
// button, the reasons a draw gives nothing, and silence when there is nothing to show.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { IDLE_EVERY_MS, NEAR_EVERY_MS, refreshEvery, type LuckyState } from '../src/components/LuckyHour';
import { clearDevice, readDevice } from '../src/device/store';
import { clock12, countdown, whenText } from '../src/lib/cardTime';
import { makeQueryClient } from '../src/lib/queryClient';
import type { HomeResponse } from '../src/lib/types';

vi.unmock('../src/components/LuckyHour');
vi.unmock('../src/components/MatchesCard');

const HOME: HomeResponse = { announcements: [], matches: null, trending: null, suggestEnabled: false, tabs: [], rows: [] } as unknown as HomeResponse;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
// the server's time: 7 December, 20:00 in Yemen; the hour opens at 21:00
const SERVER = Date.parse('2026-12-07T17:00:00Z');
const OPEN = '2026-12-07T18:00:00Z';
const END = '2026-12-07T19:00:00Z';
const base = { now: '2026-12-07T17:00:00Z', startAt: OPEN, endAt: END, start: '21:00', count: 3, given: 0, remaining: 0, endedBy: null, previous: null, mine: null, againAt: null };
const waiting = (more: Record<string, unknown> = {}): LuckyState => ({ ...base, status: 'waiting', ...more }) as LuckyState;
const open = (more: Record<string, unknown> = {}): LuckyState => ({ ...base, status: 'open', now: '2026-12-07T18:00:30Z', given: 1, remaining: 2, ...more }) as LuckyState;

interface Call {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: unknown;
}
let calls: Call[];
let look: () => Response;
let drawn: () => Response;

beforeEach(() => {
  clearDevice();
  localStorage.clear();
  calls = [];
  look = () => json(waiting());
  drawn = () => json({ result: { ok: true, card: { code: '48217731', wonAt: '2026-12-07T18:00:31Z' } }, state: open({ given: 2, remaining: 1, mine: { code: '48217731', method: 'lucky', wonAt: '2026-12-07T18:00:31Z' }, againAt: '2026-12-14T18:00:31Z' }) }, 201);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url, 'http://x');
      calls.push({ method: init?.method ?? 'GET', url: u.pathname, headers: { ...(init?.headers as Record<string, string>) }, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
      if (u.pathname === '/api/home') return json(HOME);
      if (u.pathname === '/api/cards/lucky') return look();
      if (u.pathname === '/api/cards/lucky/draw') return drawn();
      if (u.pathname === '/api/matches/today') return json({ hidden: false, updatedAt: null, stale: false, matches: [{ id: 1, competition: 'دوري أبطال أوروبا', home: 'أ', away: 'ب', kickoff: OPEN, kickoffLocal: '21:00', status: 'scheduled', score: null, channelId: null }] });
      return json({});
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The phone's own clock: `skewMs` away from the server's. */
function phoneClock(skewMs: number) {
  vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
  vi.setSystemTime(SERVER + skewMs);
}
const tick = (ms: number) => act(() => vi.advanceTimersByTime(ms));
function openHome() {
  const router = createMemoryRouter(routes, { initialEntries: ['/'] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}
const card = () => screen.findByRole('region', { name: 'ساعة الحظ' });
const looks = () => calls.filter((c) => c.url === '/api/cards/lucky');

describe('helpers', () => {
  it('the countdown: hours when there are any, never below zero, a second started is a second', () => {
    expect([countdown(2 * 3600_000), countdown(3599_000), countdown(61_500), countdown(999), countdown(0), countdown(-5000), countdown(36 * 3600_000)]).toEqual(['02:00:00', '59:59', '01:02', '00:01', '00:00', '00:00', '36:00:00']);
  });

  it('when, on the Yemen clock and calendar: today, tomorrow, or the date', () => {
    expect([clock12('21:00'), clock12('00:05'), clock12('12:00')]).toEqual(['9:00 م', '12:05 ص', '12:00 م']);
    expect(whenText(OPEN, SERVER)).toBe('اليوم 9:00 م');
    expect(whenText('2026-12-08T18:00:00Z', SERVER)).toBe('غداً 9:00 م');
    // 23:00 UTC on the 7th is already the 8th in Yemen
    expect(whenText('2026-12-07T23:00:00Z', SERVER)).toBe('غداً 2:00 ص');
    expect(whenText('2026-12-14T18:00:31Z', SERVER)).toBe('14 ديسمبر 9:00 م');
  });

  it('asks every minute, every 5 seconds while open or two minutes from opening', () => {
    expect(refreshEvery(undefined)).toBe(IDLE_EVERY_MS);
    expect(refreshEvery({ state: { status: 'hidden', now: base.now }, offset: 0 })).toBe(IDLE_EVERY_MS);
    expect(refreshEvery({ state: open(), offset: 0 })).toBe(NEAR_EVERY_MS);
    expect(refreshEvery({ state: waiting(), offset: 0 }, Date.parse(OPEN) - 121_000)).toBe(IDLE_EVERY_MS);
    expect(refreshEvery({ state: waiting(), offset: 0 }, Date.parse(OPEN) - 120_000)).toBe(NEAR_EVERY_MS);
    // the phone 3 hours behind the server: the server's clock decides
    expect(refreshEvery({ state: waiting(), offset: 3 * 3600_000 }, Date.parse(OPEN) - 3 * 3600_000 - 60_000)).toBe(NEAR_EVERY_MS);
    expect(refreshEvery({ state: { ...open(), status: 'ended' } as LuckyState, offset: 0 })).toBe(IDLE_EVERY_MS);
  });
});

describe('on the home page', () => {
  it('nothing while hidden; the phone\'s id goes in the header, made once and kept', async () => {
    look = () => json({ status: 'hidden', now: base.now });
    openHome();
    await waitFor(() => expect(looks()).toHaveLength(1));
    await screen.findByRole('region', { name: 'مباريات اليوم' });
    // once the answer is in: still nothing, and the page around it stands
    await act(async () => {});
    expect(screen.queryByRole('region', { name: 'ساعة الحظ' })).toBeNull();
    expect(screen.getByRole('region', { name: 'مباريات اليوم' })).toBeTruthy();
    const id = looks()[0]?.headers['X-Sa7-Device'];
    expect(id).toMatch(/^[A-Za-z0-9_-]{22}$/);
    expect(readDevice().id).toBe(id);
  });

  it('nothing on an error or maintenance either', async () => {
    look = () => json({ error: { code: 'MAINTENANCE', message: 'الاستراحة متوقفة مؤقتاً للصيانة.', details: null } }, 503);
    openHome();
    await screen.findByRole('region', { name: 'مباريات اليوم' });
    await waitFor(() => expect(looks().length).toBeGreaterThan(0));
    expect(screen.queryByRole('region', { name: 'ساعة الحظ' })).toBeNull();
  });

  it('above today\'s matches', async () => {
    openHome();
    const lucky = await card();
    const matches = await screen.findByRole('region', { name: 'مباريات اليوم' });
    expect(lucky.compareDocumentPosition(matches) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});

describe('waiting', () => {
  it('counts down on the server\'s clock, even with the phone 3 hours off, second by second', async () => {
    phoneClock(-3 * 3600_000);
    openHome();
    const c = await card();
    expect(within(c).getByText('تبدأ اليوم 9:00 م، بعد')).toBeTruthy();
    expect(within(c).getByRole('timer').textContent).toBe('01:00:00');
    expect(within(c).getByRole('timer').getAttribute('dir')).toBe('ltr');
    expect(within(c).getByText('3 كروت كل يوم')).toBeTruthy();
    tick(1000);
    expect(within(c).getByRole('timer').textContent).toBe('59:59');
    tick(61_000);
    expect(within(c).getByRole('timer').textContent).toBe('58:58');
    expect(within(c).queryByRole('button', { name: 'اسحب كرتك الآن' })).toBeNull();
  });

  it('at zero: the button at once, even before the server says the hour is open', async () => {
    look = () => json(waiting({ now: '2026-12-07T17:59:58Z' }));
    phoneClock(Date.parse('2026-12-07T17:59:58Z') - SERVER);
    openHome();
    const c = await card();
    expect(within(c).queryByRole('button', { name: 'اسحب كرتك الآن' })).toBeNull();
    tick(2000);
    expect(within(c).getByRole('button', { name: 'اسحب كرتك الآن' })).toBeTruthy();
    expect(within(c).queryByRole('timer')).toBeNull();
  });

  it('at zero: the button, and the card asks at once whether the hour opened', async () => {
    look = () => json(waiting({ now: '2026-12-07T17:59:58Z' }));
    phoneClock(Date.parse('2026-12-07T17:59:58Z') - SERVER);
    openHome();
    const c = await card();
    expect(looks()).toHaveLength(1);
    look = () => json(open({ given: 0, remaining: 3 }));
    tick(2000);
    expect(await within(c).findByRole('button', { name: 'اسحب كرتك الآن' })).toBeTruthy();
    await waitFor(() => expect(looks()).toHaveLength(2));
    await within(c).findByText('بقي 3 من 3');
  });

  it('the hour that ran today: told, with tomorrow\'s', async () => {
    look = () => json(waiting({ startAt: '2026-12-08T18:00:00Z', endAt: '2026-12-08T19:00:00Z', now: '2026-12-07T19:30:00Z', previous: { startAt: OPEN, given: 3 } }));
    openHome();
    const c = await card();
    expect(within(c).getByText('انتهت ساعة اليوم، وصُرف فيها 3 كروت.')).toBeTruthy();
    expect(within(c).getByText('تبدأ غداً 9:00 م، بعد')).toBeTruthy();
  });
});

describe('open', () => {
  it('the button, what is left as a bar, and when the hour ends', async () => {
    look = () => json(open());
    // the phone two hours slow: the hour still ends in 59:30 on the server's clock
    phoneClock(30_000 + 3600_000 - 2 * 3600_000);
    openHome();
    const c = await card();
    expect(within(c).getByRole('button', { name: 'اسحب كرتك الآن' })).toBeTruthy();
    const bar = within(c).getByRole('progressbar', { name: 'الكروت المتبقية في هذه الساعة' });
    expect([bar.getAttribute('aria-valuenow'), bar.getAttribute('aria-valuemax')]).toEqual(['2', '3']);
    expect(within(c).getByText('بقي 2 من 3')).toBeTruthy();
    expect(within(c).getByText('59:30')).toBeTruthy();
  });

  it('a draw: the phone\'s id in the body; the card in large letters, left to right; copied in one press', async () => {
    look = () => json(open());
    const exec = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
    openHome();
    const c = await card();
    fireEvent.click(within(c).getByRole('button', { name: 'اسحب كرتك الآن' }));
    const code = await within(c).findByText('48217731');
    expect(code.getAttribute('dir')).toBe('ltr');
    const draw = calls.find((x) => x.url === '/api/cards/lucky/draw');
    expect(draw?.method).toBe('POST');
    expect(draw?.body).toEqual({ deviceId: readDevice().id });
    expect(within(c).queryByRole('button', { name: 'اسحب كرتك الآن' })).toBeNull();
    expect(within(c).getByText(/^كرتك المجاني من ساعة الحظ، اليوم 9:00 م\. أدخله في صفحة دخول الشبكة\.$/)).toBeTruthy();
    expect(within(c).getByText('يحق لك كرت جديد من 14 ديسمبر 9:00 م.')).toBeTruthy();
    fireEvent.click(within(c).getByRole('button', { name: 'نسخ الكرت' }));
    await within(c).findByRole('button', { name: 'نُسخ الكرت ✓' });
    expect(exec).toHaveBeenCalledWith('copy');
    // nothing else was asked: the draw brought the state with it
    expect(looks()).toHaveLength(1);
  });

  it('copy refused by the phone: how to copy by hand', async () => {
    look = () => json(open({ mine: { code: '48217731', method: 'lucky', wonAt: '2026-12-07T18:00:31Z' } }));
    Object.defineProperty(document, 'execCommand', { configurable: true, value: () => false });
    openHome();
    const c = await card();
    fireEvent.click(within(c).getByRole('button', { name: 'نسخ الكرت' }));
    await within(c).findByText('لم يُنسخ تلقائياً: اضغط على الرقم مطولاً وانسخه.');
  });

  it('beaten to it: "سبقك غيرك" and the hour sold out, with tomorrow\'s', async () => {
    look = () => json(open());
    drawn = () => json({ result: { ok: false, reason: 'quota', earlier: null, againAt: null }, state: { ...open({ given: 3, remaining: 0 }), status: 'ended', endedBy: 'sold_out' } });
    openHome();
    const c = await card();
    fireEvent.click(within(c).getByRole('button', { name: 'اسحب كرتك الآن' }));
    expect((await within(c).findByRole('status')).textContent).toBe('سبقك غيرك.');
    expect(within(c).getByText('نفدت كروت هذه الساعة. موعدنا غداً 9:00 م.')).toBeTruthy();
    // said first, above what the hour's state says
    expect(within(c).getByRole('status').compareDocumentPosition(within(c).getByText('نفدت كروت هذه الساعة. موعدنا غداً 9:00 م.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(c).queryByRole('button', { name: 'اسحب كرتك الآن' })).toBeNull();
  });

  it('the pool empty: "سبقك غيرك" too', async () => {
    look = () => json(open());
    drawn = () => json({ result: { ok: false, reason: 'empty', earlier: null, againAt: null }, state: { ...open({ remaining: 0 }), status: 'ended', endedBy: 'sold_out' } });
    openHome();
    const c = await card();
    fireEvent.click(within(c).getByRole('button', { name: 'اسحب كرتك الآن' }));
    expect((await within(c).findByRole('status')).textContent).toBe('سبقك غيرك.');
  });

  it('the day\'s cap reached: said once, by the hour\'s state', async () => {
    look = () => json(open());
    drawn = () => json({ result: { ok: false, reason: 'daily_cap', earlier: null, againAt: null }, state: { ...open({ remaining: 0 }), status: 'ended', endedBy: 'daily_cap' } });
    openHome();
    const c = await card();
    fireEvent.click(within(c).getByRole('button', { name: 'اسحب كرتك الآن' }));
    await within(c).findByText('انتهت كروت اليوم. موعدنا غداً 9:00 م.');
    expect(within(c).queryByRole('status')).toBeNull();
    expect(within(c).getAllByText(/انتهت كروت اليوم/)).toHaveLength(1);
  });

  it('a second early: "لحظات" and the card asks again', async () => {
    look = () => json(open());
    drawn = () => json({ result: { ok: false, reason: 'not_open', earlier: null, againAt: null }, state: open() });
    openHome();
    const c = await card();
    fireEvent.click(within(c).getByRole('button', { name: 'اسحب كرتك الآن' }));
    expect((await within(c).findByRole('status')).textContent).toBe('لحظات وتفتح الساعة، اسحب مرة أخرى.');
    await waitFor(() => expect(looks()).toHaveLength(2));
  });

  it('a card already theirs, from the treasure: shown instead of the button; the repeat comes back as their card', async () => {
    look = () => json(open());
    drawn = () => json({ result: { ok: false, reason: 'repeat', earlier: { code: 'T-77', method: 'treasure', wonAt: '2026-12-06T12:00:00Z' }, againAt: '2026-12-13T12:00:00Z' }, state: open({ mine: { code: 'T-77', method: 'treasure', wonAt: '2026-12-06T12:00:00Z' }, againAt: '2026-12-13T12:00:00Z' }) });
    openHome();
    const c = await card();
    fireEvent.click(within(c).getByRole('button', { name: 'اسحب كرتك الآن' }));
    await within(c).findByText('T-77');
    expect(within(c).getByText(/^كرتك المجاني من هدية المشاهدة/)).toBeTruthy();
    expect(within(c).queryByRole('status')).toBeNull();
    expect(within(c).queryByRole('button', { name: 'اسحب كرتك الآن' })).toBeNull();
  });

  it('T141.3 (ق-11.118): a card won in a raffle lately holds the lucky hour back the same way, and is named for the raffle', async () => {
    look = () => json(open({ mine: { code: 'R-55', method: 'raffle', wonAt: '2026-12-06T12:00:00Z' }, againAt: '2026-12-13T12:00:00Z' }));
    openHome();
    const c = await card();
    await within(c).findByText('R-55');
    expect(within(c).getByText(/^كرتك المجاني من القرعة،/)).toBeTruthy();
    expect(within(c).queryByRole('button', { name: 'اسحب كرتك الآن' })).toBeNull();
  });

  it('too many presses: the server\'s words under the button, which stays', async () => {
    look = () => json(open());
    drawn = () => json({ error: { code: 'RATE_LIMITED', message: 'طلبات كثيرة، حاول بعد قليل.', details: null } }, 429);
    openHome();
    const c = await card();
    fireEvent.click(within(c).getByRole('button', { name: 'اسحب كرتك الآن' }));
    expect((await within(c).findByRole('alert')).textContent).toBe('طلبات كثيرة، حاول بعد قليل.');
    expect(within(c).getByRole('button', { name: 'اسحب كرتك الآن' })).toBeTruthy();
  });
});

describe('a card already given', () => {
  it('to this address, not this phone: said without the number', async () => {
    look = () => json(waiting({ mine: { code: null, method: 'lucky', wonAt: '2026-12-06T18:00:10Z' }, againAt: '2026-12-13T18:00:10Z' }));
    openHome();
    const c = await card();
    expect(within(c).getByText('صُرف كرت لهذا الخط 6 ديسمبر 9:00 م.')).toBeTruthy();
    expect(within(c).queryByRole('button', { name: 'نسخ الكرت' })).toBeNull();
  });

  it('the repeat rule holds past the next hour: no countdown to an hour they cannot draw in', async () => {
    look = () => json(waiting({ mine: { code: 'L-1', method: 'lucky', wonAt: '2026-12-06T18:00:10Z' }, againAt: '2026-12-13T18:00:10Z' }));
    openHome();
    const c = await card();
    expect(within(c).getByText('L-1')).toBeTruthy();
    expect(within(c).queryByRole('timer')).toBeNull();
  });

  it('the repeat rule off: the card of the last hour, and the countdown to the next', async () => {
    look = () => json(waiting({ mine: { code: 'L-1', method: 'lucky', wonAt: '2026-12-06T18:00:10Z' }, againAt: null, previous: { startAt: '2026-12-07T05:00:00Z', given: 3 } }));
    phoneClock(0);
    openHome();
    const c = await card();
    expect(within(c).getByText('L-1')).toBeTruthy();
    expect(within(c).getByText('ساعة الحظ التالية اليوم 9:00 م، بعد')).toBeTruthy();
    // their own card says enough: not the hour that ran today too
    expect(within(c).queryByText(/انتهت ساعة اليوم/)).toBeNull();
    expect(within(c).getByRole('timer').textContent).toBe('01:00:00');
  });
});
