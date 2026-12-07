// T129.5 — "توقّع واربح" in today's matches card (FR-1612; contract 3.12; decisions ق-11.17 to ق-11.23
// and from ق-11.47).
//
// Under a match the owner opened for predictions, one line: the offer, this phone's prediction, or
// how it ended. A press opens a sheet: the score with a minus and a plus for each team, or three
// buttons (who wins), then "أرسل توقعي". Until the kickoff by the server's clock; the card asks
// again when a round closes, and the server refuses a late one anyway. After the owner approved
// the result: the card with "نسخ الكرت" for its winner, or why not; shown here, it counts as seen
// for the congratulations panel (WinNotice.tsx, T129.6).

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type ReactNode } from 'react';
import { deviceId } from '../device/store';
import { api, ApiError } from '../lib/api';
import { counted, type CountForms } from '../lib/format';
import { MY_CARDS_KEY } from '../lib/myCards';
import { CardCode } from './CardCode';

export type PredictKind = 'score' | 'outcome';
export type Outcome = 'home' | 'draw' | 'away';
export interface PickView {
  home: number | null;
  away: number | null;
  outcome: Outcome;
  at: string;
}
export interface SubRound {
  id: number;
  matchId: number | null;
  competition: string;
  home: string;
  away: string;
  kind: PredictKind;
  winners: number;
  kickoff: string;
  locksInS: number;
  state: 'open' | 'waiting' | 'settled' | 'cancelled';
  mine: PickView | null;
  result: { home: number; away: number } | null;
  verdict: 'won' | 'right' | 'wrong' | null;
  card: { id: number; code: string; wonAt: string } | null;
}
export type PredictLook = { status: 'hidden' } | { status: 'active'; rounds: SubRound[] };
export type PredictAnswer = { ok: true; created: boolean; round: SubRound } | { ok: false; reason: 'closed' | 'locked' | 'gone'; round: SubRound | null };

export const PREDICT_KEY = ['cards', 'predict'] as const;
/** The most goals a phone can send for one team (the backend's limit). */
export const PICK_MAX = 20;

const CARDS: CountForms = { none: 'لا كروت', one: 'كرت واحد', two: 'كرتان', few: 'كروت', many: 'كرتاً', unit: 'كرت' };

/** «توقعك: الهلال 2، النصر 1» or «توقعك: فوز الهلال»: names with the numbers, never a bare 2 - 1 in a right-to-left line. */
export function pickText(r: Pick<SubRound, 'home' | 'away' | 'kind'>, p: Pick<PickView, 'home' | 'away' | 'outcome'>): string {
  if (r.kind === 'score' && p.home !== null && p.away !== null) return `${r.home} ${p.home}، ${r.away} ${p.away}`;
  return p.outcome === 'draw' ? 'تعادل' : `فوز ${p.outcome === 'home' ? r.home : r.away}`;
}
export const resultText = (r: Pick<SubRound, 'home' | 'away'>, res: { home: number; away: number }): string => `${r.home} ${res.home}، ${r.away} ${res.away}`;

const REFUSED: Record<Exclude<PredictAnswer, { ok: true }>['reason'], string> = {
  closed: 'توقّف التوقع الآن.',
  locked: 'أُقفل التوقع: بدأت المباراة.',
  gone: 'أُلغي التوقع لهذه المباراة.',
};

/** The rounds by the match they belong to. One look for the whole card. */
export function usePredictions(enabled: boolean): Map<number, SubRound> {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: PREDICT_KEY,
    queryFn: ({ signal }) => api.get<PredictLook>('/api/cards/predict', { signal, headers: { 'X-Sa7-Device': deviceId() } }),
    enabled,
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
  // ask again a second after the next kickoff: its round closes (counted from the answer, not on this phone's clock)
  const next = q.data?.status === 'active' ? Math.min(...q.data.rounds.filter((r) => r.state === 'open').map((r) => r.locksInS)) : Infinity;
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const id = window.setTimeout(() => void qc.invalidateQueries({ queryKey: PREDICT_KEY }), (next + 1) * 1000);
    return () => window.clearTimeout(id);
  }, [next, q.dataUpdatedAt, qc]);
  const out = new Map<number, SubRound>();
  if (q.data?.status === 'active') for (const r of q.data.rounds) if (r.matchId !== null) out.set(r.matchId, r);
  return out;
}

