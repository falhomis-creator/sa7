// T095 — "الطلبات" (FR-1103; contract 6.7).
//
// The subscribers' requests, the most asked first. The owner moves each through new / in progress /
// done / rejected; "done" asks for the title in the library (a search here), and the phones that
// asked then get its card. Two requests for the same title written differently are merged into the
// one kept: the votes move, and the phones that asked the merged one see the kept one's state.
// The daily limit per phone is set at the top (community.requests_per_day).

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ErrorState, Spinner } from '../app/states';
import { api, ApiError } from '../lib/api';
import type { SearchResponse } from '../lib/types';
import { ADMIN_KEY, adminApi, ME_KEY } from './api';

export type Status = 'new' | 'in_progress' | 'done' | 'rejected';
export type Filter = 'open' | Status | 'all';
export interface AdminRequest {
  id: number;
  title: string;
  kind: 'movie' | 'series' | 'other';
  status: Status;
  votes: number;
  notes: { text: string; at: number }[];
  linkedTitle: { id: string; name: string; kind: string } | null;
  adminNote: string | null;
  merged: { id: number; title: string }[];
  createdAt: number;
  updatedAt: number;
  lastVoteAt: number;
}
interface Data {
  items: AdminRequest[];
  counts: Record<Status, number>;
}

const KEY = [ADMIN_KEY, 'requests'] as const;
const LIMIT_KEY = 'community.requests_per_day';
export const STATUS_LABEL: Record<Status, string> = { new: 'جديد', in_progress: 'قيد التوفير', done: 'تم', rejected: 'مرفوض' };
const STATUS_TONE: Record<Status, string> = { new: 'bg-warn/15 text-warn', in_progress: 'bg-info/15 text-info', done: 'bg-ok/15 text-ok', rejected: 'bg-surface-2 text-muted' };
const KIND_LABEL: Record<AdminRequest['kind'], string> = { movie: 'فيلم', series: 'مسلسل', other: 'غير ذلك' };
const FILTERS: { f: Filter; label: string }[] = [
  { f: 'open', label: 'المفتوحة' },
  { f: 'new', label: 'جديد' },
  { f: 'in_progress', label: 'قيد التوفير' },
  { f: 'done', label: 'تم' },
  { f: 'rejected', label: 'مرفوض' },
  { f: 'all', label: 'الكل' },
];
const input = 'h-10 rounded-lg border border-line bg-surface px-3 text-ink placeholder:text-faint focus:border-accent focus:outline-none';
const small = 'rounded-full bg-surface-2 px-3 py-1 text-sm hover:bg-line disabled:opacity-40';
const primary = 'rounded-full bg-accent px-4 py-1.5 text-sm font-medium text-accent-ink disabled:opacity-50';

export function countOf(counts: Record<Status, number>, f: Filter): number {
  if (f === 'open') return counts.new + counts.in_progress;
  if (f === 'all') return counts.new + counts.in_progress + counts.done + counts.rejected;
  return counts[f];
}

/** "منذ 3 أيام" for the last vote. */
export function since(s: number, now = Date.now()): string {
  const m = Math.max(0, Math.round((now / 1000 - s) / 60));
  if (m < 60) return m < 1 ? 'الآن' : `منذ ${m} دقيقة`;
  const h = Math.round(m / 60);
  return h < 48 ? `منذ ${h} ساعة` : `منذ ${Math.round(h / 24)} يوم`;
}

const REASONS: [RegExp, string][] = [
  [/done needs the title/, 'اختر العمل من المكتبة قبل «تم»'],
  [/no such title/, 'هذا العمل غير موجود في المكتبة'],
  [/the same title is open in request (\d+)/, 'العمل نفسه مفتوح في طلب آخر: ادمجه فيه بدل إعادة الفتح'],
  [/characters at most/, '300 حرف على الأكثر'],
  [/merged into another/, 'هذا الطلب مدموج في غيره'],
  [/another request/, 'اختر طلباً آخر'],
  [/no such request/, 'الطلب غير موجود'],
];
export function errorLines(e: unknown): string[] {
  if (!(e instanceof ApiError)) return ['حدث خطأ، حاول مرة أخرى.'];
  const d = e.details && typeof e.details === 'object' ? (e.details as Record<string, unknown>) : {};
  const lines = Object.values(d)
    .filter((v): v is string => typeof v === 'string')
    .map((v) => REASONS.find(([re]) => re.test(v))?.[1] ?? v);
  return lines.length ? lines : [e.message];
}

type Run = (fn: () => Promise<unknown>, done?: string) => void;

