// T079 — The live channels and their management (FR-1401, FR-1402, FR-1403; contract 4 and 6.7;
// data-model.md "002_live").
//
//   GET    /api/live/channels                 subscribers: the visible channels and their groups
//   GET    /api/admin/channels                everything, with the live folder and the files in it
//   POST   /api/admin/channels                PUT /api/admin/channels/{id}   DELETE .../{id}
//   PUT    /api/admin/channels/order          { ids }: every channel once, in the wanted order
//   POST   /api/admin/channels/import         { lines }: "name,file or address,group" a line
//   POST   /api/admin/channels/{id}/logo      the picture itself (PNG, JPEG or WebP, 512 KB at most)
//   DELETE /api/admin/channels/{id}/logo
//   POST   /api/admin/channel-groups          PUT .../{id}   PUT .../order   DELETE .../{id} (empty only)
//
// A channel is a playlist file in the live folder (setting live.dir, served by nginx as
// /live/<file>, contract 5.7) or a full HLS address elsewhere. The phone plays it straight from
// nginx or from that address: nothing here touches the video (FR-1401, FR-1405).
// A local file must exist in the folder when the channel is saved, and its name is the only thing
// kept: letters, digits, "_" and "-", then ".m3u8" (what the nginx location serves).
// The folder itself is changed with PUT /api/admin/settings { "live.dir": ... } (nginx manager).
// Logos are files in <data>\logos\, named by the backend (<channel id>.<png|jpg|webp>) and served
// by nginx as /live-logos/; the kind is read from the picture's first bytes, never from its name.
// The state of a channel (ok, stalled, missing) is written by the checker (live/health.ts, T080);
// here it is only shown, and the owner says when he has seen the alerts:
//   POST   /api/admin/channels/alerts/seen    closes every open alert

import type { FastifyInstance } from 'fastify';
import { mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Db } from '../db/db.js';
import { AppError } from '../lib/errors.js';
import { currentValue } from '../settings/save.js';
import { maintenanceError, type StreamPolicy } from '../stream/authorize.js';
import { closeAlerts, shownStatus } from './health.js';

export const CHANNEL_NAME_MAX = 60;
export const GROUP_NAME_MAX = 30;
export const URL_MAX = 500;
export const LOGO_MAX_BYTES = 512 * 1024;
export const IMPORT_MAX_LINES = 200;
/** A playlist in the live folder: the same names the nginx location takes (deploy/nginx/sa7-dynamic-live.conf.tpl). */
export const LOCAL_SOURCE = /^[A-Za-z0-9_-]{1,80}\.m3u8$/;
const LOGO_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;

export type ChannelStatus = 'ok' | 'stalled' | 'missing' | 'unknown';
export interface LiveGroup {
  id: number;
  name: string;
}
export interface LiveChannel {
  id: number;
  name: string;
  groupId: number | null;
  logo: string | null;
  url: string;
  status: ChannelStatus;
}
export interface AdminGroup extends LiveGroup {
  sortOrder: number;
  channels: number;
}
export interface AdminChannel extends LiveChannel {
  sourceType: 'local' | 'url';
  source: string;
  visible: boolean;
  sortOrder: number;
  /** When the checker last looked (T080); null before the first look. */
  checkedAt: string | null;
  /** When its playlist last moved, as the checker saw it. */
  lastChangeAt: string | null;
  /** It stopped and the owner has not said he saw it yet (counted in the header of /admin). */
  alert: boolean;
}
export interface LiveFolder {
  path: string;
  exists: boolean;
  /** Playlists found in the folder that a channel could use (names nginx serves), 200 at most. */
  files: string[];
}

export interface LiveDeps {
  db: Db;
  /** <root>\data: logos go to its "logos" folder. */
  dataDir: string;
  /** The live folder in effect: the setting live.dir, or SA7_LIVE_DIR from .env before it is set. */
  liveDir: () => string;
  /** Maintenance for the subscribers' list. Without it (tests of other routes) maintenance is off. */
  policy?: () => StreamPolicy;
  now?: () => number;
}

