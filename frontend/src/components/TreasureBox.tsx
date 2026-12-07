// T129.4 — "الكنز المخفي" (FR-1612; contract 3.12; decisions ق-11.15, ق-11.16, ق-11.41 to ق-11.46).
//
// In the frame of every page. While the subscriber browses the tabs, sections, titles, search and
// the live list, this counts the pages opened and the seconds spent on them (the page in view).
// When it reaches what the owner set, pages or seconds, whichever first, it asks the server for a
// roll and starts counting again. The server decides; on a box, a gift floats above the bottom bar
// until its ticket runs out (two minutes, counted from the answer, not on this phone's clock).
// A press opens it: the card with "نسخ الكرت", or why there is none.
// Not over a player (/watch/, /live/<channel>), and nothing at all while the owner has not turned
// the treasure on. Nothing is kept on the phone: a reload starts the count again.

import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { deviceId } from '../device/store';
import { api, ApiError } from '../lib/api';
import { whenText } from '../lib/cardTime';
import { CardCode } from './CardCode';

export type TreasureLook = { status: 'hidden' } | { status: 'active'; pages: number; seconds: number };
export type RollAnswer = { box: false } | { box: true; ticket: string; expiresAt: string; expiresInS: number };
export interface Earlier {
  code: string | null;
  method: 'lucky' | 'treasure' | 'prediction';
  wonAt: string;
}
export type OpenResult =
  | { ok: true; card: { code: string; wonAt: string } }
  | { ok: false; reason: 'closed' | 'bad_ticket' | 'expired' | 'used' | 'repeat' | 'quota' | 'empty' | 'daily_cap'; earlier: Earlier | null; againAt: string | null };

export const TREASURE_KEY = ['cards', 'treasure'] as const;

/** The pages that count (ق-11.41): browsing, not the home page, the player or the phone's own lists. */
export const counts = (path: string): boolean => /^\/(tab|section|title)\/[^/]+\/?$/.test(path) || /^\/(search|live|browse)\/?$/.test(path);
/** No box over a player. */
export const isPlayer = (path: string): boolean => /^\/(watch|live)\/[^/]+/.test(path);

const SAID: Record<Exclude<OpenResult, { ok: true }>['reason'], string> = {
  closed: 'توقّف الكنز الآن.',
  bad_ticket: 'انتهت صلاحية هذا الصندوق.',
  expired: 'انتهت صلاحية هذا الصندوق.',
  used: 'فُتح هذا الصندوق من قبل.',
  repeat: 'لك كرت من قبل.',
  quota: 'سبقك غيرك، حظاً أوفر.',
  empty: 'سبقك غيرك، حظاً أوفر.',
  daily_cap: 'انتهت كروت اليوم، حظاً أوفر غداً.',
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
  const { pathname, key } = useLocation();
  const look = useQuery({
    queryKey: TREASURE_KEY,
    queryFn: ({ signal }) => api.get<TreasureLook>('/api/cards/treasure', { signal }),
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
  const active = look.data?.status === 'active' ? look.data : null;
  // hidden by the owner (ق-11.42): nothing counted. Before the answer comes the page is counted.
  const hidden = look.data?.status === 'hidden';

  const [box, setBox] = useState<{ ticket: string; until: number } | null>(null);
  const [result, setResult] = useState<OpenResult | null>(null);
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

  // ---- the count: pages and seconds on the pages that count, nothing while a box waits
  const pages = useRef(0);
  const seconds = useRef(0);
  const here = useRef(pathname);
  const busy = useRef(false);
  const settings = useRef(active);
  const off = useRef(hidden);
  const ask = useRef(roll.mutate);
  useEffect(() => {
    settings.current = active;
    off.current = hidden;
    ask.current = roll.mutate;
    busy.current = roll.isPending || box !== null || result !== null;
  });
  const due = () => {
    const s = settings.current;
    if (!s || busy.current || (pages.current < s.pages && seconds.current < s.seconds)) return;
    pages.current = 0;
    seconds.current = 0;
    busy.current = true;
    ask.current();
  };
  // a page opened (counted before the owner's numbers are known too: the first page is a page)
  useEffect(() => {
    here.current = pathname;
    if (counts(pathname) && !busy.current && !off.current) {
      pages.current += 1;
      due();
    }
  }, [key, pathname]);
  // the seconds on it, while it is in view
  const on = Boolean(active);
  useEffect(() => {
    if (!on) return;
    const id = window.setInterval(() => {
      if (busy.current || !counts(here.current) || document.visibilityState !== 'visible') return;
      seconds.current += 1;
      due();
    }, 1000);
    return () => window.clearInterval(id);
  }, [on]);

  // the box goes when its ticket does
  useEffect(() => {
    if (!box) return;
    const id = window.setTimeout(() => setBox(null), Math.max(0, box.until - Date.now()));
    return () => window.clearTimeout(id);
  }, [box]);

  const bottom = raised ? 'bottom-[calc(var(--spacing-bottomnav)+env(safe-area-inset-bottom)+6rem)] md:bottom-28' : 'bottom-[calc(var(--spacing-bottomnav)+env(safe-area-inset-bottom)+1rem)] md:bottom-6';
  return (
    <>
      {box && !isPlayer(pathname) && (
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
      {result && <Opened result={result} close={() => setResult(null)} />}
    </>
  );
}

function Opened({ result, close }: { result: OpenResult; close: () => void }) {
  // the moment the box was opened: for "today" and "tomorrow" in what it says
  const [now] = useState(() => Date.now());
  const card = result.ok ? result.card.code : result.reason === 'repeat' ? (result.earlier?.code ?? null) : null;
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center" onClick={close}>
      <div role="dialog" aria-modal="true" aria-labelledby="treasure-title" onClick={(e) => e.stopPropagation()} className="w-full max-w-sm space-y-3 rounded-card border border-accent/50 bg-surface p-5">
        <div className="flex items-center gap-2">
          <Gift className="size-6 text-accent" />
          <h2 id="treasure-title" className="font-bold">
            {result.ok ? 'مبروك! وجدت الكنز' : 'الكنز المخفي'}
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
        {!result.ok && result.againAt && <p className="text-xs text-muted">يحق لك كرت جديد من {whenText(result.againAt, now)}.</p>}
        <button type="button" onClick={close} className="w-full rounded-full bg-surface-2 py-2 text-sm">
          إغلاق
        </button>
      </div>
    </div>
  );
}
