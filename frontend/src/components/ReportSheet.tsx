// T096 — "أبلغ عن مشكلة" (FR-1201, FR-1202; contract 3.12).
//
// A small button under a title and in the player, opening a sheet with the quick reasons and an
// optional note. The phone sends only what it knows (the item, the route and file the player used,
// the minute); the backend adds the file's details and the kind of device itself. Ten a day per
// phone: past that the server answers like a success, and so does this sheet.

import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertIcon } from '../app/icons';
import { addMyReport } from '../device/store';
import { api, ApiError } from '../lib/api';

export type ReportKind = 'no_audio' | 'subtitles' | 'not_playing' | 'stutter' | 'wrong_file' | 'other';
export const REASONS: { kind: ReportKind; label: string }[] = [
  { kind: 'not_playing', label: 'لا يشتغل' },
  { kind: 'stutter', label: 'يتقطع' },
  { kind: 'no_audio', label: 'بدون صوت' },
  { kind: 'subtitles', label: 'الترجمة متأخرة أو غير موجودة' },
  { kind: 'wrong_file', label: 'ملف خاطئ (عمل أو حلقة أخرى)' },
  { kind: 'other', label: 'شيء آخر' },
];
export const NOTE_MAX = 500;

export interface ReportTarget {
  /** The film, the series as a whole, or the episode. */
  itemId: string;
  name: string;
  route?: 'a' | 'b' | 'c' | null;
  sourceId?: string | null;
  /** Read when the report is sent: the minute the player is at. */
  position?: () => number | null;
}

export function ReportButton({ target, className = '' }: { target: ReportTarget; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)} className={`inline-flex items-center gap-1.5 text-sm text-muted hover:text-accent ${className}`}>
        <AlertIcon className="size-4" />
        أبلغ عن مشكلة
      </button>
      {open && <ReportSheet target={target} onClose={() => setOpen(false)} />}
    </>
  );
}

export function ReportSheet({ target, onClose }: { target: ReportTarget; onClose: () => void }) {
  const [kind, setKind] = useState<ReportKind | null>(null);
  const [note, setNote] = useState('');
  const sheet = useRef<HTMLDivElement>(null);
  // the minute when the sheet opened: the video may go on, or stop, behind it
  const [at] = useState(() => target.position?.() ?? null);
  useEffect(() => sheet.current?.focus(), []);
  const send = useMutation({
    mutationFn: () =>
      api.post('/api/reports', {
        itemId: target.itemId,
        kind,
        note: note.trim() || null,
        route: target.route ?? null,
        sourceId: target.sourceId ?? null,
        positionS: at !== null && Number.isFinite(at) && at >= 0 ? Math.floor(at) : null,
      }),
    // T120: kept on this phone, so it can be told when the owner resolves it (0: over the daily limit)
    onSuccess: (r) => addMyReport((r as { id?: number } | null)?.id ?? 0),
  });
  const needsNote = kind === 'other' && note.trim() === '';
  const ready = kind !== null && !needsNote && note.length <= NOTE_MAX && !send.isPending;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/60 sm:items-center" onClick={onClose}>
      <div
        ref={sheet}
        role="dialog"
        aria-modal="true"
        aria-label="أبلغ عن مشكلة"
        tabIndex={-1}
        onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
        className="max-h-[90dvh] w-full max-w-md space-y-4 overflow-y-auto rounded-t-2xl bg-surface p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] outline-none sm:rounded-2xl"
      >
        {send.isSuccess ? (
          <>
            <p role="status" className="text-lg font-bold">
              وصل بلاغك، شكراً لك.
            </p>
            <p className="text-muted">سنراجع «{target.name}» ونصلحه في أقرب وقت. حتى ذلك الحين جرّب «افتح في VLC» إن لم يعمل في المتصفح.</p>
            <button type="button" onClick={onClose} className="w-full rounded-full bg-accent py-2.5 font-bold text-accent-ink">
              تمّ
            </button>
          </>
        ) : (
          <form
            aria-label={`ما المشكلة في «${target.name}»؟`}
            className="space-y-4"
            onSubmit={(e: FormEvent) => {
              e.preventDefault();
              if (ready) send.mutate();
            }}
          >
            <h2 className="text-lg font-bold">ما المشكلة في «{target.name}»؟</h2>
            <fieldset className="grid gap-2">
              <legend className="sr-only">نوع المشكلة</legend>
              {REASONS.map((r) => (
                <label key={r.kind} className={`flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 ${kind === r.kind ? 'border-accent bg-accent/10' : 'border-line bg-surface-2'}`}>
                  <input type="radio" name="report-kind" value={r.kind} checked={kind === r.kind} onChange={() => setKind(r.kind)} className="accent-[var(--color-accent)]" />
                  {r.label}
                </label>
              ))}
            </fieldset>
            <label className="block space-y-1.5">
              <span className="text-sm text-muted">{kind === 'other' ? 'اكتب المشكلة' : 'ملاحظة (اختياري)'}</span>
              <textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={NOTE_MAX} rows={2} className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-ink focus:border-accent focus:outline-none" />
            </label>
            {send.isError && (
              <p role="alert" className="text-sm text-danger">
                {send.error instanceof ApiError && send.error.code !== 'VALIDATION' ? send.error.message : 'تعذّر إرسال البلاغ، حاول مرة أخرى.'}
              </p>
            )}
            <div className="flex gap-2">
              <button type="submit" disabled={!ready} className="flex-1 rounded-full bg-accent py-2.5 font-bold text-accent-ink disabled:opacity-50">
                {send.isPending ? 'يُرسل…' : 'أرسل البلاغ'}
              </button>
              <button type="button" onClick={onClose} className="rounded-full bg-surface-2 px-5 py-2.5 hover:bg-line">
                إلغاء
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
