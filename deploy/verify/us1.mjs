// T058 — User story 1 on the server, before the phones (run by verify-us1.ps1).
//   node deploy\verify\us1.mjs [--port 8088] [--long]
//
// Everything goes through nginx from the server's own LAN address, so the backend sees a phone
// (permissions are tied to that address, as on a real phone). It reads and plays; it changes
// nothing, and ends every route b session it opens.
//
//   1. Ready for the phones (quickstart.md, Phase 3 steps): an active section; Jellyfin's
//      temporary folder for route b; the two VLC files for Android in data\apps and served at /apps/.
//   2. Browsing and search: home page; an Arabic search and the same search written differently
//      (tatweel, hamza) give the same titles, in under half a second (SC-010).
//   3. The independent test of the story (spec.md, US1): the library's own files of each kind,
//      asked for as an Android phone and as an iPhone would (the capabilities T052 reports there),
//      the route compared with the decision table (contract 3.9), and then actually fetched:
//      route a the file; route b the list and the first segment from the real Jellyfin (then the
//      session is ended and checked gone); route c the link for VLC, with VLC's user agent.
//   4. --long (about 2 minutes more): route b goes on after a pause of more than 90 seconds
//      (contract 5.5), a check left for the real server.
//   5. The phone sheet: links to the chosen titles, what each phone should do with them
//      (logs\verify\us1-phones.txt, for checklist-us1.md).
//
// Results also in C:\Sa7Portal\logs\verify\us1.txt and .json.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { JF_URL, ROOT, fail, finish, heading, info, jfFetch, pass, readEnv, sleep, timedGet, warn } from './lib/common.mjs';

const arg = (name, def) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : def;
};
const LONG = process.argv.includes('--long');
const env = readEnv();
const port = Number(arg('port', env.SA7_PUBLIC_PORT || 8088));
const OUT = path.join(ROOT, 'logs', 'verify');
const DB = path.join(ROOT, 'data', 'sa7.db');
const VLC_UA = 'VLC/3.0.21 LibVLC/3.0.21';

/** What T052 reports on the two phones (frontend/tests/capabilities.test.ts). */
const PHONES = {
  android: { containers: ['mp4', 'm4v', 'webm'], video: ['h264', 'vp8', 'vp9'], audio: ['aac', 'mp3', 'opus', 'vorbis', 'flac'], hls: 'mse', device: 'android' },
  iphone: { containers: ['mp4', 'm4v', 'mov'], video: ['h264', 'hevc'], audio: ['aac', 'mp3', 'ac3', 'eac3', 'flac', 'alac'], hls: 'native', device: 'ios' },
};

function lanAddress() {
  const all = Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);
  return all.find((a) => a.startsWith('192.168.76.')) ?? all[0] ?? null;
}
const lan = lanAddress();
const base = `http://${lan ?? '127.0.0.1'}:${port}`;
const sec = (ms) => `${(ms / 1000).toFixed(2)} s`;

async function req(url, { method = 'GET', body, headers = {}, timeoutMs = 20000 } = {}) {
  const t0 = performance.now();
  const res = await fetch(url, {
    method,
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: res.status, headers: res.headers, text, json, ms: performance.now() - t0 };
}
const abs = (u) => (u.startsWith('http') ? u : `${base}${u}`);
const play = (itemId, caps, more = {}) =>
  req(`${base}/api/play/${itemId}`, { method: 'POST', body: { sourceId: null, caps, prefer: 'auto', audioIndex: null, subtitleIndex: null, startS: 0, ...more }, timeoutMs: 60000 });
/** The phone's own limit for POST /api/play (frontend/src/player/play.ts). */
const PHONE_WAIT_MS = 20000;

/** Runs one step; a failure says which step, and after how long (a timeout alone says nothing). */
async function at(label, fn) {
  const t0 = performance.now();
  try {
    return await fn();
  } catch (e) {
    const why = e.name === 'TimeoutError' ? 'no answer' : e.cause?.code || e.message;
    throw new Error(`${label}: ${why} after ${sec(performance.now() - t0)}`, { cause: e });
  }
}
const stop = (playId) => fetch(`${base}/api/play/stop`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: JSON.stringify({ playId }) }).catch(() => undefined);

