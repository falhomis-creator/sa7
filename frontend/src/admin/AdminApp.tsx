// T068 — The admin panel at /admin (contract 6). Loaded only when /admin is opened (app/router.tsx
// imports it with import()), so subscribers' phones never download it.
//
//   GET /api/admin/me   401 -> the sign-in page
//                       403 -> "from the server only" with the address to open (decision d3)
//                       ok  -> the frame: header (name, alerts, sign out), the pages of Phase 5
// Any admin call that answers 401 later (the session ended) brings the sign-in page back.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { Link, NavLink, Route, Routes } from 'react-router';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { ADMIN_KEY, adminApi, ME_KEY, ME_PATH, setUnauthorizedHandler, type AdminMe } from './api';
import { Login } from './Login';
import { ADMIN_PAGES, type AdminPage } from './nav';
import Announcements from './Announcements';
import Blocked from './Blocked';
import Channels from './Channels';
import Protection from './Protection';
import Reports from './Reports';
import Requests from './Requests';
import Scan from './Scan';
import Sections from './Sections';

/** Pages that are built; the others say which task builds them. */
const BUILT: Record<string, () => ReactNode> = { sections: () => <Sections />, protection: () => <Protection />, scan: () => <Scan />, channels: () => <Channels />, announcements: () => <Announcements />, requests: () => <Requests />, reports: () => <Reports />, blocked: () => <Blocked /> };

const TITLE = 'لوحة الإدارة - استراحة نت صح';

export default function AdminApp() {
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: ME_KEY,
    queryFn: () => adminApi.get<AdminMe>(ME_PATH),
    retry: false,
    staleTime: 30_000,
    refetchInterval: 60_000, // the alert counters; a 401 here also notices an ended session
  });

  useEffect(() => {
    const before = document.title;
    document.title = TITLE;
    return () => {
      document.title = before;
    };
  }, []);

  // A 401 from any admin call: drop what was loaded and ask for the session again.
  useEffect(
    () =>
      setUnauthorizedHandler(() => {
        qc.removeQueries({ queryKey: [ADMIN_KEY], predicate: (q) => q.queryKey[1] !== 'me' });
        void qc.invalidateQueries({ queryKey: ME_KEY });
      }),
    [qc],
  );

  if (me.isPending) return <Spinner />;
  if (me.isError) {
    const e = me.error;
    if (e instanceof ApiError && e.code === 'UNAUTHORIZED') return <Login />;
    if (e instanceof ApiError && e.code === 'FORBIDDEN') return <FromServerOnly />;
    return (
      <main className="px-4 py-10">
        <ErrorState error={e} onRetry={() => void me.refetch()} />
      </main>
    );
  }
  return <Frame me={me.data} />;
}

function FromServerOnly() {
  const port = location.port && location.port !== '80' ? `:${location.port}` : '';
  return (
    <main className="mx-auto max-w-md space-y-3 px-4 py-16 text-center">
      <h1 className="text-xl font-bold">لوحة الإدارة تُفتح من السيرفر نفسه فقط</h1>
      <p className="text-muted">
        افتحها على السيرفر من هذا العنوان:{' '}
        <bdi dir="ltr" className="font-medium text-ink">{`http://127.0.0.1${port}/admin`}</bdi>
      </p>
    </main>
  );
}

