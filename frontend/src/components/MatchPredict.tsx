// T129.5 — "توقّع واربح" (FR-1612; contract 3.12; decisions ق-11.17 to ق-11.23 and from ق-11.47).
// T131.3 (FR-1614; ق-11.88 to ق-11.95, ق-11.99): a match may have two prizes, the exact score (the
// bigger) and who wins; the home page's own card (PredictCard.tsx) and the owner's texts.
//
// One prediction a match (ق-11.90): who wins, and the exact score if the subscriber adds it; the score
// makes the winner, so it enters both prizes. A sheet: three buttons (who wins), then "النتيجة بالضبط"
// with a minus and a plus for each team; a match with the score's prize alone asks the score, one with
// who wins alone the three buttons. Until the kickoff by the server's clock; the look is asked again
// when a match closes, and the server refuses a late one anyway. After the owner approved the result:
// the card with "نسخ الكرت" for its winner, or why not; shown here, it counts as seen for the
// congratulations panel (WinNotice.tsx). How the cards are drawn is never said (ق-11.99).
//
// Under a match of today's card (MatchesCard.tsx), one line: the offer, this phone's prediction, or
// how it ended (PredictBar). The same line ends each match of the home page's card.
//
// T132 (ق-11.100, ق-11.104): a prize may give each winner several cards, together: the prize's line
// and the offer count them all (winners × perWinner), and the winner's sheet shows every one.
//
// T134 (FR-1616; ق-11.106 to ق-11.111) replaces T131's one prediction for both: one path a match.
// With both prizes, two buttons choose it: the exact score (the goals alone) or who wins (the winner
// alone); the other path is left when the subscriber switches, until the kickoff. «اسمك» is asked on
// the exact score's path alone (2 to 40 letters; its winners are named on the home page), kept in this
// browser for the next match (lib/predictorName.ts); who wins shows no name and sends none.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useState, type ReactNode } from 'react';
import { deviceId } from '../device/store';
import { api, ApiError } from '../lib/api';
import { counted } from '../lib/format';
import { CARDS, MY_CARDS_KEY, TIER_WON } from '../lib/myCards';
import { cleanName, keepName, NAME_MAX, NAME_MIN, nameOk, readName } from '../lib/predictorName';
import { inSignInWindow } from '../lib/captive';
import { CaptiveSheet } from './CaptiveNotice';
import { CardCodes } from './CardCode';
import { CardDialog } from './CardDialog';

export type PredictKind = 'score' | 'outcome';
export type Outcome = 'home' | 'draw' | 'away';
export type MatchState = 'open' | 'waiting' | 'settled' | 'cancelled';
export interface PickView {
  /** The path chosen (T134, ق-11.106). */
  kind: PredictKind;
  /** The exact score, on the score's path; null on who wins. */
  home: number | null;
  away: number | null;
  outcome: Outcome;
  at: string;
  /** The name given with it; null for one made before names. */
  name: string | null;
}
/** One prize of a match: its kind and its cards; never how they are drawn (ق-11.99). */
export interface SubTier {
  roundId: number;
  kind: PredictKind;
  winners: number;
  /** The cards each winner takes, together (T132, ق-11.100). */
  perWinner: number;
  state: MatchState;
  /** won; right but not among the winners; wrong; or not in who wins because the score's card is theirs (ق-11.91). */
  verdict: 'won' | 'right' | 'wrong' | 'won_other' | null;
  /** This phone's cards of the prize, the first first; empty: none here. */
  cards: { id: number; code: string; wonAt: string }[];
}
export interface SubMatch {
  /** Where the prediction is sent. */
  id: number;
  matchId: number | null;
  competition: string;
  home: string;
  away: string;
  kickoff: string;
  locksInS: number;
  state: MatchState;
  /** The owner's text for this match (ق-11.93). */
  note: string | null;
  mine: PickView | null;
  result: { home: number; away: number } | null;
  /** The score's prize first. */
  tiers: SubTier[];
  /** The exact score's winners by name, while the owner shows them (T134, ق-11.110). */
  winnerNames: string[];
}
export type PredictLook = { status: 'hidden' } | { status: 'active'; note: string | null; matches: SubMatch[] };
export type PredictAnswer = { ok: true; created: boolean; match: SubMatch } | { ok: false; reason: 'closed' | 'locked' | 'gone'; match: SubMatch | null };

