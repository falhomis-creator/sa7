#!/usr/bin/env python3
"""T091 - The portal's icons and iPhone start screens, drawn from one design (FR-701).

    python3 frontend/scripts/make-icons.py

Writes frontend/public/icons/: icon.svg (the browser tab), icon-192.png and icon-512.png
(manifest), icon-maskable-512.png (Android's shaped icons: the drawing inside the safe circle),
apple-touch-icon.png (180, no transparency: iOS rounds the corners itself), favicon-32.png,
and splash-<w>x<h>.png for the iPhones (start screen of the home-screen app).
Needs rsvg-convert, and IBM Plex Sans Arabic installed as a system font for the name on the
start screens (the woff2 in public/fonts converted with fontTools). The PNGs are committed;
the server does not run this.
"""
import os
import subprocess
import sys
import tempfile

BG = '#0b0c10'
BG2 = '#15171e'
ACCENT = '#f2a516'
INK = '#f4f4f6'
NAME = 'استراحة نت صح'
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'public', 'icons')

# The mark, in a 512 box: an amber disc with a dark play triangle, and two signal arcs above it
# (the network the portal lives on). Original drawing.
MARK = f'''
  <circle cx="256" cy="296" r="132" fill="{ACCENT}"/>
  <path d="M226 236 L226 356 L326 296 Z" fill="{BG}" stroke="{BG}" stroke-width="14" stroke-linejoin="round"/>
  <path d="M146 166 A156 156 0 0 1 366 166" fill="none" stroke="{ACCENT}" stroke-width="26" stroke-linecap="round"/>
  <path d="M100 118 A220 220 0 0 1 412 118" fill="none" stroke="{ACCENT}" stroke-width="26" stroke-linecap="round" opacity="0.55"/>
'''
# the mark runs from y 40 to 428: moved down this much it sits in the middle of the square
CENTRE_Y = 22


def square(scale=1.0, rounded=False):
    """The icon on its dark square; scale shrinks the mark about the centre (maskable)."""
    r = 96 if rounded else 0
    t = (1 - scale) * 256
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">
  <rect width="512" height="512" rx="{r}" fill="{BG2}"/>
  <g transform="translate({t} {t}) scale({scale})"><g transform="translate(0 {CENTRE_Y})">{MARK}</g></g>
</svg>
'''


def splash(w, h):
    """An iPhone start screen: the mark, and the name under it, on the page's colour."""
    size = min(w, h) * 0.36
    x = (w - size) / 2
    y = h * 0.40 - size / 2
    font = round(w * 0.072)
    return f'''<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {w} {h}" width="{w}" height="{h}">
  <rect width="{w}" height="{h}" fill="{BG}"/>
  <g transform="translate({x:.1f} {y:.1f}) scale({size / 512:.4f})">{MARK}</g>
  <text x="{w / 2:.1f}" y="{y + size + font * 1.9:.1f}" fill="{INK}" font-family="IBM Plex Sans Arabic" font-weight="700" font-size="{font}" text-anchor="middle" direction="rtl">{NAME}</text>
</svg>
'''


# iPhones in portrait: CSS width, height, pixel ratio. From the iPhone SE (1st) to the 16 Pro Max.
IPHONES = [
    (320, 568, 2), (375, 667, 2), (414, 736, 3), (375, 812, 3), (414, 896, 2), (414, 896, 3),
    (390, 844, 3), (428, 926, 3), (393, 852, 3), (430, 932, 3), (402, 874, 3), (440, 956, 3),
]


def render(svg, png, size=None):
    with tempfile.NamedTemporaryFile('w', suffix='.svg', delete=False, encoding='utf-8') as f:
        f.write(svg)
    args = ['rsvg-convert', f.name, '-o', png]
    if size:
        args[1:1] = ['-w', str(size), '-h', str(size)]
    subprocess.run(args, check=True)
    os.unlink(f.name)
    # flat colours: a palette keeps the files small, without dithering speckles
    subprocess.run(['convert', png, '-strip', '+dither', '-colors', '255', f'PNG8:{png}'], check=True)


def main():
    os.makedirs(OUT, exist_ok=True)
    with open(os.path.join(OUT, 'icon.svg'), 'w', encoding='utf-8') as f:
        f.write(square(rounded=True))
    render(square(), os.path.join(OUT, 'icon-512.png'), 512)
    render(square(), os.path.join(OUT, 'icon-192.png'), 192)
    render(square(scale=0.72), os.path.join(OUT, 'icon-maskable-512.png'), 512)
    render(square(), os.path.join(OUT, 'apple-touch-icon.png'), 180)
    render(square(rounded=True), os.path.join(OUT, 'favicon-32.png'), 32)
    for cw, ch, dpr in IPHONES:
        render(splash(cw * dpr, ch * dpr), os.path.join(OUT, f'splash-{cw * dpr}x{ch * dpr}.png'))
    print('\n'.join(sorted(os.listdir(OUT))))


if __name__ == '__main__':
    sys.exit(main())
