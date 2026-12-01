// T055 — The VLC page /get-vlc (FR-104, FR-1502; spec US1 scenarios 3 and 4).
import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes } from '../src/app/router';
import { makeQueryClient } from '../src/lib/queryClient';
import type { Caps, VlcAnswer } from '../src/lib/types';
import { recommendedAbi } from '../src/pages/GetVlc';

let caps: Caps;
vi.mock('../src/player/capabilities', () => ({ browserCaps: () => caps }));
const ANDROID: Caps = { containers: ['mp4'], video: ['h264'], audio: ['aac'], hls: 'mse', device: 'android' };

const ARM64 = { abi: 'arm64-v8a' as const, version: '3.7.1', sizeBytes: 47_400_000, url: '/apps/VLC-Android-3.7.1-arm64-v8a.apk' };
const V7A = { abi: 'armeabi-v7a' as const, version: '3.7.1', sizeBytes: 45_100_000, url: '/apps/VLC-Android-3.7.1-armeabi-v7a.apk' };
const BOTH: VlcAnswer = { available: true, version: '3.7.1', sizeBytes: ARM64.sizeBytes, url: ARM64.url, files: [ARM64, V7A] };
const NONE: VlcAnswer = { available: false, version: null, sizeBytes: null, url: null, files: [] };

function serve(answer: VlcAnswer) {
  // Only /api/vlc: the player behind "back to the title" gets a plain 404, not the VLC answer as its play answer.
  const f = vi.fn(async (input: RequestInfo | URL) =>
    String(input).includes('/api/vlc')
      ? new Response(JSON.stringify(answer), { headers: { 'X-Sa7-Build': 'dev' } })
      : new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'غير موجود' } }), { status: 404, headers: { 'X-Sa7-Build': 'dev' } }),
  );
  vi.stubGlobal('fetch', f);
  return f;
}
function open(entries = ['/get-vlc']) {
  const router = createMemoryRouter(routes, { initialEntries: entries, initialIndex: entries.length - 1 });
  render(
    <QueryClientProvider client={makeQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}
const setPlatform = (p: string) => Object.defineProperty(navigator, 'platform', { configurable: true, get: () => p });

beforeEach(() => {
  caps = ANDROID;
  setPlatform('Linux armv81'); // what Chrome on Android says today, whatever the phone
});
afterEach(() => {
  vi.unstubAllGlobals();
  delete (navigator as { userAgentData?: unknown }).userAgentData;
});

describe('recommendedAbi', () => {
  it.each([
    [{ platform: 'Linux aarch64', bitness: null }, 'arm64-v8a'],
    [{ platform: 'Linux armv7l', bitness: null }, 'armeabi-v7a'],
    // a 32-bit browser on a 64-bit processor: the 32-bit app installs on that phone
    [{ platform: 'Linux armv8l', bitness: null }, 'armeabi-v7a'],
    // Chrome's frozen value says nothing: most phones are 64-bit
    [{ platform: 'Linux armv81', bitness: null }, 'arm64-v8a'],
    [{ platform: '', bitness: null }, 'arm64-v8a'],
    [{ platform: 'Linux armv81', bitness: '32' }, 'armeabi-v7a'],
    [{ platform: 'Linux armv7l', bitness: '64' }, 'arm64-v8a'],
  ] as const)('%o -> %s', (hints, abi) => {
    expect(recommendedAbi(hints)).toBe(abi);
  });
});

describe('the VLC page on Android (scenario 3)', () => {
  it('downloads from the server itself, no internet: the file for most phones first, with its size and version', async () => {
    const f = serve(BOTH);
    open();
    const main = await screen.findByRole('link', { name: /حمّل VLC/ });
    expect(main.getAttribute('href')).toBe(ARM64.url);
    expect(main.hasAttribute('download')).toBe(true);
    expect(main.textContent).toContain('47 ميغابايت');
    expect(screen.getByText(/النسخة 3\.7\.1/)).toBeTruthy();
    expect(f).toHaveBeenCalledWith('/api/vlc', expect.objectContaining({ method: 'GET' }));
    const older = screen.getByRole('link', { name: /نسخة الجوالات القديمة/ });
    expect(older.getAttribute('href')).toBe(V7A.url);
    expect(screen.getByText(/غير متوافق|لم يُثبَّت/)).toBeTruthy();
  });

  it('a phone whose browser says 32-bit gets the 32-bit file first', async () => {
    setPlatform('Linux armv7l');
    serve(BOTH);
    open();
    expect((await screen.findByRole('link', { name: /حمّل VLC/ })).getAttribute('href')).toBe(V7A.url);
    expect(screen.getByRole('link', { name: /نسخة الجوالات الحديثة/ }).getAttribute('href')).toBe(ARM64.url);
  });

  it('Chrome\'s own answer about the phone, when it gives one, decides', async () => {
    Object.defineProperty(navigator, 'userAgentData', {
      configurable: true,
      value: { getHighEntropyValues: async () => ({ bitness: '32' }) },
    });
    serve(BOTH);
    open();
    await waitFor(async () => expect((await screen.findByRole('link', { name: /حمّل VLC/ })).getAttribute('href')).toBe(V7A.url));
  });

  it('shows the installation step by step, each with its picture', async () => {
    serve(BOTH);
    open();
    const steps = within(await screen.findByRole('list', { name: 'خطوات التثبيت' })).getAllByRole('listitem');
    expect(steps).toHaveLength(5);
    expect(steps.map((s) => s.querySelector('h3')?.textContent)).toEqual(['حمّل الملف', 'افتح الملف', 'اسمح بالتثبيت', 'ثبّت', 'ارجع وشغّل']);
    for (const s of steps) expect(s.querySelector('[role="img"]')).toBeTruthy();
    expect(screen.getByText(/التثبيت على أي حال/)).toBeTruthy(); // Play Protect
  });

  it('only one file on the server: one button, no second choice', async () => {
    serve({ ...BOTH, files: [ARM64] });
    open();
    await screen.findByRole('link', { name: /حمّل VLC/ });
    expect(screen.queryByRole('link', { name: /نسخة الجوالات/ })).toBeNull();
  });

  it('nothing on the server yet: says so, and offers Google Play for those with internet', async () => {
    serve(NONE);
    open();
    expect(await screen.findByText(/ملف VLC غير موجود على السيرفر/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Google Play/ }).getAttribute('href')).toBe('https://play.google.com/store/apps/details?id=org.videolan.vlc');
    expect(screen.queryByRole('link', { name: /حمّل VLC/ })).toBeNull();
  });

  it('a failed answer still leaves Google Play, and a retry', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { code: 'BAD_REQUEST', message: 'طلب غير صالح.', details: null } }), { status: 400 })));
    open();
    expect(await screen.findByText('طلب غير صالح.')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Google Play/ })).toBeTruthy();
  });
});

