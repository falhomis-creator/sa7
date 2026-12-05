# دليل التشغيل — استراحة نت صح

> للمالك ولمن يدير السيرفر بعده (T115).
>
> **المحتوى:** العمليات اليومية أولاً، ثم النشر، والرجوع، والاستعادة من نسخة احتياطية، وما يُفعل إذا تعطّل شيء، والتنصيب من الصفر في الآخر.
>
> فحوصات المرحلة 0 القديمة في ملحق آخر الملف.

- **أين تُكتب الأوامر:** في **PowerShell كمسؤول** (Run as administrator) على السيرفر `192.168.76.66`، عبر AnyDesk.
- **أين نتائجها:** كل سكربت يحفظ ناتجه في `C:\Sa7Portal\logs\`، فلا داعي للنسخ من الشاشة.
- **الأسرار:** لا ترسل كلمة مرور ولا مفتاحاً ولا محتوى `.env` في أي محادثة.

---

## 1. السيرفر في سطور

| الشيء | أين | ملاحظة |
|---|---|---|
| البوابة للمشتركين | `http://192.168.76.66` (المنفذ 80) | عبر Nginx. |
| لوحة الإدارة | `http://127.0.0.1/admin` | من السيرفر نفسه فقط. |
| Jellyfin | `http://127.0.0.1:8096` | يستمع على السيرفر نفسه فقط (`jf-bind-local.mjs`). |
| موقع IIS القديم «media» | المنفذ 8081 | منذ T078. |
| موقع «media1» وOracle | كما كانا | لا تمسّهما سكربتات البوابة. |
| مجلد البوابة | `C:\Sa7Portal` | الكود (مستودع git)، و`.env`، و`data\` (القاعدة `sa7.db`، والشعارات، وملفا VLC)، و`nginx\`، و`logs\`، و`releases\` (آخر 5 نسخ قبل كل نشر). |
| الخدمات | `Sa7Backend`، `Sa7Nginx`، `Sa7Live` | تعمل مع إقلاع السيرفر وتعود وحدها إن سقطت. وJellyfin خدمة `Sa7Jellyfin` إن نُفّذ T015، وإلا تطبيق الدرج. |
| المهام المجدولة | `Sa7Maintenance` يومياً 05:30 | النسخة الاحتياطية وتدوير السجلات (T114). |
| المزامنة الليلية للفهرس | 04:00 | داخل الخلفية. |
| النسخ الاحتياطية | `F:\Sa7Backup\<التاريخ>_<الساعة>\` | 30 يوماً. |
| المجلد المؤقت للتحويل الخفيف | `F:\Sa7Temp\transcodes` | تنظّفه الخلفية وحدها. |
| البث المباشر | `live-encoders.json` في `C:\Sa7Portal`، والخدمة `Sa7Live` | القنوات تُكتب في `live.dir` (من «القنوات المباشرة»). |

---

## 2. العمليات اليومية (أكثر عشر)

كلها من لوحة الإدارة `http://127.0.0.1/admin` إلا ما يُذكر غير ذلك. كل تغيير في اللوحة يسري خلال ثوانٍ، ولا يحتاج إعادة تشغيل.

### 1) نظرة الصباح

افتح `/admin`، فتفتح «الإحصاءات»، وفي أعلاها «ما ينتظرك».

- **«ما ينتظرك»:** قنوات توقفت، وبلاغات، وطلبات جديدة، وأقسام جديدة بانتظار التفعيل، ومجلدات جديدة على الـ NAS لم تُربط بمكتبة (القرار ق-02)، و«النسخة الاحتياطية متأخرة» إن لم تنجح نسخة منذ يومين.
- **الإحصاءات:** من يشغّل الآن، والأجهزة، والأعمال التي تحتاج VLC أكثر من غيرها، والاتصالات المرفوضة.
- **رقم في عنوان التبويب**، مثل «(3) لوحة الإدارة»، يعني أن شيئاً ينتظر.

### 2) أفلام أو حلقات جديدة على الـ NAS

1. انسخ الملفات إلى مجلد قسم **موجود** على الـ NAS.
2. «تحديث المكتبة» ← **«تحديث المكتبة الآن»**. وإلا فالمزامنة الليلية (04:00) تأخذها وحدها.