function Frame({ me }: { me: AdminMe }) {
  const qc = useQueryClient();
  const signOut = useMutation({
    mutationFn: () => adminApi.post<void>('/api/admin/logout'),
    onSettled: () => {
      qc.removeQueries({ queryKey: [ADMIN_KEY], predicate: (q) => q.queryKey[1] !== 'me' });
      void qc.resetQueries({ queryKey: ME_KEY });
    },
  });
  const pending = me.alerts.pendingSections;
  const down = me.alerts.channelsDown;

  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-20 border-b border-line bg-bg/95 backdrop-blur">
        <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4">
          <Link to="/admin" className="shrink-0 font-bold">
            لوحة الإدارة <span className="text-accent">نت صح</span>
          </Link>
          {me.maintenance && (
            <Link to="/admin/protection" className="rounded-full bg-danger/15 px-3 py-1 text-sm text-danger">
              الصيانة مفعّلة
            </Link>
          )}
          {down > 0 && (
            <Link to="/admin/channels" className="rounded-full bg-danger/15 px-3 py-1 text-sm text-danger" aria-label={`قنوات توقفت: ${down}`}>
              قنوات توقفت: {down}
            </Link>
          )}
          {pending > 0 && (
            <Link to="/admin/sections" className="rounded-full bg-warn/15 px-3 py-1 text-sm text-warn" aria-label={`أقسام جديدة بانتظار التفعيل: ${pending}`}>
              أقسام جديدة: {pending}
            </Link>
          )}
          <div className="ms-auto flex items-center gap-3 text-sm">
            <span className="text-muted">
              <bdi>{me.username}</bdi>
            </span>
            <a href="/" className="text-muted hover:text-ink">
              البوابة
            </a>
            <button type="button" onClick={() => signOut.mutate()} disabled={signOut.isPending} className="rounded-full bg-surface-2 px-4 py-1.5 hover:bg-line disabled:opacity-60">
              خروج
            </button>
          </div>
        </div>
      </header>

      <div className="mx-auto flex max-w-6xl flex-col gap-6 px-4 py-6 md:flex-row">
        <nav aria-label="أقسام الإدارة" className="md:w-56 md:shrink-0">
          <ul className="no-scrollbar flex gap-2 overflow-x-auto md:flex-col md:gap-1">
            {ADMIN_PAGES.map((p) => (
              <li key={p.path} className="shrink-0">
                <NavLink
                  to={`/admin/${p.path}`}
                  className={({ isActive }) => `block rounded-lg px-3 py-2 text-sm ${isActive ? 'bg-surface-2 text-ink' : 'text-muted hover:text-ink'}`}
                >
                  {p.label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <main id="admin-main" className="min-w-0 flex-1">
          <Routes>
            <Route index element={<Overview me={me} />} />
            {ADMIN_PAGES.map((p) => (
              <Route key={p.path} path={p.path} element={BUILT[p.path]?.() ?? <NotYet page={p} />} />
            ))}
            <Route path="*" element={<Page title="الصفحة غير موجودة">
              <Link to="/admin" className="text-accent underline underline-offset-4">العودة إلى لوحة الإدارة</Link>
            </Page>} />
          </Routes>
        </main>
      </div>
    </div>
  );
}

function Page({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <section className="space-y-4">
      <h1 className="text-xl font-bold">{title}</h1>
      {children}
    </section>
  );
}

function Overview({ me }: { me: AdminMe }) {
  return (
    <Page title="لوحة الإدارة">
      {me.alerts.channelsDown > 0 && (
        <p role="alert" className="rounded-lg bg-danger/10 px-4 py-3 text-sm text-danger">
          {me.alerts.channelsDown === 1 ? 'قناة مباشرة توقفت' : `${me.alerts.channelsDown} قنوات مباشرة توقفت`} ولم تطّلع عليها بعد.{' '}
          <Link to="/admin/channels" className="underline underline-offset-4">
            القنوات المباشرة
          </Link>
        </p>
      )}
      {me.alerts.pendingSections > 0 && (
        <p role="status" className="rounded-lg bg-warn/10 px-4 py-3 text-sm text-warn">
          {me.alerts.pendingSections === 1 ? 'قسم جديد' : `${me.alerts.pendingSections} أقسام جديدة`} من Jellyfin بانتظار التفعيل.{' '}
          <Link to="/admin/sections" className="underline underline-offset-4">
            إلى الأقسام
          </Link>
        </p>
      )}
      <ul className="grid gap-3 sm:grid-cols-2">
        {ADMIN_PAGES.map((p) => (
          <li key={p.path}>
            <Link to={`/admin/${p.path}`} className="block h-full space-y-1 rounded-card border border-line bg-surface p-4 hover:border-accent">
              <span className="font-medium">{p.label}</span>
              <span className="block text-sm text-muted">{p.about}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Page>
  );
}

/** A page whose task is not built yet (the pages of later stories, listed in nav.ts with their task). */
function NotYet({ page }: { page: AdminPage }) {
  return (
    <Page title={page.label}>
      <p className="text-muted">{page.about}</p>
      <p className="text-sm text-faint">هذه الصفحة قيد البناء ({page.task}).</p>
    </Page>
  );
}
