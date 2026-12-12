// T136 — decision ق-13 (FR-1618): the names a work is searched by beside its shown name.
// data-model.md "019_search_names": ق-13.3 (its own folder), ق-13.4 (a file name cleaned),
// ق-13.5 (three file names), ق-13.6 (the owner's other names, at once), ق-13.7 (the ranking kept),
// ق-13.8 (what the panel shows).
import type { LightMyRequestResponse } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { buildApp } from '../../src/app.js';
import {
  ALIASES_MAX, ALIAS_MAX_CHARS, FOLDER_MAX_TITLES, cleanFileName, composeSearchText, ownFolderName, parentFolder, parseAliases, refreshSearchText, searchNamesOf,
} from '../../src/catalog/searchNames.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { matchQuery, searchText } from '../../src/db/normalize.js';
import { RATE_DEFAULTS } from '../../src/playback/rate.js';
import { DEFAULT_BLOCKED_AGENTS, type StreamPolicy } from '../../src/stream/authorize.js';

const NAS = '\\\\192.168.50.233\\sa7-05\\SA7\\sa7\\المسرحيات';

describe('a file name as a name (ق-13.4)', () => {
  it.each([
    ['Madraset.El.Moshaghbeen.1973.1080p.WEB-DL.x264-[EgyBest].mp4', 'Madraset El Moshaghbeen 1973'],
    ['مسرحية_العيال_كبرت_HD.avi', 'مسرحية العيال كبرت'],
    ['هارون الرشيد (2018) WEBRip 720p DDP5.1 HEVC.mkv', 'هارون الرشيد (2018)'],
    ['Shahed.Mashafsh.Haga.2160p.BluRay.H.265.AAC2.0.10bit.mkv', 'Shahed Mashafsh Haga'],
    ['مدرسة المشاغبين الجزء 1.mp4', 'مدرسة المشاغبين الجزء 1'],
    ['الواد سيد الشغال 5.1 - 2 .mkv', 'الواد سيد الشغال 2'],
    ['www.cima4u.com_فيلم_الكيف_00967777123456.mp4', 'فيلم الكيف'],
    ['@egyfilm ريا وسكينة {www.x.net}.mp4', 'ريا وسكينة'],
    ['El.Kayf.1985.PROPER.REPACK.DVDRip.XviD.AC3.YTS.avi', 'El Kayf 1985'],
    ['فيلم مدبلج HDTV.mp4', 'فيلم مدبلج'],
    ['الكيف mp4 avi mkv.rmvb', 'الكيف'],
    ['العار h264 AAC.mp4', 'العار'],
    ['Film (1080p) (2012).mp4', 'Film (2012)'],
    ['فيلم 1985.1.mp4', 'فيلم 1985 1'],
    ['1080p.WEB-DL.mkv', ''],
    ['2019.mp4', ''],
    ['\\\\nas\\sa7-02\\folder\\\u0637\u00B4\u0638\u0679\u0638\u201E\u0637\u00A9.mp4', 'شيلة'],
    [null, ''],
  ])('%s -> %s', (file, name) => {
    expect(cleanFileName(file)).toBe(name);
  });

  it('goes through the search\'s own normalisation: hamza, taa marbuta, alef maqsura and Eastern digits are one with what a phone types', () => {
    const text = searchText(cleanFileName('إسماعيلية_رايح_جاي_١٩٩٧_720p.mp4'));
    for (const typed of ['اسماعيليه رايح', 'إسماعيلية', 'أسماعيليه جاي 1997']) {
      const q = matchQuery(typed) as string;
      const db = openDatabase(':memory:');
      db.raw.exec('CREATE VIRTUAL TABLE f USING fts5 (t, tokenize = \'unicode61 remove_diacritics 2\', prefix = \'2 3\')');
      db.prepare('INSERT INTO f (t) VALUES (?)').run(text);
      expect(db.prepare('SELECT count(*) AS n FROM f WHERE f MATCH ?').get(q), typed).toEqual({ n: 1 });
      db.close();
    }
  });
});

