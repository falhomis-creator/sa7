// T135.1 — hotspot/promo.ts and hotspot/admin.ts (FR-1617; decision ق-12): what the MikroTik pages
// are told, the file nginx serves, and the owner's look at it.

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { createRound, settleRound, type RoundAdmin } from '../../src/cards/predict.js';
import { cancelRaffleRound, changeRaffle, createRaffle, drawRound, enter, type RaffleAdmin } from '../../src/cards/raffle.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { buildPromo, HotspotPromo, ITEMS_MAX, PREDICT_PATH, PROMO_FILE, PROMO_TTL_S, promoText, RAFFLES_MAX, readHotspotSettings, whenWords, type Promo } from '../../src/hotspot/promo.js';

// 9 December, 18:00 in Yemen
const T = Math.floor(Date.parse('2026-12-09T15:00:00Z') / 1000);
const KICK = T + 3 * 3600; // 21:00 in Yemen
let db: Db;
let dir: string;

beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db);
  dir = mkdtempSync(path.join(tmpdir(), 'sa7-hotspot-'));
  db.raw.exec(`INSERT INTO card_pools (id, name, created_at) VALUES (1, 'عادي 200', 1);
    INSERT INTO card_batches (id, pool_id, lines, added, duplicates, invalid, created_at) VALUES (1, 1, 8, 8, 0, 0, 1);
    INSERT INTO cards (code, pool_id, batch_id) VALUES ('K-1', 1, 1), ('K-2', 1, 1), ('K-3', 1, 1), ('K-4', 1, 1), ('K-5', 1, 1), ('K-6', 1, 1), ('K-7', 1, 1), ('K-8', 1, 1);
    INSERT INTO competitions (id, provider, provider_code, name, enabled) VALUES (900, 'football-data', 'TST', 'دوري التجربة', 1);`);
  match(1, 'fd-1', KICK, 'الهلال', 'النصر');
  match(2, 'fd-2', KICK + 86_400, 'الأهلي', 'الاتحاد');
  set('cards.enabled', true);
  set('cards.predict.enabled', true);
});
afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

function set(key: string, value: unknown): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
}
function match(id: number, pid: string, kickoff: number, home: string, away: string, status = 'scheduled'): void {
  db.prepare("INSERT INTO matches (id, provider, provider_match_id, competition_id, home, away, kickoff_at, status, manual) VALUES (?, 'football-data', ?, ?, ?, ?, ?, ?, 0)").run(id, pid, 900, home, away, kickoff, status);
}
const open = (matchId: number, kind: 'score' | 'outcome' = 'score', winners = 1) =>
  createRound(db, { matchId, kind, poolId: 1, winners, commit: true }, T, 'fares').round as RoundAdmin;
const note = (roundId: number, text: string) => db.prepare('UPDATE prediction_rounds SET note = ? WHERE id = ?').run(text, roundId);

describe('whenWords: the Yemen clock in words, as the portal card says it', () => {
  it('today, tomorrow, another day; 12 hours with ص and م', () => {
    expect(whenWords(KICK, T)).toBe('اليوم 9:00 م');
    expect(whenWords(KICK + 86_400, T)).toBe('غداً 9:00 م');
    expect(whenWords(KICK + 3 * 86_400, T)).toBe('12 ديسمبر 9:00 م');
    // 00:30 and 12:05 on the Yemen clock
    expect(whenWords(Math.floor(Date.parse('2026-12-09T21:30:00Z') / 1000), T)).toBe('غداً 12:30 ص');
    expect(whenWords(Math.floor(Date.parse('2026-12-10T09:05:00Z') / 1000), T)).toBe('غداً 12:05 م');
    expect(whenWords(Math.floor(Date.parse('2027-01-01T06:00:00Z') / 1000), T)).toBe('1 يناير 9:00 ص');
    // the Yemen day turns at 21:00 UTC: 23:59 Yemen is still today
    expect(whenWords(Math.floor(Date.parse('2026-12-09T20:59:00Z') / 1000), T)).toBe('اليوم 11:59 م');
  });
});

