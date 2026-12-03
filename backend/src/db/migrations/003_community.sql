-- 003_community: announcements, requests and their votes, reports (T094-T096).
-- Reference: specs/001-sa7-portal/data-model.md, section "003_community".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).

CREATE TABLE announcements (
  id         INTEGER PRIMARY KEY,
  kind       TEXT    NOT NULL CHECK (kind IN ('offer', 'news', 'maintenance')),
  text       TEXT    NOT NULL CHECK (length(text) BETWEEN 1 AND 300),
  link_url   TEXT,                       -- مسار داخلي (/title/...) أو رابط http
  starts_at  INTEGER NOT NULL,
  ends_at    INTEGER,                    -- NULL = حتى يُوقف
  sort_order INTEGER NOT NULL DEFAULT 0,
  active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX announcements_window ON announcements (active, starts_at, ends_at);

CREATE TABLE requests (
  id                 INTEGER PRIMARY KEY,
  title_text         TEXT    NOT NULL,   -- كما كتبه أول طالب
  title_key          TEXT    NOT NULL,   -- النص المطبَّع بالجذوع، مرتّب الكلمات؛ مفتاح الدمج
  kind               TEXT    NOT NULL CHECK (kind IN ('movie', 'series', 'other')),
  status             TEXT    NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_progress', 'done', 'rejected')),
  votes              INTEGER NOT NULL DEFAULT 1,       -- عدد الأجهزة المختلفة (يُحدَّث مع request_votes)
  linked_title_jf_id TEXT,               -- العمل بعد توفيره (د5)
  merged_into        INTEGER REFERENCES requests(id) ON DELETE SET NULL,
  admin_note         TEXT,
  created_at         INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at         INTEGER NOT NULL DEFAULT (unixepoch()),
  last_vote_at       INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE UNIQUE INDEX requests_open_key ON requests (title_key, kind) WHERE status IN ('new', 'in_progress') AND merged_into IS NULL;
CREATE INDEX requests_queue ON requests (status, votes DESC, last_vote_at DESC);

CREATE TABLE request_votes (
  id          INTEGER PRIMARY KEY,
  request_id  INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  client_hash TEXT    NOT NULL,
  note        TEXT,
  created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (request_id, client_hash)
) STRICT;
CREATE INDEX request_votes_client ON request_votes (client_hash, created_at);

CREATE TABLE reports (
  id              INTEGER PRIMARY KEY,
  title_jf_id     TEXT    NOT NULL,      -- (د5)
  episode_jf_id   TEXT,
  jf_source_id    TEXT,                  -- الملف الذي كان يعمل
  kind            TEXT    NOT NULL CHECK (kind IN ('no_audio', 'subtitles', 'not_playing', 'stutter', 'wrong_file', 'other')),
  note            TEXT    CHECK (note IS NULL OR length(note) <= 500),
  device          TEXT    NOT NULL CHECK (device IN ('android', 'ios', 'desktop', 'other')),
  route           TEXT    CHECK (route IN ('a', 'b', 'c')),
  tech            TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(tech)),  -- لقطة: الحاوية والترميزات ووكيل المستخدم
  client_hash     TEXT    NOT NULL,
  status          TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  created_at      INTEGER NOT NULL DEFAULT (unixepoch()),
  resolved_at     INTEGER
) STRICT;
CREATE INDEX reports_open   ON reports (status, title_jf_id, created_at DESC);
CREATE INDEX reports_client ON reports (client_hash, created_at);
