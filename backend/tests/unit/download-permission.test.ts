// T109 — May this video be downloaded? (FR-1501, FR-1503; contract 2, 6.2 and 6.6; data-model.md
// "006_downloads": the table of cases, each row here as it is there.)
//
// Three readers of one rule are held to the same answer in every case: the pure functions of
// downloads/permission.ts, fileDownloadable() (what T110 will ask at every request), and what the
// subscriber's phone receives (the "download" field of the title page and of each episode).

import type { LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { episodeAllows, fileDownloadable, onNas, sectionAllows, titleAllows, type DownloadChoice } from '../../src/downloads/permission.js';

const NOW = 1_796_083_200; // 2026-12-01T00:00:00Z
const hex = (n: number, p = 'a') => `${p}${n.toString(16).padStart(31, '0')}`;
const PW = 'كلمة-سر-طويلة 2026';
const NAS = '10.0.0.9';
const nas = (file: string) => `\\\\${NAS}\\sa7-02\\${file}`;

const FILM = hex(1); // section 1, one file on the NAS
const OTHER = hex(2); // the same section, one file on the NAS
const NO_PATH = hex(3); // its file has no path (Jellyfin gave none)
const TWO = hex(4); // two versions: the first on another host, the second on the NAS
const SERIES = hex(10);
const [E1, E2, E3] = [hex(1, 'e'), hex(2, 'e'), hex(3, 'e')] as [string, string, string]; // E3: its file is not on the NAS
const SEASON = hex(1, 'c');
const CLIP = hex(20); // section 3, which is in no tab
const PENDING = hex(30); // section 4, not active
const AUDIO = hex(40); // section 5 (tab صوتيات)

/**
 * Tabs from the migration: 1 أفلام, 2 مسلسلات, 3 منوعات, 4 صوتيات.
 * Sections: 1 أفلام عربية (tab 1) · 2 مسلسلات (tab 2) · 3 مقاطع (no tab) · 4 pending (tab 1) · 5 شيلات (tab 4).
 */
function seed(db: Db): void {
  db.raw.exec(`
    INSERT INTO sections (id, jf_id, jf_name, kind, status, tab_id, sort_order, updated_at) VALUES
      (1, '${hex(1, 's')}', 'أفلام عربية', 'movies', 'active', 1, 1, ${NOW - 999}),
      (2, '${hex(2, 's')}', 'مسلسلات', 'series', 'active', 2, 2, ${NOW - 999}),
      (3, '${hex(3, 's')}', 'مقاطع', 'clips', 'active', NULL, 3, ${NOW - 999}),
      (4, '${hex(4, 's')}', 'بانتظار التفعيل', 'movies', 'pending', 1, 4, ${NOW - 999}),
      (5, '${hex(5, 's')}', 'شيلات', 'audio', 'active', 4, 5, ${NOW - 999});
  `);
  const t = db.prepare(
    `INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, quality, compat, season_count, episode_count)
     VALUES (?, ?, ?, ?, ?, ?, ${NOW - 100}, ?, 1, '720p', 'web', ?, ?)`,
  );
  t.run(1, FILM, 1, 'movie', 'الرسالة', 'a', 'الرساله', 0, 0);
  t.run(2, OTHER, 1, 'movie', 'عمر المختار', 'b', 'عمر المختار', 0, 0);
  t.run(3, NO_PATH, 1, 'movie', 'بلا مسار', 'c', 'بلا مسار', 0, 0);
  t.run(4, TWO, 1, 'movie', 'نسختان', 'd', 'نسختان', 0, 0);
  t.run(10, SERIES, 2, 'series', 'باب الحارة', 'e', 'باب الحاره', 1, 3);
  t.run(20, CLIP, 3, 'video', 'مقطع', 'f', 'مقطع', 0, 0);
  t.run(30, PENDING, 4, 'movie', 'في قسم معلّق', 'g', 'في قسم معلق', 0, 0);
  t.run(40, AUDIO, 5, 'audio', 'شيلة', 'h', 'شيله', 0, 0);
  db.raw.exec(`
    INSERT INTO seasons (id, jf_id, title_id, number, name, episode_count, seen_run) VALUES (1, '${SEASON}', 10, 1, 'الموسم 1', 3, 1);
    INSERT INTO episodes (id, jf_id, title_id, season_id, season_no, number, name, runtime_s, added_at, sort_key, seen_run) VALUES
      (1, '${E1}', 10, 1, 1, 1, 'الحلقة 1', 2580, ${NOW}, 10, 1),
      (2, '${E2}', 10, 1, 1, 2, 'الحلقة 2', 2600, ${NOW}, 20, 1),
      (3, '${E3}', 10, 1, 1, 3, 'الحلقة 3', 2700, ${NOW}, 30, 1);
  `);
  const f = db.prepare(
    `INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, episode_id, version_index, file_name, nas_path, container, quality, compat, size, duration_s, seen_run)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'mkv', '720p', 'web', 1000000, 6000, 1)`,
  );
  f.run(1, hex(1, 'f'), FILM, 1, null, 0, 'film.mkv', nas('الافلام\\film.mkv'));
  f.run(2, hex(2, 'f'), OTHER, 2, null, 0, 'other.mkv', nas('other.mkv'));
  f.run(3, hex(3, 'f'), NO_PATH, 3, null, 0, 'nopath.mkv', null);
  f.run(4, hex(4, 'f'), TWO, 4, null, 0, 'first.mkv', '\\\\10.0.0.77\\elsewhere\\first.mkv');
  f.run(5, hex(5, 'f'), TWO, 4, null, 1, 'second.mkv', nas('second.mkv'));
  f.run(11, hex(11, 'f'), E1, 10, 1, 0, 'e1.mkv', nas('e1.mkv'));
  f.run(12, hex(12, 'f'), E2, 10, 2, 0, 'e2.mkv', nas('e2.mkv'));
  f.run(13, hex(13, 'f'), E3, 10, 3, 0, 'e3.mkv', 'D:\\local\\e3.mkv');
  f.run(20, hex(20, 'f'), CLIP, 20, null, 0, 'clip.mp4', nas('clip.mp4'));
  f.run(30, hex(30, 'f'), PENDING, 30, null, 0, 'pending.mkv', nas('pending.mkv'));
  f.run(40, hex(40, 'f'), AUDIO, 40, null, 0, 'sheela.mp3', nas('sheela.mp3'));
}

let db: Db;
let app: ReturnType<typeof buildApp>;
let cookie: string;
/** The catalogue version is read again at most every 2 s: each subscriber request comes 3 s later. */
let clock = NOW * 1000;
/** When set, the admin's changes all happen at this moment (two changes in the same second). */
let pinned: number | null = null;
beforeEach(async () => {
  clock = NOW * 1000;
  pinned = null;
  db = openDatabase(':memory:');
  migrate(db);
  seed(db);
  setPassword(db, 'fares', PW, NOW * 1000);
  app = buildApp({ db, build: 'test', nasHost: NAS, jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => pinned ?? clock }, stream: { now: () => clock } });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
});
afterEach(async () => {
  await app.close();
  db.close();
});

