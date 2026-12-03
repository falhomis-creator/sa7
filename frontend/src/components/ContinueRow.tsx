// T085 — "أكمل المشاهدة" on the home page (FR-501, contract 3.2 and 3.6). The row is this phone's
// own: what it was watching is kept in its storage (device/store.ts), and only the cards of those
// works are asked from the portal, as it would ask for any card. A card opens the player at once,
// which goes on from the kept place. What is no longer in the catalogue leaves the phone quietly.
import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { Link } from 'react-router';
import { clearProgress, continueWatching, type Watching } from '../device/store';
import { useDevice } from '../device/useDevice';
import { api } from '../lib/api';
import { duration } from '../lib/format';
import type { TitleCard } from '../lib/types';
import { Poster } from './Poster';

/** The newest works shown; contract 3.6 answers up to 60 at once. */
export const CONTINUE_MAX = 20;

interface CardsAnswer {
  items: TitleCard[];
  missing: string[];
}

/** What is left of a film or an episode, as the card says it (never less than a minute: duration() rounds up). */
export const leftText = (w: Pick<Watching, 'pos' | 'dur'>): string => `باقٍ ${duration(w.dur - w.pos)}`;

export function ContinueRow() {
  const watching = useDevice(continueWatching).slice(0, CONTINUE_MAX);
  const ids = watching.map((w) => w.id).join(',');
  const q = useQuery({
    queryKey: ['titles', ids] as const,
    queryFn: ({ signal }: { signal: AbortSignal }) => api.get<CardsAnswer>(`/api/titles?ids=${ids}`, { signal }),
    enabled: ids !== '',
    // the row stays as it is while a new place is being written and the cards are asked again
    placeholderData: (before: CardsAnswer | undefined) => before,
  });
  const missing = q.data?.missing;
  useEffect(() => {
    for (const id of missing ?? []) clearProgress(id);
  }, [missing]);

  const cards = q.data
    ? watching.flatMap((w) => {
        const card = q.data.items.find((c) => c.id === w.t);
        return card ? [{ w, card }] : [];
      })
    : [];
  if (cards.length === 0) return null;
  return (
    <section aria-labelledby="continue-heading">
      <h2 id="continue-heading" className="mb-2.5 text-lg font-bold">
        أكمل المشاهدة
      </h2>
      <ul className="no-scrollbar -mx-4 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto overscroll-x-contain px-4 pb-1">
        {cards.map(({ w, card }, i) => {
          const left = leftText(w);
          const done = Math.round((w.pos / w.dur) * 100);
          return (
            <li key={w.id} className="snap-start">
              <Link to={`/watch/${w.id}`} aria-label={`أكمل ${card.name}، ${left}`} className="group block w-28 shrink-0 rounded-card outline-offset-4 sm:w-36" draggable={false}>
                <div className="relative aspect-[2/3] overflow-hidden rounded-card bg-surface-2 ring-1 ring-line transition-transform duration-150 group-hover:ring-accent/60 group-active:scale-[0.97]">
                  <Poster id={card.id} tag={card.posterTag} name={card.name} eager={i < 4} />
                  <div className="absolute inset-x-0 bottom-0 h-1 bg-black/60" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={done} aria-label="ما شوهد">
                    <div className="h-full bg-accent" style={{ width: `${done}%` }} />
                  </div>
                </div>
                <p className="mt-1.5 line-clamp-2 text-sm font-medium leading-snug">{card.name}</p>
                <p className="text-xs text-muted">{left}</p>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
