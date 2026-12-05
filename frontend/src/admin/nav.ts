// T068 — The admin pages of Phase 5 (US3). Later stories add their own (channels T079,
// announcements T094, requests T095, reports T096, matches T101, picks T106, statistics T113, NAS
// folders ق-02): one line here and one route in AdminApp.tsx. Downloads have no page of their own: the permission is
// on the tab, the section and the title (T109), the speed on "الحماية والسرعة" (T110).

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
  { path: 'sections', label: 'الأقسام والترتيب', about: 'ترتيب الأقسام والتبويبات، الإخفاء، الاسم الظاهر، وتفعيل المكتبات الجديدة.', task: 'T069' },
  { path: 'protection', label: 'الحماية والسرعة', about: 'سقف السرعة، عدد الاتصالات، البرامج المحظورة، ووضع الصيانة.', task: 'T070' },
  { path: 'scan', label: 'تحديث المكتبة', about: 'فحص الملفات الجديدة على الـ NAS ومزامنة الفهرس، مع عرض التقدم.', task: 'T073' },
  // decision ق-02
  { path: 'nas-folders', label: 'مجلدات الـ NAS', about: 'مجلدات فيها وسائط ولا تتبع أي مكتبة: الجديدة التي تنتظرك، والمعروفة، والمتجاهَلة، وفحصها الآن.', task: 'ق-02' },
  { path: 'channels', label: 'القنوات المباشرة', about: 'إضافة القنوات وترتيبها وشعاراتها ومجموعاتها، ومجلد البث المباشر.', task: 'T079' },
  { path: 'announcements', label: 'الإعلانات', about: 'العروض والأخبار وإعلانات الصيانة أعلى صفحات المشتركين، بمواعيدها وترتيبها.', task: 'T094' },
  { path: 'requests', label: 'الطلبات', about: 'ما طلبه المشتركون من أفلام ومسلسلات، الأكثر طلباً أولاً، وربطها بالعمل حين يتوفر.', task: 'T095' },
  { path: 'matches', label: 'المباريات', about: 'كارت مباريات اليوم: البطولات، القنوات الناقلة، الأسماء العربية، والمباريات اليدوية.', task: 'T101' },
  { path: 'picks', label: 'المختارات', about: 'أعمال ترشّحها بنفسك ليقترحها «اقترح لي سهرة»، ولو بلا تقييم كالأعمال المحلية واليمنية.', task: 'T106' },
  { path: 'genres', label: 'التصنيفات', about: 'الاسم الذي يراه المشترك لكل تصنيف، وأيها خيار في «اقترح لي سهرة».', task: 'T107' },
  { path: 'reports', label: 'البلاغات', about: 'مشكلات أبلغ عنها المشتركون مجمّعة بالعمل، الإخفاء المؤقت، وتصحيح شارة اللغة.', task: 'T096' },
  { path: 'blocked', label: 'المحاولات المرفوضة', about: 'برامج التحميل والروابط المنسوخة والمنتهية التي رفضها السيرفر.', task: 'T074' },
];
