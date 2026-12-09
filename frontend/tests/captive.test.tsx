// T135.1 — The portal inside the network's sign-in window (lib/captive.ts, CaptiveNotice.tsx;
// FR-1617; decision ق-12.6): told apart by ?src=hs and the browser; a notice with the address and
// «نسخ الرابط»; no prediction taken there, the same match predicted as usual in a real browser.
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import type { SubMatch } from '../src/components/MatchPredict';
import { fromHotspot, inSignInWindow, isSignInAgent, noteSource } from '../src/lib/captive';
import { makeQueryClient } from '../src/lib/queryClient';
import type { HomeResponse } from '../src/lib/types';

vi.unmock('../src/components/MatchPredict');
vi.unmock('../src/components/PredictCard');

const UA = {
  // the iPhone's sign-in window (Captive Network Assistant): no "Safari/"
  iosCna: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  iosSafari: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  iosChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  ipadCna: 'Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
  macCna: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)',
  // Android's sign-in window (CaptivePortalLogin): a WebView, "; wv)"
  androidCna: 'Mozilla/5.0 (Linux; Android 14; SM-A546E Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.6778.81 Mobile Safari/537.36',
  androidChrome: 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  samsung: 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36',
  desktop: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
};

describe('isSignInAgent: the sign-in window, not a browser', () => {
  it('the iPhone\'s, the iPad\'s, the Mac\'s and Android\'s windows', () => {
    for (const ua of [UA.iosCna, UA.ipadCna, UA.macCna, UA.androidCna]) expect(isSignInAgent(ua, false), ua).toBe(true);
  });
  it('Safari, Chrome on iPhone and Android, Samsung Internet, a computer: real browsers', () => {
    for (const ua of [UA.iosSafari, UA.iosChrome, UA.androidChrome, UA.samsung, UA.desktop]) expect(isSignInAgent(ua, false), ua).toBe(false);
  });
  it('the portal opened from the iPhone\'s home screen is not the sign-in window', () => {
    expect(isSignInAgent(UA.iosCna, true)).toBe(false);
  });
});

describe('noteSource: ?src=hs kept for this tab, taken out of the address', () => {
  beforeEach(() => sessionStorage.clear());
  afterEach(() => window.history.replaceState(null, '', '/'));
  it('kept, and the address keeps its other parameters and its hash', () => {
    window.history.replaceState(null, '', '/?src=hs&x=1#predict');
    noteSource();
    expect(fromHotspot()).toBe(true);
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe('/?x=1#predict');
    window.history.replaceState(null, '', '/?src=hs#predict');
    noteSource();
    expect(`${window.location.pathname}${window.location.search}${window.location.hash}`).toBe('/#predict');
  });
  it('another src, or none: nothing kept, the address untouched', () => {
    window.history.replaceState(null, '', '/?src=other');
    noteSource();
    expect(fromHotspot()).toBe(false);
    expect(window.location.search).toBe('?src=other');
  });
  it('the sign-in window needs both: the hotspot\'s link and the window\'s browser', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(UA.androidCna);
    expect(inSignInWindow()).toBe(false);
    sessionStorage.setItem('sa7.src', 'hs');
    expect(inSignInWindow()).toBe(true);
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(UA.androidChrome);
    expect(inSignInWindow()).toBe(false);
    vi.restoreAllMocks();
  });
});

// ---------------------------------------------------------------- on the home page
const HOME = { announcements: [], matches: null, trending: null, suggestEnabled: false, tabs: [], rows: [] } as unknown as HomeResponse;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const inS = (s: number) => new Date(Math.floor(Date.now() / 1000) * 1000 + s * 1000).toISOString().replace('.000Z', 'Z');
const match = (more: Partial<SubMatch> = {}): SubMatch => ({
  id: 4, matchId: 1, competition: 'دوري روشن', home: 'الهلال', away: 'النصر', kickoff: inS(3600), locksInS: 3600, state: 'open', note: null, mine: null, result: null,
  tiers: [{ roundId: 4, kind: 'outcome', winners: 3, state: 'open', verdict: null, perWinner: 1, cards: [] }], winnerNames: [], ...more,
});

