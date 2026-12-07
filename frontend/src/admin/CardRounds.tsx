// T129.5 — The owner's side of "توقّع المباراة واربح" (FR-1612; contract 6.11; decisions ق-11.17 to
// ق-11.22 and from ق-11.47).
//
//   PredictCard     in "طرق التوزيع": the switch, how many matches are open or wait for a result
//   PredictionsTab  "التوقعات": open a coming match; the open rounds (change them before the
//                   kickoff, or cancel), those waiting for the result (the result, how many win
//                   with it, then "اعتمد النتيجة ووزّع الكروت"), the closed ones (the winners and
//                   their cards; a match's own cards left: into a pool or deleted)
//   PredictSetup    the form that opens a match, here and from a row of "المباريات" (Matches.tsx)
//
// The cards come from a pool, held at once, or are pasted for this match alone, one winner for
// each new card. A card's number shows in the winners' list only, as the winners' log shows it.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { ApiError } from '../lib/api';
import { whenText } from '../lib/cardTime';
import { count, counted, type CountForms } from '../lib/format';
import { adminApi } from './api';
import { CARD, CARDS, Code, CopyCode, DEVICE, INPUT, KEY, MAIN, Problem, ROUNDS_KEY, said, SOFT } from './cardsUi';

export type PredictKind = 'score' | 'outcome';
export type Outcome = 'home' | 'draw' | 'away';
export interface PredictAdmin {
  enabled: boolean;
  problem: 'system_off' | 'off' | null;
  open: number;
  waiting: number;
}
export interface UpcomingMatch {
  matchId: number;
  competition: string;
  home: string;
  away: string;
  kickoff: string;
  hidden: boolean;
  roundId: number | null;
}
export interface RoundAdmin {
  id: number;
  matchId: number | null;
  competition: string;
  home: string;
  away: string;
  kickoff: string;
  kind: PredictKind;
  pool: { id: number; name: string } | null;
  winners: number;
  state: 'open' | 'waiting' | 'settled' | 'cancelled';
  predictions: number;
  cards: { held: number; given: number; leftover: number };
  sourceResult: { home: number; away: number } | null;
  result: { home: number; away: number } | null;
  closedAt: string | null;
  closedBy: string | null;
  cancelReason: 'owner' | 'postponed' | 'cancelled' | null;
  winnersList: { code: string; ip: string; device: string; pick: { home: number | null; away: number | null; outcome: Outcome }; predictedAt: string }[];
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

/** The pasted cards as the backend takes them (the whole body under nginx's 1 MB). */
const PASTE_MAX_BYTES = 1_000_000;
const PREDICTIONS: CountForms = { none: 'لا توقعات', one: 'توقع واحد', two: 'توقعان', few: 'توقعات', many: 'توقعاً', unit: 'توقع' };
export const KIND: Record<PredictKind, string> = { score: 'النتيجة بالأرقام', outcome: 'الفائز أو التعادل' };
const CANCELLED: Record<NonNullable<RoundAdmin['cancelReason']>, string> = { owner: 'ألغيتَ التوقع.', postponed: 'أُجّلت المباراة، فأُلغي التوقع وحده.', cancelled: 'أُلغيت المباراة، فأُلغي التوقع وحده.' };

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

const whole = (v: string, min: number, max: number): number | null => (/^\d{1,6}$/.test(v.trim()) && Number(v) >= min && Number(v) <= max ? Number(v) : null);

// ---------------------------------------------------------------- طرق التوزيع
export function PredictCard({ predict, go }: { predict: PredictAdmin; go: () => void }) {
  const qc = useQueryClient();
  const save = useMutation({
    mutationFn: (enabled: boolean) => adminApi.put('/api/admin/settings', { changes: { 'cards.predict.enabled': enabled } }),
    onSettled: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  const problem = predictProblemText(predict);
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
          onClick={() => save.mutate(!predict.enabled)}
          className={`ms-auto ${predict.enabled ? SOFT : MAIN}`}
        >
          {predict.enabled ? 'إيقاف' : 'تشغيل'}
        </button>
      </div>
      <p className="text-sm text-muted">تفتح التوقع لمباراة بعينها: نوعه وعدد كروت الفائزين ومصدرها. يتوقع المشتركون في كارت «مباريات اليوم» حتى الصافرة، وبعد المباراة تعتمد النتيجة فتُوزَّع الكروت على أسبق التوقعات الصحيحة، خارج السقف اليومي ومنع التكرار.</p>
      <p role="status" aria-label="حال توقّع المباراة" className="text-sm">
        مفتوحة للتوقع: {count(predict.open)} · تنتظر النتيجة: {count(predict.waiting)}
      </p>
      {problem && <p className="text-sm text-warn">{problem}</p>}
      {save.isError && <Problem>{said(save.error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
      <button type="button" onClick={go} className={SOFT}>
        إلى التوقعات
      </button>
    </section>
  );
}

// ---------------------------------------------------------------- opening a match
function LookLines({ look }: { look: PastedLook }) {
  return (
    <ul className="space-y-0.5 text-sm" aria-label="فحص الكروت">
      <li>جديدة: {count(look.fresh)} (عدد الفائزين)</li>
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

/** Opens a coming match for predictions. */
/** `now`: when the list was read, for «اليوم» and «غداً». */
export function PredictSetup({ match, pools, now, done }: { match: UpcomingMatch; pools: PoolChoice[]; now: number; done: () => void }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState<PredictKind>('score');
  const [source, setSource] = useState<'pool' | 'own'>('pool');
  const usable = pools.filter((p) => !p.archived);
  const [pool, setPool] = useState<string>(usable[0] ? String(usable[0].id) : '');
  const [winners, setWinners] = useState('3');
  const [text, setText] = useState('');
  const [look, setLook] = useState<PastedLook | null>(null);
  const ids = { pool: useId(), winners: useId(), text: useId() };
  const n = whole(winners, 1, 10_000);
  const chosen = usable.find((p) => String(p.id) === pool);
  const pasted = text.replace(/\r\n?/g, '\n');
  const tooBig = new TextEncoder().encode(JSON.stringify(pasted)).length > PASTE_MAX_BYTES;
  const body = (commit: boolean) => ({ matchId: match.matchId, kind, ...(source === 'pool' ? { poolId: Number(pool), winners: n } : { cards: pasted }), commit });

  const check = useMutation({
    mutationFn: () => adminApi.post<{ look: PastedLook }>('/api/admin/cards/rounds', body(false)),
    onSuccess: (r) => setLook(r.look),
  });
  const open = useMutation({
    mutationFn: () => adminApi.post<{ round: RoundAdmin }>('/api/admin/cards/rounds', body(true)),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: KEY });
      done();
    },
  });
  const short = source === 'pool' && chosen && n !== null && n > chosen.available;
  const ready = source === 'pool' ? chosen !== undefined && n !== null && !short : look !== null && look.fresh > 0 && !tooBig;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (ready && !open.isPending) open.mutate();
  };
  const error = open.error ?? check.error;

  return (
    <form onSubmit={submit} aria-label={`فتح التوقع: ${match.home} ضد ${match.away}`} className="space-y-3">
      <p className="text-sm">
        <span className="font-medium">
          {match.home} ضد {match.away}
        </span>{' '}
        <span className="text-muted">
          · {match.competition} · {whenText(match.kickoff, now)}
        </span>
      </p>
      <fieldset className="space-y-1">
        <legend className="text-xs text-muted">نوع التوقع</legend>
        <div className="flex flex-wrap gap-3 text-sm">
          {(['score', 'outcome'] as const).map((k) => (
            <label key={k} className="flex items-center gap-1.5">
              <input type="radio" name={`kind-${match.matchId}`} checked={kind === k} onChange={() => setKind(k)} />
              {KIND[k]}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="space-y-1">
        <legend className="text-xs text-muted">الكروت</legend>
        <div className="flex flex-wrap gap-3 text-sm">
          <label className="flex items-center gap-1.5">
            <input type="radio" name={`source-${match.matchId}`} checked={source === 'pool'} onChange={() => setSource('pool')} />
            من فئة (تُحجز الآن)
          </label>
          <label className="flex items-center gap-1.5">
            <input type="radio" name={`source-${match.matchId}`} checked={source === 'own'} onChange={() => setSource('own')} />
            كروت خاصة لهذه المباراة
          </label>
        </div>
      </fieldset>
      {source === 'pool' ? (
        <div className="flex flex-wrap items-end gap-3">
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
        </div>
      ) : (
        <div className="space-y-2">
          <label htmlFor={ids.text} className="text-xs text-muted">
            الصق الكروت، كرت في كل سطر. كل كرت جديد لفائز، ولا تدخل رصيد أي فئة.
          </label>
          <textarea
            id={ids.text}
            dir="ltr"
            rows={5}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setLook(null);
            }}
            className={`${INPUT} block w-full font-mono`}
          />
          {look && <LookLines look={look} />}
          <button type="button" onClick={() => check.mutate()} disabled={check.isPending || !text.trim() || tooBig} className={SOFT}>
            {check.isPending ? 'يُفحص…' : 'افحص الكروت'}
          </button>
        </div>
      )}
      {n === null && source === 'pool' && <Problem>عدد الفائزين صحيح من 1 إلى 10,000.</Problem>}
      {short && chosen && <Problem>{`في «${chosen.name}» ${count(chosen.available)} كرت متاح فقط.`}</Problem>}
      {tooBig && source === 'own' && <Problem>الكروت أكثر مما يُلصق مرة واحدة: الصقها على دفعتين، الثانية بعد فتح التوقع.</Problem>}
      {error && <Problem>{said(error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={!ready || open.isPending} className={MAIN}>
          {open.isPending ? 'يُفعَّل…' : 'فعّل التوقع'}
        </button>
        <button type="button" onClick={done} className={SOFT}>
          إلغاء
        </button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- one round
function ChangeOpen({ round }: { round: RoundAdmin }) {
  const qc = useQueryClient();
  const [kind, setKind] = useState(round.kind);
  const [winners, setWinners] = useState(String(round.winners));
  const [text, setText] = useState('');
  const [look, setLook] = useState<PastedLook | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const ids = { kind: useId(), winners: useId(), text: useId() };
  const n = whole(winners, 1, 10_000);
  const refresh = () => void qc.invalidateQueries({ queryKey: KEY });
  const change = useMutation({ mutationFn: () => adminApi.put('/api/admin/cards/rounds/' + round.id, { ...(kind !== round.kind ? { kind } : {}), ...(n !== null && n !== round.winners ? { winners: n } : {}) }), onSuccess: refresh });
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
  const changed = kind !== round.kind || (round.pool !== null && n !== null && n !== round.winners);
  const error = change.error ?? check.error ?? add.error ?? cancel.error;

  return (
    <div className="space-y-3 border-t border-line pt-3">
      <div className="flex flex-wrap items-end gap-3">
        <div className="flex flex-col gap-1">
          <label htmlFor={ids.kind} className="text-xs text-muted">
            نوع التوقع
          </label>
          <select id={ids.kind} value={kind} onChange={(e) => setKind(e.target.value as PredictKind)} disabled={round.predictions > 0} className={INPUT}>
            {(['score', 'outcome'] as const).map((k) => (
              <option key={k} value={k}>
                {KIND[k]}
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
        <button type="button" disabled={!changed || change.isPending || n === null} onClick={() => change.mutate()} className={MAIN}>
          {change.isPending ? 'يُحفظ…' : 'احفظ'}
        </button>
      </div>
      {round.predictions > 0 && <p className="text-xs text-muted">لا يتغيّر النوع بعد أول توقع.</p>}
      {round.pool && n === null && <Problem>عدد الفائزين صحيح من 1 إلى 10,000.</Problem>}
      {!round.pool && (
        <div className="space-y-2">
          <label htmlFor={ids.text} className="text-xs text-muted">
            كروت خاصة أخرى لهذه المباراة (كل كرت جديد فائز آخر)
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
          {look && <LookLines look={look} />}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => check.mutate()} disabled={check.isPending || !text.trim()} className={SOFT}>
              افحص الكروت
            </button>
            <button type="button" onClick={() => add.mutate()} disabled={add.isPending || !look || look.fresh === 0} className={SOFT}>
              أضفها
            </button>
          </div>
        </div>
      )}
      {cancelling ? (
        <div className="flex flex-wrap items-center gap-2" role="group" aria-label="تأكيد إلغاء التوقع">
          <span className="text-sm">{round.pool ? 'يُلغى التوقع وتعود الكروت المحجوزة إلى فئتها.' : 'يُلغى التوقع، وتبقى كروت المباراة لتنقلها إلى فئة أو تحذفها.'}</span>
          <button type="button" onClick={() => cancel.mutate()} disabled={cancel.isPending} className={MAIN}>
            ألغِ التوقع
          </button>
          <button type="button" onClick={() => setCancelling(false)} className={SOFT}>
            تراجع
          </button>
        </div>
      ) : (
        <button type="button" onClick={() => setCancelling(true)} className={SOFT}>
          ألغِ التوقع لهذه المباراة
        </button>
      )}
      {error && <Problem>{said(error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
    </div>
  );
}

function Settle({ round }: { round: RoundAdmin }) {
  const qc = useQueryClient();
  const [home, setHome] = useState(round.sourceResult ? String(round.sourceResult.home) : '');
  const [away, setAway] = useState(round.sourceResult ? String(round.sourceResult.away) : '');
  const [cancelling, setCancelling] = useState(false);
  const ids = { home: useId(), away: useId() };
  const h = whole(home, 0, 99);
  const a = whole(away, 0, 99);
  const preview = useQuery({
    queryKey: [...ROUNDS_KEY, 'preview', round.id, h, a],
    queryFn: () => adminApi.post<{ right: number; winners: number; late: number }>(`/api/admin/cards/rounds/${round.id}/preview`, { home: h, away: a }),
    enabled: h !== null && a !== null,
    staleTime: 0,
  });
  const settle = useMutation({
    mutationFn: () => adminApi.post<{ given: number; returned: number; leftover: number }>(`/api/admin/cards/rounds/${round.id}/settle`, { home: h, away: a }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }),
  });
  const cancel = useMutation({ mutationFn: () => adminApi.post(`/api/admin/cards/rounds/${round.id}/cancel`), onSuccess: () => void qc.invalidateQueries({ queryKey: KEY }) });
  const p = preview.data;
  const error = settle.error ?? cancel.error ?? preview.error;

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (p && !settle.isPending) settle.mutate();
      }}
      aria-label={`نتيجة ${round.home} ضد ${round.away}`}
      className="space-y-3 border-t border-line pt-3"
    >
      <p className="text-sm text-muted">{round.sourceResult ? 'النتيجة كما جاءت من المصدر: راجعها ثم اعتمدها.' : 'اكتب النتيجة النهائية.'} بعد الاعتماد لا تتغيّر.</p>
      <div className="flex flex-wrap items-end gap-3">
        {(
          [
            [ids.home, round.home, home, setHome],
            [ids.away, round.away, away, setAway],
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
        <p role="status" aria-label="من يفوز بهذه النتيجة" className="text-sm">
          أصاب {counted(p.right, PREDICTIONS)}، ويفوز {count(p.winners)} من {count(round.winners)}.
          {p.winners < round.winners && round.pool && ` يعود ${count(round.winners - p.winners)} إلى «${round.pool.name}».`}
          {p.winners < round.winners && !round.pool && ` ويبقى ${count(round.winners - p.winners)} من كروت المباراة لتنقلها أو تحذفها.`}
          {p.late > 0 && ` ولا يُحسب ما أُرسل بعد الصافرة من التوقعات الصحيحة: ${count(p.late)}.`}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" disabled={!p || settle.isPending} className={MAIN}>
          {settle.isPending ? 'يُوزَّع…' : 'اعتمد النتيجة ووزّع الكروت'}
        </button>
        {cancelling ? (
          <>
            <button type="button" onClick={() => cancel.mutate()} className={SOFT}>
              تأكيد الإلغاء
            </button>
            <button type="button" onClick={() => setCancelling(false)} className={SOFT}>
              تراجع
            </button>
          </>
        ) : (
          <button type="button" onClick={() => setCancelling(true)} className={SOFT}>
            ألغِ التوقع
          </button>
        )}
      </div>
      {error && <Problem>{said(error, 'تعذّر الحفظ، حاول مرة أخرى.')}</Problem>}
    </form>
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

function RoundCard({ round, pools, now }: { round: RoundAdmin; pools: PoolChoice[]; now: number }) {
  const r = round;
  return (
    <article aria-label={`${r.home} ضد ${r.away}`} className={`${CARD} space-y-2`}>
      <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h3 className="font-medium">
          {r.home} ضد {r.away}
        </h3>
        <span className="text-xs text-muted">
          {r.competition} · {whenText(r.kickoff, now)}
        </span>
      </div>
      <p className="text-sm text-muted">
        {KIND[r.kind]} · {counted(r.winners, CARDS)} {r.pool ? `من «${r.pool.name}»` : 'خاصة بالمباراة'} · {counted(r.predictions, PREDICTIONS)}
        {r.state === 'settled' && ` · صُرف ${count(r.cards.given)}`}
      </p>
      {r.state === 'open' && <ChangeOpen round={r} />}
      {r.state === 'waiting' && <Settle round={r} />}
      {r.state === 'settled' && r.result && (
        <>
          <p className="text-sm">
            النتيجة المعتمدة: {r.home} {count(r.result.home)}، {r.away} {count(r.result.away)}.
          </p>
          {r.winnersList.length > 0 ? (
            <div className="relative overflow-x-auto">
              <table className="w-full min-w-[30rem] text-sm">
                <caption className="sr-only">الفائزون بكروت هذه المباراة</caption>
                <thead className="text-xs text-muted">
                  <tr>
                    <th className="py-1 text-start font-normal">الكرت</th>
                    <th className="py-1 text-start font-normal">التوقع</th>
                    <th className="py-1 text-start font-normal">العنوان والجهاز</th>
                    <th className="py-1 text-start font-normal">وقته</th>
                  </tr>
                </thead>
                <tbody>
                  {r.winnersList.map((w) => (
                    <tr key={w.code} className="border-t border-line">
                      <td className="py-1.5">
                        <span className="flex items-center gap-2">
                          <Code>{w.code}</Code>
                          <CopyCode code={w.code} />
                        </span>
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
          ) : (
            <p className="text-sm text-muted">لم يصب أحد.</p>
          )}
        </>
      )}
      {r.state === 'cancelled' && r.cancelReason && <p className="text-sm text-muted">{CANCELLED[r.cancelReason]}</p>}
      {(r.state === 'settled' || r.state === 'cancelled') && <Leftover round={r} pools={pools} />}
    </article>
  );
}

// ---------------------------------------------------------------- التوقعات
export function PredictionsTab({ pools, predict }: { pools: PoolChoice[]; predict: PredictAdmin }) {
  const q = useQuery({ queryKey: ROUNDS_KEY, queryFn: () => adminApi.get<RoundsList>('/api/admin/cards/rounds'), staleTime: 0, refetchInterval: 30_000 });
  const [chosen, setChosen] = useState('');
  const id = useId();
  if (q.isPending) return <p className="text-sm text-muted">يُحمَّل…</p>;
  if (q.isError) return <Problem>{q.error instanceof ApiError ? q.error.message : 'تعذّر التحميل، حاول مرة أخرى.'}</Problem>;
  const now = q.dataUpdatedAt;
  const free = q.data.upcoming.filter((m) => m.roundId === null);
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
          <p className="text-sm text-muted">لا مباراة قادمة في الأيام السبعة إلا وفُتح لها التوقع. المباريات من صفحة «المباريات».</p>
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
                  {m.hidden ? ' · مخفية من الكارت' : ''}
                </option>
              ))}
            </select>
          </div>
        )}
        {match && <PredictSetup key={match.matchId} match={match} pools={pools} now={now} done={() => setChosen('')} />}
      </section>
      {groups.map((g) => {
        const list = q.data.rounds.filter((r) => (g.state === 'closed' ? r.state === 'settled' || r.state === 'cancelled' : r.state === g.state));
        if (!list.length) return null;
        return (
          <section key={g.state} aria-label={g.title} className="space-y-3">
            <h2 className="font-medium">
              {g.title} ({count(list.length)})
            </h2>
            {list.map((r) => (
              <RoundCard key={`${r.id}-${r.state}`} round={r} pools={pools} now={now} />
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
 * next 7 days) the same setup as the tab; for one already opened, the way to it. One list for the
 * whole page (the rounds' query), and the pools only once the form opens.
 */
export function MatchPredictButton({ matchId }: { matchId: number }) {
  const rounds = useQuery({ queryKey: ROUNDS_KEY, queryFn: () => adminApi.get<RoundsList>('/api/admin/cards/rounds'), staleTime: 30_000 });
  const [open, setOpen] = useState(false);
  const pools = useQuery({ queryKey: [...KEY, 'overview'], queryFn: () => adminApi.get<{ pools: PoolChoice[] }>('/api/admin/cards'), enabled: open });
  const m = rounds.data?.upcoming?.find((x) => x.matchId === matchId);
  if (!m) return null;
  if (m.roundId !== null)
    return (
      <Link to="/admin/cards?tab=predictions" className="rounded-full bg-accent/15 px-3 py-1 text-xs font-medium text-accent">
        التوقع مفعّل
      </Link>
    );
  return (
    <>
      <button type="button" aria-expanded={open} onClick={() => setOpen((x) => !x)} className={SOFT}>
        توقّع واربح
      </button>
      {open && (
        <div className="basis-full space-y-2 border-t border-line pt-3">
          {pools.data ? <PredictSetup match={m} pools={pools.data.pools} now={rounds.dataUpdatedAt} done={() => setOpen(false)} /> : pools.isError ? <Problem>{said(pools.error, 'تعذّر التحميل، حاول مرة أخرى.')}</Problem> : <p className="text-sm text-muted">يُحمَّل…</p>}
        </div>
      )}
    </>
  );
}
