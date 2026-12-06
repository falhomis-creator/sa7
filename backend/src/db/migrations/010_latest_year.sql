-- 010_latest_year: the newest year of a title, and every year it is listed under (decision ق-08, T126).
-- A series that began in 2024 and got a new part in 2026 is a work of 2026 too.
-- Reference: specs/001-sa7-portal/data-model.md, section "010_latest_year".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).
-- Until the next full sync fills them, both say what titles.year says: nothing changes for a subscriber.

-- أحدث سنة للعمل: للمسلسل أعلى سنة بين سنة بدايته وسنوات حلقاته ومجلد سنته؛ ولغيره سنته نفسها
ALTER TABLE titles ADD COLUMN latest_year INTEGER;
UPDATE titles SET latest_year = year;
CREATE INDEX titles_section_latest ON titles (section_id, latest_year DESC);

-- كل سنة يُعرض العمل تحتها في فلتر السنة (صف لكل سنة)
CREATE TABLE title_years (
  title_id INTEGER NOT NULL REFERENCES titles (id) ON DELETE CASCADE,
  year     INTEGER NOT NULL,
  PRIMARY KEY (title_id, year)
) STRICT, WITHOUT ROWID;
CREATE INDEX title_years_year ON title_years (year, title_id);
INSERT INTO title_years (title_id, year) SELECT id, year FROM titles WHERE year IS NOT NULL;
