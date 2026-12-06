// T047 — Poster card, badges and row (contract 2 TitleCard, 5.6 images; FR-1001 to FR-1003).
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { BadgeChips, badgeText } from '../src/components/BadgeChips';
import { IMAGE_WIDTHS, Poster, hueOf, imageUrl, posterSrcSet } from '../src/components/Poster';
import { PosterRow } from '../src/components/PosterRow';
import { TitleCardView, metaText, seasonsText } from '../src/components/TitleCardView';
import { yearSpan, yearsSpoken, yearsText } from '../src/lib/format';
import type { TitleCard } from '../src/lib/types';

const ID = '4f1c0e7a9b2d4c55a1e3f0b6c7d8e9f0';
const card = (more: Partial<TitleCard> = {}): TitleCard => ({
  id: ID, kind: 'movie', name: 'عائلة زيزي', year: 1963, rating: 7.9, sectionId: 3, posterTag: '8c1f',
  badges: { quality: '720p', lang: null, isNew: false, needsVlc: true }, seasonCount: null, episodeCount: null, ...more,
});
const inRouter = (ui: React.ReactNode) => render(<MemoryRouter>{ui}</MemoryRouter>);

describe('images (contract 5.6)', () => {
  it('builds /img/{id}/{type}/{w}?t={tag} with the widths nginx accepts only', () => {
    expect(imageUrl(ID, 'Primary', 240, '8c1f')).toBe(`/img/${ID}/Primary/240?t=8c1f`);
    expect(imageUrl(ID, 'Backdrop', 1280, 'a b')).toBe(`/img/${ID}/Backdrop/1280?t=a%20b`);
    const widths = posterSrcSet(ID, 't').split(', ').map((x) => Number(/\/(\d+)\?/.exec(x)?.[1]));
    expect(widths.every((w) => (IMAGE_WIDTHS as readonly number[]).includes(w))).toBe(true);
    expect(posterSrcSet(ID, 't')).toContain('480w');
  });

  it('a poster: lazy by default, eager when asked, never in the accessibility tree', () => {
    const { container, rerender } = render(<Poster id={ID} tag="t" name="x" />);
    const img = container.querySelector('img') as HTMLImageElement;
    expect([img.getAttribute('loading'), img.getAttribute('alt'), img.getAttribute('src')]).toEqual(['lazy', '', `/img/${ID}/Primary/240?t=t`]);
    expect(img.getAttribute('sizes')).toBe('(min-width: 640px) 144px, 112px');
    rerender(<Poster id={ID} tag="t" name="x" eager />);
    expect(container.querySelector('img')?.getAttribute('loading')).toBe('eager');
  });

  it('without a picture, or when it fails to load, the name on a tinted block', () => {
    const { container, rerender } = render(<Poster id={ID} tag={null} name="عائلة زيزي" />);
    expect(screen.getByTestId('poster-fallback').textContent).toBe('عائلة زيزي');
    expect(container.querySelector('img')).toBeNull();
    rerender(<Poster id={ID} tag="t" name="عائلة زيزي" />);
    fireEvent.error(container.querySelector('img') as HTMLImageElement);
    expect(screen.getByTestId('poster-fallback')).toBeTruthy();
  });

  it('ids one character apart get clearly different tints', () => {
    const hues = Array.from({ length: 6 }, (_, i) => hueOf(`${'a'.repeat(31)}${i}`));
    for (let i = 1; i < hues.length; i++) {
      const d = Math.abs((hues[i] as number) - (hues[i - 1] as number));
      expect(Math.min(d, 360 - d)).toBeGreaterThan(15);
    }
  });

  it('the same title keeps the same tint', () => {
    const a = render(<Poster id={ID} tag={null} name="x" />).getByTestId('poster-fallback').getAttribute('style');
    const b = render(<Poster id={ID} tag={null} name="y" />).getAllByTestId('poster-fallback')[1]?.getAttribute('style');
    expect(a).toBe(b);
  });
});

