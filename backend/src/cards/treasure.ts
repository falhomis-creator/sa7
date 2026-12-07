// T129.4 — "الكنز المخفي" (decisions ق-11.15, ق-11.16, ق-11.41 to ق-11.46; contract 3.12 and 6.11),
// for watchers only since T130.1 (FR-1613; decisions ق-11.62 to ق-11.77).
//
// A subscriber who plays something from the portal (a film, an episode, a clip, a song, a live
// channel) for `seconds` may get a box when they leave the player: the phone asks for a roll then.
// The server decides, and does not take the phone's word for the watching: it asks the watch meter
// (stats/watch.ts), fed by the /s/ answers the backend let through and by nginx's copies of the live
// playlists, how long this address has watched since its last roll. Not enough: no box, and the
// credit is kept. Enough: the credit is spent (one roll per `seconds` watched, a box or not), then
// no box for a downloader left out (cards/downloaders.ts, T130.1), none when this person could not
// get a card anyway (the pool empty, the day's cap or the treasure's own share reached, the repeat
// rule), and otherwise a chance of `chance` in a hundred. A box comes with a ticket signed by the
// server, bound to this address and this phone, good for two minutes and once. Opening it draws
// through claimCard (cards/claim.ts) like any draw. The ticket holds no card: the stock may run out
// before it is opened.
//
// So a script that asks for rolls wins no more than a person who watches: the credit is the
// server's, the chance is the server's, and without a ticket of its own there is nothing to open.
// The look tells a downloader left out that they are, and until when, with the owner's message
// (ق-11.69): the one answer that says why there is no box.
// What the server remembers of opened tickets lives in memory and a restart forgets it, as does the
// watching. With SA7_GRANT_SECRET the key outlives a restart, so a ticket of the last two minutes
// still opens after one, even one that was opened before it: the repeat rule (one card per person
// for days) is then what stops a second card. Without the secret the key is new and no older ticket opens.

import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { Db } from '../db/db.js';
import { yemenDay, yemenDayRange } from '../matches/time.js';
import { isIntIn, readSetting } from '../settings/read.js';
import { REGISTRY } from '../settings/registry.js';
import { WatchMeter } from '../stats/watch.js';
import { claimCard, earlierDraw, type Person, type Refusal, type WinMethod } from './claim.js';
import { excludedCounts, excludedUntil, type Running } from './downloaders.js';
import { offerProblem, poolView, type OfferProblem } from './offer.js';
import { readCardSettings } from './settings.js';

const DAY_S = 86_400;
/** How long a box stays and can be opened. */
export const TICKET_S = 120;
/**
 * The server's watching may be this much shorter than the phone's: the player starts before the
 * first answer reaches the backend, and a live playlist is asked every few seconds (ق-11.73).
 */
export const WATCH_SLACK_S = 10;

const iso = (s: number): string => new Date(s * 1000).toISOString().replace('.000Z', 'Z');

export const DEFAULT_NOTE = 'شاهد فيلماً أو حلقة أو قناة مباشرة، وقد تظهر لك «هدية المشاهدة» عند خروجك من المشغّل: صندوق فيه كرت مجاني.';
export const DEFAULT_DL_NOTE = 'هدية المشاهدة متوقفة مؤقتاً لهذا الجهاز لأن تحميله تجاوز الحد. تعود تلقائياً بعد انتهاء المدة.';

export interface TreasureSettings {
  enabled: boolean;
  /** «مدة المشاهدة»: seconds watched before a roll (ق-11.62). */
  seconds: number;
  /** In a hundred. */
  chance: number;
  /** The treasure's own share of a Yemen day; 0: the general cap alone. */
  daily: number;
  poolId: number | null;
  /** T130.1: downloaders are left out (ق-11.66). */
  dlBlock: boolean;
  /** Gigabytes in any 24 hours in a row. */
  dlGb: number;
  /** Hours left out. */
  dlHours: number;
  /** The owner's texts as stored ('' = not shown). */
  note: string;
  dlNote: string;
}

const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isPoolId = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 1 && (v as number) <= 999_999_999;

const isHalves = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0.5 && v <= 1000 && Number.isInteger(v * 2);
/** A text as the registry stores it (trimmed, one form of each letter), or the default when it would refuse it. */
function readText(db: Db, key: 'cards.treasure.note' | 'cards.treasure.dl_note', fallback: string): string {
  const raw = readSetting<unknown>(db, key, fallback, (v): v is unknown => typeof v === 'string');
  const r = REGISTRY.get(key)?.check(raw);
  return r?.ok && typeof r.value === 'string' ? r.value : fallback;
}

