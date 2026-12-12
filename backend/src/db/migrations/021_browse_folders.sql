-- 021_browse_folders: browsing a section by its folders, for subscribers (decision ق-15, T139).
-- Two switches of each section, set by the owner in "الأقسام والترتيب": browsing by folders (off
-- until he turns it on, ق-15.2) and the folders named as years shown as tiles (shown, ق-15.3).
-- The folders themselves are catalog_folders (020_folders); nothing else is stored.
-- Reference: specs/001-sa7-portal/data-model.md, section "021_browse_folders".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).

-- التصفح بالمجلدات للمشتركين: موقوف حتى يفعّله المالك (ق-15.2)
ALTER TABLE sections ADD COLUMN browse_folders INTEGER NOT NULL DEFAULT 0 CHECK (browse_folders IN (0, 1));
-- مربعات مجلدات السنوات: ظاهرة، ويطويها المالك لكل قسم (ق-15.3، ق-15.10)
ALTER TABLE sections ADD COLUMN show_years INTEGER NOT NULL DEFAULT 1 CHECK (show_years IN (0, 1));
