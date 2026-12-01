// T057 — The audio sections' playlist (FR-109): shilat, poems and zawamil play one after another,
// and go on with the screen off. Plain TypeScript, no React: the bar (AudioPlayer.tsx) watches it.
//
//   - One <audio> element for the whole visit, outside every page, so playback goes on while the
//     subscriber browses the portal (and with the screen off: browsers keep audio playing).
//   - The first play() runs inside the subscriber's tap, on a short silent clip: an iPhone lets an
//     element play later tracks by itself only if a tap started it once.
//   - While a track plays, the next one's permission (POST /api/play) is already fetched, so when a
//     track ends with the screen off the next starts at once, with no request the phone might hold back.
//   - The lock screen and Android's notification show the track and its buttons (Media Session).
//   - Audio never goes to VLC here (contract 3.9, FR-109): the backend plays it in the page, as it
//     is or converted to MP3; prefer is always "auto", whatever the phone's VLC preference.
//   - A track that fails is skipped with a word about it; after 3 in a row the list stops (the NAS
//     or Jellyfin is down, no use running through it). A permission lost mid-track (403/404/410:
//     a new address, a backend restart) is renewed once from the same moment.
import { hardenElement } from './harden';
import { ApiError, imageUrl } from '../lib/api';
import type { Caps, PlayRequest, PlayResponse } from '../lib/types';
import { startPlay, streamStatus } from './play';

export interface QueueItem {
  id: string;
  name: string;
  /** The second line: the artist when known, else the section. */
  sub: string | null;
  posterTag: string | null;
}

export interface QueueState {
  items: QueueItem[];
  index: number;
  playing: boolean;
  /** Waiting for the track's permission. */
  loading: boolean;
  /** Whole seconds, for the bar. */
  time: number;
  duration: number;
  /** A word about a skipped track or a stop; cleared by the next thing the subscriber does. */
  notice: string | null;
}

export const MAX_FAILURES = 3;
/** A prepared permission is used only if it has this long left. */
const SPARE_MS = 60_000;
/** "Previous" goes back to the start of the track after this many seconds. */
const RESTART_S = 3;
/** 8 samples of silence (60 bytes): the clip that unlocks the element within the tap. */
const SILENCE = 'data:audio/wav;base64,UklGRjQAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YRAAAAAAAAAAAAAAAAAAAAAAAAAA';

export interface QueueDeps {
  caps: () => Caps;
  start?: (id: string, body: PlayRequest, signal?: AbortSignal) => Promise<PlayResponse>;
  status?: (url: string) => Promise<number | null>;
  /** navigator.mediaSession where there is one. */
  session?: MediaSession | null;
  /** new MediaMetadata(...) in browsers; replaced in tests (jsdom has none). */
  metadata?: (m: MediaMetadataInit) => unknown;
}

const EMPTY: QueueState = { items: [], index: 0, playing: false, loading: false, time: 0, duration: 0, notice: null };

export class AudioQueue {
  readonly audio: HTMLAudioElement;
  state: QueueState = EMPTY;

  private readonly d: Required<Omit<QueueDeps, 'session'>> & { session: MediaSession | null };
  private readonly listeners = new Set<() => void>();
  private readonly prepared = new Map<string, PlayResponse>();
  private more: (() => Promise<QueueItem[]>) | null = null;
  private loadingMore = false;
  private failures = 0;
  /** Bumped by every load and by close(): an answer for an older one is dropped. */
  private seq = 0;
  /** A real track is in the element (not the unlocking silence, not nothing). */
  private live = false;
  private unlocked = false;
  private started = false;
  private renewed = false;
  private url = '';
  private seekTo = 0;

