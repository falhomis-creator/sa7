import { describe, expect, it } from 'vitest';
import { buildServer } from '../../src/server.js';

describe('server skeleton', () => {
  it('answers GET /api/health with the build id in body and header', async () => {
    const app = buildServer({ build: 'abc1234', builtAt: null });
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['x-sa7-build']).toBe('abc1234');
    expect(res.json()).toMatchObject({ status: 'ok', build: 'abc1234' });
    await app.close();
  });
});