describe('buildPromo: what the hotspot pages are told', () => {
  it('nothing open: on, the general text, no item', () => {
    expect(buildPromo(db, T)).toEqual({ v: 1, ttl: PROMO_TTL_S, on: true, note: 'أفلام ومسلسلات وقنوات مباشرة في انتظارك داخل «استراحة نت صح».', items: [] });
  });

  it('a match open for predictions: its names, time, text, closing and link; nothing of cards, pools, predictions or draws', () => {
    const r = open(1, 'score', 3);
    open(1, 'outcome', 2);
    note(r.id, 'نص المباراة');
    const p = buildPromo(db, T);
    expect(p.items).toHaveLength(1);
    const it = p.items[0];
    expect(it).toEqual({
      key: expect.stringMatching(/^p-[0-9a-f]{12}$/),
      kind: 'predict',
      where: ['login', 'alogin', 'status'],
      title: 'الهلال × النصر',
      sub: 'دوري التجربة · اليوم 9:00 م',
      body: 'نص المباراة',
      until: KICK,
      countdownTo: KICK,
      cap: 0,
      cta: { label: 'توقّع الآن', path: PREDICT_PATH },
    });
    const text = promoText(p);
    for (const leak of ['winners', 'pool', 'عادي', 'draw', 'lottery', 'first', 'predictions', '"id"', 'K-1', 'fd-1', 'perWinner', 'per_winner', 'roundId']) expect(text, leak).not.toContain(leak);
  });

  it('the general text over the predictions when the match has none; none at all: null', () => {
    open(1);
    expect(buildPromo(db, T).items[0]?.body).toBe('توقّع نتيجة المباراة قبل صافرة البداية، وقد تربح كرتاً مجانياً. بالتوفيق!');
    set('cards.predict.note', '');
    expect(buildPromo(db, T).items[0]?.body).toBeNull();
  });

  it('the nearest first, at most ITEMS_MAX; the key stays the same for a match and differs between matches', () => {
    for (let i = 3; i <= 6; i++) match(i, `fd-${i}`, KICK + i * 600, `فريق ${i}`, `خصم ${i}`);
    for (const id of [2, 6, 1, 5, 4, 3]) open(id);
    const p = buildPromo(db, T);
    expect(ITEMS_MAX).toBe(3);
    expect(p.items.map((x) => x.title)).toEqual(['الهلال × النصر', 'فريق 3 × خصم 3', 'فريق 4 × خصم 4']);
    // one source for all: the key tells the matches apart by the source's id
    expect(new Set(p.items.map((x) => x.key)).size).toBe(3);
    expect(buildPromo(db, T + 60).items[0]?.key).toBe(p.items[0]?.key);
  });

  it('a match whose kickoff came, settled, cancelled, or postponed by its source is not told', () => {
    const r1 = open(1);
    open(2);
    expect(buildPromo(db, KICK).items.map((x) => x.title)).toEqual(['الأهلي × الاتحاد']);
    settleRound(db, r1.id, { home: 1, away: 0 }, KICK + 7200, 'fares');
    db.prepare("UPDATE matches SET status = 'postponed' WHERE id = 2").run();
    expect(buildPromo(db, T).items).toEqual([]);
  });

  it('predictions off, or the free cards off: no item, the window still on', () => {
    open(1);
    set('cards.predict.enabled', false);
    expect(buildPromo(db, T)).toMatchObject({ on: true, items: [] });
    set('cards.predict.enabled', true);
    set('cards.enabled', false);
    expect(buildPromo(db, T)).toMatchObject({ on: true, items: [] });
  });

  it('the owner\'s switch off, or maintenance: on false, nothing else', () => {
    open(1);
    const off: Promo = { v: 1, ttl: PROMO_TTL_S, on: false, note: null, items: [] };
    set('hotspot.promo.enabled', false);
    expect(buildPromo(db, T)).toEqual(off);
    set('hotspot.promo.enabled', true);
    set('maintenance.enabled', true);
    expect(buildPromo(db, T)).toEqual(off);
  });

  it('the owner\'s text and the hours between two windows, as saved', () => {
    open(1);
    set('hotspot.promo.note', 'سطر\nثانٍ');
    set('hotspot.promo.cap_hours', 6);
    const p = buildPromo(db, T);
    expect(p.note).toBe('سطر\nثانٍ');
    expect(p.items[0]?.cap).toBe(6);
    set('hotspot.promo.note', '');
    expect(buildPromo(db, T).note).toBeNull();
    // a value the registry refuses is not used
    set('hotspot.promo.cap_hours', 73);
    expect(readHotspotSettings(db).capHours).toBe(0);
  });
});

