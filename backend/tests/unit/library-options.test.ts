// The options the server tools put on Jellyfin libraries (deploy/verify/lib/library-options.mjs) and
// the plan of libraries they run (deploy/verify/libraries-plan.json). The tools themselves run on the
// server only; what they decide is checked here, because deploy.ps1 runs these tests.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';

interface Fetcher {
  Name: string;
  DefaultEnabled: boolean;
}
interface AvailableType {
  Type: string;
  MetadataFetchers: Fetcher[];
  ImageFetchers: Fetcher[];
}
interface TypeOption {
  Type: string;
  MetadataFetchers: string[];
  MetadataFetcherOrder?: string[];
  ImageFetchers: string[];
  ImageFetcherOrder?: string[];
  ImageOptions?: unknown[];
}
interface Options extends Record<string, unknown> {
  TypeOptions?: TypeOption[];
}
interface Lib {
  LIBRARY_OPTIONS: Record<string, unknown>;
  LOCAL_ONLY_KINDS: string[];
  isLocalOnly(kind: string): boolean;
  typeOptionsFor(kind: string, available: AvailableType[] | null, current?: TypeOption[]): TypeOption[] | null;
  optionsFor(kind: string, available: AvailableType[] | null, current?: Options): Options;
  optionsDiff(kind: string, current: Options | null, wanted: Options): string[];
  describeSources(kind: string, wanted: Options): string;
}

const verify = path.resolve(import.meta.dirname, '../../../deploy/verify');
const file = pathToFileURL(path.join(verify, 'lib/library-options.mjs')).href;
const lib = (await import(file)) as Lib;

const f = (Name: string): Fetcher => ({ Name, DefaultEnabled: true });
// As Jellyfin lists them (GET /Libraries/AvailableOptions): the names are Jellyfin's own.
const CLIPS: AvailableType[] = [
  { Type: 'Video', MetadataFetchers: [f('TheMovieDb')], ImageFetchers: [f('Embedded Image Extractor'), f('Screen Grabber'), f('TheMovieDb')] },
  { Type: 'Photo', MetadataFetchers: [], ImageFetchers: [] },
];
const MUSIC: AvailableType[] = [
  { Type: 'MusicArtist', MetadataFetchers: [f('MusicBrainz'), f('TheAudioDB')], ImageFetchers: [f('TheAudioDB')] },
  { Type: 'MusicAlbum', MetadataFetchers: [f('MusicBrainz')], ImageFetchers: [f('TheAudioDB')] },
  { Type: 'Audio', MetadataFetchers: [], ImageFetchers: [f('Image Extractor')] },
];

describe('films and series: left as they are', () => {
  it.each(['movies', 'tvshows', 'mixed'])('%s gets the base options and no type options of ours', (kind) => {
    expect(lib.isLocalOnly(kind)).toBe(false);
    expect(lib.typeOptionsFor(kind, CLIPS)).toBeNull();
    const current: Options = { EnableInternetProviders: true, TypeOptions: [{ Type: 'Movie', MetadataFetchers: ['TheMovieDb'], ImageFetchers: ['TheMovieDb', 'Screen Grabber'] }], SeasonZeroDisplayName: 'Specials' };
    const wanted = lib.optionsFor(kind, [], current);
    expect(wanted.EnableInternetProviders).toBe(true);
    expect(wanted.TypeOptions).toEqual(current.TypeOptions); // what the owner or Jellyfin set stays
    expect(wanted.SeasonZeroDisplayName).toBe('Specials');
    expect(lib.optionsDiff(kind, wanted, wanted)).toEqual([]);
    expect(lib.describeSources(kind, wanted)).toMatch(/as before/);
  });

  it('a base option that differs is still reported for them', () => {
    const wanted = lib.optionsFor('movies', [], {});
    expect(lib.optionsDiff('movies', { ...wanted, EnableRealtimeMonitor: true }, wanted)).toEqual(['EnableRealtimeMonitor']);
  });
});

