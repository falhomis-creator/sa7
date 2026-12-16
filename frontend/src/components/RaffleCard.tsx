// T141.3 — «القرعة» on the home page (FR-1621; contract 3.12; decisions ق-11.116, ق-11.118, ق-11.119,
// ق-11.121, ق-11.123, and ق-11.131 to ق-11.137 for this card): its own card, under «توقّع واربح».
//
// Each raffle the server tells of: its name and the owner's announcement, large and as he wrote
// them (his lines kept, emoji and all, never HTML, wrapping inside a 390px phone), the prize, when
// its registration closes with the time left on the server's clock, and this phone's line: the
// way in («سجّل في القرعة»), its entry and the name given, why it cannot enter (a card won lately,
// ق-11.118), or how it ended. After the draw, the winners by name for as long as the owner shows
// them. Never how many entered (ق-11.121): the server does not send it and nothing here counts.
//
// The way in is a window (CardDialog): «اسمك» (2 to 40 letters, the name kept in this browser for
// the prediction is offered), sent to POST /api/cards/raffle/enter; sent again it changes the name.
// Inside the network's sign-in window nothing is entered (ق-12.6): «افتح الاستراحة من Safari أو
// Chrome» instead. A winner's cards show in a window with «نسخ الكرت» and the way to «كروتي»; shown
// there, they count as seen for the congratulations panel (WinNotice.tsx), which would otherwise
// show them when the portal is opened. A card that arrives while the page is open (the draw came)
// is news for «كروتي» too: its look is asked again, so the panel, the top bar's ticket and the home
// page's strip follow at once.
//
// The hotspot's link (/?src=hs#raffle) lands here: the card is #raffle, and the page goes down to
// it once when it shows.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { deviceId } from '../device/store';
import { api, ApiError } from '../lib/api';
import { inSignInWindow } from '../lib/captive';
import { countdown, whenText } from '../lib/cardTime';
import { counted, type CountForms } from '../lib/format';
import { CARDS, MY_CARDS_KEY, type CardMethod } from '../lib/myCards';
import { cleanName, keepName, NAME_MAX, NAME_MIN, nameOk, readName } from '../lib/predictorName';
import { CaptiveSheet } from './CaptiveNotice';
import { CardCodes } from './CardCode';
import { CardDialog } from './CardDialog';

export type RaffleState = 'soon' | 'open' | 'waiting' | 'drawn' | 'cancelled';
export interface SubRaffle {
  /** The round, for the entry; null: a daily raffle whose next round has not opened yet. */
  roundId: number | null;
  key: string;
  title: string;
  /** The owner's announcement; null: none. */
  note: string | null;
  state: RaffleState;
  openAt: string;
  closeAt: string;
  winners: number;
  perWinner: number;
  /** This phone's entry: the name given. */
  entry: { name: string; enteredAt: string } | null;
  /** Kept out by the repeat rule past the close (ق-11.118): the card it has, and when it may enter again. */
  blocked: { earlier: { code: string | null; method: CardMethod; wonAt: string }; againAt: string } | null;
  /** After the draw, for those who entered. */
  verdict: 'won' | 'lost' | null;
  /** This phone's cards of the raffle, the first first; empty: none here. */
  cards: { id: number; code: string; wonAt: string }[];
  /** The winners by name, while the owner shows them. */
  winnerNames: string[];
}
export type RaffleLook = { status: 'hidden' } | { status: 'active'; now: string; raffles: SubRaffle[] };
export type EnterAnswer = { ok: true; created: boolean; raffle: SubRaffle } | { ok: false; reason: 'gone' | 'not_open' | 'closed' | 'repeat'; raffle: SubRaffle | null };

export const RAFFLE_KEY = ['cards', 'raffle'] as const;
/** How often the look is asked again: while a round this phone entered waits for its draw; otherwise. */
export const WAITING_EVERY_MS = 30_000;
export const IDLE_EVERY_MS = 5 * 60_000;

const WINNERS: CountForms = { none: 'لا فائزين', one: 'فائز واحد', two: 'فائزان', few: 'فائزين', many: 'فائزاً', unit: 'فائز' };
/** «5 فائزين · كرتان لكل فائز»: the prize; never how many entered. */
export const prizeText = (r: Pick<SubRaffle, 'winners' | 'perWinner'>): string => `${counted(r.winners, WINNERS)} · ${r.perWinner === 1 ? 'كرت' : counted(r.perWinner, CARDS)} لكل فائز`;

