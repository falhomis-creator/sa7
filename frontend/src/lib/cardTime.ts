// T129.3 — Times of the free cards as a subscriber and the owner read them: Yemen time (UTC+3 all
// year, no summer time), whatever the phone's own clock and zone. Shared by the home page's lucky
// hour (components/LuckyHour.tsx) and the owner's page (admin/Cards.tsx).

/** "02:14:37", or "14:37" under an hour; never below zero. */
export function countdown(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const two = (n: number) => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600);
  return h > 0 ? `${two(h)}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`;
}

/** "21:00" as the phone shows times: "9:00 م" (the same as MatchesCard's, which the tests stand in for nothing). */
export function clock12(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'ص' : 'م'}`;
}

/** The Yemen date of a moment ("2026-12-07"): Yemen is UTC+3 all year. */
const yemenDate = (ms: number): string => new Date(ms + 3 * 3600_000).toISOString().slice(0, 10);

/** "اليوم 9:00 م" / "غداً 9:00 م" / "8 ديسمبر 9:00 م", seen from the server's now. */
export function whenText(atIso: string, nowMs: number): string {
  const at = Date.parse(atIso);
  const time = clock12(new Date(at + 3 * 3600_000).toISOString().slice(11, 16));
  const day = yemenDate(at);
  if (day === yemenDate(nowMs)) return `اليوم ${time}`;
  if (day === yemenDate(nowMs + 86_400_000)) return `غداً ${time}`;
  return `${new Date(at).toLocaleDateString('ar', { timeZone: 'Asia/Aden', numberingSystem: 'latn', day: 'numeric', month: 'long' })} ${time}`;
}
