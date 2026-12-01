// T037 — Speed cap and first burst (FR-204, FR-205, contract 5.4, data-model.md "settings").
//
// rate.ts (T040, src/playback/rate.ts) answers two questions for every /s/ request:
//   rate  = clamp(bitrate / 8 × stream.rate_factor, rate_min, rate_max)   bytes per second
//           (unknown bitrate -> rate_max)
//   burst = stream.burst_kb × 1024 for the first request of a grant, or for a seek;
//           0 for a request that carries on from the previous one, or once the grant has had
//           6 bursts in the last 60 seconds.
//
// What the contract leaves open, pinned here (proposal, see the T037 notes):
//   "Where the previous request ended". A closed range (bytes=a-b) ends at b + 1. An open one
//   (bytes=a-, what browsers and VLC send) has no end the backend can see: nginx streams it and the
//   player may drop it at any moment. Its end is estimated as the most it could have delivered:
//       reach = start + its burst + rate × seconds since it began.
//   A request "carries on" when it starts between (previous start − B) and (reach + B), B being
//   the burst size; anything outside is a seek and gets a new burst. So:
//     - a download manager that asks for the next chunk, or drops and resumes, never gets a
//       second burst (SC-005);
//     - a viewer who jumps ahead or back by more than B gets a fresh fast start;
//     - small jumps (under 4 MB with the defaults: a few seconds of a film) play at the cap,
//       which is still 1.5 × the film's own speed.
//   "6 in 60 seconds" counts BURSTS, not requests (proposal): the contract wrote "6 requests", but
//   the iPhone and some Android players read a file in many closed ranges (several a minute), so
//   counting requests would take the seek burst away from them after the first minute. The
//   protection is the same: whatever a program gains by jumping around stays under 6 bursts a
//   minute per grant (6 × 4 MB with the defaults).
//   The memory of a grant is forgotten after 10 minutes without a request.

import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import {
  BurstTracker, RATE_DEFAULTS, downloadRate, isHighBitrate, readRateSettings, streamRate, type RateSettings,
} from '../../src/playback/rate.js';

const D = RATE_DEFAULTS;
const KB = 1024;
const MB = 1024 * 1024;

describe('settings (data-model.md)', () => {
  it('has the documented defaults', () => {
    expect(RATE_DEFAULTS).toEqual({ factor: 1.5, minKbps: 256, maxKbps: 2048, burstKb: 4096 });
  });

  const db = () => {
    const d = openDatabase(':memory:');
    migrate(d);
    return d;
  };
  const put = (d: ReturnType<typeof db>, rows: Record<string, string>) => {
    for (const [k, v] of Object.entries(rows)) d.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run(k, v);
  };

  it('reads the defaults from an empty table', () => {
    expect(readRateSettings(db())).toEqual(D);
  });
  it('reads what the owner saved', () => {
    const d = db();
    put(d, { 'stream.rate_factor': '2.25', 'stream.rate_min_kbps': '512', 'stream.rate_max_kbps': '8192', 'stream.burst_kb': '0' });
    expect(readRateSettings(d)).toEqual({ factor: 2.25, minKbps: 512, maxKbps: 8192, burstKb: 0 });
  });
  it('keeps the default of each key that is out of its range or of the wrong type, and only that key', () => {
    const d = db();
    put(d, { 'stream.rate_factor': '4.5', 'stream.rate_min_kbps': '"512"', 'stream.rate_max_kbps': '10240', 'stream.burst_kb': '65537' });
    expect(readRateSettings(d)).toEqual({ ...D, maxKbps: 10240 });
  });
  it.each([
    ['stream.rate_factor', '0.99'], ['stream.rate_factor', 'null'], ['stream.rate_min_kbps', '63'], ['stream.rate_min_kbps', '256.5'],
    ['stream.rate_max_kbps', '255'], ['stream.rate_max_kbps', '20481'], ['stream.burst_kb', '-1'], ['stream.burst_kb', 'true'],
  ])('%s = %s falls back', (key, value) => {
    const d = db();
    put(d, { [key]: value });
    expect(readRateSettings(d)).toEqual(D);
  });
  it('accepts the edges of each range', () => {
    const d = db();
    put(d, { 'stream.rate_factor': '1', 'stream.rate_min_kbps': '4096', 'stream.rate_max_kbps': '20480', 'stream.burst_kb': '65536' });
    expect(readRateSettings(d)).toEqual({ factor: 1, minKbps: 4096, maxKbps: 20480, burstKb: 65536 });
  });
});

