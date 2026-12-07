// T130.1 — A live playlist was asked (decisions ق-11.64, ق-11.74; contract 5.7).
//
// Live channels are served by nginx from the live folder alone: nothing reaches the backend. For
// the hidden treasure the backend must still know who watches, without trusting the phone, so the
// location of "/live/<name>.m3u8" mirrors every request here (deploy/nginx/sa7-dynamic-live.conf.tpl,
// "mirror /_sa7_live_seen"). nginx sends the copy and does not wait for it: the playlist is served
// whatever the backend answers, or if it is down.
//
//   GET /_sa7_live_seen   204, no body. The address is X-Real-IP, set by nginx from the one it saw.
//
// Not under /api/: a subscriber cannot ask it (nginx answers 404 for "/_" paths and the location is
// internal), and the backend listens on 127.0.0.1. It also refuses anything not from 127.0.0.1.
// nginx says which playlist was asked (X-Sa7-Live: the request's URI): only a channel of the portal's
// own folder that subscribers see counts, so asking for a playlist that is not there is watching
// nothing. Channels from an outside address (source_type 'url') never reach this nginx: they give no
// proof, and no treasure. Nothing is written: the address counts as watching for a moment
// (stats/watch.ts), and that is all.

import { isIPv4 } from 'node:net';
import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/db.js';
import { clientKey, normalizeIp } from '../lib/clientKey.js';
import type { WatchMeter } from './watch.js';

export const LIVE_SEEN_PATH = '/_sa7_live_seen';
/** The channels are read again after this long: a channel added or hidden counts within it. */
export const CHANNELS_TTL_MS = 30_000;
const PLAYLIST = /^\/live\/([A-Za-z0-9_-]+\.m3u8)(?:\?.*)?$/;

export function liveSeenRoutes(app: FastifyInstance, d: { db: Db; watch: WatchMeter; now?: () => number }): void {
  const now = d.now ?? Date.now;
  let names: Set<string> | null = null;
  let readAt = 0;
  const shown = (file: string): boolean => {
    if (!names || now() - readAt >= CHANNELS_TTL_MS) {
      names = new Set((d.db.prepare("SELECT source FROM channels WHERE source_type = 'local' AND visible = 1").all() as { source: string }[]).map((r) => r.source));
      readAt = now();
    }
    return names.has(file);
  };

  app.get(LIVE_SEEN_PATH, async (req, reply) => {
    // nginx is on this server: anything else is not a copy of a playlist
    if (normalizeIp(req.socket?.remoteAddress) !== '127.0.0.1') return reply.code(404).send();
    // nginx always sets X-Real-IP and X-Sa7-Live (sa7-dynamic-live.conf): without them it is not nginx's copy
    const asked = PLAYLIST.exec(String(req.headers['x-sa7-live'] ?? ''));
    if (asked && isIPv4(normalizeIp(String(req.headers['x-real-ip'] ?? ''))) && shown(asked[1] as string)) d.watch.saw(clientKey(req));
    return reply.code(204).header('Cache-Control', 'no-store').send();
  });
}
