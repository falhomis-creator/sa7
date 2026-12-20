import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../src/db/db.js';
import { checksumOf, loadMigrations, migrate, MIGRATIONS_DIR, MigrationError } from '../../src/db/migrate.js';

const open: Db[] = [];
const tmp = (p: string): string => mkdtempSync(join(tmpdir(), p));
const newDb = (): Db => {
  const db = openDatabase(join(tmp('sa7-m-'), 'sa7.db'));
  open.push(db);
  return db;
};
afterEach(() => {
  while (open.length) open.pop()?.close();
});

/** A migrations folder with the given files. */
const dirWith = (files: Record<string, string>): string => {
  const d = tmp('sa7-mig-');
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(d, name), sql);
  return d;
};
const tables = (db: Db): string[] =>
  (db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'titles_fts_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name);

/** The migrations that ship: add the new number here with its tables below. */
const SHIPPED = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24];

describe('001_init', () => {
  it('creates the foundation tables listed in data-model.md, 002_live the live channels, 003_community the announcements, requests and reports, 004_matches the matches, 005_stats the viewing events and picks, 006_downloads the episodes that differ from their series, 007_nas_watch the NAS folders no library holds, 008_download_clients who downloads and the speed of one subscriber, 009_nas_ops the links and syncs asked from the panel, 010_latest_year the years a title is listed under, 011_stale the room and the viewings of each title, 012_match_names the long name of each team, 013_free_cards the pools, the uploads, the cards and their winners, 014_predictions the matches opened for predictions and the predictions, 015_download_hours the downloads per hour, 016_predict_tiers no table (two columns and an index of prediction_rounds), 017_cards_per_winner no table (a column of prediction_rounds and one of card_wins), 018_predict_paths_names no table, 019_search_names no table (a column of titles and one of title_overrides), 020_folders the folders of the catalogue and the picture of the NAS, 021_browse_folders no table (two columns of sections), 022_match_source no table (columns of matches and provider_state), 023_raffles the raffles, their rounds and their entries (and card_batches, cards and card_wins built again), 024_raffle_excluded no table (a column of raffle_entries)', () => {
    const db = newDb();
    const r = migrate(db);
    expect(r.applied.map((m) => m.version)).toEqual(SHIPPED);
    expect(r.current).toBe(24);
    expect(tables(db)).toEqual([
      'admin_sessions', 'admin_users', 'announcements', 'blocked_log', 'card_batches', 'card_pools', 'card_wins', 'cards', 'catalog_folders', 'channel_groups', 'channel_health', 'channels', 'competitions', 'download_clients', 'download_hours', 'download_limits', 'download_links', 'download_log_position', 'download_usage', 'episode_overrides', 'episodes', 'genres', 'live_views', 'match_rules', 'matches',
      'media_files', 'name_map', 'nas_folders', 'nas_ops', 'nas_scans', 'nas_shares', 'nas_tree', 'nas_tree_runs', 'nas_tree_shares', 'picks', 'prediction_rounds', 'predictions', 'provider_state', 'raffle_entries', 'raffle_rounds', 'raffles', 'reports', 'request_votes', 'requests', 'schema_migrations', 'seasons', 'sections', 'settings', 'settings_audit', 'size_runs', 'sync_runs', 'tabs', 'title_genres', 'title_overrides', 'title_sizes', 'title_views', 'title_years', 'titles', 'titles_fts', 'view_events',
    ]);
    expect(db.prepare('SELECT name FROM tabs ORDER BY sort_order').all()).toEqual([
      { name: 'أفلام' }, { name: 'مسلسلات' }, { name: 'منوعات' }, { name: 'صوتيات' },
    ]);
    const triggers = db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name").all();
    expect(triggers).toEqual([{ name: 'titles_fts_ad' }, { name: 'titles_fts_ai' }, { name: 'titles_fts_au' }]);
  });

  it('keeps the search index in step with titles and cascades from sections', () => {
    const db = newDb();
    migrate(db);
    db.raw.exec(`INSERT INTO sync_runs (kind, source) VALUES ('full', 'boot');
      INSERT INTO sections (jf_id, jf_name, kind, status) VALUES ('${'a'.repeat(32)}', 'الأفلام العربية', 'movies', 'active');`);
    db.prepare(`INSERT INTO titles (jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run)
                VALUES (?, 1, 'movie', 'سهرة كوميدية', 'سهرة كوميدية', unixepoch(), 'سهره كوميديه كوميد', 1)`).run('b'.repeat(32));
    const hits = (q: string) => db.prepare('SELECT rowid FROM titles_fts WHERE titles_fts MATCH ?').all(q).length;
    expect(hits('"كوميد"*')).toBe(1);
    db.raw.exec("UPDATE titles SET search_text = 'اكشن' WHERE id = 1");
    expect(hits('"كوميد"*')).toBe(0);
    expect(hits('"اكشن"*')).toBe(1);
    db.raw.exec('DELETE FROM sections WHERE id = 1');
    expect(db.prepare('SELECT count(*) AS n FROM titles').get()).toEqual({ n: 0 });
    db.raw.exec("INSERT INTO titles_fts (titles_fts) VALUES ('integrity-check')");
  });

  it('rejects values of the wrong type or outside the allowed set', () => {
    const db = newDb();
    migrate(db);
    expect(() => db.raw.exec("INSERT INTO tabs (name, sort_order) VALUES ('x', 'first')")).toThrow();
    expect(() => db.raw.exec("INSERT INTO sections (jf_id, jf_name, kind, status) VALUES ('x', 'x', 'movies', 'deleted')")).toThrow();
    expect(() => db.raw.exec("INSERT INTO settings (key, value) VALUES ('k', 'not json')")).toThrow();
  });
});