export const PREDICT_KEY = ['cards', 'predict'] as const;
/** The most goals a phone can send for one team (the backend's limit). */
export const PICK_MAX = 20;

export { CARDS };
/** The prize's name, as the card and the sheet say it. */
export const TIER_NAME: Record<PredictKind, string> = { score: 'النتيجة بالضبط', outcome: 'الفائز أو التعادل' };

const scoreTier = (m: Pick<SubMatch, 'tiers'>) => m.tiers.find((t) => t.kind === 'score');
const outcomeTier = (m: Pick<SubMatch, 'tiers'>) => m.tiers.find((t) => t.kind === 'outcome');

/** «توقعك: الهلال 2، النصر 1» or «فوز الهلال»: names with the numbers, never a bare 2 - 1 in a right-to-left line. */
export function pickText(m: Pick<SubMatch, 'home' | 'away'>, p: Pick<PickView, 'home' | 'away' | 'outcome'>): string {
  if (p.home !== null && p.away !== null) return `${m.home} ${p.home}، ${m.away} ${p.away}`;
  return outcomeText(m, p.outcome);
}
export const outcomeText = (m: Pick<SubMatch, 'home' | 'away'>, o: Outcome): string => (o === 'draw' ? 'تعادل' : `فوز ${o === 'home' ? m.home : m.away}`);
export const resultText = (m: Pick<SubMatch, 'home' | 'away'>, res: { home: number; away: number }): string => `${m.home} ${res.home}، ${m.away} ${res.away}`;
/** «توقعك (النتيجة بالضبط): …»: the path with the pick (T134). */
export const mineText = (m: Pick<SubMatch, 'home' | 'away'>, p: PickView): string => `(${TIER_NAME[p.kind]}): ${pickText(m, p)}`;

/** The prize with this phone's card, if any. */
export const wonTier = (m: Pick<SubMatch, 'tiers'>): SubTier | undefined => m.tiers.find((t) => t.verdict === 'won');
/** A prize's cards: winners × the cards each takes (T132). */
export const tierCards = (t: Pick<SubTier, 'winners' | 'perWinner'>): number => t.winners * t.perWinner;

/** «🏆 النتيجة بالضبط: كرتان» for each prize: the kind and the cards (« · 3 كروت لكل فائز» past one), nothing of how they are drawn (ق-11.94, ق-11.99, ق-11.104). */
export function PrizeLines({ m }: { m: Pick<SubMatch, 'tiers'> }) {
  return (
    <ul aria-label="الجوائز" className="space-y-1 text-sm">
      {m.tiers.map((t) => (
        <li key={t.roundId} className="flex items-center gap-2">
          <span aria-hidden>{t.kind === 'score' ? '🏆' : '⚽'}</span>
          <span className="text-muted">{TIER_NAME[t.kind]}:</span>
          <span className="font-medium">{counted(tierCards(t), CARDS)}</span>
          {t.perWinner > 1 && <span className="text-muted">· {counted(t.perWinner, CARDS)} لكل فائز</span>}
        </li>
      ))}
    </ul>
  );
}

/** The owner's text, as written: its lines kept, never HTML (ق-11.93). */
export function OwnerNote({ text, className = '' }: { text: string | null; className?: string }) {
  if (!text) return null;
  return <p className={`whitespace-pre-line break-words text-sm ${className}`}>{text}</p>;
}

const REFUSED: Record<Exclude<PredictAnswer, { ok: true }>['reason'], string> = {
  closed: 'توقّف التوقع الآن.',
  locked: 'أُقفل التوقع: بدأت المباراة.',
  gone: 'أُلغي التوقع لهذه المباراة.',
};

