// T010 - Gate R8: phone test page. Run it, open http://192.168.76.66:8088 on an Android phone
// and on an iPhone, try each card, and tap "worked" or "did not work". Results are saved for review.
// Usage: node deploy/verify/phone-test.mjs   (stop with Ctrl+C)
//
// This is a working prototype of the portal's video path:
//   phone -> nginx :8088 -> /s/<key>/<name> -> test backend (127.0.0.1:8790) answers X-Accel-Redirect
//         -> nginx fetches from Jellyfin (127.0.0.1:8096) adding the token -> phone.
// The phone never sees the Jellyfin address or token. Needs jf-probe.mjs (T007) to have run first.

import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { OUT_DIR, GATE_PORT, JF_URL, JF_DEVICE_ID, startNginx, confHeader, toFwd, readEnv, jfJson, ensureDir } from './lib/common.mjs';

const BACKEND_PORT = 8790;
const env = readEnv();
const token = env.JELLYFIN_PORTAL_TOKEN;
const userId = env.JELLYFIN_PORTAL_USER_ID;
if (!token || !userId) {
  console.log('No portal token in .env. Run "node deploy/verify/jf-probe.mjs" first (task T007).');
  process.exit(1);
}
const opt = (n) => {
  const a = process.argv.find((x) => x.startsWith(`--${n}=`));
  return a ? a.slice(n.length + 3) : null;
};
const liveDir = opt('live') || env.SA7_LIVE_DIR || 'C:\\media\\30-11-2025\\live';
ensureDir(OUT_DIR);
const resultsFile = path.join(OUT_DIR, 'phone-results.jsonl');
const probeFile = path.join(OUT_DIR, 'probe.json');
const probe = fs.existsSync(probeFile) ? JSON.parse(fs.readFileSync(probeFile, 'utf8')) : { refs: {} };
const refs = probe.refs || {};

// ------------------------------------------------------------------ test material
const extFor = (c) => (String(c).split(',').includes('mp4') ? 'mp4' : /matroska|mkv/.test(c) ? 'mkv' : String(c).split(',')[0] || 'bin');
const routes = new Map();
const addVideo = (key, id, msid, container) => routes.set(key, { path: `/Videos/${id}/stream?static=true&mediaSourceId=${msid}`, file: `${key}.${extFor(container)}` });
const label = (r) => (r ? `${r.series ? r.series + ' - ' : ''}${r.name}` : null);
const fmt = (r) => (r ? `${extFor(r.container)} / ${r.video} / ${(r.audio || []).join('+') || '-'}` : '');

if (refs.direct) addVideo('direct', refs.direct.id, refs.direct.mediaSourceId, refs.direct.container);
if (refs.remux) addVideo('remux', refs.remux.id, refs.remux.mediaSourceId, refs.remux.container);
if (refs.legacy) addVideo('legacy', refs.legacy.id, refs.legacy.mediaSourceId, refs.legacy.container);
let subInfo = null;
if (refs.textsub) {
  const s = refs.textsub.subtitles.find((x) => x.text);
  addVideo('subvid', refs.textsub.id, refs.textsub.mediaSourceId, refs.textsub.container);
  routes.set('sub', { path: `/Videos/${refs.textsub.id}/${refs.textsub.mediaSourceId}/Subtitles/${s.index}/0/Stream.srt`, file: 'sub.srt' });
  subInfo = `${s.codec}${s.lang ? ', ' + s.lang : ''}`;
}

let season = null;
try {
  const s = await jfJson(`/Items?userId=${userId}&recursive=true&includeItemTypes=Series&limit=1&sortBy=Random`, { token });
  const series = (s.Items || [])[0];
  if (series) {
    const eps = await jfJson(`/Shows/${series.Id}/Episodes?userId=${userId}&fields=MediaSources&limit=6`, { token });
    const list = (eps.Items || []).filter((e) => e.MediaSources && e.MediaSources.length).slice(0, 5);
    list.forEach((e, i) => addVideo(`ep${i + 1}`, e.Id, e.MediaSources[0].Id, e.MediaSources[0].Container));
    if (list.length) season = { name: series.Name, episodes: list.map((e, i) => ({ key: `ep${i + 1}`, name: e.Name })) };
  }
} catch (e) {
  console.log(`[WARN] could not pick a series: ${e.message}`);
}

