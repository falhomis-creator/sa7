// T135.1 — The owner's page «نافذة الهوتسبوت» (FR-1617; contract 6.12; decision ق-12):
//
//   GET /api/admin/hotspot   what the hotspot pages are told now (built fresh, as the file will
//                            say it within seconds), the settings, and the file's state
//
// The settings (hotspot.promo.enabled, .note, .cap_hours) are saved with PUT /api/admin/settings
// like every other one; app.ts rewrites the file right after any change under /api/admin/.
// The guard of /api/admin/* (admin/auth.ts) holds: from the server only, a session.

import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/db.js';
import { buildPromo, PROMO_PATH, readHotspotSettings, type HotspotPromo, type Promo, type PromoStatus } from './promo.js';

export interface HotspotAdminDeps {
  db: Db;
  now?: () => number;
  /** The file's writer (server.ts); without it the page says no file is written by this backend. */
  promo?: HotspotPromo;
}

export interface HotspotAdmin {
  promo: Promo;
  settings: { enabled: boolean; note: string; capHours: number };
  /** The path nginx answers on the portal's address. */
  path: string;
  file: (Omit<PromoStatus, 'writtenAt' | 'builtAt'> & { writtenAt: string | null; builtAt: string | null }) | null;
}

const iso = (s: number | null): string | null => (s === null ? null : new Date(s * 1000).toISOString().replace('.000Z', 'Z'));

export function adminHotspotRoutes(app: FastifyInstance, d: HotspotAdminDeps): void {
  const now = d.now ?? Date.now;
  app.get('/api/admin/hotspot', async (): Promise<HotspotAdmin> => {
    const st = d.promo?.status() ?? null;
    return {
      promo: buildPromo(d.db, Math.floor(now() / 1000)),
      settings: readHotspotSettings(d.db),
      path: PROMO_PATH,
      file: st ? { ...st, writtenAt: iso(st.writtenAt), builtAt: iso(st.builtAt) } : null,
    };
  });
}
