// T129.1 — What the owner set for the free cards (decision ق-11; data-model.md "سجل الإعدادات").
// Saved through PUT /api/admin/settings like every other setting, so each change is written in
// settings_audit with the admin's name. Read from the database at every draw: a switch turned off
// stops the very next one.

import type { Db } from '../db/db.js';
import { isIntIn, readSetting } from '../settings/read.js';

/** ق-11.10: who "the same person" is when a draw is refused as a repeat. */
export type RepeatBy = 'either' | 'device';

export interface CardSettings {
  /** ق-11.1: the one switch. Off: nothing shows to a subscriber and every draw is refused. */
  enabled: boolean;
  /** ق-11.9: the most cards the lucky hour and the treasure give in one Yemen day; 0 = no cap. */
  dailyCap: number;
  /** ق-11.11: one card per person every `repeatDays` days. */
  repeatBlock: boolean;
  repeatDays: number;
  /** 'either': the same device or the same address. 'device': the device alone (addresses that
   *  the hotspot hands on to somebody else); a browser that sends no id is known by its address. */
  repeatBy: RepeatBy;
}

const isBool = (v: unknown): v is boolean => typeof v === 'boolean';
const isRepeatBy = (v: unknown): v is RepeatBy => v === 'either' || v === 'device';

export function readCardSettings(db: Db): CardSettings {
  return {
    enabled: readSetting(db, 'cards.enabled', false, isBool),
    dailyCap: readSetting(db, 'cards.daily_cap', 0, isIntIn(0, 100_000)),
    repeatBlock: readSetting(db, 'cards.repeat_block', true, isBool),
    repeatDays: readSetting(db, 'cards.repeat_days', 7, isIntIn(1, 365)),
    repeatBy: readSetting(db, 'cards.repeat_by', 'either', isRepeatBy),
  };
}
