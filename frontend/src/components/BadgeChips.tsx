// T047 — The badges on a poster (FR-1001 to FR-1003, decided by the backend in catalog/badges.ts):
//   top start   «جديد»                       added in the last 14 days
//   top end     quality: 4K · 1080p · 720p   (SD is not shown: it says nothing worth the space)
//   bottom      «مترجم» or «مدبلج»
//   bottom end  a small VLC mark            the browser cannot play it; VLC opens it
// badgeText() gives the same facts in words, for screen readers and for the card's label.

import type { Badges } from '../lib/types';

const LANG = { subbed: 'مترجم', dubbed: 'مدبلج' } as const;

export function badgeText(b: Badges): string[] {
  const out: string[] = [];
  if (b.isNew) out.push('جديد');
  if (b.quality && b.quality !== 'SD') out.push(b.quality);
  if (b.lang) out.push(LANG[b.lang]);
  if (b.needsVlc) out.push('يعمل في VLC');
  return out;
}

const chip = 'rounded px-1.5 py-px text-[0.6875rem] font-bold leading-5 shadow-sm';

export function BadgeChips({ badges }: { badges: Badges }) {
  const showQuality = badges.quality !== null && badges.quality !== 'SD';
  return (
    <div className="pointer-events-none absolute inset-0" aria-hidden="true">
      {badges.isNew && <span className={`${chip} absolute start-1.5 top-1.5 bg-accent text-accent-ink`}>جديد</span>}
      {showQuality && (
        // dir on the text, not on the chip: on the chip it would turn "end" into the right side.
        <span className={`${chip} absolute end-1.5 top-1.5 bg-bg/80 text-ink ring-1 ring-ink/15`}>
          <span dir="ltr">{badges.quality}</span>
        </span>
      )}
      {badges.lang && <span className={`${chip} absolute bottom-1.5 start-1.5 bg-info/90 text-bg`}>{LANG[badges.lang]}</span>}
      {badges.needsVlc && (
        <span className="absolute bottom-1.5 end-1.5 flex size-6 items-center justify-center rounded-full bg-[#f47b20] shadow-sm" title="يعمل في VLC">
          <VlcCone className="size-4" />
        </span>
      )}
    </div>
  );
}

/** A traffic cone, the sign people know VLC by (drawn here, not VLC's own logo). */
export function VlcCone({ className = '' }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} aria-hidden="true" focusable="false">
      <path d="M10.2 3h3.6l1.1 4.2H9.1L10.2 3Z" fill="#fff" />
      <path d="M8.6 9.2h6.8l1.1 4.3H7.5l1.1-4.3Z" fill="#fff" />
      <path d="M7 15.5h10l1.2 4H5.8l1.2-4Z" fill="#fff" />
      <rect x="3.5" y="19.5" width="17" height="2" rx="1" fill="#fff" />
    </svg>
  );
}
