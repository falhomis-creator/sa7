// T028 — The search field. Typing updates /search?q=... after a short pause, so results follow
// as the subscriber types (FR-003); Enter searches at once and lowers the phone keyboard.
import { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { CloseIcon, SearchIcon } from './icons';

export const SEARCH_DELAY_MS = 300;

export function SearchBox({ autoFocus = false, className = '' }: { autoFocus?: boolean; className?: string }) {
  const [params] = useSearchParams();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const onSearchPage = pathname === '/search';
  const [value, setValue] = useState(onSearchPage ? (params.get('q') ?? '') : '');
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const go = (q: string) => {
    const target = q.trim() ? `/search?q=${encodeURIComponent(q.trim())}` : '/search';
    // On the search page each keystroke replaces the history entry; Back returns to where the search began.
    navigate(target, { replace: onSearchPage });
  };

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return (
    <form
      role="search"
      className={`relative ${className}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (timer.current) clearTimeout(timer.current);
        go(value);
        // Lower the phone keyboard so the results can be seen.
        const input = e.currentTarget.querySelector('input');
        input?.blur();
      }}
    >
      <SearchIcon className="pointer-events-none absolute start-3 top-1/2 size-5 -translate-y-1/2 text-faint" />
      <input
        type="search"
        inputMode="search"
        enterKeyHint="search"
        autoComplete="off"
        autoFocus={autoFocus}
        aria-label="ابحث عن فيلم أو مسلسل"
        placeholder="ابحث عن فيلم أو مسلسل…"
        value={value}
        maxLength={60}
        onChange={(e) => {
          const v = e.target.value;
          setValue(v);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => go(v), SEARCH_DELAY_MS);
        }}
        className="h-11 w-full rounded-full border border-line bg-surface ps-10 pe-10 text-ink placeholder:text-faint focus:border-accent focus:outline-none"
      />
      {value && (
        <button
          type="button"
          aria-label="امسح البحث"
          onClick={() => {
            setValue('');
            if (timer.current) clearTimeout(timer.current);
            go('');
          }}
          className="absolute end-2 top-1/2 grid size-8 -translate-y-1/2 place-items-center rounded-full text-muted hover:text-ink"
        >
          <CloseIcon className="size-4" />
        </button>
      )}
    </form>
  );
}
