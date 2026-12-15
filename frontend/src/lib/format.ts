// Numbers and counted words for the whole interface. Owner decision with T047: Western digits
// everywhere (1963, 7.9, 21:45), as on the quality badges. Every page formats numbers through
// these functions, never with an Arabic locale of its own.

const whole = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 0 });
const grouped = new Intl.NumberFormat('en-US', { useGrouping: true, maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 1 });

/** Years, episode numbers: 1963. */
export const num = (n: number): string => whole.format(n);
/**
 * ق-08: the years a title shows. A series that began in 2024 and has a part of 2026: both.
 * Any other title: its one year. A series with no year of its own shows its newest (its year folder's).
 */
export interface YearSpan {
  from: number;
  /** Only when it is later than from. */
  to: number | null;
}
export function yearSpan(t: { year: number | null; latestYear?: number | null }): YearSpan | null {
  const latest = t.latestYear ?? null;
  if (t.year === null) return latest === null ? null : { from: latest, to: null };
  return { from: t.year, to: latest !== null && latest > t.year ? latest : null };
}
/** "2024", or "2024 – 2026" (shown inside dir="ltr": the year it began first, as the digits are read). */
export const yearsText = (s: YearSpan): string => (s.to === null ? num(s.from) : `${num(s.from)} – ${num(s.to)}`);
/** The same for a screen reader: "من 2024 إلى 2026". */
export const yearsSpoken = (s: YearSpan): string => (s.to === null ? num(s.from) : `من ${num(s.from)} إلى ${num(s.to)}`);

/** Counts that can run into thousands: 1,244. */
export const count = (n: number): string => grouped.format(n);
/** Ratings: 7.9. */
export const rating = (n: number): string => oneDecimal.format(n);

/**
 * A number with its counted word, by the rules of Arabic (the last two digits decide):
 *   0 -> "لا أعمال", 1 -> "عمل واحد", 2 -> "عملان"
 *   x03-x10 -> "5 أعمال", "105 أعمال"          (plural)
 *   x11-x99 -> "11 عملاً", "1,244 عملاً"       (singular, accusative)
 *   x00-x02 from 100 -> "100 عمل", "1,000 عمل", "102 عمل" (singular)
 */
export interface CountForms {
  one: string;
  two: string;
  /** 3-10 */
  few: string;
  /** 11-99 */
  many: string;
  /** hundreds and thousands */
  unit: string;
  none: string;
}
export function counted(n: number, forms: CountForms): string {
  if (n === 0) return forms.none;
  if (n === 1) return forms.one;
  if (n === 2) return forms.two;
  const r = n % 100;
  if (r >= 3 && r <= 10) return `${count(n)} ${forms.few}`;
  if (r <= 2) return `${count(n)} ${forms.unit}`;
  return `${count(n)} ${forms.many}`;
}

export const SEASONS: CountForms = { one: 'موسم واحد', two: 'موسمان', few: 'مواسم', many: 'موسماً', unit: 'موسم', none: 'لا مواسم' };
export const TITLES: CountForms = { one: 'عمل واحد', two: 'عملان', few: 'أعمال', many: 'عملاً', unit: 'عمل', none: 'لا أعمال' };
export const HOURS: CountForms = { one: 'ساعة', two: 'ساعتان', few: 'ساعات', many: 'ساعة', unit: 'ساعة', none: '' };
export const MINUTES: CountForms = { one: 'دقيقة', two: 'دقيقتان', few: 'دقائق', many: 'دقيقة', unit: 'دقيقة', none: '' };
export const RESULTS: CountForms = { one: 'نتيجة واحدة', two: 'نتيجتان', few: 'نتائج', many: 'نتيجة', unit: 'نتيجة', none: 'لا نتائج' };
export const EPISODES: CountForms = { one: 'حلقة واحدة', two: 'حلقتان', few: 'حلقات', many: 'حلقة', unit: 'حلقة', none: 'لا حلقات' };
export const DAYS: CountForms = { one: 'يوم واحد', two: 'يومين', few: 'أيام', many: 'يوماً', unit: 'يوم', none: '' };
export const DEVICES: CountForms = { one: 'جهاز واحد', two: 'جهازان', few: 'أجهزة', many: 'جهازاً', unit: 'جهاز', none: 'لا أجهزة' };
export const TIMES: CountForms = { one: 'مرة واحدة', two: 'مرتان', few: 'مرات', many: 'مرة', unit: 'مرة', none: 'لا مرات' };
export const FILES: CountForms = { one: 'ملف واحد', two: 'ملفان', few: 'ملفات', many: 'ملفاً', unit: 'ملف', none: 'لا ملفات' };
export const MATCHES: CountForms = { one: 'مباراة واحدة', two: 'مباراتان', few: 'مباريات', many: 'مباراة', unit: 'مباراة', none: 'لا مباريات' };
export const FOLDERS: CountForms = { one: 'مجلد واحد', two: 'مجلدان', few: 'مجلدات', many: 'مجلداً', unit: 'مجلد', none: 'لا مجلدات' };