describe('clip and audio libraries: from the files alone', () => {
  it('clips: no internet data, no picture cut from the video; art inside the file stays', () => {
    const wanted = lib.optionsFor('homevideos', CLIPS);
    expect(wanted.EnableInternetProviders).toBe(false);
    expect(wanted.TypeOptions).toEqual([
      { Type: 'Video', MetadataFetchers: [], MetadataFetcherOrder: [], ImageFetchers: ['Embedded Image Extractor'], ImageFetcherOrder: ['Embedded Image Extractor'] },
      { Type: 'Photo', MetadataFetchers: [], MetadataFetcherOrder: [], ImageFetchers: [], ImageFetcherOrder: [] },
    ]);
    const all = JSON.stringify(wanted.TypeOptions);
    expect(all).not.toMatch(/Screen Grabber/i);
    expect(all).not.toMatch(/TheMovieDb/);
    // the rest of the portal's options are there too
    for (const [k, v] of Object.entries(lib.LIBRARY_OPTIONS)) if (k !== 'EnableInternetProviders') expect(wanted[k]).toEqual(v);
  });

  it('audio: nothing from MusicBrainz or TheAudioDB; the cover inside the mp3 stays', () => {
    const types = lib.optionsFor('music', MUSIC).TypeOptions ?? [];
    expect(types.map((t) => [t.Type, t.MetadataFetchers, t.ImageFetchers])).toEqual([
      ['MusicArtist', [], []],
      ['MusicAlbum', [], []],
      ['Audio', [], ['Image Extractor']],
    ]);
  });

  it('a fetcher is kept only by its exact name: another name with "image" in it is not', () => {
    const odd: AvailableType[] = [{ Type: 'Video', MetadataFetchers: [], ImageFetchers: [f('Screen Grabber'), f('Remote Image Extractor Pro'), f('embedded image extractor')] }];
    expect(lib.typeOptionsFor('homevideos', odd)?.[0]?.ImageFetchers).toEqual(['embedded image extractor']);
  });

  it("what a type's entry holds besides the two lists is kept, and entries of other types too", () => {
    const current: Options = {
      TypeOptions: [
        { Type: 'Video', MetadataFetchers: ['TheMovieDb'], ImageFetchers: ['Screen Grabber'], ImageOptions: [{ Type: 'Primary', Limit: 1 }] },
        { Type: 'Other', MetadataFetchers: ['x'], ImageFetchers: ['y'] },
      ],
    };
    const types = lib.optionsFor('homevideos', CLIPS, current).TypeOptions ?? [];
    expect(types.find((t) => t.Type === 'Video')).toMatchObject({ MetadataFetchers: [], ImageFetchers: ['Embedded Image Extractor'], ImageOptions: [{ Type: 'Primary', Limit: 1 }] });
    expect(types.find((t) => t.Type === 'Other')).toEqual({ Type: 'Other', MetadataFetchers: ['x'], ImageFetchers: ['y'] });
    expect(types.filter((t) => t.Type === 'Video')).toHaveLength(1);
  });

  it('the difference names what is not as wanted, and nothing once it is applied', () => {
    const fresh: Options = { ...lib.LIBRARY_OPTIONS, TypeOptions: [] };
    const wanted = lib.optionsFor('homevideos', CLIPS, fresh);
    expect(lib.optionsDiff('homevideos', fresh, wanted)).toEqual(['EnableInternetProviders', 'TypeOptions Video', 'TypeOptions Photo']);
    expect(lib.optionsDiff('homevideos', wanted, wanted)).toEqual([]);
    // Jellyfin turning the grabber back on (a restore, a hand in the dashboard) is seen
    const back = structuredClone(wanted);
    back.TypeOptions?.[0]?.ImageFetchers.push('Screen Grabber');
    expect(lib.optionsDiff('homevideos', back, wanted)).toEqual(['TypeOptions Video']);
    const net = structuredClone(wanted);
    net.TypeOptions?.[0]?.MetadataFetchers.push('TheMovieDb');
    expect(lib.optionsDiff('homevideos', net, wanted)).toEqual(['TypeOptions Video']);
    // the order inside a list is not a difference (Jellyfin may give it back in its own order)
    const two: AvailableType[] = [{ Type: 'Video', MetadataFetchers: [], ImageFetchers: [f('Embedded Image Extractor'), f('Image Extractor')] }];
    const w2 = lib.optionsFor('homevideos', two);
    const swapped = structuredClone(w2);
    swapped.TypeOptions?.[0]?.ImageFetchers.reverse();
    expect(swapped.TypeOptions?.[0]?.ImageFetchers).toEqual(['Image Extractor', 'Embedded Image Extractor']);
    expect(lib.optionsDiff('homevideos', swapped, w2)).toEqual([]);
    // nor the order of the types
    const types = lib.optionsFor('music', MUSIC).TypeOptions ?? [];
    expect(lib.optionsDiff('music', { ...lib.optionsFor('music', MUSIC), TypeOptions: [...types].reverse() }, lib.optionsFor('music', MUSIC))).toEqual([]);
  });

  it('Jellyfin giving no item types: nothing can be switched off, and the report says so', () => {
    const wanted = lib.optionsFor('homevideos', null);
    expect(wanted.TypeOptions).toEqual([]);
    expect(lib.describeSources('homevideos', wanted)).toMatch(/NO item types/);
    expect(lib.describeSources('homevideos', lib.optionsFor('homevideos', CLIPS))).toMatch(/no internet data.*Embedded Image Extractor/);
  });
});

