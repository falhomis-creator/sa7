// T068 — The admin panel at /admin (contract 6). Loaded only when /admin is opened (app/router.tsx
// imports it with import()), so subscribers' phones never download it.
//
//   GET /api/admin/me   401 -> the sign-in page
//                       403 -> "from the server only" with the address to open (decision d3)
//                       ok  -> the frame: header (name, alerts, sign out), the pages; /admin opens
//                              the statistics (T113, decision ن7), with what waits above them
// T097: the alerts (Alerts.tsx) are asked again every 10 seconds.
// Any admin call that answers 401 later (the session ended) brings the sign-in page back.

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Route, Routes } from 'react-router';
import { ErrorState, Spinner } from '../app/states';
import { ApiError } from '../lib/api';
import { ADMIN_KEY, adminApi, ME_KEY, ME_PATH, setUnauthorizedHandler, type AdminMe } from './api';
import { Login } from './Login';
import { ADMIN_PAGES, type AdminPage } from './nav';
import { countFor, HeaderAlerts, ME_EVERY_MS, NavCount, OverviewAlerts, titleWith } from './Alerts';
import Announcements from './Announcements';
import Blocked from './Blocked';
import Cards from './Cards';
import Channels from './Channels';
import Dashboard from './Dashboard';
import Downloads from './Downloads';
import Matches from './Matches';
import NasFolders from './NasFolders';
import Picks from './Picks';
import Genres from './Genres';
import Protection from './Protection';
import Reports from './Reports';
import Requests from './Requests';
import Scan from './Scan';
import Sections from './Sections';
import Stale from './Stale';

/** Pages that are built; the others say which task builds them. */
const BUILT: Record<string, (me: AdminMe) => ReactNode> = {
  // T113 (ن7): the first page, with what waits above the numbers
  stats: (me) => (
    <div className="space-y-6">
      <OverviewAlerts me={me} />
      <Dashboard />
    </div>
  ),
  downloads: () => <Downloads />,
  sections: () => <Sections />, protection: () => <Protection />, scan: () => <Scan />, 'nas-folders': () => <NasFolders />, stale: () => <Stale />, channels: () => <Channels />, announcements: () => <Announcements />, requests: () => <Requests />, reports: () => <Reports />, matches: () => <Matches />, cards: () => <Cards />, picks: () => <Picks />, genres: () => <Genres />, blocked: () => <Blocked />,
};

const TITLE = 'لوحة الإدارة - استراحة نت صح';

export default function AdminApp() {
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: ME_KEY,
    queryFn: () => adminApi.get<AdminMe>(ME_PATH),
    retry: false,
    staleTime: 5_000,
    // the alert counters (T097, SC-011: within 10 seconds), in a background tab too; a 401 here
    // also notices an ended session
    refetchInterval: ME_EVERY_MS,
    refetchIntervalInBackground: true,
  });

  useEffect(() => {
    const before = document.title;
    document.title = TITLE;
    return () => {
      document.title = before;
    };
  }, []);
  // T097: what waits, counted in the tab's title
  const data = me.data;
  useEffect(() => {
    document.title = data ? titleWith(TITLE, data) : TITLE;
  }, [data]);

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
  return (
    <div className="min-h-dvh">
      <header className="sticky top-0 z-20 border-b border-line bg-bg/95 backdrop-blur">
        <div className="no-scrollbar mx-auto flex h-14 max-w-6xl items-center gap-3 overflow-x-auto px-4">
          <Link to="/admin" className="shrink-0 font-bold">
            لوحة الإدارة <span className="text-accent">نت صح</span>
          </Link>
          <HeaderAlerts me={me} />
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
                  <NavCount n={countFor(me, p.path)} />
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>
        <main id="admin-main" className="min-w-0 flex-1">
          <Routes>
            {/* T113 (ن7): the statistics are the first page */}
            <Route index element={<Navigate to="stats" replace />} />
            {ADMIN_PAGES.map((p) => (
              <Route key={p.path} path={p.path} element={BUILT[p.path]?.(me) ?? <NotYet page={p} />} />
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

/** A page whose task is not built yet (the pages of later stories, listed in nav.ts with their task). */
function NotYet({ page }: { page: AdminPage }) {
  return (
    <Page title={page.label}>
      <p className="text-muted">{page.about}</p>
      <p className="text-sm text-faint">هذه الصفحة قيد البناء ({page.task}).</p>
    </Page>
  );
}
