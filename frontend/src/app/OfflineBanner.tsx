// A thin bar while the phone has no network (Wi-Fi dropped, card expired).
import { useSyncExternalStore } from 'react';
import { OfflineIcon } from './icons';

const subscribe = (cb: () => void) => {
  window.addEventListener('online', cb);
  window.addEventListener('offline', cb);
  return () => {
    window.removeEventListener('online', cb);
    window.removeEventListener('offline', cb);
  };
};

export function OfflineBanner() {
  const online = useSyncExternalStore(subscribe, () => navigator.onLine, () => true);
  if (online) return null;
  return (
    <div role="status" className="fixed inset-x-0 top-[calc(var(--spacing-topbar)+env(safe-area-inset-top))] z-20 flex items-center justify-center gap-2 bg-danger/90 py-1.5 text-sm text-white">
      <OfflineIcon className="size-4" />
      لا يوجد اتصال بالشبكة
    </div>
  );
}
