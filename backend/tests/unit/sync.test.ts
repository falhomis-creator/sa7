import { beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { matchQuery } from '../../src/db/normalize.js';
import { JellyfinError, type ItemsQuery } from '../../src/jellyfin/client.js';
import { CatalogSync, type CatalogSource } from '../../src/jellyfin/sync.js';
import type { BaseItemDto, ItemsResult } from '../../src/jellyfin/types.js';

const hex = (n: number, prefix = 'a'): string => (prefix + n.toString(16)).padStart(32, '0');
const LIB_AR = hex(1, 'f1');
const LIB_TV = hex(2, 'f2');

type Item = BaseItemDto & { _lib: string; _saved: number };

/** In-memory Jellyfin with the calls the sync uses. */
class FakeJellyfin implements CatalogSource {
  views_: BaseItemDto[] = [
    { Id: LIB_AR, Name: 'الأفلام العربية', CollectionType: 'movies' },
    { Id: LIB_TV, Name: 'مسلسلات', CollectionType: 'tvshows' },
  ];
  items_: Item[] = [];
  seasons_ = new Map<string, BaseItemDto[]>();
  episodes_ = new Map<string, Item[]>();
  down = false;
  /** Twin library id -> the library whose items it shares. */
  twins = new Map<string, string>();
  /** Fail after this many calls (simulates Jellyfin stopping mid-run). */
  failAfter = Infinity;
  calls: string[] = [];
  clock = 1_000;

  private hit(what: string): void {
    this.calls.push(what);
    if (this.down || this.calls.length > this.failAfter) throw new JellyfinError('unreachable', 'cannot reach Jellyfin: ECONNREFUSED');
  }
  movie(n: number, extra: Partial<Item> = {}): Item {
    const it: Item = {
      Id: hex(n), Type: 'Movie', Name: `فيلم ${n}`, DateCreated: '2026-11-01T00:00:00Z', Etag: 'e1', _lib: LIB_AR, _saved: this.clock,
      Genres: ['Comedy'],
      MediaSources: [{ Id: hex(n), Path: `\\\\192.168.50.233\\sa7-02\\الافلام\\فيلم ${n}.mkv`, Container: 'mkv', Bitrate: 900_000,
        MediaStreams: [{ Type: 'Video', Codec: 'h264', Width: 1280, BitDepth: 8 }, { Type: 'Audio', Codec: 'ac3', Index: 1, Language: 'ara' }] }],
      ...extra,
    };
    this.items_.push(it);
    return it;
  }
  series(n: number, seasons: number[][]): Item {
    const sid = hex(n, 'b');
    const it: Item = { Id: sid, Type: 'Series', Name: `مسلسل ${n}`, Path: `\\\\nas\\s\\مسلسل ${n}`, DateCreated: '2026-10-01T00:00:00Z', _lib: LIB_TV, _saved: this.clock };
    this.items_.push(it);
    const ss: BaseItemDto[] = [];
    const eps: Item[] = [];
    seasons.forEach((epNums, si) => {
      const seasonId = hex(n * 100 + si, 'c');
      ss.push({ Id: seasonId, Type: 'Season', Name: `الموسم ${si + 1}`, IndexNumber: si + 1 });
      for (const e of epNums) {
        eps.push({
          Id: hex(n * 10000 + si * 100 + e, 'd'), Type: 'Episode', Name: `الحلقة ${e}`, SeriesId: sid, SeasonId: seasonId,
          ParentIndexNumber: si + 1, IndexNumber: e, _lib: LIB_TV, _saved: this.clock,
          MediaSources: [{ Id: hex(n * 10000 + si * 100 + e, 'd'), Path: `\\\\nas\\s\\مسلسل ${n}\\S${si + 1}\\${e}.mp4`, Container: 'mp4',
            MediaStreams: [{ Type: 'Video', Codec: 'h264', Width: 720 }, { Type: 'Audio', Codec: 'aac', Index: 1 }] }],
        });
      }
    });
    this.seasons_.set(sid, ss);
    this.episodes_.set(sid, eps);
    return it;
  }
  private match(q: ItemsQuery): Item[] {
    const since = q.minDateLastSaved ? new Date(q.minDateLastSaved).getTime() / 1000 : -Infinity;
    const types = new Set(q.includeItemTypes ?? []);
    const all = [...this.items_, ...[...this.episodes_.values()].flat()];
    // a twin library holds the very items of the library whose folders it is on (an item's id comes from its path)
    const lib = q.parentId ? (this.twins.get(q.parentId) ?? q.parentId) : undefined;
    return all.filter((i) => (!lib || i._lib === lib) && (!types.size || types.has(i.Type as string)) && i._saved >= since && (!q.ids || q.ids.includes(i.Id as string)));
  }
  async views(): Promise<BaseItemDto[]> {
    this.hit('views');
    return this.views_;
  }
  async items(q: ItemsQuery = {}): Promise<ItemsResult> {
    this.hit('items');
    const m = this.match(q);
    return { Items: q.limit === 0 ? [] : m, TotalRecordCount: m.length };
  }
  async *pages(q: ItemsQuery = {}, size = 500): AsyncGenerator<BaseItemDto[]> {
    const m = this.match(q);
    for (let i = 0; i < m.length; i += size) {
      this.hit('page');
      yield m.slice(i, i + size);
    }
  }
  async seasons(id: string): Promise<BaseItemDto[]> {
    this.hit('seasons');
    return this.seasons_.get(id) ?? [];
  }
  async episodes(id: string): Promise<BaseItemDto[]> {
    this.hit('episodes');
    return this.episodes_.get(id) ?? [];
  }
  /** ق-14.4: the libraries' folders with the admin key; undefined = no admin key; 'fail' = Jellyfin refuses. */
  folders_: { ItemId: string; Locations: string[] }[] | 'fail' | undefined = undefined;
  get hasAdminKey(): boolean {
    return this.folders_ !== undefined;
  }
  async virtualFolders(): Promise<{ ItemId: string; Locations: string[]; Name: string }[]> {
    this.hit('folders');
    if (this.folders_ === 'fail') throw new JellyfinError('http', 'Jellyfin answered HTTP 500 to GET /Library/VirtualFolders', 500);
    return (this.folders_ ?? []).map((f) => ({ ...f, Name: 'x' }));
  }
  /** What the admin key sees (T058d): undefined = no admin key; 'fail' = Jellyfin refuses. */
  admin_: BaseItemDto[] | 'fail' | 'down' | undefined = undefined;
  async adminSeries(libraryId: string): Promise<BaseItemDto[] | null> {
    this.hit('admin');
    if (this.admin_ === 'down') throw new JellyfinError('unreachable', 'cannot reach Jellyfin: ECONNREFUSED');
    if (this.admin_ === 'fail') throw new JellyfinError('http', 'Jellyfin answered HTTP 500 to GET /Items', 500);
    if (this.admin_ === undefined) return null;
    return this.admin_.filter((x) => (x as Item)._lib === undefined || (x as Item)._lib === libraryId);
  }
}

let db: Db;
let jf: FakeJellyfin;
let sync: CatalogSync;
const q = <T>(sql: string, ...p: (string | number)[]): T[] => db.prepare(sql).all(...p) as T[];
const one = <T>(sql: string, ...p: (string | number)[]): T => db.prepare(sql).get(...p) as T;
const search = (text: string): string[] =>
  q<{ name: string }>('SELECT t.name FROM titles_fts f JOIN titles t ON t.id = f.rowid WHERE titles_fts MATCH ? ORDER BY t.name', matchQuery(text) as string).map((r) => r.name);

beforeEach(() => {
  db = openDatabase(':memory:');
  migrate(db);
  jf = new FakeJellyfin();
  sync = new CatalogSync(db, jf, { now: () => jf.clock * 1000, pageSize: 3, guardMin: 4 });
});

describe('first full sync', () => {
  beforeEach(() => {
    for (let n = 1; n <= 5; n++) jf.movie(n);
    jf.series(7, [[1, 2, 3], [1, 2]]);
  });

  it('adds new libraries as pending, under the tab for their kind', async () => {
    const r = await sync.run('full', { source: 'boot' });
    expect(r).toMatchObject({ kind: 'full', status: 'ok', seen: 6, changed: 6, removed: 0, message: null });
    expect(q('SELECT jf_name, kind, status, item_count, (SELECT name FROM tabs WHERE id = tab_id) AS tab FROM sections ORDER BY id')).toEqual([
      { jf_name: 'الأفلام العربية', kind: 'movies', status: 'pending', item_count: 5, tab: 'أفلام' },
      { jf_name: 'مسلسلات', kind: 'series', status: 'pending', item_count: 1, tab: 'مسلسلات' },
    ]);
    expect(one('SELECT status, progress, items_seen FROM sync_runs')).toEqual({ status: 'ok', progress: 100, items_seen: 6 });
  });

  it('stores files with their NAS path, badges and genres, and indexes the names', async () => {
    await sync.run('full', { source: 'boot' });
    expect(one('SELECT kind, quality, compat, lang_derived FROM titles WHERE jf_id = ?', hex(1))).toEqual({
      kind: 'movie', quality: '720p', compat: 'remux', lang_derived: null,
    });
    expect(one<{ nas_path: string }>('SELECT nas_path FROM media_files WHERE jf_item_id = ?', hex(1)).nas_path).toContain('\\\\192.168.50.233\\sa7-02\\');
    expect(q('SELECT g.name, g.label FROM genres g')).toEqual([{ name: 'Comedy', label: 'كوميدي' }]);
    expect(one('SELECT count(*) AS n FROM title_genres')).toEqual({ n: 5 });
    expect(search('فيلم 3')).toEqual(['فيلم 3']);
  });

  it('stores seasons and episodes in Jellyfin order, with series badges and counts', async () => {
    await sync.run('full', { source: 'boot' });
    expect(one('SELECT season_count, episode_count, quality, compat FROM titles WHERE kind = ?', 'series')).toEqual({
      season_count: 2, episode_count: 5, quality: 'SD', compat: 'web',
    });
    expect(q('SELECT season_no, number, sort_key FROM episodes ORDER BY sort_key').map((e) => Object.values(e as object).join('.'))).toEqual([
      '1.1.0', '1.2.1', '1.3.2', '2.1.3', '2.2.4',
    ]);
    expect(one('SELECT count(*) AS n FROM media_files WHERE episode_id IS NOT NULL')).toEqual({ n: 5 });
  });
});

describe('later full syncs', () => {
  beforeEach(async () => {
    for (let n = 1; n <= 6; n++) jf.movie(n);
    jf.series(7, [[1, 2, 3]]);
    await sync.run('full', { source: 'boot' });
    db.raw.exec("UPDATE sections SET status = 'active'");
    jf.clock += 100;
  });

  it('change nothing when nothing changed, and keep the owner\'s section settings', async () => {
    const r = await sync.run('full', { source: 'nightly' });
    expect(r).toMatchObject({ status: 'ok', seen: 7, changed: 0, removed: 0 });
    expect(q("SELECT status FROM sections WHERE status <> 'active'")).toEqual([]);
  });

  it('update a renamed title and its search entry', async () => {
    Object.assign(jf.items_[0] as Item, { Name: 'سهرة كوميدية', Etag: 'e2' });
    const r = await sync.run('full', { source: 'nightly' });
    expect(r?.changed).toBe(1);
    expect(search('كوميديا')).toEqual(['سهرة كوميدية']);
    // its file is still "فيلم 1.mkv": found by it too (ق-13.1), the old name itself is gone from the index
    expect(search('فيلم 1')).toEqual(['سهرة كوميدية']);
    // their folder "الافلام" is a word of the section's name, not a film's own (ق-13.3)
    expect(search('الافلام')).toEqual([]);
    db.raw.exec("INSERT INTO titles_fts (titles_fts) VALUES ('integrity-check')");
  });

  it('remove titles and episodes that are gone, but keep the owner\'s corrections by Jellyfin id', async () => {
    db.prepare("INSERT INTO title_overrides (title_jf_id, lang_badge) VALUES (?, 'dubbed')").run(hex(2));
    jf.items_ = jf.items_.filter((i) => i.Id !== hex(2));
    (jf.episodes_.get(hex(7, 'b')) as Item[]).pop();
    const r = await sync.run('full', { source: 'nightly' });
    expect(r).toMatchObject({ status: 'ok', removed: 1 });
    expect(one('SELECT count(*) AS n FROM titles WHERE jf_id = ?', hex(2))).toEqual({ n: 0 });
    expect(one('SELECT episode_count FROM titles WHERE kind = ?', 'series')).toEqual({ episode_count: 2 });
    expect(one('SELECT count(*) AS n FROM media_files WHERE episode_id IS NOT NULL')).toEqual({ n: 2 });
    expect(one('SELECT count(*) AS n FROM title_overrides')).toEqual({ n: 1 });
  });

  it('remove nothing when a library comes back less than half full (NAS hiccup)', async () => {
    jf.items_ = jf.items_.filter((i) => i._lib !== LIB_AR || i.Id === hex(1) || i.Id === hex(2));
    const r = await sync.run('full', { source: 'nightly' });
    expect(r?.status).toBe('partial');
    expect(r?.message).toContain('returned 2 of 6 titles; nothing was removed');
    expect(one('SELECT count(*) AS n FROM titles WHERE section_id = 1')).toEqual({ n: 6 });
  });

  it('keep the catalogue as it was when Jellyfin stops mid-run', async () => {
    jf.calls = [];
    jf.failAfter = 3;
    jf.items_ = jf.items_.filter((i) => i.Id !== hex(2));
    const r = await sync.run('full', { source: 'nightly' });
    expect(r?.status).toBe('failed');
    expect(r?.message).toContain('ECONNREFUSED');
    expect(one('SELECT count(*) AS n FROM titles')).toEqual({ n: 7 });
    expect(one('SELECT status FROM sync_runs ORDER BY id DESC LIMIT 1')).toEqual({ status: 'failed' });
  });

  it('a section run touches only that library', async () => {
    jf.items_ = jf.items_.filter((i) => i.Id !== hex(2));
    jf.views_ = jf.views_.slice(0, 1);
    const r = await sync.run('section', { source: 'admin', sectionId: 1 });
    expect(r).toMatchObject({ kind: 'section', status: 'ok', removed: 1 });
    expect(q('SELECT status FROM sections ORDER BY id')).toEqual([{ status: 'active' }, { status: 'active' }]);
  });
});

describe('genres (T058b)', () => {
  it('stamps never reach the genres table, and genres no title uses any more leave it', async () => {
    jf.movie(1, { Genres: ['Comedy', 'ثري دي ماكس 775594833 شارع مازدا', 'انترنت امل الشعوب'] });
    jf.movie(2, { Genres: ['Drama'] });
    await sync.run('full', { source: 'boot' });
    expect(q('SELECT name, label FROM genres ORDER BY name')).toEqual([{ name: 'Comedy', label: 'كوميدي' }, { name: 'Drama', label: 'دراما' }]);

    // the stamp rows left by the sync before T058b, and a genre the film no longer has
    db.raw.exec("INSERT INTO genres (name) VALUES ('ثري دي ماكس 775594833 شارع مازدا')");
    db.raw.exec("INSERT INTO title_genres (title_id, genre_id) SELECT t.id, g.id FROM titles t, genres g WHERE g.name LIKE 'ثري%'");
    Object.assign(jf.items_[1] as Item, { Genres: ['History'], Etag: 'e2' });
    jf.clock += 100;
    const r = await sync.run('full', { source: 'nightly' });
    expect(r?.status).toBe('ok');
    expect(q('SELECT name FROM genres ORDER BY name')).toEqual([{ name: 'Comedy' }, { name: 'History' }]);
    expect(one('SELECT count(*) AS n FROM title_genres')).toEqual({ n: 2 });
  });

  it('a failed run removes no genre', async () => {
    jf.movie(1, { Genres: ['Comedy'] });
    await sync.run('full', { source: 'boot' });
    db.raw.exec("INSERT INTO genres (name) VALUES ('Unused')");
    jf.down = true;
    expect((await sync.run('full', { source: 'nightly' }))?.status).toBe('failed');
    expect(q('SELECT name FROM genres ORDER BY name')).toEqual([{ name: 'Comedy' }, { name: 'Unused' }]);
  });
});

describe('episodes from files (T058c)', () => {
  it('a series whose files are all outside its folder is reported, not silently emptied', async () => {
    const s = jf.series(7, [[1, 2]]);
    s.Path = '\\\\NAS-BY-NAME\\s\\مسلسل 7';
    const r = await sync.run('full', { source: 'boot' });
    expect(r?.status).toBe('partial');
    expect(r?.message).toContain('2 of its files are outside its folder');
    expect(r?.message).toContain('it has no episode');
    expect(one('SELECT episode_count FROM titles WHERE kind = ?', 'series')).toEqual({ episode_count: 0 });
  });

  it('a series that also returns another folder\'s files keeps its own and makes the run partial (T058d)', async () => {
    jf.series(7, [[1, 2]]);
    const eps = jf.episodes_.get(hex(7, 'b')) as Item[];
    eps.push({ ...(eps[0] as Item), Id: hex(98, 'd'), MediaSources: [{ ...(eps[0] as Item).MediaSources?.[0], Id: hex(98, 'd'), Path: '\\\\nas\\s\\2023\\مسلسل 7\\S1\\1.mp4' }] });
    const r = await sync.run('full', { source: 'boot' });
    expect(r?.status).toBe('partial');
    expect(r?.message).toContain('"مسلسل 7": 1 of its files are outside its folder');
    expect(r?.message).not.toContain('no episode');
    expect(one('SELECT episode_count FROM titles WHERE kind = ?', 'series')).toEqual({ episode_count: 2 });
  });

  it('episodes point to the seasons made from the files', async () => {
    jf.series(7, [[1, 2], [1]]);
    await sync.run('full', { source: 'boot' });
    expect(q('SELECT s.number AS season, e.number FROM episodes e JOIN seasons s ON s.id = e.season_id ORDER BY e.sort_key').map((x) => Object.values(x as object).join('.')))
      .toEqual(['1.1', '1.2', '2.1']);
  });
});

describe('episodes that were merged across folders (decision غ, 2026-12-04)', () => {
  const place = (i: number, rel: string): void => {
    const e = (jf.episodes_.get(hex(7, 'b')) as Item[])[i] as Item;
    e.MediaSources = [{ ...e.MediaSources?.[0], Path: `\\\\nas\\s\\مسلسل 7\\${rel}` }];
    e._saved = jf.clock;
  };
  const rows = (): string[] =>
    q('SELECT s.number AS sn, s.name AS sname, s.episode_count, e.season_no, e.number, e.name FROM episodes e JOIN seasons s ON s.id = e.season_id ORDER BY e.sort_key')
      .map((x) => Object.values(x as object).join('|'));

  it('a group named by its folder is stored as a season with no number of its own', async () => {
    jf.series(7, [[1, 2, 3]]);
    place(0, 'بورتو\\001.mp4');
    place(1, 'الجزء الثاني\\001.mp4');
    place(2, 'بورتو\\002.mp4');
    await sync.run('full', { source: 'boot' });
    expect(rows()).toEqual(['2|الموسم 2|1|2|1|الحلقة 1', '1000|بورتو|2||1|الحلقة 1', '1000|بورتو|2||2|الحلقة 2']);
    expect(one('SELECT season_count, episode_count FROM titles WHERE kind = ?', 'series')).toEqual({ season_count: 2, episode_count: 3 });
  });

  it('a file that was a "version" of another episode becomes its own episode at the next sync; the first keeps its id and its row', async () => {
    jf.series(7, [[1, 2]]);
    // as the catalogue was before: two files with the same number in one folder, one episode with two versions
    place(0, 'S1\\001.mp4');
    place(1, 'S1\\001 HD.mp4');
    await sync.run('full', { source: 'boot' });
    const before = q<{ id: number; jf_id: string }>('SELECT id, jf_id FROM episodes');
    expect(before).toHaveLength(1);
    expect(one('SELECT count(*) AS n FROM media_files WHERE episode_id = ?', (before[0] as { id: number }).id)).toEqual({ n: 2 });
    // the same two files, each in its season's folder
    jf.clock += 100;
    place(0, 'supernatural S01\\001.mp4');
    place(1, 'supernatural S02\\001.mp4');
    await sync.run('full', { source: 'nightly' });
    expect(rows()).toEqual(['1|الموسم 1|1|1|1|الحلقة 1', '2|الموسم 2|1|2|1|الحلقة 1']);
    const after = q<{ id: number; jf_id: string; files: number }>('SELECT e.id, e.jf_id, (SELECT count(*) FROM media_files m WHERE m.episode_id = e.id) AS files FROM episodes e ORDER BY e.sort_key');
    expect(after.map((e) => e.files)).toEqual([1, 1]);
    expect(after.map((e) => e.jf_id).sort()).toEqual([hex(70001, 'd'), hex(70002, 'd')].sort());
    expect(after.find((e) => e.jf_id === (before[0] as { jf_id: string }).jf_id)?.id).toBe((before[0] as { id: number }).id);
    expect(one('SELECT count(*) AS n FROM media_files')).toEqual({ n: 2 });
  });
});

describe('a series in two folders shown as one (T058d)', () => {
  const Y2022 = '\\\\nas\\hindi\\2022\\خفايا القلوب';
  const Y2023 = '\\\\nas\\hindi\\2023\\خفايا القلوب';
  const VISIBLE = hex(50, 'b');
  const HIDDEN = hex(51, 'b');
  function setup2() {
    // The portal account sees one item (2023) whose episodes are the files of both folders.
    jf.items_.push({ Id: VISIBLE, Type: 'Series', Name: 'मीत', Path: Y2023, DateCreated: '2026-10-01T00:00:00Z', ImageTags: { Primary: 'p23' }, _lib: LIB_TV, _saved: jf.clock });
    const ep = (n: number, folder: string, file: string): Item => ({
      Id: hex(5000 + n, 'd'), Type: 'Episode', Name: file, SeriesId: VISIBLE, _lib: LIB_TV, _saved: jf.clock,
      MediaSources: [{ Id: hex(5000 + n, 'd'), Path: `${folder}\\${file}`, Container: 'mp4', MediaStreams: [{ Type: 'Video', Codec: 'h264', Width: 1280 }] }],
    });
    // one item holding a file of each folder, as Jellyfin merges them into "versions"
    const mixed = ep(6, Y2023, '003.mp4');
    mixed.MediaSources = [...(mixed.MediaSources ?? []), { Id: hex(5099, 'd'), Path: `${Y2022}\\Kafaya.S01Ep04.mp4`, Container: 'mp4' }];
    jf.episodes_.set(VISIBLE, [ep(1, Y2023, '001.mp4'), ep(2, Y2023, '002.mp4'), mixed, ep(3, Y2022, 'Kafaya.S01Ep01.mp4'), ep(4, Y2022, 'Kafaya.S01Ep02.mp4'), ep(5, Y2022, 'Kafaya.S01Ep03.mp4')]);
    // The admin key sees both items, each with its own folder and poster.
    jf.admin_ = [
      { Id: VISIBLE, Type: 'Series', Name: 'मीत', Path: Y2023, ImageTags: { Primary: 'p23' } },
      { Id: HIDDEN, Type: 'Series', Name: 'मीत', Path: Y2022, DateCreated: '2026-09-01T00:00:00Z', ImageTags: { Primary: 'p22' }, Overview: 'قصة' },
      { Id: hex(52, 'b'), Type: 'Series', Name: 'لا ملفات له هنا', Path: '\\\\nas\\hindi\\2021\\آخر' },
      { Id: hex(53, 'b'), Type: 'Series', Name: 'بلا مجلد' }, // no folder: it could claim any file
    ];
  }
  const series = () => q<{ jf_id: string; name: string; poster_tag: string | null; overview: string | null; episode_count: number }>(
    "SELECT jf_id, name, poster_tag, overview, episode_count FROM titles WHERE kind = 'series' ORDER BY jf_id");

  it('the hidden folder becomes its own title, with its id, poster and files; nothing is left out', async () => {
    setup2();
    const r = await sync.run('full', { source: 'boot' });
    expect(r).toMatchObject({ status: 'ok', message: null });
    expect(series()).toEqual([
      { jf_id: VISIBLE, name: 'خفايا القلوب', poster_tag: 'p23', overview: null, episode_count: 3 },
      { jf_id: HIDDEN, name: 'خفايا القلوب', poster_tag: 'p22', overview: 'قصة', episode_count: 4 },
    ]);
    // played through the episode items the portal account sees, the mixed one with its own file
    expect(q('SELECT e.number, f.jf_item_id, f.jf_source_id FROM episodes e JOIN titles t ON t.id = e.title_id JOIN media_files f ON f.episode_id = e.id WHERE t.jf_id = ? ORDER BY e.sort_key', HIDDEN))
      .toEqual([
        ...[3, 4, 5].map((n, i) => ({ number: i + 1, jf_item_id: hex(5000 + n, 'd'), jf_source_id: hex(5000 + n, 'd') })),
        { number: 4, jf_item_id: hex(5006, 'd'), jf_source_id: hex(5099, 'd') },
      ]);
    expect(jf.calls.filter((c) => c === 'admin')).toHaveLength(1);
  });

  it('ق-08: each of the two takes the years of its own folder; the one in the later year folder is a work of that year', async () => {
    setup2();
    // one identity for both (the same work on the internet), which began in 2022; its second part is dated 2023
    jf.clock = 1_796_515_200; // 2026-12-06
    sync = new CatalogSync(db, jf, { now: () => jf.clock * 1000, pageSize: 3, guardMin: 4 });
    (jf.items_.find((x) => x.Id === VISIBLE) as Item).ProductionYear = 2022;
    for (const x of jf.admin_ as BaseItemDto[]) if (x.Id === VISIBLE || x.Id === HIDDEN) x.ProductionYear = 2022;
    for (const e of jf.episodes_.get(VISIBLE) as Item[]) e.ProductionYear = (e.MediaSources?.[0]?.Path ?? '').startsWith(Y2023) && (e.MediaSources ?? []).length === 1 ? 2023 : 2022;
    expect(await sync.run('full', { source: 'boot' })).toMatchObject({ status: 'ok' });
    expect(q("SELECT t.jf_id, t.year, t.latest_year, (SELECT group_concat(year, ' ') FROM (SELECT year FROM title_years WHERE title_id = t.id ORDER BY year)) AS listed FROM titles t WHERE kind = 'series' ORDER BY jf_id")).toEqual([
      { jf_id: VISIBLE, year: 2022, latest_year: 2023, listed: '2022 2023' },
      { jf_id: HIDDEN, year: 2022, latest_year: 2022, listed: '2022' },
    ]);
    // with no date on any episode, the year folders alone say the same
    for (const e of jf.episodes_.get(VISIBLE) as Item[]) delete e.ProductionYear;
    jf.clock += 600;
    await sync.run('full', { source: 'timer' });
    expect(q("SELECT t.jf_id, t.latest_year FROM titles t WHERE kind = 'series' ORDER BY jf_id")).toEqual([{ jf_id: VISIBLE, latest_year: 2023 }, { jf_id: HIDDEN, latest_year: 2022 }]);
  });

  it('later runs keep it: a full run writes it again, an incremental run leaves it and reports nothing', async () => {
    setup2();
    await sync.run('full', { source: 'boot' });
    jf.clock += 100;
    expect(await sync.run('full', { source: 'nightly' })).toMatchObject({ status: 'ok', removed: 0 });
    jf.clock += 100;
    (jf.episodes_.get(VISIBLE) as Item[])[0]!._saved = jf.clock; // a change in the visible series
    expect(await sync.run('incremental', { source: 'timer' })).toMatchObject({ status: 'ok', message: null });
    expect(series().map((x) => x.episode_count)).toEqual([3, 4]);
  });

  it('without an admin key, or when Jellyfin refuses the list, the files are reported as left out', async () => {
    setup2();
    jf.admin_ = undefined;
    const r = await sync.run('full', { source: 'boot' });
    expect(r?.status).toBe('partial');
    expect(r?.message).toContain('"خفايا القلوب": 4 of its files are outside its folder');
    expect(series()).toHaveLength(1);

    jf.admin_ = 'fail';
    jf.clock += 100;
    const r2 = await sync.run('full', { source: 'nightly' });
    expect(r2?.message).toContain('the series list could not be read with the admin key');
    expect(r2?.message).toContain('4 of its files are outside its folder');

    jf.clock += 100;
    (jf.episodes_.get(VISIBLE) as Item[])[0]!._saved = jf.clock;
    const r3 = await sync.run('incremental', { source: 'timer' });
    expect(r3?.message).toContain('4 of its files are outside its folder'); // still nobody's
  });

  it('Jellyfin going down during the admin list fails the run, as any other request', async () => {
    setup2();
    jf.admin_ = 'down';
    expect((await sync.run('full', { source: 'boot' }))?.status).toBe('failed');
  });

  it('asks for the admin list only when some files came back from outside their folder', async () => {
    jf.series(7, [[1, 2]]);
    jf.admin_ = [];
    await sync.run('full', { source: 'boot' });
    expect(jf.calls).not.toContain('admin');
  });
});

describe('ق-08: the newest year of a series, and the years it is listed under (T126, FR-1609)', () => {
  const DEC_2026 = 1_796_515_200; // 2026-12-06T00:00:00Z
  /** A series with its files under its folder: [season, episode, the day Jellyfin says it was first shown]. */
  function show(n: number, o: { year?: number; folder?: string; eps: [number, number, string | null][] }): Item {
    const sid = hex(n, 'b');
    const path = `\\\\nas\\s\\${o.folder ?? 'مسلسلات'}\\مسلسل ${n}`;
    const it: Item = { Id: sid, Type: 'Series', Name: `مسلسل ${n}`, Path: path, DateCreated: '2026-10-01T00:00:00Z', Etag: 'e1', _lib: LIB_TV, _saved: jf.clock,
      ...(o.year === undefined ? {} : { ProductionYear: o.year }) };
    jf.items_.push(it);
    jf.episodes_.set(sid, o.eps.map(([se, e, day]) => episode(n, path, se, e, day)));
    return it;
  }
  function episode(n: number, path: string, se: number, e: number, day: string | null): Item {
    const eid = hex(n * 10000 + se * 100 + e, 'd');
    return {
      Id: eid, Type: 'Episode', Name: `الحلقة ${e}`, SeriesId: hex(n, 'b'), _lib: LIB_TV, _saved: jf.clock,
      ...(day === null ? {} : { PremiereDate: `${day}T00:00:00.0000000Z`, ProductionYear: Number(day.slice(0, 4)) }),
      MediaSources: [{ Id: eid, Path: `${path}\\S${se}\\${e}.mp4`, Container: 'mp4', MediaStreams: [{ Type: 'Video', Codec: 'h264', Width: 720 }, { Type: 'Audio', Codec: 'aac', Index: 1 }] }],
    };
  }
  const years = (n: number, p = 'b') => {
    const t = one<{ id: number; year: number | null; latest_year: number | null }>('SELECT id, year, latest_year FROM titles WHERE jf_id = ?', hex(n, p));
    return [t.year, t.latest_year, q<{ year: number }>('SELECT year FROM title_years WHERE title_id = ? ORDER BY year', t.id).map((r) => r.year)];
  };

  beforeEach(() => {
    jf.clock = DEC_2026;
    sync = new CatalogSync(db, jf, { now: () => jf.clock * 1000, pageSize: 3, guardMin: 4 });
  });

  it('began in 2024 with a part of 2026: its year stays 2024, its newest year is 2026, and it is listed under both', async () => {
    show(1, { year: 2024, eps: [[1, 1, '2024-03-11'], [1, 2, '2024-03-18'], [2, 1, '2026-02-18'], [2, 2, '2026-02-25']] });
    show(2, { year: 2020, eps: [[1, 1, '2020-01-05'], [1, 2, null]] });
    jf.movie(3, { ProductionYear: 1999 });
    jf.movie(4);
    await sync.run('full', { source: 'boot' });
    expect(years(1)).toEqual([2024, 2026, [2024, 2026]]);
    expect(years(2)).toEqual([2020, 2020, [2020]]);
    expect(years(3, 'a')).toEqual([1999, 1999, [1999]]);
    expect(years(4, 'a')).toEqual([null, null, []]);
  });

  it('an episode dated by its year alone counts; one without a date or a year says nothing', async () => {
    const it = show(1, { year: 2022, eps: [[1, 1, null], [2, 1, null]] });
    ((jf.episodes_.get(it.Id as string) as Item[])[1] as Item).ProductionYear = 2025;
    await sync.run('full', { source: 'boot' });
    expect(years(1)).toEqual([2022, 2025, [2022, 2025]]);
  });

  it('the year folder on the NAS: for a part the internet has no dates for yet, and for a series it knows nothing of', async () => {
    show(1, { year: 2024, folder: 'المسلسلات العربية\\2026', eps: [[2, 1, null]] });
    show(2, { folder: '٢٠٢٦', eps: [[1, 1, null]] });
    show(3, { year: 2026, folder: '2024', eps: [[1, 1, '2026-01-01']] }); // filed under an older year: listed there too, still a work of 2026
    await sync.run('full', { source: 'boot' });
    expect(years(1)).toEqual([2024, 2026, [2024, 2026]]);
    expect(years(2)).toEqual([null, 2026, [2026]]);
    expect(years(3)).toEqual([2026, 2026, [2024, 2026]]);
  });

  it('a folder of a few years: its last year, unless the series\' own newest year is one of them', async () => {
    show(1, { year: 2021, folder: '2021-2022', eps: [[1, 1, '2021-04-13']] });
    show(2, { year: 2019, folder: '2021-2022', eps: [[1, 1, '2019-05-06']] });
    show(3, { folder: '2021 - 22', eps: [[1, 1, null]] });
    await sync.run('full', { source: 'boot' });
    expect(years(1)).toEqual([2021, 2021, [2021]]);
    expect(years(2)).toEqual([2019, 2022, [2019, 2022]]);
    expect(years(3)).toEqual([null, 2022, [2022]]);
  });

  it('a film keeps its one year whatever folder it lies in', async () => {
    jf.movie(5, { ProductionYear: 2020, Path: '\\\\nas\\s\\الافلام\\2026\\فيلم 5.mkv' });
    await sync.run('full', { source: 'boot' });
    expect(years(5, 'a')).toEqual([2020, 2020, [2020]]);
  });

  it('a year after next year, from an episode or a folder name, is a mistake and is left out; next year is not', async () => {
    show(1, { year: 2024, folder: '2062', eps: [[1, 1, '2031-01-01'], [2, 1, '2027-01-09'], [3, 1, '1066-10-14']] });
    show(2, { year: 2024, folder: '2028', eps: [[1, 1, null]] });
    await sync.run('full', { source: 'boot' });
    expect(years(1)).toEqual([2024, 2027, [2024, 2027]]);
    expect(years(2)).toEqual([2024, 2024, [2024]]);
  });

  it('only the files under its own folder: the dates of another folder\'s episodes are not its own', async () => {
    const it = show(1, { year: 2024, eps: [[1, 1, '2024-03-11']] });
    (jf.episodes_.get(it.Id as string) as Item[]).push(episode(1, '\\\\nas\\s\\2026\\مسلسل 1', 2, 1, '2026-02-18'));
    const r = await sync.run('full', { source: 'boot' });
    expect(r?.status).toBe('partial'); // the file outside its folder is reported, as before
    expect(years(1)).toEqual([2024, 2024, [2024]]);
  });

  it('a new part arrives: the next sync moves the newest year and counts the change; a sync with nothing new counts none', async () => {
    const it = show(1, { year: 2024, eps: [[1, 1, '2024-03-11']] });
    show(2, { year: 2020, eps: [[1, 1, '2020-01-05']] });
    await sync.run('full', { source: 'boot' });
    expect(years(1)).toEqual([2024, 2024, [2024]]);
    expect(await sync.run('full', { source: 'timer' })).toMatchObject({ changed: 0, removed: 0 });

    // the series item itself is as it was (same Etag): only an episode is new
    jf.clock += 600;
    (jf.episodes_.get(it.Id as string) as Item[]).push(episode(1, it.Path as string, 2, 1, '2026-02-18'));
    expect(await sync.run('incremental', { source: 'timer' })).toMatchObject({ kind: 'incremental', status: 'ok', changed: 1 });
    expect(years(1)).toEqual([2024, 2026, [2024, 2026]]);
    expect(years(2)).toEqual([2020, 2020, [2020]]);

    // a year between the two: the newest stays, the list grows, and that is a change too
    jf.clock += 600;
    (jf.episodes_.get(it.Id as string) as Item[]).push(episode(1, it.Path as string, 1, 2, '2025-01-01'));
    expect(await sync.run('full', { source: 'timer' })).toMatchObject({ changed: 1, removed: 0 });
    expect(years(1)).toEqual([2024, 2026, [2024, 2025, 2026]]);

    // the internet source moves the middle part a year on: as many years as before, not the same ones
    jf.clock += 600;
    ((jf.episodes_.get(it.Id as string) as Item[])[2] as Item).PremiereDate = '2027-01-01T00:00:00.0000000Z';
    expect(await sync.run('full', { source: 'timer' })).toMatchObject({ changed: 1, removed: 0 });
    expect(years(1)).toEqual([2024, 2027, [2024, 2026, 2027]]);

    // the part is taken off the NAS: the years go back
    jf.clock += 600;
    jf.episodes_.set(it.Id as string, (jf.episodes_.get(it.Id as string) as Item[]).slice(0, 1));
    expect(await sync.run('full', { source: 'timer' })).toMatchObject({ changed: 1 });
    expect(years(1)).toEqual([2024, 2024, [2024]]);
  });

  it('a series whose episodes could not be read this time keeps the years it had', async () => {
    const it = show(1, { year: 2024, eps: [[1, 1, '2024-03-11'], [2, 1, '2026-02-18']] });
    await sync.run('full', { source: 'boot' });
    const read = jf.episodes.bind(jf);
    jf.episodes = async (sid: string) => {
      if (sid === it.Id) throw new JellyfinError('http', 'Jellyfin answered HTTP 500 to GET /Shows', 500);
      return read(sid);
    };
    const r = await sync.run('full', { source: 'timer' });
    expect(r).toMatchObject({ status: 'partial', changed: 0 });
    expect(years(1)).toEqual([2024, 2026, [2024, 2026]]);
    expect(one('SELECT episode_count FROM titles WHERE jf_id = ?', hex(1, 'b'))).toEqual({ episode_count: 2 });
  });

  it('a title that leaves the catalogue takes its years with it', async () => {
    for (let n = 1; n <= 5; n++) show(n, { year: 2024, eps: [[1, 1, '2026-01-01']] });
    await sync.run('full', { source: 'boot' });
    expect(one('SELECT count(*) AS n FROM title_years')).toEqual({ n: 10 });
    jf.items_ = jf.items_.filter((x) => x.Id !== hex(5, 'b'));
    expect(await sync.run('full', { source: 'timer' })).toMatchObject({ removed: 1 });
    expect(one('SELECT count(*) AS n FROM title_years')).toEqual({ n: 8 });
  });
});

describe('ق-09: the folder of a series and the TMDB number (T127)', () => {
  it('are written with the title and follow Jellyfin at the next sync', async () => {
    const film = jf.movie(1, { ProviderIds: { Tmdb: '12345', Imdb: 'tt1' } });
    jf.movie(2);
    const show = jf.series(7, [[1, 2]]);
    show.ProviderIds = { Tmdb: '50' };
    await sync.run('full', { source: 'boot' });
    expect(q('SELECT jf_id, folder, tmdb_id FROM titles ORDER BY id')).toEqual([
      { jf_id: hex(1), folder: null, tmdb_id: '12345' }, { jf_id: hex(2), folder: null, tmdb_id: null }, { jf_id: hex(7, 'b'), folder: '\\\\nas\\s\\مسلسل 7', tmdb_id: '50' },
    ]);
    // the owner corrects the film's match (decision ق-07), and Jellyfin forgets the series' number
    film.ProviderIds = { Tmdb: '777' };
    show.ProviderIds = {};
    jf.clock += 600;
    await sync.run('full', { source: 'timer' });
    expect(q('SELECT tmdb_id FROM titles ORDER BY id').map((r) => (r as { tmdb_id: string | null }).tmdb_id)).toEqual(['777', null, null]);
  });
});

describe('ق-13: the names a film is searched by (T136, FR-1618)', () => {
  const PLAYS = '\\\\192.168.50.233\\sa7-05\\SA7\\sa7\\المسرحيات';
  const play = (n: number, name: string, folder: string, file: string): Item =>
    jf.movie(n, { Name: name, MediaSources: [{ Id: hex(n), Path: `${PLAYS}\\${folder}\\${file}`, Container: 'mp4', MediaStreams: [{ Type: 'Video', Codec: 'h264', Width: 1280 }] }] });

  it('its own folder and its file names, written with the title; a second run changes nothing', async () => {
    play(1, 'School of Troublemakers', 'مدرسة المشاغبين', 'Madraset.El.Moshaghbeen.1973.720p.WEB-DL.mp4');
    for (let n = 2; n <= 8; n++) play(n, `Play ${n}`, 'مسرحيات متفرقة', `مسرحية رقم ${n}.mp4`);
    const first = await sync.run('full', { source: 'boot' });
    expect(first).toMatchObject({ status: 'ok', changed: 8 });
    expect(one('SELECT file_folder FROM titles WHERE jf_id = ?', hex(1))).toEqual({ file_folder: `${PLAYS}\\مدرسة المشاغبين` });
    expect(search('مدرسة المشاغبين')).toEqual(['School of Troublemakers']);
    expect(search('Moshaghbeen 1973')).toEqual(['School of Troublemakers']);
    expect(search('مسرحيه رقم 5')).toEqual(['Play 5']);
    // seven plays lie in one folder: a category, whose name is nobody's
    expect(search('متفرقه')).toEqual([]);
    jf.clock += 600;
    const again = await sync.run('full', { source: 'timer' });
    expect(again).toMatchObject({ status: 'ok', changed: 0 });
  });

  it('follows the file when it moves, and keeps the owner\'s other names across syncs', async () => {
    const it1 = play(1, 'School of Troublemakers', 'مدرسة المشاغبين', 'a.mp4');
    await sync.run('full', { source: 'boot' });
    db.raw.exec(`INSERT INTO title_overrides (title_jf_id, search_aliases) VALUES ('${hex(1)}', 'المشاغبين القديمة')`);
    (it1.MediaSources as { Path: string }[])[0]!.Path = `${PLAYS}\\العيال كبرت\\a.mp4`;
    it1.Etag = 'e2';
    jf.clock += 600;
    const r = await sync.run('full', { source: 'timer' });
    expect(r).toMatchObject({ changed: 1 });
    expect(search('العيال كبرت')).toEqual(['School of Troublemakers']);
    expect(search('مدرسة المشاغبين')).toEqual([]);
    expect(search('القديمه')).toEqual(['School of Troublemakers']);
  });

  it('a folder that falls to six works becomes theirs in the same run; one that grows to seven stops being', async () => {
    for (let n = 1; n <= 7; n++) play(n, `Play ${n}`, 'روائع', `${n}.mp4`);
    play(8, 'Play 8', 'كلاسيكيات', '8.mp4');
    await sync.run('full', { source: 'boot' });
    expect(search('روائع')).toEqual([]);
    expect(search('كلاسيكيات')).toEqual(['Play 8']);
    // the last play written moves from the seven to the other folder: six and two
    const moved = jf.items_[6] as Item;
    (moved.MediaSources as { Path: string }[])[0]!.Path = `${PLAYS}\\كلاسيكيات\\7.mp4`;
    moved.Etag = 'e2';
    jf.clock += 600;
    await sync.run('full', { source: 'timer' });
    expect(search('روائع')).toEqual(['Play 1', 'Play 2', 'Play 3', 'Play 4', 'Play 5', 'Play 6']);
    expect(search('كلاسيكيات')).toEqual(['Play 7', 'Play 8']);
  });
});

describe('ق-13.10: a folder read as one series is found by the names of its groups', () => {
  it('"هارون الرشيد" in "مسلاسلات سورية تاريخية"', async () => {
    const sid = hex(8, 'b');
    const S = '\\\\nas\\sa7-08\\مسلسلات شامية\\مسلاسلات سورية تاريخية';
    jf.items_.push({ Id: sid, Type: 'Series', Name: 'Historical', Path: S, DateCreated: '2026-10-01T00:00:00Z', _lib: LIB_TV, _saved: jf.clock });
    const eps: Item[] = [];
    [['هارون الرشيد', 3], ['الزير سالم', 2]].forEach(([g, n], gi) => {
      for (let e = 1; e <= (n as number); e++) {
        eps.push({ Id: hex(8000 + gi * 100 + e, 'd'), Type: 'Episode', Name: `ep ${e}`, SeriesId: sid, IndexNumber: e, _lib: LIB_TV, _saved: jf.clock,
          MediaSources: [{ Id: hex(8000 + gi * 100 + e, 'd'), Path: `${S}\\${g}\\${e}.mp4`, Container: 'mp4', MediaStreams: [{ Type: 'Video', Codec: 'h264', Width: 720 }] }] });
      }
    });
    jf.episodes_.set(sid, eps);
    await sync.run('full', { source: 'boot' });
    expect(q('SELECT name FROM seasons ORDER BY name').map((r) => (r as { name: string }).name)).toEqual(['الزير سالم', 'هارون الرشيد']);
    expect(search('هارون الرشيد')).toEqual(['مسلاسلات سورية تاريخية']);
    expect(search('الزير')).toEqual(['مسلاسلات سورية تاريخية']);
  });
});

describe('ق-14: the folders of the catalogue (T137.1)', () => {
  const folders = () => q<{ section: string; path_key: string; titles_total: number }>(
    'SELECT s.jf_name AS section, f.path_key, f.titles_total FROM catalog_folders f JOIN sections s ON s.id = f.section_id ORDER BY s.id, f.lo',
  );
  const folderOf = (jfId: string) => one<{ k: string | null }>('SELECT f.path_key AS k FROM titles t LEFT JOIN catalog_folders f ON f.id = t.catalog_folder_id WHERE t.jf_id = ?', jfId).k;

  it('built at the end of a full run: without the admin key, from the folder the works share', async () => {
    for (let n = 1; n <= 3; n++) jf.movie(n);
    jf.series(7, [[1, 2]]);
    await sync.run('full', { source: 'boot' });
    expect(folders()).toEqual([
      { section: 'الأفلام العربية', path_key: 'sa7-02/الافلام', titles_total: 3 },
      { section: 'مسلسلات', path_key: 's', titles_total: 1 },
    ]);
    expect(folderOf(hex(1))).toBe('sa7-02/الافلام');
    expect(jf.calls).not.toContain('folders');
  });

  it('with the admin key, from the libraries\' own folders; an incremental run builds again only the section that changed', async () => {
    jf.folders_ = [{ ItemId: LIB_AR, Locations: ['\\\\192.168.50.233\\sa7-02'] }, { ItemId: LIB_TV, Locations: ['\\\\nas\\s'] }];
    jf.movie(1);
    jf.series(7, [[1]]);
    await sync.run('full', { source: 'boot' });
    // one film alone in its folder: shown in the library's folder (ق-14.5)
    expect(folders().map((f) => f.path_key)).toEqual(['sa7-02', 's']);
    jf.clock += 600;
    jf.calls = [];
    await sync.run('incremental', { source: 'timer' });
    expect(jf.calls).not.toContain('folders');
    const m = jf.movie(2, { MediaSources: [{ Id: hex(2), Path: '\\\\192.168.50.233\\sa7-02\\جديد\\فيلم 2\\فيلم 2.mkv', Container: 'mkv' }] });
    m._saved = jf.clock;
    jf.clock += 600;
    await sync.run('incremental', { source: 'timer' });
    expect(jf.calls.filter((c) => c === 'folders')).toHaveLength(1);
    expect(folderOf(hex(2))).toBe('sa7-02/جديد');
  });

  it('when Jellyfin does not give its libraries, the folders stay as they were and the run is still good', async () => {
    jf.folders_ = [{ ItemId: LIB_AR, Locations: ['\\\\192.168.50.233\\sa7-02'] }];
    jf.movie(1);
    await sync.run('full', { source: 'boot' });
    const before = folders();
    jf.folders_ = 'fail';
    jf.movie(2, { MediaSources: [{ Id: hex(2), Path: '\\\\192.168.50.233\\sa7-02\\آخر\\فيلم 2.mkv', Container: 'mkv' }] });
    jf.clock += 600;
    const r = await sync.run('full', { source: 'timer' });
    expect(r).toMatchObject({ status: 'ok' });
    expect(folders()).toEqual(before);
    expect(folderOf(hex(2))).toBeNull();
  });
});

describe('libraries that disappear', () => {
  it('become gone, keep their titles, and come back as pending', async () => {
    jf.movie(1);
    await sync.run('full', { source: 'boot' });
    db.raw.exec("UPDATE sections SET status = 'active', display_name = 'أفلام عربية'");
    jf.views_ = jf.views_.slice(1);
    await sync.run('full', { source: 'nightly' });
    expect(one('SELECT status, display_name FROM sections WHERE id = 1')).toEqual({ status: 'gone', display_name: 'أفلام عربية' });
    expect(one('SELECT count(*) AS n FROM titles')).toEqual({ n: 1 });
    jf.views_ = new FakeJellyfin().views_;
    await sync.run('full', { source: 'nightly' });
    expect(one('SELECT status FROM sections WHERE id = 1')).toEqual({ status: 'pending' });
  });

  it('are all kept if Jellyfin suddenly lists none (account problem, not an empty server)', async () => {
    jf.movie(1);
    await sync.run('full', { source: 'boot' });
    jf.views_ = [];
    const r = await sync.run('full', { source: 'nightly' });
    expect(r?.status).toBe('partial');
    expect(q("SELECT status FROM sections WHERE status = 'gone'")).toEqual([]);
    expect(one('SELECT count(*) AS n FROM titles')).toEqual({ n: 1 });
  });
});

describe('a library made twice on the same folders, then its twin removed (decision ز, 2026-12-04)', () => {
  const TWIN = hex(3, 'f3');
  const sectionOf = (jfId: string): number => one<{ id: number }>('SELECT id FROM sections WHERE jf_id = ?', jfId).id;
  const where = (): Record<string, number> =>
    Object.fromEntries(q<{ jf_id: string; n: number }>('SELECT s.jf_id, (SELECT count(*) FROM titles t WHERE t.section_id = s.id) AS n FROM sections s').map((r) => [r.jf_id, r.n]));
  const keys = (): unknown[] => [
    q('SELECT id, jf_id FROM titles ORDER BY id'),
    q('SELECT id, jf_id, title_id FROM episodes ORDER BY id'),
    q('SELECT id, jf_source_id, title_id, episode_id FROM media_files ORDER BY id'),
    q('SELECT id, jf_id, title_id FROM seasons ORDER BY id'),
  ];

  beforeEach(() => {
    jf.series(7, [[1, 2], [1]]);
    jf.series(8, [[1]]);
    // as Jellyfin lists them: the planned library, then the one it named "<name>2"
    jf.views_.push({ Id: TWIN, Name: 'مسلسلات2', CollectionType: 'tvshows' });
    jf.twins.set(TWIN, LIB_TV);
  });

  it('as found on the server: every title sits in the twin, the planned section is empty with a true counter', async () => {
    await sync.run('full', { source: 'boot' });
    expect(where()).toEqual({ [LIB_AR]: 0, [LIB_TV]: 0, [TWIN]: 2 });
    expect(q('SELECT jf_id, item_count FROM sections ORDER BY id')).toEqual([{ jf_id: LIB_AR, item_count: 0 }, { jf_id: LIB_TV, item_count: 0 }, { jf_id: TWIN, item_count: 2 }]);
  });

  it('after the twin is removed from Jellyfin, one full sync puts every title in the planned section; no title, season, episode or file changes its row or its id', async () => {
    await sync.run('full', { source: 'boot' });
    db.raw.exec(`UPDATE sections SET status = 'hidden' WHERE jf_id = '${LIB_TV}'; UPDATE sections SET status = 'active' WHERE jf_id = '${TWIN}'`);
    const before = keys();
    // what the portal keeps about a title hangs on its public id (title_overrides, view_events, reports, picks),
    // and what a subscriber keeps (favourites, where he stopped) is in his browser under the same ids
    db.raw.exec(`INSERT INTO title_overrides (title_jf_id, hidden) VALUES ('${hex(8, 'b')}', 1)`);

    jf.views_ = jf.views_.filter((v) => v.Id !== TWIN);
    jf.twins.clear();
    jf.clock += 100;
    const r = await sync.run('full', { source: 'admin' });

    expect(r).toMatchObject({ status: 'ok', removed: 0 });
    expect(where()).toEqual({ [LIB_AR]: 0, [LIB_TV]: 2, [TWIN]: 0 });
    expect(keys()).toEqual(before);
    expect(q('SELECT jf_id, status, item_count FROM sections ORDER BY id')).toEqual([
      { jf_id: LIB_AR, status: 'pending', item_count: 0 },
      { jf_id: LIB_TV, status: 'hidden', item_count: 2 }, // the owner shows it himself: the sync never changes what he chose
      { jf_id: TWIN, status: 'gone', item_count: 0 }, // and the twin's counter is true, not what it held last
    ]);
    expect(one('SELECT o.hidden FROM titles t JOIN title_overrides o ON o.title_jf_id = t.jf_id WHERE t.jf_id = ?', hex(8, 'b'))).toEqual({ hidden: 1 });
    expect(one('SELECT season_count, episode_count FROM titles WHERE jf_id = ?', hex(7, 'b'))).toEqual({ season_count: 2, episode_count: 3 });
    expect(sectionOf(TWIN)).toBe(3);
  });

  it('the sync of every few minutes sees the twin gone, and whichever sync moves the titles, nothing changes its row or its id', async () => {
    await sync.run('full', { source: 'boot' });
    const before = keys();
    jf.views_ = jf.views_.filter((v) => v.Id !== TWIN);
    jf.twins.clear();
    jf.clock += 100;
    await sync.run('incremental', { source: 'timer' });
    expect(keys()).toEqual(before);
    expect(one('SELECT status FROM sections WHERE jf_id = ?', TWIN)).toEqual({ status: 'gone' });
    await sync.run('full', { source: 'admin' });
    expect(where()).toEqual({ [LIB_AR]: 0, [LIB_TV]: 2, [TWIN]: 0 });
    expect(keys()).toEqual(before);
  });
});

describe('incremental sync', () => {
  beforeEach(async () => {
    for (let n = 1; n <= 3; n++) jf.movie(n);
    jf.series(7, [[1, 2]]);
    jf.clock += 1000; // the full run starts well after these were saved, as on the server
    await sync.run('full', { source: 'boot' });
    jf.clock += 1000;
  });

  it('is a full run when there is no earlier good run', async () => {
    const fresh = new CatalogSync(openDatabase(':memory:'), jf);
    const db2 = (fresh as unknown as { db: Db }).db;
    migrate(db2);
    expect((await fresh.run('incremental', { source: 'boot' }))?.kind).toBe('full');
  });

  it('fetches only what changed since the last good run', async () => {
    jf.movie(4);
    const r = await sync.run('incremental', { source: 'timer' });
    expect(r).toMatchObject({ kind: 'incremental', status: 'ok', seen: 1, changed: 1, removed: 0 });
    expect(one('SELECT count(*) AS n FROM titles')).toEqual({ n: 5 });
  });

  it('refreshes the whole series when one of its episodes changed', async () => {
    const eps = jf.episodes_.get(hex(7, 'b')) as Item[];
    eps.push({ ...(eps[0] as Item), Id: hex(99, 'd'), Name: 'الحلقة 3', IndexNumber: 3, _saved: jf.clock,
      MediaSources: [{ ...(eps[0] as Item).MediaSources?.[0], Id: hex(99, 'd'), Path: '\\\\nas\\s\\مسلسل 7\\S1\\3.mp4' }] });
    const r = await sync.run('incremental', { source: 'timer' });
    expect(r).toMatchObject({ status: 'ok', seen: 1 });
    expect(one('SELECT episode_count FROM titles WHERE kind = ?', 'series')).toEqual({ episode_count: 3 });
  });

  it('reads again what was saved just before the last run started (2-minute margin)', async () => {
    (jf.items_[0] as Item)._saved = jf.clock - 1000 - 60;
    const r = await sync.run('incremental', { source: 'timer' });
    expect(r).toMatchObject({ seen: 1, changed: 0 });
  });

  it('never removes titles', async () => {
    jf.items_ = jf.items_.filter((i) => i.Id !== hex(1));
    const r = await sync.run('incremental', { source: 'timer' });
    expect(r?.removed).toBe(0);
    expect(one('SELECT count(*) AS n FROM titles')).toEqual({ n: 4 });
  });
});

describe('runs', () => {
  it('one at a time: a second start while running gets null', async () => {
    jf.movie(1);
    const a = sync.start('full', { source: 'admin' });
    expect(a).not.toBeNull();
    expect(sync.running).toMatchObject({ kind: 'full' });
    expect(sync.start('full', { source: 'admin' })).toBeNull();
    await a?.done;
    expect(sync.running).toBeNull();
  });

  it('ends with a failed summary, not an error, if the database closes under a run (shutdown)', async () => {
    jf.movie(1);
    const a = sync.start('full', { source: 'boot' });
    db.close();
    await expect(a?.done).resolves.toMatchObject({ status: 'failed' });
    expect(sync.running).toBeNull();
    db = openDatabase(':memory:');
    migrate(db);
  });

  it('marks runs left over from a crash as failed', () => {
    db.raw.exec("INSERT INTO sync_runs (kind, source) VALUES ('full', 'boot')");
    expect(sync.recoverInterrupted()).toBe(1);
    expect(one('SELECT status, message FROM sync_runs')).toEqual({ status: 'failed', message: 'interrupted: the backend stopped during the run' });
  });

  it('reports a failed run when Jellyfin is down from the start', async () => {
    jf.down = true;
    const r = await sync.run('full', { source: 'boot' });
    expect(r).toMatchObject({ status: 'failed', seen: 0 });
    expect(sync.watermark()).toBeNull();
  });
});