- **مجلد جديد كلياً** (قسم جديد) يُضاف أولاً إلى `deploy\verify\libraries-plan.json`، ثم:

  ```powershell
  cd C:\Sa7Portal
  node deploy\verify\jf-libraries.mjs --batch=<الرقم>
  node deploy\verify\jf-libraries.mjs --batch=<الرقم> --apply
  ```

  الأول يعرض ما سيحدث فقط.
- **مجلد سنة جديد** (مثل `2027`) بجانب مجلدات مكتبة موجودة: لا يراه Jellyfin حتى يُربط. بعد المزامنة الليلية يظهر في «ما ينتظرك» بـ«مجلدات جديدة»، وصفحة **«مجلدات الـ NAS»** تعرض مساره وعدد ملفاته والمكتبة التي يتبعها. «فحص المجلدات الجديدة الآن» في الصفحة نفسها لمن لا يريد انتظار الليل، و«تجاهل» لمجلد لا يُراد ربطه.
- **«ربط ومزامنة»** *(القرار ق-05)* على المجلد في تلك الصفحة: يضيفه إلى مكتبته **الموجودة** في Jellyfin، ثم يفحص تلك المكتبة وحدها ويزامن البوابة، وينتهي ببطاقة فيها ثلاثة أسطر: هل أُضيف المسار، وكم ملفاً ظهر في البوابة من الموجود على الـ NAS («12 من 12 ملف»)، وأسماء الأعمال التي ظهرت بروابطها. المكتبة المقترحة هي الوحيدة حين يوجد اقتراح؛ وحين لا اقتراح تُختار من القائمة. ما يُرفض يُرفض قبل أي تغيير وبجملة تقول ما يُفعل (مثل: المجلد فيه مواسم مسلسل مباشرة، فيُنشأ داخله مجلد باسم المسلسل). لا يعمل والسكربت أعلاه يعمل مع `--apply`، ولا العكس. **قسم جديد لا مكتبة له بعد** يبقى للأمرين أعلاه.
- **«مزامنة مكتبة»** في الصفحة نفسها، لمجلد وُضع **داخل** مسار مربوط أصلاً (مسلسل جديد داخل مجلد سنته): تُختار مكتبته، فتُفحص وحدها وتُزامَن، وتعرض البطاقة الأعمال الجديدة، وأي مجلد فيه ملفات ولم يظهر له عمل.
- **قسم جديد يظهر أعلى «الأقسام والترتيب»** بزرّي «تفعيل» و«إبقاء مخفي». المشترك لا يراه قبل التفعيل.

### 3) الطلبات والبلاغات

- **«الطلبات»:** الأكثر طلباً أولاً. حين يتوفر العمل اربطه به («تم»)، فيرى المشترك إشعاراً بذلك.
- **«البلاغات»:** مجمّعة بالعمل. منها «إخفاء مؤقت» لعمل معطوب، وتصحيح شارة اللغة، و«تم الحل».

### 4) إعلان أعلى صفحات المشتركين

«الإعلانات» ← إضافة: النص، والنوع، ومتى يبدأ ومتى ينتهي. الترتيب بالسحب.

### 5) وضع الصيانة

- **التشغيل:** «الحماية والسرعة» ← «الصيانة»: تفعيل ورسالة. المشترك يرى صفحة الصيانة فوراً، ولوحة الإدارة تبقى تعمل.
- **إبقاء البث المباشر:** خيار في الصفحة نفسها.
- **الإنهاء:** من المكان نفسه.

### 6) إخفاء أو ترتيب

- **قسم أو تبويب:** «الأقسام والترتيب»، بالسحب أو بالسهمين. ومنها الاسم الظاهر، والأيقونة، والإخفاء.
- **عمل بعينه:** «البلاغات» ← «صحّح عملاً آخر» ← ابحث عنه ← «إخفاء».

### 7) القنوات المباشرة

