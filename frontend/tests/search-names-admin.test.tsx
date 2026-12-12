// T136 — decision ق-13 (FR-1618; contract 6.6): inside the correction of a title, what a subscriber
// finds the work by (its own folder, its files) and the owner's other names, saved at once.
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TitleFix } from '../src/admin/Reports';
import { aliasLines, aliasProblem, SearchNames } from '../src/admin/SearchNames';
import { makeQueryClient } from '../src/lib/queryClient';

const ID = 'f'.repeat(32);
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'X-Sa7-Build': 'dev' } });

let calls: { method: string; url: string; body: unknown }[];
let title: Record<string, unknown>;
beforeEach(() => {
  calls = [];
  title = {
    id: ID, name: 'School of Troublemakers', kind: 'movie', year: 1973, section: { id: 1, name: 'المسرحيات', status: 'active', langBadge: null }, badges: { lang: null }, visible: true, override: null,
    derived: { lang: null, langSource: null, compat: 'web' }, files: [{ sourceId: 'a', fileName: 'Madraset.El.Moshaghbeen.720p.mp4', container: 'mp4' }],
    download: { own: 'inherit', inherited: false, effective: false, blocked: null }, downloadRate: { own: { mode: 'inherit', value: null }, effective: { mode: 'fixed', value: 1, from: 'global' }, bytesPerSecond: null, seconds: null }, episodes: [],
    searchAliases: [], searchNames: { folder: 'مدرسة المشاغبين', files: ['Madraset El Moshaghbeen'] },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET';
      const body = typeof init.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
      calls.push({ method, url, body });
      if (url === `/api/admin/titles/${ID}/override` && method === 'PUT') {
        title = { ...title, searchAliases: body?.searchAliases };
        return json(title);
      }
      if (url === `/api/admin/titles/${ID}`) return json(title);
      return json({});
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const puts = () => calls.filter((c) => c.method === 'PUT');

describe('the box\'s text', () => {
  it('one name a line, trimmed, empty lines left out', () => {
    expect(aliasLines('  هارون   الرشيد \n\n Haroun \n  ')).toEqual(['هارون الرشيد', 'Haroun']);
  });
  it('what keeps it from being saved', () => {
    expect(aliasProblem(['هارون'])).toBeNull();
    expect(aliasProblem([])).toBeNull();
    expect(aliasProblem(Array.from({ length: 11 }, (_, i) => `اسم ${i}`))).toBe('10 أسماء على الأكثر.');
    expect(aliasProblem(['ه'])).toBe('كل اسم حرفان على الأقل.');
    expect(aliasProblem(['ع'.repeat(81)])).toContain('أطول من 80 حرفاً');
  });
});

describe('in the correction of a title', () => {
  function mount() {
    const qc = makeQueryClient();
    const run = vi.fn((fn: () => Promise<unknown>) => void fn().then(() => qc.invalidateQueries()));
    render(
      <QueryClientProvider client={qc}>
        <TitleFix id={ID} busy={false} run={run} />
      </QueryClientProvider>,
    );
    return run;
  }

  it('a film: its folder and its files as the search knows them', async () => {
    mount();
    const box = await screen.findByRole('region', { name: 'البحث عن هذا العمل' });
    expect(box.textContent).toContain('مجلده: مدرسة المشاغبين');
    expect(box.textContent).toContain('ملفه: Madraset El Moshaghbeen');
    expect((within(box).getByRole('button', { name: 'حفظ الأسماء' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('a folder not used is said so', async () => {
    title = { ...title, searchNames: { folder: null, files: ['a', 'b'] } };
    mount();
    const box = await screen.findByRole('region', { name: 'البحث عن هذا العمل' });
    expect(box.textContent).toContain('لا يُستعمل (مجلد تصنيف أو سنة أو باسم القسم)');
    expect(box.textContent).toContain('ملفاته: a، b');
  });

  it('a series: no folder or file lines; its groups of episodes, and the other names', async () => {
    title = { ...title, kind: 'series', files: [], searchNames: { folder: null, files: [], groups: ['هارون الرشيد', 'الزير سالم'] } };
    mount();
    const box = await screen.findByRole('region', { name: 'البحث عن هذا العمل' });
    expect(box.textContent).not.toContain('مجلده');
    expect(box.textContent).toContain('مجموعات حلقاته: هارون الرشيد، الزير سالم');
    expect(within(box).getByRole('textbox', { name: 'أسماء أخرى للبحث' })).toBeTruthy();
  });

  it('saves the names as lines; the box shows what the server kept; undo and an empty box', async () => {
    const run = mount();
    const area = (await screen.findByRole('textbox', { name: 'أسماء أخرى للبحث' })) as HTMLTextAreaElement;
    fireEvent.change(area, { target: { value: ' هارون الرشيد \n\nHaroun Al Rashid' } });
    expect(screen.getByRole('button', { name: 'تراجع' })).toBeTruthy();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'حفظ الأسماء' }));
    });
    expect(run).toHaveBeenCalledWith(expect.any(Function), 'حُفظت الأسماء، ويجده المشتركون بها الآن.');
    expect(puts()).toEqual([{ method: 'PUT', url: `/api/admin/titles/${ID}/override`, body: { searchAliases: ['هارون الرشيد', 'Haroun Al Rashid'] } }]);
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'أسماء أخرى للبحث' }) as HTMLTextAreaElement).value).toBe('هارون الرشيد\nHaroun Al Rashid'));
    expect(screen.queryByRole('button', { name: 'تراجع' })).toBeNull();
    // undo goes back to what is saved
    fireEvent.change(screen.getByRole('textbox', { name: 'أسماء أخرى للبحث' }), { target: { value: 'x' } });
    expect(screen.getByText('كل اسم حرفان على الأقل.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'حفظ الأسماء' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'تراجع' }));
    expect((screen.getByRole('textbox', { name: 'أسماء أخرى للبحث' }) as HTMLTextAreaElement).value).toBe('هارون الرشيد\nHaroun Al Rashid');
    // emptied: removed
    fireEvent.change(screen.getByRole('textbox', { name: 'أسماء أخرى للبحث' }), { target: { value: '  ' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'حفظ الأسماء' }));
    });
    expect(run).toHaveBeenLastCalledWith(expect.any(Function), 'أُزيلت الأسماء الأخرى.');
    expect(puts()[1]?.body).toEqual({ searchAliases: [] });
  });

  it('an older answer without the fields still shows the box', () => {
    render(<SearchNames id={ID} kind="movie" aliases={[]} names={null} busy={false} run={() => undefined} />);
    expect(screen.getByRole('textbox', { name: 'أسماء أخرى للبحث' })).toBeTruthy();
    expect(screen.queryByText(/مجلده/)).toBeNull();
  });
});
