/**
 * Kitchen bell helpers for the order queue.
 *
 * The dashboard rings once when an order lands. A kitchen that is busy at the
 * pass can miss one ring, so the bell repeats while any order is still waiting
 * for the kitchen to accept it, and the screen is kept awake so the tab is not
 * throttled by a sleeping display. Both are best-effort: nothing here throws.
 */

/** How often the bell repeats while an order still waits to be accepted. */
export const RING_REPEAT_MS = 15_000;

/** True when the bell should ring again for orders that still wait. */
export function shouldRepeatRing(
  waitingCount: number,
  nowMs: number,
  lastRingMs: number | null,
  everyMs: number = RING_REPEAT_MS,
): boolean {
  if (waitingCount <= 0) return false;
  if (lastRingMs === null) return true;
  return nowMs - lastRingMs >= everyMs;
}

export type ScreenWakeLock = { release(): Promise<void> };

type WakeLockNavigator = {
  wakeLock?: { request(type: 'screen'): Promise<ScreenWakeLock> };
};

/**
 * Ask the browser to keep the screen on. Returns null when the browser has no
 * Screen Wake Lock support or refuses (for example when the tab is hidden).
 */
export async function requestScreenWakeLock(
  nav: unknown = typeof navigator === 'undefined' ? undefined : navigator,
): Promise<ScreenWakeLock | null> {
  const wakeLock = (nav as WakeLockNavigator | undefined)?.wakeLock;
  if (!wakeLock || typeof wakeLock.request !== 'function') return null;
  try {
    return await wakeLock.request('screen');
  } catch {
    return null;
  }
}
