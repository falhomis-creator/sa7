# الخلفية — Sa7Backend

Node.js + TypeScript + Fastify + SQLite (`node:sqlite` المدمج). المرجع: `specs/001-sa7-portal/plan.md`، و`data-model.md`، و`contracts/portal-api.md`.

## الأوامر

```powershell
cd backend
npm ci              # تنصيب الحزم كما في package-lock.json بالضبط
npm run check       # فحص الأنواع + ESLint + الاختبارات
npm run build       # src\ -> dist\
npm start           # تشغيل dist\server.js على 127.0.0.1:8787 (يقرأ ..\.env إن وُجد)
```

| السكربت | ماذا يفعل |
|---|---|
| `build` | `tsc -p tsconfig.build.json`: يبني `src` إلى `dist` |
| `typecheck` | فحص الأنواع للمصدر والاختبارات دون بناء |
| `lint` | ESLint (يمنع `==` و`eval` و`console` خارج أدوات سطر الأوامر) |
| `test` | Vitest مرة واحدة |
| `check` | الثلاثة السابقة معاً، يُشغَّل قبل كل رفع |
| `start` | تشغيل النسخة المبنية |

## ملاحظات

- **الإصدارات**: Node 26 على السيرفر (يكفي 22.13 فأحدث للتطوير). TypeScript مثبّت على 6.0 لأن `typescript-eslint` لا يدعم 7 بعد.
- **رقم النسخة**: `deploy.ps1` يكتب `dist\build.json` برقم الـ commit، ويظهر في رأس `X-Sa7-Build` وفي `/api/health`. بدونه تظهر `dev`.
- **الكود**: صيغة ESM، والاستيراد بامتداد `.js` حتى لملفات `.ts`. لا `enum` ولا `namespace` (الخيار `erasableSyntaxOnly`).
- **الخدمة**: تشغّلها WinSW باسم `Sa7Backend` (`deploy/services/Sa7Backend.xml.tpl`)، وتمرّر `.env` بـ `--env-file`.

## الهيكل

```text
src/
  server.ts        نقطة البدء (Fastify على 127.0.0.1)
  buildInfo.ts     رقم النسخة من dist/build.json
tests/unit/        اختبارات الوحدة (Vitest)
```

بقية المجلدات (`db/`، `jellyfin/`، `playback/`، …) تُضاف مع مهامها كما في `plan.md`.
