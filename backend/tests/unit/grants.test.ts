// T036 — Signed grants: issuing and checking (FR-203, contract 4 and 5.2).
//
// grants.ts (T039, src/playback/grants.ts) has no state and no database: a grant proves itself by
// its signature. This file pins down:
//   - the exact bytes of version 1 (contract 4.1), with an answer computed here independently;
//   - the order of the checks in contract 5.2: signature and kind -> expiry -> address,
//     and the status and blocked_log reason of each failure (403 bad_grant, 410 expired,
//     403 ip_mismatch);
//   - that nothing but the exact 45 characters issueGrant() writes is accepted: Node decodes
//     base64url leniently (it skips unknown characters and accepts two spellings of the last
//     character), so the module must refuse what Buffer.from() would quietly accept;
//   - the signature comparison through crypto.timingSafeEqual (contract 4.1);
//   - the lifetimes of contract 4.2.

import * as crypto from 'node:crypto';
import type * as Crypto from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DOWNLOAD_TTL_S, GRANT_LENGTH, grantTtl, issueGrant, playlistTtl, verifyGrant, type Grant, type GrantKind,
} from '../../src/playback/grants.js';

// Pass-through spy: the real function runs, and the test can see that it was used.
vi.mock('node:crypto', async (importOriginal) => {
  const real = await importOriginal<typeof Crypto>();
  return { ...real, timingSafeEqual: vi.fn(real.timingSafeEqual) };
});

const SECRET = 'k'.repeat(64);
const OTHER_SECRET = 'q'.repeat(64);
const NOW = 1_796_083_200; // 2026-12-01T00:00:00Z
const IP = '10.9.67.3';
const FILE: Grant = { kind: 'f', ip: IP, expires: NOW + 3600, id: 1244, extra: 0 };
const ALL: readonly GrantKind[] = ['f', 'h', 'd'];

const check = (token: string, opts: Partial<{ now: number; ip: string; kinds: readonly GrantKind[]; secret: string }> = {}) =>
  verifyGrant(opts.secret ?? SECRET, token, { now: opts.now ?? NOW, ip: opts.ip ?? IP, kinds: opts.kinds ?? ALL });

/** Contract 4.1 written out byte by byte, independently of the module. */
function payloadOf(g: { version?: number; kind: string; ip: string; expires: number; id: number; extra: number }): Buffer {
  const b = Buffer.alloc(16);
  b[0] = g.version ?? 1;
  b[1] = g.kind.charCodeAt(0);
  g.ip.split('.').forEach((n, i) => (b[2 + i] = Number(n)));
  b.writeUInt32BE(g.expires, 6);
  b.writeUInt32BE(g.id, 10);
  b.writeUInt16BE(g.extra, 14);
  return b;
}
/** A correctly signed token around any payload, even one issueGrant() would never write. */
function sign(payload: Buffer, secret = SECRET): string {
  const sig = crypto.createHmac('sha256', secret).update(payload).digest().subarray(0, 16);
  return `${payload.toString('base64url')}.${sig.toString('base64url')}`;
}

describe('format (contract 4.1)', () => {
  it('is 45 characters: 22 + "." + 22, base64url without padding', () => {
    const t = issueGrant(SECRET, FILE);
    expect(GRANT_LENGTH).toBe(45);
    expect(t).toHaveLength(45);
    expect(t).toMatch(/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{22}$/);
  });

  it('matches the contract byte for byte', () => {
    for (const g of [
      FILE,
      { kind: 'h', ip: '192.168.76.250', expires: 4_294_967_295, id: 4_294_967_295, extra: 65_535 },
      { kind: 'd', ip: '0.0.0.1', expires: 1, id: 0, extra: 0 },
      { kind: 'f', ip: '172.16.5.9', expires: NOW + 43_200, id: 77, extra: 1 },
    ] as Grant[]) {
      expect(issueGrant(SECRET, g), JSON.stringify(g)).toBe(sign(payloadOf(g)));
    }
  });

  it('puts the numbers big-endian where the contract says', () => {
    const p = Buffer.from(issueGrant(SECRET, { kind: 'h', ip: '10.9.67.3', expires: 0x01020304, id: 0x0a0b0c0d, extra: 0x0e0f }).split('.')[0] as string, 'base64url');
    expect([...p]).toEqual([1, 0x68, 10, 9, 67, 3, 1, 2, 3, 4, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e, 0x0f]);
  });

  it('carries nothing but the 16 bytes: no file name, no path, no secret', () => {
    const t = issueGrant(SECRET, FILE);
    expect(t).not.toContain(SECRET.slice(0, 8));
    expect(Buffer.from(t.split('.')[0] as string, 'base64url')).toHaveLength(16);
  });

  it('is the same for the same grant (no randomness, no clock inside)', () => {
    expect(issueGrant(SECRET, FILE)).toBe(issueGrant(SECRET, { ...FILE }));
  });
});

