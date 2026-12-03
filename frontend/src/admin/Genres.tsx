// T107 — The genres (decision y6; contract 6.7): the name shown for each genre Jellyfin gives
// (in a section's genre buttons, on a title's page and in "اقترح لي سهرة"), and whether it is one of
// the suggestion's choices. One line per genre, the most titles first; each saves on its own.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { counted, TITLES } from '../lib/format';
import { ADMIN_KEY, adminApi } from './api';

export interface AdminGenre {
  id: number;
  name: string;
  label: string | null;
  suggest: boolean;
  titles: number;
}
const KEY = [ADMIN_KEY, 'genres'] as const;
export const LABEL_MAX = 40;

const input = 'h-9 rounded-lg border border-line bg-surface px-3 text-ink placeholder:text-faint focus:border-accent focus:outline-none';
const small = 'rounded-full bg-surface-2 px-3 py-1 text-sm hover:bg-line disabled:opacity-40';

export default function Genres() {
  const qc = useQueryClient();
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const q = useQuery({ queryKey: KEY, queryFn: () => adminApi.get<{ items: AdminGenre[] }>('/api/admin/genres') });
  const save = useMutation({
    mutationFn: (a: { id: number; body: Partial<Pick<AdminGenre, 'label' | 'suggest'>>; done: string }) => adminApi.put(`/api/admin/genres/${a.id}`, a.body).then(() => a.done),
    onSuccess: (done) => setNotice({ ok: true, text: done }),
    onError: (e) => setNotice({ ok: false, text: e instanceof ApiError && e.details && typeof e.details === 'object' && 'label' in e.details ? `الاسم: ${LABEL_MAX} حرفاً على الأكثر` : e instanceof ApiError ? e.message : 'حدث خطأ، حاول مرة أخرى.' }),
    onSettled: () => qc.invalidateQueries({ queryKey: KEY }),
  });

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const items = q.data.items;
  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">التصنيفات</h1>
        <p className="text-sm text-muted">
          التصنيفات تأتي من <span dir="ltr">Jellyfin</span>. اكتب لكل منها الاسم الذي يراه المشترك (يظهر في أزرار القسم وصفحة العمل و«اقترح لي سهرة»)، أو اتركه فارغاً ليبقى الاسم الأصلي. وأوقف «في الاقتراح» لتصنيف لا تريده خياراً في «اقترح لي سهرة»؛ أعماله تبقى تُقترح في «أي شيء».
        </p>
      </header>
      {notice && (
        <div role={notice.ok ? 'status' : 'alert'} className={`rounded-card px-4 py-3 text-sm ${notice.ok ? 'bg-ok/15 text-ok' : 'bg-danger/15 text-danger'}`}>
          {notice.text}
        </div>
      )}
      {items.length === 0 ? (
        <p className="rounded-card bg-surface p-4 text-muted">لا تصنيفات بعد. تظهر هنا بعد مزامنة المكتبة.</p>
      ) : (
        <ul className="space-y-2" aria-label="التصنيفات">
          {items.map((g) => (
            <Row key={`${g.id}:${g.label ?? ''}`} g={g} busy={save.isPending} save={(body, done) => save.mutate({ id: g.id, body, done })} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Row({ g, busy, save }: { g: AdminGenre; busy: boolean; save: (body: Partial<Pick<AdminGenre, 'label' | 'suggest'>>, done: string) => void }) {
  const [label, setLabel] = useState(g.label ?? '');
  const shown = g.label ?? g.name;
  const next = label.trim().replace(/\s+/g, ' ') || null;
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-card bg-surface p-3" aria-label={shown}>
      <div className="min-w-0 flex-1 basis-40">
        <p className="font-medium">{shown}</p>
        <p className="text-xs text-faint">
          <span dir="ltr">{g.name}</span> · {counted(g.titles, TITLES)}
        </p>
      </div>
      <form
        className="flex items-center gap-2"
        aria-label={`اسم ${shown}`}
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          if (next !== g.label) save({ label: next }, next ? `صار «${g.name}» يظهر «${next}».` : `عاد «${g.name}» باسمه الأصلي.`);
        }}
      >
        <input aria-label="الاسم المعروض" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={LABEL_MAX} placeholder={g.name} className={`${input} w-40`} />
        <button type="submit" className={small} disabled={busy || next === g.label}>
          حفظ
        </button>
      </form>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={g.suggest} disabled={busy} onChange={(e) => save({ suggest: e.target.checked }, e.target.checked ? `«${shown}» خيار في الاقتراح.` : `«${shown}» لم يعد خياراً في الاقتراح.`)} className="size-4 accent-[var(--color-accent)]" />
        في الاقتراح
      </label>
    </li>
  );
}