describe('badges (FR-1001 to FR-1003)', () => {
  it.each<[TitleCard['badges'], string[]]>([
    [{ quality: '4K', lang: 'dubbed', isNew: true, needsVlc: false }, ['جديد', '4K', 'مدبلج']],
    [{ quality: '1080p', lang: 'subbed', isNew: false, needsVlc: true }, ['1080p', 'مترجم', 'يعمل في VLC']],
    [{ quality: 'SD', lang: null, isNew: false, needsVlc: false }, []],
    [{ quality: null, lang: null, isNew: false, needsVlc: false }, []],
  ])('%j -> %j', (b, words) => {
    expect(badgeText(b)).toEqual(words);
    const { container } = render(<BadgeChips badges={b} />);
    const shown = container.textContent ?? '';
    for (const w of words.filter((x) => x !== 'يعمل في VLC')) expect(shown).toContain(w);
    expect(container.querySelector('[title="يعمل في VLC"]') !== null).toBe(b.needsVlc);
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true');
  });

  it('SD is not shown (it says nothing worth the space)', () => {
    const { container } = render(<BadgeChips badges={{ quality: 'SD', lang: null, isNew: false, needsVlc: false }} />);
    expect(container.textContent).toBe('');
  });
});

describe('the card', () => {
  it('one link to the title page, labelled with everything it shows', () => {
    inRouter(<TitleCardView title={card({ badges: { quality: '720p', lang: 'subbed', isNew: true, needsVlc: true } })} />);
    const link = screen.getByRole('link');
    expect(link.getAttribute('href')).toBe(`/title/${ID}`);
    expect(link.getAttribute('aria-label')).toBe('عائلة زيزي، 1963 · ★ 7.9، جديد، 720p، مترجم، يعمل في VLC');
    expect(within(link).getByText('عائلة زيزي')).toBeTruthy();
    expect(within(link).getByText('1963 · ★ 7.9')).toBeTruthy();
  });

  it('the line under the name: year and rating, or year and seasons for a series', () => {
    expect(metaText(card())).toBe('1963 · ★ 7.9');
    expect(metaText(card({ rating: null }))).toBe('1963');
    expect(metaText(card({ rating: 0, year: null }))).toBe('');
    expect(metaText(card({ kind: 'series', seasonCount: 3, rating: 8 }))).toBe('1963 · 3 مواسم');
    expect([1, 2, 5, 10, 11, 25].map(seasonsText)).toEqual(['موسم واحد', 'موسمان', '5 مواسم', '10 مواسم', '11 موسماً', '25 موسماً']);
  });

  it('ق-08: a series that began in 2024 with a part of 2026 shows both years; any other title its one year', () => {
    const series = (more: Partial<TitleCard>) => card({ kind: 'series', seasonCount: 2, rating: null, ...more });
    expect(metaText(series({ year: 2024, latestYear: 2026 }))).toBe('2024 – 2026 · موسمان');
    expect(metaText(series({ year: 2024, latestYear: 2026 }), true)).toBe('من 2024 إلى 2026 · موسمان');
    expect(metaText(series({ year: 2024, latestYear: 2024 }))).toBe('2024 · موسمان');
    expect(metaText(series({ year: 2024, latestYear: null }))).toBe('2024 · موسمان');
    expect(metaText(series({ year: 2024 }))).toBe('2024 · موسمان'); // a card kept on the phone before the newest year was sent
    expect(metaText(series({ year: 2024, latestYear: 2023 }))).toBe('2024 · موسمان'); // never backwards
    // no year of its own (Jellyfin knows nothing of it): the year of its folder alone
    expect(metaText(series({ year: null, latestYear: 2026 }))).toBe('2026 · موسمان');
    expect(metaText(series({ year: null, latestYear: null, seasonCount: null }))).toBe('');
    expect(metaText(card({ year: 1963, latestYear: 1963 }))).toBe('1963 · ★ 7.9');

    expect(yearSpan({ year: 2024, latestYear: 2026 })).toEqual({ from: 2024, to: 2026 });
    expect(yearSpan({ year: null, latestYear: 2026 })).toEqual({ from: 2026, to: null });
    expect(yearSpan({ year: null })).toBeNull();
    expect([yearsText({ from: 2024, to: 2026 }), yearsSpoken({ from: 2024, to: 2026 }), yearsText({ from: 2024, to: null }), yearsSpoken({ from: 2024, to: null })]).toEqual([
      '2024 – 2026', 'من 2024 إلى 2026', '2024', '2024',
    ]);
  });

  it('ق-08: on the card the two years stand left to right inside the Arabic line, and are read out as "من … إلى …"', () => {
    inRouter(<TitleCardView title={card({ kind: 'series', name: 'مسلسل', year: 2024, latestYear: 2026, seasonCount: 2, rating: null })} />);
    const link = screen.getByRole('link');
    expect(link.getAttribute('aria-label')).toBe('مسلسل، من 2024 إلى 2026 · موسمان، 720p، يعمل في VLC');
    const years = within(link).getByText('2024 – 2026');
    expect([years.tagName, years.getAttribute('dir')]).toEqual(['SPAN', 'ltr']);
    expect(years.parentElement?.textContent).toBe('2024 – 2026 · موسمان');
    // no hidden direction marks in the text (they are never used in the interface)
    expect(/[\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/.test(link.textContent ?? '')).toBe(false);
  });

  it('ق-08: one year is written as before, with no element of its own', () => {
    inRouter(<TitleCardView title={card({ latestYear: 1963 })} />);
    const line = within(screen.getByRole('link')).getByText('1963 · ★ 7.9');
    expect([line.tagName, line.querySelector('span')]).toEqual(['P', null]);
  });

  it('a series with no year at all still says how many seasons it has', () => {
    inRouter(<TitleCardView title={card({ kind: 'series', year: null, latestYear: null, rating: null, seasonCount: 2 })} />);
    expect(within(screen.getByRole('link')).getByText('موسمان').tagName).toBe('P');
  });

  it('no line under the name when there is nothing to say', () => {
    inRouter(<TitleCardView title={card({ year: null, rating: null })} />);
    expect(screen.getByRole('link').querySelectorAll('p')).toHaveLength(1);
  });
});

describe('the row', () => {
  const items = [card(), card({ id: 'a'.repeat(32), name: 'الرسالة', posterTag: null }), card({ id: 'b'.repeat(32), name: 'بابيشا' })];

  it('a titled list of cards with "عرض الكل" to the section page', () => {
    inRouter(<PosterRow title="الأفلام العربية" items={items} moreTo="/section/3" />);
    const region = screen.getByRole('region', { name: 'الأفلام العربية' });
    expect(within(region).getAllByRole('listitem')).toHaveLength(3);
    expect(within(region).getByRole('link', { name: 'عرض الكل' }).getAttribute('href')).toBe('/section/3');
  });

  it('only the first posters of the first row load at once', () => {
    const many = Array.from({ length: 8 }, (_, i) => card({ id: `${i}`.repeat(32), name: `فيلم ${i}` }));
    const { container } = inRouter(<PosterRow title="r" items={many} moreTo={null} eager />);
    expect([...container.querySelectorAll('img')].map((i) => i.getAttribute('loading'))).toEqual([...Array(4).fill('eager'), ...Array(4).fill('lazy')]);
  });

  it('no link without a section page; nothing at all without items', () => {
    const { container } = inRouter(
      <>
        <PosterRow title="r1" items={items} moreTo={null} />
        <PosterRow title="r2" items={[]} moreTo="/section/1" />
      </>,
    );
    expect(screen.queryByRole('link', { name: 'عرض الكل' })).toBeNull();
    expect(container.querySelectorAll('section')).toHaveLength(1);
  });

  it('two rows with the same name keep separate headings', () => {
    inRouter(
      <>
        <PosterRow title="أفلام" items={items} moreTo={null} />
        <PosterRow title="أفلام" items={items} moreTo={null} />
      </>,
    );
    const ids = screen.getAllByRole('heading', { level: 2 }).map((h) => h.id);
    expect(new Set(ids).size).toBe(2);
  });
});
