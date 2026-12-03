// T110 — The words and the numbers of the download speed policy on the owner's pages
// (admin/DownloadRate.tsx; FR-1504). The formula is the backend's (backend/src/downloads/rate.ts):
// both are held to the examples of data-model.md "006_downloads", so they cannot drift apart.
import { describe, expect, it } from 'vitest';
import {
  choiceOf, downloadRate, draftOf, effectiveText, FLOOR_BPS, MB, measuredText, policyText, QUICK_PERCENTS, sameChoice, speedText, type RatePolicy,
} from '../src/admin/DownloadRate';
import { exampleText } from '../src/admin/Protection';

const GB = 1024 * MB;
const D = { mbps: 1, ratioMaxMbps: 4, conn: 1 };
const ratio = (value: number): RatePolicy => ({ mode: 'ratio', value });
const fixed = (value: number): RatePolicy => ({ mode: 'fixed', value });

describe('the formula, on the examples of data-model.md', () => {
  const film = { size: 1.5 * GB, durationS: 7200 };
  it('the same numbers as the backend, row by row', () => {
    expect(downloadRate(ratio(50), film, D)).toBe(447_392);
    expect(downloadRate(ratio(25), film, D)).toBe(894_784);
    expect(downloadRate(ratio(100), { size: 300 * MB, durationS: 2700 }, D)).toBe(116_508);
    expect(downloadRate(ratio(200), { size: 20 * MB, durationS: 240 }, D)).toBe(FLOOR_BPS);
    expect(downloadRate(ratio(50), { size: 5 * MB, durationS: null }, D)).toBe(MB);
    expect(downloadRate(ratio(50), { size: 5 * MB, durationS: 0 }, D)).toBe(MB);
    expect(downloadRate(ratio(50), { size: 0, durationS: 240 }, D)).toBe(MB);
    expect(downloadRate(ratio(20), { size: 20 * GB, durationS: 7200 }, D)).toBe(4 * MB);
    expect(downloadRate(ratio(20), { size: 20 * GB, durationS: 7200 }, { ...D, ratioMaxMbps: 0 })).toBe(14_913_080);
    expect(downloadRate(ratio(50), film, { ...D, conn: 2 })).toBe(223_696);
    expect(downloadRate(fixed(2), film, D)).toBe(2_097_152);
    expect(downloadRate(fixed(0), film, { ...D, conn: 6 })).toBe(0);
    expect(downloadRate(fixed(50), film, D)).toBe(50 * MB); // the ceiling is for the ratio mode alone
    expect(downloadRate(ratio(50), { size: 5 * MB, durationS: null }, { ...D, mbps: 0 })).toBe(0);
    expect(downloadRate(fixed(0.1), film, { ...D, conn: 2 })).toBe(FLOOR_BPS);
  });
  it('the quick choices are the owner\'s: 100, 50, 30, 25, 20', () => {
    expect([...QUICK_PERCENTS]).toEqual([100, 50, 30, 25, 20]);
  });
});

