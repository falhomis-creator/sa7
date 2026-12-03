// T107 — "اقترح لي سهرة" (FR-901, FR-902; contract 3.12). A button on the home page opens a sheet:
// the subscriber chooses "anything", a genre or a section, and gets one work with the way to it and
// "another". The phone keeps what it was offered (device: suggested, 50) and sends it, so the same
// work does not come back soon; the backend starts again when nothing of the choice is left. A
// work from the owner's picks says why (his line), one from the most watched says so; a rated one
// shows its rating with the year.
import { useMutation, useQuery } from '@tanstack/react-query';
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
export type Choice = { kind: 'any' } | { kind: 'genre'; id: number; label: string } | { kind: 'section'; id: number; label: string };

/** The query of /api/suggest for a choice and what this phone was offered. */
export function suggestPath(choice: Choice, exclude: string[]): string {
  const q = new URLSearchParams();
  if (choice.kind === 'genre') q.set('genre', String(choice.id));
  if (choice.kind === 'section') q.set('section', String(choice.id));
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

const chip = (on: boolean) => `shrink-0 rounded-full border px-3 py-1.5 text-sm ${on ? 'border-accent bg-accent text-accent-ink' : 'border-line bg-surface-2 hover:border-accent'}`;
const same = (a: Choice | null, b: Choice) => a !== null && a.kind === b.kind && (a.kind === 'any' || (b.kind !== 'any' && a.id === b.id));

export function SuggestSheet({ onClose }: { onClose: () => void }) {
  const sheet = useRef<HTMLDivElement>(null);
  const [choice, setChoice] = useState<Choice | null>(null);
  useEffect(() => sheet.current?.focus(), []);
  const options = useQuery({ queryKey: ['suggest', 'options'], queryFn: ({ signal }) => api.get<SuggestOptions>('/api/suggest/options', { signal }), staleTime: 0 });
  const ask = useMutation({
    mutationFn: (c: Choice) => api.get<SuggestResponse>(suggestPath(c, suggestedIds())),
    onSuccess: (r) => {
      if (r.item) addSuggested(r.item.id);
    },
  });
  const choose = (c: Choice) => {
    setChoice(c);
    ask.mutate(c);
  };
  const o = options.data;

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
        className="max-h-[90dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-2xl bg-surface p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] outline-none sm:rounded-2xl"
      >
        <div className="flex items-center justify-between gap-3">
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
            <div className="space-y-2">
              <p className="text-sm text-muted">ماذا تحب أن تشاهد؟</p>
              <div className="flex flex-wrap gap-2" role="group" aria-label="أي شيء أو حسب النوع">
                <button type="button" className={chip(same(choice, { kind: 'any' }))} aria-pressed={same(choice, { kind: 'any' })} onClick={() => choose({ kind: 'any' })}>
                  أي شيء
                </button>
                {o.genres.map((g) => {
                  const c: Choice = { kind: 'genre', id: g.id, label: g.label };
                  return (
                    <button key={g.id} type="button" className={chip(same(choice, c))} aria-pressed={same(choice, c)} onClick={() => choose(c)}>
                      {g.label}
                    </button>
                  );
                })}
              </div>
              {o.sections.length > 0 && (
                <div className="flex flex-wrap gap-2" role="group" aria-label="حسب القسم">
                  {o.sections.map((x) => {
                    const c: Choice = { kind: 'section', id: x.id, label: x.name };
                    return (
                      <button key={x.id} type="button" className={chip(same(choice, c))} aria-pressed={same(choice, c)} onClick={() => choose(c)}>
                        {x.name}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {choice && (
              <div aria-live="polite" className="border-t border-line pt-4">
                {ask.isPending && <p className="text-muted">نختار لك…</p>}
                {ask.isError && (
                  <p role="alert" className="text-danger">
                    تعذّر الاقتراح، حاول مرة أخرى.
                  </p>
                )}
                {ask.isSuccess && !ask.data.item && <p className="text-muted">لا شيء في هذا الاختيار الآن، جرّب غيره.</p>}
                {ask.isSuccess && ask.data.item && <Offer item={ask.data.item} poolSize={ask.data.poolSize} />}
                {(ask.isError || (ask.isSuccess && ask.data.item)) && (
                  <button type="button" disabled={ask.isPending} onClick={() => ask.mutate(choice)} className="mt-3 w-full rounded-full bg-surface-2 py-2.5 font-medium hover:bg-line disabled:opacity-50">
                    {ask.isError ? 'حاول مرة أخرى' : 'اقتراح آخر'}
                  </button>
                )}
              </div>
            )}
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
      <div className="aspect-[2/3] w-28 shrink-0 overflow-hidden rounded-card bg-surface-2 ring-1 ring-line">
        <Poster id={item.id} tag={item.posterTag} name={item.name} sizes="112px" eager />
      </div>
      <div className="min-w-0 flex-1 space-y-2">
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
