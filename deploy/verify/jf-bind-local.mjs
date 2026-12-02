// T063 (option a, owner's decision 2026-12-02) — Jellyfin listens on the server itself only.
//   node deploy\verify\jf-bind-local.mjs            look only: what it would change
//   node deploy\verify\jf-bind-local.mjs --apply    change, restart Jellyfin, check
//   node deploy\verify\jf-bind-local.mjs --undo     put back the settings saved by --apply
//
// The Windows firewall is off on the server's Private and Public networks, so a firewall rule cannot
// keep subscribers away from port 8096. Jellyfin itself can: with "Bind to local network address"
// (LocalNetworkAddresses) set to 127.0.0.1 it does not listen on the network at all. Nginx, the
// backend, the tools and the owner's browser on the server all use 127.0.0.1, so they keep it.
// Auto-discovery (UDP 7359, which announces Jellyfin to devices on the network) and UPnP are turned
// off with it. Nothing on the NAS and no other service is touched.
//
// --apply saves Jellyfin's network settings first (logs\verify\jf-network-before-<time>.json), then
// asks Jellyfin to restart (the address applies after a restart) and waits for it. The check is real
// here, unlike a firewall rule: a connection from the server to its own network address on 8096 is
// refused when Jellyfin listens on 127.0.0.1 only.
// Results also in C:\Sa7Portal\logs\verify\jf-bind-local.txt.

import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { GATE_PORT, JF_URL, ROOT, fail, finish, heading, info, jfFetch, jfJson, pass, readEnv, sleep, warn } from './lib/common.mjs';

const APPLY = process.argv.includes('--apply');
const UNDO = process.argv.includes('--undo');
const key = readEnv().JELLYFIN_ADMIN_API_KEY;
const OUT = path.join(ROOT, 'logs', 'verify');
const WANT = { LocalNetworkAddresses: ['127.0.0.1'], AutoDiscovery: false, EnableUPnP: false };
const PORT = Number(new URL(JF_URL).port || 8096);

/** The server's own IPv4 addresses on its networks (not loopback). */
const lanAddresses = () =>
  Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal)
    .map((a) => a.address);

/** 'open' if something accepts a TCP connection there, 'refused' if not, 'timeout' otherwise. */
function probe(host, port, ms = 3000) {
  return new Promise((resolve) => {
    const s = net.connect({ host, port });
    const done = (r) => {
      s.destroy();
      resolve(r);
    };
    s.setTimeout(ms, () => done('timeout'));
    s.once('connect', () => done('open'));
    s.once('error', (e) => done(e.code === 'ECONNREFUSED' ? 'refused' : `error ${e.code ?? e.message}`));
  });
}

const show = (n) => `addresses ${JSON.stringify(n.LocalNetworkAddresses ?? [])}, auto-discovery ${n.AutoDiscovery}, UPnP ${n.EnableUPnP}`;
const same = (n, w) => Object.keys(w).every((k) => JSON.stringify(n[k] ?? (Array.isArray(w[k]) ? [] : null)) === JSON.stringify(w[k]));

async function waitForJellyfin(seconds) {
  // Jellyfin first stops answering, then answers again.
  const t0 = Date.now();
  let wentDown = false;
  while (Date.now() - t0 < seconds * 1000) {
    const up = await jfFetch('/System/Info/Public', { timeoutMs: 3000 }).then((r) => r.ok, () => false);
    if (!up) wentDown = true;
    else if (wentDown || Date.now() - t0 > 20_000) return true;
    await sleep(2000);
  }
  return false;
}