const STATE: Record<RaffleState, string> = { soon: 'قريباً', open: 'التسجيل مفتوح', waiting: 'بانتظار السحب', drawn: 'ظهرت النتيجة', cancelled: 'أُلغيت' };
const CHIP: Record<RaffleState, string> = { soon: 'bg-surface-2 text-muted', open: 'bg-ok/15 text-ok', waiting: 'bg-warn/15 text-warn', drawn: 'bg-accent/15 text-accent', cancelled: 'bg-surface-2 text-muted' };
const REFUSED: Record<Exclude<EnterAnswer, { ok: true }>['reason'], string> = {
  gone: 'انتهت هذه القرعة.',
  not_open: 'لم يبدأ التسجيل في هذه القرعة بعد.',
  closed: 'أُغلق التسجيل في هذه القرعة.',
  repeat: 'ربحت كرتاً مجانياً مؤخراً، فلا يُفتح لك التسجيل في هذه القرعة.',
};

/** How soon to ask again: often only while a round this phone entered waits for its draw. */
export function refreshEvery(d: RaffleLook | undefined): number {
  return d?.status === 'active' && d.raffles.some((r) => r.state === 'waiting' && r.entry !== null) ? WAITING_EVERY_MS : IDLE_EVERY_MS;
}

/** Milliseconds from the answer to the nearest opening or closing of a registration, on the server's clock; null: none ahead. */
export function nextChangeMs(d: RaffleLook | undefined): number | null {
  if (d?.status !== 'active') return null;
  const from = Date.parse(d.now);
  const ahead = d.raffles
    .map((r) => (r.state === 'open' ? Date.parse(r.closeAt) - from : r.state === 'soon' ? Date.parse(r.openAt) - from : 0))
    .filter((ms) => ms > 0);
  return ahead.length ? Math.min(...ahead) : null;
}

/** The look: asked when the home page opens, when the phone comes back to it, and a second after a registration opens or closes. */
export function useRaffleLook() {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: RAFFLE_KEY,
    queryFn: ({ signal }) => api.get<RaffleLook>('/api/cards/raffle', { signal, headers: { 'X-Sa7-Device': deviceId() } }),
    staleTime: 60_000,
    refetchInterval: (query) => refreshEvery(query.state.data),
    refetchOnWindowFocus: true,
    retry: 1,
  });
  const next = nextChangeMs(q.data);
  useEffect(() => {
    if (next === null) return;
    const id = window.setTimeout(() => void qc.invalidateQueries({ queryKey: RAFFLE_KEY }), next + 1000);
    return () => window.clearTimeout(id);
  }, [next, q.dataUpdatedAt, qc]);
  return q;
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

function Ticket() {
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="size-6 shrink-0 text-accent">
      <path d="M3 9V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a3 3 0 0 0 0 6v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a3 3 0 0 0 0-6Z" />
      <path d="M14 5v2M14 11v2M14 17v2" />
    </svg>
  );
}

/** The way to «كروتي», as a line's link. */
function ToMyCards({ children = 'افتح كروتي' }: { children?: ReactNode }) {
  return (
    <Link to="/my-cards" className="inline-block rounded-full bg-accent/15 px-3 py-1 text-sm font-medium text-accent">
      {children}
    </Link>
  );
}

