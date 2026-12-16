// T060 — The nightly clean-up of the database (data-model.md, "الصيانة الدورية للقاعدة").
//
// Runs after the nightly full sync and once at start-up (so a server restarted every day after
// the nightly hour is still cleaned). Whatever Jellyfin's state: none of this needs it.
//   blocked_log     days older than 30 (FR-208): today and the 30 days before it are kept
//   admin_sessions  ended: past expires_at, or 12 hours without activity
//   sync_runs       beyond the last 500
//   reports         resolved more than 180 days ago (T096)
//   matches         kicked off more than 7 days ago (T100)
//   view_events     and live_views: started more than 30 days ago (FR-803, T104)
//   nas_scans       beyond the last 200; nas_folders gone for more than 90 days (decision ق-02.10)
//   nas_ops         beyond the last 200 (decision ق-05.10)
//   download_usage  days older than 35; download_links and download_limits that ended; download_clients
//                   unseen for 35 days with no totals and no limit (decision ق-01.12)
//   download_hours  older than 9 days (T130.1, decision ق-11.77)
//   raffle entries  of raffle rounds closed more than 90 days ago (T141.1); the rounds and the
//                   winners' log stay
//   predictions     of match rounds closed more than 90 days ago (T129.5); the rounds and the
//                   winners' log stay
// then PRAGMA optimize and the search index's own optimize.
// Never throws: a failed clean-up must not stop the backend; it is tried again the next night.

import { yemenClock } from '../jellyfin/schedule.js';
import type { Db } from './db.js';
import { deleteOldMatches } from '../matches/store.js';
import { deleteOldViews } from '../stats/views.js';
import { deleteOldTreeRows } from '../nas/tree.js';
import { deleteOldNasRows } from '../nas/watch.js';
import { deleteOldDownloadRows } from '../downloads/clients.js';
import { deleteOldPredictions } from '../cards/predict.js';
import { deleteOldRaffleEntries } from '../cards/raffle.js';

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
  /** T104: viewing events of titles and live channels. */
  views: number;
  /** Decision ق-02: old looks at the NAS folders, and folders long gone. */
  nas: number;
  /** Decision ق-01: old download totals, ended links and limits, clients long unseen. */
  downloads: number;
  /** T129.5: predictions of match rounds closed long ago. */
  predictions: number;
  /** T141.1: entries of raffle rounds closed long ago. */
  raffleEntries: number;
  error: string | null;
}

export function nightlyCleanup(db: Db, nowMs: number = Date.now()): Housekeeping {
  const out: Housekeeping = { blocked: 0, sessions: 0, syncRuns: 0, reports: 0, matches: 0, views: 0, nas: 0, downloads: 0, predictions: 0, raffleEntries: 0, error: null };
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
      out.views = deleteOldViews(db, nowS);
      // ق-14.13: the picture of the NAS's folders counts with the NAS rows
      out.nas = deleteOldNasRows(db, nowS) + deleteOldTreeRows(db, nowS);
      out.downloads = deleteOldDownloadRows(db, nowMs);
      out.predictions = deleteOldPredictions(db, nowS);
      out.raffleEntries = deleteOldRaffleEntries(db, nowS);
    });
    db.raw.exec('PRAGMA optimize');
    db.raw.exec("INSERT INTO titles_fts (titles_fts) VALUES ('optimize')");
  } catch (err) {
    out.error = err instanceof Error ? err.message : String(err);
  }
  return out;
}
