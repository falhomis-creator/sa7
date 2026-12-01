// Command line: list catalogue titles by badge, to check why they got it. Read-only.
//   node --env-file-if-exists=..\.env dist\cli\catalog.js --lang dubbed
//   node --env-file-if-exists=..\.env dist\cli\catalog.js --lang subbed
//   node --env-file-if-exists=..\.env dist\cli\catalog.js --compat vlc --limit 30
//   node --env-file-if-exists=..\.env dist\cli\catalog.js --compat unknown
// Shows for each title: year, container, video and sound codecs, the reason for the language
// badge (tracks or file name), the sound languages, and the original title.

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

if ((lang && !['dubbed', 'subbed'].includes(lang)) || (compat && !['web', 'remux', 'device', 'vlc', 'unknown'].includes(compat)) || (!lang && !compat)) {
  console.log('usage: catalog.js --lang dubbed|subbed  or  --compat web|remux|device|vlc|unknown  [--limit N]');
  process.exit(1);
}

const paths = resolvePaths();
if (!existsSync(paths.db)) {
  console.log(`no database at ${paths.db}: run dist\\cli\\sync.js first`);
  process.exit(1);
}
const db = openDatabase(paths.db, { readOnly: true });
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