/** The look: one request for the home page's card and today's matches card. */
export function usePredictLook(enabled = true) {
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
  // ask again a second after the next kickoff: its match closes (counted from the answer, not on this phone's clock)
  const next = q.data?.status === 'active' ? Math.min(...q.data.matches.filter((m) => m.state === 'open').map((m) => m.locksInS)) : Infinity;
  useEffect(() => {
    if (!Number.isFinite(next)) return;
    const id = window.setTimeout(() => void qc.invalidateQueries({ queryKey: PREDICT_KEY }), (next + 1) * 1000);
    return () => window.clearTimeout(id);
  }, [next, q.dataUpdatedAt, qc]);
  return q;
}

/** The matches by today's match they belong to, for today's matches card. */
export function usePredictions(enabled: boolean): Map<number, SubMatch> {
  const q = usePredictLook(enabled);
  const out = new Map<number, SubMatch>();
  if (q.data?.status === 'active') for (const m of q.data.matches) if (m.matchId !== null) out.set(m.matchId, m);
  return out;
}

/** What a match says to this phone now: the offer, its prediction, or how it ended; and whether it opens the sheet. Only for a match with a line (hasLine). */
export function MatchAction({ m, offer = 'توقّع واربح' }: { m: SubMatch; offer?: string }) {
  const [open, setOpen] = useState(false);
  const won = wonTier(m);
  const cards = m.tiers.reduce((n, t) => n + tierCards(t), 0);
  let body: ReactNode;
  if (m.state === 'open')
    body = m.mine ? (
      <button type="button" onClick={() => setOpen(true)} aria-label={`توقعك ${mineText(m, m.mine)}. تعديل`} className="text-start text-sm">
        <span className="text-muted">توقعك ({TIER_NAME[m.mine.kind]}): </span>
        <span className="font-medium">{pickText(m, m.mine)}</span>
        <span className="ms-2 text-accent">تعديل</span>
      </button>
    ) : (
      <button type="button" onClick={() => setOpen(true)} className="rounded-full bg-accent/15 px-3 py-1 text-sm font-medium text-accent">
        {offer} · {counted(cards, CARDS)}
      </button>
    );
  else if (m.state === 'waiting') body = <p className="text-sm text-muted">{m.mine ? `توقعك ${mineText(m, m.mine)} · بانتظار النتيجة` : 'أُقفل التوقع لهذه المباراة.'}</p>;
  else if (m.state === 'cancelled') body = m.mine ? <p className="text-sm text-muted">أُلغي التوقع لهذه المباراة.</p> : null;
  // won on this line by another phone that has cards of its own: its number is not shown here (ق-11.12)
  else if (won && !won.cards.length) body = <p className="text-sm text-muted">{won.perWinner > 1 ? 'أصاب توقع هذا الخط، وصُرفت كروته لجهازه.' : 'أصاب توقع هذا الخط، وصُرف كرته لجهازه.'}</p>;
  else if (won)
    body = (
      <button type="button" onClick={() => setOpen(true)} className="rounded-full bg-ok/15 px-3 py-1 text-sm font-medium text-ok">
        مبروك! {TIER_WON[won.kind]}: {won.cards.length > 1 ? 'اعرض كروتك' : 'اعرض كرتك'}
      </button>
    );
  // settled without this phone's prediction (on the home page for the winners' names): no line
  else if (!m.mine) body = null;
  // settled with this phone's prediction. Right but not among the winners: neutral, nothing of how
  // they were chosen (ق-11.99)
  else if (m.tiers.some((t) => t.verdict === 'right')) body = <p className="text-sm text-muted">أصبت التوقع، لكن الكروت ذهبت لغيرك هذه المرة.</p>;
  else body = <p className="text-sm text-muted">لم يصب توقعك هذه المرة.</p>;
  if (!body) return null;
  return (
    <>
      {body}
      {/* T135.1 (ق-12.6): inside the network's sign-in window a prediction would be lost with it */}
      {open && (m.state === 'open' && inSignInWindow() ? <CaptiveSheet close={() => setOpen(false)} /> : <PredictSheet match={m} close={() => setOpen(false)} />)}
    </>
  );
}