- **إضافة قناة أو تعديلها:** «القنوات المباشرة»: الاسم، والمصدر (مثل `live3.m3u8`)، والمجموعة، والشعار.
- **قناة متوقفة:** تظهر أحمر في «ما ينتظرك». أعد تشغيل خدمة البث (تنقطع القنوات نحو 20 ثانية):

  ```powershell
  Restart-Service Sa7Live
  ```

  إن بقيت متوقفة فاقرأ `C:\Sa7Portal\logs\live\<القناة>.log`.
- **قناة من جهاز التقاط جديد:** عدّل `C:\Sa7Portal\live-encoders.json`، ثم:

  ```powershell
  powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\live\install-live.ps1
  ```

### 8) السرعة والاتصالات وبرامج التحميل

- **«الحماية والسرعة»:** سقف سرعة المشاهدة، وعدد الاتصالات لكل مشترك (`429` في «الإحصاءات» من عناوين كثيرة يعني أن الحد ضيّق)، وقائمة برامج التحميل المحظورة، وسرعة زر «تحميل».
- **«المحاولات المرفوضة»:** من حاول برنامج تحميل، أو رابطاً منسوخاً، أو منتهياً.

### 9) زر «تحميل»

التحميل موقوف في كل مكان حتى تفعّله، على ثلاثة مستويات، والأدنى يتبع الأعلى ما لم تغيّره:

1. **التبويب**، من «الأقسام والترتيب».
2. **القسم**، من الصفحة نفسها.
3. **العمل أو الحلقة**، من «البلاغات» ← «صحّح عملاً آخر» ← قائمة «التحميل» و«السرعة».

**من يحمّل، وسرعة مشترك بعينه** (القرار ق-01)، من صفحة **«التحميل»**:

- **«يحمّلون الآن»:** العنوان، ونوع الجهاز وأول معرّفه، والعمل، وما حمّله اليوم. التحميل الذي انتهى قد يبقى في القائمة حتى 20 ثانية.
- **الملخص:** إجمالي ما حُمّل اليوم أو في 7 أو 30 يوماً، وأكثر 20 جهازاً تحميلاً.
- **«تحديد السرعة»** بجانب أي جهاز: السرعة بالميجابايت/ث (ومقابلها بالميجابت/ث بجانبها)، «اليوم فقط» أو «دائم»، ثم «حفظ السرعة». تغلب سياسة السرعة خفضاً أو رفعاً، و`0` يرفع الحد عنه. **تسري من طلبه التالي**؛ التحميل الجاري يكمل بسرعته حتى ينتهي أو ينقطع. «إلغاء القيد» يعيده إلى السياسة العامة.
- القيد يتبع الجهاز إن غيّر عنوانه، ويسري على جهاز جديد يطلب من العنوان نفسه. من غيّر عنوانه ومسح بيانات متصفحه معاً يفلت منه.

### 10) تحديث البوابة أو إعادة تشغيل خدمة

- **تحديث الكود:** الفصل 3 (أمر واحد).
- **إعادة تشغيل خدمة** (نادراً):

  ```powershell
  Restart-Service Sa7Backend      # الخلفية: ثوانٍ؛ المشاهدات المباشرة وVLC تكمل، والتحويل الخفيف ينقطع
  Restart-Service Sa7Nginx        # Nginx: يقطع المشاهدات والتحميلات الجارية
  Get-Service Sa7*                # حالة الخدمات كلها
  ```

- **فحص النسخة الاحتياطية بنفسك:**

  ```powershell
  Get-ScheduledTaskInfo -TaskName Sa7Maintenance        # LastTaskResult 0 = نجحت
  Get-Content C:\Sa7Portal\logs\maintenance\$(Get-Date -Format yyyy-MM-dd).log
  ```

---

## 3. النشر (تحديث الكود)

```powershell
powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\deploy\deploy.ps1
```

ينفّذ بالترتيب:

