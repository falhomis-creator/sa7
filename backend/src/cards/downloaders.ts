// T130.1 — Who is left out of the hidden treasure for downloading too much (decisions ق-11.66,
// ق-11.67, ق-11.75; data-model.md "015_download_hours").
//
// A device or an address whose downloads through the portal reached the owner's limit in any 24 hours
// in a row is left out from the hour it did, for the owner's number of hours, and for as long as it
// stays over. Per hour from download_hours (the hour a request ended, written from nginx's log), and
// the downloads still running, at what they were let through (decision ق-01.10), in the hour now.
// Who is who follows cards.repeat_by: "either" the device and its address, "device" the device alone,
// and a browser with no id by its address in both.

import type { Db } from '../db/db.js';
import { hourOf } from '../downloads/usage.js';
import type { Person } from './claim.js';
import type { RepeatBy } from './settings.js';

/** The limit is in GB as fileSize() shows them: 1024^3 bytes. */
export const GIB = 1_073_741_824;
/** Hours summed for the limit: any 24 in a row. */
export const WINDOW_H = 24;

export interface DownloadRule {
  /** Gigabytes in WINDOW_H hours. */
  gb: number;
  /** Hours left out after the hour the limit was reached. */
  hours: number;
}

/** A download going on now: its address, its client (download_clients.id) when known, and what it sent so far at most. */
export interface Running {
  ip: string;
  clientId: number | null;
  bytes: number;
}

/**
 * When being left out ends (seconds), from bytes per hour; null when not left out. The last hour h
 * with downloads in it whose 24 hours (h and the 23 before it) reached the limit: left out until the
 * start of the hour after it, plus `hours`. So never less than `hours` from the moment the limit was
 * reached, and renewed by every hour of downloading while over it; an hour with no downloads does
 * not renew it, though the 24 hours before it may still be over (else one burst would count twice).
 */
export function untilFromHours(perHour: ReadonlyMap<number, number>, rule: DownloadRule, nowS: number): number | null {
  const limit = rule.gb * GIB;
  const now = hourOf(nowS * 1000);
  // the hours that can still leave out someone now: h + 1 + hours > now
  for (let h = now; h >= now - rule.hours; h--) {
    let sum = 0;
    for (let k = h - WINDOW_H + 1; k <= h; k++) sum += perHour.get(k) ?? 0;
    // h >= now - hours, so its end is after now
    if (sum >= limit && (perHour.get(h) ?? 0) > 0) return (h + 1 + rule.hours) * 3600;
  }
  return null;
}

const firstHour = (nowS: number, rule: DownloadRule): number => hourOf(nowS * 1000) - rule.hours - WINDOW_H + 1;

/** The clients of this browser's id (one at most: device_id is unique). */
function deviceClients(db: Db, deviceId: string | null): number[] {
  if (!deviceId) return [];
  return (db.prepare('SELECT id FROM download_clients WHERE device_id = ?').all(deviceId) as { id: number }[]).map((r) => Number(r.id));
}

/** When this person stops being left out (seconds), or null. */
export function excludedUntil(db: Db, who: Person, rule: DownloadRule, repeatBy: RepeatBy, nowS: number, running: readonly Running[] = []): number | null {
  const clients = deviceClients(db, who.deviceId);
  const byIp = repeatBy === 'either' || who.deviceId === null;
  if (clients.length === 0 && !byIp) return null;
  const marks = clients.map(() => '?').join(', ');
  const where = [clients.length ? `client_id IN (${marks})` : null, byIp ? 'ip = ?' : null].filter(Boolean).join(' OR ');
  const rows = db
    .prepare(`SELECT hour, SUM(bytes) AS bytes FROM download_hours WHERE hour >= ? AND (${where}) GROUP BY hour`)
    .all(firstHour(nowS, rule), ...clients, ...(byIp ? [who.ip] : [])) as { hour: number; bytes: number }[];
  const perHour = new Map(rows.map((r) => [Number(r.hour), Number(r.bytes)]));
  const now = hourOf(nowS * 1000);
  for (const r of running) {
    if ((r.clientId !== null && clients.includes(r.clientId)) || (byIp && r.ip === who.ip)) perHour.set(now, (perHour.get(now) ?? 0) + r.bytes);
  }
  return untilFromHours(perHour, rule, nowS);
}

/** How many are left out now (the owner's page): devices with an id, and addresses. */
export function excludedCounts(db: Db, rule: DownloadRule, nowS: number, running: readonly Running[] = []): { devices: number; addresses: number } {
  const from = firstHour(nowS, rule);
  const now = hourOf(nowS * 1000);
  const add = (m: Map<string, Map<number, number>>, key: string, hour: number, bytes: number) => {
    let per = m.get(key);
    if (!per) m.set(key, (per = new Map()));
    per.set(hour, (per.get(hour) ?? 0) + bytes);
  };
  const devices = new Map<string, Map<number, number>>();
  for (const r of db
    .prepare('SELECT h.client_id AS id, h.hour, SUM(h.bytes) AS bytes FROM download_hours h JOIN download_clients c ON c.id = h.client_id WHERE h.hour >= ? AND c.device_id IS NOT NULL GROUP BY h.client_id, h.hour')
    .all(from) as { id: number; hour: number; bytes: number }[])
    add(devices, String(r.id), Number(r.hour), Number(r.bytes));
  const addresses = new Map<string, Map<number, number>>();
  for (const r of db.prepare('SELECT ip, hour, SUM(bytes) AS bytes FROM download_hours WHERE hour >= ? GROUP BY ip, hour').all(from) as { ip: string; hour: number; bytes: number }[])
    add(addresses, r.ip, Number(r.hour), Number(r.bytes));
  if (running.length) {
    const withId = new Set((db.prepare('SELECT id FROM download_clients WHERE device_id IS NOT NULL').all() as { id: number }[]).map((r) => Number(r.id)));
    for (const r of running) {
      if (r.clientId !== null && withId.has(r.clientId)) add(devices, String(r.clientId), now, r.bytes);
      add(addresses, r.ip, now, r.bytes);
    }
  }
  const count = (m: Map<string, Map<number, number>>) => [...m.values()].filter((per) => untilFromHours(per, rule, nowS) !== null).length;
  return { devices: count(devices), addresses: count(addresses) };
}
