// T129.6 — «كروتي», the copy on the phone, and the congratulations panel (decisions ق-11.1, ق-11.23,
// from ق-11.57).
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { winLine, WinNotice } from '../src/components/WinNotice';
import { clearDevice, keepCards, keptCards, KEPT_CARDS_MAX, readDevice, updateDevice } from '../src/device/store';
import { makeQueryClient } from '../src/lib/queryClient';
import type { MyCard } from '../src/lib/myCards';
import type { HomeResponse } from '../src/lib/types';

vi.unmock('../src/components/WinNotice');

const NOW = Date.parse('2026-12-07T15:00:00Z');
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const card = (id: number, more: Partial<MyCard> = {}): MyCard => ({ id, code: `4821773${id}`, method: 'lucky', match: null, wonAt: '2026-12-06T18:10:00Z', seen: true, ...more });
const HOME = { announcements: [], matches: null, trending: null, suggestEnabled: false, tabs: [], rows: [] } as unknown as HomeResponse;

interface Call {
  method: string;
  url: string;
  body: Record<string, unknown> | undefined;
  device: string | null;
}
let calls: Call[];
let mine: () => Response;
let treasure: () => Response;

beforeEach(() => {
  clearDevice();
  localStorage.clear();
  calls = [];
  treasure = () => json({ status: 'hidden' });
  mine = () => json({ keepDays: 30, items: [card(2, { method: 'prediction', match: 'الهلال × النصر', tier: 'score', wonAt: '2026-12-07T14:00:00Z' }), card(1)] });
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url, 'http://x');
      calls.push({ method: init?.method ?? 'GET', url: u.pathname, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined, device: new Headers(init?.headers).get('X-Sa7-Device') });
      if (u.pathname === '/api/cards/mine') return mine();
      if (u.pathname === '/api/cards/seen') return json({ marked: 1 });
      if (u.pathname === '/api/cards/treasure') return treasure();
      if (u.pathname === '/api/home') return json(HOME);
      return json({});
    }),
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const looks = () => calls.filter((c) => c.url === '/api/cards/mine');
const seens = () => calls.filter((c) => c.url === '/api/cards/seen');

describe('the copy on the phone', () => {
  it('the server\'s cards kept until their days are over; newer answers replace, the rest stay; junk passed over', () => {
    keepCards([card(1), card(2, { wonAt: '2026-11-10T10:00:00Z' })], 30, NOW);
    expect(keptCards(NOW).map((c) => [c.id, c.until])).toEqual([
      [1, '2027-01-05T18:10:00.000Z'],
      [2, '2026-12-10T10:00:00.000Z'],
    ]);
    // an answer without card 2 (fewer days now): card 2 stays on the phone until its own day
    keepCards([card(3, { wonAt: '2026-12-07T10:00:00Z' })], 30, NOW);
    expect(keptCards(NOW).map((c) => c.id)).toEqual([3, 1, 2]);
    expect(keptCards(Date.parse('2026-12-11T00:00:00Z')).map((c) => c.id)).toEqual([3, 1]);
    // kept with another number of days
    keepCards([card(4, { wonAt: '2026-12-07T10:00:00Z' })], 45, NOW);
    expect(keptCards(NOW).find((c) => c.id === 4)?.until).toBe('2027-01-21T10:00:00.000Z');
    clearDevice();
    keepCards([card(3, { wonAt: '2026-12-07T10:00:00Z' }), card(1), card(2, { wonAt: '2026-11-10T10:00:00Z' })], 30, NOW);
    // stored out of order by another build or a hand: read the newest first
    updateDevice((d) => ({ ...d, cards: [...(d.cards as unknown[])].reverse() }));
    expect(keptCards(NOW).map((c) => c.id)).toEqual([3, 1, 2]);
    // something odd in the storage is passed over
    updateDevice((d) => ({ ...d, cards: [...(d.cards as unknown[]), { id: 'x' }, null, { ...keptCards(NOW)[0], code: '' }, { ...keptCards(NOW)[0], id: 99, tier: 'jackpot' }] }));
    expect(keptCards(NOW).map((c) => c.id)).toEqual([3, 1, 2]);
    // T141.3: a raffle's card is kept with the raffle's name; a name that is no text is junk
    keepCards([card(7, { method: 'raffle', raffle: 'قرعة الخميس 🎁', wonAt: '2026-12-07T12:00:00Z' })], 30, NOW);
    expect(keptCards(NOW).map((c) => [c.id, c.method, c.raffle])).toEqual([[7, 'raffle', 'قرعة الخميس 🎁'], [3, 'lucky', null], [1, 'lucky', null], [2, 'lucky', null]]);
    updateDevice((d) => ({ ...d, cards: [...(d.cards as unknown[]), { ...keptCards(NOW)[0], id: 98, raffle: 5 }, { ...keptCards(NOW)[0], id: 97, method: 'gift' }] }));
    expect(keptCards(NOW).map((c) => c.id)).toEqual([7, 3, 1, 2]);
    // "امسح بياناتي": gone
    clearDevice();
    expect(keptCards(NOW)).toEqual([]);
  });

  it(`at most ${KEPT_CARDS_MAX}, the newest; nothing written when nothing changed`, () => {
    const many = Array.from({ length: KEPT_CARDS_MAX + 5 }, (_, i) => card(i + 1, { wonAt: new Date(NOW - (i + 1) * 60_000).toISOString() }));
    keepCards(many, 30, NOW);
    expect(keptCards(NOW)).toHaveLength(KEPT_CARDS_MAX);
    expect(keptCards(NOW)[0]?.id).toBe(1);
    const set = vi.spyOn(Storage.prototype, 'setItem');
    keepCards(many, 30, NOW);
    expect(set).not.toHaveBeenCalled();
    set.mockRestore();
  });
});