/** The live folder in effect: the setting live.dir once the owner has set it, SA7_LIVE_DIR from .env until then. */
export function liveDirOf(db: Db, initial: string): string {
  const v = currentValue(db, 'live.dir');
  return typeof v === 'string' && v.trim() !== '' ? v : initial;
}

// ------------------------------------------------------------------ reading
interface ChannelRow {
  id: number;
  name: string;
  logo_file: string | null;
  group_id: number | null;
  source_type: 'local' | 'url';
  source: string;
  sort_order: number;
  visible: number;
  updated_at: number;
  status: ChannelStatus | null;
  checked_at: number | null;
  last_change_at: number | null;
  alert_open: number | null;
}
const CHANNEL_SQL = `SELECT c.id, c.name, c.logo_file, c.group_id, c.source_type, c.source, c.sort_order, c.visible, c.updated_at,
    h.status, h.checked_at, h.last_change_at, h.alert_open
  FROM channels c LEFT JOIN channel_health h ON h.channel_id = c.id`;
const iso = (s: number | null): string | null => (s === null ? null : new Date(Number(s) * 1000).toISOString());

/** The address a phone plays: /live/<file> through nginx, or the outside address as it is. */
export const channelUrl = (r: { source_type: string; source: string }): string => (r.source_type === 'local' ? `/live/${r.source}` : r.source);
/** The logo's address; ?v= changes with the channel so a replaced picture is not served from the phone's cache. */
const logoUrl = (r: { logo_file: string | null; updated_at: number }): string | null => (r.logo_file ? `/live-logos/${r.logo_file}?v=${Number(r.updated_at)}` : null);

function adminChannel(r: ChannelRow, now: number): AdminChannel {
  return {
    id: Number(r.id),
    name: r.name,
    groupId: r.group_id === null ? null : Number(r.group_id),
    logo: logoUrl(r),
    url: channelUrl(r),
    status: shownStatus(r.status, r.checked_at, now),
    sourceType: r.source_type,
    source: r.source,
    visible: r.visible === 1,
    sortOrder: Number(r.sort_order),
    checkedAt: iso(r.checked_at),
    lastChangeAt: iso(r.last_change_at),
    alert: r.alert_open === 1,
  };
}

/** now (seconds) decides whether the checker's word is still fresh enough to show (live/health.ts). */
export function listAdminChannels(db: Db, now: number): AdminChannel[] {
  return (db.prepare(`${CHANNEL_SQL} ORDER BY c.sort_order, c.id`).all() as unknown as ChannelRow[]).map((r) => adminChannel(r, now));
}
export function listAdminGroups(db: Db): AdminGroup[] {
  return (
    db.prepare('SELECT g.id, g.name, g.sort_order, (SELECT count(*) FROM channels c WHERE c.group_id = g.id) AS n FROM channel_groups g ORDER BY g.sort_order, g.id').all() as {
      id: number;
      name: string;
      sort_order: number;
      n: number;
    }[]
  ).map((g) => ({ id: Number(g.id), name: g.name, sortOrder: Number(g.sort_order), channels: Number(g.n) }));
}
function oneChannel(db: Db, id: number, now: number): AdminChannel | null {
  const r = db.prepare(`${CHANNEL_SQL} WHERE c.id = ?`).get(id) as ChannelRow | undefined;
  return r ? adminChannel(r, now) : null;
}

/** What subscribers get: visible channels in the owner's order, and the groups that have one. */
export function listLive(db: Db, now: number): { groups: LiveGroup[]; channels: LiveChannel[] } {
  const channels = listAdminChannels(db, now)
    .filter((c) => c.visible)
    .map(({ id, name, groupId, logo, url, status }) => ({ id, name, groupId, logo, url, status }));
  const used = new Set(channels.map((c) => c.groupId));
  const groups = listAdminGroups(db)
    .filter((g) => used.has(g.id))
    .map(({ id, name }) => ({ id, name }));
  return { groups, channels };
}

