// T129 — What the owner's pages of the free cards share (Cards.tsx, CardRounds.tsx): the words, the
// looks, a card's number and its copy button, a problem said.

import { useState, type ReactNode } from 'react';
import { ApiError } from '../lib/api';
import type { CountForms } from '../lib/format';
import { copyText } from '../player/external';
import { ADMIN_KEY } from './api';

export const KEY = [ADMIN_KEY, 'cards'] as const;
export const OVERVIEW_KEY = [...KEY, 'overview'] as const;
/** T129.5: the rounds of the match prediction. */
export const ROUNDS_KEY = [...KEY, 'rounds'] as const;
/** T141.2: the raffles and their rounds. */
export const RAFFLES_KEY = [...KEY, 'raffles'] as const;

export const CARDS: CountForms = { none: 'لا كروت', one: 'كرت واحد', two: 'كرتان', few: 'كروت', many: 'كرتاً', unit: 'كرت' };
/** After a verb that takes them («أضف كرتين»). */
export const CARDS_OBJ: CountForms = { ...CARDS, one: 'كرتاً واحداً', two: 'كرتين' };
export const DEVICE: Record<string, string> = { android: 'أندرويد', ios: 'آيفون', desktop: 'كمبيوتر', other: 'جهاز آخر' };

export const said = (e: unknown, fallback: string): string => (e instanceof ApiError ? e.message : fallback);
export const chip = (on: boolean) => `rounded-full px-4 py-1.5 text-sm ${on ? 'bg-accent font-medium text-accent-ink' : 'bg-surface-2 hover:bg-line'}`;
export const SOFT = 'rounded-full bg-surface-2 px-3 py-1 text-xs hover:bg-line disabled:opacity-50';
export const MAIN = 'rounded-full bg-accent px-4 py-1.5 text-sm font-medium text-accent-ink disabled:opacity-50';
export const INPUT = 'rounded-lg border border-line bg-surface-2 px-3 py-1.5 text-sm';
export const CARD = 'rounded-card border border-line bg-surface px-4 py-3';

/** A card's number: always left to right, in even letters, selectable in one touch. */
export function Code({ children }: { children: string }) {
  return (
    <span dir="ltr" className="select-all font-mono text-sm tracking-wider">
      {children}
    </span>
  );
}

export function CopyCode({ code }: { code: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copy = async () => {
    const ok = await copyText(code);
    setState(ok ? 'copied' : 'failed');
    if (ok) window.setTimeout(() => setState('idle'), 2500);
  };
  return (
    <button type="button" onClick={() => void copy()} aria-label={`نسخ الكرت ${code}`} className={SOFT}>
      {state === 'copied' ? 'نُسخ ✓' : state === 'failed' ? 'انسخه بيدك' : 'نسخ'}
    </button>
  );
}

export function Problem({ children }: { children: ReactNode }) {
  return (
    <p role="alert" className="text-sm text-danger">
      {children}
    </p>
  );
}
