---
description: "قائمة مهام تنفيذ بوابة «استراحة نت صح»"
---

# Tasks: بوابة «استراحة نت صح»

**Input**: ملفات التصميم في `specs/001-sa7-portal/`

**Prerequisites**: `plan.md` و`spec.md` (معتمدة). `research.md` و`data-model.md` و`contracts/` و`quickstart.md` تُكتب ضمن المهام أدناه.

**Status**: Approved — اعتمده المالك في 2026-12-01. التنفيذ جارٍ؛ المهام المنجزة معلّمة `[x]`.

**Tests**: اختبارات الوحدة مطلوبة للمنطق الحساس فقط كما حددت الخطة (قرار التشغيل، التوقيع، حساب السرعة، تطبيع العربية، مدير إعدادات Nginx، قواعد المباريات). ما عداه يُتحقق منه بسكربت تحقق على السيرفر وقائمة فحص على الجوالات.

**Organization**: المهام مجمّعة حسب قصص المستخدم في `spec.md`، وكل قصة تُسلَّم وتُختبر على السيرفر وحدها.

## Format: `[ID] [P?] [Story] [المنفّذ] الوصف`

- **[P]**: يمكن تنفيذها بالتوازي مع جاراتها (ملفات مختلفة، بلا اعتماد).
- **[USn]**: القصة التي تخدمها المهمة.
- **[كود]**: يكتبها Claude في المستودع `C:\Sa7` ويرفعها إلى GitHub.
- **[المالك]**: تنفذها أنت على السيرفر أو المايكروتيك أو الجوال. Claude يجهّز السكربت أو الخطوات، وأنت تشغّل وتلصق النتيجة.

## Path Conventions

تطبيق ويب: `backend/src/`، `frontend/src/`، `deploy/`. المسارات نسبية لجذر المستودع (`C:\Sa7` للتطوير، `C:\Sa7Portal` على السيرفر).

## قاعدة العمل

كل مرحلة تنتهي بـ **نقطة تحقق**: سكربت `deploy\verify\…` تشغّله على السيرفر وتلصق نتيجته، ولا تبدأ المرحلة التالية قبل نجاحه. كل ما يُنصَّب قبل المهمة T078 يعمل على المنفذ **8088** بجانب النظام القديم، فلا يتأثر أحد.

---

## Phase 1: التمهيد والبوابات (المرحلة 0 في الخطة)

**Purpose**: إزالة الـ NAT، تجهيز السيرفر، واختبار كل افتراض تقني على السيرفر الحقيقي قبل البناء عليه.

**⚠️ CRITICAL**: T002 و T009 بوابتان. فشل أيٍّ منهما يوقف العمل حتى يُتخذ قرار.

