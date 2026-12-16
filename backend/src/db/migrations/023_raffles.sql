-- 023_raffles: "القرعة", the fourth way of giving the free cards (decision ق-11, T141.1).
-- The owner opens a raffle, once or every day at the same hours; subscribers enter with a name
-- while it is open; at its close the winners are drawn among them, at once or by the owner's
-- button. Its cards come from a pool (held from the opening) or are its own (pasted, once only).
-- Three tables are new (raffles, raffle_rounds, raffle_entries). Three are built again, because
-- SQLite cannot change a CHECK in place and theirs knew three ways only and tied a held card to a
-- match: card_batches, cards and card_wins each get raffle_round_id, and card_wins the way 'raffle'.
-- Every row is copied as it is, with its id; the runner checks the foreign keys before it commits.
-- Reference: specs/001-sa7-portal/data-model.md, section "023_raffles".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).
-- Nothing is opened by this migration, and cards.raffle.enabled is off until the owner turns it on.

-- القرعة كما أعدّها المالك: لمرة واحدة، أو يومية تتكرر بتوقيتها
CREATE TABLE raffles (
  id          INTEGER PRIMARY KEY,
  title       TEXT    NOT NULL CHECK (length(title) BETWEEN 1 AND 60),
  note        TEXT    CHECK (note IS NULL OR length(note) BETWEEN 1 AND 300),   -- نص الإعلان كما يراه المشترك
  repeat      TEXT    NOT NULL CHECK (repeat IN ('once', 'daily')),
  open_time   TEXT    CHECK (open_time IS NULL OR open_time GLOB '[0-2][0-9]:[0-5][0-9]'),     -- اليومية: بدء التسجيل بساعة اليمن
  close_time  TEXT    CHECK (close_time IS NULL OR close_time GLOB '[0-2][0-9]:[0-5][0-9]'),   -- اليومية: إغلاقه؛ قبل وقت البدء = في اليوم التالي
  draw        TEXT    NOT NULL CHECK (draw IN ('auto', 'manual')),             -- السحب عند الإغلاق، أو بزر المالك
  winners     INTEGER NOT NULL CHECK (winners BETWEEN 1 AND 10000),
  per_winner  INTEGER NOT NULL DEFAULT 1 CHECK (per_winner BETWEEN 1 AND 10),
  pool_id     INTEGER REFERENCES card_pools (id),                              -- NULL: كروت خاصة بهذه القرعة
  hotspot     INTEGER NOT NULL DEFAULT 1 CHECK (hotspot IN (0, 1)),            -- تُعرض في نافذة الهوتسبوت
  status      TEXT    NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'stopped', 'done')),
  skipped_day TEXT,                                                            -- آخر يوم (اليمن) لم تُفتح فيه جولتها
  skip_reason TEXT    CHECK (skip_reason IN ('stock', 'cap', 'pool', 'waiting')),
  created_at  INTEGER NOT NULL,
  created_by  TEXT,
  CHECK ((repeat = 'daily') = (open_time IS NOT NULL)),
  CHECK ((open_time IS NULL) = (close_time IS NULL)),
  CHECK (open_time IS NULL OR open_time <> close_time),
  CHECK (repeat = 'once' OR pool_id IS NOT NULL),                              -- اليومية من فئة دائماً
  CHECK (repeat = 'daily' OR status <> 'stopped'),
  CHECK ((skipped_day IS NULL) = (skip_reason IS NULL))
) STRICT;

-- جولة القرعة: الوحيدة لقرعة المرة الواحدة، وجولة لكل يوم في اليومية
CREATE TABLE raffle_rounds (
  id                    INTEGER PRIMARY KEY,
  raffle_id             INTEGER NOT NULL REFERENCES raffles (id),
  day                   TEXT    NOT NULL,                                      -- يوم اليمن الذي يبدأ فيه التسجيل
  open_at               INTEGER NOT NULL,
  close_at              INTEGER NOT NULL,                                      -- يوم اليمن لهذا الموعد هو الذي تُخصم جائزتها من سقفه
  winners               INTEGER NOT NULL CHECK (winners BETWEEN 1 AND 10000),  -- كما أُعلنت لهذه الجولة
  per_winner            INTEGER NOT NULL CHECK (per_winner BETWEEN 1 AND 10),
  pool_id               INTEGER REFERENCES card_pools (id),                    -- الفئة التي حُجزت منها؛ NULL: كروت خاصة
  status                TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'drawn', 'cancelled')),
  closed_at             INTEGER,                                               -- متى سُحبت أو أُلغيت
  closed_by             TEXT,                                                  -- المدير؛ NULL: سُحبت تلقائياً
  entrants              INTEGER,                                               -- عند السحب: كم سجّل
  eligible              INTEGER,                                               -- وكم دخل القرعة منهم
  winners_visible_until INTEGER,                                               -- حتى متى تظهر أسماء فائزيها في الرئيسية
  created_at            INTEGER NOT NULL,
  UNIQUE (raffle_id, day),
  CHECK (close_at > open_at),
  CHECK ((status = 'open') = (closed_at IS NULL)),
  CHECK ((status = 'drawn') = (entrants IS NOT NULL)),
  CHECK ((entrants IS NULL) = (eligible IS NULL))
) STRICT;
CREATE INDEX raffle_rounds_open ON raffle_rounds (status, close_at);