describe('migrate', () => {
  it('is a no-op the second time', () => {
    const db = newDb();
    migrate(db);
    const again = migrate(db);
    expect(again.applied).toEqual([]);
    expect(again.current).toBe(24);
  });

  it('applies new files in number order and records each', () => {
    const db = newDb();
    const dir = dirWith({
      '001_a.sql': 'CREATE TABLE a (x INTEGER) STRICT;',
      '002_b.sql': 'CREATE TABLE b (x INTEGER) STRICT;',
    });
    expect(migrate(db, { dir }).applied.map((m) => m.name)).toEqual(['a', 'b']);
    writeFileSync(join(dir, '003_c.sql'), 'CREATE TABLE c (x INTEGER) STRICT;');
    expect(migrate(db, { dir }).applied.map((m) => m.name)).toEqual(['c']);
    expect(db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all()).toEqual([
      { version: 1, name: 'a' }, { version: 2, name: 'b' }, { version: 3, name: 'c' },
    ]);
  });

  it('undoes a failing file completely and stops there', () => {
    const db = newDb();
    const dir = dirWith({
      '001_a.sql': 'CREATE TABLE a (x INTEGER) STRICT;',
      '002_bad.sql': 'CREATE TABLE b (x INTEGER) STRICT;\nINSERT INTO nowhere VALUES (1);',
      '003_c.sql': 'CREATE TABLE c (x INTEGER) STRICT;',
    });
    expect(() => migrate(db, { dir })).toThrow(/002_bad\.sql failed and was undone/);
    expect(tables(db)).toEqual(['a', 'schema_migrations']);
    expect(db.raw.isTransaction).toBe(false);
  });

  it('refuses to start if an applied file was edited', () => {
    const db = newDb();
    const dir = dirWith({ '001_a.sql': 'CREATE TABLE a (x INTEGER) STRICT;' });
    migrate(db, { dir });
    writeFileSync(join(dir, '001_a.sql'), 'CREATE TABLE a (x INTEGER, y TEXT) STRICT;');
    expect(() => migrate(db, { dir })).toThrow(/001_a\.sql was changed after it ran/);
  });

  it('accepts the same file checked out with Windows line endings', () => {
    const db = newDb();
    const dir = dirWith({ '001_a.sql': 'CREATE TABLE a (\n  x INTEGER\n) STRICT;\n' });
    migrate(db, { dir });
    writeFileSync(join(dir, '001_a.sql'), 'CREATE TABLE a (\r\n  x INTEGER\r\n) STRICT;\r\n');
    expect(migrate(db, { dir }).applied).toEqual([]);
  });

  it('refuses a database newer than the code', () => {
    const db = newDb();
    const dir = dirWith({ '001_a.sql': 'CREATE TABLE a (x INTEGER) STRICT;', '002_b.sql': 'CREATE TABLE b (x INTEGER) STRICT;' });
    migrate(db, { dir });
    const older = dirWith({ '001_a.sql': 'CREATE TABLE a (x INTEGER) STRICT;' });
    expect(() => migrate(db, { dir: older })).toThrow(/database is newer than the code/);
  });

  it('refuses files that manage their own transaction, but not triggers', () => {
    expect(() => loadMigrations(dirWith({ '001_a.sql': 'BEGIN;\nCREATE TABLE a (x INTEGER);\nCOMMIT;' }))).toThrow(MigrationError);
    expect(() => loadMigrations(dirWith({ '001_a.sql': 'CREATE TABLE a (x INTEGER);\nCOMMIT;' }))).toThrow(/BEGIN\/COMMIT/);
    const ok = dirWith({
      '001_a.sql': "-- BEGIN in a comment\nCREATE TABLE a (x TEXT DEFAULT 'COMMIT');\nCREATE TRIGGER a_t AFTER INSERT ON a BEGIN\n  SELECT 1;\nEND;\n",
    });
    expect(loadMigrations(ok)).toHaveLength(1);
  });

  it('refuses badly named or duplicated files', () => {
    expect(() => loadMigrations(dirWith({ '1_a.sql': 'SELECT 1;' }))).toThrow(/must look like 001_name\.sql/);
    expect(() => loadMigrations(dirWith({ '001_a.sql': 'SELECT 1;', '001_b.sql': 'SELECT 1;' }))).toThrow(/two migration files/);
  });

  it('takes a safety copy before changing a database that holds data, not a new one', () => {
    const db = newDb();
    const backups = tmp('sa7-bk-');
    const dir = dirWith({ '001_a.sql': 'CREATE TABLE a (x INTEGER) STRICT;\nINSERT INTO a VALUES (7);' });
    expect(migrate(db, { dir, backupDir: backups }).backupFile).toBeNull();
    writeFileSync(join(dir, '002_b.sql'), 'CREATE TABLE b (x INTEGER) STRICT;');
    const r = migrate(db, { dir, backupDir: backups, now: () => new Date('2026-12-01T03:15:09Z') });
    expect(r.backupFile).toMatch(/sa7-20261201-031509-before-002\.db$/);
    expect(readdirSync(backups)).toEqual(['sa7-20261201-031509-before-002.db']);
    const copy = openDatabase(r.backupFile as string, { readOnly: true });
    open.push(copy);
    expect(copy.prepare('SELECT x FROM a').all()).toEqual([{ x: 7 }]);
    expect(copy.prepare('SELECT max(version) AS v FROM schema_migrations').get()).toEqual({ v: 1 });
  });

  it('only reports with dryRun', () => {
    const db = newDb();
    const r = migrate(db, { dryRun: true });
    expect(r.pending.map((m) => m.version)).toEqual(SHIPPED);
    expect(r.applied).toEqual([]);
    expect(tables(db)).toEqual([]);
  });

  it('the server as it is today (version 1, with its catalogue) gets 002_live: a copy first, every row kept', () => {
    const db = newDb();
    const first = loadMigrations(MIGRATIONS_DIR).find((m) => m.version === 1);
    const only1 = dirWith({ '001_init.sql': first?.sql ?? '' });
    expect(migrate(db, { dir: only1 }).current).toBe(1);
    db.prepare("INSERT INTO sections (jf_id, jf_name, kind, status) VALUES ('s1', 'الأفلام العربية', 'movies', 'active')").run();
    db.prepare("INSERT INTO settings (key, value) VALUES ('stream.conn_per_client', '4')").run();
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-02T12:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261202-120000-before-002[.]db$/);
    expect(db.prepare('SELECT jf_name, status FROM sections').all()).toEqual([{ jf_name: 'الأفلام العربية', status: 'active' }]);
    expect(db.prepare("SELECT value FROM settings WHERE key = 'stream.conn_per_client'").get()).toEqual({ value: '4' });
    expect(db.prepare('SELECT name FROM channel_groups ORDER BY sort_order').all()).toEqual([{ name: 'رياضة' }, { name: 'أخبار' }, { name: 'أطفال' }, { name: 'منوعات' }]);
    expect(db.prepare('SELECT version, name FROM schema_migrations ORDER BY version').all()).toEqual([{ version: 1, name: 'init' }, { version: 2, name: 'live' }, { version: 3, name: 'community' }, { version: 4, name: 'matches' }, { version: 5, name: 'stats' }, { version: 6, name: 'downloads' }, { version: 7, name: 'nas_watch' }, { version: 8, name: 'download_clients' }, { version: 9, name: 'nas_ops' }, { version: 10, name: 'latest_year' }, { version: 11, name: 'stale' }, { version: 12, name: 'match_names' }, { version: 13, name: 'free_cards' }, { version: 14, name: 'predictions' }, { version: 15, name: 'download_hours' }, { version: 16, name: 'predict_tiers' }, { version: 17, name: 'cards_per_winner' }, { version: 18, name: 'predict_paths_names' }, { version: 19, name: 'search_names' }, { version: 20, name: 'folders' }, { version: 21, name: 'browse_folders' }, { version: 22, name: 'match_source' }, { version: 23, name: 'raffles' }, { version: 24, name: 'raffle_excluded' }]);
  });

  it('the server as it is after the live channels (version 2, with channels) gets 003_community: a copy first, every row kept', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo2 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 2).map((m) => [`00${m.version}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo2 }).current).toBe(2);
    db.prepare("INSERT INTO channels (name, group_id, source_type, source) VALUES ('beIN 1', 1, 'local', 'live1.m3u8')").run();
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-03T12:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261203-120000-before-003[.]db$/);
    expect(db.prepare('SELECT name, source FROM channels').all()).toEqual([{ name: 'beIN 1', source: 'live1.m3u8' }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM announcements').get()).toEqual({ n: 0 });
  });

  it('a server at 003_community (with requests) gets 004_matches: a copy first, every row kept, the owner\'s competitions added', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo3 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 3).map((m) => [`00${m.version}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo3 }).current).toBe(3);
    db.prepare("INSERT INTO channels (name, group_id, source_type, source) VALUES ('beIN 1', 1, 'local', 'live1.m3u8')").run();
    db.prepare("INSERT INTO requests (title_text, title_key, kind) VALUES ('فيلم', 'فيلم', 'movie')").run();
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-03T14:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261203-140000-before-004[.]db$/);
    expect(db.prepare('SELECT title_text FROM requests').all()).toEqual([{ title_text: 'فيلم' }]);
    expect(db.prepare('SELECT provider, provider_code, enabled FROM competitions ORDER BY sort_order').all()).toEqual([
      { provider: 'football-data', provider_code: 'CL', enabled: 1 },
      { provider: 'football-data', provider_code: 'PL', enabled: 1 },
      { provider: 'football-data', provider_code: 'PD', enabled: 1 },
      { provider: 'football-data', provider_code: 'SA', enabled: 1 },
      { provider: 'manual', provider_code: 'roshn', enabled: 1 },
    ]);
    expect(db.prepare("SELECT source, name_ar FROM name_map WHERE kind = 'competition' ORDER BY id").all()).toEqual([
      { source: 'UEFA Champions League', name_ar: 'دوري أبطال أوروبا' },
      { source: 'Premier League', name_ar: 'الدوري الإنجليزي الممتاز' },
      { source: 'Primera Division', name_ar: 'الدوري الإسباني' },
      { source: 'Serie A', name_ar: 'الدوري الإيطالي' },
    ]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM matches').get()).toEqual({ n: 0 });
  });

  it('a server at 004_matches (with matches) gets 005_stats: a copy first, every row kept, the viewing tables empty', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo4 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 4).map((m) => [`00${m.version}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo4 }).current).toBe(4);
    db.prepare("INSERT INTO requests (title_text, title_key, kind) VALUES ('فيلم', 'فيلم', 'movie')").run();
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-03T16:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261203-160000-before-005[.]db$/);
    expect(db.prepare('SELECT title_text FROM requests').all()).toEqual([{ title_text: 'فيلم' }]);
    for (const t of ['view_events', 'live_views', 'picks']) expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });
    // the allowed values of data-model.md
    const view = db.prepare("INSERT INTO view_events (title_jf_id, client_hash, device, route) VALUES ('t', 'h', ?, ?)");
    view.run('android', 'a');
    expect(() => view.run('tv', 'a')).toThrow();
    expect(() => view.run('ios', 'live')).toThrow();
    const live = db.prepare("INSERT INTO live_views (channel_id, client_hash, device) VALUES (?, 'h', ?)");
    live.run(2, 'ios');
    expect(() => live.run(2, 'phone')).toThrow();
    expect(() => live.run('two', 'ios')).toThrow();
  });

  it('a server at 005_stats (with sections, corrections and viewings) gets 006_downloads: a copy first, every row kept, nothing downloadable', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo5 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 5).map((m) => [`00${m.version}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo5 }).current).toBe(5);
    db.prepare("INSERT INTO sections (jf_id, jf_name, kind, status, tab_id) VALUES ('s1', 'الأفلام العربية', 'movies', 'active', 1)").run();
    db.prepare("INSERT INTO title_overrides (title_jf_id, lang_badge, hidden) VALUES ('t1', 'dubbed', 1)").run();
    db.prepare("INSERT INTO view_events (title_jf_id, client_hash, device, route) VALUES ('t1', 'h', 'android', 'a')").run();
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-03T20:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261203-200000-before-006[.]db$/);
    // every row kept, and every level at its default: off, or following the level above (ش2)
    expect(db.prepare('SELECT name, download, download_rate_mode, download_rate_value FROM tabs ORDER BY sort_order').all()).toEqual(
      ['أفلام', 'مسلسلات', 'منوعات', 'صوتيات'].map((name) => ({ name, download: 0, download_rate_mode: 'inherit', download_rate_value: null })),
    );
    expect(db.prepare('SELECT jf_name, status, download, download_rate_mode, download_rate_value FROM sections').all()).toEqual([
      { jf_name: 'الأفلام العربية', status: 'active', download: 'inherit', download_rate_mode: 'inherit', download_rate_value: null },
    ]);
    expect(db.prepare('SELECT * FROM title_overrides').all()).toMatchObject([{ title_jf_id: 't1', lang_badge: 'dubbed', hidden: 1, download: 'inherit', download_rate_mode: 'inherit', download_rate_value: null }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM view_events').get()).toEqual({ n: 1 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM episode_overrides').get()).toEqual({ n: 0 });

    // the allowed values of data-model.md
    expect(() => db.raw.exec('UPDATE tabs SET download = 2 WHERE id = 1')).toThrow();
    expect(() => db.raw.exec("UPDATE sections SET download = 'yes'")).toThrow();
    expect(() => db.raw.exec("UPDATE title_overrides SET download = 'hidden'")).toThrow();
    db.raw.exec("UPDATE tabs SET download = 1 WHERE id = 1; UPDATE sections SET download = 'off'; UPDATE title_overrides SET download = 'on'");
    // an episode has a row only while it differs from its series, in the permission or in the speed
    const ep = db.prepare('INSERT INTO episode_overrides (episode_jf_id, download, download_rate_mode, download_rate_value) VALUES (?, ?, ?, ?)');
    ep.run('e1', 'on', 'inherit', null);
    ep.run('e2', 'inherit', 'fixed', 2);
    expect(() => ep.run('e3', 'inherit', 'inherit', null)).toThrow();
    expect(() => ep.run('e1', 'off', 'inherit', null)).toThrow(); // one row per episode
    expect(() => ep.run('e4', 'maybe', 'inherit', null)).toThrow();
    // the speed policy (used by T110): a value only with a mode, and inside the mode's range
    for (const table of ['tabs', 'sections', 'title_overrides']) {
      const set = (mode: string, value: number | null) => db.prepare(`UPDATE ${table} SET download_rate_mode = ?, download_rate_value = ?`).run(mode, value);
      for (const [mode, value] of [['fixed', 0], ['fixed', 0.1], ['fixed', 100], ['ratio', 5], ['ratio', 200], ['inherit', null]] as const) set(mode, value);
      for (const [mode, value] of [['fixed', null], ['fixed', -1], ['fixed', 100.5], ['ratio', null], ['ratio', 4], ['ratio', 201], ['inherit', 1], ['fast', 1]] as const)
        expect(() => set(mode, value), `${table} ${mode} ${value}`).toThrow();
    }
    for (const [mode, value] of [['fixed', null], ['fixed', 101], ['ratio', 4.9], ['ratio', 201], ['inherit', 1], ['fast', 1]] as const)
      expect(() => ep.run('e5', 'on', mode, value), `episode ${mode} ${value}`).toThrow();
  });

  it('a server at 006_downloads (with sections, settings and the download permission) gets 007_nas_watch: a copy first, every row kept, no folder and no look yet', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo6 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 6).map((m) => [`00${m.version}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo6 }).current).toBe(6);
    db.prepare("INSERT INTO sections (jf_id, jf_name, kind, status, tab_id, download) VALUES ('s1', 'الأفلام العربية', 'movies', 'active', 1, 'on')").run();
    db.prepare("INSERT INTO settings (key, value) VALUES ('dl.rate_mbps', '2')").run();
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-05T02:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261205-020000-before-007[.]db$/);
    expect(db.prepare('SELECT jf_name, download FROM sections').all()).toEqual([{ jf_name: 'الأفلام العربية', download: 'on' }]);
    expect(db.prepare("SELECT value FROM settings WHERE key = 'dl.rate_mbps'").get()).toEqual({ value: '2' });
    for (const t of ['nas_folders', 'nas_shares', 'nas_scans']) expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });

    // the allowed values of data-model.md
    const folder = db.prepare("INSERT INTO nas_folders (path_key, path, name, share, status, origin, media_files, counted_all, first_seen_at, last_seen_at) VALUES (?, 'p', 'n', 's', ?, ?, ?, ?, 1, 1)");
    folder.run('s/a', 'new', 'scan', 3, 1);
    folder.run('s/b', 'known', 'baseline', 0, 0);
    folder.run('s/c', 'ignored', 'rule', 0, 1);
    expect(() => folder.run('s/a', 'new', 'scan', 1, 1), 'one row per folder').toThrow();
    expect(() => folder.run('s/d', 'linked', 'scan', 1, 1)).toThrow();
    expect(() => folder.run('s/d', 'new', 'owner', 1, 1)).toThrow();
    expect(() => folder.run('s/d', 'new', 'scan', -1, 1)).toThrow();
    expect(() => folder.run('s/d', 'new', 'scan', 1, 2)).toThrow();
    expect(() => folder.run('s/d', 'new', 'scan', 'many', 1)).toThrow();
    const scan = db.prepare('INSERT INTO nas_scans (source, started_at, status) VALUES (?, 1, ?)');
    for (const st of ['running', 'ok', 'partial', 'failed', 'interrupted']) scan.run('nightly', st);
    scan.run('admin', 'ok');
    expect(() => scan.run('timer', 'ok')).toThrow();
    expect(() => scan.run('admin', 'done')).toThrow();
    db.prepare("INSERT INTO nas_shares (share, baseline_at) VALUES ('sa7-04', 5)").run();
    expect(() => db.prepare("INSERT INTO nas_shares (share, baseline_at) VALUES ('sa7-04', 9)").run()).toThrow();
  });

  it('a server at 007_nas_watch (with titles, download settings and a NAS folder) gets 008_download_clients: a copy first, every row kept, nobody limited', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo7 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 7).map((m) => [`00${m.version}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo7 }).current).toBe(7);
    db.prepare("INSERT INTO settings (key, value) VALUES ('dl.rate_mbps', '2')").run();
    db.prepare("INSERT INTO nas_folders (path_key, path, name, share, status, origin, first_seen_at, last_seen_at) VALUES ('s/a', 'p', 'a', 's', 'new', 'scan', 1, 1)").run();
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-05T03:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261205-030000-before-008[.]db$/);
    expect(db.prepare("SELECT value FROM settings WHERE key = 'dl.rate_mbps'").get()).toEqual({ value: '2' });
    expect(db.prepare('SELECT name, status FROM nas_folders').all()).toEqual([{ name: 'a', status: 'new' }]);
    for (const t of ['download_limits', 'download_clients', 'download_links', 'download_usage', 'download_log_position']) expect(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });

    // the allowed values of data-model.md
    const limit = db.prepare("INSERT INTO download_limits (ip, rate_mbps, expires_at, created_at) VALUES ('10.9.1.1', ?, ?, 1)");
    limit.run(0, null);
    limit.run(100, 99);
    limit.run(0.5, null);
    expect(() => limit.run(-0.1, null)).toThrow();
    expect(() => limit.run(100.1, null)).toThrow();
    expect(() => limit.run('fast', null)).toThrow();
    const client = db.prepare("INSERT INTO download_clients (device_id, last_ip, device, limit_id, first_at, last_at) VALUES (?, '10.9.1.1', ?, ?, 1, 1)");
    client.run('a'.repeat(22), 'android', 1);
    client.run(null, 'other', null);
    client.run(null, 'ios', null); // several clients without an id: one per address, kept apart by the code
    expect(() => client.run('a'.repeat(22), 'ios', null), 'one row per device id').toThrow();
    expect(() => client.run('b'.repeat(22), 'tv', null)).toThrow();
    expect(() => client.run('b'.repeat(22), 'ios', 99), 'a limit that does not exist').toThrow();
    // a limit removed frees its clients; a client removed takes its links and totals with it
    db.prepare("INSERT INTO download_links (ip, file_id, expires_at, client_id) VALUES ('10.9.1.1', 5, 100, 1)").run();
    expect(() => db.prepare("INSERT INTO download_links (ip, file_id, expires_at, client_id) VALUES ('10.9.1.1', 5, 100, 2)").run(), 'one row per link').toThrow();
    const usage = db.prepare("INSERT INTO download_usage (day, client_id, file_id, bytes, requests) VALUES ('2026-12-05', ?, ?, ?, ?)");
    usage.run(1, 5, 1000, 1);
    usage.run(1, 0, 10, 1);
    expect(() => usage.run(1, 5, 1, 1), 'one row per day, client and file').toThrow();
    expect(() => usage.run(2, 5, -1, 1)).toThrow();
    expect(() => usage.run(2, 5, 1, -1)).toThrow();
    expect(() => usage.run(99, 5, 1, 1), 'a client that does not exist').toThrow();
    db.prepare('DELETE FROM download_limits WHERE id = 1').run();
    expect(db.prepare('SELECT limit_id FROM download_clients WHERE id = 1').get()).toEqual({ limit_id: null });
    db.prepare('DELETE FROM download_clients WHERE id = 1').run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM download_links').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT COUNT(*) AS n FROM download_usage').get()).toEqual({ n: 0 });
    // one place in the log, never two
    const pos = db.prepare('INSERT INTO download_log_position (id, file_id, offset) VALUES (?, ?, ?)');
    pos.run(1, '12345', 0);
    expect(() => pos.run(2, '12345', 0)).toThrow();
    expect(() => db.prepare('UPDATE download_log_position SET offset = -1').run()).toThrow();
  });

  it('a server at 008_download_clients (with a section and a NAS folder) gets 009_nas_ops: a copy first, every row kept, no operation yet', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo8 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 8).map((m) => [`00${m.version}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo8 }).current).toBe(8);
    db.prepare("INSERT INTO sections (jf_id, jf_name, kind, display_name, status) VALUES ('s1', 'L', 'series', 'L', 'active')").run();
    db.prepare("INSERT INTO nas_folders (path_key, path, name, share, status, origin, first_seen_at, last_seen_at) VALUES ('s/a', 'p', 'a', 's', 'new', 'scan', 1, 1)").run();
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-06T03:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261206-030000-before-009[.]db$/);
    expect(db.prepare('SELECT name, status FROM nas_folders').all()).toEqual([{ name: 'a', status: 'new' }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM nas_ops').get()).toEqual({ n: 0 });

    // the allowed values of data-model.md
    const op = db.prepare('INSERT INTO nas_ops (kind, folder_id, section_id, status, step, result, started_at) VALUES (?, ?, ?, ?, ?, ?, 1)');
    for (const st of ['running', 'ok', 'partial', 'failed', 'interrupted']) op.run('link', 1, 1, st, 'done', null);
    for (const step of ['add', 'scan', 'scan_all', 'verify', 'done']) op.run('sync', null, null, 'running', step, '{"newFiles":0}');
    expect(() => op.run('unlink', 1, 1, 'ok', 'done', null)).toThrow();
    expect(() => op.run('link', 1, 1, 'done', 'done', null)).toThrow();
    expect(() => op.run('link', 1, 1, 'ok', 'check', null)).toThrow();
    expect(() => op.run('link', 1, 1, 'ok', 'done', '{not json'), 'the proof is JSON or nothing').toThrow();
    expect(() => op.run('link', 99, 1, 'ok', 'done', null), 'a folder that does not exist').toThrow();
    // a folder or a section removed leaves the operation, without them
    db.prepare('DELETE FROM nas_folders').run();
    db.prepare('DELETE FROM sections').run();
    expect(db.prepare("SELECT count(*) AS n FROM nas_ops WHERE kind = 'link' AND folder_id IS NULL AND section_id IS NULL").get()).toEqual({ n: 5 });
  });

  it('a server at 009_nas_ops (with its catalogue) gets 010_latest_year: a copy first, every row kept, each title under its one year until the next sync', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo9 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 9).map((m) => [`00${m.version}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo9 }).current).toBe(9);
    db.raw.exec(`INSERT INTO sync_runs (kind, source) VALUES ('full', 'boot');
      INSERT INTO sections (jf_id, jf_name, kind, status) VALUES ('s1', 'مسلسلات', 'series', 'active');`);
    const t = db.prepare("INSERT INTO titles (jf_id, section_id, kind, name, sort_name, year, added_at, search_text, seen_run) VALUES (?, 1, ?, ?, 'x', ?, 1, ?, 1)");
    t.run('t1', 'series', 'مسلسل بدأ 2024', 2024, 'مسلسل');
    t.run('t2', 'movie', 'فيلم', 1999, 'فيلم');
    t.run('t3', 'series', 'بلا سنة', null, 'بلا سنه');
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-06T16:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261206-160000-before-010[.]db$/);
    expect(db.prepare('SELECT jf_id, year, latest_year FROM titles ORDER BY id').all()).toEqual([
      { jf_id: 't1', year: 2024, latest_year: 2024 }, { jf_id: 't2', year: 1999, latest_year: 1999 }, { jf_id: 't3', year: null, latest_year: null },
    ]);
    expect(db.prepare('SELECT title_id, year FROM title_years ORDER BY title_id').all()).toEqual([{ title_id: 1, year: 2024 }, { title_id: 2, year: 1999 }]);
    // the search index is as it was: the copy of a year writes no name again
    expect(db.prepare('SELECT rowid FROM titles_fts WHERE titles_fts MATCH ?').all('"مسلسل"*')).toEqual([{ rowid: 1 }]);

    // a year once for a title; a title removed takes its years with it
    const add = db.prepare('INSERT INTO title_years (title_id, year) VALUES (?, ?)');
    add.run(1, 2026);
    expect(() => add.run(1, 2026), 'one row for a year of a title').toThrow();
    expect(() => add.run(99, 2026), 'a title that does not exist').toThrow();
    expect(() => add.run(1, 'next year')).toThrow();
    expect(() => add.run(1, null)).toThrow();
    db.prepare('DELETE FROM titles WHERE id = 1').run();
    expect(db.prepare('SELECT title_id FROM title_years').all()).toEqual([{ title_id: 2 }]);
    const indexes = (db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('titles_section_latest', 'title_years_year') ORDER BY name").all() as { name: string }[]).map((x) => x.name);
    expect(indexes).toEqual(['title_years_year', 'titles_section_latest']);
  });

  it('a server at 010_latest_year (with its catalogue and a month of viewings) gets 011_stale: a copy first, every row kept, each title\'s viewings counted from the log', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo10 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 10).map((m) => [`${String(m.version).padStart(3, '0')}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo10 }).current).toBe(10);
    db.raw.exec(`INSERT INTO sync_runs (kind, source) VALUES ('full', 'boot');
      INSERT INTO sections (jf_id, jf_name, kind, status) VALUES ('s1', 'الأفلام', 'movies', 'active');
      INSERT INTO titles (jf_id, section_id, kind, name, sort_name, year, latest_year, added_at, search_text, seen_run) VALUES ('t1', 1, 'movie', 'فيلم', 'x', 2020, 2020, 1, 'x', 1), ('t2', 1, 'movie', 'آخر', 'y', NULL, NULL, 1, 'y', 1);
      INSERT INTO view_events (title_jf_id, client_hash, device, route, started_at) VALUES ('t1', 'a', 'android', 'a', 100), ('t1', 'b', 'ios', 'b', 300), ('t1', 'a', 'android', 'a', 200), ('gone', 'c', 'other', 'c', 50);`);
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-06T18:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261206-180000-before-011[.]db$/);
    expect(db.prepare('SELECT jf_id, year, latest_year, folder, tmdb_id FROM titles ORDER BY id').all()).toEqual([
      { jf_id: 't1', year: 2020, latest_year: 2020, folder: null, tmdb_id: null }, { jf_id: 't2', year: null, latest_year: null, folder: null, tmdb_id: null },
    ]);
    expect(db.prepare('SELECT count(*) AS n FROM view_events').get()).toEqual({ n: 4 });
    // a title that left the catalogue keeps its count too: it is counted by its Jellyfin id
    expect(db.prepare('SELECT * FROM title_views ORDER BY title_jf_id').all()).toEqual([
      { title_jf_id: 'gone', views: 1, first_at: 50, last_at: 50 }, { title_jf_id: 't1', views: 3, first_at: 100, last_at: 300 },
    ]);
    for (const t of ['title_sizes', 'size_runs']) expect(db.prepare(`SELECT count(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });

    // the allowed values of data-model.md
    const size = db.prepare('INSERT INTO title_sizes (title_id, unit, path, share, bytes, files, state, measured_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    size.run(1, 'files', 'p', 'sa7-02', 10, 1, 'estimated', null);
    expect(() => size.run(1, 'files', 'p', 'sa7-02', 10, 1, 'measured', 5), 'one row for a title').toThrow();
    for (const st of ['measured', 'partial', 'missing']) {
      db.prepare('DELETE FROM title_sizes').run();
      size.run(2, 'folder', 'p', 'sa7-02', 0, 0, st, 5);
    }
    db.prepare('DELETE FROM title_sizes').run();
    expect(() => size.run(1, 'file', 'p', 'sa7-02', 10, 1, 'measured', 5)).toThrow();
    expect(() => size.run(1, 'files', 'p', 'sa7-02', -1, 1, 'measured', 5)).toThrow();
    expect(() => size.run(1, 'files', 'p', 'sa7-02', 10, -1, 'measured', 5)).toThrow();
    expect(() => size.run(1, 'files', 'p', 'sa7-02', 10, 1, 'guessed', 5)).toThrow();
    expect(() => size.run(1, 'files', 'p', 'sa7-02', 10, 1, 'estimated', 5), 'an estimate has no time of measure').toThrow();
    expect(() => size.run(1, 'files', 'p', 'sa7-02', 10, 1, 'measured', null), 'a measure has one').toThrow();
    expect(() => size.run(1, 'files', 'p', null, 10, 1, 'measured', 5)).toThrow();
    expect(() => size.run(99, 'files', 'p', 'sa7-02', 10, 1, 'measured', 5), 'a title that does not exist').toThrow();
    size.run(1, 'files', 'p', 'sa7-02', 10, 1, 'measured', 5);
    db.prepare('DELETE FROM titles WHERE id = 1').run();
    expect(db.prepare('SELECT count(*) AS n FROM title_sizes').get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT views FROM title_views WHERE title_jf_id = 't1'").get(), 'the count stays').toEqual({ views: 3 });

    const run = db.prepare('INSERT INTO size_runs (source, status, started_at) VALUES (?, ?, 1)');
    for (const st of ['running', 'ok', 'partial', 'failed', 'interrupted']) run.run('nightly', st);
    run.run('admin', 'ok');
    expect(() => run.run('timer', 'ok')).toThrow();
    expect(() => run.run('admin', 'done')).toThrow();
    const views = db.prepare('INSERT INTO title_views (title_jf_id, views, first_at, last_at) VALUES (?, ?, 1, 1)');
    expect(() => views.run('t1', 1), 'one row for a title').toThrow();
    expect(() => views.run('t9', 0), 'a row is at least one viewing').toThrow();
    const indexes = (db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name IN ('titles_tmdb', 'title_sizes_bytes', 'title_sizes_share') ORDER BY name").all() as { name: string }[]).map((x) => x.name);
    expect(indexes).toEqual(['title_sizes_bytes', 'title_sizes_share', 'titles_tmdb']);
  });

  it('a server at 011_stale (with fetched and manual matches) gets 012_match_names: a copy first, every match kept, no long name until the next fetch', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo11 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 11).map((m) => [`${String(m.version).padStart(3, '0')}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo11 }).current).toBe(11);
    db.raw.exec(`INSERT INTO matches (provider, provider_match_id, competition_id, home, away, kickoff_at, status) VALUES ('football-data', '1', 1, 'Man City', 'Inter', 100, 'scheduled');
      INSERT INTO matches (provider, provider_match_id, competition_id, home, away, kickoff_at, status, manual) VALUES ('manual', 'm-1', 5, 'الهلال', 'النصر', 200, 'scheduled', 1);
      INSERT INTO name_map (kind, source, name_ar) VALUES ('team', 'Inter', 'الإنتر');`);
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-07T02:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261207-020000-before-012[.]db$/);
    expect(db.prepare('SELECT home, away, home_full, away_full, manual FROM matches ORDER BY id').all()).toEqual([
      { home: 'Man City', away: 'Inter', home_full: null, away_full: null, manual: 0 },
      { home: 'الهلال', away: 'النصر', home_full: null, away_full: null, manual: 1 },
    ]);
    // the owner's dictionary is not touched: the built-in one lives in the code, not in a table
    expect(db.prepare("SELECT source, name_ar FROM name_map WHERE kind = 'team'").all()).toEqual([{ source: 'Inter', name_ar: 'الإنتر' }]);
    db.prepare("UPDATE matches SET home_full = 'Manchester City FC', away_full = 'FC Internazionale Milano' WHERE id = 1").run();
    expect(db.prepare('SELECT home_full, away_full FROM matches WHERE id = 1').get()).toEqual({ home_full: 'Manchester City FC', away_full: 'FC Internazionale Milano' });
  });

  it('a server at 012_match_names gets 013_free_cards: a copy first, nothing given out, and a card can stand only as the data model says', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo12 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 12).map((m) => [`${String(m.version).padStart(3, '0')}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo12 }).current).toBe(12);
    db.raw.exec("INSERT INTO settings (key, value) VALUES ('matches.enabled', 'true')");
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-07T04:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261207-040000-before-013[.]db$/);
    // nothing is given out by the migration: no pool, no card, and no setting written (cards.enabled stays at its default, off)
    for (const t of ['card_pools', 'card_batches', 'cards', 'card_wins']) expect(db.prepare(`SELECT count(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT key FROM settings WHERE key LIKE 'cards.%'").all()).toEqual([]);
    expect(db.prepare("SELECT value FROM settings WHERE key = 'matches.enabled'").get()).toEqual({ value: 'true' });

    db.raw.exec(`INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي 200', 1);
      INSERT INTO card_batches (id, pool_id, lines, added, duplicates, invalid, created_at) VALUES (1, 1, 2, 2, 0, 0, 1);
      INSERT INTO card_batches (id, round_id, lines, added, duplicates, invalid, created_at) VALUES (2, 7, 1, 1, 0, 0, 1);
      INSERT INTO cards (id, code, pool_id, batch_id) VALUES (1, 'A-1', 1, 1), (2, 'A-2', 1, 1);
      INSERT INTO cards (id, code, round_id, batch_id) VALUES (3, 'M-1', 7, 2);`);
    const refused = (sql: string) => expect(() => db.raw.exec(sql), sql).toThrow(/constraint/i);
    // a pool's name once, whatever the case; a card's number once, in any pool or for any match
    refused("INSERT INTO card_pools (name, created_at) VALUES ('عادي 200', 2)");
    db.raw.exec("INSERT INTO card_pools (id, name, created_at) VALUES (2, 'VIP', 2)");
    refused("INSERT INTO card_pools (name, created_at) VALUES ('vip', 2)");
    refused("INSERT INTO cards (code, pool_id, batch_id) VALUES ('A-1', 2, 1)");
    refused("INSERT INTO cards (code, round_id, batch_id) VALUES ('A-2', 7, 2)");
    // a batch belongs to a pool or to a match, not both and not neither; it adds at least one card
    refused('INSERT INTO card_batches (lines, added, duplicates, invalid, created_at) VALUES (1, 1, 0, 0, 1)');
    refused('INSERT INTO card_batches (pool_id, round_id, lines, added, duplicates, invalid, created_at) VALUES (1, 7, 1, 1, 0, 0, 1)');
    refused('INSERT INTO card_batches (pool_id, lines, added, duplicates, invalid, created_at) VALUES (1, 1, 0, 1, 0, 1)');
    refused('INSERT INTO card_batches (pool_id, lines, added, duplicates, invalid, created_at) VALUES (99, 1, 1, 0, 0, 1)');
    // a card: in a pool or of a match; reserved only from a pool for a match; free in a pool means held for no match
    refused("INSERT INTO cards (code, batch_id) VALUES ('X-1', 1)");
    refused("INSERT INTO cards (code, pool_id, batch_id, status) VALUES ('X-2', 1, 1, 'reserved')");
    refused("INSERT INTO cards (code, round_id, batch_id, status) VALUES ('X-3', 7, 2, 'reserved')");
    refused("INSERT INTO cards (code, pool_id, round_id, batch_id, status) VALUES ('X-4', 1, 7, 1, 'available')");
    refused("INSERT INTO cards (code, pool_id, batch_id, status) VALUES ('X-5', 1, 1, 'gone')");
    refused("INSERT INTO cards (code, pool_id, batch_id) VALUES ('X-6', 99, 1)");
    refused("INSERT INTO cards (code, pool_id, batch_id) VALUES ('X-7', 1, 99)");
    db.raw.exec("INSERT INTO cards (id, code, pool_id, round_id, batch_id, status) VALUES (4, 'R-1', 1, 7, 1, 'reserved'), (5, 'W-1', 1, 7, 1, 'won')");
    // a winner: one per card; a prediction's win names its match and a draw's names none
    db.raw.exec("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (1, 'lucky', '10.0.0.3', 'android', '2026-12-07', 5)");
    refused("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (1, 'treasure', '10.0.0.4', 'ios', '2026-12-07', 6)");
    refused("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (99, 'lucky', '10.0.0.4', 'ios', '2026-12-07', 6)");
    refused("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (2, 'raffle', '10.0.0.4', 'ios', '2026-12-07', 6)");
    refused("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (2, 'lucky', '10.0.0.4', 'tv', '2026-12-07', 6)");
    refused("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (2, 'prediction', '10.0.0.4', 'ios', '2026-12-07', 6)");
    refused("INSERT INTO card_wins (card_id, method, round_id, ip, device, day, won_at) VALUES (2, 'lucky', 7, '10.0.0.4', 'ios', '2026-12-07', 6)");
    db.raw.exec("INSERT INTO card_wins (card_id, method, round_id, ip, device_id, device, day, won_at) VALUES (5, 'prediction', 7, '10.0.0.4', 'd', 'ios', '2026-12-07', 6)");
    // a card that was given out cannot be deleted from under its winner, nor a pool from under its cards
    refused('DELETE FROM cards WHERE id = 1');
    refused('DELETE FROM card_pools WHERE id = 1');
    refused('DELETE FROM card_batches WHERE id = 1');
    const indexes = (db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'card%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((x) => x.name);
    expect(indexes).toEqual(['card_batches_pool', 'card_wins_at', 'card_wins_day', 'card_wins_device', 'card_wins_ip', 'card_wins_lead', 'card_wins_raffle', 'cards_batch', 'cards_pool', 'cards_raffle', 'cards_round']);
  });

  it('a server at 013_free_cards gets 014_predictions: a copy first, every card kept, nothing opened, and a round and a prediction can stand only as the data model says', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo13 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 13).map((m) => [`${String(m.version).padStart(3, '0')}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo13 }).current).toBe(13);
    db.raw.exec(`INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي 200', 1);
      INSERT INTO card_batches (id, pool_id, lines, added, duplicates, invalid, created_at) VALUES (1, 1, 3, 3, 0, 0, 1);
      INSERT INTO cards (id, code, pool_id, batch_id) VALUES (1, 'A-1', 1, 1), (2, 'A-2', 1, 1), (3, 'A-3', 1, 1);
      INSERT INTO card_wins (id, card_id, method, ip, device, day, won_at) VALUES (1, 1, 'lucky', '10.0.0.3', 'android', '2026-12-07', 5);
      UPDATE cards SET status = 'won' WHERE id = 1;`);
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-07T09:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261207-090000-before-014[.]db$/);
    expect(db.prepare('SELECT id, status FROM cards ORDER BY id').all()).toEqual([{ id: 1, status: 'won' }, { id: 2, status: 'available' }, { id: 3, status: 'available' }]);
    for (const t of ['prediction_rounds', 'predictions']) expect(db.prepare(`SELECT count(*) AS n FROM ${t}`).get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT key FROM settings WHERE key LIKE 'cards.%'").all()).toEqual([]);

    const round = (more = '', values = '') =>
      `INSERT INTO prediction_rounds (provider, provider_match_id, competition, home, away, kickoff_at, kind, winners, created_at${more}) VALUES ('manual', 'm1', 'الدوري', 'أ', 'ب', 100, 'score', 2, 1${values})`;
    db.raw.exec(round());
    const refused = (sql: string) => expect(() => db.raw.exec(sql), sql).toThrow(/constraint/i);
    // one round for a match, unless it was cancelled
    refused(round());
    db.raw.exec("UPDATE prediction_rounds SET status = 'cancelled', cancel_reason = 'owner', closed_at = 5 WHERE id = 1");
    db.raw.exec(round());
    db.raw.exec("UPDATE prediction_rounds SET status = 'cancelled', cancel_reason = 'postponed', closed_at = 6 WHERE id = 2");
    db.raw.exec(round(', pool_id', ', 1'));
    // its kind, its winners, its pool, its state
    refused("INSERT INTO prediction_rounds (provider, provider_match_id, competition, home, away, kickoff_at, kind, winners, created_at) VALUES ('manual', 'm2', 'c', 'a', 'b', 1, 'goals', 1, 1)");
    refused("INSERT INTO prediction_rounds (provider, provider_match_id, competition, home, away, kickoff_at, kind, winners, created_at) VALUES ('manual', 'm2', 'c', 'a', 'b', 1, 'score', 0, 1)");
    refused("INSERT INTO prediction_rounds (provider, provider_match_id, competition, home, away, kickoff_at, kind, winners, created_at, pool_id) VALUES ('manual', 'm3', 'c', 'a', 'b', 1, 'score', 1, 1, 99)");
    refused("INSERT INTO prediction_rounds (provider, provider_match_id, competition, home, away, kickoff_at, kind, winners, created_at, status) VALUES ('manual', 'm4', 'c', 'a', 'b', 1, 'score', 1, 1, 'done')");
    // settled has its result and its time; cancelled has its reason; open has neither
    refused("UPDATE prediction_rounds SET status = 'settled', closed_at = 9 WHERE id = 3");
    refused("UPDATE prediction_rounds SET status = 'settled', home_score = 1, away_score = 0 WHERE id = 3");
    refused("UPDATE prediction_rounds SET status = 'cancelled', closed_at = 9 WHERE id = 3");
    refused("UPDATE prediction_rounds SET home_score = 1, away_score = 0 WHERE id = 3");
    refused("UPDATE prediction_rounds SET cancel_reason = 'moon', status = 'cancelled', closed_at = 9 WHERE id = 3");
    refused("UPDATE prediction_rounds SET status = 'settled', home_score = 100, away_score = 0, closed_at = 9 WHERE id = 3");

    // a prediction: one per device in a round, and one per address for browsers with no id
    const pick = (device: string, ip = '10.0.0.5', h = '2', a = '1', o = 'home') =>
      `INSERT INTO predictions (round_id, ip, device_id, device, home, away, outcome, predicted_at) VALUES (3, '${ip}', ${device}, 'ios', ${h}, ${a}, '${o}', 50)`;
    db.raw.exec(pick("'dev-1'"));
    refused(pick("'dev-1'", '10.0.0.9'));
    db.raw.exec(pick("'dev-2'"));
    db.raw.exec(pick('NULL'));
    refused(pick('NULL'));
    db.raw.exec(pick('NULL', '10.0.0.6', 'NULL', 'NULL', 'draw'));
    // the score and who wins agree; both goals or neither; 0 to 20 goals
    refused(pick("'dev-3'", '10.0.0.5', '2', '1', 'away'));
    refused(pick("'dev-4'", '10.0.0.5', '1', '1', 'home'));
    refused(pick("'dev-5'", '10.0.0.5', '2', 'NULL', 'home'));
    refused(pick("'dev-6'", '10.0.0.5', '21', '0', 'home'));
    refused(pick("'dev-7'", '10.0.0.5', 'NULL', 'NULL', 'tie'));
    refused("INSERT INTO predictions (round_id, ip, device, outcome, predicted_at) VALUES (99, '1', 'ios', 'draw', 1)");
    // a win once, and a real one
    db.raw.exec("UPDATE predictions SET win_id = 1 WHERE device_id = 'dev-1'");
    refused("UPDATE predictions SET win_id = 1 WHERE device_id = 'dev-2'");
    refused("UPDATE predictions SET win_id = 99 WHERE device_id = 'dev-2'");
    // a round deleted takes its predictions (never done by the code: the rounds stay)
    db.raw.exec('UPDATE predictions SET win_id = NULL');
    db.raw.exec('DELETE FROM prediction_rounds WHERE id = 3');
    expect(db.prepare('SELECT count(*) AS n FROM predictions').get()).toEqual({ n: 0 });
    const indexes = (db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'prediction%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((x) => x.name);
    expect(indexes).toEqual(['prediction_rounds_kickoff', 'prediction_rounds_match', 'predictions_address', 'predictions_device', 'predictions_order']);
  });

  it('a server at 014_predictions gets 015_download_hours: a copy first, every download kept, no hour made up; an hour row stands only as the data model says', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo14 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 14).map((m) => [`${String(m.version).padStart(3, '0')}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo14 }).current).toBe(14);
    db.raw.exec(`INSERT INTO download_clients (id, device_id, last_ip, device, first_at, last_at) VALUES (1, 'dev-1', '10.0.0.3', 'android', 1, 1);
      INSERT INTO download_usage (day, client_id, file_id, bytes, requests) VALUES ('2026-12-07', 1, 5, 3000000000, 4);`);
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-08T09:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([15, 16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261208-090000-before-015[.]db$/);
    expect(db.prepare('SELECT bytes FROM download_usage').all()).toEqual([{ bytes: 3000000000 }]);
    expect(db.prepare('SELECT count(*) AS n FROM download_hours').get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT key FROM settings WHERE key LIKE 'cards.%'").all()).toEqual([]);

    const row = (hour: string, client: string, ip = "'10.0.0.3'", bytes = '5') => `INSERT INTO download_hours (hour, client_id, ip, bytes) VALUES (${hour}, ${client}, ${ip}, ${bytes})`;
    const refused = (sql: string) => expect(() => db.raw.exec(sql), sql).toThrow(/constraint|NOT NULL|cannot store/i);
    db.raw.exec(row('498922', '1'));
    db.raw.exec(row('498922', '1', "'10.0.0.4'"));
    db.raw.exec(row('498923', '1'));
    refused(row('498922', '1')); // one row per hour, client and address
    refused(row('-1', '1'));
    refused(row('1.5', '1'));
    refused(row('1', '99')); // a client that does not exist
    refused(row('2', '1', 'NULL'));
    refused(row('2', '1', "'10.0.0.3'", '-1'));
    refused(row('2', '1', "'10.0.0.3'", "'x'"));
    // a client deleted takes its hours
    db.raw.exec('DELETE FROM download_usage; DELETE FROM download_clients WHERE id = 1');
    expect(db.prepare('SELECT count(*) AS n FROM download_hours').get()).toEqual({ n: 0 });
    const indexes = (db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'download_hours%' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((x) => x.name);
    expect(indexes).toEqual(['download_hours_client', 'download_hours_ip']);
  });

  it('a server at 015_download_hours gets 016_predict_tiers: a copy first; the rounds opened before keep "the earliest first" and no text; a round of each kind for a match', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo15 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 15).map((m) => [`${String(m.version).padStart(3, '0')}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo15 }).current).toBe(15);
    const round = (id: number, match: string, kind: string, status = 'open', extra = '') =>
      `INSERT INTO prediction_rounds (id, provider, provider_match_id, competition, home, away, kickoff_at, kind, winners, status, home_score, away_score, closed_at, cancel_reason, created_at${extra ? ', ' + extra.split('=')[0] : ''})
        VALUES (${id}, 'fd', '${match}', 'دوري', 'أ', 'ب', 100, '${kind}', 2, '${status}', ${status === 'settled' ? '1, 0' : 'NULL, NULL'}, ${status === 'open' ? 'NULL' : '50'}, ${status === 'cancelled' ? "'owner'" : 'NULL'}, 1${extra ? ', ' + extra.split('=')[1] : ''})`;
    db.raw.exec(round(1, 'm1', 'score'));
    db.raw.exec(round(2, 'm2', 'outcome', 'settled'));
    db.raw.exec("INSERT INTO predictions (round_id, ip, device_id, device, home, away, outcome, predicted_at) VALUES (1, '10.0.0.3', 'dev-1', 'android', 2, 1, 'home', 5)");
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-09T09:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([16, 17, 18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261209-090000-before-016[.]db$/);
    expect(db.prepare('SELECT id, draw, note FROM prediction_rounds ORDER BY id').all()).toEqual([
      { id: 1, draw: 'first', note: null },
      { id: 2, draw: 'first', note: null },
    ]);
    expect(db.prepare('SELECT count(*) AS n FROM predictions').get()).toEqual({ n: 1 });

    const refused = (sql: string) => expect(() => db.raw.exec(sql), sql).toThrow(/constraint|NOT NULL|cannot store/i);
    // the other kind for the same match: one more round; the same kind again: no, unless the first was cancelled
    db.raw.exec(round(3, 'm1', 'outcome', 'open', "draw='lottery'"));
    refused(round(4, 'm1', 'score'));
    refused(round(4, 'm1', 'outcome'));
    db.raw.exec("UPDATE prediction_rounds SET status = 'cancelled', cancel_reason = 'owner', closed_at = 60 WHERE id = 3");
    db.raw.exec(round(4, 'm1', 'outcome', 'open', "draw='lottery'"));
    expect(db.prepare("SELECT draw FROM prediction_rounds WHERE id = 4").get()).toEqual({ draw: 'lottery' });
    // the draw and the text as the data model says
    refused("UPDATE prediction_rounds SET draw = 'random' WHERE id = 1");
    refused('UPDATE prediction_rounds SET draw = NULL WHERE id = 1');
    refused("UPDATE prediction_rounds SET note = '' WHERE id = 1");
    refused(`UPDATE prediction_rounds SET note = '${'ن'.repeat(301)}' WHERE id = 1`);
    db.raw.exec(`UPDATE prediction_rounds SET note = '${'ن'.repeat(300)}' WHERE id = 1`);
    db.raw.exec("UPDATE prediction_rounds SET note = 'كرت 500 للنتيجة\nوكرت 200 للفائز' WHERE id = 1");
    const indexes = (db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'prediction_rounds%' ORDER BY name").all() as { name: string }[]).map((x) => x.name);
    expect(indexes).toEqual(['prediction_rounds_kickoff', 'prediction_rounds_match']);
  });

  it('a server at 016_predict_tiers gets 017_cards_per_winner: a copy first; the rounds opened before give one card a winner; a winner\'s other cards name the first', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo16 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 16).map((m) => [`${String(m.version).padStart(3, '0')}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo16 }).current).toBe(16);
    db.raw.exec(`INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي', 1);
      INSERT INTO card_batches (id, pool_id, lines, added, duplicates, invalid, created_at) VALUES (1, 1, 4, 4, 0, 0, 1);
      INSERT INTO cards (id, code, pool_id, batch_id, status) VALUES (1, 'A1', 1, 1, 'won'), (2, 'A2', 1, 1, 'won'), (3, 'A3', 1, 1, 'won'), (4, 'A4', 1, 1, 'available');
      INSERT INTO prediction_rounds (id, provider, provider_match_id, competition, home, away, kickoff_at, kind, pool_id, winners, created_at) VALUES (1, 'fd', 'm1', 'دوري', 'أ', 'ب', 100, 'score', 1, 2, 1);
      INSERT INTO card_wins (id, card_id, method, round_id, ip, device_id, device, day, won_at) VALUES (1, 1, 'prediction', 1, '10.0.0.3', 'dev-1', 'android', '2026-12-09', 5);
      INSERT INTO card_wins (id, card_id, method, ip, device, day, won_at) VALUES (2, 2, 'lucky', '10.0.0.4', 'ios', '2026-12-09', 6);`);
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-09T12:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([17, 18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261209-120000-before-017[.]db$/);
    expect(db.prepare('SELECT id, per_winner FROM prediction_rounds').all()).toEqual([{ id: 1, per_winner: 1 }]);
    expect(db.prepare('SELECT id, lead_id FROM card_wins ORDER BY id').all()).toEqual([
      { id: 1, lead_id: null },
      { id: 2, lead_id: null },
    ]);

    const refused = (sql: string) => expect(() => db.raw.exec(sql), sql).toThrow(/constraint|NOT NULL|cannot store/i);
    // 1 to 10 cards a winner
    refused('UPDATE prediction_rounds SET per_winner = 0 WHERE id = 1');
    refused('UPDATE prediction_rounds SET per_winner = 11 WHERE id = 1');
    refused('UPDATE prediction_rounds SET per_winner = NULL WHERE id = 1');
    db.raw.exec('UPDATE prediction_rounds SET per_winner = 10 WHERE id = 1');
    // a winner's second card names the first; only a prediction's card does, and only a win that is there
    db.raw.exec("INSERT INTO card_wins (card_id, method, round_id, ip, device_id, device, day, won_at, lead_id) VALUES (3, 'prediction', 1, '10.0.0.3', 'dev-1', 'android', '2026-12-09', 5, 1)");
    refused("INSERT INTO card_wins (card_id, method, ip, device, day, won_at, lead_id) VALUES (4, 'lucky', '10.0.0.4', 'ios', '2026-12-09', 6, 2)");
    refused("INSERT INTO card_wins (card_id, method, round_id, ip, device, day, won_at, lead_id) VALUES (4, 'prediction', 1, '10.0.0.4', 'ios', '2026-12-09', 6, 99)");
    const indexes = (db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'card_wins%' ORDER BY name").all() as { name: string }[]).map((x) => x.name);
    expect(indexes).toEqual(['card_wins_at', 'card_wins_day', 'card_wins_device', 'card_wins_ip', 'card_wins_lead', 'card_wins_raffle']);
  });

  it('a server at 017_cards_per_winner gets 018_predict_paths_names: a copy first; one path a person in the matches not settled; names and the winners\' time', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo17 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 17).map((m) => [`${String(m.version).padStart(3, '0')}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo17 }).current).toBe(17);
    const round = (id: number, match: string, kind: string, status: string) =>
      `INSERT INTO prediction_rounds (id, provider, provider_match_id, competition, home, away, kickoff_at, kind, winners, created_at, status, home_score, away_score, closed_at) VALUES (${id}, 'fd', '${match}', 'دوري', 'أ', 'ب', 100, '${kind}', 1, 1, '${status}', ${status === 'settled' ? '2, 1, 200' : 'NULL, NULL, NULL'})`;
    const pick = (id: number, roundId: number, ip: string, device: string | null, home: number | null, away: number | null, outcome: string) =>
      `INSERT INTO predictions (id, round_id, ip, device_id, device, home, away, outcome, predicted_at) VALUES (${id}, ${roundId}, '${ip}', ${device === null ? 'NULL' : `'${device}'`}, 'android', ${home ?? 'NULL'}, ${away ?? 'NULL'}, '${outcome}', 50)`;
    db.raw.exec(
      [
        round(1, 'm1', 'score', 'open'),
        round(2, 'm1', 'outcome', 'open'),
        round(3, 'm2', 'score', 'settled'),
        round(4, 'm2', 'outcome', 'settled'),
        round(5, 'm3', 'outcome', 'open'),
        // m1, open: a score with its winner (A by device, C by address), who wins alone (B)
        pick(1, 1, '10.0.0.1', 'dev-a', 2, 1, 'home'),
        pick(2, 2, '10.0.0.1', 'dev-a', null, null, 'home'),
        pick(3, 2, '10.0.0.2', 'dev-b', null, null, 'away'),
        pick(4, 1, '10.0.0.3', null, 0, 0, 'draw'),
        pick(5, 2, '10.0.0.3', null, null, null, 'draw'),
        // another device on C's address with who wins alone: another person
        pick(6, 2, '10.0.0.3', 'dev-d', null, null, 'draw'),
        // m2, settled: as it was
        pick(7, 3, '10.0.0.1', 'dev-a', 2, 1, 'home'),
        pick(8, 4, '10.0.0.1', 'dev-a', null, null, 'home'),
        // m3: who wins alone, no score's prize
        pick(9, 5, '10.0.0.1', 'dev-a', null, null, 'home'),
      ].join(';\n'),
    );
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-09T12:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([18, 19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261209-120000-before-018[.]db$/);
    expect((db.prepare('SELECT id FROM predictions ORDER BY id').all() as { id: number }[]).map((x) => x.id)).toEqual([1, 3, 4, 6, 7, 8, 9]);
    expect(db.prepare('SELECT predictor_name, shown_name, name_hidden FROM predictions WHERE id = 1').get()).toEqual({ predictor_name: null, shown_name: null, name_hidden: 0 });
    expect(db.prepare('SELECT winners_visible_until FROM prediction_rounds WHERE id = 3').get()).toEqual({ winners_visible_until: null });

    const refused = (sql: string) => expect(() => db.raw.exec(sql), sql).toThrow(/constraint|NOT NULL|cannot store/i);
    // 2 to 40 letters, counted as letters (Arabic too)
    db.raw.exec("UPDATE predictions SET predictor_name = 'سا' WHERE id = 1");
    db.raw.exec(`UPDATE predictions SET predictor_name = '${'ع'.repeat(40)}' WHERE id = 1`);
    refused("UPDATE predictions SET predictor_name = 'س' WHERE id = 1");
    refused(`UPDATE predictions SET predictor_name = '${'ع'.repeat(41)}' WHERE id = 1`);
    refused("UPDATE predictions SET shown_name = 'x' WHERE id = 1");
    db.raw.exec("UPDATE predictions SET shown_name = 'مشترك' WHERE id = 1");
    refused('UPDATE predictions SET name_hidden = 2 WHERE id = 1');
    refused('UPDATE predictions SET name_hidden = NULL WHERE id = 1');
    // the winners' time: the score's prize only
    db.raw.exec('UPDATE prediction_rounds SET winners_visible_until = 300 WHERE id = 3');
    refused('UPDATE prediction_rounds SET winners_visible_until = 300 WHERE id = 4');
  });

  it('a server at 018_predict_paths_names gets 019_search_names: the folder of each film\'s first file, from its files; other names kept with the corrections', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo18 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 18).map((m) => [`${String(m.version).padStart(3, '0')}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo18 }).current).toBe(18);
    db.raw.exec(`INSERT INTO sync_runs (kind, source) VALUES ('full', 'boot');
      INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES (1, '${'a'.repeat(32)}', 'المسرحيات', 'movies', 'active');`);
    const title = (id: number, kind: string) =>
      db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run) VALUES (?, ?, 1, ?, 'x', 'x', 1, 'x', 1)`).run(id, String(id).repeat(32).slice(0, 32), kind);
    const file = (title: number, version: number, name: string, path: string | null, episode: number | null = null) =>
      db.prepare(`INSERT INTO media_files (jf_source_id, jf_item_id, title_id, episode_id, version_index, file_name, nas_path, seen_run) VALUES (?, 'i', ?, ?, ?, ?, ?, 1)`).run(`${title}-${version}-${name}`, title, episode, version, name, path);
    title(1, 'movie');
    file(1, 0, 'الجزء 1.mp4', '\\\\192.168.50.233\\sa7-05\\SA7\\sa7\\المسرحيات\\مدرسة المشاغبين\\الجزء 1.mp4');
    file(1, 1, 'الجزء 2.mp4', '\\\\192.168.50.233\\sa7-05\\SA7\\sa7\\المسرحيات\\نسخة ثانية\\الجزء 2.mp4');
    title(2, 'video');
    file(2, 0, 'a.avi', null);
    file(2, 1, 'b.avi', '//nas/sa7-07/clips/b.avi');
    title(3, 'series');
    title(4, 'movie');
    file(4, 0, 'x.mp4', 'x.mp4');
    title(5, 'audio');
    file(5, 0, 's.mp3', '\\\\nas\\sa7-02\\s.mp3');
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-12T01:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([19, 20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261212-010000-before-019[.]db$/);
    expect(db.prepare('SELECT id, file_folder FROM titles ORDER BY id').all()).toEqual([
      { id: 1, file_folder: '\\\\192.168.50.233\\sa7-05\\SA7\\sa7\\المسرحيات\\مدرسة المشاغبين' },
      { id: 2, file_folder: '//nas/sa7-07/clips' },
      { id: 3, file_folder: null },
      { id: 4, file_folder: null },
      { id: 5, file_folder: null },
    ]);
    const plan = db.prepare("EXPLAIN QUERY PLAN SELECT count(*) FROM titles WHERE section_id = 1 AND file_folder = 'x'").all() as { detail: string }[];
    expect(plan.map((p) => p.detail).join(' ')).toMatch(/titles_file_folder/);
    const refused = (sql: string) => expect(() => db.raw.exec(sql), sql).toThrow(/constraint/i);
    const jf = '1'.repeat(32);
    db.raw.exec(`INSERT INTO title_overrides (title_jf_id, search_aliases) VALUES ('${jf}', 'العيال كبرت\nمدرسة')`);
    refused(`UPDATE title_overrides SET search_aliases = 'ا' WHERE title_jf_id = '${jf}'`);
    refused(`UPDATE title_overrides SET search_aliases = '${'ع'.repeat(1001)}' WHERE title_jf_id = '${jf}'`);
    db.raw.exec(`UPDATE title_overrides SET search_aliases = NULL WHERE title_jf_id = '${jf}'`);
  });

  it('a server at 019_search_names gets 020_folders: empty tables, the works without a folder until the next sync; their rules', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo19 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 19).map((m) => [`${String(m.version).padStart(3, '0')}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo19 }).current).toBe(19);
    db.raw.exec(`INSERT INTO sync_runs (kind, source) VALUES ('full', 'boot');
      INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES (1, '${'a'.repeat(32)}', 'x', 'movies', 'active');
      INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run) VALUES (1, '${'b'.repeat(32)}', 1, 'movie', 'x', 'x', 1, 'x', 1);`);
    const r = migrate(db, { backupDir: tmp('sa7-bk-'), now: () => new Date('2026-12-12T02:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([20, 21, 22, 23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261212-020000-before-020[.]db$/);
    expect(db.prepare('SELECT catalog_folder_id FROM titles').get()).toEqual({ catalog_folder_id: null });
    const ok = (sql: string) => db.raw.exec(sql);
    const refused = (sql: string) => expect(() => db.raw.exec(sql), sql).toThrow(/constraint|NOT NULL|cannot store/i);
    ok("INSERT INTO catalog_folders (id, section_id, parent_id, path_key, path, name, display_name, depth, lo, hi, built_at) VALUES (1, 1, NULL, 'sa7-05/a', 'p', 'a', 'a', 0, 1, 2, 1)");
    ok("INSERT INTO catalog_folders (id, section_id, parent_id, path_key, path, name, display_name, depth, lo, hi, built_at) VALUES (2, 1, 1, 'sa7-05/a/b', 'p', 'b', 'b', 1, 2, 2, 1)");
    refused("INSERT INTO catalog_folders (section_id, parent_id, path_key, path, name, display_name, depth, lo, hi, built_at) VALUES (1, NULL, 'sa7-05/a', 'p', 'a', 'a', 0, 1, 1, 1)");
    refused("INSERT INTO catalog_folders (section_id, parent_id, path_key, path, name, display_name, depth, lo, hi, built_at) VALUES (1, NULL, 'sa7-05/c', 'p', 'c', 'c', 1, 1, 1, 1)");
    refused("INSERT INTO catalog_folders (section_id, parent_id, path_key, path, name, display_name, depth, lo, hi, built_at) VALUES (1, NULL, 'sa7-05/d', 'p', 'd', 'd', 0, 3, 1, 1)");
    ok('UPDATE titles SET catalog_folder_id = 2 WHERE id = 1');
    // a folder deleted: what was under it with it, its works without a folder
    ok('DELETE FROM catalog_folders WHERE id = 1');
    expect(db.prepare('SELECT count(*) AS n FROM catalog_folders').get()).toEqual({ n: 0 });
    expect(db.prepare('SELECT catalog_folder_id FROM titles').get()).toEqual({ catalog_folder_id: null });
    ok("INSERT INTO nas_tree (id, path_key, parent_id, share, name, path, depth, status, search_name, first_seen_at) VALUES (1, 'sa7-05', NULL, 'sa7-05', 'sa7-05', 'p', 0, 'listed', 'sa7 05', 1)");
    ok("INSERT INTO nas_tree (id, path_key, parent_id, share, name, path, depth, status, search_name, first_seen_at, libraries) VALUES (2, 'sa7-05/a', 1, 'sa7-05', 'a', 'p', 1, 'pending', 'a', 1, '[\"x\"]')");
    refused("INSERT INTO nas_tree (path_key, parent_id, share, name, path, depth, status, search_name, first_seen_at) VALUES ('sa7-05/b', 1, 'sa7-05', 'b', 'p', 1, 'read', 'b', 1)");
    refused("INSERT INTO nas_tree (path_key, parent_id, share, name, path, depth, status, search_name, first_seen_at, libraries) VALUES ('sa7-05/c', 1, 'sa7-05', 'c', 'p', 1, 'listed', 'c', 1, 'not json')");
    refused("UPDATE nas_tree SET media_here = -1 WHERE id = 2");
    refused("INSERT INTO nas_tree_runs (source, status, started_at) VALUES ('folder', 'running', 1)");
    refused("INSERT INTO nas_tree_runs (source, folder_key, status, started_at) VALUES ('admin', 'x', 'running', 1)");
    ok("INSERT INTO nas_tree_runs (source, folder_key, status, started_at) VALUES ('folder', 'sa7-05/a', 'running', 1)");
    ok('DELETE FROM nas_tree WHERE id = 1');
    expect(db.prepare('SELECT count(*) AS n FROM nas_tree').get()).toEqual({ n: 0 });
  });

  it('a server at 020_folders gets 021_browse_folders: every section not browsed by folders, its years shown; their rules', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo20 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 20).map((m) => [`${String(m.version).padStart(3, '0')}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo20 }).current).toBe(20);
    db.raw.exec(`INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES (1, '${'a'.repeat(32)}', 'x', 'movies', 'active')`);
    const r = migrate(db, { backupDir: tmp('sa7-bk-'), now: () => new Date('2026-12-12T02:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([21, 22, 23, 24]);
    expect(db.prepare('SELECT browse_folders, show_years FROM sections').get()).toEqual({ browse_folders: 0, show_years: 1 });
    expect(() => db.raw.exec('UPDATE sections SET browse_folders = 2'), 'browse_folders').toThrow(/constraint/i);
    expect(() => db.raw.exec('UPDATE sections SET show_years = -1'), 'show_years').toThrow(/constraint/i);
    db.raw.exec('UPDATE sections SET browse_folders = 1, show_years = 0');
  });

  it('a server at 021_browse_folders (with a finished match) gets 022_match_source: a copy first, every match kept as it was, no result of the owner; their rules', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo21 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 21).map((m) => [`${String(m.version).padStart(3, '0')}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo21 }).current).toBe(21);
    db.raw.exec(`INSERT INTO matches (provider, provider_match_id, competition_id, home, away, kickoff_at, status, home_score, away_score) VALUES ('football-data', '558497', 4, 'Atalanta', 'Genoa', 100, 'finished', 3, 0);
      INSERT INTO provider_state (provider, last_ok_at, requests_today) VALUES ('football-data', 5, 75)`);
    const r = migrate(db, { backupDir: tmp('sa7-bk-'), now: () => new Date('2026-12-15T15:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([22, 23, 24]);
    expect(r.backupFile).toMatch(/before-022[.]db$/);
    expect(db.prepare('SELECT status, home_score, away_score, source_updated_at, missing_since, result_by_admin, source_status, source_home, source_away, source_seen FROM matches').get()).toEqual({
      status: 'finished', home_score: 3, away_score: 0, source_updated_at: null, missing_since: null, result_by_admin: 0, source_status: null, source_home: null, source_away: null, source_seen: 1,
    });
    expect(db.prepare('SELECT last_ok_at, requests_today, last_saved, last_kept, last_skipped, last_notes FROM provider_state').get()).toEqual({ last_ok_at: 5, requests_today: 75, last_saved: null, last_kept: null, last_skipped: null, last_notes: null });
    for (const set of ['result_by_admin = 2', 'source_seen = 2', "source_status = 'awaiting'"]) expect(() => db.raw.exec(`UPDATE matches SET ${set}`), set).toThrow(/constraint/i);
    expect(() => db.raw.exec("UPDATE provider_state SET last_notes = 'x'"), 'last_notes').toThrow(/constraint/i);
  });

  it('a server at 022_match_source (with pools, cards held for a match, winners of every way and predictions that won) gets 023_raffles: a copy first; card_batches, cards and card_wins built again with every row as it was; the references checked before the commit; their rules', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo22 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 22).map((m) => [`${String(m.version).padStart(3, '0')}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo22 }).current).toBe(22);
    db.raw.exec(`INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي 200', 1), (2, 'مميز 500', 2);
      INSERT INTO prediction_rounds (id, provider, provider_match_id, competition, home, away, kickoff_at, kind, pool_id, winners, created_at, draw, per_winner) VALUES
        (1, 'fd', 'm1', 'دوري', 'أ', 'ب', 100, 'score', 1, 1, 1, 'lottery', 2), (2, 'fd', 'm2', 'دوري', 'ج', 'د', 9999999999, 'outcome', 1, 2, 1, 'lottery', 1), (3, 'fd', 'm3', 'دوري', 'هـ', 'و', 9999999999, 'score', NULL, 2, 1, 'first', 1);
      UPDATE prediction_rounds SET status = 'settled', home_score = 1, away_score = 0, closed_at = 200 WHERE id = 1;
      INSERT INTO card_batches (id, pool_id, round_id, label, file_name, lines, added, duplicates, invalid, created_at, created_by) VALUES
        (1, 1, NULL, 'دفعة ديسمبر', 'dec.txt', 9, 8, 1, 0, 10, 'fares'), (2, NULL, 3, 'كروت خاصة: هـ × و', NULL, 2, 2, 0, 0, 11, 'fares'), (5, 2, NULL, NULL, NULL, 1, 1, 0, 0, 12, NULL);
      INSERT INTO cards (id, code, pool_id, round_id, batch_id, status) VALUES
        (1, 'A-1', 1, NULL, 1, 'won'), (2, 'A-2', 1, NULL, 1, 'won'), (3, 'A-3', 1, 1, 1, 'won'), (4, 'A-4', 1, 1, 1, 'won'),
        (5, 'A-5', 1, 2, 1, 'reserved'), (6, 'A-6', 1, 2, 1, 'reserved'), (7, 'A-7', 1, NULL, 1, 'available'), (9, 'A-9', 1, NULL, 1, 'available'),
        (20, 'M-1', NULL, 3, 2, 'available'), (21, 'M-2', NULL, 3, 2, 'available'), (30, 'B-1', 2, NULL, 5, 'available');
      INSERT INTO card_wins (id, card_id, method, round_id, ip, device_id, device, day, won_at, seen_at, lead_id) VALUES
        (1, 1, 'lucky', NULL, '10.0.0.3', 'dev-1', 'android', '2026-12-08', 500, 500, NULL),
        (2, 2, 'treasure', NULL, '10.0.1.3', NULL, 'ios', '2026-12-09', 600, 600, NULL),
        (4, 3, 'prediction', 1, '10.0.2.3', 'dev-2', 'desktop', '2026-12-09', 700, NULL, NULL),
        (7, 4, 'prediction', 1, '10.0.2.3', 'dev-2', 'desktop', '2026-12-09', 700, NULL, 4);
      INSERT INTO predictions (id, round_id, ip, device_id, device, home, away, outcome, predicted_at, win_id, predictor_name) VALUES
        (1, 1, '10.0.2.3', 'dev-2', 'desktop', 1, 0, 'home', 50, 4, 'أبو خالد'), (2, 1, '10.0.3.3', 'dev-3', 'android', 2, 2, 'draw', 60, NULL, 'سالم'), (3, 2, '10.0.3.3', 'dev-3', 'android', NULL, NULL, 'away', 70, NULL, NULL);`);
    const dump = (t: string, cols: string) => db.raw.prepare(`SELECT ${cols} FROM ${t} ORDER BY id`).all();
    const before = {
      batches: dump('card_batches', 'id, pool_id, round_id, label, file_name, lines, added, duplicates, invalid, created_at, created_by'),
      cards: dump('cards', 'id, code, pool_id, round_id, batch_id, status'),
      wins: dump('card_wins', 'id, card_id, method, round_id, ip, device_id, device, day, won_at, seen_at, lead_id'),
      predictions: dump('predictions', '*'),
      rounds: dump('prediction_rounds', '*'),
      pools: dump('card_pools', '*'),
    };
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-16T10:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([23, 24]);
    expect(r.backupFile).toMatch(/sa7-20261216-100000-before-023[.]db$/);
    expect(readdirSync(backups)).toHaveLength(1);

    // every row as it was, its id with it; the new column empty everywhere
    expect(dump('card_batches', 'id, pool_id, round_id, label, file_name, lines, added, duplicates, invalid, created_at, created_by')).toEqual(before.batches);
    expect(dump('cards', 'id, code, pool_id, round_id, batch_id, status')).toEqual(before.cards);
    expect(dump('card_wins', 'id, card_id, method, round_id, ip, device_id, device, day, won_at, seen_at, lead_id')).toEqual(before.wins);
    expect(dump('predictions', '*')).toEqual(before.predictions);
    expect(dump('prediction_rounds', '*')).toEqual(before.rounds);
    expect(dump('card_pools', '*')).toEqual(before.pools);
    for (const t of ['card_batches', 'cards', 'card_wins']) expect(db.raw.prepare(`SELECT COUNT(*) AS n FROM ${t} WHERE raffle_round_id IS NOT NULL`).get(), t).toEqual({ n: 0 });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE '%_022'").get(), 'the copies made on the way are gone').toEqual({ n: 0 });
    expect(db.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(db.raw.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    expect(db.raw.prepare('PRAGMA defer_foreign_keys').get(), 'the references are checked at every line again').toEqual({ defer_foreign_keys: 0 });
    for (const t of ['raffles', 'raffle_rounds', 'raffle_entries']) expect(db.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get(), t).toEqual({ n: 0 });
    const indexes = (db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' AND (tbl_name IN ('card_batches', 'cards', 'card_wins') OR tbl_name LIKE 'raffle%') ORDER BY name").all() as { name: string }[]).map((x) => x.name);
    expect(indexes).toEqual([
      'card_batches_pool', 'card_wins_at', 'card_wins_day', 'card_wins_device', 'card_wins_ip', 'card_wins_lead', 'card_wins_raffle', 'cards_batch', 'cards_pool', 'cards_raffle', 'cards_round',
      'raffle_entries_address', 'raffle_entries_device', 'raffle_entries_ip', 'raffle_rounds_open',
    ]);

    const refused = (sql: string) => expect(() => db.raw.exec(sql), sql).toThrow(/constraint|NOT NULL|cannot store/i);
    // the tables built again still hold the others: a prediction's card, a winner's first card, a card's upload, an upload's pool
    refused('DELETE FROM card_wins WHERE id = 4');
    refused('DELETE FROM cards WHERE id = 1');
    refused('DELETE FROM card_batches WHERE id = 1');
    refused('DELETE FROM card_pools WHERE id = 2');
    refused('UPDATE predictions SET win_id = 99 WHERE id = 2');
    refused("INSERT INTO cards (code, pool_id, batch_id) VALUES ('A-1', 1, 1)"); // a number enters once
    refused("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (1, 'lucky', '10.0.0.9', 'ios', '2026-12-16', 9)"); // a card, one winner
    // as before: a held card has its pool and its match; a free card of a pool has no match
    refused("UPDATE cards SET status = 'reserved' WHERE id = 7");
    refused('UPDATE cards SET round_id = 2 WHERE id = 7');
    refused("INSERT INTO card_wins (card_id, method, round_id, ip, device, day, won_at) VALUES (7, 'lucky', 1, '10.0.0.9', 'ios', '2026-12-16', 9)");
    refused("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (7, 'prediction', '10.0.0.9', 'ios', '2026-12-16', 9)");
    refused("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (7, 'gift', '10.0.0.9', 'ios', '2026-12-16', 9)");

    // a raffle: once (dates in its round) or daily (two times, from a pool)
    const raffle = (cols: string, vals: string) => `INSERT INTO raffles (title, draw, winners, created_at, ${cols}) VALUES ('قرعة', 'auto', 2, 1, ${vals})`;
    db.raw.exec(raffle('id, repeat, pool_id', "1, 'once', 1"));
    db.raw.exec(raffle('id, repeat, open_time, close_time, pool_id', "2, 'daily', '08:00', '21:00', 1"));
    db.raw.exec(raffle('id, repeat', "3, 'once'")); // its own cards
    refused(raffle('repeat, open_time, close_time', "'daily', '08:00', '21:00'")); // a daily raffle takes its cards from a pool
    refused(raffle('repeat, pool_id', "'daily', 1")); // and has its two times
    refused(raffle('repeat, open_time, close_time, pool_id', "'once', '08:00', '21:00', 1"));
    refused(raffle('repeat, open_time, pool_id', "'daily', '08:00', 1"));
    refused(raffle('repeat, open_time, close_time, pool_id', "'daily', '08:00', '08:00', 1"));
    refused(raffle('repeat, open_time, close_time, pool_id', "'daily', '8:00', '21:00', 1"));
    refused(raffle('repeat, pool_id', "'weekly', 1"));
    refused(raffle('repeat, pool_id', "'once', 99"));
    refused("UPDATE raffles SET status = 'stopped' WHERE id = 1"); // only a daily raffle is stopped
    refused("UPDATE raffles SET skipped_day = '2026-12-16' WHERE id = 2"); // a day passed over has its reason
    refused("UPDATE raffles SET skipped_day = '2026-12-16', skip_reason = 'rain' WHERE id = 2");
    for (const set of ['winners = 0', 'winners = 10001', 'per_winner = 0', 'per_winner = 11', "draw = 'later'", 'hotspot = 2', "title = ''", "note = ''"]) refused(`UPDATE raffles SET ${set} WHERE id = 1`);
    db.raw.exec("UPDATE raffles SET status = 'stopped', skipped_day = '2026-12-16', skip_reason = 'stock' WHERE id = 2");

    const round = (id: number, raffleId: number, day: string, rest = '') => `INSERT INTO raffle_rounds (id, raffle_id, day, open_at, close_at, winners, per_winner, pool_id, created_at${rest ? ', ' + rest.split('=')[0] : ''}) VALUES (${id}, ${raffleId}, '${day}', 100, 200, 2, 1, ${raffleId === 3 ? 'NULL' : '1'}, 1${rest ? ', ' + rest.split('=')[1] : ''})`;
    db.raw.exec(round(1, 1, '2026-12-16'));
    db.raw.exec(round(2, 2, '2026-12-16'));
    db.raw.exec(round(3, 3, '2026-12-16'));
    refused(round(4, 2, '2026-12-16')); // one round of a raffle a day
    refused(round(4, 9, '2026-12-17'));
    refused('UPDATE raffle_rounds SET close_at = 100 WHERE id = 1');
    refused("UPDATE raffle_rounds SET status = 'drawn' WHERE id = 1"); // a drawn round has its time and its counts
    refused("UPDATE raffle_rounds SET status = 'drawn', closed_at = 300 WHERE id = 1");
    refused("UPDATE raffle_rounds SET status = 'cancelled' WHERE id = 1");
    refused('UPDATE raffle_rounds SET entrants = 3 WHERE id = 1');
    refused('UPDATE raffle_rounds SET closed_at = 300 WHERE id = 1');

    // a card held for a raffle from its pool; a raffle's own card; never a match's and a raffle's at once
    db.raw.exec("UPDATE cards SET status = 'reserved', raffle_round_id = 1 WHERE id = 7");
    refused('UPDATE cards SET round_id = 2 WHERE id = 7');
    refused("UPDATE cards SET status = 'available' WHERE id = 7");
    refused('UPDATE cards SET raffle_round_id = 99 WHERE id = 9');
    db.raw.exec('INSERT INTO card_batches (id, raffle_round_id, lines, added, duplicates, invalid, created_at) VALUES (8, 3, 2, 2, 0, 0, 1)');
    refused('INSERT INTO card_batches (pool_id, raffle_round_id, lines, added, duplicates, invalid, created_at) VALUES (1, 3, 2, 2, 0, 0, 1)');
    refused('INSERT INTO card_batches (round_id, raffle_round_id, lines, added, duplicates, invalid, created_at) VALUES (3, 3, 2, 2, 0, 0, 1)');
    refused('INSERT INTO card_batches (lines, added, duplicates, invalid, created_at) VALUES (2, 2, 0, 0, 1)');
    db.raw.exec("INSERT INTO cards (id, code, raffle_round_id, batch_id) VALUES (40, 'R-1', 3, 8), (41, 'R-2', 3, 8)");
    refused("INSERT INTO cards (code, batch_id) VALUES ('R-3', 8)"); // a card is a pool's, a match's or a raffle's
    refused("UPDATE cards SET status = 'reserved' WHERE id = 40"); // only a pool's card is held

    // the winners' log: a raffle's card names its round, and only a raffle's does; a winner's other cards name the first
    db.raw.exec("UPDATE cards SET status = 'won' WHERE id IN (40, 41)");
    db.raw.exec("INSERT INTO card_wins (id, card_id, method, raffle_round_id, ip, device_id, device, day, won_at) VALUES (10, 40, 'raffle', 3, '10.0.5.3', 'dev-5', 'android', '2026-12-16', 300)");
    db.raw.exec("INSERT INTO card_wins (id, card_id, method, raffle_round_id, ip, device_id, device, day, won_at, lead_id) VALUES (11, 41, 'raffle', 3, '10.0.5.3', 'dev-5', 'android', '2026-12-16', 300, 10)");
    refused("INSERT INTO card_wins (card_id, method, ip, device, day, won_at) VALUES (9, 'raffle', '10.0.0.9', 'ios', '2026-12-16', 9)");
    refused("INSERT INTO card_wins (card_id, method, raffle_round_id, ip, device, day, won_at) VALUES (9, 'lucky', 3, '10.0.0.9', 'ios', '2026-12-16', 9)");
    refused("INSERT INTO card_wins (card_id, method, raffle_round_id, ip, device, day, won_at) VALUES (9, 'raffle', 99, '10.0.0.9', 'ios', '2026-12-16', 9)");
    refused("INSERT INTO card_wins (card_id, method, ip, device, day, won_at, lead_id) VALUES (9, 'treasure', '10.0.0.9', 'ios', '2026-12-16', 9, 1)");

    // the entries: one a device a round, one an address for a browser that keeps no id; a name of 2 to 40 letters
    const entry = (roundId: number, ip: string, dev: string | null, name = 'أبو خالد') => `INSERT INTO raffle_entries (round_id, ip, device_id, device, name, entered_at) VALUES (${roundId}, '${ip}', ${dev === null ? 'NULL' : `'${dev}'`}, 'android', '${name}', 150)`;
    db.raw.exec(entry(3, '10.0.5.3', 'dev-5'));
    db.raw.exec(entry(3, '10.0.5.3', 'dev-6')); // another phone on the same address: the code decides (cards.repeat_by)
    db.raw.exec(entry(3, '10.0.6.3', null));
    db.raw.exec(entry(2, '10.0.5.3', 'dev-5')); // the same phone in another round
    refused(entry(3, '10.0.9.3', 'dev-5'));
    refused(entry(3, '10.0.6.3', null));
    refused(entry(99, '10.0.7.3', 'dev-7'));
    refused(entry(3, '10.0.7.3', 'dev-7', 'x'));
    refused(entry(3, '10.0.7.3', 'dev-7', 'ا'.repeat(41)));
    db.raw.exec('UPDATE raffle_entries SET win_id = 10 WHERE id = 1');
    refused('UPDATE raffle_entries SET win_id = 10 WHERE id = 2'); // a prize, one entry
    refused('UPDATE raffle_entries SET win_id = 99 WHERE id = 2');
    refused("UPDATE raffle_entries SET shown_name = 'x' WHERE id = 2");
    refused('UPDATE raffle_entries SET name_hidden = 2 WHERE id = 2');
    refused('DELETE FROM card_wins WHERE id = 10');
    expect(db.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
  });

  it('a server at 023_raffles (with a drawn round, an open one and their entries) gets 024_raffle_excluded: a copy first, every entry kept and none marked; its rule', () => {
    const db = newDb();
    const all = loadMigrations(MIGRATIONS_DIR);
    const upTo23 = dirWith(Object.fromEntries(all.filter((m) => m.version <= 23).map((m) => [`${String(m.version).padStart(3, '0')}_${m.name}.sql`, m.sql])));
    expect(migrate(db, { dir: upTo23 }).current).toBe(23);
    db.raw.exec(`INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي 200', 1);
      INSERT INTO card_batches (id, pool_id, lines, added, duplicates, invalid, created_at) VALUES (1, 1, 2, 2, 0, 0, 1);
      INSERT INTO cards (id, code, pool_id, batch_id, status) VALUES (1, 'K-1', 1, 1, 'won'), (2, 'K-2', 1, 1, 'available');
      INSERT INTO raffles (id, title, repeat, open_time, close_time, draw, winners, pool_id, created_at) VALUES (1, 'قرعة اليوم', 'daily', '08:00', '21:00', 'auto', 1, 1, 1);
      INSERT INTO raffle_rounds (id, raffle_id, day, open_at, close_at, winners, per_winner, pool_id, status, closed_at, entrants, eligible, winners_visible_until, created_at) VALUES (1, 1, '2026-12-19', 100, 200, 1, 1, 1, 'drawn', 200, 2, 2, 900, 100);
      INSERT INTO raffle_rounds (id, raffle_id, day, open_at, close_at, winners, per_winner, pool_id, created_at) VALUES (2, 1, '2026-12-20', 300, 400, 1, 1, 1, 300);
      INSERT INTO card_wins (id, card_id, method, raffle_round_id, ip, device_id, device, day, won_at) VALUES (1, 1, 'raffle', 1, '10.0.5.3', 'dev-5', 'android', '2026-12-19', 200);
      INSERT INTO raffle_entries (id, round_id, ip, device_id, device, name, shown_name, name_hidden, entered_at, win_id) VALUES
        (1, 1, '10.0.5.3', 'dev-5', 'android', 'أبو خالد', 'خالد', 1, 110, 1), (2, 1, '10.0.6.3', NULL, 'ios', 'سالم', NULL, 0, 120, NULL), (3, 2, '10.0.5.3', 'dev-5', 'android', 'أبو خالد', NULL, 0, 310, NULL);`);
    const cols = 'id, round_id, ip, device_id, device, name, shown_name, name_hidden, entered_at, win_id';
    const before = db.raw.prepare(`SELECT ${cols} FROM raffle_entries ORDER BY id`).all();
    const backups = tmp('sa7-bk-');
    const r = migrate(db, { backupDir: backups, now: () => new Date('2026-12-20T13:00:00Z') });
    expect(r.applied.map((m) => m.version)).toEqual([24]);
    expect(r.backupFile).toMatch(/sa7-20261220-130000-before-024[.]db$/);
    expect(readdirSync(backups)).toHaveLength(1);
    expect(db.raw.prepare(`SELECT ${cols} FROM raffle_entries ORDER BY id`).all()).toEqual(before);
    // nobody is marked: who the old rule kept out of a draw is not known
    expect(db.raw.prepare('SELECT id, excluded FROM raffle_entries ORDER BY id').all()).toEqual([{ id: 1, excluded: 0 }, { id: 2, excluded: 0 }, { id: 3, excluded: 0 }]);
    expect(db.raw.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(db.raw.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' });
    // a new entry is not marked unless the draw says so; the mark is 0 or 1
    db.raw.exec("INSERT INTO raffle_entries (round_id, ip, device_id, device, name, entered_at) VALUES (2, '10.0.7.3', 'dev-7', 'android', 'منى', 320)");
    expect(db.raw.prepare('SELECT excluded FROM raffle_entries WHERE id = 4').get()).toEqual({ excluded: 0 });
    db.raw.exec('UPDATE raffle_entries SET excluded = 1 WHERE id = 4');
    for (const v of ['2', '-1', 'NULL', "'yes'"]) expect(() => db.raw.exec(`UPDATE raffle_entries SET excluded = ${v} WHERE id = 4`), v).toThrow(/constraint|NOT NULL|cannot store/i);
    // the entries' own rules still hold
    expect(() => db.raw.exec("INSERT INTO raffle_entries (round_id, ip, device_id, device, name, entered_at) VALUES (2, '10.0.9.3', 'dev-7', 'android', 'منى', 330)")).toThrow(/constraint/i);
  });

  it('checks the references inside the file\'s own transaction: a file that leaves a row pointing at nothing is undone, like one that fails', () => {
    const db = newDb();
    const base = `CREATE TABLE parent (id INTEGER PRIMARY KEY) STRICT;
      CREATE TABLE child (id INTEGER PRIMARY KEY, parent_id INTEGER NOT NULL REFERENCES parent (id)) STRICT;
      INSERT INTO parent VALUES (1), (2);
      INSERT INTO child VALUES (1, 1), (2, 2), (3, 2);`;
    // built again the way 023 does it, but a row is lost on the way
    const lossy = `PRAGMA defer_foreign_keys = ON;
      CREATE TABLE parent_old AS SELECT * FROM parent;
      DROP TABLE parent;
      CREATE TABLE parent (id INTEGER PRIMARY KEY, note TEXT) STRICT;
      INSERT INTO parent (id) SELECT id FROM parent_old WHERE id <> 2;
      DROP TABLE parent_old;`;
    const dir = dirWith({ '001_base.sql': base, '002_lossy.sql': lossy });
    let err: unknown;
    try {
      migrate(db, { dir });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(MigrationError);
    expect((err as Error).message).toMatch(/002_lossy[.]sql failed and was undone: foreign key check failed: 2 rows [(]child row 2 -> parent; child row 3 -> parent[)]/);
    // the first file stayed, the second left nothing: the table as it was, with its row
    expect(db.raw.prepare('SELECT version FROM schema_migrations').all()).toEqual([{ version: 1 }]);
    expect(db.raw.prepare('SELECT id FROM parent ORDER BY id').all()).toEqual([{ id: 1 }, { id: 2 }]);
    expect(db.raw.prepare("SELECT sql FROM sqlite_master WHERE name = 'parent'").get()).toEqual({ sql: 'CREATE TABLE parent (id INTEGER PRIMARY KEY) STRICT' });
    expect(db.raw.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'parent_old'").get()).toEqual({ n: 0 });
    expect(db.raw.isTransaction).toBe(false);
    // the same file with every row kept goes through
    const whole = dirWith({ '001_base.sql': base, '002_lossy.sql': lossy.replace(' WHERE id <> 2', '') });
    const db2 = newDb();
    expect(migrate(db2, { dir: whole }).current).toBe(2);
    expect(db2.raw.prepare('SELECT COUNT(*) AS n FROM child').get()).toEqual({ n: 3 });
    expect(() => db2.raw.exec('DELETE FROM parent WHERE id = 2')).toThrow(/constraint/i);
  });

  it('ships the real migrations with LF line endings and stable checksums', () => {
    for (const m of loadMigrations(MIGRATIONS_DIR)) {
      expect(m.sql.includes('\r')).toBe(false);
      expect(m.checksum).toBe(checksumOf(m.sql));
    }
  });
});
