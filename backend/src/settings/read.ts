// Reading one value from the settings table (data-model.md, "settings").
// T070 adds the full registry of keys, ranges and the admin API; until then each caller passes its
// own default and check. A missing, unreadable or out-of-range value falls back to the default, so
// a bad row can never stop the backend.

import type { Db } from '../db/db.js';

export function readSetting<T>(db: Db, key: string, fallback: T, valid: (v: unknown) => v is T): T {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  if (!row) return fallback;
  try {
    const v: unknown = JSON.parse(row.value);
    return valid(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

export const isIntIn =
  (min: number, max: number) =>
  (v: unknown): v is number =>
    Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

/** A finite number (whole or not) within [min, max], e.g. stream.rate_factor (1.0-4.0). */
export const isNumIn =
  (min: number, max: number) =>
  (v: unknown): v is number =>
    typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max;

export const isClockTime = (v: unknown): v is string => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);
