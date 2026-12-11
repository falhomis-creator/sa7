// T096 — "البلاغات" (FR-1203; contract 6.6 and 6.7).
//
// The subscribers' reports by title, the most reported first, asked again every 10 seconds so a new
// one shows within the 10 seconds of SC-011. Per title: how many and from how many phones, by reason,
// the reports themselves with what the backend attached (episode, file, codecs, device, route,
// minute). "تم الحل" closes them all. "أخفه مؤقتاً" hides the title from the subscribers for a day,
// three days or a week (it comes back by itself); "صحّح العمل" opens the correction of contract 6.6:
// its language badge, hiding it for good, and (T109) its download permission and that of each
// episode of a series (TitleDownload.tsx). The same correction for any title from the search at
// the top, hidden ones included.

import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { duration } from '../lib/format';
import { ADMIN_KEY, adminApi, ME_KEY } from './api';
import { TitleDownload, type AdminEpisode, type AdminRate, type TitleDownloadState } from './TitleDownload';
import { SearchNames, type SearchNamesState } from './SearchNames';
import { TitleMatch } from './TitleMatch';

export type ReportKind = 'no_audio' | 'subtitles' | 'not_playing' | 'stutter' | 'wrong_file' | 'other';
export interface ReportItem {
  id: number;
  kind: ReportKind;
  note: string | null;
  episode: { id: string; name: string; season: number | null; number: number | null } | null;
  device: 'android' | 'ios' | 'desktop' | 'other';
  route: 'a' | 'b' | 'c' | null;
  tech: Record<string, unknown>;
  createdAt: number;
  resolvedAt: number | null;
}
export interface ReportGroup {
  titleId: string;
  name: string;
  kind: string | null;
  section: string | null;
  count: number;
  devices: number;
  kinds: Partial<Record<ReportKind, number>>;
  firstAt: number;
  lastAt: number;
  hidden: boolean;
  hiddenUntil: string | null;
  reports: ReportItem[];
}
interface Data {
  items: ReportGroup[];
  counts: { open: number; resolved: number };
}
export interface AdminTitle {
  id: string;
  name: string;
  kind: string;
  year: number | null;
  section: { id: number; name: string; status: string; langBadge: string | null };
  badges: { lang: 'subbed' | 'dubbed' | null };
  visible: boolean;
  override: { langBadge: 'subbed' | 'dubbed' | 'none' | null; hidden: boolean; hiddenUntil: string | null; hiddenReason: string | null } | null;
  derived: { lang: string | null; langSource: string | null; compat: string };
  files: { sourceId: string; fileName: string; container: string | null }[];
  openReports: number;
  /** T109: the title's download permission; `episodes` for a series, [] for anything else. */
  download: TitleDownloadState;
  /** T110: its speed policy, what applies and the numbers of its first file. */
  downloadRate: AdminRate;
  episodes: AdminEpisode[];
  /** T136 (ق-13.6): the owner's other names for the search. */
  searchAliases?: string[];
  /** T136 (ق-13.8): what the work is searched by beside its name: its own folder and its file names. */
  searchNames?: SearchNamesState;
}

const KEY = [ADMIN_KEY, 'reports'] as const;
export const EVERY_MS = 10_000;
export const KIND_LABEL: Record<ReportKind, string> = { not_playing: 'لا يشتغل', stutter: 'يتقطع', no_audio: 'بدون صوت', subtitles: 'الترجمة', wrong_file: 'ملف خاطئ', other: 'شيء آخر' };
const DEVICE_LABEL = { android: 'أندرويد', ios: 'آيفون', desktop: 'حاسوب', other: 'جهاز آخر' } as const;
const ROUTE_LABEL = { a: 'المتصفح مباشرة', b: 'المتصفح (تحويل)', c: 'VLC' } as const;
const LANG_LABEL: Record<string, string> = { subbed: 'مترجم', dubbed: 'مدبلج', none: 'بلا شارة' };
export const HIDE_FOR: { days: number; label: string }[] = [
  { days: 1, label: 'يوماً' },
  { days: 3, label: '3 أيام' },
  { days: 7, label: 'أسبوعاً' },
];
const small = 'rounded-full bg-surface-2 px-3 py-1 text-sm hover:bg-line disabled:opacity-40';
const input = 'h-10 rounded-lg border border-line bg-surface px-3 text-ink placeholder:text-faint focus:border-accent focus:outline-none';

