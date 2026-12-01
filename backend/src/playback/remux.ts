// T043 — Route b sessions in the backend (FR-103, contract 3.10 and 5.5).
//
// A session is one subscriber watching one file through Jellyfin's HLS remux. It lives in memory:
//   open()      at POST /api/play when decide() chose b and the cap allows (T042)
//   playlist()  /s/<h grant>/index.m3u8: Jellyfin's variant playlist, rewritten once and kept
//   segment()   /s/<h grant>/hls/...: the internal path nginx fetches from Jellyfin
//   stop()      POST /api/play/stop (sendBeacon when the player closes)
// After 90 seconds without a request Jellyfin's work is stopped (ffmpeg and its files) and the
// session no longer counts toward the cap. Its record stays until the grant expires, so a viewer
// who paused for longer resumes: the next segment request starts Jellyfin again at that point.
// A restart of the backend forgets every session; their phones ask /api/play again.
//
// The temporary folder (SA7_TRANSCODE_DIR) is cleaned in three layers (FR-103, R7):
//   1. Jellyfin deletes a session's files when it is stopped (stopEncoding)
//   2. every 10 minutes, files nobody has written to for 10 minutes are deleted
//   3. above remux.temp_max_gb, the oldest files go first; and a first pass at start-up

import { lstat, readdir, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { JellyfinError } from '../jellyfin/client.js';
import { fetchVariant, segmentAccelUri, startRemux, type JellyfinRemuxApi, type RemuxStart, type Variant } from '../jellyfin/sessions.js';
import { videoName } from './decide.js';
import type { RemuxOpen, RemuxSessions } from './routes.js';

const IDLE_MS = 90_000;
const SWEEP_MS = 15_000;
const MAX_SESSION_NO = 0xffff;

interface Session {
  no: number;
  fileId: number;
  ip: string;
  start: RemuxStart;
  variant: Variant | null;
  loading: Promise<Variant> | null;
  lastSeen: number;
  /** Jellyfin is working for it now (false after 90 s idle, until the next request). */
  encoding: boolean;
  /** When the grant ends (ms): the record goes with it. */
  until: number;
}

export interface RemuxLog {
  warn(obj: object, msg: string): void;
}

export class RemuxManager implements RemuxSessions {
  private readonly jf: JellyfinRemuxApi;
  private readonly now: () => number;
  private readonly idleMs: number;
  private readonly log: RemuxLog | null;
  private readonly sessions = new Map<number, Session>();
  private lastNo = 0;
  private timer: NodeJS.Timeout | null = null;

  constructor(o: { jf: JellyfinRemuxApi; now?: () => number; idleMs?: number; log?: RemuxLog; autoSweep?: boolean }) {
    this.jf = o.jf;
    this.now = o.now ?? Date.now;
    this.idleMs = o.idleMs ?? IDLE_MS;
    this.log = o.log ?? null;
    if (o.autoSweep !== false) {
      this.timer = setInterval(() => this.sweep(), SWEEP_MS);
      this.timer.unref();
    }
  }

  /** Sessions Jellyfin is working for: what the cap counts (contract 5.5, step 5). */
  active(): number {
    this.sweep();
    let n = 0;
    for (const s of this.sessions.values()) if (s.encoding) n++;
    return n;
  }

  /** Every session the backend remembers, paused ones included. */
  get size(): number {
    return this.sessions.size;
  }

  async open(o: RemuxOpen): Promise<number> {
    this.sweep();
    const no = this.nextNo();
    const start = await startRemux(this.jf, {
      itemId: o.itemId, sourceId: o.sourceId, audioIndex: o.audioIndex, startS: o.startS, hevc: o.videoCodec !== null && videoName(o.videoCodec) === 'hevc',
    });
    const now = this.now();
    this.sessions.set(no, { no, fileId: o.fileId, ip: o.ip, start, variant: null, loading: null, lastSeen: now, encoding: true, until: o.expiresS * 1000 });
    return no;
  }

  /** The session behind an h grant, if it is this file and this address. */
  private find(no: number, fileId: number, ip: string): Session | null {
    const s = this.sessions.get(no);
    if (!s || s.fileId !== fileId || s.ip !== ip || this.now() >= s.until) return null;
    return s;
  }

  private touch(s: Session): void {
    s.lastSeen = this.now();
    s.encoding = true;
  }

  /** The rewritten variant playlist, fetched from Jellyfin the first time. null = no such session. */
  async playlist(no: number, fileId: number, ip: string): Promise<string | null> {
    const s = this.find(no, fileId, ip);
    if (!s) return null;
    this.touch(s);
    if (!s.variant) {
      s.loading ??= fetchVariant(this.jf, s.start).finally(() => {
        s.loading = null;
      });
      s.variant = await s.loading;
    }
    return s.variant.playlist;
  }

  /** The internal path of one segment, or null (no session, playlist not read yet, or a path Jellyfin never wrote). */
  segment(no: number, fileId: number, ip: string, segPath: string, phoneQuery: URLSearchParams): string | null {
    const s = this.find(no, fileId, ip);
    if (!s || !s.variant) return null;
    const uri = segmentAccelUri(s.start.dir, s.variant.segmentQuery, segPath, phoneQuery);
    if (uri) this.touch(s);
    return uri;
  }

  /** contract 3.10: ends the session at once. Unknown sessions are ignored. */
  async stop(no: number, fileId: number, ip: string): Promise<void> {
    const s = this.find(no, fileId, ip);
    if (!s) return;
    this.sessions.delete(no);
    await this.stopJellyfin(s);
  }

  /** Stops Jellyfin's work for idle sessions and forgets expired ones. */
  sweep(): void {
    const now = this.now();
    for (const s of this.sessions.values()) {
      if (now >= s.until) {
        this.sessions.delete(s.no);
        if (s.encoding) void this.stopJellyfin(s);
      } else if (s.encoding && now - s.lastSeen >= this.idleMs) {
        s.encoding = false;
        void this.stopJellyfin(s);
      }
    }
  }

  /** On shutdown: stop everything in Jellyfin (best effort, a few seconds at most). */
  async close(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    const all = [...this.sessions.values()].filter((s) => s.encoding);
    this.sessions.clear();
    await Promise.race([Promise.allSettled(all.map((s) => this.stopJellyfin(s))), new Promise((r) => setTimeout(r, 4000).unref())]);
  }

  private async stopJellyfin(s: Session): Promise<void> {
    try {
      await this.jf.stopEncoding(s.start.playSessionId);
    } catch (err) {
      this.log?.warn({ session: s.no, kind: err instanceof JellyfinError ? err.kind : 'error' }, 'route b: stopping a Jellyfin session failed');
    }
  }

  private nextNo(): number {
    for (let i = 0; i < MAX_SESSION_NO; i++) {
      this.lastNo = (this.lastNo % MAX_SESSION_NO) + 1;
      if (!this.sessions.has(this.lastNo)) return this.lastNo;
    }
    throw new JellyfinError('bad_response', 'no free route b session number');
  }
}

// ---- The temporary folder ----

export interface CleanResult {
  deleted: number;
  freedBytes: number;
  keptBytes: number;
}

/**
 * Only a folder whose own name says it holds transcodes is ever cleaned, so a wrong setting
 * (a drive root, the NAS share, a backup folder) can never be emptied by mistake.
 */
export function isTranscodeDir(dir: string): boolean {
  const p = path.win32.isAbsolute(dir) && /^[A-Za-z]:\\/.test(dir) ? path.win32 : path.posix;
  if (!p.isAbsolute(dir)) return false;
  const base = p.basename(p.resolve(dir));
  return /transcod/i.test(base) && p.resolve(dir) !== p.parse(p.resolve(dir)).root;
}

interface Entry {
  file: string;
  size: number;
  mtime: number;
}

async function walk(dir: string, out: Entry[], dirs: string[]): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return;
  }
  for (const n of names) {
    const f = path.join(dir, n);
    const st = await lstat(f).catch(() => null);
    if (!st || st.isSymbolicLink()) continue; // never follow a link out of the folder
    if (st.isDirectory()) {
      dirs.push(f);
      await walk(f, out, dirs);
    } else if (st.isFile()) out.push({ file: f, size: st.size, mtime: st.mtimeMs });
  }
}