  constructor(deps: QueueDeps) {
    this.d = {
      caps: deps.caps,
      start: deps.start ?? startPlay,
      status: deps.status ?? streamStatus,
      session: deps.session ?? null,
      metadata: deps.metadata ?? ((m) => m),
    };
    const a = document.createElement('audio');
    a.preload = 'auto';
    hardenElement(a); // FR-207: no remote playback (the media notification's cast button), no menu
    this.audio = a;
    a.addEventListener('playing', () => {
      if (!this.live) return;
      this.started = true;
      this.failures = 0;
      this.set({ playing: true });
      if (this.d.session) this.d.session.playbackState = 'playing';
      this.prepareNext();
      this.maybeMore();
    });
    a.addEventListener('pause', () => {
      if (!this.live) return;
      this.set({ playing: false });
      if (this.d.session) this.d.session.playbackState = 'paused';
    });
    a.addEventListener('ended', () => {
      if (this.live) this.next();
    });
    a.addEventListener('loadedmetadata', () => {
      if (this.live && this.seekTo > 0) a.currentTime = this.seekTo;
      this.seekTo = 0;
    });
    a.addEventListener('durationchange', () => {
      if (this.live && Number.isFinite(a.duration)) this.set({ duration: Math.floor(a.duration) });
    });
    a.addEventListener('timeupdate', () => {
      if (!this.live) return;
      const t = Math.floor(a.currentTime);
      if (t !== this.state.time) this.set({ time: t });
      this.position();
    });
    a.addEventListener('error', () => {
      if (this.live) void this.mediaFailed();
    });
    this.handlers();
  }

  // ---- what the bar and the pages call ----

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getState = (): QueueState => this.state;

  /** Must be called within the subscriber's tap (see unlock). */
  play(items: QueueItem[], index: number, more?: () => Promise<QueueItem[]>): void {
    this.unlock();
    this.prepared.clear();
    this.more = more ?? null;
    this.failures = 0;
    this.state = { ...EMPTY, items: [...items], index };
    this.emit();
    this.load(index, 0);
    this.maybeMore();
  }

  toggle(): void {
    if (!this.state.items.length) return;
    this.set({ notice: null });
    if (!this.live) return this.load(this.state.index, 0);
    if (this.audio.paused) void this.audio.play().catch(() => undefined);
    else this.audio.pause();
  }

  /** A video starts: the playlist waits (two sounds at once help nobody). */
  pause(): void {
    if (this.live && !this.audio.paused) this.audio.pause();
  }

  next(): void {
    const i = this.state.index + 1;
    if (i < this.state.items.length) return this.load(i, 0);
    if (this.more && this.loadingMore) {
      // the rest of the section is on its way: go on when it comes
      void this.loadMore().then(() => (this.state.index + 1 < this.state.items.length ? this.load(this.state.index + 1, 0) : this.end()));
      return;
    }
    this.end();
  }

  prev(): void {
    if (this.audio.currentTime > RESTART_S || this.state.index === 0) {
      this.audio.currentTime = 0;
      return;
    }
    this.load(this.state.index - 1, 0);
  }

  jump(index: number): void {
    if (index >= 0 && index < this.state.items.length) this.load(index, 0);
  }

  seek(seconds: number): void {
    if (this.live) this.audio.currentTime = Math.max(0, seconds);
  }

  close(): void {
    this.seq++;
    this.live = false;
    this.more = null;
    this.prepared.clear();
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.audio.load();
    this.state = EMPTY;
    if (this.d.session) {
      this.d.session.metadata = null;
      this.d.session.playbackState = 'none';
    }
    this.emit();
  }

  // ---- inside ----

  private set(change: Partial<QueueState>): void {
    this.state = { ...this.state, ...change };
    this.emit();
  }
  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  /**
   * Inside the tap: play() on this element once, so that later tracks may start by themselves.
   * Counted only when the phone allowed it (a call outside a tap is refused, and must not count).
   */
  private unlock(): void {
    if (this.unlocked || this.live) return;
    this.audio.src = SILENCE;
    void this.audio.play().then(
      () => {
        this.unlocked = true;
      },
      () => undefined,
    );
  }

  private body(startS: number): PlayRequest {
    return { sourceId: null, caps: this.d.caps(), prefer: 'auto', audioIndex: null, subtitleIndex: null, startS };
  }

  private usable(id: string): PlayResponse | undefined {
    const p = this.prepared.get(id);
    if (p && Date.parse(p.expiresAt) - Date.now() > SPARE_MS) return p;
    this.prepared.delete(id);
    return undefined;
  }

  /** Plays track `index` from `startS`: at once with a prepared permission (screen off), else after asking. */
  private load(index: number, startS: number, renewal = false): void {
    const item = this.state.items[index];
    if (!item) return;
    const my = ++this.seq;
    this.started = false;
    if (!renewal) this.renewed = false;
    this.set({ index, loading: true, time: startS, duration: 0 });
    const ready = startS === 0 ? this.usable(item.id) : undefined;
    if (ready) {
      this.prepared.delete(item.id);
      return this.apply(item, ready, 0);
    }
    this.d.start(item.id, this.body(startS)).then(
      (p) => {
        if (my === this.seq) this.apply(item, p, startS);
      },
      (e: unknown) => {
        if (my === this.seq) this.failed(item, e instanceof ApiError ? e.message : 'تعذّر تشغيل هذا المقطع.');
      },
    );
  }

