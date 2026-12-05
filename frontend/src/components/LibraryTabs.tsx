// Decision ق-04 — "مكتبتي": the two lists this phone keeps, one tap from each other. Shown at the
// top of "مفضلتي" and of "سجل المشاهدة"; the one open is marked.
import { NavLink } from 'react-router';

export const LIBRARY_TABS = [
  { to: '/favorites', label: 'المفضلة' },
  { to: '/history', label: 'سجل المشاهدة' },
] as const;

export function LibraryTabs() {
  return (
    <nav aria-label="مكتبتي">
      <ul className="flex gap-2">
        {LIBRARY_TABS.map(({ to, label }) => (
          <li key={to}>
            <NavLink
              to={to}
              className={({ isActive }) => `block rounded-full px-4 py-1.5 text-sm font-medium ${isActive ? 'bg-accent text-accent-ink' : 'bg-surface-2 text-muted hover:text-ink'}`}
            >
              {label}
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
