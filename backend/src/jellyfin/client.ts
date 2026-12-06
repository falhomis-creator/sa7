// T024 — Jellyfin client, built on the contract downloaded from the installed server
// (specs/001-sa7-portal/contracts/jellyfin-openapi.json, Jellyfin 12.4.0).
//
// Rules:
// - The token goes in the Authorization header only, never in a URL, a log line or an error
//   message (constitution III). The header format is the one that passed gate R7.
// - Two identities: the restricted "sa7-portal" account for everything subscribers trigger, and
//   the admin API key only for library scans and their progress (plan, "مفتاحا Jellyfin").
// - HLS paths are not in the 12.4 contract (R7): the client never builds them, it follows the
//   TranscodingUrl that PlaybackInfo returns (parseTranscodingUrl + stream()).
// - Errors carry a kind the callers can act on (unreachable, timeout, auth, ...): /api/health shows
//   "degraded", playback answers 503 JELLYFIN_DOWN, the sync keeps the last good catalogue.

import type {
  BaseItemDto,
  ItemsResult,
  MediaSourceInfo,
  PlaybackInfoResponse,
  PublicSystemInfo,
  RemoteSearchResult,
  TaskInfo,
  VirtualFolderInfo,
} from './types.js';

export const DEVICE_ID = 'sa7-portal-backend';

export type JellyfinErrorKind = 'unreachable' | 'timeout' | 'auth' | 'not_found' | 'http' | 'bad_response' | 'no_admin_key' | 'bad_path';

export class JellyfinError extends Error {
  readonly kind: JellyfinErrorKind;
  readonly status: number | null;
  /** First 200 characters of Jellyfin's answer, for the log only (never shown to subscribers). */
  readonly detail: string | null;
  constructor(kind: JellyfinErrorKind, message: string, status: number | null = null, detail: string | null = null) {
    super(message);
    this.name = 'JellyfinError';
    this.kind = kind;
    this.status = status;
    this.detail = detail;
  }
  /** Jellyfin is down or restarting (as opposed to a wrong request). */
  get isDown(): boolean {
    return this.kind === 'unreachable' || this.kind === 'timeout' || (this.kind === 'http' && (this.status ?? 0) >= 502);
  }
}

export interface JellyfinClientOptions {
  /** http://127.0.0.1:8096 */
  url: string;
  /** Token of the restricted sa7-portal account. */
  token: string;
  /** Id of the sa7-portal account (32 hex). */
  userId: string;
  /** Admin API key: library scans, and the series list that completes the portal account's (T058d). */
  adminKey?: string | null;
  /** Sent in the Authorization header (Version="..."): the build id. */
  version?: string;
  timeoutMs?: number;
  /** Extra tries for GET requests when Jellyfin is unreachable or answers 502-504. */
  retries?: number;
  retryDelayMs?: number;
  /** For tests. */
  fetch?: typeof fetch;
}

export interface ItemsQuery {
  parentId?: string;
  recursive?: boolean;
  includeItemTypes?: string[];
  fields?: string[];
  ids?: string[];
  startIndex?: number;
  limit?: number;
  /** Only items saved after this moment (incremental sync). */
  minDateLastSaved?: Date | string;
  sortBy?: string[];
  sortOrder?: 'Ascending' | 'Descending';
}

export interface PlaybackRequest {
  mediaSourceId?: string | null;
  startTimeTicks?: number;
  audioStreamIndex?: number | null;
  subtitleStreamIndex?: number | null;
  maxStreamingBitrate?: number;
  /** Built by playback/decide.ts (T038) and remux.ts (T043). */
  deviceProfile: unknown;
  enableDirectPlay?: boolean;
  enableDirectStream?: boolean;
  enableTranscoding?: boolean;
}

type Query = Record<string, string | number | boolean | Date | string[] | null | undefined>;

interface SendOptions {
  query?: Query;
  body?: unknown;
  admin?: boolean;
  auth?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
  headers?: Record<string, string>;
}

