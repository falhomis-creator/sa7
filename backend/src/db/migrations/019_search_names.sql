-- 019_search_names: the names a work is searched by beside its shown name (decision ق-13, T136).
-- A film's or a clip's own folder is found from the folder its first file lies in (titles.file_folder,
-- with how many works of its section lie there); the owner's other names are kept with his other
-- corrections of the work (title_overrides.search_aliases). The search text itself is composed by
-- backend/src/catalog/searchNames.ts at the next sync, and at once when the owner saves the names.
-- Reference: specs/001-sa7-portal/data-model.md, section "019_search_names".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).

-- المجلد الذي فيه أول ملف للفيلم أو المقطع، بلا اسم الملف؛ NULL للمسلسل والصوت ولما لا مسار له
ALTER TABLE titles ADD COLUMN file_folder TEXT;
CREATE INDEX titles_file_folder ON titles (section_id, file_folder) WHERE file_folder IS NOT NULL;
-- أسماء أخرى يبحث بها المشترك عن العمل، يكتبها المالك: اسم في كل سطر، كما كتبه
ALTER TABLE title_overrides ADD COLUMN search_aliases TEXT CHECK (search_aliases IS NULL OR length(search_aliases) BETWEEN 2 AND 1000);
-- من الملفات الموجودة الآن، كي يعرف أول فحص بعد النشر كم عملاً في كل مجلد
UPDATE titles SET file_folder = (
  SELECT substr(f.nas_path, 1, length(f.nas_path) - length(f.file_name) - 1)
    FROM media_files f
   WHERE f.title_id = titles.id AND f.episode_id IS NULL AND f.nas_path IS NOT NULL
     AND length(f.nas_path) > length(f.file_name) + 1
     AND substr(f.nas_path, length(f.nas_path) - length(f.file_name) + 1) = f.file_name
   ORDER BY f.version_index, f.id LIMIT 1)
 WHERE kind IN ('movie', 'video');
