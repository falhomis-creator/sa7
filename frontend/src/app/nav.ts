// The five main destinations (bottom bar on phones, top bar on wider screens).
import { HeartIcon, HomeIcon, LiveIcon, MoreIcon, SearchIcon } from './icons';

export const NAV = [
  { to: '/', label: 'الرئيسية', Icon: HomeIcon, end: true },
  { to: '/live', label: 'البث المباشر', short: 'البث', Icon: LiveIcon, end: false },
  { to: '/search', label: 'البحث', Icon: SearchIcon, end: false },
  { to: '/favorites', label: 'مفضلتي', Icon: HeartIcon, end: false },
  { to: '/more', label: 'المزيد', Icon: MoreIcon, end: false },
] as const;
