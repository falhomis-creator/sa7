// T120 — Telling a subscriber, inside the portal, that what he asked for is there (FR-1104) or that
// the problem he reported is fixed (FR-1203; contract 3.12).
//
// The phone keeps the numbers of its requests (T095, v4) and of its reports. When the portal opens,
// it asks the state of those it has not been told about yet, in the background:
//   GET /api/requests/status?ids=…   a request now "done", its title visible (v5)
//   GET /api/reports/status?ids=…    a report now "resolved", its title visible
// Each becomes a clear bar at the top, "تم توفير طلبك: …" or "تم حل المشكلة في: …", with a button to
// the title. Once shown it is remembered on the phone (the key "noticed"): it stays for this
// visit until closed, and does not come back on the next (o1). Asked again when the subscriber comes
// back to the portal; never every few minutes. No answer, maintenance: nothing, never an error.
// On the players (/watch/…, /live/<id>) it waits: the picture comes first (as e5).

import { useQueries } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { CloseIcon } from '../app/icons';
import { isNoticed, markNoticed, myReports, myRequests, type NoticeKind } from '../device/store';
import { api } from '../lib/api';
import type { TitleCard } from '../lib/types';
import { onPlayer } from './AnnouncementBar';

export interface Notice {
  kind: NoticeKind;
  id: number;
  title: TitleCard;
}
interface StateItem {
  id: number;
  status: string;
  title: TitleCard | null;
}

/** Shown at once at most; the others after one is closed. */
export const NOTICES_SHOWN = 3;
export const NOTICE_TEXT: Record<NoticeKind, string> = { requests: 'تم توفير طلبك:', reports: 'تم حل المشكلة في:' };
const BUTTON: Record<NoticeKind, string> = { requests: 'شاهده الآن', reports: 'افتحه' };
const DONE: Record<NoticeKind, string> = { requests: 'done', reports: 'resolved' };

/** What the answers have to tell: provided or resolved, with a title the subscriber can open. */
export function noticesFrom(kind: NoticeKind, items: readonly StateItem[]): Notice[] {
  return items.filter((s) => s.status === DONE[kind] && s.title).map((s) => ({ kind, id: s.id, title: s.title as TitleCard }));
}

const ASK: [NoticeKind, () => number[], string][] = [
  ['requests', myRequests, '/api/requests/status'],
  ['reports', myReports, '/api/reports/status'],
];

export function ResolvedNotices() {
  // the numbers not told yet, as they were when the portal opened (a request sent during this
  // visit cannot be provided before the next)
  const [ids] = useState(() => ASK.map(([kind, mine]) => mine().filter((id) => !isNoticed(kind, id))));
  const answers = useQueries({
    queries: ASK.map(([kind, , path], i) => ({
      queryKey: ['notices', kind, ids[i]],
      queryFn: ({ signal }: { signal: AbortSignal }) => api.get<{ items: StateItem[] }>(`${path}?ids=${(ids[i] ?? []).join(',')}`, { signal }),
      enabled: (ids[i] ?? []).length > 0,
      staleTime: 5 * 60_000,
      refetchOnWindowFocus: true,
      retry: false,
    })),
  });
  const [closed, setClosed] = useState<string[]>([]);
  const player = onPlayer(useLocation().pathname);

  // only numbers not told when the portal opened were asked: all they tell is for this visit
  const requests = answers[0]?.data;
  const reports = answers[1]?.data;
  const shown = [...noticesFrom('requests', requests?.items ?? []), ...noticesFrom('reports', reports?.items ?? [])];
  const shownKey = shown.map((n) => `${n.kind}:${n.id}`).join(',');
  useEffect(() => {
    // told: remembered on the phone at once, so the next visit does not tell it again
    for (const kind of ['requests', 'reports'] as const) {
      const ids = shownKey.split(',').filter((k) => k.startsWith(`${kind}:`)).map((k) => Number(k.slice(kind.length + 1)));
      markNoticed(kind, ids);
    }
  }, [shownKey]);

  const open = shown.filter((n) => !closed.includes(`${n.kind}:${n.id}`)).slice(0, NOTICES_SHOWN);
  if (player || !open.length) return null;
  const close = (n: Notice) => setClosed((c) => [...c, `${n.kind}:${n.id}`]);
  return (
    <section aria-label="إشعارات" className="mb-4 space-y-2">
      {open.map((n) => (
        <div key={`${n.kind}:${n.id}`} role="status" className="flex items-center gap-3 rounded-card border border-ok/50 bg-ok/15 px-3 py-2.5 text-sm">
          <p className="min-w-0 flex-1 leading-relaxed [overflow-wrap:anywhere]">
            {NOTICE_TEXT[n.kind]} <strong className="font-bold">{n.title.name}</strong>
          </p>
          <Link to={`/title/${n.title.id}`} onClick={() => close(n)} className="shrink-0 rounded-full bg-ok px-3 py-1.5 text-xs font-bold text-bg">
            {BUTTON[n.kind]}
          </Link>
          <button type="button" onClick={() => close(n)} aria-label={`إغلاق: ${NOTICE_TEXT[n.kind]} ${n.title.name}`} className="-m-1.5 grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-ink">
            <CloseIcon className="size-4" />
          </button>
        </div>
      ))}
    </section>
  );
}
