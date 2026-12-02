// T070 — "الحماية والسرعة" (FR-301, FR-303; contract 6.4; data-model.md "settings", "settings_audit").
//
//   GET /api/admin/settings          { values, meta } for every key of settings/registry.ts
//   PUT /api/admin/settings          { changes: { key: value } } -> settings/save.ts (T071: the
//                                    nginx settings manager, which adds the nginx files step)
//   GET /api/admin/settings/audit    ?limit=1-500 (50): the newest saves, applied or not
// After a save the settings caches are read again at once (onApplied), so a new speed reaches
// the next request of a viewing in progress, without cutting it (FR-302).

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import { SETTINGS, type SettingValue } from '../settings/registry.js';
import { currentValue, saveSettings, type SaveOptions, type SaveResult } from '../settings/save.js';

export interface ProtectionDeps {
  db: Db;
  now?: () => number;
  /** The settings caches to drop after a save (PolicyCache.invalidate...). */
  onApplied?: (keys: string[]) => void;
  /** How a save is done; settings/save.ts until T071 gives the nginx manager. */
  save?: (o: SaveOptions, changes: Record<string, unknown>) => SaveResult;
}

export function allValues(db: Db): Record<string, SettingValue | null> {
  return Object.fromEntries(SETTINGS.map((d) => [d.key, currentValue(db, d.key)]));
}

export function settingsMeta(): Record<string, { default: SettingValue | null; min: number | null; max: number | null; unit: string | null; reload: boolean; since: string | null }> {
  return Object.fromEntries(SETTINGS.map((d) => [d.key, { default: d.default, min: d.min ?? null, max: d.max ?? null, unit: d.unit ?? null, reload: d.reload, since: d.since ?? null }]));
}

const putBody = z.object({ changes: z.record(z.string().max(100), z.unknown()) }).strict();

interface AuditRow {
  changed_at: number;
  key: string;
  old_value: string | null;
  new_value: string;
  result: string;
  message: string | null;
  username: string | null;
}
const parse = (s: string | null): unknown => {
  if (s === null) return null;
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
};

export function adminProtectionRoutes(app: FastifyInstance, d: ProtectionDeps): void {
  const save = d.save ?? saveSettings;

  app.get('/api/admin/settings', async () => ({ values: allValues(d.db), meta: settingsMeta() }));

  app.put('/api/admin/settings', async (req) => {
    const body = putBody.safeParse(req.body ?? {});
    if (!body.success) throw new AppError('VALIDATION', { details: { body: '{ "changes": { "<key>": value } }' } });
    const r = save({ db: d.db, adminUserId: req.admin?.id ?? null, ...(d.now ? { now: d.now } : {}), ...(d.onApplied ? { onApplied: d.onApplied } : {}) }, body.data.changes);
    req.log.info({ admin: req.admin?.username, keys: r.applied, reloaded: r.reloaded }, 'settings saved');
    return { applied: r.applied, reloaded: r.reloaded, values: allValues(d.db) };
  });

  app.get<{ Querystring: { limit?: string } }>('/api/admin/settings/audit', async (req) => {
    const raw = req.query.limit;
    if (raw !== undefined && !/^\d{1,3}$/.test(raw)) throw new AppError('BAD_REQUEST');
    const limit = Math.min(Math.max(Number(raw ?? 50), 1), 500);
    const rows = d.db
      .prepare(
        `SELECT a.changed_at, a.key, a.old_value, a.new_value, a.result, a.message, u.username
         FROM settings_audit a LEFT JOIN admin_users u ON u.id = a.admin_user_id ORDER BY a.changed_at DESC, a.id DESC LIMIT ?`,
      )
      .all(limit) as unknown as AuditRow[];
    return {
      items: rows.map((r) => ({
        changedAt: new Date(Number(r.changed_at) * 1000).toISOString(),
        key: r.key,
        oldValue: parse(r.old_value),
        newValue: parse(r.new_value),
        result: r.result,
        message: r.message,
        admin: r.username,
      })),
    };
  });
}
