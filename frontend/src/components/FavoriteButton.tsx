// T086 — The heart (FR-502): adds a work to this phone's favourites or takes it out. Nothing is
// sent to the portal; the page "مفضلتي" and every other heart of the same work follow at once.
import { HeartIcon } from '../app/icons';
import { isFavorite, toggleFavorite } from '../device/store';
import { useDevice } from '../device/useDevice';

export function FavoriteButton({ titleId }: { titleId: string }) {
  const on = useDevice(() => isFavorite(titleId));
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => void toggleFavorite(titleId)}
      className={`inline-flex items-center gap-2 rounded-full px-4 py-1.5 text-sm font-medium ${on ? 'bg-accent/15 text-accent' : 'bg-surface-2 text-ink hover:bg-line'}`}
    >
      <HeartIcon className="size-4" fill={on ? 'currentColor' : 'none'} />
      {on ? 'في مفضلتي' : 'أضف إلى المفضلة'}
    </button>
  );
}
