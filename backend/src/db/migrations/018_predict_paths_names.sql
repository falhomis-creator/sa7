-- 018_predict_paths_names: one path a person a match, the predictor's name, the winners' names on
-- the home page for a time (decision ق-11, T134).
-- A person predicts the exact score OR who wins, never both (ق-11.106): one row in one of the
-- match's rounds. The predictions made before, while a score also entered who wins (T131, ق-11.90),
-- keep their score: their row in who wins goes, in the matches not settled (ق-11.107). The name
-- the person gives (ق-11.108), the owner's correction of it and its hiding (ق-11.109); and until
-- when the score's winners are named on the home page (ق-11.110).
-- Reference: specs/001-sa7-portal/data-model.md, section "018_predict_paths_names".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).

-- الاسم الذي كتبه المتوقّع (من 2 إلى 40 حرفاً بعد تنظيف الفراغات)؛ NULL: توقع قبل هذا الترحيل
ALTER TABLE predictions ADD COLUMN predictor_name TEXT CHECK (predictor_name IS NULL OR length(predictor_name) BETWEEN 2 AND 40);
-- تصحيح المالك للاسم؛ يظهر بدل ما كتبه المتوقّع
ALTER TABLE predictions ADD COLUMN shown_name TEXT CHECK (shown_name IS NULL OR length(shown_name) BETWEEN 2 AND 40);
-- 1: أخفاه المالك من العرض العام
ALTER TABLE predictions ADD COLUMN name_hidden INTEGER NOT NULL DEFAULT 0 CHECK (name_hidden IN (0, 1));
-- حتى متى تظهر أسماء الفائزين بالنتيجة بالضبط في الرئيسية؛ لجولة النتيجة وحدها، بعد اعتمادها
ALTER TABLE prediction_rounds ADD COLUMN winners_visible_until INTEGER CHECK (winners_visible_until IS NULL OR kind = 'score');
-- مسار واحد: من توقّع النتيجة في مباراة لم تُعتمد يخرج من «الفائز أو التعادل» فيها
DELETE FROM predictions
 WHERE win_id IS NULL
   AND round_id IN (SELECT id FROM prediction_rounds WHERE kind = 'outcome' AND status = 'open')
   AND EXISTS (
     SELECT 1 FROM predictions s
       JOIN prediction_rounds sr ON sr.id = s.round_id
       JOIN prediction_rounds o ON o.id = predictions.round_id
      WHERE sr.kind = 'score' AND sr.status = 'open'
        AND sr.provider = o.provider AND sr.provider_match_id = o.provider_match_id
        AND ((s.device_id IS NOT NULL AND s.device_id = predictions.device_id)
          OR (s.device_id IS NULL AND predictions.device_id IS NULL AND s.ip = predictions.ip)));
