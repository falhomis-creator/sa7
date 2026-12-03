// T107 — "اقترح لي سهرة" (FR-901, FR-902; contract 3.12). A button on the home page opens a sheet
// that offers one work at a time, with the way to it and "another".
//
// The choice (the owner's change of 2026-12-04): "anything", lit when the sheet opens, or any
// number of genres and of sections together. A chip is lit and put out by a press; the first one
// lit puts "anything" out, and putting the last one out, or pressing "anything", lights it again.
// The backend takes a work with ANY of the genres, in ANY of the sections (both lists: one of
// each). The suggestion follows the choice: every change asks at once, and the work stays in a
// panel at the bottom of the sheet while the chips scroll above it.
//
// The phone keeps what it was offered (device: suggested, 50) and sends it, so the same work does
// not come back soon; the backend starts again when nothing of the choice is left. An answer that
// did not arrive before the choice changed is dropped and not kept as offered. A work from the
// owner's picks says why (his line), one from the most watched says so; a rated one shows its
// rating with the year.
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { CloseIcon } from '../app/icons';
import { addSuggested, suggestedIds } from '../device/store';
import { api } from '../lib/api';
import { counted, TITLES } from '../lib/format';
import type { SuggestItem, SuggestOptions, SuggestResponse } from '../lib/types';
import { Poster } from './Poster';
import { metaText } from './TitleCardView';

export const SUGGEST_TITLE = 'اقترح لي سهرة';
/** The ids chosen in each group, in rising order; both empty: anything. */
export interface Choice {
  genres: number[];
  sections: number[];
}
export const ANYTHING: Choice = { genres: [], sections: [] };
export const isAnything = (c: Choice): boolean => c.genres.length === 0 && c.sections.length === 0;

/** The list with the id put in, or taken out if it was there; always in rising order. */
export function toggled(list: number[], id: number): number[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id].sort((x, y) => x - y);
}

/** The query of /api/suggest for a choice and what this phone was offered. */
export function suggestPath(choice: Choice, exclude: string[]): string {
  const q = new URLSearchParams();
  if (choice.genres.length) q.set('genres', choice.genres.join(','));
  if (choice.sections.length) q.set('sections', choice.sections.join(','));
  if (exclude.length) q.set('exclude', exclude.join(','));
  const s = q.toString();
  return s ? `/api/suggest?${s}` : '/api/suggest';
}

/** The line under the work: why it was offered, when it was not only its rating. */
export function becauseText(item: SuggestItem): string | null {
  if (item.because === 'pick') return item.note ?? 'من مختارات الإدارة';
  if (item.because === 'trending') return 'من الأكثر مشاهدة في الشبكة اليوم';
  return null;
}

export function SuggestButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className="w-full rounded-card border border-accent/40 bg-accent/10 px-4 py-3 text-start font-bold text-accent hover:bg-accent/15">
        {SUGGEST_TITLE}
        <span className="block text-sm font-normal text-muted">محتار ماذا تشاهد؟ اختر نوعاً ونقترح عليك.</span>
      </button>
      {open && <SuggestSheet onClose={() => setOpen(false)} />}
    </>
  );
}

const chip = (on: boolean) => `shrink-0 rounded-full border px-3 py-1.5 text-sm ${on ? 'border-accent bg-accent font-medium text-accent-ink' : 'border-line bg-surface-2 hover:border-accent'}`;

