// T029 — Writes the generated nginx files safely (plan: "applying Save from the admin page").
//
//   1. compare with what is in nginx\conf\; nothing changed = nothing written (still tested if asked)
//   2. copy the files about to change to nginx\conf.prev\
//   3. write the new files (temp file + rename, so nginx never reads half a file)
//   4. "nginx -t"; if it fails, put the previous files back and report nginx's message
//   5. "nginx -s reload" only when asked (deploy.ps1 and the admin manager decide when)
//
// Used by cli/nginx-config.ts now and by the admin settings manager later (T071).

import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export interface RunResult {
  status: number | null;
  output: string;
}
export type Runner = (exe: string, args: string[], cwd: string) => RunResult;

export const runProcess: Runner = (exe, args, cwd) => {
  const r = spawnSync(exe, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 30_000 });
  return { status: r.status, output: `${r.stderr ?? ''}${r.stdout ?? ''}${r.error ? r.error.message : ''}`.trim() };
};

export interface ApplyOptions {
  /** C:\Sa7Portal\nginx: holds nginx.exe, conf\, logs\. */
  nginxDir: string;
  files: Map<string, string>;
  /** Run "nginx -t" after writing (default true). */
  test?: boolean;
  /** Run "nginx -s reload" after a good test (default false). */
  reload?: boolean;
  /** Write and test even if nothing changed. */
  force?: boolean;
  exe?: string;
  run?: Runner;
}

export interface ApplyResult {
  changed: string[];
  tested: boolean;
  reloaded: boolean;
  /** Last line of "nginx -t" / "nginx -s reload". */
  message: string;
}

export class NginxApplyError extends Error {
  readonly step: 'test' | 'reload';
  readonly output: string;
  constructor(step: 'test' | 'reload', output: string) {
    super(`nginx ${step === 'test' ? '-t' : '-s reload'} failed: ${output}`);
    this.name = 'NginxApplyError';
    this.step = step;
    this.output = output;
  }
}

export function nginxExe(nginxDir: string): string {
  return path.join(nginxDir, process.platform === 'win32' ? 'nginx.exe' : 'nginx');
}

/** The arguments the Sa7Nginx service uses too: -p <nginx dir>/ -c conf/nginx.conf */
export function nginxArgs(nginxDir: string, extra: string[]): string[] {
  const prefix = nginxDir.replace(/\\/g, '/').replace(/\/?$/, '/');
  return ['-p', prefix, '-c', 'conf/nginx.conf', ...extra];
}

function readIfExists(file: string): string | null {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, file);
}

export function applyNginx(o: ApplyOptions): ApplyResult {
  const confDir = path.join(o.nginxDir, 'conf');
  const prevDir = path.join(o.nginxDir, 'conf.prev');
  const run = o.run ?? runProcess;
  const exe = o.exe ?? nginxExe(o.nginxDir);
  mkdirSync(confDir, { recursive: true });
  mkdirSync(path.join(o.nginxDir, 'logs'), { recursive: true });
  mkdirSync(path.join(o.nginxDir, 'temp'), { recursive: true });

  const changed = [...o.files].filter(([name, text]) => readIfExists(path.join(confDir, name)) !== text).map(([name]) => name);
  const test = o.test ?? true;
  if (changed.length === 0 && !o.force) {
    // Nothing to write; still answer "is the configuration on disk good?" when asked.
    if (!test) return { changed, tested: false, reloaded: false, message: 'no change' };
    const t = run(exe, nginxArgs(o.nginxDir, ['-t']), o.nginxDir);
    if (t.status !== 0) throw new NginxApplyError('test', lastLines(t.output));
    let reloaded = false;
    if (o.reload) {
      const r = run(exe, nginxArgs(o.nginxDir, ['-s', 'reload']), o.nginxDir);
      if (r.status !== 0) throw new NginxApplyError('reload', lastLines(r.output));
      reloaded = true;
    }
    return { changed, tested: true, reloaded, message: reloaded ? 'reloaded' : lastLines(t.output, 1) };
  }

  // Keep the current version of every file that is about to change.
  rmSync(prevDir, { recursive: true, force: true });
  mkdirSync(prevDir, { recursive: true });
  const existed = new Set<string>();
  for (const name of changed) {
    const cur = path.join(confDir, name);
    if (existsSync(cur)) {
      copyFileSync(cur, path.join(prevDir, name));
      existed.add(name);
    }
  }
  const restore = (): void => {
    for (const name of changed) {
      const cur = path.join(confDir, name);
      if (existed.has(name)) copyFileSync(path.join(prevDir, name), cur);
      else rmSync(cur, { force: true });
    }
  };

  try {
    for (const name of changed) writeAtomic(path.join(confDir, name), o.files.get(name) as string);
  } catch (err) {
    restore();
    throw err;
  }

  let message = 'written';
  if (test) {
    const t = run(exe, nginxArgs(o.nginxDir, ['-t']), o.nginxDir);
    if (t.status !== 0) {
      restore();
      throw new NginxApplyError('test', lastLines(t.output));
    }
    message = lastLines(t.output, 1);
  }
  let reloaded = false;
  if (o.reload) {
    if (!test) throw new Error('reload without a test is not allowed');
    const r = run(exe, nginxArgs(o.nginxDir, ['-s', 'reload']), o.nginxDir);
    // The files stay: they passed the test, and the running nginx still has the old ones in memory.
    if (r.status !== 0) throw new NginxApplyError('reload', lastLines(r.output));
    reloaded = true;
    message = 'reloaded';
  }
  return { changed, tested: test, reloaded, message };
}

function lastLines(s: string, n = 3): string {
  return s.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(-n).join(' | ');
}
