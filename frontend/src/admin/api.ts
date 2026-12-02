// T068 — The admin pages' API calls (contract 6).
//
// - Every request carries "X-Sa7-Admin: 1" (the backend refuses a change without it: a page on
//   another site cannot add the header, so it cannot act in the owner's browser).
// - A 401 from any admin call means the session ended (12 hours idle, 7 days, new password, signed
//   out elsewhere): the handler the admin app registers takes the owner back to the sign-in page.

import { ApiError, request, type RequestOptions } from '../lib/api';

export const ADMIN_HEADER = { 'X-Sa7-Admin': '1' } as const;
/** Query keys of the admin pages all start with this, so signing out can drop them together. */
export const ADMIN_KEY = 'admin';
export const ME_KEY = [ADMIN_KEY, 'me'] as const;
export const ME_PATH = '/api/admin/me';

export interface AdminMe {
  username: string;
  /** maintenance.enabled (T072): the header says so while subscribers see the maintenance page. */
  maintenance?: boolean;
  alerts: { reports: number; requests: number; channelsDown: number; pendingSections: number };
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

/** "15 دقيقة", "دقيقة واحدة"... for the lock message. */
export function minutesText(seconds: number): string {
  const m = Math.max(1, Math.ceil(seconds / 60));
  if (m === 1) return 'دقيقة واحدة';
  if (m === 2) return 'دقيقتين';
  if (m <= 10) return `${m} دقائق`;
  return `${m} دقيقة`;
}
