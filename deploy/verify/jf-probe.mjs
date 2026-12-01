// T007 - Gate R7: Jellyfin contract probe.
// Usage: node deploy/verify/jf-probe.mjs [--reauth]
//
// 1. Signs in as the restricted "sa7-portal" account (password asked once, never printed)
//    and saves its token to .env. Optionally saves the admin API key used by "scan library now".
// 2. Checks that account's permissions.
// 3. Saves Jellyfin's own API description (OpenAPI) for the backend to be built against.
// 4. Samples the library: containers, codecs, bitrates; picks reference files for the other gates.
// 5. Tests: A) direct file stream with Range, B) HLS with the video copied (not re-encoded),
//           C) subtitles as WebVTT, D) resized poster.
// Read-only for the library. Writes .env and logs/phase0/*.

import fs from 'node:fs';
import path from 'node:path';
import {
  OUT_DIR, JF_URL, JF_DEVICE_ID, ensureDir, pass, fail, warn, info, heading, finish,
  readEnv, setEnv, prompt, jfFetch, jfJson, jfAuth, timedGet, percentile,
} from './lib/common.mjs';

const GATE = 'gate-jellyfin';
const reauth = process.argv.includes('--reauth');
ensureDir(OUT_DIR);
const probe = { time: new Date().toISOString(), server: null, user: null, stats: null, refs: {}, tests: {} };
const saveProbe = () => fs.writeFileSync(path.join(OUT_DIR, 'probe.json'), JSON.stringify(probe, null, 2));
const done = (code) => {
  saveProbe();
  process.exit(finish(GATE, { probe }) && code === 0 ? 0 : 1);
};

// ------------------------------------------------------------------ server
heading('Jellyfin server');
try {
  const pub = await jfJson('/System/Info/Public');
  probe.server = { name: pub.ServerName, version: pub.Version, id: pub.Id };
  pass('Server reachable', `${pub.ServerName} version ${pub.Version} at ${JF_URL}`);
} catch (e) {
  fail('Server reachable', `${e.message} - is Jellyfin running?`);
  done(1);
}

// ------------------------------------------------------------------ portal account
heading('Portal account');
const env = readEnv();
let token = reauth ? '' : env.JELLYFIN_PORTAL_TOKEN || '';
let user = null;
if (token) {
  try {
    user = await jfJson('/Users/Me', { token });
    info('Using the token saved in .env', `account ${user.Name}`);
  } catch (e) {
    warn('Saved token was rejected', `${e.message}; signing in again`);
    token = '';
  }
}
if (!token) {
  const name = (await prompt('Jellyfin portal account name [sa7-portal]: ')).trim() || 'sa7-portal';
  const pw = await prompt(`Password for ${name} (typing is hidden): `, { hidden: true });
  try {
    const auth = await jfJson('/Users/AuthenticateByName', { method: 'POST', body: { Username: name, Pw: pw } });
    token = auth.AccessToken;
    user = auth.User;
    setEnv('JELLYFIN_PORTAL_TOKEN', token);
    setEnv('JELLYFIN_PORTAL_USER_ID', user.Id);
    pass('Signed in', `${user.Name}; token saved to .env`);
  } catch (e) {
    fail('Sign in', e.status === 401 ? 'wrong account name or password' : e.message);
    done(1);
  }
}
probe.user = { name: user.Name, id: user.Id };

const pol = user.Policy || {};
const policy = [
  ['IsAdministrator', false, 'not an administrator'],
  ['EnableContentDownloading', false, 'downloads disabled'],
  ['EnableVideoPlaybackTranscoding', false, 'video transcoding disabled'],
  ['EnableAudioPlaybackTranscoding', true, 'audio transcoding allowed'],
  ['EnablePlaybackRemuxing', true, 'remuxing (container change) allowed'],
  ['EnableMediaPlayback', true, 'playback allowed'],
];
for (const [key, want, label] of policy) {
  if (pol[key] === want) pass(`Permission: ${label}`);
  else fail(`Permission: ${label}`, `${key} is ${pol[key]}, should be ${want}`);
}
if (pol.EnableAllFolders) pass('Permission: all libraries');
else warn('Permission: all libraries', 'limited - new libraries will not reach the portal');