describe('other devices', () => {
  it('iPhone (scenario 4): the App Store, never an Android file', async () => {
    caps = { ...ANDROID, device: 'ios', hls: 'native' };
    serve(BOTH);
    open();
    expect((await screen.findByRole('link', { name: /App Store/ })).getAttribute('href')).toBe('https://apps.apple.com/app/vlc-media-player/id650377962');
    expect(screen.queryByRole('link', { name: /حمّل VLC/ })).toBeNull();
  });

  it('a computer: videolan.org, and how links reach VLC there', async () => {
    caps = { ...ANDROID, device: 'desktop' };
    serve(BOTH);
    open();
    expect((await screen.findByRole('link', { name: /videolan\.org/ })).getAttribute('href')).toBe('https://www.videolan.org/vlc/');
    expect(screen.getByText(/انسخ الرابط/)).toBeTruthy();
  });

  it('another device can be chosen (installing for a phone from a computer)', async () => {
    caps = { ...ANDROID, device: 'desktop' };
    serve(BOTH);
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'أندرويد' }));
    expect(screen.getByRole('button', { name: 'أندرويد' }).getAttribute('aria-pressed')).toBe('true');
    expect(await screen.findByRole('link', { name: /حمّل VLC/ })).toBeTruthy();
  });
});

describe('getting back', () => {
  it('sent here by the player (VLC missing): back to the title to play it again', async () => {
    serve(BOTH);
    const router = open(['/title/x', '/watch/abc', '/get-vlc']);
    fireEvent.click(await screen.findByRole('button', { name: /ارجع إلى العمل/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/watch/abc'));
  });

  it('sent by Chrome when VLC is missing (a fresh page, ?item=): straight back to playing that item', async () => {
    serve(BOTH);
    open([`/get-vlc?item=${'c'.repeat(32)}`]);
    expect((await screen.findByRole('link', { name: /شغّل العمل الآن/ })).getAttribute('href')).toBe(`/watch/${'c'.repeat(32)}`);
    expect(screen.queryByRole('link', { name: 'إلى الرئيسية' })).toBeNull();
  });

  it('an ?item= that is not an id is ignored', async () => {
    serve(BOTH);
    open(['/get-vlc?item=../admin']);
    expect(await screen.findByRole('link', { name: 'إلى الرئيسية' })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /شغّل العمل الآن/ })).toBeNull();
  });

  it('opened directly: the way to the home page instead', async () => {
    serve(BOTH);
    open(['/get-vlc']);
    expect((await screen.findByRole('link', { name: 'إلى الرئيسية' })).getAttribute('href')).toBe('/');
    expect(screen.queryByRole('button', { name: /ارجع إلى العمل/ })).toBeNull();
  });

  it('the "More" page leads here', async () => {
    serve(BOTH);
    const router = open(['/more']);
    await act(async () => fireEvent.click(screen.getByRole('link', { name: /تحميل VLC/ })));
    expect(router.state.location.pathname).toBe('/get-vlc');
  });
});
