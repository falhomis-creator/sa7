-- 013_free_cards: "الكروت المجانية" (decision ق-11, T129.1): the owner's network cards, kept in pools,
-- every upload, and who won which card.
-- Reference: specs/001-sa7-portal/data-model.md, section "013_free_cards".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).
-- Nothing is given out by this migration: no card, no pool, and cards.enabled is off until the owner turns it on.

-- الفئات: «عادي 200»، «مميز 500»
CREATE TABLE card_pools (
  id         INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL COLLATE NOCASE UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  archived   INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),   -- مؤرشفة: لا رفع إليها ولا سحب منها
  created_at INTEGER NOT NULL
) STRICT;

-- كل رفع: ملف إلى فئة، أو كروت أُلصقت لمباراة بعينها
CREATE TABLE card_batches (
  id         INTEGER PRIMARY KEY,
  pool_id    INTEGER REFERENCES card_pools (id),   -- NULL: كروت خاصة بمباراة
  round_id   INTEGER,                              -- جولة التوقع صاحبة الكروت الخاصة (جدولها يأتي مع T129.5)
  label      TEXT,                                 -- وصف الدفعة كما كتبه المدير
  file_name  TEXT,
  lines      INTEGER NOT NULL CHECK (lines >= 0),        -- الأسطر غير الفارغة في الملف
  added      INTEGER NOT NULL CHECK (added > 0),
  duplicates INTEGER NOT NULL CHECK (duplicates >= 0),   -- مكرر في الملف نفسه، أو رُفع من قبل
  invalid    INTEGER NOT NULL CHECK (invalid >= 0),
  created_at INTEGER NOT NULL,
  created_by TEXT,
  CHECK ((pool_id IS NULL) <> (round_id IS NULL))
) STRICT;
CREATE INDEX card_batches_pool ON card_batches (pool_id, id);

-- الكروت: الرقم لا يدخل القاعدة مرتين، في أي فئة ولا لأي مباراة، مصروفاً كان أو متاحاً
CREATE TABLE cards (
  id       INTEGER PRIMARY KEY,
  code     TEXT    NOT NULL UNIQUE,
  pool_id  INTEGER REFERENCES card_pools (id),     -- NULL: كرت خاص بمباراة
  round_id INTEGER,                                -- المباراة صاحبة الكرت الخاص، أو التي حُجز لها من فئته
  batch_id INTEGER NOT NULL REFERENCES card_batches (id),
  status   TEXT    NOT NULL DEFAULT 'available' CHECK (status IN ('available', 'reserved', 'won')),
  CHECK (pool_id IS NOT NULL OR round_id IS NOT NULL),
  CHECK (status <> 'reserved' OR (pool_id IS NOT NULL AND round_id IS NOT NULL)),
  CHECK (status <> 'available' OR pool_id IS NULL OR round_id IS NULL)
) STRICT;
CREATE INDEX cards_pool ON cards (pool_id, status, id);
CREATE INDEX cards_batch ON cards (batch_id, status);
CREATE INDEX cards_round ON cards (round_id) WHERE round_id IS NOT NULL;

-- سجل الفائزين: كرت لفائز واحد
CREATE TABLE card_wins (
  id        INTEGER PRIMARY KEY,
  card_id   INTEGER NOT NULL UNIQUE REFERENCES cards (id),
  method    TEXT    NOT NULL CHECK (method IN ('lucky', 'treasure', 'prediction')),
  round_id  INTEGER,
  ip        TEXT    NOT NULL,
  device_id TEXT,                                  -- المعرّف العشوائي للمتصفح (22 حرفاً)؛ NULL: يُعرف بعنوانه
  device    TEXT    NOT NULL CHECK (device IN ('android', 'ios', 'desktop', 'other')),
  day       TEXT    NOT NULL,                      -- يوم اليمن YYYY-MM-DD: للسقف اليومي و«المصروف اليوم»
  won_at    INTEGER NOT NULL,
  seen_at   INTEGER,                               -- متى رأى الفائز كرته (فائز التوقع يراه عند دخوله)
  CHECK ((method = 'prediction') = (round_id IS NOT NULL))
) STRICT;
CREATE INDEX card_wins_day ON card_wins (day, method);
CREATE INDEX card_wins_at ON card_wins (won_at);
CREATE INDEX card_wins_ip ON card_wins (ip, won_at);
CREATE INDEX card_wins_device ON card_wins (device_id, won_at) WHERE device_id IS NOT NULL;