- [ ] T001 [المالك] إضافة قاعدة استثناء الـ NAT نحو `192.168.76.66` في المايكروتيك (النص في `plan.md` قسم B1). التراجع: حذف القاعدة.
- [ ] T002 [المالك] **بوابة**: تشغيل أمر التحقق من `plan.md` ومشتركان على الأقل يتصفحان، ولصق النتيجة. النجاح: عناوين متعددة مختلفة.
- [ ] T003 [كود] تهيئة المستودع: `.gitignore` (يستثني `.env` وكل مجلدات التشغيل والبناء)، `.env.example`، `.gitattributes`، `README.md`، هيكل المجلدات، ورفع `specs/` و`.specify/` إلى `https://github.com/falhomis-creator/sa7.git`. *(الملفات جاهزة في `C:\Sa7`؛ يبقى الرفع.)*
- [x] T004 [كود] كتابة `deploy/install-prereqs.ps1`: يفحص وينصّب Node.js 26 LTS و Git، ينزّل Nginx (mainline) إلى `C:\Sa7Portal\nginx` و WinSW إلى `C:\Sa7Portal\tools`، وينشئ مجلدات `data` و`config` و`cache` و`logs` و`releases`.
- [ ] T005 [المالك] على السيرفر: تنزيل `deploy/install-prereqs.ps1` من المستودع وتشغيله بوضع `-CheckOnly` ثم بدونه، ثم سحب المستودع إلى `C:\Sa7Portal` (المستودع عام فلا يحتاج مفتاحاً) وإنشاء `C:\Sa7Portal\.env` من `.env.example`.
- [ ] T006 [المالك] في لوحة Jellyfin: إنشاء المستخدم `sa7-portal` (بلا إدارة، بلا تحميل، بلا تحويل فيديو، مع تحويل الصوت وإعادة التغليف)، وإنشاء مفتاح API للفحص. الخطوات مصورة بالنص في `specs/001-sa7-portal/quickstart.md`.
- [ ] T007 [كود] كتابة `deploy/verify/jf-probe.mjs` (بوابة R7): يطلب كلمة مرور `sa7-portal` دون طباعتها ويحفظ التوكن في `.env`؛ ينزّل وصف الواجهة البرمجية إلى `specs/001-sa7-portal/contracts/jellyfin-openapi.json`؛ ويختبر: بث ملف بـ Range ومفتاح في الرأس، HLS بنسخ الفيديو لملف MKV بصوت DTS تحت سياسة منع التحويل، ترجمة VTT، صورة WebP، قائمة الجلسات.
- [ ] T008 [P] [كود] كتابة `deploy/verify/gate-sqlite.mjs` (بوابة R4): يتحقق من `node:sqlite` و FTS5 ووضع WAL.
- [ ] T009 [كود] **بوابة R2**: كتابة `deploy/verify/gate-nginx-load.ps1` و`deploy/verify/loadtest.mjs` و`deploy/verify/nginx-gate.conf` (المنفذ 8088): 300 اتصال بث متزامن بإجمالي 800 Mbps لمدة 5 دقائق، مع قياس معالج Nginx والأخطاء.
- [ ] T010 [P] [كود] كتابة صفحة اختبار الجوالات `deploy/verify/phone-test/index.html` (بوابة R8): رابط `intent` لأندرويد، رابط `vlc-x-callback` للآيفون، قائمة `.m3u` لموسم، تمرير ترجمة خارجية، وتشغيل `live1.m3u8` بـ hls.js.
- [ ] T011 [P] [كود] كتابة `deploy/verify/gate-unc.ps1` (بوابة R11): هل يقرأ Nginx مسار شبكة باسم عربي عبر `alias`، ومقارنته ببث الخلفية.
- [ ] T012 [المالك] تشغيل OSCastPro تلقائياً بعد الإقلاع عبر `deploy/oscast-autostart.ps1` (يجهّزه Claude: مهمة مجدولة عند دخول حساب المدير + ضبط الدخول التلقائي). ثم إعادة تشغيل تجريبية للتأكد من عودة البث وحده.
- [ ] T013 [المالك] قياس استهلاك البث للمعالج بتشغيل `deploy/verify/gate-live-cpu.ps1` والقناتان تعملان، ولصق محتوى `C:\Saa7Cs\Channel1\config.xml` بعد حذف أي كلمة مرور فيه، لتوثيق أمر `ffmpeg` المكافئ والتأكد أن مسار الإخراج ثابت لا يتغير بالتاريخ (R9).
- [ ] T014 [المالك] التسجيل في football-data.org ووضع المفتاح في `.env`، ثم تشغيل `deploy/verify/gate-matches.mjs` (يجهّزه Claude) الذي يفحص تغطية البطولات المطلوبة ويختبر المصدر الثاني لدوري روشن والبطولات العربية (R10).
- [ ] T015 [كود] كتابة تعريفات الخدمات `deploy/services/Sa7Jellyfin.xml` و`Sa7Backend.xml` و`Sa7Nginx.xml`، و`deploy/verify/gate-jellyfin-service.ps1` (بوابة R12): يحوّل Jellyfin إلى خدمة ويتحقق من وصوله للـ NAS، مع خطوة رجوع لتطبيق الدرج.
- [ ] T016 [المالك] تشغيل `deploy\verify\verify-phase0.ps1` (يشغّل البوابات T007–T011 و T015 بالترتيب) ولصق النتيجة، وتنفيذ قائمة الجوالات من T010 على أندرويد وآيفون.
- [ ] T017 [كود] كتابة `specs/001-sa7-portal/research.md`: نتيجة كل بوابة بالأرقام، وقرار «نمضي» أو «نبدّل» لكل من R2، R4، R7، R8، R9، R10، R11، R12، وسقف المسار ب المبدئي.

**Checkpoint**: كل بوابة لها نتيجة موثقة وقرار. أي «نبدّل» يُعرض على المالك قبل المتابعة.

---

## Phase 2: الأساس المشترك (Blocking Prerequisites)

**Purpose**: الهيكل الذي تعتمد عليه كل القصص: القاعدة، مزامنة الفهرس، هيكل الواجهة، وملفات النشر.

**⚠️ CRITICAL**: لا تبدأ أي قصة قبل اكتمال هذه المرحلة.

