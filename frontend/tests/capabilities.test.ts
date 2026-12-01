// T052 — What the browser can play (contract 2 "Caps", plan R6, FR-101).
import { describe, expect, it } from 'vitest';
import {
  AUDIO_PROBES, CONTAINER_PROBES, HLS_MSE_PROBE, HLS_NATIVE_PROBES, HEVC_MSE_PROBE, VIDEO_PROBES,
  browserCaps, detectCaps, deviceOf, type MediaProbe,
} from '../src/player/capabilities';

const UA = {
  androidChrome: 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  iphoneChrome: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1',
  ipadDesktop: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  macSafari: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
  winChrome: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  winEdge: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  linuxFirefox: 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0',
  tv: 'Mozilla/5.0 (SMART-TV; Linux; Tizen 6.0) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/4.0 TV Safari/537.36',
  oldKai: 'Mozilla/5.0 (Mobile; Nokia_8110_4G; rv:48.0) Gecko/48.0 Firefox/48.0 KAIOS/2.5',
};

/** A browser that says yes ("probably" or "maybe") to exactly these types. */
function probe(o: { play?: string[]; maybe?: string[]; mse?: string[] | null; ua?: string; touch?: number }): MediaProbe {
  const play = new Set(o.play ?? []);
  const maybe = new Set(o.maybe ?? []);
  const mse = o.mse === undefined ? null : o.mse === null ? null : new Set(o.mse);
  return {
    canPlayType: (t) => (play.has(t) ? 'probably' : maybe.has(t) ? 'maybe' : ''),
    mseTypeSupported: mse ? (t) => mse.has(t) : null,
    userAgent: o.ua ?? UA.winChrome,
    maxTouchPoints: o.touch ?? 0,
  };
}
/** The first test type of each name: what a browser that supports that name would answer yes to. */
const first = (table: readonly (readonly [string, readonly string[]])[], ...names: string[]) =>
  names.map((n) => (table.find(([k]) => k === n)?.[1][0] as string));

const ANDROID_CHROME = probe({
  ua: UA.androidChrome,
  touch: 5,
  play: [...first(VIDEO_PROBES, 'h264', 'hevc', 'vp8', 'vp9', 'av1'), ...first(AUDIO_PROBES, 'aac', 'opus', 'vorbis', 'flac')],
  maybe: [...first(CONTAINER_PROBES, 'mp4', 'webm'), ...first(AUDIO_PROBES, 'mp3', 'pcm_s16le')],
  mse: [HLS_MSE_PROBE, HEVC_MSE_PROBE],
});

