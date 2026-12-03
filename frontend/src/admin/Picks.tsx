// T106 — The owner's picks (FR-902; contract 6.7): works he recommends himself, so that "suggest me
// an evening" (T107) can offer what has no rating to be chosen by, the local and Yemeni works
// above all. Here he finds a work of the library and adds it, writes a line about it, switches it
// off without losing it, orders the list and removes from it. A work that is hidden, or that left
// the library, stays in the list and says so: it is not suggested while that lasts.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { rating } from '../lib/format';
import { ADMIN_KEY, adminApi } from './api';
import { moveId } from './Channels';

export interface AdminPick {
  id: number;
  titleId: string;
  note: string | null;
  active: boolean;
  title: { name: string; kind: string; year: number | null; rating: number | null; section: string; visible: boolean } | null;
}
interface Found {
  id: string;
  name: string;
  kind: string;
  year: number | null;
  section: string;
  visible: boolean;
}

const KEY = [ADMIN_KEY, 'picks'] as const;
export const NOTE_MAX = 120;
const KIND: Record<string, string> = { movie: 'فيلم', series: 'مسلسل', video: 'مقطع', audio: 'صوت' };

const input = 'h-10 rounded-lg border border-line bg-surface px-3 text-ink placeholder:text-faint focus:border-accent focus:outline-none';
const small = 'rounded-full bg-surface-2 px-3 py-1 text-sm hover:bg-line disabled:opacity-40';
const primary = 'rounded-full bg-accent px-4 py-1.5 text-sm font-medium text-accent-ink disabled:opacity-50';

const REASONS: [RegExp, string][] = [
  [/characters at most/, `${NOTE_MAX} حرفاً على الأكثر`],
  [/picks at most/, 'القائمة ممتلئة؛ احذف عملاً قبل إضافة آخر'],
  [/every pick exactly once/, 'تغيّرت القائمة، أعد المحاولة'],
];
const FIELDS: Record<string, string> = { note: 'الملاحظة', titleId: 'العمل', ids: 'الترتيب' };
export function errorLines(e: unknown): string[] {
  if (!(e instanceof ApiError)) return ['حدث خطأ، حاول مرة أخرى.'];
  const details = e.details && typeof e.details === 'object' ? (e.details as Record<string, unknown>) : null;
  const lines = Object.entries(details ?? {})
    .filter(([, v]) => typeof v === 'string')
    .map(([k, v]) => `${FIELDS[k] ?? k}: ${REASONS.find(([re]) => re.test(v as string))?.[1] ?? (v as string)}`);
  return lines.length ? lines : [e.message];
}

/** "فيلم · 1985 · ★ 8.4 · الأفلام العربية": what tells one work from another of the same name. */
export function aboutTitle(t: { kind: string; year: number | null; rating?: number | null; section: string }): string {
  return [KIND[t.kind] ?? t.kind, t.year ? String(t.year) : '', t.rating ? `★ ${rating(t.rating)}` : '', t.section].filter(Boolean).join(' · ');
}

type Run = (fn: () => Promise<unknown>, done?: string) => void;

