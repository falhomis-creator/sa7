// T058 diagnosis — what Jellyfin offers for route b, without starting anything.
//   node deploy\verify\jf-hls.mjs <item id>
//
// Asks Jellyfin's PlaybackInfo the question the backend asks (backend/dist, the same profile),
// plus a few variants, and prints what comes back: the kind of address (HLS list or a single
// file), its container and the reasons. PlaybackInfo only answers: no FFmpeg is started, nothing
// is changed. Uses the portal account from .env, as the backend does.

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { ROOT, fail, finish, heading, info, pass, readEnv, warn } from './lib/common.mjs';

const itemId = (process.argv[2] ?? '').replace(/-/g, '').toLowerCase();
if (!/^[0-9a-f]{32}$/.test(itemId)) {
  console.error('usage: node deploy\\verify\\jf-hls.mjs <item id (32 hex)>');
  process.exit(2);
}
const env = readEnv();
const dist = (p) => pathToFileURL(path.join(ROOT, 'backend', 'dist', p)).href;
const { JellyfinClient } = await import(dist('jellyfin/client.js'));
const { remuxProfile, remuxRequest } = await import(dist('jellyfin/sessions.js'));

const jf = new JellyfinClient({
  url: env.JELLYFIN_URL || 'http://127.0.0.1:8096',
  token: env.JELLYFIN_PORTAL_TOKEN,
  userId: env.JELLYFIN_PORTAL_USER_ID.replace(/-/g, '').toLowerCase(),
  version: 'jf-hls',
  retries: 0,
});

heading('Jellyfin');
const pub = await jf.ping(5000);
info('Server', `${pub.ServerName} ${pub.Version}`);

let sourceId = itemId;
try {
  const db = new DatabaseSync(path.join(ROOT, 'data', 'sa7.db'), { readOnly: true });
  const row = db.prepare('SELECT jf_source_id, file_name, container, video_codec, audio_tracks FROM media_files WHERE jf_item_id = ? LIMIT 1').get(itemId);
  db.close();
  if (row) {
    sourceId = row.jf_source_id;
    info('File', `${row.file_name} (${row.container}, ${row.video_codec}, audio ${JSON.parse(row.audio_tracks).map((a) => a.codec).join('+')})`);
  }
} catch (e) {
  warn('Catalogue', e.message);
}

const withProtocol = (profile, protocol) => ({ ...profile, TranscodingProfiles: profile.TranscodingProfiles.map((t) => ({ ...t, Protocol: protocol })) });
const base = remuxProfile(false);
// The backend's own question first (remuxRequest, when this build has it), then variants.
const asked = (hevc) => (remuxRequest ? remuxRequest({ sourceId, audioIndex: null, startS: 0, hevc }) : { deviceProfile: remuxProfile(hevc) });
const variants = [
  ['as the backend asks (MPEG-TS)', asked(false)],
  ['as the backend asks (HEVC, fMP4)', asked(true)],
  ['direct stream off (before T058)', { deviceProfile: base, enableDirectStream: false }],
  ['direct stream on, Protocol "Hls"', { deviceProfile: withProtocol(base, 'Hls'), enableDirectStream: true }],
];

heading(`PlaybackInfo for ${itemId}`);
for (const [label, v] of variants) {
  try {
    const pi = await jf.playbackInfo(itemId, {
      mediaSourceId: sourceId,
      startTimeTicks: 0,
      audioStreamIndex: null,
      subtitleStreamIndex: null,
      enableDirectPlay: false,
      enableTranscoding: true,
      ...v,
    });
    const m = (pi.MediaSources ?? [])[0];
    if (!m) {
      fail(label, `no media source${pi.ErrorCode ? ` (${pi.ErrorCode})` : ''}`);
      continue;
    }
    if (!m.TranscodingUrl) {
      fail(label, `no TranscodingUrl${pi.ErrorCode ? ` (${pi.ErrorCode})` : ''}; direct stream ${m.SupportsDirectStream}, transcoding ${m.SupportsTranscoding}`);
      continue;
    }
    const u = new URL(m.TranscodingUrl, 'http://jellyfin');
    const q = u.searchParams;
    const summary = `${u.pathname} · sub-protocol ${m.TranscodingSubProtocol} · container ${m.TranscodingContainer} · segment ${q.get('SegmentContainer') ?? '-'} · video ${q.get('VideoCodec')} · audio ${q.get('AudioCodec')} · reasons ${q.get('TranscodeReasons') ?? '-'}`;
    const expectHls = !label.startsWith('direct stream off');
    if (/\.m3u8$/i.test(u.pathname)) (expectHls ? pass : info)(label, `HLS: ${summary}`);
    else (expectHls ? fail : info)(label, `not HLS (a single file, which takes the whole film to arrive): ${summary}`);
  } catch (e) {
    fail(label, e.message);
  }
}

process.exit(finish('jf-hls', { itemId }) ? 0 : 1);
