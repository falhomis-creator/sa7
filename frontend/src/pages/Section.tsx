// T049 — A section page (contract 3.4, FR-004): every title of one section, 40 at a time, loaded
// as the subscriber scrolls (the next page is asked for before the bottom is reached), sorted by
// newest, name, year or rating. The sort is in the address (?sort=name), so the back button and a
// shared link keep it; pages already loaded stay in memory, so coming back from a title page
// returns to the same place.
import { useInfiniteQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { EmptyState, ErrorState, POSTER_GRID, POSTER_GRID_SIZES, PosterGridSkeleton, Skeleton } from '../app/states';
import { TitleCardView } from '../components/TitleCardView';
import { ApiError, api } from '../lib/api';
import { counted, TITLES } from '../lib/format';
import type { SectionPage, SectionSort } from '../lib/types';
import { PlayIcon } from '../app/icons';
import { cardToItem, sectionLoader, useAudio } from '../player/AudioPlayer';
import { Crumbs } from './Tab';

export const SORTS: { value: SectionSort; label: string }[] = [
  { value: 'added', label: 'الأحدث' },
  { value: 'name', label: 'الاسم' },
  { value: 'year', label: 'سنة الإنتاج' },
  { value: 'rating', label: 'التقييم' },
];
const isSort = (v: string | null): v is SectionSort => SORTS.some((s) => s.value === v);
export const PAGE_SIZE = 40;

export function sectionQuery(id: string, sort: SectionSort) {
  return {
    queryKey: ['section', id, sort] as const,
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }: { pageParam: number; signal: AbortSignal }) =>
      api.get<SectionPage>(`/api/sections/${encodeURIComponent(id)}/items`, { signal, query: { sort, offset: pageParam, limit: PAGE_SIZE } }),
    getNextPageParam: (last: SectionPage) => last.nextOffset ?? undefined,
  };
}

export default function Section() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const raw = params.get('sort');
  const sort: SectionSort = isSort(raw) ? raw : 'added';
  const q = useInfiniteQuery({ ...sectionQuery(id, sort), enabled: /^\d{1,9}$/.test(id) });
  const audio = useAudio();

  const sentinel = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage, isFetchNextPageError } = q;
  useEffect(() => {
    const el = sentinel.current;
    if (!el || !hasNextPage || isFetchNextPageError || typeof IntersectionObserver === 'undefined') return;
    // Ask for the next page when the subscriber is still about two screens above the end.
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting) && !isFetchingNextPage) void fetchNextPage();
    }, { rootMargin: '0px 0px 1200px 0px' });
    io.observe(el);
    return () => io.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage, isFetchNextPageError]);

  const chooseSort = (s: SectionSort) => {
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (s === 'added') n.delete('sort');
      else n.set('sort', s);
      return n;
    }, { replace: true });
    window.scrollTo({ top: 0 });
  };

  if (!/^\d{1,9}$/.test(id) || (q.isError && q.error instanceof ApiError && q.error.code === 'NOT_FOUND')) {
    return <EmptyState title="القسم غير موجود">ربما أخفاه المشرف. ارجع إلى الرئيسية لتصفح الأقسام الأخرى.</EmptyState>;
  }

  const first = q.data?.pages[0];
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const tab = first?.section.tab ?? null;
  return (
    <div className="space-y-5">
      {/* T113: the way back up: الأقسام ‹ the tab ‹ this section */}
      {/* a tab of one section opens the section itself: no step for it */}
      {first && <Crumbs items={[{ to: '/browse', label: 'الأقسام' }, ...(tab && tab.sectionCount > 1 ? [{ to: `/tab/${tab.id}`, label: tab.name }] : []), { label: first.section.name }]} />}
      <header className="flex flex-wrap items-end gap-x-3 gap-y-1">
        {first ? <h1 className="text-xl font-bold">{first.section.name}</h1> : <Skeleton className="h-7 w-40" />}
        {first && <p className="text-sm text-muted">{counted(first.total, TITLES)}</p>}
        {first?.section.kind === 'audio' && items.length > 0 && audio && (
          <button
            type="button"
            // T057, FR-109: the whole section in the order shown, in the audio bar
            onClick={() => audio.play(items.map((c) => cardToItem(c, first.section.name)), 0, sectionLoader(id, sort, q.data?.pages[q.data.pages.length - 1]?.nextOffset ?? null))}
            className="ms-auto inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2 font-bold text-accent-ink hover:brightness-110"
          >
            <PlayIcon className="size-4" />
            تشغيل الكل
          </button>
        )}
      </header>

      <div role="group" aria-label="ترتيب الأعمال" className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4">
        {SORTS.map((s) => (
          <button
            key={s.value}
            type="button"
            aria-pressed={sort === s.value}
            onClick={() => chooseSort(s.value)}
            className={`shrink-0 rounded-full px-4 py-1.5 text-sm font-medium transition-colors ${
              sort === s.value ? 'bg-accent text-accent-ink' : 'bg-surface-2 text-muted hover:text-ink'
            }`}
          >
            {s.label}
          </button>
        ))}
      </div>

      {q.isPending ? (
        <PosterGridSkeleton />
      ) : q.isError && !q.data ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : items.length === 0 ? (
        <EmptyState title="لا توجد أعمال في هذا القسم بعد" />
      ) : (
        <>
          <ul className={POSTER_GRID}>
            {items.map((t, i) => (
              <li key={t.id}>
                <TitleCardView title={t} className="w-full" sizes={POSTER_GRID_SIZES} eager={i < 6} />
              </li>
            ))}
          </ul>
          <div ref={sentinel} aria-hidden="true" />
          {isFetchingNextPage && <PosterGridSkeleton count={6} />}
          {isFetchNextPageError && <ErrorState error={q.error} onRetry={() => void fetchNextPage()} />}
          {hasNextPage && !isFetchingNextPage && !isFetchNextPageError && (
            <div className="flex justify-center">
              <button type="button" onClick={() => void fetchNextPage()} className="rounded-full bg-surface-2 px-6 py-2.5 font-medium hover:bg-line">
                عرض المزيد
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
