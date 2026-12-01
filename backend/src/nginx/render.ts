// T029 — Fills the nginx templates in deploy/nginx/ with checked values.
//
// Used by cli/nginx-config.ts (install.ps1, deploy.ps1) and later by the admin settings manager
// (T071). Only values that passed the checks below ever reach a file: numbers are whole numbers in
// their range, paths cannot contain characters that would end the quoted string or start an nginx
// variable, and the Jellyfin token is letters and digits only. A template with a placeholder that
// has no value is an error, so a half-filled file is never written.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The files written to nginx\conf\, in the order they are written. */
export const NGINX_FILES = [
  'sa7-headers.conf',
  'sa7-proxy-backend.conf',
  'sa7-secrets.conf',
  'sa7-dynamic.conf',
  'sa7-dynamic-dl.conf',
  'sa7-dynamic-live.conf',
  'nginx.conf',
] as const;
export type NginxFile = (typeof NGINX_FILES)[number];

/** Files that hold a secret: never printed, never compared in logs. */
export const SECRET_FILES: ReadonlySet<string> = new Set(['sa7-secrets.conf']);

export interface DownloadFolder {
  id: number;
  /** Windows path of the folder, local (D:\Downloads) or on the NAS (\\192.168.50.233\share\dir). */
  path: string;
}

export interface NginxValues {
  /** C:\Sa7Portal */
  root: string;
  /** Port the subscribers use: 8088 while testing, 80 after Phase 5. */
  port: number;
  /** SA7_PORT: the backend on 127.0.0.1. */
  backendPort: number;
  /** host:port of Jellyfin, from JELLYFIN_URL (127.0.0.1:8096). */
  jellyfinAddr: string;
  /** "\\192.168.50.233" on the server; a local folder in tests. */
  nasRoot: string;
  /** Folder of the live channels (setting live.dir). */
  liveDir: string;
  /** stream.conn_per_client, 1-10. */
  streamConn: number;
  /** dl.conn_per_client, 1-6. */
  dlConn: number;
  downloadFolders: DownloadFolder[];
  jellyfinToken: string;
}

export class NginxValueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'NginxValueError';
  }
}

/** deploy/nginx/ in the repository: backend/{src,dist}/nginx/render.* -> ../../../deploy/nginx */
export const TEMPLATES_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'deploy', 'nginx');

function wholeIn(name: string, v: number, min: number, max: number): number {
  if (!Number.isInteger(v) || v < min || v > max) throw new NginxValueError(`${name} must be a whole number from ${min} to ${max}`);
  return v;
}

/**
 * A Windows or POSIX path as nginx wants it inside double quotes: forward slashes, no trailing slash.
 * Refused: double quotes, "$" (would start a variable), braces, ";", control characters, and ".." parts.
 * "\\host\share" stays a UNC path ("//host/share").
 */
