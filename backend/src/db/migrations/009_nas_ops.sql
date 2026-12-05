-- 009_nas_ops: "ربط ومزامنة" and "مزامنة مكتبة" from the admin panel, with what each one proved
-- (decision ق-05).
-- Reference: specs/001-sa7-portal/data-model.md, section "009_nas_ops".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).
-- Nothing here is ever written to the NAS: a link is a change in Jellyfin's list of folders.

-- عملية من اللوحة: ربط مجلد بمكتبة ثم فحصها ومزامنتها، أو فحص مكتبة (أو الكل) ومزامنتها
CREATE TABLE nas_ops (
  id          INTEGER PRIMARY KEY,
  kind        TEXT    NOT NULL CHECK (kind IN ('link', 'sync')),
  folder_id   INTEGER REFERENCES nas_folders (id) ON DELETE SET NULL,   -- للربط
  path        TEXT,                          -- للربط: المجلد كما هو على الـ NAS
  library     TEXT,                          -- اسم مكتبة Jellyfin؛ NULL: كل المكتبات (مزامنة)
  section_id  INTEGER REFERENCES sections (id) ON DELETE SET NULL,
  status      TEXT    NOT NULL CHECK (status IN ('running', 'ok', 'partial', 'failed', 'interrupted')),
  step        TEXT    NOT NULL CHECK (step IN ('add', 'scan', 'scan_all', 'verify', 'done')),
  message     TEXT,                          -- بالعربية، لمن يجلس أمام اللوحة
  result      TEXT    CHECK (result IS NULL OR json_valid(result)),     -- الإثبات: ما أُضيف، وما قُرئ، وما ظهر
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  started_by  TEXT
) STRICT;
CREATE INDEX nas_ops_time ON nas_ops (started_at DESC);
