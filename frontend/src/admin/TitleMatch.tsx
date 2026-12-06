// Decision ق-07 — "تصحيح المطابقة" (FR-1608; contract 6.6), inside the correction of a title
// (Reports.tsx, TitleFix).
//
// A film or a series takes its text and its pictures from TMDB, and it is Jellyfin that matches it:
// by the folder's name, taking TMDB's first answer. Two series with alike names get mixed. Here the
// owner sees what the title is matched to now, searches (by the folder's name and the year folder
// it lies in, or by a name and a year of his own, or by a TMDB number), picks the right one and
// confirms; Jellyfin fetches the title again and the portal takes it, without opening Jellyfin.
//
// Nothing is asked of Jellyfin until the box is opened. The correction runs in the background on the
// server: the page asks every 3 seconds while it runs, and shows what was and what is.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { ADMIN_KEY, adminApi } from './api';

export type YearFit = 'same' | 'near' | 'other';
export interface MatchCandidate {
  tmdbId: string;
  name: string;
  year: number | null;
  overview: string | null;
  imageUrl: string | null;
  yearFit: YearFit | null;
  current: boolean;
}
export interface MatchResult {
  status: 'ok' | 'partial' | 'failed';
  message: string;
  tmdbId: string;
  before: { tmdbId: string | null; name: string | null; year: number | null };
  after: { name: string | null; originalTitle: string | null; year: number | null; pictureChanged: boolean } | null;
  synced: boolean;
  at: string;
  by: string | null;
}
export interface MatchInfo {
  supported: boolean;
  reason: string | null;
  kind: string;
  name: string;
  year: number | null;
  library: string;
  jellyfinName: string | null;
  originalTitle: string | null;
  tmdbId: string | null;
  folderName: string | null;
  path: string | null;
  folderYears: { from: number; to: number } | null;
  running: boolean;
  last: MatchResult | null;
}
interface Found {
  query: { name: string | null; year: number | null; tmdbId: string | null };
  candidates: MatchCandidate[];
}

export const MATCH_POLL_MS = 3000;
const input = 'h-10 rounded-lg border border-line bg-surface px-3 text-ink placeholder:text-faint focus:border-accent focus:outline-none';
const small = 'rounded-full bg-surface-2 px-3 py-1 text-sm hover:bg-line disabled:opacity-40';
const primary = 'rounded-full bg-accent px-4 py-1.5 text-sm font-medium text-accent-ink disabled:opacity-50';
const STATUS: Record<MatchResult['status'], { label: string; cls: string }> = {
  ok: { label: 'تم', cls: 'border-ok/40 bg-ok/10' },
  partial: { label: 'تم جزئياً', cls: 'border-warn/40 bg-warn/10' },
  failed: { label: 'لم يتم', cls: 'border-danger/40 bg-danger/10' },
};

const errorText = (e: unknown): string => (e instanceof ApiError && e.message ? e.message : 'حدث خطأ، حاول مرة أخرى.');
const yearsText = (y: { from: number; to: number }): string => (y.from === y.to ? String(y.from) : `${y.from}-${y.to}`);
const named = (name: string | null, year: number | null): string => `«${name ?? 'بلا اسم'}»${year ? ` (${year})` : ''}`;
/** The page of an entry on TMDB's site: series and films are numbered apart. */
export const tmdbPage = (series: boolean, tmdbId: string): string => `https://www.themoviedb.org/${series ? 'tv' : 'movie'}/${tmdbId}`;

function TmdbLink({ series, tmdbId }: { series: boolean; tmdbId: string }) {
  return (
    <a href={tmdbPage(series, tmdbId)} target="_blank" rel="noreferrer" className="text-accent underline">
      <bdi dir="ltr">TMDB {tmdbId}</bdi>
    </a>
  );
}

