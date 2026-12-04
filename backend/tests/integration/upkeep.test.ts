// T114 — The daily upkeep against a real nginx: the turned logs keep every line, nginx writes the
// next ones into a new access.log after "nginx -s reopen", and the statistics' reader (T113) follows
// the turn without losing or counting a line twice (decisions ل5 and ل6).
// Runs only where an nginx binary is found (SA7_TEST_NGINX, or nginx on the PATH outside Windows).

import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nginxArgs } from '../../src/nginx/apply.js';
import { renderNginx } from '../../src/nginx/render.js';
import { AccessLog, parseLine } from '../../src/stats/nginxLog.js';
import { runUpkeep } from '../../src/upkeep/daily.js';

function findNginx(): string | null {
  if (process.env.SA7_TEST_NGINX) return process.env.SA7_TEST_NGINX;
  if (process.platform === 'win32') return null;
  const r = spawnSync('sh', ['-c', 'command -v nginx'], { encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}
const NGINX = findNginx();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const listen = (s: http.Server): Promise<number> => new Promise((r) => s.listen(0, '127.0.0.1', () => r((s.address() as AddressInfo).port)));
const get = (port: number, url: string) =>
  new Promise<number>((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: url, agent: false }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode ?? 0));
    }).on('error', reject);
  });

describe.skipIf(!NGINX)('the daily upkeep with a real nginx', () => {
  let root: string;
  let port: number;
  const backend = http.createServer((_q, r) => r.writeHead(429).end());
  const logs = () => path.join(root, 'nginx/logs');
  const flush = async () => {
    // nginx writes its log buffer on reopen and every 10 s; reopen is what the upkeep does anyway
    spawnSync(NGINX as string, nginxArgs(path.join(root, 'nginx'), ['-s', 'reopen']));
    await sleep(300);
  };

  beforeAll(async () => {
    root = mkdtempSync(path.join(tmpdir(), 'sa7-upkeep-'));
    for (const d of ['frontend/dist', 'data', 'nas', 'live', 'cache/img', 'nginx/conf', 'nginx/logs', 'nginx/temp', 'logs']) mkdirSync(path.join(root, d), { recursive: true });
    writeFileSync(path.join(root, 'frontend/dist/index.html'), '<!doctype html><title>sa7</title>');
    const mime = ['/etc/nginx/mime.types', path.join(path.dirname(NGINX as string), 'conf', 'mime.types')].find((f) => existsSync(f));
    if (!mime) throw new Error('mime.types not found next to nginx');
    cpSync(mime, path.join(root, 'nginx/conf/mime.types'));
    const backendPort = await listen(backend);
    const probe = http.createServer();
    port = await listen(probe);
    await new Promise((r) => probe.close(r));
    const files = renderNginx({ root, port, backendPort, jellyfinAddr: '127.0.0.1:9', nasRoot: path.join(root, 'nas'), liveDir: path.join(root, 'live'), streamConn: 3, dlConn: 1, jellyfinToken: 'beef'.repeat(8) });
    for (const [name, text] of files) writeFileSync(path.join(root, 'nginx/conf', name), text);
    spawnSync('chmod', ['-R', 'a+rX', root]);
    for (const d of ['cache/img', 'nginx/temp', 'nginx/logs']) chmodSync(path.join(root, d), 0o777);
    const s = spawnSync(NGINX as string, nginxArgs(path.join(root, 'nginx'), ['-g', 'daemon on;']), { encoding: 'utf8' });
    if (s.status !== 0) throw new Error(`nginx start: ${s.stderr}`);
    for (let i = 0; i < 50; i++) {
      if (await get(port, '/').then(() => true, () => false)) break;
      await sleep(100);
    }
  }, 30_000);

  afterAll(async () => {
    if (root) spawnSync(NGINX as string, nginxArgs(path.join(root, 'nginx'), ['-s', 'stop']));
    await sleep(200);
    backend.close();
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('turns the logs with nginx -s reopen; every line is in one file only; the reader counts each once', async () => {
    expect(await get(port, '/')).toBe(200);
    expect(await get(port, '/dl/AbCdEf123/x.mp4')).toBe(429); // the backend's answer, logged on /dl/
    await flush();
    const reader = new AccessLog({ file: path.join(logs(), 'access.log'), autoPoll: false });
    await reader.poll();
    expect(reader.rejections.sum('2000-01-01').download).toBe(1);

    // two more lines, not read yet, then the turn
    expect(await get(port, '/dl/AbCdEf123/y.mp4')).toBe(429);
    expect(await get(port, '/')).toBe(200);
    const r = runUpkeep({
      root, dbFile: path.join(root, 'data/sa7.db'), backupDir: path.join(root, 'backup'), nginxDir: path.join(root, 'nginx'), logsDir: path.join(root, 'logs'),
      keepDays: 30, nowMs: Date.now(),
      reopen: () => {
        const x = spawnSync(NGINX as string, nginxArgs(path.join(root, 'nginx'), ['-s', 'reopen']), { encoding: 'utf8' });
        return { code: x.status ?? 1, output: `${x.stdout}${x.stderr}` };
      },
    });
    expect(r.lines.find((l) => l.name === 'nginx logs turned')).toMatchObject({ status: 'PASS' });
    await sleep(300);
    expect(await get(port, '/dl/AbCdEf123/z.mp4')).toBe(429);
    await flush();

    const turned = readdirSync(logs()).filter((n) => /^access\.log-\d{4}-\d{2}-\d{2}$/.test(n));
    expect(turned).toHaveLength(1);
    const oldLines = readFileSync(path.join(logs(), turned[0] as string), 'utf8').split('\n').filter(Boolean).map(parseLine);
    const newLines = readFileSync(path.join(logs(), 'access.log'), 'utf8').split('\n').filter(Boolean).map(parseLine);
    // (the first lines are the start-up check's; grants are cut to 6 characters in the log)
    expect(oldLines.map((l) => l?.path).slice(-4)).toEqual(['/', '/dl/AbCdEf~/x.mp4', '/dl/AbCdEf~/y.mp4', '/']);
    expect(newLines.map((l) => l?.path)).toEqual(['/dl/AbCdEf~/z.mp4']);
    expect(readdirSync(logs()).filter((n) => n.startsWith('error.log'))).toContain('error.log');

    // the reader: the end of the old file from its new name, then the new one
    await reader.poll();
    expect(reader.rejections.sum('2000-01-01').download).toBe(3);
    await reader.poll();
    expect(reader.rejections.sum('2000-01-01').download).toBe(3);
    // and a backend started now reads both files once
    const fresh = new AccessLog({ file: path.join(logs(), 'access.log'), autoPoll: false });
    await fresh.poll();
    expect(fresh.rejections.sum('2000-01-01').download).toBe(3);
  }, 30_000);
});