// ------------------------------------------------------------------ admin key
heading('Admin API key (used only by "scan library now")');
{
  const r = await jfFetch('/Library/VirtualFolders', { token });
  await r.body?.cancel().catch(() => {});
  if (r.status === 401 || r.status === 403) pass('Portal account cannot use admin functions', `HTTP ${r.status}`);
  else fail('Portal account cannot use admin functions', `HTTP ${r.status}`);
}
let adminKey = env.JELLYFIN_ADMIN_API_KEY || '';
if (!adminKey) {
  adminKey = (await prompt('Paste the Jellyfin admin API key (hidden; press Enter to skip): ', { hidden: true })).trim();
}
if (adminKey) {
  try {
    const vf = await jfJson('/Library/VirtualFolders', { token: adminKey });
    if (!env.JELLYFIN_ADMIN_API_KEY) setEnv('JELLYFIN_ADMIN_API_KEY', adminKey);
    pass('Admin API key works', `${vf.length} libraries`);
    probe.libraries = vf.map((v) => ({ name: v.Name, type: v.CollectionType || 'mixed', paths: v.Locations }));
  } catch (e) {
    fail('Admin API key works', e.message);
    adminKey = '';
  }
} else {
  warn('Admin API key', 'skipped - the scan button will not work until it is added (re-run this script)');
}

// ------------------------------------------------------------------ API contract
heading('Jellyfin API description');
{
  let saved = false;
  for (const p of ['/api-docs/openapi.json', '/openapi.json']) {
    try {
      const res = await jfFetch(p, { token, timeoutMs: 120000 });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        continue;
      }
      const txt = await res.text();
      const doc = JSON.parse(txt);
      const f = path.join(OUT_DIR, 'jellyfin-openapi.json');
      fs.writeFileSync(f, txt);
      pass('OpenAPI document saved', `${Object.keys(doc.paths || {}).length} endpoints, ${(txt.length / 1024).toFixed(0)} KB -> ${f}`);
      saved = true;
      break;
    } catch {}
  }
  if (!saved) warn('OpenAPI document', 'not found at /api-docs/openapi.json');
}

// ------------------------------------------------------------------ library sample
heading('Library sample');
const norm = (s) => String(s || '').toLowerCase();
const isMp4 = (c) => c.split(',').includes('mp4');
const containerName = (c) => (isMp4(c) ? 'mp4' : /matroska|webm/.test(c) && !c.includes('mkv') ? 'mkv' : c.split(',')[0] || '?');
const LEGACY_CONTAINERS = ['avi', 'rm', 'rmvb', 'wmv', 'asf', 'mpeg', 'mpg', 'vob', 'flv', 'mpegts', 'ts'];
const LEGACY_VIDEO = ['mpeg4', 'msmpeg4v3', 'msmpeg4v2', 'msmpeg4', 'rv40', 'rv30', 'rv20', 'rv10', 'wmv3', 'wmv2', 'wmv1', 'mpeg2video', 'mpeg1video', 'flv1', 'vc1'];
const SURROUND_AUDIO = ['ac3', 'eac3', 'dts', 'truehd', 'dca'];
const refs = {};
let sample = [];
let withPoster = null;
try {
  const views = await jfJson(`/UserViews?userId=${user.Id}`, { token });
  info('Libraries the portal can see', `${views.Items.length}: ${views.Items.map((v) => v.Name).join(' | ')}`);
  const counts = await jfJson(`/Items/Counts?userId=${user.Id}`, { token });
  info('Indexed so far', `movies ${counts.MovieCount}, series ${counts.SeriesCount}, episodes ${counts.EpisodeCount}`);
  probe.counts = counts;
  const res = await jfJson(
    `/Items?userId=${user.Id}&recursive=true&includeItemTypes=Movie,Episode,Video&fields=MediaSources&limit=500&sortBy=Random&enableUserData=false`,
    { token, timeoutMs: 180000 },
  );
  sample = res.Items || [];
  info('Sampled', `${sample.length} random items`);
} catch (e) {
  fail('Library sample', e.message);
}

