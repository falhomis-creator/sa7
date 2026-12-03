// T105 — "الأكثر مشاهدة في الشبكة اليوم" on the home page (FR-801, FR-802; contract 3.12). The row
// asks its own route: the home page's answer is kept by its ETag, which does not move with what
// people watch (as the matches card, x8). The backend answers an empty list under the minimum,
// and then there is no row; a slow or failed answer is no row either, never a message. The works
// come in order, the most watched first, each with its place; how many watched is not shown.
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import type { TrendingResponse } from '../lib/types';
import { PosterRow } from './PosterRow';

export const TRENDING_KEY = ['trending'] as const;
export const TRENDING_TITLE = 'الأكثر مشاهدة في الشبكة اليوم';

export function TrendingRow() {
  const q = useQuery({
    queryKey: TRENDING_KEY,
    queryFn: ({ signal }) => api.get<TrendingResponse>('/api/trending', { signal }),
    // fresh for a minute like the rest of the app (lib/queryClient.ts): nothing asks again within it. After
    // it, coming back to the tab asks, which the app's other queries do not do: this row moves with the day
    refetchOnWindowFocus: true,
  });
  // PosterRow shows nothing for an empty list: under the minimum, while asking, and after a failure
  return <PosterRow title={TRENDING_TITLE} items={q.data?.items ?? []} moreTo={null} ranked />;
}
