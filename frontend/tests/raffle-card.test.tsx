// T141.3 — «القرعة» on the home page (RaffleCard.tsx; contract 3.12; decisions ق-11.116, ق-11.118,
// ق-11.119, ق-11.121, ق-11.123, ق-11.131 to ق-11.137): each raffle's name and the owner's
// announcement as he wrote them, the prize, the closing on the server's clock, the way in with a
// name, this phone's entry, why it cannot enter, how it ended, the winner's cards and the way to
// «كروتي»; never how many entered; nothing when off or none.
// T141.6 (ق-11.145 to ق-11.147): the card's «×», what brings a closed card back, and the way back
// right after a closing.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { hideToken, IDLE_EVERY_MS, nextChangeMs, prizeText, refreshEvery, staysHidden, WAITING_EVERY_MS, type RaffleLook, type SubRaffle } from '../src/components/RaffleCard';
import { clearDevice, RAFFLE_HIDDEN_MAX, raffleHidden, readDevice, setRaffleHidden, updateDevice } from '../src/device/store';
import { makeQueryClient } from '../src/lib/queryClient';
import type { HomeResponse } from '../src/lib/types';

vi.unmock('../src/components/RaffleCard');
// the ways to «كروتي» read /api/cards/mine: a draw that comes while the page is open asks it again
vi.unmock('../src/components/MyCardsLinks');

const HOME = { announcements: [], matches: null, trending: null, suggestEnabled: false, tabs: [], rows: [] } as unknown as HomeResponse;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
// the server's clock: 16 December 2026, 18:00 in Yemen, whatever this machine's clock says
const SERVER = Date.parse('2026-12-16T15:00:00Z');
const iso = (ms: number) => new Date(ms).toISOString().replace('.000Z', 'Z');
const at = (hhmm: string, day = 16) => iso(Date.parse(`2026-12-${day}T${hhmm}:00+03:00`));
const NOTE = '🎁 سحب على 5 كروت فئة 500 🎉\nالسحب بعد صلاة العشاء\n<b>بالتوفيق</b> للجميع';
const raffle = (more: Partial<SubRaffle> = {}): SubRaffle => ({
  roundId: 3,
  raffleId: 1,
  key: 'r3',
  title: '🎉 قرعة الخميس الكبرى 🎁',
  note: NOTE,
  state: 'open',
  openAt: at('08:00'),
  closeAt: at('21:00'),
  winners: 5,
  perWinner: 2,
  entry: null,
  blocked: null,
  verdict: null,
  cards: [],
  winnerNames: [],
  ...more,
});
const active = (raffles: SubRaffle[], now = SERVER): RaffleLook => ({ status: 'active', now: iso(now), raffles });

interface Call {
  method: string;
  url: string;
  body: Record<string, unknown> | undefined;
  device: string | null;
}
let calls: Call[];
let look: () => Response;
let mine: () => Response;
let enter: (body: Record<string, unknown>) => Response;
beforeEach(() => {
  clearDevice();
  localStorage.clear();
  sessionStorage.clear();
  calls = [];
  look = () => json(active([raffle()]));
  mine = () => json({ keepDays: 30, items: [] });
  enter = (b) => json({ ok: true, created: true, raffle: raffle({ entry: { name: b.name as string, enteredAt: iso(SERVER) } }) }, 201);
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url, 'http://x');
      const c: Call = { method: init?.method ?? 'GET', url: u.pathname, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined, device: new Headers(init?.headers).get('X-Sa7-Device') };
      calls.push(c);
      if (u.pathname === '/api/home') return json(HOME);
      if (u.pathname === '/api/cards/raffle') return look();
      if (u.pathname === '/api/cards/raffle/enter') return enter(c.body ?? {});
      if (u.pathname === '/api/cards/seen') return json({ marked: 1 });
      if (u.pathname === '/api/cards/mine') return mine();
      return json({});
    }),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

