// T130.1 — cards/downloaders.ts: who is left out of the hidden treasure for downloading over the
// owner's limit in any 24 hours in a row, and until when (decisions ق-11.66, ق-11.67, ق-11.75).

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Person } from '../../src/cards/claim.js';
import { excludedCounts, excludedUntil, GIB, untilFromHours, WINDOW_H, type DownloadRule } from '../../src/cards/downloaders.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';

// 8 December 2026, 15:20 UTC: in the hour H, 20 minutes after its start
const H = Math.floor(Date.parse('2026-12-08T15:00:00Z') / 3_600_000);
const NOW = H * 3600 + 1200;
const RULE: DownloadRule = { gb: 2, hours: 24 };
const dev = (n: number) => `device${String(n).padStart(16, '0')}`;
const who = (n: number, o: Partial<Person> = {}): Person => ({ ip: `10.9.${n}.3`, deviceId: dev(n), device: 'android', ...o });
const per = (entries: [number, number][]) => new Map(entries.map(([h, gb]) => [h, gb * GIB]));
/** The end of being left out for a crossing in hour h. */
const end = (h: number, hours = 24) => (h + 1 + hours) * 3600;

describe('untilFromHours', () => {
  it('the limit reached in an hour: left out until the start of the next hour plus the owner\'s hours; under it, not', () => {
    expect([GIB, WINDOW_H]).toEqual([1_073_741_824, 24]);
    expect(untilFromHours(per([[H, 2]]), RULE, NOW)).toBe(end(H));
    expect(untilFromHours(new Map([[H, 2 * GIB - 1]]), RULE, NOW)).toBeNull();
    expect(untilFromHours(new Map(), RULE, NOW)).toBeNull();
    // the owner's numbers
    expect(untilFromHours(per([[H, 1]]), { gb: 1, hours: 3 }, NOW)).toBe(end(H, 3));
    expect(untilFromHours(per([[H, 1]]), { gb: 1.5, hours: 3 }, NOW)).toBeNull();
  });

  it('any 24 hours in a row: two downloads 23 hours apart add up, 24 apart do not', () => {
    expect(untilFromHours(per([[H - 23, 1], [H, 1]]), RULE, NOW)).toBe(end(H));
    expect(untilFromHours(per([[H - 24, 1], [H, 1]]), RULE, NOW)).toBeNull();
    // the crossing was 10 hours ago: 14 hours and 40 minutes are left
    expect(untilFromHours(per([[H - 10, 2]]), RULE, NOW)).toBe(end(H - 10));
  });

  it('every hour of downloading while over the limit renews it; an hour without downloads does not', () => {
    // 2 GB at H - 30, then a little at H - 20 while the 24 hours were still over: renewed from H - 20
    expect(untilFromHours(per([[H - 30, 2], [H - 20, 0.1]]), RULE, NOW)).toBe(end(H - 20));
    // nothing since H - 30: the crossing alone, which ended 5 hours ago (H - 30 + 25 = H - 5)
    expect(untilFromHours(per([[H - 30, 2]]), RULE, NOW)).toBeNull();
    expect(untilFromHours(per([[H - 24, 2]]), RULE, NOW)).toBe(end(H - 24));
    expect(untilFromHours(per([[H - 25, 2]]), RULE, NOW)).toBeNull();
    // to the second: the last moment it holds is the second before its end
    expect(untilFromHours(per([[H - 24, 2]]), RULE, end(H - 24) - 1)).toBe(end(H - 24));
    expect(untilFromHours(per([[H - 24, 2]]), RULE, end(H - 24))).toBeNull();
  });
});