describe('streamRate: bytes per second from the bitrate (contract 5.4)', () => {
  it.each([
    ['1 Mbps: raised to the floor', 1_000_000, 256 * KB],
    ['2.5 Mbps: × 1.5 ÷ 8', 2_500_000, 468_750],
    ['5 Mbps', 5_000_000, 937_500],
    ['10 Mbps', 10_000_000, 1_875_000],
    ['12 Mbps: cut to the ceiling', 12_000_000, 2048 * KB],
    ['a 4K remux at 60 Mbps', 60_000_000, 2048 * KB],
    ['a fraction is dropped, never rounded up', 3_000_004, 562_500], // 562,500.75
  ])('%s', (_what, bitrate, want) => {
    expect(streamRate(bitrate, D)).toBe(want);
  });

  it.each([null, 0, -5, Number.NaN, Number.POSITIVE_INFINITY])('an unknown bitrate (%s) gets the ceiling', (b) => {
    expect(streamRate(b, D)).toBe(2048 * KB);
  });

  it('follows the owner settings', () => {
    expect(streamRate(5_000_000, { ...D, factor: 2 })).toBe(1_250_000);
    expect(streamRate(1_000_000, { ...D, minKbps: 64 })).toBe(187_500);
    expect(streamRate(5_000_000, { ...D, maxKbps: 512 })).toBe(512 * KB);
  });

  it('when the floor is set above the ceiling, the ceiling wins (it is the protection)', () => {
    const odd: RateSettings = { ...D, minKbps: 4096, maxKbps: 1024 };
    expect(streamRate(500_000, odd)).toBe(1024 * KB);
    expect(streamRate(null, odd)).toBe(1024 * KB);
  });

  it('is always a whole number, ready for X-Accel-Limit-Rate', () => {
    for (let b = 100_000; b < 30_000_000; b += 777_777) expect(Number.isInteger(streamRate(b, { ...D, factor: 1.37 }))).toBe(true);
  });
});

describe('isHighBitrate: the warning before playing (FR-108, contract 2 FileInfo)', () => {
  // Contract: bitrate above rate_max divided by the factor, i.e. the formula above hits the ceiling.
  // With the defaults: 2048 KB/s × 8 ÷ 1.5 = 11,184,810.67 bps.
  it('marks a file whose rate the ceiling cuts', () => {
    expect(isHighBitrate(11_184_810, D)).toBe(false);
    expect(isHighBitrate(11_184_811, D)).toBe(true);
    expect(isHighBitrate(60_000_000, D)).toBe(true);
  });
  it('does not mark a file whose bitrate is unknown', () => {
    for (const b of [null, 0, Number.NaN]) expect(isHighBitrate(b, D)).toBe(false);
  });
  it('follows the settings', () => {
    expect(isHighBitrate(8_000_000, { ...D, maxKbps: 1024 })).toBe(true);
    expect(isHighBitrate(8_000_000, { ...D, factor: 1 })).toBe(false);
  });
});

describe('downloadRate (contract 5.4: dl.rate_kbps × 1024, no burst)', () => {
  it('converts KB/s to bytes/s', () => {
    expect(downloadRate(1024)).toBe(1024 * KB);
    expect(downloadRate(64)).toBe(64 * KB);
  });
});

// ---- The first burst ----

/** A tracker on a clock the test moves by hand. */
function setup() {
  let t = 1_796_083_200_000;
  const tracker = new BurstTracker({ now: () => t });
  return {
    tracker,
    wait: (seconds: number) => {
      t += seconds * 1000;
    },
  };
}
const RATE = 256 * KB; // the floor: a 1 Mbps film
const B = D.burstKb * KB; // 4 MB
const g = { rate: RATE, burst: B };
/** bytes=start-end (end null = open range "bytes=start-"). */
const ask = (tr: BurstTracker, key: string, start: number, end: number | null = null) => tr.burst(key, { start, end }, g);

