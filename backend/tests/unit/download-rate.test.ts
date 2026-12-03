// T110 — The download speed policy (FR-1504; contract 5.4; data-model.md "006_downloads": the
// table of examples, each row here as it is there, and decisions ش3, ش7 to ش10 and ر1).

import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import {
  choiceOf, connectionRate, DOWNLOAD_DEFAULTS, downloadBudget, downloadRate, downloadSeconds, downloadTtl, effectiveRate, FLOOR_BPS, generalPolicy, INHERIT, MB,
  parseRateChoice, readDownloadSettings, resolveRate, type DownloadSettings, type RateLevels, type RatePolicy,
} from '../../src/downloads/rate.js';

const GB = 1024 * MB;
const H = 3600;
const D: DownloadSettings = { ...DOWNLOAD_DEFAULTS };
const ratio = (value: number): RatePolicy => ({ mode: 'ratio', value });
const fixed = (value: number): RatePolicy => ({ mode: 'fixed', value });
const file = (size: number | null, duration_s: number | null) => ({ size, duration_s });

describe('the examples of data-model.md "006_downloads", row by row', () => {
  const film = file(1.5 * GB, 2 * H); // 1,610,612,736 bytes

  it('a 2 hour film of 1.5 GB at 50%: 447,392 bytes/s, done in an hour', () => {
    const rate = downloadRate(ratio(50), film, D);
    expect(rate).toBe(447_392);
    expect(downloadSeconds(film.size, rate)).toBe(3601); // an hour, rounded up to whole seconds
  });

  it('the same film at 25%: about 0.85 MB/s, done in half an hour', () => {
    const rate = downloadRate(ratio(25), film, D);
    expect(rate).toBe(894_784);
    expect(rate / MB).toBeCloseTo(0.85, 2);
    expect(downloadSeconds(film.size, rate)).toBe(1801);
  });

  it('an episode of 45 minutes and 300 MB at 100%: about 114 KB/s, done in 45 minutes', () => {
    const rate = downloadRate(ratio(100), file(300 * MB, 2700), D);
    expect(rate).toBe(116_508);
    expect(Math.round(rate / 1024)).toBe(114);
    expect(downloadSeconds(300 * MB, rate)).toBe(2701);
  });

  it('a clip of 4 minutes and 20 MB at 200%: 43 KB/s would cut the connection, so the floor of 100 KB/s', () => {
    expect(Math.floor(downloadBudget(ratio(200), file(20 * MB, 240), D))).toBe(43_690);
    const rate = downloadRate(ratio(200), file(20 * MB, 240), D);
    expect(rate).toBe(FLOOR_BPS);
    expect(rate).toBe(102_400);
    expect(downloadSeconds(20 * MB, rate)).toBe(205); // about 3.5 minutes
  });

  it('an audio file without a recorded length at 50%: the general fixed speed (1 MB/s by default)', () => {
    expect(downloadRate(ratio(50), file(5 * MB, null), D)).toBe(1 * MB);
    expect(downloadRate(ratio(50), file(5 * MB, 0), D)).toBe(1 * MB);
    expect(downloadRate(ratio(50), file(null, 240), D)).toBe(1 * MB);
    expect(downloadRate(ratio(50), file(0, 240), D)).toBe(1 * MB);
    // the general fixed speed as it is set, kept even while the general mode is "ratio" (ش10 أ)
    expect(downloadRate(ratio(50), file(5 * MB, null), { ...D, mode: 'ratio', mbps: 2.5 })).toBe(2.5 * MB);
    // and when that speed is "no cap", no cap
    expect(downloadRate(ratio(50), file(5 * MB, null), { ...D, mbps: 0 })).toBe(0);
  });

  it('a 4K film of 2 hours and 20 GB at 20%: 14.2 MB/s is brought down to the ceiling, 4 MB/s (ر1)', () => {
    const big = file(20 * GB, 2 * H);
    const rate = downloadRate(ratio(20), big, D);
    expect(rate).toBe(4 * MB);
    expect(Math.round((downloadSeconds(big.size, rate) as number) / 60)).toBe(85);
  });

  it('the same film with the ceiling at 0: 14,913,080 bytes/s, done in 24 minutes', () => {
    const big = file(20 * GB, 2 * H);
    const rate = downloadRate(ratio(20), big, { ...D, ratioMaxMbps: 0 });
    expect(rate).toBe(14_913_080);
    expect(rate / MB).toBeCloseTo(14.2, 1);
    expect(Math.round((downloadSeconds(big.size, rate) as number) / 60)).toBe(24);
  });

  it('the first film with two downloads allowed per subscriber: each connection gets half', () => {
    const rate = downloadRate(ratio(50), film, { ...D, conn: 2 });
    expect(rate).toBe(223_696);
    expect(Math.round((downloadSeconds(film.size, rate) as number) / H)).toBe(2);
  });

  it('a fixed 2 MB/s for any file: 2,097,152 bytes/s; a fixed 0: no cap', () => {
    for (const f of [film, file(1, 1), file(null, null)]) expect(downloadRate(fixed(2), f, D)).toBe(2_097_152);
    expect(downloadRate(fixed(0), film, D)).toBe(0);
    expect(downloadSeconds(film.size, 0)).toBeNull();
    expect(downloadRate(fixed(0), film, { ...D, conn: 6 })).toBe(0); // no cap: nothing divided, no floor
  });
});

