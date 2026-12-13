import { describe, expect, it, vi } from 'vitest';
import { liveDelivery, nextActivityRead, syncActivity } from './liveDelivery';

const now = Date.parse('2026-12-13T09:30:00Z');
const order = {
  status: 'preparing' as const, etaAt: now + 600_000, id: 'order-secret', shortCode: 'private',
  restaurantName: 'restaurant', addressSnapshot: { roomNumber: 3 }, customerPhone: 'phone',
};
const t = (key: string, vars?: Record<string, string | number>) => vars ? String(vars.time) : key;
const snapshot = liveDelivery(order, 'en', t, now)!;

describe('Lock screen delivery', () => {
  it('uses a strict presentation allowlist and a short server freshness window', () => {
    expect(snapshot.props).toEqual({
      stage: 'status.preparing', timing: expect.stringContaining('11:40'),
      refresh: 'journey.refresh', compactTime: '11:40', moving: false, rtl: false,
    });
    expect(snapshot.staleDate.getTime()).toBe(now + 180_000);
  });
  it('retires an estimate at the promised time and uses an explicit overdue state after a fresh read', () => {
    const active = { ...order, scheduledFor: now + 1000, status: 'picked_up' as const };
    const before = liveDelivery(active, 'ar', t, now)!;
    expect(before.staleDate.getTime()).toBe(active.scheduledFor);
    expect(before.props).toMatchObject({ rtl: true, moving: true });
    expect(liveDelivery(active, 'ar', t, now + 2000)?.props.timing).toBe('order.overdue');
  });
  it('keeps the compact clock precise in Cairo even for scheduled orders after midnight', () => {
    const scheduledFor = Date.parse('2026-12-13T22:04:00Z');
    for (const locale of ['en', 'ar', 'de', 'ru', 'it'] as const) {
      const props = liveDelivery({ ...order, scheduledFor }, locale, t, now)!.props;
      expect(props.compactTime).toBe(locale === 'ar' ? '٠٠:٠٤' : '00:04');
      expect(props.rtl).toBe(locale === 'ar');
    }
  });
  it('rejects invalid dates and drops the numerical ETA once the order is overdue', () => {
    for (const etaAt of [Number.NaN, Infinity, Number.MAX_VALUE]) {
      expect(liveDelivery({ ...order, etaAt }, 'en', t, now)).toBeNull();
    }
    expect(liveDelivery(order, 'en', t, order.etaAt)?.props.compactTime).toBeNull();
  });
  it('rechecks near arrival and avoids a polling loop when late or offline', () => {
    expect(nextActivityRead(now + 8000, now)).toBe(8100);
    for (const arrival of [undefined, now, now - 5, now + 100_000]) {
      expect(nextActivityRead(arrival, now)).toBe(90_000);
    }
  });
  it.each(['delivered', 'cancelled', 'rejected'] as const)('does not retain %s deliveries', status => {
    expect(liveDelivery({ ...order, status }, 'en', t, now)).toBeNull();
  });
  it('uses the orders route, respects dismissal, reuses existing activities and cleans up all on logout or completion', async () => {
    const instance = { update: vi.fn(async () => {}), end: vi.fn(async () => {}) };
    const duplicate = { ...instance, end: vi.fn(async () => {}) };
    const getInstances = vi.fn((): typeof instance[] => []);
    const factory = { start: vi.fn(), getInstances };
    await syncActivity(factory, snapshot, true);
    expect(factory.start).toHaveBeenCalledWith(snapshot.props, 'sharmeats:///orders', snapshot.staleDate);
    await syncActivity(factory, snapshot, false);
    expect(factory.start).toHaveBeenCalledTimes(1);
    getInstances.mockReturnValue([instance, duplicate]);
    await syncActivity(factory, snapshot, true);
    expect(instance.update).toHaveBeenCalledWith(snapshot.props, snapshot.staleDate);
    expect(duplicate.end).toHaveBeenCalledWith('immediate');
    await syncActivity(factory, null, false);
    expect(instance.end).toHaveBeenCalledWith('immediate');
    expect(duplicate.end).toHaveBeenCalledTimes(2);
    expect(instance.update).toHaveBeenCalledTimes(1);
  });
});
