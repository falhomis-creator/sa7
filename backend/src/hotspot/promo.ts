// T135.1 — «نافذة الهوتسبوت» (FR-1617; decision ق-12): what the MikroTik hotspot pages of the
// Sanaa network show around the card's sign-in (a thin line in login.html, the window in
// alogin.html, a line in status.html), read from one small public file.
//
// The backend writes <root>\data\public\hotspot-promo.json; nginx serves it as it is at
// GET /api/public/hotspot-promo (deploy/nginx/nginx.conf), with CORS for the hotspot's own pages
// and a short cache. No request reaches Node or SQLite: the answer takes milliseconds, holds while
// the backend restarts, and thousands of sign-ins after a power cut cost nothing (ق-12.1).
//
// When it is written: at start, every 30 seconds (a match closes at its kickoff, the day's word
// "اليوم" turns into a date), and at once after any change the owner saves under /api/admin/ (app.ts
// pokes it). It is written only when its text changed, through a temporary file and a rename, so
// nginx never serves half a file (ق-12.2).
//
// What it says, and nothing more (ق-12.3): the owner's switch and general text, and one item per
// match open for predictions whose kickoff has not come, the nearest first, at most ITEMS_MAX: the
// two teams, the competition and the time on the Yemen clock, the owner's text for the match (or
// his general text over the predictions), the moment it closes, and the link into the portal.
// Never how many predicted, how many cards or pools, how the cards are drawn (ق-11.99), the
// winners, or a row id: the item's key is a hash of the match, for "shown already" on the phone.
//
// T141.3 (ق-11.116, ق-11.135): and one item per raffle whose registration is open and that the
// owner chose to show here (raffles.hotspot), at most RAFFLES_MAX: its name, «يُغلق التسجيل اليوم
// 9:00 م», his announcement as he wrote it, the moment the registration closes, and the link to
// the portal's «القرعة» card. Never how many entered, the prize's cards or their pool, the winners,
// or a row id. Matches and raffles together are the nearest to close first, ITEMS_MAX at most, and
// neither kind hides the other entirely: the first line of login.html is the nearest of all.
// Every text is plain text: the hotspot page puts it in with textContent, never as HTML.
//
// The pages themselves (T135.2) keep a fixed address of the portal and accept only paths from
// here: a portal taken over could still not send a phone anywhere else, nor touch the card's form.

import { createHash } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/db.js';
import { readMaintenance } from '../admin/maintenance.js';
import { predictProblem, readPredictNote, refreshRounds } from '../cards/predict.js';
import { raffleProblem } from '../cards/raffle.js';
import { currentValue } from '../settings/save.js';

/** The format's version: the hotspot pages skip what they do not know (T135.2). */
export const PROMO_VERSION = 1;
/** Seconds a phone (and the hotspot's proxy) may keep the answer: nginx's Cache-Control too. */
export const PROMO_TTL_S = 15;
/** The most items in one answer, and the most matches among them. */
export const ITEMS_MAX = 3;
/** The most raffles among them (T141.3). */
export const RAFFLES_MAX = 2;
/** Rebuilt this often (milliseconds) besides the owner's changes. */
export const REFRESH_MS = 30_000;
/** The path nginx answers, and the file under <root>\data it serves. */
export const PROMO_PATH = '/api/public/hotspot-promo';
export const PROMO_FILE = path.join('public', 'hotspot-promo.json');
/** Where the link of a prediction takes the phone: the portal's home, at «توقّع واربح» (PredictCard). */
export const PREDICT_PATH = '/?src=hs#predict';
export const PREDICT_LABEL = 'توقّع الآن';
/** Where the link of a raffle takes the phone: the portal's home, at «القرعة» (RaffleCard). */
export const RAFFLE_PATH = '/?src=hs#raffle';
export const RAFFLE_LABEL = 'سجّل في القرعة';

export type PromoPage = 'login' | 'alogin' | 'status';
export interface PromoItem {
  /** A hash of the match or of the raffle's round: the same while it is open, for "shown already" on the phone (cap). */
  key: string;
  kind: 'predict' | 'raffle';
  /** The hotspot pages that show it. */
  where: PromoPage[];
  /** «الهلال × النصر»; a raffle's name. */
  title: string;
  /** «دوري روشن السعودي · اليوم 9:00 م»; «يُغلق التسجيل اليوم 9:00 م». */
  sub: string;
  /** The owner's text for the match, or his general text over the predictions; a raffle's announcement; null: none. */
  body: string | null;
  /** Unix seconds: the item is not shown from then on (the kickoff; the registration's close), by the phone's clock too. */
  until: number;
  /** Unix seconds the page counts down to (the same moment). */
  countdownTo: number;
  /** Hours before the window of alogin.html shows this item again on the same phone; 0: every sign-in. */
  cap: number;
  /** A path of the portal (never an address): the page puts its own fixed address before it. */
  cta: { label: string; path: string };
}
export interface Promo {
  v: number;
  ttl: number;
  /** false: the owner turned the window off, or the portal is in maintenance: the pages show nothing. */
  on: boolean;
  /** The owner's general text for the window (hotspot.promo.note); null when empty. */
  note: string | null;
  items: PromoItem[];
}

