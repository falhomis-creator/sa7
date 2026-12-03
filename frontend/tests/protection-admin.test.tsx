// T070 — The "الحماية والسرعة" admin page (FR-301, FR-303; contract 6.4).
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mbps } from '../src/admin/Protection';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';

const AGENTS = ['wget', 'idm/', 'aria2'];
const META = {
  'stream.rate_factor': { default: 1.5, min: 1, max: 4, unit: 'x', reload: false, since: null },
  'stream.rate_min_kbps': { default: 256, min: 64, max: 4096, unit: 'KB/s', reload: false, since: null },
  'stream.rate_max_kbps': { default: 2048, min: 256, max: 20480, unit: 'KB/s', reload: false, since: null },
  'stream.burst_kb': { default: 4096, min: 0, max: 65536, unit: 'KB', reload: false, since: null },
  'stream.conn_per_client': { default: 3, min: 1, max: 10, unit: 'connections', reload: true, since: null as string | null },
  'stream.remux_max_sessions': { default: 10, min: 0, max: 40, unit: 'sessions', reload: false, since: null as string | null },
  'stream.blocked_agents': { default: AGENTS, min: 0, max: 200, unit: null, reload: false, since: null },
  'trending.min_devices': { default: 3, min: 1, max: 50, unit: 'devices', reload: false, since: null },
  'suggest.min_rating': { default: 7, min: 0, max: 10, unit: null, reload: false, since: null },
  'maintenance.enabled': { default: false, min: null, max: null, unit: null, reload: false, since: null },
  'maintenance.message': { default: 'الاستراحة متوقفة مؤقتاً للصيانة، نعود قريباً.', min: 1, max: 300, unit: null, reload: false, since: null },
  'maintenance.live_exempt': { default: true, min: null, max: null, unit: null, reload: false, since: null },
};
let values: Record<string, unknown>;
let calls: { url: string; method: string; body: unknown }[];
let reply: ((body: { changes: Record<string, unknown> }) => Response) | null;
let auditItems: unknown[];

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
beforeEach(() => {
  values = { 'stream.rate_factor': 1.5, 'stream.rate_min_kbps': 256, 'stream.rate_max_kbps': 2048, 'stream.burst_kb': 4096, 'stream.conn_per_client': 3, 'stream.remux_max_sessions': 10, 'stream.blocked_agents': ['wget', 'idm/'], 'trending.min_devices': 3, 'suggest.min_rating': 7,
    'maintenance.enabled': false, 'maintenance.message': 'الاستراحة متوقفة مؤقتاً للصيانة، نعود قريباً.', 'maintenance.live_exempt': true };
  calls = [];
  reply = null;
  auditItems = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      const body = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ url, method, body });
      if (url === '/api/admin/me') return json({ username: 'fares', maintenance: values['maintenance.enabled'] === true, alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0 } });
      if (url === '/api/admin/settings' && method === 'GET') return json({ values, meta: META });
      if (url.startsWith('/api/admin/settings/audit')) return json({ items: auditItems });
      if (url === '/api/admin/settings' && method === 'PUT') {
        if (reply) return reply(body);
        // like the registry: the list stored trimmed, in lower case
        const clean = { ...body.changes };
        if (Array.isArray(clean['stream.blocked_agents'])) clean['stream.blocked_agents'] = (clean['stream.blocked_agents'] as string[]).map((a) => a.trim().toLowerCase());
        values = { ...values, ...clean };
        auditItems = Object.entries(body.changes).map(([key, v]) => ({ changedAt: '2026-12-02T02:00:00.000Z', key, oldValue: null, newValue: v, result: 'applied', message: null, admin: 'fares' }));
        return json({ applied: Object.keys(body.changes), reloaded: false, values });
      }
      return json({ error: { code: 'NOT_FOUND', message: 'x', details: null } }, 404);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function open() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/admin/protection'] })} />
    </QueryClientProvider>,
  );
  await screen.findByRole('form', { name: 'الحماية والسرعة' });
}
const field = (label: string) => screen.getByLabelText(new RegExp(label)) as HTMLInputElement;
const saveBtn = () => screen.getByRole('button', { name: /^(حفظ|جارٍ الحفظ…)$/ }) as HTMLButtonElement;
const agentsBox = () => screen.getByLabelText(/جزء من اسم البرنامج/) as HTMLTextAreaElement;
const form = () => screen.getByRole('form', { name: 'الحماية والسرعة' });
const puts = () => calls.filter((c) => c.method === 'PUT');