describe('libraries-plan.json', () => {
  interface Entry {
    name: string;
    type: string;
    paths: (string | { each: string; except?: string[] })[];
    shares?: string[];
  }
  const plan = JSON.parse(readFileSync(path.join(verify, 'libraries-plan.json'), 'utf8')) as { host: string; batches: Record<string, Entry[]> };
  const entries = Object.entries(plan.batches).flatMap(([batch, libs]) => libs.map((l) => ({ batch, ...l })));
  const KINDS = ['movies', 'tvshows', 'music', 'homevideos'];
  const hidden = /[\u0640\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/;

  it('every library has a name, a kind the tools know, and folders', () => {
    expect(entries.length).toBeGreaterThan(25);
    for (const e of entries) {
      expect(e.name.trim(), `batch ${e.batch}`).not.toBe('');
      expect(KINDS, `${e.name}`).toContain(e.type);
      expect(e.paths.length, e.name).toBeGreaterThan(0);
      for (const p of e.paths) {
        const rel = typeof p === 'string' ? p : p.each;
        expect(rel, e.name).toMatch(/^sa7-0[2-8]\/[^/]/); // a share, then a folder: never a whole share
        expect(rel, e.name).not.toMatch(/\\|\/$|\/\//);
        if (typeof p !== 'string') expect(Object.keys(p).every((k) => k === 'each' || k === 'except'), e.name).toBe(true);
      }
    }
  });

  it('no tatweel or hidden direction marks in the file (names are matched without them)', () => {
    expect(hidden.test(JSON.stringify(plan.batches))).toBe(false);
  });

  it('a library that comes in two batches keeps its kind (a kind cannot be changed in Jellyfin)', () => {
    const kinds = new Map<string, string>();
    for (const e of entries) {
      expect(kinds.get(e.name) ?? e.type, e.name).toBe(e.type);
      kinds.set(e.name, e.type);
    }
  });

  it('no library shares the folders of another (the filmed shilat wait for a folder of their own, owner decision 2026-12-02)', () => {
    expect(entries.filter((e) => e.shares)).toEqual([]);
    expect(Object.keys(plan.batches)).toEqual(['1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11']);
    // and no folder is given to two libraries
    const seen = new Map<string, string>();
    for (const e of entries) {
      for (const p of e.paths) {
        const rel = typeof p === 'string' ? p : `${p.each}/*`;
        const other = seen.get(rel);
        expect(other === undefined || other === e.name, `${rel}: ${other} and ${e.name}`).toBe(true);
        seen.set(rel, e.name);
      }
    }
  });

  it('the long Arabic series the owner has not reorganised stay out', () => {
    const all = JSON.stringify(plan.batches);
    const arabic = entries.find((e) => e.name === 'المسلسلات العربية');
    expect(arabic?.paths).toEqual([{ each: 'sa7-08/المسلسلات العربية', except: ['الهيبة', 'باب الحارة', 'شباب البومب'] }]);
    expect(all).not.toMatch(/المسلسلات العربية\/(الهيبة|باب الحارة|شباب البومب)/);
  });

  it('«وادي الذئاب»: the folder itself stays out by name; its two folders of seasons are paths of batch 7 (owner 2026-12-05)', () => {
    expect(entries.find((e) => e.name === 'المسلسلات التركية المترجمة')?.paths).toEqual([
      { each: 'sa7-06/قسم التركي المترجم', except: ['وادي الذئاب'] },
      'sa7-06/قسم التركي المترجم/وادي الذئاب/مترجم',
    ]);
    expect(entries.find((e) => e.name === 'المسلسلات التركية المدبلجة')?.paths).toContain('sa7-06/قسم التركي المترجم/وادي الذئاب/مدبلج');
    // each folder in one library only
    const holders = (folder: string): string[] => entries.filter((e) => e.paths.includes(`sa7-06/قسم التركي المترجم/وادي الذئاب/${folder}`)).map((e) => e.name);
    expect([holders('مترجم'), holders('مدبلج'), holders('افلام')]).toEqual([['المسلسلات التركية المترجمة'], ['المسلسلات التركية المدبلجة'], ['الأفلام التركية']]);
  });

  it('the Ramadan library is created with few folders (batch 5) and gets the rest later (batch 6)', () => {
    const first = plan.batches['5']?.find((e) => e.name === 'مسلسلات رمضان');
    const second = plan.batches['6']?.find((e) => e.name === 'مسلسلات رمضان');
    expect(first?.paths.some((p) => typeof p !== 'string' && /\/202[2-6]$/.test(p.each))).toBe(false);
    for (const p of first?.paths ?? []) expect(second?.paths).toContainEqual(p);
    expect(second?.paths.filter((p) => typeof p !== 'string' && /\/202[2-6]$/.test(p.each))).toHaveLength(5);
  });
});
