// T129.2 — "الكروت المجانية" in /admin (FR-1612; contract 6.11; decision ق-11). The page against a
// small backend kept in memory, so that what one step saves is what the next step reads.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BODY_MAX_BYTES, bodyBytes, decodeCards, everyDays, FILE_READ_MAX, luckyNowText, luckyProblemText, luckyRule, luckyStockText, rulesText, sendable, watchTime, downloadRuleText, NOTE_MAX, treasureProblemText, treasureRule, treasureStoppedText, type Batch, type CardInfo, type CardSettings, type LuckyAdmin, type LuckySettings, type Pool, type TreasureAdmin, type TreasureSettings, type UploadResult, type WinRow } from '../src/admin/Cards';
import { ADMIN_PAGES } from '../src/admin/nav';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';

// 2026-12-07 18:00 in Yemen
const S = Math.floor(Date.parse('2026-12-07T15:00:00Z') / 1000);
const DEFAULTS: CardSettings = { enabled: false, dailyCap: 0, repeatBlock: true, repeatDays: 7, repeatBy: 'either' };
const pool = (id: number, name: string, more: Partial<Pool> = {}): Pool => ({ id, name, sortOrder: id, archived: false, available: 0, reserved: 0, won: 0, createdAt: S, ...more });
const batch = (id: number, more: Partial<Batch> = {}): Batch => ({
  id, pool: { id: 1, name: 'عادي 200' }, roundId: null, label: null, fileName: 'cards.txt', lines: 3, added: 3, duplicates: 0, invalid: 0, createdAt: S - 3600, createdBy: 'fares',
  available: 3, reserved: 0, won: 0, removed: 0, ...more,
});
const win = (id: number, more: Partial<WinRow> = {}): WinRow => ({
  id, code: `4821773${id}`, pool: { id: 1, name: 'عادي 200' }, method: 'lucky', roundId: null, match: null, ip: '10.9.67.3', device: 'android', deviceTag: 'Qk3xZ_', wonAt: S - id * 60, ...more,
});

interface Call {
  method: string;
  url: string;
  body: unknown;
}
let calls: Call[];
let pools: Pool[];
let settings: CardSettings;
let totals: { available: number; reserved: number; wonToday: number; wonTotal: number };
let batches: Batch[];
let wins: { items: WinRow[]; total: number };
let luckySettings: LuckySettings;
/** The hour's state as the backend computes it: the tests that care set it. */
let luckyExtra: Partial<LuckyAdmin>;
const TREASURE_DEFAULTS: TreasureSettings = {
  enabled: false, seconds: 120, chance: 20, daily: 0, poolId: null, dlBlock: true, dlGb: 2, dlHours: 24,
  note: 'شاهد فيلماً أو حلقة، وقد تظهر لك «هدية المشاهدة» عند خروجك من المشغّل: صندوق فيه كرت مجاني.',
  dlNote: 'هدية المشاهدة متوقفة مؤقتاً لهذا الجهاز لأن تحميله تجاوز الحد. تعود تلقائياً بعد انتهاء المدة.',
};
let treasureSettings: TreasureSettings;
let treasureExtra: Partial<TreasureAdmin>;
let predictOn: boolean;
let predictCounts: { open: number; waiting: number };
/** Answers for one route, for the tests that want something other than the fake backend's own. */
let override: (c: Call) => Response | null;
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const refuse = (status: number, code: string, message: string, details: unknown = null) => json({ error: { code, message, details } }, status);

function backend(c: Call): Response {
  const path = c.url.split('?')[0] as string;
  const body = (c.body ?? {}) as Record<string, unknown>;
  if (path === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0 } });
  if (path === '/api/admin/cards') {
    const p = pools.find((x) => x.id === luckySettings.poolId);
    const lucky: LuckyAdmin = {
      settings: luckySettings,
      pool: p ? { id: p.id, name: p.name, available: p.available, archived: p.archived } : null,
      problem: !settings.enabled ? 'system_off' : !luckySettings.enabled ? 'off' : luckySettings.poolId === null ? 'no_pool' : !p ? 'pool_gone' : p.archived ? 'pool_archived' : null,
      state: { status: 'hidden', now: '2026-12-07T15:00:00Z' },
      window: { startAt: '2026-12-07T18:00:00Z', endAt: '2026-12-07T19:00:00Z', open: false },
      ...luckyExtra,
    };
    const tp = pools.find((x) => x.id === treasureSettings.poolId);
    const treasure: TreasureAdmin = {
      settings: treasureSettings,
      pool: tp ? { id: tp.id, name: tp.name, available: tp.available, archived: tp.archived } : null,
      problem: !settings.enabled ? 'system_off' : !treasureSettings.enabled ? 'off' : treasureSettings.poolId === null ? 'no_pool' : !tp ? 'pool_gone' : tp.archived ? 'pool_archived' : null,
      givenToday: 0,
      stopped: null,
      excluded: { devices: 0, addresses: 0 },
      ...treasureExtra,
    };
    const predict = { enabled: predictOn, problem: !settings.enabled ? 'system_off' : !predictOn ? 'off' : null, ...predictCounts };
    // T141.2: the raffle, off and empty here (its own tests are in cards-raffles.test.tsx)
    const raffle = { enabled: false, winnersHours: 24, repeatDays: 3, problem: !settings.enabled ? 'system_off' : 'off', open: 0, waiting: 0, soon: 0, daily: 0, skipped: 0 };
    return json({ today: '2026-12-07', totals, pools, settings, lucky, treasure, predict, raffle });
  }
  if (path === '/api/admin/settings' && c.method === 'PUT') {
    const ch = body.changes as Record<string, unknown>;
    const map: Record<string, keyof CardSettings> = { 'cards.enabled': 'enabled', 'cards.daily_cap': 'dailyCap', 'cards.repeat_block': 'repeatBlock', 'cards.repeat_days': 'repeatDays', 'cards.repeat_by': 'repeatBy' };
    const lucky: Record<string, keyof LuckySettings> = { 'cards.lucky.enabled': 'enabled', 'cards.lucky.start': 'start', 'cards.lucky.count': 'count', 'cards.lucky.minutes': 'minutes', 'cards.lucky.pool': 'poolId' };
    settings = { ...settings, ...Object.fromEntries(Object.entries(ch).filter(([k]) => map[k]).map(([k, v]) => [map[k], v])) };
    luckySettings = { ...luckySettings, ...Object.fromEntries(Object.entries(ch).filter(([k]) => lucky[k]).map(([k, v]) => [lucky[k], v])) };
    const treasure: Record<string, keyof TreasureSettings> = {
      'cards.treasure.enabled': 'enabled', 'cards.treasure.seconds': 'seconds', 'cards.treasure.chance': 'chance', 'cards.treasure.daily': 'daily', 'cards.treasure.pool': 'poolId',
      'cards.treasure.dl_block': 'dlBlock', 'cards.treasure.dl_gb': 'dlGb', 'cards.treasure.dl_hours': 'dlHours', 'cards.treasure.note': 'note', 'cards.treasure.dl_note': 'dlNote',
    };
    // the server keeps a text trimmed
    treasureSettings = { ...treasureSettings, ...Object.fromEntries(Object.entries(ch).filter(([k]) => treasure[k]).map(([k, v]) => [treasure[k], typeof v === 'string' ? v.trim() : v])) };
    if ('cards.predict.enabled' in ch) predictOn = ch['cards.predict.enabled'] === true;
    return json({ applied: Object.keys(ch), reloaded: false, values: {} });
  }
  if (path === '/api/admin/cards/pools' && c.method === 'POST') {
    const p = pool(pools.length + 1, String(body.name).trim());
    pools = [...pools, p];
    return json(p, 201);
  }
  if (path === '/api/admin/cards/pools/order') {
    const ids = body.ids as number[];
    pools = ids.map((id, i) => ({ ...(pools.find((p) => p.id === id) as Pool), sortOrder: i + 1 }));
    return json({ items: pools });
  }
  const one = /^\/api\/admin\/cards\/pools\/(\d+)$/.exec(path);
  if (one) {
    const id = Number(one[1]);
    if (c.method === 'DELETE') {
      pools = pools.filter((p) => p.id !== id);
      return new Response(null, { status: 204, headers: { 'X-Sa7-Build': 'dev' } });
    }
    pools = pools.map((p) => (p.id === id ? { ...p, ...(body as Partial<Pool>) } : p));
    return json(pools.find((p) => p.id === id));
  }
  if (path === '/api/admin/cards/upload') {
    const lines = String(body.text).split('\n').filter((l) => l.trim());
    const r: UploadResult = { committed: body.commit === true, lines: lines.length, fresh: lines.length, duplicates: { inFile: 0, existing: 0, samples: [] }, invalid: { count: 0, samples: [] }, batch: null };
    if (body.commit) {
      r.batch = batch(batches.length + 1, { pool: { id: body.poolId as number, name: pools.find((p) => p.id === body.poolId)?.name ?? '' }, added: lines.length, available: lines.length, label: (body.label as string | null) ?? null, fileName: body.fileName as string });
      batches = [r.batch, ...batches];
      pools = pools.map((p) => (p.id === body.poolId ? { ...p, available: p.available + lines.length } : p));
      return json(r, 201);
    }
    return json(r);
  }
  if (path === '/api/admin/cards/batches') return json({ items: batches, pools });
  if (path === '/api/admin/cards/rounds') return json({ rounds: [], upcoming: [] });
  const take = /^\/api\/admin\/cards\/batches\/(\d+)\/available$/.exec(path);
  if (take) {
    const b = batches.find((x) => x.id === Number(take[1])) as Batch;
    const removed = b.available;
    batches = batches.map((x) => (x.id === b.id ? { ...x, available: 0, removed: x.removed + removed } : x));
    return json({ removed, batch: batches.find((x) => x.id === b.id) });
  }
  if (path === '/api/admin/cards/wins') {
    const q = new URL(c.url, 'http://x').searchParams;
    const offset = Number(q.get('offset') ?? 0);
    return json({ items: wins.items.slice(offset, offset + 50), total: wins.total, offset, limit: 50 });
  }
  return refuse(404, 'NOT_FOUND', 'x');
}

beforeEach(() => {
  calls = [];
  pools = [];
  settings = { ...DEFAULTS };
  totals = { available: 0, reserved: 0, wonToday: 0, wonTotal: 0 };
  batches = [];
  wins = { items: [], total: 0 };
  luckySettings = { enabled: false, start: '21:00', count: 20, minutes: 60, poolId: null };
  luckyExtra = {};
  treasureSettings = { ...TREASURE_DEFAULTS };
  treasureExtra = {};
  predictOn = false;
  predictCounts = { open: 0, waiting: 0 };
  override = () => null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const c: Call = { method: init?.method ?? 'GET', url, body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined };
      calls.push(c);
      return override(c) ?? backend(c);
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function open(path = '/admin/cards') {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1, name: 'الكروت المجانية' });
  await screen.findByRole('switch', { name: 'تشغيل نظام الكروت المجانية' });
  return router;
}
const sent = (method: string, path: string) => calls.filter((c) => c.method === method && c.url.split('?')[0] === path);
const tabs = () => screen.getByRole('group', { name: 'أقسام الصفحة' });
const goTo = (label: string) => fireEvent.click(within(tabs()).getByRole('button', { name: label }));
/** A file as the browser's file picker gives it. */
const pickFile = async (bytes: Uint8Array<ArrayBuffer> | string, name = 'cards.txt', file = new File([bytes], name, { type: 'text/plain' })) => {
  await act(async () => {
    fireEvent.change(screen.getByLabelText('ملف الكروت'), { target: { files: [file] } });
  });
};
const utf16be = (s: string): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(s.length * 2);
  for (let i = 0; i < s.length; i++) out[i * 2 + 1] = s.charCodeAt(i);
  return out;
};
const utf16le = (s: string, mark = true): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array((mark ? 2 : 0) + s.length * 2);
  if (mark) out.set([0xff, 0xfe]);
  for (let i = 0; i < s.length; i++) {
    out[(mark ? 2 : 0) + i * 2] = s.charCodeAt(i) & 0xff;
    out[(mark ? 2 : 0) + i * 2 + 1] = s.charCodeAt(i) >> 8;
  }
  return out;
};

