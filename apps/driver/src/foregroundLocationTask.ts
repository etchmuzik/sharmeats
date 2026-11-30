import * as Location from 'expo-location';
import { handleLocationBatch } from './backgroundLocationTask';

/** Browsers can send fresh GPS while the tab is visible. An in-flight fix from
 * before hiding or stopping the tab must never be published afterwards. */
export function startForegroundLocationTask(intervalMs: number | null): () => void {
  let stopped = false;
  let reading = false;
  let visibilityVersion = 0;
  async function refresh() {
    if (stopped || reading || document.visibilityState !== 'visible') return;
    const version = visibilityVersion;
    reading = true;
    try {
      const fix = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      if (!stopped && version === visibilityVersion && document.visibilityState === 'visible') {
        await handleLocationBatch([fix]);
      }
    } catch {
      // The next visible sample retries; the backend freshness limit still applies.
    } finally {
      reading = false;
      if (!stopped && version !== visibilityVersion && document.visibilityState === 'visible') void refresh();
    }
  }
  function visibilityChanged() {
    visibilityVersion++;
    void refresh();
  }
  document.addEventListener('visibilitychange', visibilityChanged);
  const timer = intervalMs === null ? null : setInterval(() => void refresh(), intervalMs);
  return () => {
    stopped = true;
    document.removeEventListener('visibilitychange', visibilityChanged);
    if (timer !== null) clearInterval(timer);
  };
}
