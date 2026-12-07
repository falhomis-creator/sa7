// T129.4 — "الكنز المخفي" for the subscriber (FR-1612; contract 3.12; decisions ق-11.41 to ق-11.46):
// the pages and seconds counted only where they count, the roll when either reaches the owner's
// number, the floating box and its end, opening it, every reason a box gives no card, nothing
// over a player and nothing at all while the treasure is hidden.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { counts, isPlayer, TreasureBox, type OpenResult } from '../src/components/TreasureBox';
import { clearDevice, readDevice } from '../src/device/store';

const myId = () => readDevice().id;
import { makeQueryClient } from '../src/lib/queryClient';
import type { HomeResponse } from '../src/lib/types';

vi.unmock('../src/components/TreasureBox');

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const TICKET = `1765130520.${'a'.repeat(22)}.${'b'.repeat(43)}`;

interface Call {
  method: string;
  url: string;
  body: Record<string, unknown> | undefined;
}
let calls: Call[];
let look: () => Response;
let rolled: () => Response;
let opened: () => Response;

beforeEach(() => {
  clearDevice();
  localStorage.clear();
  calls = [];
  look = () => json({ status: 'active', pages: 3, seconds: 60 });
  rolled = () => json({ box: true, ticket: TICKET, expiresAt: '2026-12-07T18:02:00Z', expiresInS: 120 });
  opened = () => json({ result: { ok: true, card: { code: '48217731', wonAt: '2026-12-07T18:00:31Z' } } }, 201);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url, 'http://x');
      calls.push({ method: init?.method ?? 'GET', url: u.pathname, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined });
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
  return { go: (to: string) => act(() => router.navigate(to)) };
}
const looked = () => waitFor(() => expect(calls.some((c) => c.url === '/api/cards/treasure')).toBe(true));

describe('which pages count', () => {
  it('browsing counts; home, the phone\'s own pages and the players do not', () => {
    for (const p of ['/tab/movies', '/section/12', '/title/abc', '/title/abc/', '/search', '/live', '/browse']) expect(counts(p), p).toBe(true);
    for (const p of ['/', '/me', '/watch/abc', '/live/7', '/title/abc/extra', '/searching', '/tab']) expect(counts(p), p).toBe(false);
    for (const p of ['/watch/abc', '/live/7']) expect(isPlayer(p), p).toBe(true);
    for (const p of ['/live', '/title/abc', '/']) expect(isPlayer(p), p).toBe(false);
  });
});

describe('the count and the roll', () => {
  it('rolls when the pages reach the owner\'s number, with the device id in the body, and starts again', async () => {
    rolled = () => json({ box: false });
    const { go } = mount('/');
    await looked();
    await go('/tab/a');
    await go('/me'); // not counted
    await go('/title/x');
    expect(rolls()).toHaveLength(0);
    await go('/section/3');
    await waitFor(() => expect(rolls()).toHaveLength(1));
    expect(rolls()[0]!.body).toEqual({ deviceId: myId() });
    expect(String(rolls()[0]!.body!.deviceId)).toMatch(/^[A-Za-z0-9_-]{22}$/);
    // counted from zero again
    await go('/title/y');
    await go('/title/z');
    expect(rolls()).toHaveLength(1);
    await go('/search');
    await waitFor(() => expect(rolls()).toHaveLength(2));
  });

  it('the page it opens on counts as the first page', async () => {
    rolled = () => json({ box: false });
    look = () => json({ status: 'active', pages: 2, seconds: 3600 });
    const { go } = mount('/title/x');
    await looked();
    await act(async () => {});
    expect(rolls()).toHaveLength(0);
    // the landing page was counted before the owner's numbers arrived: one more page is two
    await go('/title/y');
    await waitFor(() => expect(rolls()).toHaveLength(1));
  });

  it('rolls when the seconds on counting pages reach the owner\'s number, and only while the page is in view', async () => {
    rolled = () => json({ box: false });
    look = () => json({ status: 'active', pages: 100, seconds: 10 });
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const { go } = mount('/tab/a');
    await looked();
    await act(async () => {}); // the answer read, the counter running
    act(() => vi.advanceTimersByTime(5_000));
    // the page hidden: no seconds
    const vis = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    act(() => vi.advanceTimersByTime(30_000));
    expect(rolls()).toHaveLength(0);
    vis.mockReturnValue('visible');
    // on a page that does not count: no seconds
    await go('/me');
    act(() => vi.advanceTimersByTime(30_000));
    expect(rolls()).toHaveLength(0);
    await go('/tab/b'); // a page: 2 pages, still far from 100
    act(() => vi.advanceTimersByTime(4_000));
    expect(rolls()).toHaveLength(0);
    act(() => vi.advanceTimersByTime(1_000));
    vi.useRealTimers(); // waitFor polls on the real clock
    await waitFor(() => expect(rolls()).toHaveLength(1));
  });

  it('counts nothing and asks nothing while the treasure is hidden; turned on, it counts from zero', async () => {
    look = () => json({ status: 'hidden' });
    rolled = () => json({ box: false });
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const client = makeQueryClient();
    const { go } = mount('/', client);
    await looked();
    await act(async () => {});
    for (const p of ['/tab/b', '/title/c', '/search', '/live', '/browse', '/section/1']) await go(p);
    act(() => vi.advanceTimersByTime(600_000));
    expect(rolls()).toHaveLength(0);
    expect(box()).toBeNull();
    // the owner turns it on: 3 pages or 60 seconds, from now
    look = () => json({ status: 'active', pages: 3, seconds: 60 });
    await act(() => client.invalidateQueries({ queryKey: ['cards', 'treasure'] }));
    await go('/tab/c');
    act(() => vi.advanceTimersByTime(59_000));
    await go('/tab/d');
    await act(async () => {});
    expect(rolls()).toHaveLength(0);
    act(() => vi.advanceTimersByTime(1_000));
    vi.useRealTimers();
    await waitFor(() => expect(rolls()).toHaveLength(1));
  });
});

