// T102 — "مباريات اليوم" on the home page (FR-401, FR-402, FR-404, FR-405): what a phone shows, in
// what order, the way to the channel, folding on this phone, "last update", and silence otherwise.
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { clock12, IDLE_EVERY_MS, LIVE_EVERY_MS, MATCHES_SHOWN, ordered, refreshEvery, yemenTime, type MatchesToday, type TodayMatch } from '../src/components/MatchesCard';
import { clearDevice, matchesCollapsed, readDevice, setMatchesCollapsed, updateDevice } from '../src/device/store';
import { makeQueryClient } from '../src/lib/queryClient';
import type { HomeResponse } from '../src/lib/types';

vi.unmock('../src/components/MatchesCard');

const HOME: HomeResponse = { announcements: [], matches: null, trending: null, suggestEnabled: false, tabs: [{ id: 1, name: 'أفلام', icon: 'film', sectionIds: [3] }], rows: [] } as unknown as HomeResponse;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const m = (id: number, more: Partial<TodayMatch> = {}): TodayMatch => ({
  id, competition: 'دوري أبطال أوروبا', home: 'ريال مدريد', away: 'مانشستر سيتي', kickoff: '2026-12-03T18:45:00Z', kickoffLocal: '21:45', status: 'scheduled', score: null, channelId: null, ...more,
});
let answer: () => Response;
let asked: number;