describe('the form', () => {
  it('shows the values in effect, their ranges and units, and the speed in megabits', async () => {
    await open();
    expect(field('سقف سرعة المشاهدة').value).toBe('2048');
    expect(field('معامل السرعة').value).toBe('1.5');
    expect(screen.getByText('256–20480 كيلوبايت/ث')).toBeTruthy();
    expect(screen.getByText(/≈ 16 ميجابت\/ث/)).toBeTruthy();
    expect((agentsBox() as HTMLTextAreaElement).value).toBe('wget\nidm/');
    expect(saveBtn().disabled).toBe(true);
  });

  it('T105: the minimum of devices for the most-watched row, in its own group, saved like the rest', async () => {
    await open();
    const group = screen.getByRole('group', { name: 'الأكثر مشاهدة في الرئيسية' });
    const f = within(group).getByLabelText(/أقل عدد أجهزة للعمل/) as HTMLInputElement;
    expect(f.value).toBe('3');
    expect(f.disabled).toBe(false);
    expect(within(group).getByText('1–50 أجهزة')).toBeTruthy();
    expect(within(group).getAllByRole('spinbutton')).toHaveLength(1);
    expect(within(screen.getByRole('group', { name: 'الاتصالات والتحويل' })).getAllByRole('spinbutton')).toHaveLength(2);
    fireEvent.change(f, { target: { value: '5' } });
    fireEvent.click(saveBtn());
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]?.body).toEqual({ changes: { 'trending.min_devices': 5 } });
  });

  it('T107: the lowest rating for the suggestion, in its own group, by tenths', async () => {
    await open();
    const group = screen.getByRole('group', { name: 'اقترح لي سهرة' });
    const f = within(group).getByLabelText(/أقل تقييم للاقتراح/) as HTMLInputElement;
    expect(f.value).toBe('7');
    expect(f.step).toBe('0.1');
    expect(within(group).getAllByRole('spinbutton')).toHaveLength(1);
    expect(within(screen.getByRole('group', { name: 'الأكثر مشاهدة في الرئيسية' })).getAllByRole('spinbutton')).toHaveLength(1);
    fireEvent.change(f, { target: { value: '6.5' } });
    fireEvent.click(saveBtn());
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]?.body).toEqual({ changes: { 'suggest.min_rating': 6.5 } });
  });

  it('a key not in use yet is shown disabled with its task', async () => {
    META['stream.remux_max_sessions'].since = 'T999';
    try {
      await open();
      expect(field('جلسات التحويل الخفيف').disabled).toBe(true);
      expect(screen.getByText('يُفعَّل مع T999.')).toBeTruthy();
    } finally {
      META['stream.remux_max_sessions'].since = null;
    }
  });

  it('connections per subscriber (T071): editable, says that nginx reloads, and is sent like the others', async () => {
    await open();
    expect(field('الاتصالات لكل مشترك').disabled).toBe(false);
    expect(screen.getByText('تغييره يعيد تحميل Nginx دون قطع المشاهدات.')).toBeTruthy();
    fireEvent.change(field('الاتصالات لكل مشترك'), { target: { value: '4' } });
    fireEvent.click(saveBtn());
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]?.body).toEqual({ changes: { 'stream.conn_per_client': 4 } });
  });

  it('sends only what changed, then shows the saved values and the log', async () => {
    await open();
    fireEvent.change(field('سقف سرعة المشاهدة'), { target: { value: '3072' } });
    fireEvent.change(field('معامل السرعة'), { target: { value: '1.50' } }); // the same number
    expect(screen.getByText(/تغييرات لم تُحفظ: سقف سرعة المشاهدة$/)).toBeTruthy();
    fireEvent.change(agentsBox(), { target: { value: 'wget\n  idm/ \n\nFDM/' } });
    fireEvent.click(saveBtn());
    await waitFor(() => expect(within(form()).getByRole('status').textContent).toContain('حُفظ')); // in the form as it is now: it starts again after a save
    expect(puts()).toEqual([{ url: '/api/admin/settings', method: 'PUT', body: { changes: { 'stream.rate_max_kbps': 3072, 'stream.blocked_agents': ['wget', 'idm/', 'FDM/'] } } }]);
    const log = await screen.findByRole('table');
    expect(within(log).getByText('سقف سرعة المشاهدة')).toBeTruthy();
    expect(within(log).getAllByText('طُبّق')).toHaveLength(2);
    expect(field('سقف سرعة المشاهدة').value).toBe('3072');
    // the form starts again from what the server saved (cleaned), so nothing shows as unsaved
    expect((agentsBox() as HTMLTextAreaElement).value).toBe('wget\nidm/\nfdm/');
    expect(screen.queryByText(/تغييرات لم تُحفظ/)).toBeNull();
    expect(saveBtn().disabled).toBe(true);
    // "saved" outlives the form starting again (it used to be gone as soon as it showed)
    await new Promise((r) => setTimeout(r, 50));
    expect(within(form()).getByRole('status').textContent).toContain('حُفظ');
  });

  it('a field the server refuses: the reason under that field, nothing saved, the values as typed', async () => {
    reply = () => json({ error: { code: 'VALIDATION', message: 'تحقق من القيم المدخلة.', details: { 'stream.rate_min_kbps': 'not above stream.rate_max_kbps (2048)' } } }, 422);
    await open();
    fireEvent.change(field('أدنى سرعة'), { target: { value: '3000' } });
    fireEvent.click(saveBtn());
    expect((await screen.findByRole('alert')).textContent).toContain('لم يُحفظ شيء');
    expect(screen.getByText('not above stream.rate_max_kbps (2048)')).toBeTruthy();
    expect(field('أدنى سرعة').getAttribute('aria-invalid')).toBe('true');
    expect(field('أدنى سرعة').value).toBe('3000');
  });

  it('nginx refusing (T071): its output shown, nothing saved', async () => {
    reply = () => json({ error: { code: 'NGINX_REJECTED', message: 'رُفض الإعداد ولم يُطبَّق.', details: { output: 'nginx: [emerg] something' } } }, 422);
    await open();
    fireEvent.change(field('جلسات التحويل الخفيف'), { target: { value: '12' } });
    fireEvent.click(saveBtn());
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('بقي السابق يعمل');
    expect(alert.textContent).toContain('nginx: [emerg] something');
  });

  it('an empty or non-number field is not sent', async () => {
    await open();
    fireEvent.change(field('الدفعة الأولى السريعة'), { target: { value: '' } });
    fireEvent.click(saveBtn());
    expect(await screen.findByText('اكتب رقماً.')).toBeTruthy();
    expect(puts()).toEqual([]);
  });

  it('the first list comes back with one button', async () => {
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'إرجاع القائمة الأولى' }));
    expect((agentsBox() as HTMLTextAreaElement).value).toBe(AGENTS.join('\n'));
    expect(screen.getByText('3 برنامجاً (حتى 200، كل سطر 2–60 حرفاً)')).toBeTruthy();
    fireEvent.click(saveBtn());
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]?.body).toEqual({ changes: { 'stream.blocked_agents': AGENTS } });
  });

  it('the log says when nothing was changed yet, and shows refusals with their reason', async () => {
    await open();
    expect(await screen.findByText(/لم يُغيَّر شيء بعد/)).toBeTruthy();
  });
});

