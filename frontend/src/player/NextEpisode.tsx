// T087 — "الحلقة التالية" (FR-601, FR-603). The backend names the episode after this one, across
// seasons (contract 3.9, `next`); this is what the player does with it:
//   - in the last 30 seconds a button to go to it at once (skipping the credits);
//   - when the episode ends, a count of 10 seconds, then the next one starts by itself; the viewer
//     can start it now or cancel;
//   - after 3 episodes that followed one another with nobody touching the page, the count is
//     replaced by "هل ما زلت تشاهد؟": nothing plays on until someone answers.
// "Touching the page" is any tap, click or key anywhere on it. The count of unattended episodes
// lives in this tab only; it is not kept on the phone.

import { useEffect, useState } from 'react';
import { num } from '../lib/format';

/** The button shows when this much of the episode is left. */
export const NEXT_EPISODE_S = 30;
/** After the end, this long before the next episode starts by itself. */
export const COUNTDOWN_S = 10;
/** Episodes that may follow one another unattended before the question. */
export const STILL_WATCHING_AFTER = 3;

let unattended = 0;
let listening = false;
function listenForTouches(): void {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  const here = () => {
    unattended = 0;
  };
  for (const e of ['pointerdown', 'keydown', 'touchstart'] as const) window.addEventListener(e, here, { capture: true, passive: true });
}
/** For tests: the count as it stands, and a clean start. */
export const unattendedEpisodes = (): number => unattended;
export function forgetUnattended(): void {
  unattended = 0;
}

/**
 * `state` is "near" in the last 30 seconds and "ended" at the end; the player gives this component
 * a new key when it changes, so every state starts fresh (a viewer who goes back and comes to the
 * end again gets a new count).
 */
export function NextEpisode({ next, state, onGo }: { next: { id: string; name: string }; state: 'near' | 'ended'; onGo: () => void }) {
  useEffect(listenForTouches, []);
  // decided once, as the episode ends: the answer itself is a touch and must not change the question
  const [asking, setAsking] = useState(() => state === 'ended' && unattended >= STILL_WATCHING_AFTER);
  const [cancelled, setCancelled] = useState(false);
  const [left, setLeft] = useState(COUNTDOWN_S);
  const counting = state === 'ended' && !asking && !cancelled;

  useEffect(() => {
    if (!counting) return undefined;
    if (left <= 0) {
      unattended += 1;
      onGo();
      return undefined;
    }
    const t = setTimeout(() => setLeft((n) => n - 1), 1000);
    return () => clearTimeout(t);
  }, [counting, left, onGo]);

  const goNow = () => {
    unattended = 0;
    onGo();
  };
  const primary = 'rounded-full bg-accent px-5 py-2 text-sm font-bold text-accent-ink';
  const quiet = 'rounded-full bg-surface-2 px-5 py-2 text-sm font-medium hover:bg-line';

  if (asking) {
    return (
      <div role="alertdialog" aria-label="هل ما زلت تشاهد؟" className="flex flex-wrap items-center gap-3 rounded-card bg-surface p-4">
        <p className="min-w-0 flex-1 font-medium">هل ما زلت تشاهد؟</p>
        <button type="button" onClick={goNow} className={primary}>
          نعم، الحلقة التالية
        </button>
        <button type="button" onClick={() => {
            setAsking(false);
            setCancelled(true);
          }} className={quiet}>
          لا
        </button>
      </div>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-card bg-surface p-4">
      <p className="min-w-0 flex-1" aria-live="polite">
        <span className="block text-xs text-muted">{counting ? `تبدأ الحلقة التالية خلال ${num(left)} ث` : 'الحلقة التالية'}</span>
        <span className="block truncate font-medium">{next.name}</span>
      </p>
      <button type="button" onClick={goNow} className={primary}>
        {counting ? 'شغّلها الآن' : 'الحلقة التالية'}
      </button>
      {counting && (
        <button type="button" onClick={() => setCancelled(true)} className={quiet}>
          إلغاء
        </button>
      )}
    </div>
  );
}
