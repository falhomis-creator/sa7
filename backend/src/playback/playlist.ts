// T088 — GET /api/playlist/{seasonId}.m3u (contract 3.11, FR-602): an episode opened in VLC comes
// with the rest of its season, so VLC goes on to the next episode by itself.
//
// The list is fetched by VLC itself, from the phone, so each line carries a fresh f grant for
// the address that asks (contract 4): the first version of each episode, as /api/play would
// give it, with the episode's own name. Its subtitle, chosen as /api/play chooses it when nothing
// is asked (an Arabic text track for a foreign-language episode), goes with it as an
// #EXTVLCOPT:sub-file line. The grants last what is left of the season plus two hours, at most
// 24 hours (contract 4.2). Nothing is asked of the NAS: an episode whose file has gone answers
// 404 at its own line and VLC moves on.

import type { FastifyInstance } from 'fastify';
import { VISIBLE_JOINS, VISIBLE_SQL } from '../catalog/visibility.js';
import { normalizeJellyfinId } from '../config.js';
import type { Db } from '../db/db.js';
import { clientKey } from '../lib/clientKey.js';
import { AppError } from '../lib/errors.js';
import type { RateLimiter } from '../lib/rateLimit.js';
import { maintenanceError } from '../stream/authorize.js';
import { pickAudio, pickSubtitle, playFileFromRow, type MediaFileColumns } from './decide.js';
import { isSafeHost, urlName } from './external.js';
import { issueGrant, playlistTtl } from './grants.js';
import { displayName, extOf, fileTitle, type Playable, type PlayDeps } from './routes.js';

/** Where the list of a season is, from a given episode. */
export const playlistPath = (seasonJf: string, fromJf: string | null): string => `/api/playlist/${seasonJf}.m3u${fromJf ? `?from=${fromJf}` : ''}`;

/** An episode whose length is not known counts as this long for the grants' lifetime. */
const UNKNOWN_LENGTH_S = 3600;
const FILE = /^([0-9a-fA-F-]{32,36})\.m3u$/;

interface Row extends MediaFileColumns {
  ejf: string;
  ename: string;
  enumber: number | null;
  sort_key: number;
  eruntime: number | null;
  tid: number;
  tjf: string;
  tname: string;
  fid: number;
  file_name: string;
  duration_s: number | null;
}

/** The season's episodes that have a file, in the order of the series; null when the season is not shown. */
function seasonEpisodes(db: Db, seasonJf: string, nowS: number): Row[] | null {
  const season = db
    .prepare(`SELECT se.id FROM titles t ${VISIBLE_JOINS} JOIN seasons se ON se.title_id = t.id WHERE se.jf_id = ? AND ${VISIBLE_SQL}`)
    .get(seasonJf, nowS) as { id: number } | undefined;
  if (!season) return null;
  return db
    .prepare(
      `SELECT e.jf_id AS ejf, e.name AS ename, e.number AS enumber, e.sort_key, e.runtime_s AS eruntime,
              t.id AS tid, t.jf_id AS tjf, t.name AS tname,
              f.id AS fid, f.file_name, f.duration_s, f.container, f.video_codec, f.bit_depth, f.streams_known, f.audio_tracks, f.subtitle_tracks
       FROM episodes e JOIN titles t ON t.id = e.title_id
       JOIN media_files f ON f.id = (SELECT m.id FROM media_files m WHERE m.episode_id = e.id ORDER BY m.version_index LIMIT 1)
       WHERE e.season_id = ?
       ORDER BY e.sort_key`,
    )
    .all(season.id) as unknown as Row[];
}

/** One line of text: no line breaks or other control characters from a name. */
const oneLine = (s: string): string => [...s].map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? ' ' : c)).join('').trim();

export function playlistRoutes(app: FastifyInstance, d: PlayDeps & { now: () => number; limiter: RateLimiter }): void {
  app.get<{ Params: { file: string }; Querystring: { from?: string } }>('/api/playlist/:file', async (req, reply) => {
    const ip = clientKey(req);
    const lim = d.limiter.hit(ip);
    if (!lim.ok) {
      reply.header('Retry-After', String(lim.retryAfterS));
      throw new AppError('RATE_LIMITED');
    }
    const policy = d.policy();
    if (policy.maintenance) throw maintenanceError(policy);
    const host = req.headers.host;
    if (!isSafeHost(host)) throw new AppError('BAD_REQUEST');

    const m = FILE.exec(req.params.file);
    const seasonJf = m?.[1] ? normalizeJellyfinId(m[1]) : null;
    const fromRaw = typeof req.query.from === 'string' ? req.query.from : null;
    const fromJf = fromRaw === null ? null : normalizeJellyfinId(fromRaw);
    if (!seasonJf || (fromRaw !== null && !fromJf)) throw new AppError('NOT_FOUND');

    const nowS = Math.floor(d.now() / 1000);
    const all = seasonEpisodes(d.db, seasonJf, nowS);
    const start = fromJf === null ? 0 : (all?.findIndex((r) => r.ejf === fromJf) ?? -1);
    if (!all || start < 0) throw new AppError('NOT_FOUND');
    const rows = all.slice(start);
    if (rows.length === 0) throw new AppError('NOT_FOUND');

    const totalS = rows.reduce((sum, r) => sum + (r.duration_s ?? r.eruntime ?? UNKNOWN_LENGTH_S), 0);
    const expires = nowS + playlistTtl(totalS);
    const lines = ['#EXTM3U'];
    for (const r of rows) {
      const p: Playable = {
        titleId: r.tid, titleJf: r.tjf, titleName: r.tname, kind: 'series', runtime: r.eruntime,
        // displayName and fileTitle tell an episode by episodeId being set; its value is not used
        episodeId: 0, episodeJf: r.ejf, episodeName: r.ename, seasonNo: null, episodeNo: r.enumber, sortKey: r.sort_key, seasonJf,
      };
      const grant = issueGrant(d.grantSecret, { kind: 'f', ip, expires, id: r.fid, extra: 0 });
      const file = playFileFromRow(r, 'series');
      const sub = pickSubtitle(file, null, pickAudio(file, null));
      const length = r.duration_s ?? r.eruntime;
      lines.push(`#EXTINF:${length !== null ? Math.round(length) : -1},${oneLine(displayName(p))}`);
      if (sub?.text) lines.push(`#EXTVLCOPT:sub-file=http://${host}/s/${grant}/sub/${sub.index}.srt`);
      lines.push(`http://${host}/s/${grant}/${urlName(fileTitle(p), extOf(r))}`);
    }
    return reply
      // Cache-Control: no-store, as every /api/ answer (app.ts): the grants inside are this address's
      .header('Content-Type', 'audio/x-mpegurl; charset=utf-8')
      .send(`${lines.join('\n')}\n`);
  });
}
