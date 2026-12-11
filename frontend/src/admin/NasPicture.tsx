// T137.2 — Decision ق-14 (contract 6.13): "صورة الـ NAS" on the page of NAS folders.
//
// The picture of every folder of the shares, read at night after the sizes (names only), which the
// content tree (T138) shows against what the portal has. Here: the run going or the last one, each
// share (read whole when, folders, files), "تحديث صورة الـ NAS", and its three settings. A run is
// refused, with the reason, while another reader of the NAS works (ق-14.11).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { count, counted, FILES, FOLDERS, MINUTES } from '../lib/format';
import { ADMIN_KEY, adminApi } from './api';
import { IDLE_EVERY_MS, RUNNING_EVERY_MS, yemenStamp } from './NasFolders';

export interface TreeRun {
  id: number;
  source: 'nightly' | 'admin' | 'folder';
  folder: string | null;
  status: 'running' | 'ok' | 'partial' | 'failed' | 'interrupted';
  startedAt: string;
  finishedAt: string | null;
  foldersRead: number;
  unreadable: number;
  sharesDone: string[];
  message: string | null;
}
export interface NasTreeData {
  settings: { enabled: boolean; parallel: number; maxMinutes: number };
  running: { runId: number; source: string; folder: string | null; startedAt: string; foldersRead: number } | null;
  runs: TreeRun[];
  shares: { share: string; completedAt: string | null; folders: number; files: number; unread: number; notReadYet: number }[];
  totals: { folders: number; files: number };
  blockedBy: string | null;
}

export const TREE_KEY = [ADMIN_KEY, 'nas-tree'] as const;
const SOURCE: Record<TreeRun['source'], string> = { nightly: 'ليلي', admin: 'من اللوحة', folder: 'مجلد واحد' };
const STATUS: Record<TreeRun['status'], string> = { running: 'جارٍ', ok: 'اكتمل', partial: 'لم يكتمل', failed: 'فشل', interrupted: 'قُطع بإيقاف الخلفية' };
const STATUS_CLASS: Record<TreeRun['status'], string> = { running: 'text-accent', ok: 'text-ok', partial: 'text-warn', failed: 'text-danger', interrupted: 'text-warn' };
const when = (iso: string | null): ReactNode => (iso === null ? 'لم تُقرأ كاملة بعد' : <bdi dir="ltr">{yemenStamp(iso)}</bdi>);
const minutes = (r: TreeRun): number | null => (r.finishedAt ? Math.max(0, Math.round((Date.parse(r.finishedAt) - Date.parse(r.startedAt)) / 60_000)) : null);

