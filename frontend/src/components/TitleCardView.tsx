// T047 — The poster card: one title in a row, a section page or search results (contract 2,
// TitleCard). The whole card is one link to the title page; under the poster, the name on up to two
// lines, then the year and either the rating or the number of seasons.

import { Link } from 'react-router';
import type { TitleCard } from '../lib/types';
import { BadgeChips, badgeText } from './BadgeChips';
import { Poster } from './Poster';

// Every number on the cards goes through these two, so the choice of digits is made in one place.
// Western digits (1963, 7.9), as on the quality badges (1080p) and the clock times of the contract.
const whole = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 1 });
export const num = (n: number): string => whole.format(n);
export const rating = (n: number): string => oneDecimal.format(n);

export function seasonsText(n: number): string {
  if (n === 1) return 'موسم واحد';
  if (n === 2) return 'موسمان';
  if (n >= 3 && n <= 10) return `${num(n)} مواسم`;
  return `${num(n)} موسماً`;
}

/** What the line under the name says: year · rating, or year · seasons for a series. */
export function metaText(t: TitleCard): string {
  const parts: string[] = [];
  if (t.year !== null) parts.push(num(t.year));
  if (t.kind === 'series' && t.seasonCount) parts.push(seasonsText(t.seasonCount));
  else if (t.rating !== null && t.rating > 0) parts.push(`★ ${rating(t.rating)}`);
  return parts.join(' · ');
}

export function TitleCardView({
  title,
  className = 'w-28 sm:w-36',
  sizes,
  eager = false,
}: {
  title: TitleCard;
  /** Width classes: fixed in a row, fluid in a grid. */
  className?: string;
  sizes?: string;
  eager?: boolean;
}) {
  const meta = metaText(title);
  const label = [title.name, meta, ...badgeText(title.badges)].filter(Boolean).join('، ');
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
      <p className="mt-1.5 line-clamp-2 text-sm font-medium leading-snug">{title.name}</p>
      {meta && <p className="text-xs text-muted">{meta}</p>}
    </Link>
  );
}
