// T129.1 — The owner's routes of "الكروت المجانية" (FR-1612; contract 6.11; decision ق-11).
//
//   GET    /api/admin/cards                          the first tab: totals, the pools with their stock, the settings
//   POST   /api/admin/cards/pools                    { name } 201
//   PUT    /api/admin/cards/pools/order              { ids }: every pool, in the order wanted
//   PUT    /api/admin/cards/pools/{id}               { name?, archived? }
//   DELETE /api/admin/cards/pools/{id}               a pool nothing was ever uploaded to  204
//   POST   /api/admin/cards/upload                   { poolId, text, label?, fileName?, commit }:
//                                                    commit false counts only; true saves  201
//   GET    /api/admin/cards/batches?pool=            the uploads, the newest first
//   DELETE /api/admin/cards/batches/{id}/available   takes back the cards of an upload that are still free
//   GET    /api/admin/cards/wins?day=&method=&pool=&ip=&offset=&limit=   the winners' log
//   POST   /api/admin/cards/find                     { code }: where one card stands
// T129.5, the match prediction:
//   GET    /api/admin/cards/rounds                   the rounds, open and the last closed, and the matches to open
//   POST   /api/admin/cards/rounds                   { matchId, kind, poolId, winners, commit } or
//                                                    { matchId, kind, cards, commit }: 201 when saved
//   PUT    /api/admin/cards/rounds/{id}              { kind?, winners?, draw? } before the kickoff; { note } at any time
//   POST   /api/admin/cards/rounds/{id}/cards        { cards, commit }: more of its own cards, before the kickoff
//   POST   /api/admin/cards/rounds/{id}/preview      { home, away }: how many win, each prize of the match
//   POST   /api/admin/cards/rounds/{id}/settle       { home, away }: approves the result and gives the cards of every prize of the match
//   POST   /api/admin/cards/rounds/{id}/cancel       before the cards are given
//   POST   /api/admin/cards/rounds/{id}/leftover     { action: move, poolId } or { action: delete }
//   GET    /api/admin/cards/rounds/{id}/predictions  T134: a prize's predictions with their names
//   PUT    /api/admin/cards/predictions/{id}         T134: { shownName?, hidden? }: a name corrected or hidden
// T141.1, the raffle (cards/raffle.ts):
//   GET    /api/admin/cards/raffles                    the raffles, their rounds, what needs the owner
//   POST   /api/admin/cards/raffles                    { title, note?, repeat, draw, perWinner?, hotspot?, commit } with
//                                                      { poolId, winners } or { cards }, and { openAt?, closeAt } (once) or
//                                                      { openTime, closeTime } (daily): 201 when saved
//   PUT    /api/admin/cards/raffles/{id}               { title?, note?, draw?, hotspot? }; a daily one also
//                                                      { status?, winners?, perWinner?, poolId?, openTime?, closeTime? }
//   POST   /api/admin/cards/raffle-rounds/{id}/draw    «اسحب الآن»: at once, among those who entered so far
//   POST   /api/admin/cards/raffle-rounds/{id}/cancel  before the draw
//   PUT    /api/admin/cards/raffle-rounds/{id}         { winnersHours } or { hideWinners: true }, after the draw
//   POST   /api/admin/cards/raffle-rounds/{id}/leftover { action: move, poolId } or { action: delete }
//   GET    /api/admin/cards/raffle-rounds/{id}/entries who entered, with their names
//   PUT    /api/admin/cards/raffle-entries/{id}        { shownName?, hidden? }: a name corrected or hidden
// The switches (cards.enabled, cards.daily_cap, cards.repeat_block, cards.repeat_days,
// cards.repeat_by) are settings: PUT /api/admin/settings, written in settings_audit.
// The guard of /api/admin/* (admin/auth.ts) holds for all of them: from the server only, a session,
// X-Sa7-Admin on changes. A card's number never travels in a URL and is never logged (ق-11.24).

import type { FastifyInstance } from 'fastify';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import type { Running } from './downloaders.js';
import { addRoundCards, cancelRound, changePredictionName, changeRound, createRound, leftover, previewResult, roundPredictions, roundsAdmin, settleRound, type Lottery } from './predict.js';
import { cancelRaffleRound, changeEntryName, changeRaffle, changeRaffleRound, createRaffle, drawRound, raffleEntries, raffleLeftover, rafflesAdmin } from './raffle.js';
import { createPool, deletePool, findCard, listBatches, listPools, listWins, orderPools, overview, removeAvailable, TEXT_MAX, updatePool, upload, type WinsQuery } from './store.js';

export interface CardAdminDeps {
  db: Db;
  now?: () => number;
  /** T130.1: the downloads going on now, for the treasure's «المستثنون الآن». */
  running?: () => readonly Running[];
  /** T131.2: the predictions' lottery (crypto.randomInt unless a test fixes it). */
  lottery?: Lottery;
}

/** The whole body of an upload: its text, with room for JSON's escapes and the other fields. */
export const UPLOAD_BODY_MAX = TEXT_MAX + 48 * 1024;

