// T081 — The live channels page (FR-1402; contract 4).
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';
import type { LiveChannel, LiveResponse } from '../src/lib/types';
import { chosenGroup, isStopped, liveQuery } from '../src/pages/Live';

const ch = (id: number, name: string, groupId: number | null, more: Partial<LiveChannel> = {}): LiveChannel => ({ id, name, groupId, logo: null, url: `/live/live${id}.m3u8`, status: 'ok', ...more });
const DATA: LiveResponse = {
  groups: [
    { id: 1, name: 'رياضة' },
    { id: 2, name: 'أخبار' },
  ],
  channels: [
    ch(3, 'beIN Sports 1', 1, { logo: '/live-logos/3.png?v=9' }),
    ch(1, 'الجزيرة', 2),
    ch(2, 'beIN Sports 2', 1, { status: 'stalled' }),
    ch(4, 'قناة بلا مجموعة', null, { status: 'unknown' }),
    ch(5, 'العربية', 2, { status: 'missing' }),
  ],
};

let data: LiveResponse;
let answer: () => Response;
let asked: number;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
beforeEach(() => {
  data = structuredClone(DATA);
  asked = 0;
  answer = () => json(data);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url === '/api/live/channels') return (asked++, answer());
      return json({ error: { code: 'NOT_FOUND', message: 'x', details: null } }, 404);
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function open(path = '/live') {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const cards = () => within(screen.getByRole('list', { name: 'القنوات' })).getAllByRole('link');
const names = () => cards().map((a) => a.getAttribute('aria-label'));
const tabs = () => within(screen.getByRole('group', { name: 'مجموعات القنوات' })).getAllByRole('button');

describe('the page', () => {
  it('every channel in the owner\'s order, each a link to its player; the logo, or its name on a tint', async () => {
    open();
    await screen.findByRole('list', { name: 'القنوات' });
    expect(names()).toEqual(['beIN Sports 1', 'الجزيرة', 'beIN Sports 2 (متوقفة)', 'قناة بلا مجموعة', 'العربية (متوقفة)']);
    expect(cards().map((a) => a.getAttribute('href'))).toEqual(['/live/3', '/live/1', '/live/2', '/live/4', '/live/5']);
    const first = cards()[0] as HTMLElement;
    expect(first.querySelector('img')?.getAttribute('src')).toBe('/live-logos/3.png?v=9');
    expect(within(first).queryByTestId('logo-fallback')).toBeNull();
    expect(within(cards()[1] as HTMLElement).getByTestId('logo-fallback').textContent).toBe('الجزيرة');
    expect(asked).toBe(1); // one request for the whole page
  });

  it('a stopped channel is marked and still opens; a channel not checked yet is not marked', async () => {
    open();
    await screen.findByRole('list', { name: 'القنوات' });
    const stopped = cards()[2] as HTMLElement;
    expect(within(stopped).getByText('متوقفة')).toBeTruthy();
    expect(stopped.getAttribute('href')).toBe('/live/2');
    expect(within(cards()[3] as HTMLElement).queryByText('متوقفة')).toBeNull();
    expect(within(cards()[0] as HTMLElement).queryByText('متوقفة')).toBeNull();
  });

  it('tabs: "الكل" first and chosen, then the groups; a group shows its channels only, and is kept in the address', async () => {
    const router = open();
    await screen.findByRole('list', { name: 'القنوات' });
    expect(tabs().map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['الكل', 'true'], ['رياضة', 'false'], ['أخبار', 'false']]);
    fireEvent.click(screen.getByRole('button', { name: 'أخبار' }));
    expect(names()).toEqual(['الجزيرة', 'العربية (متوقفة)']);
    expect(router.state.location.search).toBe('?g=2');
    expect(screen.getByRole('button', { name: 'أخبار' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: 'الكل' }));
    expect(names()).toHaveLength(5);
    expect(router.state.location.search).toBe('');
    expect(asked).toBe(1); // choosing a tab asks nothing
  });

  it('opened on a group (the way back from a channel): that tab; a group that is not there: all', async () => {
    open('/live?g=1');
    await screen.findByRole('list', { name: 'القنوات' });
    expect(names()).toEqual(['beIN Sports 1', 'beIN Sports 2 (متوقفة)']);
    expect(screen.getByRole('button', { name: 'رياضة' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('a group in the address that the page does not have shows everything', async () => {
    open('/live?g=77');
    await screen.findByRole('list', { name: 'القنوات' });
    expect(names()).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'الكل' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('no groups: no tabs, the channels alone', async () => {
    data = { groups: [], channels: [ch(1, 'قناة', null)] };
    open();
    await screen.findByRole('list', { name: 'القنوات' });
    expect(screen.queryByRole('group', { name: 'مجموعات القنوات' })).toBeNull();
    expect(names()).toEqual(['قناة']);
  });

  it('no channels: says so', async () => {
    data = { groups: [], channels: [] };
    open();
    expect(await screen.findByText('لا قنوات مباشرة الآن')).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'القنوات' })).toBeNull();
  });

  it('maintenance that closes the channels too: the owner\'s message, and trying again works', async () => {
    answer = () => json({ error: { code: 'MAINTENANCE', message: 'نعود بعد ساعة', details: null } }, 503);
    open();
    expect(await screen.findByText('نعود بعد ساعة', {}, { timeout: 8000 })).toBeTruthy();
    answer = () => json(data);
    fireEvent.click(screen.getByRole('button', { name: /حاول مرة أخرى/ }));
    await screen.findByRole('list', { name: 'القنوات' });
    expect(names()).toHaveLength(5);
  }, 12_000);

  it('asked again every minute while it is open, so the marks follow the checker', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open();
    await screen.findByRole('list', { name: 'القنوات' });
    expect(asked).toBe(1);
    (data.channels[0] as LiveChannel).status = 'stalled';
    await vi.advanceTimersByTimeAsync(59_000);
    expect(asked).toBe(1);
    await vi.advanceTimersByTimeAsync(2_000);
    await waitFor(() => expect(asked).toBe(2));
    await waitFor(() => expect(names()[0]).toBe('beIN Sports 1 (متوقفة)'));
    expect(liveQuery.refetchInterval).toBe(60_000);
  });

  it('the bottom bar marks "البث" on this page', async () => {
    open();
    await screen.findByRole('list', { name: 'القنوات' });
    const nav = screen.getAllByRole('navigation', { name: 'التنقل الرئيسي' });
    const link = nav.flatMap((n) => within(n).queryAllByRole('link', { name: /البث/ }))[0];
    expect(link?.getAttribute('aria-current')).toBe('page');
  });
});

describe('helpers', () => {
  it('chosenGroup: only a number that is one of the groups', () => {
    const groups = [{ id: 1 }, { id: 2 }];
    expect([chosenGroup('2', groups), chosenGroup('3', groups), chosenGroup(null, groups), chosenGroup('', groups), chosenGroup('2x', groups), chosenGroup('-1', groups), chosenGroup('1e0', groups)]).toEqual([2, null, null, null, null, null, null]);
  });

  it('isStopped: stalled and missing; ok and unknown are not', () => {
    expect((['ok', 'unknown', 'stalled', 'missing'] as const).map((status) => isStopped({ status }))).toEqual([false, false, true, true]);
  });
});