/**
 * Layers 2 and 3: deletes files not written for maxAgeMs, then, if the folder is still above
 * maxBytes, the oldest ones down to 80% of it (never a file written in the last 30 seconds: that
 * one is being made for someone watching). Empty sub-folders go too. Never throws.
 */
export async function cleanTranscodes(dir: string, o: { now?: number; maxAgeMs?: number; maxBytes: number }): Promise<CleanResult> {
  const res: CleanResult = { deleted: 0, freedBytes: 0, keptBytes: 0 };
  if (!isTranscodeDir(dir)) return res;
  const now = o.now ?? Date.now();
  const maxAge = o.maxAgeMs ?? 10 * 60_000;
  const files: Entry[] = [];
  const dirs: string[] = [];
  await walk(dir, files, dirs);

  const del = async (e: Entry) => {
    try {
      await rm(e.file, { force: true });
      res.deleted++;
      res.freedBytes += e.size;
      return true;
    } catch {
      return false;
    }
  };
  const kept: Entry[] = [];
  for (const e of files) if (!(now - e.mtime >= maxAge && (await del(e)))) kept.push(e);

  let total = kept.reduce((a, e) => a + e.size, 0);
  if (total > o.maxBytes) {
    const target = o.maxBytes * 0.8;
    for (const e of [...kept].sort((a, b) => a.mtime - b.mtime)) {
      if (total <= target) break;
      if (now - e.mtime < 30_000) continue;
      if (await del(e)) {
        total -= e.size;
        kept.splice(kept.indexOf(e), 1);
      }
    }
  }
  res.keptBytes = kept.reduce((a, e) => a + e.size, 0);
  for (const d of dirs.sort((a, b) => b.length - a.length)) await rmdir(d).catch(() => undefined); // only empty ones succeed
  return res;
}

/** Runs cleanTranscodes now and every 10 minutes. maxBytes is read each time (remux.temp_max_gb). */
export function scheduleTranscodeCleaning(dir: string, maxBytes: () => number, o: { everyMs?: number; log?: RemuxLog } = {}): () => void {
  const run = () =>
    void cleanTranscodes(dir, { maxBytes: maxBytes() }).catch((err: unknown) => o.log?.warn({ err: String(err) }, 'route b: temporary folder cleaning failed'));
  run();
  const t = setInterval(run, o.everyMs ?? 10 * 60_000);
  t.unref();
  return () => clearInterval(t);
}
