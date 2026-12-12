// T068 — The admin pages of Phase 5 (US3). Later stories add their own (channels T079,
// announcements T094, requests T095, reports T096, matches T101, picks T106, statistics T113, NAS
// folders ق-02, downloads ق-01, stale content ق-09, free cards ق-11): one line here and one route in AdminApp.tsx. The permission to
// download is on the tab, the section and the title (T109), the general speed on "الحماية
// والسرعة" (T110); who downloads, and a speed for one subscriber, are on "التحميل" (ق-01).

export interface AdminPage {
  /** Path under /admin. */
  path: string;
  label: string;
  /** One line on the overview page. */
  about: string;
  /** The task that builds it; shown until then. */
  task: string;
}

export const ADMIN_PAGES: readonly AdminPage[] = [
  // T113, decision ن7: the first page; /admin opens it
  { path: 'stats', label: 'الإحصاءات', about: 'من يشغّل الآن، الأجهزة ومسارات التشغيل، الأعمال التي تحتاج VLC أو تحويلاً، البث والاتصالات المرفوضة.', task: 'T113' },
  // decision ق-01
  // decision ق-14 (T138): everything in the portal and on the NAS, side by side
  { path: 'content-tree', label: 'شجرة المحتوى', about: 'كل ما في البوابة كما يراه المشتركون وكل ما على الـ NAS، وأمام كل مجلد وعمل ملفاته هنا وهناك وحكمه، وما لم يُربط أو لم يظهر.', task: 'T138' },
  { path: 'downloads', label: 'التحميل', about: 'من يحمّل الآن وكم حمّل، ملخص اليوم و7 و30 يوماً، الأكثر تحميلاً، وسرعة تحميل خاصة لمشترك بعينه.', task: 'ق-01' },
  { path: 'sections', label: 'الأقسام والترتيب', about: 'ترتيب الأقسام والتبويبات، الإخفاء، الاسم الظاهر، وتفعيل المكتبات الجديدة.', task: 'T069' },
  { path: 'protection', label: 'الحماية والسرعة', about: 'سقف السرعة، عدد الاتصالات، البرامج المحظورة، ووضع الصيانة.', task: 'T070' },
  { path: 'scan', label: 'تحديث المكتبة', about: 'فحص الملفات الجديدة على الـ NAS ومزامنة الفهرس، مع عرض التقدم.', task: 'T073' },
  // decision ق-02
  { path: 'nas-folders', label: 'مجلدات الـ NAS', about: 'مجلدات فيها وسائط ولا تتبع أي مكتبة: الجديدة التي تنتظرك، والمعروفة، والمتجاهَلة، وفحصها الآن.', task: 'ق-02' },
  // decision ق-09
  { path: 'stale', label: 'المحتوى الراكد وتوفير المساحة', about: 'ما لا يشاهده أحد ويأخذ مساحة على الـ NAS، الأكبر أولاً، والأعمال المكررة؛ تقرير ومسارات تُنسخ، بلا حذف.', task: 'T127' },
  { path: 'channels', label: 'القنوات المباشرة', about: 'إضافة القنوات وترتيبها وشعاراتها ومجموعاتها، ومجلد البث المباشر.', task: 'T079' },
  { path: 'announcements', label: 'الإعلانات', about: 'العروض والأخبار وإعلانات الصيانة أعلى صفحات المشتركين، بمواعيدها وترتيبها.', task: 'T094' },
  { path: 'requests', label: 'الطلبات', about: 'ما طلبه المشتركون من أفلام ومسلسلات، الأكثر طلباً أولاً، وربطها بالعمل حين يتوفر.', task: 'T095' },
  { path: 'matches', label: 'المباريات', about: 'كارت مباريات اليوم: البطولات، القنوات الناقلة، الأسماء العربية، والمباريات اليدوية.', task: 'T101' },
  // decision ق-11: the network cards the portal gives away (T129.2 on; the three ways of giving them come with T129.3 to T129.5)
  { path: 'cards', label: 'الكروت المجانية', about: 'كروت الشبكة التي توزّعها البوابة على المشتركين: الفئات ورصيدها، رفع الكروت، السقف اليومي ومنع التكرار، وسجل الفائزين.', task: 'T129' },
  // T135 (decision ق-12): what the MikroTik's sign-in pages show around the card
  { path: 'hotspot', label: 'نافذة الهوتسبوت', about: 'ما تعرضه صفحات دخول الميكروتك حول الكرت: التوقع المفتوح ونصك ورابط الاستراحة، وتشغيلها وإيقافها.', task: 'T135' },
  { path: 'picks', label: 'المختارات', about: 'أعمال ترشّحها بنفسك ليقترحها «اقترح لي سهرة»، ولو بلا تقييم كالأعمال المحلية واليمنية.', task: 'T106' },
  { path: 'genres', label: 'التصنيفات', about: 'الاسم الذي يراه المشترك لكل تصنيف، وأيها خيار في «اقترح لي سهرة».', task: 'T107' },
  { path: 'reports', label: 'البلاغات', about: 'مشكلات أبلغ عنها المشتركون مجمّعة بالعمل، الإخفاء المؤقت، وتصحيح شارة اللغة.', task: 'T096' },
  { path: 'blocked', label: 'المحاولات المرفوضة', about: 'برامج التحميل والروابط المنسوخة والمنتهية التي رفضها السيرفر.', task: 'T074' },
];
