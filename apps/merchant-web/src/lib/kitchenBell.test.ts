import { describe, expect, it, vi } from 'vitest';
import { RING_REPEAT_MS, requestScreenWakeLock, shouldRepeatRing } from './kitchenBell';

describe('shouldRepeatRing', () => {
  it('stays quiet with no waiting orders', () => {
    expect(shouldRepeatRing(0, 100_000, null)).toBe(false);
    expect(shouldRepeatRing(0, 100_000, 0)).toBe(false);
  });

  it('rings when an order waits and nothing has rung yet', () => {
    expect(shouldRepeatRing(1, 100_000, null)).toBe(true);
  });

  it('waits the repeat gap between rings', () => {
    expect(shouldRepeatRing(2, 100_000, 100_000 - RING_REPEAT_MS + 1)).toBe(false);
    expect(shouldRepeatRing(2, 100_000, 100_000 - RING_REPEAT_MS)).toBe(true);
  });
});

describe('requestScreenWakeLock', () => {
  it('returns null without wake lock support', async () => {
    expect(await requestScreenWakeLock({})).toBeNull();
    expect(await requestScreenWakeLock(undefined)).toBeNull();
  });

  it('returns the lock when the browser grants it', async () => {
    const lock = { release: vi.fn(async () => {}) };
    const request = vi.fn(async () => lock);
    expect(await requestScreenWakeLock({ wakeLock: { request } })).toBe(lock);
    expect(request).toHaveBeenCalledWith('screen');
  });

  it('returns null when the browser refuses', async () => {
    const request = vi.fn(async () => { throw new Error('NotAllowedError'); });
    expect(await requestScreenWakeLock({ wakeLock: { request } })).toBeNull();
  });
});