const HEADER_SAFE = /^[A-Za-z0-9._-]+$/;
const CREDENTIAL_PARAMS = new Set(['api_key', 'apikey', 'x-emby-token', 'x-mediabrowser-token', 'token']);

function toQuery(q: Query | undefined): string {
  if (!q) return '';
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null) continue;
    if (Array.isArray(v)) {
      if (v.length) sp.set(k, v.join(','));
    } else if (v instanceof Date) sp.set(k, v.toISOString());
    else sp.set(k, String(v));
  }
  const s = sp.toString();
  return s ? `?${s}` : '';
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Jellyfin's name for its TMDB provider (TmdbUtils.ProviderName). */
export const TMDB_PROVIDER = 'TheMovieDb';

export class JellyfinClient {
  readonly base: URL;
  readonly userId: string;
  private readonly token: string;
  private readonly adminKey: string | null;
  private readonly version: string;
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly retryDelayMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(o: JellyfinClientOptions) {
    this.base = new URL(o.url.replace(/\/+$/, '') + '/');
    if (this.base.protocol !== 'http:' && this.base.protocol !== 'https:') throw new Error('Jellyfin URL must be http(s)');
    for (const [name, v] of [['token', o.token], ['adminKey', o.adminKey ?? 'x'], ['version', o.version ?? 'dev']] as const) {
      // Values go inside a quoted header field: refuse anything that could break out of it.
      if (!HEADER_SAFE.test(v)) throw new Error(`Jellyfin ${name} contains characters not allowed in a header`);
    }
    this.token = o.token;
    this.adminKey = o.adminKey ?? null;
    this.userId = o.userId;
    this.version = o.version ?? 'dev';
    this.timeoutMs = o.timeoutMs ?? 15_000;
    this.retries = o.retries ?? 1;
    this.retryDelayMs = o.retryDelayMs ?? 500;
    this.fetchImpl = o.fetch ?? fetch;
  }

  get hasAdminKey(): boolean {
    return this.adminKey !== null;
  }

  /** The Authorization header for the portal account, or for the admin key. */
  authHeader(admin = false): string {
    const token = admin ? this.adminKey : this.token;
    if (token === null) throw new JellyfinError('no_admin_key', 'JELLYFIN_ADMIN_API_KEY is not set');
    return `MediaBrowser Client="Sa7Portal", Device="Sa7Server", DeviceId="${DEVICE_ID}", Version="${this.version}", Token="${token}"`;
  }

