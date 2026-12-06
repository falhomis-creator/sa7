// Decision ق-05.13 — data\libraries-added.json: what the admin panel added to libraries, kept as
// part of the libraries plan (src/libraries/added.ts), and read with the plan by the panel's hints
// (admin/nasFolders.ts) and by the full audit (deploy/verify/lib/audit-core.mjs).
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ADDED_BATCH, addedEntries, hintFor, planReader } from '../../src/admin/nasFolders.js';
import { ADDED_ABOUT, readAdded, recordAdded, type AddedEntry } from '../../src/libraries/added.js';
import { SETTINGS_FILES } from '../../src/upkeep/daily.js';

interface Core {
  ADDED_BATCH: string;
  addedEntries(file: unknown): { lib: string; batch: string; each: boolean; segs: string[]; except: string[] }[];
  planEntries(plan: unknown): { lib: string; batch: string }[];
  planNote(entries: unknown[], segs: string[]): { note: string; lib: string; batch: string } | null;
}
const core = (await import(pathToFileURL(path.resolve(import.meta.dirname, '../../../deploy/verify/lib/audit-core.mjs')).href)) as Core;

let dir: string;
let file: string;
const entry = (o: Partial<AddedEntry> = {}): AddedEntry => ({ library: 'المسلسلات الآسيوية', path: 'sa7-05/SA7/المسلسلات الاسيوية', each: true, at: '2026-12-06T08:30:00.000Z', by: 'fares', ...o });
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'sa7-added-'));
  file = path.join(dir, 'data', 'libraries-added.json');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe('the file', () => {
  it('no file is nothing added; the first entry makes the file and its folder; the file says what it is', () => {
    expect(readAdded(file)).toEqual([]);
    expect(recordAdded(file, entry())).toBe(true);
    const text = readFileSync(file, 'utf8');
    expect(JSON.parse(text)).toEqual({ about: ADDED_ABOUT, added: [entry()] });
    expect(text.endsWith('\n')).toBe(true);
    expect(readAdded(file)).toEqual([entry()]);
    // nothing is left beside it
    expect(readdirSync(path.dirname(file))).toEqual(['libraries-added.json']);
  });

  it('the same folder for the same library is written once, whatever the case of its letters; another library or another folder is a new line', () => {
    recordAdded(file, entry());
    expect(recordAdded(file, entry({ path: 'SA7-05/sa7/المسلسلات الاسيوية', at: 'later', by: 'x' }))).toBe(false);
    expect(readAdded(file)).toHaveLength(1);
    expect(recordAdded(file, entry({ library: 'الأفلام الآسيوية', each: false }))).toBe(true);
    expect(recordAdded(file, entry({ path: 'sa7-05/SA7/جديد', each: false }))).toBe(true);
    expect(readAdded(file).map((e) => [e.library, e.path, e.each])).toEqual([
      ['المسلسلات الآسيوية', 'sa7-05/SA7/المسلسلات الاسيوية', true],
      ['الأفلام الآسيوية', 'sa7-05/SA7/المسلسلات الاسيوية', false],
      ['المسلسلات الآسيوية', 'sa7-05/SA7/جديد', false],
    ]);
  });

  it('a broken file is never written over: the entry is refused and the file stays as it was', () => {
    recordAdded(file, entry());
    writeFileSync(file, '{ "added": [ {"library": "x", ');
    expect(() => recordAdded(file, entry({ path: 'sa7-05/SA7/جديد' }))).toThrow();
    expect(readFileSync(file, 'utf8')).toBe('{ "added": [ {"library": "x", ');
    expect(() => readAdded(file)).toThrow();
  });

  it('lines that are not entries are passed over when read', () => {
    recordAdded(file, entry());
    writeFileSync(file, JSON.stringify({ added: [entry(), null, { library: 5, path: 'x' }, { library: 'أ' }, { library: 'ب', path: 'sa7-02/ب' }] }));
    expect(readAdded(file)).toEqual([entry(), { library: 'ب', path: 'sa7-02/ب', each: false, at: '', by: null }]);
    writeFileSync(file, JSON.stringify({ about: 'x' }));
    expect(readAdded(file)).toEqual([]);
  });

  it('the daily backup keeps it', () => {
    expect(SETTINGS_FILES).toContain('data/libraries-added.json');
  });
});