describe('issuing refuses what cannot be written', () => {
  it.each<[string, Partial<Grant>]>([
    ['an unknown kind', { kind: 'x' as GrantKind }],
    ['IPv6', { ip: '::1' }],
    ['IPv4 written as IPv6', { ip: '::ffff:10.9.67.3' }],
    ['a bad address', { ip: '256.1.1.1' }],
    ['leading zeros', { ip: '010.9.67.3' }],
    ['spaces', { ip: ' 10.9.67.3' }],
    ['an empty address', { ip: '' }],
    ['a negative id', { id: -1 }],
    ['an id over 32 bits', { id: 4_294_967_296 }],
    ['a fractional id', { id: 1.5 }],
    ['extra over 16 bits', { extra: 65_536 }],
    ['a negative extra', { extra: -1 }],
    ['an expiry over 32 bits', { expires: 4_294_967_296 }],
    ['a negative expiry', { expires: -5 }],
    ['a fractional expiry', { expires: NOW + 0.5 }],
    ['NaN', { expires: Number.NaN }],
  ])('throws for %s', (_what, change) => {
    expect(() => issueGrant(SECRET, { ...FILE, ...change })).toThrow();
  });

  it('throws without a secret, and never prints the secret', () => {
    expect(() => issueGrant('', FILE)).toThrow();
    try {
      issueGrant(SECRET, { ...FILE, ip: 'nonsense' });
    } catch (e) {
      expect(String(e)).not.toContain(SECRET);
    }
  });
});

describe('a good grant', () => {
  it.each(ALL)('kind %s comes back with every field', (kind) => {
    const g: Grant = { kind, ip: '192.168.76.14', expires: NOW + 60, id: 3_000_000_000, extra: kind === 'h' ? 9 : 0 };
    expect(check(issueGrant(SECRET, g), { ip: '192.168.76.14' })).toEqual({ ok: true, grant: g });
  });

  it('works until the last second, and not on it', () => {
    const t = issueGrant(SECRET, FILE);
    expect(check(t, { now: FILE.expires - 1 }).ok).toBe(true);
    expect(check(t, { now: FILE.expires })).toEqual({ ok: false, status: 410, reason: 'expired' });
  });

  it('is accepted only where its kind fits the route (contract 5.2, check 1)', () => {
    const f = issueGrant(SECRET, FILE);
    const h = issueGrant(SECRET, { ...FILE, kind: 'h' });
    const d = issueGrant(SECRET, { ...FILE, kind: 'd' });
    // /s/{grant}/{name}: f only
    expect(check(f, { kinds: ['f'] }).ok).toBe(true);
    expect(check(h, { kinds: ['f'] })).toEqual({ ok: false, status: 403, reason: 'bad_grant' });
    expect(check(d, { kinds: ['f'] })).toEqual({ ok: false, status: 403, reason: 'bad_grant' });
    // /s/{grant}/sub/...: f or h
    expect(check(f, { kinds: ['f', 'h'] }).ok).toBe(true);
    expect(check(h, { kinds: ['f', 'h'] }).ok).toBe(true);
    // /dl/: d only
    expect(check(f, { kinds: ['d'] })).toMatchObject({ reason: 'bad_grant' });
    expect(check(d, { kinds: ['d'] }).ok).toBe(true);
    expect(check(f, { kinds: [] })).toMatchObject({ reason: 'bad_grant' });
  });
});

