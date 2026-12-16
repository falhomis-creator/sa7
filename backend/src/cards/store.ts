// T129.1 — The owner's side of the free cards (decision ق-11; data-model.md "013_free_cards"):
// the pools, the uploads, the numbers of the first tab and the winners' log.
//
// A card's number enters the database once (cards.code is UNIQUE): in any pool, for any match,
// given out or not (ق-11.5). An upload is looked at first and saved only when the owner says so
// (ق-11.6); both read the stock inside one transaction, so two uploads at once cannot both add the
// same card. Card numbers are never written to a log: the callers log row ids and counts (ق-11.24).

import { z } from 'zod';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import { yemenDay } from '../matches/time.js';
import type { WinMethod } from './claim.js';
import { isCode, parseCodes, SAMPLES_MAX, UPLOAD_MAX_CARDS } from './codes.js';
import { luckyAdmin, type LuckyAdmin } from './lucky.js';
import { predictAdmin, type PredictAdmin } from './predict.js';
import type { Running } from './downloaders.js';
import { raffleSummary, type RaffleSummary } from './raffle.js';
import { treasureAdmin, type TreasureAdmin } from './treasure.js';
import { readCardSettings, type CardSettings } from './settings.js';

export const POOL_NAME_MAX = 60;
export const LABEL_MAX = 120;
export const FILE_NAME_MAX = 200;
/** The upload's text: what nginx lets through (client_max_body_size 1m) less the rest of the body. */
export const TEXT_MAX = 1_000_000;
export const BATCHES_MAX = 200;
export const WINS_PAGE_MAX = 200;
export const METHODS: readonly WinMethod[] = ['lucky', 'treasure', 'prediction', 'raffle'];

function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) throw new AppError('VALIDATION', { details: Object.fromEntries(r.error.issues.map((i) => [i.path.join('.') || 'body', i.message])) });
  return r.data;
}
const tidy = (s: string): string => s.normalize('NFC').trim().replace(/\s+/g, ' ');
// eslint-disable-next-line no-control-regex
const CONTROL = /[\x00-\x1f\x7f]/;
const noPool = () => new AppError('NOT_FOUND', { message: 'هذه الفئة غير موجودة.' });

// ------------------------------------------------------------------ the pools
export interface Pool {
  id: number;
  name: string;
  sortOrder: number;
  archived: boolean;
  /** Free to be drawn. */
  available: number;
  /** Held for a match until it is settled (T129.5), or for a raffle until it is drawn (T141.1). */
  reserved: number;
  won: number;
  createdAt: number;
}

interface PoolRow {
  id: number;
  name: string;
  sort_order: number;
  archived: number;
  created_at: number;
  available: number;
  reserved: number;
  won: number;
}
const POOLS = `SELECT p.id, p.name, p.sort_order, p.archived, p.created_at,
    (SELECT COUNT(*) FROM cards c WHERE c.pool_id = p.id AND c.status = 'available') AS available,
    (SELECT COUNT(*) FROM cards c WHERE c.pool_id = p.id AND c.status = 'reserved') AS reserved,
    (SELECT COUNT(*) FROM cards c WHERE c.pool_id = p.id AND c.status = 'won') AS won
  FROM card_pools p`;
const toPool = (r: PoolRow): Pool => ({ id: r.id, name: r.name, sortOrder: r.sort_order, archived: r.archived === 1, available: r.available, reserved: r.reserved, won: r.won, createdAt: r.created_at });

/** In the owner's order, the archived ones last. */
export const listPools = (db: Db): Pool[] => (db.prepare(`${POOLS} ORDER BY p.archived, p.sort_order, p.id`).all() as unknown as PoolRow[]).map(toPool);

function getPool(db: Db, id: number): Pool {
  const r = db.prepare(`${POOLS} WHERE p.id = ?`).get(id) as PoolRow | undefined;
  if (!r) throw noPool();
  return toPool(r);
}

