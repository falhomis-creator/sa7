// T131.1 — The window a free card is shown in (FR-1614; decisions ق-11.96, ق-11.97): the opened gift
// box (TreasureBox.tsx), the match prediction (MatchPredict.tsx) and the congratulations panel
// (WinNotice.tsx). The lucky hour shows its card in its own home card and has no window.
//
// Always closable, on a phone and a computer: a ✕ in the top corner (a 44px target) and «إغلاق» at
// the bottom, both outside the part that scrolls, so neither is ever out of reach; Esc on a keyboard.
// Never taller than the screen (max-h-dialog in styles.css): its middle scrolls on a short screen,
// with the phone on its side, or under a long text, and the title and the card stay reachable. Clear
// of the notch and of iPhone's bar at the bottom. The page behind it does not move while it is open.
// A tap outside it does nothing (ق-11.97): a card is not lost to a stray touch before it is copied.
// Drawn on the page's body, above the bottom bar, wherever it is opened from.

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** The windows open now, the newest last: Esc closes only the one on top. */
const open: string[] = [];
/** The page's own overflow, kept while a window is open. */
let pageOverflow = '';

export interface CardDialogProps {
  /** The window's name, read by a screen reader and shown at its top. */
  title: ReactNode;
  /** Beside the title, before it (a gift, for instance). */
  icon?: ReactNode;
  /** Under the title (the match, for instance). */
  subtitle?: ReactNode;
  close: () => void;
  children: ReactNode;
}

export function CardDialog({ title, icon, subtitle, close, children }: CardDialogProps) {
  const key = useId();
  const titleId = `${key}-title`;
  const box = useRef<HTMLDivElement>(null);
  // the latest close, without opening the window again when its caller makes a new one each render
  const closing = useRef(close);
  useEffect(() => {
    closing.current = close;
  }, [close]);

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (open.length === 0) {
      pageOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
    }
    open.push(key);
    box.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || open[open.length - 1] !== key) return;
      e.preventDefault();
      closing.current();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      const i = open.indexOf(key);
      if (i >= 0) open.splice(i, 1);
      if (open.length === 0) document.body.style.overflow = pageOverflow;
      // back to what had the focus, if it is still on the page
      if (before?.isConnected) before.focus({ preventScroll: true });
    };
  }, [key]);

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 px-4 pt-[calc(1rem+env(safe-area-inset-top))] pb-[calc(1rem+env(safe-area-inset-bottom))] sm:items-center">
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className="flex max-h-dialog w-full max-w-sm flex-col rounded-card border border-accent/50 bg-surface outline-none"
      >
        <div className="flex shrink-0 items-start gap-2 ps-5 pe-1.5 pt-1.5">
          <div className="min-w-0 flex-1 pt-3.5">
            <div className="flex items-center gap-2">
              {icon}
              <h2 id={titleId} className="font-bold">
                {title}
              </h2>
            </div>
            {subtitle && <div className="text-sm text-muted">{subtitle}</div>}
          </div>
          <button type="button" onClick={() => closing.current()} aria-label="إغلاق النافذة" className="grid size-11 shrink-0 place-items-center rounded-full text-xl leading-none text-muted hover:bg-surface-2 hover:text-ink">
            <span aria-hidden>✕</span>
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-5 pt-3 pb-1">{children}</div>
        <div className="shrink-0 px-5 pt-3 pb-5">
          <button type="button" onClick={() => closing.current()} className="w-full rounded-full bg-surface-2 py-2.5 text-sm">
            إغلاق
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
