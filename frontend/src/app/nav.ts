// The five main destinations (bottom bar on phones, top bar on wider screens).
import { HeartIcon, HistoryIcon, HomeIcon, LiveIcon, MoreIcon, SearchIcon } from './icons';

export const NAV = [
  { to: '/', label: 'الرئيسية', Icon: HomeIcon, end: true },
  { to: '/live', label: 'البث المباشر', short: 'البث', Icon: LiveIcon, end: false },
  { to: '/search', label: 'البحث', Icon: SearchIcon, end: false },
  { to: '/favorites', label: 'مفضلتي', Icon: HeartIcon, end: false },
  { to: '/more', label: 'المزيد', Icon: MoreIcon, end: false },
] as const;

/**
 * Decision ق-04: "سجل المشاهدة" is not a sixth place in the bottom bar (five fit a phone). It is in
 * the top bar: a button on phones and tablets, a link beside "مفضلتي" on wider screens; and "مفضلتي" and it
 * lead to each other (components/LibraryTabs.tsx).
 */
export const HISTORY = { to: '/history', label: 'سجل المشاهدة', Icon: HistoryIcon, end: false } as const;
