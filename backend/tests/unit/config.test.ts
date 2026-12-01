import path from 'node:path';
import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ConfigError, configNotices, loadConfig, normalizeJellyfinId } from '../../src/config.js';

const GRANT = 'g'.repeat(20) + 'A1b2C3d4E5f6G7h8I9j0K1l2M3'; // 46 chars, distinctive
const SESSION = '0123456789abcdef'.repeat(4); // 64 hex
const TOKEN = 'f00dfeed'.repeat(4);
const ADMIN = 'deadbeef'.repeat(4);
const USER = 'A1B2C3D4-E5F6-4789-8ABC-DEF012345678';

const valid = (over: Record<string, string | undefined> = {}): NodeJS.ProcessEnv => ({
  SA7_ROOT: '/srv/sa7',
  SA7_GRANT_SECRET: GRANT,
  SA7_SESSION_SECRET: SESSION,
  JELLYFIN_PORTAL_TOKEN: TOKEN,
  JELLYFIN_PORTAL_USER_ID: USER,
  JELLYFIN_ADMIN_API_KEY: ADMIN,
  ...over,
});

const problemsOf = (env: NodeJS.ProcessEnv): string[] => {
  try {
    loadConfig(env);
  } catch (e) {
    expect(e).toBeInstanceOf(ConfigError);
    return (e as ConfigError).problems;
  }
  throw new Error('expected loadConfig to throw');
};

describe('loadConfig', () => {
  it('reads a complete .env and fills the defaults', () => {
    const c = loadConfig(valid());
    expect(c.port).toBe(8787);
    expect(c.logLevel).toBe('info');
    expect(c.jellyfin).toEqual({ url: 'http://127.0.0.1:8096', userId: 'a1b2c3d4e5f647898abcdef012345678' });
    expect(c.nasHost).toBe('192.168.50.233');
    // Same path rules as the code: on Windows "/srv/sa7" becomes "C:\srv\sa7".
    const p = process.platform === 'win32' ? path.win32 : path;
    const root = p.resolve('/srv/sa7');
    expect(c.paths.root).toBe(root);
    expect(c.paths.db).toBe(p.join(root, 'data', 'sa7.db'));
    expect(c.paths.nginxDir).toBe(p.join(root, 'nginx'));
    expect(c.paths.liveDirInitial).toBe('C:\\media\\30-11-2025\\live');
    expect(c.secrets.grantSecret).toBe(GRANT);
    expect(c.secrets.jellyfinAdminKey).toBe(ADMIN);
    expect(c.secrets.footballDataToken).toBeNull();
  });

  it('uses the values given and trims spaces', () => {
    const c = loadConfig(
      valid({ SA7_PORT: ' 8790 ', SA7_LOG_LEVEL: 'debug', JELLYFIN_URL: 'http://127.0.0.1:8096/', SA7_LIVE_DIR: 'D:\\live' }),
    );
    expect(c.port).toBe(8790);
    expect(c.logLevel).toBe('debug');
    expect(c.jellyfin.url).toBe('http://127.0.0.1:8096');
    expect(c.paths.liveDirInitial).toBe('D:\\live');
  });

  it('refuses to start and names every missing secret at once', () => {
    const p = problemsOf({ SA7_ROOT: '/srv/sa7' });
    expect(p).toEqual(
      expect.arrayContaining([
        'SA7_GRANT_SECRET is missing',
        'SA7_SESSION_SECRET is missing',
        'JELLYFIN_PORTAL_TOKEN is missing',
        'JELLYFIN_PORTAL_USER_ID is missing',
      ]),
    );
  });

  it('treats an empty value as missing (a fresh copy of .env.example)', () => {
    expect(problemsOf(valid({ SA7_GRANT_SECRET: '', SA7_SESSION_SECRET: '   ' }))).toEqual([
      'SA7_GRANT_SECRET is missing',
      'SA7_SESSION_SECRET is missing',
    ]);
  });

  it('rejects weak or reused secrets', () => {
    expect(problemsOf(valid({ SA7_GRANT_SECRET: 'changeme' }))).toEqual([
      'SA7_GRANT_SECRET is not valid (at least 32 random bytes, as hex or base64)',
    ]);
    expect(problemsOf(valid({ SA7_SESSION_SECRET: GRANT }))).toEqual(['SA7_GRANT_SECRET and SA7_SESSION_SECRET must be different']);
  });

  it('rejects bad ports, log levels, URLs and ids', () => {
    expect(problemsOf(valid({ SA7_PORT: '80' })).length).toBe(1);
    expect(problemsOf(valid({ SA7_PORT: 'abc' })).length).toBe(1);
    expect(problemsOf(valid({ SA7_LOG_LEVEL: 'loud' })).length).toBe(1);
    expect(problemsOf(valid({ JELLYFIN_URL: 'ftp://x' }))).toEqual(['JELLYFIN_URL must look like http://127.0.0.1:8096']);
    expect(problemsOf(valid({ JELLYFIN_PORTAL_USER_ID: 'zz'.repeat(16) }))).toEqual([
      'JELLYFIN_PORTAL_USER_ID is not valid (a Jellyfin user id)',
    ]);
    expect(problemsOf(valid({ JELLYFIN_ADMIN_API_KEY: 'has spaces in it ok' }))).toEqual([
      'JELLYFIN_ADMIN_API_KEY is not valid (letters and digits only)',
    ]);
  });

  it('never puts a secret value in an error message', () => {
    const bad = 'Sup3r-Secret-Value-That-Is-Too-Short'; // 35 chars: fails the 43-char rule
    let msg = '';
    try {
      loadConfig(valid({ SA7_GRANT_SECRET: bad, JELLYFIN_PORTAL_TOKEN: `${TOKEN}!` }));
    } catch (e) {
      msg = (e as Error).message;
    }
    expect(msg).toContain('SA7_GRANT_SECRET');
    expect(msg).not.toContain(bad);
    expect(msg).not.toContain(TOKEN);
  });

  it('keeps secrets out of JSON, console output and the logger', () => {
    const c = loadConfig(valid());
    for (const text of [JSON.stringify(c), inspect(c, { depth: 5 }), String(Object.keys(c))]) {
      for (const secret of [GRANT, SESSION, TOKEN, ADMIN]) expect(text).not.toContain(secret);
    }
    expect(Object.isFrozen(c)).toBe(true);
    expect(Object.isFrozen(c.secrets)).toBe(true);
  });
});

describe('configNotices', () => {
  it('reports features that are off without failing the start', () => {
    const c = loadConfig(valid({ JELLYFIN_ADMIN_API_KEY: '', JELLYFIN_URL: 'http://192.168.76.66:8096' }));
    const n = configNotices(c).join('\n');
    expect(n).toContain('scan library now');
    expect(n).toContain('FOOTBALL_DATA_TOKEN');
    expect(n).toContain('127.0.0.1 only');
  });
});

describe('normalizeJellyfinId', () => {
  it('accepts dashed and upper-case ids and rejects anything else', () => {
    expect(normalizeJellyfinId('A1B2C3D4-E5F6-4789-8ABC-DEF012345678')).toBe('a1b2c3d4e5f647898abcdef012345678');
    expect(normalizeJellyfinId('a1b2c3d4e5f647898abcdef012345678')).toBe('a1b2c3d4e5f647898abcdef012345678');
    expect(normalizeJellyfinId('../../etc')).toBeNull();
  });
});
