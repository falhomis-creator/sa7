// Applies the portal's Jellyfin settings through the API (admin API key from .env). Safe to run again.
//   1. LAN networks: taken from an older Jellyfin data folder's network.xml if one exists, otherwise the
//      plan's list. Jellyfin then treats hotspot subscribers as local.
//   2. Libraries: with --import, re-creates the libraries of an older Jellyfin data folder (by default
//      %LOCALAPPDATA%\jellyfin) that are missing here. The old folder is only read, never changed.
//   3. Every library: no trickplay or chapter images (heavy daily work on an 80 TB NAS, not used by the
//      portal), no real-time folder watching (unreliable on network shares), nothing written to the NAS,
//      Arabic metadata first, and series in two folders not merged into one (T058d).
//      Clip and audio libraries (homevideos, music) also work from the files alone: no internet data,
//      no picture cut out of the video by ffmpeg (lib/library-options.mjs). Films and series: as before.
//   4. Starts a library scan if anything was added.
//   5. Route b (T043): Jellyfin's temporary folder for HLS moves to SA7_TRANSCODE_DIR (default
//      F:\Sa7Temp\transcodes, an internal HDD, not the system SSD), created if missing; and Jellyfin
//      deletes HLS segments already sent, where this version has that option.
// Usage: node deploy\verify\jf-configure.mjs [--import] [--from=<old data folder>] [--dry-run]

import fs from 'node:fs';
import path from 'node:path';
import { pass, fail, warn, info, heading, finish, readEnv, jfJson, jfFetch, JF_URL } from './lib/common.mjs';
import { LIBRARY_OPTIONS, describeSources, isLocalOnly, optionsDiff, optionsFor } from './lib/library-options.mjs';

const GATE = 'jf-configure';
const args = process.argv.slice(2);
const flag = (n) => args.includes(`--${n}`);
const opt = (n, d) => {
  const a = args.find((x) => x.startsWith(`--${n}=`));
  return a ? a.slice(n.length + 3) : d;
};
const DRY = flag('dry-run');
const IMPORT = flag('import');
const OLD = opt('from', path.join(process.env.LOCALAPPDATA || '', 'jellyfin'));
const DEFAULT_SUBNETS = ['192.168.76.0/24', '192.168.50.0/24', '10.0.0.0/12', '192.168.20.0/24', '192.168.10.0/24', '192.168.30.0/24', '192.168.11.0/24'];

const env = readEnv();
const key = env.JELLYFIN_ADMIN_API_KEY;
const act = async (what, fn) => {
  if (DRY) {
    info(`[dry run] would ${what}`);
    return false;
  }
  return fn();
};

function readOldSubnets() {
  const f = path.join(OLD, 'config', 'network.xml');
  if (!fs.existsSync(f)) return null;
  const x = fs.readFileSync(f, 'utf8');
  const block = x.match(/<LocalNetworkSubnets>([\s\S]*?)<\/LocalNetworkSubnets>/);
  if (!block) return null;
  const list = [...block[1].matchAll(/<string>\s*([^<]+?)\s*<\/string>/g)].map((m) => m[1]);
  return list.length ? list : null;
}

function readOldLibraries() {
  const root = path.join(OLD, 'root', 'default');
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => {
      const dir = path.join(root, d.name);
      const files = fs.readdirSync(dir);
      const type = (files.find((f) => f.endsWith('.collection')) || '').replace(/\.collection$/, '') || null;
      const paths = files.filter((f) => f.endsWith('.mblink')).map((f) => fs.readFileSync(path.join(dir, f), 'utf8').replace(/^﻿/, '').trim()).filter(Boolean);
      return { name: d.name, type, paths };
    });
}

