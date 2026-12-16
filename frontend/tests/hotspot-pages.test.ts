// T135.2 — hotspot/hotspotScratch-Y/sa7promo.js (decision ق-12; FR-1617): the window of the MikroTik's
// sign-in pages, run here in jsdom as the pages run it: the built file itself, against a stand-in
// XMLHttpRequest. Also: ES5 only, ASCII only, no MikroTik variable sign, built from its source,
// and the new alogin.html. The pages themselves are tried in Chrome (trial/q17/chrome1352.py).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'espree';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const DIR = path.resolve(import.meta.dirname, '../../hotspot');
const BUILT = readFileSync(path.join(DIR, 'hotspotScratch-Y', 'sa7promo.js'), 'utf8');
const ALOGIN = readFileSync(path.join(DIR, 'hotspotScratch-Y', 'alogin.html'), 'utf8');
const THEME = readFileSync(path.join(DIR, 'hotspotScratch-Y', 'sa7theme.css'), 'utf8');
const PORTAL = 'http://192.168.76.66';
const NOW = Date.parse('2026-12-09T15:00:00Z');
const KICK = NOW / 1000 + 3 * 3600;

interface Sa7Promo {
  login: () => void;
  alogin: () => void;
  status: () => void;
  _link: (p: unknown) => string;
  _countdown: (ms: number) => string;
}
declare global {
  interface Window {
    Sa7Promo?: Sa7Promo;
  }
}

// ------------------------------------------------------------ a stand-in XMLHttpRequest
type Reply = { status: number; body: string; after?: number } | 'error' | 'never';
let reply: Reply;
let asked: string[];
class FakeXhr {
  readyState = 0;
  status = 0;
  responseText = '';
  timeout = 0;
  onreadystatechange: (() => void) | null = null;
  private url = '';
  open(_m: string, url: string) {
    this.url = url;
  }
  private aborted = false;
  send() {
    asked.push(this.url);
    const r = reply;
    if (r === 'never') return;
    setTimeout(() => {
      if (this.aborted) return;
      if (r === 'error') {
        this.status = 0;
      } else {
        this.status = r.status;
        this.responseText = r.body;
      }
      this.readyState = 4;
      this.onreadystatechange?.();
    }, r === 'error' ? 10 : (r.after ?? 10));
  }
  /** As a browser does: the request ends at once, with readyState 4 and status 0. */
  abort() {
    this.aborted = true;
    this.readyState = 4;
    this.status = 0;
    this.onreadystatechange?.();
  }
}

const item = (more: Record<string, unknown> = {}) => ({
  key: 'p-0123456789ab', kind: 'predict', where: ['login', 'alogin', 'status'], title: 'الهلال × النصر', sub: 'دوري روشن · اليوم 9:00 م', body: 'نص المباراة',
  until: KICK, countdownTo: KICK, cap: 0, cta: { label: 'توقّع الآن', path: '/?src=hs#predict' }, ...more,
});
const answer = (doc: unknown) => ({ status: 200, body: JSON.stringify(doc) });
const promo = (items: unknown[], more: Record<string, unknown> = {}) => answer({ v: 1, ttl: 15, on: true, note: 'أهلاً بكم', items, ...more });

