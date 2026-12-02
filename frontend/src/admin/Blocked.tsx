// T074 — "المحاولات المرفوضة" (FR-208; contract 6.5).
//
// What the server refused on /s/ and /dl/ (video and downloads): by day, address and reason, with
// the count, the last program (User-Agent) and the last file asked. Filters: today, 7 or 30 days,
// and one reason. The addresses refused most come first: who to look at in the network.
// Read again every 30 seconds.

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { ErrorState, Spinner } from '../app/states';
import { ADMIN_KEY, adminApi } from './api';

export type Reason = 'blocked_agent' | 'bad_grant' | 'expired' | 'ip_mismatch' | 'maintenance' | 'not_found';
export interface BlockedItem {
  day: string;
  ip: string;
  reason: Reason;
  count: number;
  firstAt: string;
  lastAt: string;
  userAgent: string | null;
  samplePath: string | null;
}
export interface BlockedData {
  from: string;
  items: BlockedItem[];
  totals: Record<Reason, number>;
  addresses: { ip: string; count: number; lastAt: string; reasons: Reason[] }[];
}

/** What each reason means for the owner, and what to do about it. */
export const REASON: Record<Reason, { label: string; about: string }> = {
  blocked_agent: { label: 'برنامج تحميل', about: 'برنامج من قائمة البرامج المحظورة (IDM، 1DM...). القائمة تعمل؛ تعديلها من «الحماية والسرعة».' },
  ip_mismatch: { label: 'رابط من جهاز آخر', about: 'رابط تشغيل نُسخ وفُتح من عنوان غير الذي طلبه: مشاركة رابط أو برنامج ينقل الرابط.' },
  expired: { label: 'رابط منتهي', about: 'رابط تشغيل قديم فُتح بعد انتهاء صلاحيته. القليل منه طبيعي (جوال نام وعاد).' },
  bad_grant: { label: 'رابط مزوّر أو تالف', about: 'رابط لم تصدره الاستراحة أو عُدّل. التكرار الكثير من عنوان واحد محاولة تخمين.' },
  not_found: { label: 'ملف غير موجود', about: 'الملف حُذف أو نُقل على الـ NAS بعد إصدار الرابط. «تحديث المكتبة» يصلح الفهرس.' },
  maintenance: { label: 'أثناء الصيانة', about: 'طلب تشغيل وصل والصيانة مفعّلة.' },
};
const REASONS = Object.keys(REASON) as Reason[];
const DAYS = [
  { days: 1, label: 'اليوم' },
  { days: 7, label: '7 أيام' },
  { days: 30, label: '30 يوماً' },
] as const;

const time = (iso: string) => new Date(iso).toLocaleString('ar-YE', { dateStyle: 'short', timeStyle: 'short', timeZone: 'Asia/Aden' });
const nf = new Intl.NumberFormat('ar-YE-u-nu-latn');

