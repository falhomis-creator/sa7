-- 015_download_hours: what each client downloaded from each address in each hour (decision ق-11, T130.1).
-- The hidden treasure leaves out whoever downloaded more than the owner's limit in any 24 hours in a
-- row (decisions ق-11.66 to ق-11.68, ق-11.75): download_usage (008) counts by day, a moving window
-- needs the hour. Written by downloads/usage.ts from the same lines of nginx's log, in the same
-- transaction as download_usage and the place the read stopped at; read by cards/downloaders.ts.
-- Reference: specs/001-sa7-portal/data-model.md, section "015_download_hours".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).
-- Empty after it is applied: the hours start with the first download that ends after it.

-- ما حمّله كل جهاز من كل عنوان في كل ساعة (من سجل Nginx، ساعة انتهاء الطلب)
CREATE TABLE download_hours (
  hour      INTEGER NOT NULL CHECK (hour >= 0),   -- الثواني منذ 1970 ÷ 3600، بلا كسر
  client_id INTEGER NOT NULL REFERENCES download_clients (id) ON DELETE CASCADE,
  ip        TEXT    NOT NULL,                      -- عنوان الطلب كما رآه Nginx
  bytes     INTEGER NOT NULL DEFAULT 0 CHECK (bytes >= 0),
  PRIMARY KEY (hour, client_id, ip)
) STRICT, WITHOUT ROWID;
CREATE INDEX download_hours_client ON download_hours (client_id, hour);
CREATE INDEX download_hours_ip ON download_hours (ip, hour);