describe('excludedUntil and excludedCounts', () => {
  let db: Db;
  beforeEach(() => {
    db = openDatabase(':memory:');
    migrate(db);
    // phone 1 (an id), phone 2 (an id), and the address 10.9.9.3 with no id
    db.raw.exec(`INSERT INTO download_clients (id, device_id, last_ip, device, first_at, last_at) VALUES
      (1, '${dev(1)}', '10.9.1.3', 'android', 1, 1), (2, '${dev(2)}', '10.9.1.3', 'ios', 1, 1), (3, NULL, '10.9.9.3', 'other', 1, 1);`);
  });
  afterEach(() => db.close());
  const downloaded = (client: number, ip: string, gb: number, hour = H) =>
    db.prepare('INSERT INTO download_hours (hour, client_id, ip, bytes) VALUES (?, ?, ?, ?) ON CONFLICT (hour, client_id, ip) DO UPDATE SET bytes = bytes + excluded.bytes').run(hour, client, ip, gb * GIB);

  it('"either": the phone wherever it is, and its address whoever is on it', () => {
    downloaded(1, '10.9.1.3', 2);
    expect(excludedUntil(db, who(1), RULE, 'either', NOW)).toBe(end(H));
    expect(excludedUntil(db, who(1, { ip: '10.9.50.3' }), RULE, 'either', NOW)).toBe(end(H));
    expect(excludedUntil(db, who(2, { ip: '10.9.1.3' }), RULE, 'either', NOW)).toBe(end(H)); // phone 2 on phone 1's address
    expect(excludedUntil(db, who(1, { deviceId: null }), RULE, 'either', NOW)).toBe(end(H));
    expect(excludedUntil(db, who(2, { ip: '10.9.2.3' }), RULE, 'either', NOW)).toBeNull();
    expect(excludedUntil(db, who(4), RULE, 'either', NOW)).toBeNull();
  });

  it('"device": the phone alone; a browser with no id by its address', () => {
    downloaded(1, '10.9.1.3', 2);
    expect(excludedUntil(db, who(1, { ip: '10.9.50.3' }), RULE, 'device', NOW)).toBe(end(H));
    expect(excludedUntil(db, who(2, { ip: '10.9.1.3' }), RULE, 'device', NOW)).toBeNull();
    expect(excludedUntil(db, who(1, { deviceId: null }), RULE, 'device', NOW)).toBe(end(H));
    // a phone that never downloaded: nothing to look at
    expect(excludedUntil(db, who(7), RULE, 'device', NOW)).toBeNull();
  });

  it('the phone\'s downloads from several addresses add up; the address\'s from several phones add up ("either")', () => {
    downloaded(1, '10.9.1.3', 1);
    downloaded(1, '10.9.50.3', 1, H - 5);
    expect(excludedUntil(db, who(1, { ip: '10.9.77.3' }), RULE, 'device', NOW)).toBe(end(H));
    db.prepare('DELETE FROM download_hours').run();
    downloaded(1, '10.9.1.3', 1);
    downloaded(2, '10.9.1.3', 1);
    expect(excludedUntil(db, who(4, { ip: '10.9.1.3' }), RULE, 'either', NOW)).toBe(end(H));
    expect(excludedUntil(db, who(1, { ip: '10.9.77.3' }), RULE, 'device', NOW)).toBeNull();
    // a row counted for the phone and the address is counted once
    db.prepare('DELETE FROM download_hours').run();
    downloaded(1, '10.9.1.3', 1.5);
    expect(excludedUntil(db, who(1), RULE, 'either', NOW)).toBeNull();
  });

  it('only the hours that can still leave out someone are read, and all of them', () => {
    downloaded(1, '10.9.1.3', 2, H - 24 - 24);
    expect(excludedUntil(db, who(1), RULE, 'either', NOW)).toBeNull();
    // a crossing 24 hours ago (still holding), summed with an hour 23 before it
    downloaded(1, '10.9.1.3', 1, H - 24 - 23);
    downloaded(1, '10.9.1.3', 1, H - 24);
    expect(excludedUntil(db, who(1), RULE, 'either', NOW)).toBe(end(H - 24));
    expect(excludedCounts(db, RULE, NOW)).toEqual({ devices: 1, addresses: 1 });
  });

  it('a download going on counts in the hour now, for its client and its address', () => {
    downloaded(1, '10.9.1.3', 1);
    const running = [{ ip: '10.9.60.3', clientId: 1, bytes: GIB }];
    expect(excludedUntil(db, who(1), RULE, 'device', NOW, running)).toBe(end(H));
    expect(excludedUntil(db, who(1), RULE, 'device', NOW, [{ ip: '10.9.1.3', clientId: 2, bytes: GIB }])).toBeNull();
    expect(excludedUntil(db, who(1), RULE, 'either', NOW, [{ ip: '10.9.1.3', clientId: 2, bytes: GIB }])).toBe(end(H));
    expect(excludedUntil(db, who(9, { deviceId: null }), RULE, 'either', NOW, [{ ip: '10.9.9.3', clientId: null, bytes: 2 * GIB }])).toBe(end(H));
  });

  it('the owner\'s count: devices with an id over the limit, and addresses', () => {
    expect(excludedCounts(db, RULE, NOW)).toEqual({ devices: 0, addresses: 0 });
    downloaded(1, '10.9.1.3', 1);
    downloaded(1, '10.9.50.3', 1);
    downloaded(3, '10.9.9.3', 2);
    // phone 1 over (2 GB from two addresses); neither of its addresses; the address with no id over
    expect(excludedCounts(db, RULE, NOW)).toEqual({ devices: 1, addresses: 1 });
    expect(excludedCounts(db, RULE, NOW, [{ ip: '10.9.1.3', clientId: 2, bytes: GIB }, { ip: '10.9.70.3', clientId: null, bytes: 2 * GIB }])).toEqual({ devices: 1, addresses: 3 });
    expect(excludedCounts(db, RULE, NOW, [{ ip: '10.9.80.3', clientId: 2, bytes: 2 * GIB }])).toEqual({ devices: 2, addresses: 2 });
    // the client of an address with no id is no device
    expect(excludedCounts(db, RULE, NOW, [{ ip: '10.9.81.3', clientId: 3, bytes: 2 * GIB }])).toEqual({ devices: 1, addresses: 2 });
    expect(excludedCounts(db, RULE, end(H))).toEqual({ devices: 0, addresses: 0 });
  });
});
