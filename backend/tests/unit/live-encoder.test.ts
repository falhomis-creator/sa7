// The live encoder (deploy/live/encoder.mjs, service Sa7Live): what it accepts in its settings file
// and the ffmpeg command it runs for a channel. The encoder itself runs on the server only; its
// decisions are checked here, because deploy.ps1 runs these tests.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

interface Channel {
  name: string;
  enabled: boolean;
  input: string[] | null;
  video: string | null;
  audio: string | null;
  extraArgs: string[];
  width: number;
  height: number;
  videoMinK: number;
  videoMaxK: number;
  videoBufK: number;
  audioK: number;
  preset: string;
  segmentS: number;
  listSize: number;
}
interface Config {
  ffmpeg: string;
  dir: string;
  channels: Channel[];
}
interface Lib {
  DEFAULTS: Record<string, unknown>;
  APPEND_WITHIN_S: number;
  parseConfig(text: string): { config: Config | null; problems: string[] };
  outputs(dir: string, name: string): { playlist: string; segments: string; isSegment(file: string): boolean };
  ffmpegArgs(dir: string, ch: Channel, o?: { append?: boolean }): string[];
  stallAfterS(ch: Channel): number;
  backoffMs(failures: number): number;
  writerOf(commandLine: string | null, dir: string, name: string): 'ours' | 'foreign' | null;
  makeLimiter(perMinute: number, now?: () => number): (line: string) => string[];
}
const lib = (await import(pathToFileURL(path.resolve(import.meta.dirname, '../../../deploy/live/lib/encoder-core.mjs')).href)) as Lib;
const { parseConfig, outputs, ffmpegArgs, stallAfterS, backoffMs, writerOf, makeLimiter } = lib;

const DIR = path.resolve('/media/live');
const V1 = '@device_pnp_\\\\?\\usb#vid_534d&pid_2109&mi_00#6&1a2b3c4d&0&0000#{65e8773d-8f56-11d0-a3b9-00a0c9223196}\\global';
const A1 = '@device_cm_{33D9A762-90C8-11D0-BD43-00A0C911CE86}\\wave_{AAAAAAAA-1111-2222-3333-BBBBBBBBBBBB}';
const base = (more: object = {}, channels: unknown[] = [{ name: 'live1', video: V1, audio: A1 }]) => JSON.stringify({ ffmpeg: path.resolve('/tools/ffmpeg'), dir: DIR, channels, ...more });
const one = (c: object): Channel => {
  const r = parseConfig(base({}, [c]));
  expect(r.problems).toEqual([]);
  return (r.config as Config).channels[0] as Channel;
};
const problems = (text: string) => {
  const r = parseConfig(text);
  expect(r.config).toBeNull();
  return r.problems.join(' | ');
};

