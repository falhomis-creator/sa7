// T101 — The owner's matches page (FR-403 to FR-405; contract 6.7; data-model 004_matches).
//
//   GET    /api/admin/matches?day=YYYY-MM-DD   a Yemen day (today by default): its matches as stored,
//                                              with what the card shows, the provider's state, the
//                                              channels to pick from and the names still in English
//   POST   /api/admin/matches                  a manual match (FR-405)          201
//   PUT    /api/admin/matches/{id}             manual: anything; fetched: channel and hidden only
//   PUT    /api/admin/matches/{id}/result      { home, away }: the owner's result of a fetched match
//                                              that waits for one, or a change of his (T140, ق-16.4)
//   DELETE /api/admin/matches/{id}/result      his result off: what the source says is back
//   DELETE /api/admin/matches/{id}             manual only (a fetched one comes back: hide it)  204
//   POST   /api/admin/matches/refresh          fetch now (the scheduler's own fetch, T100)
//   GET    /api/admin/competitions             with the free plan's competitions not added yet
//   POST   /api/admin/competitions             { provider: 'football-data', providerCode } | { provider: 'manual', name }  201
//   PUT    /api/admin/competitions/order       { ids }   PUT /{id} { enabled?, name? }   DELETE /{id} 204
//   GET    /api/admin/name-map                 the owner's dictionary, the names no dictionary has,
//                                              and the built-in dictionary as it shows now (T128)
//   POST   /api/admin/name-map                 { kind, source, nameAr } 201   PUT /{id}   DELETE /{id} 204
//   PUT    /api/admin/name-map                 { kind, source, nameAr }: the Arabic name of this source
//                                              name from now on, new or changed (T128: one button
//                                              beside a team, whether it had a name or not)
//   GET    /api/admin/match-rules              POST { competitionId, channelId, priority?, active? } 201
//   PUT    /api/admin/match-rules/{id}         DELETE /{id} 204
// The switch that shows the card is the setting matches.enabled (PUT /api/admin/settings).
// Days and times of manual matches are written in Yemen time, whatever the computer's clock.
// Every problem of a body comes back at once (VALIDATION details), as on the other admin pages.

import { randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import { BUILTIN_NAMES, nameKey, type NameKind, type NameOrigin } from './names.js';
import { FOOTBALL_DATA } from './providers/footballData.js';
import { STATUSES, type MatchStatus } from './providers/types.js';
import { NO_CHANNEL, ruleChannel, shownChannel, type MatchRule } from './rules.js';
import type { RunResult } from './scheduler.js';
import { attentionIds, displayStatus, lastFetch, loadNames, matchesEnabled, providerState, sourceDiffers, type LastFetch, type ProviderState, type ShownStatus } from './store.js';
import { fromYemenLocal, kickoffLocal, yemenDay } from './time.js';

export const TEAM_MAX = 60;
export const NAME_MAX = 100;
export const PRIORITY_MAX = 100;

/** The free plan of football-data.org (R10), with an Arabic name offered when one is added (z2). */
export const FOOTBALL_DATA_FREE: readonly { code: string; name: string; nameAr: string }[] = [
  { code: 'CL', name: 'UEFA Champions League', nameAr: 'دوري أبطال أوروبا' },
  { code: 'PL', name: 'Premier League', nameAr: 'الدوري الإنجليزي الممتاز' },
  { code: 'PD', name: 'Primera Division', nameAr: 'الدوري الإسباني' },
  { code: 'SA', name: 'Serie A', nameAr: 'الدوري الإيطالي' },
  { code: 'BL1', name: 'Bundesliga', nameAr: 'الدوري الألماني' },
  { code: 'FL1', name: 'Ligue 1', nameAr: 'الدوري الفرنسي' },
  { code: 'DED', name: 'Eredivisie', nameAr: 'الدوري الهولندي' },
  { code: 'PPL', name: 'Primeira Liga', nameAr: 'الدوري البرتغالي' },
  { code: 'ELC', name: 'Championship', nameAr: 'دوري الدرجة الأولى الإنجليزي' },
  { code: 'BSA', name: 'Campeonato Brasileiro Série A', nameAr: 'الدوري البرازيلي' },
  { code: 'WC', name: 'FIFA World Cup', nameAr: 'كأس العالم' },
  { code: 'EC', name: 'European Championship', nameAr: 'كأس أمم أوروبا' },
];

// ------------------------------------------------------------------ shapes
export interface AdminMatch {
  id: number;
  provider: string;
  manual: boolean;
  competitionId: number;
  competition: string;
  competitionEnabled: boolean;
  home: string;
  away: string;
  /** null: in no dictionary yet (the card shows the name as it is). */
  homeAr: string | null;
  awayAr: string | null;
  /** Who gave the Arabic name: the owner ('admin') or the built-in dictionary (T128). */
  homeArFrom: NameOrigin | null;
  awayArFrom: NameOrigin | null;
  kickoffAt: number;
  /** Yemen date and time, as the admin writes them. */
  day: string;
  time: string;
  /** As stored (the source's, or the admin's for a manual match). */
  status: MatchStatus;
  /** What the card shows now (x6, ق-16.10). */
  shownStatus: ShownStatus;
  homeScore: number | null;
  awayScore: number | null;
  hidden: boolean;
  /** null: no override; 0: no channel (t6). */
  channelOverrideId: number | null;
  /** The channel the rules give. */
  ruleChannelId: number | null;
  /** The channel the card sends to. */
  channelId: number | null;
  updatedAt: number;
  /** The owner's own result, which no fetch changes: what the source says beside it, and whether it
   *  says otherwise since he last looked (ق-16.11). null: the match is as the source gives it. */
  ownResult: { status: MatchStatus; homeScore: number | null; awayScore: number | null; differs: boolean } | null;
}

export interface AdminCompetition {
  id: number;
  provider: string;
  providerCode: string;
  name: string;
  nameAr: string | null;
  enabled: boolean;
  sortOrder: number;
}

interface MatchRow {
  id: number;
  provider: string;
  manual: number;
  competition_id: number;
  competition: string;
  comp_enabled: number;
  home: string;
  away: string;
  home_full: string | null;
  away_full: string | null;
  kickoff_at: number;
  status: MatchStatus;
  home_score: number | null;
  away_score: number | null;
  hidden: number;
  channel_override_id: number | null;
  updated_at: number;
  result_by_admin: number;
  source_status: MatchStatus | null;
  source_home: number | null;
  source_away: number | null;
  source_seen: number;
}

const notFound = (what: string) => new AppError('NOT_FOUND', { message: `${what} غير موجود.` });
const idParam = (v: string, what: string): number => {
  if (!/^\d{1,9}$/.test(v)) throw notFound(what);
  return Number(v);
};
function parse<T>(schema: z.ZodType<T>, raw: unknown): T {
  const r = schema.safeParse(raw ?? {});
  if (!r.success) throw new AppError('VALIDATION', { details: Object.fromEntries(r.error.issues.map((i) => [i.path.join('.') || 'body', i.message])) });
  return r.data;
}
const fail = (details: Record<string, string>) => {
  if (Object.keys(details).length) throw new AppError('VALIDATION', { details });
};
const oneLine = (s: string) => s.trim().replace(/\s+/g, ' ');
const ARABIC = /[\u0600-\u06FF]/;

const names = loadNames;
const rules = (db: Db): MatchRule[] =>
  (db.prepare('SELECT id, competition_id, channel_id, priority, active FROM match_rules').all() as { id: number; competition_id: number; channel_id: number; priority: number; active: number }[]).map((r) => ({
    id: r.id,
    competitionId: r.competition_id,
    channelId: r.channel_id,
    priority: r.priority,
    active: r.active === 1,
  }));
const channelRows = (db: Db) => db.prepare('SELECT id, name, visible FROM channels ORDER BY sort_order, id').all() as { id: number; name: string; visible: number }[];
const channelExists = (db: Db, id: number) => db.prepare('SELECT 1 FROM channels WHERE id = ?').get(id) !== undefined;
const competitionExists = (db: Db, id: number) => db.prepare('SELECT 1 FROM competitions WHERE id = ?').get(id) !== undefined;

// ------------------------------------------------------------------ matches
const MATCH_SELECT = `SELECT m.id, m.provider, m.manual, m.competition_id, c.name AS competition, c.enabled AS comp_enabled, m.home, m.away, m.home_full, m.away_full, m.kickoff_at,
  m.status, m.home_score, m.away_score, m.hidden, m.channel_override_id, m.updated_at, m.result_by_admin, m.source_status, m.source_home, m.source_away, m.source_seen FROM matches m JOIN competitions c ON c.id = m.competition_id`;

function toAdmin(db: Db, rows: MatchRow[], nowS: number): AdminMatch[] {
  const map = names(db);
  const rs = rules(db);
  const visible = new Set(channelRows(db).filter((c) => c.visible === 1).map((c) => c.id));
  const usable = (id: number) => visible.has(id);
  const team = (s: string, full: string | null) => (s.trim() ? map.resolve('team', s, full) : null);
  return rows.map((r) => {
    const rule = ruleChannel(rs, r.competition_id, usable);
    const home = team(r.home, r.home_full);
    const away = team(r.away, r.away_full);
    return {
      id: r.id,
      provider: r.provider,
      manual: r.manual === 1,
      competitionId: r.competition_id,
      competition: map.ar('competition', r.competition),
      competitionEnabled: r.comp_enabled === 1,
      home: r.home,
      away: r.away,
      homeAr: home?.nameAr ?? null,
      awayAr: away?.nameAr ?? null,
      homeArFrom: home?.origin ?? null,
      awayArFrom: away?.origin ?? null,
      kickoffAt: r.kickoff_at,
      day: yemenDay(r.kickoff_at),
      time: kickoffLocal(r.kickoff_at),
      status: r.status,
      shownStatus: displayStatus({ status: r.status, manual: r.manual === 1, kickoffAt: r.kickoff_at }, nowS),
      homeScore: r.home_score,
      awayScore: r.away_score,
      hidden: r.hidden === 1,
      channelOverrideId: r.channel_override_id,
      ruleChannelId: rule,
      channelId: shownChannel({ channelId: rule, channelOverrideId: r.channel_override_id }, usable),
      updatedAt: r.updated_at,
      ownResult: r.result_by_admin === 1 ? { status: r.source_status ?? 'scheduled', homeScore: r.source_home, awayScore: r.source_away, differs: sourceDiffers(r) } : null,
    };
  });
}

function matchRow(db: Db, id: number): MatchRow {
  const r = db.prepare(`${MATCH_SELECT} WHERE m.id = ?`).get(id) as MatchRow | undefined;
  if (!r) throw notFound('هذه المباراة');
  return r;
}

/** Source names (teams of the stored matches, competitions of the provider) that neither the
 *  owner's dictionary nor the built-in one has an Arabic name for. */
export function missingNames(db: Db): { team: string[]; competition: string[] } {
  const map = names(db);
  const need = (kind: NameKind, list: { n: string; full: string | null }[]) => {
    const seen = new Map<string, string>();
    for (const s of list) {
      const t = s.n.trim();
      if (t && !ARABIC.test(t) && !map.has(kind, t, s.full) && !seen.has(nameKey(t))) seen.set(nameKey(t), t);
    }
    return [...seen.values()].sort((a, b) => a.localeCompare(b));
  };
  const teams = db.prepare('SELECT home AS n, home_full AS full FROM matches UNION SELECT away, away_full FROM matches').all() as { n: string; full: string | null }[];
  const comps = (db.prepare('SELECT name AS n FROM competitions').all() as { n: string }[]).map((r) => ({ n: r.n, full: null }));
  return { team: need('team', teams), competition: need('competition', comps) };
}

export function dayView(db: Db, nowS: number, day: string | undefined, configured: boolean) {
  const d = day ?? yemenDay(nowS);
  const from = fromYemenLocal(d, '00:00');
  if (from === null) throw new AppError('VALIDATION', { details: { day: 'YYYY-MM-DD' } });
  const rows = db.prepare(`${MATCH_SELECT} WHERE m.kickoff_at >= ? AND m.kickoff_at < ? ORDER BY m.kickoff_at, c.sort_order, c.id, m.id`).all(from, from + 86_400) as unknown as MatchRow[];
  const provider: ProviderState & { configured: boolean; competitions: number; last: LastFetch | null } = {
    ...providerState(db, FOOTBALL_DATA, nowS),
    last: lastFetch(db, FOOTBALL_DATA),
    configured,
    competitions: (db.prepare('SELECT COUNT(*) AS n FROM competitions WHERE provider = ? AND enabled = 1').get(FOOTBALL_DATA) as { n: number }).n,
  };
  return {
    day: d,
    today: yemenDay(nowS),
    enabled: matchesEnabled(db),
    provider,
    matches: toAdmin(db, rows, nowS),
    // whatever the day: those that wait for a result, or that the source gives another one (ق-16.14)
    attention: toAdmin(db, attentionIds(db, nowS).map((id) => matchRow(db, id)), nowS),
    channels: channelRows(db).map((c) => ({ id: c.id, name: c.name, visible: c.visible === 1 })),
    competitions: listCompetitions(db),
    missing: missingNames(db),
  };
}

const score = z.number().int().min(0).max(99).nullable();
const manualBody = z
  .object({
    competitionId: z.number().int().positive(),
    home: z.string(),
    away: z.string(),
    day: z.string(),
    time: z.string(),
    status: z.enum(STATUSES).optional(),
    homeScore: score.optional(),
    awayScore: score.optional(),
    channelOverrideId: z.number().int().min(0).nullable().optional(),
    hidden: z.boolean().optional(),
  })
  .strict();
const manualChange = manualBody.partial().strict();
/** What may change on a match the source gives (everything else comes from the source). */
const FETCHED_FIELDS = ['channelOverrideId', 'hidden'] as const;

interface ManualValues {
  competitionId: number;
  home: string;
  away: string;
  kickoffAt: number | null;
  status: MatchStatus;
  homeScore: number | null;
  awayScore: number | null;
  channelOverrideId: number | null;
}

function checkManual(db: Db, v: ManualValues, details: Record<string, string>): void {
  if (!competitionExists(db, v.competitionId)) details.competitionId = 'no such competition';
  for (const k of ['home', 'away'] as const) if (v[k].length < 1 || v[k].length > TEAM_MAX) details[k] = `1 to ${TEAM_MAX} characters`;
  if (!details.home && !details.away && nameKey(v.home) === nameKey(v.away)) details.away = 'the same team twice';
  if (v.kickoffAt === null) details.day = 'a Yemen date and time (YYYY-MM-DD, HH:MM)';
  if ((v.homeScore === null) !== (v.awayScore === null)) details.homeScore = 'both scores or none';
}

function checkChannel(db: Db, id: number | null | undefined, details: Record<string, string>): void {
  if (id !== undefined && id !== null && id !== NO_CHANNEL && !channelExists(db, id)) details.channelOverrideId = 'no such channel';
}

export function createManual(db: Db, raw: unknown, nowS: number): AdminMatch {
  const b = parse(manualBody, raw);
  const v: ManualValues = {
    competitionId: b.competitionId,
    home: oneLine(b.home),
    away: oneLine(b.away),
    kickoffAt: fromYemenLocal(b.day.trim(), b.time.trim()),
    status: b.status ?? 'scheduled',
    homeScore: b.homeScore ?? null,
    awayScore: b.awayScore ?? null,
    channelOverrideId: b.channelOverrideId ?? null,
  };
  const details: Record<string, string> = {};
  checkManual(db, v, details);
  checkChannel(db, v.channelOverrideId, details);
  fail(details);
  const r = db
    .prepare(
      `INSERT INTO matches (provider, provider_match_id, competition_id, home, away, kickoff_at, status, home_score, away_score, channel_override_id, manual, hidden, fetched_at, updated_at)
       VALUES ('manual', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?) RETURNING id`,
    )
    .get(`m-${randomBytes(6).toString('hex')}`, v.competitionId, v.home, v.away, v.kickoffAt, v.status, v.homeScore, v.awayScore, v.channelOverrideId, b.hidden ? 1 : 0, nowS, nowS) as { id: number };
  return toAdmin(db, [matchRow(db, r.id)], nowS)[0] as AdminMatch;
}

export function updateMatch(db: Db, id: number, raw: unknown, nowS: number): AdminMatch {
  const b = parse(manualChange, raw);
  const r = matchRow(db, id);
  const details: Record<string, string> = {};
  if (r.manual !== 1) {
    for (const k of Object.keys(b)) if (!(FETCHED_FIELDS as readonly string[]).includes(k)) details[k] = `set by the source (${r.provider})`;
  }
  const v: ManualValues = {
    competitionId: b.competitionId ?? r.competition_id,
    home: b.home !== undefined ? oneLine(b.home) : r.home,
    away: b.away !== undefined ? oneLine(b.away) : r.away,
    kickoffAt: b.day !== undefined || b.time !== undefined ? fromYemenLocal((b.day ?? yemenDay(r.kickoff_at)).trim(), (b.time ?? kickoffLocal(r.kickoff_at)).trim()) : r.kickoff_at,
    status: b.status ?? r.status,
    homeScore: b.homeScore !== undefined ? b.homeScore : r.home_score,
    awayScore: b.awayScore !== undefined ? b.awayScore : r.away_score,
    channelOverrideId: b.channelOverrideId !== undefined ? b.channelOverrideId : r.channel_override_id,
  };
  if (r.manual === 1) checkManual(db, v, details);
  if (b.channelOverrideId !== undefined) checkChannel(db, b.channelOverrideId, details);
  fail(details);
  const hidden = b.hidden === undefined ? r.hidden : b.hidden ? 1 : 0;
  db.prepare(
    `UPDATE matches SET competition_id = ?, home = ?, away = ?, kickoff_at = ?, status = ?, home_score = ?, away_score = ?, channel_override_id = ?, hidden = ?, updated_at = ? WHERE id = ?`,
  ).run(v.competitionId, v.home, v.away, v.kickoffAt, v.status, v.homeScore, v.awayScore, v.channelOverrideId, hidden, nowS, id);
  return toAdmin(db, [matchRow(db, id)], nowS)[0] as AdminMatch;
}

const resultBody = z.object({ home: z.number().int().min(0).max(99), away: z.number().int().min(0).max(99) }).strict();

/** The owner's result (ق-16.4, ق-16.11): the match is over with it, and no fetch changes it. What
 *  the source says goes on beside it; sending the result again says he saw it and keeps his. */
export function setResult(db: Db, id: number, raw: unknown, nowS: number): AdminMatch {
  const b = parse(resultBody, raw);
  const r = matchRow(db, id);
  if (r.manual === 1) throw new AppError('CONFLICT', { message: 'هذه المباراة يدوية: نتيجتها من «تعديل».' });
  if (r.result_by_admin !== 1 && displayStatus({ status: r.status, manual: false, kickoffAt: r.kickoff_at }, nowS) !== 'awaiting')
    throw new AppError('CONFLICT', { message: 'هذه المباراة لا تنتظر نتيجة: تُكتب بعد 3 ساعات من موعدها إن لم ينهها المصدر.' });
  // the first time, what the source said so far moves beside it (right-hand sides are the old values)
  db.prepare(
    `UPDATE matches SET source_status = CASE result_by_admin WHEN 1 THEN source_status ELSE status END, source_home = CASE result_by_admin WHEN 1 THEN source_home ELSE home_score END,
       source_away = CASE result_by_admin WHEN 1 THEN source_away ELSE away_score END, source_seen = 1, result_by_admin = 1, status = 'finished', home_score = ?, away_score = ?, updated_at = ? WHERE id = ?`,
  ).run(b.home, b.away, nowS, id);
  return toAdmin(db, [matchRow(db, id)], nowS)[0] as AdminMatch;
}

/** The owner's result off: the match is as the source last said. */
export function dropResult(db: Db, id: number, nowS: number): AdminMatch {
  const r = matchRow(db, id);
  if (r.result_by_admin !== 1) throw new AppError('CONFLICT', { message: 'لا نتيجة لك على هذه المباراة.' });
  db.prepare(
    `UPDATE matches SET status = COALESCE(source_status, 'scheduled'), home_score = source_home, away_score = source_away, result_by_admin = 0,
       source_status = NULL, source_home = NULL, source_away = NULL, source_seen = 1, updated_at = ? WHERE id = ?`,
  ).run(nowS, id);
  return toAdmin(db, [matchRow(db, id)], nowS)[0] as AdminMatch;
}

export function deleteMatch(db: Db, id: number): void {
  const r = matchRow(db, id);
  if (r.manual !== 1) throw new AppError('CONFLICT', { message: 'هذه المباراة من المصدر وتعود مع الجلب التالي. أخفِها بدلاً من حذفها.' });
  db.prepare('DELETE FROM matches WHERE id = ?').run(id);
}

// ------------------------------------------------------------------ competitions
export function listCompetitions(db: Db): AdminCompetition[] {
  const map = names(db);
  return (db.prepare('SELECT id, provider, provider_code, name, enabled, sort_order FROM competitions ORDER BY sort_order, id').all() as {
    id: number;
    provider: string;
    provider_code: string;
    name: string;
    enabled: number;
    sort_order: number;
  }[]).map((r) => ({
    id: r.id,
    provider: r.provider,
    providerCode: r.provider_code,
    name: r.name,
    nameAr: map.resolve('competition', r.name)?.nameAr ?? null,
    enabled: r.enabled === 1,
    sortOrder: r.sort_order,
  }));
}

function competitionRow(db: Db, id: number) {
  const r = db.prepare('SELECT id, provider, name FROM competitions WHERE id = ?').get(id) as { id: number; provider: string; name: string } | undefined;
  if (!r) throw notFound('هذه البطولة');
  return r;
}

/** The free plan's competitions that are not added yet. */
export function availableCompetitions(db: Db) {
  const have = new Set((db.prepare('SELECT provider_code FROM competitions WHERE provider = ?').all(FOOTBALL_DATA) as { provider_code: string }[]).map((r) => r.provider_code));
  return FOOTBALL_DATA_FREE.filter((c) => !have.has(c.code));
}

const newCompetition = z.discriminatedUnion('provider', [
  z.object({ provider: z.literal(FOOTBALL_DATA), providerCode: z.string() }).strict(),
  z.object({ provider: z.literal('manual'), name: z.string() }).strict(),
]);

export function createCompetition(db: Db, raw: unknown): AdminCompetition {
  const b = parse(newCompetition, raw);
  const last = (db.prepare('SELECT MAX(sort_order) AS m FROM competitions').get() as { m: number | null }).m ?? 0;
  let id: number;
  if (b.provider === FOOTBALL_DATA) {
    const c = FOOTBALL_DATA_FREE.find((x) => x.code === b.providerCode);
    if (!c) fail({ providerCode: `one of ${FOOTBALL_DATA_FREE.map((x) => x.code).join(', ')}` });
    if (db.prepare('SELECT 1 FROM competitions WHERE provider = ? AND provider_code = ?').get(FOOTBALL_DATA, b.providerCode)) fail({ providerCode: 'already added' });
    const fc = c as (typeof FOOTBALL_DATA_FREE)[number];
    id = db.tx(() => {
      const r = db.prepare('INSERT INTO competitions (provider, provider_code, name, enabled, sort_order) VALUES (?, ?, ?, 1, ?) RETURNING id').get(FOOTBALL_DATA, fc.code, fc.name, last + 1) as { id: number };
      // its Arabic name, unless a dictionary already has one (z2; since T128 the built-in one has all twelve)
      if (!names(db).has('competition', fc.name)) db.prepare("INSERT INTO name_map (kind, source, name_ar) VALUES ('competition', ?, ?)").run(fc.name, fc.nameAr);
      return r.id;
    });
  } else {
    const name = oneLine(b.name);
    if (name.length < 1 || name.length > NAME_MAX) fail({ name: `1 to ${NAME_MAX} characters` });
    const same = (db.prepare("SELECT name FROM competitions WHERE provider = 'manual'").all() as { name: string }[]).some((r) => nameKey(r.name) === nameKey(name));
    if (same) fail({ name: 'already added' });
    id = (db.prepare("INSERT INTO competitions (provider, provider_code, name, enabled, sort_order) VALUES ('manual', ?, ?, 1, ?) RETURNING id").get(`m-${randomBytes(4).toString('hex')}`, name, last + 1) as { id: number }).id;
  }
  return listCompetitions(db).find((c) => c.id === id) as AdminCompetition;
}

const competitionChange = z.object({ enabled: z.boolean().optional(), name: z.string().optional() }).strict();

export function updateCompetition(db: Db, id: number, raw: unknown): AdminCompetition {
  const b = parse(competitionChange, raw);
  const r = competitionRow(db, id);
  const details: Record<string, string> = {};
  let name = r.name;
  if (b.name !== undefined) {
    // a provider's name is how its matches are named in the dictionary: only manual ones are renamed
    if (r.provider !== 'manual') details.name = 'set by the source: give it an Arabic name in the dictionary';
    else {
      name = oneLine(b.name);
      if (name.length < 1 || name.length > NAME_MAX) details.name = `1 to ${NAME_MAX} characters`;
      else if ((db.prepare("SELECT name FROM competitions WHERE provider = 'manual' AND id <> ?").all(id) as { name: string }[]).some((x) => nameKey(x.name) === nameKey(name))) details.name = 'already added';
    }
  }
  fail(details);
  if (b.enabled !== undefined) db.prepare('UPDATE competitions SET enabled = ? WHERE id = ?').run(b.enabled ? 1 : 0, id);
  if (name !== r.name) db.prepare('UPDATE competitions SET name = ? WHERE id = ?').run(name, id);
  return listCompetitions(db).find((c) => c.id === id) as AdminCompetition;
}

export function orderCompetitions(db: Db, ids: number[]): void {
  const all = (db.prepare('SELECT id FROM competitions').all() as { id: number }[]).map((r) => r.id);
  if (ids.length !== all.length || new Set(ids).size !== ids.length || !all.every((id) => ids.includes(id))) fail({ ids: 'every competition exactly once' });
  const set = db.prepare('UPDATE competitions SET sort_order = ? WHERE id = ?');
  db.tx(() => ids.forEach((id, i) => set.run(i + 1, id)));
}

/** Its matches and rules go with it (ON DELETE CASCADE). */
export function deleteCompetition(db: Db, id: number): void {
  competitionRow(db, id);
  db.prepare('DELETE FROM competitions WHERE id = ?').run(id);
}

// ------------------------------------------------------------------ the dictionary
export interface NameEntry {
  id: number;
  kind: NameKind;
  source: string;
  nameAr: string;
}
const nameBody = z.object({ kind: z.enum(['team', 'competition']), source: z.string(), nameAr: z.string() }).strict();
const nameChange = z.object({ source: z.string().optional(), nameAr: z.string().optional() }).strict();

export const listNames = (db: Db): NameEntry[] =>
  (db.prepare('SELECT id, kind, source, name_ar FROM name_map ORDER BY kind, source COLLATE NOCASE, id').all() as { id: number; kind: NameKind; source: string; name_ar: string }[]).map((r) => ({
    id: r.id,
    kind: r.kind,
    source: r.source,
    nameAr: r.name_ar,
  }));

function checkName(db: Db, kind: NameKind, source: string, nameAr: string, self: number | null): void {
  const details: Record<string, string> = {};
  if (source.length < 1 || source.length > NAME_MAX) details.source = `1 to ${NAME_MAX} characters`;
  // t7: the same name in another case or spacing is the same entry
  else if ((db.prepare('SELECT id, source FROM name_map WHERE kind = ?').all(kind) as { id: number; source: string }[]).some((r) => r.id !== self && nameKey(r.source) === nameKey(source)))
    details.source = 'already in the dictionary';
  if (nameAr.length < 1 || nameAr.length > NAME_MAX) details.nameAr = `1 to ${NAME_MAX} characters`;
  fail(details);
}

export function createName(db: Db, raw: unknown): NameEntry {
  const b = parse(nameBody, raw);
  const source = oneLine(b.source);
  const nameAr = oneLine(b.nameAr);
  checkName(db, b.kind, source, nameAr, null);
  const r = db.prepare('INSERT INTO name_map (kind, source, name_ar) VALUES (?, ?, ?) RETURNING id').get(b.kind, source, nameAr) as { id: number };
  return { id: r.id, kind: b.kind, source, nameAr };
}

export function updateName(db: Db, id: number, raw: unknown): NameEntry {
  const b = parse(nameChange, raw);
  const r = db.prepare('SELECT id, kind, source, name_ar FROM name_map WHERE id = ?').get(id) as { id: number; kind: NameKind; source: string; name_ar: string } | undefined;
  if (!r) throw notFound('هذا الاسم');
  const source = b.source !== undefined ? oneLine(b.source) : r.source;
  const nameAr = b.nameAr !== undefined ? oneLine(b.nameAr) : r.name_ar;
  checkName(db, r.kind, source, nameAr, id);
  db.prepare('UPDATE name_map SET source = ?, name_ar = ? WHERE id = ?').run(source, nameAr, id);
  return { id, kind: r.kind, source, nameAr };
}

export function deleteName(db: Db, id: number): void {
  if (!db.prepare('DELETE FROM name_map WHERE id = ?').run(id).changes) throw notFound('هذا الاسم');
}

/** T128, q-10.5: "this source name is shown as this from now on". The owner's entry for the name
 *  is changed where there is one (case and spacing ignored, t7) and written where there is none;
 *  a built-in name is left in its file and passed over. */
export function setName(db: Db, raw: unknown): NameEntry {
  const b = parse(nameBody, raw);
  const source = oneLine(b.source);
  const nameAr = oneLine(b.nameAr);
  const details: Record<string, string> = {};
  if (source.length < 1 || source.length > NAME_MAX) details.source = `1 to ${NAME_MAX} characters`;
  if (nameAr.length < 1 || nameAr.length > NAME_MAX) details.nameAr = `1 to ${NAME_MAX} characters`;
  fail(details);
  const mine = (db.prepare('SELECT id, source FROM name_map WHERE kind = ? ORDER BY id').all(b.kind) as { id: number; source: string }[]).find((r) => nameKey(r.source) === nameKey(source));
  if (mine) {
    db.prepare('UPDATE name_map SET name_ar = ? WHERE id = ?').run(nameAr, mine.id);
    return { id: mine.id, kind: b.kind, source: mine.source, nameAr };
  }
  const r = db.prepare('INSERT INTO name_map (kind, source, name_ar) VALUES (?, ?, ?) RETURNING id').get(b.kind, source, nameAr) as { id: number };
  return { id: r.id, kind: b.kind, source, nameAr };
}

export interface BuiltinEntry {
  kind: NameKind;
  /** Its first spelling. */
  source: string;
  /** What is shown now: the owner's name where he gave one, under any of its spellings. */
  nameAr: string;
  /** The built-in name, where the owner's differs from it. */
  original: string | null;
}

/** The built-in dictionary as it shows now (T128): teams first, in the file's order. */
export function listBuiltin(db: Db): BuiltinEntry[] {
  const map = names(db);
  return BUILTIN_NAMES.map((b) => {
    const nameAr = map.ar(b.kind, b.source);
    return { kind: b.kind, source: b.source, nameAr, original: nameAr === b.nameAr ? null : b.nameAr };
  });
}

// ------------------------------------------------------------------ competition -> channel rules
export interface AdminRule {
  id: number;
  competitionId: number;
  channelId: number;
  priority: number;
  active: boolean;
}
const ruleBody = z
  .object({
    competitionId: z.number().int().positive(),
    channelId: z.number().int().positive(),
    priority: z.number().int().min(-PRIORITY_MAX).max(PRIORITY_MAX).optional(),
    active: z.boolean().optional(),
  })
  .strict();
const ruleChange = ruleBody.partial().strict();

export const listRules = (db: Db): AdminRule[] =>
  rules(db).sort((a, b) => a.competitionId - b.competitionId || b.priority - a.priority || a.id - b.id);

function checkRule(db: Db, v: { competitionId: number; channelId: number }, self: number | null): void {
  const details: Record<string, string> = {};
  if (!competitionExists(db, v.competitionId)) details.competitionId = 'no such competition';
  if (!channelExists(db, v.channelId)) details.channelId = 'no such channel';
  if (!Object.keys(details).length && db.prepare('SELECT 1 FROM match_rules WHERE competition_id = ? AND channel_id = ? AND id IS NOT ?').get(v.competitionId, v.channelId, self))
    details.channelId = 'this rule exists';
  fail(details);
}

export function createRule(db: Db, raw: unknown): AdminRule {
  const b = parse(ruleBody, raw);
  checkRule(db, b, null);
  const r = db.prepare('INSERT INTO match_rules (competition_id, channel_id, priority, active) VALUES (?, ?, ?, ?) RETURNING id').get(b.competitionId, b.channelId, b.priority ?? 0, b.active === false ? 0 : 1) as {
    id: number;
  };
  return listRules(db).find((x) => x.id === r.id) as AdminRule;
}

export function updateRule(db: Db, id: number, raw: unknown): AdminRule {
  const b = parse(ruleChange, raw);
  const r = listRules(db).find((x) => x.id === id);
  if (!r) throw notFound('هذه القاعدة');
  const v = { competitionId: b.competitionId ?? r.competitionId, channelId: b.channelId ?? r.channelId, priority: b.priority ?? r.priority, active: b.active ?? r.active };
  checkRule(db, v, id);
  db.prepare('UPDATE match_rules SET competition_id = ?, channel_id = ?, priority = ?, active = ? WHERE id = ?').run(v.competitionId, v.channelId, v.priority, v.active ? 1 : 0, id);
  return { id, ...v };
}

export function deleteRule(db: Db, id: number): void {
  if (!db.prepare('DELETE FROM match_rules WHERE id = ?').run(id).changes) throw notFound('هذه القاعدة');
}

// ------------------------------------------------------------------ routes
export interface MatchAdminDeps {
  db: Db;
  now?: () => number;
  /** The scheduler's fetch (T100); absent without FOOTBALL_DATA_TOKEN. */
  refresh?: () => Promise<RunResult>;
}

const idList = z.object({ ids: z.array(z.number().int().positive()).max(1000) }).strict();

export function matchAdminRoutes(app: FastifyInstance, d: MatchAdminDeps): void {
  const nowS = () => Math.floor((d.now ?? Date.now)() / 1000);
  const who = (req: { admin?: { username: string } | undefined }) => req.admin?.username;
  const { db } = d;

  app.get<{ Querystring: { day?: string } }>('/api/admin/matches', async (req) => dayView(db, nowS(), req.query.day, d.refresh !== undefined));
  app.post('/api/admin/matches/refresh', async (req) => {
    if (!d.refresh) return { configured: false, result: null };
    const result = await d.refresh();
    req.log.info({ admin: who(req), ok: result.ok, saved: result.saved, kept: result.kept, skipped: result.skipped }, 'matches refreshed');
    return { configured: true, result };
  });
  app.post('/api/admin/matches', async (req, reply) => {
    const m = createManual(db, req.body, nowS());
    req.log.info({ admin: who(req), match: m.id }, 'manual match added');
    return reply.code(201).send(m);
  });
  app.put<{ Params: { id: string } }>('/api/admin/matches/:id', async (req) => {
    const m = updateMatch(db, idParam(req.params.id, 'هذه المباراة'), req.body, nowS());
    req.log.info({ admin: who(req), match: m.id }, 'match changed');
    return m;
  });
  app.put<{ Params: { id: string } }>('/api/admin/matches/:id/result', async (req) => {
    const m = setResult(db, idParam(req.params.id, 'هذه المباراة'), req.body, nowS());
    req.log.info({ admin: who(req), match: m.id, home: m.homeScore, away: m.awayScore }, "match: the owner's result");
    return m;
  });
  app.delete<{ Params: { id: string } }>('/api/admin/matches/:id/result', async (req) => {
    const m = dropResult(db, idParam(req.params.id, 'هذه المباراة'), nowS());
    req.log.info({ admin: who(req), match: m.id }, "match: the owner's result taken off");
    return m;
  });
  app.delete<{ Params: { id: string } }>('/api/admin/matches/:id', async (req, reply) => {
    deleteMatch(db, idParam(req.params.id, 'هذه المباراة'));
    req.log.info({ admin: who(req), match: req.params.id }, 'manual match deleted');
    return reply.code(204).send();
  });

  app.get('/api/admin/competitions', async () => ({ items: listCompetitions(db), available: availableCompetitions(db) }));
  app.post('/api/admin/competitions', async (req, reply) => {
    const c = createCompetition(db, req.body);
    req.log.info({ admin: who(req), competition: c.id }, 'competition added');
    return reply.code(201).send(c);
  });
  app.put('/api/admin/competitions/order', async (req) => {
    orderCompetitions(db, parse(idList, req.body).ids);
    return { items: listCompetitions(db), available: availableCompetitions(db) };
  });
  app.put<{ Params: { id: string } }>('/api/admin/competitions/:id', async (req) => updateCompetition(db, idParam(req.params.id, 'هذه البطولة'), req.body));
  app.delete<{ Params: { id: string } }>('/api/admin/competitions/:id', async (req, reply) => {
    deleteCompetition(db, idParam(req.params.id, 'هذه البطولة'));
    req.log.info({ admin: who(req), competition: req.params.id }, 'competition deleted');
    return reply.code(204).send();
  });

  app.get('/api/admin/name-map', async () => ({ items: listNames(db), missing: missingNames(db), builtin: listBuiltin(db) }));
  app.put('/api/admin/name-map', async (req) => {
    const n = setName(db, req.body);
    req.log.info({ admin: who(req), name: n.id, kind: n.kind }, 'arabic name set');
    return n;
  });
  app.post('/api/admin/name-map', async (req, reply) => reply.code(201).send(createName(db, req.body)));
  app.put<{ Params: { id: string } }>('/api/admin/name-map/:id', async (req) => updateName(db, idParam(req.params.id, 'هذا الاسم'), req.body));
  app.delete<{ Params: { id: string } }>('/api/admin/name-map/:id', async (req, reply) => {
    deleteName(db, idParam(req.params.id, 'هذا الاسم'));
    return reply.code(204).send();
  });

  app.get('/api/admin/match-rules', async () => ({ items: listRules(db) }));
  app.post('/api/admin/match-rules', async (req, reply) => reply.code(201).send(createRule(db, req.body)));
  app.put<{ Params: { id: string } }>('/api/admin/match-rules/:id', async (req) => updateRule(db, idParam(req.params.id, 'هذه القاعدة'), req.body));
  app.delete<{ Params: { id: string } }>('/api/admin/match-rules/:id', async (req, reply) => {
    deleteRule(db, idParam(req.params.id, 'هذه القاعدة'));
    return reply.code(204).send();
  });
}
