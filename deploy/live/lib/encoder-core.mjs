// The live encoder (deploy/live/encoder.mjs): what it reads from its settings file and the ffmpeg
// command it runs for a channel. Pure functions, checked in backend/tests/unit/live-encoder.test.ts
// (deploy.ps1 runs those tests).
import path from 'node:path';

/** Picture and sound of a channel; the values the owner's two channels ran with under OSCastPro. */
export const DEFAULTS = Object.freeze({
  width: 750,
  height: 480,
  videoMinK: 400,
  videoMaxK: 600,
  videoBufK: 550,
  audioK: 128,
  preset: 'veryfast',
  segmentS: 10,
  listSize: 6,
});
const RANGES = {
  width: [160, 1920],
  height: [120, 1080],
  videoMinK: [100, 8000],
  videoMaxK: [100, 8000],
  videoBufK: [100, 16000],
  audioK: [32, 320],
  segmentS: [2, 20],
  listSize: [3, 30],
};
const PRESETS = ['ultrafast', 'superfast', 'veryfast', 'faster', 'fast', 'medium'];
/** A channel's name is its playlist's name: what nginx serves and /admin/channels accepts. */
export const NAME = /^[A-Za-z0-9_-]{1,60}$/;
const CHANNEL_KEYS = ['name', 'enabled', 'video', 'audio', 'input', 'extraArgs', ...Object.keys(DEFAULTS)];
const TOP_KEYS = ['ffmpeg', 'dir', 'defaults', 'channels'];

const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '';
const isArgs = (v) => Array.isArray(v) && v.every((a) => typeof a === 'string' && a !== '');

function settings(from, where, problems) {
  const out = {};
  for (const [k, v] of Object.entries(from)) {
    if (!(k in DEFAULTS)) continue;
    if (k === 'preset') {
      if (PRESETS.includes(v)) out.preset = v;
      else problems.push(`${where}: preset must be one of ${PRESETS.join(', ')}`);
    } else if (Number.isInteger(v) && v >= RANGES[k][0] && v <= RANGES[k][1]) out[k] = v;
    else problems.push(`${where}: ${k} must be a whole number from ${RANGES[k][0]} to ${RANGES[k][1]}`);
  }
  return out;
}

/**
 * The settings file as text -> { config, problems }. With any problem there is no config: the
 * encoder does not start on a file it only half understands.
 *   { "ffmpeg": "C:\\...\\ffmpeg.exe", "dir": "C:\\media\\live", "defaults": { ... },
 *     "channels": [ { "name": "live1", "video": "<dshow device>", "audio": "<dshow device>" }, ... ] }
 * A channel is a capture device pair (video + audio), or "input": ffmpeg's own input arguments for
 * any other source. Its playlist is <dir>\<name>.m3u8.
 */
export function parseConfig(text) {
  const problems = [];
  let raw;
  try {
    let t = String(text);
    if (t.charCodeAt(0) === 0xfeff) t = t.slice(1);
    raw = JSON.parse(t);
  } catch (e) {
    return { config: null, problems: [`not valid JSON: ${e.message}`] };
  }
  if (!isObject(raw)) return { config: null, problems: ['the file must be one JSON object'] };
  for (const k of Object.keys(raw)) if (!TOP_KEYS.includes(k)) problems.push(`unknown setting "${k}"`);
  if (!isText(raw.ffmpeg)) problems.push('ffmpeg: the full path of ffmpeg.exe');
  if (!isText(raw.dir) || !path.isAbsolute(raw.dir)) problems.push('dir: the full path of the live folder (the one set on /admin/channels)');
  if (raw.defaults !== undefined && !isObject(raw.defaults)) problems.push('defaults: an object');
  const defaults = { ...DEFAULTS, ...(isObject(raw.defaults) ? settings(raw.defaults, 'defaults', problems) : {}) };
  if (isObject(raw.defaults)) for (const k of Object.keys(raw.defaults)) if (!(k in DEFAULTS)) problems.push(`defaults: unknown setting "${k}"`);

  const channels = [];
  if (!Array.isArray(raw.channels) || raw.channels.length === 0) problems.push('channels: at least one channel');
  else {
    const seen = new Set();
    raw.channels.forEach((c, i) => {
      const where = `channel ${i + 1}${isObject(c) && typeof c.name === 'string' ? ` ("${c.name}")` : ''}`;
      if (!isObject(c)) return problems.push(`${where}: an object`);
      for (const k of Object.keys(c)) if (!CHANNEL_KEYS.includes(k)) problems.push(`${where}: unknown setting "${k}"`);
      if (typeof c.name !== 'string' || !NAME.test(c.name)) problems.push(`${where}: name of letters, digits, "_" and "-" only (it is the playlist's name)`);
      else if (seen.has(c.name.toLowerCase())) problems.push(`${where}: the name is used twice`);
      else seen.add(c.name.toLowerCase());
      if (c.enabled !== undefined && typeof c.enabled !== 'boolean') problems.push(`${where}: enabled is true or false`);
      const device = c.video !== undefined || c.audio !== undefined;
      if (device && c.input !== undefined) problems.push(`${where}: either video and audio, or input, not both`);
      else if (device) {
        for (const k of ['video', 'audio']) {
          if (!isText(c[k])) problems.push(`${where}: ${k} is the device's name as "encoder.mjs --devices" lists it`);
          else if (c[k].includes('"')) problems.push(`${where}: ${k} without quotation marks`);
          else if (/^PUT THE /.test(c[k])) problems.push(`${where}: ${k} still holds the example's text`);
        }
      } else if (!isArgs(c.input) || c.input.length === 0) problems.push(`${where}: video and audio (capture devices), or input (ffmpeg input arguments)`);
      if (c.extraArgs !== undefined && !isArgs(c.extraArgs)) problems.push(`${where}: extraArgs is a list of texts`);
      const s = { ...defaults, ...settings(c, where, problems) };
      if (s.videoMinK > s.videoMaxK) problems.push(`${where}: videoMinK is above videoMaxK`);
      channels.push({
        name: c.name,
        enabled: c.enabled !== false,
        input: device ? null : c.input,
        video: device ? c.video : null,
        audio: device ? c.audio : null,
        extraArgs: c.extraArgs ?? [],
        ...s,
      });
    });
  }
  if (problems.length) return { config: null, problems };
  return { config: { ffmpeg: raw.ffmpeg, dir: raw.dir, channels }, problems };
}

