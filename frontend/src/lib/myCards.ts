// T129.6 — This phone's free cards (contract 3.12, GET /api/cards/mine; decision ق-11.23): one look,
// shared by «كروتي» and the congratulations panel. Each answer is kept on the phone
// (device/store.ts keepCards), for when the server cannot be reached.

import { useQuery } from '@tanstack/react-query';
import { useEffect } from 'react';
import { deviceId, keepCards } from '../device/store';
import { api } from './api';

export type CardMethod = 'lucky' | 'treasure' | 'prediction';
export interface MyCard {
  id: number;
  code: string;
  method: CardMethod;
  match: string | null;
  wonAt: string;
  seen: boolean;
}
export interface MyCards {
  keepDays: number;
  items: MyCard[];
}

export const MY_CARDS_KEY = ['cards', 'mine'] as const;
export const METHOD_NAME: Record<CardMethod, string> = { lucky: 'ساعة الحظ', treasure: 'هدية المشاهدة', prediction: 'توقّع المباراة' };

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
