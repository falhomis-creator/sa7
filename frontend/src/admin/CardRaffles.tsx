// T141.2 — The owner's side of "القرعة", the fourth way of giving the free cards (FR-1621; contract
// 6.11; decisions ق-11.112 to ق-11.124, and ق-11.125 to ق-11.130 for this page).
//
//   RaffleCard   in "طرق التوزيع": the switch, how the raffles stand, and how long a drawn raffle's
//                winners are named in the raffle's card of the home page
//   RaffleTab    "القرعة": what waits for the owner first (a round to draw, a daily raffle whose
//                day was passed over), a new raffle (once, or daily; from a pool or with its own
//                cards), the daily raffles (their hours, their prize, the days their pool still
//                covers, why a day was passed over, stopped or going on), and the rounds by their
//                state: waiting for the draw, open, not open yet, closed (the winners with their
//                cards and names, the cards left)
//
// A daily raffle says in words why its round did not open (the four reasons of ق-11.120) and what
// to do about it, and for how many days its pool still gives the prize. A round that waits for the
// owner's draw is the first thing on the page, as it is in the header of every admin page
// (Alerts.tsx). The times are Yemen's, typed and shown, whatever the clock of the computer.
// A card's number shows in the winners' table only, as the winners' log shows it; how many entered
// is the owner's to see, never a subscriber's (ق-11.121).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { ApiError } from '../lib/api';
import { clock12, whenText } from '../lib/cardTime';
import { count, counted, DAYS, type CountForms } from '../lib/format';
import { adminApi } from './api';
import { LookLines, NameEditor, NoteBox, pastedWinners, PER_WINNER_MAX, PREDICT_NOTE_MAX, whole, WINNERS, WINNERS_HOURS_MAX, type PastedLook, type PoolChoice } from './CardRounds';
import { CARD, CARDS, Code, CopyCode, DEVICE, INPUT, KEY, MAIN, Problem, RAFFLES_KEY, said, SOFT } from './cardsUi';

// ---- what the backend answers (contract 6.11) ----
export type RaffleRepeat = 'once' | 'daily';
export type RaffleDraw = 'auto' | 'manual';
export type SkipReason = 'stock' | 'cap' | 'pool' | 'waiting';
export type RoundState = 'soon' | 'open' | 'waiting' | 'drawn' | 'cancelled';
export interface RaffleSummary {
  enabled: boolean;
  /** cards.raffle.winners_hours */
  winnersHours: number;
  /** cards.raffle.repeat_days: the days a raffle's winner is left out of the draws, silently; 0: never (ق-11.148) */
  repeatDays: number;
  problem: 'system_off' | 'off' | null;
  open: number;
  waiting: number;
  soon: number;
  daily: number;
  skipped: number;
}
export interface RaffleWinner {
  entryId: number;
  name: string;
  shownName: string | null;
  hidden: boolean;
  codes: string[];
  ip: string;
  device: string;
  enteredAt: string;
}
export interface RaffleRound {
  id: number;
  raffleId: number;
  title: string;
  day: string;
  state: RoundState;
  openAt: string;
  closeAt: string;
  winners: number;
  perWinner: number;
  pool: { id: number; name: string } | null;
  cards: { held: number; given: number; leftover: number };
  entrants: number;
  /** Who the draw takes in, and who it leaves out for a raffle won lately (ق-11.151): as the round stands before the draw, as it was after it; null: cancelled. */
  eligible: number | null;
  excluded: number | null;
  closedAt: string | null;
  closedBy: string | null;
  winnersUntil: string | null;
  winnersList: RaffleWinner[];
}
export interface RaffleAdmin {
  id: number;
  title: string;
  note: string | null;
  repeat: RaffleRepeat;
  openTime: string | null;
  closeTime: string | null;
  draw: RaffleDraw;
  winners: number;
  perWinner: number;
  pool: PoolChoice | null;
  hotspot: boolean;
  status: 'active' | 'stopped' | 'done';
  skipped: { day: string; reason: SkipReason } | null;
  daysOfStock: number | null;
  next: { openAt: string; closeAt: string } | null;
  current: RaffleRound | null;
  createdAt: string;
  createdBy: string | null;
}
export interface RafflesAdmin {
  settings: { enabled: boolean; winnersHours: number; repeatDays: number };
  problem: 'system_off' | 'off' | null;
  cap: { limit: number; room: number } | null;
  raffles: RaffleAdmin[];
  rounds: RaffleRound[];
  alerts: { waiting: number; skipped: { raffleId: number; title: string; day: string; reason: SkipReason }[] };
}
export interface EntryAdmin {
  entryId: number;
  name: string;
  shownName: string | null;
  hidden: boolean;
  ip: string;
  device: string;
  deviceTag: string | null;
  enteredAt: string;
  won: boolean;
  /** Left out of the draw for a raffle won lately (ق-11.151). The owner's alone: nothing of it reaches the phone. */
  excluded: boolean;
  /** Another entry of the round came from the same address (T141.8, ق-11.156): they have one chance between them. */
  shared: boolean;
}
export interface CreateLook {
  need: number;
  winners: number;
  available: number | null;
  pasted: PastedLook | null;
  cap: { limit: number; room: number } | null;
  openAt: string;
  closeAt: string;
}

// ---- words ----
export const TITLE_MAX = 60;
const ROUNDS: CountForms = { none: 'لا جولات', one: 'جولة واحدة', two: 'جولتان', few: 'جولات', many: 'جولة', unit: 'جولة' };
/** Why a daily raffle's round did not open, in a few words (the four reasons of ق-11.120). */
export const SKIP: Record<SkipReason, string> = { stock: 'المخزون لا يكفي الجائزة', cap: 'لا يتسع لها باقي السقف اليومي', pool: 'فئة الكروت مؤرشفة أو محذوفة', waiting: 'جولة سابقة تنتظر سحبك' };
const ELIGIBLE: CountForms = { none: 'لا أحد مؤهل', one: 'مؤهل واحد', two: 'مؤهلَين', few: 'مؤهلين', many: 'مؤهلاً', unit: 'مؤهل' };
export const REPEAT_DAYS_MAX = 365;
/** What the raffle's repeat days do, in one sentence (ق-11.148): the card of «طرق التوزيع» and the tab's line say the same. */
export function repeatText(days: number): string {
  if (days === 0) return 'الاستثناء الصامت موقوف: كل المسجّلين مؤهلون للسحب، ولو فازوا أمس.';
  const span = days === 1 ? 'في اليوم التالي' : days === 2 ? 'في اليومين التاليين' : `في الأيام الـ${count(days)} التالية`;
  return `الاستثناء الصامت: من فاز في قرعة يسجّل كغيره، ولا يدخل سحب القرعات التي تُغلق يوم فوزه أو ${span}.`;
}
const ENTRANTS: CountForms = { none: 'لا مسجّلين', one: 'مسجّل واحد', two: 'مسجّلان', few: 'مسجّلين', many: 'مسجّلاً', unit: 'مسجّل' };
export const STATE: Record<RoundState, string> = { soon: 'لم يبدأ التسجيل', open: 'التسجيل مفتوح', waiting: 'بانتظار السحب', drawn: 'سُحبت', cancelled: 'أُلغيت' };
const DRAW: Record<RaffleDraw, string> = { auto: 'تلقائي عند إغلاق التسجيل', manual: 'يدوي: ينتظر ضغطك على «اسحب الآن»' };
const chars = (t: string): number => [...t.trim()].length;
/** The pasted cards as the backend takes them (the whole body under nginx's 1 MB). */
const PASTE_MAX_BYTES = 1_000_000;

/** «5 فائزين · كرتان لكل فائز (10 كروت)»: the prize as the owner reads it. */
export const prizeText = (winners: number, per: number): string => (per === 1 ? `${counted(winners, WINNERS)} · كرت لكل فائز` : `${counted(winners, WINNERS)} · ${counted(per, CARDS)} لكل فائز (${counted(winners * per, CARDS)})`);

/** A daily raffle's hours: «من 8:00 ص إلى 9:00 م», and «(اليوم التالي)» when they run past midnight. */
export const hoursText = (open: string, close: string): string => `من ${clock12(open)} إلى ${clock12(close)}${close <= open ? ' (اليوم التالي)' : ''}`;

