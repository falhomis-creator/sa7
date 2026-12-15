// T101 — The owner's matches page (FR-403 to FR-405): the switch, the source's state and "refresh
// now", a day's matches with their channel and hiding, manual matches, competitions and their
// channels, and the Arabic dictionary.
// T128 (FR-1611): a team's Arabic name written or changed beside its match, and the built-in
// dictionary searched and renamed.
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILTIN_SHOWN, errorLines, fetchedText, searchBuiltin, shiftDay, translatable, yemenWhen, type AdminMatch, type BuiltinEntry, type Competition, type DayView } from '../src/admin/Matches';
import { routes } from '../src/app/router';
import { ApiError } from '../src/lib/api';
import { makeQueryClient } from '../src/lib/queryClient';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const err = (code: string, details: Record<string, string> | null, status = 422) => json({ error: { code, message: 'تحقق من القيم المدخلة.', details } }, status);
const T = 1_796_320_800; // 2026-12-03T18:00:00Z, 21:00 in Yemen

const comp = (id: number, providerCode: string, nameAr: string | null, more: Partial<Competition> = {}): Competition => ({
  id, provider: providerCode === 'roshn' ? 'manual' : 'football-data', providerCode, name: providerCode === 'roshn' ? 'دوري روشن السعودي' : `Comp ${providerCode}`, nameAr, enabled: true, sortOrder: id, ...more,
});
const COMPS = [comp(1, 'CL', 'دوري أبطال أوروبا'), comp(2, 'PL', 'الدوري الإنجليزي الممتاز'), comp(5, 'roshn', null)];
const match = (id: number, more: Partial<AdminMatch> = {}): AdminMatch => ({
  id, provider: 'football-data', manual: false, competitionId: 1, competition: 'دوري أبطال أوروبا', competitionEnabled: true, home: 'Real Madrid', away: 'Man City', homeAr: 'ريال مدريد', awayAr: null, homeArFrom: 'builtin', awayArFrom: null,
  kickoffAt: T, day: '2026-12-03', time: '21:00', status: 'scheduled', shownStatus: 'scheduled', homeScore: null, awayScore: null, hidden: false, channelOverrideId: null, ruleChannelId: 3, channelId: 3, updatedAt: 1, ...more,
});

let view: DayView;
let calls: { method: string; url: string; body: unknown }[];
let reply: ((method: string, url: string) => Response | null) | null;
let names: { id: number; kind: 'team' | 'competition'; source: string; nameAr: string }[];
let rules: { id: number; competitionId: number; channelId: number; priority: number; active: boolean }[];
let builtin: BuiltinEntry[];
/** T129.5: what the cards page says can be opened for predictions. */
let rounds: { rounds: unknown[]; upcoming: { matchId: number; competition: string; home: string; away: string; kickoff: string; hidden: boolean; rounds: { score: number | null; outcome: number | null } }[] };
const b = (source: string, nameAr: string, more: Partial<BuiltinEntry> = {}): BuiltinEntry => ({ kind: 'team', source, nameAr, original: null, ...more });

beforeEach(() => {
  calls = [];
  reply = null;
  names = [{ id: 1, kind: 'team', source: 'Real Madrid', nameAr: 'ريال مدريد' }];
  rules = [{ id: 1, competitionId: 1, channelId: 3, priority: 0, active: true }];
  builtin = [b('Real Madrid', 'ريال مدريد'), b('Liverpool', 'الريدز', { original: 'ليفربول' }), b('Leeds United', 'ليدز يونايتد'), b('Premier League', 'الدوري الإنجليزي الممتاز', { kind: 'competition' })];
  view = {
    day: '2026-12-03', today: '2026-12-03', enabled: false,
    provider: { configured: true, competitions: 2, lastOkAt: T - 600, lastError: null, lastErrorAt: null, requestsToday: 40 },
    matches: [match(10), match(11, { provider: 'manual', manual: true, competitionId: 5, competition: 'دوري روشن السعودي', home: 'الهلال', away: 'النصر', homeAr: null, awayAr: null, time: '20:00', kickoffAt: T - 3600, shownStatus: 'live', ruleChannelId: null, channelId: null })],
    channels: [{ id: 3, name: 'beIN 1', visible: true }, { id: 4, name: 'SSC 1', visible: false }],
    competitions: COMPS,
    missing: { team: ['Man City'], competition: [] },
  };
  rounds = { rounds: [], upcoming: [{ matchId: 10, competition: 'دوري الأبطال', home: 'ريال مدريد', away: 'مانشستر سيتي', kickoff: new Date((T + 7200) * 1000).toISOString(), hidden: false, rounds: { score: null, outcome: null } }] };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      const u = new URL(url, 'http://x');
      calls.push({ method, url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      const r = reply?.(method, url);
      if (r) return r;
      if (u.pathname === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0 } });
      if (u.pathname === '/api/admin/matches' && method === 'GET') return json({ ...view, day: u.searchParams.get('day') ?? view.day });
      if (u.pathname === '/api/admin/competitions' && method === 'GET') return json({ items: COMPS, available: [{ code: 'BL1', name: 'Bundesliga', nameAr: 'الدوري الألماني' }] });
      if (u.pathname === '/api/admin/match-rules' && method === 'GET') return json({ items: rules });
      if (u.pathname === '/api/admin/name-map' && method === 'GET') return json({ items: names, missing: view.missing, builtin });
      if (u.pathname === '/api/admin/cards/rounds' && method === 'GET') return json(rounds);
      if (u.pathname === '/api/admin/cards' && method === 'GET') return json({ pools: [{ id: 1, name: 'عادي 200', available: 40, archived: false }, { id: 2, name: 'قديمة', available: 9, archived: true }] });
      return json({}, method === 'POST' ? 201 : 200);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function open() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/admin/matches'] })} />
    </QueryClientProvider>,
  );
  return screen.findByRole('heading', { name: 'المباريات' });
}
const change = (el: HTMLElement, value: string) => fireEvent.change(el, { target: { value } });
const sent = () => calls.filter((c) => c.method !== 'GET');
const last = () => sent().at(-1);
const row = (name: string) => within(screen.getByRole('list', { name: 'مباريات اليوم' })).getByRole('listitem', { name });
const tab = (name: string) => fireEvent.click(screen.getByRole('tab', { name: new RegExp(name) }));