- [ ] T018 [P] [كود] كتابة `specs/001-sa7-portal/data-model.md`: كل جدول بأعمدته وفهارسه وعلاقاته.
- [ ] T019 [P] [كود] كتابة `specs/001-sa7-portal/contracts/portal-api.md`: كل مسار بمدخلاته ومخرجاته وأخطائه.
- [ ] T020 [كود] هيكل الخلفية في `backend/`: `package.json`، `tsconfig.json`، ESLint، Vitest، سكربتات `build` و`test` و`start`.
- [ ] T021 [كود] قراءة الإعدادات والأسرار في `backend/src/config.ts` (من `.env`) مع فحص صحتها عند الإقلاع ورفض التشغيل إن نقص سر.
- [ ] T022 [كود] طبقة القاعدة والترحيلات: `backend/src/db/db.ts`، `backend/src/db/migrate.ts`، `backend/src/db/migrations/001_init.sql`.
- [ ] T023 [P] [كود] تطبيع النص العربي مع اختباراته: `backend/src/db/normalize.ts` و`backend/tests/unit/normalize.test.ts`.
- [ ] T024 [كود] عميل Jellyfin المبني على العقد المنزَّل: `backend/src/jellyfin/client.ts`.
- [ ] T025 [كود] مزامنة الفهرس في `backend/src/jellyfin/sync.ts`: المكتبات إلى `sections` (بحالة «بانتظار التفعيل»)، الأعمال والمواسم والحلقات وخصائص الملفات، فهرس البحث، مزامنة دورية كل 15 دقيقة وأخرى كاملة ليلاً.
- [ ] T026 [كود] الخادم في `backend/src/server.ts`: تسجيل المسارات، السجلات، معالجة الأخطاء، `GET /api/health`، ودالة مفتاح العميل `backend/src/lib/clientKey.ts`.
- [ ] T027 [كود] هيكل الواجهة في `frontend/`: Vite + React + TypeScript + Tailwind باتجاه RTL، الخط العربي المحلي في `frontend/public/fonts/`، التنقل، وعميل الواجهة البرمجية `frontend/src/lib/api.ts`.
- [ ] T028 [P] [كود] السمة الداكنة والهيكل العام في `frontend/src/app/`: الشريط العلوي، شريط التنقل السفلي للجوال، خانة البحث، حالات التحميل.
- [ ] T029 [كود] ملف Nginx النهائي `deploy/nginx/nginx.conf` وقوالب `deploy/nginx/sa7-dynamic.conf.tpl` و`sa7-dynamic-dl.conf.tpl` و`sa7-dynamic-live.conf.tpl` و`sa7-secrets.conf.tpl`، وصفحة `frontend/public/maintenance.html`.
- [ ] T030 [كود] سكربت التنصيب الأول `deploy/install.ps1`: تسجيل الخدمات الثلاث، توليد الأسرار العشوائية في `.env` وملف أسرار Nginx منه، قواعد الجدار الأولية، تشغيل Nginx على 8088.
- [ ] T031 [كود] سكربت النشر `deploy/deploy.ps1` بخطواته الإحدى عشرة كما في الخطة (فحص، سحب، بناء جانبي، نسخة احتياطية، ترحيل، `nginx -t`، تبديل، إعادة تشغيل `Sa7Backend`، `nginx -s reload`، فحص ختامي، تراجع تلقائي).
- [ ] T032 [P] [كود] سكربت الرجوع `deploy/rollback.ps1`: يعيد آخر نسخة من `releases\` للواجهة والخلفية والقاعدة.
- [ ] T033 [كود] سكربت `deploy/verify/verify-foundation.ps1`: الخدمات تعمل، الصحة سليمة، عدد الأعمال في الفهرس يطابق Jellyfin، الرئيسية تفتح على 8088.
- [ ] T034 [المالك] تشغيل `deploy\install.ps1` ثم `deploy\deploy.ps1` ثم `verify-foundation.ps1` ولصق النتيجة.

**Checkpoint**: الفهرس مكتمل في القاعدة، وهيكل البوابة يفتح على `http://192.168.76.66:8088`.

---

## Phase 3: User Story 1 — تصفح المكتبة وتشغيل أي عمل بأي صيغة (Priority: P1) 🎯 MVP

**Goal**: مشترك يتصفح ويبحث ويشغّل أي عمل، في المتصفح أو في VLC تلقائياً.

**Independent Test**: من أندرويد وآيفون على 8088: البحث عن عمل وتشغيل أربعة ملفات مرجعية (MP4/H.264/AAC، MKV بصوت DTS، AVI، RMVB) والتأكد أن كلاً منها يسلك المسار الصحيح.

### Tests for User Story 1

- [ ] T035 [P] [US1] [كود] اختبار جدول قرار التشغيل لكل تركيبة (حاوية × فيديو × صوت × ترجمة × جهاز) في `backend/tests/unit/decide.test.ts`.
- [ ] T036 [P] [US1] [كود] اختبار إصدار الإذن والتحقق منه (التوقيع، الانتهاء، مفتاح العميل) في `backend/tests/unit/grants.test.ts`.
- [ ] T037 [P] [US1] [كود] اختبار حساب السرعة من البتريت وحدودها في `backend/tests/unit/rate.test.ts`.

### Implementation for User Story 1

