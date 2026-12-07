// T129.3 — "ساعة الحظ" on the home page (FR-1612; contract 3.12; decisions ق-11.13, ق-11.14,
// ق-11.34 to ق-11.39).
//
// Every day at the owner's time a number of free network cards waits for the fastest. Before the
// opening: a countdown. At zero: "اسحب كرتك الآن" and how many are left. A winner sees the card in
// large letters, left to right, with "نسخ الكرت", and sees it again when coming back.
//
// The countdown runs on the server's clock: the answer carries the server's time, and the
// difference with this phone's clock is kept (a phone whose clock is wrong still counts right).
// The server decides who wins; this card only shows. It asks every minute, every 5 seconds while
// the hour is open or about to open, and at once when the countdown reaches zero.
// Hidden by the owner, maintenance, no answer: nothing at all (the page under it is what the
// subscriber came for).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { deviceId } from '../device/store';
import { api, ApiError } from '../lib/api';
import { count, counted, type CountForms } from '../lib/format';
import { copyText } from '../player/external';
import { countdown, whenText } from '../lib/cardTime';

export type LuckyStatus = 'hidden' | 'waiting' | 'open' | 'ended';
export interface Mine {
  code: string | null;
  method: 'lucky' | 'treasure' | 'prediction';
  wonAt: string;
}
export type LuckyState =
  | { status: 'hidden'; now: string }
  | {
      status: Exclude<LuckyStatus, 'hidden'>;
      now: string;
      startAt: string;
      endAt: string;
      start: string;
      count: number;
      given: number;
      remaining: number;
      endedBy: 'sold_out' | 'daily_cap' | null;
      previous: { startAt: string; given: number } | null;
      mine: Mine | null;
      againAt: string | null;
    };
type Shown = Exclude<LuckyState, { status: 'hidden' }>;
export type DrawResult =
  | { ok: true; card: { code: string; wonAt: string } }
  | { ok: false; reason: 'closed' | 'not_open' | 'repeat' | 'quota' | 'empty' | 'daily_cap'; earlier: Mine | null; againAt: string | null };

/** The state with the difference between the server's clock and this phone's, in ms. */
export interface Lucky {
  state: LuckyState;
  offset: number;
}

export const LUCKY_KEY = ['cards', 'lucky'] as const;
export const IDLE_EVERY_MS = 60_000;
export const NEAR_EVERY_MS = 5_000;
/** From this close to the opening, the card asks every few seconds. */
export const NEAR_MS = 2 * 60_000;

const CARDS: CountForms = { none: 'لا كروت', one: 'كرت واحد', two: 'كرتان', few: 'كروت', many: 'كرتاً', unit: 'كرت' };
const HOW: Record<Mine['method'], string> = { lucky: 'من ساعة الحظ', treasure: 'من الكنز المخفي', prediction: 'من توقّع المباراة' };

/** How soon to ask again: every few seconds while the hour is open or near. */
export function refreshEvery(d: Lucky | undefined, phoneNow: number = Date.now()): number {
  const s = d?.state;
  if (!s || s.status === 'hidden') return IDLE_EVERY_MS;
  if (s.status === 'open') return NEAR_EVERY_MS;
  if (s.status === 'waiting' && Date.parse(s.startAt) - (phoneNow + (d.offset ?? 0)) <= NEAR_MS) return NEAR_EVERY_MS;
  return IDLE_EVERY_MS;
}

async function fetchLucky(signal?: AbortSignal): Promise<Lucky> {
  const state = await api.get<LuckyState>('/api/cards/lucky', { signal, headers: { 'X-Sa7-Device': deviceId() } });
  return { state, offset: Date.parse(state.now) - Date.now() };
}

/** This phone's clock, ticking every second while `on`. */
function useTick(on: boolean): number {
  const [t, setT] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    const id = window.setInterval(() => setT(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [on]);
  return t;
}

function Gift() {
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="size-6 shrink-0 text-accent">
      <rect x="3" y="8" width="18" height="4" rx="1" />
      <path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7" />
      <path d="M7.5 8a2.5 2.5 0 0 1 0-5C10 3 12 8 12 8s2-5 4.5-5a2.5 2.5 0 0 1 0 5" />
    </svg>
  );
}

