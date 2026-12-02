import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deadline } from '../src/lib/abort';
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

// A subscriber's iPhone (2026-12-02) showed "an error happened" on every page: its Safari has no
// AbortSignal.any() (iOS 17.4) and older ones have no AbortSignal.timeout() (iOS 16) either.
describe('on a phone without AbortSignal.timeout and AbortSignal.any', () => {
  const statics = AbortSignal as unknown as Record<'timeout' | 'any', unknown>;
  const saved = { timeout: statics.timeout, any: statics.any };
  beforeEach(() => {
    statics.timeout = undefined;
    statics.any = undefined;
  });
  afterEach(() => {
    statics.timeout = saved.timeout;
    statics.any = saved.any;
  });

  it('a page request with its own signal (as every page sends it) still answers', async () => {
    const page = new AbortController();
    expect(await request('/api/home', { signal: page.signal }, fake(reply({ rows: [] })))).toEqual({ rows: [] });
  });

  it('still says TIMEOUT when the answer is too slow', async () => {
    const slow = fake((_u, init) => new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('t', 'AbortError')))));
    await expect(request('/api/home', { timeoutMs: 20, signal: new AbortController().signal }, slow)).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('a reply that stops half way is a timeout, not a crash', async () => {
    const half = fake((_u, init) =>
      Promise.resolve({
        status: 200, ok: true, headers: new Headers(),
        text: () => new Promise<string>((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('t', 'AbortError')))),
      } as unknown as Response),
    );
    await expect(request('/api/home', { timeoutMs: 20 }, half)).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('a request the page cancelled is not turned into an error to show', async () => {
    const page = new AbortController();
    const hanging = fake((_u, init) => new Promise((_r, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('gone', 'AbortError')))));
    const p = request('/api/home', { signal: page.signal }, hanging).catch((e: unknown) => e);
    page.abort();
    const err = await p;
    expect(err).not.toBeInstanceOf(ApiError);
    expect((err as Error).name).toBe('AbortError');
  });
});

describe('deadline', () => {
  it('aborts after the time and says it timed out', async () => {
    const d = deadline(10);
    expect(d.signal.aborted).toBe(false);
    await new Promise((r) => setTimeout(r, 30));
    expect(d.signal.aborted).toBe(true);
    expect(d.timedOut()).toBe(true);
  });

  it('follows the caller: aborted with it, and that is not a timeout', () => {
    const outer = new AbortController();
    const d = deadline(10_000, outer.signal);
    outer.abort();
    expect(d.signal.aborted).toBe(true);
    expect(d.timedOut()).toBe(false);
    d.done();
  });

  it('is aborted at once when the caller already was', () => {
    const outer = new AbortController();
    outer.abort();
    expect(deadline(10_000, outer.signal).signal.aborted).toBe(true);
  });

  it('done() stops the clock and lets go of the caller', async () => {
    const outer = new AbortController();
    const d = deadline(10, outer.signal);
    d.done();
    await new Promise((r) => setTimeout(r, 30));
    outer.abort();
    expect(d.signal.aborted).toBe(false);
    expect(d.timedOut()).toBe(false);
  });
});

describe('browser features the older phones on the network do not have', () => {
  // Syntax is lowered by the build (target es2020); these are functions, which the build leaves alone.
  const banned: [RegExp, string][] = [
    [/AbortSignal\.(timeout|any)\b/, 'AbortSignal.timeout / .any (iOS 16 / 17.4): use lib/abort.ts'],
    [/\.(at|findLast|findLastIndex|toSorted|toReversed|toSpliced)\(/, 'array methods newer than iOS 15'],
    [/\bstructuredClone\(|Object\.(hasOwn|groupBy)\(|Promise\.withResolvers\(|crypto\.randomUUID\(/, 'functions newer than iOS 15 (randomUUID also needs https)'],
  ];
  const files = Object.entries(import.meta.glob('../src/**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true }) as Record<string, string>);

  it('are not called anywhere in the pages', () => {
    expect(files.length).toBeGreaterThan(30);
    const found: string[] = [];
    for (const [file, text] of files) {
      text.split('\n').forEach((line, i) => {
        if (line.trim().startsWith('//')) return;
        const code = line.split('//')[0] ?? '';
        for (const [re, why] of banned) if (re.test(code)) found.push(`${file}:${i + 1} ${why}`);
      });
    }
    expect(found).toEqual([]);
  });
});