export interface HotspotSettings {
  enabled: boolean;
  note: string;
  capHours: number;
}

/** hotspot.promo.*: exactly what the registry lets through (settings-registry.test.ts). */
export function readHotspotSettings(db: Db): HotspotSettings {
  return {
    enabled: currentValue(db, 'hotspot.promo.enabled') === true,
    note: String(currentValue(db, 'hotspot.promo.note') ?? ''),
    capHours: Number(currentValue(db, 'hotspot.promo.cap_hours') ?? 0),
  };
}

// ------------------------------------------------------------------ the Yemen clock, in words
const YEMEN_OFFSET_S = 3 * 3600;
const MONTHS = ['يناير', 'فبراير', 'مارس', 'أبريل', 'مايو', 'يونيو', 'يوليو', 'أغسطس', 'سبتمبر', 'أكتوبر', 'نوفمبر', 'ديسمبر'];
const wall = (s: number) => new Date((s + YEMEN_OFFSET_S) * 1000);
const dayOf = (s: number) => wall(s).toISOString().slice(0, 10);

/** «اليوم 9:00 م», «غداً 9:00 م» or «12 ديسمبر 9:00 م»: as the portal's card says it (lib/cardTime.ts whenText). */
export function whenWords(atS: number, nowS: number): string {
  const w = wall(atS);
  const h = w.getUTCHours();
  const time = `${h % 12 === 0 ? 12 : h % 12}:${String(w.getUTCMinutes()).padStart(2, '0')} ${h < 12 ? 'ص' : 'م'}`;
  const day = dayOf(atS);
  if (day === dayOf(nowS)) return `اليوم ${time}`;
  if (day === dayOf(nowS + 86_400)) return `غداً ${time}`;
  return `${w.getUTCDate()} ${MONTHS[w.getUTCMonth()] as string} ${time}`;
}

// ------------------------------------------------------------------ the answer
interface OpenMatch {
  provider: string;
  provider_match_id: string;
  competition: string;
  home: string;
  away: string;
  kickoff_at: number;
  note: string | null;
}

const keyOf = (m: Pick<OpenMatch, 'provider' | 'provider_match_id'>): string =>
  `p-${createHash('sha256').update(`sa7-hotspot\u0000${m.provider}\u0000${m.provider_match_id}`).digest('hex').slice(0, 12)}`;

/** What the hotspot pages are told now. */
export function buildPromo(db: Db, nowS: number): Promo {
  const s = readHotspotSettings(db);
  const off: Promo = { v: PROMO_VERSION, ttl: PROMO_TTL_S, on: false, note: null, items: [] };
  if (!s.enabled || readMaintenance(db).enabled) return off;
  const items: PromoItem[] = [];
  if (predictProblem(db) === null) {
    // a match postponed or cancelled cancels its rounds; the names follow the matches card
    refreshRounds(db, nowS);
    const general = readPredictNote(db);
    const rows = db
      .prepare(
        `SELECT provider, provider_match_id, MIN(kickoff_at) AS kickoff_at, MIN(competition) AS competition, MIN(home) AS home, MIN(away) AS away, MAX(note) AS note
           FROM prediction_rounds WHERE status = 'open' AND kickoff_at > ?
          GROUP BY provider, provider_match_id ORDER BY MIN(kickoff_at), MIN(id) LIMIT ?`,
      )
      .all(nowS, ITEMS_MAX) as unknown as OpenMatch[];
    for (const m of rows)
      items.push({
        key: keyOf(m),
        kind: 'predict',
        where: ['login', 'alogin', 'status'],
        title: `${m.home} × ${m.away}`,
        sub: m.competition ? `${m.competition} · ${whenWords(m.kickoff_at, nowS)}` : whenWords(m.kickoff_at, nowS),
        body: m.note ?? general,
        until: m.kickoff_at,
        countdownTo: m.kickoff_at,
        cap: s.capHours,
        cta: { label: PREDICT_LABEL, path: PREDICT_PATH },
      });
  }
  const raffles: PromoItem[] = [];
  if (raffleProblem(db) === null) {
    // only a registration that is open now: the clock opens and closes the rounds (RaffleClock), this only reads them
    const rows = db
      .prepare(
        `SELECT r.id, r.close_at, f.title, f.note FROM raffle_rounds r JOIN raffles f ON f.id = r.raffle_id
          WHERE r.status = 'open' AND r.open_at <= ?1 AND r.close_at > ?1 AND f.hotspot = 1
          ORDER BY r.close_at, r.id LIMIT ?2`,
      )
      .all(nowS, RAFFLES_MAX) as unknown as { id: number; close_at: number; title: string; note: string | null }[];
    for (const r of rows)
      raffles.push({
        key: raffleKey(r.id),
        kind: 'raffle',
        where: ['login', 'alogin', 'status'],
        title: r.title,
        sub: `يُغلق التسجيل ${whenWords(r.close_at, nowS)}`,
        body: r.note,
        until: r.close_at,
        countdownTo: r.close_at,
        cap: s.capHours,
        cta: { label: RAFFLE_LABEL, path: RAFFLE_PATH },
      });
  }
  return { v: PROMO_VERSION, ttl: PROMO_TTL_S, on: true, note: s.note || null, items: nearest(items, raffles) };
}