1. `git pull`.
2. يبني الخلفية والواجهة **بجانب** النسخة الشغالة ويختبرهما.
3. يحفظ النسخة الحالية في `releases\<الوقت>\`: الكود، والقاعدة، وملفات Nginx.
4. يرحّل القاعدة ويبدّل.
5. يعيد تحميل Nginx ويفحص.

- **أي فشل بعد التبديل** يرجع إلى النسخة السابقة وحده.
- **قبل التبديل** لا يمس شيئاً.
- **الناتج:** `C:\Sa7Portal\logs\deploy.txt`. آخر سطر `RESULT` يقول النتيجة.

الخيارات:

| الخيار | متى |
|---|---|
| `-SkipPull` | الكود في `C:\Sa7Portal` كما هو، دون سحب. |
| `-SkipTests` | لتكرار نشر نجحت اختباراته قبل قليل. |
| `-NoRollback` | لإبقاء النسخة الجديدة للفحص رغم فشل الفحص الأخير. |

**بعد النشر،** للتأكد من القصص المعنية: `deploy\verify\verify-mvp.ps1` (القصص 1 إلى 3 على المنفذ 80)، و`verify-us4.ps1` إلى `verify-us10.ps1`. كلها تقرأ وتسأل فقط.

**يُفضّل وقت هادئ:** النشر يعيد تشغيل `Sa7Backend` (ثوانٍ، وتنقطع مشاهدات التحويل الخفيف الجارية)، وNginx يُعاد تحميله دون قطع ما يجري. ولا ينشر والمكتبة تُفحص فحصاً كبيراً.

---

## 4. الرجوع

| ما تريد إرجاعه | الأمر | ملاحظة |
|---|---|---|
| **آخر نشر** (الكود وNginx، والقاعدة إن غيّر النشر بنيتها) | `deploy\rollback.ps1` | يعرض ما سيُرجعه ويطلب `y`. `-Release <الاسم>` لنسخة أقدم من `releases\`. `-RestoreDatabase` لإرجاع القاعدة أيضاً، فيضيع ما كُتب بعد النشر. الحالية تُحفظ في `releases\<الآن>-replaced\`. |
| **المنفذ 80 إلى موقع IIS القديم «media»** | `deploy\cutover-rollback.ps1 -Apply` | نحو دقيقة. البوابة تبقى على 8088 للتجربة. للعودة إلى 80: `cutover-port80.ps1 -Apply`. |
| **جدار الحماية** | `deploy\firewall.ps1 -Undo` | يعيد القواعد والملفات الشخصية كما حُفظت قبل `-Apply`. |
| **Jellyfin يستمع على الشبكة ثانية** | `node deploy\verify\jf-bind-local.mjs --undo` | |
| **Jellyfin تطبيق الدرج بدل الخدمة** | `deploy\verify\gate-jellyfin-service.ps1 -Rollback` | |
| **إيقاف النسخ الاحتياطي اليومي** | `deploy\maintenance.ps1 -Uninstall` | النسخ الموجودة تبقى. |
| **إزالة خدمة البث** | `deploy\live\install-live.ps1 -Uninstall` | الإعدادات والسجلات تبقى. |

كلها تُشغَّل هكذا:

```powershell
powershell -ExecutionPolicy Bypass -File C:\Sa7Portal\<المسار>
```

لا يحذف أي منها شيئاً إلا ما أنشأه سكربته المقابل.

---

## 5. الاستعادة من نسخة احتياطية (القرار ل7)

في كل نسخة احتياطية في `F:\Sa7Backup\<التاريخ>_<الساعة>\`:

- `sa7.db`: القاعدة (الإعدادات، والأقسام، والقنوات، والطلبات، والإحصاءات).
- `.env`.
- `live-encoders.json`.
- `data\maintenance.html` و`data\logos\`.
- `manifest.json`.
- `jellyfin\`: قاعدة Jellyfin وإعداداته (القرار ظ)؛ استعادتها في آخر هذا القسم.

**قبل أن تبدأ:**
- **اختر النسخة:** الأحدث عادة. «مجلد بلا `.partial`» يعني أنه كامل.
- **رقم الترحيل:** `schemaVersion` في `manifest.json` يجب ألا يزيد على رقم الكود الحالي. الكود يرحّل القاعدة الأقدم وحده عند التشغيل، ولا يفتح الأحدث (بعد `rollback.ps1` مثلاً).

**القاعدة وحدها:**

```powershell
$b = 'F:\Sa7Backup\2026-12-05_0530'          # النسخة المختارة
Stop-Service Sa7Backend
# القاعدة الحالية تُنقل جانباً، لا تُحذف
$keep = "C:\Sa7Portal\data\before-restore-$(Get-Date -Format yyyyMMdd-HHmmss)"
New-Item -ItemType Directory $keep | Out-Null
Move-Item C:\Sa7Portal\data\sa7.db* $keep
Copy-Item "$b\sa7.db" C:\Sa7Portal\data\sa7.db
Start-Service Sa7Backend
```

- **التأكد:** افتح `/admin`. البيانات كما كانت وقت النسخة.
- **التراجع عن الاستعادة:** أعد ملفات `$keep` بالطريقة نفسها.
- **التحقق من سلامة النسخة (اختياري):** قارن `(Get-FileHash "$b\sa7.db").Hash` بقيمة `sha256` في `manifest.json` (الحروف نفسها بحالة مختلفة).

**الإعدادات** (عند ضياعها فقط):
- انسخ `.env` و`live-encoders.json` إلى `C:\Sa7Portal`، ومحتوى `data\` إلى `C:\Sa7Portal\data\`.
- ثم: `Restart-Service Sa7Backend, Sa7Live`.

**ما ليس في النسخة:**

| الشيء | كيف يُستعاد |
|---|---|
| إعدادات Nginx | يكتبها `deploy.ps1`. |
| ملفا VLC في `data\apps` | يُنزَّلان من جديد (الفصل 7، الخطوة 10). |
| بيانات Jellyfin | الفصل 7، الخطوتان 5 و6. |

> **تنبيه على Jellyfin:** إن ضاعت بيانات Jellyfin نفسها وأُعيد بناء مكتباته، تتغير معرّفات الأعمال. حينها تفقد القاعدة المستعادة ربط ما يخص كل عمل: التصحيحات، والإخفاء، والمختارات، وإحصاءات المشاهدة. الأقسام والقنوات والإعدادات تبقى.

---

**Jellyfin (القرار ظ):** يُستعاد فقط إن ضاعت قاعدته أو مكتباته. البوابة لا تحتاج ذلك لتعمل من نسختها.

```powershell
$b = 'F:\Sa7Backup\2026-12-05_0530\jellyfin'   # النسخة المختارة
$j = 'C:\ProgramData\Jellyfin\Server'
Stop-Service JellyfinServer                      # الاسم كما يظهر في Get-Service Jellyfin*
# الحالي يُنقل جانباً، لا يُحذف
$keep = "$j\before-restore-$(Get-Date -Format yyyyMMdd-HHmmss)"
New-Item -ItemType Directory $keep | Out-Null
Move-Item "$j\data\*.db*" $keep                 # القواعد وملفات -wal و-shm معها
Copy-Item "$b\data\*" "$j\data\" -Recurse -Force
foreach ($d in 'config','root','plugins') { if (Test-Path "$b\$d") { Copy-Item "$b\$d" $j -Recurse -Force } }
Start-Service JellyfinServer
```

بعدها «مزامنة كاملة» من لوحة الإدارة. الصور (`metadata`) إن ضاعت: تُنسخ من `F:\Sa7Backup\jellyfin-metadata\` إلى `$j\metadata\` و Jellyfin متوقف، أو تُترك ليبنيها فحص كامل. **لم تُجرَّب هذه الاستعادة على السيرفر.**

## 6. إذا تعطّل شيء

| العَرَض | أول خطوة |
|---|---|
| البوابة لا تفتح من الجوالات | `Get-Service Sa7*`، ثم `Start-Service` لما توقف. إن لم تبدأ خدمة: `deploy\verify\service-diagnose.ps1`، وناتجه في `logs\service-diagnose.txt`. |
| البوابة تفتح والأفلام لا تشتغل | الـ NAS: هل يُفتح `\\192.168.50.233\sa7-02` من السيرفر؟ ثم «تحديث المكتبة» (هل Jellyfin يعمل؟). ثم `deploy\verify\verify-us1.ps1`. |
| قناة متوقفة | الفصل 2، البند 7. |
| «النسخة الاحتياطية متأخرة» | `logs\maintenance\<اليوم>.log`: هل القرص `F:` موجود؟ وهل فيه مساحة؟ ثم `Start-ScheduledTask -TaskName Sa7Maintenance`. |
| «سجل Nginx غير مقروء» في الإحصاءات | هل يوجد `C:\Sa7Portal\nginx\logs\access.log`؟ أعد تشغيل `Sa7Nginx` ثم `Sa7Backend`. |
| بعد نشر: شيء كان يعمل لم يعد يعمل | `deploy\rollback.ps1`، ثم أرسل `logs\deploy.txt`. |
| أقسام ناقصة، أو أعمال على الـ NAS لا تظهر في البوابة | الفحص الشامل (قراءة فقط): `node deploy\verify\full-audit.mjs`، وتقريره في `logs\verify\full-audit.md`. لقسم واحد: `--library="اسم المكتبة"`. |
| سكربت الدُّفَع يتوقف: «named like … with a number after it» أو «two … libraries on the same folder» | مكتبة مكررة في Jellyfin. عرض ثم إزالة: `node deploy\verify\jf-twins.mjs` ثم `--apply`، ثم «مزامنة كاملة» من اللوحة (`libraries-plan.md`، «حراسة السكربت») |
| سكربت الدُّفَع يتوقف: «another copy of this script is changing the libraries» | نسخة أخرى منه تعمل: انتظر انتهاءها. لا تشغّله في نافذتين |
| سكربت الدُّفَع يتوقف: «holds seasons directly (S5, S6 …)» | المجلد فيه مواسم مسلسل واحد مباشرة. على الـ NAS: مجلد باسم المسلسل داخله، وتُنقل إليه مجلدات المواسم، ثم يُعاد الأمر (`libraries-plan.md`، «وادي الذئاب») |
| السيرفر أُعيد تشغيله | كل الخدمات تعود خلال 3 دقائق دون تدخل (SC-009). إن لم تعد: `service-diagnose.ps1`. |

**السجلات:**

| السجل | المكان |
|---|---|
| الخلفية | `logs\services\Sa7Backend.out.log` و`.err.log` |
| Nginx | `nginx\logs\error.log`، والطلبات في `access.log` (يُدوَّر يومياً، 30 يوماً) |
| البث | `logs\services\Sa7Live.out.log`، و`logs\live\<القناة>.log` |
| النشر والتنصيب | `logs\deploy.txt`، `logs\install.txt`، `logs\rollback.txt` |
| النسخ الاحتياطي | `logs\maintenance\<التاريخ>.log` |

---

## 7. التنصيب من الصفر

لسيرفر جديد، أو بعد إعادة تنصيب ويندوز. بالترتيب، وكل خطوة تقول ما تنتظره قبلها.

**ما يلزم قبل البدء:**
- ويندوز سيرفر بحساب مسؤول يقرأ مشاركات الـ QNAP.
- القرص `F:`.
- إن كانت عندك نسخة احتياطية: مجلدها من `F:\Sa7Backup\`.
- في المايكروتيك: إعفاء السيرفر من الـ NAT (T001 وT002)، ليصل كل مشترك بعنوانه الحقيقي.

### الخطوة 1: المتطلبات

```powershell
# انسخ deploy\install-prereqs.ps1 من المستودع إلى السيرفر، ثم:
powershell -ExecutionPolicy Bypass -File install-prereqs.ps1 -CheckOnly    # فحص فقط
powershell -ExecutionPolicy Bypass -File install-prereqs.ps1
```

- **ينصّب:** Node.js وGit وNginx (لا يشغّله) وWinSW، ومجلدات `C:\Sa7Portal`.
- **المصدر:** المواقع الرسمية فقط، مع فحص البصمات.

### الخطوة 2: الكود

المستودع يُسحب داخل `C:\Sa7Portal` نفسه، وفيه مجلدات الخطوة 1:

```powershell
cd C:\Sa7Portal
git init
git remote add origin https://github.com/falhomis-creator/sa7.git
git fetch origin
git checkout -t origin/main
```

### الخطوة 3: `.env`

- **من نسخة احتياطية:** انسخ `.env` منها إلى `C:\Sa7Portal\.env`.
- **وإلا:** انسخ `.env.example` إلى `.env`، والقيم الفارغة تملؤها الخطوات التالية:
  - سرّا البوابة من `install.ps1`.
  - حساب Jellyfin من `jf-setup.ps1`.
  - `FOOTBALL_DATA_TOKEN` من football-data.org (للمباريات).

### الخطوة 4: البيانات من النسخة الاحتياطية (إن وُجدت)

انسخ `sa7.db` و`live-encoders.json` و`data\maintenance.html` و`data\logos\` من النسخة إلى أماكنها: `data\` و`C:\Sa7Portal`.

### الخطوة 5: Jellyfin

1. نصّبه من jellyfin.org.
2. أنشئ حساب المدير.
3. حساب البوابة ومفتاحها:

   ```powershell
   cd C:\Sa7Portal
   powershell -ExecutionPolicy Bypass -File deploy\verify\jf-setup.ps1
   ```

   الطريقة اليدوية للاحتياط في الملحق.
4. إعداداته للبوابة:

   ```powershell
   node deploy\verify\jf-configure.mjs --dry-run
   node deploy\verify\jf-configure.mjs
   ```

   تشمل: شبكة الهوتسبوت محلية، ولا كتابة على الـ NAS، والعربية أولاً، والمجلد المؤقت على `F:`.
5. خدمة تعمل مع الإقلاع: أغلق تطبيق الدرج، ثم `deploy\verify\gate-jellyfin-service.ps1 -Apply` (T015).

### الخطوة 6: المكتبات

دفعة دفعة كما في `deploy\verify\libraries-plan.json`، الصغيرة أولاً:

```powershell
node deploy\verify\jf-libraries.mjs --batch=1             # عرض فقط
node deploy\verify\jf-libraries.mjs --batch=1 --apply
```

- تُعاد مع كل دفعة.
- مكتبة 80 تيرابايت تأخذ ساعات. البوابة تعمل على ما فُحص منها، فلا حاجة لانتظار الكل.

### الخطوة 7: البوابة

```powershell
powershell -ExecutionPolicy Bypass -File deploy\install.ps1
powershell -ExecutionPolicy Bypass -File deploy\deploy.ps1
powershell -ExecutionPolicy Bypass -File deploy\verify\verify-foundation.ps1
```

`install.ps1`:
- يولّد السرّين الناقصين في `.env`.
- يرحّل القاعدة، الجديدة أو المستعادة.
- يسجّل `Sa7Backend` و`Sa7Nginx` على المنفذ 8088.
- **يسأل WinSW مرتين** عن الحساب وكلمة مروره: `.\Administrator`، أو الحساب الذي يقرأ الـ NAS. أجب `y` عن «log on as a service». كلمة المرور لا تُحفظ في ملف.

### الخطوة 8: الحماية والمنفذ 80

```powershell
node deploy\verify\jf-bind-local.mjs --apply                 # Jellyfin على السيرفر نفسه فقط
powershell -ExecutionPolicy Bypass -File deploy\firewall.ps1                     # عرض فقط
powershell -ExecutionPolicy Bypass -File deploy\firewall.ps1 -Apply -TurnOnPublic
powershell -ExecutionPolicy Bypass -File deploy\cutover-port80.ps1               # عرض فقط
powershell -ExecutionPolicy Bypass -File deploy\cutover-port80.ps1 -Apply        # وقت هادئ
powershell -ExecutionPolicy Bypass -File deploy\verify\verify-mvp.ps1
```

`cutover-port80.ps1 -Apply` ينقل موقع IIS «media» من 80 إلى 8081، ويعطي 80 لـNginx.

### الخطوة 9: البث المباشر

1. أغلق OSCastPro وأي نافذة ffmpeg.
2. انسخ `deploy\live\live-encoders.example.json` إلى `C:\Sa7Portal\live-encoders.json`، واكتب فيه أجهزة الالتقاط، إن لم يأتِ من النسخة.
3. شغّل:

   ```powershell
   powershell -ExecutionPolicy Bypass -File deploy\live\install-live.ps1
   ```

4. في «القنوات المباشرة»: مجلد البث، والقنوات إن لم تأتِ مع القاعدة.

### الخطوة 10: ملفا VLC للأندرويد

صفحة `/get-vlc` تقدّمهما بلا إنترنت.

1. من `https://www.videolan.org/vlc/download-android.html`، اضغط «download the APK package from our mirrors»، وافتح مجلد أحدث نسخة.
2. حمّل `VLC-Android-<النسخة>-arm64-v8a.apk` و`VLC-Android-<النسخة>-armeabi-v7a.apk`.
3. ضعهما **بأسمائهما** في `C:\Sa7Portal\data\apps\`.
4. للتأكد: `http://127.0.0.1/api/vlc` يرد بـ`"available": true`.

