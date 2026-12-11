// T137.2 — decision ق-14 (contract 6.13): "صورة الـ NAS" on the page of NAS folders.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NasPicture, type NasTreeData } from '../src/admin/NasPicture';
import { makeQueryClient } from '../src/lib/queryClient';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });
const EMPTY: NasTreeData = { settings: { enabled: true, parallel: 1, maxMinutes: 60 }, running: null, runs: [], shares: [], totals: { folders: 0, files: 0 }, blockedBy: null };
const READ: NasTreeData = {
  ...EMPTY,
  runs: [{ id: 3, source: 'nightly', folder: null, status: 'partial', startedAt: '2026-12-12T01:30:00.000Z', finishedAt: '2026-12-12T02:30:00.000Z', foldersRead: 41250, unreadable: 2, sharesDone: ['sa7-02'], message: 'stopped at its ceiling (60 minutes): the next run goes on' }],
  shares: [
    { share: 'sa7-02', completedAt: '2026-12-12T02:00:00.000Z', folders: 12000, files: 90000, unread: 0, notReadYet: 0 },
    { share: 'sa7-05', completedAt: null, folders: 3000, files: 15000, unread: 2, notReadYet: 40 },
  ],
  totals: { folders: 15000, files: 105000 },
};

let data: NasTreeData;
let calls: { method: string; url: string; body: unknown }[];
let refuse: string | null;
beforeEach(() => {
  data = EMPTY;
  calls = [];
  refuse = null;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      calls.push({ method, url, body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined });
      if (url === '/api/admin/nas-tree') return json(data);
      if (url === '/api/admin/nas-tree/refresh') {
        if (refuse) return json({ error: { code: 'CONFLICT', message: refuse, details: null } }, 409);
        data = { ...data, running: { runId: 4, source: 'admin', folder: null, startedAt: '2026-12-12T03:00:00.000Z', foldersRead: 120 } };
        return json({ runId: 4 }, 202);
      }
      if (url === '/api/admin/settings') return json({});
      return json({}, 404);
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function mount() {
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <NasPicture />
    </QueryClientProvider>,
  );
}

describe('صورة الـ NAS', () => {
  it('never read: says so; the button starts a run, which shows while it goes', async () => {
    mount();
    expect(await screen.findByText('لم تُقرأ الصورة بعد.')).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'تحديث صورة الـ NAS' }));
    });
    expect(calls.filter((c) => c.method === 'POST')).toEqual([{ method: 'POST', url: '/api/admin/nas-tree/refresh', body: {} }]);
    expect(await screen.findByText(/القراءة جارية \(من اللوحة\): قرأت 120 مجلداً حتى الآن/)).toBeTruthy();
    expect((screen.getByRole('button', { name: 'تحديث صورة الـ NAS' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('the last run and each share: read whole when, folders, what could not be read and what waits', async () => {
    data = READ;
    mount();
    const status = await screen.findByText(/آخر قراءة \(ليلي\)/);
    expect(status.textContent).toContain('لم يكتمل');
    expect(status.textContent).toContain('41,250 مجلداً في 60 دقيقة');
    expect(screen.getByText(/15,000 مجلد/).textContent).toBe('15,000 مجلد · 105,000 ملف يقرؤها Jellyfin');
    expect(status.textContent).toContain('لم يُقرأ مجلدان');
    const rows = within(screen.getByRole('table')).getAllByRole('row');
    expect(rows[1]?.textContent).toBe('sa7-022026-12-12 05:0012,00090,000');
    expect(rows[2]?.textContent).toBe('sa7-05لم تُقرأ كاملة بعد3,000 · لم يُقرأ 2 · ينتظر 4015,000');
  });

  it('another reader of the NAS working: the reason, and no button', async () => {
    data = { ...READ, blockedBy: 'قياس الأحجام جارٍ الآن.' };
    mount();
    expect(await screen.findByText('قياس الأحجام جارٍ الآن.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'تحديث صورة الـ NAS' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a refusal in the server\'s words', async () => {
    refuse = 'فحص المجلدات الجديدة جارٍ الآن.';
    mount();
    await screen.findByText('لم تُقرأ الصورة بعد.');
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'تحديث صورة الـ NAS' }));
    });
    expect((await screen.findByRole('alert')).textContent).toBe(refuse);
  });

  it('the settings: only what changed is sent', async () => {
    mount();
    await screen.findByText('لم تُقرأ الصورة بعد.');
    const save = screen.getByRole('button', { name: 'حفظ' }) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(screen.getByRole('spinbutton', { name: 'سقف القراءة الواحدة بالدقائق' }), { target: { value: '90' } });
    fireEvent.click(screen.getByRole('checkbox'));
    await act(async () => {
      fireEvent.click(save);
    });
    expect(calls.filter((c) => c.method === 'PUT')).toEqual([{ method: 'PUT', url: '/api/admin/settings', body: { changes: { 'nas.tree_enabled': false, 'nas.tree_max_minutes': 90 } } }]);
    expect(await screen.findByText('حُفظ. يسري من القراءة التالية.')).toBeTruthy();
  });
});
