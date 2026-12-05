// T110 — The "تحميل" button's two requests (FR-1501, FR-1504, FR-1505; contract 3.12, 4, 5.2 to 5.4).
//
//   POST /api/download/{id}    { sourceId? } -> { url: "/dl/<grant>/<name>", name, sizeBytes, expiresInS }
//   GET  /dl/{grant}/{name}    the original file from the NAS, as an attachment named after the title
//
// {id} is what plays: a film, an episode, a clip or an audio file. The link is a grant of kind d for
// the asking address and that one file. A viewing grant (f) never opens /dl/, nor a d grant /s/.
//
// The permission is asked at both requests (downloads/permission.ts): when the link is issued, and
// again at EVERY request on it, so a download the owner turns off is refused at its next request,
// a resumed one included; a connection already open finishes what it began (ش5). Whatever the
// reason (unknown, hidden, not allowed, no file on the NAS), the answer is the 404 of a video that
// does not exist: nothing tells that downloads exist for others.
//
// The speed is computed at every request too (downloads/rate.ts) and sent in X-Accel-Limit-Rate,
// with no first burst. nginx reads the file through /_dln/, whose connections are counted in their
// own zone: a download takes nothing from the connections of watching.
//
// Download programs (IDM, ADM, 1DM...) are refused on /s/ and allowed here (owner's decision with
// T110): this is the path made for saving a file, one connection at a time and at the speed above,
// and they resume a cut download better than a phone's browser. So check 4 of contract 5.2 is not
// made on /dl/.
//
// Decision ق-01 (data-model "008_download_clients"):
//   - the button sends the phone's random id with its request ({ deviceId }): the client is found or
//     made (downloads/clients.ts), and download_links remembers that this link is its own
//   - a speed the owner set for that subscriber takes the place of the policy's, at the link and
//     again at every request on it, so it holds from the next request without any nginx reload
//   - what is remembered of the request (client, file, speed, how much was asked for) is what
//     "من يحمّل الآن" shows and what the day's totals are counted by

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { normalizeJellyfinId } from '../config.js';
import type { Db } from '../db/db.js';
import { clientKey } from '../lib/clientKey.js';
import { AppError } from '../lib/errors.js';
import { RateLimiter } from '../lib/rateLimit.js';
import { urlName } from '../playback/external.js';
import { issueGrant, verifyGrant } from '../playback/grants.js';
import { displayName, extOf, filesOf, findPlayable, nasFileCheck, type FileState } from '../playback/routes.js';
import { accelHeaders, contentTypeFor, dlAccelUri, downloadFileName } from '../stream/accel.js';
import { maintenanceError, REFUSAL, type StreamPolicy } from '../stream/authorize.js';
import type { BlockedLog, BlockedReason } from '../stream/blocked.js';
import { fileDownloadable } from './permission.js';
import { clientAsking, DEVICE_ID, limitRate, linkOwner, rememberLink, type Limit } from './clients.js';
import { choiceOf, downloadRate, downloadTtl, effectiveRate, RATE_COLUMNS, readDownloadSettings, type RateLevels } from './rate.js';
import { expectedBytes, requestIdOf, type Activity } from '../stats/now.js';

export interface DownloadDeps {
  db: Db;
  grantSecret: string;
  nasHost: string;
  policy: () => StreamPolicy;
  /** The one log of refused /s/ and /dl/ requests (stream/blocked.ts). */
  blocked: BlockedLog;
  fileCheck?: (nasPath: string) => Promise<FileState>;
  /** Milliseconds; injected by the tests. */
  now?: () => number;
  /** contract 1.6: 30 a minute per address. */
  limiter?: RateLimiter;
  /** T113: who is downloading now (stats/now.ts). */
  activity?: Activity;
}

interface Row extends RateLevels {
  file_name: string;
  container: string | null;
  nas_path: string;
  size: number | null;
  duration_s: number | null;
  episode_id: number | null;
  title_name: string;
  episode_name: string | null;
  episode_no: number | null;
  e_mode: string | null;
  e_value: number | null;
}

/** What nginx is told for one allowed file: where it is, how fast, under which name. */
export interface DownloadAnswer {
  uri: string;
  /** Bytes per second for one connection; 0 = no cap. */
  rate: number;
  /** "المسلسل - الحلقة 4.mkv" */
  name: string;
  /** The same without its extension, and the extension: for the cosmetic end of the URL. */
  title: string;
  ext: string;
  contentType: string;
  size: number | null;
  nasPath: string;
}

/**
 * The file if it may be downloaded NOW, with its speed now; null otherwise, whatever the reason.
 * Two reads by primary key: the permission (one rule, one place), then the file with its policy.
 * limit: the speed the owner set for the subscriber asking (ق-01); it takes the policy's place,
 * whether it is lower or higher.
 */