/** The card in large letters, left to right, selectable, with its copy button. */
export function CardCode({ code }: { code: string }) {
  const [copied, setCopied] = useState<'idle' | 'yes' | 'no'>('idle');
  const copy = async () => {
    const ok = await copyText(code);
    setCopied(ok ? 'yes' : 'no');
    if (ok) window.setTimeout(() => setCopied('idle'), 2500);
  };
  return (
    <div className="space-y-2">
      <p className="rounded-lg border border-dashed border-accent/60 bg-bg px-3 py-3 text-center">
        <span dir="ltr" className="select-all break-all font-mono text-2xl font-bold tracking-widest">
          {code}
        </span>
      </p>
      <button type="button" onClick={() => void copy()} className="w-full rounded-full bg-accent py-2.5 font-bold text-accent-ink">
        {copied === 'yes' ? 'نُسخ الكرت ✓' : 'نسخ الكرت'}
      </button>
      {copied === 'no' && <p className="text-center text-sm text-warn">لم يُنسخ تلقائياً: اضغط على الرقم مطولاً وانسخه.</p>}
    </div>
  );
}

function MineBox({ mine, againAt, nowMs }: { mine: Mine; againAt: string | null; nowMs: number }) {
  return (
    <div className="space-y-2">
      {mine.code ? (
        <>
          <p className="text-sm">
            كرتك المجاني {HOW[mine.method]}، {whenText(mine.wonAt, nowMs)}. أدخله في صفحة دخول الشبكة.
          </p>
          <CardCode code={mine.code} />
        </>
      ) : (
        <p className="text-sm">صُرف كرت لهذا الخط {whenText(mine.wonAt, nowMs)}.</p>
      )}
      {againAt && <p className="text-xs text-muted">يحق لك كرت جديد من {whenText(againAt, nowMs)}.</p>}
    </div>
  );
}

export function LuckyHourCard() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: LUCKY_KEY,
    queryFn: ({ signal }) => fetchLucky(signal),
    staleTime: 0,
    refetchInterval: (query) => refreshEvery(query.state.data),
    refetchOnWindowFocus: true,
    retry: 1,
  });
  const [notice, setNotice] = useState<string | null>(null);
  const draw = useMutation({
    mutationFn: () => api.post<{ result: DrawResult; state: LuckyState }>('/api/cards/lucky/draw', { deviceId: deviceId() }),
    onSuccess: ({ result, state }) => {
      qc.setQueryData<Lucky>(LUCKY_KEY, { state, offset: Date.parse(state.now) - Date.now() });
      // the state that comes with the answer says the rest (sold out, the day's cards over, their card)
      if (result.ok || result.reason === 'repeat' || result.reason === 'closed' || result.reason === 'daily_cap') setNotice(null);
      else if (result.reason === 'not_open') {
        setNotice('لحظات وتفتح الساعة، اسحب مرة أخرى.');
        void q.refetch();
      } else setNotice('سبقك غيرك.');
    },
  });

  const d = q.data;
  const s = d?.state;
  const shown = s && s.status !== 'hidden' ? s : null;
  // ticking only while there is something to count
  const nowPhone = useTick(Boolean(shown && (shown.status === 'waiting' || shown.status === 'open')));
  const nowMs = nowPhone + (d?.offset ?? 0);
  const toStart = shown ? Date.parse(shown.startAt) - nowMs : 0;
  // the countdown reached zero: ask at once whether the hour is open
  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (shown?.status === 'waiting' && toStart <= 0 && asked.current !== shown.startAt) {
      asked.current = shown.startAt;
      void q.refetch();
    }
  }, [shown, toStart, q]);

  if (!shown) return null;
  return <Card s={shown} nowMs={nowMs} toStart={toStart} draw={() => draw.mutate()} drawing={draw.isPending} error={draw.error} notice={notice} />;
}

