// Decision ق-09 (T127) — "المحتوى الراكد وتوفير المساحة" (contract 6.10).
//
// Two lists for the owner, to find room on the NAS:
//   المحتوى الراكد   the films, series and clips nobody watches, the largest first: the room each
//                    takes, its viewings, when it was added, and its path to copy. Narrowed by
//                    library or share, by how stale, and by a grace for what was just added.
//                    Above the list: the room everything that matches would free.
//   المكررات         the works that are on the NAS more than once, each copy with its size, path
//                    and viewings.
// A report only: nothing here deletes or moves anything. The owner copies a path and deletes on
// the NAS himself, then "تحديث المكتبة" tells the catalogue.
//
// Sizes are measured in the background and kept (the nightly run, or "تحديث الأحجام"); until a title
// is measured its size is an estimate from the catalogue, and the page says so. Everything chosen
// is in the address, so a reload or the back button keeps it.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { count, counted, fileSize, yearSpan, yearsText, type CountForms } from '../lib/format';
import { ADMIN_KEY, adminApi } from './api';

// ---- what the backend answers (contract 6.10) ----
export type SizeState = 'estimated' | 'measured' | 'partial' | 'missing';
export interface SizesInfo {
  /** false: this backend runs without the measuring (the page shows what is there). */
  available: boolean;
  counts: Record<SizeState, number>;
  running: { runId: number; startedAt: string; total: number; done: number } | null;
  last: { runId: number; source: 'nightly' | 'admin'; status: string; startedAt: string; finishedAt: string | null; total: number; done: number; bytes: number; message: string | null } | null;
}
interface Choices {
  sections: { id: number; name: string; status: string; titles: number; bytes: number }[];
  shares: { share: string; titles: number; bytes: number }[];
  viewsSince: string | null;
  sizes: SizesInfo;
}
export interface StaleItem {
  id: string;
  name: string;
  kind: 'movie' | 'series' | 'video';
  year: number | null;
  latestYear: number | null;
  section: { id: number; name: string; status: string };
  seasonCount: number | null;
  episodeCount: number | null;
  unit: 'folder' | 'files';
  path: string;
  share: string;
  bytes: number;
  files: number;
  sizeState: SizeState;
  measuredAt: string | null;
  views: number;
  lastViewAt: string | null;
  addedAt: string;
}
export interface StaleData extends Choices {
  items: StaleItem[];
  total: number;
  nextOffset: number | null;
  totalBytes: number;
  estimated: number;
  missing: number;
  generatedAt: string;
}
export interface DupCopy {
  id: string;
  name: string;
  year: number | null;
  latestYear: number | null;
  section: { id: number; name: string; status: string };
  quality: string | null;
  unit: 'folder' | 'files' | null;
  path: string | null;
  share: string | null;
  bytes: number | null;
  files: number | null;
  sizeState: SizeState | null;
  seasonCount: number | null;
  episodeCount: number | null;
  sharedEpisodes: number | null;
  views: number;
  lastViewAt: string | null;
  addedAt: string;
}
export interface DupGroup {
  kind: 'movie' | 'series';
  name: string;
  reason: 'tmdb' | 'name' | 'versions';
  parts: boolean;
  tmdbId: string | null;
  copies: DupCopy[];
  totalBytes: number;
  extraBytes: number;
}
export interface DupData extends Choices {
  groups: DupGroup[];
  total: number;
  extraBytes: number;
  partsGroups: number;
}