beforeEach(() => {
  clearDevice();
  localStorage.clear();
  asked = 0;
  answer = () => json({ hidden: false, updatedAt: '2026-12-03T14:23:00Z', stale: false, matches: [m(1)] });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      const u = new URL(url, 'http://x');
      if (u.pathname === '/api/home') return json(HOME);
      if (u.pathname === '/api/matches/today') return (asked++, answer());
      if (u.pathname === '/api/live/channels') return json({ groups: [], channels: [{ id: 3, name: 'beIN 1', groupId: null, logo: null, url: '/live/live1.m3u8', status: 'ok' }] });
      return json({});
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function openHome() {
  const router = createMemoryRouter(routes, { initialEntries: ['/'] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const card = () => screen.findByRole('region', { name: 'مباريات اليوم' });
const lines = (c: HTMLElement) => within(within(c).getByRole('list', { name: 'مباريات اليوم' })).getAllByRole('listitem');
const today = (matches: TodayMatch[], more: Partial<MatchesToday> = {}) => () => json({ hidden: false, updatedAt: '2026-12-03T14:23:00Z', stale: false, matches, ...more });

describe('helpers', () => {
  it('times as the phone shows them, in Yemen time whatever its own clock', () => {
    expect([clock12('21:45'), clock12('00:30'), clock12('12:05'), clock12('09:00')]).toEqual(['9:45 م', '12:30 ص', '12:05 م', '9:00 ص']);
    const tz = process.env.TZ;
    process.env.TZ = 'Europe/London';
    try {
      expect(yemenTime('2026-12-03T14:23:00Z')).toBe('5:23 م');
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });
  it('playing first, then to come, then the rest, each by kickoff (q2)', () => {
    const list = [m(1, { status: 'finished' }), m(2), m(3, { status: 'live' }), m(4, { status: 'postponed' }), m(5), m(6, { status: 'live' }), m(7, { status: 'cancelled' })];
    expect(ordered(list).map((x) => x.id)).toEqual([3, 6, 2, 5, 1, 4, 7]);
    // waiting for its result (ق-16.3): with the ones that are over, not with those that play or come
    expect(ordered([m(1, { status: 'awaiting' }), m(2), m(3, { status: 'live' }), m(4, { status: 'postponed' })]).map((x) => x.id)).toEqual([3, 2, 1, 4]);
  });
  it('asked again every 2 minutes while a match plays, every 10 otherwise', () => {
    expect(refreshEvery(undefined)).toBe(IDLE_EVERY_MS);
    expect(refreshEvery({ hidden: false, updatedAt: null, stale: false, matches: [m(1)] })).toBe(IDLE_EVERY_MS);
    expect(refreshEvery({ hidden: false, updatedAt: null, stale: false, matches: [m(1), m(2, { status: 'live' })] })).toBe(LIVE_EVERY_MS);
    expect([LIVE_EVERY_MS, IDLE_EVERY_MS]).toEqual([120_000, 600_000]);
  });
  it('folding is kept on this phone, beside its other preferences', () => {
    updateDevice((d) => ({ ...d, prefs: { player: 'vlc' } }));
    setMatchesCollapsed(true);
    expect(readDevice().prefs).toEqual({ player: 'vlc', matchesCollapsed: true });
    expect(matchesCollapsed()).toBe(true);
    setMatchesCollapsed(false);
    expect(matchesCollapsed()).toBe(false);
  });
});

describe('on the home page', () => {
  it('3 hours without an end from the source: "بانتظار النتيجة", no score, and not counted as playing (ق-16.3)', async () => {
    answer = today([m(1, { status: 'awaiting' })]);
    openHome();
    const c = await card();
    expect(lines(c)[0]?.textContent).toContain('بانتظار النتيجة');
    expect(lines(c)[0]?.textContent).not.toContain('9:45 م');
    expect(c.textContent).toContain('اليوم: 1');
    expect(c.textContent).not.toContain('جارية');
  });

  it('each match: competition, teams, Yemen time or state, the score; "last update"', async () => {
    answer = today([
      m(1),
      m(2, { competition: 'الدوري الإنجليزي الممتاز', home: 'ليفربول', away: 'Arsenal', status: 'live', score: { home: 2, away: 1 } }),
      m(3, { competition: 'دوري روشن السعودي', home: 'الهلال', away: 'النصر', status: 'finished', score: { home: 0, away: 3 } }),
      m(4, { home: 'Inter', away: 'Milan', status: 'postponed', kickoffLocal: '22:45' }),
    ]);
    openHome();
    const c = await card();
    const l = lines(c);
    expect(l.map((x) => x.getAttribute('aria-label'))).toEqual(['ليفربول ضد Arsenal', 'ريال مدريد ضد مانشستر سيتي', 'الهلال ضد النصر', 'Inter ضد Milan']);
    expect(l[0]?.textContent).toContain('الدوري الإنجليزي الممتاز');
    expect(l[0]?.textContent).toContain('جارية');
    // right to left: the home team's 2 sits beside its name
    expect(l[0]?.querySelector('[dir="ltr"]')?.textContent).toBe('1 - 2');
    expect(l[1]?.textContent).toContain('9:45 م');
    expect(l[1]?.querySelector('[dir="ltr"]')).toBeNull();
    expect(l[2]?.textContent).toContain('انتهت');
    expect(l[3]?.textContent).toContain('مؤجلة');
    expect(within(c).getByText(/آخر تحديث/).textContent).toBe('آخر تحديث: 5:23 م');
    expect(within(c).getByRole('button', { expanded: true }).textContent).toContain('جارية الآن: 1 · اليوم: 4');
  });

  it('a match on a channel opens its player; one without is not a link', async () => {
    answer = today([m(1, { channelId: 3 }), m(2, { home: 'الهلال', away: 'النصر' })]);
    const router = openHome();
    const c = await card();
    expect(within(c).getAllByRole('link').map((a) => [a.getAttribute('aria-label'), a.getAttribute('href')])).toEqual([['ريال مدريد ضد مانشستر سيتي: شاهد على القناة', '/live/3']]);
    fireEvent.click(within(c).getByRole('link'));
    await waitFor(() => expect(router.state.location.pathname).toBe('/live/3'));
  });

  it('stale: says the results may be old; manual only (no time): no stamp', async () => {
    answer = today([m(1)], { stale: true });
    openHome();
    expect(within(await card()).getByText(/آخر تحديث/).textContent).toBe('آخر تحديث: 5:23 م · قد لا تكون النتائج محدّثة');
    document.body.innerHTML = '';
    answer = today([m(1)], { updatedAt: null });
    openHome();
    expect(within(await card()).queryByText(/آخر تحديث/)).toBeNull();
  });

  it(`the first ${MATCHES_SHOWN}, the others behind "عرض الكل"`, async () => {
    answer = today(Array.from({ length: 7 }, (_, i) => m(i + 1, { home: `فريق ${i + 1}` })));
    openHome();
    const c = await card();
    expect(lines(c)).toHaveLength(MATCHES_SHOWN);
    fireEvent.click(within(c).getByRole('button', { name: 'عرض الكل (7)' }));
    expect(lines(c)).toHaveLength(7);
    fireEvent.click(within(c).getByRole('button', { name: 'عرض أقل' }));
    expect(lines(c)).toHaveLength(MATCHES_SHOWN);
  });

  it('folded on this phone: stays folded on the next visit, and still says what plays now (FR-405)', async () => {
    answer = today([m(1, { status: 'live', score: { home: 0, away: 0 } }), m(2), m(3)]);
    openHome();
    const c = await card();
    fireEvent.click(within(c).getByRole('button', { name: /مباريات اليوم/ }));
    expect(within(c).queryByRole('list')).toBeNull();
    expect(readDevice().prefs).toEqual({ matchesCollapsed: true });
    document.body.innerHTML = '';
    openHome();
    const again = await card();
    expect(within(again).queryByRole('list')).toBeNull();
    const head = within(again).getByRole('button', { expanded: false });
    expect(head.textContent).toContain('جارية الآن: 1 · اليوم: 3');
    fireEvent.click(head);
    expect(lines(again)).toHaveLength(3);
    expect(matchesCollapsed()).toBe(false);
  });

  it('nothing at all: hidden by the owner, no match today, maintenance, no answer', async () => {
    const cases: [() => Response, number][] = [
      [() => json({ hidden: true, updatedAt: null, stale: false, matches: [m(1)] }), 1], // whatever comes with it
      [today([]), 1],
      // a refusal is asked once more, then given up (retry: 1)
      [() => json({ error: { code: 'MAINTENANCE', message: 'صيانة', details: null } }, 503), 2],
      [() => json({ error: { code: 'INTERNAL', message: 'x', details: null } }, 500), 2],
    ];
    for (const [a, tries] of cases) {
      document.body.innerHTML = '';
      answer = a;
      asked = 0;
      openHome();
      await screen.findByRole('heading', { name: 'الرئيسية' });
      await waitFor(() => expect(asked).toBe(tries), { timeout: 4000 });
      await new Promise((r) => setTimeout(r, 30));
      expect(screen.queryByRole('region', { name: 'مباريات اليوم' })).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
      // and the page under it is still there
      expect(screen.getByRole('heading', { name: 'الرئيسية' })).toBeTruthy();
      expect(screen.getByRole('navigation', { name: 'تصفح الأقسام' })).toBeTruthy();
    }
  });
});