function load(): Sa7Promo {
  delete window.Sa7Promo;
  // the file runs as a page runs it: a script of its own, in the page's global scope
  // eslint-disable-next-line no-new-func
  new Function(BUILT)();
  return window.Sa7Promo as unknown as Sa7Promo;
}
/** The owner's login.html, its forms as they are: the visible one with dst, and chap's without. */
function loginPage() {
  document.body.innerHTML = `<div id="sa7hs-strip"></div>
    <form name="sendin" action="/login" method="post"><input type="hidden" name="username"><input type="hidden" name="password"><input type="hidden" name="popup" value="true"></form>
    <form name="login" action="/login" method="post"><input type="hidden" name="dst" value="sa7.com/status"><input name="scratchnum" id="main_scratchnum"></form>`;
}
const settle = async (ms = 50) => {
  await vi.advanceTimersByTimeAsync(ms);
};

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
  asked = [];
  reply = promo([item()]);
  sessionStorage.clear();
  localStorage.clear();
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('the file itself', () => {
  it('ES5 only, ASCII only, no MikroTik variable sign, and built from hotspot/src/sa7promo.js', () => {
    expect(() => parse(BUILT, { ecmaVersion: 5 })).not.toThrow();
    expect([...BUILT].filter((c) => c.charCodeAt(0) > 0x7f)).toEqual([]);
    expect(BUILT.includes('$(')).toBe(false);
    expect(() => execFileSync(process.execPath, [path.join(DIR, 'build.mjs'), '--check'], { stdio: 'pipe' })).not.toThrow();
  });
  it('links: the portal\'s fixed address with a plain path; anything else: the portal\'s home', () => {
    const p = load();
    expect(p._link('/?src=hs#predict')).toBe(`${PORTAL}/?src=hs#predict`);
    for (const bad of ['//evil.example/x', '/\\evil.example', 'http://evil.example/', 'javascript:alert(1)', ' /x', '/a b', 42, null, undefined, '']) expect(p._link(bad), String(bad)).toBe(`${PORTAL}/?src=hs`);
  });
  it('the countdown', () => {
    const p = load();
    expect(p._countdown(3 * 3600_000 + 61_000)).toBe('03:01:01');
    expect(p._countdown(59_500)).toBe('01:00');
    expect(p._countdown(-5)).toBe('00:00');
  });
  it('one request to the portal\'s public path', async () => {
    loginPage();
    load().login();
    await settle();
    expect(asked).toEqual([`${PORTAL}/api/public/hotspot-promo`]);
  });
});

describe('login.html: the line', () => {
  it('the match and its time; a tap sets dst in both forms (chap\'s too) and puts the cursor in the card box', async () => {
    loginPage();
    load().login();
    await settle();
    const a = document.querySelector('#sa7hs-strip a.sa7hs-strip') as HTMLAnchorElement;
    expect(a.querySelector('.sa7hs-chip')?.textContent).toBe('توقّع واربح');
    expect(a.querySelector('.sa7hs-title')?.textContent).toBe('الهلال × النصر');
    expect(a.querySelector('.sa7hs-sub')?.textContent).toBe('دوري روشن · اليوم 9:00 م');
    expect(a.textContent).toContain('اضغط هنا ثم أدخل كرتك، لتنتقل بعد الدخول إلى التوقع مباشرة');
    const forms = document.forms as unknown as Record<string, HTMLFormElement>;
    expect((forms.sendin?.elements.namedItem('dst') as HTMLInputElement | null)).toBeNull();
    a.click();
    expect((forms.login?.elements.namedItem('dst') as HTMLInputElement).value).toBe(`${PORTAL}/?src=hs#predict`);
    expect((forms.sendin?.elements.namedItem('dst') as HTMLInputElement).value).toBe(`${PORTAL}/?src=hs#predict`);
    expect(document.activeElement?.id).toBe('main_scratchnum');
    expect(a.className).toContain('sa7hs-set');
    expect(a.textContent).toContain('✓ أدخل كرتك الآن، وستنتقل بعد الدخول إلى التوقع');
  });
  it('no line: no offer, off, no answer, a broken one, a past kickoff, an item for other pages', async () => {
    for (const r of [promo([]), answer({ v: 1, ttl: 15, on: false, note: null, items: [item()] }), 'error' as const, { status: 200, body: '<html>' }, { ...promo([item()]), status: 503 },
      answer({ v: '1', on: true, items: [item()] }), answer({ v: 1, on: 'yes', items: [item()] }), answer({ v: 0, on: true, items: [item()] }), answer({ on: true, items: [item()] }),
      promo([item({ until: NOW / 1000 - 1 })]), promo([item({ where: ['alogin'] })]), promo([item({ title: '' })])]) {
      reply = r;
      sessionStorage.clear();
      loginPage();
      load().login();
      await settle(1600);
      expect(document.querySelector('a.sa7hs-strip'), JSON.stringify(r)).toBeNull();
    }
  });
  it('the portal silent: nothing after 1.5 s, and nothing later either', async () => {
    reply = 'never';
    loginPage();
    load().login();
    await settle(5000);
    expect(document.querySelector('a.sa7hs-strip')).toBeNull();
  });
  it('the line\'s texts as text', async () => {
    reply = promo([item({ title: '<img src=x>فريق', sub: '<i>y</i>' })]);
    loginPage();
    load().login();
    await settle();
    const a = document.querySelector('a.sa7hs-strip') as HTMLAnchorElement;
    expect(a.querySelector('img, i')).toBeNull();
    expect(a.querySelector('.sa7hs-title')?.textContent).toBe('<img src=x>فريق');
    expect(a.querySelector('.sa7hs-sub')?.textContent).toBe('<i>y</i>');
  });
  it('a page without the place: the line goes on top of the body', async () => {
    document.body.innerHTML = '<p id="x">page</p>';
    load().login();
    await settle();
    expect(document.body.firstElementChild?.id).toBe('sa7hs-strip');
  });
});

