// T129.3 — The subscriber's routes of the free cards (contract 3.12; decision ق-11.34):
//
//   GET  /api/cards/lucky         the lucky hour: hidden, waiting (with its opening and the
//                                 server's time), open (what is left), or ended; and this
//                                 person's card when there is one
//   POST /api/cards/lucky/draw    { deviceId } -> 201 { result: { ok: true, card }, state }
//                                              or 200 { result: { ok: false, reason, ... }, state }
//   GET  /api/cards/treasure      T129.4: hidden, or what the phone counts (pages, seconds)
//   POST /api/cards/treasure/roll { deviceId } -> { box: false } or { box: true, ticket, expiresAt }
//   POST /api/cards/treasure/open { deviceId, ticket } -> 201 { result: { ok: true, card } }
//                                              or 200 { result: { ok: false, reason, ... } }
//
// Who asks: the address nginx saw (lib/clientKey.ts) and the random id the browser keeps
// (device/store.ts deviceId(), ق-01.1). The id goes in the body of the draw, and in the header
// X-Sa7-Device of the look (a GET has no body): never in the address, which nginx writes in its
// log (ق-11.24). The card's number is in the answer to its owner only, and is never logged.
// A draw is limited to 30 a minute per address (as a play or a download), the look to 300; the
// treasure's roll and open to 30 each (the server paces the rolls itself, cards/treasure.ts).

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import { DEVICE_ID, deviceOfAgent } from '../downloads/clients.js';
import { clientKey } from '../lib/clientKey.js';
import { AppError } from '../lib/errors.js';
import { RateLimiter } from '../lib/rateLimit.js';
import { maintenanceError, type StreamPolicy } from '../stream/authorize.js';
import type { Person } from './claim.js';
import { luckyDraw, luckyState } from './lucky.js';
import { TreasureDesk, treasureLook } from './treasure.js';

export const DEVICE_HEADER = 'x-sa7-device';

export interface CardRouteDeps {
  db: Db;
  policy: () => StreamPolicy;
  now?: () => number;
  /** 300 a minute per address for the look, 30 for the draw (contract 1.6). */
  readLimiter?: RateLimiter;
  drawLimiter?: RateLimiter;
  /** T129.4: the treasure's rolls and tickets; a new one by default. */
  treasure?: TreasureDesk;
}

const drawBody = z.object({ deviceId: z.string().regex(DEVICE_ID).nullable().default(null) }).strict();
const openBody = z.object({ deviceId: z.string().regex(DEVICE_ID).nullable().default(null), ticket: z.string().max(200) }).strict();

function person(req: FastifyRequest, deviceId: string | null): Person {
  return { ip: clientKey(req), deviceId, device: deviceOfAgent(req.headers['user-agent']) };
}

export function cardRoutes(app: FastifyInstance, d: CardRouteDeps): void {
  const now = d.now ?? Date.now;
  const nowS = () => Math.floor(now() / 1000);
  const reads = d.readLimiter ?? new RateLimiter(300, { now });
  const draws = d.drawLimiter ?? new RateLimiter(30, { now });
  const guard = (limiter: RateLimiter, req: FastifyRequest, reply: FastifyReply) => {
    const lim = limiter.hit(clientKey(req));
    if (!lim.ok) {
      reply.header('Retry-After', String(lim.retryAfterS));
      throw new AppError('RATE_LIMITED');
    }
    if (d.policy().maintenance) throw maintenanceError(d.policy());
  };

  app.get('/api/cards/lucky', async (req, reply) => {
    guard(reads, req, reply);
    const h = req.headers[DEVICE_HEADER];
    const raw = Array.isArray(h) ? h[0] : h;
    // a header that is not an id is no id: the look never fails for it
    return luckyState(d.db, nowS(), person(req, raw && DEVICE_ID.test(raw) ? raw : null));
  });

  app.post('/api/cards/lucky/draw', async (req, reply) => {
    guard(draws, req, reply);
    const body = drawBody.safeParse(req.body ?? {});
    if (!body.success) throw new AppError('VALIDATION', { details: { deviceId: 'the id this browser keeps, or null' } });
    const who = person(req, body.data.deviceId);
    const t = nowS();
    const result = luckyDraw(d.db, who, t);
    if (result.ok) req.log.info({ method: 'lucky', device: who.device }, 'free card won');
    return reply.code(result.ok ? 201 : 200).send({ result, state: luckyState(d.db, t, who) });
  });

  // ---------------------------------------------------------------- the hidden treasure
  const desk = d.treasure ?? new TreasureDesk();
  const rolls = new RateLimiter(30, { now });
  const opens = new RateLimiter(30, { now });

  app.get('/api/cards/treasure', async (req, reply) => {
    guard(reads, req, reply);
    return treasureLook(d.db);
  });

  app.post('/api/cards/treasure/roll', async (req, reply) => {
    guard(rolls, req, reply);
    const body = drawBody.safeParse(req.body ?? {});
    if (!body.success) throw new AppError('VALIDATION', { details: { deviceId: 'the id this browser keeps, or null' } });
    return desk.roll(d.db, person(req, body.data.deviceId), nowS());
  });

  app.post('/api/cards/treasure/open', async (req, reply) => {
    guard(opens, req, reply);
    const body = openBody.safeParse(req.body ?? {});
    if (!body.success) throw new AppError('VALIDATION', { details: { body: '{ deviceId, ticket }' } });
    const who = person(req, body.data.deviceId);
    const result = desk.open(d.db, who, body.data.ticket, nowS());
    if (result.ok) req.log.info({ method: 'treasure', device: who.device }, 'free card won');
    return reply.code(result.ok ? 201 : 200).send({ result });
  });
}
