// T085 — The row "أكمل المشاهدة" on the home page (FR-501; contract 3.2 and 3.6).
import { QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONTINUE_MAX, ContinueRow, leftText } from '../src/components/ContinueRow';
import { clearDevice, progressOf, saveProgress } from '../src/device/store';
import { makeQueryClient } from '../src/lib/queryClient';
import type { TitleCard } from '../src/lib/types';

const card = (id: string, name: string, more: Partial<TitleCard> = {}): TitleCard => ({
  id, kind: 'movie', name, year: 2020, rating: null, sectionId: 1, posterTag: null,
  badges: { quality: null, lang: null, isNew: false, needsVlc: false }, seasonCount: null, episodeCount: null, ...more,
});
const HOUR = 3600;
let catalogue: TitleCard[];
/** Works by the id asked for: an episode id leads to its series. */
let owner: Record<string, string>;
let asked: string[];

beforeEach(() => {
  clearDevice();
  localStorage.clear();
  catalogue = [card('film1', 'فيلم أول'), card('show', 'مسلسل', { kind: 'series' }), card('film2', 'فيلم ثانٍ')];
  owner = { film1: 'film1', film2: 'film2', ep1: 'show', ep2: 'show' };
  asked = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      asked.push(url);
      const ids = (/[?&]ids=([^&]*)/.exec(url)?.[1] ?? '').split(',').filter(Boolean);
      const items: TitleCard[] = [];
      const missing: string[] = [];
      for (const id of ids) {
        const c = catalogue.find((x) => x.id === owner[id]);
        if (!c) missing.push(id);
        else if (!items.includes(c)) items.push(c);
      }
      return new Response(JSON.stringify({ items, missing }), { headers: { 'X-Sa7-Build': 'dev' } });
    }),
  );
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = () =>
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <MemoryRouter>
        <ContinueRow />
      </MemoryRouter>
    </QueryClientProvider>,
  );
const links = () => screen.getAllByRole('link').map((a) => [a.getAttribute('href'), a.getAttribute('aria-label')]);

describe('"أكمل المشاهدة"', () => {
  it('nothing kept on this phone: no row, and nothing asked from the portal', async () => {
    const { container } = show();
    await new Promise((r) => setTimeout(r, 20));
    expect(container.innerHTML).toBe('');
    expect(asked).toEqual([]);
  });

  it('the newest first; a card opens the player on the film or the episode itself, and says what is left', async () => {
    saveProgress('film1', 'film1', 30 * 60, 2 * HOUR, 10);
    saveProgress('ep1', 'show', 600, 2400, 20);
    saveProgress('ep2', 'show', 900, 2400, 30);
    show();
    await screen.findByRole('heading', { name: 'أكمل المشاهدة' });
    expect(asked).toEqual(['/api/titles?ids=ep2,film1']);
    expect(links()).toEqual([
      ['/watch/ep2', 'أكمل مسلسل، باقٍ 25 دقيقة'],
      ['/watch/film1', 'أكمل فيلم أول، باقٍ ساعة و30 دقيقة'],
    ]);
    expect(screen.getAllByRole('progressbar').map((b) => b.getAttribute('aria-valuenow'))).toEqual(['38', '25']);
  });

  it('what is no longer in the catalogue leaves the phone quietly, and the rest is shown', async () => {
    saveProgress('gone', 'gone', 600, HOUR, 10);
    saveProgress('film1', 'film1', 600, HOUR, 20);
    show();
    await screen.findByRole('heading', { name: 'أكمل المشاهدة' });
    await waitFor(() => expect(progressOf('gone')).toBeNull());
    expect(progressOf('film1')).not.toBeNull();
    expect(links().map((l) => l[0])).toEqual(['/watch/film1']);
  });

  it('everything kept is gone from the catalogue: no row', async () => {
    saveProgress('gone', 'gone', 600, HOUR, 10);
    const { container } = show();
    await waitFor(() => expect(progressOf('gone')).toBeNull());
    expect(container.querySelector('section')).toBeNull();
  });

  it('the row follows the phone: a place written while the page is open appears', async () => {
    saveProgress('film1', 'film1', 600, HOUR, 10);
    show();
    await screen.findByRole('link', { name: /فيلم أول/ });
    act(() => void saveProgress('film2', 'film2', 700, HOUR, 20));
    await screen.findByRole('link', { name: /فيلم ثانٍ/ });
    expect(links().map((l) => l[0])).toEqual(['/watch/film2', '/watch/film1']);
  });

  it(`${CONTINUE_MAX} works at most, the newest ones`, async () => {
    for (let i = 0; i < CONTINUE_MAX + 5; i++) {
      owner[`f${i}`] = `f${i}`;
      catalogue.push(card(`f${i}`, `عمل ${i}`));
      saveProgress(`f${i}`, `f${i}`, 600, HOUR, 100 + i);
    }
    show();
    await screen.findByRole('heading', { name: 'أكمل المشاهدة' });
    expect(links()).toHaveLength(CONTINUE_MAX);
    expect(links()[0]?.[0]).toBe(`/watch/f${CONTINUE_MAX + 4}`);
    expect(asked[0]?.split(',')).toHaveLength(CONTINUE_MAX);
  });

  it('what is left is never said as nothing', () => {
    expect(leftText({ pos: 3590, dur: 3600 })).toBe('باقٍ دقيقة');
    expect(leftText({ pos: 600, dur: 6000 })).toBe('باقٍ ساعة و30 دقيقة');
  });
});
