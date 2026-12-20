// T070 — settings/registry.ts: the same keys, defaults and ranges as data-model.md, and every reader
// in the backend takes exactly what the registry lets through (so what the owner saves is what runs).

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { minRating } from '../../src/stats/suggest.js';
import { minDevices } from '../../src/stats/trending.js';
import { describe, expect, it } from 'vitest';
import { readNewDays } from '../../src/catalog/badges.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { SyncScheduler } from '../../src/jellyfin/schedule.js';
import { readDownloadSettings } from '../../src/downloads/rate.js';
import { readWatchSettings } from '../../src/nas/watch.js';
import { readTreeSettings } from '../../src/nas/tree.js';
import { readCardSettings } from '../../src/cards/settings.js';
import { readLuckySettings } from '../../src/cards/lucky.js';
import { readTreasureSettings } from '../../src/cards/treasure.js';
import { readPredictEnabled, readPredictNote } from '../../src/cards/predict.js';
import { readHotspotSettings } from '../../src/hotspot/promo.js';
import { readRateSettings } from '../../src/playback/rate.js';
import { readRaffleEnabled, readRaffleHours, readRaffleRepeatDays } from '../../src/cards/raffle.js';
import { crossCheck, REGISTRY, SETTINGS } from '../../src/settings/registry.js';
import { readStreamPolicy } from '../../src/stream/authorize.js';
import type { CatalogSync } from '../../src/jellyfin/sync.js';

const DOC = readFileSync(path.resolve(import.meta.dirname, '../../../specs/001-sa7-portal/data-model.md'), 'utf8');

/** The rows of "سجل الإعدادات": key, default (as written), range (as written), reload. */
function docRows(): { key: string; def: string; range: string; reload: boolean }[] {
  const start = DOC.indexOf('**سجل الإعدادات**');
  const table = DOC.slice(start, DOC.indexOf('\n\n**', start + 10));
  return table
    .split('\n')
    .filter((l) => /^\| `[a-z_.]+` \|/.test(l))
    .map((l) => {
      const c = l.split('|').map((x) => x.trim());
      return { key: (c[1] as string).replace(/`/g, ''), def: c[2] as string, range: c[3] as string, reload: (c[5] as string).includes('نعم') };
    });
}

describe('the registry and data-model.md', () => {
  const rows = docRows();
  it('the same keys, in the same order', () => {
    expect(rows.length).toBeGreaterThan(20);
    expect(SETTINGS.map((d) => d.key)).toEqual(rows.map((r) => r.key));
  });
  it('the same defaults', () => {
    for (const r of rows) {
      const d = REGISTRY.get(r.key);
      if (r.key === 'live.dir') expect(d?.default).toBeNull(); // from .env (SA7_LIVE_DIR)
      else if (r.key === 'stream.blocked_agents') expect(d?.default).toEqual(JSON.parse(/`(\[.*\])`/.exec(DOC.slice(DOC.indexOf('**قائمة الحظر الأولية**')))?.[1] as string));
      else expect(d?.default, r.key).toEqual(JSON.parse(r.def.replace(/`/g, '')));
    }
  });
  it('the same numeric ranges, and the same keys need a reload', () => {
    for (const r of rows) {
      const d = REGISTRY.get(r.key);
      expect(d?.reload, r.key).toBe(r.reload);
      const m = /^([\d.]+)–([\d.]+)/.exec(r.range);
      if (m) {
        expect([d?.min, d?.max], r.key).toEqual([Number(m[1]), Number(m[2])]);
        if (d?.default !== null && typeof d?.default === 'number') {
          expect(d.check(Number(m[1])).ok, `${r.key} min`).toBe(true);
          expect(d.check(Number(m[2])).ok, `${r.key} max`).toBe(true);
        }
      }
    }
  });
  it('every default passes its own check', () => {
    for (const d of SETTINGS) if (d.default !== null) expect(d.check(d.default).ok, d.key).toBe(true);
  });
});