describe('the box', () => {
  async function boxUp(path = '/tab/a') {
    look = () => json({ status: 'active', pages: 1, seconds: 3600 });
    const m = mount('/');
    await looked();
    await m.go(path);
    await waitFor(() => expect(box()).not.toBeNull());
    return m;
  }

  it('floats with its dismiss button; counting stops while it waits', async () => {
    const { go } = await boxUp();
    expect(screen.getByRole('button', { name: 'إخفاء الصندوق' })).toBeTruthy();
    for (const p of ['/tab/b', '/title/c', '/search']) await go(p);
    expect(rolls()).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'إخفاء الصندوق' }));
    expect(box()).toBeNull();
    await go('/tab/d');
    await waitFor(() => expect(rolls()).toHaveLength(2));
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

  it('goes when its ticket does, on the server\'s seconds', async () => {
    // the seconds the server gives, not its clock: this phone's clock may be wrong by a minute
    rolled = () => json({ box: true, ticket: TICKET, expiresAt: new Date(Date.now() + 60_000).toISOString(), expiresInS: 1 });
    await boxUp();
    await waitFor(() => expect(box()).toBeNull(), { timeout: 2500 });
  });

  it('opens: the ticket and the device id go in the body, and the card shows with its copy button', async () => {
    await boxUp();
    fireEvent.click(box()!);
    const dialog = await screen.findByRole('dialog', { name: 'مبروك! وجدت الكنز' });
    const open = calls.find((c) => c.url === '/api/cards/treasure/open')!;
    expect(open.method).toBe('POST');
    expect(open.body).toEqual({ deviceId: myId(), ticket: TICKET });
    expect(within(dialog).getByText('48217731').getAttribute('dir')).toBe('ltr');
    expect(within(dialog).getByRole('button', { name: 'نسخ الكرت' })).toBeTruthy();
    expect(within(dialog).getByText(/صفحة دخول الشبكة/)).toBeTruthy();
    expect(box()).toBeNull();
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
    [{ ok: false, reason: 'closed', earlier: null, againAt: null }, 'توقّف الكنز الآن.'],
  ];
  it.each(said)('says why there is no card: %o', async (result, text) => {
    opened = () => json({ result });
    await boxUp();
    fireEvent.click(box()!);
    const dialog = await screen.findByRole('dialog', { name: 'الكنز المخفي' });
    expect(within(dialog).getByText(text)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: 'نسخ الكرت' })).toBeNull();
  });

  it('a returning winner sees the earlier card again, and when the next one is due', async () => {
    opened = () => json({ result: { ok: false, reason: 'repeat', earlier: { code: '99001122', method: 'lucky', wonAt: '2026-12-05T18:00:00Z' }, againAt: '2026-12-12T18:00:00Z' } });
    await boxUp();
    fireEvent.click(box()!);
    const dialog = await screen.findByRole('dialog', { name: 'الكنز المخفي' });
    expect(within(dialog).getByText(/لك كرت من قبل/)).toBeTruthy();
    expect(within(dialog).getByText('99001122')).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'نسخ الكرت' })).toBeTruthy();
    expect(within(dialog).getByText(/يحق لك كرت جديد من/)).toBeTruthy();
  });

  it('an earlier card from another phone on this line is not shown, only when', async () => {
    opened = () => json({ result: { ok: false, reason: 'repeat', earlier: { code: null, method: 'treasure', wonAt: '2026-12-05T18:00:00Z' }, againAt: null } });
    await boxUp();
    fireEvent.click(box()!);
    const dialog = await screen.findByRole('dialog', { name: 'الكنز المخفي' });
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