// ---------------------------------------------------------------- 1. ready for the phones

async function ready() {
  heading('Ready for the phones (quickstart.md, Phase 3)');
  const s = await req(`${base}/api/sections`);
  const active = s.json?.sections ?? [];
  if (s.status === 200 && active.length) pass('Active sections', `${active.length}: ${active.map((x) => x.name).slice(0, 8).join(', ')}`);
  else fail('Active sections', `HTTP ${s.status}, none active: run step 1 (dist\\cli\\section.js --activate)`);

  const key = env.JELLYFIN_ADMIN_API_KEY;
  if (!key) warn('Jellyfin temporary folder for route b', 'JELLYFIN_ADMIN_API_KEY not in .env; not checked');
  else {
    const want = env.SA7_TRANSCODE_DIR || 'F:\\Sa7Temp\\transcodes';
    const r = await jfFetch('/System/Configuration/encoding', { token: key }).catch((e) => ({ ok: false, status: 0, json: async () => null, message: e.message }));
    const have = r.ok ? (await r.json())?.TranscodingTempPath : null;
    if (r.ok && String(have).toLowerCase() === want.toLowerCase()) pass('Jellyfin temporary folder for route b', have);
    else fail('Jellyfin temporary folder for route b', `${have ?? `HTTP ${r.status} from ${JF_URL}`}, expected ${want}: run step 2 (deploy\\verify\\jf-configure.mjs)`);
  }

  const v = await req(`${base}/api/vlc`);
  const files = v.json?.files ?? [];
  const abis = files.map((f) => f.abi);
  if (v.status === 200 && abis.includes('arm64-v8a') && abis.includes('armeabi-v7a')) pass('VLC for Android on the server', `${v.json.version}: ${abis.join(' + ')}`);
  else if (v.status === 200 && files.length) warn('VLC for Android on the server', `only ${abis.join(', ')}: add the other file (step 3) for older or newer phones`);
  else fail('VLC for Android on the server', `none in ${path.join(ROOT, 'data', 'apps')}: step 3 (the two files from videolan.org)`);
  for (const f of files) {
    const h = await fetch(abs(f.url), { method: 'HEAD', signal: AbortSignal.timeout(10000) });
    const type = h.headers.get('content-type');
    if (h.status === 200 && type === 'application/vnd.android.package-archive' && Number(h.headers.get('content-length')) === f.sizeBytes)
      pass(`  ${f.abi} served at ${decodeURIComponent(f.url)}`, `${(f.sizeBytes / 1e6).toFixed(0)} MB, ${type}`);
    else fail(`  ${f.abi} served at ${decodeURIComponent(f.url)}`, `HTTP ${h.status}, ${type}, ${h.headers.get('content-length')} bytes`);
  }
  const page = await req(`${base}/get-vlc?item=${'0'.repeat(32)}`);
  if (page.status === 200 && /<div id="root">/.test(page.text)) pass('The VLC page /get-vlc', 'served (the app draws it)');
  else fail('The VLC page /get-vlc', `HTTP ${page.status}`);
}

// ---------------------------------------------------------------- 2. browsing and search

/** The same words written another way, as subscribers do: tatweel in the middle, hamza dropped or added. */
function writtenDifferently(word) {
  const chars = [...word];
  const mid = Math.max(1, Math.floor(chars.length / 2));
  // tatweel in the middle, every hamza on alif dropped, taa marbuta and alif maqsura as people type them
  return [...chars.slice(0, mid), 'ـــ', ...chars.slice(mid)].join('').replace(/[أإآ]/g, 'ا').replace(/ة/g, 'ه').replace(/ى/g, 'ي');
}

