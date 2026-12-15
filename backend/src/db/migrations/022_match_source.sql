-- 022_match_source: what the source said of a match and when, the owner's locked result, and the
-- counts of the last good fetch (decision ق-16, T140). football-data.org answers at times from an
-- old copy: a finished match came back "TIMED" ten minutes later (2026-12-15).
-- Reference: specs/001-sa7-portal/data-model.md, section "022_match_source".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).

-- المصدر: lastUpdated للنسخة المحفوظة (UTC)؛ نسخة أقدم منها لا تُكتب فوقها (ق-16.8)
ALTER TABLE matches ADD COLUMN source_updated_at INTEGER;
-- منذ متى لم يعد المصدر يعطيها، والرد فيه غيرها (ق-16.6)
ALTER TABLE matches ADD COLUMN missing_since INTEGER;
-- نتيجة المالك: مقفلة عن الجلب (ق-16.4)
ALTER TABLE matches ADD COLUMN result_by_admin INTEGER NOT NULL DEFAULT 0 CHECK (result_by_admin IN (0, 1));
-- والمقفلة: آخر ما قاله المصدر عنها
ALTER TABLE matches ADD COLUMN source_status TEXT CHECK (source_status IN ('scheduled', 'live', 'finished', 'postponed', 'cancelled'));
ALTER TABLE matches ADD COLUMN source_home INTEGER;
ALTER TABLE matches ADD COLUMN source_away INTEGER;
-- 0: قال المصدر شيئاً جديداً بعد نتيجة المالك ولم يطّلع عليه
ALTER TABLE matches ADD COLUMN source_seen INTEGER NOT NULL DEFAULT 1 CHECK (source_seen IN (0, 1));
-- آخر جلب ناجح: ما كُتب، وما أُبقيت نسختنا الأحدث منه، وما لم يُفهم (ق-16.5)
ALTER TABLE provider_state ADD COLUMN last_saved INTEGER;
ALTER TABLE provider_state ADD COLUMN last_kept INTEGER;
ALTER TABLE provider_state ADD COLUMN last_skipped INTEGER;
-- أسباب ما لم يُفهم: مصفوفة نصوص (ق-16.7)
ALTER TABLE provider_state ADD COLUMN last_notes TEXT CHECK (last_notes IS NULL OR json_valid(last_notes));
