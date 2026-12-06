// Decision ق-09 (T127) — "المحتوى الراكد وتوفير المساحة" (contract 6.10): what nobody watches and the
// room it takes, the works that are there twice, and the measuring of sizes. Read-only.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { DEFAULT_DAYS, DEFAULT_GRACE, duplicateGroups } from '../../src/admin/stale.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { SizeMeter } from '../../src/nas/sizes.js';
import { recordView } from '../../src/stats/views.js';

const NOW = Date.parse('2026-12-06T12:00:00Z');
const S = Math.floor(NOW / 1000);
const DAY = 86_400;
const GB = 1024 ** 3;
const PW = 'كلمة-سر-طويلة 2026';
const HOST = '192.168.50.233';
const N = (p: string): string => `\\\\${HOST}\\${p.replace(/\//g, '\\')}`;
const hex = (n: number, p = 'a') => `${p}${n.toString(16).padStart(31, '0')}`;
const at = (daysAgo: number) => new Date((S - daysAgo * DAY) * 1000).toISOString();

let db: Db;
let app: ReturnType<typeof buildApp>;
let cookie: string;
let fileNo: number;

async function start(extra: Partial<Parameters<typeof buildApp>[0]> = {}): Promise<void> {
  app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, grantSecret: 'k'.repeat(64), admin: { now: () => NOW }, stream: { now: () => NOW }, ...extra });
  const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
  cookie = String(r.headers['set-cookie']).split(';')[0] as string;
}
beforeEach(async () => {
  db = openDatabase(':memory:');
  migrate(db);
  fileNo = 0;
  setPassword(db, 'fares', PW, NOW);
  db.raw.exec(`INSERT INTO sync_runs (id, kind, source, status, items_changed) VALUES (1, 'full', 'boot', 'ok', 5);
    INSERT INTO sections (id, jf_id, jf_name, display_name, kind, status, sort_order) VALUES
      (1, 's1', 'Arabic Movies', 'الأفلام العربية', 'movies', 'active', 2), (2, 's2', 'المسلسلات', NULL, 'series', 'active', 1), (3, 's3', 'أفلام قديمة', NULL, 'movies', 'hidden', 3);`);
  await start();
});
afterEach(async () => {
  await app.close();
  db.close();
});