async function browsing() {
  heading('Browsing and search (as a phone)');
  const h = await req(`${base}/api/home`);
  if (h.status === 200) pass('Home page data', `${h.json?.rows?.length ?? 0} rows in ${sec(h.ms)}`);
  else fail('Home page data', `HTTP ${h.status}`);

  const name = (h.json?.rows ?? []).flatMap((r) => r.items ?? []).map((t) => t.name).find((n) => /[\u0621-\u064A]{4,}/.test(n));
  const word = name?.match(/[\u0621-\u064A]{4,}/)?.[0];
  if (!word) return info('Arabic search', 'no Arabic title on the home page to search for');
  const other = writtenDifferently(word);
  const a = await req(`${base}/api/search?q=${encodeURIComponent(word)}`);
  const b = await req(`${base}/api/search?q=${encodeURIComponent(other)}`);
  const ids = (r) => (r.json?.items ?? []).map((t) => t.id).join(',');
  if (a.status === 200 && b.status === 200 && a.json.total > 0 && ids(a) === ids(b)) pass(`Search "${word}" and "${other}"`, `the same ${a.json.total} result(s)`);
  else fail(`Search "${word}" and "${other}"`, `${a.json?.total ?? a.status} vs ${b.json?.total ?? b.status} result(s), or not the same`);
  const slow = Math.max(a.ms, b.ms);
  if (slow < 500) pass('Search time (SC-010: under half a second)', `${sec(slow)} at the slowest`);
  else warn('Search time (SC-010: under half a second)', `${sec(slow)}`);
}

// ---------------------------------------------------------------- 3. the independent test

const KINDS = [
  { key: 'mp4', label: 'MP4 / H.264 / AAC', ar: 'MP4 عادي', where: "f.container IN ('mp4','m4v') AND f.video_codec IN ('h264','avc') AND IFNULL(f.bit_depth, 8) <= 8", audio: ['aac', 'mp3'], expect: { android: 'a', iphone: 'a' } },
  { key: 'mkv', label: 'MKV / H.264 / DTS or AC-3', ar: 'MKV بصوت DTS أو AC-3', where: "f.container = 'mkv' AND f.video_codec IN ('h264','avc') AND IFNULL(f.bit_depth, 8) <= 8", audio: ['dts', 'dca', 'ac3', 'eac3', 'truehd'], expect: { android: 'b', iphone: 'b' } },
  { key: 'avi', label: 'AVI (Xvid, DivX)', ar: 'AVI قديم', where: "f.container = 'avi' AND f.video_codec NOT IN ('h264','avc','hevc','h265')", expect: { android: 'c', iphone: 'c' } },
  { key: 'rm', label: 'RMVB (RealVideo)', ar: 'RMVB', where: "f.container IN ('rm','rmvb')", expect: { android: 'c', iphone: 'c' } },
  { key: 'hevc', label: 'MKV / HEVC', ar: 'HEVC (للآيفون)', where: "f.container = 'mkv' AND f.video_codec IN ('hevc','h265')", expect: { android: 'c', iphone: 'b' } },
  { key: 'subs', label: 'text subtitles (Arabic first)', ar: 'بترجمة نصية', where: "f.subtitle_tracks LIKE '%\"text\":true%'", order: "CASE WHEN f.subtitle_tracks LIKE '%\"ara\"%' THEN 0 ELSE 1 END,", expect: null },
  { key: 'audio', label: 'a song (audio section)', ar: 'شيلة', where: "s.kind = 'audio'", audio: ['mp3', 'aac'], expect: { android: 'a', iphone: 'a' } },
  // contract 4.1, FR-109: a sound no phone plays is converted to MP3 by Jellyfin, still route a
  { key: 'tomp3', label: 'a song no phone plays (WMA, AMR...)', ar: 'شيلة بصيغة لا يشغّلها الجوال', where: "s.kind = 'audio'", audio: ['wmav1', 'wmav2', 'wmapro', 'amr_nb', 'amr_wb', 'ra', 'cook', 'mp2', 'ape', 'wavpack', 'dts'], expect: { android: 'a', iphone: 'a' }, mp3: true },
];

// T058c: an episode the portal split out of a merged Jellyfin item (a "version" there). It is played
// through that item with its own mediaSourceId: the same routes must work for it.
const SPLIT = 'f.episode_id IS NOT NULL AND f.jf_source_id <> f.jf_item_id';
const SPLIT_KINDS = KINDS.filter((k) => ['mp4', 'mkv', 'avi'].includes(k.key)).map((k) => ({
  ...k,
  key: `split-${k.key}`,
  label: `episode split from a merged item (T058c): ${k.label}`,
  where: `(${k.where}) AND ${SPLIT}`,
  phoneSheet: false,
}));

