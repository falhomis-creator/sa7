// T060 — The nightly clean-up (data-model.md, "الصيانة الدورية للقاعدة").

import { describe, expect, it } from 'vitest';
import { openDatabase } from '../../src/db/db.js';
import { nightlyCleanup } from '../../src/db/housekeeping.js';
import { migrate } from '../../src/db/migrate.js';

const NOW = Date.parse('2026-12-02T01:30:00Z'); // 04:30 in Yemen, 2 December
const S = Math.floor(NOW / 1000);

function fresh() {
  const db = openDatabase(':memory:');
  migrate(db);
  return db;
}
const blocked = (db: ReturnType<typeof fresh>, day: string, ip = '10.9.0.1') =>
  db.prepare("INSERT INTO blocked_log (day, ip, reason, count, first_at, last_at) VALUES (?, ?, 'blocked_agent', 5, 0, 0)").run(day, ip);

describe('nightlyCleanup', () => {
  it('keeps today and the 30 days before it (Yemen days) in blocked_log', () => {
    const db = fresh();
    for (const d of ['2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03', '2026-12-02']) blocked(db, d);
    expect(nightlyCleanup(db, NOW)).toEqual({ blocked: 2, sessions: 0, syncRuns: 0, reports: 0, matches: 0, views: 0, nas: 0, downloads: 0, predictions: 0, raffleEntries: 0, error: null });
    expect(db.prepare('SELECT day FROM blocked_log ORDER BY day').all().map((r) => (r as { day: string }).day)).toEqual(['2026-11-02', '2026-11-03', '2026-12-02']);
  });

  it('counts the day in Yemen, not in UTC: at 01:00 Yemen time it is already the next day', () => {
    const db = fresh();
    blocked(db, '2026-11-01');
    blocked(db, '2026-11-02');
    // 21:30 UTC on 1 December is 00:30 on 2 December in Yemen: 1 November is now 31 days old (in UTC it would still be 30)
    expect(nightlyCleanup(db, Date.parse('2026-12-01T21:30:00Z')).blocked).toBe(1);
    expect(db.prepare('SELECT day FROM blocked_log').all()).toEqual([{ day: '2026-11-02' }]);
  });

  it('removes ended admin sessions: past their end, or 12 hours without activity', () => {
    const db = fresh();
    db.prepare("INSERT INTO admin_users (id, username, password_hash) VALUES (1, 'owner', 'x')").run();
    const add = (id: string, lastSeen: number, expires: number) =>
      db.prepare('INSERT INTO admin_sessions (id_hash, user_id, last_seen_at, expires_at, ip) VALUES (?, 1, ?, ?, ?)').run(id, lastSeen, expires, '10.0.0.1');
    add('live', S - 3600, S + 86_400);
    add('idle', S - 12 * 3600, S + 86_400);
    add('ended', S - 60, S);
    expect(nightlyCleanup(db, NOW).sessions).toBe(2);
    expect(db.prepare('SELECT id_hash FROM admin_sessions').all()).toEqual([{ id_hash: 'live' }]);
  });

  it('keeps the last 500 sync runs, and never one that is running', () => {
    const db = fresh();
    const add = db.prepare("INSERT INTO sync_runs (kind, source, started_at, status) VALUES ('incremental', 'timer', 0, ?)");
    add.run('running');
    for (let i = 0; i < 510; i++) add.run('ok');
    expect(nightlyCleanup(db, NOW).syncRuns).toBe(10);
    expect(db.prepare("SELECT count(*) AS n FROM sync_runs WHERE status = 'running'").get()).toEqual({ n: 1 });
  });

  it('removes reports resolved more than 180 days ago; open ones stay whatever their age (T096)', () => {
    const db = fresh();
    const add = db.prepare("INSERT INTO reports (title_jf_id, kind, device, client_hash, status, created_at, resolved_at) VALUES ('t', 'other', 'ios', 'h', ?, 0, ?)");
    add.run('resolved', S - 181 * 86_400);
    add.run('resolved', S - 179 * 86_400);
    add.run('open', null);
    expect(nightlyCleanup(db, NOW).reports).toBe(1);
    expect(db.prepare('SELECT status, resolved_at FROM reports ORDER BY id').all()).toEqual([{ status: 'resolved', resolved_at: S - 179 * 86_400 }, { status: 'open', resolved_at: null }]);
  });

  it('removes viewings of titles and live channels started more than 30 days ago (FR-803, T104)', () => {
    const db = fresh();
    const title = db.prepare("INSERT INTO view_events (title_jf_id, client_hash, device, route, started_at) VALUES (?, 'h', 'ios', 'a', ?)");
    title.run('old', S - 30 * 86_400 - 1);
    title.run('edge', S - 30 * 86_400);
    title.run('new', S - 3600);
    const live = db.prepare("INSERT INTO live_views (channel_id, client_hash, device, started_at) VALUES (?, 'h', 'android', ?)");
    live.run(1, S - 31 * 86_400);
    live.run(2, S - 29 * 86_400);
    expect(nightlyCleanup(db, NOW).views).toBe(2);
    expect(db.prepare('SELECT title_jf_id FROM view_events ORDER BY id').all()).toEqual([{ title_jf_id: 'edge' }, { title_jf_id: 'new' }]);
    expect(db.prepare('SELECT channel_id FROM live_views').all()).toEqual([{ channel_id: 2 }]);
  });

  it('never throws: a database it cannot use gives the error back', () => {
    const db = fresh();
    db.close();
    expect(nightlyCleanup(db, NOW).error).toMatch(/./);
  });
});
