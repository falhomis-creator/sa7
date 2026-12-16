// T135.1 — «افتح الاستراحة من Safari أو Chrome» (FR-1617; decision ق-12.6): the portal opened inside
// the network's sign-in window (lib/captive.ts). On top of every page while it is so, and in a window
// in place of the prediction's (MatchPredict.tsx): why, the portal's address, and a button that copies
// it. The portal is plain http: copyText falls back to the old way, and says when even that failed.

import { useState } from 'react';
import { copyText } from '../player/external';
import { inSignInWindow, portalAddress } from '../lib/captive';
import { CardDialog } from './CardDialog';

const WHY = 'أنت داخل نافذة تسجيل الدخول للشبكة، وهي تُغلق وتنسى ما فيها. لتسجّل توقعك أو تدخل القرعة وتحفظ كروتك افتح الاستراحة من Safari أو Chrome.';

/** The address, left to right, and «نسخ الرابط». */
export function PortalAddress() {
  const address = portalAddress();
  const [said, setSaid] = useState<'copied' | 'failed' | null>(null);
  const copy = async () => setSaid((await copyText(address)) ? 'copied' : 'failed');
  return (
    <div className="space-y-2">
      <p dir="ltr" className="select-all rounded-lg bg-surface-2 px-3 py-2 text-center font-mono text-base">
        {address}
      </p>
      <button type="button" onClick={() => void copy()} className="w-full rounded-full bg-accent py-2.5 font-bold text-accent-ink">
        نسخ الرابط
      </button>
      {said && (
        <p role="status" className={`text-center text-sm ${said === 'copied' ? 'text-ok' : 'text-muted'}`}>
          {said === 'copied' ? 'نُسخ الرابط. أغلق هذه النافذة، ثم الصقه في Safari أو Chrome.' : 'لم يُنسخ تلقائياً: اضغط على الرابط مطولاً وانسخه.'}
        </p>
      )}
    </div>
  );
}

/** The line on top of every page while the portal is in the sign-in window; nothing otherwise. */
export function CaptiveNotice() {
  const [shown] = useState(inSignInWindow);
  if (!shown) return null;
  return (
    <section aria-labelledby="captive-title" className="mb-4 space-y-3 rounded-card border border-accent/60 bg-accent/10 px-4 py-4">
      <h2 id="captive-title" className="font-bold">
        افتح الاستراحة من Safari أو Chrome
      </h2>
      <p className="text-sm leading-relaxed">{WHY}</p>
      <PortalAddress />
    </section>
  );
}

/** In place of the prediction's window, inside the sign-in window. */
export function CaptiveSheet({ close }: { close: () => void }) {
  return (
    <CardDialog title="افتح الاستراحة من Safari أو Chrome" close={close}>
      <div className="space-y-3">
        <p className="text-sm leading-relaxed">{WHY}</p>
        <PortalAddress />
      </div>
    </CardDialog>
  );
}