- [ ] T038 [US1] [كود] محرك قرار التشغيل `backend/src/playback/decide.ts` (FR-101 إلى FR-105).
- [ ] T039 [US1] [كود] الأذونات الموقّعة `backend/src/playback/grants.ts` (FR-203).
- [ ] T040 [P] [US1] [كود] حساب السرعة الذكية `backend/src/playback/rate.ts` (FR-204).
- [ ] T041 [US1] [كود] معالج `/s/` في `backend/src/stream/authorize.ts`: التحقق ثم `X-Accel-Redirect` و`X-Accel-Limit-Rate`.
- [ ] T042 [US1] [كود] `POST /api/play/{id}` في `backend/src/playback/routes.ts`: المسار، الرابط، الترجمات، وبيانات روابط المشغل الخارجي.
- [ ] T043 [US1] [كود] المسار ب في `backend/src/playback/remux.ts` و`backend/src/jellyfin/sessions.ts`: سقف الجلسات، نقل المؤقت إلى `F:\Sa7Temp\transcodes`، وتنظيف بثلاث طبقات (FR-103).
- [ ] T044 [P] [US1] [كود] اشتقاق الشارات (جودة، مترجم/مدبلج، جديد، يحتاج VLC) في `backend/src/catalog/badges.ts` (FR-1001 إلى FR-1003).
- [ ] T045 [US1] [كود] مسارات التصفح `backend/src/catalog/routes.ts`: `/api/home`، `/api/sections`، `/api/sections/{id}/items`، `/api/titles/{id}`.
- [ ] T046 [P] [US1] [كود] البحث `backend/src/catalog/search.ts`: `/api/search` على FTS5 بالنص المطبَّع (FR-003).
- [ ] T047 [P] [US1] [كود] بطاقة البوستر والشارات والصف الأفقي في `frontend/src/components/` مع صور `/img/` بمقاسات الجوال.
- [ ] T048 [US1] [كود] الصفحة الرئيسية `frontend/src/pages/Home.tsx` بصفوف الأقسام.
- [ ] T049 [P] [US1] [كود] صفحة القسم `frontend/src/pages/Section.tsx` بتمرير لا نهائي وترتيب.
- [ ] T050 [P] [US1] [كود] صفحة العمل `frontend/src/pages/Title.tsx` بالمواسم والحلقات.
- [ ] T051 [P] [US1] [كود] صفحة البحث `frontend/src/pages/Search.tsx` بنتائج أثناء الكتابة.
- [ ] T052 [US1] [كود] كشف قدرات المتصفح `frontend/src/player/capabilities.ts`.
- [ ] T053 [US1] [كود] المشغل `frontend/src/player/Player.tsx`: المسار أ والمسار ب، واختيار الترجمة النصية (FR-107).
- [ ] T054 [US1] [كود] فتح المشغل الخارجي `frontend/src/player/external.ts`: `intent` لأندرويد مع التحويل لصفحة VLC، `vlc-x-callback` للآيفون مع تنبيه الثانيتين، وزر «افتح في VLC» مع تذكر التفضيل (FR-104، FR-106).
- [ ] T055 [US1] [كود] صفحة تحميل VLC وشرح التثبيت `frontend/src/pages/GetVlc.tsx`. **[المالك]**: تنزيل ملف VLC للأندرويد من الموقع الرسمي videolan.org ووضعه في `C:\Sa7Portal\data\apps\`.
- [ ] T056 [P] [US1] [كود] حالات الخطأ والفراغ وتنبيه البتريت العالي في `frontend/src/components/States.tsx` (FR-108).
- [ ] T057 [P] [US1] [كود] مشغل الأقسام الصوتية بقائمة تشغيل `frontend/src/player/AudioPlayer.tsx` (FR-109).
- [ ] T058 [US1] [المالك] تشغيل `deploy\verify\verify-us1.ps1` وتنفيذ `deploy/verify/checklist-us1.md` على الجوالين (يجهّزهما Claude).

**Checkpoint**: التصفح والبحث والتشغيل بمساراته الثلاثة يعمل على 8088.

---

## Phase 4: User Story 2 — حماية الشبكة ومنع التحميل (Priority: P1)

**Goal**: برامج التحميل تُحظر أو تُحدّ حتى لا تستفيد، والمشاهدة العادية لا تتأثر.

**Independent Test**: محاولة تحميل بـ IDM من حاسوب وبـ 1DM من جوال وقياس الإجمالي، مع جوال ثالث يشاهد دون تقطيع.

### Tests for User Story 2

- [ ] T059 [P] [US2] [كود] اختبار حظر البرامج، رفض رابط من عنوان آخر، ورفض رابط منتهٍ في `backend/tests/unit/authorize.test.ts`.

### Implementation for User Story 2

- [ ] T060 [US2] [كود] قائمة البرامج المحظورة وسجل المحاولات المرفوضة في `backend/src/stream/authorize.ts` و`backend/src/stream/blocklist.ts` (FR-206، FR-208).
- [ ] T061 [US2] [كود] القيم الافتراضية للحدود في `deploy/nginx/sa7-dynamic.conf.tpl`: ثلاثة اتصالات لكل عميل ودفعة أولى سريعة (FR-205).
- [ ] T062 [P] [US2] [كود] تحصين المشغل في `frontend/src/player/Player.tsx`: بلا زر تحميل، بلا «صورة داخل صورة»، بلا قائمة الضغط المطوّل، بلا روابط مباشرة (FR-207).
- [ ] T063 [US2] [كود] سكربت `deploy/firewall.ps1`: حذف قاعدة «Jellyfin 8096» وحصر منفذ الخلفية 8787 محلياً (FR-202).
- [ ] T064 [P] [US2] [كود] فحص صلاحيات حساب `sa7-portal` ضمن `deploy/verify/verify-us2.ps1` (FR-201).
- [ ] T065 [US2] [المالك] تشغيل `deploy\firewall.ps1` و`verify-us2.ps1`، وتنفيذ `deploy/verify/checklist-us2.md`: IDM و 1DM ورابط منسوخ لجهاز آخر ومحاولة فتح `:8096`.

**Checkpoint**: إجمالي سحب أي جهاز ضمن الحد المحسوب (SC-005)، و8096 لا يستجيب للمشتركين.

---

## Phase 5: User Story 3 — لوحة الإدارة: الأقسام والحماية ووضع الصيانة (Priority: P1)

**Goal**: المالك يتحكم بالأقسام والسرعة والصيانة من `/admin` دون لمس ملفات.

**Independent Test**: تغيير سقف السرعة أثناء مشاهدة جارية دون انقطاعها، إخفاء قسم، وتفعيل الصيانة ورؤية صفحتها من جوال.

### Tests for User Story 3

- [ ] T066 [P] [US3] [كود] اختبار مدير إعدادات Nginx: توليد الملف من القالب، رفض القيم خارج النطاق، والتراجع عند فشل الفحص، في `backend/tests/unit/nginx-manager.test.ts`.

### Implementation for User Story 3

- [ ] T067 [US3] [كود] دخول الإدارة في `backend/src/admin/auth.ts`: كلمة مرور مجزّأة، جلسات، قفل بعد المحاولات الفاشلة، وأداة `backend/src/admin/set-password.ts` لتعيين كلمة المرور من السيرفر (FR-010).
- [ ] T068 [US3] [كود] هيكل لوحة الإدارة وصفحة الدخول في `frontend/src/admin/` (تُحمَّل عند الطلب).
- [ ] T069 [US3] [كود] «إدارة الأقسام والترتيب»: `backend/src/admin/sections.ts` و`frontend/src/admin/Sections.tsx` (ترتيب بالسحب، تبويبات، إخفاء، اسم ظاهر، أيقونة، شارة افتراضية، صف في الرئيسية، تفعيل المكتبات الجديدة) (FR-1601، FR-1602، FR-1605).
- [ ] T070 [US3] [كود] «الحماية والسرعة»: `backend/src/admin/protection.ts` و`frontend/src/admin/Protection.tsx` مع جدول الإعدادات وسجل تغييرها (FR-301).
- [ ] T071 [US3] [كود] مدير إعدادات Nginx `backend/src/nginx/manager.ts`: فحص القيم، كتابة الملف، نسخة احتياطية، `nginx -t`، `nginx -s reload`، تراجع عند الفشل (FR-302، FR-303).
- [ ] T072 [US3] [كود] وضع الصيانة: ملف العلامة، فحصه في الخلفية، نص الرسالة، وخيار استثناء البث المباشر في `backend/src/admin/maintenance.ts` (FR-304).
- [ ] T073 [P] [US3] [كود] زر «تحديث المكتبة الآن» مع عرض التقدم في `backend/src/admin/scan.ts` و`frontend/src/admin/Scan.tsx` (FR-1603).
- [ ] T074 [P] [US3] [كود] شاشة المحاولات المرفوضة `frontend/src/admin/Blocked.tsx` (FR-208).
- [ ] T075 [US3] [المالك] تعيين كلمة مرور الإدارة، تشغيل `deploy\verify\verify-us3.ps1`، وتنفيذ `deploy/verify/checklist-us3.md` (تغيير السرعة أثناء مشاهدة، قيمة خاطئة، الصيانة، إخفاء قسم).

### الانتقال إلى المنفذ 80

- [ ] T076 [كود] سكربتا `deploy/cutover-port80.ps1` (نقل ربط موقع IIS المسمى `media` من 80 إلى 8081 وتشغيل Nginx على 80) و`deploy/cutover-rollback.ps1` (العكس). لا يُحذف شيء، ولا يُمس موقع `media1` ولا Oracle (FR-011).
- [ ] T077 [المالك] اختبار ضغط على 8088 بالسكربت من T009 مضافاً إليه عشرة جوالات حقيقية تشاهد، ولصق النتيجة.
- [ ] T078 [المالك] تنفيذ `deploy\cutover-port80.ps1` في وقت هادئ، ثم `deploy\verify\verify-mvp.ps1`. عند أي فشل: `cutover-rollback.ps1`.

**Checkpoint (MVP)**: المشتركون يشاهدون من `http://192.168.76.66`. القصص الثلاث الأولى مكتملة.

