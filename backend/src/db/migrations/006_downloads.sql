-- 006_downloads: the owner's permission to download a video at three levels (tab, section, title,
-- and an episode as an exception), and the columns of the download speed policy (T109; used by T110).
-- Reference: specs/001-sa7-portal/data-model.md, section "006_downloads".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).
-- Nothing is switched on here: every level starts "off" or "inherit".

-- القسم الرئيسي (التبويب): التحميل مفعّل أو موقوف لكل ما تحته
ALTER TABLE tabs ADD COLUMN download INTEGER NOT NULL DEFAULT 0 CHECK (download IN (0, 1));

-- القسم الفرعي: يتبع القسم الرئيسي / مفعّل / مخفي
ALTER TABLE sections ADD COLUMN download TEXT NOT NULL DEFAULT 'inherit'
  CHECK (download IN ('inherit', 'on', 'off'));

-- الفيديو (الفيلم أو المقطع أو الصوت، أو المسلسل كله): يتبع الفرع / مفعّل / مخفي
ALTER TABLE title_overrides ADD COLUMN download TEXT NOT NULL DEFAULT 'inherit'
  CHECK (download IN ('inherit', 'on', 'off'));

-- حلقة بعينها: صف فقط حين تخالف مسلسلها في الإذن أو في السرعة (لا صف = تتبع المسلسل فيهما)
CREATE TABLE episode_overrides (
  episode_jf_id       TEXT    PRIMARY KEY,
  download            TEXT    NOT NULL DEFAULT 'inherit' CHECK (download IN ('inherit', 'on', 'off')),
  download_rate_mode  TEXT    NOT NULL DEFAULT 'inherit' CHECK (download_rate_mode IN ('inherit', 'fixed', 'ratio')),
  download_rate_value REAL,
  updated_at          INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK (
    (download_rate_mode = 'inherit' AND download_rate_value IS NULL) OR
    (download_rate_mode = 'fixed' AND download_rate_value IS NOT NULL AND download_rate_value BETWEEN 0 AND 100) OR
    (download_rate_mode = 'ratio' AND download_rate_value IS NOT NULL AND download_rate_value BETWEEN 5 AND 200)),
  CHECK (download <> 'inherit' OR download_rate_mode <> 'inherit')
) STRICT, WITHOUT ROWID;

-- سياسة سرعة التحميل على المستويات نفسها: يتبع الأعلى / سرعة ثابتة (ميجابايت/ث، 0 بلا حد) / نسبة من مدة الفيديو (%)
ALTER TABLE tabs ADD COLUMN download_rate_mode TEXT NOT NULL DEFAULT 'inherit'
  CHECK (download_rate_mode IN ('inherit', 'fixed', 'ratio'));
ALTER TABLE tabs ADD COLUMN download_rate_value REAL CHECK (
  (download_rate_mode = 'inherit' AND download_rate_value IS NULL) OR
  (download_rate_mode = 'fixed' AND download_rate_value IS NOT NULL AND download_rate_value BETWEEN 0 AND 100) OR
  (download_rate_mode = 'ratio' AND download_rate_value IS NOT NULL AND download_rate_value BETWEEN 5 AND 200));
ALTER TABLE sections ADD COLUMN download_rate_mode TEXT NOT NULL DEFAULT 'inherit'
  CHECK (download_rate_mode IN ('inherit', 'fixed', 'ratio'));
ALTER TABLE sections ADD COLUMN download_rate_value REAL CHECK (
  (download_rate_mode = 'inherit' AND download_rate_value IS NULL) OR
  (download_rate_mode = 'fixed' AND download_rate_value IS NOT NULL AND download_rate_value BETWEEN 0 AND 100) OR
  (download_rate_mode = 'ratio' AND download_rate_value IS NOT NULL AND download_rate_value BETWEEN 5 AND 200));
ALTER TABLE title_overrides ADD COLUMN download_rate_mode TEXT NOT NULL DEFAULT 'inherit'
  CHECK (download_rate_mode IN ('inherit', 'fixed', 'ratio'));
ALTER TABLE title_overrides ADD COLUMN download_rate_value REAL CHECK (
  (download_rate_mode = 'inherit' AND download_rate_value IS NULL) OR
  (download_rate_mode = 'fixed' AND download_rate_value IS NOT NULL AND download_rate_value BETWEEN 0 AND 100) OR
  (download_rate_mode = 'ratio' AND download_rate_value IS NOT NULL AND download_rate_value BETWEEN 5 AND 200));
