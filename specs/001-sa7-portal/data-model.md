# Data Model: بوابة «استراحة نت صح»

**المهمة**: T018 · **التاريخ**: 2026-12-01 · **الحالة**: مسودة للمراجعة

**المدخلات**: `spec.md` (الكيانات والمتطلبات)، `plan.md` (ملخص الجداول)، `research.md` (نتائج المرحلة 0)، وعقد Jellyfin 12.4.0 في `contracts/jellyfin-openapi.json`.

هذا الملف هو المرجع الوحيد لشكل القاعدة. ملف الترحيل `001_init.sql` (T022) يُنسخ من كتل SQL أدناه كما هي، وكل تعديل لاحق على جدول يبدأ هنا ثم ينزل إلى ترحيل جديد.

---

## قرارات تحتاج موافقتك

| # | القرار | السبب |
|---|---|---|
| د1 | **المعرّف العام لكل عمل هو معرّف Jellyfin** (32 حرفاً). للجداول رقم داخلي للربط والبحث فقط. | «أكمل المشاهدة» والمفضلة محفوظة على جوال المشترك بالمعرّف. لو أعدنا بناء الفهرس بأرقام جديدة لضاعت على كل الجوالات. معرّف Jellyfin ثابت ما دام الملف في مكانه. |
| د2 | **مسار الملف على الـ NAS يُخزَّن في القاعدة** (عمود `nas_path`)، ولا يخرج منها أبداً. | قرار R11 في `research.md`: Nginx يقرأ ملفات الـ NAS مباشرة بـ `alias`. هذا يُخرج Jellyfin من مسار البايتات للمسارين أ وج، فيستمر التشغيل حتى لو توقف Jellyfin، ويبقى Jellyfin مساراً احتياطياً عند غياب المسار. |
| د3 | **بحث عربي بجذع خفيف**: يُفهرس كل كلمة بصيغتها المطبَّعة وبجذعها (بلا «ال» ولا اللواحق الشائعة). | معيار القبول في US1 يطلب أن «كوميديا» تجد «كوميدية». التطبيع وحده لا يكفي لأن الكلمتين تختلفان في آخرهما. |
| د4 | **ترحيل لكل قصة**: `001_init` للأساس فقط، ثم ترحيل مع كل قصة تحتاج جداول جديدة. | كل نشر يضيف ما يحتاجه فقط، والتراجع عن قصة لا يمس جداول غيرها. |
| د5 | **مرجعان مختلفان بين الجداول**: الجداول البنيوية (المواسم، الحلقات، الملفات، التصنيفات) مربوطة برقم داخلي وتُحذف مع العمل. الجداول التي يكتبها البشر (التصحيحات، المختارات، البلاغات، الطلبات، أحداث المشاهدة) مربوطة بمعرّف Jellyfin نصاً وبلا قيد. | لو اختفى عمل من Jellyfin مؤقتاً (نقل مجلد، فحص ناقص) ثم عاد، تعود معه تصحيحاتك وبلاغاته وإحصاءاته بدل أن تُحذف معه. |

---

## الأعراف العامة

- **المحرك**: ملف واحد `C:\Sa7Portal\data\sa7.db` عبر `node:sqlite` (Node 26).
- **عند كل فتح للاتصال**: `journal_mode=WAL`، `synchronous=NORMAL`، `foreign_keys=ON`، `busy_timeout=5000`، `temp_store=MEMORY`.
- **الجداول `STRICT`**: SQLite يرفض أي قيمة من نوع خاطئ بدل أن يخزنها بصمت.
- **الوقت**: عدد صحيح بالثواني منذ 1970 بتوقيت UTC (`unixepoch()`). العرض للمشترك بتوقيت اليمن (UTC+3) يتم في الخلفية أو الواجهة، لا في القاعدة.
- **المدد**: بالثواني. Jellyfin يعطيها بوحدة 100 نانوثانية (`RunTimeTicks`)، فتُقسم على 10,000,000.
- **الأحجام**: بالبايت. **معدلات البت**: بت في الثانية كما يعطيها Jellyfin. **السرعات في الإعدادات**: كيلوبايت في الثانية (×1024).
- **القيم المنطقية**: `INTEGER` بقيمة 0 أو 1 مع `CHECK`.
- **القوائم الصغيرة** (مسارات الصوت والترجمة، قوائم الإعدادات): نص JSON مع `CHECK (json_valid(...))`.
- **معرّفات Jellyfin**: 32 حرفاً ستعشرياً صغيراً بلا شرطات. تُوحَّد بهذا الشكل عند الكتابة (Jellyfin يقبل الشكلين).
- **لا حذف للأقسام**: القسم الذي يختفي من Jellyfin تصير حالته `gone` حتى تبقى إعداداته إن عاد.

---

## خريطة الجداول

```text
                    ┌──────────┐
                    │   tabs   │ تبويبات الواجهة (أفلام، مسلسلات...)
                    └────┬─────┘
                         │ 1:n
┌──────────────┐    ┌────▼─────┐ 1:n ┌──────────┐ 1:n ┌──────────┐
│ title_genres ├───▶│ sections ├────▶│  titles  ├────▶│ seasons  │
└──────┬───────┘    └──────────┘     └─┬──┬──┬──┘     └────┬─────┘
       │ n:1                   FTS5 ◀──┘  │  │ 1:n        │ 1:n
  ┌────▼───┐                              │  └──────┐ ┌───▼──────┐
  │ genres │                              │         │ │ episodes │
  └────────┘                              │ 1:n     │ └───┬──────┘
                                     ┌────▼────────┐│     │ 1:n
                                     │ media_files │◀─────┘
                                     └─────────────┘
   مرتبطة بمعرّف Jellyfin نصاً (د5):
   title_overrides · episode_overrides · picks · view_events · reports · requests.linked_title_jf_id

   مستقلة: settings · settings_audit · sync_runs · admin_users · admin_sessions · blocked_log · live_views
           channel_groups · channels · channel_health · announcements · requests · request_votes
           competitions · matches · name_map · match_rules · provider_state
           nas_folders · nas_shares · nas_scans
           download_limits · download_clients · download_links · download_usage · download_log_position · download_hours
           card_pools · card_batches · cards · card_wins
           raffles · raffle_rounds · raffle_entries
```

## توزيع الجداول على الترحيلات

| الترحيل | المهمة | الجداول |
|---|---|---|
| `001_init.sql` | T022 (الأساس) | `settings`، `settings_audit`، `sync_runs`، `tabs`، `sections`، `titles`، `titles_fts`، `genres`، `title_genres`، `seasons`، `episodes`، `media_files`، `title_overrides`، `admin_users`، `admin_sessions`، `blocked_log` |
| `002_live.sql` | T079 (US4) | `channel_groups`، `channels`، `channel_health` |
| `003_community.sql` | T094–T096 (US7) | `announcements`، `requests`، `request_votes`، `reports` |
| `004_matches.sql` | T100 (US8) | `competitions`، `matches`، `name_map`، `match_rules`، `provider_state` |
| `005_stats.sql` | T104 (US9) | `view_events`، `live_views`، `picks` |
| `006_downloads.sql` | T109 (US10) | أعمدة `download` و`download_rate_mode` و`download_rate_value` في `tabs` و`sections` و`title_overrides`، والجدول `episode_overrides` *(عُدّل 2026-12-03: كان جداول مركز التحميل)* |
| `007_nas_watch.sql` | القرار ق-02 | `nas_folders`، `nas_shares`، `nas_scans` |
| `008_download_clients.sql` | القرار ق-01 | `download_limits`، `download_clients`، `download_links`، `download_usage`، `download_log_position` |
| `009_nas_ops.sql` | القرار ق-05 | `nas_ops` |
| `010_latest_year.sql` | القرار ق-08 (T126) | العمود `latest_year` في `titles`، والجدول `title_years` |
| `011_stale.sql` | القرار ق-09 (T127) | العمودان `folder` و`tmdb_id` في `titles`، والجداول `title_views` و`title_sizes` و`size_runs` |
| `012_match_names.sql` | القرار ق-10 (T128) | العمودان `home_full` و`away_full` في `matches` (القاموس المدمج في الكود، لا في جدول) |
| `013_free_cards.sql` | القرار ق-11 (T129.1) | `card_pools`، `card_batches`، `cards`، `card_wins` (جدولا التوقع يأتيان في ترحيل T129.5، ق-11.25) |
| `014_predictions.sql` | القرار ق-11 (T129.5) | `prediction_rounds`، `predictions` |
| `015_download_hours.sql` | القرار ق-11 (T130.1) | `download_hours` |
| `019_search_names.sql` | القرار ق-13 (T136) | العمود `file_folder` في `titles`، والعمود `search_aliases` في `title_overrides` (لا جدول جديد) |
| `020_folders.sql` | القرار ق-14 (T137) | `catalog_folders`، `nas_tree`، `nas_tree_shares`، `nas_tree_runs`، والعمود `catalog_folder_id` في `titles` |
| `021_browse_folders.sql` | القرار ق-15 (T139) | العمودان `browse_folders` و`show_years` في `sections` (لا جدول جديد) |
| `022_match_source.sql` | القرار ق-16 (T140) | سبعة أعمدة في `matches` وأربعة في `provider_state` (لا جدول جديد) |
| `023_raffles.sql` | القرار ق-11 (T141.1) | `raffles`، `raffle_rounds`، `raffle_entries`؛ و`card_batches` و`cards` و`card_wins` تُبنى من جديد بصفوفها (العمود `raffle_round_id`، والطريقة `raffle`) |
| `024_raffle_excluded.sql` | القرار ق-11 (T141.7) | لا جدول: العمود `raffle_entries.excluded` (من استُثني من سحب جولته بتكرار القرعة، ق-11.152) |

`admin_users` و`admin_sessions` و`blocked_log` في الأساس رغم أن مهامها في US2 وUS3، لأن الإدارة والحماية من أولوية P1 وتُنشر قبل الانتقال للمنفذ 80.

جدول `schema_migrations` ينشئه `migrate.ts` نفسه قبل أي ترحيل:

```sql
CREATE TABLE IF NOT EXISTS schema_migrations (
  version    INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL,
  checksum   TEXT    NOT NULL,          -- sha256 للملف؛ تغيّره بعد التطبيق يوقف الإقلاع
  applied_at INTEGER NOT NULL
) STRICT;
```

---

# 001_init — الأساس

## الإعدادات

### `settings`

قيم «الحماية والسرعة» وبقية ما يعدّله المدير. **القيم الافتراضية ونطاقاتها معرّفة في الكود** (`backend/src/settings/registry.ts`)، والجدول يحفظ ما غيّره المدير فقط. مفتاح غير موجود يعني القيمة الافتراضية.

```sql
CREATE TABLE settings (
  key        TEXT    PRIMARY KEY,
  value      TEXT    NOT NULL CHECK (json_valid(value)),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT, WITHOUT ROWID;
```

**سجل الإعدادات** (المصدر الوحيد للأسماء والحدود؛ تفحصه الخلفية قبل أي حفظ، FR-303):

| المفتاح | الافتراضي | النطاق | يُطبَّق في | يحتاج `nginx -s reload`؟ | المتطلب |
|---|---|---|---|---|---|
| `stream.rate_factor` | `1.5` | 1.0–4.0 | الخلفية (`X-Accel-Limit-Rate`) | لا | FR-204 |
| `stream.rate_min_kbps` | `256` | 64–4096 | الخلفية | لا | FR-204 |
| `stream.rate_max_kbps` | `2048` | 256–20480 | الخلفية | لا | FR-204 |
| `stream.burst_kb` | `4096` | 0–65536 | الخلفية (رأس `X-Sa7-Burst`، انظر العقد §5.4) | لا | FR-204 |
| `stream.conn_per_client` | `3` | 1–10 | Nginx (`limit_conn`) | **نعم** | FR-205 |
| `stream.remux_max_sessions` | `10` | 0–40 (0 يعطّل المسار ب) | الخلفية | لا | FR-103 |
| `stream.blocked_agents` | القائمة أدناه | 0–200 عنصر، كل عنصر 2–60 حرفاً | الخلفية | لا | FR-206 |
| `dl.rate_mode` | `"fixed"` | `fixed` (سرعة ثابتة) أو `ratio` (نسبة من مدة الفيديو) | الخلفية (`X-Accel-Limit-Rate`) | لا | FR-1504 |
| `dl.rate_mbps` | `1` | 0–100 ميجابايت/ث بخطوات 0.1 (`0` بلا حد) | الخلفية | لا | FR-1504 |
| `dl.rate_percent` | `50` | 5–200 (% من مدة الفيديو، عدد صحيح) | الخلفية | لا | FR-1504 |
| `dl.ratio_max_mbps` | `4` | 0–100 ميجابايت/ث بخطوات 0.1 (`0` بلا سقف) | الخلفية | لا | FR-1504 |
| `dl.conn_per_client` | `1` | 1–6 | Nginx (`limit_conn` في `/_dln/`) | **نعم** | FR-1504 |
| `maintenance.enabled` | `false` | — | ملف علامة يقرؤه Nginx + الخلفية | لا | FR-304 |
| `maintenance.message` | `"الاستراحة متوقفة مؤقتاً للصيانة، نعود قريباً."` | 1–300 حرف | صفحة الصيانة المولَّدة | لا | FR-304 |
| `maintenance.live_exempt` | `true` | — | Nginx (ملف علامة ثانٍ) + الخلفية | لا | FR-304 |
| `live.dir` | قيمة `SA7_LIVE_DIR` من `.env` | مجلد موجود على السيرفر | Nginx (`sa7-dynamic-live.conf`) | **نعم** | FR-1403 |
| `badges.new_days` | `14` | 1–90 | الخلفية | لا | FR-1003 |
| `suggest.min_rating` | `7.0` | 0–10 | الخلفية | لا | FR-901 |
| `trending.min_devices` | `3` | 1–50 | الخلفية | لا | FR-802 |
| `community.requests_per_day` | `5` | 1–50 | الخلفية | لا | FR-1102 |
| `community.reports_per_day` | `10` | 1–50 | الخلفية | لا | FR-1203 |
| `matches.enabled` | `false` | — | الخلفية | لا | FR-405 |
| `sync.interval_min` | `15` | 5–120 | الخلفية | لا | FR-005 |
| `sync.nightly_at` | `"04:00"` | `HH:MM` بتوقيت اليمن | الخلفية | لا | FR-005 |
| `remux.temp_max_gb` | `50` | 5–500 | الخلفية (منظِّف المؤقت) | لا | FR-103 |
| `nas.watch_enabled` | `true` | — | الخلفية (فحص المجلدات بعد المزامنة الليلية) | لا | ق-02 |
| `nas.watch_shares` | `["sa7-02", "sa7-03", "sa7-04", "sa7-05", "sa7-06", "sa7-07", "sa7-08"]` | 1–20 عنصر، كل عنصر اسم مشاركة (حروف لاتينية وأرقام و`.` و`_` و`-`) | الخلفية | لا | ق-02 |
| `nas.watch_ignore` | `["NVR", "استراحة صح", "Ply", "قسم اللعاب الكمبيوتر", "قسم الجوال", "قسم التصاميم والجرافيكس", "برامج الكمبيوتر", "homes", "all", "Public"]` | 0–100 عنصر، كل عنصر 1–120 حرفاً | الخلفية | لا | ق-02 |
| `nas.tree_enabled` | `true` | — | الخلفية (صورة مجلدات الـ NAS بعد قياس الأحجام الليلي) | لا | ق-14 |
| `nas.tree_parallel` | `1` | 1–4 | الخلفية (مجلدات تُقرأ في الوقت نفسه) | لا | ق-14 |
| `nas.tree_max_minutes` | `60` | 5–240 | الخلفية (سقف التشغيل الواحد بالدقائق) | لا | ق-14 |
| `cards.enabled` | `false` | — | الخلفية (الزر العام للكروت المجانية، ق-11.1) | لا | FR-1612 |
| `cards.daily_cap` | `0` | 0–100000 (`0` بلا سقف) | الخلفية (ما تصرفه ساعة الحظ والكنز معاً في يوم اليمن، ق-11.9) | لا | FR-1612 |
| `cards.repeat_block` | `true` | — | الخلفية (منع تكرار السحب، ق-11.11) | لا | FR-1612 |
| `cards.repeat_days` | `7` | 1–365 يوماً | الخلفية | لا | FR-1612 |
| `cards.repeat_by` | `"either"` | `either` (الجهاز أو العنوان) أو `device` (الجهاز وحده) | الخلفية (بماذا يُعرف الشخص، ق-11.10) | لا | FR-1612 |
| `cards.lucky.enabled` | `false` | — | الخلفية (زر ساعة الحظ، ق-11.35) | لا | FR-1612 |
| `cards.lucky.start` | `"21:00"` | `HH:MM` بتوقيت اليمن | الخلفية (موعد فتح ساعة الحظ كل يوم) | لا | FR-1612 |
| `cards.lucky.count` | `20` | 1–10000 كرت في الساعة الواحدة | الخلفية | لا | FR-1612 |
| `cards.lucky.minutes` | `60` | 5–720 دقيقة | الخلفية (مدة ساعة الحظ) | لا | FR-1612 |
| `cards.lucky.pool` | `null` | 1–999999999 (رقم الفئة التي تُسحب منها؛ `null`: لم تُختر) | الخلفية | لا | FR-1612 |
| `cards.treasure.enabled` | `false` | — | الخلفية (زر الكنز المخفي، ق-11.42) | لا | FR-1612 |
| `cards.treasure.seconds` | `120` | 10–3600 ثانية | «مدة المشاهدة» *(T130، ق-11.62)*: الخلفية لا ترمي لعنوان شاهد أقل منها منذ رميته السابقة، والجوال لا يطلب قبلها | لا | FR-1612، FR-1613 |
| `cards.treasure.chance` | `20` | 1–100 (% لكل رمية) | الخلفية | لا | FR-1612 |
| `cards.treasure.daily` | `0` | 0–100000 (`0` بلا حصة خاصة، السقف العام وحده) | الخلفية | لا | FR-1612 |
| `cards.treasure.pool` | `null` | 1–999999999 (رقم الفئة؛ `null`: لم تُختر) | الخلفية | لا | FR-1612 |
| `cards.treasure.dl_block` | `true` | — | الخلفية (استثناء المحمّلين من الكنز، ق-11.66) | لا | FR-1613 |
| `cards.treasure.dl_gb` | `2` | 0.5–1000 جيجابايت بخطوات 0.5 (في أي 24 ساعة متتالية) | الخلفية | لا | FR-1613 |
| `cards.treasure.dl_hours` | `24` | 1–168 ساعة | الخلفية | لا | FR-1613 |
| `cards.treasure.note` | `"شاهد فيلماً أو حلقة، وقد تظهر لك «هدية المشاهدة» عند خروجك من المشغّل: صندوق فيه كرت مجاني."` | 0–300 حرف بأسطر (فارغ: لا يُعرض) | الخلفية ترسله، والجوال يعرضه نصاً خاماً (ق-11.70) | لا | FR-1613 |
| `cards.treasure.dl_note` | `"هدية المشاهدة متوقفة مؤقتاً لهذا الجهاز لأن تحميله تجاوز الحد. تعود تلقائياً بعد انتهاء المدة."` | 0–300 حرف بأسطر (فارغ: لا يُعرض) | الخلفية ترسله للمستثنى وحده | لا | FR-1613 |
| `cards.predict.enabled` | `false` | — | الخلفية (زر توقّع المباراة: يُظهر التوقع للمشتركين، ق-11.48) | لا | FR-1612 |
| `cards.predict.note` | `"توقّع نتيجة المباراة قبل صافرة البداية، وقد تربح كرتاً مجانياً. بالتوفيق!"` | 0–300 حرف بأسطر (فارغ: لا يُعرض) | الخلفية ترسله للمشترك فوق بطاقة «توقّع واربح» (ق-11.93) | لا | FR-1614 |
| `cards.predict.winners_hours` | `24` | 0–720 ساعة | مدة ظهور أسماء الفائزين بالنتيجة بالضبط في بطاقة «توقّع واربح»، من وقت اعتماد النتيجة؛ تُكتب في `prediction_rounds.winners_visible_until` عند الاعتماد، و0 لا يُظهرها (ق-11.110) | لا | FR-1616 |
| `cards.raffle.enabled` | `false` | — | الخلفية (زر القرعة: يُظهرها للمشتركين ويفتح جولاتها ويسحبها، ق-11.112) | لا | FR-1621 |
| `cards.raffle.winners_hours` | `24` | 0–720 ساعة | مدة ظهور أسماء فائزي القرعة في بطاقتها، من وقت السحب؛ تُكتب في `raffle_rounds.winners_visible_until` عند السحب، و0 لا يُظهرها (ق-11.119) | لا | FR-1621 |
| `cards.raffle.repeat_days` | `3` | 0–365 يوماً | *(T141.7، ق-11.148)* «مدة الاستثناء الصامت لفائز القرعة»: من فاز في قرعة لا يدخل سحب القرعات التي تُغلق في الأيام التالية بهذا العدد (بتقويم اليمن)، ويسجّل كغيره ولا يُقال له شيء. خاصة بالقرعة ومستقلة عن `cards.repeat_days` و`cards.repeat_block`. `0`: بلا استثناء. الافتراضي 3 *(قرار المالك 2026-12-20)* |
| `hotspot.promo.enabled` | `true` | — | الخلفية (زر «نافذة الهوتسبوت»: موقوفاً يكتب الملف `"on": false` فلا تعرض صفحات الميكروتك شيئاً، ق-12.4) | لا | FR-1617 |
| `hotspot.promo.note` | `"أفلام ومسلسلات وقنوات مباشرة في انتظارك داخل «استراحة نت صح»."` | 0–200 حرف بأسطر (فارغ: لا يُعرض) | الخلفية تكتبه في ملف النافذة، وصفحات الميكروتك تعرضه نصاً خاماً (ق-12.4) | لا | FR-1617 |
| `hotspot.promo.cap_hours` | `0` | 0–72 ساعة | كم ساعة قبل أن تعرض نافذة `alogin.html` العرض نفسه مرة ثانية على الجوال نفسه؛ 0: في كل دخول (ق-12.5) | لا | FR-1617 |

**قائمة الحظر الأولية** (`stream.blocked_agents`): نصوص تُطابق جزءاً من User-Agent بلا حساسية للأحرف.
`["internet download manager", "idm/", "1dm", "advanced download manager", "adm/", "wget", "curl/", "aria2", "axel", "free download manager", "fdm/", "download accelerator", "xtreme download", "python-requests", "httrack"]`.
لا تُدرج فيها `okhttp` ولا `Dalvik` لأن مشغلات أندرويد الشرعية تستخدمها. القائمة ومطابقتها في `backend/src/stream/blocklist.ts` (T060): كل مدخل يُطابق جزءاً من User-Agent بأحرف صغيرة، والمكرر يُحذف، والطلب بلا User-Agent لا يُرفض بالقائمة. مراجعتها على ما يراه السيرفر فعلاً: `node deploy\verify\agents-review.mjs` (قراءة فقط: سجل Nginx و`blocked_log`، ومعه قائمة **مقترحة غير مفعّلة** يظهر ما كانت سترفضه)، وأي إضافة قرار المالك.

**الإعداد العام لسرعة التحميل (T110، قرار المالك 2026-12-03، القصة 10 بصيغتها الجديدة):** `dl.rate_kbps` و`dl.allowed_exts` حُذفا من السجل (الأول صار الإعدادات الأربعة أدناه، والثاني كان لفهرسة مركز التحميل الملغى). ولا إعداد في السجل ينتظر مهمة الآن.
- `dl.rate_mode` و`dl.rate_mbps` و`dl.rate_percent` هي أعلى مستويات سياسة السرعة (§ `006_downloads`). السرعة الثابتة **لكل مشترك**، و`0` = بلا حد، وتبقى محفوظة أياً كان الوضع لأنها ما يُرجع إليه حين لا تُعرف مدة الفيديو في وضع النسبة.
- `dl.ratio_max_mbps` *(القرار ر1)*: سقف لوضع النسبة في كل المستويات، بالميجابايت/ث لكل مشترك، و`0` = بلا سقف. لا يمس السرعة الثابتة ولا ما يُرجع إليه حين لا مدة.
- `dl.conn_per_client` صار افتراضيه `1`: تحميل واحد في الوقت نفسه لكل عنوان. والسرعة تُقسم على هذا العدد.
- الأربعة الأولى تسري فوراً من الخلفية (`X-Accel-Limit-Rate`) عند الطلب التالي، بلا إعادة تحميل.

**ملاحظتان على الخطة**:
1. سقف سرعة التنزيلات كان في `plan.md` ضمن ما يحتاج إعادة تحميل. بإرساله في رأس `X-Accel-Limit-Rate` (كما في الفيديو) صار يسري فوراً. يبقى عدد الاتصالات فقط بحاجة لإعادة تحميل.
2. «الدفعة الأولى السريعة» نُقلت من رقم ثابت في Nginx إلى رأس ترسله الخلفية لكل طلب. السبب في العقد (§5.4): الرقم الثابت يعطي كل طلب جزئي دفعة جديدة، فيستطيع برنامج تحميل أن يقسّم الملف لطلبات صغيرة متتالية ويتجاوز السقف.

### `settings_audit`

كل محاولة حفظ، ناجحة أو مرفوضة (FR-303).

```sql
CREATE TABLE settings_audit (
  id            INTEGER PRIMARY KEY,
  changed_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  admin_user_id INTEGER REFERENCES admin_users(id) ON DELETE SET NULL,
  key           TEXT    NOT NULL,
  old_value     TEXT,                    -- JSON؛ NULL = كانت القيمة الافتراضية
  new_value     TEXT    NOT NULL,        -- JSON كما طلبها المدير
  result        TEXT    NOT NULL CHECK (result IN ('applied', 'rejected', 'rolled_back')),
  message       TEXT                     -- سبب الرفض أو مخرجات nginx -t
) STRICT;
CREATE INDEX settings_audit_time ON settings_audit (changed_at DESC);
```

- `rejected`: القيمة خارج النطاق، لم يُكتب شيء.
- `rolled_back`: كُتب ملف Nginx وفشل `nginx -t`، فأُعيد السابق دون إعادة تحميل.
- لا يُحذف من هذا الجدول شيء (صغير جداً).

## المزامنة

### `sync_runs`

كل مزامنة وكل فحص مكتبة. منه تقرأ لوحة الإدارة التقدم ووقت آخر فحص (FR-1603)، ومنه يقرأ `/api/health` حالة الفهرس.

```sql
CREATE TABLE sync_runs (
  id            INTEGER PRIMARY KEY,
  kind          TEXT    NOT NULL CHECK (kind IN ('full', 'incremental', 'section', 'jf_scan')),
  section_id    INTEGER REFERENCES sections(id) ON DELETE SET NULL,   -- لـ section وjf_scan لقسم واحد
  source        TEXT    NOT NULL CHECK (source IN ('boot', 'timer', 'nightly', 'admin')),
  started_at    INTEGER NOT NULL DEFAULT (unixepoch()),
  finished_at   INTEGER,
  status        TEXT    NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'ok', 'partial', 'failed')),
  progress      REAL,                    -- 0..100 أثناء التشغيل
  items_seen    INTEGER NOT NULL DEFAULT 0,
  items_changed INTEGER NOT NULL DEFAULT 0,
  items_removed INTEGER NOT NULL DEFAULT 0,
  message       TEXT
) STRICT;
CREATE INDEX sync_runs_time ON sync_runs (started_at DESC);
CREATE INDEX sync_runs_kind ON sync_runs (kind, status, finished_at DESC);
```

- `incremental` (كل `sync.interval_min` دقيقة): يطلب من Jellyfin ما تغيّر منذ آخر مزامنة ناجحة (`minDateLastSaved`). لا يكتشف المحذوف.
- `full` (ليلاً في `sync.nightly_at`، وعند الإقلاع إن مرّ على آخر واحدة أكثر من 24 ساعة): يمر على كل شيء، ويضع رقمه في عمود `seen_run` لكل صف يراه، ثم يحذف ما لم يُرَ.
- **حماية من المسح الخاطئ**: إن رجع قسمٌ بأقل من نصف عدد أعماله السابق، لا يُحذف منه شيء، وتُسجَّل المزامنة `partial` مع رسالة. هذا يحمي الفهرس لو انقطع الـ NAS أثناء فحص Jellyfin فرأى المكتبة فارغة.
- `jf_scan`: تشغيل فحص المكتبة في Jellyfin بالمفتاح الإداري (زر «تحديث المكتبة الآن»)، ويتبعه تلقائياً `section` أو `full`.
- يُبقى آخر 500 صف، والأقدم يُحذف في المهمة الليلية.

## الفهرس

### `tabs`

التبويبات الرئيسية التي تُجمَّع فيها الأقسام (FR-1602).

```sql
CREATE TABLE tabs (
  id         INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL UNIQUE,
  icon       TEXT,                       -- اسم أيقونة من مجموعة الواجهة الثابتة
  sort_order INTEGER NOT NULL DEFAULT 0,
  visible    INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

INSERT INTO tabs (name, icon, sort_order) VALUES
  ('أفلام', 'film', 1), ('مسلسلات', 'tv', 2), ('منوعات', 'sparkles', 3), ('صوتيات', 'music', 4);
```

حذف تبويب لا يُسمح به إلا وهو فارغ (تفرضه الخلفية). أقسامه لو حُذف بالقاعدة مباشرة تصير بلا تبويب (`SET NULL`) ولا تُحذف.

### `sections`

مكتبة واحدة من Jellyfin كما يراها المشترك (FR-1601، FR-1602، FR-1605).

```sql
CREATE TABLE sections (
  id                 INTEGER PRIMARY KEY,
  jf_id              TEXT    NOT NULL UNIQUE,     -- معرّف المكتبة (CollectionFolder)
  jf_name            TEXT    NOT NULL,            -- الاسم في Jellyfin
  jf_collection_type TEXT,                        -- movies | tvshows | music | homevideos | mixed | ...
  display_name       TEXT,                        -- NULL = jf_name
  icon               TEXT,
  kind               TEXT    NOT NULL CHECK (kind IN ('movies', 'series', 'clips', 'audio')),
  tab_id             INTEGER REFERENCES tabs(id) ON DELETE SET NULL,
  sort_order         INTEGER NOT NULL DEFAULT 0,
  status             TEXT    NOT NULL DEFAULT 'pending'
                             CHECK (status IN ('pending', 'active', 'hidden', 'gone')),
  lang_badge         TEXT    CHECK (lang_badge IN ('subbed', 'dubbed', 'none')),  -- NULL = يُستنتج من الملف
  home_row           INTEGER NOT NULL DEFAULT 1 CHECK (home_row IN (0, 1)),
  trending_excluded  INTEGER NOT NULL DEFAULT 0 CHECK (trending_excluded IN (0, 1)),
  item_count         INTEGER NOT NULL DEFAULT 0,
  first_seen_at      INTEGER NOT NULL DEFAULT (unixepoch()),
  last_synced_at     INTEGER,
  updated_at         INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX sections_tab ON sections (tab_id, sort_order);
```

| الحالة | للمشترك | من يضعها |
|---|---|---|
| `pending` | مخفي | المزامنة عند اكتشاف مكتبة جديدة (FR-1601) |
| `active` | ظاهر | المدير |
| `hidden` | مخفي | المدير |
| `gone` | مخفي | المزامنة إن اختفت المكتبة من Jellyfin. إعداداتها (الاسم والتبويب والترتيب) تبقى، وإن رجعت تعود `pending` ليؤكدها المدير *(T025: لا عمود يحفظ الحالة السابقة، والتأكيد أسلم)*. إن أعاد Jellyfin صفر مكتبات لا تُعلَّم أي مكتبة `gone` (غالباً مشكلة حساب لا خادم فارغ) |

`kind` يُقترح تلقائياً من `jf_collection_type` (`movies`←أفلام، `tvshows`←مسلسلات، `music`←صوتيات، غيرها←مقاطع) والمدير يغيّره. التبويب المقترح للمكتبة الجديدة يتبع `kind`.

### `titles`

الوحدة التي يتصفحها المشترك: فيلم، مسلسل، مقطع، أو مقطع صوتي.

```sql
CREATE TABLE titles (
  id             INTEGER PRIMARY KEY,
  jf_id          TEXT    NOT NULL UNIQUE,
  section_id     INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  kind           TEXT    NOT NULL CHECK (kind IN ('movie', 'series', 'video', 'audio')),
  name           TEXT    NOT NULL,
  original_title TEXT,
  sort_name      TEXT    NOT NULL,
  year           INTEGER,
  overview       TEXT,
  rating         REAL,                    -- CommunityRating من 10
  official_rating TEXT,
  runtime_s      INTEGER,                 -- للفيلم والمقطع والصوت
  album          TEXT,                    -- للصوت
  artist         TEXT,                    -- للصوت
  poster_tag     TEXT,                    -- ImageTags.Primary (لكسر التخزين المؤقت للصورة)
  backdrop_tag   TEXT,                    -- BackdropImageTags[0]
  poster_ratio   REAL,                    -- PrimaryImageAspectRatio
  added_at       INTEGER NOT NULL,        -- DateCreated؛ للمسلسل DateLastMediaAdded
  premiere_date  TEXT,                    -- YYYY-MM-DD
  season_count   INTEGER NOT NULL DEFAULT 0,
  episode_count  INTEGER NOT NULL DEFAULT 0,
  quality        TEXT    CHECK (quality IN ('4K', '1080p', '720p', 'SD')),
  lang_derived   TEXT    CHECK (lang_derived IN ('subbed', 'dubbed')),
  lang_source    TEXT    CHECK (lang_source IN ('tracks', 'filename')),
  compat         TEXT    NOT NULL DEFAULT 'unknown'
                         CHECK (compat IN ('web', 'remux', 'device', 'vlc', 'unknown')),
  search_text    TEXT    NOT NULL,        -- النص المطبَّع مع الجذوع (انظر «البحث»)
  jf_etag        TEXT,                    -- Etag من Jellyfin لتخطي ما لم يتغير
  seen_run       INTEGER NOT NULL,        -- sync_runs.id لآخر مزامنة رأته
  updated_at     INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX titles_section_added  ON titles (section_id, added_at DESC);
CREATE INDEX titles_section_name   ON titles (section_id, sort_name);
CREATE INDEX titles_section_year   ON titles (section_id, year DESC);
CREATE INDEX titles_section_rating ON titles (section_id, rating DESC);
CREATE INDEX titles_added          ON titles (added_at DESC);
```

**الشارات** (FR-1001 إلى FR-1003) تُحسب عند المزامنة وتُخزَّن، إلا «جديد» فيُحسب عند الطلب من `added_at` و`badges.new_days`:

- **الجودة** (`quality`) من **عرض** الصورة لا ارتفاعها، لأن الأفلام المقصوصة (Letterbox) ارتفاعها أقل من فئتها: ≥3200 ← `4K`، ≥1800 ← `1080p`، ≥1200 ← `720p`، غير ذلك ← `SD`. للفيلم: أفضل نسخة. للمسلسل: الأكثر تكراراً بين حلقاته.
- **اللغة**: الترتيب في FR-1002. الأولوية للمدير، ثم القسم، ثم الملف:

  ```text
  الشارة الظاهرة = title_overrides.lang_badge          إن وُجدت
                 ← sections.lang_badge                إن لم تكن NULL
                 ← titles.lang_derived                (من المسارات ثم من اسم الملف)
  والقيمة 'none' في أي مستوى تعني «بلا شارة» وتوقف البحث.
  ```

  الاستنتاج من الملف: صوت عربي بجانب مسار صوت بلغة أخرى ← `dubbed`؛ ترجمة عربية نصية أو صورية بلا صوت عربي ← `subbed`. إن لم تحسم المسارات: كلمات في اسم الملف (`مدبلج`، `dubbed`، `مترجم`، `subbed`، `arabic sub`). **بيانات Jellyfin الوصفية لا تُستخدم** (لا العنوان الأصلي ولا `OriginalLanguage`): على المكتبة الحقيقية أخطأ الاثنان في أفلام عربية (عناوين دولية مثل Papicha، ولغة أصلية تتبع بلد الإنتاج أو مطابقة خاطئة). الفيلم المدبلج بمسار صوت عربي وحيد يأخذ شارته من قسمه أو من المدير.
- **التوافق** (`compat`)، أي ما يُتوقع من مسار التشغيل بصرف النظر عن الجهاز. يُستخدم لعلامة «يحتاج VLC» (FR-1003) وللإحصاءات (FR-009). القرار الفعلي لكل جهاز في `decide.ts` (T038):

  | القيمة | الشرط (للملف الأساسي) |
  |---|---|
  | `web` | حاوية `mp4` أو `m4v` أو `mov`، فيديو `h264` بعمق 8 بت، وصوت افتراضي `aac` أو `mp3` |
  | `remux` | فيديو `h264` بعمق 8 بت، والمشكلة في الحاوية أو الصوت فقط |
  | `device` | فيديو `hevc` (يشتغل على الآيفون وبعض أجهزة أندرويد) |
  | `vlc` | أي ترميز فيديو آخر (`mpeg4`، `msmpeg4*`، `rv*`، `wmv*`، `mpeg2video`، `vc1`، `flv1`...)، أو `h264` بعمق 10 بت |
  | `unknown` | Jellyfin لم يقرأ مسارات الملف بعد |

  للمسلسل: أسوأ قيمة بين حلقاته. علامة «يحتاج VLC» تظهر عند `vlc` فقط.

### `titles_fts`

فهرس البحث (FR-003، SC-010). محتواه عمود `search_text` من `titles` نفسه، والمحفزات تبقيه متزامناً.

```sql
CREATE VIRTUAL TABLE titles_fts USING fts5 (
  search_text,
  content = 'titles',
  content_rowid = 'id',
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3'
);

CREATE TRIGGER titles_fts_ai AFTER INSERT ON titles BEGIN
  INSERT INTO titles_fts (rowid, search_text) VALUES (new.id, new.search_text);
END;
CREATE TRIGGER titles_fts_ad AFTER DELETE ON titles BEGIN
  INSERT INTO titles_fts (titles_fts, rowid, search_text) VALUES ('delete', old.id, old.search_text);
END;
CREATE TRIGGER titles_fts_au AFTER UPDATE OF search_text ON titles BEGIN
  INSERT INTO titles_fts (titles_fts, rowid, search_text) VALUES ('delete', old.id, old.search_text);
  INSERT INTO titles_fts (rowid, search_text) VALUES (new.id, new.search_text);
END;
```

### `genres` و `title_genres`

التصنيفات كما يعطيها Jellyfin (غالباً بالإنجليزية من مصادر البيانات)، مع اسم عربي للعرض. يغذّي «اقترح لي سهرة» (FR-901) وفلتر القسم.

```sql
CREATE TABLE genres (
  id      INTEGER PRIMARY KEY,
  name    TEXT    NOT NULL UNIQUE COLLATE NOCASE,   -- كما في Jellyfin: Comedy
  label   TEXT,                                     -- للعرض: كوميدي. NULL = name
  suggest INTEGER NOT NULL DEFAULT 1 CHECK (suggest IN (0, 1))
) STRICT;

CREATE TABLE title_genres (
  title_id INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  genre_id INTEGER NOT NULL REFERENCES genres(id) ON DELETE CASCADE,
  PRIMARY KEY (title_id, genre_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX title_genres_genre ON title_genres (genre_id, title_id);
```

**التنظيف عند المزامنة** *(T058b، قرار المالك 2026-12-01)*: المزامنة على السيرفر أظهرت أختام المحلات في حقل التصنيف («ثري دي ماكس 775594833 شارع مازدا» على 1062 عملاً، و«انترنت امل الشعوب» على 101). لذلك (`backend/src/jellyfin/names.ts`، `genreNames`):

- **الصوت بلا تصنيفات إطلاقاً**: وسوم الملفات الصوتية للمحلات لا للتصنيف.
- الأفلام والمسلسلات والمقاطع: يُصلَّح ترميز التصنيف (كأسماء T058a)، ويُحذف ما كان نصاً ضائعاً أو ختماً (رقم هاتف، حساب، موقع، سنة مجردة) أو اسم محل بكلمة من كلماته كاملةً بعد التطبيع: انترنت، انترنيت، نت، تسجيلات، استوديو (بصيغها)، مؤسسة، محل، محلات، شبكة، `internet`، `studio`، `records`.
- التصنيف الواحد مرة واحدة لكل عمل بغض النظر عن حالة الأحرف.
- بعد كل مزامنة لم تفشل يُحذف من `genres` كل تصنيف لا يستخدمه أي عمل؛ إن عاد كُتب من جديد باسمه العربي الافتراضي. *(عند إضافة تعديل الأسماء من الإدارة: يُراجَع هذا الحذف حتى لا يضيع اسم عدّله المالك.)*

الأسماء العربية الأولية للتصنيفات الشائعة (Action، Comedy، Drama، Horror، Romance، Thriller، Animation، Family، Crime، Adventure، Documentary، History، War، Science Fiction، Fantasy، Mystery) تُكتب عند أول ظهور لكل تصنيف من جدول ثابت في الكود. تعديلها من الإدارة لاحقاً (خارج P1).

### `seasons`

```sql
CREATE TABLE seasons (
  id            INTEGER PRIMARY KEY,
  jf_id         TEXT    NOT NULL UNIQUE,   -- مشتق، لا من Jellyfin (T058c): md5 لمعرّف المسلسل ورقم الموسم
  title_id      INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  number        INTEGER,                 -- من الملفات (T058c)؛ 0 للحلقات الخاصة
  name          TEXT    NOT NULL,
  poster_tag    TEXT,
  episode_count INTEGER NOT NULL DEFAULT 0,
  seen_run      INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX seasons_title ON seasons (title_id, number);
```

### `episodes`

```sql
CREATE TABLE episodes (
  id         INTEGER PRIMARY KEY,
  jf_id      TEXT    NOT NULL UNIQUE,    -- معرّف أول ملف للحلقة في Jellyfin (MediaSource.Id، T058c)
  title_id   INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  season_id  INTEGER REFERENCES seasons(id) ON DELETE CASCADE,
  season_no  INTEGER,                    -- من اسم الملف أو مجلد الموسم، وإلا 1 (T058c)؛ NULL في مجموعة باسم مجلدها (القرار غ)
  number     INTEGER,                    -- من اسم الملف؛ NULL = بلا رقم
  number_end INTEGER,                    -- الملف المزدوج (011+012)
  name       TEXT    NOT NULL,
  overview   TEXT,
  runtime_s  INTEGER,
  image_tag  TEXT,
  added_at   INTEGER NOT NULL,
  sort_key   INTEGER NOT NULL,           -- ترتيب العرض داخل المسلسل: الموسم، الرقم، اسم الملف (T058c)
  seen_run   INTEGER NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX episodes_season ON episodes (season_id, sort_key);
CREATE INDEX episodes_title  ON episodes (title_id, sort_key);
```

**الحلقات من الملفات** *(T058c، الحل ب، قرار المالك 2026-12-01؛ `backend/src/jellyfin/episodes.ts`)*: Jellyfin 12.4 يدمج ملفات مجلد الموسم ذات الأسماء الرقمية في عنصر حلقة واحد بعدة نسخ، ويخطئ في أرقام الأسماء العربية. لذلك لا تُعتمد عناصر الحلقات ولا مواسم Jellyfin ولا أرقامها: كل ملف (`MediaSource`) تحت مجلد المسلسل نفسه حلقة، رقمها وموسمها من اسم الملف ثم من مجلد الموسم، واسمها «الحلقة N» (أو «الحلقتان N وM» للملف المزدوج، أو اسم الملف إن لم يكن فيه رقم). ملفان بالرقم نفسه **في المجلد نفسه** نسختان لحلقة واحدة (القرار غ، 2026-12-04: لا دمج بين مجلدين؛ المجلد غير المعروف مجموعة في `seasons` برقم ترتيب من 1000 واسمها اسمه؛ والمجلدات المرقّمة مواسم أو مجلد لكل حلقة). القواعد كاملة في `libraries-plan.md` (قسم «فكّ الحلقات»).

- `episodes.jf_id` معرّف أول ملف للحلقة، وبه يُطلب التشغيل (`POST /api/play/{id}`). الملف يُشغَّل بعنصر Jellyfin الذي يحمله (`media_files.jf_item_id`) مع `mediaSourceId`، كنسخ الأفلام.
- `seasons.jf_id` مشتق ثابت بين المزامنات (md5 لمعرّف المسلسل ورقم الموسم)، و`poster_tag` فارغ.
- `overview` و`image_tag` للحلقة فقط إن كان عنصرها في Jellyfin ملفاً واحداً معرّفه معرّف العنصر؛ في العنصر المدموج هما لملف آخر.
- ملفات العنصر التي ليست تحت مجلد المسلسل لا تُحسب له (المسلسل الواحد في مجلدي سنتين عنصران، وكل منهما يعيد حلقات المجلدين). **المسلسل الموزع على مجلدين** *(T058d، قرار المالك 2026-12-02: الخيار أ)*: Jellyfin 12.4 يُظهر لحساب البوابة عنصراً واحداً منهما يعيد ملفات المجلدين، حتى مع `EnableAutomaticSeriesGrouping: false` وبعد تحديث البيانات. لذلك في كل مزامنة كاملة لمكتبة أعاد فيها مسلسلٌ ملفات خارج مجلده، تطلب المزامنة قائمة مسلسلات المكتبة مرة واحدة بـ `JELLYFIN_ADMIN_API_KEY` (قراءة فقط، `JellyfinClient.adminSeries`)، وكل مسلسل يراه المفتاح ولا يراه حساب البوابة ويقع في مجلده بعض تلك الملفات يُكتب عنواناً بمعرّفه في Jellyfin وبوستره ووصفه، واسمه من مجلده، وحلقاته تلك الملفات بقواعد T058c. التشغيل كما هو بحساب البوابة (عناصر الحلقات نفسها مع `mediaSourceId`). المزامنة الجزئية لا تطلب القائمة ولا تحذف هذه العناوين. ما لم يأخذه أي عنوان يُذكر بعدده في رسالة المزامنة (`partial`)، وكذلك إن غاب المفتاح أو رفض Jellyfin القائمة. حدّه المعروف: إخفاء مسلسل عن حساب البوابة داخل Jellyfin لا تحترمه البوابة؛ الإخفاء من `/admin`.
- **اسم المسلسل اسم مجلده** بعد إصلاح الترميز (`folderTitle` في `names.ts`)، ولا يُحفظ اسمه من الإنترنت (`original_title`) ولا يدخل البحث.

`sort_key` يحدد «الحلقة التالية» (FR-601) و«قائمة الموسم» (FR-602): الحلقة التالية هي ذات أصغر `sort_key` أكبر من الحالية في نفس المسلسل، فتنتقل للموسم التالي وحدها.

### `media_files`

الخصائص التقنية لكل ملف قابل للتشغيل. منها يُحسب مسار التشغيل وسقف السرعة والشارات (FR-101، FR-204، FR-1001).

```sql
CREATE TABLE media_files (
  id              INTEGER PRIMARY KEY,
  jf_source_id    TEXT    NOT NULL UNIQUE,   -- MediaSourceInfo.Id
  jf_item_id      TEXT    NOT NULL,          -- العنصر القابل للتشغيل: فيلم أو حلقة أو مقطع
  title_id        INTEGER NOT NULL REFERENCES titles(id) ON DELETE CASCADE,
  episode_id      INTEGER REFERENCES episodes(id) ON DELETE CASCADE,
  version_index   INTEGER NOT NULL DEFAULT 0,  -- ترتيب النسخة إن كان للعمل أكثر من ملف
  file_name       TEXT    NOT NULL,          -- اسم الملف فقط، للشارات وللتشخيص
  nas_path        TEXT,                      -- المسار الكامل كما يراه Jellyfin (د2)؛ لا يُرسل للمشترك أبداً
  container       TEXT,                      -- اسم واحد موحَّد: mp4 | mkv | avi | rm | rmvb | flv | mpeg | ...
  size            INTEGER,
  bitrate         INTEGER,                   -- بت/ث
  duration_s      INTEGER,
  video_codec     TEXT,
  video_profile   TEXT,
  width           INTEGER,
  height          INTEGER,
  bit_depth       INTEGER,
  video_range     TEXT,                      -- SDR | HDR10 | DOVI | ...
  interlaced      INTEGER NOT NULL DEFAULT 0 CHECK (interlaced IN (0, 1)),
  audio_tracks    TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(audio_tracks)),
  subtitle_tracks TEXT    NOT NULL DEFAULT '[]' CHECK (json_valid(subtitle_tracks)),
  streams_known   INTEGER NOT NULL DEFAULT 1 CHECK (streams_known IN (0, 1)),
  quality         TEXT    CHECK (quality IN ('4K', '1080p', '720p', 'SD')),
  compat          TEXT    NOT NULL DEFAULT 'unknown'
                          CHECK (compat IN ('web', 'remux', 'device', 'vlc', 'unknown')),
  seen_run        INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX media_files_item    ON media_files (jf_item_id, version_index);
CREATE INDEX media_files_title   ON media_files (title_id);
CREATE INDEX media_files_episode ON media_files (episode_id);
```

**شكل `audio_tracks`** (مرتبة كما في الملف):

```json
[{ "index": 1, "codec": "ac3", "channels": 6, "lang": "ara", "title": "Arabic 5.1", "default": true }]
```

**شكل `subtitle_tracks`**:

```json
[{ "index": 3, "codec": "subrip", "lang": "ara", "title": "", "text": true, "external": false, "forced": false, "default": true }]
```

`index` هو رقم المسار عند Jellyfin، ويُستخدم كما هو في روابط الترجمة واختيار الصوت.

**`nas_path` وما يُبنى عليه**: Jellyfin يعطي مسار الملف في حقل `Path` بالشكل `\\192.168.50.233\sa7-02\الافلام\...\film.mkv`. الخلفية تحوله عند الطلب (لا عند التخزين) إلى مسار Nginx الداخلي `/_nas/sa7-02/الافلام/.../film.mkv` (العقد §5.3). إن كان `NULL` (Jellyfin لم يعطه، أو الملف ليس على الـ NAS) يُقدَّم الملف من Jellyfin عبر `/_jf/`. **تحقق (2026-12-01)**: حساب `sa7-portal` يستلم `Path` (`research.md`، R11)، فلا حاجة للمفتاح الإداري في المزامنة.

### `title_overrides`

تصحيحات المدير لعمل بعينه (FR-1002، FR-1203). مرتبطة بمعرّف Jellyfin نصاً (د5).

```sql
CREATE TABLE title_overrides (
  title_jf_id   TEXT    PRIMARY KEY,
  lang_badge    TEXT    CHECK (lang_badge IN ('subbed', 'dubbed', 'none')),  -- NULL = لا تصحيح
  hidden        INTEGER NOT NULL DEFAULT 0 CHECK (hidden IN (0, 1)),
  hidden_until  INTEGER,                 -- إخفاء مؤقت من شاشة البلاغات
  hidden_reason TEXT,
  updated_at    INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT, WITHOUT ROWID;
```

العمل ظاهر للمشترك إذا: قسمه `active`، و`hidden = 0`، و(`hidden_until` فارغ أو مضى وقته).

## الإدارة والحماية

### `admin_users`

```sql
CREATE TABLE admin_users (
  id              INTEGER PRIMARY KEY,
  username        TEXT    NOT NULL UNIQUE COLLATE NOCASE,
  password_hash   TEXT    NOT NULL,      -- scrypt$N$r$p$<salt base64>$<hash base64>
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until    INTEGER,
  last_login_at   INTEGER,
  created_at      INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at      INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
```

- كلمة المرور تُعيَّن فقط بأداة سطر الأوامر `set-password` على السيرفر (T067)، لا من الويب.
- التجزئة: `scrypt` من مكتبة Node المدمجة، N=2^15، r=8، p=1، ملح 16 بايت، ناتج 32 بايت.
- القفل (FR-010): 5 محاولات فاشلة متتالية تقفل الحساب 15 دقيقة. الدخول الناجح يصفّر العداد.

### `admin_sessions`

```sql
CREATE TABLE admin_sessions (
  id_hash      TEXT    PRIMARY KEY,      -- sha256 للرمز؛ الرمز نفسه في الكوكي فقط
  user_id      INTEGER NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  created_at   INTEGER NOT NULL DEFAULT (unixepoch()),
  last_seen_at INTEGER NOT NULL DEFAULT (unixepoch()),
  expires_at   INTEGER NOT NULL,         -- created_at + 7 أيام
  ip           TEXT    NOT NULL,
  user_agent   TEXT
) STRICT, WITHOUT ROWID;
CREATE INDEX admin_sessions_user ON admin_sessions (user_id);
```

الجلسة تنتهي عند `expires_at` أو بعد 12 ساعة بلا نشاط. القاعدة لا تحفظ الرمز نفسه، فنسخة من القاعدة لا تكفي للدخول.

### `blocked_log`

المحاولات المرفوضة على مسارات البث والتنزيل (FR-208)، مجمّعة لكل يوم وعنوان وسبب حتى لا يكبر الجدول مع برنامج يكرر الطلب آلاف المرات.

```sql
CREATE TABLE blocked_log (
  id          INTEGER PRIMARY KEY,
  day         TEXT    NOT NULL,          -- YYYY-MM-DD بتوقيت اليمن
  ip          TEXT    NOT NULL,          -- العنوان الحقيقي: المدير يحتاجه ليتصرف
  reason      TEXT    NOT NULL CHECK (reason IN (
                'blocked_agent', 'bad_grant', 'expired', 'ip_mismatch', 'maintenance', 'not_found')),
  count       INTEGER NOT NULL DEFAULT 1,
  first_at    INTEGER NOT NULL,
  last_at     INTEGER NOT NULL,
  user_agent  TEXT,                      -- آخر User-Agent، أول 200 حرف
  sample_path TEXT,                      -- آخر مسار طُلب، بلا الإذن (أول 200 حرف)
  UNIQUE (day, ip, reason)
) STRICT;
CREATE INDEX blocked_log_last ON blocked_log (last_at DESC);
```

الكتابة: `INSERT ... ON CONFLICT (day, ip, reason) DO UPDATE SET count = count + 1, last_at = ..., user_agent = ..., sample_path = ...`. الحذف بعد 30 يوماً.

رفض Nginx لتجاوز حد الاتصالات (429) لا يمر على الخلفية فلا يظهر هنا؛ يظهر في سجل Nginx ويُلخَّص في لوحة الإحصاءات (T113).

---

# 002_live — البث المباشر (T079)

```sql
CREATE TABLE channel_groups (
  id         INTEGER PRIMARY KEY,
  name       TEXT    NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0
) STRICT;
INSERT INTO channel_groups (name, sort_order) VALUES ('رياضة', 1), ('أخبار', 2), ('أطفال', 3), ('منوعات', 4);

CREATE TABLE channels (
  id          INTEGER PRIMARY KEY,
  name        TEXT    NOT NULL,
  logo_file   TEXT,                      -- اسم ملف في data\logos\ (يرفعه المدير)
  group_id    INTEGER REFERENCES channel_groups(id) ON DELETE SET NULL,
  source_type TEXT    NOT NULL CHECK (source_type IN ('local', 'url')),
  source      TEXT    NOT NULL,          -- local: اسم ملف القائمة مثل live1.m3u8 ؛ url: رابط HLS كامل
  sort_order  INTEGER NOT NULL DEFAULT 0,
  visible     INTEGER NOT NULL DEFAULT 1 CHECK (visible IN (0, 1)),
  created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK (source_type <> 'local' OR (source GLOB '*.m3u8' AND source NOT GLOB '*[/\]*' AND source NOT GLOB '*..*'))
) STRICT;
CREATE INDEX channels_group ON channels (group_id, sort_order);

CREATE TABLE channel_health (
  channel_id     INTEGER PRIMARY KEY REFERENCES channels(id) ON DELETE CASCADE,
  status         TEXT    NOT NULL DEFAULT 'unknown' CHECK (status IN ('ok', 'stalled', 'missing', 'unknown')),
  media_sequence INTEGER,                -- آخر #EXT-X-MEDIA-SEQUENCE رآه الفاحص
  last_change_at INTEGER,                -- متى تقدّم الرقم آخر مرة
  checked_at     INTEGER,
  fail_count     INTEGER NOT NULL DEFAULT 0,
  alert_open     INTEGER NOT NULL DEFAULT 0 CHECK (alert_open IN (0, 1))   -- يظهر في عدادات /admin
) STRICT;
```

- `source` المحلي اسم ملف فقط، والقيد يمنع أي مسار (`/` أو `\` أو `..`)، لأن المجلد نفسه إعداد `live.dir`.
- الفاحص (FR-1404، كل 60 ثانية): `media_sequence` لم يتقدم في فحصين متتاليين ← `stalled` و`alert_open = 1`. الملف غير موجود ← `missing`. أول تقدّم بعدها ← `ok`، ويبقى التنبيه مفتوحاً حتى يراه المدير.
- *(T080)* `media_sequence` هو العلامة التي تتحرك والقناة تعمل: رقم `#EXT-X-MEDIA-SEQUENCE`، أو ثانية آخر كتابة للملف إن خلت القائمة منه. يصير `NULL` حين يغيب الملف، فلا يُقارَن ما بعد عودته بما قبل غيابه. `fail_count` عدد النظرات المتتالية بلا تقدّم. القنوات ذات الرابط الخارجي لا صف لها هنا. تغيير مصدر القناة يحذف صفها (T079).

---

# 003_community — الإعلانات والطلبات والبلاغات (T094–T096)

```sql
CREATE TABLE announcements (
  id         INTEGER PRIMARY KEY,
  kind       TEXT    NOT NULL CHECK (kind IN ('offer', 'news', 'maintenance')),
  text       TEXT    NOT NULL CHECK (length(text) BETWEEN 1 AND 300),
  link_url   TEXT,                       -- مسار داخلي (/title/...) أو رابط http
  starts_at  INTEGER NOT NULL,
  ends_at    INTEGER,                    -- NULL = حتى يُوقف
  sort_order INTEGER NOT NULL DEFAULT 0,
  active     INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX announcements_window ON announcements (active, starts_at, ends_at);
```

إغلاق المشترك للإعلان يُحفظ على جهازه بالزوج (`id`، `updated_at`)، فتعديل نص الإعلان يعيد إظهاره. إعلان `maintenance` لا يُغلق (FR-1302).

```sql
CREATE TABLE requests (
  id                 INTEGER PRIMARY KEY,
  title_text         TEXT    NOT NULL,   -- كما كتبه أول طالب
  title_key          TEXT    NOT NULL,   -- النص المطبَّع بالجذوع، مرتّب الكلمات؛ مفتاح الدمج
  kind               TEXT    NOT NULL CHECK (kind IN ('movie', 'series', 'other')),
  status             TEXT    NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'in_progress', 'done', 'rejected')),
  votes              INTEGER NOT NULL DEFAULT 1,       -- عدد الأجهزة المختلفة (يُحدَّث مع request_votes)
  linked_title_jf_id TEXT,               -- العمل بعد توفيره (د5)
  merged_into        INTEGER REFERENCES requests(id) ON DELETE SET NULL,
  admin_note         TEXT,
  created_at         INTEGER NOT NULL DEFAULT (unixepoch()),
  updated_at         INTEGER NOT NULL DEFAULT (unixepoch()),
  last_vote_at       INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE UNIQUE INDEX requests_open_key ON requests (title_key, kind) WHERE status IN ('new', 'in_progress') AND merged_into IS NULL;
CREATE INDEX requests_queue ON requests (status, votes DESC, last_vote_at DESC);

CREATE TABLE request_votes (
  id          INTEGER PRIMARY KEY,
  request_id  INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
  client_hash TEXT    NOT NULL,
  note        TEXT,
  created_at  INTEGER NOT NULL DEFAULT (unixepoch()),
  UNIQUE (request_id, client_hash)
) STRICT;
CREATE INDEX request_votes_client ON request_votes (client_hash, created_at);
```

- **الدمج التلقائي** (FR-1102): طلب جديد بنفس `title_key` ونوعه وحالته مفتوحة يضيف صوتاً للطلب الموجود. الطلبات المتقاربة غير المتطابقة يدمجها المدير يدوياً (`merged_into`).
- **الحد اليومي**: عدد صفوف `request_votes` لنفس `client_hash` منذ منتصف الليل بتوقيت اليمن. الزائد يُتجاهل بصمت.
- **«طلباتي»** (FR-1104): الجهاز يحفظ أرقام طلباته ويسأل عن حالتها. لا نعتمد على العنوان لأنه قد يتغير.

```sql
CREATE TABLE reports (
  id              INTEGER PRIMARY KEY,
  title_jf_id     TEXT    NOT NULL,      -- (د5)
  episode_jf_id   TEXT,
  jf_source_id    TEXT,                  -- الملف الذي كان يعمل
  kind            TEXT    NOT NULL CHECK (kind IN ('no_audio', 'subtitles', 'not_playing', 'stutter', 'wrong_file', 'other')),
  note            TEXT    CHECK (note IS NULL OR length(note) <= 500),
  device          TEXT    NOT NULL CHECK (device IN ('android', 'ios', 'desktop', 'other')),
  route           TEXT    CHECK (route IN ('a', 'b', 'c')),
  tech            TEXT    NOT NULL DEFAULT '{}' CHECK (json_valid(tech)),  -- لقطة: الحاوية والترميزات ووكيل المستخدم
  client_hash     TEXT    NOT NULL,
  status          TEXT    NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  created_at      INTEGER NOT NULL DEFAULT (unixepoch()),
  resolved_at     INTEGER
) STRICT;
CREATE INDEX reports_open   ON reports (status, title_jf_id, created_at DESC);
CREATE INDEX reports_client ON reports (client_hash, created_at);
```

- `tech` تملؤه الخلفية من `media_files` لحظة البلاغ (FR-1202)، فيبقى صحيحاً حتى لو تغيّر الملف بعدها.
- شاشة الإدارة تجمّع حسب `title_jf_id` (FR-1203). «تم الحل» يغلق كل البلاغات المفتوحة للعمل.
- البلاغات المغلقة تُحذف بعد 180 يوماً.

---

# 004_matches — المباريات (T100)

```sql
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
```

القناة الظاهرة للمباراة = `channel_override_id` إن وُجد (و`0` بلا قناة)، وإلا قناة قواعد بطولتها (`match_rules`) **محسوبة عند كل قراءة** من القواعد والقنوات الحالية، فتعديل قاعدة أو إخفاء قناة يظهر فوراً حتى للمباريات اليدوية التي لا يعيد أحد جلبها (قرار x1، T100، اعتمده المالك 2026-12-03). بقية قرارات T100 (x2–x8) في العقد §3.12. المباريات الأقدم من 7 أيام تُحذف (`db/housekeeping.ts`).

*(T099، قرارات t1–t7 اعتمدها المالك 2026-12-03)* التوقيت والقناة والأسماء (`backend/src/matches/`):

| | القرار |
|---|---|
| t1 | توقيت المصدر بلا منطقة زمنية (`Z` أو `+hh:mm`)، أو بتاريخ غير موجود (30 فبراير)، يُرفض: المباراة تُتخطى ويُسجَّل الخطأ. |
| t2 | «اليوم» هو يوم اليمن (UTC+3 طوال السنة): من 21:00 UTC إلى 21:00 UTC. تظهر كل مباريات اليوم بأي حالة (لم تبدأ، جارية، انتهت، مؤجلة، ملغاة). |
| t3 | مباراة بدأت أمس وما زالت `live` بعد منتصف الليل تبقى في كارت اليوم حتى 4 ساعات من بدايتها، ثم تختفي ولو لم يحدّثها المصدر. |
| t4 | قواعد البطولة النشطة وحدها؛ الأعلى `priority` أولاً، وعند التساوي الأقدم (أصغر `id`). |
| t5 | قاعدة قناتها محذوفة أو مخفية تُتخطى إلى التالية. التعديل اليدوي إلى قناة محذوفة أو مخفية يرجع إلى قناة القاعدة، وإن لم تصلح فالمباراة بلا قناة (`channelId: null`). |
| t6 | `channel_override_id = 0` معناه «بلا قناة» مهما قالت القواعد؛ `NULL` معناه لا تعديل. |
| t7 | القاموس يتجاهل حالة الأحرف في كل اللغات والمسافات الزائدة (`nameKey`)، ولا يتجاهل العلامات (Atletico ليست Atlético). الترجمة الفارغة ليست ترجمة، والفرق منفصلة عن البطولات. ولأن `NOCASE` في SQLite لا يطوي إلا A–Z، تفحص مسارات الإدارة (T101) التكرار بـ`nameKey`. |

*(T140، FR-1620، القرار ق-16؛ اعتمد المالك البنود الخمسة وملاحظتيه 2026-12-15، 15:25)* موثوقية مباريات المصدر. السبب: أيام الأسبوع القادم كانت فارغة لأن الجلب لا يطلب إلا أمس واليوم، ومباريات 14 ديسمبر بقيت «لم تبدأ» والجلب «ناجح».

| | القرار | الحالة |
|---|---|---|
| ق-16.1 | **النافذة:** من أمس إلى نهاية اليوم السابع بتوقيت اليمن، واليوم أولها (`DAYS_AHEAD`)، بطلب واحد. `dateTo` نفسه لا يدخل في رد المصدر (ملاحظات إصدار v4)، فهو اليوم التالي لآخر يوم مطلوب. مثال يوم 15 ديسمبر: `12-13` إلى `12-22`. | T140.1 |
| ق-16.2 | **لا رجوع في الحالة:** مباراة جارية أو منتهية لا تعود «لم تبدأ» من المصدر ما لم يتغير موعدها. | T140.2 |
| ق-16.3 | **المتأخرة:** بعد 3 ساعات من موعدها بلا نهاية من المصدر («لم تبدأ» أو «جارية») تظهر «بانتظار النتيجة» مع تنبيه في اللوحة، ولا تبقى «جارية» عند المشترك. | T140.2 |
| ق-16.4 | **نتيجة المالك مقفلة:** يُدخل نتيجة المباراة المتأخرة يدوياً، فلا يغيّرها جلب لاحق ولا يعيدها إلى «لم تبدأ» أو «جارية». إن أعطى المصدر بعدها نتيجة مختلفة فتنبيه في اللوحة وحده، بلا استبدال. | T140.2 |
| ق-16.5 | **«آخر جلب ناجح»** يظهر معه عدد ما جُلب وما تُرك. | T140.3 |
| ق-16.6 | **الحذف (تعديل x5):** لا تُحذف مباراة لأن القائمة فارغة، ولا لأن حالتها غير مفهومة. | T140.3 |
| ق-16.7 | **الحالة غير المفهومة** تُكتب في السجل برقم المباراة وفريقيها ونص الحالة كما وصل. | T140.3 |

التفصيل (ق-16.8 إلى ق-16.14) والأعمدة في قسم `022_match_source`.

---

# 005_stats — المشاهدات والمختارات (T104، T106)

```sql
CREATE TABLE view_events (
  id            INTEGER PRIMARY KEY,
  title_jf_id   TEXT    NOT NULL,        -- المسلسل لا الحلقة: يُحسب عملاً واحداً (FR-801)
  episode_jf_id TEXT,
  section_id    INTEGER,
  client_hash   TEXT    NOT NULL,        -- العنوان مموّهاً (FR-803)
  device        TEXT    NOT NULL CHECK (device IN ('android', 'ios', 'desktop', 'other')),
  route         TEXT    NOT NULL CHECK (route IN ('a', 'b', 'c')),
  started_at    INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX view_events_time  ON view_events (started_at);
CREATE INDEX view_events_title ON view_events (title_jf_id, started_at);

CREATE TABLE live_views (
  id          INTEGER PRIMARY KEY,
  channel_id  INTEGER NOT NULL,          -- بلا REFERENCES: حذف القناة لا يمحو مشاهداتها من الإحصاءات
  client_hash TEXT    NOT NULL,
  device      TEXT    NOT NULL CHECK (device IN ('android', 'ios', 'desktop', 'other')),
  started_at  INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
CREATE INDEX live_views_time    ON live_views (started_at);
CREATE INDEX live_views_channel ON live_views (channel_id, started_at);

CREATE TABLE picks (
  id          INTEGER PRIMARY KEY,
  title_jf_id TEXT    NOT NULL UNIQUE,
  note        TEXT,
  sort_order  INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  created_at  INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;
```

- **متى يُسجَّل الحدث**: عند `POST /api/play` الناجح، مرة واحدة لكل (`client_hash`، `title_jf_id`) كل 30 دقيقة، حتى لا يُحسب التقديم وإعادة المحاولة مشاهدات جديدة. (التفاصيل في العقد §3.9.)
- **`live_views`** *(T104)*: مشاهدات البث المباشر من `POST /api/events/view` (العقد §3.12)، مرة لكل (`client_hash`، `channel_id`) كل 30 دقيقة. جدول مستقل لأن القناة ليست عملاً ولا مسار تشغيل لها، فلا تدخل «الأكثر مشاهدة» ولا الاقتراح، وتقرؤها لوحة الإحصاءات (T113) وحدها.
*(T104، قرارات d1–d7 اعتمدها المالك 2026-12-03)* تسجيل المشاهدات (`backend/src/stats/views.ts`؛ المساران في العقد §3.9 و§3.12):

| | القرار |
|---|---|
| d1 | الحدث يُسجَّل عند الرد الناجح (`200`) وحده، بعد كل الفحوص. الأخطاء (غير موجود، مخفي، ملف مفقود، الـNAS متوقف، الصيانة، تجاوز الحد) لا تُسجَّل، وتعذّر كتابة الحدث لا يمنع التشغيل. |
| d2 | الثلاثون دقيقة تُحسب من الحدث المسجَّل لا من آخر طلب: مشاهدة ثلاث ساعات متصلة تترك نحو 6 أحداث. لذلك كل قراءة تعدّ **الأجهزة** (`COUNT(DISTINCT client_hash)`) لا الأحداث، في «الأكثر مشاهدة» وفي لوحة الإحصاءات (T113). |
| d3 | المسلسل عمل واحد (FR-801، وأكّده المالك): الحلقة تُسجَّل باسم مسلسلها، والحلقة التالية خلال 30 دقيقة ليست مشاهدة جديدة، و`episode_jf_id` يحفظ الحلقة التي بدأ بها الحدث. |
| d4 | «افتح في VLC» (المسار ج) مشاهدة أيضاً. `device` هو ما يعلنه المتصفح في `caps.device`. |
| d5 | مشاهدات البث في جدول مستقل `live_views`: القناة ليست عملاً ولا مسار تشغيل لها، فلا تدخل «الأكثر مشاهدة» ولا الاقتراح، وتقرؤها لوحة الإحصاءات وحدها. القناة المخفية لا تُحسب، وحذف قناة لا يمحو مشاهداتها السابقة. |
| d6 | صفحة القناة ترسل الحدث عند أول تشغيل للصورة، وعند فتح VLC من الجوال، وعند نسخ الرابط على الحاسوب. عرض الرابط وحده، والإيقاف المؤقت، و«حاول مرة أخرى» ليست مشاهدات جديدة. |
| d7 | `POST /api/events/view` يرد `204` سُجِّلت المشاهدة أم لا، و`422` على جسم خاطئ، بحد 300 في الدقيقة للعنوان، و`503` فقط إذا أُغلقت القنوات مع الصيانة. |

- **«الأكثر مشاهدة»**: `COUNT(DISTINCT client_hash)` لكل `title_jf_id` في آخر 24 ساعة، مع استبعاد الأقسام `trending_excluded`، ولا يظهر الصف تحت `trending.min_devices`.
- **الحذف**: ما تجاوز 30 يوماً، في المهمة الليلية (FR-803).
- **«المشاهدون الآن»** (FR-009) لا تُقرأ من هنا. تُحسب من الذاكرة: العملاء الذين طلبوا `/s/` خلال آخر دقيقتين، ومن له طلب ملف لم يكتب Nginx في سجله أنه انتهى (T113، القرار ن1 في العقد §6.7).

---

# 006_downloads — إذن تحميل الفيديوهات (T109)

*(أُعيدت كتابته بقرار المالك 2026-12-03. كان هنا فهرس «مركز التحميل»: `download_roots` و`download_dirs` و`download_files` و`download_files_fts`؛ أُلغيت كلها ولم تُنشأ قط. الترحيل يُكتب مع T109 من هذا القسم كما هو.)*

```sql
-- القسم الرئيسي (التبويب): التحميل مفعّل أو موقوف لكل ما تحته
ALTER TABLE tabs ADD COLUMN download INTEGER NOT NULL DEFAULT 0 CHECK (download IN (0, 1));

-- القسم الفرعي: يتبع القسم الرئيسي / مفعّل / مخفي
ALTER TABLE sections ADD COLUMN download TEXT NOT NULL DEFAULT 'inherit'
  CHECK (download IN ('inherit', 'on', 'off'));

-- الفيديو (الفيلم أو المقطع أو الصوت، أو المسلسل كله): يتبع الفرع / مفعّل / مخفي
ALTER TABLE title_overrides ADD COLUMN download TEXT NOT NULL DEFAULT 'inherit'
  CHECK (download IN ('inherit', 'on', 'off'));

-- حلقة بعينها: صف فقط حين تخالف مسلسلها في الإذن أو في السرعة (لا صف = تتبع المسلسل فيهما)
CREATE TABLE episode_overrides (
  episode_jf_id       TEXT    PRIMARY KEY,
  download            TEXT    NOT NULL DEFAULT 'inherit' CHECK (download IN ('inherit', 'on', 'off')),
  download_rate_mode  TEXT    NOT NULL DEFAULT 'inherit' CHECK (download_rate_mode IN ('inherit', 'fixed', 'ratio')),
  download_rate_value REAL,
  updated_at          INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK (
    (download_rate_mode = 'inherit' AND download_rate_value IS NULL) OR
    (download_rate_mode = 'fixed' AND download_rate_value IS NOT NULL AND download_rate_value BETWEEN 0 AND 100) OR
    (download_rate_mode = 'ratio' AND download_rate_value IS NOT NULL AND download_rate_value BETWEEN 5 AND 200)),
  CHECK (download <> 'inherit' OR download_rate_mode <> 'inherit')
) STRICT, WITHOUT ROWID;

-- سياسة سرعة التحميل على المستويات نفسها: يتبع الأعلى / سرعة ثابتة (ميجابايت/ث، 0 بلا حد) / نسبة من مدة الفيديو (%)
ALTER TABLE tabs ADD COLUMN download_rate_mode TEXT NOT NULL DEFAULT 'inherit'
  CHECK (download_rate_mode IN ('inherit', 'fixed', 'ratio'));
ALTER TABLE tabs ADD COLUMN download_rate_value REAL CHECK (
  (download_rate_mode = 'inherit' AND download_rate_value IS NULL) OR
  (download_rate_mode = 'fixed' AND download_rate_value IS NOT NULL AND download_rate_value BETWEEN 0 AND 100) OR
  (download_rate_mode = 'ratio' AND download_rate_value IS NOT NULL AND download_rate_value BETWEEN 5 AND 200));
ALTER TABLE sections ADD COLUMN download_rate_mode TEXT NOT NULL DEFAULT 'inherit'
  CHECK (download_rate_mode IN ('inherit', 'fixed', 'ratio'));
ALTER TABLE sections ADD COLUMN download_rate_value REAL CHECK (
  (download_rate_mode = 'inherit' AND download_rate_value IS NULL) OR
  (download_rate_mode = 'fixed' AND download_rate_value IS NOT NULL AND download_rate_value BETWEEN 0 AND 100) OR
  (download_rate_mode = 'ratio' AND download_rate_value IS NOT NULL AND download_rate_value BETWEEN 5 AND 200));
ALTER TABLE title_overrides ADD COLUMN download_rate_mode TEXT NOT NULL DEFAULT 'inherit'
  CHECK (download_rate_mode IN ('inherit', 'fixed', 'ratio'));
ALTER TABLE title_overrides ADD COLUMN download_rate_value REAL CHECK (
  (download_rate_mode = 'inherit' AND download_rate_value IS NULL) OR
  (download_rate_mode = 'fixed' AND download_rate_value IS NOT NULL AND download_rate_value BETWEEN 0 AND 100) OR
  (download_rate_mode = 'ratio' AND download_rate_value IS NOT NULL AND download_rate_value BETWEEN 5 AND 200));
```

**هل يُحمَّل هذا الفيديو؟** أول قيمة غير «يتبع» من الأخص إلى الأعم (`backend/src/downloads/permission.ts`، T109):

```text
الحلقة (episode_overrides.download)
  ← العمل (title_overrides.download)
    ← القسم الفرعي (sections.download)
      ← القسم الرئيسي (tabs.download للتبويب tab_id؛ قسم بلا تبويب = موقوف)
```

وفوق ذلك شرطان لا يتجاوزهما أي إعداد: العمل ظاهر للمشترك (قسمه `active` وليس مخفياً، كقاعدة `title_overrides` أعلاه)، وللملف مسار على الـ NAS يقرؤه Nginx (`media_files.nas_path`). فما لا يراه المشترك لا يحمّله.

| التبويب | القسم | العمل | الحلقة | النتيجة |
|---|---|---|---|---|
| موقوف | يتبع | يتبع | — | لا زر |
| مفعّل | يتبع | يتبع | — | زر |
| مفعّل | مخفي | يتبع | — | لا زر |
| موقوف | مخفي | مفعّل | — | زر لهذا العمل وحده |
| مفعّل | يتبع | مخفي | مفعّل | زر لهذه الحلقة وحدها |
| موقوف | مفعّل | يتبع | مخفي | زر لكل حلقات المسلسل إلا هذه |

- **الافتراضي موقوف في كل مكان**: الترحيل لا يفعّل شيئاً، فالنشر لا يغيّر ما يراه المشترك حتى يفعّل المدير تبويباً أو قسماً أو عملاً.
- `title_overrides` و`episode_overrides` مرتبطان بمعرّف Jellyfin نصاً (د5)، فيبقى الإعداد بعد إعادة الفهرسة. صف `title_overrides` يُحذف حين لا يبقى فيه تصحيح: لا شارة ولا إخفاء **ولا إعداد تحميل**.
- كل تغيير في أي مستوى يغيّر بصمة الفهرس (ETag، العقد §1.4)، فيظهر الزر أو يختفي على الجوال خلال ثانيتين من الحفظ.
- لا جدول للتحميلات نفسها ولا لفهرس ملفات: الملف المحمَّل هو ملف العمل في `media_files`، والرابط إذن موقّع من النوع `d` (العقد §4).
- صف `episode_overrides` يُحذف حين تعود الحلقة تتبع مسلسلها في الإذن والسرعة معاً، وصف `title_overrides` يبقى ما دام فيه سياسة سرعة.

**بأي سرعة يُحمَّل؟** *(تفصيل المالك 2026-12-03)* سياسة السرعة تُختار على المستويات نفسها، وفوقها الإعداد العام، وكل مستوى أدنى «يتبع الأعلى» افتراضياً ويمكن تجاوزه بقيمة خاصة. أول سياسة غير «يتبع» من الأخص إلى الأعم (`backend/src/downloads/rate.ts`، T110):

```text
الحلقة (episode_overrides)
  ← العمل (title_overrides)
    ← القسم الفرعي (sections)
      ← القسم الرئيسي (tabs)
        ← الإعداد العام (dl.rate_mode مع dl.rate_mbps أو dl.rate_percent)
```

| السياسة | `download_rate_mode` | `download_rate_value` | المعنى |
|---|---|---|---|
| يتبع الأعلى | `inherit` | `NULL` | الافتراضي في التبويب والقسم والعمل والحلقة. غير متاح في الإعداد العام. |
| سرعة ثابتة | `fixed` | ميجابايت/ث: `0` أو 0.1–100 | حد أقصى ثابت؛ `0` بلا حد. الافتراضي العام 1 ميجابايت/ث. |
| نسبة من مدة الفيديو (ذكي) | `ratio` | نسبة مئوية: 5–200 | زمن التحميل = هذه النسبة من مدة الفيديو. أزرار سريعة في الإدارة: 100 و50 و30 و25 و20، مع أي نسبة أخرى في المدى. |

الحساب عند كل طلب تحميل، من ملف الطلب نفسه (`media_files.size` و`media_files.duration_s`):

```text
ثابتة:  budget = القيمة × 1,048,576                                   ← بايت/ث؛ القيمة 0 = بلا حد
نسبة:   budget = size ÷ (duration_s × (النسبة ÷ 100))                 ← بايت/ث
        إن لم تُعرف المدة أو الحجم (NULL أو 0): budget = dl.rate_mbps × 1,048,576  (السرعة الثابتة العامة)
        وإلا: budget = min(budget، dl.ratio_max_mbps × 1,048,576)      ← سقف وضع النسبة (ر1)؛ 0 = بلا سقف
للاتصال: rate = max(budget ÷ dl.conn_per_client، 102,400)             ← الحد الأدنى للأمان 100 كيلوبايت/ث
        بلا حد: rate = 0 (لا قسمة ولا حد أدنى)
X-Accel-Limit-Rate: rate
```

| مثال | السياسة | الحساب | السرعة | زمن التحميل |
|---|---|---|---|---|
| فيلم ساعتان، 1.5 جيجابايت | نسبة 50% | 1,610,612,736 ÷ (7200 × 0.5) | 447,392 بايت/ث ≈ 0.43 ميجابايت/ث | ساعة |
| الفيلم نفسه | نسبة 25% | ÷ (7200 × 0.25) | ≈ 0.85 ميجابايت/ث | نصف ساعة |
| حلقة 45 دقيقة، 300 ميجابايت | نسبة 100% | 314,572,800 ÷ 2700 | ≈ 114 كيلوبايت/ث | 45 دقيقة |
| مقطع 4 دقائق، 20 ميجابايت | نسبة 200% | 20,971,520 ÷ (240 × 2) ≈ 43 كيلوبايت/ث | يُرفع إلى الحد الأدنى: 100 كيلوبايت/ث | نحو 3.5 دقيقة |
| ملف صوتي بلا مدة مسجلة | نسبة 50% | لا مدة | السرعة الثابتة العامة (1 ميجابايت/ث افتراضياً) | — |
| فيلم 4K ساعتان، 20 جيجابايت | نسبة 20% | 21,474,836,480 ÷ 1440 ≈ 14.2 ميجابايت/ث | يُنزَّل إلى السقف: 4 ميجابايت/ث (`dl.ratio_max_mbps`) | نحو 85 دقيقة |
| الفيلم نفسه والسقف `0` | نسبة 20% | 21,474,836,480 ÷ 1440 | 14,913,080 بايت/ث ≈ 14.2 ميجابايت/ث | 24 دقيقة |
| الفيلم الأول (1.5 جيجابايت) مع `dl.conn_per_client = 2` | نسبة 50% | 447,392 ÷ 2 | 223,696 بايت/ث لكل اتصال | ساعتان للتحميل الواحد |
| أي ملف | ثابتة 2 ميجابايت/ث | 2 × 1,048,576 | 2,097,152 بايت/ث | الحجم ÷ السرعة |
| أي ملف | ثابتة 0 | — | بلا حد (`X-Accel-Limit-Rate: 0`) | — |

- السياسة مستقلة عن الإذن: قسم التحميل فيه «مخفي» قد يحمل سياسة سرعة، وتسري على ما فُعِّل داخله منفرداً.
- السرعة تُحسب عند كل طلب على `/dl/` لا عند إصدار الرابط، فتغيير السياسة في أي مستوى يسري من الطلب التالي (ومنه الاستكمال) بلا إعادة تحميل Nginx. والاتصال المفتوح يكمل بسرعته.
- سياسة السرعة ليست جزءاً من بصمة الفهرس: لا شيء منها يصل إلى المشترك. *(T110، ر5)* حفظها للقسم أو للعمل من اللوحة يحرّك وقت تعديل الصف، فتعيد الجوالات قراءة صفحتها مرة واحدة بلا تغيير فيها؛ لا ضرر، ولم يُضف له استثناء.
- عدد التحميلات المتزامنة (`dl.conn_per_client`) إعداد عام واحد لا يدخل التسلسل، ويبقى كما في ش3.
- لا شيء من هذا يدخل حساب سرعة المشاهدة (`stream.*`، العقد §5.4) ولا البث المباشر.

**قرارات هذه الصيغة (ش1–ش6 اعتمدها المالك 2026-12-03، وش7–ش9 تفصيله للسرعة في اليوم نفسه، وش10 (أ–هـ) اعتمده كذلك):**

| | القرار |
|---|---|
| ش1 | «القسم الرئيسي» هو التبويب (`tabs`: أفلام، مسلسلات، منوعات، صوتيات)، و«القسم الفرعي» هو القسم (`sections`، مكتبة Jellyfin)، و«الفيديو» هو العمل. وللمسلسل درجة داخلية: الإعداد على المسلسل كله، وحلقة بعينها تخالفه عند الحاجة، حتى لا يُضبط مسلسل من 300 حلقة حلقةً حلقة. |
| ش2 | الافتراضي «موقوف» في كل المستويات، والأخص يغلب الأعم في الاتجاهين. القسم بلا تبويب موقوف ما لم يُضبط هو «مفعّل». |
| ش3 | «لكل مشترك»: تحميل واحد في الوقت نفسه لكل عنوان افتراضياً (`dl.conn_per_client = 1`)، وسرعة كل اتصال = الحد ÷ عدد الاتصالات المسموحة، فمجموع ما يسحبه المشترك من مسار التحميل لا يتجاوز الحد مهما فتح. الافتراضي 1 ميجابايت/ث. |
| ش4 | يُحمَّل الملف الأصلي كما هو على الـ NAS (بصيغته: `mkv` أو `avi` أو `rmvb`…) باسم العمل. الملف الذي لا مسار له على الـ NAS لا زر له. |
| ش5 | الإيقاف يسري فوراً: الرابط الصادر قبله يُرفض في طلبه التالي (ومنه الاستكمال)، والاتصال المفتوح لحظة الإيقاف يكمل حتى ينقطع. الرد على فيديو غير مفعّل `404` كأي فيديو غير موجود، فلا يكشف شيئاً. |
| ش6 | الزر لكل ما يُشغَّل (فيلم، حلقة، مقطع، ملف صوتي)، لأن القرار بيد المدير لكل قسم؛ فيمكن تفعيله للأقسام الصوتية وحدها مثلاً. |
| ش7 | سياسة السرعة هرمية بمستويات الإذن نفسها وفوقها الإعداد العام: الإعداد العام ← القسم الرئيسي ← القسم الفرعي ← الفيديو (العمل، أو الحلقة عند الاستثناء). كل مستوى أدنى «يتبع الأعلى» افتراضياً، ويُتجاوز في أي مستوى بقيمة خاصة. |
| ش8 | خيارات كل مستوى: «يتبع الأعلى» (في التبويب والقسم والعمل والحلقة)، أو «سرعة ثابتة» بالميجابايت/ث (الافتراضي العام 1، و`0` بلا حد)، أو «نسبة من مدة الفيديو» بأزرار 100% و50% و30% و25% و20% وأي نسبة من 5% إلى 200%. |
| ش9 | المعادلة: السرعة (بايت/ث) = حجم الملف ÷ (مدة الفيديو بالثواني × النسبة ÷ 100). حد أدنى للأمان 100 كيلوبايت/ث حتى لا يقطع متصفح الجوال الاتصال. والرجوع إلى السرعة الثابتة العامة إن لم تتوفر المدة. السرعة تُمرَّر إلى Nginx مع كل طلب تحميل في `X-Accel-Limit-Rate`، مع بقاء تقييد الاتصالات المتزامنة (ش3)، دون أثر على المشاهدة أو البث المباشر. |
| ر1 | *(جواب المالك على سؤال T110، 2026-12-03)* سقف عام اختياري لوضع النسبة: `dl.ratio_max_mbps`، الافتراضي 4 ميجابايت/ث، و`0` = بلا سقف. يُطبَّق على ميزانية المشترك قبل القسمة على الاتصالات، في كل مستوى اختار «نسبة»، ولا يمس «سرعة ثابتة». حين يُطبَّق يطول زمن التحميل عن النسبة المطلوبة، واللوحة تعرض السرعة والزمن الفعليين. يحل محل ش10 (د). |
| ر2 | *(جواب المالك على سؤال T110، 2026-12-03)* برامج التحميل (IDM وADM و1DM وأمثالها) تُسمح على مسار التحميل `/dl/` وحده، وتبقى مرفوضة على مسار المشاهدة `/s/`. الحماية على `/dl/` هي حد الاتصالات (`dl.conn_per_client`) وحد السرعة، فلا يسحب البرنامج أكثر من المتصفح. |
| ش10 | تفاصيل أضافها المعماري على ش7–ش9: (أ) «السرعة الثابتة الافتراضية» التي يُرجع إليها هي `dl.rate_mbps` العامة، وتبقى محفوظة حتى لو كان الوضع العام «نسبة». (ب) الحجم والمدة من ملف الطلب نفسه، فلكل نسخة من العمل سرعتها. (ج) القسمة على عدد الاتصالات (ش3) تسري على الوضعين، والحد الأدنى يُطبَّق آخراً على سرعة الاتصال الواحد؛ فمع أكثر من اتصال مسموح وحدٍّ منخفض جداً قد يتجاوز المجموع الحد بقليل. (د) *(استُبدل بـ ر1 مع T110)* كان: لا سقف أعلى لوضع النسبة؛ وصار: سقف عام اختياري `dl.ratio_max_mbps`. (هـ) مدة رابط التحميل (العقد §4) تُحسب من السرعة المحسوبة لحظة إصداره. |

**قرارات التنفيذ في T109 (ج1–ج8، اعتمدها المالك 2026-12-03):** نصها في العقد (§2 لـ ج1، و§6.2 لـ ج3 وج4 وج7، و§6.6 لـ ج2 وج5 وج6 وج8). أهمها هنا: الزر يتبع **النسخة الأولى** من العمل أو الحلقة (ج1)، وبصمة الفهرس تضم **قيمة** الإذن في كل مستوى لا وقت التعديل وحده (ج7). وأكّد المالك أن الافتراضي «موقوف» في كل المستويات حتى يفعّله من اللوحة (ش2).

**قرارات التنفيذ في T110 (ر1–ر9، اعتمدها المالك 2026-12-04):** ر1 ور2 في الجدول أعلاه (جواباه على سؤالَي المهمة). والبقية في العقد: ر3 (النسبة عدد صحيح، والسرعة الثابتة بخطوات 0.1) ور5 (حفظ السياسة قد يحرّك البصمة مرة) في §6.2، ور4 (قراءتان في فحص `/dl/`) في §5.2، ور6 (السرعة المعروضة سرعة التحميل الواحد للنسخة الأولى) ور7 (زر «حفظ السرعة»، وحلقة واحدة في كل مرة) في §6.6، ور8 (اسم الملف المحمَّل) في §3.12، ور9 (لا إعداد ينتظر مهمة) في §6.4.

---

# 007_nas_watch — المجلدات الجديدة على الـ NAS (القرار ق-02)

*(اعتمد المالك القرار ونقاطه يوم 2026-12-05.)* البوابة تكتشف أي مجلد على الـ NAS فيه ملفات وسائط ولا يتبع أي مكتبة في Jellyfin (مجلد سنة جديد مثل `2027`، أو قسم جديد داخل مشاركة)، وتنبّه المدير في «ما ينتظرك». الكود في `backend/src/nas/watch.ts` و`backend/src/admin/nasFolders.ts`، والمسارات في العقد §6.8.

```sql
-- أعلى مجلد غير مربوط بأي مكتبة وفيه وسائط (ما تحته يتبعه ولا يُسجَّل وحده)
CREATE TABLE nas_folders (
  id              INTEGER PRIMARY KEY,
  path_key        TEXT    NOT NULL UNIQUE,   -- "sa7-04/مسلسلات/المسلسلات الهندية/2027": بلا اسم الخادم، أحرف صغيرة، NFC
  path            TEXT    NOT NULL,          -- كما هو على الـ NAS: \\192.168.50.233\sa7-04\مسلسلات\المسلسلات الهندية\2027
  name            TEXT    NOT NULL,
  share           TEXT    NOT NULL,          -- المشاركة بأحرف صغيرة
  status          TEXT    NOT NULL CHECK (status IN ('new', 'known', 'ignored')),
  origin          TEXT    NOT NULL CHECK (origin IN ('scan', 'baseline', 'rule')),   -- كيف أخذ حالته الأولى
  media_files     INTEGER NOT NULL DEFAULT 0 CHECK (media_files >= 0),
  counted_all     INTEGER NOT NULL DEFAULT 1 CHECK (counted_all IN (0, 1)),          -- 0: العدّ توقف عند سقفه («أكثر من»)
  sibling_library TEXT,                      -- مكتبة Jellyfin التي تتبعها مجلدات بجانبه، إن وُجدت
  first_seen_at   INTEGER NOT NULL,
  last_seen_at    INTEGER NOT NULL,
  gone_at         INTEGER,                   -- لم يعد غير مربوط: رُبط بمكتبة أو نُقل أو حُذف
  decided_at      INTEGER,                   -- آخر «تجاهل» أو «إلغاء التجاهل» من المدير
  decided_by      TEXT
) STRICT;
CREATE INDEX nas_folders_open ON nas_folders (status) WHERE gone_at IS NULL;

-- المشاركات التي قُرئت كاملة مرة: ما وُجد فيها حتى تلك القراءة «معروف مسبقاً»
CREATE TABLE nas_shares (
  share       TEXT    PRIMARY KEY,           -- بأحرف صغيرة
  baseline_at INTEGER NOT NULL
) STRICT, WITHOUT ROWID;

-- الفحوص، آخر 200
CREATE TABLE nas_scans (
  id           INTEGER PRIMARY KEY,
  source       TEXT    NOT NULL CHECK (source IN ('nightly', 'admin')),
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  status       TEXT    NOT NULL CHECK (status IN ('running', 'ok', 'partial', 'failed', 'interrupted')),
  folders_read INTEGER NOT NULL DEFAULT 0,
  found_new    INTEGER NOT NULL DEFAULT 0,
  message      TEXT
) STRICT;
```

**كيف يعمل الفحص.** يسأل Jellyfin عن مجلدات مكتباته (`GET /Library/VirtualFolders` بمفتاح الإدارة)، ثم يقرأ **أسماء** المجلدات في كل مشاركة من `nas.watch_shares`، نزولاً في المجلدات المؤدية إلى مجلد مكتبة فقط:

- مجلد هو مجلد مكتبة: لا يُفتح (ما بداخله شأن فحص Jellyfin).
- مجلد يؤدي إلى مجلد مكتبة: تُقرأ أسماء ما فيه ويُكمَل النزول.
- غير ذلك: هو «أعلى مجلد غير مربوط». تُعدّ ملفات الوسائط فيه بسقف، وإن وُجدت سُجّل في `nas_folders`.

المقارنة بالمسار بلا اسم الخادم وبأحرف صغيرة و`NFC` (كما في `full-audit.mjs`)، وأنواع الملفات قوائم Jellyfin نفسها. لا يُفتح ملف، ولا يُكتب شيء على الـ NAS ولا في Jellyfin.

**قرارات المالك (2026-12-05):**

| | القرار |
|---|---|
| ق-02 (3) | ما يجده الفحص الأول يُسجَّل «معروفاً مسبقاً» (`known`) بلا تنبيه، والتنبيه (`new`) لما يظهر بعده فقط. |
| ق-02 (4) | `برامج الكمبيوتر` (`\\192.168.50.233\sa7-05\SA7\sa7\برامج الكمبيوتر`) مجلد مستقل يُضاف للمستثنيات. |
| ق-02 (5) | لا ربط بنقرة من اللوحة: الربط عبر `jf-libraries.mjs` المحروس، واللوحة ترشد إليه فقط. *(عدّله المالك 2026-12-06، القرار ق-05: الربط بمكتبة **موجودة** صار من اللوحة بالحراس والقفل نفسيهما؛ وإنشاء مكتبة جديدة باقٍ للسكربت.)* |

**قرارات التنفيذ (ق-02.1 إلى ق-02.10، تنتظر اعتماد المالك):**

| | القرار |
|---|---|
| ق-02.1 | يُسجَّل أعلى مجلد غير مربوط وحده، وما تحته يتبعه. المجلد بلا ملفات وسائط لا يُسجَّل، ويُنظر فيه من جديد في كل فحص حتى تظهر فيه. |
| ق-02.2 | «الفحص الأول» لكل مشاركة على حدة (`nas_shares`): المشاركة تُعدّ مقروءة حين تُقرأ كل مجلداتها المؤدية إلى مكتبات بلا خطأ. قبل ذلك كل ما يوجد فيها «معروف مسبقاً»، فقراءة ناقصة في الليلة الأولى لا تملأ «ما ينتظرك» في الثانية. ومشاركة تُضاف إلى الإعداد لاحقاً تأخذ فحصها الأول كذلك. |
| ق-02.3 | المستثنيات بالاسم في الإعداد `nas.watch_ignore` (قائمة المالك من `libraries-plan.md` «خارج الخطة»، و`برامج الكمبيوتر`). الاسم يطابق أعلى مجلد غير مربوط أينما كان (بلا التطويل والعلامات الخفية والمسافات الزائدة)، فيُسجَّل «متجاهَلاً» (`ignored`، `origin = rule`) ولا تُعدّ ملفاته. مجلدات النظام (`@Recycle` وما يبدأ بـ `.` أو `@` أو `$`) لا تُقرأ أصلاً. والمشاركة `sa7-01` خارج `nas.watch_shares`. |
| ق-02.4 | العدّ بسقف 300 مجلد لكل مجلد مكتشف؛ بعده يُكتب العدد «أكثر من» (`counted_all = 0`). يُعدّ الجديد وما ينتظر (`new`) في كل فحص، أما «المعروف» و«المتجاهَل» فيُكتفى بوجودهما. |
| ق-02.5 | الفحص كله يتوقف بعد 10 دقائق أو 6000 مجلد مقروء، ونتيجته `partial`. مجلد لا يجيب خلال 15 ثانية يُعدّ غير مقروء. ما لم يصل إليه الفحص لا تتغير حالته. |
| ق-02.6 | المجلد الذي صار داخل مكتبة، أو نُقل أو حُذف، يزول تنبيهه وحده (`gone_at`) في الفحص التالي الذي يقرأ مجلده الأب. إن عاد غير مربوط رجع بحالته السابقة. |
| ق-02.7 | «تجاهل» على الصف يحفظ `ignored` باسم المدير، و«إلغاء التجاهل» يعيده `new` (تنبيهاً). والمجلد «المعروف مسبقاً» يمكن طلب التنبيه عليه بالزر نفسه. |
| ق-02.8 | الإرشاد من `deploy\verify\libraries-plan.json` على السيرفر: مجلد داخل مجلد تأخذ الخطة كل ما فيه (`each`) يُعرض له أمر دفعته الجاهز (أعلى دفعة رقماً)؛ مجلد مسمّى في `except` يُكتب أنه مستثنى في الخطة؛ مجلد بجانب مجلدات مكتبة يُكتب اسم المكتبة؛ وغير ذلك «يحتاج دفعة جديدة في الخطة». إن لم يُقرأ ملف الخطة بقي اسم المكتبة المجاورة وحده. |
| ق-02.9 | الفحص يعمل بعد المزامنة الليلية وبعد تنظيف القاعدة (`nas.watch_enabled`)، وبزر «فحص المجلدات الجديدة الآن». فحص واحد في الوقت نفسه. بلا مفتاح إدارة Jellyfin، أو إن لم يجب Jellyfin، يفشل الفحص ولا يتغير شيء. |
| ق-02.10 | الحذف في الصيانة الليلية: ما زاد على آخر 200 فحص، وصفوف المجلدات التي زالت (`gone_at`) منذ أكثر من 90 يوماً. المتجاهَل بيد المدير يبقى ما دام المجلد موجوداً. |

---

# 008_download_clients — من يحمّل، وكم، وسرعة خاصة لمشترك (القرار ق-01)

*(اعتمد المالك القرار ونقاطه يوم 2026-12-05.)* قسم «التحميل» في `/admin`: من يحمّل الآن (العنوان، والجهاز، والعمل، وما حمّله اليوم)، وسرعة تحميل خاصة لمشترك بعينه تغلب السياسة الهرمية، وملخص اليوم و7 و30 يوماً مع الأكثر تحميلاً. الكود في `backend/src/downloads/clients.ts` و`backend/src/downloads/usage.ts` و`backend/src/admin/downloads.ts`، والمسارات في العقد §6.9. لا تعديل في Nginx: السجل يكتب `$body_bytes_sent` و`$request_id` أصلاً، والسرعة تُرسل مع كل طلب في `X-Accel-Limit-Rate`.

```sql
-- سرعة تحميل خاصة وضعها المدير: تغلب السياسة الهرمية (006_downloads) لمن تسري عليه
CREATE TABLE download_limits (
  id         INTEGER PRIMARY KEY,
  ip         TEXT    NOT NULL,               -- عنوان صاحب القيد: وقت وضعه، ثم آخر عنوان ظهر منه جهازه
  rate_mbps  REAL    NOT NULL CHECK (rate_mbps BETWEEN 0 AND 100),   -- ميجابايت/ث للمشترك كله؛ 0 بلا حد
  expires_at INTEGER,                        -- NULL: دائم. وإلا منتصف الليل القادم بتوقيت اليمن («اليوم فقط»)
  created_at INTEGER NOT NULL,
  created_by TEXT
) STRICT;
CREATE INDEX download_limits_ip ON download_limits (ip);

-- جهاز طلب رابط تحميل: بمعرّفه العشوائي الذي يرسله المتصفح، أو بعنوانه وحده إن لم يرسل معرّفاً
CREATE TABLE download_clients (
  id         INTEGER PRIMARY KEY,
  device_id  TEXT    UNIQUE,                 -- 22 حرفاً (16 بايت عشوائية)؛ NULL: يُعرف بعنوانه
  last_ip    TEXT    NOT NULL,
  device     TEXT    NOT NULL CHECK (device IN ('android', 'ios', 'desktop', 'other')),
  user_agent TEXT,                           -- آخر User-Agent، أول 200 حرف
  limit_id   INTEGER REFERENCES download_limits (id) ON DELETE SET NULL,
  first_at   INTEGER NOT NULL,
  last_at    INTEGER NOT NULL
) STRICT;
CREATE INDEX download_clients_ip ON download_clients (last_ip, last_at);

-- أي جهاز طلب أي رابط: الإذن الموقّع يحمل العنوان والملف ووقت الانتهاء، وهذه الثلاثة مفتاحه هنا
CREATE TABLE download_links (
  ip         TEXT    NOT NULL,
  file_id    INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  client_id  INTEGER NOT NULL REFERENCES download_clients (id) ON DELETE CASCADE,
  PRIMARY KEY (ip, file_id, expires_at)
) STRICT, WITHOUT ROWID;

-- ما حمّله كل جهاز في كل يوم من كل ملف (من سجل Nginx)
CREATE TABLE download_usage (
  day       TEXT    NOT NULL,                -- YYYY-MM-DD بتوقيت اليمن: يوم انتهاء الطلب
  client_id INTEGER NOT NULL REFERENCES download_clients (id) ON DELETE CASCADE,
  file_id   INTEGER NOT NULL,                -- media_files.id بلا REFERENCES: حذف الملف لا يمحو ما حُمّل منه؛ 0 لم يُعرف
  bytes     INTEGER NOT NULL DEFAULT 0 CHECK (bytes >= 0),
  requests  INTEGER NOT NULL DEFAULT 0 CHECK (requests >= 0),
  PRIMARY KEY (day, client_id, file_id)
) STRICT, WITHOUT ROWID;
CREATE INDEX download_usage_client ON download_usage (client_id);

-- أين وصل عدّ التحميل في access.log: يُكتب مع المجاميع في معاملة واحدة، فلا يُعدّ سطر مرتين
CREATE TABLE download_log_position (
  id      INTEGER PRIMARY KEY CHECK (id = 1),
  file_id TEXT    NOT NULL,                  -- رقم الملف في نظام الملفات: يبقى له بعد تدويره باسم آخر
  offset  INTEGER NOT NULL CHECK (offset >= 0)
) STRICT;
```

**قرارات المالك (2026-12-05):**

| | القرار |
|---|---|
| ق-01 (1) | السرعة تُدخل بالميجابايت/ث كبقية اللوحة، ويُعرض مقابلها بالميجابت/ث بجانبها. |
| ق-01 (2) | القيد يغلب السياسة الهرمية في الاتجاهين: يخفض أو يرفع. |
| ق-01 (6) | اسم الكرت أو MAC من المايكروتك مؤجَّل إلى قرار مستقل (ق-03). |
| ق-01 (تقسيم) | إن كان `dl.conn_per_client` أكبر من 1 فسرعة القيد تُقسم على عدد الاتصالات، ليبقى السقف للمشترك كله لا لكل اتصال. |
| ق-01 (المعرّف) | معرّف الجهاز العشوائي يُرسل إلى السيرفر مع طلب رابط التحميل (تعديل «بيانات الجهاز» أدناه، وFR-503 والكيان «بيانات الجهاز» في المواصفة). |

**قرارات التنفيذ (ق-01.1 إلى ق-01.14، تنتظر اعتماد المالك):**

| | القرار |
|---|---|
| ق-01.1 | **هوية الجهاز:** 16 بايتاً عشوائية (22 حرفاً) يولّدها المتصفح مرة ويحفظها في `sa7.device.id`، وتُرسل في جسم `POST /api/download/{id}` وحده (`deviceId`). لا تُرسل مع المشاهدة ولا مع أي طلب آخر. «امسح بياناتي من هذا الجهاز» يمسحها مع غيرها. نوع الجهاز (`device`) من `User-Agent` عند طلب الرابط. |
| ق-01.2 | طلب رابط بلا معرّف (واجهة قديمة مخزَّنة على الجوال، أو طلب مباشر) يُعرف بعنوانه: صف `device_id` فيه فارغ، واحد لكل عنوان. |
| ق-01.3 | **ربط `/dl/` بجهازه:** طلب الملف يأتي من المتصفح أو من برنامج تحميل بلا أي ترويسة منا، فيُعرف جهازه من `download_links` بمفتاح الإذن (العنوان، الملف، وقت الانتهاء). صيغة الإذن الموقّع (العقد §4) لم تتغير. رابط صدر قبل هذا الترحيل لا صف له، فيُنسب تحميله إلى عنوانه. |
| ق-01.4 | **على من يسري القيد:** (أ) على الجهاز الذي وُضع عليه أينما ظهر، ويتبعه عنوان القيد إلى عنوانه الجديد؛ (ب) على أي جهاز **لم يُرَ قبل وضع القيد** أو **بلا معرّف** يطلب رابطاً من عنوان القيد، فيدخل تحت القيد نفسه (من مسح بيانات متصفحه). جهاز له معرّف آخر وكان معروفاً قبل القيد لا يُقيَّد ولو طلب من العنوان نفسه (جوال آخر خلف الراوتر نفسه). من غيّر عنوانه ومسح بياناته معاً يفلت (ق-03). ومشترك جديد كلياً يأخذ عنوان المقيَّد بعد أن تركه يدخل تحت القيد خطأً؛ لذلك «اليوم فقط» هو الاختيار الأول في اللوحة. |
| ق-01.5 | **السرعة:** 0 إلى 100 ميجابايت/ث بخطوات 0.1، و`0` = بلا حد. هي ميزانية المشترك كله: سرعة الاتصال الواحد = الميزانية ÷ `dl.conn_per_client`، وحدّها الأدنى 100 كيلوبايت/ث للاتصال كما في ش10 (ج). السياسة الهرمية وسقف وضع النسبة (ر1) لا يدخلان الحساب حين يسري قيد. |
| ق-01.6 | **المدة:** «اليوم فقط» ينتهي عند منتصف الليل القادم بتوقيت اليمن، أو «دائم». للجهاز قيد واحد: قيد جديد يحل محل السابق. «إلغاء القيد» يرفعه عن كل الأجهزة التي دخلت تحته. |
| ق-01.7 | **متى يسري:** عند كل طلب على `/dl/`، فيسري من الطلب التالي (ومنه الاستكمال). الاتصال المفتوح لحظة وضع القيد يكمل بسرعته حتى ينتهي أو ينقطع (كما في ش5)؛ Nginx لا يغيّر سرعة اتصال قائم. ومدة الرابط (العقد §4.2) تُحسب من السرعة بعد القيد. |
| ق-01.8 | **العدّ:** من `access.log`: كل طلب `GET` على `/dl/` ردّه `200` أو `206`، ببايتاته المرسلة فعلاً (`$body_bytes_sent`)، في يوم **انتهائه** بتوقيت اليمن. يُعرف جهازه وملفه من `$request_id` الذي أعطته الخلفية للطلب عند تفويضه. سطر لا يُعرف طلبه (الخلفية أُعيد تشغيلها والتحميل جارٍ) يُنسب إلى عنوانه وبلا اسم عمل (`file_id = 0`). |
| ق-01.9 | **بلا عدّ مكرر:** موضع القراءة في السجل (`download_log_position`) يُكتب مع المجاميع في معاملة واحدة، فإعادة تشغيل الخلفية تكمل من حيث وقفت، ولو دُوِّر السجل بينهما (الملف يُعرف برقمه لا باسمه). أول تشغيل بعد هذا الترحيل يبدأ من آخر السجل: الإحصاءات تبدأ من يوم النشر. |
| ق-01.10 | **«من يحمّل الآن»** من الذاكرة: الطلبات التي فوّضتها الخلفية ولم يكتب Nginx نهايتها بعد. «حمّل اليوم» = ما انتهى اليوم (من الجدول) + تقدير ما يجري (الزمن × السرعة الممنوحة، بسقف ما طُلب من الملف)، ويُعلَّم «تقريبي». تحميل بلا حد سرعة لا يُقدَّر. وإن لم يُقرأ سجل Nginx فالقائمة من طلبات آخر دقيقتين وحدها وبلا تقدير. Nginx يكتب سجله كل 10 ثوانٍ والخلفية تقرؤه كل 10 ثوانٍ، فالتحميل الذي انتهى قد يبقى في القائمة حتى 20 ثانية، ومجموعه يظهر بعدها. |
| ق-01.11 | **الملخص:** مجموع البايتات، وعدد الملفات المختلفة، وعدد الأجهزة في الفترة (اليوم، 7 أيام، 30 يوماً، بأيام اليمن)، ومجموع كل يوم، وأكثر 20 جهازاً تحميلاً. «عدد الملفات» ملفات حُمّل منها شيء، اكتمل تحميلها أم لا. |
| ق-01.12 | **الاحتفاظ** (الصيانة الليلية): المجاميع 35 يوماً؛ صفوف الروابط حتى انتهاء إذنها؛ القيود المنتهية تُحذف؛ الجهاز الذي لم يطلب رابطاً منذ 35 يوماً ولا مجاميع له ولا قيد يُحذف. |
| ق-01.13 | **سقف المعرّفات:** العنوان الواحد لا يُنشئ أكثر من 50 جهازاً؛ بعدها يُعامل ما يرسله من معرّفات جديدة كطلب بلا معرّف (ق-01.2)، فلا يملأ أحد الجدول بمعرّفات مخترعة. |
| ق-01.14 | **العنوان الحقيقي ومعرّف الجهاز يُحفظان** كما هما (كما في `blocked_log`: المدير يحتاجهما ليتصرف)، واللوحة من السيرفر نفسه فقط. اللوحة تعرض أول 8 حروف من المعرّف. |

# 009_nas_ops — «ربط ومزامنة» و«مزامنة مكتبة» من اللوحة (القرار ق-05)

*(طلبه المالك واعتمد خطته يوم 2026-12-06. **يعدّل ق-02 (5)** «الربط عبر السكربت المحروس لا من اللوحة»: الحراس والقفل صارا مشتركين بين السكربت واللوحة، واللوحة لا تنشئ مكتبة.)* من يضع مجلداً جديداً على الـ NAS يربطه بمكتبته ويزامنه بزر واحد من `/admin/nas`، ويرى في النهاية إثباتاً بالأرقام. الكود في `backend/src/nas/ops.ts` و`backend/src/libraries/guards.ts`، والمسارات في العقد §6.8.

```sql
-- عملية من اللوحة: ربط مجلد بمكتبة ثم فحصها ومزامنتها، أو فحص مكتبة (أو الكل) ومزامنتها
CREATE TABLE nas_ops (
  id          INTEGER PRIMARY KEY,
  kind        TEXT    NOT NULL CHECK (kind IN ('link', 'sync')),
  folder_id   INTEGER REFERENCES nas_folders (id) ON DELETE SET NULL,   -- للربط
  path        TEXT,                          -- للربط: المجلد كما هو على الـ NAS
  library     TEXT,                          -- اسم مكتبة Jellyfin؛ NULL: كل المكتبات (مزامنة)
  section_id  INTEGER REFERENCES sections (id) ON DELETE SET NULL,
  status      TEXT    NOT NULL CHECK (status IN ('running', 'ok', 'partial', 'failed', 'interrupted')),
  step        TEXT    NOT NULL CHECK (step IN ('add', 'scan', 'scan_all', 'verify', 'done')),
  message     TEXT,                          -- بالعربية، لمن يجلس أمام اللوحة
  result      TEXT    CHECK (result IS NULL OR json_valid(result)),     -- الإثبات: ما أُضيف، وما قُرئ، وما ظهر
  started_at  INTEGER NOT NULL,
  finished_at INTEGER,
  started_by  TEXT
) STRICT;
CREATE INDEX nas_ops_time ON nas_ops (started_at DESC);
```

`result` للربط (`LinkProof`) وللمزامنة (`SyncProof`) كما في العقد §6.8. لا شيء هنا يُكتب على الـ NAS: الربط تعديل في قائمة مجلدات مكتبة في Jellyfin، والباقي قراءة أسماء.

| القرار | نصه |
|---|---|
| ق-05.1 | **اللوحة تضيف مجلداً إلى مكتبة موجودة فقط.** إنشاء مكتبة جديدة يبقى لسكربت الدُّفَع `jf-libraries.mjs` على السيرفر. مجلد لا مكتبة له بعد يُرفض برسالة تقول ذلك. |
| ق-05.2 | **الحراس هم حراس السكربت** (القرار ض)، مكتوبون مرة ثانية للخلفية في `libraries/guards.ts` واختبار واحد يشغّل النسختين على الحالات نفسها: مكتبة مكررة مرقّمة، مكتبتان من نوع واحد على مجلد واحد، مجلد هو نفسه مجلد مكتبة أو داخله أو يحتويه، مجلد يحوي مواسم مسلسل مباشرة (لمكتبات المسلسلات)، مسار لا يقرؤه Jellyfin. ويُضاف: المجلد المتجاهَل، والمجلد الذي لا ملف فيه من نوع المكتبة. كل رفض `409` برسالة عربية تقول ما يُفعل. |
| ق-05.3 | **القفل واحد:** `logs\verify\jf-libraries.lock` نفسه الذي يأخذه السكربت مع `--apply`. الخلفية تأخذه قبل أول سؤال لـ Jellyfin وتتركه بعد الإثبات؛ فلا يعمل الاثنان معاً. قفل تركته نسخة ماتت يُؤخذ. |
| ق-05.4 | **اختيار المكتبة** *(قرار المالك 2026-12-06، وعدّله في اليوم نفسه بعد أول استعمال، انظر ق-05.11)*: إن سمّت **الخطة** مكتبة للمجلد (دفعة من `libraries-plan.json`، أو مجلد أُضيف من اللوحة قبلاً، ق-05.13) فهي وحدها، ولا اختيار، والخلفية ترفض غيرها. المجلد المسمّى في `except` لا يُربط من اللوحة (يُرتَّب على الـ NAS أولاً)، ولا المشاركة الكاملة (مثل `sa7-08` وحدها حين لا مكتبة فيها بعد). الخلفية تفرض ذلك، لا الواجهة وحدها. |
| ق-05.5 | **الخطوات:** الإضافة (`POST /Library/VirtualFolders/Paths` بـ `refreshLibrary=false`) ثم التأكد أن المسار ظهر بين مسارات المكتبة، ثم فحص تلك المكتبة وحدها ومزامنة قسمها (ما يفعله «تحديث المكتبة الآن» لقسم واحد، T073)، ثم الإثبات. عملية واحدة في الوقت نفسه، ولا تبدأ وفحص أو تحديث آخر يجري. |
| ق-05.6 | **الفحص الشامل مرة واحدة عند الحاجة:** إن انتهى فحص المكتبة وحدها ولم يصل البوابة أي ملف من المجلد الجديد وفيه ملفات، تُفحص كل المكتبات مرة واحدة ويُعاد الإثبات، ويُكتب أيّ الفحصين كفى (`scan`). السبب: Jellyfin قد لا يفتح مجلداً أُعطي له للتو إلا في فحص شامل. **لم يُتحقق من هذا على السيرفر الحقيقي بعد**؛ أول ربط فعلي على مجلد صغير يحسمه. |
| ق-05.7 | **الإثبات لا يثق بما قبله:** يعدّ من جديد ملفات المجلد على الـ NAS (بأسمائها فقط، بنوع المكتبة: فيديو أو صوت)، ويقابلها بما في `media_files` تحت المجلد نفسه (ولا يصل الفهرس إلا ما قرأه Jellyfin)، ويسمّي الأعمال برابط صفحتها وأول 20 ملفاً لم يظهر. النتيجة `ok` إن ظهر الكل، و`partial` إن نقص شيء أو لم يكتمل عدّ أو مزامنة، و`failed` إن لم يظهر شيء. سقف العدّ 6000 مجلد أو 3 دقائق؛ بعده يُكتب العدد «أكثر من». |
| ق-05.8 | **تنبيه المجلد يزول عند الإضافة** (`gone_at`) لا عند نجاح الفحص: صار مجلد مكتبة، وما بقي يُعالج بـ «مزامنة مكتبة». المسار المضاف لا يُزال تلقائياً عند الفشل (إزالة مسار قرار المالك). |
| ق-05.9 | **«مزامنة مكتبة»** لمجلد وُضع داخل مسار مربوط أصلاً: فحص مكتبة واحدة (أو الكل) ثم مزامنتها، وإثباتها: الأعمال والملفات الجديدة (ما زاد رقمه على آخر رقم قبل العملية)، والمجلدات المباشرة داخل مسارات المكتبة التي فيها ملفات من نوعها ولم يظهر لها عمل (أول 50). لا تأخذ القفل: لا تغيّر تعريف مكتبة. |
| ق-05.10 | عملية قطعها توقف الخلفية تُكتب `interrupted` عند الإقلاع. الاحتفاظ: آخر 200 عملية (الصيانة الليلية). |
| ق-05.11 | **المجلدات المجاورة تقترح ولا تُلزم** *(طلبه المالك 2026-12-06 بعد أول استعمال: `sa7-05\SA7\المسلسلات الاسيوية` بجانبه مجلدات خمس مكتبات أخرى، ومكتبته ليست بينها)*: حين لا تسمّي الخطة مكتبة للمجلد، يختار المدير من **كل** المكتبات الموجودة. مكتبات المجلدات المجاورة (`sibling_library`) تُعرض أولاً تحت عنوانها، والمجاورة الواحدة تُعرض مختارةً سلفاً. اختيار مكتبة غير مجاورة يُظهر تنبيهاً قبل التأكيد. بجانب كل مكتبة نوعها (مسلسلات، أفلام، مقاطع، صوتيات). الخلفية لا تخمّن: بلا `library` يُرفض الطلب. |
| ق-05.12 | **مجلد فيه مجلدات سنوات يُعطى لمكتبة مسلسلات مجلداً مجلداً** (ما تكتبه الخطة `{each}`): لو أُضيف كاملاً لظهر «2023» و«2024» مسلسلين. الشرط: نصف مجلداته المباشرة أو أكثر اسمه سنة (`19xx` أو `20xx`، وبالأرقام العربية) أو بضع سنوات (`2021-2022`). يُضاف كل مجلد مباشر فيه فيديو (سنة كان أو غيرها)، بترتيب الأسماء، والذي قُرئ كله ولا فيديو فيه يُترك؛ والذي لم تكتمل قراءته يُضاف (مسار فارغ لا يضر، وسنة تُترك تضيع بلا كلمة). مجلد بين السنوات هو نفسه مجلد سنوات (مسلسلات كورية بسنواتها) يُفتح مستوى واحداً إضافياً، ويُسجَّل في الخطة `each` هو أيضاً. إن كان بينها مجلد فيه مواسم مسلسل مباشرة رُفض الكل قبل أي تغيير باسمه. الملفات المباشرة بجانب مجلدات السنوات لا يأخذها مسار، فتظهر في «لم يظهر». إن أضاف Jellyfin بعضها دون بعض فالنتيجة `partial` وتُسمّى التي لم تُضف (`notAdded`). لمكتبات الأفلام والمقاطع والصوتيات يُضاف المجلد مساراً واحداً (تُقرأ على أي عمق). **مجلدات تصنيف بأسماء غير السنوات لا تُكتشف**: تُرتَّب على الـ NAS أو تُربط بالسكربت. |
| ق-05.13 | **ما تضيفه اللوحة يُسجَّل في خطة المكتبات، في ملف بجانب القاعدة:** `data\libraries-added.json` (`{ about, added: [{ library, path, each, at, by }] }`، والمسار `مشاركة/مجلد/مجلد` كما في الخطة). لا تكتب الخلفية في `deploy\verify\libraries-plan.json` نفسه: هو ملف من المستودع، وتغييره على السيرفر يوقف `git pull` في `deploy.ps1`. الملفان يُقرآن معاً حيث يُسأل «أي مكتبة تأخذ هذا المجلد؟»: إرشاد اللوحة (`hint.kind = added`، فالمجلد الذي يوضع لاحقاً داخل مجلد أُضيف `each` مكتبته محسومة)، والفحص الشامل `full-audit.mjs` («دفعة اللوحة»). دفعات الخطة تُقرأ أولاً. سكربت الدُّفَع لا يحتاجه (يضيف ما تسمّيه دفعته فقط ولا يزيل شيئاً). يُكتب بعد أن يُظهر Jellyfin المسار، مرة واحدة لكل مجلد ومكتبة، بملف جديد ثم إعادة تسمية؛ ملف تالف لا يُكتب فوقه. تعذّر الكتابة لا يُفشل الربط: `plan: failed` والنتيجة `partial`. المجلد الذي تسمّيه الخطة أصلاً لا يُسجَّل (`plan: already`). الملف في النسخة اليومية. |
| ق-05.2ب | **«هل في المجلد ملف من نوع المكتبة؟» لا يُجاب بـ «لا» إلا بعد قراءة المجلد كله** *(تصحيح 2026-12-06)*. أول ربط فعلي للمالك رُفض بـ «لا ملفات فيديو في هذا المجلد» وفيه أكثر من 30 ملفاً: الفحص كان يقرأ 40 مجلداً فقط، مستوى بمستوى، ويعدّ «لم أجد بعد» «لا يوجد»؛ ومجلد فيه سنوات، في كل سنة مسلسلات كثيرة حلقاتها داخل مجلدات مواسم، ليس في أول 40 مجلداً منه ملف واحد. الآن ينزل إلى العمق أولاً ويتوقف عند أول ملف (ثلاثة مجلدات في العادة)، وسقفه 2000 مجلد أو دقيقة. الجواب ثلاثة: فيه، ليس فيه (قُرئ كله)، غير معروف (توقف أو مجلد لم يُجب). في الربط: «ليس فيه» و«غير معروف» يُرفضان بجملتين مختلفتين. في مزامنة مجلد وحده: «غير معروف» يمضي (إبلاغ Jellyfin لا يضر). الخطأ نفسه كان في «مزامنة هذا المجلد فقط» وفي عدّ «مجلدات لم يظهر لها عمل»، وصُحّح فيهما. |
| ق-05.14 | **«مزامنة هذا المجلد فقط»** *(طلبه المالك 2026-12-06)*: مجلد داخل مسار مكتبة مربوطة (مجلد سنة، أو مجلد مسلسل واحد) يُزامَن وحده بلا فحص المكتبة. **(أ) الطلب:** `POST /Library/Media/Updated` بـ `{ Updates: [{ Path, UpdateType: "Created" }] }` ومفتاح الإدارة. Jellyfin يجيب 204 فوراً ويعمل لاحقاً: بعد `LibraryMonitorDelay` ثانية (60 افتراضياً، تُقرأ من `GET /System/Configuration`) يحدّث **أقرب مجلد يعرفه** عند المسار أو فوقه بما فيه (قُرئ في مصدر 10.11.11: `LibraryMonitor` ثم `FileRefresher` ثم `ChangedExternally`). فمجلد مسلسل جديد يحدّث مجلد سنته، لا المكتبة. مسار لا يعرف Jellyfin شيئاً فوقه لا يحدث له شيء، فلا يصلح هذا لمسار أُضيف للتو (ق-05.6 باقٍ كما هو). **(ب) المسار:** يُقبل عنوان كامل، أو جزء منه يبدأ باسم مجلد في المكتبة (`المسلسلات العربية/2026/مسلسل`)، أو يُختار من مجلدات المكتبة (`GET …/browse`). يجب أن يكون مجلد مكتبة أو داخله، وإلا رُفض. يُرسَل لـ Jellyfin مجلدُ المكتبة كما يكتبه هو ثم الأسماء كما هي على الـ NAS (Jellyfin يطابق المسار حرفاً بحرف). اسم يطابق مجلدين في المكتبة يُرفض ولا يُخمَّن. **(ج) قاعدة البوابة:** لا مزامنة قسم ولا مكتبة: تُشغَّل «المزامنة السريعة» الموجودة (ما حفظه Jellyfin منذ آخر مزامنة ناجحة فقط) كل 30 ثانية بعد انقضاء مهلة Jellyfin. **(د) نهاية الانتظار:** Jellyfin لا يُعلن انتهاء القراءة، فالعلامة وصول الملفات: ينتهي حين تظهر ملفات المجلد كلها (عدّها على الـ NAS)، أو بعد 150 ثانية بلا ملف جديد، أو عند 20 دقيقة. **(هـ) الإثبات** `FolderProof`: كم ملفاً من المجلد في البوابة من الموجود على الـ NAS، وكم كان قبل العملية، وما لم يظهر، وأعمال المجلد بروابطها، ومدة الانتظار. `ok` إن ظهر الكل، `partial` إن ظهر بعضه، `failed` إن لم يظهر جديد وهناك ناقص. **(و)** تُكتب في `nas_ops` بـ `kind = sync` و`path` = المجلد (لا ترحيل جديد). لا تأخذ القفل: لا تغيّر تعريف مكتبة. الحذف وإعادة التسمية داخل المجلد لا تلتقطهما المزامنة السريعة (تنتظر التحديث الليلي). **لم يُجرَّب أمام Jellyfin حقيقي.** |

**ق-06 (مسجَّل، يُنفَّذ لاحقاً):** حساب موظف محدود في اللوحة لا يفتح إلا «مجلدات الـ NAS» والمزامنة. إلى أن يُنفَّذ يعمل الموظف بحساب المدير الموجود على السيرفر (عبر AnyDesk)، وعمود `started_by` يسجّل الاسم من الآن.


# 010_latest_year — أحدث سنة للعمل، وكل سنة يُعرض تحتها (القرار ق-08، T126)

*(طلبه المالك 2026-12-06: مسلسل بدأ 2024 ونزل له جزء في 2026 يعيده Jellyfin بـ `ProductionYear = 2024` فقط، فلا يظهر في فلتر 2026 ولا في فرز السنة بين أعمال 2026.)* الكود في `backend/src/jellyfin/mapping.ts` (`titleYears`، `itemYear`) و`sync.ts` و`catalog/routes.ts`، والعقد §2 و§3.4 و§3.4ب.

```sql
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
```

`titles.year` يبقى كما هو: سنة بداية العمل (`ProductionYear`). الترحيل ينسخها إلى `latest_year` و`title_years`، فلا يتغير شيء للمشترك حتى تملأهما المزامنة الكاملة التالية.

**اعتمد المالك تصميم القرارات ق-08.1 إلى ق-08.9 يوم 2026-12-06** (ومنها الخمسة التي عُرضت عليه: «الأحدث» كما هو، والفلتر بكل سنوات العمل، والمدى من اليسار، ومجلد السنة للمسلسلات فقط، والمدى الغريب علامة مطابقة خاطئة). جرّبها المالك على السيرفر مع T125 وT127 واعتمد المهمة يوم 2026-12-07.

| القرار | نصه |
|---|---|
| ق-08.1 | **أحدث سنة للمسلسل** أعلى قيمة بين ثلاثة: (أ) سنة بدايته `ProductionYear`؛ (ب) سنوات حلقاته كما يؤرخها Jellyfin: `PremiereDate` لعنصر الحلقة، ثم `ProductionYear` له، **ولملفات مجلد المسلسل نفسه فقط** (T058c، القاعدة 2)؛ (ج) سنة مجلد السنة على الـ NAS (ق-08.2). **الحلقات لا المواسم:** البوابة لا تقرأ مواسم Jellyfin (مواسمها من الملفات، T058c)، وطلب الحلقات قائم في كل مزامنة ويحمل التاريخين بلا حقل إضافي، فلا طلب جديد على Jellyfin ولا حمل. |
| ق-08.2 | **مجلد السنة:** أقرب مجلد فوق مجلد المسلسل اسمه سنة (`2026`، `٢٠٢٦`) أو بضع سنوات (`2025-2026`)، ثلاثة مستويات على الأكثر؛ القاعدة نفسها التي يبحث بها «تصحيح المطابقة» (ق-07.3، `folderYears`). لهذا يأخذ المسلسل سنة مجلده وإن لم تصل بيانات جزئه الجديد من TMDB بعد، وإن لم يطابقه Jellyfin أصلاً. من مجلد بضع سنوات تؤخذ **آخرها**، إلا إذا كانت أحدث سنة للمسلسل من بياناته واحدة من سنوات المجلد: عندها لا يقول المجلد شيئاً جديداً (مسلسل 2021 في `2021-2022` يبقى 2021). |
| ق-08.3 | **سنة بعد السنة القادمة** من حلقة أو من اسم مجلد خطأ (مجلد اسمه `2062`) وتُهمل، وكذلك ما قبل 1880. سنة البداية لا تُمس. |
| ق-08.4 | **فلتر السنة: العمل يُعرض تحت كل سنة له فيها شيء** (`title_years`)، لا تحت أحدثها وحدها: مسلسل بدأ 2024 وله جزء 2026 يظهر في 2026 **ويبقى** في 2024، ولا يظهر في 2025 إن لم تؤرَّخ له حلقة فيها. والعقد (2020–2029) يعدّه مرة واحدة. عدد كل سنة وكل عقد في الفلتر هو عدد ما في صفحته. |
| ق-08.5 | **الفرز «السنة»** بأحدث سنة (`latest_year`): مسلسل 2024 بجزء 2026 يقف بين أعمال 2026. **الفرز «الأحدث» (تاريخ الإضافة) لم يتغير**: للمسلسل هو تاريخ آخر ملف أُضيف له (`DateLastMediaAdded`)، فالمسلسل الذي وُضع له جزء جديد يصعد فيه أصلاً، وفيلم قديم أُضيف اليوم يبقى في أوله. *(اعتمده المالك 2026-12-06: «الأحدث» يبقى بتاريخ الإضافة.)* |
| ق-08.6 | **البطاقة وصفحة العمل تعرضان المدى** «2024 – 2026» حين تزيد أحدث سنة على سنة البداية، وسنة واحدة في غير ذلك. مسلسل لا سنة بداية له (لم يطابقه Jellyfin) يعرض سنة مجلده. المدى يُكتب من اليسار إلى اليمين (`dir="ltr"`) فتظهر سنة البداية يساراً كما تُكتب بالأرقام، ولقارئ الشاشة «من 2024 إلى 2026». |
| ق-08.7 | **الفيلم والمقطع والصوت:** أحدث سنة هي السنة نفسها، ومجلد السنة لا يُستعمل لها. |
| ق-08.8 | **مسلسل لم تُقرأ حلقاته في مزامنة** (خطأ من Jellyfin) يحتفظ بسنواته التي كانت. و**سنة تغيّرت تُحسب تغييراً** في المزامنة (`items_changed`)، فتتجدد البطاقات على الجوالات (ETag). |
| ق-08.9 | **لا شيء يُكتب على الـ NAS ولا في Jellyfin**، ولا يتغير `titles.year`: «تصحيح المطابقة» (ق-07.7) ما زال يقارنه بـ `ProductionYear`. مسلسل أخذ هوية خاطئة قديمة وهو في مجلد `2026` يظهر «2019 – 2026»: يُعثر عليه بين أعمال 2026، والمدى الغريب علامة على أن مطابقته تحتاج تصحيحاً. |

# 011_stale — «المحتوى الراكد وتوفير المساحة» (القرار ق-09، T127)

*(طلبه المالك 2026-12-06: صفحة في الإدارة تُظهر ما لا يشاهده أحد ويأخذ مساحة كبيرة على الـ NAS، وتكشف المكررات، **للقراءة فقط**.)* الكود في `backend/src/nas/sizes.ts` (القياس) و`backend/src/admin/stale.ts` (المسارات والمكررات) و`backend/src/stats/views.ts` (`title_views`)، والعقد §6.10، والصفحة `frontend/src/admin/Stale.tsx`. **اعتمد المالك القرارات ق-09.1 إلى ق-09.12 يوم 2026-12-07** بعد تجربته على السيرفر.

```sql
-- مجلد المسلسل كما يعطيه Jellyfin، ورقم العمل على TMDB (للفيلم والمسلسل)
ALTER TABLE titles ADD COLUMN folder TEXT;
ALTER TABLE titles ADD COLUMN tmdb_id TEXT;
CREATE INDEX titles_tmdb ON titles (kind, tmdb_id) WHERE tmdb_id IS NOT NULL;

-- عدد مشاهدات كل عمل وآخرها، بلا عنوان ولا جهاز، ولا يُحذف مع سجل الثلاثين يوماً
CREATE TABLE title_views (
  title_jf_id TEXT    PRIMARY KEY,
  views       INTEGER NOT NULL CHECK (views > 0),
  first_at    INTEGER NOT NULL,
  last_at     INTEGER NOT NULL
) STRICT, WITHOUT ROWID;
INSERT INTO title_views (title_jf_id, views, first_at, last_at)
  SELECT title_jf_id, count(*), min(started_at), max(started_at) FROM view_events GROUP BY title_jf_id;

-- ما يأخذه كل عمل على الـ NAS: مجلده (المسلسل) أو ملفاته (الفيلم والمقطع)
CREATE TABLE title_sizes (
  title_id    INTEGER PRIMARY KEY REFERENCES titles (id) ON DELETE CASCADE,
  unit        TEXT    NOT NULL CHECK (unit IN ('folder', 'files')),
  path        TEXT    NOT NULL,              -- المجلد، أو الملف، أو المجلد الذي يجمع ملفاته
  share       TEXT    NOT NULL,              -- المشاركة بحروف صغيرة ("sa7-05")
  bytes       INTEGER NOT NULL CHECK (bytes >= 0),
  files       INTEGER NOT NULL CHECK (files >= 0),
  state       TEXT    NOT NULL CHECK (state IN ('estimated', 'measured', 'partial', 'missing')),
  measured_at INTEGER,                       -- NULL ما دام الحجم تقديراً من الفهرس
  CHECK ((state = 'estimated') = (measured_at IS NULL))
) STRICT;
CREATE INDEX title_sizes_bytes ON title_sizes (bytes DESC);
CREATE INDEX title_sizes_share ON title_sizes (share, bytes DESC);

-- كل قياس للأحجام: الليلي، أو «تحديث الأحجام» من اللوحة
CREATE TABLE size_runs (
  id           INTEGER PRIMARY KEY,
  source       TEXT    NOT NULL CHECK (source IN ('nightly', 'admin')),
  status       TEXT    NOT NULL CHECK (status IN ('running', 'ok', 'partial', 'failed', 'interrupted')),
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  titles_total INTEGER NOT NULL DEFAULT 0,
  titles_done  INTEGER NOT NULL DEFAULT 0,
  bytes        INTEGER NOT NULL DEFAULT 0,
  message      TEXT
) STRICT;
```

| القرار | نصه |
|---|---|
| ق-09.1 | **«المشاهدة» هي ما عدّته البوابة، لا Jellyfin.** البوابة تشغّل الملفات بحسابها دون أن تبلّغ Jellyfin بالتشغيل، فعدّاداته (`PlayCount`) صفر لكل عمل ولا تُقرأ. |
| ق-09.2 | **عدّ يبقى:** `view_events` تُحذف بعد 30 يوماً (FR-803)، فلا تصلح لسؤال «من سنة». الجدول `title_views` يحمل لكل عمل عدد مشاهداته وأولها وآخرها **بلا عنوان ولا جهاز**، يزيد مع كل مشاهدة تُسجَّل ولا يُحذف. المشاهدة الواحدة كما في T104: مرة لكل جهاز وعمل كل 30 دقيقة، وحلقات المسلسل تُحسب له. **السجل يبدأ من أول مشاهدة عُدّت** (على السيرفر 2026-12-04، يوم نُشر `005_stats`): «لم يُشاهد أبداً» معناها «منذ ذلك اليوم»، وكل رد يحمل `viewsSince` والصفحة تقوله في أعلاها، وتنبّه حين تكون المدة المختارة أطول من عمر السجل. |
| ق-09.3 | **الأعمال المعروضة:** الأفلام والمسلسلات والمقاطع المرئية التي لها ملف على الـ NAS. الصوتيات خارج الصفحة (ملفات صغيرة كثيرة). |
| ق-09.4 | **ما يُقاس لكل عمل («وحدته»):** **للمسلسل مجلده كله** (`titles.folder` كما يعطيه Jellyfin، وإلا المجلد الذي يجمع ملفاته): كل ما فيه من ترجمات وصور وملفات لم يقرأها Jellyfin، لأن حذف المجلد يحرّر ذلك كله؛ بشرط ألا يكون تحته ملف لعمل آخر. **ولغيره ملفاته** كما يعرفها الفهرس، ملفاً ملفاً: الفيلم لا يؤخذ مجلده، لأن مجلده في العادة مجلد سنة أو مكتبة فيه أفلام أخرى. المسار المعروض هو المجلد، أو الملف، أو (لعدة ملفات) المجلد الذي يجمعها. |
| ق-09.5 | **القياس في الخلفية ويُحفظ:** تُقرأ أسماء ما في المجلد ثم حجم كل ملف (`stat`)؛ **لا يُفتح ملف**. يجري بعد المزامنة الليلية وفحص المجلدات (قارئ واحد للـ NAS في المرة)، وبزر «تحديث الأحجام». ما لم يُقَس قط أولاً (الأكبر تقديراً أولاً) ثم الأقدم قياساً. سقفه 45 دقيقة ويكمل في المرة التالية من حيث الأقدم. عمل لم يجب الـ NAS عنه يبقى على ما كان؛ وإن لم يجب عن أول خمسة عُدّ الـ NAS متوقفاً وفشل القياس دون أن يغيّر شيئاً. |
| ق-09.6 | **حالة الحجم** (`state`): `estimated` تقدير من الفهرس (مجموع أحجام الملفات التي قرأها Jellyfin) إلى أن يُقاس، فالصفحة تعمل من أول فتح؛ `measured` قيس كله؛ `partial` «على الأقل»: مجلد داخلي لم يُقرأ، أو ملف من ملفاته غير موجود، أو أكثر من 5000 مجلد؛ `missing` المجلد أو الملفات غير موجودة على الـ NAS (حُذفت أو نُقلت والفهرس لم يتحدث بعد)، وحجمها صفر. عمل تغيّر مساره يعود تقديراً. |
| ق-09.7 | **الفلاتر** (كلها في عنوان الصفحة): المكتبة، أو المشاركة (`sa7-05`)؛ والركود: «لم يُشاهد أبداً أو لم يُشاهد منذ المدة» (الافتراضي)، أو «لم يُشاهد أبداً» وحده، أو «شوهد ثم تُرك منذ المدة» وحده، أو «كل الأعمال»؛ والمدة بالأيام أو الأشهر (الشهر 30 يوماً؛ الافتراضي 90 يوماً). **فترة السماح:** ما أُضيف في آخر N يوماً لا يُعرض (الافتراضي 30، و0 يوقفها)؛ تاريخ الإضافة للمسلسل هو تاريخ آخر ملف أُضيف له، فمسلسل وصلته حلقة جديدة محميّ. الفرز الافتراضي بالحجم من الأكبر. **الإجمالي أعلى الصفحة** مجموع أحجام كل ما يطابق الفلاتر (كل الصفحات)، ومعه عدد ما حجمه تقديري. |
| ق-09.8 | **المكررات:** عملان من نوع واحد (فيلمان أو مسلسلان) يُعدّان عملاً واحداً إن حملا **رقم TMDB نفسه** (`titles.tmdb_id`، تكتبه المزامنة)، أو **الاسم نفسه** كما يُقرأ (وللفيلم السنة نفسها أيضاً؛ والاسم الذي كله أرقام لا يُعتدّ به). و**فيلم يحمله Jellyfin بعدة «نسخ»** مكرر بنفسه، ونسخه ملفاته. لكل نسخة: حجمها ومسارها ومكتبتها وجودتها ومشاهداتها. «المساحة الزائدة» لكل عمل: ما تأخذه النسخ عدا أكبرها. |
| ق-09.9 | **المسلسلات في المكررات تحتاج نظراً، والصفحة تقول ذلك:** مسلسل في مجلدَي سنتين عملان في البوابة (T058c، القاعدة 2) باسم واحد ورقم واحد، وهما في العادة **جزآن لا نسختان**. تُقارن حلقات النسخ بالموسم والرقم (`sharedEpisodes`)؛ إن لم تشترك في حلقة واحدة وُسمت المجموعة «أجزاء على الأرجح»، ورُتّبت آخراً، ولم تدخل في إجمالي المساحة الزائدة. وإن اشتركت فقد تكون أجزاء رُقّمت حلقاتها بالأرقام نفسها (جزء جديد ملفاته `01`، `02`… بلا علامة موسم): الحكم للمالك بمجلد السنة وعدد الحلقات. |
| ق-09.10 | **للقراءة فقط.** لا مسار في الخلفية يحذف أو ينقل، لا على الـ NAS ولا في Jellyfin، ولا زر لذلك في الصفحة: تقرير، ومسار يُنسخ. |
| ق-09.11 | **الاحتفاظ:** آخر 100 قياس في `size_runs` (الصيانة الليلية). قياس قطعه توقف الخلفية يُكتب `interrupted` عند الإقلاع. `title_views` لا يُنظَّف. |
| ق-09.12 | **لم يُبنَ (معروض على المالك):** نسخ الحلقة الواحدة داخل المسلسل نفسه (ملفان للحلقة في مجلد واحد)؛ حفظ الفلاتر بين الزيارات (تبقى في عنوان الصفحة ما دامت مفتوحة)؛ إيقاف القياس الليلي بإعداد. |

# 012_match_names — الاسم الطويل للفريق، والقاموس المدمج للأسماء العربية (القرار ق-10، T128)

**القرارات ق-10.1 إلى ق-10.10 اعتمدها المالك يوم 2026-12-08 بعد نشر T128 على السيرفر.**

*(طلبه المالك 2026-12-07: أسماء الفرق والبطولات تظهر للمشترك بالعربية تلقائياً من قاموس مدمج بلا API خارجي، ويعدّل المدير أي اسم من صفحة المباريات فيُحفظ لكل مباريات الفريق القادمة، وما لا ترجمة له يظهر باسمه الأصلي إلى أن يُترجم بضغطة زر.)* الكود في `backend/src/matches/dictionary.ts` (القاموس المدمج) و`backend/src/matches/names.ts` (المفاتيح والبحث في القاموسين) و`backend/src/matches/admin.ts` (`setName`، `listBuiltin`)، والعقد §6.7 و§3.12، والصفحة `frontend/src/admin/Matches.tsx`.

```sql
-- الاسم الطويل كما في المصدر، حين يختلف عن القصير
ALTER TABLE matches ADD COLUMN home_full TEXT;
ALTER TABLE matches ADD COLUMN away_full TEXT;
```

`matches.home` و`matches.away` يبقيان كما هما: الاسم القصير من المصدر (`shortName`)، وبه يُعرض الفريق في اللوحة ويُحفظ اسمه في `name_map`. العمودان الجديدان فارغان بعد الترحيل، ويملؤهما أول جلب (خلال ربع ساعة). المباراة اليدوية لا اسم طويلاً لها. **القاموس المدمج ليس جدولاً**: يُشحن مع الكود، و`name_map` يبقى للمالك وحده.

| القرار | نصه |
|---|---|
| ق-10.1 | **القاموس المدمج ملف في الكود، لا جدول.** `dictionary.ts`: 478 نادياً ومنتخباً و63 بطولة (الدوريات الأوروبية الخمسة الكبرى وما تحتها، وهولندا والبرتغال والبرازيل، وأندية دوري الأبطال المعتادة، وأندية دوري روشن، وأشهر الأندية العربية والأفريقية والآسيوية، ومنتخبات العالم، والبطولات الأوروبية والعربية والقارية). لكل صف اسمه العربي وكل تهجئة معروفة له. لا يُطلب شيء من خارج السيرفر، ولا إعداد. يزيد بالنشر؛ وما ينقصه يسمّيه المالك من اللوحة فوراً (ق-10.5). *(لم يُجعل صفوفاً في `name_map`: الترحيل لا يُعدَّل بعد نشره، وصفوفه لا تُميَّز عما كتبه المالك.)* |
| ق-10.2 | **القاموس المدمج يُبحث فيه بتسامح** (`teamKey`): تُهمل العلامات (Atlético = Atletico، وهذا غير t7)، وحالة الأحرف، والترقيم (`Bodø/Glimt`، `M'gladbach`، `Al-Hilal`)، ولواحق الأندية (FC، CF، AC، SC، SV، «Club»، «Calcio»…)، والأرقام المنفردة (`1. FSV Mainz 05` = Mainz). البطولات تحتفظ بأرقامها وكلماتها (`Ligue 1` غير `Ligue 2`). **قاموس المالك لم يتغير (t7):** الاسم كما يكتبه المصدر حرفاً بحرف، عدا حالة الأحرف والمسافات. اختبار يمنع أن تقع تهجئة واحدة على صفّين. |
| ق-10.3 | **الاسم الطويل فرصة ثانية.** football-data.org يعطي اسماً قصيراً («Man City»، «Barça»، «Atleti») وطويلاً («Manchester City FC»). المحفوظ والمعروض هو القصير كما كان؛ والطويل يُحفظ بجانبه (`home_full`، `away_full`) ويُجرَّب في القاموس المدمج حين لا يُعرف القصير. قاموس المالك لا يُبحث فيه بالطويل: المالك يسمّي ما تعرضه له صفحته. |
| ق-10.4 | **الترتيب:** اسم المالك لهذا الاسم بعينه، ثم القاموس المدمج (بالقصير ثم الطويل)، ثم الاسم كما في المصدر. **واسم المالك لأي تهجئة من فريق مدمج يسري على كل تهجئاته:** يسمّي «Man City» مرة فيتبعه «Manchester City FC». إن سمّى تهجئتين لفريق واحد باسمين، فلكل تهجئة اسمها وللبقية الأحدث. حذف اسمه يعيد الاسم المدمج. |
| ق-10.5 | **«هذا الاسم يظهر هكذا من الآن»:** `PUT /api/admin/name-map` `{ kind, source, nameAr }` يعدّل اسم المالك إن وُجد ويكتبه إن لم يوجد، فلا يحتاج الزر أن يعرف أيهما. في صف المباراة: «ترجمة» بجانب الاسم الذي لا ترجمة له، و«الأسماء العربية» لفريقَي المباراة (مع مصدر كل اسم: القاموس المدمج، أو أسماؤك، أو بلا اسم). وفي تبويب «القاموس»: القاموس المدمج يُبحث فيه بالإنجليزية أو العربية ويُعدَّل اسمه. |
| ق-10.6 | **الترجمة عند العرض لا عند الجلب** (كما كانت): المحفوظ في `matches` اسم المصدر. فالاسم الذي يُحفظ يسري فوراً على مباريات الفريق المحفوظة والقادمة بلا إعادة جلب، وتصحيح القاموس المدمج بنشر جديد يسري كذلك. |
| ق-10.7 | **الاحتياط:** ما ليس في أي قاموس يظهر للمشترك كما يكتبه المصدر (FR-403). وفي اللوحة يُعلَّم بزر «ترجمة»، ويُعدّ في شارة تبويب «القاموس» وفي «أسماء بلا ترجمة» (z7)، وصار العدّ بعد القاموس المدمج وبالاسمين القصير والطويل. |
| ق-10.8 | **المباراة اليدوية تُترجم كغيرها:** فريق كُتب بالإنجليزية («Al Hilal») يظهر بالعربية. ما كُتب بالعربية يبقى كما هو ولا يُعرض له زر. |
| ق-10.9 | **z2 تغيّر:** بطولة من الاثنتي عشرة المجانية تُضاف فيأتي اسمها العربي من القاموس المدمج، ولا يُكتب لها صف في `name_map` (كان يُكتب). اسم المالك لها يبقى إن وُجد. الأربعة التي كتبها الترحيل `004` باقية وتقول ما يقوله القاموس المدمج. |
| ق-10.10 | **عُرض على المالك واعتمده مع T128 (2026-12-08):** (أ) الأسماء جُمعت من المعرفة العامة دون قوائم المصدر (لا مفتاح له هنا)، فقد يكتب المصدر فريقاً بتهجئة لم تُحسب؛ يظهر عندها بالإنجليزية ويُسمّى بزر. (ب) أندية إسرائيل ومنتخبها لم تُوضع في القاموس المدمج: تظهر كما يكتبها المصدر، وتسميتها للمالك. (ج) لا توجد للمشترك «صفحة مباريات» غير كارت الرئيسية؛ الاسم العربي يظهر في الكارت وفي صفحة المباريات بلوحة الإدارة. صفحة مباريات للمشترك (الأمس واليوم والغد) لم تُبنَ. (د) أسماء أندية اليمن لم تُوضع (مبارياتها يدوية وتُكتب بالعربية). |

# 013_free_cards — «الكروت المجانية»: الفئات والدفعات والكروت وسجل الفائزين (القرار ق-11، T129.1)

*(طلبه المالك 2026-12-07: يرفع كروت شبكته في فئات، والبوابة توزّعها على المشتركين بثلاث طرق يشغّل منها ما يشاء (ساعة الحظ، الكنز المخفي، توقّع المباراة)، ولا يأخذ كرتٌ واحد طريقه إلى شخصين.)* **اعتمد المالك الخطة (`free-cards-plan.md`) والقرارات ق-11.1 إلى ق-11.24 يوم 2026-12-07** مع أجوبته الخمسة (نوع التوقع باختياره لكل مباراة والافتراضي الأرقام؛ «أيهما طابق» افتراضياً مع خيار «الجهاز فقط»؛ كروت التوقع خارج السقف ومنع التكرار؛ اعتماد النتيجة بزر منه؛ الكرت رقم واحد في السطر). **ق-11.25 إلى ق-11.29، وحروف الكرت اللاتينية في ق-11.4، اختارها Claude أثناء T129.1 واعتمدها المالك مع T129.1 يوم 2026-12-07.**

**T129.1 (هذا الترحيل وما معه)** يبني الأساس وحده: الكود في `backend/src/cards/` (`codes.ts` قراءة الملف، `store.ts` الفئات والرفع والأرقام والسجل، `claim.ts` السحب الذري، `settings.ts`، `admin.ts` المسارات)، والعقد §6.11. **لا مسار للمشترك بعد، ولا صفحة في اللوحة:** الطرق الثلاث وصفحة الإدارة في T129.2 إلى T129.6. ما في القرارات عن ساعة الحظ والكنز والتوقع و«كروتي» معتمد ولم يُبنَ.

```sql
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
```

حالات الكرت: **في فئته متاحاً** (`pool_id`، بلا `round_id`، `available`)؛ **محجوزاً لمباراة من فئته** (`pool_id` و`round_id`، `reserved`)؛ **خاصاً بمباراة لم يُصرف** (`round_id` بلا `pool_id`، `available`)؛ **مصروفاً** (`won`، وله صف واحد في `card_wins`). القيود الثلاثة في `cards` تمنع ما عداها.

**السحب (`claimCard`):** معاملة واحدة `BEGIN IMMEDIATE`: تُقرأ الإعدادات وآخر كرت للشخص والفئة وعدد اليوم وحصة الطريقة، ثم يُؤخذ أقدم كرت متاح ويُكتب الفائز، كلها أو لا شيء. القفل يُمسك من أول قراءة، فلا سحب آخر، من هذه العملية أو غيرها، يقرأ المخزون بينهما. والاختبار `tests/integration/cards-race.test.ts` يطلق ثماني عمليات Node على ملف قاعدة واحد، مئتَي سحب على عشرة كروت.

| القرار | نصه |
|---|---|
| ق-11.1 | **زر عام واحد** (`cards.enabled`، موقوف افتراضياً). وهو موقوف: لا عدّاد ولا صندوق ولا توقّع عند أي مشترك، وكل طلب سحب يُرفض. **الكروت التي رُبحت قبل الإيقاف تبقى ظاهرة لأصحابها** في «كروتي». |
| ق-11.2 | **الفئة (Pool) هي وحدة المخزون.** كل كرت في فئة واحدة، ولكل فئة رصيدها: متاح، محجوز لمباراة، مصروف. الفئة تُسمّى وتُرتَّب وتُؤرشَف؛ لا تُحذف ما دام فيها كرت أو تسحب منها طريقة. طريقة مفعّلة بلا فئة مختارة، أو فئتها فارغة، لا تصرف شيئاً، واللوحة تنبّه. |
| ق-11.3 | **الرفع إلى فئة يختارها المالك** (أو ينشئها في لحظتها)، مع وصف اختياري للدفعة يُحفظ في سجل الدفعات. |
| ق-11.4 | **قراءة الملف:** سطر لكل كرت؛ تُحذف المسافات حول السطر وعلامة BOM والأسطر الفارغة. الكرت 3 إلى 64 حرفاً **من الحروف اللاتينية والأرقام والرموز الظاهرة** (ASCII) بلا مسافة داخله: رقم واحد في السطر، بلا اسم مستخدم وكلمة مرور منفصلين *(جواب المالك 5)*. ما خالف ذلك (مسافة في الوسط، أرقام هندية، علامة خفية لُصقت معه) يُعدّ «غير صالح» ولا يُرفع، ويُعرض أوله برقم سطره. حتى 20,000 كرت في الرفع الواحد، ونص الملف حتى مليون حرف (حد Nginx القائم 1 ميجابايت). |
| ق-11.5 | **لا يدخل كرت مرتين أبداً:** الرقم فريد في القاعدة كلها، في كل الفئات وكروت المباريات، مصروفاً كان أو متاحاً. المكرر داخل الملف نفسه يُحسب مرة. |
| ق-11.6 | **معاينة قبل الحفظ:** بعد اختيار الملف تعرض اللوحة «جديد 480، مكرر 15، غير صالح 5» مع أول المكررات، ثم زر «أضف 480 كرتاً». وللمالك أن يحذف الكروت **المتاحة** من دفعة رفعها خطأً (فتُرفع من جديد لو أراد)؛ الكرت المصروف لا يُحذف من السجل. |
| ق-11.7 | **السحب معاملة واحدة مغلقة** (`BEGIN IMMEDIATE`): فحص التشغيل والسقف ومنع التكرار وحصة الطريقة، ثم أخذ أقدم كرت متاح في الفئة وتسجيل الفائز، كلها معاً أو لا شيء. وفوقها قيد في القاعدة نفسها: الكرت لا يُسجَّل لفائزَين (`UNIQUE`). اختبار يطلق مئتَي سحب متزاحم على عشرة كروت ويتحقق: عشرة فائزين، عشرة كروت مختلفة. |
| ق-11.8 | **«اليوم» هو يوم اليمن** (UTC+3)، كما في المباريات والطلبات: المصروف اليوم والسقف اليومي وساعة الحظ تُحسب به. |
| ق-11.9 | **السقف اليومي** (`cards.daily_cap`؛ 0 = مفتوح): أقصى ما يُصرف في اليوم من **ساعة الحظ والكنز معاً**. عند بلوغه تتوقف الطريقتان إلى منتصف الليل، واللوحة تقول ذلك. كروت التوقّع خارجه (ق-11.21). |
| ق-11.10 | **من هو «الشخص»:** معرّف الجهاز العشوائي الذي يحفظه المتصفح (المستعمل في التحميل منذ ق-01)، وعنوان الـ IP الحقيقي كما يراه Nginx. **`cards.repeat_by` يحدد بماذا يُعرف** *(طلبه المالك عند الاعتماد)*: `either` (الافتراضي) أيهما طابق: الجهاز نفسه ولو تغيّر عنوانه، والعنوان نفسه ولو مُسحت بيانات المتصفح؛ أو `device` الجهاز وحده، لشبكة يعطي فيها الهوتسبوت العنوان نفسه لمشترك آخر (ويُتجاوز بمسح بيانات المتصفح). **متصفح لا يرسل معرّفاً يُعرف بعنوانه في الحالين.** |
| ق-11.11 | **منع التكرار** (`cards.repeat_block`، مفعّل افتراضياً) **والمدة** (`cards.repeat_days`، من 1 إلى 365، الافتراضي 7): من أخذ كرتاً من ساعة الحظ أو الكنز لا يأخذ غيره منهما قبل انقضاء المدة. **وهو معطَّل** يبقى حدّ أدنى ثابت: كرت واحد للشخص في ساعة الحظ الواحدة، حتى لا يفرغها شخص بضغطات متتالية. |
| ق-11.12 | **كرت الفائز يُعرض له من جديد:** من عاد وهو ممنوع يرى كرته السابق مع «نسخ الكرت» ومتى يحق له السحب ثانية، لا رسالة رفض. **الكرت يُعرض للجهاز نفسه**؛ ولعنوانٍ جاء منه متصفح لم يُرَ من قبل (مُسحت بياناته)، كما في ق-01. جهاز آخر معروف على العنوان نفسه يرى «صُرف كرت لهذا الخط» دون الرقم. ***(عدّله T141.8، 2026-12-25، ق-11.154:** الرقم للجهاز الذي ربحه وحده؛ لا يُعرض لمتصفح جديد على العنوان.)* |
| ق-11.13 | **ساعة الحظ:** وقت بدء يومي بتوقيت اليمن، وعدد كروت، وفئة، ومدة (`cards.lucky.minutes`، الافتراضي 60). تنتهي بانقضاء المدة أو نفاد عددها أو بلوغ السقف اليومي، أيها أسبق. ما لم يُسحب لا يُرحَّل إلى الغد. |
| ق-11.14 | **العدّاد بساعة السيرفر لا الجوال:** الرد يحمل وقت السيرفر وموعد البدء، فجوال ساعته خاطئة يعدّ صحيحاً. الزر يظهر عند الصفر، والسيرفر يرفض أي سحب قبل الموعد. الأسبق وصولاً إلى السيرفر هو الفائز. |
| ق-11.15 | *(T130: الشرط صار المشاهدة لا التصفح، ق-11.62 وق-11.73.)* **الكنز المخفي، الحظ يُحسم في السيرفر:** الجوال يعدّ الصفحات والوقت، وحين يبلغ ما حدده المالك (`cards.treasure.pages` أو `cards.treasure.seconds`، أيهما سبق) يسأل السيرفر، فيرمي السيرفر النرد بنسبة يحددها المالك (`cards.treasure.chance`، الافتراضي 20%). إن أصاب أعطى الجوال **تذكرة موقّعة تعيش دقيقتين**، فيظهر الصندوق؛ والضغط عليه يسحب الكرت بالتذكرة. لا كرت بلا تذكرة، ولا رمية ثانية للشخص قبل مرور المدة نفسها. فمن ينادي المسار بسكربت لا يكسب أكثر ممن يتصفح. |
| ق-11.16 | *(T130: لا صفحات تُعدّ، والصندوق يظهر بعد الخروج من المشغّل، ق-11.62 وق-11.65.)* **صفحات الكنز:** التبويبات والأقسام وصفحات الأعمال والبحث والبث المباشر. **لا يظهر الصندوق فوق مشغل الفيديو** ولا في لوحة الإدارة. التذكرة لا تحجز كرتاً: إن نفد المخزون قبل الضغط قال الصندوق «سبقك غيرك، حظاً أوفر». وللكنز حصة يومية اختيارية (`cards.treasure.daily`؛ 0 = السقف العام وحده). |
| ق-11.17 | **توقّع المباراة يُفعَّل لمباراة بعينها**، من صف المباراة في صفحة «المباريات» أو من تبويب «التوقعات» في صفحة الكروت: نوع التوقع، وعدد كروت الفائزين، ومصدرها (فئة، أو كروت خاصة). يُقفل عند صافرة البداية بساعة السيرفر. مباراة أُجّلت أو أُلغيت: تُلغى جولتها وتعود كروتها. |
| ق-11.18 | **نوع التوقع يختاره المالك لكل مباراة:** «النتيجة بالأرقام» (2–1)، أو «الفائز أو التعادل». الافتراضي النتيجة بالأرقام. *(§8 السؤال 1.)* |
| ق-11.19 | **«كروت خاصة لهذه المباراة»:** مربع نصي يُلصق فيه كرت أو أكثر (سطر لكل كرت، بفحص الرفع نفسه ومنع التكرار نفسه). تُحفظ للمباراة وحدها ولا تدخل رصيد أي فئة. ما بقي منها بعد التوزيع يُعرض للمالك لينقله إلى فئة أو يحذفه. |
| ق-11.20 | **كروت الفئة تُحجز للمباراة عند التفعيل:** العدد المخصص يخرج من «المتاح» إلى «محجوز لمباراة»، فلا تأخذه ساعة الحظ قبل نهاية المباراة. الباقي بلا فائز يعود إلى الفئة عند التوزيع أو الإلغاء. |
| ق-11.21 | **توقع واحد للشخص في المباراة** (للجهاز وللعنوان)، ويعدّله قبل الصافرة فيصير وقته وقت آخر تعديل. **الفائزون: أصحاب التوقع الصحيح، الأسبق وقتاً فالأسبق، إلى العدد المخصص.** كروت التوقّع **خارج السقف اليومي وخارج منع التكرار** (العدد حدده المالك للمباراة، والفوز بالتوقع لا بالسحب)، وتظهر في الإحصاءات والسجل كغيرها. *(§8 السؤال 3.)* |
| ق-11.22 | **التوزيع بعد اعتماد النتيجة في اللوحة:** للمباراة اليدوية يكتب المالك النتيجة؛ وللمباراة المجلوبة تُعرض نتيجة المصدر جاهزة، وزر واحد «اعتمد النتيجة ووزّع الكروت» مع عدد الفائزين قبل الضغط. بعد التوزيع لا تُغيَّر النتيجة. *(§8 السؤال 4.)* |
| ق-11.23 | **الفائز يرى كرته عند دخوله البوابة:** لوحة تهنئة فيها الكرت و«نسخ الكرت»، مرة واحدة، ثم يبقى الكرت في «كروتي» (صفحة «المزيد») طوال مدة منع التكرار أو 30 يوماً، أيهما أطول. نسخة منه تبقى على الجوال نفسه. |
| ق-11.24 | **الأرقام لا تُكتب في أي سجل ولا عنوان:** سجلات الخلفية تذكر رقم الصف لا رقم الكرت، ومعرّف الجهاز يُرسَل في جسم الطلب لا في العنوان (سجل Nginx يحفظ العناوين). ردود الكروت `no-store`. الأرقام في القاعدة نصاً كما رُفعت (والقاعدة ونسخها على السيرفر وحده، واللوحة من السيرفر وحده). |
| ق-11.25 | **ترحيلان لا واحد:** `013_free_cards` يحمل ما يبنيه T129.1 وحده (الفئات، الدفعات، الكروت، سجل الفائزين). جدولا التوقع (`prediction_rounds`، `predictions`) يأتيان في ترحيل T129.5 مع كودهما واختباراتهما، لأن الترحيل لا يُعدَّل بعد نشره. أعمدة `round_id` موجودة من الآن **بلا قيد مرجعي** (كما `match_rules.channel_id`)، حتى لا يُعاد بناء جدول الكروت حينها. |
| ق-11.26 | **ترتيب الفحص عند السحب:** الزر العام، ثم الشخص (فمن عاد يرى كرته ولو نفد المخزون أو بُلغ السقف)، ثم الفئة، ثم السقف اليومي، ثم حصة الطريقة، ثم المخزون. **أقدم كرت رُفع يُصرف أولاً.** |
| ق-11.27 | **الأرشفة تجميد:** فئة مؤرشفة لا يُرفع إليها ولا يُسحب منها، وكروتها باقية ورصيدها خارج «المتاح»، وتُعاد بزر. **الحذف** لفئة لم يُرفع إليها شيء قط؛ غيرها تُؤرشف ليبقى سجلها. |
| ق-11.28 | **«أين هذا الكرت؟»** (`POST /api/admin/cards/find`): حالة كرت بعينه، وفئته ودفعته، ومن أخذه ومتى؛ لمشترك يقول إن كرته لم يعمل. الرقم في جسم الطلب لا في العنوان (ق-11.24)، ولذلك يُصفّى سجل الفائزين باليوم والطريقة والفئة والعنوان، لا برقم الكرت. |
| ق-11.29 | **الأرقام الأربعة:** «المتاح» ما في الفئات غير المؤرشفة. «محجوز لمباريات» ما حُجز من فئة مع الكروت الخاصة التي لم تُصرف. «المصروف اليوم» بيوم اليمن، من كل الطرق. «الإجمالي» كل ما صُرف منذ البداية. |
| ق-11.30 | **صفحة اللوحة (T129.2، اعتمدها المالك 2026-12-07 مع ق-11.31 إلى ق-11.33):** «الكروت المجانية» بين «المباريات» و«المختارات»، والزر العام فوق أربعة تبويبات: «نظرة عامة»، «الفئات والرفع»، «الإعدادات»، «سجل الفائزين» (ومعه «أين هذا الكرت؟»). التبويب وفلاتر السجل وصفحته في عنوان الصفحة، فإعادة التحميل تبقيها. إعدادات كل طريقة توزيع وفئتها تُضاف إلى الصفحة مع الطريقة نفسها (T129.3 إلى T129.5). |
| ق-11.31 | **الملف يُقرأ في المتصفح بترميزه:** UTF-8 (بعلامة BOM أو بدونها)، وUTF-16 كما تحفظ المفكرة في Windows ملف «Unicode» (بالعلامة، أو بدونها حين تكون بايتات أحد الجانبين فارغة في أول 64 بايتاً). ثم تُوحَّد نهايات الأسطر إلى `\n` قبل الإرسال (أرقام الأسطر عند الخلفية كما هي). **«الملف أكبر مما يُرفع مرة واحدة»** يُقال قبل أي إرسال حين يتجاوز الطلب نفسه 1,040,000 بايت (حد Nginx ميجابايت واحد، مع هامش)، والملف فوق 8 ميجابايت لا يُقرأ أصلاً. ورد `413` من Nginx يُقال بالرسالة نفسها. |
| ق-11.32 | **ما يُسأل قبله:** «استرداد المتاح» من دفعة بسؤال تأكيد يقول كم كرتاً يُحذف وأن المصروف والمحجوز يبقيان. **«حذف» الفئة** يظهر لفئة بلا كرت متاح ولا محجوز ولا مصروف فقط، ورفض الخلفية (رُفع إليها من قبل) يُعرض كما هو. |
| ق-11.33 | **الإعدادات تُرسَل بما تغيّر وحده،** عبر `PUT /api/admin/settings` (فتُكتب في `settings_audit`). عدد الأيام لا يمنع الحفظ ما دام منع التكرار معطَّلاً. السقف «مفتوح» يُرسَل `0`. |
| ق-11.34 | **ساعة الحظ (T129.3، اعتمدها المالك 2026-12-07 مع ق-11.35 إلى ق-11.40) — من يسأل:** المسار `GET /api/cards/lucky` يقرأ معرّف المتصفح من الرأس `X-Sa7-Device` (طلب GET بلا جسم)، و`POST /api/cards/lucky/draw` من جسمه. لا يمرّ في العنوان أبداً، ولا يكتبه Nginx في سجله. رأس ليس معرّفاً يُعدّ «بلا معرّف» ولا يُفشل القراءة. |
| ق-11.35 | **النافذة:** تفتح كل يوم في `cards.lucky.start` بتوقيت اليمن، لمدة `cards.lucky.minutes` (5 إلى 720 دقيقة، الافتراضي 60)، بـ`cards.lucky.count` كرتاً (الافتراضي 20) من `cards.lucky.pool`. ساعة تبدأ مساءً قد تمتد بعد منتصف الليل إلى اليوم التالي. **تنتهي** بانقضاء مدتها، أو صرف عددها، أو فراغ الفئة، أو بلوغ السقف اليومي، أيها أسبق؛ وما لم يُسحب لا يُرحَّل إلى الغد. تغيير الموعد يسري من الساعة التالية؛ ساعة مفتوحة تبقى بالموعد الذي فتحت به ما دام الموعد الجديد لا يجعلها مغلقة. |
| ق-11.36 | **لا تظهر للمشترك** حين يكون الزر العام موقوفاً، أو ساعة الحظ موقوفة، أو لم تُختر فئة، أو حُذفت الفئة أو أُرشفت. **وتظهر** والفئة فارغة: بعدّادها، ثم «نفدت الكروت» عند فتحها؛ واللوحة تنبّه المالك قبل ذلك («الفئة فارغة»). |
| ق-11.37 | **ما يقوله الرد للجوال:** وقت السيرفر، وموعد الساعة الجارية أو التالية ونهايتها، وعددها، وما صُرف منها، وما بقي (أقل الثلاثة: باقي العدد، وما في الفئة، وما بقي من السقف اليومي)، وسبب انتهائها مبكراً («نفدت»، أو «انتهت كروت اليوم»)، و«ساعة اليوم» التي انتهت إن كانت انتهت اليوم، وكرت هذا الشخص إن كان له كرت (بالقواعد نفسها التي يرفض بها السحب: منع التكرار، وإلا كرت الساعة نفسها)، ومتى يحق له كرت جديد. **العدّاد بساعة السيرفر:** الجوال يحسب الفرق بين ساعته ووقت السيرفر عند وصول الرد. |
| ق-11.38 | **رد السحب:** `201` لمن أخذ كرتاً، و`200` مع السبب لمن لم يأخذ: `not_open` (قبل الموعد أو بعد النهاية)، `repeat` (له كرت؛ ومعه الكرت ومتى يحق له غيره)، `quota` أو `empty` («سبقك غيرك»)، `daily_cap`، `closed` (أُوقفت أو تغيّرت فئتها). ومع الرد الحالة الجديدة، فلا يحتاج الجوال طلباً ثانياً. رقم الكرت لا يُكتب في سجل الخلفية: السطر يذكر الطريقة ونوع الجهاز. |
| ق-11.39 | **بطاقة الرئيسية:** فوق «مباريات اليوم». تسأل كل دقيقة، وكل 5 ثوانٍ والساعة مفتوحة أو حين يبقى على فتحها دقيقتان أو أقل، وفور وصول العدّاد إلى الصفر. الكرت بخط كبير من اليسار إلى اليمين مع «نسخ الكرت». الحركة (النبض) تتوقف لمن أوقف الحركة في جواله. لا شيء للمشترك عند خطأ أو صيانة أو إخفاء: البطاقة تختفي. |
| ق-11.40 | **في اللوحة:** تبويب «طرق التوزيع» بين «الفئات والرفع» و«الإعدادات» (كان في الخطة §3)، فيه بطاقة ساعة الحظ: زر تشغيلها، والموعد، والمدة، والعدد، والفئة من قائمة الفئات غير المؤرشفة، والحالة الآن («تفتح اليوم 9:00 م»، «مفتوحة: صُرف 7 من 20»)، وتنبيه لكل سبب يخفيها عن المشترك. بطاقتا الكنز والتوقع تقولان إنهما في الأجزاء التالية. |
| ق-11.41 | *(**عدّله ق-11.62 في T130:** لا تُعدّ الصفحات، بل المشاهدة.)* **الكنز المخفي (T129.4) — ما يعدّه الجوال:** الصفحات التي تُفتح من التبويبات والأقسام وصفحات الأعمال والبحث وقائمة البث (`/tab/`، `/section/`، `/browse`، `/title/`، `/search`، `/live`)، والوقت الذي يقضيه عليها والصفحة ظاهرة. لا تُعدّ الرئيسية ولا المفضلة وسجل المشاهدة و«المزيد» والمساعدة، ولا المشغل (`/watch/`، `/live/<قناة>`). حين يبلغ `cards.treasure.pages` صفحة أو `cards.treasure.seconds` ثانية، أيهما أسبق، يطلب رمية ويبدأ العدّ من جديد. الصفحة التي يُفتح عليها الموقع تُعدّ إن كانت منها. لا يُعدّ شيء والرمية في الطريق أو الصندوق ظاهر أو نافذته مفتوحة. العدّاد في ذاكرة الصفحة: يبدأ من الصفر عند إعادة التحميل. |
| ق-11.42 | **متى يُعرض:** كساعة الحظ (`cards/offer.ts`): الزر العام، وزر الكنز، وفئته موجودة وغير مؤرشفة. وإلا لا يعدّ الجوال شيئاً ولا يطلب. |
| ق-11.43 | *(T130: الإيقاع صار رصيد المشاهدة، ق-11.73؛ والمستثنى يُخبَر، ق-11.69.)* **الرمية في السيرفر:** لا رمية للشخص (جهازه أو عنوانه) قبل `cards.treasure.seconds` من رميته السابقة (بهامش ثانيتين لساعة الجوال)؛ و**لا صندوق** لمن لا يُعطى كرتاً أصلاً: فئة فارغة، أو سقف يومي بُلغ، أو حصة الكنز اليومية بُلغت، أو منع التكرار يمنعه؛ وإلا فالاحتمال `cards.treasure.chance` من مئة. الرد واحد في كل حالات «لا صندوق»، فلا يكشف السبب. |
| ق-11.44 | **التذكرة:** يوقّعها السيرفر بمفتاح مشتق من `SA7_GRANT_SECRET` لهذا الغرض وحده (وبلا ذلك المفتاح مفتاح عشوائي ما دامت الخلفية تعمل)، مربوطة بعنوان الجوال ومعرّفه، صالحة دقيقتين، ولمرة واحدة. لا تحجز كرتاً: من فتح الصندوق بعد نفاد الفئة قيل له «سبقك غيرك، حظاً أوفر». ما يتذكره السيرفر من الرميات والتذاكر المستعملة في الذاكرة، يُنسى عند إعادة تشغيل الخلفية: تذكرة من الدقيقتين السابقتين لإعادة التشغيل تُفتح بعدها ولو فُتحت قبلها، ومنع التكرار هو ما يمنع كرتاً ثانياً حينها (وبلا `SA7_GRANT_SECRET` لا تُفتح تذكرة أقدم من إعادة التشغيل). |
| ق-11.45 | **حصة الكنز اليومية** (`cards.treasure.daily`): أقصى ما يصرفه الكنز في يوم اليمن، داخل السقف اليومي العام؛ `0` بلا حصة خاصة. |
| ق-11.46 | *(**عدّله ق-11.65 في T130:** يظهر بعد الخروج من المشغّل؛ وبطاقة اللوحة بـق-11.71.)* **الصندوق:** عائم فوق شريط التنقل (وفوق مشغل الصوت إن كان ظاهراً) في جهة البداية، يهتز قليلاً (تتوقف الحركة لمن أوقفها)، ويختفي عند انتهاء تذكرته، وله زر «إخفاء». لا يظهر على صفحة المشغل. الضغط يفتحه: الكرت بخط كبير و«نسخ الكرت»، أو سبب عدم الربح؛ ومن له كرت من قبل يرى كرته ومتى يحق له جديد. إن لم يصل رد (انقطاع، ضغطات كثيرة، صيانة) بقي الصندوق وتحته السبب، فتذكرته ما زالت صالحة. **وفي اللوحة** بطاقة الكنز في «طرق التوزيع»: زر تشغيله، والصفحات، والثواني، والاحتمال، والحصة اليومية، والفئة، وما صُرف اليوم، وتنبيه حين يتوقف للجميع (الفئة فارغة، السقف أو الحصة بُلغت). |
| ق-11.47 | **الجولة تعرف مباراتها بالمصدر ورقمها فيه** (`provider`، `provider_match_id`) لا برقمها في `matches`: مباراة نقلها المصدر إلى يوم آخر تُحذف وتعود برقم جديد. ومعها نسخة من الأسماء كما تُعرض وموعد الصافرة (المباريات تُحذف بعد 7 أيام). ما دامت المباراة في القاعدة تتبعها الجولة المفتوحة: موعدها وأسماؤها؛ وإن صارت `postponed` أو `cancelled` أُلغيت الجولة وحدها وعادت كروت فئتها (ق-11.17). مباراة ذهبت من القاعدة تبقى جولتها كما هي، ويعتمد المالك نتيجتها بيده. يجري هذا قبل كل قراءة أو تغيير للجولات. |
| ق-11.48 | **زر `cards.predict.enabled`** (موقوف افتراضياً) يُظهر التوقع للمشتركين مع الزر العام. وهما موقوفان لا يرى المشترك شيئاً ولا يُقبل توقع، **لكن المالك يفتح المباريات ويعتمد النتائج ويوزّع**: الكروت محجوزة للمباراة، والاعتماد فعله هو. |
| ق-11.49 | **الفتح:** من فئة بعدد فائزين (1 إلى 10000) تُحجز له **أقدم الكروت المتاحة** فيها فوراً، ويُرفض إن لم يكفِ المتاح. أو كروت تُلصق للمباراة فيكون **كل كرت جديد فائزاً**، بفحص الرفع نفسه ودفعة خاصة بالمباراة. لمباراة لم تبدأ ولم تؤجَّل، وجولة واحدة للمباراة (إلا ما أُلغي). **التعديل قبل الصافرة فقط:** النوع ما لم يتوقع أحد، وعدد فائزي الفئة (يُحجز المزيد أو يعود الأحدث)، وكروت خاصة أخرى. |
| ق-11.50 | **من هو الشخص في التوقع:** قاعدة `cards.repeat_by` نفسها (الجهاز أو العنوان، أو الجهاز وحده)، ومتصفح بلا معرّف يُعرف بعنوانه. توقعه الثاني تعديل للأول، ومتصفح بلا معرّف حصل على معرّف يأخذ توقعه في «أيهما طابق». |
| ق-11.51 | **توقع أُرسل بعد الصافرة الحقيقية لا يُحسب:** إن قدّم المصدر موعد الصافرة بعد أن توقّع ناس، يُحسب عند الاعتماد ما سبق الموعد الأخير وحده، ويُعرض للمالك عدد ما استُبعد. |
| ق-11.52 | **ما يراه المشترك بعد التوزيع:** «مبروك! أصبت التوقع» وكرته مع «نسخ الكرت»، أو «أصبت التوقع، لكن سبقك غيرك إلى الكروت.»، أو «لم يصب توقعك هذه المرة.». الكرت يظهر بقاعدة ق-11.12 (جهاز آخر على العنوان له كروته يرى أن الخط فاز لا الرقم). `seen_at` يُترك لـ T129.6 (لوحة التهنئة عند الدخول). |
| ق-11.53 | **في الكارت:** تحت المباراة المفتوحة «توقّع واربح · N كروت»، ولوحة فيها النتيجة بزرّي زيادة ونقص لكل فريق أو ثلاثة أزرار، والتوقع يُكتب بأسماء الفريقين («الهلال 2، النصر 1») لا «2 - 1» وحدها في سطر من اليمين. يسأل الكارت من جديد بعد ثانية من أقرب صافرة (بثواني السيرفر). |
| ق-11.54 | **الحدود:** التوقع 0 إلى 20 هدفاً للفريق، والنتيجة المعتمدة 0 إلى 99، والفائزون حتى 10000. الجولات المغلقة تبقى في كارت المشترك يومين بعد الصافرة. |
| ق-11.55 | **الكروت الخاصة الباقية** بعد التوزيع أو الإلغاء: تُنقل إلى فئة غير مؤرشفة فتُسحب كأي كرت فيها، أو تُحذف فيُرفع رقمها من جديد إن شاء (ق-11.19). الإلغاء يعيد كروت الفئة فوراً. |
| ق-11.56 | **في اللوحة:** تبويب «التوقعات» في صفحة الكروت (فتح مباراة من القادمة في 7 أيام، والمفتوحة، والتي تنتظر النتيجة، والمنتهية مع فائزيها وكروتهم)، وزر «توقّع واربح» في صف كل مباراة قادمة بصفحة «المباريات» يفتح الإعداد نفسه. قبل الاعتماد يُعرض كم يصيب وكم يفوز وما يعود إلى الفئة. سجل الفائزين و«أين هذا الكرت؟» يذكران المباراة. الصيانة الليلية تحذف توقعات الجولات المغلقة منذ أكثر من 90 يوماً، والجولات وسجل الفائزين يبقيان. |
| ق-11.57 | **«كروتي» ولوحة التهنئة بمعرّف الجهاز وحده لا بعنوانه.** ظهر في تجربة Chrome: جوال لم يربح رأى كرت جوال آخر على العنوان نفسه، بقاعدة ق-11.12. العناوين تُعطى لمشتركين آخرين خلال أيام، و«كروتي» تعرض كروتها بلا سؤال شهراً كاملاً. لذلك لا تُعرض إلا كروت المعرّف نفسه، ومتصفح بلا معرّف لا كروت له هنا. ق-11.12 يبقى كما هو في منع التكرار: يُعرض كرت العنوان لمن يحاول السحب عليه وحده. جوال مسح بياناته يفقد «كروتي» (ونسختها معها)، وكروته باقية في سجل الفائزين. |
| ق-11.58 | **«كروتي»** في «المزيد»، السطر الثالث بعد «سجل المشاهدة» (ق-04): كروت الجهاز الأحدث أولاً، لكل كرت طريقته (والمباراة لكرت التوقع) ووقت ربحه و«نسخ الكرت». يبقى الكرت مدة منع التكرار أو 30 يوماً، أيهما أطول، و50 كرتاً على الأكثر. تظهر ولو كان الزر العام موقوفاً (ق-11.1). |
| ق-11.59 | **نسخة على الجوال** (ق-11.23): كل رد لـ«كروتي» يُحفظ في بيانات الجوال (`cards`)، والكرت يبقى فيها حتى تنتهي أيامه. حين لا يصل السيرفر (صيانة، انقطاع) تُعرض النسخة مع «لم نصل إلى السيرفر الآن: هذه نسخة هذا الجوال.». لا تُرسل إلى أحد، وتُمسح مع «امسح بياناتي». |
| ق-11.60 | **لوحة التهنئة:** «مبروك! ربحت كرتاً مجانياً» مع الطريقة (أو «أصبت توقع مباراة …») والكرت و«نسخ الكرت»، **لكرت لم يُعرض بعد** (عملياً كرت التوقع: السحب يعرض كرته فوراً فيُعدّ مرئياً). تُعلَّم مرئية حين تظهر، فلا تعود بإعادة التحميل، وتبقى حتى تُغلق. الأقدم أولاً، ثم التالي بعد الإغلاق. لا تظهر فوق المشغل، ولا خطأ إن لم يرد السيرفر. فتح الكرت من كارت المباريات يعدّه مرئياً كذلك. |
| ق-11.61 | **سكربت التحقق** `deploy/verify/cards.mjs` (يشغّله `verify-cards.ps1`) يقرأ ويسأل فقط: لا يسحب ولا يفتح ولا يتوقع ولا يغيّر إعداداً، وجلسته تُحذف في آخره. يفحص القاعدة، وتوازن الدفاتر (كل كرت مصروف له فائز واحد، ولا كرت محجوز لمباراة انتهت)، ومسارات المالك والمشترك عبر Nginx، ومرور ملف كروت كامل من Nginx بمعاينة لفئة غير موجودة. **ويبحث عن أرقام الكروت في سجلات Nginx والخلفية ولا يكتب رقماً**، بل عدد ما وُجد واسم الملف. خطوات الجوالات في `checklist-cards.md`. |
| ق-11.62 | *(ق-11.98 يحصرها في الأفلام والمسلسلات والمقاطع: لا بث ولا صوتيات.)* **T130 (FR-1613، `treasure-watch-plan.md`؛ اعتمد المالك الخطة وق-11.62 إلى ق-11.71 يوم 2026-12-08) — المشاهدة وحدها تؤهّل للكنز (يعدّل ق-11.41 وق-11.15):** تصفح الصفحات لا يُعدّ. يُؤهَّل من شغّل من البوابة فيلماً أو حلقة أو مقطعاً أو أغنية أو قناة مباشرة مدة `cards.treasure.seconds` («مدة المشاهدة»، الافتراضي دقيقتان). `cards.treasure.pages` حُذف من السجل والبطاقة، وقيمته إن حُفظت تبقى في القاعدة بلا أثر. *(جواب المالك 5 و6: الصفحات تُحذف، ويُعدّ الفيديو والبث والصوتيات.)* |
| ق-11.63 | *(ق-11.98 يحصرها في الأفلام والمسلسلات والمقاطع: لا بث ولا صوتيات.)* **الخلفية تثبت المشاهدة وتعدّ وقتها لكل عنوان** من الطلبات التي وصلتها فعلاً: مقاطع `/s/`، والملف ما دام طلبه مفتوحاً (ومنه VLC)، وقوائم البث (ق-11.64). انقطاع فوق 60 ثانية يبدأ عدّاً جديداً. الرصيد يُصفَّر بعد كل رمية، ويُنسى بعد 30 دقيقة بلا تشغيل أو عند إعادة تشغيل الخلفية. الجوال يعدّ وقته في صفحة المشغّل ولا يطلب قبل بلوغ المدة. **الإثبات بالعنوان:** إن وصل المشتركون عبر NAT بعنوان واحد ضعف (يكشفه T108). |
| ق-11.64 | **(أُلغي بـق-11.98: البث لا يُعدّ، ولا `mirror`.)** **البث المباشر بسطر `mirror` في Nginx:** نسخة من كل طلب قائمة بث (`/live/<قناة>.m3u8`) إلى مسار داخلي في الخلفية، لا ينتظرها المشاهد، والبث يعمل ولو توقفت الخلفية. *(جواب المالك 2.)* |
| ق-11.65 | **الصندوق لا يظهر فوق المشغّل أبداً (يعدّل ق-11.46 وق-11.16):** الجوال يطلب الرمية عند الخروج من المشغّل أو انتهاء الفيديو إن بلغ المدة، فيظهر الصندوق في الصفحة التالية كما في ق-11.46 (عائماً فوق شريط التنقل، دقيقتين، وزر «إخفاء»). رمية واحدة لكل خروج، مهما طالت المشاهدة. |
| ق-11.66 | **استثناء المحمّلين:** `cards.treasure.dl_block` (مفعّل افتراضياً)، و`cards.treasure.dl_gb` (الحد، 2 جيجا، من 0.5 إلى 1000)، و`cards.treasure.dl_hours` (المدة، 24 ساعة، من 1 إلى 168). من تجاوز تحميله عبر البوابة في أي 24 ساعة متتالية الحد يُستثنى من ساعة التجاوز ولمدة `dl_hours`، ويبقى مستثنى ما دام فوق الحد. التحميل الجاري يُضاف تقديره (كما في ق-01.10). |
| ق-11.67 | **بماذا يُعرف المحمّل:** بقاعدة `cards.repeat_by` (ق-11.10): «أيهما طابق» الجهاز (معرّفه في `download_clients`) وعنوانه (عنوان سطر Nginx)، و«الجهاز فقط» الجهاز وحده، ومتصفح بلا معرّف بعنوانه. *(جواب المالك 4. الثمن في «أيهما طابق»: جوال آخر على العنوان نفسه يُستثنى معه.)* |
| ق-11.68 | **الترحيل `015_download_hours`:** التحميل بالساعة (الساعة، الجهاز، العنوان، البايتات)، يُكتب من سطر سجل Nginx في المعاملة نفسها مع `download_usage`. العدّ يبدأ من يوم النشر. *(جواب المالك 3.)* |
| ق-11.69 | **الحسم في السيرفر:** `roll` (لا صندوق، بالرد الموحّد)، و`open` (سبب جديد `downloads`)، و`GET /api/cards/treasure` يقول للجوال إنه مستثنى وحتى متى، ليعرض رسالة المالك: استثناء من الرد الموحّد في ق-11.43 للاستثناء وحده. |
| ق-11.70 | **رسالتان من اللوحة:** `cards.treasure.note` (شرح الكنز) و`cards.treasure.dl_note` (رسالة الاستثناء)، حتى 300 حرف بأسطر، تُعرضان نصاً خاماً، والفارغة لا تُعرض. الشرح في نافذة الصندوق وفي «كروتي» (بطاقة «الكنز المخفي» ما دام الكنز معروضاً). الاستثناء: شريط صغير غير مانع عند الخروج من المشغّل بدل الصندوق، مرة لكل استثناء، وفي بطاقة «كروتي» طوال مدته مع «يعود الكنز لهذا الجهاز …». |
| ق-11.71 | **بطاقة الكنز في اللوحة:** بلا «الصفحات»؛ «الثواني» تصير «مدة المشاهدة»؛ ويُضاف زر الاستثناء والحد بالجيجا والمدة بالساعات والنصّان بعدّاد الحروف، وسطر «المستثنون الآن». |
| ق-11.72 | *(ق-11.98 يحصرها في الأفلام والمسلسلات والمقاطع: لا بث ولا صوتيات.)* **T130.1 (`18508c0`؛ اعتمدها المالك مع ق-11.73 إلى ق-11.77 يوم 2026-12-08) — عدّاد المشاهدة** (`backend/src/stats/watch.ts`، تغذّيه `stats/now.ts`): لكل عنوان رصيد بالثواني، ووقت آخر دليل، وطلباته المفتوحة. **الدليل:** كل رد `/s/` تمرره الخلفية (قائمة المسار ب ومقاطعه، والترجمة، والملف)، وكل نسخة من قائمة بث (ق-11.64). بين دليلين 60 ثانية أو أقل يُضاف الفرق إلى الرصيد؛ وأكثر من ذلك يبدأ العدّ من الصفر (يذهب ما شوهد قبل التوقف ولم يُصرف). **ملف طلبه مفتوح** (المسار أ، وVLC، والأغاني) يُعدّ وقته كله حتى يكتب Nginx نهايته في السجل، **ما دامت الخلفية تقرأ السجل** (`healthy`)؛ إن لم تقرأه لا يُعدّ للطلب إلا لحظته، فلا يُعدّ طلب لا تُعرف نهايته. الطلب المفتوح يُنسى بعد 6 ساعات (`OPEN_MAX_MS`)، والعنوان بلا دليل ولا طلب مفتوح 30 دقيقة يُنسى. **حدّ معروف:** ملف يُرسَل أسرع من مدته (السرعة 1.5 ضعف معدّله) ينتهي طلبه قبل نهاية المشاهدة، فما يُشاهَد من الذاكرة بعدها لا يُعدّ؛ يمسّ المقاطع القصيرة وحدها، لأن المدة الافتراضية دقيقتان. |
| ق-11.73 | **الرمية بالترتيب:** الكنز معروض (ق-11.42)؛ ثم **رصيد العنوان** `seconds − 10` ثوانٍ أو أكثر (هامش بدء التشغيل)، وإلا `box: false` **دون أن يُمسّ الرصيد**؛ ثم يُصفَّر الرصيد (رمية واحدة لكل مدة مشاهدة، أصابت أم لا)؛ ثم الاستثناء (ق-11.66)؛ ثم «لا صندوق لمن لا كرت له» (ق-11.43)؛ ثم الاحتمال. **أُلغي** «لا رمية قبل `seconds` من السابقة» (ق-11.43): تصفير الرصيد يقوم مقامه، والرصيد بالعنوان فلا يجدّده تغيير معرّف المتصفح. |
| ق-11.74 | **(أُلغي بـق-11.98: البث لا يُعدّ، ولا `mirror`.)** **مسار النسخة:** `location = /_sa7_live_seen` داخلي في `sa7-dynamic-live.conf`، يمرّر إلى الخلفية `GET /_sa7_live_seen` (خارج `/api/`، فلا يصل إليه طلب من الخارج: `location /_` يرد 404). الخلفية تقبله من `127.0.0.1` وحده وترد `204`، وتعدّه **لقائمة قناة من مجلد البوابة يراها المشتركون** (`X-Sa7-Live` = `$request_uri`؛ `source_type = 'local'` و`visible = 1`، تُقرأ القنوات كل 30 ثانية): قائمة غير موجودة لا تُعدّ، والقناة ذات العنوان الخارجي لا تمر بهذا Nginx فلا كنز لمشاهديها. **حدّ معروف:** الإثبات أن العنوان طلب القائمة طوال المدة، لا أن إنساناً نظر إليها؛ سكربت يطلبها كل بضع ثوانٍ يُعدّ، لكنه يحتاج المدة نفسها (دقيقتين لكل رمية) كمن يشاهد. مهلة الاتصال ثانية والرد 3 ثوانٍ، فخلفية معطّلة لا تؤخر القائمة. الصيانة (`maintenance-live.flag`) تمنع القائمة قبل النسخة. الطلبات الفرعية لا تُكتب في سجل Nginx ولا تدخل حد 300 في الدقيقة. |
| ق-11.75 | **حساب الاستثناء:** ساعة الطلب ساعة انتهائه (ساعات UTC كاملة؛ اليمن +3 بلا كسور، فهي ساعات اليمن نفسها). مجموع أي ساعة = تحميلها مع الـ23 قبلها. **آخر ساعة فيها تحميل وبلغ مجموعها الحد:** الاستثناء حتى بداية الساعة التي بعدها مضافاً إليها `dl_hours`، فلا يقل عن المدة ولا يزيد عليها بأكثر من ساعة. **«ما دام فوق الحد»** يعني: كل ساعة يحمّل فيها وهو فوق الحد تجدّد المدة؛ وساعة بلا تحميل لا تجدّدها ولو بقي مجموع الـ24 ساعة قبلها فوق الحد (وإلا صار الاستثناء من دفعة واحدة 48 ساعة: 24 تبقى فيها الدفعة داخل النافذة، ثم المدة). الجيجا 1024³ بايت (كما يعرض `fileSize()`). **التحميل الجاري:** تقدير ق-01.10 (الزمن × السرعة الممنوحة، بسقف ما طُلب) يُضاف إلى الساعة الحالية لجهازه وعنوانه، والسجل مقروء؛ تحميل بلا حد سرعة لا يُقدَّر ويُعدّ عند انتهائه. ما حُمّل قبل النشر لا يُعرف بالساعة. |
| ق-11.76 | **الردود:** `GET /api/cards/treasure` (بالرأس `X-Sa7-Device`) يرد `{ status: 'active', seconds, note, excluded }`، و`excluded` إما `null` أو `{ until, untilInS, note }` لمن استُثني (والاستثناء مفعّل). `note` نص المالك أو `null` إن كان فارغاً. `open` يرد `downloads` ومعه `againAt` نهاية الاستثناء. `roll` للمستثنى `box: false` كغيره. |
| ق-11.77 | **الحفظ:** `download_hours` يُحذف منه ما مضى عليه أكثر من 9 أيام في الصيانة الليلية (أطول نافذة 24 + 168 ساعة = 8 أيام، ويوم احتياط). وفي `GET /api/admin/cards` يُضاف `treasure.excluded`: `{ devices, addresses }` المستثنون الآن (أجهزة بمعرّف، وعناوين). |
| ق-11.78 | **T130.2 (`99b945f`؛ اعتمدها المالك مع ق-11.79 إلى ق-11.84 يوم 2026-12-09) — ما يعدّه الجوال** (`components/TreasureBox.tsx`): ثواني التشغيل لا الصفحات، كل ثانية: فيديو في الصفحة يعمل (`<video>` غير متوقف: المشغّل والبث المباشر)، أو شريط الصوت يعمل (`useAudioState().playing`)، والصفحة ظاهرة أو لا (شريط الصوت يعمل والشاشة مطفأة). الخطوة بين ثانيتين بساعة الجوال، **بسقف دقيقة**: جوال نام طويلاً لا يُحسب له أكثر من دقيقة. لا يُعدّ شيء والرمية في الطريق أو الصندوق ظاهر أو نافذته مفتوحة. العدّ في ذاكرة الصفحة، يبدأ من الصفر عند إعادة التحميل. **حدّ معروف:** التشغيل في VLC لا يعدّه الجوال (لا فيديو في الصفحة)، فلا يطلب رمية وإن عدّه السيرفر. |
| ق-11.79 | **متى يطلب:** حين يبلغ العدّ `seconds` **وهو خارج المشغّل** (`/watch/…` و`/live/<قناة>`): عند الخروج منه، أو في الحال إن كان شريط الصوت يعمل وهو يتصفح. ثم يبدأ العدّ من الصفر. الصندوق كما في ق-11.46، ولا يظهر فوق المشغّل. |
| ق-11.80 | **المستثنى:** لا يطلب الجوال رمية. حين كان سيطلبها يظهر **شريط صغير** أسفل الشاشة (فوق شريط التنقل، لا فوق المشغّل) برسالة المالك و«يعود الكنز لهذا الجهاز …»، يختفي وحده بعد 15 ثانية أو بـ✕، **مرة لكل استثناء** (يُحفظ `until` في بيانات الجوال `treasureNotice`، ويُمسح مع «امسح بياناتي»). نهاية الاستثناء تُحسب من `untilInS` بساعة الجوال لحظة وصول الرد؛ انتهت ← يطلب الرمية كالعادة. الجوال يسأل `GET /api/cards/treasure` حين يفتح البوابة ويعود إليها، ولا تُعدّ الإجابة قديمة قبل دقيقة. في نافذة الصندوق: `downloads` يقول «الكنز متوقف مؤقتاً لهذا الجهاز لأن تحميله تجاوز الحد» و«يعود الكنز لهذا الجهاز …»، و«شرح الكنز» تحت ما فيها إن لم يكن فارغاً. |
| ق-11.81 | **«كروتي»:** بطاقة «الكنز المخفي» فوق الكروت ما دام الكنز معروضاً: «شرح الكنز»، أو للمستثنى رسالة الاستثناء ووقت العودة. لا بطاقة والكنز مخفي، أو بلا شرح ولا استثناء. النصّان نصاً خاماً بأسطرهما (`whitespace-pre-line`). |
| ق-11.82 | **بطاقة اللوحة:** «مدة المشاهدة» بالثواني ومعها الدقائق؛ ومجموعة «المحمّلون» (زر الاستثناء، والحد بالجيجابايت بخطوات 0.5، والمدة بالساعات) ومجموعة «رسائل المشتركين» (النصّان، وعدّاد الحروف حتى 300). النص يُقارن بعد حذف المسافات حوله، كما يحفظه السيرفر، فلا يُرسل تغيير لا أثر له. سطر الحال: «صُرف اليوم من الكنز: … المستثنون الآن لتحميلهم: … و…» والاستثناء مفعّل. وسطر «نظرة عامة»: «بعد دقيقتين من المشاهدة … ؛ من حمّل أكثر من 2 جيجابايت في 24 ساعة يُستثنى 24 ساعة». |
| ق-11.83 | **التحقق:** `cards.mjs` يفشل إن لم يُطبَّق `015`، ويقرأ الإعدادات الجديدة، ويتأكد أن جواب الكنز بلا «صفحات»، وأن `sa7-dynamic-live.conf` فيه `mirror` وموضعاً داخلياً، وأن `/_sa7_live_seen` من الجوال `404`، ويطلب قائمة أول قناة محلية ظاهرة ثم يبحث في `error.log` عن خطأ للنسخة. `checklist-cards.md`: القسم «د» بالمشاهدة والقسم «د2» للمحمّلين والرسائل. |
| ق-11.84 | **«هدية المشاهدة» بدل «الكنز المخفي»** *(طلبه المالك 2026-12-08، 01:55، قبل نشر T130)*: كل نص يراه المشترك أو المدير: نافذة الصندوق («مبروك! هذه هدية مشاهدتك»)، وشريط الاستثناء و«كروتي» («تعود هدية المشاهدة لهذا الجهاز …»)، واسم الطريقة في سجل الفائزين و«كروتي» ولوحة التهنئة، وبطاقة اللوحة وتنبيهاتها وسطر «نظرة عامة» («هدية المشاهدة موقوفة»، «حصة الهدية في اليوم»، «شرح الهدية»)، والنصّان الافتراضيان لـ`cards.treasure.note` و`cards.treasure.dl_note` (أعلاه في سجل الإعدادات). **لا يتغير الاسم الداخلي:** المسارات `/api/cards/treasure*`، والمفاتيح `cards.treasure.*`، والطريقة `treasure` في `card_wins`، وأسماء الملفات. ما في القرارات أعلاه بـ«الكنز» هو هذه الطريقة نفسها. |
| ق-11.85 | **T131.2 (`813087e`؛ اعتمدها المالك مع ق-11.86 إلى ق-11.95 وق-11.98 وق-11.99 يوم 2026-12-09؛ الخطة `predict-tiers-plan.md` اعتمدها المالك 2026-12-09، FR-1614) — طريقة التوزيع** (`backend/src/cards/predict.ts`، الترحيل `016_predict_tiers`): `prediction_rounds.draw` = `lottery` أو `first`. الفتح بلا `draw` قرعة. الجولات المفتوحة قبل الترحيل `first` (قيمة العمود الافتراضية)، كما أُعلنت. |
| ق-11.86 | **القرعة** عند «اعتمد النتيجة» في معاملته نفسها: التوقعات الصحيحة قبل الصافرة (ق-11.51) مرتبة بالأسبق ثم مخلوطة بخوارزمية Fisher–Yates بمولّد `crypto.randomInt` (يُثبَّت في الاختبارات فقط: `cards.lottery` في `buildApp`)، ثم تأخذ أول `winners` منها الكروت. لكل شخص صف واحد في الجولة (ق-11.50) ففرصة واحدة. `first` كما كان: الأسبق فالأسبق. |
| ق-11.87 | **`draw` يتغير ما لم يتوقع أحد في الجولة، وقبل الصافرة** (`PUT …/rounds/{id}`)، وبعدها `409` «توقّع مشتركون: لا تتغيّر طريقة التوزيع بعد أول توقع.». القيمة نفسها مرة أخرى ليست تغييراً. |
| ق-11.88 | **(عدّله ق-11.99 بطلب المالك)** كان: شرح القرعة والأسبقية ووقت التعديل للمشترك. |
| ق-11.89 | **جولتان للمباراة:** الفهرس الفريد `prediction_rounds_match` صار `(provider, provider_match_id, kind)` لغير الملغاة: جولة للنتيجة وجولة للفائز، لكلٍّ فئته أو كروته وعدد فائزيه وطريقته. فتح نوع مفتوح ← `409` («فُتح توقّع النتيجة/الفائز لهذه المباراة من قبل.»)، وتغيير نوع جولة إلى نوع مفتوح للمباراة ← `409`. الجولة المُلغاة لا تمنع فتح نوعها من جديد. **جولة الفائز تُفتح بجانب جولة النتيجة فتأخذ توقعاتها القائمة** (بالفائز الذي تحدده النتيجة، وبالعنوان والجهاز والوقت نفسها)؛ جولة النتيجة بجانب جولة الفائز لا تأخذ شيئاً (الفائز لا يحدد نتيجة). عدّاد اللوحة (`open`، `waiting`) يعدّ المباريات لا الجولات. |
| ق-11.90 | **توقع واحد للمشترك في المباراة** (`POST /api/cards/predict` إلى أي جولة منها): `home` و`away` معاً للنتيجة، تحدد الفائز (و`outcome` معها اختياري ويجب أن يوافقها، وإلا `422`)، فيُكتب صفه في جولة النتيجة وصف الفائز في جولة الفائز؛ `outcome` وحده يُكتب في جولة الفائز ويُحذف صفه من جولة النتيجة إن كان. نتيجة ولا جولة نتيجة، أو فائز وحده ولا جولة فائز ← `422`. كله في معاملة واحدة، وقبل الصافرة لكل الجوائز. **الصف الذي لم يتغير توقعه يبقى وقته** (والذي تغيّر وقته وقت التعديل)، فإعادة الإرسال نفسه لا تؤخّر صاحبه في «الأسبقية». `created` إن لم يكن له صف في أي جائزة. |
| ق-11.91 | **كرت واحد للشخص من المباراة:** جائزة النتيجة تُوزَّع أولاً، ثم جائزة الفائز على التوقعات الصحيحة بلا من أخذ كرت النتيجة. «الشخص» بقاعدة `cards.repeat_by` وقت التوزيع: الجهاز نفسه، أو العنوان نفسه في «أيهما طابق»، أو العنوان لمن لا معرّف له. من أصاب النتيجة ولم يأخذ كرتها يبقى في قرعة الفائز. للمشترك `verdict: 'won_other'` في جائزة الفائز إن أخذ كرت النتيجة. |
| ق-11.92 | **اعتماد واحد للمباراة:** `settle` من أي جولة يوزّع كل جوائزها المفتوحة بنتيجة واحدة في معاملة واحدة، ويرد `{ rounds: [{ round, given, returned, leftover }] }` بالنتيجة أولاً؛ و`preview` يرد `{ tiers: [...] }` لكل جائزة بـ`right` و`excluded` (من سيأخذ كرت النتيجة: بالضبط حين يفوز كل من أصابها أو بالأسبقية، وإلا عددُ كروتها) و`winners` و`late`. «كروتي» (`GET /api/cards/mine`) فيه `tier`: `score` أو `outcome` لكرت التوقع، و`null` لغيره. |
| ق-11.93 | **النصّان:** `cards.predict.note` (سجل الإعدادات؛ 0–300 حرف بأسطر، الافتراضي ترحيب، الفارغ لا يُعرض) يُرسل `note` في جواب المشترك و`predict` في اللوحة. `prediction_rounds.note` نص المباراة (1–300 حرف أو `NULL`)، نفسه في جولتيها: `PUT …/rounds/{id}` بـ`note` يكتبه في كل جولات المباراة **في أي وقت ولو بعد التوزيع**، مقصوصاً وبحروف موحّدة كقواعد السجل، والفارغ أو `null` يحذفه، وفوق 300 ← `422`. جولة تُفتح بجانب أخرى تأخذ نصها. |
| ق-11.94 | **الجواب الجديد للمشترك** (`GET /api/cards/predict`): `{ status, note, matches: [SubMatch] }`؛ لكل مباراة `tiers` (النتيجة أولاً). جائزة أُلغيت لا تظهر ما دامت الأخرى قائمة؛ مباراة أُلغيت كلها تظهر بآخر ما أُلغي لمن توقّع فيها وحده. **T131.3:** `PredictCard.tsx` في الرئيسية بين «ساعة الحظ» و«مباريات اليوم»: نص المالك العام، ثم لكل مباراة لها ما تقوله لهذا الجوال (مفتوحة، أو تنتظر، أو له فيها توقع أو كرت): البطولة والوقت («اليوم»/«غداً»)، والفريقان، و«يُقفل التوقع بعد hh:mm:ss» من ثواني السيرفر، وسطر لكل جائزة، ونص المباراة، والسطر المشترك مع «مباريات اليوم» (`MatchAction`): «توقّع الآن · مجموع الكروت»، أو التوقع و«تعديل»، أو الحكم. النافذة: «من يفوز؟» (إن كانت جائزة الفائز)، و«🏆 أضف النتيجة بالضبط» (إن كانت الجائزتان؛ تبدأ من نتيجة تحقق الفائز المختار: 1-0 أو 0-0 أو 0-1) أو العدّادان وحدهما (جائزة النتيجة وحدها)؛ الفائز يتبع العدّادين، واختيار فائز لا تحققه النتيجة يرفعها؛ يُرسل `{home, away}` أو `{outcome}`. |
| ق-11.95 | **اسم الفئة لا يُرسل للمشترك** (لم يكن يُرسل)؛ عدد الكروت لكل جائزة فقط. |
| ق-11.96 | **T131.1 (`e7798f9`؛ اعتمدها المالك مع ق-11.97 يوم 2026-12-09) — نافذة الكرت** (`frontend/src/components/CardDialog.tsx`، طلبه المالك 2026-12-09، FR-1614): مكوّن واحد لنوافذ الكروت الثلاث، فتح صندوق «هدية المشاهدة» (`TreasureBox.tsx`) والتوقع (`MatchPredict.tsx`) والتهنئة (`WinNotice.tsx`). **رأس ثابت** فيه العنوان و**✕ «إغلاق النافذة»** (44 بكسل) في الزاوية، و**وسط يتمرّر** (`min-h-0 overflow-y-auto`)، و**ذيل ثابت** فيه «إغلاق»: الزرّان خارج ما يتمرّر فلا يغيبان. ارتفاعها لا يتجاوز الشاشة (`max-h-dialog` في `styles.css`: `100vh − 2rem` للجوالات القديمة، ثم `100dvh − 2rem` ناقص حافتي الشاشة). هامش النتوء وشريط آيفون السفلي (`env(safe-area-inset-*)`). **Esc** يغلق النافذة العليا وحدها إن فُتحت اثنتان (التهنئة فوق التوقع مثلاً). الصفحة خلفها لا تتحرك (`overflow: hidden` على `body`، ويعود ما كان بعد آخر نافذة). تأخذ التركيز عند فتحها وتعيده بعد إغلاقها. تُرسم على `body` (`createPortal`) فوق شريط التنقل أينما فُتحت. «ساعة الحظ» بلا نافذة (كرتها في بطاقتها بالرئيسية)، فلا تتغير. |
| ق-11.97 | **الضغط خارج نافذة الكرت لا يغلقها** (جواب المالك 4): الإغلاق بـ✕ أو «إغلاق» أو Esc فقط، حتى لا يضيع الكرت بلمسة قبل نسخه. |
| ق-11.98 | **«هدية المشاهدة» للأفلام والمسلسلات والمقاطع وحدها** *(طلبه المالك 2026-12-09، 02:38، مع T131؛ يعدّل ق-11.62 وق-11.63 وق-11.64 وق-11.72 وق-11.74)*: **البث المباشر لا يُعدّ:** حُذف `mirror /_sa7_live_seen` وموضعه من `sa7-dynamic-live.conf.tpl`، وحُذف `backend/src/stats/liveSeen.ts` (بإذن المالك). **والصوتيات لا تُعدّ** (جواب المالك: «استثنِ الصوتيات أيضاً»): `stream/authorize.ts` يقرأ نوع العمل مع ملفه، و`watchedPlay` لا يعدّ عملاً صوتياً (`titles.kind = 'audio'`) ولا صوتاً محوّلاً إلى MP3 (`extra = 1`)، في الملف والقائمة والمقطع والترجمة؛ تبقى تلك الطلبات في «المشاهدون الآن» كما هي. النص الافتراضي لـ`cards.treasure.note` بلا «أو قناة مباشرة». الجوال (T131.3، `TreasureBox.tsx`: `watching`) لا يعدّ إلا `<video>` يعمل في صفحة `/watch/…`: لا `/live/…` ولا شريط الصوت، وشرح بطاقة الهدية في اللوحة يقول ذلك. `cards.mjs` يفشل إن بقي `mirror` في الإعداد، وينبّه إن كان نص المالك يذكر البث. |
| ق-11.99 | **لا شرح لطريقة التوزيع للمشترك** *(طلبه المالك 2026-12-09، 02:38؛ يحل محل ق-11.88)*: لا «القرعة» ولا «الأسبقية» ولا «وقت التعديل» في نافذة التوقع ولا في سطر الجوائز ولا في أي رد للمشترك (`draw` لا يُرسل له). يرى اسم المباراة وجوائزها ونص المالك. **T131.3:** النافذة تقول «يُقفل التوقع عند صافرة البداية.» فقط، ولمن أصاب ولم يأخذ كرتاً «أصبت التوقع، لكن الكروت ذهبت لغيرك هذه المرة.»؛ والفائز «مبروك! أصبت النتيجة بالضبط» أو «أصبت الفائز». اللوحة وحدها تذكر «بالقرعة» أو «للأسبق». |
| ق-11.100 | **T132 (`8076083`؛ اعتمدها المالك مع ق-11.101 إلى ق-11.105 يوم 2026-12-09، 12:50؛ FR-1615) — عدد الكروت لكل فائز** (`backend/src/cards/predict.ts`، الترحيل `017_cards_per_winner`): `prediction_rounds.per_winner` لكل جائزة من 1 إلى 10، **والافتراضي 1**. الجولات المفتوحة قبل الترحيل كرت واحد لكل فائز كما أُعلنت. يتغير قبل الصافرة فقط، كعدد الفائزين. |
| ق-11.101 | **الحجز من الفئة = الفائزون × الكروت لكل فائز.** فئة لا تكفي ← رفض برسالة فيها المتاح والمطلوب. تغيير أحد الرقمين قبل الصافرة يحجز الفرق، أو يعيد الأحدث إلى الفئة. |
| ق-11.102 | **الكروت الملصقة الخاصة تصنع فائزين كاملين:** عددها الجديد يجب أن ينقسم على الكروت لكل فائز، وإلا رُفض اللصق كله برسالة فيها العددان الأقرب اللذان يصلحان («عدد الكروت الجديدة 7 لا ينقسم على 3 (الكروت لكل فائز): يلزم 6 أو 9.»). عدد الفائزين = العدد ÷ الكروت لكل فائز، وكذلك ما يُلصق بعد الفتح. تغيير الكروت لكل فائز لجائزة كروتها خاصة يعيد حساب فائزيها إن انقسمت كروتها، وإلا رُفض. *(صيغة المالك: «يُشترط أن يطابق عددها الإجمالي»؛ اختار Claude أن يُحسب عدد الفائزين من الكروت بدل أن يكتبه المالك ثم يُطابَق، لأنه نتيجة واحدة بخطوة أقل. اعتمده المالك 2026-12-09.)* |
| ق-11.103 | **التوزيع:** يأخذ كل فائز، بالقرعة أو الأسبقية، **كل كروته دفعة واحدة من أقدم كروت الجائزة، أو لا شيء** (حارس: الحجز يضمن الكفاية). كل كرت صف في سجل الفائزين كما كان؛ **أولها `predictions.win_id`، والباقي `card_wins.lead_id` إليه**. السقف اليومي ومنع التكرار لا يمسّانه (ق-11.21). **ق-11.91 صار «جائزة واحدة للمشترك من المباراة»:** من أخذ كروت النتيجة لا يدخل قرعة الفائز، كما كان. |
| ق-11.104 | **عند المشترك:** سطر الجائزة إجمالي كروتها، ومعه «· 3 كروت لكل فائز» إن زادت على واحد؛ وزر «توقّع واربح» إجمالي كروت المباراة. نافذة الفوز فيها كل كروته مرقّمة («الكرت 1 من 3») ولكل منها «نسخ الكرت»، وتُعلَّم كلها مرئية. **لوحة التهنئة تجمع كروت الجائزة الواحدة** (`prize` في `GET /api/cards/mine`: رقم أولها) في لوحة واحدة «مبروك! ربحت كروتاً مجانية»، وتُعلَّم معاً. «كروتي» كل كرت في سطر. ولا شرح لطريقة التوزيع (ق-11.99). |
| ق-11.105 | **في اللوحة:** خانة «عدد الكروت لكل فائز» لكل جائزة في نموذج الفتح وفي الجائزة المفتوحة، مع سطر «يُحجز 6 كروت.» أو فحص قسمة الكروت الملصقة قبل الإرسال. سطر الجائزة «6 كروت (فائزان، 3 كروت لكل فائز) من «عادي 200»». المعاينة «ويفوز 1 من 2، لكل فائز 3 كروت (3 كروت). يعود 3 إلى …». جدول الفائزين فيه كل كروت الفائز، ولكل كرت زر نسخ. `cards.mjs` يتحقق من 017، ومن أن كل جائزة مفتوحة تحجز الفائزين × الكروت لكل فائز، وأن كل فائز أخذ كروته كلها. |
| ق-11.106 | **T134 (`0cd40c3` و`e71248d`؛ اعتمدها المالك مع ق-11.107 إلى ق-11.111 يوم 2026-12-09، 15:07، ثم كاملة بتعديل ق-11.108 في 16:06 بعد نشرها وتجربتها على السيرفر؛ FR-1616) — مسار واحد للتوقع، يحل محل ق-11.90.** للمشترك في المباراة توقع واحد في مسار واحد: **النتيجة بالضبط** (الأهداف وحدها، صف في جولة النتيجة) أو **الفائز أو التعادل** (الفائز وحده، صف في جولة الفائز). إرسال الأهداف مع `outcome` مرفوض ولو توافقا. الإرسال في المسار الآخر قبل الصافرة يبدّله (يُحذف صف الأول). كل جائزة تُعاين وتُسحب بين المصيبين في مسارها وحده: من أخطأ النتيجة بالضبط، ولو فاز فريقه، أو أصابها ولم يفز في قرعتها، **لا يدخل قرعة الفائز**. الجولة التي تُفتح بجانب أخرى لا تأخذ توقعاتها. استثناء «الشخص نفسه» (ق-11.91) يبقى حارساً: جهازان على عنوان واحد يصيران شخصاً واحداً إن تحوّلت قاعدة التكرار إلى `either`. في النافذة زرّان «🏆 النتيجة بالضبط / الجائزة الكبرى: اكتب الأهداف» و«⚽ الفائز أو التعادل / اختر الفائز أو التعادل»، ولا شيء يُملأ قبل الاختيار. ومن له توقع يُفتح مساره، ويُنبَّه إن بدّله: «يحل هذا محل توقعك في …». |
| ق-11.107 | **التوقعات السابقة في الترحيل 018:** في المباريات التي لم تُعتمد، من له صف في الجائزتين (نتيجة صنعت فائزها، T131) **يبقى في مسار النتيجة**، ويُحذف صفه في «الفائز أو التعادل»، ويستطيع تبديل المسار قبل الصافرة. ويشمل ذلك مباراة بدأت ولم تُعتمد نتيجتها: يُطبَّق عليها المسار الواحد. المباريات المعتمدة وفائزوها لا تُمسّ. `cards.mjs` يتحقق ألا يكون أحد في مسارين في مباراة مفتوحة. |
| ق-11.108 | **اسم المتوقّع** `predictions.predictor_name`: **في مسار النتيجة بالضبط وحده** *(تعديل المالك 15:23 قبل النشر، `e71248d`؛ اعتمده في 16:06)*: يظهر حقل «اسمك» عند اختياره، إجبارياً مع كل توقع وتعديل فيه. **مسار الفائز أو التعادل لا يُظهر الحقل ولا يرسل اسماً**، والسيرفر يقبله بلا اسم (ولو كانت المباراة بجائزة الفائز وحدها، أو عند التبديل من النتيجة إلى الفائز: يصير الاسم `NULL`، ولا يُحفظ في المتصفح)؛ واسم يُرسل فيه يُفحص كالعادة. وفي اللوحة: جدولا الفائزين والتوقعات لجائزة الفائز بلا عمود الاسم وأزراره إلا إن كان لتوقع فيه اسم، وعنوان قائمتها «التوقعات (N)». الاسم من 2 إلى 40 حرفاً بعد التنظيف: حروف موحّدة (NFC)، ورموز التحكم والعلامات الخفية (ومنها علامات الاتجاه) تصير فراغاً، والفراغات المتتالية واحد، ويُقص من الطرفين. **يُحفظ في المتصفح** (`sa7.predictorName`) بعد إرسال ناجح فيتعبأ في المباريات التالية، وإلا يُؤخذ من التوقع نفسه. تحت الحقل: «إن فزت بالنتيجة بالضبط يظهر اسمك في الرئيسية.». تعديل الاسم وحده لا يغيّر وقت التوقع. لا يُكتب في السجل، ويُحذف مع التوقع بعد 90 يوماً. التوقعات قبل الترحيل بلا اسم («بلا اسم» في اللوحة). |
| ق-11.109 | **المالك يصحح الاسم أو يخفيه:** `shown_name` (2–40 حرفاً بالتنظيف نفسه) يُعرض بدل ما كتبه صاحبه، و`name_hidden` يخفيه من العرض العام. في اللوحة: «التوقعات وأسماء أصحابها (N)» لكل جائزة (تُطلب عند فتحها، أول 2,000)، و«الاسم» في جدول الفائزين، ولكل اسم «عدّل الاسم» و«الاسم الأصلي» و«أخفِ الاسم / أظهر الاسم». التصحيح والإخفاء ينتقلان مع صاحبهما إن بدّل مساره، ولا يلغيهما تعديله لاسمه. |
| ق-11.110 | **أسماء الفائزين بالنتيجة بالضبط في الرئيسية:** بعد الاعتماد تعرض بطاقة «توقّع واربح» لكل جوال (ولو لم يتوقع) المباراة والنتيجة و«🏆 الفائزون بالنتيجة بالضبط» بأسمائهم المعروضة، بلا المخفية، بترتيب فوزهم، كل اسم في `<bdi>`؛ **لا عدد للمتوقعين ولا أسماء غير الفائزين ولا فائزي «الفائز أو التعادل»** (ق-11.99). المدة `prediction_rounds.winners_visible_until` لجولة النتيجة وحدها: عند الاعتماد = وقته + `cards.predict.winners_hours` (الافتراضي 24، من 0 إلى 720، و0 لا يعرضها؛ خانة «مدة عرض أسماء الفائزين بالساعات» في بطاقة التوقع). ولكل مباراة معتمدة: «تظهر كم ساعة من اعتماد النتيجة» و«احفظ المدة»، و«أخفِ الأسماء الآن». المباراة تبقى في البطاقة ما دامت أسماؤها معروضة ولو بعد اليومين، ثم تختفي وحدها، وتبقى في سجل الإدارة. |
| ق-11.111 | **التحقق:** `cards.mjs` يتحقق من 018 ومن «مسار واحد»، ويعدّ الأسماء والمصححة والمخفية والمباريات التي تعرض فائزيها الآن. `checklist-cards.md` البنود 24.4 إلى 24.8. |
| ق-11.112 | **T141.1 (اعتمد المالك التصور 2026-12-16، 12:27؛ FR-1621) — القرعة طريقة رابعة** بجانب ساعة الحظ وهدية المشاهدة وتوقّع المباراة، بزرّها `cards.raffle.enabled` (موقوف افتراضياً) مع الزر العام. الترحيل `023_raffles` يضيف جداولها ويعيد بناء `card_batches` و`cards` و`card_wins` بصفوفها كما هي. **فحص الروابط داخل معاملة كل ترحيل قبل إغلاقها** (`brokenReferences` في `db/migrate.ts`؛ ملاحظة المالك 1)، لهذا الترحيل ولكل ما بعده *(تعميمه على كل الترحيلات اختيار Claude)*. اختبار الترقية في `migrate.test.ts` على قاعدة عند `022` فيها فئتان، وكروت بكل حالاتها (متاحة، محجوزة لمباراة، مصروفة، خاصة بمباراة)، وفائزون بالطرق الثلاث بسلسلة `lead_id`، وتوقعات فائزة: كل صف كما كان، والروابط سليمة وما زالت تُفرض. |
| ق-11.113 | **التوقيت والتكرار:** «مرة واحدة» بتاريخ ووقت بدء التسجيل (إن تُرك: الآن) وإغلاقه بتوقيت اليمن، والإغلاق خلال 60 يوماً على الأكثر. أو «يومية» بوقتين على ساعة اليمن يتكرران كل يوم؛ إغلاق قبل وقت البدء أو عنده يعني اليوم التالي (من 20:00 إلى 02:00 تعبر منتصف الليل)، فالمدة دائماً أقل من يوم ولا تتداخل جولتان. **اليومية من فئة دائماً.** جولة اليومية تُسمّى باليوم الذي يبدأ فيه تسجيلها، وجولة واحدة للقرعة في اليوم (قيد فريد). |
| ق-11.114 | **السحب:** `auto` عند الإغلاق، أو `manual` (يُغلق التسجيل في موعده وتصير الجولة «بانتظار السحب» حتى يضغط المالك «اسحب الآن»). وفي الحالتين «اسحب الآن» المبكر (ينهي التسجيل ويسحب بين من سجّل حتى تلك اللحظة، لا قبل بدء التسجيل) و«إلغاء القرعة» قبل السحب. **القرعة في السيرفر** بمعاملة واحدة: المسجّلون غير الممنوعين بقاعدة التكرار لحظة السحب، فرصة واحدة للشخص، بخلط Fisher–Yates بمولّد `crypto.randomInt`؛ الأوائل بعدد الفائزين يأخذ كلٌّ كروته كلها من أقدم كروت الجولة أو لا شيء. **الساعة** *(اختيار Claude)*: نبضة كل 20 ثانية (`RaffleClock` في `app.ts`) تسحب ما أُغلق وتفتح جولات اليومية، وكل قراءة أو تغيير يفعل الشيء نفسه أولاً فلا يتأخر ما يُقال للجوال؛ لا تأخذ قفل الكتابة إلا إن وُجد ما يُفعل. سيرفر كان متوقفاً وقت الإغلاق يسحب عند أول نبضة بعد عودته بين من سجّل قبل الموعد، والفوز يُكتب بيوم حدوثه. والزر العام أو زر القرعة موقوف: لا يُفتح شيء ولا يُسحب (الجولة تنتظر)، و«اسحب الآن» يُرفض برسالة. |
| ق-11.115 | **الجائزة** = عدد الفائزين × الكروت لكل فائز (1 إلى 10). **من فئة:** تُحجز أقدم كروتها المتاحة عند فتح الجولة. *(اختيار Claude:)* قرعة المرة الواحدة تُحجز جائزتها **عند حفظها** ولو كان بدء التسجيل لاحقاً، ليكون ما يعلنه المالك موجوداً فعلاً، وتُرفض إن لم تكفِ الفئة؛ واليومية عند فتح جولة كل يوم. **كروت خاصة** (للمرة الواحدة فقط): تُلصق كرتاً في كل سطر، تُعدّ كالرفع (ق-11.19)، وعددها يجب أن ينقسم على الكروت لكل فائز (ق-11.102)، ولا تدخل أي فئة. **بعد السحب أو الإلغاء:** ما لم يُصرف من كروت الفئة يرجع إليها متاحاً تلقائياً؛ والكروت الخاصة الباقية تنتظر المالك («انقلها إلى فئة» أو «احذفها»). المشاركون أقل من الفائزين: يفوز كل المؤهلين ويرجع الفائض. لا مشاركين: تُغلق الجولة بلا فائز ويرجع كل شيء. |
| ق-11.116 | **اسم القرعة ونص إعلانها:** الاسم من حرف إلى 60، ونص الإعلان حتى 300 حرف تُحفظ أسطره (فارغ: بلا نص)، يُرسل للمشترك نصاً خاماً ويُعدَّل في أي وقت قبل انتهاء القرعة. والعمود `hotspot` (مفعّل افتراضياً) يقول هل تُعرض في نافذة الهوتسبوت؛ عنصرها في ملف النافذة يُبنى في T141.3. |
| ق-11.117 | **السقف اليومي** (`cards.daily_cap`؛ يعدّل ق-11.9): يعدّ ما صرفته ساعة الحظ وهدية المشاهدة **والقرعة** في يوم اليمن، **ومعه جوائز الجولات المفتوحة التي يقع موعد إغلاقها في ذلك اليوم، من لحظة فتحها** (`capUsed` في `claim.ts`)، حتى لا تستهلكه ساعة الحظ قبل السحب. **تتحرر الحصة غير المصروفة** عند الإلغاء أو السحب بمشاركين أقل (ملاحظة المالك 2): الجولة المغلقة لا تحجز شيئاً، ويُعدّ ما صُرف منها فعلاً فقط. قرعة مرة واحدة لا يتسع لها باقي سقف يوم إغلاقها تُرفض برسالة فيها الرقمان، وجائزة يومية أكبر من السقف نفسه تُرفض. *(اختيار Claude:)* بعد فتح الجولة لا يقصّها السقف: السحب يصرف ما حُجز ولو خُفّض السقف بعدها، وسحب يدوي تأخر إلى يوم لاحق يُعدّ في مصروف ذلك اليوم. |
| ق-11.118 | **منع التكرار** (`cards.repeat_block` و`cards.repeat_days` و`cards.repeat_by`؛ يعدّل ق-11.11): فوز القرعة «سحب» كفوز ساعة الحظ وهدية المشاهدة: من فاز بأيٍّ منها خلال المدة لا يُسحب في قرعة، وفائز القرعة تُرفض له ساعة الحظ وهدية المشاهدة للمدة نفسها ويُعرض له كرته (ق-11.12). **تسجيل واحد للشخص في الجولة** بقاعدة `cards.repeat_by` *(عدّله ق-11.138: للجهاز وللعنوان دائماً)*، وفوقه قيدان فريدان في القاعدة (للجهاز، وللعنوان لمتصفح بلا معرّف). *(اختيار Claude:)* **لا يُسجَّل مَن يمتد منعه إلى ما بعد موعد الإغلاق**، ويُعرض له كرته السابق ومتى يحق له؛ ومن ينتهي منعه قبل الإغلاق يُسجَّل، والحكم لحظة السحب: يخرج من القرعة من صار ممنوعاً عندها (فاز بطريقة أخرى بعد تسجيله)، ومن صار هو وتسجيل آخر شخصاً واحداً بتغيّر القاعدة. والمنع معطَّل: لا يبقى إلا تسجيل واحد في الجولة. ***(عدّله T141.7، 2026-12-20:** منع التكرار في القرعة صار استثناءً صامتاً عند السحب بمدة خاصة، ق-11.148 إلى ق-11.153 في قسم `024_raffle_excluded`؛ لا منع عند التسجيل، ولا تُقرأ القاعدة العامة.)* |
| ق-11.119 | **الاسم إجباري عند التسجيل**، من 2 إلى 40 حرفاً بعد التنظيف (كاسم المتوقّع، ق-11.108)، ولا يُكتب في السجل. إعادة الإرسال تغيّر الاسم وحده ولا تغيّر وقت التسجيل. المالك يصحّحه (`shown_name`) أو يخفيه (`name_hidden`) من قائمة المسجّلين وجدول الفائزين. **أسماء الفائزين** تُرسل للجميع بعد السحب بترتيب سحبهم، المعروضة بلا المخفية، للمدة `cards.raffle.winners_hours` (الافتراضي 24، من 0 إلى 720) من وقت السحب، تُحفظ في `raffle_rounds.winners_visible_until`؛ وللمالك تعديل مدة جولة مسحوبة أو «أخفِ الأسماء الآن». |
| ق-11.120 | **اليومية والمخزون:** إن لم يكفِ المتاح في الفئة جائزة اليوم كاملة **لا تُفتح جولة اليوم** وتُسجَّل في `raffles.skipped_day` و`skip_reason` ليظهر التنبيه في اللوحة، وتُعاد المحاولة مع كل نبضة ما دام وقت التسجيل جارياً، فرفعُ كروت في الوقت يفتحها؛ وتعود وحدها في اليوم التالي. *(اختيار Claude:)* أسباب التخطّي أربعة: `stock` (المخزون)، `cap` (لا يتسع باقي السقف)، `pool` (الفئة حُذفت أو أُرشفت)، `waiting` (جولة أمس اليدوية لم تُسحب بعد: جولة واحدة مفتوحة للقرعة في المرة). يوم مرّ وقته كله والسيرفر متوقف أو القرعة موقوفة لا يُعوَّض. واللوحة تعرض «المخزون يكفي N أيام» و«إيقاف التكرار» (`status` = `stopped`: لا جولة جديدة، والمفتوحة تكمل إلى سحبها) والعودة منه. |
| ق-11.121 | **ما يراه المشترك** (`GET /api/cards/raffle`): الجولات المفتوحة، والتي تبدأ خلال 7 أيام، والمنتظرة للسحب، للجميع؛ والمسحوبة ما دامت أسماء فائزيها معروضة، ولمن سجّل فيها يومين بحكمه (`won` أو `lost`)؛ والملغاة لمن سجّل فيها يوماً واحداً؛ واليومية بين جولتين بموعد تسجيلها التالي ما دامت فئتها تكفي الجائزة. **لا عدد للمسجّلين ولا أسماء غير الفائزين** *(اعتمده المالك)*. كروت الفائز تظهر في بطاقة القرعة **بقاعدة ق-11.12 كما في التوقع (ق-11.52)**: للجهاز الذي سجّل، ولمتصفح لم يُرَ من قبل على عنوانه (مُسحت بياناته)؛ وجهاز آخر له كروته على العنوان نفسه يُقال له أن العنوان فاز بلا أرقام. و«كروتي» ولوحة التهنئة بمعرّف الجهاز وحده كما هما (ق-11.57). |
| ق-11.122 | *(اختيار Claude)* **جائزة الجولة المفتوحة ومواعيدها لا تتغير بعد فتحها**، كما أُعلنت: تعديل عدد الفائزين أو الكروت لكل فائز أو الفئة أو الوقتين في اليومية يسري من الجولة التالية، وقرعة المرة الواحدة تُلغى ويُفتح غيرها. يتغير في أي وقت قبل انتهاء القرعة: الاسم، ونص الإعلان، وطريقة السحب (تسري على الجولة المفتوحة أيضاً)، وعرضها في الهوتسبوت. |
| ق-11.123 | **«كروتي» وسجل الفائزين:** كروت القرعة تُكتب بلا `seen_at`، فتظهر لفائزها لوحة التهنئة عند دخوله ثم تبقى في «كروتي» (ق-11.23)؛ `GET /api/cards/mine` يضيف `raffle` (اسم القرعة) ويجمع كروت الفائز الواحد تحت `prize` كما في التوقع (ق-11.104). سجل الفائزين يُصفّى بالطريقة `raffle` ويذكر اسم القرعة، و«أين هذا الكرت؟» يقول إنه محجوز لقرعة أو خاص بها. دفعة الكروت الخاصة بقرعة تُدار من القرعة لا من «الدفعات». الأرقام لا تُكتب في أي سجل (ق-11.24): سطور السجل أعداد وأرقام صفوف. |
| ق-11.124 | *(اختيار Claude)* **الإعدادان** `cards.raffle.enabled` و`cards.raffle.winners_hours` في سجل الإعدادات. **والتنظيف الليلي** يحذف المسجّلين في جولات أُغلقت قبل 90 يوماً (كالتوقعات)؛ الجولات وسجل الفائزين وعددا `entrants` و`eligible` المحفوظان عند السحب تبقى. |
| ق-11.125 | **T141.2 (اعتمدها المالك 2026-12-16، 15:31) — اللوحة** (`frontend/src/admin/CardRaffles.tsx`): تبويب «القرعة» في «الكروت المجانية» بين «التوقعات» و«الإعدادات»، وبطاقة «القرعة» في «طرق التوزيع» (زرّها `cards.raffle.enabled`، وحال جولاتها، ومدة عرض الأسماء، والطريق إلى التبويب)، وسطرها في «نظرة عامة». `GET /api/admin/cards` يضيف `raffle` (`raffleSummary` في `cards/raffle.ts`): الزر، والمدة، ولماذا لا تعمل، وعدد الجولات المفتوحة والمنتظرة والتي لم تبدأ، وعدد اليومية المستمرة والمتخطّاة. |
| ق-11.126 | **تنبيه رأس اللوحة** *(طلبه المالك 2026-12-16، 13:23: بوضوح تنبيه المباريات)*: `GET /api/admin/me` يضيف `alerts.raffles` و`alerts.raffleSkipped` (`raffleAlerts`). شريحة «قرعة تنتظر سحبك: N» بلون شريحة «مباريات تحتاجك» وبعدها مباشرة، وشريحة «قرعة يومية لم تُفتح: N»، وكلتاهما تفتحان التبويب (`/admin/cards?tab=raffle`)؛ وسطر لكل منهما في «ما ينتظرك»، وعددهما معاً بجانب «الكروت المجانية» في القائمة وفي عنوان تبويب المتصفح. *(اختيار Claude:)* `raffles` تعدّ الجولات التي أُغلق تسجيلها وسحبها يدوي، ومعها التلقائية حين يكون الزر العام أو زر القرعة موقوفاً (لا يحرّكها إلا المالك)؛ والتلقائية والقرعة تعمل لا تُعدّ، لأنها تُسحب خلال ثوانٍ. |
| ق-11.127 | **سبب تخطّي اليوم وأيام المخزون** *(طلبه المالك 2026-12-16، 13:23)*: في بطاقة كل قرعة يومية سطر بارز «المخزون يكفي N أيام» مع المتاح في فئتها (أحمر و«لا يكفي جولة واحدة» عند الصفر، وتنبيهي عند يوم أو يومين)، وصندوق أحمر بعنوان «لم تُفتح جولة 16 ديسمبر: <السبب>» وتحته ما يلزم فعله، لكل من الأسباب الأربعة: المخزون لا يكفي الجائزة (الجائزة والمتاح بالأرقام)، لا يتسع لها باقي السقف اليومي، فئة الكروت مؤرشفة أو محذوفة، جولة سابقة تنتظر سحبك. وسطر بالسبب لكل قرعة متخطّاة في صندوق «ما ينتظرك في القرعة» أعلى التبويب. قرعة أُوقف تكرارها لا يُقال عنها شيء من ذلك. |
| ق-11.128 | **مدة عرض أسماء الفائزين** *(طلبه المالك 2026-12-16، 13:23)*: حقل `cards.raffle.winners_hours` في بطاقة «القرعة» اسمه «مدة عرض أسماء الفائزين في بطاقة القرعة بالرئيسية (بالساعات)»، وتحته: الأسماء تظهر لكل المشتركين في بطاقة «القرعة» بالصفحة الرئيسية هذه المدة بعد السحب ثم تختفي؛ الإعداد للأسماء وحدها، لا يغيّر موعد السحب ولا مدة بقاء الكرت عند الفائز في «كروتي»؛ و0 لا يُظهرها. ولكل جولة مسحوبة: حتى متى تظهر أسماؤها، ومدة أخرى من السحب، و«أخفِ الأسماء الآن». |
| ق-11.129 | *(اختيار Claude)* **نموذج «قرعة جديدة»:** المواعيد تُكتب وتُعرض بتوقيت اليمن أياً كانت ساعة الكمبيوتر (حقل تاريخ ووقت للمرة الواحدة، ووقتان لليومية)، و«يبدأ التسجيل الآن» هو الافتراضي. سطر «ملخص القرعة» فوق الزر يقول الجائزة والموعد وطريقة السحب، وما يُحجز من السقف إن كان. الكروت الخاصة تُفحص قبل الحفظ (بطلب `commit: false`) وتُعاد إن تغيّرت. ما يوقف الإرسال قبل السيرفر: اسم فارغ أو أطول من 60، نص أطول من 300، إغلاق ليس بعد البدء، وقتان متساويان، أعداد خاطئة، فئة لا تكفي قرعة المرة الواحدة، جائزة أكبر من السقف نفسه. يومية لا يكفيها المخزون اليوم تُحفظ مع تحذير (ق-11.120). «اسحب الآن» و«إلغاء القرعة» و«أوقف التكرار» تسأل مرة ثانية قبل التنفيذ، و«اسحب الآن» تذكر عدد المسجّلين. |
| ق-11.130 | *(اختيار Claude)* **الجولات في التبويب مجموعات بحالتها:** «تنتظر السحب» أولاً، ثم «التسجيل مفتوح»، ثم «لم يبدأ تسجيلها»، ثم «انتهت». لكل جولة: موعدها، وجائزتها ومصدرها، وعدد المسجّلين (ومن أخرجه منع التكرار من القرعة بعد السحب)، وقائمة «المسجّلون وأسماؤهم» تُطلب عند فتحها، وجدول الفائزين بكروتهم. تصحيح الاسم وإخفاؤه بمكوّن التوقع نفسه (`NameEditor` في `CardRounds.tsx`). الكروت الخاصة الباقية: «انقلها إلى الفئة» أو «احذفها». **وسجل الفائزين:** «القرعة» بين الطرق، واسم القرعة تحت الطريقة، و«خاص بقرعة» لكرتها الخاص، و«محجوز لقرعة» في «أين هذا الكرت؟»؛ ونص السقف اليومي ومنع التكرار في «الإعدادات» و«نظرة عامة» يذكر القرعة. |
| ق-11.131 | **T141.3 (اعتمدها المالك 2026-12-20، 01:23، مع ق-11.131 إلى ق-11.137) — بطاقة «القرعة» في الرئيسية** (`frontend/src/components/RaffleCard.tsx`، تحت «توقّع واربح»): لكل قرعة يذكرها السيرفر اسمها كبيراً ونص إعلانها في إطار بارز **كما كتبهما المالك** *(طلبه المالك 2026-12-16، 15:31: وضوح العنوان والإعلان برموزهما التعبيرية على 390 بكسل)*: السطور محفوظة، والاتجاه من أول حرف (`dir="auto"`، فرمز تعبيري في أوله لا يقلبه)، والكلمة الطويلة أو صف الرموز يُكسر داخل الإطار ولا يوسّع الصفحة، ونص خام لا HTML. ثم الجائزة («5 فائزين · كرتان لكل فائز»)، وموعد الإغلاق مع الباقي، وسطر هذا الجوال. **عدد المسجّلين لا يظهر في أي مكان** (ق-11.121): السيرفر لا يرسله والبطاقة لا تعدّ. لا بطاقة والقرعة موقوفة أو بلا قرعة. |
| ق-11.132 | **نافذة التسجيل:** «سجّل في القرعة» تفتح نافذة (`CardDialog`) فيها الإعلان والجائزة وموعد الإغلاق و«اسمك» (2 إلى 40 حرفاً بتنظيف السيرفر نفسه). *(اختيار Claude:)* يُعرض الاسم المحفوظ في المتصفح من توقع المباراة (`sa7.predictorName`) ويُحفظ ما يُرسل؛ ومن سجّل يرى «✓ أنت مسجّل في القرعة باسم «…»» و«عدّل الاسم»، وإعادة الإرسال تغيّر الاسم فقط. رفض السيرفر يُقال بكلماته (أُغلق، لم يبدأ، انتهت، ربحت مؤخراً) بلا زر إعادة. **داخل نافذة دخول الشبكة لا تسجيل** (ق-12.6): «افتح الاستراحة من Safari أو Chrome»، وصار نصها «لتسجّل توقعك أو تدخل القرعة وتحفظ كروتك…». |
| ق-11.133 | *(اختيار Claude)* **الساعة وإعادة السؤال:** الباقي حتى الإغلاق يُحسب على ساعة السيرفر (`now` في الرد) لا ساعة الجوال، ولا يُعرض «بعد 00:00». `GET /api/cards/raffle` يُسأل عند فتح الرئيسية وعند العودة إليها، وبعد ثانية من أقرب فتح أو إغلاق (فتنتقل البطاقة إلى «بانتظار السحب» أو إلى النتيجة بلا إعادة تحميل)، وكل 30 ثانية ما دامت جولة سجّل فيها هذا الجوال تنتظر السحب، وكل 5 دقائق عدا ذلك. |
| ق-11.134 | **النتيجة والفائز:** بعد السحب «🏆 الفائزون في القرعة» بالأسماء ما دام المالك يعرضها. للفائز: «مبروك! فزت في القرعة: اعرض كروتك» يفتح نافذة بكروته ولكل كرت «نسخ الكرت» (عرضها فيها يُحسب «مرئياً» كنافذة التوقع)، وبجانبه «افتح كروتي»؛ ولوحة التهنئة تقول «فزت في قرعة «الاسم».». *(اختيار Claude:)* كرت يصل والصفحة مفتوحة (جاء السحب) يجعل «كروتي» تُسأل فوراً، فتظهر لوحة التهنئة والرقم على التذكرة وشريط الرئيسية بلا إعادة تحميل. من لم يفز: «لم يحالفك الحظ هذه المرة.»؛ ومن فاز خطه بجهاز آخر: «فاز هذا الخط… وصُرفت كروته لجهازه» بلا رقم (ق-11.12). الممنوع بقاعدة التكرار (ق-11.118): متى ربح ومتى يحق له دخول قرعة جديدة، و«افتح كروتي»، **بلا رقم الكرت في البطاقة**. |
| ق-11.135 | **عنصر القرعة في نافذة الهوتسبوت** (`backend/src/hotspot/promo.ts`؛ العقد §3.13): `kind: "raffle"` لكل قرعة تسجيلها مفتوح وفعّل المالك عرضها، باسمها و«يُغلق التسجيل اليوم 9:00 م» ونص إعلانها بسطوره والعدّ التنازلي، والرابط `/?src=hs#raffle` يُنزل الرئيسية إلى بطاقة القرعة. لا عدد مسجّلين ولا كروت ولا فئة ولا أسماء. *(اختيار Claude:)* قرعتان على الأكثر؛ والمباريات والقرعات معاً 3 عناصر الأقرب إغلاقاً أولاً، وأقرب قرعة لا تحجبها ثلاث مباريات تسبقها. **العارض** (`hotspot/src/sa7promo.js`) يسمّيها «القرعة» و«يُغلق التسجيل بعد» و«إلى القرعة»؛ والعارض الأقدم على الميكروتك يعرضها بالحقول نفسها وبكلماته العامة («استراحة نت صح»، «ينتهي بعد»)، فرفع الملف الجديد تحسين لا شرط. |
| ق-11.136 | **إبراز «كروتي»** *(طلبه المالك 2026-12-16، 11:30 و15:31)* (`frontend/src/components/MyCardsLinks.tsx`): (1) تذكرة في الشريط العلوي لكل الصفحات وبكل المقاسات، قبل «سجل المشاهدة»، وعليها عدد كروت الجوال («9+» فوق التسعة)؛ (2) شريط أعلى الرئيسية لمن له كروت فقط: «لديك N كروت في «كروتي»» وزر «افتح كروتي»؛ (3) «كروتي» أول سطر في «المزيد» وبجانبه العدد؛ (4) «افتح كروتي» في لوحة التهنئة، وفي نافذة الفائز وسطره في بطاقة القرعة. كلها تقرأ نظرة `/api/cards/mine` التي تسألها لوحة التهنئة أصلاً: لا طلب جديد. و«كروتي» نفسها تعرض «القرعة · اسم القرعة»، والنسخة المحفوظة على الجوال تحفظ الاسم. |
| ق-11.137 | **التحقق** (`deploy/verify/cards.mjs`، `checklist-cards.md`): الترحيل `023_raffles` ونسخته، و«Every reference whole after 023» (`PRAGMA foreign_key_check`)، ودفاتر القرعة (كل جولة مفتوحة تحجز جائزتها، جولة مفتوحة واحدة للقرعة، كل فائز أخذ كروته كلها بعد السحب)، وكرت محجوز لقرعة مفتوحة لم يعد يُحسب «محجوزاً لغير مباراة»؛ وما ينتظر المالك يُقال (جولة يدوية، تلقائية لم تُسحب بعد دقيقتين، يومية متخطّاة). كمالك: تبويب القرعة وتنبيها الرأس. كجوال: `GET /api/cards/raffle` بلا عدد، وتسجيل بجسم ناقص (422) وفي جولة غير موجودة (`gone`) لا يكتبان شيئاً، والقرعات في ملف الهوتسبوت. والقائمة: القسم «هـ2» (24.9 إلى 24.23) والبند 25.1. |
| ق-11.138 | **(يعدّل ق-11.118؛ اعتمده المالك 2026-12-20، 01:23؛ بلاغ المالك 2026-12-17، 19:57: «يقبل مرة، والمتصفح الخفي مرة ثانية، ومن متصفح جديد مرة ثالثة») تسجيل واحد للجهاز وواحد للعنوان في الجولة، دائماً.** كان التسجيل يتبع `cards.repeat_by`، فمع «الجهاز فقط» يُعدّ كل متصفح جديد أو نافذة خفية (معرّف جديد) شخصاً جديداً، خلافاً لطلب المالك الأصلي («منع تكرار تسجيل نفس الجهاز/IP في نفس القرعة»). الآن `mine` في `cards/raffle.ts` يعرف الشخص بمعرّف جهازه **أو** عنوانه أياً كان الإعداد، وحتى لو كان منع التكرار موقوفاً: المتصفح الثاني يرى «✓ أنت مسجّل في القرعة باسم «…»» وإرساله يغيّر الاسم ولا يضيف تسجيلاً. `cards.repeat_by` بقي لما وُضع له: مَن يمنعه فوز سابق. **تسجيلات مكررة أُدخلت قبل هذا الإصلاح** تبقى في قائمة المسجّلين، ولها عند السحب **فرصة واحدة** للعنوان (الأقدم منها) وجائزة واحدة؛ و`eligible` يعدّ الأشخاص. بلا ترحيل. *(نتيجته: مشترك جديد يأخذ في اليوم نفسه عنوان مشترك سجّل يُعدّ مسجّلاً؛ وهو ما قبله المالك لقاعدة «الجهاز أو العنوان».)* **ينتظر اعتماد المالك.** ***(حلّ محله T141.8، 2026-12-25، ق-11.155 وق-11.156:** التسجيل للجهاز وحده، وللعنوان فرصة واحدة عند السحب.)* |
| ق-11.139 | **T141.5 (اعتمدها المالك 2026-12-20، 01:23، مع ق-11.139 إلى ق-11.142، بعد نشرها؛ بلاغه 2026-12-19، 03:09: ثلاث بطاقات ضخمة بعد السحب) — مَن يُرسَل له الجولة المسحوبة** (`raffleLook` في `cards/raffle.ts`): للجميع بأسماء فائزيها ما دامت الأسماء معروضة (`cards.raffle.winners_hours`، يتحكم بها المالك) **وهي أحدث جولة مسحوبة لقرعتها**؛ فور سحب جولة أحدث من القرعة نفسها تختفي القديمة عن الجميع حتى قبل انتهاء المدة. بعد ذلك تبقى **لفائزها وحده** (جهازه أو عنوانه، ق-11.138) يومين من السحب (`SHOWN_AFTER_S`) بلا أسماء، ليستلم كرته، ولا يراها غيره. *(كانت تبقى يومين لكل من سجّل فيها، فائزاً أو خاسراً، بإعلانها وجائزتها؛ وهذا من ق-11.121 لا من ق-11.12 التي تحدد مَن يرى رقم الكرت.)* ولا تُرسل لمن لم يسجّل إن لم يبقَ فيها اسم يُعرض (لا مسجّلين، أو أخفى المالك كل الأسماء). |
| ق-11.140 | *(اقتراح Claude، اعتمده المالك 2026-12-19، 03:13)* **من سجّل ولم يفز:** يرى «لم يحالفك الحظ» داخل النتيجة ما دامت معروضة للجميع، ثم تختفي عنه. وإن كانت الأسماء لا تُعرض (المدة 0، أو «أخفِ الأسماء الآن») يرى سطر «لم يحالفك الحظ» وحده **6 ساعات من السحب** (`LOSER_TOLD_S`)، ما لم تُسحب جولة أحدث، حتى لا يبقى المسجّل بلا جواب. **والجولة الملغاة:** سطر لمن سجّل فيها يوماً، ويختفي إذا انتهت (بسحب أو إلغاء) جولة أحدث من القرعة نفسها؛ أما جولة أحدث ملغاة فلا تُخفي نتيجة أقدم مسحوبة. |
| ق-11.141 | **البطاقة الخفيفة** (`RaffleCard.tsx`): الإعلان والجائزة والعدّ التنازلي **للتسجيل المفتوح وحده** (وفي نافذة التسجيل). «بانتظار السحب»: العنوان و«أُغلق التسجيل…: بانتظار السحب» وسطر المسجّل. «ظهرت النتيجة»: العنوان وسطر المشترك والأسماء، **أول 6 ثم «عرض الكل (N)»** (`NAMES_SHOWN`). نتيجة تُرسل للمشترك وحده (فائز بعد المدة، أو خاسر في الساعات الست) والجولة الملغاة: **سطر واحد** «العنوان · الموعد» ثم الحال («مبروك! فزت في القرعة: اعرض كرتك» و«افتح كروتي»، أو «لم يحالفك الحظ»، أو «أُلغيت هذه القرعة»). الجولة القادمة **سطر واحد** بلا إعلان ولا جائزة ولا عنوان كبير. *(اقتراح Claude، اعتمده المالك:)* رسالة «ربحت كرتاً مؤخراً…» تُقال حين يُفتح التسجيل فقط، لا في سطر الجولة القادمة. |
| ق-11.142 | **الترتيب وربط الجولة القادمة:** التسجيل المفتوح أولاً، ثم «بانتظار السحب»، ثم النتائج (الأحدث أولاً)، ثم الجولات القادمة. كل جولة صار معها `raffleId`؛ والجولة القادمة لقرعة يومية لها صف على البطاقة (نتيجتها، أو سطر فائزها) تُوضع تحت أول صفوفها «🗓️ الجولة القادمة: يبدأ التسجيل غداً 8:00 ص» بلا تكرار العنوان والإعلان، وغيرها سطر مستقل «🗓️ «الاسم»: يبدأ التسجيل …». *(اعتمده المالك 03:13:)* نتيجة أمس المختصرة تبقى أثناء تسجيل اليوم ما دامت `winners_hours`، وتختفي فور سحب جولة اليوم. بلا ترحيل، ولا تغيير في اللوحة أو الهوتسبوت. *(موقف البلاغ نفسه على جوال 390 بكسل: البطاقة من 1071 بكسل إلى 314 لمن خسر أمس، و436 لفائز أمس.)* |
| ق-11.143 | **T141.6 (اعتمدها المالك 2026-12-20، 15:35، مع ق-11.143 إلى ق-11.147، بعد نشرها والتحقق منها؛ طلبها 01:14 واعتمد خطتها 01:23 مع الاقتراحات الأربعة) — شريط «لديك كرت… في «كروتي»» للكروت التي لم يرها المشترك بعد** (`MyCardsStrip` في `MyCardsLinks.tsx`). **لم تكن للشريط مدة اختفاء:** كان يظهر ما دام عند الجوال كرت في «كروتي»، أي 30 يوماً من كل فوز أو مدة منع التكرار إن طالت (ق-11.23)، بلا إغلاق. الآن يحفظ المتصفح أرقام الكروت التي رآها (`cardsSeen` في بيانات الجهاز)، والشريط يظهر فقط إن كان عند الجوال كرت رقمه ليس فيها. يُسجَّل «مرئياً»: كل ما تعرضه صفحة «كروتي» عند فتحها من أي طريق (زر الشريط، تذكرة الشريط العلوي، «المزيد»، لوحة التهنئة)، ومنها نسخة الجوال حين لا يُوصل إلى السيرفر؛ وكل كروت الجوال عند ضغط «×» في الشريط. كرت يُربح بعد ذلك رقمه جديد فيعود الشريط وحده. يُحفظ أعلى 100 رقم (السيرفر يرسل أحدث 50، والأرقام تتزايد). بلا ترحيل ولا تغيير في الخلفية أو العقد، ولا يُرسل شيء منه إلى السيرفر. |
| ق-11.144 | **ما لا يتغير، وشكل الشريط:** نص الشريط بالعدد الكلي للكروت («لديك 3 كروت في «كروتي»») مطابقاً لرقم التذكرة *(قرار المالك 01:23)*، ولو كان الجديد كرتاً واحداً. تذكرة الشريط العلوي برقمها وسطر «كروتي» في «المزيد» كما هما، والكروت نفسها في «كروتي» مدتها كاملة. الشريط صف واحد: التذكرة، النص (يلتف إن ضاق)، «افتح كروتي»، ثم «×» (40 بكسل، «إخفاء شريط كروتي») في طرفه. *(حدّ)* الحفظ في هذا المتصفح وحده: نافذة خفية أو متصفح آخر على الجوال نفسه، أو «امسح بياناتي»، يُظهر الشريط من جديد. |
| ق-11.145 | **زر «×» في رأس بطاقة «القرعة»** (`RaffleCard.tsx`؛ «إخفاء القرعة من الرئيسية»): يخفي البطاقة كلها في أي حال (تسجيل مفتوح، نتيجة، جولة قادمة). يحفظ المتصفح صفوف البطاقة لحظة الإغلاق كلاً بحالته (`raffleHidden`: `r7:drawn`، `r8:open`، و`f3:soon` لجولة قادمة من قرعة يومية لم تُنشأ جولتها بعد). **تعود البطاقة وحدها بخبر:** صف حالته **تسجيل مفتوح** أو **ظهرت النتيجة** أو **أُلغيت** وليس بين المحفوظ بحالته. فمن أغلق نتيجة الليلة وسطر الجولة القادمة تعود له عند فتح تسجيل الجولة التالية، ومن سجّل ثم أغلق تعود له عند صدور نتيجة جولته (أو إلغائها، *اقتراح Claude 2، اعتمده المالك*). **إغلاق التسجيل («بانتظار السحب») وسطر «الجولة القادمة» ليسا خبراً** *(اقتراح Claude 1، اعتمده المالك)*: لا يعيدانها وحدهما ولو لم يكونا بين المحفوظ. وعند الخبر **ينتهي الإغلاق ويُنسى** (يُمسح المحفوظ)، فما يأتي بعده يُعرض كما على جوال لم يُغلق شيئاً. |
| ق-11.146 | *(اقتراح Claude 4، اعتمده المالك 01:23)* **التراجع:** بعد «×» مباشرة يقف مكان البطاقة سطر صغير «أُخفيت القرعة من الرئيسية.» وزر «تراجع» يعيدها كما كانت؛ يبقى حتى يغادر المشترك الرئيسية (صفحة أخرى أو إعادة تحميل) ثم لا يقف مكانها شيء. السبب: ضغطة بالخطأ والتسجيل مفتوح كانت تفوّت القرعة بلا طريق لإرجاعها. الإغلاق من تبويب آخر للبوابة يتبعه هذا التبويب بلا سطر تراجع. |
| ق-11.147 | **ما لا يمسّه الإغلاق:** *(اقتراح Claude 3، اعتمده المالك)* رابط الهوتسبوت «سجّل في القرعة» (`/?src=hs#raffle`) يفتح البطاقة المغلقة عند فتح الصفحة (المشترك طلبها)، وله أن يغلقها بعدها. البطاقة المغلقة تسأل السيرفر كما تسأل المفتوحة (الطلبات نفسها بلا زيادة: بها يُعرف الخبر)، ولا تعدّ الثواني. كرت الفائز في «كروتي» ولوحة «مبروك» وتذكرة الشريط العلوي وشريط «كروتي» كما هي ولو أغلق نتيجته. *(حدود)* الحفظ في هذا المتصفح وحده (60 صفاً على الأكثر)، ويزول بـ«امسح بياناتي»؛ ولا زر لإظهار البطاقة المغلقة يدوياً بعد مغادرة الرئيسية: تعود بالخبر أو برابط الهوتسبوت. |

# 014_predictions — «توقّع المباراة واربح»: الجولات والتوقعات (القرار ق-11، T129.5)

*(جدولا التوقع اللذان أخّرهما ق-11.25 إلى هذا الجزء.)* **T129.5** يبني توقّع المباراة: الكود في `backend/src/cards/predict.ts` (الجولات، والتوقع، والاعتماد والتوزيع)، ومسارات المشترك والمالك في العقد §3.12 و§6.11.

```sql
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
```

قراراته ق-11.47 إلى ق-11.56 في جدول ق-11 أعلاه (قسم `013_free_cards`)، **اعتمدها المالك مع T129.5 يوم 2026-12-07**. **T129.6** («كروتي» ولوحة التهنئة وسكربت التحقق) لا يضيف جدولاً: `card_wins.seen_at` من `013` يكفيه، وقراراته ق-11.57 إلى ق-11.61 في الجدول نفسه، **اعتمدها المالك مع T129.6 يوم 2026-12-07**.

# 015_download_hours — التحميل بالساعة لاستثناء المحمّلين من الكنز (القرار ق-11، T130.1)

*(طلبه المالك 2026-12-08 مع T130: «أي جهاز/عنوان تجاوز تحميله عبر البوابة 2 جيجا بايت خلال 24 ساعة يُستثنى تلقائياً من الكنز المخفي لمدة 24 ساعة». اعتمد الترحيل بالساعة في جوابه 3.)* `download_usage` (`008`) يجمع باليوم، والنافذة المتحركة تحتاج الساعة. يكتبه `backend/src/downloads/usage.ts` من السطر نفسه وفي المعاملة نفسها مع `download_usage` وموضع القراءة، فلا يُعدّ سطر مرتين. يقرؤه `backend/src/cards/downloaders.ts`. القرارات ق-11.66 إلى ق-11.68 وق-11.75 وق-11.77 في جدول ق-11 (قسم `013_free_cards`).

```sql
-- ما حمّله كل جهاز من كل عنوان في كل ساعة (من سجل Nginx، ساعة انتهاء الطلب)
CREATE TABLE download_hours (
  hour      INTEGER NOT NULL CHECK (hour >= 0),   -- الثواني منذ 1970 ÷ 3600، بلا كسر
  client_id INTEGER NOT NULL REFERENCES download_clients (id) ON DELETE CASCADE,
  ip        TEXT    NOT NULL,                      -- عنوان الطلب كما رآه Nginx
  bytes     INTEGER NOT NULL DEFAULT 0 CHECK (bytes >= 0),
  PRIMARY KEY (hour, client_id, ip)
) STRICT, WITHOUT ROWID;
CREATE INDEX download_hours_client ON download_hours (client_id, hour);
CREATE INDEX download_hours_ip ON download_hours (ip, hour);
```

# 016_predict_tiers — توقّع المباراة بالقرعة وبنوعين، ونص المالك للمباراة (القرار ق-11، T131.2)

*(طلبه المالك 2026-12-09 مع T131، واعتمد خطته `predict-tiers-plan.md`.)* لا جدول جديد: عمودان في `prediction_rounds` وفهرسها الفريد بالنوع. الكود في `backend/src/cards/predict.ts`، والقرارات ق-11.85 إلى ق-11.95 وق-11.98 وق-11.99 في جدول ق-11 (قسم `013_free_cards`). **الجولات المفتوحة قبله تبقى «بالأسبقية»** كما أُعلنت (القيمة الافتراضية للعمود)، والجديدة يفتحها المالك «بالقرعة» ما لم يختر غيرها.

```sql
-- طريقة التوزيع: القرعة أو الأسبقية؛ ما فُتح قبل هذا الترحيل بالأسبقية كما أُعلن
ALTER TABLE prediction_rounds ADD COLUMN draw TEXT NOT NULL DEFAULT 'first' CHECK (draw IN ('lottery', 'first'));
-- نص المالك لهذه المباراة، نفسه في جولتيها؛ NULL: بلا نص
ALTER TABLE prediction_rounds ADD COLUMN note TEXT CHECK (note IS NULL OR length(note) BETWEEN 1 AND 300);
-- جولة لكل نوع في المباراة، إلا ما أُلغي
DROP INDEX prediction_rounds_match;
CREATE UNIQUE INDEX prediction_rounds_match ON prediction_rounds (provider, provider_match_id, kind) WHERE status <> 'cancelled';
```

# 017_cards_per_winner — عدد الكروت لكل فائز في توقّع المباراة (القرار ق-11، T132)

*(طلبه المالك 2026-12-09 فوق T131، ليُنشرا معاً؛ اعتمده مع ق-11.100 إلى ق-11.105 في اليوم نفسه.)* لا جدول جديد: عمود في `prediction_rounds` وعمود في `card_wins`. الكود في `backend/src/cards/predict.ts`، والقرارات ق-11.100 إلى ق-11.105 في جدول ق-11 (قسم `013_free_cards`). **الجولات المفتوحة قبله تبقى بكرت واحد لكل فائز** كما أُعلنت (القيمة الافتراضية للعمود). كروت الفائز الواحد صفوف في سجل الفائزين، كرت في كل صف كما كان: أولها هو الذي يسمّيه `predictions.win_id`، والباقي تسمّيه بـ`lead_id`.

```sql
-- عدد الكروت لكل فائز في هذه الجائزة؛ ما فُتح قبل هذا الترحيل كرت واحد كما أُعلن
ALTER TABLE prediction_rounds ADD COLUMN per_winner INTEGER NOT NULL DEFAULT 1 CHECK (per_winner BETWEEN 1 AND 10);
-- كروت الفائز الواحد بعد أولها: كل منها يسمّي الأول؛ NULL: أول كروته، أو كرت بطريقة أخرى
ALTER TABLE card_wins ADD COLUMN lead_id INTEGER REFERENCES card_wins (id) CHECK (lead_id IS NULL OR method = 'prediction');
CREATE INDEX card_wins_lead ON card_wins (lead_id) WHERE lead_id IS NOT NULL;
```

# 018_predict_paths_names — مسار واحد للتوقع، واسم المتوقّع، وأسماء الفائزين في الرئيسية (القرار ق-11، T134)

*(طلبه المالك 2026-12-09، 14:11، واعتمده مع ق-11.106 إلى ق-11.111 في 15:07، ثم كاملاً بتعديل الاسم (ق-11.108) في 16:06 بعد نشره على السيرفر.)* لا جدول جديد: ثلاثة أعمدة في `predictions` وعمود في `prediction_rounds`، وحذف واحد. الكود في `backend/src/cards/predict.ts`، والقرارات ق-11.106 إلى ق-11.111 في جدول ق-11 (قسم `013_free_cards`). **التوقع الآن مسار واحد** (ق-11.106): صف واحد في جولة النتيجة (الأهداف وحدها) أو في جولة الفائز (الفائز وحده)، ولم يعد التوقع بالنتيجة يُنسخ إلى جولة الفائز (يحل محل ق-11.90). **ما سبق الترحيل** (ق-11.107): من توقّع النتيجة في مباراة لم تُعتمد كان له صف ثانٍ في «الفائز أو التعادل» صنعته نتيجته؛ يُحذف ذلك الصف ويبقى في مسار النتيجة، ويستطيع تبديل المسار قبل الصافرة. المباريات المعتمدة لا تُمسّ.

```sql
-- الاسم الذي كتبه المتوقّع (من 2 إلى 40 حرفاً بعد تنظيف الفراغات)؛ NULL: توقع قبل هذا الترحيل
ALTER TABLE predictions ADD COLUMN predictor_name TEXT CHECK (predictor_name IS NULL OR length(predictor_name) BETWEEN 2 AND 40);
-- تصحيح المالك للاسم؛ يظهر بدل ما كتبه المتوقّع
ALTER TABLE predictions ADD COLUMN shown_name TEXT CHECK (shown_name IS NULL OR length(shown_name) BETWEEN 2 AND 40);
-- 1: أخفاه المالك من العرض العام
ALTER TABLE predictions ADD COLUMN name_hidden INTEGER NOT NULL DEFAULT 0 CHECK (name_hidden IN (0, 1));
-- حتى متى تظهر أسماء الفائزين بالنتيجة بالضبط في الرئيسية؛ لجولة النتيجة وحدها، بعد اعتمادها
ALTER TABLE prediction_rounds ADD COLUMN winners_visible_until INTEGER CHECK (winners_visible_until IS NULL OR kind = 'score');
-- مسار واحد: من توقّع النتيجة في مباراة لم تُعتمد يخرج من «الفائز أو التعادل» فيها
DELETE FROM predictions
 WHERE win_id IS NULL
   AND round_id IN (SELECT id FROM prediction_rounds WHERE kind = 'outcome' AND status = 'open')
   AND EXISTS (
     SELECT 1 FROM predictions s
       JOIN prediction_rounds sr ON sr.id = s.round_id
       JOIN prediction_rounds o ON o.id = predictions.round_id
      WHERE sr.kind = 'score' AND sr.status = 'open'
        AND sr.provider = o.provider AND sr.provider_match_id = o.provider_match_id
        AND ((s.device_id IS NOT NULL AND s.device_id = predictions.device_id)
          OR (s.device_id IS NULL AND predictions.device_id IS NULL AND s.ip = predictions.ip)));
```

# 019_search_names — الأسماء التي يُبحث بها عن العمل (القرار ق-13، T136 · FR-1618)

*(شكوى المشتركين 2026-12-12: مسرحيات مصرية و«هارون الرشيد» لا تظهر في البحث. اعتمد المالك الخطة وق-13.1 وق-13.2 في 01:12، وأضاف تنظيف اسم الملف من الامتداد ووسوم الجودة وتوحيد الحروف قبل فهرسته؛ واعتمد T136 (`4a79c5e`) مع ق-13.3 إلى ق-13.9 في 01:56.)* لا جدول جديد: عمود في `titles` وعمود في `title_overrides`. الكود في `backend/src/catalog/searchNames.ts`، وتكتب المزامنة نص البحث بعد كتابة ملفات العمل (`jellyfin/sync.ts`)، وتكتبه لوحة «صحّح العمل» فوراً عند حفظ الأسماء الأخرى (`admin/titles.ts`، العقد §6.6).

**السبب:** اسم الفيلم المعروض يأتي من Jellyfin، وJellyfin يأخذه من TMDB حين يطابق العمل. والمسرحيات في مكتبة من نوع `movies`. فإن طابق Jellyfin مسرحية خطأً أو أعطاها اسماً أجنبياً، لم يجدها المشترك بالاسم الذي يعرفه، لأن `search_text` كان الاسم والاسم الأصلي والسنة فقط. المسلسل لا يتأثر: اسمه اسم مجلده منذ T058c.

**`search_text` الآن** = تطبيع (`name` + `original_title` + `year` + للصوت `artist` و`album` *(كما كان)* + **للفيلم والمقطع:** اسم مجلده الخاص وأسماء ملفاته منظفة + **لكل عمل:** أسماؤه الأخرى من المالك)، ثم الجذوع، بالدالة نفسها التي تطبّع ما يكتبه المشترك (توحيد `أ إ آ ٱ` و`ة` و`ى` و`ؤ` و`ئ`، وحذف التشكيل والتطويل، والأرقام الهندية).

| القرار | المضمون |
|---|---|
| ق-13.1 | *(اعتمده المالك 2026-12-12)* **يُبحث عن الفيلم والمقطع باسم مجلده الخاص وأسماء ملفاته** إلى جانب اسمه المعروض. الاسم المعروض لا يتغير. لا تُضاف أسماء ملفات الحلقات (كثيرة ومتشابهة)، والمسلسل يبقى باسم مجلده، والصوت باسم ملفه كما كان. |
| ق-13.2 | *(اعتمده المالك 2026-12-12)* **«أسماء أخرى للبحث» لكل عمل** في لوحة «صحّح العمل». |
| ق-13.3 | *(اعتمده المالك 2026-12-12)* **المجلد الخاص:** المجلد الذي فيه أول ملف للعمل (`titles.file_folder`)، أو الذي فوقه إن كان اسمه جزءاً أو موسماً أو قرصاً أو رقماً مجرداً («الجزء الثاني»، `Season 2`، `CD1`، «2»). **لا يُضاف** إن لم يكن فيه حرفان على الأقل (سنة مثل «2023» أو «2021-2022»، أو رقم)، أو كانت كل كلماته من اسم القسم (بعد التطبيع والجذوع: «الأفلام» في قسم «الأفلام العربية»)، أو **كان فيه أول ملف لأكثر من 6 أعمال من القسم نفسه** (`FOLDER_MAX_TITLES`): ذلك مجلد تصنيف («أفلام عربية») لا مجلد عمل. فالمسرحية المقسومة أجزاءً في مجلد واحد تأخذ اسم مجلدها، والفيلم الملقى مع مئات غيره لا يأخذ اسم مجلدهم. |
| ق-13.4 | *(اعتمده المالك 2026-12-12)* **تنظيف اسم الملف** (`cleanFileName`): بلا المجلد ولا الامتداد، والترميز مُصلَح (`names.ts`)، وما بين `[ ]` و`{ }` محذوف (مواقع ومجموعات)، وقنوات الصوت (`5.1`، `DDP5.1`، `AAC2.0`) محذوفة قبل تقطيع الاسم على النقاط، ثم تُحذف الكلمات: الدقة (`1080p`، `720p`، `2160p`…)، والجودة والمصدر (`4K`، `HD`، `WEB-DL`، `WEBRip`، `BluRay`، `HDTV`، `DVDRip`، `HDCAM`…)، والترميز (`x264`، `H.265`، `HEVC`، `AAC`، `AC3`، `DTS`، `10bit`…)، ووسوم الإصدار (`PROPER`، `REPACK`، `Extended`، `NF`، `AMZN`، `YTS`…)، والأختام (`www`، `.com`، ما فيه `@`، رقم من 7 أرقام فأكثر). **تبقى** السنة وما بين `( )` وأرقام الأجزاء وكلمتا «مدبلج» و«مترجم». ما لا يبقى فيه حرف لا يُضاف. ثم التطبيع نفسه للبحث. |
| ق-13.5 | *(اعتمده المالك 2026-12-12)* **أسماء ملفات الفيلم:** حتى 3 أسماء مختلفة (بعد التنظيف والتطبيع) من نسخه، بترتيب النسخ. |
| ق-13.6 | *(اعتمده المالك 2026-12-12)* **الأسماء الأخرى:** حتى 10 أسماء، كل اسم من 2 إلى 80 حرفاً بعد ضغط الفراغات، ولكل نوع (فيلم، مسلسل، مقطع، صوت). تُحفظ كما كتبها المالك، اسم في كل سطر، في `title_overrides.search_aliases` (مربوطة بمعرّف Jellyfin، فتبقى بعد كل مزامنة). المكرر بعد التطبيع يُحذف. **تسري فوراً:** الحفظ يكتب نص البحث في الطلب نفسه. وقائمة فارغة تحذفها، و«أزل كل التصحيحات» (`DELETE …/override`) يحذفها مع غيرها. |
| ق-13.7 | *(اعتمده المالك 2026-12-12)* **الترتيب لا يتغير:** الاسم المعروض المطابق تماماً أولاً، ثم المطابق بالجذع، ثم ما يبدأ به، ثم `bm25`. الأسماء الإضافية تجعل العمل يُوجد، ولا تقدّمه على عمل اسمه المعروض هو ما كُتب. بحث الإدارة عن عمل (`GET /api/admin/titles?q=`) يقرأ النص نفسه، فيجد العمل بها أيضاً. |
| ق-13.8 | *(اعتمده المالك 2026-12-12)* **لوحة «صحّح العمل» تعرض ما يُبحث به عن العمل:** اسم مجلده الخاص (أو أنه لا يُستعمل) وأسماء ملفاته المنظفة، مع حقل الأسماء الأخرى. |
| ق-13.9 | *(اعتمده المالك 2026-12-12)* **بعد النشر:** الترحيل يملأ `file_folder` من الملفات الموجودة، فأول مزامنة تعرف كم عملاً في كل مجلد. نص البحث يتجدد لكل عمل في أول **مزامنة كاملة** (الليلية، أو زر «مزامنة كاملة» في اللوحة)، والمزامنة السريعة تجدده لما تغيّر فقط. فهرس البحث يُعاد كتابته مرة واحدة لكل عمل تغيّر نصه. |
| ق-13.10 | *(اعتمده المالك 2026-12-12، 03:58؛ T138.0)* **أسماء مجموعات المسلسل:** أسماء مواسمه ومجموعات حلقاته (`seasons.name`، وهي أسماء مجلداتها حين لا تكون مواسم) في نص بحثه، حتى 30 اسماً، **إلا** ما ليس عنواناً: الموسم والجزء والقرص والرقم المجرد (`Season 1`، «الموسم 2»، «الجزء الأول»، `CD1`، «5»)، وما ليس فيه حرفان، و«حلقات خاصة» وأمثالها، واسم المسلسل نفسه. فمجلد جامع قرأه Jellyfin مسلسلاً واحداً («مسلاسلات سورية تاريخية» وفيه «هارون الرشيد») يوجد بأسماء مسلسلاته. ولوحة «صحّح العمل» تعرضها («مجموعات حلقاته»، `searchNames.groups`). |

```sql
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
```

# 020_folders — مجلدات الفهرس وصورة مجلدات الـ NAS (القرار ق-14، T137 · FR-1619)

*(خطة المالك 2026-12-12: شجرة المحتوى في الإدارة (T138) والتصفح الهرمي للمشتركين (T139) تقرآن هذه الطبقة. اعتمد ق-14.1 إلى ق-14.3 في 01:12، وتفصيل T137 مع ق-14.4 إلى ق-14.14 في 02:05، وأضاف إلى ق-14.8 ألا تُحذف السنوات من أسماء المجلدات.)* **لا تُقرأ الـ NAS ولا يُسأل Jellyfin عند فتح أي صفحة.** `catalog_folders` تبنيها المزامنة من المسارات التي تحفظها أصلاً (`backend/src/catalog/folders.ts`)؛ و`nas_tree` تقرؤها الخلفية ليلاً من الـ NAS بأسماء المجلدات فقط (`backend/src/nas/tree.ts`). المساران في العقد §6.13، والأداة للقراءة فقط `backend\dist\cli\folders.js` (`catalog/folderReport.ts`).

| القرار | المضمون |
|---|---|
| ق-14.1 | *(اعتمده المالك 2026-12-12)* `catalog_folders` تُبنى أثناء المزامنة، وصورة `nas_tree` ليلية مع زر تحديث يدوي، بلا قراءة حية للـ NAS عند فتح الصفحات. |
| ق-14.2 | *(اعتمده المالك 2026-12-12؛ يُبنى في T138)* شجرة المحتوى: التبويب ← القسم ← المجلدات ← العمل ← المواسم والحلقات، مع فرعَي «على الـ NAS وغير مربوط» و«مربوط وغير ظاهر». |
| ق-14.3 | *(اعتمده المالك 2026-12-12؛ يُبنى في T138)* أدوات اللوحة القائمة من كل عقدة، وزر واحد جديد «إعادة قراءة هذا المجلد» (يستعمل قراءة المجلد الواحد في `nas/tree.ts`). |
| ق-14.4 | *(اعتمده المالك 2026-12-12)* **جذور القسم:** مسارات مكتبته في Jellyfin (`GET /Library/VirtualFolders` بمفتاح الإدارة، مرة في كل مزامنة تبني المجلدات). بلا المفتاح: أطول مجلد مشترك بين أعمال القسم، لكل مشاركة. إن لم يجب Jellyfin تبقى المجلدات كما كانت في هذه المزامنة، لأن جذوراً أخرى تغيّر أرقامها. المكتبة على مجلدات السنوات (ق-05.12) تصير سنواتها جذورها. |
| ق-14.5 | *(اعتمده المالك 2026-12-12)* **مجلد العمل:** المسلسل في المجلد الذي فوق مجلده؛ الفيلم والمقطع في الذي فوق مجلده إن لم يكن فيه شيء لعمل آخر، وإلا في مجلده (المسرحية بجزأين مجلد فيه عملان)؛ الصوت في مجلد ملفه. العمل الذي مجلده هو مجلد المكتبة نفسه يظهر فيه. العمل خارج كل الجذور، أو بلا مسار على الـ NAS، بلا مجلد (`catalog_folder_id` فارغ). |
| ق-14.6 | *(اعتمده المالك 2026-12-12)* تُحفظ السلسلة كاملة من الجذر إلى مجلد كل عمل، و`pass_through = 1` للمجلد الذي تحته مجلد واحد ولا عمل فيه: يُتجاوز في العرض (T139) ولا يُحذف. |
| ق-14.7 | *(اعتمده المالك 2026-12-12)* **ثبات الأرقام:** المجلد يُعرف بقسمه ومساره (`UNIQUE (section_id, path_key)`)، فرقمه باقٍ بين المزامنات؛ لا يُكتب إلا ما تغيّر. المجلد الذي يختفي يُحذف صفه، والرابط القديم إليه يرجع إلى أول القسم (T139). `lo` و`hi` يرقّمان مجلدات القسم بترتيب أسمائها، فما تحت مجلد مدى واحد. المجلد نفسه في مكتبتين صف في كل قسم. |
| ق-14.8 | *(اعتمده المالك 2026-12-12 بإضافته)* **الاسم للمشتركين** (`display_name`): الترميز مُصلَح، والشرطة السفلية مسافة، ووسم `[tmdbid-…]` محذوف، وترقيم البداية من رقم إلى ثلاثة أرقام مع علامته محذوف (`1-اليمنية` ← «اليمنية»، `02. خليجي` ← «خليجي»، `(4) …`). **السنة لا تُحذف أبداً:** أربعة أرقام ليست ترقيماً (`2023`، `2024 - رمضان`، `2021-2022` كما هي)، ولا رقم تليه مسافة فقط («7 أيام»)، ولا ما لا يبقى بعده حرف («1-2»). المسار الكامل (`path`) للإدارة وحدها، لا يُرسل لمشترك أبداً (د2). إعادة تسمية المجلد وإخفاؤه من اللوحة مع T139. |
| ق-14.9 | *(اعتمده المالك 2026-12-12)* **ما تقرؤه الصورة:** المشاركات والأسماء المستثناة نفسها في فحص المجلدات الجديدة (`nas.watch_shares`، `nas.watch_ignore`). المستثنى يُكتب صفه بحالة `ignored` ولا يُدخل إليه، ومجلدات النظام (`@Recycle`، `.streams`…) لا تُكتب. |
| ق-14.10 | *(اعتمده المالك 2026-12-12)* **الحمل على الـ NAS:** أسماء فقط، لا يُفتح ملف ولا يُسأل عن حجمه. مجلد واحد في المرة (`nas.tree_parallel` من 1 إلى 4)، و15 ثانية لكل مجلد، وسقف للتشغيل (`nas.tree_max_minutes`، 60 افتراضياً). التشغيل الذي يبلغ سقفه يقف ويقول ذلك، والتالي يبدأ بالمشاركات الأقدم قراءة كاملة (`nas_tree_shares`). المجلد «اختفى» (`gone_at`) فقط إن قُرئ أبوه ولم يكن فيه، ومعه كل ما تحته؛ ومن لم يُقرأ (`unread`) يبقى بما كان له. إن لم يجب أي مجلد فالتشغيل «فشل» ولا يُستنتج شيء. |
| ق-14.11 | *(اعتمده المالك 2026-12-12)* **الترتيب ليلاً:** المزامنة الكاملة، ثم التنظيف، ثم فحص المجلدات الجديدة (ق-02)، ثم قياس الأحجام (ق-09)، ثم الصورة (`nas.tree_enabled`). وزر «تحديث صورة الـ NAS» يُرفض برسالة إن كان فحص أو قياس أو قراءة أخرى يعمل: قارئ واحد للـ NAS في الوقت نفسه. |
| ق-14.12 | *(اعتمده المالك 2026-12-12)* **ما يُخزَّن من كل جهة:** من الـ NAS ملفات كل مجلد مباشرة (`media_here`، ومنها صوت `audio_here`)، وما لا يقرؤه Jellyfin أو لم يكتمل (`other_here`)، ومجموعه مع ما تحته (`media_total`)، والمكتبات التي يقع تحتها. ومن البوابة في كل مجلد فهرس أعماله وملفاتها (`titles_*`، `files_total`). **ما قرأه Jellyfin لكل مجلد لا يُخزَّن** (يحتاج سؤال Jellyfin عن كل مكتبة كل ليلة)؛ عند الفرق تعطي «ربط ومزامنة» و«مزامنة هذا المجلد» الإثبات التفصيلي. |
| ق-14.13 | *(اعتمده المالك 2026-12-12)* **الاحتفاظ:** المجلد الذي اختفى يبقى 30 يوماً ثم يُحذف، وآخر 200 تشغيل للصورة (التنظيف الليلي، `deleteOldTreeRows`). |
| ق-14.14 | *(اعتمده المالك 2026-12-12)* **لاحقاً، ليس الآن:** أن يقرأ فحص المجلدات الجديدة وقياس الأحجام من الصورة بدل قراءتهما الخاصة للـ NAS. لا يتغيران في T137. |
| ق-14.15 | *(اعتمده المالك 2026-12-12، 03:58، مع ملاحظته؛ T138.0، يعدّل ق-14.4)* **أين تبدأ شجرة القسم** (`topFolders`): جذور القسم على مشاركة واحدة تبدأ من المجلد الذي تلتقي فيه إن كان تحت المشاركة («مكتبة رمضان» ← «2019» ← «شامية»)؛ والجذر الذي له اسم جذر آخر، أو اسمه جزء أو موسم أو رقم (`part1`)، يرتفع مجلداً واحداً؛ ولا يصير اسم المشاركة نفسه (`sa7-05`) عقدة أبداً (د2): الجذر الذي تحت المشاركة مباشرة يبقى كما هو. والجذر داخل جذر آخر ليس بداية. الأعمال تبقى في مجلداتها، والمجلدات بين البداية ومسار المكتبة مستويات بلا أعمال. |
| ق-14.16 | *(اعتمده المالك 2026-12-12، 03:58؛ T138.1–T138.2)* **صفحة «شجرة المحتوى»** في الإدارة بعد «الإحصاءات»، بعرضين: **عرض المشترك** (الفرعان «على الـ NAS وغير مربوط» و«مربوط وغير ظاهر»، ثم التبويب ← القسم ← المجلدات ← العمل ← المواسم/المجموعات ← الحلقات، والأقسام بلا تبويب تحت «أقسام بلا تبويب») و**عرض الـ NAS** (المشاركة ← المجلدات من الصورة). لكل عقدة ملفات الـ NAS تحتها وملفات البوابة تحتها وحكم في جملة. ولوحة تفاصيل فيها المسار على الـ NAS (للمدير وحده، د2) والأدوات. `backend/src/admin/contentTree.ts`، العقد §6.14. |
| ق-14.17 | *(اعتمده المالك 2026-12-12)* **الأحكام**، أولها يغلب: مستثنى من القراءة؛ لم يُقرأ في آخر صورة؛ لم تصله الصورة بعد؛ لا ملفات يقرؤها Jellyfin؛ غير مربوط (لا يقع في مكتبة، ولا تحته مسار مكتبة)، أو «فيه مجلدات مربوطة بمكتبات» حين تحته مسار مكتبة؛ مربوط ولم يصل البوابة شيء منه؛ قسمه غير مفعّل؛ مجلد جامع (ق-14.18)؛ جزئي (ملفات الـ NAS أكثر من ملفات البوابة، بالفرق)؛ ظاهر. وللعمل: مخفي من الإدارة (أو مخفي حتى وقت لم يأتِ) يغلب، ثم قسمه غير مفعّل، ثم جامع، ثم جزئي (للمسلسل: مجلده على الـ NAS)، ثم ظاهر. |
| ق-14.18 | *(اعتمده المالك 2026-12-12)* **المجلد الجامع:** مسلسل مجلده على الـ NAS فيه مجلدان أو أكثر، في كل منهما 5 ملفات أو أكثر، واسمه فيه حرفان على الأقل وليس موسماً ولا جزءاً ولا قرصاً ولا سنة ولا رقماً. يقال الحكم ومعه ما يُفعل على الـ NAS (نقل تلك المجلدات مستوى إلى أعلى ثم «مزامنة مكتبة»، ويضيع من المنقول «أكمل المشاهدة» والمفضلة)؛ لا يغيّر شيئاً. |
| ق-14.19 | *(اعتمده المالك 2026-12-12 مع ملاحظته)* **عدّ ملفات البوابة تحت كل مجلد في الذاكرة** من `media_files.nas_path`، لا جدول: يُبنى عند أول طلب للشجرة بعد الإقلاع، ويُسخَّن بعد ثانيتين من الإقلاع، ويُعاد حين تتغير البوابة (آخر مزامنة انتهت وعدد الملفات). فلا تظهر الأعداد صفراً بعد إعادة تشغيل. |
| ق-14.20 | *(اعتمده المالك 2026-12-12)* **الشجرة للقراءة فقط:** مساراتها `GET` وحدها. أدوات كل عقدة هي أدوات اللوحة الحالية بحراستها: «إعادة قراءة هذا المجلد» (§6.13)، «فتح في مجلدات الـ NAS» أو «فحص المجلدات الجديدة» (§6.6)، «مزامنة هذا المجلد» و«مزامنة مكتبة» (§6.6)، «تفعيل القسم» (§6.2)، «إظهار العمل» و«صحّح العمل» (§6.8). لا شيء يُكتب على الـ NAS أو في Jellyfin من الشجرة. |
| ق-14.21 | *(اعتمده المالك 2026-12-12)* **الترقيم:** المجلدات كلها في الصفحة الأولى ثم الأعمال 100 في الصفحة (`next`)، ومجلدات الـ NAS 100 في الصفحة، والحلقات 500 في الموسم على الأكثر. البحث: 20 عملاً و20 مجلداً من الفهرس و20 من الـ NAS، كل منها بطريقه من أعلى الشجرة. |

**قراءة مجلد واحد وما تحته** (لـ«إعادة قراءة هذا المجلد» في T138): 2000 مجلد أو دقيقة على الأكثر، ثم تُحسب المجاميع فوقه من جديد.

```sql
CREATE TABLE catalog_folders (
  id           INTEGER PRIMARY KEY,
  section_id   INTEGER NOT NULL REFERENCES sections (id) ON DELETE CASCADE,
  parent_id    INTEGER REFERENCES catalog_folders (id) ON DELETE CASCADE,   -- NULL: مجلد مكتبة (جذر)
  path_key     TEXT    NOT NULL,              -- "sa7-05/sa7/sa7/المسرحيات": بلا الخادم، حروف صغيرة، NFC
  path         TEXT    NOT NULL,              -- كما هو على الـ NAS؛ للإدارة وحدها، لا يُرسل لمشترك (د2)
  name         TEXT    NOT NULL,              -- اسم المجلد كما هو
  display_name TEXT    NOT NULL,              -- الاسم المنظف للمشتركين (ق-14.8)
  depth        INTEGER NOT NULL CHECK (depth >= 0),
  pass_through INTEGER NOT NULL DEFAULT 0 CHECK (pass_through IN (0, 1)),   -- مجلد واحد تحته ولا عمل فيه (ق-14.6)
  lo           INTEGER NOT NULL,              -- ترتيب المجلد في قسمه؛ ما تحته بين lo وhi
  hi           INTEGER NOT NULL,
  titles_here  INTEGER NOT NULL DEFAULT 0 CHECK (titles_here >= 0),
  titles_total INTEGER NOT NULL DEFAULT 0 CHECK (titles_total >= 0),
  files_total  INTEGER NOT NULL DEFAULT 0 CHECK (files_total >= 0),
  built_at     INTEGER NOT NULL,
  UNIQUE (section_id, path_key),
  CHECK (lo <= hi),
  CHECK ((parent_id IS NULL) = (depth = 0))
) STRICT;
CREATE INDEX catalog_folders_parent ON catalog_folders (parent_id);
CREATE INDEX catalog_folders_range ON catalog_folders (section_id, lo, hi);
CREATE INDEX catalog_folders_key ON catalog_folders (path_key);

-- المجلد الذي يظهر فيه العمل؛ NULL: لا مسار له على الـ NAS، أو لم تُبنَ المجلدات بعد
ALTER TABLE titles ADD COLUMN catalog_folder_id INTEGER REFERENCES catalog_folders (id) ON DELETE SET NULL;
CREATE INDEX titles_catalog_folder ON titles (catalog_folder_id) WHERE catalog_folder_id IS NOT NULL;

CREATE TABLE nas_tree (
  id            INTEGER PRIMARY KEY,
  path_key      TEXT    NOT NULL UNIQUE,      -- "sa7-05/sa7/sa7/المسرحيات"؛ المشاركة وحدها جذر
  parent_id     INTEGER REFERENCES nas_tree (id) ON DELETE CASCADE,
  share         TEXT    NOT NULL,             -- بحروف صغيرة
  name          TEXT    NOT NULL,
  path          TEXT    NOT NULL,             -- \\192.168.50.233\sa7-05\SA7\sa7\المسرحيات
  depth         INTEGER NOT NULL CHECK (depth >= 0),
  status        TEXT    NOT NULL CHECK (status IN ('listed', 'pending', 'ignored', 'unread')),
  media_here    INTEGER NOT NULL DEFAULT 0 CHECK (media_here >= 0),    -- ملفات فيديو أو صوت يقرؤها Jellyfin، فيه مباشرة
  audio_here    INTEGER NOT NULL DEFAULT 0 CHECK (audio_here >= 0),    -- منها صوت فقط
  other_here    INTEGER NOT NULL DEFAULT 0 CHECK (other_here >= 0),    -- فيديو أو صوت لا يقرؤه Jellyfin، أو تحميل لم يكتمل
  dirs_here     INTEGER NOT NULL DEFAULT 0 CHECK (dirs_here >= 0),
  media_total   INTEGER NOT NULL DEFAULT 0 CHECK (media_total >= 0),   -- هو وكل ما تحته
  libraries     TEXT    CHECK (libraries IS NULL OR json_valid(libraries)),   -- أسماء مكتبات Jellyfin التي يقع تحت مسارها
  is_location   INTEGER NOT NULL DEFAULT 0 CHECK (is_location IN (0, 1)),   -- هو نفسه مسار مكتبة
  search_name   TEXT    NOT NULL,             -- الاسم مطبَّعاً للبحث في الشجرة
  first_seen_at INTEGER NOT NULL,
  listed_at     INTEGER,                      -- آخر قراءة لأسمائه؛ NULL: لم يُقرأ قط
  gone_at       INTEGER,                      -- قُرئ أبوه ولم يكن فيه
  CHECK ((parent_id IS NULL) = (depth = 0))
) STRICT;
CREATE INDEX nas_tree_parent ON nas_tree (parent_id);
CREATE INDEX nas_tree_gone ON nas_tree (gone_at) WHERE gone_at IS NOT NULL;

CREATE TABLE nas_tree_shares (
  share        TEXT    PRIMARY KEY,           -- بحروف صغيرة
  completed_at INTEGER                        -- آخر قراءة كاملة لها؛ الأقدم يُقرأ أولاً (ق-14.10)
) STRICT, WITHOUT ROWID;

CREATE TABLE nas_tree_runs (
  id           INTEGER PRIMARY KEY,
  source       TEXT    NOT NULL CHECK (source IN ('nightly', 'admin', 'folder')),
  folder_key   TEXT,                          -- لقراءة مجلد واحد وما تحته
  status       TEXT    NOT NULL CHECK (status IN ('running', 'ok', 'partial', 'failed', 'interrupted')),
  started_at   INTEGER NOT NULL,
  finished_at  INTEGER,
  folders_read INTEGER NOT NULL DEFAULT 0,
  unreadable   INTEGER NOT NULL DEFAULT 0,
  shares_done  TEXT    CHECK (shares_done IS NULL OR json_valid(shares_done)),
  message      TEXT,
  CHECK ((source = 'folder') = (folder_key IS NOT NULL))
) STRICT;
```

# 021_browse_folders — التصفح بالمجلدات للمشتركين (القرار ق-15، T139 · FR-1619)

*(خطة المالك 2026-12-12: اعتمد ق-15.1 إلى ق-15.3 في 01:12 مع: على الجوال المربعات الكثيرة شريط أفقي أو «عرض الكل»، ولا اسم مشاركة عقدةً (د2). واعتمد تفصيل T139 وق-15.4 إلى ق-15.13 في 04:56، واختار في ق-15.10 إخفاء مربعات السنوات وحده، وأضاف: وقت بناء المجلدات في ETag، ورسالة واضحة مع «مسح الفلاتر» حين لا يطابق شيء في المجلد، وتخزين المربعات في الذاكرة إن تجاوز حسابها نحو 50 ملّي ثانية.)* لا جدول جديد: عمودان في `sections`. المجلدات هي `catalog_folders` (قسم `020_folders`). الكود في `backend/src/catalog/browse.ts`، والمسارات في العقد §3.4.

```sql
ALTER TABLE sections ADD COLUMN browse_folders INTEGER NOT NULL DEFAULT 0 CHECK (browse_folders IN (0, 1));
ALTER TABLE sections ADD COLUMN show_years INTEGER NOT NULL DEFAULT 1 CHECK (show_years IN (0, 1));
```

| القرار | المضمون |
|---|---|
| ق-15.1 | *(اعتمده المالك 2026-12-12)* **النمط المختلط:** مربعات المجلدات أعلى صفحة القسم، ثم شبكة الأعمال بالفلاتر الحالية (الترتيب، التصنيف، السنة) في كل مستوى، ومسار التنقل. |
| ق-15.2 | *(اعتمده المالك 2026-12-12)* **يُفعَّل قسماً قسماً** من «الأقسام والترتيب» (`browse_folders`)، والافتراضي موقوف: القسم الموقوف كما هو اليوم تماماً. |
| ق-15.3 | *(اعتمده المالك 2026-12-12)* **مستوى السنوات ظاهر، ويُطوى لكل قسم** (`show_years`). |
| ق-15.4 | *(اعتمده المالك 2026-12-12)* **الشبكة في كل مستوى = كل الأعمال تحت المجلد** (هو وما تحته: `lo` بين `lo` و`hi` المجلد في القسم نفسه)، بالترتيب والتصنيف والسنة نفسها. أعلى القسم = القسم كما هو اليوم مع صف المربعات. لا عمل يختفي خلف مربع. |
| ق-15.5 | *(اعتمده المالك 2026-12-12)* **الجذر:** جذر القسم الوحيد هو القسم نفسه، لا مربع له ولا خطوة؛ مجلداته مربعات الصفحة الأولى. الجذور المتعددة مربعات المستوى الأول. **مجلد بعمق المشاركة (`sa7-05`) لا يُعرض أبداً** (د2): يُتجاوز ويُعرض ما تحته في مكانه. |
| ق-15.6 | *(اعتمده المالك 2026-12-12)* **المجلد العابر** (`pass_through`: تحته مجلد واحد ولا عمل فيه) لا يُرى: المربع باسم المجلد الأعلى، ويفتح أول مجلد تحته فيه أكثر من مجلد أو فيه أعمال؛ ومسار التنقل يعرض الاسم الأعلى وحده. |
| ق-15.7 | *(اعتمده المالك 2026-12-12)* **المربع:** الاسم المنظف (`display_name`)، وعدد الأعمال الظاهرة تحته، وبوستر أحدث عمل ظاهر فيه (بوقت الإضافة). المجلد الذي لا عمل ظاهراً تحته لا يُعرض. **الترتيب:** المجلدات التي اسمها سنة أو سنوات (`2024`، `2021-2022`) أولاً من الأحدث، ثم الباقي بالاسم (ترتيب `lo`). |
| ق-15.8 | *(اعتمده المالك 2026-12-12)* **الجوال:** المربعات صف أفقي يُمرَّر دائماً فوق الفلاتر. **الشاشات العريضة:** صفّان على الأكثر ثم «عرض الكل (العدد)». |
| ق-15.9 | *(اعتمده المالك 2026-12-12 مع ملاحظته)* **العنوان:** `/section/<id>?f=<رقم المجلد>` مع `sort` و`genre` و`year`/`decade`. دخول مجلد يحفظ الترتيب والفلاتر. مجلد لم يعد في القسم، أو قسم موقوف التصفح ← أول القسم بلا خطأ (يُستبدل العنوان). الروابط القديمة كما هي. **ولا نتيجة في المجلد مع فلتر:** «لا أعمال في هذا المجلد بهذا الاختيار» مع زر «مسح الفلاتر» (يبقى المجلد والترتيب). |
| ق-15.10 | *(اعتمده المالك 2026-12-12، واختار الإخفاء وحده)* **إعدادان لكل قسم** في «الأقسام والترتيب»: «التصفح بالمجلدات» (موقوف) و«إظهار مستوى السنوات» (ظاهر). **طيّ السنوات يخفي مربعات السنوات فقط:** أعمالها في الشبكة وفلتر السنة يقوم مقامها؛ المجلدات التي داخل السنوات لا تُرفع ولا تُدمج. |
| ق-15.11 | *(اعتمده المالك 2026-12-12)* **معاينة في اللوحة قبل التفعيل:** مربعات المستوى الأول بأسمائها وأعدادها كما سيراها المشترك (والسنوات معلَّمة إن كانت مطوية). |
| ق-15.12 | *(اعتمده المالك 2026-12-12)* **«تشغيل الكل» في الصوتيات** يأخذ المجلد المفتوح. البحث والرئيسية وصفحة العمل لا تتغير. |
| ق-15.13 | *(اعتمده المالك 2026-12-12)* **لاحقاً لا الآن:** إخفاء مربع أو تسميته من اللوحة، وسطر «في: القسم ‹ المجلد» في صفحة العمل؛ يُقرَّر بعد تجربة أقسام حقيقية. |
| ق-15.14 | *(تنفيذ ملاحظتي المالك 2026-12-12)* **ETag** يشمل مجلدات الفهرس (أحدث `built_at` وعددها)، فتتجدد المربعات على الجوالات بعد مزامنة غيّرت المجلدات وحدها. **والمربعات في الذاكرة** لكل قسم: تُحسب مرة لكل نسخة من الفهرس (المزامنة، الإخفاء، تعديل الأقسام، انتهاء إخفاء مؤقت، الساعة)، فلا تتكرر لكل جوال. |

# 022_match_source — موثوقية مباريات المصدر (القرار ق-16، T140 · FR-1620)

*(اعتمد المالك البنود الخمسة وملاحظتيه 2026-12-15، 15:25، وأكّد التنفيذ بعد ناتج السيرفر 16:04: في 15:30 أعطى المصدر مباريات 14 ديسمبر الخمس منتهية بنتائجها، وفي 15:38 و15:40 أعادها `TIMED` بلا نتيجة وبـ`lastUpdated` قديم.)* ق-16.1 إلى ق-16.7 في قسم `004_matches`. **اعتمد المالك ق-16.8 إلى ق-16.14 بعد النشر، 2026-12-15، 17:06.**

```sql
-- المصدر: lastUpdated للنسخة المحفوظة (UTC)؛ نسخة أقدم منها لا تُكتب فوقها (ق-16.8)
ALTER TABLE matches ADD COLUMN source_updated_at INTEGER;
-- منذ متى لم يعد المصدر يعطيها، والرد فيه غيرها (ق-16.6)
ALTER TABLE matches ADD COLUMN missing_since INTEGER;
-- نتيجة المالك: مقفلة عن الجلب (ق-16.4)
ALTER TABLE matches ADD COLUMN result_by_admin INTEGER NOT NULL DEFAULT 0 CHECK (result_by_admin IN (0, 1));
-- والمقفلة: آخر ما قاله المصدر عنها
ALTER TABLE matches ADD COLUMN source_status TEXT CHECK (source_status IN ('scheduled', 'live', 'finished', 'postponed', 'cancelled'));
ALTER TABLE matches ADD COLUMN source_home INTEGER;
ALTER TABLE matches ADD COLUMN source_away INTEGER;
-- 0: قال المصدر شيئاً جديداً بعد نتيجة المالك ولم يطّلع عليه
ALTER TABLE matches ADD COLUMN source_seen INTEGER NOT NULL DEFAULT 1 CHECK (source_seen IN (0, 1));
-- آخر جلب ناجح: ما كُتب، وما أُبقيت نسختنا الأحدث منه، وما لم يُفهم (ق-16.5)
ALTER TABLE provider_state ADD COLUMN last_saved INTEGER;
ALTER TABLE provider_state ADD COLUMN last_kept INTEGER;
ALTER TABLE provider_state ADD COLUMN last_skipped INTEGER;
-- أسباب ما لم يُفهم: مصفوفة نصوص (ق-16.7)
ALTER TABLE provider_state ADD COLUMN last_notes TEXT CHECK (last_notes IS NULL OR json_valid(last_notes));
```

| القرار | التفصيل |
|---|---|
| ق-16.8 | **النسخة الأقدم لا تُكتب:** `lastUpdated` أقدم من المحفوظ ← تُترك النسخة كلها (الحالة والنتيجة والموعد). بلا `lastUpdated` في أحد الطرفين، أو متساويين، يحكم الترتيب: لم تبدأ ← جارية ← منتهية، ولا رجوع فيه. **المساوي ليس أقدم:** يُكتب ولا يُحسب في «نسخ قديمة لم نأخذها»، إلا إن رجعت فيه الحالة إلى الوراء. |
| ق-16.9 | **متى يُقبل الرجوع:** إلى «لم تبدأ» إن تغيّر موعدها إلى وقت لم يأتِ بعد. ومن «منتهية» إلى «جارية» إن كانت النسخة أحدث بـ`lastUpdated` (تصحيح من المصدر). والمؤجلة والملغاة تُقبل ما لم تكن النسخة أقدم. ونسخة بالحالة نفسها بلا نتيجة لا تمحو نتيجة عندنا. |
| ق-16.10 | **«بانتظار النتيجة» (`awaiting`) تُحسب عند العرض ولا تُخزَّن:** مباراة من المصدر «لم تبدأ» أو «جارية» بعد 3 ساعات من موعدها، ومباراة يدوية جعلها المالك «جارية» بنفسه. بلا نتيجة على الكارت (قد تكون نتيجة شوط). اليدوية «لم تبدأ» كما كانت (x6). |
| ق-16.11 | **نتيجة المالك** تُكتب للمباراة المنتظرة وحدها (أو المقفلة لتعديلها). تصير «انتهت»، ويبقى ما يقوله المصدر بجانبها في `source_*`. إن قال بعدها نتيجة مختلفة، أو «مؤجلة» أو «ملغاة»، فتنبيه حتى يختار: «أبقِ نتيجتي» أو «خذ ما يقوله المصدر». وله إلغاء نتيجته في أي وقت. |
| ق-16.12 | **الحذف:** مباراة لم تبدأ وموعدها لم يأتِ، من البطولات والأيام المطلوبة، غابت عن كل رد فيه مباريات ساعةً كاملة. لا يُحذف شيء برد فارغ، ولا مباراة وصلت ولم تُفهم، ولا ما جاء موعده، ولا نتيجة المالك. إن وصل ما لا رقم له فلا غياب يُحسب في ذلك الرد. المحذوفة يُكتب اسمها في السجل. |
| ق-16.13 | **السجل:** كل حالة غير مفهومة سطر برقم المباراة وبطولتها وفريقيها وموعدها ونص الحالة، مرة واحدة ما دامت نفسها، وتظهر في صفحة المباريات. ومباريات أُبقيت نسختنا منها سطر واحد حتى تتغير قائمتها. |
| ق-16.14 | **التنبيه:** «مباريات تحتاجك» في رأس اللوحة و«ما ينتظرك»: المنتظرة، والمختلفة عن نتيجة المالك، من البطولات المفعّلة وغير المخفية. وفي صفحة المباريات قائمتها بأيامها. |

# 023_raffles — «القرعة»: طريقة التوزيع الرابعة للكروت المجانية (القرار ق-11، T141.1 · FR-1621)

*(طلبها المالك 2026-12-16، 11:30، واعتمد التصور كاملاً في 12:27 مع اختياراته الأربعة: خصم السقف اليومي عند الفتح، وإجبارية الاسم من 2 إلى 40 حرفاً، وتخطّي اليوم مع التنبيه عند نقص المخزون في اليومية، والترقيم ق-11.112 فما بعد / T141 / FR-1621؛ وإخفاء عدد المسجّلين عن المشترك. وأضاف ملاحظتين للتنفيذ: فحص سلامة الروابط (`foreign_key_check`) قبل إغلاق معاملة الترحيل مع اختبار الترقية على قاعدة فيها فائزون سابقون وحجوزات قائمة، وتحرير الحصة غير المصروفة من السقف اليومي عند الإلغاء أو الفائض. الخطة في `raffle-plan.md`.)* الكود في `backend/src/cards/raffle.ts`، والقرارات ق-11.112 إلى ق-11.124 في جدول ق-11 (قسم `013_free_cards`)، والعقد §3.12 و§6.11. **اعتمد المالك T141.1 (`af0cc8e`) مع ق-11.112 إلى ق-11.124 يوم 2026-12-16، 13:23**، ومعها ما اختاره Claude في التفصيل (المذكور في كل قرار بعبارة «اختيار Claude»)، وبالأخص عرض كروت الفائز في بطاقة القرعة بقاعدة ق-11.12. **واعتمد T141.2 (`6315046`) مع ق-11.125 إلى ق-11.130 كلها يوم 2026-12-16، 15:31**، ومنها إبقاء شريحة «قرعة يومية لم تُفتح: N» («مفيدة جداً للمتابعة اليومية»). قرارات واجهة المشترك والهوتسبوت والتحقق (T141.3) ق-11.131 إلى ق-11.137 في الجدول نفسه.

**ثلاثة جداول جديدة** (`raffles`، `raffle_rounds`، `raffle_entries`)، **وثلاثة تُبنى من جديد** (`card_batches`، `cards`، `card_wins`): قيودها (`CHECK`) كانت تحصر الطرق في ثلاث وتربط الكرت المحجوز بجولة توقع، وSQLite لا يعدّل القيد في مكانه. كل صف يُنسخ كما هو برقمه، ويُضاف لكل جدول العمود `raffle_round_id`، ولـ`card_wins` الطريقة `raffle`. الروابط إلى هذه الجداول من غيرها (`predictions.win_id`) تبقى بأسمائها، وفحصها مؤجّل إلى نهاية المعاملة (`PRAGMA defer_foreign_keys`، ويعود وحده عند الإغلاق). **`migrate.ts` يشغّل `PRAGMA foreign_key_check` داخل معاملة كل ترحيل قبل إغلاقها** (ملاحظة المالك 1): ترحيل يترك صفاً يشير إلى ما ليس موجوداً يُلغى كله كالترحيل الفاشل، ورسالته تسمّي الجدول والصف. لا شيء يُفتح بهذا الترحيل، و`cards.raffle.enabled` موقوف حتى يشغّله المالك.

```sql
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
```

حالات الكرت بعد هذا الترحيل: ما كان في `013` كما هو، ومعه **محجوزاً لقرعة من فئته** (`pool_id` و`raffle_round_id`، `reserved`)، و**خاصاً بقرعة لم يُصرف** (`raffle_round_id` بلا `pool_id`، `available`)، و**مصروفاً** (`won`، ويبقى `raffle_round_id` عليه). الكرت لا يكون لمباراة ولقرعة معاً.

حالة الجولة تُحسب عند العرض من `status` والوقت ولا تُخزَّن: `soon` (لم يبدأ تسجيلها)، `open`، `waiting` (أُغلق التسجيل وتنتظر السحب)، ثم `drawn` أو `cancelled`.


# 024_raffle_excluded — القرعة: من استُثني من السحب بصمت (القرار ق-11، T141.7 · FR-1621)

*(طلبه المالك 2026-12-20، 15:30: منع التكرار في القرعة يدفع بعض المشتركين للتحايل بمتصفح آخر أو نافذة خفية؛ واعتمد الخطة 15:35 بقراراته الأربعة: المطابقة بـ`cards.repeat_by`، والترحيل 024، والافتراضي 3 أيام، ونص «لم تفز هذه المرة» للجميع.)* **T141.7** يحوّل منع التكرار في القرعة وحدها إلى استثناء صامت عند السحب بمدة خاصة بها. الكود في `backend/src/cards/raffle.ts` (`excludedOf`، `standing`، `readRaffleRepeatDays`) و`backend/src/matches/time.ts` (`yemenDayNumber`، `yemenDayStart`)، والواجهة في `frontend/src/components/RaffleCard.tsx` و`frontend/src/admin/CardRaffles.tsx`. الترحيل عمود واحد، بلا إعادة بناء جداول:

```sql
ALTER TABLE raffle_entries ADD COLUMN excluded INTEGER NOT NULL DEFAULT 0 CHECK (excluded IN (0, 1));   -- 1: استُثني من سحب جولته بقاعدة تكرار القرعة
```

`excluded` يُكتب 1 عند السحب لمن استُثني، ولا يُكتب قبله ولا يتغير بعده. تسجيلات ما قبل الترحيل كلها 0: من منعتهم القاعدة العامة في جولات سابقة لا يُعرفون بالاسم (في اللوحة يظهرون في «لم يُحسب»).

| القرار | التفصيل |
|---|---|
| ق-11.148 | **T141.7 (ينتظر اعتماد المالك) — مدة خاصة بالقرعة: `cards.raffle.repeat_days`** (0 إلى 365 يوماً؛ **الافتراضي 3**، قرار المالك، فيعمل من لحظة النشر)، «مدة الاستثناء الصامت لفائز القرعة (بالأيام)» في بطاقة القرعة بـ«طرق التوزيع» بجانب مدة عرض الأسماء، وزرها «احفظ الأيام». **يحل محل الجزء الخاص بالقرعة من ق-11.118:** القرعة لا تقرأ بعد الآن `cards.repeat_block` ولا `cards.repeat_days`؛ يعملان لساعة الحظ وهدية المشاهدة كما كانا. `0`: لا يُستثنى أحد، وقد يفوز الشخص نفسه يوماً بعد يوم. |
| ق-11.149 | **التسجيل للجميع، ولا يُقال للمشترك شيء:** حُذف منع التسجيل (`blockedOf`، وسبب الرفض `repeat`) وحقل `blocked` من رد `GET /api/cards/raffle`، ورسالة «ربحت كرتاً مجانياً… فلا يُفتح لك التسجيل» من البطاقة. من فاز أمس يرى «سجّل في القرعة» ويسجّل ويقرأ «✓ أنت مسجّل في القرعة باسم…» كغيره. الحقول المرسلة للجوال هي هي للجميع قبل السحب وبعده (اختبار يقارن رد المستثنى برد من سجّل ولم يفز). **نص النتيجة لمن سجّل ولم يفز صار للجميع «لم تفز هذه المرة. بالتوفيق في القرعة القادمة.»** *(قرار المالك 15:35)* بدل «لم يحالفك الحظ»: صحيح لمن خسر السحب ولمن لم يدخله. الواجهة تتجاهل `blocked` إن أتى من خلفية أقدم أثناء تبديل النسخة. |
| ق-11.150 | **النطاق** *(سؤال المالك في النقطة 6، ورأيه ورأي Claude واحد)*: **لا يُحسب إلا الفوز في قرعة سابقة.** كرت ساعة الحظ أو هدية المشاهدة أو التوقع لا يُخرج أحداً من السحب. السبب: المدة خاصة بالقرعة فتُقارن جولة بجولة (وهذا ما يجعل الحدّ دقيقاً، ق-11.151)، ولا تداخل بين الطرق. **والشخص** بقاعدة `cards.repeat_by` *(قرار المالك 1)*: «الجهاز فقط» يطابق معرّف الجهاز (وتسجيل بلا معرّف يُعرف بعنوانه)، و«الجهاز أو العنوان» أيهما طابق. *(حدّ معروف، قيل للمالك:)* مع «الجهاز فقط» فائز يسجّل من متصفح آخر يُعدّ شخصاً جديداً. **وفي الاتجاه الآخر لا تغيير:** فائز القرعة ما زال يُمنع من ساعة الحظ وهدية المشاهدة مدة القاعدة العامة (`COUNTED` في `claim.ts`). |
| ق-11.151 | **الحدّ بأيام تقويم اليمن، لا بالثواني** *(النقطة 4)*: يُستثنى من له كرت من جولة **يوم إغلاقها** (`raffle_rounds.close_at` بتقويم اليمن) يساوي يوم إغلاق الجولة المسحوبة أو يسبقه بـN يوماً أو أقل؛ أي: الفائز خارج سحب القرعات التي تُغلق يوم فوزه وفي الأيام الـN التالية، ويعود من اليوم الذي بعدها. بمدة 1: فائز الإثنين خارج سحب الثلاثاء وداخل سحب الأربعاء؛ بمدة 3: فائز 16 خارج حتى 19 وداخل من 20. **لا أثر لثانية السحب:** سحب الأمس تأخر 19 ثانية وسحب اليوم على الثانية، أو العكس، والنتيجة واحدة (اختبار). **ولا لسحب المالك المتأخر أو المبكر:** المعتبر يوم إغلاق الجولة لا يوم كتابة الكرت؛ جولة أُغلقت 16 وسُحبت صباح 17 تُحسب ليوم 16، وجولة تُغلق 22 وسُحبت مبكراً يوم 19 يخرج فائزها من يوم سحبها حتى N يوماً بعد 22. منتصف الليل لتقويم اليمن: جولة تُغلق 00:30 هي ليومها الجديد. |
| ق-11.152 | **عند السحب** (تلقائياً أو بـ«اسحب الآن»): المستثنون يُخرجون من المرشحين قبل القرعة، ثم فرصة واحدة للشخص (ق-11.138). **المستثنى لا يفوز أبداً ولو كان المؤهلون أقل من الجوائز:** يفوز المؤهلون كلهم ويرجع الباقي إلى الفئة (أو ينتظر المالك إن كانت كروتاً خاصة)، وإن استُثني الجميع فلا فائز. يُكتب `raffle_entries.excluded = 1` لكل مستثنى (**الترحيل 024**، قرار المالك 2)، فيبقى سجل من استُثني ولو غيّر المالك المدة بعد السحب. `DrawResult.excluded` عددهم. |
| ق-11.153 | **الوضوح للمالك وحده** *(النقطة 5)*: في تبويب «القرعة» سطر يقول المدة السارية («…لا يدخل سحب القرعات التي تُغلق يوم فوزه أو في الأيام الـ3 التالية»، أو أنها موقوفة). في بطاقة كل جولة: «المسجّلون»، و«المؤهلون للسحب» (بعد السحب «دخلوا السحب»)، و«مستثنون بالتكرار»؛ **قبل السحب كما تقف الجولة الآن** (يتبعان تغيير المدة فوراً) **وبعده كما كانا عنده**؛ وما بقي («لم يُحسب») تسجيل ثانٍ من العنوان نفسه أو قاعدة ما قبل T141.7. تأكيد «اسحب الآن»: «تأكيد السحب بين 37 مؤهلاً · المستثنون بالتكرار: 3». في «المسجّلون وأسماؤهم» وسم «مستثنى بالتكرار» بجانب الاسم. السجل يكتب العدد (`excluded`) بلا اسم ولا كرت. `cards.mjs` يتحقق من 024 ومن أن المستثنى لا يُكتب إلا عند سحب ولم يفز، ومن أن رد المشترك لا يحمل `excluded` ولا `blocked`. |
| ق-11.154 | **T141.8 (ينتظر اعتماد المالك؛ بلاغاه 2026-12-24، 17:30: «زبون ثانٍ يطلع له أنت مسجّل باسم الزبون الأول»، و2026-12-25، 04:38: «نفس الكرت وصل لثلاثة فائزين») — رقم الكرت للجهاز الذي ربحه وحده، في كل الطرق** (يعدّل ق-11.12). كان الكرت يُعرض أيضاً «لمتصفح لم يُرَ من قبل» على عنوان الفائز (لمن مسح بيانات متصفحه)، والمقياس «لا كروت لهذا المعرّف»، أي كل جهاز جديد. والعنوان في الهوتسبوت ليس لصاحبه: ينتقل من مشترك إلى التالي، وراوتر واحد يشاركه عدة جوالات؛ فكل من ظهر على عنوان الفائز قرأ رقم كرته. الآن `shownAgain` في `cards/claim.ts` يعطي الرقم حين يطابق معرّف الجهاز معرّف الفوز فقط؛ وغيره على العنوان يُقال له إن كرتاً صُرف لهذا الخط بلا رقمه (`code: null`، والواجهة تعرف ذلك من قبل). يسري على ساعة الحظ وهدية المشاهدة (رد «ممنوع، هذا كرتك»)، والتوقع، والقرعة. **ما يُفقد:** فائز مسح بيانات متصفحه، أو فاز من نافذة خفية ثم أغلقها، لا يستعيد كرته من البوابة؛ يعطيه إياه المالك من «الفائزون» أو «أين هذا الكرت» بعد التأكد. *(حدّ)* فوز متصفح لا يحفظ معرّفاً يبقى لعنوانه بين المتصفحات التي بلا معرّف. بلا ترحيل. |
| ق-11.155 | **التسجيل في القرعة للجهاز وحده** (يحل محل ق-11.138): `mine` في `cards/raffle.ts` يجد تسجيل المعرّف الذي يحفظه المتصفح، لا تسجيل عنوانه. المشترك الثاني على عنوان الأول يرى «سجّل في القرعة» ويسجّل باسمه، ولا يرى اسم الأول ولا يعدّله، ولا يُقال له بعد السحب إنه فاز حين يفوز غيره على العنوان. متصفح بلا معرّف يُعرف بعنوانه بين التسجيلات التي بلا معرّف، ولا يأخذ جهاز بمعرّف ذلك التسجيل. **سقف:** 30 تسجيلاً للعنوان في الجولة (`ADDRESS_ENTRIES_MAX`)، وبعدها `429` برسالة «تسجيلات كثيرة من هذه الشبكة في هذه القرعة.». |
| ق-11.156 | **فرصة واحدة للعنوان عند السحب** (ما يمنع التحايل الذي عالجه ق-11.138، بطريق لا يخلط الناس): `standing` يجمع التسجيلات غير المستثناة بعناوينها، ولكل عنوان فرصة واحدة مهما تعددت تسجيلاته، يمثّله واحد منها **تختاره القرعة** (لا الأقدم)، ثم تُرتَّب الفرص بالقرعة. من يسجّل خمس مرات بنافذة خفية فرصته كفرصة من سجّل مرة (اختبار على 400 سحب). ومشتركان حقيقيان على عنوان واحد في جولة واحدة يتقاسمان فرصته، ولا يفوز العنوان إلا بجائزة واحدة. الكروت لجهاز التسجيل الفائز وحده. `eligible` عدد العناوين. *(حدّ معروف، قيل للمالك:)* العلاج الكامل ربط البوابة بالميكروتك (ق-03) لمعرفة الجهاز بالـMAC. |
| ق-11.157 | **للمالك وحده:** في «المسجّلون وأسماؤهم» وسم «عنوان مشترك» بجانب كل تسجيل من عنوانه تسجيل آخر في الجولة (`EntryAdmin.shared`)، وسطر «لم يُحسب» صار «للعنوان الواحد فرصة واحدة مهما تعددت تسجيلاته، أو قاعدة منع التكرار السابقة». لا شيء من هذا يصل المشترك: من لم يمثّل عنوانه يقرأ «لم تفز هذه المرة» كغيره. **لم يتغير:** الاستثناء الصامت (ق-11.148) بقاعدة `cards.repeat_by` كما اختار المالك؛ ومع «الجهاز أو العنوان» قد يُستثنى مشترك ورث عنوان فائز. وتوقّع المباراة ما زال يعرف صاحب التوقع بـ`cards.repeat_by` (مع «الجهاز أو العنوان» يرى جهاز آخر على العنوان توقع غيره، بلا رقم كرت بعد ق-11.154): لم يُمس، ويُعرض على المالك. |

# «تصحيح المطابقة»: هوية العمل على TMDB من اللوحة (القرار ق-07)

*(طلبه المالك 2026-12-06: «تحت الأرض» التركي أخذ بيانات «أصحاب الأرض» العربي، و«الطبيب» التركي 2026 أخذ بيانات «الطبيب المعجزة».)* لا جدول جديد ولا ترحيل: هوية العمل تبقى في Jellyfin، والبوابة تأخذ نتيجتها بالمزامنة كما تأخذ كل شيء. **اعتمد المالك القرارات ق-07.1 إلى ق-07.10 يوم 2026-12-07** بعد تجربته على السيرفر.

| القرار | النص |
|---|---|
| ق-07.1 | **من يطابق: Jellyfin، لا البوابة.** البوابة لا تكلّم TMDB وليس عندها مفتاحه. عند الفحص يبحث مزوّد TMDB في Jellyfin **باسم مجلد العمل**، ولا يمرّر سنة إلا إن كانت في اسم المجلد نفسه («الاسم (2026)»)، ثم **يأخذ أول نتيجة** (`TmdbSeriesProvider.GetMetadata`، قُرئ في مصدر 10.11.11). لا ينظر إلى مجلد السنة الأب، ولا إلى لغة العمل الأصلية، وليس في إعداداته ما يغيّر ذلك. فعملان متشابها الاسم لا يفرّق بينهما شيء. البوابة لا تستطيع تغيير ذلك البحث؛ تستطيع تصحيح نتيجته (ق-07.2) وترتيب المرشحين بالسنة (ق-07.3). |
| ق-07.2 | **«تصحيح المطابقة» في لوحة «صحّح العمل»** (صفحة «البلاغات»، ومنها «صحّح عملاً آخر» بالبحث): للفيلم والمسلسل فقط (المقاطع والصوتيات لا تأخذ شيئاً من الإنترنت). تعرض ما عليه العمل الآن في Jellyfin: رقم TMDB، والاسم والاسم الأصلي اللذان جلبهما، واسم المجلد الذي بحث به، ومجلد السنة الذي يقع فيه. |
| ق-07.3 | **البحث عبر Jellyfin** (`POST /Items/RemoteSearch/Series|Movie` بمزوّد `TheMovieDb` وحده). بلا إدخال: **باسم المجلد** (لا بالاسم المجلوب خطأً) و**بسنة مجلد السنة الأب** (أقرب مجلد فوق مجلد العمل اسمه سنة أو سنوات مثل `2021-2022`، ثلاثة مستويات على الأكثر). وللمدير أن يكتب اسماً آخر (الاسم التركي مثلاً) أو سنة أخرى. **الترتيب:** ما كان من سنة المجلد أولاً، ثم ما جاوره بسنة، ثم الباقي، وترتيب TMDB محفوظ داخل كل مجموعة. *(Jellyfin لا يمرّر السنة إلى TMDB في بحث المسلسلات أصلاً، فالترتيب عندنا هو الذي يُعمل السنة. للأفلام يمرّرها.)* عشرون مرشحاً على الأكثر، لكل منهم اسمه وسنته ونبذته وصورته (من `image.tmdb.org` فقط)، والمطابَق الآن معلَّم. |
| ق-07.4 | **اللغة الأصلية لا تصل إلينا.** ردّ Jellyfin على البحث ليس فيه `original_language`، فلا ترتيب ولا تصفية بها من هذا الطريق. تحقيقها يحتاج أن تكلّم البوابة TMDB مباشرة بمفتاح للمالك (في `.env`)، وأن يصل السيرفر إلى `api.themoviedb.org`. **لم يُبنَ؛ معروض على المالك.** والمدير يميّز المرشح اليوم بالصورة والسنة والنبذة. |
| ق-07.5 | **برقم TMDB مباشرة:** يُسأل Jellyfin عن ذلك الرقم وحده، فيُعرض ما وُجد قبل التطبيق. أرقام المسلسلات (`tv`) والأفلام (`movie`) على TMDB مستقلة: رقم لا يوجد من نوع العمل **يُرفض قبل أن يُرسَل شيء** («لا مسلسل على TMDB بالرقم …»)، لأن هوية لا تقود إلى شيء تترك العمل بلا نص ولا صورة. |
| ق-07.6 | **التطبيق:** طلب واحد `POST /Items/RemoteSearch/Apply/{itemId}?replaceAllImages=true` بمفتاح الإدارة. Jellyfin يستبدل معرّفات العمل كلها بالهوية الجديدة ثم **يجلب العمل من جديد**: بياناته وصوره، وللمسلسل مواسمه وحلقاته (قُرئ في المصدر: `ReplaceAllMetadata` و`ReplaceAllImages` و`RemoveOldMetadata`)، ولا يردّ حتى ينتهي. ننتظره حتى 15 دقيقة. **لا يُعاد إرساله أبداً**؛ إن لم يردّ في المهلة ننظر: هل يحمل العمل الهوية الجديدة؟ ثم نقرأ العمل ونتحقق أن `ProviderIds.Tmdb` هو المطلوب، وإلا فالنتيجة «فشل» ولا يُخمَّن. تصحيح واحد في وقت واحد. |
| ق-07.7 | **ثم المزامنة السريعة القائمة** (`incremental`، لا الكاملة): تأخذ ما حفظه Jellyfin منذ آخر مزامنة، وهو الآن هذا العمل وحلقاته. إن كانت مزامنة جارية ننتظرها (حتى دقيقتين) ثم نشغّل. النتيجة تقول ما كان وما صار: «تم» حين صارت سنة العمل وصورته في البوابة كما في Jellyfin، و«جزئي» حين صحّت الهوية في Jellyfin والبوابة لم تأخذها بعد (تأخذها المزامنة السريعة التالية)، و«فشل» حين لم تتغير الهوية. |
| ق-07.8 | **اسم المسلسل في البوابة لا يتغير:** هو اسم مجلده (T058c، القاعدة 7)، **وأسماء حلقاته كذلك:** هي أرقام ملفاتها («الحلقة 5»). الذي يتغير في البوابة: الصورة والخلفية والنبذة والسنة والتقييم والتصنيفات، ونبذات الحلقات. واسم الفيلم يتبع قواعده القائمة. |
| ق-07.9 | **النتيجة في الذاكرة لا في القاعدة** (آخر خمسين عملاً)، وتذهب بإعادة تشغيل الخلفية؛ وكل تصحيح يُكتب في سجل المزامنة باسم المدير: من أي رقم إلى أي رقم. الهوية نفسها في Jellyfin وتبقى: الفحص العادي لا يبدّل هوية عمل يحملها. |
| ق-07.10 | **لا شيء يُكتب على الـ NAS.** وللمالك طريق ثانٍ لما يُضاف **جديداً**: تسمية المجلد «الاسم [tmdbid-12345]» قبل أول فحص تجعل Jellyfin يأخذ ذلك الرقم بلا بحث (`SeriesResolver.SetProviderIdFromPath`، قُرئ في المصدر)، والبوابة تحذف الوسم من الاسم المعروض (`folderTitle`). **لا يصلح لعمل قائم:** تغيير اسم مجلده يجعله عملاً جديداً في Jellyfin والبوابة. |

---


## نافذة الهوتسبوت (القرار ق-12؛ T135 · FR-1617)

*(طلبها المالك 2026-12-09 للمناقشة، واعتمد تصميمها كاملاً في 16:59.)* لا جدول ولا ترحيل: ثلاثة إعدادات (`hotspot.promo.*` في «سجل الإعدادات») وملف عام تكتبه الخلفية خارج القاعدة. الكود في `backend/src/hotspot/` و`frontend/src/lib/captive.ts` و`components/CaptiveNotice.tsx` و`admin/Hotspot.tsx`، والمسار في العقد §3.13 و§6.12. **اعتمد المالك T135.1 (`fb4b145`) مع ق-12.1 إلى ق-12.9 يوم 2026-12-09، 17:32.**

| القرار | المضمون |
|---|---|
| ق-12.1 | **ملف ثابت يقدّمه Nginx** (`<root>\data\public\hotspot-promo.json` على `GET /api/public/hotspot-promo`): لا يصل أي طلب إلى Node ولا SQLite، فيرد في ملي ثوانٍ، ويبقى يعمل أثناء إعادة تشغيل الخلفية، وآلاف الدخولات بعد انقطاع الكهرباء لا تكلّف شيئاً. CORS `*` بلا كوكيز (البيانات عامة)، `Cache-Control: public, max-age=15`، `ETag`، GET وHEAD وحدهما (غيرهما `403`)، لا سطر في سجل Nginx، وأي مسار آخر تحت `/api/public/` ← `404`. **لا حد طلبات (`limit_req`) عليه:** قبل الدخول تمر الطلبات من خلال وكيل الهوتسبوت فتأتي كلها من عنوان الميكروتك، وحد لكل عنوان كان سيمنع الجميع معاً؛ والملف الثابت لا يحتاجه. الملف غير موجود ← رد فارغ بـ`"on": true` و`no-store`. |
| ق-12.2 | **متى يُكتب:** عند جاهزية الخلفية، وكل 30 ثانية (المباراة تُقفل عند الصافرة، و«اليوم» يصير تاريخاً)، **وفوراً بعد أي تغيير ناجح تحت `/api/admin/`** (طلب غير GET برد أقل من 400، في الدورة التالية، مرة واحدة لعدة تغييرات). يُكتب فقط إن تغيّر نصه (فلا يتغير `ETag` بلا سبب)، في ملف مؤقت ثم إعادة تسمية، وإن رفض ويندوز إعادة التسمية لأن Nginx يقرأ الملف يُكتب مباشرة. فشل البناء أو الكتابة يُكتب في سجل الخلفية مرة واحدة ويظهر في اللوحة، والملف القديم يبقى. |
| ق-12.3 | **ما فيه (الصيغة 1):** `v`، `ttl`، `on`، `note`، و`items`: مباراة لكل عنصر مفتوحة للتوقع لم تبدأ، الأقرب أولاً، 3 على الأكثر، وفقط إن كانت الكروت والتوقعات تعملان (`predictProblem`). للعنصر: `key` (تجزئة المباراة، لا رقم صف)، `kind` = `predict`، `where` الصفحات الثلاث، `title` «الهلال × النصر»، `sub` البطولة والموعد بتوقيت اليمن كما في بطاقة «توقّع واربح»، `body` نص المباراة وإلا النص العام للتوقعات، `until` و`countdownTo` الصافرة، `cap`، و`cta` «توقّع الآن» بالمسار `/?src=hs#predict` (مسار لا عنوان). **لا يرد أبداً:** عدد المتوقعين أو الكروت أو الفائزين، ولا الفئات، ولا طريقة التوزيع (ق-11.99)، ولا أسماء، ولا أرقام صفوف. كل نص خام. قبل البناء تُتابَع الجولات مباراتها (`refreshRounds`)، فالمؤجلة والملغاة لا تظهر. |
| ق-12.4 | **زر وناص:** `hotspot.promo.enabled` (يعمل افتراضياً): موقوفاً، **أو في وضع الصيانة**، `"on": false` بلا نص ولا عناصر، فلا تعرض صفحات الدخول شيئاً. `hotspot.promo.note` (0–200 حرف بأسطر؛ الافتراضي «أفلام ومسلسلات وقنوات مباشرة في انتظارك داخل «استراحة نت صح».»؛ فارغ: لا نص) يظهر في النافذة فوق رابط الاستراحة، مع التوقع أو بدونه. |
| ق-12.5 | **`hotspot.promo.cap_hours`** (0–72، **الافتراضي 0**: يُعرض التوقع في النافذة بعد كل دخول، كما طلب المالك): بعد عرض عنصر في نافذة `alogin.html` لا يُعاد فيها على الجوال نفسه قبل هذه الساعات، وتظهر النافذة برابط الاستراحة ونص المالك فقط؛ الشريطان في `login.html` و`status.html` لا يتأثران. يحفظ ذلك العارض في تخزين صفحة الهوتسبوت (T135.2). |
| ق-12.6 | **لا توقع داخل نافذة تسجيل الدخول للشبكة** (اعتمده المالك 16:59): الصفحة جاءت من الهوتسبوت (`?src=hs`، يُحفظ للتبويب في `sessionStorage['sa7.src']` ويُحذف من العنوان) **و**المتصفح ليس متصفحاً حقيقياً: آيفون أو آيباد أو ماك بلا `Safari/` في User-Agent وليس البوابة من الشاشة الرئيسية، أو أندرويد WebView (`; wv)`). حينها: بطاقة أعلى كل صفحة «افتح الاستراحة من Safari أو Chrome» (لماذا، وعنوان الاستراحة من اليسار، و«نسخ الرابط»)، و«توقّع الآن» أو «تعديل» يفتح الكلام نفسه في نافذة بدل التوقع، فلا يُرسل شيء. **عرض كرت فاز به الجوال لا يُمنع**، ولا ساعة الحظ ولا هدية المشاهدة: الكرت يظهر فوراً ويُنسخ، أما التوقع ففوزه يأتي بعد المباراة لمعرّف جهاز تنساه النافذة. بلا `?src=hs` لا يتغير شيء (متصفح تطبيق آخر فتح البوابة بطريق آخر). |
| ق-12.7 | **رابط الهوتسبوت ينزل إلى «توقّع واربح»:** البطاقة `id="predict"`، وتنزل الصفحة إليها مرة واحدة حين تظهر إن كان العنوان `#predict`. |
| ق-12.8 | **صفحة «نافذة الهوتسبوت» في اللوحة** (بعد «الكروت المجانية»): الزر، والنص العام، والساعات، و«ما تراه صفحات الدخول الآن» (النص، وكل مباراة بعنوانها وموعدها ونصها، أو «لا توقّع مفتوح الآن»)، ومسار الملف ووقت آخر تغيير له أو خطؤه؛ تُحدَّث كل 15 ثانية. |
| ق-12.9 | **التحقق على السيرفر:** `deploy/verify/hotspot.mjs` مع `verify-hotspot.ps1` (قراءة فقط، بلا جلسة إدارة): الإعدادات وما يقرر الرد، والملف وأن لا عنصر بعد صافرته، والرد عبر Nginx كما تسأله صفحة الهوتسبوت (الرؤوس، والنص نفسه، وحقول العقد، ولا شيء داخلي)، ورفض POST، وخلو سجل Nginx من المسار، وسطر Walled Garden مطبوعاً لـT135.3. |
| ق-12.10 | **T135.2 (`f4fa86a`؛ اعتمد المالك منطقها مع ق-12.11 إلى ق-12.15 يوم 2026-12-09، 18:21) — الملفات:** عارض واحد مشترك `sa7promo.js` في مجلد الهوتسبوت (مصدره المقروء `hotspot/src/sa7promo.js`، والمبني بحروف ASCII وحدها و`\uXXXX`)، تستدعيه الصفحات الثلاث بسطر واحد (`Sa7Promo.login()`، `.alogin()`، `.status()`). `alogin.html` جديدة كلها. `login.html` و`status.html` عند المالك وحده (فيهما رقم المحفظة وأرقام التواصل وعنوان خدمة استلام الكرت، والمستودع عام): `hotspot/patch.py` يحمل تغييراتهما ويرفض العمل على صفحة غير التي كُتب لها، ويبقي ترميزهما (UTF-8 بـBOM) ونهايات أسطرهما (CRLF). و`alogin.html` الجديدة UTF-8 بلا BOM، بـ`<meta charset="utf-8">` في أولها. المجلد الجاهز للرفع على كمبيوتر المالك: `C:\Sa7\hotspotSa7-T135`، والأصلي `hotspotScratch-Y` لا يُمس. |
| ق-12.11 | **`login.html`:** شريط أعلى الصفحة لأول عرض (`#sa7hs-strip`)؛ **الضغط عليه وحده** يضع رابط العرض في `dst` في النموذجين: `login` و`sendin` (هو الذي يُرسل فعلاً مع `http-chap`، ولم يكن فيه `dst`، فيُضاف)، ويضع المؤشر في خانة الكرت ويقول «أدخل كرتك الآن، وستنتقل بعد الدخول إلى التوقع». بلا ضغط يبقى الدخول كما كان (`sendin` بلا `dst`: الصفحة التي طلبها الجوال). |
| ق-12.12 | **`alogin.html`:** لا تحويل تلقائي، ولا `window.open` لنافذة الحالة (متصفحات الجوال تمنعها)؛ صفحة «تم تسجيل الدخول بنجاح» بروابط «استراحة نت صح» و«متابعة التصفح» (`$(link-redirect)`) و«حالة الحساب» (`$(link-status)`)، وفوقها النافذة: **تنتظر الرد حتى 1.5 ثانية ثم تظهر مرة واحدة** (لا نافذة تتبدل أمام المشترك): بالعروض ونص المالك، أو بنص المالك ورابط الاستراحة إن لم يكن عرض، أو برابط الاستراحة وحده إن لم يأتِ رد صالح؛ و`"on": false` لا نافذة. ✕ و«إغلاق / موافق» يغلقانها، والضغط خارجها لا (ق-11.97). «الدخول للاستراحة» إلى أول عرض، وإلا رئيسية الاستراحة (`/?src=hs`). |
| ق-12.13 | **عارض عام:** أي إصدار من 1 فصاعداً، وأي `kind`، يُعرض بالحقول نفسها؛ كلمات التوقع («توقّع واربح»، «يُقفل التوقع بعد») لـ`predict` وحده، وغيره بكلمات عامة («ينتهي بعد»)؛ الحقول المجهولة تُتجاهل، والعنصر بلا عنوان أو بعد `until` بساعة الجوال لا يُعرض. الرد يُحفظ في التبويب دقيقتين (`sessionStorage['sa7hs.promo']`)، و`cap` على الجوال (`localStorage['sa7hs.seen.<key>']`). |
| ق-12.14 | **`status.html`:** شريط غير منبثق رابطه إلى العرض في تبويب جديد، ورابط الاستراحة القديم فيها `http://192.168.76.66/?src=hs`. |
| ق-12.15 | **ثلاثة إصلاحات في `login.html` كانت على الراوتر قبل T135.2:** حذف `document.login.username.focus();` (لا حقل بهذا الاسم: خطأ في كل تحميل)، وحذف `jquery.3.min.js` (غير موجود: 404 في كل تحميل)، و«📋 نسخ الرقم» صار ينسخ بالطريقة القديمة (`navigator.clipboard` غير موجود في صفحة `http`). |
| ق-12.16 | **هوية واحدة للصفحات الثلاث (طلبه المالك 2026-12-09، 17:54، ثم جولة ثانية 18:21؛ تعديل بصري فقط؛ تنتظر اعتماده):** `sa7theme.css` في المجلد، يُحمَّل آخراً في كل صفحة، وكل قاعدة فيه تبدأ بصنف جسم الصفحة (`body.sa7-login`، `.sa7-alogin`، `.sa7-status`). **الفكرة:** صفحات شبكة كروت خدش، فالشيء الجريء الوحيد **خانة الكرت مرسومة كشريط الخدش الفضي**، تصير بيضاء («مخدوشة») حين يكتب المشترك فيها أو فيها كرت؛ والباقي ورق هادئ. **ثلاثة ألوان لها معنى:** الأردوازي `#18344c` للشبكة (أزرارها وكلامها، من زرقة حروف شعار Sa7net)، والكهرماني `#e9a412` للاستراحة وحدها (عروضها وبابها، لونها في البوابة)، والأحمر `#c9302a` لعلامة الصح في الشعار (علامة النجاح والأخطاء وتسجيل الخروج). الخلفية `#f2f4f6`؛ الزوايا 20 لبطاقة الكرت والنافذة و14 للبطاقات و12 للحقول والأزرار و6 للشارات؛ الحدود لكل بطاقة والظل لبطاقة الكرت والنافذة وحدهما؛ خطوط الجوال نفسه بأحجام 12/14/16/20/25 والأرقام بعرض ثابت؛ بلا متغيرات CSS ولا خطوط أو ملفات من خارج المجلد. **`login.html`:** بطاقة الكرت أول وأوضح شيء (خانة 62px بخط 25، وزر أردوازي 58px)، والشريط تذكرة هادئة بحافة كهرمانية **تحت بطاقة الكرت وخطئها**. **`alogin.html`:** النافذة بيضاء تدخل بحركة واحدة قصيرة (لا حركة لمن طلب تقليلها)؛ «الدخول للاستراحة» كهرماني بارز، و«إغلاق / موافق» أبيض بحد هادئ؛ والصفحة تحتها بعلامة صح حمراء. **`status.html`:** بطاقة واحدة للرصيد والوقت والشريط في أعلاها، ورابط الاستراحة بلونها، و«تسجيل الخروج» بحد أحمر خفيف؛ وتخطيط القالب الجدولي صار كتلاً. التغييرات في HTML: سطر `<link>` وصنف `body` ومكان `#sa7hs-strip` فقط. لا تمرير أفقي من 320 إلى 390 بكسل، والنصوص الطويلة تلتف. |
| ق-12.17 | **حذف إعلانات sa7tv.com القديمة من `login.html`** (اعتمده المالك 2026-12-09، 18:21): تنسيقاتها، وطبقتاها، وإطارها `http://sa7tv.com/Sa7Ads.aspx`، وسكربتها (`Sa7Init` و`OSP` و`OnLd`). لم تكن تعمل (`jquery.min.js` ينتهي بـ`jQuery.noConflict()` فيرمي `$.ajax`)، وكان إطارها المخفي يُطلب مع كل فتح للصفحة. `jquery.min.js` و`bootstrap.min.js` باقيان (زر إغلاق رسالة الخطأ). `patch.py` يقطعها بعلامتي بداية ونهاية، ويرفض العمل إن لم يجدهما. |

## البحث: التطبيع والجذوع

تنفيذه في `backend/src/db/normalize.ts` (T023). نفس الدالة تُطبَّق على النص عند الفهرسة وعلى ما يكتبه المشترك، وإلا لن يتطابقا.

**`search_text` لكل عمل** = تطبيع (`name` + `original_title` + `year` + للصوت `artist` و`album`)، ثم تُضاف بعد الكلمات جذوعها المختلفة عنها. *(ومنذ T136، القرار ق-13: للفيلم والمقطع اسم مجلده الخاص وأسماء ملفاته منظفة، ولكل عمل أسماؤه الأخرى من المالك؛ التفصيل في قسم `019_search_names`.)*

**خطوات التطبيع** بالترتيب:

1. `NFKC` (يحوّل أشكال العرض مثل «ﻻ» إلى حروفها).
2. أحرف لاتينية صغيرة.
3. حذف علامات الاتجاه والوصل غير المرئية (`U+200B`–`U+200F`، `U+202A`–`U+202E`، `U+2066`–`U+2069`، `U+FEFF`) حذفاً لا استبدالاً بمسافة، لأنها تظهر في أسماء الملفات وسط الكلمة فتقسمها. *(أضيفت في T023)*
4. حذف التشكيل (`U+064B`–`U+065F`، `U+0670`، `U+06D6`–`U+06ED`) والتطويل (`U+0640`).
5. توحيد: `أ إ آ ٱ` ← `ا`، `ة` ← `ه`، `ى` ← `ي`، `ؤ` ← `و`، `ئ` ← `ي`، ومعها الحرفان الفارسيان `ی` ← `ي` و`ک` ← `ك` من لوحات المفاتيح الفارسية *(أضيفا في T023)*.
6. الأرقام العربية الهندية والفارسية ← `0–9`.
7. كل ما ليس حرفاً أو رقماً ← مسافة، ثم ضغط المسافات.

**الجذع الخفيف** لكل كلمة عربية من 4 أحرف فأكثر (د3):

1. حذف سابقة واحدة إن بقي بعدها 3 أحرف على الأقل: `وال`، `بال`، `فال`، `كال`، `لل`، `ال`.
2. حذف لاحقة واحدة، الأطول أولاً، إن بقي بعدها 3 أحرف على الأقل: `يات`، `ات`، `ون`، `ين`، `ان`، `يه`، `يا`، `ها`، `ه`، `ي`، `ا`.

**الاستعلام**: كل كلمة يكتبها المشترك تصير `("الكلمة"* OR "جذعها"*)`، والكلمات بينها `AND`. **ترتيب النتائج** *(الدرجتان الأوليان اعتُمدتا مع T046)*:

1. الاسم المطابق للنص تماماً بعد التطبيع.
2. الاسم المطابق للنص بالجذع («رسالة» ← «الرسالة»).
3. ما يبدأ اسمه بنص البحث.
4. `bm25`، ثم الأحدث إضافة.

القاعدة ترتّب أفضل 200 نتيجة بالدرجتين 3 و4، والخلفية تقدّم منها الدرجتين 1 و2 (تحتاجان الاسم المطبَّع، وهو غير مخزَّن في عمود مستقل).

| المدخل | المطبَّع | الجذع |
|---|---|---|
| `كــــوميديا` | `كوميديا` | `كوميد` |
| `كوميدية` | `كوميديه` | `كوميد` |
| `الأفلام` | `الافلام` | `افلام` |
| `مسلسلات` | `مسلسلات` | `مسلسل` |
| `إِخْوَة` | `اخوه` | `اخو` |
| `فيلم ٢٠٢٤` | `فيلم 2024` | (لا جذع: `فيلم` بلا سابقة ولا لاحقة) |

هذا الجدول يُقرأ كما هو في `normalize.test.ts`: أي تعديل فيه أو في الكود لا يتفق مع الآخر يُفشل الاختبار. الجذع يوسّع النتائج قليلاً، وترتيب `bm25` مع تقديم المطابقة من البداية يُبقي الأدق أولاً.

---

## خريطة الحقول من Jellyfin

المزامنة (T025) تطلب من `GET /Items` بحساب `sa7-portal`:
`recursive=true&parentId={المكتبة}&includeItemTypes=Movie,Series,Video,Audio,MusicVideo&fields=MediaSources,Path,Overview,Genres,DateCreated,DateLastMediaAdded,OriginalTitle,SortName,ProviderIds,PrimaryImageAspectRatio,ChildCount,Etag&enableUserData=false`
على دفعات من 500 (`startIndex`/`limit`)، ثم لكل مسلسل `GET /Shows/{id}/Episodes?fields=MediaSources,Path,DateCreated,Overview` (المواسم تُشتق من الملفات، T058c).

| عمود | من Jellyfin | ملاحظة |
|---|---|---|
| `sections.jf_id`، `jf_name`، `jf_collection_type` | `GET /UserViews`: `Id`، `Name`، `CollectionType` | لا يحتاج المفتاح الإداري |
| `titles.jf_id` | `Id` | يُوحَّد إلى 32 حرفاً صغيراً |
| `titles.kind` | `Type`: `Movie`←movie، `Series`←series، `Video`/`MusicVideo`←video، `Audio`←audio | |
| `name`، `original_title`، `sort_name` | `Name`، `OriginalTitle`، `SortName` | **المسلسل**: الاسم اسم مجلده (`Path`) ولا `original_title` (T058c). **الصوت**: الاسم هو اسم الملف إن كان له معنى، وإلا عنوان الوسم. **كل الأنواع**: الاسم المعطوب الترميز يُصلَّح عند المزامنة. إن اختلف الاسم عن اسم Jellyfin فالترتيب بالاسم المعروض (`backend/src/jellyfin/names.ts`، T058a) |
| (لا يُخزَّن ولا يُستخدم للشارات) | `OriginalLanguage` | يعرضه `jf-check` فقط للكشف عن المطابقات الخاطئة |
| `year`، `premiere_date` | `ProductionYear`، `PremiereDate` | `year` سنة بداية العمل، ولا تُغيَّر |
| `latest_year`، `title_years` | للمسلسل: `ProductionYear`، و`PremiereDate` (ثم `ProductionYear`) لعناصر حلقاته، وسنة مجلده على الـ NAS | القرار ق-08؛ لغير المسلسل: `year` نفسها |
| `rating`، `official_rating` | `CommunityRating`، `OfficialRating` | |
| `runtime_s` | `RunTimeTicks / 10^7` | |
| `album`، `artist` | `Album`، `AlbumArtist` أو `Artists[0]` | يُصلَّح ترميزهما، ويُحذف الختم الدعائي (رقم هاتف، حساب، موقع، «New Artist»، سنة مجردة، أو تكرار لعنوان الوسم) (T058a) |
| `poster_tag`، `backdrop_tag`، `poster_ratio` | `ImageTags.Primary`، `BackdropImageTags[0]`، `PrimaryImageAspectRatio` | |
| `added_at` | `DateCreated`؛ للمسلسل `DateLastMediaAdded` إن وُجد | |
| `jf_etag` | `Etag` | تطابقه يعني تخطي العمل في المزامنة الجزئية |
| `title_genres` | `Genres[]` | **لا شيء للصوت**؛ وللبقية بعد إصلاح الترميز وحذف الأختام (T058b، انظر `genres`) |
| `seasons.*` | (لا شيء؛ من الملفات، T058c) | لا يُطلب `GET /Shows/{id}/Seasons` |
| `episodes.*` | `MediaSources[i].Id` و`.Path` و`.RunTimeTicks`، و`DateCreated`؛ و`Overview` و`ImageTags.Primary` للعنصر ذي الملف الواحد | الرقم والموسم والاسم من مسار الملف (T058c) |
| `media_files.jf_source_id`، `container`، `size`، `bitrate` | `MediaSources[i].Id`، `.Container`، `.Size`، `.Bitrate` | الحاوية تُختصر لاسم واحد |
| `media_files.nas_path`، `file_name` | `MediaSources[i].Path` | انظر الملاحظة تحت `media_files` |
| `video_*`، `width`، `height`، `bit_depth`، `interlaced` | `MediaStreams[Type=Video]`: `Codec`، `Profile`، `Width`، `Height`، `BitDepth`، `VideoRange`، `IsInterlaced` | |
| `audio_tracks` | `MediaStreams[Type=Audio]`: `Index`، `Codec`، `Channels`، `Language`، `Title`، `IsDefault` | |
| `subtitle_tracks` | `MediaStreams[Type=Subtitle]`: `Index`، `Codec`، `Language`، `Title`، `IsTextSubtitleStream`، `IsExternal`، `IsForced`، `IsDefault` | |
| `streams_known` | `MediaStreams` فارغة ← 0 | |

---

## ما لا يُخزَّن في القاعدة

| البيانات | أين | لماذا |
|---|---|---|
| أذونات التشغيل والتنزيل | الرابط نفسه، موقّع (العقد §4) | التحقق بالتوقيع لا يحتاج قراءة من القاعدة، فيبقى تحت 20 مللي ثانية. |
| جلسات المسار ب | ذاكرة الخلفية | قصيرة العمر. عند إعادة تشغيل الخلفية تُنهى كل جلسات Jellyfin الخاصة بالبوابة وينظَّف المؤقت (FR-103). |
| «المشاهدون الآن» وعدادات السرعة لكل إذن | ذاكرة الخلفية | تتغير كل ثانية. |
| نسخة مخبأة من الإعدادات | ذاكرة الخلفية | تُقرأ في كل طلب بث؛ تُحدَّث عند كل حفظ. |
| مفاتيح Jellyfin والأسرار | `.env` و`nginx\conf\sa7-secrets.conf` | المستودع عام، والقاعدة قد تُنسخ احتياطياً لأماكن أخرى. |
| صفحة الصيانة ونصها | `data\maintenance.html` و`data\maintenance.flag` (ومعها `data\maintenance-live.flag`) | Nginx يقرؤها دون المرور بالخلفية. الخلفية تكتبها من `settings`، فالقاعدة هي المرجع. |

### تمويه العنوان (`client_hash`)

`client_hash` = أول 16 حرفاً من `HMAC-SHA256(مفتاح, عنوان IP)`، والمفتاح مشتق من `SA7_SESSION_SECRET` بعبارة ثابتة (`"sa7 client hash v1"`). نطاق عناوين المشتركين صغير (`10.0.0.0/12` نحو مليون عنوان)، فتجزئة بلا مفتاح يمكن عكسها بتجربة كل العناوين في ثوانٍ. بالمفتاح لا يمكن ذلك ممن يملك نسخة من القاعدة دون `.env`.

### بيانات الجهاز (`localStorage` على جوال المشترك)

ليست في القاعدة، لكنها جزء من النموذج (الكيان «بيانات الجهاز» في المواصفة) والواجهة تعتمد عليها (T084). مفتاح واحد بإصدار، اسمه `sa7.device` (`frontend/src/device/store.ts`، T054). ما لا تعرفه نسخة من الواجهة من حقول يبقى كما هو، والتخزين المرفوض (التصفح الخفي) يُبقي البيانات في الذاكرة طوال الزيارة:

```json
{
  "v": 1,
  "id":        "<22 حرفاً عشوائياً: معرّف الجهاز، يُنشأ عند أول ضغطة على «تحميل» (ق-01.1)>",
  "progress":  { "<jf_id للحلقة أو الفيلم>": { "t": "<jf_id للعمل>", "pos": 1380, "dur": 5400, "at": 1764567890 } },
  "lastEpisode": { "<jf_id للمسلسل>": "<jf_id للحلقة>" },
  "history":   { "<jf_id للعمل>": { "id": "<jf_id للفيلم أو لآخر حلقة شوهدت>", "at": 1764567890, "state": "started | watching | done | external", "pos": 1455, "dur": 5400, "season": 2, "episode": 5, "episodeEnd": 6 } },
  "favorites": ["<jf_id>", "..."],
  "prefs":     { "player": "auto | vlc", "subLang": "ara", "matchesCollapsed": false },
  "live":      { "lastChannelId": 2 },
  "requests":  [12, 57],
  "reports":   [41],
  "noticed":   { "requests": [12], "reports": [41] },
  "dismissed": { "<id الإعلان>": 1764567000 },
  "a2hsUntil": 1765000000,
  "visits":    3,
  "suggested": ["<jf_id>", "..."],
  "cards":     [{ "id": 41, "code": "<رقم الكرت>", "method": "lucky | treasure | prediction", "match": "الهلال × النصر | null", "wonAt": "…Z", "until": "…Z" }],
  "cardsSeen": [41, 57],
  "raffleHidden": ["r7:drawn", "f3:soon"]
}
```

*(T129.6، ق-11.59)* `cards` نسخة «كروتي» على الجوال: كروت هذا الجوال المجانية كما جاءت من السيرفر آخر مرة، 50 على الأكثر، كل كرت حتى `until` (يوم ربحه زائد مدة «كروتي»). وهي **الحقل الوحيد الذي فيه أرقام كروت**، ولا يُرسل إلى أحد. و`id` (معرّف الجهاز) يُرسل منذ ق-11.34 مع الكروت كما مع التحميل.

*(T141.6، ق-11.143 إلى ق-11.147)* `cardsSeen` أرقام الكروت (`card_wins.id`) التي رآها المشترك على هذا المتصفح، مرتبة، أعلى 100: شريط «لديك كرت…» في الرئيسية لا يظهر لها. و`raffleHidden` صفوف بطاقة «القرعة» لحظة أغلقها المشترك بـ«×»، كل صف `<مفتاح الجولة>:<حالتها>` (60 على الأكثر)؛ غائب: البطاقة غير مغلقة. لا يُرسل شيء منهما إلى السيرفر.

*(T135.1، ق-12.6)* وفي `sessionStorage` للتبويب وحده (لا في المفتاح أعلاه): `sa7.src` = `hs` إن فُتحت البوابة من رابط صفحات الهوتسبوت، لتعرف أنها قد تكون داخل نافذة تسجيل الدخول للشبكة.

حدود: 200 عنصر في `progress` (يُحذف الأقدم)، و200 عمل في `history` (القرار ق-04، يخرج الأقدم مشاهدةً)، و500 في `favorites`، و50 في `suggested`، و50 في `requests` و`reports`، و100 لكل نوع في `noticed` (T120: ما أُخبر به الجوال من طلب توفّر أو بلاغ حُل). ما يقل عن دقيقتين من البداية أو يتجاوز 95% من المدة لا يُحفظ في «أكمل المشاهدة».

*(T084، قرارات u1–u5 اعتمدها المالك 2026-12-03)* ما تفعله `frontend/src/device/store.ts` بهذه الحقول، ولا شيء منها يُرسل إلى السيرفر (FR-503). *(عدّله المالك 2026-12-05، القرار ق-01)* الاستثناء الوحيد `id`: يُرسل مع طلب رابط التحميل وحده (`008_download_clients`، ق-01.1)، ليُعرف الجهاز نفسه ولو تغيّر عنوانه.

| | القرار |
|---|---|
| u1 | الموضع قبل الدقيقتين لا يُكتب، **والموضع الأقدم للعمل نفسه يبقى** (من أعاد الفيلم إلى أوله ثم أغلق يعود إلى موضعه القديم؛ «من البداية» تمسحه صراحة). بعد 95% يُعدّ العمل منتهياً ويُمسح موضعه، حتى لمقطع أقصر من دقيقتين. المدة غير المعروفة بعد: لا يُكتب شيء. |
| u2 | صف «أكمل المشاهدة»: الأحدث أولاً، وسطر واحد لكل عمل؛ من المسلسل أحدث حلقاته فقط، وبقية الحلقات تحتفظ بمواضعها لمن يفتحها. |
| u3 | `lastEpisode` تُكتب مع كل حلقة تُشغَّل (وفي المشغل الخارجي بلا دقيقة، FR-504)، وتبقى بعد انتهاء الحلقة ليُبنى عليها «تابع الحلقة التالية». حدّها 300 مسلسل، يخرج الأقدم فتحاً. |
| u4 | المفضلة: الأحدث إضافة أولاً، وعند تجاوز 500 يخرج الأقدم. |
| u5 | «امسح بياناتي من هذا الجهاز» يمسح المفتاح كله: المواضع والمفضلة وآخر حلقة، ومعها تفضيل المشغل وآخر قناة وكل ما يُضاف لاحقاً. ما في التخزين لا يوثق به: المدخل غير السليم يُتجاوز ولا يظهر خطأ. المكوّنات تتابع المخزن عبر `useDevice` (تغيّر في التبويب نفسه أو في تبويب آخر). |

*(T085، قرارات w1–w5 اعتمدها المالك 2026-12-03)* كيف تُستعمل هذه الحقول في الصفحات:

| | القرار |
|---|---|
| w1 | فتح فيلم أو حلقة له موضع محفوظ يُكمل منه مباشرة بلا سؤال، مع سطر «تُكمل من حيث توقفت» نصف دقيقة وزر «من البداية» (يمسح الموضع ويعود إلى أوله). لحظة مكتوبة في العنوان (`?t=`) تتقدم على الموضع المحفوظ. |
| w2 | الموضع يُكتب أثناء التشغيل كل 10 ثوانٍ، وعند الإيقاف المؤقت، وعند مغادرة المشغل أو إخفاء الصفحة. الحلقة التي تنتهي تجعل الحلقة التي بعدها (إن وُجدت) هي «الحلقة التي تُتابَع». |
| w3 | صف «أكمل المشاهدة» أول الرئيسية، حتى 20 عملاً، الأحدث أولاً. البطاقة تفتح المشغل مباشرة على الفيلم أو الحلقة، وعليها شريط ما شوهد و«باقٍ كذا». ما لم يعد في الفهرس يُحذف من الجوال بهدوء (العقد §3.6). |
| w4 | صفحة المسلسل: زر «تابع الحلقة كذا» باسم الموسم إن تعددت المواسم، و«من حيث توقفت، بعد كذا» إن كان لها موضع. الجوال يحفظ الحلقة لا موسمها، فتُبحث قوائم المواسم (حتى 30 موسماً). |
| w5 | تجميد الصورة بلا خطأ من المتصفح (العقد §3.9): الإذن يُجدَّد قبل انتهائه بدقيقة، والصورة الواقفة يُنظر في رابطها بعد 15 ثانية. |

*(T086، قرارات f1–f3 اعتمدها المالك 2026-12-03)* المفضلة:

| | القرار |
|---|---|
| f1 | زر القلب في صفحة العمل وحدها («أضف إلى المفضلة» / «في مفضلتي»)، لا على البطاقات في الصفوف والشبكات. المفضلة أعمال (فيلم، مسلسل، مقطع)، لا حلقات. |
| f2 | صفحة «مفضلتي»: الأحدث إضافة أولاً، مع عدد الأعمال، 60 بطاقة في الطلب ثم «عرض المزيد». القلب الذي يُزال والصفحة مفتوحة يُخفي بطاقته فوراً بلا طلب جديد. |
| f3 | العمل الذي لم يعد في الفهرس (حُذف أو أُخفي قسمه) يُحذف من مفضلة الجوال بهدوء، كما في «أكمل المشاهدة». |

*(T089، قرارات m1–m3 اعتمدها المالك 2026-12-03)* صفحة `/help` وزر المسح:

| | القرار |
|---|---|
| m1 | الزر في صفحة «المساعدة» (من «المزيد»)، لا في شريط التنقل. يعرض أولاً ما هو محفوظ (عدد «أكمل المشاهدة» والمفضلة)، والضغطة الأولى تسأل فقط داخل الصفحة («نعم، امسح» / «إلغاء»، بلا نافذة المتصفح). |
| m2 | المسح يحذف مفتاح `sa7.device` كله، لا جزءاً منه: المواضع، آخر الحلقات، المفضلة، تفضيل VLC، آخر قناة. لا يُطلب شيء من السيرفر (لا شيء عليه). |
| m3 | صفحة المساعدة تشرح ما تفعله البوابة اليوم فقط: التشغيل وVLC وقائمة الموسم، وما يحفظه الجهاز وأن مسح المتصفح أو التصفح الخفي يضيّعه (حالة حدّية في المواصفة)، والبث، ومعاني رسائل التوقف. ما تضيفه القصص التالية (الإضافة للشاشة الرئيسية، الطلبات، التحميل) يُضاف إليها مع مهامه. |

*(القرار ق-04، طلبه المالك 2026-12-05؛ قرارات التنفيذ ق-04.1 إلى ق-04.10 **تنتظر اعتماده**)* «سجل المشاهدة» (FR-507): `history` في `frontend/src/device/store.ts`، والصفحة `frontend/src/pages/History.tsx`. لا ترحيل ولا مسار جديد ولا تعديل في Nginx؛ البطاقات من العقد §3.6 كما هو، ولا شيء منه يُرسل إلى السيرفر.

| | القرار |
|---|---|
| ق-04.1 | **الوصول:** في الشريط العلوي زر (ساعة) بجانب البحث على الجوال والتابلت، ورابط «سجل المشاهدة» بعد «مفضلتي» من عرض 1024 فأكثر (عند 768 كان رابط خامس يكسر السطر). الشريط السفلي يبقى بأماكنه الخمسة. وأعلى صفحتَي «مفضلتي» و«سجل المشاهدة» تبويب «مكتبتي» (المفضلة / سجل المشاهدة)، وسطر في «المزيد». حقل البحث في الشريط 240 بكسل بدل 288 بين 768 و1023 ليتسع الزر. |
| ق-04.2 | **سطر لكل عمل لا لكل حلقة:** المسلسل سطر واحد بآخر حلقة شوهدت منه (كصف «أكمل المشاهدة»، u2)، فمسلسل من مئات الحلقات لا يُخرج بقية الأعمال من السجل. السقف 200 عمل، يخرج الأقدم مشاهدةً. الترتيب بوقت آخر مشاهدة، الأحدث أولاً. |
| ق-04.3 | **متى يُكتب، وحالاته الأربع:** عند أول حركة للصورة في المشغل «بدأت مشاهدته» (ولو قبل الدقيقتين، فالسجل ما شوهد لا ما يُستأنف)؛ ومع كل حفظ للموضع (w2) «متوقف عند كذا» مع الشريط؛ وبعد 95% «مكتمل» ويبقى في السجل وإن خرج من «أكمل المشاهدة»؛ وما أُرسل إلى VLC «فُتح في VLC» بلا دقيقة (FR-504). ما تعرفه البوابة عن الفيلم أو الحلقة (موضع، أو اكتمال) يبقى حين يُفتح ثانية حتى يتغير. الصوتيات لا تدخل السجل. |
| ق-04.4 | **رقم الموسم والحلقة بلا تعديل في الخلفية:** رد التشغيل (العقد §3.9) يحمل اسم الحلقة لا رقمَيها. المشغل يقرؤهما من قوائم المواسم التي تعرضها صفحة المسلسل (العقد §3.7): من المخزَّن في الصفحة أولاً بلا أي طلب (القادم من صفحة المسلسل، والحلقة التالية من الموسم نفسه)، وإلا يطلب المسلسل ثم مواسمه واحداً واحداً حتى يجدها (القادم برابط مباشر)، مرة لكل حلقة، وحتى 30 موسماً كما في w4. إن تعذّر (طلب فشل، أو حلقة لا يذكرها موسم) يظهر السطر باسم المسلسل بلا رقمين. |
| ق-04.5 | **الاستئناف بنقرة:** السطر كله يفتح المشغل: ما له موضع يُكمل منه (w1)؛ الفيلم المكتمل من أوله؛ الحلقة المكتملة تفتح الحلقة التي بعدها إن سمّاها المشغل (u3) ويقول السطر «اضغط للحلقة التالية»، وإلا تعاد هي. موضع خرج من `progress` (حدّه 200) وما زال في السجل يُرسل في العنوان (`?t=`). |
| ق-04.6 | **الحذف والمسح ينسيان المواضع أيضاً:** «×» يحذف العمل من السجل فوراً بلا سؤال، ومعه مواضع الفيلم أو كل حلقات المسلسل وحلقته التي تُتابَع، فيخرج من «أكمل المشاهدة» ومن «تابع الحلقة كذا» (من يحذف ما شاهده لا يريد أن يبقى أثره في الرئيسية). «مسح السجل» يسأل مرة داخل الصفحة (بلا نافذة المتصفح) ثم يمسح السجل وكل المواضع وكل «آخر حلقة». المفضلة والتفضيلات لا تُمس في الحالين. |
| ق-04.7 | **العمل الذي لم يعد في الفهرس** لا يُعرض ولا يكسر الصفحة، **ولا يُحذف من الجوال** (خلاف f3 وw3): سطر تحت القائمة «غير متوفر في المكتبة الآن: كذا من سجلّك» وزر «احذفها من السجل». السبب: قسم يُخفى يوماً، أو مكتبة يُعاد بناؤها، يعود ومعه سجله؛ وما لا يعود يخرج بالزر أو بالسقف. الطلب بمعرّف الفيلم أو الحلقة نفسها، فالحلقة التي حُذفت وحدها تُعرف. |
| ق-04.8 | **الجوال الذي شاهد قبل هذا القرار** يبدأ سجله بما في «أكمل المشاهدة» عنده (عمل واحد لكل موضع، بوقته). ما أكمله قبل القرار لا أثر له في الجوال فلا يظهر. |
| ق-04.9 | **الوقت** بتوقيت اليمن أياً كانت منطقة الجوال (كبطاقة المباريات): «اليوم 9:45 م»، «أمس 9:45 م»، «3 ديسمبر، 9:45 م»، وبالسنة وحدها إن كانت سنة أخرى. الموضع بساعة المشغل «24:15» و«1:02:07». |
| ق-04.10 | «من البداية» في المشغل تعيد سطر العمل «بدأت مشاهدته». «امسح بياناتي من هذا الجهاز» (u5) يمسح السجل مع الباقي ويذكر عدده قبل المسح. |

*(T092، قرارات j1–j5 اعتمدها المالك 2026-12-03)* «أضف للشاشة الرئيسية» (`frontend/src/components/AddToHome.tsx`):

| | القرار |
|---|---|
| j1 | بطاقة صغيرة أول الرئيسية (فوق «أكمل المشاهدة»): أيقونة «نت صح»، وسطر، وزر «كيف؟»، وزر إغلاق «ليس الآن». على الجوالات فقط، ومن **الزيارة الثانية**، ولا تظهر إن فُتحت البوابة من أيقونتها. |
| j2 | الزيارة = فتح البوابة في تبويب (`visits` في الجهاز، تُعدّ مرة لكل تبويب؛ تحديث الصفحة ليس زيارة)، من أي صفحة. |
| j3 | «ليس الآن» يخفيها **14 يوماً** (المواصفة، القصة 6). قراءة الخطوات ثم «تمّ» (أو الضغط خارجها) يخفيها **90 يوماً**، لأن الأندرويد لا يتيح معرفة أن الأيقونة أُضيفت (تُفتح في المتصفح). |
| j4 | الشرح خطوتان برسوم أصلية بسيطة لأزرار المتصفح (المشاركة، النقاط الثلاث، إضافة): الآيفون من Safari (ومن متصفح آخر على الآيفون: «افتح البوابة في Safari أولاً»)، والأندرويد من قائمة Chrome، ومتصفح سامسونج بقائمته في الأسفل. |
| j5 | الخطوات للنظامين دائماً في صفحة «المساعدة»، لمن أغلق البطاقة. «امسح بياناتي» يمسح الزيارات والإخفاء مع الباقي. |


---

## الصيانة الدورية للقاعدة

مهمة في الخلفية بعد المزامنة الليلية (أياً كانت نتيجتها) وعند الإقلاع (`backend/src/db/housekeeping.ts`، T060). المنفَّذ الآن كل ما في الجدول:

| ما يُحذف | الشرط |
|---|---|
| `view_events` و`live_views` | أقدم من 30 يوماً (FR-803، T104) |
| `blocked_log` | أقدم من 30 يوماً: يبقى اليوم والأيام الثلاثون قبله بتوقيت اليمن (T060) |
| `admin_sessions` | منتهية: بعد `expires_at` أو 12 ساعة بلا نشاط (T060) |
| `sync_runs` | ما زاد على آخر 500 |
| `reports` المغلقة | أقدم من 180 يوماً |
| `matches` | أقدم من 7 أيام |
| `nas_scans` | ما زاد على آخر 200 (ق-02.10) |
| `nas_folders` | زال (`gone_at`) منذ أكثر من 90 يوماً (ق-02.10) |
| `nas_ops` | ما زاد على آخر 200 (ق-05.10) |
| `download_usage` | أقدم من 35 يوماً: يبقى اليوم والأيام الخمسة والثلاثون قبله بتوقيت اليمن (ق-01.12) |
| `download_hours` | أقدم من 9 أيام (216 ساعة): أطول نافذة لحد الكنز 24 + 168 ساعة، ويوم احتياط (ق-11.77) |
| `download_links` | انتهى إذنها |
| `download_limits` | انتهت مدتها («اليوم فقط» بعد منتصف الليل) |
| `download_clients` | لم يطلب رابطاً منذ 35 يوماً، ولا مجاميع له ولا قيد |
| `raffle_entries` | جولتها سُحبت أو أُلغيت منذ أكثر من 90 يوماً؛ الجولات وسجل الفائزين تبقى (ق-11.124) |

ثم `PRAGMA optimize` ثم `INSERT INTO titles_fts(titles_fts) VALUES ('optimize')`. النسخة الاحتياطية اليومية للقاعدة (T114) تستخدم `VACUUM INTO` إلى `F:\Sa7Backup\` فلا تحتاج إيقاف الخلفية.

### النسخ الاحتياطي وتدوير السجلات (T114؛ قرارات ل1–ل8 اعتمدها المالك 2026-12-04)

مهمة مجدولة يومية `Sa7Maintenance` يسجّلها `deploy/maintenance.ps1 -Install`، وتشغّل أداة الخلفية `dist\cli\upkeep.js` (`backend/src/upkeep/daily.ts`). اختار المالك (2026-12-04): القرص `F:`، والحفظ 30 يوماً.

| | القرار |
|---|---|
| ل1 | كل يوم مجلد `F:\Sa7Backup\<تاريخ اليمن>_<ساعة ودقيقة>\` (مثل `2026-12-04_0530`). يُكتب أولاً باسم `….partial`، ثم يُعاد تسميته في الآخر، فالمجلد بلا `.partial` كامل. فيه: `sa7.db` (`VACUUM INTO` والخلفية تعمل، ثم `PRAGMA quick_check` على النسخة)، و`.env`، و`live-encoders.json`، و`data\maintenance.html`، و`data\logos\`، و`manifest.json` (الوقت، ورقم الترحيل، وكل ملف بحجمه و`sha256`). لا يُنسخ: إعدادات Nginx المولَّدة (تُولَّد من المستودع والقاعدة و`.env`)، ولا بيانات Jellyfin (كبيرة، ويعيد الفحص بناءها)، ولا `data\apps`. **`.env` فيه الأسرار**، ونسخته على قرص السيرفر نفسه. |
| ل2 | قرص غير موجود، أو مساحة حرة أقل من ضعف القاعدة و50 ميجابايت: `FAIL`. لا يُكتب شيء، ولا تُكتب النسخة على قرص آخر بدلاً منه. النسخة التي تفشل في منتصفها يُحذف مجلدها `.partial`. |
| ل3 | الموعد كل يوم 05:30 بتوقيت السيرفر، بعد المزامنة الليلية (04:00). المهمة تعمل كـ`SYSTEM`، وإن كان السيرفر مطفأً في موعدها تعمل حين يعود (`StartWhenAvailable`)، ولا تعمل نسختان معاً. |
| ل4 | الحذف بعد 30 يوماً: يبقى اليوم والأيام الثلاثون قبله بتوقيت اليمن. لا يُحذف شيء إلا بعد نجاح نسخة اليوم، فنسخة فاشلة لا تُنقص ما سبقها. يُحذف بالاسم وحده: مجلدات `YYYY-MM-DD_hhmm` القديمة، و`.partial` من يوم سابق. لا يُمس شيء آخر في `F:\Sa7Backup\`. |
| ل5 | سجلا Nginx: `access.log` و`error.log` يصيران `access.log-<التاريخ>` و`error.log-<التاريخ>`، ثم `nginx -s reopen`. إن لم يستجب Nginx تعود الأسماء كما كانت (Nginx ما زال يكتب في الملف نفسه)، والنتيجة `WARN`. المدوَّر يُحذف بعد 30 يوماً. سجلات الخلفية و`Sa7Live` وغلاف الخدمات تدور بالحجم أصلاً (WinSW: 10 ميجابايت × 5، والبث 5 ميجابايت)، فلا تُمس. |
| ل6 | لوحة الإحصاءات (T113) تقرأ عند تشغيل الخلفية النسخ المدوَّرة من `access.log` لآخر 31 يوماً. وعند التدوير تكمل الملف القديم من اسمه الجديد ثم الجديد من أوله. فيبقى عدّ «الرفض» في 7 و30 يوماً كاملاً بعد إعادة التشغيل، ولا يفوت «الآن» نهاية طلب كُتبت قبل التدوير بثوانٍ. |
| ل7 | الاستعادة يدوية: إيقاف `Sa7Backend`، ونسخ `sa7.db` من النسخة فوق `data\sa7.db`، وحذف `sa7.db-wal` و`sa7.db-shm` إن وُجدا، ثم تشغيل الخدمة. تُكتب في `quickstart.md` مع T115. لا أداة استعادة تلقائية. |
| ل8 | النتيجة في `logs\maintenance\<التاريخ>.log` (تُحذف بعد 30 يوماً)، ونتيجة المهمة في «جدولة المهام» (0 أو 1)، وفي `data\upkeep-status.json` الذي تكتبه الأداة بعد كل تشغيل (`lastRunAt`، `lastResult`، `lastOkAt` وقت آخر نسخة ناجحة، `lastBackup`، `lastError`). *(عدّله المالك 2026-12-04)* وتنبيه في رأس `/admin` مع «ما ينتظرك» (T097) إن لم تنجح نسخة منذ 48 ساعة، أو لم تُسجَّل نسخة قط، أو تعذّرت قراءة الملف: `GET /api/admin/me` يضيف `backup` (العقد §6.1). |

**بيانات Jellyfin في النسخة اليومية (القرار ظ، اعتمده المالك 2026-12-04؛ `backend/src/upkeep/jellyfin.ts`).** ضياع قاعدة Jellyfin يعني إنشاء 29 مكتبة من جديد وفحص 255 ألف ملف على الشبكة.

| # | القرار |
|---|---|
| ظ1 | **يومياً، داخل مجلد اليوم نفسه** `F:\Sa7Backup\<التاريخ>_<الساعة>\jellyfin\`: كل `*.db` في `data\` نسخة كاملة تؤخذ و Jellyfin يعمل (`VACUUM INTO` باتصال للقراءة فقط، ثم `quick_check` على النسخة)، والملفات الصغيرة بجانبها، ومجلدات `config` و`root` و`plugins`. لا تُنسخ ملفات `-wal` و`-shm`، ولا `cache` ولا `log`. ملف أكبر من 64MB بجانب القواعد يُترك ويُسمّى. |
| ظ2 | تُحفظ مع مجلد اليوم (30 يوماً) وتدخل في `manifest.json` نفسه. المساحة اللازمة تُحسب قبل الكتابة. |
| ظ3 | **إن فشلت نسخة Jellyfin:** تبقى نسخة البوابة لذلك اليوم، ويُحذف مجلد `jellyfin` الناقص، ويُكتب السطر `FAIL` وتنتهي الصيانة `FAILED`. واليوم لا يُحسب «نسخة سليمة» لتنبيه لوحة الإدارة (ل8): يومان هكذا فيظهر التنبيه مع السبب. |
| ظ4 | **أسبوعياً، مرآة واحدة لـ `metadata\`** في `F:\Sa7Backup\jellyfin-metadata\` (76GB و382 ألف ملف: لا 30 نسخة). تُنسخ الملفات الجديدة والمتغيرة فقط (الحجم ووقت التعديل)، وما حذفه Jellyfin يُحذف من المرآة. تشغيل مستقل بعد الصيانة اليومية (`upkeep.js --jellyfin-mirror`). تاريخ آخر مرآة مكتملة في `jellyfin-metadata.mirrored-at`، ولا تُعاد قبل ستة أيام ونصف إلا بـ `--force`. |
| ظ5 | **المرآة تتوقف وحدها بعد 90 دقيقة** وتكمل في التشغيل التالي (الأولى 76GB)، فلا يقطعها حدّ المهمة المجدولة (صار 4 ساعات). فشل المرآة لا يمسّ تنبيه النسخ الاحتياطي: `metadata` تُبنى من جديد بفحص. |
| ظ6 | **مجلد Jellyfin:** `C:\ProgramData\Jellyfin\Server` إن وُجد، أو `JELLYFIN_DATA_DIR` في `.env`، أو `-JellyfinDir` في `maintenance.ps1` (`none` يوقف هذا الجزء). لا شيء يُكتب أو يُحذف في مجلدات Jellyfin نفسها أبداً. |
| ظ7 | **الاستعادة يدوية** (`quickstart.md` §5): إيقاف خدمة Jellyfin، ونسخ `jellyfin\data\*.db` فوق ما في `data\` وحذف ملفات `-wal` و`-shm` هناك، ونسخ `config` و`root` و`plugins`، ثم تشغيل الخدمة. |


---

## تغطية الكيانات والمتطلبات

| الكيان في المواصفة | الجداول |
|---|---|
| القسم | `sections`، `tabs` |
| العمل | `titles`، `seasons`، `episodes`، `genres`، `title_genres`، `title_overrides`، `titles_fts` |
| ملف الوسائط | `media_files` |
| إذن التشغيل | لا جدول: رابط موقّع (العقد §4) |
| حدث مشاهدة | `view_events`، و`live_views` للبث المباشر |
| القناة | `channels`، `channel_groups`، `channel_health` |
| المباراة | `matches`، `competitions`، `name_map`، `match_rules`، `provider_state` |
| الإعلان | `announcements` |
| الطلب | `requests`، `request_votes` |
| البلاغ | `reports` |
| إذن التحميل وسياسة سرعته | `download` و`download_rate_mode` و`download_rate_value` في `tabs` و`sections` و`title_overrides` و`episode_overrides` (من `006_downloads`)، والإعداد العام `dl.rate_*` |
| إعدادات الحماية | `settings`، `settings_audit` |
| بيانات الجهاز | `localStorage` (أعلاه) |
| (إضافي) المزامنة والإدارة والمحظورون | `sync_runs`، `admin_users`، `admin_sessions`، `blocked_log` |
| (إضافي) من يحمّل وسرعته الخاصة (ق-01) | `download_clients`، `download_limits`، `download_links`، `download_usage`، `download_log_position`، و`download_hours` (ق-11، T130.1) |
| (إضافي) المجلدات غير المربوطة على الـ NAS (ق-02) | `nas_folders`، `nas_shares`، `nas_scans`، والإعدادات `nas.watch_*` |