describe('buildPromo: the raffles (T141.3; ق-11.116, ق-11.135)', () => {
  // closes at 21:00 in Yemen (KICK) unless told otherwise
  const raffle = (body: Record<string, unknown> = {}): RaffleAdmin =>
    createRaffle(db, { title: 'قرعة الخميس 🎁', note: 'سحب على كرتين 🎉🎉\nبالتوفيق للجميع', repeat: 'once', draw: 'manual', poolId: 1, winners: 2, closeAt: '2026-12-09T21:00', commit: true, ...body }, T, 'fares').raffle as RaffleAdmin;
  const roundOf = (f: RaffleAdmin): number => (f.current as NonNullable<RaffleAdmin['current']>).id;
  const titles = (now = T) => buildPromo(db, now).items.map((x) => x.title);
  beforeEach(() => set('cards.raffle.enabled', true));

  it('a raffle whose registration is open: its name, when it closes, the announcement as written, the link; nothing of who entered, of cards, pools or winners', () => {
    const f = raffle();
    expect(enter(db, { ip: '10.9.1.3', deviceId: 'Qk3xZ_0123456789abcdef', device: 'android' }, { roundId: roundOf(f), name: 'أبو خالد' }, T + 60).ok).toBe(true);
    const p = buildPromo(db, T + 120);
    expect(p.items).toEqual([
      {
        key: expect.stringMatching(/^r-[0-9a-f]{12}$/),
        kind: 'raffle',
        where: ['login', 'alogin', 'status'],
        title: 'قرعة الخميس 🎁',
        sub: 'يُغلق التسجيل اليوم 9:00 م',
        body: 'سحب على كرتين 🎉🎉\nبالتوفيق للجميع',
        until: KICK,
        countdownTo: KICK,
        cap: 0,
        cta: { label: 'سجّل في القرعة', path: '/?src=hs#raffle' },
      },
    ]);
    const text = promoText(p);
    for (const hidden of ['K-1', 'عادي 200', 'أبو خالد', 'winners', 'entrants', 'perWinner', 'pool', '10.9.1.3']) expect(text, hidden).not.toContain(hidden);
    // the same while the round is the same; another round, another key; the hours between two windows are the owner's
    set('hotspot.promo.cap_hours', 6);
    const again = buildPromo(db, T + 600).items;
    expect([again[0]?.key, again[0]?.cap]).toEqual([p.items[0]?.key, 6]);
    raffle({ title: 'قرعة ثانية', note: null, closeAt: '2026-12-09T22:00' });
    const two = buildPromo(db, T + 600).items;
    expect(two.map((x) => [x.title, x.body])).toEqual([['قرعة الخميس 🎁', 'سحب على كرتين 🎉🎉\nبالتوفيق للجميع'], ['قرعة ثانية', null]]);
    expect(two[1]?.key).not.toBe(two[0]?.key);
  });

  it('told only while its registration is open and the owner shows it here: not before, not from the second it closes, not drawn or cancelled', () => {
    const hidden = raffle({ title: 'بلا هوتسبوت', hotspot: false });
    expect(titles()).toEqual([]);
    changeRaffle(db, hidden.id, { hotspot: true }, T);
    expect(titles()).toEqual(['بلا هوتسبوت']);
    changeRaffle(db, hidden.id, { hotspot: false }, T);
    const later = raffle({ title: 'تبدأ لاحقاً', openAt: '2026-12-09T19:00' });
    expect(titles(T + 3599)).toEqual([]);
    expect(titles(T + 3600)).toEqual(['تبدأ لاحقاً']);
    expect(titles(KICK - 1)).toEqual(['تبدأ لاحقاً']);
    // closed, waiting for the owner's draw
    expect(titles(KICK)).toEqual([]);
    drawRound(db, roundOf(later), KICK + 60, 'fares');
    expect(titles(KICK + 61)).toEqual([]);
    const gone = raffle({ title: 'ملغاة', closeAt: '2026-12-10T21:00' });
    expect(titles()).toEqual(['ملغاة']);
    cancelRaffleRound(db, roundOf(gone), T + 5, 'fares');
    expect(titles(T + 6)).toEqual([]);
  });

  it('the raffles off, or the free cards off: no raffle, the matches still told; the window off: nothing', () => {
    raffle();
    open(1);
    expect(buildPromo(db, T).items.map((x) => x.kind)).toEqual(['predict', 'raffle']);
    set('cards.raffle.enabled', false);
    expect(buildPromo(db, T).items.map((x) => x.kind)).toEqual(['predict']);
    set('cards.raffle.enabled', true);
    set('cards.predict.enabled', false);
    expect(buildPromo(db, T).items.map((x) => x.kind)).toEqual(['raffle']);
    set('cards.enabled', false);
    expect(buildPromo(db, T)).toMatchObject({ on: true, items: [] });
    set('cards.enabled', true);
    set('hotspot.promo.enabled', false);
    expect(buildPromo(db, T)).toMatchObject({ on: false, items: [] });
  });

  it('with the matches: the nearest to close first, ITEMS_MAX at most, RAFFLES_MAX raffles; three earlier matches do not hide the raffle', () => {
    expect([ITEMS_MAX, RAFFLES_MAX]).toEqual([3, 2]);
    for (let i = 3; i <= 5; i++) match(i, `fd-${i}`, KICK + i * 600, `فريق ${i}`, `خصم ${i}`);
    for (const id of [1, 3, 4, 5]) open(id);
    // closes after every one of the three nearest matches: it takes the last place
    raffle({ title: 'قرعة الليل', winners: 1, closeAt: '2026-12-09T23:30' });
    expect(titles()).toEqual(['الهلال × النصر', 'فريق 3 × خصم 3', 'قرعة الليل']);
    // one that closes first of all leads, and login.html's line is its
    raffle({ title: 'قرعة العصر', winners: 1, closeAt: '2026-12-09T19:00' });
    expect(titles()).toEqual(['قرعة العصر', 'الهلال × النصر', 'فريق 3 × خصم 3']);
    // two raffles before the matches: a match keeps its place; a third raffle is not told
    raffle({ title: 'قرعة المغرب', winners: 1, closeAt: '2026-12-09T20:00' });
    raffle({ title: 'قرعة ثالثة', winners: 1, closeAt: '2026-12-09T20:30' });
    expect(titles()).toEqual(['قرعة العصر', 'قرعة المغرب', 'الهلال × النصر']);
  });
});

