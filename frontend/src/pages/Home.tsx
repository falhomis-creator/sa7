// T048 — Home page (contract 3.2, FR-002, SC-001): one request for the whole page, then one row per
// active section in the owner's order, newest titles first. The browser revalidates it with the
// ETag the backend sends (contract 1.4), so a second visit downloads nothing that did not change.
// Rows that later stories add above the sections: announcements (US7), "continue watching" and
// favourites kept on the phone (US5), today's matches (US8), trending (US9).
import { useQuery } from '@tanstack/react-query';
import { EmptyState, ErrorState, PosterRowSkeleton } from '../app/states';
import { AddToHomeCard } from '../components/AddToHome';
import { ContinueRow } from '../components/ContinueRow';
import { PosterRow } from '../components/PosterRow';
import { api } from '../lib/api';
import type { HomeResponse } from '../lib/types';

export const homeQuery = {
  queryKey: ['home'] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => api.get<HomeResponse>('/api/home', { signal }),
};

export default function Home() {
  const home = useQuery(homeQuery);

  if (home.isPending) {
    return (
      <div className="space-y-8" aria-busy="true">
        <h1 className="sr-only">الرئيسية</h1>
        <PosterRowSkeleton />
        <PosterRowSkeleton />
        <PosterRowSkeleton />
      </div>
    );
  }
  if (home.isError) {
    return (
      <>
        <h1 className="sr-only">الرئيسية</h1>
        <ErrorState error={home.error} onRetry={() => void home.refetch()} />
      </>
    );
  }
  const rows = home.data.rows;
  return (
    <div className="space-y-8">
      <h1 className="sr-only">الرئيسية</h1>
      {/* the way to put the portal on the phone's home screen, from the second visit (T092) */}
      <AddToHomeCard />
      {/* this phone's own row, above the sections (T085) */}
      <ContinueRow />
      {rows.length === 0 ? (
        <EmptyState title="لا توجد أعمال بعد">الأقسام تظهر هنا حين يضيفها المشرف. عد بعد قليل.</EmptyState>
      ) : (
        rows.map((r, i) => <PosterRow key={r.section.id} title={r.section.name} items={r.items} moreTo={`/section/${r.section.id}`} eager={i === 0} />)
      )}
    </div>
  );
}
