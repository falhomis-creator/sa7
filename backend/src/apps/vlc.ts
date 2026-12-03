// T055 — GET /api/vlc (FR-1502, FR-104): the VLC files for Android the server holds, for the page
// /get-vlc. (The download centre whose top card would have used it too was cancelled, 2026-12-03.)
//
// The owner downloads them from videolan.org into <root>/data/apps, which nginx serves at /apps/
// (deploy/nginx/nginx.conf). videolan.org names them VLC-Android-<version>-<abi>.apk, one file per
// kind of processor and none for all: arm64-v8a for most phones, armeabi-v7a for older phones and
// for phones that run only 32-bit apps (many cheap "Android Go" phones), on which the 64-bit file
// will not install. So the answer lists every file found (the newest of each kind), and its
// top-level fields, those of the contract, describe the one to offer first: 64-bit if present.
// A file renamed by hand is accepted when its name says VLC and .apk.

import { readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { clientKey } from '../lib/clientKey.js';
import { AppError } from '../lib/errors.js';
import { RateLimiter } from '../lib/rateLimit.js';

export type Abi = 'arm64-v8a' | 'armeabi-v7a' | 'x86_64' | 'x86';

export interface VlcFile {
  abi: Abi | null;
  version: string | null;
  sizeBytes: number;
  url: string;
}
export interface VlcAnswer {
  available: boolean;
  version: string | null;
  sizeBytes: number | null;
  url: string | null;
  files: VlcFile[];
}

/** The order files are offered in: most phones first. */
const ABI_ORDER: (Abi | null)[] = ['arm64-v8a', 'armeabi-v7a', null, 'x86_64', 'x86'];

/** What a file name says: null when it is not a VLC package. */
export function apkInfo(name: string): { abi: Abi | null; version: string | null } | null {
  if (!/\.apk$/i.test(name) || !/vlc/i.test(name)) return null;
  const n = name.toLowerCase();
  const abi: Abi | null = /arm64|aarch64|v8a/.test(n)
    ? 'arm64-v8a'
    : /armeabi|v7a|armv7/.test(n)
      ? 'armeabi-v7a'
      : /x86[_-]64/.test(n)
        ? 'x86_64'
        : /x86/.test(n)
          ? 'x86'
          : null;
  const version = /(\d+\.\d+(?:\.\d+){0,2})/.exec(n)?.[1] ?? null;
  return { abi, version };
}

/** By number: 3.10.0 is newer than 3.9.9, and 3.7 equals 3.7.0. A missing version is the oldest. */
export function compareVersions(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

const NOTHING: VlcAnswer = { available: false, version: null, sizeBytes: null, url: null, files: [] };

export async function readApps(dir: string): Promise<VlcAnswer> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return { ...NOTHING, files: [] };
  }
  const newest = new Map<Abi | null, VlcFile>();
  for (const name of names) {
    const info = apkInfo(name);
    if (!info) continue;
    const s = await stat(path.join(dir, name)).catch(() => null);
    if (!s?.isFile() || s.size === 0) continue; // a folder, or a download that failed
    const file: VlcFile = { ...info, sizeBytes: s.size, url: `/apps/${encodeURIComponent(name)}` };
    const have = newest.get(info.abi);
    if (!have || compareVersions(file.version, have.version) > 0) newest.set(info.abi, file);
  }
  const files = ABI_ORDER.flatMap((abi) => newest.get(abi) ?? []);
  const first = files[0];
  if (!first) return { ...NOTHING, files: [] };
  const version = files.reduce<string | null>((v, f) => (compareVersions(f.version, v) > 0 ? f.version : v), null);
  return { available: true, version, sizeBytes: first.sizeBytes, url: first.url, files };
}

export interface VlcDeps {
  /** <root>/data/apps: the folder nginx serves at /apps/. */
  dir: string;
  now?: () => number;
}

/** How long one look at the folder serves every phone. */
const CACHE_MS = 30_000;

export function vlcRoutes(app: FastifyInstance, d: VlcDeps): void {
  const now = d.now ?? Date.now;
  const limiter = new RateLimiter(300, { now }); // contract 1.6: the rest of /api/*
  let cached: { at: number; answer: Promise<VlcAnswer> } | null = null;

  // No maintenance check: installing VLC does not touch the library or the NAS.
  app.get('/api/vlc', async (req, reply) => {
    const lim = limiter.hit(clientKey(req));
    if (!lim.ok) {
      reply.header('Retry-After', String(lim.retryAfterS));
      throw new AppError('RATE_LIMITED');
    }
    if (!cached || now() - cached.at >= CACHE_MS) cached = { at: now(), answer: readApps(d.dir) };
    reply.header('Cache-Control', 'no-cache');
    return reply.send(await cached.answer);
  });
}
