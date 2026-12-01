# الخلفية — Sa7Backend

Node.js + TypeScript + Fastify + SQLite (`node:sqlite` المدمج). المرجع: `specs/001-sa7-portal/plan.md`، و`data-model.md`، و`contracts/portal-api.md`.

## الأوامر

```powershell
cd backend
npm ci              # تنصيب الحزم كما في package-lock.json بالضبط
npm run check       # فحص الأنواع + ESLint + الاختبارات
npm run build       # src\ -> dist\
npm run migrate     # تحديث القاعدة (يأخذ نسخة احتياطية أولاً إن كان فيها بيانات)
npm start           # تشغيل dist\server.js على 127.0.0.1:8787 (يقرأ ..\.env إن وُجد)
```

| السكربت | ماذا يفعل |
|---|---|
| `build` | `tsc -p tsconfig.build.json`: يبني `src` إلى `dist` |
| `typecheck` | فحص الأنواع للمصدر والاختبارات دون بناء |
| `lint` | ESLint (يمنع `==` و`eval` و`console` خارج أدوات سطر الأوامر) |
| `test` | Vitest مرة واحدة |
| `check` | الثلاثة السابقة معاً، يُشغَّل قبل كل رفع |
| `migrate` | تطبيق الترحيلات الجديدة على `data\sa7.db`. بالخيار `-- --status` يعرض الحالة فقط ولا يغيّر شيئاً |
| `start` | تشغيل النسخة المبنية |

## ملاحظات

- **الإصدارات**: Node 26 على السيرفر (يكفي 22.13 فأحدث للتطوير). TypeScript مثبّت على 6.0 لأن `typescript-eslint` لا يدعم 7 بعد.
- **رقم النسخة**: `deploy.ps1` يكتب `dist\build.json` برقم الـ commit، ويظهر في رأس `X-Sa7-Build` وفي `/api/health`. بدونه تظهر `dev`.
- **الكود**: صيغة ESM، والاستيراد بامتداد `.js` حتى لملفات `.ts`. لا `enum` ولا `namespace` (الخيار `erasableSyntaxOnly`).
- **الإعدادات** (`src/config.ts`): تُقرأ من `.env` وتُفحص كلها عند الإقلاع. إن نقص سر أو كان ضعيفاً ترفض الخلفية العمل وتكتب أسماء المتغيرات الناقصة فقط، لا قيمها. الأسرار لا تظهر في السجلات ولا في أي طباعة للإعدادات. ما يغيّره المدير من `/admin` في القاعدة لا هنا.
- **القاعدة والترحيلات** (`src/db/`): ملف واحد `data\sa7.db` بوضع WAL. الترحيلات في `src/db/migrations/NNN_name.sql`، كل ملف في معاملة واحدة: إن فشل لا يبقى منه شيء. الخلفية تطبّق الجديد منها عند الإقلاع أيضاً. قبل تغيير قاعدة فيها بيانات تُكتب نسخة كاملة في `data\backups\`.
  - **لا يُعدَّل ملف ترحيل بعد تطبيقه**: بصمته محفوظة في القاعدة، والخلفية ترفض الإقلاع إن تغيّر. كل تعديل = ملف جديد برقم أكبر.
  - **`data-model.md` هو المرجع**: اختبار `schema-doc.test.ts` يفشل إن اختلف أي ترحيل عن كتل SQL في قسمه من الوثيقة.
  - قاعدة أحدث من الكود (رجوع بالكود وحده) تمنع الإقلاع؛ `rollback.ps1` يعيد الاثنين معاً.
- **Jellyfin** (`src/jellyfin/`): المفتاح في رأس `Authorization` فقط، ولا يظهر في رابط ولا سجل ولا رسالة خطأ. حساب `sa7-portal` لكل شيء، والمفتاح الإداري لفحص المكتبة فقط. مسارات HLS لا يبنيها العميل بل يتبع `TranscodingUrl` (R7) بعد حذف أي مفتاح منه (ع3). اختبار العقد يسجّل كل طلب يرسله العميل ويتأكد أن مساره ومعاملاته وحقوله موجودة في `jellyfin-openapi.json`؛ الاستثناء الوحيد `DELETE /Videos/ActiveEncodings` (يعمل وغير موثّق، R7).
- **مزامنة الفهرس** (`src/jellyfin/sync.ts`): التصفح والبحث يقرآن SQLite فقط ولا ينتظران Jellyfin. المزامنة الكاملة تحذف ما لم تره، إلا إذا رجعت مكتبة بأقل من نصف أعمالها (انقطاع الـ NAS) فلا يُحذف منها شيء وتُسجَّل `partial`. الجزئية لا تحذف أبداً. المكتبة الجديدة تظهر `pending` حتى يفعّلها المدير. كل صفحة من 500 عمل في معاملة قصيرة، فالفشل في المنتصف يترك الفهرس سليماً.
- **الخدمة**: تشغّلها WinSW باسم `Sa7Backend` (`deploy/services/Sa7Backend.xml.tpl`)، وتمرّر `.env` بـ `--env-file`.

## الهيكل

```text
src/
  server.ts        نقطة البدء (Fastify على 127.0.0.1)
  config.ts        الإعدادات والأسرار من .env، تُفحص عند الإقلاع
  buildInfo.ts     رقم النسخة من dist/build.json
  db/db.ts         الاتصال بالقاعدة، المعاملات، النسخ الاحتياطي
  db/migrate.ts    تشغيل الترحيلات والتحقق من بصماتها
  db/normalize.ts  تطبيع العربية، الجذع الخفيف، تعبير البحث FTS5
  jellyfin/client.ts  عميل Jellyfin (المفتاح في الرأس فقط، يتبع TranscodingUrl)
  jellyfin/types.ts   أسماء حقول Jellyfin 12.4 المستخدمة
  jellyfin/mapping.ts من عناصر Jellyfin إلى صفوف الفهرس، والشارات (الجودة، التوافق، اللغة)
  jellyfin/sync.ts    مزامنة الفهرس: كاملة، جزئية، لقسم واحد
  jellyfin/schedule.ts  متى تعمل المزامنة: عند الإقلاع، كل 15 دقيقة، ليلاً 04:00 بتوقيت اليمن
  settings/read.ts    قراءة قيمة من جدول الإعدادات بقيمة افتراضية
  cli/sync.ts         مزامنة واحدة الآن مع ملخص الفهرس
  cli/catalog.ts      قائمة الأعمال حسب الشارة أو التوافق ولماذا أخذتها (للقراءة فقط)
  cli/jf-check.ts     فحص الاتصال بـ Jellyfin على السيرفر، للقراءة فقط
  db/migrations/   ملفات SQL (001_init.sql = جداول الأساس)
  cli/migrate.ts   أداة سطر الأوامر (npm run migrate)
scripts/           أدوات البناء (نسخ ملفات SQL إلى dist)
tests/unit/        اختبارات الوحدة (Vitest)
tests/contract/    مطابقة عميل Jellyfin بملف العقد jellyfin-openapi.json
```

بقية المجلدات (`db/`، `jellyfin/`، `playback/`، …) تُضاف مع مهامها كما في `plan.md`.
