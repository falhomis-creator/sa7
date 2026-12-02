# Contract: واجهة البوابة البرمجية (Portal API)

**المهمة**: T019 · **التاريخ**: 2026-12-01 · **الحالة**: مسودة للمراجعة

**المدخلات**: `spec.md`، `plan.md` (ملخص العقود وهيكل Nginx)، `research.md`، `data-model.md`، وعقد Jellyfin 12.4.0 في `jellyfin-openapi.json`.

هذا الملف يحدد كل ما يمر بين ثلاثة أطراف: **الواجهة ← الخلفية** (`/api/*`)، **المشغل ← Nginx ← الخلفية** (`/s/`، `/dl/`)، و**الخلفية ← Nginx** (الرؤوس والمسارات الداخلية). الخلفية والواجهة في نفس المستودع وتُنشران معاً، فلا إصدارات متعددة للواجهة البرمجية.

---

## قرارات تحتاج موافقتك

| # | القرار | السبب |
|---|---|---|
| ع1 | **بايتات المسارين أ وج تُقرأ من الـ NAS مباشرة عبر Nginx** (`/_nas/`)، وJellyfin للمسار ب والترجمة والصور فقط. Jellyfin يبقى احتياطياً لأي ملف ليس له مسار معروف. | تطبيق قرار R11. في المرحلة 0 قرأ Nginx من الـ NAS بسرعة عالية، بينما مرّ طلب واحد عبر Jellyfin بـ 186 Mbps. وبهذا يستمر تشغيل ما بدأ ومعظم ما يبدأ لو توقف Jellyfin. |
| ع2 | **الدفعة الأولى السريعة لكل طلب تقررها الخلفية** (رأس `X-Sa7-Burst`) بدل رقم ثابت في Nginx. | الرقم الثابت يُمنح لكل طلب جزئي. برنامج تحميل يطلب الملف قطعاً متتالية بحجم الدفعة يأخذ كل قطعة بلا سقف، فيسقط FR-204 وSC-005. الخلفية تمنح الدفعة لأول طلب وللتقديم فقط (§5.4). |
| ع3 | **قوائم HLS في المسار ب تعيد الخلفية كتابتها** ولا تمر من Jellyfin للجوال كما هي. | الرابط الذي يعيده Jellyfin (`TranscodingUrl`) وقوائمه الفرعية تحمل مفتاح الدخول. تمريرها يكشف المفتاح لكل مشترك ويخالف المبدأ III. |
| ع4 | **سقف سرعة التنزيلات يسري فوراً** عبر `X-Accel-Limit-Rate`، ولا يحتاج إعادة تحميل Nginx إلا عدد الاتصالات ومسار البث وجذور التنزيل. | نفس آلية الفيديو التي نجحت في بوابة R2. |
| ع5 | **رأس `X-Sa7-Build` في كل رد**: إن اختلف عن نسخة الواجهة المحمّلة على الجوال، تعيد الواجهة تحميل نفسها مرة واحدة. | بعد كل نشر قد تبقى نسخة قديمة من الواجهة مفتوحة على جوالات المشتركين وتتكلم مع خلفية جديدة. |

---

## 1. الأعراف

### 1.1 الأساس

- **العنوان**: نفس عنوان البوابة (`http://192.168.76.66` ، وأثناء الاختبار `:8088`). كل المسارات نسبية.
- **الصيغة**: JSON بترميز UTF-8. النصوص الموجّهة للمشترك عربية.
- **المعرّفات**: معرّف أي عمل أو موسم أو حلقة هو معرّف Jellyfin: 32 حرفاً ستعشرياً صغيراً (`^[0-9a-f]{32}$`). ما عدا ذلك (الأقسام، القنوات، الطلبات...) أرقام صحيحة.
- **الوقت**: نص ISO 8601 بتوقيت UTC (`"2026-12-01T18:30:00Z"`). الواجهة تعرضه بتوقيت اليمن. **المدد**: ثوانٍ صحيحة (`durationS`). **الأحجام**: بايت (`sizeBytes`).
- **الحقول الاختيارية**: تُرسل `null` ولا تُحذف، حتى يبقى شكل الرد ثابتاً.
- **الترقيم**: `?offset=0&limit=40` (الحد الأقصى 100). الرد: `{ "items": [...], "total": 812, "nextOffset": 40 }`، و`nextOffset` يكون `null` في آخر صفحة.

### 1.2 هوية المشترك

لا حسابات للمشتركين. الهوية هي **عنوان IP الحقيقي** (B1 حُسم، ونجح في T002).

- الخلفية تستمع على `127.0.0.1:8787` فقط، وNginx يضع `X-Real-IP $remote_addr` في كل طلب يمرره.
- دالة `clientKey()` (T026) تأخذ `X-Real-IP` **فقط** إن جاء الطلب من `127.0.0.1`، وإلا عنوان المقبس نفسه. `X-Forwarded-For` يُتجاهل دائماً.
- عناوين IPv4 فقط. طلب بعنوان IPv6 يُعامل كعنوان غير مطابق في الأذونات.

### 1.3 الأخطاء

كل خطأ من `/api/*` بنفس الشكل:

```json
{ "error": { "code": "FILE_MISSING", "message": "هذا العمل غير متاح حالياً.", "details": null } }
```

`code` ثابت للبرمجة، و`message` جاهز للعرض للمشترك، و`details` لأخطاء التحقق فقط. الجدول الكامل في §7.

### 1.4 التخزين المؤقت

| النوع | الرأس |
|---|---|
| قراءات الفهرس (`/api/home`، `/api/sections*`، `/api/titles*`، `/api/seasons*`) | `Cache-Control: no-cache` + `ETag`. الطلب المتكرر بـ `If-None-Match` يأخذ `304` بلا جسم. الوسم يتغير مع كل مزامنة غيّرت شيئاً (أو تجري الآن)، ومع كل تعديل إداري على الأقسام أو التبويبات أو التصحيحات أو الإعدادات، وعند انتهاء أي إخفاء مؤقت، ومع كل ساعة (شارة «جديد» تُحسب من الوقت). *(تفصيل T045 باعتماد المالك: يُحسب من الجداول الموجودة باستعلام واحد صغير ويُحفظ ثانيتين؛ لذلك **كل تعديل إداري يكتب `updated_at`** في صفه)* |
| البحث، التشغيل، الإدارة، كل `POST` | `Cache-Control: no-store` |
| `/img/*` | `Cache-Control: public, max-age=604800` (والوسم `?t=` يكسره عند تغيّر الصورة) |
| `/assets/*` من بناء الواجهة | `public, max-age=31536000, immutable` |

### 1.5 رؤوس عامة في كل رد من الخلفية

- `X-Sa7-Build`: رمز النسخة المنشورة (أول 7 أحرف من الـ commit). انظر ع5.
- `X-Request-Id`: رقم الطلب في سجلات الخلفية، للتشخيص.

### 1.6 حدود الطلبات

حدود في ذاكرة الخلفية لكل عنوان، والزائد يأخذ `429 RATE_LIMITED` مع `Retry-After`:

| المسار | الحد |
|---|---|
| `POST /api/play/*` | 30 في الدقيقة |
| `GET /api/search` | 120 في الدقيقة |
| بقية `/api/*` للمشترك | 300 في الدقيقة |
| `POST /api/requests` و`POST /api/reports` | الحد اليومي من الإعدادات، والزائد **يُتجاهل بصمت** بنفس رد النجاح |
| `POST /api/admin/login` | قفل الحساب (§6.1) |

### 1.7 وضع الصيانة

عند `maintenance.enabled`:

- Nginx يعرض `maintenance.html` (نص المدير) لكل الصفحات و`/s/` و`/dl/`، ولـ `/live/` إلا إن كان `maintenance.live_exempt`.
- `/api/*` للمشترك يرد `503 MAINTENANCE`، عدا `GET /api/health` دائماً، و`GET /api/live/channels` عند استثناء البث.
- `/api/admin/*` و`/admin` يعملان كالعادة (FR-304).

**قرارات T072** (اعتمدها المالك 2026-12-02، ويثبّتها `admin-maintenance.test.ts` و`tests/integration/maintenance.test.ts`):

| # | القرار |
|---|---|
| ص1 | `maintenance.message` من 1 إلى 300 حرف، والأسطر مسموحة (`\n`). تظهر بأسطرها في صفحة الصيانة (`<br>`) وفي `error.message` لرد `503 MAINTENANCE`. |
| ص2 | البث المباشر يبقى يعمل أثناء الصيانة افتراضياً (`maintenance.live_exempt = true`)؛ إيقافه اختيار المدير، ويكتب `data\maintenance-live.flag`. |
| ص3 | الخلفية تكتب ملفات الصيانة من القاعدة عند كل تشغيل، وداخل معاملة كل حفظ، وتعيدها من القاعدة إن أُلغي الحفظ. الإيقاف الصحيح من اللوحة لا بحذف الملف يدوياً. |

