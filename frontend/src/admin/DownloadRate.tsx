// T110 — The download speed policy as the owner reads and sets it (FR-1504; contract 6.2, 6.4, 6.6).
//
// One control for every level (tab, section, title, episode): follow the level above, a fixed speed
// in MB/s (0 = no cap), or a percentage of the video's length with the quick choices 100, 50, 30,
// 25 and 20. And the words for what applies now: the policy, where it comes from, the speed of one
// download and how long it takes.
//
// The numbers of a real file come from the server (admin/titles.ts). downloadRate() below is the
// same formula (backend/src/downloads/rate.ts), kept here only for the worked example on the
// "الحماية والسرعة" page while the owner types; tests/download-rate.test.ts holds both to the
// examples of data-model.md.

import { duration } from '../lib/format';

export type RateMode = 'fixed' | 'ratio';
export interface RatePolicy {
  mode: RateMode;
  value: number;
}
export type RateChoice = RatePolicy | { mode: 'inherit'; value: null };
export type RateFrom = 'global' | 'tab' | 'section' | 'title' | 'episode';
export interface EffectiveRate extends RatePolicy {
  from: RateFrom;
}
export interface DownloadSettings {
  mbps: number;
  ratioMaxMbps: number;
  conn: number;
}

export const MB = 1_048_576;
export const FLOOR_BPS = 102_400;
export const QUICK_PERCENTS = [100, 50, 30, 25, 20] as const;
export const FROM_LABEL: Record<RateFrom, string> = { global: 'الإعداد العام', tab: 'القسم الرئيسي', section: 'القسم الفرعي', title: 'العمل', episode: 'الحلقة' };

/** Bytes per second of one download; 0 = no cap. The backend's formula, for the worked example. */
export function downloadRate(p: RatePolicy, file: { size: number; durationS: number | null }, s: DownloadSettings): number {
  let budget: number;
  if (p.mode === 'fixed') budget = p.value * MB;
  else if (!(file.size > 0) || !file.durationS || !(file.durationS > 0)) budget = s.mbps * MB;
  else {
    budget = file.size / (file.durationS * (p.value / 100));
    if (s.ratioMaxMbps > 0) budget = Math.min(budget, s.ratioMaxMbps * MB);
  }
  return budget > 0 ? Math.floor(Math.max(budget / s.conn, FLOOR_BPS)) : 0;
}

const trim = (n: number, digits: number): string => String(Number(n.toFixed(digits)));

/** "1.5 ميجابايت/ث", "114 كيلوبايت/ث"; null (no cap) -> "بلا حد". */
export function speedText(bytesPerSecond: number | null): string {
  if (bytesPerSecond === null || !(bytesPerSecond > 0)) return 'بلا حد';
  return bytesPerSecond >= MB ? `${trim(bytesPerSecond / MB, 2)} ميجابايت/ث` : `${Math.round(bytesPerSecond / 1024)} كيلوبايت/ث`;
}

/** "سرعة ثابتة 2 ميجابايت/ث", "بلا حد", "50% من مدة الفيديو". */
export function policyText(p: RatePolicy): string {
  if (p.mode === 'ratio') return `${trim(p.value, 1)}% من مدة الفيديو`;
  return p.value > 0 ? `سرعة ثابتة ${trim(p.value, 1)} ميجابايت/ث` : 'بلا حد';
}

/** "يسري الآن: 50% من مدة الفيديو (من القسم الرئيسي)". */
export function effectiveText(e: EffectiveRate, own: RateFrom): string {
  return `يسري الآن: ${policyText(e)} (${e.from === own ? 'إعداده الخاص' : `من ${FROM_LABEL[e.from]}`})`;
}

/** "447 كيلوبايت/ث · يكتمل في ساعة"; null when there is nothing to measure. */
export function measuredText(bytesPerSecond: number | null, seconds: number | null): string | null {
  if (bytesPerSecond === null) return null;
  const time = duration(seconds);
  return time ? `${speedText(bytesPerSecond)} · يكتمل في ${time}` : speedText(bytesPerSecond);
}

