// T060 — The download programs refused on /s/ (FR-206), and how a User-Agent is matched.
//
// The list is stream.blocked_agents (data-model.md): parts of a User-Agent, matched in any case.
// The owner replaces it from /admin (T071); this is the list used until then. Not on it, on
// purpose: okhttp and Dalvik (legitimate Android players use them), and anything a browser or a
// phone's own player sends. A program that pretends to be a browser is not stopped here: the
// speed cap and the connection limit hold it (contract 5.4, T061).
//
// Reviewed against what the server sees with deploy/verify/agents-review.mjs (Nginx access log
// and blocked_log); additions are the owner's decision.

/** data-model.md: stream.blocked_agents. Matched as a part of the User-Agent, any case. */
export const DEFAULT_BLOCKED_AGENTS: readonly string[] = Object.freeze([
  'internet download manager', 'idm/', '1dm', 'advanced download manager', 'adm/', 'wget', 'curl/', 'aria2', 'axel',
  'free download manager', 'fdm/', 'download accelerator', 'xtreme download', 'python-requests', 'httrack',
]);

/** A list the owner may save: 0-200 entries of 2-60 characters (data-model.md, settings). */
export const isAgentList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.length <= 200 && v.every((x) => typeof x === 'string' && x.length >= 2 && x.length <= 60);

/** The list as the matcher wants it: lower case, once each. */
export const prepareAgents = (list: readonly string[]): string[] => [...new Set(list.map((a) => a.toLowerCase()))];

/**
 * True when the User-Agent contains an entry of the list (already lower case, see prepareAgents).
 * No User-Agent at all is not refused here.
 */
export function isBlockedAgent(userAgent: string | undefined, blocked: readonly string[]): boolean {
  if (!userAgent) return false;
  const ua = userAgent.toLowerCase();
  return blocked.some((b) => ua.includes(b));
}

/** The entry that matched, for the review tool and the admin page; null when none. */
export function matchedAgent(userAgent: string | undefined, blocked: readonly string[]): string | null {
  if (!userAgent) return null;
  const ua = userAgent.toLowerCase();
  return blocked.find((b) => ua.includes(b)) ?? null;
}
