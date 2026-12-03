// T091 — The home-screen app (FR-701): the manifest, the icons, the Apple tags and the iPhone
// start screens. Read from the files themselves: a start screen of the wrong size is ignored by
// the iPhone without a word, and so is a link to a file that is not there.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(import.meta.dirname, '..');
const PUBLIC = path.join(ROOT, 'public');
const html = readFileSync(path.join(ROOT, 'index.html'), 'utf8');
const manifest = JSON.parse(readFileSync(path.join(PUBLIC, 'manifest.webmanifest'), 'utf8')) as {
  name: string; short_name: string; lang: string; dir: string; start_url: string; scope: string; display: string;
  background_color: string; theme_color: string; icons: { src: string; sizes: string; type: string; purpose: string }[];
};

/** Width, height, and whether the picture can have see-through pixels, from a PNG's own header. */
function png(file: string): { w: number; h: number; alpha: boolean } {
  const b = readFileSync(file);
  expect(b.subarray(1, 4).toString('latin1'), file).toBe('PNG');
  const colorType = b[25] as number;
  // colour types 4 and 6 carry alpha; a palette (3) may with a tRNS chunk
  const alpha = colorType === 4 || colorType === 6 || (colorType === 3 && b.includes(Buffer.from('tRNS')));
  return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), alpha };
}
const inPublic = (href: string) => path.join(PUBLIC, href.replace(/^\//, ''));
const attr = (tag: string, name: string) => new RegExp(`${name}="([^"]*)"`).exec(tag)?.[1] ?? null;
const tags = (rel: string) => [...html.matchAll(/<link [^>]*>/g)].map((m) => m[0]).filter((t) => attr(t, 'rel') === rel);
const meta = (name: string) => attr([...html.matchAll(/<meta [^>]*>/g)].map((m) => m[0]).find((t) => attr(t, 'name') === name) ?? '', 'content');

describe('the manifest', () => {
  it('names the portal, opens it full screen from its own address, right to left, in the page\'s colours', () => {
    expect(manifest).toMatchObject({
      name: 'استراحة نت صح', short_name: 'نت صح', lang: 'ar', dir: 'rtl', start_url: '/', scope: '/', display: 'standalone',
      background_color: '#0b0c10', theme_color: '#0b0c10',
    });
    expect(meta('theme-color')).toBe(manifest.theme_color);
  });

  it('every icon is there at the size it claims; one is for shaped (maskable) icons', () => {
    for (const i of manifest.icons) {
      const [w, h] = i.sizes.split('x').map(Number);
      expect(png(inPublic(i.src)), i.src).toMatchObject({ w, h });
      expect(i.type).toBe('image/png');
    }
    expect(manifest.icons.map((i) => [i.sizes, i.purpose])).toEqual([['192x192', 'any'], ['512x512', 'any'], ['512x512', 'maskable']]);
  });

  it('the page links it', () => {
    expect(tags('manifest').map((t) => attr(t, 'href'))).toEqual(['/manifest.webmanifest']);
  });
});

describe('the Apple tags (the iPhone opens the portal full screen from its icon)', () => {
  it('the home-screen icon: 180, with no see-through pixel (iOS would fill them with black)', () => {
    const href = tags('apple-touch-icon').map((t) => attr(t, 'href'));
    expect(href).toEqual(['/icons/apple-touch-icon.png']);
    expect(png(inPublic(href[0] as string))).toEqual({ w: 180, h: 180, alpha: false });
  });

  it('full screen, its name under the icon, the status bar over the page (the top bar keeps room for it)', () => {
    expect(meta('apple-mobile-web-app-capable')).toBe('yes');
    expect(meta('mobile-web-app-capable')).toBe('yes');
    // the name under the icon: short, so the phone does not cut it (decision i2)
    expect(meta('apple-mobile-web-app-title')).toBe('نت صح');
    expect(meta('apple-mobile-web-app-status-bar-style')).toBe('black-translucent');
    expect(meta('viewport')).toContain('viewport-fit=cover');
    expect(readFileSync(path.join(ROOT, 'src/app/TopBar.tsx'), 'utf8')).toContain('pt-safe');
  });

  it('the tab icons are there', () => {
    expect(tags('icon').map((t) => [attr(t, 'href'), attr(t, 'type')])).toEqual([['/icons/icon.svg', 'image/svg+xml'], ['/icons/favicon-32.png', 'image/png']]);
    expect(existsSync(inPublic('/icons/icon.svg'))).toBe(true);
    expect(png(inPublic('/icons/favicon-32.png'))).toMatchObject({ w: 32, h: 32 });
  });
});

describe('the iPhone start screens', () => {
  const links = tags('apple-touch-startup-image').map((t) => {
    const media = attr(t, 'media') ?? '';
    const n = (k: string) => Number(new RegExp(`${k}: (\\d+)`).exec(media)?.[1]);
    return { href: attr(t, 'href') as string, w: n('device-width'), h: n('device-height'), dpr: n('-webkit-device-pixel-ratio'), portrait: media.includes('(orientation: portrait)') };
  });

  it('one for every iPhone screen from the SE (1st) to the 16 Pro Max, each its exact size in pixels', () => {
    expect(links.length).toBe(12);
    for (const l of links) {
      expect(l.portrait, l.href).toBe(true);
      expect(png(inPublic(l.href)), l.href).toMatchObject({ w: l.w * l.dpr, h: l.h * l.dpr });
    }
    const screens = links.map((l) => `${l.w}x${l.h}@${l.dpr}`);
    expect(new Set(screens).size).toBe(screens.length);
    for (const s of ['320x568@2', '375x667@2', '390x844@3', '430x932@3', '440x956@3']) expect(screens).toContain(s);
  });

  it('every start screen drawn is linked (none left behind)', () => {
    const files = readdirSync(path.join(PUBLIC, 'icons')).filter((f) => f.startsWith('splash-'));
    expect(files.sort()).toEqual(links.map((l) => l.href.replace('/icons/', '')).sort());
  });
});