export default function Requests() {
  const qc = useQueryClient();
  const [filter, setFilter] = useState<Filter>('open');
  const [notice, setNotice] = useState<{ ok: boolean; lines: string[] } | null>(null);
  const q = useQuery({
    queryKey: [...KEY, filter],
    queryFn: () => adminApi.get<Data>('/api/admin/requests', { query: { status: filter } }),
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  });
  const act = useMutation({
    mutationFn: (a: { run: () => Promise<unknown>; done?: string }) => a.run().then(() => a.done ?? null),
    onSuccess: (done) => setNotice(done ? { ok: true, lines: [done] } : null),
    onError: (e) => setNotice({ ok: false, lines: errorLines(e) }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: KEY });
      void qc.invalidateQueries({ queryKey: ME_KEY }); // the header's count of new requests
    },
  });
  const run: Run = (fn, done) => act.mutate({ run: fn, ...(done ? { done } : {}) });

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const busy = act.isPending;
  const open = d.items.filter((r) => r.status === 'new' || r.status === 'in_progress');

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">الطلبات</h1>
        <p className="text-sm text-muted">ما طلبه المشتركون، الأكثر طلباً أولاً. الطلب المتكرر يُضاف صوتاً للطلب نفسه، صوت واحد لكل جهاز. عند «تم» اختر العمل من المكتبة، فيظهر للمشتركين الذين طلبوه.</p>
      </header>
      <DailyLimit />
      {notice && (
        <div role={notice.ok ? 'status' : 'alert'} className={`rounded-card px-4 py-3 text-sm ${notice.ok ? 'bg-ok/15 text-ok' : 'bg-danger/15 text-danger'}`}>
          {notice.lines.map((l) => (
            <p key={l}>{l}</p>
          ))}
        </div>
      )}
      <div role="tablist" aria-label="حالة الطلبات" className="flex flex-wrap gap-2">
        {FILTERS.map(({ f, label }) => (
          <button key={f} type="button" role="tab" aria-selected={filter === f} onClick={() => setFilter(f)} className={`rounded-full px-4 py-1.5 text-sm ${filter === f ? 'bg-accent text-accent-ink' : 'bg-surface-2 hover:bg-line'}`}>
            {label} ({countOf(d.counts, f)})
          </button>
        ))}
      </div>
      {d.items.length === 0 ? (
        <p className="rounded-card bg-surface p-4 text-muted">لا طلبات هنا.</p>
      ) : (
        <ul className="space-y-2" aria-label="الطلبات" aria-busy={q.isPlaceholderData}>
          {d.items.map((r) => (
            <Row key={`${r.id}-${r.updatedAt}`} r={r} busy={busy} run={run} others={open.filter((o) => o.id !== r.id)} />
          ))}
        </ul>
      )}
    </section>
  );
}

function DailyLimit() {
  const qc = useQueryClient();
  const s = useQuery({ queryKey: [ADMIN_KEY, 'settings'], queryFn: () => adminApi.get<{ values: Record<string, unknown> }>('/api/admin/settings') });
  const current = typeof s.data?.values[LIMIT_KEY] === 'number' ? (s.data.values[LIMIT_KEY] as number) : null;
  const [v, setV] = useState('');
  const save = useMutation({
    mutationFn: (n: number) => adminApi.put('/api/admin/settings', { changes: { [LIMIT_KEY]: n } }),
    onSuccess: () => (setV(''), qc.invalidateQueries({ queryKey: [ADMIN_KEY, 'settings'] })),
  });
  if (current === null) return null;
  const n = Number(v);
  const ok = v !== '' && Number.isInteger(n) && n >= 1 && n <= 50 && n !== current;
  return (
    <form
      aria-label="حد الطلبات اليومي"
      className="flex flex-wrap items-center gap-2 rounded-card bg-surface p-3 text-sm"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (ok) save.mutate(n);
      }}
    >
      <span>طلبات جديدة لكل جهاز في اليوم:</span>
      <input aria-label="الحد اليومي" type="number" min={1} max={50} value={v || String(current)} onChange={(e) => setV(e.target.value)} className={`${input} w-20`} dir="ltr" />
      <button type="submit" disabled={!ok || save.isPending} className={small}>
        حفظ
      </button>
      {save.isError && <span className="text-danger">من 1 إلى 50.</span>}
      <span className="text-xs text-faint">ما زاد عليه يُتجاهل دون أن يعرف المشترك.</span>
    </form>
  );
}

