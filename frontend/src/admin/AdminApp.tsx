// T068 — The admin panel at /admin (contract 6). Loaded only when /admin is opened (app/router.tsx
// imports it with import()), so subscribers' phones never download it.
//
//   GET /api/admin/me   401 -> the sign-in page
//                       403 -> "from the server only" with the address to open (decision d3)
//                       ok  -> the frame: header (name, alerts, sign out), the pages; /admin opens
//                              the statistics (T113, decision ن7), with what waits above them
// T097: the alerts (Alerts.tsx) are asked again every 10 seconds.
// Any admin call that answers 401 later (the session ended) brings the sign-in page back.
// 2026-12-09 (the owner's report): signed out is an answer, not an error. /me's 401 is kept as
// `null`, so asking again never takes the sign-in page off the screen (a query with no answer goes
// back to "pending" when asked again: the spinner, then a new form with its fields empty); and while
// signed out nothing asks /me again on its own (no 10 seconds, no reconnect): signing in does.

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
import ContentTree from './ContentTree';
import Dashboard from './Dashboard';
import Downloads from './Downloads';
import Matches from './Matches';
import NasFolders from './NasFolders';
import Picks from './Picks';
import Genres from './Genres';
import Hotspot from './Hotspot';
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
  'content-tree': () => <ContentTree />,
  downloads: () => <Downloads />,
  sections: () => <Sections />, protection: () => <Protection />, scan: () => <Scan />, 'nas-folders': () => <NasFolders />, stale: () => <Stale />, channels: () => <Channels />, announcements: () => <Announcements />, requests: () => <Requests />, reports: () => <Reports />, matches: () => <Matches />, cards: () => <Cards />, hotspot: () => <Hotspot />, picks: () => <Picks />, genres: () => <Genres />, blocked: () => <Blocked />,
};

const TITLE = 'لوحة الإدارة - استراحة نت صح';

/** GET /api/admin/me: who is signed in, or null when nobody is (its 401). */
async function readMe(): Promise<AdminMe | null> {
  try {
    return await adminApi.get<AdminMe>(ME_PATH);
  } catch (e) {
    if (e instanceof ApiError && e.code === 'UNAUTHORIZED') return null;
    throw e;
  }
}

/** Signed in: /me is asked again on its own; signed out (null), never on its own. */
const signedIn = (q: { state: { data: AdminMe | null | undefined } }): boolean => q.state.data !== null;

export default function AdminApp() {
  const qc = useQueryClient();
  const me = useQuery({
    queryKey: ME_KEY,
    queryFn: readMe,
    retry: false,
    staleTime: 5_000,
    // the alert counters (T097, SC-011: within 10 seconds), in a background tab too; a 401 here
    // also notices an ended session. Not while the sign-in page shows.
    refetchInterval: (q) => (signedIn(q) ? ME_EVERY_MS : false),
    refetchIntervalInBackground: true,
    refetchOnReconnect: signedIn,
    refetchOnWindowFocus: false,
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
  // signed out: the same form stays while /me is asked again (its answer is kept until the new one)
  if (me.data === null) return <Login />;
  if (me.isError) {
    const e = me.error;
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