/** The live folder and the playlists in it. Never throws: a folder that cannot be read is "not there". */
export function readLiveFolder(dir: string): LiveFolder {
  try {
    if (!statSync(dir).isDirectory()) return { path: dir, exists: false, files: [] };
    const files = readdirSync(dir)
      .filter((f) => LOCAL_SOURCE.test(f))
      .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }))
      .slice(0, 200);
    return { path: dir, exists: true, files };
  } catch {
    return { path: dir, exists: false, files: [] };
  }
}

// ------------------------------------------------------------------ checks
const nul = <T extends z.ZodType>(t: T) => t.nullable();
// eslint-disable-next-line no-control-regex
const plainText = (max: number) => z.string().transform((s) => s.normalize('NFC').trim()).pipe(z.string().min(1).max(max).regex(/^[^\x00-\x1f\x7f]*$/, 'no control characters'));
const idList = z.object({ ids: z.array(z.number().int().positive()).max(1000) }).strict();
const channelBody = z
  .object({
    name: plainText(CHANNEL_NAME_MAX),
    groupId: nul(z.number().int().positive()).optional(),
    sourceType: z.enum(['local', 'url']),
    source: z.string().trim().min(1).max(URL_MAX),
    visible: z.boolean().optional(),
  })
  .strict();
const channelPatch = channelBody.partial().strict().refine((o) => Object.keys(o).length > 0, 'nothing to change');
const groupBody = z.object({ name: plainText(GROUP_NAME_MAX) }).strict();
const importBody = z.object({ lines: z.string().max(40_000) }).strict();

function invalid(e: z.ZodError): AppError {
  const details: Record<string, string> = {};
  for (const i of e.issues) details[i.path.length ? i.path.join('.') : 'body'] ??= i.message;
  return new AppError('VALIDATION', { details });
}
function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const r = schema.safeParse(body ?? {});
  if (!r.success) throw invalid(r.error);
  return r.data;
}
const idParam = (v: string): number => {
  if (!/^\d{1,9}$/.test(v)) throw new AppError('NOT_FOUND', { message: 'غير موجود.' });
  return Number(v);
};
const noChannel = () => new AppError('NOT_FOUND', { message: 'لا توجد قناة بهذا الرقم.' });
const noGroup = () => new AppError('NOT_FOUND', { message: 'لا توجد مجموعة بهذا الرقم.' });

/**
 * Why a source cannot be used, or null. A local one: a plain playlist name, in a live folder that
 * exists, with its file there now. An address: http or https, with nothing secret in it.
 */
