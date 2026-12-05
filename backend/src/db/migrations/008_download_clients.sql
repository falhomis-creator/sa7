-- 008_download_clients: who downloads, how much a day, and a download speed for one subscriber
-- (decision ق-01).
-- Reference: specs/001-sa7-portal/data-model.md, section "008_download_clients".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).
-- Nothing is limited here: no row exists until the owner sets a speed for someone.

-- سرعة تحميل خاصة وضعها المدير: تغلب السياسة الهرمية (006_downloads) لمن تسري عليه
CREATE TABLE download_limits (
  id         INTEGER PRIMARY KEY,
  ip         TEXT    NOT NULL,               -- عنوان صاحب القيد: وقت وضعه، ثم آخر عنوان ظهر منه جهازه
  rate_mbps  REAL    NOT NULL CHECK (rate_mbps BETWEEN 0 AND 100),   -- ميجابايت/ث للمشترك كله؛ 0 بلا حد
  expires_at INTEGER,                        -- NULL: دائم. وإلا منتصف الليل القادم بتوقيت اليمن («اليوم فقط»)
  created_at INTEGER NOT NULL,
  created_by TEXT
) STRICT;
CREATE INDEX download_limits_ip ON download_limits (ip);

-- جهاز طلب رابط تحميل: بمعرّفه العشوائي الذي يرسله المتصفح، أو بعنوانه وحده إن لم يرسل معرّفاً
CREATE TABLE download_clients (
  id         INTEGER PRIMARY KEY,
  device_id  TEXT    UNIQUE,                 -- 22 حرفاً (16 بايت عشوائية)؛ NULL: يُعرف بعنوانه
  last_ip    TEXT    NOT NULL,
  device     TEXT    NOT NULL CHECK (device IN ('android', 'ios', 'desktop', 'other')),
  user_agent TEXT,                           -- آخر User-Agent، أول 200 حرف
  limit_id   INTEGER REFERENCES download_limits (id) ON DELETE SET NULL,
  first_at   INTEGER NOT NULL,
  last_at    INTEGER NOT NULL
) STRICT;
CREATE INDEX download_clients_ip ON download_clients (last_ip, last_at);

-- أي جهاز طلب أي رابط: الإذن الموقّع يحمل العنوان والملف ووقت الانتهاء، وهذه الثلاثة مفتاحه هنا
CREATE TABLE download_links (
  ip         TEXT    NOT NULL,
  file_id    INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  client_id  INTEGER NOT NULL REFERENCES download_clients (id) ON DELETE CASCADE,
  PRIMARY KEY (ip, file_id, expires_at)
) STRICT, WITHOUT ROWID;

-- ما حمّله كل جهاز في كل يوم من كل ملف (من سجل Nginx)
CREATE TABLE download_usage (
  day       TEXT    NOT NULL,                -- YYYY-MM-DD بتوقيت اليمن: يوم انتهاء الطلب
  client_id INTEGER NOT NULL REFERENCES download_clients (id) ON DELETE CASCADE,
  file_id   INTEGER NOT NULL,                -- media_files.id بلا REFERENCES: حذف الملف لا يمحو ما حُمّل منه؛ 0 لم يُعرف
  bytes     INTEGER NOT NULL DEFAULT 0 CHECK (bytes >= 0),
  requests  INTEGER NOT NULL DEFAULT 0 CHECK (requests >= 0),
  PRIMARY KEY (day, client_id, file_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX download_usage_client ON download_usage (client_id);

-- أين وصل عدّ التحميل في access.log: يُكتب مع المجاميع في معاملة واحدة، فلا يُعدّ سطر مرتين
CREATE TABLE download_log_position (
  id      INTEGER PRIMARY KEY CHECK (id = 1),
  file_id TEXT    NOT NULL,                  -- رقم الملف في نظام الملفات: يبقى له بعد تدويره باسم آخر
  offset  INTEGER NOT NULL CHECK (offset >= 0)
) STRICT;