export default function Blocked() {
  const [days, setDays] = useState<number>(7);
  const [reason, setReason] = useState<Reason | null>(null);
  const q = useQuery({
    queryKey: [ADMIN_KEY, 'blocked', days, reason],
    queryFn: () => adminApi.get<BlockedData>('/api/admin/blocked', { query: { days, ...(reason ? { reason } : {}) } }),
    staleTime: 0,
    refetchInterval: 30_000,
    placeholderData: (prev) => prev,
  });

  const chip = (on: boolean) => `rounded-full px-3 py-1.5 text-sm ${on ? 'bg-accent font-medium text-accent-ink' : 'bg-surface-2 hover:bg-line'}`;
  const total = q.data ? REASONS.reduce((n, r) => n + (q.data.totals[r] ?? 0), 0) : 0;

  return (
    <section className="space-y-5">
      <header className="space-y-1">
        <h1 className="text-xl font-bold">المحاولات المرفوضة</h1>
        <p className="text-sm text-muted">ما رفضه السيرفر من طلبات المشاهدة والتنزيل. العنوان هو عنوان الجهاز في الشبكة، فتعرف منه المشترك.</p>
      </header>

      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="المدة">
        {DAYS.map((d) => (
          <button key={d.days} type="button" aria-pressed={days === d.days} onClick={() => setDays(d.days)} className={chip(days === d.days)}>
            {d.label}
          </button>
        ))}
        <button type="button" onClick={() => void q.refetch()} className="ms-auto text-sm text-muted underline underline-offset-4">
          تحديث الآن
        </button>
      </div>

      {q.isPending ? (
        <Spinner />
      ) : q.isError ? (
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      ) : (
        <>
          <div className="flex flex-wrap gap-2" role="group" aria-label="السبب">
            <button type="button" aria-pressed={reason === null} onClick={() => setReason(null)} className={chip(reason === null)}>
              الكل ({nf.format(total)})
            </button>
            {REASONS.map((r) => (
              <button key={r} type="button" aria-pressed={reason === r} onClick={() => setReason(r)} className={chip(reason === r)} title={REASON[r].about}>
                {REASON[r].label} ({nf.format(q.data.totals[r] ?? 0)})
              </button>
            ))}
          </div>

          {reason && <p className="text-sm text-muted">{REASON[reason].about}{reason === 'blocked_agent' && <> <Link to="/admin/protection" className="text-accent underline underline-offset-4">تعديل القائمة</Link></>}</p>}

          {q.data.items.length === 0 ? (
            <p role="status" className="rounded-card border border-line bg-surface px-4 py-6 text-center text-muted">
              لا محاولات مرفوضة {days === 1 ? 'اليوم' : `في آخر ${days === 7 ? '7 أيام' : '30 يوماً'}`}{reason ? ` بسبب «${REASON[reason].label}»` : ''}.
            </p>
          ) : (
            <>
              <section aria-labelledby="top-title" className="space-y-2">
                <h2 id="top-title" className="font-medium">
                  أكثر العناوين رفضاً
                </h2>
                <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                  {q.data.addresses.map((a) => (
                    <li key={a.ip} className="rounded-card border border-line bg-surface px-3 py-2">
                      <bdi dir="ltr" className="font-mono font-medium">
                        {a.ip}
                      </bdi>
                      <span className="ms-2 text-sm text-muted">{nf.format(a.count)} مرة</span>
                      <span className="block text-xs text-faint">
                        {a.reasons.map((r) => REASON[r]?.label ?? r).join('، ')} · آخرها {time(a.lastAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>

              <div className="overflow-x-auto rounded-card border border-line">
                <table className="w-full text-sm">
                  <thead className="bg-surface text-muted">
                    <tr>
                      <th className="px-3 py-2 text-start font-normal">آخر مرة</th>
                      <th className="px-3 py-2 text-start font-normal">العنوان</th>
                      <th className="px-3 py-2 text-start font-normal">السبب</th>
                      <th className="px-3 py-2 text-start font-normal">العدد</th>
                      <th className="px-3 py-2 text-start font-normal">البرنامج والملف</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {q.data.items.map((i) => (
                      <tr key={`${i.day}|${i.ip}|${i.reason}`}>
                        <td className="whitespace-nowrap px-3 py-2 text-muted">{time(i.lastAt)}</td>
                        <td className="px-3 py-2">
                          <bdi dir="ltr" className="font-mono">
                            {i.ip}
                          </bdi>
                        </td>
                        <td className="px-3 py-2" title={REASON[i.reason]?.about}>
                          {REASON[i.reason]?.label ?? i.reason}
                        </td>
                        <td className="px-3 py-2">{nf.format(i.count)}</td>
                        <td className="max-w-md px-3 py-2">
                          <span dir="ltr" className="block truncate font-mono text-xs" title={i.userAgent ?? ''}>
                            {i.userAgent ?? 'بلا User-Agent'}
                          </span>
                          {i.samplePath && (
                            <span dir="auto" className="block truncate text-xs text-faint" title={i.samplePath}>
                              {i.samplePath}
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              {q.data.items.length >= 500 && <p className="text-xs text-faint">تظهر أحدث 500 فقط؛ اختر سبباً أو مدة أقصر لترى غيرها.</p>}
            </>
          )}
        </>
      )}
    </section>
  );
}