---

## Phase 6: User Story 4 — البث المباشر (Priority: P2)

**Goal**: صفحة قنوات سريعة بتبويبات وتنقل داخل المشغل، تُدار كلها من `/admin`.

**Independent Test**: إضافة القناتين من الإدارة، فتحهما من جوالين، التنقل بينهما، ثم إيقاف OSCastPro لقناة ورؤية علامة «متوقفة» وتنبيه الإدارة.

- [ ] T079 [US4] [كود] القنوات وإدارتها: `backend/src/live/channels.ts` و`frontend/src/admin/Channels.tsx` (إضافة، تعديل، إخفاء، ترتيب، شعار، تبويب، اسم ملف القائمة أو رابط خارجي، استيراد جماعي)، وإعداد «مجلد البث المباشر» الذي يولّد `sa7-dynamic-live.conf` عبر مدير Nginx (FR-1403).
- [ ] T080 [US4] [كود] فاحص صحة القنوات كل 60 ثانية `backend/src/live/health.ts` مع تنبيه الإدارة (FR-1404).
- [ ] T081 [P] [US4] [كود] صفحة القنوات بالتبويبات والشعارات `frontend/src/pages/Live.tsx` (FR-1402).
- [ ] T082 [US4] [كود] مشغل البث `frontend/src/player/LivePlayer.tsx`: hls.js أو التشغيل الأصلي، قائمة التنقل بين القنوات، تذكر آخر قناة، وزر «افتح في VLC» (FR-1401، FR-1406).
- [ ] T083 [US4] [المالك] إدخال القناتين وشعاريهما، ثم تشغيل `deploy\verify\verify-us4.ps1` وتنفيذ `deploy/verify/checklist-us4.md`.