/** What a raffle says to this phone now, and the window it opens. `now`: the server's clock, in milliseconds. */
function RaffleAction({ r, now }: { r: SubRaffle; now: number }) {
  const [open, setOpen] = useState(false);
  const won = r.verdict === 'won';
  let body: ReactNode = null;
  if (r.entry && r.state === 'open')
    body = (
      <div className="space-y-1 text-sm">
        <p role="status" className="font-medium text-ok">
          <span aria-hidden>✓ </span>أنت مسجّل في القرعة باسم «<bdi>{r.entry.name}</bdi>».
        </p>
        <button type="button" onClick={() => setOpen(true)} className="text-accent underline underline-offset-4">
          عدّل الاسم
        </button>
      </div>
    );
  else if (r.blocked)
    body = (
      <div className="space-y-2 text-sm">
        <p className="text-muted">
          {r.blocked.earlier.code ? `ربحت كرتاً مجانياً ${whenText(r.blocked.earlier.wonAt, now)}` : `صُرف كرت لهذا الخط ${whenText(r.blocked.earlier.wonAt, now)}`}، فلا يُفتح لك التسجيل في هذه القرعة. يحق لك دخول قرعة جديدة من {whenText(r.blocked.againAt, now)}.
        </p>
        {r.blocked.earlier.code && <ToMyCards />}
      </div>
    );
  // a registration that is open always has its round (a daily raffle between two rounds is «قريباً»)
  else if (r.state === 'open')
    body = (
      <button type="button" onClick={() => setOpen(true)} className="w-full rounded-full bg-accent py-2.5 font-bold text-accent-ink">
        سجّل في القرعة
      </button>
    );
  else if (r.state === 'waiting') body = r.entry ? <p className="text-sm text-muted">أنت مسجّل باسم «<bdi>{r.entry.name}</bdi>». تظهر النتيجة هنا بعد السحب.</p> : null;
  else if (r.state === 'cancelled') body = <p className="text-sm text-muted">أُلغيت هذه القرعة.</p>;
  else if (r.state === 'drawn' && won && r.cards.length > 0)
    body = (
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setOpen(true)} className="rounded-full bg-ok/15 px-3 py-1.5 text-sm font-bold text-ok">
          مبروك! فزت في القرعة: {r.cards.length > 1 ? 'اعرض كروتك' : 'اعرض كرتك'}
        </button>
        <ToMyCards />
      </div>
    );
  // won on this line by another phone that has cards of its own: its number is not shown here (ق-11.12)
  else if (r.state === 'drawn' && won) body = <p className="text-sm text-muted">{r.perWinner > 1 ? 'فاز هذا الخط في القرعة، وصُرفت كروته لجهازه.' : 'فاز هذا الخط في القرعة، وصُرف كرته لجهازه.'}</p>;
  else if (r.state === 'drawn' && r.verdict === 'lost') body = <p className="text-sm text-muted">لم يحالفك الحظ هذه المرة. بالتوفيق في القرعة القادمة.</p>;
  if (!body) return null;
  return (
    <>
      {body}
      {open && (won ? <WonSheet r={r} close={() => setOpen(false)} /> : inSignInWindow() ? <CaptiveSheet close={() => setOpen(false)} /> : <EnterSheet r={r} now={now} close={() => setOpen(false)} />)}
    </>
  );
}

/** The winner's cards, each with «نسخ الكرت», and the way to «كروتي». */
function WonSheet({ r, close }: { r: SubRaffle; close: () => void }) {
  const qc = useQueryClient();
  // the cards shown here count as seen: no congratulations panel for them later (ق-11.57)
  const ids = r.cards.map((c) => c.id).join(',');
  useEffect(() => {
    if (!ids) return;
    void api
      .post('/api/cards/seen', { deviceId: deviceId(), ids: ids.split(',').map(Number) })
      .then(() => qc.invalidateQueries({ queryKey: MY_CARDS_KEY }))
      .catch(() => undefined);
  }, [ids, qc]);
  return (
    <CardDialog title="مبروك! فزت في القرعة" subtitle={<bdi>{r.title}</bdi>} close={close}>
      <p className="text-sm">{r.cards.length > 1 ? `لك ${counted(r.cards.length, CARDS)}: أدخل كل كرت منها في صفحة دخول الشبكة.` : 'كرتك المجاني: أدخله في صفحة دخول الشبكة.'}</p>
      <CardCodes cards={r.cards} />
      <p className="text-sm text-muted">{r.cards.length > 1 ? 'تبقى كروتك محفوظة في «كروتي».' : 'يبقى كرتك محفوظاً في «كروتي».'}</p>
      {/* the window is the home page's: it goes with the page */}
      <Link to="/my-cards" className="block w-full rounded-full border border-accent py-2.5 text-center font-medium text-accent">
        افتح كروتي
      </Link>
    </CardDialog>
  );
}

