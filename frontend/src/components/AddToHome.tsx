// T092 — "أضف للشاشة الرئيسية" (FR-701 to FR-703). Without HTTPS (plan R13) no browser offers to
// install the portal by itself, so the page shows the subscriber the way, in two pictured steps:
//   iPhone   Safari's share button, then "إضافة إلى الشاشة الرئيسية": the icon opens the portal
//            full screen (T091).
//   Android  the browser's menu, then "إضافة إلى الشاشة الرئيسية": the icon opens the portal in
//            the browser (FR-703).
// The card on the home page shows from the second visit (counted in Layout), on phones, when the portal is not already
// opened from its icon. "ليس الآن" puts it away for two weeks (spec, story 6, scenario 3); having
// read the steps puts it away for ninety days. The steps are always in the help page.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AddSquareIcon, CloseIcon, DotsIcon, ShareIcon } from '../app/icons';
import { homeCardSnoozedUntil, snoozeHomeCard, visits } from '../device/store';
import { useDevice } from '../device/useDevice';
import type { Caps } from '../lib/types';
import { browserCaps } from '../player/capabilities';

/** Days the card stays away after "ليس الآن". */
export const SNOOZE_DAYS = 14;
/** Days it stays away after the steps were read. */
export const READ_DAYS = 90;
/** The card shows from this visit on. */
export const FROM_VISIT = 2;

/** The portal opened from its home-screen icon (iPhone full screen, or an installed app). */
export function openedFromIcon(): boolean {
  try {
    if ((navigator as { standalone?: boolean }).standalone === true) return true;
    return typeof window.matchMedia === 'function' && window.matchMedia('(display-mode: standalone)').matches;
  } catch {
    return false;
  }
}

type Way = 'ios' | 'ios-other' | 'android' | 'samsung';
/** Which steps fit this browser. */
export function wayFor(device: Caps['device'], ua: string): Way | null {
  if (device === 'ios') return /CriOS|FxiOS|EdgiOS|OPiOS/.test(ua) ? 'ios-other' : 'ios';
  if (device === 'android') return /SamsungBrowser/.test(ua) ? 'samsung' : 'android';
  return null;
}

function Step({ n, picture, children }: { n: number; picture: ReactNode; children: ReactNode }) {
  return (
    <li className="flex items-center gap-3 rounded-card bg-surface-2 p-3">
      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-accent text-sm font-bold text-accent-ink">{n}</span>
      <span className="min-w-0 flex-1 leading-relaxed">{children}</span>
      <span className="grid size-12 shrink-0 place-items-center rounded-lg border border-line bg-bg text-accent" aria-hidden="true">
        {picture}
      </span>
    </li>
  );
}

/** The two steps for one way of adding (also in the help page). */
export function AddToHomeSteps({ way }: { way: Way }) {
  if (way === 'ios' || way === 'ios-other') {
    return (
      <div className="space-y-2">
        {way === 'ios-other' && <p className="text-sm text-warn">افتح البوابة في Safari أولاً: الإضافة إلى الشاشة الرئيسية من Safari.</p>}
        <ol className="space-y-2" aria-label="خطوات الآيفون">
          <Step n={1} picture={<ShareIcon className="size-7" />}>
            اضغط زر <strong>المشاركة</strong> أسفل الشاشة (أعلاها في الآيباد).
          </Step>
          <Step n={2} picture={<AddSquareIcon className="size-7" />}>
            اختر <strong>إضافة إلى الشاشة الرئيسية</strong> ثم <strong>إضافة</strong>. تُفتح البوابة من أيقونتها بملء الشاشة.
          </Step>
        </ol>
      </div>
    );
  }
  return (
    <ol className="space-y-2" aria-label="خطوات الأندرويد">
      {way === 'samsung' ? (
        <Step n={1} picture={<span className="text-2xl leading-none">≡</span>}>
          اضغط زر <strong>القائمة</strong> أسفل الشاشة.
        </Step>
      ) : (
        <Step n={1} picture={<DotsIcon className="size-7" />}>
          اضغط زر <strong>القائمة</strong> (النقاط الثلاث) أعلى الشاشة.
        </Step>
      )}
      <Step n={2} picture={<AddSquareIcon className="size-7" />}>
        {way === 'samsung' ? (
          <>
            اختر <strong>إضافة صفحة إلى</strong> ثم <strong>الشاشة الرئيسية</strong>.
          </>
        ) : (
          <>
            اختر <strong>إضافة إلى الشاشة الرئيسية</strong> ثم <strong>إضافة</strong>.
          </>
        )}{' '}
        تُفتح البوابة من أيقونتها في المتصفح.
      </Step>
    </ol>
  );
}

/** The card on the home page. */
export function AddToHomeCard() {
  const caps = browserCaps();
  const way = wayFor(caps.device, navigator.userAgent);
  const due = useDevice(() => visits() >= FROM_VISIT && Date.now() / 1000 >= homeCardSnoozedUntil());
  const [open, setOpen] = useState(false);
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) sheet.current?.focus();
  }, [open]);

  if (!way || !due || openedFromIcon()) return null;
  const close = () => {
    setOpen(false);
    snoozeHomeCard(READ_DAYS);
  };
  return (
    <>
      <section aria-label="أضف للشاشة الرئيسية" className="flex items-center gap-3 rounded-card border border-accent/40 bg-accent/10 p-3">
        <img src="/icons/apple-touch-icon.png" alt="" className="size-11 shrink-0 rounded-xl" />
        <p className="min-w-0 flex-1 text-sm">
          <span className="block font-bold">أضف «نت صح» إلى شاشتك الرئيسية</span>
          <span className="text-muted">لتفتح البوابة من أيقونتها مثل أي تطبيق.</span>
        </p>
        <button type="button" onClick={() => setOpen(true)} className="shrink-0 rounded-full bg-accent px-4 py-2 text-sm font-bold text-accent-ink">
          كيف؟
        </button>
        <button type="button" onClick={() => snoozeHomeCard(SNOOZE_DAYS)} aria-label="ليس الآن" className="shrink-0 rounded-full p-1.5 text-muted hover:bg-surface-2 hover:text-ink">
          <CloseIcon className="size-5" />
        </button>
      </section>
      {open && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center" onClick={close}>
          <div
            ref={sheet}
            role="dialog"
            aria-modal="true"
            aria-label="أضف للشاشة الرئيسية"
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.key === 'Escape' && close()}
            className="w-full max-w-md space-y-4 rounded-t-2xl bg-surface p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] outline-none sm:rounded-2xl"
          >
            <h2 className="text-lg font-bold">أضف «نت صح» إلى شاشتك الرئيسية</h2>
            <AddToHomeSteps way={way} />
            <button type="button" onClick={close} className="w-full rounded-full bg-accent py-2.5 font-bold text-accent-ink">
              تمّ
            </button>
          </div>
        </div>
      )}
    </>
  );
}