export function NasPicture() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: TREE_KEY,
    queryFn: () => adminApi.get<NasTreeData>('/api/admin/nas-tree'),
    staleTime: 0,
    refetchInterval: (query) => (query.state.data?.running ? RUNNING_EVERY_MS : IDLE_EVERY_MS),
  });
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const refresh = useMutation({
    mutationFn: () => adminApi.post<{ runId: number }>('/api/admin/nas-tree/refresh', {}),
    onSuccess: () => {
      setNotice({ ok: true, text: 'بدأت قراءة صورة الـ NAS. تقرأ أسماء المجلدات فقط، ولا تكتب شيئاً على الـ NAS.' });
      void qc.invalidateQueries({ queryKey: TREE_KEY });
    },
    onError: (e) => {
      setNotice({ ok: false, text: e instanceof ApiError ? e.message : 'حدث خطأ، حاول مرة أخرى.' });
      void qc.invalidateQueries({ queryKey: TREE_KEY });
    },
  });

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const last = d.runs.find((r) => r.status !== 'running') ?? null;
  return (
    <section aria-labelledby="nas-picture" className="space-y-3 rounded-card border border-line bg-surface p-4 text-sm">
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="nas-picture" className="font-medium">
          صورة الـ NAS
        </h2>
        <span className="text-muted">
          {counted(d.totals.folders, FOLDERS)} · {counted(d.totals.files, FILES)} يقرؤها Jellyfin
        </span>
        <button
          type="button"
          onClick={() => refresh.mutate()}
          disabled={d.running !== null || d.blockedBy !== null || refresh.isPending}
          className="ms-auto rounded-full bg-accent px-4 py-1.5 font-medium text-accent-ink disabled:opacity-60"
        >
          تحديث صورة الـ NAS
        </button>
      </div>
      <p className="text-muted">كل مجلدات المشاركات وما فيها، تُقرأ كل ليلة بعد قياس الأحجام، لتقارنها «شجرة المحتوى» بما في البوابة. تقرأ أسماء المجلدات فقط.</p>
      {d.running ? (
        <p role="status" className="font-medium text-accent">
          القراءة جارية ({SOURCE[d.running.source as TreeRun['source']] ?? d.running.source}{d.running.folder ? <> · <bdi>{d.running.folder}</bdi></> : null}): قرأت {counted(d.running.foldersRead, FOLDERS)} حتى الآن.
        </p>
      ) : last ? (
        <p role="status">
          آخر قراءة ({SOURCE[last.source]}) {when(last.finishedAt ?? last.startedAt)}: <span className={`font-medium ${STATUS_CLASS[last.status]}`}>{STATUS[last.status]}</span>
          {' · '}
          {counted(last.foldersRead, FOLDERS)}
          {minutes(last) !== null && (minutes(last) === 0 ? <> في أقل من دقيقة</> : <> في {counted(minutes(last) as number, MINUTES)}</>)}
          {last.unreadable > 0 && <> · لم يُقرأ {counted(last.unreadable, FOLDERS)}</>}
          {last.message && (
            <>
              {' · '}
              <bdi dir="ltr" className="text-xs text-muted">
                {last.message}
              </bdi>
            </>
          )}
        </p>
      ) : (
        <p role="status">لم تُقرأ الصورة بعد.</p>
      )}
      {d.blockedBy && !d.running && <p className="text-warn">{d.blockedBy}</p>}
      {notice && (
        <p role={notice.ok ? 'status' : 'alert'} className={`rounded-lg px-4 py-3 ${notice.ok ? 'bg-ok/10 text-ok' : 'bg-danger/10 text-danger'}`}>
          {notice.text}
        </p>
      )}
      {d.shares.length > 0 && (
        <table className="w-full text-start">
          <thead className="text-xs text-faint">
            <tr>
              <th className="py-1 text-start font-normal">المشاركة</th>
              <th className="py-1 text-start font-normal">آخر قراءة كاملة</th>
              <th className="py-1 text-start font-normal">المجلدات</th>
              <th className="py-1 text-start font-normal">الملفات</th>
            </tr>
          </thead>
          <tbody>
            {d.shares.map((s) => (
              <tr key={s.share} className="border-t border-line">
                <td className="py-1">
                  <bdi dir="ltr">{s.share}</bdi>
                </td>
                <td className="py-1">{when(s.completedAt)}</td>
                <td className="py-1">
                  {count(s.folders)}
                  {s.unread > 0 && <span className="text-warn"> · لم يُقرأ {count(s.unread)}</span>}
                  {s.notReadYet > 0 && <span className="text-muted"> · ينتظر {count(s.notReadYet)}</span>}
                </td>
                <td className="py-1">{count(s.files)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <PictureSettings key={JSON.stringify(d.settings)} settings={d.settings} onSaved={(text) => setNotice({ ok: true, text })} />
    </section>
  );
}

function PictureSettings({ settings, onSaved }: { settings: NasTreeData['settings']; onSaved: (text: string) => void }) {
  const qc = useQueryClient();
  const [enabled, setEnabled] = useState(settings.enabled);
  const [parallel, setParallel] = useState(String(settings.parallel));
  const [maxMinutes, setMaxMinutes] = useState(String(settings.maxMinutes));
  const [error, setError] = useState<string | null>(null);
  const changes: Record<string, unknown> = {};
  if (enabled !== settings.enabled) changes['nas.tree_enabled'] = enabled;
  if (Number(parallel) !== settings.parallel) changes['nas.tree_parallel'] = Number(parallel);
  if (Number(maxMinutes) !== settings.maxMinutes) changes['nas.tree_max_minutes'] = Number(maxMinutes);
  const dirty = Object.keys(changes).length > 0;
  const save = useMutation({
    mutationFn: () => adminApi.put<unknown>('/api/admin/settings', { changes }),
    onSuccess: () => {
      setError(null);
      onSaved('حُفظ. يسري من القراءة التالية.');
      void qc.invalidateQueries({ queryKey: TREE_KEY });
    },
    onError: (e) => {
      const details = e instanceof ApiError && e.details && typeof e.details === 'object' ? Object.values(e.details as Record<string, string>).join(' · ') : null;
      setError(e instanceof ApiError ? `${e.message}${details ? ` (${details})` : ''}` : 'حدث خطأ، حاول مرة أخرى.');
    },
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (dirty) save.mutate();
  };
  const field = 'h-9 w-20 rounded-lg border border-line bg-bg px-2 text-center';
  return (
    <form onSubmit={submit} aria-label="إعدادات صورة الـ NAS" className="flex flex-wrap items-center gap-x-5 gap-y-2 border-t border-line pt-3">
      <label className="flex items-center gap-2">
        <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        قراءة كل ليلة
      </label>
      <label className="flex items-center gap-2">
        مجلدات في الوقت نفسه
        <input type="number" min={1} max={4} value={parallel} onChange={(e) => setParallel(e.target.value)} className={field} aria-label="مجلدات في الوقت نفسه" />
      </label>
      <label className="flex items-center gap-2">
        سقف القراءة الواحدة (دقيقة)
        <input type="number" min={5} max={240} value={maxMinutes} onChange={(e) => setMaxMinutes(e.target.value)} className={field} aria-label="سقف القراءة الواحدة بالدقائق" />
      </label>
      <button type="submit" disabled={!dirty || save.isPending} className="rounded-full bg-surface-2 px-4 py-1.5 hover:bg-line disabled:opacity-60">
        حفظ
      </button>
      {error && (
        <p role="alert" className="w-full rounded-lg bg-danger/10 px-4 py-2 text-danger">
          {error}
        </p>
      )}
    </form>
  );
}