async function check() {
  heading('Check');
  const local = await probe('127.0.0.1', PORT);
  (local === 'open' ? pass : fail)(`127.0.0.1:${PORT} (nginx, the backend, the browser on the server)`, local);
  const lan = lanAddresses();
  if (!lan.length) warn('Network addresses of the server', 'none found');
  let reachable = 0;
  for (const a of lan) {
    const r = await probe(a, PORT);
    if (r === 'open') reachable++;
    (r === 'open' ? warn : pass)(`${a}:${PORT} from the server itself`, r === 'open' ? 'open: Jellyfin still listens on the network' : `${r} (not listening on this address)`);
  }
  const health = await fetch(`http://127.0.0.1:${GATE_PORT}/api/health`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.json(), () => null);
  if (health?.jellyfin === 'ok') pass('The portal sees Jellyfin', `GET :${GATE_PORT}/api/health`);
  else warn('The portal sees Jellyfin', `GET :${GATE_PORT}/api/health answered ${health ? JSON.stringify(health).slice(0, 160) : 'nothing'}`);
  return reachable;
}

async function main() {
  heading('Jellyfin network settings');
  if (!key) return fail('Admin API key in .env', 'missing - run deploy\\verify\\jf-setup.ps1 first');
  if (APPLY && UNDO) return fail('Options', 'use --apply or --undo, not both');
  const netNow = await jfJson('/System/Configuration/network', { token: key });
  info('Now', show(netNow));

  let target = null;
  if (UNDO) {
    const saved = fs.existsSync(OUT) ? fs.readdirSync(OUT).filter((f) => /^jf-network-before-.+\.json$/.test(f)).sort().pop() : null;
    if (!saved) return fail('Saved settings', `no ${OUT}\\jf-network-before-*.json: nothing to put back`);
    const before = JSON.parse(fs.readFileSync(path.join(OUT, saved), 'utf8'));
    target = { LocalNetworkAddresses: before.LocalNetworkAddresses ?? [], AutoDiscovery: before.AutoDiscovery, EnableUPnP: before.EnableUPnP };
    info('Put back from', saved);
  } else target = WANT;

  if (same(netNow, target)) {
    pass('Settings', UNDO ? 'already as they were' : 'already: 127.0.0.1 only, no auto-discovery, no UPnP');
    if (!UNDO) await check();
    return;
  }
  if (!APPLY && !UNDO) {
    info('Would set', show({ ...netNow, ...target }));
    info('Then', 'restart Jellyfin (the address applies after a restart) and check');
    info('Nothing changed', 'run again with --apply');
    await check();
    return;
  }

  if (!UNDO) {
    fs.mkdirSync(OUT, { recursive: true });
    const file = path.join(OUT, `jf-network-before-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(file, JSON.stringify(netNow, null, 2));
    pass('Settings saved first', file);
  }
  const r = await jfFetch('/System/Configuration/network', { method: 'POST', token: key, body: { ...netNow, ...target } });
  if (!r.ok) return fail('Settings written', `HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  pass('Settings written', show({ ...netNow, ...target }));

  heading('Restart');
  const sys = await jfJson('/System/Info', { token: key }).catch(() => null);
  if (sys && sys.CanSelfRestart === false) {
    warn('Jellyfin cannot restart itself', 'quit Jellyfin from its tray icon and start it again, then run this tool without options to check');
    return;
  }
  const rr = await jfFetch('/System/Restart', { method: 'POST', token: key });
  if (!rr.ok) return warn('Restart asked', `HTTP ${rr.status}: restart Jellyfin from its tray icon, then run this tool without options to check`);
  info('Restart asked', 'waiting for Jellyfin to answer again (up to 3 minutes)');
  if (!(await waitForJellyfin(180))) return fail('Jellyfin answers again', 'not after 3 minutes: start it from its tray icon; to go back: --undo');
  pass('Jellyfin answers again', `on 127.0.0.1:${PORT}`);
  const reachable = await check();
  if (!UNDO && reachable) warn('Not applied yet', 'Jellyfin still listens on the network: restart it from its tray icon and run this tool again');
}

await main().catch((e) => fail('Unexpected error', e.stack ?? e.message));
process.exit(finish('jf-bind-local', {}, OUT) ? 0 : 1);