describe('the work\'s own folder (ق-13.3)', () => {
  it.each([
    ['its folder', `${NAS}\\مدرسة المشاغبين`, ['المسرحيات'], 2, 'مدرسة المشاغبين'],
    ['the one above a part', `${NAS}\\مدرسة المشاغبين\\الجزء الثاني`, ['المسرحيات'], 1, 'مدرسة المشاغبين'],
    ['the one above a disc', `${NAS}\\العيال كبرت\\CD1`, ['المسرحيات'], 1, 'العيال كبرت'],
    ['the one above a season', '//nas/x/مسرح مصر/Season 2', ['مسرح'], 1, 'مسرح مصر'],
    ['the one above a bare number', `${NAS}\\شاهد ماشفش حاجة\\2`, ['المسرحيات'], 1, 'شاهد ماشفش حاجة'],
    ['at the most of works', `${NAS}\\عادل امام`, ['المسرحيات'], FOLDER_MAX_TITLES, 'عادل امام'],
    ['a category: more works than that', `${NAS}\\عادل امام`, ['المسرحيات'], FOLDER_MAX_TITLES + 1, null],
    ['a year', `${NAS}\\2023`, ['المسرحيات'], 1, null],
    ['a few years', `${NAS}\\2021-2022`, ['المسرحيات'], 1, null],
    ['the section\'s name', NAS, ['المسرحيات'], 3, null],
    ['the section\'s name, another spelling', '\\\\nas\\sa7-05\\مسرحيات', ['المسرحيات'], 3, null],
    ['a word of the section\'s name', '\\\\nas\\sa7-02\\الافلام', ['الأفلام العربية'], 5, null],
    ['the shown name of the section', '\\\\nas\\sa7-02\\كوميدي', ['Comedy', 'أفلام كوميدي'], 2, null],
    ['an id tag taken off', `${NAS}\\ريا وسكينة [tmdbid-12345]`, ['المسرحيات'], 1, 'ريا وسكينة'],
    ['underscores as spaces', `${NAS}\\سك_على_بناتك`, ['المسرحيات'], 1, 'سك على بناتك'],
    ['no folder', null, ['المسرحيات'], 0, null],
    ['a drive root', 'D:', ['x'], 1, null],
  ])('%s', (_what, folder, sections, there, name) => {
    expect(ownFolderName(folder, sections, there)).toBe(name);
  });

  it('the folder of a path, as the migration fills it', () => {
    expect(parentFolder(`${NAS}\\مدرسة المشاغبين\\الجزء 1.mp4`)).toBe(`${NAS}\\مدرسة المشاغبين`);
    expect(parentFolder('//nas/sa7-07/clips/b.avi')).toBe('//nas/sa7-07/clips');
    expect(parentFolder('x.mp4')).toBeNull();
    expect(parentFolder('/x.mp4')).toBeNull();
    expect(parentFolder(null)).toBeNull();
  });
});

describe('the owner\'s other names (ق-13.6)', () => {
  it('trimmed, single spaces, empty and repeated ones (after the search\'s normalisation) left out', () => {
    expect(parseAliases(['  هارون   الرشيد ', 'هارون الرشید', 'هَارون الرشيد', '', '   ', 'Haroun Al Rashid'])).toEqual({ ok: true, names: ['هارون الرشيد', 'Haroun Al Rashid'] });
    expect(parseAliases([])).toEqual({ ok: true, names: [] });
    expect(parseAliases(null)).toEqual({ ok: true, names: [] });
  });

  it.each([
    ['not a list', 'هارون'],
    ['not names', [1, 2]],
    ['one letter', ['ه']],
    ['too long', ['ع'.repeat(ALIAS_MAX_CHARS + 1)]],
    ['no letters or digits', ['!!!']],
    ['too many', Array.from({ length: ALIASES_MAX + 1 }, (_, i) => `اسم ${i}`)],
  ])('refused: %s', (_what, v) => {
    expect(parseAliases(v).ok).toBe(false);
  });

  it('at the most: ten of eighty letters fit in the column', () => {
    const names = Array.from({ length: ALIASES_MAX }, (_, i) => `${'ع'.repeat(ALIAS_MAX_CHARS - 3)} ${i}`.slice(0, ALIAS_MAX_CHARS));
    const r = parseAliases(names);
    expect(r).toEqual({ ok: true, names });
    expect(names.join('\n').length).toBeLessThanOrEqual(1000);
  });
});

