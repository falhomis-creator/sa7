// T113 — "الإحصاءات": the first page of /admin (FR-009; contract 6.7 "لوحة الإحصاءات", decisions ن1–ن8).
//
// What the owner chose (2026-12-04): today unless he picks 7 or 30 days, this page first, and all
// of it: who plays now, devices and playing routes, the works that need VLC or a conversion, the
// live channels and nginx's refusals of extra connections. Everything is counted in devices.
// Asked again every 15 seconds.

import { useQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { ErrorState, Spinner } from '../app/states';
import { count, counted, DEVICES, TIMES } from '../lib/format';
import { ADMIN_KEY, adminApi } from './api';

export type Range = 'today' | '7d' | '30d';
export type Device = 'android' | 'ios' | 'desktop' | 'other';
export type Route = 'a' | 'b' | 'c';
type PerRoute = Record<Route, number>;
export interface Stats {
  range: Range;
  from: string;
  generatedAt: string;
  now: { playing: number; downloading: number; exact: boolean };
  viewers: { titles: number; live: number; all: number };
  devices: Record<Device, number>;
  routes: PerRoute;
  routesByDevice: Record<Device, PerRoute>;
  topIncompatible: { id: string; name: string; sectionName: string | null; compat: 'remux' | 'device' | 'vlc'; devices: number; viaVlc: number }[];
  live: { channelId: number; name: string | null; devices: number }[];
  connRejected: { known: boolean; stream: number; download: number; addresses: { ip: string; count: number }[] };
}

export const STATS_EVERY_MS = 15_000;
export const RANGES: readonly { range: Range; label: string; within: string }[] = [
  { range: 'today', label: 'اليوم', within: 'اليوم' },
  { range: '7d', label: '7 أيام', within: 'في آخر 7 أيام' },
  { range: '30d', label: '30 يوماً', within: 'في آخر 30 يوماً' },
];
export const DEVICE_LABEL: Record<Device, string> = { android: 'أندرويد', ios: 'آيفون', desktop: 'حاسوب', other: 'جهاز آخر' };
export const ROUTE_LABEL: Record<Route, { label: string; about: string }> = {
  a: { label: 'داخل البوابة مباشرة', about: 'الملف يشتغل في المتصفح كما هو.' },
  b: { label: 'داخل البوابة بتحويل خفيف', about: 'الصوت أو الحاوية تُحوَّل أثناء المشاهدة، والصورة كما هي.' },
  c: { label: 'VLC', about: 'الملف لا يشتغل في المتصفح، ففُتح في VLC.' },
};
export const COMPAT_LABEL: Record<Stats['topIncompatible'][number]['compat'], string> = {
  vlc: 'يحتاج VLC',
  remux: 'تحويل خفيف',
  device: 'HEVC: بعض الأجهزة',
};
const DEVICE_ORDER: readonly Device[] = ['android', 'ios', 'desktop', 'other'];
const ROUTE_ORDER: readonly Route[] = ['a', 'b', 'c'];

const devices = (n: number) => counted(n, DEVICES);
const chip = (on: boolean) => `rounded-full px-3 py-1.5 text-sm ${on ? 'bg-accent font-medium text-accent-ink' : 'bg-surface-2 hover:bg-line'}`;
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Aden' });

export default function Dashboard() {
  const [range, setRange] = useState<Range>('today');
  const q = useQuery({
    queryKey: [ADMIN_KEY, 'stats', range],
    queryFn: () => adminApi.get<Stats>('/api/admin/stats', { query: { range } }),
    staleTime: 0,
    refetchInterval: STATS_EVERY_MS,
    placeholderData: (prev) => prev,
  });
  const within = RANGES.find((r) => r.range === range)?.within ?? '';

  return (
    <section className="space-y-6">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">الإحصاءات</h1>
        <p className="text-sm text-muted">كل الأعداد أجهزة لا مرات تشغيل: من شاهد ساعات يُعدّ مرة واحدة.</p>
      </header>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="الفترة">
        {RANGES.map((r) => (
          <button key={r.range} type="button" aria-pressed={range === r.range} onClick={() => setRange(r.range)} className={chip(range === r.range)}>
            {r.label}
          </button>
        ))}
        <span className="ms-auto flex items-center gap-3 text-sm text-muted">
          {q.data && <span>آخر تحديث {time(q.data.generatedAt)}</span>}
          <button type="button" onClick={() => void q.refetch()} className="underline underline-offset-4 hover:text-ink">
            تحديث الآن
          </button>
        </span>
      </div>

      {q.isPending ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <Body s={q.data} within={within} />
      )}
    </section>
  );
}

