// T129.6 — The congratulations panel (FR-1612; decision ق-11.23, from ق-11.57): a card this phone won
// and has not been shown yet, once, on entering the portal. In practice a match prediction's card:
// a draw shows its card at once and counts as seen. Marked seen when it shows (POST /api/cards/seen),
// so a reload does not bring it back; it stays until closed (✕, «إغلاق» or Esc; a tap outside it does
// nothing, ق-11.97). Then the next one, if any.
// Not over a player (/watch/, /live/<id>): the picture first. No answer: nothing, never an error.
// T132 (ق-11.104): a prediction's winner may take several cards; those of one prize (`prize`) show
// in one panel, every one with its copy button, and are marked seen together.
// T141.3 (ق-11.123, ق-11.136): a raffle's winner is told the raffle by its name, and the panel ends
// with «افتح كروتي».

import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router';
import { deviceId } from '../device/store';
import { api } from '../lib/api';
import { counted } from '../lib/format';
import { CARDS, METHOD_NAME, MY_CARDS_KEY, TIER_WON, useMyCards, type MyCard } from '../lib/myCards';
import { onPlayer } from './AnnouncementBar';
import { CardCodes } from './CardCode';
import { CardDialog } from './CardDialog';

export function winLine(c: Pick<MyCard, 'method' | 'match' | 'tier' | 'raffle'>): string {
  if (c.method === 'raffle') return c.raffle ? `فزت في قرعة «${c.raffle}».` : 'فزت في القرعة.';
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
    mutationFn: (ids: number[]) => api.post('/api/cards/seen', { deviceId: deviceId(), ids }),
    onMutate: (ids) => setMarked((m) => [...m, ...ids]),
  });
  // the oldest first (the answer is the newest first); no .at(): the network's older phones lack it
  const waiting = onPlayer(pathname) ? [] : (q.data?.items.filter((c) => !closed.includes(c.id) && (!c.seen || marked.includes(c.id))) ?? []);
  const card = waiting.length ? (waiting[waiting.length - 1] as MyCard) : null;
  // the cards of its prize with it, the first first (T132)
  const group = card === null ? [] : card.prize == null ? [card] : waiting.filter((c) => c.prize === card.prize).sort((a, b) => a.id - b.id);
  const ids = group.map((c) => c.id).join(',');
  const mark = seen.mutate;
  // the group is marked together: its first one tells
  const done = card !== null && marked.includes(card.id);
  useEffect(() => {
    if (ids && !done) mark(ids.split(',').map(Number));
  }, [ids, done, mark]);
  if (!card) return null;
  const close = () => {
    setClosed((c) => [...c, ...group.map((x) => x.id)]);
    void qc.invalidateQueries({ queryKey: MY_CARDS_KEY });
  };
  const many = group.length > 1;
  return (
    <CardDialog title={many ? 'مبروك! ربحت كروتاً مجانية' : 'مبروك! ربحت كرتاً مجانياً'} close={close}>
      <p className="text-sm">
        {winLine(card)}
        {many && ` لك ${counted(group.length, CARDS)}.`}
      </p>
      <CardCodes cards={group} />
      <p className="text-sm text-muted">
        {many ? 'أدخل كل كرت منها في صفحة دخول الشبكة. تبقى محفوظة في «كروتي».' : 'أدخله في صفحة دخول الشبكة. يبقى محفوظاً في «كروتي».'}
      </p>
      <Link to="/my-cards" onClick={close} className="block w-full rounded-full border border-accent py-2.5 text-center font-medium text-accent">
        افتح كروتي
      </Link>
    </CardDialog>
  );
}