function Row({ r, busy, run, others }: { r: AdminRequest; busy: boolean; run: Run; others: AdminRequest[] }) {
  const [linking, setLinking] = useState(false);
  const [note, setNote] = useState(r.adminNote ?? '');
  const [into, setInto] = useState('');
  const put = (body: Record<string, unknown>, done?: string) => run(() => adminApi.put(`/api/admin/requests/${r.id}`, body), done);
  return (
    <li className="space-y-3 rounded-card bg-surface p-3" aria-label={r.title}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="grid size-12 shrink-0 place-items-center rounded-lg bg-surface-2 text-center leading-none" title="عدد الأجهزة التي طلبته">
          <span className="text-lg font-bold">{r.votes}</span>
          <span className="text-[10px] text-faint">طلب</span>
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium [overflow-wrap:anywhere]">{r.title}</p>
          <p className="text-xs text-faint">
            {KIND_LABEL[r.kind]} · آخر طلب {since(r.lastVoteAt)}
            {r.merged.length > 0 && ` · مدموج فيه: ${r.merged.map((m) => m.title).join('، ')}`}
          </p>
          {r.linkedTitle && <p className="text-sm text-ok">العمل: {r.linkedTitle.name || `(لم يعد في المكتبة) ${r.linkedTitle.id}`}</p>}
          {r.notes.length > 0 && (
            <ul className="space-y-0.5 text-sm text-muted" aria-label="ملاحظات المشتركين">
              {r.notes.map((n) => (
                <li key={`${n.at}-${n.text}`}>«{n.text}»</li>
              ))}
            </ul>
          )}
        </div>
        <span className={`rounded-full px-3 py-1 text-xs ${STATUS_TONE[r.status]}`}>{STATUS_LABEL[r.status]}</span>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {r.status !== 'in_progress' && (
          <button type="button" className={small} disabled={busy} onClick={() => put({ status: 'in_progress' })}>
            قيد التوفير
          </button>
        )}
        <button type="button" className={small} disabled={busy} onClick={() => setLinking((v) => !v)} aria-expanded={linking}>
          {r.status === 'done' ? 'غيّر العمل' : 'تم…'}
        </button>
        {r.status !== 'rejected' && (
          <button type="button" className={small} disabled={busy} onClick={() => put({ status: 'rejected' })}>
            مرفوض
          </button>
        )}
        {r.status !== 'new' && (
          <button type="button" className={small} disabled={busy} onClick={() => put({ status: 'new' })}>
            أعده جديداً
          </button>
        )}
        {others.length > 0 && (
          <span className="flex items-center gap-1.5">
            <select aria-label={`ادمج «${r.title}» في`} value={into} onChange={(e) => setInto(e.target.value)} className={`${input} h-8 max-w-48 text-sm`}>
              <option value="">ادمج في…</option>
              {others.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.title} ({o.votes})
                </option>
              ))}
            </select>
            <button type="button" className={small} disabled={busy || !into} onClick={() => run(() => adminApi.post(`/api/admin/requests/${r.id}/merge`, { into: Number(into) }), 'دُمج الطلب.')}>
              ادمج
            </button>
          </span>
        )}
      </div>
      <form
        className="flex flex-wrap items-center gap-2"
        aria-label={`ملاحظتك على «${r.title}»`}
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          put({ adminNote: note.trim() || null }, 'حُفظت الملاحظة.');
        }}
      >
        <input aria-label="ملاحظتك (لا يراها المشترك)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder="ملاحظتك (لا يراها المشترك)" className={`${input} h-8 min-w-0 flex-1 text-sm`} />
        <button type="submit" className={small} disabled={busy || note.trim() === (r.adminNote ?? '')}>
          حفظ
        </button>
      </form>
      {linking && <Linker busy={busy} pick={(id, name) => (setLinking(false), put({ status: 'done', linkedTitleId: id }, `«${r.title}» تم: ${name}.`))} initial={r.title} />}
    </li>
  );
}

/** A search in the library to pick the title a request became. */
function Linker({ initial, busy, pick }: { initial: string; busy: boolean; pick: (id: string, name: string) => void }) {
  const [text, setText] = useState(initial);
  const [q, setQ] = useState(initial);
  const r = useQuery({
    queryKey: ['admin-link-search', q],
    queryFn: ({ signal }) => api.get<SearchResponse>('/api/search', { signal, query: { q, limit: 8 } }),
    enabled: q.trim() !== '',
  });
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <form
        role="search"
        aria-label="ابحث عن العمل في المكتبة"
        className="flex gap-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          setQ(text.trim());
        }}
      >
        <input aria-label="اسم العمل في المكتبة" value={text} onChange={(e) => setText(e.target.value)} className={`${input} min-w-0 flex-1`} />
        <button type="submit" className={small}>
          ابحث
        </button>
      </form>
      {r.isFetching && <p className="text-sm text-muted">يبحث…</p>}
      {r.isError && <p className="text-sm text-danger">تعذّر البحث.</p>}
      {r.data && r.data.items.length === 0 && <p className="text-sm text-muted">لا شيء بهذا الاسم في المكتبة. هل انتهت المزامنة بعد إضافته؟</p>}
      {r.data && r.data.items.length > 0 && (
        <ul className="space-y-1" aria-label="نتائج المكتبة">
          {r.data.items.map((t) => (
            <li key={t.id} className="flex items-center justify-between gap-2 rounded-lg bg-surface-2 px-3 py-2 text-sm">
              <span>
                {t.name} {t.year ? <span className="text-faint">({t.year})</span> : null}
              </span>
              <button type="button" className={primary} disabled={busy} onClick={() => pick(t.id, t.name)}>
                هذا هو
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
