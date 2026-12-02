// T072 — Maintenance mode (FR-304; contract 1.7, 6.4): the page with the owner's message, the files
// nginx reads, and what subscribers and the owner get through the backend.

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setPassword } from '../../src/admin/auth.js';
import { FLAG, LIVE_FLAG, maintenanceFilesState, PAGE, renderMaintenancePage, writeMaintenanceFiles, type MaintenancePaths } from '../../src/admin/maintenance.js';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';
import type { Runner } from '../../src/nginx/apply.js';
import { renderNginx } from '../../src/nginx/render.js';
import { nginxValues } from '../../src/nginx/values.js';

const BUILT_IN = readFileSync(path.resolve(import.meta.dirname, '../../../frontend/public/maintenance.html'), 'utf8');
const NOW = 1_796_083_200;
const PW = 'كلمة-سر-طويلة 2026';

describe('the page', () => {
  it('the built-in page has the slot, and gets the message escaped, line breaks kept', () => {
    expect(BUILT_IN.split('<p data-sa7-message>')).toHaveLength(2); // exactly one slot, nowhere else (not in a comment)
    const html = renderMaintenancePage(BUILT_IN, 'نعود الساعة 6 مساءً\n<script>alert(1)</script> & "شكراً" $& $1');
    expect(html).toContain('<p data-sa7-message>نعود الساعة 6 مساءً<br>&lt;script&gt;alert(1)&lt;/script&gt; &amp; &quot;شكراً&quot; $&amp; $1</p>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('الاستراحة متوقفة مؤقتاً للصيانة، نعود قريباً.</p>');
    // the rest of the page is untouched
    expect(html.replace(/<p data-sa7-message>[\s\S]*?<\/p>/, '')).toBe(BUILT_IN.replace(/<p data-sa7-message>[\s\S]*?<\/p>/, ''));
  });

  it('without the built-in page (no front end built), a plain page with the message', () => {
    for (const t of [null, '<html>no slot</html>']) {
      const html = renderMaintenancePage(t, 'رسالة <b>');
      expect(html).toContain('<p data-sa7-message>رسالة &lt;b&gt;</p>');
      expect(html).toMatch(/^<!doctype html>/);
    }
  });
});

describe('the files nginx reads', () => {
  let dir: string;
  let p: MaintenancePaths;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'sa7-mt-'));
    p = { dataDir: path.join(dir, 'data'), builtInPage: path.join(dir, 'maintenance.html') };
    writeFileSync(p.builtInPage, BUILT_IN);
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('on, live open: the flag and the page, no live flag; on, live closed: the live flag too; off: no flags', () => {
    writeMaintenanceFiles(p, { enabled: true, message: 'صيانة قصيرة', liveExempt: true });
    expect(maintenanceFilesState(p)).toEqual({ flag: true, liveFlag: false, page: true });
    expect(readFileSync(path.join(p.dataDir, PAGE), 'utf8')).toContain('<p data-sa7-message>صيانة قصيرة</p>');
    writeMaintenanceFiles(p, { enabled: true, message: 'صيانة قصيرة', liveExempt: false });
    expect(maintenanceFilesState(p)).toEqual({ flag: true, liveFlag: true, page: true });
    writeMaintenanceFiles(p, { enabled: false, message: 'التالية', liveExempt: false });
    expect(maintenanceFilesState(p)).toEqual({ flag: false, liveFlag: false, page: true });
    expect(readFileSync(path.join(p.dataDir, PAGE), 'utf8')).toContain('التالية');
    expect(existsSync(path.join(p.dataDir, `${PAGE}.tmp`))).toBe(false);
  });
});

