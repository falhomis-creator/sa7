import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { bootRun, dueRun, SyncScheduler, yemenClock } from '../../src/jellyfin/schedule.js';
import type { CatalogSync, RunKind, RunSource } from '../../src/jellyfin/sync.js';

const at = (iso: string): number => Date.parse(iso);
const cfg = { intervalMin: 15, nightlyAt: '04:00' };

describe('yemenClock', () => {
  it('is UTC+3', () => {
    expect(yemenClock(at('2026-12-01T00:30:00Z'))).toEqual({ day: '2026-12-01', minutes: 3 * 60 + 30 });
    expect(yemenClock(at('2026-11-30T22:00:00Z'))).toEqual({ day: '2026-12-01', minutes: 60 });
  });
});

describe('dueRun', () => {
  it('runs the nightly full sync once, at 04:00 Yemen time', () => {
    const s = { lastIncrementalAt: at('2026-12-01T00:59:00Z'), lastNightlyDay: '2026-11-30' };
    expect(dueRun(at('2026-12-01T00:59:00Z'), s, cfg)).toBeNull(); // 03:59 Yemen
    expect(dueRun(at('2026-12-01T01:00:00Z'), s, cfg)).toEqual({ kind: 'full', source: 'nightly' });
    expect(dueRun(at('2026-12-01T01:05:00Z'), { ...s, lastNightlyDay: '2026-12-01' }, cfg)).toBeNull();
  });
  it('runs an incremental sync every interval', () => {
    const s = { lastIncrementalAt: at('2026-12-01T10:00:00Z'), lastNightlyDay: '2026-12-01' };
    expect(dueRun(at('2026-12-01T10:14:00Z'), s, cfg)).toBeNull();
    expect(dueRun(at('2026-12-01T10:15:00Z'), s, cfg)).toEqual({ kind: 'incremental', source: 'timer' });
    expect(dueRun(at('2026-12-01T10:05:00Z'), s, { ...cfg, intervalMin: 5 })).toEqual({ kind: 'incremental', source: 'timer' });
  });
});

describe('bootRun', () => {
  it('is full when the last full run is missing or older than a day', () => {
    const now = at('2026-12-01T10:00:00Z');
    expect(bootRun(now, null)).toBe('full');
    expect(bootRun(now, now / 1000 - 25 * 3600)).toBe('full');
    expect(bootRun(now, now / 1000 - 3600)).toBe('incremental');
  });
});

describe('SyncScheduler', () => {
  const fakeSync = (lastFull: number | null) => {
    const started: { kind: RunKind; source: RunSource }[] = [];
    let busy = false;
    const s = {
      get running() {
        return busy ? { runId: 1, kind: 'full' as RunKind } : null;
      },
      lastFullAt: () => lastFull,
      start: (kind: RunKind, o: { source: RunSource }) => {
        started.push({ kind, source: o.source });
        return { runId: started.length, kind, done: Promise.resolve() };
      },
      setBusy: (b: boolean) => (busy = b),
    };
    return { s, started };
  };

  it('starts with a full run on a fresh database, then follows the settings table', () => {
    const db = openDatabase(':memory:');
    migrate(db);
    let now = at('2026-12-01T07:00:00Z'); // 10:00 Yemen, past 04:00: no nightly run today
    const { s, started } = fakeSync(null);
    const sch = new SyncScheduler(s as unknown as CatalogSync, db, { now: () => now, tickMs: 1e9 });
    sch.start();
    sch.stop();
    expect(started).toEqual([{ kind: 'full', source: 'boot' }]);
    now += 10 * 60_000;
    expect(sch.tick()).toBeNull();
    db.prepare("INSERT INTO settings (key, value) VALUES ('sync.interval_min', '5')").run();
    expect(sch.tick()).toEqual({ kind: 'incremental', source: 'timer' });
    s.setBusy(true);
    now += 60 * 60_000;
    expect(sch.tick()).toBeNull(); // a run is going
  });

  it('cleans the database at start-up and after each nightly run, never after an incremental one (T060)', async () => {
    const db = openDatabase(':memory:');
    migrate(db);
    let now = at('2026-12-01T00:30:00Z'); // 03:30 Yemen: tonight's run is still to come
    const { s, started } = fakeSync(at('2026-12-01T00:00:00Z') / 1000);
    let cleaned = 0;
    const sch = new SyncScheduler(s as unknown as CatalogSync, db, { now: () => now, tickMs: 1e9, housekeeping: () => cleaned++ });
    sch.start();
    sch.stop();
    expect([started.at(-1)?.kind, cleaned]).toEqual(['incremental', 1]);
    now += 15 * 60_000;
    expect(sch.tick()).toEqual({ kind: 'incremental', source: 'timer' });
    await Promise.resolve();
    expect(cleaned).toBe(1);
    now = at('2026-12-01T01:00:00Z'); // 04:00 Yemen
    expect(sch.tick()).toEqual({ kind: 'full', source: 'nightly' });
    await new Promise((r) => setTimeout(r, 0));
    expect(cleaned).toBe(2);
  });

  it('after the nightly run and its clean-up, and only then, the look at the NAS folders (decision ق-02)', async () => {
    const db = openDatabase(':memory:');
    migrate(db);
    let now = at('2026-12-01T00:30:00Z'); // 03:30 Yemen
    const { s } = fakeSync(at('2026-12-01T00:00:00Z') / 1000);
    const order: string[] = [];
    const sch = new SyncScheduler(s as unknown as CatalogSync, db, { now: () => now, tickMs: 1e9, housekeeping: () => order.push('clean'), afterNightly: () => order.push('nas') });
    sch.start();
    sch.stop();
    now += 15 * 60_000;
    expect(sch.tick()).toEqual({ kind: 'incremental', source: 'timer' });
    await new Promise((r) => setTimeout(r, 0));
    // the start-up clean-up; no look at start-up nor after an incremental run
    expect(order).toEqual(['clean']);
    now = at('2026-12-01T01:00:00Z'); // 04:00 Yemen
    expect(sch.tick()).toEqual({ kind: 'full', source: 'nightly' });
    await new Promise((r) => setTimeout(r, 0));
    expect(order).toEqual(['clean', 'clean', 'nas']);
    db.close();
  });

  it('ignores a bad value in the settings table', () => {
    const db = openDatabase(':memory:');
    migrate(db);
    db.prepare("INSERT INTO settings (key, value) VALUES ('sync.interval_min', '1'), ('sync.nightly_at', '\"25:99\"')").run();
    const sch = new SyncScheduler(fakeSync(null).s as unknown as CatalogSync, db);
    expect(sch.settings()).toEqual({ intervalMin: 15, nightlyAt: '04:00' });
  });
});
