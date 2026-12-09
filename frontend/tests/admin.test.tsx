// T068 — The admin panel's frame and sign-in page (contract 6, 6.1; decisions d1-d4).
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { adminApi, minutesText } from '../src/admin/api';
import { ADMIN_PAGES } from '../src/admin/nav';
import { routes } from '../src/app/router';
import { ApiError, request } from '../src/lib/api';
import { makeQueryClient } from '../src/lib/queryClient';

const SRC = path.resolve(import.meta.dirname, '../src');

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}
type Reply = { status: number; body?: unknown; headers?: Record<string, string> };
let calls: Call[];
let server: (c: Call) => Reply;

const err = (status: number, code: string, message = 'x', headers: Record<string, string> = {}): Reply => ({ status, body: { error: { code, message, details: null } }, headers });
const ME = { username: 'fares', alerts: { reports: 0, requests: 0, channelsDown: 0, pendingSections: 0 } };

beforeEach(() => {
  calls = [];
  server = () => err(401, 'UNAUTHORIZED', 'سجّل الدخول أولاً.');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const c: Call = {
        url,
        method: init.method ?? 'GET',
        headers: Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>).map(([k, v]) => [k.toLowerCase(), v])),
        body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
      };
      calls.push(c);
      const r = server(c);
      return new Response(r.status === 204 ? null : JSON.stringify(r.body ?? {}), { status: r.status, headers: { 'X-Sa7-Build': 'dev', ...r.headers } });
    }),
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
});

function renderAt(p: string) {
  const router = createMemoryRouter(routes, { initialEntries: [p] });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const signedIn = () => {
  let session = true;
  server = (c) => {
    if (c.url === '/api/admin/logout') {
      session = false;
      return { status: 204 };
    }
    if (!session) return err(401, 'UNAUTHORIZED');
    if (c.url === '/api/admin/me') return { status: 200, body: ME };
    return err(404, 'NOT_FOUND');
  };
  return { end: () => (session = false) };
};
const fill = (username: string, password: string) => {
  fireEvent.change(screen.getByLabelText('اسم المستخدم'), { target: { value: username } });
  fireEvent.change(screen.getByLabelText('كلمة المرور'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'دخول' }));
};