function candidates(db, kind) {
  const rows = db
    .prepare(
      `SELECT f.id AS fileId, COALESCE(e.jf_id, t.jf_id) AS item, t.jf_id AS title, t.name AS name, f.audio_tracks AS audio
       FROM media_files f JOIN titles t ON t.id = f.title_id JOIN sections s ON s.id = t.section_id LEFT JOIN episodes e ON e.id = f.episode_id
       WHERE s.status = 'active' AND f.streams_known = 1 AND f.version_index = 0 AND ${kind.where}
       ORDER BY ${kind.order ?? ''} f.id LIMIT 200`,
    )
    .all();
  if (!kind.audio) return rows;
  return rows.filter((r) => {
    let tracks = [];
    try {
      tracks = JSON.parse(r.audio);
    } catch {
      return false;
    }
    const def = tracks.find((x) => x.default) ?? tracks[0];
    return def && kind.audio.includes(String(def.codec).toLowerCase());
  });
}

const sheet = [];

async function independentTest() {
  heading('The independent test (spec.md US1), file by file');
  if (!fs.existsSync(DB)) return fail('The catalogue', `${DB} not found`);
  const db = new DatabaseSync(DB, { readOnly: true });
  try {
    for (const kind of [...KINDS, ...SPLIT_KINDS]) {
      let chosen = null;
      for (const c of candidates(db, kind).slice(0, 20)) {
        const t = await req(`${base}/api/titles/${c.title}`);
        if (t.status === 200) {
          chosen = c;
          break;
        }
      }
      if (!chosen) {
        warn(kind.label, 'none in the active sections: that phone check is skipped');
        continue;
      }
      info(kind.label, `"${chosen.name}" (item ${chosen.item})`);
      if (kind.phoneSheet !== false) sheet.push({ kind, chosen });
      if (kind.key === 'subs') await subtitles(chosen).catch((e) => fail('  text subtitles', e.message));
      else for (const [phone, caps] of Object.entries(PHONES)) await onePhone(kind, chosen, phone, caps);
    }
  } finally {
    db.close();
  }
}

async function onePhone(kind, c, phone, caps) {
  const name = `  ${phone}: ${kind.label}`;
  let p = null;
  try {
    const r = await at('POST /api/play', () => play(c.item, caps));
    if (r.status !== 200) return fail(name, `POST /api/play: HTTP ${r.status} ${r.json?.error?.code ?? ''} ${r.json?.error?.message ?? ''}`);
    p = r.json;
    if (r.ms > PHONE_WAIT_MS) fail(`${name} (answer time)`, `POST /api/play took ${sec(r.ms)}: the phone gives up after ${PHONE_WAIT_MS / 1000} s`);
    else if (r.ms > 8000) warn(`${name} (answer time)`, `POST /api/play took ${sec(r.ms)}: a long wait on the phone`);
    const want = kind.expect?.[phone];
    const got = `${p.route} (${p.reasons.join(', ')})`;
    if (want && p.route !== want) {
      if (p.route === 'c' && p.reasons.some((x) => x === 'remux_cap' || x === 'remux_disabled')) warn(name, `route ${got}: route b is full or off right now, expected ${want}`);
      else fail(name, `route ${got}, expected ${want}`);
    }
    if (p.route === 'a') await routeA(name, p, { mp3: kind.mp3 === true });
    else if (p.route === 'b') await routeB(name, p, { fmp4: kind.key === 'hevc' });
    else await routeC(name, p);
  } catch (e) {
    // One file failing must not hide the others: say where it stopped, then go on.
    fail(name, p ? `route ${p.route} (${p.reasons.join(', ')}): ${e.message}` : e.message);
    if (!p || p.route === 'b' || kind.mp3) await jellyfinClues(name);
  } finally {
    if (p?.route === 'b') await stop(p.playId);
  }
}

// ---------------------------------------------------------------- clues when Jellyfin is slow or fails

const STARTED = Date.now();
const shownErrors = new Set();
const redact = (t) => t.replace(/(api_key|ApiKey|Token)(=|=")[^&\s"]+/gi, '$1$2***');

/**
 * After a failure that went through Jellyfin: the end of its newest FFmpeg log and its recent
 * errors, read through its API (read only), so the report itself says why. Full copies in logs\verify.
 */