const stats = { container: {}, video: {}, audio: {}, bitratesMbps: [] };
const bump = (o, k) => (o[k] = (o[k] || 0) + 1);
for (const it of sample) {
  const ms = (it.MediaSources || [])[0];
  if (!ms) continue;
  if (!withPoster && it.ImageTags && it.ImageTags.Primary) withPoster = it;
  const streams = ms.MediaStreams || [];
  const v = streams.find((s) => s.Type === 'Video');
  const auds = streams.filter((s) => s.Type === 'Audio');
  const subs = streams.filter((s) => s.Type === 'Subtitle');
  const container = norm(ms.Container);
  const vc = norm(v && v.Codec);
  const acs = auds.map((a) => norm(a.Codec));
  bump(stats.container, containerName(container));
  bump(stats.video, vc || 'none');
  for (const a of new Set(acs)) bump(stats.audio, a || '?');
  if (ms.Bitrate) stats.bitratesMbps.push(ms.Bitrate / 1e6);
  const ref = {
    id: it.Id, name: it.Name, series: it.SeriesName || null, type: it.Type, mediaSourceId: ms.Id,
    container, video: vc, audio: acs, bitrate: ms.Bitrate || null, size: ms.Size || null,
    subtitles: subs.map((s) => ({ index: s.Index, codec: norm(s.Codec), lang: s.Language || '', external: !!s.IsExternal, text: !!s.IsTextSubtitleStream })),
  };
  if (!refs.direct && isMp4(container) && vc === 'h264' && acs.length && acs.every((a) => a === 'aac' || a === 'mp3')) refs.direct = ref;
  if (!refs.remux && vc === 'h264' && (acs.some((a) => SURROUND_AUDIO.includes(a)))) refs.remux = ref;
  if (!refs.remuxMkv && vc === 'h264' && (container.includes('mkv') || container.includes('matroska'))) refs.remuxMkv = ref;
  if (!refs.legacy && (container.split(',').some((c) => LEGACY_CONTAINERS.includes(c)) || LEGACY_VIDEO.includes(vc))) refs.legacy = ref;
  if (!refs.textsub && subs.some((s) => s.IsTextSubtitleStream)) refs.textsub = ref;
  if (!refs.any) refs.any = ref;
}
if (!refs.remux && refs.remuxMkv) refs.remux = refs.remuxMkv;
delete refs.remuxMkv;

const top = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k, n]) => `${k} ${n}`).join(', ');
if (sample.length) {
  info('Containers', top(stats.container));
  info('Video codecs', top(stats.video));
  info('Audio codecs', top(stats.audio));
  const br = stats.bitratesMbps;
  if (br.length) {
    const over = br.filter((b) => b > 12).length;
    info('Bitrate', `median ${percentile(br, 50).toFixed(1)} Mbps, 90% under ${percentile(br, 90).toFixed(1)} Mbps, max ${Math.max(...br).toFixed(1)} Mbps, ${over} of ${br.length} above 12 Mbps`);
  }
}
probe.stats = {
  sampled: sample.length,
  container: stats.container,
  video: stats.video,
  audio: stats.audio,
  bitrateMbps: stats.bitratesMbps.length
    ? { p50: percentile(stats.bitratesMbps, 50), p90: percentile(stats.bitratesMbps, 90), max: Math.max(...stats.bitratesMbps) }
    : null,
};
probe.refs = refs;
const describe = (r) => `${r.series ? r.series + ' - ' : ''}${r.name} [${containerName(r.container)} / ${r.video} / ${r.audio.join('+') || 'no audio'}]`;
for (const [k, label] of [['direct', 'browser-ready file (MP4/H.264/AAC)'], ['remux', 'H.264 with AC3/DTS or MKV'], ['legacy', 'old format (AVI/RMVB/WMV...)'], ['textsub', 'file with text subtitles']]) {
  if (refs[k]) info(`Reference: ${label}`, describe(refs[k]));
  else warn(`Reference: ${label}`, 'none in this sample (add more libraries and re-run)');
}
saveProbe();

// ------------------------------------------------------------------ Test A
heading('Test A: direct file stream with Range (path A and VLC)');
{
  const a = refs.direct || refs.remux || refs.any;
  if (!a) fail('Test A', 'no playable item found');
  else {
    try {
      const r = await timedGet(`${JF_URL}/Videos/${a.id}/stream?static=true&mediaSourceId=${a.mediaSourceId}`, {
        headers: { Authorization: jfAuth(token), Range: 'bytes=0-8388607' },
        timeoutMs: 120000,
      });
      if (r.status === 206) pass('Range request answered with 206', r.headers.get('content-range'));
      else fail('Range request answered with 206', `HTTP ${r.status}`);
      const mbps = (r.bytes * 8) / (r.ms / 1000) / 1e6;
      info('Read speed NAS -> Jellyfin -> here', `${(r.bytes / 1048576).toFixed(1)} MB in ${(r.ms / 1000).toFixed(1)} s = ${mbps.toFixed(0)} Mbps`);
      probe.tests.directReadMbps = Math.round(mbps);
    } catch (e) {
      fail('Test A', e.message);
    }
  }
}

