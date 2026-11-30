import { afterEach, expect, it, vi } from 'vitest';
import { startForegroundLocationTask } from './foregroundLocationTask';

const { getFix, publish } = vi.hoisted(() => ({ getFix: vi.fn(), publish: vi.fn() }));
vi.mock('expo-location', () => ({ Accuracy: { Balanced: 3 }, getCurrentPositionAsync: getFix }));
vi.mock('./backgroundLocationTask', () => ({ handleLocationBatch: publish }));
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

it('discards a fix interrupted by hiding the tab, sends a fresh fix on return and stops on cleanup', async () => {
  vi.useFakeTimers();
  const page = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  vi.stubGlobal('document', page);
  let complete!: (position: object) => void;
  getFix.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  getFix.mockResolvedValue({ timestamp: 2 });
  const stop = startForegroundLocationTask(5000);
  await vi.advanceTimersByTimeAsync(5000);
  page.visibilityState = 'hidden';
  page.dispatchEvent(new Event('visibilitychange'));
  complete({ timestamp: 1 });
  await vi.advanceTimersByTimeAsync(10_000);
  expect(publish).not.toHaveBeenCalled();
  expect(getFix).toHaveBeenCalledTimes(1);
  page.visibilityState = 'visible';
  page.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(0);
  expect(publish).toHaveBeenCalledExactlyOnceWith([{ timestamp: 2 }]);
  stop();
  page.dispatchEvent(new Event('visibilitychange'));
  await vi.advanceTimersByTimeAsync(5000);
  expect(getFix).toHaveBeenCalledTimes(2);
});
