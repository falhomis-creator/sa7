// T047 — The poster card: one title in a row, a section page or search results (contract 2,
// TitleCard). The whole card is one link to the title page; under the poster, the name on up to two
// lines, then the year (ق-08: "2024 – 2026" for a series with a later part) and either the rating or
// the number of seasons.

import { Link } from 'react-router';
import { counted, num, rating, SEASONS, yearSpan, yearsSpoken, yearsText, type YearSpan } from '../lib/format';
import type { TitleCard } from '../lib/types';
import { BadgeChips, badgeText } from './BadgeChips';
import { Poster } from './Poster';

export const seasonsText = (n: number): string => counted(n, SEASONS);

/** After the year: the number of seasons for a series, else the rating. */
function afterYear(t: TitleCard): string {
  if (t.kind === 'series' && t.seasonCount) return seasonsText(t.seasonCount);
  return t.rating !== null && t.rating > 0 ? `★ ${rating(t.rating)}` : '';
}

/**
 * What the line under the name says, as text: year · rating, or year · seasons for a series.
 * spoken: for a screen reader, the two years of a series as "من 2024 إلى 2026".
 */
export function metaText(t: TitleCard, spoken = false): string {
  const span = yearSpan(t);
  return [span ? (spoken ? yearsSpoken(span) : yearsText(span)) : '', afterYear(t)].filter(Boolean).join(' · ');
}

/** One year as it is; two years left to right inside the Arabic line, the year it began first. */
export function Years({ span }: { span: YearSpan }) {
  return span.to === null ? <>{yearsText(span)}</> : <span dir="ltr">{yearsText(span)}</span>;
}

/** The same line on the page. Nothing when there is nothing to say. */
export function MetaLine({ title, className }: { title: TitleCard; className: string }) {
  const span = yearSpan(title);
  const rest = afterYear(title);
  if (!span && !rest) return null;
  return (
    <p className={className}>
      {span && <Years span={span} />}
      {span && rest ? ' · ' : ''}
      {rest}
    </p>
  );
}

export function TitleCardView({
  title,
  className = 'w-28 sm:w-36',
  sizes,
  eager = false,
  rank,
}: {
  title: TitleCard;
  /** Width classes: fixed in a row, fluid in a grid. */
  className?: string;
  sizes?: string;
  eager?: boolean;
  /** The card's place in a row whose order means something (T105): shown before the name. */
  rank?: number;
}) {
  const label = [rank ? `رقم ${num(rank)}` : '', title.name, metaText(title, true), ...badgeText(title.badges)].filter(Boolean).join('، ');
  return (
    <Link
      to={`/title/${title.id}`}
      aria-label={label}
      className={`group block shrink-0 rounded-card outline-offset-4 ${className}`}
      draggable={false}
    >
      <div className="relative aspect-[2/3] overflow-hidden rounded-card bg-surface-2 ring-1 ring-line transition-transform duration-150 group-hover:ring-accent/60 group-active:scale-[0.97]">
        <Poster id={title.id} tag={title.posterTag} name={title.name} sizes={sizes} eager={eager} />
        <BadgeChips badges={title.badges} />
      </div>
      <p className="mt-1.5 line-clamp-2 text-sm font-medium leading-snug">
        {rank !== undefined && <span className="me-1.5 font-bold text-accent">{num(rank)}</span>}
        {title.name}
      </p>
      <MetaLine title={title} className="text-xs text-muted" />
    </Link>
  );
}
