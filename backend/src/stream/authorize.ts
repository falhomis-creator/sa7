// T041 — GET /s/{grant}/... : check the grant, then hand the file to nginx (contract 5.1 to 5.4).
//
//   /s/{grant}/{name}                 the file itself (routes a and c, audio)     grant kind f
//   /s/{grant}/sub/{index}.{vtt|srt}  a text subtitle, for the browser or VLC     grant kind f or h
//   /s/{grant}/index.m3u8             route b: the playlist, rewritten (T043)     grant kind h
//   /s/{grant}/hls/...                route b: one segment from Jellyfin (T043)   grant kind h
//
// The checks of contract 5.2, in order; the first failure answers a short text/plain and is
// counted in blocked_log:
//   1. the grant reads, is signed, and its kind fits the path       403 bad_grant
//   2. it has not expired                                           410 expired
//   3. the address asking is the one in the grant                   403 ip_mismatch
//   4. the User-Agent is not a download program                     403 blocked_agent
//   5. maintenance is off                                           503 maintenance
//   6. the file (and the subtitle track, or the route b session) exists  404 not_found
// 1-5 run in memory; 6 is one read by primary key. On success: an empty 200 with X-Accel-Redirect,
// X-Accel-Limit-Rate and X-Sa7-Burst (contract 5.3), and nginx sends the bytes.

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Db } from '../db/db.js';
import { clientKey } from '../lib/clientKey.js';
import { AppError } from '../lib/errors.js';
import { verifyGrant, type GrantKind } from '../playback/grants.js';
import { BurstTracker, readRateSettings, streamRate, type ByteRange, type RateSettings } from '../playback/rate.js';
import { isIntIn, readSetting } from '../settings/read.js';
import { accelHeaders, contentTypeFor, jfStaticUri, nasAccelUri } from './accel.js';
import { BlockedLog, type BlockedReason } from './blocked.js';
import { DEFAULT_BLOCKED_AGENTS, isAgentList, isBlockedAgent, prepareAgents } from './blocklist.js';
import { requestIdOf, type Activity } from '../stats/now.js';

// ---- Settings read on the hot path, kept a few seconds ----

// The list and its matching: stream/blocklist.ts (T060). Exported here too for the callers of T041.
export { DEFAULT_BLOCKED_AGENTS, isBlockedAgent } from './blocklist.js';

export interface StreamPolicy {
  rate: RateSettings;
  blockedAgents: readonly string[];
  maintenance: boolean;
  /** maintenance.message: what subscribers read in the 503 of /api (T072). */
  maintenanceMessage?: string;
  /** maintenance.live_exempt: the live channels stay open in maintenance (the default) unless this is false. */
  liveExempt?: boolean;
  /** stream.remux_max_sessions (0-40, 0 = route b off). Read here so all playback settings share one cache. */
  remuxMax: number;
}

const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
export const DEFAULT_MAINTENANCE_MESSAGE = 'الاستراحة متوقفة مؤقتاً للصيانة، نعود قريباً.';
// eslint-disable-next-line no-control-regex
const isMessage = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0 && [...v].length <= 300 && !/[\x00-\x09\x0b-\x1f\x7f]/.test(v);

/** The 503 every subscriber route answers in maintenance, with the owner's message (contract 1.7). */
export const maintenanceError = (p: StreamPolicy) => new AppError('MAINTENANCE', p.maintenanceMessage ? { message: p.maintenanceMessage } : {});

export function readStreamPolicy(db: Db): StreamPolicy {
  return {
    rate: readRateSettings(db),
    blockedAgents: prepareAgents(readSetting(db, 'stream.blocked_agents', DEFAULT_BLOCKED_AGENTS as string[], isAgentList)),
    maintenance: readSetting(db, 'maintenance.enabled', false, isBool),
    maintenanceMessage: readSetting(db, 'maintenance.message', DEFAULT_MAINTENANCE_MESSAGE, isMessage),
    liveExempt: readSetting(db, 'maintenance.live_exempt', true, isBool),
    remuxMax: readSetting(db, 'stream.remux_max_sessions', 10, isIntIn(0, 40)),
  };
}