describe('the readers take what the registry lets through, and nothing else', () => {
  const fresh = () => {
    const db = openDatabase(':memory:');
    migrate(db);
    return db;
  };
  const scheduler = (db: Db) => new SyncScheduler({} as CatalogSync, db);
  const readers: Record<string, (db: Db) => unknown> = {
    'stream.rate_factor': (db) => readRateSettings(db).factor,
    'stream.rate_min_kbps': (db) => readRateSettings(db).minKbps,
    'stream.rate_max_kbps': (db) => readRateSettings(db).maxKbps,
    'stream.burst_kb': (db) => readRateSettings(db).burstKb,
    'stream.remux_max_sessions': (db) => readStreamPolicy(db).remuxMax,
    'stream.blocked_agents': (db) => readStreamPolicy(db).blockedAgents,
    // T110: the general download speed policy
    'dl.rate_mode': (db) => readDownloadSettings(db).mode,
    'dl.rate_mbps': (db) => readDownloadSettings(db).mbps,
    'dl.rate_percent': (db) => readDownloadSettings(db).percent,
    'dl.ratio_max_mbps': (db) => readDownloadSettings(db).ratioMaxMbps,
    'dl.conn_per_client': (db) => readDownloadSettings(db).conn,
    'maintenance.enabled': (db) => readStreamPolicy(db).maintenance,
    'maintenance.message': (db) => readStreamPolicy(db).maintenanceMessage,
    'badges.new_days': readNewDays,
    'trending.min_devices': minDevices,
    'suggest.min_rating': minRating,
    'sync.interval_min': (db) => scheduler(db).settings().intervalMin,
    'sync.nightly_at': (db) => scheduler(db).settings().nightlyAt,
    // decision ق-02: the look at the NAS folders
    'nas.watch_enabled': (db) => readWatchSettings(db).enabled,
    'nas.watch_shares': (db) => readWatchSettings(db).shares,
    'nas.watch_ignore': (db) => readWatchSettings(db).ignore,
    // decision ق-14: the picture of the NAS's folders
    'nas.tree_enabled': (db) => readTreeSettings(db).enabled,
    'nas.tree_parallel': (db) => readTreeSettings(db).parallel,
    'nas.tree_max_minutes': (db) => readTreeSettings(db).maxMinutes,
    // decision ق-11 (T129.1): the free cards
    'cards.enabled': (db) => readCardSettings(db).enabled,
    'cards.daily_cap': (db) => readCardSettings(db).dailyCap,
    'cards.repeat_block': (db) => readCardSettings(db).repeatBlock,
    'cards.repeat_days': (db) => readCardSettings(db).repeatDays,
    'cards.repeat_by': (db) => readCardSettings(db).repeatBy,
    // T129.3: the lucky hour
    'cards.lucky.enabled': (db) => readLuckySettings(db).enabled,
    'cards.lucky.start': (db) => readLuckySettings(db).start,
    'cards.lucky.count': (db) => readLuckySettings(db).count,
    'cards.lucky.minutes': (db) => readLuckySettings(db).minutes,
    'cards.lucky.pool': (db) => readLuckySettings(db).poolId,
    // T129.4: the hidden treasure
    'cards.treasure.enabled': (db) => readTreasureSettings(db).enabled,
    'cards.treasure.seconds': (db) => readTreasureSettings(db).seconds,
    'cards.treasure.chance': (db) => readTreasureSettings(db).chance,
    'cards.treasure.daily': (db) => readTreasureSettings(db).daily,
    'cards.treasure.pool': (db) => readTreasureSettings(db).poolId,
    // T130.1: downloaders left out, the owner's texts
    'cards.treasure.dl_block': (db) => readTreasureSettings(db).dlBlock,
    'cards.treasure.dl_gb': (db) => readTreasureSettings(db).dlGb,
    'cards.treasure.dl_hours': (db) => readTreasureSettings(db).dlHours,
    'cards.treasure.note': (db) => readTreasureSettings(db).note,
    'cards.treasure.dl_note': (db) => readTreasureSettings(db).dlNote,
    'cards.predict.enabled': (db) => readPredictEnabled(db),
    // T131.2: the general text (null when empty: the registry keeps '')
    'cards.predict.note': (db) => readPredictNote(db) ?? '',
    // T141.1: the raffle
    'cards.raffle.enabled': (db) => readRaffleEnabled(db),
    'cards.raffle.winners_hours': (db) => readRaffleHours(db),
    'cards.raffle.repeat_days': (db) => readRaffleRepeatDays(db),
    // T135.1 (ق-12): «نافذة الهوتسبوت»
    'hotspot.promo.enabled': (db) => readHotspotSettings(db).enabled,
    'hotspot.promo.note': (db) => readHotspotSettings(db).note,
    'hotspot.promo.cap_hours': (db) => readHotspotSettings(db).capHours,
  };
  const candidates = (key: string): unknown[] => {
    const d = REGISTRY.get(key);
    const base: unknown[] = ['5', null, true, false, [], {}, -1, 0, 1, 1.5, 2.5, 7, 64, 255, 256, 4096, 4097, 20480, 20481, 65536, 65537, '04:00', '24:00', '4:00', 'x'];
    if (d?.min !== undefined && d.max !== undefined && typeof d.default === 'number') base.push(d.min, d.max, d.min - 1, d.max + 1, d.min - 0.5, d.max + 0.5);
    if (key === 'dl.rate_mode') base.push('fixed', 'ratio', 'inherit', 'Fixed', '');
    if (key === 'cards.repeat_by') base.push('either', 'device', 'ip', 'Device', '');
    if (key === 'cards.daily_cap') base.push(100000, 100001, 99999.5);
    if (key === 'cards.lucky.start') base.push('21:00', '00:00', '23:59', '9:00', '21:60', ' 21:00', '21:00:00');
    if (key === 'cards.lucky.pool' || key === 'cards.treasure.pool') base.push(3, 999_999_999, 1_000_000_000, 2.5, '3');
    if (key === 'dl.rate_mbps' || key === 'dl.ratio_max_mbps') base.push(0.1, 0.05, 0.3, 99.9, 99.95, 12.34);
    if (key === 'cards.treasure.dl_gb') base.push(0.5, 0.25, 1.3, 1.5, 2.25, 999.5, 1000, 1000.5, '2');
    if (key === 'cards.treasure.note' || key === 'cards.treasure.dl_note' || key === 'cards.predict.note') base.push('', '  ', 'شاهد واربح', 'سطر\nثانٍ', ' سطر\r\nثانٍ ', 'م'.repeat(300), 'م'.repeat(301), 'tab\tx', 'bell\u0007');
    if (key === 'hotspot.promo.note') base.push('', '  ', 'أهلاً', 'سطر\nثانٍ', 'م'.repeat(200), 'م'.repeat(201), 'tab\tx', 'bell\u0007');
    if (key === 'maintenance.message') base.push('نعود قريباً', 'سطر\nثانٍ', 'م'.repeat(300), 'م'.repeat(301), '  ', 'tab\tx');
    if (key === 'stream.blocked_agents') base.push(['wget', 'aria2'], ['x'], ['a'.repeat(60)], ['a'.repeat(61)], Array.from({ length: 200 }, (_, i) => `agent${i}`), Array.from({ length: 201 }, (_, i) => `agent${i}`));
    if (key === 'nas.watch_shares') base.push(['sa7-02'], ['sa7-02', 'SA7-02', ' sa7-03 '], ['a/b'], ['قسم'], Array.from({ length: 20 }, (_, i) => `s${i}`), Array.from({ length: 21 }, (_, i) => `s${i}`));
    if (key === 'nas.watch_ignore') base.push(['NVR'], ['قسم الجوال', 'قسم  الجوال'], ['a/b'], [''], ['م'.repeat(120)], ['م'.repeat(121)], Array.from({ length: 100 }, (_, i) => `f${i}`), Array.from({ length: 101 }, (_, i) => `f${i}`));
    return base;
  };
  for (const [key, read] of Object.entries(readers)) {
    it(key, () => {
      const d = REGISTRY.get(key);
      expect(d).toBeDefined();
      for (const v of candidates(key)) {
        const db = fresh();
        db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(key, JSON.stringify(v));
        const r = d?.check(v);
        const got = read(db);
        if (r?.ok) {
          const want = key === 'stream.blocked_agents' ? [...new Set((r.value as string[]).map((a) => a.toLowerCase()))] : r.value;
          expect(got, `${key} = ${JSON.stringify(v)} is saved, so it must run`).toEqual(want);
        } else {
          // refused by the registry: the reader must not run it either (it falls back to the default)
          const def = key === 'stream.blocked_agents' ? d?.default : d?.default;
          if (JSON.stringify(got) !== JSON.stringify(def)) {
            // a reader may be more lenient only for values the registry would store differently (rounding)
            expect.fail(`${key} = ${JSON.stringify(v)}: refused by the registry, but the reader runs ${JSON.stringify(got)}`);
          }
        }
        db.close();
      }
    });
  }
});

describe('checks between keys', () => {
  it('the speed floor may not be above its ceiling', () => {
    const v: Record<string, unknown> = { 'stream.rate_min_kbps': 3000, 'stream.rate_max_kbps': 2048 };
    expect(Object.keys(crossCheck((k) => v[k]))).toEqual(['stream.rate_min_kbps']);
    v['stream.rate_max_kbps'] = 3000;
    expect(crossCheck((k) => v[k])).toEqual({});
  });
});
