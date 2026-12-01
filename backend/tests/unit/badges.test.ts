// T044 — Badges and file details (FR-1001 to FR-1003, FR-108; contract 2; data-model.md "titles").

import { describe, expect, it } from 'vitest';
import { BADGE_COLUMNS, FILE_INFO_COLUMNS, badges, episodeFileBadges, fileInfo, languageBadge, readNewDays, type BadgeRow } from '../../src/catalog/badges.js';
import { VISIBLE_JOINS } from '../../src/catalog/visibility.js';
import { openDatabase } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';

const NOW = 1_796_083_200;
const DAY = 86_400;
const row = (more: Partial<BadgeRow> = {}): BadgeRow => ({
  quality: '720p', lang_derived: null, compat: 'web', added_at: NOW - 100 * DAY, override_lang: null, section_lang: null, ...more,
});

describe('the language badge, in the order of FR-1002', () => {
  // [owner correction, section default, from the file, shown]
  it.each([
    [null, null, null, null],
    [null, null, 'subbed', 'subbed'],
    [null, null, 'dubbed', 'dubbed'],
    [null, 'dubbed', 'subbed', 'dubbed'], // the section wins over the file
    [null, 'none', 'subbed', null], // "none" stops the search
    ['subbed', 'dubbed', 'dubbed', 'subbed'], // the owner wins over everything
    ['none', 'dubbed', 'subbed', null],
    ['dubbed', 'none', null, 'dubbed'],
    [null, null, 'nonsense', null],
    ['nonsense', null, 'subbed', 'subbed'], // an unknown value passes to the next level
  ])('owner %s, section %s, file %s -> %s', (o, s, f, want) => {
    expect(languageBadge(o, s, f)).toBe(want);
  });
});

describe('badges', () => {
  it('quality from the stored value, unknown values dropped', () => {
    expect(badges(row({ quality: '4K' }), NOW, 14).quality).toBe('4K');
    expect(badges(row({ quality: null }), NOW, 14).quality).toBeNull();
    expect(badges(row({ quality: '8K' }), NOW, 14).quality).toBeNull();
  });

  it('"new" for 14 days by default, to the second; never for a date in the future', () => {
    expect(badges(row({ added_at: NOW - 14 * DAY + 1 }), NOW, 14).isNew).toBe(true);
    expect(badges(row({ added_at: NOW - 14 * DAY }), NOW, 14).isNew).toBe(false);
    expect(badges(row({ added_at: NOW - 3 * DAY }), NOW, 2).isNew).toBe(false);
    expect(badges(row({ added_at: NOW + 60 }), NOW, 14).isNew).toBe(true); // clocks a minute apart
    expect(badges(row({ added_at: NOW + 30 * DAY }), NOW, 14).isNew).toBe(false); // a wrong date in Jellyfin
  });

  it('"needs VLC" for vlc only: HEVC plays on the iPhone, unknown is not known (data-model.md)', () => {
    expect(['web', 'remux', 'device', 'vlc', 'unknown'].map((compat) => badges(row({ compat }), NOW, 14).needsVlc)).toEqual([false, false, false, true, false]);
  });

  it('reads badges.new_days, 14 by default, within 1-90', () => {
    const db = openDatabase(':memory:');
    migrate(db);
    expect(readNewDays(db)).toBe(14);
    db.prepare("INSERT INTO settings (key, value) VALUES ('badges.new_days', '30')").run();
    expect(readNewDays(db)).toBe(30);
    db.prepare("UPDATE settings SET value = '91' WHERE key = 'badges.new_days'").run();
    expect(readNewDays(db)).toBe(14);
  });

  it('BADGE_COLUMNS and FILE_INFO_COLUMNS are real columns: a query with them runs', () => {
    const db = openDatabase(':memory:');
    migrate(db);
    db.raw.exec(`
      INSERT INTO sections (id, jf_id, jf_name, kind, status, lang_badge) VALUES (1, '${'a'.repeat(32)}', 'مدبلج', 'movies', 'active', 'dubbed');
      INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, quality, compat, lang_derived)
        VALUES (1, '${'b'.repeat(32)}', 1, 'movie', 'x', 'x', ${NOW - DAY}, 'x', 1, '1080p', 'vlc', 'subbed');
      INSERT INTO title_overrides (title_jf_id, lang_badge) VALUES ('${'b'.repeat(32)}', 'none');
      INSERT INTO media_files (jf_source_id, jf_item_id, title_id, file_name, seen_run, quality, compat, container, bitrate, audio_tracks)
        VALUES ('${'c'.repeat(32)}', '${'b'.repeat(32)}', 1, 'secret name.rmvb', 1, '720p', 'vlc', 'rmvb', 20000000, '[{"index":1,"codec":"cook","lang":"ara","default":true}]');
    `);
    const r = db.prepare(`SELECT ${BADGE_COLUMNS} FROM titles t ${VISIBLE_JOINS}`).get() as unknown as BadgeRow;
    expect(badges(r, NOW, 14)).toEqual({ quality: '1080p', lang: null, isNew: true, needsVlc: true });
    const f = db.prepare(`SELECT ${FILE_INFO_COLUMNS} FROM media_files`).get() as never;
    expect(JSON.stringify(fileInfo(f, RATE_DEFAULTS))).not.toContain('secret name');
  });
});