describe('alogin.html: the window', () => {
  const box = () => document.querySelector('.sa7hs-box') as HTMLElement | null;
  it('the match, its text, the owner\'s text, the countdown; «الدخول للاستراحة» to it; «إغلاق / موافق» and ✕ close', async () => {
    load().alogin();
    await settle();
    const b = box() as HTMLElement;
    expect(b.getAttribute('role')).toBe('dialog');
    expect(b.textContent).toContain('توقّع واربح في استراحة نت صح');
    expect(b.textContent).toContain('أهلاً بكم');
    expect(b.textContent).toContain('الهلال × النصر');
    expect(b.textContent).toContain('نص المباراة');
    expect(b.querySelector('.sa7hs-cd')?.textContent).toBe('03:00:00');
    await settle(1000);
    expect(b.querySelector('.sa7hs-cd')?.textContent).toBe('02:59:59');
    expect((b.querySelector('.sa7hs-main') as HTMLAnchorElement).href).toBe(`${PORTAL}/?src=hs#predict`);
    (b.querySelector('.sa7hs-ok') as HTMLButtonElement).click();
    expect(document.querySelector('.sa7hs-back')).toBeNull();
    load().alogin();
    await settle();
    (document.querySelector('.sa7hs-x') as HTMLButtonElement).click();
    expect(document.querySelector('.sa7hs-back')).toBeNull();
  });
  it('a tap outside does not close it', async () => {
    load().alogin();
    await settle();
    (document.querySelector('.sa7hs-back') as HTMLElement).click();
    expect(box()).not.toBeNull();
  });
  it('the answer of login.html is used: no second request within 2 minutes; after them, asked again', async () => {
    loginPage();
    load().login();
    await settle();
    load().alogin();
    await settle();
    expect(asked).toHaveLength(1);
    expect(box()?.textContent).toContain('الهلال × النصر');
    await settle(121_000);
    load().alogin();
    await settle();
    expect(asked).toHaveLength(2);
  });
  it('no answer in 1.5 s, an error, a broken answer: the portal\'s link alone, no text', async () => {
    for (const r of ['never' as const, 'error' as const, { status: 200, body: 'not json' }, answer({ v: 'x', on: true, note: 'N', items: [item()] }), { ...promo([item()]), status: 500 }]) {
      reply = r;
      sessionStorage.clear();
      document.body.innerHTML = '';
      load().alogin();
      await settle(1600);
      const b = box() as HTMLElement;
      expect(b, JSON.stringify(r)).not.toBeNull();
      expect(b.textContent).toContain('استراحة نت صح');
      expect(b.querySelector('.sa7hs-note, .sa7hs-item')).toBeNull();
      expect((b.querySelector('.sa7hs-main') as HTMLAnchorElement).href).toBe(`${PORTAL}/?src=hs`);
    }
  });
  it('a late answer after the link-alone window changes nothing: one window, the link alone', async () => {
    reply = { ...promo([item()]), after: 3000 };
    load().alogin();
    await settle(1600);
    expect(document.querySelectorAll('.sa7hs-back')).toHaveLength(1);
    await settle(5000);
    expect(document.querySelectorAll('.sa7hs-back')).toHaveLength(1);
    expect(box()?.querySelector('.sa7hs-item')).toBeNull();
  });
  it('on, nothing open: the owner\'s text and the link', async () => {
    reply = promo([]);
    load().alogin();
    await settle();
    expect(box()?.querySelector('.sa7hs-note')?.textContent).toBe('أهلاً بكم');
    expect(box()?.querySelector('.sa7hs-item')).toBeNull();
  });
  it('off (the owner, or maintenance): no window at all', async () => {
    reply = answer({ v: 1, ttl: 15, on: false, note: null, items: [] });
    load().alogin();
    await settle(2000);
    expect(document.querySelector('.sa7hs-back')).toBeNull();
  });
  it('every text as text: tags never run or become elements', async () => {
    reply = promo([item({ title: '<img src=x onerror="window.pwned=1">فريق', body: '<b>x</b>', sub: '<i>y</i>' })], { note: '<script>window.pwned=2</script>' });
    load().alogin();
    await settle();
    const b = box() as HTMLElement;
    expect(b.querySelector('img, script, b, i')).toBeNull();
    expect(b.textContent).toContain('<img src=x onerror="window.pwned=1">فريق');
    expect(b.textContent).toContain('<script>window.pwned=2</script>');
  });
  it('a new version and a new kind: shown with the same fields, the general words; unknown fields ignored', async () => {
    reply = answer({ v: 2, ttl: 15, on: true, note: null, extra: 1, items: [item({ kind: 'offer', title: 'عرض الليلة', countdownTo: KICK, extra: { a: 1 }, cta: { path: '/browse' } })] });
    load().alogin();
    await settle();
    const b = box() as HTMLElement;
    expect(b.textContent).toContain('عرض الليلة');
    expect(b.textContent).toContain('ينتهي بعد');
    expect(b.textContent).not.toContain('توقّع');
    expect((b.querySelector('.sa7hs-main') as HTMLAnchorElement).href).toBe(`${PORTAL}/browse`);
  });
  it('cap: not again in the window on this phone within its hours; again after them', async () => {
    reply = promo([item({ cap: 6 })]);
    load().alogin();
    await settle();
    expect(box()?.textContent).toContain('الهلال × النصر');
    document.body.innerHTML = '';
    sessionStorage.clear();
    load().alogin();
    await settle();
    expect(box()?.textContent).not.toContain('الهلال × النصر');
    expect((box()?.querySelector('.sa7hs-main') as HTMLAnchorElement).href).toBe(`${PORTAL}/?src=hs`);
    document.body.innerHTML = '';
    sessionStorage.clear();
    vi.setSystemTime(NOW + 6 * 3600_000 + 1000);
    reply = promo([item({ cap: 6, until: KICK + 86_400, countdownTo: KICK + 86_400 })]);
    load().alogin();
    await settle();
    expect(box()?.textContent).toContain('الهلال × النصر');
  });
  it('cap 0: every time', async () => {
    for (let i = 0; i < 2; i++) {
      document.body.innerHTML = '';
      load().alogin();
      await settle();
      expect(box()?.textContent).toContain('الهلال × النصر');
    }
  });
});

