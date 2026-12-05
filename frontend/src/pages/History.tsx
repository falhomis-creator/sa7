// Decision ق-04 — "سجل المشاهدة" (FR-507; contract 3.6). Everything this phone watched, the newest
// first: one line per work, a series by the episode watched last. The list is the phone's own
// (device/store.ts); the page asks the portal only for the cards of those works, sixty at a time,
// as "مفضلتي" does. Nothing of it is sent anywhere.
//   - a line says when the work was last watched and how far: a bar and "متوقف عند 24:15", or
//     "مكتمل", or that it only started, or that it was opened in VLC;
//   - a tap on the line plays at once: the film or the episode from its place, a finished film
//     from its beginning, and after a finished episode the one that follows it;
//   - "x" takes one work out; "مسح السجل" takes all, after one question on the page (no browser
//     dialog). Both forget the places too: what leaves the history leaves "أكمل المشاهدة";
//   - a work that is no longer in the catalogue is not shown and breaks nothing. It is not thrown
//     away either (a section hidden for a day comes back with its history): a line under the list
//     says how many there are and offers to take them out.
import { useQueries } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { CloseIcon, PlayIcon } from '../app/icons';
import { EmptyState, ErrorState, Skeleton } from '../app/states';
import { LibraryTabs } from '../components/LibraryTabs';
import { Poster } from '../components/Poster';
import { clearHistory, lastEpisode, progressOf, removeFromHistory, watchHistory, type Watched } from '../device/store';
import { useDevice } from '../device/useDevice';
import { api } from '../lib/api';
import { clock, counted, num, TITLES, watchedWhen } from '../lib/format';
import type { TitleCard } from '../lib/types';
import { watchPath } from './Title';

/** Contract 3.6 answers up to this many cards at once. */
export const HISTORY_PAGE = 60;

interface CardsAnswer {
  items: TitleCard[];
  missing: string[];
}

/** "الموسم 2 · الحلقة 5" (or "الحلقتان 11 و12", "الحلقات 11 إلى 13"); nothing for a film or numbers not known. */
export function episodeWhere(w: Pick<Watched, 'season' | 'episode' | 'episodeEnd'>): string {
  const season = w.season !== undefined && w.season > 0 ? `الموسم ${num(w.season)}` : '';
  let episode = '';
  if (w.episode !== undefined) {
    const end = w.episodeEnd !== undefined && w.episodeEnd > w.episode ? w.episodeEnd : null;
    episode = end === null ? `الحلقة ${num(w.episode)}` : end === w.episode + 1 ? `الحلقتان ${num(w.episode)} و${num(end)}` : `الحلقات ${num(w.episode)} إلى ${num(end)}`;
  }
  return [season, episode].filter(Boolean).join(' · ');
}

/** How far the work was watched, in the words of the line. */
export function watchedText(w: Pick<Watched, 'state' | 'pos'>): string {
  if (w.state === 'watching') return `متوقف عند ${clock(w.pos)}`;
  if (w.state === 'done') return 'مكتمل';
  return w.state === 'external' ? 'فُتح في VLC' : 'بدأت مشاهدته';
}

/** Where a tap on the line leads, and the word for it. `next`: the episode to go on with; `placed`: the player still keeps the place. */
export function resume(w: Watched, next: string | null, placed: boolean): { to: string; verb: string; follows: boolean } {
  // a finished episode: the one after it, when the player named one (store: lastEpisode)
  if (w.state === 'done' && w.id !== w.t && next !== null && next !== w.id) return { to: watchPath(next), verb: 'تابع', follows: true };
  if (w.state === 'done') return { to: watchPath(w.id), verb: 'أعد مشاهدة', follows: false };
  if (w.state !== 'watching') return { to: watchPath(w.id), verb: 'شغّل', follows: false };
  // the player goes on from the place it keeps; a place it no longer keeps (200 at most) goes in the address
  return { to: placed ? watchPath(w.id) : `${watchPath(w.id)}?t=${String(Math.floor(w.pos))}`, verb: 'أكمل', follows: false };
}