// ------------------------------------------------------------------ Test B
heading('Test B: HLS with the video copied, audio converted (path B)');
{
  const b = refs.remux;
  if (!b) warn('Test B', 'no H.264 file with AC3/DTS audio or MKV container in the sample');
  else {
    let psid = null;
    const t0 = performance.now();
    try {
      const profile = {
        Name: 'Sa7Probe',
        MaxStreamingBitrate: 120000000,
        MaxStaticBitrate: 120000000,
        MusicStreamingTranscodingBitrate: 192000,
        DirectPlayProfiles: [{ Container: 'mp4,m4v', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac,mp3' }],
        TranscodingProfiles: [{ Container: 'ts', Type: 'Video', VideoCodec: 'h264', AudioCodec: 'aac', Protocol: 'hls', Context: 'Streaming', MaxAudioChannels: '2', MinSegments: 1, BreakOnNonKeyFrames: true }],
        ContainerProfiles: [],
        CodecProfiles: [],
        SubtitleProfiles: [{ Format: 'vtt', Method: 'External' }],
      };
      const pi = await jfJson(`/Items/${b.id}/PlaybackInfo`, {
        token,
        method: 'POST',
        body: {
          UserId: user.Id, MediaSourceId: b.mediaSourceId, MaxStreamingBitrate: 120000000,
          EnableDirectPlay: true, EnableDirectStream: true, EnableTranscoding: true,
          AllowVideoStreamCopy: true, AllowAudioStreamCopy: false, AutoOpenLiveStream: false,
          DeviceProfile: profile,
        },
        timeoutMs: 60000,
      });
      psid = pi.PlaySessionId;
      const ms = (pi.MediaSources || [])[0] || {};
      info('Jellyfin decision', `direct play ${ms.SupportsDirectPlay}, direct stream ${ms.SupportsDirectStream}, transcoding ${ms.SupportsTranscoding}${pi.ErrorCode ? ', error ' + pi.ErrorCode : ''}`);
      if (!ms.TranscodingUrl) {
        fail('HLS address issued', pi.ErrorCode || 'none - the account permissions may block it');
      } else {
        const master = new URL(ms.TranscodingUrl, JF_URL);
        const reasons = master.searchParams.get('TranscodeReasons') || '';
        pass('HLS address issued', reasons ? `reasons: ${reasons}` : '');
        const hdr = { Authorization: jfAuth(token) };
        const mres = await fetch(master, { headers: hdr, signal: AbortSignal.timeout(60000) });
        const mtxt = await mres.text();
        if (!mres.ok) throw new Error(`master playlist HTTP ${mres.status}`);
        const variant = new URL(mtxt.split(/\r?\n/).find((l) => l && !l.startsWith('#')), master);
        const vres = await fetch(variant, { headers: hdr, signal: AbortSignal.timeout(60000) });
        const vtxt = await vres.text();
        if (!vres.ok) throw new Error(`variant playlist HTTP ${vres.status}`);
        const seg = new URL(vtxt.split(/\r?\n/).find((l) => l && !l.startsWith('#')), variant);
        const s = await timedGet(seg.href, { headers: hdr, timeoutMs: 120000 });
        const secs = (performance.now() - t0) / 1000;
        if (s.status === 200 && s.bytes > 0) pass('First HLS segment received', `${(s.bytes / 1024).toFixed(0)} KB, ${secs.toFixed(1)} s after the request`);
        else fail('First HLS segment received', `HTTP ${s.status}`);
        probe.tests.hlsFirstSegmentSeconds = Number(secs.toFixed(1));
        probe.tests.hlsReasons = reasons;

        let verdict = null;
        try {
          const sessions = await jfJson(`/Sessions?deviceId=${JF_DEVICE_ID}`, { token });
          const ti = (sessions || []).map((x) => x.TranscodingInfo).find(Boolean);
          if (ti) {
            info('Transcoding details', `video ${ti.VideoCodec} copied=${ti.IsVideoDirect}, audio ${ti.AudioCodec} copied=${ti.IsAudioDirect}, container ${ti.Container}`);
            verdict = !!ti.IsVideoDirect;
          }
        } catch {}
        if (verdict === null && adminKey) {
          try {
            const logs = await jfJson('/System/Logs', { token: adminKey });
            const ff = (logs || [])
              .filter((l) => /^FFmpeg\.(Transcode|Remux|DirectStream)/i.test(l.Name))
              .sort((x, y) => new Date(y.DateModified) - new Date(x.DateModified))[0];
            if (ff) {
              const lr = await jfFetch(`/System/Logs/Log?name=${encodeURIComponent(ff.Name)}`, { token: adminKey, timeoutMs: 30000 });
              const txt = await lr.text();
              verdict = /-(?:codec|c):v(?::0)?\s+copy\b/.test(txt);
              info('FFmpeg log checked', ff.Name);
            }
          } catch {}
        }
        if (verdict === null) {
          // Same server: read the newest FFmpeg log straight from Jellyfin's log folder.
          for (const dir of [path.join(process.env.ProgramData || 'C:\\ProgramData', 'Jellyfin', 'Server', 'log'), path.join(process.env.LOCALAPPDATA || '', 'jellyfin', 'log')]) {
            try {
              const f = fs
                .readdirSync(dir)
                .filter((n) => /^FFmpeg/i.test(n))
                .map((n) => ({ n, t: fs.statSync(path.join(dir, n)).mtimeMs }))
                .filter((x) => Date.now() - x.t < 10 * 60 * 1000)
                .sort((a, b) => b.t - a.t)[0];
              if (f) {
                const txt = fs.readFileSync(path.join(dir, f.n), 'utf8').slice(0, 20000);
                verdict = /-(?:codec|c):v(?::0)?\s+copy\b/.test(txt);
                info('FFmpeg log checked', path.join(dir, f.n));
                break;
              }
            } catch {}
          }
        }
        if (verdict === true) pass('Video copied, not re-encoded');
        else if (verdict === false) fail('Video copied, not re-encoded', 'the server is re-encoding the video - path B would overload the CPU');
        else warn('Video copied, not re-encoded', 'could not confirm (no session details, no recent FFmpeg log found)');
        probe.tests.hlsVideoCopied = verdict;
      }
    } catch (e) {
      fail('Test B', e.message);
    } finally {
      if (psid) {
        try {
          const d = await jfFetch(`/Videos/ActiveEncodings?deviceId=${JF_DEVICE_ID}&playSessionId=${psid}`, { token, method: 'DELETE' });
          await d.body?.cancel().catch(() => {});
          info('Test encoding stopped');
        } catch {}
      }
    }
  }
}

// ------------------------------------------------------------------ Test C
heading('Test C: subtitles as WebVTT');
{
  const c = refs.textsub;
  if (!c) warn('Test C', 'no file with text subtitles in the sample');
  else {
    const sub = c.subtitles.find((s) => s.text);
    try {
      const res = await jfFetch(`/Videos/${c.id}/${c.mediaSourceId}/Subtitles/${sub.index}/0/Stream.vtt`, { token, timeoutMs: 180000 });
      const txt = (await res.text()).replace(/^﻿/, '');
      const cues = (txt.match(/-->/g) || []).length;
      if (res.ok && txt.startsWith('WEBVTT')) pass('Subtitle converted to WebVTT', `${sub.codec}, ${sub.external ? 'external file' : 'inside the video'}, ${sub.lang || 'unknown language'}, ${cues} cues`);
      else fail('Subtitle converted to WebVTT', `HTTP ${res.status}`);
      const arabic = /[؀-ۿ]/.test(txt);
      const mojibake = /[ÃÙØ]{3,}/.test(txt);
      if (arabic) pass('Arabic subtitle text readable');
      else if (mojibake) warn('Arabic subtitle text readable', 'looks garbled - old Windows-1256 encoding?');
    } catch (e) {
      warn('Subtitle converted to WebVTT', e.message);
    }
  }
}

// ------------------------------------------------------------------ Test D
heading('Test D: resized poster');
if (!withPoster) warn('Test D', 'no item with a poster in the sample (posters may still be downloading)');
else {
  try {
    const r = await timedGet(`${JF_URL}/Items/${withPoster.Id}/Images/Primary?maxWidth=300&quality=80&format=Webp`, { timeoutMs: 60000 });
    if (r.status === 200) pass('Poster resized by Jellyfin', `${r.headers.get('content-type')}, ${(r.bytes / 1024).toFixed(0)} KB in ${r.ms.toFixed(0)} ms`);
    else fail('Poster resized by Jellyfin', `HTTP ${r.status}`);
  } catch (e) {
    fail('Poster resized by Jellyfin', e.message);
  }
}

done(0);
