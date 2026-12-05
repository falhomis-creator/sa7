// T089 — "المساعدة" (FR-506, and the edge cases of the spec that the subscriber must know): how
// to watch, VLC, what the phone keeps and how to clear it, the live channels, and what the
// messages of the player mean. Only what the portal does today; later stories add their parts.
import type { ReactNode } from 'react';
import { Link } from 'react-router';
import { AddToHomeSteps } from '../components/AddToHome';
import { ClearDeviceData } from '../components/ClearDeviceData';

function Part({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="space-y-2 rounded-card border border-line bg-surface p-4">
      <h2 id={id} className="text-lg font-bold">
        {title}
      </h2>
      <div className="space-y-2 leading-relaxed text-muted [&_strong]:text-ink">{children}</div>
    </section>
  );
}

export default function Help() {
  return (
    <div className="mx-auto max-w-2xl space-y-4">
      <h1 className="text-xl font-bold">المساعدة</h1>

      <Part id="help-watch" title="كيف تشاهد">
        <p>
          افتح العمل واضغط <strong>تشغيل</strong>. أكثر الأفلام والحلقات تعمل داخل المتصفح مباشرة. ما لا يشغّله متصفحك (صيغ قديمة مثل RMVB، أو صوت لا يعرفه) يُفتح في{' '}
          <strong>VLC</strong> وحده، وتقول لك الصفحة السبب.
        </p>
        <p>
          زر <strong>افتح في VLC</strong> موجود دائماً تحت الصورة، حتى للأعمال التي تعمل في المتصفح. ومن يفضّل VLC دائماً يختار «شغّل دائماً في VLC على هذا الجهاز».
        </p>
        <p>الحلقة في VLC تُفتح مع بقية حلقات الموسم، فينتقل VLC إلى الحلقة التالية وحده.</p>
        <p>
          عمل لا يشتغل، أو بلا صوت، أو ترجمته متأخرة؟ اضغط <strong>أبلغ عن مشكلة</strong> تحت الصورة أو أسفل صفحة العمل واختر المشكلة: يصلنا مع تفاصيل الملف وجهازك فنصلحه.
        </p>
      </Part>

      <Part id="help-vlc" title="تثبيت VLC">
        <p>
          VLC برنامج مجاني يشغّل كل الصيغ. على الأندرويد ثبّته من صفحة <Link to="/get-vlc" className="font-medium text-accent hover:underline">تحميل VLC</Link>{' '}
          وعلى الآيفون من App Store (يحتاج إنترنت).
        </p>
      </Part>

      <Part id="help-request" title="لم تجد فيلماً أو مسلسلاً؟">
        <p>
          اطلبه من صفحة <Link to="/request" className="font-medium text-accent hover:underline">اطلب فيلماً أو مسلسلاً</Link> (في «المزيد»، وتحت البحث حين لا يجد شيئاً). إن
          طلبه غيرك قبلك يُضاف طلبك إليه، والأكثر طلباً يُوفَّر أولاً. حالة طلباتك في الصفحة نفسها، وحين يتوفر العمل يظهر زر «شاهده الآن».
        </p>
        <p>لكل جهاز عدد محدود من الطلبات الجديدة كل يوم. وأرقام طلباتك محفوظة على جهازك فقط، كالمفضلة: مسح بيانات المتصفح يضيّع «طلباتي» لا الطلبات نفسها.</p>
      </Part>

      <Part id="help-continue" title="أكمل المشاهدة والمفضلة">
        <p>
          البوابة تتذكر <strong>على جهازك نفسه</strong> أين توقفت في كل فيلم وحلقة، وآخر حلقة شاهدتها من كل مسلسل، ومفضلتك. تعود من الدقيقة نفسها، ويظهر ما لم تكمله في «أكمل المشاهدة» أول الرئيسية.
        </p>
        <p>
          وكل ما شاهدته تجده في <Link to="/history" className="font-medium text-accent hover:underline">سجل المشاهدة</Link> (زر الساعة أعلى الصفحة، أو من «مفضلتي»): الأحدث
          أولاً، حتى ما أكملته، وبضغطة تعود إلى حيث توقفت. ومنه تحذف عملاً واحداً أو تمسح السجل كله.
        </p>
        <p>
          لا يُحفظ شيء من ذلك على السيرفر: جهاز آخر لا يرى شيئاً منه، و<strong>مسح بيانات المتصفح أو التصفح الخفي يضيّعه</strong>. ما يُشاهَد في VLC يتذكر VLC دقيقته بنفسه.
        </p>
      </Part>

      <Part id="help-home" title="أضف «نت صح» إلى شاشتك الرئيسية">
        <p>تُفتح البوابة من أيقونتها مثل أي تطبيق: على الآيفون بملء الشاشة، وعلى الأندرويد في المتصفح.</p>
        <h3 className="pt-1 font-medium text-ink">الآيفون (من Safari)</h3>
        <AddToHomeSteps way="ios" />
        <h3 className="pt-1 font-medium text-ink">الأندرويد</h3>
        <AddToHomeSteps way="android" />
        <p className="text-sm">في متصفح سامسونج: زر القائمة أسفل الشاشة ← «إضافة صفحة إلى» ← «الشاشة الرئيسية».</p>
      </Part>

      <Part id="help-live" title="البث المباشر">
        <p>
          القنوات في «البث». اختر قناة فتعمل في الصفحة، وتحتها بقية القنوات للتنقل. القناة المعلَّمة <strong>متوقفة</strong> قد تعود بعد قليل. وزر «افتح في VLC» على كل قناة.
        </p>
      </Part>

      <Part id="help-trouble" title="إن توقف التشغيل">
        <p>
          <strong>الصورة وقفت:</strong> الصفحة تحاول وحدها من الثانية نفسها. إن ظهرت «توقف التشغيل أكثر من مرة» فاضغط «حاول مرة أخرى»، أو جرّب العمل في VLC.
        </p>
        <p>
          <strong>«هناك مشاهدات كثيرة من جهازك»:</strong> أغلق التشغيل في الصفحات والتطبيقات الأخرى على جهازك (وبرامج التحميل)، ثم حاول مرة أخرى.
        </p>
        <p>
          <strong>«التشغيل متوقف مؤقتاً»:</strong> صيانة أو عطل قصير. حاول بعد قليل.
        </p>
      </Part>

      <Part id="help-clear" title="امسح بياناتي من هذا الجهاز">
        <p>يمسح ما تحفظه البوابة على هذا الجهاز وحده: أكمل المشاهدة، وسجل المشاهدة، والمفضلة، وتفضيل VLC، وآخر قناة.</p>
        <ClearDeviceData />
      </Part>
    </div>
  );
}
