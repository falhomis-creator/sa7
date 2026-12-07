// T129.4 — Is a way of giving cards offered to subscribers? The same answer for the lucky hour
// (T129.3, decision ق-11.36) and the hidden treasure (ق-11.42): the general switch, the method's
// own switch, and its pool, chosen, still there and not archived. An empty pool is offered: the
// subscriber is told the cards ran out, the owner is warned before.

import type { Db } from '../db/db.js';
import { readCardSettings } from './settings.js';

/** Why a method is not offered; null when it is. */
export type OfferProblem = 'system_off' | 'off' | 'no_pool' | 'pool_gone' | 'pool_archived';

export function offerProblem(db: Db, enabled: boolean, poolId: number | null): OfferProblem | null {
  if (!readCardSettings(db).enabled) return 'system_off';
  if (!enabled) return 'off';
  if (poolId === null) return 'no_pool';
  const p = db.prepare('SELECT archived FROM card_pools WHERE id = ?').get(poolId) as { archived: number } | undefined;
  if (!p) return 'pool_gone';
  return p.archived === 1 ? 'pool_archived' : null;
}

/** The method's pool as the owner's page shows it; null when none is chosen or it is gone. */
export function poolView(db: Db, poolId: number | null): { id: number; name: string; available: number; archived: boolean } | null {
  if (poolId === null) return null;
  const p = db.prepare("SELECT id, name, archived, (SELECT COUNT(*) FROM cards c WHERE c.pool_id = p.id AND c.status = 'available') AS available FROM card_pools p WHERE id = ?").get(poolId) as
    | { id: number; name: string; archived: number; available: number }
    | undefined;
  return p ? { id: p.id, name: p.name, available: p.available, archived: p.archived === 1 } : null;
}