describe('the log', () => {
  it('refused and rolled-back saves with their reason', async () => {
    auditItems = [
      { changedAt: '2026-12-02T02:00:00.000Z', key: 'stream.conn_per_client', oldValue: 3, newValue: 4, result: 'rolled_back', message: 'nginx: [emerg] x', admin: 'fares' },
      { changedAt: '2026-12-02T01:00:00.000Z', key: 'stream.blocked_agents', oldValue: null, newValue: ['a', 'b'], result: 'rejected', message: 'each entry 2 to 60 characters', admin: 'fares' },
    ];
    await open();
    const log = await screen.findByRole('table');
    expect(within(log).getByText('رُفض من Nginx وأُعيد السابق')).toBeTruthy();
    expect(within(log).getByText('nginx: [emerg] x')).toBeTruthy();
    expect(within(log).getByText('الافتراضي → 2 برنامجاً')).toBeTruthy();
  });
});

it('mbps', () => {
  expect([mbps(2048), mbps(256), mbps(100)]).toEqual(['≈ 16 ميجابت/ث', '≈ 2 ميجابت/ث', '≈ 0.8 ميجابت/ث']);
});

describe('maintenance (T072)', () => {
  const box = () => screen.getByRole('region', { name: 'وضع الصيانة' });
  it('off: says the portal works; "turn on now" sends the switch only, then the header and the box say it is on', async () => {
    await open();
    expect(within(box()).getByRole('status').textContent).toBe('متوقف: الاستراحة تعمل');
    expect(screen.queryByText('الصيانة مفعّلة')).toBeNull();
    fireEvent.click(within(box()).getByRole('button', { name: 'تفعيل الصيانة الآن' }));
    await waitFor(() => expect(within(box()).getByRole('status').textContent).toBe('مفعّل: المشتركون يرون صفحة الصيانة'));
    expect(puts()).toEqual([{ url: '/api/admin/settings', method: 'PUT', body: { changes: { 'maintenance.enabled': true } } }]);
    // the header reads /me again and shows the badge
    expect(await screen.findByRole('link', { name: 'الصيانة مفعّلة' })).toBeTruthy();
    fireEvent.click(within(box()).getByRole('button', { name: 'إيقاف الصيانة وإعادة الاستراحة' }));
    await waitFor(() => expect(within(box()).getByRole('status').textContent).toBe('متوقف: الاستراحة تعمل'));
    expect(puts()[1]?.body).toEqual({ changes: { 'maintenance.enabled': false } });
    await waitFor(() => expect(screen.queryByRole('link', { name: 'الصيانة مفعّلة' })).toBeNull());
  });

  it('message and live channels: sent with the switch, or saved without turning it on', async () => {
    await open();
    fireEvent.change(within(box()).getByLabelText(/الرسالة التي يراها المشتركون/), { target: { value: 'نعود الساعة 6\nشكراً' } });
    fireEvent.click(within(box()).getByLabelText('إبقاء البث المباشر يعمل أثناء الصيانة'));
    expect(within(box()).getByText('19 / 300')).toBeTruthy();
    fireEvent.click(within(box()).getByRole('button', { name: 'حفظ دون تفعيل' }));
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]?.body).toEqual({ changes: { 'maintenance.message': 'نعود الساعة 6\nشكراً', 'maintenance.live_exempt': false } });
    expect(within(box()).getByRole('status').textContent).toBe('متوقف: الاستراحة تعمل');
  });

  it('an empty or too long message is not sent', async () => {
    await open();
    const m = within(box()).getByLabelText(/الرسالة التي يراها المشتركون/);
    for (const v of ['   ', 'م'.repeat(301)]) {
      fireEvent.change(m, { target: { value: v } });
      fireEvent.click(within(box()).getByRole('button', { name: 'تفعيل الصيانة الآن' }));
      expect(within(box()).getByRole('alert').textContent).toContain('من 1 إلى 300');
    }
    expect(puts()).toEqual([]);
  });

  it('a refusal from the server shows its reason', async () => {
    reply = () => json({ error: { code: 'VALIDATION', message: 'تحقق من القيم المدخلة.', details: { 'maintenance.message': 'no control characters (line breaks are fine)' } } }, 422);
    await open();
    fireEvent.change(within(box()).getByLabelText(/الرسالة التي يراها المشتركون/), { target: { value: 'x' } });
    fireEvent.click(within(box()).getByRole('button', { name: 'حفظ دون تفعيل' }));
    expect((await within(box()).findByRole('alert')).textContent).toContain('line breaks are fine');
  });
});