export default function Picks() {
  const qc = useQueryClient();
  const [notice, setNotice] = useState<{ ok: boolean; lines: string[] } | null>(null);
  const q = useQuery({ queryKey: KEY, queryFn: () => adminApi.get<{ items: AdminPick[] }>('/api/admin/picks') });
  const act = useMutation({
    mutationFn: (a: { run: () => Promise<unknown>; done?: string }) => a.run().then(() => a.done ?? null),
    onSuccess: (done) => setNotice(done ? { ok: true, lines: [done] } : null),
    onError: (e) => setNotice({ ok: false, lines: errorLines(e) }),
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });
  const run: Run = (fn, done) => act.mutate({ run: fn, ...(done ? { done } : {}) });

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const items = q.data.items;
  const busy = act.isPending;
  const suggested = items.filter((p) => p.active && p.title?.visible).length;

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">مختارات الإدارة</h1>
        <p className="text-sm text-muted">
          أعمال ترشّحها أنت، ليقترحها «اقترح لي سهرة» على المشتركين ولو لم يكن لها تقييم، كالأعمال المحلية واليمنية. العمل الموقوف أو المخفي يبقى في القائمة ولا يُقترح.
        </p>
      </header>
      {notice && (
        <div role={notice.ok ? 'status' : 'alert'} className={`rounded-card px-4 py-3 text-sm ${notice.ok ? 'bg-ok/15 text-ok' : 'bg-danger/15 text-danger'}`}>
          {notice.lines.map((l) => (
            <p key={l}>{l}</p>
          ))}
        </div>
      )}
      <AddPick busy={busy} picked={new Set(items.map((p) => p.titleId))} run={run} />
      {items.length === 0 ? (
        <p className="rounded-card bg-surface p-4 text-muted">لا مختارات بعد. ابحث عن عمل في الأعلى وأضفه.</p>
      ) : (
        <div className="space-y-2">
          <h2 className="font-bold">
            المختارات ({items.length}){suggested < items.length && <span className="ms-2 text-sm font-normal text-muted">يُقترح منها الآن {suggested}</span>}
          </h2>
          <ul className="space-y-2" aria-label="المختارات">
            {items.map((p, i) => (
              <Row key={p.id} p={p} busy={busy} run={run} first={i === 0} last={i === items.length - 1} move={(step) => run(() => adminApi.put('/api/admin/picks/order', { ids: moveId(items.map((x) => x.id), p.id, step) }))} />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

/** Finds a work of the library by its name (hidden ones too) and adds it, with a line about it if wanted. */
function AddPick({ busy, picked, run }: { busy: boolean; picked: Set<string>; run: Run }) {
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [note, setNote] = useState('');
  const r = useQuery({ queryKey: [ADMIN_KEY, 'find-title', q], queryFn: () => adminApi.get<{ items: Found[] }>('/api/admin/titles', { query: { q } }), enabled: q !== '' });
  return (
    <div className="space-y-3 rounded-card bg-surface p-4">
      <h2 className="font-bold">إضافة عمل</h2>
      <form
        role="search"
        aria-label="ابحث عن عمل لإضافته"
        className="flex gap-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          setQ(text.trim());
        }}
      >
        <input aria-label="اسم العمل" value={text} onChange={(e) => setText(e.target.value)} className={`${input} min-w-0 flex-1`} placeholder="اسم الفيلم أو المسلسل" />
        <button type="submit" className={small}>
          ابحث
        </button>
      </form>
      {r.isError && <p className="text-sm text-danger">تعذّر البحث، حاول مرة أخرى.</p>}
      {r.data && (
        <>
          {r.data.items.length > 0 && (
            <div className="space-y-1">
              <input aria-label="ملاحظة للعمل المضاف (اختيارية)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={NOTE_MAX} className={`${input} w-full`} placeholder="سطر عن سبب الترشيح، يظهر للمشترك مع الاقتراح (اختياري)" />
            </div>
          )}
          <ul className="space-y-1" aria-label="نتائج المكتبة">
            {r.data.items.length === 0 && <li className="text-sm text-muted">لا شيء بهذا الاسم.</li>}
            {r.data.items.map((t) => (
              <li key={t.id} className="flex flex-wrap items-center gap-2 rounded-lg bg-surface-2 px-3 py-2 text-sm">
                <span className="min-w-0 flex-1">
                  {t.name} <span className="text-faint">· {aboutTitle(t)}{t.visible ? '' : ' · غير ظاهر'}</span>
                </span>
                {picked.has(t.id) ? (
                  <span className="text-xs text-muted">في المختارات</span>
                ) : (
                  <button
                    type="button"
                    className={primary}
                    disabled={busy}
                    aria-label={`أضف: ${t.name}`}
                    onClick={() => {
                      run(() => adminApi.post('/api/admin/picks', { titleId: t.id, note: note.trim() || null }), `أُضيف «${t.name}» إلى المختارات.`);
                      setNote('');
                    }}
                  >
                    أضف
                  </button>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function Row({ p, busy, run, first, last, move }: { p: AdminPick; busy: boolean; run: Run; first: boolean; last: boolean; move: (step: -1 | 1) => void }) {
  const [editing, setEditing] = useState(false);
  const [note, setNote] = useState(p.note ?? '');
  const [confirm, setConfirm] = useState(false);
  const name = p.title?.name ?? 'عمل لم يعد في المكتبة';
  const state = !p.title ? { label: 'خرج من المكتبة', tone: 'bg-danger/15 text-danger' } : !p.title.visible ? { label: 'غير ظاهر للمشتركين', tone: 'bg-warn/15 text-warn' } : !p.active ? { label: 'موقوف', tone: 'bg-surface-2 text-muted' } : { label: 'يُقترح', tone: 'bg-ok/15 text-ok' };
  return (
    <li className={`rounded-card bg-surface p-3 ${state.label === 'يُقترح' ? '' : 'opacity-75'}`} aria-label={name}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium [overflow-wrap:anywhere]">{name}</p>
          <p className="text-xs text-faint">{p.title ? aboutTitle(p.title) : <span dir="ltr">{p.titleId}</span>}</p>
          {p.note && !editing && <p className="text-sm text-muted [overflow-wrap:anywhere]">{p.note}</p>}
        </div>
        <span className={`rounded-full px-3 py-1 text-xs ${state.tone}`}>{state.label}</span>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className={small} disabled={busy || first} onClick={() => move(-1)} aria-label={`تقديم: ${name}`}>
            ↑
          </button>
          <button type="button" className={small} disabled={busy || last} onClick={() => move(1)} aria-label={`تأخير: ${name}`}>
            ↓
          </button>
          <button type="button" className={small} disabled={busy} onClick={() => run(() => adminApi.put(`/api/admin/picks/${p.id}`, { active: !p.active }))} aria-label={`${p.active ? 'إيقاف' : 'تشغيل'}: ${name}`}>
            {p.active ? 'إيقاف' : 'تشغيل'}
          </button>
          <button
            type="button"
            className={small}
            disabled={busy}
            aria-expanded={editing}
            aria-label={`ملاحظة: ${name}`}
            onClick={() => {
              setNote(p.note ?? '');
              setEditing((v) => !v);
            }}
          >
            ملاحظة
          </button>
          {confirm ? (
            <>
              <button type="button" className="rounded-full bg-danger px-3 py-1 text-sm text-white disabled:opacity-40" disabled={busy} onClick={() => run(() => adminApi.del(`/api/admin/picks/${p.id}`), `حُذف «${name}» من المختارات.`)}>
                تأكيد الحذف
              </button>
              <button type="button" className={small} onClick={() => setConfirm(false)}>
                تراجع
              </button>
            </>
          ) : (
            <button type="button" className={small} disabled={busy} onClick={() => setConfirm(true)} aria-label={`حذف: ${name}`}>
              حذف
            </button>
          )}
        </div>
      </div>
      {editing && (
        <form
          className="mt-3 flex flex-wrap items-center gap-2 border-t border-line pt-3"
          aria-label={`ملاحظة ${name}`}
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            setEditing(false);
            const next = note.trim().replace(/\s+/g, ' ') || null;
            if (next !== p.note) run(() => adminApi.put(`/api/admin/picks/${p.id}`, { note: next }), 'حُفظت الملاحظة.');
          }}
        >
          <input aria-label="الملاحظة" value={note} onChange={(e) => setNote(e.target.value)} maxLength={NOTE_MAX} className={`${input} min-w-0 flex-1`} placeholder="سطر عن سبب الترشيح، يظهر للمشترك مع الاقتراح" />
          <span className="text-xs text-faint">
            {note.length} / {NOTE_MAX}
          </span>
          <button type="submit" disabled={busy} className={primary}>
            حفظ
          </button>
          <button type="button" className={small} onClick={() => setEditing(false)}>
            إلغاء
          </button>
        </form>
      )}
    </li>
  );
}
