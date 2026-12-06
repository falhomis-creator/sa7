import { describe, expect, it } from 'vitest';
import { DEVICE_ID, JellyfinClient, JellyfinError, parseTranscodingUrl } from '../../src/jellyfin/client.js';

const TOKEN = 'f00dfeedf00dfeedf00dfeedf00dfeed';
const ADMIN = 'deadbeefdeadbeefdeadbeefdeadbeef';
const USER = '0123456789abcdef0123456789abcdef';

interface Call {
  url: URL;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A fake Jellyfin: answers from a list, in order, and records every request. */
function fake(...answers: (Response | Error | ((c: Call) => Response))[]) {
  const calls: Call[] = [];
  const impl = (async (input: URL | string, init: RequestInit = {}) => {
    const call: Call = {
      url: new URL(String(input)),
      method: init.method ?? 'GET',
      headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    const a = answers.shift() ?? new Response('{}');
    if (a instanceof Error) throw a;
    return typeof a === 'function' ? a(call) : a;
  }) as typeof fetch;
  return { calls, impl };
}
const json = (v: unknown, status = 200): Response => new Response(JSON.stringify(v), { status });
const netError = (code: string): Error => Object.assign(new TypeError('fetch failed'), { cause: { code } });

const client = (f: typeof fetch, over: Partial<ConstructorParameters<typeof JellyfinClient>[0]> = {}): JellyfinClient =>
  new JellyfinClient({ url: 'http://127.0.0.1:8096', token: TOKEN, userId: USER, adminKey: ADMIN, version: 'abc1234', retryDelayMs: 1, fetch: f, ...over });

describe('authentication', () => {
  it('sends the token in the header only, in the format that passed gate R7', async () => {
    const f = fake(json({ Items: [] }));
    await client(f.impl).views();
    const c = f.calls[0] as Call;
    expect(c.headers.Authorization).toBe(
      `MediaBrowser Client="Sa7Portal", Device="Sa7Server", DeviceId="${DEVICE_ID}", Version="abc1234", Token="${TOKEN}"`,
    );
    expect(c.url.href).not.toContain(TOKEN);
    expect(c.url.searchParams.get('userId')).toBe(USER);
  });

  it('uses the admin key only for admin calls', async () => {
    const f = fake(new Response(null, { status: 204 }), json([]));
    const jf = client(f.impl);
    await jf.refreshLibrary();
    await jf.libraryScanTask();
    for (const c of f.calls) expect(c.headers.Authorization).toContain(`Token="${ADMIN}"`);
  });

  it('addLibraryPath (ق-05): one POST with the admin key, no scan asked, never sent twice', async () => {
    const f = fake(new Response(null, { status: 204 }));
    await client(f.impl).addLibraryPath('المسلسلات الهندية', '\\\\192.168.50.233\\sa7-04\\مسلسلات\\2027');
    expect(f.calls).toHaveLength(1);
    const c = f.calls[0] as Call;
    expect([c.method, c.url.pathname, c.url.search]).toEqual(['POST', '/Library/VirtualFolders/Paths', '?refreshLibrary=false']);
    expect(c.body).toEqual({ Name: 'المسلسلات الهندية', PathInfo: { Path: '\\\\192.168.50.233\\sa7-04\\مسلسلات\\2027' } });
    expect(c.headers.Authorization).toContain(`Token="${ADMIN}"`);
    // a POST is not repeated after a network error or a 503: the folder may have been added
    for (const answer of [netError('ECONNRESET'), json({}, 503)]) {
      const g = fake(answer, new Response(null, { status: 204 }));
      await expect(client(g.impl).addLibraryPath('أ', '\\\\h\\s\\a')).rejects.toBeInstanceOf(JellyfinError);
      expect(g.calls).toHaveLength(1);
    }
    await expect(client(fake().impl, { adminKey: null }).addLibraryPath('أ', 'x')).rejects.toMatchObject({ kind: 'no_admin_key' });
  });

  it('canReadFolder (ق-05): 204 yes; 404 or another refusal of the path no; Jellyfin down or the key refused is an error', async () => {
    const yes = fake(new Response(null, { status: 204 }));
    expect(await client(yes.impl).canReadFolder('\\\\h\\s\\a')).toBe(true);
    const c = yes.calls[0] as Call;
    expect([c.method, c.url.pathname]).toEqual(['POST', '/Environment/ValidatePath']);
    expect(c.body).toEqual({ Path: '\\\\h\\s\\a', IsFile: false, ValidateWritable: false });
    expect(c.headers.Authorization).toContain(`Token="${ADMIN}"`);
    expect(await client(fake(json({}, 404)).impl).canReadFolder('x')).toBe(false);
    expect(await client(fake(json({}, 500)).impl).canReadFolder('x')).toBe(false);
    await expect(client(fake(json({}, 401)).impl).canReadFolder('x')).rejects.toMatchObject({ kind: 'auth' });
    await expect(client(fake(netError('ECONNREFUSED')).impl).canReadFolder('x')).rejects.toMatchObject({ kind: 'unreachable' });
  });

  it('reportPathChanged (ق-05.14): POST /Library/Media/Updated with the folder, the admin key, once', async () => {
    const f = fake(new Response(null, { status: 204 }));
    await client(f.impl).reportPathChanged('\\\\192.168.50.233\\sa7-08\\المسلسلات العربية\\2026');
    expect(f.calls).toHaveLength(1);
    const c = f.calls[0] as Call;
    expect([c.method, c.url.pathname, c.url.search]).toEqual(['POST', '/Library/Media/Updated', '']);
    expect(c.body).toEqual({ Updates: [{ Path: '\\\\192.168.50.233\\sa7-08\\المسلسلات العربية\\2026', UpdateType: 'Created' }] });
    expect(c.headers.Authorization).toContain(`Token="${ADMIN}"`);
    await expect(client(fake(json({}, 401)).impl).reportPathChanged('x')).rejects.toMatchObject({ kind: 'auth' });
    await expect(client(fake().impl, { adminKey: null }).reportPathChanged('x')).rejects.toMatchObject({ kind: 'no_admin_key' });
  });

  it('remoteSearch (ق-07): asks the TMDB provider of Jellyfin alone, about that item, with the admin key; by name and year, or by the TMDB number', async () => {
    const f = fake(json([{ Name: 'تحت الأرض', ProviderIds: { Tmdb: '222' }, ProductionYear: 2026 }]), json(null), json({ not: 'a list' }));
    const jf = client(f.impl);
    expect(await jf.remoteSearch('Series', 'abc', { name: 'تحت الأرض', year: 2026 })).toEqual([{ Name: 'تحت الأرض', ProviderIds: { Tmdb: '222' }, ProductionYear: 2026 }]);
    const c = f.calls[0] as Call;
    expect([c.method, c.url.pathname, c.url.search]).toEqual(['POST', '/Items/RemoteSearch/Series', '']);
    expect(c.body).toEqual({ SearchInfo: { Name: 'تحت الأرض', Year: 2026, ProviderIds: {} }, ItemId: 'abc', SearchProviderName: 'TheMovieDb', IncludeDisabledProviders: true });
    expect(c.headers.Authorization).toContain(`Token="${ADMIN}"`);
    // by number: no name, no year; an answer that is no list is "nothing found"
    expect(await jf.remoteSearch('Movie', 'abc', { tmdbId: '900' })).toEqual([]);
    expect([(f.calls[1] as Call).url.pathname, (f.calls[1] as Call).body]).toEqual(['/Items/RemoteSearch/Movie', { SearchInfo: { ProviderIds: { Tmdb: '900' } }, ItemId: 'abc', SearchProviderName: 'TheMovieDb', IncludeDisabledProviders: true }]);
    expect(await jf.remoteSearch('Series', 'abc', { name: 'x' })).toEqual([]);
    await expect(client(fake().impl, { adminKey: null }).remoteSearch('Series', 'abc', { name: 'x' })).rejects.toMatchObject({ kind: 'no_admin_key' });
  });

  it('applyRemoteMatch (ق-07): one POST to /Items/RemoteSearch/Apply/{id} that replaces the pictures, never sent twice', async () => {
    const f = fake(new Response(null, { status: 204 }));
    await client(f.impl).applyRemoteMatch('abc', { tmdbId: '222', name: 'تحت الأرض', year: 2026 });
    expect(f.calls).toHaveLength(1);
    const c = f.calls[0] as Call;
    expect([c.method, c.url.pathname, c.url.search]).toEqual(['POST', '/Items/RemoteSearch/Apply/abc', '?replaceAllImages=true']);
    expect(c.body).toEqual({ Name: 'تحت الأرض', ProductionYear: 2026, ProviderIds: { Tmdb: '222' }, SearchProviderName: 'TheMovieDb' });
    expect(c.headers.Authorization).toContain(`Token="${ADMIN}"`);
    // with no name and no year, only the identity
    const bare = fake(new Response(null, { status: 204 }));
    await client(bare.impl).applyRemoteMatch('abc', { tmdbId: '222', name: null, year: null });
    expect((bare.calls[0] as Call).body).toEqual({ ProviderIds: { Tmdb: '222' }, SearchProviderName: 'TheMovieDb' });
    // a gateway error is not tried again: the identity may already be on the item
    const bad = fake(json({}, 502), new Response(null, { status: 204 }));
    await expect(client(bad.impl).applyRemoteMatch('abc', { tmdbId: '222' })).rejects.toMatchObject({ kind: 'http', status: 502 });
    expect(bad.calls).toHaveLength(1);
    await expect(client(fake().impl, { adminKey: null }).applyRemoteMatch('abc', { tmdbId: '222' })).rejects.toMatchObject({ kind: 'no_admin_key' });
  });

  it('itemAsAdmin (ق-07): one item with the fields asked for, read with the admin key; null when it is not there', async () => {
    const f = fake(json({ Items: [{ Id: 'abc', ProviderIds: { Tmdb: '111' } }] }), json({ Items: [] }));
    const jf = client(f.impl);
    expect(await jf.itemAsAdmin('abc', ['ProviderIds', 'Path'])).toEqual({ Id: 'abc', ProviderIds: { Tmdb: '111' } });
    const c = f.calls[0] as Call;
    expect([c.method, c.url.pathname]).toEqual(['GET', '/Items']);
    expect(c.url.searchParams.get('ids')).toBe('abc');
    expect(c.url.searchParams.get('fields')).toBe('ProviderIds,Path');
    expect(c.url.searchParams.get('userId'), 'not through the portal\'s user: the admin key sees every library').toBeNull();
    expect(c.headers.Authorization).toContain(`Token="${ADMIN}"`);
    expect(await jf.itemAsAdmin('gone', ['Path'])).toBeNull();
  });

  it('libraryMonitorDelay (ق-05.14): the seconds Jellyfin waits, from its configuration; anything odd is "it does not say"', async () => {
    const f = fake(json({ LibraryMonitorDelay: 60, ServerName: 'x' }));
    expect(await client(f.impl).libraryMonitorDelay()).toBe(60);
    const c = f.calls[0] as Call;
    expect([c.method, c.url.pathname]).toEqual(['GET', '/System/Configuration']);
    expect(c.headers.Authorization).toContain(`Token="${ADMIN}"`);
    expect(await client(fake(json({ LibraryMonitorDelay: 0 })).impl).libraryMonitorDelay()).toBe(0);
    for (const odd of [{}, { LibraryMonitorDelay: 'soon' }, { LibraryMonitorDelay: -5 }, { LibraryMonitorDelay: 999999 }, null]) {
      expect(await client(fake(json(odd)).impl).libraryMonitorDelay(), JSON.stringify(odd)).toBeNull();
    }
  });

  it('refuses admin calls without an admin key, before sending anything', async () => {
    const f = fake();
    const jf = client(f.impl, { adminKey: null });
    expect(jf.hasAdminKey).toBe(false);
    await expect(jf.refreshLibrary()).rejects.toMatchObject({ kind: 'no_admin_key' });
    expect(f.calls).toHaveLength(0);
  });

  it('adminSeries (T058d): one read with the admin key, without the portal account; nothing without a key', async () => {
    const f = fake(json({ Items: [{ Id: 'a', Type: 'Series', Path: '\\\\nas\\x' }], TotalRecordCount: 1 }));
    expect(await client(f.impl).adminSeries('lib1', ['Path', 'Overview'])).toEqual([{ Id: 'a', Type: 'Series', Path: '\\\\nas\\x' }]);
    const c = f.calls[0] as Call;
    expect(c.headers.Authorization).toContain(`Token="${ADMIN}"`);
    expect(c.url.pathname).toBe('/Items');
    expect(c.url.searchParams.get('userId')).toBeNull();
    expect(Object.fromEntries(c.url.searchParams)).toMatchObject({ parentId: 'lib1', recursive: 'true', includeItemTypes: 'Series', fields: 'Path,Overview' });
    const g = fake();
    expect(await client(g.impl, { adminKey: null }).adminSeries('lib1', [])).toBeNull();
    expect(g.calls).toHaveLength(0);
  });

  it('refuses tokens that could break out of the header', () => {
    expect(() => client(fake().impl, { token: 'abc", Token="x' })).toThrow(/not allowed in a header/);
  });

  it('pings without a token', async () => {
    const f = fake(json({ Version: '12.4.0', ServerName: 'SAH-D' }));
    expect(await client(f.impl).ping()).toMatchObject({ Version: '12.4.0' });
    expect(f.calls[0]?.headers.Authorization).toBeUndefined();
  });
});

describe('errors', () => {
  it('maps a refused connection to "unreachable" after one retry, without the token in the message', async () => {
    const f = fake(netError('ECONNREFUSED'), netError('ECONNREFUSED'));
    const err = await client(f.impl).views().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JellyfinError);
    expect(err).toMatchObject({ kind: 'unreachable', isDown: true });
    expect((err as Error).message).toContain('ECONNREFUSED');
    expect((err as Error).message).not.toContain(TOKEN);
    expect(f.calls).toHaveLength(2);
  });

  it('succeeds when the retry works (Jellyfin restarting)', async () => {
    const f = fake(new Response('busy', { status: 503 }), json({ Items: [{ Id: 'a' }] }));
    expect(await client(f.impl).views()).toEqual([{ Id: 'a' }]);
  });

  it('does not retry requests that change something', async () => {
    const f = fake(netError('ECONNRESET'));
    await expect(client(f.impl).refreshLibrary()).rejects.toMatchObject({ kind: 'unreachable' });
    expect(f.calls).toHaveLength(1);
  });

  it('classifies HTTP answers', async () => {
    const jf = (r: Response) => client(fake(r).impl, { retries: 0 });
    await expect(jf(new Response('', { status: 401 })).views()).rejects.toMatchObject({ kind: 'auth', status: 401, isDown: false });
    await expect(jf(new Response('', { status: 404 })).item('x')).rejects.toMatchObject({ kind: 'not_found' });
    await expect(jf(new Response('oops', { status: 500 })).views()).rejects.toMatchObject({ kind: 'http', status: 500, detail: 'oops' });
    await expect(jf(new Response('<html>', { status: 200 })).views()).rejects.toMatchObject({ kind: 'bad_response' });
  });

  it('reports a timeout', async () => {
    const slow = ((_u: unknown, init: RequestInit) =>
      new Promise((_r, reject) => init.signal?.addEventListener('abort', () => reject(init.signal?.reason)))) as typeof fetch;
    await expect(client(slow, { timeoutMs: 20 }).views()).rejects.toMatchObject({ kind: 'timeout' });
  });

  it('passes the caller\'s own cancel through untouched', async () => {
    const slow = ((_u: unknown, init: RequestInit) =>
      new Promise((_r, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('stop', 'AbortError'))))) as typeof fetch;
    const ac = new AbortController();
    const p = client(slow).stream('/Videos/x/main.m3u8', { signal: ac.signal });
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('treats an encoding that is already gone as stopped', async () => {
    const f = fake(new Response('', { status: 404 }));
    await expect(client(f.impl).stopEncoding('ps1')).resolves.toBeUndefined();
    const c = f.calls[0] as Call;
    expect(c.method).toBe('DELETE');
    expect(c.url.pathname).toBe('/Videos/ActiveEncodings');
    expect(Object.fromEntries(c.url.searchParams)).toEqual({ deviceId: DEVICE_ID, playSessionId: 'ps1' });
  });
});

describe('paths', () => {
  const jf = client(fake().impl);
  it.each([
    ['//evil.example/x', 'single'],
    ['http://evil.example/x', 'single'],
    ['Videos/x', 'single'],
    ['/Videos/../System/Info', '"." or ".."'],
    ['/Videos/%2e%2e/System', '"." or ".."'],
    ['/Videos\\..\\System', 'single'],
  ])('refuses %s', (p, msg) => {
    expect(() => jf.resolve(p)).toThrow(msg);
  });
  it('accepts a normal path with a query', () => {
    expect(jf.resolve('/videos/abc/hls1/main/0.ts?runtimeTicks=0').href).toBe('http://127.0.0.1:8096/videos/abc/hls1/main/0.ts?runtimeTicks=0');
  });
});

describe('catalogue', () => {
  it('walks all pages, oldest first, until a short page', async () => {
    const page = (n: number, from: number) => json({ Items: Array.from({ length: n }, (_, i) => ({ Id: String(from + i) })), TotalRecordCount: 5 });
    const f = fake(page(2, 0), page(2, 2), page(1, 4));
    const seen: string[] = [];
    for await (const batch of client(f.impl).pages({ parentId: 'lib', recursive: true, includeItemTypes: ['Movie', 'Series'], fields: ['Path', 'MediaSources'] }, 2)) {
      seen.push(...batch.map((b) => b.Id as string));
    }
    expect(seen).toEqual(['0', '1', '2', '3', '4']);
    expect(f.calls.map((c) => c.url.searchParams.get('startIndex'))).toEqual(['0', '2', '4']);
    expect(Object.fromEntries((f.calls[0] as Call).url.searchParams)).toMatchObject({
      parentId: 'lib',
      recursive: 'true',
      includeItemTypes: 'Movie,Series',
      fields: 'Path,MediaSources',
      sortBy: 'DateCreated,SortName',
      sortOrder: 'Ascending',
      limit: '2',
      enableUserData: 'false',
    });
  });

  it('stops on an empty library without yielding', async () => {
    const f = fake(json({ Items: [], TotalRecordCount: 0 }));
    const batches = [];
    for await (const b of client(f.impl).pages({ parentId: 'lib' })) batches.push(b);
    expect(batches).toEqual([]);
  });

  it('sends dates as ISO text for the incremental sync', async () => {
    const f = fake(json({ Items: [] }));
    await client(f.impl).items({ minDateLastSaved: new Date('2026-12-01T03:00:00Z') });
    expect(f.calls[0]?.url.searchParams.get('minDateLastSaved')).toBe('2026-12-01T03:00:00.000Z');
  });

  it('pages long series', async () => {
    const f = fake(json({ Items: [{ Id: 'e1' }, { Id: 'e2' }] }), json({ Items: [{ Id: 'e3' }] }));
    const eps = await client(f.impl).episodes('s1', ['MediaSources'], 2);
    expect(eps.map((e) => e.Id)).toEqual(['e1', 'e2', 'e3']);
    expect(f.calls[1]?.url.pathname).toBe('/Shows/s1/Episodes');
  });
});

describe('playback', () => {
  it('always asks for the picture to be copied, never re-encoded (constitution I)', async () => {
    const f = fake(json({ PlaySessionId: 'ps', MediaSources: [] }));
    await client(f.impl).playbackInfo('item1', { mediaSourceId: 'ms1', deviceProfile: { Name: 'x' }, audioStreamIndex: 2 });
    const c = f.calls[0] as Call;
    expect(c.method).toBe('POST');
    expect(c.url.pathname).toBe('/Items/item1/PlaybackInfo');
    expect(c.body).toMatchObject({
      UserId: USER,
      MediaSourceId: 'ms1',
      AudioStreamIndex: 2,
      AllowVideoStreamCopy: true,
      AllowAudioStreamCopy: false,
      DeviceProfile: { Name: 'x' },
    });
  });
});

describe('parseTranscodingUrl (decision a3)', () => {
  it('keeps path and parameters and drops every credential', () => {
    const r = parseTranscodingUrl({
      TranscodingUrl: `/videos/abc/master.m3u8?DeviceId=sa7&MediaSourceId=ms&PlaySessionId=ps&api_key=${TOKEN}&ApiKey=${TOKEN}&AudioCodec=aac&TranscodeReasons=ContainerNotSupported`,
    });
    expect(r?.path).toBe('/videos/abc/master.m3u8');
    expect(Object.fromEntries(r?.params ?? [])).toEqual({
      DeviceId: 'sa7',
      MediaSourceId: 'ms',
      PlaySessionId: 'ps',
      AudioCodec: 'aac',
      TranscodeReasons: 'ContainerNotSupported',
    });
    expect(r?.params.toString()).not.toContain(TOKEN);
  });
  it('refuses a URL on another host, and nothing in, nothing out', () => {
    expect(parseTranscodingUrl({ TranscodingUrl: 'http://evil.example/videos/a/master.m3u8' })).toBeNull();
    expect(parseTranscodingUrl({ TranscodingUrl: null })).toBeNull();
  });
});