describe('HotspotPromo: the file nginx serves', () => {
  const file = () => path.join(dir, PROMO_FILE);
  it('written at once, its folder made; again only when its text changes', () => {
    let now = T * 1000;
    const w = new HotspotPromo({ db, file: file(), now: () => now });
    expect(w.status()).toEqual({ file: file(), writtenAt: null, builtAt: null, error: null });
    expect(w.refresh()).toEqual({ changed: true });
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual(buildPromo(db, T));
    expect(existsSync(`${file()}.tmp`)).toBe(false);
    now += 30_000;
    expect(w.refresh()).toEqual({ changed: false });
    expect(w.status()).toMatchObject({ writtenAt: T, builtAt: T + 30, error: null });
    open(1);
    expect(w.refresh()).toEqual({ changed: true });
    expect((JSON.parse(readFileSync(file(), 'utf8')) as Promo).items).toHaveLength(1);
    // the kickoff passes: the item goes
    now = KICK * 1000;
    expect(w.refresh()).toEqual({ changed: true });
    expect((JSON.parse(readFileSync(file(), 'utf8')) as Promo).items).toHaveLength(0);
  });

  it('when the rename fails (Windows, nginx reading the file): the text goes in directly, no temporary file left', () => {
    writeFileSync(path.join(dir, 'x'), '');
    const w = new HotspotPromo({ db, file: file(), now: () => T * 1000, rename: () => { throw new Error('EPERM'); } });
    expect(w.refresh()).toEqual({ changed: true });
    expect(JSON.parse(readFileSync(file(), 'utf8'))).toEqual(buildPromo(db, T));
    expect(existsSync(`${file()}.tmp`)).toBe(false);
  });

  it('a failure keeps the old file, is said once in the log and in the status, and clears after a success', () => {
    const logs: string[] = [];
    const w = new HotspotPromo({ db, file: file(), now: () => T * 1000, log: (m) => logs.push(m) });
    w.refresh();
    const before = readFileSync(file(), 'utf8');
    db.raw.exec('ALTER TABLE prediction_rounds RENAME TO pr_gone');
    expect(w.refresh()).toEqual({ changed: false });
    expect(w.refresh()).toEqual({ changed: false });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatch(/^hotspot promo not written: /);
    expect(w.status().error).toMatch(/pr_gone|prediction_rounds/);
    expect(readFileSync(file(), 'utf8')).toBe(before);
    db.raw.exec('ALTER TABLE pr_gone RENAME TO prediction_rounds');
    w.refresh();
    expect(w.status().error).toBeNull();
  });

  it('poke: rebuilt on the next turn, once for many pokes; start writes at once and on the timer, stop ends it', async () => {
    const w = new HotspotPromo({ db, file: file(), now: () => T * 1000, everyMs: 20 });
    let n = 0;
    const real = w.refresh.bind(w);
    w.refresh = () => (n++, real());
    w.poke();
    w.poke();
    w.poke();
    expect(n).toBe(0);
    await new Promise((r) => setImmediate(r));
    expect(n).toBe(1);
    w.start();
    expect(n).toBe(2);
    await new Promise((r) => setTimeout(r, 70));
    w.stop();
    const after = n;
    expect(after).toBeGreaterThanOrEqual(3);
    await new Promise((r) => setTimeout(r, 50));
    expect(n).toBe(after);
  });
});