**Checkpoint**: البث المباشر يعمل من البوابة دون المرور بـ Jellyfin.

---

## Phase 7: User Story 5 — أكمل المشاهدة، المفضلة، والحلقة التالية (Priority: P2)

**Goal**: كل مشترك يعود لنفس الدقيقة على جواله، وتنتقل الحلقات تلقائياً.

**Independent Test**: مشاهدة 10 دقائق، إغلاق المتصفح، العودة والاستكمال. جوال ثانٍ لا يرى شيئاً من الأول.

- [ ] T084 [P] [US5] [كود] مخزن الجهاز مع اختباراته: `frontend/src/device/store.ts` و`frontend/tests/store.test.ts` (المواضع، المفضلة، التفضيلات، حد أقصى للسجلات) (FR-501، FR-502).
- [ ] T085 [US5] [كود] حفظ الموضع أثناء التشغيل والاستكمال منه، وصف «أكمل المشاهدة» في الرئيسية، و«تابع الحلقة كذا» (FR-501، FR-505).
- [ ] T086 [P] [US5] [كود] زر القلب وصفحة المفضلة `frontend/src/pages/Favorites.tsx`.
- [ ] T087 [US5] [كود] «الحلقة التالية» في `frontend/src/player/NextEpisode.tsx`: آخر 30 ثانية، عد تنازلي، الموسم التالي، وسؤال «هل ما زلت تشاهد؟» بعد 3 حلقات (FR-601، FR-603).
- [ ] T088 [US5] [كود] قائمة تشغيل الموسم `backend/src/playback/playlist.ts` (`GET /api/playlist/{seasonId}.m3u`) وربطها بفتح VLC، وتسجيل آخر عمل فُتح خارجياً (FR-602، FR-504).
- [ ] T089 [P] [US5] [كود] زر «امسح بياناتي من هذا الجهاز» وصفحة المساعدة `frontend/src/pages/Help.tsx` (FR-506).
- [ ] T090 [US5] [المالك] تنفيذ `deploy/verify/checklist-us5.md` على جوالين، والتأكد بالسكربت أن حساب `sa7-portal` بلا أي حالة مشاهدة (FR-503).

**Checkpoint**: تجربة المتابعة تعمل دون حسابات.

---

## Phase 8: User Story 6 — الإضافة للشاشة الرئيسية (Priority: P2)

**Goal**: أيقونة «استراحة نت صح» على جوال المشترك.

**Independent Test**: الإضافة على آيفون (ملء الشاشة) وعلى أندرويد (اختصار).

- [ ] T091 [P] [US6] [كود] ملف `frontend/public/manifest.webmanifest`، الأيقونات بكل المقاسات، وسوم Apple وشاشة البداية (FR-701).
- [ ] T092 [US6] [كود] زر «أضف للشاشة الرئيسية» مع شرح مصور لكل نظام ومنطق عدم الإزعاج لأسبوعين في `frontend/src/components/AddToHome.tsx` (FR-702، FR-703).
- [ ] T093 [US6] [المالك] تنفيذ `deploy/verify/checklist-us6.md` على الجوالين.

**Checkpoint**: الأيقونة تظهر باسمها الصحيح على النظامين.

---

## Phase 9: User Story 7 — الإعلانات، طلب عمل، والتبليغ عن مشكلة (Priority: P2)

**Goal**: قناة تواصل بين المالك والمشتركين.

**Independent Test**: نشر إعلان ورؤيته، وإرسال طلب وبلاغ من جوال وظهورهما في `/admin` خلال ثوانٍ.

- [ ] T094 [US7] [كود] الإعلانات: `backend/src/community/announcements.ts`، `frontend/src/admin/Announcements.tsx`، وشريط `frontend/src/components/AnnouncementBar.tsx` (FR-1301، FR-1302).
- [ ] T095 [US7] [كود] الطلبات: `backend/src/community/requests.ts` (دمج المتشابه، حد يومي)، نموذج `frontend/src/pages/Request.tsx` ببحث فوري وحالة طلباتي، و`frontend/src/admin/Requests.tsx` (FR-1101 إلى FR-1104).
- [ ] T096 [US7] [كود] البلاغات: `backend/src/community/reports.ts`، زر ولوحة خيارات `frontend/src/components/ReportSheet.tsx` مع الإرفاق التلقائي، و`frontend/src/admin/Reports.tsx` بالتجميع وزر الإخفاء المؤقت (FR-1201 إلى FR-1203).
- [ ] T097 [P] [US7] [كود] عدادات التنبيه في رأس لوحة الإدارة (بلاغات، طلبات، قنوات متوقفة) `frontend/src/admin/Alerts.tsx`.
- [ ] T098 [US7] [المالك] تشغيل `deploy\verify\verify-us7.ps1` وتنفيذ `deploy/verify/checklist-us7.md`.

**Checkpoint**: اكتمال أولوية P2.

---

## Phase 10: User Story 8 — مباريات اليوم (Priority: P3)

**Goal**: كارت مباريات اليوم بتوقيت اليمن مع انتقال للقناة الناقلة.

**Independent Test**: مطابقة الكارت لجدول اليوم الفعلي، ثم قطع الإنترنت عن السيرفر وبقاء الكارت بختم «آخر تحديث».