describe('T110: the general download speed (FR-1504, contract 6.4)', () => {
  const DL_META = {
    'dl.rate_mode': { default: 'fixed', min: null, max: null, unit: null, reload: false, since: null },
    'dl.rate_mbps': { default: 1, min: 0, max: 100, unit: 'MB/s', reload: false, since: null },
    'dl.rate_percent': { default: 50, min: 5, max: 200, unit: '%', reload: false, since: null },
    'dl.ratio_max_mbps': { default: 4, min: 0, max: 100, unit: 'MB/s', reload: false, since: null },
    'dl.conn_per_client': { default: 1, min: 1, max: 6, unit: 'connections', reload: true, since: null },
  };
  beforeEach(() => {
    Object.assign(META, DL_META);
    values = { ...values, 'dl.rate_mode': 'fixed', 'dl.rate_mbps': 1, 'dl.rate_percent': 50, 'dl.ratio_max_mbps': 4, 'dl.conn_per_client': 1 };
  });
  afterEach(() => {
    for (const k of Object.keys(DL_META)) delete (META as Record<string, unknown>)[k];
  });
  const group = () => screen.getByRole('group', { name: 'تحميل الفيديوهات' });
  const dl = (label: RegExp) => within(group()).getByLabelText(label) as HTMLInputElement;
  const mode = () => within(group()).getByRole('combobox', { name: 'سياسة سرعة التحميل' }) as HTMLSelectElement;
  const example = () => within(group()).getByTestId('dl-example').textContent;

  it('its own group: the mode, the fixed speed, the percentage with its quick choices, the ceiling, the downloads at a time, and a worked example', async () => {
    await open();
    expect(mode().value).toBe('fixed');
    expect([...mode().options].map((o) => [o.value, o.textContent])).toEqual([['fixed', 'سرعة ثابتة'], ['ratio', 'نسبة من مدة الفيديو']]);
    expect(dl(/السرعة الثابتة لكل مشترك/).value).toBe('1');
    expect(dl(/النسبة من مدة الفيديو/).value).toBe('50');
    expect(dl(/أقصى سرعة لوضع النسبة/).value).toBe('4');
    expect(dl(/التحميلات في الوقت نفسه لكل مشترك/).value).toBe('1');
    expect(within(group()).getAllByText('0–100 ميجابايت/ث')).toHaveLength(2);
    expect(within(group()).getByText('5–200 %')).toBeTruthy();
    expect(within(group()).getByText('تغييره يعيد تحميل Nginx دون قطع المشاهدات.')).toBeTruthy();
    const quick = within(within(group()).getByRole('group', { name: 'نسب سريعة' })).getAllByRole('button');
    expect(quick.map((b) => [b.textContent, b.getAttribute('aria-pressed')])).toEqual([['100%', 'false'], ['50%', 'true'], ['30%', 'false'], ['25%', 'false'], ['20%', 'false']]);
    expect(example()).toBe('مثال بما في الحقول الآن: سرعة ثابتة 1 ميجابايت/ث: فيلم ساعتان بحجم 1.5 جيجابايت يُحمَّل بسرعة 1 ميجابايت/ث ويكتمل في 26 دقيقة.');
    expect(saveBtn().disabled).toBe(true);
  });

  it('the example follows the fields as they are typed; one save sends only what changed, the mode included', async () => {
    await open();
    fireEvent.change(mode(), { target: { value: 'ratio' } });
    expect(example()).toContain('50% من مدة الفيديو: فيلم ساعتان بحجم 1.5 جيجابايت يُحمَّل بسرعة 437 كيلوبايت/ث ويكتمل في ساعة.');
    fireEvent.click(within(group()).getByRole('button', { name: '25%' }));
    expect(dl(/النسبة من مدة الفيديو/).value).toBe('25');
    expect(example()).toContain('25% من مدة الفيديو');
    expect(example()).toContain('ويكتمل في 30 دقيقة');
    fireEvent.change(dl(/النسبة من مدة الفيديو/), { target: { value: '5' } });
    expect(example()).toContain('بسرعة 4 ميجابايت/ث'); // the ceiling
    fireEvent.change(dl(/أقصى سرعة لوضع النسبة/), { target: { value: '0' } });
    expect(example()).toContain('بسرعة 4.27 ميجابايت/ث');
    fireEvent.change(dl(/التحميلات في الوقت نفسه لكل مشترك/), { target: { value: '2' } });
    expect(example()).toContain('(لكل تحميل من 2 في الوقت نفسه)');
    // a field emptied while typing: the example keeps the saved value, and nothing can be sent
    fireEvent.change(dl(/أقصى سرعة لوضع النسبة/), { target: { value: '' } });
    expect(example()).toContain('بسرعة 2 ميجابايت/ث'); // the saved ceiling of 4, shared by 2
    fireEvent.change(dl(/أقصى سرعة لوضع النسبة/), { target: { value: '0' } });
    expect(screen.getByText(/تغييرات لم تُحفظ: .*سياسة سرعة التحميل/)).toBeTruthy();
    fireEvent.click(saveBtn());
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]?.body).toEqual({ changes: { 'dl.rate_percent': 5, 'dl.ratio_max_mbps': 0, 'dl.conn_per_client': 2, 'dl.rate_mode': 'ratio' } });
    // the form starts again from what was saved, and still says that it was saved
    await waitFor(() => expect(saveBtn().disabled).toBe(true));
    expect(mode().value).toBe('ratio');
    await new Promise((r) => setTimeout(r, 50));
    expect(within(form()).getByRole('status').textContent).toContain('حُفظ. يسري على الطلبات الجديدة فوراً');
    const log = await screen.findByRole('table');
    expect(within(log).getByText('سياسة سرعة التحميل')).toBeTruthy();
    expect(within(log).getByText(/→ نسبة من مدة الفيديو$/)).toBeTruthy(); // the mode by its name, not "ratio"
  });

  it('the fixed speed alone, by tenths; 0 means no cap', async () => {
    await open();
    fireEvent.change(dl(/السرعة الثابتة لكل مشترك/), { target: { value: '2.5' } });
    expect(example()).toContain('سرعة ثابتة 2.5 ميجابايت/ث');
    fireEvent.change(dl(/السرعة الثابتة لكل مشترك/), { target: { value: '0' } });
    expect(example()).toContain('يُحمَّل بلا حد للسرعة.');
    fireEvent.click(saveBtn());
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]?.body).toEqual({ changes: { 'dl.rate_mbps': 0 } });
  });

  it('a server that does not know these keys yet: no group, and the rest of the page saves as before', async () => {
    for (const k of Object.keys(DL_META)) delete values[k];
    await open();
    expect(screen.queryByRole('group', { name: 'تحميل الفيديوهات' })).toBeNull();
    fireEvent.change(field('سقف سرعة المشاهدة'), { target: { value: '3072' } });
    fireEvent.click(saveBtn());
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0]?.body).toEqual({ changes: { 'stream.rate_max_kbps': 3072 } });
  });
});

