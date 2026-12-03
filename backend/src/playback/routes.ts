// T042 — POST /api/play/{id} (contract 3.9, FR-101 to FR-108).
//
// {id} is what plays: a film, an episode, a clip or a song (not a series). The answer carries the
// route chosen by decide() (T038), the stream URL with a fresh grant (T039), the tracks, the
// external player links (always, for the "open in VLC" button), the next episode and warnings.
//
// Route b sessions belong to T043. Until a RemuxSessions is given, route b counts as switched off:
// such files go to VLC with the reason remux_disabled, never to a link that would not play.

import { stat } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { VISIBLE_JOINS, VISIBLE_SQL } from '../catalog/visibility.js';
import { normalizeJellyfinId } from '../config.js';
import type { Db } from '../db/db.js';
import type { TitleKind } from '../jellyfin/mapping.js';
import { clientHasher, type ClientHasher } from '../lib/clientHash.js';
import { clientKey } from '../lib/clientKey.js';
import { AppError } from '../lib/errors.js';
import { RateLimiter } from '../lib/rateLimit.js';
import { contentTypeFor, splitNasPath } from '../stream/accel.js';
import { maintenanceError, type StreamPolicy } from '../stream/authorize.js';
import { decide, playFileFromRow, type Caps, type Decision, type MediaFileColumns } from './decide.js';
import { externalLinks, isSafeHost, urlName } from './external.js';
import { grantTtl, issueGrant, verifyGrant } from './grants.js';
import { trackLabel } from './labels.js';
import { isHighBitrate } from './rate.js';
import { playlistPath, playlistRoutes } from './playlist.js';
import { recordView } from '../stats/views.js';

// ---- Route b, filled in by T043 ----

export interface RemuxOpen {
  fileId: number;
  itemId: string;
  sourceId: string;
  ip: string;
  audioIndex: number | null;
  subtitleIndex: number | null;
  startS: number;
  /** "hevc" asks for fragmented MP4 segments; anything else MPEG-TS. */
  videoCodec: string | null;
  /** The h grant's expiry (s): the session is forgotten with it. */
  expiresS: number;
}
export interface RemuxSessions {
  /** Sessions Jellyfin is working for now (the cap counts these). */
  active(): number;
  /** Starts a route-b session in Jellyfin; resolves to its number (grant extra). Throws JellyfinError when Jellyfin is down. */
  open(o: RemuxOpen): Promise<number>;
  /** Ends a session at once (POST /api/play/stop). */
  stop(no: number, fileId: number, ip: string): Promise<void>;
}

// ---- Is the file still on the NAS? ----

export type FileState = 'ok' | 'missing' | 'down';

/** contract 3.9: a look at the NAS with 1.5 seconds to answer. Missing -> 409, no answer -> 503. */
export function nasFileCheck(o: { timeoutMs?: number; statImpl?: (p: string) => Promise<unknown> } = {}): (nasPath: string) => Promise<FileState> {
  const timeoutMs = o.timeoutMs ?? 1500;
  const statImpl = o.statImpl ?? stat;
  return async (nasPath) => {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<FileState>((resolve) => {
      timer = setTimeout(() => resolve('down'), timeoutMs);
    });
    const check = statImpl(nasPath).then(
      (): FileState => 'ok',
      (e: { code?: string }): FileState => (e?.code === 'ENOENT' || e?.code === 'ENOTDIR' ? 'missing' : 'down'),
    );
    try {
      return await Promise.race([check, deadline]);
    } finally {
      clearTimeout(timer);
    }
  };
}

// ---- The request ----

const NAME = /^[a-z0-9][a-z0-9._-]{0,23}$/;
const names = z.array(z.string().regex(NAME)).max(40);
const capsSchema = z.object({
  containers: names,
  video: names,
  audio: names,
  hls: z.enum(['native', 'mse', 'none']),
  device: z.enum(['android', 'ios', 'desktop', 'other']),
});
const bodySchema = z.object({
  sourceId: z.string().regex(/^[0-9a-f]{32}$/).nullable().default(null),
  caps: capsSchema,
  prefer: z.enum(['auto', 'external']).default('auto'),
  audioIndex: z.number().int().min(0).max(9999).nullable().default(null),
  subtitleIndex: z.number().int().min(-1).max(9999).nullable().default(null),
  startS: z.number().int().min(0).max(1_000_000).default(0),
});