describe('the address (contract 1.2 and 5.2, check 3)', () => {
  const t = issueGrant(SECRET, FILE);
  it.each([
    ['another subscriber', '10.9.67.4'],
    ['the server itself', '127.0.0.1'],
    ['IPv6', '::1'],
    ['IPv4 written as IPv6 (clientKey() normalises before this)', '::ffff:10.9.67.3'],
    ['nothing', ''],
  ])('refuses %s with 403 ip_mismatch', (_what, ip) => {
    expect(check(t, { ip })).toEqual({ ok: false, status: 403, reason: 'ip_mismatch' });
  });
});

describe('the order of the checks (contract 5.2)', () => {
  it('a forged grant is bad_grant even when it has also expired and the address is wrong', () => {
    const t = issueGrant(OTHER_SECRET, { ...FILE, expires: NOW - 10 });
    expect(check(t, { ip: '1.1.1.1' })).toEqual({ ok: false, status: 403, reason: 'bad_grant' });
  });
  it('a grant of the wrong kind is bad_grant even when it has expired', () => {
    expect(check(issueGrant(SECRET, { ...FILE, kind: 'd', expires: NOW - 10 }), { kinds: ['f'] })).toMatchObject({ reason: 'bad_grant' });
  });
  it('an expired grant from another address is expired, not ip_mismatch', () => {
    expect(check(issueGrant(SECRET, { ...FILE, expires: NOW - 10 }), { ip: '1.1.1.1' })).toEqual({ ok: false, status: 410, reason: 'expired' });
  });
});

describe('forgery and damage: always 403 bad_grant', () => {
  const good = issueGrant(SECRET, FILE);
  const [p64, s64] = good.split('.') as [string, string];
  const bad = (t: string) => expect(check(t), JSON.stringify(t)).toEqual({ ok: false, status: 403, reason: 'bad_grant' });

  it('another secret, so changing SA7_GRANT_SECRET ends every grant at once (contract 4.2)', () => {
    bad(issueGrant(OTHER_SECRET, FILE));
    expect(check(good, { secret: OTHER_SECRET })).toMatchObject({ reason: 'bad_grant' });
  });

  it('any bit changed in the payload or the signature', () => {
    const payload = Buffer.from(p64, 'base64url');
    const sig = Buffer.from(s64, 'base64url');
    for (let i = 0; i < 16; i++)
      for (let bit = 0; bit < 8; bit++) {
        const p = Buffer.from(payload);
        p[i] = (p[i] as number) ^ (1 << bit);
        bad(`${p.toString('base64url')}.${s64}`);
        const s = Buffer.from(sig);
        s[i] = (s[i] as number) ^ (1 << bit);
        bad(`${p64}.${s.toString('base64url')}`);
      }
  });

  it('a longer life, another file or another address written into a genuine grant', () => {
    for (const change of [{ expires: NOW + 999_999 }, { id: 1 }, { ip: '10.9.67.4' }, { kind: 'd' }, { extra: 1 }]) {
      bad(`${payloadOf({ ...FILE, ...change }).toString('base64url')}.${s64}`);
    }
  });

  it('an empty secret accepts nothing, not even a grant signed with an empty key', () => {
    const t = sign(payloadOf(FILE), '');
    expect(check(t, { secret: '' })).toEqual({ ok: false, status: 403, reason: 'bad_grant' });
    expect(check(issueGrant(SECRET, FILE), { secret: '' })).toEqual({ ok: false, status: 403, reason: 'bad_grant' });
  });

  it('a correctly signed grant of another version or an unknown kind', () => {
    bad(sign(payloadOf({ ...FILE, version: 2 })));
    bad(sign(payloadOf({ ...FILE, version: 0 })));
    bad(sign(payloadOf({ ...FILE, kind: 'x' })));
    bad(sign(payloadOf({ ...FILE, kind: 'F' })));
  });

  it('the other spelling of the last character, which Buffer.from() decodes to the same bytes', () => {
    // 16 bytes need 21⅓ characters, so the low 4 bits of the 22nd are unused.
    const twin = (part: string) => {
      const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
      return part.slice(0, 21) + alphabet[alphabet.indexOf(part[21] as string) + 1];
    };
    expect(Buffer.from(twin(p64), 'base64url').equals(Buffer.from(p64, 'base64url'))).toBe(true);
    bad(`${twin(p64)}.${s64}`);
    bad(`${p64}.${twin(s64)}`);
  });

  it.each([
    ['empty', ''],
    ['one part only', p64],
    ['no dot', p64 + s64],
    ['two dots', `${p64}.${s64}.`],
    ['the dot elsewhere', `${p64.slice(0, 21)}.${p64[21]}${s64}`],
    ['one character short', good.slice(0, -1)],
    ['one character more', `${good}A`],
    ['padding', `${p64}==.${s64}==`],
    ['a "+" from plain base64', `+${good.slice(1)}`],
    ['a "/" from plain base64', `${good.slice(0, -1)}/`],
    ['a space', ` ${good.slice(1)}`],
    ['an Arabic letter', `${good.slice(0, 10)}ع${good.slice(11)}`],
    ['the probe folder', '_probe'],
    ['a path', '../../etc'],
    ['upper case', good.toUpperCase()],
  ])('%s', (_what, t) => bad(t));

  it('never throws, whatever arrives in the URL', () => {
    const rnd = (n: number) => crypto.randomBytes(n).toString('base64url');
    for (let i = 0; i < 2000; i++) {
      const t = [rnd(i % 50), `${rnd(16)}.${rnd(16)}`, `${rnd(16).slice(0, 22)}.${rnd(16).slice(0, 22)}`, '\u0000'.repeat(i % 46)][i % 4] as string;
      expect(() => check(t)).not.toThrow();
      expect(check(t).ok).toBe(false);
    }
  });
});

