// T028 — Bottom bar on phones (hidden from md up, where the top bar carries the links).
import { NavLink } from 'react-router';
import { NAV } from './nav';

export function BottomNav() {
  return (
    <nav
      aria-label="التنقل الرئيسي"
      className="fixed inset-x-0 bottom-0 z-30 border-t border-line bg-bg/95 pb-safe backdrop-blur md:hidden"
    >
      <ul className="mx-auto grid h-bottomnav max-w-lg grid-cols-5">
        {NAV.map(({ to, label, Icon, end, ...rest }) => (
          <li key={to}>
            <NavLink
              to={to}
              end={end}
              className={({ isActive }) =>
                `flex h-full flex-col items-center justify-center gap-0.5 text-[0.7rem] ${isActive ? 'text-accent' : 'text-muted hover:text-ink'}`
              }
            >
              <Icon className="size-6" />
              <span>{'short' in rest ? rest.short : label}</span>
            </NavLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}