/** Why subscribers see no raffle, no round opens and none is drawn (ق-11.112). */
export function raffleProblemText(problem: RaffleSummary['problem']): string | null {
  if (problem === 'system_off') return 'الزر العام موقوف: لا يرى المشتركون القرعة، ولا تُفتح جولة ولا تُسحب، حتى تشغّله من أعلى الصفحة.';
  if (problem === 'off') return 'القرعة موقوفة: لا يراها المشتركون، ولا تُفتح جولة ولا تُسحب، حتى تشغّلها من «طرق التوزيع».';
  return null;
}

/** The overview's line. */
export function raffleRule(r: RaffleSummary): string {
  if (!r.enabled) return 'القرعة: موقوفة.';
  if (r.open + r.waiting + r.soon + r.daily === 0) return 'القرعة: لا قرعة مفتوحة الآن.';
  return `القرعة: تسجيلها مفتوح ${count(r.open)}، وتنتظر السحب ${count(r.waiting)}، واليومية المستمرة ${count(r.daily)}.`;
}

/** For how many days a daily raffle's pool still gives its prize (ق-11.120), and how loud to say it. */
export function stockText(f: Pick<RaffleAdmin, 'daysOfStock' | 'pool'>): { text: string; tone: 'danger' | 'warn' | 'ok' } | null {
  if (f.daysOfStock === null) return null;
  const pool = f.pool ? `المتاح في «${f.pool.name}»: ${count(f.pool.available)}` : 'الفئة غير موجودة';
  if (f.daysOfStock === 0) return { text: `المخزون لا يكفي جولة واحدة (${pool}).`, tone: 'danger' };
  return { text: `المخزون يكفي ${counted(f.daysOfStock, DAYS)} (${pool}).`, tone: f.daysOfStock <= 2 ? 'warn' : 'ok' };
}

/** «16 ديسمبر»: a Yemen day as the page says it. */
const dayText = (day: string): string => new Date(`${day}T12:00:00+03:00`).toLocaleDateString('ar', { timeZone: 'Asia/Aden', numberingSystem: 'latn', day: 'numeric', month: 'long' });

/** Why a daily raffle's round did not open on its last day, and what to do about it (the four reasons of ق-11.120). */
export function skipText(f: Pick<RaffleAdmin, 'skipped' | 'pool' | 'winners' | 'perWinner'>): { title: string; what: string } | null {
  if (!f.skipped) return null;
  const title = `لم تُفتح جولة ${dayText(f.skipped.day)}: ${SKIP[f.skipped.reason]}`;
  const need = counted(f.winners * f.perWinner, CARDS);
  switch (f.skipped.reason) {
    case 'stock':
      return {
        title,
        what: `الجائزة ${need}، و${f.pool ? `المتاح في «${f.pool.name}» ${count(f.pool.available)}` : 'لا شيء في فئتها'}. ارفع كروتاً إلى الفئة أو صغّر الجائزة: تُفتح الجولة وحدها ما دام وقت التسجيل جارياً، وإلا في اليوم التالي.`,
      };
    case 'cap':
      return { title, what: `الجائزة ${need}، والباقي من السقف اليومي أقل منها. ارفع السقف من «الإعدادات» أو صغّر الجائزة: تُفتح الجولة وحدها ما دام وقت التسجيل جارياً.` };
    case 'pool':
      return { title, what: 'أعد الفئة من «الفئات والرفع»، أو اختر فئة أخرى من «عدّل القرعة».' };
    case 'waiting':
      return { title, what: 'جولة واحدة للقرعة في المرة: اسحب الجولة المنتظرة أو ألغها، فتُفتح جولة اليوم وحدها ما دام وقت التسجيل جارياً.' };
  }
}

const TONE = { danger: 'bg-danger/15 text-danger', warn: 'bg-warn/15 text-warn', ok: 'bg-surface-2 text-muted' } as const;
const refresh = (qc: ReturnType<typeof useQueryClient>) => void qc.invalidateQueries({ queryKey: KEY });

// ---------------------------------------------------------------- طرق التوزيع
/**
 * «مدة عرض أسماء الفائزين» of the raffle (cards.raffle.winners_hours, ق-11.119): only how long a
 * drawn raffle's winners are NAMED in the raffle's card of the home page; nothing to do with the
 * draw's time or with how long a card stays in «كروتي».
 */
