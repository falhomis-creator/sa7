import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    // node:sqlite and the crypto tests are fast; one worker per file is plenty on the server.
    pool: 'forks',
    testTimeout: 10_000,
  },
});
