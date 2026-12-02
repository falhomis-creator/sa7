// T027 — Client for the portal API (contracts/portal-api.md §1).
//
// - Relative paths: the same address the page came from (http://192.168.76.66, or :8088 in tests).
// - Every failure becomes an ApiError with a code and an Arabic message ready to show:
//   the contract's own code when the backend answered (§1.3, §7), NETWORK when nothing answered,
//   TIMEOUT when it answered too slowly.
// - Decision a5: if the backend's X-Sa7-Build differs from this page's build, a newer version was
//   deployed while the page was open, so the page reloads itself once (never in a loop).

import { deadline } from './abort';
import type { ErrorBody, ErrorCode } from './types';

export const BUILD: string = typeof __SA7_BUILD__ === 'string' ? __SA7_BUILD__ : 'dev';

export type ClientErrorCode = ErrorCode | 'NETWORK' | 'TIMEOUT' | 'BAD_RESPONSE';

const CLIENT_MESSAGES: Record<'NETWORK' | 'TIMEOUT' | 'BAD_RESPONSE', string> = {
  NETWORK: 'تعذّر الاتصال بالاستراحة. تأكد من اتصالك بشبكة الواي فاي.',
  TIMEOUT: 'الاستراحة بطيئة الآن، حاول مرة أخرى.',
  BAD_RESPONSE: 'حدث خطأ، حاول مرة أخرى.',
};

export class ApiError extends Error {
  readonly code: ClientErrorCode;
  readonly status: number | null;
  readonly details: unknown;
  /** Seconds from the Retry-After header (429 RATE_LIMITED, 423 LOCKED), when the server sent one. */
  readonly retryAfter: number | null;
  constructor(code: ClientErrorCode, message: string, status: number | null = null, details: unknown = null, retryAfter: number | null = null) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
    this.details = details;
    this.retryAfter = retryAfter;
  }
  /** Worth trying again by itself (the network or the server, not the request). */
  get retryable(): boolean {
    return this.code === 'NETWORK' || this.code === 'TIMEOUT' || this.status === 503 || this.status === 502 || this.status === 504;
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  query?: Record<string, string | number | boolean | null | undefined>;
  signal?: AbortSignal;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

const RELOAD_KEY = 'sa7.reloadedFor';

/** Reloads the page once when the server runs another build than this page. */
export function checkBuild(serverBuild: string | null, storage: Pick<Storage, 'getItem' | 'setItem'> | null = safeSession(), reload: () => void = () => location.reload()): boolean {
  if (!serverBuild || serverBuild === 'dev' || BUILD === 'dev' || serverBuild === BUILD) return false;
  // Remember which build we reloaded for: if the new page still differs (cache, proxy), do not loop.
  if (storage?.getItem(RELOAD_KEY) === serverBuild) return false;
  storage?.setItem(RELOAD_KEY, serverBuild);
  reload();
  return true;
}

function safeSession(): Storage | null {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null; // private mode on some browsers
  }
}

function withQuery(path: string, query?: RequestOptions['query']): string {
  if (!query) return path;
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== null && v !== '') sp.set(k, String(v));
  const s = sp.toString();
  return s ? `${path}${path.includes('?') ? '&' : '?'}${s}` : path;
}

export async function request<T>(path: string, o: RequestOptions = {}, fetchImpl: typeof fetch = fetch): Promise<T> {
  // not AbortSignal.timeout() / AbortSignal.any(): older phones do not have them (lib/abort.ts)
  const limit = deadline(o.timeoutMs ?? 15_000, o.signal);
  const headers: Record<string, string> = { Accept: 'application/json', ...o.headers };
  if (o.body !== undefined) headers['Content-Type'] = 'application/json';

  let res: Response;
  let text: string;
  try {
    res = await fetchImpl(withQuery(path, o.query), {
      method: o.method ?? 'GET',
      headers,
      body: o.body === undefined ? undefined : JSON.stringify(o.body),
      signal: limit.signal,
      credentials: 'same-origin',
    });
    checkBuild(res.headers.get('X-Sa7-Build'));
    if (res.status === 204 || res.status === 304) return undefined as T;
    // the body is part of the request: a reply that stops half way is a timeout too
    text = await res.text();
  } catch (err) {
    if (o.signal?.aborted) throw err; // the page cancelled it (navigation): not an error to show
    if (limit.timedOut()) throw new ApiError('TIMEOUT', CLIENT_MESSAGES.TIMEOUT);
    throw new ApiError('NETWORK', CLIENT_MESSAGES.NETWORK);
  } finally {
    limit.done();
  }

  let data: unknown = undefined;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      // nginx error pages and maintenance.html are not JSON
      if (res.status === 503) throw new ApiError('MAINTENANCE', 'الاستراحة متوقفة مؤقتاً للصيانة.', 503);
      throw new ApiError('BAD_RESPONSE', CLIENT_MESSAGES.BAD_RESPONSE, res.status);
    }
  }
  if (!res.ok) {
    const e = (data as Partial<ErrorBody> | undefined)?.error;
    const ra = res.headers.get('Retry-After');
    const retryAfter = ra && /^\d{1,6}$/.test(ra.trim()) ? Number(ra.trim()) : null;
    if (e?.code && e.message) throw new ApiError(e.code, e.message, res.status, e.details ?? null, retryAfter);
    throw new ApiError('BAD_RESPONSE', CLIENT_MESSAGES.BAD_RESPONSE, res.status);
  }
  return data as T;
}

export const api = {
  get: <T>(path: string, o?: Omit<RequestOptions, 'method' | 'body'>) => request<T>(path, { ...o, method: 'GET' }),
  post: <T>(path: string, body?: unknown, o?: Omit<RequestOptions, 'method' | 'body'>) => request<T>(path, { ...o, method: 'POST', body }),
  put: <T>(path: string, body?: unknown, o?: Omit<RequestOptions, 'method' | 'body'>) => request<T>(path, { ...o, method: 'PUT', body }),
  del: <T>(path: string, o?: Omit<RequestOptions, 'method' | 'body'>) => request<T>(path, { ...o, method: 'DELETE' }),
};

/** Address of a poster or other image (contract §5.6); the width is rounded up to an allowed size. */
const WIDTHS = [120, 160, 240, 320, 480, 720, 1280] as const;
export function imageUrl(id: string, tag: string | null, opts: { type?: 'Primary' | 'Backdrop' | 'Thumb' | 'Logo'; width: number }): string | null {
  if (!tag) return null;
  const w = WIDTHS.find((x) => x >= opts.width) ?? 1280;
  return `/img/${id}/${opts.type ?? 'Primary'}/${w}?t=${encodeURIComponent(tag)}`;
}