describe('status.html: the line, not a window', () => {
  it('a link to the offer in a new tab; no window', async () => {
    document.body.innerHTML = '<div id="sa7hs-strip"></div>';
    load().status();
    await settle();
    const a = document.querySelector('a.sa7hs-strip') as HTMLAnchorElement;
    expect(a.href).toBe(`${PORTAL}/?src=hs#predict`);
    expect(a.target).toBe('_blank');
    expect(a.textContent).toContain('توقّع الآن');
    expect(document.querySelector('.sa7hs-back')).toBeNull();
  });
});

describe('a raffle (T141.3; ق-11.116, ق-11.135): its own words on the three pages, its name and announcement as text', () => {
  const NAME = '🎉 قرعة الخميس الكبرى 🎁';
  const TEXT = '🎁 سحب على 5 كروت فئة 500 🎉\nالسحب بعد صلاة العشاء\n<b>بالتوفيق</b>';
  const raffle = (more: Record<string, unknown> = {}) =>
    item({ key: 'r-0123456789ab', kind: 'raffle', title: NAME, sub: 'يُغلق التسجيل اليوم 9:00 م', body: TEXT, cta: { label: 'سجّل في القرعة', path: '/?src=hs#raffle' }, ...more });

  it('login.html: «القرعة», the name and the closing; a tap sends the sign-in on to the raffle', async () => {
    reply = promo([raffle()]);
    loginPage();
    load().login();
    await settle();
    const a = document.querySelector('#sa7hs-strip a.sa7hs-strip') as HTMLAnchorElement;
    expect(a.querySelector('.sa7hs-chip')?.textContent).toBe('القرعة');
    expect(a.querySelector('.sa7hs-title')?.textContent).toBe(NAME);
    expect(a.querySelector('.sa7hs-sub')?.textContent).toBe('يُغلق التسجيل اليوم 9:00 م');
    expect(a.textContent).toContain('اضغط هنا ثم أدخل كرتك، لتنتقل بعد الدخول إلى القرعة مباشرة');
    a.click();
    const forms = document.forms as unknown as Record<string, HTMLFormElement>;
    expect((forms.login?.elements.namedItem('dst') as HTMLInputElement).value).toBe(`${PORTAL}/?src=hs#raffle`);
    expect((forms.sendin?.elements.namedItem('dst') as HTMLInputElement).value).toBe(`${PORTAL}/?src=hs#raffle`);
    expect(a.textContent).toContain('✓ أدخل كرتك الآن، وستنتقل بعد الدخول إلى القرعة');
  });

  it('alogin.html: the window named for the raffle, the announcement with its lines and emoji and no tag, the time left to the close, the way to it', async () => {
    reply = promo([raffle()]);
    load().alogin();
    await settle();
    const b = document.querySelector('.sa7hs-box') as HTMLElement;
    expect(b.querySelector('#sa7hs-title')?.textContent).toBe('قرعة في استراحة نت صح');
    expect(b.querySelector('.sa7hs-item .sa7hs-title')?.textContent).toBe(NAME);
    expect(b.querySelector('.sa7hs-item .sa7hs-sub')?.textContent).toBe('يُغلق التسجيل اليوم 9:00 م');
    const body = b.querySelector('.sa7hs-item .sa7hs-body') as HTMLElement;
    expect(body.textContent).toBe(TEXT);
    expect(body.querySelector('b')).toBeNull();
    expect(b.querySelector('.sa7hs-left')?.textContent).toBe('يُغلق التسجيل بعد 03:00:00');
    expect(b.textContent).not.toContain('توقّع');
    expect((b.querySelector('.sa7hs-main') as HTMLAnchorElement).href).toBe(`${PORTAL}/?src=hs#raffle`);
    // the announcement keeps its lines, and a long word or a row of emoji breaks inside the window
    const css = document.getElementById('sa7hs-css')?.textContent ?? '';
    expect(css).toMatch(/\.sa7hs-item \.sa7hs-body\{[^}]*white-space:pre-line/);
    expect(css).toMatch(/\.sa7hs-box\{[^}]*max-width:400px[^}]*overflow-wrap:break-word/);
    expect(css).toMatch(/\.sa7hs-strip\{[^}]*overflow-wrap:break-word/);
  });

  it('with a match: each its own words; the window is named for the first; status.html links to the raffle', async () => {
    reply = promo([raffle({ until: KICK - 600, countdownTo: KICK - 600 }), item()]);
    load().alogin();
    await settle();
    const b = document.querySelector('.sa7hs-box') as HTMLElement;
    expect(b.querySelector('#sa7hs-title')?.textContent).toBe('قرعة في استراحة نت صح');
    expect([...b.querySelectorAll('.sa7hs-left')].map((x) => x.textContent)).toEqual(['يُغلق التسجيل بعد 02:50:00', 'يُقفل التوقع بعد 03:00:00']);
    document.body.innerHTML = '<div id="sa7hs-strip"></div>';
    load().status();
    await settle();
    const a = document.querySelector('a.sa7hs-strip') as HTMLAnchorElement;
    expect(a.href).toBe(`${PORTAL}/?src=hs#raffle`);
    expect(a.querySelector('.sa7hs-chip')?.textContent).toBe('القرعة');
    expect(a.textContent).toContain('سجّل في القرعة');
  });
});

