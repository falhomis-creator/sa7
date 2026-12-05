// T073 — "تحديث المكتبة" (FR-1603; contract 6.3).
//
// Scan every library or one (Jellyfin looks for new and removed files on the NAS, then the
// catalogue is synced), or sync the catalogue alone. While something runs the page asks every
// 3 seconds and shows its progress; the scan goes on in Jellyfin if the page is left.
// Below: when each last ran, the libraries with their last sync, and the last 20 runs.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { ADMIN_KEY, adminApi, ME_KEY } from './api';
import type { AdminSection } from './Sections';

export interface ScanRun {
  runId: number;
  kind: 'jf_scan' | 'full' | 'incremental' | 'section';
  sectionId: number | null;
  section: string | null;
  source: 'boot' | 'timer' | 'nightly' | 'admin';
  startedAt: string | null;
  finishedAt: string | null;
  status: 'running' | 'ok' | 'partial' | 'failed';
  progress: number | null;
  seen: number;
  changed: number;
  removed: number;
  message: string | null;
}
export interface ScanState {
  running: { runId: number; kind: ScanRun['kind']; phase: 'scan' | 'sync'; sectionId: number | null; progress: number; startedAt: string } | null;
  last: { scanAt: string | null; syncAt: string | null; fullSyncAt: string | null; status: string | null; message: string | null };
  runs: ScanRun[];
}

const KEY = [ADMIN_KEY, 'scan'] as const;
const SECTIONS_KEY = [ADMIN_KEY, 'sections'] as const;
export const KIND: Record<ScanRun['kind'], string> = { jf_scan: 'فحص ملفات Jellyfin', full: 'مزامنة كاملة', incremental: 'مزامنة سريعة', section: 'مزامنة قسم' };
const SOURCE: Record<ScanRun['source'], string> = { boot: 'عند التشغيل', timer: 'دورية', nightly: 'ليلية', admin: 'من اللوحة' };
const STATUS: Record<ScanRun['status'], string> = { running: 'جارٍ', ok: 'نجح', partial: 'نجح جزئياً', failed: 'فشل' };
const STATUS_CLASS: Record<ScanRun['status'], string> = { running: 'text-accent', ok: 'text-ok', partial: 'text-warn', failed: 'text-danger' };

export const when = (iso: string | null): string =>
  iso === null ? 'لم يحدث بعد' : new Date(iso).toLocaleString('ar-YE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Aden' });

/** "3 د 20 ث", "1 س 5 د" between two times. */
export function duration(from: string | null, to: string | null): string {
  if (!from || !to) return '';
  const s = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  if (s < 60) return `${s} ث`;
  if (s < 3600) return `${Math.floor(s / 60)} د ${s % 60} ث`;
  return `${Math.floor(s / 3600)} س ${Math.floor((s % 3600) / 60)} د`;
}

