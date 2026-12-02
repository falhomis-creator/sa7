// Data kept on the subscriber's phone (data-model.md, "بيانات الجهاز"): one versioned key in
// localStorage. T054 uses the player preference (FR-106); later tasks add progress, favorites and
// the rest (T084). Fields this file does not know are kept as they are.
//
// localStorage can be missing or refuse to write (private browsing, storage turned off, full):
// then the data lives in memory for the visit, and nothing fails.

export const DEVICE_KEY = 'sa7.device';

export interface DevicePrefs {
  /** "vlc": always play in VLC on this phone (FR-106). */
  player?: 'auto' | 'vlc';
  [key: string]: unknown;
}
export interface DeviceData {
  v: 1;
  prefs?: DevicePrefs;
  [key: string]: unknown;
}

let memory: DeviceData | null = null;

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

export function readDevice(): DeviceData {
  if (memory) return memory;
  try {
    const raw = localStorage.getItem(DEVICE_KEY);
    if (raw) {
      const data: unknown = JSON.parse(raw);
      if (isRecord(data) && data.v === 1) return data as DeviceData;
    }
  } catch {
    // no storage, or something unreadable in it: start afresh
  }
  return { v: 1 };
}

export function updateDevice(change: (d: DeviceData) => DeviceData): void {
  const next = change(readDevice());
  try {
    localStorage.setItem(DEVICE_KEY, JSON.stringify(next));
    memory = null;
  } catch {
    memory = next;
  }
}

/** The live channel last opened on this phone (FR-1402), or null. */
export function lastChannel(): number | null {
  const live = readDevice().live;
  const id = isRecord(live) ? live.lastChannelId : null;
  return typeof id === 'number' && Number.isInteger(id) && id > 0 ? id : null;
}

export function setLastChannel(id: number): void {
  if (lastChannel() === id) return;
  updateDevice((d) => ({ ...d, live: { ...(isRecord(d.live) ? d.live : {}), lastChannelId: id } }));
}

export function playerPref(): 'auto' | 'vlc' {
  return readDevice().prefs?.player === 'vlc' ? 'vlc' : 'auto';
}

export function setPlayerPref(player: 'auto' | 'vlc'): void {
  updateDevice((d) => ({ ...d, prefs: { ...(isRecord(d.prefs) ? d.prefs : {}), player } }));
}