/** The files of a channel: its playlist, the pattern of its segments, and how to tell its segments. */
export function outputs(dir, name) {
  return {
    playlist: path.join(dir, `${name}.m3u8`),
    // "<name>_<number>.ts": two channels can never write the same file, whatever their names
    segments: path.join(dir, `${name}_%d.ts`),
    isSegment: (file) => file.startsWith(`${name}_`) && /^\d+\.ts$/.test(file.slice(name.length + 1)),
  };
}

/**
 * The ffmpeg command of a channel. The capture and encoding options are the ones the two channels
 * ran with under OSCastPro; what differs:
 *   - one process per channel, one input each;
 *   - "-framerate 24" after the input is left out: ffmpeg ignores it there, the picture has always
 *     gone out at the device's own rate;
 *   - a key frame exactly every segmentS seconds, so every segment has that length;
 *   - segments named <name>_<n>.ts;
 *   - append: after a fall the list goes on where it stopped (numbers continue, a discontinuity is
 *     marked), so a phone on the channel carries on by itself instead of meeting a new list.
 */
export function ffmpegArgs(dir, ch, { append = false } = {}) {
  const out = outputs(dir, ch.name);
  const input = ch.input ?? ['-thread_queue_size', '512', '-f', 'dshow', '-rtbufsize', '1500M', '-i', `video=${ch.video}:audio=${ch.audio}`];
  return [
    '-hide_banner', '-nostats', '-loglevel', 'warning',
    '-threads', '0', '-strict', '2',
    ...input,
    '-map', '0:v:0', '-map', '0:a:0',
    '-c:v', 'libx264', '-async', '30',
    '-c:a', 'aac', '-ar', '48000',
    '-filter:v:0', `scale=w=${ch.width}:h=${ch.height},setdar=16/9`,
    '-minrate:v:0', `${ch.videoMinK}k`, '-maxrate:v:0', `${ch.videoMaxK}k`, '-bufsize:v:0', `${ch.videoBufK}k`,
    '-b:a:0', `${ch.audioK}k`,
    '-preset', ch.preset, '-pix_fmt', 'yuv420p',
    '-force_key_frames', `expr:gte(t,n_forced*${ch.segmentS})`,
    ...ch.extraArgs,
    '-f', 'hls', '-hls_time', String(ch.segmentS), '-hls_list_size', String(ch.listSize), '-hls_init_time', String(ch.segmentS),
    '-hls_segment_type', 'mpegts',
    '-hls_flags', append ? 'delete_segments+append_list+discont_start' : 'delete_segments',
    '-hls_segment_filename', out.segments,
    out.playlist,
  ];
}

/** Seconds without a new segment before a running ffmpeg is taken for hung and started again. */
export const stallAfterS = (ch) => Math.max(45, ch.segmentS * 4);
/** A list written this recently is carried on after a fall; an older one is started afresh. */
export const APPEND_WITHIN_S = 120;

/** The wait before starting a channel again, by how many times in a row it fell quickly. */
export function backoffMs(failures) {
  return [2000, 5000, 10_000, 30_000][Math.min(Math.max(failures, 1), 4) - 1];
}

/** Whether a running process is this encoder's own ffmpeg for a channel (left from an earlier run), or someone else's writing the same list. */
export function writerOf(commandLine, dir, name) {
  const cl = String(commandLine ?? '');
  const out = outputs(dir, name);
  if (cl.includes(out.segments)) return 'ours';
  return cl.includes(out.playlist) ? 'foreign' : null;
}

/** At most perMinute lines a minute; what is left out is counted and said once the minute turns. */
export function makeLimiter(perMinute, now = () => Date.now()) {
  let minute = -1;
  let used = 0;
  let dropped = 0;
  return (line) => {
    const m = Math.floor(now() / 60_000);
    const out = [];
    if (m !== minute) {
      if (dropped) out.push(`(${dropped} more line(s) left out in that minute)`);
      minute = m;
      used = 0;
      dropped = 0;
    }
    if (used < perMinute) {
      used++;
      out.push(line);
    } else dropped++;
    return out;
  };
}