export function readTreasureSettings(db: Db): TreasureSettings {
  return {
    enabled: readSetting(db, 'cards.treasure.enabled', false, isBool),
    seconds: readSetting(db, 'cards.treasure.seconds', 120, isIntIn(10, 3600)),
    chance: readSetting(db, 'cards.treasure.chance', 20, isIntIn(1, 100)),
    daily: readSetting(db, 'cards.treasure.daily', 0, isIntIn(0, 100_000)),
    poolId: readSetting<number | null>(db, 'cards.treasure.pool', null, (v): v is number | null => isPoolId(v)),
    dlBlock: readSetting(db, 'cards.treasure.dl_block', true, isBool),
    dlGb: readSetting(db, 'cards.treasure.dl_gb', 2, isHalves),
    dlHours: readSetting(db, 'cards.treasure.dl_hours', 24, isIntIn(1, 168)),
    note: readText(db, 'cards.treasure.note', DEFAULT_NOTE),
    dlNote: readText(db, 'cards.treasure.dl_note', DEFAULT_DL_NOTE),
  };
}

/** When this person stops being left out for downloading (seconds); null when not left out or the rule is off. */
export function treasureExcludedUntil(db: Db, s: TreasureSettings, who: Person, nowS: number, running: readonly Running[] = []): number | null {
  if (!s.dlBlock) return null;
  return excludedUntil(db, who, { gb: s.dlGb, hours: s.dlHours }, readCardSettings(db).repeatBy, nowS, running);
}

/** What a phone needs: nothing while the treasure is not offered; otherwise the watching asked and the owner's texts. */
export type TreasureLook =
  | { status: 'hidden' }
  | { status: 'active'; seconds: number; note: string | null; excluded: null | { until: string; untilInS: number; note: string | null } };

export function treasureLook(db: Db, who: Person, nowS: number, running: readonly Running[] = []): TreasureLook {
  const s = readTreasureSettings(db);
  if (offerProblem(db, s.enabled, s.poolId)) return { status: 'hidden' };
  const until = treasureExcludedUntil(db, s, who, nowS, running);
  return {
    status: 'active',
    seconds: s.seconds,
    note: s.note || null,
    excluded: until === null ? null : { until: iso(until), untilInS: until - nowS, note: s.dlNote || null },
  };
}

const count = (db: Db, sql: string, ...args: (string | number)[]): number => (db.prepare(sql).get(...args) as { n: number }).n;

/** Why a box would give this person nothing now; null when it could give a card. */
export type NoBox = 'stock' | 'daily_cap' | 'share' | 'repeat';

export function noBoxReason(db: Db, s: TreasureSettings, who: Person, nowS: number): NoBox | null {
  if (count(db, "SELECT COUNT(*) AS n FROM cards WHERE pool_id = ? AND status = 'available'", s.poolId ?? 0) === 0) return 'stock';
  const c = readCardSettings(db);
  if (c.dailyCap > 0 && count(db, "SELECT COUNT(*) AS n FROM card_wins WHERE day = ? AND method IN ('lucky', 'treasure')", yemenDay(nowS)) >= c.dailyCap) return 'daily_cap';
  if (s.daily > 0 && count(db, "SELECT COUNT(*) AS n FROM card_wins WHERE method = 'treasure' AND won_at >= ?", yemenDayRange(nowS).from) >= s.daily) return 'share';
  if (c.repeatBlock && earlierDraw(db, who, nowS - c.repeatDays * DAY_S + 1, c.repeatBy, null)) return 'repeat';
  return null;
}


/** `expiresInS`: the box's life from now, for a phone whose own clock may be wrong. */
export type RollAnswer = { box: false } | { box: true; ticket: string; expiresAt: string; expiresInS: number };

export type TreasureRefusal = 'closed' | 'bad_ticket' | 'expired' | 'used' | 'downloads' | Exclude<Refusal, 'disabled' | 'no_pool'>;
export interface Earlier {
  code: string | null;
  method: WinMethod;
  wonAt: string;
}
export type OpenAnswer = { ok: true; card: { code: string; wonAt: string } } | { ok: false; reason: TreasureRefusal; earlier: Earlier | null; againAt: string | null };

const TICKET = /^(\d{10})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/;

/**
 * The server's side of the treasure: the watching of each address (the meter it is given), and the
 * tickets already opened. One per backend.
 */
export class TreasureDesk {
  private readonly key: Buffer;
  private readonly random: () => number;
  /** T130.1: how long each address watched (stats/watch.ts; Activity's in the backend). */
  readonly watch: WatchMeter;
  /** T130.1: the downloads going on now, for the limit (ق-11.75). */
  readonly running: () => readonly Running[];
  /** The nonce of each opened ticket -> when the ticket expires. */
  private readonly used = new Map<string, number>();
  private lastSweep = 0;

  /**
   * `secret`: SA7_GRANT_SECRET when the backend has it (the key is derived from it, for this use
   * alone); otherwise a random key for the life of the process. `random`: 0 <= x < 1, for tests.
   * `watch`: the meter the stream routes feed; a meter of its own (nothing watched) otherwise.
   */
  constructor(o: { secret?: string; random?: () => number; watch?: WatchMeter; running?: () => readonly Running[] } = {}) {
    this.key = createHmac('sha256', o.secret ?? randomBytes(32).toString('hex')).update('sa7 treasure ticket v1').digest();
    this.random = o.random ?? (() => randomInt(1_000_000) / 1_000_000);
    this.watch = o.watch ?? new WatchMeter();
    this.running = o.running ?? (() => []);
  }

