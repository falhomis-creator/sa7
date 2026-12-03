// data-model.md, "تمويه العنوان (client_hash)": what the database keeps instead of a subscriber's
// address (requests, reports, and later the statistics). The first 16 characters of an HMAC-SHA256
// of the address, with a key derived from SA7_SESSION_SECRET: the subscribers' range is about a
// million addresses, so a plain hash could be reversed by trying them all; with the key it cannot,
// by whoever has a copy of the database without .env.

import { createHmac, randomBytes } from 'node:crypto';

export type ClientHasher = (address: string) => string;

/** Without a secret (tests of other routes) a random key: counts hold only while the process lives. */
export function clientHasher(sessionSecret?: string): ClientHasher {
  const key = createHmac('sha256', sessionSecret ?? randomBytes(32).toString('hex')).update('sa7 client hash v1').digest();
  return (address) => createHmac('sha256', key).update(address).digest('hex').slice(0, 16);
}