الملفات في `<root>\data\`: `maintenance.flag` (موجود ما دامت مفعّلة)، و`maintenance-live.flag` (مفعّلة والبث غير مستثنى)، و`maintenance.html` (الصفحة المدمجة `frontend/dist/maintenance.html` مع الرسالة في الفقرة المعلّمة `data-sa7-message`، والنص محمي من HTML). لا يُعاد تحميل Nginx. `GET /api/admin/me` يضيف `maintenance: boolean`.

---

## 2. الأنواع المشتركة

### `TitleCard` — بطاقة البوستر في أي صف أو نتيجة بحث

```json
{
  "id": "4f1c0e7a9b2d4c55a1e3f0b6c7d8e9f0",
  "kind": "movie",
  "name": "عائلة زيزي",
  "year": 1963,
  "rating": 7.9,
  "sectionId": 3,
  "posterTag": "8c1f…",
  "badges": { "quality": "720p", "lang": null, "isNew": false, "needsVlc": true },
  "seasonCount": null,
  "episodeCount": null
}
```

- `kind`: `movie` | `series` | `video` | `audio`.
- `posterTag`: `null` إن لم تكن للعمل صورة، والواجهة تعرض بديلاً باسم العمل.
- رابط الصورة تبنيه الواجهة: `/img/{id}/Primary/{w}?t={posterTag}` (§5.6).
- `badges.lang` محسوبة بالترتيب في `data-model.md` (المدير ← القسم ← الملف).

### `TitleDetail` — صفحة العمل

`TitleCard` ومعه:

```json
{
  "originalTitle": null,
  "overview": "…",
  "genres": [{ "id": 4, "label": "كوميدي" }],
  "runtimeS": 6120,
  "officialRating": null,
  "premiereDate": "1963-01-01",
  "backdropTag": null,
  "section": { "id": 3, "name": "الأفلام العربية" },
  "files": [ /* FileInfo — للفيلم والمقطع والصوت؛ [] للمسلسل */ ],
  "seasons": [ /* SeasonInfo — للمسلسل؛ [] لغيره */ ],
  "album": null,
  "artist": null
}
```

### `FileInfo`

```json
{
  "sourceId": "4f1c0e7a9b2d4c55a1e3f0b6c7d8e9f0",
  "quality": "720p",
  "container": "rm",
  "sizeBytes": 734003200,
  "durationS": 6120,
  "compat": "vlc",
  "highBitrate": false,
  "audio": [{ "index": 1, "lang": "ara", "label": "العربية" }],
  "subtitles": [{ "index": 2, "lang": "ara", "label": "العربية", "text": true }]
}
```

`highBitrate` = بتريت الملف أكبر من `stream.rate_max_kbps` بعد قسمته على المعامل، أي أن السقف لا يكفي للمشاهدة بلا تقطيع (FR-108). لا يُرسل للواجهة مسار الملف ولا اسمه.

### `SeasonInfo` و `EpisodeInfo`

```json
{ "id": "…", "name": "الموسم 1", "number": 1, "episodeCount": 30, "posterTag": "…" }
```

```json
{
  "id": "…", "titleId": "…", "seasonId": "…",
  "seasonNumber": 1, "number": 4, "numberEnd": null,
  "name": "الحلقة 4", "overview": null, "runtimeS": 2580, "imageTag": null,
  "quality": "720p", "compat": "remux", "highBitrate": false
}
```

### `Caps` — ما يعلنه متصفح الجهاز (FR-101)

ترسله الواجهة مع كل طلب تشغيل. المفردات بأسماء Jellyfin للترميزات (أحرف صغيرة). طريقة الاكتشاف في T052.

```json
{
  "containers": ["mp4", "m4v", "mov", "webm"],
  "video": ["h264", "hevc"],
  "audio": ["aac", "mp3", "opus", "flac"],
  "hls": "mse",
  "device": "android"
}
```

- `hls`: `native` (Safari) | `mse` (يُشغَّل بـ hls.js) | `none`.
- `device`: `android` | `ios` | `desktop` | `other`. الخلفية تتحقق منه مقابل User-Agent، وتعتمد ما تستنتجه هي إن اختلفا.

---

## 3. واجهة المشترك

كل مسار يذكر المهمة التي تبنيه والمتطلب الذي يخدمه.

### 3.1 `GET /api/health` — T026

```json
{
  "status": "ok",
  "build": "a1b2c3d",
  "time": "2026-12-01T18:30:00Z",
  "db": "ok",
  "jellyfin": "ok",
  "nas": "ok",
  "catalog": { "titles": 1244, "lastSyncAt": "…", "lastFullSyncAt": "…", "syncRunning": false }
}
```

- `status`: `ok` | `degraded` (Jellyfin أو الـ NAS لا يستجيب، والتصفح يعمل) | `down` (القاعدة لا تُقرأ). الرد `200` في الحالتين الأوليين و`503` في الثالثة.
- لا يحتاج دخولاً. الطلب من خارج السيرفر يأخذ `status` و`build` و`time` فقط؛ بقية الحقول للطلب من `127.0.0.1` (سكربتات التحقق والنشر).
- يُستثنى من وضع الصيانة.

### 3.2 `GET /api/home` — T045 · FR-002

صفحة واحدة بطلب واحد (SC-001).

```json
{
  "announcements": [ /* Announcement — من US7؛ [] قبلها */ ],
  "matches": null,
  "trending": null,
  "suggestEnabled": false,
  "rows": [
    { "section": { "id": 3, "name": "الأفلام العربية", "kind": "movies" }, "items": [ /* TitleCard × 20 */ ] }
  ]
}
```

- `rows`: الأقسام النشطة التي `home_row = 1` بترتيب المدير، وفي كل صف أحدث 20 عملاً. القسم الذي ليس فيه عمل ظاهر لا يأخذ صفاً *(اعتُمد مع T045)*.
- `matches` و`trending` تبقى `null` حتى تُبنى قصصها (US8، US9) أو إن كانت مخفية أو تحت الحد الأدنى.
- «أكمل المشاهدة» من الجهاز نفسه: الواجهة تطلب بطاقاتها من §3.6.

### 3.3 `GET /api/sections` — T045 · FR-1602

```json
{
  "tabs": [{ "id": 1, "name": "أفلام", "icon": "film", "sectionIds": [3, 7, 2] }],
  "sections": [{ "id": 3, "name": "الأفلام العربية", "icon": null, "kind": "movies", "tabId": 1, "itemCount": 1244 }]
}
```

الأقسام النشطة فقط، والتبويبات الظاهرة غير الفارغة فقط.

### 3.4 `GET /api/sections/{id}/items` — T045 · FR-004

| المعامل | القيم | الافتراضي |
|---|---|---|
| `sort` | `added` \| `name` \| `year` \| `rating` | `added` |
| `order` | `desc` \| `asc` | `desc` (و`asc` لـ `name`) |
| `genre` | رقم تصنيف | — |
| `offset`، `limit` | §1.1. `limit` فوق 100 يُقص إلى 100 بلا خطأ *(اعتُمد مع T045)* | 0، 40 |

الرد: `{ "section": {…}, "items": [TitleCard], "total": 1244, "nextOffset": 40 }`.
الأخطاء: `404 NOT_FOUND` لقسم غير موجود أو غير نشط. `400 BAD_REQUEST` لقيمة `sort` غير معروفة.

### 3.5 `GET /api/titles/{id}` — T045 · FR-004

الرد `TitleDetail`. الأخطاء: `404 NOT_FOUND` إن لم يوجد أو كان مخفياً (قسمه غير نشط، أو أخفاه المدير).

### 3.6 `GET /api/titles?ids=…` — T045 · FR-501، FR-502

بطاقات عدة أعمال بطلب واحد، لـ «أكمل المشاهدة» والمفضلة المحفوظتين على الجهاز.

- `ids`: حتى 60 معرّفاً بفواصل، وأكثر من ذلك `400 BAD_REQUEST` *(اعتُمد مع T045)*. معرّف الحلقة مقبول ويُعاد بطاقة مسلسلها، مرة واحدة ولو طُلبت عدة حلقات منه. البطاقات بترتيب الطلب.
- الرد: `{ "items": [TitleCard], "missing": ["…"] }`. `missing` ما لم يعد موجوداً أو صار مخفياً، والواجهة تحذفه من الجهاز بهدوء.

### 3.7 `GET /api/seasons/{id}/episodes` — T045 · FR-004

```json
{ "season": { /* SeasonInfo */ }, "titleId": "…", "items": [ /* EpisodeInfo */ ] }
```

كل حلقات الموسم مرتبة بـ `sort_key` (لا ترقيم؛ أكبر موسم متوقع بضع مئات).

### 3.8 `GET /api/search?q=…` — T046 · FR-003، SC-010

| المعامل | القيد |
|---|---|
| `q` | 1–60 حرفاً بعد التطبيع. حرف واحد يبحث بالبادئة فقط. |
| `limit` | 1–50، الافتراضي 24 |

الرد: `{ "q": "كوميديا", "items": [TitleCard], "total": 37, "tookMs": 4 }`.
`q` فارغ بعد التطبيع ← `{ "items": [], "total": 0 }` بلا خطأ. الخوارزمية في `data-model.md` (البحث).

### 3.9 `POST /api/play/{id}` — T042 · FR-101 إلى FR-108

`{id}` هو العنصر القابل للتشغيل: الفيلم، أو الحلقة، أو المقطع، أو الملف الصوتي. ليس المسلسل.

**الطلب**:

```json
{
  "sourceId": null,
  "caps": { /* Caps */ },
  "prefer": "auto",
  "audioIndex": null,
  "subtitleIndex": null,
  "startS": 0
}
```

- `sourceId`: نسخة بعينها؛ `null` = الأولى.
- `prefer`: `auto` | `external`. الثانية لزر «افتح في VLC» ولتفضيل المشترك المحفوظ (FR-106).
- `audioIndex`: مسار الصوت الذي اختاره المشترك؛ `null` = الافتراضي في الملف. اختيار مسار غير الافتراضي يحتاج المسار ب (السبب `audio_track`)، لأن المتصفح يشغّل المسار الافتراضي للملف فقط. *(اعتُمد مع T035)*
- `subtitleIndex`: الترجمة التي اختارها المشترك. إن كانت صورية يذهب العمل للمسار ج (FR-107). `-1` = بلا ترجمة. `null` = اختيار تلقائي *(اعتُمد مع T035)*:
  - الصوت غير عربي: أفضل ترجمة عربية (النصية قبل الصورية، ثم الافتراضية ثم الإجبارية، ثم ترتيب الملف).
  - الصوت عربي، أو لا ترجمة عربية: ترجمة «إجبارية» (forced) إن وُجدت، وإلا بلا ترجمة.
  - الترجمة المختارة تلقائياً تُعامل كالمختارة يدوياً: إن كانت صورية يذهب العمل للمسار ج.
  - رقم مسار ليس في الملف (اختيار قديم محفوظ على الجوال) يُعامل كـ `null`، وكذلك في `audioIndex`.

**الرد `200`**:

```json
{
  "playId": "AWgKCUMDaw5gCQAB4kAAAQ.b0eqrQ4HSWBvQaJrDv8yHg",
  "route": "b",
  "reasons": ["container", "audio_codec"],
  "item": { "id": "…", "titleId": "…", "name": "عائلة زيزي", "durationS": 6120, "startS": 0 },
  "stream": { "type": "hls", "url": "/s/AWgKCUMD…/index.m3u8", "mime": "application/vnd.apple.mpegurl" },
  "audio": [{ "index": 1, "lang": "ara", "label": "العربية", "selected": true }],
  "subtitles": [{
    "index": 2, "lang": "ara", "label": "العربية", "default": true, "text": true,
    "vtt": "/s/AWgKCUMD…/sub/2.vtt", "srt": "/s/AWgKCUMD…/sub/2.srt"
  }],
  "external": {
    "url": "http://192.168.76.66/s/AWYKCUMD…/عائلة-زيزي.mkv",
    "android": "intent://192.168.76.66/s/AWYKCUMD…/…#Intent;scheme=http;type=video/*;package=org.videolan.vlc;S.title=…;S.subtitles_location=…;S.browser_fallback_url=…;end",
    "ios": "vlc-x-callback://x-callback-url/stream?url=…&sub=…",
    "subtitle": "http://192.168.76.66/s/AWYKCUMD…/sub/2.srt"
  },
  "next": { "id": "…", "name": "الحلقة 5" },
  "warnings": [],
  "expiresAt": "2026-12-02T00:12:00Z"
}
```

| الحقل | المعنى |
|---|---|
| `route` | `a` مباشر في المتصفح، `b` تحويل خفيف عبر HLS، `c` مشغل خارجي |
| `reasons` | لماذا هذا المسار، للتشخيص وللبلاغات: `direct`، `container`، `audio_codec`، `video_codec`، `bit_depth`، `image_subtitles`، `remux_cap`، `remux_disabled`، `prefer_external`، `unknown_streams`، `no_hls`، `audio_track`. ترتيبها ثابت: المشاكل بالترتيب `image_subtitles`، `video_codec`، `bit_depth`، `container`، `audio_codec`، `audio_track`، ثم واحد فقط من `no_hls` أو `remux_disabled` أو `remux_cap` إن منع المسارَ ب |
| `stream.type` | `file` (المساران أ وج) أو `hls` (المسار ب) |
| `external` | موجود دائماً، حتى في المسارين أ وب، لزر «افتح في VLC» (FR-106). الروابط فيه كاملة بالعنوان من رأس `Host` لأن VLC لا يفهم المسارات النسبية. `subtitle` يكون `null` بلا ترجمة نصية. |
| `subtitles` | كل مسارات الترجمة في الملف. `text` = نصية (تُعرض في المتصفح، ولها `vtt` و`srt`)؛ الصورية `text: false` وروابطها `null`، والواجهة تعرضها بعبارة «تفتح في VLC» (FR-107). `default` = الترجمة المختارة (قاعدة الاختيار التلقائي أعلاه). *(`text` اعتُمد مع T042)* |
| `next` | الحلقة التالية بـ `sort_key` ولو في الموسم التالي (FR-601)؛ `null` للفيلم وآخر حلقة |
| `warnings` | `high_bitrate` (FR-108) |

- **المسار ب ينقل H.264 وHEVC فقط**: يعيد Jellyfin تغليف الصورة كما هي، وملفه لا يسمّي غيرهما. فإن احتاج ملف بترميز آخر يشغّله المتصفح (VP9، AV1، VP8) إلى المسار ب بسبب الحاوية أو الصوت أو اختيار مسار صوت، يذهب إلى المسار `c` وأول أسبابه `video_codec`، ولا يُذكر معه `no_hls` ولا `remux_disabled` ولا `remux_cap`. مثال: MKV بـ VP9 وOpus على أندرويد ← `c` [`video_codec`، `container`]؛ وWebM بـ VP9 وOpus يبقى `a` [`direct`]. وHEVC باسمه الآخر `h265` يُعامل كـ `hevc`. *(اعتُمد مع T052)*
- **الأقسام الصوتية** (FR-109) لا تذهب للمسار ب ولا ج إلا بزر VLC: الترميز الذي لا يشغّله المتصفح يحوّله Jellyfin إلى MP3 (إذن `f` بالحقل الإضافي 1، §4.1)، والمسار `a` بالسبب `audio_codec`. *(اعتُمد مع T035)*
- اسم الملف في الرابط (`عائلة-زيزي.mkv`) شكلي: يعطي VLC عنواناً وامتداداً صحيحاً، والخلفية لا تعتمد عليه.
- `S.browser_fallback_url` في رابط أندرويد = `http://<Host>/get-vlc?item=<id العنصر>`: حين لا يجد Chrome تطبيق VLC يفتح صفحة التحميل صفحةً جديدة بلا سجل داخل التطبيق، فيأخذ منها `item` ويعرض زر «شغّل العمل الآن» إلى `/watch/<id>`. *(اعتُمد مع T055)*
- رابط المسار ب يصلح للمتصفح فقط. لذلك في المسار ب يحمل `external` إذن ملف مستقلاً (النوع `f`، لاحظ اختلاف أول الإذن في المثال) يشير إلى الملف الأصلي، لأن VLC يشغّله كما هو.
- **يُسجَّل حدث مشاهدة** (بعد US9) عند كل رد ناجح، مرة لكل جهاز وعمل كل 30 دقيقة.