describe('loaded on demand, outside the subscribers\' pages', () => {
  it('the router reaches the admin code only through import(), and nothing else imports it', () => {
    const files: string[] = [];
    const walk = (d: string) => {
      for (const f of readdirSync(d)) {
        const p = path.join(d, f);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(f)) files.push(p);
      }
    };
    walk(SRC);
    const outside = files.filter((f) => !f.startsWith(path.join(SRC, 'admin') + path.sep));
    const staticImports = outside.filter((f) => /^\s*import[^(]*from\s+['"][./]*\/?admin\//m.test(readFileSync(f, 'utf8')) || /from\s+['"]\.\.?\/(\.\.\/)*admin\//.test(readFileSync(f, 'utf8')));
    expect(staticImports).toEqual([]);
    const router = readFileSync(path.join(SRC, 'app/router.tsx'), 'utf8');
    expect(router).toMatch(/import\(['"]\.\.\/admin\/AdminApp['"]\)/);
  });

  it('/admin shows the sign-in page in its own frame, without the subscribers\' bars', async () => {
    renderAt('/admin');
    expect(await screen.findByRole('heading', { name: 'لوحة الإدارة' })).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'التنقل الرئيسي' })).toBeNull();
    expect(calls.map((c) => c.url)).toEqual(['/api/admin/me']);
    expect(document.title).toBe('لوحة الإدارة - استراحة نت صح');
  });
});

describe('signing in', () => {
  it('sends the name and password with X-Sa7-Admin, then shows the panel', async () => {
    let session = false;
    server = (c) => {
      if (c.url === '/api/admin/login') {
        session = true;
        return { status: 200, body: { username: 'fares' } };
      }
      return session ? { status: 200, body: ME } : err(401, 'UNAUTHORIZED');
    };
    renderAt('/admin');
    await screen.findByLabelText('اسم المستخدم');
    fill('  fares ', 'كلمة-سر-طويلة 2026');
    expect(await screen.findByRole('navigation', { name: 'أقسام الإدارة' })).toBeTruthy();
    const login = calls.find((c) => c.url === '/api/admin/login') as Call;
    expect(login.method).toBe('POST');
    expect(login.headers['x-sa7-admin']).toBe('1');
    expect(login.body).toEqual({ username: 'fares', password: 'كلمة-سر-طويلة 2026' });
    expect(screen.getByText('fares')).toBeTruthy();
  });

  /** The server's answers to /me take this long from now on, as over the network (the form had time to go). */
  const slowMe = (ms: number) => {
    const fast = fetch;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        if (url === '/api/admin/me') await new Promise((r) => setTimeout(r, ms));
        return fast(url, init);
      }),
    );
  };

  it('what is being typed stays: no asking /me again while signed out, and no new form (the 401 loop, 2026-12-09)', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      slowMe(300);
      renderAt('/admin');
      const name = (await screen.findByLabelText('اسم المستخدم')) as HTMLInputElement;
      const asked = calls.filter((c) => c.url === '/api/admin/me').length;
      fireEvent.change(name, { target: { value: 'far' } });
      fireEvent.change(screen.getByLabelText('كلمة المرور'), { target: { value: 'half a pass' } });
      // more than the panel's 10 seconds of asking, with the server still saying 401
      await act(async () => {
        await vi.advanceTimersByTimeAsync(25_000);
      });
      // the same form, its text kept
      expect(screen.getByLabelText('اسم المستخدم')).toBe(name);
      expect(name.value).toBe('far');
      expect((screen.getByLabelText('كلمة المرور') as HTMLInputElement).value).toBe('half a pass');
      expect(calls.filter((c) => c.url === '/api/admin/me')).toHaveLength(asked);
      // the network back after a cut: still nothing asked, nothing cleared
      await act(async () => {
        window.dispatchEvent(new Event('offline'));
        window.dispatchEvent(new Event('online'));
        window.dispatchEvent(new Event('visibilitychange'));
        window.dispatchEvent(new Event('focus'));
        await vi.advanceTimersByTimeAsync(1_000);
      });
      expect(calls.filter((c) => c.url === '/api/admin/me')).toHaveLength(asked);
      expect(name.value).toBe('far');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a 401 of /me asked while the form is on screen (another page of the panel ended its session) keeps the form and its text', async () => {
    renderAt('/admin');
    const name = (await screen.findByLabelText('اسم المستخدم')) as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'fares' } });
    slowMe(200);
    await act(async () => {
      await expect(adminApi.get('/api/admin/settings')).rejects.toBeInstanceOf(ApiError);
    });
    // while /me is asked again, and after its 401
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.getByLabelText('اسم المستخدم')).toBe(name);
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/admin/me')).toHaveLength(2));
    await new Promise((r) => setTimeout(r, 300));
    expect(screen.getByLabelText('اسم المستخدم')).toBe(name);
    expect(name.value).toBe('fares');
  });

  it('a wrong password: the message, the name kept, the password cleared', async () => {
    server = (c) => (c.url === '/api/admin/login' ? err(401, 'BAD_CREDENTIALS', 'اسم المستخدم أو كلمة المرور غير صحيحة.') : err(401, 'UNAUTHORIZED'));
    renderAt('/admin');
    await screen.findByLabelText('اسم المستخدم');
    fill('fares', 'wrong password!');
    expect((await screen.findByRole('alert')).textContent).toBe('اسم المستخدم أو كلمة المرور غير صحيحة.');
    expect((screen.getByLabelText('اسم المستخدم') as HTMLInputElement).value).toBe('fares');
    expect((screen.getByLabelText('كلمة المرور') as HTMLInputElement).value).toBe('');
  });

  it('locked: says for how long, from Retry-After (d1)', async () => {
    server = (c) => (c.url === '/api/admin/login' ? err(423, 'LOCKED', 'الحساب مقفل مؤقتاً، حاول لاحقاً.', { 'Retry-After': '290' }) : err(401, 'UNAUTHORIZED'));
    renderAt('/admin');
    await screen.findByLabelText('اسم المستخدم');
    fill('fares', 'wrong password!');
    expect((await screen.findByRole('alert')).textContent).toContain('حاول بعد 5 دقائق');
  });

  it('an empty field is not sent', async () => {
    renderAt('/admin');
    await screen.findByLabelText('اسم المستخدم');
    fill('fares', '');
    expect((await screen.findByRole('alert')).textContent).toBe('اكتب اسم المستخدم وكلمة المرور.');
    fill('   ', 'something long');
    expect(calls.filter((c) => c.url === '/api/admin/login')).toEqual([]);
  });

  it('the fields: name left-to-right, password hidden, the browser may fill them', async () => {
    renderAt('/admin');
    const user = (await screen.findByLabelText('اسم المستخدم')) as HTMLInputElement;
    const pass = screen.getByLabelText('كلمة المرور') as HTMLInputElement;
    expect([user.autocomplete, user.dir]).toEqual(['username', 'ltr']);
    expect([pass.type, pass.autocomplete]).toEqual(['password', 'current-password']);
  });

  it('opened from another address: says to open it on the server, with the address (d3)', async () => {
    server = () => err(403, 'FORBIDDEN', 'غير مسموح.');
    renderAt('/admin');
    expect(await screen.findByText('لوحة الإدارة تُفتح من السيرفر نفسه فقط')).toBeTruthy();
    expect(screen.getByText(/^http:\/\/127\.0\.0\.1(:\d+)?\/admin$/)).toBeTruthy();
    expect(screen.queryByLabelText('كلمة المرور')).toBeNull();
  });

  it('the backend down: the usual error with "try again"', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    renderAt('/admin');
    expect(await screen.findByText(/تعذّر الاتصال بالاستراحة/, {}, { timeout: 8000 })).toBeTruthy();
    expect(screen.getByRole('button', { name: /حاول مرة أخرى/ })).toBeTruthy();
  }, 10_000);
});

