// T113 — A tab (the second level of browsing): its sections in the owner's order, each with its
// icon and how many titles it holds. "الأقسام" above it leads back to every tab.
import { Link, useParams } from 'react-router';
import { EmptyState, ErrorState, Skeleton } from '../app/states';
import { sectionsOf, useSections } from '../lib/browse';
import { SectionIcon } from '../lib/sectionIcons';
import { SectionTiles, TilesSkeleton } from './Browse';

export function Crumbs({ items }: { items: { to?: string; label: string }[] }) {
  return (
    <nav aria-label="مكانك في الأقسام" className="text-sm text-muted">
      <ol className="flex flex-wrap items-center gap-1.5">
        {items.map((c, i) => (
          <li key={`${i}-${c.label}`} className="flex items-center gap-1.5">
            {i > 0 && <span aria-hidden="true">‹</span>}
            {c.to ? (
              <Link to={c.to} className="hover:text-accent hover:underline">
                {c.label}
              </Link>
            ) : (
              <span aria-current="page">{c.label}</span>
            )}
          </li>
        ))}
      </ol>
    </nav>
  );
}

export default function Tab() {
  const { id = '' } = useParams();
  const q = useSections();
  const tab = q.data?.tabs.find((t) => String(t.id) === id);
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  if (q.data && !tab) return <EmptyState title="التبويب غير موجود">ربما أخفاه المشرف أو أفرغه. <Link to="/browse" className="text-accent underline underline-offset-4">كل الأقسام</Link></EmptyState>;
  return (
    <div className="space-y-5">
      <Crumbs items={[{ to: '/browse', label: 'الأقسام' }, { label: tab?.name ?? '…' }]} />
      <header className="flex items-center gap-3">
        {tab?.icon && <SectionIcon icon={tab.icon} className="size-7 text-accent" />}
        {tab ? <h1 className="text-xl font-bold">{tab.name}</h1> : <Skeleton className="h-7 w-40" />}
      </header>
      {q.data && tab ? <SectionTiles sections={sectionsOf(q.data, tab)} label={`أقسام ${tab.name}`} /> : <TilesSkeleton />}
    </div>
  );
}