describe('BurstTracker: first request and continuation (contract 5.4)', () => {
  it('the first request of a grant gets the burst, the next one carrying on does not', () => {
    const { tracker } = setup();
    expect(ask(tracker, 'G', 0, MB - 1)).toBe(B);
    expect(ask(tracker, 'G', MB, 2 * MB - 1)).toBe(0);
    expect(ask(tracker, 'G', 2 * MB, 3 * MB - 1)).toBe(0);
  });

  it('each grant has its own memory', () => {
    const { tracker } = setup();
    expect(ask(tracker, 'G1', 0)).toBe(B);
    expect(ask(tracker, 'G2', 0)).toBe(B);
    expect(ask(tracker, 'G1', 0)).toBe(0);
  });

  it('a download manager asking for 1 MB chunks one after another gets the burst once', () => {
    const { tracker, wait } = setup();
    let total = 0;
    for (let i = 0; i < 200; i++) {
      total += ask(tracker, 'G', i * MB, (i + 1) * MB - 1);
      wait(4); // 1 MB at 256 KB/s
    }
    expect(total).toBe(B);
  });

  it('a program that drops an open request and resumes where it got gets no new burst', () => {
    const { tracker, wait } = setup();
    expect(ask(tracker, 'G', 0)).toBe(B);
    wait(10); // it could have received B + 10 s × rate = 6.5 MB; it resumes from 6 MB
    expect(ask(tracker, 'G', 6 * MB)).toBe(0);
    wait(10); // from 6 MB: at most 6 MB + 0 + 2.5 MB
    expect(ask(tracker, 'G', 8 * MB + 512 * KB)).toBe(0);
  });

  it('resuming a little earlier than where it stopped (players re-read a few KB) is no seek', () => {
    const { tracker, wait } = setup();
    ask(tracker, 'G', 0, 10 * MB - 1);
    wait(5);
    expect(ask(tracker, 'G', 10 * MB - 64 * KB)).toBe(0);
  });

  it('a small jump forward or back (under B) is no seek', () => {
    const { tracker, wait } = setup();
    ask(tracker, 'G', 50 * MB, 51 * MB - 1);
    wait(1);
    expect(ask(tracker, 'G', 51 * MB + 3 * MB)).toBe(0); // 3 MB past the end
    wait(1);
    expect(ask(tracker, 'G', 54 * MB - 3 * MB)).toBe(0); // 3 MB before the last start
  });
});

describe('BurstTracker: seeking', () => {
  it('a jump ahead past what could have been delivered gets a new burst', () => {
    const { tracker, wait } = setup();
    ask(tracker, 'G', 0);
    wait(2); // reach = 4 MB + 0.5 MB
    expect(ask(tracker, 'G', 600 * MB)).toBe(B);
  });

  it('a jump back gets a new burst', () => {
    const { tracker, wait } = setup();
    ask(tracker, 'G', 0);
    wait(30);
    ask(tracker, 'G', 300 * MB);
    wait(30);
    expect(ask(tracker, 'G', 100 * MB)).toBe(B);
  });

  it('the edges: exactly B away carries on, one byte more is a seek', () => {
    const { tracker } = setup();
    ask(tracker, 'G', 10 * MB, 11 * MB - 1); // closed: ends at 11 MB
    expect(ask(tracker, 'G', 11 * MB + B)).toBe(0); // reach + B
    // the previous request is now [11 MB + B, open) with no burst and no time passed
    expect(ask(tracker, 'G', 11 * MB + B + B + 1)).toBe(B); // past reach + B
  });

  it('the edges backwards: previous start − B carries on, one byte more is a seek', () => {
    const { tracker } = setup();
    ask(tracker, 'G', 100 * MB);
    expect(ask(tracker, 'G', 100 * MB - B)).toBe(0);
    ask(tracker, 'G', 100 * MB);
    expect(ask(tracker, 'G', 100 * MB - B - 1)).toBe(B);
  });

  it('an MP4 whose index is at the end: start, index, back to the start, all get the burst', () => {
    const { tracker, wait } = setup();
    const size = 900 * MB;
    expect(ask(tracker, 'G', 0)).toBe(B);
    wait(0.3);
    expect(ask(tracker, 'G', size - 2 * MB)).toBe(B); // the browser reads the moov atom
    wait(0.3);
    expect(ask(tracker, 'G', 40 * KB)).toBe(B); // and comes back to the start of the media
    wait(3);
    expect(ask(tracker, 'G', 2 * MB)).toBe(0);
  });

  it('the reach of an open request grows with time at the grant rate', () => {
    const { tracker, wait } = setup();
    ask(tracker, 'G', 0);
    wait(60); // reach = 4 MB + 60 × 256 KB = 19 MB; + B = 23 MB
    expect(ask(tracker, 'G', 22 * MB)).toBe(0);
    const t2 = setup();
    ask(t2.tracker, 'G', 0);
    t2.wait(10); // reach = 6.5 MB; + B = 10.5 MB
    expect(ask(t2.tracker, 'G', 22 * MB)).toBe(B);
  });

  it('a closed request cannot reach further than its own end, however long ago it began', () => {
    const { tracker, wait } = setup();
    ask(tracker, 'G', 0, MB - 1);
    wait(600 - 1);
    expect(ask(tracker, 'G', MB + B + 1)).toBe(B);
  });
});