const liveFiles = fs.existsSync(liveDir) ? fs.readdirSync(liveDir).filter((f) => /^[\w-]+\.m3u8$/.test(f)).sort() : [];
const INFO = {
  direct: refs.direct ? { title: label(refs.direct), fmt: fmt(refs.direct), url: `/s/direct/${routes.get('direct').file}` } : null,
  remux: refs.remux ? { title: label(refs.remux), fmt: fmt(refs.remux), url: `/s/remux/${routes.get('remux').file}` } : null,
  legacy: refs.legacy ? { title: label(refs.legacy), fmt: fmt(refs.legacy), url: `/s/legacy/${routes.get('legacy').file}` } : null,
  textsub: refs.textsub ? { title: label(refs.textsub), fmt: `${fmt(refs.textsub)}, ${subInfo}`, url: `/s/subvid/${routes.get('subvid').file}`, sub: '/s/sub/sub.srt' } : null,
  season: season ? { title: season.name, count: season.episodes.length, url: '/pt/season.m3u' } : null,
  live: liveFiles.length ? { title: liveFiles.join(', '), url: `/live/${liveFiles[0]}` } : null,
};

// ------------------------------------------------------------------ backend
const record = (obj) => fs.appendFileSync(resultsFile, JSON.stringify({ time: new Date().toISOString(), ...obj }) + '\n');
const hits = [];
const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://x');
  const ip = req.headers['x-real-ip'] || req.socket.remoteAddress;
  const ua = req.headers['user-agent'] || '';
  try {
    if (u.pathname === '/pt/' || u.pathname === '/pt/index.html') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(page());
    }
    if (u.pathname === '/pt/season.m3u' && season) {
      const host = req.headers.host;
      const body = ['#EXTM3U', ...season.episodes.flatMap((e) => [`#EXTINF:-1,${season.name} - ${e.name}`, `http://${host}/s/${e.key}/${routes.get(e.key).file}`])].join('\n') + '\n';
      res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(body);
    }
    if (u.pathname === '/pt/result' && req.method === 'POST') {
      let b = '';
      req.on('data', (d) => (b += d).length > 10000 && req.destroy());
      req.on('end', () => {
        try {
          const r = JSON.parse(b);
          record({ type: 'result', test: String(r.test).slice(0, 40), ok: !!r.ok, note: String(r.note || '').slice(0, 500), device: String(r.device || '').slice(0, 60), ip, ua });
          console.log(`  result: ${r.test} ${r.ok ? 'WORKED' : 'DID NOT WORK'} on ${r.device} (${ip})${r.note ? ' - ' + r.note : ''}`);
        } catch {}
        res.writeHead(204);
        res.end();
      });
      return;
    }
    const m = u.pathname.match(/^\/s\/([\w-]+)\/[^/]+$/);
    if (m && routes.has(m[1])) {
      const r = routes.get(m[1]);
      const range = req.headers.range || '-';
      if (!hits.some((h) => h.key === m[1] && h.ip === ip && h.range === range)) {
        hits.push({ key: m[1], ip, range });
        record({ type: 'hit', key: m[1], ip, range, ua });
        console.log(`  request: ${m[1]} from ${ip} range=${range} ${ua.slice(0, 70)}`);
      }
      res.writeHead(200, { 'X-Accel-Redirect': '/_jf' + r.path });
      return res.end();
    }
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('not found');
  } catch (e) {
    res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end(String(e.message));
  }
});
await new Promise((r) => server.listen(BACKEND_PORT, '127.0.0.1', r));

