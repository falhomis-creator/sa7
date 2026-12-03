// T109 — May this video be downloaded? (FR-1503; data-model.md "006_downloads", decisions ش1, ش2,
// ش4 and ش6.)
//
// The owner decides at three levels, and the most specific setting that is not "inherit" wins, in
// both directions:
//
//   the episode (episode_overrides.download)        inherit | on | off   (only an exception has a row)
//     <- the title (title_overrides.download)       inherit | on | off   (a series: all its episodes)
//       <- the section (sections.download)          inherit | on | off
//         <- the tab (tabs.download)                on | off             (a section in no tab: off)
//
// Everything starts "off": nothing is downloadable until the owner turns something on. Above the
// levels, two conditions no setting can lift: the subscriber can see the title (catalog/visibility),
// and the file has a path on the NAS that nginx can read (ش4). What a subscriber cannot see, he
// cannot download.
//
// One rule for the three places that need it: the title page and the episode list (the "download"
// field of contract 2), the admin pages (what a setting gives before and after saving), and, from
// T110, POST /api/download/{id} and every request on /dl/.

import { VISIBLE_SQL } from '../catalog/visibility.js';
import type { Db } from '../db/db.js';
import { splitNasPath } from '../stream/accel.js';

export const DOWNLOAD_CHOICES = ['inherit', 'on', 'off'] as const;
export type DownloadChoice = (typeof DOWNLOAD_CHOICES)[number];

/**
 * The columns the rule reads, for a SELECT over titles t, sections s and the LEFT JOINed
 * title_overrides o (the joins of catalog/visibility.ts). dl_tab is NULL for a section in no tab.
 */
export const DOWNLOAD_COLUMNS = "(SELECT tb.download FROM tabs tb WHERE tb.id = s.tab_id) AS dl_tab, s.download AS dl_section, COALESCE(o.download, 'inherit') AS dl_title";

export interface DownloadLevels {
  /** tabs.download of the section's tab; null: the section is in no tab. */
  dl_tab: number | null;
  dl_section: DownloadChoice;
  dl_title: DownloadChoice;
}

/** What a title takes from its section: the section's own setting, else its tab's. */
export function sectionAllows(l: Pick<DownloadLevels, 'dl_tab' | 'dl_section'>): boolean {
  return l.dl_section === 'inherit' ? l.dl_tab === 1 : l.dl_section === 'on';
}

/** The title's own setting, else what its section gives. For a series: what its episodes follow. */
export function titleAllows(l: DownloadLevels): boolean {
  return l.dl_title === 'inherit' ? sectionAllows(l) : l.dl_title === 'on';
}

/** The episode's own setting, else its series'. */
export function episodeAllows(l: DownloadLevels, episode: DownloadChoice): boolean {
  return episode === 'inherit' ? titleAllows(l) : episode === 'on';
}

/** ش4: only a file nginx can read from the NAS is downloadable (never through Jellyfin). */
export function onNas(nasPath: string | null, nasHost: string): boolean {
  return nasPath !== null && splitNasPath(nasPath, nasHost) !== null;
}

/**
 * The whole answer for one file (media_files.id), as the subscriber gets it: the levels, the title
 * visible now, the file on the NAS. T110 asks this when it issues a link and again at every request
 * on it, so turning a download off refuses the very next request (ش5).
 */
export function fileDownloadable(db: Db, fileId: number, nowS: number, nasHost: string): boolean {
  const r = db
    .prepare(
      `SELECT ${DOWNLOAD_COLUMNS}, COALESCE(eo.download, 'inherit') AS dl_episode, f.episode_id, f.nas_path, (${VISIBLE_SQL}) AS visible
       FROM media_files f JOIN titles t ON t.id = f.title_id JOIN sections s ON s.id = t.section_id
       LEFT JOIN title_overrides o ON o.title_jf_id = t.jf_id
       LEFT JOIN episodes e ON e.id = f.episode_id LEFT JOIN episode_overrides eo ON eo.episode_jf_id = e.jf_id
       WHERE f.id = ?`,
    )
    .get(nowS, fileId) as (DownloadLevels & { dl_episode: DownloadChoice; episode_id: number | null; nas_path: string | null; visible: number }) | undefined;
  if (!r || r.visible !== 1 || !onNas(r.nas_path, nasHost)) return false;
  return r.episode_id === null ? titleAllows(r) : episodeAllows(r, r.dl_episode);
}
