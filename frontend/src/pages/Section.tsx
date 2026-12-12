// T049 — A section page (contract 3.4, FR-004): every title of one section, 40 at a time, loaded
// as the subscriber scrolls (the next page is asked for before the bottom is reached), sorted by
// newest, name, year or rating. The sort is in the address (?sort=name), so the back button and a
// shared link keep it; pages already loaded stay in memory, so coming back from a title page
// returns to the same place.
// T119: above the titles, the section's genres as a row of chips and its years in a list (a decade
// or one year), each counted within the other choice; both in the address (?genre=4&year=2015 or
// &decade=2010) with the sort. The third level of browsing (tab ‹ section ‹ genre).
// T139 (ق-15): a section the owner browses by folders has its folders as tiles above the works, and
// ?f= the folder open: the works under it, with the same sort and filters, and the way down to it.
import { keepPreviousData, useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import { useParams, useSearchParams } from 'react-router';
import { FolderTiles } from '../components/FolderTiles';
import { EmptyState, ErrorState, POSTER_GRID, POSTER_GRID_SIZES, PosterGridSkeleton, Skeleton } from '../app/states';
import { TitleCardView } from '../components/TitleCardView';
import { ApiError, api } from '../lib/api';
import { counted, TITLES } from '../lib/format';
import type { SectionChoice, SectionFilters, SectionFolders, SectionPage, SectionSort } from '../lib/types';
import { PlayIcon } from '../app/icons';
import { cardToItem, sectionLoader, useAudio } from '../player/AudioPlayer';
import { Crumbs } from './Tab';

export const SORTS: { value: SectionSort; label: string }[] = [
  { value: 'added', label: 'الأحدث' },
  { value: 'name', label: 'الاسم' },
  { value: 'year', label: 'السنة' },
  { value: 'rating', label: 'التقييم' },
];
const isSort = (v: string | null): v is SectionSort => SORTS.some((s) => s.value === v);
export const PAGE_SIZE = 40;

export function sectionQuery(id: string, sort: SectionSort, choice: SectionChoice = {}) {
  return {
    queryKey: ['section', id, sort, choice] as const,
    initialPageParam: 0,
    queryFn: ({ pageParam, signal }: { pageParam: number; signal: AbortSignal }) =>
      api.get<SectionPage>(`/api/sections/${encodeURIComponent(id)}/items`, { signal, query: { sort, ...choice, offset: pageParam, limit: PAGE_SIZE } }),
    getNextPageParam: (last: SectionPage) => last.nextOffset ?? undefined,
  };
}

const whole = (v: string | null, min: number, max: number): number | undefined => {
  if (!v || !/^\d{1,9}$/.test(v)) return undefined;
  const n = Number(v);
  return n >= min && n <= max ? n : undefined;
};
/** The choice in the address: ?genre=, and ?year= (one year) or ?decade= (its first year); ?f= the folder (T139). Anything odd is left out. */
export function choiceOf(params: URLSearchParams): SectionChoice {
  const out: SectionChoice = {};
  const f = whole(params.get('f'), 1, 1e12);
  if (f !== undefined) out.f = f;
  const genre = whole(params.get('genre'), 1, 1e9);
  if (genre !== undefined) out.genre = genre;
  const year = whole(params.get('year'), 1880, 2100);
  const decade = whole(params.get('decade'), 1880, 2100);
  if (year !== undefined) Object.assign(out, { yearFrom: year, yearTo: year });
  else if (decade !== undefined && decade % 10 === 0) Object.assign(out, { yearFrom: decade, yearTo: decade + 9 });
  return out;
}
/**
 * The years by decade, the newest first, each decade with its count.
 * ق-08: a series counts under each of its years, so the sum of a decade's years may be more than
 * its titles: the count the server made (each title once) is the one shown when it is there.
 */
export function decades(years: SectionFilters['years'], counted: NonNullable<SectionFilters['decades']> = []): { from: number; count: number; years: SectionFilters['years'] }[] {
  const out: { from: number; count: number; years: SectionFilters['years'] }[] = [];
  for (const y of [...years].sort((a, b) => b.year - a.year)) {
    const from = Math.floor(y.year / 10) * 10;
    let d = out.find((x) => x.from === from);
    if (!d) out.push((d = { from, count: 0, years: [] }));
    d.count += y.count;
    d.years.push(y);
  }
  for (const d of out) d.count = counted.find((c) => c.from === d.from)?.count ?? d.count;
  return out;
}

export default function Section() {
  const { id = '' } = useParams();
  const [params, setParams] = useSearchParams();
  const raw = params.get('sort');
  const sort: SectionSort = isSort(raw) ? raw : 'added';
  const choice = choiceOf(params);
  // a genre or a year chosen (the folder is not a filter)
  const chosen = choice.genre !== undefined || choice.yearFrom !== undefined;
  const valid = /^\d{1,9}$/.test(id);
  // T139 (ق-15): the folders of the level open; nothing more for a section not browsed by folders
  const folders = useQuery({
    queryKey: ['section-folders', id, choice.f ?? null] as const,
    queryFn: ({ signal }) => api.get<SectionFolders>(`/api/sections/${encodeURIComponent(id)}/folders`, { signal, query: choice.f ? { f: choice.f } : {} }),
    enabled: valid,
    staleTime: 60_000,
  });
  const fd = folders.data;
  // ق-15.9: a folder no longer there, the section's own top, or a section not browsed: the address follows what is open
  useEffect(() => {
    if (!fd || choice.f === undefined) return;
    const open = fd.browse ? (fd.folder?.id ?? null) : null;
    if (open === choice.f) return;
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (open === null) n.delete('f');
      else n.set('f', String(open));
      return n;
    }, { replace: true });
  }, [fd, choice.f, setParams]);
  /** The address of a folder (null: the section's top), with the sort and the filters kept (ق-15.9). */
  const folderTo = (f: number | null) => {
    const n = new URLSearchParams(params);
    if (f === null) n.delete('f');
    else n.set('f', String(f));
    const qs = n.toString();
    return `/section/${id}${qs ? `?${qs}` : ''}`;
  };
  const q = useInfiniteQuery({ ...sectionQuery(id, sort, choice), enabled: valid });
  const filters = useQuery({
    queryKey: ['section-filters', id, choice] as const,
    queryFn: ({ signal }) => api.get<SectionFilters>(`/api/sections/${encodeURIComponent(id)}/filters`, { signal, query: { ...choice } }),
    enabled: valid,
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });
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

  /** Changes some parameters of the address, keeps the others, and goes back to the top. */
  const change = (set: Record<string, string | null>) => {
    setParams((p) => {
      const n = new URLSearchParams(p);
      for (const [k, v] of Object.entries(set)) {
        if (v === null) n.delete(k);
        else n.set(k, v);
      }
      return n;
    }, { replace: true });
    window.scrollTo({ top: 0 });
  };
  const chooseYear = (v: string) => change(v.startsWith('d') ? { decade: v.slice(1), year: null } : v ? { year: v, decade: null } : { year: null, decade: null });

  const chooseSort = (s: SectionSort) => {
    setParams((p) => {
      const n = new URLSearchParams(p);
      if (s === 'added') n.delete('sort');
      else n.set('sort', s);
      return n;
    }, { replace: true });
    window.scrollTo({ top: 0 });
  };

  if (!valid || (q.isError && q.error instanceof ApiError && q.error.code === 'NOT_FOUND')) {
    return <EmptyState title="القسم غير موجود">ربما أخفاه المشرف. ارجع إلى الرئيسية لتصفح الأقسام الأخرى.</EmptyState>;
  }

  const first = q.data?.pages[0];
  const items = q.data?.pages.flatMap((p) => p.items) ?? [];
  const tab = first?.section.tab ?? null;
  const open = fd?.browse ? fd.folder : null;
  const clearFilters = () => change({ genre: null, year: null, decade: null });
  return (
    <div className="space-y-5">
      {/* T113: the way back up: الأقسام ‹ the tab ‹ this section */}
      {/* a tab of one section opens the section itself: no step for it */}
      {/* T139 (ق-15.6): in a folder, the section and the folders above it, each a step back up */}
      {first && (
        <Crumbs
          items={[
            { to: '/browse', label: 'الأقسام' },
            ...(tab && tab.sectionCount > 1 ? [{ to: `/tab/${tab.id}`, label: tab.name }] : []),
            ...(open ? [{ to: folderTo(null), label: first.section.name }, ...(fd?.crumbs ?? []).map((c) => ({ to: folderTo(c.id), label: c.name }))] : []),
            { label: open ? open.name : first.section.name },
          ]}
        />
      )}
      <header className="flex flex-wrap items-end gap-x-3 gap-y-1">
        {first ? <h1 className="text-xl font-bold">{open ? <bdi>{open.name}</bdi> : first.section.name}</h1> : <Skeleton className="h-7 w-40" />}
        {first && <p className="text-sm text-muted">{counted(first.total, TITLES)}</p>}
        {first?.section.kind === 'audio' && items.length > 0 && audio && (
          <button
            type="button"
            // T057, FR-109: the whole section in the order shown, in the audio bar
            onClick={() => audio.play(items.map((c) => cardToItem(c, first.section.name)), 0, sectionLoader(id, sort, q.data?.pages[q.data.pages.length - 1]?.nextOffset ?? null, choice))}
            className="ms-auto inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2 font-bold text-accent-ink hover:brightness-110"
          >
            <PlayIcon className="size-4" />
            تشغيل الكل
          </button>
        )}
      </header>

      {fd?.browse && <FolderTiles key={open?.id ?? 'top'} tiles={fd.folders} linkTo={folderTo} />}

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

      {filters.data && <Filters data={filters.data} choice={choice} params={params} onGenre={(g) => change({ genre: g === null ? null : String(g) })} onYear={chooseYear} onClear={clearFilters} />}

      {q.isPending ? (
        <PosterGridSkeleton />
      ) : q.isError && !q.data ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : items.length === 0 ? (
        chosen && open ? (
          // ق-15.9 (the owner's note): the folder is not empty, the choice is
          <EmptyState title="لا أعمال في هذا المجلد بهذا الاختيار">
            <button type="button" onClick={clearFilters} className="mt-3 rounded-full bg-accent px-5 py-2 font-bold text-accent-ink hover:brightness-110">
              مسح الفلاتر
            </button>
          </EmptyState>
        ) : chosen ? (
          <EmptyState title="لا أعمال بهذا الاختيار">
            <button type="button" onClick={clearFilters} className="mt-2 font-medium text-accent hover:underline">
              أزل التصنيف والسنة
            </button>
          </EmptyState>
        ) : open ? (
          <EmptyState title="لا أعمال في هذا المجلد" />
        ) : (
          <EmptyState title="لا توجد أعمال في هذا القسم بعد" />
        )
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

/** T119: the genres as chips, the years in a list by decade; nothing for what the section has none of. */
function Filters({ data, choice, params, onGenre, onYear, onClear }: { data: SectionFilters; choice: SectionChoice; params: URLSearchParams; onGenre: (g: number | null) => void; onYear: (v: string) => void; onClear: () => void }) {
  const chip = (on: boolean) => `shrink-0 rounded-full px-3.5 py-1.5 text-sm transition-colors ${on ? 'bg-ink text-bg' : 'border border-line text-muted hover:text-ink'}`;
  const yearValue = params.get('year') && choice.yearFrom !== undefined && choice.yearFrom === choice.yearTo ? String(choice.yearFrom) : choice.yearFrom !== undefined ? `d${choice.yearFrom}` : '';
  const byDecade = decades(data.years, data.decades);
  if (!data.genres.length && !byDecade.length) return null;
  return (
    <div className="space-y-3">
      {data.genres.length > 0 && (
        <div role="group" aria-label="التصنيف" className="no-scrollbar -mx-4 flex gap-2 overflow-x-auto px-4">
          <button type="button" aria-pressed={choice.genre === undefined} onClick={() => onGenre(null)} className={chip(choice.genre === undefined)}>
            كل التصنيفات
          </button>
          {data.genres.map((g) => (
            <button key={g.id} type="button" aria-pressed={choice.genre === g.id} onClick={() => onGenre(choice.genre === g.id ? null : g.id)} className={chip(choice.genre === g.id)}>
              {g.label} <span className="text-xs opacity-70">{g.count}</span>
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3">
        {byDecade.length > 0 && (
          <select aria-label="السنة" value={yearValue} onChange={(e) => onYear(e.target.value)} className="h-9 rounded-full border border-line bg-surface px-3 text-sm text-ink focus:border-accent focus:outline-none">
            <option value="">كل السنوات</option>
            {byDecade.map((d) => (
              <optgroup key={d.from} label={`${d.from}–${d.from + 9}`}>
                <option value={`d${d.from}`}>{`كل ${d.from}–${d.from + 9} (${d.count})`}</option>
                {d.years.map((y) => (
                  <option key={y.year} value={String(y.year)}>{`${y.year} (${y.count})`}</option>
                ))}
              </optgroup>
            ))}
          </select>
        )}
        {(choice.genre !== undefined || choice.yearFrom !== undefined) && (
          <button type="button" onClick={onClear} className="text-sm font-medium text-accent hover:underline">
            أزل التصنيف والسنة
          </button>
        )}
      </div>
    </div>
  );
}
