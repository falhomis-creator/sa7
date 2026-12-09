-- 017_cards_per_winner: a match prediction's winner may take more than one card (decision ق-11, T132).
-- Each prize of a match gives every winner the same number of cards, together (ق-11.100): the
-- pool holds winners × per_winner cards, and pasted cards are that many. The cards of one winner
-- are written in the winners' log as one row each; the first is the prediction's (predictions.win_id)
-- and the others name it (ق-11.103).
-- Reference: specs/001-sa7-portal/data-model.md, section "017_cards_per_winner".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).
-- The rounds opened before it keep one card a winner, as they were announced.

-- عدد الكروت لكل فائز في هذه الجائزة؛ ما فُتح قبل هذا الترحيل كرت واحد كما أُعلن
ALTER TABLE prediction_rounds ADD COLUMN per_winner INTEGER NOT NULL DEFAULT 1 CHECK (per_winner BETWEEN 1 AND 10);
-- كروت الفائز الواحد بعد أولها: كل منها يسمّي الأول؛ NULL: أول كروته، أو كرت بطريقة أخرى
ALTER TABLE card_wins ADD COLUMN lead_id INTEGER REFERENCES card_wins (id) CHECK (lead_id IS NULL OR method = 'prediction');
CREATE INDEX card_wins_lead ON card_wins (lead_id) WHERE lead_id IS NOT NULL;
