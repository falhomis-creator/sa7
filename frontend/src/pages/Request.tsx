// T095 — "اطلب فيلماً أو مسلسلاً" (FR-1101 to FR-1104; contract 3.12).
//
// - While the name is typed, what the library already has under that name shows above the button
//   (FR-1101): most "requests" are for something already there.
// - Sent: the number is kept on this phone (sa7.device → requests); "طلباتي" below asks the server
//   how they stand, and a done one shows the title's card. Nothing tells another phone what was asked.
// - The server's daily limit answers like a success (contract 1.6): this page says the same thing.
// - /request?q=… comes from a search that found nothing: the name is written already.

import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router';
import { TitleCardView } from '../components/TitleCardView';
import { addMyRequest, myRequests } from '../device/store';
import { useDevice } from '../device/useDevice';
import { api, ApiError } from '../lib/api';
import type { SearchResponse, TitleCard } from '../lib/types';

export type RequestKind = 'movie' | 'series' | 'other';
export type RequestStatus = 'new' | 'in_progress' | 'done' | 'rejected';
export interface RequestState {
  id: number;
  status: RequestStatus;
  text: string;
  kind: RequestKind;
  title: TitleCard | null;
}

export const TITLE_MAX = 120;
export const NOTE_MAX = 300;
/** Matches are looked for once the name has this many letters, this long after the last key. */
export const MATCH_MIN = 2;
export const MATCH_WAIT_MS = 350;
export const MATCHES = 6;

const KIND_LABEL: Record<RequestKind, string> = { movie: 'فيلم', series: 'مسلسل', other: 'غير ذلك' };
export const STATUS_LABEL: Record<RequestStatus, string> = { new: 'وصل، بانتظار المراجعة', in_progress: 'قيد التوفير', done: 'متوفر الآن', rejected: 'تعذّر توفيره' };
const STATUS_TONE: Record<RequestStatus, string> = { new: 'bg-surface-2 text-muted', in_progress: 'bg-info/15 text-info', done: 'bg-ok/15 text-ok', rejected: 'bg-danger/10 text-danger' };
const input = 'w-full rounded-lg border border-line bg-surface px-3 text-ink placeholder:text-faint focus:border-accent focus:outline-none';