function openAt(path: string) {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: [path] })} />
    </QueryClientProvider>,
  );
}

describe('«كروتي»', () => {
  it('from «المزيد»; the cards the newest first, with the way, the match, when, and "نسخ الكرت"; asked with this phone\'s id; kept on the phone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    openAt('/more');
    fireEvent.click(await screen.findByRole('link', { name: /كروتي/ }));
    expect(await screen.findByRole('heading', { name: 'كروتي' })).toBeTruthy();
    const list = await screen.findByRole('list', { name: 'كروتي' });
    const items = within(list).getAllByRole('listitem');
    expect(items.map((i) => i.querySelector('p')?.textContent)).toEqual(['توقّع المباراة · الهلال × النصر · أصبت النتيجة بالضبط · اليوم 5:00 م', 'ساعة الحظ · 6 ديسمبر 9:10 م']);
    expect(within(items[0] as HTMLElement).getByText('48217732').getAttribute('dir')).toBe('ltr');
    expect(within(items[0] as HTMLElement).getByRole('button', { name: 'نسخ الكرت' })).toBeTruthy();
    expect(screen.getByText(/يبقى كل كرت هنا 30 يوماً من يوم ربحه/)).toBeTruthy();
    expect(looks()[0]?.device).toBe(readDevice().id);
    await waitFor(() => expect(keptCards().map((c) => c.id)).toEqual([2, 1]));
    // the prize kept with it (T131.3)
    expect(keptCards().map((c) => c.tier)).toEqual(['score', null]);
  });

  it('none yet: said where to win one', async () => {
    mine = () => json({ keepDays: 45, items: [] });
    openAt('/my-cards');
    expect(await screen.findByText('لا كروت بعد. ساعة الحظ وتوقّع المباراة والقرعة في الصفحة الرئيسية، وهدية المشاهدة بعد مشاهدة فيلم أو حلقة.')).toBeTruthy();
  });

  it('T141.3: a raffle\'s cards say «القرعة» and the raffle by its name, each with "نسخ الكرت"; kept with the name', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    mine = () => json({ keepDays: 30, items: [card(6, { method: 'raffle', raffle: 'قرعة الخميس 🎁', prize: 5, wonAt: '2026-12-07T14:00:00Z' }), card(5, { method: 'raffle', raffle: 'قرعة الخميس 🎁', prize: 5, wonAt: '2026-12-07T14:00:00Z' }), card(1)] });
    openAt('/my-cards');
    const items = await within(await screen.findByRole('list', { name: 'كروتي' })).findAllByRole('listitem');
    expect(items.map((i) => i.querySelector('p')?.textContent)).toEqual(['القرعة · قرعة الخميس 🎁 · اليوم 5:00 م', 'القرعة · قرعة الخميس 🎁 · اليوم 5:00 م', 'ساعة الحظ · 6 ديسمبر 9:10 م']);
    expect(items.map((i) => within(i).getAllByRole('button', { name: 'نسخ الكرت' }).length)).toEqual([1, 1, 1]);
    expect(screen.getByText(/الكروت المجانية التي ربحتها على هذا الجوال، من ساعة الحظ وهدية المشاهدة وتوقّع المباراة والقرعة\./)).toBeTruthy();
    await waitFor(() => expect(keptCards().map((c) => c.raffle)).toEqual(['قرعة الخميس 🎁', 'قرعة الخميس 🎁', null]));
  });

  it('the server out of reach: the copy on this phone, said so', async () => {
    keepCards([card(1, { wonAt: new Date(Date.now() - 3600_000).toISOString() })], 30);
    mine = () => json({ error: { code: 'MAINTENANCE', message: 'الاستراحة متوقفة مؤقتاً للصيانة.', details: null } }, 503);
    openAt('/my-cards');
    expect(await screen.findByText('لم نصل إلى السيرفر الآن: هذه نسخة هذا الجوال.', {}, { timeout: 4000 })).toBeTruthy();
    expect(within(screen.getByRole('list', { name: 'كروتي' })).getByText('48217731')).toBeTruthy();
  });
});

