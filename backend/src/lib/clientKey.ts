// T026 — Who is asking (contract §1.2). Subscribers have no accounts: the key is the real IPv4
// address, visible since the MikroTik NAT exemption (T002).
//
// The backend listens on 127.0.0.1 only, so every subscriber request arrives through nginx, which
// sets X-Real-IP to the address it saw (proxy_set_header replaces whatever the phone sent).
// X-Real-IP is therefore believed only when the connection itself comes from 127.0.0.1.
// X-Forwarded-For is never read: a phone can write anything there.

import { isIPv4 } from 'node:net';
import type { FastifyRequest } from 'fastify';

/** "::ffff:10.9.67.3" -> "10.9.67.3"; anything else unchanged. */
export function normalizeIp(addr: string | undefined): string {
  if (!addr) return '';
  const a = addr.trim();
  return a.toLowerCase().startsWith('::ffff:') && isIPv4(a.slice(7)) ? a.slice(7) : a;
}

export function clientKey(req: Pick<FastifyRequest, 'headers' | 'socket'>): string {
  const peer = normalizeIp(req.socket?.remoteAddress);
  if (peer === '127.0.0.1') {
    const h = req.headers['x-real-ip'];
    const real = normalizeIp(Array.isArray(h) ? h[0] : h);
    if (isIPv4(real)) return real;
  }
  return peer;
}

/** The request comes from the server itself (owner via AnyDesk, scripts), directly or through nginx. */
export function isFromServer(req: Pick<FastifyRequest, 'headers' | 'socket'>): boolean {
  return clientKey(req) === '127.0.0.1';
}