// ------------------------------------------------------------------ nginx
const jfHostPort = new URL(JF_URL).host;
const auth = `MediaBrowser Client="Sa7Portal", Device="Sa7Server", DeviceId="${JF_DEVICE_ID}", Version="0.1.0", Token="${token}"`;
const LIVE = toFwd(liveDir).replace(/\/$/, '');
const conf = `${confHeader('phone-test', 2048)}
http {
  include mime.types;
  default_type application/octet-stream;
  sendfile on;
  server_tokens off;
  log_format pt '$remote_addr [$time_local] "$request" $status $body_bytes_sent "$http_range" "$http_user_agent"';
  access_log logs/phone-test-access.log pt;
  map $host $sa7_jf_auth { default '${auth}'; }
  server {
    listen ${GATE_PORT};
    location = / { return 302 /pt/; }
    location /pt/ { proxy_pass http://127.0.0.1:${BACKEND_PORT}; proxy_set_header Host $http_host; proxy_set_header X-Real-IP $remote_addr; }
    location /s/ { proxy_pass http://127.0.0.1:${BACKEND_PORT}; proxy_set_header Host $http_host; proxy_set_header X-Real-IP $remote_addr; }
    location /_jf/ {
      internal;
      proxy_pass http://${jfHostPort}/;
      proxy_http_version 1.1;
      proxy_set_header Connection "";
      proxy_set_header Host ${jfHostPort};
      proxy_set_header Authorization $sa7_jf_auth;
      proxy_set_header Range $http_range;
      proxy_max_temp_file_size 0;
      proxy_read_timeout 300s;
    }
    location ~ ^/live/(?<lf>[\\w-]+\\.m3u8)$ { alias ${LIVE}/$lf; add_header Cache-Control "no-cache"; add_header Access-Control-Allow-Origin "*"; }
    location ~ ^/live/(?<lf>[\\w-]+\\.ts)$ { alias ${LIVE}/$lf; add_header Access-Control-Allow-Origin "*"; }
  }
}
`;

if (process.platform === 'win32') {
  const name = 'Sa7 Portal test 8088';
  const chk = spawnSync('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${name}`], { encoding: 'utf8' });
  if (chk.status !== 0) {
    const add = spawnSync('netsh', ['advfirewall', 'firewall', 'add', 'rule', `name=${name}`, 'dir=in', 'action=allow', 'protocol=TCP', 'localport=8088', 'profile=any'], { encoding: 'utf8' });
    console.log(add.status === 0 ? '[INFO] Firewall: opened TCP 8088 for the test' : `[WARN] Firewall: could not open 8088 (${add.stdout.trim()})`);
  }
}

let ng;
try {
  ng = await startNginx('phone-test', conf);
} catch (e) {
  console.log(`[FAIL] nginx: ${e.message}`);
  server.close();
  process.exit(1);
}

const confFile = ng.confFile;
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  console.log('\nStopping...');
  await ng.stop();
  try {
    fs.unlinkSync(confFile); // it contains the Jellyfin token
  } catch {}
  server.close();
  summarize();
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);

