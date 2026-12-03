// T057 — The audio player (FR-109): one playlist for the whole visit (audioQueue.ts), shown as a bar
// above the bottom navigation, so it goes on while the subscriber browses and with the screen off.
//
//   AudioProvider   in the page frame (app/Layout.tsx): one AudioQueue for the visit
//   useAudio()      the queue, for the pages that start playlists (Title, Section) and the video
//                   player (which pauses it)
//   AudioBar        the bar: the track, previous / play / next, the playlist, close
//   queueFromSection / sectionLoader: the playlist of an audio section, in the order the
//                   subscriber sees it (the section page's own cache when there is one)
import type { InfiniteData, QueryClient } from '@tanstack/react-query';
import { createContext, useContext, useState, useSyncExternalStore, type ReactNode } from 'react';
import { CloseIcon, PlayIcon } from '../app/icons';
import { VlcCone } from '../components/BadgeChips';
import { api, imageUrl } from '../lib/api';
import type { SectionPage, SectionSort, TitleCard, SectionChoice } from '../lib/types';
import { AudioQueue, type QueueItem, type QueueState } from './audioQueue';
import { browserCaps } from './capabilities';

const Ctx = createContext<AudioQueue | null>(null);

export function AudioProvider({ children }: { children: ReactNode }) {
  const [queue] = useState(
    () =>
      new AudioQueue({
        caps: browserCaps,
        session: typeof navigator !== 'undefined' && 'mediaSession' in navigator ? navigator.mediaSession : null,
        metadata: (m) => (typeof MediaMetadata === 'undefined' ? m : new MediaMetadata(m)),
      }),
  );
  return <Ctx.Provider value={queue}>{children}</Ctx.Provider>;
}

export const useAudio = (): AudioQueue | null => useContext(Ctx);

const NONE: QueueState = { items: [], index: 0, playing: false, loading: false, time: 0, duration: 0, notice: null };
const noop = () => () => undefined;
export function useAudioState(): QueueState {
  const q = useAudio();
  return useSyncExternalStore(q?.subscribe ?? noop, q?.getState ?? (() => NONE));
}

// ---- playlists from a section ----

export const cardToItem = (t: TitleCard, sectionName: string | null): QueueItem => ({ id: t.id, name: t.name, sub: sectionName, posterTag: t.posterTag });

/** The rest of a section, page after page (40 at a time, contract 3.4), from `offset`. */
export function sectionLoader(sectionId: number | string, sort: SectionSort, offset: number | null, choice: SectionChoice = {}): (() => Promise<QueueItem[]>) | undefined {
  let next = offset;
  if (next === null) return undefined;
  return async () => {
    if (next === null) return [];
    const page = await api.get<SectionPage>(`/api/sections/${encodeURIComponent(String(sectionId))}/items`, { query: { sort, ...choice, offset: next, limit: 40 } });
    next = page.nextOffset;
    return page.items.map((t) => cardToItem(t, page.section.name));
  };
}

/**
 * The playlist that starts at `start`: the section as the subscriber last saw it on its page (the
 * pages already loaded, then the rest), or, coming from elsewhere (search, the home page), this
 * track followed by the section from its start.
 */
export function queueFromSection(qc: QueryClient, sectionId: number, start: QueueItem): { items: QueueItem[]; index: number; more?: () => Promise<QueueItem[]> } {
  for (const [key, data] of qc.getQueriesData<InfiniteData<SectionPage>>({ queryKey: ['section', String(sectionId)] })) {
    const pages = data?.pages ?? [];
    const cards = pages.flatMap((p) => p.items);
    const index = cards.findIndex((c) => c.id === start.id);
    if (index < 0) continue;
    const name = pages[0]?.section.name ?? null;
    const last = pages[pages.length - 1]; // not .at(-1): missing before iOS 15.4
    // the song started keeps what its own page knows (the artist), which the list does not carry
    const items = cards.map((c, i) => (i === index ? start : cardToItem(c, name)));
    return { items, index, more: sectionLoader(sectionId, key[2] as SectionSort, last?.nextOffset ?? null, (key[3] ?? {}) as SectionChoice) };
  }
  return { items: [start], index: 0, more: sectionLoader(sectionId, 'added', 0) };
}

// ---- the bar ----

const clock = (s: number): string => {
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
};