  /** The look of GET /api/cards/treasure, with the downloads going on now. */
  look(db: Db, who: Person, nowS: number): TreasureLook {
    return treasureLook(db, who, nowS, this.running());
  }

  private sign(expiresAt: number, nonce: string, who: Person): string {
    return createHmac('sha256', this.key).update(`${expiresAt}.${nonce}.${who.ip}.${who.deviceId ?? ''}`).digest('base64url');
  }

  private sweep(nowS: number): void {
    if (nowS - this.lastSweep < 60) return;
    this.lastSweep = nowS;
    for (const [k, t] of this.used) if (t < nowS) this.used.delete(k);
  }

  /** A roll: a box with its ticket, or nothing (the same answer whatever the reason). */
  roll(db: Db, who: Person, nowS: number): RollAnswer {
    this.sweep(nowS);
    const s = readTreasureSettings(db);
    if (offerProblem(db, s.enabled, s.poolId)) return { box: false };
    // watched here, by the server's evidence (ق-11.63, ق-11.73): not enough keeps the credit
    if (this.watch.watchedS(who.ip) < s.seconds - WATCH_SLACK_S) return { box: false };
    this.watch.spend(who.ip);
    if (treasureExcludedUntil(db, s, who, nowS, this.running()) !== null) return { box: false };
    if (noBoxReason(db, s, who, nowS)) return { box: false };
    if (this.random() * 100 >= s.chance) return { box: false };
    const expiresAt = nowS + TICKET_S;
    const nonce = randomBytes(16).toString('base64url');
    return { box: true, ticket: `${expiresAt}.${nonce}.${this.sign(expiresAt, nonce, who)}`, expiresAt: iso(expiresAt), expiresInS: TICKET_S };
  }

  /** Opening a box: the ticket checked and spent, then a draw like any other. */
  open(db: Db, who: Person, ticket: string, nowS: number): OpenAnswer {
    this.sweep(nowS);
    const no = (reason: TreasureRefusal): OpenAnswer => ({ ok: false, reason, earlier: null, againAt: null });
    const m = TICKET.exec(ticket);
    if (!m) return no('bad_ticket');
    const [, exp, nonce, sig] = m as unknown as [string, string, string, string];
    const want = Buffer.from(this.sign(Number(exp), nonce, who));
    const got = Buffer.from(sig);
    // signed by this server for this address and this phone, or nothing
    if (want.length !== got.length || !timingSafeEqual(want, got)) return no('bad_ticket');
    if (Number(exp) < nowS) return no('expired');
    if (this.used.has(nonce)) return no('used');
    this.used.set(nonce, Number(exp));

    const s = readTreasureSettings(db);
    if (offerProblem(db, s.enabled, s.poolId)) return no('closed');
    // a downloader left out since the box appeared (ق-11.69)
    const until = treasureExcludedUntil(db, s, who, nowS, this.running());
    if (until !== null) return { ok: false, reason: 'downloads', earlier: null, againAt: iso(until) };
    const r = claimCard(db, { method: 'treasure', poolId: s.poolId, who, nowS, ...(s.daily > 0 ? { quota: { max: s.daily, sinceS: yemenDayRange(nowS).from } } : {}) });
    if (r.ok) return { ok: true, card: { code: r.win.code, wonAt: iso(r.win.wonAt) } };
    if (r.reason === 'disabled' || r.reason === 'no_pool') return no('closed');
    return {
      ok: false,
      reason: r.reason,
      earlier: r.earlier ? { code: r.earlier.code, method: r.earlier.method, wonAt: iso(r.earlier.wonAt) } : null,
      againAt: r.againAt === null ? null : iso(r.againAt),
    };
  }
}

// ------------------------------------------------------------------ the owner's view
export interface TreasureAdmin {
  settings: TreasureSettings;
  pool: { id: number; name: string; available: number; archived: boolean } | null;
  problem: OfferProblem | null;
  /** Treasure cards given today (Yemen day). */
  givenToday: number;
  /** Why a box can give nothing to anyone now (the pool empty, the day's cap or the treasure's share reached). */
  stopped: Exclude<NoBox, 'repeat'> | null;
  /** T130.1: left out now for downloading (ق-11.77); zeros when the rule is off. */
  excluded: { devices: number; addresses: number };
}

export function treasureAdmin(db: Db, nowS: number, running: readonly Running[] = []): TreasureAdmin {
  const s = readTreasureSettings(db);
  const problem = offerProblem(db, s.enabled, s.poolId);
  // nobody's repeat rule: an address that never drew
  const why = problem ? null : noBoxReason(db, s, { ip: '', deviceId: null, device: 'other' }, nowS);
  return {
    settings: s,
    pool: poolView(db, s.poolId),
    problem,
    givenToday: count(db, "SELECT COUNT(*) AS n FROM card_wins WHERE method = 'treasure' AND day = ?", yemenDay(nowS)),
    stopped: why === 'repeat' ? null : why,
    excluded: s.dlBlock ? excludedCounts(db, { gb: s.dlGb, hours: s.dlHours }, nowS, running) : { devices: 0, addresses: 0 },
  };
}
