-- 005_stats: viewing events of titles and live channels, the admin's picks (T104, T106).
-- Reference: specs/001-sa7-portal/data-model.md, section "005_stats".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).

CREATE TABLE view_events (
  id            INTEGER PRIMARY KEY,
  title_jf_id   TEXT    NOT NULL,        -- المسلسل لا الحلقة: يُحسب عملاً واحداً (FR-801)
  episode_jf_id TEXT,
  section_id    INTEGER,
  client_hash   TEXT    NOT NULL,        -- العنوان مموّهاً (FR-803)
  device        TEXT    NOT NULL CHECK (device IN ('android', 'ios', 'desktop', 'other')),
  route         TEXT    NOT NULL CHECK (route IN ('a', 'b', 'c')),
  started_at    INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX view_events_time  ON view_events (started_at);
CREATE INDEX view_events_title ON view_events (title_jf_id, started_at);

CREATE TABLE live_views (
  id          INTEGER PRIMARY KEY,
  channel_id  INTEGER NOT NULL,          -- بلا REFERENCES: حذف القناة لا يمحو مشاهداتها من الإحصاءات
  client_hash TEXT    NOT NULL,
  device      TEXT    NOT NULL CHECK (device IN ('android', 'ios', 'desktop', 'other')),
  started_at  INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX live_views_time    ON live_views (started_at);
CREATE INDEX live_views_channel ON live_views (channel_id, started_at);

CREATE TABLE picks (
  id          INTEGER PRIMARY KEY,
  title_jf_id TEXT    NOT NULL UNIQUE,
  note        TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at  INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
