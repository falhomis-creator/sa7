// T139.2 — Decision ق-15 (contract 3.4): the folders of a level, above the works.
//
//   ق-15.7 a tile: the folder's name, the works under it, the poster of its newest one
//   ق-15.8 a phone: one row that scrolls sideways, whatever their number, so the filters and the
//          works stay near the top; a wide screen: two rows at most, then «عرض الكل (العدد)»
// Each tile is a link (the back button goes up again) that keeps the sort and the filters (ق-15.9).

import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { counted, TITLES } from '../lib/format';
import type { FolderTile } from '../lib/types';
import { Poster } from './Poster';

/** How many tiles a row holds on this screen; 0 on a phone (the row scrolls instead). */
const WIDE: [string, number][] = [
  ['(min-width: 1280px)', 6],
  ['(min-width: 1024px)', 5],
  ['(min-width: 768px)', 4],
];
function columnsNow(): number {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return 0;
  return WIDE.find(([q]) => window.matchMedia(q).matches)?.[1] ?? 0;
}
export function useColumns(): number {
  const [n, setN] = useState(columnsNow);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const lists = WIDE.map(([q]) => window.matchMedia(q));
    const on = () => setN(columnsNow());
    for (const l of lists) l.addEventListener?.('change', on);
    return () => {
      for (const l of lists) l.removeEventListener?.('change', on);
    };
  }, []);
  return n;
}
export const ROWS_WIDE = 2;

function Tile({ tile, to }: { tile: FolderTile; to: string }) {
  return (
    <Link to={to} className="flex h-full items-center gap-3 rounded-card border border-line bg-surface p-2 transition-colors hover:border-accent hover:bg-surface-2">
      <span aria-hidden="true" className="aspect-[2/3] w-12 shrink-0 overflow-hidden rounded-md bg-surface-2">
        {tile.poster?.posterTag ? (
          <Poster id={tile.poster.titleId} tag={tile.poster.posterTag} name="" sizes="48px" />
        ) : (
          // no poster: a folder
          <svg viewBox="0 0 24 24" className="m-auto mt-[40%] size-6 text-faint" fill="none" stroke="currentColor" strokeWidth="1.6">
            <path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z" />
          </svg>
        )}
      </span>
      <span className="min-w-0">
        <span className="line-clamp-2 font-medium leading-snug">
          <bdi>{tile.name}</bdi>
        </span>
        <span className="block text-xs text-muted">{counted(tile.count, TITLES)}</span>
      </span>
    </Link>
  );
}

export function FolderTiles({ tiles, linkTo }: { tiles: FolderTile[]; linkTo: (id: number) => string }) {
  const columns = useColumns();
  const [all, setAll] = useState(false);
  if (tiles.length === 0) return null;
  if (columns === 0) {
    return (
      <nav aria-label="المجلدات" className="no-scrollbar -mx-4 overflow-x-auto px-4">
        <ul className="flex gap-2 pb-1">
          {tiles.map((t) => (
            <li key={t.id} className="w-44 shrink-0">
              <Tile tile={t} to={linkTo(t.id)} />
            </li>
          ))}
        </ul>
      </nav>
    );
  }
  const max = columns * ROWS_WIDE;
  const shown = all || tiles.length <= max ? tiles : tiles.slice(0, max);
  return (
    <nav aria-label="المجلدات" className="space-y-2">
      <ul className="grid gap-2" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {shown.map((t) => (
          <li key={t.id}>
            <Tile tile={t} to={linkTo(t.id)} />
          </li>
        ))}
      </ul>
      {tiles.length > max && (
        <button type="button" onClick={() => setAll((a) => !a)} aria-expanded={all} className="rounded-full bg-surface-2 px-4 py-1.5 text-sm font-medium hover:bg-line">
          {all ? 'عرض أقل' : `عرض الكل (${tiles.length})`}
        </button>
      )}
    </nav>
  );
}