/** The text after the subscriber stopped typing for a moment. */
function useSettled(value: string, ms: number): string {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function sentText(r: { merged: boolean }): string {
  return r.merged ? 'هذا العمل طلبه غيرك قبلك، وأُضيف طلبك إليه. كلما زاد الطالبون زادت أولويته.' : 'وصل طلبك. تجد حالته في «طلباتي» أسفل الصفحة.';
}

export function errorText(e: unknown): string {
  if (e instanceof ApiError && e.code === 'VALIDATION') {
    const d = (e.details ?? {}) as Record<string, unknown>;
    if (d.title) return `اكتب اسم العمل (${TITLE_MAX} حرفاً على الأكثر).`;
    if (d.note) return `الملاحظة ${NOTE_MAX} حرف على الأكثر.`;
  }
  return e instanceof ApiError ? e.message : 'تعذّر إرسال الطلب، حاول مرة أخرى.';
}

export default function Request() {
  const [params] = useSearchParams();
  const [title, setTitle] = useState(params.get('q') ?? '');
  const [kind, setKind] = useState<RequestKind>('movie');
  const [note, setNote] = useState('');
  const [sent, setSent] = useState<string | null>(null);
  const name = title.trim().replace(/\s+/g, ' ');
  const settled = useSettled(name, MATCH_WAIT_MS);

  const matches = useQuery({
    queryKey: ['request-matches', settled],
    queryFn: ({ signal }) => api.get<SearchResponse>('/api/search', { signal, query: { q: settled, limit: MATCHES } }),
    enabled: settled.length >= MATCH_MIN,
    staleTime: 60_000,
  });
  const found = settled.length >= MATCH_MIN && settled === name ? (matches.data?.items ?? []) : [];

  const send = useMutation({
    mutationFn: () => api.post<{ id: number; merged: boolean; status: RequestStatus }>('/api/requests', { title: name, kind, note: note.trim() || null }),
    onSuccess: (r) => {
      addMyRequest(r.id);
      setSent(sentText(r));
      setTitle('');
      setNote('');
    },
  });
  const ready = name.length > 0 && name.length <= TITLE_MAX && note.length <= NOTE_MAX && !send.isPending;

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">اطلب فيلماً أو مسلسلاً</h1>
        <p className="text-sm text-muted">لم تجد ما تبحث عنه في الاستراحة؟ اكتب اسمه ونحاول توفيره.</p>
      </header>

      <form
        aria-label="طلب جديد"
        className="space-y-4 rounded-card border border-line bg-surface p-4"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (ready) {
            setSent(null);
            send.mutate();
          }
        }}
      >
        <label className="block space-y-1.5">
          <span className="text-sm font-medium">اسم العمل</span>
          <input value={title} onChange={(e) => (setTitle(e.target.value), setSent(null), send.reset())} maxLength={TITLE_MAX} placeholder="مثال: باب الحارة" className={`${input} h-11`} enterKeyHint="send" />
        </label>

        {found.length > 0 && (
          <section aria-label="موجود في الاستراحة" className="space-y-2 rounded-lg bg-accent/10 p-3">
            <p className="text-sm font-medium">قد يكون موجوداً الآن:</p>
            <ul className="flex gap-3 overflow-x-auto pb-1">
              {found.map((t) => (
                <li key={t.id}>
                  <TitleCardView title={t} className="w-24" sizes="96px" />
                </li>
              ))}
            </ul>
          </section>
        )}

        <fieldset className="space-y-1.5">
          <legend className="text-sm font-medium">نوعه</legend>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(KIND_LABEL) as RequestKind[]).map((k) => (
              <label key={k} className={`cursor-pointer rounded-full border px-4 py-1.5 text-sm ${kind === k ? 'border-accent bg-accent text-accent-ink' : 'border-line bg-surface-2'}`}>
                <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="sr-only" />
                {KIND_LABEL[k]}
              </label>
            ))}
          </div>
        </fieldset>

        <label className="block space-y-1.5">
          <span className="text-sm font-medium">ملاحظة (اختياري)</span>
          <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={NOTE_MAX} rows={2} placeholder="السنة، الموسم، مدبلج أو مترجم…" className={`${input} py-2`} />
        </label>

        <button type="submit" disabled={!ready} className="w-full rounded-full bg-accent py-2.5 font-bold text-accent-ink disabled:opacity-50">
          {send.isPending ? 'يُرسل…' : 'أرسل الطلب'}
        </button>
        {sent && (
          <p role="status" className="rounded-lg bg-ok/15 px-3 py-2 text-sm text-ok">
            {sent}
          </p>
        )}
        {send.isError && (
          <p role="alert" className="rounded-lg bg-danger/15 px-3 py-2 text-sm text-danger">
            {errorText(send.error)}
          </p>
        )}
      </form>

      <MyRequests />
    </div>
  );
}

function MyRequests() {
  const ids = useDevice(myRequests);
  const key = ids.join(',');
  const q = useQuery({
    queryKey: ['my-requests', key],
    queryFn: ({ signal }) => api.get<{ items: RequestState[] }>('/api/requests/status', { signal, query: { ids: key } }),
    enabled: ids.length > 0,
    refetchOnWindowFocus: true,
  });
  if (!ids.length) return null;
  // the server's answer in this phone's order (the newest first); a number it no longer knows is left out
  const byId = new Map((q.data?.items ?? []).map((r) => [r.id, r]));
  const items = ids.map((id) => byId.get(id)).filter((r): r is RequestState => !!r);
  return (
    <section aria-labelledby="my-requests" className="space-y-3">
      <h2 id="my-requests" className="text-lg font-bold">
        طلباتي
      </h2>
      {q.isPending ? (
        <p className="text-sm text-muted">يُحمَّل…</p>
      ) : q.isError ? (
        <p className="text-sm text-muted">
          تعذّر جلب حالة طلباتك.{' '}
          <button type="button" onClick={() => void q.refetch()} className="text-accent underline underline-offset-4">
            حاول مرة أخرى
          </button>
        </p>
      ) : (
        <ul className="space-y-2" aria-label="طلباتي">
          {items.map((r) => (
            <li key={r.id} aria-label={r.text} className="flex items-center gap-3 rounded-card border border-line bg-surface p-3">
              {r.title && <TitleCardView title={r.title} className="w-16" sizes="64px" />}
              <div className="min-w-0 flex-1 space-y-1">
                <p className="font-medium [overflow-wrap:anywhere]">{r.text}</p>
                <p className="text-xs text-faint">{KIND_LABEL[r.kind]}</p>
                {r.title && (
                  <Link to={`/title/${r.title.id}`} className="inline-block text-sm font-medium text-accent underline underline-offset-4">
                    شاهده الآن
                  </Link>
                )}
              </div>
              <span className={`shrink-0 rounded-full px-3 py-1 text-xs ${STATUS_TONE[r.status]}`}>{STATUS_LABEL[r.status]}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
