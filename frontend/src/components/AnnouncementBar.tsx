// T094 — The owner's announcements at the top of every page (FR-1301, FR-1302; contract 3.12).
//
// At most three, in his order. An offer or a piece of news has a ✕: closed on this phone, it stays
// closed until he changes what it says. A maintenance notice has none. A link opens the page of the
// portal in place, or an outside address in a new tab. Asked again every five minutes and when the
// phone comes back to the portal; if the server does not answer, nothing is shown (never an error
// here: the page under it is what the subscriber came for).
// On the two players (/watch/…, /live/<id>) only a maintenance notice shows: the picture comes first.

import { useQuery } from '@tanstack/react-query';
import { Link, useLocation } from 'react-router';
import { CloseIcon } from '../app/icons';
import { dismissAnnouncement, isDismissed } from '../device/store';
import { useDevice } from '../device/useDevice';
import { api } from '../lib/api';

export type AnnouncementKind = 'offer' | 'news' | 'maintenance';
export interface Announcement {
  id: number;
  kind: AnnouncementKind;
  text: string;
  link: string | null;
  version: number;
  dismissible: boolean;
}

export const ANNOUNCEMENTS_KEY = ['announcements'] as const;
export const ANNOUNCEMENTS_EVERY_MS = 5 * 60_000;

const TONE: Record<AnnouncementKind, string> = {
  offer: 'border-accent/40 bg-accent/15',
  news: 'border-info/40 bg-info/10',
  maintenance: 'border-warn/50 bg-warn/15',
};
export const KIND_WORD: Record<AnnouncementKind, string> = { offer: 'عرض', news: 'تنويه', maintenance: 'صيانة' }; // news: shown as «تنويه» (owner, 2026-12-03)
const WORD_TONE: Record<AnnouncementKind, string> = { offer: 'bg-accent text-accent-ink', news: 'bg-info text-bg', maintenance: 'bg-warn text-bg' };

const inside = (link: string) => link.startsWith('/') && !link.startsWith('//');
export const onPlayer = (path: string) => /^\/(watch|live)\/[^/]+/.test(path);

export function AnnouncementBar() {
  const q = useQuery({
    queryKey: ANNOUNCEMENTS_KEY,
    queryFn: ({ signal }) => api.get<{ items: Announcement[] }>('/api/announcements', { signal }),
    staleTime: 60_000,
    refetchInterval: ANNOUNCEMENTS_EVERY_MS,
    refetchOnWindowFocus: true,
    retry: 1,
  });
  const player = onPlayer(useLocation().pathname);
  const items = (q.data?.items ?? []).filter((a) => !player || a.kind === 'maintenance');
  // read again when a closing is written (this tab or another)
  const shown = useDevice(() => items.filter((a) => !(a.dismissible && isDismissed(a.id, a.version))));
  if (!shown.length) return null;
  return (
    <section aria-label="إعلانات" className="mb-4 space-y-2">
      {shown.map((a) => (
        <div key={a.id} role={a.kind === 'maintenance' ? 'alert' : 'status'} className={`flex items-start gap-3 rounded-card border px-3 py-2.5 text-sm ${TONE[a.kind]}`}>
          <span className={`mt-0.5 shrink-0 rounded-full px-2 py-0.5 text-xs font-bold ${WORD_TONE[a.kind]}`}>{KIND_WORD[a.kind]}</span>
          <p className="min-w-0 flex-1 leading-relaxed [overflow-wrap:anywhere]">
            {a.text}
            {a.link && (
              <>
                {' '}
                {inside(a.link) ? (
                  <Link to={a.link} className="font-medium text-accent underline underline-offset-4">
                    التفاصيل
                  </Link>
                ) : (
                  <a href={a.link} target="_blank" rel="noopener noreferrer" className="font-medium text-accent underline underline-offset-4">
                    التفاصيل
                  </a>
                )}
              </>
            )}
          </p>
          {a.dismissible && (
            <button type="button" onClick={() => dismissAnnouncement(a.id, a.version)} aria-label={`إغلاق: ${a.text}`} className="-m-1.5 grid size-9 shrink-0 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-ink">
              <CloseIcon className="size-4" />
            </button>
          )}
        </div>
      ))}
    </section>
  );
}