describe('the congratulations panel', () => {
  function frame(path = '/', client = makeQueryClient()) {
    const Page = () => <p>page</p>;
    const router = createMemoryRouter(
      [
        {
          element: (
            <>
              <Outlet />
              <WinNotice />
            </>
          ),
          children: ['/', '/watch/:id', '/live/:id', '/more', '/my-cards'].map((p) => ({ path: p, element: p === '/my-cards' ? <p>صفحة كروتي</p> : <Page /> })),
        },
      ],
      { initialEntries: [path] },
    );
    render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    return router;
  }

  it('the words', () => {
    expect(winLine({ method: 'prediction', match: 'الهلال × النصر' })).toBe('أصبت توقع مباراة الهلال × النصر.');
    expect(winLine({ method: 'prediction', match: null })).toBe('أصبت توقع المباراة.');
    // T131.3 (ق-11.92): which prize
    expect(winLine({ method: 'prediction', match: 'الهلال × النصر', tier: 'score' })).toBe('أصبت النتيجة بالضبط في مباراة الهلال × النصر.');
    expect(winLine({ method: 'prediction', match: 'الهلال × النصر', tier: 'outcome' })).toBe('أصبت الفائز في مباراة الهلال × النصر.');
    expect(winLine({ method: 'prediction', match: null, tier: 'outcome' })).toBe('أصبت الفائز.');
    expect(winLine({ method: 'lucky', match: null })).toBe('من ساعة الحظ.');
    expect(winLine({ method: 'treasure', match: null })).toBe('من هدية المشاهدة.');
    // T141.3 (ق-11.123): a raffle by the name the owner gave it
    expect(winLine({ method: 'raffle', match: null, raffle: 'قرعة الخميس' })).toBe('فزت في قرعة «قرعة الخميس».');
    expect(winLine({ method: 'raffle', match: null, raffle: null })).toBe('فزت في القرعة.');
    expect(winLine({ method: 'raffle', match: null })).toBe('فزت في القرعة.');
  });

  it('a card not shown yet: the panel, marked seen as it shows, the oldest first; closed: the next one', async () => {
    mine = () => json({ keepDays: 30, items: [card(3, { method: 'prediction', match: 'الأهلي × الاتحاد', seen: false }), card(2, { method: 'prediction', match: 'الهلال × النصر', seen: false }), card(1)] });
    const client = makeQueryClient();
    frame('/', client);
    let panel = await screen.findByRole('dialog', { name: 'مبروك! ربحت كرتاً مجانياً' });
    expect(within(panel).getByText('أصبت توقع مباراة الهلال × النصر.')).toBeTruthy();
    expect(within(panel).getByText('48217732').getAttribute('dir')).toBe('ltr');
    expect(within(panel).getByRole('button', { name: 'نسخ الكرت' })).toBeTruthy();
    expect(within(panel).getByText('أدخله في صفحة دخول الشبكة. يبقى محفوظاً في «كروتي».')).toBeTruthy();
    expect(within(panel).getByRole('link', { name: 'افتح كروتي' }).getAttribute('href')).toBe('/my-cards');
    await waitFor(() => expect(seens().map((c) => c.body)).toEqual([{ deviceId: readDevice().id, ids: [2] }]));
    // the server now says seen, and the page asks again (the subscriber came back to it): the panel stays until closed
    mine = () => json({ keepDays: 30, items: [card(3, { method: 'prediction', match: 'الأهلي × الاتحاد', seen: false }), card(2, { method: 'prediction', match: 'الهلال × النصر', seen: true }), card(1)] });
    await act(() => client.invalidateQueries({ queryKey: ['cards', 'mine'] }));
    await waitFor(() => expect(looks().length).toBeGreaterThan(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(within(screen.getByRole('dialog')).getByText('أصبت توقع مباراة الهلال × النصر.')).toBeTruthy();
    fireEvent.click(within(panel).getByRole('button', { name: 'إغلاق' }));
    panel = await screen.findByRole('dialog');
    expect(within(panel).getByText('أصبت توقع مباراة الأهلي × الاتحاد.')).toBeTruthy();
    await waitFor(() => expect(seens().map((c) => c.body?.ids)).toEqual([[2], [3]]));
    mine = () => json({ keepDays: 30, items: [card(3, { seen: true }), card(2, { seen: true }), card(1)] });
    // a tap outside it does nothing (ق-11.97): the ✕ at its top closes it
    fireEvent.click(panel.parentElement as HTMLElement);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByRole('dialog')).toBe(panel);
    fireEvent.click(within(panel).getByRole('button', { name: 'إغلاق النافذة' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('T132 (ق-11.104): the cards of one prize in one panel, the first first, each with its copy button, seen together; then the next', async () => {
    const pred = (id: number, prize: number) => card(id, { method: 'prediction', match: 'الهلال × النصر', tier: 'score', prize, seen: false });
    mine = () => json({ keepDays: 30, items: [card(9, { method: 'lucky', seen: false, prize: null }), pred(7, 5), pred(6, 5), pred(5, 5), card(1)] });
    const client = makeQueryClient();
    frame('/', client);
    const panel = await screen.findByRole('dialog', { name: 'مبروك! ربحت كروتاً مجانية' });
    expect(within(panel).getByText('أصبت النتيجة بالضبط في مباراة الهلال × النصر. لك 3 كروت.')).toBeTruthy();
    const list = within(panel).getByRole('list', { name: 'كروتك' });
    expect(within(list).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'الكرت 1 من 348217735نسخ الكرت',
      'الكرت 2 من 348217736نسخ الكرت',
      'الكرت 3 من 348217737نسخ الكرت',
    ]);
    expect(within(panel).getAllByRole('button', { name: 'نسخ الكرت' })).toHaveLength(3);
    expect(within(panel).getByText('أدخل كل كرت منها في صفحة دخول الشبكة. تبقى محفوظة في «كروتي».')).toBeTruthy();
    await waitFor(() => expect(seens().map((c) => c.body)).toEqual([{ deviceId: readDevice().id, ids: [5, 6, 7] }]));
    fireEvent.click(within(panel).getByRole('button', { name: 'إغلاق' }));
    const next = await screen.findByRole('dialog', { name: 'مبروك! ربحت كرتاً مجانياً' });
    expect(within(next).getByText('من ساعة الحظ.')).toBeTruthy();
    expect(within(next).queryByRole('list')).toBeNull();
    await waitFor(() => expect(seens().map((c) => c.body?.ids)).toEqual([[5, 6, 7], [9]]));
  });

  it('T141.3 (ق-11.123, ق-11.136): a raffle\'s winner gets his cards in one panel, with the raffle\'s name; «افتح كروتي» closes it and goes there', async () => {
    const won = (id: number) => card(id, { method: 'raffle', raffle: 'قرعة الخميس 🎁', prize: 5, seen: false });
    mine = () => json({ keepDays: 30, items: [won(6), won(5), card(1)] });
    const router = frame('/');
    const panel = await screen.findByRole('dialog', { name: 'مبروك! ربحت كروتاً مجانية' });
    expect(within(panel).getByText('فزت في قرعة «قرعة الخميس 🎁». لك كرتان.')).toBeTruthy();
    expect(within(within(panel).getByRole('list', { name: 'كروتك' })).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['الكرت 1 من 248217735نسخ الكرت', 'الكرت 2 من 248217736نسخ الكرت']);
    await waitFor(() => expect(seens().map((c) => c.body)).toEqual([{ deviceId: readDevice().id, ids: [5, 6] }]));
    fireEvent.click(within(panel).getByRole('link', { name: 'افتح كروتي' }));
    expect(await screen.findByText('صفحة كروتي')).toBeTruthy();
    expect(router.state.location.pathname).toBe('/my-cards');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('nothing when every card was seen', async () => {
    frame();
    await waitFor(() => expect(looks()).toHaveLength(1));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(seens()).toEqual([]);
  });

  it('over a player: waits', async () => {
    mine = () => json({ keepDays: 30, items: [card(2, { method: 'prediction', match: 'الهلال × النصر', seen: false })] });
    const router = frame('/watch/abc');
    await waitFor(() => expect(looks()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(seens()).toEqual([]);
    await router.navigate('/more');
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('no answer: nothing, never an error', async () => {
    mine = () => json({ error: { code: 'MAINTENANCE', message: 'x', details: null } }, 503);
    frame();
    await waitFor(() => expect(looks().length).toBeGreaterThan(0));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('«كروتي»: the hidden treasure (T130.2, ق-11.70)', () => {
  it('while it is offered: the owner\'s text about it, as he wrote it (lines kept, no HTML), asked with this phone\'s id', async () => {
    treasure = () => json({ status: 'active', seconds: 120, note: 'شاهد واربح\n<b>سطر</b> ثانٍ', excluded: null });
    openAt('/my-cards');
    const box = await screen.findByRole('region', { name: 'هدية المشاهدة' });
    const text = within(box).getByText(/شاهد واربح/);
    expect(text.textContent).toBe('شاهد واربح\n<b>سطر</b> ثانٍ');
    expect(text.className).toContain('whitespace-pre-line');
    expect(box.querySelector('b')).toBeNull();
    expect(calls.find((c) => c.url === '/api/cards/treasure')?.device).toBe(readDevice().id);
  });

  it('hidden, or offered with no text: nothing', async () => {
    openAt('/my-cards');
    await screen.findByRole('list', { name: 'كروتي' });
    await waitFor(() => expect(calls.some((c) => c.url === '/api/cards/treasure')).toBe(true));
    expect(screen.queryByRole('region', { name: 'هدية المشاهدة' })).toBeNull();
    cleanup();
    treasure = () => json({ status: 'active', seconds: 120, note: null, excluded: null });
    openAt('/my-cards');
    await screen.findByRole('list', { name: 'كروتي' });
    await act(async () => {});
    expect(screen.queryByRole('region', { name: 'هدية المشاهدة' })).toBeNull();
  });

  it('left out for downloading: the owner\'s message and when the treasure comes back, on the server\'s seconds', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    treasure = () => json({ status: 'active', seconds: 120, note: 'شاهد واربح', excluded: { until: '2099-01-01T00:00:00Z', untilInS: 3600, note: 'تجاوزت حد التحميل' } });
    openAt('/my-cards');
    const box = await screen.findByRole('region', { name: 'هدية المشاهدة' });
    expect(within(box).getByText('تجاوزت حد التحميل')).toBeTruthy();
    expect(within(box).queryByText('شاهد واربح')).toBeNull();
    // an hour from this phone's now (18:00 Yemen time), whatever the server's own date says
    expect(within(box).getByText('تعود هدية المشاهدة لهذا الجهاز اليوم 7:00 م.')).toBeTruthy();
  });

  it('a leaving out already over when its answer is read (its seconds run out): the treasure explained again', async () => {
    treasure = () => json({ status: 'active', seconds: 120, note: 'شاهد واربح', excluded: { until: '2099-01-01T00:00:00Z', untilInS: -5, note: 'تجاوزت حد التحميل' } });
    openAt('/my-cards');
    const box = await screen.findByRole('region', { name: 'هدية المشاهدة' });
    expect(within(box).getByText('شاهد واربح')).toBeTruthy();
    expect(within(box).queryByText('تجاوزت حد التحميل')).toBeNull();
  });
});
