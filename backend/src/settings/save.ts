// T070 — Saving settings (contract 6.4 steps 1, 2, 5; FR-301, FR-303; decisions m2-m4 of T066).
//
//   1. every key checked against settings/registry.ts; one bad value refuses the whole save (422
//      VALIDATION, details for the bad keys only) and every key of the save is logged "rejected"
//   2. the values written in one transaction; `inTx` runs inside it (T071: the nginx files, test,
//      reload) and may throw to undo everything: an AppError NGINX_REJECTED is logged "rolled_back"
//      with its details.output
//   3. after the commit: "applied" logged, then onApplied(keys) (PolicyCache.invalidate, ...)
// The nginx settings manager (src/nginx/manager.ts, T071) is this plus the nginx step.

import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import { crossCheck, REGISTRY, type SettingValue } from './registry.js';

export interface SaveOptions {
  db: Db;
  /** settings_audit.admin_user_id; null from a command-line tool. */
  adminUserId: number | null;
  /** Milliseconds. */
  now?: () => number;
  /** An extra check per key after the registry's (T071: live.dir exists, nginx can take the path). */
  extraCheck?: (key: string, value: SettingValue) => string | null;
  /** Inside the transaction, after the values are written. Throws to undo the whole save. */
  inTx?: (keys: string[]) => { reloaded: boolean; nginxFiles: string[] };
  /** After the commit only. */
  onApplied?: (keys: string[]) => void;
}

export interface SaveResult {
  applied: string[];
  reloaded: boolean;
  nginxFiles: string[];
}

const NOT_SAVED = 'not saved: another value of the same save was refused';

/** Stored value of a key as JSON text, or null when it has never been changed (the default). */
function stored(db: Db, key: string): string | null {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value ?? null;
}

/** The value in effect: stored if valid, else the registry's default. */
export function currentValue(db: Db, key: string): SettingValue | null {
  const d = REGISTRY.get(key);
  if (!d) return null;
  const raw = stored(db, key);
  if (raw === null) return d.default;
  try {
    const r = d.check(JSON.parse(raw));
    return r.ok ? r.value : d.default;
  } catch {
    return d.default;
  }
}

export function saveSettings(o: SaveOptions, changes: Record<string, unknown>): SaveResult {
  const { db } = o;
  const nowS = Math.floor((o.now ?? Date.now)() / 1000);
  const keys = Object.keys(changes);
  const audit = db.prepare('INSERT INTO settings_audit (changed_at, admin_user_id, key, old_value, new_value, result, message) VALUES (?, ?, ?, ?, ?, ?, ?)');
  const before = new Map(keys.map((k) => [k, stored(db, k)]));
  const log = (result: 'applied' | 'rejected' | 'rolled_back', why: (k: string) => string | null) => {
    for (const k of keys) audit.run(nowS, o.adminUserId, k, before.get(k) ?? null, JSON.stringify(changes[k]) ?? 'null', result, why(k));
  };

  if (keys.length === 0) throw new AppError('VALIDATION', { details: { changes: 'nothing to save' } });

  // 1. every key and value
  const details: Record<string, string> = Object.create(null) as Record<string, string>;
  const values = new Map<string, SettingValue>();
  for (const k of keys) {
    const d = REGISTRY.get(k); // a Map: "__proto__" or "constructor" are just unknown names
    if (!d) {
      details[k] = 'unknown setting';
      continue;
    }
    if (d.since) {
      details[k] = `not in use yet (comes with ${d.since})`;
      continue;
    }
    const r = d.check(changes[k]);
    if (!r.ok) {
      details[k] = r.why;
      continue;
    }
    const extra = o.extraCheck?.(k, r.value) ?? null;
    if (extra) details[k] = extra;
    else values.set(k, r.value);
  }
  if (Object.keys(details).length === 0) {
    Object.assign(details, crossCheck((k) => (values.has(k) ? values.get(k) : currentValue(db, k))));
  }
  if (Object.keys(details).length > 0) {
    log('rejected', (k) => details[k] ?? NOT_SAVED);
    throw new AppError('VALIDATION', { details: { ...details } });
  }

  // 2. one transaction; the nginx step (T071) may undo it
  let result: SaveResult;
  try {
    result = db.tx(() => {
      const put = db.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at');
      for (const k of keys) put.run(k, JSON.stringify(values.get(k)), nowS);
      const nginx = o.inTx?.(keys) ?? { reloaded: false, nginxFiles: [] };
      return { applied: keys, ...nginx };
    });
  } catch (e) {
    if (e instanceof AppError && e.code === 'NGINX_REJECTED') {
      const out = String((e.details as { output?: unknown } | null)?.output ?? e.publicMessage);
      log('rolled_back', () => out);
    }
    throw e;
  }

  // 3. after the commit
  log('applied', () => (result.reloaded ? 'reloaded' : null));
  o.onApplied?.(keys);
  return result;
}