### الخطوة 11: النسخ الاحتياطي اليومي

```powershell
powershell -ExecutionPolicy Bypass -File deploy\maintenance.ps1 -Install
Start-ScheduledTask -TaskName Sa7Maintenance
Get-Content C:\Sa7Portal\logs\maintenance\$(Get-Date -Format yyyy-MM-dd).log
```

المطلوب في آخر السجل: `[PASS] database backup` و`RESULT upkeep: OK`.

### الخطوة 12: اللوحة

1. `http://127.0.0.1/admin`.
2. كلمة مرور المدير تُضبط من السيرفر:

   ```powershell
   cd C:\Sa7Portal\backend
   node --env-file-if-exists=..\.env dist\admin\set-password.js fares
   ```

3. فعّل الأقسام الجديدة من «الأقسام والترتيب».
4. اضبط «الحماية والسرعة» إن لم تأتِ مع القاعدة.

### الخطوة 13: من جوال

- البوابة على `http://192.168.76.66`، وتشغيل فيلم.
- منافذ Jellyfin وIIS (`:8096` و`:81` و`:8080`) لا تُفتح من الجوال.

---

## ملحق: خطوات المراحل الأولى (للرجوع)

### حساب البوابة في Jellyfin يدوياً (احتياط لـ`jf-setup.ps1`، T006)

