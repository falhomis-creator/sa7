// T051 — Search page (contract 3.8, FR-003, SC-010): results follow typing. The box (T028) puts
// what is typed in the address after a short pause (?q=...), so the back button and a shared link
// keep the search; this page asks GET /api/search for it. The backend matches the ways Arabic is
// written (hamza, taa marbuta, alif maqsura, diacritics, tatweel) and ranks the exact name first.
//
//   - While the next answer is on its way the previous results stay on screen, faded, instead of
//     flashing to placeholders at every pause in typing; the request no longer wanted is cancelled.
//   - Up to 48 results (the contract allows 50; 48 fills 3, 4 and 6 columns). When there are more,
//     a line says so and asks for another word.
//   - Answers stay in memory for a minute, so coming back from a title, or deleting the last letter,
//     shows them at once.
//   - The box takes the focus only when nothing is typed: coming back to results, the phone
//     keyboard would cover them.
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { SearchBox } from '../app/SearchBox';
import { EmptyState, ErrorState, POSTER_GRID, POSTER_GRID_SIZES, PosterGridSkeleton } from '../app/states';
import { TitleCardView } from '../components/TitleCardView';
import { api } from '../lib/api';
import { counted, num, RESULTS } from '../lib/format';
import type { SearchResponse } from '../lib/types';

export const RESULT_LIMIT = 48;

/** The same words however they are spaced give the same search (and the same cached answer). */
export const searchKey = (q: string): string => q.trim().replace(/\s+/g, ' ');

export function searchQuery(q: string) {
  return {
    queryKey: ['search', q] as const,
    queryFn: ({ signal }: { signal: AbortSignal }) => api.get<SearchResponse>('/api/search', { signal, query: { q, limit: RESULT_LIMIT } }),
  };
}

export default function Search() {
  const [params] = useSearchParams();
  const q = searchKey(params.get('q') ?? '');
  const r = useQuery({ ...searchQuery(q), enabled: q !== '', placeholderData: keepPreviousData });

  return (
    <div className="space-y-5">
      <SearchBox autoFocus={!q} className="md:max-w-xl" />
      {!q ? (
        <EmptyState title="ابحث في الاستراحة">اكتب اسم فيلم أو مسلسل، بالعربية أو بالإنجليزية.</EmptyState>
      ) : r.isPending ? (
        <PosterGridSkeleton />
      ) : r.isError ? (
        <ErrorState error={r.error} onRetry={() => void r.refetch()} />
      ) : (
        <Results data={r.data} q={q} busy={r.isPlaceholderData} />
      )}
    </div>
  );
}

function Results({ data, q, busy }: { data: SearchResponse; q: string; busy: boolean }) {
  if (data.items.length === 0) {
    // the last search found nothing and the next is on its way: placeholders, not the old message
    if (busy) return <PosterGridSkeleton />;
    return (
      <EmptyState title={<>لا نتائج للبحث عن «<bdi>{q}</bdi>»</>}>
        <p>تأكد من الاسم، أو جرّب جزءاً من الاسم، أو اكتبه بالإنجليزية.</p>
        <p className="mt-3">
          لم تجده؟{' '}
          <Link to={`/request?q=${encodeURIComponent(q)}`} className="font-medium text-accent underline underline-offset-4">
            اطلبه منا
          </Link>
        </p>
      </EmptyState>
    );
  }
  return (
    <div aria-busy={busy} className={`space-y-4 transition-opacity ${busy ? 'opacity-50' : ''}`}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 text-sm text-muted">
        <p role="status">{counted(data.total, RESULTS)}</p>
        {data.total > data.items.length && <p>{`تظهر أول ${num(data.items.length)}. أضف كلمة لتضييق البحث.`}</p>}
      </div>
      <ul aria-label="نتائج البحث" className={POSTER_GRID}>
        {data.items.map((t, i) => (
          <li key={t.id}>
            <TitleCardView title={t} className="w-full" sizes={POSTER_GRID_SIZES} eager={i < 6} />
          </li>
        ))}
      </ul>
    </div>
  );
}