/** The line under a match. */
export function PredictBar({ round }: { round: SubRound }) {
  const [open, setOpen] = useState(false);
  const r = round;
  let body: ReactNode = null;
  if (r.state === 'open')
    body = r.mine ? (
      <button type="button" onClick={() => setOpen(true)} aria-label={`توقعك: ${pickText(r, r.mine)}. تعديل`} className="text-start text-sm">
        <span className="text-muted">توقعك: </span>
        <span className="font-medium">{pickText(r, r.mine)}</span>
        <span className="ms-2 text-accent">تعديل</span>
      </button>
    ) : (
      <button type="button" onClick={() => setOpen(true)} className="rounded-full bg-accent/15 px-3 py-1 text-sm font-medium text-accent">
        توقّع واربح · {counted(r.winners, CARDS)}
      </button>
    );
  else if (r.state === 'waiting') body = <p className="text-sm text-muted">{r.mine ? `توقعك: ${pickText(r, r.mine)} · بانتظار النتيجة` : 'أُقفل التوقع لهذه المباراة.'}</p>;
  else if (r.state === 'cancelled') body = r.mine ? <p className="text-sm text-muted">أُلغي التوقع لهذه المباراة.</p> : null;
  // won on this line by another phone that has cards of its own: its number is not shown here (ق-11.12)
  else if (r.verdict === 'won' && !r.card) body = <p className="text-sm text-muted">أصاب توقع هذا الخط، وصُرف كرته لجهازه.</p>;
  else if (r.verdict === 'won')
    body = (
      <button type="button" onClick={() => setOpen(true)} className="rounded-full bg-ok/15 px-3 py-1 text-sm font-medium text-ok">
        مبروك! أصبت التوقع: اعرض كرتك
      </button>
    );
  else if (r.verdict === 'right') body = <p className="text-sm text-muted">أصبت التوقع، لكن سبقك غيرك إلى الكروت.</p>;
  else if (r.verdict === 'wrong') body = <p className="text-sm text-muted">لم يصب توقعك هذه المرة.</p>;
  if (!body) return null;
  return (
    <div className="px-4 pb-3" aria-label="توقّع واربح">
      {body}
      {open && <PredictSheet round={r} close={() => setOpen(false)} />}
    </div>
  );
}

function Stepper({ team, value, set }: { team: string; value: number; set: (n: number) => void }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="min-w-0 truncate font-medium">{team}</span>
      <span className="flex shrink-0 items-center gap-2">
        <button type="button" aria-label={`أنقص أهداف ${team}`} disabled={value <= 0} onClick={() => set(value - 1)} className="grid size-10 place-items-center rounded-full bg-surface-2 text-lg disabled:opacity-40">
          −
        </button>
        <output aria-label={`أهداف ${team}`} className="w-8 text-center font-mono text-2xl">
          {value}
        </output>
        <button type="button" aria-label={`زد أهداف ${team}`} disabled={value >= PICK_MAX} onClick={() => set(value + 1)} className="grid size-10 place-items-center rounded-full bg-surface-2 text-lg disabled:opacity-40">
          +
        </button>
      </span>
    </div>
  );
}

