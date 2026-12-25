// T129.6 — "الكروت المجانية" on the server (decision ق-11; run by verify-cards.ps1).
// T130.2: the hidden treasure for watchers only (FR-1613): migration 015, its settings, and who is
// left out for downloading. T131: films and series only, no copy of the live playlists (ق-11.98).
// T141.3: the raffle, the fourth way (FR-1621): migration 023_raffles with every reference whole
// after it, the raffles and their rounds, their books, and what a phone and the hotspot are told.
//   node deploy\verify\cards.mjs [--port 80]
//
// T141.7: migration 024_raffle_excluded, the raffle's own repeat days, and that who was left out of
// a draw is written only at a draw and never won it; the raffles' answer to a phone says nothing of it.
// It reads and asks only: it draws no card, opens no box, sends no prediction, enters no raffle,
// changes no setting.
// What it leaves behind:
//   - its own admin session (15 minutes), removed at the end
//   - a few answers that write nothing: a made-up treasure ticket (refused: bad_ticket), a
//     prediction with a wrong body (422), an entry into a raffle with a wrong body (422) and one into
//     a round that does not exist (gone), "seen" for a card that is not the phone's (0 marked), an
//     upload LOOK (commit: false) of about 1 MB to a pool that does not exist (422), to see nginx
//     let a whole cards file through
//
//   1. the database: migrations 013_free_cards to 018_predict_paths_names, 023_raffles, and the copy before them; the
//      switches as set; the pools (free, held, given); the matches opened for predictions; the
//      winners by way, today and in all; and the books balance: every card given has one winner
//      and every winner a given card; no card held for a match that is closed; a match's own cards
//      left after it closed (to move or delete). T141: no reference broken by 023's rebuilt tables;
//      every open round of a raffle holds its prize; every winner of a raffle took all his cards;
//      a round that waits for its draw, and a daily raffle whose day was passed over, are said
//   2. as the owner (127.0.0.1): the cards page's answer, its totals against the database; the
//      list of predictions; the owner's card routes refused from a phone and without a session;
//      an upload of a whole file passes nginx
//   3. as a phone through nginx: the lucky hour, the treasure, the predictions and «كروتي»
//      answer, never cached; the refusals above. T141: the raffles' answer never says how many
//      entered, and the hotspot's file tells the open raffles the owner shows there, no more. T130: the treasure's answer of a watcher (no pages).
//      T131: nginx's config without the copy of the live playlists (ق-11.98), its old path 404, the
//      owner's text not naming live channels, a playlist of a channel still served
//   4. no card number in the logs of nginx or of the backend (ق-11.24): the cards given and up to
//      2000 others, looked for in the last 32 MB of each log; only how many are found is said,
//      never a number
// The phones' side is the checklist: deploy/verify/checklist-cards.md.
// Results also in C:\Sa7Portal\logs\verify\cards.txt and .json.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { NGINX_DIR, ROOT, fail, finish, heading, info, pass, readEnv, warn } from './lib/common.mjs';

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
const DB = path.join(ROOT, 'data', 'sa7.db');
const BACKUPS = path.join(ROOT, 'data', 'backups');
const LOG_DIRS = [path.join(NGINX_DIR, 'logs'), path.join(ROOT, 'logs', 'services')];
const LIVE_CONF = path.join(NGINX_DIR, 'conf', 'sa7-dynamic-live.conf');
const LOG_TAIL = 32 * 1_048_576;
const SAMPLE_OTHERS = 2000;
const CHROME = 'Mozilla/5.0 (Linux; Android 14; SM-A546E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36';
/** A device id of this script: never one of a subscriber (it is not 22 random characters of a phone). */
const MY_DEVICE = 'sa7verifycards00000000';
const DEFAULTS = {
  'cards.enabled': false,
  'cards.daily_cap': 0,
  'cards.repeat_block': true,
  'cards.repeat_days': 7,
  'cards.repeat_by': 'either',
  'cards.lucky.enabled': false,
  'cards.lucky.start': '21:00',
  'cards.lucky.count': 20,
  'cards.lucky.minutes': 60,
  'cards.lucky.pool': null,
  'cards.treasure.enabled': false,
  'cards.treasure.seconds': 120,
  'cards.treasure.chance': 20,
  'cards.treasure.daily': 0,
  'cards.treasure.pool': null,
  'cards.treasure.dl_block': true,
  'cards.treasure.dl_gb': 2,
  'cards.treasure.dl_hours': 24,
  'cards.treasure.note': 'شاهد فيلماً أو حلقة، وقد تظهر لك «هدية المشاهدة» عند خروجك من المشغّل: صندوق فيه كرت مجاني.',
  'cards.treasure.dl_note': 'هدية المشاهدة متوقفة مؤقتاً لهذا الجهاز لأن تحميله تجاوز الحد. تعود تلقائياً بعد انتهاء المدة.',
  'cards.predict.enabled': false,
  'cards.raffle.enabled': false,
  'cards.raffle.winners_hours': 24,
  'cards.raffle.repeat_days': 3,
};
const lans = Object.values(os.networkInterfaces())
  .flat()
  .filter((a) => a && a.family === 'IPv4' && !a.internal)
  .map((a) => a.address);
const lan = lans.find((a) => a.startsWith('192.168.76.')) ?? lans[0] ?? null;
/** As a phone (the server's LAN address) and as the owner on the server (127.0.0.1). */
const phone = lan ? `http://${lan}${port === 80 ? '' : `:${port}`}` : null;
const owner = `http://127.0.0.1:${port}`;