**الأخطاء**:

| الحالة | الرمز |
|---|---|
| العنصر غير موجود أو مخفي، أو مسلسل لا حلقة | `404 NOT_FOUND` |
| الملف لم يعد على الـ NAS (فحص وجود بمهلة 1.5 ثانية) | `409 FILE_MISSING` |
| الـ NAS لا يستجيب | `503 NAS_DOWN` |
| المسار ب مطلوب وJellyfin لا يستجيب، ولا بديل | `503 JELLYFIN_DOWN` |
| `caps` ناقصة أو بقيم غير معروفة | `422 VALIDATION` |

عند وصول سقف المسار ب لا يحدث خطأ: يذهب الطلب للمسار ج مع السبب `remux_cap` (حالة حدّية في المواصفة).

### 3.10 `POST /api/play/stop` — T043 · FR-103

```json
{ "playId": "AWgKCUMDaw5gCQAB4kAAAQ.b0eqrQ4HSWBvQaJrDv8yHg" }
```

يُرسل بـ `navigator.sendBeacon` عند إغلاق المشغل أو الصفحة. يُنهي جلسة المسار ب في Jellyfin فوراً بدل انتظار المنظِّف. الرد `204` دائماً، حتى لو كانت الجلسة منتهية أو الإذن من مسار آخر.

### 3.11 `GET /api/playlist/{seasonId}.m3u` — T088 · FR-602

| المعامل | المعنى |
|---|---|
| `from` | معرّف الحلقة التي تبدأ منها القائمة (اختياري) |

الرد `200` بنوع `audio/x-mpegurl; charset=utf-8`:

```text
#EXTM3U
#EXTINF:2580,المسلسل - الحلقة 4
http://192.168.76.66/s/AWYK…/المسلسل-ح4.mkv
#EXTINF:2610,المسلسل - الحلقة 5
http://192.168.76.66/s/AWYL…/المسلسل-ح5.mkv
```

كل سطر إذن ملف مستقل (§4)، وصلاحيته تغطي مجموع مدد الحلقات من `from` حتى آخر الموسم مع ساعتين، بحد أقصى 24 ساعة. الأخطاء: `404 NOT_FOUND`.

### 3.12 بقية مسارات المشترك (القصص اللاحقة)

نفس الأعراف. الحقول هنا ملزمة؛ ما يُضاف عند بناء القصة يُضاف لهذا الملف أولاً.

| المسار | المهمة | الطلب | الرد |
|---|---|---|---|
| `GET /api/live/channels` | T079 · FR-1401، FR-1402 | — | `{ "groups": [{id, name}], "channels": [{ "id", "name", "groupId", "logo": "/live-logos/3.webp?v=…" \| null, "url": "/live/live1.m3u8" \| "http://…", "status": "ok" \| "stalled" \| "missing" \| "unknown" }] }` |

*(T079)* القنوات الظاهرة فقط بترتيب المدير، والمجموعات التي فيها قناة ظاهرة بترتيبها. `?v=` في عنوان الشعار يتغير مع تعديل القناة، فلا يبقى الشعار القديم في ذاكرة الجوال (Nginx يحفظ `/live-logos/` يوماً). في الصيانة تبقى القائمة تعمل إلا إن كان `maintenance.live_exempt = false` فتردّ `503 MAINTENANCE` برسالة المدير.

