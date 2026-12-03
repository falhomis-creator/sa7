// T113 — "الأقسام" (owner's decision 2026-12-03): the first level of browsing. Every tab the owner
// made (/admin/sections), with its icon and how many sections and titles it holds; a tab opens its
// sections (/tab/<id>), a tab of one section opens that section. Active sections the owner put in
// no tab are listed under the tabs, so nothing in the library is out of reach.
import { Link } from 'react-router';
import { EmptyState, ErrorState, Skeleton } from '../app/states';
import { looseSections, sectionsOf, tabLink, titlesIn, useSections } from '../lib/browse';
import { counted, TITLES } from '../lib/format';
import { SectionIcon } from '../lib/sectionIcons';
import type { BrowseSection } from '../lib/types';

const SECTIONS = { one: 'قسم واحد', two: 'قسمان', few: 'أقسام', many: 'قسماً', unit: 'قسم', none: 'لا أقسام' };

export function Tile({ to, icon, name, note }: { to: string; icon: string | null; name: string; note: string }) {
  return (
    <Link to={to} className="flex h-full items-center gap-3 rounded-card border border-line bg-surface p-4 hover:border-accent">
      <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-accent/15 text-accent">
        {icon ? <SectionIcon icon={icon} className="size-6" /> : <span className="text-lg font-bold">{name.trim().charAt(0)}</span>}
      </span>
      <span className="min-w-0">
        <span className="block truncate font-bold">{name}</span>
        <span className="block text-sm text-muted">{note}</span>
      </span>
    </Link>
  );
}

export function SectionTiles({ sections, label }: { sections: BrowseSection[]; label: string }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label={label}>
      {sections.map((s) => (
        <li key={s.id}>
          <Tile to={`/section/${s.id}`} icon={s.icon} name={s.name} note={counted(s.itemCount, TITLES)} />
        </li>
      ))}
    </ul>
  );
}

export function TilesSkeleton() {
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-busy="true">
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={i} className="h-20" />
      ))}
    </div>
  );
}

export default function Browse() {
  const q = useSections();
  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">الأقسام</h1>
      {q.isPending ? (
        <TilesSkeleton />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : q.data.sections.length === 0 ? (
        <EmptyState title="لا توجد أقسام بعد">الأقسام تظهر هنا حين يضيفها المشرف.</EmptyState>
      ) : (
        <>
          {q.data.tabs.length > 0 && (
            <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3" aria-label="التبويبات">
              {q.data.tabs.map((t) => (
                <li key={t.id}>
                  <Tile to={tabLink(t)} icon={t.icon} name={t.name} note={`${counted(sectionsOf(q.data, t).length, SECTIONS)} · ${counted(titlesIn(q.data, t), TITLES)}`} />
                </li>
              ))}
            </ul>
          )}
          {looseSections(q.data).length > 0 && (
            <section className="space-y-3">
              {q.data.tabs.length > 0 && <h2 className="text-lg font-bold">أقسام أخرى</h2>}
              <SectionTiles sections={looseSections(q.data)} label="أقسام أخرى" />
            </section>
          )}
        </>
      )}
    </div>
  );
}