export function AudioBar() {
  const q = useAudio();
  const s = useAudioState();
  const [list, setList] = useState(false);
  if (!q || s.items.length === 0) return null;
  const item = s.items[s.index];
  if (!item) return null;
  const art = imageUrl(item.id, item.posterTag, { width: 120 });
  return (
    <section
      aria-label="المشغل الصوتي"
      className="fixed inset-x-0 bottom-[calc(var(--spacing-bottomnav)+env(safe-area-inset-bottom))] z-30 border-t border-line bg-surface/95 backdrop-blur md:bottom-0"
    >
      {list && (
        <ol aria-label="قائمة التشغيل" className="max-h-[50vh] overflow-y-auto border-b border-line">
          {s.items.map((it, i) => (
            <li key={it.id}>
              <button
                type="button"
                aria-current={i === s.index ? 'true' : undefined}
                onClick={() => q.jump(i)}
                className={`flex w-full items-center gap-3 px-4 py-2.5 text-start hover:bg-surface-2 ${i === s.index ? 'text-accent' : ''}`}
              >
                <span className="w-6 shrink-0 text-center text-sm text-faint">{i + 1}</span>
                <span className="min-w-0 flex-1 truncate">{it.name}</span>
                {i === s.index && <span className="text-xs">{s.playing ? 'يُشغَّل الآن' : 'متوقف'}</span>}
              </button>
            </li>
          ))}
        </ol>
      )}
      <input
        type="range"
        aria-label="موضع التشغيل"
        min={0}
        max={Math.max(1, s.duration)}
        value={Math.min(s.time, Math.max(1, s.duration))}
        onChange={(e) => q.seek(Number(e.target.value))}
        dir="ltr"
        className="block h-1 w-full cursor-pointer appearance-none bg-line accent-accent"
      />
      <div className="mx-auto flex max-w-7xl items-center gap-3 px-3 py-2">
        <span className="grid size-10 shrink-0 place-items-center overflow-hidden rounded-md bg-[#f47b20]">
          {art ? <img src={art} alt="" className="size-full object-cover" /> : <VlcCone className="size-6" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{item.name}</p>
          <p role="status" className="flex gap-2 text-xs text-muted">
            <span className="min-w-0 truncate">{s.notice ?? (s.loading ? 'جارٍ التحميل…' : item.sub)}</span>
            {!s.notice && s.duration > 0 && (
              // on narrow phones the progress line shows where it is, and the name needs the room
              <span dir="ltr" className="hidden shrink-0 tabular-nums min-[430px]:inline">
                {clock(s.time)} / {clock(s.duration)}
              </span>
            )}
          </p>
        </div>
        {/* Playback controls stay left to right in an Arabic page too, as the progress line does
            (the convention of media players): previous on the left, next on the right. */}
        <div dir="ltr" className="flex shrink-0 items-center gap-1">
          <Btn label="السابق" onClick={() => q.prev()}>
            <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden="true"><path d="M6 6h2v12H6zM9.5 12 18 6v12z" /></svg>
          </Btn>
          <Btn label={s.playing ? 'إيقاف مؤقت' : 'تشغيل'} onClick={() => q.toggle()} big>
            {s.playing ? (
              <svg viewBox="0 0 24 24" className="size-6" fill="currentColor" aria-hidden="true"><path d="M7 5h3.5v14H7zM13.5 5H17v14h-3.5z" /></svg>
            ) : (
              <PlayIcon className="size-6" />
            )}
          </Btn>
          <Btn label="التالي" onClick={() => q.next()}>
            <svg viewBox="0 0 24 24" className="size-5" fill="currentColor" aria-hidden="true"><path d="M16 6h2v12h-2zM14.5 12 6 18V6z" /></svg>
          </Btn>
        </div>
        <Btn label="قائمة التشغيل" pressed={list} onClick={() => setList(!list)}>
          <svg viewBox="0 0 24 24" className="size-5" fill="none" stroke="currentColor" strokeWidth={2} aria-hidden="true"><path d="M4 6h12M4 12h12M4 18h8M18 15v6l4-3z" /></svg>
        </Btn>
        <Btn
          label="أغلق المشغل"
          onClick={() => {
            setList(false);
            q.close();
          }}
        >
          <CloseIcon className="size-5" />
        </Btn>
      </div>
    </section>
  );
}

function Btn({ label, onClick, children, big = false, pressed }: { label: string; onClick: () => void; children: ReactNode; big?: boolean; pressed?: boolean }) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      className={`grid shrink-0 place-items-center rounded-full ${big ? 'size-11 bg-accent text-accent-ink' : `size-9 ${pressed ? 'text-accent' : 'text-muted hover:text-ink'}`}`}
    >
      {children}
    </button>
  );
}
