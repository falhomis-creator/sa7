# استراحة نت صح — Sa7 Portal

بوابة ترفيهية محلية (أفلام، مسلسلات، بث مباشر، تنزيلات) لمشتركي شبكة Wi-Fi، بواجهة عربية داكنة تعمل على الجوال. تعتمد على Jellyfin كمحرك فهرسة، و Nginx كخادم أمامي، وخلفية خفيفة بـ Node.js و SQLite.

> المشروع يُدار بمنهجية Spec-Kit: المواصفة ثم الخطة ثم المهام، ولا كود قبل اعتمادها.

## الوثائق

| الملف | المحتوى |
|---|---|
| [`.specify/memory/constitution.md`](.specify/memory/constitution.md) | مبادئ المشروع الثمانية |
| [`specs/001-sa7-portal/spec.md`](specs/001-sa7-portal/spec.md) | المواصفة: ماذا يفعل النظام ولماذا |
| [`specs/001-sa7-portal/plan.md`](specs/001-sa7-portal/plan.md) | الخطة التقنية: المعمارية والقرارات |
| [`specs/001-sa7-portal/tasks.md`](specs/001-sa7-portal/tasks.md) | المهام مرحلة بمرحلة وحالتها |

## هيكل المستودع

```text
backend/     الخلفية (Node.js + TypeScript + SQLite)
frontend/    الواجهة (React + Vite + Tailwind، RTL)
deploy/      كل ما يخص السيرفر: Nginx، الخدمات، سكربتات النشر والتحقق
specs/       وثائق Spec-Kit
```

## الأسرار

هذا المستودع عام. **لا يدخله أي مفتاح أو كلمة مرور.**

- كل الأسرار في ملف `.env` على السيرفر فقط (`C:\Sa7Portal\.env`)، وهو مدرج في `.gitignore`.
- `.env.example` يحوي أسماء المتغيرات دون قيم.

## تجهيز السيرفر (أول مرة)

في PowerShell كمسؤول على السيرفر:

```powershell
# 1) فحص فقط، لا يغيّر شيئاً
powershell -ExecutionPolicy Bypass -File deploy\install-prereqs.ps1 -CheckOnly

# 2) التنصيب الفعلي: Node.js 26 LTS و Git و Nginx و WinSW ومجلدات C:\Sa7Portal
powershell -ExecutionPolicy Bypass -File deploy\install-prereqs.ps1
```

السكربت ينزّل من المصادر الرسمية فقط، يتحقق من بصمة Node.js، لا يحذف شيئاً، ولا يشغّل أي خدمة.

## الحالة

المرحلة الحالية وما أُنجز في [`tasks.md`](specs/001-sa7-portal/tasks.md).
