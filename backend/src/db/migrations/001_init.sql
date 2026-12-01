-- 001_init: the foundation tables (task T022).
-- Generated from the SQL blocks under "# 001_init" in specs/001-sa7-portal/data-model.md, in the
-- same order. That document is the reference: change it first, then write a NEW migration.
-- Never edit this file after it has run on the server: its checksum is recorded in
-- schema_migrations and the backend refuses to start if it changes.
-- No BEGIN/COMMIT here: the migration runner wraps the whole file in one transaction.

CREATE TABLE settings (
  key        TEXT    PRIMARY KEY,
  value      TEXT    NOT NULL CHECK (json_valid(value)),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT, WITHOUT ROWID;

CREATE TABLE settings_audit (
  id            INTEGER PRIMARY KEY,
  changed_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  admin_user_id INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  key           TEXT    NOT NULL,
  old_value     TEXT,                    -- JSON؛ NULL = كانت القيمة الافتراضية
  new_value     TEXT    NOT NULL,        -- JSON كما طلبها المدير
  result        TEXT    NOT NULL CHECK (result IN ('applied', 'rejected', 'rolled_back')),
  message       TEXT                     -- سبب الرفض أو مخرجات nginx -t
) STRICT;
CREATE INDEX settings_audit_time ON settings_audit (changed_at DESC);

CREATE TABLE sync_runs (
  id            INTEGER PRIMARY KEY,
  kind          TEXT    NOT NULL CHECK (kind IN ('full', 'incremental', 'section', 'jf_scan')),
  section_id    INTEGER REFERENCES sections(id) ON DELETE SET NULL,   -- لـ section وjf_scan لقسم واحد
  source        TEXT    NOT NULL CHECK (source IN ('boot', 'timer', 'nightly', 'admin')),
  started_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  finished_at   INTEGER,
  status        TEXT    NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'partial', 'failed')),
  progress      REAL,                    -- 0..100 أثناء التشغيل
  items_seen    INTEGER NOT NULL DEFAULT 0,
  items_changed INTEGER NOT NULL DEFAULT 0,
  items_removed INTEGER NOT NULL DEFAULT 0,
  message       TEXT
) STRICT;
CREATE INDEX sync_runs_time ON sync_runs (started_at DESC);
CREATE INDEX sync_runs_kind ON sync_runs (kind, status, finished_at DESC);

