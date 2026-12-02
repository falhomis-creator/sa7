// T072 — Maintenance mode (FR-304; contract 1.7 and 6.4; data-model.md maintenance.*).
//
// Three settings, saved with the others from "الحماية والسرعة": maintenance.enabled,
// maintenance.message (1-300 characters) and maintenance.live_exempt. nginx needs no reload: it
// looks for files in <root>\data\ on every request (deploy/nginx/nginx.conf):
//   maintenance.flag        exists while maintenance is on: pages, /s/ and /dl/ answer 503 with
//   maintenance.html        the page with the owner's message (the built-in one from the front
//                           end, frontend/dist/maintenance.html, with the message put in)
//   maintenance-live.flag   exists while maintenance is on AND the live channels are not kept open
// The backend answers /api/* for subscribers with 503 MAINTENANCE and the owner's message (the
// catalogue, search and play routes read the settings cache), except /api/health; /admin and
// /api/admin/* keep working.
//
// The files are written inside the save's transaction, before the nginx step: if anything fails
// the save is undone and the files are written again from what the database then says. They are
// also written at start-up, so the files always follow the database (after a restore, a crash...).

import { existsSync, readFileSync, renameSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/db.js';
import { currentValue } from '../settings/save.js';

export const MAINTENANCE_KEYS = ['maintenance.enabled', 'maintenance.message', 'maintenance.live_exempt'] as const;
export const FLAG = 'maintenance.flag';
export const LIVE_FLAG = 'maintenance-live.flag';
export const PAGE = 'maintenance.html';

export interface MaintenancePaths {
  /** <root>\data: where nginx looks for the flags and the page. */
  dataDir: string;
  /** <root>\frontend\dist\maintenance.html: the built-in page the message goes into. */
  builtInPage: string;
}
export interface MaintenanceState {
  enabled: boolean;
  message: string;
  liveExempt: boolean;
}

export function readMaintenance(db: Db): MaintenanceState {
  return {
    enabled: currentValue(db, 'maintenance.enabled') === true,
    message: String(currentValue(db, 'maintenance.message') ?? ''),
    liveExempt: currentValue(db, 'maintenance.live_exempt') !== false,
  };
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);
/** The message as HTML: escaped, line breaks kept. */
export const messageHtml = (m: string) => escapeHtml(m).replace(/\r?\n/g, '<br>');

/** Where the built-in page holds its text: <p data-sa7-message>...</p>. */
const SLOT = /<p data-sa7-message>[\s\S]*?<\/p>/;

/** The page nginx shows: the built-in one with the owner's message, or a plain one if it is missing. */
export function renderMaintenancePage(template: string | null, message: string): string {
  const p = `<p data-sa7-message>${messageHtml(message)}</p>`;
  if (template && SLOT.test(template)) return template.replace(SLOT, () => p);
  return `<!doctype html>
<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="120"><title>استراحة نت صح - صيانة</title>
<style>body{background:#0b0c10;color:#f4f4f6;font-family:Tahoma,sans-serif;text-align:center;padding:3rem 1.5rem;line-height:1.8}</style></head>
<body><h1>استراحة نت صح في صيانة</h1>${p}<a href="/" style="color:#f2a516">حاول مرة أخرى</a></body></html>
`;
}

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  renameSync(tmp, file);
}

/**
 * Puts the files in the state given. Turning on: the page, then the live flag, then the main flag
 * (nginx never shows maintenance without the owner's page). Turning off: the main flag first.
 */
export function writeMaintenanceFiles(p: MaintenancePaths, s: MaintenanceState): void {
  mkdirSync(p.dataDir, { recursive: true });
  const at = (f: string) => path.join(p.dataDir, f);
  const flag = (f: string, on: boolean) => (on ? writeAtomic(at(f), 'on\n') : rmSync(at(f), { force: true }));
  let template: string | null = null;
  try {
    template = readFileSync(p.builtInPage, 'utf8');
  } catch {
    // no front end built here: the plain page
  }
  if (s.enabled) {
    writeAtomic(at(PAGE), renderMaintenancePage(template, s.message));
    flag(LIVE_FLAG, !s.liveExempt);
    flag(FLAG, true);
  } else {
    flag(FLAG, false);
    flag(LIVE_FLAG, false);
    writeAtomic(at(PAGE), renderMaintenancePage(template, s.message));
  }
}

/** The files as the database says (inside a save's transaction: the values being saved). */
export function syncMaintenanceFiles(db: Db, p: MaintenancePaths): MaintenanceState {
  const s = readMaintenance(db);
  writeMaintenanceFiles(p, s);
  return s;
}

/** What is on disk now, for the checks and the verify script. */
export function maintenanceFilesState(p: MaintenancePaths): { flag: boolean; liveFlag: boolean; page: boolean } {
  return { flag: existsSync(path.join(p.dataDir, FLAG)), liveFlag: existsSync(path.join(p.dataDir, LIVE_FLAG)), page: existsSync(path.join(p.dataDir, PAGE)) };
}