- [ ] T099 [P] [US8] [كود] اختبار تحويل التوقيت ومطابقة قواعد الربط والقاموس في `backend/tests/unit/matches.test.ts`.
- [ ] T100 [US8] [كود] مصادر المباريات والجدولة والتخزين المؤقت: `backend/src/matches/providers/`، `backend/src/matches/scheduler.ts` (كل 15 دقيقة، و5 أثناء مباراة جارية) (FR-402، FR-406).
- [ ] T101 [US8] [كود] إدارة المباريات `frontend/src/admin/Matches.tsx` و`backend/src/matches/admin.ts`: اختيار البطولات، القاموس العربي، قواعد بطولة ← قناة، إضافة وتعديل يدوي، إخفاء الشريط (FR-403 إلى FR-405).
- [ ] T102 [US8] [كود] كارت المباريات في الرئيسية `frontend/src/components/MatchesCard.tsx` مع الطي والانتقال للقناة (FR-401، FR-404).
- [ ] T103 [US8] [المالك] ضبط البطولات والقواعد، ثم تنفيذ `deploy/verify/checklist-us8.md` (يتضمن اختبار قطع الإنترنت).

**Checkpoint**: الكارت يعمل ويبقى ظاهراً بلا إنترنت.

---

## Phase 11: User Story 9 — «الأكثر مشاهدة اليوم» و«اقترح لي سهرة» (Priority: P3)

**Goal**: مساعدة المشترك على الاختيار.

**Independent Test**: تشغيل أعمال من عدة جوالات ومطابقة ترتيب الصف؛ خمسة اقتراحات بلا تكرار ومطابقة للتصنيف.

- [ ] T104 [US9] [كود] تسجيل أحداث المشاهدة عند إصدار الإذن بمفتاح مموّه، ومهمة حذف ما تجاوز 30 يوماً، في `backend/src/stats/views.ts` (FR-801، FR-803).
- [ ] T105 [US9] [كود] «الأكثر مشاهدة»: `backend/src/stats/trending.ts` (`/api/trending`) وصفه في الرئيسية مع الحد الأدنى واستثناء الأقسام (FR-802).
- [ ] T106 [P] [US9] [كود] مختارات الإدارة `frontend/src/admin/Picks.tsx` و`backend/src/stats/picks.ts` (FR-902).
- [ ] T107 [US9] [كود] «اقترح لي سهرة»: `backend/src/stats/suggest.ts` (`/api/suggest`) وواجهته `frontend/src/components/SuggestSheet.tsx` (FR-901).
- [ ] T108 [US9] [المالك] تنفيذ `deploy/verify/checklist-us9.md`.

**Checkpoint**: الصف والاقتراح يعملان من بيانات المشاهدة الفعلية.

---

## Phase 12: User Story 10 — مركز التحميل (Priority: P3)

**Goal**: قسم برامج مرتب بسرعة عادلة لا تؤثر على المشاهدين.

**Independent Test**: تحميل `.apk` و`.zip` كبير وقياس السرعة، مع مشاهدة فيلم من جوال آخر دون تقطيع.

- [ ] T109 [US10] [كود] مسارات التنزيلات وفهرستها: `backend/src/downloads/roots.ts`، `backend/src/downloads/indexer.ts`، و`frontend/src/admin/Downloads.tsx` (إضافة مسار، إخفاء مجلد، أنواع الملفات، تحديث الفهرس) (FR-1503، FR-1505).
- [ ] T110 [US10] [كود] تقديم الملفات: `backend/src/downloads/serve.ts` (إذن، دعم الاستكمال، البث بالطريقة التي اختارتها بوابة R11) مع حدود `deploy/nginx/sa7-dynamic-dl.conf.tpl` (FR-1504).
- [ ] T111 [US10] [كود] صفحة مركز التحميل `frontend/src/pages/Downloads.tsx`: المجلدات، الأحجام، البحث، وبطاقة VLC البارزة (FR-1501، FR-1502).
- [ ] T112 [US10] [المالك] إضافة مسار `برامج الكمبيوتر`، ثم تشغيل `deploy\verify\verify-us10.ps1` وتنفيذ `deploy/verify/checklist-us10.md`.

**Checkpoint**: كل النقاط الـ 16 منفذة.

---

## Phase 13: الإتمام (Polish & Cross-Cutting)

**Purpose**: ما يخدم كل القصص، والتسليم النهائي.