function summarize() {
  if (!fs.existsSync(resultsFile)) return;
  const rows = fs.readFileSync(resultsFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const results = rows.filter((r) => r.type === 'result');
  const lines = ['Phone test results (T010)', ''];
  for (const r of results) lines.push(`${r.ok ? '[PASS]' : '[FAIL]'} ${r.test} on ${r.device}${r.note ? ' - ' + r.note : ''}`);
  const keys = [...new Set(rows.filter((r) => r.type === 'hit').map((r) => r.key))];
  lines.push('', `Files requested by phones: ${keys.join(', ') || 'none'}`);
  const seeks = rows.filter((r) => r.type === 'hit' && r.range !== '-' && !/^bytes=0-$/.test(r.range)).length;
  lines.push(`Requests with a seek position (Range): ${seeks}`);
  fs.writeFileSync(path.join(OUT_DIR, 'phone-test.txt'), lines.join('\n') + '\n');
  console.log(lines.join('\n'));
}

console.log('');
console.log('Phone test is running.');
console.log(`  Open on each phone:  http://192.168.76.66:${GATE_PORT}`);
console.log(`  Live TV folder:      ${liveDir} (${liveFiles.length} channel playlists found)`);
console.log('  Results are saved to logs\\phase0\\phone-results.jsonl');
console.log('  Press Ctrl+C here when both phones are done.');
console.log('');

// ------------------------------------------------------------------ page
function page() {
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>اختبار التشغيل - استراحة نت صح</title>
<style>
  body { margin: 0; font-family: system-ui, -apple-system, "Segoe UI", Tahoma, sans-serif; background: #0e0f13; color: #eef0f4; line-height: 1.6; }
  header { padding: 16px; background: #171922; position: sticky; top: 0; z-index: 2; border-bottom: 1px solid #262a36; }
  h1 { font-size: 18px; margin: 0; }
  .dev { font-size: 13px; color: #9aa3b5; }
  main { padding: 12px; max-width: 640px; margin: 0 auto; }
  .card { background: #171922; border: 1px solid #262a36; border-radius: 12px; padding: 14px; margin-bottom: 12px; }
  .card h2 { font-size: 16px; margin: 0 0 4px; }
  .meta { font-size: 13px; color: #9aa3b5; margin-bottom: 10px; word-break: break-word; }
  .steps { font-size: 14px; margin: 0 0 10px; }
  button, a.btn { display: inline-block; font: inherit; font-size: 15px; border: 0; border-radius: 8px; padding: 10px 14px; margin: 4px 0 4px 6px; color: #fff; background: #c61111; text-decoration: none; cursor: pointer; }
  button.alt { background: #2a3040; }
  .verdict { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; align-items: center; }
  .verdict button { background: #1f6f43; }
  .verdict button.no { background: #7a2430; }
  .verdict input { flex: 1; min-width: 140px; padding: 9px; border-radius: 8px; border: 1px solid #333a4a; background: #0e0f13; color: #eef0f4; font: inherit; font-size: 14px; }
  .saved { color: #6fd39a; font-size: 14px; }
  video { width: 100%; background: #000; border-radius: 8px; margin-top: 6px; }
  .missing { color: #9aa3b5; font-size: 14px; }
  .note { font-size: 13px; color: #c9b77a; }
</style></head>
<body>
<header><h1>اختبار التشغيل على الجوال</h1><div class="dev" id="dev"></div></header>
<main id="main"></main>
<script>
const INFO = ${JSON.stringify(INFO)};
const ua = navigator.userAgent;
const isAndroid = /Android/i.test(ua);
const isIOS = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const device = isAndroid ? 'Android' : isIOS ? 'iPhone' : 'Other';
document.getElementById('dev').textContent = 'الجهاز: ' + (isAndroid ? 'أندرويد' : isIOS ? 'آيفون' : 'غير ذلك') + ' - ' + location.host;
const abs = (p) => location.origin + p;
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function vlcLink(url, title, sub, type) {
  if (isAndroid) {
    const u = new URL(url);
    let s = 'intent://' + u.host + u.pathname + u.search + '#Intent;scheme=' + u.protocol.replace(':', '') + ';type=' + (type || 'video/*') + ';package=org.videolan.vlc;S.title=' + encodeURIComponent(title) + ';';
    if (sub) s += 'S.subtitles_location=' + encodeURIComponent(sub) + ';';
    return s + 'S.browser_fallback_url=' + encodeURIComponent(location.origin + '/pt/#get-vlc') + ';end';
  }
  if (isIOS) return 'vlc-x-callback://x-callback-url/stream?url=' + encodeURIComponent(url) + (sub ? '&sub=' + encodeURIComponent(sub) : '');
  return url;
}
function openVlc(url, title, sub, type) {
  if (isIOS) {
    const t = setTimeout(() => { if (!document.hidden) alert('لم يُفتح VLC. هل هو مثبت؟ ثبّته من App Store ثم أعد المحاولة.'); }, 2000);
    document.addEventListener('visibilitychange', () => clearTimeout(t), { once: true });
  }
  location.href = vlcLink(url, title, sub, type);
}
function verdict(test) {
  return '<div class="verdict" data-test="' + test + '"><button onclick="send(this,true)">نجح</button><button class="no" onclick="send(this,false)">لم ينجح</button><input placeholder="ملاحظة (اختياري): بدون صوت، تقطيع..."></div>';
}
function send(btn, ok) {
  const box = btn.closest('.verdict');
  const note = box.querySelector('input').value;
  fetch('/pt/result', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ test: box.dataset.test, ok, note, device }) })
    .then(() => { box.innerHTML = '<span class="saved">سُجّلت النتيجة: ' + (ok ? 'نجح' : 'لم ينجح') + '</span>'; })
    .catch(() => alert('تعذر حفظ النتيجة'));
}
function card(test, title, data, body) {
  if (!data) return '<div class="card"><h2>' + title + '</h2><div class="missing">لا يوجد ملف مناسب في المكتبات المضافة حالياً.</div></div>';
  return '<div class="card"><h2>' + title + '</h2><div class="meta">' + esc(data.title) + (data.fmt ? '<br>' + esc(data.fmt) : '') + '</div>' + body + verdict(test) + '</div>';
}
function loadScript(src) { return new Promise((ok, no) => { const s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = no; document.head.appendChild(s); }); }
async function playLive() {
  const v = document.getElementById('live-video');
  const src = INFO.live.url;
  v.hidden = false;
  if (v.canPlayType('application/vnd.apple.mpegurl')) { v.src = src; v.play().catch(() => {}); return; }
  try { if (!window.Hls) await loadScript('https://cdn.jsdelivr.net/npm/hls.js@1/dist/hls.min.js'); } catch (e) { alert('تعذر تحميل مكتبة hls.js (تحتاج إنترنت لهذا الاختبار فقط)'); return; }
  if (window.Hls && Hls.isSupported()) { const h = new Hls(); h.loadSource(src); h.attachMedia(v); v.play().catch(() => {}); }
  else alert('المتصفح لا يدعم البث المباشر');
}

const html = [];
html.push(card('direct-browser', '١. فيلم MP4 داخل المتصفح', INFO.direct, INFO.direct ? '<p class="steps">اضغط تشغيل، ثم جرّب التقديم للأمام.</p><video controls playsinline preload="metadata" controlslist="nodownload" disablepictureinpicture oncontextmenu="return false" src="' + INFO.direct.url + '"></video>' : ''));
html.push(card('remux-vlc', '٢. فيلم MKV أو بصوت AC3/DTS في VLC', INFO.remux, INFO.remux ? '<p class="steps">يجب أن يُفتح VLC مباشرة ويشتغل الفيلم بالصوت. جرّب التقديم.</p><button onclick="openVlc(abs(INFO.remux.url), INFO.remux.title)">افتح في VLC</button>' : ''));
html.push(card('legacy-vlc', '٣. ملف قديم (AVI/RMVB) في VLC', INFO.legacy, INFO.legacy ? '<button onclick="openVlc(abs(INFO.legacy.url), INFO.legacy.title)">افتح في VLC</button>' : ''));
html.push(card('subtitle-vlc', '٤. ترجمة خارجية مع VLC', INFO.textsub, INFO.textsub ? '<p class="steps">هل تظهر الترجمة العربية بحروف سليمة؟</p><button onclick="openVlc(abs(INFO.textsub.url), INFO.textsub.title, abs(INFO.textsub.sub))">افتح في VLC مع الترجمة</button>' : ''));
html.push(card('season-vlc', '٥. حلقات الموسم كقائمة تشغيل في VLC', INFO.season, INFO.season ? '<p class="steps">بعد الحلقة الأولى هل ينتقل VLC للتالية؟ (يمكنك التقديم لآخر الحلقة)</p>' + (isAndroid ? '<button onclick="openVlc(abs(INFO.season.url), INFO.season.title, null, \\'video/*\\')">الطريقة ١</button><button class="alt" onclick="openVlc(abs(INFO.season.url), INFO.season.title, null, \\'audio/x-mpegurl\\')">الطريقة ٢</button>' : '<button onclick="openVlc(abs(INFO.season.url), INFO.season.title)">افتح القائمة في VLC</button>') : ''));
html.push(card('live-browser', '٦. البث المباشر داخل المتصفح', INFO.live, INFO.live ? '<button onclick="playLive()">شغّل القناة</button><video id="live-video" controls playsinline hidden></video><div class="note">إن لم يكن OSCastPro يعمل الآن فلن تظهر صورة.</div>' : ''));
html.push(card('live-vlc', '٧. البث المباشر في VLC', INFO.live, INFO.live ? '<button onclick="openVlc(abs(INFO.live.url), INFO.live.title)">افتح القناة في VLC</button>' : ''));
html.push('<div class="card" id="get-vlc"><h2>تثبيت VLC</h2><p class="steps">' + (isIOS ? 'ثبّت VLC من App Store ثم ارجع لهذه الصفحة.' : 'ثبّت VLC من Google Play ثم ارجع لهذه الصفحة.') + '</p></div>');
document.getElementById('main').innerHTML = html.join('');
</script>
</body></html>`;
}