const raffleKey = (roundId: number): string => `r-${createHash('sha256').update(`sa7-hotspot\u0000raffle\u0000${roundId}`).digest('hex').slice(0, 12)}`;

/**
 * The matches and the raffles together, the nearest to close first, ITEMS_MAX at most. Three
 * matches that close before the day's raffle would hide it: the nearest raffle then takes the last
 * place (it closes after them, so the order holds). The raffles are fewer than ITEMS_MAX, so a
 * match is never hidden by them.
 */
function nearest(matches: PromoItem[], raffles: PromoItem[]): PromoItem[] {
  const out = [...matches, ...raffles].sort((a, b) => a.until - b.until).slice(0, ITEMS_MAX);
  const first = raffles[0];
  if (first && !out.some((i) => i.kind === 'raffle')) out[out.length - 1] = first;
  return out;
}

/** The file's text: one line of JSON (the same answer gives the same text, so nothing is rewritten for nothing). */
export const promoText = (p: Promo): string => `${JSON.stringify(p)}\n`;

// ------------------------------------------------------------------ the file
export interface PromoStatus {
  /** The file nginx serves. */
  file: string;
  /** When its text last changed (unix seconds); null: not written by this process yet. */
  writtenAt: number | null;
  /** When it was last built (unix seconds). */
  builtAt: number | null;
  /** The last failure to build or write it; null after a success. */
  error: string | null;
}

export interface HotspotPromoOptions {
  db: Db;
  /** <root>\data\public\hotspot-promo.json */
  file: string;
  /** Milliseconds. */
  now?: () => number;
  everyMs?: number;
  log?: (msg: string) => void;
  /** Tests: the rename that fails on Windows while nginx reads the file. */
  rename?: (from: string, to: string) => void;
}

export class HotspotPromo {
  private readonly o: HotspotPromoOptions;
  private last: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private poked = false;
  private st: PromoStatus;

  constructor(o: HotspotPromoOptions) {
    this.o = o;
    this.st = { file: o.file, writtenAt: null, builtAt: null, error: null };
  }

  private nowS(): number {
    return Math.floor((this.o.now ?? Date.now)() / 1000);
  }

  /** Builds the answer and writes the file if its text changed. Never throws: the old file stays. */
  refresh(): { changed: boolean } {
    const nowS = this.nowS();
    try {
      const text = promoText(buildPromo(this.o.db, nowS));
      this.st.builtAt = nowS;
      if (text === this.last) {
        this.st.error = null;
        return { changed: false };
      }
      this.write(text);
      this.last = text;
      this.st.writtenAt = nowS;
      this.st.error = null;
      return { changed: true };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (msg !== this.st.error) this.o.log?.(`hotspot promo not written: ${msg}`);
      this.st.error = msg;
      return { changed: false };
    }
  }

  private write(text: string): void {
    const file = this.o.file;
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp`;
    writeFileSync(tmp, text, 'utf8');
    try {
      (this.o.rename ?? renameSync)(tmp, file);
    } catch {
      // Windows refuses the rename while nginx has the file open: the text then goes in directly
      // (it is one short write; a phone that reads it at that very moment gets the next one in 15 s)
      writeFileSync(file, text, 'utf8');
      rmSync(tmp, { force: true });
    }
  }

  /** After a change the owner saved: rebuilt on the next turn of the event loop, once for many changes. */
  poke(): void {
    if (this.poked) return;
    this.poked = true;
    setImmediate(() => {
      this.poked = false;
      this.refresh();
    });
  }

  start(): void {
    if (this.timer) return;
    this.refresh();
    this.timer = setInterval(() => this.refresh(), this.o.everyMs ?? REFRESH_MS);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  status(): PromoStatus {
    return { ...this.st };
  }
}