// ---- words ----
const TITLES: CountForms = { none: 'لا أعمال', one: 'عمل واحد', two: 'عملان', few: 'أعمال', many: 'عملاً', unit: 'عمل' };
const VIEWS: CountForms = { none: 'لم يُشاهد', one: 'مشاهدة واحدة', two: 'مشاهدتان', few: 'مشاهدات', many: 'مشاهدة', unit: 'مشاهدة' };
const FILES: CountForms = { none: 'لا ملفات', one: 'ملف واحد', two: 'ملفان', few: 'ملفات', many: 'ملفاً', unit: 'ملف' };
const EPISODES: CountForms = { none: 'لا حلقات', one: 'حلقة واحدة', two: 'حلقتان', few: 'حلقات', many: 'حلقة', unit: 'حلقة' };
const KIND: Record<string, string> = { movie: 'فيلم', series: 'مسلسل', video: 'مقطع' };
export const STATES = [
  { value: 'stale', label: 'لم يُشاهد أبداً، أو لم يُشاهد منذ المدة' },
  { value: 'never', label: 'لم يُشاهد أبداً' },
  { value: 'older', label: 'شوهد ثم تُرك منذ المدة' },
  { value: 'all', label: 'كل الأعمال' },
] as const;
type StaleState = (typeof STATES)[number]['value'];
export const SORTS = [
  { value: 'size', label: 'الأكبر حجماً' },
  { value: 'last', label: 'الأقدم مشاهدةً' },
  { value: 'views', label: 'الأقل مشاهدةً' },
  { value: 'added', label: 'الأقدم إضافةً' },
  { value: 'name', label: 'الاسم' },
] as const;
type Sort = (typeof SORTS)[number]['value'];
export const REASON: Record<DupGroup['reason'], string> = { tmdb: 'رقم TMDB نفسه', name: 'الاسم نفسه', versions: 'عدة نسخ للفيلم نفسه' };
const SIZE_NOTE: Record<SizeState, string> = {
  measured: '',
  estimated: 'تقديري',
  partial: 'على الأقل',
  missing: 'غير موجود على الـ NAS',
};
const SIZE_ABOUT: Record<SizeState, string> = {
  measured: 'قيس من ملفاته على الـ NAS.',
  estimated: 'من الفهرس: مجموع أحجام الملفات التي قرأها Jellyfin. يُقاس في التحديث التالي للأحجام.',
  partial: 'بعض ملفاته أو مجلداته لم يُقرأ؛ الحجم الحقيقي هذا أو أكثر.',
  missing: 'لم نجده في مساره: حُذف أو نُقل، والفهرس لم يتحدّث بعد.',
};
export const PAGE = 50;
export const DEFAULT_N = 90;
export const DEFAULT_GRACE = 30;
const MAX_DAYS = 3650;