describe('helpers', () => {
  it('Yemen dates and times whatever the computer\'s clock', () => {
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01');
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28');
    expect(yemenWhen(T)).toContain('9:00');
    // a computer set to another zone still reads Yemen time
    const tz = process.env.TZ;
    process.env.TZ = 'America/New_York';
    try {
      expect(new Date(T * 1000).getHours()).toBe(13);
      expect(yemenWhen(T)).toContain('9:00');
    } finally {
      if (tz === undefined) delete process.env.TZ;
      else process.env.TZ = tz;
    }
  });
  it('errors in Arabic, each field once', () => {
    expect(errorLines(new ApiError('VALIDATION', 'x', 422, { home: '1 to 60 characters', homeScore: 'both scores or none', day: 'a Yemen date and time (YYYY-MM-DD, HH:MM)', time: 'set by the source (football-data)' }))).toEqual([
      'صاحب الأرض: مطلوب، وطوله محدود', 'النتيجة: النتيجتان معاً أو لا شيء', 'الموعد: تاريخ ووقت صحيحان بتوقيت اليمن', 'الوقت: يأتي من المصدر ولا يُعدَّل هنا',
    ]);
    expect(errorLines(new ApiError('VALIDATION', 'x', 422, { source: 'already in the dictionary' }))).toEqual(['الاسم في المصدر: الاسم موجود في القاموس (بأحرف كبيرة أو صغيرة)']);
    expect(errorLines(new ApiError('VALIDATION', 'x', 422, { homeScore: 'both scores or none', awayScore: 'both scores or none' }))).toEqual(['النتيجة: النتيجتان معاً أو لا شيء']);
    expect(errorLines(new ApiError('CONFLICT', 'أخفِها بدلاً من حذفها.', 409))).toEqual(['أخفِها بدلاً من حذفها.']);
  });
});

describe('the switch and the source', () => {
  it('shows the card through the settings; the source\'s state', async () => {
    await open();
    expect(screen.getByText('الكارت مخفي عن المشتركين.')).toBeTruthy();
    const state = screen.getByLabelText('حالة المصدر');
    expect(state.textContent).toContain('طلبات اليوم: 40');
    fireEvent.click(screen.getByRole('button', { name: 'إظهار الكارت' }));
    await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/settings', body: { changes: { 'matches.enabled': true } } }));
    expect(await screen.findByText('ظهر الكارت للمشتركين.')).toBeTruthy();
  });

  it('shown: the button hides it', async () => {
    view.enabled = true;
    await open();
    expect(screen.getByText('الكارت ظاهر للمشتركين.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'إخفاء الكارت' }));
    await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/settings', body: { changes: { 'matches.enabled': false } } }));
  });

  it('a failing source says why, and that phones keep the last matches', async () => {
    view.provider = { ...view.provider, lastErrorAt: T, lastError: 'HTTP 403: token refused, or a competition not in the plan' };
    await open();
    expect(screen.getByLabelText('حالة المصدر').textContent).toContain('HTTP 403');
    expect(screen.getByLabelText('حالة المصدر').textContent).toContain('المشتركون يرون آخر ما جُلب');
  });

  it('no token: manual only, no refresh button', async () => {
    view.provider = { ...view.provider, configured: false };
    await open();
    expect(screen.getByLabelText('حالة المصدر').textContent).toContain('لا يوجد مفتاح');
    expect(screen.queryByRole('button', { name: 'تحديث الآن' })).toBeNull();
  });

  it('"refresh now": how many came, or why it failed', async () => {
    reply = (m, u) => (m === 'POST' && u === '/api/admin/matches/refresh' ? json({ configured: true, result: { asked: true, ok: true, saved: 7, removed: 0, skipped: 1, error: null } }) : null);
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'تحديث الآن' }));
    expect(await screen.findByText('جُلبت 7 مباريات، لم تُفهم: 1.')).toBeTruthy();
    reply = (m, u) => (m === 'POST' && u === '/api/admin/matches/refresh' ? json({ configured: true, result: { asked: true, ok: false, saved: 0, removed: 0, skipped: 0, error: 'no connection to football-data.org' } }) : null);
    fireEvent.click(screen.getByRole('button', { name: 'تحديث الآن' }));
    expect((await screen.findByRole('alert')).textContent).toBe('تعذّر الجلب: no connection to football-data.org');
  });
});

