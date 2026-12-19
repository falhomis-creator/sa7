// T141.3 — The ways to «كروتي» (FR-1621; decision ق-11.136): a winner finds his cards without
// looking for them. Until now the page was the third line of «المزيد» and nothing else.
//
//   MyCardsButton  in the top bar of every page, beside «سجل المشاهدة»: a ticket, with the number of
//                  this phone's cards on it when it has any
//   MyCardsStrip   on the home page, above the cards' offers, only for a phone that has cards:
//                  «لديك 3 كروت في «كروتي»» and «افتح كروتي»
//   MyCardsNote    the words beside «كروتي» in «المزيد», its first line: how many, or what the page is
//
// T141.6 (ق-11.143, ق-11.144; the owner 2026-12-20): the strip is for cards this phone has not looked
// at yet. It goes once «كروتي» is opened (the page marks its cards, MyCards.tsx) or its «×» is
// pressed, and comes back only with a card won after that. Its words keep the number of all the
// cards, the one on the ticket. The ticket and the line in «المزيد» stay as they were.
//
// All three read the look the congratulations panel already asks on every page (lib/myCards.ts):
// no request of their own. No answer, or no card: the button without a number, no strip.

import { Link, NavLink } from 'react-router';
import { CloseIcon, TicketIcon } from '../app/icons';
import { isCardSeen, markCardsSeen } from '../device/store';
import { useDevice } from '../device/useDevice';
import { counted } from '../lib/format';
import { CARDS, useMyCards } from '../lib/myCards';

export const MY_CARDS_NOTE = 'الكروت المجانية التي ربحتها';

/** How many cards this phone has in «كروتي» now; 0 while unknown. */
export function useMyCardsCount(): number {
  return useMyCards().data?.items.length ?? 0;
}

export function MyCardsButton() {
  const n = useMyCardsCount();
  return (
    <NavLink
      to="/my-cards"
      aria-label={n > 0 ? `كروتي: ${counted(n, CARDS)}` : 'كروتي'}
      title="كروتي"
      className={({ isActive }) => `relative grid size-10 place-items-center rounded-full ${isActive || n > 0 ? 'text-accent' : 'text-muted hover:text-ink'}`}
    >
      <TicketIcon className="size-6" />
      {n > 0 && (
        <span aria-hidden className="absolute end-0 top-0 grid min-w-5 place-items-center rounded-full bg-accent px-1 text-xs font-bold leading-5 text-accent-ink">
          {n > 9 ? '9+' : n}
        </span>
      )}
    </NavLink>
  );
}

export function MyCardsStrip() {
  const items = useMyCards().data?.items ?? [];
  const n = items.length;
  // read again when a card is marked (this tab's «×», or «كروتي» opened in another tab)
  const fresh = useDevice(() => items.some((c) => !isCardSeen(c.id)));
  if (!fresh) return null;
  return (
    <section aria-label="كروتي" className="flex items-center gap-2 rounded-card border border-accent/60 bg-accent/10 py-2 pe-1.5 ps-4">
      <TicketIcon className="size-6 shrink-0 text-accent" />
      <p className="min-w-0 flex-1 font-medium leading-snug">لديك {counted(n, CARDS)} في «كروتي»</p>
      <Link to="/my-cards" className="shrink-0 rounded-full bg-accent px-4 py-2 font-bold text-accent-ink">
        افتح كروتي
      </Link>
      <button type="button" onClick={() => markCardsSeen(items.map((c) => c.id))} aria-label="إخفاء شريط كروتي" title="إخفاء" className="grid size-10 shrink-0 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-ink">
        <CloseIcon className="size-5" />
      </button>
    </section>
  );
}

export function MyCardsNote() {
  const n = useMyCardsCount();
  return <>{n > 0 ? `لديك ${counted(n, CARDS)}` : MY_CARDS_NOTE}</>;
}