/** The sheet: the prediction to send or change, or the card won. */
export function PredictSheet({ round, close }: { round: SubRound; close: () => void }) {
  const qc = useQueryClient();
  const [home, setHome] = useState(round.mine?.home ?? 0);
  const [away, setAway] = useState(round.mine?.away ?? 0);
  const [outcome, setOutcome] = useState<Outcome | null>(round.mine?.outcome ?? null);
  const send = useMutation({
    mutationFn: () => api.post<PredictAnswer>('/api/cards/predict', { deviceId: deviceId(), roundId: round.id, ...(round.kind === 'score' ? { home, away } : { outcome }) }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: PREDICT_KEY }),
  });
  const answer = send.data;
  const r = answer?.round ?? round;
  const won = round.state === 'settled' && round.card;
  // the card shown here counts as seen: no congratulations panel for it later (ق-11.57)
  const wonId = won && round.card ? round.card.id : null;
  useEffect(() => {
    if (wonId === null) return;
    void api
      .post('/api/cards/seen', { deviceId: deviceId(), ids: [wonId] })
      .then(() => qc.invalidateQueries({ queryKey: MY_CARDS_KEY }))
      .catch(() => undefined);
  }, [wonId, qc]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 p-4 sm:items-center" onClick={close}>
      <div role="dialog" aria-modal="true" aria-labelledby="predict-title" onClick={(e) => e.stopPropagation()} className="w-full max-w-sm space-y-4 rounded-card border border-accent/50 bg-surface p-5">
        <div>
          <h2 id="predict-title" className="font-bold">
            {won ? 'مبروك! أصبت التوقع' : 'توقّع واربح'}
          </h2>
          <p className="text-sm text-muted">
            {round.home} ضد {round.away} · {round.competition}
          </p>
        </div>
        {won && round.card ? (
          <>
            {round.result && <p className="text-sm">النتيجة: {resultText(round, round.result)}.</p>}
            <p className="text-sm">كرتك المجاني. أدخله في صفحة دخول الشبكة.</p>
            <CardCode code={round.card.code} />
          </>
        ) : answer?.ok ? (
          <p role="status" className="text-sm">
            {answer.created ? 'وصل توقعك' : 'عُدّل توقعك'}: <span className="font-medium">{answer.round.mine ? pickText(answer.round, answer.round.mine) : ''}</span>. يُقفل التوقع عند صافرة البداية، والكروت لأسبق التوقعات الصحيحة.
          </p>
        ) : (
          <>
            <p className="text-sm text-muted">
              {counted(round.winners, CARDS)} لأسبق {round.winners === 1 ? 'توقع صحيح' : 'التوقعات الصحيحة'}. يُقفل عند صافرة البداية، ولك توقع واحد تعدّله حتى الصافرة (والتعديل يجعل وقته وقت التعديل).
            </p>
            {round.kind === 'score' ? (
              <div className="space-y-3" role="group" aria-label="النتيجة المتوقعة">
                <Stepper team={round.home} value={home} set={setHome} />
                <Stepper team={round.away} value={away} set={setAway} />
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="من يفوز؟">
                {(
                  [
                    ['home', `فوز ${round.home}`],
                    ['draw', 'تعادل'],
                    ['away', `فوز ${round.away}`],
                  ] as const
                ).map(([v, label]) => (
                  <button
                    key={v}
                    type="button"
                    role="radio"
                    aria-checked={outcome === v}
                    onClick={() => setOutcome(v)}
                    className={`min-w-0 rounded-xl px-2 py-3 text-sm ${outcome === v ? 'bg-accent font-medium text-accent-ink' : 'bg-surface-2'}`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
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
            {r.state === 'open' && (
              <button
                type="button"
                onClick={() => send.mutate()}
                disabled={send.isPending || (round.kind === 'outcome' && outcome === null)}
                className="w-full rounded-full bg-accent py-2.5 font-medium text-accent-ink disabled:opacity-50"
              >
                {send.isPending ? 'يُرسل…' : round.mine ? 'عدّل توقعي' : 'أرسل توقعي'}
              </button>
            )}
          </>
        )}
        <button type="button" onClick={close} className="w-full rounded-full bg-surface-2 py-2 text-sm">
          إغلاق
        </button>
      </div>
    </div>
  );
}
