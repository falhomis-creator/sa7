// T102 — "مباريات اليوم" on the home page (FR-401, FR-402, FR-404, FR-405; contract 3.12, x1-x8).
//
// Its own request (GET /api/matches/today, decision x8): the server answers from its database, so
// the card is the same with or without the server's internet, with its "last update" time. Each
// match: the two teams in Arabic where the dictionary has them, the Yemen time or the state, the
// score while it plays and after. A match on a channel opens that channel's player (/live/<id>).
// Playing matches first, then those to come, then the rest (q2); the first MATCHES_SHOWN, the
// others behind "عرض الكل". Folded on this phone, it stays folded (prefs.matchesCollapsed) and
// still says how many play now.
// Hidden by the owner, no match today, maintenance or no answer: nothing at all (never an error
// here: the page under it is what the subscriber came for).

import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { matchesCollapsed, setMatchesCollapsed } from '../device/store';
import { useDevice } from '../device/useDevice';
import { api } from '../lib/api';
import { PredictBar, usePredictions, type SubMatch } from './MatchPredict';

/** `awaiting`: 3 hours after its kickoff the source has not ended it yet (T140, ق-16.3). */
export type MatchStatus = 'scheduled' | 'live' | 'awaiting' | 'finished' | 'postponed' | 'cancelled';
export interface TodayMatch {
  id: number;
  competition: string;
  home: string;
  away: string;
  kickoff: string;
  kickoffLocal: string;
  status: MatchStatus;
  score: { home: number; away: number } | null;
  channelId: number | null;
}
export interface MatchesToday {
  hidden: boolean;
  updatedAt: string | null;
  stale: boolean;
  matches: TodayMatch[];
}

export const MATCHES_KEY = ['matches', 'today'] as const;
/** Asked again this often while a match plays (the server fetches every 5 minutes then)... */
export const LIVE_EVERY_MS = 2 * 60_000;
/** ...and this often otherwise. */
export const IDLE_EVERY_MS = 10 * 60_000;
/** Shown before "عرض الكل". */
export const MATCHES_SHOWN = 5;

/** How soon to ask again: sooner while a match plays. */
export const refreshEvery = (data: MatchesToday | undefined): number => (data?.matches.some((m) => m.status === 'live') ? LIVE_EVERY_MS : IDLE_EVERY_MS);

const ORDER: Record<MatchStatus, number> = { live: 0, scheduled: 1, awaiting: 2, finished: 2, postponed: 3, cancelled: 3 };
/** Playing first, then to come, then the rest; each group by kickoff (the server's order). */
export const ordered = (list: readonly TodayMatch[]): TodayMatch[] => list.map((m, i) => ({ m, i })).sort((a, b) => ORDER[a.m.status] - ORDER[b.m.status] || a.i - b.i).map((x) => x.m);