*(T081، قرارات p1–p4 اعتمدها المالك 2026-12-02)* صفحة `/live`: **p1** التبويب المختار يُحفظ في العنوان (`/live?g=<id>`) و«الكل» أول التبويبات؛ القناة بلا مجموعة تظهر في «الكل» فقط. **p2** القناة التي وجدها الفاحص متوقفة تُعلَّم «متوقفة» وتبقى تُفتح (قد تعود قبل النظرة التالية). **p3** القناة بلا شعار تظهر باسمها على خلفية ملوّنة. **p4** الصفحة تطلب القائمة مرة عند الفتح ثم كل دقيقة ما دامت مفتوحة. الضغط على قناة يفتح `/live/<id>` (المشغل، T082).
| `POST /api/events/view` | T104 | `{ "kind": "live", "channelId": 2 }` | `204`. لمشاهدات البث في الإحصاءات فقط؛ مشاهدات الأعمال تُسجَّل من `POST /api/play`. |
| `GET /api/announcements` | T094 · FR-1301 | — | `{ "items": [{ "id", "kind": "offer" \| "news" \| "maintenance", "text", "link" \| null, "version": "<updated_at>", "dismissible": bool }] }` |
| `POST /api/requests` | T095 · FR-1101، FR-1102 | `{ "title": 1–120 حرفاً, "kind": "movie" \| "series" \| "other", "note": ≤300 \| null }` | `201 { "id", "merged": bool, "status": "new" }`. المطابقات الموجودة تعرضها الواجهة قبل الإرسال من `/api/search`. |
| `GET /api/requests/status?ids=1,2` | T095 · FR-1104 | حتى 50 رقماً | `{ "items": [{ "id", "status", "title": TitleCard \| null }] }` |
| `POST /api/reports` | T096 · FR-1201، FR-1202 | `{ "itemId", "kind": "no_audio" \| "subtitles" \| "not_playing" \| "stutter" \| "wrong_file" \| "other", "note": ≤500 \| null, "route": "a" \| "b" \| "c" \| null, "sourceId": … \| null, "positionS": … \| null }` | `201 { "id" }`. الخلفية ترفق الحاوية والترميزات ونوع الجهاز بنفسها. |
| `GET /api/matches/today` | T100 · FR-401، FR-402 | — | `{ "hidden": bool, "updatedAt", "stale": bool, "matches": [{ "id", "competition", "home", "away", "kickoff": "…Z", "kickoffLocal": "21:45", "status": "scheduled" \| "live" \| "finished" \| "postponed" \| "cancelled", "score": { "home", "away" } \| null, "channelId" \| null }] }` |
| `GET /api/trending` | T105 · FR-801، FR-802 | — | `{ "items": [TitleCard + "devices": n] }`؛ `[]` تحت الحد الأدنى |
| `GET /api/suggest/options` | T107 · FR-901 | — | `{ "genres": [{ "id", "label", "count" }], "sections": [{ "id", "name", "count" }] }` |
| `GET /api/suggest` | T107 · FR-901، FR-902 | `?genre=` أو `?section=`، و`exclude=` حتى 50 معرّفاً | `{ "item": TitleCard \| null, "poolSize": n }` |
| `GET /api/downloads` | T111 · FR-1501 | `?root=&dir=&offset=&limit=` | `{ "roots": [{id, name}], "path": [{ "id", "name" }], "dirs": [{ "id", "name", "fileCount", "totalBytes" }], "files": [{ "id", "name", "sizeBytes", "modified", "url": "/dl/<grant>/<name>" }], "total", "nextOffset" }` |
| `GET /api/downloads/search?q=` | T111 · FR-1501 | — | `{ "items": [نفس شكل الملف + "dir": "ألعاب/أكشن"] }` |
| `GET /api/vlc` | T055 · FR-1502 | — | `{ "available": bool, "version": "3.7.1" \| null, "sizeBytes" \| null, "url": "/apps/VLC-Android-3.7.1-arm64-v8a.apk" \| null, "files": [{ "abi": "arm64-v8a" \| "armeabi-v7a" \| "x86_64" \| "x86" \| null, "version", "sizeBytes", "url" }] }`. يقرأ `<root>/data/apps` (ما يقدّمه Nginx على `/apps/`). موقع VLC ينشر ملفاً لكل نوع معالج: `files` الأحدث من كل نوع (`arm64-v8a` ثم `armeabi-v7a` ثم غيرهما)، والحقول الأولى تصف الملف المقدَّم أولاً (64-بت إن وُجد). ملف أُعيدت تسميته يُقبل إن حمل اسمه VLC و`.apk`؛ والملف الفارغ والمجلد يُهملان. `Cache-Control: no-cache`، ونظرة واحدة للمجلد كل 30 ثانية، ويعمل في وضع الصيانة. *(اعتُمد مع T055)* |

روابط التنزيل في الردود أذونات جاهزة (§4) صالحة 6 ساعات لعنوان الطالب.

---

## 4. الأذونات الموقّعة (FR-203، T039)

الإذن نص في الرابط يثبت أن الخلفية سمحت لهذا العنوان بهذا الملف حتى وقت محدد. **لا يُحفظ في القاعدة**؛ التحقق بالتوقيع وحده.

### 4.1 الصيغة (الإصدار 1)

```text
<payload base64url>.<signature base64url>      ← 22 + 1 + 22 = 45 حرفاً
```

`payload` = 16 بايت:

| البايت | الحقل | القيم |
|---|---|---|
| 0 | الإصدار | `1` |
| 1 | النوع | `f` ملف فيديو أو صوت · `h` جلسة HLS · `d` ملف تنزيل |
| 2–5 | عنوان IPv4 للمشترك | |
| 6–9 | الانتهاء | ثوانٍ UTC، عدد صحيح بلا إشارة (big-endian) |
| 10–13 | المعرّف | `f`، `h`: `media_files.id` · `d`: `download_files.id` (big-endian) |
| 14–15 | إضافي | `f`: 0 ملف كما هو، 1 تحويل صوت إلى MP3 (أقسام الصوت غير المتوافقة) · `h`: رقم جلسة المسار ب · `d`: 0 (big-endian) |

`signature` = أول 16 بايت من `HMAC-SHA256(SA7_GRANT_SECRET, payload)`. المقارنة بـ `timingSafeEqual`.

### 4.2 الصلاحية

| النوع | المدة |
|---|---|
| `f`، `h` | مدة العمل × 2 + نصف ساعة، بين 3 و12 ساعة؛ 6 ساعات إن كانت المدة مجهولة |
| `f` داخل قائمة موسم | مجموع مدد الحلقات المتبقية + ساعتان، بحد أقصى 24 ساعة |
| `d` | 6 ساعات |

تغيّر عنوان المشترك أثناء المشاهدة يُبطل الإذن (حالة حدّية في المواصفة). المتصفح يطلب إذناً جديداً وحده عند `403`؛ وفي VLC يعيد المشترك الضغط على «تشغيل».

تغيير `SA7_GRANT_SECRET` يُبطل كل الأذونات القائمة فوراً، وهو إجراء الطوارئ إن تسرب.

---

## 5. البث: المشغل ← Nginx ← الخلفية

### 5.1 المسارات العامة

| المسار | يمر على الخلفية؟ | الوظيفة |
|---|---|---|
| `GET /s/{grant}/{name}` | نعم | الملف نفسه (المساران أ وج، والصوت) |
| `GET /s/{grant}/index.m3u8` | نعم، وترد هي بالقائمة | قائمة HLS للمسار ب، معاد كتابتها |
| `GET /s/{grant}/hls/{segment}` | نعم | مقطع HLS للمسار ب |
| `GET /s/{grant}/sub/{index}.{vtt\|srt}` | نعم | ترجمة نصية بصيغة المتصفح أو VLC |
| `GET /dl/{grant}/{name}` | نعم | ملف من مركز التحميل |
| `GET /img/{id}/{type}/{w}?t=` | لا، Nginx ← Jellyfin مع تخزين مؤقت | الصور |
| `GET /live/{file}` | لا، Nginx من القرص | البث المباشر، `.m3u8` و`.ts` فقط |
| `GET /apps/{file}` | لا، Nginx من القرص | ملف VLC للأندرويد |

`HEAD` مقبول حيث يُقبل `GET`.

### 5.2 التحقق في `/s/` و`/dl/` (T041، T060)

بالترتيب، وأول فشل يوقف الطلب ويُسجَّل في `blocked_log` بالسبب المذكور:

| # | الفحص | الرد عند الفشل | `blocked_log.reason` |
|---|---|---|---|
| 1 | الإذن يُقرأ والتوقيع صحيح والنوع مناسب للمسار: `f` للملف، `h` للقائمة والمقاطع، `f` أو `h` للترجمة، `d` للتنزيل | `403` | `bad_grant` |
| 2 | لم ينتهِ | `410` | `expired` |
| 3 | عنوان الطالب = عنوان الإذن | `403` | `ip_mismatch` |
| 4 | User-Agent ليس في `stream.blocked_agents` | `403` | `blocked_agent` |
| 5 | الصيانة غير مفعّلة | `503` | `maintenance` |
| 6 | الملف موجود في القاعدة (وللمسار ب: الجلسة حية ولنفس العنوان والملف) | `404` | `not_found` |

جسم الرد عند الرفض نص قصير بلا تفاصيل (`text/plain`). المشغلات لا تعرضه، والمتصفح يعرف السبب من رمز الحالة.

الهدف: الفحوص 1–5 في الذاكرة، و6 قراءة واحدة بالمفتاح الأساسي، فيبقى الطلب كله تحت 20 مللي ثانية (هدف الخطة).

### 5.3 رد النجاح: إعادة توجيه داخلية

الخلفية ترد `200` بجسم فارغ ورؤوس، وNginx يكمل الطلب من المسار الداخلي:

| الرأس | القيمة | ملاحظة |
|---|---|---|
| `X-Accel-Redirect` | المسار الداخلي، كل جزء فيه مرمَّز بـ percent-encoding (UTF-8) | **مؤكد من شيفرة Nginx**: يفك الترميز قبل إعادة التوجيه، ويرفض أي `/../`. فالأسماء العربية تُرسل مرمَّزة. |
| `X-Accel-Limit-Rate` | بايت/ث، عدد صحيح؛ `0` = بلا سقف | يُحسب في §5.4 |
| `X-Sa7-Burst` | بايت | الدفعة الأولى بلا سقف لهذا الطلب (§5.4) |
| `Content-Type` | **إلزامي**، من جدول الحاويات أدناه | في `/_nas/` و`/_dlr/` يُبقي Nginx نوع المحتوى الذي ترسله الخلفية ولا يستبدله بنوع الملف. لو تُرك فارغاً أو ترك إطار الخلفية قيمته الافتراضية (`text/plain`) لرفض المتصفح الفيديو. **أما في `/_jf/` فالنوع نوع Jellyfin** (`proxy_pass` يعتمد نوع الخادم الذي خلفه)، وهو صحيح لما يرسله: `text/vtt` و`application/x-subrip` و`audio/mpeg` ونوع الحاوية. *(اكتُشف واختُبر في T041، `tests/integration/stream.test.ts`)* |
| `Content-Disposition` | للتنزيلات فقط: `attachment; filename*=UTF-8''<الاسم مرمَّزاً>` | |
| `Cache-Control` | `private` | |

**المسارات الداخلية** (`internal` في Nginx، لا تُطلب من الخارج):

