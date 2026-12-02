// T069 — The icons a section or a tab may have (data-model.md "tabs.icon": a name from a fixed set).
// The same names as SECTION_ICONS in backend/src/admin/sections.ts (tests/sections-admin.test.tsx
// compares the two lists). Simple strokes in currentColor, 24x24, like app/icons.tsx.
import type { SVGProps } from 'react';

type P = SVGProps<SVGSVGElement>;
const S = ({ children, ...p }: P) => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" {...p}>
    {children}
  </svg>
);

export const SECTION_ICONS = {
  film: { label: 'أفلام', draw: (p: P) => <S {...p}><rect x="3" y="4" width="18" height="16" rx="2" /><path d="M7 4v16M17 4v16M3 9h4M3 15h4M17 9h4M17 15h4" /></S> },
  tv: { label: 'مسلسلات', draw: (p: P) => <S {...p}><rect x="3" y="6" width="18" height="12" rx="2" /><path d="m8 3 4 3 4-3M8 21h8" /></S> },
  sparkles: { label: 'منوعات', draw: (p: P) => <S {...p}><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2 2M16 16l2 2M6 18l2-2M16 8l2-2" /></S> },
  music: { label: 'صوتيات', draw: (p: P) => <S {...p}><path d="M9 18V5l11-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="17" cy="16" r="3" /></S> },
  mic: { label: 'شيلات وقصائد', draw: (p: P) => <S {...p}><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0 0 14 0M12 18v3" /></S> },
  star: { label: 'مميز', draw: (p: P) => <S {...p}><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2-5.5-2.9-5.5 2.9 1-6.2L3 9.6l6.2-.9z" /></S> },
  globe: { label: 'أجنبي', draw: (p: P) => <S {...p}><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" /></S> },
  kids: { label: 'أطفال', draw: (p: P) => <S {...p}><circle cx="12" cy="7" r="3" /><path d="M6 21v-2a6 6 0 0 1 12 0v2M9 13l-3 3M15 13l3 3" /></S> },
  theater: { label: 'مسرحيات', draw: (p: P) => <S {...p}><path d="M4 4h9v7a4.5 4.5 0 0 1-9 0zM11 9h9v7a4.5 4.5 0 0 1-9 0" /><path d="M7 8h.01M10 8h.01M14 13h.01M17 13h.01" /></S> },
  book: { label: 'وثائقي', draw: (p: P) => <S {...p}><path d="M4 5a2 2 0 0 1 2-2h13v16H6a2 2 0 0 0-2 2zM4 21V5M8 7h7" /></S> },
  ball: { label: 'رياضة', draw: (p: P) => <S {...p}><circle cx="12" cy="12" r="9" /><path d="m12 7 4 3-1.5 4.5h-5L8 10zM12 3v4M21 10l-5 0M3 10h5M7 20l2-5.5M17 20l-2-5.5" /></S> },
  heart: { label: 'مختارات', draw: (p: P) => <S {...p}><path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z" /></S> },
} as const;

export type SectionIconName = keyof typeof SECTION_ICONS;
export const ICON_NAMES = Object.keys(SECTION_ICONS) as SectionIconName[];

export function SectionIcon({ icon: name, ...p }: { icon: string | null | undefined } & P) {
  const icon = name && name in SECTION_ICONS ? SECTION_ICONS[name as SectionIconName] : null;
  return icon ? icon.draw(p) : null;
}