function Body({ s, within }: { s: Stats; within: string }) {
  return (
    <>
      <Block id="stats-now" title="الآن">
        <div className="grid gap-3 sm:grid-cols-2">
          <Tile label="يشغّلون الآن" value={s.now.playing} hint="فيلماً أو حلقة أو مقطعاً أو صوتاً" />
          <Tile label="يحمّلون الآن" value={s.now.downloading} hint="بزر «تحميل»" />
        </div>
        {!s.now.exact && (
          <p className="rounded-card bg-warn/15 px-4 py-3 text-sm text-warn">
            سجل Nginx غير مقروء الآن، فالعدد من طلبات آخر دقيقتين وحدها، وقد يقلّ عمّن يشاهد فعلاً.
          </p>
        )}
        <p className="text-sm text-muted">
          من يحمّل، وكم حمّل، وسرعة خاصة لمشترك بعينه في{' '}
          <Link to="/admin/downloads" className="text-accent underline underline-offset-4">
            صفحة التحميل
          </Link>
          .
        </p>
        <p className="text-xs text-faint">البث المباشر لا يُعدّ لحظياً: يقدّمه Nginx مباشرة دون أن يمرّ بالخلفية. أعداده في الفترة تحت.</p>
      </Block>

      <Block id="stats-period" title={`المشاهدون ${within}`}>
        <div className="grid gap-3 sm:grid-cols-3">
          <Tile label="كل الأجهزة" value={s.viewers.all} />
          <Tile label="شغّلوا أفلاماً وحلقات" value={s.viewers.titles} />
          <Tile label="فتحوا البث المباشر" value={s.viewers.live} />
        </div>
      </Block>

      <div className="grid gap-6 lg:grid-cols-2">
        <Block id="stats-devices" title="الأجهزة">
          <Bars label="الأجهزة" items={DEVICE_ORDER.map((d) => ({ key: d, label: DEVICE_LABEL[d], value: s.devices[d] }))} />
        </Block>

        <Block id="stats-routes" title="مسارات التشغيل">
          <Bars label="مسارات التشغيل" items={ROUTE_ORDER.map((r) => ({ key: r, label: ROUTE_LABEL[r].label, value: s.routes[r], about: ROUTE_LABEL[r].about }))} />
          <RouteTable s={s} />
          <p className="text-xs text-faint">الجهاز يُعدّ في كل مسار استعمله، فقد يزيد المجموع على عدد المشاهدين.</p>
        </Block>
      </div>

      <Block id="stats-incompatible" title="الأكثر مشاهدة من الملفات غير المتوافقة">
        <p className="text-sm text-muted">أعمال لا تشتغل مباشرة في كل متصفح، مرتبة بعدد من شاهدها: أولها أولى بالتحويل.</p>
        {s.topIncompatible.length === 0 ? (
          <Empty>لم يُشاهَد عمل غير متوافق {within}.</Empty>
        ) : (
          <div className="overflow-x-auto rounded-card border border-line">
            <table className="w-full text-sm">
              <thead className="bg-surface text-muted">
                <tr>
                  <th className="px-3 py-2 text-start font-normal">العمل</th>
                  <th className="px-3 py-2 text-start font-normal">القسم</th>
                  <th className="px-3 py-2 text-start font-normal">التوافق</th>
                  <th className="px-3 py-2 text-start font-normal">شاهده</th>
                  <th className="px-3 py-2 text-start font-normal">منهم في VLC</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {s.topIncompatible.map((t) => (
                  <tr key={t.id}>
                    <td className="px-3 py-2 font-medium">
                      <bdi>{t.name}</bdi>
                    </td>
                    <td className="px-3 py-2 text-muted">{t.sectionName ? <bdi>{t.sectionName}</bdi> : '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2">{COMPAT_LABEL[t.compat]}</td>
                    <td className="whitespace-nowrap px-3 py-2">{devices(t.devices)}</td>
                    <td className="whitespace-nowrap px-3 py-2 text-muted">{count(t.viaVlc)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Block>

      <div className="grid gap-6 lg:grid-cols-2">
        <Block id="stats-live" title="البث المباشر">
          {s.live.length === 0 ? (
            <Empty>لم تُفتح قناة {within}.</Empty>
          ) : (
            <Bars label="مشاهدو القنوات" items={s.live.map((c) => ({ key: String(c.channelId), label: c.name ?? 'قناة محذوفة', value: c.devices }))} />
          )}
        </Block>

        <Block id="stats-rejected" title="الاتصالات الزائدة المرفوضة">
          <Rejected s={s} within={within} />
        </Block>
      </div>
    </>
  );
}

function Block({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="space-y-3">
      <h2 id={id} className="font-medium">
        {title}
      </h2>
      {children}
    </section>
  );
}

function Tile({ label, value, hint }: { label: string; value: number; hint?: string }) {
  return (
    <div className="rounded-card border border-line bg-surface px-4 py-3">
      <p className="text-sm text-muted">{label}</p>
      <p className="text-3xl font-bold tabular-nums">{count(value)}</p>
      {hint && <p className="text-xs text-faint">{hint}</p>}
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-card border border-line bg-surface px-4 py-6 text-center text-muted">{children}</p>;
}

/** One series of horizontal bars; the number is written beside each, the bar only shows the size. */
function Bars({ label, items }: { label: string; items: { key: string; label: string; value: number; about?: string }[] }) {
  const max = Math.max(1, ...items.map((i) => i.value));
  return (
    <ul aria-label={label} className="space-y-2.5">
      {items.map((i) => (
        <li key={i.key} title={i.about ? `${i.label}: ${devices(i.value)}. ${i.about}` : `${i.label}: ${devices(i.value)}`} className="space-y-1">
          <div className="flex items-baseline justify-between gap-3 text-sm">
            <bdi>{i.label}</bdi>
            <span className="tabular-nums text-muted">{devices(i.value)}</span>
          </div>
          <div aria-hidden="true" className="h-2 rounded-full bg-surface-2">
            <div className="h-2 rounded-full bg-accent" style={{ width: `${(i.value / max) * 100}%`, minWidth: i.value > 0 ? '4px' : 0 }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

function RouteTable({ s }: { s: Stats }) {
  const rows = DEVICE_ORDER.filter((d) => ROUTE_ORDER.some((r) => s.routesByDevice[d][r] > 0));
  if (!rows.length) return null;
  return (
    <div className="overflow-x-auto rounded-card border border-line">
      <table className="w-full text-sm">
        <caption className="sr-only">مسارات التشغيل لكل نوع جهاز</caption>
        <thead className="bg-surface text-muted">
          <tr>
            <th className="px-3 py-2 text-start font-normal">الجهاز</th>
            {ROUTE_ORDER.map((r) => (
              <th key={r} className="px-3 py-2 text-start font-normal">
                {ROUTE_LABEL[r].label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">
          {rows.map((d) => (
            <tr key={d}>
              <th scope="row" className="px-3 py-2 text-start font-normal">
                {DEVICE_LABEL[d]}
              </th>
              {ROUTE_ORDER.map((r) => (
                <td key={r} className="px-3 py-2 tabular-nums">
                  {count(s.routesByDevice[d][r])}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Rejected({ s, within }: { s: Stats; within: string }) {
  const r = s.connRejected;
  if (!r.known) return <Empty>سجل Nginx غير مقروء الآن، فعدد المرفوض غير معروف.</Empty>;
  const total = r.stream + r.download;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">
        طلبات رفضها Nginx لأن الجهاز تجاوز عدد الاتصالات المسموح (429). الكثير منها من عنوان واحد يعني برنامج تحميل أو مشغلاً يفتح اتصالات كثيرة، والكثير من عناوين كثيرة يعني أن الحد ضيّق.{' '}
        <Link to="/admin/protection" className="text-accent underline underline-offset-4">
          الحماية والسرعة
        </Link>
      </p>
      {total === 0 ? (
        <Empty>لم يُرفض اتصال {within}.</Empty>
      ) : (
        <>
          <div className="grid gap-3 sm:grid-cols-2">
            <Tile label="عند المشاهدة" value={r.stream} />
            <Tile label="عند التحميل" value={r.download} />
          </div>
          <ul aria-label="أكثر العناوين رفضاً" className="grid gap-2 sm:grid-cols-2">
            {r.addresses.map((a) => (
              <li key={a.ip} className="flex items-baseline justify-between gap-3 rounded-card border border-line bg-surface px-3 py-2 text-sm">
                <bdi dir="ltr" className="font-mono font-medium">
                  {a.ip}
                </bdi>
                <span className="text-muted">{counted(a.count, TIMES)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