// ---- The database ----

export interface Playable {
  titleId: number;
  titleJf: string;
  titleName: string;
  kind: TitleKind;
  runtime: number | null;
  episodeId: number | null;
  episodeJf: string | null;
  episodeName: string | null;
  seasonNo: number | null;
  episodeNo: number | null;
  sortKey: number | null;
  /** The episode's season, for the season list in VLC (T088). */
  seasonJf: string | null;
}
export interface FileRow extends MediaFileColumns {
  id: number;
  jf_source_id: string;
  jf_item_id: string;
  file_name: string;
  nas_path: string | null;
  bitrate: number | null;
  duration_s: number | null;
}

export function findPlayable(db: Db, id: string, nowS: number): Playable | null {
  const title = db
    .prepare(`SELECT t.id, t.jf_id, t.name, t.kind, t.runtime_s FROM titles t ${VISIBLE_JOINS} WHERE t.jf_id = ? AND ${VISIBLE_SQL}`)
    .get(id, nowS) as { id: number; jf_id: string; name: string; kind: TitleKind; runtime_s: number | null } | undefined;
  if (title) {
    if (title.kind === 'series') return null; // a series is not played; its episodes are
    return {
      titleId: title.id, titleJf: title.jf_id, titleName: title.name, kind: title.kind, runtime: title.runtime_s,
      episodeId: null, episodeJf: null, episodeName: null, seasonNo: null, episodeNo: null, sortKey: null, seasonJf: null,
    };
  }
  const ep = db
    .prepare(
      `SELECT e.id, e.jf_id, e.name, e.season_no, e.number, e.sort_key, e.runtime_s, t.id AS tid, t.jf_id AS tjf, t.name AS tname, se.jf_id AS sjf
       FROM episodes e JOIN titles t ON t.id = e.title_id ${VISIBLE_JOINS} LEFT JOIN seasons se ON se.id = e.season_id
       WHERE e.jf_id = ? AND ${VISIBLE_SQL}`,
    )
    .get(id, nowS) as
    | { id: number; jf_id: string; name: string; season_no: number | null; number: number | null; sort_key: number; runtime_s: number | null; tid: number; tjf: string; tname: string; sjf: string | null }
    | undefined;
  if (!ep) return null;
  return {
    titleId: ep.tid, titleJf: ep.tjf, titleName: ep.tname, kind: 'series', runtime: ep.runtime_s,
    episodeId: ep.id, episodeJf: ep.jf_id, episodeName: ep.name, seasonNo: ep.season_no, episodeNo: ep.number, sortKey: ep.sort_key, seasonJf: ep.sjf,
  };
}

const FILE_COLUMNS =
  'id, jf_source_id, jf_item_id, file_name, nas_path, bitrate, duration_s, container, video_codec, bit_depth, streams_known, audio_tracks, subtitle_tracks';

export function filesOf(db: Db, p: Playable): FileRow[] {
  return (
    p.episodeId === null
      ? db.prepare(`SELECT ${FILE_COLUMNS} FROM media_files WHERE title_id = ? AND episode_id IS NULL ORDER BY version_index`).all(p.titleId)
      : db.prepare(`SELECT ${FILE_COLUMNS} FROM media_files WHERE episode_id = ? ORDER BY version_index`).all(p.episodeId)
  ) as unknown as FileRow[];
}

function nextEpisode(db: Db, p: Playable): { id: string; name: string } | null {
  if (p.episodeId === null || p.sortKey === null) return null;
  const n = db
    .prepare('SELECT jf_id, name FROM episodes WHERE title_id = ? AND sort_key > ? ORDER BY sort_key LIMIT 1')
    .get(p.titleId, p.sortKey) as { jf_id: string; name: string } | undefined;
  return n ? { id: n.jf_id, name: n.name } : null;
}

