// T129.4 — "الكنز المخفي" (FR-1612; contract 3.12; decisions ق-11.15, ق-11.16, ق-11.42 to ق-11.46),
// for watchers only since T130 (FR-1613; decisions ق-11.62 to ق-11.71, from ق-11.78). Shown to
// subscribers and the owner as «هدية المشاهدة» since ق-11.84; "treasure" stays the code's name.
//
// In the frame of every page. Browsing counts for nothing: what counts is the time something plays
// from the portal (a film or an episode in the player, a live channel, a song in the audio bar),
// the page in view or not (the audio bar plays with the screen off). When it reaches the owner's
// «مدة المشاهدة» and the subscriber is not on a player (they left it, or the audio bar plays while
// they browse), the phone asks the server for a roll and counts again from nothing. The server
// decides on what it saw itself (backend stats/watch.ts): this count only saves asking for nothing.
// On a box, a gift floats above the bottom bar until its ticket runs out (two minutes, from the
// answer, not on this phone's clock). Never over a player. A press opens it: the card with
// "نسخ الكرت", or why there is none, and the owner's text about the treasure.
// A phone left out for downloading asks for no roll: where the box would have come it gets, once per
// leaving out, a small strip with the owner's message and when the treasure comes back.
// Nothing at all while the owner has not turned the treasure on. Nothing is kept on the phone but
// the leaving out already told: a reload starts the count again.

import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { deviceId, markTreasureNotice, treasureNoticeShown } from '../device/store';
import { api, ApiError } from '../lib/api';
import { whenText } from '../lib/cardTime';
import { excludedUntilMs, useTreasureLook } from '../lib/treasure';
import { useAudioState } from '../player/AudioPlayer';
import { CardCode } from './CardCode';

export { TREASURE_KEY } from '../lib/treasure';
export type RollAnswer = { box: false } | { box: true; ticket: string; expiresAt: string; expiresInS: number };
export interface Earlier {
  code: string | null;
  method: 'lucky' | 'treasure' | 'prediction';
  wonAt: string;
}
export type OpenResult =
  | { ok: true; card: { code: string; wonAt: string } }
  | { ok: false; reason: 'closed' | 'bad_ticket' | 'expired' | 'used' | 'repeat' | 'quota' | 'empty' | 'daily_cap' | 'downloads'; earlier: Earlier | null; againAt: string | null };

/** The players: no box over them, and leaving one is when the phone asks. */
export const isPlayer = (path: string): boolean => /^\/(watch|live)\/[^/]+/.test(path);
/** A second of playing counts this much at most: a phone asleep for a while counts no more than a minute of it. */
export const TICK_MAX_MS = 60_000;

/** Something of the portal is playing in a page: a film, an episode, a live channel (the audio bar is told apart). An ended video is paused. */
export const videoPlaying = (): boolean => [...document.querySelectorAll('video')].some((v) => !v.paused);

const SAID: Record<Exclude<OpenResult, { ok: true }>['reason'], string> = {
  closed: 'توقّفت هدية المشاهدة الآن.',
  bad_ticket: 'انتهت صلاحية هذا الصندوق.',
  expired: 'انتهت صلاحية هذا الصندوق.',
  used: 'فُتح هذا الصندوق من قبل.',
  repeat: 'لك كرت من قبل.',
  quota: 'سبقك غيرك، حظاً أوفر.',
  empty: 'سبقك غيرك، حظاً أوفر.',
  daily_cap: 'انتهت كروت اليوم، حظاً أوفر غداً.',
  downloads: 'هدية المشاهدة متوقفة مؤقتاً لهذا الجهاز لأن تحميله تجاوز الحد.',
};

function Gift({ className }: { className: string }) {
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className={className}>
      <rect x="3" y="8" width="18" height="4" rx="1" />
      <path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" />
      <path d="M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5" />
    </svg>
  );
}

