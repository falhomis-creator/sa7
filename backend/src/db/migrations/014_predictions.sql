-- 014_predictions: "توقّع المباراة واربح" (decision ق-11, T129.5): the matches the owner opened for
-- predictions, and the predictions.
-- Reference: specs/001-sa7-portal/data-model.md, section "014_predictions".
-- Applied once by db/migrate.ts; never edit after it has shipped (its checksum is recorded).
-- Nothing is opened by this migration, and cards.predict.enabled is off until the owner turns it on.

-- مباراة فُعّل لها التوقع
CREATE TABLE prediction_rounds (
  id                INTEGER PRIMARY KEY,
  provider          TEXT    NOT NULL,                     -- المباراة بمصدرها ورقمها فيه: رقمها في matches يتغير إن نقلها المصدر إلى يوم آخر
  provider_match_id TEXT    NOT NULL,
  competition       TEXT    NOT NULL,                     -- نسخة كما عُرضت: المباريات تُحذف بعد 7 أيام
  home              TEXT    NOT NULL,
  away              TEXT    NOT NULL,
  kickoff_at        INTEGER NOT NULL,                     -- الصافرة كما تعرفها البوابة الآن: عندها يُقفل التوقع
  kind              TEXT    NOT NULL CHECK (kind IN ('score', 'outcome')),   -- النتيجة بالأرقام، أو الفائز أو التعادل
  pool_id           INTEGER REFERENCES card_pools (id),   -- الفئة التي حُجزت منها الكروت؛ NULL: كروت خاصة بهذه المباراة
  winners           INTEGER NOT NULL CHECK (winners > 0), -- عدد الفائزين = عدد كروت المباراة
  status            TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'settled', 'cancelled')),
  home_score        INTEGER CHECK (home_score BETWEEN 0 AND 99),   -- النتيجة التي اعتمدها المالك
  away_score        INTEGER CHECK (away_score BETWEEN 0 AND 99),
  closed_at         INTEGER,                              -- متى وُزّعت أو أُلغيت
  closed_by         TEXT,                                 -- المدير؛ NULL: أُلغيت وحدها (أُجّلت المباراة أو أُلغيت)
  cancel_reason     TEXT    CHECK (cancel_reason IN ('owner', 'postponed', 'cancelled')),
  created_at        INTEGER NOT NULL,
  created_by        TEXT,
  CHECK ((status = 'settled') = (home_score IS NOT NULL AND away_score IS NOT NULL)),
  CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL)),
  CHECK ((status = 'open') = (closed_at IS NULL))
) STRICT;
-- جولة واحدة للمباراة، إلا ما أُلغي
CREATE UNIQUE INDEX prediction_rounds_match ON prediction_rounds (provider, provider_match_id) WHERE status <> 'cancelled';
CREATE INDEX prediction_rounds_kickoff ON prediction_rounds (status, kickoff_at);

-- التوقعات: واحد للشخص في المباراة
CREATE TABLE predictions (
  id           INTEGER PRIMARY KEY,
  round_id     INTEGER NOT NULL REFERENCES prediction_rounds (id) ON DELETE CASCADE,
  ip           TEXT    NOT NULL,
  device_id    TEXT,                                      -- المعرّف العشوائي للمتصفح؛ NULL: يُعرف بعنوانه
  device       TEXT    NOT NULL CHECK (device IN ('android', 'ios', 'desktop', 'other')),
  home         INTEGER CHECK (home BETWEEN 0 AND 20),     -- النتيجة المتوقعة؛ NULL في «الفائز أو التعادل»
  away         INTEGER CHECK (away BETWEEN 0 AND 20),
  outcome      TEXT    NOT NULL CHECK (outcome IN ('home', 'draw', 'away')),
  predicted_at INTEGER NOT NULL,                          -- آخر تعديل: به يُرتَّب الفائزون، الأسبق فالأسبق
  win_id       INTEGER UNIQUE REFERENCES card_wins (id),  -- كرته إن فاز
  CHECK ((home IS NULL) = (away IS NULL)),
  CHECK (home IS NULL OR outcome = CASE WHEN home > away THEN 'home' WHEN home < away THEN 'away' ELSE 'draw' END)
) STRICT;
CREATE UNIQUE INDEX predictions_device ON predictions (round_id, device_id) WHERE device_id IS NOT NULL;
CREATE UNIQUE INDEX predictions_address ON predictions (round_id, ip) WHERE device_id IS NULL;
CREATE INDEX predictions_order ON predictions (round_id, predicted_at, id);