/** "المسلسل - الحلقة 4" for an episode; the title's own name otherwise. */
export function displayName(p: Pick<Playable, 'titleName' | 'episodeId' | 'episodeName' | 'episodeNo'>): string {
  if (p.episodeId === null) return p.titleName;
  const ep = p.episodeName?.trim() || (p.episodeNo !== null ? `الحلقة ${p.episodeNo}` : '');
  return ep ? `${p.titleName} - ${ep}` : p.titleName;
}
/** Short file name for VLC: "المسلسل-ح4" for an episode. */
export function fileTitle(p: Playable): string {
  if (p.episodeId === null || p.episodeNo === null) return displayName(p);
  return `${p.titleName} ح${p.episodeNo}`;
}

export const extOf = (f: Pick<FileRow, 'file_name' | 'container'>): string => /\.([A-Za-z0-9]{1,5})$/.exec(f.file_name)?.[1] ?? f.container ?? 'bin';

// ---- The route ----

export interface PlayDeps {
  db: Db;
  grantSecret: string;
  nasHost: string;
  policy: () => StreamPolicy;
  /** null until T043: route b off. */
  remux: RemuxSessions | null;
  fileCheck?: (nasPath: string) => Promise<FileState>;
  /** Milliseconds; injected by the tests. */
  now?: () => number;
  /** contract 1.6: 30 a minute per address. */
  limiter?: RateLimiter;
  /** T104: the address disguised for the viewing events (the app's one hasher). */
  hash?: ClientHasher;
}