| المسار | المصدر | يُستخدم لـ | حد الاتصالات |
|---|---|---|---|
| `/_nas/{share}/{path}` | `alias "//192.168.50.233/{share}/"` | الملفات التي لها `nas_path` | `sa7_stream` بقيمة `stream.conn_per_client` |
| `/_jf/{jellyfin path}?{query}` | `proxy_pass` إلى `127.0.0.1:8096` مع رأس `Authorization` من `sa7-secrets.conf` | المسار ب، الترجمة، الصوت المحوَّل، وأي ملف بلا `nas_path` (`/Videos/{item}/stream?static=true&mediaSourceId=…`) | `sa7_stream` |
| `/_dlr/{rootId}/{path}` | `alias` لجذر التنزيل، موقع لكل جذر في `sa7-dynamic-dl.conf` | مركز التحميل | `sa7_dl` بقيمة `dl.conn_per_client` |

**جدول `Content-Type`**: `mp4`/`m4v` ← `video/mp4` · `mkv` ← `video/x-matroska` · `webm` ← `video/webm` · `avi` ← `video/x-msvideo` · `rm`/`rmvb` ← `application/vnd.rn-realmedia` · `flv` ← `video/x-flv` · `mpeg`/`mpg` ← `video/mpeg` · `ts` ← `video/mp2t` · `wmv` ← `video/x-ms-wmv` · `mov` ← `video/quicktime` · `mp3` ← `audio/mpeg` · `m4a`/`aac` ← `audio/mp4` · `vtt` ← `text/vtt; charset=utf-8` · `srt` ← `application/x-subrip; charset=utf-8` · غير ذلك ← `application/octet-stream`.

**قيود على `nginx.conf` (T029) تنتج عن هذا العقد**:

1. `limit_conn` يوضع في المسارات الداخلية **فقط**، لا في `/s/` ولا `/dl/`. شيفرة Nginx تتخطى `limit_conn` في الموقع الداخلي إن كان قد طُبِّق مرة على نفس الطلب، فوضعه في الموقعين يعطّل حد الفيديو المنفصل عن حد التنزيل.
2. المفتاح في المنطقتين `$binary_remote_addr`. متغير «مفتاح العميل» الذي في مسودة الخطة لم يعد لازماً لأن وضع معرّف الجهاز البديل أُلغي بعد نجاح T002.
3. في `/_jf/`: `proxy_ignore_headers X-Accel-Redirect X-Accel-Limit-Rate;` حتى لا يغيّر رد Jellyfin السرعة أو الوجهة، و`proxy_max_temp_file_size 0;`.
4. في المسارات الداخلية الثلاثة: `set $sa7_burst $upstream_http_x_sa7_burst; limit_rate_after $sa7_burst;`. القيمة تُنسخ في مرحلة إعادة الكتابة قبل أن يحل اتصال Jellyfin محل اتصال الخلفية في `/_jf/`.
5. موقع `/_nas/` بتعبير يقبل أسماء المشاركات `[A-Za-z0-9._-]+` فقط، ويرفض غيرها.

**تحقق لازم في T033** (فحص آلي ضمن `verify-foundation.ps1`، قبل بناء US1 فوقه): ملف باسم عربي يُطلب عبر `/s/` ويصل بـ `206` وبصمة مطابقة؛ والسرعة الفعلية تطابق `X-Accel-Limit-Rate`؛ والدفعة الأولى تطابق `X-Sa7-Burst` في `/_nas/` و`/_jf/`. البند الأخير لم تختبره بوابات المرحلة 0. إن لم يعمل `$upstream_http_x_sa7_burst` بعد إعادة التوجيه، يعود `limit_rate_after` رقماً ثابتاً في `sa7-dynamic.conf` ونُبقي حماية §5.4 بخفض الرقم.

### 5.4 السرعة والدفعة الأولى (FR-204، FR-205، T040)

```text
rate  = clamp(bitrate_bps / 8 × stream.rate_factor,  rate_min,  rate_max)     ← بايت/ث
        (bitrate مجهول ← rate_max)
burst = stream.burst_kb × 1024   لأول طلب لهذا الإذن، أو لطلب Range يقفز بعيداً عن نهاية الطلب السابق (تقديم)
        0                        لطلب يكمل من حيث انتهى سابقه، أو إن أخذ الإذن 6 دفعات في آخر 60 ثانية
```

- **نهاية الطلب السابق** *(اعتُمد مع T037)*: للطلب المغلق (`bytes=a-b`) هي `b + 1`. للطلب المفتوح (`bytes=a-`، وهو ما ترسله المتصفحات وVLC) لا ترى الخلفية أين توقف، فتُقدَّر بأقصى ما كان يمكن أن يصل: `a + دفعته + السرعة × الثواني منذ بدأ`.
- **الطلب يكمل** إن بدأ بين (بداية السابق − الدفعة) و(نهايته + الدفعة)، وما خرج عن ذلك تقديم. القفزة الأصغر من الدفعة (ثوانٍ قليلة من الفيلم) تشتغل بالسقف، وهو 1.5 ضعف سرعة الفيلم.
- **الحد يعدّ الدفعات لا الطلبات** *(اعتُمد مع T037)*: الآيفون وبعض مشغلات أندرويد تطلب الملف بقطع مغلقة كثيرة في الدقيقة، فعدّ الطلبات كان سيحرمها دفعة التقديم. الحماية نفسها: لا يكسب برنامج أكثر من 6 دفعات في الدقيقة لكل إذن.
- الخلفية تحفظ في الذاكرة آخر طلب ووقت الدفعات لكل إذن (يُنسى بعد 10 دقائق بلا طلب).
- برنامج يقسم الملف لطلبات صغيرة متتالية يأخذ الدفعة مرة واحدة ثم السقف. وبحد 3 اتصالات يبقى إجمالي سحبه ≤ 3 × السقف، أي SC-005، ومعها 6 دفعات في الدقيقة على الأكثر إن قفز في الملف.
- التنزيلات: `rate = dl.rate_kbps × 1024` و`burst = 0`.
- المسار ب: نفس الحساب ببتريت الملف الأصلي.

### 5.5 المسار ب: HLS (T043)

1. عند `POST /api/play` بقرار ب: الخلفية تطلب `POST /Items/{id}/PlaybackInfo` من Jellyfin بملف جهاز ينسخ الفيديو ويحوّل الصوت إلى AAC، ثم **تتبع `TranscodingUrl` كما هو** (R7: نسخة 12.4 لا تصف مسارات HLS في OpenAPI).
   **الطلب والرد** *(اعتُمد في تجربة T058، `2342d80`)*: `EnableDirectPlay=false` و`EnableDirectStream=true` و`EnableTranscoding=true`، وملف الجهاز بلا `DirectPlayProfiles`. لا يبقى لـ Jellyfin إلا التحويل، والصورة تُنسخ كما هي. أما مع `EnableDirectStream=false` فـ Jellyfin 12.4 يرد بملف واحد (`/videos/{id}/stream`، `DirectPlayError`) بدل HLS. والخلفية تقبل `TranscodingUrl` فقط إن انتهى بـ `.m3u8` وكان `TranscodingSubProtocol` إن وُجد `hls`، وترفض غير ذلك فوراً. التحويل الاحتياطي إلى المسار ج عند هذا الرفض مؤجل كتحسين لاحق. تحفظ في الذاكرة جلسة: رقمها، `PlaySessionId`، معرّف العنصر، الاستعلام الأساسي للقائمة **بعد حذف `ApiKey` و`api_key`**، العنوان، وآخر نشاط.
2. `GET /s/{grant}/index.m3u8`: الخلفية تجلب القائمة الرئيسية ثم قائمة الجودة الوحيدة من Jellyfin (بالمفتاح في الرأس)، وترد بقائمة الجودة مباشرة بعد إعادة كتابة كل سطر مقطع إلى `hls/<مسار المقطع>?<مفاتيح المقطع فقط>`. نوع الرد `application/vnd.apple.mpegurl` و`Cache-Control: no-cache`.
3. `GET /s/{grant}/hls/{segment}`: الخلفية تقبل المسار إن طابق `^hls1/[A-Za-z0-9_-]+/\d+\.(ts|mp4|m4s)$`، وتأخذ من استعلام الطالب `runtimeTicks` و`actualSegmentLengthTicks` فقط، وتبني الباقي من الاستعلام المحفوظ في الجلسة. ثم `X-Accel-Redirect: /_jf/videos/{item}/{segment}?{query}`. الجوال لا يستطيع إذاً تغيير أي معامل تحويل.
4. **إنهاء الجلسة**: `POST /api/play/stop`، أو انتهاء الإذن، أو إعادة تشغيل الخلفية. الإنهاء = `DELETE /Videos/ActiveEncodings?deviceId=sa7-portal-backend&playSessionId=…`، وملفات الجلسة المؤقتة يحذفها Jellyfin ثم منظِّف المجلد.
   **التوقف المؤقت** *(اعتُمد مع T043)*: بعد 90 ثانية بلا طلب يُوقَف عمل Jellyfin بنفس الطلب، ولا تُحسب الجلسة في السقف، لكن سجلها يبقى في الخلفية حتى ينتهي الإذن. فإن عاد المشترك بعد إيقاف طويل، يعيد أول طلب مقطع تشغيل Jellyfin من ذلك الموضع بدل خطأ. جلسات ما قبل إعادة تشغيل الخلفية تُنسى، وجوالاتها تطلب `POST /api/play` من جديد.
5. **السقف**: عدد الجلسات الحية < `stream.remux_max_sessions`، وإلا يذهب الطلب للمسار ج.

### 5.6 الصور

`GET /img/{id}/{type}/{w}?t={tag}`

| الجزء | القيم المقبولة |
|---|---|
| `id` | `^[0-9a-f]{32}$` |
| `type` | `Primary` \| `Backdrop` \| `Thumb` \| `Logo` |
| `w` | `120` \| `160` \| `240` \| `320` \| `480` \| `720` \| `1280` |

Nginx وحده يرفض ما عدا ذلك بـ `404`، فلا يمكن ملء التخزين المؤقت بمقاسات عشوائية. الطلب يذهب لـ `/Items/{id}/Images/{type}?maxWidth={w}&quality=80&format=Webp`، والنتيجة تُخبَّأ 30 يوماً. الصورة غير الموجودة `404`، والواجهة تعرض البديل.