export default function History() {
  const entries = useDevice(watchHistory);
  const [now] = useState(() => Math.floor(Date.now() / 1000));
  const [pages, setPages] = useState(1);
  const [asking, setAsking] = useState(false);
  const ids = entries.map((w) => w.id);
  // As in "مفضلتي": what is asked from the portal is the list as the page found it, so a line
  // taken out only hides, and nothing is asked again. Something watched meanwhile (another tab)
  // makes the page take the list afresh.
  const [asked, setAsked] = useState(ids);
  if (ids.some((id) => !asked.includes(id))) setAsked(ids);
  const page = asked.slice(0, pages * HISTORY_PAGE);
  const chunks: string[] = [];
  for (let i = 0; i < page.length; i += HISTORY_PAGE) chunks.push(page.slice(i, i + HISTORY_PAGE).join(','));
  const results = useQueries({
    queries: chunks.map((c) => ({
      queryKey: ['titles', c] as const,
      queryFn: ({ signal }: { signal: AbortSignal }) => api.get<CardsAnswer>(`/api/titles?ids=${c}`, { signal }),
    })),
  });
  // what a line needs from the phone's other lists (useDevice above reads again when they change)
  const lines = entries.map((w) => ({ w, go: resume(w, w.id === w.t ? null : lastEpisode(w.t), progressOf(w.id) !== null) }));

  const tabs = <LibraryTabs />;
  const heading = <h1 className="text-xl font-bold">سجل المشاهدة</h1>;
  if (entries.length === 0) {
    return (
      <div className="space-y-4">
        {tabs}
        {heading}
        <EmptyState title="لا شيء في سجل المشاهدة بعد">ما تشاهده يظهر هنا، الأحدث أولاً، حتى بعد أن تكمله. السجل محفوظ على هذا الجهاز فقط.</EmptyState>
      </div>
    );
  }

  const cards = new Map(results.flatMap((r) => r.data?.items ?? []).map((c) => [c.id, c] as const));
  const missing = new Set(results.flatMap((r) => r.data?.missing ?? []));
  // a card is there only for what was asked: the lines of the pages opened so far
  const shown = lines.flatMap((l) => {
    const card = cards.get(l.w.t);
    return card ? [{ ...l, card }] : [];
  });
  const gone = entries.filter((w) => missing.has(w.id));
  const failed = results.find((r) => r.isError);
  const loading = results.some((r) => r.isPending);

  return (
    <div className="space-y-4">
      {tabs}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        {heading}
        <span className="text-sm text-muted">{counted(entries.length, TITLES)}</span>
        {!asking && (
          <button type="button" onClick={() => setAsking(true)} className="ms-auto rounded-full border border-danger/60 px-4 py-1.5 text-sm font-medium text-danger hover:bg-danger/10">
            مسح السجل
          </button>
        )}
      </div>
      {asking && (
        <div role="alertdialog" aria-label="تأكيد مسح السجل" className="space-y-3 rounded-card border border-line bg-surface p-4">
          <p className="font-medium">يُمسح سجل مشاهدتك كله من هذا الجهاز ({counted(entries.length, TITLES)})، ومعه مواضع التوقف في «أكمل المشاهدة». مفضلتك تبقى. لا يمكن التراجع.</p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => {
                clearHistory();
                setAsking(false);
              }}
              className="rounded-full bg-danger px-5 py-2 text-sm font-bold text-white"
            >
              نعم، امسح السجل
            </button>
            <button type="button" onClick={() => setAsking(false)} className="rounded-full bg-surface-2 px-5 py-2 text-sm font-medium hover:bg-line">
              إلغاء
            </button>
          </div>
        </div>
      )}
      <p className="text-sm text-muted">الأحدث مشاهدةً أولاً. السجل محفوظ على هذا الجهاز فقط، ولا يراه أحد غيرك.</p>

      {shown.length > 0 && (
        <ul aria-label="سجل المشاهدة" className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
          {shown.map(({ w, go, card }, i) => (
            <li key={w.t} className="flex min-w-0 items-start gap-1 rounded-card bg-surface p-2 ring-1 ring-line hover:ring-accent/60">
              <Line w={w} go={go} card={card} now={now} eager={i < 6} />
              <button
                type="button"
                onClick={() => removeFromHistory(w.t)}
                aria-label={`احذف ${card.name} من السجل`}
                className="grid size-10 shrink-0 place-items-center rounded-full text-muted hover:bg-surface-2 hover:text-ink"
              >
                <CloseIcon className="size-5" />
              </button>
            </li>
          ))}
        </ul>
      )}

      {failed ? (
        <ErrorState error={failed.error} onRetry={() => void failed.refetch()} />
      ) : loading ? (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3" aria-busy="true">
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} className="h-28 w-full" />
          ))}
        </div>
      ) : null}

      {gone.length > 0 && (
        <p role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-card bg-surface-2 px-4 py-3 text-sm text-muted">
          <span>غير متوفر في المكتبة الآن: {counted(gone.length, TITLES)} من سجلّك.</span>
          <button type="button" onClick={() => gone.forEach((w) => removeFromHistory(w.t))} className="font-medium text-accent hover:underline">
            احذفها من السجل
          </button>
        </p>
      )}

      {!failed && !loading && asked.length > page.length && (
        <div className="text-center">
          <button type="button" onClick={() => setPages((n) => n + 1)} className="rounded-full bg-surface-2 px-6 py-2.5 font-medium hover:bg-line">
            عرض المزيد
          </button>
        </div>
      )}
    </div>
  );
}