/** 1 to POOL_NAME_MAX characters on one line, not the name of another pool (whatever the case). */
function poolName(db: Db, raw: string, except: number | null): string {
  const name = tidy(raw);
  if ([...name].length < 1 || [...name].length > POOL_NAME_MAX || CONTROL.test(name)) throw new AppError('VALIDATION', { details: { name: `1 to ${POOL_NAME_MAX} characters` } });
  const other = db.prepare('SELECT id FROM card_pools WHERE name = ? AND id IS NOT ?').get(name, except);
  if (other) throw new AppError('VALIDATION', { message: 'توجد فئة بهذا الاسم.', details: { name: 'another pool has this name' } });
  return name;
}

export function createPool(db: Db, raw: unknown, nowS: number): Pool {
  const b = parse(z.object({ name: z.string() }).strict(), raw);
  return db.tx(() => {
    const name = poolName(db, b.name, null);
    const last = (db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS n FROM card_pools').get() as { n: number }).n;
    const r = db.prepare('INSERT INTO card_pools (name, sort_order, created_at) VALUES (?, ?, ?) RETURNING id').get(name, last + 1, nowS) as { id: number };
    return getPool(db, r.id);
  });
}

export function updatePool(db: Db, id: number, raw: unknown): Pool {
  const b = parse(z.object({ name: z.string().optional(), archived: z.boolean().optional() }).strict(), raw);
  return db.tx(() => {
    const cur = getPool(db, id);
    const name = b.name === undefined ? cur.name : poolName(db, b.name, id);
    db.prepare('UPDATE card_pools SET name = ?, archived = ? WHERE id = ?').run(name, (b.archived ?? cur.archived) ? 1 : 0, id);
    return getPool(db, id);
  });
}

/** The pools in the order given: every pool, each once. */
export function orderPools(db: Db, raw: unknown): Pool[] {
  const { ids } = parse(z.object({ ids: z.array(z.number().int().positive()).max(500) }).strict(), raw);
  return db.tx(() => {
    const have = (db.prepare('SELECT id FROM card_pools ORDER BY id').all() as { id: number }[]).map((r) => r.id);
    // as many ids as there are pools, and every pool among them: each once
    if (ids.length !== have.length || !have.every((id) => ids.includes(id))) throw new AppError('VALIDATION', { details: { ids: 'every pool, each once' } });
    const set = db.prepare('UPDATE card_pools SET sort_order = ? WHERE id = ?');
    ids.forEach((id, i) => set.run(i + 1, id));
    return listPools(db);
  });
}

/** A pool nothing was ever uploaded to. One with a history is archived instead: its winners' log stays readable. */
export function deletePool(db: Db, id: number): void {
  db.tx(() => {
    getPool(db, id);
    if (db.prepare('SELECT 1 FROM card_batches WHERE pool_id = ? LIMIT 1').get(id)) throw new AppError('CONFLICT', { message: 'رُفعت إلى هذه الفئة كروت من قبل: أرشفها بدل حذفها.' });
    db.prepare('DELETE FROM card_pools WHERE id = ?').run(id);
  });
}

// ------------------------------------------------------------------ the first tab
export interface Overview {
  /** The Yemen day "given today" counts. */
  today: string;
  totals: {
    /** Free in the pools that are not archived. */
    available: number;
    /** Held for matches and raffles: reserved from a pool, or a match's or a raffle's own cards not given yet. */
    reserved: number;
    wonToday: number;
    wonTotal: number;
  };
  pools: Pool[];
  settings: CardSettings;
  /** T129.3: the lucky hour, its settings and how it stands now. */
  lucky: LuckyAdmin;
  /** T129.4: the hidden treasure. */
  treasure: TreasureAdmin;
  /** T129.5: the match prediction. */
  predict: PredictAdmin;
  /** T141.2: the raffle. */
  raffle: RaffleSummary;
}

export function overview(db: Db, nowS: number, running: readonly Running[] = []): Overview {
  // first: a postponed match's round gives its cards back before they are counted
  const predict = predictAdmin(db, nowS);
  // and a raffle that closed is drawn, a daily one opened, before the cards are counted
  const raffle = raffleSummary(db, nowS);
  const today = yemenDay(nowS);
  const pools = listPools(db);
  const n = (sql: string, ...args: (string | number)[]) => (db.prepare(sql).get(...args) as { n: number }).n;
  return {
    today,
    totals: {
      available: pools.filter((p) => !p.archived).reduce((sum, p) => sum + p.available, 0),
      reserved: n("SELECT COUNT(*) AS n FROM cards WHERE status = 'reserved' OR (status = 'available' AND pool_id IS NULL)"),
      wonToday: n('SELECT COUNT(*) AS n FROM card_wins WHERE day = ?', today),
      wonTotal: n('SELECT COUNT(*) AS n FROM card_wins'),
    },
    pools,
    settings: readCardSettings(db),
    lucky: luckyAdmin(db, nowS),
    treasure: treasureAdmin(db, nowS, running),
    predict,
    raffle,
  };
}

// ------------------------------------------------------------------ uploads
export interface Batch {
  id: number;
  /** null: cards pasted for one match (T129.5) or for one raffle (T141.1). */
  pool: { id: number; name: string } | null;
  roundId: number | null;
  /** The raffle's round the cards were pasted for. */
  raffleRoundId: number | null;
  label: string | null;
  fileName: string | null;
  lines: number;
  added: number;
  duplicates: number;
  invalid: number;
  createdAt: number;
  createdBy: string | null;
  /** Of the cards it added: where they stand now. */
  available: number;
  reserved: number;
  won: number;
  /** Taken back by the owner while still free. */
  removed: number;
}

interface BatchRow {
  id: number;
  pool_id: number | null;
  pool_name: string | null;
  round_id: number | null;
  raffle_round_id: number | null;
  label: string | null;
  file_name: string | null;
  lines: number;
  added: number;
  duplicates: number;
  invalid: number;
  created_at: number;
  created_by: string | null;
  available: number;
  reserved: number;
  won: number;
}
const BATCHES = `SELECT b.id, b.pool_id, p.name AS pool_name, b.round_id, b.raffle_round_id, b.label, b.file_name, b.lines, b.added, b.duplicates, b.invalid, b.created_at, b.created_by,
    (SELECT COUNT(*) FROM cards c WHERE c.batch_id = b.id AND c.status = 'available') AS available,
    (SELECT COUNT(*) FROM cards c WHERE c.batch_id = b.id AND c.status = 'reserved') AS reserved,
    (SELECT COUNT(*) FROM cards c WHERE c.batch_id = b.id AND c.status = 'won') AS won
  FROM card_batches b LEFT JOIN card_pools p ON p.id = b.pool_id`;
const toBatch = (r: BatchRow): Batch => ({
  id: r.id,
  pool: r.pool_id === null ? null : { id: r.pool_id, name: r.pool_name ?? '' },
  roundId: r.round_id,
  raffleRoundId: r.raffle_round_id,
  label: r.label,
  fileName: r.file_name,
  lines: r.lines,
  added: r.added,
  duplicates: r.duplicates,
  invalid: r.invalid,
  createdAt: r.created_at,
  createdBy: r.created_by,
  available: r.available,
  reserved: r.reserved,
  won: r.won,
  removed: r.added - r.available - r.reserved - r.won,
});

/** The newest uploads first, of one pool or of all. */
export const listBatches = (db: Db, poolId: number | null): Batch[] =>
  (db.prepare(`${BATCHES} WHERE (?1 IS NULL OR b.pool_id = ?1) ORDER BY b.id DESC LIMIT ${BATCHES_MAX}`).all(poolId) as unknown as BatchRow[]).map(toBatch);

export interface UploadResult {
  committed: boolean;
  /** Lines that are not empty. */
  lines: number;
  /** New cards: what a save adds. */
  fresh: number;
  duplicates: { inFile: number; existing: number; /** The first cards that were uploaded before. */ samples: string[] };
  invalid: { count: number; samples: { line: number; text: string }[] };
  /** The upload as saved; null for a look. */
  batch: Batch | null;
}

const uploadBody = z
  .object({
    poolId: z.number().int().positive(),
    text: z.string().max(TEXT_MAX),
    label: z.string().nullable().optional(),
    fileName: z.string().nullable().optional(),
    commit: z.boolean(),
  })
  .strict();

/**
 * An upload into a pool. `commit: false` only counts (ق-11.6); `commit: true` saves the new cards
 * and the batch, and refuses when there is no new card. Counted again at the save: what the look
 * showed may have changed since.
 */
export function upload(db: Db, raw: unknown, nowS: number, admin: string | null): UploadResult {
  const b = parse(uploadBody, raw);
  const p = parseCodes(b.text);
  const details: Record<string, string> = {};
  const label = b.label ? tidy(b.label) || null : null;
  const fileName = b.fileName ? tidy(b.fileName) || null : null;
  if (label && ([...label].length > LABEL_MAX || CONTROL.test(label))) details.label = `${LABEL_MAX} characters at most`;
  if (fileName && ([...fileName].length > FILE_NAME_MAX || CONTROL.test(fileName))) details.fileName = `${FILE_NAME_MAX} characters at most`;
  if (p.lines === 0) details.text = 'no card: one card on each line';
  else if (p.codes.length > UPLOAD_MAX_CARDS) details.text = `${UPLOAD_MAX_CARDS} cards at most in one upload`;
  if (Object.keys(details).length) throw new AppError('VALIDATION', { details });

  return db.tx(() => {
    const pool = db.prepare('SELECT archived FROM card_pools WHERE id = ?').get(b.poolId) as { archived: number } | undefined;
    if (!pool) throw new AppError('VALIDATION', { message: 'هذه الفئة غير موجودة.', details: { poolId: 'no such pool' } });
    if (pool.archived === 1) throw new AppError('VALIDATION', { message: 'هذه الفئة مؤرشفة: أعدها أولاً أو اختر غيرها.', details: { poolId: 'archived' } });
    const there = db.prepare('SELECT 1 FROM cards WHERE code = ?');
    const fresh: string[] = [];
    const samples: string[] = [];
    let existing = 0;
    for (const code of p.codes) {
      if (!there.get(code)) fresh.push(code);
      else if (existing++ < SAMPLES_MAX) samples.push(code);
    }
    const out: UploadResult = {
      committed: false,
      lines: p.lines,
      fresh: fresh.length,
      duplicates: { inFile: p.repeated, existing, samples },
      invalid: { count: p.invalid, samples: p.invalidSamples },
      batch: null,
    };
    if (!b.commit) return out;
    if (fresh.length === 0) throw new AppError('VALIDATION', { message: 'لا كرت جديداً في هذا الملف: كل ما فيه رُفع من قبل أو غير صالح.', details: { text: 'no new card' } });
    const batch = db
      .prepare('INSERT INTO card_batches (pool_id, label, file_name, lines, added, duplicates, invalid, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id')
      .get(b.poolId, label, fileName, p.lines, fresh.length, p.repeated + existing, p.invalid, nowS, admin) as { id: number };
    const add = db.prepare('INSERT INTO cards (code, pool_id, batch_id) VALUES (?, ?, ?)');
    for (const code of fresh) add.run(code, b.poolId, batch.id);
    return { ...out, committed: true, batch: toBatch(db.prepare(`${BATCHES} WHERE b.id = ?`).get(batch.id) as unknown as BatchRow) };
  });
}

/**
 * Takes back the cards of an upload that are still free (a wrong file): they leave the database,
 * so the same numbers may be uploaded again. A card given out, or held for a match, stays.
 */
export function removeAvailable(db: Db, batchId: number): { removed: number; batch: Batch } {
  return db.tx(() => {
    const row = db.prepare('SELECT pool_id, raffle_round_id FROM card_batches WHERE id = ?').get(batchId) as { pool_id: number | null; raffle_round_id: number | null } | undefined;
    if (!row) throw new AppError('NOT_FOUND', { message: 'هذه الدفعة غير موجودة.' });
    // a match's own cards are looked after with the match (T129.5), a raffle's with the raffle (T141.1)
    if (row.pool_id === null) throw new AppError('CONFLICT', { message: row.raffle_round_id === null ? 'هذه كروت خاصة بمباراة: تُدار من صفحة المباراة.' : 'هذه كروت خاصة بقرعة: تُدار من القرعة نفسها.' });
    const removed = Number(db.prepare("DELETE FROM cards WHERE batch_id = ? AND status = 'available'").run(batchId).changes);
    return { removed, batch: toBatch(db.prepare(`${BATCHES} WHERE b.id = ?`).get(batchId) as unknown as BatchRow) };
  });
}

// ------------------------------------------------------------------ the winners
export interface WinRow {
  id: number;
  code: string;
  /** null: one of a match's own cards. */
  pool: { id: number; name: string } | null;
  method: WinMethod;
  roundId: number | null;
  /** T129.5: the match of a prediction's card, "الهلال × النصر". */
  match: string | null;
  /** T141.1: the raffle of a raffle's card, by the name the owner gave it, and its round. */
  raffle: string | null;
  raffleRoundId: number | null;
  ip: string;
  device: string;
  /** Tells two phones on one address apart; the first 6 characters of the browser's id. */
  deviceTag: string | null;
  wonAt: number;
}

interface WinDbRow {
  id: number;
  code: string;
  pool_id: number | null;
  pool_name: string | null;
  method: WinMethod;
  round_id: number | null;
  match: string | null;
  raffle: string | null;
  raffle_round_id: number | null;
  ip: string;
  device: string;
  device_id: string | null;
  won_at: number;
}
const MATCH_NAME = "r.home || ' × ' || r.away";
const WINS = `SELECT w.id, c.code, c.pool_id, p.name AS pool_name, w.method, w.round_id, ${MATCH_NAME} AS match, f.title AS raffle, w.raffle_round_id, w.ip, w.device, w.device_id, w.won_at
  FROM card_wins w JOIN cards c ON c.id = w.card_id LEFT JOIN card_pools p ON p.id = c.pool_id LEFT JOIN prediction_rounds r ON r.id = w.round_id
  LEFT JOIN raffle_rounds rr ON rr.id = w.raffle_round_id LEFT JOIN raffles f ON f.id = rr.raffle_id`;
const toWin = (r: WinDbRow): WinRow => ({
  id: r.id,
  code: r.code,
  pool: r.pool_id === null ? null : { id: r.pool_id, name: r.pool_name ?? '' },
  method: r.method,
  roundId: r.round_id,
  match: r.match,
  raffle: r.raffle,
  raffleRoundId: r.raffle_round_id,
  ip: r.ip,
  device: r.device,
  deviceTag: r.device_id === null ? null : r.device_id.slice(0, 6),
  wonAt: r.won_at,
});

export interface WinsQuery {
  day?: string | undefined;
  method?: string | undefined;
  pool?: string | undefined;
  ip?: string | undefined;
  offset?: string | undefined;
  limit?: string | undefined;
}

/** The winners, the newest first. Every filter is optional; a value that is not one is refused. */
export function listWins(db: Db, q: WinsQuery): { items: WinRow[]; total: number; offset: number; limit: number } {
  const details: Record<string, string> = {};
  const where: string[] = [];
  const args: (string | number)[] = [];
  const whole = (v: string | undefined, name: string, max: number): number | null => {
    if (v === undefined) return null;
    if (!/^\d{1,9}$/.test(v) || Number(v) > max) details[name] = `a whole number up to ${max}`;
    return Number(v);
  };
  if (q.day !== undefined) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(q.day)) details.day = 'YYYY-MM-DD';
    where.push('w.day = ?');
    args.push(q.day);
  }
  if (q.method !== undefined) {
    if (!(METHODS as readonly string[]).includes(q.method)) details.method = METHODS.join(', ');
    where.push('w.method = ?');
    args.push(q.method);
  }
  const pool = whole(q.pool, 'pool', 999_999_999);
  if (pool !== null) {
    where.push('c.pool_id = ?');
    args.push(pool);
  }
  if (q.ip !== undefined) {
    if (!/^[0-9a-fA-F.:]{2,45}$/.test(q.ip)) details.ip = 'an address';
    where.push('w.ip = ?');
    args.push(q.ip);
  }
  const offset = whole(q.offset, 'offset', 999_999_999) ?? 0;
  const asked = whole(q.limit, 'limit', 999_999_999) ?? 50;
  if (q.limit !== undefined && asked < 1) details.limit = 'at least 1';
  if (Object.keys(details).length) throw new AppError('VALIDATION', { details });
  const limit = Math.min(asked, WINS_PAGE_MAX);
  const cond = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = (db.prepare(`SELECT COUNT(*) AS n FROM card_wins w JOIN cards c ON c.id = w.card_id ${cond}`).get(...args) as { n: number }).n;
  const rows = db.prepare(`${WINS} ${cond} ORDER BY w.won_at DESC, w.id DESC LIMIT ? OFFSET ?`).all(...args, limit, offset) as unknown as WinDbRow[];
  return { items: rows.map(toWin), total, offset, limit };
}