/** What the title is matched to now, the name Jellyfin searched by, and the year folder. */
function Now({ info, series }: { info: MatchInfo; series: boolean }) {
  const fy = info.folderYears;
  const yearOff = fy !== null && info.tmdbId !== null && info.year !== null && (info.year < fy.from - 1 || info.year > fy.to + 1);
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm" aria-label="المطابقة الحالية">
      <dt className="text-muted">المطابَق الآن:</dt>
      <dd>
        {info.tmdbId === null ? (
          'لا هوية على TMDB: لم يجد Jellyfin له مطابقة.'
        ) : (
          <>
            {named(info.jellyfinName, info.year)}
            {info.originalTitle && info.originalTitle !== info.jellyfinName ? (
              <>
                {' '}
                · الاسم الأصلي: <bdi>{info.originalTitle}</bdi>
              </>
            ) : null}{' '}
            · <TmdbLink series={series} tmdbId={info.tmdbId} />
          </>
        )}
      </dd>
      <dt className="text-muted">اسم المجلد:</dt>
      <dd>
        <bdi>{info.folderName || 'غير معروف'}</bdi>
      </dd>
      <dt className="text-muted">مجلد السنة:</dt>
      <dd>
        {fy ? <bdi dir="ltr">{yearsText(fy)}</bdi> : 'ليس داخل مجلد سنة'}
        {yearOff && <span className="ms-2 text-warn">سنة المطابَق ({info.year}) ليست سنة مجلده: الأرجح أن المطابقة خاطئة.</span>}
      </dd>
    </dl>
  );
}

/** The candidate's picture, from TMDB's own server; said when there is none or the browser cannot reach it. */
function Poster({ url }: { url: string | null }) {
  const [failed, setFailed] = useState(false);
  if (!url || failed) return <div className="grid h-28 w-[4.7rem] shrink-0 place-items-center rounded bg-surface-2 px-1 text-center text-xs text-faint">{url ? 'تعذّر تحميل الصورة' : 'بلا صورة'}</div>;
  return <img src={url} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} className="h-28 w-[4.7rem] shrink-0 rounded bg-surface-2 object-cover" />;
}

function Candidates({ found, series, busy, onPick }: { found: Found; series: boolean; busy: boolean; onPick: (c: MatchCandidate) => void }) {
  if (found.candidates.length === 0) {
    return (
      <p role="status" aria-label="نتيجة البحث" className="text-sm text-warn">
        {found.query.tmdbId
          ? `لا ${series ? 'مسلسل' : 'فيلم'} على TMDB بالرقم ${found.query.tmdbId}. تأكد من أنه رقم ${series ? 'مسلسل (tv) لا فيلم' : 'فيلم (movie) لا مسلسل'}.`
          : 'لا نتائج. جرّب الاسم بلغته الأصلية أو بالإنجليزية، أو احذف السنة، أو اكتب رقم TMDB.'}
      </p>
    );
  }
  return (
    <>
      <p className="text-xs text-faint">Jellyfin لا يذكر لغة العمل الأصلية: ميّز المرشح بصورته وسنته ونبذته، أو افتح صفحته على <bdi dir="ltr">TMDB</bdi>.</p>
      <ul className="space-y-2" aria-label="المرشحون">
      {found.candidates.map((c) => (
        <li key={c.tmdbId} className={`flex gap-3 rounded-lg border p-2 ${c.yearFit === 'same' ? 'border-ok/50' : 'border-line'}`}>
          <Poster url={c.imageUrl} />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="font-medium">
              <bdi>{c.name}</bdi>
              {c.year ? ` (${c.year})` : ''}
              {c.yearFit === 'same' && <span className="ms-2 inline-block whitespace-nowrap rounded-full bg-ok/15 px-2 py-0.5 text-xs text-ok">من سنة المجلد</span>}
              {c.current && <span className="ms-2 inline-block whitespace-nowrap rounded-full bg-warn/15 px-2 py-0.5 text-xs text-warn">المطابَق الآن</span>}
            </p>
            {c.overview && <p className="line-clamp-3 text-xs text-muted">{c.overview}</p>}
            <p className="flex flex-wrap items-center gap-3 text-xs">
              <TmdbLink series={series} tmdbId={c.tmdbId} />
              <button type="button" className={small} disabled={busy} aria-label={`اختر ${c.name}${c.year ? ` (${c.year})` : ''}، رقم ${c.tmdbId}`} onClick={() => onPick(c)}>
                {c.current ? 'أعد جلب بياناته' : 'اختر هذا'}
              </button>
            </p>
          </div>
        </li>
      ))}
      </ul>
    </>
  );
}