  /** Absolute URL on the Jellyfin server for a path such as "/Items?x=1"; refuses anything else. */
  resolve(pathAndQuery: string): URL {
    if (!pathAndQuery.startsWith('/') || pathAndQuery.startsWith('//') || pathAndQuery.includes('\\')) {
      throw new JellyfinError('bad_path', 'Jellyfin path must start with a single "/"');
    }
    // Checked on the raw text: URL parsing would silently fold "/Videos/../System" into "/System".
    const rawPath = pathAndQuery.split(/[?#]/, 1)[0] ?? '';
    if (rawPath.split('/').some((seg) => /^(\.|%2e){1,2}$/i.test(seg))) {
      throw new JellyfinError('bad_path', 'Jellyfin path contains "." or ".."');
    }
    const u = new URL(pathAndQuery.slice(1), this.base);
    if (u.origin !== this.base.origin || !u.pathname.startsWith(this.base.pathname)) {
      throw new JellyfinError('bad_path', 'Jellyfin path leaves the server');
    }
    return u;
  }

  private async send(method: string, path: string, o: SendOptions = {}): Promise<Response> {
    const url = this.resolve(path + toQuery(o.query));
    const label = `${method} ${url.pathname}`;
    const headers: Record<string, string> = { Accept: 'application/json', ...o.headers };
    if (o.auth !== false) headers.Authorization = this.authHeader(o.admin ?? false);
    if (o.body !== undefined) headers['Content-Type'] = 'application/json';

    const tries = method === 'GET' ? this.retries + 1 : 1;
    for (let attempt = 1; ; attempt++) {
      const timeout = AbortSignal.timeout(o.timeoutMs ?? this.timeoutMs);
      const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method,
          headers,
          body: o.body === undefined ? undefined : JSON.stringify(o.body),
          signal,
        });
      } catch (err) {
        if (o.signal?.aborted) throw err; // the caller gave up: not a Jellyfin problem
        const e = err as { name?: string; cause?: { code?: string } };
        const timedOut = timeout.aborted || e.name === 'TimeoutError';
        const error = timedOut
          ? new JellyfinError('timeout', `Jellyfin did not answer ${label} within ${o.timeoutMs ?? this.timeoutMs} ms`)
          : new JellyfinError('unreachable', `cannot reach Jellyfin for ${label}: ${e.cause?.code ?? e.name ?? 'network error'}`);
        if (attempt < tries && !timedOut) {
          await sleep(this.retryDelayMs);
          continue;
        }
        throw error;
      }
      if (res.ok) return res;

      const detail = (await res.text().catch(() => '')).slice(0, 200) || null;
      if (attempt < tries && res.status >= 502 && res.status <= 504) {
        await sleep(this.retryDelayMs);
        continue;
      }
      const kind: JellyfinErrorKind =
        res.status === 401 || res.status === 403 ? 'auth' : res.status === 404 ? 'not_found' : 'http';
      throw new JellyfinError(kind, `Jellyfin answered HTTP ${res.status} to ${label}`, res.status, detail);
    }
  }

  private async json<T>(method: string, path: string, o: SendOptions = {}): Promise<T> {
    const res = await this.send(method, path, o);
    const text = await res.text();
    if (!text) return null as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new JellyfinError('bad_response', `Jellyfin sent something that is not JSON for ${method} ${path}`, res.status, text.slice(0, 200));
    }
  }

  private async noBody(method: string, path: string, o: SendOptions = {}): Promise<void> {
    const res = await this.send(method, path, o);
    await res.body?.cancel().catch(() => undefined);
  }

  // ---------------------------------------------------------------- server

  /** Public information; needs no token. Used by /api/health. */
  ping(timeoutMs = 3000): Promise<PublicSystemInfo> {
    return this.json('GET', '/System/Info/Public', { auth: false, timeoutMs });
  }

  // ---------------------------------------------------------------- catalogue (sync, T025)

  /** Libraries the portal account can see (sections). */
  async views(): Promise<BaseItemDto[]> {
    const r = await this.json<ItemsResult>('GET', '/UserViews', { query: { userId: this.userId } });
    return r?.Items ?? [];
  }

  items(q: ItemsQuery = {}): Promise<ItemsResult> {
    return this.json('GET', '/Items', {
      query: {
        userId: this.userId,
        parentId: q.parentId,
        recursive: q.recursive,
        includeItemTypes: q.includeItemTypes,
        fields: q.fields,
        ids: q.ids,
        startIndex: q.startIndex,
        limit: q.limit,
        minDateLastSaved: q.minDateLastSaved,
        sortBy: q.sortBy,
        sortOrder: q.sortOrder,
        enableUserData: false,
        enableTotalRecordCount: true,
      },
      timeoutMs: Math.max(this.timeoutMs, 60_000),
    });
  }

  /**
   * Every item matching q, one page at a time (pageSize items per request).
   * Sorted oldest first by default: an item Jellyfin adds during the walk lands on the last page
   * instead of shifting the pages already read.
   */
  async *pages(q: ItemsQuery = {}, pageSize = 500): AsyncGenerator<BaseItemDto[]> {
    let start = q.startIndex ?? 0;
    for (;;) {
      const r = await this.items({ sortBy: ['DateCreated', 'SortName'], sortOrder: 'Ascending', ...q, startIndex: start, limit: pageSize });
      const batch = r?.Items ?? [];
      if (batch.length) yield batch;
      start += batch.length;
      if (batch.length < pageSize || (r?.TotalRecordCount !== undefined && start >= r.TotalRecordCount)) return;
    }
  }

  /**
   * Every series of a library as the admin key sees them (T058d), or null without an admin key.
   * Read-only, one request. Jellyfin shows the portal account one item for a series that sits in
   * two folders; the admin key lists both, with their own folders and posters.
   */
  async adminSeries(libraryId: string, fields: string[]): Promise<BaseItemDto[] | null> {
    if (!this.adminKey) return null;
    const r = await this.json<ItemsResult>('GET', '/Items', {
      admin: true,
      query: { parentId: libraryId, recursive: true, includeItemTypes: ['Series'], fields, limit: 20_000, enableUserData: false },
      timeoutMs: Math.max(this.timeoutMs, 60_000),
    });
    return r?.Items ?? [];
  }

  // ---------------------------------------------------------------- a title's internet identity (decision ق-07)

  /** One item as the admin key sees it (its ProviderIds, its folder), or null when Jellyfin does not have it. */
  async itemAsAdmin(id: string, fields: string[]): Promise<BaseItemDto | null> {
    const r = await this.json<ItemsResult>('GET', '/Items', { admin: true, query: { ids: [id], fields, enableUserData: false }, timeoutMs: Math.max(this.timeoutMs, 30_000) });
    return r?.Items?.[0] ?? null;
  }

  /**
   * What TMDB offers for a title, asked through Jellyfin (its "Identify" search): by TMDB id when
   * given, else by name. Jellyfin 10.11.11 passes the year to TMDB for films only; for a series
   * the year is ours to use on the answers. The answers carry no language.
   */
  async remoteSearch(kind: 'Series' | 'Movie', itemId: string, q: { name?: string; year?: number; tmdbId?: string }): Promise<RemoteSearchResult[]> {
    const r = await this.json<RemoteSearchResult[] | null>('POST', `/Items/RemoteSearch/${kind}`, {
      admin: true,
      body: {
        SearchInfo: { ...(q.name ? { Name: q.name } : {}), ...(q.year ? { Year: q.year } : {}), ProviderIds: q.tmdbId ? { Tmdb: q.tmdbId } : {} },
        ItemId: itemId,
        SearchProviderName: TMDB_PROVIDER,
        IncludeDisabledProviders: true,
      },
      timeoutMs: 60_000,
    });
    return Array.isArray(r) ? r : [];
  }

  /**
   * Gives an item the identity of one TMDB entry and has Jellyfin fetch everything again for it
   * (name, text, pictures, and for a series its seasons and episodes): POST
   * /Items/RemoteSearch/Apply/{id}. Jellyfin answers when the refresh has ended (it awaits
   * RefreshFullItem), which can take minutes for a long series. Sent once.
   */
  applyRemoteMatch(itemId: string, pick: { tmdbId: string; name?: string | null; year?: number | null }, timeoutMs = 15 * 60_000): Promise<void> {
    return this.noBody('POST', `/Items/RemoteSearch/Apply/${encodeURIComponent(itemId)}`, {
      admin: true,
      query: { replaceAllImages: true },
      body: { ...(pick.name ? { Name: pick.name } : {}), ...(pick.year ? { ProductionYear: pick.year } : {}), ProviderIds: { Tmdb: pick.tmdbId }, SearchProviderName: TMDB_PROVIDER },
      timeoutMs,
    });
  }

  item(id: string): Promise<BaseItemDto> {
    return this.json('GET', `/Items/${encodeURIComponent(id)}`, { query: { userId: this.userId } });
  }

  async seasons(seriesId: string, fields: string[] = []): Promise<BaseItemDto[]> {
    const r = await this.json<ItemsResult>('GET', `/Shows/${encodeURIComponent(seriesId)}/Seasons`, {
      query: { userId: this.userId, fields, enableUserData: false },
    });
    return r?.Items ?? [];
  }

  /** All episodes of a series in Jellyfin's display order (paged, so very long series work too). */
  async episodes(seriesId: string, fields: string[] = [], pageSize = 500): Promise<BaseItemDto[]> {
    const out: BaseItemDto[] = [];
    for (let start = 0; ; start += pageSize) {
      const r = await this.json<ItemsResult>('GET', `/Shows/${encodeURIComponent(seriesId)}/Episodes`, {
        query: { userId: this.userId, fields, startIndex: start, limit: pageSize, enableUserData: false },
        timeoutMs: Math.max(this.timeoutMs, 60_000),
      });
      const batch = r?.Items ?? [];
      out.push(...batch);
      if (batch.length < pageSize) return out;
    }
  }

  // ---------------------------------------------------------------- playback (T042, T043)

  /** Asks Jellyfin how it would play an item for a device profile (route B uses TranscodingUrl). */
  playbackInfo(itemId: string, r: PlaybackRequest): Promise<PlaybackInfoResponse> {
    return this.json('POST', `/Items/${encodeURIComponent(itemId)}/PlaybackInfo`, {
      body: {
        UserId: this.userId,
        MediaSourceId: r.mediaSourceId ?? undefined,
        StartTimeTicks: r.startTimeTicks ?? 0,
        AudioStreamIndex: r.audioStreamIndex ?? undefined,
        SubtitleStreamIndex: r.subtitleStreamIndex ?? undefined,
        MaxStreamingBitrate: r.maxStreamingBitrate ?? 120_000_000,
        EnableDirectPlay: r.enableDirectPlay ?? true,
        EnableDirectStream: r.enableDirectStream ?? true,
        EnableTranscoding: r.enableTranscoding ?? true,
        // Constitution I: the picture is copied, never re-encoded; only the sound may be converted.
        AllowVideoStreamCopy: true,
        AllowAudioStreamCopy: false,
        AutoOpenLiveStream: false,
        DeviceProfile: r.deviceProfile,
      },
      timeoutMs: Math.max(this.timeoutMs, 30_000),
    });
  }

  /**
   * GET a Jellyfin path with the portal token, for HLS playlists and segments of route B.
   * The caller reads or cancels the body. Only paths on the Jellyfin server are accepted.
   */
  stream(pathAndQuery: string, o: { signal?: AbortSignal; timeoutMs?: number; headers?: Record<string, string> } = {}): Promise<Response> {
    return this.send('GET', pathAndQuery, { ...o, headers: { Accept: '*/*', ...o.headers } });
  }

  /**
   * Stops a route B session and its ffmpeg. Not in the 12.4 OpenAPI file but present on the
   * server (gate R7). A session that is already gone is not an error.
   */
  async stopEncoding(playSessionId: string): Promise<void> {
    try {
      await this.noBody('DELETE', '/Videos/ActiveEncodings', { query: { deviceId: DEVICE_ID, playSessionId }, timeoutMs: 5000 });
    } catch (err) {
      if (err instanceof JellyfinError && err.kind === 'not_found') return;
      throw err;
    }
  }

  // ---------------------------------------------------------------- admin key (T073)

  /** Scan all libraries for new and removed files. */
  refreshLibrary(): Promise<void> {
    return this.noBody('POST', '/Library/Refresh', { admin: true });
  }

  /** Scan one library (or folder) for new and removed files; metadata already found is kept. */
  refreshItem(id: string): Promise<void> {
    return this.noBody('POST', `/Items/${encodeURIComponent(id)}/Refresh`, {
      admin: true,
      query: { metadataRefreshMode: 'Default', imageRefreshMode: 'Default', replaceAllMetadata: false, replaceAllImages: false, regenerateTrickplay: false },
    });
  }

  /**
   * Adds a folder to a library that exists, without starting a scan (decision ق-05; the call
   * jf-libraries.mjs makes). Jellyfin answers 204; a library it does not know, or a folder it
   * cannot see, is an error.
   */
  addLibraryPath(libraryName: string, folder: string): Promise<void> {
    return this.noBody('POST', '/Library/VirtualFolders/Paths', { admin: true, query: { refreshLibrary: false }, body: { Name: libraryName, PathInfo: { Path: folder } }, timeoutMs: 120_000 });
  }

  /**
   * Tells Jellyfin that a folder changed on disk (decision ق-05.14): POST /Library/Media/Updated,
   * the call made for tools that put media in place. Jellyfin answers 204 at once and does the
   * work later: after System/Configuration.LibraryMonitorDelay seconds it refreshes the nearest
   * folder it knows at or above the path, with what is inside it (LibraryMonitor ->
   * FileRefresher -> BaseItem.ChangedExternally, read in the source of 10.11.11). A path above
   * which it knows nothing changes nothing, and nothing is ever said back about the end.
   */
  reportPathChanged(folder: string): Promise<void> {
    return this.noBody('POST', '/Library/Media/Updated', { admin: true, body: { Updates: [{ Path: folder, UpdateType: 'Created' }] }, timeoutMs: 30_000 });
  }

  /** Seconds Jellyfin waits after a reported change before it reads the folder (default 60); null when it does not say. */
  async libraryMonitorDelay(): Promise<number | null> {
    const c = await this.json<{ LibraryMonitorDelay?: unknown } | null>('GET', '/System/Configuration', { admin: true, timeoutMs: 20_000 });
    const n = Number(c?.LibraryMonitorDelay);
    return Number.isFinite(n) && n >= 0 && n <= 3600 ? n : null;
  }

  /** Can Jellyfin's own account see this folder? (POST /Environment/ValidatePath: 204 yes, 404 no.) Jellyfin not answering, or refusing the key, is thrown. */
  async canReadFolder(folder: string): Promise<boolean> {
    try {
      await this.noBody('POST', '/Environment/ValidatePath', { admin: true, body: { Path: folder, IsFile: false, ValidateWritable: false }, timeoutMs: 20_000 });
      return true;
    } catch (e) {
      // any refusal of the path itself, as jf-libraries.mjs reads it (it asks only whether the answer is 2xx)
      if (e instanceof JellyfinError && (e.kind === 'not_found' || e.kind === 'http')) return false;
      throw e;
    }
  }

  /** Libraries with the progress of a refresh of each (admin key; T073 follows one library's scan). */
  async virtualFolders(): Promise<VirtualFolderInfo[]> {
    return (await this.json<VirtualFolderInfo[]>('GET', '/Library/VirtualFolders', { admin: true })) ?? [];
  }

  /** State and progress of Jellyfin's "Scan media library" task, or null if not found. */
  async libraryScanTask(): Promise<TaskInfo | null> {
    const tasks = await this.json<TaskInfo[]>('GET', '/ScheduledTasks', { admin: true, query: { isHidden: false } });
    return (tasks ?? []).find((t) => t.Key === 'RefreshLibrary') ?? null;
  }
}

/**
 * Splits the TranscodingUrl of a route B media source into its path and its parameters, without
 * any credential Jellyfin may have put in it (decision a3: the key never reaches a phone).
 * Returns null for a URL that does not point at the Jellyfin server itself.
 */
export function parseTranscodingUrl(source: Pick<MediaSourceInfo, 'TranscodingUrl'>, jellyfinBase = 'http://127.0.0.1:8096/'): {
  path: string;
  params: URLSearchParams;
} | null {
  const raw = source.TranscodingUrl;
  if (!raw) return null;
  const base = new URL(jellyfinBase);
  let u: URL;
  try {
    u = new URL(raw, base);
  } catch {
    return null;
  }
  if (u.origin !== base.origin) return null;
  const params = new URLSearchParams();
  for (const [k, v] of u.searchParams) if (!CREDENTIAL_PARAMS.has(k.toLowerCase())) params.append(k, v);
  return { path: u.pathname, params };
}
