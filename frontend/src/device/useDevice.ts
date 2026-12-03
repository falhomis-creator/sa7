// T084 — What a component reads from the phone's store (store.ts), read again whenever the store
// changes: the heart on a card follows the heart on the title page, "continue watching" follows
// the player, and a second tab of the portal follows the first.
import { useSyncExternalStore } from 'react';
import { deviceVersion, subscribeDevice } from './store';

/** `read` is called on every render; it must be cheap (the store reads one small key). */
export function useDevice<T>(read: () => T): T {
  useSyncExternalStore(subscribeDevice, deviceVersion, deviceVersion);
  return read();
}
