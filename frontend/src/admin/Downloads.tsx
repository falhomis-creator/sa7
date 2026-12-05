// Decision ق-01 — "التحميل" (contract 6.9).
//
// Who downloads now, how much was downloaded today or in 7 or 30 days, who downloaded most, and a
// download speed of its own for one subscriber:
//   - "يحمّلون الآن": the address, the device (its kind and the start of its random id), the files,
//     what it downloaded today (with what is going on guessed, and said to be a guess)
//   - the totals of the range, each day's bytes, and the 20 devices that downloaded most
//   - "تحديد السرعة" beside any device: MB/s as on the rest of the panel, with the same speed in
//     Mbit/s shown beside it (the owner's decision); "اليوم فقط" or "دائم"; "إلغاء القيد"
//   - the limits that hold, with the phones under each
// A limit holds from the subscriber's next request: a download already running ends at the speed
// it started with (nginx cannot change an open connection). Read again every 15 seconds.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent, type ReactNode } from 'react';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { count, counted, FILES, fileSize } from '../lib/format';
import { ADMIN_KEY, adminApi } from './api';
import { yemenStamp } from './NasFolders';

export type Range = 'today' | '7d' | '30d';
export type DeviceKind = 'android' | 'ios' | 'desktop' | 'other';
export interface LimitInfo {
  id: number;
  rateMbps: number;
  expiresAt: string | null;
  createdAt: string;
  createdBy: string | null;
}
export interface ClientInfo {
  id: number;
  ip: string;
  deviceId: string | null;
  device: DeviceKind;
  userAgent: string | null;
  lastAt: string;
  limit: LimitInfo | null;
}
export interface DownloadingNow {
  client: ClientInfo | null;
  ip: string;
  files: { name: string | null; sizeBytes: number | null; rateBps: number; startedAt: string }[];
  todayBytes: number;
  estimated: boolean;
  uncounted: boolean;
}
export interface DownloadsData {
  range: Range;
  from: string;
  generatedAt: string;
  exact: boolean;
  connPerClient: number;
  now: DownloadingNow[];
  totals: { bytes: number; files: number; clients: number };
  days: { day: string; bytes: number }[];
  top: { client: ClientInfo; bytes: number; files: number; lastDay: string }[];
  limits: { limit: LimitInfo; ip: string; clients: ClientInfo[] }[];
}

const KEY = [ADMIN_KEY, 'downloads'] as const;
export const EVERY_MS = 15_000;
type Where = 'now' | 'top' | 'limit';
const MB = 1_048_576;
const RANGES: readonly { range: Range; label: string; within: string }[] = [
  { range: 'today', label: 'اليوم', within: 'اليوم' },
  { range: '7d', label: '7 أيام', within: 'في آخر 7 أيام' },
  { range: '30d', label: '30 يوماً', within: 'في آخر 30 يوماً' },
];
const DEVICE: Record<DeviceKind, string> = { android: 'أندرويد', ios: 'آيفون', desktop: 'حاسوب', other: 'جهاز آخر' };

/** 2.5 -> "2.5", 2 -> "2", 0.25 -> "0.25": a speed without a trailing zero. */
const plain = (n: number): string => String(Math.round(n * 100) / 100);
/** "0.5 ميجابايت/ث (4 ميجابت/ث)": the panel's unit, and the same speed in the unit of an internet plan. */
export function speedText(mbps: number): string {
  return mbps > 0 ? `${plain(mbps)} ميجابايت/ث (${plain(mbps * 8)} ميجابت/ث)` : 'بلا حد';
}
/** The speed one connection was given, as nginx was told it (bytes a second; 0 = no cap). */
export const rateText = (bps: number): string => speedText(bps / MB);
const size = (bytes: number): string => fileSize(bytes) || '0';
/** "حتى منتصف الليل" for a limit of today, "دائم" for one without an end. */
export const untilText = (l: Pick<LimitInfo, 'expiresAt'>): string => (l.expiresAt === null ? 'دائم' : 'اليوم فقط، حتى منتصف الليل');

