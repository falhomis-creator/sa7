-- 016_predict_tiers: the match prediction by lottery and in two kinds (decision ق-11, T131.2).
-- A round gives its cards by lottery or to the earliest (ق-11.85); a match may have a round of each
-- kind at once, the score (the bigger prize) and who wins (ق-11.89); the owner's text for a match
-- (ق-11.93), the same on both its rounds.
-- Reference: specs/001-sa7-portal/data-model.md, section "016_predict_tiers".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).
-- The rounds opened before it keep "the earliest first", as they were announced.

-- طريقة التوزيع: القرعة أو الأسبقية؛ ما فُتح قبل هذا الترحيل بالأسبقية كما أُعلن
ALTER TABLE prediction_rounds ADD COLUMN draw TEXT NOT NULL DEFAULT 'first' CHECK (draw IN ('lottery', 'first'));
-- نص المالك لهذه المباراة، نفسه في جولتيها؛ NULL: بلا نص
ALTER TABLE prediction_rounds ADD COLUMN note TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 300);
-- جولة لكل نوع في المباراة، إلا ما أُلغي
DROP INDEX prediction_rounds_match;
CREATE UNIQUE INDEX prediction_rounds_match ON prediction_rounds (provider, provider_match_id, kind) WHERE status <> 'cancelled';
