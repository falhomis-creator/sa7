// T024 is "built on the downloaded contract": this test proves it. Every request the client
// actually sends is recorded through a fake fetch and checked against the OpenAPI file of the
// installed Jellyfin (12.4.0): the path and method exist, every query parameter and body field is
// declared, and every field name in src/jellyfin/types.ts exists in the matching schema.
// Skipped when the specs folder is not next to the backend.

import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { JellyfinClient } from '../../src/jellyfin/client.js';

const SPEC = new URL('../../../specs/001-sa7-portal/contracts/jellyfin-openapi.json', import.meta.url);
const TYPES = new URL('../../src/jellyfin/types.ts', import.meta.url);

// Present on the server but missing from the 12.4 OpenAPI file (gate R7, research.md).
const KNOWN_UNDOCUMENTED = new Set(['DELETE /Videos/ActiveEncodings']);

interface Op {
  parameters?: { name: string; in: string }[];
  requestBody?: { content?: Record<string, { schema?: { $ref?: string; allOf?: { $ref?: string }[] } }> };
}
interface Spec {
  info: { version: string };
  paths: Record<string, Record<string, Op>>;
  components: { schemas: Record<string, { properties?: Record<string, unknown> }> };
}

describe.skipIf(!existsSync(SPEC))('Jellyfin client against contracts/jellyfin-openapi.json', () => {
  const spec = JSON.parse(readFileSync(SPEC, 'utf8')) as Spec;
  const templates = Object.keys(spec.paths).map((t) => ({
    t,
    re: new RegExp(`^${t.replace(/[.]/g, '\\.').replace(/\{[^}]+\}/g, '[^/]+')}$`, 'i'),
  }));

  const sent: { method: string; url: URL; body: Record<string, unknown> | undefined }[] = [];
  const recorder = (async (input: URL | string, init: RequestInit = {}) => {
    sent.push({ method: init.method ?? 'GET', url: new URL(String(input)), body: init.body ? JSON.parse(String(init.body)) : undefined });
    const p = new URL(String(input)).pathname;
    return new Response(p === '/ScheduledTasks' ? '[]' : JSON.stringify({ Items: [] }));
  }) as typeof fetch;

  const jf = new JellyfinClient({ url: 'http://127.0.0.1:8096', token: 'aaaa1111', adminKey: 'bbbb2222', userId: 'u'.repeat(32), fetch: recorder });

  it('is the contract of the installed version', () => {
    expect(spec.info.version).toBe('12.4.0');
  });

  it('every request the client sends is in the contract', async () => {
    await jf.ping();
    await jf.views();
    await jf.items({ parentId: 'p', recursive: true, includeItemTypes: ['Movie'], fields: ['Path'], ids: ['a'], startIndex: 0, limit: 1, minDateLastSaved: new Date(0), sortBy: ['SortName'], sortOrder: 'Ascending' });
    await jf.item('i');
    await jf.seasons('s', ['ImageTags']);
    await jf.episodes('s', ['MediaSources']);
    await jf.playbackInfo('i', { mediaSourceId: 'm', startTimeTicks: 0, audioStreamIndex: 1, subtitleStreamIndex: 2, maxStreamingBitrate: 1, deviceProfile: {} });
    await jf.stopEncoding('ps');
    await jf.refreshLibrary();
    await jf.refreshItem('lib');
    await jf.libraryScanTask();

    const problems: string[] = [];
    const seen = new Set<string>();
    for (const s of sent) {
      const tpl = templates.find((x) => x.re.test(s.url.pathname));
      const key = `${s.method} ${tpl?.t ?? s.url.pathname}`;
      seen.add(key);
      const op = tpl ? spec.paths[tpl.t]?.[s.method.toLowerCase()] : undefined;
      if (!op) {
        if (!KNOWN_UNDOCUMENTED.has(key)) problems.push(`${key}: not in the contract`);
        continue;
      }
      const declared = new Set((op.parameters ?? []).filter((p) => p.in === 'query').map((p) => p.name.toLowerCase()));
      for (const q of s.url.searchParams.keys()) if (!declared.has(q.toLowerCase())) problems.push(`${key}: query "${q}" not declared`);
      if (s.body) {
        const schema = Object.values(op.requestBody?.content ?? {})[0]?.schema;
        const ref = (schema?.$ref ?? schema?.allOf?.[0]?.$ref)?.split('/').pop();
        const props = new Set(Object.keys((ref && spec.components.schemas[ref]?.properties) || {}));
        for (const k of Object.keys(s.body)) if (!props.has(k)) problems.push(`${key}: body field "${k}" not in ${ref}`);
      }
    }
    expect(problems).toEqual([]);
    expect([...seen].sort()).toEqual([
      'DELETE /Videos/ActiveEncodings',
      'GET /Items',
      'GET /Items/{itemId}',
      'GET /ScheduledTasks',
      'GET /Shows/{seriesId}/Episodes',
      'GET /Shows/{seriesId}/Seasons',
      'GET /System/Info/Public',
      'GET /UserViews',
      'POST /Items/{itemId}/PlaybackInfo',
      'POST /Items/{itemId}/Refresh',
      'POST /Library/Refresh',
    ]);
  });

  it('every field in types.ts exists in the contract schemas', () => {
    const src = readFileSync(TYPES, 'utf8');
    const map: Record<string, string> = {
      MediaStream: 'MediaStream',
      MediaSourceInfo: 'MediaSourceInfo',
      BaseItemDto: 'BaseItemDto',
      ItemsResult: 'BaseItemDtoQueryResult',
      PlaybackInfoResponse: 'PlaybackInfoResponse',
      PublicSystemInfo: 'PublicSystemInfo',
      TaskInfo: 'TaskInfo',
    };
    const problems: string[] = [];
    for (const [iface, schema] of Object.entries(map)) {
      const body = new RegExp(`export interface ${iface} \\{([\\s\\S]*?)\\n\\}`).exec(src)?.[1];
      expect(body, `interface ${iface}`).toBeDefined();
      const props = spec.components.schemas[schema]?.properties ?? {};
      for (const m of (body ?? '').matchAll(/^\s{2}(\w+)\?:/gm)) if (!(m[1] as string in props)) problems.push(`${iface}.${m[1]} not in ${schema}`);
    }
    expect(problems).toEqual([]);
  });
});
