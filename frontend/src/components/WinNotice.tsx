// T129.6 — The congratulations panel (FR-1612; decision ق-11.23, from ق-11.57): a card this phone won
// and has not been shown yet, once, on entering the portal. In practice a match prediction's card:
// a draw shows its card at once and counts as seen. Marked seen when it shows (POST /api/cards/seen),
// so a reload does not bring it back; it stays until closed (✕, «إغلاق» or Esc; a tap outside it does
// nothing, ق-11.97). Then the next one, if any.
// Not over a player (/watch/, /live/<id>): the picture first. No answer: nothing, never an error.

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { deviceId } from '../device/store';
import { api } from '../lib/api';
import { METHOD_NAME, MY_CARDS_KEY, TIER_WON, useMyCards, type MyCard } from '../lib/myCards';
import { onPlayer } from './AnnouncementBar';
import { CardCode } from './CardCode';
import { CardDialog } from './CardDialog';

export function winLine(c: Pick<MyCard, 'method' | 'match' | 'tier'>): string {
  // T131.3 (ق-11.92): which prize: «أصبت النتيجة بالضبط في مباراة الهلال × النصر.»
  if (c.method === 'prediction' && c.tier) return c.match ? `${TIER_WON[c.tier]} في مباراة ${c.match}.` : `${TIER_WON[c.tier]}.`;
  if (c.method === 'prediction') return c.match ? `أصبت توقع مباراة ${c.match}.` : 'أصبت توقع المباراة.';
  return `من ${METHOD_NAME[c.method]}.`;
}

export function WinNotice() {
  const { pathname } = useLocation();
  const qc = useQueryClient();
  const q = useMyCards();
  // marked seen in this visit: it stays on the screen while the answer changes under it, until closed
  const [marked, setMarked] = useState<number[]>([]);
  const [closed, setClosed] = useState<number[]>([]);
  const seen = useMutation({
    mutationFn: (id: number) => api.post('/api/cards/seen', { deviceId: deviceId(), ids: [id] }),
    onMutate: (id) => setMarked((m) => [...m, id]),
  });
  // the oldest first (the answer is the newest first); no .at(): the network's older phones lack it
  const waiting = onPlayer(pathname) ? [] : (q.data?.items.filter((c) => !closed.includes(c.id) && (!c.seen || marked.includes(c.id))) ?? []);
  const card = waiting.length ? (waiting[waiting.length - 1] as MyCard) : null;
  const id = card?.id ?? null;
  const mark = seen.mutate;
  const done = id !== null && marked.includes(id);
  useEffect(() => {
    if (id !== null && !done) mark(id);
  }, [id, done, mark]);
  if (!card) return null;
  const close = () => {
    setClosed((c) => [...c, card.id]);
    void qc.invalidateQueries({ queryKey: MY_CARDS_KEY });
  };
  return (
    <CardDialog title="مبروك! ربحت كرتاً مجانياً" close={close}>
      <p className="text-sm">{winLine(card)}</p>
      <CardCode code={card.code} />
      <p className="text-sm text-muted">أدخله في صفحة دخول الشبكة. تجده أيضاً في «كروتي» من صفحة «المزيد».</p>
    </CardDialog>
  );
}
