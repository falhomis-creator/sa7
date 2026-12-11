-- 020_folders: the folders of the catalogue and the picture of the NAS's folders (decision ق-14, T137).
-- catalog_folders is built by the sync from the paths it already has (catalog/folders.ts): every
-- folder between a library's own folder and each work, with what lies under it; each work points at
-- the folder it is shown in. nas_tree is read at night (names only) from the NAS's shares
-- (nas/tree.ts): what each folder holds there, and the library it lies in. Nothing here is written
-- to the NAS or to Jellyfin.
-- Reference: specs/001-sa7-portal/data-model.md, section "020_folders".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).

CREATE TABLE catalog_folders (
  id           INTEGER PRIMARY KEY,
  section_id   INTEGER NOT NULL REFERENCES sections (id) ON DELETE CASCADE,
  parent_id    INTEGER REFERENCES catalog_folders (id) ON DELETE CASCADE,   -- NULL: مجلد مكتبة (جذر)
  path_key     TEXT    NOT NULL,              -- "sa7-05/sa7/sa7/المسرحيات": بلا الخادم، حروف صغيرة، NFC
  path         TEXT    NOT NULL,              -- كما هو على الـ NAS؛ للإدارة وحدها، لا يُرسل لمشترك (د2)
  name         TEXT    NOT NULL,              -- اسم المجلد كما هو
  display_name TEXT    NOT NULL,              -- الاسم المنظف للمشتركين (ق-14.8)
  depth        INTEGER NOT NULL CHECK (depth >= 0),
  pass_through INTEGER NOT NULL DEFAULT 0 CHECK (pass_through IN (0, 1)),   -- مجلد واحد تحته ولا عمل فيه (ق-14.6)
  lo           INTEGER NOT NULL,              -- ترتيب المجلد في قسمه؛ ما تحته بين lo وhi
  hi           INTEGER NOT NULL,
  titles_here  INTEGER NOT NULL DEFAULT 0 CHECK (titles_here >= 0),
  titles_total INTEGER NOT NULL DEFAULT 0 CHECK (titles_total >= 0),
  files_total  INTEGER NOT NULL DEFAULT 0 CHECK (files_total >= 0),
  built_at     INTEGER NOT NULL,
  UNIQUE (section_id, path_key),
  CHECK (lo <= hi),
  CHECK ((parent_id IS NULL) = (depth = 0))
) STRICT;
CREATE INDEX catalog_folders_parent ON catalog_folders (parent_id);
CREATE INDEX catalog_folders_range ON catalog_folders (section_id, lo, hi);
CREATE INDEX catalog_folders_key ON catalog_folders (path_key);

-- المجلد الذي يظهر فيه العمل؛ NULL: لا مسار له على الـ NAS، أو لم تُبنَ المجلدات بعد
ALTER TABLE titles ADD COLUMN catalog_folder_id INTEGER REFERENCES catalog_folders (id) ON DELETE SET NULL;
CREATE INDEX titles_catalog_folder ON titles (catalog_folder_id) WHERE catalog_folder_id IS NOT NULL;

CREATE TABLE nas_tree (
  id            INTEGER PRIMARY KEY,
  path_key      TEXT    NOT NULL UNIQUE,      -- "sa7-05/sa7/sa7/المسرحيات"؛ المشاركة وحدها جذر
  parent_id     INTEGER REFERENCES nas_tree (id) ON DELETE CASCADE,
  share         TEXT    NOT NULL,             -- بحروف صغيرة
  name          TEXT    NOT NULL,
  path          TEXT    NOT NULL,             -- \\192.168.50.233\sa7-05\SA7\sa7\المسرحيات
  depth         INTEGER NOT NULL CHECK (depth >= 0),
  status        TEXT    NOT NULL CHECK (status IN ('listed', 'pending', 'ignored', 'unread')),
  media_here    INTEGER NOT NULL DEFAULT 0 CHECK (media_here >= 0),    -- ملفات فيديو أو صوت يقرؤها Jellyfin، فيه مباشرة
  audio_here    INTEGER NOT NULL DEFAULT 0 CHECK (audio_here >= 0),    -- منها صوت فقط
  other_here    INTEGER NOT NULL DEFAULT 0 CHECK (other_here >= 0),    -- فيديو أو صوت لا يقرؤه Jellyfin، أو تحميل لم يكتمل
  dirs_here     INTEGER NOT NULL DEFAULT 0 CHECK (dirs_here >= 0),
  media_total   INTEGER NOT NULL DEFAULT 0 CHECK (media_total >= 0),   -- هو وكل ما تحته
  libraries     TEXT    CHECK (libraries IS NULL OR json_valid(libraries)),   -- أسماء مكتبات Jellyfin التي يقع تحت مسارها
  is_location   INTEGER NOT NULL DEFAULT 0 CHECK (is_location IN (0, 1)),   -- هو نفسه مسار مكتبة
  search_name   TEXT    NOT NULL,             -- الاسم مطبَّعاً للبحث في الشجرة
  first_seen_at INTEGER NOT NULL,
  listed_at     INTEGER,                      -- آخر قراءة لأسمائه؛ NULL: لم يُقرأ قط
  gone_at       INTEGER,                      -- قُرئ أبوه ولم يكن فيه
  CHECK ((parent_id IS NULL) = (depth = 0))
) STRICT;
CREATE INDEX nas_tree_parent ON nas_tree (parent_id);
CREATE INDEX nas_tree_gone ON nas_tree (gone_at) WHERE gone_at IS NOT NULL;

CREATE TABLE nas_tree_shares (
  share        TEXT    PRIMARY KEY,           -- بحروف صغيرة
  completed_at INTEGER                        -- آخر قراءة كاملة لها؛ الأقدم يُقرأ أولاً (ق-14.10)
) STRICT, WITHOUT ROWID;

CREATE TABLE nas_tree_runs (
  id           INTEGER PRIMARY KEY,
  source       TEXT    NOT NULL CHECK (source IN ('nightly', 'admin', 'folder')),
  folder_key   TEXT,                          -- لقراءة مجلد واحد وما تحته
  status       TEXT    NOT NULL CHECK (status IN ('running', 'ok', 'partial', 'failed', 'interrupted')),
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  folders_read INTEGER NOT NULL DEFAULT 0,
  unreadable   INTEGER NOT NULL DEFAULT 0,
  shares_done  TEXT    CHECK (shares_done IS NULL OR json_valid(shares_done)),
  message      TEXT,
  CHECK ((source = 'folder') = (folder_key IS NOT NULL))
) STRICT;
