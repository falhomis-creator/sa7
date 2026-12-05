-- 007_nas_watch: folders on the NAS that hold media and belong to no Jellyfin library (decision ق-02).
-- Reference: specs/001-sa7-portal/data-model.md, section "007_nas_watch".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).
-- Nothing here is ever written to the NAS: the look only lists folder names.

-- أعلى مجلد غير مربوط بأي مكتبة وفيه وسائط (ما تحته يتبعه ولا يُسجَّل وحده)
CREATE TABLE nas_folders (
  id              INTEGER PRIMARY KEY,
  path_key        TEXT    NOT NULL UNIQUE,   -- "sa7-04/مسلسلات/المسلسلات الهندية/2027": بلا اسم الخادم، أحرف صغيرة، NFC
  path            TEXT    NOT NULL,          -- كما هو على الـ NAS: \\192.168.50.233\sa7-04\مسلسلات\المسلسلات الهندية\2027
  name            TEXT    NOT NULL,
  share           TEXT    NOT NULL,          -- المشاركة بأحرف صغيرة
  status          TEXT    NOT NULL CHECK (status IN ('new', 'known', 'ignored')),
  origin          TEXT    NOT NULL CHECK (origin IN ('scan', 'baseline', 'rule')),   -- كيف أخذ حالته الأولى
  media_files     INTEGER NOT NULL DEFAULT 0 CHECK (media_files >= 0),
  counted_all     INTEGER NOT NULL DEFAULT 1 CHECK (counted_all IN (0, 1)),          -- 0: العدّ توقف عند سقفه («أكثر من»)
  sibling_library TEXT,                      -- مكتبة Jellyfin التي تتبعها مجلدات بجانبه، إن وُجدت
  first_seen_at   INTEGER NOT NULL,
  last_seen_at    INTEGER NOT NULL,
  gone_at         INTEGER,                   -- لم يعد غير مربوط: رُبط بمكتبة أو نُقل أو حُذف
  decided_at      INTEGER,                   -- آخر «تجاهل» أو «إلغاء التجاهل» من المدير
  decided_by      TEXT
) STRICT;
CREATE INDEX nas_folders_open ON nas_folders (status) WHERE gone_at IS NULL;

-- المشاركات التي قُرئت كاملة مرة: ما وُجد فيها حتى تلك القراءة «معروف مسبقاً»
CREATE TABLE nas_shares (
  share       TEXT    PRIMARY KEY,           -- بأحرف صغيرة
  baseline_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

-- الفحوص، آخر 200
CREATE TABLE nas_scans (
  id           INTEGER PRIMARY KEY,
  source       TEXT    NOT NULL CHECK (source IN ('nightly', 'admin')),
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  status       TEXT    NOT NULL CHECK (status IN ('running', 'ok', 'partial', 'failed', 'interrupted')),
  folders_read INTEGER NOT NULL DEFAULT 0,
  found_new    INTEGER NOT NULL DEFAULT 0,
  message      TEXT
) STRICT;
