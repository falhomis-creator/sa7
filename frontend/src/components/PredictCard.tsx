// T131.3 — «توقّع واربح» on the home page (FR-1614; decisions ق-11.93 to ق-11.95, ق-11.99): its own
// card, under the lucky hour and above today's matches, so a prediction is never hidden in a folded
// card or under «عرض الكل», and a match of tomorrow shows too.
//
// The owner's general text at its top (cards.predict.note), then each match the owner opened, the
// coming ones and those of the last two days: the competition and the time, the two teams, how long
// until it closes, its prizes (the exact score, who wins) and their cards, the owner's text for the
// match, then this phone's line (MatchAction: the offer, its prediction, or how it ended). Nothing
// of how the cards are drawn (ق-11.99). Nothing at all when predictions are off or there is no match.
//
// T134 (ق-11.110): after the result, the exact score's winners by name, with the match and the
// result, for as long as the owner shows them (the server decides); never how many predicted, never
// who did not win. A match settled without this phone's prediction shows for them alone.
//
// T135.1 (ق-12): the hotspot's link (/?src=hs#predict) lands here: the card is #predict, and the
// page goes down to it once when it shows.

import { useEffect, useRef, useState } from 'react';
import { countdown, whenText } from '../lib/cardTime';
import { hasLine, MatchAction, OwnerNote, PrizeLines, resultText, usePredictLook } from './MatchPredict';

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

function Ball() {
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" className="size-6 shrink-0 text-accent">
      <circle cx="12" cy="12" r="9" />
      <path d="m12 7 4 3-1.5 4.5h-5L8 10z" />
      <path d="M12 3v4M16 10l4.5-1.5M14.5 14.5 17 19M9.5 14.5 7 19M8 10 3.5 8.5" />
    </svg>
  );
}

export function PredictCard() {
  const q = usePredictLook();
  const d = q.data?.status === 'active' ? q.data : null;
  const list = d ? d.matches.filter((m) => hasLine(m) || m.winnerNames.length > 0) : [];
  const ticking = list.some((m) => m.state === 'open');
  const now = useTick(ticking);
  const shown = list.length > 0;
  const box = useRef<HTMLElement>(null);
  const went = useRef(false);
  useEffect(() => {
    if (!shown || went.current || window.location.hash !== '#predict') return;
    went.current = true;
    box.current?.scrollIntoView?.({ block: 'start' });
  }, [shown]);
  if (!d || list.length === 0) return null;
  // the answer's moment on this phone's clock: the closing is counted from it, not from the phone's own time
  const at = q.dataUpdatedAt;
  return (
    <section ref={box} id="predict" aria-labelledby="predict-title" className="scroll-mt-24 space-y-3 rounded-card border border-accent/50 bg-gradient-to-b from-accent/10 to-surface px-4 py-4">
      <div className="flex items-center gap-2">
        <Ball />
        <h2 id="predict-title" className="font-bold">
          توقّع واربح
        </h2>
      </div>
      <OwnerNote text={d.note} />
      <ul aria-label="مباريات التوقع" className="space-y-3">
        {list.map((m) => {
          // the clock ticks from before the answer came: never count from earlier than the answer
          const left = at + m.locksInS * 1000 - Math.max(now, at);
          return (
            <li key={m.id} aria-label={`${m.home} ضد ${m.away}`} className="space-y-2 rounded-xl border border-line bg-surface p-3">
              <div className="flex items-baseline gap-2 text-xs text-muted">
                <span className="min-w-0 truncate">{m.competition}</span>
                <span className="ms-auto shrink-0">{whenText(m.kickoff, at)}</span>
              </div>
              <p className="font-bold">
                {m.home} <span className="font-normal text-muted">ضد</span> {m.away}
              </p>
              {m.state === 'open' && left > 0 && (
                <p className="text-xs text-accent">
                  يُقفل التوقع بعد <span className="font-mono">{countdown(left)}</span>
                </p>
              )}
              {m.state === 'settled' && m.result && <p className="text-sm">النتيجة: {resultText(m, m.result)}</p>}
              {m.winnerNames.length > 0 && (
                <div className="space-y-1 rounded-lg bg-ok/10 px-3 py-2 text-sm">
                  <p className="font-medium">
                    <span aria-hidden>🏆 </span>الفائزون بالنتيجة بالضبط
                  </p>
                  <ul aria-label="الفائزون بالنتيجة بالضبط" className="flex flex-wrap gap-x-3 gap-y-1">
                    {m.winnerNames.map((n, i) => (
                      <li key={`${i}-${n}`}>
                        <bdi>{n}</bdi>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              {m.state !== 'cancelled' && <PrizeLines m={m} />}
              <OwnerNote text={m.note} className="rounded-lg bg-surface-2 px-3 py-2" />
              <MatchAction m={m} offer="توقّع الآن" />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
