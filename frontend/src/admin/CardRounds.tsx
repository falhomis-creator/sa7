// T129.5 — The owner's side of "توقّع المباراة واربح" (FR-1612; contract 6.11; decisions ق-11.17 to
// ق-11.22 and from ق-11.47). T131.3 (FR-1614; ق-11.85 to ق-11.95): two prizes a match (the exact
// score, who wins), each drawn by lottery or to the earliest, the owner's texts, one approval.
//
//   PredictCard     in "طرق التوزيع": the switch, how many matches are open or wait for a result,
//                   and the general text the subscribers read over the predictions
//   PredictionsTab  "التوقعات": open a coming match (one prize or both); the open matches (change a
//                   prize before the kickoff, or cancel it), those waiting for the result (the
//                   result, how many win each prize with it, then one "اعتمد النتيجة ووزّع الكروت"),
//                   the closed ones (the winners and their cards; a match's own cards left: into a
//                   pool or deleted). The match's own text at any time.
//   PredictSetup    the form that opens a match, here and from a row of "المباريات" (Matches.tsx)
//
// The cards of a prize come from a pool, held at once, or are pasted for it alone, one winner for
// each new card. A card's number shows in the winners' list only, as the winners' log shows it. How
// the cards are drawn is the owner's: the subscribers are never told (ق-11.99).
//
// T134 (FR-1616; ق-11.106 to ق-11.111): one path a subscriber a match, so each prize's preview and
// draw count its own predictions alone. The predictor's name: next to each prediction (a prize's
// list, opened on demand) and each winner, corrected or hidden by the owner (NameCell); asked on the
// exact score's path alone, so who wins shows no name column unless a prediction has one. The exact
// score's winners are named on the home page for cards.predict.winners_hours after the result (set
// in PredictCard), and per match after it: other hours, or hidden now (WinnersShown).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../lib/api';
import { whenText } from '../lib/cardTime';
import { count, counted, type CountForms } from '../lib/format';
import { cleanName, NAME_MAX, NAME_MIN, nameOk } from '../lib/predictorName';
import { adminApi } from './api';
import { CARD, CARDS, Code, CopyCode, DEVICE, INPUT, KEY, MAIN, Problem, ROUNDS_KEY, said, SOFT } from './cardsUi';

export type PredictKind = 'score' | 'outcome';
export type Outcome = 'home' | 'draw' | 'away';
export type DrawMode = 'lottery' | 'first';
export interface PredictAdmin {
  enabled: boolean;
  /** The general text over the predictions (cards.predict.note); null when empty. */
  note: string | null;
  problem: 'system_off' | 'off' | null;
  /** Matches, not rounds: a match with both prizes is one. */
  open: number;
  waiting: number;
  /** T134: the hours the exact score's winners are named on the home page, from the result (cards.predict.winners_hours). */
  winnersHours: number;
}
/** A prediction's name as the owner sees it (T134). */
export interface NameView {
  predictionId: number;
  /** What the subscriber wrote; null before names. */
  name: string | null;
  /** The owner's correction, shown instead. */
  shownName: string | null;
  /** Hidden from the home page. */
  hidden: boolean;
}
export interface PredictionAdmin extends NameView {
  pick: { home: number | null; away: number | null; outcome: Outcome };
  predictedAt: string;
  ip: string;
  device: string;
  late: boolean;
  won: boolean;
}
export interface UpcomingMatch {
  matchId: number;
  competition: string;
  home: string;
  away: string;
  kickoff: string;
  hidden: boolean;
  /** Its rounds opened, by kind (null: that prize is still to open). */
  rounds: { score: number | null; outcome: number | null };
}
export interface RoundAdmin {
  id: number;
  matchId: number | null;
  competition: string;
  home: string;
  away: string;
  kickoff: string;
  kind: PredictKind;
  draw: DrawMode;
  /** The match's text, the same on its rounds. */
  note: string | null;
  /** The match's round of the other kind, not cancelled. */
  pairId: number | null;
  pool: { id: number; name: string } | null;
  winners: number;
  /** The cards each winner takes, together (T132, ق-11.100). */
  perWinner: number;
  state: 'open' | 'waiting' | 'settled' | 'cancelled';
  predictions: number;
  cards: { held: number; given: number; leftover: number };
  sourceResult: { home: number; away: number } | null;
  result: { home: number; away: number } | null;
  closedAt: string | null;
  closedBy: string | null;
  cancelReason: 'owner' | 'postponed' | 'cancelled' | null;
  /** Each winner's cards, the first first (T132). */
  winnersList: (NameView & { codes: string[]; ip: string; device: string; pick: { home: number | null; away: number | null; outcome: Outcome }; predictedAt: string })[];
  /** The exact score's settled prize: its winners named on the home page until then (T134); null otherwise. */
  winnersUntil: string | null;
  createdAt: string;
  createdBy: string | null;
}
export interface RoundsList {
  rounds: RoundAdmin[];
  upcoming: UpcomingMatch[];
}
export interface PastedLook {
  lines: number;
  fresh: number;
  duplicates: { inFile: number; existing: number; samples: string[] };
  invalid: { count: number; samples: { line: number; text: string }[] };
}
/** What the setup form needs of a pool. */
export interface PoolChoice {
  id: number;
  name: string;
  available: number;
  archived: boolean;
}
export interface TierPreview {
  roundId: number;
  kind: PredictKind;
  draw: DrawMode;
  right: number;
  excluded: number;
  winners: number;
  /** T132: the cards each winner takes, and the cards that go (winners × perWinner). */
  perWinner: number;
  cards: number;
  late: number;
}

/** The pasted cards as the backend takes them (the whole body under nginx's 1 MB). */
const PASTE_MAX_BYTES = 1_000_000;
/** The owner's texts (the backend's limit, counted after trimming). */
export const PREDICT_NOTE_MAX = 300;
export const WINNERS: CountForms = { none: 'لا فائزين', one: 'فائز واحد', two: 'فائزان', few: 'فائزين', many: 'فائزاً', unit: 'فائز' };
const PREDICTIONS: CountForms = { none: 'لا توقعات', one: 'توقع واحد', two: 'توقعان', few: 'توقعات', many: 'توقعاً', unit: 'توقع' };
export const KIND: Record<PredictKind, string> = { score: 'النتيجة بالضبط', outcome: 'الفائز أو التعادل' };
/** The prize, as the owner reads it in a form: the bigger first. */
const PRIZE: Record<PredictKind, string> = { score: 'الجائزة الكبرى: النتيجة بالضبط', outcome: 'جائزة الفائز أو التعادل' };
export const DRAW: Record<DrawMode, string> = { lottery: 'بالقرعة', first: 'للأسبق' };
const DRAW_LONG: Record<DrawMode, string> = { lottery: 'القرعة بين التوقعات الصحيحة', first: 'الأسبقية: لأسبق التوقعات الصحيحة' };
const CANCELLED: Record<NonNullable<RoundAdmin['cancelReason']>, string> = { owner: 'ألغيتَ التوقع.', postponed: 'أُجّلت المباراة، فأُلغي التوقع وحده.', cancelled: 'أُلغيت المباراة، فأُلغي التوقع وحده.' };
const chars = (t: string): number => [...t.trim()].length;
/** «كل كرت جديد» / «كل كرتين جديدين» / «كل 3 كروت جديدة»: the pasted cards that make one winner. */
const newCards = (per: number): string => (per === 1 ? 'كل كرت جديد' : per === 2 ? 'كل كرتين جديدين' : `كل ${count(per)} كروت جديدة`);
/** The most cards one winner of a prize takes (the backend's limit, ق-11.100). */
export const PER_WINNER_MAX = 10;
/** Pasted cards and the cards each winner takes: the winners they make, or why not (ق-11.102), as the backend says it. */
export function pastedWinners(fresh: number, per: number): { winners: number } | { problem: string } {
  if (fresh % per === 0) return { winners: fresh / per };
  const below = fresh - (fresh % per);
  return { problem: `عدد الكروت الجديدة ${count(fresh)} لا ينقسم على ${count(per)} (الكروت لكل فائز): يلزم ${below > 0 ? `${count(below)} أو ${count(below + per)}` : count(per)}.` };
}