/** 6120 -> "ساعة و42 دقيقة", 2580 -> "43 دقيقة", 7200 -> "ساعتان", 40 -> "دقيقة". Rounded to the minute. */
export function duration(seconds: number | null): string {
  if (seconds === null || !(seconds > 0)) return '';
  const total = Math.max(1, Math.round(seconds / 60));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return [h ? counted(h, HOURS) : '', m ? counted(m, MINUTES) : ''].filter(Boolean).join(' و');
}

/** 734003200 -> "700 ميجابايت", 1610612736 -> "1.5 جيجابايت"; nothing for an unknown size. */
export function fileSize(bytes: number | null): string {
  if (bytes === null || !(bytes > 0)) return '';
  // each unit is left when its rounded number would reach the next one: never "1024 كيلوبايت"
  const kb = Math.max(1, Math.round(bytes / 1024));
  if (kb < 1024) return `${num(kb)} كيلوبايت`;
  const mb = Math.round(bytes / 1_048_576);
  return mb < 1000 ? `${num(mb)} ميجابايت` : `${rating(bytes / 1_073_741_824)} جيجابايت`;
}

/** 1455 -> "24:15", 3727 -> "1:02:07": a place in a film as a player's clock shows it (decision ق-04). */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const two = (n: number): string => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${num(h)}:${two(m)}:${two(s % 60)}` : `${num(m)}:${two(s % 60)}`;
}

/** Yemen keeps UTC+3 all year: its day number, for "today" and "yesterday". */
const yemenDay = (s: number): number => Math.floor((s + 3 * 3600) / 86_400);

/**
 * When something happened, as the history says it, in Yemen time whatever the phone's own zone
 * (as the matches card does): "اليوم 9:45 م", "أمس 9:45 م", "3 ديسمبر، 9:45 م", and with the year
 * alone once it is another year: "3 ديسمبر 2025". Both in seconds since 1970.
 */
export function watchedWhen(atS: number, nowS: number): string {
  const at = new Date(atS * 1000);
  if (Number.isNaN(at.getTime())) return '';
  const zone = { timeZone: 'Asia/Aden', numberingSystem: 'latn' } as const;
  const time = at.toLocaleTimeString('ar', { ...zone, hour: 'numeric', minute: '2-digit' });
  const days = yemenDay(nowS) - yemenDay(atS);
  if (days <= 0) return `اليوم ${time}`;
  if (days === 1) return `أمس ${time}`;
  const year = (s: number): number => new Date((s + 3 * 3600) * 1000).getUTCFullYear();
  if (year(atS) !== year(nowS)) return at.toLocaleDateString('ar', { ...zone, day: 'numeric', month: 'long', year: 'numeric' });
  return `${at.toLocaleDateString('ar', { ...zone, day: 'numeric', month: 'long' })}، ${time}`;
}