export default function Scan() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: KEY,
    queryFn: () => adminApi.get<ScanState>('/api/admin/scan'),
    staleTime: 0,
    refetchInterval: (query) => (query.state.data?.running ? 3000 : 30_000),
  });
  const sections = useQuery({ queryKey: SECTIONS_KEY, queryFn: () => adminApi.get<{ sections: AdminSection[] }>('/api/admin/sections'), staleTime: 0 });
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  // When a run ends: the libraries (new ones, counts) and the header counter may have changed.
  const wasRunning = useRef(false);
  const running = q.data?.running ?? null;
  useEffect(() => {
    if (wasRunning.current && !running) {
      void qc.invalidateQueries({ queryKey: SECTIONS_KEY });
      void qc.invalidateQueries({ queryKey: ME_KEY });
    }
    wasRunning.current = running !== null;
  }, [running, qc]);

  const ask = useMutation({
    mutationFn: (a: { path: '/api/admin/scan' | '/api/admin/sync'; body: object; label: string }) => adminApi.post<{ runId: number }>(a.path, a.body),
    onSuccess: (_r, a) => {
      setMessage({ ok: true, text: `بدأ: ${a.label}.` });
      void qc.invalidateQueries({ queryKey: KEY });
    },
    onError: (e) => {
      setMessage({ ok: false, text: e instanceof ApiError ? e.message : 'حدث خطأ، حاول مرة أخرى.' });
      void qc.invalidateQueries({ queryKey: KEY });
    },
  });

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const s = q.data;
  const busy = s.running !== null || ask.isPending;
  const libs = (sections.data?.sections ?? []).filter((x) => x.status !== 'gone');
  const nameOf = (id: number | null) => (id === null ? 'كل المكتبات' : (sections.data?.sections.find((x) => x.id === id)?.displayName ?? sections.data?.sections.find((x) => x.id === id)?.jfName ?? `قسم ${id}`));

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">تحديث المكتبة</h1>
        <p className="text-sm text-muted">
          «فحص» يجعل Jellyfin يبحث في مجلدات الـ NAS عن الملفات الجديدة والمحذوفة (يقرأ فقط ولا يكتب شيئاً)، ثم تُحدَّث الاستراحة. «مزامنة» تحدّث الاستراحة مما يعرفه Jellyfin الآن دون فحص.
        </p>
        <p className="text-sm text-muted">
          الفحص يقرأ مجلدات المكتبات فقط. مجلد جديد على الـ NAS لم يُربط بمكتبة (مجلد سنة جديدة مثلاً) يظهر في{' '}
          <Link to="/admin/nas-folders" className="text-accent underline underline-offset-4">
            مجلدات الـ NAS
          </Link>
          .
        </p>
      </header>

      {s.running ? (
        <div className="space-y-3 rounded-card border border-accent/50 bg-accent/5 p-4" aria-live="polite">
          <p className="font-medium">
            {s.running.phase === 'scan' ? `Jellyfin يفحص الملفات: ${nameOf(s.running.sectionId)}` : `مزامنة الفهرس (${KIND[s.running.kind] ?? s.running.kind})${s.running.sectionId !== null ? `: ${nameOf(s.running.sectionId)}` : ''}`}
          </p>
          <div role="progressbar" aria-label="التقدم" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(s.running.progress)} className="h-2.5 overflow-hidden rounded-full bg-surface-2">
            <div className="h-full rounded-full bg-accent transition-all" style={{ width: `${Math.max(2, Math.min(100, s.running.progress))}%` }} />
          </div>
          <p className="text-sm text-muted">
            {Math.round(s.running.progress)}% · بدأ {when(s.running.startedAt)}. الفحص يستمر في Jellyfin ولو أغلقت هذه الصفحة؛ الفحص الأول لمكتبة كبيرة قد يأخذ ساعات.
          </p>
        </div>
      ) : (
        <p role="status" className="rounded-card border border-line bg-surface px-4 py-3 text-sm">
          لا شيء يعمل الآن. آخر فحص: {when(s.last.scanAt)} · آخر مزامنة: {when(s.last.syncAt)} · آخر مزامنة كاملة: {when(s.last.fullSyncAt)}
        </p>
      )}

      {message && (
        <p role={message.ok ? 'status' : 'alert'} className={`rounded-lg px-4 py-3 text-sm ${message.ok ? 'bg-ok/10 text-ok' : 'bg-danger/10 text-danger'}`}>
          {message.text}
        </p>
      )}

      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={busy} onClick={() => ask.mutate({ path: '/api/admin/scan', body: {}, label: 'فحص كل المكتبات' })} className="rounded-full bg-accent px-5 py-2.5 font-medium text-accent-ink disabled:opacity-50">
          فحص كل المكتبات الآن
        </button>
        <button type="button" disabled={busy} onClick={() => ask.mutate({ path: '/api/admin/sync', body: {}, label: 'مزامنة سريعة' })} className="rounded-full bg-surface-2 px-5 py-2.5 hover:bg-line disabled:opacity-50">
          مزامنة سريعة
        </button>
        <button type="button" disabled={busy} onClick={() => ask.mutate({ path: '/api/admin/sync', body: { full: true }, label: 'مزامنة كاملة' })} className="rounded-full bg-surface-2 px-5 py-2.5 hover:bg-line disabled:opacity-50">
          مزامنة كاملة
        </button>
      </div>

      <section aria-labelledby="libs-title" className="space-y-2">
        <h2 id="libs-title" className="font-medium">
          مكتبة واحدة
        </h2>
        {sections.isPending ? (
          <Spinner />
        ) : (
          <ul className="divide-y divide-line rounded-card border border-line bg-surface">
            {libs.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 px-4 py-2.5">
                <span className="font-medium">{l.displayName ?? l.jfName}</span>
                <span className="text-sm text-muted">
                  {l.itemCount} عمل · آخر مزامنة: {when(l.lastSyncedAt)}
                </span>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => ask.mutate({ path: '/api/admin/scan', body: { sectionId: l.id }, label: `فحص ${l.displayName ?? l.jfName}` })}
                  aria-label={`فحص ${l.displayName ?? l.jfName}`}
                  className="ms-auto rounded-full bg-surface-2 px-4 py-1.5 text-sm hover:bg-line disabled:opacity-40"
                >
                  فحص
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="runs-title" className="space-y-2">
        <h2 id="runs-title" className="font-medium">
          آخر العمليات
        </h2>
        {s.runs.length === 0 ? (
          <p className="text-sm text-faint">لا عمليات بعد.</p>
        ) : (
          <div className="overflow-x-auto rounded-card border border-line">
            <table className="w-full text-sm">
              <thead className="bg-surface text-muted">
                <tr>
                  <th className="px-3 py-2 text-start font-normal">العملية</th>
                  <th className="px-3 py-2 text-start font-normal">البداية</th>
                  <th className="px-3 py-2 text-start font-normal">المدة</th>
                  <th className="px-3 py-2 text-start font-normal">النتيجة</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {s.runs.map((r) => (
                  <tr key={r.runId}>
                    <td className="px-3 py-2">
                      {KIND[r.kind] ?? r.kind}
                      {r.section && <span className="text-muted"> · {r.section}</span>}
                      <span className="block text-xs text-faint">{SOURCE[r.source] ?? r.source}</span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-muted">{when(r.startedAt)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-muted">{r.status === 'running' ? `${Math.round(r.progress ?? 0)}%` : duration(r.startedAt, r.finishedAt)}</td>
                    <td className="px-3 py-2">
                      <span className={STATUS_CLASS[r.status]}>{STATUS[r.status] ?? r.status}</span>
                      {r.kind !== 'jf_scan' && r.status !== 'running' && <span className="text-xs text-muted"> · {r.seen} عملاً، {r.changed} تغيّر، {r.removed} حُذف</span>}
                      {r.message && (
                        <span className="block text-xs text-faint" dir="auto">
                          {r.message}
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </section>
  );
}