describe('a day\'s matches', () => {
  it('each with its time, names (marked when not in Arabic) and state', async () => {
    await open();
    const r = row('ريال مدريد - Man City');
    expect(r.textContent).toContain('21:00');
    expect(r.textContent).toContain('دوري أبطال أوروبا');
    expect(within(r).getByRole('button', { name: 'ترجمة Man City' })).toBeTruthy();
    expect(within(r).queryByRole('button', { name: 'ترجمة Real Madrid' })).toBeNull();
    expect(r.textContent).toContain('لم تبدأ');
    const m = row('الهلال - النصر');
    expect(m.textContent).toContain('يدوية');
    expect(m.textContent).toContain('جارية');
    expect(m.textContent).not.toContain('ترجمة');
  });

  describe('the Arabic names of its teams (T128)', () => {
    const names = (r: HTMLElement) => within(r).getByRole('group', { name: /^الأسماء العربية لفريقَي المباراة/ });

    it('"ترجمة" beside a name no dictionary has: one click opens it, the name is saved for every match of the team', async () => {
      await open();
      const r = row('ريال مدريد - Man City');
      expect(within(r).queryByRole('group')).toBeNull();
      fireEvent.click(within(r).getByRole('button', { name: 'ترجمة Man City' }));
      const f = within(names(r)).getByRole('form', { name: 'الاسم العربي لـ Man City' });
      expect(f.textContent).toContain('بلا اسم عربي');
      const save = within(f).getByRole('button', { name: 'حفظ' }) as HTMLButtonElement;
      expect(save.disabled).toBe(true);
      change(within(f).getByLabelText('الاسم العربي لـ Man City'), '  مانشستر سيتي ');
      expect(save.disabled).toBe(false);
      fireEvent.click(save);
      await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/name-map', body: { kind: 'team', source: 'Man City', nameAr: 'مانشستر سيتي' } }));
      expect((await screen.findByRole('status')).textContent).toBe('حُفظ: «مانشستر سيتي» في كل مباريات Man City.');
    });

    it('"الأسماء العربية" says how many have none, and opens both: a built-in name changed, an unchanged one not sent', async () => {
      await open();
      const r = row('ريال مدريد - Man City');
      const toggle = within(r).getByRole('button', { name: 'الأسماء العربية: ريال مدريد - Man City' });
      expect(toggle.textContent).toBe('الأسماء العربية (1 بلا ترجمة)');
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      const f = within(names(r)).getByRole('form', { name: 'الاسم العربي لـ Real Madrid' });
      expect(f.textContent).toContain('من القاموس المدمج');
      const field = within(f).getByLabelText('الاسم العربي لـ Real Madrid') as HTMLInputElement;
      expect(field.value).toBe('ريال مدريد');
      const save = within(f).getByRole('button', { name: 'حفظ' }) as HTMLButtonElement;
      expect(save.disabled).toBe(true);
      fireEvent.submit(f); // Enter on a name not changed sends nothing
      change(field, '   ');
      expect(save.disabled).toBe(true); // an empty name is not a name
      change(field, 'الملكي');
      fireEvent.click(save);
      await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/name-map', body: { kind: 'team', source: 'Real Madrid', nameAr: 'الملكي' } }));
      expect(sent()).toHaveLength(1);
      fireEvent.click(toggle);
      expect(within(r).queryByRole('group')).toBeNull();
    });

    it("a name of the owner's own says so; nothing waits: the button is plain", async () => {
      view.matches = [match(10, { awayAr: 'السيتي', awayArFrom: 'admin' })];
      await open();
      const r = row('ريال مدريد - السيتي');
      const toggle = within(r).getByRole('button', { name: 'الأسماء العربية: ريال مدريد - السيتي' });
      expect(toggle.textContent).toBe('الأسماء العربية');
      expect(within(r).queryByRole('button', { name: /^ترجمة/ })).toBeNull();
      fireEvent.click(toggle);
      expect(within(names(r)).getByRole('form', { name: 'الاسم العربي لـ Man City' }).textContent).toContain('من أسمائك');
    });

    it('a manual match typed in Arabic has nothing to translate; typed in English it is offered like any other', async () => {
      view.matches = [
        match(11, { provider: 'manual', manual: true, home: 'الهلال', away: 'النصر', homeAr: null, awayAr: null, homeArFrom: null }),
        match(12, { provider: 'manual', manual: true, home: 'الهلال', away: 'Sa7 Rovers', homeAr: null, awayAr: null, homeArFrom: null }),
      ];
      await open();
      expect(within(row('الهلال - النصر')).queryByRole('button', { name: /الأسماء العربية/ })).toBeNull();
      const r = row('الهلال - Sa7 Rovers');
      fireEvent.click(within(r).getByRole('button', { name: 'ترجمة Sa7 Rovers' }));
      expect(within(names(r)).getAllByRole('form').map((f) => f.getAttribute('aria-label'))).toEqual(['الاسم العربي لـ Sa7 Rovers']);
    });

    it('a team the source does not know yet is not offered', async () => {
      view.matches = [match(10, { home: '', homeAr: null, homeArFrom: null, away: '  ', awayAr: null })];
      await open();
      const r = row('لم يُحدَّد - لم يُحدَّد');
      expect(within(r).queryByRole('button', { name: /الأسماء العربية|ترجمة/ })).toBeNull();
    });

    it('translatable: a name with something to translate', () => {
      expect(['Man City', ' Bodø/Glimt ', 'الهلال', 'الهلال B', '', '   '].map(translatable)).toEqual([true, true, false, false, false, false]);
    });
  });

  it('T129.5: "توقّع واربح" on a coming match opens the cards page\'s setup; an opened one says so', async () => {
    await open();
    const coming = row('ريال مدريد - Man City');
    fireEvent.click(await within(coming).findByRole('button', { name: 'توقّع واربح' }));
    // the live manual match cannot be opened: the list does not have it
    expect(within(row('الهلال - النصر')).queryByRole('button', { name: 'توقّع واربح' })).toBeNull();
    const form = await within(coming).findByRole('form', { name: 'فتح التوقع: ريال مدريد ضد مانشستر سيتي' });
    // the archived pool is not offered
    expect(within(within(form).getByLabelText('الفئة')).getAllByRole('option').map((o) => o.textContent)).toEqual(['عادي 200 (40 متاح)']);
    // T131.3: who wins alone this time
    fireEvent.click(within(form).getByRole('checkbox', { name: 'الجائزة الكبرى: النتيجة بالضبط' }));
    fireEvent.click(within(form).getByRole('checkbox', { name: 'جائزة الفائز أو التعادل' }));
    change(within(form).getByLabelText('عدد الفائزين'), '5');
    rounds = { ...rounds, upcoming: [{ ...rounds.upcoming[0]!, rounds: { score: null, outcome: 4 } }] };
    fireEvent.click(within(form).getByRole('button', { name: 'فعّل التوقع' }));
    await waitFor(() => expect(last()).toEqual({ method: 'POST', url: '/api/admin/cards/rounds', body: { matchId: 10, kind: 'outcome', draw: 'lottery', perWinner: 1, poolId: 1, winners: 5, commit: true } }));
    // one prize open: the way to it, and the other still to add
    const opened = await within(row('ريال مدريد - Man City')).findByRole('link', { name: 'التوقع مفعّل' });
    expect(opened.getAttribute('href')).toBe('/admin/cards?tab=predictions');
    expect(within(row('ريال مدريد - Man City')).getByRole('button', { name: 'أضف جائزة' })).toBeTruthy();
  });

  it('the channel: by the rule, another one, none, back to the rule', async () => {
    await open();
    const sel = within(row('ريال مدريد - Man City')).getByRole('combobox', { name: /^القناة/ }) as HTMLSelectElement;
    expect([...sel.options].map((o) => o.textContent)).toEqual(['حسب القاعدة: beIN 1', 'بلا قناة', 'beIN 1', 'SSC 1 (مخفية)']);
    change(sel, '4');
    await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/matches/10', body: { channelOverrideId: 4 } }));
    change(sel, '0');
    await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/matches/10', body: { channelOverrideId: 0 } }));
    change(sel, '');
    await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/matches/10', body: { channelOverrideId: null } }));
  });

  it('hidden; a fetched match has no edit or delete', async () => {
    await open();
    const r = row('ريال مدريد - Man City');
    expect(within(r).queryByRole('button', { name: 'تعديل' })).toBeNull();
    fireEvent.click(within(r).getByRole('button', { name: 'إخفاء' }));
    await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/matches/10', body: { hidden: true } }));
  });

  it('another day: asked with its date', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'اليوم التالي' }));
    await waitFor(() => expect(calls.some((c) => c.url === '/api/admin/matches?day=2026-12-04')).toBe(true));
    // a manual match is added on the day shown
    await waitFor(() => expect((within(screen.getByRole('form', { name: 'مباراة يدوية جديدة' })).getByLabelText('التاريخ (اليمن)') as HTMLInputElement).value).toBe('2026-12-04'));
    expect((await screen.findByRole('heading', { name: /ديسمبر/ })).textContent).not.toContain('(اليوم)');
    fireEvent.click(await screen.findByRole('button', { name: 'اليوم' }));
    await waitFor(() => expect(screen.getByRole('heading', { name: /ديسمبر/ }).textContent).toContain('(اليوم)')); // from the cache
  });
});