/** The way in: the name, sent; or the name changed. */
function EnterSheet({ r, now, close }: { r: SubRaffle; now: number; close: () => void }) {
  const qc = useQueryClient();
  // the name given to this raffle, or the one kept in this browser
  const [name, setName] = useState(() => r.entry?.name ?? readName() ?? '');
  const [touched, setTouched] = useState(false);
  // what the window was opened for: the card behind it changes once the entry is in, the window's name does not
  const [editing] = useState(r.entry !== null);
  const ids = { name: useId(), hint: useId() };
  const send = useMutation({
    mutationFn: () => api.post<EnterAnswer>('/api/cards/raffle/enter', { deviceId: deviceId(), roundId: r.roundId, name: cleanName(name) }),
    onSuccess: (a) => {
      if (a.ok) keepName(name);
      void qc.invalidateQueries({ queryKey: RAFFLE_KEY });
    },
  });
  const answer = send.data;
  const bad = touched && !nameOk(name);
  return (
    <CardDialog title={editing ? 'عدّل اسمك في القرعة' : 'سجّل في القرعة'} subtitle={<bdi>{r.title}</bdi>} close={close}>
      {answer?.ok ? (
        <div role="status" className="space-y-2 text-sm">
          <p className="font-medium text-ok">
            <span aria-hidden>✓ </span>
            {answer.created ? 'تم تسجيلك في القرعة' : 'عُدّل اسمك في القرعة'} باسم «<bdi>{answer.raffle.entry?.name ?? cleanName(name)}</bdi>».
          </p>
          <p>يُغلق التسجيل {whenText(answer.raffle.closeAt, now)}، ثم يُسحب الفائزون. تظهر النتيجة في بطاقة القرعة بالصفحة الرئيسية، وإن فزت تجد كرتك في «كروتي».</p>
        </div>
      ) : (
        <>
          <Announcement text={r.note} />
          <p className="text-sm">
            <span aria-hidden>🎁 </span>
            <span className="text-muted">الجائزة: </span>
            <span className="font-medium">{prizeText(r)}</span>
          </p>
          <p className="text-xs text-muted">يُغلق التسجيل {whenText(r.closeAt, now)}. تسجيل واحد لكل مشترك.</p>
          <div className="space-y-1">
            <label htmlFor={ids.name} className="block text-sm font-medium">
              اسمك
            </label>
            <input
              id={ids.name}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onBlur={() => setTouched(true)}
              maxLength={NAME_MAX * 2}
              autoComplete="nickname"
              enterKeyHint="done"
              aria-invalid={bad}
              aria-describedby={ids.hint}
              className="w-full rounded-xl border border-line bg-surface-2 px-3 py-2"
            />
            <p id={ids.hint} className={`text-xs ${bad ? 'text-danger' : 'text-muted'}`}>
              {bad ? `اكتب اسمك: من ${NAME_MIN} إلى ${NAME_MAX} حرفاً.` : 'إن فزت يظهر اسمك مع الفائزين في بطاقة القرعة.'}
            </p>
          </div>
          {answer && !answer.ok && (
            <p role="alert" className="text-sm text-danger">
              {REFUSED[answer.reason]}
            </p>
          )}
          {send.error && (
            <p role="alert" className="text-sm text-danger">
              {send.error instanceof ApiError ? send.error.message : 'تعذّر الإرسال، حاول مرة أخرى.'}
            </p>
          )}
          {!(answer && !answer.ok) && (
            <button type="button" onClick={() => send.mutate()} disabled={send.isPending || !nameOk(name)} className="w-full rounded-full bg-accent py-2.5 font-bold text-accent-ink disabled:opacity-50">
              {send.isPending ? 'يُرسل…' : editing ? 'احفظ الاسم' : 'سجّلني في القرعة'}
            </button>
          )}
        </>
      )}
    </CardDialog>
  );
}

/**
 * The owner's announcement, as he wrote it: his lines kept, the direction taken from its first
 * letter (an emoji at its start does not turn it), a long word or a row of emoji broken inside the
 * box and never wider than the phone; never HTML.
 */
function Announcement({ text }: { text: string | null }) {
  if (!text) return null;
  return (
    <p dir="auto" aria-label="إعلان القرعة" className="whitespace-pre-line rounded-lg border-s-4 border-accent bg-accent/10 px-3 py-2.5 text-[15px] leading-relaxed [overflow-wrap:anywhere]">
      {text}
    </p>
  );
}

