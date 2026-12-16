// T028 — Top bar: the name of the portal on the start side; a search button on phones, or the
// search field and the main links on wider screens.
// Decision ق-04: "سجل المشاهدة" too: a button beside the search on phones and tablets, a link after
// "مفضلتي" from 1024 px up (at 768 px a fifth link made the row wrap: seen in Chrome).
// T141.3 (ق-11.136): «كروتي» beside it, at every width: a ticket, with the number of this phone's
// free cards on it when it has any.
import { Link, NavLink, useLocation } from 'react-router';
import { MyCardsButton } from '../components/MyCardsLinks';
import { SearchIcon } from './icons';
import { HISTORY, NAV } from './nav';
import { SearchBox } from './SearchBox';

/** The links of wider screens: the main places without the search (its field is here), the history after the favourites. */
const WIDE = NAV.filter((n) => n.to !== '/search').flatMap<{ to: string; label: string; end: boolean }>((n) => (n.to === '/favorites' ? [n, HISTORY] : [n]));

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
            {WIDE.map(({ to, label, end }) => (
              <li key={to} className={to === HISTORY.to ? 'hidden lg:block' : undefined}>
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

        <div className="ms-auto flex items-center gap-1">
          <MyCardsButton />
          <NavLink
            to={HISTORY.to}
            aria-label={HISTORY.label}
            className={({ isActive }) => `grid size-10 place-items-center rounded-full lg:hidden ${isActive ? 'text-accent' : 'text-muted hover:text-ink'}`}
          >
            <HISTORY.Icon className="size-6" />
          </NavLink>
          {/* a little narrower below 1024 px: the history button beside it takes its 44 px there */}
          {pathname !== '/search' && <SearchBox className="hidden w-60 md:block lg:w-72" />}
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