function Address({ ip }: { ip: string }) {
  return (
    <bdi dir="ltr" className="font-mono font-medium">
      {ip}
    </bdi>
  );
}
/** "أندرويد · المعرّف a1B2c3D4", or that only the address is known. */
function Device({ c }: { c: ClientInfo | null }) {
  if (!c) return <span className="text-sm text-muted">لا يُعرف عنه غير عنوانه</span>;
  return (
    <span className="text-sm text-muted" title={c.userAgent ?? undefined}>
      {DEVICE[c.device] ?? c.device}
      {c.deviceId ? (
        <>
          {' · '}المعرّف{' '}
          <bdi dir="ltr" className="font-mono">
            {c.deviceId}
          </bdi>
        </>
      ) : (
        ' · بلا معرّف (يُعرف بعنوانه)'
      )}
    </span>
  );
}
function LimitBadge({ limit }: { limit: LimitInfo | null }) {
  if (!limit) return null;
  return (
    <span className="rounded-full bg-warn/15 px-2 py-0.5 text-xs text-warn">
      سرعته: {speedText(limit.rateMbps)} · {untilText(limit)}
    </span>
  );
}

export default function Downloads() {
  const [range, setRange] = useState<Range>('today');
  // the speed form that is open: of which device, and in which of the three lists it was asked for
  const [editing, setEditing] = useState<{ id: number; where: Where } | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const q = useQuery({
    queryKey: [...KEY, range],
    queryFn: () => adminApi.get<DownloadsData>('/api/admin/downloads', { query: { range } }),
    staleTime: 0,
    refetchInterval: EVERY_MS,
    placeholderData: (prev) => prev,
  });
  const chip = (on: boolean) => `rounded-full px-3 py-1.5 text-sm ${on ? 'bg-accent font-medium text-accent-ink' : 'bg-surface-2 hover:bg-line'}`;
  const within = RANGES.find((r) => r.range === range)?.within ?? '';
  const d = q.data;
  /** The speed form of one device, shown under its row; one at a time. */
  const open = (c: ClientInfo, where: Where) => editing !== null && editing.id === c.id && editing.where === where;
  const editor = (c: ClientInfo | null, where: Where): ReactNode =>
    c && open(c, where) && d ? (
      <LimitForm
        key={`${where}-${c.id}-${c.limit?.id ?? 0}`}
        client={c}
        connPerClient={d.connPerClient}
        onDone={(text) => {
          setEditing(null);
          setNotice({ ok: true, text });
        }}
        onClose={() => setEditing(null)}
      />
    ) : null;
  const press = (c: ClientInfo, where: Where) => (
    <button type="button" onClick={() => setEditing(open(c, where) ? null : { id: c.id, where })} aria-expanded={open(c, where)} aria-label={`تحديد السرعة: ${c.ip}`} className="rounded-full bg-surface-2 px-3 py-1 text-sm hover:bg-line">
      تحديد السرعة
    </button>
  );

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">التحميل</h1>
        <p className="text-sm text-muted">من يحمّل بزر «تحميل»، وكم حمّل، وسرعة خاصة لمشترك بعينه. الأحجام مما خرج فعلاً من السيرفر، من سجل Nginx.</p>
      </header>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="المدة">
        {RANGES.map((r) => (
          <button key={r.range} type="button" aria-pressed={range === r.range} onClick={() => setRange(r.range)} className={chip(range === r.range)}>
            {r.label}
          </button>
        ))}
        <button type="button" onClick={() => void q.refetch()} className="ms-auto text-sm text-muted underline underline-offset-4">
          تحديث الآن
        </button>
      </div>

      {notice && (
        <p role={notice.ok ? 'status' : 'alert'} className={`rounded-lg px-4 py-3 text-sm ${notice.ok ? 'bg-ok/10 text-ok' : 'bg-danger/10 text-danger'}`}>
          {notice.text}
        </p>
      )}

      {q.isPending || !d ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <section aria-labelledby="dl-now" className="space-y-3">
            <h2 id="dl-now" className="font-medium">
              يحمّلون الآن ({count(d.now.length)})
            </h2>
            {!d.exact && <p className="rounded-card bg-warn/15 px-4 py-3 text-sm text-warn">سجل Nginx غير مقروء الآن: القائمة من طلبات آخر دقيقتين وحدها، بلا أسماء ولا أحجام، والمجاميع تحتها لا تتحدّث حتى يُقرأ.</p>}
            {d.now.length === 0 ? (
              <p className="rounded-card border border-line bg-surface px-4 py-6 text-center text-muted">لا أحد يحمّل الآن.</p>
            ) : (
              <ul className="space-y-3">
                {d.now.map((n) => (
                  <li key={n.client ? `c${n.client.id}` : `ip${n.ip}`} className="space-y-2 rounded-card border border-line bg-surface p-4">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <Address ip={n.ip} />
                      <Device c={n.client} />
                      <LimitBadge limit={n.client?.limit ?? null} />
                      <span className="ms-auto">{n.client && press(n.client, 'now')}</span>
                    </div>
                    {n.files.length > 0 && (
                      <ul className="space-y-1 text-sm">
                        {n.files.map((f, i) => (
                          <li key={i}>
                            <bdi>{f.name ?? 'عمل لم يعد في المكتبة'}</bdi>
                            <span className="text-muted">
                              {f.sizeBytes ? ` · ${fileSize(f.sizeBytes)}` : ''} · بسرعة {rateText(f.rateBps)}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    <p className="text-sm">
                      حمّل اليوم: <span className="font-medium">{size(n.todayBytes)}</span>
                      {n.estimated && <span className="text-muted"> (تقريبي: فيه تقدير ما يجري الآن)</span>}
                      {n.uncounted && <span className="text-muted"> · تحميل جارٍ بلا حد سرعة لا يُقدَّر، ويُحسب عند انتهائه</span>}
                    </p>
                    {editor(n.client, 'now')}
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="dl-totals" className="space-y-3">
            <h2 id="dl-totals" className="font-medium">
              ما حُمّل {within}
            </h2>
            <div className="grid gap-3 sm:grid-cols-3">
              <Tile label="إجمالي الحجم" value={size(d.totals.bytes)} />
              <Tile label="ملفات مختلفة" value={count(d.totals.files)} />
              <Tile label="أجهزة حمّلت" value={count(d.totals.clients)} />
            </div>
            {d.days.length > 1 && <Days days={d.days} />}
          </section>

          <section aria-labelledby="dl-top" className="space-y-2">
            <h2 id="dl-top" className="font-medium">
              الأكثر تحميلاً {within}
            </h2>
            {d.top.length === 0 ? (
              <p className="rounded-card border border-line bg-surface px-4 py-6 text-center text-muted">لم يحمّل أحد {within}.</p>
            ) : (
              <div className="relative overflow-x-auto rounded-card border border-line">
                {/* relative: the header's screen-reader word is absolute and must stay inside the box that scrolls, or a narrow page scrolls sideways */}
                <table className="w-full text-sm">
                  <thead className="bg-surface text-muted">
                    <tr>
                      <th className="px-3 py-2 text-start font-normal">#</th>
                      <th className="px-3 py-2 text-start font-normal">العنوان والجهاز</th>
                      <th className="px-3 py-2 text-start font-normal">الحجم</th>
                      <th className="px-3 py-2 text-start font-normal">الملفات</th>
                      <th className="px-3 py-2 text-start font-normal">آخر يوم</th>
                      <th className="px-3 py-2 text-start font-normal">
                        <span className="sr-only">السرعة</span>
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {d.top.map((t, i) => (
                      <TopRow key={t.client.id} n={i + 1} t={t} button={press(t.client, 'top')}>
                        {editor(t.client, 'top')}
                      </TopRow>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section aria-labelledby="dl-limits" className="space-y-2">
            <h2 id="dl-limits" className="font-medium">
              سرعات خاصة سارية ({count(d.limits.length)})
            </h2>
            {d.limits.length === 0 ? (
              <p className="text-sm text-muted">لا سرعة خاصة لأحد: الجميع على سياسة «الحماية والسرعة» والأقسام.</p>
            ) : (
              <ul className="space-y-2">
                {d.limits.map((l) => (
                  <li key={l.limit.id} className="space-y-1 rounded-card border border-line bg-surface p-3 text-sm">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="font-medium">{speedText(l.limit.rateMbps)}</span>
                      <span className="text-muted">{untilText(l.limit)}</span>
                      <span className="text-xs text-faint">
                        وُضعت <bdi dir="ltr">{yemenStamp(l.limit.createdAt)}</bdi>
                        {l.limit.createdBy ? (
                          <>
                            {' '}
                            بيد <bdi>{l.limit.createdBy}</bdi>
                          </>
                        ) : null}
                      </span>
                      {l.clients[0] && <span className="ms-auto">{press(l.clients[0], 'limit')}</span>}
                    </div>
                    <ul className="space-y-0.5">
                      {l.clients.map((c) => (
                        <li key={c.id} className="flex flex-wrap items-center gap-x-3">
                          <Address ip={c.ip} />
                          <Device c={c} />
                        </li>
                      ))}
                    </ul>
                    {editor(l.clients[0] ?? null, 'limit')}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </section>
  );
}

function Tile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-card border border-line bg-surface p-4">
      <p className="text-sm text-muted">{label}</p>
      <p className="text-2xl font-bold" dir="auto">
        {value}
      </p>
    </div>
  );
}

/** The bytes of each day of the range, the newest first, as bars against the busiest day. */
function Days({ days }: { days: DownloadsData['days'] }) {
  const max = Math.max(1, ...days.map((x) => x.bytes));
  return (
    <ul aria-label="كل يوم" className="space-y-1 rounded-card border border-line bg-surface p-3 text-sm">
      {[...days].reverse().map((x) => (
        <li key={x.day} className="flex items-center gap-3">
          <bdi dir="ltr" className="w-24 shrink-0 font-mono text-xs text-muted">
            {x.day}
          </bdi>
          <span className="h-2 flex-1 overflow-hidden rounded-full bg-surface-2" aria-hidden="true">
            <span className="block h-full rounded-full bg-accent" style={{ width: `${(x.bytes / max) * 100}%` }} />
          </span>
          <span className="w-28 shrink-0 text-end">{x.bytes > 0 ? fileSize(x.bytes) : 'لا شيء'}</span>
        </li>
      ))}
    </ul>
  );
}

function TopRow({ n, t, button, children }: { n: number; t: DownloadsData['top'][number]; button: ReactNode; children: ReactNode }) {
  return (
    <>
      <tr>
        <td className="px-3 py-2 text-muted">{n}</td>
        <td className="px-3 py-2">
          <Address ip={t.client.ip} />
          <span className="block">
            <Device c={t.client} />
          </span>
          <LimitBadge limit={t.client.limit} />
        </td>
        <td className="whitespace-nowrap px-3 py-2 font-medium">{size(t.bytes)}</td>
        <td className="whitespace-nowrap px-3 py-2">{t.files > 0 ? counted(t.files, FILES) : 'غير معروفة'}</td>
        <td className="whitespace-nowrap px-3 py-2 text-muted">
          <bdi dir="ltr">{t.lastDay}</bdi>
        </td>
        <td className="whitespace-nowrap px-3 py-2 text-end">{button}</td>
      </tr>
      {children && (
        <tr>
          <td colSpan={6} className="px-3 pb-3">
            {children}
          </td>
        </tr>
      )}
    </>
  );
}

/** The speed of one device: MB/s with its Mbit/s beside it, today or forever, and the way out of it. */
function LimitForm({ client, connPerClient, onDone, onClose }: { client: ClientInfo; connPerClient: number; onDone: (text: string) => void; onClose: () => void }) {
  const qc = useQueryClient();
  const [rate, setRate] = useState(client.limit ? String(client.limit.rateMbps) : '0.5');
  const [until, setUntil] = useState<'today' | 'forever'>(client.limit && client.limit.expiresAt === null ? 'forever' : 'today');
  const [error, setError] = useState<string | null>(null);
  const value = rate.trim() === '' ? Number.NaN : Number(rate);
  const valid = Number.isFinite(value) && value >= 0 && value <= 100 && Math.abs(Math.round(value * 10) / 10 - value) < 1e-9;
  const failed = (e: unknown) => setError(e instanceof ApiError ? e.message : 'حدث خطأ، حاول مرة أخرى.');
  const done = (text: string) => {
    void qc.invalidateQueries({ queryKey: KEY });
    onDone(text);
  };
  const save = useMutation({
    mutationFn: () => adminApi.put<ClientInfo>(`/api/admin/downloads/clients/${client.id}/limit`, { rateMbps: value, until }),
    onSuccess: () => done(`حُفظت سرعة ${client.ip}: ${speedText(value)}، ${until === 'today' ? 'اليوم فقط' : 'دائماً'}. تسري من طلبه التالي.`),
    onError: failed,
  });
  const remove = useMutation({
    mutationFn: () => adminApi.del<void>(`/api/admin/downloads/clients/${client.id}/limit`),
    onSuccess: () => done(`أُلغيت السرعة الخاصة لـ${client.ip}: عاد إلى السياسة العامة من طلبه التالي.`),
    onError: failed,
  });
  const busy = save.isPending || remove.isPending;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!valid) return setError('السرعة من 0.1 إلى 100 ميجابايت/ث بخطوات 0.1، أو 0 لرفع الحد عنه.');
    setError(null);
    save.mutate();
  };

  return (
    <form onSubmit={submit} aria-label={`سرعة التحميل لـ${client.ip}`} className="space-y-3 rounded-lg border border-line bg-bg p-3 text-sm">
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1">
          <span className="block font-medium">السرعة (ميجابايت/ث)</span>
          <input type="number" inputMode="decimal" min={0} max={100} step={0.1} dir="ltr" value={rate} onChange={(e) => setRate(e.target.value)} className="w-28 rounded-lg border border-line bg-surface px-3 py-1.5" />
        </label>
        <p className="pb-2 text-muted" aria-live="polite">
          {valid ? (value > 0 ? `= ${plain(value * 8)} ميجابت/ث` : 'بلا حد: أسرع ما تعطيه الشبكة') : 'قيمة غير صالحة'}
        </p>
        <fieldset className="flex items-center gap-4 pb-2">
          <legend className="sr-only">المدة</legend>
          <label className="flex items-center gap-1.5">
            <input type="radio" name={`until-${client.id}`} checked={until === 'today'} onChange={() => setUntil('today')} />
            اليوم فقط
          </label>
          <label className="flex items-center gap-1.5">
            <input type="radio" name={`until-${client.id}`} checked={until === 'forever'} onChange={() => setUntil('forever')} />
            دائم
          </label>
        </fieldset>
      </div>
      <p className="text-xs text-faint">
        تغلب سياسة السرعة العامة والأقسام، خفضاً أو رفعاً، وتسري من طلبه التالي؛ التحميل الجاري الآن يكمل بسرعته حتى ينتهي أو ينقطع.
        {connPerClient > 1 ? ` المسموح ${count(connPerClient)} تحميلات في وقت واحد، فالسرعة تُقسم عليها: هي للمشترك كله لا لكل تحميل.` : ''} تسري على هذا الجهاز أينما ظهر، وعلى أي جهاز جديد يطلب من عنوانه.
      </p>
      {error && (
        <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-danger">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={busy} className="rounded-full bg-accent px-4 py-1.5 font-medium text-accent-ink disabled:opacity-60">
          حفظ السرعة
        </button>
        {client.limit && (
          <button type="button" onClick={() => remove.mutate()} disabled={busy} className="rounded-full bg-surface-2 px-4 py-1.5 hover:bg-line disabled:opacity-60">
            إلغاء القيد
          </button>
        )}
        <button type="button" onClick={onClose} disabled={busy} className="rounded-full px-4 py-1.5 text-muted hover:text-ink disabled:opacity-60">
          إغلاق
        </button>
      </div>
    </form>
  );
}