async function jellyfinClues(name) {
  const key = env.JELLYFIN_ADMIN_API_KEY;
  if (!key) return info(`${name} (Jellyfin logs)`, 'JELLYFIN_ADMIN_API_KEY not in .env: open Jellyfin > Dashboard > Logs yourself');
  try {
    const list = await jfFetch('/System/Logs', { token: key, timeoutMs: 10000 }).then((r) => r.json());
    const newest = (re) => list.filter((l) => re.test(l.Name)).sort((x, y) => String(y.DateModified).localeCompare(String(x.DateModified)))[0];
    const read = async (l) => redact(await jfFetch(`/System/Logs/Log?name=${encodeURIComponent(l.Name)}`, { token: key, timeoutMs: 20000 }).then((r) => r.text()));
    fs.mkdirSync(OUT, { recursive: true });
    const ff = newest(/^FFmpeg\./i);
    if (ff) {
      const text = await read(ff);
      fs.writeFileSync(path.join(OUT, `us1-jellyfin-${ff.Name}`), text);
      const lines = text.split(/\r?\n/).filter((l) => l.trim());
      // What matters: the command (how Jellyfin cut the segments), the streams, and where it stopped.
      const head = lines.filter((l) => /ffmpeg(\.exe)?"?\s+-|^\s*(Input|Output) #|^\s*Stream #/.test(l)).slice(0, 12);
      const progress = lines.filter((l) => /^frame=|^size=/.test(l.trim()));
      info(`${name} (Jellyfin FFmpeg log)`, `${ff.Name}; copied to logs\\verify:`);
      const show = new Set([...head, ...progress.slice(-1), ...lines.slice(-2).filter((l) => !/^frame=|^size=/.test(l.trim()))]);
      for (const l of show) info('     |', l.slice(0, 400));
    } else info(`${name} (Jellyfin FFmpeg log)`, 'none: Jellyfin did not start FFmpeg for this request');
    const srv = newest(/^log_/i);
    if (srv) {
      // Only errors from this run, and each one once (older ones are not about this request).
      const since = STARTED - 60_000;
      const errs = (await read(srv))
        .split(/\r?\n/)
        .filter((l) => /\[(ERR|WRN|FTL)\]/.test(l))
        .filter((l) => {
          const t = /^\[(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d\.\d+) ([+-]\d\d:\d\d)\]/.exec(l);
          return t !== null && Date.parse(`${t[1]}T${t[2]}${t[3]}`) >= since && !shownErrors.has(l) && shownErrors.add(l);
        })
        .slice(-6);
      info(`${name} (Jellyfin errors)`, `${srv.Name}: ${errs.length ? 'new during this run:' : 'none new during this run'}`);
      for (const l of errs) info('     |', l.slice(0, 220));
    }
  } catch (e) {
    info(`${name} (Jellyfin logs)`, `could not read them: ${e.message}`);
  }
}

/** The first bytes of an MP3: an ID3 tag, or an MPEG audio frame. */
const isMp3 = (b) => (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0);

async function routeA(name, p, { mp3 = false } = {}) {
  const t0 = performance.now();
  const res = await at('route a, first 256 KB', () => fetch(abs(p.stream.url), { headers: { Range: 'bytes=0-262143' }, signal: AbortSignal.timeout(60000) }));
  const head = Buffer.from(await at('route a, first 256 KB', () => res.arrayBuffer()));
  const ms = performance.now() - t0;
  const type = res.headers.get('content-type');
  if ((res.status === 206 || res.status === 200) && head.length > 0) pass(name, `route a: ${res.status}, ${type}, ${(head.length / 1024).toFixed(0)} KB in ${sec(ms)}`);
  else fail(name, `route a: HTTP ${res.status} on ${p.stream.url.slice(0, 40)}…`);
  if (mp3) {
    if (p.stream.mime === 'audio/mpeg' && p.reasons.includes('audio_codec') && isMp3(head)) pass(`${name} (MP3)`, 'converted to MP3 by Jellyfin as it streams (contract 4.1)');
    else fail(`${name} (MP3)`, `mime ${p.stream.mime}, reasons ${p.reasons.join(', ')}, MP3 data: ${isMp3(head)}`);
  }
  const idm = await at('route a, as IDM', async () => {
    const r = await fetch(abs(p.stream.url), { headers: { 'User-Agent': 'IDM/6.42', Range: 'bytes=0-99' }, signal: AbortSignal.timeout(10000) });
    await r.arrayBuffer();
    return r;
  });
  if (idm.status !== 403) fail(`${name} (a download program)`, `HTTP ${idm.status}, expected 403`);
}

/** fmp4: HEVC must come as fragmented MP4 (an EXT-X-MAP line), which is what the iPhone plays. */
async function routeB(name, p, { keep = false, fmp4 = false } = {}) {
  const t0 = performance.now();
  const list = await at('route b list (Jellyfin starting FFmpeg)', () => req(abs(p.stream.url), { timeoutMs: 60000 }));
  if (list.status !== 200 || !list.text.startsWith('#EXTM3U')) {
    fail(name, `route b list: HTTP ${list.status} ${list.json?.error?.code ?? ''}`);
    return void (await jellyfinClues(name));
  }
  if (/api_key|ApiKey/i.test(list.text)) fail(`${name} list`, 'carries the Jellyfin key');
  const lines = list.text.split(/\r?\n/);
  const map = lines.find((l) => l.startsWith('#EXT-X-MAP'));
  const segs = lines.filter((l) => l && !l.startsWith('#'));
  const first = segs[0];
  if (!first) return fail(name, 'route b list without segments');
  const fetchUri = (u, label = 'route b segment') => at(label, () => timedGet(new URL(u, abs(p.stream.url)).href, { timeoutMs: 60000 }));
  if (map) {
    const init = fetchUri(/URI="([^"]+)"/.exec(map)?.[1] ?? '', 'route b fMP4 init');
    const r = await init;
    if (r.status !== 200) fail(`${name} (fMP4 init)`, `HTTP ${r.status}`);
  }
  const s = await fetchUri(first, 'route b first segment');
  if (s.status === 200 && s.bytes > 0) pass(name, `route b: list and first segment from Jellyfin in ${sec(performance.now() - t0)}${map ? ' (fMP4, HEVC kept as it is)' : ' (MPEG-TS)'}, ${segs.length} segments`);
  else {
    fail(name, `route b first segment: HTTP ${s.status}`);
    await jellyfinClues(name);
  }
  if (fmp4 && !map) fail(`${name} (HEVC)`, 'the list has no EXT-X-MAP: HEVC must come as fragmented MP4 for the iPhone');
  if (keep) return { segs, fetchUri };
  await stop(p.playId);
  await sleep(500);
  const after = await req(abs(p.stream.url));
  if (after.status === 404) pass(`${name} (ended)`, 'POST /api/play/stop ended the session (404 after)');
  else warn(`${name} (ended)`, `HTTP ${after.status} after stop, expected 404`);
  return null;
}