export function MatchResultCard({ result, titleId, visible }: { result: MatchResult; titleId: string; visible: boolean }) {
  const s = STATUS[result.status];
  return (
    <div role="status" aria-label="نتيجة تصحيح المطابقة" className={`space-y-1 rounded-lg border p-3 text-sm ${s.cls}`}>
      <p className="font-medium">
        {s.label}: <span className="font-normal">{result.message}</span>
      </p>
      <p className="text-xs text-muted">
        كان: {result.before.tmdbId === null ? 'بلا هوية' : <>{named(result.before.name, result.before.year)} · <bdi dir="ltr">TMDB {result.before.tmdbId}</bdi></>}
      </p>
      {result.after && (
        <p className="text-xs text-muted">
          صار: {named(result.after.name, result.after.year)}
          {result.after.originalTitle && result.after.originalTitle !== result.after.name ? (
            <>
              {' '}
              (<bdi>{result.after.originalTitle}</bdi>)
            </>
          ) : null}{' '}
          · <bdi dir="ltr">TMDB {result.tmdbId}</bdi> · {result.after.pictureChanged ? 'الصورة تغيّرت' : 'الصورة لم تتغير'}
        </p>
      )}
      {visible && (
        <p className="text-xs">
          <a href={`/title/${titleId}`} target="_blank" rel="noreferrer" className="text-accent underline">
            افتح صفحة العمل كما يراها المشترك
          </a>
        </p>
      )}
    </div>
  );
}