- [ ] T113 [كود] لوحة الإحصاءات `backend/src/stats/dashboard.ts` و`frontend/src/admin/Dashboard.tsx`: المشاهدون الآن، توزيع الأجهزة ومسارات التشغيل، وأكثر الملفات غير المتوافقة مشاهدةً (FR-009).
- [ ] T114 [P] [كود] نسخة احتياطية يومية للقاعدة والإعدادات إلى `F:\Sa7Backup\` وتدوير سجلات Nginx والخلفية في `deploy/maintenance.ps1` (مهمة مجدولة).
- [ ] T115 [P] [كود] كتابة `specs/001-sa7-portal/quickstart.md`: التنصيب من الصفر، النشر، الرجوع، وأكثر عشر عمليات يومية.
- [ ] T116 [المالك] اختبار ضغط نهائي في وقت ذروة حقيقي، ومراجعة معايير النجاح الاثني عشر (SC-001 إلى SC-012) بقائمة `deploy/verify/checklist-final.md`، وتدوين النتيجة في `research.md`.
- [ ] T117 [كود] إزالة إعدادات المنفذ التجريبي 8088 وملفات البوابات المؤقتة من السيرفر (بعد موافقة المالك على كل ملف يُحذف).
- [ ] T118 [المالك] جولة تدريب على لوحة الإدارة بقائمة `deploy/verify/checklist-admin-tour.md`.

---

## Dependencies & Execution Order

### اعتماد المراحل

- **Phase 1** (التمهيد والبوابات): تبدأ فور الاعتماد. T001 ثم T002 أولاً.
- **Phase 2** (الأساس): بعد نجاح بوابات Phase 1. تحجب كل القصص.
- **Phase 3 ثم 4 ثم 5** (P1): بالترتيب. US2 تبني على معالج البث من US1، و US3 تبني على الاثنتين. الانتقال للمنفذ 80 (T076–T078) بعد اكتمال الثلاث.
- **Phase 6 إلى 9** (P2): بعد MVP، وكل واحدة مستقلة عن الأخرى.
- **Phase 10 إلى 12** (P3): بعد P2. US8 تحتاج قنوات US4 للربط، و US9 تحتاج أياماً من بيانات المشاهدة.
- **Phase 13**: بعد كل القصص.

### اعتمادات داخل القصص

- T035–T037 (الاختبارات) تُكتب وتفشل قبل T038–T040.
- T041 يعتمد على T039 و T040. T042 يعتمد على T038 و T041.
- T053 و T054 يعتمدان على T042 و T052.
- T071 يعتمد على T066 و T029.
- T088 يعتمد على T039.
- T102 يعتمد على T079 (القنوات).

### فرص التوازي

- في Phase 1: T008 و T010 و T011 معاً.
- في Phase 2: T018 و T019 و T023 و T028 و T032 معاً.
- في US1: الاختبارات الثلاثة معاً، ثم صفحات الواجهة T047–T051 معاً بعد جاهزية T045.

---

## Implementation Strategy

### MVP أولاً

1. Phase 1: البوابات. توقف وقرار.
2. Phase 2: الأساس على 8088.
3. Phase 3 و4 و5: القصص الثلاث ذات الأولوية P1 على 8088.
4. **توقف وتحقق**: اختبار ضغط T077.
5. الانتقال للمنفذ 80 (T078). المشتركون على البوابة الجديدة.

### التسليم المتدرج بعد MVP

كل قصة من P2 و P3 تُنشر بـ `deploy.ps1` فور اكتمالها ونجاح تحققها، دون انتظار أخواتها، والمشتركون يستخدمون البوابة طوال الوقت.

### من ينفذ ماذا

Claude يكتب الكود والسكربتات وقوائم الفحص ويرفعها للمستودع. أنت تسحب على السيرفر بـ `deploy.ps1`، تشغّل سكربت التحقق، وتلصق النتيجة. أي خطأ يُصلح في المستودع ويُعاد النشر.

---

## تغطية المتطلبات

| المتطلبات | المهام |
|---|---|
| FR-001…008، FR-012 (عام) | T020–T034، T047–T051، T114 |
| FR-009 (إحصاءات) | T113 |
| FR-010 (حماية الإدارة) | T067، T029 |
| FR-011 (انتقال المنفذ 80) | T076–T078 |
| FR-101…109 (التشغيل الذكي) | T035، T038، T042، T043، T052–T057 |
| FR-201…208 (الحماية) | T036، T037، T039–T041، T059–T065 |
| FR-301…304 (الحماية والسرعة من الإدارة) | T066، T070–T072 |
| FR-401…406 (المباريات) | T014، T099–T103 |
| FR-501…506 (أكمل المشاهدة والمفضلة) | T084–T086، T088–T090 |
| FR-601…603 (الحلقة التالية) | T087، T088 |
| FR-701…703 (الإضافة للشاشة الرئيسية) | T091–T093 |
| FR-801…803 (الأكثر مشاهدة) | T104، T105 |
| FR-901…902 (اقترح لي سهرة) | T106، T107 |
| FR-1001…1003 (الشارات) | T044، T047 |
| FR-1101…1104 (الطلبات) | T095 |
| FR-1201…1203 (البلاغات) | T096، T097 |
| FR-1301…1302 (الإعلانات) | T094 |
| FR-1401…1406 (البث المباشر) | T012، T013، T079–T083 |
| FR-1501…1505 (مركز التحميل) | T011، T055، T109–T112 |
| FR-1601…1605 (الأقسام) | T025، T069، T073 |

---

## Notes

- المهام المعلّمة [P] تمس ملفات مختلفة ولا يعتمد بعضها على بعض.
- لا يُحذف أي ملف من المشروع أو من النظام القديم دون إذن صريح (المبدأ II).
- المستودع عام: الأسرار كلها في `.env` (وملف `nginx\conf\sa7-secrets.conf` المولَّد منه)، وكلاهما في `.gitignore`، ولا يُلصقان في المحادثة. قبل كل رفع يُفحص الفرق للتأكد من خلوه من أي مفتاح.
- كل سكربت تحقق للقراءة فقط، ويطبع ✅ أو ❌ لكل بند.
