-- 002_live: the live channels (T079). Reference: specs/001-sa7-portal/data-model.md, section "002_live".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).

CREATE TABLE channel_groups (
  id         INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO channel_groups (name, sort_order) VALUES ('رياضة', 1), ('أخبار', 2), ('أطفال', 3), ('منوعات', 4);

CREATE TABLE channels (
  id          INTEGER PRIMARY KEY,
  name        TEXT    NOT NULL,
  logo_file   TEXT,                      -- اسم ملف في data\logos\ (يرفعه المدير)
  group_id    INTEGER REFERENCES channel_groups(id) ON DELETE SET NULL,
  source_type TEXT    NOT NULL CHECK (source_type IN ('local', 'url')),
  source      TEXT    NOT NULL,          -- local: اسم ملف القائمة مثل live1.m3u8 ؛ url: رابط HLS كامل
  sort_order  INTEGER NOT NULL DEFAULT 0,
  visible     INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
  created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK (source_type <> 'local' OR (source GLOB '*.m3u8' AND source NOT GLOB '*[/\]*' AND source NOT GLOB '*..*'))
) STRICT;
CREATE INDEX channels_group ON channels (group_id, sort_order);

CREATE TABLE channel_health (
  channel_id     INTEGER PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
  status         TEXT    NOT NULL DEFAULT 'unknown' CHECK (status IN ('ok', 'stalled', 'missing', 'unknown')),
  media_sequence INTEGER,                -- آخر #EXT-X-MEDIA-SEQUENCE رآه الفاحص
  last_change_at INTEGER,                -- متى تقدّم الرقم آخر مرة
  checked_at     INTEGER,
  fail_count     INTEGER NOT NULL DEFAULT 0,
  alert_open     INTEGER NOT NULL DEFAULT 0 CHECK (alert_open IN (0, 1))   -- يظهر في عدادات /admin
) STRICT;