function Body({ id, visible }: { id: string; visible: boolean }) {
  const qc = useQueryClient();
  const key = [ADMIN_KEY, 'title-match', id];
  const q = useQuery({
    queryKey: key,
    queryFn: () => adminApi.get<MatchInfo>(`/api/admin/titles/${id}/match`),
    refetchInterval: (query) => (query.state.data?.running ? MATCH_POLL_MS : false),
  });
  const [name, setName] = useState<string | null>(null);
  const [year, setYear] = useState<string | null>(null);
  const [number, setNumber] = useState('');
  const [picked, setPicked] = useState<MatchCandidate | null>(null);
  const search = useMutation({ mutationFn: (body: Record<string, unknown>) => adminApi.post<Found>(`/api/admin/titles/${id}/match/search`, body) });
  const apply = useMutation({
    mutationFn: (tmdbId: string) => adminApi.post<{ started: boolean }>(`/api/admin/titles/${id}/match`, { tmdbId }),
    onSuccess: () => {
      setPicked(null);
      search.reset();
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: key }),
  });

  // when a correction ends, the title above (its year, its picture) is read again
  const running = q.data?.running ?? false;
  const was = useRef(false);
  useEffect(() => {
    if (was.current && !running) void qc.invalidateQueries({ queryKey: [ADMIN_KEY, 'title', id] });
    was.current = running;
  }, [running, qc, id]);

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const info = q.data;
  if (!info.supported) return <p className="text-sm text-muted">{info.reason}</p>;

  const series = info.kind === 'series';
  const fy = info.folderYears;
  const nameValue = name ?? info.folderName ?? '';
  const yearValue = year ?? (fy && fy.from === fy.to ? String(fy.from) : '');
  const yearOk = yearValue.trim() === '' || /^(19|20)\d{2}$/.test(yearValue.trim());
  const numberOk = /^\d{1,10}$/.test(number.trim());
  const busy = info.running || apply.isPending || search.isPending;

  const byName = (e: FormEvent) => {
    e.preventDefault();
    setPicked(null);
    search.mutate({ ...(nameValue.trim() ? { name: nameValue.trim() } : {}), year: yearValue.trim() ? Number(yearValue.trim()) : null });
  };
  const byNumber = (e: FormEvent) => {
    e.preventDefault();
    setPicked(null);
    search.mutate({ tmdbId: number.trim() });
  };

  return (
    <div className="space-y-3">
      <Now info={info} series={series} />

      {info.running ? (
        <p role="status" aria-label="تصحيح المطابقة جارٍ" className="flex items-center gap-3 rounded-lg border border-line p-3 text-sm">
          <span className="size-5 shrink-0 animate-spin rounded-full border-2 border-line border-t-accent" aria-hidden="true" />
          <span>Jellyfin يجلب بيانات العمل وصوره من جديد، ثم تأخذها البوابة. المسلسل الطويل يأخذ دقائق. يجري على السيرفر: لك أن تترك الصفحة وتعود.</span>
        </p>
      ) : (
        info.last && <MatchResultCard result={info.last} titleId={id} visible={visible} />
      )}

      <form aria-label="ابحث عن المطابقة الصحيحة" className="flex flex-wrap items-end gap-2" onSubmit={byName}>
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-xs text-muted">
          الاسم (اسم المجلد، أو اكتب اسمه الأصلي)
          <input aria-label="اسم البحث" value={nameValue} maxLength={200} disabled={busy} onChange={(e) => setName(e.target.value)} className={input} />
        </label>
        <label className="flex w-28 flex-col gap-1 text-xs text-muted">
          السنة
          <input aria-label="سنة البحث" dir="ltr" inputMode="numeric" value={yearValue} maxLength={4} placeholder="بلا سنة" disabled={busy} onChange={(e) => setYear(e.target.value)} className={input} />
        </label>
        <button type="submit" className={primary} disabled={busy || !nameValue.trim() || !yearOk}>
          ابحث في <bdi dir="ltr">TMDB</bdi>
        </button>
      </form>
      {!yearOk && <p className="text-xs text-warn">السنة أربعة أرقام، أو اتركها فارغة.</p>}
      <form aria-label="برقم TMDB مباشرة" className="flex flex-wrap items-end gap-2" onSubmit={byNumber}>
        <label className="flex w-44 flex-col gap-1 text-xs text-muted">
          أو رقم TMDB مباشرة
          <input aria-label="رقم TMDB" dir="ltr" inputMode="numeric" value={number} maxLength={10} placeholder="مثل 12345" disabled={busy} onChange={(e) => setNumber(e.target.value)} className={input} />
        </label>
        <button type="submit" className={small} disabled={busy || !numberOk}>
          اعرض هذا الرقم
        </button>
        <span className="text-xs text-faint">
          الرقم في عنوان صفحته على TMDB بعد <bdi dir="ltr">{series ? '/tv/' : '/movie/'}</bdi>
        </span>
      </form>

      {search.isPending && <Spinner label="يبحث في TMDB عبر Jellyfin…" />}
      {search.isError && (
        <p role="alert" className="text-sm text-danger">
          {errorText(search.error)}
        </p>
      )}
      {apply.isError && (
        <p role="alert" className="text-sm text-danger">
          {errorText(apply.error)}
        </p>
      )}

      {picked && !info.running && (
        <div role="group" aria-label="تأكيد التصحيح" className="space-y-2 rounded-lg border border-accent/50 bg-accent/5 p-3 text-sm">
          <p>
            سيأخذ «{info.name}» بياناته وصوره من {named(picked.name, picked.year)} · <bdi dir="ltr">TMDB {picked.tmdbId}</bdi> بدل الحالية.
            {series ? ' تتغير صورته ونبذته وسنته وتقييمه وتصنيفاته ونبذات حلقاته. اسمه في البوابة يبقى اسم مجلده، وحلقاته بأرقام ملفاتها.' : ' تتغير صورته ونبذته وسنته وتقييمه وتصنيفاته.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={primary} disabled={apply.isPending} onClick={() => apply.mutate(picked.tmdbId)}>
              تأكيد التصحيح
            </button>
            <button type="button" className={small} disabled={apply.isPending} onClick={() => setPicked(null)}>
              إلغاء
            </button>
          </div>
        </div>
      )}

      {search.data && !search.isPending && !picked && <Candidates found={search.data} series={series} busy={busy} onPick={setPicked} />}
    </div>
  );
}

/** Folded until asked for: opening it is what asks Jellyfin. visible: the subscribers see the title (its page can be linked). */
export function TitleMatch({ id, visible }: { id: string; visible: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="rounded-lg border border-line p-3" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">تصحيح المطابقة (بيانات العمل وصورته من الإنترنت)</summary>
      {open && (
        <div className="mt-3">
          <Body id={id} visible={visible} />
        </div>
      )}
    </details>
  );
}