describe('how the signature is compared (contract 4.1)', () => {
  const spy = vi.mocked(crypto.timingSafeEqual);
  // Braces matter: a function returned from beforeEach runs as a clean-up, and mockClear() returns the spy.
  beforeEach(() => {
    spy.mockClear();
  });

  it('uses crypto.timingSafeEqual for a good grant and for a forged one', () => {
    expect(check(issueGrant(SECRET, FILE)).ok).toBe(true);
    expect(spy).toHaveBeenCalled();
    spy.mockClear();
    expect(check(issueGrant(OTHER_SECRET, FILE)).ok).toBe(false);
    expect(spy).toHaveBeenCalled();
  });
});

describe('speed (contract 5.2: the whole /s/ request under 20 ms)', () => {
  it('checks 20,000 grants in well under a second', () => {
    const t = issueGrant(SECRET, FILE);
    const start = performance.now();
    for (let i = 0; i < 20_000; i++) check(t);
    expect(performance.now() - start).toBeLessThan(1000);
  });
});

describe('lifetimes (contract 4.2)', () => {
  const H = 3600;
  it.each([
    ['a 102-minute film: × 2 + half an hour', 6120, 6120 * 2 + 1800],
    ['a 4-hour play', 4 * H, 8 * H + 1800],
    ['a 30-minute episode: at least 3 hours', 30 * 60, 3 * H],
    ['a 5-minute clip', 300, 3 * H],
    ['a 6-hour recording: at most 12 hours', 6 * H, 12 * H],
    ['exactly at the top', 5 * H + 45 * 60, 12 * H],
    ['an unknown length: 6 hours', null, 6 * H],
    ['a length of 0 counts as unknown', 0, 6 * H],
    ['a negative length counts as unknown', -20, 6 * H],
  ])('f and h, %s', (_what, durationS, want) => {
    expect(grantTtl(durationS)).toBe(want);
  });

  it.each([
    ['one episode left', 2580, 2580 + 2 * H],
    ['30 episodes of 43 minutes: under the top', 30 * 43 * 60, 30 * 43 * 60 + 2 * H],
    ['35 episodes of 45 minutes: at most 24 hours', 35 * 45 * 60, 24 * H],
    ['nothing known', 0, 2 * H],
  ])('a season list, %s', (_what, total, want) => {
    expect(playlistTtl(total)).toBe(want);
  });

  it('downloads: 6 hours', () => {
    expect(DOWNLOAD_TTL_S).toBe(6 * H);
  });

  it('always whole seconds, ready for the expiry field', () => {
    expect(Number.isInteger(grantTtl(6120.4))).toBe(true);
    expect(Number.isInteger(playlistTtl(1000.7))).toBe(true);
  });
});
