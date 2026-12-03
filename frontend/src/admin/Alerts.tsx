// T097 — What waits for the owner, at the top of every admin page (FR-1203: "تنبيه فوري"; SC-011:
// a report or a request shows in /admin within 10 seconds).
//
// From GET /api/admin/me, asked every 10 seconds, also while the tab is in the background:
//   - a chip in the header for each thing that waits, linking to its page: maintenance on, channels
//     that stopped, titles with open reports, new requests, new libraries to activate
//   - the same number beside the page's name in the menu, and a line for each on the overview
//   - the browser tab's title starts with the total, "(3) لوحة الإدارة…", for a tab left open
//   - a report or request that arrives while the panel is open is said once (a polite live region,
//     for a screen reader too) and its chip stands out until its page is opened

import { useState } from 'react';
import { Link, useLocation } from 'react-router';
import type { AdminMe } from './api';

export const ME_EVERY_MS = 10_000;

export type AlertKey = 'channelsDown' | 'reports' | 'requests' | 'pendingSections';
export interface Alert {
  key: AlertKey;
  /** The admin page it belongs to, under /admin. */
  page: string;
  count: number;
  /** The chip in the header. */
  chip: string;
  /** The line on the overview. */
  line: string;
  /** Read by a screen reader with the chip (the chip itself is short). */
  label: string;
  tone: 'danger' | 'warn' | 'info';
}

const many = (n: number, one: string, two: string, few: string, more: string) => (n === 1 ? one : n === 2 ? two : n <= 10 ? `${n} ${few}` : `${n} ${more}`);

/** What waits, the most urgent first; nothing for a count of 0. */
export function alertsOf(me: AdminMe): Alert[] {
  const a = me.alerts;
  const out: Alert[] = [];
  if (a.channelsDown > 0)
    out.push({ key: 'channelsDown', page: 'channels', count: a.channelsDown, tone: 'danger', chip: `قنوات توقفت: ${a.channelsDown}`, label: `قنوات توقفت: ${a.channelsDown}`, line: `${many(a.channelsDown, 'قناة مباشرة توقفت', 'قناتان مباشرتان توقفتا', 'قنوات مباشرة توقفت', 'قناة مباشرة توقفت')} ولم تطّلع عليها بعد.` });
  if (a.reports > 0)
    out.push({ key: 'reports', page: 'reports', count: a.reports, tone: 'danger', chip: `بلاغات: ${a.reports}`, label: `أعمال عليها بلاغات مفتوحة: ${a.reports}`, line: `${many(a.reports, 'عمل عليه بلاغات مفتوحة', 'عملان عليهما بلاغات مفتوحة', 'أعمال عليها بلاغات مفتوحة', 'عملاً عليها بلاغات مفتوحة')}.` });
  if (a.requests > 0)
    out.push({ key: 'requests', page: 'requests', count: a.requests, tone: 'info', chip: `طلبات جديدة: ${a.requests}`, label: `طلبات جديدة: ${a.requests}`, line: `${many(a.requests, 'طلب جديد', 'طلبان جديدان', 'طلبات جديدة', 'طلباً جديداً')} من المشتركين.` });
  if (a.pendingSections > 0)
    out.push({ key: 'pendingSections', page: 'sections', count: a.pendingSections, tone: 'warn', chip: `أقسام جديدة: ${a.pendingSections}`, label: `أقسام جديدة بانتظار التفعيل: ${a.pendingSections}`, line: `${many(a.pendingSections, 'قسم جديد', 'قسمان جديدان', 'أقسام جديدة', 'قسماً جديداً')} من Jellyfin بانتظار التفعيل.` });
  return out;
}

/** The number beside a page's name in the menu (0: none). */
export function countFor(me: AdminMe, page: string): number {
  return alertsOf(me).find((a) => a.page === page)?.count ?? 0;
}

/** The tab's title with the total in front: "(3) لوحة الإدارة - …". */
export function titleWith(base: string, me: AdminMe): string {
  const n = alertsOf(me).reduce((s, a) => s + a.count, 0);
  return n > 0 ? `(${n > 99 ? '99+' : n}) ${base}` : base;
}

const TONE = { danger: 'bg-danger/15 text-danger', warn: 'bg-warn/15 text-warn', info: 'bg-info/15 text-info' } as const;

type Watched = 'reports' | 'requests';
const WATCHED: readonly Watched[] = ['reports', 'requests'];

/**
 * Reports and requests that arrived since the panel was opened, until their page is opened. What
 * was seen is kept as counts and adjusted while rendering (no effect): the count when the panel
 * opened, the count when the page was last opened, and lower whenever the count went down.
 */
function useArrivals(me: AdminMe): { fresh: Set<AlertKey>; said: string } {
  const page = useLocation().pathname.replace(/^\/admin\/?/, '').split('/')[0];
  const [seen, setSeen] = useState<Record<Watched, number> | null>(null);
  const now = { reports: me.alerts.reports, requests: me.alerts.requests };
  if (seen === null) {
    setSeen(now);
    return { fresh: new Set(), said: '' };
  }
  const next = { ...seen };
  for (const k of WATCHED) if (now[k] < next[k] || (page === k && now[k] !== next[k])) next[k] = now[k];
  if (WATCHED.some((k) => next[k] !== seen[k])) setSeen(next);
  const fresh = new Set<AlertKey>(WATCHED.filter((k) => now[k] > next[k]));
  const said = [fresh.has('reports') ? 'وصل بلاغ جديد.' : '', fresh.has('requests') ? 'وصل طلب جديد.' : ''].filter(Boolean).join(' ');
  return { fresh, said };
}

export function HeaderAlerts({ me }: { me: AdminMe }) {
  const { fresh, said } = useArrivals(me);
  return (
    <>
      {me.maintenance && (
        <Link to="/admin/protection" className="shrink-0 rounded-full bg-danger/15 px-3 py-1 text-sm text-danger">
          الصيانة مفعّلة
        </Link>
      )}
      {alertsOf(me).map((a) => (
        <Link
          key={a.key}
          to={`/admin/${a.page}`}
          aria-label={a.label}
          className={`shrink-0 rounded-full px-3 py-1 text-sm ${TONE[a.tone]} ${fresh.has(a.key) ? 'ring-2 ring-current motion-safe:animate-pulse' : ''}`}
          data-fresh={fresh.has(a.key) || undefined}
        >
          {a.chip}
        </Link>
      ))}
      {/* not role="status": the pages have their own messages with that role */}
      <div aria-live="polite" className="sr-only" data-testid="arrivals">
        {said}
      </div>
    </>
  );
}

export function OverviewAlerts({ me }: { me: AdminMe }) {
  const list = alertsOf(me);
  if (!list.length) return null;
  return (
    <ul className="space-y-2" aria-label="ما ينتظرك">
      {list.map((a) => (
        <li key={a.key} role={a.key === 'channelsDown' ? 'alert' : 'status'} className={`rounded-lg px-4 py-3 text-sm ${TONE[a.tone]}`}>
          {a.line}{' '}
          <Link to={`/admin/${a.page}`} className="underline underline-offset-4">
            افتح الصفحة
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The menu's number: a small round count after the page's name. */
export function NavCount({ n }: { n: number }) {
  if (n <= 0) return null;
  return (
    <span aria-hidden="true" className="ms-2 inline-grid min-w-5 place-items-center rounded-full bg-danger px-1.5 text-xs font-bold text-white">
      {n > 99 ? '99+' : n}
    </span>
  );
}
