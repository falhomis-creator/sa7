// T129.6 — «كروتي» (FR-1612; decisions ق-11.1, ق-11.23, from ق-11.57): the free cards this phone won,
// the newest first, each with "نسخ الكرت", for the repeat rule's days or 30, whichever is longer.
// Shown whatever the switches say. When the server cannot be reached: the copy kept on this phone.
// T141.6 (ق-11.143): opening this page is looking at its cards: the strip «لديك كرت…» of the home page
// goes until a card is won after them.
// T130.2 (ق-11.70): while the hidden treasure is offered, a card with the owner's text about it, or,
// for a phone left out for downloading, the owner's message and when the treasure comes back.

import { useEffect, useState } from 'react';
import { CardCode } from '../components/CardCode';
import { keptCards, markCardsSeen } from '../device/store';
import { whenText } from '../lib/cardTime';
import { count } from '../lib/format';
import { excludedUntilMs, useTreasureLook } from '../lib/treasure';
import { METHOD_NAME, TIER_WON, useMyCards, type MyCard } from '../lib/myCards';

export default function MyCards() {
  const q = useMyCards();
  // the moment the page opened: for «اليوم» and «أمس»
  const [now] = useState(() => Date.now());
  const fromPhone = q.isError;
  const items: Pick<MyCard, 'id' | 'code' | 'method' | 'match' | 'raffle' | 'tier' | 'wonAt'>[] = q.data ? q.data.items : fromPhone ? keptCards(now) : [];
  // T141.6 (ق-11.143): the cards on this page are looked at; the home page's strip waits for a new one
  const shownIds = items.map((c) => c.id).join(',');
  useEffect(() => {
    if (shownIds) markCardsSeen(shownIds.split(',').map(Number));
  }, [shownIds]);
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">كروتي</h1>
      <p className="text-sm text-muted">
        الكروت المجانية التي ربحتها على هذا الجوال، من ساعة الحظ وهدية المشاهدة وتوقّع المباراة والقرعة.
        {q.data && ` يبقى كل كرت هنا ${count(q.data.keepDays)} يوماً من يوم ربحه.`}
      </p>
      <TreasureNote now={now} />
      {fromPhone && <p className="text-sm text-warn">لم نصل إلى السيرفر الآن: هذه نسخة هذا الجوال.</p>}
      {q.isPending && <p className="text-sm text-muted">يُحمَّل…</p>}
      {!q.isPending && items.length === 0 && <p className="rounded-card border border-line bg-surface p-4 text-sm text-muted">لا كروت بعد. ساعة الحظ وتوقّع المباراة والقرعة في الصفحة الرئيسية، وهدية المشاهدة بعد مشاهدة فيلم أو حلقة.</p>}
      <ul className="space-y-3" aria-label="كروتي">
        {items.map((c) => (
          <li key={c.id} className="space-y-2 rounded-card border border-line bg-surface p-4" aria-label={`${METHOD_NAME[c.method]}، ${whenText(c.wonAt, now)}`}>
            <p className="text-sm">
              <span className="font-medium">{METHOD_NAME[c.method]}</span>
              {c.match && <span className="text-muted"> · {c.match}</span>}
              {c.raffle && <span className="text-muted"> · {c.raffle}</span>}
              {c.tier && <span className="text-muted"> · {TIER_WON[c.tier]}</span>}
              <span className="text-muted"> · {whenText(c.wonAt, now)}</span>
            </p>
            <CardCode code={c.code} />
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The hidden treasure, as the owner explains it; or this phone left out, until when. Nothing while it is hidden. */
function TreasureNote({ now }: { now: number }) {
  const look = useTreasureLook();
  const t = look.data?.status === 'active' ? look.data : null;
  if (!t) return null;
  const end = excludedUntilMs(t, look.dataUpdatedAt, now);
  if (end === null && !t.note) return null;
  return (
    <section aria-label="هدية المشاهدة" className="space-y-1 rounded-card border border-line bg-surface p-4 text-sm">
      <h2 className="font-medium">هدية المشاهدة</h2>
      {end !== null && t.excluded ? (
        <>
          {t.excluded.note && <p className="whitespace-pre-line break-words">{t.excluded.note}</p>}
          <p className="text-xs text-muted">تعود هدية المشاهدة لهذا الجهاز {whenText(new Date(end).toISOString(), now)}.</p>
        </>
      ) : (
        <p className="whitespace-pre-line break-words text-muted">{t.note}</p>
      )}
    </section>
  );
}