CREATE TABLE tabs (
  id         INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL UNIQUE,
  icon       TEXT,                       -- اسم أيقونة من مجموعة الواجهة الثابتة
  sort_order INTEGER NOT NULL DEFAULT 0,
  visible    INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

INSERT INTO tabs (name, icon, sort_order) VALUES
  ('أفلام', 'film', 1), ('مسلسلات', 'tv', 2), ('منوعات', 'sparkles', 3), ('صوتيات', 'music', 4);

CREATE TABLE sections (
  id                 INTEGER PRIMARY KEY,
  jf_id              TEXT    NOT NULL UNIQUE,     -- معرّف المكتبة (CollectionFolder)
  jf_name            TEXT    NOT NULL,            -- الاسم في Jellyfin
  jf_collection_type TEXT,                        -- movies | tvshows | music | homevideos | mixed | ...
  display_name       TEXT,                        -- NULL = jf_name
  icon               TEXT,
  kind               TEXT    NOT NULL CHECK (kind IN ('movies', 'series', 'clips', 'audio')),
  tab_id             INTEGER REFERENCES tabs(id) ON DELETE SET NULL,
  sort_order         INTEGER NOT NULL DEFAULT 0,
  status             TEXT    NOT NULL DEFAULT 'pending'
                             CHECK (status IN ('pending', 'active', 'hidden', 'gone')),
  lang_badge         TEXT    CHECK (lang_badge IN ('subbed', 'dubbed', 'none')),  -- NULL = يُستنتج من الملف
  home_row           INTEGER NOT NULL DEFAULT 1 CHECK (home_row IN (0, 1)),
  trending_excluded  INTEGER NOT NULL DEFAULT 0 CHECK (trending_excluded IN (0, 1)),
  item_count         INTEGER NOT NULL DEFAULT 0,
  first_seen_at      INTEGER NOT NULL DEFAULT (unixepoch()),
  last_synced_at     INTEGER,
  updated_at         INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX sections_tab ON sections (tab_id, sort_order);

CREATE TABLE titles (
  id             INTEGER PRIMARY KEY,
  jf_id          TEXT    NOT NULL UNIQUE,
  section_id     INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  kind           TEXT    NOT NULL CHECK (kind IN ('movie', 'series', 'video', 'audio')),
  name           TEXT    NOT NULL,
  original_title TEXT,
  sort_name      TEXT    NOT NULL,
  year           INTEGER,
  overview       TEXT,
  rating         REAL,                    -- CommunityRating من 10
  official_rating TEXT,
  runtime_s      INTEGER,                 -- للفيلم والمقطع والصوت
  album          TEXT,                    -- للصوت
  artist         TEXT,                    -- للصوت
  poster_tag     TEXT,                    -- ImageTags.Primary (لكسر التخزين المؤقت للصورة)
  backdrop_tag   TEXT,                    -- BackdropImageTags[0]
  poster_ratio   REAL,                    -- PrimaryImageAspectRatio
  added_at       INTEGER NOT NULL,        -- DateCreated؛ للمسلسل DateLastMediaAdded
  premiere_date  TEXT,                    -- YYYY-MM-DD
  season_count   INTEGER NOT NULL DEFAULT 0,
  episode_count  INTEGER NOT NULL DEFAULT 0,
  quality        TEXT    CHECK (quality IN ('4K', '1080p', '720p', 'SD')),
  lang_derived   TEXT    CHECK (lang_derived IN ('subbed', 'dubbed')),
  lang_source    TEXT    CHECK (lang_source IN ('tracks', 'filename')),
  compat         TEXT    NOT NULL DEFAULT 'unknown'
                         CHECK (compat IN ('web', 'remux', 'device', 'vlc', 'unknown')),
  search_text    TEXT    NOT NULL,        -- النص المطبَّع مع الجذوع (انظر «البحث»)
  jf_etag        TEXT,                    -- Etag من Jellyfin لتخطي ما لم يتغير
  seen_run       INTEGER NOT NULL,        -- sync_runs.id لآخر مزامنة رأته
  updated_at     INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX titles_section_added  ON titles (section_id, added_at DESC);
CREATE INDEX titles_section_name   ON titles (section_id, sort_name);
CREATE INDEX titles_section_year   ON titles (section_id, year DESC);
CREATE INDEX titles_section_rating ON titles (section_id, rating DESC);
CREATE INDEX titles_added          ON titles (added_at DESC);

CREATE VIRTUAL TABLE titles_fts USING fts5 (
  search_text,
  content = 'titles',
  content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3'
);

CREATE TRIGGER titles_fts_ai AFTER INSERT ON titles BEGIN
  INSERT INTO titles_fts (rowid, search_text) VALUES (new.id, new.search_text);
END;
CREATE TRIGGER titles_fts_ad AFTER DELETE ON titles BEGIN
  INSERT INTO titles_fts (titles_fts, rowid, search_text) VALUES ('delete', old.id, old.search_text);
END;
CREATE TRIGGER titles_fts_au AFTER UPDATE OF search_text ON titles BEGIN
  INSERT INTO titles_fts (titles_fts, rowid, search_text) VALUES ('delete', old.id, old.search_text);
  INSERT INTO titles_fts (rowid, search_text) VALUES (new.id, new.search_text);
END;

CREATE TABLE genres (
  id      INTEGER PRIMARY KEY,
  name    TEXT    NOT NULL UNIQUE COLLATE NOCASE,   -- كما في Jellyfin: Comedy
  label   TEXT,                                     -- للعرض: كوميدي. NULL = name
  suggest INTEGER NOT NULL DEFAULT 1 CHECK (suggest IN (0, 1))
) STRICT;

CREATE TABLE title_genres (
  title_id INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  genre_id INTEGER NOT NULL REFERENCES genres(id) ON DELETE CASCADE,
  PRIMARY KEY (title_id, genre_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX title_genres_genre ON title_genres (genre_id, title_id);

CREATE TABLE seasons (
  id            INTEGER PRIMARY KEY,
  jf_id         TEXT    NOT NULL UNIQUE,
  title_id      INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  number        INTEGER,                 -- IndexNumber؛ 0 للحلقات الخاصة؛ NULL غير معروف
  name          TEXT    NOT NULL,
  poster_tag    TEXT,
  episode_count INTEGER NOT NULL DEFAULT 0,
  seen_run      INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX seasons_title ON seasons (title_id, number);

CREATE TABLE episodes (
  id         INTEGER PRIMARY KEY,
  jf_id      TEXT    NOT NULL UNIQUE,
  title_id   INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  season_id  INTEGER REFERENCES seasons(id) ON DELETE CASCADE,  -- NULL لحلقة بلا موسم في Jellyfin
  season_no  INTEGER,                    -- ParentIndexNumber
  number     INTEGER,                    -- IndexNumber
  number_end INTEGER,                    -- IndexNumberEnd (حلقة مزدوجة)
  name       TEXT    NOT NULL,
  overview   TEXT,
  runtime_s  INTEGER,
  image_tag  TEXT,
  added_at   INTEGER NOT NULL,
  sort_key   INTEGER NOT NULL,           -- ترتيب العرض داخل المسلسل كما يعيده Jellyfin
  seen_run   INTEGER NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX episodes_season ON episodes (season_id, sort_key);
CREATE INDEX episodes_title  ON episodes (title_id, sort_key);

CREATE TABLE media_files (
  id              INTEGER PRIMARY KEY,
  jf_source_id    TEXT    NOT NULL UNIQUE,   -- MediaSourceInfo.Id
  jf_item_id      TEXT    NOT NULL,          -- العنصر القابل للتشغيل: فيلم أو حلقة أو مقطع
  title_id        INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  episode_id      INTEGER REFERENCES episodes(id) ON DELETE CASCADE,
  version_index   INTEGER NOT NULL DEFAULT 0,  -- ترتيب النسخة إن كان للعمل أكثر من ملف
  file_name       TEXT    NOT NULL,          -- اسم الملف فقط، للشارات وللتشخيص
  nas_path        TEXT,                      -- المسار الكامل كما يراه Jellyfin (د2)؛ لا يُرسل للمشترك أبداً
  container       TEXT,                      -- اسم واحد موحَّد: mp4 | mkv | avi | rm | rmvb | flv | mpeg | ...
  size            INTEGER,
  bitrate         INTEGER,                   -- بت/ث
  duration_s      INTEGER,
  video_codec     TEXT,
  video_profile   TEXT,
  width           INTEGER,
  height          INTEGER,
  bit_depth       INTEGER,
  video_range     TEXT,                      -- SDR | HDR10 | DOVI | ...
  interlaced      INTEGER NOT NULL DEFAULT 0 CHECK (interlaced IN (0, 1)),
  audio_tracks    TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(audio_tracks)),
  subtitle_tracks TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(subtitle_tracks)),
  streams_known   INTEGER NOT NULL DEFAULT 1 CHECK (streams_known IN (0, 1)),
  quality         TEXT    CHECK (quality IN ('4K', '1080p', '720p', 'SD')),
  compat          TEXT    NOT NULL DEFAULT 'unknown'
                          CHECK (compat IN ('web', 'remux', 'device', 'vlc', 'unknown')),
  seen_run        INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX media_files_item    ON media_files (jf_item_id, version_index);
CREATE INDEX media_files_title   ON media_files (title_id);
CREATE INDEX media_files_episode ON media_files (episode_id);

CREATE TABLE title_overrides (
  title_jf_id   TEXT    PRIMARY KEY,
  lang_badge    TEXT    CHECK (lang_badge IN ('subbed', 'dubbed', 'none')),  -- NULL = لا تصحيح
  hidden        INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  hidden_until  INTEGER,                 -- إخفاء مؤقت من شاشة البلاغات
  hidden_reason TEXT,
  updated_at    INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT, WITHOUT ROWID;

CREATE TABLE admin_users (
  id              INTEGER PRIMARY KEY,
  username        TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash   TEXT    NOT NULL,      -- scrypt$N$r$p$<salt base64>$<hash base64>
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until    INTEGER,
  last_login_at   INTEGER,
  created_at      INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at      INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE TABLE admin_sessions (
  id_hash      TEXT    PRIMARY KEY,      -- sha256 للرمز؛ الرمز نفسه في الكوكي فقط
  user_id      INTEGER NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL DEFAULT (unixepoch()),
  last_seen_at INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at   INTEGER NOT NULL,         -- created_at + 7 أيام
  ip           TEXT    NOT NULL,
  user_agent   TEXT
) STRICT, WITHOUT ROWID;
CREATE INDEX admin_sessions_user ON admin_sessions (user_id);

CREATE TABLE blocked_log (
  id          INTEGER PRIMARY KEY,
  day         TEXT    NOT NULL,          -- YYYY-MM-DD بتوقيت اليمن
  ip          TEXT    NOT NULL,          -- العنوان الحقيقي: المدير يحتاجه ليتصرف
  reason      TEXT    NOT NULL CHECK (reason IN (
                'blocked_agent', 'bad_grant', 'expired', 'ip_mismatch', 'maintenance', 'not_found')),
  count       INTEGER NOT NULL DEFAULT 1,
  first_at    INTEGER NOT NULL,
  last_at     INTEGER NOT NULL,
  user_agent  TEXT,                      -- آخر User-Agent، أول 200 حرف
  sample_path TEXT,                      -- آخر مسار طُلب، بلا الإذن (أول 200 حرف)
  UNIQUE (day, ip, reason)
) STRICT;
CREATE INDEX blocked_log_last ON blocked_log (last_at DESC);