const day = (iso: string): string => new Date(iso).toLocaleDateString('ar', { timeZone: 'Asia/Aden', numberingSystem: 'latn', day: 'numeric', month: 'long', year: 'numeric' });
const dayTime = (iso: string): string =>
  new Date(iso).toLocaleString('ar', { timeZone: 'Asia/Aden', numberingSystem: 'latn', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit' });
const size = (bytes: number | null): string => fileSize(bytes) || '—';
const whole = (v: string | null, min: number, max: number): number | null => (v !== null && /^\d{1,5}$/.test(v) && Number(v) >= min && Number(v) <= max ? Number(v) : null);

/** Puts a path where Ctrl+V finds it; false when the browser refuses both ways. */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // an address that is not "secure" (http://192.168…): the older way below
  }
  try {
    const box = document.createElement('textarea');
    box.value = text;
    box.setAttribute('readonly', '');
    box.style.position = 'fixed';
    box.style.opacity = '0';
    document.body.appendChild(box);
    box.select();
    const ok = document.execCommand('copy');
    box.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * The path as it is on the NAS, with its button. Each folder name stands by itself, left to
 * right, so an Arabic name between two others never turns the order of the folders round.
 */
function PathCell({ path, label }: { path: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async () => {
    const ok = await copyText(path);
    setState(ok ? 'copied' : 'failed');
    if (ok) window.setTimeout(() => setState('idle'), 2500);
  };
  return (
    // the button under the path, at the side the eye starts from: a wide table never pushes it out of sight
    <div className="flex flex-col items-start gap-1.5">
      <span dir="ltr" title={path} className="w-full select-all text-start text-xs text-muted [overflow-wrap:anywhere]">
        {path.split('\\').map((part, i) => (
          // (the two empty parts before the host give the "\\\\" a path on the NAS starts with)
          <span key={i}>
            {/* a long path goes to the next line at a folder's edge, not in the middle of a name */}
            {i > 2 && <wbr />}
            {i > 0 && '\\'}
            <bdi>{part}</bdi>
          </span>
        ))}
      </span>
      <button type="button" onClick={() => void copy()} aria-label={`نسخ مسار ${label}`} className="shrink-0 rounded-full bg-surface-2 px-3 py-1 text-xs hover:bg-line">
        {state === 'copied' ? 'نُسخ ✓' : 'نسخ المسار'}
      </button>
      {state === 'failed' && (
        <span role="alert" className="text-xs text-danger">
          تعذّر النسخ؛ حدّد المسار وانسخه بيدك.
        </span>
      )}
    </div>
  );
}

function SizeCell({ bytes, state }: { bytes: number | null; state: SizeState | null }) {
  const note = state ? SIZE_NOTE[state] : '';
  return (
    <span title={state ? SIZE_ABOUT[state] : undefined} className="whitespace-nowrap">
      {state === 'missing' ? <span className="text-danger">{note}</span> : <span className="font-medium">{size(bytes)}</span>}
      {note && state !== 'missing' && <span className="ms-1.5 rounded bg-surface-2 px-1.5 py-0.5 text-xs text-muted">{note}</span>}
    </span>
  );
}

function Years({ t }: { t: { year: number | null; latestYear: number | null } }) {
  const span = yearSpan(t);
  if (!span) return null;
  return span.to === null ? <> · {yearsText(span)}</> : <> · <span dir="ltr">{yearsText(span)}</span></>;
}

// ---------------------------------------------------------------- the sizes: measured when, and the button
function SizesBar({ sizes }: { sizes: SizesInfo }) {
  const client = useQueryClient();
  const start = useMutation({
    mutationFn: () => adminApi.post<{ runId: number }>('/api/admin/stale/sizes', {}),
    onSettled: () => void client.invalidateQueries({ queryKey: [ADMIN_KEY, 'stale'] }),
  });
  const c = sizes.counts;
  const all = c.measured + c.partial + c.missing + c.estimated;
  const run = sizes.running;
  return (
    <section aria-labelledby="sizes-title" className="space-y-2 rounded-card border border-line bg-surface px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 id="sizes-title" className="font-medium">
          الأحجام
        </h2>
        <p className="text-sm text-muted">
          {all === 0 ? 'لا أعمال على الـ NAS في الفهرس بعد.' : `قيس ${count(c.measured + c.partial + c.missing)} من ${counted(all, TITLES)}`}
          {c.estimated > 0 && `، و${count(c.estimated)} بحجم تقديري من الفهرس`}
          {c.missing > 0 && `، و${count(c.missing)} غير موجود في مساره`}
          {all > 0 && '.'}
        </p>
        {sizes.available && (
          <button type="button" disabled={run !== null || start.isPending} onClick={() => start.mutate()} className="ms-auto rounded-full bg-accent px-4 py-1.5 text-sm font-medium text-accent-ink disabled:opacity-50">
            {run ? 'يُقاس الآن…' : 'تحديث الأحجام'}
          </button>
        )}
      </div>
      {run && (
        <p role="status" className="text-sm">
          يُقاس الآن: {count(run.done)} من {count(run.total)}. الصفحة تعمل أثناء القياس، والأرقام تتحدث وحدها.
        </p>
      )}
      {!run && sizes.last && (
        <p className="text-xs text-faint">
          آخر قياس {sizes.last.source === 'nightly' ? 'ليلي' : 'من اللوحة'}: {dayTime(sizes.last.finishedAt ?? sizes.last.startedAt)}،{' '}
          {sizes.last.status === 'ok' ? `اكتمل (${count(sizes.last.done)} عملاً)` : sizes.last.status === 'partial' ? `لم يكتمل: ${count(sizes.last.done)} من ${count(sizes.last.total)}، ويُكمل في القياس التالي` : sizes.last.status === 'interrupted' ? 'قطعه توقف الخلفية' : 'فشل: لم يجب الـ NAS'}
          .
        </p>
      )}
      {!run && !sizes.last && sizes.available && <p className="text-xs text-faint">لم تُقَس الأحجام بعد: الأرقام تقدير من الفهرس. القياس يجري كل ليلة بعد تحديث المكتبة، أو الآن بالزر.</p>}
      {start.isError && (
        <p role="alert" className="text-sm text-danger">
          {start.error instanceof ApiError ? start.error.message : 'تعذّر بدء القياس.'}
        </p>
      )}
    </section>
  );
}

/** Since when "watched" means anything, said once above both lists. */
function ViewsNote({ since, days, now }: { since: string | null; days: number | null; now?: string }) {
  if (since === null) {
    return (
      <p role="note" className="rounded-card border border-line bg-surface px-4 py-2 text-sm text-muted">
        لم تُسجَّل أي مشاهدة بعد، فكل الأعمال «لم تُشاهد». انتظر حتى يمتلئ السجل قبل أن تحكم.
      </p>
    );
  }
  const age = now ? Math.floor((new Date(now).getTime() - new Date(since).getTime()) / 86_400_000) : null;
  return (
    <p role="note" className="rounded-card border border-line bg-surface px-4 py-2 text-sm text-muted">
      المشاهدات تُعدّ منذ <strong className="text-ink">{day(since)}</strong> (ما تعدّه البوابة، لا Jellyfin). «لم يُشاهد أبداً» معناها: منذ ذلك اليوم.
      {days !== null && age !== null && days > age && <strong className="text-ink"> المدة التي اخترتها أطول من عمر السجل ({count(Math.max(age, 0))} يوماً): لا يُعرف ما شوهد قبله.</strong>}
    </p>
  );
}

// ---------------------------------------------------------------- the page
export default function Stale() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') === 'dups' ? 'dups' : 'stale';
  const change = (next: Record<string, string | null>, keepPage = false) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(next)) {
      if (v === null || v === '') p.delete(k);
      else p.set(k, v);
    }
    if (!keepPage) p.delete('offset');
    setParams(p, { replace: true });
  };
  const chip = (on: boolean) => `rounded-full px-4 py-1.5 text-sm ${on ? 'bg-accent font-medium text-accent-ink' : 'bg-surface-2 hover:bg-line'}`;

  return (
    <section className="space-y-5">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">المحتوى الراكد وتوفير المساحة</h1>
        <p className="text-sm text-muted">
          تقرير للقراءة فقط: لا شيء يُحذف من هنا. انسخ المسار، واحذف بنفسك على الـ NAS، ثم «<Link to="/admin/scan" className="text-accent underline underline-offset-4">تحديث المكتبة</Link>» ليعرف الفهرس.
        </p>
      </header>
      <div className="flex flex-wrap gap-2" role="group" aria-label="القائمة">
        <button type="button" aria-pressed={tab === 'stale'} onClick={() => change({ tab: null })} className={chip(tab === 'stale')}>
          المحتوى الراكد
        </button>
        <button type="button" aria-pressed={tab === 'dups'} onClick={() => change({ tab: 'dups' })} className={chip(tab === 'dups')}>
          المكررات
        </button>
      </div>
      {tab === 'stale' ? <StaleTab params={params} change={change} /> : <DupsTab params={params} change={change} />}
    </section>
  );
}