describe('detectCaps', () => {
  it('an Android phone with Chrome: what canPlayType says, HLS through MSE (hls.js)', () => {
    expect(detectCaps(ANDROID_CHROME)).toEqual({
      containers: ['mp4', 'm4v', 'webm'],
      video: ['h264', 'hevc', 'vp8', 'vp9', 'av1'],
      audio: ['aac', 'mp3', 'opus', 'vorbis', 'flac', 'pcm_s16le'],
      hls: 'mse',
      device: 'android',
    });
  });

  it('an iPhone: Safari plays HLS itself, even where MSE exists (iOS 17.1+)', () => {
    const caps = detectCaps(probe({
      ua: UA.iphone,
      touch: 5,
      play: [...first(VIDEO_PROBES, 'h264', 'hevc'), ...first(AUDIO_PROBES, 'aac', 'ac3', 'eac3', 'alac', 'flac')],
      maybe: [...first(CONTAINER_PROBES, 'mp4', 'mov'), HLS_NATIVE_PROBES[0] as string, ...first(AUDIO_PROBES, 'mp3')],
      mse: [HLS_MSE_PROBE],
    }));
    expect(caps).toEqual({
      containers: ['mp4', 'm4v', 'mov'],
      video: ['h264', 'hevc'],
      audio: ['aac', 'mp3', 'ac3', 'eac3', 'flac', 'alac'],
      hls: 'native',
      device: 'ios',
    });
  });

  it('every iPhone browser is Safari underneath: native HLS for Chrome on iOS too', () => {
    const caps = detectCaps(probe({ ua: UA.iphoneChrome, touch: 5, maybe: [HLS_NATIVE_PROBES[1] as string], mse: [HLS_MSE_PROBE] }));
    expect(caps.hls).toBe('native');
    expect(caps.device).toBe('ios');
  });

  it('Android and computers prefer MSE when a browser also claims HLS of its own', () => {
    const p = probe({ ua: UA.androidChrome, maybe: [HLS_NATIVE_PROBES[0] as string], mse: [HLS_MSE_PROBE] });
    expect(detectCaps(p).hls).toBe('mse');
  });

  it('Safari on a Mac plays HLS itself', () => {
    expect(detectCaps(probe({ ua: UA.macSafari, maybe: [HLS_NATIVE_PROBES[0] as string], mse: [HLS_MSE_PROBE] })).hls).toBe('native');
  });

  it('without MSE, a browser that plays HLS itself still gets route b; with neither, none', () => {
    expect(detectCaps(probe({ ua: UA.tv, maybe: [HLS_NATIVE_PROBES[0] as string] })).hls).toBe('native');
    expect(detectCaps(probe({ ua: UA.oldKai })).hls).toBe('none');
    // MSE that cannot take H.264 with AAC is no use for route b
    expect(detectCaps(probe({ ua: UA.winChrome, mse: [] })).hls).toBe('none');
  });

  it('HEVC is declared only if hls.js could play it too (route b copies the picture)', () => {
    const hevc = first(VIDEO_PROBES, 'h264', 'hevc');
    const noMseHevc = probe({ play: hevc, mse: [HLS_MSE_PROBE] });
    expect(detectCaps(noMseHevc).video).toEqual(['h264']);
    // Safari plays its own HLS, so MSE does not matter there
    const safari = probe({ ua: UA.macSafari, play: hevc, maybe: [HLS_NATIVE_PROBES[0] as string], mse: [HLS_MSE_PROBE] });
    expect(detectCaps(safari).video).toEqual(['h264', 'hevc']);
    // and a browser with no HLS at all never reaches route b: what it plays as a file counts
    expect(detectCaps(probe({ play: hevc })).video).toEqual(['h264', 'hevc']);
  });

  it('any of the test types of a name is enough ("maybe" counts, as in Jellyfin\'s own web player)', () => {
    for (const [table, key] of [[CONTAINER_PROBES, 'containers'], [VIDEO_PROBES, 'video'], [AUDIO_PROBES, 'audio']] as const) {
      for (const [name, types] of table) {
        for (const t of types) {
          const caps = detectCaps(probe({ maybe: [t] }));
          expect(caps[key], `${name} by ${t}`).toContain(name);
        }
      }
    }
  });

  it('a browser that plays nothing declares nothing (everything goes to VLC)', () => {
    expect(detectCaps(probe({}))).toEqual({ containers: [], video: [], audio: [], hls: 'none', device: 'desktop' });
  });

  it('m4v is an MP4 file under another name: it comes with mp4, never alone', () => {
    expect(detectCaps(probe({ maybe: first(CONTAINER_PROBES, 'mp4') })).containers).toEqual(['mp4', 'm4v']);
    expect(detectCaps(probe({ maybe: first(CONTAINER_PROBES, 'webm') })).containers).toEqual(['webm']);
  });

  it('names are the backend\'s: lower case, within its pattern and its limit of 40', () => {
    const all = probe({
      maybe: [...CONTAINER_PROBES, ...VIDEO_PROBES, ...AUDIO_PROBES].flatMap(([, t]) => t),
    });
    const caps = detectCaps(all);
    for (const list of [caps.containers, caps.video, caps.audio]) {
      expect(list.length).toBeLessThanOrEqual(40);
      for (const n of list) expect(n).toMatch(/^[a-z0-9][a-z0-9._-]{0,23}$/);
      expect(new Set(list).size).toBe(list.length);
    }
  });

  it('never declares what no browser decodes (old DivX, RealVideo, DTS...): those are for VLC', () => {
    const names = [...VIDEO_PROBES, ...AUDIO_PROBES, ...CONTAINER_PROBES].map(([n]) => n);
    for (const never of ['mpeg4', 'msmpeg4v3', 'rv40', 'wmv3', 'vc1', 'mpeg2video', 'dts', 'truehd', 'cook', 'wmav2', 'avi', 'rm', 'wmv', 'ts']) {
      expect(names).not.toContain(never);
    }
  });

  it('a browser that throws while answering declares nothing for that type, and the rest still works', () => {
    const p = probe({ play: first(VIDEO_PROBES, 'h264'), mse: [HLS_MSE_PROBE] });
    const caps = detectCaps({
      ...p,
      canPlayType: (t) => {
        if (t.includes('hvc1')) throw new Error('odd browser');
        return p.canPlayType(t);
      },
      mseTypeSupported: () => {
        throw new Error('odd MSE');
      },
    });
    expect(caps.video).toEqual(['h264']);
    expect(caps.hls).toBe('none');
  });
});

describe('deviceOf', () => {
  it.each([
    [UA.androidChrome, 5, 'android'],
    [UA.iphone, 5, 'ios'],
    [UA.iphoneChrome, 5, 'ios'],
    [UA.ipadDesktop, 5, 'ios'], // iPadOS asks for desktop pages: a Mac with a touch screen
    [UA.macSafari, 0, 'desktop'],
    [UA.winChrome, 0, 'desktop'],
    [UA.winEdge, 10, 'desktop'], // a Windows laptop with a touch screen is still a computer
    [UA.linuxFirefox, 0, 'desktop'],
    [UA.tv, 0, 'other'],
    [UA.oldKai, 0, 'other'],
    ['', 0, 'other'],
  ])('%s -> %s', (ua, touch, device) => {
    expect(deviceOf(ua as string, touch as number)).toBe(device);
  });
});

describe('browserCaps', () => {
  it('reads the real page once and keeps the answer', () => {
    const a = browserCaps();
    const b = browserCaps();
    expect(b).toBe(a);
    // jsdom plays nothing
    expect(a).toEqual({ containers: [], video: [], audio: [], hls: 'none', device: expect.any(String) });
  });
});