describe('manual matches', () => {
  it('added in Yemen time, on the day shown, a manual competition first', async () => {
    await open();
    const f = screen.getByRole('form', { name: 'مباراة يدوية جديدة' });
    expect((within(f).getByRole('combobox', { name: 'البطولة' }) as HTMLSelectElement).value).toBe('5');
    expect((within(f).getByLabelText('التاريخ (اليمن)') as HTMLInputElement).value).toBe('2026-12-03');
    const add = within(f).getByRole('button', { name: 'إضافة' }) as HTMLButtonElement;
    expect(add.disabled).toBe(true);
    change(within(f).getByLabelText('صاحب الأرض'), ' الاتحاد ');
    change(within(f).getByLabelText('الضيف'), 'الأهلي');
    change(within(f).getByLabelText('الوقت (اليمن)'), '21:30');
    fireEvent.click(add);
    await waitFor(() =>
      expect(last()).toEqual({ method: 'POST', url: '/api/admin/matches', body: { competitionId: 5, home: 'الاتحاد', away: 'الأهلي', day: '2026-12-03', time: '21:30', status: 'scheduled', homeScore: null, awayScore: null } }),
    );
    expect(await screen.findByText('أُضيفت المباراة.')).toBeTruthy();
  });

  it('the server\'s refusal, in Arabic', async () => {
    reply = (m, u) => (m === 'POST' && u === '/api/admin/matches' ? err('VALIDATION', { away: 'the same team twice' }) : null);
    await open();
    const f = screen.getByRole('form', { name: 'مباراة يدوية جديدة' });
    change(within(f).getByLabelText('صاحب الأرض'), 'الهلال');
    change(within(f).getByLabelText('الضيف'), 'الهلال');
    change(within(f).getByLabelText('الوقت (اليمن)'), '20:00');
    fireEvent.click(within(f).getByRole('button', { name: 'إضافة' }));
    expect((await screen.findByRole('alert')).textContent).toBe('الضيف: الفريقان متشابهان');
  });

  it('edited: only what changed is sent; deleted after a confirmation', async () => {
    await open();
    const m = row('الهلال - النصر');
    fireEvent.click(within(m).getByRole('button', { name: 'تعديل' }));
    const f = within(m).getByRole('form', { name: 'تعديل المباراة' });
    change(within(f).getByLabelText('الحالة'), 'finished');
    change(within(f).getByLabelText('أهداف صاحب الأرض'), '2');
    change(within(f).getByLabelText('أهداف الضيف'), '0');
    fireEvent.click(within(f).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/matches/11', body: { status: 'finished', homeScore: 2, awayScore: 0 } }));
    fireEvent.click(within(row('الهلال - النصر')).getByRole('button', { name: 'حذف: الهلال - النصر' }));
    fireEvent.click(within(row('الهلال - النصر')).getByRole('button', { name: 'تأكيد الحذف' }));
    await waitFor(() => expect(last()).toEqual({ method: 'DELETE', url: '/api/admin/matches/11', body: undefined }));
  });
});

describe('competitions and their channels', () => {
  const comps = () => screen.findByRole('list', { name: 'البطولات' });
  it('in order, switched, moved; one added from the source or by hand', async () => {
    await open();
    tab('البطولات والقنوات');
    const list = await comps();
    expect(within(list).getAllByRole('listitem').filter((li) => li.parentElement === list).map((li) => li.getAttribute('aria-label'))).toEqual(['دوري أبطال أوروبا', 'الدوري الإنجليزي الممتاز', 'دوري روشن السعودي']);
    const pl = within(list).getByRole('listitem', { name: 'الدوري الإنجليزي الممتاز' });
    fireEvent.click(within(pl).getByRole('button', { name: 'إيقاف' }));
    await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/competitions/2', body: { enabled: false } }));
    fireEvent.click(within(pl).getByRole('button', { name: 'تقديم: الدوري الإنجليزي الممتاز' }));
    await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/competitions/order', body: { ids: [2, 1, 5] } }));
    const source = screen.getByRole('combobox', { name: 'بطولة من football-data.org' });
    change(source, 'BL1');
    fireEvent.click(within(source.parentElement as HTMLElement).getByRole('button', { name: 'إضافة' }));
    await waitFor(() => expect(last()).toEqual({ method: 'POST', url: '/api/admin/competitions', body: { provider: 'football-data', providerCode: 'BL1' } }));
    change(screen.getByLabelText('اسم بطولة يدوية'), ' كأس الملك ');
    fireEvent.click(screen.getByRole('button', { name: 'إضافة يدوية' }));
    await waitFor(() => expect(last()).toEqual({ method: 'POST', url: '/api/admin/competitions', body: { provider: 'manual', name: 'كأس الملك' } }));
  });

  it('a competition\'s channels: added below the others, priority, off, deleted', async () => {
    await open();
    tab('البطولات والقنوات');
    const cl = within(await comps()).getByRole('listitem', { name: 'دوري أبطال أوروبا' });
    const add = within(cl).getByRole('combobox', { name: 'قناة ناقلة لـ دوري أبطال أوروبا' }) as HTMLSelectElement;
    expect([...add.options].map((o) => o.textContent)).toEqual(['أضف قناة ناقلة…', 'SSC 1 (مخفية)']); // beIN 1 has its rule
    change(add, '4');
    fireEvent.click(within(cl).getAllByRole('button', { name: 'إضافة' })[0] as HTMLElement);
    await waitFor(() => expect(last()).toEqual({ method: 'POST', url: '/api/admin/match-rules', body: { competitionId: 1, channelId: 4, priority: -1 } }));
    const rule = within(cl).getByRole('listitem', { name: 'دوري أبطال أوروبا ← beIN 1' });
    change(within(rule).getByLabelText('الأولوية: دوري أبطال أوروبا ← beIN 1'), '3');
    fireEvent.click(within(rule).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/match-rules/1', body: { priority: 3 } }));
    fireEvent.click(within(rule).getByRole('button', { name: 'إيقاف' }));
    await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/match-rules/1', body: { active: false } }));
    fireEvent.click(within(rule).getByRole('button', { name: 'حذف القاعدة: دوري أبطال أوروبا ← beIN 1' }));
    await waitFor(() => expect(last()).toEqual({ method: 'DELETE', url: '/api/admin/match-rules/1', body: undefined }));
  });

  it('deleting a competition warns that its matches and rules go too', async () => {
    await open();
    tab('البطولات والقنوات');
    const pl = within(await comps()).getByRole('listitem', { name: 'الدوري الإنجليزي الممتاز' });
    fireEvent.click(within(pl).getByRole('button', { name: 'حذف: الدوري الإنجليزي الممتاز' }));
    expect(pl.textContent).toContain('تُحذف معها مبارياتها وقواعد قنواتها.');
    fireEvent.click(within(pl).getByRole('button', { name: 'تأكيد الحذف' }));
    await waitFor(() => expect(last()).toEqual({ method: 'DELETE', url: '/api/admin/competitions/2', body: undefined }));
  });
});

describe('the dictionary', () => {
  it('the tab counts the names still in English; one given its Arabic name in place', async () => {
    await open();
    expect(screen.getByRole('tab', { name: /القاموس/ }).textContent).toBe('القاموس1');
    tab('القاموس');
    const waiting = await screen.findByRole('list', { name: 'أسماء بلا ترجمة' });
    const mc = within(waiting).getByRole('listitem', { name: 'Man City' });
    change(within(mc).getByLabelText('الاسم العربي لـ Man City'), 'مانشستر سيتي');
    fireEvent.click(within(mc).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(last()).toEqual({ method: 'POST', url: '/api/admin/name-map', body: { kind: 'team', source: 'Man City', nameAr: 'مانشستر سيتي' } }));
  });

  it('a competition name waiting is saved as a competition', async () => {
    view.missing = { team: [], competition: ['Arab Cup'] };
    await open();
    tab('القاموس');
    const li = within(await screen.findByRole('list', { name: 'أسماء بلا ترجمة' })).getByRole('listitem', { name: 'Arab Cup' });
    change(within(li).getByLabelText('الاسم العربي لـ Arab Cup'), 'كأس العرب');
    fireEvent.click(within(li).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(last()).toEqual({ method: 'POST', url: '/api/admin/name-map', body: { kind: 'competition', source: 'Arab Cup', nameAr: 'كأس العرب' } }));
  });

  it('added, edited, deleted, searched', async () => {
    names.push({ id: 2, kind: 'competition', source: 'Serie A', nameAr: 'الدوري الإيطالي' });
    await open();
    tab('القاموس');
    const dict = await screen.findByRole('list', { name: 'أسماؤك' });
    expect(within(dict).getAllByRole('listitem')).toHaveLength(2);
    change(screen.getByLabelText('بحث في أسمائك'), 'serie');
    await waitFor(() => expect(within(dict).getAllByRole('listitem').map((li) => li.getAttribute('aria-label'))).toEqual(['Serie A']));
    change(screen.getByLabelText('بحث في أسمائك'), '');
    const rm = within(dict).getByRole('listitem', { name: 'Real Madrid' });
    change(within(rm).getByLabelText('الاسم العربي لـ Real Madrid'), 'ريال');
    fireEvent.click(within(rm).getByRole('button', { name: 'حفظ' }));
    await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/name-map/1', body: { nameAr: 'ريال' } }));
    fireEvent.click(within(rm).getByRole('button', { name: 'حذف: Real Madrid' }));
    await waitFor(() => expect(last()).toEqual({ method: 'DELETE', url: '/api/admin/name-map/1', body: undefined }));
    const f = screen.getByRole('form', { name: 'اسم جديد' });
    change(within(f).getByLabelText('النوع'), 'competition');
    change(within(f).getByLabelText('الاسم في المصدر'), 'Bundesliga');
    change(within(f).getByLabelText('الاسم العربي'), 'الدوري الألماني');
    fireEvent.click(within(f).getByRole('button', { name: 'إضافة' }));
    await waitFor(() => expect(last()).toEqual({ method: 'POST', url: '/api/admin/name-map', body: { kind: 'competition', source: 'Bundesliga', nameAr: 'الدوري الألماني' } }));
  });

  describe('the built-in dictionary (T128)', () => {
    const box = () => screen.findByRole('region', { name: 'القاموس المدمج' });
    const search = (q: string) => change(screen.getByLabelText('بحث في القاموس المدمج'), q);
    const found = () => within(screen.getByRole('list', { name: 'القاموس المدمج' })).getAllByRole('listitem').map((li) => li.getAttribute('aria-label'));

    it('says how much it holds, and lists nothing until searched', async () => {
      await open();
      tab('القاموس');
      const region = await box();
      expect(region.textContent).toContain('3 من الأندية والمنتخبات و1 من البطولات');
      expect(screen.queryByRole('list', { name: 'القاموس المدمج' })).toBeNull();
      expect(region.textContent).not.toContain('ليس في القاموس المدمج');
      search('l');
      expect(screen.queryByRole('list', { name: 'القاموس المدمج' })).toBeNull();
      expect(region.textContent).not.toContain('ليس في القاموس المدمج'); // one letter is not a search yet
    });

    it('searched in English or in Arabic, by the name shown or the one under it', async () => {
      await open();
      tab('القاموس');
      await box();
      search('LE');
      expect(found()).toEqual(['Leeds United', 'Premier League']);
      search('ريال');
      expect(found()).toEqual(['Real Madrid']);
      search('ليفربول'); // the built-in name, though the owner renamed it
      expect(found()).toEqual(['Liverpool']);
      expect(within(screen.getByRole('listitem', { name: 'Liverpool' })).getByText('عدّلته (الأصل: ليفربول)')).toBeTruthy();
      search('zz');
      expect(screen.queryByRole('list', { name: 'القاموس المدمج' })).toBeNull();
      expect((await box()).textContent).toContain('ليس في القاموس المدمج');
    });

    it('a name changed is saved for that name; unchanged or emptied, there is nothing to save', async () => {
      await open();
      tab('القاموس');
      await box();
      search('premier');
      const li = screen.getByRole('listitem', { name: 'Premier League' });
      expect(li.textContent).toContain('بطولة');
      expect(within(li).queryByRole('button', { name: 'حفظ' })).toBeNull();
      const field = within(li).getByLabelText('الاسم العربي لـ Premier League');
      change(field, ' ');
      expect(within(li).queryByRole('button', { name: 'حفظ' })).toBeNull();
      change(field, ' البريميرليغ ');
      fireEvent.click(within(li).getByRole('button', { name: 'حفظ' }));
      await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/name-map', body: { kind: 'competition', source: 'Premier League', nameAr: 'البريميرليغ' } }));
    });

    it(`shows the first ${BUILTIN_SHOWN} of a wide search and says how many more`, async () => {
      builtin = [...Array.from({ length: BUILTIN_SHOWN + 4 }, (_, i) => b(`Team ${i + 1}`, `فريق ${i + 1}`)), ...Array.from({ length: BUILTIN_SHOWN }, (_, i) => b(`Side ${i + 1}`, `نادي ${i + 1}`))];
      await open();
      tab('القاموس');
      await box();
      search('team');
      expect(found()).toHaveLength(BUILTIN_SHOWN);
      expect((await box()).textContent).toContain('و4 غيرها: ضيّق البحث.');
      search('side'); // exactly as many as are shown: nothing more to narrow
      expect(found()).toHaveLength(BUILTIN_SHOWN);
      expect((await box()).textContent).not.toContain('ضيّق البحث');
      search('team 3');
      expect(found()).toEqual(['Team 3', 'Team 30', 'Team 31', 'Team 32', 'Team 33', 'Team 34']);
      expect((await box()).textContent).not.toContain('ضيّق البحث');
    });

    it('searchBuiltin: at least two letters, spaces around ignored', () => {
      const list = [b('Real Madrid', 'ريال مدريد'), b('Liverpool', 'الريدز', { original: 'ليفربول' })];
      expect(searchBuiltin(list, 'r')).toEqual([]);
      expect(searchBuiltin(list, ' r ')).toEqual([]);
      expect(searchBuiltin(list, '')).toEqual([]);
      expect(searchBuiltin(list, ' real ').map((e) => e.source)).toEqual(['Real Madrid']);
      expect(searchBuiltin(list, 'ER').map((e) => e.source)).toEqual(['Liverpool']);
      expect(searchBuiltin(list, 'الريدز').map((e) => e.source)).toEqual(['Liverpool']);
      expect(searchBuiltin(list, 'ليف').map((e) => e.source)).toEqual(['Liverpool']);
      expect(searchBuiltin(list, 'مد').map((e) => e.source)).toEqual(['Real Madrid']);
    });
  });
});

describe('the admin frame', () => {
  it('lists the page', async () => {
    render(
      <QueryClientProvider client={makeQueryClient()}>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/admin'] })} />
      </QueryClientProvider>,
    );
    expect(await screen.findAllByRole('link', { name: /المباريات/ })).not.toHaveLength(0);
  });
});

describe('matches the source does not end (T140, decision ق-16)', () => {
  const waiting = (more: Partial<AdminMatch> = {}) => match(20, { shownStatus: 'awaiting', home: 'Atalanta', away: 'Genoa', homeAr: 'أتالانتا', awayAr: 'جنوى', day: '2026-12-02', ...more });
  const own = (more: Partial<NonNullable<AdminMatch['ownResult']>> = {}) =>
    waiting({ status: 'finished', shownStatus: 'finished', homeScore: 3, awayScore: 0, ownResult: { status: 'scheduled', homeScore: null, awayScore: null, differs: false, ...more } });
  const box = () => screen.findByRole('region', { name: 'تحتاج نتيجة منك' });

  it('one fetch in words: written, older copies, not understood, nothing at all', () => {
    expect(fetchedText({ saved: 101, kept: 0, skipped: 0 })).toBe('جُلبت 101 مباراة');
    expect(fetchedText({ saved: 96, kept: 5, skipped: 2 })).toBe('جُلبت 101 مباراة، نسخ قديمة من المصدر لم نأخذها: 5، لم تُفهم: 2');
    expect(fetchedText({ saved: 0, skipped: 0 })).toBe('لم يعطِ المصدر أي مباراة (ولم يُحذف شيء)');
  });

  it('the last fetch beside "آخر جلب ناجح", with what was not understood (ق-16.5, ق-16.7)', async () => {
    const line = 'match 564778 (PD, Espanyol - Celta, 2026-12-14T20:00:00Z): unknown status "X"';
    view.provider.last = { saved: 96, kept: 5, skipped: 1, notes: [line] };
    await open();
    expect(await screen.findByText('في آخر جلب: جُلبت 101 مباراة، نسخ قديمة من المصدر لم نأخذها: 5، لم تُفهم: 1.')).toBeTruthy();
    expect(screen.getByText(line)).toBeTruthy();
  });

  it('nothing needs him: no box; a backend from before it says neither', async () => {
    view.attention = [];
    await open();
    expect(screen.queryByRole('region', { name: 'تحتاج نتيجة منك' })).toBeNull();
    expect(screen.queryByText(/في آخر جلب/)).toBeNull();
  });

  it('a match of another day that waits: his result is sent, each score beside its team', async () => {
    view.attention = [waiting()];
    await open();
    const b1 = within(await box());
    const save = b1.getByRole('button', { name: 'احفظ النتيجة' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    change(b1.getByLabelText('أهداف أتالانتا'), '3');
    expect(save.disabled).toBe(true); // one score is no result
    change(b1.getByLabelText('أهداف جنوى'), '-1');
    expect(save.disabled).toBe(true);
    change(b1.getByLabelText('أهداف جنوى'), '0');
    fireEvent.click(save);
    await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/matches/20/result', body: { home: 3, away: 0 } }));
    expect(await screen.findByText('حُفظت نتيجتك: أتالانتا 3، جنوى 0. لن يغيّرها الجلب.')).toBeTruthy();
  });

  it('the source gives another result: "keep mine" or "take its"', async () => {
    view.attention = [own({ status: 'finished', homeScore: 3, awayScore: 1, differs: true })];
    await open();
    const b1 = within(await box());
    expect(b1.getByText('نتيجتك: أتالانتا 3، جنوى 0 (مقفلة). المصدر يقول: أتالانتا 3، جنوى 1.')).toBeTruthy();
    fireEvent.click(b1.getByRole('button', { name: 'أبقِ نتيجتي' }));
    await waitFor(() => expect(last()).toEqual({ method: 'PUT', url: '/api/admin/matches/20/result', body: { home: 3, away: 0 } }));
    await screen.findByText('بقيت نتيجتك.');
    fireEvent.click(b1.getByRole('button', { name: 'خذ ما يقوله المصدر' }));
    await waitFor(() => expect(last()).toEqual({ method: 'DELETE', url: '/api/admin/matches/20/result', body: undefined }));
  });

  it('in the row of its day: waiting, or his result to change or take off; a match that does not wait has none of it', async () => {
    view.matches = [match(10), waiting({ id: 21 }), { ...own(), id: 22, home: 'Juventus', homeAr: 'يوفنتوس' }];
    await open();
    expect(within(row('ريال مدريد - Man City')).queryByRole('form', { name: /^نتيجة/ })).toBeNull();
    const w = within(row('أتالانتا - جنوى'));
    expect(w.getByText('بانتظار النتيجة')).toBeTruthy();
    expect(w.getByRole('button', { name: 'احفظ النتيجة' })).toBeTruthy();
    const o = within(row('يوفنتوس - جنوى'));
    expect(o.getByText('نتيجتك: يوفنتوس 3، جنوى 0 (مقفلة). المصدر يقول: «لم تبدأ».')).toBeTruthy();
    expect((o.getByRole('button', { name: 'عدّل نتيجتي' }) as HTMLButtonElement).disabled).toBe(true); // nothing changed
    fireEvent.click(o.getByRole('button', { name: 'ألغِ نتيجتي' }));
    await waitFor(() => expect(last()).toEqual({ method: 'DELETE', url: '/api/admin/matches/22/result', body: undefined }));
  });

  it('listed above: written there, not twice; the score in the row has each number beside its team', async () => {
    const m = own({ status: 'finished', homeScore: 3, awayScore: 1, differs: true });
    view.matches = [m];
    view.attention = [m];
    await open();
    await box();
    const r = within(row('أتالانتا - جنوى'));
    expect(r.queryByRole('form', { name: /^نتيجة/ })).toBeNull();
    const score = r.getByText('0 - 3'); // left to right between the two names, the home team on the right
    expect(score.getAttribute('dir')).toBe('ltr');
  });

  it('a manual match left "playing": told where to write it, no form that the server would refuse', async () => {
    view.attention = [match(30, { manual: true, provider: 'manual', home: 'الهلال', away: 'النصر', homeAr: null, awayAr: null, status: 'live', shownStatus: 'awaiting' })];
    await open();
    const b1 = within(await box());
    expect(b1.getByText(/اكتب نتيجتها من «تعديل»/)).toBeTruthy();
    expect(b1.queryByRole('button', { name: 'احفظ النتيجة' })).toBeNull();
  });
});