describe('sa7theme.css: one look for the three pages', () => {
  it('ASCII only, no MikroTik variable sign, no file from elsewhere, no CSS variables', () => {
    expect([...THEME].filter((c) => c.charCodeAt(0) > 0x7f)).toEqual([]);
    expect(THEME.includes('$(')).toBe(false);
    expect(THEME).not.toMatch(/@import|url\(|var\(--/);
  });
  it('every rule is scoped to a page\'s body class: it can change no other page', () => {
    const rules = THEME.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media[^{]*\{([\s\S]*?\})\s*\}/g, '$1');
    const selectors = [...rules.matchAll(/([^{}]+)\{[^{}]*\}/g)].flatMap((m) => (m[1] as string).split(',').map((x) => x.trim()));
    expect(selectors.length).toBeGreaterThan(40);
    for (const sel of selectors) expect(sel, sel).toMatch(/^body\.sa7-(login|alogin|status)\b/);
  });
});

describe('the line and the window: their own look', () => {
  it('the window\'s main button stands out in the portal\'s amber, «إغلاق / موافق» is the quiet one', async () => {
    load().alogin();
    await settle();
    const css = document.getElementById('sa7hs-css')?.textContent ?? '';
    expect(css).toMatch(/\.sa7hs-main\{background:#e9a412;color:#2b1d00;/);
    expect(css).toMatch(/\.sa7hs-ok\{background:#fff;color:#18344c;border:1px solid #c9d2da/);
    // the entrance stays still for those who ask for less motion
    expect(css).toContain('@media (prefers-reduced-motion:reduce){.sa7hs-box{-webkit-animation:none;animation:none}}');
    expect(document.querySelectorAll('#sa7hs-css')).toHaveLength(1);
  });
});

describe('the new alogin.html', () => {
  it('no automatic redirect; the links as before; the window\'s script; UTF-8', () => {
    expect(ALOGIN).not.toMatch(/http-equiv="refresh"/i);
    expect(ALOGIN).not.toMatch(/location\.href|window\.open|open\(/);
    expect(ALOGIN).toContain('href="$(link-redirect)"');
    expect(ALOGIN).toContain('href="$(link-status)"');
    expect(ALOGIN).toContain('href="http://192.168.76.66/?src=hs"');
    expect(ALOGIN).toContain('<script type="text/javascript" src="/sa7promo.js"></script>');
    expect(ALOGIN).toContain('<meta charset="utf-8">');
    expect(ALOGIN).toContain('<link rel="stylesheet" type="text/css" href="/sa7theme.css">');
    expect(ALOGIN).toContain('<body class="sa7-alogin">');
    expect(ALOGIN.charCodeAt(0)).not.toBe(0xfeff);
    expect(ALOGIN).not.toMatch(/iso-8859-1/i);
  });
});