let posts: number;
let copied: string[];
let copyWorks: boolean;
beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  posts = 0;
  copied = [];
  copyWorks = true;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const u = new URL(url, 'http://x');
      if (u.pathname === '/api/home') return json(HOME);
      if (u.pathname === '/api/cards/predict' && init?.method === 'POST') {
        posts++;
        return json({ ok: true, created: true, match: match() }, 201);
      }
      if (u.pathname === '/api/cards/predict') return json({ status: 'active', note: null, matches: [match()] });
      return json({});
    }),
  );
  // the portal is plain http: copyText takes the old way (execCommand), here a fake one
  Object.defineProperty(document, 'execCommand', {
    configurable: true,
    value: (cmd: string) => {
      if (cmd === 'copy') copied.push((document.querySelector('body > textarea[readonly]') as HTMLTextAreaElement | null)?.value ?? '');
      return copyWorks;
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function openHome() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/'] })} />
    </QueryClientProvider>,
  );
}
const inWindow = () => {
  sessionStorage.setItem('sa7.src', 'hs');
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(UA.iosCna);
};

describe('inside the sign-in window', () => {
  it('a notice on top: why, the portal\'s address, «نسخ الرابط» that copies it', async () => {
    inWindow();
    openHome();
    const notice = within(await screen.findByRole('region', { name: 'افتح الاستراحة من Safari أو Chrome' }));
    expect(notice.getByText(/تُغلق وتنسى ما فيها/)).toBeTruthy();
    const address = `${window.location.origin}/`;
    expect(notice.getByText(address).getAttribute('dir')).toBe('ltr');
    fireEvent.click(notice.getByRole('button', { name: 'نسخ الرابط' }));
    expect((await notice.findByRole('status')).textContent).toBe('نُسخ الرابط. أغلق هذه النافذة، ثم الصقه في Safari أو Chrome.');
    expect(copied).toEqual([address]);
  });

  it('the copy refused: says to copy it by hand', async () => {
    inWindow();
    copyWorks = false;
    openHome();
    const notice = within(await screen.findByRole('region', { name: 'افتح الاستراحة من Safari أو Chrome' }));
    fireEvent.click(notice.getByRole('button', { name: 'نسخ الرابط' }));
    expect((await notice.findByRole('status')).textContent).toBe('لم يُنسخ تلقائياً: اضغط على الرابط مطولاً وانسخه.');
  });

  it('«توقّع الآن» opens the same words in a window, never the prediction; nothing is sent', async () => {
    inWindow();
    openHome();
    const card = within(await screen.findByRole('region', { name: 'توقّع واربح' }));
    fireEvent.click(card.getByRole('button', { name: /^توقّع الآن/ }));
    const sheet = within(await screen.findByRole('dialog', { name: 'افتح الاستراحة من Safari أو Chrome' }));
    expect(sheet.getByRole('button', { name: 'نسخ الرابط' })).toBeTruthy();
    expect(sheet.queryByRole('button', { name: /أرسل|احفظ/ })).toBeNull();
    expect(screen.queryByText('الفائز أو التعادل', { selector: 'button *, button' })).toBeNull();
    fireEvent.click(sheet.getAllByRole('button', { name: /إغلاق/ })[0] as HTMLElement);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posts).toBe(0);
  });
});

describe('a card already won is shown inside the window too', () => {
  it('«مبروك!… اعرض كرتك» opens the card, not the notice', async () => {
    inWindow();
    const won = match({ state: 'settled', result: { home: 1, away: 0 }, mine: { kind: 'outcome', home: null, away: null, outcome: 'home', at: inS(-7200), name: null },
      tiers: [{ roundId: 4, kind: 'outcome', winners: 3, state: 'settled', verdict: 'won', perWinner: 1, cards: [{ id: 9, code: 'WIN-123', wonAt: inS(-60) }] }] });
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      const u = new URL(url, 'http://x');
      if (u.pathname === '/api/home') return json(HOME);
      if (u.pathname === '/api/cards/predict') return json({ status: 'active', note: null, matches: [won] });
      return json({});
    }));
    openHome();
    const card = within(await screen.findByRole('region', { name: 'توقّع واربح' }));
    fireEvent.click(card.getByRole('button', { name: /مبروك/ }));
    const sheet = await screen.findByRole('dialog');
    expect(sheet.textContent).toContain('WIN-123');
    expect(sheet.textContent).not.toContain('Safari أو Chrome');
  });
});

describe('in a real browser, even from the hotspot\'s link', () => {
  it('no notice, and «توقّع الآن» opens the prediction', async () => {
    sessionStorage.setItem('sa7.src', 'hs');
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(UA.iosSafari);
    openHome();
    const card = within(await screen.findByRole('region', { name: 'توقّع واربح' }));
    expect(screen.queryByRole('region', { name: 'افتح الاستراحة من Safari أو Chrome' })).toBeNull();
    fireEvent.click(card.getByRole('button', { name: /^توقّع الآن/ }));
    const sheet = await screen.findByRole('dialog');
    expect(sheet.textContent).not.toContain('Safari أو Chrome');
  });
  it('the sign-in window\'s browser without the hotspot\'s link: no notice either', async () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(UA.androidCna);
    openHome();
    await screen.findByRole('region', { name: 'توقّع واربح' });
    expect(screen.queryByRole('region', { name: 'افتح الاستراحة من Safari أو Chrome' })).toBeNull();
  });
});

describe('the hotspot\'s link lands on «توقّع واربح»', () => {
  afterEach(() => window.history.replaceState(null, '', '/'));
  it('#predict: the card has that id and the page goes down to it once', async () => {
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this.id);
    };
    window.history.replaceState(null, '', '/#predict');
    openHome();
    const region = await screen.findByRole('region', { name: 'توقّع واربح' });
    expect(region.id).toBe('predict');
    await waitFor(() => expect(seen).toEqual(['predict']));
  });
  it('without #predict: no scrolling', async () => {
    const seen: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) {
      seen.push(this.id);
    };
    openHome();
    await screen.findByRole('region', { name: 'توقّع واربح' });
    expect(seen).toEqual([]);
  });
});
