import { describe, expect, it } from 'vitest';
import { NGINX_FILES, NginxValueError, nginxPath, renderNginx, type NginxValues } from '../../src/nginx/render.js';

const base = (o: Partial<NginxValues> = {}): NginxValues => ({
  root: 'C:\\Sa7Portal',
  port: 8088,
  backendPort: 8787,
  jellyfinAddr: '127.0.0.1:8096',
  nasRoot: '\\\\192.168.50.233',
  liveDir: 'C:\\media\\30-11-2025\\live\\',
  streamConn: 3,
  dlConn: 1,
  jellyfinToken: 'a'.repeat(32),
  ...o,
});

describe('nginxPath', () => {
  it('turns Windows and UNC paths into what nginx wants', () => {
    expect(nginxPath('x', 'C:\\Sa7Portal')).toBe('C:/Sa7Portal');
    expect(nginxPath('x', 'C:\\media\\live\\')).toBe('C:/media/live');
    expect(nginxPath('x', '\\\\192.168.50.233')).toBe('//192.168.50.233');
    expect(nginxPath('x', '\\\\192.168.50.233\\sa7-02\\برامج الكمبيوتر')).toBe('//192.168.50.233/sa7-02/برامج الكمبيوتر');
    expect(nginxPath('x', '/tmp/sa7//nas/')).toBe('/tmp/sa7/nas');
  });
  it.each([
    ['relative', 'data'],
    ['quote', 'C:\\a"b'],
    ['variable', 'C:\\$host'],
    ['brace', 'C:\\a{b}'],
    ['semicolon', 'C:\\a;b'],
    ['new line', 'C:\\aNLb'],
    ['parent', 'C:\\a\\..\\b'],
    ['bad server', '\\\\a b'],
    ['empty', '  '],
  ])('refuses a path with %s', (_why, p) => {
    expect(() => nginxPath('x', p.replace('NL', String.fromCharCode(10)))).toThrow(NginxValueError);
  });
});

describe('renderNginx', () => {
  it('fills every placeholder in every file', () => {
    const out = renderNginx(base());
    expect([...out.keys()]).toEqual([...NGINX_FILES]);
    for (const [name, text] of out) expect(text, name).not.toMatch(/{{[A-Z_]+}}/);
    const conf = out.get('nginx.conf') as string;
    expect(conf).toContain('listen 8088 default_server;');
    expect(conf).toContain('server 127.0.0.1:8787;');
    expect(conf).toContain('server 127.0.0.1:8096;');
    expect(conf).toContain('root  "C:/Sa7Portal/frontend/dist";');
    expect(conf).toContain('alias "//192.168.50.233/$sa7_share/$sa7_rest";');
    expect(out.get('sa7-dynamic.conf')).toContain('limit_conn sa7_stream 3;');
    expect(out.get('sa7-dynamic-live.conf')).toContain('alias "C:/media/30-11-2025/live/$sa7_live.m3u8";');
    expect(out.get('sa7-secrets.conf')).toContain(`Token="${'a'.repeat(32)}"`);
  });

  it('keeps limit_conn out of /s/ and /dl/ and in every internal location (contract 5.3)', () => {
    const conf = renderNginx(base()).get('nginx.conf') as string;
    const block = (start: string) => {
      const i = conf.indexOf(start);
      return conf.slice(i, conf.indexOf('\n        }', i));
    };
    for (const loc of ['location /s/ {', 'location /dl/ {']) expect(block(loc)).not.toMatch(/limit_conn|sa7-dynamic/);
    for (const loc of ['location ~ ^/_nas/', 'location ~ ^/_jf/']) {
      expect(block(loc)).toContain('include sa7-dynamic.conf;');
      expect(block(loc)).toContain('set $sa7_burst $upstream_http_x_sa7_burst;');
      expect(block(loc)).toContain('limit_rate_after $sa7_burst;');
      expect(block(loc)).toContain('internal;');
    }
    expect(block('location ~ ^/_jf/')).toContain('proxy_ignore_headers X-Accel-Redirect X-Accel-Limit-Rate');
    expect(block('location ~ ^/_jf/')).toContain('proxy_max_temp_file_size 0;');
    expect(conf).toContain('location ~ ^/_nas/(?<sa7_share>[A-Za-z0-9._-]+)/');
  });

  it('T110: one internal download location on the NAS, with its own connection zone and no burst', () => {
    const dl = renderNginx(base()).get('sa7-dynamic-dl.conf') as string;
    expect(dl.match(/^\s*location /gm)).toHaveLength(1);
    expect(dl).toContain('location ~ ^/_dln/(?<sa7_dshare>[A-Za-z0-9._-]+)/(?<sa7_drest>.+)$ {');
    expect(dl).toContain('internal;');
    expect(dl).toContain('alias "//192.168.50.233/$sa7_dshare/$sa7_drest";');
    expect(dl).toContain('limit_conn sa7_dl 1;');
    // never compressed: a compressed answer has no Content-Length, and the phone shows no size and no time left
    expect(dl.replace(/^\s*#.*$/gm, '')).toMatch(/limit_conn sa7_dl 1;\s+gzip off;\s+}/);
    // the viewing zone and the first burst have no place here (contract 5.3, 5.4)
    const code = dl.replace(/^#.*$/gm, '');
    expect(code).not.toMatch(/sa7_stream|sa7-dynamic\.conf|limit_rate|sa7_burst|_dlr|{{/);
    expect((renderNginx(base({ dlConn: 4, nasRoot: '/srv/nas' })).get('sa7-dynamic-dl.conf') as string).replace(/^\s*#.*$/gm, '')).toMatch(
      /alias "\/srv\/nas\/\$sa7_dshare\/\$sa7_drest";\s+limit_conn sa7_dl 4;\s+gzip off;/,
    );
    // and nginx.conf takes it in after the viewing locations, with the two zones declared apart
    const conf = renderNginx(base()).get('nginx.conf') as string;
    expect(conf).toContain('include sa7-dynamic-dl.conf;');
    expect(conf).toContain('limit_conn_zone $binary_remote_addr zone=sa7_dl:10m;');
    expect(conf).toContain('limit_conn_zone $binary_remote_addr zone=sa7_stream:10m;');
  });

  it.each([
    ['too many connections', { streamConn: 11 }],
    ['no connection', { streamConn: 0 }],
    ['fractional', { dlConn: 1.5 }],
    ['download connections', { dlConn: 7 }],
    ['token with a quote', { jellyfinToken: `${'a'.repeat(20)}"; evil` }],
    ['live folder with a variable', { liveDir: 'C:\\$document_root' }],
    ['port', { port: 70000 }],
    ['backend port', { backendPort: 80 }],
    ['jellyfin without port', { jellyfinAddr: '127.0.0.1' }],
    ['no download connection', { dlConn: 0 }],
  ])('refuses %s', (_why, o) => {
    expect(() => renderNginx(base(o as Partial<NginxValues>))).toThrow(NginxValueError);
  });
});
