import { cleanup, configure } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

afterEach(() => cleanup());

// waitFor / findBy give up after 3 s, not 1: with every file running at once a slow machine passed
// 1 s now and then (a real failure still fails, a little later).
configure({ asyncUtilTimeout: 3000 });

// jsdom does not implement scrolling (ScrollRestoration calls it).
window.scrollTo = () => undefined;

// T094: the announcements bar asks /api/announcements on every page of the portal. The tests of
// those pages count and answer their own requests; the bar is tested on its own
// (announcements.test.tsx, which takes the real one back with vi.unmock).
vi.mock('../src/components/AnnouncementBar', () => ({ AnnouncementBar: () => null, ANNOUNCEMENTS_KEY: ['announcements'], ANNOUNCEMENTS_EVERY_MS: 300_000, KIND_WORD: {} }));

// T102: the same for the matches card on the home page (/api/matches/today); it is tested on its
// own (matches-card.test.tsx, with vi.unmock).
vi.mock('../src/components/MatchesCard', () => ({ MatchesCard: () => null, MATCHES_KEY: ['matches', 'today'] }));