/** What the fields hold while the owner types; text, so a half-typed number is not lost. */
export interface RateDraft {
  mode: 'inherit' | RateMode;
  fixed: string;
  ratio: string;
}
export function draftOf(c: RateChoice): RateDraft {
  return { mode: c.mode, fixed: c.mode === 'fixed' ? String(c.value) : '1', ratio: c.mode === 'ratio' ? String(c.value) : '50' };
}
/** The choice to send, or why it cannot be sent yet. */
export function choiceOf(d: RateDraft): { ok: true; choice: RateChoice } | { ok: false; why: string } {
  if (d.mode === 'inherit') return { ok: true, choice: { mode: 'inherit', value: null } };
  if (d.mode === 'fixed') {
    const n = Number(d.fixed);
    const ok = d.fixed.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= 100 && Math.abs(Math.round(n * 10) / 10 - n) < 1e-9;
    return ok ? { ok: true, choice: { mode: 'fixed', value: Math.round(n * 10) / 10 } } : { ok: false, why: 'السرعة: 0 (بلا حد) أو من 0.1 إلى 100 ميجابايت/ث، بخطوات 0.1.' };
  }
  const n = Number(d.ratio);
  return d.ratio.trim() !== '' && Number.isInteger(n) && n >= 5 && n <= 200 ? { ok: true, choice: { mode: 'ratio', value: n } } : { ok: false, why: 'النسبة: عدد صحيح من 5 إلى 200.' };
}
export const sameChoice = (a: RateChoice, b: RateChoice): boolean => a.mode === b.mode && a.value === b.value;

const field = 'rounded-lg border border-line bg-bg px-3 py-2';

/** The percentage with its quick choices. */
export function PercentInput({ value, onChange, label, disabled }: { value: string; onChange: (v: string) => void; label: string; disabled?: boolean }) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {QUICK_PERCENTS.map((p) => (
        <button
          key={p}
          type="button"
          disabled={disabled}
          aria-pressed={value === String(p)}
          onClick={() => onChange(String(p))}
          className={`rounded-full border px-3 py-1 text-sm disabled:opacity-40 ${value === String(p) ? 'border-accent bg-accent font-medium text-accent-ink' : 'border-line bg-surface-2 hover:bg-line'}`}
        >
          {p}%
        </button>
      ))}
      <input type="number" inputMode="numeric" dir="ltr" min={5} max={200} step={1} aria-label={label} value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} className={`${field} w-24`} />
      <span className="text-sm text-muted">%</span>
    </span>
  );
}

/**
 * One level's policy. `label` names the control ("سرعة التحميل لتبويب أفلام"), `inheritLabel` the
 * first choice ("يتبع الإعداد العام").
 */
export function RateField({ label, inheritLabel, draft, onChange, disabled }: { label: string; inheritLabel: string; draft: RateDraft; onChange: (d: RateDraft) => void; disabled?: boolean }) {
  return (
    <span className="flex flex-wrap items-center gap-2">
      <select aria-label={label} value={draft.mode} disabled={disabled} onChange={(e) => onChange({ ...draft, mode: e.target.value as RateDraft['mode'] })} className={field}>
        <option value="inherit">{inheritLabel}</option>
        <option value="fixed">سرعة ثابتة</option>
        <option value="ratio">نسبة من مدة الفيديو</option>
      </select>
      {draft.mode === 'fixed' && (
        <>
          <input
            type="number" inputMode="decimal" dir="ltr" min={0} max={100} step={0.1} aria-label={`${label}: ميجابايت في الثانية`}
            value={draft.fixed} disabled={disabled} onChange={(e) => onChange({ ...draft, fixed: e.target.value })} className={`${field} w-24`}
          />
          <span className="text-sm text-muted">ميجابايت/ث (0 = بلا حد)</span>
        </>
      )}
      {draft.mode === 'ratio' && <PercentInput label={`${label}: النسبة`} value={draft.ratio} disabled={disabled} onChange={(ratio) => onChange({ ...draft, ratio })} />}
    </span>
  );
}
