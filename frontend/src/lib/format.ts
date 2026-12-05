// Numbers and counted words for the whole interface. Owner decision with T047: Western digits
// everywhere (1963, 7.9, 21:45), as on the quality badges. Every page formats numbers through
// these functions, never with an Arabic locale of its own.

const whole = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 0 });
const grouped = new Intl.NumberFormat('en-US', { useGrouping: true, maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 1 });

/** Years, episode numbers: 1963. */
export const num = (n: number): string => whole.format(n);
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