describe('the panel', () => {
  it('lists the pages, all built now, the statistics first; /admin opens them; an unknown page is "not found"', async () => {
    signedIn();
    const router = renderAt('/admin');
    const nav = await screen.findByRole('navigation', { name: 'أقسام الإدارة' });
    expect([...nav.querySelectorAll('a')].map((a) => a.textContent)).toEqual(ADMIN_PAGES.map((p) => p.label));
    // every Phase 5 page is built now: none says "being built"
    expect(screen.queryByText(/قيد البناء/)).toBeNull();
    await waitFor(() => expect(router.state.location.pathname).toBe('/admin/stats'));
    await act(() => router.navigate('/admin/nothing'));
    expect(screen.getByText('الصفحة غير موجودة')).toBeTruthy();
    expect(calls.filter((c) => c.url === '/api/admin/me')).toHaveLength(1);
  });

  it('new sections waiting: a link in the header and on the overview', async () => {
    server = () => ({ status: 200, body: { ...ME, alerts: { ...ME.alerts, pendingSections: 8 } } });
    renderAt('/admin');
    const badge = await screen.findByRole('link', { name: 'أقسام جديدة بانتظار التفعيل: 8' });
    expect(badge.getAttribute('href')).toBe('/admin/sections');
    // the overview's line is now at the top of the statistics, where /admin opens (T113, ن7)
    expect((await screen.findByRole('status')).textContent).toContain('8 أقسام جديدة');
  });

  it('no alert when nothing waits', async () => {
    signedIn();
    renderAt('/admin');
    await screen.findByRole('navigation', { name: 'أقسام الإدارة' });
    expect(screen.queryByText(/أقسام جديدة/)).toBeNull();
  });

  it('sign out: POST with X-Sa7-Admin, then the sign-in page', async () => {
    signedIn();
    renderAt('/admin');
    fireEvent.click(await screen.findByRole('button', { name: 'خروج' }));
    expect(await screen.findByLabelText('كلمة المرور')).toBeTruthy();
    const out = calls.find((c) => c.url === '/api/admin/logout') as Call;
    expect(out.method).toBe('POST');
    expect(out.headers['x-sa7-admin']).toBe('1');
  });

  it('a session that ends while the panel is open (401 on any admin call) brings the sign-in page back', async () => {
    const s = signedIn();
    renderAt('/admin/nothing-here');
    await screen.findByText('الصفحة غير موجودة');
    s.end();
    await act(async () => {
      await expect(adminApi.get('/api/admin/settings')).rejects.toBeInstanceOf(ApiError);
    });
    expect(await screen.findByLabelText('كلمة المرور')).toBeTruthy();
    // and it does not go round in circles: the 401 of /me itself does not ask again
    await new Promise((r) => setTimeout(r, 300));
    expect(calls.filter((c) => c.url === '/api/admin/me').length).toBeLessThanOrEqual(3);
  });

  it('the subscribers\' pages are unchanged', async () => {
    server = () => ({ status: 200, body: { announcements: [], matches: null, trending: null, suggestEnabled: false, rows: [] } });
    renderAt('/');
    await waitFor(() => expect(screen.getAllByRole('navigation', { name: 'التنقل الرئيسي' }).length).toBeGreaterThan(0));
    expect(calls.some((c) => c.url.startsWith('/api/admin'))).toBe(false);
  });
});

describe('helpers', () => {
  it('every admin request carries X-Sa7-Admin, GET included', async () => {
    server = () => ({ status: 200, body: {} });
    await adminApi.get('/api/admin/x');
    await adminApi.put('/api/admin/x', { a: 1 });
    await adminApi.del('/api/admin/x');
    expect(calls.map((c) => [c.method, c.headers['x-sa7-admin']])).toEqual([
      ['GET', '1'],
      ['PUT', '1'],
      ['DELETE', '1'],
    ]);
  });

  it('ApiError keeps Retry-After in seconds, and only a plain number', async () => {
    for (const [header, want] of [['900', 900], [' 60 ', 60], ['Wed, 21 Oct 2026 07:28:00 GMT', null], ['1.5', null], ['-5', null], ['', null]] as const) {
      server = () => err(423, 'LOCKED', 'x', header ? { 'Retry-After': header } : {});
      const e = await request('/api/x').catch((x: unknown) => x);
      expect((e as ApiError).retryAfter, header).toBe(want);
    }
  });

  it('minutes in Arabic', () => {
    expect([30, 60, 120, 300, 900, 61].map(minutesText)).toEqual(['دقيقة واحدة', 'دقيقة واحدة', 'دقيقتين', '5 دقائق', '15 دقيقة', 'دقيقتين']);
  });
});
