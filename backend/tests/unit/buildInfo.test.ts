import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { readBuildInfo } from '../../src/buildInfo.js';

const fileWith = (text: string): URL => {
  const f = join(mkdtempSync(join(tmpdir(), 'sa7-')), 'build.json');
  writeFileSync(f, text);
  return pathToFileURL(f);
};

describe('readBuildInfo', () => {
  it('reads the short commit id', () => {
    expect(readBuildInfo(fileWith('{"build":"a1b2c3d4e5","builtAt":"2026-12-01T00:00:00Z"}'))).toEqual({
      build: 'a1b2c3d',
      builtAt: '2026-12-01T00:00:00Z',
    });
  });
  it('falls back to "dev" when the file is missing or malformed', () => {
    expect(readBuildInfo(new URL('file:///no/such/build.json')).build).toBe('dev');
    expect(readBuildInfo(fileWith('{"build":"<script>"}')).build).toBe('dev');
    expect(readBuildInfo(fileWith('not json')).build).toBe('dev');
  });
});