describe('the settings file', () => {
  it('a channel from two capture devices gets the values the channels ran with under OSCastPro', () => {
    const r = parseConfig(base());
    expect(r.problems).toEqual([]);
    expect(r.config).toEqual({
      ffmpeg: path.resolve('/tools/ffmpeg'), dir: DIR,
      channels: [{ name: 'live1', enabled: true, input: null, video: V1, audio: A1, extraArgs: [], width: 750, height: 480, videoMinK: 400, videoMaxK: 600, videoBufK: 550, audioK: 128, preset: 'veryfast', segmentS: 10, listSize: 6 }],
    });
  });

  it('defaults for every channel, and a channel\'s own values over them', () => {
    const r = parseConfig(base({ defaults: { segmentS: 5, listSize: 12, videoMaxK: 900 } }, [{ name: 'a', video: 'v', audio: 'a' }, { name: 'b', video: 'v2', audio: 'a2', segmentS: 4, enabled: false }]));
    expect(r.config?.channels.map((c) => [c.name, c.enabled, c.segmentS, c.listSize, c.videoMaxK])).toEqual([['a', true, 5, 12, 900], ['b', false, 4, 12, 900]]);
  });

  it('another kind of source: ffmpeg\'s own input arguments', () => {
    const c = one({ name: 'cam', input: ['-rtsp_transport', 'tcp', '-i', 'rtsp://10.0.0.5/stream'] });
    expect([c.input, c.video, c.audio]).toEqual([['-rtsp_transport', 'tcp', '-i', 'rtsp://10.0.0.5/stream'], null, null]);
  });

  it('the example file as it is copied is refused until the devices are put in, and has nothing else wrong', () => {
    const example = readFileSync(path.resolve(import.meta.dirname, '../../../deploy/live/live-encoders.example.json'), 'utf8');
    // the example's paths are Windows paths; here only its shape is judged
    const here = JSON.stringify({ ...(JSON.parse(example) as object), ffmpeg: path.resolve('/tools/ffmpeg'), dir: DIR });
    const r = parseConfig(here);
    expect(r.config).toBeNull();
    expect(r.problems).toEqual([
      'channel 1 ("live1"): video still holds the example\'s text',
      'channel 1 ("live1"): audio still holds the example\'s text',
      'channel 2 ("live2"): video still holds the example\'s text',
      'channel 2 ("live2"): audio still holds the example\'s text',
    ]);
    expect((JSON.parse(example) as { defaults: object }).defaults).toEqual(lib.DEFAULTS);
  });

  it('a file saved by Notepad with a byte-order mark is read', () => {
    expect(parseConfig(String.fromCharCode(0xfeff) + base()).problems).toEqual([]);
  });

  it('what is wrong is said, all of it, and nothing starts', () => {
    expect(problems('{ not json')).toContain('not valid JSON');
    expect(problems('[]')).toContain('one JSON object');
    expect(problems(JSON.stringify({ channels: [] }))).toMatch(/ffmpeg: .*\| dir: .*\| channels: at least one channel/);
    expect(problems(base({ dir: 'live' }))).toContain('dir: the full path');
    expect(problems(base({ fmpeg: 'x' }))).toContain('unknown setting "fmpeg"');
    expect(problems(base({ defaults: { segments: 4 } }))).toContain('defaults: unknown setting "segments"');
    expect(problems(base({ defaults: { segmentS: 1 } }))).toContain('defaults: segmentS must be a whole number from 2 to 20');
    expect(problems(base({ defaults: { preset: 'placebo' } }))).toContain('preset must be one of');
    const many = problems(base({}, [
      { name: 'live 1', video: 'v', audio: 'a' },
      { name: 'a', video: 'v', audio: 'a' },
      { name: 'A', video: 'v', audio: 'a' },
      { name: 'b', video: 'v' },
      { name: 'c', video: 'v', audio: 'a', input: ['-i', 'x'] },
      { name: 'd' },
      { name: 'e', video: 'USB "Video"', audio: 'a' },
      { name: 'f', video: 'v', audio: 'a', videoMinK: 700, vidoe: 1, enabled: 'yes', listSize: 2.5, extraArgs: 'x' },
      'text',
    ]));
    for (const part of [
      'channel 1 ("live 1"): name of letters, digits',
      'channel 3 ("A"): the name is used twice',
      'channel 4 ("b"): audio is the device\'s name',
      'channel 5 ("c"): either video and audio, or input, not both',
      'channel 6 ("d"): video and audio (capture devices), or input',
      'channel 7 ("e"): video without quotation marks',
      'channel 8 ("f"): unknown setting "vidoe"',
      'channel 8 ("f"): enabled is true or false',
      'channel 8 ("f"): listSize must be a whole number from 3 to 30',
      'channel 8 ("f"): extraArgs is a list of texts',
      'channel 8 ("f"): videoMinK is above videoMaxK',
      'channel 9: an object',
    ]) expect(many).toContain(part);
  });
});

describe('the files of a channel', () => {
  it('its list is <name>.m3u8 and its segments <name>_<number>.ts: names nginx serves', () => {
    const o = outputs(DIR, 'live1');
    expect(o.playlist).toBe(path.join(DIR, 'live1.m3u8'));
    expect(o.segments).toBe(path.join(DIR, 'live1_%d.ts'));
    for (const n of [0, 7, 12345]) expect(`/live/live1_${n}.ts`).toMatch(/^\/live\/[A-Za-z0-9_-]+\.ts$/);
  });

  it('a channel knows its own segments from another channel\'s and from OSCastPro\'s old ones', () => {
    const o = outputs(DIR, 'live1');
    expect(['live1_0.ts', 'live1_28.ts'].every(o.isSegment)).toBe(true);
    for (const f of ['live128.ts', 'live12_3.ts', 'live1_2_3.ts', 'live1_.ts', 'live1_a.ts', 'live1_3.ts.bak', 'live1.m3u8', 'xlive1_3.ts', 'live2_3.ts']) expect(o.isSegment(f), f).toBe(false);
    expect(outputs(DIR, 'live1_2').isSegment('live1_2_3.ts')).toBe(true);
  });
});