function RaffleHours({ hours }: { hours: number }) {
  const qc = useQueryClient();
  const [value, setValue] = useState(String(hours));
  const [ok, setOk] = useState(false);
  const id = useId();
  const n = whole(value, 0, WINNERS_HOURS_MAX);
  const save = useMutation({
    mutationFn: () => adminApi.put('/api/admin/settings', { changes: { 'cards.raffle.winners_hours': n } }),
    onSuccess: () => {
      setOk(true);
      refresh(qc);
    },
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (n !== null && n !== hours && !save.isPending) save.mutate();
      }}
      onChange={() => setOk(false)}
      className="space-y-1"
    >
      <label htmlFor={id} className="block text-sm">
        مدة عرض أسماء الفائزين في بطاقة القرعة بالرئيسية (بالساعات)
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input id={id} inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={n === null} aria-describedby={`${id}-help`} className={`${INPUT} w-24`} />
        <button type="submit" disabled={n === null || n === hours || save.isPending} className={SOFT}>
          {save.isPending ? 'يُحفظ…' : 'احفظ المدة'}
        </button>
        {ok && (
          <span role="status" className="text-sm text-ok">
            حُفظت.
          </span>
        )}
      </div>
      <p id={`${id}-help`} className="text-xs text-muted">
        بعد السحب تظهر أسماء الفائزين لكل المشتركين في بطاقة «القرعة» بالصفحة الرئيسية هذه المدة، ثم تختفي الأسماء. هذا الإعداد للأسماء وحدها: لا يغيّر موعد السحب، ولا مدة بقاء الكرت عند الفائز في «كروتي». 0: لا تظهر الأسماء.
        وتُعدَّل لكل جولة بعد سحبها، أو تُخفى فوراً.
      </p>
      {n === null && <Problem>{`المدة عدد صحيح من 0 إلى ${count(WINNERS_HOURS_MAX)} ساعة.`}</Problem>}
      {save.isError && <Problem>{said(save.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
    </form>
  );
}

/**
 * «مدة الاستثناء الصامت لفائز القرعة» (cards.raffle.repeat_days, ق-11.148): the raffle's own days,
 * apart from the general «منع التكرار». Who won a raffle enters the next ones like anybody and is
 * left out at their draws for these days; a phone is told nothing of it.
 */
function RaffleRepeatDays({ days }: { days: number }) {
  const qc = useQueryClient();
  const [value, setValue] = useState(String(days));
  const [ok, setOk] = useState(false);
  const id = useId();
  const n = whole(value, 0, REPEAT_DAYS_MAX);
  const save = useMutation({
    mutationFn: () => adminApi.put('/api/admin/settings', { changes: { 'cards.raffle.repeat_days': n } }),
    onSuccess: () => {
      setOk(true);
      refresh(qc);
    },
  });
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (n !== null && n !== days && !save.isPending) save.mutate();
      }}
      onChange={() => setOk(false)}
      className="space-y-1"
    >
      <label htmlFor={id} className="block text-sm">
        مدة الاستثناء الصامت لفائز القرعة (بالأيام)
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input id={id} inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={n === null} aria-describedby={`${id}-help`} className={`${INPUT} w-24`} />
        <button type="submit" disabled={n === null || n === days || save.isPending} className={SOFT}>
          {save.isPending ? 'يُحفظ…' : 'احفظ الأيام'}
        </button>
        {ok && (
          <span role="status" className="text-sm text-ok">
            حُفظت.
          </span>
        )}
      </div>
      <p id={`${id}-help`} className="text-xs text-muted">
        من فاز في قرعة يسجّل في القرعات التالية كغيره، لكنه لا يدخل سحب القرعات التي تُغلق خلال هذه الأيام بعد يوم فوزه (بتقويم اليمن)، ولا يُقال له شيء: يقرأ بعد السحب «لم تفز هذه المرة». المدة خاصة
        بالقرعة ومستقلة عن «منع التكرار» العام في الإعدادات، ولا يُحسب فيها إلا الفوز في قرعة سابقة. 0: بلا استثناء، والكل مؤهل. عدد المستثنين وأسماؤهم في تبويب «القرعة» لك وحدك.
      </p>
      {n === null && <Problem>{`المدة عدد صحيح من 0 إلى ${count(REPEAT_DAYS_MAX)} يوماً.`}</Problem>}
      {save.isError && <Problem>{said(save.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
    </form>
  );
}

export function RaffleCard({ raffle, go }: { raffle: RaffleSummary; go: () => void }) {
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (enabled: boolean) => adminApi.put('/api/admin/settings', { changes: { 'cards.raffle.enabled': enabled } }),
    onSettled: () => refresh(qc),
  });
  const problem = raffleProblemText(raffle.problem);
  return (
    <section aria-labelledby="raffle-card" className={`${CARD} space-y-3`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 id="raffle-card" className="font-medium">
          القرعة
        </h2>
        <button type="button" role="switch" aria-checked={raffle.enabled} aria-label="تشغيل القرعة" disabled={save.isPending} onClick={() => save.mutate(!raffle.enabled)} className={`ms-auto ${raffle.enabled ? SOFT : MAIN}`}>
          {raffle.enabled ? 'إيقاف' : 'تشغيل'}
        </button>
      </div>
      <p className="text-sm text-muted">تفتح قرعة لمرة واحدة أو يومية: يسجّل المشتركون بأسمائهم حتى موعد الإغلاق، ثم يُسحب الفائزون بينهم، تلقائياً أو بزرّك. جائزتها من فئة تُحجز عند الفتح، أو كروت خاصة بها.</p>
      <p role="status" aria-label="حال القرعة" className="text-sm">
        تسجيلها مفتوح: {count(raffle.open)} · تنتظر السحب: {count(raffle.waiting)} · لم يبدأ تسجيلها: {count(raffle.soon)} · يومية مستمرة: {count(raffle.daily)}
      </p>
      {raffle.waiting > 0 && !problem && <p className="text-sm text-warn">{`${counted(raffle.waiting, ROUNDS)} بانتظار «اسحب الآن».`}</p>}
      {raffle.skipped > 0 && <p className="text-sm text-warn">{`قرعة يومية لم تُفتح جولتها: ${count(raffle.skipped)}. السبب وما يلزم في تبويب «القرعة».`}</p>}
      {problem && <p className="text-sm text-warn">{problem}</p>}
      {save.isError && <Problem>{said(save.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
      <RaffleHours hours={raffle.winnersHours} />
      <RaffleRepeatDays days={raffle.repeatDays} />
      <button type="button" onClick={go} className={SOFT}>
        إلى القرعة
      </button>
    </section>
  );
}

// ---------------------------------------------------------------- a new raffle
/**
 * Opens a raffle (ق-11.113, ق-11.115). Once: its registration opens now or at a Yemen date and time,
 * and closes at one; its prize is held from its pool at the save, or its own cards are pasted.
 * Daily: two times of the Yemen clock, from a pool. The line above the button says what will happen.
 */
export function RaffleSetup({ pools, cap, done }: { pools: PoolChoice[]; cap: RafflesAdmin['cap']; done: () => void }) {
  const qc = useQueryClient();
  const usable = pools.filter((p) => !p.archived);
  const ids = { title: useId(), note: useId(), openAt: useId(), closeAt: useId(), openTime: useId(), closeTime: useId(), pool: useId(), winners: useId(), per: useId(), text: useId() };
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [repeat, setRepeat] = useState<RaffleRepeat>('once');
  const [draw, setDraw] = useState<RaffleDraw>('auto');
  const [startNow, setStartNow] = useState(true);
  const [openAt, setOpenAt] = useState('');
  const [closeAt, setCloseAt] = useState('');
  const [openTime, setOpenTime] = useState('08:00');
  const [closeTime, setCloseTime] = useState('21:00');
  const [source, setSource] = useState<'pool' | 'own'>('pool');
  const [pool, setPool] = useState(usable[0] ? String(usable[0].id) : '');
  const [winners, setWinners] = useState('5');
  const [perWinner, setPerWinner] = useState('1');
  const [text, setText] = useState('');
  const [look, setLook] = useState<PastedLook | null>(null);
  const [hotspot, setHotspot] = useState(true);

  const daily = repeat === 'daily';
  // a daily raffle takes its cards from a pool, always
  const own = !daily && source === 'own';
  const n = whole(winners, 1, 10_000);
  const per = whole(perWinner, 1, PER_WINNER_MAX);
  const need = n !== null && per !== null ? n * per : null;
  const chosen = usable.find((p) => String(p.id) === pool);
  // a textarea's value has \n line ends already, whatever was pasted into it
  const tooBig = new TextEncoder().encode(JSON.stringify(text)).length > PASTE_MAX_BYTES;
  const name = title.trim().replace(/\s+/g, ' ');
  const titleOk = [...name].length >= 1 && [...name].length <= TITLE_MAX;
  const clock = (v: string) => /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
  // datetime-local gives "2026-12-20T21:00", read by the backend as Yemen time
  const moment = (v: string) => /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(v.slice(0, 16));
  const timesOk = daily ? clock(openTime) && clock(closeTime) && openTime !== closeTime : moment(closeAt) && (startNow || (moment(openAt) && openAt.slice(0, 16) < closeAt.slice(0, 16)));
  const short = !own && chosen !== undefined && need !== null && need > chosen.available;
  const overCap = cap !== null && need !== null && !own && need > cap.limit;
  const made = look !== null && per !== null ? pastedWinners(look.fresh, per) : null;
  const sourceOk = own ? look !== null && look.fresh > 0 && made !== null && 'winners' in made && !tooBig : chosen !== undefined && n !== null && !overCap && (daily || !short);
  const ready = titleOk && chars(note) <= PREDICT_NOTE_MAX && timesOk && per !== null && sourceOk;

  const body = (commit: boolean) => ({
    title: name,
    ...(note.trim() ? { note } : {}),
    repeat,
    draw,
    perWinner: per ?? 1,
    hotspot,
    ...(own ? { cards: text } : { poolId: Number(pool), winners: n }),
    ...(daily ? { openTime, closeTime } : { ...(startNow ? {} : { openAt: openAt.slice(0, 16) }), closeAt: closeAt.slice(0, 16) }),
    commit,
  });
  const check = useMutation({
    // only the cards are looked at: a name and a close that are not typed yet must not stop the look
    mutationFn: () => adminApi.post<{ look: CreateLook }>('/api/admin/cards/raffles', { title: name || 'قرعة', repeat: 'once', draw, perWinner: per ?? 1, cards: text, closeAt: farClose(), commit: false }),
    onSuccess: (r) => setLook(r.look.pasted),
  });
  const submit = useMutation({
    mutationFn: () => adminApi.post<{ raffle: RaffleAdmin }>('/api/admin/cards/raffles', body(true)),
    onSettled: () => refresh(qc),
    onSuccess: done,
  });
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (ready && !submit.isPending) submit.mutate();
  };
  const prize = own ? (made && 'winners' in made && per !== null && look && look.fresh > 0 ? prizeText(made.winners, per) : null) : n !== null && per !== null ? prizeText(n, per) : null;
  const radio = (group: string, label: string, checked: boolean, pick: () => void, disabled = false): ReactNode => (
    <label className={`flex items-center gap-1.5 ${disabled ? 'text-faint' : ''}`}>
      <input type="radio" name={`${group}-${ids.title}`} checked={checked} onChange={pick} disabled={disabled} />
      {label}
    </label>
  );

  return (
    <form onSubmit={onSubmit} aria-label="قرعة جديدة" className="space-y-4">
      <div className="flex min-w-0 flex-col gap-1">
        <label htmlFor={ids.title} className="text-xs text-muted">
          اسم القرعة (يراه المشتركون)
        </label>
        <input id={ids.title} value={title} onChange={(e) => setTitle(e.target.value)} maxLength={TITLE_MAX * 2} aria-invalid={title !== '' && !titleOk} placeholder="قرعة الخميس" className={`${INPUT} w-full max-w-md`} />
      </div>
      <NoteBox id={ids.note} label="نص الإعلان (اختياري)" help="يظهر بارزاً للمشتركين في بطاقة القرعة: الجائزة، الشروط، موعد السحب. تعدّله لاحقاً في أي وقت." value={note} set={setNote} />

      <fieldset className="space-y-3 rounded-lg border border-line p-3">
        <legend className="px-1 text-sm font-medium">التوقيت والتكرار (بتوقيت اليمن)</legend>
        <div className="flex flex-wrap gap-3 text-sm" role="radiogroup" aria-label="التكرار">
          {radio('repeat', 'مرة واحدة', !daily, () => setRepeat('once'))}
          {radio('repeat', 'يومية: تتكرر كل يوم بالتوقيت نفسه', daily, () => setRepeat('daily'))}
        </div>
        {daily ? (
          <div className="flex flex-wrap items-end gap-3">
            <div className="flex flex-col gap-1">
              <label htmlFor={ids.openTime} className="text-xs text-muted">
                يبدأ التسجيل كل يوم
              </label>
              <input id={ids.openTime} type="time" value={openTime} onChange={(e) => setOpenTime(e.target.value)} className={INPUT} />
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor={ids.closeTime} className="text-xs text-muted">
                يُغلق التسجيل
              </label>
              <input id={ids.closeTime} type="time" value={closeTime} onChange={(e) => setCloseTime(e.target.value)} className={INPUT} />
            </div>
            {clock(openTime) && clock(closeTime) && openTime !== closeTime && <p className="pb-2 text-xs text-muted">{hoursText(openTime, closeTime)}، كل يوم.</p>}
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-3 text-sm" role="radiogroup" aria-label="متى يبدأ التسجيل">
              {radio('start', 'يبدأ التسجيل الآن', startNow, () => setStartNow(true))}
              {radio('start', 'يبدأ في موعد', !startNow, () => setStartNow(false))}
            </div>
            <div className="flex flex-wrap items-end gap-3">
              {!startNow && (
                <div className="flex flex-col gap-1">
                  <label htmlFor={ids.openAt} className="text-xs text-muted">
                    بدء التسجيل
                  </label>
                  <input id={ids.openAt} type="datetime-local" value={openAt} onChange={(e) => setOpenAt(e.target.value)} className={INPUT} />
                </div>
              )}
              <div className="flex flex-col gap-1">
                <label htmlFor={ids.closeAt} className="text-xs text-muted">
                  إغلاق التسجيل
                </label>
                <input id={ids.closeAt} type="datetime-local" value={closeAt} onChange={(e) => setCloseAt(e.target.value)} className={INPUT} />
              </div>
            </div>
          </div>
        )}
        {daily && openTime === closeTime && <Problem>وقت الإغلاق هو وقت البدء نفسه.</Problem>}
        {!daily && !startNow && moment(openAt) && moment(closeAt) && openAt.slice(0, 16) >= closeAt.slice(0, 16) && <Problem>وقت الإغلاق يجب أن يكون بعد وقت بدء التسجيل.</Problem>}
      </fieldset>

      <fieldset className="space-y-2 rounded-lg border border-line p-3">
        <legend className="px-1 text-sm font-medium">السحب</legend>
        <div className="flex flex-col gap-1.5 text-sm" role="radiogroup" aria-label="طريقة السحب">
          {radio('draw', 'تلقائي: يُسحب الفائزون فور إغلاق التسجيل', draw === 'auto', () => setDraw('auto'))}
          {radio('draw', 'يدوي: يُغلق التسجيل في موعده وينتظر ضغطك على «اسحب الآن»', draw === 'manual', () => setDraw('manual'))}
        </div>
        <p className="text-xs text-muted">في الحالتين لك «اسحب الآن» قبل الموعد و«إلغاء القرعة».</p>
      </fieldset>

      <fieldset className="space-y-3 rounded-lg border border-line p-3">
        <legend className="px-1 text-sm font-medium">الجائزة</legend>
        <div className="flex flex-wrap gap-3 text-sm" role="radiogroup" aria-label="مصدر الكروت">
          {radio('source', daily ? 'من فئة (تُحجز عند فتح جولة كل يوم)' : 'من فئة (تُحجز الآن)', !own, () => setSource('pool'))}
          {radio('source', 'كروت خاصة لهذه القرعة', own, () => setSource('own'), daily)}
        </div>
        {daily && <p className="text-xs text-muted">القرعة اليومية من فئة دائماً.</p>}
        <div className="flex flex-wrap items-end gap-3">
          {!own && (
            <>
              <div className="flex min-w-0 max-w-full flex-col gap-1">
                <label htmlFor={ids.pool} className="text-xs text-muted">
                  الفئة
                </label>
                <select id={ids.pool} value={pool} onChange={(e) => setPool(e.target.value)} className={`${INPUT} max-w-full`}>
                  {usable.length === 0 && <option value="">لا فئة: أنشئ فئة أولاً</option>}
                  {usable.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({count(p.available)} متاح)
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={ids.winners} className="text-xs text-muted">
                  عدد الفائزين
                </label>
                <input id={ids.winners} inputMode="numeric" value={winners} onChange={(e) => setWinners(e.target.value)} aria-invalid={n === null} className={`${INPUT} w-24 max-w-full`} />
              </div>
            </>
          )}
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.per} className="text-xs text-muted">
              عدد الكروت لكل فائز
            </label>
            <input id={ids.per} inputMode="numeric" value={perWinner} onChange={(e) => setPerWinner(e.target.value)} aria-invalid={per === null} className={`${INPUT} w-24 max-w-full`} />
          </div>
        </div>
        {own && (
          <div className="space-y-2">
            <label htmlFor={ids.text} className="text-xs text-muted">
              الصق الكروت، كرت في كل سطر. تُصرف لفائزي هذه القرعة فقط، ولا تدخل رصيد أي فئة.
            </label>
            <textarea
              id={ids.text}
              dir="ltr"
              rows={4}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setLook(null);
              }}
              className={`${INPUT} block w-full font-mono`}
            />
            {look && <LookLines look={look} per={per ?? 1} />}
            <button type="button" onClick={() => check.mutate()} disabled={check.isPending || !text.trim() || tooBig || per === null} className={SOFT}>
              {check.isPending ? 'يُفحص…' : 'افحص الكروت'}
            </button>
          </div>
        )}
        {n === null && !own && <Problem>عدد الفائزين صحيح من 1 إلى 10,000.</Problem>}
        {per === null && <Problem>عدد الكروت لكل فائز صحيح من 1 إلى {count(PER_WINNER_MAX)}.</Problem>}
        {short && chosen && !daily && <Problem>{`المتاح في «${chosen.name}» ${count(chosen.available)} فقط، والمطلوب ${count(need ?? 0)}.`}</Problem>}
        {short && chosen && daily && <p className="text-sm text-warn">{`المتاح في «${chosen.name}» ${count(chosen.available)}، وجائزة اليوم ${count(need ?? 0)}: تُحفظ القرعة، ولا تُفتح جولتها حتى ترفع كروتاً.`}</p>}
        {!short && chosen && daily && need !== null && <p className="text-xs text-muted">{`المخزون الحالي يكفي ${counted(Math.floor(chosen.available / need), DAYS)}.`}</p>}
        {overCap && cap && <Problem>{`جائزة القرعة ${count(need ?? 0)} كرتاً، والسقف اليومي ${count(cap.limit)}: صغّر الجائزة أو ارفع السقف من «الإعدادات».`}</Problem>}
        {tooBig && own && <Problem>الكروت أكثر مما يُلصق مرة واحدة.</Problem>}
        {check.error && <Problem>{said(check.error, 'تعذّر الفحص، حاول مرة أخرى.')}</Problem>}
      </fieldset>

      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={hotspot} onChange={(e) => setHotspot(e.target.checked)} />
        اعرضها في نافذة الهوتسبوت عند دخول الشبكة
      </label>

      {prize && timesOk && (
        <p role="status" aria-label="ملخص القرعة" className="rounded-lg bg-surface-2 px-3 py-2 text-sm">
          {`الجائزة: ${prize}. `}
          {daily ? `التسجيل ${hoursText(openTime, closeTime)} كل يوم. ` : `التسجيل ${startNow ? 'من الآن' : `من ${spoken(openAt)}`} إلى ${spoken(closeAt)}. `}
          {draw === 'auto' ? 'السحب تلقائي عند الإغلاق.' : 'السحب بزرّك بعد الإغلاق.'}
          {cap && !own && need !== null && ` السقف اليومي ${count(cap.limit)}: تُحسب ${count(need)} من سقف يوم السحب من لحظة فتح الجولة.`}
        </p>
      )}
      {!titleOk && title !== '' && <Problem>{`اسم القرعة من حرف إلى ${count(TITLE_MAX)} حرفاً.`}</Problem>}
      {submit.error && <Problem>{said(submit.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={!ready || submit.isPending} className={MAIN}>
          {submit.isPending ? 'تُفتح…' : 'افتح القرعة'}
        </button>
        <button type="button" onClick={done} className={SOFT}>
          إلغاء
        </button>
      </div>
    </form>
  );
}

/** A close a month ahead, on the Yemen clock, for a look at pasted cards alone. */
const farClose = (): string => new Date(Date.now() + 3 * 3600_000 + 30 * 86_400_000).toISOString().slice(0, 16);
/** «20 ديسمبر 9:00 م»: what the owner typed (a Yemen date and time), said back to him. */
const spoken = (local: string): string => {
  const [day = '', time = ''] = local.slice(0, 16).split('T');
  return `${dayText(day)} ${clock12(time)}`;
};

// ---------------------------------------------------------------- changing a raffle
/**
 * A raffle's name, text, draw and hotspot, while it is not done; a daily one's prize, pool and hours
 * too, which hold from its next round (ق-11.122): the open round keeps what it opened with.
 */
function RaffleEdit({ raffle: f, pools }: { raffle: RaffleAdmin; pools: PoolChoice[] }) {
  const qc = useQueryClient();
  const usable = pools.filter((p) => !p.archived);
  const ids = { title: useId(), note: useId(), winners: useId(), per: useId(), pool: useId(), open: useId(), close: useId() };
  const [title, setTitle] = useState(f.title);
  const [note, setNote] = useState(f.note ?? '');
  const [draw, setDraw] = useState<RaffleDraw>(f.draw);
  const [hotspot, setHotspot] = useState(f.hotspot);
  const [winners, setWinners] = useState(String(f.winners));
  const [perWinner, setPerWinner] = useState(String(f.perWinner));
  const [pool, setPool] = useState(f.pool ? String(f.pool.id) : '');
  const [openTime, setOpenTime] = useState(f.openTime ?? '');
  const [closeTime, setCloseTime] = useState(f.closeTime ?? '');
  const [ok, setOk] = useState(false);
  const daily = f.repeat === 'daily';
  const n = whole(winners, 1, 10_000);
  const per = whole(perWinner, 1, PER_WINNER_MAX);
  const name = title.trim().replace(/\s+/g, ' ');
  const changes: Record<string, unknown> = {
    ...(name !== f.title ? { title: name } : {}),
    ...(note.trim() !== (f.note ?? '') ? { note: note.trim() ? note : null } : {}),
    ...(draw !== f.draw ? { draw } : {}),
    ...(hotspot !== f.hotspot ? { hotspot } : {}),
    ...(daily && n !== null && n !== f.winners ? { winners: n } : {}),
    ...(daily && per !== null && per !== f.perWinner ? { perWinner: per } : {}),
    ...(daily && pool && pool !== String(f.pool?.id ?? '') ? { poolId: Number(pool) } : {}),
    ...(daily && openTime !== f.openTime ? { openTime } : {}),
    ...(daily && closeTime !== f.closeTime ? { closeTime } : {}),
  };
  const valid = [...name].length >= 1 && [...name].length <= TITLE_MAX && chars(note) <= PREDICT_NOTE_MAX && (!daily || (n !== null && per !== null && openTime !== closeTime && openTime !== '' && closeTime !== ''));
  const save = useMutation({
    mutationFn: () => adminApi.put(`/api/admin/cards/raffles/${f.id}`, changes),
    onSuccess: () => {
      setOk(true);
      refresh(qc);
    },
  });
  const changed = Object.keys(changes).length > 0;
  return (
    <details className="text-sm">
      <summary className="cursor-pointer text-accent">عدّل القرعة</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (changed && valid && !save.isPending) save.mutate();
        }}
        onChange={() => setOk(false)}
        aria-label={`تعديل ${f.title}`}
        className="mt-3 space-y-3"
      >
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor={ids.title} className="text-xs text-muted">
            اسم القرعة
          </label>
          <input id={ids.title} value={title} onChange={(e) => setTitle(e.target.value)} className={`${INPUT} w-full max-w-md`} />
        </div>
        <NoteBox id={ids.note} label="نص الإعلان" help="يظهر للمشتركين في بطاقة القرعة. فارغ: لا شيء." value={note} set={setNote} />
        <div className="flex flex-col gap-1.5" role="radiogroup" aria-label="طريقة السحب">
          {(['auto', 'manual'] as const).map((d) => (
            <label key={d} className="flex items-center gap-1.5">
              <input type="radio" name={`draw-${ids.title}`} checked={draw === d} onChange={() => setDraw(d)} />
              السحب {DRAW[d]}
            </label>
          ))}
        </div>
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={hotspot} onChange={(e) => setHotspot(e.target.checked)} />
          تُعرض في نافذة الهوتسبوت
        </label>
        {daily ? (
          <fieldset className="space-y-3 rounded-lg border border-line p-3">
            <legend className="px-1 text-sm font-medium">من الجولة التالية</legend>
            <p className="text-xs text-muted">الجولة المفتوحة تبقى بجائزتها وموعدها كما أُعلنت؛ ما تغيّره هنا يسري من الجولة التالية.</p>
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex flex-col gap-1">
                <label htmlFor={ids.winners} className="text-xs text-muted">
                  عدد الفائزين
                </label>
                <input id={ids.winners} inputMode="numeric" value={winners} onChange={(e) => setWinners(e.target.value)} aria-invalid={n === null} className={`${INPUT} w-24`} />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={ids.per} className="text-xs text-muted">
                  عدد الكروت لكل فائز
                </label>
                <input id={ids.per} inputMode="numeric" value={perWinner} onChange={(e) => setPerWinner(e.target.value)} aria-invalid={per === null} className={`${INPUT} w-24`} />
              </div>
              <div className="flex min-w-0 max-w-full flex-col gap-1">
                <label htmlFor={ids.pool} className="text-xs text-muted">
                  الفئة
                </label>
                <select id={ids.pool} value={pool} onChange={(e) => setPool(e.target.value)} className={`${INPUT} max-w-full`}>
                  {f.pool && !usable.some((p) => p.id === f.pool?.id) && <option value={f.pool.id}>{f.pool.name} (مؤرشفة)</option>}
                  {!f.pool && <option value="">الفئة غير موجودة</option>}
                  {usable.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({count(p.available)} متاح)
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={ids.open} className="text-xs text-muted">
                  يبدأ التسجيل
                </label>
                <input id={ids.open} type="time" value={openTime} onChange={(e) => setOpenTime(e.target.value)} className={INPUT} />
              </div>
              <div className="flex flex-col gap-1">
                <label htmlFor={ids.close} className="text-xs text-muted">
                  يُغلق
                </label>
                <input id={ids.close} type="time" value={closeTime} onChange={(e) => setCloseTime(e.target.value)} className={INPUT} />
              </div>
            </div>
          </fieldset>
        ) : (
          <p className="text-xs text-muted">جائزة قرعة المرة الواحدة ومواعيدها لا تتغير بعد فتحها: ألغها وافتح غيرها.</p>
        )}
        {!valid && <Problem>تحقق من الاسم (حرف إلى 60)، والنص (300 حرف)، والأعداد، وأن وقت الإغلاق غير وقت البدء.</Problem>}
        {save.isError && <Problem>{said(save.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" disabled={!changed || !valid || save.isPending} className={MAIN}>
            {save.isPending ? 'يُحفظ…' : 'احفظ التعديل'}
          </button>
          {ok && (
            <span role="status" className="text-sm text-ok">
              حُفظ.
            </span>
          )}
        </div>
      </form>
    </details>
  );
}

// ---------------------------------------------------------------- a daily raffle
/** A button that asks once more before it does what cannot be undone. */
function Confirm({ label, sure, busy, act, main = false }: { label: string; sure: string; busy: boolean; act: () => void; main?: boolean }) {
  const [asking, setAsking] = useState(false);
  if (!asking)
    return (
      <button type="button" onClick={() => setAsking(true)} className={main ? MAIN : SOFT}>
        {label}
      </button>
    );
  return (
    <span className="flex flex-wrap items-center gap-2">
      <button type="button" onClick={act} disabled={busy} className={main ? MAIN : SOFT}>
        {sure}
      </button>
      <button type="button" onClick={() => setAsking(false)} className={SOFT}>
        تراجع
      </button>
    </span>
  );
}

/** A daily raffle: its hours and prize, the days its pool still covers, why a day was passed over, stopped or going on. */
function DailyCard({ raffle: f, pools, now }: { raffle: RaffleAdmin; pools: PoolChoice[]; now: number }) {
  const qc = useQueryClient();
  const change = useMutation({
    mutationFn: (status: 'active' | 'stopped') => adminApi.put(`/api/admin/cards/raffles/${f.id}`, { status }),
    onSuccess: () => refresh(qc),
  });
  const stock = stockText(f);
  const skip = f.status === 'active' ? skipText(f) : null;
  const stopped = f.status === 'stopped';
  return (
    <article aria-label={f.title} className={`${CARD} space-y-3`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="font-medium">{f.title}</h3>
        <span className={`rounded-full px-2 py-0.5 text-xs ${stopped ? 'bg-surface-2 text-muted' : 'bg-ok/15 text-ok'}`}>{stopped ? 'التكرار موقوف' : 'يومية مستمرة'}</span>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted">التسجيل</dt>
        <dd>{hoursText(f.openTime ?? '', f.closeTime ?? '')} كل يوم، بتوقيت اليمن</dd>
        <dt className="text-muted">الجائزة</dt>
        <dd>
          {prizeText(f.winners, f.perWinner)} · من {f.pool ? `«${f.pool.name}»${f.pool.archived ? ' (مؤرشفة)' : ''}` : 'فئة غير موجودة'}
        </dd>
        <dt className="text-muted">السحب</dt>
        <dd>{DRAW[f.draw]}</dd>
        <dt className="text-muted">الهوتسبوت</dt>
        <dd>{f.hotspot ? 'تُعرض في نافذة الهوتسبوت' : 'لا تُعرض في نافذة الهوتسبوت'}</dd>
      </dl>
      {stock && (
        <p role="status" aria-label="مخزون القرعة" className={`rounded-lg px-3 py-2 text-sm font-medium ${TONE[stock.tone]}`}>
          {stock.text}
        </p>
      )}
      {skip && (
        <div role="alert" className="space-y-1 rounded-lg bg-danger/15 px-3 py-2 text-sm text-danger">
          <p className="font-medium">{skip.title}</p>
          <p>{skip.what}</p>
        </div>
      )}
      {f.current ? (
        <p className="text-sm text-muted">
          جولة {dayText(f.current.day)}: {STATE[f.current.state]} (تفاصيلها أدناه).
        </p>
      ) : f.next ? (
        <p className="text-sm text-muted">الجولة التالية: يبدأ تسجيلها {whenText(f.next.openAt, now)}.</p>
      ) : (
        stopped && <p className="text-sm text-muted">لا تُفتح جولة جديدة حتى تستأنف التكرار.</p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {stopped ? (
          <button type="button" disabled={change.isPending} onClick={() => change.mutate('active')} className={MAIN}>
            استأنف التكرار
          </button>
        ) : (
          <Confirm label="أوقف التكرار" sure="تأكيد: لا جولة جديدة بعد اليوم" busy={change.isPending} act={() => change.mutate('stopped')} />
        )}
      </div>
      {change.isError && <Problem>{said(change.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
      <RaffleEdit key={JSON.stringify([f.title, f.note, f.draw, f.hotspot, f.winners, f.perWinner, f.pool?.id, f.openTime, f.closeTime])} raffle={f} pools={pools} />
    </article>
  );
}

// ---------------------------------------------------------------- a round
const entriesKey = (roundId: number) => [...RAFFLES_KEY, roundId, 'entries'] as const;

/** Who entered a round, with their names (asked when opened): the owner alone sees them and how many. */
function Entries({ round: r, now }: { round: RaffleRound; now: number }) {
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: entriesKey(r.id),
    queryFn: () => adminApi.get<{ items: EntryAdmin[]; total: number }>(`/api/admin/cards/raffle-rounds/${r.id}/entries`),
    enabled: open && r.entrants > 0,
    staleTime: 0,
  });
  if (r.entrants === 0) return null;
  return (
    <details onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)} className="text-sm">
      <summary className="cursor-pointer text-accent">المسجّلون وأسماؤهم ({count(r.entrants)})</summary>
      {q.isPending && open && <p className="py-2 text-muted">يُحمَّل…</p>}
      {q.isError && <Problem>{said(q.error, 'تعذّر التحميل، حاول مرة أخرى.')}</Problem>}
      {q.data && q.data.items.length === 0 && <p className="py-2 text-muted">حُذفت أسماء المسجّلين بعد 90 يوماً من إغلاق الجولة.</p>}
      {q.data && q.data.items.length > 0 && (
        <div className="relative mt-2 overflow-x-auto">
          <table className="w-full min-w-[30rem] text-sm">
            <caption className="sr-only">المسجّلون في {r.title}</caption>
            <thead className="text-xs text-muted">
              <tr>
                <th className="py-1 text-start font-normal">الاسم</th>
                <th className="py-1 text-start font-normal">وقت التسجيل</th>
                <th className="py-1 text-start font-normal">العنوان والجهاز</th>
              </tr>
            </thead>
            <tbody>
              {q.data.items.map((e) => (
                <tr key={e.entryId} className="border-t border-line align-top">
                  <td className="py-1.5">
                    <NameEditor key={`${e.name}-${e.shownName}-${e.hidden}`} v={e} url={`/api/admin/cards/raffle-entries/${e.entryId}`} refresh={RAFFLES_KEY} />
                    {e.won && <span className="text-xs text-ok">فاز</span>}
                    {e.excluded && (
                      <span title="فاز في قرعة خلال مدة الاستثناء الصامت: لا يدخل هذا السحب، ولا يظهر له شيء" className="rounded bg-warn/15 px-1.5 py-0.5 text-xs text-warn">
                        مستثنى بالتكرار
                      </span>
                    )}
                    {e.shared && (
                      <span title="من هذا العنوان أكثر من تسجيل في هذه القرعة (نافذة خفية، متصفح آخر، أو أكثر من مشترك على العنوان نفسه): للعنوان فرصة واحدة في السحب" className="rounded bg-surface-2 px-1.5 py-0.5 text-xs text-muted">
                        عنوان مشترك
                      </span>
                    )}
                  </td>
                  <td className="py-1.5">{whenText(e.enteredAt, now)}</td>
                  <td className="py-1.5">
                    <span dir="ltr">{e.ip}</span> · {DEVICE[e.device] ?? e.device}
                    {e.deviceTag && (
                      <span dir="ltr" title="أول حروف معرّف المتصفح: يفرّق بين جوالين على عنوان واحد" className="ms-1.5 rounded bg-surface-2 px-1.5 py-0.5 font-mono text-xs text-muted">
                        {e.deviceTag}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {q.data.total > q.data.items.length && <p className="pt-1 text-xs text-muted">{`يُعرض أول ${count(q.data.items.length)} من ${count(q.data.total)}.`}</p>}
        </div>
      )}
    </details>
  );
}

/** A drawn round's winners: their names (corrected or hidden here), their cards, where they entered from. */
function RaffleWinners({ round: r, now }: { round: RaffleRound; now: number }) {
  if (r.winnersList.length === 0) return <p className="text-sm text-muted">{r.entrants === 0 ? 'لم يسجّل أحد: لا فائز، ورجعت الجائزة كلها.' : 'لم يفز أحد: كل المسجّلين مستثنون بالتكرار.'}</p>;
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[34rem] text-sm">
        <caption className="sr-only">الفائزون في {r.title}</caption>
        <thead className="text-xs text-muted">
          <tr>
            <th className="py-1 text-start font-normal">الاسم</th>
            <th className="py-1 text-start font-normal">{r.perWinner > 1 ? 'الكروت' : 'الكرت'}</th>
            <th className="py-1 text-start font-normal">العنوان والجهاز</th>
            <th className="py-1 text-start font-normal">سجّل</th>
          </tr>
        </thead>
        <tbody>
          {r.winnersList.map((w) => (
            <tr key={w.entryId} className="border-t border-line align-top">
              <td className="py-1.5">
                <NameEditor key={`${w.name}-${w.shownName}-${w.hidden}`} v={w} url={`/api/admin/cards/raffle-entries/${w.entryId}`} refresh={RAFFLES_KEY} />
              </td>
              <td className="py-1.5">
                <ul className="space-y-1">
                  {w.codes.map((code) => (
                    <li key={code} className="flex items-center gap-2">
                      <Code>{code}</Code>
                      <CopyCode code={code} />
                    </li>
                  ))}
                </ul>
              </td>
              <td className="py-1.5">
                <span dir="ltr">{w.ip}</span> · {DEVICE[w.device] ?? w.device}
              </td>
              <td className="py-1.5">{whenText(w.enteredAt, now)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A drawn round's winners in the raffle's card of the home page (ق-11.119): until when; other hours from the draw; hidden now. */
function NamesShown({ round: r, now }: { round: RaffleRound; now: number }) {
  const qc = useQueryClient();
  const until = r.winnersUntil === null ? null : Date.parse(r.winnersUntil);
  const from = r.closedAt === null ? null : Date.parse(r.closedAt);
  const [value, setValue] = useState(until !== null && from !== null ? String(Math.max(0, Math.round((until - from) / 3_600_000))) : '24');
  const id = useId();
  const n = whole(value, 0, WINNERS_HOURS_MAX);
  const change = useMutation({
    mutationFn: (body: { winnersHours: number } | { hideWinners: true }) => adminApi.put(`/api/admin/cards/raffle-rounds/${r.id}`, body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: RAFFLES_KEY }),
  });
  if (until === null || r.winnersList.length === 0) return null;
  const shown = until > now;
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <p role="status" aria-label="أسماء الفائزين في الرئيسية" className="text-sm">
        {shown ? `أسماء الفائزين ظاهرة للمشتركين في بطاقة القرعة بالرئيسية حتى ${whenText(r.winnersUntil as string, now)}.` : 'أسماء الفائزين لا تظهر في الرئيسية.'}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={id} className="text-xs text-muted">
            تظهر الأسماء كم ساعة من السحب
          </label>
          <input id={id} inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={n === null} className={`${INPUT} w-24`} />
        </div>
        <button type="button" disabled={n === null || change.isPending} onClick={() => n !== null && change.mutate({ winnersHours: n })} className={SOFT}>
          احفظ المدة
        </button>
        {shown && (
          <button type="button" disabled={change.isPending} onClick={() => change.mutate({ hideWinners: true })} className={SOFT}>
            أخفِ الأسماء الآن
          </button>
        )}
      </div>
      {n === null && <Problem>{`المدة عدد صحيح من 0 إلى ${count(WINNERS_HOURS_MAX)} ساعة.`}</Problem>}
      {change.isError && <Problem>{said(change.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
    </div>
  );
}

/** A closed round's own cards nobody won (ق-11.115): into a pool, or out of the database. */
function RaffleLeftover({ round, pools }: { round: RaffleRound; pools: PoolChoice[] }) {
  const qc = useQueryClient();
  const usable = pools.filter((p) => !p.archived);
  const [pool, setPool] = useState(usable[0] ? String(usable[0].id) : '');
  const id = useId();
  const act = useMutation({
    mutationFn: (body: { action: 'move'; poolId: number } | { action: 'delete' }) => adminApi.post(`/api/admin/cards/raffle-rounds/${round.id}/leftover`, body),
    onSuccess: () => refresh(qc),
  });
  if (round.cards.leftover === 0) return null;
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <p className="text-sm">بقي {counted(round.cards.leftover, CARDS)} من كروت هذه القرعة بلا فائز.</p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-0 max-w-full flex-col gap-1">
          <label htmlFor={id} className="text-xs text-muted">
            الفئة
          </label>
          <select id={id} value={pool} onChange={(e) => setPool(e.target.value)} className={`${INPUT} max-w-full`}>
            {usable.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <button type="button" disabled={!pool || act.isPending} onClick={() => act.mutate({ action: 'move', poolId: Number(pool) })} className={MAIN}>
          انقلها إلى الفئة
        </button>
        <button type="button" disabled={act.isPending} onClick={() => act.mutate({ action: 'delete' })} className={SOFT}>
          احذفها
        </button>
      </div>
      {act.isError && <Problem>{said(act.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
    </div>
  );
}

const CHIP: Record<RoundState, string> = { soon: 'bg-surface-2 text-muted', open: 'bg-ok/15 text-ok', waiting: 'bg-warn/15 text-warn', drawn: 'bg-surface-2 text-muted', cancelled: 'bg-surface-2 text-muted' };

/** One round: what it is, how it stands, and what can be done with it in its state. */
function RoundCard({ round: r, raffle: f, pools, now, problem }: { round: RaffleRound; raffle: RaffleAdmin | undefined; pools: PoolChoice[]; now: number; problem: RafflesAdmin['problem'] }) {
  const qc = useQueryClient();
  const draw = useMutation({ mutationFn: () => adminApi.post(`/api/admin/cards/raffle-rounds/${r.id}/draw`), onSuccess: () => refresh(qc) });
  const cancel = useMutation({ mutationFn: () => adminApi.post(`/api/admin/cards/raffle-rounds/${r.id}/cancel`), onSuccess: () => refresh(qc) });
  const live = r.state === 'soon' || r.state === 'open' || r.state === 'waiting';
  const manual = f?.draw === 'manual';
  // who the draw takes in and who it leaves out (ق-11.151). One chance an address (ق-11.156): the rest of the entries are more entries of an address that has one, or were kept out by the rule before T141.7
  // (an answer of the backend before T141.7, met while it is being replaced, has no such numbers: the entrants alone are said)
  const judged = typeof r.eligible === 'number' && typeof r.excluded === 'number' ? { eligible: r.eligible, excluded: r.excluded, other: r.entrants - r.eligible - r.excluded } : null;
  const among = judged ? `${counted(judged.eligible, ELIGIBLE)}${judged.excluded > 0 ? ` · المستثنون بالتكرار: ${count(judged.excluded)}` : ''}` : counted(r.entrants, ENTRANTS);
  return (
    <article aria-label={`${r.title}، ${dayText(r.day)}`} className={`${CARD} space-y-3 ${r.state === 'waiting' ? 'border-warn' : ''}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <h3 className="font-medium">{r.title}</h3>
        <span className={`rounded-full px-2 py-0.5 text-xs ${CHIP[r.state]}`}>{STATE[r.state]}</span>
        {f?.repeat === 'daily' && <span className="text-xs text-muted">جولة {dayText(r.day)}</span>}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-muted">التسجيل</dt>
        <dd>
          من {whenText(r.openAt, now)} إلى {whenText(r.closeAt, now)}
        </dd>
        <dt className="text-muted">الجائزة</dt>
        <dd>
          {prizeText(r.winners, r.perWinner)} · {r.pool ? `من «${r.pool.name}»` : 'كروت خاصة بها'}
          {r.state !== 'drawn' && r.state !== 'cancelled' && <span className="text-muted"> · محجوز لها {counted(r.cards.held, CARDS)}</span>}
        </dd>
        {live && f && (
          <>
            <dt className="text-muted">السحب</dt>
            <dd>{DRAW[f.draw]}</dd>
          </>
        )}
        <dt className="text-muted">المسجّلون</dt>
        <dd>{counted(r.entrants, ENTRANTS)}</dd>
        {judged && r.entrants > 0 && (
          <>
            <dt className="text-muted">{r.state === 'drawn' ? 'دخلوا السحب' : 'المؤهلون للسحب'}</dt>
            <dd>
              {count(judged.eligible)}
              {judged.other > 0 && <span className="text-muted"> · {count(judged.other)} لم يُحسب (للعنوان الواحد فرصة واحدة مهما تعددت تسجيلاته، أو قاعدة منع التكرار السابقة)</span>}
            </dd>
            <dt className="text-muted">مستثنون بالتكرار</dt>
            <dd>
              {count(judged.excluded)}
              {judged.excluded > 0 && <span className="text-muted"> · فازوا في قرعة خلال مدة الاستثناء، ولا يظهر لهم شيء</span>}
            </dd>
          </>
        )}
      </dl>

      {r.state === 'waiting' && (
        <p role="alert" className="rounded-lg bg-warn/15 px-3 py-2 text-sm font-medium text-warn">
          {problem
            ? 'أُغلق التسجيل، ولا يُسحب شيء والكروت أو القرعة موقوفة: شغّلها ثم اسحب.'
            : manual
              ? `أُغلق التسجيل ${whenText(r.closeAt, now)}: القرعة تنتظر ضغطك على «اسحب الآن».`
              : 'أُغلق التسجيل: تُسحب تلقائياً خلال لحظات.'}
        </p>
      )}
      {live && (
        <div className="flex flex-wrap items-center gap-2">
          {r.state !== 'soon' && (
            <Confirm
              main={r.state === 'waiting'}
              label="اسحب الآن"
              sure={r.state === 'open' ? `تأكيد: ينتهي التسجيل الآن ويُسحب بين ${among}` : `تأكيد السحب بين ${among}`}
              busy={draw.isPending}
              act={() => draw.mutate()}
            />
          )}
          <Confirm label="إلغاء القرعة" sure={r.pool ? 'تأكيد الإلغاء: ترجع الكروت إلى فئتها' : 'تأكيد الإلغاء'} busy={cancel.isPending} act={() => cancel.mutate()} />
        </div>
      )}
      {(draw.isError || cancel.isError) && <Problem>{said(draw.error ?? cancel.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}

      {r.state === 'drawn' && (
        <>
          <p className="text-sm text-muted">
            سُحبت {r.closedAt ? whenText(r.closedAt, now) : ''} {r.closedBy ? `بيد ${r.closedBy}` : 'تلقائياً'} · صُرف {counted(r.cards.given, CARDS)}.
          </p>
          <RaffleWinners round={r} now={now} />
          <NamesShown key={r.winnersUntil} round={r} now={now} />
        </>
      )}
      {r.state === 'cancelled' && <p className="text-sm text-muted">أُلغيت {r.closedAt ? whenText(r.closedAt, now) : ''}{r.closedBy ? ` بيد ${r.closedBy}` : ''}.</p>}
      <Entries round={r} now={now} />
      <RaffleLeftover round={r} pools={pools} />
      {live && f && f.repeat === 'once' && <RaffleEdit key={JSON.stringify([f.title, f.note, f.draw, f.hotspot])} raffle={f} pools={pools} />}
    </article>
  );
}

// ---------------------------------------------------------------- the tab
export function RaffleTab({ pools }: { pools: PoolChoice[] }) {
  const q = useQuery({ queryKey: RAFFLES_KEY, queryFn: () => adminApi.get<RafflesAdmin>('/api/admin/cards/raffles'), staleTime: 0, refetchInterval: 15_000 });
  const [adding, setAdding] = useState(false);
  if (q.isPending) return <p className="text-sm text-muted">يُحمَّل…</p>;
  if (q.isError) return <Problem>{q.error instanceof ApiError ? q.error.message : 'تعذّر التحميل، حاول مرة أخرى.'}</Problem>;
  const d = q.data;
  const now = q.dataUpdatedAt;
  const problem = raffleProblemText(d.problem);
  // a daily raffle goes on or is stopped; it is never done
  const dailies = d.raffles.filter((f) => f.repeat === 'daily');
  const raffleOf = (r: RaffleRound) => d.raffles.find((f) => f.id === r.raffleId);
  const groups = [
    { key: 'waiting', title: 'تنتظر السحب', list: d.rounds.filter((r) => r.state === 'waiting') },
    { key: 'open', title: 'التسجيل مفتوح', list: d.rounds.filter((r) => r.state === 'open') },
    { key: 'soon', title: 'لم يبدأ تسجيلها', list: d.rounds.filter((r) => r.state === 'soon') },
    { key: 'closed', title: 'انتهت', list: d.rounds.filter((r) => r.state === 'drawn' || r.state === 'cancelled') },
  ];
  return (
    <div className="space-y-5">
      {problem && <p className="text-sm text-warn">{problem}</p>}
      {(d.alerts.waiting > 0 || d.alerts.skipped.length > 0) && (
        <section aria-label="ما ينتظرك في القرعة" role="alert" className="space-y-1 rounded-card border border-warn bg-warn/10 px-4 py-3 text-sm">
          {d.alerts.waiting > 0 && <p className="font-medium text-warn">{`${counted(d.alerts.waiting, ROUNDS)} أُغلق تسجيلها وتنتظر «اسحب الآن».`}</p>}
          {d.alerts.skipped.map((s) => (
            <p key={s.raffleId} className="text-warn">
              «{s.title}» لم تُفتح جولة {dayText(s.day)}: {SKIP[s.reason]}.
            </p>
          ))}
        </section>
      )}
      <p role="status" aria-label="الاستثناء الصامت" className="text-sm text-muted">
        {repeatText(d.settings.repeatDays)} تُعدَّل المدة من «طرق التوزيع».
      </p>
      {d.cap && <p role="status" aria-label="السقف اليومي" className="text-sm text-muted">{`السقف اليومي ${count(d.cap.limit)} كرتاً: بقي منه اليوم ${count(d.cap.room)}، بعد ما صُرف وما هو محجوز لقرعات تُغلق اليوم.`}</p>}

      <section aria-labelledby="raffle-new" className={`${CARD} space-y-3`}>
        <div className="flex flex-wrap items-center gap-3">
          <h2 id="raffle-new" className="font-medium">
            قرعة جديدة
          </h2>
          {!adding && (
            <button type="button" onClick={() => setAdding(true)} className={`ms-auto ${MAIN}`}>
              افتح قرعة
            </button>
          )}
        </div>
        {adding ? <RaffleSetup pools={pools} cap={d.cap} done={() => setAdding(false)} /> : <p className="text-sm text-muted">لمرة واحدة بتاريخ ووقت، أو يومية تتكرر بتوقيتها. الجائزة من فئة أو بكروت خاصة.</p>}
      </section>

      {dailies.length > 0 && (
        <section aria-label="القرعات اليومية" className="space-y-3">
          <h2 className="font-medium">القرعات اليومية ({count(dailies.length)})</h2>
          {dailies.map((f) => (
            <DailyCard key={f.id} raffle={f} pools={pools} now={now} />
          ))}
        </section>
      )}

      {groups.map((g) =>
        g.list.length === 0 ? null : (
          <section key={g.key} aria-label={g.title} className="space-y-3">
            <h2 className="font-medium">
              {g.title} ({count(g.list.length)})
            </h2>
            {g.list.map((r) => (
              <RoundCard key={`${r.id}-${r.state}`} round={r} raffle={raffleOf(r)} pools={pools} now={now} problem={d.problem} />
            ))}
          </section>
        ),
      )}
      {d.rounds.length === 0 && dailies.length === 0 && <p className="text-sm text-muted">لا قرعة بعد.</p>}
    </div>
  );
}
