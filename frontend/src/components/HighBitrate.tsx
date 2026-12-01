// T056 — FR-108 and the spec's edge case: a file whose bitrate is above the speed ceiling is marked
// "جودة عالية وقد تتقطع" before it plays (contract 2: FileInfo.highBitrate, EpisodeInfo.highBitrate;
// 3.9: warnings "high_bitrate"). The ceiling applies to VLC too (it is the network's, not the
// browser's), so the advice is a lighter version when there is one, and patience otherwise.
import { AlertIcon } from '../app/icons';

export const HIGH_BITRATE = 'جودة عالية وقد تتقطع';

/** The note under the play button, and in the player. */
export function HighBitrateNote({ lighter }: { lighter?: { label: string; choose: () => void } }) {
  return (
    <div role="note" className="flex items-start gap-2 rounded-card bg-warn/10 p-3 text-sm ring-1 ring-warn/30">
      <AlertIcon className="mt-0.5 size-5 shrink-0 text-warn" />
      <div className="space-y-1">
        <p className="font-medium text-ink">{HIGH_BITRATE}</p>
        <p className="text-muted">
          هذا الملف أثقل من سرعة الشبكة المتاحة لكل مشاهدة، فقد يتوقف ليحمّل. VLC لا يغيّر ذلك.
          {lighter ? ' ' : ' اترك التشغيل يحمّل قليلاً قبل أن تبدأ.'}
          {lighter && (
            <button type="button" onClick={lighter.choose} className="font-medium text-accent hover:underline">
              جرّب نسخة {lighter.label}
            </button>
          )}
        </p>
      </div>
    </div>
  );
}

/** The short mark on a version button or an episode. */
export function HighBitrateMark() {
  return (
    <span className="inline-flex items-center gap-1 text-warn" title={HIGH_BITRATE}>
      <AlertIcon className="size-3.5" />
      قد تتقطع
    </span>
  );
}