/** "الثلاثاء 3 ديسمبر، 9:30 م" in this computer's time. */
export const when = (at: number | string): string =>
  new Date(typeof at === 'number' ? at * 1000 : at).toLocaleString('ar', { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', numberingSystem: 'latn' });

/** One line of what the backend attached: file, codecs, minute. */
export function techLine(t: Record<string, unknown>): string {
  const parts: string[] = [];
  if (typeof t.container === 'string') parts.push(t.container.toUpperCase());
  if (typeof t.video === 'string') parts.push(t.video + (typeof t.bitDepth === 'number' && t.bitDepth > 8 ? ` ${t.bitDepth}bit` : ''));
  if (typeof t.size === 'string') parts.push(t.size);
  if (Array.isArray(t.audio) && t.audio.length) parts.push(`صوت: ${t.audio.join('، ')}`);
  if (Array.isArray(t.subtitles) && t.subtitles.length) parts.push(`ترجمة: ${t.subtitles.join('، ')}`);
  if (typeof t.positionS === 'number') parts.push(`عند ${duration(t.positionS)}`);
  return parts.join(' · ');
}

export function errorLines(e: unknown): string[] {
  if (!(e instanceof ApiError)) return ['حدث خطأ، حاول مرة أخرى.'];
  const d = e.details && typeof e.details === 'object' ? Object.values(e.details as Record<string, unknown>).filter((v): v is string => typeof v === 'string') : [];
  return d.length ? d.map((v) => (/90 days/.test(v) ? 'الإخفاء المؤقت 90 يوماً على الأكثر' : /future/.test(v) ? 'وقت الإظهار يجب أن يكون بعد الآن' : /200 characters/.test(v) ? 'السبب 200 حرف على الأكثر' : v)) : [e.message];
}

type Run = (fn: () => Promise<unknown>, done?: string) => void;

export default function Reports() {
  const qc = useQueryClient();
  const [status, setStatus] = useState<'open' | 'resolved'>('open');
  const [notice, setNotice] = useState<{ ok: boolean; lines: string[] } | null>(null);
  const q = useQuery({
    queryKey: [...KEY, status],
    queryFn: () => adminApi.get<Data>('/api/admin/reports', { query: { status } }),
    refetchInterval: EVERY_MS,
    placeholderData: keepPreviousData,
  });
  const act = useMutation({
    mutationFn: (a: { run: () => Promise<unknown>; done?: string }) => a.run().then(() => a.done ?? null),
    onSuccess: (done) => setNotice(done ? { ok: true, lines: [done] } : null),
    onError: (e) => setNotice({ ok: false, lines: errorLines(e) }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: KEY });
      void qc.invalidateQueries({ queryKey: [ADMIN_KEY, 'title'] });
      void qc.invalidateQueries({ queryKey: ME_KEY });
    },
  });
  const run: Run = (fn, done) => act.mutate({ run: fn, ...(done ? { done } : {}) });

  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const d = q.data;
  const busy = act.isPending;
  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">البلاغات</h1>
        <p className="text-sm text-muted">ما أبلغ عنه المشتركون، مجمّعاً بالعمل، الأكثر بلاغات أولاً. تتحدّث الصفحة وحدها كل 10 ثوانٍ.</p>
      </header>
      {notice && (
        <div role={notice.ok ? 'status' : 'alert'} className={`rounded-card px-4 py-3 text-sm ${notice.ok ? 'bg-ok/15 text-ok' : 'bg-danger/15 text-danger'}`}>
          {notice.lines.map((l) => (
            <p key={l}>{l}</p>
          ))}
        </div>
      )}
      <FindTitle busy={busy} run={run} />
      <div role="tablist" aria-label="حالة البلاغات" className="flex gap-2">
        {(['open', 'resolved'] as const).map((s) => (
          <button key={s} type="button" role="tab" aria-selected={status === s} onClick={() => setStatus(s)} className={`rounded-full px-4 py-1.5 text-sm ${status === s ? 'bg-accent text-accent-ink' : 'bg-surface-2 hover:bg-line'}`}>
            {s === 'open' ? 'مفتوحة' : 'تم الحل'} ({d.counts[s]})
          </button>
        ))}
      </div>
      {d.items.length === 0 ? (
        <p className="rounded-card bg-surface p-4 text-muted">{status === 'open' ? 'لا بلاغات مفتوحة.' : 'لا بلاغات محلولة.'}</p>
      ) : (
        <ul className="space-y-3" aria-label="البلاغات">
          {d.items.map((g) => (
            <Group key={g.titleId} g={g} open={status === 'open'} busy={busy} run={run} />
          ))}
        </ul>
      )}
    </section>
  );
}