const idParam = (v: string, what: string): number => {
  if (!/^\d{1,9}$/.test(v)) throw new AppError('NOT_FOUND', { message: `${what} غير موجودة.` });
  return Number(v);
};

export function cardAdminRoutes(app: FastifyInstance, d: CardAdminDeps): void {
  const now = d.now ?? Date.now;
  const nowS = () => Math.floor(now() / 1000);
  const { db } = d;
  const who = (req: { admin?: { username: string } | undefined }) => req.admin?.username ?? null;

  app.get('/api/admin/cards', async () => overview(db, nowS(), d.running?.() ?? []));

  app.post('/api/admin/cards/pools', async (req, reply) => {
    const p = createPool(db, req.body, nowS());
    req.log.info({ admin: who(req), pool: p.id }, 'card pool created');
    return reply.code(201).send(p);
  });
  app.put('/api/admin/cards/pools/order', async (req) => ({ items: orderPools(db, req.body) }));
  app.put<{ Params: { id: string } }>('/api/admin/cards/pools/:id', async (req) => {
    const p = updatePool(db, idParam(req.params.id, 'هذه الفئة'), req.body);
    req.log.info({ admin: who(req), pool: p.id, archived: p.archived }, 'card pool changed');
    return p;
  });
  app.delete<{ Params: { id: string } }>('/api/admin/cards/pools/:id', async (req, reply) => {
    const id = idParam(req.params.id, 'هذه الفئة');
    deletePool(db, id);
    req.log.info({ admin: who(req), pool: id }, 'card pool deleted');
    return reply.code(204).send();
  });

  app.post('/api/admin/cards/upload', { bodyLimit: UPLOAD_BODY_MAX }, async (req, reply) => {
    const r = upload(db, req.body, nowS(), who(req));
    if (!r.committed) return r;
    req.log.info({ admin: who(req), batch: r.batch?.id, pool: r.batch?.pool?.id, added: r.fresh, duplicates: r.duplicates.inFile + r.duplicates.existing, invalid: r.invalid.count }, 'cards uploaded');
    return reply.code(201).send(r);
  });

  app.get<{ Querystring: { pool?: string } }>('/api/admin/cards/batches', async (req) => {
    const raw = req.query.pool;
    if (raw !== undefined && !/^\d{1,9}$/.test(raw)) throw new AppError('VALIDATION', { details: { pool: 'a pool id' } });
    return { items: listBatches(db, raw === undefined ? null : Number(raw)), pools: listPools(db) };
  });
  app.delete<{ Params: { id: string } }>('/api/admin/cards/batches/:id/available', async (req) => {
    const r = removeAvailable(db, idParam(req.params.id, 'هذه الدفعة'));
    req.log.info({ admin: who(req), batch: r.batch.id, removed: r.removed }, 'free cards of an upload removed');
    return r;
  });

  app.get<{ Querystring: WinsQuery }>('/api/admin/cards/wins', async (req) => {
    const { day, method, pool, ip, offset, limit, ...rest } = req.query as WinsQuery & Record<string, string>;
    const unknown = Object.keys(rest);
    if (unknown.length) throw new AppError('VALIDATION', { details: Object.fromEntries(unknown.map((k) => [k, 'not a filter of this list'])) });
    return listWins(db, { day, method, pool, ip, offset, limit });
  });

  app.post('/api/admin/cards/find', async (req) => findCard(db, req.body));

  // ---------------------------------------------------------------- the match prediction
  const round = (v: string) => idParam(v, 'هذه الجولة');
  app.get('/api/admin/cards/rounds', async () => roundsAdmin(db, nowS()));
  app.post('/api/admin/cards/rounds', { bodyLimit: UPLOAD_BODY_MAX }, async (req, reply) => {
    const r = createRound(db, req.body, nowS(), who(req));
    // a look has no round; a save always has one
    if (!r.round) return r;
    req.log.info({ admin: who(req), round: r.round.id, match: r.round.matchId, kind: r.round.kind, draw: r.round.draw, pool: r.round.pool?.id ?? null, winners: r.round.winners, per: r.round.perWinner }, 'prediction round opened');
    return reply.code(201).send(r);
  });
  app.put<{ Params: { id: string } }>('/api/admin/cards/rounds/:id', async (req) => {
    const r = changeRound(db, round(req.params.id), req.body, nowS());
    req.log.info({ admin: who(req), round: r.id, kind: r.kind, winners: r.winners, per: r.perWinner, draw: r.draw, winnersUntil: r.winnersUntil }, 'prediction round changed');
    return r;
  });
  app.post<{ Params: { id: string } }>('/api/admin/cards/rounds/:id/cards', { bodyLimit: UPLOAD_BODY_MAX }, async (req) => {
    const r = addRoundCards(db, round(req.params.id), req.body, nowS(), who(req));
    if (r.committed) req.log.info({ admin: who(req), round: r.round.id, added: r.look.fresh, winners: r.round.winners }, 'prediction cards added');
    return r;
  });
  app.post<{ Params: { id: string } }>('/api/admin/cards/rounds/:id/preview', async (req) => previewResult(db, round(req.params.id), req.body, nowS()));
  app.post<{ Params: { id: string } }>('/api/admin/cards/rounds/:id/settle', async (req) => {
    const r = settleRound(db, round(req.params.id), req.body, nowS(), who(req), d.lottery);
    for (const t of r.rounds) req.log.info({ admin: who(req), round: t.round.id, kind: t.round.kind, draw: t.round.draw, per: t.round.perWinner, winners: t.winners, given: t.given, returned: t.returned, leftover: t.leftover }, 'prediction round settled');
    return r;
  });
  app.post<{ Params: { id: string } }>('/api/admin/cards/rounds/:id/cancel', async (req) => {
    const r = cancelRound(db, round(req.params.id), nowS(), who(req));
    req.log.info({ admin: who(req), round: r.id }, 'prediction round cancelled');
    return r;
  });
  app.post<{ Params: { id: string } }>('/api/admin/cards/rounds/:id/leftover', async (req) => {
    const r = leftover(db, round(req.params.id), req.body, nowS());
    req.log.info({ admin: who(req), round: r.round.id, moved: r.moved, deleted: r.deleted }, 'prediction leftover cards');
    return r;
  });
  // T134: the predictions with their names; a name corrected or hidden (the name itself is not logged)
  app.get<{ Params: { id: string } }>('/api/admin/cards/rounds/:id/predictions', async (req) => roundPredictions(db, round(req.params.id)));
  app.put<{ Params: { id: string } }>('/api/admin/cards/predictions/:id', async (req) => {
    const r = changePredictionName(db, idParam(req.params.id, 'هذا التوقع'), req.body);
    req.log.info({ admin: who(req), prediction: r.predictionId, corrected: r.shownName !== null, hidden: r.hidden }, 'prediction name changed');
    return r;
  });

  // ---------------------------------------------------------------- the raffle (T141.1)
  const raffle = (v: string) => idParam(v, 'هذه القرعة');
  const raffleRound = (v: string) => idParam(v, 'هذه الجولة');
  app.get('/api/admin/cards/raffles', async () => rafflesAdmin(db, nowS()));
  app.post('/api/admin/cards/raffles', { bodyLimit: UPLOAD_BODY_MAX }, async (req, reply) => {
    const r = createRaffle(db, req.body, nowS(), who(req));
    // a look has no raffle; a save always has one
    if (!r.raffle) return r;
    req.log.info({ admin: who(req), raffle: r.raffle.id, repeat: r.raffle.repeat, draw: r.raffle.draw, pool: r.raffle.pool?.id ?? null, winners: r.raffle.winners, per: r.raffle.perWinner }, 'raffle opened');
    return reply.code(201).send(r);
  });
  app.put<{ Params: { id: string } }>('/api/admin/cards/raffles/:id', async (req) => {
    const r = changeRaffle(db, raffle(req.params.id), req.body, nowS());
    req.log.info({ admin: who(req), raffle: r.id, status: r.status, draw: r.draw, winners: r.winners, per: r.perWinner, pool: r.pool?.id ?? null }, 'raffle changed');
    return r;
  });
  app.post<{ Params: { id: string } }>('/api/admin/cards/raffle-rounds/:id/draw', async (req) => {
    const r = drawRound(db, raffleRound(req.params.id), nowS(), who(req), d.lottery);
    req.log.info({ admin: who(req), round: r.result.roundId, entrants: r.result.entrants, eligible: r.result.eligible, excluded: r.result.excluded, winners: r.result.winners, given: r.result.given, returned: r.result.returned, leftover: r.result.leftover }, 'raffle drawn');
    return r;
  });
  app.post<{ Params: { id: string } }>('/api/admin/cards/raffle-rounds/:id/cancel', async (req) => {
    const r = cancelRaffleRound(db, raffleRound(req.params.id), nowS(), who(req));
    req.log.info({ admin: who(req), round: r.round.id, returned: r.returned }, 'raffle cancelled');
    return r;
  });
  app.put<{ Params: { id: string } }>('/api/admin/cards/raffle-rounds/:id', async (req) => {
    const r = changeRaffleRound(db, raffleRound(req.params.id), req.body, nowS());
    req.log.info({ admin: who(req), round: r.id, winnersUntil: r.winnersUntil }, 'raffle winners shown until');
    return r;
  });
  app.post<{ Params: { id: string } }>('/api/admin/cards/raffle-rounds/:id/leftover', async (req) => {
    const r = raffleLeftover(db, raffleRound(req.params.id), req.body, nowS());
    req.log.info({ admin: who(req), round: r.round.id, moved: r.moved, deleted: r.deleted }, 'raffle leftover cards');
    return r;
  });
  app.get<{ Params: { id: string } }>('/api/admin/cards/raffle-rounds/:id/entries', async (req) => raffleEntries(db, raffleRound(req.params.id)));
  app.put<{ Params: { id: string } }>('/api/admin/cards/raffle-entries/:id', async (req) => {
    const r = changeEntryName(db, idParam(req.params.id, 'هذا التسجيل'), req.body);
    req.log.info({ admin: who(req), entry: r.entryId, corrected: r.shownName !== null, hidden: r.hidden }, 'raffle name changed');
    return r;
  });
}