let client: ReturnType<typeof makeQueryClient>;
function openHome() {
  const router = createMemoryRouter(routes, { initialEntries: ['/'] });
  client = makeQueryClient();
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
/** The look asked again, as when the subscriber comes back to the page after a minute. */
const askAgain = () => act(() => client.invalidateQueries({ queryKey: ['cards', 'raffle'] }));
const card = async () => within(await screen.findByRole('region', { name: 'القرعة' }));
const itemEl = async (name = '🎉 قرعة الخميس الكبرى 🎁') => (await card()).findByRole('listitem', { name });
const item = async (name = '🎉 قرعة الخميس الكبرى 🎁') => within(await itemEl(name));
const looks = () => calls.filter((c) => c.url === '/api/cards/raffle');
const sent = (url: string) => calls.filter((c) => c.method === 'POST' && c.url === url);

describe('the words and the asking', () => {
  it('the prize: who wins and the cards each takes; never a number of entrants', () => {
    expect(prizeText({ winners: 1, perWinner: 1 })).toBe('فائز واحد · كرت لكل فائز');
    expect(prizeText({ winners: 2, perWinner: 2 })).toBe('فائزان · كرتان لكل فائز');
    expect(prizeText({ winners: 5, perWinner: 3 })).toBe('5 فائزين · 3 كروت لكل فائز');
    expect(prizeText({ winners: 20, perWinner: 1 })).toBe('20 فائزاً · كرت لكل فائز');
  });

  it('asked again often only while a round this phone entered waits for its draw', () => {
    expect([WAITING_EVERY_MS, IDLE_EVERY_MS]).toEqual([30_000, 300_000]);
    expect(refreshEvery(undefined)).toBe(IDLE_EVERY_MS);
    expect(refreshEvery({ status: 'hidden' })).toBe(IDLE_EVERY_MS);
    expect(refreshEvery(active([raffle()]))).toBe(IDLE_EVERY_MS);
    expect(refreshEvery(active([raffle({ state: 'waiting' })]))).toBe(IDLE_EVERY_MS);
    expect(refreshEvery(active([raffle({ entry: { name: 'سالم', enteredAt: at('10:00') } })]))).toBe(IDLE_EVERY_MS);
    expect(refreshEvery(active([raffle(), raffle({ state: 'waiting', entry: { name: 'سالم', enteredAt: at('10:00') } })]))).toBe(WAITING_EVERY_MS);
  });

  it('the next opening or closing of a registration, from the answer\'s moment on the server\'s clock', () => {
    expect(nextChangeMs(undefined)).toBeNull();
    expect(nextChangeMs({ status: 'hidden' })).toBeNull();
    expect(nextChangeMs(active([]))).toBeNull();
    // an open one closes at 21:00, three hours ahead; one opens at 19:00
    expect(nextChangeMs(active([raffle()]))).toBe(3 * 3600_000);
    expect(nextChangeMs(active([raffle(), raffle({ state: 'soon', openAt: at('19:00'), closeAt: at('23:00') })]))).toBe(3600_000);
    // nothing ahead for one that waits, was drawn or cancelled; a moment already past is not waited for
    expect(nextChangeMs(active([raffle({ state: 'waiting', closeAt: at('17:00') }), raffle({ state: 'drawn' }), raffle({ state: 'cancelled' })]))).toBeNull();
    expect(nextChangeMs(active([raffle({ closeAt: at('18:00') })]))).toBeNull();
    expect(nextChangeMs(active([raffle({ state: 'soon', openAt: at('17:00') }), raffle({ closeAt: at('18:30') })]))).toBe(1800_000);
  });
});

describe('«القرعة» on the home page', () => {
  it('nothing while the raffles are hidden or there is none; asked once with this phone\'s id', async () => {
    look = () => json({ status: 'hidden' });
    openHome();
    await waitFor(() => expect(looks()).toHaveLength(1));
    expect(looks()[0]?.device).toBe(readDevice().id);
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole('region', { name: 'القرعة' })).toBeNull();
  });

  it('no raffle: no card', async () => {
    look = () => json(active([]));
    openHome();
    await waitFor(() => expect(looks()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(screen.queryByRole('region', { name: 'القرعة' })).toBeNull();
  });

  it('an open raffle: its name and the announcement as the owner wrote them (lines and emoji kept, never HTML, wrapped inside the card), the prize, the closing and the time left on the server\'s clock, the way in', async () => {
    // an answer may carry more than the card knows: none of it is shown
    look = () => json(active([{ ...raffle(), entrants: 57 } as SubRaffle]));
    openHome();
    const c = await card();
    expect(c.getByRole('heading', { level: 2, name: 'القرعة' })).toBeTruthy();
    const li = await item();
    const title = li.getByRole('heading', { level: 3 });
    expect(title.textContent).toBe('🎉 قرعة الخميس الكبرى 🎁');
    expect(title.getAttribute('dir')).toBe('auto');
    expect(title.className).toContain('[overflow-wrap:anywhere]');
    expect(title.className).toContain('min-w-0');
    const note = li.getByLabelText('إعلان القرعة');
    expect(note.textContent).toBe(NOTE);
    expect(note.querySelector('b')).toBeNull();
    expect(note.getAttribute('dir')).toBe('auto');
    for (const cls of ['whitespace-pre-line', '[overflow-wrap:anywhere]']) expect(note.className, cls).toContain(cls);
    expect(li.getByText('التسجيل مفتوح')).toBeTruthy();
    expect(li.getByText('5 فائزين · كرتان لكل فائز')).toBeTruthy();
    // 18:00 on the server, closing at 21:00: three hours, whatever this phone's clock says
    expect(li.getByText(/يُغلق التسجيل اليوم 9:00 م/)).toBeTruthy();
    expect(li.getByText(/^0[23]:(00|59):\d\d$/).textContent).toMatch(/^(03:00:00|02:59:5\d)$/);
    expect(li.getByRole('button', { name: 'سجّل في القرعة' })).toBeTruthy();
    // never how many entered (ق-11.121)
    const all = (await screen.findByRole('region', { name: 'القرعة' })).textContent ?? '';
    expect(all).not.toContain('57');
    expect(all).not.toMatch(/مسجّل|مشارك/);
    expect(looks()).toHaveLength(1);
  });

  it('a closing already past on the server\'s clock (the answer is a moment old): no «بعد 00:00»', async () => {
    look = () => json(active([raffle({ note: null, closeAt: iso(SERVER - 1000) })]));
    openHome();
    const li = await item();
    expect(li.getByText('يُغلق التسجيل اليوم 5:59 م')).toBeTruthy();
    expect(li.queryByText(/^\d\d:\d\d/)).toBeNull();
    expect(li.queryByText(/بعد/)).toBeNull();
  });

  it('the time left ticks down every second', async () => {
    look = () => json(active([raffle({ closeAt: iso(SERVER + 90_000) })]));
    openHome();
    const li = await item();
    const shown = () => li.getByText(/^\d\d:\d\d$/).textContent as string;
    const first = shown();
    expect(['01:30', '01:29']).toContain(first);
    await waitFor(() => expect(shown()).not.toBe(first), { timeout: 2500 });
    expect(['01:29', '01:28']).toContain(shown());
  });

  it('asked again a second after a registration closes, counted from the answer', async () => {
    look = () => json(active([raffle({ closeAt: iso(SERVER + 300) })]));
    openHome();
    await item();
    expect(looks()).toHaveLength(1);
    look = () => json(active([raffle({ state: 'waiting', closeAt: iso(SERVER + 300) })], SERVER + 1400));
    await waitFor(() => expect(looks().length).toBe(2), { timeout: 2500 });
    const li = await item();
    expect(await li.findByText('بانتظار السحب')).toBeTruthy();
    expect(li.queryByRole('button', { name: 'سجّل في القرعة' })).toBeNull();
  });

  it('no announcement: none shown; several raffles: each its own', async () => {
    look = () => json(active([raffle({ note: null }), raffle({ roundId: 4, key: 'r4', title: 'قرعة ثانية', note: 'نص الثانية', winners: 1, perWinner: 1 })]));
    openHome();
    const c = await card();
    const items = await c.findAllByRole('listitem');
    expect(items.map((i) => i.getAttribute('aria-label'))).toEqual(['🎉 قرعة الخميس الكبرى 🎁', 'قرعة ثانية']);
    expect(within(items[0] as HTMLElement).queryByLabelText('إعلان القرعة')).toBeNull();
    expect(within(items[1] as HTMLElement).getByLabelText('إعلان القرعة').textContent).toBe('نص الثانية');
    expect(within(items[1] as HTMLElement).getByText('فائز واحد · كرت لكل فائز')).toBeTruthy();
  });
});

describe('the way in', () => {
  it('«سجّل في القرعة»: a window with the announcement, the prize and «اسمك»; 2 to 40 letters; sent cleaned with this phone\'s id; then the entry shows in the card', async () => {
    openHome();
    const li = await item();
    fireEvent.click(li.getByRole('button', { name: 'سجّل في القرعة' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'سجّل في القرعة' }));
    expect(sheet.getByText('🎉 قرعة الخميس الكبرى 🎁')).toBeTruthy();
    expect(sheet.getByLabelText('إعلان القرعة').textContent).toBe(NOTE);
    expect(sheet.getByText('5 فائزين · كرتان لكل فائز')).toBeTruthy();
    expect(sheet.getByText('يُغلق التسجيل اليوم 9:00 م. تسجيل واحد لكل مشترك.')).toBeTruthy();
    const name = sheet.getByLabelText('اسمك') as HTMLInputElement;
    const send = sheet.getByRole('button', { name: 'سجّلني في القرعة' }) as HTMLButtonElement;
    expect(name.value).toBe('');
    expect(send.disabled).toBe(true);
    expect(sheet.getByText('إن فزت يظهر اسمك مع الفائزين في بطاقة القرعة.')).toBeTruthy();
    // one letter: not yet, and said once the field is left
    fireEvent.change(name, { target: { value: ' ع ' } });
    expect(send.disabled).toBe(true);
    expect(sheet.queryByText('اكتب اسمك: من 2 إلى 40 حرفاً.')).toBeNull();
    fireEvent.blur(name);
    expect(sheet.getByText('اكتب اسمك: من 2 إلى 40 حرفاً.')).toBeTruthy();
    expect(name.getAttribute('aria-invalid')).toBe('true');
    fireEvent.change(name, { target: { value: 'ع'.repeat(41) } });
    expect(send.disabled).toBe(true);
    fireEvent.change(name, { target: { value: '  أبو   خالد  ' } });
    expect(send.disabled).toBe(false);
    expect(sheet.queryByText('اكتب اسمك: من 2 إلى 40 حرفاً.')).toBeNull();
    look = () => json(active([raffle({ entry: { name: 'أبو خالد', enteredAt: iso(SERVER) } })]));
    fireEvent.click(send);
    await waitFor(() => expect(sent('/api/cards/raffle/enter').map((c) => c.body)).toEqual([{ deviceId: readDevice().id, roundId: 3, name: 'أبو خالد' }]));
    const status = await sheet.findByRole('status');
    const said = within(status);
    expect(status.querySelector('p')?.textContent).toBe('✓ تم تسجيلك في القرعة باسم «أبو خالد».');
    expect(said.getByText('يُغلق التسجيل اليوم 9:00 م، ثم يُسحب الفائزون. تظهر النتيجة في بطاقة القرعة بالصفحة الرئيسية، وإن فزت تجد كرتك في «كروتي».')).toBeTruthy();
    expect(sheet.queryByLabelText('اسمك')).toBeNull();
    // the name is kept in this browser for the next time, as the prediction keeps it
    expect(localStorage.getItem('sa7.predictorName')).toBe('أبو خالد');
    // the look is asked again: the card says the entry, and the window keeps its name and its words (seen in Chrome: it turned into «عدّل اسمك»)
    await waitFor(() => expect(looks().length).toBe(2));
    expect((await (await item()).findByRole('status')).textContent).toBe('✓ أنت مسجّل في القرعة باسم «أبو خالد».');
    expect(screen.getByRole('dialog').getAttribute('aria-labelledby')).toBeTruthy();
    expect(screen.getByRole('dialog', { name: 'سجّل في القرعة' })).toBeTruthy();
    expect(status.querySelector('p')?.textContent).toBe('✓ تم تسجيلك في القرعة باسم «أبو خالد».');
    fireEvent.click(sheet.getByRole('button', { name: 'إغلاق' }));
    const entered = await item();
    expect((await entered.findByRole('status')).textContent).toBe('✓ أنت مسجّل في القرعة باسم «أبو خالد».');
    expect(entered.queryByRole('button', { name: 'سجّل في القرعة' })).toBeNull();
  });

  it('the name kept in this browser is offered; an entry\'s name is changed by sending again', async () => {
    localStorage.setItem('sa7.predictorName', 'سالم العبسي');
    openHome();
    fireEvent.click((await item()).getByRole('button', { name: 'سجّل في القرعة' }));
    let sheet = within(await screen.findByRole('dialog'));
    expect((sheet.getByLabelText('اسمك') as HTMLInputElement).value).toBe('سالم العبسي');
    expect((sheet.getByRole('button', { name: 'سجّلني في القرعة' }) as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(sheet.getByRole('button', { name: 'إغلاق' }));
    expect(sent('/api/cards/raffle/enter')).toEqual([]);

    // entered already under another name: that name, not the browser's
    look = () => json(active([raffle({ entry: { name: 'أبو خالد', enteredAt: iso(SERVER) } })]));
    enter = (b) => json({ ok: true, created: false, raffle: raffle({ entry: { name: b.name as string, enteredAt: iso(SERVER) } }) });
    await askAgain();
    const li = await item();
    fireEvent.click(await li.findByRole('button', { name: 'عدّل الاسم' }));
    sheet = within(await screen.findByRole('dialog', { name: 'عدّل اسمك في القرعة' }));
    expect((sheet.getByLabelText('اسمك') as HTMLInputElement).value).toBe('أبو خالد');
    fireEvent.change(sheet.getByLabelText('اسمك'), { target: { value: 'خالد اليمني' } });
    fireEvent.click(sheet.getByRole('button', { name: 'احفظ الاسم' }));
    expect((await sheet.findByRole('status')).querySelector('p')?.textContent).toBe('✓ عُدّل اسمك في القرعة باسم «خالد اليمني».');
    expect(sent('/api/cards/raffle/enter').map((c) => c.body?.name)).toEqual(['خالد اليمني']);
  });

  it('refused by the server: said in its words, nothing kept, no button to send again', async () => {
    for (const [reason, words] of [
      ['closed', 'أُغلق التسجيل في هذه القرعة.'],
      ['not_open', 'لم يبدأ التسجيل في هذه القرعة بعد.'],
      ['gone', 'انتهت هذه القرعة.'],
      ['repeat', 'ربحت كرتاً مجانياً مؤخراً، فلا يُفتح لك التسجيل في هذه القرعة.'],
    ] as const) {
      enter = () => json({ ok: false, reason, raffle: null });
      openHome();
      fireEvent.click((await item()).getByRole('button', { name: 'سجّل في القرعة' }));
      const sheet = within(await screen.findByRole('dialog'));
      fireEvent.change(sheet.getByLabelText('اسمك'), { target: { value: 'أبو خالد' } });
      fireEvent.click(sheet.getByRole('button', { name: 'سجّلني في القرعة' }));
      expect((await sheet.findByRole('alert')).textContent, reason).toBe(words);
      expect(sheet.queryByRole('button', { name: 'سجّلني في القرعة' })).toBeNull();
      expect(sheet.queryByRole('status')).toBeNull();
      expect(localStorage.getItem('sa7.predictorName')).toBeNull();
      cleanup();
    }
  });

  it('an error from the server is said, and the name may be sent again', async () => {
    enter = () => json({ error: { code: 'RATE_LIMITED', message: 'طلبات كثيرة، انتظر قليلاً ثم حاول.', details: null } }, 429);
    openHome();
    fireEvent.click((await item()).getByRole('button', { name: 'سجّل في القرعة' }));
    const sheet = within(await screen.findByRole('dialog'));
    fireEvent.change(sheet.getByLabelText('اسمك'), { target: { value: 'أبو خالد' } });
    fireEvent.click(sheet.getByRole('button', { name: 'سجّلني في القرعة' }));
    expect((await sheet.findByRole('alert')).textContent).toBe('طلبات كثيرة، انتظر قليلاً ثم حاول.');
    expect((sheet.getByRole('button', { name: 'سجّلني في القرعة' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('inside the network\'s sign-in window nothing is entered: «افتح الاستراحة من Safari أو Chrome» instead (ق-12.6)', async () => {
    sessionStorage.setItem('sa7.src', 'hs');
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148');
    openHome();
    fireEvent.click((await item()).getByRole('button', { name: 'سجّل في القرعة' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'افتح الاستراحة من Safari أو Chrome' }));
    expect(sheet.getByText(/لتسجّل توقعك أو تدخل القرعة وتحفظ كروتك افتح الاستراحة من Safari أو Chrome\./)).toBeTruthy();
    expect(sheet.queryByLabelText('اسمك')).toBeNull();
    expect(sent('/api/cards/raffle/enter')).toEqual([]);
  });
});

describe('what a raffle says to this phone', () => {
  it('not open yet (ق-11.141): one line, its name and when its registration opens; no announcement, no prize, no way in; a daily one between two rounds the same', async () => {
    look = () => json(active([raffle({ state: 'soon', openAt: at('20:00'), closeAt: at('23:00') }), raffle({ roundId: null, raffleId: 9, key: 'f9', title: 'قرعة اليوم', note: null, state: 'soon', openAt: at('08:00', 17), closeAt: at('21:00', 17) })]));
    openHome();
    const li = await item();
    expect(li.getByRole('paragraph').textContent).toBe('🗓️«🎉 قرعة الخميس الكبرى 🎁»: يبدأ التسجيل اليوم 8:00 م');
    expect(li.queryByRole('heading')).toBeNull();
    expect(li.queryByLabelText('إعلان القرعة')).toBeNull();
    expect(li.queryByText(/الجائزة/)).toBeNull();
    expect(li.queryByText(/قريباً|يُغلق/)).toBeNull();
    expect(li.queryByRole('button')).toBeNull();
    const daily = await item('قرعة اليوم');
    expect(daily.getByRole('paragraph').textContent).toBe('🗓️«قرعة اليوم»: يبدأ التسجيل غداً 8:00 ص');
    expect(daily.queryByRole('button')).toBeNull();
  });

  it('kept out by a card won lately (ق-11.118): when it was won and from when a raffle may be entered again, with the way to «كروتي»; a card of this line\'s other phone: no number, no link', async () => {
    look = () => json(active([raffle({ blocked: { earlier: { code: '48217731', method: 'lucky', wonAt: at('21:10', 14) }, againAt: at('21:10', 21) } })]));
    openHome();
    let li = await item();
    expect(li.getByText('ربحت كرتاً مجانياً 14 ديسمبر 9:10 م، فلا يُفتح لك التسجيل في هذه القرعة. يحق لك دخول قرعة جديدة من 21 ديسمبر 9:10 م.')).toBeTruthy();
    expect(li.getByRole('link', { name: 'افتح كروتي' }).getAttribute('href')).toBe('/my-cards');
    expect(li.queryByRole('button', { name: 'سجّل في القرعة' })).toBeNull();
    // the card's number is not written in the raffle's card: it is in «كروتي»
    expect((await screen.findByRole('region', { name: 'القرعة' })).textContent).not.toContain('48217731');
    cleanup();
    look = () => json(active([raffle({ blocked: { earlier: { code: null, method: 'raffle', wonAt: at('21:10', 14) }, againAt: at('21:10', 21) } })]));
    openHome();
    li = await item();
    expect(li.getByText('صُرف كرت لهذا الخط 14 ديسمبر 9:10 م، فلا يُفتح لك التسجيل في هذه القرعة. يحق لك دخول قرعة جديدة من 21 ديسمبر 9:10 م.')).toBeTruthy();
    expect(li.queryByRole('link')).toBeNull();
    cleanup();
    // a round to come stays one line: being held back is said when its registration opens (ق-11.141)
    look = () => json(active([raffle({ state: 'soon', openAt: at('20:00'), blocked: { earlier: { code: '48217731', method: 'lucky', wonAt: at('21:10', 14) }, againAt: at('21:10', 21) } })]));
    openHome();
    li = await item();
    expect(li.queryByText(/ربحت كرتاً/)).toBeNull();
    expect(li.queryByRole('link')).toBeNull();
    expect(li.getByText(/يبدأ التسجيل اليوم 8:00 م/)).toBeTruthy();
  });

  it('closed and waiting for the draw: said; to the one who entered, with his name', async () => {
    look = () => json(active([raffle({ state: 'waiting', closeAt: at('17:00') }), raffle({ roundId: 4, key: 'r4', title: 'قرعة ثانية', state: 'waiting', closeAt: at('17:30'), entry: { name: 'أبو خالد', enteredAt: at('10:00') } })]));
    openHome();
    const li = await item();
    expect(li.getByText('أُغلق التسجيل اليوم 5:00 م: بانتظار السحب.')).toBeTruthy();
    // the announcement and the prize are the open registration's alone (ق-11.141)
    expect(li.queryByLabelText('إعلان القرعة')).toBeNull();
    expect(li.queryByText(/الجائزة/)).toBeNull();
    expect(li.queryByRole('button')).toBeNull();
    expect(li.queryByText(/أنت مسجّل/)).toBeNull();
    const mine = await item('قرعة ثانية');
    expect((await screen.findByText(/تظهر النتيجة هنا بعد السحب/)).textContent).toBe('أنت مسجّل باسم «أبو خالد». تظهر النتيجة هنا بعد السحب.');
    expect(mine.queryByRole('button')).toBeNull();
  });

  it('drawn: the winners by name as the owner shows them; nothing more for a phone that did not enter', async () => {
    look = () => json(active([raffle({ state: 'drawn', winnerNames: ['أبو خالد', 'سالم ع.', 'Ali <i>x</i>'] })]));
    openHome();
    const li = await item();
    expect(li.getByText('ظهرت النتيجة')).toBeTruthy();
    const names = within(li.getByRole('list', { name: 'الفائزون في القرعة' })).getAllByRole('listitem');
    expect(names.map((n) => n.textContent)).toEqual(['أبو خالد', 'سالم ع.', 'Ali <i>x</i>']);
    expect(names[2]?.querySelector('i')).toBeNull();
    expect(li.queryByRole('button')).toBeNull();
    expect(li.queryByText(/لم يحالفك|مبروك/)).toBeNull();
    expect(li.queryByText(/أُغلق التسجيل|يُغلق التسجيل|يبدأ التسجيل/)).toBeNull();
    // drawn with no name shown (the owner's hours are over, or he hid them): no winners' box
    cleanup();
    look = () => json(active([raffle({ state: 'drawn', entry: { name: 'ياسر', enteredAt: at('10:00') }, verdict: 'lost' })]));
    openHome();
    const lost = await item();
    expect(lost.queryByRole('list', { name: 'الفائزون في القرعة' })).toBeNull();
    expect(lost.getByText('لم يحالفك الحظ هذه المرة. بالتوفيق في القرعة القادمة.')).toBeTruthy();
  });

  it('the winner: «مبروك» opens his cards, each with "نسخ الكرت"; shown, they count as seen; «افتح كروتي» from the card and from the window', async () => {
    const cards = [
      { id: 11, code: '48217731', wonAt: at('21:00') },
      { id: 12, code: '48217732', wonAt: at('21:00') },
    ];
    look = () => json(active([raffle({ state: 'drawn', entry: { name: 'أبو خالد', enteredAt: at('10:00') }, verdict: 'won', cards, winnerNames: ['أبو خالد'] })]));
    const router = openHome();
    const li = await item();
    expect(li.getByRole('link', { name: 'افتح كروتي' }).getAttribute('href')).toBe('/my-cards');
    // the numbers are not in the card of the home page: in the window, and in «كروتي»
    expect((await screen.findByRole('region', { name: 'القرعة' })).textContent).not.toContain('4821773');
    expect(sent('/api/cards/seen')).toEqual([]);
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/cards/mine').length).toBe(1));
    const minesBefore = 1;
    fireEvent.click(li.getByRole('button', { name: 'مبروك! فزت في القرعة: اعرض كروتك' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'مبروك! فزت في القرعة' }));
    expect(sheet.getByText('لك كرتان: أدخل كل كرت منها في صفحة دخول الشبكة.')).toBeTruthy();
    expect(within(sheet.getByRole('list', { name: 'كروتك' })).getAllByRole('listitem').map((x) => x.textContent)).toEqual(['الكرت 1 من 248217731نسخ الكرت', 'الكرت 2 من 248217732نسخ الكرت']);
    expect(sheet.getByText('تبقى كروتك محفوظة في «كروتي».')).toBeTruthy();
    await waitFor(() => expect(sent('/api/cards/seen').map((c) => c.body)).toEqual([{ deviceId: readDevice().id, ids: [11, 12] }]));
    // seen now: «كروتي» is asked again, so the congratulations panel does not come for them
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/cards/mine').length).toBe(minesBefore + 1));
    expect(sheet.queryByLabelText('اسمك')).toBeNull();
    fireEvent.click(sheet.getByRole('link', { name: 'افتح كروتي' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'كروتي' })).toBeTruthy();
    expect(router.state.location.pathname).toBe('/my-cards');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('the draw comes while the page is open: «كروتي» is asked again at once, so the top bar\'s ticket and the home page\'s strip show the cards; not asked again for cards already known', async () => {
    const mines = () => calls.filter((c) => c.url === '/api/cards/mine').length;
    const entry = { name: 'أبو خالد', enteredAt: at('10:00') };
    const won = raffle({ state: 'drawn', entry, verdict: 'won', cards: [{ id: 11, code: '48217731', wonAt: at('21:00') }, { id: 12, code: '48217732', wonAt: at('21:00') }] });
    look = () => json(active([raffle({ entry })]));
    openHome();
    await item();
    await waitFor(() => expect(mines()).toBe(1));
    expect(screen.queryByRole('region', { name: 'كروتي' })).toBeNull();
    // the same answer again: nothing new for «كروتي»
    await askAgain();
    await new Promise((r) => setTimeout(r, 30));
    expect(mines()).toBe(1);
    look = () => json(active([won]));
    mine = () => json({ keepDays: 30, items: won.cards.map((c) => ({ ...c, method: 'raffle', match: null, raffle: won.title, prize: 11, seen: false })) });
    await askAgain();
    await waitFor(() => expect(mines()).toBe(2));
    expect((await screen.findByRole('region', { name: 'كروتي' })).textContent).toBe('لديك كرتان في «كروتي»افتح كروتي');
    expect(within(screen.getByRole('banner')).getByRole('link', { name: 'كروتي: كرتان' })).toBeTruthy();
    // the look asked again, a later answer with the same cards: «كروتي» is left alone
    look = () => json(active([won], SERVER + 5000));
    await askAgain();
    await waitFor(() => expect(looks().length).toBe(4));
    await new Promise((r) => setTimeout(r, 30));
    expect(mines()).toBe(2);
    // the raffle leaves the card (its days are over): no card is new, «كروتي» is left alone
    look = () => json(active([]));
    await askAgain();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'القرعة' })).toBeNull());
    await new Promise((r) => setTimeout(r, 30));
    expect(mines()).toBe(2);
    cleanup();
    // a page opened after the draw: the cards are known from its first answer, one look of «كروتي» as on every page
    look = () => json(active([won]));
    calls = [];
    openHome();
    await item();
    await screen.findByRole('region', { name: 'كروتي' });
    await new Promise((r) => setTimeout(r, 30));
    expect(mines()).toBe(1);
  });

  it('one card: said in the singular; a win of this line\'s other phone: told, without a number', async () => {
    look = () => json(active([raffle({ state: 'drawn', perWinner: 1, entry: { name: 'أبو خالد', enteredAt: at('10:00') }, verdict: 'won', cards: [{ id: 11, code: '48217731', wonAt: at('21:00') }] })]));
    openHome();
    fireEvent.click((await item()).getByRole('button', { name: 'مبروك! فزت في القرعة: اعرض كرتك' }));
    const sheet = within(await screen.findByRole('dialog'));
    expect(sheet.getByText('كرتك المجاني: أدخله في صفحة دخول الشبكة.')).toBeTruthy();
    expect(sheet.getByText('يبقى كرتك محفوظاً في «كروتي».')).toBeTruthy();
    expect(sheet.getAllByRole('button', { name: 'نسخ الكرت' })).toHaveLength(1);
    cleanup();
    for (const [perWinner, words] of [[1, 'فاز هذا الخط في القرعة، وصُرف كرته لجهازه.'], [2, 'فاز هذا الخط في القرعة، وصُرفت كروته لجهازه.']] as const) {
      look = () => json(active([raffle({ state: 'drawn', perWinner, entry: { name: 'أبو خالد', enteredAt: at('10:00') }, verdict: 'won', cards: [] })]));
      openHome();
      const li = await item();
      expect(li.getByText(words)).toBeTruthy();
      expect(li.queryByRole('button')).toBeNull();
      expect(li.queryByRole('link')).toBeNull();
      cleanup();
    }
  });

  it('cancelled: one line to the one who entered, with no announcement, no prize and no way in', async () => {
    look = () => json(active([raffle({ state: 'cancelled', closeAt: at('17:00'), entry: { name: 'أبو خالد', enteredAt: at('10:00') } })]));
    openHome();
    const el = await itemEl();
    const li = within(el);
    expect(el.textContent).toBe('🎉 قرعة الخميس الكبرى 🎁 · اليوم 5:00 مأُلغيت هذه القرعة.');
    expect(li.queryByRole('heading')).toBeNull();
    expect(li.queryByLabelText('إعلان القرعة')).toBeNull();
    expect(li.queryByRole('button')).toBeNull();
  });
});

describe('a light card after the draw (T141.5; ق-11.139 to ق-11.142, the owner\'s report of 2026-12-19)', () => {
  const NAMES8 = ['عمر', 'خالد الحميري', 'ريم', 'أبو علي', 'سامي', 'منى', 'عادل', 'جميل'];
  const tonight = (more: Partial<SubRaffle> = {}) => raffle({ roundId: 8, key: 'r8', title: '🎉 قرعة اليوم اليومية', state: 'drawn', closeAt: at('21:00', 18), winners: 8, perWinner: 1, winnerNames: NAMES8, ...more });
  const tomorrow = raffle({ roundId: null, key: 'f1', title: '🎉 قرعة اليوم اليومية', state: 'soon', openAt: at('08:00', 19), closeAt: at('21:00', 19), winners: 8, perWinner: 1 });
  const yesterdayWon = raffle({ roundId: 7, key: 'r7', title: '🎉 قرعة اليوم اليومية', state: 'drawn', closeAt: at('21:00', 17), winners: 8, perWinner: 1, entry: { name: 'فارس', enteredAt: at('10:00', 17) }, verdict: 'won', cards: [{ id: 21, code: '48217731', wonAt: at('21:00', 17) }] });
  const SERVER_NIGHT = Date.parse('2026-12-18T18:05:00Z'); // 18 December, 21:05 in Yemen

  it('the report: last night\'s result is its name, the phone\'s line and the names, and tomorrow\'s round one line under it; yesterday\'s win one line; no announcement and no prize anywhere', async () => {
    look = () => json(active([tonight(), yesterdayWon, tomorrow], SERVER_NIGHT));
    openHome();
    const c = await card();
    const rows = (await c.findAllByRole('listitem')).filter((x) => x.parentElement?.getAttribute('aria-label') === 'القرعات');
    expect(rows).toHaveLength(2);
    const result = within(rows[0] as HTMLElement);
    expect(result.getByRole('heading', { level: 3 }).textContent).toBe('🎉 قرعة اليوم اليومية');
    expect(result.getByText('ظهرت النتيجة')).toBeTruthy();
    // six names, then all of them
    const names = () => within(result.getByRole('list', { name: 'الفائزون في القرعة' })).getAllByRole('listitem').map((x) => x.textContent);
    expect(names()).toEqual(NAMES8.slice(0, 6));
    fireEvent.click(result.getByRole('button', { name: 'عرض الكل (8)' }));
    expect(names()).toEqual(NAMES8);
    expect(result.queryByRole('button', { name: /عرض الكل/ })).toBeNull();
    // tomorrow's round under it: one line, no name or announcement again
    expect(result.getByText('الجولة القادمة: يبدأ التسجيل غداً 8:00 ص')).toBeTruthy();
    expect(rows[0]?.textContent?.match(/قرعة اليوم اليومية/g)).toHaveLength(1);
    // yesterday's win: one line, with the card behind its button
    const mine = within(rows[1] as HTMLElement);
    expect(mine.queryByRole('heading')).toBeNull();
    expect(rows[1]?.querySelector('p')?.textContent).toBe('🎉 قرعة اليوم اليومية · 17 ديسمبر 9:00 م');
    expect(mine.getByRole('button', { name: 'مبروك! فزت في القرعة: اعرض كرتك' })).toBeTruthy();
    expect(mine.getByRole('link', { name: 'افتح كروتي' })).toBeTruthy();
    expect(mine.queryByRole('list')).toBeNull();
    // nowhere: the announcement, the prize, the number of the card
    const all = c.getByRole('list', { name: 'القرعات' }).textContent ?? '';
    for (const gone of ['سحب على 5 كروت', 'الجائزة', '48217731']) expect(all, gone).not.toContain(gone);
    expect(c.queryByLabelText('إعلان القرعة')).toBeNull();
  });

  it('six names or fewer: no «عرض الكل»; one who lost is told so in the result', async () => {
    look = () => json(active([tonight({ winnerNames: NAMES8.slice(0, 6), entry: { name: 'ياسر', enteredAt: at('10:00', 18) }, verdict: 'lost' })], SERVER_NIGHT));
    openHome();
    const li = await item('🎉 قرعة اليوم اليومية');
    expect(within(li.getByRole('list', { name: 'الفائزون في القرعة' })).getAllByRole('listitem')).toHaveLength(6);
    expect(li.queryByRole('button')).toBeNull();
    expect(li.getByText('لم يحالفك الحظ هذه المرة. بالتوفيق في القرعة القادمة.')).toBeTruthy();
  });

  it('a result told to this phone alone (no names): one line; one who lost while no names are shown is told so in it', async () => {
    look = () => json(active([tonight({ winnerNames: [], entry: { name: 'ياسر', enteredAt: at('10:00', 18) }, verdict: 'lost' })], SERVER_NIGHT));
    openHome();
    const el = await itemEl('🎉 قرعة اليوم اليومية');
    expect(el.textContent).toBe('🎉 قرعة اليوم اليومية · اليوم 9:00 ملم يحالفك الحظ هذه المرة. بالتوفيق في القرعة القادمة.');
    expect(within(el).queryByRole('heading')).toBeNull();
  });

  it('a round to come of another raffle stands on its own; the next round goes under the first row of its raffle, not under an open one\'s neighbour', async () => {
    const eid = raffle({ roundId: 30, raffleId: 5, key: 'r30', title: 'قرعة العيد 🌙', state: 'soon', openAt: at('08:00', 21) });
    const other = raffle({ roundId: 9, raffleId: 2, key: 'r9', title: 'قرعة مفتوحة' });
    look = () => json(active([other, tonight(), yesterdayWon, tomorrow, eid], SERVER_NIGHT));
    openHome();
    const c = await card();
    const rows = (await c.findAllByRole('listitem')).filter((x) => x.parentElement?.getAttribute('aria-label') === 'القرعات');
    expect(rows.map((x) => x.getAttribute('aria-label'))).toEqual(['قرعة مفتوحة', '🎉 قرعة اليوم اليومية', '🎉 قرعة اليوم اليومية', 'قرعة العيد 🌙']);
    expect(rows[0]?.textContent).not.toContain('الجولة القادمة');
    expect(rows[1]?.textContent).toContain('الجولة القادمة: يبدأ التسجيل غداً 8:00 ص');
    expect(rows[2]?.textContent).not.toContain('الجولة القادمة');
    expect(rows[3]?.textContent).toBe('🗓️«قرعة العيد 🌙»: يبدأ التسجيل 21 ديسمبر 8:00 ص');
    // the open one keeps everything: the announcement, the prize, the way in
    expect(within(rows[0] as HTMLElement).getByLabelText('إعلان القرعة')).toBeTruthy();
    expect(within(rows[0] as HTMLElement).getByText(/الجائزة/)).toBeTruthy();
    expect(within(rows[0] as HTMLElement).getByRole('button', { name: 'سجّل في القرعة' })).toBeTruthy();
  });

  it('with only its winner\'s line left, a daily raffle\'s next round goes under that line', async () => {
    look = () => json(active([yesterdayWon, tomorrow], SERVER_NIGHT));
    openHome();
    const c = await card();
    const rows = (await c.findAllByRole('listitem')).filter((x) => x.parentElement?.getAttribute('aria-label') === 'القرعات');
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain('الجولة القادمة: يبدأ التسجيل غداً 8:00 ص');
  });
});

describe('the card closed with its «×» (T141.6; ق-11.145 to ق-11.147)', () => {
  const NAMES = ['عمر', 'خالد الحميري'];
  const DAILY = '🎉 قرعة اليوم اليومية';
  const tonight = (more: Partial<SubRaffle> = {}) => raffle({ roundId: 8, key: 'r8', title: DAILY, state: 'drawn', closeAt: at('21:00', 18), winnerNames: NAMES, ...more });
  const next = raffle({ roundId: null, key: 'f1', title: DAILY, state: 'soon', openAt: at('08:00', 19), closeAt: at('21:00', 19) });
  const round9 = (more: Partial<SubRaffle> = {}) => raffle({ roundId: 9, key: 'r9', title: DAILY, state: 'open', openAt: at('08:00', 19), closeAt: at('21:00', 19), ...more });
  const me = { name: 'فارس', enteredAt: at('10:00', 19) };
  const closeButton = async () => (await card()).getByRole('button', { name: 'إخفاء القرعة من الرئيسية' });
  const gone = () => expect(screen.queryByRole('region', { name: 'القرعة' })).toBeNull();
  /** The look asked again, and time for the page to follow it. */
  const nextLook = async (raffles: SubRaffle[]) => {
    look = () => json(active(raffles));
    await askAgain();
    await new Promise((r) => setTimeout(r, 30));
  };

  it('what a closed card remembers, and what is news to it: a registration that opened, a result, a round called off; never one that only closed or one to come', () => {
    expect(hideToken(tonight())).toBe('r8:drawn');
    expect(hideToken(next)).toBe('f1:soon');
    const closed = ['r8:drawn', 'f1:soon'];
    // not closed: never hidden, whatever shows
    expect(staysHidden([tonight(), next], [])).toBe(false);
    expect(staysHidden([next], [])).toBe(false);
    // what it showed, or less
    expect(staysHidden([tonight(), next], closed)).toBe(true);
    expect(staysHidden([next], closed)).toBe(true);
    expect(staysHidden([], closed)).toBe(true);
    // the next round opened
    expect(staysHidden([round9(), tonight()], closed)).toBe(false);
    // a round to come or one that waits, never seen before: not news
    expect(staysHidden([raffle({ roundId: null, key: 'f2', state: 'soon' })], closed)).toBe(true);
    expect(staysHidden([round9({ state: 'waiting' })], closed)).toBe(true);
    // each state of a round is its own: the result of a round closed while open, a round called off
    expect(staysHidden([round9()], ['r9:open'])).toBe(true);
    expect(staysHidden([round9({ state: 'waiting' })], ['r9:open'])).toBe(true);
    expect(staysHidden([round9({ state: 'drawn' })], ['r9:open'])).toBe(false);
    expect(staysHidden([round9({ state: 'cancelled' })], ['r9:open'])).toBe(false);
    expect(staysHidden([round9({ state: 'drawn' })], ['r9:open', 'r9:drawn'])).toBe(true);
    expect(staysHidden([round9({ state: 'cancelled' })], ['r9:cancelled'])).toBe(true);
    // one row of news among rows that are not
    expect(staysHidden([tonight(), next, raffle({ roundId: 4, key: 'r4' })], closed)).toBe(false);
  });

  it('the «×» is in the card\'s head, after its name; pressed, the card goes and a line with «تراجع» stands in its place; «تراجع» brings it back as it was', async () => {
    look = () => json(active([raffle(), raffle({ roundId: 4, raffleId: 2, key: 'r4', title: 'قرعة الجمعة', state: 'waiting' })]));
    openHome();
    const x = await closeButton();
    const head = screen.getByRole('heading', { level: 2, name: 'القرعة' });
    expect(x.parentElement).toBe(head.parentElement);
    expect(head.compareDocumentPosition(x) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(x.getAttribute('type')).toBe('button');
    fireEvent.click(x);
    gone();
    expect(raffleHidden()).toEqual(['r3:open', 'r4:waiting']);
    const line = screen.getByRole('status');
    expect(line.textContent).toBe('أُخفيت القرعة من الرئيسية.تراجع');
    // nothing was sent for it
    expect(calls.filter((c) => c.method !== 'GET')).toEqual([]);
    fireEvent.click(within(line).getByRole('button', { name: 'تراجع' }));
    expect(screen.queryByRole('status')).toBeNull();
    expect(raffleHidden()).toEqual([]);
    expect('raffleHidden' in readDevice()).toBe(false);
    expect(await (await item()).findByRole('button', { name: 'سجّل في القرعة' })).toBeTruthy();
    expect((await card()).getByRole('listitem', { name: 'قرعة الجمعة' })).toBeTruthy();
  });

  it('the way back is for the visit of the closing: after another page, and on the next visits, nothing stands in the card\'s place; the look goes on', async () => {
    const router = openHome();
    fireEvent.click(await closeButton());
    expect(screen.getByRole('status')).toBeTruthy();
    await act(() => router.navigate('/more'));
    await screen.findByRole('heading', { level: 1, name: 'المزيد' });
    await act(() => router.navigate('/'));
    await waitFor(() => expect(looks().length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 30));
    gone();
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.queryByRole('button', { name: 'تراجع' })).toBeNull();
    cleanup();
    calls = [];
    openHome();
    await waitFor(() => expect(looks()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 30));
    gone();
    expect(screen.queryByRole('status')).toBeNull();
    // the same answer again: still closed, and still asked
    await askAgain();
    await waitFor(() => expect(looks()).toHaveLength(2));
    gone();
    expect(raffleHidden()).toEqual(['r3:open']);
  });

  it('tonight\'s result closed with the next round\'s line: away until that round\'s registration opens; then the closing is forgotten', async () => {
    look = () => json(active([tonight(), next]));
    openHome();
    await (await item(DAILY)).findByText('الجولة القادمة:', { exact: false });
    fireEvent.click(await closeButton());
    expect(raffleHidden()).toEqual(['r8:drawn', 'f1:soon']);
    cleanup();
    openHome();
    await waitFor(() => expect(looks().length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 30));
    gone();
    // the result's hours end and the next round's line is all there is: still not news
    await nextLook([next]);
    gone();
    // the morning: the registration opens
    await nextLook([round9(), tonight()]);
    expect(await (await card()).findByRole('button', { name: 'سجّل في القرعة' })).toBeTruthy();
    expect((await card()).getAllByRole('listitem', { name: DAILY })).toHaveLength(2);
    await waitFor(() => expect(raffleHidden()).toEqual([]));
    // from here as on a phone that never closed: the registration closes, and the card stays
    await nextLook([round9({ state: 'waiting' }), tonight()]);
    expect((await card()).getAllByText('بانتظار السحب', { exact: false }).length).toBeGreaterThan(0);
    await nextLook([next]);
    expect((await card()).getByRole('listitem', { name: DAILY })).toBeTruthy();
  });

  it('entered, then closed to browse: the registration closing changes nothing; the result brings the card back, and a winner\'s cards reach «كروتي» all the same', async () => {
    look = () => json(active([round9({ entry: me })]));
    openHome();
    await (await item(DAILY)).findByText('أنت مسجّل في القرعة', { exact: false });
    fireEvent.click(await closeButton());
    await act(() => client.invalidateQueries({ queryKey: ['cards', 'mine'] }));
    await nextLook([round9({ state: 'waiting', entry: me })]);
    gone();
    expect(raffleHidden()).toEqual(['r9:open']);
    // closed, it asks as often as an open card would: that is how the result is known
    expect(refreshEvery(client.getQueryData(['cards', 'raffle']))).toBe(WAITING_EVERY_MS);
    const mineBefore = calls.filter((c) => c.url === '/api/cards/mine').length;
    mine = () => json({ keepDays: 30, items: [{ id: 31, code: '48217731', method: 'raffle', match: null, raffle: DAILY, wonAt: at('21:00', 19), seen: false }] });
    await nextLook([round9({ state: 'drawn', entry: me, verdict: 'won', cards: [{ id: 31, code: '48217731', wonAt: at('21:00', 19) }], winnerNames: ['فارس'] })]);
    expect(await (await item(DAILY)).findByRole('button', { name: /مبروك/ })).toBeTruthy();
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/cards/mine').length).toBeGreaterThan(mineBefore));
    expect(await within(screen.getByRole('banner')).findByRole('link', { name: 'كروتي: كرت واحد' })).toBeTruthy();
    await waitFor(() => expect(raffleHidden()).toEqual([]));
  });

  it('a winner who closes his result still has his card: the ticket, the strip and «كروتي» are not touched', async () => {
    mine = () => json({ keepDays: 30, items: [{ id: 31, code: '48217731', method: 'raffle', match: null, raffle: DAILY, wonAt: at('21:00', 18), seen: true }] });
    look = () => json(active([tonight({ entry: me, verdict: 'won', cards: [{ id: 31, code: '48217731', wonAt: at('21:00', 18) }] })]));
    const router = openHome();
    fireEvent.click(await closeButton());
    gone();
    expect(within(screen.getByRole('banner')).getByRole('link', { name: 'كروتي: كرت واحد' })).toBeTruthy();
    expect(screen.getByRole('region', { name: 'كروتي' }).textContent).toContain('لديك كرت واحد');
    await act(() => router.navigate('/my-cards'));
    expect(await screen.findByText('48217731')).toBeTruthy();
  });

  it('a round called off after it was entered brings the card back; closed on that line, it stays away', async () => {
    look = () => json(active([round9({ entry: me })]));
    openHome();
    fireEvent.click(await closeButton());
    await nextLook([round9({ state: 'cancelled', entry: me })]);
    const li = await item(DAILY);
    expect(li.getByText('أُلغيت', { exact: false })).toBeTruthy();
    await waitFor(() => expect(raffleHidden()).toEqual([]));
    fireEvent.click(await closeButton());
    expect(raffleHidden()).toEqual(['r9:cancelled']);
    await nextLook([round9({ state: 'cancelled', entry: me })]);
    gone();
  });

  it('the hotspot\'s link opens a closed card, once: it can be closed again on the same visit', async () => {
    setRaffleHidden(['r3:open']);
    Element.prototype.scrollIntoView = () => undefined;
    window.history.replaceState(null, '', '/#raffle');
    openHome();
    expect(await (await item()).findByRole('button', { name: 'سجّل في القرعة' })).toBeTruthy();
    await waitFor(() => expect(raffleHidden()).toEqual([]));
    fireEvent.click(await closeButton());
    gone();
    // an answer that differs, with the link still in the address: still closed
    await nextLook([raffle({ note: 'نص آخر' })]);
    gone();
    expect(raffleHidden()).toEqual(['r3:open']);
    cleanup();
    // another link of the hotspot does not open it
    window.history.replaceState(null, '', '/#predict');
    openHome();
    await waitFor(() => expect(looks().length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 30));
    gone();
    expect(raffleHidden()).toEqual(['r3:open']);
  });

  it('closed or opened in another tab of the portal: this one follows, without a way back of its own', async () => {
    openHome();
    await closeButton();
    act(() => setRaffleHidden(['r3:open']));
    gone();
    expect(screen.queryByRole('status')).toBeNull();
    act(() => setRaffleHidden([]));
    // closed here and taken back, then closed there: the way back was this tab's closing's alone
    fireEvent.click(await closeButton());
    fireEvent.click(screen.getByRole('button', { name: 'تراجع' }));
    expect(await closeButton()).toBeTruthy();
    act(() => setRaffleHidden(['r3:open']));
    gone();
    expect(screen.queryByRole('status')).toBeNull();    // a tab with an older answer closes what this one has news about: the card stays, and that closing is over
    act(() => setRaffleHidden([]));
    await closeButton();
    act(() => setRaffleHidden(['r2:drawn']));
    expect(await closeButton()).toBeTruthy();
    await waitFor(() => expect(raffleHidden()).toEqual([]));
  });

  it('closed, the card does not count the seconds', async () => {
    openHome();
    fireEvent.click(await closeButton());
    const ticks = vi.spyOn(window, 'setInterval');
    cleanup();
    openHome();
    await waitFor(() => expect(looks().length).toBeGreaterThan(1));
    await new Promise((r) => setTimeout(r, 30));
    expect(ticks.mock.calls.filter((c) => c[1] === 1000)).toEqual([]);
  });

  it('what is kept: rows as the card writes them, each once; none: the key is gone; nothing written when nothing changed; odd things in the storage passed over; gone with «امسح بياناتي»', () => {
    expect(RAFFLE_HIDDEN_MAX).toBe(60);
    setRaffleHidden(['r8:drawn', 'f1:soon', 'r8:drawn', 'x', 'r8', 'R8:drawn', 'r8:drawn ', ' r8:drawn', 'xr8:drawn', 'r:drawn', '<b>:open', '']);
    expect(readDevice().raffleHidden).toEqual(['r8:drawn', 'f1:soon']);
    const set = vi.spyOn(Storage.prototype, 'setItem');
    setRaffleHidden(['r8:drawn', 'f1:soon']);
    expect(set).not.toHaveBeenCalled();
    setRaffleHidden(['f1:soon', 'r8:drawn']);
    expect(set).toHaveBeenCalledTimes(1);
    set.mockRestore();
    expect(raffleHidden()).toEqual(['f1:soon', 'r8:drawn']);
    updateDevice((d) => ({ ...d, favorites: ['a'], raffleHidden: ['r1:open', 7, null, 'nope', ['r3:open'], 'r2:drawn'] }));
    expect(raffleHidden()).toEqual(['r1:open', 'r2:drawn']);
    updateDevice((d) => ({ ...d, raffleHidden: 'r1:open' }));
    expect(raffleHidden()).toEqual([]);
    const many = Array.from({ length: RAFFLE_HIDDEN_MAX + 5 }, (_, i) => `r${i + 1}:drawn`);
    setRaffleHidden(many);
    expect(readDevice().raffleHidden).toEqual(many.slice(-RAFFLE_HIDDEN_MAX));
    expect(raffleHidden()).toEqual(many.slice(-RAFFLE_HIDDEN_MAX));
    updateDevice((d) => ({ ...d, raffleHidden: many }));
    expect(raffleHidden()).toEqual(many.slice(-RAFFLE_HIDDEN_MAX));
    setRaffleHidden([]);
    expect(readDevice()).toMatchObject({ favorites: ['a'] });
    expect('raffleHidden' in readDevice()).toBe(false);
    setRaffleHidden(['r1:open']);
    clearDevice();
    expect(raffleHidden()).toEqual([]);
  });
});

describe('the hotspot\'s link lands on «القرعة»', () => {
  it('#raffle: the card has that id and the page goes down to it once; without it: no scrolling', async () => {
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this.id);
    };
    window.history.replaceState(null, '', '/#raffle');
    openHome();
    const region = await screen.findByRole('region', { name: 'القرعة' });
    expect(region.id).toBe('raffle');
    await waitFor(() => expect(seen).toEqual(['raffle']));
    // the card goes (no raffle) and comes back: the page is not pulled down a second time
    look = () => json(active([]));
    await askAgain();
    await waitFor(() => expect(screen.queryByRole('region', { name: 'القرعة' })).toBeNull());
    look = () => json(active([raffle()]));
    await askAgain();
    await screen.findByRole('region', { name: 'القرعة' });
    await new Promise((r) => setTimeout(r, 30));
    expect(seen).toEqual(['raffle']);
    cleanup();
    window.history.replaceState(null, '', '/#predict');
    openHome();
    await screen.findByRole('region', { name: 'القرعة' });
    await new Promise((r) => setTimeout(r, 30));
    expect(seen).toEqual(['raffle']);
  });
});
