// T028 — Loading, error and empty states, shared by every page.
import type { ReactNode } from 'react';
import { ApiError } from '../lib/api';
import { RetryIcon } from './icons';

/** Grey block that pulses while content loads. */
export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`animate-pulse rounded-card bg-surface-2 ${className}`} aria-hidden="true" />;
}

/** A row title and a strip of poster placeholders (2:3), as on the home page. */
export function PosterRowSkeleton({ count = 12 }: { count?: number }) {
  return (
    <section className="space-y-3" aria-hidden="true">
      <Skeleton className="h-5 w-32" />
      <div className="flex gap-3 overflow-hidden">
        {Array.from({ length: count }, (_, i) => (
          <Skeleton key={i} className="aspect-[2/3] w-28 shrink-0 sm:w-36" />
        ))}
      </div>
    </section>
  );
}

/** A grid of poster placeholders, as on a section page or search results. */
export function PosterGridSkeleton({ count = 12 }: { count?: number }) {
  return (
    <div className={POSTER_GRID} aria-hidden="true">
      {Array.from({ length: count }, (_, i) => (
        <div key={i} className="space-y-1.5">
          <Skeleton className="aspect-[2/3] w-full" />
          <Skeleton className="h-3.5 w-3/4" />
        </div>
      ))}
    </div>
  );
}

/** The grid used by section pages and search results: 3 posters across on a phone, up to 7 on a computer. */
export const POSTER_GRID = 'grid grid-cols-3 gap-x-3 gap-y-5 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6 xl:grid-cols-7';
/** The width of one grid cell, for the poster srcset. */
export const POSTER_GRID_SIZES = '(min-width: 1280px) 170px, (min-width: 1024px) 15vw, (min-width: 768px) 19vw, (min-width: 640px) 24vw, 31vw';

export function Spinner({ label = 'جارٍ التحميل…' }: { label?: string }) {
  return (
    <div role="status" className="flex items-center justify-center gap-3 py-10 text-muted">
      <span className="size-6 animate-spin rounded-full border-2 border-line border-t-accent" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const message = error instanceof ApiError ? error.message : 'حدث خطأ، حاول مرة أخرى.';
  return (
    <div role="alert" className="mx-auto flex max-w-sm flex-col items-center gap-4 py-12 text-center">
      <p className="text-muted">{message}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex items-center gap-2 rounded-full bg-surface-2 px-5 py-2.5 font-medium hover:bg-line"
        >
          <RetryIcon className="size-5" />
          حاول مرة أخرى
        </button>
      )}
    </div>
  );
}

export function EmptyState({ title, children }: { title: ReactNode; children?: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-sm flex-col items-center gap-2 py-12 text-center">
      <p className="text-lg font-medium">{title}</p>
      {children && <div className="text-muted">{children}</div>}
    </div>
  );
}