export function playRoutes(app: FastifyInstance, d: PlayDeps): void {
  const now = d.now ?? Date.now;
  const fileCheck = d.fileCheck ?? nasFileCheck();
  const limiter = d.limiter ?? new RateLimiter(30, { now });
  const hash = d.hash ?? clientHasher();

  app.post<{ Params: { id: string } }>('/api/play/:id', async (req, reply) => {
    const ip = clientKey(req);
    const lim = limiter.hit(ip);
    if (!lim.ok) {
      reply.header('Retry-After', String(lim.retryAfterS));
      throw new AppError('RATE_LIMITED');
    }
    const policy = d.policy();
    if (policy.maintenance) throw maintenanceError(policy);

    const parsed = bodySchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new AppError('VALIDATION', { details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    }
    const body = parsed.data;
    const host = req.headers.host;
    if (!isSafeHost(host)) throw new AppError('BAD_REQUEST');

    const id = normalizeJellyfinId(req.params.id);
    const nowS = Math.floor(now() / 1000);
    const p = id ? findPlayable(d.db, id, nowS) : null;
    if (!p) throw new AppError('NOT_FOUND');
    const files = filesOf(d.db, p);
    const file = body.sourceId === null ? files[0] : files.find((f) => f.jf_source_id === body.sourceId);
    if (!file) throw new AppError(files.length === 0 ? 'FILE_MISSING' : 'NOT_FOUND');

    // Still on the NAS? (Files Jellyfin serves without a NAS path are Jellyfin's to find.)
    if (file.nas_path && splitNasPath(file.nas_path, d.nasHost)) {
      const state = await fileCheck(file.nas_path);
      if (state === 'missing') throw new AppError('FILE_MISSING');
      if (state === 'down') throw new AppError('NAS_DOWN');
    }

    const playFile = playFileFromRow(file, p.kind);
    const decision: Decision = decide({
      file: playFile,
      caps: body.caps as Caps,
      prefer: body.prefer,
      audioIndex: body.audioIndex,
      subtitleIndex: body.subtitleIndex,
      remux: d.remux ? { max: policy.remuxMax, active: d.remux.active() } : { max: 0, active: 0 },
    });

    const durationS = file.duration_s ?? p.runtime;
    const startS = durationS !== null ? Math.min(body.startS, durationS) : body.startS;
    const expires = nowS + grantTtl(durationS);
    const fGrant = (extra: number) => issueGrant(d.grantSecret, { kind: 'f', ip, expires, id: file.id, extra });

    // The stream for this browser.
    const original = fGrant(0);
    let streamGrant = original;
    let stream: { type: 'file' | 'hls'; url: string; mime: string };
    const title = fileTitle(p);
    if (decision.route === 'b' && d.remux) {
      const session = await d.remux.open({
        fileId: file.id, itemId: file.jf_item_id, sourceId: file.jf_source_id, ip,
        audioIndex: decision.audioIndex, subtitleIndex: decision.subtitleIndex, startS, videoCodec: playFile.videoCodec, expiresS: expires,
      });
      streamGrant = issueGrant(d.grantSecret, { kind: 'h', ip, expires, id: file.id, extra: session });
      stream = { type: 'hls', url: `/s/${streamGrant}/index.m3u8`, mime: 'application/vnd.apple.mpegurl' };
    } else if (decision.toMp3) {
      streamGrant = fGrant(1);
      stream = { type: 'file', url: `/s/${streamGrant}/${urlName(title, 'mp3')}`, mime: 'audio/mpeg' };
    } else {
      stream = { type: 'file', url: `/s/${original}/${urlName(title, extOf(file))}`, mime: contentTypeFor(file.file_name) };
    }

    // Always the original file for VLC (FR-106), even when the browser gets HLS or MP3.
    const chosen = playFile.subtitles.find((s) => s.index === decision.subtitleIndex);
    const external = externalLinks({
      host,
      path: `/s/${original}/${urlName(title, extOf(file))}`,
      subtitlePath: chosen?.text ? `/s/${original}/sub/${chosen.index}.srt` : null,
      title: displayName(p),
      kind: playFile.kind,
      itemId: p.episodeJf ?? p.titleJf,
    });

    // T088, FR-602: an episode opens in VLC as a list of the rest of its season
    const playlist =
      p.episodeJf && p.seasonJf
        ? externalLinks({ host, path: playlistPath(p.seasonJf, p.episodeJf), subtitlePath: null, title: displayName(p), kind: 'video', itemId: p.episodeJf })
        : null;

    // T104: a viewing of the title (the series for an episode), once in 30 minutes per address.
    // Only here, once everything above has passed: an error is no viewing, and a failure to
    // write it is no reason to refuse the film.
    try {
      recordView(d.db, { titleJf: p.titleJf, episodeJf: p.episodeJf, client: hash(ip), device: body.caps.device, route: decision.route, nowS });
    } catch (err) {
      req.log.warn({ err }, 'viewing not recorded');
    }

    return reply.send({
      playId: streamGrant,
      route: decision.route,
      reasons: decision.reasons,
      item: { id: p.episodeJf ?? p.titleJf, titleId: p.titleJf, name: displayName(p), durationS, startS },
      stream,
      audio: playFile.audio.map((t) => ({ index: t.index, lang: t.lang, label: trackLabel(t.lang, t.title, t.index), selected: t.index === decision.audioIndex })),
      subtitles: playFile.subtitles.map((s) => ({
        index: s.index,
        lang: s.lang,
        label: trackLabel(s.lang, s.title, s.index),
        default: s.index === decision.subtitleIndex,
        text: s.text,
        vtt: s.text ? `/s/${streamGrant}/sub/${s.index}.vtt` : null,
        srt: s.text ? `/s/${streamGrant}/sub/${s.index}.srt` : null,
      })),
      external,
      playlist,
      next: nextEpisode(d.db, p),
      warnings: isHighBitrate(file.bitrate, policy.rate) ? ['high_bitrate'] : [],
      expiresAt: new Date(expires * 1000).toISOString(),
      // the same, counted from now: a phone's clock may be hours off, its count of seconds is not
      expiresInS: expires - nowS,
    });
  });

  playlistRoutes(app, { ...d, now, limiter });

  // contract 3.10: navigator.sendBeacon when the player or the page closes. Always 204, whatever
  // the grant: the phone has nothing to do with the answer. sendBeacon sends a string as text/plain.
  app.post('/api/play/stop', async (req, reply) => {
    let playId: unknown;
    try {
      const b: unknown = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      playId = (b as { playId?: unknown } | null)?.playId ?? null;
    } catch {
      playId = null;
    }
    if (typeof playId === 'string' && d.remux) {
      // The expiry does not matter for stopping: now = 0.
      const g = verifyGrant(d.grantSecret, playId, { now: 0, ip: clientKey(req), kinds: ['h'] });
      if (g.ok) await d.remux.stop(g.grant.extra, g.grant.id, g.grant.ip).catch(() => undefined);
    }
    return reply.code(204).send();
  });
}
