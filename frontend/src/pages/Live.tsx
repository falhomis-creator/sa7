// T081 — The live channels page (FR-1402; contract 4): the channels in the owner's order, with
// their logos, in tabs by group ("الكل" first). One small request for the whole page; nothing here
// touches the video (FR-1401): a channel opens its player page (/live/<id>, T082).
//
// - The tab chosen is in the address (?g=<group>), so the way back from a channel returns to it.
// - A channel the checker found stopped (T080) is marked "متوقفة" and still opens: it may be back
//   before the next look, and the player says so itself if it is not.
// - The list is asked again every minute while the page is open, so the marks follow the checker.
// - T082: the channel last opened on this phone is offered first ("تابع"), if it is still there.

import { useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { EmptyState, ErrorState, Skeleton } from '../app/states';
import { hueOf } from '../components/Poster';
import { lastChannel } from '../device/store';
import { api } from '../lib/api';
import type { LiveChannel, LiveResponse } from '../lib/types';

export const liveQuery = {
  queryKey: ['live'] as const,
  queryFn: ({ signal }: { signal: AbortSignal }) => api.get<LiveResponse>('/api/live/channels', { signal }),
  staleTime: 30_000,
  refetchInterval: 60_000,
};

/** A channel that the checker found without a moving playlist, or without its file. */
export const isStopped = (c: Pick<LiveChannel, 'status'>): boolean => c.status === 'stalled' || c.status === 'missing';

/** The group asked for in the address, when it is one of the groups on the page; otherwise all. */
export function chosenGroup(raw: string | null, groups: { id: number }[]): number | null {
  if (!raw || !/^\d{1,9}$/.test(raw)) return null;
  const id = Number(raw);
  return groups.some((g) => g.id === id) ? id : null;
}

const GRID = 'grid grid-cols-3 gap-3 sm:grid-cols-4 md:grid-cols-5 lg:grid-cols-6';

export function ChannelLogo({ channel, className = '' }: { channel: Pick<LiveChannel, 'id' | 'name' | 'logo'>; className?: string }) {
  if (channel.logo) return <img src={channel.logo} alt="" loading="lazy" decoding="async" className={`size-full object-contain p-2 ${className}`} />;
  const h = hueOf(`channel-${channel.id}`);
  return (
    <div
      className={`flex size-full items-center justify-center p-2 text-center text-sm font-medium leading-snug text-ink/90 ${className}`}
      style={{ background: `linear-gradient(160deg, hsl(${h} 35% 24%), hsl(${(h + 40) % 360} 30% 12%))` }}
      data-testid="logo-fallback"
    >
      <span className="line-clamp-3">{channel.name}</span>
    </div>
  );
}

function ChannelCard({ channel }: { channel: LiveChannel }) {
  const stopped = isStopped(channel);
  return (
    <li>
      <Link to={`/live/${channel.id}`} className="group block space-y-1.5" aria-label={stopped ? `${channel.name} (متوقفة)` : channel.name}>
        <div className={`relative aspect-video overflow-hidden rounded-card bg-surface-2 ring-accent group-hover:ring-2 group-focus-visible:ring-2 ${stopped ? 'opacity-60' : ''}`}>
          <ChannelLogo channel={channel} />
          {stopped && <span className="absolute inset-x-0 bottom-0 bg-black/70 py-0.5 text-center text-xs text-white">متوقفة</span>}
        </div>
        <p className="truncate text-center text-sm">{channel.name}</p>
      </Link>
    </li>
  );
}

export default function Live() {
  const q = useQuery(liveQuery);
  const [params, setParams] = useSearchParams();

  if (q.isPending) {
    return (
      <div className="space-y-4" aria-busy="true">
        <h1 className="text-xl font-bold">البث المباشر</h1>
        <div className={GRID} aria-hidden="true">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="aspect-video w-full" />
          ))}
        </div>
      </div>
    );
  }
  if (q.isError) {
    return (
      <>
        <h1 className="text-xl font-bold">البث المباشر</h1>
        <ErrorState error={q.error} onRetry={() => void q.refetch()} />
      </>
    );
  }

  const { groups, channels } = q.data;
  const group = chosenGroup(params.get('g'), groups);
  const shown = group === null ? channels : channels.filter((c) => c.groupId === group);
  const last = channels.find((c) => c.id === lastChannel()) ?? null;
  const tab = (on: boolean) => `shrink-0 rounded-full px-4 py-2 text-sm ${on ? 'bg-accent font-medium text-accent-ink' : 'bg-surface-2 hover:bg-line'}`;
  const choose = (id: number | null) => setParams(id === null ? {} : { g: String(id) }, { replace: true });

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">البث المباشر</h1>
      {channels.length === 0 ? (
        <EmptyState title="لا قنوات مباشرة الآن">القنوات تظهر هنا حين يضيفها المشرف.</EmptyState>
      ) : (
        <>
          {last && (
            <Link to={`/live/${last.id}`} className="flex items-center gap-3 rounded-card bg-surface p-3 hover:bg-surface-2" aria-label={`تابع: ${last.name}`}>
              <span className="size-12 shrink-0 overflow-hidden rounded-lg bg-surface-2">
                <ChannelLogo channel={last} className="!p-1 text-[0.6rem]" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-xs text-muted">آخر قناة شاهدتها</span>
                <span className="block truncate font-medium">{last.name}</span>
              </span>
              <span className="rounded-full bg-accent px-4 py-1.5 text-sm font-medium text-accent-ink">تابع</span>
            </Link>
          )}
          {groups.length > 0 && (
            <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-1" role="group" aria-label="مجموعات القنوات">
              <button type="button" aria-pressed={group === null} onClick={() => choose(null)} className={tab(group === null)}>
                الكل
              </button>
              {groups.map((g) => (
                <button key={g.id} type="button" aria-pressed={group === g.id} onClick={() => choose(g.id)} className={tab(group === g.id)}>
                  {g.name}
                </button>
              ))}
            </div>
          )}
          <ul className={GRID} aria-label="القنوات">
            {shown.map((c) => (
              <ChannelCard key={c.id} channel={c} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
