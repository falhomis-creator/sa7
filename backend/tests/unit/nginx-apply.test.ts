import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyNginx, NginxApplyError, nginxArgs, type Runner } from '../../src/nginx/apply.js';

let dir: string;
const conf = (f: string) => path.join(dir, 'conf', f);
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'sa7-apply-'));
  mkdirSync(path.join(dir, 'conf'));
  writeFileSync(conf('nginx.conf'), 'old main');
  writeFileSync(conf('sa7-dynamic.conf'), 'old dynamic');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function runner(results: Record<string, number>): Runner & { calls: string[][] } {
  const calls: string[][] = [];
  const r = ((_exe: string, args: string[]) => {
    calls.push(args);
    const key = args.includes('-t') ? 'test' : 'reload';
    const status = results[key] ?? 0;
    return { status, output: status === 0 ? 'nginx: configuration file test is successful' : 'nginx: [emerg] unknown directive "oops" in conf/sa7-dynamic.conf:3' };
  }) as unknown as Runner & { calls: string[][] };
  r.calls = calls;
  return r;
}

describe('applyNginx', () => {
  it('writes nothing when no file changed, but still tests when asked', () => {
    const run = runner({});
    expect(applyNginx({ nginxDir: dir, files: new Map([['nginx.conf', 'old main']]), test: false, run }).changed).toEqual([]);
    expect(run.calls).toEqual([]);
    const r = applyNginx({ nginxDir: dir, files: new Map([['nginx.conf', 'old main']]), run });
    expect(r).toMatchObject({ changed: [], tested: true, reloaded: false });
    expect(run.calls.map((a) => a.slice(4))).toEqual([['-t']]);
    expect(existsSync(path.join(dir, 'conf.prev'))).toBe(false);
    expect(() => applyNginx({ nginxDir: dir, files: new Map([['nginx.conf', 'old main']]), run: runner({ test: 1 }) })).toThrow(NginxApplyError);
  });

  it('writes the changed files only, keeps the previous ones, tests and reloads', () => {
    const run = runner({});
    const r = applyNginx({
      nginxDir: dir,
      files: new Map([
        ['nginx.conf', 'old main'],
        ['sa7-dynamic.conf', 'new dynamic'],
        ['sa7-secrets.conf', 'new secret'],
      ]),
      reload: true,
      run,
    });
    expect(r.changed).toEqual(['sa7-dynamic.conf', 'sa7-secrets.conf']);
    expect(readFileSync(conf('sa7-dynamic.conf'), 'utf8')).toBe('new dynamic');
    expect(readFileSync(path.join(dir, 'conf.prev', 'sa7-dynamic.conf'), 'utf8')).toBe('old dynamic');
    expect(r.reloaded).toBe(true);
    expect(run.calls.map((a) => a.slice(4))).toEqual([['-t'], ['-s', 'reload']]);
    expect(existsSync(conf('sa7-dynamic.conf.tmp'))).toBe(false);
  });

  it('puts the previous files back when nginx -t fails, and never reloads', () => {
    const run = runner({ test: 1 });
    let err: unknown;
    try {
      applyNginx({ nginxDir: dir, files: new Map([['sa7-dynamic.conf', 'broken'], ['sa7-new.conf', 'x']]), reload: true, run });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(NginxApplyError);
    expect((err as NginxApplyError).step).toBe('test');
    expect((err as NginxApplyError).message).toContain('unknown directive');
    expect(readFileSync(conf('sa7-dynamic.conf'), 'utf8')).toBe('old dynamic');
    expect(existsSync(conf('sa7-new.conf'))).toBe(false);
    expect(run.calls).toHaveLength(1);
  });

  it('reports a failed reload but keeps the tested files', () => {
    const run = runner({ reload: 1 });
    expect(() => applyNginx({ nginxDir: dir, files: new Map([['sa7-dynamic.conf', 'new']]), reload: true, run })).toThrow(/reload failed/);
    expect(readFileSync(conf('sa7-dynamic.conf'), 'utf8')).toBe('new');
  });

  it('uses the same prefix and file as the Sa7Nginx service', () => {
    expect(nginxArgs('C:\\Sa7Portal\\nginx', ['-t'])).toEqual(['-p', 'C:/Sa7Portal/nginx/', '-c', 'conf/nginx.conf', '-t']);
  });
});
