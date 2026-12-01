// Arabic names for audio and subtitle tracks (contract 2, FileInfo; 3.9 audio and subtitles).
// Shown in the player's track menus, so they must read naturally for a subscriber.

import { isArabicLanguage } from '../jellyfin/mapping.js';

const LANGUAGES: Record<string, string> = {
  en: 'الإنجليزية', eng: 'الإنجليزية', fr: 'الفرنسية', fre: 'الفرنسية', fra: 'الفرنسية', tr: 'التركية', tur: 'التركية',
  hi: 'الهندية', hin: 'الهندية', ur: 'الأردية', urd: 'الأردية', fa: 'الفارسية', per: 'الفارسية', fas: 'الفارسية',
  es: 'الإسبانية', spa: 'الإسبانية', de: 'الألمانية', ger: 'الألمانية', deu: 'الألمانية', it: 'الإيطالية', ita: 'الإيطالية',
  ja: 'اليابانية', jpn: 'اليابانية', ko: 'الكورية', kor: 'الكورية', zh: 'الصينية', chi: 'الصينية', zho: 'الصينية',
  ru: 'الروسية', rus: 'الروسية', pt: 'البرتغالية', por: 'البرتغالية', id: 'الإندونيسية', ind: 'الإندونيسية',
  ms: 'الملايوية', may: 'الملايوية', msa: 'الملايوية', ta: 'التاميلية', tam: 'التاميلية', te: 'التيلوغوية', tel: 'التيلوغوية',
  ml: 'المالايالامية', mal: 'المالايالامية', he: 'العبرية', heb: 'العبرية', ku: 'الكردية', kur: 'الكردية', so: 'الصومالية', som: 'الصومالية',
};

/** "ara" -> "العربية", "eng" -> "الإنجليزية", unknown -> the track's own title, else "مسار 3". */
export function trackLabel(lang: string | null, title: string | null, index: number): string {
  if (isArabicLanguage(lang)) return 'العربية';
  const code = (lang ?? '').toLowerCase().split(/[-_]/)[0] ?? '';
  const name = LANGUAGES[code];
  if (name) return name;
  const t = (title ?? '').trim();
  return t ? t.slice(0, 40) : `مسار ${index}`;
}
