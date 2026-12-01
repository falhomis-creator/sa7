// T021 — Settings and secrets from .env, checked once at start-up.
//
// On the server WinSW starts node with --env-file="C:\Sa7Portal\.env", so every value arrives
// in process.env. loadConfig() checks them all at once and throws ConfigError listing every
// problem by variable NAME only: a value (and above all a secret) never appears in an error,
// a log line or JSON.stringify(config).
//
// What is NOT here: settings the owner changes from /admin (speed limits, maintenance, the live
// folder after the first start...). Those live in the settings table (data-model.md); .env only
// gives the first value of the live folder (SA7_LIVE_DIR).

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

export interface Secrets {
  /** HMAC key for signed playback and download grants (contract §4). */
  grantSecret: string;
  /** Key for admin sessions and for hashing client addresses (data-model: client_hash). */
  sessionSecret: string;
  /** Access token of the restricted "sa7-portal" Jellyfin account. */
  jellyfinToken: string;
  /** Jellyfin admin API key: only for the "scan library now" button. Null = button disabled. */
  jellyfinAdminKey: string | null;
  /** football-data.org key. Null = matches source off (manual entry still works). */
  footballDataToken: string | null;
}

export interface Config {
  port: number;
  logLevel: 'fatal' | 'error' | 'warn' | 'info' | 'debug';
  paths: {
    root: string;
    data: string;
    db: string;
    logs: string;
    nginxDir: string;
    transcodeDir: string;
    liveDirInitial: string;
  };
  jellyfin: {
    url: string;
    userId: string;
  };
  nasHost: string;
  /** Not enumerable: skipped by JSON.stringify, console.log and the logger. */
  readonly secrets: Secrets;
}

export class ConfigError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(`Invalid configuration in .env:\n  - ${problems.join('\n  - ')}`);
    this.name = 'ConfigError';
    this.problems = problems;
  }
}

// backend/dist/config.js (or backend/src/config.ts in tests) -> repository root (C:\Sa7Portal on the server).
const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

// 32 random bytes written by deploy\install.ps1: 64 hex characters or 43+ base64 characters.
const SECRET = /^[A-Za-z0-9+/=_-]{43,}$/;
// Jellyfin tokens and API keys are 32 hex characters today; accept a little more in case that changes.
const JF_TOKEN = /^[A-Za-z0-9]{16,128}$/;
const JF_ID = /^[0-9a-f]{32}$/;

/** Empty strings and whitespace count as "not set". */
const opt = z
  .string()
  .optional()
  .transform((v) => (v === undefined || v.trim() === '' ? undefined : v.trim()));

const required = (name: string, re: RegExp, what: string) =>
  opt.refine((v): v is string => v !== undefined, { message: `${name} is missing` }).refine((v) => v === undefined || re.test(v), {
    message: `${name} is not valid (${what})`,
  });

const schema = z.object({
  SA7_PORT: opt
    .transform((v) => (v === undefined ? 8787 : Number(v)))
    .pipe(
      z
        .number({ message: 'SA7_PORT must be a whole number from 1024 to 65535' })
        .int({ message: 'SA7_PORT must be a whole number from 1024 to 65535' })
        .min(1024, { message: 'SA7_PORT must be a whole number from 1024 to 65535' })
        .max(65535, { message: 'SA7_PORT must be a whole number from 1024 to 65535' }),
    ),
  SA7_LOG_LEVEL: opt.pipe(z.enum(['fatal', 'error', 'warn', 'info', 'debug']).default('info')),
  SA7_ROOT: opt,
  SA7_DATA_DIR: opt,
  SA7_NGINX_DIR: opt,
  SA7_TRANSCODE_DIR: opt,
  SA7_LIVE_DIR: opt,
  NAS_HOST: opt.pipe(
    z
      .string()
      .regex(/^[A-Za-z0-9.-]{1,253}$/, { message: 'NAS_HOST must be a host name or IPv4 address' })
      .default('192.168.50.233'),
  ),

  SA7_GRANT_SECRET: required('SA7_GRANT_SECRET', SECRET, 'at least 32 random bytes, as hex or base64'),
  SA7_SESSION_SECRET: required('SA7_SESSION_SECRET', SECRET, 'at least 32 random bytes, as hex or base64'),

  JELLYFIN_URL: opt.pipe(
    z
      .string()
      .refine((v) => /^https?:\/\/[^\s/]+(:\d+)?\/?$/.test(v), { message: 'JELLYFIN_URL must look like http://127.0.0.1:8096' })
      .default('http://127.0.0.1:8096'),
  ),
  JELLYFIN_PORTAL_TOKEN: required('JELLYFIN_PORTAL_TOKEN', JF_TOKEN, 'letters and digits only'),
  JELLYFIN_PORTAL_USER_ID: required('JELLYFIN_PORTAL_USER_ID', /^[0-9a-fA-F-]{32,36}$/, 'a Jellyfin user id'),
  JELLYFIN_ADMIN_API_KEY: opt.refine((v) => v === undefined || JF_TOKEN.test(v), {
    message: 'JELLYFIN_ADMIN_API_KEY is not valid (letters and digits only)',
  }),
  FOOTBALL_DATA_TOKEN: opt.refine((v) => v === undefined || /^[A-Za-z0-9]{8,128}$/.test(v), {
    message: 'FOOTBALL_DATA_TOKEN is not valid (letters and digits only)',
  }),
  // JELLYFIN_PORTAL_PASSWORD is in .env for the setup scripts only; the backend does not read it.
});

