// T068 — The admin pages' API calls (contract 6).
//
// - Every request carries "X-Sa7-Admin: 1" (the backend refuses a change without it: a page on
//   another site cannot add the header, so it cannot act in the owner's browser).
// - A 401 from any admin call means the session ended (12 hours idle, 7 days, new password, signed
//   out elsewhere): the handler the admin app registers takes the owner back to the sign-in page.

import { deadline } from '../lib/abort';
import { ApiError, request, type RequestOptions } from '../lib/api';
import type { ErrorBody } from '../lib/types';

export const ADMIN_HEADER = { 'X-Sa7-Admin': '1' } as const;
/** Query keys of the admin pages all start with this, so signing out can drop them together. */
export const ADMIN_KEY = 'admin';
export const ME_KEY = [ADMIN_KEY, 'me'] as const;
export const ME_PATH = '/api/admin/me';

export interface AdminMe {
  username: string;
  /** maintenance.enabled (T072): the header says so while subscribers see the maintenance page. */
  maintenance?: boolean;
  /** T114 (ل8): null while a backup succeeded in the last 48 hours; the alert otherwise. */
  backup?: { lastOkAt: string | null; lastRunAt: string | null; lastError: string | null } | null;
  /** newFolders (decision ق-02): NAS folders with media that no library holds, found after the first look. */
  /** matches (decision ق-16): those that wait for a result, or that the source gives another one than the owner's. */
  /** raffles, raffleSkipped (T141.2, ق-11.126): rounds that wait for the owner's draw; daily raffles whose day was passed over. */
  alerts: { reports: number; requests: number; channelsDown: number; pendingSections: number; newFolders?: number; matches?: number; raffles?: number; raffleSkipped?: number };
}

let onUnauthorized: (() => void) | null = null;
/** The admin app sets this while it is on screen; returns the function that removes it. */
export function setUnauthorizedHandler(fn: () => void): () => void {
  onUnauthorized = fn;
  return () => {
    if (onUnauthorized === fn) onUnauthorized = null;
  };
}

export async function adminRequest<T>(path: string, o: RequestOptions = {}, fetchImpl: typeof fetch = fetch): Promise<T> {
  try {
    return await request<T>(path, { ...o, headers: { ...o.headers, ...ADMIN_HEADER } }, fetchImpl);
  } catch (e) {
    // /api/admin/me answers for itself: its own 401 is what shows the sign-in page.
    if (e instanceof ApiError && e.code === 'UNAUTHORIZED' && path.split('?')[0] !== ME_PATH) onUnauthorized?.();
    throw e;
  }
}

type Opts = Omit<RequestOptions, 'method' | 'body'>;
export const adminApi = {
  get: <T>(path: string, o?: Opts) => adminRequest<T>(path, { ...o, method: 'GET' }),
  post: <T>(path: string, body?: unknown, o?: Opts) => adminRequest<T>(path, { ...o, method: 'POST', body }),
  put: <T>(path: string, body?: unknown, o?: Opts) => adminRequest<T>(path, { ...o, method: 'PUT', body }),
  del: <T>(path: string, o?: Opts) => adminRequest<T>(path, { ...o, method: 'DELETE' }),
};

/**
 * Sends a file as the body itself (a channel's logo, T079). The JSON client cannot: it would turn
 * the picture into text. Same header, same errors, same end of session as the other admin calls.
 */
export async function adminUpload<T>(path: string, file: Blob, fetchImpl: typeof fetch = fetch): Promise<T> {
  const limit = deadline(30_000);
  let res: Response;
  let text: string;
  try {
    res = await fetchImpl(path, { method: 'POST', headers: { ...ADMIN_HEADER, Accept: 'application/json', 'Content-Type': file.type || 'application/octet-stream' }, body: file, signal: limit.signal, credentials: 'same-origin' });
    text = await res.text();
  } catch {
    throw new ApiError(limit.timedOut() ? 'TIMEOUT' : 'NETWORK', limit.timedOut() ? 'الاستراحة بطيئة الآن، حاول مرة أخرى.' : 'تعذّر الاتصال بالاستراحة. تأكد من اتصالك بشبكة الواي فاي.');
  } finally {
    limit.done();
  }
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : undefined;
  } catch {
    throw new ApiError('BAD_RESPONSE', 'حدث خطأ، حاول مرة أخرى.', res.status);
  }
  if (!res.ok) {
    const e = (data as Partial<ErrorBody> | undefined)?.error;
    if (e?.code === 'UNAUTHORIZED') onUnauthorized?.();
    // too large is refused before the backend looks at the picture: it only says "bad request"
    if (res.status === 413) throw new ApiError(e?.code ?? 'BAD_RESPONSE', 'الصورة أكبر من 512 كيلوبايت.', 413);
    if (e?.code && e.message) throw new ApiError(e.code, e.message, res.status, e.details ?? null);
    throw new ApiError('BAD_RESPONSE', 'حدث خطأ، حاول مرة أخرى.', res.status);
  }
  return data as T;
}

/** "15 دقيقة", "دقيقة واحدة"... for the lock message. */
export function minutesText(seconds: number): string {
  const m = Math.max(1, Math.ceil(seconds / 60));
  if (m === 1) return 'دقيقة واحدة';
  if (m === 2) return 'دقيقتين';
  if (m <= 10) return `${m} دقائق`;
  return `${m} دقيقة`;
}
