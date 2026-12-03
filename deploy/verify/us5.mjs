// T090 — User story 5 on the server: continue watching, favourites, the next episode, the season
// list for VLC (run by verify-us5.ps1).
//   node deploy\verify\us5.mjs [--port 80]
//
// It reads and asks only; the season list it asks for issues grants for this server's own
// address, which end by themselves (contract 4.2). Nothing is written anywhere.
//   1. FR-503: the portal's Jellyfin account (sa7-portal) holds no watching state at all: nothing
//      played, nothing half-watched, no favourite. Whatever the subscribers watch, it is kept on
//      their phones only.
//   2. Contract 3.6: the cards "continue watching" and "مفضلتي" ask for, from the real catalogue.
//   3. T087, T088: an episode of a real series: its play answer names the next episode and the
//      season list for VLC; the list itself; its first line answers as VLC would ask for it.
//   4. The pages /favorites and /help.
// The phone side (positions kept, the row, the countdown, VLC going on by itself) is the
// checklist: deploy/verify/checklist-us5.md.
// Results also in C:\Sa7Portal\logs\verify\us5.txt and .json.

import os from 'node:os';
import path from 'node:path';
import { ROOT, fail, finish, heading, info, jfFetch, pass, readEnv, warn } from './lib/common.mjs';
import { parsePlaylist } from './lib/hls-playlist.mjs';

function arg(name, def) {
  const eq = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (eq) return eq.slice(name.length + 3);
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : def;
}
const env = readEnv();
const port = Number(arg('port', env.SA7_PUBLIC_PORT || 8088));
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  console.error('--port must be a port number');
  process.exit(2);
}
const OUT = path.join(ROOT, 'logs', 'verify');
const CHROME = 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
const VLC = 'VLC/3.0.21 LibVLC/3.0.21';
const ANDROID = { containers: ['mp4', 'm4v', 'webm'], video: ['h264', 'vp8', 'vp9'], audio: ['aac', 'mp3', 'opus', 'vorbis', 'flac'], hls: 'mse', device: 'android' };
const lans = Object.values(os.networkInterfaces())
  .flat()
  .filter((a) => a && a.family === 'IPv4' && !a.internal)
  .map((a) => a.address);
const lan = lans.find((a) => a.startsWith('192.168.76.')) ?? lans[0] ?? null;
const phone = `http://${lan ?? '127.0.0.1'}${port === 80 ? '' : `:${port}`}`;