function Group({ g, open, busy, run }: { g: ReportGroup; open: boolean; busy: boolean; run: Run }) {
  const [expanded, setExpanded] = useState(false);
  const [fixing, setFixing] = useState(false);
  const name = g.name || `(لم يعد في المكتبة) ${g.titleId}`;
  const hideFor = (days: number) =>
    run(() => adminApi.put(`/api/admin/titles/${g.titleId}/override`, { hiddenUntil: new Date(Date.now() + days * 86_400_000).toISOString(), hiddenReason: 'بلاغات' }), `أُخفي «${name}» عن المشتركين.`);
  return (
    <li className="space-y-3 rounded-card bg-surface p-3" aria-label={name}>
      <div className="flex flex-wrap items-start gap-3">
        <div className="grid size-12 shrink-0 place-items-center rounded-lg bg-danger/10 text-center leading-none text-danger" title="عدد البلاغات">
          <span className="text-lg font-bold">{g.count}</span>
          <span className="text-[10px]">بلاغ</span>
        </div>
        <div className="min-w-0 flex-1 space-y-1">
          <p className="font-medium [overflow-wrap:anywhere]">{name}</p>
          <p className="text-xs text-faint">
            {g.section ?? ''}
            {g.section ? ' · ' : ''}من {g.devices === 1 ? 'جهاز واحد' : `${g.devices} أجهزة`} · آخره {when(g.lastAt)}
          </p>
          <ul className="flex flex-wrap gap-1.5" aria-label="أنواع المشكلة">
            {(Object.entries(g.kinds) as [ReportKind, number][]).map(([k, n]) => (
              <li key={k} className="rounded bg-surface-2 px-2 py-0.5 text-xs">
                {KIND_LABEL[k]} {n > 1 ? `× ${n}` : ''}
              </li>
            ))}
          </ul>
          {(g.hidden || g.hiddenUntil) && (
            <p className="text-sm text-warn">{g.hidden ? 'مخفي عن المشتركين.' : `مخفي عن المشتركين حتى ${when(g.hiddenUntil as string)}.`}</p>
          )}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {open && (
          <button type="button" className="rounded-full bg-ok/15 px-3 py-1 text-sm font-medium text-ok hover:bg-ok/25 disabled:opacity-40" disabled={busy} onClick={() => run(() => adminApi.post('/api/admin/reports/resolve', { titleId: g.titleId }), `«${name}»: تم الحل.`)}>
            تم الحل
          </button>
        )}
        {g.name && !g.hidden && (g.hiddenUntil ? (
          <button type="button" className={small} disabled={busy} onClick={() => run(() => adminApi.put(`/api/admin/titles/${g.titleId}/override`, { hiddenUntil: null }), `«${name}» ظاهر من جديد.`)}>
            أظهره الآن
          </button>
        ) : (
          <span className="flex flex-wrap items-center gap-1.5 text-sm text-muted">
            أخفه مؤقتاً:
            {HIDE_FOR.map((h) => (
              <button key={h.days} type="button" className={small} disabled={busy} onClick={() => hideFor(h.days)}>
                {h.label}
              </button>
            ))}
          </span>
        ))}
        {g.name && (
          <button type="button" className={small} disabled={busy} onClick={() => setFixing((v) => !v)} aria-expanded={fixing}>
            صحّح العمل
          </button>
        )}
        <button type="button" className={small} onClick={() => setExpanded((v) => !v)} aria-expanded={expanded}>
          {expanded ? 'أخفِ التفاصيل' : 'التفاصيل'}
        </button>
      </div>
      {fixing && <TitleFix id={g.titleId} busy={busy} run={run} />}
      {expanded && (
        <ul className="space-y-2 border-t border-line pt-3 text-sm" aria-label={`بلاغات «${name}»`}>
          {g.reports.map((r) => (
            <li key={r.id} className="space-y-0.5">
              <p>
                <span className="font-medium">{KIND_LABEL[r.kind]}</span>
                {r.episode && <span className="text-muted"> · {r.episode.season !== null ? `م${r.episode.season} ` : ''}{r.episode.number !== null ? `ح${r.episode.number}` : r.episode.name}</span>}
                <span className="text-faint"> · {DEVICE_LABEL[r.device]}{r.route ? ` · ${ROUTE_LABEL[r.route]}` : ''} · {when(r.createdAt)}</span>
              </p>
              {r.note && <p className="text-muted">«{r.note}»</p>}
              {techLine(r.tech) && <p dir="auto" className="text-xs text-faint">{techLine(r.tech)}</p>}
              {typeof r.tech.fileName === 'string' && <p dir="ltr" className="truncate text-start font-mono text-xs text-faint">{r.tech.fileName}</p>}
            </li>
          ))}
          {g.count > g.reports.length && <li className="text-xs text-faint">وأقدم منها {g.count - g.reports.length}.</li>}
        </ul>
      )}
    </li>
  );
}