البوابة لا تستخدم حساب المدير أبداً، بل حساباً محدوداً اسمه `sa7-portal`.

1. `http://127.0.0.1:8096` بحساب المدير ← لوحة التحكم ← المستخدمون ← إضافة مستخدم.
2. الاسم: `sa7-portal`، وكلمة مرور قوية، و«تمكين الوصول لكل المكتبات».
3. في الملف الشخصي للحساب:

   | الخيار | الحالة |
   |---|---|
   | إدارة الخادم (Administrator) | ❌ |
   | تشغيل الوسائط | ✅ |
   | الصوت الذي يحتاج تحويلاً | ✅ |
   | الفيديو الذي يحتاج تحويلاً | ❌ |
   | تغيير الحاوية دون إعادة ترميز (remuxing) | ✅ |
   | تنزيل الوسائط | ❌ |
   | التحكم في الأجهزة الأخرى والمشاركة | ❌ |

4. لوحة التحكم ← مفاتيح API ← (+) باسم `Sa7Portal`.
5. التوكن والمعرّف والمفتاح تُكتب في `.env`. `jf-probe.mjs` يسأل عنها ويحفظها.

### فحوصات المرحلة 0 (T016) واختبار الجوالات (T010)

```powershell
cd C:\Sa7Portal
powershell -ExecutionPolicy Bypass -File deploy\verify\verify-phase0.ps1    # نحو 10 دقائق، -SkipLoad يتخطى اختبار الضغط
node deploy\verify\phone-test.mjs                                          # ثم من الجوالات http://192.168.76.66:8088، وCtrl+C في الآخر
```

- النتائج في `logs\phase0\`.
- لا يغيّران شيئاً في النظام. `phone-test.mjs` يفتح المنفذ 8088 في جدار الحماية باسم «Sa7 Portal test 8088».

### تفعيل قسم من سطر الأوامر (قبل صفحة «الأقسام والترتيب»)

```powershell
cd C:\Sa7Portal\backend
node --env-file-if-exists=..\.env dist\cli\section.js --list
node --env-file-if-exists=..\.env dist\cli\section.js --activate 1      # أو --hide أو --pending
```
