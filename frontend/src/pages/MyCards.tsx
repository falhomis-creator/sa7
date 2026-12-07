// T129.6 — «كروتي» (FR-1612; decisions ق-11.1, ق-11.23, from ق-11.57): the free cards this phone won,
// the newest first, each with "نسخ الكرت", for the repeat rule's days or 30, whichever is longer.
// Shown whatever the switches say. When the server cannot be reached: the copy kept on this phone.

import { useState } from 'react';
import { CardCode } from '../components/CardCode';
import { keptCards } from '../device/store';
import { whenText } from '../lib/cardTime';
import { count } from '../lib/format';
import { METHOD_NAME, useMyCards, type MyCard } from '../lib/myCards';

export default function MyCards() {
  const q = useMyCards();
  // the moment the page opened: for «اليوم» and «أمس»
  const [now] = useState(() => Date.now());
  const fromPhone = q.isError;
  const items: Pick<MyCard, 'id' | 'code' | 'method' | 'match' | 'wonAt'>[] = q.data ? q.data.items : fromPhone ? keptCards(now) : [];
  return (
    <div className="space-y-4">
      <h1 className="text-xl font-bold">كروتي</h1>
      <p className="text-sm text-muted">
        الكروت المجانية التي ربحتها على هذا الجوال، من ساعة الحظ والكنز المخفي وتوقّع المباراة.
        {q.data && ` يبقى كل كرت هنا ${count(q.data.keepDays)} يوماً من يوم ربحه.`}
      </p>
      {fromPhone && <p className="text-sm text-warn">لم نصل إلى السيرفر الآن: هذه نسخة هذا الجوال.</p>}
      {q.isPending && <p className="text-sm text-muted">يُحمَّل…</p>}
      {!q.isPending && items.length === 0 && <p className="rounded-card border border-line bg-surface p-4 text-sm text-muted">لا كروت بعد. ساعة الحظ والكنز المخفي وتوقّع المباراة في الصفحة الرئيسية وكارت «مباريات اليوم».</p>}
      <ul className="space-y-3" aria-label="كروتي">
        {items.map((c) => (
          <li key={c.id} className="space-y-2 rounded-card border border-line bg-surface p-4" aria-label={`${METHOD_NAME[c.method]}، ${whenText(c.wonAt, now)}`}>
            <p className="text-sm">
              <span className="font-medium">{METHOD_NAME[c.method]}</span>
              {c.match && <span className="text-muted"> · {c.match}</span>}
              <span className="text-muted"> · {whenText(c.wonAt, now)}</span>
            </p>
            <CardCode code={c.code} />
          </li>
        ))}
      </ul>
    </div>
  );
}