describe('the words', () => {
  it('a speed: megabytes from 1 MB/s, kilobytes under it, "no cap" for none', () => {
    expect(speedText(MB)).toBe('1 ميجابايت/ث');
    expect(speedText(2.5 * MB)).toBe('2.5 ميجابايت/ث');
    expect(speedText(14_913_080)).toBe('14.22 ميجابايت/ث');
    expect(speedText(447_392)).toBe('437 كيلوبايت/ث');
    expect(speedText(FLOOR_BPS)).toBe('100 كيلوبايت/ث');
    expect(speedText(null)).toBe('بلا حد');
    expect(speedText(0)).toBe('بلا حد');
  });
  it('a policy, and where what applies comes from', () => {
    expect(policyText(fixed(2))).toBe('سرعة ثابتة 2 ميجابايت/ث');
    expect(policyText(fixed(0.5))).toBe('سرعة ثابتة 0.5 ميجابايت/ث');
    expect(policyText(fixed(0))).toBe('بلا حد');
    expect(policyText(ratio(50))).toBe('50% من مدة الفيديو');
    expect(effectiveText({ ...fixed(1), from: 'global' }, 'section')).toBe('يسري الآن: سرعة ثابتة 1 ميجابايت/ث (من الإعداد العام)');
    expect(effectiveText({ ...ratio(50), from: 'tab' }, 'section')).toBe('يسري الآن: 50% من مدة الفيديو (من القسم الرئيسي)');
    expect(effectiveText({ ...ratio(25), from: 'section' }, 'title')).toBe('يسري الآن: 25% من مدة الفيديو (من القسم الفرعي)');
    expect(effectiveText({ ...fixed(0), from: 'title' }, 'episode')).toBe('يسري الآن: بلا حد (من العمل)');
    expect(effectiveText({ ...fixed(2), from: 'episode' }, 'episode')).toBe('يسري الآن: سرعة ثابتة 2 ميجابايت/ث (إعداده الخاص)');
    expect(effectiveText({ ...fixed(2), from: 'tab' }, 'tab')).toBe('يسري الآن: سرعة ثابتة 2 ميجابايت/ث (إعداده الخاص)');
  });
  it('the numbers of a file: its speed and the time it takes; nothing when there is nothing to measure', () => {
    expect(measuredText(447_392, 3601)).toBe('437 كيلوبايت/ث · يكتمل في ساعة');
    expect(measuredText(MB, 1536)).toBe('1 ميجابايت/ث · يكتمل في 26 دقيقة');
    expect(measuredText(2 * MB, null)).toBe('2 ميجابايت/ث'); // a size that is not known
    expect(measuredText(null, null)).toBeNull(); // no cap, a series, no file
  });
  it('the worked example of the "الحماية والسرعة" page', () => {
    expect(exampleText('fixed', { mbps: 1, percent: 50, ratioMaxMbps: 4, conn: 1 })).toBe('سرعة ثابتة 1 ميجابايت/ث: فيلم ساعتان بحجم 1.5 جيجابايت يُحمَّل بسرعة 1 ميجابايت/ث ويكتمل في 26 دقيقة.');
    expect(exampleText('ratio', { mbps: 1, percent: 50, ratioMaxMbps: 4, conn: 1 })).toBe('50% من مدة الفيديو: فيلم ساعتان بحجم 1.5 جيجابايت يُحمَّل بسرعة 437 كيلوبايت/ث ويكتمل في ساعة.');
    expect(exampleText('ratio', { mbps: 1, percent: 5, ratioMaxMbps: 4, conn: 1 })).toContain('بسرعة 4 ميجابايت/ث ويكتمل في 6 دقائق'); // the ceiling
    expect(exampleText('ratio', { mbps: 1, percent: 5, ratioMaxMbps: 0, conn: 1 })).toContain('بسرعة 4.27 ميجابايت/ث');
    expect(exampleText('fixed', { mbps: 0, percent: 50, ratioMaxMbps: 4, conn: 1 })).toBe('بلا حد: فيلم ساعتان بحجم 1.5 جيجابايت يُحمَّل بلا حد للسرعة.');
    expect(exampleText('fixed', { mbps: 1, percent: 50, ratioMaxMbps: 4, conn: 2 })).toBe('سرعة ثابتة 1 ميجابايت/ث: فيلم ساعتان بحجم 1.5 جيجابايت يُحمَّل بسرعة 512 كيلوبايت/ث ويكتمل في 51 دقيقة (لكل تحميل من 2 في الوقت نفسه).');
  });
});

describe('what the fields hold, and what is sent', () => {
  it('a saved choice fills the fields; the other mode keeps a sensible start', () => {
    expect(draftOf({ mode: 'inherit', value: null })).toEqual({ mode: 'inherit', fixed: '1', ratio: '50' });
    expect(draftOf({ mode: 'fixed', value: 2.5 })).toEqual({ mode: 'fixed', fixed: '2.5', ratio: '50' });
    expect(draftOf({ mode: 'fixed', value: 0 })).toEqual({ mode: 'fixed', fixed: '0', ratio: '50' });
    expect(draftOf({ mode: 'ratio', value: 30 })).toEqual({ mode: 'ratio', fixed: '1', ratio: '30' });
  });
  it('only a whole policy is sent: 0 or 0.1 to 100 by tenths, a whole percentage from 5 to 200', () => {
    expect(choiceOf({ mode: 'inherit', fixed: 'x', ratio: '' })).toEqual({ ok: true, choice: { mode: 'inherit', value: null } });
    for (const [typed, value] of [['0', 0], ['0.1', 0.1], ['2.5', 2.5], ['100', 100], [' 3 ', 3]] as const) expect(choiceOf({ mode: 'fixed', fixed: typed, ratio: '50' })).toEqual({ ok: true, choice: { mode: 'fixed', value } });
    for (const typed of ['', ' ', 'x', '-1', '100.1', '0.05', '1.25']) expect(choiceOf({ mode: 'fixed', fixed: typed, ratio: '50' }).ok, typed).toBe(false);
    for (const [typed, value] of [['5', 5], ['33', 33], ['200', 200]] as const) expect(choiceOf({ mode: 'ratio', fixed: '1', ratio: typed })).toEqual({ ok: true, choice: { mode: 'ratio', value } });
    for (const typed of ['', 'x', '4', '201', '33.5']) expect(choiceOf({ mode: 'ratio', fixed: '1', ratio: typed }).ok, typed).toBe(false);
    const bad = choiceOf({ mode: 'ratio', fixed: '1', ratio: '4' });
    expect(!bad.ok && bad.why).toContain('من 5 إلى 200');
    const slow = choiceOf({ mode: 'fixed', fixed: '0.05', ratio: '50' });
    expect(!slow.ok && slow.why).toContain('بخطوات 0.1');
  });
  it('the same choice or not', () => {
    expect(sameChoice({ mode: 'inherit', value: null }, { mode: 'inherit', value: null })).toBe(true);
    expect(sameChoice({ mode: 'fixed', value: 2 }, { mode: 'fixed', value: 2 })).toBe(true);
    expect(sameChoice({ mode: 'fixed', value: 2 }, { mode: 'fixed', value: 2.5 })).toBe(false);
    expect(sameChoice({ mode: 'fixed', value: 50 }, { mode: 'ratio', value: 50 })).toBe(false);
  });
});
