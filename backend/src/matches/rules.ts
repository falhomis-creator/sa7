// T099 — Which channel a match is on (FR-404, data-model.md "004_matches").
// The rules (competition -> channel) are set once; the admin can override any one match.
// `usable` says whether a channel still exists and is visible: the channels live in another
// migration (002_live), so the database cannot hold the rules to them.

export interface MatchRule {
  id: number;
  competitionId: number;
  channelId: number;
  priority: number;
  active: boolean;
}

export type ChannelCheck = (channelId: number) => boolean;

/** The override that means "on no channel", even where a rule would give one. */
export const NO_CHANNEL = 0;

/** The channel the rules give a competition: its active rules, the highest priority first and,
 *  between equal priorities, the oldest rule (lowest id). A rule to a channel that is gone or
 *  hidden is passed over for the next. No rule: null. */
export function ruleChannel(rules: readonly MatchRule[], competitionId: number, usable: ChannelCheck): number | null {
  const mine = rules.filter((r) => r.active && r.competitionId === competitionId).sort((a, b) => b.priority - a.priority || a.id - b.id);
  return mine.find((r) => usable(r.channelId))?.channelId ?? null;
}

/** The channel the subscriber is sent to (the contract's channelId): the admin's override wins;
 *  NO_CHANNEL means none; an override to a channel since gone or hidden falls back to the rule's. */
export function shownChannel(m: { channelId: number | null; channelOverrideId: number | null }, usable: ChannelCheck): number | null {
  if (m.channelOverrideId === NO_CHANNEL) return null;
  if (m.channelOverrideId !== null && usable(m.channelOverrideId)) return m.channelOverrideId;
  return m.channelId !== null && usable(m.channelId) ? m.channelId : null;
}