describe('the pieces of the computation', () => {
  it('the ceiling belongs to the ratio mode alone, before the connections share it', () => {
    const big = file(20 * GB, 2 * H);
    expect(downloadBudget(fixed(50), big, D)).toBe(50 * MB); // a fixed speed above the ceiling stays
    expect(downloadRate(fixed(50), big, D)).toBe(50 * MB);
    expect(downloadRate(ratio(20), big, { ...D, conn: 4 })).toBe(MB); // 4 MB/s shared by 4
    expect(downloadRate(ratio(20), big, { ...D, ratioMaxMbps: 0.5 })).toBe(0.5 * MB);
    // under the ceiling nothing changes
    expect(downloadRate(ratio(50), file(1.5 * GB, 2 * H), { ...D, ratioMaxMbps: 0.5 })).toBe(447_392);
    // the fallback when no length is known is the fixed speed as set, not the ceiling
    expect(downloadRate(ratio(50), file(5 * MB, null), { ...D, mbps: 10 })).toBe(10 * MB);
  });

  it('the floor is applied last, to one connection (ش10 ج): several small shares may add up to a little more', () => {
    expect(connectionRate(MB, 1)).toBe(MB);
    expect(connectionRate(MB, 4)).toBe(262_144);
    expect(connectionRate(0.1 * MB, 1)).toBe(104_857);
    expect(connectionRate(0.1 * MB, 2)).toBe(FLOOR_BPS); // 52 KB/s each would be under the floor
    expect(connectionRate(1, 1)).toBe(FLOOR_BPS);
    expect(connectionRate(0, 3)).toBe(0);
    expect(connectionRate(-5, 1)).toBe(0);
    expect(connectionRate(NaN, 1)).toBe(0);
    expect(Number.isInteger(connectionRate(1_000_001, 3))).toBe(true);
  });

  it('how long a download takes, and how long its link lasts (contract 4.2, ش10 هـ)', () => {
    expect(downloadSeconds(1000, 100)).toBe(10);
    expect(downloadSeconds(1001, 100)).toBe(11);
    expect(downloadSeconds(null, 100)).toBeNull();
    expect(downloadSeconds(0, 100)).toBeNull();
    expect(downloadSeconds(1000, 0)).toBeNull();
    // the time it takes × 1.5 + half an hour, between 1 and 24 hours
    expect(downloadTtl(1.5 * GB, 447_392)).toBe(Math.round(3601 * 1.5 + 1800)); // an hour's download: two hours
    expect(downloadTtl(20 * MB, MB)).toBe(H); // seconds: at least an hour
    expect(downloadTtl(20 * GB, FLOOR_BPS)).toBe(24 * H); // days: at most 24 hours
    // no cap, or a size that is not known: 6 hours
    expect(downloadTtl(1.5 * GB, 0)).toBe(6 * H);
    expect(downloadTtl(null, MB)).toBe(6 * H);
    expect(Number.isInteger(downloadTtl(1_234_567, 1001))).toBe(true);
  });
});

