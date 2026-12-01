// T047 — A poster from /img/ (contract 5.6): WebP made by Jellyfin, kept 30 days by nginx.
// The browser picks the width it needs from a short list, so a phone never downloads a 720 px
// picture for a 112 px card. Without a picture, or when it fails, the title's name is shown on a
// tinted block instead, so a card is never empty.

import { useState } from 'react';

/** The widths nginx accepts (contract 5.6); anything else is a 404 there. */
export const IMAGE_WIDTHS = [120, 160, 240, 320, 480, 720, 1280] as const;
export type ImageWidth = (typeof IMAGE_WIDTHS)[number];
export type ImageType = 'Primary' | 'Backdrop' | 'Thumb' | 'Logo';

export function imageUrl(id: string, type: ImageType, width: ImageWidth, tag: string): string {
  return `/img/${id}/${type}/${width}?t=${encodeURIComponent(tag)}`;
}

/** Poster widths offered to the browser: enough for 2x and 3x screens at card sizes. */
const POSTER_SET: ImageWidth[] = [160, 240, 320, 480];

export function posterSrcSet(id: string, tag: string): string {
  return POSTER_SET.map((w) => `${imageUrl(id, 'Primary', w, tag)} ${w}w`).join(', ');
}

/** A stable hue from the id (FNV-1a), so the same title keeps the same tint everywhere and ids one character apart still differ. */
export function hueOf(id: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
  return (h >>> 0) % 360;
}

export function Poster({
  id,
  tag,
  name,
  sizes = '(min-width: 640px) 144px, 112px',
  eager = false,
}: {
  id: string;
  tag: string | null;
  name: string;
  /** The rendered width, for the browser to pick from the srcset. */
  sizes?: string;
  /** The first cards of the first row: no lazy loading, so the home page fills at once (SC-001). */
  eager?: boolean;
}) {
  const [failed, setFailed] = useState(false);
  if (!tag || failed) {
    const h = hueOf(id);
    return (
      <div
        className="flex size-full items-center justify-center p-2 text-center text-sm font-medium leading-snug text-ink/90"
        style={{ background: `linear-gradient(160deg, hsl(${h} 35% 24%), hsl(${(h + 40) % 360} 30% 12%))` }}
        data-testid="poster-fallback"
      >
        <span className="line-clamp-4">{name}</span>
      </div>
    );
  }
  return (
    <img
      src={imageUrl(id, 'Primary', 240, tag)}
      srcSet={posterSrcSet(id, tag)}
      sizes={sizes}
      alt=""
      loading={eager ? 'eager' : 'lazy'}
      decoding="async"
      draggable={false}
      onError={() => setFailed(true)}
      className="size-full object-cover"
    />
  );
}
