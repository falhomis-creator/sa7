// T094 — "الإعلانات" (FR-1301, FR-1302; contract 6.7).
//
// The owner writes an offer, a piece of news or a maintenance notice, with a start and, if he
// wants, an end; he puts them in order, switches one off without losing it, edits or deletes it.
// The phones show the first three that are on now. Times are written and read in this computer's
// own time (the server's, Yemen): the page is opened on the server or on a computer in the same
// place. A closed announcement shows again on the phones only when its text, kind or link change.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { ADMIN_KEY, adminApi } from './api';
import { moveId } from './Channels';

export type Kind = 'offer' | 'news' | 'maintenance';
export type State = 'live' | 'scheduled' | 'ended' | 'off';
export interface AdminAnnouncement {
  id: number;
  kind: Kind;
  text: string;
  link: string | null;
  startsAt: number;
  endsAt: number | null;
  active: boolean;
  sortOrder: number;
  state: State;
  updatedAt: number;
}

export const TEXT_MAX = 300;
export const SHOWN_MAX = 3;
const KEY = [ADMIN_KEY, 'announcements'] as const;
const KIND_LABEL: Record<Kind, string> = { offer: 'عرض', news: 'تنويه', maintenance: 'صيانة (لا يُغلق)' }; // the value stays news
const STATE: Record<State, { label: string; tone: string }> = {
  live: { label: 'ظاهر الآن', tone: 'bg-ok/15 text-ok' },
  scheduled: { label: 'مجدول', tone: 'bg-info/15 text-info' },
  ended: { label: 'انتهى', tone: 'bg-surface-2 text-muted' },
  off: { label: 'موقوف', tone: 'bg-surface-2 text-muted' },
};
const input = 'h-10 rounded-lg border border-line bg-surface px-3 text-ink placeholder:text-faint focus:border-accent focus:outline-none';
const button = 'rounded-full bg-surface-2 px-4 py-2 text-sm font-medium hover:bg-line disabled:opacity-50';
const small = 'rounded-full bg-surface-2 px-3 py-1 text-sm hover:bg-line disabled:opacity-40';
const primary = 'rounded-full bg-accent px-5 py-2 text-sm font-medium text-accent-ink disabled:opacity-50';