export interface CardInfo {
  code: string;
  status: 'available' | 'reserved' | 'won';
  pool: { id: number; name: string } | null;
  roundId: number | null;
  /** T129.5: the match it is held for or was pasted for, "الهلال × النصر". */
  match: string | null;
  /** T141.1: the raffle it is held for or was pasted for, and its round. */
  raffle: string | null;
  raffleRoundId: number | null;
  batch: { id: number; label: string | null; fileName: string | null; createdAt: number };
  win: WinRow | null;
}

/** Where one card stands: for a subscriber who says a card did not work. The number comes in the body, never in a URL. */
export function findCard(db: Db, raw: unknown): CardInfo {
  const { code } = parse(z.object({ code: z.string() }).strict(), raw);
  const c = code.trim();
  if (!isCode(c)) throw new AppError('VALIDATION', { details: { code: 'a card as it was uploaded' } });
  const r = db
    .prepare(
      `SELECT c.id, c.code, c.status, c.pool_id, p.name AS pool_name, c.round_id, ${MATCH_NAME} AS match, f.title AS raffle, c.raffle_round_id, b.id AS batch_id, b.label, b.file_name, b.created_at
         FROM cards c JOIN card_batches b ON b.id = c.batch_id LEFT JOIN card_pools p ON p.id = c.pool_id LEFT JOIN prediction_rounds r ON r.id = c.round_id
         LEFT JOIN raffle_rounds rr ON rr.id = c.raffle_round_id LEFT JOIN raffles f ON f.id = rr.raffle_id WHERE c.code = ?`,
    )
    .get(c) as
    | { id: number; code: string; status: CardInfo['status']; pool_id: number | null; pool_name: string | null; round_id: number | null; match: string | null; raffle: string | null; raffle_round_id: number | null; batch_id: number; label: string | null; file_name: string | null; created_at: number }
    | undefined;
  if (!r) throw new AppError('NOT_FOUND', { message: 'هذا الكرت لم يُرفع إلى البوابة.' });
  const w = db.prepare(`${WINS} WHERE w.card_id = ?`).get(r.id) as WinDbRow | undefined;
  return {
    code: r.code,
    status: r.status,
    pool: r.pool_id === null ? null : { id: r.pool_id, name: r.pool_name ?? '' },
    roundId: r.round_id,
    match: r.match,
    raffle: r.raffle,
    raffleRoundId: r.raffle_round_id,
    batch: { id: r.batch_id, label: r.label, fileName: r.file_name, createdAt: r.created_at },
    win: w ? toWin(w) : null,
  };
}