describe('the page and its place in /admin', () => {
  it('is one of the admin pages, and its address keeps the tab', async () => {
    expect(ADMIN_PAGES.find((p) => p.path === 'cards')).toMatchObject({ label: 'الكروت المجانية', task: 'T129' });
    const router = await open();
    expect(within(tabs()).getAllByRole('button').map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([
      ['نظرة عامة', 'true'], ['الفئات والرفع', 'false'], ['طرق التوزيع', 'false'], ['التوقعات', 'false'], ['القرعة', 'false'], ['الإعدادات', 'false'], ['سجل الفائزين', 'false'],
    ]);
    goTo('الإعدادات');
    expect(router.state.location.search).toBe('?tab=settings');
    await screen.findByRole('form', { name: 'الإعدادات العامة للكروت' });
    goTo('نظرة عامة');
    expect(router.state.location.search).toBe('');
  });

  it('opens on the tab its address names; an unknown one is the overview', async () => {
    await open('/admin/cards?tab=wins');
    expect(within(tabs()).getByRole('button', { name: 'سجل الفائزين' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('the backend down: the usual error, and nothing else on the page', async () => {
    override = (c) => (c.url === '/api/admin/cards' ? refuse(500, 'INTERNAL', 'حدث خطأ، حاول مرة أخرى.') : null);
    const router = createMemoryRouter(routes, { initialEntries: ['/admin/cards'] });
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    expect(await screen.findByText('حدث خطأ، حاول مرة أخرى.', {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.queryByRole('switch')).toBeNull();
  }, 10_000);
});

describe('the one switch', () => {
  it('off on a new server; turned on and off as the setting cards.enabled', async () => {
    await open();
    const sw = screen.getByRole('switch', { name: 'تشغيل نظام الكروت المجانية' });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByRole('heading', { name: 'نظام الكروت المجانية: موقوف' })).toBeTruthy();
    expect(screen.getByText(/وهو موقوف لا يظهر للمشتركين شيء، ولا يُصرف كرت/)).toBeTruthy();
    expect(screen.queryByText(/يُضاف في جزء لاحق/)).toBeNull();
    fireEvent.click(sw);
    await screen.findByRole('heading', { name: 'نظام الكروت المجانية: يعمل' });
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText(/الزر العام مفتوح: تعمل كل طريقة توزيع شغّلتها في «طرق التوزيع»/)).toBeTruthy();
    expect(sent('PUT', '/api/admin/settings').map((c) => c.body)).toEqual([{ changes: { 'cards.enabled': true } }]);
    fireEvent.click(screen.getByRole('switch', { name: 'تشغيل نظام الكروت المجانية' }));
    await screen.findByRole('heading', { name: 'نظام الكروت المجانية: موقوف' });
    expect(sent('PUT', '/api/admin/settings').at(-1)?.body).toEqual({ changes: { 'cards.enabled': false } });
  });

  it('a refused save says why, and the switch stays as it was', async () => {
    override = (c) => (c.method === 'PUT' && c.url === '/api/admin/settings' ? refuse(422, 'VALIDATION', 'تحقق من القيم المدخلة.') : null);
    await open();
    fireEvent.click(screen.getByRole('switch', { name: 'تشغيل نظام الكروت المجانية' }));
    expect((await screen.findByRole('alert')).textContent).toBe('تحقق من القيم المدخلة.');
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
  });
});

describe('نظرة عامة', () => {
  it('the four numbers, each pool\'s stock with what is archived or empty, and the rules as they stand', async () => {
    totals = { available: 1480, reserved: 5, wonToday: 12, wonTotal: 96 };
    pools = [pool(1, 'عادي 200', { available: 1480, reserved: 5, won: 90 }), pool(2, 'مميز 500', { won: 6 }), pool(3, 'قديمة', { archived: true, available: 40 }), pool(4, 'منتهية', { archived: true, won: 9 })];
    settings = { ...DEFAULTS, dailyCap: 40, repeatDays: 3, repeatBy: 'device' };
    await open();
    const numbers = screen.getByRole('group', { name: 'الأرقام' });
    expect([...numbers.children].map((t) => [...t.querySelectorAll('p')].slice(0, 2).map((p) => p.textContent))).toEqual([
      ['المتاح', '1,480'], ['محجوز لمباريات وقرعات', '5'], ['المصروف اليوم', '12'], ['إجمالي المصروف', '96'],
    ]);
    const rows = within(screen.getByRole('table')).getAllByRole('row').slice(1);
    expect(rows.map((r) => [...r.children].map((c) => c.textContent))).toEqual([
      ['عادي 200', '1,480', '5', '90'],
      ['مميز 500فارغة', '0', '0', '6'],
      ['قديمةمؤرشفة', '40', '0', '0'],
      ['منتهيةمؤرشفة', '0', '0', '9'],
    ]);
    expect(screen.queryByText('كل الفئات مؤرشفة: لا فئة يُسحب منها.')).toBeNull();
    expect(screen.getByText('السقف اليومي: 40 كرتاً في اليوم من ساعة الحظ وهدية المشاهدة والقرعة معاً.')).toBeTruthy();
    expect(screen.getByText('منع التكرار: كرت واحد كل 3 أيام للجهاز فقط.')).toBeTruthy();
  });

  it('a new server: no pool, and a way to the tab where they are made', async () => {
    const router = await open();
    expect(screen.queryByText('كل الفئات مؤرشفة: لا فئة يُسحب منها.')).toBeNull();
    fireEvent.click(within(screen.getByRole('region', { name: 'رصيد الفئات' })).getByRole('button', { name: 'الفئات والرفع' }));
    expect(router.state.location.search).toBe('?tab=pools');
    await screen.findByRole('textbox', { name: 'اسم فئة جديدة' });
  });

  it('every pool archived: nothing to draw from, and it says so', async () => {
    pools = [pool(1, 'قديمة', { archived: true, available: 3 })];
    await open();
    expect(screen.getByText('كل الفئات مؤرشفة: لا فئة يُسحب منها.')).toBeTruthy();
  });
});

describe('the words', () => {
  it('the rules in one line each', () => {
    expect(rulesText(DEFAULTS)).toEqual(['السقف اليومي: مفتوح، بلا حد.', 'منع التكرار: كرت واحد كل 7 أيام للجهاز أو العنوان، أيهما طابق.']);
    expect(rulesText({ ...DEFAULTS, dailyCap: 1, repeatBlock: false })).toEqual(['السقف اليومي: كرت واحد في اليوم من ساعة الحظ وهدية المشاهدة والقرعة معاً.', 'منع التكرار: معطَّل (يبقى كرت واحد للشخص في ساعة الحظ الواحدة).']);
    expect(rulesText({ ...DEFAULTS, dailyCap: 2 })[0]).toBe('السقف اليومي: كرتان في اليوم من ساعة الحظ وهدية المشاهدة والقرعة معاً.');
    expect(rulesText({ ...DEFAULTS, dailyCap: 100 })[0]).toBe('السقف اليومي: 100 كرت في اليوم من ساعة الحظ وهدية المشاهدة والقرعة معاً.');
  });

  it('"every N days" as Arabic counts them', () => {
    expect([1, 2, 3, 10, 11, 30, 100, 101, 103, 111, 365].map(everyDays)).toEqual(['يوم', 'يومين', '3 أيام', '10 أيام', '11 يوماً', '30 يوماً', '100 يوم', '101 يوم', '103 أيام', '111 يوماً', '365 يوماً']);
  });
});

describe('reading a cards file', () => {
  it('UTF-8 with or without its mark, and UTF-16 as Windows saves "Unicode" files, with or without the mark', () => {
    const enc = new TextEncoder();
    expect(decodeCards(enc.encode('1111\r\n2222'))).toBe('1111\r\n2222');
    expect(decodeCards(new Uint8Array([0xef, 0xbb, 0xbf, ...enc.encode('1111')]))).toBe('1111');
    expect(decodeCards(utf16le('1111\r\n2222'))).toBe('1111\r\n2222');
    expect(decodeCards(utf16le('48217730', false))).toBe('48217730');
    expect(decodeCards(utf16le('1111\r\n2222\r\n', false))).toBe('1111\r\n2222\r\n');
    expect(decodeCards(utf16be('48217730\n4821'))).toBe('48217730\n4821');
    // an odd number of bytes, and a long file: only its start is looked at
    expect(decodeCards(utf16le('1234567', false).subarray(0, 13))).toBe(new TextDecoder('utf-16le').decode(utf16le('1234567', false).subarray(0, 13)));
    expect(decodeCards(utf16le(Array.from({ length: 500 }, (_, i) => `C${i}`).join('\n'), false)).split('\n')).toHaveLength(500);
    // UTF-8 with an empty byte in it is still UTF-8, and so is a cards file that happens to start with digits
    expect(decodeCards(enc.encode('1111\u00002222\n3333'))).toBe('1111\u00002222\n3333');
    expect(decodeCards(new Uint8Array([0x31, 0, 0x32, 0x33, 0x34, 0x35]))).toBe('1\u00002345');
    // two empty bytes on one side at the start, then none: the whole start is looked at, not its first letters
    expect(decodeCards(new Uint8Array([0x31, 0, 0x32, 0, 0x33, 0x34, 0x35, 0x36]))).toBe('1\u00002\u00003456');
    expect(decodeCards(new Uint8Array([0, 0x31, 0, 0x32, 0x33, 0x34, 0x35, 0x36]))).toBe('\u00001\u000023456');
    // fewer than four bytes are too few to tell
    expect(decodeCards(new Uint8Array([0x37, 0]))).toBe('7\u0000');
    expect(decodeCards(new Uint8Array([0, 0x31, 0x32, 0, 0x33, 0]))).toBe('\u000012\u00003\u0000');
    expect(decodeCards(new Uint8Array([0xfe, 0xff, 0, 0x37, 0, 0x37, 0, 0x0a, 0, 0x38]))).toBe('77\n8');
    // an empty file, and one byte
    expect(decodeCards(new Uint8Array([]))).toBe('');
    expect(decodeCards(enc.encode('7'))).toBe('7');
  });

  it('what is sent stays below nginx\'s own limit (client_max_body_size 1m), with room', () => {
    expect(BODY_MAX_BYTES).toBeGreaterThan(1_000_000);
    expect(BODY_MAX_BYTES).toBeLessThanOrEqual(1024 * 1024 - 8 * 1024);
    expect(bodyBytes({ text: 'كرت' })).toBe(new TextEncoder().encode('{"text":"كرت"}').length);
  });

  it('sends one kind of line ending: the request is smaller, the lines are the same', () => {
    expect(sendable('a\r\nb\rc\nd\r\n\r\ne')).toBe('a\nb\nc\nd\n\ne');
    expect(sendable('a\r\nb').split('\n')).toHaveLength(2);
  });
});

describe('الفئات', () => {
  it('a pool is made, named again, archived and brought back', async () => {
    await open('/admin/cards?tab=pools');
    fireEvent.change(screen.getByRole('textbox', { name: 'اسم فئة جديدة' }), { target: { value: 'عادي 200' } });
    fireEvent.click(screen.getByRole('button', { name: 'أنشئ الفئة' }));
    const item = await screen.findByRole('listitem', { name: 'عادي 200' });
    expect(sent('POST', '/api/admin/cards/pools').map((c) => c.body)).toEqual([{ name: 'عادي 200' }]);
    expect((screen.getByRole('textbox', { name: 'اسم فئة جديدة' }) as HTMLInputElement).value).toBe('');

    fireEvent.click(within(item).getByRole('button', { name: 'تسمية' }));
    fireEvent.change(within(item).getByRole('textbox', { name: 'الاسم الجديد للفئة عادي 200' }), { target: { value: 'عادي 250' } });
    fireEvent.click(within(item).getByRole('button', { name: 'حفظ الاسم' }));
    const renamed = await screen.findByRole('listitem', { name: 'عادي 250' });
    expect(sent('PUT', '/api/admin/cards/pools/1').map((c) => c.body)).toEqual([{ name: 'عادي 250' }]);

    fireEvent.click(within(renamed).getByRole('button', { name: 'أرشفة' }));
    await within(renamed).findByText('مؤرشفة: لا يُرفع إليها ولا يُسحب منها، وكروتها باقية.');
    fireEvent.click(within(renamed).getByRole('button', { name: 'إعادة من الأرشيف' }));
    await waitFor(() => expect(within(renamed).queryByText(/مؤرشفة/)).toBeNull());
    expect(sent('PUT', '/api/admin/cards/pools/1').slice(1).map((c) => c.body)).toEqual([{ archived: true }, { archived: false }]);
  });

  it('an empty name sends nothing; a name refused by the backend says why', async () => {
    override = (c) => (c.method === 'POST' && c.url === '/api/admin/cards/pools' ? refuse(422, 'VALIDATION', 'توجد فئة بهذا الاسم.', { name: 'another pool has this name' }) : null);
    await open('/admin/cards?tab=pools');
    const add = screen.getByRole('button', { name: 'أنشئ الفئة' }) as HTMLButtonElement;
    fireEvent.change(screen.getByRole('textbox', { name: 'اسم فئة جديدة' }), { target: { value: '   ' } });
    expect(add.disabled).toBe(true);
    // Enter in the box sends the form even while its button is off
    fireEvent.submit(screen.getByRole('textbox', { name: 'اسم فئة جديدة' }).closest('form') as HTMLFormElement);
    await act(async () => {});
    expect(sent('POST', '/api/admin/cards/pools')).toEqual([]);
    fireEvent.change(screen.getByRole('textbox', { name: 'اسم فئة جديدة' }), { target: { value: 'مكرر' } });
    fireEvent.click(add);
    expect((await screen.findByRole('alert')).textContent).toBe('توجد فئة بهذا الاسم.');
    expect(sent('POST', '/api/admin/cards/pools').map((c) => c.body)).toEqual([{ name: 'مكرر' }]);
  });

  it('moved up and down: every pool is sent, in the new order', async () => {
    pools = [pool(1, 'أ'), pool(2, 'ب'), pool(3, 'ج', { archived: true })];
    await open('/admin/cards?tab=pools');
    const list = screen.getByRole('list', { name: 'الفئات' });
    expect((within(list).getByRole('button', { name: 'رفع الفئة أ في الترتيب' }) as HTMLButtonElement).disabled).toBe(true);
    expect((within(list).getByRole('button', { name: 'إنزال الفئة ج في الترتيب' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(list).getByRole('button', { name: 'إنزال الفئة أ في الترتيب' }));
    await waitFor(() => expect(within(list).getAllByRole('listitem').map((li) => li.getAttribute('aria-label'))).toEqual(['ب', 'أ', 'ج']));
    expect(sent('PUT', '/api/admin/cards/pools/order').map((c) => c.body)).toEqual([{ ids: [2, 1, 3] }]);
    fireEvent.click(within(list).getByRole('button', { name: 'رفع الفئة ج في الترتيب' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/cards/pools/order').at(-1)?.body).toEqual({ ids: [2, 3, 1] }));
  });

  it('only a pool with no card shows "حذف"; a refusal from the backend is shown', async () => {
    pools = [pool(1, 'فيها', { available: 3 }), pool(2, 'فارغة'), pool(3, 'صُرفت كلها', { won: 4 }), pool(4, 'محجوزة', { reserved: 1 })];
    override = (c) => (c.method === 'DELETE' && c.url === '/api/admin/cards/pools/2' ? refuse(409, 'CONFLICT', 'رُفعت إلى هذه الفئة كروت من قبل: أرشفها بدل حذفها.') : null);
    await open('/admin/cards?tab=pools');
    for (const name of ['فيها', 'صُرفت كلها', 'محجوزة']) expect(within(screen.getByRole('listitem', { name })).queryByRole('button', { name: 'حذف' }), name).toBeNull();
    fireEvent.click(within(screen.getByRole('listitem', { name: 'فارغة' })).getByRole('button', { name: 'حذف' }));
    expect((await screen.findByRole('alert')).textContent).toBe('رُفعت إلى هذه الفئة كروت من قبل: أرشفها بدل حذفها.');
  });
});

describe('رفع كروت', () => {
  it('no pool open: it asks for one first, and offers no file', async () => {
    pools = [pool(1, 'قديمة', { archived: true })];
    await open('/admin/cards?tab=pools');
    expect(screen.getByText('أنشئ فئة أولاً (أو أعد واحدة من الأرشيف)، ثم ارفع إليها.')).toBeTruthy();
    expect(screen.queryByLabelText('ملف الكروت')).toBeNull();
  });

  it('one pool: the file is looked at at once, shown, then added with its description, and the box is ready for the next', async () => {
    pools = [pool(1, 'عادي 200')];
    await open('/admin/cards?tab=pools');
    expect(screen.queryByRole('option', { name: 'اختر الفئة' })).toBeNull();
    fireEvent.change(screen.getByLabelText('وصف الدفعة (اختياري)'), { target: { value: 'كرت 200 ريال' } });
    // as the Windows notepad saves "Unicode": UTF-16 with its mark and CRLF
    await pickFile(utf16le('1111\r\n2222\r\n3333\r\n'), 'ديسمبر.txt');
    const found = await screen.findByRole('status', { name: 'نتيجة فحص الملف' });
    expect(sent('POST', '/api/admin/cards/upload').map((c) => c.body)).toEqual([{ poolId: 1, text: '1111\n2222\n3333\n', fileName: 'ديسمبر.txt', label: 'كرت 200 ريال', commit: false }]);
    expect(found.textContent).toContain('جديد 3');
    expect(found.textContent).toContain('(من 3 أسطر)');
    fireEvent.click(screen.getByRole('button', { name: 'أضف 3 كروت إلى «عادي 200»' }));
    expect((await screen.findByText('أُضيف 3 كروت إلى «عادي 200».')).getAttribute('role')).toBe('status');
    expect(sent('POST', '/api/admin/cards/upload').at(-1)?.body).toEqual({ poolId: 1, text: '1111\n2222\n3333\n', fileName: 'ديسمبر.txt', label: 'كرت 200 ريال', commit: true });
    expect((screen.getByLabelText('ملف الكروت') as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText('وصف الدفعة (اختياري)') as HTMLInputElement).value).toBe('');
    expect(screen.queryByRole('status', { name: 'نتيجة فحص الملف' })).toBeNull();
    // the stock and the uploads follow
    await within(screen.getByRole('listitem', { name: 'عادي 200' })).findByText(/متاح 3 ·/);
    const log = within(screen.getByRole('region', { name: 'سجل الدفعات' })).getByRole('table');
    expect(within(log).getAllByRole('row')[1]?.textContent).toContain('كرت 200 ريال');
  });

  it('two pools: nothing is sent until one is chosen; another pool looks again', async () => {
    pools = [pool(1, 'عادي 200'), pool(2, 'مميز 500')];
    await open('/admin/cards?tab=pools');
    await pickFile('48217730\n');
    expect(screen.getByText('اختر الفئة ليُفحص الملف.')).toBeTruthy();
    expect(sent('POST', '/api/admin/cards/upload')).toEqual([]);
    fireEvent.change(screen.getByLabelText('الفئة'), { target: { value: '2' } });
    await screen.findByRole('button', { name: 'أضف كرتاً واحداً إلى «مميز 500»' });
    fireEvent.change(screen.getByLabelText('الفئة'), { target: { value: '1' } });
    await screen.findByRole('button', { name: 'أضف كرتاً واحداً إلى «عادي 200»' });
    expect(sent('POST', '/api/admin/cards/upload').map((c) => (c.body as { poolId: number }).poolId)).toEqual([2, 1]);
  });

  it('a description of spaces is none; once saved, the file is gone: another pool sends nothing again', async () => {
    pools = [pool(1, 'عادي 200'), pool(2, 'مميز 500')];
    await open('/admin/cards?tab=pools');
    fireEvent.change(screen.getByLabelText('وصف الدفعة (اختياري)'), { target: { value: '   ' } });
    fireEvent.change(screen.getByLabelText('الفئة'), { target: { value: '2' } });
    await pickFile('48217730\n');
    fireEvent.click(await screen.findByRole('button', { name: 'أضف كرتاً واحداً إلى «مميز 500»' }));
    await screen.findByText('أُضيف كرت واحد إلى «مميز 500».');
    expect(sent('POST', '/api/admin/cards/upload').map((c) => (c.body as { label: unknown; commit: boolean }))).toEqual([
      expect.objectContaining({ label: null, commit: false }), expect.objectContaining({ label: null, commit: true }),
    ]);
    fireEvent.change(screen.getByLabelText('الفئة'), { target: { value: '1' } });
    await act(async () => {});
    expect(sent('POST', '/api/admin/cards/upload')).toHaveLength(2);
    expect(screen.queryByRole('button', { name: /^أضف/ })).toBeNull();
  });

  it('two new cards: «أضف كرتين»; what was there before and what is not a card are shown with where they are', async () => {
    pools = [pool(1, 'عادي 200')];
    override = (c) =>
      c.url === '/api/admin/cards/upload'
        ? json({ committed: false, lines: 6, fresh: 2, duplicates: { inFile: 1, existing: 12, samples: ['11110000', '11110001'] }, invalid: { count: 1, samples: [{ line: 5, text: 'user pass' }] }, batch: null } satisfies UploadResult)
        : null;
    await open('/admin/cards?tab=pools');
    await pickFile('x\n');
    const found = await screen.findByRole('status', { name: 'نتيجة فحص الملف' });
    expect(found.textContent).toContain('جديد 2 · مكرر داخل الملف 1 · رُفع من قبل 12 · غير صالح 1');
    expect(found.textContent).toContain('رُفعت من قبل، ولن تُضاف (أول 2): 11110000، 11110001');
    expect(within(found).getByText('11110000').getAttribute('dir')).toBe('ltr');
    expect(within(found).getByRole('listitem').textContent).toBe('السطر 5: user pass');
    expect(screen.getByRole('button', { name: 'أضف كرتين إلى «عادي 200»' })).toBeTruthy();
  });

  it('nothing new: no button, and why', async () => {
    pools = [pool(1, 'عادي 200')];
    override = (c) => (c.url === '/api/admin/cards/upload' ? json({ committed: false, lines: 1, fresh: 0, duplicates: { inFile: 0, existing: 1, samples: ['48217730'] }, invalid: { count: 0, samples: [] }, batch: null }) : null);
    await open('/admin/cards?tab=pools');
    await pickFile('48217730\n');
    await screen.findByText('لا كرت جديداً في هذا الملف: لا شيء يُضاف.');
    expect(screen.getByRole('status', { name: 'نتيجة فحص الملف' }).textContent).toContain('رُفعت من قبل، ولن تُضاف: 48217730');
    expect(screen.getByRole('status', { name: 'نتيجة فحص الملف' }).textContent).toContain('(من سطر واحد)');
    expect(screen.queryByRole('button', { name: /^أضف/ })).toBeNull();
  });

  it('too large for one upload: said before anything is sent, whatever the file\'s encoding', async () => {
    pools = [pool(1, 'عادي 200')];
    await open('/admin/cards?tab=pools');
    // 22,000 cards of 48 characters as UTF-8: about 1.1 MB once its line endings are made one
    const big = Array.from({ length: 22_000 }, (_, i) => `${String(i).padStart(8, '0')}${'k'.repeat(40)}`).join('\r\n');
    await pickFile(big);
    expect((await screen.findByRole('alert')).textContent).toBe('الملف أكبر مما يُرفع مرة واحدة: حتى 20,000 كرت ونحو 1 ميجابايت. قسّمه إلى ملفين.');
    expect(sent('POST', '/api/admin/cards/upload')).toEqual([]);
    // a file larger than any cards file is not even read
    const huge = new File([new Uint8Array(FILE_READ_MAX + 1)], 'huge.txt');
    const read = vi.spyOn(huge, 'arrayBuffer');
    await pickFile('', 'huge.txt', huge);
    expect(read).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('قسّمه إلى ملفين');
    expect(sent('POST', '/api/admin/cards/upload')).toEqual([]);
  });

  it('the same 20,000 cards saved by Windows as "Unicode": over 1 MB on the disk, half that once read, and sent', async () => {
    pools = [pool(1, 'عادي 200')];
    await open('/admin/cards?tab=pools');
    const text = Array.from({ length: 20_000 }, (_, i) => `NGX${String(i).padStart(21, '0')}`).join('\r\n');
    const bytes = utf16le(text);
    expect(bytes.length).toBeGreaterThan(1_000_000);
    await pickFile(bytes);
    await screen.findByRole('status', { name: 'نتيجة فحص الملف' });
    const body = sent('POST', '/api/admin/cards/upload')[0]?.body as { text: string };
    expect(body.text.split('\n')).toHaveLength(20_000);
    expect(new TextEncoder().encode(JSON.stringify(body)).length).toBeLessThan(BODY_MAX_BYTES);
  });

  it('the backend\'s refusals in the owner\'s words: too large (nginx\'s own page), no card, an archived pool', async () => {
    pools = [pool(1, 'عادي 200')];
    let answer: Response = new Response('<html>413 Request Entity Too Large</html>', { status: 413 });
    override = (c) => (c.url === '/api/admin/cards/upload' ? answer : null);
    await open('/admin/cards?tab=pools');
    await pickFile('1111\n');
    expect((await screen.findByRole('alert')).textContent).toContain('الملف أكبر مما يُرفع مرة واحدة');
    answer = refuse(422, 'VALIDATION', 'تحقق من القيم المدخلة.', { text: 'no card: one card on each line' });
    await pickFile('   \n');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('لا كرت في هذا الملف. اكتب كل كرت في سطر.'));
    answer = refuse(422, 'VALIDATION', 'هذه الفئة مؤرشفة: أعدها أولاً أو اختر غيرها.', { poolId: 'archived' });
    await pickFile('2222\n');
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('هذه الفئة مؤرشفة: أعدها أولاً أو اختر غيرها.'));
  });
});

describe('on a phone', () => {
  it('every table scrolls inside its own box, which holds the labels kept for screen readers (Chrome at 390px)', async () => {
    pools = [pool(1, 'عادي 200', { available: 3 })];
    batches = [batch(1)];
    wins = { items: [win(1)], total: 1 };
    for (const tab of ['', '?tab=pools', '?tab=wins']) {
      const { unmount } = render(<div />);
      unmount();
      document.body.innerHTML = '';
      await open(`/admin/cards${tab}`);
      await screen.findByRole('table');
      const boxes = [...document.querySelectorAll('.overflow-x-auto')].filter((e) => e.querySelector('table'));
      expect(boxes.length, tab).toBeGreaterThan(0);
      for (const box of boxes) expect(box.classList.contains('relative'), tab).toBe(true);
    }
  });
});

describe('سجل الدفعات', () => {
  it('each upload with where its cards stand; the free ones of a wrong upload are taken back after a question', async () => {
    pools = [pool(1, 'عادي 200', { available: 3 })];
    batches = [batch(2, { label: 'الخاطئة', available: 3, won: 1, added: 4 }), batch(1, { available: 0, won: 3 }), batch(3, { pool: null, roundId: 7, available: 2, fileName: null, createdBy: null }), batch(4, { pool: null, raffleRoundId: 2, available: 4, fileName: null })];
    await open('/admin/cards?tab=pools');
    const log = within(await screen.findByRole('region', { name: 'سجل الدفعات' })).getByRole('table');
    const rows = within(log).getAllByRole('row').slice(1);
    expect(rows[0]?.textContent).toContain('الخاطئة');
    expect(rows[0]?.textContent).toContain('متاح 3 · مصروف 1');
    expect(rows[2]?.textContent).toContain('كروت خاصة بمباراة');
    expect(rows[3]?.textContent).toContain('كروت خاصة بقرعة');
    expect(rows[3]?.textContent).not.toContain('بمباراة');
    // nothing to take back from a batch with no free card, nor from a match's own cards
    expect(within(rows[1] as HTMLElement).queryByRole('button')).toBeNull();
    expect(within(rows[2] as HTMLElement).queryByRole('button')).toBeNull();
    expect(within(rows[3] as HTMLElement).queryByRole('button')).toBeNull();
    fireEvent.click(within(rows[0] as HTMLElement).getByRole('button', { name: /^استرداد المتاح من دفعة/ }));
    expect(within(rows[0] as HTMLElement).getByText(/الكروت التي لم تُصرف من هذه الدفعة \(3\) تُحذف/)).toBeTruthy();
    expect(sent('DELETE', '/api/admin/cards/batches/2/available')).toEqual([]);
    fireEvent.click(within(rows[0] as HTMLElement).getByRole('button', { name: 'نعم، استردّها' }));
    await waitFor(() => expect(within(log).getAllByRole('row')[1]?.textContent).toContain('استُردّ 3'));
    expect(sent('DELETE', '/api/admin/cards/batches/2/available')).toHaveLength(1);
  });
});

describe('طرق التوزيع: ساعة الحظ', () => {
  const lucky = (more: Partial<LuckyAdmin> = {}): LuckyAdmin => ({
    settings: { enabled: true, start: '21:00', count: 20, minutes: 60, poolId: 1 },
    pool: { id: 1, name: 'عادي 200', available: 300, archived: false },
    problem: null,
    state: { status: 'waiting', now: '2026-12-07T15:00:00Z', startAt: '2026-12-07T18:00:00Z', endAt: '2026-12-07T19:00:00Z', given: 0, remaining: 0, count: 20, endedBy: null, previous: null },
    window: { startAt: '2026-12-07T18:00:00Z', endAt: '2026-12-07T19:00:00Z', open: false },
    ...more,
  });

  it('the words: why subscribers do not see it, what is wrong with its pool, how it stands now, its line in the overview', () => {
    expect(luckyProblemText(lucky())).toBeNull();
    expect(luckyProblemText(lucky({ problem: 'system_off' }))).toBe('الزر العام موقوف: لا يرى المشتركون ساعة الحظ حتى تشغّله من أعلى الصفحة.');
    expect(luckyProblemText(lucky({ problem: 'off' }))).toBe('ساعة الحظ موقوفة: لا يراها المشتركون.');
    expect(luckyProblemText(lucky({ problem: 'no_pool', pool: null }))).toBe('اختر الفئة التي تُسحب منها الكروت: بلا فئة لا يراها المشتركون.');
    expect(luckyProblemText(lucky({ problem: 'pool_gone', pool: null }))).toBe('الفئة المختارة حُذفت: اختر غيرها.');
    expect(luckyProblemText(lucky({ problem: 'pool_archived', pool: { id: 1, name: 'قديمة', available: 3, archived: true } }))).toBe('الفئة «قديمة» مؤرشفة: أعدها من الأرشيف أو اختر غيرها.');

    expect(luckyStockText(lucky())).toBeNull();
    expect(luckyStockText(lucky({ pool: { id: 1, name: 'عادي 200', available: 0, archived: false } }))).toBe('الفئة «عادي 200» فارغة: ستظهر الساعة للمشتركين ثم «نفدت الكروت». ارفع إليها كروتاً.');
    expect(luckyStockText(lucky({ pool: { id: 1, name: 'عادي 200', available: 7, archived: false } }))).toBe('في الفئة «عادي 200» 7 كروت فقط، أقل من عدد الساعة (20).');
    expect(luckyStockText(lucky({ pool: { id: 1, name: 'عادي 200', available: 20, archived: false } }))).toBeNull();
    // a hidden hour is not also told about its pool
    expect(luckyStockText(lucky({ problem: 'off', pool: { id: 1, name: 'عادي 200', available: 0, archived: false } }))).toBeNull();

    expect(luckyNowText(lucky())).toBe('تفتح اليوم 9:00 م.');
    expect(luckyNowText(lucky({ state: { status: 'open', now: '2026-12-07T18:10:00Z', startAt: '2026-12-07T18:00:00Z', endAt: '2026-12-07T19:00:00Z', given: 7, remaining: 13, count: 20, endedBy: null, previous: null } }))).toBe('مفتوحة الآن: صُرف 7 من 20، وتنتهي اليوم 10:00 م.');
    expect(luckyNowText(lucky({ state: { status: 'ended', now: '2026-12-07T18:10:00Z', startAt: '2026-12-07T18:00:00Z', endAt: '2026-12-07T19:00:00Z', given: 20, remaining: 0, count: 20, endedBy: 'sold_out', previous: null } }))).toBe('انتهت كروت هذه الساعة (نفدت): صُرف 20 من 20.');
    expect(luckyNowText(lucky({ state: { status: 'ended', now: '2026-12-07T18:10:00Z', startAt: '2026-12-07T18:00:00Z', endAt: '2026-12-07T19:00:00Z', given: 4, remaining: 0, count: 20, endedBy: 'daily_cap', previous: null } }))).toBe('انتهت كروت هذه الساعة (بلغ السقف اليومي): صُرف 4 من 20.');
    expect(luckyNowText(lucky({ state: { status: 'waiting', now: '2026-12-07T20:00:00Z', startAt: '2026-12-08T18:00:00Z', endAt: '2026-12-08T19:00:00Z', given: 0, remaining: 0, count: 20, endedBy: null, previous: { startAt: '2026-12-07T18:00:00Z', given: 20 } } }))).toBe('ساعة اليوم انتهت وصُرف فيها 20. تفتح غداً 9:00 م.');
    expect(luckyNowText(lucky({ problem: 'off', state: { status: 'hidden', now: '2026-12-07T15:00:00Z' } }))).toBe('لو كانت تعمل: تفتح اليوم 9:00 م.');
    expect(luckyNowText(lucky({ problem: 'off', state: { status: 'hidden', now: '2026-12-07T18:10:00Z' }, window: { startAt: '2026-12-07T18:00:00Z', endAt: '2026-12-07T19:00:00Z', open: true } }))).toBe('لو كانت تعمل: مفتوحة الآن حتى اليوم 10:00 م.');

    expect(luckyRule(lucky())).toBe('ساعة الحظ: كل يوم 9:00 م لمدة 60 دقيقة، 20 كرتاً من «عادي 200».');
    expect(luckyRule(lucky({ settings: { enabled: true, start: '08:30', count: 3, minutes: 5, poolId: null }, pool: null }))).toBe('ساعة الحظ: كل يوم 8:30 ص لمدة 5 دقائق، 3 كروت، بلا فئة.');
    expect(luckyRule(lucky({ settings: { enabled: false, start: '21:00', count: 20, minutes: 60, poolId: 1 } }))).toBe('ساعة الحظ: موقوفة.');
  });

  it('the overview says the hour\'s rule first', async () => {
    pools = [pool(1, 'عادي 200', { available: 300 })];
    luckySettings = { enabled: true, start: '21:00', count: 20, minutes: 60, poolId: 1 };
    await open();
    const rules = screen.getByRole('region', { name: 'القواعد العامة' });
    expect(within(rules).getAllByRole('paragraph').map((p) => p.textContent)[0]).toBe('ساعة الحظ: كل يوم 9:00 م لمدة 60 دقيقة، 20 كرتاً من «عادي 200».');
  });

  it('a new server: off, no pool, the warnings, and nothing to save until something changes', async () => {
    pools = [pool(1, 'عادي 200', { available: 300 }), pool(2, 'قديمة', { archived: true })];
    await open('/admin/cards?tab=methods');
    const form = screen.getByRole('form', { name: 'ساعة الحظ' });
    expect((within(form).getByRole('checkbox', { name: 'تشغيل ساعة الحظ' }) as HTMLInputElement).checked).toBe(false);
    expect((within(form).getByLabelText('موعد البدء (بتوقيت اليمن)') as HTMLInputElement).value).toBe('21:00');
    expect((within(form).getByLabelText('المدة بالدقائق') as HTMLInputElement).value).toBe('60');
    expect((within(form).getByLabelText('عدد الكروت في الساعة') as HTMLInputElement).value).toBe('20');
    // the archived pool is not offered; "choose" is, while nothing is chosen
    expect(within(within(form).getByLabelText('الفئة التي تُسحب منها')).getAllByRole('option').map((o) => o.textContent)).toEqual(['اختر الفئة', 'عادي 200 (300 متاح)']);
    expect(within(form).getByText('الزر العام موقوف: لا يرى المشتركون ساعة الحظ حتى تشغّله من أعلى الصفحة.')).toBeTruthy();
    expect(within(form).getByRole('status', { name: 'حال ساعة الحظ' }).textContent).toBe('لو كانت تعمل: تفتح اليوم 9:00 م.');
    expect((within(form).getByRole('button', { name: 'حفظ ساعة الحظ' }) as HTMLButtonElement).disabled).toBe(true);
    // the prediction: its switch, its counts, the way to its tab (T129.5)
    const predict = screen.getByRole('region', { name: 'توقّع المباراة واربح' });
    expect(within(predict).getByRole('switch', { name: 'تشغيل توقّع المباراة' }).getAttribute('aria-checked')).toBe('false');
    expect(within(predict).getByRole('status', { name: 'حال توقّع المباراة' }).textContent).toBe('مفتوحة للتوقع: 0 · تنتظر النتيجة: 0');
    expect(within(predict).getByText('الزر العام موقوف: لا يرى المشتركون التوقع حتى تشغّله من أعلى الصفحة.')).toBeTruthy();
  });

  it('turned on with a time, minutes, count and pool: only what changed is sent; the form then starts from what is saved', async () => {
    pools = [pool(1, 'عادي 200', { available: 300 }), pool(2, 'مميز 500', { available: 40 })];
    settings = { ...DEFAULTS, enabled: true };
    await open('/admin/cards?tab=methods');
    const form = () => screen.getByRole('form', { name: 'ساعة الحظ' });
    fireEvent.click(within(form()).getByRole('checkbox', { name: 'تشغيل ساعة الحظ' }));
    fireEvent.change(within(form()).getByLabelText('موعد البدء (بتوقيت اليمن)'), { target: { value: '22:30' } });
    fireEvent.change(within(form()).getByLabelText('عدد الكروت في الساعة'), { target: { value: '10' } });
    fireEvent.change(within(form()).getByLabelText('الفئة التي تُسحب منها'), { target: { value: '2' } });
    fireEvent.click(within(form()).getByRole('button', { name: 'حفظ ساعة الحظ' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/settings')).toHaveLength(1));
    expect(sent('PUT', '/api/admin/settings')[0]?.body).toEqual({ changes: { 'cards.lucky.enabled': true, 'cards.lucky.start': '22:30', 'cards.lucky.count': 10, 'cards.lucky.pool': 2 } });
    await waitFor(() => expect((within(form()).getByLabelText('الفئة التي تُسحب منها') as HTMLSelectElement).value).toBe('2'));
    // saved: nothing more to send, and no "choose" any more
    expect((within(form()).getByRole('button', { name: 'حفظ ساعة الحظ' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(within(form()).getByLabelText('الفئة التي تُسحب منها')).queryByRole('option', { name: 'اختر الفئة' })).toBeNull();
    goTo('نظرة عامة');
    await screen.findByText('ساعة الحظ: كل يوم 10:30 م لمدة 60 دقيقة، 10 كروت من «مميز 500».');
  });

  it('settings saved elsewhere (another window of the panel) reach the form when the page reads again', async () => {
    pools = [pool(1, 'عادي 200', { available: 300 })];
    await open('/admin/cards?tab=methods');
    expect((screen.getByLabelText('عدد الكروت في الساعة') as HTMLInputElement).value).toBe('20');
    luckySettings = { ...luckySettings, count: 7, start: '22:15' };
    // the switch above the tabs reads the page again after its save
    fireEvent.click(screen.getByRole('switch', { name: 'تشغيل نظام الكروت المجانية' }));
    await waitFor(() => expect((screen.getByLabelText('عدد الكروت في الساعة') as HTMLInputElement).value).toBe('7'));
    expect((screen.getByLabelText('موعد البدء (بتوقيت اليمن)') as HTMLInputElement).value).toBe('22:15');
  });

  it('wrong numbers are said beside the form and nothing is sent', async () => {
    pools = [pool(1, 'عادي 200', { available: 300 })];
    await open('/admin/cards?tab=methods');
    const form = screen.getByRole('form', { name: 'ساعة الحظ' });
    for (const [label, value, words] of [
      ['المدة بالدقائق', '4', 'المدة عدد صحيح من 5 إلى 720 دقيقة.'], ['المدة بالدقائق', '721', 'المدة عدد صحيح من 5 إلى 720 دقيقة.'],
      ['عدد الكروت في الساعة', '0', 'العدد صحيح من 1 إلى 10,000.'], ['عدد الكروت في الساعة', '10001', 'العدد صحيح من 1 إلى 10,000.'], ['عدد الكروت في الساعة', '2.5', 'العدد صحيح من 1 إلى 10,000.'],
      ['موعد البدء (بتوقيت اليمن)', '', 'اكتب الموعد ساعةً ودقيقة.'],
    ] as const) {
      const box = within(form).getByLabelText(label) as HTMLInputElement;
      const before = box.value;
      fireEvent.change(box, { target: { value } });
      expect(within(form).getByText(words), `${label} = ${value}`).toBeTruthy();
      expect((within(form).getByRole('button', { name: 'حفظ ساعة الحظ' }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.change(box, { target: { value: before } });
    }
    for (const [label, value] of [['المدة بالدقائق', '5'], ['المدة بالدقائق', '720'], ['عدد الكروت في الساعة', '1'], ['عدد الكروت في الساعة', '10000']] as const) {
      fireEvent.change(within(form).getByLabelText(label), { target: { value } });
      expect(within(form).queryAllByRole('alert'), `${label} = ${value}`).toEqual([]);
    }
    expect(sent('PUT', '/api/admin/settings')).toEqual([]);
  });

  it('its pool archived since: still offered as it is, with the warning; another one can be chosen', async () => {
    pools = [pool(1, 'عادي 200', { available: 300 }), pool(2, 'قديمة', { archived: true, available: 4 })];
    settings = { ...DEFAULTS, enabled: true };
    luckySettings = { enabled: true, start: '21:00', count: 20, minutes: 60, poolId: 2 };
    await open('/admin/cards?tab=methods');
    const form = screen.getByRole('form', { name: 'ساعة الحظ' });
    expect(within(form).getByText('الفئة «قديمة» مؤرشفة: أعدها من الأرشيف أو اختر غيرها.')).toBeTruthy();
    expect(within(within(form).getByLabelText('الفئة التي تُسحب منها')).getAllByRole('option').map((o) => o.textContent)).toEqual(['عادي 200 (300 متاح)', 'قديمة (4 متاح) · مؤرشفة']);
    fireEvent.change(within(form).getByLabelText('الفئة التي تُسحب منها'), { target: { value: '1' } });
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ ساعة الحظ' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/settings').at(-1)?.body).toEqual({ changes: { 'cards.lucky.pool': 1 } }));
  });

  it('its pool deleted since: said, and "choose" stands where it was', async () => {
    pools = [pool(1, 'عادي 200', { available: 300 })];
    settings = { ...DEFAULTS, enabled: true };
    luckySettings = { enabled: true, start: '21:00', count: 20, minutes: 60, poolId: 9 };
    await open('/admin/cards?tab=methods');
    const form = screen.getByRole('form', { name: 'ساعة الحظ' });
    expect(within(form).getByText('الفئة المختارة حُذفت: اختر غيرها.')).toBeTruthy();
    expect((within(form).getByLabelText('الفئة التي تُسحب منها') as HTMLSelectElement).value).toBe('');
  });

  it('a value the backend refuses is said, with its key', async () => {
    pools = [pool(1, 'عادي 200', { available: 300 })];
    override = (c) => (c.method === 'PUT' && c.url === '/api/admin/settings' ? refuse(422, 'VALIDATION', 'تحقق من القيم المدخلة.', { 'cards.lucky.count': 'a whole number from 1 to 10000' }) : null);
    await open('/admin/cards?tab=methods');
    const form = screen.getByRole('form', { name: 'ساعة الحظ' });
    fireEvent.change(within(form).getByLabelText('عدد الكروت في الساعة'), { target: { value: '30' } });
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ ساعة الحظ' }));
    expect((await within(form).findByRole('alert')).textContent).toBe('القيمة مرفوضة (cards.lucky.count): a whole number from 1 to 10000');
  });
});

describe('طرق التوزيع: هدية المشاهدة', () => {
  const treasure = (more: Partial<TreasureAdmin> = {}): TreasureAdmin => ({
    settings: { ...TREASURE_DEFAULTS, enabled: true, poolId: 1 },
    pool: { id: 1, name: 'عادي 200', available: 300, archived: false },
    problem: null,
    givenToday: 0,
    stopped: null,
    excluded: { devices: 0, addresses: 0 },
    ...more,
  });

  it('the words: why no one sees it, why no box goes now, its line in the overview', () => {
    expect(treasureProblemText(treasure())).toBeNull();
    expect(treasureProblemText(treasure({ problem: 'system_off' }))).toBe('الزر العام موقوف: لا يرى المشتركون هدية المشاهدة حتى تشغّله من أعلى الصفحة.');
    expect(treasureProblemText(treasure({ problem: 'off' }))).toBe('هدية المشاهدة موقوفة: لا يراها المشتركون.');
    expect(treasureProblemText(treasure({ problem: 'no_pool', pool: null }))).toBe('اختر الفئة التي تُسحب منها الكروت: بلا فئة لا يراه المشتركون.');
    expect(treasureProblemText(treasure({ problem: 'pool_gone', pool: null }))).toBe('الفئة المختارة حُذفت: اختر غيرها.');
    expect(treasureProblemText(treasure({ problem: 'pool_archived', pool: { id: 1, name: 'قديمة', available: 3, archived: true } }))).toBe('الفئة «قديمة» مؤرشفة: أعدها من الأرشيف أو اختر غيرها.');

    expect(treasureStoppedText(treasure())).toBeNull();
    expect(treasureStoppedText(treasure({ stopped: 'stock', pool: { id: 1, name: 'عادي 200', available: 0, archived: false } }))).toBe('الفئة «عادي 200» فارغة: لا صندوق لأحد حتى ترفع إليها كروتاً.');
    expect(treasureStoppedText(treasure({ stopped: 'daily_cap' }))).toBe('بلغ السقف اليومي: لا صناديق حتى منتصف الليل.');
    expect(treasureStoppedText(treasure({ stopped: 'share' }))).toBe('بلغت حصة هدية المشاهدة اليومية: لا صناديق حتى منتصف الليل.');
    // a hidden treasure is not also told why no box goes
    expect(treasureStoppedText(treasure({ problem: 'off', stopped: 'stock' }))).toBeNull();

    expect(watchTime(120)).toBe('دقيقتين');
    expect(watchTime(60)).toBe('دقيقة');
    expect(watchTime(600)).toBe('10 دقائق');
    expect(watchTime(90)).toBe('90 ثانية');
    expect(watchTime(10)).toBe('10 ثوانٍ');
    expect(downloadRuleText({ ...TREASURE_DEFAULTS, dlGb: 1.5, dlHours: 1 })).toBe('من حمّل أكثر من 1.5 جيجابايت في 24 ساعة يُستثنى ساعة واحدة');
    expect(downloadRuleText({ ...TREASURE_DEFAULTS, dlHours: 2 })).toBe('من حمّل أكثر من 2 جيجابايت في 24 ساعة يُستثنى ساعتين');

    expect(treasureRule(treasure())).toBe('هدية المشاهدة: بعد دقيقتين من المشاهدة، احتمال 20% من «عادي 200»؛ من حمّل أكثر من 2 جيجابايت في 24 ساعة يُستثنى 24 ساعة.');
    expect(treasureRule(treasure({ settings: { ...TREASURE_DEFAULTS, enabled: true, seconds: 90, chance: 100, daily: 30, poolId: null, dlBlock: false }, pool: null }))).toBe('هدية المشاهدة: بعد 90 ثانية من المشاهدة، احتمال 100%، حتى 30 كرتاً في اليوم، بلا فئة.');
    expect(treasureRule(treasure({ settings: { ...TREASURE_DEFAULTS, poolId: 1 } }))).toBe('هدية المشاهدة: موقوفة.');
  });

  it('the overview says its rule after the lucky hour\'s', async () => {
    pools = [pool(1, 'عادي 200', { available: 300 })];
    treasureSettings = { ...TREASURE_DEFAULTS, enabled: true, seconds: 300, chance: 15, daily: 10, poolId: 1 };
    await open();
    const rules = screen.getByRole('region', { name: 'القواعد العامة' });
    expect(within(rules).getAllByRole('paragraph').map((p) => p.textContent)[1]).toBe('هدية المشاهدة: بعد 5 دقائق من المشاهدة، احتمال 15%، حتى 10 كروت في اليوم من «عادي 200»؛ من حمّل أكثر من 2 جيجابايت في 24 ساعة يُستثنى 24 ساعة.');
  });

  it('a new server: off, the defaults, no pool, the warning, the count today, and nothing to save', async () => {
    pools = [pool(1, 'عادي 200', { available: 300 }), pool(2, 'قديمة', { archived: true })];
    treasureExtra = { givenToday: 4 };
    await open('/admin/cards?tab=methods');
    const form = screen.getByRole('form', { name: 'هدية المشاهدة' });
    expect((within(form).getByRole('checkbox', { name: 'تشغيل هدية المشاهدة' }) as HTMLInputElement).checked).toBe(false);
    expect(within(form).queryByLabelText(/صفحات/)).toBeNull();
    expect((within(form).getByLabelText('مدة المشاهدة') as HTMLInputElement).value).toBe('120');
    expect(within(form).getByText('ثانية (دقيقتين)')).toBeTruthy();
    expect((within(form).getByLabelText('احتمال الصندوق') as HTMLInputElement).value).toBe('20');
    expect((within(form).getByLabelText('حصة الهدية في اليوم (0 بلا حصة)') as HTMLInputElement).value).toBe('0');
    expect(within(within(form).getByLabelText('الفئة التي تُسحب منها')).getAllByRole('option').map((o) => o.textContent)).toEqual(['اختر الفئة', 'عادي 200 (300 متاح)']);
    expect(within(form).getByText('الزر العام موقوف: لا يرى المشتركون هدية المشاهدة حتى تشغّله من أعلى الصفحة.')).toBeTruthy();
    expect(within(form).getByRole('status', { name: 'حال هدية المشاهدة' }).textContent).toBe('صُرف اليوم من هدية المشاهدة: 4. المستثنون الآن لتحميلهم: لا أجهزة ولا عناوين.');
    // the downloaders and the two texts, as the server's defaults
    expect((within(form).getByRole('checkbox', { name: 'استثناء من يحمّل كثيراً من هدية المشاهدة' }) as HTMLInputElement).checked).toBe(true);
    expect((within(form).getByLabelText('حد التحميل في 24 ساعة') as HTMLInputElement).value).toBe('2');
    expect((within(form).getByLabelText('مدة الاستثناء') as HTMLInputElement).value).toBe('24');
    expect((within(form).getByLabelText('شرح الهدية') as HTMLTextAreaElement).value).toBe(TREASURE_DEFAULTS.note);
    expect((within(form).getByLabelText('رسالة الاستثناء') as HTMLTextAreaElement).value).toBe(TREASURE_DEFAULTS.dlNote);
    expect((within(form).getByRole('button', { name: 'حفظ هدية المشاهدة' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('turned on with its numbers and pool: only what changed is sent; the form then starts from what is saved', async () => {
    pools = [pool(1, 'عادي 200', { available: 300 }), pool(2, 'مميز 500', { available: 40 })];
    settings = { ...DEFAULTS, enabled: true };
    await open('/admin/cards?tab=methods');
    const form = () => screen.getByRole('form', { name: 'هدية المشاهدة' });
    fireEvent.click(within(form()).getByRole('checkbox', { name: 'تشغيل هدية المشاهدة' }));
    fireEvent.change(within(form()).getByLabelText('مدة المشاهدة'), { target: { value: '300' } });
    fireEvent.change(within(form()).getByLabelText('احتمال الصندوق'), { target: { value: '35' } });
    fireEvent.change(within(form()).getByLabelText('حصة الهدية في اليوم (0 بلا حصة)'), { target: { value: '25' } });
    fireEvent.change(within(form()).getByLabelText('الفئة التي تُسحب منها'), { target: { value: '2' } });
    fireEvent.click(within(form()).getByRole('button', { name: 'حفظ هدية المشاهدة' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/settings')).toHaveLength(1));
    expect(sent('PUT', '/api/admin/settings')[0]?.body).toEqual({ changes: { 'cards.treasure.enabled': true, 'cards.treasure.seconds': 300, 'cards.treasure.chance': 35, 'cards.treasure.daily': 25, 'cards.treasure.pool': 2 } });
    await waitFor(() => expect((within(form()).getByLabelText('الفئة التي تُسحب منها') as HTMLSelectElement).value).toBe('2'));
    expect((within(form()).getByRole('button', { name: 'حفظ هدية المشاهدة' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(form()).queryByText(/هدية المشاهدة موقوفة/)).toBeNull();
    goTo('نظرة عامة');
    await screen.findByText('هدية المشاهدة: بعد 5 دقائق من المشاهدة، احتمال 35%، حتى 25 كرتاً في اليوم من «مميز 500»؛ من حمّل أكثر من 2 جيجابايت في 24 ساعة يُستثنى 24 ساعة.');
  });

  it('wrong numbers are said beside the form and nothing is sent; the edges are fine', async () => {
    pools = [pool(1, 'عادي 200', { available: 300 })];
    await open('/admin/cards?tab=methods');
    const form = screen.getByRole('form', { name: 'هدية المشاهدة' });
    for (const [label, value, words] of [
      ['مدة المشاهدة', '9', 'مدة المشاهدة صحيحة من 10 إلى 3600 ثانية.'], ['مدة المشاهدة', '3601', 'مدة المشاهدة صحيحة من 10 إلى 3600 ثانية.'], ['مدة المشاهدة', '', 'مدة المشاهدة صحيحة من 10 إلى 3600 ثانية.'],
      ['حد التحميل في 24 ساعة', '0', 'حد التحميل من 0.5 إلى 1000 جيجابايت، بخطوات نصف جيجا (2 أو 2.5).'], ['حد التحميل في 24 ساعة', '0.4', 'حد التحميل من 0.5 إلى 1000 جيجابايت، بخطوات نصف جيجا (2 أو 2.5).'], ['حد التحميل في 24 ساعة', '1.3', 'حد التحميل من 0.5 إلى 1000 جيجابايت، بخطوات نصف جيجا (2 أو 2.5).'], ['حد التحميل في 24 ساعة', '1000.5', 'حد التحميل من 0.5 إلى 1000 جيجابايت، بخطوات نصف جيجا (2 أو 2.5).'], ['حد التحميل في 24 ساعة', '2,5', 'حد التحميل من 0.5 إلى 1000 جيجابايت، بخطوات نصف جيجا (2 أو 2.5).'],
      ['مدة الاستثناء', '0', 'مدة الاستثناء صحيحة من 1 إلى 168 ساعة.'], ['مدة الاستثناء', '169', 'مدة الاستثناء صحيحة من 1 إلى 168 ساعة.'], ['مدة الاستثناء', '1.5', 'مدة الاستثناء صحيحة من 1 إلى 168 ساعة.'],
      ['شرح الهدية', 'م'.repeat(NOTE_MAX + 1), 'الرسالة حتى 300 حرف.'], ['رسالة الاستثناء', ' ' + 'م'.repeat(NOTE_MAX + 1), 'الرسالة حتى 300 حرف.'],
      ['احتمال الصندوق', '0', 'الاحتمال صحيح من 1 إلى 100.'], ['احتمال الصندوق', '101', 'الاحتمال صحيح من 1 إلى 100.'], ['احتمال الصندوق', '100.5', 'الاحتمال صحيح من 1 إلى 100.'],
      ['حصة الهدية في اليوم (0 بلا حصة)', '-1', 'الحصة صحيحة من 0 إلى 100,000.'], ['حصة الهدية في اليوم (0 بلا حصة)', '100001', 'الحصة صحيحة من 0 إلى 100,000.'],
    ] as const) {
      const box = within(form).getByLabelText(label) as HTMLInputElement;
      const before = box.value;
      fireEvent.change(box, { target: { value } });
      expect(within(form).getByText(words), `${label} = ${value}`).toBeTruthy();
      expect((within(form).getByRole('button', { name: 'حفظ هدية المشاهدة' }) as HTMLButtonElement).disabled).toBe(true);
      fireEvent.change(box, { target: { value: before } });
    }
    for (const [label, value] of [['مدة المشاهدة', '10'], ['مدة المشاهدة', '3600'], ['حد التحميل في 24 ساعة', '0.5'], ['حد التحميل في 24 ساعة', '2.50'], ['حد التحميل في 24 ساعة', '1000'], ['مدة الاستثناء', '1'], ['مدة الاستثناء', '168'], ['شرح الهدية', ''], ['شرح الهدية', `  ${'م'.repeat(NOTE_MAX)}  `], ['احتمال الصندوق', '1'], ['احتمال الصندوق', '100'], ['حصة الهدية في اليوم (0 بلا حصة)', '0'], ['حصة الهدية في اليوم (0 بلا حصة)', '100000']] as const) {
      fireEvent.change(within(form).getByLabelText(label), { target: { value } });
      expect(within(form).queryAllByRole('alert'), `${label} = ${value}`).toEqual([]);
    }
    expect(sent('PUT', '/api/admin/settings')).toEqual([]);
  });

  it('settings saved elsewhere reach the form when the page reads again', async () => {
    pools = [pool(1, 'عادي 200', { available: 300 })];
    await open('/admin/cards?tab=methods');
    expect((screen.getByLabelText('احتمال الصندوق') as HTMLInputElement).value).toBe('20');
    treasureSettings = { ...treasureSettings, chance: 45, dlHours: 12 };
    fireEvent.click(screen.getByRole('switch', { name: 'تشغيل نظام الكروت المجانية' }));
    await waitFor(() => expect((screen.getByLabelText('احتمال الصندوق') as HTMLInputElement).value).toBe('45'));
    expect((screen.getByLabelText('مدة الاستثناء') as HTMLInputElement).value).toBe('12');
  });

  it('the downloaders and the two texts: only what changed is sent, spaces around a text are no change; who is left out now is said', async () => {
    pools = [pool(1, 'عادي 200', { available: 300 })];
    settings = { ...DEFAULTS, enabled: true };
    treasureSettings = { ...TREASURE_DEFAULTS, enabled: true, poolId: 1 };
    treasureExtra = { excluded: { devices: 3, addresses: 1 } };
    await open('/admin/cards?tab=methods');
    const form = () => screen.getByRole('form', { name: 'هدية المشاهدة' });
    expect(within(form()).getByRole('status', { name: 'حال هدية المشاهدة' }).textContent).toBe('صُرف اليوم من هدية المشاهدة: 0. المستثنون الآن لتحميلهم: 3 أجهزة وعنوان واحد.');
    // the same text with spaces around it: nothing to save
    fireEvent.change(within(form()).getByLabelText('شرح الهدية'), { target: { value: `  ${TREASURE_DEFAULTS.note}\n` } });
    expect((within(form()).getByRole('button', { name: 'حفظ هدية المشاهدة' }) as HTMLButtonElement).disabled).toBe(true);
    expect(within(form()).getByText(`${[...TREASURE_DEFAULTS.note].length}/300`)).toBeTruthy();
    fireEvent.click(within(form()).getByRole('checkbox', { name: 'استثناء من يحمّل كثيراً من هدية المشاهدة' }));
    fireEvent.change(within(form()).getByLabelText('حد التحميل في 24 ساعة'), { target: { value: '3.5' } });
    fireEvent.change(within(form()).getByLabelText('مدة الاستثناء'), { target: { value: '12' } });
    fireEvent.change(within(form()).getByLabelText('شرح الهدية'), { target: { value: 'شاهد واربح\nسطر ثانٍ' } });
    fireEvent.change(within(form()).getByLabelText('رسالة الاستثناء'), { target: { value: '' } });
    fireEvent.click(within(form()).getByRole('button', { name: 'حفظ هدية المشاهدة' }));
    await waitFor(() => expect(sent('PUT', '/api/admin/settings')).toHaveLength(1));
    expect(sent('PUT', '/api/admin/settings')[0]?.body).toEqual({
      changes: { 'cards.treasure.dl_block': false, 'cards.treasure.dl_gb': 3.5, 'cards.treasure.dl_hours': 12, 'cards.treasure.note': 'شاهد واربح\nسطر ثانٍ', 'cards.treasure.dl_note': '' },
    });
    // saved: the form starts from what is stored; with the rule off, nobody is counted as left out
    await waitFor(() => expect((within(form()).getByLabelText('حد التحميل في 24 ساعة') as HTMLInputElement).value).toBe('3.5'));
    expect((within(form()).getByRole('checkbox', { name: 'استثناء من يحمّل كثيراً من هدية المشاهدة' }) as HTMLInputElement).checked).toBe(false);
    expect(within(form()).getByRole('status', { name: 'حال هدية المشاهدة' }).textContent).toBe('صُرف اليوم من هدية المشاهدة: 0.');
    expect((within(form()).getByRole('button', { name: 'حفظ هدية المشاهدة' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('why no box goes now is said, with what to do', async () => {
    pools = [pool(1, 'عادي 200', { available: 0 })];
    settings = { ...DEFAULTS, enabled: true };
    treasureSettings = { ...TREASURE_DEFAULTS, enabled: true, poolId: 1 };
    treasureExtra = { stopped: 'stock' };
    await open('/admin/cards?tab=methods');
    expect(within(screen.getByRole('form', { name: 'هدية المشاهدة' })).getByText('الفئة «عادي 200» فارغة: لا صندوق لأحد حتى ترفع إليها كروتاً.')).toBeTruthy();
  });

  it('its pool archived or deleted since: said', async () => {
    pools = [pool(1, 'عادي 200', { available: 300 }), pool(2, 'قديمة', { archived: true, available: 4 })];
    settings = { ...DEFAULTS, enabled: true };
    treasureSettings = { ...TREASURE_DEFAULTS, enabled: true, poolId: 2 };
    await open('/admin/cards?tab=methods');
    const form = screen.getByRole('form', { name: 'هدية المشاهدة' });
    expect(within(form).getByText('الفئة «قديمة» مؤرشفة: أعدها من الأرشيف أو اختر غيرها.')).toBeTruthy();
    expect(within(within(form).getByLabelText('الفئة التي تُسحب منها')).getAllByRole('option').map((o) => o.textContent)).toEqual(['عادي 200 (300 متاح)', 'قديمة (4 متاح) · مؤرشفة']);
  });

  it('a value the backend refuses is said, with its key', async () => {
    pools = [pool(1, 'عادي 200', { available: 300 })];
    override = (c) => (c.method === 'PUT' && c.url === '/api/admin/settings' ? refuse(422, 'VALIDATION', 'تحقق من القيم المدخلة.', { 'cards.treasure.chance': 'a whole number from 1 to 100' }) : null);
    await open('/admin/cards?tab=methods');
    const form = screen.getByRole('form', { name: 'هدية المشاهدة' });
    fireEvent.change(within(form).getByLabelText('احتمال الصندوق'), { target: { value: '30' } });
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ هدية المشاهدة' }));
    expect((await within(form).findByRole('alert')).textContent).toBe('القيمة مرفوضة (cards.treasure.chance): a whole number from 1 to 100');
  });
});

describe('الإعدادات', () => {
  it('the defaults as they are; only what changed is sent; saved and shown in the overview', async () => {
    await open('/admin/cards?tab=settings');
    const form = screen.getByRole('form', { name: 'الإعدادات العامة للكروت' });
    expect((within(form).getByRole('radio', { name: 'مفتوح، بلا سقف' }) as HTMLInputElement).checked).toBe(true);
    expect((within(form).getByRole('checkbox', { name: 'منع التكرار مفعّل' }) as HTMLInputElement).checked).toBe(true);
    expect((within(form).getByRole('textbox', { name: 'كرت واحد كل' }) as HTMLInputElement).value).toBe('7');
    expect((within(form).getByRole('radio', { name: /^الجهاز أو العنوان، أيهما طابق/ }) as HTMLInputElement).checked).toBe(true);
    const save = within(form).getByRole('button', { name: 'حفظ الإعدادات' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);

    fireEvent.click(within(form).getByRole('radio', { name: 'لا يُصرف في اليوم أكثر من' }));
    fireEvent.change(within(form).getByRole('textbox', { name: 'السقف اليومي بعدد الكروت' }), { target: { value: '40' } });
    fireEvent.change(within(form).getByRole('textbox', { name: 'كرت واحد كل' }), { target: { value: '3' } });
    fireEvent.click(within(form).getByRole('radio', { name: /^الجهاز فقط/ }));
    fireEvent.click(save);
    await screen.findByText('حُفظت، وتسري من السحب التالي.');
    expect(sent('PUT', '/api/admin/settings').map((c) => c.body)).toEqual([{ changes: { 'cards.daily_cap': 40, 'cards.repeat_days': 3, 'cards.repeat_by': 'device' } }]);
    goTo('نظرة عامة');
    await screen.findByText('السقف اليومي: 40 كرتاً في اليوم من ساعة الحظ وهدية المشاهدة والقرعة معاً.');
    expect(screen.getByText('منع التكرار: كرت واحد كل 3 أيام للجهاز فقط.')).toBeTruthy();
  });

  it('back to no cap sends 0; the rule turned off sends only that, and a day count left wrong does not stop it', async () => {
    settings = { ...DEFAULTS, dailyCap: 25 };
    await open('/admin/cards?tab=settings');
    const form = screen.getByRole('form', { name: 'الإعدادات العامة للكروت' });
    expect((within(form).getByRole('textbox', { name: 'السقف اليومي بعدد الكروت' }) as HTMLInputElement).value).toBe('25');
    expect((within(form).getByRole('radio', { name: 'لا يُصرف في اليوم أكثر من' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(within(form).getByRole('radio', { name: 'مفتوح، بلا سقف' }));
    fireEvent.change(within(form).getByRole('textbox', { name: 'كرت واحد كل' }), { target: { value: 'أسبوع' } });
    expect((within(form).getByRole('button', { name: 'حفظ الإعدادات' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(form).getByRole('checkbox', { name: 'منع التكرار مفعّل' }));
    expect(within(form).getByText('وهو معطَّل يبقى حد واحد: كرت للشخص في ساعة الحظ الواحدة.')).toBeTruthy();
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ الإعدادات' }));
    await screen.findByText('حُفظت، وتسري من السحب التالي.');
    expect(sent('PUT', '/api/admin/settings').map((c) => c.body)).toEqual([{ changes: { 'cards.daily_cap': 0, 'cards.repeat_block': false } }]);
  });

  it('numbers out of range are said beside their field and nothing is sent', async () => {
    await open('/admin/cards?tab=settings');
    const form = screen.getByRole('form', { name: 'الإعدادات العامة للكروت' });
    fireEvent.click(within(form).getByRole('radio', { name: 'لا يُصرف في اليوم أكثر من' }));
    for (const [cap, wrong] of [['0', true], ['100001', true], ['2.5', true], ['-3', true], ['100000', false], ['1', false]] as const) {
      fireEvent.change(within(form).getByRole('textbox', { name: 'السقف اليومي بعدد الكروت' }), { target: { value: cap } });
      expect(within(form).queryByText('عدد صحيح من 1 إلى 100,000.') !== null, cap).toBe(wrong);
    }
    for (const [days, wrong] of [['0', true], ['366', true], ['365', false], ['1', false]] as const) {
      fireEvent.change(within(form).getByRole('textbox', { name: 'كرت واحد كل' }), { target: { value: days } });
      expect(within(form).queryByText('عدد صحيح من 1 إلى 365.') !== null, days).toBe(wrong);
    }
    expect(sent('PUT', '/api/admin/settings')).toEqual([]);
  });

  it('a value the backend refuses is said beside its field', async () => {
    override = (c) => (c.method === 'PUT' && c.url === '/api/admin/settings' ? refuse(422, 'VALIDATION', 'تحقق من القيم المدخلة.', { 'cards.repeat_days': 'a whole number from 1 to 365' }) : null);
    await open('/admin/cards?tab=settings');
    const form = screen.getByRole('form', { name: 'الإعدادات العامة للكروت' });
    fireEvent.change(within(form).getByRole('textbox', { name: 'كرت واحد كل' }), { target: { value: '30' } });
    fireEvent.click(within(form).getByRole('button', { name: 'حفظ الإعدادات' }));
    expect((await within(form).findByRole('alert')).textContent).toBe('القيمة مرفوضة: a whole number from 1 to 365');
  });
});

describe('سجل الفائزين', () => {
  it('every winner: the card left to right with its copy button, the pool, the way, the time, the address and the device', async () => {
    pools = [pool(1, 'عادي 200')];
    wins = { items: [win(1), win(2, { method: 'prediction', pool: null, roundId: 7, match: 'الهلال × النصر', device: 'ios', deviceTag: null, ip: '10.9.12.3' })], total: 2 };
    await open('/admin/cards?tab=wins');
    const table = await screen.findByRole('table');
    expect(screen.getByText('المصروف: 2')).toBeTruthy();
    const [first, second] = within(table).getAllByRole('row').slice(1) as HTMLElement[];
    expect([...(first as HTMLElement).children].map((c) => c.textContent)).toEqual(['48217731 نسخ', 'عادي 200', 'ساعة الحظ', expect.stringMatching(/7 ديسمبر/), '10.9.67.3', 'أندرويدQk3xZ_']);
    expect([...(second as HTMLElement).children].map((c) => c.textContent).slice(1, 3)).toEqual(['خاص بمباراة', 'توقّع المباراةالهلال × النصر']);
    expect(within(first as HTMLElement).getByText('48217731').getAttribute('dir')).toBe('ltr');
    expect(within(first as HTMLElement).getByText('10.9.67.3').getAttribute('dir')).toBe('ltr');
    // the time on the Yemen clock
    expect((first as HTMLElement).children[3]?.textContent).toMatch(/5:59/);
  });

  it('"نسخ" copies the card on plain http (the old way), and says so', async () => {
    wins = { items: [win(1)], total: 1 };
    const exec = vi.fn(() => true);
    Object.defineProperty(document, 'execCommand', { configurable: true, value: exec });
    await open('/admin/cards?tab=wins');
    fireEvent.click(await screen.findByRole('button', { name: 'نسخ الكرت 48217731' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'نسخ الكرت 48217731' }).textContent).toBe('نُسخ ✓'));
    expect(exec).toHaveBeenCalledWith('copy');
  });

  it('the filters are in the address and in the request; "كل السجل" clears them', async () => {
    pools = [pool(1, 'عادي 200'), pool(2, 'مميز 500')];
    wins = { items: [win(1)], total: 1 };
    const router = await open('/admin/cards?tab=wins');
    await screen.findByRole('table');
    const lastQuery = () => Object.fromEntries(new URL(sent('GET', '/api/admin/cards/wins').at(-1)?.url ?? '', 'http://x').searchParams);
    expect(lastQuery()).toEqual({ offset: '0', limit: '50' });
    fireEvent.change(screen.getByLabelText('اليوم'), { target: { value: '2026-12-07' } });
    fireEvent.change(screen.getByLabelText('الطريقة'), { target: { value: 'treasure' } });
    fireEvent.change(screen.getByLabelText('الفئة'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('العنوان (IP)'), { target: { value: ' 10.9.67.3 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'بحث بالعنوان' }));
    await waitFor(() => expect(lastQuery()).toEqual({ day: '2026-12-07', method: 'treasure', pool: '2', ip: '10.9.67.3', offset: '0', limit: '50' }));
    expect(new URLSearchParams(router.state.location.search).get('ip')).toBe('10.9.67.3');
    expect(screen.getByText('يطابق التصفية: 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'كل السجل' }));
    await waitFor(() => expect(lastQuery()).toEqual({ offset: '0', limit: '50' }));
    expect(router.state.location.search).toBe('?tab=wins');
    expect((screen.getByLabelText('العنوان (IP)') as HTMLInputElement).value).toBe('');
  });

  it('the address alone is a filter too', async () => {
    wins = { items: [win(1)], total: 1 };
    await open('/admin/cards?tab=wins&ip=10.9.67.3');
    await screen.findByText('يطابق التصفية: 1');
    expect((screen.getByLabelText('العنوان (IP)') as HTMLInputElement).value).toBe('10.9.67.3');
    expect(screen.getByRole('button', { name: 'كل السجل' })).toBeTruthy();
  });

  it('a page at a time, newest first; a new filter starts again from the first page', async () => {
    wins = { items: Array.from({ length: 120 }, (_, i) => win(i + 1)), total: 120 };
    const router = await open('/admin/cards?tab=wins');
    await screen.findByText('المصروف: 120 · المعروض 1 إلى 50');
    const newer = screen.getByRole('button', { name: 'الأحدث' }) as HTMLButtonElement;
    expect(newer.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'الأقدم' }));
    await screen.findByText('المصروف: 120 · المعروض 51 إلى 100');
    fireEvent.click(screen.getByRole('button', { name: 'الأقدم' }));
    await screen.findByText('المصروف: 120 · المعروض 101 إلى 120');
    expect((screen.getByRole('button', { name: 'الأقدم' }) as HTMLButtonElement).disabled).toBe(true);
    expect(new URLSearchParams(router.state.location.search).get('offset')).toBe('100');
    fireEvent.change(screen.getByLabelText('الطريقة'), { target: { value: 'lucky' } });
    await waitFor(() => expect(new URLSearchParams(router.state.location.search).get('offset')).toBeNull());
  });

  it('empty: nothing given yet, or nothing that matches', async () => {
    await open('/admin/cards?tab=wins');
    await screen.findByText('لم يُصرف أي كرت بعد.');
    fireEvent.change(screen.getByLabelText('الطريقة'), { target: { value: 'lucky' } });
    await screen.findByText('لا فائز يطابق هذه التصفية.');
  });

  it('an address the backend refuses: said in words, not as a broken page', async () => {
    override = (c) => (c.url.startsWith('/api/admin/cards/wins?') && c.url.includes('ip=') ? refuse(422, 'VALIDATION', 'تحقق من القيم المدخلة.', { ip: 'an address' }) : null);
    await open('/admin/cards?tab=wins');
    fireEvent.change(screen.getByLabelText('العنوان (IP)'), { target: { value: 'خطأ' } });
    fireEvent.click(screen.getByRole('button', { name: 'بحث بالعنوان' }));
    expect((await screen.findByRole('alert')).textContent).toBe('قيمة في التصفية غير صالحة (العنوان يُكتب أرقاماً ونقاطاً).');
  });
});

describe('أين هذا الكرت؟', () => {
  const info: CardInfo = { code: '48217731', status: 'won', pool: { id: 1, name: 'عادي 200' }, roundId: null, match: null, batch: { id: 4, label: 'دفعة ديسمبر', fileName: 'cards.txt', createdAt: S - 86_400 }, win: win(1) };

  it('the number goes in the body, never in the address; its pool, upload and winner are shown', async () => {
    override = (c) => (c.url === '/api/admin/cards/find' ? json(info) : null);
    await open('/admin/cards?tab=wins');
    fireEvent.change(screen.getByRole('textbox', { name: 'رقم الكرت' }), { target: { value: ' 48217731 ' } });
    fireEvent.click(screen.getByRole('button', { name: 'ابحث' }));
    const dl = await screen.findByLabelText('حالة الكرت');
    expect(sent('POST', '/api/admin/cards/find')).toEqual([{ method: 'POST', url: '/api/admin/cards/find', body: { code: '48217731' } }]);
    expect(calls.some((c) => c.url.includes('48217731'))).toBe(false);
    expect(dl.textContent).toContain('مصروف');
    expect(dl.textContent).toContain('دفعة ديسمبر');
    expect(dl.textContent).toContain('ساعة الحظ');
    expect(dl.textContent).toContain('10.9.67.3');
  });

  it('T129.5: a card held for a match names the match', async () => {
    override = (c) => (c.url === '/api/admin/cards/find' ? json({ ...info, status: 'reserved', roundId: 3, match: 'الهلال × النصر', win: null }) : null);
    await open('/admin/cards?tab=wins');
    fireEvent.change(screen.getByRole('textbox', { name: 'رقم الكرت' }), { target: { value: '48217731' } });
    fireEvent.click(screen.getByRole('button', { name: 'ابحث' }));
    expect((await screen.findByLabelText('حالة الكرت')).textContent).toContain('محجوز لمباراة · الهلال × النصر');
  });

  it('a card never uploaded, and text that is not a card, each in its own words', async () => {
    let answer = refuse(404, 'NOT_FOUND', 'هذا الكرت لم يُرفع إلى البوابة.');
    override = (c) => (c.url === '/api/admin/cards/find' ? answer : null);
    await open('/admin/cards?tab=wins');
    const box = screen.getByRole('textbox', { name: 'رقم الكرت' });
    expect(box.getAttribute('dir')).toBe('ltr');
    fireEvent.change(box, { target: { value: 'NOPE-1' } });
    fireEvent.click(screen.getByRole('button', { name: 'ابحث' }));
    expect((await screen.findByRole('alert')).textContent).toBe('هذا الكرت لم يُرفع إلى البوابة.');
    answer = refuse(422, 'VALIDATION', 'تحقق من القيم المدخلة.', { code: 'a card as it was uploaded' });
    fireEvent.change(box, { target: { value: 'a b' } });
    fireEvent.click(screen.getByRole('button', { name: 'ابحث' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('هذا ليس رقم كرت: 3 إلى 64 حرفاً لاتينياً أو رقماً، بلا مسافة.'));
  });
});