async function req(url, { method = 'GET', body, headers = {}, timeoutMs = 20000 } = {}) {
  const res = await fetch(url, {
    method,
    headers: { 'User-Agent': CHROME, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null;
  try {
    json = buf.length ? JSON.parse(buf.toString('utf8')) : null;
  } catch {
    // not JSON
  }
  return { status: res.status, headers: res.headers, json };
}
const nowS = () => Math.floor(Date.now() / 1000);
const yemenDay = (s) => new Date((s + 3 * 3600) * 1000).toISOString().slice(0, 10);

// ---------------------------------------------------------------- the session of this script
let db = null;
let token = null;
let cookie = '';
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
function openSession() {
  const u = db.prepare('SELECT id, username FROM admin_users ORDER BY id LIMIT 1').get();
  if (!u) return null;
  token = crypto.randomBytes(32).toString('base64url');
  const now = nowS();
  db.prepare("INSERT INTO admin_sessions (id_hash, user_id, created_at, last_seen_at, expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, '127.0.0.1', 'deploy/verify/cards.mjs')").run(sha256(token), u.id, now, now, now + 900);
  cookie = `sa7_admin=${token}`;
  return u.username;
}
function closeSession() {
  try {
    if (db && token) db.prepare('DELETE FROM admin_sessions WHERE id_hash = ?').run(sha256(token));
  } finally {
    db?.close();
  }
}
const admin = (p, o = {}) => req(`${owner}${p}`, { ...o, headers: { Cookie: cookie, ...(o.method && o.method !== 'GET' ? { 'X-Sa7-Admin': '1' } : {}), ...(o.headers ?? {}) } });
const setting = (key) => {
  const v = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value;
  if (v === undefined) return DEFAULTS[key];
  try {
    return JSON.parse(v);
  } catch {
    return DEFAULTS[key];
  }
};
const n = (sql, ...args) => Number(db.prepare(sql).get(...args)?.n ?? 0);

// ---------------------------------------------------------------- 1. the database
function database() {
  heading('1. The database (migrations 013_free_cards to 018_predict_paths_names, and 023_raffles)');
  if (!fs.existsSync(DB)) {
    fail('data\\sa7.db', `${DB} not found`);
    return false;
  }
  db = new DatabaseSync(DB);
  db.exec('PRAGMA busy_timeout = 5000');
  const done = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migrations'").get()
    ? db.prepare('SELECT version, name, applied_at FROM schema_migrations ORDER BY version').all()
    : [];
  const at = (v) => {
    const m = done.find((x) => Number(x.version) === v);
    return m ? new Date(Number(m.applied_at) * 1000).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : null;
  };
  if (!at(13) || !at(14)) {
    fail('Migrations 013 and 014', `not applied (found: ${done.map((m) => m.version).join(', ') || 'none'}): git pull, then deploy.ps1, then run this again`);
    return false;
  }
  pass('Migrations 013_free_cards and 014_predictions', `applied ${at(13)} and ${at(14)}`);
  if (!at(15)) {
    fail('Migration 015_download_hours (T130)', 'not applied: git pull, then deploy.ps1, then run this again');
    return false;
  }
  pass('Migration 015_download_hours (T130)', `applied ${at(15)}`);
  if (!at(16)) {
    fail('Migration 016_predict_tiers (T131)', 'not applied: git pull, then deploy.ps1, then run this again');
    return false;
  }
  pass('Migration 016_predict_tiers (T131)', `applied ${at(16)}`);
  if (!at(17)) {
    fail('Migration 017_cards_per_winner (T132)', 'not applied: git pull, then deploy.ps1, then run this again');
    return false;
  }
  pass('Migration 017_cards_per_winner (T132)', `applied ${at(17)}`);
  if (!at(18)) {
    fail('Migration 018_predict_paths_names (T134)', 'not applied: git pull, then deploy.ps1, then run this again');
    return false;
  }
  pass('Migration 018_predict_paths_names (T134)', `applied ${at(18)}`);
  if (!at(23)) {
    fail('Migration 023_raffles (T141)', 'not applied: git pull, then deploy.ps1, then run this again');
    return false;
  }
  pass('Migration 023_raffles (T141)', `applied ${at(23)}`);
  if (!at(24)) {
    fail('Migration 024_raffle_excluded (T141.7)', 'not applied: git pull, then deploy.ps1, then run this again');
    return false;
  }
  pass('Migration 024_raffle_excluded (T141.7)', `applied ${at(24)}`);
  const copies = fs.existsSync(BACKUPS) ? fs.readdirSync(BACKUPS).filter((f) => /before-0(1[345678]|2[34])\.db$/.test(f)).sort() : [];
  if (copies.length) pass('The copy before migrating', `data\\backups\\${copies.at(-1)}`);
  else warn('The copy before migrating', 'no data\\backups\\*-before-013.db to -018.db, -023.db or -024.db: was the database new?');
  // T141 (ق-11.112): 023 rebuilt cards, card_batches and card_wins with their rows; nothing may point at a row that is gone
  const broken = db.prepare('PRAGMA foreign_key_check').all();
  if (broken.length) fail('Every reference whole after 023', `${broken.length} row(s) pointing at a row that is gone (${[...new Set(broken.map((b) => `${b.table} -> ${b.parent}`))].join(', ')}): send me logs\\verify\\cards.json`);
  else pass('Every reference whole after 023', 'PRAGMA foreign_key_check finds nothing');

  // the switches as set
  const on = (k) => (setting(k) === true ? 'on' : 'off');
  const pool = (k) => {
    const id = setting(k);
    if (id === null) return 'no pool';
    const p = db.prepare('SELECT name, archived FROM card_pools WHERE id = ?').get(id);
    return p ? `«${p.name}»${p.archived ? ' (archived)' : ''}` : `pool ${id} (gone)`;
  };
  info('The general switch', `${on('cards.enabled')}; daily cap ${setting('cards.daily_cap') || 'open'}; one card per ${setting('cards.repeat_by') === 'device' ? 'device' : 'device or address'} every ${setting('cards.repeat_days')} day(s) ${setting('cards.repeat_block') ? '' : '(repeat rule off)'}`.trim());
  info('The lucky hour', `${on('cards.lucky.enabled')}; ${setting('cards.lucky.start')} Yemen time, ${setting('cards.lucky.count')} card(s) in ${setting('cards.lucky.minutes')} min, from ${pool('cards.lucky.pool')}`);
  info('The hidden treasure', `${on('cards.treasure.enabled')}; after ${setting('cards.treasure.seconds')} s of watching, chance ${setting('cards.treasure.chance')}%, ${setting('cards.treasure.daily') || 'no'} share a day, from ${pool('cards.treasure.pool')}`);
  const chars = (k) => [...String(setting(k) ?? '')].length;
  info('The treasure\'s downloaders and texts', `${setting('cards.treasure.dl_block') === false ? 'downloaders not left out' : `over ${setting('cards.treasure.dl_gb')} GB in 24 h left out for ${setting('cards.treasure.dl_hours')} h`}; the explanation ${chars('cards.treasure.note') ? `${chars('cards.treasure.note')} characters` : 'empty (not shown)'}, the message to downloaders ${chars('cards.treasure.dl_note') ? `${chars('cards.treasure.dl_note')} characters` : 'empty (not shown)'}`);
  const pages = db.prepare("SELECT 1 FROM settings WHERE key = 'cards.treasure.pages'").get();
  if (pages) info('cards.treasure.pages', 'still saved from before T130: unused now (the watching is the condition)');
  const hourNow = Math.floor(nowS() / 3600);
  info('Downloads per hour (015)', `${n('SELECT count(*) AS n FROM download_hours WHERE hour > ?', hourNow - 24)} row(s) in the last 24 hours, ${n('SELECT count(*) AS n FROM download_hours')} kept in all (9 days at most)`);
  info('The match prediction', on('cards.predict.enabled'));
  const sitOut = setting('cards.raffle.repeat_days');
  info(
    'The raffle (T141)',
    `${on('cards.raffle.enabled')}; a drawn raffle's winners are named on the home page for ${setting('cards.raffle.winners_hours')} hour(s); ${sitOut === 0 ? 'nobody is left out of a draw for having won (0 days)' : `a raffle's winner is left out of the draws for ${sitOut} day(s), silently (T141.7)`}`,
  );
  if (setting('cards.enabled') !== true) info('Nothing shows to subscribers', 'the general switch is off (the state after deploy): the checklist says when to turn it on');
  if (!env.SA7_GRANT_SECRET) warn('SA7_GRANT_SECRET', 'not in .env: a treasure box showing when the backend restarts cannot be opened after it');
  else pass('SA7_GRANT_SECRET', 'in .env: a treasure box survives a restart of the backend');

  // the pools and the matches
  const pools = db
    .prepare(
      `SELECT p.name, p.archived, sum(c.status = 'available') AS free, sum(c.status = 'reserved') AS held, sum(c.status = 'won') AS won
         FROM card_pools p LEFT JOIN cards c ON c.pool_id = p.id GROUP BY p.id ORDER BY p.archived, p.sort_order, p.id`,
    )
    .all();
  if (!pools.length) info('The pools', 'none yet: the checklist starts with one');
  else info('The pools', pools.map((p) => `«${p.name}»${p.archived ? ' (archived)' : ''}: ${Number(p.free ?? 0)} free, ${Number(p.held ?? 0)} held, ${Number(p.won ?? 0)} given`).join('; '));
  const now = nowS();
  // T131: a match may have both prizes (a round each); the rounds are counted, and how they are drawn
  info('Prediction rounds by draw', `${n("SELECT count(*) AS n FROM prediction_rounds WHERE status = 'open' AND draw = 'lottery'")} open by lottery, ${n("SELECT count(*) AS n FROM prediction_rounds WHERE status = 'open' AND draw = 'first'")} open to the earliest; ${n("SELECT count(DISTINCT provider || ' ' || provider_match_id) AS n FROM prediction_rounds WHERE status = 'open' AND kind = 'score' AND provider || ' ' || provider_match_id IN (SELECT provider || ' ' || provider_match_id FROM prediction_rounds WHERE status = 'open' AND kind = 'outcome')")} match(es) with both prizes`);
  // T134 (ق-11.106): one path a person a match: nobody in both open prizes of a match
  const twoPaths = n(
    `SELECT count(*) AS n FROM predictions o JOIN prediction_rounds orr ON orr.id = o.round_id
      WHERE orr.kind = 'outcome' AND orr.status = 'open' AND EXISTS (
        SELECT 1 FROM predictions s JOIN prediction_rounds sr ON sr.id = s.round_id
         WHERE sr.kind = 'score' AND sr.status = 'open' AND sr.provider = orr.provider AND sr.provider_match_id = orr.provider_match_id
           AND ((s.device_id IS NOT NULL AND s.device_id = o.device_id) OR (s.device_id IS NULL AND o.device_id IS NULL AND s.ip = o.ip)))`,
  );
  if (twoPaths) fail('One path a person (T134)', `${twoPaths} prediction(s) in both prizes of an open match: send me logs\\verify\\cards.json`);
  else pass('One path a person (T134)', 'nobody predicts both the exact score and who wins of one match');
  info(
    'Names (T134)',
    `${n('SELECT count(*) AS n FROM predictions WHERE predictor_name IS NOT NULL')} prediction(s) with a name, ${n('SELECT count(*) AS n FROM predictions WHERE shown_name IS NOT NULL')} corrected, ${n('SELECT count(*) AS n FROM predictions WHERE name_hidden = 1')} hidden; ${n('SELECT count(*) AS n FROM prediction_rounds WHERE winners_visible_until > ?', now)} match(es) naming their winners now`,
  );
  // T132: the cards each winner takes
  info('Cards per winner', `${n("SELECT count(*) AS n FROM prediction_rounds WHERE status = 'open' AND per_winner > 1")} open prize(s) giving a winner more than one card; ${n("SELECT count(*) AS n FROM card_wins WHERE lead_id IS NOT NULL")} card(s) given with a winner's first`);
  info('Prediction rounds', `${n("SELECT count(*) AS n FROM prediction_rounds WHERE status = 'open' AND kickoff_at > ?", now)} open, ${n("SELECT count(*) AS n FROM prediction_rounds WHERE status = 'open' AND kickoff_at <= ?", now)} waiting for a result, ${n("SELECT count(*) AS n FROM prediction_rounds WHERE status = 'settled'")} given out, ${n("SELECT count(*) AS n FROM prediction_rounds WHERE status = 'cancelled'")} cancelled`);
  const today = yemenDay(now);
  const by = (m, day) => n(`SELECT count(*) AS n FROM card_wins WHERE method = ?${day ? ' AND day = ?' : ''}`, ...(day ? [m, day] : [m]));
  raffles(now);
  info('Cards given', ['lucky', 'treasure', 'prediction', 'raffle'].map((m) => `${m} ${by(m, today)} today / ${by(m)} in all`).join('; '));

  // the books balance
  const wonNoWinner = n("SELECT count(*) AS n FROM cards c WHERE c.status = 'won' AND NOT EXISTS (SELECT 1 FROM card_wins w WHERE w.card_id = c.id)");
  const winnerNotWon = n("SELECT count(*) AS n FROM card_wins w JOIN cards c ON c.id = w.card_id WHERE c.status <> 'won'");
  if (wonNoWinner || winnerNotWon) fail('Every card given has one winner', `${wonNoWinner} card(s) given with no winner, ${winnerNotWon} winner(s) of a card not given: send me logs\\verify\\cards.json`);
  else pass('Every card given has one winner', `${n('SELECT count(*) AS n FROM card_wins')} winner(s), each of one card given`);
  // T141: a card is held for an open match or for an open round of a raffle, never for both, never for neither
  const heldClosed =
    n("SELECT count(*) AS n FROM cards c JOIN prediction_rounds r ON r.id = c.round_id WHERE c.status = 'reserved' AND r.status <> 'open'") +
    n("SELECT count(*) AS n FROM cards c JOIN raffle_rounds r ON r.id = c.raffle_round_id WHERE c.status = 'reserved' AND r.status <> 'open'");
  const heldLost = n(
    "SELECT count(*) AS n FROM cards c WHERE c.status = 'reserved' AND NOT EXISTS (SELECT 1 FROM prediction_rounds r WHERE r.id = c.round_id) AND NOT EXISTS (SELECT 1 FROM raffle_rounds r WHERE r.id = c.raffle_round_id)",
  );
  if (heldClosed || heldLost) fail('No card held for a match or a raffle that is over', `${heldClosed} held for a closed match or raffle, ${heldLost} for none: they would never come back to their pool`);
  else pass('No card held for a match or a raffle that is over', `${n("SELECT count(*) AS n FROM cards WHERE status = 'reserved'")} held, each for an open match or an open raffle`);
  // T132 (ق-11.101, ق-11.103): a pool's open prize holds winners × per_winner; a winner's cards are all of one round and one winner, the first named by them
  const heldWrong = n(
    "SELECT count(*) AS n FROM prediction_rounds r WHERE r.status = 'open' AND r.pool_id IS NOT NULL AND (SELECT count(*) FROM cards c WHERE c.round_id = r.id AND c.status = 'reserved') <> r.winners * r.per_winner",
  );
  const strayCards = n(
    `SELECT count(*) AS n FROM card_wins w LEFT JOIN card_wins l ON l.id = w.lead_id
      WHERE w.lead_id IS NOT NULL AND (l.id IS NULL OR l.lead_id IS NOT NULL OR l.round_id IS NOT w.round_id OR l.raffle_round_id IS NOT w.raffle_round_id OR l.ip IS NOT w.ip OR l.device_id IS NOT w.device_id)`,
  );
  const shortWinners = n(
    `SELECT count(*) AS n FROM predictions p JOIN prediction_rounds r ON r.id = p.round_id
      WHERE p.win_id IS NOT NULL AND (SELECT count(*) FROM card_wins w WHERE w.id = p.win_id OR w.lead_id = p.win_id) <> r.per_winner`,
  );
  if (heldWrong || strayCards || shortWinners)
    fail('Each winner\'s cards (T132)', `${heldWrong} open prize(s) holding other than winners × cards each, ${strayCards} card(s) not of their winner's first, ${shortWinners} winner(s) with another count of cards: send me logs\\verify\\cards.json`);
  else pass('Each winner\'s cards (T132)', 'every open prize holds winners × cards each, and every winner took all their cards together');
  const left = n("SELECT count(*) AS n FROM cards c JOIN prediction_rounds r ON r.id = c.round_id WHERE c.pool_id IS NULL AND c.status = 'available' AND r.status <> 'open'");
  if (left) info('A match\'s own cards left', `${left}: «التوقعات» in the cards page, move them to a pool or delete them`);
  raffleBooks();
  return true;
}

// ---------------------------------------------------------------- T141: the raffles
/** The raffles and their rounds as they stand; what waits for the owner is said. */
function raffles(now) {
  const of = (where) => n(`SELECT count(*) AS n FROM raffles WHERE ${where}`);
  info('Raffles', `${of("repeat = 'once' AND status = 'active'")} once and going, ${of("repeat = 'daily' AND status = 'active'")} daily and going, ${of("repeat = 'daily' AND status = 'stopped'")} daily and stopped, ${of("status = 'done'")} done`);
  const rounds = (where, ...args) => n(`SELECT count(*) AS n FROM raffle_rounds r JOIN raffles f ON f.id = r.raffle_id WHERE ${where}`, ...args);
  info(
    'Raffle rounds',
    `${rounds("r.status = 'open' AND r.open_at <= ?1 AND r.close_at > ?1", now)} with the registration open, ${rounds("r.status = 'open' AND r.open_at > ?", now)} not open yet, ${rounds("r.status = 'drawn'")} drawn, ${rounds("r.status = 'cancelled'")} cancelled; ${n('SELECT count(*) AS n FROM raffle_entries')} entr(ies) kept (90 days after a round closes)`,
  );
  const mine = rounds("r.status = 'open' AND r.close_at <= ? AND f.draw = 'manual'", now);
  if (mine) info('Raffles waiting for «اسحب الآن»', `${mine}: «القرعة» in the cards page (the header of the panel says so too)`);
  // one that draws by itself is drawn within seconds of its close (the clock ticks every 20 s) while the switches are on
  const late = rounds("r.status = 'open' AND r.close_at <= ? AND f.draw = 'auto'", now - 120);
  if (late && setting('cards.enabled') === true && setting('cards.raffle.enabled') === true) warn('A raffle not drawn', `${late} round(s) closed more than two minutes ago and still not drawn: is Sa7Backend running? (services.msc)`);
  else if (late) info('Raffles closed while switched off', `${late}: drawn when the cards and the raffle are switched on again, or by «اسحب الآن»`);
  const skipped = db.prepare("SELECT skip_reason AS reason, count(*) AS n FROM raffles WHERE repeat = 'daily' AND status = 'active' AND skip_reason IS NOT NULL GROUP BY skip_reason").all();
  if (skipped.length) info('Daily raffles whose day was passed over', `${skipped.map((s) => `${s.n} for ${s.reason}`).join(', ')}: the reason and what to do are in «القرعة»`);
}

/** The raffle's books (ق-11.115, ق-11.117): what is held, what was given, and to whom. */
function raffleBooks() {
  // an open round from a pool holds winners × cards each; one with its own cards has them all waiting
  const heldWrong = n(
    `SELECT count(*) AS n FROM raffle_rounds r WHERE r.status = 'open'
        AND (SELECT count(*) FROM cards c WHERE c.raffle_round_id = r.id AND ((r.pool_id IS NOT NULL AND c.status = 'reserved') OR (r.pool_id IS NULL AND c.pool_id IS NULL AND c.status = 'available'))) <> r.winners * r.per_winner`,
  );
  const twoOpen = n("SELECT count(*) AS n FROM (SELECT raffle_id FROM raffle_rounds WHERE status = 'open' GROUP BY raffle_id HAVING count(*) > 1)");
  // every winner took all his cards, of his round; never more winners than the raffle has
  const shortWinners = n(
    `SELECT count(*) AS n FROM raffle_entries e JOIN raffle_rounds r ON r.id = e.round_id
      WHERE e.win_id IS NOT NULL AND (SELECT count(*) FROM card_wins w WHERE (w.id = e.win_id OR w.lead_id = e.win_id) AND w.method = 'raffle' AND w.raffle_round_id = r.id) <> r.per_winner`,
  );
  const tooMany = n("SELECT count(*) AS n FROM raffle_rounds r WHERE (SELECT count(*) FROM raffle_entries e WHERE e.round_id = r.id AND e.win_id IS NOT NULL) > r.winners");
  const noEntry = n("SELECT count(*) AS n FROM card_wins w WHERE w.method = 'raffle' AND w.lead_id IS NULL AND NOT EXISTS (SELECT 1 FROM raffle_entries e WHERE e.win_id = w.id) AND EXISTS (SELECT 1 FROM raffle_entries e WHERE e.round_id = w.raffle_round_id)");
  const wonEarly = n("SELECT count(*) AS n FROM raffle_entries e JOIN raffle_rounds r ON r.id = e.round_id WHERE e.win_id IS NOT NULL AND r.status <> 'drawn'");
  // T141.7 (ق-11.152): who was left out is written at the draw alone, and never won it
  const outAndWon = n('SELECT count(*) AS n FROM raffle_entries WHERE excluded = 1 AND win_id IS NOT NULL');
  const outEarly = n("SELECT count(*) AS n FROM raffle_entries e JOIN raffle_rounds r ON r.id = e.round_id WHERE e.excluded = 1 AND r.status <> 'drawn'");
  if (outAndWon || outEarly) fail('Left out of a draw (T141.7)', `${outAndWon} entry(ies) left out that won all the same, ${outEarly} marked in a round that is not drawn: send me logs\\verify\\cards.json`);
  else pass('Left out of a draw (T141.7)', `${n('SELECT count(*) AS n FROM raffle_entries WHERE excluded = 1')} entry(ies) left out of their draws, none of them a winner`);
  if (heldWrong || twoOpen || shortWinners || tooMany || noEntry || wonEarly)
    fail(
      'The raffle\'s books (T141)',
      `${heldWrong} open round(s) holding other than winners × cards each, ${twoOpen} raffle(s) with two open rounds, ${shortWinners} winner(s) with another count of cards, ${tooMany} round(s) with more winners than set, ${noEntry} card(s) given to nobody who entered, ${wonEarly} winner(s) of a round not drawn: send me logs\\verify\\cards.json`,
    );
  else pass('The raffle\'s books (T141)', 'every open round holds its prize, one open round a raffle, and every winner took all his cards after the draw');
  // T141.8 (ق-11.155, ق-11.156): one entry a device, one chance an address. Several entries of one address are expected (a private
  // window, another browser, phones behind one router, the next subscriber on the address): they share one chance at the draw
  const twice = n("SELECT count(*) AS n FROM (SELECT e.round_id, e.ip FROM raffle_entries e JOIN raffle_rounds r ON r.id = e.round_id WHERE r.status = 'open' GROUP BY e.round_id, e.ip HAVING count(*) > 1)");
  if (twice) info('Addresses with more than one entry in an open raffle', `${twice}: each address has one chance at the draw, whichever of its entries the lottery picks (T141.8); they are marked in the owner's list`);
  const left = n("SELECT count(*) AS n FROM cards c JOIN raffle_rounds r ON r.id = c.raffle_round_id WHERE c.pool_id IS NULL AND c.status = 'available' AND r.status <> 'open'");
  if (left) info('A raffle\'s own cards left', `${left}: «القرعة» in the cards page, move them to a pool or delete them`);
}

// ---------------------------------------------------------------- 2. as the owner
async function asOwner() {
  heading('2. What the owner gets on the server (127.0.0.1)');
  const who = openSession();
  if (!who) {
    fail('An admin account', 'none in admin_users: run deploy\\install.ps1');
    return;
  }
  let r = await admin('/api/admin/cards');
  if (r.status !== 200) fail('GET /api/admin/cards', `HTTP ${r.status}`);
  else {
    const o = r.json;
    const missing = ['lucky', 'treasure', 'predict', 'raffle'].filter((k) => !o?.[k]);
    if (missing.length) fail('The cards page', `no ${missing.join(', ')} in the answer: this backend is older than ${missing.includes('raffle') && missing.length === 1 ? 'T141' : 'T129.5'}`);
    else pass('The cards page', `the lucky hour, the treasure, the prediction and the raffle are in it (as ${who})`);
    const t = o?.treasure;
    if (t && (!t.excluded || !('dlBlock' in (t.settings ?? {})))) fail('The treasure in the cards page', 'no downloaders in the answer: this backend is older than T130');
    else if (t) info('Left out of the treasure now for downloading', t.settings.dlBlock ? `${t.excluded.devices} device(s) and ${t.excluded.addresses} address(es)` : 'the rule is off');
    const free = n("SELECT count(*) AS n FROM cards c JOIN card_pools p ON p.id = c.pool_id WHERE c.status = 'available' AND p.archived = 0");
    const held = n("SELECT count(*) AS n FROM cards WHERE status = 'reserved' OR (status = 'available' AND pool_id IS NULL)");
    if (o?.totals?.available === free && o?.totals?.reserved === held) pass('Its numbers', `${free} free, ${held} held for matches and raffles: as in the database`);
    else fail('Its numbers', `the page says ${o?.totals?.available} free and ${o?.totals?.reserved} held, the database ${free} and ${held}`);
  }
  r = await admin('/api/admin/cards/rounds');
  if (r.status === 200 && Array.isArray(r.json?.rounds) && Array.isArray(r.json?.upcoming)) pass('The predictions tab', `${r.json.rounds.length} round(s) listed, ${r.json.upcoming.filter((m) => m.rounds?.score === null || m.rounds?.outcome === null).length} coming match(es) with a prize still to open`);
  else fail('GET /api/admin/cards/rounds', `HTTP ${r.status}`);

  // T141: the raffle's tab, and what the header of every admin page is told (ق-11.126)
  r = await admin('/api/admin/cards/raffles');
  if (r.status === 200 && Array.isArray(r.json?.raffles) && Array.isArray(r.json?.rounds) && r.json?.alerts) {
    const waiting = n("SELECT count(*) AS n FROM raffle_rounds WHERE status = 'open' AND close_at <= ?", nowS());
    pass('The raffle\'s tab', `${r.json.raffles.length} raffle(s) and ${r.json.rounds.length} round(s) listed; ${r.json.alerts.waiting} waiting for «اسحب الآن», ${r.json.alerts.skipped.length} daily passed over`);
    if (r.json.alerts.waiting > waiting) fail('The raffle\'s alert', `the tab says ${r.json.alerts.waiting} waiting, the database has ${waiting} closed and not drawn`);
  } else fail('GET /api/admin/cards/raffles', `HTTP ${r.status}`);
  r = await admin('/api/admin/me');
  if (r.status === 200 && typeof r.json?.alerts?.raffles === 'number' && typeof r.json?.alerts?.raffleSkipped === 'number') pass('The header\'s alerts', `raffles ${r.json.alerts.raffles}, raffleSkipped ${r.json.alerts.raffleSkipped}`);
  else fail('The header\'s alerts', `no raffles / raffleSkipped in GET /api/admin/me (HTTP ${r.status}): this backend is older than T141.2`);

  // refused from a phone and without a session
  for (const p of ['/api/admin/cards', '/api/admin/cards/rounds', '/api/admin/cards/wins', '/api/admin/cards/raffles']) {
    const fromPhone = phone ? await req(`${phone}${p}`, { headers: { Cookie: cookie } }) : null;
    const noSession = await req(`${owner}${p}`);
    if ((fromPhone === null || fromPhone.status === 403) && noSession.status === 401) pass(`${p} from a phone / without a session`, `${fromPhone?.status ?? 'no LAN address'} / 401`);
    else fail(`${p} from a phone / without a session`, `${fromPhone?.status ?? '-'} / ${noSession.status}`);
  }

  // a whole cards file through nginx: a LOOK (commit false) to a pool that does not exist
  const text = Array.from({ length: 20_000 }, (_, i) => `VERIFY${String(i).padStart(43, '0')}`).join('\n');
  r = await admin('/api/admin/cards/upload', { method: 'POST', body: { poolId: 999_999_999, text, commit: false }, timeoutMs: 60_000 });
  const size = Buffer.byteLength(JSON.stringify({ poolId: 999_999_999, text, commit: false }));
  if (r.status === 422 && r.json?.error?.details?.poolId) pass('A whole cards file passes nginx', `${(size / 1_048_576).toFixed(2)} MB reached the backend (a look to no pool: nothing saved)`);
  else if (r.status === 413) fail('A whole cards file passes nginx', `nginx refused ${(size / 1_048_576).toFixed(2)} MB (413): client_max_body_size in nginx.conf`);
  else fail('A whole cards file passes nginx', `HTTP ${r.status}`);
}

// ---------------------------------------------------------------- 3. as a phone
async function asPhone() {
  heading(`3. What a phone gets through nginx (${phone ?? 'no LAN address'})`);
  if (!phone) {
    warn('As a phone', 'the server has no LAN address: only the checklist can check this');
    return;
  }
  const h = { 'X-Sa7-Device': MY_DEVICE };
  for (const [p, shape] of [
    ['/api/cards/lucky', (j) => typeof j?.status === 'string' && typeof j?.now === 'string'],
    // T130: a watcher's answer: the seconds, the owner's text, whether this phone is left out; no pages any more
    ['/api/cards/treasure', (j) => j?.status === 'hidden' || (j?.status === 'active' && typeof j.seconds === 'number' && 'note' in j && 'excluded' in j && !('pages' in j))],
    // T131: the matches, each with its prizes; never how the cards are drawn (ق-11.99)
    ['/api/cards/predict', (j) => j?.status === 'hidden' || (Array.isArray(j?.matches) && 'note' in j && !/"draw":|lottery/.test(JSON.stringify(j)))],
    // T141: the raffles; never how many entered (ق-11.121), never a pool or how it is drawn
    ['/api/cards/raffle', (j) => j?.status === 'hidden' || (j?.status === 'active' && typeof j.now === 'string' && Array.isArray(j.raffles) && !/"entrants"|"eligible"|"excluded"|"blocked"|"pool|"draw"/.test(JSON.stringify(j)))],
    ['/api/cards/mine', (j) => Array.isArray(j?.items) && typeof j?.keepDays === 'number'],
  ]) {
    const r = await req(`${phone}${p}`, { headers: h });
    const cache = r.headers.get('cache-control') ?? '';
    if (r.status === 200 && shape(r.json) && /no-store/.test(cache)) pass(`GET ${p}`, `${r.json.status ?? `${r.json.items.length} card(s) of this script`}; ${cache}`);
    else if (r.status === 503) warn(`GET ${p}`, '503: the portal is in maintenance');
    else fail(`GET ${p}`, `HTTP ${r.status}, Cache-Control "${cache}"`);
  }
  let r = await req(`${phone}/api/cards/treasure/open`, { method: 'POST', body: { deviceId: MY_DEVICE, ticket: `${nowS() + 60}.${'A'.repeat(22)}.${'B'.repeat(43)}` } });
  if (r.status === 200 && r.json?.result?.reason === 'bad_ticket') pass('A made-up treasure ticket', 'refused: bad_ticket');
  else fail('A made-up treasure ticket', `HTTP ${r.status} ${JSON.stringify(r.json?.result ?? r.json)?.slice(0, 120)}`);
  // round 0: wrong whatever rounds there are (a missing round is answered "gone" before the body's kind is looked at)
  r = await req(`${phone}/api/cards/predict`, { method: 'POST', body: { deviceId: MY_DEVICE, roundId: 0, home: 1, away: 0 } });
  if (r.status === 422) pass('A prediction with a wrong body', '422: nothing written');
  else fail('A prediction with a wrong body', `HTTP ${r.status}`);
  // T141: an entry with no name is refused before anything is looked at; a round that does not exist is "gone"
  r = await req(`${phone}/api/cards/raffle/enter`, { method: 'POST', body: { deviceId: MY_DEVICE, roundId: 999_999_999 } });
  if (r.status === 422) pass('An entry into a raffle with a wrong body', '422: nothing written');
  else fail('An entry into a raffle with a wrong body', `HTTP ${r.status}`);
  r = await req(`${phone}/api/cards/raffle/enter`, { method: 'POST', body: { deviceId: MY_DEVICE, roundId: 999_999_999, name: 'verify' } });
  if (r.status === 200 && r.json?.ok === false && r.json?.reason === 'gone') pass('An entry into a round that does not exist', 'refused: gone');
  else fail('An entry into a round that does not exist', `HTTP ${r.status} ${JSON.stringify(r.json)?.slice(0, 120)}`);
  if (n('SELECT count(*) AS n FROM raffle_entries WHERE device_id = ?', MY_DEVICE)) fail('This script entered a raffle', 'an entry of its device is in raffle_entries: send me logs\\verify\\cards.json');
  await hotspotRaffles();
  r = await req(`${phone}/api/cards/seen`, { method: 'POST', body: { deviceId: MY_DEVICE, ids: [1] } });
  if (r.status === 200 && r.json?.marked === 0) pass('"seen" for a card that is not the phone\'s', 'nothing marked');
  else fail('"seen" for a card that is not the phone\'s', `HTTP ${r.status} ${JSON.stringify(r.json)}`);
  await liveOut();
}

// ---------------------------------------------------------------- T141.3: the raffles in the hotspot's file
// The sign-in pages are told the raffles whose registration is open and that the owner shows there
// (ق-11.116, ق-11.135): two at most, with the name, the closing and the announcement; nothing of
// who entered, of cards or of pools. The file is rewritten every 30 seconds: a raffle that opened or
// closed in the last minute may not be in step yet.
async function hotspotRaffles() {
  const r = await req(`${phone}/api/public/hotspot-promo`);
  if (r.status !== 200 || typeof r.json?.on !== 'boolean') {
    warn('The hotspot\'s file', `HTTP ${r.status}: verify-hotspot.ps1 checks it; the raffles in it were not looked at`);
    return;
  }
  const told = (r.json.items ?? []).filter((i) => i.kind === 'raffle');
  const now = nowS();
  const open = n("SELECT count(*) AS n FROM raffle_rounds r JOIN raffles f ON f.id = r.raffle_id WHERE r.status = 'open' AND r.open_at <= ?1 AND r.close_at > ?1 AND f.hotspot = 1", now);
  const should = r.json.on && setting('cards.enabled') === true && setting('cards.raffle.enabled') === true ? Math.min(2, open) : 0;
  const leak = /"entrants"|"winners"|"perWinner"|"pool/.test(JSON.stringify(told));
  const wrongLink = told.some((i) => i.cta?.path !== '/?src=hs#raffle');
  if (leak || wrongLink) fail('The raffles in the hotspot\'s file', `${leak ? 'a count or a pool is told; ' : ''}${wrongLink ? 'a link that is not the raffle\'s' : ''}`);
  else if (told.length === should) pass('The raffles in the hotspot\'s file', `${told.length} told (${open} open and shown there; two at most), each with its name, its closing and its link`);
  else warn('The raffles in the hotspot\'s file', `${told.length} told, ${should} expected: the file is rewritten every 30 seconds; run this again in a minute`);
}

// ---------------------------------------------------------------- T131.2: live channels are not watching
// The treasure is for films and series alone (decision ق-11.98): nginx no longer copies the live
// playlists to the backend (T130's "mirror" went), and the owner's text no longer names them.
async function liveOut() {
  if (!fs.existsSync(LIVE_CONF)) fail('nginx: sa7-dynamic-live.conf', `${LIVE_CONF} not found: deploy.ps1 writes it`);
  else {
    const conf = fs.readFileSync(LIVE_CONF, 'utf8');
    if (/mirror\s+\/_sa7_live_seen;/.test(conf) || /_sa7_live_seen/.test(conf)) fail('nginx: no copy of the live playlists', 'sa7-dynamic-live.conf still has "mirror /_sa7_live_seen": the file is from before T131; run deploy.ps1');
    else pass('nginx: no copy of the live playlists', 'live channels do not count for the treasure (ق-11.98)');
  }
  const outside = await req(`${phone}/_sa7_live_seen`, { headers: { 'X-Sa7-Live': '/live/x.m3u8' } });
  if (outside.status === 404) pass('The old copy\'s path', '404');
  else fail('The old copy\'s path', `HTTP ${outside.status} (should be 404)`);
  const note = setting('cards.treasure.note');
  if (typeof note === 'string' && /مباشر|البث|قناة|قنوات/.test(note)) warn('The treasure\'s text', 'the owner\'s text still names live channels: they no longer count (ق-11.98); change it from the cards page');
  // a playlist of a channel of the portal's folder, as a phone asks it: served as before
  const ch = db.prepare("SELECT name, source FROM channels WHERE source_type = 'local' AND visible = 1 ORDER BY sort_order, id LIMIT 1").get();
  if (!ch) {
    info('A live playlist', 'no channel of the portal\'s folder shown to subscribers: nothing to ask');
    return;
  }
  const t = Date.now();
  const pl = await req(`${phone}/live/${encodeURIComponent(ch.source)}`);
  const ms = Date.now() - t;
  if (pl.status === 200) pass(`A live playlist («${ch.name}»)`, `HTTP 200 in ${ms} ms`);
  else if (pl.status === 404) warn(`A live playlist («${ch.name}»)`, '404: the channel is not running now (Sa7Live)');
  else warn(`A live playlist («${ch.name}»)`, `HTTP ${pl.status}`);
}

// ---------------------------------------------------------------- 4. the logs
function logs() {
  heading('4. No card number in the logs (ق-11.24)');
  const codes = [
    ...db.prepare("SELECT code FROM cards WHERE status = 'won'").all(),
    ...db.prepare("SELECT code FROM cards WHERE status <> 'won' ORDER BY random() LIMIT ?").all(SAMPLE_OTHERS),
  ]
    .map((r) => r.code)
    // a number too short could be anything in a log (a port, a size): looked for from 6 characters
    .filter((c) => c.length >= 6);
  if (!codes.length) {
    info('Cards to look for', 'none of 6 characters or more yet: run this again after the first upload');
    return;
  }
  const files = LOG_DIRS.filter((d) => fs.existsSync(d)).flatMap((d) => fs.readdirSync(d).filter((f) => /\.log$/i.test(f)).map((f) => path.join(d, f)));
  if (!files.length) {
    warn('The logs', `no .log file in ${LOG_DIRS.join(' or ')}`);
    return;
  }
  let found = 0;
  const where = new Set();
  for (const f of files) {
    const size = fs.statSync(f).size;
    const fd = fs.openSync(f, 'r');
    const len = Math.min(size, LOG_TAIL);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, size - len);
    fs.closeSync(fd);
    const text = buf.toString('utf8');
    for (const c of codes)
      if (text.includes(c)) {
        found++;
        where.add(path.basename(f));
      }
  }
  if (found) fail('No card number in the logs', `${found} card number(s) found in ${[...where].join(', ')} (the numbers are not shown here): send me the file names, not the files`);
  else pass('No card number in the logs', `${codes.length} card number(s) looked for in ${files.length} log file(s) (the last 32 MB of each): none`);
}

// ---------------------------------------------------------------- run
try {
  if (database()) {
    await asOwner();
    await asPhone();
    logs();
  }
} catch (e) {
  fail('The check stopped', e instanceof Error ? e.message : String(e));
} finally {
  closeSession();
}
const ok = finish('cards', { port, lan }, OUT);
process.exit(ok ? 0 : 1);
