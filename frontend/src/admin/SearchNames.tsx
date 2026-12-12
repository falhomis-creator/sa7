// T136 — Decision ق-13 (FR-1618; contract 6.6): what a subscriber finds a work by, inside the
// correction of a title (Reports.tsx, TitleFix).
//
// Shown: the name the subscribers see, and beside it what the search also knows the work by: a film's
// own folder (or why its folder is not used) and its file names, cleaned of their quality marks
// (ق-13.3, ق-13.4, ق-13.8), and a series' groups of episodes (ق-13.10). Under them the owner's other names, one a line (ق-13.6): they count in
// the search as soon as they are saved, and an empty box removes them.

import { useState } from 'react';
import { adminApi } from './api';

type Run = (fn: () => Promise<unknown>, done?: string) => void;
export const ALIASES_MAX = 10;
export const ALIAS_MAX_CHARS = 80;

export interface SearchNamesState {
  folder: string | null;
  files: string[];
  /** ق-13.10: a series' groups of episodes that are searched by. */
  groups?: string[];
}

/** The box's text as the names the server takes: one a line, trimmed, empty lines left out. */
export const aliasLines = (text: string): string[] =>
  text
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

/** Why the box cannot be saved as it is, or null. */
export function aliasProblem(lines: string[]): string | null {
  if (lines.length > ALIASES_MAX) return `${ALIASES_MAX} أسماء على الأكثر.`;
  const long = lines.find((l) => l.length > ALIAS_MAX_CHARS);
  if (long) return `اسم أطول من ${ALIAS_MAX_CHARS} حرفاً: «${long.slice(0, 20)}…».`;
  if (lines.some((l) => l.length < 2)) return 'كل اسم حرفان على الأقل.';
  return null;
}

export function SearchNames({ id, kind, aliases, names, busy, run }: { id: string; kind: string; aliases: string[]; names: SearchNamesState | null; busy: boolean; run: Run }) {
  const saved = aliases.join('\n');
  const [text, setText] = useState(saved);
  const lines = aliasLines(text);
  const problem = aliasProblem(lines);
  const changed = lines.join('\n') !== saved;
  const film = kind === 'movie' || kind === 'video';
  return (
    <section className="space-y-2 rounded-lg bg-surface-2/40 p-3" aria-label="البحث عن هذا العمل">
      <h3 className="font-medium">يجده المشترك في البحث أيضاً بـ</h3>
      {film && names && (
        <ul className="space-y-1 text-xs text-muted">
          <li>
            <span className="text-faint">مجلده: </span>
            {names.folder ? <span className="text-ink">{names.folder}</span> : <span>لا يُستعمل (مجلد تصنيف أو سنة أو باسم القسم)</span>}
          </li>
          {names.files.length > 0 && (
            <li>
              <span className="text-faint">{names.files.length > 1 ? 'ملفاته: ' : 'ملفه: '}</span>
              {names.files.map((f, i) => (
                <span key={f}>
                  {i > 0 && '، '}
                  <bdi className="text-ink">{f}</bdi>
                </span>
              ))}
            </li>
          )}
        </ul>
      )}
      {kind === 'series' && (names?.groups?.length ?? 0) > 0 && (
        <p className="text-xs text-muted">
          <span className="text-faint">مجموعات حلقاته: </span>
          {names?.groups?.map((g, i) => (
            <span key={g}>
              {i > 0 && '، '}
              <bdi className="text-ink">{g}</bdi>
            </span>
          ))}
        </p>
      )}
      <label className="block space-y-1">
        <span className="text-muted">أسماء أخرى للبحث (اسم في كل سطر، حتى {ALIASES_MAX}):</span>
        <textarea
          aria-label="أسماء أخرى للبحث"
          value={text}
          rows={Math.min(5, Math.max(2, lines.length + 1))}
          maxLength={ALIASES_MAX * (ALIAS_MAX_CHARS + 1)}
          disabled={busy}
          onChange={(e) => setText(e.target.value)}
          placeholder={'مثلاً: الاسم الذي يكتبه المشتركون\nأو اسمه بالإنجليزية'}
          className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-ink placeholder:text-faint focus:border-accent focus:outline-none"
        />
      </label>
      {problem && <p className="text-xs text-warn">{problem}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy || !changed || problem !== null}
          onClick={() => run(() => adminApi.put(`/api/admin/titles/${id}/override`, { searchAliases: lines }), lines.length ? 'حُفظت الأسماء، ويجده المشتركون بها الآن.' : 'أُزيلت الأسماء الأخرى.')}
          className="rounded-full bg-accent px-4 py-1.5 text-sm font-bold text-bg disabled:opacity-40"
        >
          حفظ الأسماء
        </button>
        {changed && (
          <button type="button" disabled={busy} onClick={() => setText(saved)} className="rounded-full bg-surface-2 px-3 py-1 text-sm hover:bg-line disabled:opacity-40">
            تراجع
          </button>
        )}
      </div>
    </section>
  );
}