describe('fileInfo (contract 2, FileInfo)', () => {
  const f = {
    jf_source_id: 'c'.repeat(32), quality: '720p', container: 'rm', size: 734_003_200, duration_s: 6120, compat: 'vlc', bitrate: 600_000,
    audio_tracks: JSON.stringify([{ index: 1, codec: 'cook', channels: 2, lang: 'ara', title: null, default: true }]),
    subtitle_tracks: JSON.stringify([
      { index: 2, codec: 'subrip', lang: 'ara', title: null, text: true, external: false, forced: false, default: false },
      { index: 3, codec: 'dvdsub', lang: 'eng', title: null, text: false, external: false, forced: false, default: false },
    ]),
  };

  it('matches the contract example, with Arabic labels and nothing about the path', () => {
    expect(fileInfo(f, RATE_DEFAULTS)).toEqual({
      sourceId: 'c'.repeat(32), quality: '720p', container: 'rm', sizeBytes: 734_003_200, durationS: 6120, compat: 'vlc', highBitrate: false,
      audio: [{ index: 1, lang: 'ara', label: 'العربية' }],
      subtitles: [{ index: 2, lang: 'ara', label: 'العربية', text: true }, { index: 3, lang: 'eng', label: 'الإنجليزية', text: false }],
    });
  });

  it('highBitrate when the cap cuts the file (FR-108): 11.18 Mbps with the defaults', () => {
    expect(fileInfo({ ...f, bitrate: 11_184_811 }, RATE_DEFAULTS).highBitrate).toBe(true);
    expect(fileInfo({ ...f, bitrate: null }, RATE_DEFAULTS).highBitrate).toBe(false);
  });

  it('unreadable track lists give empty lists, not an error; unknown compat becomes unknown', () => {
    const r = fileInfo({ ...f, audio_tracks: 'x', subtitle_tracks: '{"a":1}', compat: 'odd' }, RATE_DEFAULTS);
    expect([r.audio, r.subtitles, r.compat]).toEqual([[], [], 'unknown']);
    expect(fileInfo({ ...f, audio_tracks: '[{"codec":"aac"},null]' }, RATE_DEFAULTS).audio).toEqual([]);
  });

  it('episodeFileBadges: the episode first version, or nothing known', () => {
    expect(episodeFileBadges({ quality: '1080p', compat: 'remux', bitrate: 30_000_000 }, RATE_DEFAULTS)).toEqual({ quality: '1080p', compat: 'remux', highBitrate: true });
    expect(episodeFileBadges(undefined, RATE_DEFAULTS)).toEqual({ quality: null, compat: 'unknown', highBitrate: false });
  });
});
