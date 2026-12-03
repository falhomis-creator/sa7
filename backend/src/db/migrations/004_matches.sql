-- 004_matches: competitions, matches, the Arabic dictionary, competition -> channel rules, provider state (T100).
-- Reference: specs/001-sa7-portal/data-model.md, section "004_matches".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).

CREATE TABLE competitions (
  id            INTEGER PRIMARY KEY,
  provider      TEXT    NOT NULL,        -- football-data | manual | ...
  provider_code TEXT    NOT NULL,        -- CL، PL، PD، SA ...
  name          TEXT    NOT NULL,        -- كما في المصدر
  enabled       INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  sort_order    INTEGER NOT NULL DEFAULT 0,
  UNIQUE (provider, provider_code)
) STRICT;

CREATE TABLE matches (
  id                  INTEGER PRIMARY KEY,
  provider            TEXT    NOT NULL,
  provider_match_id   TEXT    NOT NULL,  -- للمباريات اليدوية: رقم يولده النظام
  competition_id      INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  home                TEXT    NOT NULL,  -- الاسم كما في المصدر؛ يُترجم عبر name_map عند العرض
  away                TEXT    NOT NULL,
  kickoff_at          INTEGER NOT NULL,  -- UTC
  status              TEXT    NOT NULL CHECK (status IN ('scheduled', 'live', 'finished', 'postponed', 'cancelled')),
  home_score          INTEGER,
  away_score          INTEGER,
  channel_override_id INTEGER,           -- تعديل المدير اليدوي (FR-404)؛ 0 = بلا قناة (t6)
  manual              INTEGER NOT NULL DEFAULT 0 CHECK (manual IN (0, 1)),
  hidden              INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  fetched_at          INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at          INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (provider, provider_match_id)
) STRICT;
CREATE INDEX matches_day ON matches (kickoff_at);

CREATE TABLE name_map (
  id       INTEGER PRIMARY KEY,
  kind     TEXT NOT NULL CHECK (kind IN ('team', 'competition')),
  source   TEXT NOT NULL COLLATE NOCASE,   -- Real Madrid CF
  name_ar  TEXT NOT NULL,                  -- ريال مدريد
  UNIQUE (kind, source)
) STRICT;

CREATE TABLE match_rules (
  id             INTEGER PRIMARY KEY,
  competition_id INTEGER NOT NULL REFERENCES competitions(id) ON DELETE CASCADE,
  channel_id     INTEGER NOT NULL,       -- يُتحقق من وجوده في الخلفية (الجدولان في ترحيلين مختلفين)
  priority       INTEGER NOT NULL DEFAULT 0,
  active         INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
) STRICT;
CREATE INDEX match_rules_comp ON match_rules (competition_id, active, priority DESC);

CREATE TABLE provider_state (
  provider       TEXT    PRIMARY KEY,
  last_ok_at     INTEGER,                -- «آخر تحديث» الظاهر للمشترك (FR-402)
  last_error     TEXT,
  last_error_at  INTEGER,
  requests_today INTEGER NOT NULL DEFAULT 0,
  requests_day   TEXT                    -- YYYY-MM-DD الذي يخصه العداد
) STRICT, WITHOUT ROWID;

-- البطولات التي طلبها المالك (FR-406، R10): الأوروبية الأربع من football-data.org، ودوري روشن يدوياً.
-- تُضاف مرة واحدة هنا؛ ما يعطّله المدير أو يحذفه لا يعود.
INSERT INTO competitions (provider, provider_code, name, enabled, sort_order) VALUES
  ('football-data', 'CL', 'UEFA Champions League', 1, 1),
  ('football-data', 'PL', 'Premier League', 1, 2),
  ('football-data', 'PD', 'Primera Division', 1, 3),
  ('football-data', 'SA', 'Serie A', 1, 4),
  ('manual', 'roshn', 'دوري روشن السعودي', 1, 5);
INSERT INTO name_map (kind, source, name_ar) VALUES
  ('competition', 'UEFA Champions League', 'دوري أبطال أوروبا'),
  ('competition', 'Premier League', 'الدوري الإنجليزي الممتاز'),
  ('competition', 'Primera Division', 'الدوري الإسباني'),
  ('competition', 'Serie A', 'الدوري الإيطالي');