describe('read with the plan', () => {
  const PLAN = { batches: { 8: [{ name: 'المسلسلات الآسيوية', type: 'tvshows', paths: [{ each: 'sa7-05/SA7/sa7/المسلسلات الاسيوية' }] }] } };

  it('the panel: a folder added whole names itself; one added "each" names every folder inside it; the plan\'s own batch is named first', () => {
    const planFile = path.join(dir, 'libraries-plan.json');
    writeFileSync(planFile, JSON.stringify(PLAN));
    const read = planReader(planFile, file);
    const key = 'sa7-05/sa7/المسلسلات الاسيوية';
    // before anything is added: only the neighbours suggest
    expect(hintFor(read(), `${key}/2027`, 'الشيلات')).toEqual({ kind: 'library', library: 'الشيلات' });
    recordAdded(file, entry());
    expect(hintFor(read(), `${key}/2027`, 'الشيلات'), 'the file is read again when it changes').toEqual({ kind: 'added', library: 'المسلسلات الآسيوية' });
    expect(hintFor(read(), key, null)).toEqual({ kind: 'added', library: 'المسلسلات الآسيوية' });
    expect(hintFor(read(), `${key}/2027/مسلسل`, null), 'not deeper than its folders').toEqual({ kind: 'plan' });
    // a folder added as one path decides nothing about the folders inside it
    recordAdded(file, entry({ path: 'sa7-02/افلام جديدة', library: 'الأفلام الآسيوية', each: false }));
    utimesSync(file, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    expect(hintFor(read(), 'sa7-02/افلام جديدة', null)).toEqual({ kind: 'added', library: 'الأفلام الآسيوية' });
    expect(hintFor(read(), 'sa7-02/افلام جديدة/2027', null)).toEqual({ kind: 'plan' });
    // what a batch names stays the batch's
    recordAdded(file, entry({ path: 'sa7-05/SA7/sa7/المسلسلات الاسيوية', library: 'غيرها' }));
    utimesSync(file, new Date(Date.now() + 9000), new Date(Date.now() + 9000));
    expect(hintFor(read(), 'sa7-05/sa7/sa7/المسلسلات الاسيوية/2027', null)).toMatchObject({ kind: 'batch', batch: 8, library: 'المسلسلات الآسيوية' });
  });

  it('the panel: a broken or missing file adds nothing and breaks nothing', () => {
    const planFile = path.join(dir, 'libraries-plan.json');
    writeFileSync(planFile, JSON.stringify(PLAN));
    const read = planReader(planFile, file);
    expect(read()).toHaveLength(1);
    recordAdded(file, entry());
    expect(read()).toHaveLength(2);
    writeFileSync(file, '{ broken');
    utimesSync(file, new Date(Date.now() + 5000), new Date(Date.now() + 5000));
    expect(read()).toHaveLength(1);
    rmSync(file);
    expect(read()).toHaveLength(1);
    expect(existsSync(file)).toBe(false);
    expect(addedEntries([entry()])).toEqual([{ library: 'المسلسلات الآسيوية', batch: ADDED_BATCH, each: true, segs: ['sa7-05', 'sa7', 'المسلسلات الاسيوية'], except: [] }]);
  });

  it('the audit: the same entries, after the plan\'s own, noted as added from the panel', () => {
    recordAdded(file, entry());
    const added = core.addedEntries(JSON.parse(readFileSync(file, 'utf8')));
    expect(added).toEqual([{ lib: 'المسلسلات الآسيوية', type: null, batch: core.ADDED_BATCH, each: true, segs: ['sa7-05', 'sa7', 'المسلسلات الاسيوية'], except: [] }]);
    const entries = [...core.planEntries(PLAN), ...added];
    expect(core.planNote(entries, ['sa7-05', 'SA7', 'المسلسلات الاسيوية', '2027'])).toEqual({ note: 'planned', lib: 'المسلسلات الآسيوية', batch: 'اللوحة' });
    expect(core.planNote(entries, ['sa7-05', 'SA7', 'sa7', 'المسلسلات الاسيوية', '2027'])).toEqual({ note: 'planned', lib: 'المسلسلات الآسيوية', batch: '8' });
    expect(core.planNote(entries, ['sa7-05', 'SA7', 'غيره'])).toBeNull();
    // no file, or a file of something else
    for (const odd of [null, undefined, {}, { added: 'x' }, { added: [null, { library: 1, path: 'x' }, { library: 'أ' }] }]) expect(core.addedEntries(odd)).toEqual([]);
  });
});