const admin = (method: 'GET' | 'PUT' | 'POST' | 'DELETE', url: string, body?: unknown) =>
  app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) }, ...(body !== undefined ? { payload: body as object } : {}) });
const phone = (url: string, headers: Record<string, string> = {}) => (clock += 3000, app.inject({ method: 'GET', url, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3', ...headers } }));
const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;
const nowS = () => Math.floor(clock / 1000);

// ---- the levels, written straight into the tables (the admin routes have their own tests below) ----
type Tab = 'on' | 'off';
const setTab = (id: number, v: Tab) => db.prepare('UPDATE tabs SET download = ? WHERE id = ?').run(v === 'on' ? 1 : 0, id);
const setSection = (id: number, v: DownloadChoice) => db.prepare('UPDATE sections SET download = ? WHERE id = ?').run(v, id);
const setTitle = (jf: string, v: DownloadChoice) =>
  db.prepare('INSERT INTO title_overrides (title_jf_id, download) VALUES (?, ?) ON CONFLICT (title_jf_id) DO UPDATE SET download = excluded.download').run(jf, v);
const setEpisode = (jf: string, v: Exclude<DownloadChoice, 'inherit'>) => db.prepare('INSERT INTO episode_overrides (episode_jf_id, download) VALUES (?, ?)').run(jf, v);

/** What the phone is told about a film, a clip or an audio file. */
const button = async (jf: string) => ((await phone(`/api/titles/${jf}`)).json() as { download: boolean }).download;
/** What the phone is told about each episode of the season, in order. */
const episodeButtons = async () => ((await phone(`/api/seasons/${SEASON}/episodes`)).json() as { items: { id: string; download: boolean }[] }).items.map((e) => e.download);
/** What T110 will be told for the file itself. */
const file = (id: number) => fileDownloadable(db, id, nowS(), NAS);

describe('the rule itself (downloads/permission.ts)', () => {
  it('a section follows its tab unless it says on or off; in no tab it is off', () => {
    expect(sectionAllows({ dl_tab: 1, dl_section: 'inherit' })).toBe(true);
    expect(sectionAllows({ dl_tab: 0, dl_section: 'inherit' })).toBe(false);
    expect(sectionAllows({ dl_tab: null, dl_section: 'inherit' })).toBe(false);
    expect(sectionAllows({ dl_tab: 0, dl_section: 'on' })).toBe(true);
    expect(sectionAllows({ dl_tab: null, dl_section: 'on' })).toBe(true);
    expect(sectionAllows({ dl_tab: 1, dl_section: 'off' })).toBe(false);
  });

  it('the most specific setting that is not "inherit" wins, in both directions', () => {
    const all: DownloadChoice[] = ['inherit', 'on', 'off'];
    for (const dl_tab of [0, 1, null])
      for (const dl_section of all)
        for (const dl_title of all)
          for (const episode of all) {
            const l = { dl_tab, dl_section, dl_title };
            const expected = [episode, dl_title, dl_section].find((x) => x !== 'inherit') ?? (dl_tab === 1 ? 'on' : 'off');
            expect(episodeAllows(l, episode), JSON.stringify({ ...l, episode })).toBe(expected === 'on');
            if (episode === 'inherit') expect(titleAllows(l)).toBe(expected === 'on');
          }
  });

  it('only a file on the NAS of this portal counts as a file to download (ش4)', () => {
    expect(onNas(nas('a\\b.mkv'), NAS)).toBe(true);
    expect(onNas(null, NAS)).toBe(false);
    expect(onNas('\\\\10.0.0.77\\share\\b.mkv', NAS)).toBe(false);
    expect(onNas('D:\\local\\b.mkv', NAS)).toBe(false);
    expect(onNas(nas('..\\b.mkv'), NAS)).toBe(false);
  });
});

describe('the cases of data-model.md "006_downloads", row by row', () => {
  it('nothing is downloadable after the migration: off everywhere (ش2)', async () => {
    expect(db.prepare('SELECT download FROM tabs').all().every((t) => t.download === 0)).toBe(true);
    for (const jf of [FILM, OTHER, NO_PATH, TWO, CLIP, AUDIO]) expect(await button(jf), jf).toBe(false);
    expect(await episodeButtons()).toEqual([false, false, false]);
    for (const id of [1, 2, 3, 4, 5, 11, 12, 13, 20, 30, 40]) expect(file(id), `file ${id}`).toBe(false);
  });

  it('1. tab off · section inherit · title inherit: no button', async () => {
    setTab(1, 'off');
    expect(await button(FILM)).toBe(false);
    expect(file(1)).toBe(false);
  });

  it('2. tab on · section inherit · title inherit: a button', async () => {
    setTab(1, 'on');
    expect(await button(FILM)).toBe(true);
    expect(await button(OTHER)).toBe(true);
    expect(file(1)).toBe(true);
    expect(file(2)).toBe(true);
    // the other tabs are untouched
    expect(await button(AUDIO)).toBe(false);
    expect(await episodeButtons()).toEqual([false, false, false]);
    expect(file(11)).toBe(false);
  });

  it('3. tab on · section off · title inherit: no button', async () => {
    setTab(1, 'on');
    setSection(1, 'off');
    expect(await button(FILM)).toBe(false);
    expect(file(1)).toBe(false);
  });

  it('4. tab off · section off · title on: a button for this title alone', async () => {
    setTab(1, 'off');
    setSection(1, 'off');
    setTitle(FILM, 'on');
    expect(await button(FILM)).toBe(true);
    expect(await button(OTHER)).toBe(false);
    expect(file(1)).toBe(true);
    expect(file(2)).toBe(false);
  });

  it('5. tab on · section inherit · title off · episode on: a button for this episode alone', async () => {
    setTab(2, 'on');
    setTitle(SERIES, 'off');
    setEpisode(E2, 'on');
    expect(await episodeButtons()).toEqual([false, true, false]);
    expect([file(11), file(12), file(13)]).toEqual([false, true, false]);
  });

  it('6. tab off · section on · title inherit · episode off: a button for every episode but this one', async () => {
    setTab(2, 'off');
    setSection(2, 'on');
    setEpisode(E1, 'off');
    db.prepare('UPDATE media_files SET nas_path = ? WHERE id = 13').run(nas('e3.mkv')); // here E3 is on the NAS like the others
    expect(await episodeButtons()).toEqual([false, true, true]);
    expect([file(11), file(12), file(13)]).toEqual([false, true, true]);
  });

  it('a series never has a button of its own: the decision is at each episode (contract 2)', async () => {
    setTab(2, 'on');
    setTitle(SERIES, 'on');
    expect(await button(SERIES)).toBe(false);
    expect(await episodeButtons()).toEqual([true, true, false]); // E3: no file on the NAS
    // not even with a file filed under the series itself (a trailer, a mistake of the library)
    db.prepare(
      `INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, episode_id, version_index, file_name, nas_path, compat, seen_run) VALUES (99, ?, ?, 10, NULL, 0, 'trailer.mkv', ?, 'web', 1)`,
    ).run(hex(99, 'f'), SERIES, nas('trailer.mkv'));
    expect(await button(SERIES)).toBe(false);
  });

  it('a section in no tab is off until it is set on itself (ش2); a film, a clip and an audio file alike (ش6)', async () => {
    expect(await button(CLIP)).toBe(false);
    expect(file(20)).toBe(false);
    setSection(3, 'on');
    expect(await button(CLIP)).toBe(true);
    expect(file(20)).toBe(true);
    setTab(4, 'on');
    expect(await button(AUDIO)).toBe(true);
    expect(file(40)).toBe(true);
  });
});

describe('what no setting can lift', () => {
  beforeEach(() => {
    for (const t of [1, 2, 3, 4]) setTab(t, 'on');
  });

  it('a file without a path on the NAS has no button, whatever is set (ش4)', async () => {
    setTitle(NO_PATH, 'on');
    expect(await button(NO_PATH)).toBe(false);
    expect(file(3)).toBe(false);
    setEpisode(E3, 'on');
    expect(await episodeButtons()).toEqual([true, true, false]);
    expect(file(13)).toBe(false);
  });

  it('the button of a title with several versions follows the first one, the one a download gives', async () => {
    expect(await button(TWO)).toBe(false);
    expect(file(4)).toBe(false); // the first version: on another host
    expect(file(5)).toBe(true); // the second one is on the NAS; T110 decides who may ask for it
    db.prepare('UPDATE media_files SET version_index = 1 - version_index WHERE title_id = 4').run();
    expect(await button(TWO)).toBe(true);
  });

  it('an episode with several versions follows its first one too, for the phone and for the owner', async () => {
    const second = db.prepare(
      `INSERT INTO media_files (id, jf_source_id, jf_item_id, title_id, episode_id, version_index, file_name, nas_path, compat, seen_run) VALUES (?, ?, ?, 10, ?, 1, 'second.mkv', ?, 'web', 1)`,
    );
    second.run(21, hex(21, 'f'), E2, 2, null); // E2: the first on the NAS, the second without a path
    second.run(22, hex(22, 'f'), E3, 3, nas('e3-second.mkv')); // E3: the first not on the NAS, the second on it
    expect(await episodeButtons()).toEqual([true, true, false]);
    const t = (await admin('GET', `/api/admin/titles/${SERIES}`)).json() as { episodes: { download: { effective: boolean; blocked: string | null } }[] };
    expect(t.episodes.map((e) => e.download)).toEqual([
      { own: 'inherit', effective: true, blocked: null },
      { own: 'inherit', effective: true, blocked: null },
      { own: 'inherit', effective: false, blocked: 'no_file' },
    ]);
    expect([file(12), file(21), file(13), file(22)]).toEqual([true, false, false, true]);
  });

  it('what the subscriber cannot see, he cannot download: hidden, hidden for a while, a section not active', async () => {
    expect(file(1)).toBe(true);
    db.prepare('INSERT INTO title_overrides (title_jf_id, hidden, download) VALUES (?, 1, ?)').run(FILM, 'on');
    expect((await phone(`/api/titles/${FILM}`)).statusCode).toBe(404);
    expect(file(1)).toBe(false);

    db.prepare('UPDATE title_overrides SET hidden = 0, hidden_until = ? WHERE title_jf_id = ?').run(nowS() + 3600, FILM);
    expect(file(1)).toBe(false);
    clock += 3601 * 1000;
    expect(file(1)).toBe(true);
    expect(await button(FILM)).toBe(true);

    setSection(4, 'on');
    setTitle(PENDING, 'on');
    expect(file(30)).toBe(false);
    db.prepare("UPDATE sections SET status = 'hidden' WHERE id = 1").run();
    expect(file(1)).toBe(false);
    expect(file(2)).toBe(false);

    // a series hidden: none of its episodes
    expect(file(11)).toBe(true);
    db.prepare('INSERT INTO title_overrides (title_jf_id, hidden) VALUES (?, 1)').run(SERIES);
    setEpisode(E1, 'on');
    expect(file(11)).toBe(false);
  });

  it('a file that does not exist is not downloadable', () => {
    expect(file(999)).toBe(false);
  });
});

describe('nothing in what the phone receives tells that the feature exists elsewhere (FR-1501)', () => {
  it('"download" is one true or false: off, no file and no permission look the same', async () => {
    setTab(1, 'on');
    setSection(1, 'off');
    setTitle(OTHER, 'on');
    setTitle(NO_PATH, 'on');
    const off = await phone(`/api/titles/${FILM}`); // its section is off
    const noFile = await phone(`/api/titles/${NO_PATH}`); // on, but nothing to download
    const on = await phone(`/api/titles/${OTHER}`);
    for (const r of [off, noFile]) {
      expect(r.json().download).toBe(false);
      expect(r.body.match(/download/gi)).toEqual(['download']);
      expect(r.body).not.toMatch(/inherit|dl_|nas_path|download_rate|blocked|effective|\.mkv|10\.0\.0\.|\\\\/i);
    }
    expect(on.json().download).toBe(true);
    expect(on.body.match(/download/gi)).toEqual(['download']);
    // the same keys in the three answers
    expect(Object.keys(off.json())).toEqual(Object.keys(on.json()));
    expect(Object.keys(noFile.json())).toEqual(Object.keys(on.json()));
  });

  it('cards never carry it: the home page, a section, the cards by id, the search, the sections', async () => {
    setTab(1, 'on');
    setTab(2, 'on');
    for (const url of ['/api/home', '/api/sections', '/api/sections/1/items', `/api/titles?ids=${FILM},${E1}`, `/api/search?q=${encodeURIComponent('الرسالة')}`]) {
      const r = await phone(url);
      expect(r.statusCode, url).toBe(200);
      expect(r.body, url).not.toMatch(/download/i);
    }
    // each episode: one field, like a title
    const eps = await phone(`/api/seasons/${SEASON}/episodes`);
    expect(eps.body.match(/download/gi)).toHaveLength(3);
    expect(eps.body).not.toMatch(/inherit|dl_|nas_path/);
  });
});

describe('the catalogue version: a button appears or goes within two seconds of a change (contract 1.4)', () => {
  const tag = async (url: string) => String((await phone(url)).headers.etag);
  const again = async (url: string, etag: string) => (await phone(url, { 'if-none-match': etag })).statusCode;

  it('each of the four levels moves the ETag by its value alone; the speed policy does not', async () => {
    const film = `/api/titles/${FILM}`;
    const eps = `/api/seasons/${SEASON}/episodes`;
    let t = await tag(film);
    let e = await tag(eps);
    expect(await again(film, t)).toBe(304);
    const moved = async (what: string) => {
      expect(await again(film, t), what).toBe(200);
      expect(await again(eps, e), what).toBe(200);
      t = await tag(film);
      e = await tag(eps);
      expect(await again(film, t), what).toBe(304);
    };

    // written straight into the tables, so nothing but the value changes (no updated_at, no count)
    setTab(1, 'on');
    await moved('tab');
    setSection(1, 'off');
    await moved('section');
    db.prepare('INSERT INTO title_overrides (title_jf_id, download, updated_at) VALUES (?, ?, 5)').run(FILM, 'inherit');
    db.prepare('INSERT INTO title_overrides (title_jf_id, download, updated_at) VALUES (?, ?, 9)').run(OTHER, 'inherit');
    await moved('two rows that say nothing about downloads yet (count)');
    setTitle(FILM, 'on');
    await moved('title');
    db.prepare("UPDATE title_overrides SET download = CASE title_jf_id WHEN ? THEN 'inherit' ELSE 'on' END").run(FILM); // the same rows, the setting moved to the other title
    await moved('another title, same count and same times');
    db.prepare('INSERT INTO episode_overrides (episode_jf_id, download, updated_at) VALUES (?, ?, 7)').run(E1, 'on');
    await moved('episode');
    db.prepare('UPDATE episode_overrides SET episode_jf_id = ?').run(E2);
    await moved('another episode, same count and same time');
    db.prepare("UPDATE episode_overrides SET download = 'off'").run();
    await moved('episode off');

    // the speed policy (T110) reaches no subscriber: no phone reads anything again for it
    db.raw.exec(`UPDATE tabs SET download_rate_mode = 'fixed', download_rate_value = 2;
      UPDATE sections SET download_rate_mode = 'ratio', download_rate_value = 50;
      UPDATE title_overrides SET download_rate_mode = 'fixed', download_rate_value = 0;
      UPDATE episode_overrides SET download_rate_mode = 'ratio', download_rate_value = 100;`);
    expect(await again(film, t)).toBe(304);
    expect(await again(eps, e)).toBe(304);
  });
});

// ------------------------------------------------------------------------------------------------
describe('the owner: tabs and sections (contract 6.2)', () => {
  interface Both {
    tabs: { id: number; name: string; download: boolean }[];
    sections: { id: number; download: DownloadChoice }[];
  }
  const both = async () => (await admin('GET', '/api/admin/sections')).json() as Both;

  it('every tab says on or off and every section inherit, on or off; all off at first', async () => {
    const b = await both();
    expect(b.tabs.map((t) => t.download)).toEqual([false, false, false, false]);
    expect(b.sections.map((s) => s.download)).toEqual(['inherit', 'inherit', 'inherit', 'inherit', 'inherit']);
  });

  it('a tab on: its sections that follow it get the button; off again: gone', async () => {
    const r = await admin('PUT', '/api/admin/tabs/1', { download: true });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: 1, name: 'أفلام', download: true, visible: true });
    expect((await both()).tabs.map((t) => t.download)).toEqual([true, false, false, false]);
    expect(await button(FILM)).toBe(true);
    expect(await button(AUDIO)).toBe(false);
    expect((await admin('PUT', '/api/admin/tabs/1', { download: false })).json()).toMatchObject({ download: false });
    expect(await button(FILM)).toBe(false);
    // the other fields of a tab still change alone, and leave the switch as it was
    await admin('PUT', '/api/admin/tabs/1', { download: true });
    expect((await admin('PUT', '/api/admin/tabs/1', { visible: false })).json()).toMatchObject({ download: true, visible: false });
  });

  it('a section on under a tab that is off, off under a tab that is on, and back to following it', async () => {
    let r = await admin('PUT', '/api/admin/sections/1', { download: 'on' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ id: 1, download: 'on', status: 'active' });
    expect(await button(FILM)).toBe(true);
    await admin('PUT', '/api/admin/tabs/1', { download: true });
    r = await admin('PUT', '/api/admin/sections/1', { download: 'off' });
    expect(r.json()).toMatchObject({ download: 'off' });
    expect(await button(FILM)).toBe(false);
    r = await admin('PUT', '/api/admin/sections/1', { download: 'inherit' });
    expect(r.json()).toMatchObject({ download: 'inherit' });
    expect(await button(FILM)).toBe(true);
    // with other fields in the same save, and other fields alone leave it as it was
    await admin('PUT', '/api/admin/sections/1', { download: 'off', homeRow: false });
    expect((await admin('PUT', '/api/admin/sections/1', { homeRow: true })).json()).toMatchObject({ download: 'off', homeRow: true });
    // a section that is in no tab
    expect((await admin('PUT', '/api/admin/sections/3', { download: 'on' })).json()).toMatchObject({ download: 'on', tabId: null });
    expect(await button(CLIP)).toBe(true);
  });

  it('the phone reads again after each save, also two in the same second', async () => {
    const url = `/api/titles/${FILM}`;
    let etag = String((await phone(url)).headers.etag);
    pinned = clock;
    for (const [path, body, expected] of [
      ['/api/admin/tabs/1', { download: true }, true],
      ['/api/admin/sections/1', { download: 'off' }, false],
      ['/api/admin/sections/1', { download: 'inherit' }, true],
      ['/api/admin/tabs/1', { download: false }, false],
    ] as const) {
      expect((await admin('PUT', path, body)).statusCode).toBe(200);
      const r = await phone(url, { 'if-none-match': etag });
      expect(r.statusCode, JSON.stringify(body)).toBe(200);
      expect(r.json().download).toBe(expected);
      etag = String(r.headers.etag);
    }
  });

  it('refuses anything else; a new tab starts off and cannot be created on', async () => {
    for (const [path, body] of [
      ['/api/admin/tabs/1', { download: 'on' }],
      ['/api/admin/tabs/1', { download: 1 }],
      ['/api/admin/tabs/1', { download: null }],
      ['/api/admin/sections/1', { download: true }],
      ['/api/admin/sections/1', { download: 'hidden' }],
      ['/api/admin/sections/1', { download: null }],
      ['/api/admin/sections/1', { downloadRate: { mode: 'fixed', value: 1 } }], // T110
    ] as const) {
      const r = await admin('PUT', path, body);
      expect(code(r), JSON.stringify(body)).toBe('VALIDATION');
    }
    expect(code(await admin('POST', '/api/admin/tabs', { name: 'مسرحيات', download: true }))).toBe('VALIDATION');
    const t = await admin('POST', '/api/admin/tabs', { name: 'مسرحيات' });
    expect(t.statusCode).toBe(201);
    expect(t.json()).toMatchObject({ name: 'مسرحيات', download: false });
    expect(db.prepare('SELECT download FROM tabs WHERE id = 1').get()).toEqual({ download: 0 });
    expect(db.prepare('SELECT download FROM sections WHERE id = 1').get()).toEqual({ download: 'inherit' });
  });
});

describe('the owner: one title (contract 6.6)', () => {
  interface T {
    visible: boolean;
    override: { langBadge: string | null; hidden: boolean } | null;
    download: { own: DownloadChoice; inherited: boolean; effective: boolean; blocked: string | null };
    episodes: { id: string; seasonNumber: number | null; number: number | null; name: string; download: { own: DownloadChoice; effective: boolean; blocked: string | null } }[];
  }
  const title = async (jf: string) => (await admin('GET', `/api/admin/titles/${jf}`)).json() as T;
  const put = (jf: string, body: unknown) => admin('PUT', `/api/admin/titles/${jf}/override`, body);
  const row = (jf: string) => db.prepare('SELECT lang_badge, hidden, download FROM title_overrides WHERE title_jf_id = ?').get(jf);

  it('says its own setting, what its section gives, and what the subscriber gets', async () => {
    expect((await title(FILM)).download).toEqual({ own: 'inherit', inherited: false, effective: false, blocked: null });
    expect((await title(FILM)).episodes).toEqual([]);
    setTab(1, 'on');
    expect((await title(FILM)).download).toEqual({ own: 'inherit', inherited: true, effective: true, blocked: null });
    setSection(1, 'off');
    expect((await title(FILM)).download).toEqual({ own: 'inherit', inherited: false, effective: false, blocked: null });
    setSection(1, 'on');
    setTab(1, 'off');
    expect((await title(FILM)).download).toEqual({ own: 'inherit', inherited: true, effective: true, blocked: null });
    setTitle(FILM, 'off');
    expect((await title(FILM)).download).toEqual({ own: 'off', inherited: true, effective: false, blocked: null });
    expect(await button(FILM)).toBe(false);
  });

  it('on, off and back to following its section, in both directions; the row goes when nothing is left in it', async () => {
    let r = await put(FILM, { download: 'on' });
    expect(r.statusCode).toBe(200);
    expect((r.json() as T).download).toEqual({ own: 'on', inherited: false, effective: true, blocked: null });
    expect((r.json() as T).override).toMatchObject({ langBadge: null, hidden: false });
    expect(row(FILM)).toEqual({ lang_badge: null, hidden: 0, download: 'on' });
    expect(await button(FILM)).toBe(true);
    expect(await button(OTHER)).toBe(false);

    setTab(1, 'on');
    r = await put(FILM, { download: 'off' });
    expect((r.json() as T).download).toEqual({ own: 'off', inherited: true, effective: false, blocked: null });
    expect(await button(FILM)).toBe(false);
    expect(await button(OTHER)).toBe(true);

    r = await put(FILM, { download: 'inherit' });
    expect((r.json() as T).download).toEqual({ own: 'inherit', inherited: true, effective: true, blocked: null });
    expect((r.json() as T).override).toBeNull();
    expect(row(FILM)).toBeUndefined();
    expect(await button(FILM)).toBe(true);
  });

  it('lives beside the other corrections: each is saved alone and keeps the others', async () => {
    await put(FILM, { download: 'on', langBadge: 'dubbed' });
    expect(row(FILM)).toEqual({ lang_badge: 'dubbed', hidden: 0, download: 'on' });
    await put(FILM, { langBadge: null }); // the download setting keeps the row
    expect(row(FILM)).toEqual({ lang_badge: null, hidden: 0, download: 'on' });
    await put(FILM, { langBadge: 'subbed' });
    await put(FILM, { download: 'inherit' }); // the badge keeps the row
    expect(row(FILM)).toEqual({ lang_badge: 'subbed', hidden: 0, download: 'inherit' });
    await put(FILM, { download: 'off' });
    await put(FILM, { hidden: true });
    expect(row(FILM)).toEqual({ lang_badge: 'subbed', hidden: 1, download: 'off' });
    // removing the correction removes the download setting with it
    expect((await admin('DELETE', `/api/admin/titles/${FILM}/override`)).statusCode).toBe(204);
    expect((await title(FILM)).download.own).toBe('inherit');
  });

  it('a speed policy of its own (T110) keeps the row, and a save here leaves it as it is', async () => {
    db.prepare("INSERT INTO title_overrides (title_jf_id, download, download_rate_mode, download_rate_value) VALUES (?, 'on', 'ratio', 50)").run(FILM);
    await put(FILM, { download: 'inherit' });
    expect(db.prepare('SELECT download, download_rate_mode, download_rate_value FROM title_overrides WHERE title_jf_id = ?').get(FILM)).toEqual({
      download: 'inherit', download_rate_mode: 'ratio', download_rate_value: 50,
    });
    db.prepare("UPDATE title_overrides SET download_rate_mode = 'inherit', download_rate_value = NULL").run();
    await put(FILM, { download: 'on' });
    await put(FILM, { download: 'inherit' });
    expect(row(FILM)).toBeUndefined();
  });

  it('says what keeps a title that is on from having a button: hidden, or no file on the NAS', async () => {
    setTab(1, 'on');
    expect((await title(NO_PATH)).download).toEqual({ own: 'inherit', inherited: true, effective: false, blocked: 'no_file' });
    expect((await title(TWO)).download).toMatchObject({ effective: false, blocked: 'no_file' }); // its first version is not on the NAS
    const r = await put(FILM, { download: 'on', hidden: true });
    expect((r.json() as T).visible).toBe(false);
    expect((r.json() as T).download).toEqual({ own: 'on', inherited: true, effective: false, blocked: 'hidden' });
    setSection(4, 'on');
    expect((await title(PENDING)).download).toEqual({ own: 'inherit', inherited: true, effective: false, blocked: 'hidden' });
    // a title without any file
    db.prepare('DELETE FROM media_files WHERE id = 2').run();
    expect((await title(OTHER)).download).toMatchObject({ effective: false, blocked: 'no_file' });
    expect(await button(OTHER)).toBe(false);
  });

  it('a series: its setting is the setting of all its episodes, listed in order with what each gets', async () => {
    let t = await title(SERIES);
    expect(t.download).toEqual({ own: 'inherit', inherited: false, effective: false, blocked: null });
    expect(t.episodes).toEqual([
      { id: E1, seasonNumber: 1, number: 1, name: 'الحلقة 1', download: { own: 'inherit', effective: false, blocked: null } },
      { id: E2, seasonNumber: 1, number: 2, name: 'الحلقة 2', download: { own: 'inherit', effective: false, blocked: null } },
      { id: E3, seasonNumber: 1, number: 3, name: 'الحلقة 3', download: { own: 'inherit', effective: false, blocked: 'no_file' } },
    ]);
    t = (await put(SERIES, { download: 'on' })).json() as T;
    expect(t.download).toEqual({ own: 'on', inherited: false, effective: true, blocked: null });
    expect(t.episodes.map((e) => e.download.effective)).toEqual([true, true, false]);
    expect(await episodeButtons()).toEqual([true, true, false]);
    expect(await button(SERIES)).toBe(false);
    // the order is the order of the episodes, not of their ids
    db.prepare('UPDATE episodes SET sort_key = 5 WHERE id = 2').run();
    expect((await title(SERIES)).episodes.map((e) => e.id)).toEqual([E2, E1, E3]);
    // hidden: nothing under it
    t = (await put(SERIES, { hidden: true })).json() as T;
    expect(t.download).toEqual({ own: 'on', inherited: false, effective: false, blocked: 'hidden' });
    expect(t.episodes.map((e) => e.download)).toEqual([
      { own: 'inherit', effective: false, blocked: 'hidden' },
      { own: 'inherit', effective: false, blocked: 'hidden' },
      { own: 'inherit', effective: false, blocked: 'hidden' },
    ]);
  });

  it('refuses anything but inherit, on or off', async () => {
    for (const body of [{ download: true }, { download: 'hidden' }, { download: null }, { download: '' }, { downloadRate: { mode: 'fixed', value: 1 } }]) expect(code(await put(FILM, body)), JSON.stringify(body)).toBe('VALIDATION');
    expect(row(FILM)).toBeUndefined();
  });

  it('the phone reads again after each save, also two in the same second', async () => {
    const url = `/api/titles/${FILM}`;
    let etag = String((await phone(url)).headers.etag);
    pinned = clock;
    for (const [d, expected] of [['on', true], ['off', false], ['on', true], ['inherit', false]] as const) {
      await put(FILM, { download: d });
      const r = await phone(url, { 'if-none-match': etag });
      expect(r.statusCode, d).toBe(200);
      expect(r.json().download).toBe(expected);
      etag = String(r.headers.etag);
    }
  });
});

describe('the owner: one episode against its series (PUT /api/admin/episodes/{id}/download)', () => {
  const put = (jf: string, body: unknown) => admin('PUT', `/api/admin/episodes/${jf}/download`, body);
  const rows = () => db.prepare('SELECT episode_jf_id, download FROM episode_overrides ORDER BY episode_jf_id').all();

  it('one episode on under a series that is off (case 5), answered with the state of that episode', async () => {
    setTab(2, 'on');
    setTitle(SERIES, 'off');
    const r = await put(E2, { download: 'on' });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ id: E2, seasonNumber: 1, number: 2, name: 'الحلقة 2', download: { own: 'on', effective: true, blocked: null } });
    expect(rows()).toEqual([{ episode_jf_id: E2, download: 'on' }]);
    expect(await episodeButtons()).toEqual([false, true, false]);
    expect(((await admin('GET', `/api/admin/titles/${SERIES}`)).json() as { episodes: { download: { own: string } }[] }).episodes.map((e) => e.download.own)).toEqual(['inherit', 'on', 'inherit']);
  });

  it('one episode off under a series that is on (case 6), then back to following it: its row goes', async () => {
    setSection(2, 'on');
    let r = await put(E1, { download: 'off' });
    expect(r.json()).toMatchObject({ id: E1, download: { own: 'off', effective: false, blocked: null } });
    expect(await episodeButtons()).toEqual([false, true, false]);
    r = await put(E1, { download: 'on' }); // from off to on: the same row
    expect(r.json()).toMatchObject({ download: { own: 'on', effective: true } });
    expect(rows()).toEqual([{ episode_jf_id: E1, download: 'on' }]);
    r = await put(E1, { download: 'inherit' });
    expect(r.json()).toMatchObject({ id: E1, download: { own: 'inherit', effective: true, blocked: null } });
    expect(rows()).toEqual([]);
    expect(await episodeButtons()).toEqual([true, true, false]);
    // following already: nothing to remove, the same answer
    expect((await put(E1, { download: 'inherit' })).statusCode).toBe(200);
  });

  it('on, but no file on the NAS or the series hidden: said, and no button', async () => {
    setSection(2, 'on');
    expect((await put(E3, { download: 'on' })).json()).toMatchObject({ download: { own: 'on', effective: false, blocked: 'no_file' } });
    db.prepare('INSERT INTO title_overrides (title_jf_id, hidden) VALUES (?, 1)').run(SERIES);
    expect((await put(E1, { download: 'on' })).json()).toMatchObject({ download: { own: 'on', effective: false, blocked: 'hidden' } });
  });

  it('a speed policy of its own (T110) keeps the row when the permission goes back to following', async () => {
    db.prepare("INSERT INTO episode_overrides (episode_jf_id, download, download_rate_mode, download_rate_value) VALUES (?, 'on', 'fixed', 2)").run(E1);
    expect((await put(E1, { download: 'inherit' })).json()).toMatchObject({ download: { own: 'inherit' } });
    expect(db.prepare('SELECT download, download_rate_mode, download_rate_value FROM episode_overrides').all()).toEqual([{ download: 'inherit', download_rate_mode: 'fixed', download_rate_value: 2 }]);
    await put(E1, { download: 'off' });
    expect(db.prepare('SELECT download, download_rate_mode, download_rate_value FROM episode_overrides').all()).toEqual([{ download: 'off', download_rate_mode: 'fixed', download_rate_value: 2 }]);
  });

  it('the phone reads again after each save, also two in the same second', async () => {
    setSection(2, 'on');
    const url = `/api/seasons/${SEASON}/episodes`;
    let etag = String((await phone(url)).headers.etag);
    pinned = clock;
    for (const [d, expected] of [['off', false], ['on', true], ['off', false], ['inherit', true]] as const) {
      await put(E1, { download: d });
      const r = await phone(url, { 'if-none-match': etag });
      expect(r.statusCode, d).toBe(200);
      expect((r.json() as { items: { download: boolean }[] }).items[0]?.download).toBe(expected);
      etag = String(r.headers.etag);
    }
  });

  it('404 for what is not an episode, 422 for anything but inherit, on or off', async () => {
    for (const id of [FILM, SERIES, SEASON, hex(99, 'e'), '12', 'x'.repeat(32), '%20']) expect((await put(id, { download: 'on' })).statusCode, id).toBe(404);
    for (const body of [{}, { download: true }, { download: 'hidden' }, { download: null }, { download: 'on', extra: 1 }, { downloadRate: { mode: 'fixed', value: 1 } }])
      expect(code(await put(E1, body)), JSON.stringify(body)).toBe('VALIDATION');
    expect(rows()).toEqual([]);
  });

  it('from the server only, with a session and the admin header', async () => {
    const url = `/api/admin/episodes/${E1}/download`;
    const payload = { download: 'on' };
    expect((await app.inject({ method: 'PUT', url, remoteAddress: '10.9.1.3', headers: { cookie, 'x-sa7-admin': '1' }, payload })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url, remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload })).statusCode).toBe(401);
    expect((await app.inject({ method: 'PUT', url, remoteAddress: '127.0.0.1', headers: { cookie }, payload })).statusCode).toBe(403);
    expect(rows()).toEqual([]);
  });
});
