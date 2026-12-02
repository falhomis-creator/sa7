// A signal that aborts after a time, and also when the caller's own signal does.
//
// Written by hand on purpose: AbortSignal.timeout() needs iOS 16 / Chrome 103 and AbortSignal.any()
// needs iOS 17.4 / Chrome 116. On an older phone calling them throws before the request is even
// sent, and every page that loads data showed "an error happened" (a subscriber's iPhone,
// 2026-12-02). AbortController itself is in every browser the portal supports.

export interface Deadline {
  signal: AbortSignal;
  /** True when the time ran out (not when the caller cancelled). */
  timedOut(): boolean;
  /** Stops the clock and forgets the caller's signal. Call it when the request is over. */
  done(): void;
}

export function deadline(ms: number, outer?: AbortSignal | null): Deadline {
  const controller = new AbortController();
  let expired = false;
  const timer = setTimeout(() => {
    expired = true;
    controller.abort();
  }, ms);
  const onOuter = (): void => controller.abort();
  if (outer) {
    if (outer.aborted) controller.abort();
    else outer.addEventListener('abort', onOuter, { once: true });
  }
  return {
    signal: controller.signal,
    timedOut: () => expired,
    done: () => {
      clearTimeout(timer);
      outer?.removeEventListener('abort', onOuter);
    },
  };
}