/**
 * The policy, read again at most every few seconds: changes from /admin apply within that time
 * (T070-T072 can also call invalidate() to apply them at once).
 */
export class PolicyCache {
  private readonly db: Db;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private value: StreamPolicy | null = null;
  private readAt = 0;

  constructor(db: Db, o: { now?: () => number; ttlMs?: number } = {}) {
    this.db = db;
    this.now = o.now ?? Date.now;
    this.ttlMs = o.ttlMs ?? 5_000;
  }
  get(): StreamPolicy {
    const now = this.now();
    if (!this.value || now - this.readAt >= this.ttlMs) {
      this.value = readStreamPolicy(this.db);
      this.readAt = now;
    }
    return this.value;
  }
  invalidate(): void {
    this.value = null;
  }
}

// ---- Range ----

/**
 * The first range of a Range header, for the burst only (nginx does the real range handling):
 *   bytes=a-b -> {a, b}   bytes=a- -> {a, null}   bytes=-n -> {size - n, null}   none/invalid -> {0, null}
 */
export function parseRange(header: string | undefined, size: number | null): ByteRange {
  const m = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)/i.exec(header ?? '');
  if (!m || (m[1] === '' && m[2] === '')) return { start: 0, end: null };
  if (m[1] === '') {
    const n = Number(m[2]);
    return { start: size !== null && size > n ? size - n : 0, end: null };
  }
  const start = Number(m[1]);
  const end = m[2] === '' ? null : Number(m[2]);
  if (!Number.isSafeInteger(start) || (end !== null && (!Number.isSafeInteger(end) || end < start))) return { start: 0, end: null };
  return { start, end };
}

// ---- The routes ----

interface FileRow {
  id: number;
  jf_item_id: string;
  jf_source_id: string;
  file_name: string;
  nas_path: string | null;
  size: number | null;
  bitrate: number | null;
  subtitle_tracks: string;
  /** The title's kind: a song ('audio') is no proof of watching for the treasure (ق-11.98). */
  title_kind: 'movie' | 'series' | 'video' | 'audio';
}

/** A film, an episode or a video, played as a picture: evidence of watching for the treasure (ق-11.98). */
export const watchedPlay = (row: Pick<FileRow, 'title_kind'>, toMp3 = false): boolean => row.title_kind !== 'audio' && !toMp3;

/** Converted sound for audio sections whose codec the browser cannot play (grant extra = 1). */
const MP3_BITRATE = 192_000;
const SUB_FILE = /^(\d{1,4})\.(vtt|srt)$/;

export const REFUSAL: Record<BlockedReason, { status: number; text: string }> = {
  bad_grant: { status: 403, text: 'forbidden' },
  expired: { status: 410, text: 'expired' },
  ip_mismatch: { status: 403, text: 'forbidden' },
  blocked_agent: { status: 403, text: 'forbidden' },
  maintenance: { status: 503, text: 'maintenance' },
  not_found: { status: 404, text: 'not found' },
};

/** Route b sessions as /s/ needs them (playback/remux.ts). */
export interface HlsSource {
  /** The rewritten playlist; null = no such session for this file and address. Throws JellyfinError. */
  playlist(no: number, fileId: number, ip: string): Promise<string | null>;
  /** The internal path of a segment; null = no session, or a path Jellyfin never wrote. */
  segment(no: number, fileId: number, ip: string, segPath: string, phoneQuery: URLSearchParams): string | null;
}

export interface StreamDeps {
  db: Db;
  grantSecret: string;
  /** NAS_HOST: catalogued paths on this host are read by nginx through /_nas/. */
  nasHost: string;
  /** Milliseconds; injected by the tests. */
  now?: () => number;
  policy?: () => StreamPolicy;
  tracker?: BurstTracker;
  blocked?: BlockedLog;
  /** Route b (T043); without it /index.m3u8 and /hls/ answer 404. */
  hls?: HlsSource;
  /** T113: who is playing now (stats/now.ts). */
  activity?: Activity;
}

