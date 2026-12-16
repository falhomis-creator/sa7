// T048 — Home page (contract 3.2, FR-002, SC-001): one request for the whole page, then one row per
// active section in the owner's order, newest titles first. The browser revalidates it with the
// ETag the backend sends (contract 1.4), so a second visit downloads nothing that did not change.
// Rows that later stories add above the sections: announcements (US7), "continue watching" and
// favourites kept on the phone (US5), today's matches (US8), trending (US9).
import { useQuery } from '@tanstack/react-query';
import { EmptyState, ErrorState, PosterRowSkeleton } from '../app/states';
import { AddToHomeCard } from '../components/AddToHome';
import { ContinueRow } from '../components/ContinueRow';
import { LuckyHourCard } from '../components/LuckyHour';
import { PredictCard } from '../components/PredictCard';
import { MatchesCard } from '../components/MatchesCard';
import { MyCardsStrip } from '../components/MyCardsLinks';
import { PosterRow } from '../components/PosterRow';
import { RaffleCard } from '../components/RaffleCard';
import { SuggestButton } from '../components/SuggestSheet';
import { TrendingRow } from '../components/TrendingRow';
import { tabLink } from '../lib/browse';
import { SectionIcon } from '../lib/sectionIcons';
import { Link } from 'react-router';
import { api } from '../lib/api';
import type { BrowseTab, HomeResponse } from '../lib/types';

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
      {/* T113: the tabs, the way into the three levels of browsing */}
      <TabsStrip tabs={home.data.tabs ?? []} />
      {/* T141.3: this phone's free cards, one touch away; nothing for a phone that has none */}
      <MyCardsStrip />
      {/* T129.3: the lucky hour's free cards, from their own route; nothing when the owner has not turned it on */}
      <LuckyHourCard />
      {/* T131.3: «توقّع واربح», the matches the owner opened for predictions and their prizes; nothing when off or none */}
      <PredictCard />
      {/* T141.3: «القرعة», the raffles the owner opened; nothing when off or none */}
      <RaffleCard />
      {/* T102: today's matches, from their own route (x8); nothing when hidden or none today */}
      <MatchesCard />
      {/* this phone's own row, above the sections (T085) */}
      <ContinueRow />
      {/* T107: "اقترح لي سهرة"; the sheet asks the backend only when opened */}
      {home.data.suggestEnabled && <SuggestButton />}
      {/* T105: the most watched today, from its own route; nothing under the minimum */}
      <TrendingRow />
      {rows.length === 0 ? (
        <EmptyState title="لا توجد أعمال بعد">الأقسام تظهر هنا حين يضيفها المشرف. عد بعد قليل.</EmptyState>
      ) : (
        rows.map((r, i) => <PosterRow key={r.section.id} title={r.section.name} items={r.items} moreTo={`/section/${r.section.id}`} eager={i === 0} />)
      )}
    </div>
  );
}

/** T113: one chip per tab (from the home page's own answer: still one request), then "كل الأقسام". */
export function TabsStrip({ tabs }: { tabs: BrowseTab[] }) {
  if (!tabs.length) return null;
  const chip = 'flex shrink-0 items-center gap-2 rounded-full border border-line bg-surface px-4 py-2 text-sm font-medium hover:border-accent';
  return (
    <nav aria-label="تصفح الأقسام" className="no-scrollbar -mx-4 overflow-x-auto px-4">
      <ul className="flex gap-2">
        {tabs.map((t) => (
          <li key={t.id}>
            <Link to={tabLink(t)} className={chip}>
              {t.icon && <SectionIcon icon={t.icon} className="size-4 text-accent" />}
              {t.name}
            </Link>
          </li>
        ))}
        <li>
          <Link to="/browse" className={`${chip} text-muted`}>
            كل الأقسام
          </Link>
        </li>
      </ul>
    </nav>
  );
}
