// T130.2 — What a phone is told about the hidden treasure (contract 3.12, GET /api/cards/treasure;
// decisions ق-11.62 to ق-11.76): hidden, or the watching asked, the owner's text, and whether this
// phone is left out for downloading, until when. One look, shared by the box (components/TreasureBox)
// and «كروتي» (pages/MyCards).

import { useQuery } from '@tanstack/react-query';
import { deviceId } from '../device/store';
import { api } from './api';

export interface Excluded {
  until: string;
  /** Seconds from the answer to the end: the phone's clock is not believed. */
  untilInS: number;
  note: string | null;
}
export type TreasureLook = { status: 'hidden' } | { status: 'active'; seconds: number; note: string | null; excluded: Excluded | null };

export const TREASURE_KEY = ['cards', 'treasure'] as const;

/** Asked when the portal opens, when the subscriber comes back to it, and every minute or so it is used. */
export function useTreasureLook() {
  return useQuery({
    queryKey: TREASURE_KEY,
    queryFn: ({ signal }) => api.get<TreasureLook>('/api/cards/treasure', { signal, headers: { 'X-Sa7-Device': deviceId() } }),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    retry: 1,
  });
}

/**
 * When being left out ends on this phone's clock (ms since 1970), from the answer and when it came;
 * null when not left out, or no longer.
 */
export function excludedUntilMs(look: TreasureLook | undefined, receivedAt: number, now: number = Date.now()): number | null {
  if (look?.status !== 'active' || !look.excluded) return null;
  const end = receivedAt + look.excluded.untilInS * 1000;
  return end > now ? end : null;
}
