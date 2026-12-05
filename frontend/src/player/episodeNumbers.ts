// Decision ق-04 — The season and episode numbers of the episode that plays, for the watch history
// ("الموسم 2 · الحلقة 5"). The play answer names the episode but not its numbers (contract 3.9), and
// the decision changes nothing on the server, so they are read from the lists the series page
// shows (contract 3.7), under the same cache keys:
//   - arriving from the series page, or going on to the next episode of the season: the list is
//     in the cache already, and nothing is asked;
//   - arriving by a link (a shared address, "أكمل المشاهدة" after the portal was closed): the
//     series is asked for, then its seasons one by one until the episode is found. The answers
//     stay in the cache for the series page.
// The numbers are a nicety: when they cannot be had (a failed request, too many seasons, an
// episode that is no longer listed) the history shows the series without them.
import type { QueryClient } from '@tanstack/react-query';
import type { EpisodeNumbers } from '../device/store';
import type { EpisodeInfo, SeasonEpisodes } from '../lib/types';
import { CONTINUE_SEASONS_MAX, seasonQuery, titleQuery } from '../pages/Title';

const numbers = (e: EpisodeInfo): EpisodeNumbers => ({ season: e.seasonNumber, episode: e.number, episodeEnd: e.numberEnd });

export async function episodeNumbers(qc: QueryClient, titleId: string, episodeId: string): Promise<EpisodeNumbers | null> {
  for (const [, list] of qc.getQueriesData<SeasonEpisodes>({ queryKey: ['season'] })) {
    const e = list?.items.find((x) => x.id === episodeId);
    if (e) return numbers(e);
  }
  try {
    const title = await qc.fetchQuery(titleQuery(titleId));
    // the same limit as "تابع الحلقة كذا" on the series page
    if (title.seasons.length > CONTINUE_SEASONS_MAX) return null;
    for (const s of title.seasons) {
      const list = await qc.fetchQuery(seasonQuery(s.id));
      const e = list.items.find((x) => x.id === episodeId);
      if (e) return numbers(e);
    }
  } catch {
    // no numbers this time
  }
  return null;
}