const pad = (n: number) => String(n).padStart(2, '0');
/** Seconds since 1970 → the value of a datetime-local input, in this computer's time. */
export function toLocalInput(s: number): string {
  const d = new Date(s * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
/** The value of a datetime-local input → seconds since 1970; null when empty or not a time. */
export function fromLocalInput(v: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return null;
  const ms = new Date(v).getTime();
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}
/** "الثلاثاء 3 ديسمبر، 9:30 م" in this computer's time. */
export function when(s: number): string {
  return new Date(s * 1000).toLocaleString('ar', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', numberingSystem: 'latn' });
}

const REASONS: [RegExp, string][] = [
  [/1 to \d+ characters/, `النص مطلوب، ${TEXT_MAX} حرف على الأكثر`],
  [/page of the portal|http address|no spaces|characters at most/, 'صفحة من البوابة تبدأ بـ / أو رابط يبدأ بـ http:// أو https://'],
  [/after the start/, 'النهاية بعد البداية'],
  [/every announcement exactly once/, 'تغيّرت القائمة، أعد المحاولة'],
];
const FIELDS: Record<string, string> = { text: 'النص', link: 'الرابط', endsAt: 'النهاية', startsAt: 'البداية', kind: 'النوع', ids: 'الترتيب' };
export function errorLines(e: unknown): string[] {
  if (!(e instanceof ApiError)) return ['حدث خطأ، حاول مرة أخرى.'];
  const details = e.details && typeof e.details === 'object' ? (e.details as Record<string, unknown>) : null;
  const lines = Object.entries(details ?? {})
    .filter(([, v]) => typeof v === 'string')
    .map(([k, v]) => `${FIELDS[k] ?? k}: ${REASONS.find(([re]) => re.test(v as string))?.[1] ?? (v as string)}`);
  return lines.length ? lines : [e.message];
}

type Run = (fn: () => Promise<unknown>, done?: string) => void;

export default function Announcements() {
  const qc = useQueryClient();
  const [notice, setNotice] = useState<{ ok: boolean; lines: string[] } | null>(null);
  const q = useQuery({ queryKey: KEY, queryFn: () => adminApi.get<{ items: AdminAnnouncement[] }>('/api/admin/announcements'), refetchInterval: 60_000 });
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
  const live = items.filter((a) => a.state === 'live');
  const hidden = live.slice(SHOWN_MAX);

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">الإعلانات</h1>
        <p className="text-sm text-muted">
          تظهر أعلى كل صفحة عند المشتركين، أول {SHOWN_MAX} إعلانات ظاهرة بالترتيب الذي تضعه هنا. يستطيع المشترك إغلاق العرض والتنويه، ولا يُغلق إعلان الصيانة. إذا عدّلت نص إعلان أُغلق، يظهر من جديد.
        </p>
      </header>
      {notice && (
        <div role={notice.ok ? 'status' : 'alert'} className={`rounded-card px-4 py-3 text-sm ${notice.ok ? 'bg-ok/15 text-ok' : 'bg-danger/15 text-danger'}`}>
          {notice.lines.map((l) => (
            <p key={l}>{l}</p>
          ))}
        </div>
      )}
      <Editor key={`new-${items.length}`} busy={busy} onSave={(body, done) => run(() => adminApi.post('/api/admin/announcements', body), done)} />
      {hidden.length > 0 && (
        <p role="note" className="rounded-card bg-warn/10 px-4 py-3 text-sm text-warn">
          {hidden.length === 1 ? 'إعلان ظاهر لا يصل إلى الجوالات' : `${hidden.length} إعلانات ظاهرة لا تصل إلى الجوالات`}: تُعرض أول {SHOWN_MAX} فقط. قدّمه أو أوقف غيره.
        </p>
      )}
      {items.length === 0 ? (
        <p className="rounded-card bg-surface p-4 text-muted">لا إعلانات بعد. اكتب الأول في النموذج أعلاه.</p>
      ) : (
        <div className="space-y-2">
          <h2 className="font-bold">الإعلانات ({items.length})</h2>
          <ul className="space-y-2" aria-label="الإعلانات">
            {items.map((a, i) => (
              <Row key={a.id} a={a} busy={busy} run={run} first={i === 0} last={i === items.length - 1} move={(step) => run(() => adminApi.put('/api/admin/announcements/order', { ids: moveId(items.map((x) => x.id), a.id, step) }))} />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}

interface Body {
  kind: Kind;
  text: string;
  link: string | null;
  startsAt: number;
  endsAt: number | null;
}

function Editor({ a, busy, onSave, onCancel }: { a?: AdminAnnouncement; busy: boolean; onSave: (body: Partial<Body>, done: string) => void; onCancel?: () => void }) {
  const [kind, setKind] = useState<Kind>(a?.kind ?? 'news');
  const [text, setText] = useState(a?.text ?? '');
  const [link, setLink] = useState(a?.link ?? '');
  const [start, setStart] = useState(a ? toLocalInput(a.startsAt) : '');
  const [end, setEnd] = useState(a?.endsAt ? toLocalInput(a.endsAt) : '');
  const startS = start ? fromLocalInput(start) : null;
  const endS = end ? fromLocalInput(end) : null;
  const ready = text.trim() !== '' && text.length <= TEXT_MAX && (!start || startS !== null) && (!end || endS !== null);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    const body = { kind, text: text.trim(), link: link.trim() || null, endsAt: endS };
    // no start written: from now, by the server's clock
    if (!a) return onSave(startS !== null ? { ...body, startsAt: startS } : body, 'أُضيف الإعلان.');
    const patch: Partial<Body> = {};
    if (kind !== a.kind) patch.kind = kind;
    if (body.text !== a.text) patch.text = body.text;
    if (body.link !== a.link) patch.link = body.link;
    // compared as written (to the minute): opening and saving changes nothing
    if (startS !== null && start !== toLocalInput(a.startsAt)) patch.startsAt = startS;
    if (end !== (a.endsAt ? toLocalInput(a.endsAt) : '')) patch.endsAt = endS;
    onSave(patch, 'حُفظ التعديل.');
  };

  return (
    <form className={a ? 'mt-3 space-y-3 border-t border-line pt-3' : 'space-y-3 rounded-card bg-surface p-4'} aria-label={a ? 'تعديل الإعلان' : 'إعلان جديد'} onSubmit={submit}>
      {!a && <h2 className="font-bold">إعلان جديد</h2>}
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="نوع الإعلان" value={kind} onChange={(e) => setKind(e.target.value as Kind)} className={input}>
          {(Object.keys(KIND_LABEL) as Kind[]).map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
        <input aria-label="الرابط (اختياري)" dir="ltr" value={link} onChange={(e) => setLink(e.target.value)} placeholder="/title/… أو http://…" className={`${input} min-w-0 flex-1 font-mono text-sm`} maxLength={500} />
      </div>
      <div className="space-y-1">
        <textarea aria-label="نص الإعلان" value={text} onChange={(e) => setText(e.target.value)} rows={2} placeholder="مثال: عرض الأسبوع: باقة شهرية بسعر خاص" className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-ink placeholder:text-faint focus:border-accent focus:outline-none" />
        <p className={`text-xs ${text.length > TEXT_MAX ? 'text-danger' : 'text-faint'}`}>
          {text.length} / {TEXT_MAX}
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-sm">
          <span className="block text-muted">يبدأ</span>
          <input type="datetime-local" aria-label="يبدأ" value={start} onChange={(e) => setStart(e.target.value)} className={input} dir="ltr" />
        </label>
        <label className="space-y-1 text-sm">
          <span className="block text-muted">ينتهي (اختياري)</span>
          <input type="datetime-local" aria-label="ينتهي" value={end} onChange={(e) => setEnd(e.target.value)} className={input} dir="ltr" />
        </label>
        <button type="submit" disabled={busy || !ready} className={primary}>
          {a ? 'حفظ' : 'إضافة'}
        </button>
        {onCancel && (
          <button type="button" className={button} onClick={onCancel}>
            إلغاء
          </button>
        )}
      </div>
      {!a && <p className="text-xs text-faint">بلا بداية: يظهر فوراً. بلا نهاية: يبقى حتى توقفه أو تحذفه.</p>}
    </form>
  );
}

function Row({ a, busy, run, first, last, move }: { a: AdminAnnouncement; busy: boolean; run: Run; first: boolean; last: boolean; move: (step: -1 | 1) => void }) {
  const [editing, setEditing] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const st = STATE[a.state];
  return (
    <li className={`rounded-card bg-surface p-3 ${a.state === 'live' ? '' : 'opacity-75'}`} aria-label={a.text}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <p className="[overflow-wrap:anywhere]">
            <span className="text-sm text-muted">{KIND_LABEL[a.kind]}: </span>
            {a.text}
          </p>
          {a.link && (
            <p dir="ltr" className="truncate text-start font-mono text-xs text-muted">
              {a.link}
            </p>
          )}
          <p className="text-xs text-faint">
            من {when(a.startsAt)}
            {a.endsAt ? ` إلى ${when(a.endsAt)}` : '، بلا نهاية'}
          </p>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs ${st.tone}`}>{st.label}</span>
        <div className="flex flex-wrap items-center gap-1.5">
          <button type="button" className={small} disabled={busy || first} onClick={() => move(-1)} aria-label={`تقديم: ${a.text}`}>
            ↑
          </button>
          <button type="button" className={small} disabled={busy || last} onClick={() => move(1)} aria-label={`تأخير: ${a.text}`}>
            ↓
          </button>
          <button type="button" className={small} disabled={busy} onClick={() => run(() => adminApi.put(`/api/admin/announcements/${a.id}`, { active: !a.active }))}>
            {a.active ? 'إيقاف' : 'تشغيل'}
          </button>
          <button type="button" className={small} disabled={busy} onClick={() => setEditing((v) => !v)} aria-expanded={editing}>
            تعديل
          </button>
          {confirm ? (
            <>
              <button type="button" className="rounded-full bg-danger px-3 py-1 text-sm text-white disabled:opacity-40" disabled={busy} onClick={() => run(() => adminApi.del(`/api/admin/announcements/${a.id}`), 'حُذف الإعلان.')}>
                تأكيد الحذف
              </button>
              <button type="button" className={small} onClick={() => setConfirm(false)}>
                تراجع
              </button>
            </>
          ) : (
            <button type="button" className={small} disabled={busy} onClick={() => setConfirm(true)} aria-label={`حذف: ${a.text}`}>
              حذف
            </button>
          )}
        </div>
      </div>
      {editing && (
        <Editor
          a={a}
          busy={busy}
          onCancel={() => setEditing(false)}
          onSave={(patch, done) => {
            setEditing(false);
            if (Object.keys(patch).length) run(() => adminApi.put(`/api/admin/announcements/${a.id}`, patch), done);
          }}
        />
      )}
    </li>
  );
}