/** Contract 6.6: the language badge, hiding a title for good and its download permission, for one title. */
export function TitleFix({ id, busy, run }: { id: string; busy: boolean; run: Run }) {
  const q = useQuery({ queryKey: [ADMIN_KEY, 'title', id], queryFn: () => adminApi.get<AdminTitle>(`/api/admin/titles/${id}`) });
  if (q.isPending) return <Spinner />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const t = q.data;
  const o = t.override;
  const put = (body: Record<string, unknown>, done: string) => run(() => adminApi.put(`/api/admin/titles/${id}/override`, body), done);
  const fromBelow = t.section.langBadge ? `القسم: ${LANG_LABEL[t.section.langBadge]}` : t.derived.lang ? `الملف: ${LANG_LABEL[t.derived.lang]}` : 'لا شيء';
  return (
    <div className="space-y-3 rounded-lg border border-line p-3 text-sm" aria-label={`تصحيح «${t.name}»`} role="group">
      <p className="font-medium">
        {t.name}
        {t.year ? ` (${t.year})` : ''} <span className="text-faint">· {t.section.name}</span>
        <span className={`ms-2 rounded-full px-2 py-0.5 text-xs ${t.visible ? 'bg-ok/15 text-ok' : 'bg-warn/15 text-warn'}`}>{t.visible ? 'ظاهر للمشتركين' : 'غير ظاهر للمشتركين'}</span>
      </p>
      <label className="flex flex-wrap items-center gap-2">
        <span className="text-muted">شارة اللغة:</span>
        <select aria-label="شارة اللغة" value={o?.langBadge ?? ''} disabled={busy} onChange={(e) => put({ langBadge: e.target.value || null }, 'حُفظت الشارة.')} className={input}>
          <option value="">بلا تصحيح ({fromBelow})</option>
          <option value="dubbed">مدبلج</option>
          <option value="subbed">مترجم</option>
          <option value="none">بلا شارة</option>
        </select>
      </label>
      <div className="flex flex-wrap items-center gap-2">
        {o?.hidden ? (
          <button type="button" className={small} disabled={busy} onClick={() => put({ hidden: false }, `«${t.name}» ظاهر من جديد.`)}>
            ألغِ الإخفاء الدائم
          </button>
        ) : (
          <button type="button" className={small} disabled={busy} onClick={() => put({ hidden: true }, `أُخفي «${t.name}» حتى تظهره.`)}>
            أخفه دائماً
          </button>
        )}
        {o?.hiddenUntil && (
          <button type="button" className={small} disabled={busy} onClick={() => put({ hiddenUntil: null }, `«${t.name}» ظاهر من جديد.`)}>
            ألغِ الإخفاء المؤقت (حتى {when(o.hiddenUntil)})
          </button>
        )}
        {t.section.status !== 'active' && <span className="text-xs text-warn">قسمه غير ظاهر للمشتركين أصلاً.</span>}
      </div>
      <TitleDownload id={id} name={t.name} series={t.kind === 'series'} download={t.download} downloadRate={t.downloadRate} episodes={t.episodes} busy={busy} run={run} />
      <SearchNames key={(t.searchAliases ?? []).join('\n')} id={id} kind={t.kind} aliases={t.searchAliases ?? []} names={t.searchNames ?? null} busy={busy} run={run} />
      {(t.kind === 'series' || t.kind === 'movie') && <TitleMatch id={id} visible={t.visible} />}
      {t.files.length > 0 && (
        <ul className="space-y-0.5 text-xs text-faint" aria-label="ملفاته">
          {t.files.map((f) => (
            <li key={f.sourceId} dir="ltr" className="truncate text-start font-mono">
              {f.fileName}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** Any title, hidden ones too: its correction without waiting for a report. */
function FindTitle({ busy, run }: { busy: boolean; run: Run }) {
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const r = useQuery({
    queryKey: [ADMIN_KEY, 'find-title', q],
    queryFn: () => adminApi.get<{ items: { id: string; name: string; kind: string; year: number | null; section: string; visible: boolean }[] }>('/api/admin/titles', { query: { q } }),
    enabled: q !== '',
  });
  return (
    <details className="rounded-card bg-surface p-3">
      <summary className="cursor-pointer font-medium">صحّح عملاً آخر (شارة اللغة أو الإخفاء أو التحميل أو المطابقة)</summary>
      <form
        role="search"
        aria-label="ابحث عن عمل لتصحيحه"
        className="mt-3 flex gap-2"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          setChosen(null);
          setQ(text.trim());
        }}
      >
        <input aria-label="اسم العمل" value={text} onChange={(e) => setText(e.target.value)} className={`${input} min-w-0 flex-1`} placeholder="اسم العمل، المخفي أيضاً" />
        <button type="submit" className={small}>
          ابحث
        </button>
      </form>
      {r.data && !chosen && (
        <ul className="mt-2 space-y-1" aria-label="نتائج المكتبة">
          {r.data.items.length === 0 && <li className="text-sm text-muted">لا شيء بهذا الاسم.</li>}
          {r.data.items.map((t) => (
            <li key={t.id}>
              <button type="button" onClick={() => setChosen(t.id)} className="w-full rounded-lg bg-surface-2 px-3 py-2 text-start text-sm hover:bg-line">
                {t.name} {t.year ? `(${t.year})` : ''} <span className="text-faint">· {t.section}{t.visible ? '' : ' · غير ظاهر'}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {chosen && (
        <div className="mt-3">
          <TitleFix id={chosen} busy={busy} run={run} />
        </div>
      )}
    </details>
  );
}