export function streamRoutes(app: FastifyInstance, deps: StreamDeps): void {
  const now = deps.now ?? Date.now;
  const policyCache = deps.policy ? null : new PolicyCache(deps.db, { now });
  const policy = deps.policy ?? (() => (policyCache as PolicyCache).get());
  const tracker = deps.tracker ?? new BurstTracker({ now });
  const blocked = deps.blocked ?? new BlockedLog(deps.db, { now });
  app.addHook('onClose', async () => blocked.close());

  const fileById = (id: number): FileRow | undefined =>
    deps.db
      .prepare(
        'SELECT f.id, f.jf_item_id, f.jf_source_id, f.file_name, f.nas_path, f.size, f.bitrate, f.subtitle_tracks, t.kind AS title_kind FROM media_files f JOIN titles t ON t.id = f.title_id WHERE f.id = ?',
      )
      .get(id) as FileRow | undefined;

  function refuse(req: FastifyRequest, reply: FastifyReply, ip: string, reason: BlockedReason): FastifyReply {
    blocked.add(ip, reason, req.headers['user-agent'], req.url);
    const r = REFUSAL[reason];
    return reply.code(r.status).header('Cache-Control', 'no-store').type('text/plain; charset=utf-8').send(r.text);
  }

  /** Checks 1 to 5. The row of the file when they pass, or the reply already sent. */
  function check(req: FastifyRequest, reply: FastifyReply, token: string, kinds: readonly GrantKind[]) {
    const ip = clientKey(req);
    const g = verifyGrant(deps.grantSecret, token, { now: Math.floor(now() / 1000), ip, kinds });
    if (!g.ok) return { done: refuse(req, reply, ip, g.reason) };
    // Kind f carries 0 (the file as it is) or 1 (converted to MP3); anything else was never issued.
    if (g.grant.kind === 'f' && g.grant.extra > 1) return { done: refuse(req, reply, ip, 'bad_grant') };
    const p = policy();
    if (isBlockedAgent(req.headers['user-agent'], p.blockedAgents)) return { done: refuse(req, reply, ip, 'blocked_agent') };
    if (p.maintenance) return { done: refuse(req, reply, ip, 'maintenance') };
    return { ip, grant: g.grant, policy: p };
  }

  // Route b: the playlist. Answered here (not by nginx): it is Jellyfin's, rewritten (contract 5.5).
  app.get<{ Params: { grant: string } }>('/s/:grant/index.m3u8', async (req, reply) => {
    const c = check(req, reply, req.params.grant, ['h']);
    if ('done' in c) return c.done;
    let text: string | null;
    try {
      text = deps.hls ? await deps.hls.playlist(c.grant.extra, c.grant.id, c.ip) : null;
    } catch (err) {
      req.log.warn({ err: err instanceof Error ? err.message : String(err) }, 'route b: playlist from Jellyfin failed');
      return reply.code(503).header('Cache-Control', 'no-store').type('text/plain; charset=utf-8').send('unavailable');
    }
    if (text === null) return refuse(req, reply, c.ip, 'not_found');
    const row = fileById(c.grant.id);
    deps.activity?.seen('play', c.ip, null, undefined, row ? watchedPlay(row) : false);
    return reply.code(200).header('Cache-Control', 'no-cache').type('application/vnd.apple.mpegurl').send(text);
  });

  // Route b: one segment, fetched by nginx from Jellyfin with the parameters of the session.
  app.get<{ Params: { grant: string; '*': string }; Querystring: Record<string, string> }>('/s/:grant/hls/*', async (req, reply) => {
    const c = check(req, reply, req.params.grant, ['h']);
    if ('done' in c) return c.done;
    const row = fileById(c.grant.id);
    const q = new URLSearchParams(req.url.includes('?') ? req.url.slice(req.url.indexOf('?') + 1) : '');
    const uri = row && deps.hls ? deps.hls.segment(c.grant.extra, c.grant.id, c.ip, req.params['*'], q) : null;
    if (!row || !uri) return refuse(req, reply, c.ip, 'not_found');
    const rate = streamRate(row.bitrate, c.policy.rate);
    // Segments are whole small files: the burst fills the buffer at the start only (first segment of the grant).
    const burst = req.method === 'HEAD' ? 0 : tracker.burst(req.params.grant, { start: 0, end: null }, { rate, burst: c.policy.rate.burstKb * 1024 });
    const contentType = /\.ts$/.test(req.params['*']) ? 'video/mp2t' : 'video/mp4';
    deps.activity?.seen('play', c.ip, null, undefined, watchedPlay(row));
    return reply.code(200).headers(accelHeaders({ uri, rate, burst, contentType })).send('');
  });

  // A text subtitle, converted by Jellyfin to the format asked for.
  app.get<{ Params: { grant: string; file: string } }>('/s/:grant/sub/:file', async (req, reply) => {
    const c = check(req, reply, req.params.grant, ['f', 'h']);
    if ('done' in c) return c.done;
    const m = SUB_FILE.exec(req.params.file);
    const row = m ? fileById(c.grant.id) : undefined;
    const index = m ? Number(m[1]) : -1;
    const track = row ? textSubtitle(row.subtitle_tracks, index) : false;
    if (!m || !row || !track) return refuse(req, reply, c.ip, 'not_found');
    const ext = m[2] as 'vtt' | 'srt';
    const uri = `/_jf/Videos/${row.jf_item_id}/${row.jf_source_id}/Subtitles/${index}/0/Stream.${ext}`;
    deps.activity?.seen('play', c.ip, null, undefined, watchedPlay(row));
    return reply.code(200).headers(accelHeaders({ uri, rate: 0, burst: 0, contentType: contentTypeFor(`x.${ext}`) })).send('');
  });

  // The file itself. The name after the grant is only for the player (a title and an extension) and
  // is not read. A wildcard, not a parameter: Fastify refuses parameters over 100 characters, and an
  // Arabic title is about 6 characters per letter once percent-encoded.
  app.get<{ Params: { grant: string; '*': string } }>('/s/:grant/*', async (req, reply) => {
    const c = check(req, reply, req.params.grant, ['f']);
    if ('done' in c) return c.done;
    const row = fileById(c.grant.id);
    if (!row) return refuse(req, reply, c.ip, 'not_found');

    const toMp3 = c.grant.extra === 1;
    const rate = streamRate(toMp3 ? MP3_BITRATE : row.bitrate, c.policy.rate);
    const burst =
      req.method === 'HEAD'
        ? 0
        : tracker.burst(req.params.grant, parseRange(req.headers.range, toMp3 ? null : row.size), { rate, burst: c.policy.rate.burstKb * 1024 });
    const uri = toMp3
      ? `/_jf/Audio/${row.jf_item_id}/stream.mp3?mediaSourceId=${row.jf_source_id}&audioCodec=mp3&audioBitRate=${MP3_BITRATE}&static=false`
      : ((row.nas_path ? nasAccelUri(row.nas_path, deps.nasHost) : null) ?? jfStaticUri(row.jf_item_id, row.jf_source_id));
    const contentType = toMp3 ? 'audio/mpeg' : contentTypeFor(row.file_name);
    // a file answer can last as long as the film: open until nginx logs its end (decision ن1)
    deps.activity?.seen('play', c.ip, requestIdOf(req.headers), undefined, watchedPlay(row, toMp3));
    return reply.code(200).headers(accelHeaders({ uri, rate, burst, contentType })).send('');
  });
}

/** true if the file has this subtitle track and it is text (image subtitles cannot become VTT or SRT). */
function textSubtitle(json: string, index: number): boolean {
  try {
    const list: unknown = JSON.parse(json);
    return Array.isArray(list) && list.some((s: { index?: unknown; text?: unknown }) => s?.index === index && s?.text === true);
  } catch {
    return false;
  }
}
