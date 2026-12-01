// T039 — Signed grants (FR-203, contract 4 and 5.2). Pinned by tests/unit/grants.test.ts.
//
// A grant is the piece of a /s/ or /dl/ URL that proves the backend let THIS address open THIS
// file until a given second. Nothing is stored: the signature alone proves it, so checking costs
// one HMAC and no database read, and changing SA7_GRANT_SECRET ends every grant at once (the
// emergency measure if the secret ever leaks).
//
// Version 1, 16 bytes, numbers big-endian (contract 4.1):
//   0      version (1)
//   1      kind: "f" file, "h" route-b HLS session, "d" download
//   2-5    the subscriber's IPv4 address
//   6-9    expiry, seconds UTC
//   10-13  id: media_files.id (f, h) or download_files.id (d)
//   14-15  extra: f 0 = as it is, 1 = converted to MP3; h the route-b session number; d 0
// Written as <payload base64url>.<first 16 bytes of HMAC-SHA256 base64url> = 22 + 1 + 22 = 45 characters.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIPv4 } from 'node:net';

export type GrantKind = 'f' | 'h' | 'd';

export interface Grant {
  kind: GrantKind;
  /** Dotted IPv4, as clientKey() gives it. */
  ip: string;
  /** Seconds UTC; the grant works while now < expires. */
  expires: number;
  id: number;
  extra: number;
}

/** contract 5.2: the answer and the blocked_log reason of each failure. */
export type GrantCheck =
  | { ok: true; grant: Grant }
  | { ok: false; status: 403; reason: 'bad_grant' | 'ip_mismatch' }
  | { ok: false; status: 410; reason: 'expired' };

export const GRANT_LENGTH = 45;

const HOUR = 3600;
/** contract 4.2 */
export const DOWNLOAD_TTL_S = 6 * HOUR;

const VERSION = 1;
const PAYLOAD_BYTES = 16;
const SIG_BYTES = 16;
const KINDS: ReadonlySet<string> = new Set<GrantKind>(['f', 'h', 'd']);
/** The only shape issueGrant() writes. Checked before decoding: Buffer.from() skips unknown characters. */
const SHAPE = /^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{22}$/;
const U32 = 0xffff_ffff;
const U16 = 0xffff;

const BAD: GrantCheck = Object.freeze({ ok: false, status: 403, reason: 'bad_grant' });
const EXPIRED: GrantCheck = Object.freeze({ ok: false, status: 410, reason: 'expired' });
const IP_MISMATCH: GrantCheck = Object.freeze({ ok: false, status: 403, reason: 'ip_mismatch' });

const inRange = (v: number, max: number): boolean => Number.isInteger(v) && v >= 0 && v <= max;

function signature(secret: string, payload: Buffer): Buffer {
  return createHmac('sha256', secret).update(payload).digest().subarray(0, SIG_BYTES);
}

/** Throws (without the secret or the values in the message) for anything contract 4.1 cannot hold. */
export function issueGrant(secret: string, g: Grant): string {
  if (!secret) throw new Error('grant secret is empty');
  if (!KINDS.has(g.kind)) throw new RangeError('grant kind must be f, h or d');
  if (!isIPv4(g.ip)) throw new RangeError('grant address must be a dotted IPv4 address');
  if (!inRange(g.expires, U32)) throw new RangeError('grant expiry must be a whole number of seconds that fits 32 bits');
  if (!inRange(g.id, U32)) throw new RangeError('grant id must be a whole number that fits 32 bits');
  if (!inRange(g.extra, U16)) throw new RangeError('grant extra must be a whole number that fits 16 bits');

  const p = Buffer.alloc(PAYLOAD_BYTES);
  p[0] = VERSION;
  p[1] = g.kind.charCodeAt(0);
  g.ip.split('.').forEach((n, i) => (p[2 + i] = Number(n)));
  p.writeUInt32BE(g.expires, 6);
  p.writeUInt32BE(g.id, 10);
  p.writeUInt16BE(g.extra, 14);
  return `${p.toString('base64url')}.${signature(secret, p).toString('base64url')}`;
}

/**
 * The checks of contract 5.2 that belong to the grant, in its order:
 *   1. it reads, the signature is right, the version is 1 and the kind is one this route takes -> else 403 bad_grant
 *   2. it has not expired                                                                 -> else 410 expired
 *   3. the address asking is the address in the grant                                     -> else 403 ip_mismatch
 * Never throws, whatever arrives in the URL.
 */
export function verifyGrant(secret: string, token: string, o: { now: number; ip: string; kinds: readonly GrantKind[] }): GrantCheck {
  if (!secret || typeof token !== 'string' || !SHAPE.test(token)) return BAD;
  const dot = token.indexOf('.');
  const p64 = token.slice(0, dot);
  const s64 = token.slice(dot + 1);
  const payload = Buffer.from(p64, 'base64url');
  const sig = Buffer.from(s64, 'base64url');
  // Only the exact spelling issueGrant() writes: the 22nd character has 4 unused bits, and a second
  // spelling would decode to the same bytes.
  if (payload.toString('base64url') !== p64 || sig.toString('base64url') !== s64) return BAD;
  if (payload.length !== PAYLOAD_BYTES || sig.length !== SIG_BYTES) return BAD;
  if (!timingSafeEqual(signature(secret, payload), sig)) return BAD;

  const kind = String.fromCharCode(payload[1] as number);
  if (payload[0] !== VERSION || !KINDS.has(kind) || !o.kinds.includes(kind as GrantKind)) return BAD;
  const grant: Grant = {
    kind: kind as GrantKind,
    ip: `${payload[2]}.${payload[3]}.${payload[4]}.${payload[5]}`,
    expires: payload.readUInt32BE(6),
    id: payload.readUInt32BE(10),
    extra: payload.readUInt16BE(14),
  };
  if (!(o.now < grant.expires)) return EXPIRED;
  if (o.ip !== grant.ip) return IP_MISMATCH;
  return { ok: true, grant };
}

/**
 * Lifetime of an f or h grant (contract 4.2): twice the length plus half an hour, between 3 and
 * 12 hours; 6 hours when the length is not known.
 */
export function grantTtl(durationS: number | null): number {
  if (durationS === null || !Number.isFinite(durationS) || durationS <= 0) return 6 * HOUR;
  return Math.round(Math.min(12 * HOUR, Math.max(3 * HOUR, durationS * 2 + HOUR / 2)));
}

/** Lifetime of each f grant in a season list (contract 3.11, 4.2): what is left + 2 hours, at most 24 hours. */
export function playlistTtl(totalS: number): number {
  const left = Number.isFinite(totalS) && totalS > 0 ? totalS : 0;
  return Math.round(Math.min(24 * HOUR, left + 2 * HOUR));
}