### 5.7 البث المباشر

`GET /live/{name}.m3u8` و`GET /live/{name}.ts`، و`name` يطابق `^[\w-]+$`. من المجلد `live.dir` عبر `sa7-dynamic-live.conf`. القائمة `Cache-Control: no-cache`، والمقاطع `max-age=60`. لا حد اتصالات (FR-1406)، ولا مرور على الخلفية. شعارات القنوات `GET /live-logos/{logo_file}` من `data\logos\` (اسم الملف تحدده الخلفية عند الرفع: رقم القناة وامتداد الصورة).

---

## 6. واجهة الإدارة `/api/admin/*`

- **الوصول**: Nginx يسمح لـ `127.0.0.1` فقط (B3)، والخلفية تتحقق من نفس الشرط مرة ثانية (دفاع مزدوج). الطلب من غيره `403 FORBIDDEN`.
- **الجلسة**: كوكي `sa7_admin` (`HttpOnly`، `SameSite=Strict`، `Path=/`). بلا `Secure` لأن البوابة بلا HTTPS.
- **الحماية من الطلبات المزورة**: كل طلب يغيّر شيئاً (`POST`، `PUT`، `DELETE`) يحمل الرأس `X-Sa7-Admin: 1`، وإلا `403 FORBIDDEN`. صفحة من موقع آخر لا تستطيع إضافة رأس مخصص دون إذن صريح.
- غير المسجل يأخذ `401 UNAUTHORIZED` على كل مسار عدا `login`.

### 6.1 الدخول — T067 · FR-010

| المسار | الطلب | الرد |
|---|---|---|
| `POST /api/admin/login` | `{ "username", "password" }` | `200 { "username" }` + الكوكي. `401 BAD_CREDENTIALS` (رسالة واحدة للاسم أو الكلمة الخاطئين). `423 LOCKED` مع `Retry-After` بعد 5 محاولات فاشلة (القفل 15 دقيقة). |
| `POST /api/admin/logout` | — | `204` |
| `GET /api/admin/me` | — | `{ "username", "alerts": { "reports": 0, "requests": 0, "channelsDown": 0, "pendingSections": 1 } }`. العدادات لرأس اللوحة (T097)؛ ما لم تُبنَ قصته بعد يبقى `0`. `channelsDown` (T080): عدد القنوات التي توقفت ولم يقل المدير بعدُ إنه اطّلع عليها. |

**قرارات T067** (اعتُمدت 2026-12-02، ويثبّتها `backend/tests/unit/admin-auth.test.ts`):

| # | القرار |
|---|---|
| د1 | المحاولة الخاطئة الخامسة تُرد مباشرة بـ`423 LOCKED` مع `Retry-After: 900`. أثناء القفل لا تُفحص الكلمة أصلاً. الدخول الناجح يصفّر العداد. |
| د2 | كلمة المرور 10–200 حرف (تُعدّ الحروف لا البايتات)، بلا حروف تحكم، وتُطبَّع NFC قبل التجزئة. اسم المستخدم 3–32 من `A-Z a-z 0-9 . _ -`، ولا يفرّق بين الكبير والصغير. |
| د3 | الوصول من `127.0.0.1` فقط كما في B3. على السيرفر تُفتح اللوحة بـ`http://127.0.0.1:8088/admin` (وبعد T078 `http://127.0.0.1/admin`). عنوان السيرفر `192.168.76.66` من متصفح السيرفر نفسه يُرفض، لأن جهازاً على شبكة المشتركين قد ينتحله. |
| د4 | `set-password` يسأل مرتين بلا إظهار، ويرفض العمل خارج نافذة طرفية. تغيير الكلمة يفك القفل ويُخرج كل الجلسات. `--stdin` للاختبارات فقط. |

جسم طلب الدخول غير `{ username, password }` (حقل ناقص أو زائد) ← `422 VALIDATION` ولا يُحسب محاولة.

### 6.2 الأقسام والتبويبات — T069 · FR-1601، FR-1602، FR-1605

| المسار | الطلب | الرد والأخطاء |
|---|---|---|
| `GET /api/admin/sections` | — | `{ "tabs": [{ id, name, icon, visible, sortOrder }], "sections": [{ id, jfName, displayName, icon, kind, tabId, sortOrder, status, langBadge, homeRow, trendingExcluded, itemCount, collectionType, lastSyncedAt }] }` بكل الحالات |
| `PUT /api/admin/sections/{id}` | أي مجموعة من: `displayName` (≤60 \| null)، `icon`، `kind`، `tabId`، `status` (`active` \| `hidden`)، `langBadge` (`subbed` \| `dubbed` \| `none` \| null)، `homeRow`، `trendingExcluded` | `200` القسم بعد التعديل. `422 VALIDATION`. `409 CONFLICT` لتفعيل قسم `gone`. |
| `PUT /api/admin/sections/order` | `{ "tabs": [{ "id": 1, "sectionIds": [3, 7, 2] }] }` نتيجة السحب كاملة | `200`. يُطبَّق في معاملة واحدة. `422` إن تكرر قسم أو نقص. |
| `POST /api/admin/tabs` | `{ "name", "icon" }` | `201` |
| `PUT /api/admin/tabs/{id}` | `{ "name", "icon", "visible" }` | `200` |
| `PUT /api/admin/tabs/order` | `{ "ids": [2, 1, 3] }` | `200` |
| `DELETE /api/admin/tabs/{id}` | — | `204`. `409 CONFLICT` إن كان فيه أقسام. |

لا يوجد أي مسار يكتب على الـ NAS أو على مكتبات Jellyfin (FR-1605).

**قرارات T069** (اعتمدها المالك 2026-12-02، ويثبّتها `backend/tests/unit/admin-sections.test.ts`):

| # | القرار |
|---|---|
| ق1 | `sections.sort_order` تسلسل واحد لكل الأقسام: تبويباً تبويباً بترتيب التبويبات، ثم الأقسام بلا تبويب في الآخر. يُعاد كتابته بعد كل تغيير ترتيب (أقسام أو تبويبات)، فترتيب التبويبات يغيّر ترتيب صفوف الرئيسية أيضاً. `PUT sections/order` يقبل `"id": null` لمجموعة «بلا تبويب». |
| ق2 | القسم المنقول إلى تبويب آخر بـ`PUT sections/{id}` يذهب إلى آخر ذلك التبويب. والمكتبة الجديدة من المزامنة في آخر الترتيب. |
| ق3 | الأيقونات 12 اسماً ثابتاً: `film`، `tv`، `sparkles`، `music`، `mic`، `star`، `globe`، `kids`، `theater`، `book`، `ball`، `heart` (`backend/src/admin/sections.ts` و`frontend/src/lib/sectionIcons.tsx`، واختبار يقارن القائمتين). |
| ق4 | `displayName` يُقص ويُطبَّع NFC، حتى 60 حرفاً، بلا حروف تحكم، والفارغ يساوي `null` (اسم Jellyfin). اسم التبويب 1–30 حرفاً ولا يتكرر. `409 CONFLICT` لتغيير حالة قسم `gone` فقط، وبقية حقوله تتغير. حذف التبويب يُرفض إن كان فيه أي قسم بأي حالة، مع `details.sections`. |

بصمة الكاش (§1.4) تشمل كل حقل ظاهر من `sections` و`tabs`، فأي تعديل من الإدارة يصل للجوال خلال ثانيتين.

### 6.3 تحديث المكتبة والمزامنة — T073 · FR-1603

| المسار | الطلب | الرد |
|---|---|---|
| `POST /api/admin/scan` | `{ "sectionId": 3 }` أو `{}` للكل | `202 { "runId" }`. يشغّل فحص Jellyfin بالمفتاح الإداري (`POST /Items/{id}/Refresh` للقسم، أو `POST /Library/Refresh` للكل)، ثم مزامنة الفهرس تلقائياً عند انتهائه. `409 CONFLICT` إن كان فحص جارياً. `503 JELLYFIN_DOWN`. |
| `POST /api/admin/sync` | `{ "full": true }` | `202 { "runId" }`. مزامنة الفهرس من Jellyfin دون فحص الملفات. |
| `GET /api/admin/scan` | — | `{ "running": { "runId", "kind", "progress", "startedAt" } \| null, "last": { "scanAt", "syncAt", "fullSyncAt", "status", "message" }, "runs": [آخر 20 من sync_runs] }`. اللوحة تسأل كل 3 ثوانٍ أثناء الفحص. |

**قرارات T073** (اعتمدها المالك 2026-12-02، ويثبّتها `backend/tests/unit/admin-scan.test.ts`):

| # | القرار |
|---|---|
| ت1 | بعد فحص كل المكتبات مزامنة `full` (المزامنة السريعة لا ترى المحذوف)، وبعد فحص مكتبة واحدة مزامنة `section` لها. إن كانت مزامنة أخرى جارية تنتظر انتهاءها (حتى 30 دقيقة). |
| ت2 | فحص لم يكتمل لا تتبعه مزامنة: Jellyfin لم يرد أكثر من 10 دقائق، أو عاد والمهمة متوقفة، أو أنهاها بغير `Completed`، أو لم يبدأها خلال 15 ثانية، أو تجاوز 12 ساعة. يُسجَّل `failed` مع السبب، والمزامنة اليدوية متاحة. |
| ت3 | تقدم فحص الكل من مهمة `RefreshLibrary` (`/ScheduledTasks`)، وتقدم فحص مكتبة من `RefreshStatus`/`RefreshProgress` في `/Library/VirtualFolders`. فحص مكتبة انتهى قبل أول نظرة يُعدّ ناجحاً بعد 15 ثانية. |
| ت4 | `POST /api/admin/sync` بلا `full` مزامنة سريعة (`incremental`)؛ الكاملة بـ`{ "full": true }`. |

رفض البدء: فحص جارٍ من اللوحة، أو مهمة Jellyfin تعمل وقد بدأها غيرها (`409` مع نسبتها)، أو قسم `gone` (`409`)؛ قسم غير موجود `404`؛ لا مفتاح إداري أو Jellyfin لا يرد `503 JELLYFIN_DOWN`. لا يُسجَّل في `sync_runs` شيء عند الرفض. `running` يضيف `phase` (`scan` أو `sync`) و`sectionId`، و`runs` تضيف اسم القسم.

### 6.4 الحماية والسرعة والصيانة — T070، T071، T072 · FR-301 إلى FR-304

| المسار | الطلب | الرد |
|---|---|---|
| `GET /api/admin/settings` | — | `{ "values": { "<key>": value }, "meta": { "<key>": { "default", "min", "max", "unit", "reload": bool } } }` من سجل الإعدادات في `data-model.md` |
| `PUT /api/admin/settings` | `{ "changes": { "stream.conn_per_client": 4, "stream.rate_max_kbps": 1536 } }` | انظر الخطوات أدناه |
| `GET /api/admin/settings/audit` | `?limit=50` | `{ "items": [{ changedAt, key, oldValue, newValue, result, message }] }` |

**خطوات `PUT /api/admin/settings`** (ت7):

1. فحص كل مفتاح ونوعه ونطاقه. أي خطأ ← `422 VALIDATION` مع `details: { "<key>": "سبب" }`، ولا يُحفظ شيء، ويُسجَّل `rejected`.
2. حفظ القيم في `settings` داخل معاملة.
3. إن كان بينها ما يحتاج Nginx: توليد الملف المعني، نسخة احتياطية، `nginx -t`. **إن فشل**: إرجاع الملف السابق، التراجع عن المعاملة، تسجيل `rolled_back`، والرد `422 NGINX_REJECTED` مع `details.output` (مخرجات `nginx -t`). لا إعادة تحميل.
4. إن نجح: `nginx -s reload`.
5. تحديث النسخة المخبأة في الذاكرة، وكتابة ملفات الصيانة إن تغيرت مفاتيحها، وتسجيل `applied`.
6. الرد `200 { "applied": ["…"], "reloaded": true, "values": {…} }`.

الصيانة جزء من نفس المسار (`maintenance.enabled` و`maintenance.message` و`maintenance.live_exempt`)، وتسري خلال ثانية بلا إعادة تحميل.

التفعيل والإيقاف عبر هذا المسار نفسه بمفاتيح `maintenance.*` (قرارات T072 في §1.7).

**قرارات T070** (اعتمدها المالك 2026-12-02، ويثبّتها `admin-protection.test.ts` و`settings-registry.test.ts`):

| # | القرار |
|---|---|
| ح1 | `stream.rate_min_kbps` لا يكون أعلى من `stream.rate_max_kbps`، محسوباً مع القيم المحفوظة. الخطأ على مفتاح الحد الأدنى. |
| ح2 | `stream.rate_factor` (و`suggest.min_rating`) بخطوات 0.1. |
| ح3 | `stream.blocked_agents` يُحفظ مقصوصاً بحروف صغيرة وكل مدخل مرة واحدة؛ `settings_audit.new_value` يحفظ ما كتبه المدير كما هو. القائمة الفارغة مسموحة. |
| ح4 | مفتاح لم يُبنَ أثره بعد (`meta.since`) يظهر في `GET` ويُرفض حفظه `422` مع المهمة التي تفعّله، والواجهة تعرضه معطّلاً. يُزال `since` مع كل مهمة. |

`GET /api/admin/settings` يضيف إلى `meta` الحقل `since`، و`GET .../audit` يضيف `admin` (اسم من حفظ). سجل الإعدادات في الكود: `backend/src/settings/registry.ts`.

**تنبيه المالك (2026-12-02):** سرعة التحميل وحدوده (`dl.*`) مستقلة ومحصورة في التحميل، ولا تمس سرعة المشاهدة ولا استقرارها (منطقة `sa7_dl` غير `sa7_stream`). انظر T110.

**قرارات T066** (اعتمدها المالك 2026-12-02، ويثبّتها `backend/tests/unit/nginx-manager.test.ts`):

| # | القرار |
|---|---|
| م1 | فشل `nginx -s reload` بعد نجاح `nginx -t` يُعامل كفشل الفحص: تعود الملفات السابقة من `conf.prev`، ويُلغى الحفظ كله، ويُسجَّل `rolled_back`، والرد `422 NGINX_REJECTED` مع `details.step = "reload"`. هكذا تتطابق الملفات والقاعدة وما يعمل في Nginx. |
| م2 | قيمة واحدة خاطئة ترفض الحفظ كله. كل مفاتيح الطلب تُسجَّل `rejected`؛ السبب للمفتاح الخاطئ، وللبقية أنها لم تُحفظ بسبب قيمة أخرى. و`details` فيه المفاتيح الخاطئة فقط. |
| م3 | قالب لا يمتلئ خطأ نشر لا خطأ المدير: `500 INTERNAL` في السجل، لا `VALIDATION`، ولا يُكتب ولا يُحفظ شيء. وطلب حفظ فارغ `422 VALIDATION`. |
| م4 | مفتاح Jellyfin يُحذف من مخرجات `nginx -t` قبل أن تصل إلى `details.output` أو `settings_audit.message`. |
| م5 | `dl.conn_per_client` يُحفظ بلا إعادة تحميل ما دامت لا توجد مجلدات تنزيل (قبل T109)، لأنه لا يدخل الملف إلا داخل كتلة مجلد. وعموماً: إن لم يتغير أي ملف لا يُشغَّل Nginx إطلاقاً، لا `-t` ولا `reload`. |

الواجهة الداخلية (T071): `saveSettings({ db, env, adminUserId, onApplied? }, changes)` ← `{ applied, reloaded, nginxFiles }`، والمسار يضيف `values`. `onApplied(keys)` يُستدعى بعد الحفظ النهائي فقط (لـ`PolicyCache.invalidate()` وملفات الصيانة).

### 6.5 المحاولات المرفوضة — T074 · FR-208

`GET /api/admin/blocked?days=7` ← `{ "items": [{ "day", "ip", "reason", "count", "lastAt", "userAgent", "samplePath" }], "totals": { "<reason>": n } }`، مرتبة بالأحدث.

**قرار T074 (ر1)** (اعتمده المالك 2026-12-02، ويثبّته `backend/tests/unit/admin-blocked.test.ts`): `days` من 1 إلى 31 (7 افتراضياً، أيام اليمن، اليوم منها)، و`reason` اختياري لسبب واحد؛ غير ذلك `400`. `items` أحدث 500 سطر، ويضيف `firstAt`، و`samplePath` مفكوك الترميز للقراءة (بلا الإذن أصلاً). `totals` لكل الأسباب في المدة ولا يضيّقها `reason` (لأزرار التصفية). ويُضاف `from` (أول يوم) و`addresses`: أكثر 20 عنواناً رفضاً `[{ ip, count, lastAt, reasons }]`. ما ينتظر في ذاكرة `/s/` يُكتب قبل القراءة.

### 6.6 تصحيح عمل بعينه — T069، T096 · FR-1002، FR-1203

| المسار | الطلب | الرد |
|---|---|---|
| `GET /api/admin/titles/{id}` | — | `TitleDetail` + `{ "override": {…} \| null, "derived": { "lang", "langSource", "compat" }, "files": [FileInfo + "fileName"] }`. اسم الملف للمدير فقط. |
| `PUT /api/admin/titles/{id}/override` | `{ "langBadge": "dubbed" \| "subbed" \| "none" \| null, "hidden": bool, "hiddenUntil": "…Z" \| null, "hiddenReason": … }` | `200` |
| `DELETE /api/admin/titles/{id}/override` | — | `204` |

### 6.7 مسارات الإدارة للقصص اللاحقة

نفس الأعراف (`GET` قائمة، `POST` إضافة `201`، `PUT /{id}` تعديل، `DELETE /{id}` حذف `204`، `PUT …/order` ترتيب). الحقول هي أعمدة الجدول المذكور في `data-model.md` بأسماء camelCase.

| المورد | المسارات | المهمة | ملاحظات |
|---|---|---|---|
| القنوات | `/api/admin/channels`، `/api/admin/channels/order`، `/api/admin/channels/import` (`{ "lines": "اسم,live3.m3u8,رياضة\n…" }`)، `POST /api/admin/channels/{id}/logo` (صورة PNG/JPEG/WebP ≤ 512KB) | T079 | `source` المحلي يُرفض إن لم يوجد ملفه في `live.dir`. |
| مجموعات القنوات | `/api/admin/channel-groups` | T079 | |
| مجلد البث | ضمن `PUT /api/admin/settings` بالمفتاح `live.dir` | T079 | يُرفض إن لم يكن المجلد موجوداً. |
| الإعلانات | `/api/admin/announcements` | T094 | |
| الطلبات | `GET /api/admin/requests?status=`، `PUT /api/admin/requests/{id}` (`status`، `linkedTitleId`، `adminNote`)، `POST /api/admin/requests/{id}/merge` (`{ "into": 12 }`) | T095 | `done` يتطلب `linkedTitleId`. |
| البلاغات | `GET /api/admin/reports?status=open` (مجمّعة بالعمل)، `POST /api/admin/reports/resolve` (`{ "titleId" }`) | T096 | الإخفاء المؤقت عبر §6.6. |
| المباريات | `/api/admin/matches` (يدوي)، `/api/admin/competitions`، `/api/admin/name-map`، `/api/admin/match-rules`، `POST /api/admin/matches/refresh` | T101 | |
| المختارات | `/api/admin/picks`، `/api/admin/picks/order` | T106 | |
| التنزيلات | `/api/admin/download-roots`، `PUT /api/admin/download-dirs/{id}` (`{ "hidden" }`)، `POST /api/admin/download-roots/{id}/index` | T109 | إضافة جذر أو حذفه تمر بخطوات §6.4 (توليد `sa7-dynamic-dl.conf` و`nginx -t`). |
| الإحصاءات | `GET /api/admin/stats?range=today\|7d\|30d` ← `{ "watchingNow", "devices": {…}, "routes": {…}, "topIncompatible": [{ title, compat, views }], "connRejected": n }` | T113 | `connRejected` من سجل Nginx (رفض `429`). |
| التصنيفات | `GET /api/admin/genres`، `PUT /api/admin/genres/{id}` (`label`، `suggest`) | T107 | |

#### القنوات (T079، قرارات n1–n7 اعتمدها المالك 2026-12-02)

- `GET /api/admin/channels` ← `{ "liveDir": { "path", "exists", "files": ["live1.m3u8", …] }, "groups": [{ id, name, sortOrder, channels }], "channels": [{ id, name, groupId, logo, url, status, sourceType, source, visible, sortOrder, checkedAt }] }`. `files` ملفات القوائم الموجودة في المجلد الآن (200 على الأكثر)، لتُختار القناة منها.
- `POST /api/admin/channels` `{ name, groupId?, sourceType: "local" | "url", source, visible? }` ← `201` القناة. `PUT /api/admin/channels/{id}` أي جزء منها. `DELETE` ← `204` ويُحذف ملف شعارها.
- `PUT /api/admin/channels/order` و`PUT /api/admin/channel-groups/order`: `{ "ids": [...] }` كل عنصر مرة واحدة، والرد القائمة كاملة.
- `POST /api/admin/channels/{id}/logo`: جسم الطلب هو الصورة نفسها (`Content-Type: image/png | image/jpeg | image/webp`). `DELETE …/logo` يزيله.
- `POST /api/admin/channels/import` ← `{ added, groupsAdded, …القائمة كاملة }`.
- مجموعات القنوات: `POST` `{ name }`، `PUT /{id}` `{ name }`، `DELETE /{id}`.

| # | القرار |
|---|---|
| n1 | الملف أو الرابط الواحد لا يكون قناتين: `422` بـ`source`. |
| n2 | المجموعة التي فيها قنوات لا تُحذف (`409` مع العدد) حتى تُنقل قنواتها، كالتبويبات في الأقسام. |
| n3 | الاستيراد كله أو لا شيء: سطر خاطئ يرفض الكل، وكل سطر خاطئ يُذكر برقمه (`line N`). المجموعة غير الموجودة تُنشأ. الفاصلة اللاتينية والعربية مقبولتان، و200 سطر على الأكثر. |
| n4 | الرابط الخارجي `http` أو `https` فقط، ويُرفض إن كان فيه اسم مستخدم أو كلمة مرور (يراه كل المشتركين). الجوال يشغّله مباشرة من مصدره، لا عبر السيرفر. |
| n5 | الشعار PNG أو JPEG أو WebP حتى 512KB (`413` فوقها). النوع يُقرأ من محتوى الصورة لا من اسمها، فلا SVG ولا GIF. الملف `data\logos\<رقم القناة>.<png|jpg|webp>`. |
| n6 | الملف المحلي اسم قائمة فقط بالحروف التي يخدمها Nginx (`A-Z a-z 0-9 _ -` ثم `.m3u8`)، ويجب أن يكون موجوداً في المجلد عند الحفظ بحروفه نفسها. قناة غاب ملفها لاحقاً تبقى ويمكن تسميتها وإخفاؤها. تغيير `live.dir` يُبقي القنوات بأسماء ملفاتها. تغيير مصدر القناة ينسى حالتها عند الفاحص. |
| n7 | حقل «مجلد البث» في صفحة القنوات نفسها، ويُحفظ عبر مدير Nginx كأي إعداد يحتاج إعادة تحميل. |

#### فاحص القنوات (T080، قرارات k1–k6 اعتمدها المالك 2026-12-02)

`backend/src/live/health.ts`: نظرة كل 60 ثانية على ملف قائمة كل قناة محلية (قراءة ملف نصي صغير، لا مساس بالفيديو). قنوات `GET /api/admin/channels` تحمل `alert` و`lastChangeAt`. `POST /api/admin/channels/alerts/seen` يغلق كل التنبيهات ويردّ القائمة.

| # | القرار |
|---|---|
| k1 | القناة ذات الرابط الخارجي لا تُفحص (تبقى `unknown`، واللوحة تكتب «رابط خارجي: لا يُفحص»): الفحص كل دقيقة يستهلك إنترنت السيرفر (SC-008)، وما يصل إليه السيرفر ليس ما يصل إليه الجوال. |
| k2 | `stalled` بعد نظرتين متتاليتين بلا تقدّم (أي خلال دقيقتين إلى ثلاث من التوقف)، و`missing` فور غياب الملف. قائمة بلا رقم تسلسل تُحكم بوقت كتابة ملفها، وقائمة فيها `#EXT-X-ENDLIST` متوقفة. |
| k3 | التنبيه يُفتح للقناة الظاهرة فقط عند انتقالها من عاملة إلى متوقفة. القناة المخفية تُفحص وتُعرض حالتها بلا تنبيه. |
| k4 | التنبيه يبقى بعد عودة القناة حتى يضغط المدير «تمّ الاطلاع» (توقفٌ ليلاً يُعرف صباحاً). الضغط يغلق الكل، والقناة التي ما زالت متوقفة تبقى معلَّمة في سطرها دون عدّ، ولا تنبّه ثانية حتى تعود ثم تتوقف. |
| k5 | حالة مضى عليها أكثر من 5 دقائق (الفاحص لا يعمل) تُعرض `unknown` للمدير وللمشتركين، لا «تعمل». |
| k6 | التنبيه داخل `/admin` فقط: عدّاد في رأس اللوحة، وسطر في صفحتها الأولى، وقائمة في صفحة القنوات، وسطر `warn` في سجل الخلفية. لا رسالة خارج اللوحة (واتساب، تيليجرام، صوت). |

---

## 7. رموز الأخطاء

| الرمز | HTTP | المعنى | الرسالة للمشترك |
|---|---|---|---|
| `BAD_REQUEST` | 400 | معامل غير معروف أو بصيغة خاطئة | «طلب غير صالح.» |
| `VALIDATION` | 422 | قيم خارج النطاق؛ `details` لكل حقل | «تحقق من القيم المدخلة.» |
| `NOT_FOUND` | 404 | غير موجود أو مخفي | «لم نجد هذا العمل.» |
| `FILE_MISSING` | 409 | العمل في الفهرس وملفه غير موجود على الـ NAS | «هذا العمل غير متاح حالياً.» |
| `CONFLICT` | 409 | العملية تتعارض مع الحالة (تبويب غير فارغ، فحص جارٍ) | — (للإدارة) |
| `RATE_LIMITED` | 429 | تجاوز حد الطلبات؛ مع `Retry-After` | «طلبات كثيرة، حاول بعد قليل.» |
| `UNAUTHORIZED` | 401 | لم يسجَّل الدخول للإدارة | — |
| `BAD_CREDENTIALS` | 401 | اسم أو كلمة مرور خاطئة | — |
| `LOCKED` | 423 | الحساب مقفل مؤقتاً؛ مع `Retry-After` | — |
| `FORBIDDEN` | 403 | الإدارة من غير السيرفر، أو بلا رأس `X-Sa7-Admin` | — |
| `NGINX_REJECTED` | 422 | `nginx -t` رفض الإعداد الجديد؛ أُعيد السابق | — |
| `MAINTENANCE` | 503 | وضع الصيانة | نص المدير |
| `JELLYFIN_DOWN` | 503 | Jellyfin لا يستجيب لعملية تحتاجه | «التشغيل متوقف مؤقتاً، حاول بعد دقائق.» |
| `NAS_DOWN` | 503 | الـ NAS لا يستجيب | «التشغيل متوقف مؤقتاً، حاول بعد دقائق.» |
| `INTERNAL` | 500 | خطأ غير متوقع؛ التفاصيل في السجل فقط مع `X-Request-Id` | «حدث خطأ، حاول مرة أخرى.» |

مسارات `/s/` و`/dl/` لا ترد بهذا الشكل (§5.2)، لأن من يقرؤها مشغل فيديو لا الواجهة.

---

## 8. التتبع: المسار ← المهمة ← المتطلب

| المسار | المهمة | المتطلبات |
|---|---|---|
| `GET /api/health` | T026 | FR-008، SC-009 |
| `GET /api/home` | T045 (ثم T094، T102، T105) | FR-002، SC-001 |
| `GET /api/sections`، `/api/sections/{id}/items` | T045 | FR-004، FR-1602 |
| `GET /api/titles/{id}`، `/api/titles?ids=`، `/api/seasons/{id}/episodes` | T045 | FR-004، FR-501، FR-502 |
| `GET /api/search` | T046 | FR-003، SC-010 |
| `POST /api/play/{id}` | T042 | FR-101…108، FR-1001…1003 |
| `POST /api/play/stop`، `/s/{g}/index.m3u8`، `/s/{g}/hls/*` | T043 | FR-103 |
| `/s/{g}/{name}`، `/s/{g}/sub/*` | T041، T060 | FR-107، FR-203…206، FR-208 |
| `GET /api/playlist/{seasonId}.m3u` | T088 | FR-602 |
| `/api/admin/login`، `logout`، `me` | T067، T097 | FR-010 |
| `/api/admin/sections`، `tabs` | T069 | FR-1601، FR-1602، FR-1605 |
| `/api/admin/scan`، `sync` | T073 | FR-1603 |
| `/api/admin/settings` | T070، T071، T072 | FR-301…304، SC-006 |
| `/api/admin/blocked` | T074 | FR-208 |
| `/api/admin/titles/{id}/override` | T069، T096 | FR-1002، FR-1203 |
| `/api/live/channels`، `/live/*` | T079، T081 | FR-1401…1406 |
| `/api/announcements` | T094 | FR-1301، FR-1302 |
| `/api/requests*` | T095 | FR-1101…1104 |
| `/api/reports` | T096 | FR-1201…1203 |
| `/api/matches/today` | T100، T102 | FR-401…406 |
| `/api/trending` | T105 | FR-801، FR-802 |
| `/api/suggest*` | T107 | FR-901، FR-902 |
| `/api/downloads*`، `/dl/*` | T110، T111 | FR-1501…1505 |
| `/api/vlc`، `/apps/*` | T055 | FR-104، FR-1502 |
| `/img/*` | T029 | FR-006 |
| `/api/admin/stats` | T113 | FR-009 |
