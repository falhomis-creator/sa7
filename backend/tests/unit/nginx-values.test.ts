import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { ConfigError } from '../../src/config.js';
import { nginxValues } from '../../src/nginx/values.js';

const env = {
  SA7_ROOT: '/srv/sa7',
  JELLYFIN_PORTAL_TOKEN: 'a'.repeat(32),
  JELLYFIN_PORTAL_USER_ID: 'b'.repeat(32),
  SA7_LIVE_DIR: '/srv/live',
} as NodeJS.ProcessEnv;

describe('nginxValues', () => {
  it('uses the defaults from data-model.md without a database', () => {
    const v = nginxValues(env, null);
    expect(v).toMatchObject({ port: 8088, backendPort: 8787, jellyfinAddr: '127.0.0.1:8096', streamConn: 3, dlConn: 1, liveDir: '/srv/live' });
    expect(v.nasRoot).toBe('\\\\192.168.50.233');
  });

  it('reads the admin settings; a value out of its range keeps the default', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO settings VALUES ('stream.conn_per_client', '5'), ('dl.conn_per_client', '99'), ('live.dir', '"D:/live"');`);
    const v = nginxValues({ ...env, SA7_PUBLIC_PORT: '80', SA7_PORT: '8790', NAS_HOST: 'nas.local' }, db);
    expect(v).toMatchObject({ port: 80, backendPort: 8790, streamConn: 5, dlConn: 1, liveDir: 'D:/live' });
    expect(v.nasRoot).toBe('\\\\nas.local');
    db.exec(`UPDATE settings SET value = '3' WHERE key = 'dl.conn_per_client'`);
    expect(nginxValues(env, db).dlConn).toBe(3);
    expect(v).not.toHaveProperty('downloadFolders');
  });

  it('refuses a bad public port or a Jellyfin address without port', () => {
    expect(() => nginxValues({ ...env, SA7_PUBLIC_PORT: '8o88' }, null)).toThrow(ConfigError);
    expect(() => nginxValues({ ...env, JELLYFIN_URL: 'http://127.0.0.1' }, null)).toThrow(ConfigError);
  });
});
