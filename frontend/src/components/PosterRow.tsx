// T047 — A horizontal row of posters with its heading (home page rows, contract 3.2). Swiped with a
// finger on phones (the strip snaps card by card, right to left as the page reads); on a computer,
// two buttons scroll it a screen at a time. "عرض الكل" opens the section page.

import { useId, useRef } from 'react';
import { Link } from 'react-router';
import type { TitleCard } from '../lib/types';
import { TitleCardView } from './TitleCardView';

export function PosterRow({
  title,
  items,
  moreTo,
  eager = false,
  ranked = false,
}: {
  title: string;
  items: TitleCard[];
  /** The section page; no link when null. */
  moreTo: string | null;
  /** The first row on the page: its first posters load at once. */
  eager?: boolean;
  /** The order means something (T105, the most watched): each card shows its place. */
  ranked?: boolean;
}) {
  const strip = useRef<HTMLUListElement>(null);
  const headingId = useId();
  // In RTL, scrolling "forward" (towards the end of the list) moves left: negative scrollLeft.
  const scrollBy = (dir: 1 | -1) => {
    const el = strip.current;
    if (el) el.scrollBy({ left: -dir * el.clientWidth * 0.85, behavior: 'smooth' });
  };
  if (items.length === 0) return null;
  return (
    <section aria-labelledby={headingId} className="group/row">
      <div className="mb-2.5 flex items-center gap-2">
        <h2 id={headingId} className="text-lg font-bold">
          {title}
        </h2>
        <div className="ms-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() => scrollBy(-1)}
            aria-label="السابق"
            className="hidden size-8 items-center justify-center rounded-full text-muted hover:bg-surface-2 hover:text-ink sm:flex"
          >
            <Chevron dir="start" />
          </button>
          <button
            type="button"
            onClick={() => scrollBy(1)}
            aria-label="التالي"
            className="hidden size-8 items-center justify-center rounded-full text-muted hover:bg-surface-2 hover:text-ink sm:flex"
          >
            <Chevron dir="end" />
          </button>
          {moreTo && (
            <Link to={moreTo} className="rounded-full px-3 py-1 text-sm font-medium text-accent hover:bg-surface-2">
              عرض الكل
            </Link>
          )}
        </div>
      </div>
      <ul
        ref={strip}
        className="no-scrollbar -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto overscroll-x-contain px-4 pb-1"
      >
        {items.map((t, i) => (
          <li key={t.id} className="snap-start">
            <TitleCardView title={t} eager={eager && i < 4} rank={ranked ? i + 1 : undefined} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** "start" points to where the row begins (right in Arabic), "end" to where it goes. */
function Chevron({ dir }: { dir: 'start' | 'end' }) {
  return (
    <svg viewBox="0 0 24 24" className="size-5 rtl:-scale-x-100" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" aria-hidden="true">
      {dir === 'start' ? <path d="m15 6-6 6 6 6" /> : <path d="m9 6 6 6-6 6" />}
    </svg>
  );
}