  private apply(item: QueueItem, p: PlayResponse, startS: number): void {
    this.live = true;
    this.url = p.stream.url;
    this.seekTo = startS;
    this.audio.src = p.stream.url;
    void this.audio.play().catch(() => this.set({ playing: false }));
    this.set({ loading: false });
    this.metadata(item);
  }

  /** The element failed: a lost permission is renewed once; anything else skips the track. */
  private async mediaFailed(): Promise<void> {
    const my = this.seq;
    const item = this.state.items[this.state.index];
    if (!item) return;
    const status = await this.d.status(this.url);
    if (my !== this.seq) return;
    if ((status === 403 || status === 404 || status === 410) && !this.renewed) {
      this.renewed = true;
      return this.load(this.state.index, Math.floor(this.audio.currentTime), true);
    }
    this.failed(item, 'لم يشتغل هذا المقطع.');
  }

  private failed(item: QueueItem, message: string): void {
    this.failures++;
    this.live = false;
    if (this.failures >= MAX_FAILURES) {
      this.audio.pause();
      this.set({ loading: false, playing: false, notice: message });
      return;
    }
    this.set({ loading: false, notice: `تخطّينا «${item.name}»: ${message}` });
    if (this.state.index + 1 < this.state.items.length) this.load(this.state.index + 1, 0);
    else this.end();
  }

  private end(): void {
    this.audio.pause();
    this.set({ playing: false });
    if (this.d.session) this.d.session.playbackState = 'paused';
  }

  /** While a track plays, the next one's permission is fetched (a failure here only costs the shortcut). */
  private prepareNext(): void {
    const nextItem = this.state.items[this.state.index + 1];
    if (!nextItem || this.usable(nextItem.id)) return;
    this.d.start(nextItem.id, this.body(0)).then(
      (p) => this.prepared.set(nextItem.id, p),
      () => undefined,
    );
  }

  private maybeMore(): void {
    if (this.more && !this.loadingMore && this.state.index >= this.state.items.length - 3) void this.loadMore();
  }

  private moreCall: Promise<void> | null = null;
  private loadMore(): Promise<void> {
    if (this.moreCall) return this.moreCall;
    const more = this.more;
    if (!more) return Promise.resolve();
    this.loadingMore = true;
    this.moreCall = more()
      .then((list) => {
        if (this.more !== more) return;
        const have = new Set(this.state.items.map((i) => i.id));
        const fresh = list.filter((i) => !have.has(i.id));
        if (fresh.length === 0) this.more = null; // the section has no more
        else this.set({ items: [...this.state.items, ...fresh] });
      })
      .catch(() => undefined)
      .finally(() => {
        this.loadingMore = false;
        this.moreCall = null;
      });
    return this.moreCall;
  }

  private metadata(item: QueueItem): void {
    const s = this.d.session;
    if (!s) return;
    const art = imageUrl(item.id, item.posterTag, { width: 480 });
    s.metadata = this.d.metadata({ title: item.name, artist: item.sub ?? '', album: '', artwork: art ? [{ src: art, sizes: '480x480' }] : [] }) as MediaMetadata;
  }

  private position(): void {
    const s = this.d.session;
    const a = this.audio;
    if (!s?.setPositionState || !Number.isFinite(a.duration) || a.duration <= 0) return;
    try {
      s.setPositionState({ duration: a.duration, position: Math.min(a.currentTime, a.duration), playbackRate: a.playbackRate || 1 });
    } catch {
      // some browsers refuse a position while the duration is being read
    }
  }

  private handlers(): void {
    const s = this.d.session;
    if (!s) return;
    const on = (action: MediaSessionAction, h: MediaSessionActionHandler) => {
      try {
        s.setActionHandler(action, h);
      } catch {
        // an action this browser does not know
      }
    };
    on('play', () => void this.audio.play().catch(() => undefined));
    on('pause', () => this.audio.pause());
    on('previoustrack', () => this.prev());
    on('nexttrack', () => this.next());
    on('seekto', (d) => this.seek(d.seekTime ?? 0));
  }
}
