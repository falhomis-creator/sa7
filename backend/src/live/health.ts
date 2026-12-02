// T080 — The checker of the live channels (FR-1404, amendment 11; data-model.md "channel_health").
//
// Every minute it looks at the playlist of each channel that is a file in the live folder:
//   - the file is not there                       -> "missing"
//   - its newest segment's number moved since the last look -> "ok"
//   - it did not move in two looks in a row        -> "stalled" (the program writing it has stopped)
// A playlist is rewritten with every segment, a few seconds apart, so a whole minute without a new
// sequence already means a stop; two looks keep one slow moment from raising an alarm.
// A playlist without a sequence tag is judged by the time it was last written.
// A playlist that only lists qualities (a master playlist) is written once and never again: the
// channel is judged by the first quality it lists, the file a player goes on to read (T083).
//
// When a channel subscribers can see goes from working to stopped, its alert opens: it is counted in
// the header of /admin (GET /api/admin/me, channelsDown) and listed on the channels page until the
// owner says he has seen it. A channel that comes back is "ok" again at once; its alert stays, so a
// stop during the night is still known in the morning.
//
// Channels at an outside address are not looked at (owner decision): the server would spend its
// own internet on it every minute, and what the server can reach is not what a phone can reach.
// Nothing here touches the video: a look reads a text file of a few lines.

import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/db.js';
import type { ChannelStatus } from './channels.js';

export const CHECK_INTERVAL_MS = 60_000;
/** Looks in a row without progress before a channel is "stalled". */
export const STALLED_AFTER = 2;
/** A state older than this was written by a checker that no longer runs: it is shown as "unknown". */
export const STALE_AFTER_S = 300;

export interface HealthDeps {
  db: Db;
  liveDir: () => string;
  now?: () => number;
  log?: { info(msg: string): void; warn(msg: string): void };
}

interface Row {
  id: number;
  name: string;
  source: string;
  visible: number;
  status: ChannelStatus | null;
  media_sequence: number | null;
  last_change_at: number | null;
  fail_count: number | null;
  alert_open: number | null;
}

/** What one look at a playlist file tells. */
export type Look = { kind: 'missing' } | { kind: 'unreadable' } | { kind: 'found'; marker: number; ended: boolean };

/** A playlist beside the channel's own, by the names nginx serves (as LOCAL_SOURCE in channels.ts). */
const SIBLING = /^[A-Za-z0-9_-]{1,80}\.m3u8$/;

/** The first quality a master playlist lists, when it is a file in the same folder; null otherwise. */
export function firstVariant(text: string): string | null {
  let next = false;
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim();
    if (l.startsWith('#EXT-X-STREAM-INF')) next = true;
    else if (next && l !== '' && !l.startsWith('#')) return SIBLING.test(l) ? l : null;
  }
  return null;
}

/**
 * The marker that moves while a channel runs: the number of its newest segment (#EXT-X-MEDIA-SEQUENCE
 * plus the segments after the first), or without that tag the second the file was last written. A playlist that says it has ended (#EXT-X-ENDLIST) is found but ended.
 * A master playlist is followed once to its first quality; a quality that is missing is a channel
 * that is missing.
 */
