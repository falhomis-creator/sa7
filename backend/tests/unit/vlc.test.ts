// T055 — GET /api/vlc (contract "other routes", FR-1502): which VLC files for Android the server holds.
// The owner puts them in <root>/data/apps as videolan.org names them; nginx serves that folder at /apps/.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../../src/app.js';
import { openDatabase } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import { apkInfo, compareVersions, readApps, type VlcAnswer } from '../../src/apps/vlc.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'sa7-apps-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const put = (name: string, bytes = 10) => writeFileSync(path.join(dir, name), Buffer.alloc(bytes));

describe('apkInfo: what a file name says', () => {
  it.each([
    ['VLC-Android-3.7.1-arm64-v8a.apk', { abi: 'arm64-v8a', version: '3.7.1' }],
    ['VLC-Android-3.7.1-armeabi-v7a.apk', { abi: 'armeabi-v7a', version: '3.7.1' }],
    ['VLC-Android-3.6.5-x86_64.apk', { abi: 'x86_64', version: '3.6.5' }],
    ['VLC-Android-3.6.5-x86.apk', { abi: 'x86', version: '3.6.5' }],
    ['vlc-android-3.7.1-ARM64-V8A.APK', { abi: 'arm64-v8a', version: '3.7.1' }],
    // renamed by hand: still recognised when the name says enough
    ['vlc.apk', { abi: null, version: null }],
    ['VLC 3.7.1 arm64.apk', { abi: 'arm64-v8a', version: '3.7.1' }],
    ['vlc-armeabi-v7a.apk', { abi: 'armeabi-v7a', version: null }],
  ])('%s', (name, want) => {
    expect(apkInfo(name)).toEqual(want);
  });

  it.each(['VLC-Android-3.7.1-arm64-v8a.apk.sha256', 'notes.txt', 'MXPlayer-1.80.apk', 'VLC-Android-3.7.1-arm64-v8a.apk.part'])('%s is not a VLC file', (name) => {
    expect(apkInfo(name)).toBeNull();
  });
});

describe('compareVersions', () => {
  it('compares by number, not as text', () => {
    expect(compareVersions('3.10.0', '3.9.9')).toBeGreaterThan(0);
    expect(compareVersions('3.7', '3.7.0')).toBe(0);
    expect(compareVersions('3.6.5', '3.7.1')).toBeLessThan(0);
    expect(compareVersions(null, '1.0')).toBeLessThan(0);
  });
});

describe('readApps', () => {
  it('an empty or missing folder: nothing available', async () => {
    expect(await readApps(dir)).toEqual({ available: false, version: null, sizeBytes: null, url: null, files: [] });
    expect(await readApps(path.join(dir, 'nowhere'))).toEqual({ available: false, version: null, sizeBytes: null, url: null, files: [] });
  });

  it('the two files videolan.org offers for phones: 64-bit first (the contract\'s fields), the 32-bit one for older phones', async () => {
    put('VLC-Android-3.7.1-armeabi-v7a.apk', 45_000_000);
    put('VLC-Android-3.7.1-arm64-v8a.apk', 47_000_000);
    put('VLC-Android-3.7.1-arm64-v8a.apk.sha256');
    put('readme.txt');
    expect(await readApps(dir)).toEqual({
      available: true,
      version: '3.7.1',
      sizeBytes: 47_000_000,
      url: '/apps/VLC-Android-3.7.1-arm64-v8a.apk',
      files: [
        { abi: 'arm64-v8a', version: '3.7.1', sizeBytes: 47_000_000, url: '/apps/VLC-Android-3.7.1-arm64-v8a.apk' },
        { abi: 'armeabi-v7a', version: '3.7.1', sizeBytes: 45_000_000, url: '/apps/VLC-Android-3.7.1-armeabi-v7a.apk' },
      ],
    });
  });

  it('an old version left beside a new one: only the newest of each kind', async () => {
    put('VLC-Android-3.6.5-arm64-v8a.apk');
    put('VLC-Android-3.10.0-arm64-v8a.apk');
    put('VLC-Android-3.9.1-armeabi-v7a.apk');
    const a = await readApps(dir);
    expect(a.files.map((f) => `${f.abi} ${f.version}`)).toEqual(['arm64-v8a 3.10.0', 'armeabi-v7a 3.9.1']);
    expect(a.version).toBe('3.10.0');
  });

  it('only the 32-bit file: it is the one offered', async () => {
    put('VLC-Android-3.7.1-armeabi-v7a.apk', 5);
    const a = await readApps(dir);
    expect([a.available, a.url, a.sizeBytes]).toEqual([true, '/apps/VLC-Android-3.7.1-armeabi-v7a.apk', 5]);
  });

  it('a file renamed by hand (vlc.apk, as the contract\'s example) is offered too', async () => {
    put('vlc.apk', 7);
    expect(await readApps(dir)).toMatchObject({ available: true, version: null, url: '/apps/vlc.apk', files: [{ abi: null, sizeBytes: 7 }] });
  });

  it('names are written for a URL; an empty file (a download that failed) is not offered', async () => {
    put('VLC 3.7.1 arm64.apk', 3);
    put('VLC-Android-3.7.1-armeabi-v7a.apk', 0);
    const a = await readApps(dir);
    expect(a.files.map((f) => f.url)).toEqual(['/apps/VLC%203.7.1%20arm64.apk']);
  });

  it('a folder named like an apk is not a file', async () => {
    mkdirSync(path.join(dir, 'VLC-Android-3.7.1-arm64-v8a.apk'));
    expect((await readApps(dir)).available).toBe(false);
  });
});

describe('GET /api/vlc', () => {
  const app = (opts: { now?: () => number } = {}) => {
    const db = openDatabase(':memory:');
    migrate(db);
    return buildApp({ db, build: 'test', jellyfinUp: async () => true, syncRunning: () => false, apps: { dir, ...opts } });
  };

  it('answers what the folder holds, never cached by the browser', async () => {
    put('VLC-Android-3.7.1-arm64-v8a.apk', 12);
    const a = app();
    const r = await a.inject({ method: 'GET', url: '/api/vlc' });
    expect(r.statusCode).toBe(200);
    expect(r.headers['cache-control']).toBe('no-cache');
    const body = r.json<VlcAnswer>();
    expect(body).toMatchObject({ available: true, version: '3.7.1', sizeBytes: 12, url: '/apps/VLC-Android-3.7.1-arm64-v8a.apk' });
    await a.close();
  });

  it('reads the folder at most every 30 seconds (one disk look for many phones)', async () => {
    let t = 1_000_000;
    const a = app({ now: () => t });
    expect((await a.inject({ url: '/api/vlc' })).json<VlcAnswer>().available).toBe(false);
    put('VLC-Android-3.7.1-arm64-v8a.apk');
    t += 29_000;
    expect((await a.inject({ url: '/api/vlc' })).json<VlcAnswer>().available).toBe(false);
    t += 2_000;
    expect((await a.inject({ url: '/api/vlc' })).json<VlcAnswer>().available).toBe(true);
    await a.close();
  });

  it('works in maintenance too: installing VLC does not touch the library', async () => {
    const db = openDatabase(':memory:');
    migrate(db);
    db.raw.exec(`INSERT INTO settings (key, value) VALUES ('maintenance.enabled', 'true')`);
    const a = buildApp({ db, build: 'test', jellyfinUp: async () => true, syncRunning: () => false, apps: { dir } });
    expect((await a.inject({ url: '/api/vlc' })).statusCode).toBe(200);
    await a.close();
  });
});