/** `raised`: the audio bar is showing above the bottom bar (Layout). */
export function TreasureBox({ raised = false }: { raised?: boolean }) {
  const { pathname } = useLocation();
  const look = useTreasureLook();
  const active = look.data?.status === 'active' ? look.data : null;
  const audioPlaying = useAudioState().playing;

  const [box, setBox] = useState<{ ticket: string; until: number } | null>(null);
  const [result, setResult] = useState<OpenResult | null>(null);
  /** Left out for downloading: the owner's message and when the treasure comes back («غداً 9:00 م»). */
  const [strip, setStrip] = useState<{ when: string; note: string | null } | null>(null);
  const roll = useMutation({
    mutationFn: () => api.post<RollAnswer>('/api/cards/treasure/roll', { deviceId: deviceId() }),
    onSuccess: (r) => {
      if (r.box) setBox({ ticket: r.ticket, until: Date.now() + r.expiresInS * 1000 });
    },
  });
  const open = useMutation({
    mutationFn: (ticket: string) => api.post<{ result: OpenResult }>('/api/cards/treasure/open', { deviceId: deviceId(), ticket }),
    onSuccess: ({ result: r }) => {
      setBox(null);
      setResult(r);
    },
    // no answer, too many presses, maintenance: the box stays (its ticket is still good) and says why
  });

  // ---- the count: seconds of playing; nothing while a box, its window or a roll is on the way
  const watched = useRef(0);
  const lastTick = useRef(0);
  const here = useRef(pathname);
  const busy = useRef(false);
  const settings = useRef(active);
  const received = useRef(look.dataUpdatedAt);
  const audio = useRef(audioPlaying);
  const ask = useRef(roll.mutate);
  /** When the strip goes by itself (this phone's clock): checked every second with the count. */
  const stripEnd = useRef(0);
  useEffect(() => {
    settings.current = active;
    received.current = look.dataUpdatedAt;
    audio.current = audioPlaying;
    ask.current = roll.mutate;
    busy.current = roll.isPending || box !== null || result !== null;
  });
  /** Enough played, and not on a player: ask (or, left out, say so once). */
  const due = () => {
    const s = settings.current;
    if (!s || busy.current || watched.current < s.seconds || isPlayer(here.current)) return;
    watched.current = 0;
    const end = excludedUntilMs(s, received.current);
    if (end !== null && s.excluded) {
      // left out for downloading (ق-11.70): no roll; the owner's message once per leaving out
      if (!treasureNoticeShown(s.excluded.until)) {
        markTreasureNotice(s.excluded.until);
        stripEnd.current = Date.now() + STRIP_MS;
        setStrip({ when: whenText(new Date(end).toISOString(), Date.now()), note: s.excluded.note });
      }
      return;
    }
    busy.current = true;
    ask.current();
  };
  // a page changed: maybe the player was left
  useEffect(() => {
    here.current = pathname;
    due();
  }, [pathname]);
  // every second: the time something played since the last second
  const on = Boolean(active);
  useEffect(() => {
    if (!on) return;
    lastTick.current = Date.now();
    const id = window.setInterval(() => {
      const now = Date.now();
      const step = Math.min(Math.max(0, now - lastTick.current), TICK_MAX_MS);
      lastTick.current = now;
      if (!busy.current && (audio.current || videoPlaying())) watched.current += step / 1000;
      if (stripEnd.current && now >= stripEnd.current) {
        stripEnd.current = 0;
        setStrip(null);
      }
      due();
    }, 1000);
    return () => window.clearInterval(id);
  }, [on]);

  // the box goes when its ticket does (the strip after STRIP_MS, with the count above)
  useEffect(() => {
    if (!box) return;
    const id = window.setTimeout(() => setBox(null), Math.max(0, box.until - Date.now()));
    return () => window.clearTimeout(id);
  }, [box]);

  const bottom = raised ? 'bottom-[calc(var(--spacing-bottomnav)+env(safe-area-inset-bottom)+6rem)] md:bottom-28' : 'bottom-[calc(var(--spacing-bottomnav)+env(safe-area-inset-bottom)+1rem)] md:bottom-6';
  const player = isPlayer(pathname);
  return (
    <>
      {box && !player && (
        <div className={`fixed start-4 z-40 ${bottom} flex items-start gap-1`}>
          {/* the error, if any, under the box: the div is the positioned parent */}
          <button
            type="button"
            onClick={() => open.mutate(box.ticket)}
            disabled={open.isPending}
            aria-label="صندوق هدية، اضغط لتفتحه"
            className="grid size-16 place-items-center rounded-2xl border-2 border-accent bg-surface text-accent shadow-lg shadow-accent/30 motion-safe:animate-bounce disabled:motion-safe:animate-none"
          >
            <Gift className="size-9" />
          </button>
          <button type="button" onClick={() => setBox(null)} aria-label="إخفاء الصندوق" className="grid size-6 place-items-center rounded-full bg-surface-2 text-xs text-muted">
            ✕
          </button>
          {open.error instanceof ApiError && (
            <p role="alert" className="absolute start-0 top-full mt-1 w-56 rounded-lg bg-surface-2 px-2 py-1 text-xs text-danger">
              {open.error.message}
            </p>
          )}
        </div>
      )}
      {strip && !player && (
        <div role="status" aria-label="هدية المشاهدة" className={`fixed inset-x-4 z-40 ${bottom} mx-auto flex max-w-sm items-start gap-2 rounded-card border border-line bg-surface p-3 text-sm shadow-lg`}>
          <Gift className="mt-0.5 size-5 shrink-0 text-muted" />
          <div className="min-w-0 flex-1 space-y-1">
            {strip.note && <p className="whitespace-pre-line break-words">{strip.note}</p>}
            <p className="text-xs text-muted">تعود هدية المشاهدة لهذا الجهاز {strip.when}.</p>
          </div>
          <button type="button" onClick={() => setStrip(null)} aria-label="إخفاء" className="grid size-6 shrink-0 place-items-center rounded-full bg-surface-2 text-xs text-muted">
            ✕
          </button>
        </div>
      )}
      {result && <Opened result={result} note={active?.note ?? null} close={() => setResult(null)} />}
    </>
  );
}