/** One work: the poster, its name, the episode, how far, and when. The whole of it plays. */
function Line({ w, go, card, now, eager }: { w: Watched; go: ReturnType<typeof resume>; card: TitleCard; now: number; eager: boolean }) {
  const where = episodeWhere(w);
  const status = watchedText(w);
  const when = watchedWhen(w.at, now);
  const done = w.state === 'watching' ? Math.round((w.pos / w.dur) * 100) : 0;
  const label = [`${go.verb} ${card.name}`, where, go.follows ? `${status}، ثم الحلقة التالية` : status, `آخر مشاهدة ${when}`].filter(Boolean).join('، ');
  return (
    <Link to={go.to} aria-label={label} className="group flex min-w-0 flex-1 gap-3 rounded-md outline-offset-4" draggable={false}>
      <div className="relative aspect-[2/3] w-16 shrink-0 overflow-hidden rounded-md bg-surface-2 sm:w-20">
        <Poster id={card.id} tag={card.posterTag} name={card.name} sizes="(min-width: 640px) 80px, 64px" eager={eager} />
        <span className="absolute inset-0 flex items-center justify-center bg-bg/40 opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
          <PlayIcon className="size-6 text-ink" />
        </span>
      </div>
      <div className="min-w-0 flex-1 space-y-1 py-0.5">
        <p className="line-clamp-2 font-medium leading-snug">{card.name}</p>
        {where && <p className="text-sm text-muted">{where}</p>}
        {w.state === 'watching' ? (
          <>
            <div className="h-1 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={done} aria-label="ما شوهد">
              <div className="h-full bg-accent" style={{ width: `${done}%` }} />
            </div>
            <p className="text-xs text-muted">
              متوقف عند <span dir="ltr">{clock(w.pos)}</span>
            </p>
          </>
        ) : w.state === 'done' ? (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
            <span className="rounded-full bg-ok/15 px-2 py-0.5 font-medium text-ok">مكتمل</span>
            {go.follows && <span>اضغط للحلقة التالية</span>}
          </p>
        ) : (
          <p className="text-xs text-muted">{status}</p>
        )}
        <p className="text-xs text-faint">
          آخر مشاهدة: <time dateTime={new Date(w.at * 1000).toISOString()}>{when}</time>
        </p>
      </div>
    </Link>
  );
}
