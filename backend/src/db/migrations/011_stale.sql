-- 011_stale: "المحتوى الراكد وتوفير المساحة" in /admin (decision ق-09, T127): what each title takes
-- on the NAS, how often it was watched for as long as the portal has counted, and what tells two
-- copies of one work apart.
-- Reference: specs/001-sa7-portal/data-model.md, section "011_stale".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).
-- Nothing here is ever written to the NAS: sizes are read, paths are shown to be copied.

-- مجلد المسلسل كما يعطيه Jellyfin، ورقم العمل على TMDB (للفيلم والمسلسل)
ALTER TABLE titles ADD COLUMN folder TEXT;
ALTER TABLE titles ADD COLUMN tmdb_id TEXT;
CREATE INDEX titles_tmdb ON titles (kind, tmdb_id) WHERE tmdb_id IS NOT NULL;

-- عدد مشاهدات كل عمل وآخرها، بلا عنوان ولا جهاز، ولا يُحذف مع سجل الثلاثين يوماً
CREATE TABLE title_views (
  title_jf_id TEXT    PRIMARY KEY,
  views       INTEGER NOT NULL CHECK (views > 0),
  first_at    INTEGER NOT NULL,
  last_at     INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
INSERT INTO title_views (title_jf_id, views, first_at, last_at)
  SELECT title_jf_id, count(*), min(started_at), max(started_at) FROM view_events GROUP BY title_jf_id;

-- ما يأخذه كل عمل على الـ NAS: مجلده (المسلسل) أو ملفاته (الفيلم والمقطع)
CREATE TABLE title_sizes (
  title_id    INTEGER PRIMARY KEY REFERENCES titles (id) ON DELETE CASCADE,
  unit        TEXT    NOT NULL CHECK (unit IN ('folder', 'files')),
  path        TEXT    NOT NULL,              -- المجلد، أو الملف، أو المجلد الذي يجمع ملفاته
  share       TEXT    NOT NULL,              -- المشاركة بحروف صغيرة ("sa7-05")
  bytes       INTEGER NOT NULL CHECK (bytes >= 0),
  files       INTEGER NOT NULL CHECK (files >= 0),
  state       TEXT    NOT NULL CHECK (state IN ('estimated', 'measured', 'partial', 'missing')),
  measured_at INTEGER,                       -- NULL ما دام الحجم تقديراً من الفهرس
  CHECK ((state = 'estimated') = (measured_at IS NULL))
) STRICT;
CREATE INDEX title_sizes_bytes ON title_sizes (bytes DESC);
CREATE INDEX title_sizes_share ON title_sizes (share, bytes DESC);

-- كل قياس للأحجام: الليلي، أو «تحديث الأحجام» من اللوحة
CREATE TABLE size_runs (
  id           INTEGER PRIMARY KEY,
  source       TEXT    NOT NULL CHECK (source IN ('nightly', 'admin')),
  status       TEXT    NOT NULL CHECK (status IN ('running', 'ok', 'partial', 'failed', 'interrupted')),
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  titles_total INTEGER NOT NULL DEFAULT 0,
  titles_done  INTEGER NOT NULL DEFAULT 0,
  bytes        INTEGER NOT NULL DEFAULT 0,
  message      TEXT
) STRICT;
