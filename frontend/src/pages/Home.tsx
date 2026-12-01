// Home page. T045 (US1) fills it from GET /api/home. Until then it shows the shape of the page
// (skeleton rows) and whether the portal can reach its backend, which proves the API client.
import { useQuery } from '@tanstack/react-query';
import { api } from '../lib/api';
import type { Health } from '../lib/types';
import { ErrorState, PosterRowSkeleton, Spinner } from '../app/states';

const STATUS: Record<Health['status'], { text: string; dot: string }> = {
  ok: { text: 'الاستراحة تعمل', dot: 'bg-ok' },
  degraded: { text: 'التصفح يعمل، والتشغيل قد يتأخر', dot: 'bg-warn' },
  down: { text: 'الاستراحة متوقفة مؤقتاً', dot: 'bg-danger' },
};

export default function Home() {
  const health = useQuery({ queryKey: ['health'], queryFn: ({ signal }) => api.get<Health>('/api/health', { signal }) });
  return (
    <div className="space-y-8">
      <div className="rounded-card border border-line bg-surface p-4">
        {health.isPending && <Spinner label="جارٍ الاتصال بالاستراحة…" />}
        {health.isError && <ErrorState error={health.error} onRetry={() => void health.refetch()} />}
        {health.data && (
          <p className="flex items-center gap-2">
            <span className={`size-2.5 rounded-full ${STATUS[health.data.status].dot}`} aria-hidden="true" />
            {STATUS[health.data.status].text}
            <span className="ms-auto text-xs text-faint" dir="ltr">
              {health.data.build}
            </span>
          </p>
        )}
      </div>
      <PosterRowSkeleton />
      <PosterRowSkeleton />
      <PosterRowSkeleton />
    </div>
  );
}
