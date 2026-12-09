// T129.4 — "هدية المشاهدة" for the subscriber (FR-1612; contract 3.12; decisions ق-11.42 to ق-11.46),
// for watchers only since T130.2 (FR-1613; ق-11.62 to ق-11.71, from ق-11.78): the seconds counted
// only while a video plays on the player of a film, an episode or a video (T131.3, ق-11.98: not a
// live channel, not the audio bar), the roll when they reach the
// owner's number and the subscriber is off a player, the floating box and its end, opening it,
// every reason a box gives no card, the owner's text, a phone left out for downloading told once,
// nothing over a player and nothing at all while the treasure is hidden.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { isPlayer, isWatchPage, STRIP_MS, TICK_MAX_MS, TreasureBox, type OpenResult } from '../src/components/TreasureBox';
import { clearDevice, readDevice } from '../src/device/store';

const myId = () => readDevice().id;
import { makeQueryClient } from '../src/lib/queryClient';
import type * as AudioModule from '../src/player/AudioPlayer';
import type { HomeResponse } from '../src/lib/types';

vi.unmock('../src/components/TreasureBox');
// the audio bar's state, as the test sets it
const audio = vi.hoisted(() => ({ playing: false }));
vi.mock('../src/player/AudioPlayer', async (orig) => {
  const real = await orig<typeof AudioModule>();
  return { ...real, useAudioState: () => ({ ...real.useAudioState(), playing: audio.playing }) };
});

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const TICKET = `1765130520.${'a'.repeat(22)}.${'b'.repeat(43)}`;

interface Call {
  method: string;
  url: string;
  body: Record<string, unknown> | undefined;
  headers: Record<string, string>;
}
let calls: Call[];
let look: () => Response;
let rolled: () => Response;
let opened: () => Response;

beforeEach(() => {
  clearDevice();
  localStorage.clear();
  calls = [];
  audio.playing = false;
  document.querySelectorAll('video').forEach((v) => v.remove());
  look = () => json({ status: 'active', seconds: 10, note: 'شاهد واربح', excluded: null });
  rolled = () => json({ box: true, ticket: TICKET, expiresAt: '2026-12-07T18:02:00Z', expiresInS: 120 });
  opened = () => json({ result: { ok: true, card: { code: '48217731', wonAt: '2026-12-07T18:00:31Z' } } }, 201);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url, 'http://x');
      calls.push({ method: init?.method ?? 'GET', url: u.pathname, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined, headers: (init?.headers ?? {}) as Record<string, string> });
      if (u.pathname === '/api/cards/treasure') return look();
      if (u.pathname === '/api/cards/treasure/roll') return rolled();
      if (u.pathname === '/api/cards/treasure/open') return opened();
      if (u.pathname === '/api/home') return json({ announcements: [], matches: null, trending: null, suggestEnabled: false, tabs: [], rows: [] } as unknown as HomeResponse);
      return json({});
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const rolls = () => calls.filter((c) => c.url === '/api/cards/treasure/roll');
const box = () => screen.queryByRole('button', { name: 'صندوق هدية، اضغط لتفتحه' });

/** The box alone in a small frame, at `path`; `go` moves to another page the way a link does. */
function mount(path = '/', client = makeQueryClient()) {
  const Page = () => <p>page</p>;
  const router = createMemoryRouter(
    [
      {
        element: (
          <>
            <Outlet />
            <TreasureBox />
          </>
        ),
        children: ['/', '/tab/:id', '/section/:id', '/title/:id', '/search', '/live', '/browse', '/watch/:id', '/live/:id', '/me'].map((p) => ({ path: p, element: <Page /> })),
      },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return {
    go: async (to: string) => {
      await act(() => router.navigate(to));
      // what the page change started (a roll) is sent and answered
      await act(() => new Promise<void>((r) => setTimeout(r, 0)));
    },
  };
}
const looked = () => waitFor(() => expect(calls.some((c) => c.url === '/api/cards/treasure')).toBe(true));

/** A video in the page, playing (or paused, or ended). */
function video(state: 'playing' | 'paused' | 'ended' = 'playing'): HTMLVideoElement {
  const v = document.createElement('video');
  // an ended video is paused too (as browsers do)
  Object.defineProperty(v, 'paused', { get: () => state !== 'playing' });
  Object.defineProperty(v, 'ended', { get: () => state === 'ended' });
  document.body.appendChild(v);
  return v;
}
/** The clock for the count: the interval and Date (the step between two seconds). */
const fake = () => vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] });
/** What was started (a look, a roll) is answered: a real turn of the event loop (setTimeout is not faked). */
const flush = () => act(() => new Promise<void>((r) => setTimeout(r, 0)));
const seconds = async (n: number) => {
  act(() => vi.advanceTimersByTime(n * 1000));
  await flush();
};
/** Mounted on a player with the look read, the clock fake. */
async function onPlayer(path = '/watch/abc', client = makeQueryClient()) {
  fake();
  const m = mount(path, client);
  // the answer read and the counter running (waitFor would poll on the fake interval)
  for (let i = 0; i < 50 && client.getQueryState(['cards', 'treasure'])?.status !== 'success'; i++) await flush();
  await flush();
  expect(client.getQueryState(['cards', 'treasure'])?.status).toBe('success');
  return m;
}