function Card({ s, nowMs, toStart, draw, drawing, error, notice }: { s: Shown; nowMs: number; toStart: number; draw: () => void; drawing: boolean; error: unknown; notice: string | null }) {
  const next = s.status === 'waiting' ? s.startAt : new Date(Date.parse(s.startAt) + 86_400_000).toISOString();
  // a winner who may draw again before the next hour still sees its countdown under the card
  const drawsNext = !s.mine || s.againAt === null || Date.parse(s.againAt) <= Date.parse(next);
  const zero = s.status === 'waiting' && toStart <= 0;
  const open = (s.status === 'open' || zero) && !s.mine;
  return (
    <section aria-labelledby="lucky-title" className="space-y-3 rounded-card border border-accent/50 bg-gradient-to-b from-accent/10 to-surface px-4 py-4">
      <div className="flex items-center gap-2">
        <Gift />
        <h2 id="lucky-title" className="font-bold">
          ساعة الحظ
        </h2>
        <span className="ms-auto text-xs text-muted">{counted(s.count, CARDS)} كل يوم</span>
      </div>

      {notice && (
        <p role="status" className="text-sm font-medium text-warn">
          {notice}
        </p>
      )}

      {s.mine && <MineBox mine={s.mine} againAt={s.againAt} nowMs={nowMs} />}

      {open && (
        <div className="space-y-2">
          <button type="button" onClick={draw} disabled={drawing} className="w-full rounded-full bg-accent py-3 text-lg font-bold text-accent-ink motion-safe:animate-pulse disabled:opacity-60 disabled:motion-safe:animate-none">
            {drawing ? 'جارٍ السحب…' : 'اسحب كرتك الآن'}
          </button>
          {s.status === 'open' && <Left s={s} nowMs={nowMs} />}
        </div>
      )}

      {!s.mine && s.status === 'ended' && (
        <p className="text-sm">
          {s.endedBy === 'daily_cap' ? 'انتهت كروت اليوم.' : 'نفدت كروت هذه الساعة.'} موعدنا {whenText(next, nowMs)}.
        </p>
      )}

      {s.status === 'waiting' && !zero && drawsNext && (
        <div className="space-y-1">
          {s.previous && !s.mine && <p className="text-sm text-muted">انتهت ساعة اليوم، وصُرف فيها {counted(s.previous.given, CARDS)}.</p>}
          <p className="text-sm">
            {s.mine ? 'ساعة الحظ التالية' : 'تبدأ'} {whenText(s.startAt, nowMs)}، بعد
          </p>
          <p className="text-center">
            <span dir="ltr" role="timer" aria-label="الوقت المتبقي على ساعة الحظ" className="font-mono text-3xl font-bold tabular-nums tracking-wider">
              {countdown(toStart)}
            </span>
          </p>
        </div>
      )}

      {error instanceof ApiError && (
        <p role="alert" className="text-sm text-danger">
          {error.message}
        </p>
      )}
    </section>
  );
}

/** How many are left, as a bar, and when the hour ends. */
function Left({ s, nowMs }: { s: Shown; nowMs: number }) {
  return (
    <div className="space-y-1">
      <div role="progressbar" aria-label="الكروت المتبقية في هذه الساعة" aria-valuemin={0} aria-valuemax={s.count} aria-valuenow={s.remaining} className="h-2 overflow-hidden rounded-full bg-surface-2">
        <div className="h-full rounded-full bg-accent" style={{ width: `${Math.round((100 * s.remaining) / Math.max(1, s.count))}%` }} />
      </div>
      <p className="flex justify-between text-xs text-muted">
        <span>
          بقي {count(s.remaining)} من {count(s.count)}
        </span>
        <span>
          تنتهي بعد{' '}
          <span dir="ltr" className="font-mono tabular-nums">
            {countdown(Date.parse(s.endAt) - nowMs)}
          </span>
        </span>
      </p>
    </div>
  );
}
