// T033 — Self-check of the video path, for deploy\verify\verify-foundation.ps1 only.
//
// Answers exactly like a real grant will (contract 5.3), for a catalogued file, so the check can
// prove on the real server what Phase 0 could not: nginx reads an Arabic-named NAS file through
// X-Accel-Redirect, keeps the speed from X-Accel-Limit-Rate, gives the first burst from X-Sa7-Burst
// in /_nas/ and /_jf/, and limits connections per address.
//
// From the server itself only (nginx also allows 127.0.0.1 only on /s/_probe/); anyone else gets
// a plain 404, as if the route did not exist. Reads the catalogue, changes nothing.
//
//   GET /s/_probe/file              -> JSON about one file: Arabic name with a space, 16 MB or more
//   GET /s/_probe/nas/:source?rate=&burst=   -> X-Accel-Redirect to /_nas/...
//   GET /s/_probe/jf/:source?rate=&burst=    -> X-Accel-Redirect to /_jf/Videos/.../stream

import type { FastifyInstance, FastifyReply } from 'fastify';
import type { Db } from '../db/db.js';
import { isFromServer } from '../lib/clientKey.js';
import { accelHeaders, contentTypeFor, jfStaticUri, nasAccelUri } from '../stream/accel.js';

interface Row {
  jf_source_id: string;
  jf_item_id: string;
  file_name: string;
  nas_path: string;
  size: number;
}

const ARABIC = /[\u0600-\u06FF]/;
const MIN_SIZE = 16 * 1024 * 1024;
const SOURCE = /^[0-9a-f]{32}$/;

function num(v: unknown, max: number): number | null {
  if (v === undefined) return 0;
  if (typeof v !== 'string' || !/^[0-9]{1,10}$/.test(v)) return null;
  const n = Number(v);
  return n <= max ? n : null;
}

export function probeRoutes(app: FastifyInstance, deps: { db: Db; nasHost: string }): void {
  const notFound = (reply: FastifyReply) => reply.code(404).type('text/plain; charset=utf-8').send('not found');

  app.get('/s/_probe/file', async (req, reply) => {
    if (!isFromServer(req)) return notFound(reply);
    const rows = deps.db
      .prepare('SELECT jf_source_id, jf_item_id, file_name, nas_path, size FROM media_files WHERE nas_path IS NOT NULL AND size >= ? ORDER BY id LIMIT 5000')
      .all(MIN_SIZE) as unknown as Row[];
    const usable = rows.filter((r) => nasAccelUri(r.nas_path, deps.nasHost) !== null);
    const pick = usable.find((r) => ARABIC.test(r.nas_path) && r.nas_path.includes(' ')) ?? usable.find((r) => ARABIC.test(r.nas_path)) ?? usable[0];
    if (!pick) return reply.code(404).send({ error: { code: 'NOT_FOUND', message: 'no catalogued NAS file of 16 MB or more' } });
    return reply.header('Cache-Control', 'no-store').send({
      source: pick.jf_source_id,
      item: pick.jf_item_id,
      fileName: pick.file_name,
      nasPath: pick.nas_path,
      size: pick.size,
      arabic: ARABIC.test(pick.nas_path),
    });
  });

  app.get<{ Params: { route: string; source: string }; Querystring: Record<string, string> }>('/s/_probe/:route/:source', async (req, reply) => {
    if (!isFromServer(req)) return notFound(reply);
    const { route, source } = req.params;
    const rate = num(req.query.rate, 1_000_000_000);
    const burst = num(req.query.burst, 1_000_000_000);
    if ((route !== 'nas' && route !== 'jf') || !SOURCE.test(source) || rate === null || burst === null) return notFound(reply);
    const row = deps.db.prepare('SELECT jf_source_id, jf_item_id, file_name, nas_path, size FROM media_files WHERE jf_source_id = ?').get(source) as
      | Row
      | undefined;
    if (!row) return notFound(reply);
    const uri = route === 'nas' ? nasAccelUri(row.nas_path ?? '', deps.nasHost) : jfStaticUri(row.jf_item_id, row.jf_source_id);
    if (!uri) return notFound(reply);
    return reply.headers(accelHeaders({ uri, rate, burst, contentType: contentTypeFor(row.file_name) })).code(200).send('');
  });
}
