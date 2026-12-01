import { describe, expect, it, vi } from 'vitest';
import { ApiError, checkBuild, imageUrl, request } from '../src/lib/api';

const reply = (body: unknown, init: ResponseInit & { build?: string } = {}) => {
  const headers = new Headers(init.headers);
  if (init.build) headers.set('X-Sa7-Build', init.build);
  return new Response(typeof body === 'string' ? body : JSON.stringify(body), { ...init, headers });
};
const fake = (r: Response | Error | ((url: string, init?: RequestInit) => Promise<Response>)) =>
  vi.fn(async (url: string, init?: RequestInit) => {
    if (r instanceof Error) throw r;
    return typeof r === 'function' ? r(url, init) : r;
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;

describe('request', () => {
  it('returns the JSON body and sends query and body properly', async () => {
    const f = fake(reply({ ok: 1 }));
    expect(await request('/api/x', { method: 'POST', body: { a: 1 }, query: { q: 'كوميديا', limit: 5, empty: '', none: null } }, f)).toEqual({ ok: 1 });
    const [url, init] = f.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/x?q=%D9%83%D9%88%D9%85%D9%8A%D8%AF%D9%8A%D8%A7&limit=5');
    expect(init.body).toBe('{"a":1}');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
  });

  it('turns the contract error body into an ApiError with the Arabic message', async () => {
    const f = fake(reply({ error: { code: 'FILE_MISSING', message: 'هذا العمل غير متاح حالياً.', details: null } }, { status: 409 }));
    const err = await request('/api/play/x', {}, f).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ code: 'FILE_MISSING', status: 409, message: 'هذا العمل غير متاح حالياً.', retryable: false });
  });

  it('says NETWORK in Arabic when nothing answers, and marks it worth retrying', async () => {
    const err = await request('/api/home', {}, fake(new TypeError('Failed to fetch'))).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'NETWORK', retryable: true });
    expect((err as Error).message).toContain('تعذّر الاتصال');
  });

  it('says TIMEOUT when the answer is too slow', async () => {
    const slow = fake((_u, init) => new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('t', 'TimeoutError')))));
    await expect(request('/api/home', { timeoutMs: 20 }, slow)).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('treats a non-JSON 503 (nginx maintenance page) as maintenance', async () => {
    await expect(request('/api/home', {}, fake(reply('<html>صيانة</html>', { status: 503 })))).rejects.toMatchObject({ code: 'MAINTENANCE', retryable: true });
  });

  it('returns nothing for 204', async () => {
    expect(await request('/api/play/stop', { method: 'POST' }, fake(new Response(null, { status: 204 })))).toBeUndefined();
  });
});

describe('checkBuild (decision a5)', () => {
  const store = () => {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  };
  it('does nothing in development builds or when the builds match', () => {
    const reload = vi.fn();
    expect(checkBuild('abc1234', store(), reload)).toBe(false); // this test build is "dev"
    expect(checkBuild(null, store(), reload)).toBe(false);
    expect(reload).not.toHaveBeenCalled();
  });
});

describe('imageUrl (contract §5.6)', () => {
  it('rounds the width up to an allowed size and keeps the cache tag', () => {
    expect(imageUrl('a'.repeat(32), 'tag 1', { width: 150 })).toBe(`/img/${'a'.repeat(32)}/Primary/160?t=tag%201`);
    expect(imageUrl('a'.repeat(32), 't', { width: 5000, type: 'Backdrop' })).toBe(`/img/${'a'.repeat(32)}/Backdrop/1280?t=t`);
    expect(imageUrl('a'.repeat(32), null, { width: 160 })).toBeNull();
  });
});
