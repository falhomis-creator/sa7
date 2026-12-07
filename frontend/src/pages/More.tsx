// "More" page: everything that is not in the bottom bar.
// T111: the line "مركز التحميل · قريباً" is gone with the centre itself (cancelled 2026-12-03);
// every line left opens a page, so there is no "soon" state any more.
// T129.6: «كروتي», the free cards won on this phone.
import { Link } from 'react-router';
import { BUILD } from '../lib/api';

const ITEMS: { label: string; note: string; to: string }[] = [
  { label: 'الأقسام', note: 'أفلام، مسلسلات، وكل الأقسام', to: '/browse' },
  { label: 'سجل المشاهدة', note: 'ما شاهدته على هذا الجهاز', to: '/history' },
  { label: 'كروتي', note: 'الكروت المجانية التي ربحتها', to: '/my-cards' },
  { label: 'اطلب فيلماً أو مسلسلاً', note: 'وحالة طلباتي', to: '/request' },
  { label: 'تحميل VLC', note: 'لتشغيل الصيغ القديمة', to: '/get-vlc' },
  { label: 'المساعدة', note: 'كيف تشاهد، وامسح بياناتي', to: '/help' },
];

export default function More() {
  return (
    <div className="space-y-6">
      <h1 className="text-xl font-bold">المزيد</h1>
      <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface">
        {ITEMS.map((i) => (
          <li key={i.label}>
            <Link to={i.to} className="flex items-center justify-between px-4 py-3.5 hover:bg-surface-2">
              <span>{i.label}</span>
              <span className="text-sm text-muted">{i.note}</span>
            </Link>
          </li>
        ))}
      </ul>
      <p className="text-center text-xs text-faint">
        نسخة الواجهة <span dir="ltr">{BUILD}</span>
      </p>
    </div>
  );
}
