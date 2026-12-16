import { cleanup, configure } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import type * as DashboardModule from '../src/admin/Dashboard';
import type * as AnnouncementModule from '../src/components/AnnouncementBar';

afterEach(() => cleanup());

// waitFor / findBy give up after 3 s, not 1: with every file running at once a slow machine passed
// 1 s now and then (a real failure still fails, a little later).
configure({ asyncUtilTimeout: 3000 });

// jsdom does not implement scrolling (ScrollRestoration calls it).
window.scrollTo = () => undefined;

// T094: the announcements bar asks /api/announcements on every page of the portal. The tests of
// those pages count and answer their own requests; the bar is tested on its own
// (announcements.test.tsx, which takes the real one back with vi.unmock).
// The module's other exports stay real (T120's notices use onPlayer).
vi.mock('../src/components/AnnouncementBar', async (real) => ({ ...(await real<typeof AnnouncementModule>()), AnnouncementBar: () => null }));

// T102: the same for the matches card on the home page (/api/matches/today); it is tested on its
// own (matches-card.test.tsx, with vi.unmock).
vi.mock('../src/components/MatchesCard', () => ({ MatchesCard: () => null, MATCHES_KEY: ['matches', 'today'] }));

// T129.3: the same for the lucky hour on the home page (/api/cards/lucky); tested on its own
// (lucky-hour.test.tsx, with vi.unmock).
vi.mock('../src/components/LuckyHour', () => ({ LuckyHourCard: () => null, LUCKY_KEY: ['cards', 'lucky'] }));
// T129.5: the prediction asks /api/cards/predict from inside the matches card; tested on its own
// (match-predict.test.tsx, with vi.unmock).
// T129.6: the congratulations panel is in the frame of every page (/api/cards/mine); tested on its own.
vi.mock('../src/components/WinNotice', () => ({ WinNotice: () => null }));
vi.mock('../src/components/MatchPredict', () => ({ usePredictions: () => new Map(), PredictBar: () => null, PREDICT_KEY: ['cards', 'predict'] }));
// T131.3: the home page's «توقّع واربح» card asks /api/cards/predict; tested on its own (predict-card.test.tsx).
vi.mock('../src/components/PredictCard', () => ({ PredictCard: () => null }));

// T141.3: the home page's «القرعة» card asks /api/cards/raffle; tested on its own (raffle-card.test.tsx).
vi.mock('../src/components/RaffleCard', () => ({ RaffleCard: () => null, RAFFLE_KEY: ['cards', 'raffle'] }));
// T141.3: the ways to «كروتي» (the top bar's button, the home page's strip, the words in «المزيد») read
// /api/cards/mine; tested on their own (my-cards-links.test.tsx).
vi.mock('../src/components/MyCardsLinks', () => ({ MyCardsButton: () => null, MyCardsStrip: () => null, MyCardsNote: () => 'الكروت المجانية التي ربحتها', MY_CARDS_NOTE: 'الكروت المجانية التي ربحتها' }));

// T129.4: the hidden treasure is in the frame of every page (/api/cards/treasure); tested on its own
// (treasure-box.test.tsx, with vi.unmock).
vi.mock('../src/components/TreasureBox', () => ({ TreasureBox: () => null, TREASURE_KEY: ['cards', 'treasure'] }));

// T105: the same for the most-watched row on the home page (/api/trending); tested on its own
// (trending.test.tsx, with vi.unmock).
vi.mock('../src/components/TrendingRow', () => ({ TrendingRow: () => null, TRENDING_KEY: ['trending'], TRENDING_TITLE: 'الأكثر مشاهدة في الشبكة اليوم' }));

// T120: the notices ask the state of the phone's requests and reports on every page; tested on
// their own (notices.test.tsx, with vi.unmock).
vi.mock('../src/components/ResolvedNotices', () => ({ ResolvedNotices: () => null }));

// T113: the statistics are the first page of /admin and ask /api/admin/stats when opened. The
// tests of the admin frame and its alerts answer their own requests; the page is tested on its own
// (dashboard-admin.test.tsx, with vi.unmock).
vi.mock('../src/admin/Dashboard', async (real) => ({ ...(await real<typeof DashboardModule>()), default: () => null }));