describe('the ffmpeg command of a channel', () => {
  const ch = one({ name: 'live1', video: V1, audio: A1 });

  it('one input from the channel\'s own devices, the picture and sound as before, exact segments, its own files', () => {
    expect(ffmpegArgs(DIR, ch)).toEqual([
      '-hide_banner', '-nostats', '-loglevel', 'warning', '-threads', '0', '-strict', '2',
      '-thread_queue_size', '512', '-f', 'dshow', '-rtbufsize', '1500M', '-i', `video=${V1}:audio=${A1}`,
      '-map', '0:v:0', '-map', '0:a:0', '-c:v', 'libx264', '-async', '30', '-c:a', 'aac', '-ar', '48000',
      '-filter:v:0', 'scale=w=750:h=480,setdar=16/9', '-minrate:v:0', '400k', '-maxrate:v:0', '600k', '-bufsize:v:0', '550k', '-b:a:0', '128k',
      '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-force_key_frames', 'expr:gte(t,n_forced*10)',
      '-f', 'hls', '-hls_time', '10', '-hls_list_size', '6', '-hls_init_time', '10', '-hls_segment_type', 'mpegts',
      '-hls_flags', 'delete_segments', '-hls_segment_filename', path.join(DIR, 'live1_%d.ts'), path.join(DIR, 'live1.m3u8'),
    ]);
  });

  it('after a fall the list is carried on, with the break marked', () => {
    const a = ffmpegArgs(DIR, ch, { append: true });
    expect(a[a.indexOf('-hls_flags') + 1]).toBe('delete_segments+append_list+discont_start');
    expect(ffmpegArgs(DIR, ch, { append: false })).toEqual(ffmpegArgs(DIR, ch));
  });

  it('the channel\'s own values, its own input and its extra arguments are used', () => {
    const c = one({ name: 'cam', input: ['-i', 'rtsp://10.0.0.5/s'], width: 1280, height: 720, videoMinK: 1500, videoMaxK: 2500, videoBufK: 3000, audioK: 96, preset: 'faster', segmentS: 4, listSize: 12, extraArgs: ['-g', '96'] });
    const a = ffmpegArgs(DIR, c).join(' ');
    expect(a).toContain('-strict 2 -i rtsp://10.0.0.5/s -map 0:v:0');
    expect(a).not.toContain('dshow');
    expect(a).toContain('scale=w=1280:h=720,setdar=16/9 -minrate:v:0 1500k -maxrate:v:0 2500k -bufsize:v:0 3000k -b:a:0 96k -preset faster');
    expect(a).toContain('-force_key_frames expr:gte(t,n_forced*4) -g 96 -f hls -hls_time 4 -hls_list_size 12 -hls_init_time 4');
    expect(a.endsWith(`${path.join(DIR, 'cam_%d.ts')} ${path.join(DIR, 'cam.m3u8')}`)).toBe(true);
  });
});

describe('falls and hangs', () => {
  it('a channel that keeps falling waits 2, 5, 10, then 30 seconds', () => {
    expect([0, 1, 2, 3, 4, 5, 50].map(backoffMs)).toEqual([2000, 2000, 5000, 10_000, 30_000, 30_000, 30_000]);
  });

  it('hung after four segments without a new one, 45 seconds at least', () => {
    expect(stallAfterS(one({ name: 'a', video: 'v', audio: 'a' }))).toBe(45);
    expect(stallAfterS(one({ name: 'a', video: 'v', audio: 'a', segmentS: 4 }))).toBe(45);
    expect(stallAfterS(one({ name: 'a', video: 'v', audio: 'a', segmentS: 20 }))).toBe(80);
    expect(lib.APPEND_WITHIN_S).toBe(120);
  });

  it('an ffmpeg of this encoder is known by its segment names; another program writing the same list is not ours', () => {
    const ours = `ffmpeg ${ffmpegArgs(DIR, one({ name: 'live1', video: V1, audio: A1 })).join(' ')}`;
    expect(writerOf(ours, DIR, 'live1')).toBe('ours');
    expect(writerOf(ours, DIR, 'live2')).toBeNull();
    expect(writerOf(ours, DIR, 'live')).toBeNull();
    const oscast = `"C:\\x\\ffmpeg2.exe" -f dshow -i video="a":audio="b" -f hls -hls_flags delete_segments "${path.join(DIR, 'live1.m3u8')}"`;
    expect(writerOf(oscast, DIR, 'live1')).toBe('foreign');
    expect(writerOf(oscast, DIR, 'live11')).toBeNull();
    expect(writerOf(null, DIR, 'live1')).toBeNull();
    expect(writerOf('notepad.exe', DIR, 'live1')).toBeNull();
  });

  it('ffmpeg\'s lines in the log: so many a minute, and the rest counted', () => {
    let t = 0;
    const limit = makeLimiter(3, () => t);
    expect(['a', 'b', 'c', 'd', 'e'].map((l) => limit(l))).toEqual([['a'], ['b'], ['c'], [], []]);
    t = 60_000;
    expect(limit('f')).toEqual(['(2 more line(s) left out in that minute)', 'f']);
    t = 120_000;
    expect(limit('g')).toEqual(['g']);
  });
});