describe('BurstTracker: at most 6 bursts in 60 seconds (contract 5.4)', () => {
  it('a program jumping around gets at most 6 bursts in any minute', () => {
    const { tracker, wait } = setup();
    const got: number[] = [];
    for (let i = 0; i < 12; i++) {
      got.push(ask(tracker, 'G', i * 100 * MB));
      wait(1);
    }
    expect(got).toEqual([B, B, B, B, B, B, 0, 0, 0, 0, 0, 0]);
  });

  it('counts bursts, not requests: a phone reading in many small ranges keeps its seek burst', () => {
    const { tracker, wait } = setup();
    expect(ask(tracker, 'G', 0, 256 * KB - 1)).toBe(B);
    for (let i = 1; i < 40; i++) {
      wait(1);
      expect(ask(tracker, 'G', i * 256 * KB, (i + 1) * 256 * KB - 1)).toBe(0); // 39 requests carrying on
    }
    wait(1);
    expect(ask(tracker, 'G', 500 * MB, 500 * MB + 256 * KB - 1)).toBe(B); // 41 requests in 41 s, 2nd burst
  });

  it('the window slides: once older bursts are more than 60 seconds old, a seek gets a burst again', () => {
    const { tracker, wait } = setup();
    for (let i = 0; i < 6; i++) {
      expect(ask(tracker, 'G', i * 100 * MB)).toBe(B); // bursts at t = 0..5 s
      wait(1);
    }
    wait(53.5);
    expect(ask(tracker, 'G', 900 * MB)).toBe(0); // t = 59.5 s: still 6 bursts in the last minute
    wait(1.6);
    expect(ask(tracker, 'G', 50 * MB)).toBe(B); // t = 61.1 s: t = 0 and 1 have left, 4 remain -> 5
    expect(ask(tracker, 'G', 700 * MB)).toBe(B); // 6
    expect(ask(tracker, 'G', 10 * MB)).toBe(0); // full again
  });

  it('a whole film watched normally never reaches the limit, even at 7 or more requests a minute', () => {
    const { tracker, wait } = setup();
    let bursts = 0;
    // A browser asking for 2 MB every 8 seconds for 2 hours, with a seek every 10 minutes.
    for (let s = 0, pos = 0; s < 7200; s += 8) {
      if (s > 0 && s % 600 === 0) pos += 200 * MB;
      if (ask(tracker, 'G', pos, pos + 2 * MB - 1) > 0) bursts++;
      pos += 2 * MB;
      wait(8);
    }
    expect(bursts).toBe(1 + Math.floor(7192 / 600));
  });
});

describe('BurstTracker: memory', () => {
  it('forgets a grant after 10 minutes without a request: the next one is a first request', () => {
    const { tracker, wait } = setup();
    ask(tracker, 'G', 0, MB - 1);
    wait(599);
    expect(ask(tracker, 'G', MB, 2 * MB - 1)).toBe(0); // 9:59 later: still remembered
    wait(600);
    expect(ask(tracker, 'G', 2 * MB, 3 * MB - 1)).toBe(B); // exactly 10:00: forgotten
  });

  it('forgets on time even right after a clean-up of other grants', () => {
    const { tracker, wait } = setup();
    ask(tracker, 'G', 0, MB - 1);
    wait(599.5);
    ask(tracker, 'H', 0); // G is 9:59.5 old here: kept by any clean-up running now
    wait(0.7);
    expect(ask(tracker, 'G', MB, 2 * MB - 1)).toBe(B); // 10:00.2 old: forgotten
  });

  it('drops forgotten grants instead of growing for ever', () => {
    const { tracker, wait } = setup();
    for (let i = 0; i < 5000; i++) ask(tracker, `G${i}`, 0);
    expect(tracker.size).toBe(5000);
    wait(601);
    ask(tracker, 'new', 0);
    expect(tracker.size).toBe(1);
  });

  it('a burst of 0 in the settings switches bursts off but keeps counting', () => {
    const { tracker } = setup();
    expect(tracker.burst('G', { start: 0, end: null }, { rate: RATE, burst: 0 })).toBe(0);
    expect(tracker.size).toBe(1);
  });

  it('handles 100,000 requests in well under a second (contract 5.2: under 20 ms each)', () => {
    const { tracker, wait } = setup();
    const start = performance.now();
    for (let i = 0; i < 100_000; i++) {
      ask(tracker, `G${i % 300}`, (i % 50) * MB);
      if (i % 1000 === 0) wait(1);
    }
    expect(performance.now() - start).toBeLessThan(1000);
  });
});
