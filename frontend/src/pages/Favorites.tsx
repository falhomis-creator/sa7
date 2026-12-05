// T086 — "مفضلتي" (FR-502, contract 3.6). The list is this phone's own (device/store.ts): the page
// asks the portal only for the cards of those works, sixty at a time, the one added last first.
// A work that is no longer in the catalogue leaves the list quietly.
// Decision ق-04: above the heading, the way to "سجل المشاهدة" and back (LibraryTabs).
import { useQueries } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { EmptyState, ErrorState, POSTER_GRID, POSTER_GRID_SIZES, PosterGridSkeleton } from '../app/states';
import { LibraryTabs } from '../components/LibraryTabs';
import { TitleCardView } from '../components/TitleCardView';
import { favorites, removeFavorite } from '../device/store';
import { useDevice } from '../device/useDevice';
import { api } from '../lib/api';
import { counted, TITLES } from '../lib/format';
import type { TitleCard } from '../lib/types';

/** Contract 3.6 answers up to this many cards at once. */
export const FAVORITES_PAGE = 60;

interface CardsAnswer {
  items: TitleCard[];
  missing: string[];
}

export default function Favorites() {
  const ids = useDevice(favorites);
  const [pages, setPages] = useState(1);
  // What is asked from the portal is the list as the page found it: a heart taken off while the
  // page is open only hides its card, so nothing is asked again and nothing flickers. A work
  // added meanwhile (another tab) makes the page take the list afresh.
  const [asked, setAsked] = useState(ids);
  if (ids.some((id) => !asked.includes(id))) setAsked(ids);
  const page = asked.slice(0, pages * FAVORITES_PAGE);
  const chunks: string[] = [];
  for (let i = 0; i < page.length; i += FAVORITES_PAGE) chunks.push(page.slice(i, i + FAVORITES_PAGE).join(','));
  const results = useQueries({
    queries: chunks.map((c) => ({
      queryKey: ['titles', c] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) => api.get<CardsAnswer>(`/api/titles?ids=${c}`, { signal }),
    })),
  });

  const missing = results.flatMap((r) => r.data?.missing ?? []).join(',');
  useEffect(() => {
    for (const id of missing.split(',').filter(Boolean)) removeFavorite(id);
  }, [missing]);

  const heading = <h1 className="text-xl font-bold">مفضلتي</h1>;
  if (ids.length === 0) {
    return (
      <div className="space-y-4">
        <LibraryTabs />
        {heading}
        <EmptyState title="لا شيء في مفضلتك بعد">اضغط «أضف إلى المفضلة» في صفحة أي عمل ليظهر هنا. المفضلة محفوظة على هذا الجهاز فقط.</EmptyState>
      </div>
    );
  }
  const known = new Map(results.flatMap((r) => r.data?.items ?? []).map((c) => [c.id, c] as const));
  // in the phone's order, and only what is still a favourite now
  const cards = page.filter((id) => ids.includes(id)).flatMap((id) => known.get(id) ?? []);
  const failed = results.find((r) => r.isError);
  const loading = results.some((r) => r.isPending);
  return (
    <div className="space-y-4">
      <LibraryTabs />
      <div className="flex items-baseline gap-3">
        {heading}
        <span className="text-sm text-muted">{counted(ids.length, TITLES)}</span>
      </div>
      {cards.length > 0 && (
        <ul aria-label="مفضلتي" className={POSTER_GRID}>
          {cards.map((t, i) => (
            <li key={t.id}>
              <TitleCardView title={t} className="w-full" sizes={POSTER_GRID_SIZES} eager={i < 6} />
            </li>
          ))}
        </ul>
      )}
      {failed ? <ErrorState error={failed.error} onRetry={() => void failed.refetch()} /> : loading ? <PosterGridSkeleton count={6} /> : null}
      {!failed && !loading && asked.length > page.length && (
        <div className="text-center">
          <button type="button" onClick={() => setPages((n) => n + 1)} className="rounded-full bg-surface-2 px-6 py-2.5 font-medium hover:bg-line">
            عرض المزيد
          </button>
        </div>
      )}
    </div>
  );
}