async function routeC(name, p) {
  const r = await at('route c, the file for VLC', () => timedGet(p.external.url, { headers: { 'User-Agent': VLC_UA, Range: 'bytes=0-262143' }, maxBytes: 262144, timeoutMs: 20000 }));
  const intentOk = p.external.android.includes('package=org.videolan.vlc') && p.external.android.includes(encodeURIComponent('/get-vlc?item='));
  if ((r.status === 206 || r.status === 200) && r.bytes > 0 && intentOk) pass(name, `route c (${p.reasons.join(', ')}): VLC gets the file (${r.status}), Android link falls back to /get-vlc`);
  else fail(name, `route c: VLC link HTTP ${r.status}${intentOk ? '' : ', Android link malformed'}`);
}

async function subtitles(c) {
  const r = await at('POST /api/play', () => play(c.item, PHONES.android));
  if (r.status !== 200) return fail('  text subtitles', `HTTP ${r.status}`);
  const p = r.json;
  const sub = p.subtitles.find((s) => s.text && s.vtt);
  if (p.route === 'b') await stop(p.playId);
  if (!sub) return fail('  text subtitles', 'no vtt link in the answer');
  const v = await req(abs(sub.vtt));
  const arabic = /[\u0621-\u064A]/.test(v.text);
  if (v.status === 200 && v.text.startsWith('WEBVTT')) pass(`  text subtitles (${sub.label})`, `WebVTT for the browser${arabic ? ', Arabic letters read correctly' : ''}; shown by itself: ${p.subtitles.find((s) => s.default)?.label ?? 'none'}`);
  else fail(`  text subtitles (${sub.label})`, `HTTP ${v.status}, ${v.text.slice(0, 30)}`);
  if (sub.lang === 'ara' && !arabic) warn('  Arabic subtitle text', 'no Arabic letters: an old encoding? (spec edge case)');
}