export function sourceProblem(type: 'local' | 'url', source: string, liveDir: string): string | null {
  if (type === 'local') {
    if (!LOCAL_SOURCE.test(source)) return 'a playlist name like live1.m3u8: letters, digits, "_" and "-" only';
    // By the folder's own listing, letter for letter: on Windows "LIVE1.m3u8" would open
    // "live1.m3u8", and nginx would then be asked for another name than the one saved.
    let names: string[];
    try {
      if (!statSync(liveDir).isDirectory()) throw new Error('not a folder');
      names = readdirSync(liveDir);
    } catch {
      return `the live folder does not exist: ${liveDir}`;
    }
    if (!names.includes(source)) return `no such file in the live folder: ${source}`;
    return null;
  }
  let u: URL;
  try {
    u = new URL(source);
  } catch {
    return 'a full address like http://host/path/list.m3u8';
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'the address must start with http:// or https://';
  if (u.username || u.password) return 'an address with a user name or password in it is shown to every subscriber: not accepted';
  return null;
}

// ------------------------------------------------------------------ changes
export type ChannelInput = z.infer<typeof channelBody>;
export type ChannelPatch = z.infer<typeof channelPatch>;

const groupExists = (db: Db, id: number) => db.prepare('SELECT 1 FROM channel_groups WHERE id = ?').get(id) !== undefined;
const sourceTaken = (db: Db, type: string, source: string, except: number | null) =>
  db.prepare('SELECT 1 FROM channels WHERE source_type = ? AND source = ? AND id IS NOT ?').get(type, source, except) !== undefined;

function checkChannel(db: Db, v: { groupId?: number | null | undefined; sourceType: 'local' | 'url'; source: string }, liveDir: string, except: number | null, checkSource: boolean): void {
  const details: Record<string, string> = {};
  if (v.groupId != null && !groupExists(db, v.groupId)) details.groupId = 'no such group';
  if (checkSource) {
    const why = sourceProblem(v.sourceType, v.source, liveDir);
    if (why) details.source = why;
    else if (sourceTaken(db, v.sourceType, v.source, except)) details.source = 'another channel already uses it';
  }
  if (Object.keys(details).length) throw new AppError('VALIDATION', { details });
}

export function createChannel(db: Db, body: ChannelInput, liveDir: string, now: number): AdminChannel {
  return db.tx(() => {
    checkChannel(db, body, liveDir, null, true);
    const r = db
      .prepare(
        `INSERT INTO channels (name, group_id, source_type, source, visible, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, (SELECT coalesce(max(sort_order), 0) + 1 FROM channels), ?, ?) RETURNING id`,
      )
      .get(body.name, body.groupId ?? null, body.sourceType, body.source, body.visible === false ? 0 : 1, now, now) as { id: number };
    return oneChannel(db, Number(r.id), now) as AdminChannel;
  });
}

export function updateChannel(db: Db, id: number, patch: ChannelPatch, liveDir: string, now: number): AdminChannel {
  return db.tx(() => {
    const cur = oneChannel(db, id, now);
    if (!cur) throw noChannel();
    const next = { groupId: 'groupId' in patch ? patch.groupId : cur.groupId, sourceType: patch.sourceType ?? cur.sourceType, source: patch.source ?? cur.source };
    // The source is looked at only when it changes: a channel whose file is gone for now can still be renamed or hidden.
    const sourceChanged = next.sourceType !== cur.sourceType || next.source !== cur.source;
    checkChannel(db, next, liveDir, id, sourceChanged);
    const cols: [string, unknown][] = [];
    if (patch.name !== undefined) cols.push(['name', patch.name]);
    if ('groupId' in patch) cols.push(['group_id', patch.groupId ?? null]);
    if (sourceChanged) cols.push(['source_type', next.sourceType], ['source', next.source]);
    if (patch.visible !== undefined) cols.push(['visible', patch.visible ? 1 : 0]);
    if (cols.length) db.prepare(`UPDATE channels SET ${cols.map(([c]) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ?`).run(...(cols.map(([, v]) => v) as never[]), now, id);
    // another source: what the checker knew is about the old one
    if (sourceChanged) db.prepare('DELETE FROM channel_health WHERE channel_id = ?').run(id);
    return oneChannel(db, id, now) as AdminChannel;
  });
}

export function orderChannels(db: Db, ids: number[], now: number): void {
  db.tx(() => {
    const all = (db.prepare('SELECT id FROM channels').all() as { id: number }[]).map((r) => Number(r.id));
    if (ids.length !== all.length || new Set(ids).size !== ids.length || !all.every((id) => ids.includes(id))) throw new AppError('VALIDATION', { details: { ids: 'every channel exactly once' } });
    const set = db.prepare('UPDATE channels SET sort_order = ?, updated_at = ? WHERE id = ? AND sort_order <> ?');
    ids.forEach((id, i) => set.run(i + 1, now, id, i + 1));
  });
}

export function createGroup(db: Db, name: string): AdminGroup {
  return db.tx(() => {
    if (db.prepare('SELECT 1 FROM channel_groups WHERE name = ?').get(name)) throw new AppError('VALIDATION', { details: { name: 'a group with this name exists' } });
    const r = db.prepare('INSERT INTO channel_groups (name, sort_order) VALUES (?, (SELECT coalesce(max(sort_order), 0) + 1 FROM channel_groups)) RETURNING id').get(name) as { id: number };
    return listAdminGroups(db).find((g) => g.id === Number(r.id)) as AdminGroup;
  });
}
export function renameGroup(db: Db, id: number, name: string): AdminGroup {
  return db.tx(() => {
    if (!groupExists(db, id)) throw noGroup();
    if (db.prepare('SELECT 1 FROM channel_groups WHERE name = ? AND id <> ?').get(name, id)) throw new AppError('VALIDATION', { details: { name: 'a group with this name exists' } });
    db.prepare('UPDATE channel_groups SET name = ? WHERE id = ?').run(name, id);
    return listAdminGroups(db).find((g) => g.id === id) as AdminGroup;
  });
}
export function orderGroups(db: Db, ids: number[]): void {
  db.tx(() => {
    const all = listAdminGroups(db).map((g) => g.id);
    if (ids.length !== all.length || new Set(ids).size !== ids.length || !all.every((id) => ids.includes(id))) throw new AppError('VALIDATION', { details: { ids: 'every group exactly once' } });
    const set = db.prepare('UPDATE channel_groups SET sort_order = ? WHERE id = ?');
    ids.forEach((id, i) => set.run(i + 1, id));
  });
}
export function deleteGroup(db: Db, id: number): void {
  db.tx(() => {
    if (!groupExists(db, id)) throw noGroup();
    const n = Number((db.prepare('SELECT count(*) AS n FROM channels WHERE group_id = ?').get(id) as { n: number }).n);
    if (n > 0) throw new AppError('CONFLICT', { message: `في هذه المجموعة ${n} قناة: انقلها إلى مجموعة أخرى أولاً.`, details: { channels: n } });
    db.prepare('DELETE FROM channel_groups WHERE id = ?').run(id);
  });
}

/**
 * Many channels at once: one a line, "name,file or address,group" (the group may be left out; a
 * group that does not exist is made). Both commas are taken, the Latin and the Arabic one.
 * All or nothing: one bad line and nothing is added; every bad line is named.
 */
export function importChannels(db: Db, text: string, liveDir: string, now: number): { added: number; groupsAdded: string[] } {
  const rows = text.split(/\r?\n/).map((l, i) => ({ n: i + 1, text: l.trim() })).filter((l) => l.text !== '');
  if (!rows.length) throw new AppError('VALIDATION', { details: { lines: 'nothing to import' } });
  if (rows.length > IMPORT_MAX_LINES) throw new AppError('VALIDATION', { details: { lines: `${IMPORT_MAX_LINES} lines at most` } });
  return db.tx(() => {
    const details: Record<string, string> = {};
    const seen = new Set<string>();
    const wanted: { name: string; type: 'local' | 'url'; source: string; group: string | null }[] = [];
    for (const row of rows) {
      const parts = row.text.split(/[,\u060C]/).map((p) => p.trim());
      const [rawName = '', source = '', ...rest] = parts;
      const group = rest.join(' ').trim();
      const name = plainText(CHANNEL_NAME_MAX).safeParse(rawName);
      const groupName = group === '' ? null : plainText(GROUP_NAME_MAX).safeParse(group);
      const type: 'local' | 'url' = /^https?:\/\//i.test(source) ? 'url' : 'local';
      const key = `line ${row.n}`;
      if (!name.success) details[key] = `the name: 1 to ${CHANNEL_NAME_MAX} characters`;
      else if (source === '' || source.length > URL_MAX) details[key] = 'name,file or address,group';
      else if (groupName && !groupName.success) details[key] = `the group: ${GROUP_NAME_MAX} characters at most`;
      else {
        const why = sourceProblem(type, source, liveDir);
        if (why) details[key] = why;
        else if (seen.has(`${type}:${source}`)) details[key] = 'the same file or address is on an earlier line';
        else if (sourceTaken(db, type, source, null)) details[key] = 'a channel already uses it';
        else wanted.push({ name: name.data, type, source, group: groupName ? groupName.data : null });
      }
      seen.add(`${type}:${source}`);
    }
    if (Object.keys(details).length) throw new AppError('VALIDATION', { details });
    const groupsAdded: string[] = [];
    const groupId = (name: string | null): number | null => {
      if (name === null) return null;
      const g = db.prepare('SELECT id FROM channel_groups WHERE name = ?').get(name) as { id: number } | undefined;
      if (g) return Number(g.id);
      groupsAdded.push(name);
      return createGroup(db, name).id;
    };
    const add = db.prepare(
      `INSERT INTO channels (name, group_id, source_type, source, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, (SELECT coalesce(max(sort_order), 0) + 1 FROM channels), ?, ?)`,
    );
    for (const w of wanted) add.run(w.name, groupId(w.group), w.type, w.source, now, now);
    return { added: wanted.length, groupsAdded };
  });
}

// ------------------------------------------------------------------ logos
/** The kind of a picture by its first bytes, or null: the name and the Content-Type are not believed. */
export function imageKind(b: Buffer): 'png' | 'jpg' | 'webp' | null {
  if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
  if (b.length >= 12 && b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return 'webp';
  return null;
}
const logosDir = (dataDir: string) => path.join(dataDir, 'logos');
const removeLogoFile = (dataDir: string, file: string | null): void => {
  // only names this module writes: <digits>.<png|jpg|webp>
  if (file && /^\d{1,9}\.(png|jpg|webp)$/.test(file)) rmSync(path.join(logosDir(dataDir), file), { force: true });
};

export function setLogo(db: Db, dataDir: string, id: number, picture: Buffer, now: number): AdminChannel {
  const kind = imageKind(picture);
  if (picture.length === 0 || picture.length > LOGO_MAX_BYTES || !kind) throw new AppError('VALIDATION', { details: { logo: 'a PNG, JPEG or WebP picture, 512 KB at most' } });
  const row = db.prepare('SELECT logo_file FROM channels WHERE id = ?').get(id) as { logo_file: string | null } | undefined;
  if (!row) throw noChannel();
  const dir = logosDir(dataDir);
  mkdirSync(dir, { recursive: true });
  const file = `${id}.${kind}`;
  const tmp = path.join(dir, `${file}.tmp`);
  writeFileSync(tmp, picture);
  renameSync(tmp, path.join(dir, file));
  if (row.logo_file !== file) removeLogoFile(dataDir, row.logo_file);
  db.prepare('UPDATE channels SET logo_file = ?, updated_at = ? WHERE id = ?').run(file, now, id);
  return oneChannel(db, id, now) as AdminChannel;
}

export function clearLogo(db: Db, dataDir: string, id: number, now: number): AdminChannel {
  const row = db.prepare('SELECT logo_file FROM channels WHERE id = ?').get(id) as { logo_file: string | null } | undefined;
  if (!row) throw noChannel();
  db.prepare('UPDATE channels SET logo_file = NULL, updated_at = ? WHERE id = ?').run(now, id);
  removeLogoFile(dataDir, row.logo_file);
  return oneChannel(db, id, now) as AdminChannel;
}

export function deleteChannel(db: Db, dataDir: string, id: number): void {
  const row = db.prepare('SELECT logo_file FROM channels WHERE id = ?').get(id) as { logo_file: string | null } | undefined;
  if (!row) throw noChannel();
  db.prepare('DELETE FROM channels WHERE id = ?').run(id);
  removeLogoFile(dataDir, row.logo_file);
}

// ------------------------------------------------------------------ routes
export function liveRoutes(app: FastifyInstance, d: LiveDeps): void {
  const nowS = () => Math.floor((d.now ?? Date.now)() / 1000);
  const everything = () => ({ liveDir: readLiveFolder(d.liveDir()), groups: listAdminGroups(d.db), channels: listAdminChannels(d.db, nowS()) });
  const who = (req: { admin?: { username: string } | undefined }) => req.admin?.username;

  app.get('/api/live/channels', async () => {
    const p = d.policy?.();
    // the channels stay open in maintenance unless the owner closed them too (contract 1.7)
    if (p?.maintenance && p.liveExempt === false) throw maintenanceError(p);
    return listLive(d.db, nowS());
  });

  app.get('/api/admin/channels', async () => everything());

  app.post('/api/admin/channels', async (req, reply) => {
    const c = createChannel(d.db, parse(channelBody, req.body), d.liveDir(), nowS());
    req.log.info({ admin: who(req), channel: c.id }, 'channel added');
    return reply.code(201).send(c);
  });

  app.post('/api/admin/channels/alerts/seen', async (req) => {
    const n = closeAlerts(d.db);
    req.log.info({ admin: who(req), alerts: n }, 'channel alerts seen');
    return everything();
  });

  app.put('/api/admin/channels/order', async (req) => {
    orderChannels(d.db, parse(idList, req.body).ids, nowS());
    req.log.info({ admin: who(req) }, 'channels reordered');
    return everything();
  });

  app.post('/api/admin/channels/import', async (req) => {
    const r = importChannels(d.db, parse(importBody, req.body).lines, d.liveDir(), nowS());
    req.log.info({ admin: who(req), added: r.added }, 'channels imported');
    return { ...r, ...everything() };
  });

  app.put<{ Params: { id: string } }>('/api/admin/channels/:id', async (req) => {
    const id = idParam(req.params.id);
    const patch = parse(channelPatch, req.body);
    const c = updateChannel(d.db, id, patch, d.liveDir(), nowS());
    req.log.info({ admin: who(req), channel: id, fields: Object.keys(patch) }, 'channel changed');
    return c;
  });

  app.delete<{ Params: { id: string } }>('/api/admin/channels/:id', async (req, reply) => {
    const id = idParam(req.params.id);
    deleteChannel(d.db, d.dataDir, id);
    req.log.info({ admin: who(req), channel: id }, 'channel deleted');
    return reply.code(204).send();
  });

  // The picture arrives as the body itself. Only for these three kinds, and only as bytes.
  app.addContentTypeParser([...LOGO_TYPES], { parseAs: 'buffer', bodyLimit: LOGO_MAX_BYTES }, (_req, body, done) => done(null, body));
  app.post<{ Params: { id: string } }>('/api/admin/channels/:id/logo', { bodyLimit: LOGO_MAX_BYTES }, async (req) => {
    const id = idParam(req.params.id);
    if (!Buffer.isBuffer(req.body)) throw new AppError('VALIDATION', { details: { logo: 'a PNG, JPEG or WebP picture, 512 KB at most' } });
    const c = setLogo(d.db, d.dataDir, id, req.body, nowS());
    req.log.info({ admin: who(req), channel: id, bytes: req.body.length }, 'channel logo set');
    return c;
  });
  app.delete<{ Params: { id: string } }>('/api/admin/channels/:id/logo', async (req) => {
    const id = idParam(req.params.id);
    const c = clearLogo(d.db, d.dataDir, id, nowS());
    req.log.info({ admin: who(req), channel: id }, 'channel logo removed');
    return c;
  });

  app.post('/api/admin/channel-groups', async (req, reply) => {
    const g = createGroup(d.db, parse(groupBody, req.body).name);
    req.log.info({ admin: who(req), group: g.id }, 'channel group added');
    return reply.code(201).send(g);
  });
  app.put('/api/admin/channel-groups/order', async (req) => {
    orderGroups(d.db, parse(idList, req.body).ids);
    return everything();
  });
  app.put<{ Params: { id: string } }>('/api/admin/channel-groups/:id', async (req) => renameGroup(d.db, idParam(req.params.id), parse(groupBody, req.body).name));
  app.delete<{ Params: { id: string } }>('/api/admin/channel-groups/:id', async (req, reply) => {
    deleteGroup(d.db, idParam(req.params.id));
    return reply.code(204).send();
  });
}
