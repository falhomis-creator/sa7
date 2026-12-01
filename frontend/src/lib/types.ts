// Shapes from specs/001-sa7-portal/contracts/portal-api.md. Only what the front end reads;
// field names exactly as in the contract. Added to as each user story is built.

export type ErrorCode =
  | 'BAD_REQUEST' | 'VALIDATION' | 'NOT_FOUND' | 'FILE_MISSING' | 'CONFLICT' | 'RATE_LIMITED' | 'UNAUTHORIZED'
  | 'BAD_CREDENTIALS' | 'LOCKED' | 'FORBIDDEN' | 'NGINX_REJECTED' | 'MAINTENANCE' | 'JELLYFIN_DOWN' | 'NAS_DOWN' | 'INTERNAL';

/** §1.3 */
export interface ErrorBody {
  error: { code: ErrorCode; message: string; details: unknown };
}

/** §3.1 (as seen by a subscriber) */
export interface Health {
  status: 'ok' | 'degraded' | 'down';
  build: string;
  time: string;
}

/** §2 TitleCard.badges (FR-1001 to FR-1003) */
export interface Badges {
  quality: '4K' | '1080p' | '720p' | 'SD' | null;
  lang: 'subbed' | 'dubbed' | null;
  isNew: boolean;
  needsVlc: boolean;
}

/** §2 TitleCard */
export interface TitleCard {
  id: string;
  kind: 'movie' | 'series' | 'video' | 'audio';
  name: string;
  year: number | null;
  rating: number | null;
  sectionId: number;
  posterTag: string | null;
  badges: Badges;
  seasonCount: number | null;
  episodeCount: number | null;
}

/** §3.2, §3.3: a section as rows and pages show it */
export interface SectionRef {
  id: number;
  name: string;
  kind: 'movies' | 'series' | 'clips' | 'audio';
}

/** §1.1 */
export interface Page<T> {
  items: T[];
  total: number;
  nextOffset: number | null;
}

/** §3.2 GET /api/home. announcements (US7), matches (US8) and trending (US9) stay empty until their stories. */
export interface HomeResponse {
  announcements: unknown[];
  matches: unknown | null;
  trending: unknown | null;
  suggestEnabled: boolean;
  rows: { section: SectionRef; items: TitleCard[] }[];
}

/** §3.4 GET /api/sections/{id}/items */
export type SectionSort = 'added' | 'name' | 'year' | 'rating';
export interface SectionPage extends Page<TitleCard> {
  section: SectionRef & { icon: string | null };
}