/** "5:23 م" in Yemen time, whatever the phone's own clock says. */
export function yemenTime(iso: string): string {
  return new Date(iso).toLocaleTimeString('ar', { timeZone: 'Asia/Aden', hour: 'numeric', minute: '2-digit', numberingSystem: 'latn' });
}
/** "21:45" (24 hours, from the server) as the phone shows times: "9:45 م". */
export function clock12(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'ص' : 'م'}`;
}

const STATE: Record<Exclude<MatchStatus, 'scheduled'>, { label: string; tone: string }> = {
  live: { label: 'جارية', tone: 'text-danger' },
  awaiting: { label: 'بانتظار النتيجة', tone: 'text-muted' },
  finished: { label: 'انتهت', tone: 'text-muted' },
  postponed: { label: 'مؤجلة', tone: 'text-warn' },
  cancelled: { label: 'ملغاة', tone: 'text-muted' },
};

export function MatchesCard() {
  const q = useQuery({
    queryKey: MATCHES_KEY,
    queryFn: ({ signal }) => api.get<MatchesToday>('/api/matches/today', { signal }),
    staleTime: 60_000,
    refetchInterval: (query) => refreshEvery(query.state.data),
    refetchOnWindowFocus: true,
    retry: 1,
  });
  const collapsed = useDevice(matchesCollapsed);
  // T129.5: the matches the owner opened for predictions (T131.3: the same look as the home page's card)
  const rounds = usePredictions(Boolean(q.data && !q.data.hidden && q.data.matches.length));
  const [all, setAll] = useState(false);
  const data = q.data;
  if (!data || data.hidden || data.matches.length === 0) return null;

  const list = ordered(data.matches);
  const playing = list.filter((m) => m.status === 'live').length;
  const shown = all ? list : list.slice(0, MATCHES_SHOWN);
  const summary = playing ? `جارية الآن: ${playing} · اليوم: ${list.length}` : `اليوم: ${list.length}`;

  return (
    <section aria-labelledby="matches-title" className="rounded-card border border-line bg-surface">
      <button
        type="button"
        aria-expanded={!collapsed}
        aria-controls="matches-list"
        onClick={() => setMatchesCollapsed(!collapsed)}
        className="flex w-full items-center gap-3 px-4 py-3 text-start"
      >
        <h2 id="matches-title" className="font-bold">
          مباريات اليوم
        </h2>
        <span className={`text-sm ${playing ? 'text-danger' : 'text-muted'}`}>
          {playing > 0 && <span aria-hidden className="me-1.5 inline-block size-2 animate-pulse rounded-full bg-danger align-middle" />}
          {summary}
        </span>
        <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className={`ms-auto size-5 shrink-0 text-muted transition-transform ${collapsed ? '' : 'rotate-180'}`}>
          <path d="m6 9 6 6 6-6" />
        </svg>
        <span className="sr-only">{collapsed ? 'إظهار المباريات' : 'طي المباريات'}</span>
      </button>
      {!collapsed && (
        <div id="matches-list" className="border-t border-line">
          <ul aria-label="مباريات اليوم" className="divide-y divide-line">
            {shown.map((m) => (
              <li key={m.id} aria-label={`${m.home} ضد ${m.away}`}>
                <MatchLine m={m} />
                {rounds.has(m.id) && <PredictBar match={rounds.get(m.id) as SubMatch} />}
              </li>
            ))}
          </ul>
          {list.length > MATCHES_SHOWN && (
            <button type="button" onClick={() => setAll((x) => !x)} className="w-full border-t border-line px-4 py-2.5 text-sm font-medium text-accent">
              {all ? 'عرض أقل' : `عرض الكل (${list.length})`}
            </button>
          )}
          {data.updatedAt && (
            <p className={`border-t border-line px-4 py-2 text-xs ${data.stale ? 'text-warn' : 'text-faint'}`}>
              آخر تحديث: {yemenTime(data.updatedAt)}
              {data.stale && ' · قد لا تكون النتائج محدّثة'}
            </p>
          )}
        </div>
      )}
    </section>
  );
}

function MatchLine({ m }: { m: TodayMatch }) {
  const st = m.status === 'scheduled' ? null : STATE[m.status];
  const body = (
    <div className="flex items-center gap-3 px-4 py-3">
      <div className="min-w-0 flex-1">
        <p className="truncate text-xs text-muted">{m.competition}</p>
        <p className="mt-0.5 flex items-center gap-2 font-medium">
          <span className="min-w-0 truncate">{m.home}</span>
          {m.score ? (
            <span dir="ltr" className={`shrink-0 rounded-md px-1.5 font-mono text-sm ${m.status === 'live' ? 'bg-danger/15 text-danger' : 'bg-surface-2'}`}>
              {/* right to left: the home team's goals beside its name */}
              {m.score.away} - {m.score.home}
            </span>
          ) : (
            <span className="shrink-0 text-faint">-</span>
          )}
          <span className="min-w-0 truncate">{m.away}</span>
        </p>
      </div>
      <div className="shrink-0 text-end text-sm">
        {st ? <p className={`font-medium ${st.tone}`}>{st.label}</p> : <p className="font-medium">{clock12(m.kickoffLocal)}</p>}
        {m.channelId !== null && <p className="text-xs text-accent">شاهد ‹</p>}
      </div>
    </div>
  );
  if (m.channelId === null) return body;
  return (
    <Link to={`/live/${m.channelId}`} aria-label={`${m.home} ضد ${m.away}: شاهد على القناة`} className="block hover:bg-surface-2">
      {body}
    </Link>
  );
}
