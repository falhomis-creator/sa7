// T111 — The "تحميل" button (FR-1501, FR-1505; contract 3.12).
//
// Shown only where the owner allowed the download: the pages render it when `download` is true and
// render NOTHING when it is false: no disabled button, no word about downloads. The player has no
// such button (FR-207).
//
// A press asks the backend for a link (POST /api/download/{id}) and opens it: the browser saves
// the file under the title's name, and its own downloads list resumes it after a cut (Range). The
// link is made at the press, never before: it is for this address and lasts as long as the
// download needs. The request carries this phone's random id (device/store.ts, decision ق-01):
// the owner's panel then knows the same phone when its address changes.
//
// 404 means the owner turned the download off (or hid or removed the title) since the page was
// read: the button goes at once, without a word, and the page is read again so everything else on
// it follows. Any other refusal is said under the button in the backend's own words (the file is
// not on the NAS just now, too many requests, maintenance).

import { useState } from 'react';
import { DownloadIcon } from '../app/icons';
import { deviceId } from '../device/store';
import { ApiError, api } from '../lib/api';
import { fileSize } from '../lib/format';
import type { DownloadLink } from '../lib/types';

/**
 * Starts the browser's own download of a link of ours. A link with "download" pressed by the
 * page: the page stays where it is, also in the installed app. The server names the file
 * (Content-Disposition); `name` is only for a browser that asks the page.
 */
export function startDownload(url: string, name: string, doc: Document = document): void {
  const a = doc.createElement('a');
  a.href = url;
  a.download = name;
  a.rel = 'noopener';
  a.style.display = 'none';
  doc.body.append(a);
  a.click();
  a.remove();
}

interface Props {
  /** What plays: a film, a clip, an audio file or an episode. */
  itemId: string;
  /** A version other than the first; null or missing: the first. */
  sourceId?: string | null;
  /** "تحميل الحلقة 4": what a screen reader says; the visible word is always "تحميل". */
  label: string;
  /** Shown beside the word when known ("700 ميجابايت"). */
  sizeBytes?: number | null;
  /** The small round button of an episode row. */
  compact?: boolean;
  /** The download is no longer allowed: the page reads the title again. */
  onGone: () => void;
  /** Tests give their own; the default presses a hidden link. */
  start?: (url: string, name: string) => void;
}

export function DownloadButton({ itemId, sourceId = null, label, sizeBytes = null, compact = false, onGone, start = startDownload }: Props) {
  const [state, setState] = useState<{ kind: 'idle' | 'asking' | 'started' | 'gone' } | { kind: 'error'; text: string }>({ kind: 'idle' });
  if (state.kind === 'gone') return null;

  const press = async () => {
    setState({ kind: 'asking' });
    try {
      const link = await api.post<DownloadLink>(`/api/download/${encodeURIComponent(itemId)}`, { sourceId, deviceId: deviceId() });
      start(link.url, link.name);
      setState({ kind: 'started' });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'NOT_FOUND') {
        setState({ kind: 'gone' });
        onGone();
      } else setState({ kind: 'error', text: e instanceof ApiError ? e.message : 'حدث خطأ، حاول مرة أخرى.' });
    }
  };

  const asking = state.kind === 'asking';
  const size = fileSize(sizeBytes);
  return (
    <>
      <button
        type="button"
        onClick={() => void press()}
        disabled={asking}
        aria-label={label}
        aria-busy={asking}
        className={
          compact
            ? 'flex size-11 shrink-0 items-center justify-center rounded-full bg-surface-2 text-muted ring-1 ring-line hover:text-ink disabled:opacity-50'
            : 'flex w-full items-center justify-center gap-2 rounded-full bg-surface-2 px-6 py-3 text-lg font-medium text-ink ring-1 ring-line hover:bg-line disabled:opacity-50 sm:inline-flex sm:w-auto'
        }
      >
        <DownloadIcon className="size-5" />
        {!compact && <span>{asking ? 'جارٍ التحضير…' : 'تحميل'}</span>}
        {size && !asking && (
          <span className="text-sm font-normal text-muted" dir="auto">
            {size}
          </span>
        )}
      </button>
      {state.kind === 'started' && (
        <p role="status" className="basis-full text-sm text-muted">
          بدأ التحميل. تجده في تنزيلات المتصفح، وإن انقطع فاستأنفه من هناك.
        </p>
      )}
      {state.kind === 'error' && (
        <p role="alert" className="basis-full text-sm text-danger">
          {state.text}
        </p>
      )}
    </>
  );
}
