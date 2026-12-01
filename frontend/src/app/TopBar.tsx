// T028 — Top bar: the name of the portal on the start side; a search button on phones, or the
// search field and the main links on wider screens.
import { Link, NavLink, useLocation } from 'react-router';
import { SearchIcon } from './icons';
import { NAV } from './nav';
import { SearchBox } from './SearchBox';

export function TopBar() {
  const { pathname } = useLocation();
  return (
    <header className="fixed inset-x-0 top-0 z-30 border-b border-line/60 bg-bg/90 pt-safe backdrop-blur">
      <div className="mx-auto flex h-topbar max-w-7xl items-center gap-4 px-4">
        <Link to="/" className="shrink-0 text-lg font-bold tracking-tight">
          استراحة <span className="text-accent">نت صح</span>
        </Link>

        <nav aria-label="التنقل الرئيسي" className="hidden md:block">
          <ul className="flex items-center gap-1">
            {NAV.filter((n) => n.to !== '/search').map(({ to, label, end }) => (
              <li key={to}>
                <NavLink
                  to={to}
                  end={end}
                  className={({ isActive }) =>
                    `rounded-full px-3 py-1.5 text-sm ${isActive ? 'bg-surface-2 text-ink' : 'text-muted hover:text-ink'}`
                  }
                >
                  {label}
                </NavLink>
              </li>
            ))}
          </ul>
        </nav>

        <div className="ms-auto flex items-center">
          {pathname !== '/search' && <SearchBox className="hidden w-72 md:block" />}
          {pathname !== '/search' && (
            <Link to="/search" aria-label="البحث" className="grid size-10 place-items-center rounded-full text-muted hover:text-ink md:hidden">
              <SearchIcon className="size-6" />
            </Link>
          )}
        </div>
      </div>
    </header>
  );
}