/** Why subscribers do not see the prediction (ق-11.48). */
export function predictProblemText(p: PredictAdmin): string | null {
  if (p.problem === 'system_off') return 'الزر العام موقوف: لا يرى المشتركون التوقع حتى تشغّله من أعلى الصفحة.';
  if (p.problem === 'off') return 'توقّع المباراة موقوف: لا يراه المشتركون ولو فُتحت له مباريات.';
  return null;
}

/** The overview's line. */
export function predictRule(p: PredictAdmin): string {
  if (!p.enabled) return 'توقّع المباراة: موقوف.';
  if (p.open + p.waiting === 0) return 'توقّع المباراة: لا مباراة مفتوحة للتوقع الآن.';
  return `توقّع المباراة: مفتوحة للتوقع ${count(p.open)}، وتنتظر النتيجة ${count(p.waiting)}.`;
}

/** «الهلال 2، النصر 1» or «فوز الهلال»: names with the numbers. */
export function pickWords(r: Pick<RoundAdmin, 'home' | 'away' | 'kind'>, p: { home: number | null; away: number | null; outcome: Outcome }): string {
  if (r.kind === 'score' && p.home !== null && p.away !== null) return `${r.home} ${p.home}، ${r.away} ${p.away}`;
  return p.outcome === 'draw' ? 'تعادل' : `فوز ${p.outcome === 'home' ? r.home : r.away}`;
}

export const whole = (v: string, min: number, max: number): number | null => (/^\d{1,6}$/.test(v.trim()) && Number(v) >= min && Number(v) <= max ? Number(v) : null);

/** A text of the owner's: a box, its count, and whether it is too long. */
export function NoteBox({ id, label, help, value, set }: { id: string; label: string; help: string; value: string; set: (v: string) => void }) {
  const wrong = chars(value) > PREDICT_NOTE_MAX;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted">
        {label}
      </label>
      <textarea id={id} rows={3} value={value} onChange={(e) => set(e.target.value)} aria-invalid={wrong} aria-describedby={`${id}-n`} className={`${INPUT} w-full`} />
      <span id={`${id}-n`} className={`text-xs ${wrong ? 'text-danger' : 'text-muted'}`}>
        {help} <span dir="ltr">{chars(value)}/{PREDICT_NOTE_MAX}</span>
      </span>
    </div>
  );
}

// ---------------------------------------------------------------- طرق التوزيع
/** The most hours the exact score's winners are named (the registry's limit). */
export const WINNERS_HOURS_MAX = 720;

