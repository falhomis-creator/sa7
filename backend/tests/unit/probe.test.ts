import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../../src/app.js';
import { openDatabase, type Db } from '../../src/db/db.js';
import { migrate } from '../../src/db/migrate.js';

let app: FastifyInstance;
afterEach(async () => {
  await app?.close();
});

const A = 'a'.repeat(32);
const B = 'b'.repeat(32);
const C = 'c'.repeat(32);
const MB = 1024 * 1024;

function make(): FastifyInstance {
  const db: Db = openDatabase(':memory:');
  migrate(db);
  db.raw.exec(`INSERT INTO sync_runs (kind, source) VALUES ('full', 'boot');
    INSERT INTO sections (jf_id, jf_name, kind, status) VALUES ('${'f'.repeat(32)}', 'x', 'movies', 'active');`);
  db.prepare(`INSERT INTO titles (jf_id, section_id, kind, name, sort_name, added_at, search_text, seen_run) VALUES (?, 1, 'movie', 'x', 'x', 0, 'x', 1)`).run(A);
  const file = db.prepare('INSERT INTO media_files (jf_source_id, jf_item_id, title_id, file_name, nas_path, size, seen_run) VALUES (?, ?, 1, ?, ?, ?, 1)');
  file.run(B, B, 'small.mp4', '\\\\192.168.50.233\\sa7-02\\small.mp4', 1 * MB);
  file.run(A, A, 'latin.mkv', '\\\\192.168.50.233\\sa7-02\\latin.mkv', 100 * MB);
  file.run(C, C, 'فيلم عربي.mp4', '\\\\192.168.50.233\\sa7-02\\الافلام\\فيلم عربي.mp4', 50 * MB);
  app = buildApp({ db, build: 'abc1234', jellyfinUp: async () => true, nas: async () => 'ok', syncRunning: () => false, nasHost: '192.168.50.233' });
  return app;
}
const fromServer = { remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '127.0.0.1' } };
const fromPhone = { remoteAddress: '127.0.0.1', headers: { 'x-real-ip': '10.9.67.3' } };

describe('self-check routes /s/_probe/ (T033)', () => {
  it('picks a big file with an Arabic name and a space', async () => {
    const r = await make().inject({ url: '/s/_probe/file', ...fromServer });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ source: C, item: C, fileName: 'فيلم عربي.mp4', size: 50 * MB, arabic: true });
  });

  it('answers like a grant: X-Accel-Redirect with speed and burst', async () => {
    const r = await make().inject({ url: `/s/_probe/nas/${C}?rate=262144&burst=1048576`, ...fromServer });
    expect(r.statusCode).toBe(200);
    expect(r.body).toBe('');
    expect(r.headers['x-accel-redirect']).toBe('/_nas/sa7-02/%D8%A7%D9%84%D8%A7%D9%81%D9%84%D8%A7%D9%85/%D9%81%D9%8A%D9%84%D9%85%20%D8%B9%D8%B1%D8%A8%D9%8A.mp4');
    expect(r.headers['x-accel-limit-rate']).toBe('262144');
    expect(r.headers['x-sa7-burst']).toBe('1048576');
    expect(r.headers['content-type']).toBe('video/mp4');
    const j = await app.inject({ url: `/s/_probe/jf/${A}`, ...fromServer });
    expect(j.headers['x-accel-redirect']).toBe(`/_jf/Videos/${A}/stream?static=true&mediaSourceId=${A}`);
    expect(j.headers['content-type']).toBe('video/x-matroska');
    expect(j.headers['x-accel-limit-rate']).toBe('0');
  });

  it('does not exist for subscribers', async () => {
    make();
    for (const url of ['/s/_probe/file', `/s/_probe/nas/${C}`]) {
      const r = await app.inject({ url, ...fromPhone });
      expect(r.statusCode).toBe(404);
      expect(r.headers['x-accel-redirect']).toBeUndefined();
      expect(r.body).not.toContain('192.168');
    }
  });

  it.each([`/s/_probe/nas/${'d'.repeat(32)}`, `/s/_probe/zip/${C}`, `/s/_probe/nas/${C}?rate=-1`, `/s/_probe/nas/${C}?burst=1e9`, `/s/_probe/nas/xyz`])(
    '404 for %s',
    async (url) => {
      const r = await make().inject({ url, ...fromServer });
      expect(r.statusCode).toBe(404);
    },
  );
});