interface T {
  kind?: 'movie' | 'series' | 'video';
  name?: string;
  section?: number;
  added?: number;
  bytes?: number | null;
  state?: 'estimated' | 'measured' | 'partial' | 'missing';
  path?: string;
  views?: [number, number, number?];
  year?: number | null;
  latest?: number | null;
  tmdb?: string;
  quality?: string;
  /** Series: [season, number] of each episode. */
  episodes?: [number | null, number | null][];
  /** A film's files, when it has several: [path, size]. */
  files?: [string, number][];
}
/** A title as the sync and a measure leave it: added `added` days ago, `views`: [count, last days ago, first days ago]. */
function title(id: number, o: T = {}): void {
  const kind = o.kind ?? 'movie';
  const name = o.name ?? `عمل ${id}`;
  db.prepare(`INSERT INTO titles (id, jf_id, section_id, kind, name, sort_name, year, latest_year, added_at, search_text, seen_run, tmdb_id, quality, season_count, episode_count)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'x', 1, ?, ?, ?, ?)`)
    .run(id, hex(id), o.section ?? (kind === 'series' ? 2 : 1), kind, name, name, o.year ?? null, o.latest ?? o.year ?? null, S - (o.added ?? 400) * DAY, o.tmdb ?? null, o.quality ?? null,
      kind === 'series' ? new Set((o.episodes ?? []).map((e) => e[0])).size : 0, (o.episodes ?? []).length);
  const path = o.path ?? N(kind === 'series' ? `sa7-05/tv/${name}` : `sa7-02/الافلام/${name}.mkv`);
  if (o.bytes !== null) {
    const state = o.state ?? 'measured';
    db.prepare('INSERT INTO title_sizes (title_id, unit, path, share, bytes, files, state, measured_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, kind === 'series' ? 'folder' : 'files', path, path.split('\\')[3]?.toLowerCase() ?? '', o.bytes ?? GB, kind === 'series' ? 10 : 1, state, state === 'estimated' ? null : S - 3600);
  }
  if (o.views) db.prepare('INSERT INTO title_views (title_jf_id, views, first_at, last_at) VALUES (?, ?, ?, ?)').run(hex(id), o.views[0], S - (o.views[2] ?? o.views[1]) * DAY, S - o.views[1] * DAY);
  (o.episodes ?? []).forEach(([se, n], i) =>
    db.prepare(`INSERT INTO episodes (jf_id, title_id, season_no, number, name, added_at, sort_key, seen_run) VALUES (?, ?, ?, ?, 'ح', 0, ?, 1)`).run(hex(id * 1000 + i, 'e'), id, se, n, i));
  for (const [p, size] of o.files ?? []) {
    fileNo += 1;
    db.prepare(`INSERT INTO media_files (jf_source_id, jf_item_id, title_id, version_index, file_name, nas_path, size, quality, seen_run) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`)
      .run(hex(fileNo, 'f'), hex(id), id, fileNo, p.split('\\').pop() as string, p, size, size > 4 * GB ? '1080p' : '720p');
  }
}

const get = (url: string, headers: Record<string, string> = { cookie }) => app.inject({ url, remoteAddress: '127.0.0.1', headers });
const list = async (q = '') => (await get(`/api/admin/stale${q}`)).json();
const ids = (b: { items: { id: string }[] }) => b.items.map((x) => Number.parseInt(x.id.slice(1), 16));

/** 1 never watched, large; 2 watched long ago; 3 watched last week; 4 added last week; 5 a series never watched; 6 small, never watched, in the hidden section. */
function library(): void {
  title(1, { name: 'الكبير', bytes: 40 * GB, year: 2010 });
  title(2, { name: 'القديم', bytes: 8 * GB, views: [3, 200, 300], added: 500 });
  title(3, { name: 'المشاهَد', bytes: 30 * GB, views: [12, 7, 60] });
  title(4, { name: 'الجديد', bytes: 50 * GB, added: 7 });
  title(5, { kind: 'series', name: 'مسلسل راكد', bytes: 120 * GB, state: 'estimated', added: 45, year: 2024, latest: 2026, episodes: [[1, 1], [1, 2], [2, 1]] });
  title(6, { name: 'الصغير', bytes: 1 * GB, section: 3, state: 'partial', path: N('SA7-08/old/الصغير.avi') });
}

describe('GET /api/admin/stale', () => {
  it('needs the owner\'s session', async () => {
    expect((await get('/api/admin/stale', {})).statusCode).toBe(401);
    expect((await get('/api/admin/stale/duplicates', {})).statusCode).toBe(401);
    expect((await get('/api/admin/stale/sizes', {})).statusCode).toBe(401);
  });

  it('by default: never watched or not for 90 days, not added in the last 30, the largest first; the room all of them take', async () => {
    library();
    const b = await list();
    expect([DEFAULT_DAYS, DEFAULT_GRACE]).toEqual([90, 30]);
    expect(b.filters).toEqual({ section: null, share: null, state: 'stale', days: 90, grace: 30, sort: 'size', order: 'desc' });
    expect(ids(b)).toEqual([5, 1, 2, 6]); // not 3 (watched last week), not 4 (added last week)
    expect([b.total, b.nextOffset, b.totalBytes, b.estimated, b.missing]).toEqual([4, null, 169 * GB, 1, 0]);
    expect(b.generatedAt).toBe(new Date(S * 1000).toISOString());
    expect(b.items[0]).toEqual({
      id: hex(5), name: 'مسلسل راكد', kind: 'series', year: 2024, latestYear: 2026, section: { id: 2, name: 'المسلسلات', status: 'active' }, seasonCount: 2, episodeCount: 3,
      unit: 'folder', path: N('sa7-05/tv/مسلسل راكد'), share: 'sa7-05', bytes: 120 * GB, files: 10, sizeState: 'estimated', measuredAt: null,
      views: 0, lastViewAt: null, addedAt: at(45),
    });
    expect(b.items[2]).toMatchObject({ id: hex(2), kind: 'movie', seasonCount: null, episodeCount: null, unit: 'files', sizeState: 'measured', measuredAt: new Date((S - 3600) * 1000).toISOString(), views: 3, lastViewAt: at(200), addedAt: at(500) });
    expect(b.items[3]).toMatchObject({ id: hex(6), section: { id: 3, name: 'أفلام قديمة', status: 'hidden' }, share: 'sa7-08', sizeState: 'partial' });
  });

  it('the total is of every page, not of the one shown', async () => {
    library();
    const first = await list('?limit=2');
    expect([ids(first), first.total, first.nextOffset, first.totalBytes]).toEqual([[5, 1], 4, 2, 169 * GB]);
    const second = await list('?limit=2&offset=2');
    expect([ids(second), second.nextOffset, second.totalBytes]).toEqual([[2, 6], null, 169 * GB]);
    expect((await list('?limit=5000')).items).toHaveLength(4);
  });

  it('a page is 50 titles unless asked, and never more than 200', async () => {
    for (let i = 100; i < 310; i += 1) title(i, { bytes: i });
    const b = await list();
    expect([b.items.length, b.total, b.nextOffset]).toEqual([50, 210, 50]);
    const big = await list('?limit=5000');
    expect([big.items.length, big.nextOffset]).toEqual([200, 200]);
    expect((await list('?limit=5000&offset=200')).items).toHaveLength(10);
  });

  it('the kinds of stale: never watched; watched and left; both; or every title', async () => {
    library();
    expect(ids(await list('?state=never'))).toEqual([5, 1, 6]);
    expect(ids(await list('?state=older'))).toEqual([2]);
    expect(ids(await list('?state=stale'))).toEqual([5, 1, 2, 6]);
    expect(ids(await list('?state=all'))).toEqual([5, 1, 3, 2, 6]);
    // the owner's own number of days
    expect(ids(await list('?state=older&days=5'))).toEqual([3, 2]);
    expect(ids(await list('?state=older&days=7'))).toEqual([2]); // watched exactly 7 days ago: not "more than"
    expect(ids(await list('?state=older&days=300'))).toEqual([]);
    expect(ids(await list('?state=stale&days=6'))).toEqual([5, 1, 3, 2, 6]);
    expect(ids(await list('?state=stale&days=7'))).toEqual([5, 1, 2, 6]); // the same edge, with the never watched beside it
    expect((await list('?state=all')).totalBytes).toBe(199 * GB);
  });

  it('the grace of what was just added: the owner\'s number of days, or none', async () => {
    library();
    // with no grace nothing is left out for its date, not even a title dated tomorrow (a clock that was wrong)
    title(9, { name: 'من الغد', bytes: 2 * GB, added: -1 });
    expect(ids(await list('?grace=0'))).toEqual([5, 4, 1, 2, 9, 6]);
    db.prepare('DELETE FROM titles WHERE id = 9').run();
    expect(ids(await list('?grace=0'))).toEqual([5, 4, 1, 2, 6]);
    expect(ids(await list('?grace=7'))).toEqual([5, 4, 1, 2, 6]); // added exactly 7 days ago: its grace is over
    expect(ids(await list('?grace=8'))).toEqual([5, 1, 2, 6]);
    expect(ids(await list('?grace=45'))).toEqual([5, 1, 2, 6]);
    expect(ids(await list('?grace=46'))).toEqual([1, 2, 6]);
    expect(ids(await list('?grace=450'))).toEqual([2]);
  });

  it('one library, or one share of the NAS (in any capitals)', async () => {
    library();
    expect(ids(await list('?section=1'))).toEqual([1, 2]);
    expect(ids(await list('?section=2'))).toEqual([5]);
    expect((await list('?section=1')).totalBytes).toBe(48 * GB);
    expect(ids(await list('?share=sa7-02'))).toEqual([1, 2]);
    expect(ids(await list('?share=SA7-08'))).toEqual([6]);
    expect((await list('?share=SA7-08')).filters.share).toBe('sa7-08');
    expect(ids(await list('?share=sa7-02&section=2'))).toEqual([]);
    expect(ids(await list('?section=99'))).toEqual([]);
  });

  it('other orders: the stalest first, the fewest viewings, the oldest additions, the name', async () => {
    library();
    expect(ids(await list('?state=all&sort=last'))).toEqual([5, 1, 6, 2, 3]); // never watched before every date, the largest of them first
    expect(ids(await list('?state=all&sort=last&order=desc'))).toEqual([3, 2, 5, 1, 6]);
    expect(ids(await list('?state=all&sort=views'))).toEqual([3, 2, 5, 1, 6]);
    expect(ids(await list('?state=all&sort=views&order=asc'))).toEqual([5, 1, 6, 2, 3]);
    expect(ids(await list('?state=all&sort=added&order=asc&grace=0'))).toEqual([2, 1, 3, 6, 5, 4]);
    expect(ids(await list('?state=all&sort=name&grace=0'))).toEqual([4, 6, 2, 1, 3, 5]);
    expect(ids(await list('?sort=size&order=asc'))).toEqual([6, 2, 1, 5]);
    expect((await list('?sort=name')).filters).toMatchObject({ sort: 'name', order: 'asc' });
  });

  it('the fewest viewings is by their count, not by when the last one was', async () => {
    title(1, { bytes: GB, views: [50, 300] });
    title(2, { bytes: GB, views: [2, 1] });
    title(3, { bytes: GB });
    expect(ids(await list('?state=all&sort=views&order=asc'))).toEqual([3, 2, 1]);
    expect(ids(await list('?state=all&sort=views'))).toEqual([1, 2, 3]);
  });

  it('what is not found on the NAS is said so, and takes no room in the total', async () => {
    library();
    title(7, { name: 'المحذوف', bytes: 0, state: 'missing' });
    const b = await list();
    expect([ids(b), b.totalBytes, b.missing]).toEqual([[5, 1, 2, 6, 7], 169 * GB, 1]);
    expect(b.items[4]).toMatchObject({ sizeState: 'missing', bytes: 0 });
  });

  it('says since when viewings are counted: the first one the portal ever counted', async () => {
    expect((await list()).viewsSince).toBeNull();
    library();
    expect((await list()).viewsSince).toBe(at(300));
    recordView(db, { titleJf: hex(1), episodeJf: null, client: 'c', device: 'android', route: 'a', nowS: S });
    const b = await list('?state=all');
    expect(b.items.find((x: { id: string }) => x.id === hex(1))).toMatchObject({ views: 1, lastViewAt: at(0) });
    expect(ids(await list())).toEqual([5, 2, 6]);
  });

  it('what the lists can be narrowed to: the libraries in the owner\'s order and the shares, with what each holds', async () => {
    library();
    const b = await list('?section=1');
    expect(b.sections).toEqual([
      { id: 2, name: 'المسلسلات', status: 'active', titles: 1, bytes: 120 * GB },
      { id: 1, name: 'الأفلام العربية', status: 'active', titles: 4, bytes: 128 * GB },
      { id: 3, name: 'أفلام قديمة', status: 'hidden', titles: 1, bytes: 1 * GB },
    ]);
    expect(b.shares).toEqual([{ share: 'sa7-02', titles: 4, bytes: 128 * GB }, { share: 'sa7-05', titles: 1, bytes: 120 * GB }, { share: 'sa7-08', titles: 1, bytes: 1 * GB }]);
  });

  it('where the sizes come from: how many are measured, the last run; nothing runs without the meter', async () => {
    library();
    db.prepare("INSERT INTO size_runs (source, status, started_at, finished_at, titles_total, titles_done, bytes, message) VALUES ('nightly', 'ok', ?, ?, 6, 6, 77, NULL), ('admin', 'partial', ?, ?, 6, 4, 55, 'x')").run(S - 9000, S - 8000, S - 600, S - 500);
    const sizes = (await list()).sizes;
    expect(sizes).toEqual({
      available: false,
      counts: { estimated: 1, measured: 4, partial: 1, missing: 0 },
      running: null,
      last: { runId: 2, source: 'admin', status: 'partial', startedAt: new Date((S - 600) * 1000).toISOString(), finishedAt: new Date((S - 500) * 1000).toISOString(), total: 6, done: 4, bytes: 55, message: 'x' },
    });
    expect((await get('/api/admin/stale/sizes')).json()).toEqual(sizes);
    const post = await app.inject({ method: 'POST', url: '/api/admin/stale/sizes', remoteAddress: '127.0.0.1', headers: { cookie, 'x-sa7-admin': '1' }, payload: {} });
    expect([post.statusCode, post.json().error.message]).toEqual([409, 'قياس الأحجام غير مفعّل في هذا التشغيل.']);
  });

  it.each(['?state=old', '?days=0', '?days=3651', '?days=x', '?grace=-1', '?grace=3651', '?sort=path', '?order=up', '?section=0', '?share=a/b', '?share=..%5Cx', '?limit=0', '?offset=-1', '?foo=1'])(
    '422 for %s', async (q) => {
      const r = await get(`/api/admin/stale${q}`);
      expect([r.statusCode, r.json().error.code]).toEqual([422, 'VALIDATION']);
    });

  it('offers nothing that changes anything: no route under it deletes, moves or renames', async () => {
    for (const method of ['DELETE', 'PUT', 'PATCH'] as const) {
      for (const url of ['/api/admin/stale', `/api/admin/stale/${hex(1)}`, '/api/admin/stale/duplicates', '/api/admin/stale/sizes']) {
        const r = await app.inject({ method, url, remoteAddress: '127.0.0.1', headers: { cookie, 'x-sa7-admin': '1' }, payload: {} });
        expect(r.statusCode, `${method} ${url}`).toBe(404);
      }
    }
  });
});

describe('with the meter: "تحديث الأحجام"', () => {
  /** A NAS that answers when let: one film of 5 GB (the catalogue says 4). */
  function withMeter() {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const meter = new SizeMeter({
      db, nasHost: HOST, now: () => NOW,
      list: async () => [],
      size: async () => {
        await gate;
        return 5 * GB;
      },
    });
    return { meter, release };
  }
  const post = (payload: unknown = {}, headers: Record<string, string> = { cookie, 'x-sa7-admin': '1' }) =>
    app.inject({ method: 'POST', url: '/api/admin/stale/sizes', remoteAddress: '127.0.0.1', headers, payload: payload as object });

  it('the page opens with estimates from the catalogue before any measure; the button measures, once at a time', async () => {
    await app.close();
    const { meter, release } = withMeter();
    await start({ stale: { meter } });
    title(1, { name: 'فيلم', bytes: null, files: [[N('sa7-02/الافلام/فيلم.mkv'), 4 * GB]] });
    let b = await list();
    expect(b.items).toHaveLength(1);
    expect(b.items[0]).toMatchObject({ bytes: 4 * GB, sizeState: 'estimated', measuredAt: null, path: N('sa7-02/الافلام/فيلم.mkv'), share: 'sa7-02', unit: 'files', files: 1 });
    expect(b.sizes).toMatchObject({ available: true, counts: { estimated: 1, measured: 0 }, running: null, last: null });

    const r = await post();
    expect([r.statusCode, r.json()]).toEqual([202, { runId: 1 }]);
    const again = await post();
    expect([again.statusCode, again.json().error.message]).toEqual([409, 'قياس الأحجام جارٍ الآن، انتظر انتهاءه.']);
    // while it goes: it is the one running, not "the last run"
    expect((await get('/api/admin/stale/sizes')).json()).toMatchObject({ running: { runId: 1, startedAt: new Date(S * 1000).toISOString(), total: 1, done: 0 }, last: null });

    release();
    await new Promise((res) => setTimeout(res, 20));
    b = await list();
    expect(b.items[0]).toMatchObject({ bytes: 5 * GB, sizeState: 'measured', measuredAt: new Date(S * 1000).toISOString() });
    expect(b.sizes).toMatchObject({ counts: { estimated: 0, measured: 1 }, running: null, last: { runId: 1, source: 'admin', status: 'ok', total: 1, done: 1, bytes: 5 * GB, message: null } });
    expect((await post()).statusCode, 'and it can be asked again').toBe(202);
    release();
  });

  it('asked like every change in /admin: with the session and the header, and with nothing in its body', async () => {
    await app.close();
    const { meter, release } = withMeter();
    await start({ stale: { meter } });
    expect((await post({}, { cookie })).statusCode).toBe(403);
    expect((await post({}, { 'x-sa7-admin': '1' })).statusCode).toBe(401);
    expect((await post({ titles: [1] })).statusCode).toBe(422);
    expect(db.prepare('SELECT count(*) AS n FROM size_runs').get()).toEqual({ n: 0 });
    release();
  });
});

describe('GET /api/admin/stale/duplicates', () => {
  const dups = async (q = '') => (await get(`/api/admin/stale/duplicates${q}`)).json();
  const names = (b: { groups: { name: string; reason: string; copies: { id: string }[] }[] }) => b.groups.map((g) => [g.name, g.reason, g.copies.map((c) => Number.parseInt(c.id.slice(1), 16))]);

  it('two films with the same TMDB number are one work, whatever their names and libraries: each copy with its size, path and viewings, the largest first', async () => {
    title(1, { name: 'الرسالة', tmdb: '12345', bytes: 4 * GB, year: 1976, quality: '720p', views: [9, 3] });
    title(2, { name: 'The Message', tmdb: '12345', bytes: 12 * GB, year: 1976, quality: '1080p', section: 3, path: N('sa7-08/old/The Message.mkv') });
    title(3, { name: 'فيلم آخر', tmdb: '777', bytes: 2 * GB });
    const b = await dups();
    expect(b.groups).toEqual([{
      kind: 'movie', name: 'الرسالة', reason: 'tmdb', parts: false, tmdbId: '12345', totalBytes: 16 * GB, extraBytes: 4 * GB,
      copies: [
        { id: hex(2), name: 'The Message', year: 1976, latestYear: 1976, section: { id: 3, name: 'أفلام قديمة', status: 'hidden' }, quality: '1080p', unit: 'files', path: N('sa7-08/old/The Message.mkv'), share: 'sa7-08',
          bytes: 12 * GB, files: 1, sizeState: 'measured', seasonCount: null, episodeCount: null, sharedEpisodes: null, views: 0, lastViewAt: null, addedAt: at(400) },
        { id: hex(1), name: 'الرسالة', year: 1976, latestYear: 1976, section: { id: 1, name: 'الأفلام العربية', status: 'active' }, quality: '720p', unit: 'files', path: N('sa7-02/الافلام/الرسالة.mkv'), share: 'sa7-02',
          bytes: 4 * GB, files: 1, sizeState: 'measured', seasonCount: null, episodeCount: null, sharedEpisodes: null, views: 9, lastViewAt: at(3), addedAt: at(400) },
      ],
    }]);
    expect([b.total, b.extraBytes, b.partsGroups]).toEqual([1, 4 * GB, 0]);
  });

  it('the same name as people read it: films of the same year only; a name that is only digits says nothing; a film is not a series', async () => {
    title(1, { name: 'عائلة زيزي', year: 1963, bytes: 3 * GB });
    title(2, { name: 'عائلـة  زيزى', year: 1963, bytes: 1 * GB }); // tatweel, two spaces, the other ya
    title(3, { name: 'الطبيب', year: 2019, bytes: 2 * GB });
    title(4, { name: 'الطبيب', year: 2026, bytes: 2 * GB }); // another film of that name
    title(5, { name: '2012', year: 2009, bytes: 5 * GB });
    title(6, { name: '2012', year: 2009, bytes: 5 * GB });
    title(7, { name: 'الهيبة', year: 2017, bytes: 9 * GB });
    title(8, { kind: 'series', name: 'الهيبة', year: 2017, bytes: 90 * GB, episodes: [[1, 1]] });
    title(9, { name: 'بلا سنة', bytes: 1 * GB });
    title(10, { name: 'بلا سنة', bytes: 2 * GB });
    title(11, { name: 'ب', bytes: 1 * GB });
    title(12, { name: 'ب', bytes: 1 * GB });
    // (both free one gigabyte: by name then)
    expect(names(await dups())).toEqual([['بلا سنة', 'name', [10, 9]], ['عائلة زيزي', 'name', [1, 2]]]);
  });

  it('a film and a series are never one work: not by a number (films and series are numbered apart at TMDB), not by a name', async () => {
    title(1, { name: 'النهاية', year: 2020, tmdb: '50', bytes: 4 * GB });
    title(2, { kind: 'series', name: 'نهاية أخرى', tmdb: '50', bytes: 40 * GB, episodes: [[1, 1]] });
    title(3, { name: 'الهيبة', bytes: 9 * GB }); // a film with no year, and a series of that name
    title(4, { kind: 'series', name: 'الهيبة', year: 2017, bytes: 90 * GB, episodes: [[1, 1]] });
    expect((await dups()).groups).toEqual([]);
  });

  it('two series of one name are one work whatever year each carries (a part in each year folder)', async () => {
    title(1, { kind: 'series', name: 'ليالي الحصن', year: 2024, bytes: 30 * GB, episodes: [[1, 1]] });
    title(2, { kind: 'series', name: 'ليالي الحصن', year: 2026, bytes: 35 * GB, episodes: [[1, 1]] });
    expect(names(await dups())).toEqual([['ليالي الحصن', 'name', [2, 1]]]);
  });

  it('a copy that shares its number with one and its name with another joins the three', async () => {
    title(1, { name: 'أ أ', year: 2000, tmdb: '1', bytes: 3 * GB });
    title(2, { name: 'ب ب', year: 2000, tmdb: '2', bytes: 2 * GB });
    title(3, { name: 'ب ب', year: 2000, tmdb: '1', bytes: 1 * GB });
    expect(names(await dups())).toEqual([['أ أ', 'tmdb', [1, 2, 3]]]);
  });

  it('joined by either: a third copy that shares only the name is of the same work', async () => {
    title(1, { name: 'الرسالة', year: 1976, tmdb: '12345', bytes: 4 * GB });
    title(2, { name: 'The Message', year: 1976, tmdb: '12345', bytes: 12 * GB });
    title(3, { name: 'The Message', year: 1976, bytes: 7 * GB });
    const b = await dups();
    expect(names(b)).toEqual([['الرسالة', 'tmdb', [2, 3, 1]]]);
    expect([b.groups[0].totalBytes, b.groups[0].extraBytes]).toEqual([23 * GB, 11 * GB]);
  });

  it('a film Jellyfin holds as several versions is there several times by itself: its files are the copies', async () => {
    title(1, { name: 'فيلم بنسختين', year: 2020, bytes: 14 * GB, path: N('sa7-02/الافلام/فيلم بنسختين'), views: [5, 10],
      files: [[N('sa7-02/الافلام/فيلم بنسختين/a 720p.mp4'), 2 * GB], [N('sa7-02/الافلام/فيلم بنسختين/b 1080p.mkv'), 12 * GB]] });
    title(2, { name: 'فيلم بملف واحد', bytes: 3 * GB, files: [[N('sa7-02/الافلام/واحد.mkv'), 3 * GB]] });
    const b = await dups();
    expect(b.groups).toHaveLength(1);
    expect(b.groups[0]).toMatchObject({ kind: 'movie', name: 'فيلم بنسختين', reason: 'versions', parts: false, totalBytes: 14 * GB, extraBytes: 2 * GB });
    expect(b.groups[0].copies.map((c: { path: string; bytes: number; quality: string; views: number; files: number; unit: string }) => [c.path, c.bytes, c.quality, c.views, c.files, c.unit])).toEqual([
      [N('sa7-02/الافلام/فيلم بنسختين/b 1080p.mkv'), 12 * GB, '1080p', 5, 1, 'files'],
      [N('sa7-02/الافلام/فيلم بنسختين/a 720p.mp4'), 2 * GB, '720p', 5, 1, 'files'],
    ]);
  });

  it('series: copies that share episodes are shown with how many; copies that share none are most likely parts, come last and are not counted', async () => {
    // the same series in two libraries: 3 of its 4 episodes are in the other copy too
    title(1, { kind: 'series', name: 'باب الحارة', tmdb: '50', bytes: 60 * GB, episodes: [[1, 1], [1, 2], [1, 3], [2, 1]], views: [40, 1] });
    title(2, { kind: 'series', name: 'باب الحارة', tmdb: '50', bytes: 20 * GB, path: N('sa7-08/tv/باب الحارة'), episodes: [[1, 1], [1, 2], [1, 3]] });
    // one series in two year folders (T058c rule 2): a season in each
    title(3, { kind: 'series', name: 'ليالي الحصن', tmdb: '60', year: 2024, bytes: 30 * GB, path: N('sa7-05/tv/2024/ليالي الحصن'), episodes: [[1, 1], [1, 2]] });
    title(4, { kind: 'series', name: 'ليالي الحصن', tmdb: '60', year: 2024, latest: 2026, bytes: 35 * GB, path: N('sa7-05/tv/2026/ليالي الحصن'), episodes: [[2, 1], [2, 2]] });
    // episodes with no number are never "the same episode"
    title(5, { kind: 'series', name: 'بلا أرقام', bytes: 5 * GB, episodes: [[1, null]] });
    title(6, { kind: 'series', name: 'بلا أرقام', bytes: 6 * GB, episodes: [[1, null]] });
    const b = await dups();
    expect(names(b)).toEqual([['باب الحارة', 'tmdb', [1, 2]], ['ليالي الحصن', 'tmdb', [4, 3]], ['بلا أرقام', 'name', [6, 5]]]);
    expect(b.groups.map((g: { parts: boolean; extraBytes: number; copies: { sharedEpisodes: number; episodeCount: number; seasonCount: number }[] }) => [g.parts, g.extraBytes / GB, g.copies.map((c) => [c.sharedEpisodes, c.episodeCount, c.seasonCount])])).toEqual([
      [false, 20, [[3, 4, 2], [3, 3, 1]]],
      [true, 30, [[0, 2, 1], [0, 2, 1]]],
      [true, 5, [[0, 1, 1], [0, 1, 1]]],
    ]);
    expect([b.total, b.extraBytes, b.partsGroups]).toEqual([3, 20 * GB, 2]);
    expect(b.groups[1].copies[0]).toMatchObject({ year: 2024, latestYear: 2026, path: N('sa7-05/tv/2026/ليالي الحصن') });
  });

  it('what frees the most comes first; one library or one share: the works that have a copy there', async () => {
    title(1, { name: 'أ', year: 2000, tmdb: '1', bytes: 1 * GB });
    title(2, { name: 'أ أ', year: 2000, tmdb: '1', bytes: 2 * GB });
    title(3, { name: 'ب ب', year: 2001, tmdb: '2', bytes: 9 * GB, section: 3, path: N('sa7-08/old/ب.mkv') });
    title(4, { name: 'ب', year: 2001, tmdb: '2', bytes: 8 * GB });
    title(5, { name: 'ج ج', year: 2002, tmdb: '3', bytes: 8 * GB, section: 3, path: N('sa7-08/old/ج.mkv') });
    title(6, { name: 'ج ج ج', year: 2002, tmdb: '3', bytes: 8 * GB, section: 3, path: N('sa7-08/old/ج2.mkv') });
    expect(names(await dups()).map((g) => g[0])).toEqual(['ب ب', 'ج ج', 'أ']);
    expect(names(await dups('?section=1')).map((g) => g[0])).toEqual(['ب ب', 'أ']);
    expect(names(await dups('?share=SA7-08')).map((g) => g[0])).toEqual(['ب ب', 'ج ج']);
    const one = await dups('?section=3&share=sa7-02');
    expect([one.groups, one.total, one.extraBytes, one.filters]).toEqual([[], 0, 0, { section: 3, share: 'sa7-02' }]);
    expect((await dups('?section=1')).extraBytes).toBe(9 * GB);
    expect((await get('/api/admin/stale/duplicates?state=never')).statusCode).toBe(422);
  });

  it('a copy that has no size yet (nothing of it on the NAS) is shown without one', async () => {
    title(1, { name: 'س', year: 2000, tmdb: '9', bytes: 4 * GB });
    title(2, { name: 'ص', year: 2000, tmdb: '9', bytes: null });
    const g = duplicateGroups(db).groups[0];
    expect(g?.copies.map((c) => [c.bytes, c.path, c.sizeState, c.unit])).toEqual([[4 * GB, N('sa7-02/الافلام/س.mkv'), 'measured', 'files'], [null, null, null, null]]);
    expect([g?.totalBytes, g?.extraBytes]).toEqual([4 * GB, 0]);
  });

  it('carries the same choices, the sizes and since when viewings are counted', async () => {
    title(1, { name: 'أ', bytes: GB, views: [1, 2, 50] });
    const b = await dups();
    expect(b.viewsSince).toBe(at(50));
    expect(b.sections.map((s: { id: number }) => s.id)).toEqual([1]);
    expect(b.shares).toEqual([{ share: 'sa7-02', titles: 1, bytes: GB }]);
    expect(b.sizes).toMatchObject({ available: false, counts: { measured: 1 } });
  });
});