export function RaffleCard() {
  const qc = useQueryClient();
  const q = useRaffleLook();
  const d = q.data?.status === 'active' ? q.data : null;
  const list = d ? d.raffles : [];
  // the cards this phone has from the raffles shown; a change after the first answer is a draw that just came
  const wonIds = list.flatMap((r) => r.cards.map((c) => c.id)).join(',');
  const knownWon = useRef<string | null>(null);
  useEffect(() => {
    if (!d) return;
    if (knownWon.current !== null && knownWon.current !== wonIds && wonIds) void qc.invalidateQueries({ queryKey: MY_CARDS_KEY });
    knownWon.current = wonIds;
  }, [d, wonIds, qc]);
  const phone = useTick(list.some((r) => r.state === 'open'));
  const shown = list.length > 0;
  const box = useRef<HTMLElement>(null);
  const went = useRef(false);
  useEffect(() => {
    if (!shown || went.current || window.location.hash !== '#raffle') return;
    went.current = true;
    box.current?.scrollIntoView?.({ block: 'start' });
  }, [shown]);
  if (!d || list.length === 0) return null;
  // the server's clock now: its time in the answer, plus what passed on this phone since the answer came
  const at = q.dataUpdatedAt;
  const now = Date.parse(d.now) + (Math.max(phone, at) - at);
  return (
    <section ref={box} id="raffle" aria-labelledby="raffle-title" className="scroll-mt-24 space-y-3 rounded-card border border-accent/50 bg-gradient-to-b from-accent/10 to-surface px-4 py-4">
      <div className="flex items-center gap-2">
        <Ticket />
        <h2 id="raffle-title" className="font-bold">
          القرعة
        </h2>
      </div>
      <ul aria-label="القرعات" className="space-y-3">
        {list.map((r) => {
          const left = Date.parse(r.closeAt) - now;
          return (
            <li key={r.key} aria-label={r.title} className="min-w-0 space-y-2.5 rounded-xl border border-line bg-surface p-3">
              <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
                <h3 dir="auto" className="min-w-0 flex-1 basis-40 text-lg font-bold leading-snug [overflow-wrap:anywhere]">
                  {r.title}
                </h3>
                <span className={`mt-1 shrink-0 rounded-full px-2 py-0.5 text-xs ${CHIP[r.state]}`}>{STATE[r.state]}</span>
              </div>
              <Announcement text={r.note} />
              {r.state !== 'cancelled' && (
                <p className="text-sm">
                  <span aria-hidden>🎁 </span>
                  <span className="text-muted">الجائزة: </span>
                  <span className="font-medium">{prizeText(r)}</span>
                </p>
              )}
              {r.state === 'soon' && (
                <p className="text-sm text-muted">
                  يبدأ التسجيل {whenText(r.openAt, now)}، ويُغلق {whenText(r.closeAt, now)}.
                </p>
              )}
              {r.state === 'open' && (
                <p className="text-sm">
                  <span className="text-muted">يُغلق التسجيل {whenText(r.closeAt, now)}</span>
                  {left > 0 && (
                    <span className="text-accent">
                      {' '}
                      · بعد{' '}
                      <span dir="ltr" className="font-mono">
                        {countdown(left)}
                      </span>
                    </span>
                  )}
                </p>
              )}
              {r.state === 'waiting' && <p className="text-sm text-muted">أُغلق التسجيل {whenText(r.closeAt, now)}: بانتظار السحب.</p>}
              {r.winnerNames.length > 0 && (
                <div className="space-y-1 rounded-lg bg-ok/10 px-3 py-2 text-sm">
                  <p className="font-medium">
                    <span aria-hidden>🏆 </span>الفائزون في القرعة
                  </p>
                  <ul aria-label="الفائزون في القرعة" className="flex flex-wrap gap-x-3 gap-y-1">
                    {r.winnerNames.map((n, i) => (
                      <li key={`${i}-${n}`} className="min-w-0 [overflow-wrap:anywhere]">
                        <bdi>{n}</bdi>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <RaffleAction r={r} now={now} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
