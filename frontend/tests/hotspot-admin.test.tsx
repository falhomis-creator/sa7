// T135.1 — «نافذة الهوتسبوت» in /admin (admin/Hotspot.tsx; FR-1617; contract 6.12; decision ق-12):
// the switch, the general text and the hours, saved as settings; what the pages are told now; the file.
import { QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HotspotAdmin, PromoItem } from '../src/admin/Hotspot';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const ITEM: PromoItem = {
  key: 'p-0123456789ab', kind: 'predict', where: ['login', 'alogin', 'status'], title: 'الهلال × النصر', sub: 'دوري روشن · اليوم 9:00 م', body: 'نص المباراة',
  until: 1765303200, countdownTo: 1765303200, cap: 0, cta: { label: 'توقّع الآن', path: '/?src=hs#predict' },
};
let state: HotspotAdmin;
let puts: Record<string, unknown>[];
let refuse: Response | null;

beforeEach(() => {
  puts = [];
  refuse = null;
  state = {
    promo: { v: 1, ttl: 15, on: true, note: 'أهلاً', items: [ITEM] },
    settings: { enabled: true, note: 'أهلاً', capHours: 0 },
    path: '/api/public/hotspot-promo',
    file: { file: 'C:\\Sa7Portal\\data\\public\\hotspot-promo.json', writtenAt: '2026-12-09T15:00:00Z', builtAt: '2026-12-09T15:00:30Z', error: null },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      if (url === '/api/admin/me') return json({ username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0 } });
      if (url === '/api/admin/hotspot') return json(state);
      if (url === '/api/admin/settings' && method === 'PUT') {
        if (refuse) return refuse;
        const changes = (JSON.parse(String(init.body)) as { changes: Record<string, unknown> }).changes;
        puts.push(changes);
        const s = state.settings;
        if ('hotspot.promo.enabled' in changes) s.enabled = changes['hotspot.promo.enabled'] as boolean;
        if ('hotspot.promo.note' in changes) s.note = String(changes['hotspot.promo.note']).trim();
        if ('hotspot.promo.cap_hours' in changes) s.capHours = changes['hotspot.promo.cap_hours'] as number;
        state.promo = s.enabled ? { ...state.promo, on: true, note: s.note || null } : { v: 1, ttl: 15, on: false, note: null, items: [] };
        return json({ applied: Object.keys(changes), reloaded: false, values: {} });
      }
      return json({ error: { code: 'NOT_FOUND', message: 'x', details: null } }, 404);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

async function open() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ['/admin/hotspot'] })} />
    </QueryClientProvider>,
  );
  return within(await screen.findByRole('region', { name: 'نافذة الهوتسبوت' }));
}
const now = async () => within(await screen.findByRole('region', { name: 'ما تراه صفحات الدخول الآن' }));

describe('«نافذة الهوتسبوت»', () => {
  it('in the menu; what the pages are told now: the text, each match with its time and text, the file', async () => {
    await open();
    expect(screen.getAllByRole('link', { name: /نافذة الهوتسبوت/ }).length).toBeGreaterThan(0);
    const n = await now();
    expect(n.getByText('أهلاً')).toBeTruthy();
    const item = within(n.getByRole('list', { name: 'العروض' }));
    expect(item.getByText('الهلال × النصر')).toBeTruthy();
    expect(item.getByText('دوري روشن · اليوم 9:00 م')).toBeTruthy();
    expect(item.getByText('نص المباراة')).toBeTruthy();
    expect(n.getByText('/api/public/hotspot-promo').getAttribute('dir')).toBe('ltr');
    expect(n.getByText(/^آخر تغيير للملف: /).textContent).toMatch(/9 ديسمبر/);
  });

  it('no match open: the window with the link and the text only', async () => {
    state.promo.items = [];
    await open();
    expect((await now()).getByText(/لا توقّع مفتوح الآن/)).toBeTruthy();
  });

  it('the switch: off says the pages show nothing; on again', async () => {
    const c = await open();
    fireEvent.click(c.getByRole('switch', { name: 'تشغيل نافذة الهوتسبوت' }));
    await waitFor(() => expect(puts).toEqual([{ 'hotspot.promo.enabled': false }]));
    await waitFor(() => expect(c.getByText('موقوفة: لا تعرض صفحات الدخول شيئاً')).toBeTruthy());
    expect((await now()).getByText(/النافذة موقوفة/)).toBeTruthy();
    fireEvent.click(c.getByRole('switch', { name: 'تشغيل نافذة الهوتسبوت' }));
    await waitFor(() => expect(puts[1]).toEqual({ 'hotspot.promo.enabled': true }));
  });

  it('the text and the hours saved together; the button waits for a change; limits checked here first', async () => {
    const c = await open();
    const save = c.getByRole('button', { name: 'احفظ' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    const note = c.getByLabelText('النص العام في النافذة') as HTMLTextAreaElement;
    const cap = c.getByLabelText(/لا يُعاد عرض التوقع نفسه/) as HTMLInputElement;
    fireEvent.change(cap, { target: { value: '73' } });
    expect(c.getByText('المدة عدد صحيح من 0 إلى 72 ساعة.')).toBeTruthy();
    expect(save.disabled).toBe(true);
    fireEvent.change(cap, { target: { value: '6' } });
    fireEvent.change(note, { target: { value: 'م'.repeat(201) } });
    expect(note.getAttribute('aria-invalid')).toBe('true');
    expect(save.disabled).toBe(true);
    fireEvent.change(note, { target: { value: ' شاهد مجاناً ' } });
    expect(save.disabled).toBe(false);
    fireEvent.click(save);
    await waitFor(() => expect(puts).toEqual([{ 'hotspot.promo.note': ' شاهد مجاناً ', 'hotspot.promo.cap_hours': 6 }]));
    expect(await c.findByRole('status')).toBeTruthy();
    await waitFor(() => expect((c.getByLabelText('النص العام في النافذة') as HTMLTextAreaElement).value).toBe('شاهد مجاناً'));
  });

  it('a refused save says why', async () => {
    refuse = json({ error: { code: 'VALIDATION', message: 'تحقق من القيم المدخلة.', details: { 'hotspot.promo.note': '0 to 200 characters' } } }, 422);
    const c = await open();
    fireEvent.change(c.getByLabelText('النص العام في النافذة'), { target: { value: 'جديد' } });
    fireEvent.click(c.getByRole('button', { name: 'احفظ' }));
    expect(await c.findByText('تحقق من القيم المدخلة.')).toBeTruthy();
  });

  it('the file not written: its error; a backend that writes none: said too', async () => {
    state.file = { ...(state.file as NonNullable<HotspotAdmin['file']>), error: 'EACCES: permission denied' };
    await open();
    expect((await now()).getByRole('alert').textContent).toContain('EACCES: permission denied');
  });
  it('no file at all', async () => {
    state.file = null;
    await open();
    expect((await now()).getByText('هذه الخلفية لا تكتب الملف.')).toBeTruthy();
  });
});