/** «مدة عرض أسماء الفائزين بالساعات» (T134, ق-11.110): from the result; 0 names nobody. */
function WinnersHours({ hours }: { hours: number }) {
  const qc = useQueryClient();
  const [value, setValue] = useState(String(hours));
  const [ok, setOk] = useState(false);
  const id = useId();
  const n = whole(value, 0, WINNERS_HOURS_MAX);
  const save = useMutation({
    mutationFn: () => adminApi.put('/api/admin/settings', { changes: { 'cards.predict.winners_hours': n } }),
    onSuccess: () => {
      setOk(true);
      void qc.invalidateQueries({ queryKey: KEY });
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
        مدة عرض أسماء الفائزين بالساعات
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <input id={id} inputMode="numeric" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={n === null} className={`${INPUT} w-24`} />
        <button type="submit" disabled={n === null || n === hours || save.isPending} className={SOFT}>
          {save.isPending ? 'يُحفظ…' : 'احفظ المدة'}
        </button>
        {ok && (
          <span role="status" className="text-sm text-ok">
            حُفظت.
          </span>
        )}
      </div>
      <p className="text-xs text-muted">أسماء الفائزين بالنتيجة بالضبط في بطاقة «توقّع واربح» بالرئيسية، من اعتماد النتيجة. 0: لا تظهر. تُعدَّل لكل مباراة بعد اعتمادها، أو تُخفى فوراً.</p>
      {n === null && <Problem>{`المدة عدد صحيح من 0 إلى ${count(WINNERS_HOURS_MAX)} ساعة.`}</Problem>}
      {save.isError && <Problem>{said(save.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
    </form>
  );
}

export function PredictCard({ predict, go }: { predict: PredictAdmin; go: () => void }) {
  const qc = useQueryClient();
  const [note, setNote] = useState(predict.note ?? '');
  const [ok, setOk] = useState(false);
  const id = useId();
  const save = useMutation({
    mutationFn: (changes: Record<string, unknown>) => adminApi.put('/api/admin/settings', { changes }),
    onSettled: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  const saveNote = useMutation({
    mutationFn: () => adminApi.put('/api/admin/settings', { changes: { 'cards.predict.note': note } }),
    onSuccess: () => {
      setOk(true);
      void qc.invalidateQueries({ queryKey: KEY });
    },
  });
  const problem = predictProblemText(predict);
  // the server keeps a text trimmed: spaces around it are no change
  const changed = note.trim() !== (predict.note ?? '');
  return (
    <section aria-labelledby="predict-card" className={`${CARD} space-y-3`}>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <h2 id="predict-card" className="font-medium">
          توقّع المباراة واربح
        </h2>
        <button
          type="button"
          role="switch"
          aria-checked={predict.enabled}
          aria-label="تشغيل توقّع المباراة"
          disabled={save.isPending}
          onClick={() => save.mutate({ 'cards.predict.enabled': !predict.enabled })}
          className={`ms-auto ${predict.enabled ? SOFT : MAIN}`}
        >
          {predict.enabled ? 'إيقاف' : 'تشغيل'}
        </button>
      </div>
      <p className="text-sm text-muted">
        تفتح التوقع لمباراة بعينها: جائزة النتيجة بالضبط، أو جائزة الفائز أو التعادل، أو الاثنتين، ولكل جائزة كروتها وعدد فائزيها وطريقة توزيعها (القرعة أو الأسبقية؛ لا يراها المشترك). يتوقع المشتركون في بطاقة «توقّع واربح» في الرئيسية حتى الصافرة، كلٌّ في مسار واحد يختاره: النتيجة بالضبط أو الفائز أو التعادل، ويكتب اسمه. وبعد المباراة تعتمد النتيجة مرة واحدة فتُوزَّع كل جائزة على المصيبين في مسارها وحده، خارج السقف اليومي ومنع التكرار.
      </p>
      <p role="status" aria-label="حال توقّع المباراة" className="text-sm">
        مفتوحة للتوقع: {count(predict.open)} · تنتظر النتيجة: {count(predict.waiting)}
      </p>
      {problem && <p className="text-sm text-warn">{problem}</p>}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (changed && chars(note) <= PREDICT_NOTE_MAX && !saveNote.isPending) saveNote.mutate();
        }}
        onChange={() => setOk(false)}
        className="space-y-2"
      >
        <NoteBox id={id} label="النص العام فوق التوقعات" help="يظهر للمشتركين أعلى بطاقة «توقّع واربح» (ترحيب، شروط، تفاصيل الجوائز). فارغ: لا شيء." value={note} set={setNote} />
        <div className="flex flex-wrap items-center gap-2">
          <button type="submit" disabled={!changed || chars(note) > PREDICT_NOTE_MAX || saveNote.isPending} className={MAIN}>
            {saveNote.isPending ? 'يُحفظ…' : 'احفظ النص'}
          </button>
          {ok && (
            <span role="status" className="text-sm text-ok">
              حُفظ.
            </span>
          )}
        </div>
      </form>
      {(save.isError || saveNote.isError) && <Problem>{said(save.error ?? saveNote.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
      <WinnersHours hours={predict.winnersHours} />
      <button type="button" onClick={go} className={SOFT}>
        إلى التوقعات
      </button>
    </section>
  );
}

// ---------------------------------------------------------------- opening a match
export function LookLines({ look, per = 1 }: { look: PastedLook; per?: number }) {
  const made = pastedWinners(look.fresh, per);
  return (
    <ul className="space-y-0.5 text-sm" aria-label="فحص الكروت">
      <li>
        جديدة: {count(look.fresh)}
        {look.fresh > 0 && 'winners' in made && ` (${per > 1 ? `${counted(made.winners, WINNERS)}، ${counted(per, CARDS)} لكل فائز` : 'عدد الفائزين'})`}
      </li>
      {look.fresh > 0 && 'problem' in made && <li className="text-danger">{made.problem}</li>}
      {look.duplicates.inFile + look.duplicates.existing > 0 && (
        <li className="text-warn">
          مكررة: {count(look.duplicates.inFile + look.duplicates.existing)}
          {look.duplicates.samples.length > 0 && (
            <>
              {' '}
              (رُفع من قبل: <Code>{look.duplicates.samples.join('، ')}</Code>)
            </>
          )}
        </li>
      )}
      {look.invalid.count > 0 && (
        <li className="text-warn">
          غير صالحة: {count(look.invalid.count)} (أولها في السطر {count(look.invalid.samples[0]?.line ?? 0)})
        </li>
      )}
    </ul>
  );
}

/** One prize's choices in the setup form. */
function useTierChoice(kind: PredictKind, matchId: number, pools: PoolChoice[], startOn: boolean) {
  const usable = pools.filter((p) => !p.archived);
  const [on, setOn] = useState(startOn);
  const [source, setSource] = useState<'pool' | 'own'>('pool');
  const [pool, setPool] = useState<string>(usable[0] ? String(usable[0].id) : '');
  const [winners, setWinners] = useState(kind === 'score' ? '1' : '3');
  const [perWinner, setPerWinner] = useState('1');
  const [draw, setDraw] = useState<DrawMode>('lottery');
  const [text, setText] = useState('');
  const [look, setLook] = useState<PastedLook | null>(null);
  const n = whole(winners, 1, 10_000);
  const per = whole(perWinner, 1, PER_WINNER_MAX);
  // the pool holds winners × the cards each takes (ق-11.101)
  const need = n !== null && per !== null ? n * per : null;
  const chosen = usable.find((p) => String(p.id) === pool);
  const pasted = text.replace(/\r\n?/g, '\n');
  const tooBig = new TextEncoder().encode(JSON.stringify(pasted)).length > PASTE_MAX_BYTES;
  const body = (commit: boolean) => ({ matchId, kind, draw, perWinner: per ?? 1, ...(source === 'pool' ? { poolId: Number(pool), winners: n } : { cards: pasted }), commit });
  const check = useMutation({
    mutationFn: () => adminApi.post<{ look: PastedLook }>('/api/admin/cards/rounds', body(false)),
    onSuccess: (r) => setLook(r.look),
  });
  const short = source === 'pool' && chosen !== undefined && need !== null && need > chosen.available;
  const divides = look !== null && per !== null && 'winners' in pastedWinners(look.fresh, per);
  const ready = per !== null && (source === 'pool' ? chosen !== undefined && n !== null && !short : look !== null && look.fresh > 0 && divides && !tooBig);
  return { kind, usable, on, setOn, source, setSource, pool, setPool, winners, setWinners, n, perWinner, setPerWinner, per, need, chosen, draw, setDraw, text, setText, look, setLook, tooBig, body, check, short, ready };
}
type TierChoice = ReturnType<typeof useTierChoice>;

/** A prize's part of the setup form: on or off, its cards, its winners, how they are drawn. */
function TierFields({ t, matchId, opened }: { t: TierChoice; matchId: number; opened: boolean }) {
  const ids = { pool: useId(), winners: useId(), per: useId(), text: useId() };
  const name = `${t.kind}-${matchId}`;
  const perField = (
    <div className="flex flex-col gap-1">
      <label htmlFor={ids.per} className="text-xs text-muted">
        عدد الكروت لكل فائز
      </label>
      <input id={ids.per} inputMode="numeric" value={t.perWinner} onChange={(e) => t.setPerWinner(e.target.value)} aria-invalid={t.per === null} className={`${INPUT} w-24 max-w-full`} />
    </div>
  );
  if (opened)
    return (
      <fieldset className="space-y-1 rounded-lg border border-line p-3">
        <legend className="px-1 text-sm font-medium">{PRIZE[t.kind]}</legend>
        <p className="text-sm text-muted">مفتوحة لهذه المباراة من قبل.</p>
      </fieldset>
    );
  return (
    <fieldset className="space-y-3 rounded-lg border border-line p-3">
      <legend className="px-1 text-sm font-medium">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={t.on} onChange={(e) => t.setOn(e.target.checked)} />
          {PRIZE[t.kind]}
        </label>
      </legend>
      {t.on && (
        <>
          <div className="flex flex-wrap gap-3 text-sm" role="radiogroup" aria-label={`طريقة توزيع ${KIND[t.kind]}`}>
            {(['lottery', 'first'] as const).map((d) => (
              <label key={d} className="flex items-center gap-1.5">
                <input type="radio" name={`draw-${name}`} checked={t.draw === d} onChange={() => t.setDraw(d)} />
                {DRAW_LONG[d]}
              </label>
            ))}
          </div>
          <div className="flex flex-wrap gap-3 text-sm" role="radiogroup" aria-label={`كروت ${KIND[t.kind]}`}>
            <label className="flex items-center gap-1.5">
              <input type="radio" name={`source-${name}`} checked={t.source === 'pool'} onChange={() => t.setSource('pool')} />
              من فئة (تُحجز الآن)
            </label>
            <label className="flex items-center gap-1.5">
              <input type="radio" name={`source-${name}`} checked={t.source === 'own'} onChange={() => t.setSource('own')} />
              كروت خاصة لهذه المباراة
            </label>
          </div>
          {t.source === 'pool' ? (
            <div className="flex flex-wrap items-end gap-3">
              <div className="flex min-w-0 max-w-full flex-col gap-1">
                <label htmlFor={ids.pool} className="text-xs text-muted">
                  الفئة
                </label>
                <select id={ids.pool} value={t.pool} onChange={(e) => t.setPool(e.target.value)} className={`${INPUT} max-w-full`}>
                  {t.usable.length === 0 && <option value="">لا فئة: أنشئ فئة أولاً</option>}
                  {t.usable.map((p) => (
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
                <input id={ids.winners} inputMode="numeric" value={t.winners} onChange={(e) => t.setWinners(e.target.value)} aria-invalid={t.n === null} className={`${INPUT} w-24 max-w-full`} />
              </div>
              {perField}
              {t.need !== null && t.per !== null && t.per > 1 && <p className="pb-2 text-xs text-muted">يُحجز {counted(t.need, CARDS)}.</p>}
            </div>
          ) : (
            <div className="space-y-2">
              {perField}
              <label htmlFor={ids.text} className="text-xs text-muted">
                الصق الكروت، كرت في كل سطر. {newCards(t.per ?? 1)} لفائز، ولا تدخل رصيد أي فئة.
              </label>
              <textarea
                id={ids.text}
                dir="ltr"
                rows={4}
                value={t.text}
                onChange={(e) => {
                  t.setText(e.target.value);
                  t.setLook(null);
                }}
                className={`${INPUT} block w-full font-mono`}
              />
              {t.look && <LookLines look={t.look} per={t.per ?? 1} />}
              <button type="button" onClick={() => t.check.mutate()} disabled={t.check.isPending || !t.text.trim() || t.tooBig} className={SOFT}>
                {t.check.isPending ? 'يُفحص…' : 'افحص الكروت'}
              </button>
            </div>
          )}
          {t.n === null && t.source === 'pool' && <Problem>عدد الفائزين صحيح من 1 إلى 10,000.</Problem>}
          {t.per === null && <Problem>عدد الكروت لكل فائز صحيح من 1 إلى {count(PER_WINNER_MAX)}.</Problem>}
          {t.short && t.chosen && <Problem>{`في «${t.chosen.name}» ${count(t.chosen.available)} كرت متاح فقط، والمطلوب ${count(t.need ?? 0)}.`}</Problem>}
          {t.tooBig && t.source === 'own' && <Problem>الكروت أكثر مما يُلصق مرة واحدة: الصقها على دفعتين، الثانية بعد فتح التوقع.</Problem>}
          {t.check.error && <Problem>{said(t.check.error, 'تعذّر الفحص، حاول مرة أخرى.')}</Problem>}
        </>
      )}
    </fieldset>
  );
}

/**
 * Opens a coming match for predictions: the exact score's prize, who wins, or both (ق-11.89), each
 * drawn by lottery unless the owner says otherwise (ق-11.85). A prize already opened shows as such;
 * the other can be added before the kickoff. `now`: when the list was read, for «اليوم» and «غداً».
 */
export function PredictSetup({ match, pools, now, done }: { match: UpcomingMatch; pools: PoolChoice[]; now: number; done: () => void }) {
  const qc = useQueryClient();
  const open = match.rounds;
  // the score's prize on; who wins on too when it is the one left to add
  const score = useTierChoice('score', match.matchId, pools, true);
  const outcome = useTierChoice('outcome', match.matchId, pools, open.score !== null);
  const [noteText, setNoteText] = useState('');
  const noteId = useId();
  const wanted = [score, outcome].filter((t) => t.on && open[t.kind] === null);
  const submit = useMutation({
    // the score's prize first: who wins opened next to it takes its predictions (none yet here)
    mutationFn: async () => {
      let id: number | null = open.score ?? open.outcome;
      for (const t of wanted) {
        const r = await adminApi.post<{ round: RoundAdmin }>('/api/admin/cards/rounds', t.body(true));
        id = r.round.id;
      }
      if (noteText.trim() && id !== null) await adminApi.put('/api/admin/cards/rounds/' + id, { note: noteText });
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: KEY }),
    onSuccess: done,
  });
  const ready = wanted.length > 0 && wanted.every((t) => t.ready) && chars(noteText) <= PREDICT_NOTE_MAX;
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (ready && !submit.isPending) submit.mutate();
  };

  return (
    <form onSubmit={onSubmit} aria-label={`فتح التوقع: ${match.home} ضد ${match.away}`} className="space-y-3">
      <p className="text-sm">
        <span className="font-medium">
          {match.home} ضد {match.away}
        </span>{' '}
        <span className="text-muted">
          · {match.competition} · {whenText(match.kickoff, now)}
        </span>
      </p>
      <TierFields t={score} matchId={match.matchId} opened={open.score !== null} />
      <TierFields t={outcome} matchId={match.matchId} opened={open.outcome !== null} />
      {open.score === null && open.outcome === null && (
        <NoteBox id={noteId} label="نص هذه المباراة (اختياري)" help="يظهر للمشتركين مع المباراة، مثل تفاصيل الجوائز. تعدّله لاحقاً في أي وقت." value={noteText} set={setNoteText} />
      )}
      {wanted.length === 0 && <p className="text-sm text-muted">اختر جائزة واحدة على الأقل.</p>}
      {submit.error && <Problem>{said(submit.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={!ready || submit.isPending} className={MAIN}>
          {submit.isPending ? 'يُفعَّل…' : 'فعّل التوقع'}
        </button>
        <button type="button" onClick={done} className={SOFT}>
          إلغاء
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- one prize of a match
function ChangeOpen({ round }: { round: RoundAdmin }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState(round.kind);
  const [draw, setDraw] = useState(round.draw);
  const [winners, setWinners] = useState(String(round.winners));
  const [perWinner, setPerWinner] = useState(String(round.perWinner));
  const [text, setText] = useState('');
  const [look, setLook] = useState<PastedLook | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const ids = { kind: useId(), draw: useId(), winners: useId(), per: useId(), text: useId() };
  const n = whole(winners, 1, 10_000);
  const per = whole(perWinner, 1, PER_WINNER_MAX);
  // a match's own cards stay as they are: the cards each takes divide them (ق-11.102)
  const own = round.pool === null ? round.cards.held : 0;
  const ownWinners = round.pool === null && per !== null ? pastedWinners(own, per) : null;
  const refresh = () => void qc.invalidateQueries({ queryKey: KEY });
  const change = useMutation({
    mutationFn: () =>
      adminApi.put('/api/admin/cards/rounds/' + round.id, {
        ...(kind !== round.kind ? { kind } : {}),
        ...(draw !== round.draw ? { draw } : {}),
        // the winners' box is a pool's only: a match's own cards make their winners
        ...(n !== null && n !== round.winners ? { winners: n } : {}),
        ...(per !== null && per !== round.perWinner ? { perWinner: per } : {}),
      }),
    onSuccess: refresh,
  });
  const pasted = text.replace(/\r\n?/g, '\n');
  const check = useMutation({ mutationFn: () => adminApi.post<{ look: PastedLook }>(`/api/admin/cards/rounds/${round.id}/cards`, { cards: pasted, commit: false }), onSuccess: (r) => setLook(r.look) });
  const add = useMutation({
    mutationFn: () => adminApi.post(`/api/admin/cards/rounds/${round.id}/cards`, { cards: pasted, commit: true }),
    onSuccess: () => {
      setText('');
      setLook(null);
      refresh();
    },
  });
  const cancel = useMutation({ mutationFn: () => adminApi.post(`/api/admin/cards/rounds/${round.id}/cancel`), onSuccess: refresh });
  const predicted = round.predictions > 0;
  const changed = kind !== round.kind || draw !== round.draw || (round.pool !== null && n !== null && n !== round.winners) || (per !== null && per !== round.perWinner);
  const blocked = n === null || per === null || (ownWinners !== null && 'problem' in ownWinners);
  const error = change.error ?? check.error ?? add.error ?? cancel.error;

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        {/* a match with both prizes keeps its two kinds */}
        {round.pairId === null && (
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.kind} className="text-xs text-muted">
              نوع التوقع
            </label>
            <select id={ids.kind} value={kind} onChange={(e) => setKind(e.target.value as PredictKind)} disabled={predicted} className={INPUT}>
              {(['score', 'outcome'] as const).map((k) => (
                <option key={k} value={k}>
                  {KIND[k]}
                </option>
              ))}
            </select>
          </div>
        )}
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.draw} className="text-xs text-muted">
            طريقة التوزيع
          </label>
          <select id={ids.draw} value={draw} onChange={(e) => setDraw(e.target.value as DrawMode)} disabled={predicted} className={INPUT}>
            {(['lottery', 'first'] as const).map((d) => (
              <option key={d} value={d}>
                {DRAW_LONG[d]}
              </option>
            ))}
          </select>
        </div>
        {round.pool && (
          <div className="flex flex-col gap-1">
            <label htmlFor={ids.winners} className="text-xs text-muted">
              عدد الفائزين
            </label>
            <input id={ids.winners} inputMode="numeric" value={winners} onChange={(e) => setWinners(e.target.value)} aria-invalid={n === null} className={`${INPUT} w-24`} />
          </div>
        )}
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.per} className="text-xs text-muted">
            عدد الكروت لكل فائز
          </label>
          <input id={ids.per} inputMode="numeric" value={perWinner} onChange={(e) => setPerWinner(e.target.value)} aria-invalid={per === null} className={`${INPUT} w-24`} />
        </div>
        <button type="button" disabled={!changed || change.isPending || blocked} onClick={() => change.mutate()} className={MAIN}>
          {change.isPending ? 'يُحفظ…' : 'احفظ'}
        </button>
      </div>
      {predicted && <p className="text-xs text-muted">لا يتغيّر النوع ولا طريقة التوزيع بعد أول توقع.</p>}
      {round.pool && n === null && <Problem>عدد الفائزين صحيح من 1 إلى 10,000.</Problem>}
      {per === null && <Problem>عدد الكروت لكل فائز صحيح من 1 إلى {count(PER_WINNER_MAX)}.</Problem>}
      {round.pool && n !== null && per !== null && (n !== round.winners || per !== round.perWinner) && <p className="text-xs text-muted">تُحجز لها {counted(n * per, CARDS)} من «{round.pool.name}».</p>}
      {ownWinners !== null && per !== round.perWinner && ('problem' in ownWinners ? <Problem>{`كروت هذه المباراة ${count(own)}، ولا تنقسم على ${count(per ?? 1)} (الكروت لكل فائز): اختر عدداً يقسمها، أو ألصق كروتاً تكمّلها.`}</Problem> : <p className="text-xs text-muted">كروتها {count(own)}: {counted(ownWinners.winners, WINNERS)}.</p>)}
      {!round.pool && (
        <div className="space-y-2">
          <label htmlFor={ids.text} className="text-xs text-muted">
            {`كروت خاصة أخرى لهذه الجائزة (${newCards(round.perWinner)} فائز آخر)`}
          </label>
          <textarea
            id={ids.text}
            dir="ltr"
            rows={3}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setLook(null);
            }}
            className={`${INPUT} block w-full font-mono`}
          />
          {look && <LookLines look={look} per={round.perWinner} />}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => check.mutate()} disabled={check.isPending || !text.trim()} className={SOFT}>
              افحص الكروت
            </button>
            <button type="button" onClick={() => add.mutate()} disabled={add.isPending || !look || look.fresh === 0 || look.fresh % round.perWinner !== 0} className={SOFT}>
              أضفها
            </button>
          </div>
        </div>
      )}
      {cancelling ? (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="تأكيد إلغاء الجائزة">
          <span className="text-sm">{round.pool ? 'تُلغى هذه الجائزة وتعود كروتها المحجوزة إلى فئتها.' : 'تُلغى هذه الجائزة، وتبقى كروتها لتنقلها إلى فئة أو تحذفها.'}</span>
          <button type="button" onClick={() => cancel.mutate()} disabled={cancel.isPending} className={MAIN}>
            ألغِ الجائزة
          </button>
          <button type="button" onClick={() => setCancelling(false)} className={SOFT}>
            تراجع
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => setCancelling(true)} className={SOFT}>
          ألغِ هذه الجائزة
        </button>
      )}
      {error && <Problem>{said(error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
    </div>
  );
}

/** «النتيجة بالضبط: أصاب 4 توقعات، ويفوز 2 من 2.» for each prize of the match (ق-11.92). */
function previewLine(t: TierPreview, r: RoundAdmin | undefined): string {
  const places = r?.winners ?? t.winners;
  // T132: the cards held for it and those that go (winners × the cards each takes)
  const held = places * t.perWinner;
  let line = `${KIND[t.kind]} (${DRAW[t.draw]}): أصاب ${counted(t.right, PREDICTIONS)}`;
  if (t.excluded > 0) line += `، يخرج منها ${count(t.excluded)} لأن أصحابها أخذوا جائزة النتيجة`;
  line += `، ويفوز ${count(t.winners)} من ${count(places)}`;
  line += t.perWinner > 1 ? `، لكل فائز ${counted(t.perWinner, CARDS)} (${counted(t.cards, CARDS)}).` : '.';
  if (r && t.cards < held) line += r.pool ? ` يعود ${count(held - t.cards)} إلى «${r.pool.name}».` : ` ويبقى ${count(held - t.cards)} من كروتها لتنقلها أو تحذفها.`;
  if (t.late > 0) line += ` ولا يُحسب ما أُرسل بعد الصافرة: ${count(t.late)}.`;
  return line;
}

/** The result of a match, once for its prizes (ق-11.92). */
function Settle({ rounds }: { rounds: RoundAdmin[] }) {
  const qc = useQueryClient();
  const first = rounds[0] as RoundAdmin;
  const src = rounds.find((r) => r.sourceResult)?.sourceResult ?? null;
  const [home, setHome] = useState(src ? String(src.home) : '');
  const [away, setAway] = useState(src ? String(src.away) : '');
  const ids = { home: useId(), away: useId() };
  const h = whole(home, 0, 99);
  const a = whole(away, 0, 99);
  const preview = useQuery({
    queryKey: [...ROUNDS_KEY, 'preview', first.id, h, a],
    queryFn: () => adminApi.post<{ tiers: TierPreview[] }>(`/api/admin/cards/rounds/${first.id}/preview`, { home: h, away: a }),
    enabled: h !== null && a !== null,
    staleTime: 0,
  });
  const settle = useMutation({
    mutationFn: () => adminApi.post<{ rounds: { given: number; returned: number; leftover: number }[] }>(`/api/admin/cards/rounds/${first.id}/settle`, { home: h, away: a }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  const p = preview.data;
  const error = settle.error ?? preview.error;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (p && !settle.isPending) settle.mutate();
      }}
      aria-label={`نتيجة ${first.home} ضد ${first.away}`}
      className="space-y-3 border-t border-line pt-3"
    >
      <p className="text-sm text-muted">
        {src ? 'النتيجة كما جاءت من المصدر: راجعها ثم اعتمدها.' : 'اكتب النتيجة النهائية.'} بعد الاعتماد لا تتغيّر.{rounds.length > 1 && ' تُوزَّع الجائزتان معاً: النتيجة بالضبط أولاً، ثم الفائز على من لم يأخذ كرتها.'}
      </p>
      <div className="flex flex-wrap items-end gap-3">
        {(
          [
            [ids.home, first.home, home, setHome],
            [ids.away, first.away, away, setAway],
          ] as const
        ).map(([id, team, v, set]) => (
          <div key={id} className="flex flex-col gap-1">
            <label htmlFor={id} className="text-xs text-muted">
              أهداف {team}
            </label>
            <input id={id} inputMode="numeric" value={v} onChange={(e) => set(e.target.value)} aria-invalid={v !== '' && whole(v, 0, 99) === null} className={`${INPUT} w-20`} />
          </div>
        ))}
      </div>
      {p && (
        <ul role="status" aria-label="من يفوز بهذه النتيجة" className="space-y-1 text-sm">
          {p.tiers.map((t) => (
            <li key={t.roundId}>{previewLine(t, rounds.find((r) => r.id === t.roundId))}</li>
          ))}
        </ul>
      )}
      <button type="submit" disabled={!p || settle.isPending} className={MAIN}>
        {settle.isPending ? 'يُوزَّع…' : 'اعتمد النتيجة ووزّع الكروت'}
      </button>
      {error && <Problem>{said(error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
    </form>
  );
}

/** Cancels a prize waiting for its result (before the cards are given). */
function CancelWaiting({ round }: { round: RoundAdmin }) {
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const cancel = useMutation({ mutationFn: () => adminApi.post(`/api/admin/cards/rounds/${round.id}/cancel`), onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }) });
  return (
    <div className="flex flex-wrap items-center gap-2">
      {asking ? (
        <>
          <button type="button" onClick={() => cancel.mutate()} disabled={cancel.isPending} className={SOFT}>
            تأكيد إلغاء الجائزة
          </button>
          <button type="button" onClick={() => setAsking(false)} className={SOFT}>
            تراجع
          </button>
        </>
      ) : (
        <button type="button" onClick={() => setAsking(true)} className={SOFT}>
          ألغِ هذه الجائزة
        </button>
      )}
      {cancel.isError && <Problem>{said(cancel.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
    </div>
  );
}

/** The match's own text, at any time (ق-11.93): on all its prizes. */
function MatchNote({ round }: { round: RoundAdmin }) {
  const qc = useQueryClient();
  const [text, setText] = useState(round.note ?? '');
  const [ok, setOk] = useState(false);
  const id = useId();
  const save = useMutation({
    mutationFn: () => adminApi.put('/api/admin/cards/rounds/' + round.id, { note: text }),
    onSuccess: () => {
      setOk(true);
      void qc.invalidateQueries({ queryKey: KEY });
    },
  });
  const changed = text.trim() !== (round.note ?? '');
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (changed && chars(text) <= PREDICT_NOTE_MAX && !save.isPending) save.mutate();
      }}
      onChange={() => setOk(false)}
      className="space-y-2"
    >
      <NoteBox id={id} label="نص هذه المباراة" help="يظهر للمشتركين مع المباراة. فارغ: لا شيء." value={text} set={setText} />
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={!changed || chars(text) > PREDICT_NOTE_MAX || save.isPending} className={SOFT}>
          {save.isPending ? 'يُحفظ…' : 'احفظ النص'}
        </button>
        {ok && (
          <span role="status" className="text-sm text-ok">
            حُفظ.
          </span>
        )}
      </div>
      {save.isError && <Problem>{said(save.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
    </form>
  );
}

const predictionsKey = (roundId: number) => [...ROUNDS_KEY, roundId, 'predictions'] as const;

/** A name as the owner sees it (T134, ق-11.109): what was written, the correction shown instead, hidden or not; corrected or hidden here. */
export function NameCell({ v }: { v: NameView }) {
  return <NameEditor v={v} url={`/api/admin/cards/predictions/${v.predictionId}`} refresh={ROUNDS_KEY} />;
}

/** The same for any name the owner may correct or hide (T141.2: a raffle's entry too): `url` takes { shownName?, hidden? }. */
export function NameEditor({ v, url, refresh }: { v: Pick<NameView, 'name' | 'shownName' | 'hidden'>; url: string; refresh: readonly unknown[] }) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(v.shownName ?? v.name ?? '');
  const id = useId();
  const change = useMutation({
    mutationFn: (body: { shownName?: string | null; hidden?: boolean }) => adminApi.put(url, body),
    onSuccess: () => {
      setEditing(false);
      void qc.invalidateQueries({ queryKey: refresh });
    },
  });
  const fixed = cleanName(text);
  const okText = nameOk(text);
  return (
    <div className="space-y-1">
      <p className="flex flex-wrap items-center gap-x-2">
        {v.name === null ? <span className="text-muted">بلا اسم</span> : <bdi className={v.shownName !== null ? 'text-muted line-through' : 'font-medium'}>{v.name}</bdi>}
        {v.shownName !== null && (
          <span>
            ← <bdi className="font-medium">{v.shownName}</bdi>
          </span>
        )}
        {v.hidden && <span className="rounded-full bg-warn/15 px-2 text-xs text-warn">مخفي من الرئيسية</span>}
      </p>
      {editing ? (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (okText && !change.isPending) change.mutate({ shownName: fixed === v.name ? null : fixed });
          }}
          className="flex flex-wrap items-center gap-1"
        >
          <label htmlFor={id} className="sr-only">
            الاسم المعروض
          </label>
          <input id={id} value={text} onChange={(e) => setText(e.target.value)} aria-invalid={!okText} className={`${INPUT} w-40 max-w-full`} />
          <button type="submit" disabled={!okText || change.isPending} className={SOFT}>
            احفظ الاسم
          </button>
          <button type="button" onClick={() => setEditing(false)} className="text-xs text-muted underline">
            إلغاء
          </button>
        </form>
      ) : (
        <div className="flex flex-wrap gap-x-3 text-xs">
          <button type="button" onClick={() => setEditing(true)} className="text-accent underline">
            عدّل الاسم
          </button>
          {v.shownName !== null && (
            <button type="button" disabled={change.isPending} onClick={() => change.mutate({ shownName: null })} className="text-accent underline">
              الاسم الأصلي
            </button>
          )}
          <button type="button" disabled={change.isPending} onClick={() => change.mutate({ hidden: !v.hidden })} className="text-accent underline">
            {v.hidden ? 'أظهر الاسم' : 'أخفِ الاسم'}
          </button>
        </div>
      )}
      {editing && !okText && <p className="text-xs text-danger">{`الاسم من ${NAME_MIN} إلى ${NAME_MAX} حرفاً.`}</p>}
      {change.isError && <Problem>{said(change.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
    </div>
  );
}

/** A prize's predictions with their names (T134): asked when opened. */
function PredictionsList({ round: r, now }: { round: RoundAdmin; now: number }) {
  const [open, setOpen] = useState(false);
  const q = useQuery({
    queryKey: predictionsKey(r.id),
    queryFn: () => adminApi.get<{ items: PredictionAdmin[]; total: number }>(`/api/admin/cards/rounds/${r.id}/predictions`),
    enabled: open && r.predictions > 0,
    staleTime: 0,
  });
  if (r.predictions === 0) return null;
  // the name is the exact score's (who wins asks none): its column there, or where a prediction has one
  const named = r.kind === 'score' || (q.data?.items.some((p) => p.name !== null || p.shownName !== null) ?? false);
  return (
    <details onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)} className="text-sm">
      <summary className="cursor-pointer text-accent">
        {r.kind === 'score' ? 'التوقعات وأسماء أصحابها' : 'التوقعات'} ({count(r.predictions)})
      </summary>
      {q.isPending && open && <p className="py-2 text-muted">يُحمَّل…</p>}
      {q.isError && <Problem>{said(q.error, 'تعذّر التحميل، حاول مرة أخرى.')}</Problem>}
      {q.data && (
        <div className="relative mt-2 overflow-x-auto">
          <table className="w-full min-w-[34rem] text-sm">
            <caption className="sr-only">توقعات {KIND[r.kind]}</caption>
            <thead className="text-xs text-muted">
              <tr>
                {named && <th className="py-1 text-start font-normal">الاسم</th>}
                <th className="py-1 text-start font-normal">التوقع</th>
                <th className="py-1 text-start font-normal">وقته</th>
                <th className="py-1 text-start font-normal">العنوان والجهاز</th>
              </tr>
            </thead>
            <tbody>
              {q.data.items.map((p) => (
                <tr key={p.predictionId} className="border-t border-line align-top">
                  {named && (
                    <td className="py-1.5">
                      <NameCell key={`${p.name}-${p.shownName}-${p.hidden}`} v={p} />
                    </td>
                  )}
                  <td className="py-1.5">
                    {pickWords(r, p.pick)}
                    {p.won && <span className="ms-1 text-ok">· فاز</span>}
                    {p.late && <span className="ms-1 text-warn">· بعد الصافرة</span>}
                  </td>
                  <td className="py-1.5">{whenText(p.predictedAt, now)}</td>
                  <td className="py-1.5">
                    <span dir="ltr">{p.ip}</span> · {DEVICE[p.device] ?? p.device}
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

/** The exact score's winners on the home page after the result (T134, ق-11.110): until when; other hours from the result; hidden now. */
function WinnersShown({ round: r, now }: { round: RoundAdmin; now: number }) {
  const qc = useQueryClient();
  const until = r.winnersUntil === null ? null : Date.parse(r.winnersUntil);
  const from = r.closedAt === null ? null : Date.parse(r.closedAt);
  const [value, setValue] = useState(until !== null && from !== null ? String(Math.max(0, Math.round((until - from) / 3_600_000))) : '24');
  const id = useId();
  const n = whole(value, 0, WINNERS_HOURS_MAX);
  const change = useMutation({
    mutationFn: (body: { winnersHours: number } | { hideWinners: true }) => adminApi.put(`/api/admin/cards/rounds/${r.id}`, body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ROUNDS_KEY }),
  });
  if (until === null || r.winnersList.length === 0) return null;
  const shown = until > now;
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <p role="status" aria-label="أسماء الفائزين في الرئيسية" className="text-sm">
        {shown ? `أسماء الفائزين ظاهرة في الرئيسية حتى ${whenText(r.winnersUntil as string, now)}.` : 'أسماء الفائزين لا تظهر في الرئيسية.'}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex flex-col gap-1">
          <label htmlFor={id} className="text-xs text-muted">
            تظهر كم ساعة من اعتماد النتيجة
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

function Winners({ round: r, now }: { round: RoundAdmin; now: number }) {
  if (r.winnersList.length === 0) return <p className="text-sm text-muted">لم يفز أحد بهذه الجائزة.</p>;
  const named = r.kind === 'score' || r.winnersList.some((w) => w.name !== null || w.shownName !== null);
  return (
    <div className="relative overflow-x-auto">
      <table className="w-full min-w-[38rem] text-sm">
        <caption className="sr-only">الفائزون بكروت {KIND[r.kind]}</caption>
        <thead className="text-xs text-muted">
          <tr>
            {named && <th className="py-1 text-start font-normal">الاسم</th>}
            <th className="py-1 text-start font-normal">{r.perWinner > 1 ? 'الكروت' : 'الكرت'}</th>
            <th className="py-1 text-start font-normal">التوقع</th>
            <th className="py-1 text-start font-normal">العنوان والجهاز</th>
            <th className="py-1 text-start font-normal">وقته</th>
          </tr>
        </thead>
        <tbody>
          {r.winnersList.map((w) => (
            <tr key={w.codes[0]} className="border-t border-line align-top">
              {named && (
                <td className="py-1.5">
                  <NameCell key={`${w.name}-${w.shownName}-${w.hidden}`} v={w} />
                </td>
              )}
              <td className="py-1.5">
                {/* every card of the winner, the first first (T132) */}
                <ul className="space-y-1">
                  {w.codes.map((code) => (
                    <li key={code} className="flex items-center gap-2">
                      <Code>{code}</Code>
                      <CopyCode code={code} />
                    </li>
                  ))}
                </ul>
              </td>
              <td className="py-1.5">{pickWords(r, w.pick)}</td>
              <td className="py-1.5">
                <span dir="ltr">{w.ip}</span> · {DEVICE[w.device] ?? w.device}
              </td>
              <td className="py-1.5">{whenText(w.predictedAt, now)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One prize: what it is, then what can be done with it in its state. */
function TierBlock({ round: r, pools, now }: { round: RoundAdmin; pools: PoolChoice[]; now: number }) {
  return (
    <section aria-label={KIND[r.kind]} className="space-y-2 rounded-lg border border-line p-3">
      <p className="text-sm">
        <span className="font-medium">{r.kind === 'score' ? '🏆' : '⚽'} {KIND[r.kind]}</span>
        <span className="text-muted">
          {' '}
          · {counted(r.winners * r.perWinner, CARDS)}
          {r.perWinner > 1 && ` (${counted(r.winners, WINNERS)}، ${counted(r.perWinner, CARDS)} لكل فائز)`} {r.pool ? `من «${r.pool.name}»` : 'خاصة بالمباراة'} · {DRAW[r.draw]} · {counted(r.predictions, PREDICTIONS)}
          {r.state === 'settled' && ` · صُرف ${count(r.cards.given)}`}
        </span>
      </p>
      {r.state === 'open' && <ChangeOpen round={r} />}
      {r.state === 'waiting' && <CancelWaiting round={r} />}
      {r.state === 'settled' && <Winners round={r} now={now} />}
      {/* the exact score's prize alone has a time (winnersUntil) */}
      {r.state === 'settled' && <WinnersShown key={r.winnersUntil} round={r} now={now} />}
      <PredictionsList round={r} now={now} />
      {r.state === 'cancelled' && r.cancelReason && <p className="text-sm text-muted">{CANCELLED[r.cancelReason]}</p>}
      {(r.state === 'settled' || r.state === 'cancelled') && <Leftover round={r} pools={pools} />}
    </section>
  );
}

function Leftover({ round, pools }: { round: RoundAdmin; pools: PoolChoice[] }) {
  const qc = useQueryClient();
  const usable = pools.filter((p) => !p.archived);
  const [pool, setPool] = useState(usable[0] ? String(usable[0].id) : '');
  const id = useId();
  const act = useMutation({
    mutationFn: (body: { action: 'move'; poolId: number } | { action: 'delete' }) => adminApi.post(`/api/admin/cards/rounds/${round.id}/leftover`, body),
    onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  if (round.cards.leftover === 0) return null;
  return (
    <div className="space-y-2 border-t border-line pt-3">
      <p className="text-sm">بقي {counted(round.cards.leftover, CARDS)} من كروت هذه المباراة بلا فائز.</p>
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

/** A match: its prizes in one card (the score's first), its text, and its one result. */
function MatchCard({ rounds, pools, now }: { rounds: RoundAdmin[]; pools: PoolChoice[]; now: number }) {
  const r = rounds[0] as RoundAdmin;
  return (
    <article aria-label={`${r.home} ضد ${r.away}`} className={`${CARD} space-y-3`}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="font-medium">
          {r.home} ضد {r.away}
        </h3>
        <span className="text-xs text-muted">
          {r.competition} · {whenText(r.kickoff, now)}
        </span>
      </div>
      {r.state === 'settled' && r.result && (
        <p className="text-sm">
          النتيجة المعتمدة: {r.home} {count(r.result.home)}، {r.away} {count(r.result.away)}.
        </p>
      )}
      {rounds.map((x) => (
        <TierBlock key={`${x.id}-${x.state}-${x.draw}`} round={x} pools={pools} now={now} />
      ))}
      {r.state === 'waiting' && <Settle rounds={rounds} />}
      {r.state !== 'cancelled' && <MatchNote round={r} />}
    </article>
  );
}

/** The rounds by match: a round with its pair when they are in the same state (both prizes of a match), the score's first. */
export function byMatch(rounds: RoundAdmin[]): RoundAdmin[][] {
  const out: RoundAdmin[][] = [];
  const taken = new Set<number>();
  for (const r of rounds) {
    if (taken.has(r.id)) continue;
    const pair = r.pairId === null ? undefined : rounds.find((x) => x.id === r.pairId && x.state === r.state);
    const group = pair ? [r, pair].sort((a, b) => (a.kind === b.kind ? a.id - b.id : a.kind === 'score' ? -1 : 1)) : [r];
    for (const x of group) taken.add(x.id);
    out.push(group);
  }
  return out;
}

// ---------------------------------------------------------------- التوقعات
export function PredictionsTab({ pools, predict }: { pools: PoolChoice[]; predict: PredictAdmin }) {
  const q = useQuery({ queryKey: ROUNDS_KEY, queryFn: () => adminApi.get<RoundsList>('/api/admin/cards/rounds'), staleTime: 0, refetchInterval: 30_000 });
  const [chosen, setChosen] = useState('');
  const id = useId();
  if (q.isPending) return <p className="text-sm text-muted">يُحمَّل…</p>;
  if (q.isError) return <Problem>{q.error instanceof ApiError ? q.error.message : 'تعذّر التحميل، حاول مرة أخرى.'}</Problem>;
  const now = q.dataUpdatedAt;
  // a coming match with a prize still to open
  const free = q.data.upcoming.filter((m) => m.rounds.score === null || m.rounds.outcome === null);
  const match = free.find((m) => String(m.matchId) === chosen);
  const groups = [
    { state: 'open', title: 'مفتوحة للتوقع' },
    { state: 'waiting', title: 'تنتظر النتيجة' },
    { state: 'closed', title: 'انتهت' },
  ] as const;
  const problem = predictProblemText(predict);

  return (
    <div className="space-y-5">
      {problem && <p className="text-sm text-warn">{problem}</p>}
      <section aria-labelledby="predict-open" className={`${CARD} space-y-3`}>
        <h2 id="predict-open" className="font-medium">
          افتح التوقع لمباراة
        </h2>
        {free.length === 0 ? (
          <p className="text-sm text-muted">لا مباراة قادمة في الأيام السبعة إلا وفُتحت جائزتاها. المباريات من صفحة «المباريات».</p>
        ) : (
          <div className="flex min-w-0 max-w-full flex-col gap-1">
            <label htmlFor={id} className="text-xs text-muted">
              المباراة
            </label>
            <select id={id} value={chosen} onChange={(e) => setChosen(e.target.value)} className={`${INPUT} max-w-full`}>
              <option value="">اختر مباراة</option>
              {free.map((m) => (
                <option key={m.matchId} value={m.matchId}>
                  {m.home} ضد {m.away} · {whenText(m.kickoff, now)}
                  {m.rounds.score !== null || m.rounds.outcome !== null ? ' · أضف جائزة' : ''}
                  {m.hidden ? ' · مخفية من الكارت' : ''}
                </option>
              ))}
            </select>
          </div>
        )}
        {match && <PredictSetup key={match.matchId} match={match} pools={pools} now={now} done={() => setChosen('')} />}
      </section>
      {groups.map((g) => {
        const list = byMatch(q.data.rounds.filter((r) => (g.state === 'closed' ? r.state === 'settled' || r.state === 'cancelled' : r.state === g.state)));
        if (!list.length) return null;
        return (
          <section key={g.state} aria-label={g.title} className="space-y-3">
            <h2 className="font-medium">
              {g.title} ({count(list.length)})
            </h2>
            {list.map((rs) => (
              <MatchCard key={rs.map((r) => `${r.id}-${r.state}`).join('+')} rounds={rs} pools={pools} now={now} />
            ))}
          </section>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------- a row of "المباريات"
/**
 * "توقّع واربح" in a match's row of the matches page: for a coming match (not started, within the
 * next 7 days) the same setup as the tab, while a prize is still to open; for one with both, the way
 * to it. One list for the whole page (the rounds' query), and the pools only once the form opens.
 */
export function MatchPredictButton({ matchId }: { matchId: number }) {
  const rounds = useQuery({ queryKey: ROUNDS_KEY, queryFn: () => adminApi.get<RoundsList>('/api/admin/cards/rounds'), staleTime: 30_000 });
  const [open, setOpen] = useState(false);
  const pools = useQuery({ queryKey: [...KEY, 'overview'], queryFn: () => adminApi.get<{ pools: PoolChoice[] }>('/api/admin/cards'), enabled: open });
  const m = rounds.data?.upcoming?.find((x) => x.matchId === matchId);
  if (!m) return null;
  const some = m.rounds.score !== null || m.rounds.outcome !== null;
  const both = m.rounds.score !== null && m.rounds.outcome !== null;
  return (
    <>
      {some && (
        <Link to="/admin/cards?tab=predictions" className="rounded-full bg-accent/15 px-3 py-1 text-xs font-medium text-accent">
          التوقع مفعّل
        </Link>
      )}
      {!both && (
        <button type="button" aria-expanded={open} onClick={() => setOpen((x) => !x)} className={SOFT}>
          {some ? 'أضف جائزة' : 'توقّع واربح'}
        </button>
      )}
      {open && !both && (
        <div className="basis-full space-y-2 border-t border-line pt-3">
          {pools.data ? <PredictSetup match={m} pools={pools.data.pools} now={rounds.dataUpdatedAt} done={() => setOpen(false)} /> : pools.isError ? <Problem>{said(pools.error, 'تعذّر التحميل، حاول مرة أخرى.')}</Problem> : <p className="text-sm text-muted">يُحمَّل…</p>}
        </div>
      )}
    </>
  );
}