describe('which pages are players', () => {
  it('the film\'s and the live channel\'s pages; not the lists', () => {
    for (const p of ['/watch/abc', '/live/7']) expect(isPlayer(p), p).toBe(true);
    for (const p of ['/live', '/title/abc', '/', '/tab/a', '/watching']) expect(isPlayer(p), p).toBe(false);
  });
});

describe('the count and the roll', () => {
  it('asked with this phone\'s id in X-Sa7-Device', async () => {
    mount('/');
    await looked();
    expect(calls.find((c) => c.url === '/api/cards/treasure')!.headers['X-Sa7-Device']).toBe(myId());
  });

  it('counts while a video plays; on the player no roll, leaving it rolls (the device id in the body), then from zero', async () => {
    rolled = () => json({ box: false });
    const { go } = await onPlayer();
    const v = video();
    await seconds(30);
    expect(rolls()).toHaveLength(0);
    v.remove();
    await go('/title/x');
    vi.useRealTimers(); // waitFor polls on the real clock
    await waitFor(() => expect(rolls()).toHaveLength(1));
    expect(rolls()[0]!.body).toEqual({ deviceId: myId() });
    expect(String(rolls()[0]!.body!.deviceId)).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it('the owner\'s seconds: one short, leaving asks nothing; back, one more second, leaving asks', async () => {
    rolled = () => json({ box: false });
    const { go } = await onPlayer('/watch/a');
    const v = video();
    await seconds(9);
    await go('/title/a');
    expect(rolls()).toHaveLength(0);
    await go('/watch/a');
    await seconds(1);
    v.remove();
    await go('/');
    expect(rolls()).toHaveLength(1);
    // counted from zero again
    await go('/watch/b');
    video();
    await seconds(9);
    await go('/title/b');
    expect(rolls()).toHaveLength(1);
  });

  it('browsing, a paused or an ended video count nothing', async () => {
    const { go } = await onPlayer('/tab/a');
    for (const p of ['/tab/b', '/title/c', '/search', '/live', '/browse', '/section/1']) await go(p);
    await seconds(600);
    video('paused');
    video('ended');
    await go('/watch/abc');
    await seconds(600);
    await go('/');
    await seconds(5);
    expect(rolls()).toHaveLength(0);
  });

  it('T131.3 (ق-11.98): a live channel and the audio bar count nothing; a film does', async () => {
    rolled = () => json({ box: false });
    const { go } = await onPlayer('/live/3');
    // a live channel playing ten minutes
    const v = video();
    await seconds(600);
    v.remove();
    await go('/live');
    expect(rolls()).toHaveLength(0);
    // the audio bar playing ten minutes, browsing and on a film's page with nothing playing in it
    audio.playing = true;
    await go('/tab/a');
    await seconds(300);
    await go('/watch/abc');
    await seconds(300);
    await go('/');
    expect(rolls()).toHaveLength(0);
    audio.playing = false;
    // a film: the owner's seconds, then leaving asks
    await go('/watch/abc');
    video();
    await seconds(10);
    document.querySelectorAll('video').forEach((x) => x.remove());
    await go('/');
    expect(rolls()).toHaveLength(1);
  });

  it('only the player of a film, an episode or a video is watching', () => {
    for (const p of ['/watch/abc', '/watch/42']) expect(isWatchPage(p), p).toBe(true);
    for (const p of ['/live/7', '/live', '/watch', '/title/abc', '/', '/watching']) expect(isWatchPage(p), p).toBe(false);
  });

  it('a phone asleep a long while counts a minute of it at most', async () => {
    look = () => json({ status: 'active', seconds: 120, note: null, excluded: null });
    rolled = () => json({ box: false });
    const { go } = await onPlayer();
    video();
    // one tick ten minutes late: 60 seconds counted, not 600
    vi.setSystemTime(Date.now() + 600_000);
    await seconds(1);
    expect(TICK_MAX_MS).toBe(60_000);
    document.querySelectorAll('video').forEach((v) => v.remove());
    await go('/');
    expect(rolls()).toHaveLength(0);
    await go('/watch/abc');
    video();
    await seconds(60);
    await go('/');
    expect(rolls()).toHaveLength(1);
  });

  it('counts nothing and asks nothing while the treasure is hidden; turned on, it counts from zero', async () => {
    look = () => json({ status: 'hidden' });
    rolled = () => json({ box: false });
    const client = makeQueryClient();
    const { go } = await onPlayer('/watch/abc', client);
    const v = video();
    await seconds(600);
    await go('/');
    expect(rolls()).toHaveLength(0);
    // the owner turns it on: 10 seconds, from now
    look = () => json({ status: 'active', seconds: 10, note: null, excluded: null });
    await go('/watch/abc');
    await act(() => client.invalidateQueries({ queryKey: ['cards', 'treasure'] }));
    await flush();
    await seconds(9);
    await go('/');
    expect(rolls()).toHaveLength(0);
    await go('/watch/abc');
    await seconds(1);
    v.remove();
    await go('/');
    expect(rolls()).toHaveLength(1);
  });
});

describe('a phone left out for downloading', () => {
  const leftOut = (note: string | null = 'تجاوزت حد التحميل') => json({ status: 'active', seconds: 10, note: 'شاهد واربح', excluded: { until: '2026-12-09T12:00:00Z', untilInS: 7200, note } });

  it('asks no roll; where the box would come, the owner\'s message and when the treasure is back, once per leaving out', async () => {
    look = () => leftOut();
    const { go } = await onPlayer();
    const v = video();
    await seconds(10);
    v.remove();
    await go('/title/x');
    const strip = screen.getByRole('status', { name: 'هدية المشاهدة' });
    expect(within(strip).getByText('تجاوزت حد التحميل')).toBeTruthy();
    expect(within(strip).getByText(/^تعود هدية المشاهدة لهذا الجهاز .+\.$/)).toBeTruthy();
    expect(rolls()).toHaveLength(0);
    // not over a player; it goes by itself, or with its ✕
    await go('/watch/abc');
    expect(screen.queryByRole('status', { name: 'هدية المشاهدة' })).toBeNull();
    await go('/title/x');
    await seconds(STRIP_MS / 1000);
    expect(screen.queryByRole('status', { name: 'هدية المشاهدة' })).toBeNull();
    // the next watching: not told again for the same leaving out, and still no roll
    await go('/watch/abc');
    video();
    await seconds(10);
    await go('/');
    expect(screen.queryByRole('status', { name: 'هدية المشاهدة' })).toBeNull();
    expect(rolls()).toHaveLength(0);
    expect(readDevice().treasureNotice).toBe('2026-12-09T12:00:00Z');
  });

  it('without the owner\'s message: only when it comes back; a leaving out that ended on this phone\'s clock rolls again', async () => {
    look = () => leftOut(null);
    rolled = () => json({ box: false });
    const { go } = await onPlayer();
    video();
    await seconds(10);
    await go('/');
    const strip = screen.getByRole('status', { name: 'هدية المشاهدة' });
    expect(strip.querySelectorAll('p')).toHaveLength(1);
    fireEvent.click(within(strip).getByRole('button', { name: 'إخفاء' }));
    expect(screen.queryByRole('status', { name: 'هدية المشاهدة' })).toBeNull();
    // two hours later the answer says it is over: rolls
    vi.setSystemTime(Date.now() + 7_200_000);
    await go('/watch/abc');
    await seconds(10);
    await go('/');
    expect(rolls()).toHaveLength(1);
  });
});

describe('the box', () => {
  /** Ten seconds of a film, then out of the player to `path`: the box. The clock is real again. */
  async function boxUp(path = '/tab/a') {
    const m = await onPlayer();
    const v = video();
    await seconds(10);
    v.remove();
    await m.go(path);
    vi.useRealTimers();
    await waitFor(() => expect(box()).not.toBeNull());
    return m;
  }

  it('floats with its dismiss button; nothing is counted while it waits', async () => {
    const m = await onPlayer();
    const v = video();
    await seconds(10);
    v.remove();
    await m.go('/tab/a');
    await act(async () => {});
    expect(box()).not.toBeNull();
    expect(screen.getByRole('button', { name: 'إخفاء الصندوق' })).toBeTruthy();
    // a film a minute while it waits: nothing counted
    await m.go('/watch/b');
    const w = video();
    await seconds(60);
    w.remove();
    await m.go('/tab/b');
    expect(rolls()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'إخفاء الصندوق' }));
    expect(box()).toBeNull();
    await m.go('/watch/b');
    const x = video();
    await seconds(9);
    x.remove();
    await m.go('/tab/c');
    expect(rolls()).toHaveLength(1);
    await m.go('/watch/b');
    video();
    await seconds(1);
    document.querySelectorAll('video').forEach((y) => y.remove());
    await m.go('/tab/d');
    expect(rolls()).toHaveLength(2);
  });

  it('is not shown over a player, and comes back on leaving it while its ticket lasts', async () => {
    const { go } = await boxUp();
    await go('/watch/abc');
    expect(box()).toBeNull();
    await go('/live/7');
    expect(box()).toBeNull();
    await go('/live');
    expect(box()).not.toBeNull();
  });

  it('nothing is counted while its window is open either', async () => {
    const m = await onPlayer();
    const v = video();
    await seconds(10);
    v.remove();
    await m.go('/tab/a');
    fireEvent.click(box()!);
    await flush();
    expect(screen.getByRole('dialog')).toBeTruthy();
    // a film playing a minute behind it: nothing counted
    const w = video();
    await seconds(60);
    w.remove();
    expect(rolls()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'إغلاق' }));
    await m.go('/watch/b');
    const x = video();
    await seconds(9);
    x.remove();
    await m.go('/tab/c');
    expect(rolls()).toHaveLength(1);
    await m.go('/watch/b');
    video();
    await seconds(1);
    document.querySelectorAll('video').forEach((y) => y.remove());
    await m.go('/tab/d');
    expect(rolls()).toHaveLength(2);
  });

  it('goes when its ticket does, on the server\'s seconds', async () => {
    // the seconds the server gives, not its clock: this phone's clock may be wrong by a minute
    rolled = () => json({ box: true, ticket: TICKET, expiresAt: new Date(Date.now() + 60_000).toISOString(), expiresInS: 1 });
    await boxUp();
    await waitFor(() => expect(box()).toBeNull(), { timeout: 2500 });
  });

  it('opens: the ticket and the device id go in the body, and the card shows with its copy button', async () => {
    await boxUp();
    fireEvent.click(box()!);
    const dialog = await screen.findByRole('dialog', { name: 'مبروك! هذه هدية مشاهدتك' });
    const open = calls.find((c) => c.url === '/api/cards/treasure/open')!;
    expect(open.method).toBe('POST');
    expect(open.body).toEqual({ deviceId: myId(), ticket: TICKET });
    expect(within(dialog).getByText('48217731').getAttribute('dir')).toBe('ltr');
    expect(within(dialog).getByRole('button', { name: 'نسخ الكرت' })).toBeTruthy();
    expect(within(dialog).getByText(/صفحة دخول الشبكة/)).toBeTruthy();
    // the owner's text about the treasure
    expect(within(dialog).getByText('شاهد واربح')).toBeTruthy();
    expect(box()).toBeNull();
    // a tap outside it does nothing (ق-11.97); the ✕ at its top is there too
    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(screen.getByRole('dialog')).toBe(dialog);
    expect(within(dialog).getByRole('button', { name: 'إغلاق النافذة' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'إغلاق' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  const said: [OpenResult, string][] = [
    [{ ok: false, reason: 'empty', earlier: null, againAt: null }, 'سبقك غيرك، حظاً أوفر.'],
    [{ ok: false, reason: 'quota', earlier: null, againAt: null }, 'سبقك غيرك، حظاً أوفر.'],
    [{ ok: false, reason: 'daily_cap', earlier: null, againAt: null }, 'انتهت كروت اليوم، حظاً أوفر غداً.'],
    [{ ok: false, reason: 'expired', earlier: null, againAt: null }, 'انتهت صلاحية هذا الصندوق.'],
    [{ ok: false, reason: 'bad_ticket', earlier: null, againAt: null }, 'انتهت صلاحية هذا الصندوق.'],
    [{ ok: false, reason: 'used', earlier: null, againAt: null }, 'فُتح هذا الصندوق من قبل.'],
    [{ ok: false, reason: 'closed', earlier: null, againAt: null }, 'توقّفت هدية المشاهدة الآن.'],
    [{ ok: false, reason: 'downloads', earlier: null, againAt: '2026-12-09T12:00:00Z' }, 'هدية المشاهدة متوقفة مؤقتاً لهذا الجهاز لأن تحميله تجاوز الحد.'],
  ];
  it.each(said)('says why there is no card: %o', async (result, text) => {
    opened = () => json({ result });
    await boxUp();
    fireEvent.click(box()!);
    const dialog = await screen.findByRole('dialog', { name: 'هدية المشاهدة' });
    expect(within(dialog).getByText(text)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'نسخ الكرت' })).toBeNull();
  });

  it('left out since the box came: when the treasure is back, not "a new card"', async () => {
    opened = () => json({ result: { ok: false, reason: 'downloads', earlier: null, againAt: '2026-12-09T12:00:00Z' } });
    look = () => json({ status: 'active', seconds: 10, note: null, excluded: null });
    await boxUp();
    fireEvent.click(box()!);
    const dialog = await screen.findByRole('dialog', { name: 'هدية المشاهدة' });
    expect(within(dialog).getByText(/^تعود هدية المشاهدة لهذا الجهاز /)).toBeTruthy();
    expect(within(dialog).queryByText(/يحق لك كرت جديد/)).toBeNull();
    // no text of the owner: nothing under it
    expect(dialog.querySelectorAll('p')).toHaveLength(2);
  });

  it('a returning winner sees the earlier card again, and when the next one is due', async () => {
    opened = () => json({ result: { ok: false, reason: 'repeat', earlier: { code: '99001122', method: 'lucky', wonAt: '2026-12-05T18:00:00Z' }, againAt: '2026-12-12T18:00:00Z' } });
    await boxUp();
    fireEvent.click(box()!);
    const dialog = await screen.findByRole('dialog', { name: 'هدية المشاهدة' });
    expect(within(dialog).getByText(/لك كرت من قبل/)).toBeTruthy();
    expect(within(dialog).getByText('99001122')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'نسخ الكرت' })).toBeTruthy();
    expect(within(dialog).getByText(/يحق لك كرت جديد من/)).toBeTruthy();
  });

  it('an earlier card from another phone on this line is not shown, only when', async () => {
    opened = () => json({ result: { ok: false, reason: 'repeat', earlier: { code: null, method: 'treasure', wonAt: '2026-12-05T18:00:00Z' }, againAt: null } });
    await boxUp();
    fireEvent.click(box()!);
    const dialog = await screen.findByRole('dialog', { name: 'هدية المشاهدة' });
    expect(within(dialog).getByText(/صُرف كرت لهذا الخط/)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'نسخ الكرت' })).toBeNull();
  });

  it('when opening fails without an answer the box stays and says why', async () => {
    opened = () => json({ error: { code: 'RATE_LIMITED', message: 'طلبات كثيرة، انتظر قليلاً.' } }, 429);
    await boxUp();
    fireEvent.click(box()!);
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(box()).not.toBeNull();
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('in the frame of every page', () => {
  it('the layout asks for the treasure on the home page', async () => {
    const router = createMemoryRouter(routes, { initialEntries: ['/'] });
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await looked();
  });
});