describe('the search text from the database', () => {
  let db: Db;
  const title = (id: number, kind: string, name: string, folder: string | null, extra = '') =>
    db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, file_folder${extra ? ', original_title, year' : ''})
                VALUES (?, ?, 1, ?, ?, ?, 1, ?, 1, ?${extra ? ', ?, 1973' : ''})`).run(id, String(id).padStart(32, '0'), kind, name, name, searchText(name), folder, ...(extra ? [extra] : []));
  const file = (titleId: number, v: number, name: string) =>
    db.prepare(`INSERT INTO media_files (jf_source_id, jf_item_id, title_id, version_index, file_name, seen_run) VALUES (?, 'i', ?, ?, ?, 1)`).run(`${titleId}-${v}-${name}`, titleId, v, name);
  const found = (typed: string): number[] =>
    (db.prepare('SELECT rowid FROM titles_fts WHERE titles_fts MATCH ? ORDER BY rowid').all(matchQuery(typed) as string) as { rowid: number }[]).map((r) => r.rowid);

  beforeEach(() => {
    db = openDatabase(':memory:');
    migrate(db);
    db.raw.exec(`INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES (1, '${'a'.repeat(32)}', 'المسرحيات', 'movies', 'active')`);
    // a play in its own folder, matched to a wrong name on the internet, in two parts
    title(1, 'movie', 'School of Troublemakers', `${NAS}\\مدرسة المشاغبين`, 'Madrasat al-Mushaghibin');
    file(1, 0, 'Madraset.El.Moshaghbeen.P1.720p.mp4');
    file(1, 1, 'Madraset.El.Moshaghbeen.P2.720p.mp4');
    file(1, 2, 'Madraset.El.Moshaghbeen.P2.1080p.mkv');
    file(1, 3, 'مدرسة المشاغبين نسخة اخرى.avi');
    file(1, 4, 'A.Fourth.Name.mp4');
    // seven loose plays in a category folder
    for (let i = 2; i <= 8; i++) {
      title(i, 'movie', `مسرحية ${i}`, `${NAS}\\مسرحيات قديمة`);
      file(i, 0, `play${i}.mp4`);
    }
    // a series and an audio work: their names as before; a clip like a film
    title(20, 'series', 'هارون الرشيد', null);
    title(21, 'audio', 'شيلة الفرح', null);
    title(22, 'video', 'Clip 22', `${NAS}\\مقطع المسرح`);
    file(22, 0, 'ضحك.mp4');
  });
  afterEach(() => db.close());

  it('a film: its name and original title, its own folder, three of its file names', () => {
    expect(searchNamesOf(db, 1)).toMatchObject({ folder: 'مدرسة المشاغبين', files: ['Madraset El Moshaghbeen P1', 'Madraset El Moshaghbeen P2', 'مدرسة المشاغبين نسخة اخرى'], aliases: [] });
    expect(composeSearchText(db, 1)).toBe(searchText('School of Troublemakers', 'Madrasat al-Mushaghibin', 1973, null, null, 'مدرسة المشاغبين', 'Madraset El Moshaghbeen P1', 'Madraset El Moshaghbeen P2', 'مدرسة المشاغبين نسخة اخرى'));
    expect(refreshSearchText(db, 1)).toMatchObject({ changed: true });
    expect(refreshSearchText(db, 1)).toMatchObject({ changed: false });
    for (const typed of ['مدرسة المشاغبين', 'مدرسه المشاغبين', 'المشاغبين', 'Moshaghbeen', 'school trouble', 'Madrasat']) expect(found(typed), typed).toEqual([1]);
    expect(found('720p')).toEqual([]);
  });

  it('a category folder is not a name of its plays; their files still are', () => {
    for (let i = 2; i <= 8; i++) refreshSearchText(db, i);
    expect(searchNamesOf(db, 2)).toMatchObject({ folder: null, files: ['play2'] });
    expect(found('مسرحيات قديمة')).toEqual([]);
    expect(found('play5')).toEqual([5]);
    // one play leaves the folder: six are left, and the folder is theirs
    db.raw.exec('DELETE FROM titles WHERE id = 8');
    for (let i = 2; i <= 7; i++) refreshSearchText(db, i);
    expect(found('قديمه')).toEqual([2, 3, 4, 5, 6, 7]);
  });

  it('a clip: its folder and its file like a film', () => {
    expect(searchNamesOf(db, 22)).toMatchObject({ folder: 'مقطع المسرح', files: ['ضحك'] });
  });

  it('the section\'s shown name counts as its name', () => {
    db.raw.exec(`UPDATE titles SET file_folder = '${NAS}\\مسرح مصري' WHERE id = 22`);
    expect(searchNamesOf(db, 22)?.folder).toBe('مسرح مصري');
    db.raw.exec("UPDATE sections SET display_name = 'مسرح مصري قديم' WHERE id = 1");
    expect(searchNamesOf(db, 22)?.folder).toBeNull();
  });

  it('a series: the names of its groups of episodes that say something; not a season, a part, a number, its own name or a generic one (ق-13.10)', () => {
    db.raw.exec(`UPDATE titles SET name = 'مسلاسلات سورية تاريخية', search_text = '${searchText('مسلاسلات سورية تاريخية')}' WHERE id = 20`);
    const season = db.prepare("INSERT INTO seasons (jf_id, title_id, number, name, seen_run) VALUES (?, 20, ?, ?, 1)");
    [['هارون الرشيد', 1], ['الموسم 2', 2], ['الجزء الأول', 3], ['Season 4', 4], ['5', 5], ['حلقات خاصة', 0], ['مسلاسلات سورية تاريخية', 6], ['هارون  الرشيد', 7], ['الزير سالم', 8], ['CD1', 9], ['ج', 10]].forEach(([n, k], i) =>
      season.run(String(900 + i).padStart(32, '0'), k as number, n as string));
    expect(searchNamesOf(db, 20)?.groups).toEqual(['هارون الرشيد', 'الزير سالم']);
    refreshSearchText(db, 20);
    expect(found('هارون الرشيد')).toEqual([20]);
    expect(found('الزير سالم')).toEqual([20]);
    expect(found('الموسم')).toEqual([]);
    expect(found('خاصه')).toEqual([]);
    // a film has no groups
    expect(searchNamesOf(db, 1)?.groups).toEqual([]);
    // thirty at most
    for (let i = 0; i < 40; i++) season.run(String(1000 + i).padStart(32, '0'), 20 + i, `مسلسل رقم ${i} طويل`);
    expect(searchNamesOf(db, 20)?.groups).toHaveLength(30);
  });

  it('the owner\'s other names count for any kind; a series and an audio work keep their own text otherwise', () => {
    expect(composeSearchText(db, 20)).toBe(searchText('هارون الرشيد'));
    expect(composeSearchText(db, 21)).toBe(searchText('شيلة الفرح'));
    db.raw.exec(`INSERT INTO title_overrides (title_jf_id, search_aliases) VALUES ('${'20'.padStart(32, '0')}', 'Haroun Al Rashid\nالخليفة')`);
    expect(refreshSearchText(db, 20)).toMatchObject({ changed: true });
    expect(found('Haroun')).toEqual([20]);
    expect(found('الخليفه')).toEqual([20]);
    expect(composeSearchText(db, 999)).toBeNull();
    expect(refreshSearchText(db, 999)).toBeNull();
  });
});

describe('the panel and the phones (contract 6.6, /api/search)', () => {
  const PW = 'a-long-password-2026';
  const FILM = 'f'.repeat(32);
  const OTHER = 'e'.repeat(32);
  const SERIES = 'c'.repeat(32);
  let db: Db;
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  const clock = Date.UTC(2026, 11, 12, 9, 0, 0);
  const policy: StreamPolicy = { rate: { ...RATE_DEFAULTS }, blockedAgents: [...DEFAULT_BLOCKED_AGENTS], maintenance: false, remuxMax: 10 };
  const admin = (method: 'GET' | 'PUT' | 'DELETE', url: string, body?: unknown) =>
    app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, ...(method === 'GET' ? {} : { 'x-sa7-admin': '1' }) }, ...(body !== undefined ? { payload: body as object } : {}) });
  const phone = async (q: string): Promise<string[]> =>
    ((await app.inject({ method: 'GET', url: `/api/search?q=${encodeURIComponent(q)}`, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.1.3' } })).json().items as { id: string }[]).map((i) => i.id);
  const code = (r: LightMyRequestResponse) => (r.json() as { error?: { code: string } }).error?.code;

  beforeEach(async () => {
    db = openDatabase(':memory:');
    migrate(db);
    db.raw.exec(`
      INSERT INTO sections (id, jf_id, jf_name, kind, status) VALUES (1, '${'a'.repeat(32)}', 'المسرحيات', 'movies', 'active'), (2, '${'b'.repeat(32)}', 'مسلسلات', 'series', 'active');
      INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run, file_folder) VALUES
        (1, '${FILM}', 1, 'movie', 'School of Troublemakers', 'x', 1, '${searchText('School of Troublemakers')}', 1, '${NAS}\\مدرسة المشاغبين'),
        (2, '${OTHER}', 1, 'movie', 'مدرسة المشاغبين', 'x', 2, '${searchText('مدرسة المشاغبين')}', 1, '${NAS}\\مدرسة المشاغبين نسخة'),
        (3, '${SERIES}', 2, 'series', 'هارون الرشيد', 'x', 1, '${searchText('هارون الرشيد')}', 1, NULL);
      INSERT INTO media_files (jf_source_id, jf_item_id, title_id, version_index, file_name, seen_run) VALUES
        ('${'a1'.repeat(16)}', '${FILM}', 1, 0, 'Madraset.El.Moshaghbeen.720p.mp4', 1),
        ('${'a2'.repeat(16)}', '${OTHER}', 2, 0, 'x.mp4', 1);
    `);
    setPassword(db, 'fares', PW, clock);
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, sessionSecret: 's'.repeat(64), admin: { now: () => clock }, stream: { now: () => clock, policy: () => policy } });
    const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
    cookie = String(r.headers['set-cookie']).split(';')[0] as string;
  });
  afterEach(async () => {
    await app.close();
    db.close();
  });

  it('the panel shows what a work is searched by; a series has no folder or files of its own here (ق-13.8)', async () => {
    expect((await admin('GET', `/api/admin/titles/${FILM}`)).json()).toMatchObject({ searchAliases: [], searchNames: { folder: 'مدرسة المشاغبين', files: ['Madraset El Moshaghbeen'] } });
    expect((await admin('GET', `/api/admin/titles/${SERIES}`)).json()).toMatchObject({ searchAliases: [], searchNames: { folder: null, files: [], groups: [] } });
  });

  it('the other names count at once, for the phones and for the panel\'s own search; the shown name comes first (ق-13.6, ق-13.7)', async () => {
    expect(await phone('هارون')).toEqual([SERIES]);
    expect(await phone('Haroun Rashid')).toEqual([]);
    await admin('PUT', `/api/admin/titles/${SERIES}/override`, { searchAliases: ['first try'] });
    const t = (await admin('PUT', `/api/admin/titles/${SERIES}/override`, { searchAliases: [' Haroun  Al Rashid ', 'الرشيد', 'Haroun al rashid'] })).json();
    expect(await phone('first try')).toEqual([]);
    expect(t).toMatchObject({ searchAliases: ['Haroun Al Rashid', 'الرشيد'], override: { langBadge: null, hidden: false } });
    expect(await phone('Haroun Rashid')).toEqual([SERIES]);
    expect((await admin('GET', '/api/admin/titles?q=haroun')).json().items.map((i: { id: string }) => i.id)).toEqual([SERIES]);
    // its row is kept for the names alone; another change keeps them
    expect(db.prepare('SELECT search_aliases FROM title_overrides').all()).toEqual([{ search_aliases: 'Haroun Al Rashid\nالرشيد' }]);
    await admin('PUT', `/api/admin/titles/${SERIES}/override`, { langBadge: 'dubbed' });
    await admin('PUT', `/api/admin/titles/${SERIES}/override`, { langBadge: null });
    expect((await admin('GET', `/api/admin/titles/${SERIES}`)).json().searchAliases).toEqual(['Haroun Al Rashid', 'الرشيد']);
    // the name as shown first: the film called so, then the one found by its folder
    expect(await phone('مدرسة المشاغبين')).toEqual([OTHER]);
    refreshSearchText(db, 1);
    expect(await phone('مدرسة المشاغبين')).toEqual([OTHER, FILM]);
    // empty: gone, and the row with them
    expect((await admin('PUT', `/api/admin/titles/${SERIES}/override`, { searchAliases: [] })).json().searchAliases).toEqual([]);
    expect(await phone('Haroun')).toEqual([]);
    expect(db.prepare('SELECT count(*) AS n FROM title_overrides').get()).toEqual({ n: 0 });
  });

  it('"remove every correction" takes the other names too, and the search forgets them', async () => {
    await admin('PUT', `/api/admin/titles/${FILM}/override`, { searchAliases: ['المشاغبين القديمة'], hidden: false });
    expect(await phone('القديمه')).toEqual([FILM]);
    expect((await admin('DELETE', `/api/admin/titles/${FILM}/override`)).statusCode).toBe(204);
    expect(await phone('القديمه')).toEqual([]);
  });

  it('refused with the reason, and nothing saved', async () => {
    for (const bad of ['اسم', [1], ['ه'], Array.from({ length: 11 }, (_, i) => `اسم ${i}`)]) {
      const r = await admin('PUT', `/api/admin/titles/${FILM}/override`, { searchAliases: bad, langBadge: 'dubbed' });
      expect(r.statusCode).toBe(422);
      expect(code(r)).toBe('VALIDATION');
      expect(Object.keys(r.json().error.details)).toEqual(['searchAliases']);
    }
    expect(db.prepare('SELECT count(*) AS n FROM title_overrides').get()).toEqual({ n: 0 });
  });
});