/**
 * File locations only, without the secrets. Used by loadConfig() and by command-line tools such as
 * the migration runner, which must work before install.ps1 has generated the secrets.
 */
export function resolvePaths(env: NodeJS.ProcessEnv = process.env): Config['paths'] {
  const val = (k: string): string | undefined => {
    const v = env[k];
    return v === undefined || v.trim() === '' ? undefined : v.trim();
  };
  // Paths are Windows paths on the server; use the win32 rules there and the native ones in tests.
  const p = process.platform === 'win32' ? path.win32 : path;
  const root = p.resolve(val('SA7_ROOT') ?? DEFAULT_ROOT);
  const data = p.resolve(root, val('SA7_DATA_DIR') ?? 'data');
  return {
    root,
    data,
    db: p.join(data, 'sa7.db'),
    logs: p.join(root, 'logs'),
    nginxDir: p.resolve(root, val('SA7_NGINX_DIR') ?? 'nginx'),
    transcodeDir: val('SA7_TRANSCODE_DIR') ?? 'F:\\Sa7Temp\\transcodes',
    liveDirInitial: val('SA7_LIVE_DIR') ?? 'C:\\media\\30-11-2025\\live',
  };
}

/** Jellyfin ids come with or without dashes and in either case; the portal uses 32 lowercase hex. */
export function normalizeJellyfinId(id: string): string | null {
  const v = id.replace(/-/g, '').toLowerCase();
  return JF_ID.test(v) ? v : null;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  const problems: string[] = parsed.success ? [] : parsed.error.issues.map((i) => i.message);

  if (parsed.success) {
    const e = parsed.data;
    if (e.SA7_GRANT_SECRET === e.SA7_SESSION_SECRET) problems.push('SA7_GRANT_SECRET and SA7_SESSION_SECRET must be different');
    if (normalizeJellyfinId(e.JELLYFIN_PORTAL_USER_ID as string) === null) {
      problems.push('JELLYFIN_PORTAL_USER_ID is not valid (a Jellyfin user id)');
    }
  }
  if (problems.length || !parsed.success) throw new ConfigError([...new Set(problems)]);

  const e = parsed.data;

  const secrets: Secrets = {
    grantSecret: e.SA7_GRANT_SECRET as string,
    sessionSecret: e.SA7_SESSION_SECRET as string,
    jellyfinToken: e.JELLYFIN_PORTAL_TOKEN as string,
    jellyfinAdminKey: e.JELLYFIN_ADMIN_API_KEY ?? null,
    footballDataToken: e.FOOTBALL_DATA_TOKEN ?? null,
  };

  const config = {
    port: e.SA7_PORT,
    logLevel: e.SA7_LOG_LEVEL,
    paths: resolvePaths(env),
    jellyfin: {
      url: e.JELLYFIN_URL.replace(/\/$/, ''),
      userId: normalizeJellyfinId(e.JELLYFIN_PORTAL_USER_ID as string) as string,
    },
    nasHost: e.NAS_HOST,
  } as Config;
  Object.defineProperty(config, 'secrets', { value: Object.freeze(secrets), enumerable: false, writable: false });
  return Object.freeze(config);
}

export interface JellyfinSettings {
  url: string;
  userId: string;
  token: string;
  adminKey: string | null;
  nasHost: string;
}

/**
 * Only the Jellyfin values from .env, checked with the same rules as loadConfig(). For tools that
 * talk to Jellyfin before install.ps1 has generated the portal's own secrets (cli/jf-check).
 */
export function loadJellyfinSettings(env: NodeJS.ProcessEnv = process.env): JellyfinSettings {
  const parsed = schema
    .pick({ JELLYFIN_URL: true, JELLYFIN_PORTAL_TOKEN: true, JELLYFIN_PORTAL_USER_ID: true, JELLYFIN_ADMIN_API_KEY: true, NAS_HOST: true })
    .safeParse(env);
  if (!parsed.success) throw new ConfigError([...new Set(parsed.error.issues.map((i) => i.message))]);
  const e = parsed.data;
  const userId = normalizeJellyfinId(e.JELLYFIN_PORTAL_USER_ID as string);
  if (!userId) throw new ConfigError(['JELLYFIN_PORTAL_USER_ID is not valid (a Jellyfin user id)']);
  return {
    url: e.JELLYFIN_URL.replace(/\/$/, ''),
    userId,
    token: e.JELLYFIN_PORTAL_TOKEN as string,
    adminKey: e.JELLYFIN_ADMIN_API_KEY ?? null,
    nasHost: e.NAS_HOST,
  };
}

/** One line per optional feature that is off, for the start-up log. */
export function configNotices(c: Config): string[] {
  const out: string[] = [];
  if (!c.secrets.jellyfinAdminKey) out.push('JELLYFIN_ADMIN_API_KEY is not set: the "scan library now" button is disabled');
  if (!c.secrets.footballDataToken) out.push('FOOTBALL_DATA_TOKEN is not set: matches are manual entry only');
  if (!/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(c.jellyfin.url)) {
    out.push(`JELLYFIN_URL is not on this server (${c.jellyfin.url}): Jellyfin should listen on 127.0.0.1 only`);
  }
  return out;
}
