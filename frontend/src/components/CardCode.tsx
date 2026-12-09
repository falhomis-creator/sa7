// T129.4 — A free card as a subscriber sees it: large, left to right, selectable in one touch, with
// "نسخ الكرت". Shared by the lucky hour (LuckyHour.tsx) and the hidden treasure (TreasureBox.tsx).
// The portal is plain http: copyText falls back to the old way, and says when even that failed.

import { useState } from 'react';
import { copyText } from '../player/external';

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

/** Several cards of one prize (T132, ق-11.104): each with its own copy button, numbered when more than one. */
export function CardCodes({ cards }: { cards: readonly { id: number; code: string }[] }) {
  if (cards.length === 1) return <CardCode code={(cards[0] as { code: string }).code} />;
  return (
    <ol aria-label="كروتك" className="space-y-4">
      {cards.map((c, i) => (
        <li key={c.id} className="space-y-1">
          <p className="text-xs text-muted">
            الكرت {i + 1} من {cards.length}
          </p>
          <CardCode code={c.code} />
        </li>
      ))}
    </ol>
  );
}