describe('which policy applies: the most specific level that has one (ش7)', () => {
  const none: RateLevels = { rt_tab_mode: 'inherit', rt_tab_value: null, rt_section_mode: 'inherit', rt_section_value: null, rt_title_mode: null, rt_title_value: null };

  it('nothing set anywhere: the general setting, in the mode it is in', () => {
    expect(effectiveRate(none, D)).toEqual({ mode: 'fixed', value: 1, from: 'global' });
    expect(effectiveRate(none, { ...D, mode: 'ratio', percent: 30 })).toEqual({ mode: 'ratio', value: 30, from: 'global' });
    expect(generalPolicy({ ...D, mbps: 0 })).toEqual({ mode: 'fixed', value: 0 });
    // a section in no tab: the tab's columns are NULL
    expect(effectiveRate({ ...none, rt_tab_mode: null }, D)).toEqual({ mode: 'fixed', value: 1, from: 'global' });
  });

  it('each level overrides everything above it, and only what is under it', () => {
    const tab: RateLevels = { ...none, rt_tab_mode: 'ratio', rt_tab_value: 50 };
    const section: RateLevels = { ...tab, rt_section_mode: 'fixed', rt_section_value: 2 };
    const title: RateLevels = { ...section, rt_title_mode: 'ratio', rt_title_value: 25 };
    expect(effectiveRate(tab, D)).toEqual({ mode: 'ratio', value: 50, from: 'tab' });
    expect(effectiveRate(section, D)).toEqual({ mode: 'fixed', value: 2, from: 'section' });
    expect(effectiveRate(title, D)).toEqual({ mode: 'ratio', value: 25, from: 'title' });
    expect(effectiveRate(title, D, { mode: 'fixed', value: 0 })).toEqual({ mode: 'fixed', value: 0, from: 'episode' });
    // an episode that follows its series; a title that follows its section; and so on up
    expect(effectiveRate(title, D, INHERIT)).toEqual({ mode: 'ratio', value: 25, from: 'title' });
    expect(effectiveRate({ ...title, rt_title_mode: 'inherit', rt_title_value: null }, D)).toEqual({ mode: 'fixed', value: 2, from: 'section' });
    expect(effectiveRate({ ...section, rt_section_mode: 'inherit', rt_section_value: null }, D)).toEqual({ mode: 'ratio', value: 50, from: 'tab' });
    // a lower level alone, with nothing above it
    expect(effectiveRate({ ...none, rt_title_mode: 'fixed', rt_title_value: 3 }, D)).toEqual({ mode: 'fixed', value: 3, from: 'title' });
    expect(effectiveRate(none, D, { mode: 'ratio', value: 100 })).toEqual({ mode: 'ratio', value: 100, from: 'episode' });
  });

  it('the scenarios of the story: a section at 50% under a general 1 MB/s; one film at a fixed 2 MB/s inside it', () => {
    const section: RateLevels = { ...none, rt_section_mode: 'ratio', rt_section_value: 50 };
    const twoHours = file(3 * GB, 2 * H);
    // whatever its size, a two hour film of that section takes about an hour
    for (const size of [0.7 * GB, 1.5 * GB, 3 * GB]) {
      const rate = downloadRate(effectiveRate(section, D), file(size, 2 * H), D);
      expect(Math.round((downloadSeconds(size, rate) as number) / 60)).toBe(60);
    }
    // an episode of another section: the general 1 MB/s
    expect(downloadRate(effectiveRate(none, D), file(300 * MB, 2700), D)).toBe(MB);
    // one film with its own fixed speed; the rest of the section stays on the ratio
    expect(downloadRate(effectiveRate({ ...section, rt_title_mode: 'fixed', rt_title_value: 2 }, D), twoHours, D)).toBe(2 * MB);
    expect(downloadRate(effectiveRate(section, D), twoHours, D)).toBe(Math.floor((3 * GB) / H));
  });

  it('resolveRate takes the levels in the order given; a stored pair that is not a whole policy is "inherit"', () => {
    expect(resolveRate([['section', INHERIT], ['tab', { mode: 'fixed', value: 5 }]], fixed(1))).toEqual({ mode: 'fixed', value: 5, from: 'tab' });
    expect(resolveRate([], ratio(50))).toEqual({ mode: 'ratio', value: 50, from: 'global' });
    expect(choiceOf('fixed', 2)).toEqual({ mode: 'fixed', value: 2 });
    expect(choiceOf('ratio', 50)).toEqual({ mode: 'ratio', value: 50 });
    expect(choiceOf('fixed', 0)).toEqual({ mode: 'fixed', value: 0 });
    for (const [m, v] of [['inherit', null], [null, null], [undefined, undefined], ['fixed', null], ['fast', 3], ['inherit', 4]] as const) expect(choiceOf(m, v)).toEqual(INHERIT);
  });
});