describe('the app: the file follows the owner\'s changes, and his look at it', () => {
  const PW = 'كلمة-سر-طويلة 2026';
  it('written when ready; rewritten right after a change under /api/admin/; GET /api/admin/hotspot', async () => {
    setPassword(db, 'fares', PW);
    const file = path.join(dir, PROMO_FILE);
    const now = () => T * 1000;
    const app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now }, hotspot: { file, everyMs: 3_600_000 } });
    await app.ready();
    const read = () => JSON.parse(readFileSync(file, 'utf8')) as Promo;
    expect(read()).toMatchObject({ on: true, items: [] });
    const login = await app.inject({ method: 'POST', url: '/api/admin/login', headers: { 'x-sa7-admin': '1' }, remoteAddress: '127.0.0.1', payload: { username: 'fares', password: PW } });
    expect(login.statusCode).toBe(200);
    const cookie = String(login.headers['set-cookie']).split(';')[0] as string;
    const admin = { 'x-sa7-admin': '1', cookie };
    const save = (changes: Record<string, unknown>) => app.inject({ method: 'PUT', url: '/api/admin/settings', headers: admin, remoteAddress: '127.0.0.1', payload: { changes } });

    expect((await save({ 'hotspot.promo.enabled': false })).statusCode).toBe(200);
    await new Promise((r) => setImmediate(r));
    expect(read()).toMatchObject({ on: false });
    // a refused save changes nothing, and writes nothing
    expect((await save({ 'hotspot.promo.cap_hours': 99 })).statusCode).toBe(422);
    expect((await save({ 'hotspot.promo.enabled': true, 'hotspot.promo.note': 'أهلاً', 'hotspot.promo.cap_hours': 12 })).statusCode).toBe(200);
    // a match opened from the cards page reaches the file at once too
    const opened = await app.inject({ method: 'POST', url: '/api/admin/cards/rounds', headers: admin, remoteAddress: '127.0.0.1', payload: { matchId: 1, kind: 'score', poolId: 1, winners: 1, commit: true } });
    expect(opened.statusCode).toBe(201);
    await new Promise((r) => setImmediate(r));
    expect(read()).toMatchObject({ on: true, note: 'أهلاً', items: [{ title: 'الهلال × النصر', cap: 12 }] });

    const look = await app.inject({ method: 'GET', url: '/api/admin/hotspot', headers: admin, remoteAddress: '127.0.0.1' });
    expect(look.statusCode).toBe(200);
    expect(look.json()).toEqual({
      promo: read(),
      settings: { enabled: true, note: 'أهلاً', capHours: 12 },
      path: '/api/public/hotspot-promo',
      file: { file, writtenAt: '2026-12-09T15:00:00Z', builtAt: '2026-12-09T15:00:00Z', error: null },
    });
    // the owner's page only: not from a subscriber's address
    expect((await app.inject({ method: 'GET', url: '/api/admin/hotspot', remoteAddress: '10.9.1.3' })).statusCode).toBe(403);
    await app.close();
  });

  it('without a file (tests of other routes): nothing is written; the look says file null', async () => {
    setPassword(db, 'fares', PW);
    const app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false });
    const login = await app.inject({ method: 'POST', url: '/api/admin/login', headers: { 'x-sa7-admin': '1' }, remoteAddress: '127.0.0.1', payload: { username: 'fares', password: PW } });
    const cookie = String(login.headers['set-cookie']).split(';')[0] as string;
    const look = await app.inject({ method: 'GET', url: '/api/admin/hotspot', headers: { 'x-sa7-admin': '1', cookie }, remoteAddress: '127.0.0.1' });
    expect(look.json()).toMatchObject({ file: null, promo: { on: true } });
    await app.close();
  });
});
