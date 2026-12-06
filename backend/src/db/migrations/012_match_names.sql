-- 012_match_names: the long name of each team beside the short one (decision ق-10, T128).
-- football-data.org gives both ("Man City" and "Manchester City FC"). The card and the owner's
-- dictionary go by the short one, as before; the long one is a second chance for the built-in
-- dictionary (backend/src/matches/dictionary.ts) to know the team.
-- Reference: specs/001-sa7-portal/data-model.md, section "012_match_names".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).
-- Empty until the next fetch writes them (within 15 minutes); a manual match has none.

-- الاسم الطويل كما في المصدر، حين يختلف عن القصير
ALTER TABLE matches ADD COLUMN home_full TEXT;
ALTER TABLE matches ADD COLUMN away_full TEXT;