async function req(url, { method = 'GET', body, headers = {}, timeoutMs = 30000 } = {}) {
  const res = await fetch(url, {
    method,
    headers: { 'User-Agent': CHROME, ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = method === 'HEAD' ? '' : await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    // not JSON
  }
  return { status: res.status, headers: res.headers, text, json };
}

// ---------------------------------------------------------------- 1. no watching state in Jellyfin
const KINDS = 'Movie,Episode,Video,Audio,MusicVideo';
async function jellyfinState() {
  heading("1. The portal's Jellyfin account holds no watching state (FR-503)");
  const uid = env.JELLYFIN_PORTAL_USER_ID;
  const tok = env.JELLYFIN_PORTAL_TOKEN;
  if (!uid || !tok) return fail('The account in .env', 'JELLYFIN_PORTAL_USER_ID or JELLYFIN_PORTAL_TOKEN missing');
  const look = async (what, query) => {
    const r = await jfFetch(`/Items?userId=${uid}&Recursive=true&IncludeItemTypes=${KINDS}&${query}&Limit=5&EnableImages=false`, { token: tok, timeoutMs: 120000 });
    if (!r.ok) return fail(what, `HTTP ${r.status} from Jellyfin`);
    const b = await r.json();
    const n = b.TotalRecordCount ?? b.Items?.length ?? 0;
    if (n === 0) pass(what, 'none');
    else fail(what, `${n}, for example: ${b.Items.map((i) => i.SeriesName ? `${i.SeriesName} - ${i.Name}` : i.Name).join('; ')}`);
    return n;
  };
  await look('Played items', 'Filters=IsPlayed');
  await look('Half-watched items', 'Filters=IsResumable');
  await look('Favourites', 'Filters=IsFavorite');
  // what Jellyfin's own "continue watching" would show this account
  let r = await jfFetch(`/UserItems/Resume?userId=${uid}&Limit=5&EnableImages=false`, { token: tok });
  if (r.status === 404) r = await jfFetch(`/Users/${uid}/Items/Resume?Limit=5&EnableImages=false`, { token: tok });
  if (!r.ok) return warn("Jellyfin's own resume list", `HTTP ${r.status}`);
  const b = await r.json();
  const n = b.TotalRecordCount ?? b.Items?.length ?? 0;
  if (n === 0) pass("Jellyfin's own resume list", 'empty');
  else fail("Jellyfin's own resume list", `${n} item(s): ${b.Items.map((i) => i.Name).join('; ')}`);
}

// ---------------------------------------------------------------- 2. cards by ids
async function cards(home) {
  heading('2. The cards of "continue watching" and the favourites (contract 3.6)');
  const ids = home.rows.flatMap((r) => r.items.map((i) => i.id)).slice(0, 12);
  if (ids.length === 0) return warn('Cards by ids', 'the home page shows no title to ask for');
  const unknown = 'f'.repeat(32);
  const r = await req(`${phone}/api/titles?ids=${[...ids, unknown].join(',')}`);
  if (r.status !== 200) return fail('GET /api/titles?ids=', `HTTP ${r.status}`);
  const got = r.json.items.map((c) => c.id);
  if (JSON.stringify(got) === JSON.stringify(ids)) pass('Cards by ids', `${got.length} card(s), in the order asked`);
  else fail('Cards by ids', `asked ${ids.length}, got ${got.length}; in order: ${JSON.stringify(got) === JSON.stringify(ids.filter((i) => got.includes(i)))}`);
  if (JSON.stringify(r.json.missing) === JSON.stringify([unknown])) pass('A work no longer in the catalogue', 'named in "missing": the phone forgets it');
  else fail('A work no longer in the catalogue', `missing = ${JSON.stringify(r.json.missing)}`);
  const many = await req(`${phone}/api/titles?ids=${Array.from({ length: 61 }, (_, i) => i.toString(16).padStart(32, '0')).join(',')}`);
  if (many.status === 400) pass('More than 60 at once', 'refused (400): the page asks sixty at a time');
  else fail('More than 60 at once', `HTTP ${many.status}`);
}

// ---------------------------------------------------------------- 3. an episode, its next one, its season list
async function series(home) {
  heading('3. An episode: the next one, and the season list for VLC (T087, T088)');
  const show = home.rows.flatMap((r) => r.items).find((i) => i.kind === 'series' && (i.episodeCount ?? 0) >= 2);
  if (!show) return warn('A series', 'none with two episodes on the home page');
  const t = await req(`${phone}/api/titles/${show.id}`);
  const season = t.json?.seasons?.find((s) => s.episodeCount >= 2) ?? t.json?.seasons?.[0];
  if (!season) return fail(`"${show.name}"`, 'no season');
  const e = await req(`${phone}/api/seasons/${season.id}/episodes`);
  const eps = e.json?.items ?? [];
  if (eps.length === 0) return fail(`"${show.name}", ${season.name}`, 'no episode');
  const first = eps[0];
  info('The episode tried', `"${show.name}", ${season.name}, ${first.name} (${eps.length} episode(s) in the season)`);

  const p = await req(`${phone}/api/play/${first.id}`, { method: 'POST', body: { sourceId: null, caps: ANDROID, prefer: 'external', audioIndex: null, subtitleIndex: null, startS: 0 }, timeoutMs: 60000 });
  if (p.status !== 200) return fail('POST /api/play (the episode, for VLC)', `HTTP ${p.status} ${p.json?.error?.code ?? ''}`);
  if (eps.length > 1) {
    if (p.json.next?.id === eps[1].id) pass('The next episode', `"${p.json.next.name}"`);
    else fail('The next episode', `next = ${JSON.stringify(p.json.next)}, the season's second is ${eps[1].id}`);
  }
  const list = p.json.playlist;
  if (!list) return fail('The season list in the answer', 'playlist is null (a backend older than T088?)');
  const wanted = `/api/playlist/${season.id}.m3u?from=${first.id}`;
  if (list.url.endsWith(wanted) && list.android.startsWith('intent://') && list.android.includes('package=org.videolan.vlc') && list.ios.startsWith('vlc-x-callback://'))
    pass('The season list in the answer', list.url);
  else fail('The season list in the answer', JSON.stringify(list));

  const m = await req(`${phone}${wanted}`, { headers: { 'User-Agent': VLC } });
  if (m.status !== 200) return fail('The season list', `HTTP ${m.status}`);
  const type = m.headers.get('content-type') ?? '';
  const pl = parsePlaylist(m.text);
  const subs = m.text.split('\n').filter((l) => l.startsWith('#EXTVLCOPT:sub-file=')).length;
  const lines = pl.segments.length;
  if (type.startsWith('audio/x-mpegurl') && pl.valid && lines > 0 && lines <= eps.length)
    pass('The season list', `${lines} episode(s) of ${eps.length}${subs ? `, ${subs} with a subtitle` : ''}; ${type}`);
  else fail('The season list', `${type}; valid ${pl.valid}; ${lines} line(s)`);
  if (lines < eps.length) info('  episodes left out', `${eps.length - lines}: no file in the catalogue`);
  const firstUrl = pl.segments[0]?.uri;
  if (firstUrl) {
    const h = await req(firstUrl.replace(/^http:\/\/[^/]+/, phone), { method: 'HEAD', headers: { 'User-Agent': VLC } });
    if (h.status === 200 || h.status === 206) pass('Its first episode, as VLC asks for it', `HTTP ${h.status}, ${h.headers.get('content-type')}`);
    else fail('Its first episode, as VLC asks for it', `HTTP ${h.status}`);
  }
}

// ---------------------------------------------------------------- 4. the pages
async function pages() {
  heading('4. The pages');
  for (const p of ['/favorites', '/help']) {
    const r = await req(`${phone}${p}`);
    if (r.status === 200 && /<div id="root"/.test(r.text)) pass(`The page ${p}`, 'HTTP 200');
    else fail(`The page ${p}`, `HTTP ${r.status}`);
  }
}

try {
  await jellyfinState().catch((e) => fail('Jellyfin', e.message));
  const home = await req(`${phone}/api/home`);
  if (home.status !== 200) fail('GET /api/home', `HTTP ${home.status}`);
  else {
    await cards(home.json).catch((e) => fail('cards stopped', e.message));
    await series(home.json).catch((e) => fail('series stopped', e.message));
  }
  await pages().catch((e) => fail('pages stopped', e.message));
} catch (e) {
  fail('us5 stopped', e.message);
}
const ok = finish('us5', { port, lan }, OUT);
process.exit(ok ? 0 : 1);
