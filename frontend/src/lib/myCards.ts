// T129.6 — This phone's free cards (contract 3.12, GET /api/cards/mine; decision ق-11.23): one look,
// shared by «كروتي» and the congratulations panel. Each answer is kept on the phone
// (device/store.ts keepCards), for when the server cannot be reached.

import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { deviceId, keepCards } from '../device/store';
import { api } from './api';
import type { CountForms } from './format';

export type CardMethod = 'lucky' | 'treasure' | 'prediction' | 'raffle';
export interface MyCard {
  id: number;
  code: string;
  method: CardMethod;
  match: string | null;
  /** T141: the raffle of a raffle's card, by the name the owner gave it; null for the other ways, absent in a card kept before. */
  raffle?: string | null;
  /** T131.2: the prize of a prediction's card (ق-11.92); null for the other ways, absent in a card kept before. */
  tier?: 'score' | 'outcome' | null;
  /** T132: the first card of its winner's prize, the same for all of them (ق-11.104); null for the other ways, absent in a card kept before. */
  prize?: number | null;
  wonAt: string;
  seen: boolean;
}
export interface MyCards {
  keepDays: number;
  items: MyCard[];
}

/** «كرت واحد»، «كرتان»، «3 كروت»: the cards counted (shared by the prediction, the congratulations panel). */
export const CARDS: CountForms = { none: 'لا كروت', one: 'كرت واحد', two: 'كرتان', few: 'كروت', many: 'كرتاً', unit: 'كرت' };
export const MY_CARDS_KEY = ['cards', 'mine'] as const;
export const METHOD_NAME: Record<CardMethod, string> = { lucky: 'ساعة الحظ', treasure: 'هدية المشاهدة', prediction: 'توقّع المباراة', raffle: 'القرعة' };
/** What a prediction's winner got right (T131.3, ق-11.92): the card of the match, «كروتي» and the congratulations panel. */
export const TIER_WON: Record<'score' | 'outcome', string> = { score: 'أصبت النتيجة بالضبط', outcome: 'أصبت الفائز' };

/** Asked when the portal opens and when the subscriber comes back to it; never every few minutes. */
export function useMyCards() {
  const q = useQuery({
    queryKey: MY_CARDS_KEY,
    queryFn: ({ signal }) => api.get<MyCards>('/api/cards/mine', { signal, headers: { 'X-Sa7-Device': deviceId() } }),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
  const data = q.data;
  useEffect(() => {
    if (data) keepCards(data.items, data.keepDays);
  }, [data]);
  return q;
}