export function nginxPath(name: string, p: string): string {
  const v = p.trim();
  if (v === '') throw new NginxValueError(`${name} is empty`);
  // eslint-disable-next-line no-control-regex
  if (/["$`{};\x00-\x1f\x7f]/.test(v)) throw new NginxValueError(`${name} contains a character nginx cannot take in a path`);
  const fwd = v.replace(/\\/g, '/');
  if (fwd.split('/').some((part) => part === '..' || part === '.')) throw new NginxValueError(`${name} must not contain "." or ".." parts`);
  const isUnc = fwd.startsWith('//');
  const isDrive = /^[A-Za-z]:\//.test(fwd);
  const isPosix = fwd.startsWith('/') && !isUnc;
  if (!isUnc && !isDrive && !isPosix) throw new NginxValueError(`${name} must be a full path (C:\\... or \\\\server\\share\\...)`);
  if (isUnc && !/^\/\/[A-Za-z0-9.-]+(\/|$)/.test(fwd)) throw new NginxValueError(`${name} has an invalid server name`);
  // Collapse doubled slashes after the start, drop the trailing one.
  const head = isUnc ? '//' : '';
  const body = (isUnc ? fwd.slice(2) : fwd).replace(/\/{2,}/g, '/').replace(/\/$/, '');
  return head + body;
}

function hostPort(v: string): string {
  const m = /^([A-Za-z0-9.-]{1,253}):(\d{1,5})$/.exec(v);
  if (!m || Number(m[2]) < 1 || Number(m[2]) > 65535) throw new NginxValueError('JELLYFIN_URL must have a host and a port (http://127.0.0.1:8096)');
  return v;
}

function token(v: string): string {
  if (!/^[A-Za-z0-9]{16,128}$/.test(v)) throw new NginxValueError('JELLYFIN_PORTAL_TOKEN must be letters and digits only');
  return v;
}

/** Replaces every {{NAME}}; an unknown or unfilled name is an error. */
export function fill(template: string, values: Record<string, string>, file: string): string {
  return template.replace(/\{\{([A-Z_]+)\}\}/g, (_m, key: string) => {
    const v = values[key];
    if (v === undefined) throw new NginxValueError(`${file}: no value for {{${key}}}`);
    return v;
  });
}

const BLOCK = /^# BEGIN FOLDER\r?\n([\s\S]*?)^# END FOLDER\r?\n?/m;

function readTemplate(dir: string, name: string): string {
  return readFileSync(path.join(dir, name), 'utf8').replace(/\r\n/g, '\n');
}

/** All seven files, filled. Throws NginxValueError before anything could be written. */
export function renderNginx(v: NginxValues, templatesDir: string = TEMPLATES_DIR): Map<NginxFile, string> {
  const root = nginxPath('SA7_ROOT', v.root);
  const nasRoot = nginxPath('NAS root', v.nasRoot);
  const liveDir = nginxPath('live.dir', v.liveDir);
  const common = {
    // No date here: the same values must give the same files, so an unchanged file is not rewritten.
    GENERATED: 'Generated by sa7 nginx-config from deploy/nginx - do not edit here, changes are overwritten.',
    ROOT: root,
  };
  const ids = new Set<number>();
  const folders = v.downloadFolders.map((f) => {
    wholeIn('download folder id', f.id, 1, 1_000_000);
    if (ids.has(f.id)) throw new NginxValueError(`download folder id ${f.id} is used twice`);
    ids.add(f.id);
    return { id: String(f.id), path: nginxPath(`download folder ${f.id}`, f.path) };
  });

  const out = new Map<NginxFile, string>();
  out.set('sa7-headers.conf', readTemplate(templatesDir, 'sa7-headers.conf'));
  out.set('sa7-proxy-backend.conf', readTemplate(templatesDir, 'sa7-proxy-backend.conf'));
  out.set('sa7-secrets.conf', fill(readTemplate(templatesDir, 'sa7-secrets.conf.tpl'), { ...common, JELLYFIN_TOKEN: token(v.jellyfinToken) }, 'sa7-secrets.conf'));
  out.set(
    'sa7-dynamic.conf',
    fill(readTemplate(templatesDir, 'sa7-dynamic.conf.tpl'), { ...common, STREAM_CONN: String(wholeIn('stream.conn_per_client', v.streamConn, 1, 10)) }, 'sa7-dynamic.conf'),
  );

  const dlTpl = readTemplate(templatesDir, 'sa7-dynamic-dl.conf.tpl');
  const m = BLOCK.exec(dlTpl);
  if (!m) throw new NginxValueError('sa7-dynamic-dl.conf.tpl: the BEGIN FOLDER / END FOLDER block is missing');
  const dlConn = String(wholeIn('dl.conn_per_client', v.dlConn, 1, 6));
  const blocks = folders.map((f) => fill(m[1] as string, { ...common, FOLDER_ID: f.id, FOLDER_PATH: f.path, DL_CONN: dlConn }, 'sa7-dynamic-dl.conf')).join('\n');
  const dlHead = fill(dlTpl.slice(0, m.index), common, 'sa7-dynamic-dl.conf');
  const dlTail = fill(dlTpl.slice(m.index + m[0].length), common, 'sa7-dynamic-dl.conf');
  out.set('sa7-dynamic-dl.conf', dlHead + (blocks || '# (no download folders yet)\n') + dlTail);

  out.set('sa7-dynamic-live.conf', fill(readTemplate(templatesDir, 'sa7-dynamic-live.conf.tpl'), { ...common, LIVE_DIR: liveDir }, 'sa7-dynamic-live.conf'));
  out.set(
    'nginx.conf',
    fill(
      readTemplate(templatesDir, 'nginx.conf'),
      {
        ...common,
        PORT: String(wholeIn('public port', v.port, 1, 65535)),
        BACKEND_ADDR: `127.0.0.1:${wholeIn('SA7_PORT', v.backendPort, 1024, 65535)}`,
        JELLYFIN_ADDR: hostPort(v.jellyfinAddr),
        NAS_ROOT: nasRoot,
        // Gate R2: on Windows "poll" lifts the 1024-connection limit of the default "select".
        // Linux builds (tests) keep their default, which is better than poll there.
        EVENTS_USE: process.platform === 'win32' ? 'use poll;' : '# default event method',
      },
      'nginx.conf',
    ),
  );
  // Windows tools (notepad) are happier with CRLF; nginx reads both.
  if (process.platform === 'win32') for (const [k, s] of out) out.set(k, s.replace(/\n/g, '\r\n'));
  return out;
}
