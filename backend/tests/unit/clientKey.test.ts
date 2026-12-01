import { describe, expect, it } from 'vitest';
import { clientKey, isFromServer, normalizeIp } from '../../src/lib/clientKey.js';

const req = (remoteAddress: string, headers: Record<string, string | string[]> = {}) =>
  ({ socket: { remoteAddress }, headers }) as unknown as Parameters<typeof clientKey>[0];

describe('clientKey (contract §1.2)', () => {
  it('takes the real address from nginx when the connection comes from 127.0.0.1', () => {
    expect(clientKey(req('127.0.0.1', { 'x-real-ip': '10.9.67.3' }))).toBe('10.9.67.3');
    expect(clientKey(req('::ffff:127.0.0.1', { 'x-real-ip': ' 10.9.67.3 ' }))).toBe('10.9.67.3');
  });
  it('ignores X-Real-IP from anywhere else: a phone cannot pretend to be another', () => {
    expect(clientKey(req('10.9.67.3', { 'x-real-ip': '10.0.0.99' }))).toBe('10.9.67.3');
    expect(clientKey(req('10.9.67.3', { 'x-real-ip': '127.0.0.1' }))).toBe('10.9.67.3');
  });
  it('never reads X-Forwarded-For', () => {
    expect(clientKey(req('127.0.0.1', { 'x-forwarded-for': '10.1.1.1' }))).toBe('127.0.0.1');
  });
  it('ignores a malformed X-Real-IP', () => {
    expect(clientKey(req('127.0.0.1', { 'x-real-ip': '10.9.67.3, 1.2.3.4' }))).toBe('127.0.0.1');
    expect(clientKey(req('127.0.0.1', { 'x-real-ip': 'fe80::1' }))).toBe('127.0.0.1');
  });
  it('knows requests from the server itself, directly or through nginx', () => {
    expect(isFromServer(req('127.0.0.1'))).toBe(true);
    expect(isFromServer(req('127.0.0.1', { 'x-real-ip': '127.0.0.1' }))).toBe(true);
    expect(isFromServer(req('127.0.0.1', { 'x-real-ip': '10.9.67.3' }))).toBe(false);
    expect(normalizeIp('::ffff:10.9.67.3')).toBe('10.9.67.3');
    expect(normalizeIp(undefined)).toBe('');
  });
});
