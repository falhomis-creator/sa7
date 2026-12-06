// Command line: list catalogue titles by badge, to check why they got it. Read-only.
//   node --env-file-if-exists=..\.env dist\cli\catalog.js --lang dubbed
//   node --env-file-if-exists=..\.env dist\cli\catalog.js --lang subbed
//   node --env-file-if-exists=..\.env dist\cli\catalog.js --compat vlc --limit 30
//   node --env-file-if-exists=..\.env dist\cli\catalog.js --compat unknown
//   node --env-file-if-exists=..\.env dist\cli\catalog.js --years --limit 40
// Shows for each title: year, container, video and sound codecs, the reason for the language
// badge (tracks or file name), the sound languages, and the original title.
// --years (decision q-08, T126): the series whose newest year is not the year they began, the
// newest first, with every year each is listed under; then how many series there are of each kind.

import { existsSync } from 'node:fs';
import { resolvePaths } from '../config.js';
import { openDatabase } from '../db/db.js';

const arg = (name: string): string | null => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? (process.argv[i + 1] ?? null) : null;
};
const lang = arg('lang');
const compat = arg('compat');
const limit = Math.min(Math.max(Number(arg('limit') ?? 20) || 20, 1), 500);
const years = process.argv.includes('--years');

if (!years && ((lang && !['dubbed', 'subbed'].includes(lang)) || (compat && !['web', 'remux', 'device', 'vlc', 'unknown'].includes(compat)) || (!lang && !compat))) {
  console.log('usage: catalog.js --lang dubbed|subbed  or  --compat web|remux|device|vlc|unknown  or  --years  [--limit N]');
  process.exit(1);
}

const paths = resolvePaths();
if (!existsSync(paths.db)) {
  console.log(`no database at ${paths.db}: run dist\\cli\\sync.js first`);
  process.exit(1);
}
const db = openDatabase(paths.db, { readOnly: true });
if (years) {
  const later = "t.kind = 'series' AND t.latest_year IS NOT NULL AND (t.year IS NULL OR t.latest_year > t.year)";
  const list = db
    .prepare(`SELECT t.name, t.year, t.latest_year, coalesce(s.display_name, s.jf_name) AS section,
                     (SELECT group_concat(year, ' ') FROM (SELECT year FROM title_years WHERE title_id = t.id ORDER BY year)) AS listed
              FROM titles t JOIN sections s ON s.id = t.section_id WHERE ${later} ORDER BY t.latest_year DESC, t.name LIMIT ?`)
    .all(limit) as { name: string; year: number | null; latest_year: number; section: string; listed: string | null }[];
  for (const r of list) console.log(`- ${r.name} | began ${r.year ?? '(no year)'} | newest ${r.latest_year} | listed under ${r.listed ?? '-'} | ${r.section}`);
  const n = db
    .prepare(`SELECT count(*) AS series, coalesce(sum(year IS NOT NULL AND latest_year > year), 0) AS later, coalesce(sum(year IS NULL AND latest_year IS NOT NULL), 0) AS folder,
                     coalesce(sum(latest_year IS NULL), 0) AS none FROM titles WHERE kind = 'series'`)
    .get() as { series: number; later: number; folder: number; none: number };
  console.log(`series: ${n.series} | with a part later than the year they began: ${n.later} | with no year of their own, taking their year folder's: ${n.folder} | with no year at all: ${n.none}`);
  if (n.series > 0 && n.later + n.folder === 0) console.log('note: none yet. The years are filled by a full sync (the nightly one, or "update the library now" in /admin).');
  console.log(`RESULT catalog: ${list.length} of ${n.later + n.folder} shown`);
  db.close();
  process.exit(0);
}
const where = lang ? 't.lang_derived = ?' : 't.compat = ?';
const rows = db
  .prepare(`SELECT t.name, t.year, t.original_title, t.lang_source, f.container, f.video_codec, f.width, f.audio_tracks, f.subtitle_tracks, f.file_name
            FROM titles t LEFT JOIN media_files f ON f.title_id = t.id AND f.version_index = 0 AND f.episode_id IS NULL
            WHERE ${where} ORDER BY t.name LIMIT ?`)
  .all(lang ?? compat, limit) as {
  name: string; year: number | null; original_title: string | null; lang_source: string | null; container: string | null;
  video_codec: string | null; width: number | null; audio_tracks: string | null; subtitle_tracks: string | null; file_name: string | null;
}[];
const total = (db.prepare(`SELECT count(*) AS n FROM titles t WHERE ${where}`).get(lang ?? compat) as { n: number }).n;

for (const r of rows) {
  const audio = JSON.parse(r.audio_tracks ?? '[]') as { codec: string | null; lang: string | null }[];
  const subs = JSON.parse(r.subtitle_tracks ?? '[]') as { codec: string | null; lang: string | null }[];
  console.log(`- ${r.name}${r.year ? ` (${r.year})` : ''}`);
  console.log(`    file: ${r.file_name ?? '?'} | ${r.container ?? '?'} ${r.video_codec ?? '?'} ${r.width ?? '?'}w | sound: ${audio.map((a) => `${a.codec ?? '?'}/${a.lang ?? 'und'}`).join(', ') || 'none'} | subtitles: ${subs.map((s) => `${s.codec ?? '?'}/${s.lang ?? 'und'}`).join(', ') || 'none'}`);
  if (lang) console.log(`    badge from: ${r.lang_source ?? '?'} | original title: ${r.original_title ?? '(same as name)'}`);
}
console.log(`RESULT catalog: ${rows.length} of ${total} shown`);
db.close();