/** Whether a match has anything to say to this phone (a match cancelled or settled without it has not). */
export const hasLine = (m: SubMatch): boolean => m.state === 'open' || m.state === 'waiting' || m.mine !== null || wonTier(m) !== undefined;

/** The line under a match of today's card: a shortcut to the home page's card. */
export function PredictBar({ match }: { match: SubMatch }) {
  if (!hasLine(match)) return null;
  return (
    <div className="px-4 pb-3" aria-label="توقّع واربح">
      <MatchAction m={match} />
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

/** The two paths, as the buttons that choose one say them (T134, ق-11.106). */
const PATH_HINT: Record<PredictKind, string> = { score: 'الجائزة الكبرى: اكتب الأهداف', outcome: 'اختر الفائز أو التعادل' };

/** The sheet: the prediction to send or change, or the card won. */
export function PredictSheet({ match, close }: { match: SubMatch; close: () => void }) {
  const qc = useQueryClient();
  const m = match;
  const hasScore = Boolean(scoreTier(m));
  const hasOutcome = Boolean(outcomeTier(m));
  const both = hasScore && hasOutcome;
  // one path (ق-11.106): the one already taken; the only prize there is; else the subscriber's choice
  const [path, setPath] = useState<PredictKind | null>(m.mine?.kind ?? (both ? null : hasScore ? 'score' : 'outcome'));
  const [outcome, setOutcome] = useState<Outcome | null>(m.mine?.kind === 'outcome' ? m.mine.outcome : null);
  const [home, setHome] = useState(m.mine?.kind === 'score' ? (m.mine.home ?? 0) : 0);
  const [away, setAway] = useState(m.mine?.kind === 'score' ? (m.mine.away ?? 0) : 0);
  // the name kept in this browser, or the one given with this prediction
  const [name, setName] = useState(() => readName() ?? m.mine?.name ?? '');
  const [nameTouched, setNameTouched] = useState(false);
  const ids = { name: useId(), hint: useId() };
  const ready = path === 'score' ? nameOk(name) : path === 'outcome' && outcome !== null;
  const send = useMutation({
    mutationFn: () => api.post<PredictAnswer>('/api/cards/predict', { deviceId: deviceId(), roundId: m.id, ...(path === 'score' ? { home, away, name: cleanName(name) } : { outcome }) }),
    onSuccess: () => {
      if (path === 'score') keepName(name);
      void qc.invalidateQueries({ queryKey: PREDICT_KEY });
    },
  });
  const answer = send.data;
  const now = answer?.match ?? m;
  const won = m.state === 'settled' ? wonTier(m) : undefined;
  // the cards shown here count as seen: no congratulations panel for them later (ق-11.57)
  const wonCards = won?.cards ?? [];
  const wonIds = wonCards.map((c) => c.id).join(',');
  useEffect(() => {
    if (!wonIds) return;
    void api
      .post('/api/cards/seen', { deviceId: deviceId(), ids: wonIds.split(',').map(Number) })
      .then(() => qc.invalidateQueries({ queryKey: MY_CARDS_KEY }))
      .catch(() => undefined);
  }, [wonIds, qc]);

  return (
    <CardDialog
      title={won && wonCards.length ? 'مبروك! أصبت التوقع' : 'توقّع واربح'}
      subtitle={
        <>
          {m.home} ضد {m.away} · {m.competition}
        </>
      }
      close={close}
    >
      {won && wonCards.length ? (
        <>
          {m.result && <p className="text-sm">النتيجة: {resultText(m, m.result)}.</p>}
          <p className="text-sm">
            {wonCards.length > 1
              ? `${TIER_WON[won.kind]}. لك ${counted(wonCards.length, CARDS)} مجانية: أدخل كل كرت منها في صفحة دخول الشبكة.`
              : `${TIER_WON[won.kind]}. كرتك المجاني: أدخله في صفحة دخول الشبكة.`}
          </p>
          <CardCodes cards={wonCards} />
        </>
      ) : answer?.ok ? (
        <p role="status" className="text-sm">
          {answer.created ? 'وصل توقعك' : 'عُدّل توقعك'} <span className="font-medium">{answer.match.mine ? mineText(answer.match, answer.match.mine) : ''}</span>. يُقفل التوقع عند صافرة البداية.
        </p>
      ) : (
        <>
          <OwnerNote text={m.note} />
          <PrizeLines m={m} />
          <p className="text-xs text-muted">يُقفل التوقع عند صافرة البداية.</p>
          {both && (
            <div role="group" aria-label="اختر مساراً واحداً" className="space-y-1.5">
              <p className="text-sm font-medium">اختر مساراً واحداً:</p>
              <div className="grid grid-cols-2 gap-2">
                {(['score', 'outcome'] as const).map((k) => (
                  <button
                    key={k}
                    type="button"
                    aria-pressed={path === k}
                    onClick={() => setPath(k)}
                    className={`min-w-0 rounded-xl border px-2 py-2.5 text-start text-sm ${path === k ? 'border-accent bg-accent/15' : 'border-line bg-surface-2'}`}
                  >
                    <span className="block font-medium">
                      <span aria-hidden>{k === 'score' ? '🏆 ' : '⚽ '}</span>
                      {TIER_NAME[k]}
                    </span>
                    <span className="block text-xs text-muted">{PATH_HINT[k]}</span>
                  </button>
                ))}
              </div>
              {m.mine && path !== null && path !== m.mine.kind && <p className="text-xs text-muted">يحل هذا محل توقعك في «{TIER_NAME[m.mine.kind]}».</p>}
            </div>
          )}
          {path === 'outcome' && (
            <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="من يفوز؟">
              {(['home', 'draw', 'away'] as const).map((v) => (
                <button
                  key={v}
                  type="button"
                  role="radio"
                  aria-checked={outcome === v}
                  onClick={() => setOutcome(v)}
                  className={`min-w-0 rounded-xl px-2 py-3 text-sm ${outcome === v ? 'bg-accent font-medium text-accent-ink' : 'bg-surface-2'}`}
                >
                  {outcomeText(m, v)}
                </button>
              ))}
            </div>
          )}
          {path === 'score' && (
            <div className="space-y-3 rounded-xl border border-line p-3" role="group" aria-label="النتيجة بالضبط">
              <Stepper team={m.home} value={home} set={setHome} />
              <Stepper team={m.away} value={away} set={setAway} />
            </div>
          )}
          {path === 'score' && (
            <div className="space-y-1">
              <label htmlFor={ids.name} className="block text-sm font-medium">
                اسمك
              </label>
              <input
                id={ids.name}
                value={name}
                onChange={(e) => setName(e.target.value)}
                onBlur={() => setNameTouched(true)}
                maxLength={NAME_MAX * 2}
                autoComplete="nickname"
                enterKeyHint="done"
                aria-invalid={nameTouched && !nameOk(name)}
                aria-describedby={ids.hint}
                className="w-full rounded-xl border border-line bg-surface-2 px-3 py-2"
              />
              <p id={ids.hint} className={`text-xs ${nameTouched && !nameOk(name) ? 'text-danger' : 'text-muted'}`}>
                {nameTouched && !nameOk(name) ? `اكتب اسمك: من ${NAME_MIN} إلى ${NAME_MAX} حرفاً.` : 'إن فزت بالنتيجة بالضبط يظهر اسمك في الرئيسية.'}
              </p>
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
          {now.state === 'open' && (
            <button type="button" onClick={() => send.mutate()} disabled={send.isPending || !ready} className="w-full rounded-full bg-accent py-2.5 font-medium text-accent-ink disabled:opacity-50">
              {send.isPending ? 'يُرسل…' : m.mine ? 'عدّل توقعي' : 'أرسل توقعي'}
            </button>
          )}
        </>
      )}
    </CardDialog>
  );
}