async function main() {
  heading('Jellyfin');
  if (!key) {
    fail('Admin API key in .env', 'missing - run deploy\\verify\\jf-setup.ps1 first');
    return 1;
  }
  let pub;
  try {
    pub = await jfJson('/System/Info/Public');
  } catch (e) {
    fail('Jellyfin answers', e.message);
    return 1;
  }
  pass('Jellyfin answers', `${pub.ServerName} ${pub.Version} at ${JF_URL}`);
  if (DRY) info('Dry run', 'nothing will be changed');

  // ---------------------------------------------------------------- 1. LAN networks
  heading('LAN networks');
  const net = await jfJson('/System/Configuration/network', { token: key });
  const old = readOldSubnets();
  const want = old || DEFAULT_SUBNETS;
  info('Source', old ? `old data folder ${OLD}` : 'plan defaults');
  const have = net.LocalNetworkSubnets || [];
  if (JSON.stringify([...have].sort()) === JSON.stringify([...want].sort())) {
    pass('LAN networks', `already set (${want.length})`);
  } else {
    const ok = await act(`set LAN networks to ${want.join(', ')}`, async () => {
      const r = await jfFetch('/System/Configuration/network', { method: 'POST', token: key, body: { ...net, LocalNetworkSubnets: want } });
      return r.ok || (fail('LAN networks', `HTTP ${r.status}`), false);
    });
    if (ok) pass('LAN networks', `${have.length ? 'changed from ' + have.join(', ') + ' to ' : 'set to '}${want.join(', ')}`);
  }

  // ---------------------------------------------------------------- 2. import libraries
  heading('Libraries');
  let libs = await jfJson('/Library/VirtualFolders', { token: key });
  info('Libraries now', libs.length ? libs.map((l) => `${l.Name} (${(l.Locations || []).length} folder)`).join(', ') : 'none');
  let added = 0;
  if (IMPORT) {
    const oldLibs = readOldLibraries();
    info('Libraries in the old data folder', oldLibs.length ? oldLibs.map((l) => `${l.name} [${l.type || 'mixed'}] ${l.paths.join(' | ')}`).join('; ') : `none found in ${OLD}`);
    for (const l of oldLibs) {
      if (libs.some((x) => x.Name === l.name)) {
        info(`Library "${l.name}"`, 'already here - skipped');
        continue;
      }
      if (!l.paths.length) {
        warn(`Library "${l.name}"`, 'no folder paths in the old data folder - skipped');
        continue;
      }
      const q = new URLSearchParams({ name: l.name, refreshLibrary: 'false' });
      if (l.type) q.set('collectionType', l.type);
      for (const p of l.paths) q.append('paths', p);
      const ok = await act(`add library "${l.name}" (${l.type || 'mixed'}): ${l.paths.join(', ')}`, async () => {
        const r = await jfFetch(`/Library/VirtualFolders?${q}`, { method: 'POST', token: key, body: { LibraryOptions: LIBRARY_OPTIONS } });
        return r.ok || (fail(`Library "${l.name}" added`, `HTTP ${r.status} ${(await r.text()).slice(0, 200)}`), false);
      });
      if (ok) {
        added++;
        pass(`Library "${l.name}" added`, `${l.type || 'mixed'}: ${l.paths.join(', ')}`);
      }
    }
    if (!DRY) libs = await jfJson('/Library/VirtualFolders', { token: key });
  }

  // ---------------------------------------------------------------- 3. options on every library
  // Clip and audio libraries also get "files only" (lib/library-options.mjs): for those the item
  // types and fetcher names are asked from Jellyfin once per kind.
  const availableByKind = new Map();
  const available = async (kind) => {
    if (!isLocalOnly(kind)) return [];
    if (!availableByKind.has(kind)) {
      let types = [];
      try {
        types = (await jfJson(`/Libraries/AvailableOptions?libraryContentType=${encodeURIComponent(kind)}&isNewLibrary=false`, { token: key })).TypeOptions ?? [];
      } catch (e) {
        warn(`Item types of "${kind}" libraries`, `Jellyfin did not give them (${e.message})`);
      }
      availableByKind.set(kind, types);
    }
    return availableByKind.get(kind);
  };
  for (const l of libs) {
    const kind = l.CollectionType ?? 'mixed';
    const cur = l.LibraryOptions || {};
    const types = await available(kind);
    if (isLocalOnly(kind) && !types.length) {
      // Not a failure of the whole run: jf-libraries.mjs checks the libraries of its own batch and
      // stops before a scan if one of them is not as wanted.
      warn(`Options "${l.Name}"`, `no item types learned for "${kind}": internet data and picture cutting were NOT switched off`);
    }
    const wanted = optionsFor(kind, types, cur);
    const diff = optionsDiff(kind, cur, wanted);
    if (!diff.length) {
      pass(`Options "${l.Name}"`, `already as wanted; ${describeSources(kind, wanted)}`);
      continue;
    }
    const ok = await act(`update options of "${l.Name}": ${diff.join(', ')}`, async () => {
      const r = await jfFetch('/Library/VirtualFolders/LibraryOptions', { method: 'POST', token: key, body: { Id: l.ItemId, LibraryOptions: wanted } });
      return r.ok || (fail(`Options "${l.Name}"`, `HTTP ${r.status}`), false);
    });
    if (ok) pass(`Options "${l.Name}"`, `changed: ${diff.join(', ')}; no trickplay/chapter images, no folder watching, nothing written to the NAS; ${describeSources(kind, wanted)}`);
  }

  // ---------------------------------------------------------------- 4. scan
  if (added) {
    const ok = await act('start a library scan', async () => (await jfFetch('/Library/Refresh', { method: 'POST', token: key })).ok);
    if (ok) pass('Library scan started', 'the first scan of a large folder can take a while; posters arrive after it');
  }

  // ---------------------------------------------------------------- 5. route b temporary folder
  heading('Route b temporary folder');
  const tempDir = env.SA7_TRANSCODE_DIR || 'F:\\Sa7Temp\\transcodes';
  const enc = await jfJson('/System/Configuration/encoding', { token: key });
  const wantEnc = { TranscodingTempPath: tempDir };
  // Only options this Jellyfin version has: nothing new is written into its settings.
  if ('EnableSegmentDeletion' in enc) wantEnc.EnableSegmentDeletion = true;
  const encDiff = Object.keys(wantEnc).filter((k) => JSON.stringify(enc[k]) !== JSON.stringify(wantEnc[k]));
  if (!encDiff.length) {
    pass('Temporary folder', `already ${tempDir}`);
  } else {
    const ok = await act(`set ${encDiff.map((k) => `${k} = ${wantEnc[k]}`).join(', ')} (was ${encDiff.map((k) => String(enc[k] ?? 'default')).join(', ')})`, async () => {
      fs.mkdirSync(tempDir, { recursive: true });
      const r = await jfFetch('/System/Configuration/encoding', { method: 'POST', token: key, body: { ...enc, ...wantEnc } });
      return r.ok || (fail('Temporary folder', `HTTP ${r.status}`), false);
    });
    if (ok) pass('Temporary folder', `${tempDir}${'EnableSegmentDeletion' in wantEnc ? ', sent segments deleted' : ''}`);
  }
  return 0;
}

const code = await main().catch((e) => {
  fail('Unexpected error', e.message);
  return 1;
});
process.exit(finish(GATE) && code === 0 ? 0 : 1);
