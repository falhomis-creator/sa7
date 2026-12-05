// T089, FR-506: "امسح بياناتي من هذا الجهاز". Everything the portal keeps on this phone goes:
// where films were left, the episodes to go on with, the watch history (ق-04), the favourites,
// "always in VLC", the last live channel. Nothing of it is on the server (FR-503), so nothing is asked of it.
// Two steps, both on the page (no browser dialog): the first tap only asks.
import { useState } from 'react';
import { clearDevice, continueWatching, favorites, readDevice, watchHistory } from '../device/store';
import { useDevice } from '../device/useDevice';
import { counted, TITLES } from '../lib/format';

export function ClearDeviceData() {
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState(false);
  const kept = useDevice(() => ({ watching: continueWatching().length, watched: watchHistory().length, favs: favorites().length, any: Object.keys(readDevice()).length > 1 }));
  // ق-04: the watch history goes with the rest, and is named with it
  const what = [
    kept.watching ? `${counted(kept.watching, TITLES)} في «أكمل المشاهدة»` : '',
    kept.watched ? `${counted(kept.watched, TITLES)} في سجل المشاهدة` : '',
    kept.favs ? `${counted(kept.favs, TITLES)} في المفضلة` : '',
  ]
    .filter(Boolean)
    .join('، و');

  if (done && !kept.any) {
    return (
      <p role="status" className="rounded-card bg-surface-2 px-4 py-3 text-sm">
        مُسح كل ما كانت البوابة تحفظه على هذا الجهاز.
      </p>
    );
  }
  if (!kept.any) return <p className="text-sm text-muted">لا شيء محفوظ على هذا الجهاز الآن.</p>;
  if (asking) {
    return (
      <div role="alertdialog" aria-label="تأكيد المسح" className="space-y-3 rounded-card border border-line bg-surface p-4">
        <p className="font-medium">يُمسح من هذا الجهاز كل ما حفظته البوابة{what ? `: ${what}` : ''}، ومعه تفضيل VLC وآخر قناة. لا يمكن التراجع.</p>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => {
              clearDevice();
              setAsking(false);
              setDone(true);
            }}
            className="rounded-full bg-danger px-5 py-2 text-sm font-bold text-white"
          >
            نعم، امسح
          </button>
          <button type="button" onClick={() => setAsking(false)} className="rounded-full bg-surface-2 px-5 py-2 text-sm font-medium hover:bg-line">
            إلغاء
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {what && <p className="text-sm text-muted">محفوظ على هذا الجهاز: {what}.</p>}
      <button type="button" onClick={() => setAsking(true)} className="rounded-full border border-danger/60 px-5 py-2 text-sm font-medium text-danger hover:bg-danger/10">
        امسح بياناتي من هذا الجهاز
      </button>
    </div>
  );
}