// ------------------------------------------------------------------ through the backend
describe('maintenance through /api/admin/settings', () => {
  let dir: string;
  let mp: MaintenancePaths;
  let db: Db;
  let app: ReturnType<typeof buildApp>;
  let cookie: string;
  let nginxTest: number;
  let env: NodeJS.ProcessEnv;

  async function start(withNginx: boolean) {
    await app?.close();
    const run = ((_e: string, args: string[]) => (args.includes('-t') ? { status: nginxTest, output: nginxTest ? 'nginx: [emerg] no' : 'ok' } : { status: 0, output: '' })) as Runner;
    app = buildApp({
      db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false,
      admin: { now: () => NOW * 1000 }, stream: { now: () => NOW * 1000 }, maintenance: mp,
      ...(withNginx ? { nginx: { env, run, exe: 'nginx' } } : {}),
    });
    const r = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
    cookie = String(r.headers['set-cookie']).split(';')[0] as string;
  }
  beforeEach(async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'sa7-mt-app-'));
    mp = { dataDir: path.join(dir, 'data'), builtInPage: path.join(dir, 'frontend', 'dist', 'maintenance.html') };
    mkdirSync(path.dirname(mp.builtInPage), { recursive: true });
    writeFileSync(mp.builtInPage, BUILT_IN);
    mkdirSync(path.join(dir, 'nginx', 'conf'), { recursive: true });
    mkdirSync(path.join(dir, 'live'));
    env = { SA7_ROOT: dir, SA7_LIVE_DIR: path.join(dir, 'live'), JELLYFIN_PORTAL_TOKEN: 'f00d'.repeat(8), JELLYFIN_PORTAL_USER_ID: 'b'.repeat(32) } as NodeJS.ProcessEnv;
    for (const [n, t] of renderNginx(nginxValues(env, null))) writeFileSync(path.join(dir, 'nginx', 'conf', n), t);
    nginxTest = 0;
    db = openDatabase(':memory:');
    migrate(db);
    setPassword(db, 'fares', PW, NOW * 1000);
    app = undefined as unknown as ReturnType<typeof buildApp>;
    await start(false);
  });
  afterEach(async () => {
    await app.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const put = (changes: Record<string, unknown>) =>
    app.inject({ method: 'PUT', url: '/api/admin/settings', remoteAddress: '127.0.0.1', headers: { cookie, 'x-sa7-admin': '1' }, payload: { changes } });
  const phone = (url: string) => app.inject({ url, remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3' } });
  const files = () => maintenanceFilesState(mp);

  it('on: files written, subscribers get 503 with the owner\'s message at once, health and admin keep working; off: back at once', async () => {
    expect((await phone('/api/home')).statusCode).toBe(200);
    const r = await put({ 'maintenance.enabled': true, 'maintenance.message': '  نحدّث السيرفر، نعود بعد ساعة.\r\nشكراً لصبركم  ' });
    expect(r.statusCode).toBe(200);
    expect(r.json().values).toMatchObject({ 'maintenance.enabled': true, 'maintenance.message': 'نحدّث السيرفر، نعود بعد ساعة.\nشكراً لصبركم', 'maintenance.live_exempt': true });
    expect(files()).toEqual({ flag: true, liveFlag: false, page: true });
    expect(readFileSync(path.join(mp.dataDir, PAGE), 'utf8')).toContain('<p data-sa7-message>نحدّث السيرفر، نعود بعد ساعة.<br>شكراً لصبركم</p>');

    for (const url of ['/api/home', '/api/sections', '/api/search?q=x']) {
      const a = await phone(url);
      expect(a.statusCode, url).toBe(503);
      expect(a.json().error, url).toEqual({ code: 'MAINTENANCE', message: 'نحدّث السيرفر، نعود بعد ساعة.\nشكراً لصبركم', details: null });
    }
    expect((await phone('/api/health')).statusCode).toBe(200);
    const me = await app.inject({ url: '/api/admin/me', remoteAddress: '127.0.0.1', headers: { cookie } });
    expect(me.json()).toMatchObject({ maintenance: true });

    await put({ 'maintenance.live_exempt': false });
    expect(files()).toEqual({ flag: true, liveFlag: true, page: true });

    await put({ 'maintenance.enabled': false });
    expect(files()).toEqual({ flag: false, liveFlag: false, page: true });
    expect((await phone('/api/home')).statusCode).toBe(200);
  });

  it('the message: 1-300 characters, line breaks fine, other control characters not; nothing written when refused', async () => {
    for (const m of ['', '   ', 'م'.repeat(301), 'tab\there', 5]) {
      const r = await put({ 'maintenance.enabled': true, 'maintenance.message': m });
      expect(r.statusCode, JSON.stringify(m)).toBe(422);
    }
    expect(files()).toEqual({ flag: false, liveFlag: false, page: false });
    expect((await put({ 'maintenance.message': 'م'.repeat(300) })).statusCode).toBe(200);
  });

  it('a save undone by nginx puts the files back to what the database says', async () => {
    await start(true);
    nginxTest = 1;
    const r = await put({ 'maintenance.enabled': true, 'stream.conn_per_client': 5 });
    expect(r.json().error.code).toBe('NGINX_REJECTED');
    expect(files().flag).toBe(false);
    expect((await phone('/api/home')).statusCode).toBe(200);
    nginxTest = 0;
    expect((await put({ 'maintenance.enabled': true, 'stream.conn_per_client': 5 })).statusCode).toBe(200);
    expect(files().flag).toBe(true);
  });

  it('turning maintenance on does not need nginx (no reload)', async () => {
    await start(true);
    nginxTest = 1; // would refuse anything it is asked
    const r = await put({ 'maintenance.enabled': true });
    expect(r.statusCode).toBe(200);
    expect(r.json().reloaded).toBe(false);
    expect(files().flag).toBe(true);
  });

  it('a backend without the maintenance paths refuses the maintenance keys rather than half-doing them', async () => {
    await app.close();
    app = buildApp({ db, build: 'test', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, admin: { now: () => NOW * 1000 } });
    const login = await app.inject({ method: 'POST', url: '/api/admin/login', remoteAddress: '127.0.0.1', headers: { 'x-sa7-admin': '1' }, payload: { username: 'fares', password: PW } });
    cookie = String(login.headers['set-cookie']).split(';')[0] as string;
    const r = await put({ 'maintenance.enabled': true });
    expect(r.statusCode).toBe(422);
    expect((db.prepare("SELECT count(*) AS n FROM settings WHERE key LIKE 'maintenance.%'").get() as { n: number }).n).toBe(0);
  });

  it('the flags are files nginx finds: data\\maintenance.flag and data\\maintenance-live.flag (deploy/nginx)', () => {
    const conf = readFileSync(path.resolve(import.meta.dirname, '../../../deploy/nginx/nginx.conf'), 'utf8');
    const live = readFileSync(path.resolve(import.meta.dirname, '../../../deploy/nginx/sa7-dynamic-live.conf.tpl'), 'utf8');
    expect(conf).toContain(`"{{ROOT}}/data/${FLAG}"`);
    expect(conf).toContain(`/data/${PAGE}`);
    expect(live).toContain(`"{{ROOT}}/data/${LIVE_FLAG}"`);
  });
});
