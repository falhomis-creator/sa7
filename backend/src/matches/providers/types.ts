// T100 — What every source of matches gives (FR-406: the source can be replaced without touching
// anything else). A provider only fetches; storing, names, channels and the card are the same for
// all. Manual matches (FR-405) are not a provider: the admin writes them straight to the table.

export const STATUSES = ['scheduled', 'live', 'finished', 'postponed', 'cancelled'] as const;
export type MatchStatus = (typeof STATUSES)[number];

export interface ProviderMatch {
  /** The source's own id, unique within the provider. */
  providerMatchId: string;
  competitionCode: string;
  /** As the source writes it; '' while the team is not known yet (a draw still to come). */
  home: string;
  away: string;
  /** A longer spelling of the same names, where the source has one and it differs ("Manchester
   *  City FC" beside "Man City"): a second chance for the built-in dictionary (T128, q-10.3). */
  homeFull?: string;
  awayFull?: string;
  /** UTC, seconds. */
  kickoffAt: number;
  status: MatchStatus;
  homeScore: number | null;
  awayScore: number | null;
  /** When the source last changed this match, UTC seconds, where it says so (ق-16.8). */
  updatedAt?: number;
}

export interface FetchRequest {
  /** provider_code of each enabled competition. */
  codes: string[];
  /** UTC dates (YYYY-MM-DD): from the first, up to the second and without it. */
  dateFrom: string;
  dateTo: string;
}

export interface FetchResult {
  matches: ProviderMatch[];
  /** Entries left out (t1: a time without a zone, an unknown status...), with why, one line each. */
  skipped: number;
  reasons: string[];
  /** The ids of those entries, so that their matches are not taken for gone (ق-16.6); null: no id. */
  skippedIds?: (string | null)[];
}

export interface MatchProvider {
  /** competitions.provider and matches.provider: 'football-data'... */
  readonly id: string;
  /** One request for all the competitions and days. Throws ProviderError when the source fails. */
  fetchMatches(r: FetchRequest): Promise<FetchResult>;
}

/** A failed fetch. The message goes to provider_state.last_error and the admin page: never a secret. */
export class ProviderError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderError';
  }
}
