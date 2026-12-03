// "More" page: everything that is not in the bottom bar. Items are enabled as their stories land.
import { Link } from 'react-router';
import { BUILD } from '../lib/api';

const ITEMS: { label: string; note: string; to?: string }[] = [
  { label: 'الأقسام', note: 'أفلام، مسلسلات، وكل الأقسام', to: '/browse' },
  { label: 'مركز التحميل', note: 'برامج وتطبيقات للتحميل' },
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
            {i.to ? (
              <Link to={i.to} className="flex items-center justify-between px-4 py-3.5 hover:bg-surface-2">
                <span>{i.label}</span>
                <span className="text-sm text-muted">{i.note}</span>
              </Link>
            ) : (
              <div className="flex items-center justify-between px-4 py-3.5">
                <span>{i.label}</span>
                <span className="text-sm text-faint">{i.note} · قريباً</span>
              </div>
            )}
          </li>
        ))}
      </ul>
      <p className="text-center text-xs text-faint">
        نسخة الواجهة <span dir="ltr">{BUILD}</span>
      </p>
    </div>
  );
}