describe('the general setting, read from the settings table', () => {
  const fresh = () => {
    const db = openDatabase(':memory:');
    migrate(db);
    return db;
  };
  const set = (db: ReturnType<typeof fresh>, key: string, value: unknown) =>
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));

  it('the defaults of data-model.md: a fixed 1 MB/s, 50%, a ceiling of 4 MB/s, one download at a time', () => {
    const db = fresh();
    expect(readDownloadSettings(db)).toEqual({ mode: 'fixed', mbps: 1, percent: 50, ratioMaxMbps: 4, conn: 1 });
    expect(readDownloadSettings(db)).toEqual(DOWNLOAD_DEFAULTS);
    db.close();
  });

  it('what the owner saved; a value out of its range keeps its default alone', () => {
    const db = fresh();
    for (const [k, v] of [['dl.rate_mode', 'ratio'], ['dl.rate_mbps', 2.5], ['dl.rate_percent', 25], ['dl.ratio_max_mbps', 0], ['dl.conn_per_client', 3]] as const) set(db, k, v);
    expect(readDownloadSettings(db)).toEqual({ mode: 'ratio', mbps: 2.5, percent: 25, ratioMaxMbps: 0, conn: 3 });
    for (const [k, v] of [['dl.rate_mode', 'inherit'], ['dl.rate_mbps', 101], ['dl.rate_percent', 4], ['dl.ratio_max_mbps', -1], ['dl.conn_per_client', 7]] as const) set(db, k, v);
    expect(readDownloadSettings(db)).toEqual(DOWNLOAD_DEFAULTS);
    set(db, 'dl.rate_percent', 200);
    expect(readDownloadSettings(db)).toEqual({ ...DOWNLOAD_DEFAULTS, percent: 200 });
    db.close();
  });
});

describe('what the owner sends for one level (contract 6.2, 6.6)', () => {
  it('inherit without a value; a fixed speed of 0 or 0.1 to 100 in steps of 0.1; a whole percentage from 5 to 200', () => {
    const good: [unknown, unknown][] = [
      [{ mode: 'inherit', value: null }, INHERIT],
      [{ mode: 'inherit' }, INHERIT],
      [{ mode: 'fixed', value: 0 }, { mode: 'fixed', value: 0 }],
      [{ mode: 'fixed', value: 0.1 }, { mode: 'fixed', value: 0.1 }],
      [{ mode: 'fixed', value: 2.5 }, { mode: 'fixed', value: 2.5 }],
      [{ mode: 'fixed', value: 100 }, { mode: 'fixed', value: 100 }],
      [{ mode: 'ratio', value: 5 }, { mode: 'ratio', value: 5 }],
      [{ mode: 'ratio', value: 33 }, { mode: 'ratio', value: 33 }],
      [{ mode: 'ratio', value: 200 }, { mode: 'ratio', value: 200 }],
    ];
    for (const [sent, want] of good) expect(parseRateChoice(sent), JSON.stringify(sent)).toEqual({ ok: true, choice: want });
  });

  it('refuses anything else, with the reason', () => {
    const bad: unknown[] = [
      null, undefined, 'fixed', 5, [], ['fixed', 1], {},
      { mode: 'inherit', value: 1 }, { mode: 'inherit', value: 0 },
      { mode: 'fixed' }, { mode: 'fixed', value: null }, { mode: 'fixed', value: '1' }, { mode: 'fixed', value: -0.1 }, { mode: 'fixed', value: 100.1 },
      { mode: 'fixed', value: 0.05 }, { mode: 'fixed', value: 1.25 }, { mode: 'fixed', value: NaN }, { mode: 'fixed', value: Infinity },
      { mode: 'ratio' }, { mode: 'ratio', value: null }, { mode: 'ratio', value: 4 }, { mode: 'ratio', value: 201 }, { mode: 'ratio', value: 33.5 }, { mode: 'ratio', value: '50' },
      { mode: 'smart', value: 50 }, { mode: 'Fixed', value: 1 }, { value: 1 },
      { mode: 'fixed', value: 1, max: 4 }, { mode: 'inherit', from: 'tab' },
    ];
    for (const sent of bad) {
      const r = parseRateChoice(sent);
      expect(r.ok, JSON.stringify(sent)).toBe(false);
      if (!r.ok) expect(r.why.length).toBeGreaterThan(5);
    }
  });
});