-- الجداول الثلاثة تُبنى من جديد بصفوفها كما هي؛ الروابط تُفحص عند إغلاق المعاملة لا عند كل سطر
PRAGMA defer_foreign_keys = ON;
CREATE TABLE card_batches_022 AS SELECT * FROM card_batches;
CREATE TABLE cards_022 AS SELECT * FROM cards;
CREATE TABLE card_wins_022 AS SELECT * FROM card_wins;
DROP TABLE card_wins;
DROP TABLE cards;
DROP TABLE card_batches;

-- كل رفع: ملف إلى فئة، أو كروت أُلصقت لمباراة بعينها، أو لقرعة بعينها
CREATE TABLE card_batches (
  id              INTEGER PRIMARY KEY,
  pool_id         INTEGER REFERENCES card_pools (id),   -- NULL: كروت خاصة بمباراة أو بقرعة
  round_id        INTEGER,                              -- جولة التوقع صاحبة الكروت الخاصة
  label           TEXT,                                 -- وصف الدفعة كما كتبه المدير
  file_name       TEXT,
  lines           INTEGER NOT NULL CHECK (lines >= 0),        -- الأسطر غير الفارغة في الملف
  added           INTEGER NOT NULL CHECK (added > 0),
  duplicates      INTEGER NOT NULL CHECK (duplicates >= 0),   -- مكرر في الملف نفسه، أو رُفع من قبل
  invalid         INTEGER NOT NULL CHECK (invalid >= 0),
  created_at      INTEGER NOT NULL,
  created_by      TEXT,
  raffle_round_id INTEGER REFERENCES raffle_rounds (id),      -- جولة القرعة صاحبة الكروت الخاصة
  CHECK ((pool_id IS NOT NULL) + (round_id IS NOT NULL) + (raffle_round_id IS NOT NULL) = 1)
) STRICT;
INSERT INTO card_batches (id, pool_id, round_id, label, file_name, lines, added, duplicates, invalid, created_at, created_by)
  SELECT id, pool_id, round_id, label, file_name, lines, added, duplicates, invalid, created_at, created_by FROM card_batches_022 ORDER BY id;
CREATE INDEX card_batches_pool ON card_batches (pool_id, id);

-- الكروت: الرقم لا يدخل القاعدة مرتين، في أي فئة ولا لأي مباراة أو قرعة، مصروفاً كان أو متاحاً
CREATE TABLE cards (
  id              INTEGER PRIMARY KEY,
  code            TEXT    NOT NULL UNIQUE,
  pool_id         INTEGER REFERENCES card_pools (id),     -- NULL: كرت خاص بمباراة أو بقرعة
  round_id        INTEGER,                                -- المباراة صاحبة الكرت الخاص، أو التي حُجز لها من فئته
  batch_id        INTEGER NOT NULL REFERENCES card_batches (id),
  status          TEXT    NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'reserved', 'won')),
  raffle_round_id INTEGER REFERENCES raffle_rounds (id),  -- جولة القرعة صاحبة الكرت الخاص، أو التي حُجز لها من فئته
  CHECK (pool_id IS NOT NULL OR round_id IS NOT NULL OR raffle_round_id IS NOT NULL),
  CHECK (round_id IS NULL OR raffle_round_id IS NULL),
  CHECK (status <> 'reserved' OR (pool_id IS NOT NULL AND (round_id IS NOT NULL OR raffle_round_id IS NOT NULL))),
  CHECK (status <> 'available' OR pool_id IS NULL OR (round_id IS NULL AND raffle_round_id IS NULL))
) STRICT;
INSERT INTO cards (id, code, pool_id, round_id, batch_id, status)
  SELECT id, code, pool_id, round_id, batch_id, status FROM cards_022 ORDER BY id;