export function lookAt(file: string, follow = true): Look {
  let text: string;
  let mtime: number;
  try {
    mtime = Math.floor(statSync(file).mtimeMs / 1000);
    text = readFileSync(file, 'utf8');
  } catch (e) {
    // gone, or the folder itself is gone; anything else (the writer holds it this instant) says nothing this time
    const code = (e as NodeJS.ErrnoException).code;
    return code === 'ENOENT' || code === 'ENOTDIR' ? { kind: 'missing' } : { kind: 'unreadable' };
  }
  const variant = follow ? firstVariant(text) : null;
  if (variant) return lookAt(path.join(path.dirname(file), variant), false);
  const m = /^#EXT-X-MEDIA-SEQUENCE:\s*(\d{1,15})\s*$/m.exec(text);
  // the number of the newest segment, not of the first: while a channel that just started fills its
  // list (a minute with six segments of ten seconds) the first number stays where it is
  const segments = text.split(/\r?\n/).filter((l) => l.trim() !== '' && !l.trim().startsWith('#')).length;
  return { kind: 'found', marker: m ? Number(m[1]) + Math.max(segments, 1) - 1 : mtime, ended: /^#EXT-X-ENDLIST\s*$/m.test(text) };
}

export interface CheckResult {
  checked: number;
  /** Channels whose alert opened in this round (visible ones that went from working to stopped). */
  opened: { id: number; name: string; status: ChannelStatus }[];
}

const isDown = (s: ChannelStatus | null): boolean => s === 'stalled' || s === 'missing';

export class LiveHealth {
  private timer: NodeJS.Timeout | null = null;
  private first: NodeJS.Timeout | null = null;
  private readonly d: HealthDeps;
  constructor(d: HealthDeps) {
    this.d = d;
  }

  /** One round over every local channel. Never throws: a failure is logged and the next round tries again. */
  check(): CheckResult {
    const now = Math.floor((this.d.now ?? Date.now)() / 1000);
    const opened: CheckResult['opened'] = [];
    let checked = 0;
    try {
      const dir = this.d.liveDir();
      const rows = this.d.db
        .prepare(
          `SELECT c.id, c.name, c.source, c.visible, h.status, h.media_sequence, h.last_change_at, h.fail_count, h.alert_open
           FROM channels c LEFT JOIN channel_health h ON h.channel_id = c.id WHERE c.source_type = 'local' ORDER BY c.id`,
        )
        .all() as unknown as Row[];
      const save = this.d.db.prepare(
        `INSERT INTO channel_health (channel_id, status, media_sequence, last_change_at, checked_at, fail_count, alert_open) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(channel_id) DO UPDATE SET status = excluded.status, media_sequence = excluded.media_sequence, last_change_at = excluded.last_change_at,
           checked_at = excluded.checked_at, fail_count = excluded.fail_count, alert_open = excluded.alert_open`,
      );
      this.d.db.tx(() => {
        for (const r of rows) {
          const look = lookAt(path.join(dir, r.source));
          if (look.kind === 'unreadable') continue; // no news: the state stays, and so does its time
          checked++;
          const before = r.status ?? 'unknown';
          let status: ChannelStatus = before;
          let marker = r.media_sequence;
          let changedAt = r.last_change_at;
          let fails = Number(r.fail_count ?? 0);
          if (look.kind === 'missing') {
            status = 'missing';
            fails += 1;
          } else if (r.media_sequence === null) {
            // the first look, or the first since the file came back: nothing to compare with yet
            marker = look.marker;
            fails = look.ended ? fails + 1 : 0;
            if (before === 'missing') status = 'unknown';
          } else if (look.marker !== Number(r.media_sequence) && !look.ended) {
            status = 'ok';
            marker = look.marker;
            changedAt = now;
            fails = 0;
          } else {
            fails += 1;
            marker = look.marker;
          }
          if (look.kind === 'found' && fails >= STALLED_AFTER) status = 'stalled';
          // a file that is gone has no sequence to continue from when it returns
          if (look.kind === 'missing') marker = null;
          const opens = r.visible === 1 && isDown(status) && !isDown(before);
          if (opens) opened.push({ id: Number(r.id), name: r.name, status });
          save.run(r.id, status, marker, changedAt, now, fails, opens ? 1 : Number(r.alert_open ?? 0));
        }
      });
      for (const o of opened) this.d.log?.warn(`live channel "${o.name}" (#${o.id}) is ${o.status}`);
    } catch (e) {
      this.d.log?.warn(`live channels check failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    return { checked, opened };
  }

  /** The first look a few seconds after the start, then one a minute. */
  start(intervalMs = CHECK_INTERVAL_MS, firstAfterMs = 5_000): void {
    if (this.timer) return;
    this.first = setTimeout(() => this.check(), firstAfterMs);
    this.first.unref();
    this.timer = setInterval(() => this.check(), intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.first) clearTimeout(this.first);
    if (this.timer) clearInterval(this.timer);
    this.first = null;
    this.timer = null;
  }
}

/** The state to show: what the checker wrote, unless it wrote it too long ago to be believed. */
export function shownStatus(status: ChannelStatus | null, checkedAt: number | null, now: number): ChannelStatus {
  if (!status || checkedAt === null) return 'unknown';
  return now - Number(checkedAt) > STALE_AFTER_S ? 'unknown' : status;
}

/** Channels with an open alert, for the header and the channels page. */
export function openAlerts(db: Db): number {
  return Number((db.prepare('SELECT count(*) AS n FROM channel_health WHERE alert_open = 1').get() as { n: number }).n);
}

/** The owner has seen them: every alert closes. A channel still stopped stays marked stopped, without counting. */
export function closeAlerts(db: Db): number {
  return Number(db.prepare('UPDATE channel_health SET alert_open = 0 WHERE alert_open = 1').run().changes);
}