export function downloadAnswer(db: Db, fileId: number, nowS: number, nasHost: string, limit: Limit | null = null): DownloadAnswer | null {
  if (!fileDownloadable(db, fileId, nowS, nasHost)) return null;
  const r = db
    .prepare(
      `SELECT f.file_name, f.container, f.nas_path, f.size, f.duration_s, f.episode_id, t.name AS title_name, e.name AS episode_name, e.number AS episode_no,
              eo.download_rate_mode AS e_mode, eo.download_rate_value AS e_value, ${RATE_COLUMNS}
       FROM media_files f JOIN titles t ON t.id = f.title_id JOIN sections s ON s.id = t.section_id
       LEFT JOIN title_overrides o ON o.title_jf_id = t.jf_id
       LEFT JOIN episodes e ON e.id = f.episode_id LEFT JOIN episode_overrides eo ON eo.episode_jf_id = e.jf_id
       WHERE f.id = ?`,
    )
    .get(fileId) as Row | undefined;
  const uri = r ? dlAccelUri(r.nas_path, nasHost) : null;
  if (!r || !uri) return null;
  const settings = readDownloadSettings(db);
  const policy = effectiveRate(r, settings, r.episode_id === null ? undefined : choiceOf(r.e_mode, r.e_value));
  const title = displayName({ titleName: r.title_name, episodeId: r.episode_id, episodeName: r.episode_name, episodeNo: r.episode_no });
  const ext = extOf(r);
  return {
    uri,
    rate: limit ? limitRate(limit, settings) : downloadRate(policy, r, settings),
    name: downloadFileName(title, ext),
    title,
    ext,
    contentType: contentTypeFor(r.file_name),
    size: r.size,
    nasPath: r.nas_path,
  };
}

const bodySchema = z
  .object({
    sourceId: z.string().regex(/^[0-9a-f]{32}$/).nullable().default(null),
    // ق-01.1: the phone's random id; a page built before it sends none
    deviceId: z.string().regex(DEVICE_ID).nullable().default(null),
  })
  .strict();

export function downloadRoutes(app: FastifyInstance, d: DownloadDeps): void {
  const now = d.now ?? Date.now;
  const fileCheck = d.fileCheck ?? nasFileCheck();
  const limiter = d.limiter ?? new RateLimiter(30, { now });

  // The link.
  app.post<{ Params: { id: string } }>('/api/download/:id', async (req, reply) => {
    const ip = clientKey(req);
    const lim = limiter.hit(ip);
    if (!lim.ok) {
      reply.header('Retry-After', String(lim.retryAfterS));
      throw new AppError('RATE_LIMITED');
    }
    const policy = d.policy();
    if (policy.maintenance) throw maintenanceError(policy);
    const parsed = bodySchema.safeParse(req.body ?? {});
    if (!parsed.success) throw new AppError('VALIDATION', { details: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });

    const id = normalizeJellyfinId(req.params.id);
    const nowS = Math.floor(now() / 1000);
    const p = id ? findPlayable(d.db, id, nowS) : null;
    const files = p ? filesOf(d.db, p) : [];
    const file = parsed.data.sourceId === null ? files[0] : files.find((f) => f.jf_source_id === parsed.data.sourceId);
    // nothing is kept of someone who asks for what may not be downloaded
    if (!file || !downloadAnswer(d.db, file.id, nowS, d.nasHost)) throw new AppError('NOT_FOUND');
    // ق-01: who asks, and the speed the owner set for him, if any
    const who = clientAsking(d.db, { deviceId: parsed.data.deviceId, ip, userAgent: req.headers['user-agent'], nowS });
    const a = downloadAnswer(d.db, file.id, nowS, d.nasHost, who.limit);
    if (!a) throw new AppError('NOT_FOUND');

    // Still on the NAS? The same look as before a viewing (contract 3.9).
    const state = await fileCheck(a.nasPath);
    if (state === 'missing') throw new AppError('FILE_MISSING');
    if (state === 'down') throw new AppError('NAS_DOWN');

    const expiresInS = downloadTtl(a.size, a.rate);
    rememberLink(d.db, { ip, fileId: file.id, expiresAt: nowS + expiresInS, clientId: who.clientId });
    const grant = issueGrant(d.grantSecret, { kind: 'd', ip, expires: nowS + expiresInS, id: file.id, extra: 0 });
    return reply.send({ url: `/dl/${grant}/${urlName(a.title, a.ext)}`, name: a.name, sizeBytes: a.size, expiresInS });
  });

  function refuse(req: FastifyRequest, reply: FastifyReply, ip: string, reason: BlockedReason): FastifyReply {
    d.blocked.add(ip, reason, req.headers['user-agent'], req.url);
    const r = REFUSAL[reason];
    return reply.code(r.status).header('Cache-Control', 'no-store').type('text/plain; charset=utf-8').send(r.text);
  }

  // The file. The name after the grant is only what a program shows while it downloads; it is not read.
  app.get<{ Params: { grant: string; '*': string } }>('/dl/:grant/*', async (req, reply) => {
    const ip = clientKey(req);
    const nowS = Math.floor(now() / 1000);
    const g = verifyGrant(d.grantSecret, req.params.grant, { now: nowS, ip, kinds: ['d'] });
    if (!g.ok) return refuse(req, reply, ip, g.reason);
    // A d grant always carries 0; anything else was never issued.
    if (g.grant.extra !== 0) return refuse(req, reply, ip, 'bad_grant');
    if (d.policy().maintenance) return refuse(req, reply, ip, 'maintenance');
    // ق-01: whose link this is, and the speed the owner set for him now
    const who = linkOwner(d.db, { ip, fileId: g.grant.id, expiresAt: g.grant.expires, nowS });
    const a = downloadAnswer(d.db, g.grant.id, nowS, d.nasHost, who.limit);
    if (!a) return refuse(req, reply, ip, 'not_found');
    const range = req.headers.range;
    d.activity?.seen('download', ip, requestIdOf(req.headers), { clientId: who.clientId, fileId: g.grant.id, rate: a.rate, expect: expectedBytes(Array.isArray(range) ? range[0] : range, a.size) });
    return reply.code(200).headers(accelHeaders({ uri: a.uri, rate: a.rate, burst: 0, contentType: a.contentType, downloadName: a.name })).send('');
  });
}