/** How long the strip of a phone left out stays (it has its own ✕). */
export const STRIP_MS = 15_000;

function Opened({ result, note, close }: { result: OpenResult; note: string | null; close: () => void }) {
  // the moment the box was opened: for "today" and "tomorrow" in what it says
  const [now] = useState(() => Date.now());
  const card = result.ok ? result.card.code : result.reason === 'repeat' ? (result.earlier?.code ?? null) : null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center" onClick={close}>
      <div role="dialog" aria-modal="true" aria-labelledby="treasure-title" onClick={(e) => e.stopPropagation()} className="w-full max-w-sm space-y-3 rounded-card border border-accent/50 bg-surface p-5">
        <div className="flex items-center gap-2">
          <Gift className="size-6 text-accent" />
          <h2 id="treasure-title" className="font-bold">
            {result.ok ? 'مبروك! هذه هدية مشاهدتك' : 'هدية المشاهدة'}
          </h2>
        </div>
        {result.ok ? (
          <p className="text-sm">كرتك المجاني. أدخله في صفحة دخول الشبكة.</p>
        ) : (
          <p className="text-sm">
            {SAID[result.reason]}
            {result.reason === 'repeat' && result.earlier && !result.earlier.code && ` صُرف كرت لهذا الخط ${whenText(result.earlier.wonAt, now)}.`}
          </p>
        )}
        {card && <CardCode code={card} />}
        {!result.ok && result.againAt && (
          <p className="text-xs text-muted">
            {result.reason === 'downloads' ? 'تعود هدية المشاهدة لهذا الجهاز' : 'يحق لك كرت جديد من'} {whenText(result.againAt, now)}.
          </p>
        )}
        {note && <p className="whitespace-pre-line break-words border-t border-line pt-3 text-xs text-muted">{note}</p>}
        <button type="button" onClick={close} className="w-full rounded-full bg-surface-2 py-2 text-sm">
          إغلاق
        </button>
      </div>
    </div>
  );
}
