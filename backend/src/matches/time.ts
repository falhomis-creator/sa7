// T099 — Match times (FR-401). Sources give kickoff in UTC; subscribers read it on the Yemen
// clock, which is UTC+3 all year (no summer time), so no time-zone database is needed.
// "Today" is the Yemen calendar day: from 21:00 UTC the day before to 21:00 UTC.
// Everything here is in unix seconds and pure; the scheduler (T100) and the admin (T101) use it.

const YEMEN_OFFSET_S = 3 * 3600;
const DAY_S = 86_400;
/** A match still marked live from yesterday stays on today's card this long after its kickoff
 *  (extra time and penalties included); past that the source has stopped updating it. */
export const LIVE_CARRY_S = 4 * 3600;

const iso = (s: number): string => new Date((s + YEMEN_OFFSET_S) * 1000).toISOString();

/** The provider's kickoff ("2026-12-03T18:45:00Z", or with "+01:00") in seconds. A time with no
 *  zone is refused: it could be any country's. So is a date that does not exist (30 February). */
export function parseUtc(text: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/.exec(text);
  if (!m) return null;
  const [, y, mo, d, h, mi, sec = '00'] = m;
  // Date.parse would roll 30 February into March and 24:00 into tomorrow: the wall time must come back as typed.
  const wall = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(sec)));
  if (wall.toISOString().slice(0, 19) !== `${y}-${mo}-${d}T${h}:${mi}:${sec}`) return null;
  const ms = Date.parse(text);
  return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/** The Yemen date (YYYY-MM-DD) a moment falls on. */
export const yemenDay = (s: number): string => iso(s).slice(0, 10);

/** "21:45": the kickoff on the Yemen clock (the contract's kickoffLocal). */
export const kickoffLocal = (s: number): string => iso(s).slice(11, 16);

/** The Yemen calendar day a moment falls on, as a number that grows by one each day: two days are compared by it. */
export const yemenDayNumber = (s: number): number => Math.floor((s + YEMEN_OFFSET_S) / DAY_S);

/** The first second of the Yemen calendar day of that number, in UTC seconds. */
export const yemenDayStart = (dayNumber: number): number => dayNumber * DAY_S - YEMEN_OFFSET_S;

/** Today on the Yemen calendar, as [from, to) in UTC seconds. */
export function yemenDayRange(nowS: number): { from: number; to: number } {
  const from = Math.floor((nowS + YEMEN_OFFSET_S) / DAY_S) * DAY_S - YEMEN_OFFSET_S;
  return { from, to: from + DAY_S };
}

/** What the admin types for a manual match (FR-405): a Yemen date and time, kept in UTC. */
export function fromYemenLocal(day: string, hhmm: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hhmm)) return null;
  const s = parseUtc(`${day}T${hhmm}:00Z`);
  return s === null ? null : s - YEMEN_OFFSET_S;
}

/** Is the match on today's card? Its kickoff is today (Yemen), or it is still live from
 *  yesterday and kicked off less than LIVE_CARRY_S ago. */
export function onTodayCard(m: { kickoffAt: number; status: string }, nowS: number): boolean {
  const { from, to } = yemenDayRange(nowS);
  if (m.kickoffAt >= from && m.kickoffAt < to) return true;
  return m.status === 'live' && m.kickoffAt < from && nowS - m.kickoffAt < LIVE_CARRY_S;
}