// ---------------------------------------------------------------- 4. route b after a long pause

async function longPause() {
  heading('Route b after a pause of more than 90 seconds (contract 5.5)');
  const mkv = sheet.find((s) => s.kind.key === 'mkv');
  if (!mkv) return warn('Long pause', 'no MKV file with DTS or AC-3: skipped');
  const r = await at('POST /api/play', () => play(mkv.chosen.item, PHONES.android));
  if (r.status !== 200 || r.json.route !== 'b') return warn('Long pause', `route ${r.json?.route ?? r.status}: skipped`);
  const p = r.json;
  try {
    const kept = await routeB('  before the pause', p, { keep: true });
    if (!kept) return;
    const later = kept.segs[Math.min(3, kept.segs.length - 1)];
    info('  pausing', '100 seconds, as a subscriber who stopped the film');
    await sleep(100_000);
    const t0 = performance.now();
    const s = await kept.fetchUri(later);
    if (s.status === 200 && s.bytes > 0) pass('  after the pause', `the next segment came in ${sec(performance.now() - t0)} (Jellyfin started again from there)`);
    else fail('  after the pause', `HTTP ${s.status}`);
  } finally {
    await stop(p.playId);
  }
}

// ---------------------------------------------------------------- 5. the phone sheet

function writeSheet() {
  heading('The phone sheet');
  const host = `http://${lan ?? '192.168.76.66'}:${port}`;
  const said = {
    mp4: 'يشتغل داخل البوابة خلال 3 ثوانٍ (السيناريو 1)',
    mkv: 'يشتغل داخل البوابة بالصوت (المسار ب)',
    avi: 'يُفتح في VLC وحده (السيناريو 2)، أو صفحة تحميل VLC إن لم يكن مثبتاً (3 و4)',
    rm: 'يُفتح في VLC وحده، أو صفحة تحميل VLC إن لم يكن مثبتاً',
    hevc: 'الآيفون: داخل البوابة (المسار ب)؛ أندرويد: VLC إن لم يشغّل الجوال HEVC',
    subs: 'الترجمة العربية ظاهرة وحدها، وتتبدل بلا انقطاع',
    audio: 'الشريط الصوتي، ويستمر والشاشة مطفأة',
    tomp3: 'يُسمع في الشريط الصوتي (يحوّله السيرفر إلى MP3 أثناء التشغيل)',
  };
  const lines = ['ورقة الجوالين — T058 (checklist-us1.md)', `افتح هذه الروابط على الجوالين، والجوال متصل بشبكة الهوت سبوت:`, ''];
  for (const { kind, chosen } of sheet) lines.push(`${kind.ar}: «${chosen.name}»`, `  ${host}/title/${chosen.title}`, `  المتوقع: ${said[kind.key]}`, '');
  lines.push(`صفحة تحميل VLC: ${host}/get-vlc`);
  fs.mkdirSync(OUT, { recursive: true });
  const file = path.join(OUT, 'us1-phones.txt');
  fs.writeFileSync(file, '\uFEFF' + lines.join('\r\n') + '\r\n');
  info('Links for the phones', file);
}

// ----------------------------------------------------------------

async function main() {
  if (!lan) warn('LAN address', 'none found: requests go to 127.0.0.1, which the backend treats as the server, not a phone');
  else info('As a phone from', `${lan} (port ${port})`);
  await ready();
  await browsing();
  await independentTest();
  if (LONG) await longPause().catch((e) => fail('  after the pause', e.message));
  else info('Route b after a long pause', 'not run (add -Long, about 2 minutes)');
  writeSheet();
}

await main().catch((e) => fail('Unexpected error', e.stack ?? e.message));
process.exit(finish('us1', { lan, port, long: LONG }, OUT) ? 0 : 1);