CREATE INDEX cards_pool ON cards (pool_id, status, id);
CREATE INDEX cards_batch ON cards (batch_id, status);
CREATE INDEX cards_round ON cards (round_id) WHERE round_id IS NOT NULL;
CREATE INDEX cards_raffle ON cards (raffle_round_id, status, id) WHERE raffle_round_id IS NOT NULL;

-- سجل الفائزين: كرت لفائز واحد
CREATE TABLE card_wins (
  id              INTEGER PRIMARY KEY,
  card_id         INTEGER NOT NULL UNIQUE REFERENCES cards (id),
  method          TEXT    NOT NULL CHECK (method IN ('lucky', 'treasure', 'prediction', 'raffle')),
  round_id        INTEGER,
  ip              TEXT    NOT NULL,
  device_id       TEXT,                                  -- المعرّف العشوائي للمتصفح (22 حرفاً)؛ NULL: يُعرف بعنوانه
  device          TEXT    NOT NULL CHECK (device IN ('android', 'ios', 'desktop', 'other')),
  day             TEXT    NOT NULL,                      -- يوم اليمن YYYY-MM-DD: للسقف اليومي و«المصروف اليوم»
  won_at          INTEGER NOT NULL,
  seen_at         INTEGER,                               -- متى رأى الفائز كرته (فائز التوقع والقرعة يراه عند دخوله)
  lead_id         INTEGER REFERENCES card_wins (id),     -- كروت الفائز الواحد بعد أولها: كل منها يسمّي الأول
  raffle_round_id INTEGER REFERENCES raffle_rounds (id),
  CHECK ((method = 'prediction') = (round_id IS NOT NULL)),
  CHECK ((method = 'raffle') = (raffle_round_id IS NOT NULL)),
  CHECK (lead_id IS NULL OR method IN ('prediction', 'raffle'))
) STRICT;
INSERT INTO card_wins (id, card_id, method, round_id, ip, device_id, device, day, won_at, seen_at, lead_id)
  SELECT id, card_id, method, round_id, ip, device_id, device, day, won_at, seen_at, lead_id FROM card_wins_022 ORDER BY id;
CREATE INDEX card_wins_day ON card_wins (day, method);
CREATE INDEX card_wins_at ON card_wins (won_at);
CREATE INDEX card_wins_ip ON card_wins (ip, won_at);
CREATE INDEX card_wins_device ON card_wins (device_id, won_at) WHERE device_id IS NOT NULL;
CREATE INDEX card_wins_lead ON card_wins (lead_id) WHERE lead_id IS NOT NULL;
CREATE INDEX card_wins_raffle ON card_wins (raffle_round_id) WHERE raffle_round_id IS NOT NULL;

DROP TABLE card_wins_022;
DROP TABLE cards_022;
DROP TABLE card_batches_022;

-- المسجّلون في الجولة: واحد للشخص
CREATE TABLE raffle_entries (
  id          INTEGER PRIMARY KEY,
  round_id    INTEGER NOT NULL REFERENCES raffle_rounds (id) ON DELETE CASCADE,
  ip          TEXT    NOT NULL,
  device_id   TEXT,                                      -- المعرّف العشوائي للمتصفح؛ NULL: يُعرف بعنوانه
  device      TEXT    NOT NULL CHECK (device IN ('android', 'ios', 'desktop', 'other')),
  name        TEXT    NOT NULL CHECK (length(name) BETWEEN 2 AND 40),            -- الاسم الذي كتبه المسجّل
  shown_name  TEXT    CHECK (shown_name IS NULL OR length(shown_name) BETWEEN 2 AND 40),   -- تصحيح المالك للاسم
  name_hidden INTEGER NOT NULL DEFAULT 0 CHECK (name_hidden IN (0, 1)),          -- 1: أخفاه المالك من العرض العام
  entered_at  INTEGER NOT NULL,
  win_id      INTEGER UNIQUE REFERENCES card_wins (id)   -- أول كروته إن فاز
) STRICT;
CREATE UNIQUE INDEX raffle_entries_device ON raffle_entries (round_id, device_id) WHERE device_id IS NOT NULL;
CREATE UNIQUE INDEX raffle_entries_address ON raffle_entries (round_id, ip) WHERE device_id IS NULL;
CREATE INDEX raffle_entries_ip ON raffle_entries (round_id, ip);
