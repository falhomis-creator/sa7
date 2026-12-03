// T060 — The nightly clean-up of the database (data-model.md, "الصيانة الدورية للقاعدة").
//
// Runs after the nightly full sync and once at start-up (so a server restarted every day after
// the nightly hour is still cleaned). Whatever Jellyfin's state: none of this needs it.
//   blocked_log     days older than 30 (FR-208): today and the 30 days before it are kept
//   admin_sessions  ended: past expires_at, or 12 hours without activity
//   sync_runs       beyond the last 500
//   reports         resolved more than 180 days ago (T096)
//   matches         kicked off more than 7 days ago (T100)
// then PRAGMA optimize and the search index's own optimize. Tables that later tasks add
// (view_events) join this list with their tasks.
// Never throws: a failed clean-up must not stop the backend; it is tried again the next night.

import { yemenClock } from '../jellyfin/schedule.js';
import type { Db } from './db.js';
import { deleteOldMatches } from '../matches/store.js';

export const BLOCKED_KEEP_DAYS = 30;
const SESSION_IDLE_S = 12 * 3600;
const SYNC_RUNS_KEEP = 500;
export const REPORTS_KEEP_DAYS = 180;

export interface Housekeeping {
  blocked: number;
  sessions: number;
  syncRuns: number;
  reports: number;
  matches: number;
  error: string | null;
}

export function nightlyCleanup(db: Db, nowMs: number = Date.now()): Housekeeping {
  const out: Housekeeping = { blocked: 0, sessions: 0, syncRuns: 0, reports: 0, matches: 0, error: null };
  try {
    const cutoffDay = yemenClock(nowMs - BLOCKED_KEEP_DAYS * 86_400_000).day;
    const nowS = Math.floor(nowMs / 1000);
    db.tx(() => {
      out.blocked = Number(db.prepare('DELETE FROM blocked_log WHERE day < ?').run(cutoffDay).changes);
      out.sessions = Number(db.prepare('DELETE FROM admin_sessions WHERE expires_at <= ? OR last_seen_at <= ?').run(nowS, nowS - SESSION_IDLE_S).changes);
      out.syncRuns = Number(
        db.prepare("DELETE FROM sync_runs WHERE status <> 'running' AND id NOT IN (SELECT id FROM sync_runs ORDER BY id DESC LIMIT ?)").run(SYNC_RUNS_KEEP).changes,
      );
      out.reports = Number(db.prepare("DELETE FROM reports WHERE status = 'resolved' AND resolved_at < ?").run(nowS - REPORTS_KEEP_DAYS * 86_400).changes);
      out.matches = deleteOldMatches(db, nowS);
    });
    db.raw.exec('PRAGMA optimize');
    db.raw.exec("INSERT INTO titles_fts (titles_fts) VALUES ('optimize')");
  } catch (err) {
    out.error = err instanceof Error ? err.message : String(err);
  }
  return out;
}