interface TabProps {
  params: URLSearchParams;
  change: (next: Record<string, string | null>, keepPage?: boolean) => void;
}
const field = 'h-9 rounded-full border border-line bg-surface px-3 text-sm text-ink focus:border-accent focus:outline-none';

/** The library and the share, shared by both lists. */
function Where({ data, params, change }: TabProps & { data: Choices }) {
  return (
    <>
      <label className="flex items-center gap-2 text-sm">
        <span className="text-muted">المكتبة</span>
        <select aria-label="المكتبة" value={params.get('section') ?? ''} onChange={(e) => change({ section: e.target.value })} className={field}>
          <option value="">كل المكتبات</option>
          {data.sections.map((s) => (
            <option key={s.id} value={String(s.id)}>{`${s.name} (${size(s.bytes)})`}</option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2 text-sm">
        <span className="text-muted">القرص</span>
        <select aria-label="القرص" value={params.get('share') ?? ''} onChange={(e) => change({ share: e.target.value })} className={field}>
          <option value="">كل الأقراص</option>
          {data.shares.map((s) => (
            <option key={s.share} value={s.share}>{`${s.share} (${size(s.bytes)})`}</option>
          ))}
        </select>
      </label>
    </>
  );
}

function StaleTab({ params, change }: TabProps) {
  const state = (STATES.find((s) => s.value === params.get('state'))?.value ?? 'stale') as StaleState;
  const unit = params.get('unit') === 'm' ? 'm' : 'd';
  const n = whole(params.get('n'), 1, MAX_DAYS) ?? (unit === 'm' ? 3 : DEFAULT_N);
  const days = Math.min(n * (unit === 'm' ? 30 : 1), MAX_DAYS);
  const grace = whole(params.get('grace'), 0, MAX_DAYS) ?? DEFAULT_GRACE;
  const sort = (SORTS.find((s) => s.value === params.get('sort'))?.value ?? 'size') as Sort;
  const offset = whole(params.get('offset'), 0, 99_999) ?? 0;
  const section = whole(params.get('section'), 1, 99_999);
  const share = params.get('share');
  const usesDays = state === 'stale' || state === 'older';
  // looking for what to remove: the fewest viewings and the oldest additions first; the rest as the backend orders them
  const query = { state, days, grace, sort, ...(sort === 'views' || sort === 'added' ? { order: 'asc' } : {}), ...(section ? { section } : {}), ...(share ? { share } : {}), offset, limit: PAGE };

  const q = useQuery({
    queryKey: [ADMIN_KEY, 'stale', 'list', query],
    queryFn: () => adminApi.get<StaleData>('/api/admin/stale', { query }),
    staleTime: 0,
    placeholderData: (prev) => prev,
    // while sizes are measured the numbers move
    refetchInterval: (x) => (x.state.data?.sizes.running ? 3000 : false),
  });

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  return (
    <div className="space-y-4">
      <ViewsNote since={d.viewsSince} days={usesDays ? days : null} now={d.generatedAt} />
      <SizesBar sizes={d.sizes} />

      <div role="group" aria-label="الفلاتر" className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-card border border-line bg-surface px-4 py-3">
        <Where data={d} params={params} change={change} />
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted">الركود</span>
          <select aria-label="حالة الركود" value={state} onChange={(e) => change({ state: e.target.value === 'stale' ? null : e.target.value })} className={field}>
            {STATES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
        {usesDays && (
          <div className="flex items-center gap-2 text-sm">
            <label htmlFor="stale-n" className="text-muted">
              المدة: أكثر من
            </label>
            <input id="stale-n" type="number" inputMode="numeric" min={1} max={unit === 'm' ? 120 : MAX_DAYS} value={n} onChange={(e) => whole(e.target.value, 1, MAX_DAYS) !== null && change({ n: e.target.value })} className={`${field} w-24`} />
            {/* 90 days are 3 months and back; a number that is no whole count of months is kept as it was written ("4" days -> "4" months) */}
            <select aria-label="وحدة المدة" value={unit} onChange={(e) => change({ unit: e.target.value === 'm' ? 'm' : null, n: e.target.value === 'm' ? String(days % 30 === 0 ? days / 30 : Math.min(n, 120)) : String(days) })} className={field}>
              <option value="d">يوماً</option>
              <option value="m">شهراً</option>
            </select>
          </div>
        )}
        <div className="flex flex-wrap items-center gap-2 text-sm" role="group" aria-label="فترة السماح للمضاف حديثاً">
          <label htmlFor="stale-grace" className="text-muted">
            استبعد ما أُضيف خلال آخر
          </label>
          <input id="stale-grace" type="number" inputMode="numeric" min={0} max={MAX_DAYS} value={grace} onChange={(e) => whole(e.target.value, 0, MAX_DAYS) !== null && change({ grace: e.target.value })} className={`${field} w-24`} />
          <span className="text-muted">يوماً</span>
          {[30, 60, 90].map((g) => (
            <button key={g} type="button" aria-pressed={grace === g} onClick={() => change({ grace: g === DEFAULT_GRACE ? null : String(g) })} className={`rounded-full px-3 py-1 text-xs ${grace === g ? 'bg-ink text-bg' : 'border border-line text-muted hover:text-ink'}`}>
              {g}
            </button>
          ))}
          <button type="button" aria-pressed={grace === 0} onClick={() => change({ grace: '0' })} className={`rounded-full px-3 py-1 text-xs ${grace === 0 ? 'bg-ink text-bg' : 'border border-line text-muted hover:text-ink'}`}>
            بلا استبعاد
          </button>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <span className="text-muted">الترتيب</span>
          <select aria-label="الترتيب" value={sort} onChange={(e) => change({ sort: e.target.value === 'size' ? null : e.target.value })} className={field}>
            {SORTS.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      <section aria-labelledby="total-title" className="rounded-card border border-accent/40 bg-surface px-4 py-4">
        <h2 id="total-title" className="text-sm text-muted">
          إجمالي المساحة القابلة للتوفير
        </h2>
        <p className="text-3xl font-bold">{d.total === 0 ? '—' : size(d.totalBytes)}</p>
        <p className="text-sm text-muted">
          {d.total === 0 ? 'لا أعمال بهذه الشروط.' : `في ${counted(d.total, TITLES)} تطابق هذه الشروط.`}
          {d.estimated > 0 && ` منها ${count(d.estimated)} بحجم تقديري لم يُقَس بعد.`}
          {d.missing > 0 && ` و${count(d.missing)} غير موجود في مساره (لا يُحسب).`}
        </p>
      </section>

      {d.items.length > 0 && (
        <>
          <div className="overflow-x-auto rounded-card border border-line">
            <table className="w-full text-sm">
              <thead className="bg-surface text-muted">
                <tr>
                  <th className="px-3 py-2 text-start font-normal">العمل والمكتبة</th>
                  <th className="px-3 py-2 text-start font-normal">الحجم على الـ NAS</th>
                  <th className="px-3 py-2 text-start font-normal">المشاهدات</th>
                  <th className="px-3 py-2 text-start font-normal">آخر مشاهدة</th>
                  <th className="px-3 py-2 text-start font-normal">أُضيف</th>
                  <th className="px-3 py-2 text-start font-normal">المسار على الـ NAS</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {d.items.map((t) => (
                  <tr key={t.id} className="align-top">
                    <td className="min-w-40 px-3 py-2">
                      <Link to={`/title/${t.id}`} className="font-medium hover:text-accent">
                        {t.name}
                      </Link>
                      <span className="block text-xs text-faint">
                        {KIND[t.kind] ?? t.kind}
                        <Years t={t} />
                        {t.kind === 'series' && t.episodeCount ? ` · ${counted(t.episodeCount, EPISODES)}` : ''} · {t.section.name}
                        {t.section.status !== 'active' && ' (غير ظاهر)'}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      <SizeCell bytes={t.bytes} state={t.sizeState} />
                      <span className="block text-xs text-faint">{t.unit === 'folder' ? `المجلد كله: ${counted(t.files, FILES)}` : counted(t.files, FILES)}</span>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2">{t.views === 0 ? '0' : counted(t.views, VIEWS)}</td>
                    <td className="whitespace-nowrap px-3 py-2">{t.lastViewAt ? day(t.lastViewAt) : <span className="text-muted">لم يُشاهد أبداً</span>}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-muted">{day(t.addedAt)}</td>
                    <td className="min-w-56 max-w-sm px-3 py-2">
                      <PathCell path={t.path} label={t.name} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <nav aria-label="الصفحات" className="flex items-center justify-between gap-3 text-sm">
            <button type="button" disabled={offset === 0} onClick={() => change({ offset: offset - PAGE > 0 ? String(offset - PAGE) : null }, true)} className="rounded-full bg-surface-2 px-4 py-1.5 disabled:opacity-40">
              السابق
            </button>
            <span className="text-muted">
              {count(offset + 1)}–{count(offset + d.items.length)} من {count(d.total)}
            </span>
            <button type="button" disabled={d.nextOffset === null} onClick={() => change({ offset: String(d.nextOffset) }, true)} className="rounded-full bg-surface-2 px-4 py-1.5 disabled:opacity-40">
              التالي
            </button>
          </nav>
        </>
      )}
    </div>
  );
}

function DupsTab({ params, change }: TabProps) {
  const section = whole(params.get('section'), 1, 99_999);
  const share = params.get('share');
  const query = { ...(section ? { section } : {}), ...(share ? { share } : {}) };
  const q = useQuery({
    queryKey: [ADMIN_KEY, 'stale', 'dups', query],
    queryFn: () => adminApi.get<DupData>('/api/admin/stale/duplicates', { query }),
    staleTime: 0,
    placeholderData: (prev) => prev,
    refetchInterval: (x) => (x.state.data?.sizes.running ? 3000 : false),
  });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const sure = d.total - d.partsGroups;
  return (
    <div className="space-y-4">
      <ViewsNote since={d.viewsSince} days={null} />
      <SizesBar sizes={d.sizes} />
      <div role="group" aria-label="الفلاتر" className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-card border border-line bg-surface px-4 py-3">
        <Where data={d} params={params} change={change} />
      </div>

      <section aria-labelledby="extra-title" className="rounded-card border border-accent/40 bg-surface px-4 py-4">
        <h2 id="extra-title" className="text-sm text-muted">
          ما تأخذه النسخ الزائدة
        </h2>
        <p className="text-3xl font-bold">{sure === 0 ? '—' : size(d.extraBytes)}</p>
        <p className="text-sm text-muted">
          {d.total === 0 ? 'لا أعمال مكررة.' : `${counted(sure, TITLES)} بأكثر من نسخة: هذا ما يتحرر إن أبقيت أكبر نسخة من كل عمل.`}
          {d.partsGroups > 0 && ` و${counted(d.partsGroups, TITLES)} في آخر القائمة الأرجح أنها أجزاء لا نسخ، ولم تُحسب.`}
          {d.total > d.groups.length && ` تظهر أول ${count(d.groups.length)}.`}
        </p>
      </section>

      <ul className="space-y-3">
        {d.groups.map((g) => (
          <li key={`${g.reason}|${g.copies.map((c) => `${c.id}${c.path ?? ''}`).join('|')}`}>
            <section aria-label={g.name} className="space-y-2 rounded-card border border-line bg-surface px-4 py-3">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <h3 className="font-medium">{g.name}</h3>
                <span className="text-xs text-faint">
                  {KIND[g.kind] ?? g.kind} · {counted(g.copies.length, { none: '', one: 'نسخة واحدة', two: 'نسختان', few: 'نسخ', many: 'نسخة', unit: 'نسخة' })} · {REASON[g.reason]}
                  {g.tmdbId && g.reason === 'tmdb' && (
                    <>
                      {' '}
                      <span dir="ltr">({g.tmdbId})</span>
                    </>
                  )}
                </span>
                {g.parts ? (
                  <span className="rounded bg-surface-2 px-2 py-0.5 text-xs">أجزاء على الأرجح، لا نسخ</span>
                ) : (
                  <span className="ms-auto text-sm">
                    الزائد: <strong>{size(g.extraBytes)}</strong>
                  </span>
                )}
              </div>
              {g.kind === 'series' && (
                <p role="note" className="text-xs text-muted">
                  {g.parts
                    ? 'لا حلقة مشتركة بين هذه المجلدات: مسلسل واحد وُضع كل جزء منه في مجلد (مجلد لكل سنة مثلاً). لا تحذف شيئاً منها على أنه مكرر.'
                    : 'مسلسل: قد تكون «النسخ» أجزاء مختلفة رُقّمت حلقاتها بالأرقام نفسها. قارن مجلد السنة وعدد الحلقات قبل أي حذف.'}
                </p>
              )}
              <ul className="divide-y divide-line">
                {g.copies.map((c, i) => (
                  <li key={`${c.id}|${c.path ?? i}`} className="space-y-1 py-2">
                    <p className="flex flex-wrap items-baseline gap-x-3 text-sm">
                      <SizeCell bytes={c.bytes} state={g.reason === 'versions' ? 'measured' : c.sizeState} />
                      <span className="text-muted">
                        {c.section.name}
                        {c.section.status !== 'active' && ' (غير ظاهر)'}
                        {g.reason !== 'versions' && c.name !== g.name && ` · ${c.name}`}
                        <Years t={c} />
                        {c.quality && (
                          <>
                            {' · '}
                            <span dir="ltr">{c.quality}</span>
                          </>
                        )}
                        {c.episodeCount !== null && ` · ${counted(c.episodeCount, EPISODES)}`}
                        {c.sharedEpisodes !== null && !g.parts && ` (${count(c.sharedEpisodes)} منها في نسخة أخرى)`}
                      </span>
                      <span className="text-muted">
                        {c.views === 0 ? 'لم يُشاهد' : `${counted(c.views, VIEWS)}، آخرها ${c.lastViewAt ? day(c.lastViewAt) : ''}`}
                        {g.reason === 'versions' && i === 0 && c.views > 0 && ' (للفيلم كله)'}
                      </span>
                    </p>
                    {c.path ? <PathCell path={c.path} label={`${c.name}، ${c.section.name}`} /> : <p className="text-xs text-faint">ليس له ملف على الـ NAS في الفهرس.</p>}
                  </li>
                ))}
              </ul>
            </section>
          </li>
        ))}
      </ul>
    </div>
  );
}