/** One group of chips under its small heading; each is lit or put out by a press. */
function Chips({ title, items, chosen, onToggle }: { title: string; items: { id: number; label: string }[]; chosen: number[]; onToggle: (id: number) => void }) {
  return (
    <div className="space-y-2">
      <h3 className="text-xs font-bold tracking-wide text-muted">{title}</h3>
      <div className="flex flex-wrap gap-2" role="group" aria-label={title}>
        {items.map((x) => {
          const on = chosen.includes(x.id);
          return (
            <button key={x.id} type="button" className={chip(on)} aria-pressed={on} onClick={() => onToggle(x.id)}>
              {x.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function SuggestSheet({ onClose }: { onClose: () => void }) {
  const sheet = useRef<HTMLDivElement>(null);
  const [choice, setChoice] = useState<Choice>(ANYTHING);
  // one more at every "another": a new request for the same choice
  const [turn, setTurn] = useState(0);
  useEffect(() => sheet.current?.focus(), []);
  const options = useQuery({ queryKey: ['suggest', 'options'], queryFn: ({ signal }) => api.get<SuggestOptions>('/api/suggest/options', { signal }), staleTime: 0 });
  const o = options.data;
  const offer = useQuery({
    queryKey: ['suggest', 'offer', choice.genres.join(','), choice.sections.join(','), turn],
    queryFn: async ({ signal }) => {
      // the signal: a choice changed before the answer came drops the request, and nothing is kept
      const r = await api.get<SuggestResponse>(suggestPath(choice, suggestedIds()), { signal });
      if (r.item) addSuggested(r.item.id);
      return r;
    },
    enabled: o !== undefined && o.total > 0,
    // asked once and never again by itself: every answer is a different work
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
    refetchOnReconnect: false,
    // while the next one comes, the last stays (dimmed): the sheet does not jump
    placeholderData: keepPreviousData,
  });
  const any = isAnything(choice);
  const item = offer.data?.item ?? null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center" onClick={onClose}>
      <div
        ref={sheet}
        role="dialog"
        aria-modal="true"
        aria-label={SUGGEST_TITLE}
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
        className="flex max-h-[90dvh] w-full max-w-md flex-col gap-4 rounded-t-2xl bg-surface p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] outline-none sm:rounded-2xl"
      >
        <div className="flex shrink-0 items-center justify-between gap-3">
          <h2 className="text-lg font-bold">{SUGGEST_TITLE}</h2>
          <button type="button" onClick={onClose} aria-label="إغلاق" className="rounded-full p-1.5 text-muted hover:bg-surface-2 hover:text-ink">
            <CloseIcon className="size-5" />
          </button>
        </div>

        {options.isPending && <p className="text-muted">لحظة…</p>}
        {options.isError && (
          <p role="alert" className="text-danger">
            تعذّر تحميل الاختيارات.{' '}
            <button type="button" className="underline underline-offset-4" onClick={() => void options.refetch()}>
              حاول مرة أخرى
            </button>
          </p>
        )}
        {o && o.total === 0 && <p className="text-muted">لا اقتراحات الآن. عد لاحقاً.</p>}
        {o && o.total > 0 && (
          <>
            {/* the choices scroll; the work under them stays where it is */}
            <div className="-mx-1 min-h-0 flex-1 space-y-4 overflow-y-auto px-1" data-testid="suggest-choices">
              <div className="space-y-2">
                <p className="text-sm text-muted">ماذا تحب أن تشاهد؟ اختر واحداً أو أكثر.</p>
                <button type="button" className={chip(any)} aria-pressed={any} onClick={() => setChoice(ANYTHING)}>
                  أي شيء
                </button>
              </div>
              {o.genres.length > 0 && <Chips title="التصنيفات" items={o.genres} chosen={choice.genres} onToggle={(id) => setChoice({ ...choice, genres: toggled(choice.genres, id) })} />}
              {o.genres.length > 0 && o.sections.length > 0 && <hr className="border-line" />}
              {o.sections.length > 0 && (
                <Chips title="الأقسام" items={o.sections.map((x) => ({ id: x.id, label: x.name }))} chosen={choice.sections} onToggle={(id) => setChoice({ ...choice, sections: toggled(choice.sections, id) })} />
              )}
            </div>

            {/* as tall with a line of text as with a work: the chips do not move under the finger */}
            <div aria-live="polite" aria-busy={offer.isFetching} className="min-h-[13.75rem] shrink-0 border-t border-line pt-4">
              {offer.isPending && <p className="text-muted">نختار لك…</p>}
              {offer.isError && (
                <p role="alert" className="text-danger">
                  تعذّر الاقتراح، حاول مرة أخرى.
                </p>
              )}
              {offer.isSuccess && !item && <p className={offer.isPlaceholderData ? 'text-faint' : 'text-muted'}>لا شيء في هذا الاختيار الآن، جرّب غيره.</p>}
              {offer.isSuccess && item && (
                <div className={offer.isPlaceholderData ? 'opacity-40' : undefined} data-testid="suggest-offer">
                  <Offer item={item} poolSize={offer.data.poolSize} />
                </div>
              )}
              {(offer.isError || item) && (
                <button
                  type="button"
                  disabled={offer.isFetching}
                  onClick={() => (offer.isError ? void offer.refetch() : setTurn(turn + 1))}
                  className="mt-3 w-full rounded-full bg-surface-2 py-2.5 font-medium hover:bg-line disabled:opacity-50"
                >
                  {offer.isError ? 'حاول مرة أخرى' : 'اقتراح آخر'}
                </button>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// the sheet lives on the home page: going to the title closes it with the page
function Offer({ item, poolSize }: { item: SuggestItem; poolSize: number }) {
  const why = becauseText(item);
  const meta = metaText(item);
  return (
    <div className="flex gap-4">
      <div className="aspect-[2/3] w-24 shrink-0 overflow-hidden rounded-card bg-surface-2 ring-1 ring-line">
        <Poster id={item.id} tag={item.posterTag} name={item.name} sizes="96px" eager />
      </div>
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="text-lg font-bold leading-snug [overflow-wrap:anywhere]">{item.name}</p>
        {meta && <p className="text-sm text-muted">{meta}</p>}
        {why && <p className="text-sm text-accent">{why}</p>}
        {poolSize > 1 && <p className="text-xs text-faint">في هذا الاختيار {counted(poolSize, TITLES)}</p>}
        <Link to={`/title/${item.id}`} className="inline-block rounded-full bg-accent px-5 py-2 text-sm font-bold text-accent-ink">
          اذهب إلى العمل
        </Link>
      </div>
    </div>
  );
}
